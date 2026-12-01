// מרכז תשלומים: כל חשבון שצריך לשלם (חשמל, מים, ארנונה, טסט, דוחות, מסים) במקום אחד, עם מועד אחרון וקישור לתשלום.
// התוכנה לא מעבירה כסף בעצמה: תשלום ישיר דורש רישיון "יוזם תשלום" מבנק ישראל. הכפתור פותח את דף התשלום הרשמי.
// קישורים רשמיים (נבדקו 1.12.2026 ב-gov.il):
const L = require('./ledger');

const KINDS = {
  electricity: { label: 'חשמל', url: 'https://www.iec.co.il' },
  water: { label: 'מים', url: null },
  arnona: { label: 'ארנונה', url: null },
  gas: { label: 'גז', url: null },
  phone: { label: 'טלפון ואינטרנט', url: null },
  vehicle_license: { label: 'אגרת רישוי רכב / טסט', url: 'https://www.gov.il/he/service/car_licence_renewal' },
  fine: { label: 'דוח / קנס', url: 'https://www.gov.il/he/service/debt_payment_center_to_collect_fines_and_fees_old' },
  tax: { label: 'מס / מע"מ / מקדמות', url: 'https://www.gov.il/he/service/payment-of-vat-debt' },
  insurance: { label: 'ביטוח', url: null },
  other: { label: 'אחר', url: null },
};
const TAX_LINKS = { vat: 'https://www.gov.il/he/service/reporting-or-payment-of-vat-reports', advance: 'https://www.gov.il/he/service/itc-payment-online-incometax' };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

// קישור לתשלום: מה שנשמר לאותו נותן שירות (ארנונה של עירייה מסוימת), אחרת הקישור הכללי לסוג
function urlFor(db, payee, kind) {
  const p = payee ? db.prepare('SELECT pay_url FROM payees WHERE name = ?').get(String(payee).trim()) : null;
  return (p && p.pay_url) || (KINDS[kind] || KINDS.other).url || null;
}

function list(db, { status = 'open', companyIds = null } = {}) {
  const rows = db.prepare(`SELECT b.*, c.name AS company FROM bills b LEFT JOIN companies c ON c.id = b.company_id
    WHERE (? = 'all' OR b.status = ?) ORDER BY CASE WHEN b.due_date IS NULL THEN 1 ELSE 0 END, b.due_date, b.id`).all(status, status)
    .filter(b => !companyIds || !b.company_id || companyIds.includes(b.company_id));
  const t = today();
  return rows.map(b => ({ ...b, kind_label: (KINDS[b.kind] || KINDS.other).label, pay_url: b.pay_url || urlFor(db, b.payee, b.kind),
    overdue: b.status === 'open' && b.due_date && b.due_date < t, days_left: b.due_date ? Math.round((Date.parse(b.due_date) - Date.parse(t)) / 864e5) : null }));
}

function save(db, d) {
  if (!String(d.payee || '').trim()) throw L.httpErr(400, 'למי משלמים?');
  if (d.due_date && !L.validDate(d.due_date)) throw L.httpErr(400, 'תאריך לא תקין');
  const kind = KINDS[d.kind] ? d.kind : 'other';
  const amount = d.amount === '' || d.amount == null ? null : L.toAg(d.amount);
  const vals = [d.company_id ? Number(d.company_id) : null, String(d.payee).trim(), kind, d.ref || null, amount, d.due_date || null, d.pay_url || null, d.notes || null];
  if (d.pay_url) db.prepare('INSERT INTO payees(name, kind, pay_url) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET pay_url = excluded.pay_url, kind = excluded.kind').run(String(d.payee).trim(), kind, d.pay_url);
  if (d.id) { db.prepare('UPDATE bills SET company_id=?, payee=?, kind=?, ref=?, amount=?, due_date=?, pay_url=?, notes=? WHERE id = ?').run(...vals, Number(d.id)); return { id: Number(d.id) }; }
  return { id: Number(db.prepare('INSERT INTO bills(company_id, payee, kind, ref, amount, due_date, pay_url, notes, inbox_id) VALUES (?,?,?,?,?,?,?,?,?)').run(...vals, d.inbox_id || null).lastInsertRowid) };
}

function setStatus(db, id, status) {
  if (!['open', 'paid', 'cancelled'].includes(status)) throw L.httpErr(400, 'סטטוס לא מוכר');
  db.prepare(`UPDATE bills SET status = ?, paid_at = CASE WHEN ? = 'paid' THEN datetime('now') ELSE NULL END WHERE id = ?`).run(status, status, Number(id));
}

// חשבון שנקרא מתיבת הקליטה ← נכנס לרשימה (פעם אחת לכל מסמך)
function fromInbox(db, item, ex) {
  if (!ex || ex.doc_type !== 'bill') return null;
  if (db.prepare('SELECT 1 FROM bills WHERE inbox_id = ?').get(item.id)) return null;
  return save(db, { company_id: item.company_id, payee: ex.supplier_name || 'לא ידוע', kind: ex.bill_kind, ref: ex.pay_ref || ex.invoice_number || null,
    amount: ex.total || null, due_date: L.validDate(ex.due_date || '') ? ex.due_date : null, inbox_id: item.id, notes: ex.description || null });
}

// מה צריך לשלם בקרוב (ללוח הבקרה ול"מה צריך לעשות")
function upcoming(db, days = 14, companyIds = null) {
  return list(db, { status: 'open', companyIds }).filter(b => b.overdue || (b.days_left != null && b.days_left <= days));
}

module.exports = { KINDS, TAX_LINKS, list, save, setStatus, fromInbox, upcoming, urlFor };
