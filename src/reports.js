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

  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const header = 'O' + pad(vatId, 9) + p.key.replace('-', '') + '1' + today
    + sign(rep.taxableSales) + pad(shek(rep.taxableSales), 11) + sign(rep.outputVat) + pad(shek(rep.outputVat), 9)
    + '+' + pad(0, 11) + '+' + pad(0, 9) + pad(salesCount, 9)
    + sign(rep.exemptSales) + pad(shek(rep.exemptSales), 11)
    + sign(rep.inputVat) + pad(shek(rep.inputVat), 9) + sign(rep.inputAssetsVat) + pad(shek(rep.inputAssetsVat), 9) + pad(inputCount, 9)
    + sign(rep.payable) + pad(shek(rep.payable), 11);
  const text = [header, ...lines, 'X' + pad(vatId, 9)].join('\r\n') + '\r\n';
  return { text, fileName: `PCN874_${vatId}_${p.key.replace('-', '')}.txt`, warnings, salesCount, inputCount, period: p };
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
};

function center(db, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const items = T.deadlines(db, { today, monthsBack: 4 }).filter(x => ['vat', 'advance', 'withholding'].includes(x.kind));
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
        it.fields = [['מחזור עסקאות', a.turnover], ['שיעור מקדמה', null, `${a.rate || 0}%`], ['מקדמה לתשלום', a.amount]];
        it.amount = a.amount; it.warnings = a.warnings;
      } else if (x.kind === 'withholding') {
        const r = P.report102(db, x.company_id, x.period);
        if (!r) { it.warnings.push('עוד לא הוכנה משכורת לחודש הזה (מסך "שכר ועובדים").'); }
        else {
          it.fields = [['מספר עובדים', null, String(r.employees)], ['שכר ברוטו', r.gross], ['ניכוי מס הכנסה', r.incomeTax],
            ['ביטוח לאומי ובריאות — עובד', r.niEmployee + r.healthEmployee], ['ביטוח לאומי — מעסיק', r.niEmployer], ['סה"כ לתשלום', r.totalToPay]];
          it.amount = r.totalToPay;
        }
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
      annual.push({ company_id: c.id, company: c.name, title: `טופס 106 לכל עובד — שנת ${prev}`, due: `${y}-03-31`, how: 'מסך "שכר ועובדים" ← סיכום שנתי. מדפיסים ונותנים לכל עובד.' });
      annual.push({ company_id: c.id, company: c.name, title: `דוח 126 שנתי (שכר) — שנת ${prev}`, due: `${y}-04-30`, how: 'מבוסס על הסיכום השנתי במסך השכר. משדרים באתר רשות המסים.', link: LINKS.report126 });
    }
    annual.push({ company_id: c.id, company: c.name, title: `דוח 856 (ניכוי במקור מספקים) — שנת ${prev}`, due: `${y}-04-30`, how: 'רק אם נוכה מס במקור בתשלומים לספקים.', link: LINKS.report126 });
    annual.push({ company_id: c.id, company: c.name, title: `דוח שנתי 1214 ומאזן — שנת ${prev}`, due: null, how: 'מוגש וחתום ע"י רואה החשבון. מסך "דוחות" ← "ייצוא לרו"ח" מכין לו את כל החומר.', link: LINKS.annual });
    annual.push({ company_id: c.id, company: c.name, title: `דיווח שנתי לרשם החברות — ${cy}`, due: null, how: 'אגרה ועדכון פרטים, פעם בשנה, באתר "תאגידים ברשת".', link: LINKS.registrar });
  }
  return { today, items: out, annual };
}

module.exports = { pcn874, center, LINKS };
