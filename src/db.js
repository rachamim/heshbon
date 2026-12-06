// מסד הנתונים: SQLite בקובץ אחד. כל הסכומים נשמרים באגורות (מספר שלם) כדי למנוע שגיאות עיגול.
const path = require('path');
const fs = require('fs');
const Database = require('./sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  vat_id TEXT,                 -- ח.פ / ע.מ
  deductions_file TEXT,        -- תיק ניכויים
  address TEXT,
  phone TEXT,
  email TEXT,
  vat_period TEXT NOT NULL DEFAULT 'bimonthly', -- monthly | bimonthly
  advance_rate REAL NOT NULL DEFAULT 0,          -- שיעור מקדמות מס הכנסה באחוזים
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,          -- asset | liability | equity | income | cogs | expense | finance | other
  role TEXT,                   -- תפקיד מערכתי: bank, customers, suppliers, vat_out, vat_in, vat_in_assets, vat_payable, ...
  group_name TEXT,             -- קבוצה במאזן בוחן
  taxable INTEGER DEFAULT 1,   -- להכנסות: 1 חייב במע"מ, 0 פטור/אפס
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(company_id, code)
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  date TEXT NOT NULL,          -- YYYY-MM-DD
  ref TEXT,
  description TEXT,
  source TEXT NOT NULL DEFAULT 'manual', -- manual | document | bank | payroll | vat | advance | import | opening
  source_id INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_je_company_date ON journal_entries(company_id, date);

CREATE TABLE IF NOT EXISTS journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  debit INTEGER NOT NULL DEFAULT 0,
  credit INTEGER NOT NULL DEFAULT 0,
  memo TEXT
);
CREATE INDEX IF NOT EXISTS ix_jl_entry ON journal_lines(entry_id);
CREATE INDEX IF NOT EXISTS ix_jl_account ON journal_lines(account_id);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL DEFAULT 'customer', -- customer | supplier | both
  name TEXT NOT NULL,
  tax_id TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  default_account_id INTEGER REFERENCES accounts(id),
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL,          -- sale_invoice | sale_invoice_receipt | sale_receipt | sale_credit | purchase_invoice | purchase_credit
  number TEXT,
  date TEXT NOT NULL,
  due_date TEXT,
  contact_id INTEGER REFERENCES contacts(id),
  contact_name TEXT,
  contact_tax_id TEXT,
  description TEXT,
  net INTEGER NOT NULL DEFAULT 0,
  vat INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  vat_rate REAL NOT NULL DEFAULT 18,
  vat_deductible_pct REAL NOT NULL DEFAULT 100, -- לרכישות: כמה מהמע"מ מותר בקיזוז
  is_asset INTEGER NOT NULL DEFAULT 0,          -- תשומות ציוד
  account_id INTEGER REFERENCES accounts(id),   -- חשבון הכנסה/הוצאה
  payment_method TEXT,
  allocation_number TEXT,      -- מספר הקצאה (חשבוניות ישראל)
  file_name TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | paid | cancelled
  paid_amount INTEGER NOT NULL DEFAULT 0,
  entry_id INTEGER REFERENCES journal_entries(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_doc_company ON documents(company_id, date);

CREATE TABLE IF NOT EXISTS document_lines (
  id INTEGER PRIMARY KEY,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  description TEXT,
  quantity REAL NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS doc_sequences (
  company_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  next_number INTEGER NOT NULL,
  PRIMARY KEY(company_id, kind)
);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL DEFAULT 'bank', -- bank | credit_card
  name TEXT NOT NULL,
  bank TEXT,
  branch TEXT,
  number TEXT,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS bank_txns (
  id INTEGER PRIMARY KEY,
  bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  date TEXT NOT NULL,
  value_date TEXT,
  description TEXT,
  reference TEXT,
  amount INTEGER NOT NULL,     -- חיובי = כסף נכנס, שלילי = כסף יוצא
  balance INTEGER,
  hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', -- new | posted | ignored
  entry_id INTEGER REFERENCES journal_entries(id),
  document_id INTEGER REFERENCES documents(id),
  import_batch TEXT,
  UNIQUE(bank_account_id, hash)
);

CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  pattern TEXT NOT NULL,       -- טקסט שמופיע בתיאור התנועה
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  vat_pct REAL NOT NULL DEFAULT 0, -- אם התנועה כוללת מע"מ לקיזוז (למשל דלק 66.67)
  description TEXT,
  times_used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  id_number TEXT,
  start_date TEXT,
  end_date TEXT,
  position TEXT,
  base_salary INTEGER NOT NULL DEFAULT 0,   -- ברוטו חודשי באגורות
  credit_points REAL NOT NULL DEFAULT 2.25,
  pension_employee_pct REAL NOT NULL DEFAULT 6,
  pension_employer_pct REAL NOT NULL DEFAULT 6.5,
  severance_pct REAL NOT NULL DEFAULT 6,
  study_employee_pct REAL NOT NULL DEFAULT 0,
  study_employer_pct REAL NOT NULL DEFAULT 0,
  car_value INTEGER NOT NULL DEFAULT 0,     -- שווי רכב חודשי באגורות
  bank_details TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  period TEXT NOT NULL,        -- YYYY-MM
  status TEXT NOT NULL DEFAULT 'draft', -- draft | posted
  entry_id INTEGER REFERENCES journal_entries(id),
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(company_id, period)
);

CREATE TABLE IF NOT EXISTS payslips (
  id INTEGER PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id INTEGER NOT NULL REFERENCES employees(id),
  gross INTEGER NOT NULL,
  extras INTEGER NOT NULL DEFAULT 0,     -- תוספות חייבות (שעות נוספות, בונוס)
  deductions_other INTEGER NOT NULL DEFAULT 0, -- ניכויים אחרים מהנטו
  data TEXT NOT NULL           -- JSON מלא של החישוב
);

CREATE TABLE IF NOT EXISTS filings (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  kind TEXT NOT NULL,          -- vat | advance | withholding | ni | annual | other
  period TEXT NOT NULL,        -- YYYY-MM (סוף התקופה) או YYYY
  due_date TEXT,
  amount INTEGER,
  status TEXT NOT NULL DEFAULT 'open', -- open | filed | paid
  confirmation TEXT,
  notes TEXT,
  entry_id INTEGER REFERENCES journal_entries(id),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(company_id, kind, period)
);

CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id),
  title TEXT NOT NULL,
  due_date TEXT,
  done INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tax_params (
  year INTEGER PRIMARY KEY,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS inbox_items (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id),
  source TEXT NOT NULL,           -- upload | email | folder
  file_name TEXT NOT NULL,        -- שם הקובץ בתיקיית הקבצים
  original_name TEXT,
  mime TEXT,
  size INTEGER,
  sha1 TEXT UNIQUE,
  from_addr TEXT,
  subject TEXT,
  received_at TEXT,
  kind TEXT,                      -- purchase_invoice | work_order | receipt | other
  status TEXT NOT NULL DEFAULT 'new', -- new | done | ignored
  extracted TEXT,                 -- JSON מהקריאה האוטומטית
  extract_error TEXT,
  document_id INTEGER REFERENCES documents(id),
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_inbox_status ON inbox_items(status, created_at);

CREATE TABLE IF NOT EXISTS cheques (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  direction TEXT NOT NULL,        -- out = נתנו לספק | in = קיבלנו מלקוח
  number TEXT,
  bank_account_id INTEGER REFERENCES bank_accounts(id),
  contact_name TEXT,
  amount INTEGER NOT NULL,        -- אגורות
  issue_date TEXT,
  due_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | cleared | bounced | cancelled
  cleared_txn_id INTEGER REFERENCES bank_txns(id),
  source TEXT,
  note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_cheques ON cheques(company_id, status, due_date);

CREATE TABLE IF NOT EXISTS cashflow_items (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  amount INTEGER NOT NULL,        -- חיובי נכנס, שלילי יוצא
  day_of_month INTEGER NOT NULL DEFAULT 1,
  end_date TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  details TEXT,
  priority TEXT NOT NULL DEFAULT 'normal', -- urgent | normal | idea
  screen TEXT,                    -- באיזה מסך
  status TEXT NOT NULL DEFAULT 'sent', -- sent | done | rejected
  sent_ok INTEGER NOT NULL DEFAULT 0,
  answer TEXT,
  version TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS parties (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'person',   -- person (בעל מניות / קרוב) | company (אחת החברות שלנו) | external (חברה קשורה חיצונית)
  id_number TEXT,
  company_id INTEGER REFERENCES companies(id),
  hints TEXT,                             -- מילים לזיהוי בתנועות בנק (שם, מספר חשבון), מופרדות בפסיק
  address TEXT,
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS holdings (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  party_id INTEGER NOT NULL REFERENCES parties(id),
  percent REAL NOT NULL DEFAULT 0,
  is_controlling INTEGER NOT NULL DEFAULT 0,
  is_director INTEGER NOT NULL DEFAULT 0,
  UNIQUE(company_id, party_id)
);
CREATE TABLE IF NOT EXISTS loan_agreements (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  party_id INTEGER NOT NULL REFERENCES parties(id),
  direction TEXT NOT NULL,                -- to_party (החברה מלווה) | from_party (בעל המניות/החברה הקשורה מלווה לחברה)
  amount INTEGER NOT NULL,
  date TEXT NOT NULL,
  interest_mode TEXT NOT NULL DEFAULT 'section3t', -- section3t | none | fixed
  interest_rate REAL,
  linkage TEXT DEFAULT 'none',
  term_months INTEGER,
  repayment TEXT,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | signed
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS company_docs (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  year INTEGER,
  kind TEXT NOT NULL DEFAULT 'other',   -- audited | trial | annual | tax | bank | other
  title TEXT NOT NULL,
  file_name TEXT NOT NULL,
  original_name TEXT,
  mime TEXT,
  size INTEGER,
  sha1 TEXT,
  source TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sheets (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id),
  file_name TEXT NOT NULL,
  sheet_name TEXT,
  file_sha1 TEXT,
  kind TEXT NOT NULL DEFAULT 'other',
  headers TEXT,
  rows TEXT,
  row_count INTEGER NOT NULL DEFAULT 0,
  search_text TEXT,
  summary TEXT,
  status TEXT NOT NULL DEFAULT 'new',   -- new | imported | archived
  imported TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_sheets_sha ON sheets(file_sha1);

CREATE TABLE IF NOT EXISTS wa_chats (
  jid TEXT PRIMARY KEY,
  name TEXT,
  media_count INTEGER NOT NULL DEFAULT 0,
  last_at TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE,
  pw_salt TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user', -- admin | user
  active INTEGER NOT NULL DEFAULT 1,
  must_change INTEGER NOT NULL DEFAULT 0,
  last_login TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS connections (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL,             -- imap | bank_folder
  name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  last_run TEXT,
  last_status TEXT,
  state TEXT NOT NULL DEFAULT '{}',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  at TEXT DEFAULT (datetime('now')),
  company_id INTEGER,
  action TEXT NOT NULL,
  details TEXT
);
`;

function open(file) {
  const dbFile = file || process.env.DB_FILE || path.join(__dirname, '..', 'data', 'heshbon.db');
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new Database(dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  // הרחבות סכמה לגרסאות קודמות
  const cols = db.prepare('PRAGMA table_info(companies)').all().map(c => c.name);
  if (!cols.includes('start_date')) db.exec('ALTER TABLE companies ADD COLUMN start_date TEXT');
  const scols = db.prepare('PRAGMA table_info(sessions)').all().map(c => c.name);
  if (!scols.includes('user_id')) db.exec('ALTER TABLE sessions ADD COLUMN user_id INTEGER');
  const acols = db.prepare('PRAGMA table_info(audit_log)').all().map(c => c.name);
  if (!acols.includes('user_name')) db.exec('ALTER TABLE audit_log ADD COLUMN user_name TEXT');
  // מעבר מסיסמה אחת למשתמשים: הסיסמה הקיימת הופכת למשתמש "admin"
  const legacy = (k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
  if (!db.prepare('SELECT 1 FROM users LIMIT 1').get() && legacy('pw_hash')) {
    db.prepare(`INSERT INTO users(name, username, pw_salt, pw_hash, role) VALUES ('מנהל', 'admin', ?, ?, 'admin')`).run(legacy('pw_salt'), legacy('pw_hash'));
  }
  // תנאי העסקה לפי ההסכם
  const ecols = db.prepare('PRAGMA table_info(employees)').all().map(c => c.name);
  const addE = (col, def) => { if (!ecols.includes(col)) db.exec(`ALTER TABLE employees ADD COLUMN ${col} ${def}`); };
  addE('pay_type', "TEXT NOT NULL DEFAULT 'monthly'");
  addE('address', 'TEXT'); addE('work_days', 'REAL'); addE('vacation_balance', 'REAL'); addE('sick_balance', 'REAL');   // monthly | hourly
  addE('hourly_rate', 'INTEGER NOT NULL DEFAULT 0');     // אגורות לשעה
  addE('hours_per_month', 'REAL NOT NULL DEFAULT 182');
  addE('travel_monthly', 'INTEGER NOT NULL DEFAULT 0');  // החזר נסיעות חודשי, אגורות
  addE('other_allowances', 'INTEGER NOT NULL DEFAULT 0');// תוספות קבועות חייבות (טלפון, אש"ל…), אגורות
  addE('vacation_days', 'REAL NOT NULL DEFAULT 0');      // ימי חופשה בשנה
  addE('recuperation_days', 'REAL NOT NULL DEFAULT 0');  // ימי הבראה בשנה
  addE('pension_fund', 'TEXT');
  addE('study_fund', 'TEXT');
  addE('agreement_file', 'TEXT');
  addE('agreement_summary', 'TEXT');
  const bcols = db.prepare('PRAGMA table_info(bank_accounts)').all().map(c => c.name);
  if (!bcols.includes('provider')) db.exec('ALTER TABLE bank_accounts ADD COLUMN provider TEXT');
  const ccols = db.prepare('PRAGMA table_info(contacts)').all().map(c => c.name);
  for (const [c, d] of [['payment_terms', 'TEXT'], ['contact_person', 'TEXT'], ['notes', 'TEXT'], ['source', 'TEXT']]) if (!ccols.includes(c)) db.exec(`ALTER TABLE contacts ADD COLUMN ${c} ${d}`);
  const accCols = db.prepare('PRAGMA table_info(accounts)').all().map(c => c.name);
  if (!accCols.includes('party_id')) db.exec('ALTER TABLE accounts ADD COLUMN party_id INTEGER');
  const docCols = db.prepare('PRAGMA table_info(documents)').all().map(c => c.name);
  if (!docCols.includes('reminded_at')) db.exec('ALTER TABLE documents ADD COLUMN reminded_at TEXT');
  { const uc = db.prepare('PRAGMA table_info(users)').all().map(c => c.name); if (!uc.includes('email')) db.exec('ALTER TABLE users ADD COLUMN email TEXT'); }
  db.exec(`CREATE TABLE IF NOT EXISTS password_resets (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0)`);
  if (!cols.includes('entity_type')) db.exec("ALTER TABLE companies ADD COLUMN entity_type TEXT NOT NULL DEFAULT 'company'");
  db.exec(`UPDATE accounts SET type = 'liability' WHERE role = 'suspense' AND type = 'other'`);
  db.exec(`UPDATE accounts SET taxable = 0 WHERE type = 'income' AND taxable = 1 AND company_id IN (SELECT id FROM companies WHERE entity_type = 'nonprofit')`);
  if (!docCols.includes('project')) db.exec('ALTER TABLE documents ADD COLUMN project TEXT');
  const jeCols = db.prepare('PRAGMA table_info(journal_entries)').all().map(c => c.name);
  if (!jeCols.includes('reversed_by')) db.exec('ALTER TABLE journal_entries ADD COLUMN reversed_by INTEGER');
  if (!jeCols.includes('reverses')) db.exec('ALTER TABLE journal_entries ADD COLUMN reverses INTEGER');
  const uCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!uCols.includes('company_ids')) db.exec('ALTER TABLE users ADD COLUMN company_ids TEXT');
  const fCols = db.prepare('PRAGMA table_info(filings)').all().map(c => c.name);
  if (!fCols.includes('wht_offset')) db.exec('ALTER TABLE filings ADD COLUMN wht_offset INTEGER NOT NULL DEFAULT 0');
  const ctCols = db.prepare('PRAGMA table_info(contacts)').all().map(c => c.name);
  for (const [c, t] of [['wht_rate', 'REAL'], ['wht_valid_until', 'TEXT']]) if (!ctCols.includes(c)) db.exec(`ALTER TABLE contacts ADD COLUMN ${c} ${t}`);
  for (const [c, t] of [['currency', 'TEXT'], ['fx_rate', 'REAL'], ['total_fx', 'INTEGER'], ['wht', 'INTEGER NOT NULL DEFAULT 0'], ['ref_doc_id', 'INTEGER'], ['cancel_reason', 'TEXT'], ['cancelled_at', 'TEXT'], ['is_opening', 'INTEGER NOT NULL DEFAULT 0']]) if (!docCols.includes(c)) db.exec(`ALTER TABLE documents ADD COLUMN ${c} ${t}`);
  if (!docCols.includes('invoice_link')) db.exec('ALTER TABLE documents ADD COLUMN invoice_link INTEGER NOT NULL DEFAULT 0');
  if (!docCols.includes('reminders')) db.exec('ALTER TABLE documents ADD COLUMN reminders INTEGER NOT NULL DEFAULT 0');
  // משק בית: מי בעל הבית (צד קשור מסוג אדם) — כדי שחוב בין משק הבית לחברה יירשם מול האדם
  if (!cols.includes('owner_party_id')) db.exec('ALTER TABLE companies ADD COLUMN owner_party_id INTEGER');
  // כרטיסי אשראי: של מי הכרטיס (חברה / משק בית). משמש לרישום הלוואת בעלים אוטומטית.
  db.exec(`CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY,
    last4 TEXT NOT NULL,
    label TEXT,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(last4, company_id)
  )`);
  // תשלום שבוצע בכרטיס של ישות אחת עבור הוצאה של ישות אחרת
  db.exec(`CREATE TABLE IF NOT EXISTS cross_payments (
    id INTEGER PRIMARY KEY,
    document_id INTEGER NOT NULL REFERENCES documents(id),
    expense_company_id INTEGER NOT NULL,   -- של מי ההוצאה
    payer_company_id INTEGER NOT NULL,     -- בכרטיס של מי שולם
    card_id INTEGER,
    amount INTEGER NOT NULL,
    date TEXT NOT NULL,
    entry_expense INTEGER,                 -- הרישום בספרי בעל ההוצאה
    entry_payer INTEGER,                   -- הרישום בספרי המשלם
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  // מרכז תשלומים: חשבונות שצריך לשלם (חשמל, ארנונה, טסט, דוחות, מסים)
  db.exec(`CREATE TABLE IF NOT EXISTS bills (
    id INTEGER PRIMARY KEY,
    company_id INTEGER REFERENCES companies(id),
    payee TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'other',    -- electricity | water | arnona | gas | vehicle_license | fine | tax | insurance | phone | other
    ref TEXT,                              -- מספר חשבון / מספר דוח / מספר נכס לתשלום
    amount INTEGER,
    due_date TEXT,
    pay_url TEXT,
    status TEXT NOT NULL DEFAULT 'open',   -- open | paid | cancelled
    paid_at TEXT,
    inbox_id INTEGER,
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
  // קובץ שנכנס בלי קריאה אוטומטית (ייבוא גדול) — נקרא רק כשמבקשים, כדי לא לשלם על כל קובץ
  if (!db.prepare('PRAGMA table_info(inbox_items)').all().some(c => c.name === 'no_ai')) db.exec('ALTER TABLE inbox_items ADD COLUMN no_ai INTEGER NOT NULL DEFAULT 0');
  // ווטסאפ: הודעות עם קבצים מההיסטוריה (סריקה אחורה). שומרים את ההודעה כדי להוריד את הקובץ גם אחרי שבוחרים צ'אט.
  db.exec(`CREATE TABLE IF NOT EXISTS wa_history (
    id TEXT PRIMARY KEY,                 -- מזהה ההודעה בווטסאפ
    jid TEXT NOT NULL,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,                  -- image | document
    msg TEXT NOT NULL,                   -- ההודעה (JSON) לצורך הורדה
    status TEXT NOT NULL DEFAULT 'pending', -- pending | done | failed
    error TEXT
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS payees (name TEXT PRIMARY KEY, kind TEXT, pay_url TEXT)`);
  require('./taxparams').seed(db);
  require('./classify').init(db);
  require('./missing').init(db);
  require('./donations').init(db);
  require('./alerts').init(db);
  require('./migrate').init(db);
  return db;
}

// מי עשה את הפעולה (נקבע לכל בקשה בשרת)
const { AsyncLocalStorage } = require('node:async_hooks');
const who = new AsyncLocalStorage();
function audit(db, companyId, action, details) {
  const u = who.getStore();
  db.prepare('INSERT INTO audit_log(company_id, action, details, user_name) VALUES (?,?,?,?)')
    .run(companyId || null, action, details ? JSON.stringify(details) : null, u ? u.name : null);
}

module.exports = { open, audit, who };
