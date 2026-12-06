// ארכיון טבלאות: מעלים כל קובץ אקסל (גם עשרות בבת אחת), התוכנה שומרת כל גיליון,
// מזהה מה יש בו (תנועות בנק, צ'קים, ספקים/לקוחות, התאמות…), ומאפשרת לייבא אותו לנתונים בלחיצה.
// גיליון שלא מתאים לייבוא נשמר בארכיון ואפשר לחפש בו.
const XLSX = require('xlsx');
const crypto = require('crypto');
const L = require('./ledger');

const norm = (s) => String(s ?? '').replace(/[‏‎"'״׳]/g, '').replace(/\s+/g, ' ').trim();
const MAX_ROWS = 20000;

function readWorkbook(buffer, name) {
  if (/\.csv$/i.test(name)) {
    let text = buffer.toString('utf8');
    if (text.includes('�')) text = new TextDecoder('windows-1255').decode(buffer);
    return XLSX.read(text, { type: 'string', raw: true });
  }
  return XLSX.read(buffer, { type: 'buffer', cellDates: true });
}

// מוצא את שורת הכותרות: השורה הראשונה עם לפחות 2 תאי טקסט
function headerRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const texts = rows[i].filter(c => typeof c === 'string' && norm(c).length > 1 && isNaN(Number(c)));
    if (texts.length >= 2) return i;
  }
  return 0;
}

const KINDS = {
  bank: 'תנועות בנק / אשראי', cheques: "צ'קים", contacts: 'ספקים / לקוחות', reconciliation: 'התאמה',
  ledger: 'כרטסת / יומן', payroll: 'שכר', invoices: 'רשימת חשבוניות', other: 'אחר',
};

// זיהוי סוג הגיליון לפי הכותרות ושם הגיליון/הקובץ
function classify(headers, sheetName, fileName) {
  const h = headers.map(norm).join(' | ');
  const n = `${sheetName} ${fileName}`;
  const has = (...w) => w.some(x => h.includes(x));
  if (/התאמ/.test(n) || has('התאמה', 'מותאם', 'לא מותאם')) return 'reconciliation';
  if (has('פרעון', 'פירעון') && has('סכום') && has('שק', 'צק', 'שיק', "צ'ק", 'שיק')) return 'cheques';
  if (has('ברוטו', 'נטו', 'מס הכנסה', 'ביטוח לאומי') && has('עובד', 'שם')) return 'payroll';
  if (has('תאריך') && (has('חובה', 'בחובה') && has('זכות', 'בזכות') || has('סכום')) && has('תיאור', 'פרטים', 'בית עסק', 'הפעולה', 'אסמכתא')) {
    if (has('חשבון', 'כרטיס') && has('חובה') && has('זכות') && has('מספר פקודה', 'פקודה', 'מנה')) return 'ledger';
    return 'bank';
  }
  if (has('מספר חשבונית', 'חשבונית', "מס' חשבונית") && has('סכום', 'סה"כ', 'סהכ')) return 'invoices';
  if (has('ח.פ', 'חפ', 'עוסק', 'ע.מ', 'מספר עוסק') && has('שם', 'ספק', 'לקוח')) return 'contacts';
  if (has('ספק', 'לקוח') && has('טלפון', 'מייל', 'אימייל', 'כתובת')) return 'contacts';
  return 'other';
}

function toCell(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v == null) return '';
  return v;
}

// שומר קובץ: כל גיליון לא ריק = רשומה
function addWorkbook(db, { buffer, name, company_id = null }) {
  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');
  const dup = db.prepare('SELECT 1 FROM sheets WHERE file_sha1 = ? LIMIT 1').get(sha1);
  if (dup) return { added: 0, dup: true };
  const wb = readWorkbook(buffer, name);
  let added = 0;
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '' })
      .map(r => r.map(toCell)).filter(r => r.some(c => c !== ''));
    if (!rows.length) continue;
    const hr = headerRow(rows);
    const headers = rows[hr].map(c => norm(c));
    const kind = classify(headers, sn, name);
    const body = rows.slice(hr + 1, hr + 1 + MAX_ROWS);
    db.prepare(`INSERT INTO sheets(company_id, file_name, sheet_name, file_sha1, kind, headers, rows, row_count, search_text)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(company_id, name, sn, sha1, kind, JSON.stringify(headers), JSON.stringify(body), body.length,
      (headers.join(' ') + ' ' + body.map(r => r.join(' ')).join(' ')).slice(0, 400000));
    added++;
  }
  return { added, dup: false };
}

function list(db, { q, kind, company_id } = {}) {
  const where = ['1=1']; const args = [];
  if (q) { where.push('(search_text LIKE ? OR file_name LIKE ? OR sheet_name LIKE ?)'); args.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (kind) { where.push('kind = ?'); args.push(kind); }
  if (company_id) { where.push('(company_id = ? OR company_id IS NULL)'); args.push(company_id); }
  return db.prepare(`SELECT s.id, s.company_id, c.name AS company_name, s.file_name, s.sheet_name, s.kind, s.headers, s.row_count, s.status, s.imported, s.summary, s.created_at
    FROM sheets s LEFT JOIN companies c ON c.id = s.company_id WHERE ${where.join(' AND ')} ORDER BY s.id DESC LIMIT 500`).all(...args)
    .map(r => ({ ...r, headers: JSON.parse(r.headers || '[]') }));
}

function get(db, id, { limit = 200 } = {}) {
  const s = db.prepare('SELECT * FROM sheets WHERE id = ?').get(id);
  if (!s) throw L.httpErr(404, 'לא נמצא');
  const rows = JSON.parse(s.rows || '[]');
  return { ...s, headers: JSON.parse(s.headers || '[]'), rows: rows.slice(0, limit), search_text: undefined };
}

function update(db, id, d) {
  const s = db.prepare('SELECT * FROM sheets WHERE id = ?').get(id); if (!s) throw L.httpErr(404, 'לא נמצא');
  db.prepare('UPDATE sheets SET company_id = ?, kind = ?, summary = ? WHERE id = ?')
    .run(d.company_id !== undefined ? (d.company_id || null) : s.company_id, d.kind || s.kind, d.summary !== undefined ? d.summary : s.summary, id);
}

// גיליון כקובץ אקסל נפרד (כדי להשתמש בייבוא הקיים של בנק/צ'קים)
function asXlsx(db, id) {
  const s = db.prepare('SELECT * FROM sheets WHERE id = ?').get(id);
  const ws = XLSX.utils.aoa_to_sheet([JSON.parse(s.headers), ...JSON.parse(s.rows)]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'x');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// ייבוא ספקים/לקוחות לאנשי הקשר של החברה
function importContacts(db, companyId, id) {
  const s = get(db, id, { limit: MAX_ROWS });
  const idx = (...keys) => s.headers.findIndex(h => keys.some(k => h.includes(k)));
  const nameI = idx('שם ספק', 'שם לקוח', 'שם החברה', 'שם העסק', 'שם', 'ספק', 'לקוח');
  const taxI = idx('ח.פ', 'חפ', 'עוסק', 'ע.מ', 'ת.ז');
  const phoneI = idx('טלפון', 'נייד'), mailI = idx('מייל', 'דואל', 'email'), addrI = idx('כתובת');
  if (nameI < 0) throw L.httpErr(400, 'לא מצאתי עמודת שם');
  const kind = /לקוח/.test(s.headers.join(' ')) && !/ספק/.test(s.headers.join(' ')) ? 'customer' : 'supplier';
  let added = 0, skipped = 0;
  for (const r of s.rows) {
    const name = norm(r[nameI]); if (!name) continue;
    if (db.prepare('SELECT 1 FROM contacts WHERE company_id = ? AND name = ?').get(companyId, name)) { skipped++; continue; }
    db.prepare('INSERT INTO contacts(company_id, kind, name, tax_id, phone, email, address) VALUES (?,?,?,?,?,?,?)')
      .run(companyId, kind, name, taxI >= 0 ? String(r[taxI]).replace(/\D/g, '') || null : null, phoneI >= 0 ? String(r[phoneI]) || null : null,
        mailI >= 0 ? String(r[mailI]) || null : null, addrI >= 0 ? String(r[addrI]) || null : null);
    added++;
  }
  return { added, skipped };
}

function markImported(db, id, text, companyId) {
  db.prepare(`UPDATE sheets SET status = 'imported', imported = ?, company_id = COALESCE(?, company_id) WHERE id = ?`).run(text, companyId || null, id);
}

// תיאור אוטומטי בעזרת AI (אם יש מפתח): מה יש בטבלה ולמה היא משמשת
async function describe(db, AI, id) {
  if (!AI.enabled()) return null;
  const s = get(db, id, { limit: 25 });
  const companies = db.prepare('SELECT id, name FROM companies').all();
  const text = await AI.ask(`זו טבלת אקסל ממשרד הנהלת חשבונות ישראלי. קובץ: "${s.file_name}", גיליון: "${s.sheet_name}".
כותרות: ${s.headers.join(' | ')}
שורות ראשונות:
${s.rows.slice(0, 20).map(r => r.join(' | ')).join('\n')}
החברות במערכת: ${companies.map(c => `${c.id}=${c.name}`).join(', ')}
החזר JSON בלבד: {"summary": "משפט או שניים בעברית: מה הטבלה, איזו תקופה, ולמה היא משמשת", "kind": אחד מ-${Object.keys(KINDS).join('/')}, "company_id": מספר החברה אם ברור, אחרת null}`);
  const m = text.match(/\{[\s\S]*\}/); if (!m) return null;
  const out = JSON.parse(m[0]);
  update(db, id, { summary: out.summary, kind: KINDS[out.kind] ? out.kind : undefined, company_id: out.company_id && companies.find(c => c.id === Number(out.company_id)) ? Number(out.company_id) : undefined });
  return out;
}

module.exports = { KINDS, addWorkbook, list, get, update, asXlsx, importContacts, markImported, describe, classify, readWorkbook, headerRow, norm, toCell };
