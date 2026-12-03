// מטבע חוץ: שער יציג של בנק ישראל לפי תאריך המסמך.
// מקור: מאגר הסדרות של בנק ישראל, edge.boi.gov.il (EXR, סדרות RER_<מטבע>_ILS). שער יציג מתפרסם בכל יום עסקים;
// לתאריך שאין בו פרסום (שישי-שבת, חג) לוקחים את השער האחרון שפורסם לפניו.
const L = require('./ledger');

const CURRENCIES = { USD: 'דולר', EUR: 'אירו', GBP: 'לירה שטרלינג', CHF: 'פרנק שווייצרי', JPY: 'ין', CAD: 'דולר קנדי', AUD: 'דולר אוסטרלי' };
const BASE = 'https://edge.boi.gov.il/FusionEdgeServer/sdmx/v2/data/dataflow/BOI.STATISTICS/EXR/1.0/';

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS fx_rates (currency TEXT NOT NULL, date TEXT NOT NULL, rate REAL NOT NULL, PRIMARY KEY(currency, date))`);
}

// CSV של בנק ישראל: מוצאים את עמודות התאריך והערך לפי הכותרת
function parseCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/); if (lines.length < 2) return [];
  const split = (l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map(x => x.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  const head = split(lines[0]).map(h => h.trim().toUpperCase());
  const ti = head.indexOf('TIME_PERIOD'), vi = head.indexOf('OBS_VALUE');
  if (ti < 0 || vi < 0) return [];
  return lines.slice(1).map(split).map(r => ({ date: String(r[ti] || '').slice(0, 10), rate: Number(r[vi]) }))
    .filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.rate > 0);
}

async function fetchRange(currency, from, to, fetchFn = fetch) {
  const url = `${BASE}RER_${currency}_ILS?format=csv&startperiod=${from}&endperiod=${to}`;
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
  try { const r = await fetchFn(url, { signal: ctl.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return parseCsv(await r.text()); }
  finally { clearTimeout(t); }
}

// השער לתאריך (או האחרון שלפניו, עד 10 ימים אחורה)
async function rate(db, currency, date, fetchFn) {
  currency = String(currency || '').toUpperCase();
  if (currency === 'ILS') return { rate: 1, date };
  if (!CURRENCIES[currency]) throw L.httpErr(400, 'מטבע לא נתמך');
  if (!L.validDate(date)) throw L.httpErr(400, 'תאריך לא תקין');
  ensure(db);
  const cached = db.prepare(`SELECT date, rate FROM fx_rates WHERE currency = ? AND date <= ? AND date >= date(?, '-10 days') ORDER BY date DESC LIMIT 1`).get(currency, date, date);
  if (cached && cached.date === date) return { rate: cached.rate, date: cached.date, source: 'בנק ישראל — שער יציג' };
  const from = new Date(Date.parse(date) - 10 * 864e5).toISOString().slice(0, 10);
  let rows = [];
  try { rows = await fetchRange(currency, from, date, fetchFn); } catch (e) { if (cached) return { rate: cached.rate, date: cached.date, source: 'בנק ישראל — שער יציג' }; throw L.httpErr(502, 'לא הצלחתי להביא את השער מבנק ישראל. אפשר להקליד שער ידנית.'); }
  const ins = db.prepare('INSERT OR REPLACE INTO fx_rates(currency, date, rate) VALUES (?,?,?)');
  for (const r of rows) ins.run(currency, r.date, r.rate);
  const best = rows.filter(r => r.date <= date).sort((a, b) => b.date.localeCompare(a.date))[0] || cached;
  if (!best) throw L.httpErr(404, 'לא נמצא שער יציג לתאריך הזה. אפשר להקליד שער ידנית.');
  return { rate: best.rate, date: best.date, source: 'בנק ישראל — שער יציג' };
}

// המרת שדות מסמך ממטבע חוץ לשקלים (לפני רישום). מחזיר את פרטי המטבע לשמירה על המסמך.
function convertDoc(d) {
  const cur = String(d.currency || 'ILS').toUpperCase();
  if (cur === 'ILS') return null;
  if (!CURRENCIES[cur]) throw L.httpErr(400, 'מטבע לא נתמך');
  const r = Number(d.fx_rate);
  if (!(r > 0) || r > 1000) throw L.httpErr(400, 'חסר שער המרה למטבע ' + cur);
  const num = (v) => Number(String(v).replace(/[,\s]/g, ''));
  const conv = (v) => (v == null || v === '' ? v : Math.round(num(v) * r * 100) / 100);
  const totalFx = d.total != null && d.total !== '' ? num(d.total) : null;
  d.total = conv(d.total); d.net = conv(d.net); d.vat = conv(d.vat);
  if (Array.isArray(d.lines)) d.lines = d.lines.map(l => ({ ...l, unit_price: conv(l.unit_price) }));
  // חשבונית מחו"ל — אין עליה מע"מ ישראלי
  if (d.vat == null || d.vat === '') { d.vat_exempt = true; }
  return { currency: cur, fx_rate: r, total_fx: totalFx != null ? L.toAg(totalFx) : null };
}

module.exports = { CURRENCIES, rate, parseCsv, convertDoc, ensure };
