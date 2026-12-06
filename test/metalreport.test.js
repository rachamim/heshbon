// דוח יומי לבעלים (מודול המתכות): בנק + צ'קים + הזמנות מהמודול, אזהרות, תזכורת בנק למנהל המפעל, פעם אחת ביום
const test = require('node:test');
const assert = require('node:assert');
process.env.MODULES = 'metal';
const DB = require('../src/db');
const MOD = require('../src/modules');
const LEADS = require('../src/leads');
const S = require('../src/sales');
const L = require('../src/ledger');
const B = require('../src/bank');
const CF = require('../src/cashflow');
const METAL = require('../src/metalsync');
const MR = require('../src/metalreport');

const today = METAL.todayIL();
const add = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

test('דוח יומי: תזרים משולב, צ\'קים, אזהרות ותזכורת בנק', async () => {
  const db = DB.open(':memory:'); MOD.ensure(db); LEADS.ensure(db); S.ensure(db); METAL.ensure(db); MR.ensure(db);
  const c1 = L.createCompany(db, { name: 'מתכות' });
  const mails = []; const smtp = async (to, subject, text, att, html) => { mails.push({ to, subject, text, html }); return { sent: true }; };
  const now = Date.now();
  const reply = { company: 'דמרי מתכות', to: 'owner@example.com', kobi: 'manager@example.com', url: 'https://metal.example',
    activity: [{ at: now - 3600e3, who: 'קובי', text: 'הצעה 2026-004 לבוני הצפון: נשלחה ללקוח' }],
    leads: { received: [{ at: now - 5 * 3600e3, source: 'whatsapp', customer: 'בוני הצפון', quote: '2026-004' }], waiting: [], respTarget: 24 },
    sent: [{ num: '2026-004', customer: 'בוני הצפון', net: 12000, sentAt: now - 3600e3, reqAt: now - 5 * 3600e3, hours: 4 }], avgResponseH: 6, responses30: 3,
    won: [{ num: '2026-001', customer: 'פרטי', net: 10000 }], lost: [], pipeline: { n: 2, net: 30000 }, missingTerms: ['פרטי'],
    cash: { weeks: Array.from({ length: 8 }, (_, i) => ({ in: i === 0 ? 3540 : 0, out: i === 2 ? -50000 : 0 })), totals: { in: 3540, overdue: 0 } },
    warnings: [{ level: 'high', text: 'ללקוחות האלה יש הזמנה מאושרת בלי חוזה ובלי תנאי תשלום: פרטי.' }] };
  const calls = [];
  METAL._setPost(async (url, body) => { calls.push({ url, body: JSON.parse(body) }); return url.endsWith('/report') ? reply : { quotes: [], follow: {} }; });

  // בלי מודול פעיל — כלום
  assert.strictEqual(await MR.daily(db, smtp, { base: 'https://h.example', force: true }), 0);
  MOD.set(db, c1, ['metal']);
  const ba = B.createBankAccount(db, c1, { name: 'הפועלים' });
  B.importStatement(db, ba, { rows: [{ date: add(-3), description: 'יתרה', reference: '', amount: 2000000, balance: 2000000 }] }, 'x');
  db.prepare(`UPDATE bank_pulls SET at = ? WHERE bank_account_id = ?`).run(add(-3) + ' 08:00:00', ba);
  CF.saveCheque(db, c1, { direction: 'in', contact_name: 'בוני הצפון', amount: 8000, due_date: add(5) });
  CF.saveCheque(db, c1, { direction: 'out', contact_name: 'פלדות הצפון', amount: 3000, due_date: add(2) });
  // הצעה שכבר הפכה לחשבונית — נשלחת למודול כדי שלא תיספר פעמיים
  const { id: pid } = S.saveProposal(db, c1, { kind: 'quote', date: today, contact_name: 'א', lines: [{ description: 'x', quantity: 1, unit_price: 100 }] });
  db.prepare(`UPDATE proposals SET ext_ref = 'metal:q9', document_id = 1 WHERE id = ?`).run(pid);

  const n = await MR.daily(db, smtp, { base: 'https://h.example', force: true });
  assert.strictEqual(n, 1);
  const rc = calls.find(c => c.url.endsWith('/api/heshbon/report'));
  assert.deepStrictEqual(rc.body.invoiced, ['q9']); assert.strictEqual(rc.body.cid, c1);
  const own = mails.find(m => m.to === 'owner@example.com');
  assert.ok(own, 'נשלח לבעלים');
  assert.match(own.html, /dir="rtl"/);
  assert.match(own.html, /ממה לחשוש/);
  assert.match(own.html, /בלי חוזה ובלי תנאי תשלום: פרטי/);
  assert.match(own.html, /לא עודכנו מהבנק: הפועלים/);
  assert.match(own.html, /20,000 ₪/);
  assert.match(own.html, /נכנס · בוני הצפון/);
  assert.match(own.html, /ענינו תוך 4 שעות/);
  assert.match(own.html, /קובי/);
  assert.match(own.text, /בבנק היום: 20,000 ₪/);
  assert.match(own.subject, /דוח בוקר/);
  // תזכורת בנק למנהל המפעל, כי הבנק לא נמשך היום
  const rem = mails.find(m => m.to === 'manager@example.com');
  assert.ok(rem); assert.match(rem.subject, /למשוך את הבנק/);

  // באותו יום בלי force — לא נשלח שוב
  mails.length = 0;
  await MR.daily(db, smtp, { base: 'https://h.example' });
  assert.strictEqual(mails.length, 0);

  // יתרה שיורדת למינוס בתזרים ← אזהרה אדומה
  const r2 = MR.compose(db, c1, { ...reply, cash: { weeks: Array.from({ length: 8 }, (_, i) => ({ in: 0, out: i === 1 ? -40000 : 0 })), totals: { in: 0, overdue: 0 } }, warnings: [] }, { today, base: '', metalUrl: '' });
  assert.ok(r2.warnings.some(w => w.level === 'high' && /למינוס/.test(w.text)));
  // חשבון במסגרת אשראי: מתריעים על חריגה מהמסגרת, לא על עצם המינוס
  db.prepare('UPDATE bank_accounts SET credit_limit = ? WHERE id = ?').run(1000000, ba);
  const r4 = MR.compose(db, c1, { ...reply, cash: { weeks: Array.from({ length: 8 }, (_, i) => ({ in: 0, out: i === 1 ? -40000 : 0 })), totals: { in: 0, overdue: 0 } }, warnings: [] }, { today, base: '', metalUrl: '' });
  assert.ok(r4.warnings.some(w => w.level === 'high' && /מסגרת האשראי/.test(w.text)), JSON.stringify(r4.warnings));
  assert.match(r4.html, /פנוי במסגרת/);
  // בנק שלא נמשך אף פעם: לא מראים מינוס מדומה, אומרים שהיתרה לא ידועה
  db.prepare('DELETE FROM bank_pulls').run(); db.prepare('DELETE FROM bank_txns').run();
  const r3 = MR.compose(db, c1, { ...reply, warnings: [] }, { today, base: '', metalUrl: '' });
  assert.ok(r3.warnings.some(w => /עוד לא נמשך אף פעם/.test(w.text)));
  assert.ok(!r3.warnings.some(w => /למינוס/.test(w.text)));
  assert.match(r3.html, /לא ידוע/);
});
