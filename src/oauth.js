// חיבור תיבת מייל בלחיצה ("התחבר עם Google / Outlook") — OAuth2 במקום סיסמת אפליקציה.
// מפתחות האפליקציה מוגדרים בשרת (משתני סביבה), לא אצל הלקוח:
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET — Google Cloud ← Google Auth Platform ← Clients (Web application)
//   MS_CLIENT_ID, MS_CLIENT_SECRET — Microsoft Entra ← App registrations
// כתובת החזרה שיש לרשום אצל הספק: <כתובת ההתקנה>/oauth/google/callback (או /oauth/microsoft/callback)
// IMAP ו-SMTP מתחברים עם XOAUTH2 (imapflow: auth.accessToken; nodemailer: type OAuth2).
const crypto = require('crypto');

const PROVIDERS = {
  google: {
    id: () => process.env.GOOGLE_CLIENT_ID, secret: () => process.env.GOOGLE_CLIENT_SECRET,
    auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    scope: 'https://mail.google.com/ openid email', extra: { access_type: 'offline', prompt: 'consent' },
    mail: 'gmail', imap: 'imap.gmail.com', smtp: { host: 'smtp.gmail.com', port: 465, secure: true },
  },
  microsoft: {
    id: () => process.env.MS_CLIENT_ID, secret: () => process.env.MS_CLIENT_SECRET,
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email', extra: { prompt: 'select_account' },
    mail: 'outlook', imap: 'outlook.office365.com', smtp: { host: 'smtp.office365.com', port: 587, secure: false },
  },
};

// גיבוי ל-Google Drive: גישה רק לקבצים שהתוכנה עצמה יוצרת (drive.file), לא לשאר הדרייב
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file openid email';

let DB = null;
const pending = new Map(); // state → { user_id, company_id, created }
const cache = new Map();   // connection id → { token, exp }

function init(db) { DB = db; }
function enabled() { return Object.fromEntries(Object.entries(PROVIDERS).map(([k, p]) => [k, !!(p.id() && p.secret())])); }
const redirectUri = (base, provider) => `${base.replace(/\/$/, '')}/oauth/${provider}/callback`;

function startUrl(provider, base, { user_id, company_id, purpose } = {}) {
  const p = PROVIDERS[provider]; if (!p || !p.id()) throw Object.assign(new Error('החיבור בלחיצה עוד לא הופעל בשרת הזה'), { status: 400 });
  if (purpose === 'drive' && provider !== 'google') throw Object.assign(new Error('גיבוי חיצוני זמין כרגע רק ל-Google Drive'), { status: 400 });
  const state = crypto.randomBytes(18).toString('hex');
  pending.set(state, { user_id, company_id: company_id || null, base, purpose: purpose || 'mail', created: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.created > 15 * 60e3) pending.delete(k);
  const q = new URLSearchParams({ client_id: p.id(), redirect_uri: redirectUri(base, provider), response_type: 'code', scope: purpose === 'drive' ? DRIVE_SCOPE : p.scope, state, ...p.extra });
  return `${p.auth}?${q}`;
}

async function tokenCall(p, body) {
  const r = await fetch(p.token, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: p.id(), client_secret: p.secret(), ...body }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Object.assign(new Error(j.error_description || j.error || `שגיאה ${r.status} מול ספק המייל`), { status: 400 });
  return j;
}

// מה-id_token לוקחים את כתובת המייל (התקבל ישירות מהספק בחיבור מוצפן, לכן אין צורך לאמת חתימה כאן)
function emailFrom(idToken) {
  try { const p = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString()); return p.email || p.preferred_username || p.upn || null; } catch { return null; }
}

// החזרה מהספק: מחליפים קוד בטוקן ושומרים חיבור מייל
async function callback(db, provider, { code, state, error }) {
  const p = PROVIDERS[provider]; const st = pending.get(state); pending.delete(state);
  const purpose = st?.purpose || 'mail';
  const fail = (m) => Object.assign(new Error(m), { status: 400, purpose });
  if (error) throw fail(error === 'access_denied' ? 'החיבור בוטל' : error);
  if (!p || !st) throw fail('הקישור פג — מתחילים שוב');
  const t = await tokenCall(p, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(st.base, provider) }).catch(e => { e.purpose = purpose; throw e; });
  if (!t.refresh_token) throw fail('הספק לא החזיר הרשאה קבועה. מנתקים את "קולמוס" בהגדרות החשבון ומתחברים שוב.');
  const email = emailFrom(t.id_token);
  if (!email) throw fail('לא התקבלה כתובת המייל מהספק');
  if (purpose === 'drive') {
    if (!String(t.scope || '').includes('drive.file')) throw fail('לא סומנה ההרשאה לשמור קבצים בדרייב. מתחברים שוב ומסמנים אותה.');
    return { purpose, email, base: st.base, refresh_token: t.refresh_token };
  }
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
  const cur = db.prepare(`SELECT * FROM connections WHERE type = 'imap' AND json_extract(config, '$.user') = ?`).get(email);
  const base = cur ? JSON.parse(cur.config || '{}') : { folder: 'INBOX', since, company_id: st.company_id };
  const cfg = { ...base, provider: p.mail, host: p.imap, port: 993, user: email, pass: undefined, oauth: { provider, refresh_token: t.refresh_token } };
  let id; const sealed = JSON.stringify(require('./secure').sealCfg(cfg));
  if (cur) { db.prepare('UPDATE connections SET config = ?, active = 1 WHERE id = ?').run(sealed, cur.id); id = cur.id; }
  else id = Number(db.prepare(`INSERT INTO connections(type, name, config) VALUES ('imap', ?, ?)`).run(email, sealed).lastInsertRowid);
  cache.set(id, { token: t.access_token, exp: Date.now() + (Number(t.expires_in || 3000) - 120) * 1000 });
  return { id, email };
}

// טוקן גישה בתוקף לחיבור (מתחדש לבד)
async function accessToken(connId, oauth) {
  const c = cache.get(connId); if (c && c.exp > Date.now()) return c.token;
  const p = PROVIDERS[oauth.provider]; if (!p || !p.id()) throw new Error('החיבור בלחיצה לא מוגדר בשרת');
  const t = await tokenCall(p, { grant_type: 'refresh_token', refresh_token: oauth.refresh_token, scope: p.scope });
  cache.set(connId, { token: t.access_token, exp: Date.now() + (Number(t.expires_in || 3000) - 120) * 1000 });
  // מיקרוסופט מחליפה את ההרשאה הקבועה בכל חידוש — שומרים את החדשה
  if (t.refresh_token && t.refresh_token !== oauth.refresh_token && DB) {
    const row = DB.prepare('SELECT config FROM connections WHERE id = ?').get(connId);
    if (row) { const cfg = JSON.parse(row.config || '{}'); cfg.oauth = { ...cfg.oauth, refresh_token: t.refresh_token }; DB.prepare('UPDATE connections SET config = ? WHERE id = ?').run(JSON.stringify(require('./secure').sealCfg(cfg)), connId); }
  }
  return t.access_token;
}

// טוקן גישה לדרייב מהרשאה קבועה
async function driveToken(refresh_token) {
  const c = cache.get('drive'); if (c && c.rt === refresh_token && c.exp > Date.now()) return c.token;
  const t = await tokenCall(PROVIDERS.google, { grant_type: 'refresh_token', refresh_token });
  cache.set('drive', { rt: refresh_token, token: t.access_token, exp: Date.now() + (Number(t.expires_in || 3000) - 120) * 1000 });
  return t.access_token;
}

module.exports = { PROVIDERS, DRIVE_SCOPE, init, enabled, startUrl, callback, accessToken, driveToken, redirectUri };
