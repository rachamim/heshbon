// קבלות על תרומות (עמותה)
// מקור: רשות המסים, "מודל תרומות — תיאור ה-API's", מהדורה 0.4 (12.2025), באתר gov.il (מידע לבתי תוכנה).
//  - עמותה עם אישור לפי סעיף 46 חייבת לדווח על כל תרומה וביטול למערכת "תרומות ישראל" מ-1.1.2026.
//  - המערכת מחזירה מספר דיווח לכל תרומה; מדפיסים אותו על הקבלה יחד עם הנוסח "פרטי התרומה דווחו לרשות המסים".
//  - זהות התורם: ת.ז / ח.פ / מספר ישות; 999999999 = בלי מספר זהות או בעילום שם; 888888888 = תושב חוץ.
//  - אמצעי תשלום: 01 מזומן, 02 המחאה, 03 כרטיס אשראי, 04 העברה בנקאית, 08 הוראת קבע, 10 אמצעי דיגיטלי, 11 שווה כסף.
//  - ביטול: מסמך נפרד (410) עם מספר הדיווח של הקבלה המקורית.
// מצב בתוכנה: החיבור הישיר למערכת (OAuth) עוד לא פעיל — עד אז מדווחים בשירות המקוון של רשות המסים
// ומקלידים כאן את מספר הדיווח, והתוכנה מדפיסה אותו על הקבלה. ⚠ לבדיקה מול רו"ח העמותה.
const L = require('./ledger');

const PAY = { '01': 'מזומן', '02': 'המחאה', '03': 'כרטיס אשראי', '04': 'העברה בנקאית', '08': 'הוראת קבע', '10': 'אמצעי דיגיטלי (ביט, פייבוקס…)', '11': 'שווה כסף' };
const METHOD = { '01': 'cash', '02': 'check', '03': 'credit', '04': 'bank', '08': 'bank', '10': 'bank', '11': 'other' };
const ANON = '999999999', FOREIGN = '888888888';

function init(db) {
  const cols = db.prepare('PRAGMA table_info(documents)').all().map(c => c.name);
  for (const [c, t] of [['donation', 'INTEGER NOT NULL DEFAULT 0'], ['don_report', 'TEXT'], ['don_pay', 'TEXT'], ['from_txn', 'INTEGER']]) if (!cols.includes(c)) db.exec(`ALTER TABLE documents ADD COLUMN ${c} ${t}`);
  const cc = db.prepare('PRAGMA table_info(companies)').all().map(c => c.name);
  if (!cc.includes('sec46_until')) db.exec('ALTER TABLE companies ADD COLUMN sec46_until TEXT');
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
function sec46(db, companyId, date = today()) {
  const c = db.prepare('SELECT sec46_until FROM companies WHERE id = ?').get(companyId);
  return !!(c && c.sec46_until && c.sec46_until >= date);
}

function donationsAccount(db, companyId) {
  return L.accountByCode(db, companyId, '4400') || db.prepare(`SELECT * FROM accounts WHERE company_id = ? AND type = 'income' AND name LIKE '%תרומ%' AND active = 1 ORDER BY code LIMIT 1`).get(companyId);
}

function validDonorId(v) {
  const s = String(v || '').replace(/\D/g, '');
  if (!s) return ANON;
  if (s === ANON || s === FOREIGN) return s;
  if (s.length < 5 || s.length > 9) throw L.httpErr(400, 'מספר זהות / ח.פ של התורם לא תקין (אפשר להשאיר ריק לתרומה בעילום שם)');
  return s.padStart(9, '0');
}

// קבלה על תרומה. אם באה מתנועת בנק — התנועה נסגרת מולה (בלי רישום כפול)
function create(db, companyId, b) {
  const acc = donationsAccount(db, companyId); if (!acc) throw L.httpErr(400, 'אין בחשבונות סעיף "תרומות" — זה זמין לעמותה');
  const pay = PAY[b.pay_code] ? b.pay_code : '04';
  let t = null;
  if (b.txn_id) {
    t = db.prepare(`SELECT bt.*, ba.company_id FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ?`).get(Number(b.txn_id));
    if (!t || t.company_id !== companyId) throw L.httpErr(404, 'התנועה לא נמצאה');
    if (t.status !== 'new') throw L.httpErr(400, 'התנועה כבר טופלה');
    if (t.amount <= 0) throw L.httpErr(400, 'זו לא תנועה נכנסת');
  }
  const total = t ? t.amount / 100 : Number(b.amount);
  if (!(total > 0)) throw L.httpErr(400, 'חסר סכום');
  const name = String(b.donor_name || '').trim() || (validDonorId(b.donor_id) === ANON ? 'תורם/ת בעילום שם' : '');
  if (!name) throw L.httpErr(400, 'חסר שם התורם');
  const D = require('./documents');
  const tx = db.transaction(() => {
    const r = D.createDocument(db, companyId, { kind: 'sale_receipt', date: (t && t.date) || b.date, contact_name: name, contact_tax_id: validDonorId(b.donor_id),
      total, net: total, account_id: acc.id, payment_method: METHOD[pay], bank_account_id: t ? t.bank_account_id : b.bank_account_id, description: b.description || 'תרומה' });
    db.prepare('UPDATE documents SET donation = 1, don_pay = ?, from_txn = ? WHERE id = ?').run(pay, t ? t.id : null, r.id);
    if (t) db.prepare(`UPDATE bank_txns SET status = 'posted', document_id = ? WHERE id = ?`).run(r.id, t.id);
    require('./db').audit(db, companyId, 'donation.receipt', { id: r.id, txn: t ? t.id : null });
    return r;
  });
  return tx();
}

function setReport(db, companyId, docId, num) {
  const d = db.prepare('SELECT id FROM documents WHERE id = ? AND company_id = ? AND donation = 1').get(Number(docId), companyId);
  if (!d) throw L.httpErr(404, 'הקבלה לא נמצאה');
  const v = String(num || '').trim(); if (v && !/^[0-9A-Za-z\-]{4,30}$/.test(v)) throw L.httpErr(400, 'מספר דיווח לא תקין');
  db.prepare('UPDATE documents SET don_report = ? WHERE id = ?').run(v || null, d.id);
  require('./db').audit(db, companyId, 'donation.report', { id: d.id, report: v });
  return { ok: true };
}

function list(db, companyId, { year } = {}) {
  const y = String(year || today().slice(0, 4));
  return db.prepare(`SELECT id, number, date, contact_name, contact_tax_id, total, don_pay, don_report, status FROM documents
    WHERE company_id = ? AND donation = 1 AND substr(date, 1, 4) = ? ORDER BY date DESC, id DESC`).all(companyId, y)
    .map(d => ({ ...d, pay: PAY[d.don_pay] || '' }));
}

// כספים שנכנסו לבנק ועוד לא שויכו — אולי תרומות
function candidates(db, companyId) {
  return db.prepare(`SELECT bt.id, bt.date, bt.description, bt.amount, ba.name AS bank_name FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
    WHERE ba.company_id = ? AND bt.status = 'new' AND bt.amount > 0 ORDER BY bt.date DESC LIMIT 300`).all(companyId);
}

// קובץ לדיווח ידני (עד שהחיבור הישיר פעיל): שורה לכל קבלה שעוד אין לה מספר דיווח
function csv(db, companyId, year) {
  const rows = list(db, companyId, { year }).filter(d => d.status !== 'cancelled' && !d.don_report);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return '﻿' + [['מספר קבלה', 'תאריך', 'שם התורם', 'ת.ז / ח.פ', 'סכום', 'אמצעי תשלום'].map(q).join(','),
    ...rows.map(d => [d.number, d.date, d.contact_name, d.contact_tax_id, (d.total / 100).toFixed(2), `${d.don_pay} ${d.pay}`].map(q).join(','))].join('\r\n');
}

module.exports = { PAY, ANON, FOREIGN, init, sec46, create, setReport, list, candidates, csv, validDonorId, donationsAccount };
