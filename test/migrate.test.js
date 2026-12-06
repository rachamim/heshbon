const test = require('node:test');
const assert = require('node:assert');
const XLSX = require('xlsx');
const DB = require('../src/db');
const L = require('../src/ledger');
const D = require('../src/documents');
const MG = require('../src/migrate');
const K = require('../src/bkmv');
const _cc = L.createCompany; L.createCompany = (db, d) => _cc(db, { vat_id: '515974020', address: 'הרצל 1, תל אביב', ...d });

function setup() {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'חברת בדיקה', vat_id: '123456782', vat_period: 'bimonthly', advance_rate: 3.1, start_date: '2026-01-01' });
  return { db, cid };
}
const xlsx = (aoa) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'גיליון1'); return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }); };
const go = (db, cid, buf, name, o) => { const sh = MG.read(buf, name)[0]; const type = o.type || MG.guessType(sh.headers, name); const map = MG.autoMap(type, sh.headers);
  return { sh, type, map, pre: MG.preview(db, cid, { type, rows: sh.rows, map, ...o }), run: () => MG.run(db, cid, { type, rows: sh.rows, map, ...o }) }; };
const tbZero = (db, cid) => L.trialBalance(db, cid).reduce((s, r) => s + r.balance, 0);

test('מספרים ותאריכים בפורמטים של התוכנות הישראליות', () => {
  assert.strictEqual(MG.num('1,234.50'), 1234.5);
  assert.strictEqual(MG.num('1,234-'), -1234);
  assert.strictEqual(MG.num('(500)'), -500);
  assert.strictEqual(MG.num('₪ 99'), 99);
  assert.strictEqual(MG.date('31/12/2025'), '2025-12-31');
  assert.strictEqual(MG.date('1.2.26'), '2026-02-01');
  assert.strictEqual(MG.date('20251231'), '2025-12-31');
});

test('רשימת לקוחות מריווחית: זיהוי עמודות, כרטיסים, וחוב פתוח מהיתרה', () => {
  const { db, cid } = setup();
  const buf = xlsx([['רשימת לקוחות'], ['מס\' לקוח', 'שם לקוח', 'עוסק מורשה', 'טלפון', 'דואר אלקטרוני', 'כתובת', 'עיר', 'יתרה'],
    [101, 'ניו קונטרול בע"מ', '517239018', '050-1234567', 'a@b.co.il', 'הבנאים 15', 'אופקים', '11,800.00'],
    [102, 'ריף אלומיניום', '', '', '', '', '', 0], ['', 'סה"כ', '', '', '', '', '', '11,800.00']]);
  const g = go(db, cid, buf, 'לקוחות.xlsx', { date: '2025-12-31' });
  assert.strictEqual(g.type, 'customers');
  assert.strictEqual(g.sh.headers[g.map.tax_id], 'עוסק מורשה');
  assert.strictEqual(g.pre.total, 2, 'שורת הסיכום לא נספרת');
  const r = g.run();
  assert.strictEqual(r.created, 2); assert.strictEqual(r.docs, 1);
  const c = db.prepare("SELECT * FROM contacts WHERE company_id = ? AND name = 'ניו קונטרול בע\"מ'").get(cid);
  assert.strictEqual(c.tax_id, '517239018'); assert.strictEqual(c.address, 'הבנאים 15, אופקים'); assert.strictEqual(c.kind, 'customer');
  const doc = db.prepare('SELECT * FROM documents WHERE company_id = ? AND is_opening = 1').get(cid);
  assert.strictEqual(doc.total, 1180000); assert.strictEqual(doc.status, 'open');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'customers').id), 1180000);
  assert.strictEqual(tbZero(db, cid), 0);
  // ייבוא חוזר לא מכפיל
  const again = go(db, cid, buf, 'לקוחות.xlsx', { date: '2025-12-31' }).run();
  assert.strictEqual(again.created, 0); assert.strictEqual(again.updated, 2); assert.strictEqual(again.docs, 0);
});

test('ספק שכבר קיים כלקוח הופך ל"גם וגם", ופרטים קיימים לא נדרסים', () => {
  const { db, cid } = setup();
  db.prepare("INSERT INTO contacts(company_id, kind, name, phone) VALUES (?, 'customer', 'אלום בע\"מ', '03-1111111')").run(cid);
  go(db, cid, xlsx([['שם ספק', 'טלפון', 'ח.פ'], ['אלום בע"מ', '03-9999999', '512345678']]), 'ספקים.xlsx', {}).run();
  const c = db.prepare("SELECT * FROM contacts WHERE name = 'אלום בע\"מ'").get();
  assert.strictEqual(c.kind, 'both'); assert.strictEqual(c.phone, '03-1111111'); assert.strictEqual(c.tax_id, '512345678');
});

test('פריטים: מק"ט, מחיר, עדכון לפי מק"ט', () => {
  const { db, cid } = setup();
  const g = go(db, cid, xlsx([['מק"ט', 'תיאור פריט', 'מחיר מכירה', 'מחיר קנייה', 'יחידת מידה'], ['A-1', 'משקוף עיוור 90', '450', '210', 'יח'], ['A-2', 'עוגן', '12.5', '', 'יח']]), 'פריטים.xlsx', {});
  assert.strictEqual(g.type, 'items');
  assert.deepStrictEqual(g.run(), { type: 'items', created: 2, updated: 0, docs: 0, accounts: 0, skipped: 0 });
  go(db, cid, xlsx([['מקט', 'שם', 'מחיר'], ['A-1', 'משקוף עיוור 90 ס"מ', '480']]), 'x.xlsx', { type: 'items' }).run();
  const it = MG.listItems(db, cid).find(i => i.sku === 'A-1');
  assert.strictEqual(it.price, 48000); assert.strictEqual(it.cost, 21000); assert.strictEqual(it.name, 'משקוף עיוור 90 ס"מ');
  assert.strictEqual(MG.listItems(db, cid).length, 2);
});

test('מסמכים פתוחים: חשבוניות לגבייה וחשבוניות ספקים לתשלום', () => {
  const { db, cid } = setup();
  const buf = xlsx([['סוג', 'שם', 'מספר חשבונית', 'תאריך', 'תאריך פירעון', 'יתרה לתשלום'],
    ['לקוח', 'ניו קונטרול', '557', '15/11/2025', '15/01/2026', '35,400.00'], ['לקוח', 'ניו קונטרול', '560', '01/12/2025', '', '1,000'],
    ['ספק', 'מתכות הצפון', 'S-9', '20/12/2025', '', '5,900'], ['לקוח', 'זיכוי', '561', '01/12/2025', '', '-200']]);
  const g = go(db, cid, buf, 'פתוחים.xlsx', { date: '2025-12-31' });
  assert.strictEqual(g.type, 'open_docs');
  assert.strictEqual(g.pre.customers, 2); assert.strictEqual(g.pre.suppliers, 1); assert.strictEqual(g.pre.negative, 1);
  const r = g.run();
  assert.strictEqual(r.docs, 3); assert.strictEqual(r.skipped, 1);
  const d = db.prepare("SELECT * FROM documents WHERE number = 'פתיחה-557'").get();
  assert.strictEqual(d.date, '2025-11-15'); assert.strictEqual(d.due_date, '2026-01-15'); assert.strictEqual(d.kind, 'sale_invoice');
  assert.strictEqual(db.prepare("SELECT kind FROM documents WHERE number = 'פתיחה-S-9'").get().kind, 'purchase_invoice');
  assert.strictEqual(tbZero(db, cid), 0);
  assert.strictEqual(go(db, cid, buf, 'פתוחים.xlsx', { date: '2025-12-31' }).run().skipped, 4, 'ייבוא חוזר לא מכפיל');
});

test('מאזן בוחן מחשבשבת: חשבונות, לקוחות וספקים כחובות פתוחים, ואיפוס "יתרות פתיחה"', () => {
  const { db, cid } = setup();
  const buf = xlsx([['מפתח חשבון', 'שם חשבון', 'שם מיון', 'חובה', 'זכות'],
    ['20001', 'בנק לאומי 123', 'בנקים', '50,000', ''], ['30001', 'ניו קונטרול', 'לקוחות', '11,800', ''], ['30002', 'לקוח מקדמה', 'לקוחות', '', '1,000'],
    ['40001', 'מתכות הצפון', 'ספקים', '', '5,900'], ['50001', 'הון מניות', 'הון', '', '100'], ['60001', 'מכירות', 'הכנסות', '', '120,000'],
    ['70001', 'שכר עבודה', 'הוצאות', '65,200', '']]);
  const g = go(db, cid, buf, 'מאזן בוחן.xlsx', { date: '2025-12-31', source: 'hashavshevet' });
  assert.strictEqual(g.type, 'opening');
  assert.strictEqual(g.pre.diff, 0); assert.strictEqual(g.pre.parties, 3);
  const r = g.run();
  assert.strictEqual(r.docs, 2);
  assert.strictEqual(tbZero(db, cid), 0);
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'opening').id), 0, 'מאזן מאוזן — חשבון יתרות פתיחה מתאפס');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'customers').id), 1180000 - 100000);
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'suppliers').id), -590000);
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'retained').id), -(120000 - 65200) * 100, 'רווח מצטבר לעודפים');
  assert.strictEqual(L.balanceOf(db, L.accountByCode(db, cid, '20001').id), 5000000);
  assert.ok(!L.accountByCode(db, cid, '30001'), 'לקוח לא נפתח כחשבון נפרד');
  assert.strictEqual(db.prepare("SELECT kind FROM contacts WHERE name = 'מתכות הצפון'").get().kind, 'supplier');
});

test('מבנה אחיד ביתרות פתיחה: לקוחות וספקים כמסמכים פתוחים, ופריטים למחירון', () => {
  const { db, cid } = setup();
  const pad = (v, w) => String(v ?? '').padEnd(w, ' ').slice(0, w);
  const amt = (n) => (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(14, '0');
  const b110 = (acct, name, tbdesc, cvat) => ['B110', pad('1', 9), '123456782', pad(acct, 15), pad(name, 50), pad('', 15), pad(tbdesc, 30), pad('הרצל', 50), pad('1', 10), pad('חיפה', 30), pad('', 8), pad('', 30), 'IL', pad('', 15), amt(0), amt(0), amt(0), pad('', 4), pad(cvat, 9), pad('', 7), amt(0), pad('', 3), pad('', 16)].join('');
  const b100 = (txn, line, acct, dc, a) => ['B100', pad('1', 9), '123456782', pad(txn, 10), pad(line, 5), pad('1', 8), pad('פתיחה', 15), pad('1', 20), pad('', 3), pad('', 20), pad('', 3), pad('יתרה', 50), '20251201', '20251201', pad(acct, 15), pad('', 15), dc, pad('', 3), amt(a), amt(0), pad('', 12), pad('', 10), pad('', 10), pad('', 7), pad('', 8), pad('', 9), pad('', 25)].join('');
  const m100 = ['M100', pad('1', 9), '123456782', pad('U1', 20), pad('', 20), pad('SKU-7', 20), pad('משקוף עיוור', 50), pad('', 10), pad('משקופים', 30), pad('יח', 20)].join('');
  const txt = [b110('2001', 'בנק הפועלים', 'בנקים', ''), b110('3001', 'ניו קונטרול', 'לקוחות', '517239018'), b110('4001', 'מתכות הצפון', 'ספקים', ''), b110('5001', 'הון', 'הון', ''),
    b100('1', '1', '2001', '1', 1000000), b100('1', '2', '5001', '2', 1000000),
    b100('2', '1', '3001', '1', 590000), b100('2', '2', '4001', '2', 590000), m100].join('\r\n');
  const r = K.importInto(db, cid, txt, { mode: 'opening', cutoff: '2025-12-31', parties: true });
  assert.strictEqual(r.contacts, 2); assert.strictEqual(r.items, 1); assert.strictEqual(r.openDocs, 2);
  assert.ok(!L.accountByCode(db, cid, '3001'));
  assert.strictEqual(db.prepare("SELECT tax_id FROM contacts WHERE name = 'ניו קונטרול'").get().tax_id, '517239018');
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'customers').id), 590000);
  assert.strictEqual(L.balanceOf(db, L.accountByRole(db, cid, 'opening').id), 0);
  assert.strictEqual(tbZero(db, cid), 0);
  assert.strictEqual(MG.listItems(db, cid)[0].sku, 'SKU-7');
});

test('מבנה אחיד בלי parties — ההתנהגות הקודמת נשמרת (חשבון לכל לקוח)', () => {
  const { db, cid } = setup();
  const pad = (v, w) => String(v ?? '').padEnd(w, ' ').slice(0, w);
  const amt = (n) => (n < 0 ? '-' : '+') + String(Math.abs(n)).padStart(14, '0');
  const b100 = (txn, line, acct, dc, a) => ['B100', pad('1', 9), '123456782', pad(txn, 10), pad(line, 5), pad('1', 8), pad('x', 15), pad('1', 20), pad('', 3), pad('', 20), pad('', 3), pad('x', 50), '20251201', '20251201', pad(acct, 15), pad('', 15), dc, pad('', 3), amt(a), amt(0), pad('', 12), pad('', 10), pad('', 10), pad('', 7), pad('', 8), pad('', 9), pad('', 25)].join('');
  const r = K.importInto(db, cid, [b100('1', '1', '3001', '1', 500), b100('1', '2', '5001', '2', 500)].join('\n'), { mode: 'opening', cutoff: '2025-12-31' });
  assert.strictEqual(r.openDocs, 0); assert.strictEqual(r.contacts, 0);
  assert.ok(L.accountByCode(db, cid, '3001'));
});
