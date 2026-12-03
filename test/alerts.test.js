const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const DB = require('../src/db');
const L = require('../src/ledger');
const IN = require('../src/inbox');
const A = require('../src/alerts');

test('מכתב מרשות: מסומן דחוף לפי נושא המייל, ולא מוסתר גם כשהוא לא חשבונית', async () => {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'סמארטי בדיקה', vat_id: '123456782' });
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'al-'));
  const id = IN.addFile(db, FILES, { buffer: Buffer.from('%PDF-1.4 lien' + 'x'.repeat(300)), name: 'doc01484.pdf', source: 'email', subject: 'צו עיקול נכסי חייב — מע"מ השרון' });
  assert.match(db.prepare('SELECT urgent FROM inbox_items WHERE id = ?').get(id).urgent, /צו עיקול/);
  // קריאה אוטומטית שמחזירה "other": מסמך רגיל ממייל היה מוסתר — מכתב מרשות לא
  const AI = { enabled: () => true, extractInvoice: async () => ({ doc_type: 'other', notice: 'צו עיקול — מע"מ' }) };
  const id2 = IN.addFile(db, FILES, { buffer: Buffer.from('%PDF-1.4 other' + 'x'.repeat(300)), name: 'scan.pdf', source: 'email', subject: 'מסמך' });
  await IN.extract(db, FILES, AI, id2);
  const it = db.prepare('SELECT status, urgent FROM inbox_items WHERE id = ?').get(id2);
  assert.strictEqual(it.status, 'new'); assert.strictEqual(it.urgent, 'צו עיקול — מע"מ');
  // חשבונית רגילה שמזכירה מע"מ — לא דחופה
  assert.strictEqual(A.noticeOf({ subject: 'חשבונית מס' }, { supplier_name: 'פז', description: 'דלק כולל מע"מ' }), null);
  assert.strictEqual(A.urgentList(db).length, 2);
  assert.strictEqual(IN.list(db)[0].urgent !== null, true, 'הדחופים ראשונים');
});

test('בדיקה חודשית ברשויות: חובה לכל חברה, "יש חוב" דורש פירוט', () => {
  const db = DB.open(':memory:');
  const cid = L.createCompany(db, { name: 'חברה', vat_id: '123456782' });
  L.createCompany(db, { name: 'רמי ומשפחה', entity_type: 'household' });
  let due = A.checksDue(db);
  assert.strictEqual(due.length, 1, 'משק בית לא נבדק');
  assert.strictEqual(due[0].done, false);
  assert.throws(() => A.saveCheck(db, cid, { status: 'debt' }, 'רמי'), /מה החוב/);
  A.saveCheck(db, cid, { status: 'debt', note: 'מע"מ 77,341 — רו"ח מטפל' }, 'רמי');
  assert.strictEqual(A.checksDue(db)[0].done, false);
  A.saveCheck(db, cid, { status: 'ok' }, 'רמי');
  assert.strictEqual(A.checksDue(db)[0].done, true);
});
