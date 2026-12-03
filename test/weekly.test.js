const test = require('node:test');
const assert = require('node:assert');
const DB = require('../src/db');
const L = require('../src/ledger');
const W = require('../src/weekly');

test('סיכום שבועי: מספרים, טקסט ומועד שליחה', () => {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'עמותת בדיקה', vat_id: '580000000' });
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const IN = require('../src/inbox'); const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'wk-'));
  const id = IN.addFile(db, FILES, { buffer: Buffer.from('%PDF-1.4 w' + 'x'.repeat(300)), name: 'a.pdf' });
  IN.addFile(db, FILES, { buffer: Buffer.from('%PDF-1.4 v' + 'x'.repeat(300)), name: 'b.pdf' });
  IN.counts(db);
  IN.approve(db, id, { company_id: cid, kind: 'purchase_invoice', class_src: 'learned', document: { contact_name: 'ספק', date: '2026-12-01', total: 100, account_id: L.accountByCode(db, cid, '7090').id } });
  const [r] = W.summary(db);
  assert.strictEqual(r.received, 2); assert.strictEqual(r.recorded, 1); assert.strictEqual(r.auto, 1); assert.strictEqual(r.waiting, 1); assert.strictEqual(r.review, 1);
  assert.match(W.text([r]), /מתוכם 1 לבד/);
  assert.match(W.text([r]), /1 מסמכים מחכים/);
  // יום ראשון 09:00 — כן; שוב באותו יום — לא; שני — לא
  assert.strictEqual(W.due(new Date('2026-12-06T09:00:00Z'), null), true);
  assert.strictEqual(W.due(new Date('2026-12-06T09:00:00Z'), '2026-12-06'), false);
  assert.strictEqual(W.due(new Date('2026-12-07T09:00:00Z'), null), false);
  assert.strictEqual(W.due(new Date('2026-12-06T07:00:00Z'), null), false);
});
