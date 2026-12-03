// חשבוניות חסרות והתאמה אוטומטית לבנק
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../src/db');
const L = require('../src/ledger');
const D = require('../src/documents');
const B = require('../src/bank');
const M = require('../src/missing');

function setup() {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'חברת בדיקה בע"מ', vat_id: '123456782' });
  db.prepare("UPDATE companies SET start_date = '2026-01-01' WHERE id = ?").run(cid);
  const ba = B.createBankAccount(db, cid, { name: 'פועלים', bank: '12', branch: '1', number: '1' });
  return { db, cid, ba };
}
const imp = (db, ba, rows) => B.importStatement(db, ba, { rows: rows.map(([date, description, amount]) => ({ date, description, amount, reference: '' })) });

test('תשלום שתואם חשבונית שאושרה נסגר לבד — בייבוא וגם כשהחשבונית מגיעה אחרי', () => {
  const { db, cid, ba } = setup();
  const r = D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-11-01', contact_name: 'פז חברת נפט', total: 300 });
  const x = imp(db, ba, [['2026-11-03', 'פז תחנת דלק', -30000], ['2026-11-04', 'סופר שוק', -12000]]);
  assert.strictEqual(x.matched, 1);
  assert.strictEqual(db.prepare('SELECT status FROM documents WHERE id = ?').get(r.id).status, 'paid');
  // החשבונית של הסופר מגיעה אחרי הבנק
  const IN = require('../src/inbox'); const fs = require('fs'); const os = require('os'); const path = require('path');
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-'));
  const id = IN.addFile(db, FILES, { buffer: Buffer.from('%PDF-1.4 super' + 'x'.repeat(300)), name: 's.pdf' });
  IN.approve(db, id, { company_id: cid, kind: 'purchase_invoice', document: { contact_name: 'סופר שוק בע"מ', date: '2026-11-04', total: 120 } });
  assert.strictEqual(db.prepare(`SELECT COUNT(*) n FROM bank_txns WHERE status = 'new'`).get().n, 0);
});

test('לא סוגר כששני ספקים באותו סכום ואין שם בתיאור', () => {
  const { db, cid, ba } = setup();
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-11-01', contact_name: 'אלפא', total: 100 });
  D.createDocument(db, cid, { kind: 'purchase_invoice', date: '2026-11-02', contact_name: 'בטא', total: 100 });
  assert.strictEqual(imp(db, ba, [['2026-11-03', 'העברה 4455', -10000]]).matched, 0);
});

test('רשימת חסרות: בלי מסים, שכר ועמלות; מה שבתיבה מסומן; "לא צריך" יורד מהרשימה', () => {
  const { db, cid, ba } = setup();
  db.prepare(`INSERT INTO contacts(company_id, kind, name, email) VALUES (?, 'supplier', 'Wolt Enterprises', 'billing@wolt.example')`).run(cid);
  imp(db, ba, [['2026-11-03', 'WOLT תל אביב', -8900], ['2026-11-05', 'מע"מ תשלום', -500000], ['2026-11-06', 'עמלת פעולות', -1200], ['2026-11-07', 'משכורת נובמבר', -900000], ['2026-11-08', 'אמזון', -4500]]);
  let l = M.list(db, cid);
  assert.deepStrictEqual(l.map(x => x.description).sort(), ['WOLT תל אביב', 'אמזון'].sort());
  const w = l.find(x => x.description.startsWith('WOLT'));
  assert.strictEqual(w.supplier, 'Wolt Enterprises'); assert.strictEqual(w.supplier_email, 'billing@wolt.example');
  const d = M.requestText(db, cid, w.id);
  assert.match(d.text, /89\.00/); assert.strictEqual(d.to, 'billing@wolt.example');
  M.ack(db, cid, l.find(x => x.description === 'אמזון').id, 'none');
  l = M.list(db, cid);
  assert.strictEqual(l.length, 1);
  assert.strictEqual(M.count(db, cid), 1);
  assert.throws(() => M.ack(db, cid + 99, w.id, 'none'), /לא נמצאה/);
});
