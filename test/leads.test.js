// בקשות להצעת מחיר ממייל/ווטסאפ → מודול המתכות: סינון, בחירת חברה, חתימה, ניסיון חוזר
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const crypto = require('crypto');

process.env.MODULES = 'metal';
const DB = require('../src/db');
const MOD = require('../src/modules');
const LEADS = require('../src/leads');
const L = require('../src/ledger');

test('בקשות להצעת מחיר עוברות למודול רק כשצריך, חתומות, ועם ניסיון חוזר', async () => {
  const db = DB.open(':memory:'); MOD.ensure(db); LEADS.ensure(db);
  const got = []; let up = false;
  const srv = http.createServer((req, res) => {
    let b = []; req.on('data', d => b.push(d)); req.on('end', () => {
      if (!up) { res.statusCode = 503; return res.end(); }
      const raw = Buffer.concat(b);
      const ok = crypto.verify(null, raw, crypto.createPublicKey(MOD.publicKey(db)), Buffer.from(String(req.headers['x-heshbon-sig']), 'base64url'));
      got.push({ ok, body: JSON.parse(raw) }); res.end('{"ok":true}');
    });
  }).listen(0);
  process.env.MODULE_METAL_URL = `http://127.0.0.1:${srv.address().port}`;
  LEADS._setAsk(async (p) => /פרסומת/.test(p) ? '{"is_request": false}' : '{"is_request": true, "customer": "בוני הצפון", "summary": "20 משקופים"}');
  try {
    const c1 = L.createCompany(db, { name: 'מתכות' }); const c2 = L.createCompany(db, { name: 'אחרת' });
    const msg = (ref, text, extra = {}) => ({ ref, source: 'email', from: 'x', subject: '', text, ...extra });

    // אין חברה עם המודול — לא עושים כלום
    assert.strictEqual(await LEADS.consider(db, msg('a', 'אשמח להצעת מחיר ל-20 משקופים')), null);
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM module_leads').get().n, 0);

    MOD.set(db, c1, ['metal']);
    // לא נראה כמו בקשה — לא נבדק בכלל
    assert.strictEqual(await LEADS.consider(db, msg('b', 'מצורפת חשבונית לחודש נובמבר')), null);
    // נראה כמו בקשה אבל Claude אומר שלא
    assert.strictEqual(await LEADS.consider(db, msg('c', 'פרסומת: הצעת מחיר מיוחדת לביטוח')), null);
    assert.strictEqual(db.prepare("SELECT status FROM module_leads WHERE ref = 'c'").get().status, 'not_request');

    // המודול לא זמין — נשמר וממתין
    const id = await LEADS.consider(db, msg('d', 'שלום, אשמח להצעת מחיר ל-20 משקופים 90x210', { files: [{ name: 'plan.pdf', mime: 'application/pdf', buffer: Buffer.alloc(2000, 1) }] }));
    assert.ok(id); let row = db.prepare('SELECT * FROM module_leads WHERE id = ?').get(id);
    assert.strictEqual(row.status, 'pending'); assert.strictEqual(row.tries, 1); assert.match(row.error, /503/);
    // אותה הודעה שוב — לא כפול
    assert.strictEqual(await LEADS.consider(db, msg('d', 'שלום, אשמח להצעת מחיר')), null);

    // המודול חזר — ניסיון חוזר שולח, חתום, לחברה הנכונה, עם הקובץ
    up = true; await LEADS.flush(db);
    row = db.prepare('SELECT * FROM module_leads WHERE id = ?').get(id);
    assert.strictEqual(row.status, 'sent'); assert.strictEqual(row.payload, null, 'התוכן לא נשמר אחרי השליחה');
    assert.strictEqual(got.length, 1); assert.ok(got[0].ok, 'חתימה תקפה');
    const b = got[0].body; assert.strictEqual(b.aud, 'metal'); assert.strictEqual(b.cid, c1);
    assert.strictEqual(b.lead.customer, 'בוני הצפון'); assert.strictEqual(b.lead.files[0].name, 'plan.pdf');
    assert.ok(b.exp - b.iat <= 300);

    // קוד DMRI מהפורטל — עובר בלי לשאול את Claude
    LEADS._setAsk(async () => { throw new Error('לא אמור להישאל'); });
    assert.ok(await LEADS.consider(db, msg('e', 'בקשה מהפורטל\nDMRI:eyJ2IjoxfQ==')));
    assert.strictEqual(got.length, 2);

    // שתי חברות עם המודול ותיבה כללית — לא מנחשים; תיבה של חברה מסוימת — עובר אליה
    MOD.set(db, c2, ['metal']);
    LEADS._setAsk(async () => '{"is_request": true}');
    assert.strictEqual(await LEADS.consider(db, msg('f', 'כמה עולה סככה 5 על 5?')), null);
    assert.ok(await LEADS.consider(db, msg('g', 'כמה עולה סככה 5 על 5?', { company_id: c2 })));
    assert.strictEqual(got[2].body.cid, c2);

    // ווטסאפ: הודעה שלי לא נבדקת; הודעה מלקוח כן
    assert.strictEqual(await LEADS.fromWhatsApp(db, { key: { id: 'w1', fromMe: true }, message: { conversation: 'הצעת מחיר נשלחה' } }, 'קובי'), null);
    MOD.set(db, c2, []);
    assert.ok(await LEADS.fromWhatsApp(db, { key: { id: 'w2', fromMe: false }, message: { conversation: 'אפשר הצעת מחיר למעקה?' }, messageTimestamp: 1 }, 'דני'));
    assert.strictEqual(got[3].body.lead.source, 'whatsapp');
  } finally { srv.close(); LEADS._setAsk(null); }
});
