// שכר: חישוב תלוש, הרצת שכר חודשית, רישום בהנהלת חשבונות ודוח 102.
// החישוב לפי לוח העזר של רשות המסים ושיעורי הביטוח הלאומי. מקרים מיוחדים (תושבי חוץ, עובדים מעל גיל פרישה,
// תיאום מס, זיכויים מיוחדים) מוזנים ידנית דרך נקודות הזיכוי או "התאמת מס".
const L = require('./ledger');
const taxparams = require('./taxparams');
const { audit } = require('./db');

const pct = (amountAg, p) => Math.round(amountAg * Number(p || 0) / 100);

function incomeTaxBeforeCredits(params, taxableAg) {
  const t = taxableAg / 100; let tax = 0, prev = 0;
  for (const [ceil, rate] of params.brackets) {
    if (t <= prev) break;
    tax += (Math.min(t, ceil) - prev) * rate / 100;
    prev = ceil;
  }
  if (t > params.surtaxMonthly) tax += (t - params.surtaxMonthly) * params.surtaxRate / 100;
  return Math.round(tax * 100);
}

// חישוב תלוש לעובד לחודש. כל הסכומים באגורות.
function calcPayslip(params, emp, { extras = 0, deductionsOther = 0, taxAdjust = 0, baseOverride = null, hoursOverride = null } = {}) {
  // שכר בסיס: חודשי, או לפי שעות (תעריף × שעות בחודש)
  const hours = hoursOverride != null ? hoursOverride : Number(emp.hours_per_month || 0);
  const base = baseOverride != null ? baseOverride : (emp.pay_type === 'hourly' ? Math.round((emp.hourly_rate || 0) * hours) : emp.base_salary);
  const travel = emp.travel_monthly || 0;          // החזר נסיעות — חייב במס, לא נכנס לבסיס הפנסיה
  const allowances = emp.other_allowances || 0;    // תוספות קבועות לפי ההסכם
  const gross = base + travel + allowances + extras;
  const carValue = emp.car_value || 0;
  const taxable = gross + carValue;

  // ביטוח לאומי ובריאות
  const ni = params.ni;
  const niBase = Math.min(taxable, ni.maxIncome * 100);
  const reducedPart = Math.min(niBase, ni.reducedCeiling * 100);
  const fullPart = Math.max(0, niBase - reducedPart);
  const niEmployee = pct(reducedPart, ni.employee.reducedNI) + pct(fullPart, ni.employee.fullNI);
  const healthEmployee = pct(reducedPart, ni.employee.reducedHealth) + pct(fullPart, ni.employee.fullHealth);
  const niEmployer = pct(reducedPart, ni.employer.reduced) + pct(fullPart, ni.employer.full);

  // סוציאליות (על השכר הבסיסי)
  const pensionEmployee = pct(base, emp.pension_employee_pct);
  const pensionEmployer = pct(base, emp.pension_employer_pct);
  const severance = pct(base, emp.severance_pct);
  const studyEmployee = pct(base, emp.study_employee_pct);
  const studyEmployer = pct(base, emp.study_employer_pct);

  // מס הכנסה
  const taxBefore = incomeTaxBeforeCredits(params, taxable);
  const creditPoints = Math.round(Number(emp.credit_points || 0) * params.creditPointValue * 100);
  const pensionForCredit = Math.min(pensionEmployee, pct(Math.min(base, params.pensionCreditCeiling * 100), params.pensionCreditMaxPct));
  const pensionCredit = pct(pensionForCredit, params.pensionCreditRate);
  const incomeTax = Math.max(0, taxBefore - creditPoints - pensionCredit + Math.round(taxAdjust));

  const totalDeductions = incomeTax + niEmployee + healthEmployee + pensionEmployee + studyEmployee + deductionsOther;
  const net = gross - totalDeductions;
  const employerCost = gross + niEmployer + pensionEmployer + severance + studyEmployer;
  return {
    base, travel, allowances, hours: emp.pay_type === 'hourly' ? hours : null, extras, gross, carValue, taxable,
    taxBefore, creditPoints, pensionCredit, incomeTax, taxAdjust: Math.round(taxAdjust),
    niBase, niEmployee, healthEmployee, niEmployer,
    pensionEmployee, pensionEmployer, severance, studyEmployee, studyEmployer,
    deductionsOther, totalDeductions, net, employerCost,
    creditPointsCount: Number(emp.credit_points || 0)
  };
}

function lastDayOf(period) {
  const [y, m] = period.split('-').map(Number);
  return `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

// יצירה/חישוב מחדש של הרצת שכר (טיוטה). overrides: {employeeId: {extras, deductionsOther, taxAdjust, base}}
function prepareRun(db, companyId, period, overrides = {}) {
  if (!/^\d{4}-\d{2}$/.test(period)) throw L.httpErr(400, 'תקופה לא תקינה');
  let run = db.prepare('SELECT * FROM payroll_runs WHERE company_id = ? AND period = ?').get(companyId, period);
  if (run && run.status === 'posted') throw L.httpErr(400, 'השכר לחודש הזה כבר נרשם. כדי לשנות, בטל את הרישום.');
  const params = taxparams.get(db, Number(period.slice(0, 4)));
  const from = `${period}-01`, to = lastDayOf(period);
  const emps = db.prepare(`SELECT * FROM employees WHERE company_id = ? AND active = 1
    AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date = '' OR end_date >= ?) ORDER BY name`).all(companyId, to, from);
  const tx = db.transaction(() => {
    if (!run) {
      const r = db.prepare('INSERT INTO payroll_runs(company_id, period) VALUES (?,?)').run(companyId, period);
      run = db.prepare('SELECT * FROM payroll_runs WHERE id = ?').get(r.lastInsertRowid);
    }
    db.prepare('DELETE FROM payslips WHERE run_id = ?').run(run.id);
    const ins = db.prepare('INSERT INTO payslips(run_id, employee_id, gross, extras, deductions_other, data) VALUES (?,?,?,?,?,?)');
    for (const e of emps) {
      const o = overrides[e.id] || {};
      const calc = calcPayslip(params, e, {
        extras: L.toAg(o.extras || 0), deductionsOther: L.toAg(o.deductionsOther || 0), taxAdjust: L.toAg(o.taxAdjust || 0),
        baseOverride: o.base != null && o.base !== '' ? L.toAg(o.base) : null,
        hoursOverride: o.hours != null && o.hours !== '' ? Number(o.hours) : null
      });
      ins.run(run.id, e.id, calc.gross, calc.extras, calc.deductionsOther, JSON.stringify({ ...calc, overrides: o }));
    }
  });
  tx();
  return getRun(db, companyId, period);
}

function getRun(db, companyId, period) {
  const run = db.prepare('SELECT * FROM payroll_runs WHERE company_id = ? AND period = ?').get(companyId, period);
  if (!run) return null;
  run.slips = db.prepare(`SELECT p.*, e.name, e.id_number, e.position, e.start_date, e.bank_details FROM payslips p JOIN employees e ON e.id = p.employee_id WHERE run_id = ? ORDER BY e.name`)
    .all(run.id).map(s => ({ ...s, data: JSON.parse(s.data) }));
  run.totals = summarize(run.slips.map(s => s.data));
  return run;
}

function summarize(list) {
  const keys = ['gross', 'taxable', 'incomeTax', 'niEmployee', 'healthEmployee', 'niEmployer', 'pensionEmployee', 'pensionEmployer', 'severance', 'studyEmployee', 'studyEmployer', 'deductionsOther', 'net', 'employerCost'];
  const t = Object.fromEntries(keys.map(k => [k, 0]));
  for (const d of list) for (const k of keys) t[k] += d[k] || 0;
  t.employees = list.length;
  t.niTotal = t.niEmployee + t.healthEmployee + t.niEmployer;
  return t;
}

// רישום השכר בהנהלת חשבונות + יצירת דיווח 102 פתוח
function postRun(db, companyId, period) {
  const run = getRun(db, companyId, period);
  if (!run) throw L.httpErr(404, 'אין הרצת שכר לחודש הזה');
  if (run.status === 'posted') throw L.httpErr(400, 'כבר נרשם');
  if (!run.slips.length) throw L.httpErr(400, 'אין תלושים');
  const t = run.totals; const role = (r) => L.accountByRole(db, companyId, r).id;
  const params = taxparams.get(db, Number(period.slice(0, 4)));
  const tx = db.transaction(() => {
    const lines = [
      { account_id: role('salaries'), debit: t.gross, memo: 'ברוטו' },
      { account_id: role('ni_employer'), debit: t.niEmployer },
      { account_id: role('pension_employer'), debit: t.pensionEmployer },
      { account_id: role('severance'), debit: t.severance },
      { account_id: role('study_employer'), debit: t.studyEmployer },
      { account_id: role('tax_withheld'), credit: t.incomeTax, memo: 'מס הכנסה שנוכה' },
      { account_id: role('ni_payable'), credit: t.niTotal, memo: 'ביטוח לאומי ובריאות עובד+מעסיק' },
      { account_id: role('pension_payable'), credit: t.pensionEmployee + t.pensionEmployer + t.severance + t.studyEmployee + t.studyEmployer },
      { account_id: role('salary_payable'), credit: t.net, memo: 'נטו לתשלום' },
    ];
    if (t.deductionsOther) lines.push({ account_id: role('suspense'), credit: t.deductionsOther, memo: 'ניכויים אחרים מהשכר' });
    // עמותה (מלכ"ר): מס שכר 7.5% מהשכר במקום מע"מ
    const NP = require('./nonprofit');
    const ptax = NP.isNonprofit(db, companyId) ? NP.payrollTax(t.gross) : 0;
    if (ptax) { NP.ensureAccounts(db, companyId); lines.push({ account_id: role('payroll_tax'), debit: ptax, memo: `מס שכר ${NP.PAYROLL_TAX_RATE}%` }, { account_id: role('payroll_tax_payable'), credit: ptax, memo: 'מס שכר לתשלום' }); }
    const entryId = L.postEntry(db, companyId, { date: lastDayOf(period), ref: `שכר ${period}`, description: `משכורות ${period} (${t.employees} עובדים)`, source: 'payroll', source_id: run.id, lines });
    db.prepare(`UPDATE payroll_runs SET status = 'posted', entry_id = ? WHERE id = ?`).run(entryId, run.id);
    const [y, m] = period.split('-').map(Number);
    let dy = y, dm = m + 1; if (dm > 12) { dm = 1; dy++; }
    const due = `${dy}-${String(dm).padStart(2, '0')}-${String(params.deadlines.withholding).padStart(2, '0')}`;
    db.prepare(`INSERT INTO filings(company_id, kind, period, due_date, amount, status, notes) VALUES (?, 'withholding', ?, ?, ?, 'open', ?)
      ON CONFLICT(company_id, kind, period) DO UPDATE SET amount = excluded.amount, due_date = excluded.due_date, notes = excluded.notes`)
      .run(companyId, period, due, t.incomeTax + t.niTotal, `מס הכנסה ${L.fromAg(t.incomeTax)} + ביטוח לאומי ${L.fromAg(t.niTotal)}`);
    if (ptax) db.prepare(`INSERT INTO filings(company_id, kind, period, due_date, amount, status, notes) VALUES (?, 'payroll_tax', ?, ?, ?, 'open', ?)
      ON CONFLICT(company_id, kind, period) DO UPDATE SET amount = excluded.amount, due_date = excluded.due_date, notes = excluded.notes`)
      .run(companyId, period, due, ptax, `מס שכר ${NP.PAYROLL_TAX_RATE}% על ברוטו ${L.fromAg(t.gross)} ₪ — מועד ודרך הדיווח לבדיקה מול רו"ח`);
    audit(db, companyId, 'payroll.post', { period, gross: t.gross, payroll_tax: ptax });
  });
  tx();
  return getRun(db, companyId, period);
}

function unpostRun(db, companyId, period) {
  const run = db.prepare('SELECT * FROM payroll_runs WHERE company_id = ? AND period = ?').get(companyId, period);
  if (!run || run.status !== 'posted') throw L.httpErr(400, 'אין רישום לבטל');
  const tx = db.transaction(() => {
    if (run.entry_id) L.deleteEntry(db, run.entry_id);
    db.prepare(`UPDATE payroll_runs SET status = 'draft', entry_id = NULL WHERE id = ?`).run(run.id);
    db.prepare(`DELETE FROM filings WHERE company_id = ? AND kind IN ('withholding','payroll_tax') AND period = ? AND status = 'open'`).run(companyId, period);
    audit(db, companyId, 'payroll.unpost', { period });
  });
  tx();
}

// דוח 102: הסכומים שמדווחים ומשלמים למס הכנסה ולביטוח לאומי
function report102(db, companyId, period) {
  const run = getRun(db, companyId, period);
  if (!run) return null;
  const t = run.totals;
  return {
    period, employees: t.employees, gross: t.gross, taxable: t.taxable,
    incomeTax: t.incomeTax,
    niEmployee: t.niEmployee, healthEmployee: t.healthEmployee, niEmployer: t.niEmployer, niTotal: t.niTotal,
    totalToPay: t.incomeTax + t.niTotal, status: run.status
  };
}

// סיכום שנתי לעובד (בסיס לטופס 106)
function annualSummary(db, companyId, year) {
  const rows = db.prepare(`SELECT p.employee_id, e.name, e.id_number, p.data, r.period FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
    JOIN employees e ON e.id = p.employee_id WHERE r.company_id = ? AND r.period LIKE ? AND r.status = 'posted'`).all(companyId, `${year}-%`);
  const by = {};
  for (const r of rows) {
    const d = JSON.parse(r.data);
    by[r.employee_id] = by[r.employee_id] || { employee_id: r.employee_id, name: r.name, id_number: r.id_number, months: 0, items: [] };
    by[r.employee_id].months++; by[r.employee_id].items.push(d);
  }
  return Object.values(by).map(e => ({ ...e, totals: summarize(e.items), items: undefined }));
}

// הפקדות לקופות לחודש — מקובץ לפי קופה (מה להעביר לכל קופה, ועל מי)
function pensionReport(db, companyId, period) {
  const run = getRun(db, companyId, period);
  if (!run) return { period, funds: [], total: 0 };
  const emps = Object.fromEntries(db.prepare('SELECT id, pension_fund, study_fund FROM employees WHERE company_id = ?').all(companyId).map(e => [e.id, e]));
  const funds = {};
  const add = (name, kind, slip, emp, er, sev) => {
    if (!emp && !er && !sev) return;
    const key = `${kind}|${name || 'לא צוין'}`;
    const f = funds[key] = funds[key] || { kind, name: name || 'לא צוינה קופה', rows: [], total: 0 };
    f.rows.push({ employee: slip.name, id_number: slip.id_number, employee_part: emp, employer_part: er, severance: sev, total: emp + er + sev });
    f.total += emp + er + sev;
  };
  for (const sl of run.slips) {
    const e = emps[sl.employee_id] || {}; const d = sl.data;
    add(e.pension_fund, 'pension', sl, d.pensionEmployee || 0, d.pensionEmployer || 0, d.severance || 0);
    add(e.study_fund, 'study', sl, d.studyEmployee || 0, d.studyEmployer || 0, 0);
  }
  const list = Object.values(funds);
  return { period, status: run.status, funds: list, total: list.reduce((s, f) => s + f.total, 0) };
}

module.exports = { pensionReport, calcPayslip, incomeTaxBeforeCredits, prepareRun, getRun, postRun, unpostRun, report102, annualSummary, lastDayOf };
