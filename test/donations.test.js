const test = require('node:test');
const assert = require('node:assert');
const DB = require('../src/db');
const L = require('../src/ledger');
const B = require('../src/bank');
const DN = require('../src/donations');

function setup() {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'עמותת בדיקה', vat_id: '580000008', entity_type: 'nonprofit', address: 'רחוב 1', phone: '03-0000000' });
  db.prepare("UPDATE companies SET start_date = '2026-01-01' WHERE id = ?").run(cid);
  const ba = B.createBankAccount(db, cid, { name: 'בנק', bank: '12', branch: '1', number: '1' });
  return { db, cid, ba };
}

test('תרומה מתנועת בנק: קבלה, הכנסה מתרומות, התנועה נסגרת בלי כפילות', () => {
  const { db, cid, ba } = setup();
  B.importStatement(db, ba, { rows: [{ date: '2026-11-10', description: 'העברה מישראל ישראלי', amount: 50000, reference: '' }] });
  const [t] = DN.candidates(db, cid);
  const r = DN.create(db, cid, { txn_id: t.id, donor_name: 'ישראל ישראלי', donor_id: '123456782', pay_code: '04' });
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.id);
  assert.strictEqual(d.kind, 'sale_receipt'); assert.strictEqual(d.donation, 1); assert.strictEqual(d.total, 50000); assert.strictEqual(d.contact_tax_id, '123456782');
  const tb = L.trialBalance(db, cid, {});
  const don = tb.find(a => a.code === '4400'); assert.strictEqual(don.credit, 50000);
  const bankAcc = db.prepare('SELECT account_id FROM bank_accounts WHERE id = ?').get(ba).account_id;
  assert.strictEqual(L.balanceOf(db, bankAcc), 50000, 'הבנק חויב פעם אחת בלבד');
  assert.strictEqual(DN.candidates(db, cid).length, 0);
  assert.throws(() => B.unpostTxn(db, cid, t.id), /בטל את הקבלה/);
  assert.throws(() => DN.create(db, cid, { txn_id: t.id, donor_name: 'x' }), /כבר טופלה/);
});

test('עילום שם, תושב חוץ, מספר דיווח, קובץ לדיווח וסעיף 46', () => {
  const { db, cid } = setup();
  assert.strictEqual(DN.validDonorId(''), '999999999');
  assert.strictEqual(DN.validDonorId('888888888'), '888888888');
  assert.throws(() => DN.validDonorId('12'), /לא תקין/);
  const a = DN.create(db, cid, { date: '2026-11-12', amount: 180, pay_code: '01' });
  assert.strictEqual(db.prepare('SELECT contact_name FROM documents WHERE id = ?').get(a.id).contact_name, 'תורם/ת בעילום שם');
  assert.match(DN.csv(db, cid, 2026), /עילום שם/);
  DN.setReport(db, cid, a.id, 'R-2026-000123');
  assert.doesNotMatch(DN.csv(db, cid, 2026), /עילום שם/, 'מה שדווח יורד מהקובץ');
  assert.strictEqual(DN.sec46(db, cid, '2026-11-12'), false);
  db.prepare("UPDATE companies SET sec46_until = '2026-12-31' WHERE id = ?").run(cid);
  assert.strictEqual(DN.sec46(db, cid, '2026-11-12'), true);
  assert.strictEqual(DN.list(db, cid, { year: 2026 })[0].pay, 'מזומן');
});
