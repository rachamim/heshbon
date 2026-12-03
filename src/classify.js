// סיווג אוטומטי של הוצאות: לומד מכל אישור (ספק ← סוג הוצאה), ומסך בדיקה לרואה החשבון.
// המטרה: מי שאינו מנהל חשבונות לא צריך לדעת סעיפים — ספק מוכר נכנס לבד, וספק חדש נשאל "על מה הכסף?".
const L = require('./ledger');

function init(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS class_memory (
    company_id INTEGER NOT NULL,
    key TEXT NOT NULL,                   -- ח.פ הספק, ואם אין — השם המנורמל
    account_id INTEGER NOT NULL,
    vat_deductible_pct REAL,
    n INTEGER NOT NULL DEFAULT 1,        -- כמה פעמים אושר כך
    updated_at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (company_id, key)
  )`);
  const cols = db.prepare('PRAGMA table_info(documents)').all().map(c => c.name);
  if (!cols.includes('class_src')) db.exec('ALTER TABLE documents ADD COLUMN class_src TEXT');   // learned | ai | user
  if (!cols.includes('reviewed_at')) db.exec('ALTER TABLE documents ADD COLUMN reviewed_at TEXT');
  if (!cols.includes('reviewed_by')) db.exec('ALTER TABLE documents ADD COLUMN reviewed_by TEXT');
}

function keysOf(name, taxId) {
  const out = [];
  const t = String(taxId || '').replace(/\D/g, '');
  if (t.length >= 8) out.push('t:' + t);
  const n = String(name || '').replace(/["'״׳.,()\-]|בע"?מ|ltd|inc/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  if (n.length >= 2) out.push('n:' + n);
  return out;
}

function recall(db, companyId, name, taxId) {
  if (!companyId) return null;
  for (const k of keysOf(name, taxId)) {
    const r = db.prepare(`SELECT m.* FROM class_memory m JOIN accounts a ON a.id = m.account_id AND a.active = 1 AND a.company_id = m.company_id
      WHERE m.company_id = ? AND m.key = ?`).get(companyId, k);
    if (r) return r;
  }
  return null;
}

function learn(db, companyId, { name, taxId, accountId, vatPct }) {
  if (!companyId || !accountId) return;
  const q = db.prepare(`INSERT INTO class_memory(company_id, key, account_id, vat_deductible_pct) VALUES (?,?,?,?)
    ON CONFLICT(company_id, key) DO UPDATE SET n = CASE WHEN account_id = excluded.account_id THEN n + 1 ELSE 1 END,
      account_id = excluded.account_id, vat_deductible_pct = excluded.vat_deductible_pct, updated_at = datetime('now')`);
  for (const k of keysOf(name, taxId)) q.run(companyId, k, Number(accountId), vatPct == null || vatPct === '' ? null : Number(vatPct));
}

// מה שנקרא מהמסמך + מה שנלמד ← הצעת סיווג. מחזיר את ex מעודכן.
function apply(db, companyId, ex) {
  if (!ex || !companyId) return ex;
  const m = recall(db, companyId, ex.supplier_name, ex.supplier_tax_id);
  if (m) { ex.account_id = m.account_id; if (m.vat_deductible_pct != null) ex.vat_deductible_pct = m.vat_deductible_pct; ex.class_src = 'learned'; ex.class_n = m.n; }
  else if (ex.account_id) ex.class_src = ex.account_sure === false ? 'ai_unsure' : 'ai';
  else delete ex.class_src;
  return ex;
}

// מוכן לאישור בלחיצה אחת: חשבונית רגילה בשקלים, עם ספק, תאריך, סכום וסוג הוצאה בטוח
function ready(it) {
  const x = it.extracted || {};
  return it.status === 'new' && !!it.company_id && (it.kind || 'purchase_invoice') === 'purchase_invoice'
    && ['learned', 'ai'].includes(x.class_src) && !!x.account_id && !!x.supplier_name && Number(x.total) > 0 && !!x.date
    && (!x.currency || String(x.currency).toUpperCase() === 'ILS');
}

function bodyFor(it) {
  const x = it.extracted || {};
  return { company_id: it.company_id, kind: 'purchase_invoice', class_src: x.class_src,
    document: { contact_name: x.supplier_name, contact_tax_id: x.supplier_tax_id, date: x.date, number: x.invoice_number, total: x.total,
      vat: x.vat, account_id: x.account_id, vat_deductible_pct: x.vat_deductible_pct ?? 100, allocation_number: x.allocation_number, description: x.description } };
}

// מסך רואה החשבון: הוצאות שנרשמו מתיבת הקליטה ועוד לא נבדקו
function reviewList(db, companyId, { all = false } = {}) {
  return db.prepare(`SELECT d.id, d.date, d.number, d.contact_name, d.contact_tax_id, d.description, d.total, d.net, d.vat, d.vat_deductible_pct,
      d.account_id, a.code AS account_code, a.name AS account_name, d.class_src, d.reviewed_at, d.reviewed_by, d.file_name
    FROM documents d LEFT JOIN accounts a ON a.id = d.account_id
    WHERE d.company_id = ? AND d.kind IN ('purchase_invoice','purchase_credit') AND d.class_src IS NOT NULL AND d.status != 'cancelled'
      ${all ? '' : 'AND d.reviewed_at IS NULL'}
    ORDER BY d.date DESC, d.id DESC LIMIT 1000`).all(companyId);
}

// רואה החשבון משנה סוג הוצאה: מתקן את המסמך ואת פקודת היומן, ולומד לפעם הבאה
function changeAccount(db, companyId, docId, accountId, userName) {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(Number(docId), companyId);
  if (!d) throw L.httpErr(404, 'המסמך לא נמצא');
  const a = db.prepare('SELECT * FROM accounts WHERE id = ? AND company_id = ? AND active = 1').get(Number(accountId), companyId);
  if (!a) throw L.httpErr(400, 'סוג ההוצאה לא נמצא');
  if (!['cogs', 'expense', 'finance', 'other'].includes(a.type) && a.role !== 'fixed_assets') throw L.httpErr(400, 'אפשר לבחור רק סעיף הוצאה');
  const tx = db.transaction(() => {
    if (d.account_id !== a.id) {
      if (d.entry_id) db.prepare('UPDATE journal_lines SET account_id = ? WHERE entry_id = ? AND account_id = ?').run(a.id, d.entry_id, d.account_id);
      db.prepare('UPDATE documents SET account_id = ? WHERE id = ?').run(a.id, d.id);
      require('./db').audit(db, companyId, 'class.change', { doc: d.id, from: d.account_id, to: a.id });
    }
    db.prepare(`UPDATE documents SET reviewed_at = datetime('now'), reviewed_by = ? WHERE id = ?`).run(userName || null, d.id);
    learn(db, companyId, { name: d.contact_name, taxId: d.contact_tax_id, accountId: a.id, vatPct: d.vat_deductible_pct });
  });
  tx();
  return { ok: true };
}

function markReviewed(db, companyId, ids, userName) {
  const q = db.prepare(`UPDATE documents SET reviewed_at = datetime('now'), reviewed_by = ? WHERE id = ? AND company_id = ? AND reviewed_at IS NULL`);
  let n = 0; for (const id of ids || []) n += q.run(userName || null, Number(id), companyId).changes;
  return n;
}

function pendingCount(db, companyId) {
  return db.prepare(`SELECT COUNT(*) n FROM documents WHERE company_id = ? AND kind IN ('purchase_invoice','purchase_credit') AND class_src IS NOT NULL AND reviewed_at IS NULL AND status != 'cancelled'`).get(companyId).n;
}

module.exports = { init, keysOf, recall, learn, apply, ready, bodyFor, reviewList, changeAccount, markReviewed, pendingCount };
