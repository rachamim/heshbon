// תיקיית קליטה במחשב: גוררים לשם קבצים — והתוכנה קולטת לבד.
//   ‹תיקייה›\מסמכים            ← חשבוניות/קבלות (PDF, תמונה) → תיבת קליטה
//   ‹תיקייה›\בנק\‹חשבון› [מס'] ← קובצי אקסל/CSV מהבנק או מחברת האשראי → תנועות בנק
// קובץ שנקלט עובר לתת-תיקייה "נקלט"; קובץ שנכשל — ל"לא נקלט".
const fs = require('fs');
const path = require('path');
const os = require('os');
const Inbox = require('./inbox');
const B = require('./bank');

const DOCS = 'מסמכים', BANK = 'בנק', DONE = 'נקלט', FAIL = 'לא נקלט';

function root() {
  if (process.env.HESHBON_INTAKE_DIR) return process.env.HESHBON_INTAKE_DIR;
  if (process.env.HESHBON_BASE) return path.join(os.homedir(), 'Documents', 'חשבון - קליטה');
  return path.join(__dirname, '..', 'data', 'intake');
}

const clean = (s) => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/בע"?מ/g, '').replace(/\s+/g, ' ').trim();

function bankFolderName(a) { return `${clean(a.company_name).slice(0, 30)} - ${clean(a.name)}${a.number ? ' ' + clean(a.number) : ''} [${a.id}]`; }

// יוצר את התיקיות (לכל חשבון בנק / כרטיס של חברה פעילה)
function ensure(db) {
  const r = root();
  fs.mkdirSync(path.join(r, DOCS), { recursive: true });
  fs.mkdirSync(path.join(r, BANK), { recursive: true });
  const existing = fs.readdirSync(path.join(r, BANK));
  const accts = db.prepare(`SELECT b.*, c.name AS company_name FROM bank_accounts b JOIN companies c ON c.id = b.company_id WHERE c.active = 1`).all();
  for (const a of accts) {
    if (existing.some(n => n.endsWith(`[${a.id}]`))) continue;
    fs.mkdirSync(path.join(r, BANK, bankFolderName(a)), { recursive: true });
  }
  return r;
}

function moveTo(file, sub) {
  const dir = path.join(path.dirname(file), sub);
  fs.mkdirSync(dir, { recursive: true });
  let target = path.join(dir, path.basename(file));
  if (fs.existsSync(target)) { const p = path.parse(target); target = path.join(dir, `${p.name} (${Date.now()})${p.ext}`); }
  fs.renameSync(file, target);
}

const filesIn = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isFile() && !d.name.startsWith('~$') && !d.name.startsWith('.')).map(d => path.join(dir, d.name)) : [];

function scan(db, FILES) {
  const r = ensure(db);
  const out = { documents: 0, bankFiles: 0, txns: 0, errors: [] };
  for (const f of filesIn(path.join(r, DOCS))) {
    if (!Inbox.ACCEPT.test(f)) continue;
    try {
      Inbox.addFile(db, FILES, { buffer: fs.readFileSync(f), name: path.basename(f), source: 'folder' });
      out.documents++; moveTo(f, DONE);
    } catch (e) { out.errors.push(`${path.basename(f)}: ${e.message}`); try { moveTo(f, FAIL); } catch { } }
  }
  for (const d of fs.readdirSync(path.join(r, BANK), { withFileTypes: true }).filter(d => d.isDirectory())) {
    const m = d.name.match(/\[(\d+)\]$/); if (!m) continue;
    const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(Number(m[1])); if (!ba) continue;
    for (const f of filesIn(path.join(r, BANK, d.name))) {
      if (!/\.(xlsx|xls|csv)$/i.test(f)) continue;
      try {
        const parsed = B.parseStatement(fs.readFileSync(f), path.basename(f), ba.kind);
        const res = B.importStatement(db, ba.id, parsed, `${Date.now()}`);
        out.bankFiles++; out.txns += res.added || 0; moveTo(f, DONE);
      } catch (e) { out.errors.push(`${path.basename(f)}: ${e.message}`); try { moveTo(f, FAIL); } catch { } }
    }
  }
  const summary = `${new Date().toISOString()}|${out.documents} מסמכים, ${out.bankFiles} קובצי בנק (${out.txns} תנועות)${out.errors.length ? ' · שגיאות: ' + out.errors.join('; ') : ''}`;
  if (out.documents || out.bankFiles || out.errors.length) db.prepare(`INSERT INTO settings(key, value) VALUES ('folders_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(summary);
  return out;
}

module.exports = { root, ensure, scan, DOCS, BANK };
