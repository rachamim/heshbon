// מכירות וגבייה: מועד פירעון לפי תנאי תשלום, קישור צפייה ללקוח, תזכורות אוטומטיות,
// חשבונית חוזרת, הצעת מחיר / דרישת תשלום, תשלומים לספקים וחבילה חודשית לרו"ח.
'use strict';
const crypto = require('crypto');
const fs = require('fs'); const path = require('path');
const L = require('./ledger');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // תאריך לפי שעון ישראל
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const endOfMonth = (d) => { const x = new Date(d + 'T12:00:00Z'); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0, 12)).toISOString().slice(0, 10); };
const ag = (n) => (Number(n || 0) / 100).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ensure(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
  const add = (t, c, d) => { if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`); };
  add('documents', 'share_token', 'TEXT'); add('documents', 'sent_at', 'TEXT'); add('documents', 'pay_scheduled', 'TEXT');
  add('contacts', 'bank_code', 'TEXT'); add('contacts', 'bank_branch', 'TEXT'); add('contacts', 'bank_account', 'TEXT');
  db.exec(`CREATE TABLE IF NOT EXISTS proposals (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'quote', number TEXT, date TEXT NOT NULL, valid_until TEXT,
    contact_id INTEGER, contact_name TEXT, contact_tax_id TEXT, description TEXT, lines TEXT NOT NULL DEFAULT '[]', vat_exempt INTEGER DEFAULT 0,
    net INTEGER DEFAULT 0, vat INTEGER DEFAULT 0, total INTEGER DEFAULT 0, vat_rate REAL DEFAULT 18,
    status TEXT NOT NULL DEFAULT 'open', share_token TEXT, approved_at TEXT, approved_name TEXT, document_id INTEGER, sent_at TEXT,
    created_at TEXT DEFAULT (datetime('now')))`);
  db.exec(`CREATE TABLE IF NOT EXISTS recurring_docs (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, contact_id INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'sale_invoice',
    description TEXT, lines TEXT NOT NULL DEFAULT '[]', vat_exempt INTEGER DEFAULT 0, every_months INTEGER NOT NULL DEFAULT 1,
    day_of_month INTEGER NOT NULL DEFAULT 1, next_date TEXT NOT NULL, end_date TEXT, auto_send INTEGER DEFAULT 1, active INTEGER DEFAULT 1,
    last_doc_id INTEGER, last_error TEXT, created_at TEXT DEFAULT (datetime('now')))`);
}

// ---------- 1. מועד פירעון לפי תנאי תשלום ----------
function dueFromTerms(date, terms) {
  const t = String(terms || '').replace(/\s/g, '');
  if (!t) return null;
  if (/מיידי|מזומן|מראש/.test(t)) return date;
  let m = t.match(/שוטף\+?(\d+)?/);
  if (m) return addDays(endOfMonth(date), Number(m[1] || 0));
  m = t.match(/(\d+)(יום|ימים)?/);
  if (m) return addDays(date, Number(m[1]));
  return null;
}
function fillDueDate(db, docId) {
  const d = db.prepare('SELECT d.id, d.date, d.due_date, d.kind, c.payment_terms FROM documents d LEFT JOIN contacts c ON c.id = d.contact_id WHERE d.id = ?').get(docId);
  if (!d || d.due_date || !['sale_invoice', 'purchase_invoice'].includes(d.kind)) return;
  const due = dueFromTerms(d.date, d.payment_terms);
  if (due) db.prepare('UPDATE documents SET due_date = ? WHERE id = ?').run(due, docId);
}

// ---------- 2. קישור צפייה ללקוח ----------
const token = () => crypto.randomBytes(16).toString('hex');
function shareToken(db, table, id) {
  const r = db.prepare(`SELECT share_token FROM ${table} WHERE id = ?`).get(id);
  if (!r) throw L.httpErr(404, 'לא נמצא');
  if (r.share_token) return r.share_token;
  const t = token(); db.prepare(`UPDATE ${table} SET share_token = ? WHERE id = ?`).run(t, id); return t;
}
const getSetting = (db, k) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) || {}).value;
const setSetting = (db, k, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
function companySettings(db, cid) {
  const s = JSON.parse(getSetting(db, `sales_${cid}`) || '{}');
  return { reminders: !!s.reminders, remind_after: Number(s.remind_after ?? 3), remind_every: Number(s.remind_every ?? 14), remind_max: Number(s.remind_max ?? 3),
    pay_link: s.pay_link || '', cpa_email: s.cpa_email || '', cpa_auto: !!s.cpa_auto, cpa_last: s.cpa_last || null, logo: s.logo || '' };
}
function saveCompanySettings(db, cid, v) {
  const cur = companySettings(db, cid);
  const next = { ...cur, ...v };
  ['reminders', 'cpa_auto'].forEach(k => { next[k] = v[k] === undefined ? cur[k] : (v[k] === true || v[k] === 1 || v[k] === '1' || v[k] === 'on'); });
  setSetting(db, `sales_${cid}`, JSON.stringify(next)); return next;
}

const LABEL = { sale_invoice: 'חשבונית מס', sale_invoice_receipt: 'חשבונית מס קבלה', sale_receipt: 'קבלה', sale_credit: 'חשבונית זיכוי', quote: 'הצעת מחיר', demand: 'דרישת תשלום' };
function docForShare(db, t) {
  let d = db.prepare('SELECT * FROM documents WHERE share_token = ?').get(t);
  if (d) {
    d.lines = db.prepare('SELECT * FROM document_lines WHERE document_id = ?').all(d.id); d.source = 'doc';
  } else {
    d = db.prepare('SELECT * FROM proposals WHERE share_token = ?').get(t); if (!d) return null;
    d.lines = JSON.parse(d.lines || '[]').map(l => ({ ...l, unit_price: L.toAg(l.unit_price), total: Math.round(Number(l.quantity || 1) * L.toAg(l.unit_price)) })); d.source = 'proposal';
  }
  d.company = db.prepare('SELECT * FROM companies WHERE id = ?').get(d.company_id);
  d.label = LABEL[d.kind] || d.kind;
  return d;
}
function shareHtml(db, t) {
  const d = docForShare(db, t);
  if (!d) return null;
  const co = d.company, s = companySettings(db, co.id);
  const open = d.source === 'doc' ? d.total - (d.paid_amount || 0) : d.total;
  const canApprove = d.source === 'proposal' && d.kind === 'quote' && d.status === 'open' && !(d.valid_until && d.valid_until < today());
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(d.label)} ${esc(d.number || '')} · ${esc(co.name)}</title><style>
body{font-family:Arial,Helvetica,sans-serif;background:#f3f5f8;margin:0;padding:18px;color:#1c2633}.doc{max-width:760px;margin:auto;background:#fff;border-radius:10px;padding:28px;box-shadow:0 2px 12px rgba(0,0,0,.08)}
.hd{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #1f4e79;padding-bottom:12px;margin-bottom:16px}.t{font-size:22px;font-weight:700}
table{width:100%;border-collapse:collapse;margin:14px 0}th,td{border-bottom:1px solid #e3e8ee;padding:8px;text-align:right}th{background:#f2f6fa}
.tot{margin-top:10px;margin-inline-start:auto;max-width:300px}.tot div{display:flex;justify-content:space-between;padding:3px 0}.g{font-weight:700;font-size:18px;border-top:2px solid #1f4e79;padding-top:6px}
.btn{display:inline-block;background:#1f4e79;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;margin:6px 4px 0 0;border:0;font-size:15px;cursor:pointer}.muted{color:#6b7785;font-size:13px}
@media print{.np{display:none}body{background:#fff;padding:0}.doc{box-shadow:none}}</style></head><body><div class="doc">
<div class="hd"><div>${s.logo ? `<img src="${esc(s.logo)}" style="max-height:60px;max-width:180px"><br>` : ''}<b>${esc(co.name)}</b><br>${co.vat_id ? `ח.פ ${esc(co.vat_id)}<br>` : ''}${esc(co.address || '')}<br>${esc(co.phone || '')} ${esc(co.email || '')}</div>
<div style="text-align:left"><div class="t">${esc(d.label)} ${esc(d.number || '')}</div><div class="muted">${d.source === 'doc' ? 'העתק נאמן למקור' : ''}</div><div>תאריך: ${esc(d.date)}</div>${d.due_date ? `<div>לתשלום עד: ${esc(d.due_date)}</div>` : ''}${d.valid_until ? `<div>בתוקף עד: ${esc(d.valid_until)}</div>` : ''}</div></div>
<div>לכבוד: <b>${esc(d.contact_name || '')}</b>${d.contact_tax_id ? ` · ח.פ ${esc(d.contact_tax_id)}` : ''}</div>
${d.allocation_number ? `<div>מספר הקצאה: <b>${esc(d.allocation_number)}</b></div>` : ''}${d.donation && d.don_report ? `<div style="font-weight:bold;font-size:1.1em">פרטי התרומה דווחו לרשות המסים · מספר דיווח: ${esc(d.don_report)}</div>` : ''}
${d.lines.length ? `<table><tr><th>פירוט</th><th>כמות</th><th>מחיר</th><th>סה"כ</th></tr>${d.lines.map(l => `<tr><td>${esc(l.description)}</td><td>${esc(l.quantity)}</td><td>${ag(l.unit_price)}</td><td>${ag(l.total)}</td></tr>`).join('')}</table>` : `<p>${esc(d.description || '')}</p>`}
<div class="tot">${d.kind !== 'sale_receipt' ? `<div><span>לפני מע"מ</span><span>${ag(d.net)} ₪</span></div><div><span>מע"מ ${esc(d.vat_rate)}%</span><span>${ag(d.vat)} ₪</span></div>` : ''}<div class="g"><span>סה"כ</span><span>${ag(d.total)} ₪</span></div></div>
${d.description && d.lines.length ? `<p class="muted">${esc(d.description)}</p>` : ''}
<div class="np" style="margin-top:20px">
${s.pay_link && open > 0 && d.kind !== 'sale_receipt' && d.kind !== 'sale_credit' && d.kind !== 'quote' ? `<a class="btn" href="${esc(s.pay_link)}" target="_blank" rel="noopener">💳 לתשלום</a>` : ''}
${canApprove ? `<form method="post" action="/d/${esc(t)}/approve" style="display:inline"><input name="name" placeholder="שם המאשר" required style="padding:9px;border:1px solid #ccd;border-radius:8px"> <button class="btn">✓ מאשר את ההצעה</button></form>` : ''}
${d.approved_at ? `<p>✓ ההצעה אושרה ב-${esc(d.approved_at.slice(0, 10))} על ידי ${esc(d.approved_name || '')}</p>` : ''}
<button class="btn" onclick="print()" style="background:#5b6b7c">🖨 הדפסה / שמירה כ-PDF</button></div>
<p class="muted" style="margin-top:24px">מסמך ממוחשב · הופק בקולמוס חשבונות</p></div></body></html>`;
}

// ---------- 3. נוסח מייל / ווטסאפ ----------
function sendText(db, d, baseUrl) {
  const co = db.prepare('SELECT * FROM companies WHERE id = ?').get(d.company_id);
  const s = companySettings(db, co.id);
  const t = d.share_token; const link = `${baseUrl}/d/${t}`;
  const label = LABEL[d.kind] || 'מסמך';
  const subject = `${co.name} — ${label} ${d.number || ''}`.trim();
  const lines = [`שלום,`, ``, `מצורף קישור ל${label} ${d.number || ''} על סך ${ag(d.total)} ₪:`, link];
  if (d.due_date && ['sale_invoice', 'demand'].includes(d.kind)) lines.push(``, `לתשלום עד ${new Date(d.due_date).toLocaleDateString('he-IL')}.`);
  if (s.pay_link && ['sale_invoice', 'demand'].includes(d.kind)) lines.push(`לתשלום מהיר: ${s.pay_link}`);
  if (d.kind === 'quote') lines.push(``, `אפשר לאשר את ההצעה ישירות מהקישור.`);
  lines.push(``, `בברכה,`, co.name);
  return { subject, text: lines.join('\n'), link };
}

// ---------- 4. תזכורות אוטומטיות ----------
async function runReminders(db, smtpSend, baseUrl, asOf = today()) {
  const out = { sent: 0, skipped: 0, errors: [] };
  for (const co of db.prepare('SELECT id, name FROM companies WHERE active = 1').all()) {
    const s = companySettings(db, co.id); if (!s.reminders) continue;
    const due = db.prepare(`SELECT d.*, c.email AS c_email FROM documents d LEFT JOIN contacts c ON c.id = d.contact_id
      WHERE d.company_id = ? AND d.kind = 'sale_invoice' AND d.status = 'open' AND d.due_date IS NOT NULL AND d.due_date <= ?`).all(co.id, addDays(asOf, -s.remind_after));
    for (const d of due) {
      if (!d.c_email) { out.skipped++; continue; }
      if ((d.reminders || 0) >= s.remind_max) continue;
      if (d.reminded_at && d.reminded_at.slice(0, 10) > addDays(asOf, -s.remind_every)) continue;
      try {
        if (!d.share_token) d.share_token = shareToken(db, 'documents', d.id);
        const n = (d.reminders || 0) + 1;
        const subject = `${co.name} — ${n > 1 ? 'תזכורת נוספת: ' : 'תזכורת: '}חשבונית ${d.number} פתוחה לתשלום`;
        const text = `שלום רב,\n\nלפי הרישומים שלנו, חשבונית מס ${d.number} מתאריך ${new Date(d.date).toLocaleDateString('he-IL')} על סך ${ag(d.total - d.paid_amount)} ₪, שמועד התשלום שלה היה ${new Date(d.due_date).toLocaleDateString('he-IL')}, עדיין פתוחה.\nלצפייה בחשבונית: ${baseUrl}/d/${d.share_token}\n${s.pay_link ? `לתשלום: ${s.pay_link}\n` : ''}\nאם התשלום כבר בוצע — תודה, ואפשר להתעלם מההודעה.\n\nבברכה,\n${co.name}`;
        const r = await smtpSend(d.c_email, subject, text);
        if (!r.sent) { out.errors.push('אין תיבת מייל מחוברת לשליחה'); return out; }
        db.prepare(`UPDATE documents SET reminded_at = datetime('now'), reminders = COALESCE(reminders, 0) + 1 WHERE id = ?`).run(d.id);
        require('./db').audit(db, co.id, 'reminder.auto', { id: d.id, to: d.c_email });
        out.sent++;
      } catch (e) { out.errors.push(`${co.name} ${d.number}: ${e.message}`); }
    }
  }
  return out;
}

// ---------- 5. חשבונית חוזרת ----------
function nextRun(date, months, day) {
  const x = new Date(date + 'T12:00:00Z');
  const y = x.getUTCFullYear(), m = x.getUTCMonth() + Number(months || 1);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(Number(day || 1), last), 12)).toISOString().slice(0, 10);
}
let _recurringBusy = false;
async function runRecurring(db, D, smtpSend, baseUrl, asOf = today()) {
  const out = { created: 0, sent: 0, errors: [] };
  if (_recurringBusy) { out.errors.push('הפקה חוזרת כבר רצה כרגע'); return out; }
  _recurringBusy = true;
  try {
  for (const r0 of db.prepare(`SELECT id FROM recurring_docs WHERE active = 1 AND next_date <= ? AND (end_date IS NULL OR end_date = '' OR next_date <= end_date)`).all(asOf)) {
    // קוראים שוב את השורה ממש לפני ההפקה — כדי לא להפיק פעמיים אותו חודש
    const r = db.prepare(`SELECT * FROM recurring_docs WHERE id = ? AND active = 1 AND next_date <= ?`).get(r0.id, asOf); if (!r) continue;
    try {
      const c = db.prepare('SELECT * FROM contacts WHERE id = ?').get(r.contact_id);
      if (!c) throw new Error('הלקוח נמחק');
      const docId = D.createDocument(db, r.company_id, { kind: r.kind, date: r.next_date, contact_id: c.id, contact_name: c.name, contact_tax_id: c.tax_id,
        description: r.description, lines: JSON.parse(r.lines || '[]'), vat_exempt: !!r.vat_exempt });
      const id = typeof docId === 'object' ? docId.id : docId;
      fillDueDate(db, id);
      db.prepare('UPDATE recurring_docs SET next_date = ?, last_doc_id = ?, last_error = NULL WHERE id = ?').run(nextRun(r.next_date, r.every_months, r.day_of_month), id, r.id);
      out.created++;
      // חשבוניות ישראל: מבקשים מספר הקצאה לפני השליחה; חשבונית שחייבת ולא קיבלה — לא נשלחת לבד
      const ITA = require('./ita'); const al = await ITA.request(db, id);
      if (al.error) { db.prepare('UPDATE recurring_docs SET last_error = ? WHERE id = ?').run(`הופקה בלי מספר הקצאה (${al.error}) — לא נשלחה ללקוח`, r.id); out.errors.push(al.error); continue; }
      if (r.auto_send && c.email) {
        shareToken(db, 'documents', id);
        const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);
        const m = sendText(db, d, baseUrl);
        const s = await smtpSend(c.email, m.subject, m.text);
        if (s.sent) { db.prepare(`UPDATE documents SET sent_at = datetime('now') WHERE id = ?`).run(id); out.sent++; }
      }
    } catch (e) { db.prepare('UPDATE recurring_docs SET last_error = ? WHERE id = ?').run(e.message, r.id); out.errors.push(e.message); }
  }
  } finally { _recurringBusy = false; }
  return out;
}

// ---------- 6. הצעת מחיר / דרישת תשלום ----------
function computeProposal(db, p) {
  const vatRate = p.vat_exempt ? 0 : Number(require('./taxparams').get(db, Number(p.date.slice(0, 4))).vatRate);
  const lines = (p.lines || []).filter(l => l.description || l.unit_price);
  const net = lines.reduce((s, l) => s + Math.round(Number(l.quantity || 1) * L.toAg(l.unit_price)), 0);
  const vat = Math.round(net * vatRate / 100);
  return { lines, net, vat, total: net + vat, vatRate };
}
function nextProposalNumber(db, cid, kind) {
  const r = db.prepare(`SELECT MAX(CAST(number AS INTEGER)) n FROM proposals WHERE company_id = ? AND kind = ?`).get(cid, kind);
  return String((r.n || 0) + 1);
}
function saveProposal(db, cid, p) {
  if (!p.date || !L.validDate(p.date)) throw L.httpErr(400, 'חובה תאריך תקין');
  if (p.valid_until && !L.validDate(p.valid_until)) throw L.httpErr(400, 'תאריך תוקף לא תקין');
  if (!p.contact_name) throw L.httpErr(400, 'חובה לקוח');
  const kind = p.kind === 'demand' ? 'demand' : 'quote';
  const { lines, net, vat, total, vatRate } = computeProposal(db, p);
  if (!Number.isFinite(total) || total <= 0) throw L.httpErr(400, 'סכום חייב להיות חיובי — כמות ומחיר במספרים');
  if (total > 1e11) throw L.httpErr(400, 'הסכום גבוה מדי');
  let c = db.prepare('SELECT * FROM contacts WHERE company_id = ? AND name = ?').get(cid, p.contact_name.trim());
  if (!c) { const r = db.prepare('INSERT INTO contacts(company_id, kind, name, tax_id) VALUES (?,?,?,?)').run(cid, 'customer', p.contact_name.trim(), p.contact_tax_id || null); c = { id: Number(r.lastInsertRowid), tax_id: p.contact_tax_id }; }
  const r = db.prepare(`INSERT INTO proposals(company_id, kind, number, date, valid_until, contact_id, contact_name, contact_tax_id, description, lines, vat_exempt, net, vat, total, vat_rate, share_token)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(cid, kind, nextProposalNumber(db, cid, kind), p.date, p.valid_until || null, c.id, p.contact_name.trim(), p.contact_tax_id || c.tax_id || null,
    p.description || null, JSON.stringify(lines), p.vat_exempt ? 1 : 0, net, vat, total, vatRate, token());
  return { id: Number(r.lastInsertRowid) };
}
function convertProposal(db, D, cid, id, kind = 'sale_invoice') {
  const p = db.prepare('SELECT * FROM proposals WHERE id = ? AND company_id = ?').get(id, cid);
  if (!p) throw L.httpErr(404, 'לא נמצא');
  if (p.document_id) throw L.httpErr(400, 'כבר הופקה ממנה חשבונית');
  if (p.status === 'cancelled') throw L.httpErr(400, 'ההצעה בוטלה');
  const docId = D.createDocument(db, cid, { kind, date: today(), contact_id: p.contact_id, contact_name: p.contact_name, contact_tax_id: p.contact_tax_id,
    description: p.description, lines: JSON.parse(p.lines || '[]'), vat_exempt: !!p.vat_exempt, payment_method: kind === 'sale_invoice_receipt' ? 'transfer' : undefined });
  const did = typeof docId === 'object' ? docId.id : docId;
  fillDueDate(db, did);
  db.prepare(`UPDATE proposals SET document_id = ?, status = 'converted' WHERE id = ?`).run(did, id);
  return { document_id: did };
}

// ---------- 7. תשלומים לספקים ----------
// ניכוי במקור מספק: לפי השיעור באישור שלו, על החלק היחסי שלפני מע"מ ממה שנשאר לשלם
function supplierWht(doc, contact, onDate = today()) {
  const open = doc.total - doc.paid_amount; if (open <= 0 || !contact || contact.wht_rate == null || contact.wht_rate === '') return { wht: 0, rate: null, valid: null };
  const valid = !contact.wht_valid_until || contact.wht_valid_until >= onDate;
  const beforeVat = doc.total ? open * (doc.net / doc.total) : open;
  return { wht: Math.round(beforeVat * Number(contact.wht_rate) / 100), rate: Number(contact.wht_rate), valid };
}
function supplierPayments(db, cid, until) {
  return db.prepare(`SELECT d.id, d.number, d.date, d.due_date, d.contact_id, d.contact_name, d.total, d.net, d.paid_amount, d.pay_scheduled,
      c.payment_terms, c.bank_code, c.bank_branch, c.bank_account, c.wht_rate, c.wht_valid_until
    FROM documents d LEFT JOIN contacts c ON c.id = d.contact_id
    WHERE d.company_id = ? AND d.kind = 'purchase_invoice' AND d.status = 'open' ORDER BY COALESCE(d.due_date, d.date)`).all(cid)
    .map(r => { const w = supplierWht(r, r); const open = r.total - r.paid_amount;
      return { ...r, due: r.due_date || dueFromTerms(r.date, r.payment_terms) || r.date, open, wht: w.wht, wht_valid: w.valid, pay: open - w.wht }; })
    .filter(r => !until || r.due <= until);
}
function paymentsFile(db, cid, ids) {
  const co = db.prepare('SELECT name FROM companies WHERE id = ?').get(cid);
  const rows = supplierPayments(db, cid).filter(r => ids.includes(r.id));
  const missing = rows.filter(r => !r.bank_account).map(r => r.contact_name);
  const XLSX = require('xlsx');
  const data = [['שם המוטב', 'קוד בנק', 'סניף', 'מספר חשבון', 'סכום', 'אסמכתא / פרטים']].concat(
    rows.map(r => [r.contact_name, r.bank_code || '', r.bank_branch || '', r.bank_account || '', Number((r.pay / 100).toFixed(2)), `חשבונית ${r.number || ''}${r.wht ? ` (נוכה במקור ${(r.wht / 100).toFixed(2)})` : ''}`]));
  const wb = XLSX.utils.book_new(); const ws = XLSX.utils.aoa_to_sheet(data); ws['!dir'] = 'rtl'; XLSX.utils.book_append_sheet(wb, ws, 'העברות');
  const stamp = today();
  db.prepare(`UPDATE documents SET pay_scheduled = ? WHERE company_id = ? AND id IN (${ids.map(() => '?').join(',') || 'NULL'})`).run(stamp, cid, ...ids);
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), name: `payments-${stamp}.xlsx`, count: rows.length, total: rows.reduce((s, r) => s + r.pay, 0), missing, company: co.name };
}

// ---------- 8. חבילה חודשית לרואה החשבון ----------
function cpaPackage(db, X, FILES, cid, month) {
  const from = `${month}-01`, to = endOfMonth(from);
  const co = db.prepare('SELECT * FROM companies WHERE id = ?').get(cid);
  const docs = db.prepare(`SELECT * FROM documents WHERE company_id = ? AND date BETWEEN ? AND ? ORDER BY kind, date`).all(cid, from, to);
  const XLSX = require('xlsx');
  const KL = { sale_invoice: 'חשבונית מס', sale_invoice_receipt: 'חשבונית מס קבלה', sale_receipt: 'קבלה', sale_credit: 'זיכוי', purchase_invoice: 'חשבונית ספק', purchase_credit: 'זיכוי מספק' };
  const rows = [['סוג', 'מספר', 'תאריך', 'לקוח/ספק', 'ח.פ', 'לפני מע"מ', 'מע"מ', 'סה"כ', 'מספר הקצאה', 'מצב']].concat(docs.map(d =>
    [KL[d.kind] || d.kind, d.number || '', d.date, d.contact_name || '', d.contact_tax_id || '', d.net / 100, d.vat / 100, d.total / 100, d.allocation_number || '', d.status]));
  const wb = XLSX.utils.book_new(); const ws = XLSX.utils.aoa_to_sheet(rows); ws['!dir'] = 'rtl'; XLSX.utils.book_append_sheet(wb, ws, 'מסמכים');
  const files = [{ name: `documents-${month}.xlsx`, data: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) }];
  try { const b = X.build(db, cid, { from, to }); files.push({ name: 'BKMVDATA.TXT', data: b.data }, { name: 'INI.TXT', data: b.ini }); } catch { }
  let size = files.reduce((s, f) => s + f.data.length, 0), n = 0;
  for (const d of docs.filter(d => d.file_name)) {
    try { const data = fs.readFileSync(path.join(FILES, path.basename(d.file_name))); if (size + data.length > 18 * 1024 * 1024) break;
      files.push({ name: `invoices/${d.kind}-${(d.number || d.id).toString().replace(/[^\w.-]/g, '_')}${path.extname(d.file_name)}`, data }); size += data.length; n++; } catch { }
  }
  return { zip: X.zip(files), name: `cpa-${cid}-${month}.zip`, docs: docs.length, files: n, company: co.name };
}
async function runCpaAuto(db, X, FILES, smtpSendAttach, asOf = today()) {
  if (Number(asOf.slice(8, 10)) < 2) return { sent: 0 };
  const prev = addDays(`${asOf.slice(0, 7)}-01`, -1).slice(0, 7);
  let sent = 0;
  for (const co of db.prepare('SELECT id FROM companies WHERE active = 1').all()) {
    const s = companySettings(db, co.id);
    if (!s.cpa_auto || !s.cpa_email || s.cpa_last === prev) continue;
    try {
      const p = cpaPackage(db, X, FILES, co.id, prev);
      const r = await smtpSendAttach(s.cpa_email, `${p.company} — חומר לחודש ${prev}`, `שלום,\n\nמצורף החומר של ${p.company} לחודש ${prev}: רשימת ${p.docs} מסמכים (אקסל), קובץ מבנה אחיד, ו-${p.files} קבצי חשבוניות.\n\nבברכה`, [{ filename: p.name, content: p.zip }]);
      if (r.sent) { saveCompanySettings(db, co.id, { cpa_last: prev }); sent++; }
    } catch { }
  }
  return { sent };
}

module.exports = { supplierWht, ensure, dueFromTerms, fillDueDate, shareToken, companySettings, saveCompanySettings, docForShare, shareHtml, sendText, runReminders,
  nextRun, runRecurring, saveProposal, convertProposal, computeProposal, supplierPayments, paymentsFile, cpaPackage, runCpaAuto, LABEL, today, addDays };
