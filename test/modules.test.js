// מודולים לחברה: הפעלה לפי חברה, הרשאות, ואסימון כניסה חתום שהמודול יכול לאמת עם המפתח הציבורי
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mod-'));
process.env.DB_FILE = path.join(dir, 't.db'); process.env.FILES_DIR = path.join(dir, 'files');
process.env.MODULE_METAL_URL = 'https://metal.example.test'; process.env.MODULES = 'metal';
const DB = require('../src/db');
const { createApp } = require('../server');

function client(base) {
  let cookie = '';
  const call = async (m, url, body) => {
    const r = await fetch(base + url, { method: m, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc) { const m2 = sc.match(/sid=([a-f0-9]*)/); if (m2) cookie = m2[1] ? `sid=${m2[1]}` : ''; }
    let j = {}; const txt = await r.text(); try { j = JSON.parse(txt); } catch { j = txt; }
    return { status: r.status, j };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b || {}), put: (u, b) => call('PUT', u, b || {}) };
}

function verify(tok, pem) {
  const [body, sig] = tok.split('.');
  const ok = crypto.verify(null, Buffer.from(body), crypto.createPublicKey(pem), Buffer.from(sig, 'base64url'));
  return { ok, payload: JSON.parse(Buffer.from(body, 'base64url').toString()) };
}

test('מודולים: הפעלה לחברה, כפתור פתיחה, אסימון חתום והרשאות', async () => {
  const db = DB.open(process.env.DB_FILE);
  const app = createApp(db); const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = client(base);
    assert.strictEqual((await a.post('/api/setup', { name: 'מנהל', username: 'admin', password: 'a-long-password-1' })).status, 200);
    const c1 = (await a.post('/api/companies', { name: 'מתכות בע"מ' })).j.id;
    const c2 = (await a.post('/api/companies', { name: 'חברה אחרת' })).j.id;
    assert.ok(c1 && c2);

    // ברירת מחדל: אין מודולים, ואי אפשר לפתוח
    let l = await a.get(`/api/c/${c1}/modules`); assert.strictEqual(l.status, 200);
    assert.deepStrictEqual(l.j.map(m => [m.id, m.on]), [['metal', false]]);
    assert.strictEqual((await a.post(`/api/c/${c1}/modules/metal/open`)).status, 400);

    // מנהל מפעיל לחברה אחת בלבד; מודול לא מוכר נזרק
    const s = await a.put(`/api/c/${c1}/modules`, { modules: ['metal', 'nope'] });
    assert.deepStrictEqual(s.j.modules, ['metal']);
    const comps = (await a.get('/api/companies')).j;
    assert.deepStrictEqual(comps.find(c => c.id === c1).modules, ['metal']);
    assert.deepStrictEqual(comps.find(c => c.id === c2).modules, []);
    assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'company.modules'").get(), 'נרשם ביומן');

    // פתיחה: כתובת לשרת המודול עם אסימון חתום שתקף דקה
    const o = await a.post(`/api/c/${c1}/modules/metal/open`); assert.strictEqual(o.status, 200);
    const u = new URL(o.j.url); assert.strictEqual(u.origin + u.pathname, 'https://metal.example.test/sso');
    const pem = (await a.get('/modules/pubkey')).j; assert.match(pem, /BEGIN PUBLIC KEY/);
    const v = verify(u.searchParams.get('t'), pem);
    assert.ok(v.ok, 'החתימה מאומתת עם המפתח הציבורי');
    assert.strictEqual(v.payload.aud, 'metal'); assert.strictEqual(v.payload.cid, c1); assert.strictEqual(v.payload.cname, 'מתכות בע"מ');
    assert.strictEqual(v.payload.username, 'admin'); assert.strictEqual(v.payload.role, 'admin');
    assert.ok(v.payload.exp - v.payload.iat <= 60); assert.ok(v.payload.nonce);
    // אסימון ששונה — החתימה נכשלת
    const [body, sig] = u.searchParams.get('t').split('.');
    const forged = Buffer.from(JSON.stringify({ ...v.payload, role: 'admin', cid: c2 })).toString('base64url');
    assert.ok(!verify(`${forged}.${sig}`, pem).ok); assert.ok(body);
    // המפתח קבוע בין קריאות (נשמר במסד)
    assert.strictEqual((await a.get('/modules/pubkey')).j, pem);

    // משתמש רגיל עם גישה לחברה 2 בלבד: לא רואה ולא פותח את חברה 1, ולא משנה מודולים
    assert.strictEqual((await a.post('/api/users', { name: 'עובד', username: 'worker', password: 'a-long-password-2', company_ids: [c2] })).status, 200);
    db.prepare("UPDATE users SET must_change = 0 WHERE username = 'worker'").run();
    const w = client(base);
    assert.strictEqual((await w.post('/api/login', { username: 'worker', password: 'a-long-password-2' })).status, 200);
    assert.strictEqual((await w.post(`/api/c/${c1}/modules/metal/open`)).status, 403);
    assert.strictEqual((await w.put(`/api/c/${c2}/modules`, { modules: ['metal'] })).status, 403);
    // מנהל מפעיל גם לחברה 2 — העובד פותח, והאסימון אומר "user"
    await a.put(`/api/c/${c2}/modules`, { modules: ['metal'] });
    const wo = await w.post(`/api/c/${c2}/modules/metal/open`); assert.strictEqual(wo.status, 200);
    const wv = verify(new URL(wo.j.url).searchParams.get('t'), pem); assert.ok(wv.ok);
    assert.strictEqual(wv.payload.role, 'user'); assert.strictEqual(wv.payload.cid, c2);

    // כיבוי: הכפתור נעלם והפתיחה נחסמת
    await a.put(`/api/c/${c2}/modules`, { modules: [] });
    assert.strictEqual((await w.post(`/api/c/${c2}/modules/metal/open`)).status, 400);
  } finally { srv.close(); }
});
