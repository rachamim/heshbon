// שרת התוכנה. הפעלה: npm start  (ברירת מחדל: פורט 3000)
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const DB = require('./src/db');
const L = require('./src/ledger');
const D = require('./src/documents');
const T = require('./src/tax');
const P = require('./src/payroll');
const B = require('./src/bank');
const K = require('./src/bkmv');
const taxparams = require('./src/taxparams');
const X = require('./src/bkmv-export');
const AI = require('./src/ai');
const IN = require('./src/inbox');
const MAIL = require('./src/mail');
const FOLD = require('./src/folders');
const CF = require('./src/cashflow');
const SH = require('./src/sheets');
const MG = require('./src/migrate');
const RP = require('./src/reports');
const WA = require('./src/whatsapp');
const BS = require('./src/banksync');

function createApp(db) {
  const app = express();
  const FILES = process.env.FILES_DIR || path.join(__dirname, 'data', 'files');
  fs.mkdirSync(FILES, { recursive: true });
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

  // מצב ענן: התוכנה פתוחה לאינטרנט — הגנות נוספות
  const CLOUD = !!process.env.HESHBON_CLOUD;
  if (CLOUD) app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin');
    if (CLOUD) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
      if (req.headers['x-forwarded-proto'] === 'http') return res.redirect(301, 'https://' + req.headers.host + req.originalUrl);
    }
    next();
  });
  const jsonSmall = express.json({ limit: '5mb' });
  app.use((req, res, next) => req.path === '/api/admin/archive-bulk' ? next() : jsonSmall(req, res, next));

  // ---------- כניסה בסיסמה ----------
  const getSetting = (k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
  const setSetting = (k, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
  // ---------- אבטחה: הצפנת סודות, אימות דו-שלבי, יומן כניסות (נספח אבטחת המידע של רשות המסים) ----------
  const SEC = require('./src/secure'); SEC.init(path.dirname(path.resolve(process.env.DB_FILE || path.join(__dirname, 'data', 'heshbon.db'))));
  for (const c of ['totp_secret TEXT', 'totp_pending TEXT', 'totp_on INTEGER DEFAULT 0', 'recovery TEXT']) { try { db.exec(`ALTER TABLE users ADD COLUMN ${c}`); } catch { } }
  try { db.exec('ALTER TABLE sessions ADD COLUMN mfa INTEGER DEFAULT 0'); } catch { }
  try { db.exec('ALTER TABLE sessions ADD COLUMN tries INTEGER DEFAULT 0'); } catch { }
  db.exec(`CREATE TABLE IF NOT EXISTS auth_log (id INTEGER PRIMARY KEY, at TEXT DEFAULT (datetime('now')), user_id INTEGER, username TEXT, event TEXT, ok INTEGER, detail TEXT)`);
  // מזהי כניסה נשמרים כ-hash; שורות ישנות (לפני השינוי) מומרות פעם אחת
  for (const r of db.prepare(`SELECT token FROM sessions WHERE length(token) != 64`).all()) db.prepare('UPDATE sessions SET token = ?, mfa = 0 WHERE token = ?').run(SEC.sha256(r.token), r.token);
  // סודות שנשמרו לפני ההצפנה — מוצפנים עכשיו
  for (const c of db.prepare('SELECT id, config FROM connections').all()) { try { const o = JSON.parse(c.config || '{}'); const sealed = JSON.stringify(SEC.sealCfg(o)); if (sealed !== c.config) db.prepare('UPDATE connections SET config = ? WHERE id = ?').run(sealed, c.id); } catch { } }
  for (const r of db.prepare(`SELECT key, value FROM settings WHERE key = 'anthropic_api_key' OR key = 'offsite' OR key LIKE 'ita\_%' ESCAPE '\\'`).all()) if (r.value && !SEC.isEnc(r.value)) db.prepare('UPDATE settings SET value = ? WHERE key = ?').run(SEC.enc(r.value), r.key);
  const MFA = CLOUD && process.env.REQUIRE_2FA !== '0';
  // יומן כניסות: ה-IP והדפדפן מוצפנים; נשמר 13 חודשים
  const authLog = (req, u, event, ok, extra = {}) => { try { db.prepare('INSERT INTO auth_log(user_id, username, event, ok, detail) VALUES (?,?,?,?,?)').run(u?.id || null, u?.username || extra.username || null, event, ok ? 1 : 0, SEC.enc(JSON.stringify({ ip: req.ip, ua: String(req.headers['user-agent'] || '').slice(0, 200), ...extra }))); } catch { } };
  setInterval(() => { try { db.prepare(`DELETE FROM auth_log WHERE at < datetime('now', '-13 months')`).run(); } catch { } }, 24 * 3600e3);
  const cookieToken = (req) => (String(req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]+)/) || [])[1];
  const sessionOf = (req) => { const t = cookieToken(req); return t && db.prepare(`SELECT s.mfa AS s_mfa, s.tries AS s_tries, s.token AS s_token, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.active = 1`).get(SEC.sha256(t)); };
  const userOf = sessionOf;
  const isAuthed = (req) => !!userOf(req);
  const startSession = (res, userId, mfa = false) => {
    const t = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions(token, user_id, mfa) VALUES (?,?,?)').run(SEC.sha256(t), userId, mfa ? 1 : 0);
    setSid(res, t);
  };
  // מצב האימות הדו-שלבי של הכניסה הנוכחית: ok / verify (יש אפליקציה — צריך קוד) / setup (צריך לחבר אפליקציה)
  const mfaState = (u) => !u ? null : (!MFA || u.s_mfa ? 'ok' : (u.totp_on ? 'verify' : 'setup'));
  // נשארים מחוברים עד שלוחצים "יציאה": העוגייה לשנה, ומתחדשת בכל פתיחה של התוכנה
  function setSid(res, t) { res.setHeader('Set-Cookie', `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 365}${CLOUD ? '; Secure' : ''}`); }
  const minLen = CLOUD ? 10 : 6;
  const hasUsers = () => !!db.prepare('SELECT 1 FROM users LIMIT 1').get();
  const pub = (u) => u && ({ id: u.id, name: u.name, username: u.username, role: u.role, must_change: !!u.must_change, email: u.email || null, mfa: mfaState(u), totp_on: !!u.totp_on });

  // קישור צפייה ללקוח (בלי כניסה) — מסמך ממוחשב / הצעת מחיר עם אישור
  // מרכז לקוחות: התקנות לקוחות מדווחות לכאן (מוגן בסוד משותף HUB_TOKEN)
  const HUB = require('./src/hub'); HUB.ensure(db);
  const MOD = require('./src/modules'); MOD.ensure(db);
  const LEADS = require('./src/leads'); LEADS.ensure(db);
  const METAL = require('./src/metalsync');
  // בקשות להצעת מחיר שלא נשלחו (המודול לא היה זמין) — ניסיון חוזר כל 10 דקות
  setInterval(() => LEADS.flush(db).catch(() => { }), 10 * 60_000).unref();
  // מפתח ציבורי לאימות כניסה למודולים (ציבורי בכוונה: הוא רק מאמת חתימה)
  app.get('/modules/pubkey', (req, res) => { res.type('text/plain').send(MOD.publicKey(db)); });
  app.post('/hub/request', express.json({ limit: '100kb' }), (req, res) => { try { if (HUB.role() !== 'hub' || !HUB.tokenOk(req)) return res.status(403).json({ error: 'אין הרשאה' }); res.json(HUB.receiveRequest(db, req.body.client, req.body.request || {})); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
  app.post('/hub/sync', express.json({ limit: '50kb' }), (req, res) => { try { if (HUB.role() !== 'hub' || !HUB.tokenOk(req)) return res.status(403).json({ error: 'אין הרשאה' }); HUB.upsertClient(db, req.body.client); res.json(HUB.answersFor(db, req.body.client.install_id)); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } });
  app.get('/d/:token', (req, res) => { const S2 = require('./src/sales'); const html = /^[a-f0-9]{32}$/.test(req.params.token) ? S2.shareHtml(db, req.params.token) : null; if (!html) return res.status(404).send('המסמך לא נמצא'); res.type('html').send(html); });
  app.post('/d/:token/approve', express.urlencoded({ extended: false }), (req, res) => {
    const p = db.prepare(`SELECT id, company_id, valid_until FROM proposals WHERE share_token = ? AND kind = 'quote' AND status = 'open'`).get(req.params.token);
    const nm = String(req.body.name || '').trim(); const expired = p && p.valid_until && p.valid_until < new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
    if (p && nm.length >= 2 && !expired) { db.prepare(`UPDATE proposals SET status = 'approved', approved_at = datetime('now'), approved_name = ? WHERE id = ?`).run(String(req.body.name || '').slice(0, 80), p.id); DB.audit(db, p.company_id, 'proposal.approved', { id: p.id, name: req.body.name }); }
    res.redirect(`/d/${req.params.token}`);
  });
  // מדיניות פרטיות (נדרשת ע"י Google לחיבור מייל בלחיצה)
  app.get('/privacy', (req, res) => res.type('html').send(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>מדיניות פרטיות · קולמוס חשבונות</title>
<style>body{font-family:Arial,sans-serif;max-width:760px;margin:30px auto;padding:0 18px;line-height:1.7;color:#1c2633}h1{font-size:24px}h2{font-size:18px;margin-top:24px}</style></head><body>
<h1>מדיניות פרטיות — קולמוס חשבונות</h1>
<p>קולמוס חשבונות היא תוכנת הנהלת חשבונות פנימית שמותקנת בנפרד לכל עסק. המידע של כל התקנה נשמר רק בשרת של אותה התקנה ואינו משותף עם אף גורם אחר.</p>
<h2>גישה לתיבת המייל (Google / Microsoft)</h2>
<p>כשמשתמש מחבר את תיבת המייל שלו, התוכנה קוראת מיילים חדשים כדי לקלוט חשבוניות וקבלות שהגיעו כקבצים מצורפים (PDF ותמונות), ושולחת מהתיבה מסמכים שהמשתמש ביקש לשלוח (חשבונית, קבלה, תזכורת תשלום).</p>
<p>התוכנה לא מוחקת מיילים, לא משנה אותם ולא שולחת דבר ללא פעולה של המשתמש או הגדרה שלו. תוכן מיילים אינו נמכר, אינו משמש לפרסום ואינו מועבר לצד שלישי. השימוש במידע שמתקבל מ-Google API עומד במדיניות Google API Services User Data Policy, כולל דרישות ה-Limited Use.</p>
<h2>שמירה ומחיקה</h2>
<p>ההרשאה נשמרת בשרת ההתקנה בלבד. אפשר לבטל אותה בכל רגע: במסך "חיבורים" בתוכנה, או בהגדרות חשבון Google תחת "אפליקציות של צד שלישי".</p>
<h2>יצירת קשר</h2><p>rami.damri@gmail.com</p></body></html>`));
  // חיבור מייל בלחיצה (OAuth): החזרה מ-Google / Microsoft
  const OA = require('./src/oauth'); OA.init(db);
  const OS = require('./src/offsite'); OS.ensure(db);
  const ITA = require('./src/ita'); ITA.ensure(db);
  const KB = require('./src/kb'); KB.ensure(db);
  const reqBase = (req) => process.env.PUBLIC_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`;
  // חשבוניות ישראל: חזרה מההזדהות ברשות המסים
  app.get('/oauth/ita/callback', async (req, res) => {
    try { const r = await ITA.callback(db, req.query); DB.audit(db, r.cid, 'ita.connect', {}); res.redirect(`/#/settings?t=company&ita=ok`); ITA.retryPending(db).catch(() => { }); }
    catch (e) { res.redirect(`/#/settings?t=company&ita=err&msg=${encodeURIComponent(e.message)}`); }
  });
  app.get('/oauth/:provider/callback', async (req, res) => {
    try {
      const r = await OA.callback(db, req.params.provider, req.query);
      if (r.purpose === 'drive') {
        OS.connect(db, r, r.base); DB.audit(db, null, 'backup.drive', { email: r.email });
        OS.run(db, FILES).catch(e => console.error('גיבוי לדרייב נכשל:', e.message));
        return res.redirect(`/#/settings?t=system&drive=ok`);
      }
      DB.audit(db, null, 'mail.oauth', { email: r.email }); res.redirect(`/#/connections?oauth=ok&mail=${encodeURIComponent(r.email)}`);
    } catch (e) { res.redirect(e.purpose === 'drive' ? `/#/settings?t=system&drive=err&msg=${encodeURIComponent(e.message)}` : `/#/connections?oauth=err&msg=${encodeURIComponent(e.message)}`); }
  });
  app.get('/api/session', (req, res) => { const u = userOf(req); if (u) setSid(res, cookieToken(req));
    if (u && CLOUD && !process.env.PUBLIC_URL) { const b = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`; if (getSetting('public_base') !== b) setSetting('public_base', b); } res.json({ authed: !!u, user: pub(u), needsSetup: !hasUsers(), cloud: CLOUD }); });

  // שחזור מסד נתונים מלא (העברה לענן / שחזור גיבוי) — רק עם מפתח סודי שמוגדר בשרת
  app.post('/api/admin/restore', multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } }).single('file'), (req, res) => {
    const tok = process.env.RESTORE_TOKEN;
    if (!tok || req.headers['x-restore-token'] !== tok) return res.status(403).json({ error: 'אין הרשאה' });
    if (!req.file || req.file.buffer.slice(0, 15).toString() !== 'SQLite format 3') return res.status(400).json({ error: 'זה לא קובץ גיבוי של התוכנה' });
    const dbFile = process.env.DB_FILE || path.join(__dirname, 'data', 'heshbon.db');
    fs.writeFileSync(dbFile + '.restore', req.file.buffer);
    res.json({ ok: true, restarting: true });
    setTimeout(() => process.exit(1), 300); // יציאה עם קוד שגיאה כדי שהשרת יעלה מחדש ומחליף את הקובץ לפני הפתיחה
  });
  app.post('/api/setup', (req, res) => {
    if (hasUsers()) return res.status(400).json({ error: 'כבר הוגדר משתמש' });
    // בענן: רק מי שיש לו את קישור ההתקנה (עם המפתח) יכול לקבוע את הסיסמה הראשונה
    if (CLOUD && process.env.SETUP_KEY && req.body.key !== process.env.SETUP_KEY) return res.status(403).json({ error: 'צריך את קישור ההתקנה שקיבלת' });
    const pw = String(req.body.password || '');
    if (pw.length < minLen) return res.status(400).json({ error: `סיסמה של ${minLen} תווים לפחות` });
    const salt = crypto.randomBytes(16).toString('hex');
    const r = db.prepare(`INSERT INTO users(name, username, pw_salt, pw_hash, role, email) VALUES (?,?,?,?,'admin',?)`).run(String(req.body.name || 'מנהל'), String(req.body.username || 'admin').trim().toLowerCase(), salt, hash(pw, salt), String(req.body.email || '').trim() || null);
    startSession(res, Number(r.lastInsertRowid)); res.json({ ok: true });
  });
  const attempts = new Map();
  app.post('/api/login', (req, res) => {
    const ip = req.ip; const a = attempts.get(ip) || { n: 0, t: Date.now() };
    if (a.n >= 8 && Date.now() - a.t < 15 * 60000) return res.status(429).json({ error: 'יותר מדי ניסיונות. נסה שוב בעוד רבע שעה.' });
    const username = String(req.body.username || 'admin').trim().toLowerCase() || 'admin';
    const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
    const ok = u && crypto.timingSafeEqual(Buffer.from(hash(String(req.body.password || ''), u.pw_salt), 'hex'), Buffer.from(u.pw_hash, 'hex'));
    if (!ok) { attempts.set(ip, { n: a.n + 1, t: a.n === 0 ? Date.now() : a.t }); authLog(req, u, 'login', false, { username }); return res.status(401).json({ error: 'שם משתמש או סיסמה שגויים' }); }
    attempts.delete(ip); db.prepare(`UPDATE users SET last_login = datetime('now') WHERE id = ?`).run(u.id);
    authLog(req, u, 'login', true);
    startSession(res, u.id, false); res.json({ ok: true, user: pub({ ...u, s_mfa: 0 }) });
  });
  // ---------- שכחתי סיסמה ----------
  // קישור חד-פעמי לשעה, נשלח למייל של המשתמש. התשובה זהה תמיד — לא מגלים אם משתמש קיים.
  const resetTries = new Map();
  app.post('/api/forgot', async (req, res) => {
    const ip = req.ip; const a = resetTries.get(ip) || { n: 0, t: Date.now() };
    if (a.n >= 5 && Date.now() - a.t < 60 * 60000) return res.status(429).json({ error: 'יותר מדי בקשות. נסה שוב בעוד שעה.' });
    resetTries.set(ip, { n: a.n + 1, t: a.n === 0 ? Date.now() : a.t });
    const q = String(req.body.who || '').trim().toLowerCase();
    const msg = { ok: true, message: 'אם יש משתמש עם הפרטים האלה ומייל רשום אצלו — נשלח אליו קישור לאיפוס. הקישור תקף לשעה.' };
    const u = q && db.prepare('SELECT * FROM users WHERE active = 1 AND (username = ? OR lower(email) = ?)').get(q, q);
    if (!u || !u.email) return res.json(msg);
    const t = crypto.randomBytes(24).toString('hex');
    db.prepare(`INSERT INTO password_resets(token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+1 hour'))`).run(crypto.createHash('sha256').update(t).digest('hex'), u.id);
    const base = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`;
    try { await smtpSend(u.email, 'איפוס סיסמה — קולמוס חשבונות', `שלום ${u.name},\n\nלקביעת סיסמה חדשה (שם המשתמש שלך: ${u.username}):\n${base}/?reset=${t}\n\nהקישור תקף לשעה ולשימוש אחד. אם לא ביקשת — אפשר להתעלם.`); } catch { }
    DB.audit(db, null, 'user.forgot', { username: u.username }); res.json(msg);
  });
  app.post('/api/reset', (req, res) => {
    const t = String(req.body.token || ''); const pw = String(req.body.password || '');
    if (pw.length < minLen) return res.status(400).json({ error: `סיסמה של ${minLen} תווים לפחות` });
    const r = db.prepare(`SELECT * FROM password_resets WHERE token_hash = ? AND used = 0 AND expires_at > datetime('now')`).get(crypto.createHash('sha256').update(t).digest('hex'));
    if (!r) return res.status(400).json({ error: 'הקישור לא תקף או שפג תוקפו. בקש קישור חדש.' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE users SET pw_salt = ?, pw_hash = ?, must_change = 0 WHERE id = ?').run(salt, hash(pw, salt), r.user_id);
    db.prepare('UPDATE password_resets SET used = 1 WHERE user_id = ?').run(r.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(r.user_id);
    DB.audit(db, null, 'user.reset', { user_id: r.user_id }); authLog(req, { id: r.user_id }, 'reset', true); startSession(res, r.user_id, false); res.json({ ok: true });
  });
  // שחזור של הבעלים בענן: עם מפתח ההתקנה (SETUP_KEY) קובעים סיסמה חדשה למנהל — לבעל ההתקנה בלבד
  app.post('/api/recover', (req, res) => {
    const ip = req.ip; const a = attempts.get(ip) || { n: 0, t: Date.now() };
    if (a.n >= 8 && Date.now() - a.t < 15 * 60000) return res.status(429).json({ error: 'יותר מדי ניסיונות. נסה שוב בעוד רבע שעה.' });
    const k = String(req.body.key || ''), sk = process.env.SETUP_KEY || '';
    if (!CLOUD || !sk || k.length !== sk.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(sk))) { attempts.set(ip, { n: a.n + 1, t: a.n === 0 ? Date.now() : a.t }); return res.status(403).json({ error: 'מפתח השחזור שגוי' }); }
    const pw = String(req.body.password || ''); if (pw.length < minLen) return res.status(400).json({ error: `סיסמה של ${minLen} תווים לפחות` });
    const u = db.prepare(`SELECT * FROM users WHERE active = 1 AND role = 'admin' AND username = ?`).get(String(req.body.username || '').trim().toLowerCase());
    if (!u) return res.status(404).json({ error: 'אין מנהל עם שם המשתמש הזה' });
    const salt = crypto.randomBytes(16).toString('hex');
    // שחזור בעלים במפתח ההתקנה: גם מאפס את האימות הדו-שלבי (טלפון שאבד) — יחובר מחדש בכניסה
    db.prepare('UPDATE users SET pw_salt = ?, pw_hash = ?, must_change = 0, totp_on = 0, totp_secret = NULL, totp_pending = NULL, recovery = NULL WHERE id = ?').run(salt, hash(pw, salt), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    DB.audit(db, null, 'user.recover', { username: u.username }); authLog(req, u, 'recover', true); startSession(res, u.id, false); res.json({ ok: true });
  });
  app.get('/api/admins', (req, res) => { const k = String(req.query.key || ''), sk = process.env.SETUP_KEY || ''; if (!CLOUD || !sk || k.length !== sk.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(sk))) return res.status(403).json({ error: 'אין הרשאה' }); res.json(db.prepare(`SELECT username, name FROM users WHERE active = 1 AND role = 'admin'`).all()); });
  app.post('/api/logout', (req, res) => { const t = cookieToken(req); if (t) db.prepare('DELETE FROM sessions WHERE token = ?').run(SEC.sha256(t)); res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0'); res.json({ ok: true }); });
  app.post('/api/password', (req, res) => {
    const u = userOf(req); if (!u) return res.status(401).json({ error: 'נדרשת כניסה' });
    const pw = String(req.body.password || ''); if (pw.length < minLen) return res.status(400).json({ error: `סיסמה של ${minLen} תווים לפחות` });
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE users SET pw_salt = ?, pw_hash = ?, must_change = 0 WHERE id = ?').run(salt, hash(pw, salt), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); startSession(res, u.id, !!u.s_mfa); authLog(req, u, 'password', true); res.json({ ok: true });
  });
  // ---------- אימות דו-שלבי ----------
  const mfaTries = (u) => { db.prepare('UPDATE sessions SET tries = tries + 1 WHERE token = ?').run(u.s_token); if ((u.s_tries || 0) + 1 >= 8) db.prepare('DELETE FROM sessions WHERE token = ?').run(u.s_token); };
  app.post('/api/mfa/setup', async (req, res) => {
    const u = userOf(req); if (!u) return res.status(401).json({ error: 'נדרשת כניסה' });
    if (u.totp_on && mfaState(u) !== 'ok') return res.status(403).json({ error: 'קודם מקלידים את הקוד מהאפליקציה' });
    const secret = SEC.newTotpSecret(); db.prepare('UPDATE users SET totp_pending = ? WHERE id = ?').run(SEC.enc(secret), u.id);
    const url = SEC.otpauth(secret, u.username);
    const qr = await require('qrcode').toDataURL(url, { margin: 1, width: 220 });
    res.json({ qr, secret: secret.replace(/(.{4})/g, '$1 ').trim(), url });
  });
  app.post('/api/mfa/confirm', (req, res) => {
    const u = userOf(req); if (!u) return res.status(401).json({ error: 'נדרשת כניסה' });
    const secret = SEC.dec(u.totp_pending); if (!secret) return res.status(400).json({ error: 'מתחילים מחדש: "חיבור אפליקציה"' });
    if (!SEC.totpOk(secret, req.body.code)) { mfaTries(u); authLog(req, u, 'mfa.setup', false); return res.status(400).json({ error: 'הקוד לא נכון. בודקים שהשעון בטלפון מעודכן ומקלידים את הקוד שמופיע עכשיו.' }); }
    const codes = SEC.recoveryCodes();
    db.prepare('UPDATE users SET totp_secret = ?, totp_pending = NULL, totp_on = 1, recovery = ? WHERE id = ?').run(SEC.enc(secret), JSON.stringify(codes.map(SEC.sha256)), u.id);
    db.prepare('UPDATE sessions SET mfa = 1, tries = 0 WHERE token = ?').run(u.s_token);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, u.s_token);
    DB.audit(db, null, 'user.mfa_on', { username: u.username }); authLog(req, u, 'mfa.setup', true);
    res.json({ ok: true, recovery: codes });
  });
  app.post('/api/mfa/verify', (req, res) => {
    const u = userOf(req); if (!u) return res.status(401).json({ error: 'נדרשת כניסה' });
    if (!u.totp_on) return res.status(400).json({ error: 'אין אפליקציה מחוברת' });
    const code = String(req.body.code || '').trim().toLowerCase();
    let ok = SEC.totpOk(SEC.dec(u.totp_secret), code), usedRecovery = false;
    if (!ok && /^[0-9a-f]{5}-?[0-9a-f]{5}$/.test(code)) {
      const list = JSON.parse(u.recovery || '[]'); const h = SEC.sha256(code.replace('-', '').replace(/^(.{5})/, '$1-'));
      if (list.includes(h)) { ok = usedRecovery = true; db.prepare('UPDATE users SET recovery = ? WHERE id = ?').run(JSON.stringify(list.filter(x => x !== h)), u.id); }
    }
    if (!ok) { mfaTries(u); authLog(req, u, 'mfa.verify', false); return res.status(400).json({ error: 'הקוד לא נכון' }); }
    db.prepare('UPDATE sessions SET mfa = 1, tries = 0 WHERE token = ?').run(u.s_token);
    authLog(req, u, usedRecovery ? 'mfa.recovery' : 'mfa.verify', true);
    res.json({ ok: true, recovery_left: usedRecovery ? JSON.parse(db.prepare('SELECT recovery FROM users WHERE id = ?').get(u.id).recovery || '[]').length : undefined });
  });

  app.use('/api', (req, res, next) => {
    const u = userOf(req); if (!u) return res.status(401).json({ error: 'נדרשת כניסה' });
    req.user = u;
    if (mfaState(u) !== 'ok' && !/^\/(session|me|features|whatsnew|mfa\/)/.test(req.path)) return res.status(403).json({ error: 'צריך לאמת כניסה עם הקוד מהאפליקציה', mfa: mfaState(u) });
    if (u.must_change && !/^\/(password|session|me|features|whatsnew)/.test(req.path)) return res.status(403).json({ error: 'צריך להחליף סיסמה לפני שממשיכים' });
    DB.who.run({ id: u.id, name: u.name }, next);
  });
  const adminOnly = (req) => { if (req.user.role !== 'admin') throw L.httpErr(403, 'רק מנהל יכול לעשות את זה'); };

  // עוטף לטיפול בשגיאות
  const h = (fn) => (req, res) => {
    const fail = (e) => {
      // שגיאות מסד נתונים — בעברית ובלי פרטים טכניים
      if (!e.status && /UNIQUE constraint failed/.test(e.message)) { e.status = 400; e.message = 'כבר קיימת רשומה עם אותם פרטים (למשל אותו קוד או מספר).'; }
      else if (!e.status && /NOT NULL constraint failed|CHECK constraint failed|datatype mismatch/.test(e.message)) { e.status = 400; e.message = 'חסר שדה חובה או שיש ערך לא תקין.'; }
      else if (!e.status && /too large to be represented/.test(e.message)) { e.status = 400; e.message = 'סכום גדול מדי.'; }
      res.status(e.status || 500).json({ error: e.status ? e.message : 'משהו השתבש בשרת. נסו שוב, ואם זה חוזר — כתבו ב"בקשות ושינויים".', preview: e.preview }); if (!e.status) console.error(e); };
    try {
      const r = fn(req, res);
      if (r && typeof r.then === 'function') r.then(v => { if (v !== undefined) res.json(v); }, fail);
      else if (r !== undefined) res.json(r);
    } catch (e) { fail(e); }
  };
  // לאילו חברות המשתמש נכנס: מנהל — לכולן; משתמש עם רשימה — רק לשלו
  const allowed = (req) => { const u = req.user; if (!u || u.role === 'admin' || !u.company_ids) return null; try { const a = JSON.parse(u.company_ids); return Array.isArray(a) && a.length ? a.map(Number) : null; } catch { return null; } };
  const canSee = (req, id) => { const a = allowed(req); return !a || a.includes(Number(id)); };
  const cid = (req) => {
    const id = Number(req.params.cid);
    if (!db.prepare('SELECT 1 FROM companies WHERE id = ?').get(id)) throw L.httpErr(404, 'חברה לא נמצאה');
    if (!canSee(req, id)) throw L.httpErr(403, 'אין לך הרשאה לחברה הזו');
    return id;
  };

  // ---------- משתמשים ----------
  app.post('/api/users/:id/mfa-reset', h((req) => { adminOnly(req); const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id); if (!u) throw L.httpErr(404, 'לא נמצא'); db.prepare('UPDATE users SET totp_on = 0, totp_secret = NULL, totp_pending = NULL, recovery = NULL WHERE id = ?').run(u.id); db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); DB.audit(db, null, 'user.mfa_reset', { username: u.username }); authLog(req, u, 'mfa.reset_by_admin', true, { by: req.user.username }); return { ok: true }; }));
  app.get('/api/auth-log', h((req) => { adminOnly(req); return db.prepare('SELECT id, at, username, event, ok, detail FROM auth_log ORDER BY id DESC LIMIT 200').all().map(r => { let d = {}; try { d = JSON.parse(SEC.dec(r.detail)); } catch { } return { ...r, detail: undefined, ip: d.ip, ua: d.ua }; }); }));
  app.get('/api/users', h((req) => { adminOnly(req); return db.prepare('SELECT id, name, username, email, role, active, last_login, created_at, company_ids, totp_on FROM users ORDER BY id').all().map(u => ({ ...u, company_ids: u.company_ids ? JSON.parse(u.company_ids) : null })); }));
  const cidList = (v) => Array.isArray(v) && v.length ? JSON.stringify(v.map(Number).filter(n => db.prepare('SELECT 1 FROM companies WHERE id = ?').get(n))) : null;
  // כל משתמש יכול לעדכן את המייל שלו (לאיפוס סיסמה)
  app.put('/api/me/email', h((req) => { const em = String(req.body.email || '').trim(); if (em && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) throw L.httpErr(400, 'מייל לא תקין'); db.prepare('UPDATE users SET email = ? WHERE id = ?').run(em || null, req.user.id); return { ok: true }; }));
  app.post('/api/users', h((req) => {
    adminOnly(req); const b = req.body; const pw = String(b.password || '');
    if (!b.name || !b.username) throw L.httpErr(400, 'חסר שם או שם משתמש');
    if (pw.length < minLen) throw L.httpErr(400, `סיסמה של ${minLen} תווים לפחות`);
    const salt = crypto.randomBytes(16).toString('hex');
    try { db.prepare(`INSERT INTO users(name, username, pw_salt, pw_hash, role, must_change, email, company_ids) VALUES (?,?,?,?,?,1,?,?)`).run(b.name, String(b.username).trim().toLowerCase(), salt, hash(pw, salt), b.role === 'admin' ? 'admin' : 'user', String(b.email || '').trim() || null, cidList(b.company_ids)); }
    catch (e) { throw L.httpErr(400, 'שם המשתמש כבר קיים'); }
    DB.audit(db, null, 'user.create', { username: b.username }); return { ok: true };
  }));
  app.put('/api/users/:id', h((req) => {
    adminOnly(req); const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id); if (!u) throw L.httpErr(404, 'לא נמצא');
    const b = req.body;
    if (u.id === req.user.id && (b.active === false || b.role === 'user')) throw L.httpErr(400, 'אי אפשר להוריד הרשאות לעצמך');
    if (b.password) { const salt = crypto.randomBytes(16).toString('hex'); if (String(b.password).length < minLen) throw L.httpErr(400, `סיסמה של ${minLen} תווים לפחות`); db.prepare('UPDATE users SET pw_salt = ?, pw_hash = ?, must_change = 1 WHERE id = ?').run(salt, hash(String(b.password), salt), u.id); db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id); }
    db.prepare('UPDATE users SET name = ?, role = ?, active = ?, email = ?, company_ids = ? WHERE id = ?').run(b.name || u.name, b.role || u.role, b.active === undefined ? u.active : (b.active ? 1 : 0), b.email === undefined ? u.email : (String(b.email).trim() || null), b.company_ids === undefined ? u.company_ids : cidList(b.company_ids), u.id);
    if (b.active === false) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    DB.audit(db, null, 'user.update', { username: u.username }); return { ok: true };
  }));



  // ---------- חברות ולוח בקרה ----------
  app.get('/api/companies', h((req) => db.prepare(`SELECT c.*, CASE WHEN c.entity_type = 'household' THEN (SELECT hints FROM parties WHERE id = c.owner_party_id) ELSE (SELECT hints FROM parties WHERE kind = 'company' AND company_id = c.id LIMIT 1) END AS hints
    FROM companies c ORDER BY c.active DESC, c.name`).all().filter(c => canSee(req, c.id)).map(c => ({ ...c, modules: MOD.enabled(db, c.id) }))));
  // מודולים לחברה (תוכנות נוספות לפי תחום הפעילות)
  app.get('/api/c/:cid/modules', h((req) => MOD.list(db, cid(req))));
  app.put('/api/c/:cid/modules', h((req) => { adminOnly(req); const id = cid(req); const on = MOD.set(db, id, req.body.modules, req.user.username); DB.audit(db, id, 'company.modules', { modules: on }); return { ok: true, modules: on }; }));
  app.post('/api/c/:cid/modules/:mod/open', h((req) => {
    const id = cid(req); const mod = String(req.params.mod);
    if (!MOD.enabled(db, id).includes(mod)) throw L.httpErr(400, 'המודול לא פעיל לחברה הזו');
    const company = db.prepare('SELECT id, name FROM companies WHERE id = ?').get(id);
    const issuer = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    DB.audit(db, id, 'module.open', { module: mod, username: req.user.username });
    return { url: MOD.openUrl(db, { user: req.user, company, module: mod, issuer }) };
  }));
  app.post('/api/companies', h((req) => (adminOnly(req), { id: L.createCompany(db, req.body) })));
  app.put('/api/companies/:cid', h((req) => { adminOnly(req); L.updateCompany(db, cid(req), req.body); return { ok: true }; }));

  app.get('/api/dashboard', h((req) => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
    const yearStart = today.slice(0, 4) + '-01-01';
    const companies = db.prepare('SELECT * FROM companies WHERE active = 1 ORDER BY name').all().filter(c => canSee(req, c.id)).map(c => {
      const pl = L.profitAndLoss(db, c.id, yearStart, today);
      const banks = db.prepare('SELECT * FROM bank_accounts WHERE company_id = ? AND active = 1').all(c.id)
        .map(b => ({ id: b.id, name: b.name, kind: b.kind, balance: L.balanceOf(db, b.account_id) }));
      const pending = db.prepare(`SELECT COUNT(*) AS n FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE ba.company_id = ? AND bt.status = 'new'`).get(c.id).n;
      const vatNow = T.vatReport(db, c.id, today.slice(0, 7));
      const receivable = db.prepare(`SELECT COALESCE(SUM(total - paid_amount),0) AS s FROM documents WHERE company_id = ? AND kind = 'sale_invoice' AND status = 'open'`).get(c.id).s;
      const payable = db.prepare(`SELECT COALESCE(SUM(total - paid_amount),0) AS s FROM documents WHERE company_id = ? AND kind = 'purchase_invoice' AND status = 'open'`).get(c.id).s;
      const employees = db.prepare('SELECT COUNT(*) AS n FROM employees WHERE company_id = ? AND active = 1').get(c.id).n;
      return { id: c.id, name: c.name, vat_id: c.vat_id, income: pl.income, profit: pl.profit, banks, pendingBank: pending,
        vatEstimate: vatNow.payable, vatPeriod: vatNow.period.label, receivable, payable, employees, advance_rate: c.advance_rate, entity_type: c.entity_type, exempt: c.entity_type === 'exempt' ? NP.exemptTurnover(db, c.id, Number(today.slice(0, 4))) : null, car: [Number(today.slice(0, 4)), Number(today.slice(0, 4)) - 1].map(y => RP.carCheck(db, c.id, y)).find(x => x.atRisk) || null };
    });
    const ARRd = require('./src/arrangements'); ARRd.ensure(db);
    const in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
    const arrangements = companies.flatMap(c => ARRd.upcoming(db, c.id, in30).map(p => ({ ...p, company: c.name, label: ARRd.label(p), overdue: p.due_date < today })));
    const ASd = require('./src/assets'); ASd.ensure(db);
    const fixedReminders = companies.flatMap(c => ASd.reminders(db, c.id).map(r => ({ ...r, company: c.name, company_id: c.id })));
    const ita = companies.map(c => ({ company_id: c.id, name: c.name, ...ITA.status(db, c.id) })).filter(x => x.connected && (x.expired || x.days_left <= 14));
    const allocMissing = db.prepare(`SELECT d.id, d.number, d.company_id, d.alloc_error FROM documents d WHERE d.kind IN ('sale_invoice','sale_invoice_receipt') AND d.alloc_status = 'error' AND d.allocation_number IS NULL AND d.status != 'cancelled'`).all().filter(d => canSee(req, d.company_id));
    const backup = req.user.role === 'admin' ? (({ connected, stale, last_err }) => ({ connected, stale, last_err }))(OS.status(db)) : null;
    return { today, companies, arrangements, fixedReminders, backup, ita, allocMissing, bills: require('./src/bills').upcoming(db, 14, allowed(req)), deadlines: T.deadlines(db, { today, monthsBack: 12 }).filter(d => !d.company_id || canSee(req, d.company_id)).filter(d => d.status === 'open' && (d.overdue || (d.days_left != null && d.days_left <= 21) || d.days_left == null)) };
  }));

  // ---------- חשבונות ----------
  app.get('/api/c/:cid/accounts', h((req) => db.prepare('SELECT * FROM accounts WHERE company_id = ? ORDER BY code').all(cid(req))));
  app.post('/api/c/:cid/accounts', h((req) => ({ id: L.createAccount(db, cid(req), req.body) })));
  app.put('/api/c/:cid/accounts/:id', h((req) => {
    const c = cid(req); const a = db.prepare('SELECT * FROM accounts WHERE id = ? AND company_id = ?').get(req.params.id, c);
    if (!a) throw L.httpErr(404, 'חשבון לא נמצא');
    const m = { ...a, ...req.body }; if (!L.TYPE_LABELS[m.type]) throw L.httpErr(400, 'סוג חשבון לא מוכר');
    if (m.role && m.role !== a.role) db.prepare('UPDATE accounts SET role = NULL WHERE company_id = ? AND role = ? AND id != ? AND role NOT IN (\'bank\',\'credit_card\')').run(c, m.role, a.id);
    db.prepare('UPDATE accounts SET code = ?, name = ?, type = ?, role = ?, group_name = ?, taxable = ?, active = ? WHERE id = ?')
      .run(String(m.code), m.name, m.type, m.role || null, m.group_name || null, m.taxable ? 1 : 0, m.active ? 1 : 0, a.id);
    return { ok: true };
  }));

  // ---------- פקודות יומן ----------
  app.get('/api/c/:cid/entries', h((req) => L.listEntries(db, cid(req), req.query)));
  app.get('/api/c/:cid/entries/:id', h((req) => { const e = L.getEntry(db, Number(req.params.id)); if (!e || e.company_id !== cid(req)) throw L.httpErr(404, 'לא נמצא'); return e; }));
  app.post('/api/c/:cid/entries', h((req) => {
    const b = req.body;
    return { id: L.postEntry(db, cid(req), { date: b.date, ref: b.ref, description: b.description, source: 'manual',
      lines: (b.lines || []).map(l => ({ account_id: l.account_id, debit: L.toAg(l.debit), credit: L.toAg(l.credit), memo: l.memo })) }) };
  }));
  app.delete('/api/c/:cid/entries/:id', h((req) => {
    const e = db.prepare('SELECT * FROM journal_entries WHERE id = ? AND company_id = ?').get(req.params.id, cid(req));
    if (!e) throw L.httpErr(404, 'לא נמצא');
    if (!['manual', 'import', 'opening'].includes(e.source)) throw L.httpErr(400, 'פקודה אוטומטית מבטלים מהמקום שיצר אותה (מסמך, בנק, שכר או מע"מ)');
    L.deleteEntry(db, e.id); DB.audit(db, e.company_id, 'entry.delete', { id: e.id }); return { ok: true };
  }));

  // ---------- דוחות ----------
  app.get('/api/c/:cid/reports/trial', h((req) => L.trialBalance(db, cid(req), req.query).filter(r => r.debit || r.credit)));
  app.get('/api/c/:cid/reports/wht', h((req) => T.whtYear(db, cid(req), Number(req.query.year) || new Date().getFullYear())));
  app.get('/api/c/:cid/reports/balance', h((req) => { const d = req.query.date || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); const prev = `${Number(d.slice(0, 4)) - 1}-12-31`;
    return { now: L.balanceSheet(db, cid(req), d), prev: L.balanceSheet(db, cid(req), prev) }; }));
  app.get('/api/c/:cid/reports/pl', h((req) => L.profitAndLoss(db, cid(req), req.query.from, req.query.to)));
  app.get('/api/c/:cid/reports/ledger/:accountId', h((req) => {
    const r = L.ledgerCard(db, Number(req.params.accountId), req.query); if (r.account.company_id !== cid(req)) throw L.httpErr(404, 'לא נמצא'); return r;
  }));
  app.get('/api/c/:cid/reports/open', h((req) => D.openBalances(db, cid(req), req.query.side || 'sale')));

  // ---------- ייצוא לרואה החשבון ----------
  app.get('/api/c/:cid/export/bkmv', (req, res) => {
    try {
      const c = cid(req); const { from, to } = req.query;
      if (!from || !to) throw L.httpErr(400, 'חובה טווח תאריכים');
      const buf = X.exportZip(db, c, { from, to });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="OPENFRMT-${from.slice(0, 4)}.zip"`);
      res.end(buf);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.get('/api/c/:cid/export/journal', (req, res) => {
    try {
      const c = cid(req); const { from = '1900-01-01', to = '2999-12-31' } = req.query;
      const rows = db.prepare(`SELECT je.id, je.date, je.ref, je.description, je.source, a.code, a.name, jl.debit, jl.credit, jl.memo
        FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
        WHERE je.company_id = ? AND je.date BETWEEN ? AND ? ORDER BY je.date, je.id, jl.id`).all(c, from, to);
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const csv = '\ufeff' + [['פקודה', 'תאריך', 'אסמכתא', 'פרטים', 'מקור', 'קוד חשבון', 'חשבון', 'חובה', 'זכות', 'הערה'].map(q).join(','),
        ...rows.map(r => [r.id, r.date, r.ref, r.description, r.source, r.code, r.name, r.debit / 100, r.credit / 100, r.memo].map(q).join(','))].join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="journal-${from}-${to}.csv"`);
      res.end(csv);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // ---------- אנשי קשר ----------
  app.get('/api/c/:cid/contacts', h((req) => db.prepare('SELECT * FROM contacts WHERE company_id = ? ORDER BY name').all(cid(req))));
  const whtRate = (v) => { if (v === '' || v == null) return null; const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 50) throw L.httpErr(400, 'שיעור ניכוי במקור: בין 0 ל־50%'); return n; };
  app.post('/api/c/:cid/contacts', h((req) => {
    const b = req.body; if (!b.name) throw L.httpErr(400, 'חסר שם');
    const ex = b.tax_id ? db.prepare('SELECT id FROM contacts WHERE company_id = ? AND tax_id = ?').get(cid(req), b.tax_id) : null;
    if (ex) throw L.httpErr(400, 'כבר קיים כרטיס עם הח.פ הזה');
    const r = db.prepare('INSERT INTO contacts(company_id, kind, name, tax_id, email, phone, address, default_account_id, payment_terms, contact_person, notes, source, bank_code, bank_branch, bank_account, wht_rate, wht_valid_until) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(cid(req), b.kind || 'customer', b.name, b.tax_id || null, b.email || null, b.phone || null, b.address || null, b.default_account_id || null, b.payment_terms || null, b.contact_person || null, b.notes || null, b.source || null, b.bank_code || null, b.bank_branch || null, b.bank_account || null, whtRate(b.wht_rate), b.wht_valid_until || null);
    return { id: Number(r.lastInsertRowid) };
  }));
  // ---------- תיקיית מסמכים לכל לקוח/ספק (הסכמים, הצעות מחיר, תנאים) ----------
  const CD = require('./src/contactdocs'); CD.ensure(db);
  const contactOf = (req) => { const c = db.prepare('SELECT * FROM contacts WHERE id = ? AND company_id = ?').get(req.params.id, cid(req)); if (!c) throw L.httpErr(404, 'כרטיס לא נמצא'); return c; };
  app.get('/api/c/:cid/contacts/doc-counts', h((req) => CD.counts(db, cid(req))));
  app.get('/api/c/:cid/contacts/:id/docs', h((req) => CD.list(db, cid(req), contactOf(req).id)));
  app.post('/api/c/:cid/contacts/:id/docs', upload.array('files', 20), h((req) => {
    const c = contactOf(req); const out = { added: 0, dup: 0 };
    for (const f of req.files || []) {
      const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
      const r = CD.add(db, FILES, { company_id: cid(req), contact_id: c.id, kind: req.body.kind, title: req.body.title || name.replace(/\.[^.]+$/, ''), date: req.body.date, name, buffer: f.buffer, source: 'upload' });
      if (r.id) out.added++; else if (r.dup) out.dup++;
    }
    return out;
  }));
  app.post('/api/c/:cid/contacts/:id/docs/find-mail', h(async (req) => CD.findInMail(db, contactOf(req))));
  app.post('/api/c/:cid/contacts/:id/docs/import-mail', h(async (req) => CD.importFromMail(db, FILES, cid(req), contactOf(req), req.body.picks)));
  app.get('/api/c/:cid/contact-docs/:did/file', (req, res) => {
    const d = CD.get(db, Number(req.params.did)); if (!d || d.company_id !== Number(req.params.cid)) return res.status(404).end();
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.original_name || d.file_name)}`);
    res.type(d.mime || 'application/octet-stream').sendFile(path.join(FILES, path.basename(d.file_name)));
  });
  app.post('/api/c/:cid/contact-docs/:did/summarize', h(async (req) => {
    if (!AI.enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת. הוסף מפתח בדף "חיבורים".');
    const d = CD.get(db, Number(req.params.did)); if (!d || d.company_id !== cid(req)) throw L.httpErr(404, 'לא נמצא');
    return CD.summarize(db, FILES, AI, d.id);
  }));
  app.put('/api/c/:cid/contact-docs/:did', h((req) => { db.prepare('UPDATE contact_docs SET title = COALESCE(?, title), kind = COALESCE(?, kind), doc_date = COALESCE(?, doc_date) WHERE id = ? AND company_id = ?').run(req.body.title || null, req.body.kind || null, req.body.date || null, req.params.did, cid(req)); return { ok: true }; }));
  app.delete('/api/c/:cid/contact-docs/:did', h((req) => { CD.remove(db, FILES, cid(req), Number(req.params.did)); return { ok: true }; }));
  app.delete('/api/c/:cid/contacts/:id', h((req) => {
    const used = db.prepare('SELECT COUNT(*) n FROM documents WHERE contact_id = ? AND company_id = ?').get(req.params.id, cid(req)).n;
    if (used) throw L.httpErr(400, `יש ${used} מסמכים על הכרטיס הזה — אי אפשר למחוק`);
    db.prepare('DELETE FROM contacts WHERE id = ? AND company_id = ?').run(req.params.id, cid(req)); return { ok: true };
  }));
  app.put('/api/c/:cid/contacts/:id', h((req) => {
    const cur = db.prepare('SELECT * FROM contacts WHERE id = ? AND company_id = ?').get(req.params.id, cid(req)); if (!cur) throw L.httpErr(404, 'הכרטיס לא נמצא');
    const b = { ...cur, ...req.body }; if (!String(b.name || '').trim()) throw L.httpErr(400, 'חובה שם');
    if (b.tax_id && db.prepare('SELECT id FROM contacts WHERE company_id = ? AND tax_id = ? AND id <> ?').get(cid(req), b.tax_id, cur.id)) throw L.httpErr(400, 'כבר יש כרטיס עם המספר הזה');
    if (b.default_account_id && !db.prepare('SELECT id FROM accounts WHERE id = ? AND company_id = ?').get(b.default_account_id, cid(req))) throw L.httpErr(400, 'החשבון לא שייך לחברה');
    db.prepare('UPDATE contacts SET kind=?, name=?, tax_id=?, email=?, phone=?, address=?, default_account_id=?, payment_terms=?, contact_person=?, notes=?, bank_code=?, bank_branch=?, bank_account=?, wht_rate=?, wht_valid_until=? WHERE id=? AND company_id=?')
      .run(b.kind, b.name, b.tax_id || null, b.email || null, b.phone || null, b.address || null, b.default_account_id || null, b.payment_terms || null, b.contact_person || null, b.notes || null, b.bank_code || null, b.bank_branch || null, b.bank_account || null, whtRate(b.wht_rate), b.wht_valid_until || null, req.params.id, cid(req));
    return { ok: true };
  }));

  // ---------- מסמכים ----------
  app.get('/api/c/:cid/documents', h((req) => D.listDocuments(db, cid(req), req.query)));
  app.get('/api/features', h(() => ({ ai: AI.enabled(), version: require('./package.json').version, updates: !!process.env.HESHBON_BASE, hub: HUB.role(), flags: HUB.flags(db), oauth: require('./src/oauth').enabled() })));
  // מה חדש: מה השתנה מאז הפעם האחרונה שהמשתמש ראה
  const CL = require('./src/changelog');
  app.get('/api/whatsnew', h((req) => { const seen = getSetting('seen_version_' + req.user.id); const v = require('./package.json').version; if (!seen) { setSetting('seen_version_' + req.user.id, v); return { items: [] }; } return { items: CL.since(seen), version: v }; }));
  app.post('/api/whatsnew/seen', h((req) => { setSetting('seen_version_' + req.user.id, require('./package.json').version); return { ok: true }; }));
  // מרכז לקוחות ובקשות (רק בהתקנת המרכז, רק מנהל)
  const hubOnly = (req) => { adminOnly(req); if (HUB.role() !== 'hub') throw L.httpErr(404, 'זו לא התקנת המרכז'); };
  app.get('/api/hub', h((req) => { hubOnly(req); HUB.upsertClient(db, HUB.identity(db, baseStored())); return { ...HUB.overview(db), statuses: HUB.STATUS }; }));
  app.put('/api/hub/requests/:id', h((req) => { hubOnly(req); return HUB.updateRequest(db, Number(req.params.id), req.body); }));
  app.put('/api/hub/clients/:id', h((req) => { hubOnly(req); return HUB.updateClient(db, Number(req.params.id), req.body); }));

  AI.setKeyGetter(() => SEC.dec(getSetting('anthropic_api_key')));

  // ---------- תיבת קליטה ----------
  // ייבוא שיחת ווטסאפ שיוצאה מהטלפון (ZIP כולל מדיה)
  app.post('/api/inbox/whatsapp-export', multer({ storage: multer.memoryStorage(), limits: { fileSize: 400 * 1024 * 1024 } }).single('file'), h(async (req) => {
    if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const r = await require('./src/wa-export').importZip(db, FILES, { buffer: req.file.buffer, name: Buffer.from(req.file.originalname, 'latin1').toString('utf8'),
      since: L.validDate(req.body.since || '') ? req.body.since : null, noAi: req.body.auto_read !== '1', companyId: req.body.company_id ? Number(req.body.company_id) : null });
    if (req.body.auto_read === '1' && AI.enabled()) IN.extractPending(db, FILES, AI).catch(() => { });
    return r;
  }));
  // לקרוא עכשיו את מה שנכנס בלי קריאה אוטומטית (הכל, או רשימה)
  // סיווג אוטומטי: אישור כל המוכנים, ומסך הבדיקה של רואה החשבון
app.post('/api/inbox/approve-ready', h((req) => {
  const a = allowed(req);
  let ids = req.body && req.body.ids;
  // משתמש עם הרשאה לחלק מהחברות — מאשרים רק מסמכים של החברות שלו
  if (a) { const ok = require('./src/inbox').list(db, { status: 'new' }).filter(i => i.ready && a.includes(i.company_id)).map(i => i.id); ids = Array.isArray(ids) && ids.length ? ids.filter(x => ok.includes(Number(x))) : ok; if (!ids.length) return { done: 0, failed: [] }; }
  const cand = Array.isArray(ids) && ids.length ? ids.map(Number) : require('./src/inbox').list(db, { status: 'new' }).filter(i => i.ready).map(i => i.id);
  const out = require('./src/inbox').approveReady(db, ids);
  // חשבוניות ספקים שאושרו ← מחירון החומר במודול המתכות (רק לחברה שהמודול פעיל לה; מה שלא אושר מדולג)
  for (const id of cand) METAL.supplierInvoice(db, FILES, id);
  return out;
}));
app.get('/api/c/:cid/review', h((req) => {
  const CL = require('./src/classify'); const c = cid(req);
  return { items: CL.reviewList(db, c, { all: req.query.all === '1' }), pending: CL.pendingCount(db, c) };
}));
app.post('/api/c/:cid/review/:id/account', h((req) => require('./src/classify').changeAccount(db, cid(req), Number(req.params.id), req.body.account_id, req.user.name)));
// מכתבים מרשויות + בדיקה חודשית של מצב החשבון ברשויות
app.get('/api/authority', h((req) => { const A = require('./src/alerts'); const checks = A.checksDue(db, allowed(req)); return { urgent: A.urgentList(db, allowed(req)), checks, period: checks[0] ? checks[0].period : null }; }));
app.post('/api/c/:cid/authority-check', h((req) => require('./src/alerts').saveCheck(db, cid(req), { status: req.body.status, note: req.body.note }, req.user.name)));
// סיכום שבועי: לוח הבקרה + מייל ביום ראשון
app.get('/api/weekly', h((req) => { const W = require('./src/weekly'); const rows = W.summary(db, { companyIds: allowed(req) }); return { rows, text: W.text(rows), on: getSetting('weekly_summary') !== '0', email: req.user.email || null }; }));
app.put('/api/weekly', h((req) => { adminOnly(req); setSetting('weekly_summary', req.body.on ? '1' : '0'); return { ok: true }; }));
app.post('/api/weekly/send', h(async (req) => { const n = await app.sendWeekly({ onlyUser: req.user.id }); if (!n) throw L.httpErr(400, 'לא נשלח: צריך מייל מחובר בדף "חיבורים" ומייל רשום אצלך (הגדרות ← משתמשים)'); return { sent: n }; }));
app.sendWeekly = async ({ onlyUser = null } = {}) => {
  const W = require('./src/weekly');
  const conn = db.prepare(`SELECT * FROM connections WHERE type = 'imap' AND active = 1 ORDER BY id LIMIT 1`).get(); if (!conn) return 0;
  const cfg = MAIL.cfgOf(conn); const t = await MAIL.smtpTransport(cfg);
  const base = process.env.PUBLIC_URL || getSetting('public_base') || '';
  let n = 0;
  for (const u of W.recipients(db)) {
    if (onlyUser && u.id !== onlyUser) continue;
    try { await t.sendMail({ from: cfg.user, to: u.email, subject: 'קולמוס חשבונות — סיכום השבוע', text: W.text(W.summary(db, { companyIds: u.ids }), base) }); n++; } catch (e) { console.error('סיכום שבועי נכשל:', e.message); }
  }
  return n;
};
// קבלות על תרומות (עמותה, סעיף 46)
app.get('/api/c/:cid/donations', h((req) => { const DN = require('./src/donations'); const c = cid(req); const co = db.prepare('SELECT sec46_until FROM companies WHERE id = ?').get(c);
  return { list: DN.list(db, c, { year: req.query.year }), candidates: DN.candidates(db, c), sec46: DN.sec46(db, c), sec46_until: co.sec46_until, pay: DN.PAY }; }));
app.post('/api/c/:cid/donations', h((req) => require('./src/donations').create(db, cid(req), req.body)));
app.post('/api/c/:cid/donations/:id/report', h((req) => require('./src/donations').setReport(db, cid(req), req.params.id, req.body.report)));
app.put('/api/c/:cid/donations/sec46', h((req) => { adminOnly(req); const c = cid(req); const v = req.body.until || null; if (v && !L.validDate(v)) throw L.httpErr(400, 'תאריך לא תקין'); db.prepare('UPDATE companies SET sec46_until = ? WHERE id = ?').run(v, c); DB.audit(db, c, 'donation.sec46', { until: v }); return { ok: true }; }));
app.get('/api/c/:cid/donations/csv', (req, res) => { try { const c = cid(req); res.setHeader('Content-Disposition', `attachment; filename="donations-${req.query.year || 'year'}.csv"`); res.type('text/csv').send(require('./src/donations').csv(db, c, req.query.year)); } catch (e) { res.status(e.status || 500).send(e.message); } });
// חשבוניות חסרות: חיובים בלי חשבונית, ובקשה מהספק
app.get('/api/c/:cid/missing', h((req) => { const M = require('./src/missing'); return { list: M.list(db, cid(req), { includeAck: req.query.all === '1' }) }; }));
app.post('/api/c/:cid/missing/:txn/ack', h((req) => { require('./src/missing').ack(db, cid(req), req.params.txn, req.body.state || null, { note: req.body.note }); return { ok: true }; }));
app.get('/api/c/:cid/missing/:txn/request', h((req) => require('./src/missing').requestText(db, cid(req), req.params.txn)));
app.post('/api/c/:cid/missing/:txn/request', h(async (req) => {
  const c = cid(req); const M = require('./src/missing');
  const to = String(req.body.to || '').trim(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw L.httpErr(400, 'כתובת מייל לא תקינה');
  const d = M.requestText(db, c, req.params.txn);
  const subject = String(req.body.subject || d.subject).slice(0, 200), text = String(req.body.text || d.text).slice(0, 5000);
  const conn = db.prepare(`SELECT * FROM connections WHERE type = 'imap' AND active = 1 ORDER BY id LIMIT 1`).get();
  if (!conn) return { sent: false, mailto: `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` };
  const cfg = MAIL.cfgOf(conn); const t = await MAIL.smtpTransport(cfg);
  await t.sendMail({ from: cfg.user, to, subject, text });
  M.ack(db, c, req.params.txn, 'requested', { to });
  DB.audit(db, c, 'missing.request', { txn: Number(req.params.txn), to });
  return { sent: true };
}));
app.post('/api/c/:cid/review/ok', h((req) => ({ done: require('./src/classify').markReviewed(db, cid(req), (req.body && req.body.ids) || [], req.user.name) })));
app.post('/api/inbox/read-all', h((req) => {
    if (!AI.enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת. מוסיפים מפתח בדף "חיבורים".');
    const n = IN.releaseAll(db, req.body.ids); IN.extractPending(db, FILES, AI).catch(() => { }); return { started: n };
  }));
  app.get('/api/inbox', h((req) => IN.list(db, { status: req.query.status || 'new', company_id: req.query.company_id ? Number(req.query.company_id) : null, entity: req.query.entity || null })));
  app.get('/api/inbox/counts', h(() => IN.counts(db)));
  app.post('/api/inbox/upload', upload.array('files', 200), h((req) => {
    let added = 0, dup = 0, skipped = 0;
    for (const f of req.files || []) {
      if (!IN.ACCEPT.test(f.originalname) && !/^(application\/pdf|image\/)/.test(f.mimetype)) { skipped++; continue; }
      const id = IN.addFile(db, FILES, { buffer: f.buffer, name: Buffer.from(f.originalname, 'latin1').toString('utf8'), mime: f.mimetype, source: 'upload', company_id: req.body.company_id ? Number(req.body.company_id) : null });
      if (id) added++; else dup++;
    }
    IN.extractPending(db, FILES, AI).catch(() => { });
    return { added, dup, skipped };
  }));
  app.get('/api/inbox/:id/file', (req, res) => {
    const it = db.prepare('SELECT file_name, mime FROM inbox_items WHERE id = ?').get(req.params.id);
    if (!it) return res.status(404).send('לא נמצא');
    res.type(it.mime || 'application/octet-stream').sendFile(path.join(FILES, path.basename(it.file_name)));
  });
  app.put('/api/inbox/:id', h((req) => { IN.update(db, Number(req.params.id), req.body); return { ok: true }; }));
  app.post('/api/inbox/:id/approve', h((req) => { const r = IN.approve(db, Number(req.params.id), req.body); METAL.supplierInvoice(db, FILES, Number(req.params.id)); return r; }));
  app.post('/api/inbox/:id/ignore', h((req) => { IN.ignore(db, Number(req.params.id)); return { ok: true }; }));
  app.post('/api/inbox/:id/restore', h((req) => { IN.restore(db, Number(req.params.id)); return { ok: true }; }));
  app.post('/api/inbox/:id/extract', h(async (req) => {
    if (!AI.enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת. הוסף מפתח בדף "חיבורים".');
    db.prepare('UPDATE inbox_items SET extract_error = NULL WHERE id = ?').run(req.params.id);
    return (await IN.extract(db, FILES, AI, Number(req.params.id))) || { error: (db.prepare('SELECT extract_error FROM inbox_items WHERE id = ?').get(req.params.id) || {}).extract_error };
  }));

  // ---------- צ'קים ותזרים ----------
  app.get('/api/c/:cid/cheques', h((req) => { const c = cid(req); CF.autoClear(db, c); return CF.listCheques(db, c, { status: req.query.status || 'pending' }); }));
  app.post('/api/c/:cid/cheques', h((req) => ({ id: CF.saveCheque(db, cid(req), req.body) })));
  app.put('/api/c/:cid/cheques/:id', h((req) => { CF.saveCheque(db, cid(req), req.body, Number(req.params.id)); return { ok: true }; }));
  app.post('/api/c/:cid/cheques/:id/status', h((req) => { CF.setChequeStatus(db, cid(req), Number(req.params.id), req.body.status); return { ok: true }; }));
  app.post('/api/c/:cid/cheques/import', upload.single('file'), h((req) => {
    if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    return CF.importCheques(db, cid(req), req.file.buffer, { direction: req.body.direction || 'in', bank_account_id: req.body.bank_account_id ? Number(req.body.bank_account_id) : null });
  }));
  app.get('/api/c/:cid/recurring', h((req) => CF.listRecurring(db, cid(req))));
  app.post('/api/c/:cid/recurring', h((req) => { CF.saveRecurring(db, cid(req), req.body); return { ok: true }; }));
  app.put('/api/c/:cid/recurring/:id', h((req) => { CF.saveRecurring(db, cid(req), req.body, Number(req.params.id)); return { ok: true }; }));
  app.delete('/api/c/:cid/recurring/:id', h((req) => { CF.deleteRecurring(db, cid(req), Number(req.params.id)); return { ok: true }; }));
  app.get('/api/c/:cid/cashflow', h((req) => CF.forecast(db, cid(req), { weeks: Number(req.query.weeks || 13), minBalance: L.toAg(req.query.min || 0) })));

  // ---------- בקשות ושינויים (נשלחות במייל לרמי) ----------
  const REQ_TO = () => getSetting('requests_to') || 'ramidamri@gmail.com';
  app.get('/api/requests', h(async () => ({ hub: await HUB.sync(db, baseStored()).then(() => true).catch(() => false) && HUB.role() !== 'none', to: REQ_TO(), list: db.prepare('SELECT * FROM requests ORDER BY id DESC').all(),
    canSend: !!db.prepare(`SELECT 1 FROM connections WHERE type = 'imap' AND active = 1`).get() })));
  app.put('/api/requests/settings', h((req) => { adminOnly(req); setSetting('requests_to', String(req.body.to || '').trim()); return { ok: true }; }));
  app.post('/api/requests', h(async (req) => {
    const b = req.body; if (!b.title) throw L.httpErr(400, 'כתוב בקצרה מה צריך');
    const version = require('./package.json').version;
    const r = db.prepare('INSERT INTO requests(title, details, priority, screen, version, user_name) VALUES (?,?,?,?,?,?)').run(b.title, b.details || null, b.priority || 'normal', b.screen || null, version, req.user ? req.user.name : null);
    const id = Number(r.lastInsertRowid);
    try { if (await HUB.sendRequest(db, db.prepare('SELECT * FROM requests WHERE id = ?').get(id), baseStored())) { db.prepare('UPDATE requests SET sent_ok = 1 WHERE id = ?').run(id); return { id, sent: true, hub: true }; } } catch { /* המרכז לא זמין — נשמר ויישלח בסנכרון הבא; ממשיכים למייל */ }
    const PR = { urgent: 'דחוף', normal: 'רגיל', idea: 'רעיון' };
    const subject = `[חשבון] בקשה #${id}: ${b.title}`;
    const text = `בקשה חדשה מתוכנת "חשבון"\n\nמה צריך: ${b.title}\nדחיפות: ${PR[b.priority] || 'רגיל'}\nמסך: ${b.screen || '—'}\n\nפירוט:\n${b.details || '—'}\n\nגרסה: ${version} · ${new Date().toLocaleString('he-IL')}\n\n(לביצוע: להעביר ל-Claude ולכתוב "תבדוק בקשות לתוכנת חשבון")`;
    const conn = db.prepare(`SELECT * FROM connections WHERE type = 'imap' AND active = 1 ORDER BY id LIMIT 1`).get();
    if (conn) {
      try {
        const cfg = MAIL.cfgOf(conn);
        const t = await MAIL.smtpTransport(cfg);
        await t.sendMail({ from: cfg.user, to: REQ_TO(), subject, text });
        db.prepare('UPDATE requests SET sent_ok = 1 WHERE id = ?').run(id);
        return { id, sent: true };
      } catch (e) { return { id, sent: false, error: e.message, mailto: `mailto:${REQ_TO()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` }; }
    }
    return { id, sent: false, mailto: `mailto:${REQ_TO()}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` };
  }));
  app.put('/api/requests/:id', h((req) => { db.prepare('UPDATE requests SET status = ?, answer = ? WHERE id = ?').run(req.body.status || 'sent', req.body.answer || null, req.params.id); return { ok: true }; }));

  // ---------- ארכיון טבלאות (אקסל) ----------
  // ---------- בעלי מניות וחברות קשורות ----------
  const RL = require('./src/related');
  const SV = require('./src/savings');
  // ---------- חוברת ההדרכה + חיפוש "מה רוצים לעשות?" ----------
  const HELP = require('./src/help');
  HELP.seed(db);
  app.get('/api/help', h((req) => req.query.q ? HELP.search(db, req.query.q) : HELP.all(db)));
  const ADV = require('./src/advisor');
  app.get('/api/related', h(() => ({ parties: RL.listParties(db), matrix: RL.matrix(db), checks: RL.taxChecks(db), agreements: RL.listAgreements(db), rate: taxparams.get(db, new Date().getFullYear()).section3t })));
  app.post('/api/related/parties', h((req) => RL.saveParty(db, req.body)));
  app.post('/api/related/opening', h((req) => RL.setOpening(db, Number(req.body.company_id), Number(req.body.party_id), req.body.date, Number(req.body.amount), req.body.note)));
  app.get('/api/related/transfers', h(() => RL.suggestTransfers(db)));
  app.post('/api/related/post', h((req) => ({ entry_id: RL.postToParty(db, Number(req.body.company_id), req.body.txn_id, req.body.party_id) })));
  app.post('/api/related/pair', h((req) => RL.postPair(db, Number(req.body.out_id), Number(req.body.in_id))));
  app.post('/api/related/agreements', h((req) => RL.saveAgreement(db, req.body)));
  app.get('/api/related/agreements/:id/print', (req, res) => { try { res.type('html').send(RL.agreementHtml(db, Number(req.params.id))); } catch (e) { res.status(e.status || 500).send(e.message); } });
  // דוח רבעוני "מי חייב למי"
  app.get('/api/related/quarter', h((req) => RL.quarterReport(db, { to: req.query.to })));
  app.get('/api/related/quarter/print', (req, res) => { try { res.type('html').send(RL.quarterHtml(db, { to: req.query.to })); } catch (e) { res.status(e.status || 500).send(e.message); } });
  // מטבע חוץ: שער יציג של בנק ישראל לתאריך
  app.get('/api/fx', h(async (req) => require('./src/fx').rate(db, req.query.currency, req.query.date)));
  // כרטיסי אשראי: של מי כל כרטיס (לרישום הלוואת בעלים אוטומטית)
  const CARDS = require('./src/cards');
  app.get('/api/cards', h(() => ({ cards: CARDS.list(db), cross: CARDS.listCross(db), detected: CARDS.detect(db), job: CARDS.job })));
  app.post('/api/cards/reread', h(async (req) => { adminOnly(req); if (!AI.enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת'); const j = await CARDS.rereadCards(db, FILES, AI); return { ...j }; }));
  app.post('/api/cards/bulk', h((req) => { let n = 0; for (const c of (req.body.cards || [])) { try { CARDS.save(db, c); n++; } catch { } } return { added: n }; }));
  app.post('/api/cards', h((req) => CARDS.save(db, req.body)));
  app.delete('/api/cards/:id', h((req) => { CARDS.remove(db, req.params.id); return { ok: true }; }));
  // מרכז תשלומים
  const BILLS = require('./src/bills');
  app.get('/api/bills', h((req) => ({ list: BILLS.list(db, { status: req.query.status || 'open', companyIds: allowed(req) }), kinds: BILLS.KINDS, tax: BILLS.TAX_LINKS })));
  app.post('/api/bills', h((req) => { if (req.body.company_id && !canSee(req, Number(req.body.company_id))) throw L.httpErr(403, 'אין הרשאה'); return BILLS.save(db, req.body); }));
  app.post('/api/bills/:id/status', h((req) => { BILLS.setStatus(db, req.params.id, req.body.status); return { ok: true }; }));
  // משק בית: החזרי מס
  const HH = require('./src/household');
  app.get('/api/c/:cid/household/refund', h((req) => HH.refund(db, cid(req))));
  // "כל שקל": כסף שאפשר עוד לקבל או לחסוך
  const OPT = require('./src/optimize');
  app.get('/api/optimize', h((req) => OPT.scan(db, { companyIds: allowed(req) })));

  // ---------- חיסכון וחריגים ----------
  app.get('/api/savings', h(() => ({ costs: SV.companyCosts(db), bank: SV.bankFeesAndSubs(db), lateRate: Number(getSetting('late_interest_rate') || 6) })));
  app.get('/api/c/:cid/savings', h((req) => ({ noInvoice: SV.paymentsWithoutInvoice(db, cid(req)), receivables: SV.receivables(db, cid(req)) })));
  app.put('/api/savings/late-rate', h((req) => { setSetting('late_interest_rate', String(Number(req.body.rate) || 6)); return { ok: true }; }));
  const smtpSend = async (to, subject, text, attachments, html) => {
    const conn = db.prepare(`SELECT * FROM connections WHERE type = 'imap' ORDER BY active DESC, id LIMIT 1`).get();
    if (!conn) return { sent: false, mailto: `mailto:${encodeURIComponent(to || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}` };
    const cfg = MAIL.cfgOf(conn);
    await (await MAIL.smtpTransport(cfg)).sendMail({ from: cfg.user, to, subject, text, attachments, ...(html ? { html } : {}) });
    return { sent: true, from: cfg.user };
  };
  // ---------- מכירות וגבייה: קישור ללקוח, שליחה, תזכורות, חוזרת, הצעות מחיר, ספקים, רו"ח ----------
  const S = require('./src/sales'); S.ensure(db);
  const baseOf = (req) => { const b = process.env.PUBLIC_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.headers['x-forwarded-host'] || req.get('host')}`; if (getSetting('public_base') !== b) setSetting('public_base', b); return b; };
  const baseStored = () => process.env.PUBLIC_URL || getSetting('public_base') || '';
  app.get('/api/c/:cid/sales-settings', h((req) => S.companySettings(db, cid(req))));
  app.put('/api/c/:cid/sales-settings', h((req) => S.saveCompanySettings(db, cid(req), req.body)));
  const docMsg = (req, table, id) => {
    const d = db.prepare(`SELECT * FROM ${table} WHERE id = ? AND company_id = ?`).get(id, cid(req)); if (!d) throw L.httpErr(404, 'לא נמצא');
    const t = S.shareToken(db, table, id);
    const c = d.contact_id ? db.prepare('SELECT email, phone FROM contacts WHERE id = ?').get(d.contact_id) : null;
    return { ...S.sendText(db, { ...d, share_token: t }, baseOf(req)), email: c && c.email || '', phone: c && c.phone || '' };
  };
  app.post('/api/c/:cid/documents/:id/share', h((req) => docMsg(req, 'documents', Number(req.params.id))));
  app.post('/api/c/:cid/proposals/:id/share', h((req) => docMsg(req, 'proposals', Number(req.params.id))));
  const sendDoc = (table) => h(async (req) => {
    const b = req.body; if (!b.to) throw L.httpErr(400, 'חסרה כתובת מייל');
    const m = docMsg(req, table, Number(req.params.id)); // גם בודק שהמסמך שייך לחברה
    const r = await smtpSend(b.to, b.subject || m.subject, b.text || m.text);
    if (r.sent) {
      db.prepare(`UPDATE ${table} SET sent_at = datetime('now') WHERE id = ? AND company_id = ?`).run(req.params.id, cid(req));
      const d = db.prepare(`SELECT contact_id FROM ${table} WHERE id = ?`).get(req.params.id);
      if (d && d.contact_id) db.prepare('UPDATE contacts SET email = COALESCE(email, ?) WHERE id = ?').run(b.to, d.contact_id);
    }
    return r;
  });
  app.post('/api/c/:cid/documents/:id/send', sendDoc('documents'));
  app.post('/api/c/:cid/proposals/:id/send', sendDoc('proposals'));
  // נכסים והתחייבויות קבועות
  const AS = require('./src/assets'); AS.ensure(db);
  app.get('/api/c/:cid/assets', h((req) => ({ list: AS.list(db, cid(req), req.query.kind || null), kinds: AS.KINDS, templates: AS.TEMPLATES, license: AS.LICENSE,
    employees: db.prepare('SELECT id, name, car_value FROM employees WHERE company_id = ? AND (end_date IS NULL OR end_date >= date(\'now\')) ORDER BY name').all(cid(req)) })));
  app.post('/api/c/:cid/assets', h((req) => AS.save(db, cid(req), req.body)));
  app.put('/api/c/:cid/assets/:id', h((req) => AS.save(db, cid(req), req.body, Number(req.params.id))));
  app.delete('/api/c/:cid/assets/:id', h((req) => AS.remove(db, cid(req), Number(req.params.id))));
  app.post('/api/c/:cid/asset-items/:id/renew', h((req) => AS.renew(db, cid(req), Number(req.params.id), req.body.next_date)));
  app.post('/api/c/:cid/documents/:id/asset', h((req) => AS.linkDoc(db, cid(req), Number(req.params.id), req.body.asset_id ? Number(req.body.asset_id) : null)));
  // הסדרים עם רשויות
  const ARR = require('./src/arrangements'); ARR.ensure(db);
  const ARRpath = (req) => { const a = db.prepare('SELECT * FROM tax_arrangements WHERE id = ? AND company_id = ?').get(Number(req.params.id), cid(req)); if (!a) throw L.httpErr(404, 'לא נמצא'); return a; };
  app.get('/api/c/:cid/arrangements', h((req) => ({ list: ARR.list(db, cid(req)), authorities: ARR.AUTHORITIES, methods: ARR.METHODS })));
  app.post('/api/c/:cid/arrangements', h((req) => ARR.save(db, cid(req), req.body)));
  app.put('/api/c/:cid/arrangements/:id', h((req) => ARR.save(db, cid(req), req.body, Number(req.params.id))));
  app.delete('/api/c/:cid/arrangements/:id', h((req) => ARR.remove(db, FILES, cid(req), Number(req.params.id))));
  app.post('/api/c/:cid/arrangements/:id/status', h((req) => ARR.setStatus(db, cid(req), Number(req.params.id), req.body.status)));
  app.post('/api/c/:cid/arrangement-payments/:pid/paid', h((req) => ARR.setPaid(db, cid(req), Number(req.params.pid), req.body.paid === false ? null : (req.body.date || true))));
  app.post('/api/c/:cid/arrangements/:id/file', upload.single('file'), h((req) => { ARRpath(req); if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ'); return ARR.attach(db, FILES, cid(req), Number(req.params.id), Buffer.from(req.file.originalname, 'latin1').toString('utf8'), req.file.buffer); }));
  app.get('/api/c/:cid/arrangements/:id/file', (req, res) => { try { const a = ARRpath(req); if (!a.file_name) return res.status(404).end(); res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(a.original_name || a.file_name)}`); res.type(a.mime || 'application/octet-stream').sendFile(path.join(FILES, path.basename(a.file_name))); } catch { res.status(404).end(); } });
  // קריאת מכתב הסדר (PDF/תמונה) ← שדות לטופס
  app.post('/api/c/:cid/arrangements/read', upload.single('file'), h(async (req) => { if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ'); if (!AI.enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא פעילה — ממלאים ידנית'); const ext = path.extname(Buffer.from(req.file.originalname, 'latin1').toString('utf8')).toLowerCase(); return ARR.readLetter(AI, req.file.buffer, req.file.mimetype || ARR.MIME[ext]); }));

  // עמותה: סניפים/קבוצות ודוח לפי סניף
  const NP = require('./src/nonprofit');
  app.get('/api/c/:cid/projects', h((req) => NP.projects(db, cid(req))));
  app.get('/api/c/:cid/reports/by-project', h((req) => NP.byProject(db, cid(req), Number(req.query.year) || new Date().getFullYear())));
  // הצעות מחיר ודרישות תשלום
  app.get('/api/c/:cid/proposals', h((req) => db.prepare(`SELECT id, kind, number, date, valid_until, contact_name, total, status, approved_at, approved_name, document_id, sent_at FROM proposals WHERE company_id = ? ORDER BY id DESC LIMIT 300`).all(cid(req))));
  app.post('/api/c/:cid/proposals', h((req) => S.saveProposal(db, cid(req), req.body)));
  app.post('/api/c/:cid/proposals/:id/convert', h(async (req) => { const r = S.convertProposal(db, D, cid(req), Number(req.params.id), ['sale_invoice_receipt', 'sale_receipt'].includes(req.body.kind) ? req.body.kind : 'sale_invoice'); const a = await ITA.request(db, r.document_id, { user: req.user.name }); if (a.error) r.warning = `לא התקבל מספר הקצאה: ${a.error}`; return r; }));
  app.post('/api/c/:cid/proposals/:id/cancel', h((req) => { db.prepare(`UPDATE proposals SET status = 'cancelled' WHERE id = ? AND company_id = ? AND status IN ('open','approved') AND document_id IS NULL`).run(req.params.id, cid(req)); return { ok: true }; }));
  // חשבונית חוזרת
  app.get('/api/c/:cid/recurring-invoices', h((req) => db.prepare(`SELECT r.*, c.name AS contact_name, c.email AS contact_email FROM recurring_docs r LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.company_id = ? ORDER BY r.active DESC, r.next_date`).all(cid(req)).map(r => ({ ...r, lines: JSON.parse(r.lines || '[]') }))));
  app.post('/api/c/:cid/recurring-invoices', h((req) => {
    const b = req.body; const c = cid(req);
    let ct = b.contact_id ? db.prepare('SELECT id FROM contacts WHERE id = ? AND company_id = ?').get(b.contact_id, c) : db.prepare('SELECT id FROM contacts WHERE company_id = ? AND name = ?').get(c, String(b.contact_name || '').trim());
    if (!ct) { if (!b.contact_name) throw L.httpErr(400, 'חובה לקוח'); ct = { id: Number(db.prepare(`INSERT INTO contacts(company_id, kind, name, tax_id) VALUES (?, 'customer', ?, ?)`).run(c, b.contact_name.trim(), b.contact_tax_id || null).lastInsertRowid) }; }
    const lines = (b.lines || []).filter(l => l.description && Number(l.unit_price) > 0); if (!lines.length) throw L.httpErr(400, 'חובה שורה עם סכום');
    if (!b.next_date || !L.validDate(b.next_date)) throw L.httpErr(400, 'חובה תאריך הפקה ראשון תקין');
    const em = Number(b.every_months || 1), dm = Number(b.day_of_month || Number(b.next_date.slice(8, 10)));
    if (!Number.isInteger(em) || em < 1 || em > 24) throw L.httpErr(400, 'תדירות: בין חודש ל־24 חודשים');
    if (!Number.isInteger(dm) || dm < 1 || dm > 31) throw L.httpErr(400, 'יום בחודש: 1 עד 31');
    const vals = [ct.id, ['sale_invoice_receipt', 'sale_receipt'].includes(b.kind) ? b.kind : 'sale_invoice', b.description || null, JSON.stringify(lines), b.vat_exempt ? 1 : 0, Number(b.every_months || 1), Number(b.day_of_month || Number(b.next_date.slice(8, 10))), b.next_date, b.end_date || null, b.auto_send === false || b.auto_send === '0' ? 0 : 1];
    if (b.id) { db.prepare(`UPDATE recurring_docs SET contact_id=?, kind=?, description=?, lines=?, vat_exempt=?, every_months=?, day_of_month=?, next_date=?, end_date=?, auto_send=? WHERE id = ? AND company_id = ?`).run(...vals, b.id, c); return { id: b.id }; }
    return { id: Number(db.prepare(`INSERT INTO recurring_docs(contact_id, kind, description, lines, vat_exempt, every_months, day_of_month, next_date, end_date, auto_send, company_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(...vals, c).lastInsertRowid) };
  }));
  app.post('/api/c/:cid/recurring-invoices/:id/toggle', h((req) => { db.prepare('UPDATE recurring_docs SET active = 1 - active WHERE id = ? AND company_id = ?').run(req.params.id, cid(req)); return { ok: true }; }));
  app.delete('/api/c/:cid/recurring-invoices/:id', h((req) => { db.prepare('DELETE FROM recurring_docs WHERE id = ? AND company_id = ?').run(req.params.id, cid(req)); return { ok: true }; }));
  // תשלומים לספקים
  app.get('/api/c/:cid/supplier-payments', h((req) => S.supplierPayments(db, cid(req), req.query.until || null)));
  app.get('/api/c/:cid/supplier-payments/file', (req, res) => {
    try {
      const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean); if (!ids.length) throw L.httpErr(400, 'לא נבחרו חשבוניות');
      const f = S.paymentsFile(db, cid(req), ids);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`); res.end(f.buffer);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post('/api/c/:cid/supplier-payments/unschedule', h((req) => { db.prepare('UPDATE documents SET pay_scheduled = NULL WHERE id = ? AND company_id = ?').run(req.body.id, cid(req)); return { ok: true }; }));
  // חבילה לרואה החשבון
  app.get('/api/c/:cid/cpa-package', (req, res) => {
    try { const p = S.cpaPackage(db, X, FILES, cid(req), String(req.query.month || '').slice(0, 7));
      res.setHeader('Content-Type', 'application/zip'); res.setHeader('Content-Disposition', `attachment; filename="${p.name}"`); res.end(p.zip);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.post('/api/c/:cid/cpa-package/send', h(async (req) => {
    const s = S.companySettings(db, cid(req)); const to = req.body.to || s.cpa_email; if (!to) throw L.httpErr(400, 'חסר מייל של רואה החשבון');
    const month = String(req.body.month || '').slice(0, 7); const p = S.cpaPackage(db, X, FILES, cid(req), month);
    return smtpSend(to, `${p.company} — חומר לחודש ${month}`, `שלום,\n\nמצורף החומר של ${p.company} לחודש ${month}: רשימת ${p.docs} מסמכים (אקסל), קובץ מבנה אחיד, ו-${p.files} קבצי חשבוניות.\n\nבברכה`, [{ filename: p.name, content: p.zip }]);
  }));
  // הרצה ידנית של המשימות האוטומטיות (מנהל)
  app.post('/api/sales/run-now', h(async (req) => { adminOnly(req); const b = baseOf(req); return { reminders: await S.runReminders(db, smtpSend, b), recurring: await S.runRecurring(db, D, smtpSend, b), cpa: await S.runCpaAuto(db, X, FILES, smtpSend) }; }));
  app.salesDaily = async () => { const b = baseStored(); if (!b) return; try { await S.runRecurring(db, D, smtpSend, b); } catch { } try { await S.runReminders(db, smtpSend, b); } catch { } try { await S.runCpaAuto(db, X, FILES, smtpSend); } catch { } };
  // מודול המתכות: הצעות שאושרו נפתחות כאן כהצעה מאושרת, ותזכורת מעקב יומית. רק כשהמודול מוצע בהתקנה (MODULES=metal) ופעיל לחברה
  METAL.ensure(db);
  if (MOD.offered().includes('metal')) { const ms = () => METAL.sync(db, S, smtpSend).catch(() => { }); setTimeout(ms, 30_000).unref(); setInterval(ms, 10 * 60_000).unref(); }
  // דוח יומי לבעלים ב-7:00 + תזכורת בוקר למשוך בנק ואשראי (נמענים נקבעים במודול המתכות)
  const MR = require('./src/metalreport'); MR.ensure(db);
  if (MOD.offered().includes('metal')) { const mr = () => MR.daily(db, smtpSend, { base: baseStored() }).catch(() => { }); setTimeout(mr, 60_000).unref(); setInterval(mr, 10 * 60_000).unref(); }
  // מסגרת אשראי לחשבון בנק (₪): הדוח היומי מתריע על חריגה ממנה
  app.put('/api/c/:cid/bank-accounts/:id/limit', h((req) => { const amt = Math.max(0, Number(req.body && req.body.limit) || 0); const r = db.prepare('UPDATE bank_accounts SET credit_limit = ? WHERE id = ? AND company_id = ?').run(Math.round(amt * 100), Number(req.params.id), cid(req)); if (!r.changes) throw L.httpErr(404, 'חשבון לא נמצא'); return { ok: true, limit: amt }; }));
  app.post('/api/metal/report/send',h(async (req) => { adminOnly(req); const n = await MR.daily(db, smtpSend, { base: baseStored(), force: true, onlyCompany: Number(req.body && req.body.company) || null }); return { sent: n }; }));

  app.get('/api/documents/:id/reminder', h((req) => SV.reminderText(db, Number(req.params.id))));
  // נשלח רק בלחיצה של אדם, לכתובת שהוא אישר
  app.post('/api/documents/:id/reminder', h(async (req) => {
    const b = req.body; if (!b.to) throw L.httpErr(400, 'חסרה כתובת מייל של הלקוח');
    const r = await smtpSend(b.to, b.subject, b.text);
    db.prepare(`UPDATE documents SET reminded_at = datetime('now'), reminders = reminders + 1 WHERE id = ?`).run(Number(req.params.id));
    const d = db.prepare('SELECT contact_id FROM documents WHERE id = ?').get(Number(req.params.id));
    if (d && d.contact_id) db.prepare('UPDATE contacts SET email = COALESCE(email, ?) WHERE id = ?').run(b.to, d.contact_id);
    return r;
  }));

  // ---------- יועץ: תכנון מס ותשובות לרשויות ----------
  app.post('/api/advisor/tax-plan', h(async (req) => ADV.taxPlan(db, AI, req.body.company_id ? Number(req.body.company_id) : null)));
  app.post('/api/advisor/authority', upload.single('file'), h(async (req) => ADV.authorityReply(db, AI, {
    companyId: Number(req.body.company_id), letterText: req.body.text || '', notes: req.body.notes || '',
    buffer: req.file ? req.file.buffer : null, mimeType: req.file ? (req.file.mimetype || '').replace('image/jpg', 'image/jpeg') : null })));
  // שליחה רק אחרי אישור אדם (לחיצה על "שלח" עם כתובת)
  app.post('/api/advisor/send', h(async (req) => { const b = req.body; if (!b.to || !b.text || !b.approved) throw L.httpErr(400, 'שליחה רק אחרי אישור'); DB.audit(db, null, 'advisor.send', { to: b.to, subject: b.subject }); return smtpSend(b.to, b.subject || 'תשובה', b.text); }));

  // ---------- ארכיון דוחות ----------
  const AR = require('./src/archive');
  app.get('/api/c/:cid/archive', h((req) => ({ kinds: AR.KINDS, list: AR.list(db, cid(req)) })));
  app.post('/api/c/:cid/archive', upload.array('files', 50), h((req) => {
    const c = cid(req); const out = { added: 0, dup: 0 };
    for (const f of req.files || []) {
      const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
      const r = AR.add(db, FILES, { company_id: c, year: req.body.year, kind: req.body.kind, title: req.body.title || name.replace(/\.[^.]+$/, ''), name, buffer: f.buffer });
      if (r.id) out.added++; else if (r.dup) out.dup++;
    }
    return out;
  }));
  app.get('/api/archive/:id/file', (req, res) => {
    const d = AR.get(db, Number(req.params.id)); if (!d) return res.status(404).end();
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.original_name || d.file_name)}`);
    res.type(d.mime || 'application/octet-stream').sendFile(path.join(FILES, path.basename(d.file_name)));
  });
  app.put('/api/archive/:id', h((req) => { const b = req.body; db.prepare('UPDATE company_docs SET year = COALESCE(?, year), kind = COALESCE(?, kind), title = COALESCE(?, title) WHERE id = ?').run(b.year || null, AR.KINDS[b.kind] ? b.kind : null, b.title || null, Number(req.params.id)); return { ok: true }; }));
  app.delete('/api/archive/:id', h((req) => { adminOnly(req); db.prepare('DELETE FROM company_docs WHERE id = ?').run(Number(req.params.id)); return { ok: true }; }));
  // ייבוא הדוחות מהמייל לפי רשימה מוכנה (נשמרת במסד, לא בקוד)
  const MI = require('./src/mailimport');
  const readManifest = () => { try { return JSON.parse(getSetting('archive_manifest') || '') || { items: [] }; } catch { return { items: [] }; } };
  const mailForImport = () => db.prepare(`SELECT * FROM connections WHERE type = 'imap' ORDER BY id`).all().find(c => { const k = JSON.parse(c.config || '{}'); return k.provider === 'gmail' || /gmail\.com$/i.test(k.user || ''); });
  app.get('/api/admin/mail-import', h((req) => {
    adminOnly(req);
    const m = readManifest();
    const have = new Set(db.prepare('SELECT company_id || \'|\' || title AS k FROM company_docs').all().map(r => r.k));
    const conn = mailForImport();
    return { total: m.items.length, pending: m.items.filter(it => !have.has(it.company_id + '|' + it.title)).length, source: m.source, mailbox: conn ? JSON.parse(conn.config || '{}').user : null, job: req.query.job ? MI.get(req.query.job) : null };
  }));
  app.put('/api/admin/mail-import/manifest', h((req) => { adminOnly(req); const items = Array.isArray(req.body.items) ? req.body.items : []; setSetting('archive_manifest', JSON.stringify({ source: req.body.source || '', items })); return { saved: items.length }; }));
  app.post('/api/admin/mail-import', h((req) => {
    adminOnly(req);
    const conn = mailForImport(); if (!conn) throw L.httpErr(400, 'קודם מחברים את תיבת ה-Gmail בדף "חיבורים"');
    const m = readManifest(); if (!m.items.length) throw L.httpErr(400, 'אין רשימת דוחות לייבוא');
    const have = new Set(db.prepare('SELECT company_id || \'|\' || title AS k FROM company_docs').all().map(r => r.k));
    return MI.start(db, FILES, conn, m.items.filter(it => !have.has(it.company_id + '|' + it.title)));
  }));
  // העלאה מרוכזת (מנהל): [{company_id, year, kind, title, name, b64}]
  app.post('/api/admin/archive-bulk', express.json({ limit: '60mb' }), h((req) => {
    adminOnly(req); const out = { added: 0, dup: 0, errors: [] };
    for (const it of req.body.items || []) {
      try { const r = AR.add(db, FILES, { ...it, buffer: Buffer.from(it.b64 || '', 'base64'), source: 'bulk' }); if (r.id) out.added++; else if (r.dup) out.dup++; }
      catch (e) { out.errors.push(`${it.name}: ${e.message}`); }
    }
    return out;
  }));

  app.get('/api/sheets', h((req) => ({ kinds: SH.KINDS, list: SH.list(db, { q: req.query.q, kind: req.query.kind, company_id: req.query.company_id ? Number(req.query.company_id) : null }) })));
  app.post('/api/sheets/upload', upload.array('files', 300), h((req) => {
    let files = 0, sheets = 0, dup = 0, failed = [];
    for (const f of req.files || []) {
      const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
      if (!/\.(xlsx|xlsm|xls|csv)$/i.test(name)) { failed.push(name + ': לא קובץ אקסל'); continue; }
      try { const r = SH.addWorkbook(db, { buffer: f.buffer, name, company_id: req.body.company_id ? Number(req.body.company_id) : null }); if (r.dup) dup++; else { files++; sheets += r.added; } }
      catch (e) { failed.push(name + ': ' + e.message); }
    }
    if (AI.enabled()) (async () => { for (const s of db.prepare(`SELECT id FROM sheets WHERE summary IS NULL ORDER BY id DESC LIMIT 60`).all()) { try { await SH.describe(db, AI, s.id); } catch { } } })();
    return { files, sheets, dup, failed };
  }));
  app.get('/api/sheets/:id', h((req) => SH.get(db, Number(req.params.id), { limit: Number(req.query.limit || 300) })));
  app.put('/api/sheets/:id', h((req) => { SH.update(db, Number(req.params.id), req.body); return { ok: true }; }));
  app.delete('/api/sheets/:id', h((req) => { adminOnly(req); db.prepare('DELETE FROM sheets WHERE id = ?').run(req.params.id); return { ok: true }; }));
  app.post('/api/sheets/:id/describe', h(async (req) => (await SH.describe(db, AI, Number(req.params.id))) || { error: 'קריאה אוטומטית לא מופעלת' }));
  app.post('/api/sheets/:id/import', h((req) => {
    const id = Number(req.params.id); const b = req.body; const companyId = Number(b.company_id);
    if (!db.prepare('SELECT 1 FROM companies WHERE id = ?').get(companyId)) throw L.httpErr(400, 'בחר חברה');
    let r, text;
    if (b.as === 'bank') {
      const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND company_id = ?').get(b.bank_account_id, companyId);
      if (!ba) throw L.httpErr(400, 'בחר חשבון בנק או כרטיס');
      const parsed = B.parseStatement(SH.asXlsx(db, id), 'sheet.xlsx', ba.kind);
      r = B.importStatement(db, ba.id, parsed, `sheet-${id}`); text = `${r.added} תנועות ל${ba.name}`;
    } else if (b.as === 'cheques') {
      r = CF.importCheques(db, companyId, SH.asXlsx(db, id), { direction: b.direction || 'out', bank_account_id: b.bank_account_id || null }); text = `${r.added} צ'קים`;
    } else if (b.as === 'contacts') {
      r = SH.importContacts(db, companyId, id); text = `${r.added} אנשי קשר`;
    } else throw L.httpErr(400, 'סוג ייבוא לא מוכר');
    SH.markImported(db, id, text, companyId);
    return { ...r, text };
  }));

  // ---------- מרכז דיווחים ----------
  app.get('/api/reports-center', h(() => RP.center(db)));
  app.get('/api/c/:cid/form106/:year/:emp', (req, res) => { try { res.type('html').send(RP.form106(db, cid(req), req.params.year, req.params.emp)); } catch (e) { res.status(e.status || 500).send(e.message); } });
  app.get('/api/c/:cid/report126/:year', (req, res) => { try { res.type('html').send(RP.report126(db, cid(req), req.params.year)); } catch (e) { res.status(e.status || 500).send(e.message); } });
  app.get('/api/c/:cid/pcn874/:ym', (req, res) => {
    try {
      const r = RP.pcn874(db, cid(req), req.params.ym);
      if (req.query.check) return res.json({ warnings: r.warnings, salesCount: r.salesCount, inputCount: r.inputCount, fileName: r.fileName });
      res.setHeader('Content-Type', 'text/plain; charset=us-ascii');
      res.setHeader('Content-Disposition', `attachment; filename="${r.fileName}"`);
      res.send(r.text);
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });

  // ---------- משיכה ישירה מהבנק (הסיסמה לא נשמרת) ----------
  app.get('/api/bank-providers', h(() => BS.PROVIDERS));
  app.post('/api/c/:cid/bank-accounts/:id/sync', h((req) => {
    const c = cid(req); const b = req.body || {};
    db.prepare('UPDATE bank_accounts SET provider = ? WHERE id = ? AND company_id = ?').run(b.provider, req.params.id, c);
    return BS.startSync(db, { companyId: c, bankAccountId: Number(req.params.id), provider: b.provider, credentials: b.credentials });
  }));
  app.get('/api/bank-sync/:job', h((req) => BS.getJob(req.params.job)));

  // ---------- ווטסאפ ----------
  const WA_DIR = path.join(path.dirname(process.env.DB_FILE || path.join(__dirname, 'data', 'heshbon.db')), 'whatsapp-auth');
  const waCtx = () => ({ db, FILES, AI, dir: WA_DIR });
  // כמה מספרים: לכל מספר id (main = הראשון). בלי id — המספר הראשי (תאימות לאחור)
  const waId = (req) => { const id = String((req.body && req.body.id) || req.query.id || 'main'); if (!WA.ids(db).includes(id)) throw L.httpErr(404, 'המספר לא נמצא'); return id; };
  const waOne = (id) => ({ ...WA.status(id), settings: WA.settings(db, id), chats: WA.seen(db, id), history: WA.historyStats(db, id) });
  app.get('/api/whatsapp', h((req) => ({ ...waOne('main'), numbers: WA.ids(db).map(waOne) })));
  app.post('/api/whatsapp/numbers', h((req) => { adminOnly(req); return { id: WA.addNumber(db, req.body.label) }; }));
  app.delete('/api/whatsapp/numbers/:id', h(async (req) => { adminOnly(req); if (req.params.id === 'main') throw L.httpErr(400, 'את המספר הראשי מנתקים, לא מוחקים'); await WA.stop(db, { logout: true, id: req.params.id }); WA.removeNumber(db, req.params.id); return { ok: true }; }));
  app.post('/api/whatsapp/connect', h(async (req) => { const id = waId(req); WA.saveSettings(db, { enabled: true }, id); return WA.start(waCtx(), id); }));
  app.post('/api/whatsapp/disconnect', h(async (req) => { await WA.stop(db, { logout: !!req.body.logout, id: waId(req) }); return { ok: true }; }));
  app.put('/api/whatsapp/settings', h((req) => { adminOnly(req); const id = waId(req); const cur = WA.settings(db, id); const b = req.body;
    WA.saveSettings(db, { mode: b.mode || cur.mode, chats: Array.isArray(b.chats) ? b.chats : cur.chats, pdfFromAll: b.pdfFromAll !== undefined ? !!b.pdfFromAll : cur.pdfFromAll,
      histSince: L.validDate(b.histSince || '') ? b.histSince : cur.histSince, histRead: b.histRead !== undefined ? !!b.histRead : cur.histRead, label: b.label ? String(b.label).slice(0, 60) : cur.label }, id);
    WA.processHistory().catch(() => { }); return { ok: true }; }));
  app.startWhatsApp = () => WA.resume(waCtx());

  // ---------- חיבורים ----------
  const pubConn = (c) => { const cfg = JSON.parse(c.config || '{}'); if (cfg.pass) cfg.pass = '••••••••'; if (cfg.oauth) cfg.oauth = { provider: cfg.oauth.provider }; return { ...c, config: cfg, state: undefined }; };
  // ---------- אשף התחלה ("חבר והתחל") ----------
  app.get('/api/onboarding', h(() => {
    const n = (sql) => db.prepare(sql).get().n;
    // התקנה שכבר עובדת (מסמכים רבים ומייל מחובר) — לא מציגים לה צעדים ראשונים
    if (getSetting('onboarding_done') == null && n('SELECT COUNT(*) AS n FROM documents') >= 20 && n(`SELECT COUNT(*) AS n FROM connections WHERE type = 'imap'`) > 0) setSetting('onboarding_done', '1');
    return {
      done: getSetting('onboarding_done') === '1',
      companies: n('SELECT COUNT(*) AS n FROM companies WHERE active = 1'),
      mail: n(`SELECT COUNT(*) AS n FROM connections WHERE type = 'imap' AND active = 1`),
      whatsapp: WA.anyConnected(),
      bank: n('SELECT COUNT(*) AS n FROM bank_accounts WHERE active = 1'),
      contacts: n('SELECT COUNT(*) AS n FROM contacts'),
      docs: n('SELECT COUNT(*) AS n FROM documents'),
      users: n('SELECT COUNT(*) AS n FROM users WHERE active = 1'),
      ai: AI.enabled(),
      details: db.prepare('SELECT id FROM companies WHERE active = 1').all().every(c => !L.issuerMissing(db, c.id).length),
      opening: n(`SELECT COUNT(*) AS n FROM journal_entries WHERE source = 'opening'`) > 0,
    };
  }));
  app.post('/api/onboarding/done', h((req) => { adminOnly(req); setSetting('onboarding_done', req.body && req.body.done === false ? '0' : '1'); return { ok: true }; }));
  app.get('/api/connections', h(() => ({
    connections: db.prepare('SELECT * FROM connections ORDER BY id').all().map(pubConn),
    ai: { enabled: AI.enabled(), fromEnv: !!process.env.ANTHROPIC_API_KEY },
  })));
  app.post('/api/oauth/:provider/start', h((req) => { adminOnly(req); return { url: OA.startUrl(req.params.provider, reqBase(req), { user_id: req.user.id, company_id: req.body.company_id || null }) }; }));
  app.post('/api/connections', h((req) => {
    adminOnly(req); const b = req.body; if (!b.type || !b.name) throw L.httpErr(400, 'חסר סוג או שם');
    const r = db.prepare('INSERT INTO connections(type, name, config) VALUES (?,?,?)').run(b.type, b.name, JSON.stringify(SEC.sealCfg(b.config || {})));
    return { id: Number(r.lastInsertRowid) };
  }));
  app.put('/api/connections/:id', h((req) => {
    adminOnly(req); const c = db.prepare('SELECT * FROM connections WHERE id = ?').get(req.params.id); if (!c) throw L.httpErr(404, 'לא נמצא');
    const old = JSON.parse(c.config || '{}'); const cfg = { ...old, ...(req.body.config || {}) }; if (old.oauth) cfg.oauth = old.oauth; // ההרשאה הקבועה לא נערכת מהמסך
    if (req.body.config && req.body.config.pass === '••••••••') {
      // סיסמה שמורה לא עוברת לשרת אחר: אם הכתובת השתנתה צריך להקליד אותה מחדש
      if ((req.body.config.host && req.body.config.host !== old.host) || (req.body.config.user && req.body.config.user !== old.user)) throw L.httpErr(400, 'שינית שרת או משתמש — צריך להקליד את הסיסמה מחדש');
      cfg.pass = old.pass;
    }
    db.prepare('UPDATE connections SET name = ?, config = ?, active = ? WHERE id = ?').run(req.body.name || c.name, JSON.stringify(SEC.sealCfg(cfg)), req.body.active === undefined ? c.active : (req.body.active ? 1 : 0), c.id);
    return { ok: true };
  }));
  app.delete('/api/connections/:id', h((req) => { adminOnly(req); db.prepare('DELETE FROM connections WHERE id = ?').run(req.params.id); return { ok: true }; }));
  app.post('/api/connections/:id/test', h(async (req) => {
    const c = db.prepare('SELECT * FROM connections WHERE id = ?').get(req.params.id); if (!c) throw L.httpErr(404, 'לא נמצא');
    try { return { ok: true, folders: await MAIL.test(c) }; } catch (e) { throw L.httpErr(400, 'החיבור נכשל: ' + (e.responseText || e.message)); }
  }));
  app.post('/api/connections/:id/sync', h(async (req) => {
    const c = db.prepare('SELECT * FROM connections WHERE id = ?').get(req.params.id); if (!c) throw L.httpErr(404, 'לא נמצא');
    try { const r = await MAIL.sync(db, FILES, c); IN.extractPending(db, FILES, AI).catch(() => { }); return r; }
    catch (e) { db.prepare(`UPDATE connections SET last_run = datetime('now'), last_status = ? WHERE id = ?`).run('שגיאה: ' + e.message, c.id); throw L.httpErr(400, 'הבדיקה נכשלה: ' + (e.responseText || e.message)); }
  }));
  app.get('/api/folders', h(() => { let r = null; try { r = FOLD.ensure(db); } catch (e) { r = FOLD.root(); } const last = getSetting('folders_last'); return { root: r, last: last ? { at: last.split('|')[0], text: last.split('|').slice(1).join('|') } : null, canOpen: process.platform === 'win32' }; }));
  app.post('/api/folders/scan', h(() => { const r = FOLD.scan(db, FILES); IN.extractPending(db, FILES, AI).catch(() => { }); return r; }));
  app.post('/api/folders/open', h(() => {
    if (process.platform !== 'win32') throw L.httpErr(400, 'זמין רק במחשב Windows');
    const r = FOLD.ensure(db); require('child_process').spawn('explorer.exe', [r], { detached: true, stdio: 'ignore' }).unref(); return { ok: true };
  }));
  app.put('/api/settings/ai', h((req) => { adminOnly(req); setSetting('anthropic_api_key', SEC.enc(String(req.body.key || '').trim())); return { enabled: AI.enabled() }; }));

  // סנכרון אוטומטי כל 10 דקות (רק כשהשרת רץ באמת)
  app.startScheduler = () => {
    const tick = async () => {
      for (const c of db.prepare(`SELECT * FROM connections WHERE type = 'imap' AND active = 1`).all()) {
        if (JSON.parse(c.config || '{}').archive_only) continue;
        try { await MAIL.sync(db, FILES, c); } catch (e) { db.prepare(`UPDATE connections SET last_run = datetime('now'), last_status = ? WHERE id = ?`).run('שגיאה: ' + e.message, c.id); }
      }
      try { await IN.extractPending(db, FILES, AI); } catch { }
    };
    setTimeout(tick, 15000); setInterval(tick, 10 * 60 * 1000);
    OS.schedule(db, FILES);
    setInterval(() => ITA.retryPending(db).catch(() => { }), 20 * 60e3);
    KB.schedule(db);
    // משימות יומיות: חשבוניות חוזרות, תזכורות תשלום, חבילה לרו"ח — פעם ביום ב-08:00 לפי שעון ישראל
    let lastDay = null;
    // מרכז לקוחות: דופק, בקשות שלא הגיעו, תשובות ומתגים — אחרי ההפעלה וכל 3 שעות
    { const hs = () => require('./src/hub').sync(db, process.env.PUBLIC_URL || getSetting('public_base') || '').catch(() => { }); setTimeout(hs, 20000); setInterval(hs, 3 * 3600e3); }
    setInterval(() => { const now = new Date(Date.now() + 2 * 3600e3); const day = now.toISOString().slice(0, 10); if (now.getUTCHours() >= 8 && day !== lastDay) { lastDay = day; app.salesDaily(); }
      // סיכום שבועי: יום ראשון בבוקר, פעם אחת (נשמר — גם אחרי הפעלה מחדש)
      try { if (getSetting('weekly_summary') !== '0' && require('./src/weekly').due(now, getSetting('weekly_last'))) { setSetting('weekly_last', day); app.sendWeekly().catch(() => { }); } } catch { }
    }, 15 * 60 * 1000);
    // תיקיית הקליטה נבדקת כל 2 דקות
    const ftick = () => { try { const r = FOLD.scan(db, FILES); if (r.documents) IN.extractPending(db, FILES, AI).catch(() => { }); } catch { } };
    if (process.env.HESHBON_BASE) { setTimeout(ftick, 5000); setInterval(ftick, 2 * 60 * 1000); }
  };

  // ---------- עדכון אוטומטי ----------
  app.get('/api/update', h(async () => {
    if (!process.env.HESHBON_BASE) return { current: require('./package.json').version, available: false };
    try { return await require('./updater').check(process.env.HESHBON_BASE); }
    catch (e) { return { current: require('./package.json').version, available: false, offline: true }; }
  }));
  app.post('/api/update', h(async (req) => {
    adminOnly(req);
    const base = process.env.HESHBON_BASE;
    if (!base) throw L.httpErr(400, 'עדכון אוטומטי זמין רק בהתקנה במחשב');
    const v = await require('./updater').stage(base);
    // מפעיל מחדש: המפעיל יחליף את הגרסה ויעלה את התוכנה בלי לפתוח חלון נוסף
    const { spawn } = require('child_process');
    const vbs = require('path').join(base, 'Heshbon.vbs');
    spawn(process.env.WINDIR ? require('path').join(process.env.WINDIR, 'System32', 'wscript.exe') : 'wscript', [vbs, '/restart'], { detached: true, stdio: 'ignore' }).unref();
    setTimeout(() => process.exit(0), 400);
    return { ok: true, version: v };
  }));
  app.post('/api/c/:cid/documents/extract', upload.single('file'), async (req, res) => {
    try {
      const c = cid(req); if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
      const accounts = db.prepare('SELECT * FROM accounts WHERE company_id = ? AND active = 1').all(c);
      res.json(await AI.extractInvoice(req.file.buffer, req.file.mimetype, accounts));
    } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  app.get('/api/c/:cid/documents/next-number/:kind', h((req) => ({ next: D.nextNumber(db, cid(req), req.params.kind) })));
  app.post('/api/c/:cid/documents/sequence', h((req) => { adminOnly(req); D.setSequence(db, cid(req), req.body.kind, req.body.next); return { ok: true }; }));
  app.get('/api/c/:cid/documents/:id', h((req) => { const d = D.getDocument(db, cid(req), Number(req.params.id)); if (!d) throw L.httpErr(404, 'לא נמצא'); return d; }));
  app.post('/api/c/:cid/documents', upload.single('file'), h((req) => {
    const c = cid(req);
    let body = req.body;
    if (typeof body.payload === 'string') body = JSON.parse(body.payload);
    if (req.file) {
      const safe = `${c}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(req.file.originalname || '').slice(0, 8)}`;
      fs.writeFileSync(path.join(FILES, safe), req.file.buffer);
      body.file_name = safe;
    }
    const r = D.createDocument(db, c, body);
    try { S.fillDueDate(db, r.id); } catch { }
    // חשבוניות ישראל: אם החברה מחוברת והחשבונית חייבת — מבקשים מספר הקצאה מיד
    if (ITA.TYPE[body.kind] && !body.allocation_number) {
      return ITA.request(db, r.id, { user: req.user.name }).then(a => {
        if (a.allocation) { r.allocation_number = a.allocation; r.warnings = (r.warnings || []).filter(w => !/מספר הקצאה/.test(w)); }
        else if (a.error) r.warnings = [...(r.warnings || []).filter(w => !/מספר הקצאה/.test(w)), `לא התקבל מספר הקצאה מרשות המסים: ${a.error}. ננסה שוב אוטומטית; אפשר גם מתוך החשבונית.`];
        return r;
      });
    }
    return r;
  }));
  app.post('/api/c/:cid/documents/:id/allocation/request', h(async (req) => {
    const d = db.prepare('SELECT id FROM documents WHERE id = ? AND company_id = ?').get(req.params.id, cid(req)); if (!d) throw L.httpErr(404, 'לא נמצא');
    const a = await ITA.request(db, d.id, { user: req.user.name, force: true });
    if (a.error) throw L.httpErr(400, a.error); if (a.skipped) throw L.httpErr(400, 'החברה לא מחוברת לרשות המסים'); DB.audit(db, cid(req), 'ita.request', { document_id: d.id, allocation: a.allocation }); return a;
  }));
  app.get('/api/c/:cid/ita', h((req) => ITA.status(db, cid(req))));
  app.post('/api/c/:cid/ita/start', h((req) => { adminOnly(req); return { url: ITA.startUrl(cid(req), reqBase(req), req.user) }; }));
  app.delete('/api/c/:cid/ita', h((req) => { adminOnly(req); ITA.disconnect(db, cid(req)); DB.audit(db, cid(req), 'ita.disconnect', {}); return { ok: true }; }));
  app.put('/api/c/:cid/documents/:id/allocation', h((req) => {
    db.prepare('UPDATE documents SET allocation_number = ? WHERE id = ? AND company_id = ?').run(req.body.allocation_number || null, req.params.id, cid(req)); return { ok: true };
  }));
  app.post('/api/c/:cid/documents/:id/cancel-receipt', h((req) => D.cancelReceipt(db, cid(req), Number(req.params.id), req.body.reason)));
  app.post('/api/c/:cid/opening', h((req) => { adminOnly(req); return D.openingBalances(db, cid(req), req.body); }));
  app.get('/api/c/:cid/opening', h((req) => ({ done: db.prepare(`SELECT COUNT(*) n FROM journal_entries WHERE company_id = ? AND source = 'opening'`).get(cid(req)).n > 0,
    banks: db.prepare('SELECT id, name FROM bank_accounts WHERE company_id = ? AND active = 1 ORDER BY id').all(cid(req)) })));
  app.delete('/api/c/:cid/documents/:id', h((req) => { D.cancelDocument(db, cid(req), Number(req.params.id)); return { ok: true }; }));
  app.get('/api/c/:cid/documents/:id/file', (req, res) => {
    try {
      const d = db.prepare('SELECT file_name FROM documents WHERE id = ? AND company_id = ?').get(req.params.id, cid(req));
      if (!d || !d.file_name) return res.status(404).send('אין קובץ');
      res.sendFile(path.join(FILES, path.basename(d.file_name)));
    } catch (e) { res.status(e.status || 500).send(e.message); }
  });

  // ---------- בנק ואשראי ----------
  app.get('/api/c/:cid/bank-accounts', h((req) => db.prepare('SELECT * FROM bank_accounts WHERE company_id = ? ORDER BY kind, name').all(cid(req))
    .map(b => ({ ...b, balance: L.balanceOf(db, b.account_id), pending: db.prepare(`SELECT COUNT(*) AS n FROM bank_txns WHERE bank_account_id = ? AND status = 'new'`).get(b.id).n }))));
  app.post('/api/c/:cid/bank-accounts', h((req) => ({ id: B.createBankAccount(db, cid(req), req.body) })));
  app.post('/api/c/:cid/bank-accounts/:id/import', upload.single('file'), h((req) => {
    const c = cid(req);
    const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND company_id = ?').get(req.params.id, c);
    if (!ba) throw L.httpErr(404, 'חשבון לא נמצא');
    if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const mapping = req.body.mapping ? JSON.parse(req.body.mapping) : null;
    const parsed = B.parseStatement(req.file.buffer, req.file.originalname, ba.kind, mapping);
    const r = B.importStatement(db, ba.id, parsed, `${Date.now()}`);
    return { ...r, found: parsed.rows.length, headers: parsed.headers };
  }));
  app.get('/api/c/:cid/bank-accounts/:id/reconcile', h((req) => B.reconciliation(db, Number(req.params.id))));
  app.post('/api/c/:cid/bank-accounts/:id/opening', h((req) => ({ id: B.postOpening(db, cid(req), Number(req.params.id), req.body.date, Math.round(Number(req.body.amount))) })));
  app.get('/api/c/:cid/bank/txns', h((req) => B.listTxns(db, cid(req), req.query)));
  app.post('/api/c/:cid/bank/txns/:id/post', h((req) => ({ entry_id: B.postTxn(db, cid(req), Number(req.params.id), req.body) })));
  app.post('/api/c/:cid/bank/txns/:id/unpost', h((req) => { B.unpostTxn(db, cid(req), Number(req.params.id)); return { ok: true }; }));
  app.post('/api/c/:cid/bank/txns/:id/ignore', h((req) => { B.ignoreTxn(db, cid(req), Number(req.params.id), req.body.ignore !== false); return { ok: true }; }));
  app.post('/api/c/:cid/bank/auto', h((req) => B.autoPost(db, cid(req), req.body)));
  app.get('/api/c/:cid/rules', h((req) => db.prepare('SELECT r.*, a.code, a.name AS account_name FROM rules r JOIN accounts a ON a.id = r.account_id WHERE r.company_id = ? ORDER BY pattern').all(cid(req))));
  app.post('/api/c/:cid/rules', h((req) => {
    const b = req.body; const r = db.prepare('INSERT INTO rules(company_id, pattern, account_id, vat_pct, description) VALUES (?,?,?,?,?)').run(cid(req), b.pattern, b.account_id, Number(b.vat_pct || 0), b.description || null);
    return { id: Number(r.lastInsertRowid) };
  }));
  app.delete('/api/c/:cid/rules/:id', h((req) => { db.prepare('DELETE FROM rules WHERE id = ? AND company_id = ?').run(req.params.id, cid(req)); return { ok: true }; }));

  // ---------- מע"מ ומקדמות ----------
  app.get('/api/c/:cid/vat/:ym', h((req) => T.vatReport(db, cid(req), req.params.ym)));
  app.post('/api/c/:cid/vat/:ym/close', h((req) => T.closeVat(db, cid(req), req.params.ym, req.body)));
  app.get('/api/c/:cid/advance/:ym', h((req) => T.advanceReport(db, cid(req), req.params.ym)));
  app.post('/api/c/:cid/advance/:ym/close', h((req) => T.closeAdvance(db, cid(req), req.params.ym, req.body)));
  app.get('/api/c/:cid/filings', h((req) => db.prepare('SELECT * FROM filings WHERE company_id = ? ORDER BY period DESC, kind').all(cid(req))));
  app.post('/api/c/:cid/filings/status', h((req) => { T.setFilingStatus(db, cid(req), req.body.kind, req.body.period, req.body.status, req.body); return { ok: true }; }));
  app.post('/api/c/:cid/filings/reopen', h((req) => { T.reopenFiling(db, cid(req), req.body.kind, req.body.period); return { ok: true }; }));

  // ---------- עובדים ושכר ----------
  const empFields = ['name', 'id_number', 'start_date', 'end_date', 'position', 'base_salary', 'credit_points', 'pension_employee_pct', 'pension_employer_pct',
    'severance_pct', 'study_employee_pct', 'study_employer_pct', 'car_value', 'bank_details', 'active', 'notes',
    'pay_type', 'hourly_rate', 'hours_per_month', 'travel_monthly', 'other_allowances', 'vacation_days', 'recuperation_days', 'pension_fund', 'study_fund', 'address', 'work_days', 'vacation_balance', 'sick_balance'];
  const empRow = (b) => {
    const o = {}; for (const f of empFields) o[f] = b[f] ?? null;
    o.base_salary = L.toAg(b.base_salary); o.car_value = L.toAg(b.car_value);
    o.hourly_rate = L.toAg(b.hourly_rate); o.travel_monthly = L.toAg(b.travel_monthly); o.other_allowances = L.toAg(b.other_allowances);
    o.pay_type = b.pay_type === 'hourly' ? 'hourly' : 'monthly';
    o.hours_per_month = b.hours_per_month === undefined || b.hours_per_month === '' || b.hours_per_month === null ? 182 : Number(b.hours_per_month);
    o.vacation_days = Number(b.vacation_days || 0); o.recuperation_days = Number(b.recuperation_days || 0);
    const DEF = { credit_points: 2.25, pension_employee_pct: 6, pension_employer_pct: 6.5, severance_pct: 6, study_employee_pct: 0, study_employer_pct: 0 };
    for (const f of Object.keys(DEF)) o[f] = b[f] === undefined || b[f] === null || b[f] === '' ? DEF[f] : Number(b[f]);
    o.active = b.active === false || b.active === 0 ? 0 : 1; return o;
  };
  app.get('/api/c/:cid/employees', h((req) => db.prepare('SELECT * FROM employees WHERE company_id = ? ORDER BY active DESC, name').all(cid(req))));
  const empCheck = (o) => {
    for (const [k, v] of Object.entries(o)) if (typeof v === 'number' && (!Number.isFinite(v) || v < 0)) throw L.httpErr(400, 'יש שדה מספרי לא תקין (ריק, טקסט או שלילי)');
    if (o.start_date && o.end_date && o.end_date < o.start_date) throw L.httpErr(400, 'תאריך סיום לפני תאריך התחלה');
  };
  app.post('/api/c/:cid/employees', h((req) => {
    const o = empRow(req.body); if (!o.name) throw L.httpErr(400, 'חובה שם עובד'); empCheck(o);
    const r = db.prepare(`INSERT INTO employees(company_id, ${empFields.join(',')}) VALUES (?, ${empFields.map(f => '@' + f).join(',')})`).run(cid(req), o);
    return { id: Number(r.lastInsertRowid) };
  }));
  app.put('/api/c/:cid/employees/:id', h((req) => {
    const cur = db.prepare('SELECT * FROM employees WHERE id = ? AND company_id = ?').get(req.params.id, cid(req)); if (!cur) throw L.httpErr(404, 'עובד לא נמצא');
    const curSh = { ...cur }; for (const k of ['base_salary', 'car_value', 'hourly_rate', 'travel_monthly', 'other_allowances']) curSh[k] = cur[k] == null ? null : cur[k] / 100;
    const o = empRow({ ...curSh, ...req.body }); if (!o.name) throw L.httpErr(400, 'חובה שם עובד'); empCheck(o);
    db.prepare(`UPDATE employees SET ${empFields.map(f => `${f} = @${f}`).join(',')} WHERE id = @id AND company_id = @cid`).run({ ...o, id: Number(req.params.id), cid: cid(req) });
    return { ok: true };
  }));
  // העלאת הסכם העסקה: נשמר, והתנאים נקראים אוטומטית (אם יש מפתח AI) — המשתמש מאשר לפני שמחילים
  app.post('/api/c/:cid/employees/:id/agreement', upload.single('file'), h(async (req) => {
    const c = cid(req); const emp = db.prepare('SELECT * FROM employees WHERE id = ? AND company_id = ?').get(req.params.id, c);
    if (!emp) throw L.httpErr(404, 'עובד לא נמצא'); if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const safe = `agreement-${c}-${emp.id}-${Date.now()}${path.extname(Buffer.from(req.file.originalname, 'latin1').toString('utf8')).slice(0, 8).toLowerCase()}`;
    fs.writeFileSync(path.join(FILES, safe), req.file.buffer);
    db.prepare('UPDATE employees SET agreement_file = ? WHERE id = ?').run(safe, emp.id);
    DB.audit(db, c, 'employee.agreement', { employee: emp.name });
    if (!AI.enabled()) return { saved: true, terms: null };
    const terms = await AI.extractAgreement(req.file.buffer, req.file.mimetype);
    if (terms && terms.summary) db.prepare('UPDATE employees SET agreement_summary = ? WHERE id = ?').run(terms.summary, emp.id);
    return { saved: true, terms };
  }));
  app.get('/api/c/:cid/employees/:id/agreement', (req, res) => {
    try { const e = db.prepare('SELECT agreement_file FROM employees WHERE id = ? AND company_id = ?').get(req.params.id, cid(req));
      if (!e || !e.agreement_file) return res.status(404).send('אין הסכם'); res.sendFile(path.join(FILES, path.basename(e.agreement_file))); }
    catch (e) { res.status(e.status || 500).send(e.message); }
  });
  // הפקדות לקופות לחודש: לפי קופה
  app.get('/api/c/:cid/pension/:period', h((req) => P.pensionReport(db, cid(req), req.params.period)));

  app.get('/api/c/:cid/payroll/:period', h((req) => P.getRun(db, cid(req), req.params.period) || { period: req.params.period, status: 'none', slips: [] }));
  app.post('/api/c/:cid/payroll/:period/prepare', h((req) => P.prepareRun(db, cid(req), req.params.period, req.body.overrides || {})));
  app.post('/api/c/:cid/payroll/:period/post', h((req) => P.postRun(db, cid(req), req.params.period)));
  app.post('/api/c/:cid/payroll/:period/unpost', h((req) => { P.unpostRun(db, cid(req), req.params.period); return { ok: true }; }));
  app.get('/api/c/:cid/payroll/:period/102', h((req) => P.report102(db, cid(req), req.params.period)));
  app.get('/api/c/:cid/payroll-annual/:year', h((req) => P.annualSummary(db, cid(req), req.params.year)));

  // ---------- ייבוא מבנה אחיד ----------
  app.post('/api/c/:cid/import/bkmv', upload.single('file'), h((req) => {
    if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    return K.importInto(db, cid(req), req.file.buffer, { mode: req.body.mode || 'full', cutoff: req.body.cutoff || null, from: req.body.from || null, parties: req.body.parties === '1' });
  }));
  app.post('/api/import/bkmv-preview', upload.single('file'), h((req) => {
    if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const p = K.parse(req.file.buffer);
    const dates = p.entries.map(e => e[0].date).concat(p.docs.map(d => d.date)).filter(Boolean).sort();
    return { vatId: p.header && p.header.vatId, accounts: p.accounts.length, entries: p.entries.length, moves: p.moveCount, from: dates[0], to: dates[dates.length - 1],
      docs: p.docs.length, items: p.items.length, customers: p.accounts.filter(a => MG.isCustomerGroup(a.group)).length, suppliers: p.accounts.filter(a => MG.isSupplierGroup(a.group)).length };
  }));

  // ---------- מעבר מתוכנה קודמת (אקסל/CSV): לקוחות, ספקים, פריטים, יתרות פתיחה, מסמכים פתוחים ----------
  app.get('/api/migrate/meta', h(() => ({ sources: MG.SOURCES, types: MG.TYPES, fields: MG.FIELDS })));
  const fileName = (f) => Buffer.from(f.originalname || '', 'latin1').toString('utf8');
  const mgOpts = (req) => {
    let o = {}; try { o = JSON.parse(req.body.opts || '{}'); } catch { throw L.httpErr(400, 'בקשה לא תקינה'); }
    if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const sheets = MG.read(req.file.buffer, fileName(req.file)); const sh = sheets[Number(o.sheet) || 0] || sheets[0];
    return { type: o.type, map: o.map || {}, date: o.date || null, side: o.side === 'supplier' ? 'supplier' : 'customer', source: MG.SOURCES[o.source] ? o.source : 'other', rows: sh.rows, file: fileName(req.file) };
  };
  app.post('/api/c/:cid/migrate/read', upload.single('file'), h((req) => {
    cid(req); if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const name = fileName(req.file);
    return { sheets: MG.read(req.file.buffer, name).map(s => { const type = MG.guessType(s.headers, name); return { name: s.name, headers: s.headers, count: s.rows.length, rows: s.rows.slice(0, 8), type, map: MG.autoMap(type, s.headers) }; }) };
  }));
  app.post('/api/c/:cid/migrate/map', h((req) => { cid(req); return { map: MG.autoMap(req.body.type, req.body.headers || []) }; }));
  app.post('/api/c/:cid/migrate/preview', upload.single('file'), h((req) => { const c = cid(req); return MG.preview(db, c, mgOpts(req)); }));
  app.post('/api/c/:cid/migrate/run', upload.single('file'), h((req) => { const c = cid(req); adminOnly(req); return MG.run(db, c, mgOpts(req)); }));
  // פריטים / מחירון של החברה
  app.get('/api/c/:cid/items', h((req) => MG.listItems(db, cid(req), req.query.q)));
  app.post('/api/c/:cid/items', h((req) => MG.saveItem(db, cid(req), req.body)));
  app.put('/api/c/:cid/items/:id', h((req) => MG.saveItem(db, cid(req), { ...req.body, id: Number(req.params.id) })));
  app.delete('/api/c/:cid/items/:id', h((req) => { MG.deleteItem(db, cid(req), Number(req.params.id)); return { ok: true }; }));

  // ---------- מועדים ותזכורות ----------
  app.get('/api/deadlines', h((req) => {
    const rate = Number(getSetting('late_interest_rate') || 6);
    return T.deadlines(db, { monthsBack: Number(req.query.months || 6) }).filter(d => !d.company_id || canSee(req, d.company_id)).map(d => d.overdue && d.amount > 0 ? { ...d, late: SV.lateCost(d.amount, d.due_date, rate) } : d);
  }));
  app.post('/api/reminders', h((req) => {
    const b = req.body; const r = db.prepare('INSERT INTO reminders(company_id, title, due_date, notes) VALUES (?,?,?,?)').run(b.company_id || null, b.title, b.due_date || null, b.notes || null);
    return { id: Number(r.lastInsertRowid) };
  }));
  app.post('/api/reminders/:id/done', h((req) => { db.prepare('UPDATE reminders SET done = 1 WHERE id = ?').run(req.params.id); return { ok: true }; }));

  // ---------- הגדרות מס וגיבוי ----------
  app.get('/api/taxparams/:year', h((req) => taxparams.get(db, Number(req.params.year))));
  app.put('/api/taxparams/:year', h((req) => { adminOnly(req); taxparams.save(db, Number(req.params.year), req.body); return { ok: true }; }));
  app.get('/api/audit', h((req) => adminOnly(req) || db.prepare('SELECT a.*, c.name AS company FROM audit_log a LEFT JOIN companies c ON c.id = a.company_id ORDER BY a.id DESC LIMIT 300').all()));
  // מאגר המס ו"שאל שאלת מס"
  app.post('/api/kb/ask', h(async (req) => KB.ask(db, AI, req.body.question, { user: req.user.name })));
  app.get('/api/kb/questions', h((req) => db.prepare(`SELECT id, user_name, question, answer, sources, ok, at FROM kb_questions ${req.user.role === 'admin' ? '' : 'WHERE user_name = ?'} ORDER BY id DESC LIMIT 30`).all(...(req.user.role === 'admin' ? [] : [req.user.name])).map(q => ({ ...q, sources: JSON.parse(q.sources || '[]') }))));
  app.get('/api/kb/docs', h(() => KB.docs(db)));
  app.get('/api/kb/search', h((req) => KB.search(db, String(req.query.q || ''), 10).map(r => ({ ...r, text: r.text.slice(0, 500) }))));
  app.post('/api/kb/docs', h(async (req) => {
    adminOnly(req); const url = String(req.body.url || '').trim();
    if (!/^https:\/\/[^\s]+$/.test(url)) throw L.httpErr(400, 'צריך קישור מלא שמתחיל ב-https://');
    const r = await KB.ingestUrl(db, { url, title: req.body.title || null, area: req.body.area || null, added_by: req.user.name }); if (r.error) throw L.httpErr(400, r.error); return r;
  }));
  app.post('/api/kb/docs/upload', upload.single('file'), h(async (req) => {
    adminOnly(req); if (!req.file) throw L.httpErr(400, 'לא נבחר קובץ');
    const r = await KB.ingestBuffer(db, { title: String(req.body.title || req.file.originalname || 'מסמך').trim(), area: req.body.area || null, url: req.body.url || null, buf: req.file.buffer, mime: req.file.mimetype, added_by: req.user.name });
    if (r.error) throw L.httpErr(400, r.error); return r;
  }));
  app.delete('/api/kb/docs/:id', h((req) => { adminOnly(req); KB.removeDoc(db, Number(req.params.id)); return { ok: true }; }));
  app.post('/api/kb/refresh', h((req) => { adminOnly(req); KB.refreshAll(db).catch(() => { }); return { started: true }; }));
  app.get('/api/kb/eval', h(async (req) => { adminOnly(req); return KB.evalSearch(db, Number(req.query.k) || 8, req.query.kw === '1' ? AI : null); }));

  // גיבוי מחוץ לשרת (Google Drive)
  app.get('/api/offsite', h((req) => { adminOnly(req); return { ...OS.status(db), available: !!OA.enabled().google }; }));
  app.post('/api/offsite/start', h((req) => { adminOnly(req); return { url: OA.startUrl('google', reqBase(req), { user_id: req.user.id, purpose: 'drive' }) }; }));
  app.post('/api/offsite/run', h(async (req) => { adminOnly(req); const r = await OS.run(db, FILES).catch(e => { throw Object.assign(e, { status: 400 }); }); DB.audit(db, null, 'backup.run', { size: r.size, files: r.files }); return r; }));
  app.delete('/api/offsite', h((req) => { adminOnly(req); OS.disconnect(db); DB.audit(db, null, 'backup.off', {}); return { ok: true }; }));
  app.get('/api/backup', (req, res) => {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'רק מנהל יכול להוריד גיבוי' });
    const file = path.join(require('os').tmpdir(), `heshbon-backup-${Date.now()}.db`);
    db.backup(file).then(() => res.download(file, `heshbon-backup-${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())}.db`, () => fs.unlink(file, () => {})))
      .catch(e => res.status(500).send(e.message));
  });

  app.use(express.static(path.join(__dirname, 'public'), { etag: true, lastModified: true, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
  return app;
}

// גיבוי אוטומטי: בהפעלה ופעם ביום, שומר עד 30 עותקים בתיקיית backups (או BACKUP_DIR)
function autoBackup(db) {
  const dir = process.env.BACKUP_DIR || (process.env.DB_FILE ? path.join(path.dirname(path.resolve(process.env.DB_FILE)), 'backups') : path.join(__dirname, 'backups'));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `heshbon-${new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())}.db`);
  db.backup(file).then(() => {
    const old = fs.readdirSync(dir).filter(f => /^heshbon-.*\.db$/.test(f)).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 30))) fs.unlinkSync(path.join(dir, f));
  }).catch(e => console.error('גיבוי נכשל:', e.message));
}

if (require.main === module) {
  const dbFile = process.env.DB_FILE || path.join(__dirname, 'data', 'heshbon.db');
  if (fs.existsSync(dbFile + '.restore')) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(dbFile + ext)) fs.renameSync(dbFile + ext, `${dbFile}.before-restore-${stamp}${ext}`);
    fs.renameSync(dbFile + '.restore', dbFile);
    console.log('שוחזר מסד נתונים מגיבוי');
  }
  const db = DB.open();
  autoBackup(db); setInterval(() => autoBackup(db), 24 * 3600 * 1000);
  const port = Number(process.env.PORT || 3000);
  const appInst = createApp(db); appInst.startScheduler(); appInst.startWhatsApp();
  appInst.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`הנהלת חשבונות פועלת: http://localhost:${port}`));
}

module.exports = { createApp };
