// גיבוי ל-Google Drive — מול דרייב מדומה (בלי רשת)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const DB = require('../src/db');
const OS = require('../src/offsite');

process.env.GOOGLE_CLIENT_ID = 'x'; process.env.GOOGLE_CLIENT_SECRET = 'y';

// דרייב מדומה: קבצים בזיכרון
function fakeDrive({ failUpload = false } = {}) {
  const files = new Map(); let n = 0; const sessions = new Map(); const calls = [];
  global.fetch = async (url, opt = {}) => {
    const u = new URL(url); const m = opt.method || 'GET'; calls.push(`${m} ${u.pathname}`);
    const json = (o, status = 200, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] }, json: async () => o });
    if (u.host === 'oauth2.googleapis.com') return json({ access_token: 'AT', expires_in: 3600 });
    if (u.pathname === '/upload/drive/v3/files' && m === 'POST') {
      const meta = JSON.parse(opt.body); const sid = 's' + (++n); sessions.set(sid, meta);
      return json({}, 200, { location: `https://www.googleapis.com/upload/sessions/${sid}` });
    }
    if (u.pathname.startsWith('/upload/sessions/') && m === 'PUT') {
      if (failUpload) return json({}, 500);
      const meta = sessions.get(u.pathname.split('/').pop()); const id = 'f' + (++n);
      files.set(id, { id, ...meta, body: Buffer.from(opt.body) }); return json({ id });
    }
    if (u.pathname === '/drive/v3/files' && m === 'POST') { const meta = JSON.parse(opt.body); const id = 'd' + (++n); files.set(id, { id, ...meta, folder: true }); return json({ id }); }
    if (u.pathname === '/drive/v3/files' && m === 'GET') {
      const parent = /'([^']+)' in parents/.exec(u.searchParams.get('q'))[1];
      return json({ files: [...files.values()].filter(f => (f.parents || [])[0] === parent && f.name.startsWith('heshbon-')).map(f => ({ id: f.id, name: f.name })) });
    }
    const id = u.pathname.split('/').pop();
    if (m === 'DELETE') { files.delete(id); return json(null, 204); }
    if (m === 'GET') return files.has(id) ? json({ id, trashed: false }) : json({ error: { message: 'not found' } }, 404);
    throw new Error('לא צפוי: ' + m + ' ' + url);
  };
  return { files, calls };
}

function setup() {
  const db = DB.open(':memory:'); OS.ensure(db);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'offs-'));
  fs.mkdirSync(path.join(dir, 'inbox'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'inbox', 'a.pdf'), 'PDF-A');
  fs.writeFileSync(path.join(dir, 'b.jpg'), 'JPG-B');
  return { db, dir };
}

test('גיבוי לדרייב: הספרים נשלחים דחוסים וניתנים לפתיחה, וקבצים נשלחים פעם אחת', async () => {
  const { db, dir } = setup(); const D = fakeDrive();
  assert.strictEqual(OS.status(db).connected, false);
  OS.connect(db, { email: 'r@gmail.com', refresh_token: 'RT' }, 'https://heshbon.kolmus-ai.com');
  const r1 = await OS.run(db, dir);
  assert.strictEqual(r1.files, 2);
  const all = [...D.files.values()];
  const root = all.find(f => f.folder && !f.parents);
  assert.match(root.name, /heshbon\.kolmus-ai\.com/);
  const gz = all.find(f => /^heshbon-.*\.db\.gz$/.test(f.name));
  assert.ok(gz, 'עותק הספרים בדרייב');
  const raw = zlib.gunzipSync(gz.body);
  assert.strictEqual(raw.slice(0, 15).toString(), 'SQLite format 3', 'הקובץ הוא מסד נתונים תקין');
  assert.ok(all.some(f => f.name === 'inbox ∕ a.pdf' && f.body.toString() === 'PDF-A'));
  const st = OS.status(db);
  assert.strictEqual(st.stale, false); assert.strictEqual(st.files_sent, 2); assert.ok(!('refresh_token' in st), 'ההרשאה לא חוזרת למסך');

  // ריצה שנייה: רק קובץ חדש/ששונה נשלח
  fs.writeFileSync(path.join(dir, 'c.pdf'), 'NEW');
  const r2 = await OS.run(db, dir);
  assert.strictEqual(r2.files, 1);
  // השלמת קבצים בלבד — בלי עותק ספרים נוסף
  const before = [...D.files.values()].filter(f => /\.db\.gz$/.test(f.name)).length;
  fs.writeFileSync(path.join(dir, 'd.pdf'), 'NEW2');
  await OS.run(db, dir, { filesOnly: true });
  assert.strictEqual([...D.files.values()].filter(f => /\.db\.gz$/.test(f.name)).length, before);
});

test('גיבוי לדרייב: נשמרים 30 עותקים אחרונים בלבד', async () => {
  const { db, dir } = setup(); const D = fakeDrive();
  OS.connect(db, { email: 'r@gmail.com', refresh_token: 'RT' }, 'https://x.test');
  await OS.run(db, dir);
  const folder = [...D.files.values()].find(f => f.folder && !f.parents).id;
  for (let i = 1; i <= 35; i++) D.files.set('old' + i, { id: 'old' + i, name: `heshbon-2025-01-${String(i).padStart(2, '0')}_00-00.db.gz`, parents: [folder], body: Buffer.alloc(0) });
  await OS.run(db, dir);
  const dbs = [...D.files.values()].filter(f => /\.db\.gz$/.test(f.name));
  assert.strictEqual(dbs.length, 30);
  assert.ok(!D.files.has('old1'), 'הישנים נמחקו');
});

test('גיבוי לדרייב: כישלון נרשם ומוצג, ואחרי יומיים מסומן כבעיה', async () => {
  const { db, dir } = setup(); fakeDrive({ failUpload: true });
  OS.connect(db, { email: 'r@gmail.com', refresh_token: 'RT' }, 'https://x.test');
  await assert.rejects(OS.run(db, dir));
  const st = OS.status(db);
  assert.ok(st.last_err); assert.strictEqual(st.stale, true);
  OS.disconnect(db); assert.strictEqual(OS.status(db).connected, false);
});
