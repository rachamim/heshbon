// דוח יומי לבעלים (חברה שהופעל לה מודול המתכות) + תזכורת בוקר לחבר את הבנק.
// הבעלים לא מאשר כלום בתוכנה: מי שעובד ומאשר הוא מנהל המפעל. הבעלים מקבל כל בוקר ב-7:00 מייל אחד:
// ממה לחשוש, תזרים (יתרת בנק + מה שבתוכנת החשבונות + הזמנות מהמודול לפי תנאי התשלום של כל לקוח), צ'קים,
// בקשות להצעת מחיר ומתי נענו, הצעות שאושרו, ומה נעשה ב-24 השעות האחרונות ומי עשה.
// הנמען נקבע במודול (תזרים ודוח יומי ← מייל). בלי מודול פעיל או בלי נמען — לא נשלח כלום.
const METAL = require('./metalsync');
const CF = require('./cashflow');

const DAY = 864e5;
const sh = (ag) => Math.round(ag / 100); // אגורות ← שקלים
const nis = (n) => `${Math.round(n).toLocaleString('he-IL')} ₪`;
const heDate = (s) => { if (!s) return ''; const [y, m, d] = String(s).slice(0, 10).split('-'); return `${+d}/${+m}`; };
const hhmm = (ms) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const dayTime = (ms) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const hrs = (h) => h == null ? '—' : h < 1 ? 'פחות משעה' : h < 48 ? `${Math.round(h)} שעות` : `${Math.round(h / 24 * 10) / 10} ימים`;
const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
const SRC = { email: 'מייל', whatsapp: 'ווטסאפ' };

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS metal_report (company_id INTEGER PRIMARY KEY, day TEXT, bank_day TEXT, last_error TEXT)`);
  db.exec('CREATE TABLE IF NOT EXISTS bank_pulls (bank_account_id INTEGER PRIMARY KEY, at TEXT)');
}

// מתי עודכן כל חשבון בנק / כרטיס אשראי: משיכה אחרונה מהבנק או קובץ שנקלט, ואם אין — תאריך התנועה האחרונה
function freshness(db, cid, today) {
  return db.prepare('SELECT id, name, kind FROM bank_accounts WHERE company_id = ?').all(cid).map(a => {
    const pull = (db.prepare('SELECT at FROM bank_pulls WHERE bank_account_id = ?').get(a.id) || {}).at || null;
    const last = (db.prepare('SELECT MAX(date) d FROM bank_txns WHERE bank_account_id = ?').get(a.id) || {}).d || null;
    const at = pull ? pull.slice(0, 10) : last;
    const age = at ? Math.round((Date.parse(today) - Date.parse(at)) / DAY) : null;
    return { id: a.id, name: a.name, kind: a.kind, at, pullAt: pull, age };
  });
}

// בונה את הדוח: מה שיש כאן (בנק, צ'קים, חשבוניות, מיסים, שכר) + מה שהגיע מהמודול (r)
function compose(db, cid, r, { today, base, metalUrl }) {
  const fc = CF.forecast(db, cid, { weeks: (r.cash && r.cash.weeks && r.cash.weeks.length) || 8, today, minBalance: 0 });
  const W = [];
  const warn = (level, text) => W.push({ level, text });
  // שבועות: הבנק וההתחייבויות מכאן + ההזמנות מהמודול
  let bal = sh(fc.opening);
  const weeks = fc.rows.map((w, i) => {
    const m = (r.cash && r.cash.weeks && r.cash.weeks[i]) || { in: 0, out: 0 };
    const inn = sh(w.inflow) + m.in, out = sh(w.outflow) + m.out; bal += inn + out;
    return { from: w.from, in: inn, out, balance: bal };
  });
  const low = weeks.reduce((a, w) => (!a || w.balance < a.balance ? w : a), null);
  if (low && low.balance < 0) warn('high', `לפי התזרים היתרה בבנק תרד למינוס ${nis(-low.balance)} בשבוע של ${heDate(low.from)}. צריך להקדים גבייה, לדחות תשלום או לסדר מסגרת.`);
  for (const a of fc.alerts.slice(0, 3)) warn('high', `${heDate(a.date)}: ${a.label} (${nis(-sh(a.amount))}) — היתרה אחרי התשלום: ${nis(sh(a.balanceAfter))}.`);
  // בנק ואשראי
  const fr = freshness(db, cid, today);
  const stale = fr.filter(a => a.age == null || a.age >= 2);
  if (!fr.length) warn('mid', 'לא מחובר חשבון בנק בתוכנת החשבונות, לכן התזרים לא יודע כמה כסף יש היום.');
  else if (stale.length) warn('mid', `לא עודכנו מהבנק: ${stale.map(a => `${a.name}${a.at ? ' (מאז ' + heDate(a.at) + ')' : ' (אף פעם)'}`).join(', ')}. התזרים מבוסס על נתונים ישנים.`);
  // צ'קים
  const cheques = CF.listCheques(db, cid, { status: 'pending' });
  const soon = cheques.filter(c => c.due_date <= addDays(today, 14));
  const chIn = soon.filter(c => c.direction === 'in'), chOut = soon.filter(c => c.direction === 'out');
  const bounced = db.prepare(`SELECT * FROM cheques WHERE company_id = ? AND status = 'bounced' AND due_date >= ?`).all(cid, addDays(today, -30));
  if (bounced.length) warn('high', `${bounced.length} צ'קים חזרו ב-30 הימים האחרונים: ${bounced.map(c => `${c.contact_name || '—'} ${nis(sh(c.amount))}`).join(', ')}.`);
  // לקוחות באיחור לפי החשבוניות כאן
  const overdue = db.prepare(`SELECT contact_name, SUM(total - paid_amount) s FROM documents WHERE company_id = ? AND status = 'open' AND kind = 'sale_invoice' AND COALESCE(due_date, date(date, '+30 days')) < ? GROUP BY contact_name HAVING s > 0 ORDER BY s DESC`).all(cid, today);
  for (const o of overdue.slice(0, 5)) warn(sh(o.s) > 20000 ? 'high' : 'mid', `${o.contact_name || 'לקוח'} חייב ${nis(sh(o.s))} לפי חשבוניות שעבר מועד התשלום שלהן.`);
  // מיסים בשבוע הקרוב
  const tax = fc.rows.flatMap(w => w.events).filter(e => e.type === 'tax' && e.date <= addDays(today, 7));
  for (const t of tax) warn('mid', `${t.label}: ${nis(-sh(t.amount))} עד ${heDate(t.date)}.`);
  for (const w of r.warnings || []) W.push(w);
  W.sort((a, b) => (a.level === 'high' ? 0 : 1) - (b.level === 'high' ? 0 : 1));

  const L = []; const p = (...x) => L.push(...x);
  p(`דוח יומי · ${r.company || ''} · ${new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric' }).format(new Date())}`, '');
  p('ממה לחשוש');
  if (W.length) W.slice(0, 12).forEach(w => p(`${w.level === 'high' ? '🔴' : '🟠'} ${w.text}`)); else p('✅ אין כרגע סימני אזהרה בתזרים.');
  p('', 'התזרים שלך');
  if (fr.filter(a => a.kind !== 'credit_card').length) p(`יתרה בבנק היום: ${nis(sh(fc.opening))}${fc.banks.length > 1 ? ' (' + fc.banks.map(b => `${b.name} ${nis(sh(b.balance))}`).join(', ') + ')' : ''}`);
  for (const a of fr) p(`${a.kind === 'credit_card' ? '💳' : '🏦'} ${a.name}: עודכן ${a.at ? (a.age === 0 ? 'היום' : a.age === 1 ? 'אתמול' : 'לפני ' + a.age + ' ימים') : 'אף פעם'}`);
  p('שבוע מ- | נכנס | יוצא | יתרה צפויה');
  weeks.forEach(w => p(`${heDate(w.from)} | ${nis(w.in)} | ${nis(Math.abs(w.out))} | ${nis(w.balance)}`));
  if (low) p(`הנקודה הנמוכה: ${nis(low.balance)} בשבוע של ${heDate(low.from)}.`);
  if (r.cash && r.cash.totals) p(`מתוך זה מהזמנות שאושרו (לפי תנאי התשלום שקובי הזין ללקוח): ${nis(r.cash.totals.in)} צפוי להיכנס, ${nis(r.cash.totals.overdue)} כבר באיחור.`);
  p('', `צ'קים ב-14 הימים הקרובים`);
  p(`נכנסים (כולל במשמרת): ${chIn.length} · ${nis(chIn.reduce((s, c) => s + sh(c.amount), 0))}`);
  chIn.slice(0, 8).forEach(c => p(`  ${heDate(c.due_date)} ${c.contact_name || '—'} ${nis(sh(c.amount))}`));
  p(`יוצאים: ${chOut.length} · ${nis(chOut.reduce((s, c) => s + sh(c.amount), 0))}`);
  chOut.slice(0, 8).forEach(c => p(`  ${heDate(c.due_date)} ${c.contact_name || '—'} ${nis(sh(c.amount))}`));

  p('', 'בקשות להצעת מחיר והצעות (24 שעות)');
  const lr = (r.leads && r.leads.received) || [];
  p(`בקשות שהגיעו: ${lr.length}`);
  lr.forEach(x => p(`  ${hhmm(x.at)} ${SRC[x.source] || ''} · ${x.customer || 'ללא שם'}${x.quote ? ' → הצעה ' + x.quote : ' → עוד אין הצעה'}`));
  p(`הצעות שנשלחו ללקוחות: ${(r.sent || []).length}`);
  (r.sent || []).forEach(x => p(`  ${hhmm(x.sentAt)} ${x.num} · ${x.customer} · ${nis(x.net)} לפני מע"מ${x.reqAt ? ` · הבקשה הגיעה ${dayTime(x.reqAt)}, זמן תגובה ${hrs(x.hours)}` : ''}`));
  p(`זמן תגובה ממוצע ב-30 יום: ${hrs(r.avgResponseH)}${r.responses30 ? ` (${r.responses30} הצעות)` : ''}`);
  const wait = (r.leads && r.leads.waiting) || [];
  if (wait.length) { p(`מחכות להצעה: ${wait.length}`); wait.slice(0, 8).forEach(w => p(`  ${w.customer || 'ללא שם'} · הגיעה ${dayTime(w.at)} · מחכה ${hrs(w.hours)}`)); }
  p(`אושרו על ידי לקוחות: ${(r.won || []).length}${(r.won || []).length ? ' · ' + r.won.map(x => `${x.num} ${x.customer} ${nis(x.net)}`).join(' · ') : ''}`);
  if ((r.lost || []).length) p(`נדחו: ${r.lost.map(x => `${x.num} ${x.customer}${x.reason ? ' (' + x.reason + ')' : ''}`).join(' · ')}`);
  if (r.pipeline) p(`הצעות פתוחות שמחכות לתשובה: ${r.pipeline.n} · ${nis(r.pipeline.net)} לפני מע"מ`);
  if ((r.missingTerms || []).length) p(`לקוחות בלי חוזה או תנאי תשלום: ${r.missingTerms.join(', ')}`);

  p('', 'מה נעשה ב-24 השעות האחרונות');
  const act = r.activity || [];
  if (act.length) act.slice(-40).forEach(a => p(`  ${hhmm(a.at)}${a.who ? ' ' + a.who : ''} · ${a.text}`)); else p('  לא נרשמו פעולות בתוכנת המתכות.');
  p('', `לפרטים: ${metalUrl || ''}/#cash · תזרים מלא: ${base || ''}`, '', 'נשלח אוטומטית כל בוקר. מי שעובד בתוכנה ומאשר בה הוא מנהל המפעל; הדוח הזה רק מדווח.');
  const high = W.filter(w => w.level === 'high').length;
  return { subject: `דוח יומי ${r.company || ''}: ${high ? high + ' דברים דחופים' : 'בלי דחוף'} · יתרה צפויה ${low ? nis(low.balance) : '—'}`, text: L.join('\n'), warnings: W, weeks, fr };
}

function bankReminder(fr, base, company) {
  const lines = fr.map(a => `${a.kind === 'credit_card' ? '💳' : '🏦'} ${a.name}: עודכן לאחרונה ${a.at ? heDate(a.at) : 'אף פעם'}`);
  return { subject: `בוקר טוב: למשוך את הבנק והאשראי של ${company || 'החברה'}`,
    text: ['בוקר טוב.', '', 'כל בוקר מתחברים לבנק ולכרטיסי האשראי ומושכים תנועות, כדי שהתזרים והדוח היומי יהיו נכונים. מקלידים גם צ\'קים שהתקבלו או נמסרו (כולל צ\'קים במשמרת).', '', ...lines, '', `נכנסים לתוכנת החשבונות (${base || ''}), למסך הבנק, ולוחצים "משיכה מהבנק" לכל חשבון וכרטיס.`, '', 'נשלח אוטומטית. התזכורת נעצרת באותו יום אחרי שכל החשבונות נמשכו.'].join('\n') };
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
let running = false;
async function daily(db, smtpSend, { base, force = false, onlyCompany = null } = {}) {
  if (running || !smtpSend) return 0; running = true; let sent = 0;
  try {
    ensure(db);
    const day = METAL.todayIL();
    if (!force && METAL.hourIL() < 7) return 0;
    for (const c of METAL.targets(db)) {
      if (onlyCompany && c.id !== onlyCompany) continue;
      const st = db.prepare('SELECT * FROM metal_report WHERE company_id = ?').get(c.id) || {};
      if (!force && st.day === day && st.bank_day === day) continue;
      try {
        const invoiced = db.prepare(`SELECT ext_ref FROM proposals WHERE company_id = ? AND ext_ref LIKE 'metal:%' AND document_id IS NOT NULL`).all(c.id).map(x => x.ext_ref.slice(6));
        const r = await METAL.signedPost(db, c.id, '/api/heshbon/report', { invoiced });
        const rep = compose(db, c.id, r, { today: day, base, metalUrl: r.url });
        const to = String(r.to || '').split(/[,;\s]+/).filter(x => EMAIL.test(x));
        if (to.length && (force || st.day !== day)) {
          const s = await smtpSend(to.join(', '), rep.subject, rep.text);
          if (s && s.sent) { sent++; db.prepare(`INSERT INTO metal_report(company_id, day, last_error) VALUES (?,?,NULL) ON CONFLICT(company_id) DO UPDATE SET day = excluded.day, last_error = NULL`).run(c.id, day); }
        }
        // תזכורת למנהל המפעל: אם יש חשבון שלא נמשך היום
        const kobi = String(r.kobi || '').split(/[,;\s]+/).filter(x => EMAIL.test(x));
        const notToday = rep.fr.filter(a => !a.pullAt || a.pullAt.slice(0, 10) !== day);
        if (kobi.length && rep.fr.length && notToday.length && st.bank_day !== day) {
          const m = bankReminder(rep.fr, base, r.company);
          const s = await smtpSend(kobi.join(', '), m.subject, m.text);
          if (s && s.sent) db.prepare(`INSERT INTO metal_report(company_id, bank_day) VALUES (?,?) ON CONFLICT(company_id) DO UPDATE SET bank_day = excluded.bank_day`).run(c.id, day);
        } else if (!notToday.length || !kobi.length) db.prepare(`INSERT INTO metal_report(company_id, bank_day) VALUES (?,?) ON CONFLICT(company_id) DO UPDATE SET bank_day = excluded.bank_day`).run(c.id, day);
      } catch (e) {
        db.prepare(`INSERT INTO metal_report(company_id, last_error) VALUES (?,?) ON CONFLICT(company_id) DO UPDATE SET last_error = excluded.last_error`).run(c.id, String(e.message || e).slice(0, 300));
      }
    }
  } finally { running = false; }
  return sent;
}

module.exports = { ensure, daily, compose, freshness, bankReminder };
