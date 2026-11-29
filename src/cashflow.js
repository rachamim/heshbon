// צ'קים ותזרים מזומנים.
// צ'ק יוצא = נתנו לספק. צ'ק נכנס = קיבלנו מלקוח (כולל צ'קים במשמרת בבנק).
// התזרים: יתרה בבנק היום + מה שצפוי להיכנס − מה שצפוי לצאת, שבוע אחרי שבוע.
const XLSX = require('xlsx');
const L = require('./ledger');
const T = require('./tax');
const P = require('./payroll');

const DAY = 864e5;
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(s + 'T00:00:00Z').getTime() + n * DAY);

// ---------- צ'קים ----------
function listCheques(db, companyId, { status } = {}) {
  const where = ['q.company_id = ?']; const args = [companyId];
  if (status && status !== 'all') { where.push('q.status = ?'); args.push(status); }
  return db.prepare(`SELECT q.*, b.name AS bank_name, b.number AS bank_number FROM cheques q LEFT JOIN bank_accounts b ON b.id = q.bank_account_id
    WHERE ${where.join(' AND ')} ORDER BY q.due_date, q.id`).all(...args);
}

function saveCheque(db, companyId, d, id = null) {
  const amount = L.toAg(d.amount);
  if (!(amount > 0)) throw L.httpErr(400, 'סכום הצ\'ק חייב להיות חיובי');
  if (!d.due_date) throw L.httpErr(400, 'חובה תאריך פירעון');
  const dir = d.direction === 'in' ? 'in' : 'out';
  const vals = [dir, d.number || null, d.bank_account_id ? Number(d.bank_account_id) : null, d.contact_name || null, amount, d.issue_date || null, d.due_date, d.note || null];
  if (id) {
    db.prepare(`UPDATE cheques SET direction=?, number=?, bank_account_id=?, contact_name=?, amount=?, issue_date=?, due_date=?, note=? WHERE id=? AND company_id=?`).run(...vals, id, companyId);
    return id;
  }
  const r = db.prepare(`INSERT INTO cheques(direction, number, bank_account_id, contact_name, amount, issue_date, due_date, note, company_id, source) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(...vals, companyId, d.source || 'manual');
  return Number(r.lastInsertRowid);
}

function setChequeStatus(db, companyId, id, status) {
  if (!['pending', 'cleared', 'bounced', 'cancelled'].includes(status)) throw L.httpErr(400, 'מצב לא מוכר');
  db.prepare('UPDATE cheques SET status = ?, cleared_txn_id = CASE WHEN ? = \'pending\' THEN NULL ELSE cleared_txn_id END WHERE id = ? AND company_id = ?').run(status, status, id, companyId);
}

// ייבוא רשימת צ'קים מאקסל (למשל "צ'קים במשמרת" או "צ'קים שנמשכו" מאתר הבנק)
function importCheques(db, companyId, buffer, { direction = 'in', bank_account_id = null } = {}) {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
  const norm = (s) => String(s || '').replace(/["'״׳\s]/g, '');
  let hr = -1, col = {};
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const h = rows[i].map(norm);
    const find = (...keys) => h.findIndex(c => keys.some(k => c.includes(k)));
    const due = find('תאריךפרעון', 'תאריךפירעון', 'פרעון', 'פירעון', 'תאריךערך', 'תאריך');
    const amt = find('סכום');
    if (due >= 0 && amt >= 0) { hr = i; col = { due, amt, num: find('מספרשק', 'מסשק', 'מספרהשק', 'מספרצק', 'מסצק', 'שק', 'צק'), name: find('מושך', 'שם', 'לקוח', 'ספק', 'מוטב') }; break; }
  }
  if (hr < 0) throw L.httpErr(400, 'לא מצאתי בקובץ עמודות "תאריך פירעון" ו"סכום"');
  const toDate = (v) => {
    if (v instanceof Date) return iso(v.getTime() - v.getTimezoneOffset() * 60000);
    const m = String(v).match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
    if (!m) return null; const y = m[3].length === 2 ? '20' + m[3] : m[3];
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  };
  let added = 0, dup = 0;
  for (const r of rows.slice(hr + 1)) {
    const due = toDate(r[col.due]); const amount = Math.abs(Number(String(r[col.amt]).replace(/[^\d.-]/g, '')));
    if (!due || !amount) continue;
    const number = col.num >= 0 ? String(r[col.num]).trim() || null : null;
    const exists = db.prepare('SELECT 1 FROM cheques WHERE company_id = ? AND direction = ? AND due_date = ? AND amount = ? AND IFNULL(number, \'\') = IFNULL(?, \'\')')
      .get(companyId, direction, due, L.toAg(amount), number);
    if (exists) { dup++; continue; }
    saveCheque(db, companyId, { direction, number, bank_account_id, contact_name: col.name >= 0 ? String(r[col.name]).trim() : null, amount, due_date: due, source: 'import' });
    added++;
  }
  return { added, dup };
}

// סימון אוטומטי של צ'קים שנפרעו לפי תנועות הבנק (אותו סכום, תאריך קרוב, ואם יש — מספר הצ'ק בתיאור)
function autoClear(db, companyId) {
  const pending = db.prepare(`SELECT * FROM cheques WHERE company_id = ? AND status = 'pending' AND due_date <= ?`).all(companyId, addDays(iso(Date.now()), 3));
  let n = 0;
  for (const q of pending) {
    const sign = q.direction === 'out' ? -1 : 1;
    const cands = db.prepare(`SELECT bt.* FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
      WHERE ba.company_id = ? AND bt.amount = ? AND bt.date BETWEEN ? AND ? ${q.bank_account_id ? 'AND bt.bank_account_id = ' + Number(q.bank_account_id) : ''}
      AND bt.id NOT IN (SELECT cleared_txn_id FROM cheques WHERE cleared_txn_id IS NOT NULL) ORDER BY ABS(julianday(bt.date) - julianday(?))`)
      .all(companyId, sign * q.amount, addDays(q.due_date, -5), addDays(q.due_date, 10), q.due_date);
    const hit = (q.number && cands.find(t => `${t.description} ${t.reference}`.includes(q.number))) || (cands.length === 1 ? cands[0] : null);
    if (hit) { db.prepare(`UPDATE cheques SET status = 'cleared', cleared_txn_id = ? WHERE id = ?`).run(hit.id, q.id); n++; }
  }
  return n;
}

// ---------- תנועות קבועות (שכירות, הלוואה, ליסינג…) ----------
function listRecurring(db, companyId) { return db.prepare('SELECT * FROM cashflow_items WHERE company_id = ? ORDER BY day_of_month, name').all(companyId); }
function saveRecurring(db, companyId, d, id = null) {
  const amount = L.toAg(d.amount) * (d.direction === 'in' ? 1 : -1);
  if (!d.name || !amount) throw L.httpErr(400, 'חסר שם או סכום');
  const vals = [d.name, amount, Math.min(28, Math.max(1, Number(d.day_of_month || 1))), d.end_date || null];
  if (id) db.prepare('UPDATE cashflow_items SET name=?, amount=?, day_of_month=?, end_date=? WHERE id=? AND company_id=?').run(...vals, id, companyId);
  else db.prepare('INSERT INTO cashflow_items(name, amount, day_of_month, end_date, company_id) VALUES (?,?,?,?,?)').run(...vals, companyId);
}
function deleteRecurring(db, companyId, id) { db.prepare('DELETE FROM cashflow_items WHERE id = ? AND company_id = ?').run(id, companyId); }

// ---------- תזרים ----------
function bankPosition(db, companyId) {
  const accts = db.prepare(`SELECT * FROM bank_accounts WHERE company_id = ? AND kind = 'bank'`).all(companyId);
  return accts.map(a => {
    const last = db.prepare(`SELECT date, balance FROM bank_txns WHERE bank_account_id = ? AND balance IS NOT NULL ORDER BY date DESC, id DESC LIMIT 1`).get(a.id);
    // יתרה לפי דף הבנק האחרון (הכי מדויק), ואם אין — לפי הספרים
    return last ? { id: a.id, name: a.name, number: a.number, balance: last.balance, asOf: last.date, source: 'bank' }
      : { id: a.id, name: a.name, number: a.number, balance: L.balanceOf(db, a.account_id), asOf: null, source: 'books' };
  });
}

function forecast(db, companyId, { weeks = 13, today = iso(Date.now()), minBalance = 0 } = {}) {
  autoClear(db, companyId);
  const end = addDays(today, weeks * 7);
  const events = [];
  const push = (date, amount, label, type, extra = {}) => {
    if (!amount) return;
    events.push({ date: date < today ? today : date, overdue: date < today, amount, label, type, ...extra });
  };
  // צ'קים
  for (const q of listCheques(db, companyId, { status: 'pending' })) {
    if (q.due_date > end) continue;
    push(q.due_date, q.direction === 'in' ? q.amount : -q.amount, `צ'ק ${q.number ? '#' + q.number + ' ' : ''}${q.direction === 'in' ? 'מ' : 'ל'}${q.contact_name || '—'}`, q.direction === 'in' ? 'cheque_in' : 'cheque_out', { cheque_id: q.id });
  }
  // חשבוניות פתוחות (מה שלא מכוסה בצ'ק)
  const docs = db.prepare(`SELECT * FROM documents WHERE company_id = ? AND status = 'open' AND kind IN ('sale_invoice','purchase_invoice')`).all(companyId);
  for (const d of docs) {
    const open = d.total - d.paid_amount; if (open <= 0) continue;
    const due = d.due_date || addDays(d.date, 30);
    if (due > end) continue;
    const sale = d.kind === 'sale_invoice';
    push(due, sale ? open : -open, `${sale ? 'גבייה מ' : 'תשלום ל'}${d.contact_name || '—'}${d.number ? ' (' + d.number + ')' : ''}`, sale ? 'receivable' : 'payable', { document_id: d.id });
  }
  // מיסים לפי לוח הדיווחים
  const dl = T.deadlines(db, { today, monthsBack: 2 }).filter(x => x.company_id === companyId && x.status !== 'paid' && x.due_date && x.due_date <= end && ['vat', 'advance', 'withholding'].includes(x.kind));
  for (const x of dl) {
    let amt = x.amount;
    try {
      if (amt == null && x.kind === 'vat') amt = Math.max(0, T.vatReport(db, companyId, x.period).payable);
      if (amt == null && x.kind === 'advance') amt = T.advanceReport(db, companyId, x.period).amount;
      if (amt == null && x.kind === 'withholding') { const r = P.report102(db, companyId, x.period); amt = r ? r.totalToPay : 0; }
    } catch { amt = 0; }
    push(x.due_date, -Math.abs(amt || 0), `${x.kind_label} ${x.period_label}`, 'tax');
  }
  // נכסים והתחייבויות קבועות (שכירות, ארנונה, חשמל, ביטוחים, מנויים)
  { try { const A = require('./assets'); A.ensure(db); for (const e of A.cashEvents(db, companyId, today, end)) push(e.date, e.amount, e.label, 'fixed'); } catch { } }
  // הסדרי תשלומים עם רשויות
  { const ARR = require('./arrangements'); try { ARR.ensure(db); for (const p of ARR.upcoming(db, companyId, end)) push(p.due_date, -p.amount, ARR.label(p), 'arrangement'); } catch { } }
  // שכר נטו — לפי המשכורת האחרונה, ב־9 לכל חודש
  const lastRun = db.prepare(`SELECT id FROM payroll_runs WHERE company_id = ? ORDER BY period DESC LIMIT 1`).get(companyId);
  if (lastRun) {
    const net = db.prepare('SELECT data FROM payslips WHERE run_id = ?').all(lastRun.id).reduce((s, p) => s + (JSON.parse(p.data).net || 0), 0);
    for (let d = new Date(today + 'T00:00:00Z'); iso(d) <= end; d.setUTCMonth(d.getUTCMonth() + 1)) {
      const pay = `${iso(d).slice(0, 7)}-09`; if (pay >= today && pay <= end) push(pay, -net, 'משכורות (נטו)', 'payroll');
    }
  }
  // תנועות קבועות
  for (const r of listRecurring(db, companyId)) {
    for (let d = new Date(today.slice(0, 7) + '-01T00:00:00Z'); iso(d) <= end; d.setUTCMonth(d.getUTCMonth() + 1)) {
      const day = `${iso(d).slice(0, 7)}-${String(r.day_of_month).padStart(2, '0')}`;
      if (day < today || day > end || (r.end_date && day > r.end_date)) continue;
      push(day, r.amount, r.name, 'recurring', { recurring_id: r.id });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);

  const banks = bankPosition(db, companyId);
  const opening = banks.reduce((s, b) => s + b.balance, 0);
  let bal = opening; const rows = []; const alerts = [];
  for (let w = 0; w < weeks; w++) {
    const from = addDays(today, w * 7), to = addDays(today, w * 7 + 6);
    const ev = events.filter(e => e.date >= from && e.date <= to);
    const inflow = ev.filter(e => e.amount > 0).reduce((s, e) => s + e.amount, 0);
    const outflow = ev.filter(e => e.amount < 0).reduce((s, e) => s + e.amount, 0);
    // התראה ברמת היום: צ'ק יוצא שיורד כשהיתרה לא מספיקה
    let running = bal;
    for (const e of ev) {
      running += e.amount;
      if (e.amount < 0 && running < minBalance) alerts.push({ date: e.date, label: e.label, amount: e.amount, balanceAfter: running, type: e.type });
    }
    bal += inflow + outflow;
    rows.push({ from, to, inflow, outflow, balance: bal, events: ev });
  }
  return { today, opening, banks, rows, alerts, minBalance, totals: { in: events.filter(e => e.amount > 0).reduce((s, e) => s + e.amount, 0), out: events.filter(e => e.amount < 0).reduce((s, e) => s + e.amount, 0) } };
}

module.exports = { listCheques, saveCheque, setChequeStatus, importCheques, autoClear, listRecurring, saveRecurring, deleteRecurring, bankPosition, forecast };
