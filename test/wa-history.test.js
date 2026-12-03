// ווטסאפ: סריקה אחורה — שמירת היסטוריה, סינון לפי תאריך וצ'אט, הורדה, וסריקה של צ'אט שנבחר אחר כך
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const DB = require('../src/db');
const L = require('../src/ledger');
const WA = require('../src/whatsapp');
const B = require('@whiskeysockets/baileys');

test('היסטוריית ווטסאפ', async () => {
  const db = DB.open(':memory:'); L.createCompany(db, { name: 'עמותה', entity_type: 'nonprofit' });
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
  WA.saveSettings(db, { mode: 'selected', chats: [], pdfFromAll: true, histSince: '2026-01-01' });
  // החלפת ההורדה בבדיקה
  let n = 0; WA._setDownload(async (m) => { assert.ok(Buffer.isBuffer(m.message.documentMessage?.mediaKey || m.message.imageMessage?.mediaKey)); return Buffer.from('file-' + (++n)); });
  WA.resume({ db, FILES, AI: null, dir: path.join(FILES, 'auth') });
  const ts = Date.parse('2026-05-01') / 1000;
  const key = Buffer.from([1, 2, 3]);
  const msgs = [
    { key: { remoteJid: 'a@s.whatsapp.net', id: '1' }, messageTimestamp: ts, pushName: 'ספק', message: { documentMessage: { fileName: 'inv.pdf', mimetype: 'application/pdf', mediaKey: key } } },
    { key: { remoteJid: 'b@s.whatsapp.net', id: '2' }, messageTimestamp: ts, pushName: 'אמא', message: { imageMessage: { mimetype: 'image/jpeg', mediaKey: key } } },
    { key: { remoteJid: 'a@s.whatsapp.net', id: '3' }, messageTimestamp: Date.parse('2025-05-01') / 1000, message: { documentMessage: { fileName: 'old.pdf', mimetype: 'application/pdf', mediaKey: key } } },
  ];
  WA.onHistory({ messages: msgs, chats: [{ id: 'a@s.whatsapp.net', name: 'ספק הדפסות' }] });
  await WA.processHistory();
  while (WA.historyStats(db).running) await new Promise(r => setTimeout(r, 20));
  let s = WA.historyStats(db);
  assert.equal(s.total, 2); assert.equal(s.done, 1); assert.equal(s.pending, 1);
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM inbox_items WHERE source = 'whatsapp'`).get().n, 1);
  assert.equal(db.prepare(`SELECT name FROM wa_chats WHERE jid = 'a@s.whatsapp.net'`).get().name, 'ספק הדפסות');
  // בוחרים את הצ'אט של התמונה — נקלטת מההיסטוריה
  WA.saveSettings(db, { ...WA.settings(db), chats: ['b@s.whatsapp.net'] });
  await WA.processHistory();
  s = WA.historyStats(db);
  assert.equal(s.done, 2); assert.equal(s.pending, 0);
});

test('כמה מספרי ווטסאפ: צ\'אטים והגדרות נפרדים לכל מספר', async () => {
  const db = DB.open(':memory:');
  const FILES = fs.mkdtempSync(path.join(os.tmpdir(), 'wa2-'));
  WA._setDownload(async () => Buffer.from('x' + Math.random()));
  WA.resume({ db, FILES, AI: null, dir: path.join(FILES, 'auth') });
  WA.saveSettings(db, { histSince: '2026-01-01', pdfFromAll: false });
  const n2 = WA.addNumber(db, 'הטלפון של טלי');
  WA.saveSettings(db, { histSince: '2026-01-01', pdfFromAll: false }, n2);
  assert.deepEqual(WA.ids(db), ['main', n2]);
  assert.equal(WA.settings(db, n2).label, 'הטלפון של טלי');
  const ts = Date.parse('2026-05-01') / 1000; const key = Buffer.from([1]);
  const msg = (id) => ({ key: { remoteJid: 'c@s.whatsapp.net', id }, messageTimestamp: ts, message: { imageMessage: { mimetype: 'image/jpeg', mediaKey: key } } });
  WA.onHistory({ messages: [msg('a')] }, 'main');
  WA.onHistory({ messages: [msg('b')] }, n2);
  assert.equal(WA.seen(db, 'main').length, 1); assert.equal(WA.seen(db, n2).length, 1);
  assert.equal(WA.seen(db, n2)[0].jid, `${n2}|c@s.whatsapp.net`);
  // בוחרים את הצ'אט רק במספר השני — רק התמונה שלו נקלטת
  WA.saveSettings(db, { chats: [`${n2}|c@s.whatsapp.net`] }, n2);
  await WA.processHistory();
  assert.equal(WA.historyStats(db, n2).done, 1); assert.equal(WA.historyStats(db, 'main').done, 0); assert.equal(WA.historyStats(db, 'main').pending, 1);
  // ההגדרות של הראשי לא נמחקו כשנשמר מספר נוסף
  assert.equal(WA.settings(db, 'main').histSince, '2026-01-01');
  WA.removeNumber(db, n2); assert.deepEqual(WA.ids(db), ['main']);
});
