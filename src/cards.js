// כרטיסי אשראי ותשלומים "חוצי ישויות": הוצאה של ישות אחת ששולמה בכרטיס של ישות אחרת.
// דוגמאות:
//  - רמי קנה לחברה בכרטיס הפרטי (של משק הבית) ← בספרי החברה: החברה חייבת לרמי (הלוואת בעלים).
//  - הוצאה פרטית שולמה בכרטיס של החברה ← בספרי החברה: רמי חייב לחברה (סעיפים 3(ט) ו-3(ט1)).
//  - חברה א' שילמה בכרטיס שלה הוצאה של חברה ב' ← ב' חייבת ל-א'.
// צד ההוצאה נרשם מיד כשמאשרים את החשבונית. צד המשלם נרשם כשהחיוב מופיע בפירוט הכרטיס שלו (הצעה אוטומטית בבנק).
const L = require('./ledger');
const D = require('./documents');
const R = require('./related');
const { audit } = require('./db');

const norm4 = (v) => String(v || '').replace(/\D/g, '').slice(-4);

function list(db) {
  return db.prepare('SELECT k.*, c.name AS company, c.entity_type FROM cards k JOIN companies c ON c.id = k.company_id ORDER BY c.name, k.last4').all();
}
function save(db, d) {
  const last4 = norm4(d.last4);
  if (last4.length !== 4) throw L.httpErr(400, 'צריך 4 ספרות אחרונות של הכרטיס');
  if (!d.company_id) throw L.httpErr(400, 'של מי הכרטיס?');
  if (d.id) db.prepare('UPDATE cards SET last4 = ?, label = ?, company_id = ?, active = ? WHERE id = ?').run(last4, d.label || null, Number(d.company_id), d.active === false ? 0 : 1, Number(d.id));
  else {
    if (db.prepare('SELECT 1 FROM cards WHERE last4 = ? AND company_id = ?').get(last4, Number(d.company_id))) throw L.httpErr(400, 'הכרטיס כבר רשום');
    d.id = Number(db.prepare('INSERT INTO cards(last4, label, company_id) VALUES (?,?,?)').run(last4, d.label || null, Number(d.company_id)).lastInsertRowid);
  }
  return { id: d.id };
}
function remove(db, id) { db.prepare('UPDATE cards SET active = 0 WHERE id = ?').run(Number(id)); }

// מי עומד מאחורי ישות כשהיא צד לחוב: משק בית ← בעל הבית (אדם); חברה ← החברה עצמה
function counterparty(db, cid) {
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(cid);
  if (!c) throw L.httpErr(404, 'ישות לא נמצאה');
  if (c.entity_type === 'household' && c.owner_party_id) return c.owner_party_id;
  R.ensureCompanyParties(db);
  return db.prepare(`SELECT id FROM parties WHERE kind = 'company' AND company_id = ?`).get(cid).id;
}

// הכרטיס לפי 4 ספרות. אם אותן ספרות רשומות אצל יותר מישות אחת — לא מנחשים.
function byLast4(db, last4) {
  const rows = db.prepare('SELECT * FROM cards WHERE last4 = ? AND active = 1').all(norm4(last4));
  return rows.length === 1 ? rows[0] : null;
}

// אחרי שחשבונית ספק נרשמה: אם שולמה בכרטיס של ישות אחרת — רושמים את החוב ביניהן
function onDocument(db, docId, { cardId, last4 } = {}) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc || doc.kind !== 'purchase_invoice' || !doc.entry_id) return null; // מסמך שלא נרשם בספרים (לפני תחילת הניהול) — בלי חוב
  const card = cardId ? db.prepare('SELECT * FROM cards WHERE id = ?').get(Number(cardId)) : [].concat(last4 || []).map(l => byLast4(db, l)).find(Boolean) || null;
  if (!card || card.company_id === doc.company_id) return null;
  if (db.prepare('SELECT 1 FROM cross_payments WHERE document_id = ?').get(docId)) return null;
  const payerName = db.prepare('SELECT name FROM companies WHERE id = ?').get(card.company_id).name;
  const acc = R.partyAccount(db, doc.company_id, counterparty(db, card.company_id));
  const entry = L.postEntry(db, doc.company_id, {
    date: doc.date, ref: doc.number || null, description: `שולם בכרטיס ${card.last4} של ${payerName} — ${doc.contact_name || ''}`, source: 'cross', source_id: docId,
    lines: [{ account_id: L.accountByRole(db, doc.company_id, 'suppliers').id, debit: doc.total }, { account_id: acc, credit: doc.total }],
  });
  D.applyPayment(db, docId, doc.total, doc.company_id);
  const id = Number(db.prepare(`INSERT INTO cross_payments(document_id, expense_company_id, payer_company_id, card_id, amount, date, entry_expense) VALUES (?,?,?,?,?,?,?)`)
    .run(docId, doc.company_id, card.company_id, card.id, doc.total, doc.date, entry).lastInsertRowid);
  audit(db, doc.company_id, 'cross.payment', { docId, payer: card.company_id, amount: doc.total });
  return { id, payer: payerName, amount: doc.total };
}

// הצעה בבנק / בכרטיס של המשלם: חיוב שמתאים לתשלום חוצה-ישויות שעוד לא נרשם אצלו
function suggestFor(db, companyId, txn) {
  if (txn.amount >= 0) return null;
  const amt = -txn.amount;
  const cp = db.prepare(`SELECT x.*, c.name AS expense_company FROM cross_payments x JOIN companies c ON c.id = x.expense_company_id
    WHERE x.payer_company_id = ? AND x.entry_payer IS NULL AND ABS(x.amount - ?) <= 100 AND ABS(julianday(x.date) - julianday(?)) <= 45
    ORDER BY ABS(julianday(x.date) - julianday(?)) LIMIT 1`).get(companyId, amt, txn.date, txn.date);
  if (!cp) return null;
  const acc = R.partyAccount(db, companyId, counterparty(db, cp.expense_company_id));
  const a = db.prepare('SELECT code, name FROM accounts WHERE id = ?').get(acc);
  return { type: 'cross', cross_id: cp.id, account_id: acc, account_name: `${a.code} ${a.name}`, vat_pct: 0, confidence: 'high',
    label: `הוצאה של ${cp.expense_company} ששולמה בכרטיס — נרשמת כחוב של ${cp.expense_company}` };
}

function linkPayer(db, crossId, entryId) { db.prepare('UPDATE cross_payments SET entry_payer = ? WHERE id = ? AND entry_payer IS NULL').run(entryId, Number(crossId)); }

function listCross(db, { from, to } = {}) {
  const w = ['1=1']; const a = [];
  if (from) { w.push('x.date >= ?'); a.push(from); }
  if (to) { w.push('x.date <= ?'); a.push(to); }
  return db.prepare(`SELECT x.*, e.name AS expense_company, p.name AS payer_company, k.last4, d.contact_name, d.number
    FROM cross_payments x JOIN companies e ON e.id = x.expense_company_id JOIN companies p ON p.id = x.payer_company_id
    LEFT JOIN cards k ON k.id = x.card_id LEFT JOIN documents d ON d.id = x.document_id WHERE ${w.join(' AND ')} ORDER BY x.date DESC`).all(...a);
}

// כרטיסים שהתוכנה כבר מכירה ועוד לא נרשמו: מפירוטי אשראי שנקלטו, ומחשבוניות שאושרו לישות מסוימת
function detect(db) {
  const have = new Set(db.prepare('SELECT last4 || \'|\' || company_id k FROM cards WHERE active = 1').all().map(r => r.k));
  const found = new Map(); // last4 -> {company_id -> {count, sources}}
  const add = (l4, cid, src) => { l4 = norm4(l4); if (l4.length !== 4 || !cid) return; const m = found.get(l4) || new Map(); const x = m.get(cid) || { n: 0, src: new Set() }; x.n++; x.src.add(src); m.set(cid, x); found.set(l4, m); };
  for (const b of db.prepare(`SELECT company_id, name, number FROM bank_accounts WHERE kind = 'credit_card' AND active = 1`).all()) {
    const m = String(b.number || '').match(/(\d{4})\D*$/) || String(b.name || '').match(/(\d{4})(?!.*\d{4})/);
    if (m) add(m[1], b.company_id, 'פירוט אשראי');
  }
  for (const r of db.prepare(`SELECT company_id, extracted FROM inbox_items WHERE company_id IS NOT NULL AND extracted LIKE '%card_last4%'`).all()) {
    let ex; try { ex = JSON.parse(r.extracted); } catch { continue; }
    if (ex.card_last4) add(ex.card_last4, r.company_id, ex.card_wallet ? 'חשבוניות (ארנק דיגיטלי)' : 'חשבוניות');
    if (ex.card_last4_alt) add(ex.card_last4_alt, r.company_id, 'חשבוניות (מספר נוסף)');
  }
  const out = [];
  const names = Object.fromEntries(db.prepare('SELECT id, name FROM companies').all().map(c => [c.id, c.name]));
  for (const [l4, m] of found) {
    const list = [...m.entries()].sort((a, b) => b[1].n - a[1].n);
    const [cid, x] = list[0];
    if ([...have].some(k => k.startsWith(l4 + '|'))) continue; // כבר רשום (אולי לישות אחרת — ההחלטה של המשתמש קובעת)
    // אם אותו כרטיס הופיע אצל כמה ישויות — זה בדיוק המקרה של "שולם בכרטיס של אחר"; מציעים את הישות שהכי הרבה מופיעה, ומסמנים לבדיקה
    out.push({ last4: l4, company_id: cid, company: names[cid], count: x.n, sources: [...x.src], wallet: [...x.src].some(s => /ארנק|נוסף/.test(s)), others: list.slice(1).map(([c, y]) => `${names[c]} (${y.n})`), sure: x.src.has('פירוט אשראי') || list.length === 1 });
  }
  return out.sort((a, b) => (b.sure - a.sure) || b.count - a.count);
}

// קריאה חוזרת של מסמכים ישנים — רק כדי לשלוף מהם את מספר הכרטיס. לא משנה שום דבר אחר במסמך.
const job = { running: false, done: 0, total: 0, found: 0, errors: 0, started: null, finished: null };
async function rereadCards(db, FILES, AI) {
  if (job.running) return job;
  const fs = require('fs'); const path = require('path');
  const rows = db.prepare(`SELECT id, file_name, mime, extracted FROM inbox_items WHERE status IN ('new','done') AND extracted IS NOT NULL
    AND extracted NOT LIKE '%"card_last4"%' AND mime IN ('application/pdf','image/png','image/jpeg','image/webp','image/gif') ORDER BY id`).all();
  Object.assign(job, { running: true, done: 0, total: rows.length, found: 0, errors: 0, started: new Date().toISOString(), finished: null });
  (async () => {
    for (const r of rows) {
      try {
        const ex = await AI.extractInvoice(fs.readFileSync(path.join(FILES, path.basename(r.file_name))), r.mime, []);
        const cur = JSON.parse(r.extracted);
        const add = { card_last4: norm4(ex.card_last4) || '', card_last4_alt: norm4(ex.card_last4_alt) || '', card_wallet: ex.card_wallet === true || ex.card_wallet === 'true' };
        if (add.card_last4) job.found++;
        db.prepare('UPDATE inbox_items SET extracted = ? WHERE id = ?').run(JSON.stringify({ ...cur, ...add }), r.id);
      } catch { job.errors++; }
      job.done++;
    }
    job.running = false; job.finished = new Date().toISOString();
  })();
  return job;
}

module.exports = { rereadCards, job, detect, list, save, remove, counterparty, byLast4, onDocument, suggestFor, linkPayer, listCross, norm4 };
