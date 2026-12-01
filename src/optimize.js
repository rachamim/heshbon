// "כל שקל": רשימה אחת של כסף שאפשר עוד לקבל או לחסוך — מע"מ שלא קוזז, החזרי מס, חובות בין הישויות.
// כל פריט מציין מקור ומסומן "לבדיקת רו"ח". זה לא ייעוץ מס.
const L = require('./ledger');
const D = require('./documents');
const SV = require('./savings');
const HH = require('./household');
const R = require('./related');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

function scan(db, { companyIds = null, now = today() } = {}) {
  const items = [];
  const cos = db.prepare('SELECT * FROM companies WHERE active = 1 ORDER BY name').all().filter(c => !companyIds || companyIds.includes(c.id));
  const y = Number(now.slice(0, 4));
  for (const c of cos) {
    if (c.entity_type === 'household') {
      const r = HH.refund(db, c.id, now);
      const open = r.years.filter(x => x.total > 0);
      if (open.length) items.push({ company_id: c.id, company: c.name, kind: 'refund', amount: open.reduce((s, x) => s + x.total, 0),
        title: `החזר מס אפשרי לשנים ${open.map(x => x.year).join(', ')}`, action: 'מגישים טופס 135 לכל שנה, עם האישורים (תרומות, ביטוח חיים, פנסיה, 106).', link: r.link, route: 'household' });
      const closing = r.years.find(x => x.year === r.closing.year);
      const daysLeft = Math.round((Date.parse(r.closing.date) - Date.parse(now)) / 864e5);
      if (daysLeft <= 60) items.push({ company_id: c.id, company: c.name, kind: 'deadline', amount: closing ? closing.total : 0, urgent: true,
        title: `שנת ${r.closing.year} נסגרת להחזר מס ב-${r.closing.date.split('-').reverse().join('.')} (עוד ${daysLeft} ימים)`, action: 'אם הייתה משכורת, תרומות או ביטוח חיים באותה שנה — להגיש בקשה עכשיו.', link: r.link, route: 'household' });
      if (now.slice(5, 7) >= '10') items.push({ company_id: c.id, company: c.name, kind: 'yearend', amount: 0,
        title: `לפני 31.12.${y}: תרומות והפקדות לפנסיה נספרות לפי השנה שבה שולמו`, action: 'מי שמתכנן תרומה או הפקדה עצמאית לפנסיה — לשלם עד סוף השנה כדי שתיכנס לזיכוי של השנה הזו.', route: 'household' });
      continue;
    }
    if (c.entity_type === 'nonprofit') continue;
    // 1. חשבוניות ספק מעל הסף בלי מספר הקצאה — המע"מ לא מתקזז
    const noAlloc = db.prepare(`SELECT id, number, contact_name, date, net, vat FROM documents WHERE company_id = ? AND kind = 'purchase_invoice' AND status <> 'cancelled'
      AND vat > 0 AND (allocation_number IS NULL OR allocation_number = '') AND date >= ?`).all(c.id, `${y - 1}-01-01`)
      .filter(d => d.net / 100 > D.allocationThreshold(d.date));
    if (noAlloc.length) items.push({ company_id: c.id, company: c.name, kind: 'allocation', amount: noAlloc.reduce((s, d) => s + d.vat, 0),
      title: `${noAlloc.length} חשבוניות ספק מעל הסף בלי מספר הקצאה`, action: 'לבקש מכל ספק מספר הקצאה. בלי מספר — אסור לקזז את המע"מ שלהן.', route: 'expenses', docs: noAlloc.slice(0, 20) });
    // 2. תשלומים מהבנק בלי חשבונית — מע"מ שלא קוזז
    const pw = SV.paymentsWithoutInvoice(db, c.id);
    if (pw.list.length) items.push({ company_id: c.id, company: c.name, kind: 'no_invoice', amount: pw.vatLost,
      title: `${pw.list.length} תשלומים בלי חשבונית (שנה אחרונה)`, action: 'לבקש חשבונית מס מהספקים. בלי חשבונית אין קיזוז מע"מ, וההוצאה קשה להוכחה.', route: 'savings' });
    // 3. רכב וטלפון שנרשמו בלי קיזוז מע"מ בכלל
    const zero = db.prepare(`SELECT COUNT(*) n, COALESCE(SUM(d.vat),0) v FROM documents d JOIN accounts a ON a.id = d.account_id WHERE d.company_id = ? AND d.kind = 'purchase_invoice' AND d.status <> 'cancelled'
      AND d.vat > 0 AND d.vat_deductible_pct = 0 AND d.is_asset = 0 AND a.code IN ('7020','7030','7040') AND d.date >= ?`).get(c.id, `${y - 1}-01-01`);
    if (zero.n) items.push({ company_id: c.id, company: c.name, kind: 'vat_partial', amount: Math.round(zero.v * 2 / 3),
      title: `${zero.n} הוצאות רכב / טלפון נרשמו בלי קיזוז מע"מ`, action: 'הוצאות שוטפות של רכב פרטי וטלפון נייד שמשמשים לעסק — בדרך כלל מותר לקזז 2/3 מהמע"מ (תקנה 18). לבדוק עם רו"ח ולתקן.', route: 'expenses' });
  }
  // 4. בעלי מניות: יתרות שעלולות להפוך לדיבידנד (3(ט1)) או לחייב ריבית (3(ט))
  for (const ch of R.taxChecks(db, y).filter(ch => !companyIds || companyIds.includes(ch.company_id)))
    items.push({ company_id: ch.company_id, company: ch.company, kind: ch.type === '3t1' ? 'section3t1' : 'section3t', amount: ch.type === '3t' ? ch.interest : 0, urgent: ch.type === '3t1',
      title: ch.type === '3t1' ? `יתרת חוב של ${ch.party} מסוף השנה הקודמת` : `${ch.party} חייב ל${ch.company}`, action: ch.text, route: 'related' });
  return { items: items.sort((a, b) => (b.urgent ? 1 : 0) - (a.urgent ? 1 : 0) || b.amount - a.amount), total: items.reduce((s, i) => s + (i.amount || 0), 0),
    disclaimer: 'הערכה לפי מה שרשום בתוכנה. לא ייעוץ מס — כל פריט לבדיקת רואה החשבון.' };
}

module.exports = { scan };
