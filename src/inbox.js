// תיבת קליטה: כל מסמך שנכנס (העלאה, מייל, תיקייה) מחכה כאן לאישור.
// שום דבר לא נרשם בספרים בלי שאדם לחץ "אשר".
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const L = require('./ledger');
const D = require('./documents');
const C = require('./classify');

const ACCEPT = /\.(pdf|png|jpe?g|webp|gif|heic)$/i;

function mimeOf(name, mime) {
  if (mime && mime !== 'application/octet-stream') return mime;
  const ext = path.extname(name || '').toLowerCase();
  return { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }[ext] || 'application/octet-stream';
}

// מוסיף קובץ לתיבה. מחזיר את המזהה, או null אם הקובץ כבר קיים (לפי תוכן)
function addFile(db, FILES, f) {
  if (!f.buffer || !f.buffer.length) return null;
  const sha1 = crypto.createHash('sha1').update(f.buffer).digest('hex');
  if (db.prepare('SELECT 1 FROM inbox_items WHERE sha1 = ?').get(sha1)) return null;
  const safe = `inbox-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(f.name || '').slice(0, 8).toLowerCase()}`;
  fs.writeFileSync(path.join(FILES, safe), f.buffer);
  const r = db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, original_name, mime, size, sha1, from_addr, subject, received_at, no_ai)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(f.company_id || null, f.source || 'upload', safe, f.name || safe, mimeOf(f.name, f.mime), f.buffer.length, sha1,
    f.from || null, f.subject || null, f.date || new Date().toISOString(), f.no_ai ? 1 : 0);
  // מכתב מרשות לפי שם הקובץ / נושא המייל / השולח — דחוף מיד, גם לפני קריאה
  try { require('./alerts').mark(db, Number(r.lastInsertRowid)); } catch { }
  return Number(r.lastInsertRowid);
}

function list(db, { status = 'new', company_id, entity } = {}) {
  const where = ['1=1']; const args = [];
  if (status && status !== 'all') { where.push('i.status = ?'); args.push(status); }
  if (company_id) { where.push('(i.company_id = ? OR i.company_id IS NULL)'); args.push(company_id); }
  // לשונית בתיבה: ישות מסוימת בלבד, או "none" = לא ברור לאיזו ישות
  if (entity === 'none') where.push('i.company_id IS NULL');
  else if (entity) { where.push('i.company_id = ?'); args.push(Number(entity)); }
  return db.prepare(`SELECT i.*, c.name AS company_name FROM inbox_items i LEFT JOIN companies c ON c.id = i.company_id
    WHERE ${where.join(' AND ')} ORDER BY (i.urgent IS NULL), i.received_at DESC, i.id DESC LIMIT 500`).all(...args)
    .map(r => { const x = { ...r, extracted: r.extracted ? JSON.parse(r.extracted) : null }; x.ready = C.ready(x); return x; });
}

// מסמכים שעוד לא שויכו לישות: מנסים שוב לפי מה שנקרא בהם (למשל אחרי שנפתח משק בית או נוספה חברה)
// כשיש רק ישות אחת פעילה — אין מה לנחש: הכל שלה
function onlyCompany(db) {
  const r = db.prepare(`SELECT id FROM companies WHERE active = 1`).all();
  return r.length === 1 ? r[0].id : null;
}

function reguess(db) {
  const only = onlyCompany(db);
  if (only) db.prepare(`UPDATE inbox_items SET company_id = ? WHERE status = 'new' AND company_id IS NULL`).run(only);
  const rows = db.prepare(`SELECT id, extracted FROM inbox_items WHERE status = 'new' AND company_id IS NULL AND extracted IS NOT NULL`).all();
  let n = 0;
  for (const r of rows) { let ex; try { ex = JSON.parse(r.extracted); } catch { continue; } const c = guessCompany(db, ex); if (c) { db.prepare('UPDATE inbox_items SET company_id = ? WHERE id = ? AND company_id IS NULL').run(c, r.id); n++; } }
  // ספקים שנלמדו בינתיים ← מעדכנים גם מסמכים שכבר מחכים
  const up = db.prepare('UPDATE inbox_items SET extracted = ? WHERE id = ?');
  for (const r of db.prepare(`SELECT id, company_id, extracted FROM inbox_items WHERE status = 'new' AND company_id IS NOT NULL AND extracted IS NOT NULL`).all()) {
    let ex; try { ex = JSON.parse(r.extracted); } catch { continue; }
    if (ex.class_src === 'learned' && ex.class_n >= 1 && C.recall(db, r.company_id, ex.supplier_name, ex.supplier_tax_id)?.account_id === ex.account_id) continue;
    const before = JSON.stringify([ex.account_id, ex.class_src, ex.vat_deductible_pct]);
    C.apply(db, r.company_id, ex);
    if (JSON.stringify([ex.account_id, ex.class_src, ex.vat_deductible_pct]) !== before) up.run(JSON.stringify(ex), r.id);
  }
  return n;
}

// "קרא את כל מה שלא נקרא": משחרר את הקבצים שנכנסו בלי קריאה
function unreadCount(db) { return db.prepare(`SELECT COUNT(*) n FROM inbox_items WHERE status = 'new' AND extracted IS NULL AND no_ai = 1`).get().n; }
function releaseAll(db, ids = null) {
  if (Array.isArray(ids) && ids.length) { const q = db.prepare('UPDATE inbox_items SET no_ai = 0 WHERE id = ?'); for (const id of ids) q.run(Number(id)); return ids.length; }
  return db.prepare(`UPDATE inbox_items SET no_ai = 0 WHERE status = 'new' AND extracted IS NULL AND no_ai = 1`).run().changes;
}

function counts(db) {
  reguess(db);
  const out = db.prepare(`SELECT status, COUNT(*) n FROM inbox_items GROUP BY status`).all().reduce((a, r) => (a[r.status] = r.n, a), {});
  // כמה ממתינים בכל ישות (לשוניות). null = לא ברור לאיזו ישות
  out.byEntity = db.prepare(`SELECT company_id, COUNT(*) n FROM inbox_items WHERE status = 'new' GROUP BY company_id`).all()
    .reduce((a, r) => (a[r.company_id == null ? 'none' : r.company_id] = r.n, a), {});
  out.unread = unreadCount(db);
  return out;
}

// מזהה לאיזו חברה המסמך שייך לפי ח.פ או שם הלקוח שמופיע בו
function guessCompany(db, ex) {
  const companies = db.prepare('SELECT id, name, vat_id FROM companies').all();
  const tid = String(ex.buyer_tax_id || '').replace(/\D/g, '');
  if (tid) { const c = companies.find(c => c.vat_id && c.vat_id.replace(/\D/g, '') === tid); if (c) return c.id; }
  // שם הקונה לפי מילות הזיהוי של החברה (כולל שם באנגלית, למשל "Smarti AAR Ltd")
  const bnl = String(ex.buyer_name || '').replace(/["'״׳.,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (bnl.length >= 4) {
    const cp = db.prepare(`SELECT p.company_id, p.hints FROM parties p JOIN companies c ON c.id = p.company_id WHERE p.kind = 'company' AND c.active = 1 AND p.hints IS NOT NULL`).all()
      .filter(p => String(p.hints).split(',').map(h => h.replace(/["'״׳.,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()).some(h => h.length >= 4 && (bnl.includes(h) || h.includes(bnl))));
    if (cp.length === 1) return cp[0].company_id;
  }
  // מסמך על שם אדם (ת.ז או שם) ← משק הבית שלו
  const homes = db.prepare(`SELECT c.id, p.name, p.id_number, p.hints FROM companies c JOIN parties p ON p.id = c.owner_party_id WHERE c.entity_type = 'household' AND c.active = 1`).all();
  if (tid) { const h = homes.find(h => h.id_number && h.id_number.replace(/\D/g, '') === tid); if (h) return h.id; }
  const bn = String(ex.buyer_name || '').replace(/["'״׳.]/g, '').replace(/\s+/g, ' ').trim();
  if (bn.length >= 4) { const low = bn.toLowerCase(); const h = homes.find(h => [h.name, ...String(h.hints || '').split(',')].map(n => String(n || '').replace(/["'״׳.]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()).some(n => n.length >= 4 && (low.includes(n) || n.includes(low)))); if (h) return h.id; }
  const nm = String(ex.buyer_name || '').replace(/["'״׳.\s]|בע"?מ/g, '');
  if (nm.length >= 3) {
    const c = companies.find(c => { const n = c.name.replace(/["'״׳.\s]|בע"?מ/g, ''); return n.includes(nm) || nm.includes(n); });
    if (c) return c.id;
  }
  return onlyCompany(db);
}

// קריאה אוטומטית של מסמך אחד (אם יש מפתח AI)
async function extract(db, FILES, AI, id) {
  const it = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id);
  if (!it || !AI.enabled()) return null;
  try {
    const buf = fs.readFileSync(path.join(FILES, it.file_name));
    const cidForAccounts = it.company_id || (db.prepare('SELECT id FROM companies WHERE active = 1 ORDER BY id LIMIT 1').get() || {}).id;
    const accounts = cidForAccounts ? db.prepare('SELECT * FROM accounts WHERE company_id = ? AND active = 1').all(cidForAccounts) : [];
    const ex = await AI.extractInvoice(buf, it.mime, accounts);
    const kind = { invoice: 'purchase_invoice', receipt: 'receipt', work_order: 'work_order', bill: 'bill' }[ex.doc_type] || (ex.total ? 'purchase_invoice' : 'other');
    const company = it.company_id || guessCompany(db, ex);
    // מספר החשבון שהוצע שייך לחברה שלפיה נבנתה הרשימה; אם החברה אחרת — לא משתמשים בו
    if (company && company !== cidForAccounts) delete ex.account_id;
    // ספק שכבר אושר בעבר ← אותו סוג הוצאה כמו בפעם הקודמת
    C.apply(db, company, ex);
    db.prepare('UPDATE inbox_items SET extracted = ?, extract_error = NULL, kind = COALESCE(kind, ?), company_id = ? WHERE id = ?').run(JSON.stringify(ex), kind, company, id);
    // חשבון לתשלום (חשמל, ארנונה, דוח...) ← נכנס גם למרכז התשלומים
    if (kind === 'bill') { try { require('./bills').fromInbox(db, { ...it, company_id: company }, ex); } catch { } }
    // ממייל / ווטסאפ אישי: מה שאינו חשבונית, קבלה או הזמנה — מוסתר לבד (אפשר להחזיר בלשונית "הוסתר")
    const onlyDocs = (db.prepare(`SELECT value FROM settings WHERE key = 'inbox_only_docs'`).get() || { value: '1' }).value !== '0';
    // מכתב מרשות (עיקול, דרישת תשלום...) — דחוף, ולעולם לא מוסתר
    const notice = require('./alerts').noticeOf(it, ex);
    if (notice) db.prepare('UPDATE inbox_items SET urgent = ? WHERE id = ?').run(notice, id);
    else if (onlyDocs && ['email', 'whatsapp'].includes(it.source) && kind === 'other') db.prepare(`UPDATE inbox_items SET status = 'ignored', note = COALESCE(note, 'הוסתר לבד: לא נראה כמו חשבונית') WHERE id = ?`).run(id);
    return ex;
  } catch (e) {
    db.prepare('UPDATE inbox_items SET extract_error = ? WHERE id = ?').run(e.message, id);
    return null;
  }
}

// מעבר על כל המסמכים החדשים שעוד לא נקראו (אחד אחרי השני)
let running = false;
async function extractPending(db, FILES, AI) {
  if (running || !AI.enabled()) return 0;
  running = true; let n = 0;
  try {
    for (;;) {
      const ids = db.prepare(`SELECT id FROM inbox_items WHERE status = 'new' AND extracted IS NULL AND extract_error IS NULL AND no_ai = 0 AND mime IN ('application/pdf','image/png','image/jpeg','image/webp','image/gif') ORDER BY id LIMIT 30`).all().map(r => r.id);
      if (!ids.length) break;
      for (const id of ids) { if (await extract(db, FILES, AI, id)) n++; else db.prepare(`UPDATE inbox_items SET extract_error = COALESCE(extract_error, 'לא נקרא') WHERE id = ? AND extracted IS NULL`).run(id); }
    }
  } finally { running = false; }
  return n;
}

function update(db, id, data) {
  const it = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id);
  if (!it) throw L.httpErr(404, 'לא נמצא');
  db.prepare('UPDATE inbox_items SET company_id = ?, kind = ?, note = ? WHERE id = ?')
    .run(data.company_id !== undefined ? (data.company_id || null) : it.company_id, data.kind !== undefined ? data.kind : it.kind, data.note !== undefined ? data.note : it.note, id);
}

// אישור: חשבונית ספק נרשמת כהוצאה; מסמך אחר נשמר בארכיון של החברה
function approve(db, id, body) {
  const it = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id);
  if (!it) throw L.httpErr(404, 'לא נמצא');
  if (it.status !== 'new') throw L.httpErr(400, 'המסמך כבר טופל');
  const companyId = Number(body.company_id || it.company_id);
  if (!companyId) throw L.httpErr(400, 'בחר לאיזו חברה המסמך שייך');
  const kind = body.kind || it.kind || 'purchase_invoice';
  const tx = db.transaction(() => {
    let docId = null;
    let cross = null;
    if (kind === 'purchase_invoice' || kind === 'purchase_credit') {
      const doc = body.document || {};
      const r = D.createDocument(db, companyId, { ...doc, kind, file_name: it.file_name });
      docId = r.id;
      // לומדים: הספק הזה ← סוג ההוצאה הזה. ומסמנים לבדיקת רואה החשבון
      const made = db.prepare('SELECT account_id, vat_deductible_pct FROM documents WHERE id = ?').get(docId);
      if (doc.account_id) C.learn(db, companyId, { name: doc.contact_name, taxId: doc.contact_tax_id, accountId: made.account_id, vatPct: made.vat_deductible_pct });
      db.prepare('UPDATE documents SET class_src = ? WHERE id = ?').run(['learned', 'ai', 'ai_unsure', 'user'].includes(body.class_src) ? body.class_src : 'user', docId);
      var preStartMsg = r.pre_start ? r.warnings[r.warnings.length - 1] : null;
      // שולם בכרטיס של ישות אחרת ← חוב בין הישויות (הלוואת בעלים / משיכת בעלים)
      const ex = it.extracted ? JSON.parse(it.extracted) : {};
      if (kind === 'purchase_invoice' && body.card_id !== '' && body.card_id !== 0) cross = require('./cards').onDocument(db, docId, body.card_id ? { cardId: body.card_id } : { last4: [ex.card_last4, ex.card_last4_alt].filter(Boolean) });
    }
    if (kind === 'bill') { const ex = it.extracted ? JSON.parse(it.extracted) : {}; require('./bills').fromInbox(db, { ...it, company_id: companyId }, { ...ex, doc_type: 'bill' }); }
    db.prepare(`UPDATE inbox_items SET status = 'done', company_id = ?, kind = ?, document_id = ?, note = COALESCE(?, note) WHERE id = ?`)
      .run(companyId, kind, docId, body.note || null, id);
    return { ok: true, document_id: docId, cross, note: typeof preStartMsg !== 'undefined' ? preStartMsg : null };
  });
  const out = tx();
  if (out.document_id) { try { require('./missing').autoMatch(db, companyId); } catch { } }
  return out;
}

// "אשר את כל המוכנים": ספקים מוכרים וסיווג בטוח — בלחיצה אחת. מה שנכשל נשאר בתיבה
function approveReady(db, ids = null) {
  let items = list(db, { status: 'new' }).filter(C.ready);
  if (Array.isArray(ids) && ids.length) { const set = new Set(ids.map(Number)); items = items.filter(i => set.has(i.id)); }
  const out = { done: 0, failed: [] };
  for (const it of items) {
    try { approve(db, it.id, C.bodyFor(it)); out.done++; }
    catch (ex) { out.failed.push({ id: it.id, name: (it.extracted || {}).supplier_name, error: ex.message }); }
  }
  return out;
}

function ignore(db, id) { db.prepare(`UPDATE inbox_items SET status = 'ignored' WHERE id = ? AND status = 'new'`).run(id); }
function restore(db, id) {
  const it = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id);
  if (it && it.document_id) throw L.httpErr(400, 'המסמך כבר נרשם כהוצאה. כדי לבטל — בטל את ההוצאה במסך ההוצאות.');
  db.prepare(`UPDATE inbox_items SET status = 'new' WHERE id = ?`).run(id);
}

module.exports = { approveReady, unreadCount, releaseAll, reguess, ACCEPT, addFile, list, counts, extract, extractPending, update, approve, ignore, restore, guessCompany, mimeOf };
