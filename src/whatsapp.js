// חיבור לווטסאפ של המשתמש (כמו "ווטסאפ ווב"): סורקים קוד QR פעם אחת,
// ומאותו רגע כל חשבונית (תמונה או PDF) שמגיעה מהצ'אטים שנבחרו נכנסת לתיבת הקליטה.
// התוכנה רק קוראת — לא שולחת הודעות, לא מסמנת "נקרא" ולא מופיעה "מחובר".
const fs = require('fs');
const path = require('path');
const Inbox = require('./inbox');

let W = null; // הספרייה נטענת רק כשצריך
const lib = () => (W = W || require('@whiskeysockets/baileys'));
let download = (...a) => lib().downloadMediaMessage(...a); // אפשר להחליף בבדיקות
const _setDownload = (fn) => { download = fn; };

const st = { state: 'off', qr: null, me: null, error: null, sock: null, started: false, hist: { got: 0, queued: 0, done: 0, failed: 0, running: false, last: null } };
let ctx = null; // { db, FILES, AI, dir }

function settings(db) {
  const raw = (db.prepare(`SELECT value FROM settings WHERE key = 'wa_settings'`).get() || {}).value;
  const s = raw ? JSON.parse(raw) : {};
  const y = new Date().getFullYear();
  return { mode: s.mode || 'selected', chats: s.chats || [], pdfFromAll: s.pdfFromAll !== false, enabled: !!s.enabled, histSince: s.histSince || `${y}-01-01`, histRead: !!s.histRead };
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

// ---------- סריקה אחורה (היסטוריה) ----------
// בחיבור הראשון ווטסאפ שולח את ההיסטוריה. שומרים כל הודעה עם קובץ מהתאריך שנבחר,
// ומורידים: PDF מכל הצ'אטים (אם מסומן), תמונות רק מהצ'אטים שנבחרו. צ'אט שנבחר אחר כך — נסרק מההיסטוריה ששמורה.
const wanted = (cfg, jid, kind) => cfg.mode === 'all' || cfg.chats.includes(jid) || (cfg.pdfFromAll && kind === 'document');
function onHistory({ messages = [], chats = [] }) {
  if (!ctx) return;
  const { db } = ctx; const cfg = settings(db);
  const since = Date.parse(cfg.histSince) / 1000 || 0;
  const names = Object.fromEntries((chats || []).filter(c => c.id).map(c => [c.id, c.name || c.subject || null]));
  const ins = db.prepare(`INSERT OR IGNORE INTO wa_history(id, jid, ts, kind, msg) VALUES (?,?,?,?,?)`);
  for (const m of messages) {
    try {
      if (!m.message || !m.key || m.key.remoteJid === 'status@broadcast') continue;
      const ts = Number(m.messageTimestamp) || 0; if (ts < since) continue;
      const media = mediaOf(m); if (!media) continue;
      const jid = m.key.remoteJid;
      st.hist.got++;
      if (ins.run(`${jid}|${m.key.id}`, jid, ts, media.kind, JSON.stringify(m, lib().BufferJSON.replacer)).changes) noteChat(db, jid, names[jid] || (jid.endsWith('@g.us') ? null : m.pushName) || null);
    } catch { }
  }
  st.hist.last = new Date().toISOString();
  processHistory();
}

// מוריד מההיסטוריה ששמורה את מה שמתאים להגדרות (אחד אחד, בלי להעמיס)
async function processHistory() {
  if (!ctx || st.hist.running) return;
  st.hist.running = true;
  try {
    const { db, FILES } = ctx;
    for (;;) {
      const cfg = settings(db);
      const rows = db.prepare(`SELECT * FROM wa_history WHERE status = 'pending' ORDER BY ts DESC LIMIT 200`).all().filter(r => wanted(cfg, r.jid, r.kind));
      if (!rows.length) break;
      st.hist.queued = rows.length;
      for (const r of rows) {
        try {
          const m = JSON.parse(r.msg, lib().BufferJSON.reviver); const media = mediaOf(m);
          const opts = { logger: require('pino')({ level: 'silent' }), reuploadRequest: st.sock ? st.sock.updateMediaMessage : async (x) => x };
          const buffer = await download(m, 'buffer', {}, opts);
          const chat = db.prepare('SELECT name FROM wa_chats WHERE jid = ?').get(r.jid);
          Inbox.addFile(db, FILES, { buffer, name: media.name.replace(/whatsapp-\d+/, `whatsapp-${r.ts}`), mime: media.mime, source: 'whatsapp', from: `ווטסאפ: ${(chat && chat.name) || r.jid.split('@')[0]}`, subject: media.caption || null, date: new Date(r.ts * 1000).toISOString(), no_ai: !cfg.histRead });
          db.prepare(`UPDATE wa_history SET status = 'done', msg = '{}' WHERE id = ?`).run(r.id); st.hist.done++;
        } catch (e) { db.prepare(`UPDATE wa_history SET status = 'failed', error = ? WHERE id = ?`).run(String(e.message || e).slice(0, 200), r.id); st.hist.failed++; }
        await new Promise(res => setTimeout(res, 400));
      }
    }
    if (ctx.AI && ctx.AI.enabled()) Inbox.extractPending(db, FILES, ctx.AI).catch(() => { });
  } finally { st.hist.running = false; st.hist.queued = 0; }
}
function historyStats(db) {
  const r = db.prepare(`SELECT status, COUNT(*) n FROM wa_history GROUP BY status`).all().reduce((a, x) => (a[x.status] = x.n, a), {});
  return { ...st.hist, pending: r.pending || 0, done: r.done || 0, failed: r.failed || 0, total: (r.pending || 0) + (r.done || 0) + (r.failed || 0) };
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
    // היסטוריה מלאה נשלחת רק לחיבור מסוג "מחשב" ורק בסריקה הראשונה של ה-QR
    markOnlineOnConnect: false, syncFullHistory: true, browser: Browsers ? Browsers.macOS('Desktop') : ['Heshbon', 'Desktop', '1.0'],
  });
  st.sock = sock;
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.qr) { st.qr = await require('qrcode').toDataURL(u.qr, { margin: 1, width: 280 }); st.state = 'qr'; }
    if (u.connection === 'open') { st.state = 'connected'; st.qr = null; st.me = sock.user && (sock.user.name || sock.user.id); setTimeout(() => processHistory().catch(() => { }), 3000); }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      st.sock = null;
      if (code === DisconnectReason.loggedOut) { st.state = 'off'; st.me = null; fs.rmSync(c.dir, { recursive: true, force: true }); saveSettings(c.db, { ...settings(c.db), enabled: false }); }
      else if (!settings(c.db).enabled) { st.state = 'off'; st.qr = null; }
      else { st.state = 'reconnecting'; setTimeout(() => start(c).catch(e => { st.state = 'error'; st.error = e.message; }), 5000); }
    }
  });
  sock.ev.on('messages.upsert', (ev) => { if (ev.type === 'notify') onMessages(ev); });
  sock.ev.on('messaging-history.set', (ev) => { try { onHistory(ev); } catch (e) { console.error('whatsapp history', e.message); } });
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

module.exports = { _setDownload, onHistory, processHistory, historyStats, start, stop, status, resume, settings, saveSettings, seen };
