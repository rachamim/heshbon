// בקשות להצעת מחיר שמגיעות במייל או בווטסאפ — מועברות למודול "תכנון ותמחור מתכות" של החברה.
// פועל רק אם יש חברה שהמודול פעיל לה. בלי זה: לא נבדק כלום, לא נשלח כלום, ואין עלות.
// סינון בשני שלבים: מילות מפתח (חינם), ואז Claude מאשר שזו באמת בקשה להצעת מחיר (רק אם יש מפתח).
// אם המודול לא זמין — הבקשה נשמרת כאן ונשלחת שוב אחר כך. heshbon לא נפגעת.
const crypto = require('crypto');
const MOD = require('./modules');

const MODULE = 'metal';
const KW = /הצע(ת|ות)\s*מחיר|הצעה\s+ל|לתמחר|תמחור|כמה\s+(זה\s+)?(יעלה|עולה|יעלו|עולים)|מחיר\s+ל|בקשה\s+להצעה|כתב\s+כמויות|\bquote\b|quotation|\bRFQ\b|DMRI:/i;
const MAX_FILES_BYTES = 12 * 1024 * 1024;

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS module_leads (id INTEGER PRIMARY KEY, ref TEXT UNIQUE NOT NULL, company_id INTEGER, module TEXT NOT NULL,
    status TEXT NOT NULL, payload TEXT, tries INTEGER NOT NULL DEFAULT 0, error TEXT, created_at TEXT DEFAULT (datetime('now')), sent_at TEXT)`);
}

// חברות פעילות שהמודול פעיל להן
const targets = (db) => db.prepare('SELECT id FROM companies WHERE active = 1').all().map(c => c.id).filter(id => MOD.enabled(db, id).includes(MODULE));
function pickCompany(db, hint) {
  const t = targets(db);
  if (hint && t.includes(Number(hint))) return Number(hint);
  return t.length === 1 ? t[0] : null; // כמה חברות עם המודול ותיבה כללית — לא מנחשים
}
const looksLike = (text) => KW.test(String(text || ''));

let aiAsk = null; // אפשר להחליף בבדיקות
const _setAsk = (fn) => { aiAsk = fn; };
async function classify(text) {
  const AI = require('./ai');
  const ask = aiAsk || (AI.enabled() ? AI.ask : null);
  if (!ask) return { is_request: true };
  const out = await ask(`זו הודעה שהגיעה למסגרייה (עבודות מתכת: משקופים, עוגנים, סככות, מעקות, שערים וכו'). האם זו בקשה של לקוח לקבל הצעת מחיר או תמחור לעבודה? החזר JSON בלבד:
{"is_request": true/false, "customer": "שם הלקוח או החברה אם מופיע", "phone": "", "email": "", "summary": "שורה-שתיים: מה מבקשים, מידות וכמויות אם יש"}
ההודעה:
${String(text).slice(0, 6000)}`, 500);
  const m = String(out).match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : { is_request: false };
}

// msg: { ref, source: 'email'|'whatsapp', company_id?, from, subject, text, date, files: [{ name, mime, buffer }] }
async function consider(db, msg) {
  if (!targets(db).length) return null;
  if (!msg || !msg.ref || db.prepare('SELECT 1 FROM module_leads WHERE ref = ?').get(msg.ref)) return null;
  const body = [msg.subject, msg.text].filter(Boolean).join('\n');
  if (!looksLike(body)) return null;
  const cid = pickCompany(db, msg.company_id);
  if (!cid) return null;
  let info = { is_request: true };
  if (!/DMRI:/.test(body)) { try { info = await classify(body); } catch (e) { info = { is_request: true, summary: '' }; } }
  if (!info.is_request) { db.prepare(`INSERT OR IGNORE INTO module_leads(ref, company_id, module, status) VALUES (?,?,?, 'not_request')`).run(msg.ref, cid, MODULE); return null; }
  let size = 0; const files = [];
  for (const f of msg.files || []) {
    if (!f.buffer || size + f.buffer.length > MAX_FILES_BYTES) continue;
    size += f.buffer.length; files.push({ name: f.name, mime: f.mime, data: f.buffer.toString('base64') });
  }
  const lead = { ref: crypto.createHash('sha256').update(msg.ref).digest('hex').slice(0, 32), source: msg.source, from: msg.from || '', subject: msg.subject || '', text: String(msg.text || '').slice(0, 20000),
    date: msg.date || new Date().toISOString(), summary: info.summary || '', customer: info.customer || '', phone: info.phone || '', email: info.email || '', files };
  const r = db.prepare(`INSERT OR IGNORE INTO module_leads(ref, company_id, module, status, payload) VALUES (?,?,?, 'pending', ?)`).run(msg.ref, cid, MODULE, JSON.stringify(lead));
  if (!r.changes) return null;
  await flush(db);
  return Number(r.lastInsertRowid);
}

async function send(db, row) {
  const iat = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ v: 1, aud: row.module, cid: row.company_id, iat, exp: iat + 300, nonce: crypto.randomBytes(12).toString('hex'), lead: JSON.parse(row.payload) }));
  const r = await fetch(`${MOD.urlOf(row.module)}/api/heshbon/lead`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-heshbon-sig': MOD.sign(db, body) }, body, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`המודול החזיר ${r.status}`);
}

let flushing = false;
async function flush(db) {
  if (flushing) return; flushing = true;
  try {
    for (const row of db.prepare(`SELECT * FROM module_leads WHERE status = 'pending' AND tries < 20 ORDER BY id LIMIT 20`).all()) {
      try {
        await send(db, row);
        // אחרי שנשלח — לא שומרים כאן את תוכן ההודעה והקבצים
        db.prepare(`UPDATE module_leads SET status = 'sent', sent_at = datetime('now'), payload = NULL, error = NULL WHERE id = ?`).run(row.id);
      } catch (e) {
        db.prepare('UPDATE module_leads SET tries = tries + 1, error = ? WHERE id = ?').run(String(e.message || e).slice(0, 300), row.id);
      }
    }
  } finally { flushing = false; }
}

// ---------- מקורות ----------
const ATT = /^(application\/pdf|image\/)/i;
function fromMail(db, cfg, mail) {
  const d = mail.date ? mail.date.getTime() : Date.now();
  if (Date.now() - d > 3 * 864e5) return Promise.resolve(null); // רק מיילים חדשים, לא סריקה אחורה
  return consider(db, {
    ref: 'mail:' + (mail.messageId || `${cfg.user || ''}:${d}:${mail.subject || ''}`), source: 'email', company_id: cfg.company_id,
    from: mail.from && mail.from.text, subject: mail.subject, text: mail.text || '', date: new Date(d).toISOString(),
    files: (mail.attachments || []).filter(a => a.content && a.content.length >= 1500 && ATT.test(a.contentType || '')).map(a => ({ name: a.filename || 'attachment', mime: a.contentType, buffer: a.content })),
  });
}
function textOfWa(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg.documentWithCaptionMessage?.message || msg;
  return inner.conversation || inner.extendedTextMessage?.text || inner.imageMessage?.caption || inner.documentMessage?.caption || '';
}
function fromWhatsApp(db, m, chatName, file) {
  if (!m || !m.key || m.key.fromMe) return Promise.resolve(null);
  const text = textOfWa(m); if (!text) return Promise.resolve(null);
  return consider(db, { ref: 'wa:' + m.key.id, source: 'whatsapp', from: `ווטסאפ: ${chatName}`, subject: '', text,
    date: new Date((Number(m.messageTimestamp) || Date.now() / 1000) * 1000).toISOString(), files: file ? [file] : [] });
}

const stats = (db) => db.prepare('SELECT status, COUNT(*) AS n FROM module_leads GROUP BY status').all();

module.exports = { ensure, consider, flush, fromMail, fromWhatsApp, looksLike, targets, stats, _setAsk };
