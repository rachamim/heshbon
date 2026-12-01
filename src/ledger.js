// לב המערכת: חברות, חשבונות, פקודות יומן כפולות, יתרות ודוחות.
const { audit } = require('./db');

// עזר: שקלים <-> אגורות
// תאריך אמיתי בפורמט YYYY-MM-DD (לא 2026-13-45)
const validDate = (s) => { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };
// תקופת מע"מ שכבר דווחה: פקודה שנוגעת במע"מ או בהכנסות לא נרשמת ולא נמחקת בתוכה
function lockedPeriod(db, companyId, date, accountIds) {
  if (!accountIds.length) return null;
  const touches = db.prepare(`SELECT COUNT(*) n FROM accounts WHERE id IN (${accountIds.map(() => '?').join(',')}) AND (role IN ('vat_out','vat_in','vat_in_assets') OR type = 'income')`).get(...accountIds).n;
  if (!touches) return null;
  const company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId); if (!company) return null;
  const p = require('./tax').periodFor(company, date.slice(0, 7));
  const f = db.prepare(`SELECT 1 FROM filings WHERE company_id = ? AND kind = 'vat' AND period = ? AND status = 'filed'`).get(companyId, p.key);
  return f ? p : null;
}
const toAg = (v) => Math.round(Number(String(v ?? 0).replace(/[,₪\s]/g, '')) * 100) || 0;
const fromAg = (a) => Math.round(a) / 100;

// מבנה חשבונות ברירת מחדל לחברה ישראלית קטנה-בינונית
const DEFAULT_ACCOUNTS = [
  // נכסים
  ['1000', 'קופה', 'asset', 'cash', 'נכסים שוטפים'],
  ['1100', 'בנק (כללי)', 'asset', 'bank', 'נכסים שוטפים'],
  ['1300', 'לקוחות', 'asset', 'customers', 'נכסים שוטפים'],
  ['1350', 'המחאות לגבייה', 'asset', 'checks', 'נכסים שוטפים'],
  ['1400', 'מע"מ תשומות', 'asset', 'vat_in', 'מוסדות'],
  ['1410', 'מע"מ תשומות ציוד', 'asset', 'vat_in_assets', 'מוסדות'],
  ['1450', 'מקדמות מס הכנסה', 'asset', 'advances_paid', 'מוסדות'],
  ['1460', 'ניכוי מס במקור מלקוחות', 'asset', 'wht_received', 'מוסדות'],
  ['1500', 'רכוש קבוע', 'asset', 'fixed_assets', 'רכוש קבוע'],
  ['1590', 'פחת נצבר', 'asset', 'depreciation_acc', 'רכוש קבוע'],
  // התחייבויות
  ['2000', 'ספקים', 'liability', 'suppliers', 'התחייבויות שוטפות'],
  ['2100', 'מע"מ עסקאות', 'liability', 'vat_out', 'מוסדות'],
  ['2150', 'מע"מ לתשלום', 'liability', 'vat_payable', 'מוסדות'],
  ['2160', 'מקדמות מס הכנסה לתשלום', 'liability', 'advances_payable', 'מוסדות'],
  ['2200', 'מס הכנסה ניכויים', 'liability', 'tax_withheld', 'מוסדות'],
  ['2210', 'ביטוח לאומי', 'liability', 'ni_payable', 'מוסדות'],
  ['2220', 'קופות גמל ופנסיה', 'liability', 'pension_payable', 'שכר'],
  ['2230', 'שכר לשלם', 'liability', 'salary_payable', 'שכר'],
  ['2300', 'כרטיסי אשראי (כללי)', 'liability', 'credit_card', 'התחייבויות שוטפות'],
  ['2400', 'הלוואות', 'liability', 'loans', 'התחייבויות לזמן ארוך'],
  ['2500', 'בעלי מניות - חשבון עו"ש', 'liability', 'shareholders', 'בעלי מניות'],
  // הון
  ['3000', 'הון מניות', 'equity', 'share_capital', 'הון'],
  ['3100', 'עודפים', 'equity', 'retained', 'הון'],
  ['3900', 'יתרות פתיחה', 'equity', 'opening', 'הון'],
  // הכנסות
  ['4000', 'הכנסות ממכירות ושירותים', 'income', 'sales', 'הכנסות'],
  ['4100', 'הכנסות פטורות / ייצוא', 'income', 'sales_exempt', 'הכנסות'],
  ['4900', 'הכנסות אחרות', 'income', null, 'הכנסות'],
  // עלות המכירות
  ['5000', 'קניות חומרים', 'cogs', 'purchases', 'עלות המכירות'],
  ['5100', 'קבלני משנה', 'cogs', null, 'עלות המכירות'],
  ['5200', 'הובלות', 'cogs', null, 'עלות המכירות'],
  // שכר
  ['6000', 'משכורות', 'expense', 'salaries', 'שכר'],
  ['6010', 'ביטוח לאומי מעסיק', 'expense', 'ni_employer', 'שכר'],
  ['6020', 'פנסיה מעסיק', 'expense', 'pension_employer', 'שכר'],
  ['6030', 'פיצויים', 'expense', 'severance', 'שכר'],
  ['6040', 'קרן השתלמות מעסיק', 'expense', 'study_employer', 'שכר'],
  // הנהלה וכלליות
  ['7000', 'שכר דירה', 'expense', null, 'הנהלה וכלליות'],
  ['7010', 'חשמל ומים', 'expense', null, 'הנהלה וכלליות'],
  ['7020', 'טלפון ואינטרנט', 'expense', null, 'הנהלה וכלליות'],
  ['7030', 'אחזקת רכב', 'expense', null, 'רכב'],
  ['7040', 'דלק', 'expense', null, 'רכב'],
  ['7050', 'ביטוחים', 'expense', null, 'הנהלה וכלליות'],
  ['7060', 'שירותים מקצועיים (רו"ח, עו"ד)', 'expense', null, 'הנהלה וכלליות'],
  ['7070', 'משרדיות', 'expense', null, 'הנהלה וכלליות'],
  ['7080', 'תוכנה ומחשוב', 'expense', null, 'הנהלה וכלליות'],
  ['7090', 'כיבוד ואירוח', 'expense', null, 'הנהלה וכלליות'],
  ['7100', 'נסיעות וחניה', 'expense', null, 'הנהלה וכלליות'],
  ['7110', 'אגרות ומיסים', 'expense', null, 'הנהלה וכלליות'],
  ['7120', 'פרסום ושיווק', 'expense', null, 'מכירה ושיווק'],
  ['7130', 'פחת', 'expense', 'depreciation', 'הנהלה וכלליות'],
  ['7190', 'הוצאות שונות', 'expense', null, 'הנהלה וכלליות'],
  // מימון
  ['8000', 'עמלות בנק', 'finance', 'bank_fees', 'מימון'],
  ['8010', 'ריבית והפרשי הצמדה', 'finance', null, 'מימון'],
  ['8020', 'הפרשי שער', 'finance', null, 'מימון'],
  // אחר
  ['9000', 'הוצאות לא מוכרות', 'other', 'nondeductible', 'הוצאות לא מוכרות'],
  ['9900', 'מעבר - לבירור', 'liability', 'suspense', 'לבירור'],
];

const TYPE_LABELS = { asset: 'נכסים', liability: 'התחייבויות', equity: 'הון', income: 'הכנסות', cogs: 'עלות המכירות', expense: 'הוצאות', finance: 'מימון', other: 'אחר' };

// סוגי ישויות: חברה/עוסק, עמותה, עוסק פטור, משק בית (פרטי — בלי מע"מ ובלי מקדמות)
const ENTITY_TYPES = ['nonprofit', 'exempt', 'household'];

function createCompany(db, data) {
  const tx = db.transaction(() => {
    const r = db.prepare(`INSERT INTO companies(name, vat_id, deductions_file, address, phone, email, vat_period, advance_rate, notes, start_date, entity_type)
      VALUES (@name, @vat_id, @deductions_file, @address, @phone, @email, @vat_period, @advance_rate, @notes, @start_date, @entity_type)`).run({
      entity_type: ENTITY_TYPES.includes(data.entity_type) ? data.entity_type : 'company',
      start_date: data.start_date || new Date().toISOString().slice(0, 8) + '01',
      name: data.name, vat_id: data.vat_id || null, deductions_file: data.deductions_file || null,
      address: data.address || null, phone: data.phone || null, email: data.email || null,
      vat_period: data.vat_period || 'bimonthly', advance_rate: Number(data.advance_rate || 0), notes: data.notes || null
    });
    const id = r.lastInsertRowid;
    if (data.withDefaultAccounts !== false) {
      const ins = db.prepare('INSERT INTO accounts(company_id, code, name, type, role, group_name, taxable) VALUES (?,?,?,?,?,?,?)');
      for (const [code, name, type, role, group] of DEFAULT_ACCOUNTS) ins.run(id, code, name, type, role, group, role === 'sales_exempt' || code === '4900' ? 0 : 1);
    }
    if (['nonprofit', 'household'].includes(data.entity_type) && data.withDefaultAccounts !== false) require('./nonprofit').applyType(db, Number(id));
    audit(db, id, 'company.create', { name: data.name });
    return id;
  });
  return Number(tx());
}

// ספרת ביקורת של ח.פ / עוסק מורשה / ת.ז / מספר עמותה (9 ספרות)
function validTaxId(v) {
  const s = String(v || '').replace(/\D/g, ''); if (!s || s.length > 9) return false;
  const d = s.padStart(9, '0'); let sum = 0;
  for (let i = 0; i < 9; i++) { let x = Number(d[i]) * (i % 2 ? 2 : 1); if (x > 9) x -= 9; sum += x; }
  return sum % 10 === 0 && Number(d) > 0;
}
// פרטים שחייבים להופיע על חשבונית/קבלה: שם, מספר עוסק/ח.פ/עמותה וכתובת
function issuerMissing(db, companyId) {
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId); const miss = [];
  if (!c.vat_id || !validTaxId(c.vat_id)) miss.push('vat_id');
  if (!String(c.address || '').trim()) miss.push('address');
  return miss;
}

function updateCompany(db, id, data) {
  const cur = db.prepare('SELECT * FROM companies WHERE id = ?').get(id);
  if (!cur) throw httpErr(404, 'חברה לא נמצאה');
  if (data.vat_id && String(data.vat_id) !== String(cur.vat_id || '') && !validTaxId(data.vat_id)) throw httpErr(400, 'המספר (ח.פ / עוסק מורשה / עמותה) לא תקין — ספרת הביקורת לא מתאימה. בדוק שהוקלד נכון.');
  const m = { ...cur, ...data };
  db.prepare(`UPDATE companies SET name=@name, vat_id=@vat_id, deductions_file=@deductions_file, address=@address, phone=@phone,
    email=@email, vat_period=@vat_period, advance_rate=@advance_rate, active=@active, notes=@notes, start_date=@start_date, entity_type=@entity_type WHERE id=@id`).run({ ...m, entity_type: ENTITY_TYPES.includes(m.entity_type) ? m.entity_type : 'company', start_date: m.start_date || null, advance_rate: Number(m.advance_rate || 0), id });
  require('./nonprofit').applyType(db, id);
  // שמות נוספים לזיהוי הישות במסמכים (גם באנגלית) — נשמרים כמילות זיהוי של הצד הקשור שלה
  if (data.hints !== undefined) {
    require('./related').ensureCompanyParties(db);
    const homeOwner = (db.prepare(`SELECT owner_party_id FROM companies WHERE id = ? AND entity_type = 'household'`).get(id) || {}).owner_party_id;
    if (homeOwner) db.prepare('UPDATE parties SET hints = ? WHERE id = ?').run(String(data.hints || '').trim() || null, homeOwner);
    else db.prepare(`UPDATE parties SET hints = ? WHERE kind = 'company' AND company_id = ?`).run(String(data.hints || '').trim() || null, id);
  }
  audit(db, id, 'company.update', data);
}

function httpErr(status, message) { const e = new Error(message); e.status = status; return e; }

function accountByRole(db, companyId, role) {
  const a = db.prepare('SELECT * FROM accounts WHERE company_id = ? AND role = ? ORDER BY id LIMIT 1').get(companyId, role);
  if (!a) throw httpErr(400, `חסר חשבון מערכת מסוג "${role}" בחברה. הוסף אותו במסך החשבונות.`);
  return a;
}

function accountByCode(db, companyId, code) {
  return db.prepare('SELECT * FROM accounts WHERE company_id = ? AND code = ?').get(companyId, String(code));
}

function createAccount(db, companyId, data) {
  if (!data.code || !data.name || !data.type) throw httpErr(400, 'חובה למלא קוד, שם וסוג חשבון');
  if (accountByCode(db, companyId, data.code)) throw httpErr(400, `קוד החשבון ${data.code} כבר קיים`);
  if (!TYPE_LABELS[data.type]) throw httpErr(400, 'סוג חשבון לא מוכר');
  if (!String(data.code || '').trim() || !String(data.name || '').trim()) throw httpErr(400, 'חובה קוד ושם לחשבון');
  const r = db.prepare('INSERT INTO accounts(company_id, code, name, type, role, group_name, taxable) VALUES (?,?,?,?,?,?,?)')
    .run(companyId, String(data.code), data.name, data.type, data.role || null, data.group_name || TYPE_LABELS[data.type], data.taxable === 0 ? 0 : 1);
  return Number(r.lastInsertRowid);
}

// רישום פקודת יומן. lines: [{account_id, debit, credit, memo}] בסכומים באגורות.
function postEntry(db, companyId, { date, ref, description, source = 'manual', source_id = null, lines }) {
  if (!validDate(date)) throw httpErr(400, 'תאריך לא תקין');
  const clean = (lines || []).map(l => ({
    account_id: Number(l.account_id), debit: Math.round(l.debit || 0), credit: Math.round(l.credit || 0), memo: l.memo || null
  })).filter(l => l.debit || l.credit);
  if (clean.length < 2) throw httpErr(400, 'פקודת יומן צריכה לפחות שתי שורות');
  if (!['vat', 'advance', 'opening'].includes(source)) { const p = lockedPeriod(db, companyId, date, [...new Set(clean.map(l => l.account_id))]);
    if (p) throw httpErr(400, `תקופת המע"מ ${p.label} כבר דווחה, ולכן אי אפשר לרשום בה. חשבונית ספק שהגיעה באיחור — רושמים בתאריך של התקופה הפתוחה (מותר לקזז עד 6 חודשים). לתיקון התקופה עצמה — פותחים אותה מחדש במסך מע"מ.`); }
  for (const l of clean) {
    if (l.debit < 0 || l.credit < 0) { // סכום שלילי הופך צד
      const d = l.debit, c = l.credit; l.debit = Math.max(0, d) + Math.max(0, -c); l.credit = Math.max(0, c) + Math.max(0, -d);
    }
    const acc = db.prepare('SELECT company_id FROM accounts WHERE id = ?').get(l.account_id);
    if (!acc || acc.company_id !== companyId) throw httpErr(400, 'חשבון לא שייך לחברה');
  }
  const dr = clean.reduce((s, l) => s + l.debit, 0), cr = clean.reduce((s, l) => s + l.credit, 0);
  if (dr !== cr) throw httpErr(400, `הפקודה לא מאוזנת: חובה ${fromAg(dr)} מול זכות ${fromAg(cr)}`);
  const tx = db.transaction(() => {
    const e = db.prepare('INSERT INTO journal_entries(company_id, date, ref, description, source, source_id) VALUES (?,?,?,?,?,?)')
      .run(companyId, date, ref || null, description || null, source, source_id);
    const ins = db.prepare('INSERT INTO journal_lines(entry_id, account_id, debit, credit, memo) VALUES (?,?,?,?,?)');
    for (const l of clean) ins.run(e.lastInsertRowid, l.account_id, l.debit, l.credit, l.memo);
    return Number(e.lastInsertRowid);
  });
  return tx();
}

function deleteEntry(db, entryId, { force = false } = {}) {
  if (!force) { const e = db.prepare('SELECT company_id, date, source FROM journal_entries WHERE id = ?').get(entryId);
    if (e && !['vat', 'advance'].includes(e.source)) { const ids = db.prepare('SELECT account_id FROM journal_lines WHERE entry_id = ?').all(entryId).map(r => r.account_id);
      const p = lockedPeriod(db, e.company_id, e.date, ids); if (p) throw httpErr(400, `תקופת המע"מ ${p.label} כבר דווחה. כדי לשנות בה משהו, פותחים אותה מחדש במסך מע"מ (ומגישים דוח מתקן).`); } }
  // ניתוק הפניות. לא מוחקים מהספרים (הוראות ניהול ספרים): רושמים פקודה הפוכה באותו תאריך, והמקורית נשארת ומסומנת כמבוטלת
  for (const t of ['documents', 'bank_txns', 'payroll_runs', 'filings']) db.prepare(`UPDATE ${t} SET entry_id = NULL WHERE entry_id = ?`).run(entryId);
  const e = db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(entryId); if (!e || e.reversed_by) return;
  const r = db.prepare(`INSERT INTO journal_entries(company_id, date, ref, description, source, source_id, reverses) VALUES (?,?,?,?,?,?,?)`)
    .run(e.company_id, e.date, e.ref, `ביטול: ${e.description || ''}`.slice(0, 300), e.source, e.source_id, e.id);
  const ins = db.prepare('INSERT INTO journal_lines(entry_id, account_id, debit, credit, memo) VALUES (?,?,?,?,?)');
  for (const l of db.prepare('SELECT * FROM journal_lines WHERE entry_id = ?').all(entryId)) ins.run(r.lastInsertRowid, l.account_id, l.credit, l.debit, l.memo);
  db.prepare('UPDATE journal_entries SET reversed_by = ? WHERE id = ?').run(r.lastInsertRowid, entryId);
}

function getEntry(db, id) {
  const e = db.prepare('SELECT * FROM journal_entries WHERE id = ?').get(id);
  if (!e) return null;
  e.lines = db.prepare(`SELECT jl.*, a.code, a.name AS account_name FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE entry_id = ? ORDER BY jl.id`).all(id);
  return e;
}

function listEntries(db, companyId, { from, to, q, limit = 200, offset = 0 } = {}) {
  const where = ['company_id = ?']; const args = [companyId];
  if (from) { where.push('date >= ?'); args.push(from); }
  if (to) { where.push('date <= ?'); args.push(to); }
  if (q) { where.push('(description LIKE ? OR ref LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const rows = db.prepare(`SELECT je.*, (SELECT SUM(debit) FROM journal_lines WHERE entry_id = je.id) AS amount
    FROM journal_entries je WHERE ${where.join(' AND ')} ORDER BY date DESC, id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return rows;
}

// מאזן בוחן: יתרה לכל חשבון עד תאריך (או בטווח)
function trialBalance(db, companyId, { from, to } = {}) {
  let cond = ''; const args = [companyId];
  if (from) { cond += ' AND je.date >= ?'; args.push(from); }
  if (to) { cond += ' AND je.date <= ?'; args.push(to); }
  args.push(companyId);
  const rows = db.prepare(`SELECT a.id, a.code, a.name, a.type, a.role, a.group_name,
      COALESCE(s.debit,0) AS debit, COALESCE(s.credit,0) AS credit
    FROM accounts a
    LEFT JOIN (SELECT jl.account_id, SUM(jl.debit) AS debit, SUM(jl.credit) AS credit
      FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.company_id = ? ${cond} GROUP BY jl.account_id) s ON s.account_id = a.id
    WHERE a.company_id = ? ORDER BY a.code`).all(...args);
  return rows.map(r => ({ ...r, balance: r.debit - r.credit }));
}

// מאזן לתאריך: נכסים מול התחייבויות והון, והרווח המצטבר שטרם הועבר להון
function balanceSheet(db, companyId, date) {
  const tb = trialBalance(db, companyId, { to: date }).filter(r => r.debit || r.credit);
  const pick = (type, sign) => {
    const groups = {};
    for (const r of tb.filter(r => r.type === type)) { const g = r.group_name || TYPE_LABELS[type]; groups[g] = groups[g] || { name: g, total: 0, accounts: [] };
      const amount = sign * r.balance; if (!amount) continue; groups[g].total += amount; groups[g].accounts.push({ id: r.id, code: r.code, name: r.name, amount }); }
    const list = Object.values(groups).filter(g => g.accounts.length); return { groups: list, total: list.reduce((s, g) => s + g.total, 0) };
  };
  const assets = pick('asset', 1), liabilities = pick('liability', -1), equity = pick('equity', -1);
  const retained = -tb.filter(r => ['income', 'cogs', 'expense', 'finance', 'other'].includes(r.type)).reduce((s, r) => s + r.balance, 0);
  return { date, assets, liabilities, equity, retained, totalLiabEq: liabilities.total + equity.total + retained, balanced: Math.abs(assets.total - (liabilities.total + equity.total + retained)) < 2 };
}

// רווח והפסד לתקופה
function profitAndLoss(db, companyId, from, to) {
  const tb = trialBalance(db, companyId, { from, to }).filter(r => ['income', 'cogs', 'expense', 'finance', 'other'].includes(r.type) && (r.debit || r.credit));
  const sum = (types) => tb.filter(r => types.includes(r.type)).reduce((s, r) => s + r.balance, 0);
  const income = -sum(['income']);
  const cogs = sum(['cogs']);
  const expenses = sum(['expense']);
  const finance = sum(['finance']);
  const other = sum(['other']);
  const groups = {};
  for (const r of tb) {
    const g = r.group_name || TYPE_LABELS[r.type];
    groups[g] = groups[g] || { name: g, type: r.type, total: 0, accounts: [] };
    const amount = r.type === 'income' ? -r.balance : r.balance;
    groups[g].total += amount; groups[g].accounts.push({ id: r.id, code: r.code, name: r.name, amount });
  }
  return {
    from, to, income, cogs, gross: income - cogs, expenses, finance, other,
    operating: income - cogs - expenses, profit: income - cogs - expenses - finance - other,
    groups: Object.values(groups)
  };
}

// כרטסת חשבון
function ledgerCard(db, accountId, { from, to } = {}) {
  const acc = db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
  if (!acc) throw httpErr(404, 'חשבון לא נמצא');
  let opening = 0;
  if (from) {
    opening = db.prepare(`SELECT COALESCE(SUM(debit - credit),0) AS b FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE jl.account_id = ? AND je.date < ?`).get(accountId, from).b;
  }
  const args = [accountId]; let cond = '';
  if (from) { cond += ' AND je.date >= ?'; args.push(from); }
  if (to) { cond += ' AND je.date <= ?'; args.push(to); }
  const rows = db.prepare(`SELECT je.id AS entry_id, je.date, je.ref, je.description, je.source, jl.debit, jl.credit, jl.memo
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.account_id = ? ${cond} ORDER BY je.date, je.id, jl.id`).all(...args);
  let bal = opening;
  for (const r of rows) { bal += r.debit - r.credit; r.balance = bal; }
  return { account: acc, opening, closing: bal, rows };
}

function balanceOf(db, accountId, to) {
  return db.prepare(`SELECT COALESCE(SUM(debit - credit),0) AS b FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
    WHERE jl.account_id = ? ${to ? 'AND je.date <= ?' : ''}`).get(...(to ? [accountId, to] : [accountId])).b;
}

module.exports = {
  ENTITY_TYPES, toAg, fromAg, httpErr, validDate, lockedPeriod, validTaxId, issuerMissing, balanceSheet, DEFAULT_ACCOUNTS, TYPE_LABELS,
  createCompany, updateCompany, accountByRole, accountByCode, createAccount,
  postEntry, deleteEntry, getEntry, listEntries, trialBalance, profitAndLoss, ledgerCard, balanceOf
};
