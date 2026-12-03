// ייבוא שיחת ווטסאפ שיוצאה מהטלפון ("ייצוא צ'אט" ← "כולל מדיה"): קובץ ZIP עם קובץ טקסט של השיחה ועם הקבצים.
// לוקחים מתוכו חשבוניות אפשריות — PDF ותמונות (בלי מדבקות, הקלטות וסרטונים) — עם התאריך שבו נשלחו.
const path = require('path');
const yauzl = require('yauzl');
const Inbox = require('./inbox');
const L = require('./ledger');

const MEDIA = /\.(pdf|jpe?g|png|webp|heic)$/i;
const SKIP = /^(STK-|.*sticker)/i;

function readZip(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err) return reject(L.httpErr(400, 'זה לא קובץ ZIP תקין של ייצוא ווטסאפ'));
      const files = [];
      zip.on('entry', (en) => {
        if (/\/$/.test(en.fileName) || en.uncompressedSize > 60 * 1024 * 1024) return zip.readEntry();
        zip.openReadStream(en, (e, st) => {
          if (e) return zip.readEntry();
          const chunks = []; st.on('data', c => chunks.push(c)); st.on('end', () => { files.push({ name: en.fileName, buffer: Buffer.concat(chunks) }); zip.readEntry(); });
        });
      });
      zip.on('end', () => resolve(files)); zip.on('error', reject);
      zip.readEntry();
    });
  });
}

// תאריך בתחילת שורה בקובץ השיחה: 12/03/2026, 12.3.26, [12/03/2026, ...]. בישראל — יום לפני חודש.
function lineDate(line) {
  const m = line.match(/^‎?\[?(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (!m) return null;
  let [, d, mo, y] = m; y = y.length === 2 ? '20' + y : y;
  if (Number(mo) > 12 && Number(d) <= 12) [d, mo] = [mo, d]; // פורמט אמריקאי
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return L.validDate(iso) ? iso : null;
}
// תאריך מתוך שם הקובץ: IMG-20260312-WA0003.jpg, 00000012-PHOTO-2026-03-12-14-22-05.jpg
function nameDate(n) {
  let m = n.match(/(20\d{2})(\d{2})(\d{2})/); if (m && L.validDate(`${m[1]}-${m[2]}-${m[3]}`)) return `${m[1]}-${m[2]}-${m[3]}`;
  m = n.match(/(20\d{2})-(\d{2})-(\d{2})/); if (m && L.validDate(`${m[1]}-${m[2]}-${m[3]}`)) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

function chatName(txtName, zipName) {
  const b = path.basename(txtName || '', '.txt');
  const m = b.match(/(?:WhatsApp Chat with|WhatsApp Chat -|צ'אט WhatsApp עם|שיחת WhatsApp עם)\s*(.+)$/i);
  if (m) return m[1].trim();
  const z = path.basename(zipName || '', '.zip').replace(/^(WhatsApp Chat( with| -)?|צ'אט WhatsApp עם)\s*/i, '');
  return z || 'ייצוא ווטסאפ';
}

async function importZip(db, FILES, { buffer, name, since = null, noAi = true, companyId = null }) {
  const files = await readZip(buffer);
  const txt = files.find(f => /\.txt$/i.test(f.name) && /chat|צ'אט|שיחת|whatsapp/i.test(f.name)) || files.find(f => /\.txt$/i.test(f.name));
  const chat = chatName(txt && txt.name, name);
  // מתי נשלח כל קובץ: לפי השורה בשיחה שבה מופיע שם הקובץ
  const when = {};
  if (txt) for (const line of txt.buffer.toString('utf8').split(/\r?\n/)) {
    const d = lineDate(line); if (!d) continue;
    for (const f of files) { const b = path.basename(f.name); if (!when[b] && line.includes(b)) when[b] = d; }
  }
  const out = { chat, found: 0, added: 0, dup: 0, skipped: 0, old: 0 };
  for (const f of files) {
    const b = path.basename(f.name);
    if (!MEDIA.test(b) || SKIP.test(b)) continue;
    out.found++;
    const date = when[b] || nameDate(b) || null;
    if (since && date && date < since) { out.old++; continue; }
    const id = Inbox.addFile(db, FILES, { buffer: f.buffer, name: b, source: 'whatsapp', from: `ווטסאפ (ייצוא): ${chat}`, subject: null, date: date ? `${date}T12:00:00.000Z` : null, company_id: companyId, no_ai: noAi });
    if (id) out.added++; else out.dup++;
  }
  return out;
}

module.exports = { importZip, lineDate, nameDate, chatName, readZip };
