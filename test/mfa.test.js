// אימות דו-שלבי, מזהי כניסה מוצפנים (hash) ויומן כניסות — מול השרת האמיתי, במצב ענן
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');

process.env.HESHBON_CLOUD = '1'; process.env.SETUP_KEY = 'setup-key-123';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mfa-'));
process.env.DB_FILE = path.join(dir, 't.db'); process.env.FILES_DIR = path.join(dir, 'files');
const DB = require('../src/db');
const { createApp } = require('../server');
const SEC = require('../src/secure');

function client(base) {
  let cookie = '';
  const call = async (m, url, body) => {
    const r = await fetch(base + url, { method: m, headers: { 'content-type': 'application/json', cookie }, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
    const sc = r.headers.get('set-cookie'); if (sc) { const m2 = sc.match(/sid=([a-f0-9]*)/); if (m2) cookie = m2[1] ? `sid=${m2[1]}` : ''; }
    let j = {}; try { j = await r.json(); } catch { }
    return { status: r.status, j };
  };
  return { get: (u) => call('GET', u), post: (u, b) => call('POST', u, b || {}), cookie: () => cookie };
}

test('אימות דו-שלבי: כניסה מחייבת קוד, חיבור אפליקציה, קוד שגוי, קוד גיבוי, ויומן מוצפן', async () => {
  const db = DB.open(process.env.DB_FILE);
  const app = createApp(db); const srv = app.listen(0); const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const a = client(base);
    assert.strictEqual((await a.post('/api/setup', { name: 'רמי', username: 'rami', password: 'a-long-password-1', key: 'setup-key-123' })).status, 200);
    // אחרי סיסמה: עוד אין גישה — צריך לחבר אפליקציה
    let s = await a.get('/api/session'); assert.strictEqual(s.j.user.mfa, 'setup');
    assert.strictEqual((await a.get('/api/companies')).status, 403);
    // מזהה הכניסה במסד הוא hash, לא הערך שבעוגייה
    const raw = a.cookie().slice(4);
    assert.ok(!db.prepare('SELECT 1 FROM sessions WHERE token = ?').get(raw)); assert.ok(db.prepare('SELECT 1 FROM sessions WHERE token = ?').get(SEC.sha256(raw)));
    const st = await a.post('/api/mfa/setup'); assert.match(st.j.qr, /^data:image\/png;base64,/);
    const secret = st.j.secret.replace(/\s/g, '');
    assert.strictEqual((await a.post('/api/mfa/confirm', { code: '000000' })).status, 400);
    const ok = await a.post('/api/mfa/confirm', { code: SEC.totp(secret) });
    assert.strictEqual(ok.status, 200); assert.strictEqual(ok.j.recovery.length, 8);
    assert.strictEqual((await a.get('/api/companies')).status, 200, 'אחרי חיבור — יש גישה');
    const u = db.prepare('SELECT totp_secret, recovery FROM users WHERE username = ?').get('rami');
    assert.ok(SEC.isEnc(u.totp_secret), 'הסוד שמור מוצפן'); assert.ok(!u.recovery.includes(ok.j.recovery[0]), 'קודי הגיבוי שמורים כ-hash');

    // כניסה חדשה: סיסמה → צריך קוד
    const b = client(base);
    assert.strictEqual((await b.post('/api/login', { username: 'rami', password: 'wrong' })).status, 401);
    const li = await b.post('/api/login', { username: 'rami', password: 'a-long-password-1' }); assert.strictEqual(li.j.user.mfa, 'verify');
    assert.strictEqual((await b.get('/api/companies')).status, 403);
    assert.strictEqual((await b.post('/api/mfa/verify', { code: '123456' })).status, 400);
    assert.strictEqual((await b.post('/api/mfa/verify', { code: SEC.totp(secret) })).status, 200);
    assert.strictEqual((await b.get('/api/companies')).status, 200);

    // קוד גיבוי עובד פעם אחת
    const c = client(base);
    await c.post('/api/login', { username: 'rami', password: 'a-long-password-1' });
    const rv = await c.post('/api/mfa/verify', { code: ok.j.recovery[0] }); assert.strictEqual(rv.status, 200); assert.strictEqual(rv.j.recovery_left, 7);
    const d = client(base);
    await d.post('/api/login', { username: 'rami', password: 'a-long-password-1' });
    assert.strictEqual((await d.post('/api/mfa/verify', { code: ok.j.recovery[0] })).status, 400, 'קוד גיבוי משומש לא עובד שוב');

    // יומן כניסות: נרשם, וה-IP מוצפן
    const log = db.prepare('SELECT * FROM auth_log').all();
    assert.ok(log.some(r => r.event === 'login' && !r.ok) && log.some(r => r.event === 'mfa.recovery' && r.ok));
    assert.ok(log.every(r => SEC.isEnc(r.detail)));
    const view = await b.get('/api/auth-log'); assert.strictEqual(view.status, 200); assert.ok(view.j[0].ip);

    // מנהל מאפס קוד: המשתמש מחבר מחדש
    assert.strictEqual((await b.post(`/api/users/${db.prepare('SELECT id FROM users').get().id}/mfa-reset`)).status, 200);
    const e2 = client(base); const l2 = await e2.post('/api/login', { username: 'rami', password: 'a-long-password-1' }); assert.strictEqual(l2.j.user.mfa, 'setup');
  } finally { srv.close(); }
});
