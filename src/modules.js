// מודולים לחברה: תוכנות נוספות שמוצמדות לחברה לפי תחום הפעילות שלה (למשל "תכנון ותמחור מתכות").
// מנהל בוחר בהגדרות החברה אילו מודולים פעילים לה, וכפתור בתפריט פותח את המודול בלי להתחבר שוב.
// הכניסה למודול: אסימון חתום (Ed25519) שתקף דקה אחת. המודול מאמת אותו עם המפתח הציבורי של ההתקנה
// (GET /modules/pubkey), כך שאין סוד משותף שצריך להעתיק בין השרתים.
const crypto = require('crypto');

const CATALOG = {
  metal: { name: 'תכנון ותמחור מתכות', icon: '🛠️', url: () => process.env.MODULE_METAL_URL || 'https://metal.kolmus-ai.com', desc: 'תמחור מוצרים, הצעות מחיר, קובצי לייזר והזמנות עבודה למסגריות' },
};

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS company_modules (company_id INTEGER NOT NULL, module TEXT NOT NULL, enabled_at TEXT DEFAULT (datetime('now')), enabled_by TEXT,
    PRIMARY KEY (company_id, module))`);
  db.exec(`CREATE TABLE IF NOT EXISTS module_keys (id INTEGER PRIMARY KEY CHECK (id = 1), public_pem TEXT NOT NULL, private_pem TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')))`);
}

function keys(db) {
  let k = db.prepare('SELECT public_pem, private_pem FROM module_keys WHERE id = 1').get();
  if (!k) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    k = { public_pem: publicKey.export({ type: 'spki', format: 'pem' }), private_pem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    db.prepare('INSERT OR IGNORE INTO module_keys(id, public_pem, private_pem) VALUES (1, ?, ?)').run(k.public_pem, k.private_pem);
    k = db.prepare('SELECT public_pem, private_pem FROM module_keys WHERE id = 1').get();
  }
  return k;
}
const publicKey = (db) => keys(db).public_pem;

// אילו מודולים מוצעים בהתקנה הזו: לפי משתנה הסביבה MODULES (למשל "metal"). בלי המשתנה — אין מודולים, ושום דבר לא משתנה למשתמשים.
const offered = () => String(process.env.MODULES || '').split(',').map(x => x.trim()).filter(m => CATALOG[m]);
const enabled = (db, cid) => db.prepare('SELECT module FROM company_modules WHERE company_id = ? ORDER BY module').all(cid).map(r => r.module).filter(m => offered().includes(m));
const list = (db, cid) => offered().map(id => [id, CATALOG[id]]).map(([id, m]) => ({ id, name: m.name, icon: m.icon, desc: m.desc, on: enabled(db, cid).includes(id) }));

function set(db, cid, modules, by) {
  const want = [...new Set((modules || []).map(String))].filter(m => offered().includes(m));
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM company_modules WHERE company_id = ?' + (want.length ? ` AND module NOT IN (${want.map(() => '?').join(',')})` : '')).run(cid, ...want);
    for (const m of want) db.prepare('INSERT OR IGNORE INTO company_modules(company_id, module, enabled_by) VALUES (?,?,?)').run(cid, m, by || null);
  });
  tx();
  return enabled(db, cid);
}

const b64u = (b) => Buffer.from(b).toString('base64url');
// אסימון כניסה למודול: מי המשתמש, לאיזו חברה ולאיזה מודול. תקף 60 שניות ולשימוש אחד (nonce).
function token(db, { user, company, module, issuer }) {
  const payload = { v: 1, iss: issuer, aud: module, uid: user.id, username: user.username, name: user.name, role: user.role === 'admin' ? 'admin' : 'user',
    cid: company.id, cname: company.name, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 60, nonce: crypto.randomBytes(12).toString('hex') };
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(body), crypto.createPrivateKey(keys(db).private_pem));
  return `${body}.${b64u(sig)}`;
}
function openUrl(db, opts) {
  const m = CATALOG[opts.module]; if (!m) return null;
  return `${m.url().replace(/\/+$/, '')}/sso?t=${encodeURIComponent(token(db, opts))}`;
}

// חתימה על הודעה מהשרת למודול (למשל בקשה להצעת מחיר שנקלטה במייל)
const sign = (db, buf) => b64u(crypto.sign(null, buf, crypto.createPrivateKey(keys(db).private_pem)));
const urlOf = (module) => CATALOG[module] ? CATALOG[module].url().replace(/\/+$/, '') : null;

module.exports = { CATALOG, offered, sign, urlOf, ensure, enabled, list, set, publicKey, token, openUrl };
