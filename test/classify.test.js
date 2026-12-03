// סיווג אוטומטי: לומד מאישור, מוכן לאישור בלחיצה, ומסך בדיקה לרואה החשבון
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const DB = require('../src/db');
const L = require('../src/ledger');
const IN = require('../src/inbox');
const CL = require('../src/classify');

function setup() {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'חברת בדיקה בע"מ', vat_id: '123456782' });
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'cls-'));
  return { db, cid, FILES };
}
const add = (db, FILES, cid, ex, tag) => {
  const id = IN.addFile(db, FILES, { buffer: Buffer.from('%PDF-1.4 ' + tag + 'x'.repeat(500)), name: tag + '.pdf', source: 'upload' });
  db.prepare('UPDATE inbox_items SET extracted = ?, company_id = ?, kind = ? WHERE id = ?').run(JSON.stringify(ex), cid, 'purchase_invoice', id);
  return id;
};

test('לומד ספק מאישור, והחשבונית הבאה מוכנה לאישור בלחיצה', () => {
  const { db, cid, FILES } = setup();
  const food = L.accountByCode(db, cid, '7090').id;
  const ex = { supplier_name: 'מאפיית השכונה בע"מ', supplier_tax_id: '512345678', date: '2026-11-03', total: 236, vat: 36 };
  const a = add(db, FILES, cid, ex, 'a');
  // ספק חדש בלי סעיף: לא מוכן
  assert.strictEqual(IN.list(db).find(i => i.id === a).ready, false);
  IN.approve(db, a, { company_id: cid, kind: 'purchase_invoice', class_src: 'user', document: { contact_name: ex.supplier_name, contact_tax_id: ex.supplier_tax_id, date: ex.date, total: 236, vat: 36, account_id: food, vat_deductible_pct: 100 } });
  assert.strictEqual(CL.recall(db, cid, 'מאפיית השכונה', '').account_id, food, 'נלמד גם לפי השם');
  // חשבונית שנייה מאותו ספק — כבר בתיבה לפני הלמידה: מתעדכנת
  const b = add(db, FILES, cid, { ...ex, total: 118, vat: 18, invoice_number: '77' }, 'b');
  IN.counts(db);
  const it = IN.list(db).find(i => i.id === b);
  assert.strictEqual(it.extracted.class_src, 'learned');
  assert.strictEqual(it.extracted.account_id, food);
  assert.strictEqual(it.ready, true);
  const r = IN.approveReady(db);
  assert.deepStrictEqual(r, { done: 1, failed: [] });
  const doc = db.prepare('SELECT * FROM documents WHERE contact_name = ? AND number = ?').get(ex.supplier_name, '77');
  assert.strictEqual(doc.account_id, food); assert.strictEqual(doc.class_src, 'learned');
});

test('מטבע חוץ או סיווג לא בטוח — לא מאושר אוטומטית', () => {
  const { db, cid, FILES } = setup();
  const acc = L.accountByCode(db, cid, '7080').id;
  add(db, FILES, cid, { supplier_name: 'Anthropic', date: '2026-11-03', total: 20, currency: 'USD', account_id: acc, class_src: 'ai' }, 'u');
  add(db, FILES, cid, { supplier_name: 'ספק מוזר', date: '2026-11-03', total: 50, account_id: acc, account_sure: false }, 'w');
  IN.counts(db);
  assert.strictEqual(IN.list(db).filter(i => i.ready).length, 0);
  assert.strictEqual(IN.approveReady(db).done, 0);
});

test('רואה החשבון משנה סעיף: היומן מתוקן, המסמך מסומן כנבדק, והמערכת לומדת', () => {
  const { db, cid, FILES } = setup();
  const food = L.accountByCode(db, cid, '7090').id;
  const office = L.accountByCode(db, cid, '7070').id;
  const a = add(db, FILES, cid, { supplier_name: 'סופר כל', date: '2026-11-05', total: 117, vat: 17 }, 'c');
  const r = IN.approve(db, a, { company_id: cid, kind: 'purchase_invoice', class_src: 'ai', document: { contact_name: 'סופר כל', date: '2026-11-05', total: 117, vat: 17, account_id: food } });
  let list = CL.reviewList(db, cid);
  assert.strictEqual(list.length, 1); assert.strictEqual(CL.pendingCount(db, cid), 1);
  CL.changeAccount(db, cid, r.document_id, office, 'רו"ח');
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.document_id);
  assert.strictEqual(doc.account_id, office); assert.ok(doc.reviewed_at);
  const lines = db.prepare('SELECT account_id, debit FROM journal_lines WHERE entry_id = ?').all(doc.entry_id);
  assert.ok(lines.some(l => l.account_id === office && l.debit === doc.net));
  assert.ok(!lines.some(l => l.account_id === food));
  assert.strictEqual(CL.pendingCount(db, cid), 0);
  assert.strictEqual(CL.recall(db, cid, 'סופר כל').account_id, office);
  // סעיף שאינו הוצאה — נדחה
  assert.throws(() => CL.changeAccount(db, cid, r.document_id, L.accountByRole(db, cid, 'bank').id), /הוצאה/);
});
