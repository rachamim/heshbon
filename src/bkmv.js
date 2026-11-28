// ייבוא קובץ "מבנה אחיד" (BKMVDATA.TXT, גרסה 1.31) — הקובץ שכל תוכנה רשומה (חשבשבת, פריוריטי וכו') מפיקה.
// כך מעבירים את כל ההיסטוריה ממנהל החשבונות בלי הקלדה. נבדק על קובץ אמיתי שהפיקה חשבשבת.
const iconv = { decode: (buf) => new TextDecoder('windows-1255').decode(buf) };
const L = require('./ledger');
const { audit } = require('./db');

// פריסת השדות לפי הוראות רשות המסים (נספח 1 להוראות המבנה האחיד)
const B100 = [['code', 4], ['rec', 9], ['vat', 9], ['txn', 10], ['line', 5], ['batch', 8], ['txtype', 15], ['ref', 20], ['reftype', 3],
  ['ref2', 20], ['ref2type', 3], ['details', 50], ['date', 8], ['valdate', 8], ['acct', 15], ['cacct', 15], ['dc', 1], ['cur', 3],
  ['amt', 15], ['famt', 15], ['qty', 12], ['m1', 10], ['m2', 10], ['branch', 7], ['entry', 8], ['user', 9], ['res', 25]];
const B110 = [['code', 4], ['rec', 9], ['vat', 9], ['acct', 15], ['name', 50], ['tb', 15], ['tbdesc', 30], ['street', 50], ['house', 10],
  ['city', 30], ['zip', 8], ['country', 30], ['cc', 2], ['parent', 15], ['open', 15], ['debit', 15], ['credit', 15], ['sort', 4],
  ['cid', 9], ['branch', 7], ['fopen', 15], ['fcur', 3], ['res', 16]];

function slice(line, spec) {
  const o = {}; let p = 0;
  for (const [n, w] of spec) { o[n] = line.slice(p, p + w); p += w; }
  return o;
}
const signed = (s) => { s = (s || '').trim(); if (!s) return 0; const sign = s[0] === '-' ? -1 : 1; return sign * Number(s.replace(/^[+-]/, '')); };
const ymd = (s) => /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;

function parse(buffer) {
  const text = Buffer.isBuffer(buffer) ? iconv.decode(buffer) : String(buffer);
  const lines = text.split(/\r?\n/);
  const accounts = []; const moves = []; let header = null;
  for (const l of lines) {
    const code = l.slice(0, 4);
    if (code === 'B110') {
      const r = slice(l, B110);
      accounts.push({ code: r.acct.trim(), name: r.name.trim() || `חשבון ${r.acct.trim()}`, group: r.tbdesc.trim(), tb: r.tb.trim(), taxId: r.cid.trim(),
        debit: signed(r.debit), credit: signed(r.credit), opening: signed(r.open) });
    } else if (code === 'B100') {
      const r = slice(l, B100);
      moves.push({ txn: r.txn.trim(), batch: r.batch.trim(), line: Number(r.line), type: r.txtype.trim(), ref: r.ref.replace(/^0+/, '').trim(),
        details: r.details.trim(), date: ymd(r.date), acct: r.acct.trim(), dc: r.dc, amount: signed(r.amt) });
    } else if (code === 'A100') header = { vatId: l.slice(13, 22) };
  }
  // קיבוץ לפקודות: לפי מספר תנועה; תנועות לא מאוזנות סמוכות מאוחדות עד שמתאזנות
  const byTxn = new Map();
  for (const m of moves) { if (!byTxn.has(m.txn)) byTxn.set(m.txn, []); byTxn.get(m.txn).push(m); }
  const entries = []; let pending = null;
  for (const [, ms] of byTxn) {
    const group = pending ? pending.concat(ms) : ms;
    const sum = group.reduce((s, m) => s + (m.dc === '1' ? m.amount : -m.amount), 0);
    if (sum === 0) { entries.push(group); pending = null; } else pending = group;
  }
  if (pending) entries.push(pending);
  return { header, accounts, entries, moveCount: moves.length };
}

function guessType(a) {
  // קודם לפי הקבוצה במאזן הבוחן (אמינה יותר), אחר כך לפי שם החשבון
  const g = a.group || '';
  if (/ספקים|זכאים|נותני שירות/.test(g)) return 'liability';
  if (/לקוחות|חייבים/.test(g)) return 'asset';
  if (/בנק|קופ|רכוש קבוע|מלאי/.test(g)) return 'asset';
  if (/מוסדות|הלוואות|התחייבויות|בעלי מניות/.test(g)) return 'liability';
  if (/הון|עודפים/.test(g)) return 'equity';
  if (/^הכנסות|מכירות/.test(g)) return 'income';
  if (/עלות|קניות/.test(g)) return 'cogs';
  if (/מימון/.test(g)) return 'finance';
  if (/הוצאות|שכר/.test(g)) return 'expense';
  const n = a.name;
  if (/חו"ז|ניכויים|מס הכנסה|ביטוח לאומי|לשלם|מוסדות|מע"מ/.test(n)) return /תשומות|מקדמות/.test(n) ? 'asset' : 'liability';
  const s = `${a.name} ${a.group}`;
  if (/הכנס|מכירות|פדיון/.test(s)) return 'income';
  if (/קניות|עלות המכירות|קבלני משנה|חומרים/.test(s)) return 'cogs';
  if (/משכור|שכר עבודה|הוצ|הוצאות|פחת|דלק|אחזקת|שכ"ד|שכר דירה|ביטוח עסק|חשמל|טלפון|פרסום|כיבוד|נסיעות|אגרות|ייעוץ|יעוץ|משרדיות/.test(s) && !/לשלם|נצבר/.test(s)) return 'expense';
  if (/ריבית|עמלות|הפרשי שער|מימון/.test(s)) return 'finance';
  if (/בנק|קופה|קופת|לקוח|המחאות|שיקים|מט"ח|מטח|רכוש|ציוד|מקדמות|תשומות|חייבים|ני"ע/.test(s)) return 'asset';
  if (/ספק|מע"מ עסקאות|לשלם|זכאים|הלוואה|הלוואות|ניכויים|ביטוח לאומי|מוסדות|בעלי מניות|כרטיס אשראי|אשראי/.test(s)) return 'liability';
  if (/הון|עודפים|יתרת פתיחה/.test(s)) return 'equity';
  // לפי קוד מאזן הבוחן (חשבשבת): 600+ רווח והפסד, מתחת — מאזן
  const tb = Number(a.tb) || 0;
  if (tb >= 600 && tb < 650) return 'income';
  if (tb >= 650 && tb < 670) return 'cogs';
  if (tb >= 670 && tb < 800) return 'expense';
  if (tb >= 800 && tb < 900) return 'finance';
  if (tb >= 900 && tb < 1000) return 'other';
  if (tb > 0 && tb < 600) return (a.debit - a.credit) >= 0 ? 'asset' : 'liability';
  return (a.debit - a.credit) >= 0 ? 'asset' : 'liability';
}

function guessRole(a) {
  const s = a.name;
  if (/חו"ז מע"מ|חו״ז מע"מ|מע"מ לתשלום|מע"מ חו"ז/.test(s)) return 'vat_payable';
  if (/מע"מ עסקאות|מעמ עסקאות/.test(s)) return 'vat_out';
  if (/מע"מ תשומות ציוד|מעמ ציוד|תשומות ציוד/.test(s)) return 'vat_in_assets';
  if (/מע"מ תשומות|מעמ תשומות/.test(s)) return 'vat_in';
  return null;
}

// mode: 'full' = כל התנועות, 'opening' = רק יתרות פתיחה לתאריך cutoff
function importInto(db, companyId, buffer, { mode = 'full', cutoff = null, from = null } = {}) {
  const data = parse(buffer);
  if (!data.accounts.length && !data.entries.length) throw L.httpErr(400, 'הקובץ לא נראה כמו BKMVDATA. ודא שזה הקובץ מתיקיית OPENFRMT.');
  const result = { accountsCreated: 0, accountsReused: 0, entries: 0, skipped: 0, mode };
  const tx = db.transaction(() => {
    const map = new Map(); // קוד חיצוני -> id
    const assigned = new Set();
    for (const a of data.accounts) {
      const existing = L.accountByCode(db, companyId, a.code);
      if (existing && existing.name === a.name) { map.set(a.code, existing.id); result.accountsReused++; continue; }
      const code = existing ? `H-${a.code}` : a.code;
      const again = L.accountByCode(db, companyId, code);
      if (again) { map.set(a.code, again.id); result.accountsReused++; continue; }
      const type = guessType(a);
      const role = guessRole(a);
      const id = L.createAccount(db, companyId, { code, name: a.name, type, role: null, group_name: a.group || L.TYPE_LABELS[type] });
      // חשבון מע"מ מיובא ראשון מקבל את התפקיד, וחשבון ברירת המחדל משתחרר ממנו
      if (role && !assigned.has(role)) {
        assigned.add(role);
        db.prepare('UPDATE accounts SET role = NULL WHERE company_id = ? AND role = ?').run(companyId, role);
        db.prepare('UPDATE accounts SET role = ? WHERE id = ?').run(role, id);
      }
      map.set(a.code, id); result.accountsCreated++;
    }
    const ensure = (code) => {
      if (!map.has(code)) map.set(code, L.createAccount(db, companyId, { code: L.accountByCode(db, companyId, code) ? `H-${code}` : code, name: `חשבון ${code} (מיובא)`, type: 'other' }));
      return map.get(code);
    };
    if (mode === 'opening') {
      if (!cutoff) throw L.httpErr(400, 'חובה לבחור תאריך ליתרות הפתיחה');
      const bal = new Map();
      for (const e of data.entries) for (const m of e) {
        if (!m.date || m.date > cutoff) continue;
        bal.set(m.acct, (bal.get(m.acct) || 0) + (m.dc === '1' ? m.amount : -m.amount));
      }
      const lines = []; let plTotal = 0;
      for (const [code, b] of bal) {
        if (!b) continue;
        const id = ensure(code);
        const acc = db.prepare('SELECT type FROM accounts WHERE id = ?').get(id);
        if (['income', 'cogs', 'expense', 'finance', 'other'].includes(acc.type)) { plTotal += b; continue; } // רווח/הפסד נסגר לעודפים
        lines.push({ account_id: id, debit: b > 0 ? b : 0, credit: b < 0 ? -b : 0 });
      }
      if (plTotal) lines.push({ account_id: L.accountByRole(db, companyId, 'retained').id, debit: plTotal > 0 ? plTotal : 0, credit: plTotal < 0 ? -plTotal : 0, memo: 'רווח/הפסד מצטבר עד מועד הפתיחה' });
      const d = new Date(cutoff + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
      if (lines.length >= 2) { L.postEntry(db, companyId, { date: d.toISOString().slice(0, 10), ref: 'פתיחה', description: `יתרות פתיחה מיובאות (נכון ל־${cutoff})`, source: 'opening', lines }); result.entries = 1; }
    } else {
      for (const e of data.entries) {
        const date = e[0].date;
        if (!date || (from && date < from)) { result.skipped++; continue; }
        const lines = e.map(m => ({ account_id: ensure(m.acct), debit: m.dc === '1' ? m.amount : 0, credit: m.dc === '2' ? m.amount : 0, memo: m.details }));
        const dr = lines.reduce((s, l) => s + l.debit, 0), cr = lines.reduce((s, l) => s + l.credit, 0);
        if (dr !== cr) lines.push({ account_id: L.accountByRole(db, companyId, 'suspense').id, debit: dr < cr ? cr - dr : 0, credit: dr > cr ? dr - cr : 0, memo: 'איזון ייבוא' });
        try {
          L.postEntry(db, companyId, { date, ref: e[0].ref || e[0].txn, description: e[0].details || e[0].type || 'תנועה מיובאת', source: 'import', lines });
          result.entries++;
        } catch (err) { result.skipped++; }
      }
    }
    audit(db, companyId, 'bkmv.import', result);
  });
  tx();
  return result;
}

module.exports = { parse, importInto, guessType };
