// הצפנת סודות במסד (AES-256-GCM): סיסמאות תיבות מייל, הרשאות Google/רשות המסים, מפתח AI, סוד האימות הדו-שלבי.
// המפתח: משתנה סביבה APP_ENC_KEY (ב-Railway: ${{ secret(64) }}). בלי משתנה — קובץ מפתח ליד המסד (פחות טוב: אותו דיסק).
// ערך מוצפן נראה כך: enc:v1:<iv>:<tag>:<data>. ערך ישן (לא מוצפן) נקרא כמו שהוא, ומוצפן בכתיבה הבאה.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

let KEY = null, SOURCE = null;
function init(dataDir) {
  if (process.env.APP_ENC_KEY) { KEY = crypto.createHash('sha256').update(process.env.APP_ENC_KEY).digest(); SOURCE = 'env'; return; }
  const f = path.join(dataDir || '.', '.enckey');
  try { KEY = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex'); }
  catch { KEY = crypto.randomBytes(32); try { fs.writeFileSync(f, KEY.toString('hex'), { mode: 0o600 }); } catch { } }
  SOURCE = 'file';
}
const key = () => { if (!KEY) init(); return KEY; };
const source = () => { key(); return SOURCE; };

const isEnc = (s) => typeof s === 'string' && s.startsWith('enc:v1:');
function enc(plain) {
  if (plain == null || plain === '' || isEnc(plain)) return plain;
  const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `enc:v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}
function dec(s) {
  if (!isEnc(s)) return s;
  const [, , iv, tag, data] = s.split(':');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}
// JSON שלם מוצפן (הגדרות של רשות המסים / גיבוי)
const encJson = (o) => enc(JSON.stringify(o));
const decJson = (s) => { if (s == null) return null; try { return JSON.parse(dec(s)); } catch { return null; } };

// הגדרות חיבור מייל: מצפינים רק את השדות הסודיים, כדי ששאר הקוד יקרא את ההגדרות כרגיל
function sealCfg(cfg) {
  const c = { ...(cfg || {}) };
  if (c.pass) c.pass = enc(c.pass);
  if (c.oauth && c.oauth.refresh_token) c.oauth = { ...c.oauth, refresh_token: enc(c.oauth.refresh_token) };
  return c;
}
function openCfg(cfg) {
  const c = { ...(cfg || {}) };
  if (c.pass) c.pass = dec(c.pass);
  if (c.oauth && c.oauth.refresh_token) c.oauth = { ...c.oauth, refresh_token: dec(c.oauth.refresh_token) };
  return c;
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// ---------- אימות דו-שלבי (TOTP, RFC 6238) — עובד עם Google Authenticator ודומיו ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)]; return out; }
function unbase32(s) { let bits = ''; for (const ch of String(s).replace(/=+$/, '').toUpperCase()) { const v = B32.indexOf(ch); if (v < 0) continue; bits += v.toString(2).padStart(5, '0'); } const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); }
const newTotpSecret = () => base32(crypto.randomBytes(20));
function totp(secret, t = Date.now(), step = 30) {
  const ctr = Buffer.alloc(8); ctr.writeBigUInt64BE(BigInt(Math.floor(t / 1000 / step)));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(ctr).digest();
  const o = h[h.length - 1] & 0xf;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
}
// חלון של ±30 שניות (שעון טלפון לא מדויק)
const totpOk = (secret, code, t = Date.now()) => { const c = String(code || '').replace(/\D/g, ''); return c.length === 6 && [-1, 0, 1].some(w => totp(secret, t + w * 30000) === c); };
const otpauth = (secret, label, issuer = 'קולמוס חשבונות') => `otpauth://totp/${encodeURIComponent(issuer + ':' + label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
const recoveryCodes = (n = 8) => Array.from({ length: n }, () => { const h = crypto.randomBytes(5).toString('hex'); return `${h.slice(0, 5)}-${h.slice(5)}`; });

module.exports = { init, source, enc, dec, isEnc, encJson, decJson, sealCfg, openCfg, sha256, newTotpSecret, totp, totpOk, otpauth, recoveryCodes };
