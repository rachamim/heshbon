// נכסים והתחייבויות קבועות: רכבים, נכסים ושכירות, חשבונות קבועים (ארנונה/חשמל/מים...), ביטוחים ורישיונות, מנויים.
// לכל פריט: תשלומים קבועים (נכנסים לתזרים) ומועדי תפוגה/חידוש (תזכורות). חשבון ספק שמגיע (גם מהמייל) מתויק לבד לפריט.
const KINDS = {
  vehicle: { label: 'רכבים', one: 'רכב', icon: '🚗' },
  property: { label: 'נכסים ושכירות', one: 'נכס', icon: '🏢' },
  utility: { label: 'חשבונות קבועים', one: 'חשבון קבוע', icon: '💡' },
  insurance: { label: 'ביטוחים ורישיונות', one: 'ביטוח / רישיון', icon: '🛡' },
  subscription: { label: 'מנויים ותוכנות', one: 'מנוי', icon: '🔁' },
};
// תבניות: כשפותחים פריט חדש — מה בדרך כלל צריך לעקוב אחריו
const TEMPLATES = {
  vehicle: [{ type: 'expiry', title: 'טסט (רישיון רכב)', remind_days: 30 }, { type: 'expiry', title: 'ביטוח חובה', remind_days: 30 }, { type: 'expiry', title: 'ביטוח מקיף', remind_days: 30 }],
  property: [{ type: 'payment', title: 'שכר דירה', every_months: 1 }, { type: 'payment', title: 'ארנונה', every_months: 2 }, { type: 'expiry', title: 'סיום חוזה / מועד אופציה', remind_days: 90 }],
  utility: [{ type: 'payment', title: 'חשבון', every_months: 2 }],
  insurance: [{ type: 'expiry', title: 'חידוש הפוליסה', remind_days: 45 }, { type: 'payment', title: 'פרמיה', every_months: 12 }],
  subscription: [{ type: 'payment', title: 'חיוב', every_months: 1 }],
};
const LICENSE = { private: 'פרטי', commercial: 'מסחרי עד 3.5 טון', heavy: 'מסחרי מעל 3.5 טון / משאית', work: 'רכב עבודה' };

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS assets (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}',
    contact_id INTEGER, match_text TEXT, notes TEXT, active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')))`);
  db.exec(`CREATE TABLE IF NOT EXISTS asset_items (
    id INTEGER PRIMARY KEY, asset_id INTEGER NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, amount INTEGER NOT NULL DEFAULT 0,
    every_months INTEGER NOT NULL DEFAULT 0, next_date TEXT, end_date TEXT, remind_days INTEGER NOT NULL DEFAULT 30, done_date TEXT)`);
  const dc = db.prepare('PRAGMA table_info(documents)').all().map(c => c.name);
  if (!dc.includes('asset_id')) db.exec('ALTER TABLE documents ADD COLUMN asset_id INTEGER');
}
const iso = (d) => d.toISOString().slice(0, 10);
const addMonths = (s, k) => { const [y, m, d] = s.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + k, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`; };
const addDays = (s, n) => iso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // תאריך לפי שעון ישראל

function save(db, cid, b, id) {
  if (!KINDS[b.kind]) throw Object.assign(new Error('סוג לא מוכר'), { status: 400 });
  if (!String(b.name || '').trim()) throw Object.assign(new Error('חסר שם'), { status: 400 });
  const details = JSON.stringify(b.details || {});
  const contact = b.contact_id ? db.prepare('SELECT id FROM contacts WHERE id = ? AND company_id = ?').get(Number(b.contact_id), cid) : null;
  const vals = [b.kind, String(b.name).trim(), details, contact ? contact.id : null, b.match_text ? String(b.match_text).trim() : null, b.notes || null];
  if (id) {
    const cur = db.prepare('SELECT id FROM assets WHERE id = ? AND company_id = ?').get(id, cid); if (!cur) throw Object.assign(new Error('לא נמצא'), { status: 404 });
    db.prepare('UPDATE assets SET kind = ?, name = ?, details = ?, contact_id = ?, match_text = ?, notes = ?, active = ? WHERE id = ?').run(...vals, b.active === false ? 0 : 1, id);
  } else id = Number(db.prepare('INSERT INTO assets(kind, name, details, contact_id, match_text, notes, company_id) VALUES (?,?,?,?,?,?,?)').run(...vals, cid).lastInsertRowid);
  if (Array.isArray(b.items)) {
    const keep = [];
    for (const it of b.items) {
      if (!String(it.title || '').trim()) continue;
      const row = [it.type === 'payment' ? 'payment' : 'expiry', String(it.title).trim(), Math.round(Number(it.amount || 0) * 100), Number(it.every_months) || 0, it.next_date || null, it.end_date || null, Number(it.remind_days) || 30];
      if (it.id && db.prepare('SELECT id FROM asset_items WHERE id = ? AND asset_id = ?').get(Number(it.id), id)) { db.prepare('UPDATE asset_items SET type=?, title=?, amount=?, every_months=?, next_date=?, end_date=?, remind_days=? WHERE id = ?').run(...row, Number(it.id)); keep.push(Number(it.id)); }
      else keep.push(Number(db.prepare('INSERT INTO asset_items(type, title, amount, every_months, next_date, end_date, remind_days, asset_id) VALUES (?,?,?,?,?,?,?,?)').run(...row, id).lastInsertRowid));
    }
    db.prepare(`DELETE FROM asset_items WHERE asset_id = ? AND id NOT IN (${keep.map(() => '?').join(',') || '0'})`).run(id, ...keep);
  }
  return { id };
}

// בדיקות רכב — מה שמונע "הוצאות עודפות" (סעיף 181ב)
function vehicleAlerts(db, a, d) {
  const out = [];
  if (d.license_type === 'private') {
    if (d.employee_id) {
      const emp = db.prepare('SELECT name, car_value FROM employees WHERE id = ?').get(Number(d.employee_id));
      if (emp && !emp.car_value) out.push({ level: 'bad', text: `רכב פרטי צמוד ל${emp.name}, אבל אין לו שווי רכב בתלוש — ההוצאות יהיו "הוצאות עודפות" (מקדמה 45%). מוסיפים שווי בשכר ← עובדים.` });
    } else out.push({ level: 'warn', text: 'רכב פרטי בלי נהג צמוד: מוכרות רק 45% מההוצאות (או ההוצאות פחות השווי, הגבוה) — השאר "הוצאות עודפות". אם הרכב צמוד לעובד — בחרו אותו ורשמו שווי בתלוש.' });
  }
  if (!d.license_type) out.push({ level: 'warn', text: 'חסר סוג הרכב לפי הרישיון (פרטי / מסחרי / רכב עבודה) — זה קובע כמה מההוצאות מוכר.' });
  return out;
}

function list(db, cid, kind) {
  const t = today();
  return db.prepare(`SELECT a.*, c.name AS contact_name FROM assets a LEFT JOIN contacts c ON c.id = a.contact_id WHERE a.company_id = ? ${kind ? 'AND a.kind = ?' : ''} ORDER BY a.active DESC, a.kind, a.name`).all(...(kind ? [cid, kind] : [cid])).map(a => {
    const details = JSON.parse(a.details || '{}');
    const items = db.prepare('SELECT * FROM asset_items WHERE asset_id = ? ORDER BY type DESC, next_date').all(a.id).map(i => ({ ...i, days_left: i.next_date ? Math.round((Date.parse(i.next_date) - Date.parse(t)) / 864e5) : null }));
    const docs = db.prepare(`SELECT id, kind, number, date, total, contact_name, description FROM documents WHERE asset_id = ? ORDER BY date DESC LIMIT 12`).all(a.id);
    const monthly = items.filter(i => i.type === 'payment' && i.every_months).reduce((s, i) => s + Math.round(i.amount / i.every_months), 0);
    return { ...a, details, items, docs, monthly, alerts: a.kind === 'vehicle' ? vehicleAlerts(db, a, details) : [], anomaly: anomaly(db, a.id) };
  });
}

// חשבון חריג: האחרון גבוה ב-30% ומעלה מהממוצע של שלושת הקודמים
function anomaly(db, assetId) {
  const r = db.prepare(`SELECT total, date FROM documents WHERE asset_id = ? AND kind = 'purchase_invoice' ORDER BY date DESC LIMIT 4`).all(assetId);
  if (r.length < 4) return null;
  const avg = (r[1].total + r[2].total + r[3].total) / 3;
  return avg > 0 && r[0].total > avg * 1.3 ? { last: r[0].total, avg: Math.round(avg), pct: Math.round((r[0].total / avg - 1) * 100), date: r[0].date } : null;
}

// תיוק אוטומטי של חשבון ספק לפריט: לפי כרטיס הספק, או לפי מילת זיהוי (למשל "חברת החשמל", מספר חוזה)
function autoLink(db, cid, docId) {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(docId, cid);
  if (!d || d.asset_id || !['purchase_invoice', 'purchase_credit'].includes(d.kind)) return null;
  const assets = db.prepare('SELECT * FROM assets WHERE company_id = ? AND active = 1').all(cid);
  const hay = `${d.contact_name || ''} ${d.description || ''} ${d.number || ''}`.toLowerCase();
  const hits = assets.filter(a => (a.contact_id && a.contact_id === d.contact_id) || (a.match_text && a.match_text.split(/[,،]/).map(s => s.trim().toLowerCase()).filter(s => s.length >= 3).some(s => hay.includes(s))));
  // רק כשיש התאמה אחת ברורה — שלא נתייק לא נכון
  const mt = hits.filter(a => a.match_text && a.match_text.split(/[,،]/).map(s => s.trim().toLowerCase()).some(s => s.length >= 3 && hay.includes(s)));
  const pick = hits.length === 1 ? hits[0] : (mt.length === 1 ? mt[0] : null);
  if (!pick) return null;
  db.prepare('UPDATE documents SET asset_id = ? WHERE id = ?').run(pick.id, docId);
  return pick.id;
}
function linkDoc(db, cid, docId, assetId) {
  const d = db.prepare('SELECT id FROM documents WHERE id = ? AND company_id = ?').get(docId, cid); if (!d) throw Object.assign(new Error('מסמך לא נמצא'), { status: 404 });
  if (assetId && !db.prepare('SELECT id FROM assets WHERE id = ? AND company_id = ?').get(assetId, cid)) throw Object.assign(new Error('פריט לא נמצא'), { status: 404 });
  db.prepare('UPDATE documents SET asset_id = ? WHERE id = ?').run(assetId || null, docId); return { ok: true };
}

// "חודש": מועד תפוגה עבר — קובעים את המועד הבא (ברירת מחדל: שנה קדימה)
function renew(db, cid, itemId, nextDate) {
  const i = db.prepare('SELECT i.* FROM asset_items i JOIN assets a ON a.id = i.asset_id WHERE i.id = ? AND a.company_id = ?').get(itemId, cid);
  if (!i) throw Object.assign(new Error('לא נמצא'), { status: 404 });
  const nd = nextDate || addMonths(i.next_date || today(), i.every_months || 12);
  db.prepare('UPDATE asset_items SET next_date = ?, done_date = ? WHERE id = ?').run(nd, today(), itemId); return { next_date: nd };
}
function remove(db, cid, id) {
  if (!db.prepare('SELECT id FROM assets WHERE id = ? AND company_id = ?').get(id, cid)) return { ok: true };
  db.prepare('UPDATE documents SET asset_id = NULL WHERE asset_id = ?').run(id); db.prepare('DELETE FROM asset_items WHERE asset_id = ?').run(id); db.prepare('DELETE FROM assets WHERE id = ?').run(id); return { ok: true };
}

// לתזרים: כל התשלומים הקבועים עד תאריך
function cashEvents(db, cid, from, to) {
  const out = [];
  for (const i of db.prepare(`SELECT i.*, a.name AS asset_name FROM asset_items i JOIN assets a ON a.id = i.asset_id WHERE a.company_id = ? AND a.active = 1 AND i.type = 'payment' AND i.amount > 0 AND i.next_date IS NOT NULL`).all(cid)) {
    let d = i.next_date; let guard = 0;
    while (d < from && i.every_months && guard++ < 400) d = addMonths(d, i.every_months);
    for (; d <= to && guard++ < 400; d = addMonths(d, i.every_months)) {
      if (i.end_date && d > i.end_date) break;
      if (d >= from) out.push({ date: d, amount: -i.amount, label: `${i.title} — ${i.asset_name}` });
      if (!i.every_months) break;
    }
  }
  return out;
}
// ללוח הבקרה: מועדים שמתקרבים (לפי ימי התזכורת של כל פריט) והתראות רכב
function reminders(db, cid) {
  const t = today(); const out = [];
  for (const i of db.prepare(`SELECT i.*, a.name AS asset_name, a.kind FROM asset_items i JOIN assets a ON a.id = i.asset_id WHERE a.company_id = ? AND a.active = 1 AND i.type = 'expiry' AND i.next_date IS NOT NULL`).all(cid)) {
    if (i.next_date <= addDays(t, i.remind_days || 30)) out.push({ id: i.id, asset_id: i.asset_id, kind: i.kind, label: `${i.title} — ${i.asset_name}`, due_date: i.next_date, overdue: i.next_date < t });
  }
  for (const a of db.prepare(`SELECT * FROM assets WHERE company_id = ? AND active = 1 AND kind = 'vehicle'`).all(cid)) {
    for (const al of vehicleAlerts(db, a, JSON.parse(a.details || '{}'))) if (al.level === 'bad') out.push({ asset_id: a.id, kind: 'vehicle', label: `${a.name}: ${al.text}`, alert: true });
  }
  return out.sort((x, y) => (x.due_date || '0').localeCompare(y.due_date || '0'));
}

module.exports = { KINDS, TEMPLATES, LICENSE, ensure, save, list, vehicleAlerts, anomaly, autoLink, linkDoc, renew, remove, cashEvents, reminders, addMonths };
