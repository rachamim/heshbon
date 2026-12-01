// מצב עמותה / איגוד (מלכ"ר)
// מקורות:
// - חוק מע"מ, סעיף 1 (הגדרת מלכ"ר) וסעיף 4 (מס שכר). מלכ"ר לא גובה מע"מ ולא מקזז מע"מ תשומות.
// - מס שכר למלכ"ר: 7.5% מהשכר (חוק מע"מ ותקנות שיעור המס). ⚠ תקרת פטור ממס שכר ומועד/טופס הדיווח — לבדיקה מול רו"ח, לא מוחל אוטומטית.
// - סעיף 46 (קבלות תרומה ודיווח ל"תרומות ישראל") — לא מופעל עד שיתקבל אישור.
const L = require('./ledger');

const PAYROLL_TAX_RATE = 7.5;

// חשבונות שנוספים לעמותה (בנוסף למבנה הרגיל)
const NP_ACCOUNTS = [
  ['2240', 'מס שכר לתשלום', 'liability', 'payroll_tax_payable', 'מוסדות'],
  ['4200', 'דמי חבר', 'income', null, 'הכנסות מפעילות'],
  ['4210', 'דמי רישום ספורטאים', 'income', null, 'הכנסות מפעילות'],
  ['4220', 'קורסים וסדנאות', 'income', null, 'הכנסות מפעילות'],
  ['4230', 'תחרויות ואירועים', 'income', null, 'הכנסות מפעילות'],
  ['4300', 'תמיכות משרד התרבות והספורט', 'income', null, 'תמיכות'],
  ['4310', 'תמיכות רשויות מקומיות', 'income', null, 'תמיכות'],
  ['4400', 'תרומות', 'income', null, 'תרומות'],
  ['6050', 'מס שכר', 'expense', 'payroll_tax', 'שכר'],
  ['7300', 'אולמות ומתקני אימון', 'expense', null, 'הוצאות פעילות'],
  ['7310', 'ציוד ותלבושות', 'expense', null, 'הוצאות פעילות'],
  ['7320', 'נסיעות ותחרויות', 'expense', null, 'הוצאות פעילות'],
  ['7330', 'ביטוח ספורטאים', 'expense', null, 'הוצאות פעילות'],
  ['7340', 'דמי חבר באיגודים בינלאומיים', 'expense', null, 'הוצאות פעילות'],
  ['7350', 'שיפוט ומאמנים חיצוניים', 'expense', null, 'הוצאות פעילות'],
];

const isNonprofit = (db, cid) => (db.prepare('SELECT entity_type FROM companies WHERE id = ?').get(cid) || {}).entity_type === 'nonprofit';
// עוסק פטור: לא גובה ולא מקזז מע"מ, מפיק קבלות בלבד, ומשלם מקדמות מס הכנסה כרגיל.
// תקרת המחזור לשנת 2026: 122,833 ₪ (מקור: כל-זכות, "עוסק פטור"; 120,000 ₪ ב-2025). הצהרה שנתית למע"מ עד 31 בינואר.
const EXEMPT_CEILING = { 2025: 120000, 2026: 122833 };
const isExempt = (db, cid) => (db.prepare('SELECT entity_type FROM companies WHERE id = ?').get(cid) || {}).entity_type === 'exempt';
const noVat = (db, cid) => ['nonprofit', 'exempt', 'household'].includes((db.prepare('SELECT entity_type FROM companies WHERE id = ?').get(cid) || {}).entity_type);

function ensureAccounts(db, cid) {
  const ins = db.prepare('INSERT INTO accounts(company_id, code, name, type, role, group_name, taxable) VALUES (?,?,?,?,?,?,0)');
  for (const [code, name, type, role, group] of NP_ACCOUNTS) if (!L.accountByCode(db, cid, code)) ins.run(cid, code, name, type, role, group);
  db.prepare(`UPDATE accounts SET taxable = 0 WHERE company_id = ? AND type = 'income'`).run(cid);
  db.prepare(`UPDATE accounts SET name = 'הכנסות מפעילות (כללי)' WHERE company_id = ? AND role = 'sales' AND name = 'הכנסות ממכירות ושירותים'`).run(cid);
}

// מלכ"ר: אין מע"מ, אין מקדמות מס הכנסה
function applyType(db, cid) {
  if ((db.prepare('SELECT entity_type FROM companies WHERE id = ?').get(cid) || {}).entity_type === 'household') return require('./household').applyType(db, cid);
  if (!isNonprofit(db, cid)) return;
  ensureAccounts(db, cid);
  db.prepare('UPDATE companies SET advance_rate = 0 WHERE id = ?').run(cid);
}

// בדיקה לפני הפקת מסמך
function checkDocument(db, cid, kind) {
  if ((db.prepare('SELECT entity_type FROM companies WHERE id = ?').get(cid) || {}).entity_type === 'household' && ['sale_invoice', 'sale_invoice_receipt', 'sale_credit', 'sale_receipt'].includes(kind))
    throw L.httpErr(400, 'משק בית לא מפיק חשבוניות או קבלות. הכנסה מעסק נרשמת בחברה או בעוסק.');
  if (isExempt(db, cid) && ['sale_invoice', 'sale_invoice_receipt', 'sale_credit'].includes(kind)) throw L.httpErr(400, 'עוסק פטור מפיק קבלות בלבד — לא חשבוניות מס.');
  if (!isNonprofit(db, cid)) return;
  if (['sale_invoice', 'sale_invoice_receipt', 'sale_credit'].includes(kind))
    throw L.httpErr(400, 'עמותה (מלכ"ר) מפיקה קבלות, לא חשבוניות מס. אם יש פעילות עסקית שחייבת במע"מ — זו הכרעה של רואה החשבון, ואז מגדירים אותה בנפרד.');
}

function payrollTax(grossAg) { return Math.round(grossAg * PAYROLL_TAX_RATE / 100); }

// דוח לפי סניף / קבוצה
function byProject(db, cid, year) {
  const rows = db.prepare(`SELECT COALESCE(NULLIF(d.project, ''), 'ללא סניף') AS project,
      SUM(CASE WHEN d.kind IN ('sale_receipt','sale_invoice','sale_invoice_receipt') THEN d.total WHEN d.kind = 'sale_credit' THEN -d.total ELSE 0 END) AS income,
      SUM(CASE WHEN d.kind = 'purchase_invoice' THEN d.total WHEN d.kind = 'purchase_credit' THEN -d.total ELSE 0 END) AS expenses
    FROM documents d WHERE d.company_id = ? AND substr(d.date, 1, 4) = ? AND d.status <> 'cancelled' AND NOT (d.kind = 'sale_receipt' AND d.invoice_link = 1)
    GROUP BY 1 ORDER BY income DESC`).all(cid, String(year));
  return rows.map(r => ({ ...r, balance: r.income - r.expenses }));
}

function projects(db, cid) {
  return db.prepare(`SELECT DISTINCT project FROM documents WHERE company_id = ? AND project IS NOT NULL AND project != '' ORDER BY project`).all(cid).map(r => r.project);
}

// מחזור עוסק פטור בשנה — מול התקרה
function exemptTurnover(db, cid, year) {
  const t = db.prepare(`SELECT COALESCE(SUM(total),0) s FROM documents WHERE company_id = ? AND kind = 'sale_receipt' AND status <> 'cancelled' AND substr(date,1,4) = ?`).get(cid, String(year)).s;
  const ceiling = (EXEMPT_CEILING[year] || EXEMPT_CEILING[2026]) * 100;
  return { year, turnover: t, ceiling, pct: Math.round(t / ceiling * 100) };
}
module.exports = { EXEMPT_CEILING, isExempt, noVat, exemptTurnover, PAYROLL_TAX_RATE, NP_ACCOUNTS, isNonprofit, ensureAccounts, applyType, checkDocument, payrollTax, byProject, projects };
