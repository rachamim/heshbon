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

// מסמכים (ריווחית, חשבונית ירוקה וכו'): כותרת, שורות, אמצעי תשלום, פריטים — לפי הוראות 1.31
const C100 = [['code', 4], ['rec', 9], ['vat', 9], ['type', 3], ['num', 20], ['date', 8], ['time', 4], ['name', 50], ['street', 50], ['house', 10],
  ['city', 30], ['zip', 8], ['country', 30], ['cc', 2], ['phone', 15], ['cvat', 9], ['valdate', 8], ['famt', 15], ['cur', 3], ['gross', 15],
  ['disc', 15], ['net', 15], ['vatamt', 15], ['total', 15], ['wht', 12], ['ckey', 15], ['match', 10], ['x1', 8], ['cancel', 1]];
const D110 = [['code', 4], ['rec', 9], ['vat', 9], ['type', 3], ['num', 20], ['line', 4], ['btype', 3], ['bnum', 20], ['ttype', 1], ['sku', 20],
  ['desc', 30], ['maker', 50], ['serial', 30], ['unit', 20], ['qty', 17], ['price', 15], ['ldisc', 15], ['ltotal', 15], ['rate', 4]];
const D120 = [['code', 4], ['rec', 9], ['vat', 9], ['type', 3], ['num', 20], ['line', 4], ['method', 1], ['bank', 10], ['branch', 10], ['acct', 15],
  ['cheque', 10], ['due', 8], ['amt', 15]];
const M100 = [['code', 4], ['rec', 9], ['vat', 9], ['uni', 20], ['ssku', 20], ['sku', 20], ['name', 50], ['cls', 10], ['clsdesc', 30], ['unit', 20]];
// סוגי מסמכים שנקלטים: 305 חשבונית מס, 310 ריכוז, 320 חשבונית מס קבלה, 330 זיכוי, 400 קבלה
const DOC_KIND = { 305: 'sale_invoice', 310: 'sale_invoice', 320: 'sale_invoice_receipt', 330: 'sale_credit', 400: 'sale_receipt' };
const PAY = { 1: 'cash', 2: 'cheque', 3: 'credit', 4: 'transfer', 5: 'other', 9: 'other' };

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
  const docs = new Map(); const items = []; const dkey = (r) => `${Number(r.type)}|${r.num.trim()}`;
  for (const l of lines) {
    const code = l.slice(0, 4);
    if (code === 'B110') {
      const r = slice(l, B110);
      accounts.push({ code: r.acct.trim(), name: r.name.trim() || `חשבון ${r.acct.trim()}`, group: r.tbdesc.trim(), tb: r.tb.trim(), taxId: r.cid.trim(),
        address: [[r.street.trim(), r.house.trim()].filter(Boolean).join(' '), r.city.trim()].filter(Boolean).join(', '),
        debit: signed(r.debit), credit: signed(r.credit), opening: signed(r.open) });
    } else if (code === 'B100') {
      const r = slice(l, B100);
      moves.push({ txn: r.txn.trim(), batch: r.batch.trim(), line: Number(r.line), type: r.txtype.trim(), ref: r.ref.replace(/^0+/, '').trim(),
        details: r.details.trim(), date: ymd(r.date), acct: r.acct.trim(), dc: r.dc, amount: signed(r.amt) });
    } else if (code === 'C100') {
      const r = slice(l, C100);
      docs.set(dkey(r), { type: Number(r.type), number: r.num.trim(), date: ymd(r.date), name: r.name.trim(), street: r.street.trim(), house: r.house.trim(),
        city: r.city.trim(), phone: r.phone.trim(), taxId: r.cvat.trim().replace(/^0+$/, ''), net: signed(r.net), vat: signed(r.vatamt), total: signed(r.total),
        cancelled: r.cancel.trim() === '1', lines: [], payments: [] });
    } else if (code === 'D110') {
      const r = slice(l, D110); const d = docs.get(dkey(r));
      if (d) d.lines.push({ description: r.desc.trim(), quantity: signed(r.qty) / 10000, unit_price: signed(r.price) / 100, total: signed(r.ltotal) });
    } else if (code === 'D120') {
      const r = slice(l, D120); const d = docs.get(dkey(r));
      if (d) d.payments.push({ method: PAY[Number(r.method)] || 'other', bank: r.bank.trim().replace(/^0+/, ''), branch: r.branch.trim().replace(/^0+/, ''),
        account: r.acct.trim().replace(/^0+/, ''), cheque: r.cheque.trim().replace(/^0+/, ''), due: ymd(r.due), amount: signed(r.amt) });
    } else if (code === 'M100') {
      const r = slice(l, M100); items.push({ sku: r.sku.trim() || r.uni.trim(), name: r.name.trim(), unit: r.unit.trim(), cls: r.clsdesc.trim() });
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
  return { header, accounts, entries, moveCount: moves.length, docs: [...docs.values()], items };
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
// parties: ביתרות פתיחה — כרטיסי לקוחות/ספקים נקלטים ככרטיס + חוב פתוח (אפשר לגבות ולשלוח תזכורת), במקום חשבון נפרד לכל לקוח
function importInto(db, companyId, buffer, { mode = 'full', cutoff = null, from = null, parties = false } = {}) {
  const data = parse(buffer);
  if (!data.accounts.length && !data.entries.length && !data.docs.length) throw L.httpErr(400, 'הקובץ לא נראה כמו BKMVDATA. ודא שזה הקובץ מתיקיית OPENFRMT.');
  const result = { accountsCreated: 0, accountsReused: 0, entries: 0, skipped: 0, mode, docs: 0, docsSkipped: 0, contacts: 0, items: 0, openDocs: 0 };
  const M = require('./migrate');
  const partyOf = (a) => M.isCustomerGroup(a.group) ? 'customer' : M.isSupplierGroup(a.group) ? 'supplier' : null;
  const asParty = new Map(); // קוד חשבון -> חשבון לקוח/ספק שנקלט ככרטיס בלבד
  const tx = db.transaction(() => {
    const map = new Map(); // קוד חיצוני -> id
    const assigned = new Set();
    // כרטיסי לקוחות וספקים (לפי המיון במאזן הבוחן) ופריטים — לאנשי הקשר ולמחירון של החברה
    for (const a of data.accounts) {
      const p = partyOf(a); if (!p) continue;
      const u = M.upsertContact(db, companyId, { name: a.name, tax_id: (a.taxId || '').replace(/\D/g, '').replace(/^0+$/, '') || null, address: a.address || null, code: a.code }, p, 'import:bkmv');
      if (u.created) result.contacts++;
      if (mode === 'opening' && parties) asParty.set(a.code, { ...a, party: p });
    }
    for (const it of data.items) if (it.name && M.upsertItem(db, companyId, { name: it.name, sku: it.sku || null, unit: it.unit || null, category: it.cls || null, price: 0, cost: 0 }, 'import:bkmv')) result.items++;
    for (const a of data.accounts) {
      if (asParty.has(a.code)) continue;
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
      const lines = []; let plTotal = 0; const cust = [], supp = [];
      for (const [code, b] of bal) {
        if (!b) continue;
        const pa = asParty.get(code);
        if (pa) {
          const amt = Math.abs(b) / 100;
          if (pa.party === 'customer' && b > 0) { cust.push({ name: pa.name, amount: amt, ref: code }); continue; }
          if (pa.party === 'supplier' && b < 0) { supp.push({ name: pa.name, amount: amt, ref: code }); continue; }
          lines.push({ account_id: L.accountByRole(db, companyId, pa.party === 'customer' ? 'customers' : 'suppliers').id, debit: b > 0 ? b : 0, credit: b < 0 ? -b : 0, memo: pa.name });
          continue;
        }
        const id = ensure(code);
        const acc = db.prepare('SELECT type FROM accounts WHERE id = ?').get(id);
        if (['income', 'cogs', 'expense', 'finance', 'other'].includes(acc.type)) { plTotal += b; continue; } // רווח/הפסד נסגר לעודפים
        lines.push({ account_id: id, debit: b > 0 ? b : 0, credit: b < 0 ? -b : 0 });
      }
      if (plTotal) lines.push({ account_id: L.accountByRole(db, companyId, 'retained').id, debit: plTotal > 0 ? plTotal : 0, credit: plTotal < 0 ? -plTotal : 0, memo: 'רווח/הפסד מצטבר עד מועד הפתיחה' });
      const d = new Date(cutoff + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1);
      // חובות לקוחות/ספקים כמסמכים פתוחים מול "יתרות פתיחה"; את שאר הפקודה מאזנים מול אותו חשבון
      const partyNet = cust.reduce((s, c) => s + Math.round(c.amount * 100), 0) - supp.reduce((s, c) => s + Math.round(c.amount * 100), 0);
      if (partyNet) lines.push({ account_id: L.accountByRole(db, companyId, 'opening').id, debit: partyNet > 0 ? partyNet : 0, credit: partyNet < 0 ? -partyNet : 0, memo: 'חובות לקוחות וספקים (מסמכים פתוחים)' });
      const opDate = d.toISOString().slice(0, 10);
      if (lines.length >= 2) { L.postEntry(db, companyId, { date: opDate, ref: 'פתיחה', description: `יתרות פתיחה מיובאות (נכון ל־${cutoff})`, source: 'opening', lines }); result.entries = 1; }
      if (cust.length || supp.length) result.openDocs = require('./documents').openingBalances(db, companyId, { date: opDate, customers: cust, suppliers: supp }).docs;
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
    // מסמכים: אם בקובץ יש גם פקודות יומן — המסמכים נשמרים בלי רישום כפול בספרים
    if (mode !== 'opening') importDocs(db, companyId, data, { post: !data.entries.length, from }, result);
    audit(db, companyId, 'bkmv.import', result);
  });
  tx();
  return result;
}

function importDocs(db, companyId, data, { post, from }, result) {
  const D = require('./documents');
  const ag = (n) => Math.abs(n) / 100;
  for (const d of data.docs) {
    const kind = DOC_KIND[d.type];
    if (!kind || d.cancelled || !d.date || (from && d.date < from) || !d.total) { result.docsSkipped++; continue; }
    if (db.prepare('SELECT 1 FROM documents WHERE company_id = ? AND kind = ? AND number = ?').get(companyId, kind, d.number)) { result.docsSkipped++; continue; }
    const before = db.prepare('SELECT COUNT(*) n FROM contacts WHERE company_id = ?').get(companyId).n;
    const pay = d.payments[0];
    const r = D.createDocument(db, companyId, {
      kind, number: d.number, date: d.date, contact_name: d.name || 'לקוח מזדמן', contact_tax_id: d.taxId || null,
      net: kind === 'sale_receipt' ? ag(d.total) : ag(d.net), vat: kind === 'sale_receipt' ? 0 : ag(d.vat), vat_exempt: kind !== 'sale_receipt' && !d.vat,
      description: d.lines.map(l => l.description).filter(Boolean).slice(0, 3).join(' · ').slice(0, 200) || null,
      lines: d.lines.filter(l => l.description).map(l => ({ description: l.description, quantity: l.quantity || 1, unit_price: Math.abs(l.unit_price) })),
      payment_method: pay ? pay.method : null, no_post: !post, imported: true,
    });
    // פרטי קשר שלא נשמרים במסמך
    const c = db.prepare('SELECT c.* FROM contacts c JOIN documents d ON d.contact_id = c.id WHERE d.id = ?').get(r.id);
    if (c) {
      const addr = [d.street, d.house, d.city].filter(Boolean).join(' ');
      db.prepare('UPDATE contacts SET tax_id = COALESCE(tax_id, ?), phone = COALESCE(phone, ?), address = COALESCE(address, ?) WHERE id = ?').run(d.taxId || null, d.phone || null, addr || null, c.id);
    }
    if (db.prepare('SELECT COUNT(*) n FROM contacts WHERE company_id = ?').get(companyId).n > before) result.contacts++;
    // צ'קים שהתקבלו בקבלה — לרשימת הצ'קים במשמרת (אם יש טבלה)
    for (const p of d.payments.filter(p => p.method === 'cheque' && p.cheque)) {
      try {
        db.prepare(`INSERT INTO cheques(company_id, direction, number, contact_name, amount, issue_date, due_date, status, source, note)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(companyId, 'in', p.cheque, d.name, Math.abs(p.amount), d.date, p.due || d.date,
          (p.due || d.date) > new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()) ? 'pending' : 'cleared', 'bkmv', `קבלה ${d.number}${p.bank ? ` · בנק ${p.bank}-${p.branch}` : ''}`);
      } catch { }
    }
    result.docs++;
  }
}

module.exports = { parse, importInto, guessType, DOC_KIND };
