// מעבר מתוכנה קודמת (ריווחית, חשבשבת, חשבונית ירוקה, iCount, פריוריטי, אקסל כלשהו):
// מעלים קובץ אקסל/CSV שהתוכנה הקודמת מייצאת, התוכנה מזהה מה יש בו ואילו עמודות,
// מציגה תצוגה מקדימה, ומייבאת לחברה הנבחרת: לקוחות, ספקים, פריטים, יתרות פתיחה (מאזן בוחן) ומסמכים פתוחים.
// כללי לכל חברה ולכל לקוח של התוכנה. לא תלוי במודול כלשהו.
const XLSX = require('xlsx');
const L = require('./ledger');
const SH = require('./sheets');
const { audit } = require('./db');

// הוראות ייצוא מכל תוכנה (מוצגות במסך). מבנה אחיד מכסה את רוב ההיסטוריה; אקסל משלים לקוחות/פריטים/חובות פתוחים.
const SOURCES = {
  rivhit: { name: 'ריווחית', steps: [
    'מבנה אחיד: הגדרות ← כלים ← "קבצים במבנה אחיד" ← שנה ← הפקה. מעלים את BKMVDATA.TXT בחלק העליון של המסך.',
    'לקוחות / ספקים: לקוחות ← רשימת לקוחות (או ספקים) ← כפתור אקסל.',
    'פריטים: מלאי ← רשימת פריטים ← אקסל.',
    'חובות פתוחים: דוחות ← "יתרות לקוחות" / "חשבוניות פתוחות" ← אקסל.'] },
  hashavshevet: { name: 'חשבשבת', steps: [
    'מבנה אחיד: דוחות ← "קבצים במבנה אחיד" (אצל רואה החשבון). מעלים את BKMVDATA.TXT בחלק העליון של המסך.',
    'לקוחות וספקים: אינדקס חשבונות ← סינון לפי מיון (לקוחות / ספקים) ← ייצוא לאקסל.',
    'יתרות פתיחה: מאזן בוחן לתאריך המעבר ← ייצוא לאקסל. כרטיסי לקוחות וספקים בו נקלטים כחובות פתוחים.',
    'חובות פתוחים מפורטים: "כרטסת פתוחה" / "תנועות פתוחות" ללקוחות ולספקים ← ייצוא לאקסל.',
    'פריטים (חשבשבת ERP): פריטים ← אינדקס פריטים ← ייצוא לאקסל.'] },
  greeninvoice: { name: 'חשבונית ירוקה (Morning)', steps: [
    'לקוחות: לקוחות ← ייצוא (CSV/אקסל).', 'פריטים: הגדרות ← פריטים ← ייצוא.',
    'מסמכים פתוחים: מסמכים ← סינון "פתוח" ← ייצוא.', 'מבנה אחיד: הגדרות ← "ייצוא למבנה אחיד".'] },
  icount: { name: 'iCount', steps: ['לקוחות / ספקים / פריטים: בכל רשימה ← ייצוא לאקסל.', 'חובות פתוחים: דוחות ← "חובות לקוחות" ← אקסל.', 'מבנה אחיד: דוחות ← "מבנה אחיד".'] },
  priority: { name: 'פריוריטי', steps: ['כל רשימה (לקוחות, ספקים, פריטים, "יתרות פתוחות") ← קובץ ← "ייצוא ל-Excel".', 'מבנה אחיד: "קבצים במבנה אחיד" בכספים.'] },
  other: { name: 'תוכנה אחרת / אקסל שלי', steps: ['כל קובץ אקסל או CSV עם שורת כותרות. אם עמודה לא זוהתה — בוחרים אותה ידנית בתצוגה המקדימה.'] },
};

const TYPES = { customers: 'לקוחות', suppliers: 'ספקים', items: 'פריטים / מחירון', opening: 'יתרות פתיחה (מאזן בוחן)', open_docs: 'מסמכים פתוחים (חובות)' };

// שדות לכל סוג + שמות עמודות נפוצים בתוכנות השונות (מהספציפי לכללי)
const FIELDS = {
  contacts: {
    name: { label: 'שם', req: true, keys: ['שם לקוח', 'שם ספק', 'שם חשבון', 'שם החשבון', 'שם העסק', 'שם החברה', 'שם מלא', 'תיאור חשבון', 'שם', 'לקוח', 'ספק', 'name', 'customer', 'supplier'] },
    code: { label: 'מספר / מפתח בתוכנה הקודמת', keys: ['מפתח חשבון', 'מפתח', 'מס לקוח', 'מספר לקוח', 'מס ספק', 'מספר ספק', 'קוד לקוח', 'קוד ספק', 'מספר חשבון', 'קוד', 'id'] },
    tax_id: { label: 'ח.פ / ע.מ', keys: ['עוסק מורשה', 'מספר עוסק', 'ח.פ', 'חפ', 'ע.מ', 'עמ', 'ת.ז', 'תז', 'מספר מזהה', 'vat', 'tax'] },
    phone: { label: 'טלפון', keys: ['טלפון נייד', 'נייד', 'טלפון', 'פלאפון', 'phone', 'mobile'] },
    email: { label: 'מייל', keys: ['דואר אלקטרוני', 'דואל', 'אימייל', 'מייל', 'email', 'e-mail'] },
    address: { label: 'כתובת', keys: ['כתובת', 'רחוב', 'address'] },
    city: { label: 'עיר', keys: ['עיר', 'ישוב', 'יישוב', 'city'] },
    contact_person: { label: 'איש קשר', keys: ['איש קשר', 'contact'] },
    payment_terms: { label: 'תנאי תשלום', keys: ['תנאי תשלום', 'שוטף', 'terms'] },
    balance: { label: 'יתרה פתוחה', keys: ['יתרה פתוחה', 'יתרת חוב', 'יתרה', 'balance'] },
    group: { label: 'מיון / קבוצה', keys: ['שם מיון', 'קוד מיון', 'מיון', 'קבוצה', 'סוג'] },
    notes: { label: 'הערות', keys: ['הערות', 'הערה', 'notes'] },
  },
  items: {
    name: { label: 'שם הפריט', req: true, keys: ['שם פריט', 'תיאור פריט', 'שם מוצר', 'תיאור', 'שם', 'פריט', 'מוצר', 'name', 'description'] },
    sku: { label: 'מק"ט', keys: ['מקט', 'מק"ט', 'קוד פריט', 'מספר פריט', 'קוד', 'sku', 'code'] },
    price: { label: 'מחיר מכירה', keys: ['מחיר מכירה', 'מחיר לצרכן', 'מחיר ללקוח', 'מחירון', 'מחיר', 'price'] },
    cost: { label: 'מחיר קנייה / עלות', keys: ['מחיר קנייה', 'מחיר קניה', 'מחיר עלות', 'עלות', 'cost'] },
    unit: { label: 'יחידת מידה', keys: ['יחידת מידה', 'יחידה', 'יח מידה', 'unit'] },
    category: { label: 'קטגוריה', keys: ['קטגוריה', 'משפחה', 'קבוצה', 'מיון', 'category'] },
    barcode: { label: 'ברקוד', keys: ['ברקוד', 'barcode'] },
    vat_exempt: { label: 'פטור ממע"מ', keys: ['פטור ממעמ', 'פטור', 'ללא מעמ'] },
  },
  opening: {
    code: { label: 'מספר חשבון', keys: ['מפתח חשבון', 'מספר חשבון', 'מפתח', 'קוד חשבון', 'חשבון', 'קוד'] },
    name: { label: 'שם החשבון', req: true, keys: ['שם חשבון', 'שם החשבון', 'תיאור חשבון', 'שם', 'תיאור'] },
    group: { label: 'מיון / קבוצה', keys: ['שם מיון', 'תיאור מיון', 'קבוצת מאזן', 'מיון', 'קבוצה', 'סעיף'] },
    debit: { label: 'חובה', keys: ['יתרת חובה', 'סהכ חובה', 'חובה', 'debit'] },
    credit: { label: 'זכות', keys: ['יתרת זכות', 'סהכ זכות', 'זכות', 'credit'] },
    balance: { label: 'יתרה (פלוס = חובה)', keys: ['יתרה סופית', 'יתרה', 'balance'] },
    tax_id: { label: 'ח.פ (לכרטיסי לקוחות/ספקים)', keys: ['עוסק מורשה', 'ח.פ', 'חפ', 'ע.מ'] },
  },
  open_docs: {
    name: { label: 'לקוח / ספק', req: true, keys: ['שם לקוח', 'שם ספק', 'שם חשבון', 'שם', 'לקוח', 'ספק', 'name'] },
    tax_id: { label: 'ח.פ', keys: ['עוסק מורשה', 'ח.פ', 'חפ', 'ע.מ'] },
    number: { label: 'מספר מסמך', keys: ['מספר חשבונית', 'מס חשבונית', 'מספר מסמך', 'אסמכתא', 'אסמ', 'מספר', 'number'] },
    date: { label: 'תאריך המסמך', keys: ['תאריך חשבונית', 'תאריך מסמך', 'תאריך ערך', 'תאריך', 'date'] },
    due_date: { label: 'תאריך פירעון', keys: ['תאריך פרעון', 'תאריך פירעון', 'לתשלום עד', 'מועד תשלום', 'פרעון', 'פירעון', 'due'] },
    amount: { label: 'סכום פתוח', req: true, keys: ['יתרה לתשלום', 'יתרה פתוחה', 'סכום פתוח', 'יתרה', 'סכום כולל', 'סהכ', 'סכום', 'amount', 'balance'] },
    side: { label: 'סוג (לקוח/ספק)', keys: ['סוג חשבון', 'סוג'] },
  },
};
const fieldsOf = (type) => FIELDS[type === 'customers' || type === 'suppliers' ? 'contacts' : type];

const clean = (s) => SH.norm(s).replace(/[.\-_:()]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

// קריאת קובץ: כל גיליון עם כותרות ושורות
function read(buffer, name) {
  const wb = SH.readWorkbook(buffer, name || 'file.xlsx');
  const sheets = [];
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: '' }).map(r => r.map(SH.toCell)).filter(r => r.some(c => c !== ''));
    if (rows.length < 2) continue;
    const hr = SH.headerRow(rows);
    const headers = rows[hr].map(c => SH.norm(c));
    sheets.push({ name: sn, headers, rows: rows.slice(hr + 1).filter(r => r.some(c => c !== '')).slice(0, 50000) });
  }
  if (!sheets.length) throw L.httpErr(400, 'לא נמצאה בקובץ טבלה עם שורת כותרות');
  return sheets;
}

// התאמת עמודות: לכל שדה — העמודה הראשונה שהכותרת שלה מתאימה (קודם התאמה מלאה, אחר כך הכלה)
function autoMap(type, headers) {
  const F = fieldsOf(type); const H = headers.map(clean); const used = new Set(); const map = {};
  const pass = (exact) => {
    for (const [f, def] of Object.entries(F)) {
      if (map[f] != null) continue;
      for (const k of def.keys.map(clean)) {
        const i = H.findIndex((h, j) => !used.has(j) && h && (exact ? h === k : h.includes(k)));
        if (i >= 0) { map[f] = i; used.add(i); break; }
      }
    }
  };
  pass(true); pass(false);
  return map;
}

// מה הקובץ, לפי הכותרות ושם הקובץ
function guessType(headers, fileName = '') {
  const h = headers.map(clean).join(' | '); const n = String(fileName);
  const has = (...w) => w.some(x => h.includes(clean(x)));
  if (has('חובה') && has('זכות') && !has('אסמכתא', 'מספר חשבונית')) return 'opening';
  if (/בוחן/.test(n)) return 'opening';
  if (has('מקט', 'מק"ט', 'קוד פריט', 'ברקוד') || (has('מחיר') && !has('יתרה'))) return 'items';
  if (has('מספר חשבונית', 'אסמכתא', 'פרעון', 'פירעון') && has('יתרה', 'סכום')) return 'open_docs';
  if (/ספק/.test(n) || (has('ספק') && !has('לקוח'))) return 'suppliers';
  return 'customers';
}

// מספרים כמו בתוכנות הישראליות: 1,234.50 · (1,234) · 1,234- · ₪
function num(v) {
  if (typeof v === 'number') return v;
  let s = String(v ?? '').replace(/[₪\s,‏‎]/g, '').trim(); if (!s) return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
  if (/^-/.test(s)) { neg = !neg; s = s.slice(1); }
  const n = Number(s); return Number.isFinite(n) ? (neg ? -n : n) : NaN;
}
function date(v) {
  if (!v) return null; const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + v * 864e5); return d.toISOString().slice(0, 10); }
  return null;
}
const str = (v) => String(v ?? '').replace(/[‏‎]/g, '').replace(/\s+/g, ' ').trim();
const digits = (v) => String(v ?? '').replace(/\D/g, '') || null;
const isCustomerGroup = (g) => /לקוח|חייבים/.test(g || '');
const isSupplierGroup = (g) => /ספק|זכאים|נותני שירות/.test(g || '');

// שורות → רשומות לפי המיפוי, עם הערות לכל שורה בעייתית
function normalize(type, rows, map) {
  const F = fieldsOf(type); const out = []; const issues = [];
  const get = (r, f) => (map[f] == null || map[f] === '' ? '' : r[Number(map[f])]);
  for (const [f, def] of Object.entries(F)) if (def.req && (map[f] == null || map[f] === '')) throw L.httpErr(400, `בחר עמודה עבור "${def.label}"`);
  rows.forEach((r, i) => {
    const line = i + 2; const o = {};
    for (const f of Object.keys(F)) o[f] = get(r, f);
    const name = str(o.name);
    if (!name || /^(סה"?כ|סהכ|total|סך הכל)/i.test(name)) return; // שורות סיכום
    if (type === 'customers' || type === 'suppliers') {
      const bal = o.balance === '' ? 0 : num(o.balance);
      out.push({ line, name, code: str(o.code) || null, tax_id: digits(o.tax_id), phone: str(o.phone) || null, email: str(o.email) || null,
        address: [str(o.address), str(o.city)].filter(Boolean).join(', ') || null, contact_person: str(o.contact_person) || null,
        payment_terms: str(o.payment_terms) || null, notes: str(o.notes) || null, balance: Number.isFinite(bal) ? bal : 0 });
    } else if (type === 'items') {
      const price = o.price === '' ? 0 : num(o.price), cost = o.cost === '' ? 0 : num(o.cost);
      if (!Number.isFinite(price) || !Number.isFinite(cost)) { issues.push(`שורה ${line}: מחיר לא מספרי`); return; }
      out.push({ line, name, sku: str(o.sku) || null, price, cost, unit: str(o.unit) || null, category: str(o.category) || null, barcode: str(o.barcode) || null,
        vat_exempt: /^(1|כן|v|✓|true|פטור)$/i.test(str(o.vat_exempt)) ? 1 : 0 });
    } else if (type === 'opening') {
      let bal;
      if (map.balance != null && map.balance !== '') bal = num(o.balance);
      else bal = num(o.debit) - num(o.credit);
      if (!Number.isFinite(bal)) { issues.push(`שורה ${line}: סכום לא מספרי`); return; }
      if (!bal) return;
      const group = str(o.group);
      out.push({ line, code: str(o.code) || null, name, group, balance: Math.round(bal * 100) / 100, tax_id: digits(o.tax_id),
        party: isCustomerGroup(group) ? 'customer' : isSupplierGroup(group) ? 'supplier' : null });
    } else if (type === 'open_docs') {
      const amount = num(o.amount);
      if (!Number.isFinite(amount)) { issues.push(`שורה ${line}: סכום לא מספרי`); return; }
      if (!amount) return;
      const sd = str(o.side);
      out.push({ line, name, tax_id: digits(o.tax_id), number: str(o.number) || null, date: date(o.date), due_date: date(o.due_date), amount,
        side: /ספק|זכאי/.test(sd) ? 'supplier' : /לקוח|חייב/.test(sd) ? 'customer' : null });
    }
  });
  return { records: out, issues };
}

function findContact(db, companyId, r) {
  if (r.tax_id) { const c = db.prepare('SELECT * FROM contacts WHERE company_id = ? AND tax_id = ?').get(companyId, r.tax_id); if (c) return c; }
  return db.prepare('SELECT * FROM contacts WHERE company_id = ? AND name = ?').get(companyId, r.name);
}

// תצוגה מקדימה: מה ייכנס, מה כבר קיים, ואזהרות. לא משנה כלום.
function preview(db, companyId, { type, rows, map, side }) {
  if (!TYPES[type]) throw L.httpErr(400, 'סוג ייבוא לא מוכר');
  const { records, issues } = normalize(type, rows, map);
  const res = { type, total: records.length, issues: issues.slice(0, 50), sample: records.slice(0, 15), existing: 0 };
  if (type === 'customers' || type === 'suppliers') {
    res.existing = records.filter(r => findContact(db, companyId, r)).length;
    res.withBalance = records.filter(r => r.balance).length; res.balanceSum = sum(records.map(r => r.balance));
  } else if (type === 'items') {
    res.existing = records.filter(r => findItem(db, companyId, r)).length;
  } else if (type === 'opening') {
    const dr = sum(records.filter(r => r.balance > 0).map(r => r.balance)), cr = -sum(records.filter(r => r.balance < 0).map(r => r.balance));
    res.debit = dr; res.credit = cr; res.diff = Math.round((dr - cr) * 100) / 100;
    res.parties = records.filter(r => r.party).length;
    if (Math.abs(res.diff) >= 1) res.issues.unshift(`המאזן לא מאוזן: הפרש ${res.diff.toLocaleString('he-IL')} ₪. ההפרש יירשם בחשבון "יתרות פתיחה" — כדאי לבדוק שלא חסרות שורות.`);
    res.existing = records.filter(r => !r.party && r.code && L.accountByCode(db, companyId, r.code)).length;
  } else if (type === 'open_docs') {
    res.customers = records.filter(r => (r.side || side) !== 'supplier' && r.amount > 0).length;
    res.suppliers = records.filter(r => (r.side || side) === 'supplier' && r.amount > 0).length;
    res.negative = records.filter(r => r.amount < 0).length;
    if (res.negative) res.issues.push(`${res.negative} שורות במינוס (זכות / מקדמה) — לא ייובאו כחוב. אפשר להזין אותן ידנית.`);
    res.sum = sum(records.filter(r => r.amount > 0).map(r => r.amount));
    res.existing = records.filter(r => r.number && db.prepare(`SELECT 1 FROM documents WHERE company_id = ? AND number = ?`).get(companyId, `פתיחה-${r.number}`)).length;
  }
  return res;
}
const sum = (a) => Math.round(a.reduce((s, x) => s + (Number(x) || 0), 0) * 100) / 100;

function findItem(db, companyId, r) {
  if (r.sku) { const x = db.prepare('SELECT * FROM items WHERE company_id = ? AND sku = ?').get(companyId, r.sku); if (x) return x; }
  return db.prepare('SELECT * FROM items WHERE company_id = ? AND name = ? AND sku IS NULL').get(companyId, r.name);
}

// כרטיס לקוח/ספק: חדש, או השלמת פרטים חסרים בכרטיס קיים (לא דורסים מה שכבר הוזן)
function upsertContact(db, companyId, r, kind, source) {
  const ex = findContact(db, companyId, r);
  if (ex) {
    const k = ex.kind === kind || ex.kind === 'both' ? ex.kind : 'both';
    db.prepare(`UPDATE contacts SET kind = ?, tax_id = COALESCE(tax_id, ?), phone = COALESCE(phone, ?), email = COALESCE(email, ?), address = COALESCE(address, ?),
      contact_person = COALESCE(contact_person, ?), payment_terms = COALESCE(payment_terms, ?), notes = COALESCE(notes, ?) WHERE id = ?`)
      .run(k, r.tax_id || null, r.phone || null, r.email || null, r.address || null, r.contact_person || null, r.payment_terms || null, r.notes || null, ex.id);
    return { id: ex.id, created: false };
  }
  const notes = [r.notes, r.code ? `מספר בתוכנה הקודמת: ${r.code}` : null].filter(Boolean).join(' · ') || null;
  const x = db.prepare(`INSERT INTO contacts(company_id, kind, name, tax_id, phone, email, address, contact_person, payment_terms, notes, source) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(companyId, kind, r.name, r.tax_id || null, r.phone || null, r.email || null, r.address || null, r.contact_person || null, r.payment_terms || null, notes, source);
  return { id: Number(x.lastInsertRowid), created: true };
}

function upsertItem(db, companyId, r, source) {
  const ag = (n) => Math.round((Number(n) || 0) * 100);
  const ex = findItem(db, companyId, r);
  if (ex) {
    db.prepare(`UPDATE items SET name = ?, price = ?, cost = CASE WHEN ? > 0 THEN ? ELSE cost END, unit = COALESCE(?, unit), category = COALESCE(?, category),
      barcode = COALESCE(?, barcode), vat_exempt = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(r.name, ag(r.price), ag(r.cost), ag(r.cost), r.unit, r.category, r.barcode, r.vat_exempt ? 1 : 0, ex.id);
    return false;
  }
  db.prepare('INSERT INTO items(company_id, sku, name, unit, price, cost, category, barcode, vat_exempt, source) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(companyId, r.sku, r.name, r.unit, ag(r.price), ag(r.cost), r.category, r.barcode, r.vat_exempt ? 1 : 0, source);
  return true;
}

// הייבוא עצמו — הכל או כלום (טרנזקציה אחת)
function run(db, companyId, { type, rows, map, date: asOf, side = 'customer', source = 'other', file = '' }) {
  if (!TYPES[type]) throw L.httpErr(400, 'סוג ייבוא לא מוכר');
  const { records } = normalize(type, rows, map);
  if (!records.length) throw L.httpErr(400, 'לא נמצאו שורות לייבוא');
  const src = `import:${source}`;
  const D = require('./documents');
  const result = { type, created: 0, updated: 0, docs: 0, accounts: 0, skipped: 0 };
  const tx = db.transaction(() => {
    if (type === 'customers' || type === 'suppliers') {
      const kind = type === 'customers' ? 'customer' : 'supplier'; const open = [];
      for (const r of records) {
        const u = upsertContact(db, companyId, r, kind, src); u.created ? result.created++ : result.updated++;
        if (r.balance > 0 && !(r.code && db.prepare('SELECT 1 FROM documents WHERE company_id = ? AND number = ?').get(companyId, `פתיחה-${r.code}`))) open.push({ name: r.name, amount: r.balance, ref: r.code ? `${r.code}` : null });
      }
      if (open.length && asOf) {
        const o = D.openingBalances(db, companyId, { date: asOf, customers: kind === 'customer' ? open : [], suppliers: kind === 'supplier' ? open : [] });
        result.docs = o.docs;
      }
    } else if (type === 'items') {
      for (const r of records) upsertItem(db, companyId, r, src) ? result.created++ : result.updated++;
    } else if (type === 'open_docs') {
      if (!L.validDate(asOf)) throw L.httpErr(400, 'בחר תאריך מעבר (היום שלפני שמתחילים לעבוד כאן)');
      const cust = [], supp = [];
      for (const r of records) {
        if (r.amount <= 0) { result.skipped++; continue; }
        if (r.number && db.prepare('SELECT 1 FROM documents WHERE company_id = ? AND number = ?').get(companyId, `פתיחה-${r.number}`)) { result.skipped++; continue; }
        const s = r.side || side;
        upsertContact(db, companyId, r, s, src);
        (s === 'supplier' ? supp : cust).push({ name: r.name, ref: r.number, date: r.date && r.date <= asOf ? r.date : asOf, due_date: r.due_date, amount: r.amount });
      }
      if (cust.length || supp.length) result.docs = D.openingBalances(db, companyId, { date: asOf, customers: cust, suppliers: supp }).docs;
    } else if (type === 'opening') {
      if (!L.validDate(asOf)) throw L.httpErr(400, 'בחר את תאריך המאזן');
      const lines = []; const cust = [], supp = [];
      for (const r of records) {
        // כרטיסי לקוחות וספקים → כרטיס + חוב פתוח, כדי שאפשר יהיה לגבות/לשלם ולשלוח תזכורת
        if (r.party === 'customer' && r.balance > 0) { upsertContact(db, companyId, r, 'customer', src); cust.push({ name: r.name, amount: r.balance, ref: r.code }); continue; }
        if (r.party === 'supplier' && r.balance < 0) { upsertContact(db, companyId, r, 'supplier', src); supp.push({ name: r.name, amount: -r.balance, ref: r.code }); continue; }
        // לקוח ביתרת זכות (מקדמה) או ספק ביתרת חובה — לחשבון המרכז, בלי מסמך פתוח
        if (r.party) { upsertContact(db, companyId, r, r.party, src); const ag = Math.round(r.balance * 100);
          lines.push({ account_id: L.accountByRole(db, companyId, r.party === 'customer' ? 'customers' : 'suppliers').id, debit: ag > 0 ? ag : 0, credit: ag < 0 ? -ag : 0, memo: `${r.name} (${ag < 0 ? 'מקדמה' : 'יתרת חובה'})` }); continue; }
        let acc = r.code ? L.accountByCode(db, companyId, r.code) : db.prepare('SELECT * FROM accounts WHERE company_id = ? AND name = ?').get(companyId, r.name);
        if (acc && acc.name !== r.name && r.code) { const alt = L.accountByCode(db, companyId, `H-${r.code}`); acc = alt || null; if (!acc) r.code = `H-${r.code}`; }
        if (!acc) {
          const K = require('./bkmv');
          const t = K.guessType({ name: r.name, group: r.group, tb: '', debit: r.balance > 0 ? r.balance : 0, credit: r.balance < 0 ? -r.balance : 0 });
          let code = r.code; if (!code) { code = `IMP${1000 + result.accounts}`; while (L.accountByCode(db, companyId, code)) code += '1'; }
          const id = L.createAccount(db, companyId, { code, name: r.name, type: t, group_name: r.group || L.TYPE_LABELS[t] });
          acc = { id, type: t }; result.accounts++;
        }
        const ag = Math.round(r.balance * 100);
        if (['income', 'cogs', 'expense', 'finance', 'other'].includes(acc.type)) { lines.push({ account_id: L.accountByRole(db, companyId, 'retained').id, debit: ag > 0 ? ag : 0, credit: ag < 0 ? -ag : 0, memo: `רווח/הפסד: ${r.name}` }); continue; }
        lines.push({ account_id: acc.id, debit: ag > 0 ? ag : 0, credit: ag < 0 ? -ag : 0, memo: r.name });
      }
      const net = lines.reduce((s, l) => s + l.debit - l.credit, 0);
      // חובות הלקוחות/ספקים נרשמים בפקודה נפרדת מול "יתרות פתיחה"; כאן מאזנים את השאר מול אותו חשבון.
      // במאזן מאוזן, חשבון "יתרות פתיחה" מתאפס בסוף שתי הפקודות.
      const partyNet = Math.round((sum(cust.map(c => c.amount)) - sum(supp.map(s => s.amount))) * 100);
      if (net) lines.push({ account_id: L.accountByRole(db, companyId, 'opening').id, debit: net < 0 ? -net : 0, credit: net > 0 ? net : 0, memo: Math.abs(net + partyNet) >= 100 ? 'יתרות פתיחה (כולל הפרש במאזן המיובא)' : 'יתרות פתיחה' });
      const real = lines.filter(l => l.debit || l.credit);
      if (real.length >= 2) { L.postEntry(db, companyId, { date: asOf, ref: 'פתיחה', description: `יתרות פתיחה ממאזן בוחן (${SOURCES[source]?.name || 'ייבוא'})`, source: 'opening', lines: real }); result.entries = 1; }
      result.created = real.length;
      if (cust.length || supp.length) result.docs = D.openingBalances(db, companyId, { date: asOf, customers: cust, suppliers: supp }).docs;
    }
    audit(db, companyId, 'migrate.import', { type, source, file, ...result });
  });
  tx();
  return result;
}

// פריטים (מחירון) של חברה
function listItems(db, companyId, q) {
  const w = ['company_id = ?', 'active = 1']; const a = [companyId];
  if (q) { w.push('(name LIKE ? OR sku LIKE ? OR barcode LIKE ?)'); a.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  return db.prepare(`SELECT * FROM items WHERE ${w.join(' AND ')} ORDER BY name LIMIT 2000`).all(...a);
}
function saveItem(db, companyId, d) {
  const name = str(d.name); if (!name) throw L.httpErr(400, 'חסר שם פריט');
  const price = Math.round(num(d.price) * 100) || 0, cost = Math.round(num(d.cost) * 100) || 0;
  if (d.id) {
    const ex = db.prepare('SELECT 1 FROM items WHERE id = ? AND company_id = ?').get(d.id, companyId); if (!ex) throw L.httpErr(404, 'פריט לא נמצא');
    db.prepare(`UPDATE items SET sku = ?, name = ?, unit = ?, price = ?, cost = ?, category = ?, vat_exempt = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(str(d.sku) || null, name, str(d.unit) || null, price, cost, str(d.category) || null, d.vat_exempt ? 1 : 0, d.id);
    return { id: Number(d.id) };
  }
  if (d.sku && db.prepare('SELECT 1 FROM items WHERE company_id = ? AND sku = ?').get(companyId, str(d.sku))) throw L.httpErr(400, 'כבר קיים פריט עם המק"ט הזה');
  const r = db.prepare('INSERT INTO items(company_id, sku, name, unit, price, cost, category, vat_exempt, source) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(companyId, str(d.sku) || null, name, str(d.unit) || null, price, cost, str(d.category) || null, d.vat_exempt ? 1 : 0, 'manual');
  return { id: Number(r.lastInsertRowid) };
}
function deleteItem(db, companyId, id) { db.prepare('UPDATE items SET active = 0 WHERE id = ? AND company_id = ?').run(id, companyId); }

function init(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    sku TEXT, name TEXT NOT NULL, unit TEXT,
    price INTEGER NOT NULL DEFAULT 0,   -- מחיר מכירה לפני מע"מ, אגורות
    cost INTEGER NOT NULL DEFAULT 0,    -- מחיר קנייה, אגורות
    category TEXT, barcode TEXT,
    vat_exempt INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    source TEXT,
    created_at TEXT DEFAULT (datetime('now')), updated_at TEXT
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS ix_items_company ON items(company_id, name)');
}

module.exports = { SOURCES, TYPES, FIELDS, fieldsOf, read, autoMap, guessType, normalize, preview, run, num, date, init, upsertContact, upsertItem, listItems, saveItem, deleteItem, isCustomerGroup, isSupplierGroup };
