// מרכז לקוחות ובקשות
// התקנה אחת היא "המרכז" (של רמי, הספק): מוגדר בה HUB_TOKEN ואין HUB_URL.
// כל התקנה של לקוח: מוגדרים בה HUB_URL (כתובת המרכז) ו-HUB_TOKEN (אותו סוד).
// הלקוח שולח למרכז: בקשות ושינויים, ודופק יומי (שם, כתובת, גרסה). מהמרכז הוא מושך: תשובות לבקשות ומתגים שנדלקו רק לו.
// קוד אחד לכולם — שינוי ללקוח אחד הוא "מתג" שנשמר אצלו, לא תוכנה נפרדת.
const crypto = require('crypto');

const role = () => (process.env.HUB_TOKEN ? (process.env.HUB_URL ? 'client' : 'hub') : 'none');
const STATUS = { new: 'חדש', working: 'בעבודה', done_all: 'בוצע לכולם', done_client: 'בוצע ללקוח', rejected: 'לא יבוצע' };

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS hub_clients (
    id INTEGER PRIMARY KEY, install_id TEXT UNIQUE NOT NULL, name TEXT, url TEXT, contact TEXT, version TEXT,
    companies TEXT, flags TEXT NOT NULL DEFAULT '{}', notes TEXT, last_seen TEXT, created_at TEXT DEFAULT (datetime('now')))`);
  db.exec(`CREATE TABLE IF NOT EXISTS hub_requests (
    id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL, remote_id INTEGER, title TEXT NOT NULL, details TEXT, priority TEXT,
    screen TEXT, user_name TEXT, version TEXT, status TEXT NOT NULL DEFAULT 'new', scope TEXT, answer TEXT,
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT, UNIQUE(client_id, remote_id))`);
  const rcols = db.prepare('PRAGMA table_info(requests)').all().map(c => c.name);
  if (!rcols.includes('hub_ok')) db.exec('ALTER TABLE requests ADD COLUMN hub_ok INTEGER NOT NULL DEFAULT 0');
  if (!rcols.includes('user_name')) db.exec('ALTER TABLE requests ADD COLUMN user_name TEXT');
}

const getS = (db, k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
const setS = (db, k, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
function installId(db) { let id = getS(db, 'install_id'); if (!id) { id = crypto.randomBytes(12).toString('hex'); setS(db, 'install_id', id); } return id; }
function clientName(db) {
  if (process.env.CLIENT_NAME) return process.env.CLIENT_NAME;
  const cs = db.prepare('SELECT name FROM companies WHERE active = 1 ORDER BY id').all().map(c => c.name);
  return cs.length ? cs.join(' · ') : 'התקנה חדשה';
}
function identity(db, url) {
  return { install_id: installId(db), name: clientName(db), url: url || null, version: require('../package.json').version,
    companies: db.prepare('SELECT name FROM companies WHERE active = 1 ORDER BY id').all().map(c => c.name).join(', ') };
}

// ---------- צד המרכז ----------
const tokenOk = (req) => { const t = process.env.HUB_TOKEN; const g = String(req.headers['x-hub-token'] || ''); return !!t && g.length === t.length && crypto.timingSafeEqual(Buffer.from(g), Buffer.from(t)); };
function upsertClient(db, c) {
  if (!c || !/^[a-f0-9]{24}$/.test(String(c.install_id || ''))) throw Object.assign(new Error('install_id חסר'), { status: 400 });
  db.prepare(`INSERT INTO hub_clients(install_id, name, url, version, companies, last_seen) VALUES (?,?,?,?,?, datetime('now'))
    ON CONFLICT(install_id) DO UPDATE SET name = excluded.name, url = COALESCE(excluded.url, hub_clients.url), version = excluded.version,
      companies = excluded.companies, last_seen = datetime('now')`).run(c.install_id, String(c.name || '').slice(0, 200), c.url ? String(c.url).slice(0, 300) : null, String(c.version || ''), String(c.companies || '').slice(0, 500));
  return db.prepare('SELECT * FROM hub_clients WHERE install_id = ?').get(c.install_id);
}
function receiveRequest(db, client, r) {
  const cl = upsertClient(db, client);
  db.prepare(`INSERT INTO hub_requests(client_id, remote_id, title, details, priority, screen, user_name, version) VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(client_id, remote_id) DO NOTHING`).run(cl.id, Number(r.id) || null, String(r.title || '').slice(0, 300), r.details ? String(r.details).slice(0, 5000) : null,
    r.priority || 'normal', r.screen || null, r.user_name || null, client.version || null);
  return { ok: true };
}
function answersFor(db, installIdv) {
  const cl = db.prepare('SELECT * FROM hub_clients WHERE install_id = ?').get(installIdv);
  if (!cl) return { answers: [], flags: {} };
  db.prepare(`UPDATE hub_clients SET last_seen = datetime('now') WHERE id = ?`).run(cl.id);
  return { answers: db.prepare(`SELECT remote_id, status, answer FROM hub_requests WHERE client_id = ? AND remote_id IS NOT NULL AND status != 'new'`).all(cl.id),
    flags: JSON.parse(cl.flags || '{}') };
}
function overview(db) {
  const clients = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM hub_requests r WHERE r.client_id = c.id AND r.status IN ('new','working')) AS open_count,
      (SELECT COUNT(*) FROM hub_requests r WHERE r.client_id = c.id) AS total_count FROM hub_clients c ORDER BY c.name`).all()
    .map(c => ({ ...c, flags: JSON.parse(c.flags || '{}') }));
  const requests = db.prepare(`SELECT r.*, c.name AS client_name FROM hub_requests r JOIN hub_clients c ON c.id = r.client_id
    ORDER BY CASE r.status WHEN 'new' THEN 0 WHEN 'working' THEN 1 ELSE 2 END, CASE r.priority WHEN 'urgent' THEN 0 ELSE 1 END, r.id DESC LIMIT 500`).all();
  return { clients, requests, version: require('../package.json').version };
}
function updateRequest(db, id, b) {
  const cur = db.prepare('SELECT * FROM hub_requests WHERE id = ?').get(id); if (!cur) throw Object.assign(new Error('לא נמצא'), { status: 404 });
  const status = STATUS[b.status] ? b.status : cur.status;
  db.prepare(`UPDATE hub_requests SET status = ?, answer = ?, scope = ?, updated_at = datetime('now') WHERE id = ?`).run(status, b.answer ?? cur.answer, b.scope ?? cur.scope, id);
  // מקומי (בקשה של המרכז עצמו) — מעדכנים גם את הטבלה המקומית
  const me = db.prepare('SELECT * FROM hub_clients WHERE install_id = ?').get(installId(db));
  if (me && cur.client_id === me.id && cur.remote_id) applyAnswers(db, [{ remote_id: cur.remote_id, status, answer: b.answer ?? cur.answer }]);
  return { ok: true };
}
function updateClient(db, id, b) {
  const cur = db.prepare('SELECT * FROM hub_clients WHERE id = ?').get(id); if (!cur) throw Object.assign(new Error('לא נמצא'), { status: 404 });
  let flags = cur.flags; if (b.flags !== undefined) { const f = typeof b.flags === 'string' ? JSON.parse(b.flags || '{}') : b.flags; flags = JSON.stringify(f); }
  db.prepare('UPDATE hub_clients SET contact = ?, notes = ?, flags = ? WHERE id = ?').run(b.contact ?? cur.contact, b.notes ?? cur.notes, flags, id);
  return { ok: true };
}

// ---------- צד הלקוח ----------
const LOCAL_STATUS = { working: 'sent', done_all: 'done', done_client: 'done', rejected: 'rejected' };
function applyAnswers(db, answers) {
  const up = db.prepare('UPDATE requests SET status = ?, answer = ? WHERE id = ?');
  for (const a of answers || []) up.run(LOCAL_STATUS[a.status] || 'sent', a.answer || (a.status === 'working' ? 'בעבודה' : null), a.remote_id);
}
async function call(path, body) {
  const r = await fetch(process.env.HUB_URL.replace(/\/$/, '') + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': process.env.HUB_TOKEN }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('המרכז החזיר ' + r.status);
  return r.json();
}
// שליחת בקשה: ללקוח — למרכז; במרכז עצמו — ישר לטבלת המרכז
async function sendRequest(db, reqRow, url) {
  const who = identity(db, url);
  if (role() === 'hub') { receiveRequest(db, who, reqRow); db.prepare('UPDATE requests SET hub_ok = 1 WHERE id = ?').run(reqRow.id); return true; }
  if (role() !== 'client') return false;
  await call('/hub/request', { client: who, request: reqRow });
  db.prepare('UPDATE requests SET hub_ok = 1 WHERE id = ?').run(reqRow.id);
  return true;
}
// סנכרון: דופק + בקשות שלא הגיעו + משיכת תשובות ומתגים
async function sync(db, url) {
  if (role() === 'hub') { upsertClient(db, identity(db, url)); return { ok: true }; }
  if (role() !== 'client') return { ok: false };
  const who = identity(db, url);
  for (const r of db.prepare('SELECT * FROM requests WHERE hub_ok = 0 ORDER BY id').all()) { try { await call('/hub/request', { client: who, request: r }); db.prepare('UPDATE requests SET hub_ok = 1 WHERE id = ?').run(r.id); } catch { break; } }
  const res = await call('/hub/sync', { client: who });
  applyAnswers(db, res.answers); setS(db, 'client_flags', JSON.stringify(res.flags || {}));
  return { ok: true };
}
const flags = (db) => { try { return JSON.parse(getS(db, 'client_flags') || '{}'); } catch { return {}; } };

module.exports = { role, STATUS, ensure, installId, identity, tokenOk, upsertClient, receiveRequest, answersFor, overview, updateRequest, updateClient, applyAnswers, sendRequest, sync, flags };
