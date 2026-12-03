// מסמכים: חשבוניות מכירה, קבלות, זיכויים וחשבוניות ספקים. כל מסמך נרשם אוטומטית בהנהלת החשבונות.
const L = require('./ledger');
const { audit } = require('./db');
const taxparams = require('./taxparams');

const KINDS = {
  sale_invoice: { label: 'חשבונית מס', side: 'sale' },
  sale_invoice_receipt: { label: 'חשבונית מס קבלה', side: 'sale' },
  sale_receipt: { label: 'קבלה', side: 'sale' },
  sale_credit: { label: 'חשבונית זיכוי', side: 'sale' },
  purchase_invoice: { label: 'חשבונית ספק', side: 'purchase' },
  purchase_credit: { label: 'זיכוי מספק', side: 'purchase' },
};

// סף מספר הקצאה (חשבוניות ישראל) לפי תאריך, בשקלים לפני מע"מ
function allocationThreshold(date) {
  if (date >= '2026-06-01') return 5000;
  if (date >= '2026-01-01') return 10000;
  if (date >= '2025-01-01') return 20000;
  return 25000;
}

function nextNumber(db, companyId, kind) {
  const row = db.prepare('SELECT next_number FROM doc_sequences WHERE company_id = ? AND kind = ?').get(companyId, kind);
  if (row) return row.next_number;
  const last = db.prepare(`SELECT MAX(CAST(number AS INTEGER)) AS n FROM documents WHERE company_id = ? AND kind = ?`).get(companyId, kind).n;
  return (last || 0) + 1;
}

function setSequence(db, companyId, kind, next) {
  db.prepare('INSERT INTO doc_sequences(company_id, kind, next_number) VALUES (?,?,?) ON CONFLICT(company_id, kind) DO UPDATE SET next_number = excluded.next_number')
    .run(companyId, kind, Number(next));
}

function paymentAccount(db, companyId, method, bankAccountId) {
  if (bankAccountId) {
    const ba = db.prepare('SELECT account_id FROM bank_accounts WHERE id = ? AND company_id = ?').get(bankAccountId, companyId);
    if (ba) return ba.account_id;
  }
  if (method === 'cash') return L.accountByRole(db, companyId, 'cash').id;
  if (method === 'check') return L.accountByRole(db, companyId, 'checks').id;
  const firstBank = db.prepare(`SELECT account_id FROM bank_accounts WHERE company_id = ? AND kind = 'bank' AND active = 1 ORDER BY id LIMIT 1`).get(companyId);
  return firstBank ? firstBank.account_id : L.accountByRole(db, companyId, 'bank').id;
}

// חישוב סכומים: אפשר לתת שורות, או net, או total (כולל מע"מ)
function computeAmounts(d, vatRate) {
  let net;
  if (Array.isArray(d.lines) && d.lines.length) {
    net = d.lines.reduce((s, l) => s + Math.round(Number(l.quantity || 1) * L.toAg(l.unit_price)), 0);
  } else if (d.total != null && d.total !== '' && (d.net == null || d.net === '')) {
    const total = L.toAg(d.total);
    net = Math.round(total / (1 + vatRate / 100));
    return { net, vat: total - net, total };
  } else net = L.toAg(d.net);
  const vat = d.vat != null && d.vat !== '' ? L.toAg(d.vat) : Math.round(net * vatRate / 100);
  return { net, vat, total: net + vat };
}

function createDocument(db, companyId, d) {
  const kind = d.kind;
  if (!KINDS[kind]) throw L.httpErr(400, 'סוג מסמך לא מוכר');
  if (!d.date || !L.validDate(d.date)) throw L.httpErr(400, 'חובה תאריך תקין');
  const NP = require('./nonprofit'); NP.checkDocument(db, companyId, kind);
  // חשבונית ספק במטבע חוץ: ממירים לשקלים לפי השער שנבחר (שער יציג), ושומרים את הסכום המקורי
  const fx = KINDS[kind].side === 'purchase' ? require('./fx').convertDoc(d) : null;
  // מסמך ספק מלפני תחילת הניהול בתוכנה: היתרה שלו כבר בתוך יתרות הפתיחה — שומרים לתיעוד ולבדיקה, בלי רישום בספרים
  const startDate = (db.prepare('SELECT start_date FROM companies WHERE id = ?').get(companyId) || {}).start_date;
  // רק כשכבר נטענו יתרות פתיחה — אחרת אין כפילות, והמסמך נרשם כרגיל
  const preStart = KINDS[kind].side === 'purchase' && !d.no_post && !d.force_post && startDate && d.date < startDate
    && !!db.prepare(`SELECT 1 FROM journal_entries WHERE company_id = ? AND source = 'opening' LIMIT 1`).get(companyId);
  if (preStart) d.no_post = true;
  if (KINDS[kind].side === 'sale' && !d.no_post) { const miss = L.issuerMissing(db, companyId);
    if (miss.length) { const e = L.httpErr(400, 'לפני המסמך הראשון צריך להשלים את פרטי העסק שמודפסים עליו: ' + miss.map(m => ({ vat_id: 'מספר עוסק / ח.פ / עמותה תקין', address: 'כתובת' })[m]).join(' ו') + '.'); e.preview = { code: 'company_details', missing: miss }; throw e; } }
  const nonprofit = NP.noVat(db, companyId); // מלכ"ר או עוסק פטור: אין מע"מ
  const params = taxparams.get(db, Number(d.date.slice(0, 4)));
  const exempt = d.vat_exempt === true || d.vat_exempt === 1 || d.vat_exempt === '1';
  const vatRate = kind === 'sale_receipt' ? 0 : (exempt ? 0 : Number(d.vat_rate ?? params.vatRate));
  if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) throw L.httpErr(400, 'שיעור מע"מ לא תקין');
  if (Array.isArray(d.lines)) for (const l of d.lines) if (!Number.isFinite(Number(l.quantity ?? 1)) || !Number.isFinite(Number(String(l.unit_price ?? 0).replace(/[,₪\s]/g, '')))) throw L.httpErr(400, 'כמות ומחיר חייבים להיות מספרים');
  const { net, vat, total } = computeAmounts(d, vatRate);
  if (!Number.isFinite(total) || total <= 0) throw L.httpErr(400, 'סכום המסמך חייב להיות חיובי');
  if (total > 1e11) throw L.httpErr(400, 'הסכום גבוה מדי — בדוק שלא הודבק מספר שגוי');
  if (net < 0 || vat < 0) throw L.httpErr(400, 'סכום לפני מע"מ ומע"מ לא יכולים להיות שליליים');

  let contactId = d.contact_id ? Number(d.contact_id) : null;
  let contact = contactId ? db.prepare('SELECT * FROM contacts WHERE id = ? AND company_id = ?').get(contactId, companyId) : null;
  if (!contact && d.contact_name) {
    contact = db.prepare('SELECT * FROM contacts WHERE company_id = ? AND name = ?').get(companyId, d.contact_name.trim());
    if (!contact) {
      const r = db.prepare('INSERT INTO contacts(company_id, kind, name, tax_id) VALUES (?,?,?,?)')
        .run(companyId, KINDS[kind].side === 'sale' ? 'customer' : 'supplier', d.contact_name.trim(), d.contact_tax_id || null);
      contact = db.prepare('SELECT * FROM contacts WHERE id = ?').get(r.lastInsertRowid);
    }
    contactId = contact.id;
  }

  const warnings = [];
  if (kind === 'purchase_invoice' && vat > 0 && !nonprofit && net / 100 > allocationThreshold(d.date) && !d.allocation_number && !d.no_post)
    warnings.push(`חשבונית ספק מעל ${allocationThreshold(d.date).toLocaleString('he-IL')} ₪ לפני מע"מ בלי מספר הקצאה — בלי מספר הקצאה אסור לקזז את המע"מ שלה. כדאי לבקש מהספק.`);
  if (KINDS[kind].side === 'purchase' && Math.abs(Number(d.vat_deductible_pct) - 66.67) < 0.01 && d.is_asset && /רכב|ליסינג/.test(String(d.description || '') + String(d.contact_name || '')))
    warnings.push('קנייה או ליסינג של רכב פרטי — בדרך כלל אין קיזוז מע"מ בכלל (תקנה 14). 2/3 חל על הוצאות שוטפות. כדאי לבדוק עם רואה החשבון.');
  if ((kind === 'sale_invoice' || kind === 'sale_invoice_receipt') && !exempt && net / 100 > allocationThreshold(d.date) && !d.allocation_number) {
    warnings.push(`החשבונית מעל ${allocationThreshold(d.date).toLocaleString('he-IL')} ₪ לפני מע"מ. אם הלקוח עוסק מורשה, צריך מספר הקצאה מרשות המסים (אפשר להוסיף אחר כך).`);
  }

  if (d.number && KINDS[kind].side === 'sale' && db.prepare('SELECT 1 FROM documents WHERE company_id = ? AND kind = ? AND number = ?').get(companyId, kind, String(d.number)))
    throw L.httpErr(400, `כבר קיים ${KINDS[kind].label} מספר ${d.number}`);
  let number = d.number || (KINDS[kind].side === 'sale' ? String(nextNumber(db, companyId, kind)) : null);
  // מספור אוטומטי לא מדלג על מספר שכבר תפוס (למשל אחרי ייבוא)
  if (!d.number && KINDS[kind].side === 'sale') while (db.prepare('SELECT 1 FROM documents WHERE company_id = ? AND kind = ? AND number = ?').get(companyId, kind, number)) number = String(Number(number) + 1);
  // ניכוי מס במקור שהלקוח ניכה: נכנס לבנק פחות, והיתרה נרשמת כמקדמה על חשבון המס (מקוזזת במקדמות)
  const wht = ['sale_receipt', 'sale_invoice_receipt'].includes(kind) && d.wht ? L.toAg(d.wht) : 0;
  if (wht < 0 || wht >= total) throw L.httpErr(400, 'סכום הניכוי במקור לא תקין');
  // זיכוי על חשבונית מסוימת
  let creditOf = null;
  if (kind === 'sale_credit' && d.invoice_id) {
    creditOf = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(Number(d.invoice_id), companyId);
    if (!creditOf || !['sale_invoice', 'sale_invoice_receipt'].includes(creditOf.kind)) throw L.httpErr(400, 'החשבונית לזיכוי לא נמצאה בחברה הזו');
    const credited = db.prepare(`SELECT COALESCE(SUM(total),0) s FROM documents WHERE company_id = ? AND kind = 'sale_credit' AND ref_doc_id = ?`).get(companyId, creditOf.id).s;
    if (total > creditOf.total - credited) throw L.httpErr(400, `הזיכוי גבוה מהיתרה שעוד לא זוכתה בחשבונית (${L.fromAg(creditOf.total - credited).toLocaleString('he-IL')} ₪)`);
  }
  // קבלה על חשבון חשבונית: רק חשבונית מס של אותה חברה ואותו לקוח
  if (kind === 'sale_receipt' && d.invoice_id) {
    const inv = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(Number(d.invoice_id), companyId);
    if (!inv || inv.kind !== 'sale_invoice') throw L.httpErr(400, 'החשבונית לא נמצאה בחברה הזו');
    if (contactId && inv.contact_id && inv.contact_id !== contactId) throw L.httpErr(400, 'החשבונית שייכת ללקוח אחר');
    const left = inv.total - inv.paid_amount; if (total > left) warnings.push(`הקבלה גבוהה ב־${L.fromAg(total - left).toLocaleString('he-IL')} ₪ מהיתרה בחשבונית. העודף נרשם כזכות ללקוח.`);
  }
  // מלכ"ר לא מקזז מע"מ תשומות — כל הסכום הוא הוצאה
  const vatDeductible = KINDS[kind].side === 'purchase' ? (nonprofit ? 0 : Number(d.vat_deductible_pct ?? 100)) : 100;
  // קבלה של עמותה שלא על חשבון חשבונית = הכנסה ישירה (דמי חבר, רישום, תרומה...)
  const standalone = kind === 'sale_receipt' && !d.invoice_id && nonprofit;

  const tx = db.transaction(() => {
    let accountId = d.account_id ? Number(d.account_id) : null;
    if (!accountId && d.is_asset && KINDS[kind].side === 'purchase') accountId = L.accountByRole(db, companyId, 'fixed_assets').id;
    if (!accountId) {
      if (KINDS[kind].side === 'sale') accountId = L.accountByRole(db, companyId, exempt ? 'sales_exempt' : 'sales').id;
      else accountId = (contact && contact.default_account_id) || L.accountByRole(db, companyId, 'purchases').id;
    }
    const r = db.prepare(`INSERT INTO documents(company_id, kind, number, date, due_date, contact_id, contact_name, contact_tax_id, description,
      net, vat, total, vat_rate, vat_deductible_pct, is_asset, account_id, payment_method, allocation_number, file_name, status, paid_amount)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      companyId, kind, number, d.date, d.due_date || null, contactId, contact ? contact.name : (d.contact_name || null),
      contact ? contact.tax_id : (d.contact_tax_id || null), d.description || null, net, vat, total, vatRate, vatDeductible,
      d.is_asset ? 1 : 0, accountId, d.payment_method || null, d.allocation_number || null, d.file_name || null,
      ['sale_invoice_receipt', 'sale_receipt'].includes(kind) ? 'paid' : 'open',
      ['sale_invoice_receipt', 'sale_receipt'].includes(kind) ? total : 0);
    const docId = Number(r.lastInsertRowid);
    if (fx) db.prepare('UPDATE documents SET currency = ?, fx_rate = ?, total_fx = ? WHERE id = ?').run(fx.currency, fx.fx_rate, fx.total_fx, docId);
    if (d.project || d.invoice_id) db.prepare('UPDATE documents SET project = ?, invoice_link = ? WHERE id = ?').run(d.project ? String(d.project).trim() : null, kind === 'sale_receipt' && d.invoice_id ? 1 : 0, docId);
    // חשבון ספק ← מתויק לבד לרכב / לנכס / לחשבון הקבוע שלו
    if (KINDS[kind].side === 'purchase') { try { const A = require('./assets'); A.ensure(db); if (d.asset_id) A.linkDoc(db, companyId, docId, Number(d.asset_id)); else A.autoLink(db, companyId, docId); } catch { } }
    if (Array.isArray(d.lines)) {
      const ins = db.prepare('INSERT INTO document_lines(document_id, description, quantity, unit_price, total) VALUES (?,?,?,?,?)');
      for (const l of d.lines) {
        const up = L.toAg(l.unit_price); const q = Number(l.quantity || 1);
        ins.run(docId, l.description || '', q, up, Math.round(q * up));
      }
    }
    if (KINDS[kind].side === 'sale' && !d.number) setSequence(db, companyId, kind, Number(number) + 1);

    // רישום בהנהלת חשבונות (מסמך היסטורי מיובא שכבר רשום בספרים — בלי רישום כפול)
    if (d.no_post) {
      if (preStart) db.prepare(`UPDATE documents SET status = 'paid', description = ? WHERE id = ?`).run(`[לפני ${startDate.split('-').reverse().join('.')} — לתיעוד בלבד, כלול ביתרות הפתיחה]${d.description ? ' ' + d.description : ''}`, docId);
      audit(db, companyId, 'document.import', { id: docId, kind, number, total, preStart: !!preStart }); return docId;
    }
    const lines = journalLinesFor(db, companyId, { kind, net, vat, total, accountId, vatDeductible, isAsset: !!d.is_asset, method: d.payment_method, bankAccountId: d.bank_account_id, standalone });
    if (wht) { const pay = lines[0]; pay.debit -= wht; lines.push({ account_id: L.accountByRole(db, companyId, 'wht_received').id, debit: wht, memo: 'ניכוי מס במקור' }); db.prepare('UPDATE documents SET wht = ? WHERE id = ?').run(wht, docId); }
    const entryId = L.postEntry(db, companyId, {
      date: d.date, ref: number || d.supplier_number || null,
      description: `${KINDS[kind].label}${number ? ' ' + number : ''} - ${contact ? contact.name : (d.contact_name || '')}${d.description ? ' - ' + d.description : ''}`,
      source: 'document', source_id: docId, lines
    });
    db.prepare('UPDATE documents SET entry_id = ? WHERE id = ?').run(entryId, docId);
    if (creditOf) { db.prepare('UPDATE documents SET ref_doc_id = ? WHERE id = ?').run(creditOf.id, docId); if (creditOf.kind === 'sale_invoice') applyPayment(db, creditOf.id, total, companyId); }
    if (kind === 'sale_receipt' && d.invoice_id) { applyPayment(db, Number(d.invoice_id), total, companyId); db.prepare('UPDATE documents SET ref_doc_id = ? WHERE id = ?').run(Number(d.invoice_id), docId); }
    audit(db, companyId, 'document.create', { id: docId, kind, number, total });
    return docId;
  });
  const id = tx();
  if (preStart) warnings.push(`החשבונית מלפני ${startDate.split('-').reverse().join('.')} (תחילת הניהול בתוכנה) — נשמרה לתיעוד בלבד ולא נרשמה בספרים, כי היא כבר בתוך יתרות הפתיחה.`);
  return { id, warnings, pre_start: !!preStart };
}

function journalLinesFor(db, companyId, { kind, net, vat, total, accountId, vatDeductible, isAsset, method, bankAccountId, standalone }) {
  const role = (r) => L.accountByRole(db, companyId, r).id;
  switch (kind) {
    case 'sale_invoice':
      return [{ account_id: role('customers'), debit: total }, { account_id: accountId, credit: net }, { account_id: role('vat_out'), credit: vat }];
    case 'sale_credit':
      return [{ account_id: role('customers'), credit: total }, { account_id: accountId, debit: net }, { account_id: role('vat_out'), debit: vat }];
    case 'sale_invoice_receipt':
      return [{ account_id: paymentAccount(db, companyId, method, bankAccountId), debit: total }, { account_id: accountId, credit: net }, { account_id: role('vat_out'), credit: vat }];
    case 'sale_receipt':
      if (standalone) return [{ account_id: paymentAccount(db, companyId, method, bankAccountId), debit: total }, { account_id: accountId, credit: total }];
      return [{ account_id: paymentAccount(db, companyId, method, bankAccountId), debit: total }, { account_id: role('customers'), credit: total }];
    case 'purchase_invoice':
    case 'purchase_credit': {
      const deductible = vatPart(vat, vatDeductible);
      const lines = [
        { account_id: accountId, debit: net + (vat - deductible) },
        { account_id: role(isAsset ? 'vat_in_assets' : 'vat_in'), debit: deductible },
        { account_id: role('suppliers'), credit: total }
      ];
      if (kind === 'purchase_credit') for (const l of lines) { const t = l.debit || 0; l.debit = l.credit || 0; l.credit = t; }
      return lines;
    }
  }
}

// קיזוז חלקי: "2/3" מחושב כשני שלישים בדיוק ולא 66.67%
function vatPart(vat, pct) { pct = Number(pct); if (Math.abs(pct - 66.67) < 0.01 || Math.abs(pct - 66.66) < 0.01) return Math.round(vat * 2 / 3); return Math.round(vat * pct / 100); }

function applyPayment(db, docId, amount, companyId) {
  const doc = companyId ? db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(docId, companyId) : db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc) return;
  const paid = Math.min(doc.total, doc.paid_amount + amount);
  db.prepare('UPDATE documents SET paid_amount = ?, status = ? WHERE id = ?').run(paid, paid >= doc.total ? 'paid' : 'open', docId);
}

// ביטול קבלה: המסמך נשאר במספר שלו ומסומן "מבוטל", ונרשמת פקודה הפוכה (לא מוחקים — הוראות ניהול ספרים)
function cancelReceipt(db, companyId, id, reason) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(id, companyId);
  if (!doc) throw L.httpErr(404, 'מסמך לא נמצא');
  if (doc.kind !== 'sale_receipt') throw L.httpErr(400, 'אפשר לבטל רק קבלה. חשבונית מבטלים בחשבונית זיכוי.');
  if (doc.status === 'cancelled') throw L.httpErr(400, 'הקבלה כבר בוטלה');
  if (!String(reason || '').trim()) throw L.httpErr(400, 'צריך לכתוב סיבה לביטול');
  const tx = db.transaction(() => {
    if (doc.entry_id) {
      const lines = db.prepare('SELECT account_id, debit, credit FROM journal_lines WHERE entry_id = ?').all(doc.entry_id).map(l => ({ account_id: l.account_id, debit: l.credit, credit: l.debit }));
      const t = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
      L.postEntry(db, companyId, { date: t < doc.date ? doc.date : t, ref: doc.number, description: `ביטול קבלה ${doc.number} - ${doc.contact_name || ''} - ${String(reason).trim()}`, source: 'document', source_id: doc.id, lines });
    }
    if (doc.ref_doc_id) { const inv = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(doc.ref_doc_id, companyId);
      if (inv) { const paid = Math.max(0, inv.paid_amount - doc.total); db.prepare(`UPDATE documents SET paid_amount = ?, status = 'open' WHERE id = ?`).run(paid, inv.id); } }
    db.prepare(`UPDATE documents SET status = 'cancelled', cancel_reason = ?, cancelled_at = datetime('now') WHERE id = ?`).run(String(reason).trim().slice(0, 300), doc.id);
    audit(db, companyId, 'document.cancel', { id: doc.id, kind: doc.kind, number: doc.number, total: doc.total });
  });
  tx(); return { ok: true, relinked: !!doc.ref_doc_id };
}

// יתרות פתיחה: חשבונות בנק, לקוחות פתוחים וספקים פתוחים — פקודה אחת מול "יתרות פתיחה",
// והחובות הפתוחים נשמרים כמסמכים (בלי רישום נוסף) כדי שאפשר יהיה לגבות/לשלם אותם ולראות אותם בגיול.
function openingBalances(db, companyId, { date, banks = [], customers = [], suppliers = [] }) {
  if (!L.validDate(date)) throw L.httpErr(400, 'חובה תאריך תקין');
  const role = (r) => L.accountByRole(db, companyId, r).id; const lines = []; let docs = 0;
  const tx = db.transaction(() => {
    for (const b of banks) { const amt = L.toAg(b.amount); if (!amt) continue;
      const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND company_id = ?').get(b.bank_account_id, companyId); if (!ba) throw L.httpErr(400, 'חשבון בנק לא נמצא');
      lines.push(amt > 0 ? { account_id: ba.account_id, debit: amt, memo: ba.name } : { account_id: ba.account_id, credit: -amt, memo: ba.name }); }
    const items = (list, kind, ctl) => { for (const c of list) { const amt = L.toAg(c.amount); if (!amt || !String(c.name || '').trim()) continue;
      if (amt < 0) throw L.httpErr(400, 'סכום חוב פתוח צריך להיות חיובי');
      const r = createDocument(db, companyId, { kind, date: c.date && L.validDate(c.date) ? c.date : date, contact_name: String(c.name).trim(), total: c.amount, vat_exempt: true, number: `פתיחה-${c.ref ? String(c.ref).trim() : (Date.now() % 100000) + '-' + (docs + 1)}`, description: 'יתרת פתיחה', no_post: true, due_date: c.due_date || null });
      db.prepare('UPDATE documents SET is_opening = 1 WHERE id = ?').run(r.id); docs++;
      lines.push(kind === 'sale_invoice' ? { account_id: role(ctl), debit: amt, memo: c.name } : { account_id: role(ctl), credit: amt, memo: c.name }); } };
    items(customers, 'sale_invoice', 'customers'); items(suppliers, 'purchase_invoice', 'suppliers');
    if (!lines.length) throw L.httpErr(400, 'לא הוזנו סכומים');
    const net = lines.reduce((s, l) => s + (l.debit || 0) - (l.credit || 0), 0);
    lines.push(net > 0 ? { account_id: role('opening'), credit: net } : { account_id: role('opening'), debit: -net });
    if (net === 0) lines.pop();
    const entryId = L.postEntry(db, companyId, { date, ref: 'פתיחה', description: 'יתרות פתיחה (הוזנו ידנית)', source: 'opening', lines });
    audit(db, companyId, 'opening.manual', { date, docs, lines: lines.length });
    return { entryId, docs };
  });
  return tx();
}

function cancelDocument(db, companyId, id) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(id, companyId);
  if (!doc) throw L.httpErr(404, 'מסמך לא נמצא');
  if (KINDS[doc.kind].side === 'sale') throw L.httpErr(400, 'מסמך מכירה שהופק לא מוחקים. מפיקים חשבונית זיכוי.');
  const tx = db.transaction(() => {
    if (doc.entry_id) L.deleteEntry(db, doc.entry_id);
    db.prepare('UPDATE bank_txns SET document_id = NULL WHERE document_id = ?').run(id);
    // המסמך נשאר בארכיון ומסומן מבוטל (לא מוחקים רשומות מהספרים)
    db.prepare(`UPDATE documents SET status = 'cancelled', cancelled_at = datetime('now'), cancel_reason = COALESCE(cancel_reason, 'נמחק בטעות') WHERE id = ?`).run(id);
    audit(db, companyId, 'document.delete', { id, kind: doc.kind, total: doc.total });
  });
  tx();
}

function listDocuments(db, companyId, { side, kind, status, from, to, q, limit = 300 } = {}) {
  const w = ['company_id = ?']; const a = [companyId];
  if (side) { w.push(`kind LIKE ?`); a.push(side + '_%'); }
  if (kind) { w.push('kind = ?'); a.push(kind); }
  if (status) { w.push('status = ?'); a.push(status); }
  if (from) { w.push('date >= ?'); a.push(from); }
  if (to) { w.push('date <= ?'); a.push(to); }
  if (q) { w.push('(contact_name LIKE ? OR number LIKE ? OR description LIKE ?)'); a.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  return db.prepare(`SELECT * FROM documents WHERE ${w.join(' AND ')} ORDER BY date DESC, id DESC LIMIT ?`).all(...a, limit)
    .map(d => ({ ...d, kind_label: KINDS[d.kind].label }));
}

function getDocument(db, companyId, id) {
  const d = db.prepare('SELECT * FROM documents WHERE id = ? AND company_id = ?').get(id, companyId);
  if (!d) return null;
  d.lines = db.prepare('SELECT * FROM document_lines WHERE document_id = ? ORDER BY id').all(id);
  d.kind_label = KINDS[d.kind].label;
  d.company = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  if (d.ref_doc_id) d.ref_number = (db.prepare('SELECT number FROM documents WHERE id = ?').get(d.ref_doc_id) || {}).number;
  d.credits = db.prepare(`SELECT id, number, total, date FROM documents WHERE company_id = ? AND kind = 'sale_credit' AND ref_doc_id = ?`).all(companyId, id);
  return d;
}

// לקוחות/ספקים עם יתרות פתוחות (לפי מסמכים)
function openBalances(db, companyId, side) {
  return db.prepare(`SELECT contact_id, contact_name, COUNT(*) AS docs, SUM(total - paid_amount) AS open, MIN(date) AS oldest
    FROM documents WHERE company_id = ? AND kind = ? AND status = 'open' GROUP BY contact_id, contact_name ORDER BY open DESC`)
    .all(companyId, side === 'sale' ? 'sale_invoice' : 'purchase_invoice');
}

module.exports = { cancelReceipt, openingBalances, vatPart, KINDS, allocationThreshold, createDocument, cancelDocument, listDocuments, getDocument, nextNumber, setSequence, applyPayment, openBalances, paymentAccount };
