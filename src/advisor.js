// יועץ: תכנון מס חוקי על בסיס הנתונים, ותשובות לרשויות המס (טיוטה בלבד — נשלחת רק אחרי אישור אדם)
const L = require('./ledger');
const R = require('./related');
const S = require('./savings');
const taxparams = require('./taxparams');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // תאריך לפי שעון ישראל
const fmt = (ag) => (ag / 100).toLocaleString('he-IL', { maximumFractionDigits: 0 });

// תמונת מצב עובדתית של כל החברות — מה שהמודל מקבל, ושום דבר מעבר לזה
function facts(db, companyId = null) {
  const y = Number(today().slice(0, 4));
  const from = `${y}-01-01`;
  const comps = db.prepare(`SELECT * FROM companies ${companyId ? 'WHERE id = ?' : 'ORDER BY active DESC'}`).all(...(companyId ? [companyId] : []));
  const lines = [];
  for (const c of comps) {
    const pl = L.profitAndLoss(db, c.id, from, today());
    const prev = L.profitAndLoss(db, c.id, `${y - 1}-01-01`, `${y - 1}-12-31`);
    const emps = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(car_value),0) car FROM employees WHERE company_id = ? AND active = 1').get(c.id);
    lines.push(`חברה: ${c.name} (ח.פ ${c.vat_id || '—'}), ${c.active ? 'פעילה' : 'לא פעילה'}. מקדמות ${c.advance_rate || 0}%. ` +
      `שנה נוכחית עד היום: הכנסות ${fmt(pl.income)} ₪, רווח ${fmt(pl.profit)} ₪. שנה קודמת: הכנסות ${fmt(prev.income)} ₪, רווח ${fmt(prev.profit)} ₪. עובדים פעילים: ${emps.n}${emps.car ? `, שווי רכב חודשי רשום ${fmt(emps.car)} ₪` : ''}.`);
  }
  const m = R.matrix(db);
  for (const r of m.rows.filter(r => r.balance)) lines.push(`יתרה: ${r.party} ${r.balance > 0 ? 'חייב ל' : 'מגיע לו מ'}${r.company} ${fmt(Math.abs(r.balance))} ₪.`);
  for (const p of m.people) lines.push(`סיכום ${p.name}: החברות חייבות לו ${fmt(p.owedToHim)} ₪, הוא חייב לחברות ${fmt(p.heOwes)} ₪.`);
  for (const w of R.taxChecks(db, y)) lines.push(`אזהרה: ${w.text}`);
  for (const c of S.companyCosts(db).filter(c => c.dormant)) lines.push(`חברה בלי הכנסות בשנה האחרונה: ${c.name}, הוצאות ${fmt(c.expenses)} ₪, מתוכן רו"ח ${fmt(c.cpa)} ₪.`);
  const holdings = db.prepare('SELECT p.name, c.name AS company, h.percent FROM holdings h JOIN parties p ON p.id = h.party_id JOIN companies c ON c.id = h.company_id').all();
  for (const h of holdings) lines.push(`החזקה: ${h.name} מחזיק ${h.percent}% מ${h.company}.`);
  const tp = taxparams.get(db, y);
  lines.push(`פרמטרים ${y}: מע"מ ${tp.vatRate}%, ריבית סעיף 3(ט) ${tp.section3t}%, מס חברות 23%, מס על דיבידנד לבעל מניות מהותי 30% (+3% מס יסף מעל התקרה).`);
  return lines.join('\n');
}

const RULES = `כללים מחייבים:
- רק תכנון מס חוקי לפי פקודת מס הכנסה וחוק מע"מ. לא מציעים העלמת הכנסה, רישום פיקטיבי, חשבוניות פיקטיביות או הסתרת מידע מהרשויות.
- כשמהלך נמצא בתחום אפור או שנוי במחלוקת, כותבים זאת במפורש, מציינים את הסיכון (למשל "עמדה חייבת בדיווח", סעיף 86 עסקה מלאכותית) וממליצים לבדוק עם רו"ח לפני ביצוע.
- מתבססים רק על העובדות שבהמשך. אם חסר נתון — כותבים מה חסר, לא ממציאים.
- עברית פשוטה, קצר, לפי סדר החיסכון הצפוי. לכל הצעה: מה עושים, כמה חוסך בערך, מה הסיכון, מי צריך לבצע.`;

async function taxPlan(db, AI, companyId = null) {
  const prompt = `אתה יועץ מס ישראלי מנוסה ושמרן. הנה עובדות על קבוצת החברות של הלקוח (מתוך הנהלת החשבונות):\n\n${facts(db, companyId)}\n\n${RULES}\n\nכתוב עד 8 הצעות קונקרטיות להקטנת המס (מס חברות, דיבידנד, מס על שכר בעלי מניות, מע"מ, הוצאות עודפות, הלוואות בעלי מניות 3(ט)/3(ט1), חברות רדומות, שווי רכב, הפרשות פנסיוניות ופיצויים, עיתוי משיכת רווחים — שכר מול דיבידנד). בסוף — "מה לבדוק עם רו"ח לפני ביצוע".`;
  return { text: await AI.ask(prompt, 3000), facts: facts(db, companyId) };
}

async function authorityReply(db, AI, { companyId, letterText, buffer, mimeType, notes }) {
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(companyId);
  const prompt = `מצורף מכתב/דרישה מרשות המסים (או רשות אחרת) שהתקבל אצל ${c ? c.name : 'החברה'}.${letterText ? `\nתוכן המכתב:\n${letterText}` : ''}
${notes ? `\nהערות של הלקוח: ${notes}` : ''}

עובדות מהנהלת החשבונות:
${facts(db, companyId)}

משימה:
1. סכם בשתי שורות: מה הרשות דורשת, עד מתי, ומה הסכום.
2. כתוב טיוטת תשובה רשמית בעברית, מנומסת ועניינית, על בסיס העובדות בלבד. אם יש טענות שאפשר להעלות (למשל הוצאה מוכרת, טעות בחישוב, שווי שנרשם, פריסת תשלומים) — הצג אותן עם הנימוק. אל תודה בחוב שלא הוכח, ואל תטען טענה שאין לה בסיס בעובדות.
3. רשום אילו מסמכים לצרף לתשובה.
4. רשום מה חסר כדי לענות טוב יותר.
הטיוטה תישלח רק אחרי אישור אדם ורו"ח. אל תבטיח תוצאות.`;
  return { text: buffer ? await AI.askWithFile(prompt, buffer, mimeType, 3000) : await AI.ask(prompt, 3000) };
}

module.exports = { facts, taxPlan, authorityReply };
