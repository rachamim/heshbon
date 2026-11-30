// חשבוניות ישראל — בקשת מספר הקצאה אוטומטית מרשות המסים (Open API של שע"ם).
// מקור המפרט: "מודל חשבוניות ישראל — תיאור ה-API's", מהדורה 2.0 / 7.2024 (gov.il, vat_software-houses-180724).
// תהליך החיבור לבית תוכנה: gov.il "connect-to-shaam" — רישום תוכנה, ORGANIZATION בפורטל המפתחים, APP עם Redirect, Client ID/Secret.
//
// הגדרה בשרת (משתני סביבה):
//   ITA_CLIENT_ID, ITA_CLIENT_SECRET   — מה-APP בפורטל המפתחים (sandbox או production, לפי ITA_ENV)
//   ITA_ENV                             — tsandbox (ברירת מחדל) | production
//   ITA_SOFTWARE_NUMBER                 — מספר רישום התוכנה; אם אין — ח.פ/ת.ז של יצרן התוכנה (סעיף 15 במפרט)
//   ITA_AUTH_URL / ITA_TOKEN_URL / ITA_APPROVAL_URL — לעקיפה, אם הכתובות בפורטל שונות מברירת המחדל.
//   ⚠ לבדיקה: כתובות ההזדהות (longtimetoken) לפי מקורות משניים — לאמת במדריך המשתמש בפורטל לפני production.
const crypto = require('crypto');

const env = () => (process.env.ITA_ENV === 'production' ? 'production' : 'tsandbox');
const URLS = () => ({
  auth: process.env.ITA_AUTH_URL || `https://openapi.taxes.gov.il/shaam/${env()}/longtimetoken/oauth2/authorize`,
  token: process.env.ITA_TOKEN_URL || `https://openapi.taxes.gov.il/shaam/${env()}/longtimetoken/oauth2/token`,
  approval: process.env.ITA_APPROVAL_URL || `https://ita-api.taxes.gov.il/shaam/${env()}/Invoices/v2/Approval`,
});
const enabled = () => !!(process.env.ITA_CLIENT_ID && process.env.ITA_CLIENT_SECRET);

// סוגי מסמכים (טבלה 2.5): 305 חשבונית מס, 320 חשבונית מס/קבלה — חייבים הקצאה. 330 זיכוי — לא.
const TYPE = { sale_invoice: 305, sale_invoice_receipt: 320 };

// סף לפי תאריך (חוק ההתייעלות, סעיף 38(ב) כפי שתוקן): 10,000 מ-1.1.2026, 5,000 מ-1.6.2026
const threshold = (date) => require('./documents').allocationThreshold(date);

const key = (cid) => `ita_${cid}`;
// ההרשאות מרשות המסים נשמרות מוצפנות (נספח אבטחת המידע)
const SEC = require('./secure');
const get = (db, cid) => SEC.decJson((db.prepare('SELECT value FROM settings WHERE key = ?').get(key(cid)) || {}).value);
const save = (db, cid, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key(cid), SEC.encJson(v));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const err = (m, status = 400) => Object.assign(new Error(m), { status });

function ensure(db) {
  for (const [c, t] of [['alloc_status', 'TEXT'], ['alloc_error', 'TEXT'], ['alloc_raw', 'TEXT'], ['alloc_at', 'TEXT']]) {
    try { db.exec(`ALTER TABLE documents ADD COLUMN ${c} ${t}`); } catch { }
  }
}

// מה המסך רואה — בלי הטוקנים
function status(db, cid) {
  const s = get(db, cid);
  if (!s) return { enabled: enabled(), env: env(), connected: false };
  const daysLeft = s.refresh_exp ? Math.floor((s.refresh_exp - Date.now()) / 864e5) : null;
  return { enabled: enabled(), env: env(), connected: true, by: s.by || null, connected_at: s.connected_at, days_left: daysLeft, expired: daysLeft != null && daysLeft < 0 };
}

const pending = new Map();
function startUrl(cid, base, user) {
  if (!enabled()) throw err('החיבור לרשות המסים עוד לא הופעל בשרת (חסרים מפתחות הפורטל)');
  const state = crypto.randomBytes(18).toString('hex');
  pending.set(state, { cid, base, user: user?.name || user?.username || null, created: Date.now() });
  for (const [k, v] of pending) if (Date.now() - v.created > 15 * 60e3) pending.delete(k);
  const q = new URLSearchParams({ response_type: 'code', client_id: process.env.ITA_CLIENT_ID, redirect_uri: redirectUri(base), scope: 'scope', state });
  return `${URLS().auth}?${q}`;
}
const redirectUri = (base) => `${String(base).replace(/\/$/, '')}/oauth/ita/callback`;

async function tokenCall(body) {
  const basic = Buffer.from(`${process.env.ITA_CLIENT_ID}:${process.env.ITA_CLIENT_SECRET}`).toString('base64');
  const r = await fetch(URLS().token, { method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw err(j.error_description || j.error || j.moreInformation || `רשות המסים החזירה שגיאה ${r.status} בהזדהות`);
  return j;
}
const store = (db, cid, t, prev = {}) => save(db, cid, {
  ...prev, access_token: t.access_token, refresh_token: t.refresh_token || prev.refresh_token,
  exp: Date.now() + (Number(t.expires_in || 3600) - 60) * 1000,
  // ההרשאה הארוכה תקפה כ-3 חודשים (כך גם בתוכנות אחרות); אם רשות המסים מחזירה תוקף — לפיו
  refresh_exp: t.refresh_token_expires_in ? Date.now() + Number(t.refresh_token_expires_in) * 1000 : (prev.refresh_token && !t.refresh_token ? prev.refresh_exp : Date.now() + 90 * 864e5),
});

async function callback(db, { code, state, error, error_description }) {
  const st = pending.get(state); pending.delete(state);
  if (error) throw Object.assign(err(error === 'access_denied' ? 'החיבור בוטל' : (error_description || error)), { cid: st?.cid });
  if (!st) throw err('הקישור פג — מתחילים שוב מהגדרות ← פרטי החברה');
  const t = await tokenCall({ grant_type: 'authorization_code', code, redirect_uri: redirectUri(st.base) }).catch(e => { e.cid = st.cid; throw e; });
  store(db, st.cid, t, { by: st.user, connected_at: new Date().toISOString() });
  return { cid: st.cid };
}

async function accessToken(db, cid) {
  const s = get(db, cid); if (!s) throw err('החברה לא מחוברת לרשות המסים');
  if (s.access_token && s.exp > Date.now()) return s.access_token;
  if (!s.refresh_token) throw err('ההרשאה מרשות המסים פגה — מחברים שוב');
  try { const t = await tokenCall({ grant_type: 'refresh_token', refresh_token: s.refresh_token }); store(db, cid, t, s); return t.access_token; }
  catch (e) { throw err('ההרשאה מרשות המסים פגה — מחברים שוב (הגדרות ← פרטי החברה ← רשות המסים)'); }
}

function disconnect(db, cid) { db.prepare('DELETE FROM settings WHERE key = ?').run(key(cid)); }

// האם החשבונית חייבת מספר הקצאה (ארבעת התנאים בסעיף 1 במפרט): מעל הסף לפני מע"מ, מע"מ שאינו 0, לקוח עוסק מורשה, חשבונית מס
function eligible(doc) {
  if (!TYPE[doc.kind] || doc.status === 'cancelled' || doc.allocation_number) return false;
  if (!(doc.vat > 0)) return false;
  if (!/^\d{9}$/.test(String(doc.contact_tax_id || '').replace(/\D/g, '')) || !require('./ledger').validTaxId(doc.contact_tax_id)) return false;
  return doc.net / 100 > threshold(doc.date);
}

const n2 = (agorot) => Math.round(agorot) / 100;
function payload(doc, company, user) {
  const vatNo = String(company.vat_id || '').replace(/\D/g, '');
  const softNo = String(process.env.ITA_SOFTWARE_NUMBER || vatNo).replace(/\D/g, '');
  return {
    invoice_id: `${company.id}-${doc.id}`,
    invoice_type: TYPE[doc.kind],
    vat_number: Number(vatNo),
    user_name: String(user || company.name || 'קולמוס').slice(0, 25),
    invoice_reference_number: String(doc.number || doc.id).slice(0, 20),
    customer_vat_number: Number(String(doc.contact_tax_id).replace(/\D/g, '')),
    customer_name: String(doc.contact_name || '').slice(0, 25),
    invoice_date: doc.date,
    invoice_issuance_date: today(),
    accounting_software_number: Number(softNo),
    amount_before_discount: n2(doc.net),
    discount: 0,
    payment_amount: n2(doc.net),
    vat_amount: n2(doc.vat),
    payment_amount_including_vat: n2(doc.total),
  };
}

function errText(j) {
  const errs = j?.message?.errors || j?.errors || [];
  const map = { 431: 'מספר העוסק של הלקוח שגוי', 432: 'מספר העוסק של הלקוח שגוי', 434: 'תאריך החשבונית ישן מדי לבקשה', 435: 'תאריך החשבונית רחוק מדי בעתיד', 446: 'חסר שם המבקש', 460: 'רשות המסים לא אישרה את החשבונית', 461: 'יש חשבונית שלא אושרה וממתינה להחלטה', 462: 'יש חשבונית שלא אושרה' };
  const t = errs.map(x => map[x.code] || x.message || x.msg).filter(Boolean);
  return t.length ? t.join('; ') : (typeof j?.message === 'string' ? j.message : 'רשות המסים לא החזירה מספר הקצאה');
}

// בקשה לחשבונית אחת. לא זורקת — מחזירה { allocation } או { error }
async function request(db, docId, { user, force = false } = {}) {
  ensure(db);
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc) return { error: 'המסמך לא נמצא' };
  if (doc.allocation_number) return { allocation: doc.allocation_number };
  if (!TYPE[doc.kind]) return { error: 'מספר הקצאה ניתן רק לחשבונית מס או חשבונית מס/קבלה' };
  if (!force && !eligible(doc)) return { skipped: true };
  if (!get(db, doc.company_id)) return { skipped: true, reason: 'not_connected' };
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(doc.company_id);
  const fail = (m) => { db.prepare(`UPDATE documents SET alloc_status = 'error', alloc_error = ?, alloc_at = datetime('now') WHERE id = ?`).run(m, doc.id); return { error: m }; };
  if (!/^\d{9}$/.test(String(company.vat_id || '').replace(/\D/g, ''))) return fail('חסר ח.פ תקין של החברה');
  if (!/^\d{9}$/.test(String(doc.contact_tax_id || '').replace(/\D/g, ''))) return fail('חסר ח.פ / ע.מ של הלקוח');
  let token; try { token = await accessToken(db, doc.company_id); } catch (e) { return fail(e.message); }
  let r, j;
  try {
    r = await fetch(URLS().approval, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(payload(doc, company, user)), signal: AbortSignal.timeout(20000) });
    j = await r.json().catch(() => ({}));
  } catch (e) { return fail(`אין תשובה מרשות המסים (${e.name === 'TimeoutError' ? 'זמן ההמתנה עבר' : e.message})`); }
  if (r.status === 401) { const s = get(db, doc.company_id); if (s) save(db, doc.company_id, { ...s, exp: 0 }); return fail('ההרשאה מרשות המסים לא התקבלה — מחברים שוב'); }
  const conf = String(j.confirmation_number ?? j.Confirmation_number ?? '0');
  if (j.approved === true || (conf !== '0' && /^\d{9,}$/.test(conf))) {
    const short = conf.slice(-9); // מדפיסים את 9 הספרות הימניות
    db.prepare(`UPDATE documents SET allocation_number = ?, alloc_raw = ?, alloc_status = 'ok', alloc_error = NULL, alloc_at = datetime('now') WHERE id = ?`).run(short, conf, doc.id);
    return { allocation: short };
  }
  return fail(errText(j));
}

// חשבוניות שעוד מחכות (חיבור נפל, רשות המסים לא ענתה) — ניסיון חוזר, עד שבועיים מתאריך החשבונית
async function retryPending(db) {
  ensure(db);
  const since = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
  const rows = db.prepare(`SELECT * FROM documents WHERE kind IN ('sale_invoice','sale_invoice_receipt') AND allocation_number IS NULL AND status != 'cancelled' AND date >= ?
    AND (alloc_status IS NULL OR (alloc_status = 'error' AND alloc_at < datetime('now', '-1 hour')))`).all(since);
  let ok = 0;
  for (const d of rows) { if (!eligible(d) || !get(db, d.company_id)) continue; const r = await request(db, d.id); if (r.allocation) ok++; }
  return { ok };
}

module.exports = { enabled, env, URLS, ensure, status, startUrl, callback, disconnect, eligible, payload, request, retryPending, redirectUri, TYPE };
