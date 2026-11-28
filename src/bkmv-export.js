// ייצוא קובץ "מבנה אחיד" (BKMVDATA.TXT + INI.TXT) — להעברת הספרים לרואה החשבון לביקורת המאזן.
// הפריסה נבדקה מול קובץ אמיתי של חשבשבת (גרסה 1.31). רשומות: A000 (INI), A100, B110, B100, Z900.
const zlib = require('zlib');
const L = require('./ledger');

const enc = (s) => Buffer.from(Array.from(String(s), ch => {
  const c = ch.charCodeAt(0);
  if (c >= 0x05d0 && c <= 0x05ea) return c - 0x05d0 + 0xe0; // אותיות עבריות ב־Windows-1255
  if (c < 128) return c;
  return 0x3f;
}));
const A = (v, w) => { const s = String(v ?? '').replace(/[\r\n]/g, ' ').replace(/[״]/g, '"').replace(/[׳]/g, "'"); return (s + ' '.repeat(w)).slice(0, w); };
const Ar = (v, w) => (' '.repeat(w) + String(v ?? '')).slice(-w);
const N = (v, w) => String(Math.abs(Math.trunc(Number(v) || 0))).padStart(w, '0').slice(-w);
const S = (ag, w) => (ag < 0 ? '-' : '+') + N(Math.abs(Math.round(ag)), w - 1);
const ymd = (d) => (d || '').replace(/-/g, '');
const digits = (s) => String(s || '').replace(/\D/g, '');

function build(db, companyId, { from, to }) {
  const co = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const vat = N(digits(co.vat_id), 9);
  const pid = N(Date.now() % 1e15, 15);
  const C = '&OF1.31&';
  const lines = []; let rec = 0;
  const push = (s) => { lines.push(s); };
  push('A100' + N(++rec, 9) + vat + pid + C + A('', 50));

  const tb = L.trialBalance(db, companyId, { from, to });
  const counts = { B100: 0, B110: 0 };
  for (const a of tb) {
    push('B110' + N(++rec, 9) + vat + A(a.code, 15) + A(a.name, 50) + A(a.group_name ? a.type : '', 15) + A(a.group_name || '', 30)
      + A('', 50) + A('', 10) + A('', 30) + A('', 8) + A('', 30) + A('', 2) + A('', 15)
      + S(0, 15) + S(a.debit, 15) + S(a.credit, 15) + A('', 4) + A('', 9) + A('', 7) + S(0, 15) + A('ILS', 3) + A('', 16));
    counts.B110++;
  }
  const rows = db.prepare(`SELECT je.id, je.date, je.ref, je.description, je.source, je.created_at, jl.debit, jl.credit, jl.memo, a.code
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.company_id = ? AND je.date BETWEEN ? AND ? ORDER BY je.date, je.id, jl.id`).all(companyId, from, to);
  let lastEntry = null, lineNo = 0;
  for (const r of rows) {
    if (r.id !== lastEntry) { lastEntry = r.id; lineNo = 0; }
    lineNo++;
    const dc = r.debit ? '1' : '2'; const amt = r.debit || r.credit;
    push('B100' + N(++rec, 9) + vat + N(r.id, 10) + N(lineNo, 5) + N(1, 8) + A(r.source, 15) + Ar(digits(r.ref).slice(-20), 20) + A('', 3)
      + Ar('', 20) + A('', 3) + A(r.memo || r.description || '', 50) + ymd(r.date) + ymd(r.date) + A(r.code, 15) + A('', 15) + dc + A('', 3)
      + S(amt, 15) + S(0, 15) + S(0, 12) + N(0, 10) + N(0, 10) + A('', 7) + ymd((r.created_at || r.date).slice(0, 10)) + A('', 9) + A('', 25));
    counts.B100++;
  }
  push('Z900' + N(++rec, 9) + vat + pid + C + N(rec, 15) + A('', 50));

  const now = new Date();
  const a000 = 'A000' + A('', 5) + N(rec, 15) + vat + pid + C + N(0, 8) + A('חשבון', 20) + A('1.0', 20) + N(0, 9) + A('פיתוח עצמי', 20)
    + '2' + A('C:\\OPENFRMT\\' + vat.slice(0, 8) + '.' + String(now.getFullYear()).slice(2), 50) + '2' + '1' + vat + N(digits(co.deductions_file), 9) + A('', 10)
    + A(co.name, 50) + A(co.address || '', 50) + A('', 10) + A('', 30) + A('', 8) + A('', 4) + ymd(from) + ymd(to)
    + ymd(now.toISOString().slice(0, 10)) + now.toTimeString().slice(0, 5).replace(':', '') + '0' + '1' + Ar('', 20) + 'ILS' + '0' + A('', 46);
  const ini = [a000, ...Object.entries(counts).filter(([, n]) => n).map(([k, n]) => k + N(n, 15))];
  return {
    data: Buffer.concat(lines.map(l => Buffer.concat([enc(l), Buffer.from('\r\n')]))),
    ini: Buffer.concat(ini.map(l => Buffer.concat([enc(l), Buffer.from('\r\n')]))),
    counts, records: rec
  };
}

// קובץ ZIP פשוט (ללא דחיסה) — בלי תלות חיצונית
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { if (zlib.crc32) return zlib.crc32(buf) >>> 0; let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const parts = []; const central = []; let offset = 0;
  for (const { name, data } of files) {
    const nb = Buffer.from(name); const crc = crc32(data);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(nb.length, 26);
    parts.push(h, nb, data);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nb); offset += 30 + nb.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

function exportZip(db, companyId, range) {
  const r = build(db, companyId, range);
  return zip([{ name: 'BKMVDATA.TXT', data: r.data }, { name: 'INI.TXT', data: r.ini }]);
}

module.exports = { build, exportZip, zip };
