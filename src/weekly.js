// סיכום שבועי: מה נכנס, מה נרשם לבד, ומה מחכה לאדם. נשלח במייל ביום ראשון בבוקר, ומוצג בלוח הבקרה.
const since = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 19).replace('T', ' ');

function forCompany(db, companyId, daysBack = 7) {
  const from = since(daysBack); const fromIso = new Date(Date.now() - daysBack * 864e5).toISOString();
  const q = (sql, ...a) => db.prepare(sql).get(...a).n;
  const c = db.prepare('SELECT id, name FROM companies WHERE id = ?').get(companyId);
  const received = q(`SELECT COUNT(*) n FROM inbox_items WHERE company_id = ? AND received_at >= ?`, companyId, fromIso);
  const recorded = q(`SELECT COUNT(*) n FROM documents WHERE company_id = ? AND class_src IS NOT NULL AND created_at >= ? AND status != 'cancelled'`, companyId, from);
  const auto = q(`SELECT COUNT(*) n FROM documents WHERE company_id = ? AND class_src IN ('learned','ai') AND created_at >= ? AND status != 'cancelled'`, companyId, from);
  const matched = db.prepare(`SELECT details FROM audit_log WHERE company_id = ? AND action = 'bank.automatch' AND at >= ?`).all(companyId, from)
    .reduce((s, r) => { try { return s + (JSON.parse(r.details).n || 0); } catch { return s; } }, 0);
  const waiting = q(`SELECT COUNT(*) n FROM inbox_items WHERE company_id = ? AND status = 'new'`, companyId);
  const ready = require('./inbox').list(db, { status: 'new', entity: companyId }).filter(i => i.ready).length;
  const missing = require('./missing').count(db, companyId);
  const review = require('./classify').pendingCount(db, companyId);
  const urgent = q(`SELECT COUNT(*) n FROM inbox_items WHERE (company_id = ? OR company_id IS NULL) AND status = 'new' AND urgent IS NOT NULL`, companyId);
  const chk = (require('./alerts').checksDue(db, [companyId])[0] || {});
  return { id: c.id, name: c.name, received, recorded, auto, matched, waiting, ready, missing, review, urgent, authority: chk.status || null };
}

function summary(db, { companyIds = null, daysBack = 7 } = {}) {
  const cos = db.prepare('SELECT id FROM companies WHERE active = 1 ORDER BY id').all().map(r => r.id).filter(id => !companyIds || companyIds.includes(id));
  return cos.map(id => forCompany(db, id, daysBack));
}

function text(rows, baseUrl = '') {
  const lines = ['סיכום השבוע בקולמוס חשבונות', ''];
  for (const r of rows) {
    if (!r.received && !r.recorded && !r.waiting && !r.missing && !r.review && !r.urgent && r.authority === 'ok') continue;
    lines.push(`■ ${r.name}`);
    lines.push(`  נכנסו ${r.received} מסמכים · נרשמו ${r.recorded}${r.auto ? ` (מתוכם ${r.auto} לבד)` : ''}${r.matched ? ` · ${r.matched} תשלומים בבנק הותאמו לבד` : ''}`);
    const todo = [];
    if (r.urgent) todo.push(`🚨 ${r.urgent} מכתבים מרשויות (עיקול / דרישת תשלום) בתיבת הקליטה`);
    if (r.authority === 'debt') todo.push('🔴 יש חוב רשום ברשויות');
    else if (r.authority !== 'ok' && r.authority !== undefined) todo.push('לא נבדק החודש מצב החשבון ברשויות');
    if (r.waiting) todo.push(`${r.waiting} מסמכים מחכים בתיבת הקליטה${r.ready ? ` (${r.ready} מוכנים לאישור בלחיצה)` : ''}`);
    if (r.missing) todo.push(`${r.missing} תשלומים בלי חשבונית`);
    if (r.review) todo.push(`${r.review} הוצאות לבדיקת רו"ח`);
    lines.push(todo.length ? '  מחכה לך: ' + todo.join(' · ') : '  אין מה לעשות. 🎉');
    lines.push('');
  }
  if (lines.length === 2) lines.push('השבוע לא קרה כלום ואין שום דבר שמחכה. 🎉', '');
  if (baseUrl) lines.push(`לכניסה: ${baseUrl}`);
  return lines.join('\n');
}

// מי מקבל: משתמשים פעילים עם מייל; כל אחד רק על החברות שלו
function recipients(db) {
  return db.prepare(`SELECT id, name, email, role, company_ids FROM users WHERE active = 1 AND email IS NOT NULL AND email != ''`).all()
    .map(u => { let ids = null; try { const a = JSON.parse(u.company_ids || 'null'); if (u.role !== 'admin' && Array.isArray(a) && a.length) ids = a.map(Number); } catch { } return { ...u, ids }; });
}

// לשלוח? ביום ראשון אחרי 08:00 (שעון ישראל), פעם אחת בשבוע
function due(nowIL, last) {
  if (nowIL.getUTCDay() !== 0 || nowIL.getUTCHours() < 8) return false;
  return last !== nowIL.toISOString().slice(0, 10);
}

module.exports = { forCompany, summary, text, recipients, due };
