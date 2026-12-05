// חיבור לווטסאפ של המשתמש (כמו "ווטסאפ ווב"): סורקים קוד QR פעם אחת,
// ומאותו רגע כל חשבונית (תמונה או PDF) שמגיעה מהצ'אטים שנבחרו נכנסת לתיבת הקליטה.
// התוכנה רק קוראת — לא שולחת הודעות, לא מסמנת "נקרא" ולא מופיעה "מחובר".
// אפשר לחבר כמה מספרים: לכל מספר מזהה (main = הראשון), תיקיית התחברות משלו, הגדרות ורשימת צ'אטים משלו.
const fs = require('fs');
const path = require('path');
const Inbox = require('./inbox');
const Leads = require('./leads');

let W = null; // הספרייה נטענת רק כשצריך
const lib = () => (W = W || require('@whiskeysockets/baileys'));
let download = (...a) => lib().downloadMediaMessage(...a); // אפשר להחליף בבדיקות
const _setDownload = (fn) => { download = fn; };

const conns = new Map(); // id -> מצב החיבור
const stOf = (id) => { if (!conns.has(id)) conns.set(id, { state: 'off', qr: null, me: null, error: null, sock: null, hist: { got: 0, queued: 0, done: 0, failed: 0, running: false, last: null } }); return conns.get(id); };
let ctx = null; // { db, FILES, AI, dir }
const dirOf = (id) => (id === 'main' ? ctx.dir : path.join(ctx.dir, 'n-' + id)); // הראשון נשאר בתיקייה המקורית
// צ'אט של מספר נוסף נשמר עם קידומת המספר, כדי ששני מספרים לא יתערבבו
const ckey = (id, jid) => (id === 'main' ? jid : `${id}|${jid}`);
const cidOf = (key) => (key.includes('|') ? key.split('|')[0] : 'main');
const jidOf = (key) => (key.includes('|') ? key.split('|').slice(1).join('|') : key);

function readAll(db) {
  const raw = (db.prepare(`SELECT value FROM settings WHERE key = 'wa_settings'`).get() || {}).value;
  return raw ? JSON.parse(raw) : {};
}
function settings(db, id = 'main') {
  const all = readAll(db);
  const s = id === 'main' ? all : ((all.extra || {})[id] || {});
  const y = new Date().getFullYear();
  return { mode: s.mode || 'selected', chats: s.chats || [], pdfFromAll: s.pdfFromAll !== false, enabled: !!s.enabled, histSince: s.histSince || `${y}-01-01`, histRead: !!s.histRead, label: s.label || (id === 'main' ? 'מספר ראשי' : 'מספר נוסף') };
}
function saveSettings(db, s, id = 'main') {
  const all = readAll(db);
  if (id === 'main') { const { extra } = all; Object.assign(all, s); if (extra) all.extra = extra; }
  else { all.extra = all.extra || {}; all.extra[id] = { ...(all.extra[id] || {}), ...s }; }
  db.prepare(`INSERT INTO settings(key, value) VALUES ('wa_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(all));
}
function ids(db) { return ['main', ...Object.keys(readAll(db).extra || {})]; }
function addNumber(db, label) {
  const id = 'n' + Date.now().toString(36);
  saveSettings(db, { label: String(label || '').trim() || 'מספר נוסף', enabled: false }, id);
  return id;
}
function removeNumber(db, id) {
  if (id === 'main') return;
  const all = readAll(db); if (all.extra) delete all.extra[id];
  db.prepare(`INSERT INTO settings(key, value) VALUES ('wa_settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(all));
}

// רשימת צ'אטים שנשלחו מהם קבצים (כדי לבחור מאיזה לאסוף)
function seen(db, id = 'main') {
  return db.prepare(`SELECT jid, name, media_count, last_at FROM wa_chats ORDER BY last_at DESC LIMIT 500`).all()
    .filter(c => cidOf(c.jid) === id).slice(0, 200);
}
function noteChat(db, key, name) {
  db.prepare(`INSERT INTO wa_chats(jid, name, media_count, last_at) VALUES (?,?,1,datetime('now'))
    ON CONFLICT(jid) DO UPDATE SET name = COALESCE(excluded.name, name), media_count = media_count + 1, last_at = datetime('now')`).run(key, name || null);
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

const wanted = (cfg, key, kind) => cfg.mode === 'all' || cfg.chats.includes(key) || (cfg.pdfFromAll && kind === 'document');

async function onMessages(id, ev) {
  if (!ctx) return;
  const { db, FILES } = ctx;
  const cfg = settings(db, id);
  for (const m of ev.messages || []) {
    try {
      if (!m.message || m.key.remoteJid === 'status@broadcast') continue;
      const media = mediaOf(m);
      const jid = m.key.remoteJid; const key = ckey(id, jid);
      const chatName = m.pushName || jid.split('@')[0];
      // הודעת טקסט: רק בדיקה אם זו בקשה להצעת מחיר (למודול המתכות, אם הופעל)
      if (!media) { Leads.fromWhatsApp(db, m, chatName).catch((e) => console.error('lead wa', e.message)); continue; }
      noteChat(db, key, jid.endsWith('@g.us') ? null : chatName);
      if (!wanted(cfg, key, media.kind)) { Leads.fromWhatsApp(db, m, chatName).catch(() => { }); continue; }
      const buffer = await download(m, 'buffer', {});
      Leads.fromWhatsApp(db, m, chatName, { name: media.name, mime: media.mime, buffer }).catch(() => { });
      const nid = Inbox.addFile(db, FILES, { buffer, name: media.name, mime: media.mime, source: 'whatsapp', from: `ווטסאפ: ${chatName}`, subject: media.caption || null, date: new Date((Number(m.messageTimestamp) || Date.now() / 1000) * 1000).toISOString() });
      if (nid && ctx.AI && ctx.AI.enabled()) Inbox.extractPending(db, FILES, ctx.AI).catch(() => { });
    } catch (e) { console.error('whatsapp message', e.message); }
  }
}

// ---------- סריקה אחורה (היסטוריה) ----------
// בחיבור הראשון ווטסאפ שולח את ההיסטוריה. שומרים כל הודעה עם קובץ מהתאריך שנבחר,
// ומורידים: PDF מכל הצ'אטים (אם מסומן), תמונות רק מהצ'אטים שנבחרו. צ'אט שנבחר אחר כך — נסרק מההיסטוריה ששמורה.
function onHistory({ messages = [], chats = [] }, id = 'main') {
  if (!ctx) return;
  const { db } = ctx; const cfg = settings(db, id); const st = stOf(id);
  const since = Date.parse(cfg.histSince) / 1000 || 0;
  const names = Object.fromEntries((chats || []).filter(c => c.id).map(c => [c.id, c.name || c.subject || null]));
  const ins = db.prepare(`INSERT OR IGNORE INTO wa_history(id, jid, ts, kind, msg) VALUES (?,?,?,?,?)`);
  for (const m of messages) {
    try {
      if (!m.message || !m.key || m.key.remoteJid === 'status@broadcast') continue;
      const ts = Number(m.messageTimestamp) || 0; if (ts < since) continue;
      const media = mediaOf(m); if (!media) continue;
      const jid = m.key.remoteJid; const key = ckey(id, jid);
      st.hist.got++;
      if (ins.run(`${key}|${m.key.id}`, key, ts, media.kind, JSON.stringify(m, lib().BufferJSON.replacer)).changes) noteChat(db, key, names[jid] || (jid.endsWith('@g.us') ? null : m.pushName) || null);
    } catch { }
  }
  st.hist.last = new Date().toISOString();
  processHistory();
}

// מוריד מההיסטוריה ששמורה את מה שמתאים להגדרות של כל מספר (אחד אחד, בלי להעמיס)
let histRunning = false;
async function processHistory() {
  if (!ctx || histRunning) return;
  histRunning = true;
  try {
    const { db, FILES } = ctx;
    for (;;) {
      const cfgs = Object.fromEntries(ids(db).map(i => [i, settings(db, i)]));
      const rows = db.prepare(`SELECT * FROM wa_history WHERE status = 'pending' ORDER BY ts DESC LIMIT 400`).all()
        .filter(r => cfgs[cidOf(r.jid)] && wanted(cfgs[cidOf(r.jid)], r.jid, r.kind)).slice(0, 200);
      if (!rows.length) break;
      for (const r of rows) {
        const id = cidOf(r.jid); const st = stOf(id); st.hist.running = true;
        try {
          const m = JSON.parse(r.msg, lib().BufferJSON.reviver); const media = mediaOf(m);
          const opts = { logger: require('pino')({ level: 'silent' }), reuploadRequest: st.sock ? st.sock.updateMediaMessage : async (x) => x };
          const buffer = await download(m, 'buffer', {}, opts);
          const chat = db.prepare('SELECT name FROM wa_chats WHERE jid = ?').get(r.jid);
          Inbox.addFile(db, FILES, { buffer, name: media.name.replace(/whatsapp-\d+/, `whatsapp-${r.ts}`), mime: media.mime, source: 'whatsapp', from: `ווטסאפ: ${(chat && chat.name) || jidOf(r.jid).split('@')[0]}`, subject: media.caption || null, date: new Date(r.ts * 1000).toISOString(), no_ai: !cfgs[id].histRead });
          db.prepare(`UPDATE wa_history SET status = 'done', msg = '{}' WHERE id = ?`).run(r.id); st.hist.done++;
        } catch (e) { db.prepare(`UPDATE wa_history SET status = 'failed', error = ? WHERE id = ?`).run(String(e.message || e).slice(0, 200), r.id); st.hist.failed++; }
        await new Promise(res => setTimeout(res, 400));
      }
    }
    if (ctx.AI && ctx.AI.enabled()) Inbox.extractPending(db, FILES, ctx.AI).catch(() => { });
  } finally { histRunning = false; for (const st of conns.values()) st.hist.running = false; }
}
function historyStats(db, id = 'main') {
  const rows = db.prepare(`SELECT jid, status FROM wa_history`).all().filter(r => cidOf(r.jid) === id);
  const r = rows.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {});
  return { ...stOf(id).hist, running: histRunning && stOf(id).hist.running, pending: r.pending || 0, done: r.done || 0, failed: r.failed || 0, total: rows.length };
}

async function start(c, id = 'main') {
  ctx = c;
  const st = stOf(id);
  if (st.sock) return status(id);
  const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers } = lib();
  const dir = dirOf(id);
  fs.mkdirSync(dir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(dir);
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
      if (code === DisconnectReason.loggedOut) { st.state = 'off'; st.me = null; wipeAuth(id); saveSettings(c.db, { enabled: false }, id); }
      else if (!settings(c.db, id).enabled) { st.state = 'off'; st.qr = null; }
      else { st.state = 'reconnecting'; setTimeout(() => start(c, id).catch(e => { st.state = 'error'; st.error = e.message; }), 5000); }
    }
  });
  sock.ev.on('messages.upsert', (ev) => { if (ev.type === 'notify') onMessages(id, ev); });
  sock.ev.on('messaging-history.set', (ev) => { try { onHistory(ev, id); } catch (e) { console.error('whatsapp history', e.message); } });
  return status(id);
}

// מחיקת פרטי ההתחברות של מספר (לא נוגעים בתיקיות של מספרים אחרים)
function wipeAuth(id) {
  if (!ctx) return;
  const dir = dirOf(id);
  if (id === 'main') { for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (!f.startsWith('n-')) fs.rmSync(path.join(dir, f), { recursive: true, force: true }); }
  else fs.rmSync(dir, { recursive: true, force: true });
}

async function stop(db, { logout = false, id = 'main' } = {}) {
  saveSettings(db, { enabled: false }, id);
  const st = stOf(id); const s = st.sock; st.sock = null;
  if (s) { try { if (logout) await s.logout(); else s.end(); } catch { } }
  if (logout) wipeAuth(id);
  st.state = 'off'; st.qr = null; if (logout) st.me = null;
}

function status(id = 'main') { const st = stOf(id); return { id, state: st.state, qr: st.qr, me: st.me, error: st.error }; }
function anyConnected() { return [...conns.values()].some(s => s.state === 'connected'); }

// בהפעלת השרת: כל מספר שהיה מחובר — מתחבר שוב לבד
function resume(c) {
  ctx = c;
  for (const id of ids(c.db)) {
    if (settings(c.db, id).enabled && fs.existsSync(path.join(dirOf(id), 'creds.json'))) start(c, id).catch(e => { const st = stOf(id); st.state = 'error'; st.error = e.message; });
  }
}

module.exports = { _setDownload, onHistory, processHistory, historyStats, start, stop, status, resume, settings, saveSettings, seen, ids, addNumber, removeNumber, anyConnected };
