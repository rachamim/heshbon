// מרכז דיווחים לרשויות: כל דיווח מוכן — סכומים לפי השדות בטפסים, קבצים להעלאה, וקישורים.
// המשתמש רק מגיש ומסמן "הוגש".
const L = require('./ledger');
const T = require('./tax');
const P = require('./payroll');

const pad = (n, len) => String(Math.abs(Math.round(n))).padStart(len, '0').slice(-len);
const sign = (n) => (n < 0 ? '-' : '+');
const shek = (ag) => Math.round(ag / 100); // הקובץ בשקלים שלמים
const digits = (s) => String(s || '').replace(/\D/g, '');
const validId = (s) => { const d = digits(s); return d.length >= 8 && d.length <= 9 && /[1-9]/.test(d); };

// ---------- קובץ מע"מ מפורט PCN874 ----------
// מבנה: רשומת פתיחה O, רשומות תנועה (S/L/T…), רשומת סגירה X. ראו מסמך רשות המסים לבתי תוכנה.
function pcn874(db, companyId, ym) {
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const rep = T.vatReport(db, companyId, ym);
  const p = rep.period;
  const vatId = digits(c.vat_id);
  const warnings = [];
  if (!validId(vatId)) warnings.push('חסר מספר עוסק (ח.פ) תקין לחברה בהגדרות.');

  const docs = db.prepare(`SELECT d.*, ct.tax_id AS ct_tax FROM documents d LEFT JOIN contacts ct ON ct.id = d.contact_id
    WHERE d.company_id = ? AND d.status != 'cancelled' AND d.date BETWEEN ? AND ? ORDER BY d.date, d.id`).all(companyId, p.from, p.to);
  const lines = []; let salesCount = 0, inputCount = 0;
  let privNet = 0, privVat = 0, privCount = 0, privSign = 1;

  const rec = (type, id, date, ref, vatAg, netAg, neg, alloc = '') =>
    type + pad(digits(id) || 0, 9) + date.replace(/-/g, '') + '0000' + pad(digits(ref) || 0, 9) + pad(shek(Math.abs(vatAg)), 9) + (neg ? '-' : '+') + pad(shek(Math.abs(netAg)), 10) + pad(digits(alloc) || 0, 9);

  for (const d of docs) {
    const k = d.kind;
    if (k === 'sale_receipt') continue; // קבלה אינה מסמך מע"מ
    const neg = k === 'sale_credit' || k === 'purchase_credit';
    const tax = d.contact_tax_id || d.ct_tax;
    if (k.startsWith('sale')) {
      if (d.vat === 0 && d.net > 0 && !validId(tax)) { privNet += neg ? -d.net : d.net; privCount++; continue; }
      if (validId(tax)) { lines.push(rec('S', tax, d.date, d.number, d.vat, d.net, neg, d.allocation_number)); salesCount++; }
      else { privNet += neg ? -d.net : d.net; privVat += neg ? -d.vat : d.vat; privCount++; }
    } else {
      if (!d.vat) continue; // רכישות פטורות לא נכללות
      const allowed = Math.round(d.vat * Number(d.vat_deductible_pct ?? 100) / 100);
      if (!validId(tax)) warnings.push(`חשבונית ספק ${d.number || ''} מ${d.contact_name || '—'} (${d.date}) בלי ח.פ של הספק — חובה למלא כדי לקזז.`);
      lines.push(rec('T', tax, d.date, d.number, allowed, d.net, neg, d.allocation_number)); inputCount++;
    }
  }
  if (privCount) { // מכירות ללקוחות לא מזוהים — שורה מרוכזת אחת
    lines.push(rec('L', 0, p.to, privCount, privVat, privNet, privNet < 0)); salesCount++;
  }

  // תשומות שנרשמו בלי חשבונית (למשל מתנועת בנק) לא נכנסות לקובץ — מתריעים
  const docInput = docs.filter(d => d.kind.startsWith('purchase') && d.vat).reduce((s, d) => s + (d.kind === 'purchase_credit' ? -1 : 1) * Math.round(d.vat * Number(d.vat_deductible_pct ?? 100) / 100), 0);
  const bookInput = rep.inputVat + rep.inputAssetsVat;
  if (Math.abs(bookInput - docInput) > 100) warnings.push(`מע"מ תשומות בספרים (${L.fromAg(bookInput).toLocaleString('he-IL')} ₪) שונה ממה שיש בחשבוניות ספק (${L.fromAg(docInput).toLocaleString('he-IL')} ₪). כנראה יש הוצאות שנרשמו מהבנק בלי חשבונית — כדי לקזז, צריך לרשום את החשבוניות עצמן.`);

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()).replace(/-/g, '');
  const header = 'O' + pad(vatId, 9) + p.key.replace('-', '') + '1' + today
    + sign(rep.taxableSales) + pad(shek(rep.taxableSales), 11) + sign(rep.outputVat) + pad(shek(rep.outputVat), 9)
    + '+' + pad(0, 11) + '+' + pad(0, 9) + pad(salesCount, 9)
    + sign(rep.exemptSales) + pad(shek(rep.exemptSales), 11)
    + sign(rep.inputVat) + pad(shek(rep.inputVat), 9) + sign(rep.inputAssetsVat) + pad(shek(rep.inputAssetsVat), 9) + pad(inputCount, 9)
    + sign(rep.payable) + pad(shek(rep.payable), 11);
  const text = [header, ...lines, 'X' + pad(vatId, 9)].join('\r\n') + '\r\n';
  return { text, fileName: `PCN874_${vatId}_${p.key.replace('-', '')}.txt`, warnings, salesCount, inputCount, period: p };
}

// ---------- בדיקת הוצאות רכב מול שווי רכב (מקדמות הוצאות עודפות, סעיף 181ב) ----------
function carCheck(db, companyId, year) {
  const from = `${year}-01-01`, to = `${year}-12-31`;
  const vehicleExp = db.prepare(`SELECT COALESCE(SUM(jl.debit - jl.credit),0) AS s FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.company_id = ? AND je.date BETWEEN ? AND ? AND a.type IN ('expense','cogs')
      AND (a.group_name = 'רכב' OR a.name LIKE '%רכב%' OR a.name LIKE '%דלק%') AND a.name NOT LIKE '%שווי%'`).get(companyId, from, to).s;
  let carValues = 0;
  for (const r of db.prepare(`SELECT p.data FROM payslips p JOIN payroll_runs r ON r.id = p.run_id
      WHERE r.company_id = ? AND r.status = 'posted' AND r.period BETWEEN ? AND ?`).all(companyId, `${year}-01`, `${year}-12`)) {
    try { carValues += JSON.parse(r.data).carValue || 0; } catch { }
  }
  const atRisk = vehicleExp > 0 && carValues === 0;
  return { year, vehicleExp, carValues, atRisk, advanceRisk: atRisk ? Math.round(vehicleExp * 0.45) : 0 };
}

// ---------- מרכז הדיווחים ----------
const LINKS = {
  vat: 'https://www.gov.il/he/service/reporting-or-payment-of-vat-reports',
  pcn: 'https://www.gov.il/he/service/detailed-vat-reporting',
  advance: 'https://www.gov.il/he/service/itc-payment-online-incometax',
  withholding: 'https://www.gov.il/he/service/socialsecuritypaymentforemployees',
  report126: 'https://www.gov.il/he/service/report126',
  registrar: 'https://www.gov.il/he/service/companies_annual_report',
  annual: 'https://www.gov.il/he/service/reporting-and-payment-annual-tax-report-2025-companies',
  np1215: 'https://www.gov.il/he/service/itc1215',
  npRegistrar: 'https://www.gov.il/he/service/association_annual_reporting_obligations',
};

function center(db, { today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()) } = {}) {
  const items = T.deadlines(db, { today, monthsBack: 4 }).filter(x => ['vat', 'advance', 'withholding', 'payroll_tax'].includes(x.kind));
  const out = [];
  for (const x of items) {
    if (x.status === 'paid' && x.due_date < today) continue; // מה שכבר נסגר ושולם — לא מציגים
    const it = { ...x, fields: [], files: [], link: LINKS[x.kind], warnings: [] };
    try {
      if (x.kind === 'vat') {
        const r = T.vatReport(db, x.company_id, x.period);
        it.fields = [
          ['עסקאות חייבות (ללא מע"מ)', r.taxableSales], ['מע"מ עסקאות', r.outputVat], ['עסקאות פטורות / בשיעור אפס', r.exemptSales],
          ['מע"מ תשומות ציוד', r.inputAssetsVat], ['מע"מ תשומות אחרות', r.inputVat], [r.payable >= 0 ? 'סה"כ לתשלום' : 'סה"כ להחזר', Math.abs(r.payable)],
        ];
        it.amount = r.payable; it.warnings = r.warnings;
        it.files.push({ label: 'קובץ מע"מ מפורט (PCN874)', url: `/api/c/${x.company_id}/pcn874/${x.period}` });
      } else if (x.kind === 'advance') {
        const a = T.advanceReport(db, x.company_id, x.period);
        it.fields = [['מחזור עסקאות', a.turnover], ['שיעור מקדמה', null, `${a.rate || 0}%`], ...(a.whtOffset ? [['מקדמה לפי מחזור', a.amount], ['קיזוז ניכוי במקור מלקוחות', a.whtOffset]] : []), ['מקדמה לתשלום', a.toPay]];
        it.amount = a.toPay; it.warnings = a.warnings;
      } else if (x.kind === 'withholding') {
        const r = P.report102(db, x.company_id, x.period);
        const sup = T.supplierWhtTotal(db, x.company_id, `${x.period}-01`, `${x.period}-31`);
        const hasEmp = db.prepare('SELECT COUNT(*) n FROM employees WHERE company_id = ? AND active = 1').get(x.company_id).n > 0;
        if (!r && hasEmp) { it.warnings.push('עוד לא הוכנה משכורת לחודש הזה (מסך "שכר ועובדים").'); }
        if (r) {
          it.fields = [['מספר עובדים', null, String(r.employees)], ['שכר ברוטו', r.gross], ['ניכוי מס הכנסה', r.incomeTax],
            ['ביטוח לאומי ובריאות — עובד', r.niEmployee + r.healthEmployee], ['ביטוח לאומי — מעסיק', r.niEmployer]];
          it.amount = r.totalToPay;
        }
        if (sup) { it.fields.push(['ניכוי במקור מתשלומים לספקים', sup]); it.amount = (it.amount || 0) + sup; }
        if (r || sup) it.fields.push(['סה"כ לתשלום', it.amount]);
      } else if (x.kind === 'payroll_tax') {
        it.fields = [['מס שכר (7.5% מהשכר)', x.amount || 0]]; it.amount = x.amount; it.warnings.push('מועד ואופן התשלום של מס שכר — לבדיקה מול רואה החשבון.');
      }
    } catch (e) { it.warnings.push(e.message); }
    out.push(it);
  }
  // משימות שנתיות
  // שנת המס הבאה להגשה: עד סוף אפריל — השנה שעברה; אחרי זה — השנה הנוכחית (מוגשת בשנה הבאה)
  const cy = Number(today.slice(0, 4)); const prev = today.slice(5, 7) <= '04' ? cy - 1 : cy; const y = prev + 1;
  const companies = db.prepare('SELECT * FROM companies WHERE active = 1').all();
  const annual = [];
  for (const c of companies) {
    const emp = db.prepare('SELECT COUNT(*) n FROM employees WHERE company_id = ?').get(c.id).n;
    if (emp) {
      const emps = db.prepare('SELECT id, name FROM employees WHERE company_id = ?').all(c.id);
      annual.push({ company_id: c.id, company: c.name, title: `טופס 106 לכל עובד — שנת ${prev}`, due: `${y}-03-31`, how: 'מדפיסים ונותנים לכל עובד.', files: emps.map(e => ({ label: e.name, url: `/api/c/${c.id}/form106/${prev}/${e.id}` })) });
      annual.push({ company_id: c.id, company: c.name, title: `דוח 126 שנתי (שכר) — שנת ${prev}`, due: `${y}-04-30`, how: 'הריכוז מוכן — משדרים באתר רשות המסים.', link: LINKS.report126, files: [{ label: 'ריכוז 126', url: `/api/c/${c.id}/report126/${prev}` }] });
    }
    const w = T.whtYear(db, c.id, prev);
    if (w.suppliers.length) annual.push({ company_id: c.id, company: c.name, title: `דוח 856 (ניכוי במקור מספקים) — שנת ${prev}`, due: `${y}-04-30`, how: `נוכה מ־${w.suppliers.length} ספקים. הרשימה המלאה: דוחות ← ניכוי במקור.`, link: LINKS.report126 });
    if (c.entity_type === 'exempt') {
      annual.push({ company_id: c.id, company: c.name, title: `הצהרת עוסק פטור על מחזור ${prev} למע"מ`, due: `${prev + 1}-01-31`, how: `עד 31 בינואר. המחזור לפי הקבלות: ${(require('./nonprofit').exemptTurnover(db, c.id, prev).turnover / 100).toLocaleString('he-IL')} ₪.`, link: 'https://www.gov.il/he/service/vat-exempt-dealer-annual-statement' });
    }
    if (c.entity_type === 'nonprofit') {
      annual.push({ company_id: c.id, company: c.name, title: `דוח כספי ודוח מילולי לרשם העמותות — שנת ${prev}`, due: `${prev + 1}-06-30`, how: 'עד 30 ביוני בשנה שאחרי שנת הדוח (רואה חשבון בהסדר אורכות — מאוחר יותר). נדרש גם לאישור ניהול תקין.', link: LINKS.npRegistrar });
      annual.push({ company_id: c.id, company: c.name, title: `טופס 1215 (דוח שנתי של מוסד ציבורי / מלכ"ר) — שנת ${prev}`, due: null, how: 'מוגש לרשות המסים, בדרך כלל ע"י רואה החשבון. "דוחות" ← "ייצוא לרו"ח" מכין את החומר.', link: LINKS.np1215 });
    } else if (c.entity_type === 'household') {
      annual.push({ company_id: c.id, company: c.name, title: `בדיקת החזר מס (טופס 135) — שנת ${cy - 1} ואחורה`, due: `${cy}-12-31`, how: `מסך "משק בית — החזרי מס" מראה מה נאסף: תרומות, ביטוח חיים, הפקדות לפנסיה, טופסי 106. אפשר לבקש החזר עד 6 שנים אחורה — שנת ${cy - 6} נסגרת ב-31.12.${cy}.`, link: 'https://www.gov.il/he/service/itc135' });
    } else {
      annual.push({ company_id: c.id, company: c.name, title: `דוח שנתי 1214 ומאזן — שנת ${prev}`, due: null, how: 'מוגש וחתום ע"י רואה החשבון. מסך "דוחות" ← "ייצוא לרו"ח" מכין לו את כל החומר.', link: LINKS.annual });
      annual.push({ company_id: c.id, company: c.name, title: `דיווח שנתי לרשם החברות — ${cy}`, due: null, how: 'אגרה ועדכון פרטים, פעם בשנה, באתר "תאגידים ברשת".', link: LINKS.registrar });
    }
  }
  return { today, items: out, annual };
}

module.exports = { carCheck, pcn874, center, LINKS };

// ---------- טופס 106 לעובד ודוח 126 שנתי (ריכוז) — דפים להדפסה ----------
const fmt = (ag) => (Math.round(ag || 0) / 100).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const page = (title, body) => `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>body{font-family:Arial,sans-serif;margin:30px;color:#111}h1{font-size:20px}table{border-collapse:collapse;width:100%;margin:10px 0}td,th{border:1px solid #999;padding:6px 8px;text-align:right}th{background:#eee}.n{text-align:left;direction:ltr}.muted{color:#666;font-size:12px}@media print{.np{display:none}}</style></head>
<body><button class="np" onclick="print()">🖨 הדפס / שמור PDF</button>${body}</body></html>`;

function form106(db, companyId, year, employeeId) {
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const e = P.annualSummary(db, companyId, year).find(x => x.employee_id === Number(employeeId));
  if (!e) throw L.httpErr(404, 'אין לעובד משכורות רשומות בשנה הזו');
  const t = e.totals;
  const rows = [['חודשי עבודה', e.months, true], ['הכנסה ממשכורת (ברוטו)', t.gross], ['הכנסה חייבת', t.taxable], ['מס הכנסה שנוכה', t.incomeTax],
    ['ביטוח לאומי עובד', t.niEmployee], ['דמי ביטוח בריאות', t.healthEmployee], ['הפרשות עובד לקופת גמל / פנסיה', t.pensionEmployee],
    ['הפרשות מעסיק לקופת גמל / פנסיה', t.pensionEmployer], ['הפרשות מעסיק לפיצויים', t.severance], ['קרן השתלמות — עובד', t.studyEmployee], ['קרן השתלמות — מעסיק', t.studyEmployer], ['נטו ששולם', t.net]];
  return page(`טופס 106 ${year} — ${e.name}`, `<h1>טופס 106 — ריכוז שנתי לעובד, שנת ${year}</h1>
    <table><tr><th>מעסיק</th><td>${esc(c.name)}</td><th>תיק ניכויים</th><td>${esc(c.deductions_file || '')}</td></tr>
    <tr><th>עובד</th><td>${esc(e.name)}</td><th>תעודת זהות</th><td>${esc(e.id_number || '')}</td></tr></table>
    <table><tr><th>פריט</th><th>סכום (₪)</th></tr>${rows.map(([l, v, raw]) => `<tr><td>${l}</td><td class="n">${raw ? v : fmt(v)}</td></tr>`).join('')}</table>
    <p class="muted">הופק מתוכנת "חשבון" על סמך תלושי השכר שנרשמו. יש לבדוק מול תלושי השכר לפני מסירה לעובד.</p>`);
}

function report126(db, companyId, year) {
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const list = P.annualSummary(db, companyId, year);
  const sum = (k) => list.reduce((s, e) => s + (e.totals[k] || 0), 0);
  return page(`ריכוז 126 ${year} — ${c.name}`, `<h1>ריכוז שנתי לדוח 126 — ${esc(c.name)}, שנת ${year}</h1>
    <p>תיק ניכויים: ${esc(c.deductions_file || '—')} · מספר עובדים: ${list.length}</p>
    <table><tr><th>עובד</th><th>ת.ז</th><th>חודשים</th><th>ברוטו</th><th>הכנסה חייבת</th><th>מס שנוכה</th><th>ב"ל ובריאות עובד</th><th>ב"ל מעסיק</th><th>פנסיה מעסיק</th><th>פיצויים</th></tr>
    ${list.map(e => `<tr><td>${esc(e.name)}</td><td>${esc(e.id_number || '')}</td><td>${e.months}</td><td class="n">${fmt(e.totals.gross)}</td><td class="n">${fmt(e.totals.taxable)}</td><td class="n">${fmt(e.totals.incomeTax)}</td><td class="n">${fmt((e.totals.niEmployee || 0) + (e.totals.healthEmployee || 0))}</td><td class="n">${fmt(e.totals.niEmployer)}</td><td class="n">${fmt(e.totals.pensionEmployer)}</td><td class="n">${fmt(e.totals.severance)}</td></tr>`).join('')}
    <tr><th>סה"כ</th><th></th><th></th><th class="n">${fmt(sum('gross'))}</th><th class="n">${fmt(sum('taxable'))}</th><th class="n">${fmt(sum('incomeTax'))}</th><th class="n">${fmt(sum('niEmployee') + sum('healthEmployee'))}</th><th class="n">${fmt(sum('niEmployer'))}</th><th class="n">${fmt(sum('pensionEmployer'))}</th><th class="n">${fmt(sum('severance'))}</th></tr></table>
    <p class="muted">אלה הנתונים לדוח 126. השידור עצמו נעשה באתר רשות המסים (שירות "שידור דוחות 126 ו-856"). את מבנה הקובץ הממוחשב אוסיף אחרי בדיקה מול המפרט הרשמי.</p>`);
}

module.exports.form106 = form106;
module.exports.report126 = report126;
