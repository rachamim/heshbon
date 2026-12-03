// מכתבים מרשויות ובדיקה חודשית של מצב החשבון ברשויות
// למה: ב-12.2026 מע"מ עיקל כספים של סמארטי אצל לקוח, ואף אחד לא ידע על החוב.
// 1. מסמך מרשות (עיקול, דרישת תשלום, התראה, קביעה) שנכנס לתיבת הקליטה — מסומן "דחוף", לא מוסתר לעולם, ומופיע בלוח הבקרה.
// 2. בכל חודש, לכל חברה: מישהו מאשר שבדק את מצב החשבון במע"מ, במס הכנסה ובביטוח לאומי. בלי אישור — אדום בלוח הבקרה.

// מילים שמסמנות מכתב מרשות (לא סתם "מע"מ", שמופיע בכל חשבונית)
const NOTICE_RE = /עיקול|עקול|צו עיקול|רשות המסים|רשות המיסים|פקיד שומה|פקיד הגבי|התראה לפני|הוצאה לפועל|לשכת ההוצאה|דרישת תשלום|דרישה לתשלום|הודעת חוב|קביעת מס|קביעה לפי|שומה|ביטוח לאומי.*(חוב|דרישה|התראה)|גביית מס|אגף הגבייה|taxes\.gov\.il|btl\.gov\.il|eca\.gov\.il/;
const AUTH_RE = /מע"?מ|מס הכנסה|ביטוח לאומי|הוצאה לפועל|עירי|ארנונה|רשות/;

function init(db) {
  const cols = db.prepare('PRAGMA table_info(inbox_items)').all().map(c => c.name);
  if (!cols.includes('urgent')) db.exec('ALTER TABLE inbox_items ADD COLUMN urgent TEXT');   // תיאור קצר: "צו עיקול — מע"מ"
  db.exec(`CREATE TABLE IF NOT EXISTS authority_checks (
    company_id INTEGER NOT NULL,
    period TEXT NOT NULL,          -- YYYY-MM
    status TEXT NOT NULL,          -- ok | debt
    note TEXT,
    checked_by TEXT,
    at TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (company_id, period)
  )`);
}

// האם המסמך הוא מכתב מרשות? מחזיר תיאור קצר או null
function noticeOf(it, ex) {
  ex = ex || {};
  if (ex.notice && String(ex.notice).trim() && !/^(null|none|לא)$/i.test(String(ex.notice).trim())) return String(ex.notice).slice(0, 80);
  const text = [it.subject, it.from_addr, it.original_name, ex.supplier_name, ex.description, ex.doc_title].filter(Boolean).join(' ');
  if (NOTICE_RE.test(text)) {
    const what = /עיקול|עקול/.test(text) ? 'צו עיקול' : /התראה/.test(text) ? 'התראה' : /דרישת תשלום|דרישה לתשלום|הודעת חוב/.test(text) ? 'דרישת תשלום' : /שומה|קביע/.test(text) ? 'שומה / קביעה' : 'מכתב מרשות';
    const who = (text.match(AUTH_RE) || [''])[0].replace('עירי', 'עירייה');
    return who ? `${what} — ${who}` : what;
  }
  return null;
}

function mark(db, id) {
  const it = db.prepare('SELECT * FROM inbox_items WHERE id = ?').get(id); if (!it) return null;
  let ex = null; try { ex = it.extracted ? JSON.parse(it.extracted) : null; } catch { }
  const n = noticeOf(it, ex);
  if (n) {
    // מכתב מרשות לא מוסתר לעולם
    db.prepare(`UPDATE inbox_items SET urgent = ?, status = CASE WHEN status = 'ignored' AND note LIKE 'הוסתר לבד%' THEN 'new' ELSE status END WHERE id = ?`).run(n, id);
  }
  return n;
}

function urgentList(db, companyIds = null) {
  return db.prepare(`SELECT i.id, i.received_at, i.original_name, i.subject, i.urgent, i.company_id, c.name AS company_name FROM inbox_items i LEFT JOIN companies c ON c.id = i.company_id
    WHERE i.status = 'new' AND i.urgent IS NOT NULL ORDER BY i.received_at DESC`).all()
    .filter(r => !companyIds || !r.company_id || companyIds.includes(r.company_id));
}

const ymNow = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()).slice(0, 7);
// חברות שלא נבדקו החודש (בלי משק בית)
function checksDue(db, companyIds = null, period = ymNow()) {
  return db.prepare(`SELECT c.id, c.name, ac.status, ac.note, ac.checked_by, ac.at FROM companies c LEFT JOIN authority_checks ac ON ac.company_id = c.id AND ac.period = ?
    WHERE c.active = 1 AND COALESCE(c.entity_type, 'company') != 'household' ORDER BY c.id`).all(period)
    .filter(r => !companyIds || companyIds.includes(r.id))
    .map(r => ({ ...r, period, done: r.status === 'ok' }));
}

function saveCheck(db, companyId, { status, note, period = ymNow() }, userName) {
  if (!['ok', 'debt'].includes(status)) throw Object.assign(new Error('מצב לא מוכר'), { status: 400 });
  if (status === 'debt' && !String(note || '').trim()) throw Object.assign(new Error('כתבו מה החוב ומי מטפל'), { status: 400 });
  db.prepare(`INSERT INTO authority_checks(company_id, period, status, note, checked_by) VALUES (?,?,?,?,?)
    ON CONFLICT(company_id, period) DO UPDATE SET status = excluded.status, note = excluded.note, checked_by = excluded.checked_by, at = datetime('now')`)
    .run(companyId, period, status, note || null, userName || null);
  require('./db').audit(db, companyId, 'authority.check', { period, status, note });
  return { ok: true };
}

module.exports = { init, noticeOf, mark, urgentList, checksDue, saveCheck, NOTICE_RE };
