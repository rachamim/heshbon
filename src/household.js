// משק בית ("רמי ומשפחה"): ישות פרטית בלי מע"מ ובלי מקדמות.
// המטרה: לרכז הוצאות פרטיות, ובעיקר את מה שמזכה בזיכוי או בהחזר מס, ולהראות כמה אפשר לקבל בחזרה.
// מקורות (נבדקו 1.12.2026):
// - תרומות, סעיף 46: זיכוי 35% ליחיד; מינימום 207 ₪ בשנת 2026; מ-1.1.2026 הזיכוי רק לתרומות שדווחו ב"תרומות ישראל".
//   כל-זכות, "זיכוי ממס הכנסה בשל תרומה (סעיף 46)"; ביזפורטל 2026.
// - ביטוח חיים ואובדן כושר עבודה, סעיף 45א: זיכוי 25% מהפרמיה (תקרות — לבדיקה).
// - הפקדה לקופת גמל לקצבה כעמית לא מוטב: זיכוי 35% עד תקרה (סעיף 45א(ד)); עצמאי — גם ניכוי לפי סעיף 47 (תקרות — לבדיקה).
// - בקשה להחזר מס (טופס 135): עד 6 שנים אחורה. gov.il/he/service/itc135
// כל סכום כאן הוא הערכה לבדיקת רו"ח, לא חישוב מס סופי.
const L = require('./ledger');

// [קוד, שם, סוג, קבוצה, הטבה]
const HH_ACCOUNTS = [
  ['4500', 'משכורת (לפי טופס 106)', 'income', 'הכנסות', 'salary'],
  ['4510', 'דיבידנד ומשיכות מהחברות', 'income', 'הכנסות', null],
  ['4520', 'הכנסה משכר דירה', 'income', 'הכנסות', null],
  ['7500', 'תרומות למוסד עם אישור 46', 'expense', 'מזכה במס', 'donation'],
  ['7510', 'ביטוח חיים ואובדן כושר עבודה', 'expense', 'מזכה במס', 'life_insurance'],
  ['7520', 'הפקדות עצמאיות לפנסיה / קופת גמל', 'expense', 'מזכה במס', 'pension'],
  ['7530', 'הוצאות רפואיות ושיקום', 'expense', 'מזכה במס', 'medical'],
  ['7540', 'לימודים אקדמיים', 'expense', 'מזכה במס', 'degree'],
  ['7550', 'חינוך, גנים וחוגים', 'expense', 'בית', null],
  ['7560', 'משכנתא ושכר דירה', 'expense', 'בית', null],
  ['7570', 'ארנונה, חשמל, מים וגז', 'expense', 'בית', null],
  ['7580', 'רכב פרטי (טסט, ביטוח, דלק, תיקונים)', 'expense', 'רכב', null],
  ['7590', 'קניות ומזון', 'expense', 'בית', null],
  ['7600', 'קנסות ודוחות', 'expense', 'בית', null],
  ['7610', 'ביטוחים אחרים (דירה, בריאות)', 'expense', 'בית', null],
  ['7620', 'פנאי, חופשות ומתנות', 'expense', 'בית', null],
];

const BENEFIT = Object.fromEntries(HH_ACCOUNTS.filter(a => a[4]).map(a => [a[0], a[4]]));
const DONATION_MIN = { 2026: 207 };  // מינימום לתרומה מזכה; שנים אחרות — לבדיקה

const isHousehold = (db, cid) => (db.prepare('SELECT entity_type FROM companies WHERE id = ?').get(cid) || {}).entity_type === 'household';

function applyType(db, cid) {
  const ins = db.prepare('INSERT INTO accounts(company_id, code, name, type, role, group_name, taxable) VALUES (?,?,?,?,?,?,0)');
  for (const [code, name, type, group] of HH_ACCOUNTS) if (!L.accountByCode(db, cid, code)) ins.run(cid, code, name, type, null, group);
  db.prepare('UPDATE companies SET advance_rate = 0 WHERE id = ?').run(cid);
  db.prepare(`UPDATE accounts SET taxable = 0 WHERE company_id = ? AND type = 'income'`).run(cid);
  // בעל הבית: צד קשור מסוג אדם (נוצר לפי השם, אם עוד לא קיים)
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(cid);
  if (!c.owner_party_id) {
    const owner = c.name.replace(/\s*(ו?משפחה|משפחת)\s*/g, ' ').trim() || c.name;
    let p = db.prepare(`SELECT id FROM parties WHERE kind = 'person' AND (name = ? OR (id_number IS NOT NULL AND id_number = ?))`).get(owner, c.vat_id || '');
    // בעל מניות קיים ששמו מכיל את השם (למשל "רמי (רחמים) דמרי") — רק אם יש בדיוק אחד כזה
    if (!p && owner.length >= 2) { const like = db.prepare(`SELECT id, name, hints FROM parties WHERE kind = 'person'`).all().filter(x => [x.name, ...String(x.hints || '').split(',')].some(n => String(n).trim().split(/[\s()]+/).includes(owner.split(' ')[0]))); if (like.length === 1) p = like[0]; }
    if (!p) p = { id: Number(db.prepare(`INSERT INTO parties(name, kind, id_number) VALUES (?, 'person', ?)`).run(owner, c.vat_id || null).lastInsertRowid) };
    db.prepare('UPDATE companies SET owner_party_id = ? WHERE id = ?').run(p.id, cid);
  }
}

const sumAcc = (db, cid, code, year) => {
  const a = L.accountByCode(db, cid, code); if (!a) return 0;
  return db.prepare(`SELECT COALESCE(SUM(jl.debit - jl.credit),0) s FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
    WHERE jl.account_id = ? AND substr(je.date,1,4) = ?`).get(a.id, String(year)).s;
};

// מה נאסף בשנה, וכמה זה שווה בהחזר (הערכה)
function refundYear(db, cid, year) {
  const items = [];
  const don = sumAcc(db, cid, '7500', year);
  const min = DONATION_MIN[year];
  items.push({ key: 'donation', title: 'תרומות (סעיף 46)', amount: don,
    credit: don && (!min || don / 100 > min) ? Math.round(don * 0.35) : 0,
    note: min ? (don / 100 > min ? 'זיכוי 35% מסכום התרומות.' : `מתחת למינימום של ${min} ₪ לשנה — אין זיכוי.`) : 'זיכוי 35%. סכום המינימום לשנה הזו — לבדיקה.',
    warn: year >= 2026 ? 'מ-2026 הזיכוי ניתן רק לתרומות שהעמותה דיווחה ב"תרומות ישראל". כדאי לבדוק באזור האישי ברשות המסים שכל תרומה מופיעה שם.' : null });
  const life = sumAcc(db, cid, '7510', year);
  items.push({ key: 'life_insurance', title: 'ביטוח חיים ואובדן כושר (סעיף 45א)', amount: life, credit: Math.round(life * 0.25),
    note: 'זיכוי 25% מהפרמיה. ביטוח מבנה וחלק החיסכון בפוליסה לא נכללים. תקרות — לבדיקה.' });
  const pen = sumAcc(db, cid, '7520', year);
  items.push({ key: 'pension', title: 'הפקדות עצמאיות לפנסיה', amount: pen, credit: Math.round(pen * 0.35),
    note: 'זיכוי עד 35% עד תקרה שתלויה בהכנסה (סעיפים 45א ו-47). הסכום כאן הוא הגבול העליון — לבדיקה.' });
  const med = sumAcc(db, cid, '7530', year);
  items.push({ key: 'medical', title: 'הוצאות רפואיות ושיקום', amount: med, credit: null,
    note: 'אין זיכוי כללי על הוצאות רפואיות. יש הטבות בנכות, בילד עם צרכים מיוחדים ובקרוב במוסד (סעיף 44) — לבדוק אם רלוונטי.' });
  const deg = sumAcc(db, cid, '7540', year);
  items.push({ key: 'degree', title: 'לימודים אקדמיים', amount: deg, credit: null,
    note: 'סיום תואר מזכה בנקודות זיכוי בשנים שאחרי הסיום. מצרפים אישור זכאות לתואר.' });
  const sal = -sumAcc(db, cid, '4500', year);
  items.push({ key: 'salary', title: 'משכורות (טפסי 106)', amount: sal, credit: null,
    note: sal ? 'לצרף לבקשה את כל טפסי 106 של השנה.' : 'אם הייתה משכורת — חסר טופס 106. בלי 106 אי אפשר להגיש.' });
  const total = items.reduce((s, i) => s + (i.credit || 0), 0);
  return { year, items, total };
}

function refund(db, cid, today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())) {
  if (!isHousehold(db, cid)) throw L.httpErr(400, 'זה לא משק בית');
  const cy = Number(today.slice(0, 4));
  const years = [];
  for (let y = cy - 1; y >= cy - 6; y--) years.push(refundYear(db, cid, y));
  return { years, current: refundYear(db, cid, cy), closing: { year: cy - 6, date: `${cy}-12-31` }, link: 'https://www.gov.il/he/service/itc135',
    disclaimer: 'הערכה לפי מה שנרשם בתוכנה. הזיכוי ניתן רק כנגד מס ששולם בפועל. לא ייעוץ מס — לבדוק עם רו"ח לפני הגשה.' };
}

module.exports = { HH_ACCOUNTS, BENEFIT, DONATION_MIN, isHousehold, applyType, refund, refundYear };
