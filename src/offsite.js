// גיבוי מחוץ לשרת: פעם ביום עותק של הספרים (דחוס) + קבצים שהועלו, לתיקייה ב-Google Drive של המנהל.
// ההרשאה היא drive.file — התוכנה רואה רק את הקבצים שהיא עצמה יצרה, לא את שאר הדרייב.
// נשמרים 30 העותקים האחרונים של הספרים; קבצים שהועלו נשלחים פעם אחת (רק מה שעוד לא נשלח).
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const OA = require('./oauth');

const KEEP = 30;
const MAX_FILES_RUN = 400;              // קבצים בריצה אחת (השאר בריצה הבאה)
const MAX_BYTES_RUN = 300 * 1024 * 1024;
const API = 'https://www.googleapis.com/drive/v3/files';
const UP = 'https://www.googleapis.com/upload/drive/v3/files';

const get = (db) => { try { return JSON.parse((db.prepare(`SELECT value FROM settings WHERE key = 'offsite'`).get() || {}).value || 'null'); } catch { return null; } };
const save = (db, v) => db.prepare(`INSERT INTO settings(key, value) VALUES ('offsite', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify(v));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS offsite_files (path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, drive_id TEXT, at TEXT DEFAULT (datetime('now')))`);
}

// מה שהמסך רואה (בלי ההרשאה עצמה)
function status(db) {
  const o = get(db); if (!o) return { connected: false };
  const age = o.last_ok ? (Date.now() - Date.parse(o.last_ok)) / 864e5 : null;
  return { connected: true, email: o.email, last_ok: o.last_ok || null, last_err: o.last_err || null, last_err_at: o.last_err_at || null, last_size: o.last_size || null, files_sent: o.files_sent || 0, files_left: o.files_left || 0, stale: age == null || age > 2 };
}

function connect(db, { email, refresh_token }, base) {
  const host = (() => { try { return new URL(base).host; } catch { return ''; } })();
  const cur = get(db) || {};
  // חשבון אחר — מתחילים תיקייה חדשה ושולחים את כל הקבצים מחדש
  if (cur.email && cur.email !== email) { ensure(db); db.exec('DELETE FROM offsite_files'); }
  save(db, { ...(cur.email === email ? cur : {}), email, refresh_token, host });
}

function disconnect(db) { db.prepare(`DELETE FROM settings WHERE key = 'offsite'`).run(); }

async function call(token, url, opt = {}) {
  const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${token}`, ...(opt.headers || {}) } });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    const msg = j.error?.message || `שגיאה ${r.status} מול Google Drive`;
    throw Object.assign(new Error(r.status === 401 || /invalid_grant/.test(msg) ? 'ההרשאה לדרייב פגה — מחברים שוב' : msg), { status: r.status });
  }
  return r.status === 204 ? null : r.json().catch(() => null);
}

async function folder(token, name, parent) {
  const meta = { name, mimeType: 'application/vnd.google-apps.folder', ...(parent ? { parents: [parent] } : {}) };
  return (await call(token, `${API}?fields=id`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) })).id;
}

async function exists(token, id) {
  try { const f = await call(token, `${API}/${id}?fields=id,trashed`); return f && !f.trashed; } catch (e) { if (e.status === 404) return false; throw e; }
}

// העלאה בשני שלבים (resumable) — עובד לכל גודל
async function upload(token, name, parent, buf, mime = 'application/octet-stream') {
  const r = await fetch(`${UP}?uploadType=resumable&fields=id`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime, 'X-Upload-Content-Length': String(buf.length) }, body: JSON.stringify({ name, parents: [parent] }) });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error?.message || `העלאה לדרייב נכשלה (${r.status})`); }
  const loc = r.headers.get('location');
  const u = await fetch(loc, { method: 'PUT', headers: { 'Content-Type': mime, 'Content-Length': String(buf.length) }, body: buf });
  if (!u.ok) throw new Error(`העלאה לדרייב נכשלה (${u.status})`);
  return (await u.json()).id;
}

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, base, out);
    else if (d.isFile()) { const st = fs.statSync(p); out.push({ rel: path.relative(base, p).split(path.sep).join('/'), full: p, size: st.size, mtime: Math.floor(st.mtimeMs) }); }
  }
  return out;
}

let running = null;
async function run(db, filesDir, { filesOnly = false } = {}) {
  if (running) return running;
  running = (async () => {
    const o = get(db); if (!o) return { skipped: true };
    ensure(db);
    try {
      const token = await OA.driveToken(o.refresh_token);
      if (!o.folder_id || !(await exists(token, o.folder_id))) {
        o.folder_id = await folder(token, `קולמוס חשבונות - גיבוי${o.host ? ` (${o.host})` : ''}`);
        o.files_folder_id = null; db.exec('DELETE FROM offsite_files');
      }
      if (!o.files_folder_id || !(await exists(token, o.files_folder_id))) { o.files_folder_id = await folder(token, 'קבצים', o.folder_id); db.exec('DELETE FROM offsite_files'); }
      save(db, o);

      // 1. הספרים: עותק עקבי, דחוס (בהשלמת קבצים בלבד — מדלגים)
      let gz = null;
      if (!filesOnly) {
      const tmp = path.join(os.tmpdir(), `offsite-${Date.now()}.db`);
      await db.backup(tmp);
      gz = zlib.gzipSync(fs.readFileSync(tmp), { level: 9 }); fs.rmSync(tmp, { force: true });
      const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }).format(new Date()).replace(' ', '_').replace(':', '-');
      await upload(token, `heshbon-${stamp}.db.gz`, o.folder_id, gz, 'application/gzip');

      // 2. שומרים 30 אחרונים
      const list = await call(token, `${API}?q=${encodeURIComponent(`'${o.folder_id}' in parents and trashed = false and name contains 'heshbon-'`)}&fields=files(id,name)&pageSize=1000&orderBy=name`);
      const dbs = (list.files || []).filter(f => /^heshbon-.*\.db\.gz$/.test(f.name)).sort((a, b) => a.name.localeCompare(b.name));
      for (const f of dbs.slice(0, Math.max(0, dbs.length - KEEP))) await call(token, `${API}/${f.id}`, { method: 'DELETE' }).catch(() => { });
      }

      // 3. קבצים שהועלו — רק חדשים או ששונו
      const sent = new Map(db.prepare('SELECT path, size, mtime FROM offsite_files').all().map(r => [r.path, r]));
      const todo = walk(filesDir).filter(f => { const s = sent.get(f.rel); return !s || s.size !== f.size || s.mtime !== f.mtime; });
      let n = 0, bytes = 0;
      for (const f of todo) {
        if (n >= MAX_FILES_RUN || bytes + f.size > MAX_BYTES_RUN) break;
        const id = await upload(token, f.rel.replace(/\//g, ' ∕ '), o.files_folder_id, fs.readFileSync(f.full));
        db.prepare('INSERT INTO offsite_files(path, size, mtime, drive_id) VALUES (?,?,?,?) ON CONFLICT(path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime, drive_id = excluded.drive_id, at = datetime(\'now\')').run(f.rel, f.size, f.mtime, id);
        n++; bytes += f.size;
      }
      const cur = get(db) || o;
      save(db, { ...cur, folder_id: o.folder_id, files_folder_id: o.files_folder_id, ...(gz ? { last_ok: new Date().toISOString(), last_size: gz.length } : {}), last_err: null, last_err_at: null, files_sent: db.prepare('SELECT COUNT(*) AS n FROM offsite_files').get().n, files_left: todo.length - n });
      return { ok: true, size: gz ? gz.length : null, files: n, left: todo.length - n };
    } catch (e) {
      const cur = get(db); if (cur) save(db, { ...cur, last_err: e.message, last_err_at: new Date().toISOString() });
      throw e;
    }
  })().finally(() => { running = null; });
  return running;
}

// פעם ביום (אחרי 03:00 שעון ישראל), ואם הריצה האחרונה נכשלה — ניסיון חוזר כל 3 שעות
function schedule(db, filesDir) {
  let lastDay = null, lastTry = 0;
  const tick = () => {
    const o = get(db); if (!o) return;
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }).format(new Date()));
    const okToday = o.last_ok && new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(o.last_ok)) === today();
    const due = !okToday && (hour >= 3 || !o.last_ok) && (lastDay !== today() || (o.last_err && Date.now() - lastTry > 3 * 3600e3));
    const more = okToday && o.files_left > 0 && !o.last_err && Date.now() - lastTry > 30 * 60e3;
    if (!due && !more) return;
    if (due) lastDay = today(); lastTry = Date.now();
    run(db, filesDir, { filesOnly: !due }).catch(e => console.error('גיבוי לדרייב נכשל:', e.message));
  };
  setTimeout(tick, 60e3); setInterval(tick, 30 * 60e3);
}

module.exports = { ensure, status, connect, disconnect, run, schedule };
