// חיסכון וחריגים: עלות החזקת חברה, תשלומים בלי חשבונית, גבייה, ריבית על איחור, עמלות בנק ומנויים
const L = require('./ledger');
const taxparams = require('./taxparams');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // תאריך לפי שעון ישראל
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const sumWhere = (db, companyId, from, to, cond, args = []) => db.prepare(`SELECT COALESCE(SUM(jl.debit - jl.credit),0) AS s FROM journal_lines jl
  JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
  WHERE je.company_id = ? AND je.date BETWEEN ? AND ? AND ${cond}`).get(companyId, from, to, ...args).s;

// 1+2. כמה עולה להחזיק כל חברה (12 חודשים אחרונים), ומה מזה רו"ח ובנק
function companyCosts(db) {
  const from = daysAgo(365), to = today();
  return db.prepare('SELECT * FROM companies ORDER BY active DESC, name').all().map(c => {
    const income = -sumWhere(db, c.id, from, to, `a.type = 'income'`);
    const expenses = sumWhere(db, c.id, from, to, `a.type IN ('expense','cogs','finance')`);
    const cpa = sumWhere(db, c.id, from, to, `a.type IN ('expense','finance') AND (a.name LIKE '%רו"ח%' OR a.name LIKE '%רואה חשבון%' OR a.name LIKE '%ראיית חשבון%' OR a.name LIKE '%הנהלת חשבונות%' OR a.name LIKE '%שכ"ט%' OR a.name LIKE '%שכר טרחה%')`);
    const bank = sumWhere(db, c.id, from, to, `a.type IN ('expense','finance') AND (a.name LIKE '%עמל%' OR a.name LIKE '%הוצאות בנק%' OR a.name LIKE '%דמי ניהול%')`);
    const fees = sumWhere(db, c.id, from, to, `a.type = 'expense' AND (a.name LIKE '%אגר%' OR a.name LIKE '%רשם החברות%')`);
    const bankTxns = db.prepare(`SELECT COUNT(*) n FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE ba.company_id = ? AND bt.date >= ?`).get(c.id, from).n;
    const dormant = income <= 0;
    return { id: c.id, name: c.name, active: !!c.active, income, expenses, cpa, bank, fees, bankTxns, dormant,
      hint: dormant ? (expenses > 0 ? 'אין הכנסות בשנה האחרונה, אבל יש הוצאות. כדאי לבדוק עם רו"ח סגירה או הקפאה.' : 'אין פעילות רשומה. לבדוק אם עדיין משלמים עליה אגרה, דוח שנתי ושכ"ט.') : null };
  });
}

// 3. תשלומים שיצאו מהבנק לחשבון הוצאה בלי חשבונית ובלי מע"מ — מע"מ שלא נוכה
function paymentsWithoutInvoice(db, companyId, { from = daysAgo(365) } = {}) {
  const rate = taxparams.get(db, Number(today().slice(0, 4))).vatRate;
  const rows = db.prepare(`SELECT bt.id, bt.date, bt.description, bt.amount, a.name AS account, je.id AS entry_id
    FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id JOIN journal_entries je ON je.id = bt.entry_id
    JOIN journal_lines jl ON jl.entry_id = je.id JOIN accounts a ON a.id = jl.account_id
    WHERE ba.company_id = ? AND bt.status = 'posted' AND bt.document_id IS NULL AND bt.amount < 0 AND bt.date >= ?
      AND a.type IN ('expense','cogs') AND a.name NOT LIKE '%שכר%' AND a.name NOT LIKE '%ביטוח לאומי%' AND a.name NOT LIKE '%עמל%' AND a.name NOT LIKE '%ריבית%' AND a.name NOT LIKE '%אגר%' AND a.name NOT LIKE '%ארנונה%' AND a.name NOT LIKE '%מס%'
      AND NOT EXISTS (SELECT 1 FROM journal_lines x JOIN accounts xa ON xa.id = x.account_id WHERE x.entry_id = je.id AND xa.role IN ('vat_in','vat_in_assets'))
    ORDER BY bt.date DESC`).all(companyId, from);
  const list = rows.map(r => ({ ...r, amount: -r.amount, vatLost: Math.round(-r.amount * rate / (100 + rate)) }));
  return { list, total: list.reduce((s, r) => s + r.amount, 0), vatLost: list.reduce((s, r) => s + r.vatLost, 0) };
}

// 4. גבייה: חשבוניות פתוחות לפי גיל החוב
function receivables(db, companyId) {
  const list = db.prepare(`SELECT d.id, d.number, d.date, d.due_date, d.total, d.paid_amount, d.contact_name, d.reminded_at, d.reminders, ct.email
    FROM documents d LEFT JOIN contacts ct ON ct.id = d.contact_id WHERE d.company_id = ? AND d.kind IN ('sale_invoice') AND d.status = 'open' ORDER BY d.date`).all(companyId)
    .map(d => { const open = d.total - d.paid_amount; const age = Math.floor((Date.now() - new Date(d.due_date || d.date)) / 864e5); return { ...d, open, age, bucket: age < 0 ? 'טרם הגיע המועד' : age > 60 ? '60+' : age > 45 ? '46-60' : age > 30 ? '31-45' : '0-30' }; })
    .filter(d => d.open > 0);
  const buckets = {}; for (const d of list) buckets[d.bucket] = (buckets[d.bucket] || 0) + d.open;
  return { list, buckets, total: list.reduce((s, d) => s + d.open, 0) };
}
function reminderText(db, docId) {
  const d = db.prepare(`SELECT d.*, c.name AS company, c.phone AS cphone FROM documents d JOIN companies c ON c.id = d.company_id WHERE d.id = ?`).get(docId);
  if (!d) throw L.httpErr(404, 'לא נמצא');
  const open = ((d.total - d.paid_amount) / 100).toLocaleString('he-IL', { minimumFractionDigits: 2 });
  const n = (d.reminders || 0) + 1;
  const subject = `${d.company} — ${n > 1 ? 'תזכורת נוספת: ' : ''}חשבונית ${d.number} פתוחה לתשלום`;
  const text = `שלום רב,\n\nלפי הרישומים שלנו, חשבונית מס ${d.number} מתאריך ${new Date(d.date).toLocaleDateString('he-IL')} על סך ${open} ₪ עדיין פתוחה לתשלום.\n${n > 1 ? 'זו פנייה חוזרת, ונודה להסדרת התשלום בהקדם.\n' : 'נודה להסדרת התשלום או לעדכון אם התשלום כבר בוצע.\n'}\nבברכה,\n${d.company}`;
  return { subject, text, n };
}

// 5. ריבית והפרשי הצמדה על איחור (הערכה). שיעור שנתי ברירת מחדל 6% — ניתן לעדכן בהגדרות
function lateCost(amountAg, dueDate, annualRate = 6, asOf = today()) {
  const days = Math.max(0, Math.floor((new Date(asOf) - new Date(dueDate)) / 864e5));
  return { days, cost: Math.round(amountAg * annualRate / 100 * days / 365), perMonth: Math.round(amountAg * annualRate / 100 / 12) };
}

// 7. עמלות בנק ומנויים חוזרים (מכל החברות)
function bankFeesAndSubs(db) {
  const from = daysAgo(365);
  const txns = db.prepare(`SELECT bt.date, bt.description, bt.amount, ba.name AS bank_name, ba.kind, c.name AS company, c.id AS company_id
    FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id JOIN companies c ON c.id = ba.company_id WHERE bt.date >= ? AND bt.amount < 0`).all(from);
  const fees = {};
  for (const t of txns.filter(t => /עמל|דמי ניהול|דמי כרטיס|דמי חשבון|ריבית חובה/.test(t.description || ''))) {
    const k = `${t.company} · ${t.bank_name}`; fees[k] = (fees[k] || 0) - t.amount;
  }
  // מנוי: אותו תיאור (מנורמל) לפחות 3 חודשים שונים בסכום דומה
  const key = (s) => String(s || '').replace(/\d+/g, '').replace(/[^֐-׿a-zA-Z ]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 30);
  const groups = {};
  for (const t of txns) { const k = key(t.description); if (k.length < 3) continue; (groups[k] = groups[k] || []).push(t); }
  const subs = [];
  for (const [k, ts] of Object.entries(groups)) {
    const months = new Set(ts.map(t => t.date.slice(0, 7)));
    if (months.size < 3) continue;
    const amts = ts.map(t => -t.amount); const avg = amts.reduce((s, a) => s + a, 0) / amts.length;
    if (amts.some(a => Math.abs(a - avg) > avg * 0.35)) continue;
    const companies = [...new Set(ts.map(t => t.company))];
    subs.push({ name: ts[ts.length - 1].description, monthly: Math.round(avg * ts.length / months.size), yearly: Math.round(avg * ts.length / months.size * 12), months: months.size, companies, duplicate: companies.length > 1 });
  }
  subs.sort((a, b) => b.yearly - a.yearly);
  return { fees: Object.entries(fees).map(([k, v]) => ({ account: k, yearly: v })).sort((a, b) => b.yearly - a.yearly), subs };
}

module.exports = { companyCosts, paymentsWithoutInvoice, receivables, reminderText, lateCost, bankFeesAndSubs };
