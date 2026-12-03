// "משתמש רובוט": התקנה ריקה ← אשף ← נתונים אמיתיים ← כל מסך, כל לשונית, כל כפתור.
// מדווח: שגיאות JS, בקשות שנכשלו, undefined/null/NaN/[object Object]/JSON גולמי על המסך, חלונות שלא נסגרים.
// הרצה: node test/qa-bot.js  (צריך google-chrome; מריץ שרת זמני על DB ריק)
const { spawn } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
const puppeteer = require('puppeteer');
const PORT = 3900 + Math.floor(Math.random() * 90); const B = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-')); const SHOTS = process.env.QA_SHOTS || path.join(TMP, 'shots'); fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const issues = []; const add = (where, kind, msg) => { const k = `${where}|${kind}|${msg}`.slice(0, 400); if (!issues.some(i => i.k === k)) issues.push({ k, where, kind, msg: String(msg).slice(0, 300) }); };

const BAD_TEXT = [/\bundefined\b/, /\bNaN\b/, /\[object Object\]/, /Invalid Date/, /\bnull\b/, /\{\s*"[a-zA-Z_]+"\s*:/];
// לא נחשב תקלה: שמות מוצרים/קוד שהמשתמש אמור לראות
const OK_LATIN = /^(EUR|USD|GBP|ZIP|Authenticator|PDF|CSV|XLSX?|ZIP|BKMV(DATA)?|INI|VAT|SOW|AI|API|SMTP|IMAP|Gmail|Google|Outlook|Office|WhatsApp|QR|ID|OK|URL|Railway|Claude|Anthropic|Visa|Mastercard|PCN874|PCN|ICU|Pom|Jazz|Hip|Hop|App|Password|SSL|HTTPS?|www|com|il|co|net|org|gov|e\.g|IBAN|SWIFT|BYNET|Bynet|Max|Isracard|Cal|Leumi|Poalim|Discount|Mizrahi|Tefahot|Fibi|Excel|Word|Rivhit|Hashavshevet|Priority|SAP|Tax|Shuma|kolmus|heshbon|name|gmail|example|myaccount|google|pay|https|http)$/i;

async function scan(page, where) {
  let t; for (let a = 0; a < 3 && !t; a++) { try { t = await page.evaluate(SCAN); } catch { await sleep(1200); } }
  if (!t) { add(where, 'המסך לא נטען', 'הדף התחלף/נתקע'); return; }
  scanText(t, where);
}
const SCAN = () => {
    const vis = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const parts = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) { const p = n.parentElement; if (!p || ['SCRIPT', 'STYLE', 'TEXTAREA', 'OPTION'].includes(p.tagName) || !vis(p)) continue; const s = n.textContent.trim(); if (s) parts.push(s); }
    const tas = [...document.querySelectorAll('textarea')].filter(vis).map(x => x.value.slice(0, 200));
    return { text: parts.join('\n'), tas };
  };
function scanText(t, where) {
  for (const line of t.text.split('\n')) for (const re of BAD_TEXT) if (re.test(line)) add(where, 'טקסט חשוד על המסך', line.slice(0, 160));
  for (const v of t.tas) if (/^\s*[\[{]/.test(v)) add(where, 'קוד גולמי בתיבת טקסט', v.slice(0, 120));
  // שמות קבצים, כתובות ומיילים (יש בהם נקודה) ונתוני הדמה של הבוט — לא תקלה
  const latin = (t.text.match(/[A-Za-z][A-Za-z.]{2,}/g) || []).map(w => w.replace(/\.$/, '')).filter(w => !w.includes('.') && !OK_LATIN.test(w) && !/^(SMS|tali|home|data|intake|apppasswords)$/i.test(w));
  if (latin.length) add(where, 'מילים באנגלית', [...new Set(latin)].slice(0, 12).join(', '));
}

(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { cwd: TMP, env: { ...process.env, DB_FILE: path.join(TMP, 'qa.db'), PORT: String(PORT), HUB_TOKEN: '', HUB_URL: '', ANTHROPIC_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let srvLog = ''; srv.stdout.on('data', d => srvLog += d); srv.stderr.on('data', d => srvLog += d);
  for (let i = 0; i < 40; i++) { try { const r = await fetch(B + '/api/session'); if (r.ok) break; } catch { } await sleep(250); }
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage(); await page.setViewport({ width: 1366, height: 900 });
  let where = 'כניסה';
  page.on('pageerror', e => add(where, 'שגיאת JS', e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|ERR_|Failed to load resource/.test(m.text())) add(where, 'שגיאה בקונסול', m.text()); });
  page.on('response', r => { const u = r.url(); if (u.startsWith(B) && r.status() >= 400 && !/\/api\/(session|login|whatsnew)/.test(u)) add(where, `בקשה נכשלה ${r.status()}`, u.replace(B, '')); });
  page.on('dialog', d => d.dismiss().catch(() => { }));

  // ---- 1. משתמש חדש: התקנה ואשף ----
  await page.goto(B); await page.waitForSelector('[name=name]', { timeout: 15000 }); await scan(page, 'מסך התקנה');
  await page.type('[name=name]', 'טלי'); await page.type('[name=username]', 'tali'); await page.type('[name=password]', 'Qa-pass-12345'); await page.type('[name=password2]', 'Qa-pass-12345'); await page.type('[name=email]', 'tali@example.com');
  await page.click('#lf button'); await sleep(2000); where = 'אשף'; await scan(page, where);
  await page.click('[data-t=company]'); await sleep(300);
  await page.type('.obrow [name=name]', 'חברת בדיקה בע"מ'); await page.type('.obrow [name=vat_id]', '515974020');
  await page.click('#obadd'); const rows = await page.$$('.obrow'); await (await rows[1].$('[name=name]')).type('עמותת בדיקה'); await (await rows[1].$('[name=entity_type]')).select('nonprofit');
  await page.click('#obgo'); await sleep(2500); where = 'לוח בקרה אחרי אשף'; await scan(page, where);

  // ---- 2. נתונים כמו בחיים (דרך ה-API של התוכנה, באותה הרשאה) ----
  await page.goto(B + '/#/'); await sleep(1500);
  const seed = await page.evaluate(async () => {
    const j = async (u, b, m = 'POST') => { const r = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { s: r.status, j: await r.json().catch(() => null) }; };
    const out = {}; const cs = await (await fetch('/api/companies')).json(); const co = cs.find(c => c.entity_type !== 'nonprofit').id, np = cs.find(c => c.entity_type === 'nonprofit').id;
    out.co = co; out.np = np;
    await j(`/api/companies/${co}`, { address: 'הרצל 1, תל אביב' }, 'PUT'); await j(`/api/companies/${np}`, { address: 'הנשיא 5, חיפה', vat_id: '580764132' }, 'PUT'); const t = new Date().toISOString().slice(0, 10); const m1 = t.slice(0, 8) + '01';
    out.cust = await j(`/api/c/${co}/contacts`, { kind: 'customer', name: 'ויקטורי', tax_id: '520000001', email: 'a@b.co.il', payment_terms: 'שוטף+30' });
    out.sup = await j(`/api/c/${co}/contacts`, { kind: 'supplier', name: 'חברת החשמל לישראל', tax_id: '520000472' });
    out.inv = await j(`/api/c/${co}/documents`, { kind: 'sale_invoice', date: t, contact_name: 'ויקטורי', lines: [{ description: 'ניטור קירור', quantity: 2, unit_price: 1500 }] });
    out.ir = await j(`/api/c/${co}/documents`, { kind: 'sale_invoice_receipt', date: t, contact_name: 'לקוח מזדמן', net: 500, payment_method: 'transfer' });
    out.pinv = await j(`/api/c/${co}/documents`, { kind: 'purchase_invoice', date: t, contact_name: 'חברת החשמל לישראל', total: 1180 });
    out.prop = await j(`/api/c/${co}/proposals`, { kind: 'quote', date: t, contact_name: 'ויקטורי', lines: [{ description: 'התקנה', quantity: 1, unit_price: 9000 }] });
    out.rec = await j(`/api/c/${co}/recurring-invoices`, { contact_name: 'ויקטורי', next_date: t, every_months: 1, lines: [{ description: 'שירות חודשי', quantity: 1, unit_price: 800 }] });
    out.arr = await j(`/api/c/${co}/arrangements`, { authority: 'מע"מ', office: 'פתח תקווה', total_debt: 59100, installments: 5, installment_amount: 11820, first_date: t, method: 'standing' });
    out.car = await j(`/api/c/${co}/assets`, { kind: 'vehicle', name: 'טויוטה', details: { plate: '12-345-67', license_type: 'private' }, items: [{ type: 'expiry', title: 'טסט', next_date: t, remind_days: 30 }] });
    out.prop2 = await j(`/api/c/${co}/assets`, { kind: 'property', name: 'המחסן', items: [{ type: 'payment', title: 'שכר דירה', amount: 6000, every_months: 1, next_date: t }] });
    out.npr = await j(`/api/c/${np}/documents`, { kind: 'sale_receipt', date: t, contact_name: 'הורה', total: 350, payment_method: 'transfer', project: 'סניף חיפה' });
    // משק בית, כרטיס פרטי, הוצאה של החברה בכרטיס הפרטי, חשבון לתשלום
    out.home = await j('/api/companies', { name: 'ישראל ומשפחה', entity_type: 'household', vat_id: '000000018' });
    const home = out.home.j && out.home.j.id; out.homeId = home;
    out.card = await j('/api/cards', { last4: '4321', company_id: home, label: 'ויזה פרטי' });
    const accs = await (await fetch(`/api/c/${home}/accounts`)).json();
    out.don = await j(`/api/c/${home}/documents`, { kind: 'purchase_invoice', date: t, contact_name: 'עמותה מוכרת', total: 1200, account_id: accs.find(a => a.code === '7500').id });
    out.bill = await j('/api/bills', { payee: 'חברת החשמל', kind: 'electricity', company_id: home, amount: 412.5, due_date: t, ref: '346578' });
    return out;
  });
  for (const [k, v] of Object.entries(seed)) if (v && v.s && v.s >= 400) add('הזנת נתונים', `הזנה נכשלה (${k})`, JSON.stringify(v.j));

  // ---- 3. כל מסך, כל לשונית, כל כפתור — בשתי החברות ----
  const routes = await page.evaluate(() => Object.keys(ROUTES));
  const DANGER = /מחק|בטל|יציאה|delete|הסר|נתק|ניתוק|שלח במייל|שלח עכשיו|שלח בקשה|שידור|לשדר|הפק|ייבא|ייבוא|סגור תקופה|נעל|חודש ✓|שולם|איפוס|reset|הורד|⬇|הדפס|print|קובץ|שמור|העלה|חבר|התחבר/i;
  for (const cid of [seed.co, seed.np, seed.homeId].filter(Boolean)) {
    await page.evaluate((c) => { localStorage.setItem('cid', c); }, cid); await page.goto(B + '/#/'); await page.reload(); await sleep(1500);
    const coName = cid === seed.np ? 'עמותה' : cid === seed.homeId ? 'משק בית' : 'חברה';
    for (const r of routes) {
      where = `${coName} · ${r || 'לוח בקרה'}`;
      await page.goto(`${B}/#/${r}`); await sleep(1300); await scan(page, where);
      await page.screenshot({ path: path.join(SHOTS, `${coName}-${r || 'home'}.png`) }).catch(() => { });
      // לשוניות פנימיות
      const tabs = await page.$$eval('#page .tabs a[href^="#/"]', as => as.map(a => a.getAttribute('href')));
      for (const h of tabs) { where = `${coName} · ${h.slice(2)}`; await page.goto(B + '/' + h); await sleep(1100); await scan(page, where); }
      // כל כפתור "בטוח" שפותח משהו
      await page.goto(`${B}/#/${r}`); await sleep(1100);
      const btns = await page.$$eval('#page button', bs => bs.map((b, i) => ({ i, t: (b.textContent || '').trim().slice(0, 40), dis: b.disabled })).filter(b => !b.dis && b.t));
      for (const b of btns.slice(0, 25)) {
        if (DANGER.test(b.t)) continue;
        where = `${coName} · ${r || 'לוח בקרה'} · כפתור "${b.t}"`;
        let el; try { el = (await page.$$('#page button'))[b.i]; } catch { await page.goto(`${B}/#/${r}`).catch(() => { }); await sleep(1200); continue; }
        if (!el) continue;
        try { await el.click(); } catch { continue; }
        await sleep(900);
        try { await scan(page, where); } catch (ex) { add(where, 'הכפתור עזב את המסך', String(ex.message).slice(0, 80)); await page.goto(`${B}/#/${r}`).catch(() => { }); await sleep(1200); continue; }
        const open = await page.$('.modal-bg');
        if (open) { await page.click('.modal [data-close]').catch(() => { }); await sleep(300); if (await page.$('.modal-bg')) { add(where, 'חלון לא נסגר', 'כפתור × לא סגר את החלון'); await page.evaluate(() => document.querySelectorAll('.modal-bg').forEach(x => x.remove())); } }
        if (!page.url().includes(`#/${r}`) && r) { await page.goto(`${B}/#/${r}`); await sleep(900); }
      }
    }
  }
  // ---- 4. מסכים ציבוריים ----
  where = 'קישור ללקוח';
  const share = await page.evaluate(async (c) => { const r = await fetch(`/api/c/${c}/documents/1/share`, { method: 'POST' }); return r.ok ? (await r.json()).link : null; }, seed.co);
  if (share) { await page.goto(share.replace(/^https?:\/\/[^/]+/, B)); await sleep(800); await scan(page, where); } else add(where, 'קישור', 'לא נוצר קישור ללקוח');

  await browser.close(); srv.kill();
  if (/Error|TypeError|ReferenceError/.test(srvLog)) add('שרת', 'שגיאה ביומן השרת', srvLog.match(/.*(Error|TypeError|ReferenceError).*/)[0]);
  const out = issues.map(i => `• [${i.where}] ${i.kind}: ${i.msg}`).join('\n');
  fs.writeFileSync(path.join(TMP, 'report.txt'), out);
  console.log(`נמצאו ${issues.length} ממצאים · צילומים: ${SHOTS}\n${out}`);
  process.exit(issues.length ? 1 : 0);
})().catch(e => { console.error('הבוט נפל:', e); process.exit(2); });
