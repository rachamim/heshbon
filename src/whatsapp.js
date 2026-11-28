// חיבור לווטסאפ של המשתמש (כמו "ווטסאפ ווב"): סורקים קוד QR פעם אחת,
// ומאותו רגע כל חשבונית (תמונה או PDF) שמגיעה מהצ'אטים שנבחרו נכנסת לתיבת הקליטה.
// התוכנה רק קוראת — לא שולחת הודעות, לא מסמנת "נקרא" ולא מופיעה "מחובר".
const fs = require('fs');
const path = require('path');
const Inbox = require('./inbox');

let W = null; // הספרייה נטענת רק כשצריך
const lib = () => (W = W || require('@whiskeysockets/baileys'));

const st = { state: 'off', qr: null, me: null, error: null, sock: null, started: false };
let ctx = null; // { db, FILES, AI, dir }

function settings(db) {
  const raw = (db.prepare(`SELECT value FROM settings WHERE key = 'wa_settings'`).get() || {}).value;
  const s = raw ? JSON.parse(raw) : {};
  return { mode: s.mode || 'selected', chats: s.chats || [], pdfFromAll: s.pdfFromAll !== false, enabled: !!s.enabled };
}
function saveSettings(db, s) {
  db.prepare(`INSERT INTO settings(key, value) VALUES ('wa_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(s));
}

// רשימת צ'אטים שנשלחו מהם קבצים (כדי לבחור מאיזה לאסוף)
function seen(db) {
  return db.prepare(`SELECT jid, name, media_count, last_at FROM wa_chats ORDER BY last_at DESC LIMIT 200`).all();
}
function noteChat(db, jid, name) {
  db.prepare(`INSERT INTO wa_chats(jid, name, media_count, last_at) VALUES (?,?,1,datetime('now'))
    ON CONFLICT(jid) DO UPDATE SET name = COALESCE(excluded.name, name), media_count = media_count + 1, last_at = datetime('now')`).run(jid, name || null);
}

function mediaOf(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg.documentWithCaptionMessage?.message || msg;
  if (inner.imageMessage) return { kind: 'image', node: inner.imageMessage, mime: inner.imageMessage.mimetype || 'image/jpeg', name: `whatsapp-${Date.now()}.jpg`, caption: inner.imageMessage.caption };
  if (inner.documentMessage) {
    const d = inner.documentMessage; const name = d.fileName || 'document';
    if (/pdf|image\//i.test(d.mimetype || '') || Inbox.ACCEPT.test(name)) return { kind: 'document', node: d, mime: d.mimetype, name, caption: d.caption };
  }
  return null;
}

async function onMessages(ev) {
  if (!ctx) return;
  const { db, FILES } = ctx;
  const cfg = settings(db);
  for (const m of ev.messages || []) {
    try {
      if (!m.message || m.key.remoteJid === 'status@broadcast') continue;
      const media = mediaOf(m); if (!media) continue;
      const jid = m.key.remoteJid;
      const chatName = m.pushName || jid.split('@')[0];
      noteChat(db, jid, jid.endsWith('@g.us') ? null : chatName);
      const selected = cfg.mode === 'all' || cfg.chats.includes(jid);
      const pdfOk = cfg.pdfFromAll && media.kind === 'document';
      if (!selected && !pdfOk) continue;
      const buffer = await lib().downloadMediaMessage(m, 'buffer', {});
      const id = Inbox.addFile(db, FILES, { buffer, name: media.name, mime: media.mime, source: 'whatsapp', from: `ווטסאפ: ${chatName}`, subject: media.caption || null, date: new Date((Number(m.messageTimestamp) || Date.now() / 1000) * 1000).toISOString() });
      if (id && ctx.AI && ctx.AI.enabled()) Inbox.extractPending(db, FILES, ctx.AI).catch(() => { });
    } catch (e) { console.error('whatsapp message', e.message); }
  }
}

async function start(c) {
  ctx = c;
  if (st.sock) return status();
  const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } = lib();
  fs.mkdirSync(c.dir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(c.dir);
  st.state = 'connecting'; st.error = null;
  const sock = makeWASocket({
    auth: state, logger: require('pino')({ level: 'silent' }), printQRInTerminal: false,
    markOnlineOnConnect: false, syncFullHistory: false, browser: Browsers ? Browsers.ubuntu('Heshbon') : ['Heshbon', 'Chrome', '1.0'],
  });
  st.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.qr) { st.qr = await require('qrcode').toDataURL(u.qr, { margin: 1, width: 280 }); st.state = 'qr'; }
    if (u.connection === 'open') { st.state = 'connected'; st.qr = null; st.me = sock.user && (sock.user.name || sock.user.id); }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      st.sock = null;
      if (code === DisconnectReason.loggedOut) { st.state = 'off'; st.me = null; fs.rmSync(c.dir, { recursive: true, force: true }); saveSettings(c.db, { ...settings(c.db), enabled: false }); }
      else if (!settings(c.db).enabled) { st.state = 'off'; st.qr = null; }
      else { st.state = 'reconnecting'; setTimeout(() => start(c).catch(e => { st.state = 'error'; st.error = e.message; }), 5000); }
    }
  });
  sock.ev.on('messages.upsert', (ev) => { if (ev.type === 'notify') onMessages(ev); });
  return status();
}

async function stop(db, { logout = false } = {}) {
  saveSettings(db, { ...settings(db), enabled: false });
  const s = st.sock; st.sock = null;
  if (s) { try { if (logout) await s.logout(); else s.end(); } catch { } }
  if (logout && ctx) fs.rmSync(ctx.dir, { recursive: true, force: true });
  st.state = 'off'; st.qr = null; if (logout) st.me = null;
}

function status() { return { state: st.state, qr: st.qr, me: st.me, error: st.error }; }

// בהפעלת השרת: אם היה מחובר — מתחבר שוב לבד
function resume(c) { if (settings(c.db).enabled && fs.existsSync(path.join(c.dir, 'creds.json'))) start(c).catch(e => { st.state = 'error'; st.error = e.message; }); else ctx = c; }

module.exports = { start, stop, status, resume, settings, saveSettings, seen };
