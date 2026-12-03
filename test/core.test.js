const test = require('node:test');
const assert = require('node:assert');
const XLSX = require('xlsx');
const DB = require('../src/db');
const L = require('../src/ledger');
const D = require('../src/documents');
const T = require('../src/tax');
const P = require('../src/payroll');
const B = require('../src/bank');
const taxparams = require('../src/taxparams');
// בבדיקות: כל גוף נפתח עם פרטי עסק תקינים (חובה להפקת מסמך), אלא אם נאמר אחרת
const _cc = L.createCompany; L.createCompany = (db, d) => _cc(db, { vat_id: '515974020', address: 'הרצל 1, תל אביב', ...d });

function setup() {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'חברת בדיקה', vat_id: '123456782', vat_period: 'bimonthly', advance_rate: 3.1, start_date: '2026-01-01' });
  return { db, cid };
}

test('חשבונית מכירה וחשבונית ספק נרשמות מאוזנות ודוח מע"מ נכון', () => {
  const { db, cid } = setup();
  const s = D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-09-10', contact_name: 'פסגות הרבי', net: 35000 });
  assert.ok(s.warnings.length === 1, 'אזהרת מספר הקצאה מעל 5,000');
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-10-05', contact_name: 'ספק חומרים', total: 11800 });
  // דלק: 2/3 מהמע"מ מותר
  const fuel = L.accountByCode(db, cid, '7040');
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-10-06', contact_name: 'פז', total: 1180, account_id: fuel.id, vat_deductible_pct: 66.67 });
  const tb = L.trialBalance(db, cid);
  assert.strictEqual(tb.reduce((s, r) => s + r.balance, 0), 0, 'מאזן בוחן מאוזן');
  const rep = T.vatReport(db, cid, '2026-10');
  assert.strictEqual(rep.period.label, '09-10/2026');
  assert.strictEqual(rep.taxableSales, 3500000);
  assert.strictEqual(rep.outputVat, 630000);
  assert.strictEqual(rep.inputVat, 180000 + 12000); // 2/3 בדיוק (תקנה 18)
  assert.strictEqual(rep.payable, 630000 - rep.inputVat);
  assert.strictEqual(rep.dueDate, '2026-11-19');
  T.closeVat(db, cid, '2026-10', { confirmation: '123' });
  const pay = L.balanceOf(db, L.accountByRole(db, cid, 'vat_payable').id);
  assert.strictEqual(pay, -rep.payable, 'יתרת מע"מ לתשלום');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'vat_out').id), 0);
  assert.throws(() => T.closeVat(db, cid, '2026-10'));
  const adv = T.advanceReport(db, cid, '2026-10');
  assert.strictEqual(adv.amount, Math.round(3500000 * 0.031));
});

test('רווח והפסד', () => {
  const { db, cid } = setup();
  D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-03-01', contact_name: 'לקוח', net: 1000 });
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-03-02', contact_name: 'ספק', net: 400 });
  const pl = L.profitAndLoss(db, cid, '2026-01-01', '2026-12-31');
  assert.strictEqual(pl.income, 100000);
  assert.strictEqual(pl.cogs, 40000);
  assert.strictEqual(pl.profit, 60000);
});

test('חישוב תלוש שכר 2026', () => {
  const { db } = setup();
  const params = taxparams.get(db, 2026);
  const emp = { base_salary: 1000000, credit_points: 2.25, pension_employee_pct: 6, pension_employer_pct: 6.5, severance_pct: 6, study_employee_pct: 0, study_employer_pct: 0, car_value: 0 };
  const c = P.calcPayslip(params, emp);
  // מס: 7,010×10% + 2,990×14% = 1,119.60 פחות 2.25×242=544.50 פחות זיכוי פנסיה 35%×600=210
  assert.strictEqual(c.taxBefore, 111960);
  assert.strictEqual(c.incomeTax, 111960 - 54450 - 21000);
  // ביטוח לאומי: 7,703 בשיעור מופחת, 2,297 בשיעור מלא
  assert.strictEqual(c.niEmployee, Math.round(770300 * 0.0104) + Math.round(229700 * 0.07));
  assert.strictEqual(c.healthEmployee, Math.round(770300 * 0.0323) + Math.round(229700 * 0.0517));
  assert.strictEqual(c.net, 1000000 - c.incomeTax - c.niEmployee - c.healthEmployee - 60000);
  // שכר גבוה: מדרגת 20% עד 19,000 ב־2026
  const hi = P.calcPayslip(params, { ...emp, base_salary: 2000000 });
  const expected = Math.round((701 + 3050 * 0.14 + 8940 * 0.2 + 1000 * 0.31) * 100);
  assert.strictEqual(hi.taxBefore, expected);
});

test('הרצת שכר ורישום', () => {
  const { db, cid } = setup();
  db.prepare(`INSERT INTO employees(company_id, name, base_salary, credit_points) VALUES (?, 'עובד א', 1200000, 2.25)`).run(cid);
  db.prepare(`INSERT INTO employees(company_id, name, base_salary, credit_points, car_value) VALUES (?, 'עובד ב', 900000, 2.75, 250000)`).run(cid);
  const run = P.prepareRun(db, cid, '2026-10', {});
  assert.strictEqual(run.slips.length, 2);
  P.postRun(db, cid, '2026-10');
  const tb = L.trialBalance(db, cid);
  assert.strictEqual(tb.reduce((s, r) => s + r.balance, 0), 0);
  const r102 = P.report102(db, cid, '2026-10');
  assert.strictEqual(r102.employees, 2);
  const f = db.prepare(`SELECT * FROM filings WHERE kind = 'withholding'`).get();
  assert.strictEqual(f.due_date, '2026-11-15');
  P.unpostRun(db, cid, '2026-10');
  // לא מוחקים מהספרים: נשארת המקורית + פקודה הפוכה, וסך כל החשבונות מתאפס
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM journal_entries').get().n, 2);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM journal_entries WHERE reversed_by IS NOT NULL').get().n, 1);
  for (const r of L.trialBalance(db, cid)) assert.strictEqual(r.balance, 0, r.name);
});

test('ייבוא דף בנק, הצעות שיוך ורישום', () => {
  const { db, cid } = setup();
  const ba = B.createBankAccount(db, cid, { name: 'פועלים', bank: '12', branch: '681', number: '683945' });
  D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-10-01', contact_name: 'ניו קונטרול', net: 3000 });
  const rows = [
    ['בנק הפועלים - תנועות בחשבון'], [],
    ['תאריך', 'תאריך ערך', 'הפעולה', 'אסמכתא', 'חובה', 'זכות', 'יתרה בש"ח'],
    ['05/10/2026', '05/10/2026', 'העברה מניו קונטרול', '111', '', '3,540.00', '13,540.00'],
    ['07/10/2026', '07/10/2026', 'עמלת פעולות', '', '25.50', '', '13,514.50'],
    ['15/10/2026', '15/10/2026', 'מע"מ תשלום', '', '5,000.00', '', '8,514.50'],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'x');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const parsed = B.parseStatement(buf, 'poalim.xlsx', 'bank');
  assert.strictEqual(parsed.rows.length, 3);
  assert.strictEqual(parsed.rows[0].amount, 354000);
  assert.strictEqual(parsed.rows[1].amount, -2550);
  let r = B.importStatement(db, ba, parsed);
  assert.strictEqual(r.added, 3);
  assert.strictEqual(r.matched, 1, 'התקבול מניו קונטרול נסגר לבד מול החשבונית');
  r = B.importStatement(db, ba, parsed);
  assert.strictEqual(r.added, 0, 'לא מייבא פעמיים');
  const list = B.listTxns(db, cid, { status: 'new' });
  assert.ok(!list.find(t => t.amount === 354000));
  const fee = list.find(t => t.amount === -2550);
  assert.strictEqual(fee.suggestion.label, 'עמלות בנק');
  const res = B.autoPost(db, cid, {});
  assert.strictEqual(res.posted, 0);
  const doc = db.prepare(`SELECT * FROM documents WHERE kind = 'sale_invoice'`).get();
  assert.strictEqual(doc.status, 'paid');
  B.postTxn(db, cid, fee.id, { account_id: fee.suggestion.account_id, learn: true, pattern: 'עמלת פעולות' });
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM rules').get().n, 1);
  const rec = B.reconciliation(db, ba);
  assert.strictEqual(rec.pendingCount, 1);
});

test('כרטיס אשראי: חיוב הופך להוצאה', () => {
  const rows = [['תאריך עסקה', 'שם בית העסק', 'סכום עסקה', 'סכום חיוב'], ['01/11/2026', 'פז חברת נפט', '300', '300']];
  const ws = XLSX.utils.aoa_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'x');
  const p = B.parseStatement(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), 'max.xlsx', 'credit_card');
  assert.strictEqual(p.rows[0].amount, -30000);
});

test('לוח מועדים', () => {
  const { db, cid } = setup();
  const d = T.deadlines(db, { today: '2026-11-28' });
  const vat = d.find(x => x.kind === 'vat' && x.period === '2026-10');
  assert.ok(vat && vat.overdue, 'מע"מ 9-10 באיחור');
  assert.strictEqual(vat.due_date, '2026-11-19');
});

test('לא מציג מועדים מלפני תחילת העבודה בתוכנה', () => {
  const db = DB.open(':memory:');
  L.createCompany(db, { name: 'חדשה', start_date: '2026-11-01' });
  const d = T.deadlines(db, { today: '2026-11-28' });
  assert.strictEqual(d.filter(x => x.kind === 'vat').length, 0);
});

test('יתרת פתיחה מתוך התאמת בנק', () => {
  const { db, cid } = setup();
  const ba = B.createBankAccount(db, cid, { name: 'פועלים' });
  B.importStatement(db, ba, { rows: [{ date: '2026-10-05', description: 'x', reference: '', amount: -1000, balance: 99000 }] });
  const r = B.reconciliation(db, ba);
  assert.strictEqual(r.openingGap, 100000);
  B.postOpening(db, cid, ba, r.openingDate, r.openingGap);
  assert.strictEqual(B.reconciliation(db, ba).openingGap, 0);
});

test('ייצוא מבנה אחיד וקריאה חוזרת', () => {
  const K = require('../src/bkmv'); const X = require('../src/bkmv-export');
  const { db, cid } = setup();
  D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-03-01', contact_name: 'לקוח א', net: 1234.56 });
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-03-02', contact_name: 'ספק', total: 590 });
  const r = X.build(db, cid, { from: '2026-01-01', to: '2026-12-31' });
  const lines = new TextDecoder('windows-1255').decode(r.data).split('\r\n').filter(Boolean);
  assert.ok(lines.filter(l => l.startsWith('B100')).every(l => l.length === 317), 'אורך B100');
  assert.ok(lines.filter(l => l.startsWith('B110')).every(l => l.length === 376), 'אורך B110');
  assert.strictEqual(new TextDecoder('windows-1255').decode(r.ini).split('\r\n')[0].length, 466, 'אורך A000');
  const p = K.parse(r.data);
  const db2 = DB.open(':memory:'); const c2 = L.createCompany(db2, { name: 'בדיקה', withDefaultAccounts: true });
  K.importInto(db2, c2, r.data, { mode: 'full' });
  const sales = L.accountByCode(db2, c2, '4000');
  assert.strictEqual(L.balanceOf(db2, sales.id), -123456);
  assert.ok(X.exportZip(db, cid, { from: '2026-01-01', to: '2026-12-31' }).length > 100);
});

test('עדכון פרטי חברה', () => {
  const { db, cid } = setup();
  L.updateCompany(db, cid, { advance_rate: 2.5, active: 0 });
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(cid);
  assert.strictEqual(c.advance_rate, 2.5);
  assert.strictEqual(c.active, 0);
});

test('תיבת קליטה: כפילות, זיהוי חברה, אישור כהוצאה וארכיון', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const IN = require('../src/inbox');
  const { db, cid } = setup();
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'inb-'));
  const buf = Buffer.from('%PDF-1.4 fake invoice ' + 'x'.repeat(2000));
  const id = IN.addFile(db, FILES, { buffer: buf, name: 'חשבונית.pdf', source: 'upload' });
  assert.ok(id);
  assert.strictEqual(IN.addFile(db, FILES, { buffer: buf, name: 'שוב.pdf' }), null, 'אותו קובץ לא נכנס פעמיים');
  assert.strictEqual(IN.guessCompany(db, { buyer_tax_id: '123-456-782' }), cid);
  assert.strictEqual(IN.guessCompany(db, { buyer_name: 'חברת בדיקה בע"מ' }), cid);
  assert.throws(() => IN.approve(db, id, { kind: 'purchase_invoice' }), /חברה/);
  const r = IN.approve(db, id, { company_id: cid, kind: 'purchase_invoice', document: { contact_name: 'ספק', date: '2026-10-01', total: 1180 } });
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.document_id);
  assert.strictEqual(doc.total, 118000);
  assert.ok(doc.file_name.startsWith('inbox-'));
  assert.throws(() => IN.restore(db, id), /נרשם/);
  const id2 = IN.addFile(db, FILES, { buffer: Buffer.from('work order ' + 'y'.repeat(2000)), name: 'הזמנה.pdf' });
  IN.approve(db, id2, { company_id: cid, kind: 'work_order', note: 'פרויקט א' });
  assert.deepStrictEqual(IN.counts(db), { done: 2, byEntity: {}, unread: 0 });
});

test('תיקיית קליטה: מסמכים לתיבה, אקסל בנק לתנועות, הקובץ עובר ל"נקלט"', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-')); process.env.HESHBON_INTAKE_DIR = dir;
  const FOLD = require('../src/folders');
  const { db, cid } = setup();
  const baId = B.createBankAccount(db, cid, { kind: 'bank', name: 'פועלים', number: '123' });
  FOLD.ensure(db);
  const bankDir = path.join(dir, 'בנק', fs.readdirSync(path.join(dir, 'בנק'))[0]);
  assert.ok(bankDir.endsWith(`[${baId}]`));
  const ws = XLSX.utils.aoa_to_sheet([['תאריך', 'תיאור', 'זכות', 'חובה'], ['05/10/2026', 'העברה מלקוח', 5000, ''], ['06/10/2026', 'עמלה', '', 12]]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'x');
  fs.writeFileSync(path.join(bankDir, 'תנועות.xlsx'), XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
  fs.writeFileSync(path.join(dir, 'מסמכים', 'סריקה.pdf'), Buffer.from('%PDF scan ' + 'z'.repeat(3000)));
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'files-'));
  const r = FOLD.scan(db, FILES);
  assert.deepStrictEqual([r.documents, r.bankFiles, r.txns, r.errors.length], [1, 1, 2, 0]);
  assert.ok(fs.existsSync(path.join(bankDir, 'נקלט', 'תנועות.xlsx')));
  delete process.env.HESHBON_INTAKE_DIR;
});

test("צ'קים ותזרים: התראה על צ'ק בלי כיסוי, ייבוא מאקסל, סימון אוטומטי כנפרע", () => {
  const CF = require('../src/cashflow');
  const { db, cid } = setup();
  const baId = B.createBankAccount(db, cid, { kind: 'bank', name: 'פועלים' });
  const today = '2026-11-28';
  // יתרה בבנק 10,000 לפי דף הבנק
  db.prepare(`INSERT INTO bank_txns(bank_account_id, date, description, amount, balance, hash) VALUES (?,?,?,?,?,?)`).run(baId, '2026-11-27', 'יתרה', 100, 1000000, 'h1');
  CF.saveCheque(db, cid, { direction: 'out', number: '5001', contact_name: 'ספק אלומיניום', amount: 8000, due_date: '2026-12-05', bank_account_id: baId });
  CF.saveCheque(db, cid, { direction: 'out', number: '5002', contact_name: 'ספק זכוכית', amount: 4000, due_date: '2026-12-10', bank_account_id: baId });
  CF.saveRecurring(db, cid, { name: 'שכירות', direction: 'out', amount: 3000, day_of_month: 1 });
  const f = CF.forecast(db, cid, { weeks: 4, today });
  assert.strictEqual(f.opening, 1000000);
  assert.ok(f.alerts.some(a => a.label.includes('5002')), "צ'ק 5002 בלי כיסוי");
  // ייבוא צ'קים במשמרת
  const ws = XLSX.utils.aoa_to_sheet([['מספר שיק', 'שם המושך', 'תאריך פירעון', 'סכום'], ['777', 'לקוח א', '15/12/2026', '6,000.00'], ['778', 'לקוח ב', '15/01/2027', 2500]]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'x');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  assert.deepStrictEqual(CF.importCheques(db, cid, buf, { direction: 'in' }), { added: 2, dup: 0 });
  assert.deepStrictEqual(CF.importCheques(db, cid, buf, { direction: 'in' }), { added: 0, dup: 2 });
  // הצ'ק ירד מהבנק → מסומן לבד
  db.prepare(`INSERT INTO bank_txns(bank_account_id, date, description, amount, hash) VALUES (?,?,?,?,?)`).run(baId, '2026-12-06', "שיק 5001", -800000, 'h2');
  const realNow = Date.now; Date.now = () => new Date('2026-12-07T10:00:00Z').getTime();
  try { assert.strictEqual(CF.autoClear(db, cid), 1); } finally { Date.now = realNow; }
  assert.strictEqual(db.prepare(`SELECT status FROM cheques WHERE number = '5001'`).get().status, 'cleared');
});

test('ארכיון טבלאות: זיהוי סוג, כפילות, ייבוא ספקים וצ\'קים', () => {
  const SH = require('../src/sheets'); const CF = require('../src/cashflow');
  const { db, cid } = setup();
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['רשימת ספקים'], ['שם ספק', 'ח.פ', 'טלפון'], ['אלומיניום הצפון', '512345678', '04-1234567'], ['זכוכית בע"מ', '513333333', '']]), 'ספקים');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["מס' צ'ק", 'ספק', 'תאריך פירעון', 'סכום'], ['1001', 'אלומיניום הצפון', '10/12/2026', 5000]]), "צ'קים");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['תאריך', 'תיאור', 'סכום', 'התאמה'], ['01/11/2026', 'העברה', 100, 'V']]), 'התאמת בנק');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  assert.deepStrictEqual(SH.addWorkbook(db, { buffer: buf, name: 'טבלאות קובי.xlsx' }), { added: 3, dup: false });
  assert.strictEqual(SH.addWorkbook(db, { buffer: buf, name: 'שוב.xlsx' }).dup, true);
  const list = SH.list(db); const byName = Object.fromEntries(list.map(s => [s.sheet_name, s]));
  assert.strictEqual(byName['ספקים'].kind, 'contacts');
  assert.strictEqual(byName["צ'קים"].kind, 'cheques');
  assert.strictEqual(byName['התאמת בנק'].kind, 'reconciliation');
  assert.deepStrictEqual(SH.importContacts(db, cid, byName['ספקים'].id), { added: 2, skipped: 0 });
  assert.strictEqual(db.prepare(`SELECT tax_id FROM contacts WHERE name = 'אלומיניום הצפון'`).get().tax_id, '512345678');
  assert.deepStrictEqual(CF.importCheques(db, cid, SH.asXlsx(db, byName["צ'קים"].id), { direction: 'out' }), { added: 1, dup: 0 });
  assert.strictEqual(SH.list(db, { q: '04-1234567' }).length, 1, 'חיפוש בתוך הטבלאות');
});

test('PCN874: מבנה רשומות, אורכים, סכומים וסימנים', () => {
  const RP = require('../src/reports');
  const { db, cid } = setup();
  D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-09-10', contact_name: 'לקוח מזוהה', contact_tax_id: '514444444', net: 10000 });
  D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-09-12', contact_name: 'לקוח פרטי', net: 1000 });
  D.createDocument(db, cid, { kind: 'sale_credit', date: '2026-10-01', contact_name: 'לקוח מזוהה', contact_tax_id: '514444444', net: 500 });
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-10-05', contact_name: 'ספק', contact_tax_id: '515555555', number: '777', total: 11800 });
  const r = RP.pcn874(db, cid, '2026-10');
  const lines = r.text.trim().split('\r\n');
  assert.strictEqual(lines[0].length, 131, 'אורך רשומת פתיחה');
  assert.ok(lines[0].startsWith('O123456782202610'));
  assert.ok(lines.slice(1, -1).every(l => l.length === 60), 'כל רשומת תנועה 60 תווים');
  assert.strictEqual(lines[lines.length - 1], 'X123456782');
  const S = lines.filter(l => l[0] === 'S'); const T = lines.filter(l => l[0] === 'T'); const Lr = lines.filter(l => l[0] === 'L');
  assert.strictEqual(S.length, 2); assert.strictEqual(T.length, 1); assert.strictEqual(Lr.length, 1);
  assert.strictEqual(S.find(l => l[40] === '-').slice(31, 40), '000000090', 'זיכוי: מע"מ 90 ₪ עם סימן מינוס');
  assert.strictEqual(T[0].slice(31, 40), '000001800');
  assert.strictEqual(T[0].slice(41, 51), '0000010000');
  assert.strictEqual(lines[0].slice(119, 120), '+');
});

test('טופס 106 וריכוז 126 נבנים מתלושים שנרשמו', () => {
  const RP = require('../src/reports');
  const { db, cid } = setup();
  const r = db.prepare(`INSERT INTO employees(company_id, name, id_number, base_salary, credit_points, pension_employee_pct, pension_employer_pct, severance_pct, active) VALUES (?,?,?,?,?,?,?,?,1)`).run(cid, 'עובד בדיקה', '123456782', 1200000, 2.25, 6, 6.5, 6);
  for (const m of ['2026-01', '2026-02']) { P.prepareRun(db, cid, m); P.postRun(db, cid, m); }
  const html = RP.form106(db, cid, 2026, Number(r.lastInsertRowid));
  assert.ok(html.includes('עובד בדיקה') && html.includes('24,000.00'), 'ברוטו שנתי של שני חודשים');
  assert.ok(RP.report126(db, cid, 2026).includes('עובד בדיקה'));
});

test('מעבר מסיסמה אחת למשתמש מנהל', () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mig-')), 'h.db');
  let db = DB.open(f);
  db.prepare(`INSERT INTO settings(key, value) VALUES ('pw_salt','abc'),('pw_hash','def')`).run();
  db.prepare('DELETE FROM users').run(); db.close();
  db = DB.open(f);
  const u = db.prepare('SELECT * FROM users').all();
  assert.strictEqual(u.length, 1); assert.strictEqual(u[0].username, 'admin'); assert.strictEqual(u[0].pw_hash, 'def'); assert.strictEqual(u[0].role, 'admin');
});

test('עובד שעתי עם נסיעות, והפקדות לפי קופה', () => {
  const { db, cid } = setup();
  db.prepare(`INSERT INTO employees(company_id, name, pay_type, hourly_rate, hours_per_month, travel_monthly, base_salary, pension_employee_pct, pension_employer_pct, severance_pct, pension_fund, active) VALUES (?,?,?,?,?,?,?,?,?,?,?,1)`)
    .run(cid, 'שעתי', 'hourly', 5000, 100, 30000, 0, 6, 6.5, 6, 'מגדל מקפת');
  const run = P.prepareRun(db, cid, '2026-03', {});
  const d = run.slips[0].data;
  assert.strictEqual(d.base, 500000, '50 ₪ × 100 שעות');
  assert.strictEqual(d.gross, 530000, 'כולל 300 ₪ נסיעות');
  assert.strictEqual(d.pensionEmployee, 30000, 'פנסיה רק על הבסיס');
  const run2 = P.prepareRun(db, cid, '2026-03', { [run.slips[0].employee_id]: { hours: 120 } });
  assert.strictEqual(run2.slips[0].data.base, 600000);
  const p = P.pensionReport(db, cid, '2026-03');
  assert.strictEqual(p.funds[0].name, 'מגדל מקפת');
  assert.strictEqual(p.funds[0].total, 36000 + 39000 + 36000);
});

test('PCN874: רשומת הפתיחה באותו מבנה בדיוק כמו קובץ אמיתי ששודר ע"י רו"ח', () => {
  const RP = require('../src/reports');
  const real = 'O515791994202503120250414+00000000000+000000000+00000000000+000000000000000000+00000000000+000000000+000000000000000000+00000000000';
  const { db, cid } = setup();
  const mine = RP.pcn874(db, cid, '2026-03').text.split('\r\n')[0];
  const shape = (x) => x.slice(25).replace(/\d/g, '9');   // אחרי מזהה+תקופה+סוג+תאריך: מיקום הסימנים והספרות
  assert.strictEqual(mine.length, real.length);
  assert.strictEqual(shape(mine), shape(real));
});

test('ארכיון דוחות: הוספה, כפילות, רשימה', () => {
  const AR = require('../src/archive');
  const os = require('os'); const fs = require('fs'); const path = require('path');
  const { db, cid } = setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-'));
  const r1 = AR.add(db, dir, { company_id: cid, year: 2024, kind: 'audited', title: 'מבוקר 2024', name: 'a.pdf', buffer: Buffer.from('%PDF-1 test') });
  assert.ok(r1.id);
  const r2 = AR.add(db, dir, { company_id: cid, year: 2024, kind: 'audited', title: 'שוב', name: 'b.pdf', buffer: Buffer.from('%PDF-1 test') });
  assert.ok(r2.dup);
  const l = AR.list(db, cid);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].kind, 'audited'); assert.strictEqual(l[0].mime, 'application/pdf');
});

test('מבנה אחיד: ייבוא מסמכים (C100/D110/D120) מריווחית — חשבוניות, זיכוי, קבלה וצ\'ק', () => {
  const K = require('../src/bkmv');
  const { db, cid } = setup();
  const buf = require('./fixtures/bkmv-docs.js'); // טקסט (הייבוא מקבל גם טקסט וגם קובץ בקידוד חלונות)
  const r = K.importInto(db, cid, buf, { mode: 'full' });
  assert.strictEqual(r.docs, 3, JSON.stringify(r));
  const inv = db.prepare(`SELECT * FROM documents WHERE company_id = ? AND number = '01/000557'`).get(cid);
  assert.strictEqual(inv.kind, 'sale_invoice'); assert.strictEqual(inv.net, 3500000); assert.strictEqual(inv.vat, 630000);
  assert.ok(inv.entry_id, 'נרשם בספרים כשאין פקודות יומן בקובץ');
  assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM document_lines WHERE document_id = ?').get(inv.id).n, 1);
  const cr = db.prepare(`SELECT * FROM documents WHERE company_id = ? AND number = '03/000051'`).get(cid);
  assert.strictEqual(cr.kind, 'sale_credit'); assert.strictEqual(cr.total, 34160);
  const ch = db.prepare(`SELECT * FROM cheques WHERE company_id = ?`).all(cid);
  assert.strictEqual(ch.length, 1); assert.strictEqual(ch[0].amount, 4130000); assert.strictEqual(ch[0].due_date, '2027-01-15');
  const c = db.prepare(`SELECT * FROM contacts WHERE company_id = ? AND name = 'ניו קונטרול בע"מ'`).get(cid);
  assert.strictEqual(c.tax_id, '517239018'); assert.ok(c.address.includes('אופקים'));
  const again = K.importInto(db, cid, buf, { mode: 'full' });
  assert.strictEqual(again.docs, 0, 'לא מייבא פעמיים');
});

test('צדדים קשורים: העברה בין חברות נרשמת בשני הצדדים, יתרת בעל מניות, 3(ט) ו-3(ט1), הסכם', () => {
  const RL = require('../src/related');
  const db = DB.open(':memory:');
  const a = L.createCompany(db, { name: 'דמרי מתכות בע"מ', vat_id: '515974020', start_date: '2025-01-01' });
  const b = L.createCompany(db, { name: 'סמארטי בע"מ', vat_id: '515838522', start_date: '2025-01-01' });
  const ba = B.createBankAccount(db, a, { name: 'פועלים', kind: 'bank' });
  const bb = B.createBankAccount(db, b, { name: 'לאומי', kind: 'bank' });
  const ins = (acc, date, desc, amt, h) => db.prepare('INSERT INTO bank_txns(bank_account_id, date, description, amount, hash) VALUES (?,?,?,?,?)').run(acc, date, desc, amt, h);
  ins(ba, '2026-05-01', 'העברה לסמארטי', -1000000, 'x1');
  ins(bb, '2026-05-02', 'העברה מדמרי', 1000000, 'x2');
  ins(ba, '2026-06-01', 'העברה דמרי רמי', -500000, 'x3');
  const rami = RL.saveParty(db, { name: 'רמי דמרי', kind: 'person', hints: 'דמרי רמי', holdings: [{ company_id: a, percent: 100 }] }).id;
  const t = RL.suggestTransfers(db);
  assert.strictEqual(t.pairs.length, 1); assert.strictEqual(t.single.length, 1); assert.strictEqual(t.single[0].party.id, rami);
  RL.postPair(db, t.pairs[0].out.id, t.pairs[0].in.id);
  RL.postToParty(db, a, t.single[0].txn.id, rami);
  RL.setOpening(db, a, rami, '2025-01-01', 2000, 'מבוקר 2024'); // חייב 2,000 מסוף 2024
  const m = RL.matrix(db);
  const ab = m.rows.find(r => r.company_id === a && r.kind === 'company'); const bA = m.rows.find(r => r.company_id === b && r.kind === 'company');
  assert.strictEqual(ab.balance, 1000000); assert.strictEqual(bA.balance, -1000000); assert.strictEqual(m.mismatches.length, 0);
  assert.strictEqual(m.people[0].heOwes, 700000);
  const checks = RL.taxChecks(db, 2026);
  assert.ok(checks.some(c => c.type === '3t' && c.balance === 700000));
  assert.ok(checks.some(c => c.type === '3t1' && c.balance === 200000), 'יתרה מסוף 2025 שעוד פתוחה — 3(ט1)');
  assert.ok(!RL.taxChecks(db, 2025).some(c => c.type === '3t1'), 'בסוף 2024 עוד לא הייתה יתרה');
  const ag = RL.saveAgreement(db, { company_id: a, party_id: rami, direction: 'to_party', amount: 5000, date: '2026-06-01' });
  const html = RL.agreementHtml(db, ag.id);
  assert.ok(html.includes('6.53%') && html.includes('3(ט1)') && html.includes('רמי דמרי'));
});

test('חיסכון: תשלום בלי חשבונית, גבייה לפי גיל, ריבית איחור, מנויים', () => {
  const SV = require('../src/savings');
  const { db, cid } = setup();
  const ba = B.createBankAccount(db, cid, { name: 'פועלים', kind: 'bank' });
  const d = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10);
  const id = Number(db.prepare('INSERT INTO bank_txns(bank_account_id, date, description, amount, hash) VALUES (?,?,?,?,?)').run(ba, d, 'חומרי ניקוי', -11800, 'n1').lastInsertRowid);
  B.postTxn(db, cid, id, { account_id: L.accountByCode(db, cid, '7030').id, vat_pct: 0 });
  const ni = SV.paymentsWithoutInvoice(db, cid);
  assert.strictEqual(ni.list.length, 1); assert.strictEqual(ni.vatLost, 1800);
  D.createDocument(db, cid, { kind: 'sale_invoice', date: new Date(Date.now() - 50 * 864e5).toISOString().slice(0, 10), contact_name: 'לקוח', net: 1000 });
  const r = SV.receivables(db, cid);
  assert.strictEqual(r.list[0].bucket, '46-60');
  assert.ok(SV.reminderText(db, r.list[0].id).text.includes('פתוחה לתשלום'));
  const lc = SV.lateCost(1000000, '2026-01-01', 6, '2026-07-01');
  assert.strictEqual(lc.days, 181); assert.strictEqual(lc.cost, Math.round(1000000 * 0.06 * 181 / 365));
  for (const [i, m] of ['01', '02', '03', '04'].entries()) db.prepare('INSERT INTO bank_txns(bank_account_id, date, description, amount, hash) VALUES (?,?,?,?,?)').run(ba, `2026-${m}-05`, 'GOOGLE WORKSPACE 1234', -9900, 'g' + i);
  const bs = SV.bankFeesAndSubs(db);
  assert.ok(bs.subs.some(s => /GOOGLE/.test(s.name) && s.monthly === 9900));
});

test('חוברת הדרכה: נשמרת במסד והחיפוש מוצא את הסעיף הנכון', () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const H = require('../src/help');
  H.seed(db); H.seed(db);
  assert.equal(H.all(db).length, H.SECTIONS.length);
  const top = (q) => H.search(db, q, 1)[0]?.key;
  assert.equal(top('איך מחברים מייל'), 'mail');
  assert.equal(top('להעלות תנועות בנק'), 'bank');
  assert.equal(top('מי חייב למי'), 'related');
  assert.equal(top('ריווחית'), 'import');
  assert.equal(top('מכתב מפקיד שומה'), 'advisor');
  assert.equal(top('הוספת משתמש'), 'users');
});

test('תיקיית לקוח: הוספה, כפילות ומונחי חיפוש במייל', () => {
  const os = require('os'), fs = require('fs'), path = require('path');
  const db = DB.open(':memory:'); const CD = require('../src/contactdocs'); CD.ensure(db);
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-'));
  const co = db.prepare("INSERT INTO companies(name) VALUES ('סמארטי')").run().lastInsertRowid;
  const ct = db.prepare("INSERT INTO contacts(company_id, kind, name, tax_id, email) VALUES (?, 'customer', 'ויקטורי רשת סופרמרקטים בע\"מ', '513000000', 'avi@victory1.co.il')").run(co).lastInsertRowid;
  const r1 = CD.add(db, FILES, { company_id: co, contact_id: ct, kind: 'agreement', title: 'הסכם שירות', name: 'הסכם.pdf', buffer: Buffer.from('x'.repeat(3000)) });
  const r2 = CD.add(db, FILES, { company_id: co, contact_id: ct, kind: 'agreement', title: 'שוב', name: 'הסכם2.pdf', buffer: Buffer.from('x'.repeat(3000)) });
  assert.ok(r1.id); assert.equal(r2.dup, r1.id);
  assert.equal(CD.list(db, co, ct).length, 1);
  assert.equal(CD.counts(db, co)[ct], 1);
  const t = CD.nameTerms({ name: 'ויקטורי רשת סופרמרקטים בע"מ', tax_id: '513000000', email: 'avi@victory1.co.il' });
  assert.ok(t.includes('ויקטורי')); assert.ok(t.includes('513000000')); assert.ok(t.includes('@victory1.co.il'));
});

test('מכירות: מועד לפי תנאים, הצעה ← חשבונית, חשבונית חוזרת, קובץ העברות', async () => {
  const S = require('../src/sales');
  const { db, cid } = setup(); S.ensure(db);
  assert.equal(S.dueFromTerms('2026-10-10', 'שוטף+30'), '2026-11-30');
  assert.equal(S.dueFromTerms('2026-10-10', 'מיידי'), '2026-10-10');
  assert.equal(S.dueFromTerms('2026-10-10', '45 יום'), '2026-11-24');
  assert.equal(S.nextRun('2026-01-31', 1, 31), '2026-02-28');
  // הצעת מחיר ← חשבונית מס
  const p = S.saveProposal(db, cid, { kind: 'quote', date: '2026-10-01', contact_name: 'ויקטורי', lines: [{ description: 'ניטור', quantity: 2, unit_price: 500 }] });
  const pr = db.prepare('SELECT * FROM proposals WHERE id = ?').get(p.id);
  assert.equal(pr.net, 100000); assert.equal(pr.status, 'open');
  const cv = S.convertProposal(db, D, cid, p.id, 'sale_invoice');
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(cv.document_id);
  assert.equal(doc.net, 100000); assert.equal(doc.kind, 'sale_invoice');
  assert.throws(() => S.convertProposal(db, D, cid, p.id, 'sale_invoice'));
  // חשבונית חוזרת: מופקת, נשלחת, והתאריך מתקדם
  const ct = db.prepare("SELECT id FROM contacts WHERE company_id = ? AND name = 'ויקטורי'").get(cid).id;
  db.prepare("UPDATE contacts SET email = 'a@b.co.il', payment_terms = 'שוטף+30' WHERE id = ?").run(ct);
  db.prepare(`INSERT INTO recurring_docs(company_id, contact_id, kind, lines, every_months, day_of_month, next_date) VALUES (?,?,?,?,1,5,'2026-10-05')`).run(cid, ct, 'sale_invoice', JSON.stringify([{ description: 'דמי שירות', quantity: 1, unit_price: 1000 }]));
  const sent = [];
  const out = await S.runRecurring(db, D, async (to, subj) => { sent.push(to); return { sent: true }; }, 'https://x', '2026-10-06');
  assert.equal(out.created, 1); assert.equal(sent[0], 'a@b.co.il');
  assert.equal(db.prepare('SELECT next_date FROM recurring_docs').get().next_date, '2026-11-05');
  const last = db.prepare("SELECT * FROM documents WHERE kind = 'sale_invoice' ORDER BY id DESC").get();
  assert.equal(last.due_date, '2026-11-30'); assert.ok(last.sent_at);
  assert.equal((await S.runRecurring(db, D, async () => ({ sent: true }), 'https://x', '2026-10-06')).created, 0);
  // תשלום לספק וקובץ העברות
  const pi = D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-10-05', contact_name: 'ספק חומרים', total: 11800 });
  const pid = typeof pi === 'object' ? pi.id : pi;
  const list = S.supplierPayments(db, cid, '2026-12-31');
  assert.equal(list.length, 1); assert.equal(list[0].open, 1180000);
  const f = S.paymentsFile(db, cid, [pid]);
  assert.equal(f.count, 1); assert.deepEqual(f.missing, ['ספק חומרים']);
  assert.ok(db.prepare('SELECT pay_scheduled FROM documents WHERE id = ?').get(pid).pay_scheduled);
});

test('עמותה (מלכ"ר): קבלה כהכנסה ישירה, בלי חשבוניות ובלי מע"מ, מס שכר, דוח לפי סניף', () => {
  const NP = require('../src/nonprofit'); const T2 = require('../src/tax');
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'הארגון לקידום ספורט העידוד', vat_id: '580764132', entity_type: 'nonprofit', start_date: '2026-01-01' });
  assert.ok(NP.isNonprofit(db, cid));
  const dues = L.accountByCode(db, cid, '4200');
  assert.ok(dues && L.accountByCode(db, cid, '6050').role === 'payroll_tax');
  // חשבונית מס חסומה
  assert.throws(() => D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-03-01', contact_name: 'הורה', net: 100 }), /קבלות/);
  // קבלה על דמי חבר = הכנסה, בלי מע"מ
  const r = D.createDocument(db, cid, { kind: 'sale_receipt', date: '2026-03-01', contact_name: 'הורה של דנה', total: 350, account_id: dues.id, payment_method: 'transfer', project: 'סניף חיפה' });
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.id);
  assert.equal(doc.vat, 0); assert.equal(doc.total, 35000); assert.equal(doc.project, 'סניף חיפה');
  assert.equal(L.balanceOf(db, dues.id), -35000);
  // הוצאה: מע"מ לא מקוזז — הכל הוצאה
  const hall = L.accountByCode(db, cid, '7300');
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-03-05', contact_name: 'אולם ספורט', total: 1180, account_id: hall.id, vat_deductible_pct: 100, project: 'סניף חיפה' });
  assert.equal(L.balanceOf(db, hall.id), 118000);
  assert.equal(L.balanceOf(db, L.accountByRole(db, cid, 'vat_in').id), 0);
  // דוח לפי סניף
  const bp = NP.byProject(db, cid, 2026);
  assert.equal(bp[0].project, 'סניף חיפה'); assert.equal(bp[0].income, 35000); assert.equal(bp[0].expenses, 118000);
  // שכר: מס שכר 7.5%
  db.prepare(`INSERT INTO employees(company_id, name, base_salary, credit_points) VALUES (?, 'מאמנת', 600000, 2.25)`).run(cid);
  P.prepareRun(db, cid, '2026-03', {}); P.postRun(db, cid, '2026-03');
  assert.equal(L.balanceOf(db, L.accountByRole(db, cid, 'payroll_tax').id), 45000);
  const f = db.prepare(`SELECT * FROM filings WHERE company_id = ? AND kind = 'payroll_tax'`).get(cid);
  assert.equal(f.amount, 45000);
  // בלוח המועדים: אין מע"מ ומקדמות, יש מס שכר
  const dl = T2.deadlines(db, { today: '2026-05-01', monthsBack: 3 }).filter(x => x.company_id === cid);
  assert.ok(!dl.some(x => x.kind === 'vat' || x.kind === 'advance'));
  assert.ok(dl.some(x => x.kind === 'payroll_tax'));
  // חברה רגילה לא הושפעה
  const co = L.createCompany(db, { name: 'חברה', start_date: '2026-01-01' });
  assert.ok(!NP.isNonprofit(db, co));
  assert.ok(D.createDocument(db, co, { kind: 'sale_invoice', date: '2026-03-01', contact_name: 'לקוח', net: 100 }).id);
});

test('מרכז לקוחות: בקשה מגיעה, תשובה ומתגים חוזרים ללקוח; מה חדש', () => {
  const HUB = require('../src/hub'); const CL = require('../src/changelog');
  const hub = DB.open(':memory:'); HUB.ensure(hub);
  const cli = DB.open(':memory:'); HUB.ensure(cli);
  L.createCompany(cli, { name: 'הארגון לקידום ספורט העידוד', entity_type: 'nonprofit' });
  const who = HUB.identity(cli, 'https://kolmus-amutot.up.railway.app');
  assert.match(who.install_id, /^[a-f0-9]{24}$/); assert.equal(who.name, 'הארגון לקידום ספורט העידוד');
  const rid = cli.prepare(`INSERT INTO requests(title, priority, user_name) VALUES ('להוסיף דוח נוכחות', 'idea', 'טלי')`).run().lastInsertRowid;
  const row = cli.prepare('SELECT * FROM requests WHERE id = ?').get(rid);
  HUB.receiveRequest(hub, who, row); HUB.receiveRequest(hub, who, row); // פעמיים — לא כפול
  let o = HUB.overview(hub);
  assert.equal(o.clients.length, 1); assert.equal(o.requests.length, 1); assert.equal(o.requests[0].user_name, 'טלי'); assert.equal(o.clients[0].open_count, 1);
  HUB.updateRequest(hub, o.requests[0].id, { status: 'done_client', answer: 'נוסף אצלכם' });
  HUB.updateClient(hub, o.clients[0].id, { flags: { attendance: true }, contact: 'טלי' });
  const res = HUB.answersFor(hub, who.install_id);
  assert.deepEqual(res.flags, { attendance: true });
  HUB.applyAnswers(cli, res.answers);
  const after = cli.prepare('SELECT * FROM requests WHERE id = ?').get(rid);
  assert.equal(after.status, 'done'); assert.equal(after.answer, 'נוסף אצלכם');
  assert.throws(() => HUB.upsertClient(hub, { install_id: 'bad' }));
  assert.ok(CL.since('1.21.0').some(e => e.v === '1.22.0')); assert.equal(CL.since(CL.LOG[0].v).length, 0);
});

test('הסדרים עם רשויות: לוח תשלומים, סימון שולם, תזרים', () => {
  const ARR = require('../src/arrangements'); const CF = require('../src/cashflow');
  const { db, cid } = setup(); ARR.ensure(db);
  const t = new Date().toISOString().slice(0, 10);
  const first = ARR.addMonths(t.slice(0, 8) + '15', 1);
  const { id } = ARR.save(db, cid, { authority: 'מע"מ', office: 'פתח תקווה', total_debt: 58234, down_payment: 10000, down_date: t, installments: 12, first_date: first });
  let a = ARR.list(db, cid)[0];
  assert.equal(a.payments.length, 13);
  assert.equal(a.payments.reduce((s, p) => s + p.amount, 0), 5823400); // סכום כל התשלומים = החוב
  assert.equal(a.payments[1].due_date, first); assert.equal(a.payments[12].due_date, ARR.addMonths(first, 11));
  assert.equal(ARR.addMonths('2027-01-31', 1), '2027-02-28');
  ARR.setPaid(db, cid, a.payments[0].id, true);
  a = ARR.list(db, cid)[0]; assert.equal(a.paid, 1000000); assert.equal(a.next.n, 1);
  // עריכה לא מוחקת את מה שסומן כשולם
  ARR.save(db, cid, { authority: 'מע"מ', total_debt: 58234, down_payment: 10000, down_date: t, installments: 10, first_date: first }, id);
  a = ARR.list(db, cid)[0]; assert.equal(a.payments.length, 11); assert.ok(a.payments[0].paid_date);
  const f = CF.forecast(db, cid, { weeks: 13 });
  const ev = f.rows.flatMap(r => r.events).filter(e => e.type === 'arrangement');
  assert.ok(ev.length >= 2); assert.ok(ev[0].label.includes('הסדר מע"מ')); assert.ok(ev.every(e => e.amount < 0));
  for (const p of a.payments) ARR.setPaid(db, cid, p.id, true);
  assert.equal(ARR.list(db, cid)[0].status, 'done');
  assert.throws(() => ARR.save(db, cid, { authority: 'מע"מ' }));
});

test('נכסים והתחייבויות: תיוק אוטומטי, תזרים, תזכורות, התראת רכב, חריגה', () => {
  const A = require('../src/assets'); const CF = require('../src/cashflow');
  const { db, cid } = setup(); A.ensure(db);
  const t = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  const nextM = A.addMonths(t, 1);
  // חשבון חשמל לפי מילת זיהוי
  const el = A.save(db, cid, { kind: 'utility', name: 'חשמל — המחסן', match_text: 'חברת החשמל', details: { provider: 'חברת החשמל' }, items: [{ type: 'payment', title: 'חשבון', amount: 800, every_months: 2, next_date: nextM }] });
  // רכב פרטי צמוד לעובד בלי שווי
  const emp = db.prepare(`INSERT INTO employees(company_id, name, base_salary) VALUES (?, 'אבי', 800000)`).run(cid).lastInsertRowid;
  const car = A.save(db, cid, { kind: 'vehicle', name: 'טויוטה', details: { plate: '12-345-67', license_type: 'private', employee_id: emp }, items: [{ type: 'expiry', title: 'טסט', next_date: soon, remind_days: 30 }, { type: 'expiry', title: 'ביטוח חובה', next_date: '2099-01-01' }] });
  // חשבונות שמגיעים — מתויקים לבד
  const docs = [];
  for (const [d, tot] of [['2026-01-10', 500], ['2026-03-10', 520], ['2026-05-10', 480], ['2026-07-10', 900]]) docs.push(D.createDocument(db, cid, { kind: 'purchase_invoice', date: d, contact_name: 'חברת החשמל לישראל', total: tot }).id);
  const other = D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-07-11', contact_name: 'ספק אחר', total: 100 }).id;
  assert.equal(db.prepare('SELECT asset_id FROM documents WHERE id = ?').get(docs[0]).asset_id, el.id);
  assert.equal(db.prepare('SELECT asset_id FROM documents WHERE id = ?').get(other).asset_id, null);
  const l = A.list(db, cid); const elA = l.find(a => a.id === el.id); const carA = l.find(a => a.id === car.id);
  assert.equal(elA.docs.length, 4); assert.ok(elA.anomaly && elA.anomaly.pct >= 70); assert.equal(elA.monthly, 40000);
  assert.ok(carA.alerts.some(x => x.level === 'bad'));
  // תזכורות: טסט בעוד 10 ימים + התראת רכב; ביטוח ב-2099 — לא
  const r = A.reminders(db, cid);
  assert.ok(r.some(x => x.label.startsWith('טסט'))); assert.ok(!r.some(x => x.label.startsWith('ביטוח חובה'))); assert.ok(r.some(x => x.alert));
  // חידוש: הטסט עובר שנה קדימה
  const testItem = carA.items.find(i => i.title === 'טסט'); assert.equal(A.renew(db, cid, testItem.id).next_date, A.addMonths(soon, 12));
  // שווי בתלוש ← ההתראה נעלמת
  db.prepare('UPDATE employees SET car_value = 300000 WHERE id = ?').run(emp);
  assert.ok(!A.list(db, cid).find(a => a.id === car.id).alerts.length);
  // תזרים
  const ev = CF.forecast(db, cid, { weeks: 13 }).rows.flatMap(x => x.events).filter(e => e.type === 'fixed');
  assert.ok(ev.length >= 1 && ev.every(e => e.amount === -80000) && ev[0].label.includes('חשמל'));
});

test('בקרה: תיקוני הבוט והבקרים', () => {
  const db = DB.open(':memory:'); taxparams.seed(db);
  const a = L.createCompany(db, { name: 'א', vat_period: 'bimonthly' }), b = L.createCompany(db, { name: 'ב' });
  const inv = D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-09-10', contact_name: 'לקוח', net: 1000 }).id;
  // קבלה מחברה אחרת לא מסמנת שולם
  assert.throws(() => D.createDocument(db, b, { kind: 'sale_receipt', date: '2026-09-11', contact_name: 'זר', total: 1180, invoice_id: inv }), /לא נמצאה/);
  // תאריך לא קיים, סכום ענק, מע"מ מופרך, מספר כפול
  assert.throws(() => D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-13-45', contact_name: 'x', net: 10 }), /תאריך/);
  assert.throws(() => D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-09-10', contact_name: 'x', total: '99999999999999999' }), /גבוה מדי/);
  assert.throws(() => D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-09-10', contact_name: 'x', net: 10, vat_rate: 500 }), /מע"מ/);
  const num = db.prepare('SELECT number FROM documents WHERE id = ?').get(inv).number;
  assert.throws(() => D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-09-10', contact_name: 'x', net: 10, number: num }), /כבר קיים/);
  // נעילת תקופה אחרי דיווח
  T.closeVat(db, a, '2026-10');
  assert.throws(() => D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-09-15', contact_name: 'x', net: 10 }), /כבר דווחה/);
  assert.ok(D.createDocument(db, a, { kind: 'sale_invoice', date: '2026-11-02', contact_name: 'x', net: 10 }).id);
  // שמירת פרמטרי מס עם מדרגה עליונה ריקה לא מאפסת מס
  const p = taxparams.get(db, 2026); p.brackets[p.brackets.length - 1][0] = null; taxparams.save(db, 2026, { brackets: p.brackets });
  assert.strictEqual(taxparams.get(db, 2026).brackets.at(-1)[0], Infinity);
  assert.ok(taxparams.get(db, 2026).ni.maxIncome > 0);
  // רכוש קבוע הולך ל-1500
  const fa = D.createDocument(db, a, { kind: 'purchase_invoice', date: '2026-11-03', contact_name: 'ספק', total: 1180, is_asset: true }).id;
  const e = db.prepare('SELECT a.code FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id JOIN documents d ON d.entry_id = jl.entry_id WHERE d.id = ? AND jl.debit > 0').all(fa).map(r => r.code);
  assert.ok(e.includes('1500'));
});

test('ביטול קבלה, פרטי עסק חובה, יתרות פתיחה ומאזן', () => {
  const db = DB.open(':memory:'); taxparams.seed(db);
  const bare = L.createCompany(db, { name: 'בלי פרטים', vat_id: '', address: '' });
  assert.throws(() => D.createDocument(db, bare, { kind: 'sale_invoice', date: '2026-11-10', contact_name: 'x', net: 10 }), /פרטי העסק/);
  assert.throws(() => L.updateCompany(db, bare, { vat_id: '123456789' }), /ספרת הביקורת/);
  const c = L.createCompany(db, { name: 'חברה' });
  const inv = D.createDocument(db, c, { kind: 'sale_invoice', date: '2026-11-10', contact_name: 'לקוח', net: 1000 }).id;
  const rc = D.createDocument(db, c, { kind: 'sale_receipt', date: '2026-11-11', contact_name: 'לקוח', total: 1180, invoice_id: inv, payment_method: 'transfer' }).id;
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(inv).status, 'paid');
  D.cancelReceipt(db, c, rc, 'סכום שגוי');
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(inv).status, 'open');
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(rc).status, 'cancelled');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, c, 'customers').id, '2099-12-31'), 118000); // הלקוח חייב שוב
  assert.throws(() => D.cancelReceipt(db, c, rc, 'שוב'), /כבר בוטלה/);
  // יתרות פתיחה
  const ba = B.createBankAccount ? null : null;
  const r = D.openingBalances(db, c, { date: '2025-12-31', customers: [{ name: 'לקוח ותיק', ref: '77', amount: 2360 }], suppliers: [{ name: 'ספק ותיק', amount: 500 }] });
  assert.strictEqual(r.docs, 2);
  const nextInv = D.createDocument(db, c, { kind: 'sale_invoice', date: '2026-11-12', contact_name: 'x', net: 10 });
  assert.ok(!String(db.prepare('SELECT number FROM documents WHERE id = ?').get(nextInv.id).number).startsWith('פתיחה'));
  const bs = L.balanceSheet(db, c, '2026-12-31');
  assert.ok(bs.balanced, 'מאזן מתאזן');
  assert.strictEqual(D.openBalances(db, c, 'sale').find(x => x.contact_name === 'לקוח ותיק').open, 236000);
});


test('ניכוי במקור: קבלה, קיזוז במקדמות, תשלום לספק; זיכוי מקושר לחשבונית', () => {
  const db = DB.open(':memory:'); taxparams.seed(db);
  const c = L.createCompany(db, { name: 'חברה', vat_period: 'monthly', advance_rate: 5 });
  // לקוח שמנכה 5%
  const inv = D.createDocument(db, c, { kind: 'sale_invoice', date: '2026-11-05', contact_name: 'לקוח', net: 10000 }).id;
  const r = D.createDocument(db, c, { kind: 'sale_receipt', date: '2026-11-06', contact_name: 'לקוח', total: 11800, wht: 500, invoice_id: inv, payment_method: 'transfer' }).id;
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(inv).status, 'paid');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, c, 'wht_received').id, '2026-12-31'), 50000);
  const a = T.advanceReport(db, c, '2026-11');
  assert.strictEqual(a.amount, 50000); assert.strictEqual(a.whtOffset, 50000); assert.strictEqual(a.toPay, 0);
  T.closeAdvance(db, c, '2026-11');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, c, 'wht_received').id, '2026-12-31'), 0);
  // זיכוי מקושר
  const inv2 = D.createDocument(db, c, { kind: 'sale_invoice', date: '2026-12-02', contact_name: 'לקוח', net: 1000 }).id;
  D.createDocument(db, c, { kind: 'sale_credit', date: '2026-12-03', contact_name: 'לקוח', net: 400, invoice_id: inv2 });
  let i2 = db.prepare('SELECT * FROM documents WHERE id = ?').get(inv2); assert.strictEqual(i2.status, 'open'); assert.strictEqual(i2.paid_amount, 47200);
  assert.throws(() => D.createDocument(db, c, { kind: 'sale_credit', date: '2026-12-03', contact_name: 'לקוח', net: 700, invoice_id: inv2 }), /גבוה מהיתרה/);
  D.createDocument(db, c, { kind: 'sale_credit', date: '2026-12-03', contact_name: 'לקוח', net: 600, invoice_id: inv2 });
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(inv2).status, 'paid');
  // ספק עם אישור 20%: הבנק משלם נטו, הספק נסגר, הניכוי חוב לרשות
  const sup = db.prepare(`INSERT INTO contacts(company_id, kind, name, wht_rate, wht_valid_until) VALUES (?, 'supplier', 'ספק', 20, '2027-03-31')`).run(c).lastInsertRowid;
  const pi = D.createDocument(db, c, { kind: 'purchase_invoice', date: '2026-12-04', contact_id: Number(sup), net: 1000 }).id;
  const ba = B.createBankAccount(db, c, { name: 'בנק', bank: '12', branch: '1', number: '2' });
  db.prepare(`INSERT INTO bank_txns(bank_account_id, date, description, amount, status, hash) VALUES (?, '2026-12-10', 'ספק', ?, 'new', 'h1')`).run(ba, -98000);
  const tid = db.prepare('SELECT id FROM bank_txns ORDER BY id DESC LIMIT 1').get().id;
  B.postTxn(db, c, tid, { document_id: pi });
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(pi).status, 'paid');
  assert.strictEqual(T.supplierWhtTotal(db, c, '2026-12-01', '2026-12-31'), 20000);
  assert.strictEqual(T.whtYear(db, c, 2026).suppliers[0].wht, 20000);
});

test('עוסק פטור: קבלות בלבד, בלי מע"מ, מקדמות כרגיל, תקרת מחזור', () => {
  const db = DB.open(':memory:'); taxparams.seed(db);
  const c = L.createCompany(db, { name: 'פטור', entity_type: 'exempt', advance_rate: 3, vat_period: 'monthly', start_date: '2026-01-01' });
  assert.throws(() => D.createDocument(db, c, { kind: 'sale_invoice', date: '2026-11-05', contact_name: 'x', net: 100 }), /קבלות בלבד/);
  D.createDocument(db, c, { kind: 'sale_receipt', date: '2026-11-05', contact_name: 'x', total: 1000, payment_method: 'cash' });
  const pi = D.createDocument(db, c, { kind: 'purchase_invoice', date: '2026-11-06', contact_name: 'ספק', total: 118 }).id;
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, c, 'vat_in').id, '2026-12-31'), 0);
  assert.strictEqual(T.advanceReport(db, c, '2026-11').amount, 3000);
  const dl = T.deadlines(db, { today: '2026-12-20', monthsBack: 2 }).filter(x => x.company_id === c);
  assert.ok(dl.some(x => x.kind === 'advance') && !dl.some(x => x.kind === 'vat'));
  const NP = require('../src/nonprofit'); assert.strictEqual(NP.exemptTurnover(db, c, 2026).turnover, 100000);
});

test('חיבור מייל בלחיצה (OAuth): קישור, החזרה, שמירה וחידוש טוקן', async () => {
  const db = DB.open(':memory:'); const OA = require('../src/oauth'); const MAIL = require('../src/mail'); OA.init(db);
  process.env.GOOGLE_CLIENT_ID = 'cid'; process.env.GOOGLE_CLIENT_SECRET = 'sec';
  assert.deepStrictEqual(OA.enabled().google, true);
  const url = new URL(OA.startUrl('google', 'https://x.example', { user_id: 1 }));
  assert.strictEqual(url.searchParams.get('redirect_uri'), 'https://x.example/oauth/google/callback');
  assert.ok(url.searchParams.get('scope').includes('https://mail.google.com/'));
  const idt = 'h.' + Buffer.from(JSON.stringify({ email: 'kobi@gmail.com' })).toString('base64url') + '.s';
  const orig = global.fetch; let calls = 0;
  global.fetch = async (u, o) => { calls++; const b = new URLSearchParams(o.body); return { ok: true, status: 200, json: async () => b.get('grant_type') === 'authorization_code' ? { access_token: 'A1', refresh_token: 'R1', id_token: idt, expires_in: 3600 } : { access_token: 'A2', expires_in: 3600 } }; };
  try {
    const r = await OA.callback(db, 'google', { code: 'c', state: url.searchParams.get('state') });
    assert.strictEqual(r.email, 'kobi@gmail.com');
    const conn = db.prepare('SELECT * FROM connections WHERE id = ?').get(r.id);
    const cfg = MAIL.cfgOf(conn); assert.strictEqual(cfg.host, 'imap.gmail.com');
    assert.deepStrictEqual(await MAIL.auth(cfg), { user: 'kobi@gmail.com', accessToken: 'A1' });
    await assert.rejects(OA.callback(db, 'google', { code: 'c', state: 'bad' }), /פג/);
  } finally { global.fetch = orig; delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; }
});
