// פתיחת קובץ zip בלי ספריות חיצוניות (לעדכון האוטומטי)
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

// מחזיר רשימת קבצים: [{ name, data }]
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('קובץ העדכון פגום');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('קובץ העדכון פגום');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commLen;
    if (name.endsWith('/')) continue;
    const lNameLen = buf.readUInt16LE(local + 26), lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const raw = buf.slice(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error('שיטת דחיסה לא נתמכת');
    files.push({ name, data });
  }
  return files;
}

// מחלץ לתיקייה; stripTop מסיר את התיקייה העליונה (כמו ב־zip של GitHub)
function extractTo(buf, dir, { stripTop = false } = {}) {
  const files = readZip(buf);
  for (const f of files) {
    let name = f.name;
    if (stripTop) name = name.split('/').slice(1).join('/');
    if (!name) continue;
    const target = path.resolve(dir, name);
    if (!target.startsWith(path.resolve(dir) + path.sep)) throw new Error('נתיב לא חוקי בקובץ העדכון');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.data);
  }
  return files.length;
}

module.exports = { readZip, extractTo };
