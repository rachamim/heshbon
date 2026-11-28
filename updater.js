// עדכון אוטומטי: מוריד את הגרסה החדשה מ־GitHub ומחליף את תיקיית app.
// הנתונים (תיקיית data) לא נוגעים בהם אף פעם.
// שימוש מהמפעיל: node app\updater.js <תיקיית התוכנה> [--check]
const fs = require('fs');
const path = require('path');
const { extractTo } = require('./src/unzip');

const REPO = process.env.HESHBON_REPO || 'rachamim/heshbon';
const BRANCH = 'main';
// לבדיקות: אפשר להפנות לשרת אחר
const RAW = process.env.HESHBON_UPDATE_RAW || `https://raw.githubusercontent.com/${REPO}/${BRANCH}`;
const ZIP = process.env.HESHBON_UPDATE_ZIP || `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`;

function cmp(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); }
  return 0;
}

function localVersion(appDir) {
  try { return JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; }
}

async function get(url, ms) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'heshbon-updater' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return Buffer.from(await r.arrayBuffer());
  } finally { clearTimeout(t); }
}

async function latestVersion() {
  const buf = await get(`${RAW}/package.json?t=${Date.now()}`, 5000);
  return JSON.parse(buf.toString('utf8')).version;
}

async function check(base) {
  const current = localVersion(path.join(base, 'app'));
  const latest = await latestVersion();
  return { current, latest, available: cmp(latest, current) > 0 };
}

// מוריד ומכין את הגרסה החדשה בתיקייה app.new (ההחלפה עצמה קורית כשהתוכנה לא רצה)
async function stage(base) {
  const next = path.join(base, 'app.new');
  fs.rmSync(next, { recursive: true, force: true });
  const zip = await get(ZIP, 120000);
  fs.mkdirSync(next, { recursive: true });
  extractTo(zip, next, { stripTop: true });
  for (const f of ['server.js', 'package.json', 'updater.js', 'node_modules/express/package.json']) {
    if (!fs.existsSync(path.join(next, f))) { fs.rmSync(next, { recursive: true, force: true }); throw new Error('חסר קובץ בעדכון: ' + f); }
  }
  fs.writeFileSync(path.join(next, '.ready'), localVersion(next));
  return localVersion(next);
}

// מחליף app ← app.new אם יש גרסה מוכנה
function swap(base) {
  const app = path.join(base, 'app'), next = path.join(base, 'app.new'), old = path.join(base, 'app.old');
  if (!fs.existsSync(path.join(next, '.ready'))) return false;
  fs.rmSync(old, { recursive: true, force: true });
  fs.renameSync(app, old);
  try { fs.renameSync(next, app); } catch (e) { fs.renameSync(old, app); throw e; }
  fs.rmSync(path.join(app, '.ready'), { force: true });
  // קובצי ההפעלה של Windows מתעדכנים גם הם
  for (const f of ['Heshbon.vbs', 'StopHeshbon.vbs']) {
    const src = path.join(app, 'windows', f);
    if (fs.existsSync(src)) { try { fs.copyFileSync(src, path.join(base, f)); } catch {} }
  }
  try { fs.appendFileSync(path.join(base, 'data', 'updates.log'), `${new Date().toISOString()} עודכן לגרסה ${localVersion(app)}\n`); } catch {}
  return true;
}

module.exports = { check, stage, swap, cmp, localVersion };

if (require.main === module) {
  const base = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  (async () => {
    try { swap(base); } catch (e) { console.error('swap', e.message); }
    if (process.argv.includes('--check')) {
      try {
        const c = await check(base);
        if (c.available) { await stage(base); swap(base); }
      } catch (e) { console.error('check', e.message); }
    }
  })().finally(() => process.exit(0));
}
