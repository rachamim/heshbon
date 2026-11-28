// משיכת תנועות ישירות מאתר הבנק / חברת האשראי.
// המשתמש מקליד את פרטי הכניסה בכל פעם — הם לא נשמרים בשום מקום, רק בזיכרון בזמן המשיכה.
// מבוסס על israeli-bank-scrapers (קוד פתוח) — נכנס לאתר כמו דפדפן ומוריד את התנועות.
const B = require('./bank');
const L = require('./ledger');

const PROVIDERS = {
  hapoalim: { name: 'בנק הפועלים', fields: [['userCode', 'קוד משתמש'], ['password', 'סיסמה']] },
  leumi: { name: 'בנק לאומי', fields: [['username', 'שם משתמש'], ['password', 'סיסמה']] },
  discount: { name: 'בנק דיסקונט', fields: [['id', 'תעודת זהות'], ['password', 'סיסמה'], ['num', 'קוד מזהה']] },
  mizrahi: { name: 'מזרחי טפחות', fields: [['username', 'שם משתמש'], ['password', 'סיסמה']] },
  beinleumi: { name: 'הבינלאומי', fields: [['username', 'שם משתמש'], ['password', 'סיסמה']] },
  isracard: { name: 'ישראכרט', fields: [['id', 'תעודת זהות'], ['card6Digits', '6 ספרות אחרונות של הכרטיס'], ['password', 'סיסמה']] },
  amex: { name: 'אמריקן אקספרס', fields: [['id', 'תעודת זהות'], ['card6Digits', '6 ספרות אחרונות של הכרטיס'], ['password', 'סיסמה']] },
  max: { name: 'מקס', fields: [['username', 'שם משתמש'], ['password', 'סיסמה']] },
  visaCal: { name: 'כאל', fields: [['username', 'שם משתמש'], ['password', 'סיסמה']] },
};

const jobs = new Map(); // מזהה → מצב המשיכה (בלי פרטי הכניסה)

async function browserPath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) return { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  const mod = require('@sparticuz/chromium'); const chromium = mod.default || mod;
  return { executablePath: await chromium.executablePath(), args: [...chromium.args, '--disable-dev-shm-usage'] };
}

function startSync(db, { companyId, bankAccountId, provider, credentials, days = 60 }) {
  const ba = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND company_id = ?').get(bankAccountId, companyId);
  if (!ba) throw L.httpErr(404, 'חשבון לא נמצא');
  const p = PROVIDERS[provider]; if (!p) throw L.httpErr(400, 'בנק / חברת אשראי לא נתמכים');
  for (const [k] of p.fields) if (!credentials || !String(credentials[k] || '').trim()) throw L.httpErr(400, 'חסרים פרטי כניסה');
  const id = Math.random().toString(36).slice(2, 10);
  const job = { id, state: 'running', step: 'מתחבר לאתר…', started: Date.now(), result: null, error: null, bankAccountId };
  jobs.set(id, job);
  (async () => {
    let creds = { ...credentials }; // נמחק בסוף
    try {
      const { createScraper } = require('israeli-bank-scrapers');
      const last = db.prepare('SELECT MAX(date) d FROM bank_txns WHERE bank_account_id = ?').get(ba.id).d;
      const start = last ? new Date(Date.parse(last) - 10 * 864e5) : new Date(Date.now() - days * 864e5);
      const br = await browserPath();
      const scraper = createScraper({ companyId: provider, startDate: start, combineInstallments: false, showBrowser: false, defaultTimeout: 60000, ...br });
      scraper.onProgress((cid, ev) => { job.step = { START_SCRAPING: 'מתחיל…', LOGGING_IN: 'נכנס לחשבון…', LOGIN_SUCCESS: 'נכנס בהצלחה, מוריד תנועות…', LOGIN_FAILED: 'הכניסה נכשלה', CHANGE_PASSWORD: 'הבנק מבקש להחליף סיסמה', END_SCRAPING: 'מסיים…' }[ev.type] || job.step; });
      const res = await scraper.scrape(creds);
      creds = null;
      if (!res.success) throw new Error(errText(res.errorType, res.errorMessage));
      const rows = [];
      for (const acc of res.accounts || []) {
        for (const t of acc.txns || []) {
          if (t.status === 'pending') continue; // רק תנועות שנקלטו סופית
          const amt = Number(t.chargedAmount ?? t.originalAmount);
          if (!amt) continue;
          rows.push({ date: String(t.date).slice(0, 10), value_date: t.processedDate ? String(t.processedDate).slice(0, 10) : null,
            description: [t.description, t.memo].filter(Boolean).join(' · ').trim(), reference: t.identifier != null ? String(t.identifier) : '',
            amount: Math.round(amt * 100), balance: null });
        }
      }
      // יתרה עדכנית — לתנועה האחרונה (אם הבנק מחזיר)
      const bal = (res.accounts || []).map(a => a.balance).find(b => typeof b === 'number');
      if (bal != null && rows.length) { rows.sort((a, b) => a.date.localeCompare(b.date)); rows[rows.length - 1].balance = Math.round(bal * 100); }
      const r = B.importStatement(db, ba.id, { rows }, `sync-${Date.now()}`);
      job.result = { found: rows.length, added: r.added, accounts: (res.accounts || []).map(a => a.accountNumber) };
      job.state = 'done'; job.step = `נמשכו ${rows.length} תנועות, ${r.added} חדשות`;
    } catch (e) {
      job.state = 'error'; job.error = e.message || String(e); job.step = 'נכשל';
    } finally { creds = null; }
  })();
  return { id };
}

function errText(type, msg) {
  return { INVALID_PASSWORD: 'פרטי הכניסה שגויים', CHANGE_PASSWORD: 'הבנק מבקש להחליף סיסמה — היכנס פעם אחת לאתר הבנק והחלף', ACCOUNT_BLOCKED: 'החשבון באתר חסום', TIMEOUT: 'האתר לא הגיב בזמן — נסה שוב', TWO_FACTOR_RETRIEVER_MISSING: 'הבנק דורש קוד SMS — עדיין לא נתמך לחשבון הזה' }[type] || msg || 'שגיאה לא ידועה';
}

function getJob(id) {
  const j = jobs.get(id); if (!j) throw L.httpErr(404, 'לא נמצא');
  if (j.state !== 'running' && Date.now() - j.started > 30 * 60000) jobs.delete(id);
  return { state: j.state, step: j.step, result: j.result, error: j.error };
}

module.exports = { PROVIDERS, startSync, getJob };
