// ארכיון דוחות לכל חברה: דוחות מבוקרים, מאזני בוחן, דוחות שנתיים ומסמכי מס
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const KINDS = { audited: 'דוח כספי מבוקר', trial: 'מאזן בוחן', annual: 'דוח שנתי למס הכנסה', tax: 'מסמך מרשות המסים', bank: 'מסמך בנק', other: 'אחר' };
const MIME = { '.pdf': 'application/pdf', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel', '.csv': 'text/csv', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.txt': 'text/plain' };

function add(db, FILES, { company_id, year, kind, title, name, buffer, source }) {
  if (!buffer || !buffer.length) return { skipped: 'ריק' };
  if (!db.prepare('SELECT 1 FROM companies WHERE id = ?').get(company_id)) throw Object.assign(new Error('חברה לא נמצאה'), { status: 404 });
  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');
  const dup = db.prepare('SELECT id FROM company_docs WHERE company_id = ? AND sha1 = ?').get(company_id, sha1);
  if (dup) return { dup: dup.id };
  const ext = path.extname(name || '').slice(0, 8).toLowerCase();
  const safe = `doc-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(FILES, safe), buffer);
  const r = db.prepare(`INSERT INTO company_docs(company_id, year, kind, title, file_name, original_name, mime, size, sha1, source) VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(company_id, year ? Number(year) : null, KINDS[kind] ? kind : 'other', String(title || name || 'מסמך').slice(0, 200), safe, name || safe, MIME[ext] || 'application/octet-stream', buffer.length, sha1, source || 'upload');
  return { id: Number(r.lastInsertRowid) };
}
const list = (db, company_id) => db.prepare('SELECT id, company_id, year, kind, title, original_name, mime, size, source, created_at FROM company_docs WHERE company_id = ? ORDER BY year DESC, kind, title').all(company_id);
const get = (db, id) => db.prepare('SELECT * FROM company_docs WHERE id = ?').get(id);
module.exports = { KINDS, add, list, get };
