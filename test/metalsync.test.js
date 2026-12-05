// מודול המתכות: הצעה שאושרה שם נפתחת כאן כהצעה מאושרת (פעם אחת), אישור חוזר למודול, תזכורת מעקב יומית, חשבונית ספק נשלחת למודול
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.MODULES = 'metal';
const DB = require('../src/db');
const MOD = require('../src/modules');
const LEADS = require('../src/leads');
const S = require('../src/sales');
const L = require('../src/ledger');
const METAL = require('../src/metalsync');

test('הצעות מאושרות ממודול המתכות, תזכורת מעקב וחשבוניות ספקים', async () => {
  const db = DB.open(':memory:'); MOD.ensure(db); LEADS.ensure(db); S.ensure(db); METAL.ensure(db);
  const c1 = L.createCompany(db, { name: 'מתכות' });
  const calls = []; let reply = { quotes: [], follow: {} };
  METAL._setPost(async (url, body, sig) => {
    const ok = crypto.verify(null, body, crypto.createPublicKey(MOD.publicKey(db)), Buffer.from(sig, 'base64url'));
    calls.push({ url, ok, body: JSON.parse(body) }); return reply;
  });
  const mails = []; const smtp = async (to, subject, text) => { mails.push({ to, subject, text }); return { sent: true }; };

  // בלי מודול פעיל — לא פונים בכלל
  await METAL.sync(db, S, smtp);
  assert.strictEqual(calls.length, 0);

  MOD.set(db, c1, ['metal']);
  reply = { quotes: [{ id: 'q1', num: '2026-001', date: '2026-12-05', customer: 'בוני הצפון', tax_id: '512345678', lines: [{ description: 'משקוף (900×2100)', quantity: 10, unit_price: 324 }, { description: 'הובלה', quantity: 1, unit_price: 450 }] }],
    follow: { to: 'kobi@example.com', company: 'מתכות', items: [{ num: '2026-002', customer: 'פרטי', sent: '2026-11-20' }], url: 'https://metal.example/#follow' } };
  await METAL.sync(db, S, smtp);
  assert.strictEqual(calls.length, 1); assert.ok(calls[0].ok, 'חתום'); assert.strictEqual(calls[0].body.aud, 'metal'); assert.strictEqual(calls[0].body.cid, c1);
  const p = db.prepare("SELECT * FROM proposals WHERE ext_ref = 'metal:q1'").get();
  assert.ok(p); assert.strictEqual(p.status, 'approved'); assert.strictEqual(p.contact_name, 'בוני הצפון'); assert.strictEqual(p.net, 10 * 32400 + 45000);
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }).format(new Date()));
  assert.strictEqual(mails.length, hour >= 8 ? 1 : 0);

  // שוב: אותה הצעה לא נפתחת פעמיים, והמודול מקבל אישור עם המספר; המייל לא נשלח שוב באותו יום
  await METAL.sync(db, S, smtp);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM proposals WHERE ext_ref = 'metal:q1'").get().n, 1);
  assert.deepStrictEqual(calls[1].body.acks, [{ id: 'q1', no: p.number, pid: p.id }]);
  assert.strictEqual(mails.length, hour >= 8 ? 1 : 0);
  await METAL.sync(db, S, smtp);
  assert.deepStrictEqual(calls[2].body.acks, []);
  // אפשר להפיק ממנה חשבונית כרגיל (ההמרה עצמה נבדקת בבדיקות המכירות)
  assert.strictEqual(db.prepare('SELECT document_id FROM proposals WHERE id = ?').get(p.id).document_id, null);

  // המודול לא זמין — נרשמת שגיאה, heshbon ממשיכה לעבוד
  METAL._setPost(async () => { throw new Error('המודול החזיר 503'); });
  await METAL.sync(db, S, smtp);
  assert.match(METAL.status(db)[0].last_error, /503/);

  // חשבונית ספק שאושרה ← תור הבקשות למודול
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-'));
  fs.writeFileSync(path.join(dir, 'inv.pdf'), Buffer.from('%PDF-1.4 test'));
  const doc = db.prepare(`INSERT INTO documents(company_id, kind, number, date, contact_name, net, vat, total, status, paid_amount) VALUES (?, 'purchase_invoice', '55', '2026-12-01', 'פלדות הצפון', 100000, 18000, 118000, 'open', 0)`).run(c1);
  const it = db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, original_name, mime, size, sha1, status, document_id) VALUES (?, 'email', 'inv.pdf', 'inv.pdf', 'application/pdf', 13, 'abc', 'done', ?)`).run(c1, doc.lastInsertRowid);
  const ref = METAL.supplierInvoice(db, dir, Number(it.lastInsertRowid));
  assert.strictEqual(ref, 'supinv:abc');
  const row = db.prepare('SELECT * FROM module_leads WHERE ref = ?').get(ref);
  assert.ok(row);
  if (row.payload) { const pl = JSON.parse(row.payload); assert.strictEqual(pl.type, 'supinv'); assert.strictEqual(pl.supplier, 'פלדות הצפון'); assert.strictEqual(pl.total, 1180); }
  // פעם שנייה — לא נשלח שוב
  assert.strictEqual(METAL.supplierInvoice(db, dir, Number(it.lastInsertRowid)), null);
});
