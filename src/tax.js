// מע"מ, מקדמות מס הכנסה, ולוח מועדי דיווח.
const L = require('./ledger');
const taxparams = require('./taxparams');
const { audit } = require('./db');

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

// תקופת דיווח שמסתיימת בחודש ym (YYYY-MM). בדו-חודשי: ינואר-פברואר, מרץ-אפריל וכו'.
function periodFor(company, ym) {
  let [y, m] = ym.split('-').map(Number);
  if (company.vat_period === 'bimonthly' && m % 2 === 1) m += 1; // חודש אי-זוגי שייך לתקופה שמסתיימת בחודש הבא
  const months = company.vat_period === 'bimonthly' ? 2 : 1;
  const startM = m - months + 1;
  return {
    key: `${y}-${pad(m)}`,
    from: `${y}-${pad(startM)}-01`,
    to: `${y}-${pad(m)}-${pad(lastDay(y, m))}`,
    label: months === 2 ? `${pad(startM)}-${pad(m)}/${y}` : `${pad(m)}/${y}`,
    endYear: y, endMonth: m
  };
}

function dueDate(endYear, endMonth, day) {
  let y = endYear, m = endMonth + 1; if (m > 12) { m = 1; y++; }
  return `${y}-${pad(m)}-${pad(day)}`;
}

function sumByRole(db, companyId, roles, from, to, sign) {
  const r = db.prepare(`SELECT COALESCE(SUM(jl.debit - jl.credit),0) AS b FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.company_id = ? AND a.role IN (${roles.map(() => '?').join(',')}) AND je.date BETWEEN ? AND ? AND je.source NOT IN ('vat','advance','opening')
      AND NOT EXISTS (SELECT 1 FROM journal_lines x JOIN accounts xa ON xa.id = x.account_id WHERE x.entry_id = je.id AND xa.role = 'vat_payable')
      AND EXISTS (SELECT 1 FROM journal_lines y JOIN accounts ya ON ya.id = y.account_id WHERE y.entry_id = je.id AND COALESCE(ya.role,'') NOT IN ('vat_out','vat_in','vat_in_assets'))`)
    .get(companyId, ...roles, from, to).b;
  return sign * r;
}

function salesBase(db, companyId, from, to) {
  const rows = db.prepare(`SELECT a.taxable, COALESCE(SUM(jl.credit - jl.debit),0) AS amt FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.company_id = ? AND a.type = 'income' AND je.date BETWEEN ? AND ? AND je.source NOT IN ('vat','advance','opening')
    GROUP BY a.taxable`).all(companyId, from, to);
  const taxable = rows.filter(r => r.taxable).reduce((s, r) => s + r.amt, 0);
  const exempt = rows.filter(r => !r.taxable).reduce((s, r) => s + r.amt, 0);
  return { taxable, exempt };
}

// דוח מע"מ לתקופה — בדיוק השדות שממלאים בדיווח המקוון באתר רשות המסים
function vatReport(db, companyId, ym) {
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const p = periodFor(company, ym);
  const params = taxparams.get(db, p.endYear);
  const base = salesBase(db, companyId, p.from, p.to);
  const outputVat = sumByRole(db, companyId, ['vat_out'], p.from, p.to, -1);
  const inputVat = sumByRole(db, companyId, ['vat_in'], p.from, p.to, 1);
  const inputAssetsVat = sumByRole(db, companyId, ['vat_in_assets'], p.from, p.to, 1);
  const payable = outputVat - inputVat - inputAssetsVat;
  const filing = db.prepare(`SELECT * FROM filings WHERE company_id = ? AND kind = 'vat' AND period = ?`).get(companyId, p.key);
  // בדיקת סבירות: מע"מ עסקאות צפוי לפי שיעור המע"מ
  const expectedOut = Math.round(base.taxable * params.vatRate / 100);
  const warnings = [];
  if (Math.abs(expectedOut - outputVat) > Math.max(100, base.taxable * 0.002)) {
    warnings.push(`מע"מ העסקאות (${L.fromAg(outputVat).toLocaleString('he-IL')}) לא תואם ל־${params.vatRate}% מהעסקאות החייבות (${L.fromAg(expectedOut).toLocaleString('he-IL')}). כדאי לבדוק רישומים ידניים.`);
  }
  const unposted = db.prepare(`SELECT COUNT(*) AS n FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
    WHERE ba.company_id = ? AND bt.status = 'new' AND bt.date BETWEEN ? AND ?`).get(companyId, p.from, p.to).n;
  if (unposted) warnings.push(`יש ${unposted} תנועות בנק/אשראי בתקופה שעוד לא שויכו. ייתכן שחסרות הוצאות ומע"מ תשומות.`);
  return {
    period: p, company: { id: company.id, name: company.name, vat_id: company.vat_id },
    taxableSales: base.taxable, exemptSales: base.exempt, outputVat, inputVat, inputAssetsVat, payable,
    dueDate: dueDate(p.endYear, p.endMonth, params.deadlines.vat), filing, warnings
  };
}

// סגירת תקופת מע"מ: מעבירה את יתרות המע"מ לחשבון "מע"מ לתשלום" ומסמנת את הדיווח
function closeVat(db, companyId, ym, { confirmation, notes } = {}) {
  const rep = vatReport(db, companyId, ym);
  const exists = db.prepare(`SELECT * FROM filings WHERE company_id = ? AND kind = 'vat' AND period = ?`).get(companyId, rep.period.key);
  if (exists && exists.entry_id) throw L.httpErr(400, 'התקופה כבר נסגרה. כדי לתקן, פתח אותה מחדש.');
  const tx = db.transaction(() => {
    const role = (r) => L.accountByRole(db, companyId, r).id;
    const lines = [
      { account_id: role('vat_out'), debit: Math.max(rep.outputVat, 0), credit: Math.max(-rep.outputVat, 0) },
      { account_id: role('vat_in'), credit: Math.max(rep.inputVat, 0), debit: Math.max(-rep.inputVat, 0) },
      { account_id: role('vat_in_assets'), credit: Math.max(rep.inputAssetsVat, 0), debit: Math.max(-rep.inputAssetsVat, 0) },
      { account_id: role('vat_payable'), credit: Math.max(rep.payable, 0), debit: Math.max(-rep.payable, 0) },
    ];
    let entryId = null;
    if (lines.some(l => l.debit || l.credit)) {
      entryId = L.postEntry(db, companyId, { date: rep.period.to, ref: `מעמ ${rep.period.label}`, description: `סגירת מע"מ לתקופה ${rep.period.label}`, source: 'vat', lines });
    }
    db.prepare(`INSERT INTO filings(company_id, kind, period, due_date, amount, status, confirmation, notes, entry_id)
      VALUES (?, 'vat', ?, ?, ?, 'filed', ?, ?, ?)
      ON CONFLICT(company_id, kind, period) DO UPDATE SET amount = excluded.amount, status = 'filed', confirmation = excluded.confirmation,
      notes = excluded.notes, entry_id = excluded.entry_id, updated_at = datetime('now')`)
      .run(companyId, rep.period.key, rep.dueDate, rep.payable, confirmation || null, notes || null, entryId);
    audit(db, companyId, 'vat.close', { period: rep.period.key, payable: rep.payable });
  });
  tx();
  return vatReport(db, companyId, ym);
}

function reopenFiling(db, companyId, kind, period) {
  const f = db.prepare('SELECT * FROM filings WHERE company_id = ? AND kind = ? AND period = ?').get(companyId, kind, period);
  if (!f) throw L.httpErr(404, 'דיווח לא נמצא');
  const tx = db.transaction(() => {
    if (f.entry_id) L.deleteEntry(db, f.entry_id, { force: true });
    db.prepare('DELETE FROM filings WHERE id = ?').run(f.id);
    audit(db, companyId, 'filing.reopen', { kind, period });
  });
  tx();
}

// מקדמות מס הכנסה: מחזור עסקאות × שיעור המקדמות
function advanceReport(db, companyId, ym) {
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const p = periodFor(company, ym);
  const params = taxparams.get(db, p.endYear);
  const base = salesBase(db, companyId, p.from, p.to);
  const turnover = base.taxable + base.exempt;
  const amount = Math.round(turnover * Number(company.advance_rate || 0) / 100);
  const filing = db.prepare(`SELECT * FROM filings WHERE company_id = ? AND kind = 'advance' AND period = ?`).get(companyId, p.key);
  const warnings = [];
  // ניכוי במקור שלקוחות ניכו מאיתנו ועוד לא קוזז — מקטין את המקדמה לתשלום
  const whtAcc = db.prepare(`SELECT id FROM accounts WHERE company_id = ? AND role = 'wht_received'`).get(companyId);
  const whtAvailable = whtAcc ? Math.max(0, L.balanceOf(db, whtAcc.id, p.to)) : 0;
  const whtOffset = filing && filing.entry_id ? (filing.wht_offset || 0) : Math.min(amount, whtAvailable);
  const toPay = amount - whtOffset;
  if (!company.advance_rate) warnings.push('שיעור המקדמות של החברה הוא 0%. אם יש רווח, יצטבר חוב מס עם הפרשי הצמדה וריבית. עדכן את השיעור בהגדרות החברה לפי מה שקבע פקיד השומה.');
  return { period: p, turnover, rate: company.advance_rate, amount, whtAvailable, whtOffset, toPay, dueDate: dueDate(p.endYear, p.endMonth, params.deadlines.advance), filing, warnings };
}

function closeAdvance(db, companyId, ym, { confirmation, notes } = {}) {
  const rep = advanceReport(db, companyId, ym);
  if (rep.filing && rep.filing.entry_id) throw L.httpErr(400, 'המקדמה לתקופה כבר נרשמה');
  const tx = db.transaction(() => {
    let entryId = null;
    if (rep.amount > 0) {
      const lines = [{ account_id: L.accountByRole(db, companyId, 'advances_paid').id, debit: rep.amount }, { account_id: L.accountByRole(db, companyId, 'advances_payable').id, credit: rep.toPay }];
      if (rep.whtOffset) lines.push({ account_id: L.accountByRole(db, companyId, 'wht_received').id, credit: rep.whtOffset, memo: 'קיזוז ניכוי במקור' });
      entryId = L.postEntry(db, companyId, { date: rep.period.to, ref: `מקדמות ${rep.period.label}`, description: `מקדמות מס הכנסה ${rep.period.label}${rep.whtOffset ? ' (בקיזוז ניכוי במקור)' : ''}`, source: 'advance', lines });
    }
    db.prepare(`INSERT INTO filings(company_id, kind, period, due_date, amount, status, confirmation, notes, entry_id)
      VALUES (?, 'advance', ?, ?, ?, 'filed', ?, ?, ?)
      ON CONFLICT(company_id, kind, period) DO UPDATE SET amount = excluded.amount, status='filed', confirmation = excluded.confirmation, notes = excluded.notes, entry_id = excluded.entry_id, updated_at = datetime('now')`)
      .run(companyId, rep.period.key, rep.dueDate, rep.toPay, confirmation || null, notes || null, entryId);
    db.prepare(`UPDATE filings SET wht_offset = ? WHERE company_id = ? AND kind = 'advance' AND period = ?`).run(rep.whtOffset, companyId, rep.period.key);
    audit(db, companyId, 'advance.close', { period: rep.period.key, amount: rep.amount });
  });
  tx();
  return advanceReport(db, companyId, ym);
}

function setFilingStatus(db, companyId, kind, period, status, extra = {}) {
  const f = db.prepare('SELECT * FROM filings WHERE company_id = ? AND kind = ? AND period = ?').get(companyId, kind, period);
  if (f) {
    db.prepare(`UPDATE filings SET status = ?, confirmation = COALESCE(?, confirmation), notes = COALESCE(?, notes), updated_at = datetime('now') WHERE id = ?`)
      .run(status, extra.confirmation || null, extra.notes || null, f.id);
  } else {
    db.prepare(`INSERT INTO filings(company_id, kind, period, due_date, amount, status, confirmation, notes) VALUES (?,?,?,?,?,?,?,?)`)
      .run(companyId, kind, period, extra.due_date || null, extra.amount ?? null, status, extra.confirmation || null, extra.notes || null);
  }
  audit(db, companyId, 'filing.status', { kind, period, status });
}

const KIND_LABEL = { vat: 'דוח מע"מ', advance: 'מקדמות מס הכנסה', withholding: 'דוח 102 - ניכויים', ni: 'ביטוח לאומי (102)', payroll_tax: 'מס שכר (מלכ"ר)', annual: 'דוח שנתי', other: 'אחר' };

// לוח מועדים: כל הדיווחים הצפויים ב־monthsBack חודשים אחורה ועד חודש קדימה, עם הסטטוס שלהם
function deadlines(db, { today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()), monthsBack = 6 } = {}) {
  const companies = db.prepare('SELECT * FROM companies WHERE active = 1').all();
  const out = [];
  const [ty, tm] = today.split('-').map(Number);
  for (const c of companies) {
    const hasEmployees = db.prepare('SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1').get(c.id).n > 0;
    const seen = new Set();
    for (let i = monthsBack; i >= 1; i--) {
      let y = ty, m = tm - i; while (m < 1) { m += 12; y--; }
      const ym = `${y}-${pad(m)}`;
      const params = taxparams.get(db, y);
      const p = periodFor(c, ym);
      const beforeStart = c.start_date && p.to < c.start_date; // לפני שהתחילו לעבוד עם התוכנה — רק אם כבר נרשם משהו
      // מע"מ ומקדמות — רק לתקופות שהסתיימו
      const np = c.entity_type === 'nonprofit'; // מלכ"ר: אין דיווח מע"מ ומקדמות; במקומם מס שכר
      if (!np && c.entity_type !== 'household' && !seen.has(p.key) && p.to < today) {
        seen.add(p.key);
        for (const kind of c.entity_type === 'exempt' ? ['advance'] : ['vat', 'advance']) {
          const f = db.prepare('SELECT * FROM filings WHERE company_id = ? AND kind = ? AND period = ?').get(c.id, kind, p.key);
          if (beforeStart && !f) continue;
          out.push({ company_id: c.id, company: c.name, kind, kind_label: KIND_LABEL[kind], period: p.key, period_label: p.label,
            due_date: dueDate(p.endYear, p.endMonth, params.deadlines[kind]), status: f ? f.status : 'open', amount: f ? f.amount : null });
        }
      }
      const supWht = supplierWhtTotal(db, c.id, `${ym}-01`, `${ym}-31`);
      if (hasEmployees || supWht) {
        const f = db.prepare(`SELECT * FROM filings WHERE company_id = ? AND kind = 'withholding' AND period = ?`).get(c.id, ym);
        if (!(beforeStart && !f)) out.push({ company_id: c.id, company: c.name, kind: 'withholding', kind_label: KIND_LABEL.withholding, period: ym, period_label: `${pad(m)}/${y}`,
          due_date: dueDate(y, m, params.deadlines.withholding), status: f ? f.status : 'open', amount: f ? f.amount : (supWht || null), note: supWht ? `כולל ${L.fromAg(supWht).toLocaleString('he-IL')} ₪ שנוכו במקור מספקים` : undefined });
        if (np && hasEmployees) {
          const g = db.prepare(`SELECT * FROM filings WHERE company_id = ? AND kind = 'payroll_tax' AND period = ?`).get(c.id, ym);
          if (!(beforeStart && !g)) out.push({ company_id: c.id, company: c.name, kind: 'payroll_tax', kind_label: KIND_LABEL.payroll_tax || 'מס שכר', period: ym, period_label: `${pad(m)}/${y}`,
            due_date: dueDate(y, m, params.deadlines.withholding), status: g ? g.status : 'open', amount: g ? g.amount : null, note: 'מועד ודרך הדיווח — לבדיקה מול רו"ח' });
        }
      }
    }
  }
  const rem = db.prepare(`SELECT r.*, c.name AS company FROM reminders r LEFT JOIN companies c ON c.id = r.company_id WHERE r.done = 0`).all();
  for (const r of rem) out.push({ reminder_id: r.id, company_id: r.company_id, company: r.company || 'כללי', kind: 'reminder', kind_label: r.title, period: '', period_label: r.notes || '', due_date: r.due_date, status: 'open' });
  for (const o of out) {
    o.overdue = o.status === 'open' && o.due_date && o.due_date < today;
    o.days_left = o.due_date ? Math.round((Date.parse(o.due_date) - Date.parse(today)) / 86400000) : null;
  }
  return out.sort((a, b) => (a.due_date || '9').localeCompare(b.due_date || '9'));
}

// ניכוי במקור מספקים בתקופה (נרשם בתשלום לספק)
function supplierWhtTotal(db, companyId, from, to) {
  return db.prepare(`SELECT COALESCE(SUM(jl.credit - jl.debit),0) s FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.company_id = ? AND a.role = 'tax_withheld' AND jl.memo = 'ניכוי במקור מספק' AND je.date BETWEEN ? AND ?`).get(companyId, from, to).s;
}
// ריכוז ניכוי במקור לשנה: מה שספקים נוכו (לדוח 856) ומה שלקוחות ניכו מאיתנו (לדוח השנתי)
function whtYear(db, companyId, year) {
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const suppliers = db.prepare(`SELECT c.name, c.tax_id, c.wht_rate, SUM(jl.credit) AS wht, COUNT(DISTINCT je.id) AS payments,
      SUM((SELECT x.debit FROM journal_lines x JOIN accounts xa ON xa.id = x.account_id WHERE x.entry_id = je.id AND xa.role = 'suppliers')) AS gross
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
    JOIN bank_txns bt ON bt.entry_id = je.id LEFT JOIN documents d ON d.id = bt.document_id LEFT JOIN contacts c ON c.id = d.contact_id
    WHERE je.company_id = ? AND a.role = 'tax_withheld' AND jl.memo = 'ניכוי במקור מספק' AND je.date BETWEEN ? AND ? GROUP BY c.id ORDER BY wht DESC`).all(companyId, from, to);
  const customers = db.prepare(`SELECT contact_name AS name, contact_tax_id AS tax_id, SUM(wht) AS wht, SUM(total) AS gross, COUNT(*) AS docs FROM documents
    WHERE company_id = ? AND wht > 0 AND status <> 'cancelled' AND date BETWEEN ? AND ? GROUP BY contact_id ORDER BY wht DESC`).all(companyId, from, to);
  return { year, suppliers, customers };
}
module.exports = { supplierWhtTotal, whtYear, periodFor, dueDate, vatReport, closeVat, reopenFiling, advanceReport, closeAdvance, setFilingStatus, deadlines, KIND_LABEL };
