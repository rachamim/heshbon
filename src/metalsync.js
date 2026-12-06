// חיבור למודול "תכנון ותמחור מתכות" (שלב ג): שלושה דברים, וכולם רק לחברה שהמודול פעיל לה.
// 1. הצעה שאושרה במודול נפתחת כאן כהצעת מחיר במצב "אושרה" — טיוטת חשבונית: מפיקים ממנה חשבונית בלחיצה, אחרי בדיקה של אדם.
// 2. חשבונית ספק שאושרה בתיבת הקליטה נשלחת למודול, שם היא מעדכנת את מחירי החומר.
// 3. תזכורת יומית במייל על הצעות שצריך לעקוב אחריהן (רק אם במודול הוזנה כתובת, ורק אם יש מה לעקוב).
// כל בקשה חתומה במפתח של ההתקנה (כמו הכניסה למודול). בלי מודול פעיל — לא נשלח ולא נשאל כלום.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const MOD = require('./modules');

const MODULE = 'metal';
const MAX_FILE = 10 * 1024 * 1024;
const todayIL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const hourIL = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }).format(new Date()));

function ensure(db) {
  const cols = db.prepare('PRAGMA table_info(proposals)').all().map(c => c.name);
  if (cols.length && !cols.includes('ext_ref')) db.exec('ALTER TABLE proposals ADD COLUMN ext_ref TEXT');
  if (cols.length && !cols.includes('ext_acked')) db.exec('ALTER TABLE proposals ADD COLUMN ext_acked INTEGER DEFAULT 0');
  db.exec(`CREATE TABLE IF NOT EXISTS metal_sync (company_id INTEGER PRIMARY KEY, last_at TEXT, last_error TEXT, follow_day TEXT)`);
}

const targets = (db) => db.prepare('SELECT id, name FROM companies WHERE active = 1').all().filter(c => MOD.enabled(db, c.id).includes(MODULE));

let post = async (url, body, sig) => {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-heshbon-sig': sig }, body, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`המודול החזיר ${r.status}`);
  return r.json();
};
const _setPost = (fn) => { post = fn; };

async function signedPost(db, cid, route, extra) {
  const iat = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ v: 1, aud: MODULE, cid, iat, exp: iat + 300, nonce: crypto.randomBytes(12).toString('hex'), ...extra }));
  return post(`${MOD.urlOf(MODULE)}${route}`, body, MOD.sign(db, body));
}

// הצעה מאושרת מהמודול ← הצעת מחיר מאושרת כאן (פעם אחת לכל הצעה)
function importQuote(db, S, cid, Q) {
  const ref = 'metal:' + Q.id;
  const had = db.prepare('SELECT id, number FROM proposals WHERE company_id = ? AND ext_ref = ?').get(cid, ref);
  if (had) return had;
  const lines = (Q.lines || []).map(l => ({ description: String(l.description || '').slice(0, 300), quantity: Number(l.quantity) || 1, unit_price: Number(l.unit_price) || 0 })).filter(l => l.unit_price > 0);
  if (!lines.length) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(Q.date || '') ? Q.date : todayIL();
  const { id } = S.saveProposal(db, cid, { kind: 'quote', date, contact_name: String(Q.customer || 'לקוח').slice(0, 120), contact_tax_id: Q.tax_id || null,
    description: [`הצעת מחיר ${Q.num || ''} ממודול המתכות`, Q.notes ? String(Q.notes).slice(0, 500) : ''].filter(Boolean).join('\n'), lines });
  db.prepare(`UPDATE proposals SET status = 'approved', approved_at = datetime('now'), approved_name = ?, ext_ref = ? WHERE id = ?`).run(`אושר במודול המתכות${Q.by ? ' על ידי ' + String(Q.by).slice(0, 60) : ''}`, ref, id);
  if (Q.email) db.prepare('UPDATE contacts SET email = COALESCE(email, ?) WHERE company_id = ? AND name = ?').run(String(Q.email), cid, String(Q.customer || ''));
  return db.prepare('SELECT id, number FROM proposals WHERE id = ?').get(id);
}

function followText(f) {
  return [`בוקר טוב. ${f.items.length} הצעות מחיר של ${f.company || 'החברה'} מחכות למעקב היום:`, '',
    ...f.items.map(i => `• ${i.num} · ${i.customer || 'ללא לקוח'}${i.phone ? ' · ' + i.phone : ''} · נשלחה ${i.sent || ''}${i.touches ? ` · ${i.touches} פניות` : ''}`),
    '', `לרשימה המלאה ולרישום פנייה: ${f.url}`, '', 'נשלח אוטומטית מתוכנת החשבונות. מפסיקים במודול המתכות ← מעקב הצעות ← מחיקת כתובת המייל.'].join('\n');
}

let running = false;
async function sync(db, S, smtpSend) {
  if (running) return; running = true;
  try {
    for (const c of targets(db)) {
      try {
        const acks = db.prepare(`SELECT id, number, ext_ref FROM proposals WHERE company_id = ? AND ext_ref LIKE 'metal:%' AND COALESCE(ext_acked, 0) = 0`).all(c.id);
        const r = await signedPost(db, c.id, '/api/heshbon/sync', { acks: acks.map(a => ({ id: a.ext_ref.slice(6), no: a.number, pid: a.id })) });
        if (acks.length) db.prepare(`UPDATE proposals SET ext_acked = 1 WHERE id IN (${acks.map(() => '?').join(',')})`).run(...acks.map(a => a.id));
        let added = 0;
        for (const Q of (r.quotes || []).slice(0, 50)) { try { if (importQuote(db, S, c.id, Q)) added++; } catch (e) { console.error('metal quote', Q.id, e.message); } }
        if (added) { try { require('./db').audit(db, c.id, 'metal.quotes', { added }); } catch { } }
        const f = r.follow || {}, day = todayIL(), st = db.prepare('SELECT follow_day FROM metal_sync WHERE company_id = ?').get(c.id) || {};
        if (smtpSend && f.to && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.to) && (f.items || []).length && hourIL() >= 8 && st.follow_day !== day) {
          const sent = await smtpSend(f.to, `מעקב הצעות מחיר: ${f.items.length} להיום`, followText(f));
          if (sent && sent.sent) db.prepare('INSERT INTO metal_sync(company_id, follow_day) VALUES (?,?) ON CONFLICT(company_id) DO UPDATE SET follow_day = excluded.follow_day').run(c.id, day);
        }
        db.prepare(`INSERT INTO metal_sync(company_id, last_at, last_error) VALUES (?, datetime('now'), NULL) ON CONFLICT(company_id) DO UPDATE SET last_at = excluded.last_at, last_error = NULL`).run(c.id);
      } catch (e) {
        db.prepare(`INSERT INTO metal_sync(company_id, last_error) VALUES (?,?) ON CONFLICT(company_id) DO UPDATE SET last_error = excluded.last_error`).run(c.id, String(e.message || e).slice(0, 300));
      }
    }
  } finally { running = false; }
}

// חשבונית ספק שאושרה בתיבת הקליטה ← למודול (נשלחת דרך תור הבקשות, עם ניסיון חוזר)
function supplierInvoice(db, FILES, inboxId) {
  try {
    const it = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(inboxId);
    if (!it || it.status !== 'done' || !it.document_id || !it.company_id) return null;
    if (!MOD.enabled(db, it.company_id).includes(MODULE)) return null;
    const d = db.prepare('SELECT kind, number, date, contact_name, total FROM documents WHERE id = ?').get(it.document_id);
    if (!d || d.kind !== 'purchase_invoice') return null;
    if (!/^(application\/pdf|image\/(png|jpe?g|webp))$/i.test(it.mime || '')) return null;
    const p = path.join(FILES, it.file_name); if (!fs.existsSync(p) || fs.statSync(p).size > MAX_FILE) return null;
    const ref = 'supinv:' + it.sha1;
    if (db.prepare('SELECT 1 FROM module_leads WHERE ref = ?').get(ref)) return null;
    const payload = { type: 'supinv', ref: crypto.createHash('sha256').update(ref).digest('hex').slice(0, 32), supplier: d.contact_name || '', number: d.number || '', date: d.date || '', total: (d.total || 0) / 100,
      files: [{ name: it.original_name || it.file_name, mime: it.mime, data: fs.readFileSync(p).toString('base64') }] };
    db.prepare(`INSERT OR IGNORE INTO module_leads(ref, company_id, module, status, payload) VALUES (?,?,?, 'pending', ?)`).run(ref, it.company_id, MODULE, JSON.stringify(payload));
    require('./leads').flush(db).catch(() => { });
    return ref;
  } catch (e) { console.error('metal supplier invoice', e.message); return null; }
}

const status = (db) => db.prepare('SELECT * FROM metal_sync').all();
module.exports = { ensure, sync, importQuote, supplierInvoice, status, followText, _setPost, signedPost, targets, todayIL, hourIL };
