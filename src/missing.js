// חשבוניות חסרות והתאמה אוטומטית לבנק
// 1. חיוב בבנק או באשראי שאין לו חשבונית ← רשימה + מייל לספק (נשלח רק כשלוחצים "שלח")
// 2. תנועה בבנק שתואמת בבירור חשבונית שאושרה ← נסגרת לבד
const L = require('./ledger');

function init(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS missing_ack (
    txn_id INTEGER PRIMARY KEY,
    state TEXT NOT NULL,                  -- none (לא צריך חשבונית) | requested (נשלחה בקשה)
    note TEXT,
    to_addr TEXT,
    at TEXT DEFAULT (datetime('now'))
  )`);
}

const days = (a, b) => Math.abs((new Date(a) - new Date(b)) / 864e5);
// מילים בתיאור התנועה שאינן שם ספק
const NOISE = /^(העברה|העב|הוראת|קבע|חיוב|כרטיס|אשראי|ויזה|visa|mastercard|ישראכרט|מקס|max|לאומי|ב|בע"מ|בעמ|ltd|inc|com|www|il|תשלום|רכישה|זיכוי|הו"ק|ה\.ק|\d+)$/i;
const tokens = (s) => String(s || '').toLowerCase().replace(/["'״׳.,()\-*/\\]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !NOISE.test(w));

// ספק שהתנועה כנראה שייכת לו: איש קשר שמילה משמו מופיעה בתיאור
function guessSupplier(db, companyId, desc) {
  const words = tokens(desc); if (!words.length) return null;
  const cs = db.prepare(`SELECT id, name, email FROM contacts WHERE company_id = ? AND name IS NOT NULL`).all(companyId);
  let best = null, score = 0;
  for (const c of cs) { const cw = tokens(c.name); const s = cw.filter(w => words.some(x => x.includes(w) || w.includes(x))).length; if (s > score) { best = c; score = s; } }
  return best;
}

// התאמה בטוחה לחשבונית: סכום זהה (עד שקל), ואז שם הספק בתיאור או חשבונית יחידה קרובה בזמן
function strictDocMatch(db, companyId, t) {
  const amt = Math.abs(t.amount);
  const kind = t.amount > 0 ? 'sale_invoice' : 'purchase_invoice';
  const docs = db.prepare(`SELECT id, number, contact_name, date FROM documents WHERE company_id = ? AND kind = ? AND status = 'open'
    AND ABS((total - paid_amount) - ?) <= 100`).all(companyId, kind, amt).filter(d => days(d.date, t.date) <= 60);
  if (!docs.length) return null;
  const words = tokens(t.description);
  const named = docs.filter(d => tokens(d.contact_name).some(w => words.some(x => x.includes(w) || w.includes(x))));
  if (named.length === 1) return named[0];
  if (docs.length === 1 && days(docs[0].date, t.date) <= 45) return docs[0];
  return null;
}

// סוגר לבד תנועות שתואמות חשבונית בבירור. מחזיר כמה נסגרו
function autoMatch(db, companyId) {
  const B = require('./bank');
  const txns = db.prepare(`SELECT bt.* FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE ba.company_id = ? AND bt.status = 'new' ORDER BY bt.date`).all(companyId);
  let n = 0;
  for (const t of txns) {
    const d = strictDocMatch(db, companyId, t); if (!d) continue;
    try { B.postTxn(db, companyId, t.id, { document_id: d.id, description: `${t.description || ''} (הותאם אוטומטית)` }); n++; } catch { }
  }
  if (n) require('./db').audit(db, companyId, 'bank.automatch', { n });
  return n;
}
function autoMatchAll(db) { let n = 0; for (const c of db.prepare('SELECT id FROM companies WHERE active = 1').all()) { try { n += autoMatch(db, c.id); } catch { } } return n; }

// חיובים שאין להם חשבונית
const SKIP_DESC = /מע"?מ|ביטוח לאומי|בטוח לאומי|מס הכנסה|מקדמ|ניכויים|משכורת|שכר עבודה|עמלה|עמלת|דמי ניהול חשבון|ריבית|פנסיה|גמל|הלוואה|העברה בין חשבונות|משיכת מזומן|כספומט|מזומן|החזר הלוואה|מס שכר/;
function list(db, companyId, { from, includeAck = false } = {}) {
  from = from || new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const co = db.prepare('SELECT start_date FROM companies WHERE id = ?').get(companyId);
  if (co && co.start_date && co.start_date > from) from = co.start_date;
  const rows = db.prepare(`SELECT bt.id, bt.date, bt.description, bt.amount, bt.status, bt.entry_id, ba.name AS bank_name, ba.kind AS bank_kind, m.state AS ack, m.at AS ack_at, m.to_addr
    FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id LEFT JOIN missing_ack m ON m.txn_id = bt.id
    WHERE ba.company_id = ? AND bt.amount < 0 AND bt.document_id IS NULL AND bt.status != 'ignored' AND bt.date >= ?
    ORDER BY bt.date DESC`).all(companyId, from);
  const B = require('./bank');
  const out = [];
  const inboxOpen = db.prepare(`SELECT id, extracted FROM inbox_items WHERE status = 'new' AND (company_id = ? OR company_id IS NULL) AND extracted IS NOT NULL`).all(companyId)
    .map(r => { try { return { id: r.id, x: JSON.parse(r.extracted) }; } catch { return null; } }).filter(Boolean);
  for (const t of rows) {
    if (SKIP_DESC.test(t.description || '')) continue;
    if (t.ack === 'none' && !includeAck) continue;
    if (t.status === 'posted') {
      // נרשם ישירות להוצאה בלי חשבונית (ולא לשכר / מסים / צד קשור)
      const lines = db.prepare(`SELECT a.type, a.role, a.name FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.entry_id = ? AND jl.debit > 0`).all(t.entry_id);
      if (!lines.some(l => ['expense', 'cogs'].includes(l.type) && !/שכר|עמל|ריבית|ביטוח לאומי|פחת/.test(l.name))) continue;
      if (lines.some(l => ['vat_in', 'vat_in_assets'].includes(l.role))) continue; // מע"מ נוכה — יש מסמך כלשהו
    } else {
      const s = B.suggest(db, companyId, t);
      if (s && ['document', 'builtin', 'cross'].includes(s.type)) continue; // יש חשבונית פתוחה / תשלום למוסד / של ישות אחרת
    }
    const amt = -t.amount;
    const inInbox = inboxOpen.find(i => Math.abs(Math.round(Number(i.x.total || 0) * 100) - amt) <= 100);
    const sup = guessSupplier(db, companyId, t.description);
    out.push({ ...t, amount: amt, in_inbox: inInbox ? inInbox.id : null, supplier: sup ? sup.name : null, supplier_email: sup ? sup.email : null });
  }
  return out;
}
function count(db, companyId) { try { return list(db, companyId).filter(r => !r.in_inbox && r.ack !== 'requested').length; } catch { return 0; } }

function ack(db, companyId, txnId, state, extra = {}) {
  const ok = db.prepare('SELECT 1 FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ? AND ba.company_id = ?').get(Number(txnId), companyId);
  if (!ok) throw L.httpErr(404, 'התנועה לא נמצאה');
  if (!state) { db.prepare('DELETE FROM missing_ack WHERE txn_id = ?').run(Number(txnId)); return; }
  db.prepare(`INSERT INTO missing_ack(txn_id, state, note, to_addr) VALUES (?,?,?,?) ON CONFLICT(txn_id) DO UPDATE SET state = excluded.state, note = excluded.note, to_addr = excluded.to_addr, at = datetime('now')`)
    .run(Number(txnId), state, extra.note || null, extra.to || null);
}

// טיוטת מייל לספק: מבקשים חשבונית על חיוב מסוים
function requestText(db, companyId, txnId) {
  const t = db.prepare(`SELECT bt.*, ba.kind FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ? AND ba.company_id = ?`).get(Number(txnId), companyId);
  if (!t) throw L.httpErr(404, 'התנועה לא נמצאה');
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const sup = guessSupplier(db, companyId, t.description);
  const amt = (Math.abs(t.amount) / 100).toLocaleString('he-IL', { minimumFractionDigits: 2 });
  const dt = new Date(t.date).toLocaleDateString('he-IL');
  const subject = `${c.name} — בקשה לחשבונית על תשלום מ-${dt}`;
  const text = `שלום${sup ? ' ' + sup.name : ''},\n\nביום ${dt} שילמנו לכם ${amt} ₪ (${t.kind === 'credit_card' ? 'בכרטיס אשראי' : 'מהבנק'}; בתיאור: "${t.description || ''}").\nלא מצאנו חשבונית מס / קבלה על התשלום הזה.\n\nנודה אם תשלחו אותה בתשובה למייל הזה, על שם: ${c.name}${c.vat_id ? ` (מספר ${c.vat_id})` : ''}.\n\nתודה,\n${c.name}`;
  return { subject, text, to: sup && sup.email || '' };
}

module.exports = { init, list, count, ack, requestText, autoMatch, autoMatchAll, strictDocMatch, guessSupplier, tokens };
