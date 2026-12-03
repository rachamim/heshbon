// ייבוא שיחת ווטסאפ מיוצאת (ZIP): אנדרואיד ואייפון, תאריכים, סינון מדבקות/הקלטות, בלי קריאה אוטומטית
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const DB = require('../src/db');
const L = require('../src/ledger');
const WE = require('../src/wa-export');
const IN = require('../src/inbox');

test('ZIP של אנדרואיד', async () => {
  const db = DB.open(':memory:'); L.createCompany(db, { name: 'עמותה', entity_type: 'nonprofit' });
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'we-'));
  const r = await WE.importZip(db, FILES, { buffer: fs.readFileSync(path.join(__dirname, 'fixtures/wa-android.zip')), name: 'WhatsApp Chat with ספק הדפסות.zip', since: '2026-01-01' });
  assert.equal(r.chat, 'ספק הדפסות'); assert.equal(r.found, 3); assert.equal(r.added, 2); assert.equal(r.old, 1);
  const items = db.prepare('SELECT * FROM inbox_items ORDER BY id').all();
  assert.ok(items.every(i => i.no_ai === 1 && i.source === 'whatsapp'));
  assert.ok(items.every(i => i.received_at.startsWith('2026-03-12')));
  assert.equal(IN.counts(db).unread, 2);
  const again = await WE.importZip(db, FILES, { buffer: fs.readFileSync(path.join(__dirname, 'fixtures/wa-android.zip')), name: 'x.zip' });
  assert.equal(again.added, 1); assert.equal(again.dup, 2); // הקובץ הישן נכנס כשאין סינון תאריך; השאר כפולים
  assert.equal(IN.releaseAll(db), 3); assert.equal(IN.counts(db).unread, 0);
});

test('ZIP של אייפון', async () => {
  const db = DB.open(':memory:');
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'we-'));
  const r = await WE.importZip(db, FILES, { buffer: fs.readFileSync(path.join(__dirname, 'fixtures/wa-ios.zip')), name: 'WhatsApp Chat - מאמנת.zip', noAi: false });
  assert.equal(r.chat, 'מאמנת'); assert.equal(r.added, 2);
  const dates = db.prepare('SELECT received_at, no_ai FROM inbox_items ORDER BY id').all();
  assert.deepEqual(dates.map(d => d.received_at.slice(0, 10)), ['2026-03-12', '2026-03-13']);
  assert.equal(dates[0].no_ai, 0);
  await assert.rejects(WE.importZip(db, FILES, { buffer: Buffer.from('not a zip'), name: 'a.zip' }), /ZIP/);
});
