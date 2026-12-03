// מטבע חוץ: שער יציג, המרה, רישום חשבונית ספק ביורו
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../src/db');
const L = require('../src/ledger');
const D = require('../src/documents');
const FX = require('../src/fx');

const CSV = `SERIES_CODE,TIME_PERIOD,OBS_VALUE,FREQ\nRER_EUR_ILS,2026-10-29,3.8512,D\nRER_EUR_ILS,2026-10-30,3.8601,D\n`;

test('שער יציג: היום עצמו, או הקודם לסופ"ש; ומטמון', async () => {
  const db = DB.open(':memory:');
  let calls = 0; const f = async () => { calls++; return { ok: true, text: async () => CSV }; };
  assert.equal((await FX.rate(db, 'EUR', '2026-10-30', f)).rate, 3.8601);
  const sat = await FX.rate(db, 'eur', '2026-10-31', f);
  assert.equal(sat.rate, 3.8601); assert.equal(sat.date, '2026-10-30');
  await FX.rate(db, 'EUR', '2026-10-30', f); assert.equal(calls, 2); // 30.10 מהמטמון
  await assert.rejects(FX.rate(db, 'XYZ', '2026-10-30', f), /לא נתמך/);
  const off = async () => { throw new Error('net'); };
  assert.equal((await FX.rate(db, 'EUR', '2026-11-01', off)).rate, 3.8601); // אין רשת — האחרון שבמטמון
});

test('חשבונית ספק ביורו: נרשמת בשקלים בלי מע"מ, והסכום המקורי נשמר', () => {
  const db = DB.open(':memory:');
  const np = L.createCompany(db, { name: 'עמותה', entity_type: 'nonprofit' });
  const r = D.createDocument(db, np, { kind: 'purchase_invoice', date: '2026-10-30', contact_name: 'Hotel Paris', total: 3160, currency: 'EUR', fx_rate: 3.8601 });
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.id);
  assert.equal(doc.total, Math.round(3160 * 3.8601 * 100)); assert.equal(doc.vat, 0);
  assert.equal(doc.currency, 'EUR'); assert.equal(doc.total_fx, 316000); assert.equal(doc.fx_rate, 3.8601);
  const co = L.createCompany(db, { name: 'חברה', vat_id: '515974020' });
  const r2 = D.createDocument(db, co, { kind: 'purchase_invoice', date: '2026-10-30', contact_name: 'AWS', total: 100, currency: 'USD', fx_rate: 3.7 });
  assert.equal(db.prepare('SELECT vat FROM documents WHERE id = ?').get(r2.id).vat, 0);
  assert.throws(() => D.createDocument(db, co, { kind: 'purchase_invoice', date: '2026-10-30', contact_name: 'x', total: 10, currency: 'EUR' }), /שער/);
});

test('חשבונית מלפני תחילת הניהול: נשמרת לתיעוד, בלי רישום בספרים', () => {
  const db = DB.open(':memory:');
  const np = L.createCompany(db, { name: 'עמותה', entity_type: 'nonprofit', start_date: '2026-11-01' });
  const r0 = D.createDocument(db, np, { kind: 'purchase_invoice', date: '2026-03-01', contact_name: 'ספק', total: 100 });
  assert.ok(!r0.pre_start); // בלי יתרות פתיחה — נרשם כרגיל
  L.postEntry(db, np, { date: '2026-10-31', description: 'פתיחה', source: 'opening', lines: [{ account_id: L.accountByRole(db, np, 'bank').id, debit: 100 }, { account_id: L.accountByRole(db, np, 'opening').id, credit: 100 }] });
  const r = D.createDocument(db, np, { kind: 'purchase_invoice', date: '2026-03-01', contact_name: 'ספק', total: 500 });
  assert.ok(r.pre_start);
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.id);
  assert.equal(doc.entry_id, null); assert.equal(doc.status, 'paid'); assert.match(doc.description, /לתיעוד בלבד/);
  const r2 = D.createDocument(db, np, { kind: 'purchase_invoice', date: '2026-11-05', contact_name: 'ספק', total: 500 });
  assert.ok(db.prepare('SELECT entry_id FROM documents WHERE id = ?').get(r2.id).entry_id);
});
