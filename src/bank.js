// בנק וכרטיסי אשראי: ייבוא קובצי תנועות (אקסל/CSV), זיהוי עמודות אוטומטי, הצעת שיוך, ורישום.
const crypto = require('crypto');
const XLSX = require('xlsx');
const L = require('./ledger');
const D = require('./documents');
const taxparams = require('./taxparams');
const { audit } = require('./db');

const COLS = {
  date: ['תאריך עסקה', 'תאריך פעולה', 'תאריך התנועה', 'תאריך רכישה', 'תאריך', 'date'],
  value_date: ['תאריך ערך', 'תאריך חיוב', 'value date'],
  description: ['שם בית העסק', 'שם בית עסק', 'בית עסק', 'תיאור התנועה', 'תיאור הפעולה', 'הפעולה', 'תיאור', 'פרטים', 'description'],
  reference: ['אסמכתא', 'אסמכתה', 'מספר שובר', 'מס. אסמכתא', 'reference'],
  debit: ['בחובה', 'חובה', 'סכום חובה', 'debit'],
  credit: ['בזכות', 'זכות', 'סכום זכות', 'credit'],
  amount: ['סכום חיוב', 'סכום החיוב', 'סכום בש"ח', 'סכום חיוב ₪', 'סכום', 'amount'],
  balance: ['יתרה בש"ח', 'היתרה', 'יתרה', 'balance'],
};

const norm = (s) => String(s ?? '').replace(/[‏‎"'״׳]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

function parseDate(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) { // מספר סידורי של אקסל
    const d = new Date(Math.round((v - 25569) * 86400000));
    return d.toISOString().slice(0, 10);
  }
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) { let y = m[3]; if (y.length === 2) y = (Number(y) > 70 ? '19' : '20') + y; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  return null;
}

function parseNum(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/[₪,\s‏‎]/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (s.endsWith('-')) { neg = true; s = s.slice(0, -1); }
  const n = Number(s);
  if (Number.isNaN(n)) return null;
  return neg ? -n : n;
}

// קריאת הקובץ למערך שורות
function readRows(buffer, fileName = '') {
  const isCsv = /\.csv$/i.test(fileName);
  let wb;
  if (isCsv) {
    let text = buffer.toString('utf8');
    if (text.includes('�')) text = new TextDecoder('windows-1255').decode(buffer);
    wb = XLSX.read(text, { type: 'string', raw: true });
  } else {
    wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  }
  const sheet = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
}

// מציאת שורת הכותרת ומיפוי עמודות
function detectColumns(rows) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const hdr = rows[i].map(norm);
    const map = {};
    for (const [key, names] of Object.entries(COLS)) {
      for (const name of names) {
        const idx = hdr.findIndex((h, j) => h === norm(name) && !Object.values(map).includes(j));
        if (idx >= 0) { map[key] = idx; break; }
      }
      if (map[key] == null) {
        for (const name of names) {
          const idx = hdr.findIndex((h, j) => h && h.includes(norm(name)) && !Object.values(map).includes(j));
          if (idx >= 0) { map[key] = idx; break; }
        }
      }
    }
    if (map.date != null && map.description != null && (map.amount != null || map.debit != null || map.credit != null)) return { headerRow: i, map };
  }
  return null;
}

function parseStatement(buffer, fileName, kind = 'bank', mapping = null) {
  const rows = readRows(buffer, fileName);
  const det = mapping ? { headerRow: Number(mapping.headerRow || 0), map: mapping.map } : detectColumns(rows);
  if (!det) {
    const e = L.httpErr(400, 'לא הצלחתי לזהות את העמודות בקובץ. בחר ידנית איזו עמודה היא התאריך, התיאור והסכום.');
    e.preview = rows.slice(0, 15);
    throw e;
  }
  const { headerRow, map } = det;
  const out = [];
  for (let i = headerRow + 1; i < rows.length; i++) {
    const r = rows[i];
    const date = parseDate(r[map.date]);
    if (!date) continue;
    let amount = null;
    if (map.debit != null || map.credit != null) {
      const dr = parseNum(map.debit != null ? r[map.debit] : null) || 0;
      const cr = parseNum(map.credit != null ? r[map.credit] : null) || 0;
      if (!dr && !cr && map.amount == null) continue;
      amount = cr - dr;
      if (!dr && !cr && map.amount != null) amount = parseNum(r[map.amount]);
    } else amount = parseNum(r[map.amount]);
    if (amount == null || amount === 0) continue;
    // בכרטיס אשראי הסכום בקובץ הוא חיוב (הוצאה), לכן הופכים סימן
    if (kind === 'credit_card' && map.debit == null && map.credit == null) amount = -amount;
    out.push({
      date, value_date: map.value_date != null ? parseDate(r[map.value_date]) : null,
      description: String(r[map.description] ?? '').trim(),
      reference: map.reference != null ? String(r[map.reference] ?? '').trim() : '',
      amount: Math.round(amount * 100),
      balance: map.balance != null && parseNum(r[map.balance]) != null ? Math.round(parseNum(r[map.balance]) * 100) : null
    });
  }
  return { rows: out, mapping: det, headers: rows[headerRow] };
}

function importStatement(db, bankAccountId, parsed, batch) {
  const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(bankAccountId);
  if (!ba) throw L.httpErr(404, 'חשבון בנק לא נמצא');
  const counts = {};
  let added = 0, skipped = 0;
  const ins = db.prepare(`INSERT OR IGNORE INTO bank_txns(bank_account_id, date, value_date, description, reference, amount, balance, hash, import_batch)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const tx = db.transaction(() => {
    for (const t of parsed.rows) {
      const key = `${t.date}|${t.amount}|${t.description}|${t.reference}`;
      counts[key] = (counts[key] || 0) + 1;
      const hash = crypto.createHash('sha1').update(key + '|' + counts[key]).digest('hex');
      const r = ins.run(bankAccountId, t.date, t.value_date, t.description, t.reference, t.amount, t.balance, hash, batch || null);
      if (r.changes) added++; else skipped++;
    }
  });
  tx();
  // מתי נמשכו לאחרונה תנועות לחשבון (גם כשאין חדשות) — לתזכורת הבוקר ולדוח היומי
  try { db.exec('CREATE TABLE IF NOT EXISTS bank_pulls (bank_account_id INTEGER PRIMARY KEY, at TEXT)'); db.prepare(`INSERT INTO bank_pulls(bank_account_id, at) VALUES (?, datetime('now')) ON CONFLICT(bank_account_id) DO UPDATE SET at = excluded.at`).run(bankAccountId); } catch { }
  audit(db, ba.company_id, 'bank.import', { bankAccountId, added, skipped });
  // תנועות שתואמות בבירור חשבונית שאושרה — נסגרות לבד
  let matched = 0; try { matched = require('./missing').autoMatch(db, ba.company_id); } catch { }
  return { added, skipped, matched };
}

// כללים מובנים לזיהוי תנועות נפוצות
const BUILTIN = [
  { re: /מע"?מ|מס ערך מוסף/, role: 'vat_payable', label: 'תשלום מע"מ' },
  { re: /ביטוח לאומי|בטוח לאומי|ב\.ל\./, role: 'ni_payable', label: 'ביטוח לאומי' },
  { re: /מקדמ/, role: 'advances_payable', label: 'מקדמות מס הכנסה' },
  { re: /ניכויים|מס הכנסה|מ\.ה\./, role: 'tax_withheld', label: 'מס הכנסה ניכויים' },
  { re: /משכורת|משכורות|שכר עבודה/, role: 'salary_payable', label: 'תשלום שכר' },
  { re: /עמלה|עמלת|דמי ניהול חשבון/, role: 'bank_fees', label: 'עמלות בנק' },
  { re: /ריבית/, code: '8010', label: 'ריבית' },
  { re: /פנסיה|גמל|מנורה|הראל|מגדל|כלל ביטוח|הפניקס|מיטב|אלטשולר|מור גמל|אנליסט/, role: 'pension_payable', label: 'קופות גמל' },
];

function suggest(db, companyId, txn) {
  const desc = txn.description || '';
  // 0. הוצאה של ישות אחרת ששולמה בכרטיס הזה (הלוואת בעלים / חוב בין חברות)
  try { const x = require('./cards').suggestFor(db, companyId, txn); if (x) return x; } catch { }
  // 1. כללים שהמשתמש לימד
  const rules = db.prepare('SELECT r.*, a.name AS account_name, a.code FROM rules r JOIN accounts a ON a.id = r.account_id WHERE r.company_id = ? ORDER BY LENGTH(pattern) DESC').all(companyId);
  for (const r of rules) if (desc.includes(r.pattern)) return { type: 'rule', account_id: r.account_id, account_name: `${r.code} ${r.account_name}`, vat_pct: r.vat_pct, rule_id: r.id, confidence: 'high' };
  // 2. מסמך פתוח באותו סכום
  const amt = Math.abs(txn.amount);
  const kind = txn.amount > 0 ? 'sale_invoice' : 'purchase_invoice';
  const docs = db.prepare(`SELECT id, number, contact_name, total - paid_amount AS open, date FROM documents
    WHERE company_id = ? AND kind = ? AND status = 'open' AND ABS((total - paid_amount) - ?) <= 100 ORDER BY ABS(julianday(date) - julianday(?)) LIMIT 3`)
    .all(companyId, kind, amt, txn.date);
  if (docs.length) {
    const named = docs.find(d => d.contact_name && desc.includes(d.contact_name.split(' ')[0]));
    const d = named || docs[0];
    return { type: 'document', document_id: d.id, label: `${kind === 'sale_invoice' ? 'תקבול על חשבונית' : 'תשלום לספק על חשבונית'} ${d.number || ''} - ${d.contact_name || ''}`, confidence: named || docs.length === 1 ? 'high' : 'medium' };
  }
  // 3. כללים מובנים
  for (const b of BUILTIN) {
    if (b.re.test(desc)) {
      const a = b.role ? db.prepare('SELECT id, code, name FROM accounts WHERE company_id = ? AND role = ?').get(companyId, b.role)
        : L.accountByCode(db, companyId, b.code);
      if (a) return { type: 'builtin', account_id: a.id, account_name: `${a.code} ${a.name}`, vat_pct: 0, confidence: 'medium', label: b.label };
    }
  }
  return null;
}

function listTxns(db, companyId, { bankAccountId, status, from, to, q, limit = 500 } = {}) {
  const w = ['ba.company_id = ?']; const a = [companyId];
  if (bankAccountId) { w.push('bt.bank_account_id = ?'); a.push(bankAccountId); }
  if (status) { w.push('bt.status = ?'); a.push(status); }
  if (from) { w.push('bt.date >= ?'); a.push(from); }
  if (to) { w.push('bt.date <= ?'); a.push(to); }
  if (q) { w.push('bt.description LIKE ?'); a.push(`%${q}%`); }
  const rows = db.prepare(`SELECT bt.*, ba.name AS bank_name, ba.kind AS bank_kind FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
    WHERE ${w.join(' AND ')} ORDER BY bt.date DESC, bt.id DESC LIMIT ?`).all(...a, limit);
  for (const r of rows) if (r.status === 'new') r.suggestion = suggest(db, companyId, r);
  return rows;
}

// רישום תנועה. opts: {account_id, vat_pct, document_id, description, learn}
function postTxn(db, companyId, txnId, opts = {}) {
  const t = db.prepare(`SELECT bt.*, ba.account_id AS bank_ledger, ba.company_id FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ?`).get(txnId);
  if (!t || t.company_id !== companyId) throw L.httpErr(404, 'תנועה לא נמצאה');
  if (t.status !== 'new') throw L.httpErr(400, 'התנועה כבר טופלה');
  const amt = Math.abs(t.amount); const incoming = t.amount > 0;
  const tx = db.transaction(() => {
    let lines; let docId = null;
    const desc = opts.description || t.description;
    if (opts.document_id) {
      const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(opts.document_id, companyId);
      if (!doc) throw L.httpErr(404, 'מסמך לא נמצא');
      const ctl = L.accountByRole(db, companyId, doc.kind.startsWith('sale') ? 'customers' : 'suppliers').id;
      lines = incoming ? [{ account_id: t.bank_ledger, debit: amt }, { account_id: ctl, credit: amt }]
        : [{ account_id: ctl, debit: amt }, { account_id: t.bank_ledger, credit: amt }];
      docId = doc.id;
      // תשלום לספק שנוכה ממנו מס במקור: הספק נסגר על הסכום המלא, והניכוי נרשם כחוב לרשות (102)
      let wht = 0;
      if (!incoming && doc.kind === 'purchase_invoice') {
        const contact = doc.contact_id ? db.prepare('SELECT * FROM contacts WHERE id = ?').get(doc.contact_id) : null;
        const w = require('./sales').supplierWht(doc, contact, t.date);
        if (opts.wht != null && opts.wht !== '') wht = L.toAg(opts.wht);
        else if (w.wht && Math.abs(amt + w.wht - (doc.total - doc.paid_amount)) <= 100) wht = w.wht; // הבנק שילם בדיוק את הנטו
        if (wht) { lines[0].debit += wht; lines.push({ account_id: L.accountByRole(db, companyId, 'tax_withheld').id, credit: wht, memo: 'ניכוי במקור מספק' }); }
      }
      D.applyPayment(db, doc.id, amt + wht, companyId);
    } else {
      if (!opts.account_id) throw L.httpErr(400, 'בחר חשבון לשיוך');
      const accountId = Number(opts.account_id);
      // מלכ"ר לא מקזז ולא גובה מע"מ — כל הסכום הוא הוצאה/הכנסה
      const vatPct = require('./nonprofit').noVat(db, companyId) ? 0 : Number(opts.vat_pct || 0);
      if (incoming) {
        lines = [{ account_id: t.bank_ledger, debit: amt }, { account_id: accountId, credit: amt }];
        const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
        if (acc && acc.type === 'income' && acc.taxable && vatPct) { // הכנסה עם מע"מ ישירות מהבנק
          const rate = taxparams.get(db, Number(t.date.slice(0, 4))).vatRate;
          const vat = Math.round(amt * rate / (100 + rate));
          lines = [{ account_id: t.bank_ledger, debit: amt }, { account_id: accountId, credit: amt - vat }, { account_id: L.accountByRole(db, companyId, 'vat_out').id, credit: vat }];
        }
      } else {
        let vat = 0;
        if (vatPct > 0) {
          const rate = taxparams.get(db, Number(t.date.slice(0, 4))).vatRate;
          vat = D.vatPart(Math.round(amt * rate / (100 + rate)), vatPct);
        }
        lines = [{ account_id: accountId, debit: amt - vat }, { account_id: t.bank_ledger, credit: amt }];
        if (vat) lines.push({ account_id: L.accountByRole(db, companyId, 'vat_in').id, debit: vat });
      }
    }
    const entryId = L.postEntry(db, companyId, { date: t.date, ref: t.reference || null, description: desc, source: 'bank', source_id: t.id, lines });
    db.prepare(`UPDATE bank_txns SET status = 'posted', entry_id = ?, document_id = ? WHERE id = ?`).run(entryId, docId, t.id);
    if (opts.learn && opts.account_id && opts.pattern) {
      const exists = db.prepare('SELECT id FROM rules WHERE company_id = ? AND pattern = ?').get(companyId, opts.pattern);
      if (exists) db.prepare('UPDATE rules SET account_id = ?, vat_pct = ? WHERE id = ?').run(opts.account_id, Number(opts.vat_pct || 0), exists.id);
      else db.prepare('INSERT INTO rules(company_id, pattern, account_id, vat_pct) VALUES (?,?,?,?)').run(companyId, opts.pattern, opts.account_id, Number(opts.vat_pct || 0));
    }
    if (opts.rule_id) db.prepare('UPDATE rules SET times_used = times_used + 1 WHERE id = ?').run(opts.rule_id);
    if (opts.cross_id) require('./cards').linkPayer(db, opts.cross_id, entryId);
    return entryId;
  });
  return tx();
}

// רישום אוטומטי של כל התנועות עם הצעה בביטחון גבוה
function autoPost(db, companyId, { bankAccountId } = {}) {
  const list = listTxns(db, companyId, { bankAccountId, status: 'new', limit: 5000 });
  let posted = 0; const errors = [];
  for (const t of list) {
    const s = t.suggestion;
    if (!s || s.confidence !== 'high') continue;
    try {
      postTxn(db, companyId, t.id, s.type === 'document' ? { document_id: s.document_id } : { account_id: s.account_id, vat_pct: s.vat_pct, rule_id: s.rule_id, cross_id: s.cross_id });
      posted++;
    } catch (e) { errors.push(`${t.date} ${t.description}: ${e.message}`); }
  }
  return { posted, errors };
}

function unpostTxn(db, companyId, txnId) {
  const t = db.prepare(`SELECT bt.*, ba.company_id FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ?`).get(txnId);
  if (!t || t.company_id !== companyId) throw L.httpErr(404, 'תנועה לא נמצאה');
  if (t.document_id && db.prepare('SELECT 1 FROM documents WHERE id = ? AND from_txn = ?').get(t.document_id, t.id)) throw L.httpErr(400, 'התנועה נסגרה מול קבלה על תרומה. כדי לבטל — בטל את הקבלה.');
  const tx = db.transaction(() => {
    if (t.entry_id) L.deleteEntry(db, t.entry_id);
    if (t.document_id) {
      const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(t.document_id);
      if (d) { const paid = Math.max(0, d.paid_amount - Math.abs(t.amount)); db.prepare('UPDATE documents SET paid_amount = ?, status = ? WHERE id = ?').run(paid, paid >= d.total ? 'paid' : 'open', d.id); }
    }
    db.prepare(`UPDATE bank_txns SET status = 'new', entry_id = NULL, document_id = NULL WHERE id = ?`).run(txnId);
  });
  tx();
}

function ignoreTxn(db, companyId, txnId, ignore = true) {
  db.prepare(`UPDATE bank_txns SET status = ? WHERE id = ? AND status IN ('new','ignored') AND bank_account_id IN (SELECT id FROM bank_accounts WHERE company_id = ?)`)
    .run(ignore ? 'ignored' : 'new', txnId, companyId);
}

// התאמת בנק: יתרה לפי הספרים מול יתרה אחרונה בקובץ
function reconciliation(db, bankAccountId) {
  const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ?').get(bankAccountId);
  const last = db.prepare('SELECT date, balance FROM bank_txns WHERE bank_account_id = ? AND balance IS NOT NULL ORDER BY date DESC, id DESC LIMIT 1').get(bankAccountId);
  const books = L.balanceOf(db, ba.account_id, last ? last.date : null);
  const pending = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM bank_txns WHERE bank_account_id = ? AND status = 'new'`).get(bankAccountId);
  // יתרת הפתיחה שמשתמעת מהקובץ: היתרה אחרי התנועה הראשונה פחות סכומה
  const first = db.prepare('SELECT date, amount, balance FROM bank_txns WHERE bank_account_id = ? AND balance IS NOT NULL ORDER BY date, id LIMIT 1').get(bankAccountId);
  let openingGap = null, openingDate = null;
  if (first) {
    const d = new Date(first.date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); openingDate = d.toISOString().slice(0, 10);
    const implied = (first.balance - first.amount) * (ba.kind === 'bank' ? 1 : -1);
    openingGap = implied - L.balanceOf(db, ba.account_id, openingDate);
  }
  return { openingGap, openingDate, bank: ba, statementDate: last ? last.date : null, statementBalance: last ? last.balance : null, booksBalance: books, pendingCount: pending.n, pendingSum: pending.s,
    difference: last ? last.balance - books : null };
}

function createBankAccount(db, companyId, data) {
  const kind = data.kind === 'credit_card' ? 'credit_card' : 'bank';
  const tx = db.transaction(() => {
    // לכל חשבון בנק/כרטיס נפתח כרטיס נפרד בהנהלת החשבונות
    const prefix = kind === 'bank' ? '11' : '23';
    const used = db.prepare(`SELECT code FROM accounts WHERE company_id = ? AND code LIKE ?`).all(companyId, prefix + '__').map(r => Number(r.code));
    let code = Number(prefix + '01'); while (used.includes(code)) code++;
    const label = `${kind === 'bank' ? 'בנק' : 'כרטיס אשראי'} ${data.name}${data.number ? ' ' + data.number : ''}`;
    const accId = L.createAccount(db, companyId, { code: String(code), name: label, type: kind === 'bank' ? 'asset' : 'liability', role: kind === 'bank' ? 'bank' : 'credit_card', group_name: kind === 'bank' ? 'בנקים' : 'כרטיסי אשראי' });
    const r = db.prepare('INSERT INTO bank_accounts(company_id, kind, name, bank, branch, number, account_id) VALUES (?,?,?,?,?,?,?)')
      .run(companyId, kind, data.name, data.bank || null, data.branch || null, data.number || null, accId);
    return Number(r.lastInsertRowid);
  });
  return tx();
}

function postOpening(db, companyId, bankAccountId, date, amountAg) {
  const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND company_id = ?').get(bankAccountId, companyId);
  if (!ba) throw L.httpErr(404, 'חשבון לא נמצא');
  const opening = L.accountByRole(db, companyId, 'opening').id;
  return L.postEntry(db, companyId, { date, ref: 'פתיחה', description: `יתרת פתיחה ${ba.name}`, source: 'opening',
    lines: amountAg > 0 ? [{ account_id: ba.account_id, debit: amountAg }, { account_id: opening, credit: amountAg }] : [{ account_id: opening, debit: -amountAg }, { account_id: ba.account_id, credit: -amountAg }] });
}

module.exports = { postOpening, parseStatement, importStatement, listTxns, suggest, postTxn, autoPost, unpostTxn, ignoreTxn, reconciliation, createBankAccount, parseDate, parseNum, detectColumns };
