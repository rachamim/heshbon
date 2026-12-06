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
  // מסגרת אשראי בעו"ש (אגורות): לחשבון במינוס, ה"סכנה" היא חריגה מהמסגרת ולא מינוס עצמו
  const cols = db.prepare('PRAGMA table_info(bank_accounts)').all().map(c => c.name);
  if (cols.length && !cols.includes('credit_limit')) db.exec('ALTER TABLE bank_accounts ADD COLUMN credit_limit INTEGER DEFAULT 0');
}
const creditLimit = (db, cid) => { try { return sh(db.prepare(`SELECT COALESCE(SUM(credit_limit), 0) s FROM bank_accounts WHERE company_id = ? AND kind = 'bank'`).get(cid).s); } catch { return 0; } };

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

// בונה את הדוח: מה שיש כאן (בנק, צ'קים, חשבוניות, מיסים, שכר) + מה שהגיע מהמודול (r).
// מחזיר מייל HTML קריא (גם בטלפון ובג'ימייל: טבלאות וסגנונות בתוך השורה) וגרסת טקסט קצרה.
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (n) => `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toLocaleString('he-IL')} ₪`;
const C = { ink: '#1b1f23', mute: '#6b7280', line: '#e5e7eb', bg: '#f4f5f7', red: '#c62828', redBg: '#fdecea', amber: '#b45309', amberBg: '#fff4e0', green: '#1b7f4b', greenBg: '#e8f5ee', acc: '#f05a28' };

function compose(db, cid, r, { today, base, metalUrl }) {
  const nW = (r.cash && r.cash.weeks && r.cash.weeks.length) || 8;
  const limit = creditLimit(db, cid);
  const fc = CF.forecast(db, cid, { weeks: nW, today, minBalance: -limit * 100 });
  const fr = freshness(db, cid, today);
  const banks = fr.filter(a => a.kind !== 'credit_card');
  const bankKnown = banks.some(a => a.at);
  const W = []; const warn = (level, text) => W.push({ level, text });

  // שבועות: הבנק וההתחייבויות מכאן + ההזמנות מהמודול
  let bal = bankKnown ? sh(fc.opening) : 0;
  const weeks = fc.rows.map((w, i) => {
    const m = (r.cash && r.cash.weeks && r.cash.weeks[i]) || { in: 0, out: 0 };
    const inn = sh(w.inflow) + m.in, out = sh(w.outflow) + m.out; bal += inn + out;
    const big = [...w.events.map(e => ({ label: e.label.replace(/\s*\(.*?\)\s*/g, ' ').trim(), amount: sh(e.amount) })), { label: 'חומר וקניות להזמנות', amount: m.out }].filter(e => e.amount < 0).sort((a, b) => a.amount - b.amount)[0];
    return { from: w.from, in: inn, out, balance: bal, big };
  });
  const low = weeks.reduce((a, w) => (!a || w.balance < a.balance ? w : a), null);

  // ממה לחשוש — קצר, בלי כפילויות
  if (!banks.length) warn('high', 'הבנק לא מחובר בתוכנת החשבונות, אז אין יתרה אמיתית. החיבור לוקח דקה (הוראות בתחתית).');
  else if (!bankKnown) warn('high', `הבנק (${banks.map(a => a.name).join(', ')}) עוד לא נמשך אף פעם, אז היתרה לא ידועה. התזרים למטה מראה רק מה נכנס ויוצא.`);
  else {
    const stale = fr.filter(a => a.age == null || a.age >= 2);
    if (stale.length) warn('mid', `לא עודכנו מהבנק: ${stale.map(a => `${a.name} (${a.at ? 'מאז ' + heDate(a.at) : 'אף פעם'})`).join(', ')}.`);
    const causes = () => { const c = weeks.filter(w => w.from <= low.from && w.big).map(w => w.big).sort((a, b) => a.amount - b.amount).slice(0, 2).map(x => `${x.label} ${money(-x.amount)}`); return c.length ? '. בעיקר בגלל: ' + c.join(', ') : ''; };
    if (limit > 0) {
      const first = fc.alerts[0];
      if (first) warn('high', `ב-${heDate(first.date)} החשבון יעבור את מסגרת האשראי (${money(limit)}): אחרי ${first.label.replace(/\s*\(.*?\)\s*/g, ' ').trim()} היתרה תהיה ${money(sh(first.balanceAfter))}. צריך להקדים גבייה או לדחות תשלום, אחרת תשלומים עלולים לחזור.`);
      else if (low && low.balance < -limit) warn('high', `בשבוע של ${heDate(low.from)} היתרה צפויה לעבור את מסגרת האשראי: ${money(low.balance)} מול מסגרת ${money(limit)}${causes()}.`);
      else if (low && low.balance < -limit * 0.9) warn('mid', `נשאר מעט מקום במסגרת: בשבוע של ${heDate(low.from)} יישארו ${money(limit + low.balance)} פנויים.`);
      if (sh(fc.opening) < -limit * 0.9) warn('mid', `כבר היום החשבון כמעט בסוף המסגרת: פנוי למשיכה ${money(limit + sh(fc.opening))}.`);
    } else if (low && low.balance < 0) warn('high', `היתרה צפויה לרדת למינוס ${money(-low.balance)} בשבוע של ${heDate(low.from)}${causes()}.`);
  }
  const cheques = CF.listCheques(db, cid, { status: 'pending' });
  const soon = cheques.filter(c => c.due_date <= addDays(today, 14));
  const chIn = soon.filter(c => c.direction === 'in'), chOut = soon.filter(c => c.direction === 'out');
  const bounced = db.prepare(`SELECT * FROM cheques WHERE company_id = ? AND status = 'bounced' AND due_date >= ?`).all(cid, addDays(today, -30));
  if (bounced.length) warn('high', `צ'קים שחזרו: ${bounced.map(c => `${c.contact_name || '—'} ${money(sh(c.amount))}`).join(', ')}.`);
  const overdue = db.prepare(`SELECT contact_name, SUM(total - paid_amount) s FROM documents WHERE company_id = ? AND status = 'open' AND kind = 'sale_invoice' AND COALESCE(due_date, date(date, '+30 days')) < ? GROUP BY contact_name HAVING s > 0 ORDER BY s DESC`).all(cid, today);
  for (const o of overdue.slice(0, 3)) warn(sh(o.s) > 20000 ? 'high' : 'mid', `${o.contact_name || 'לקוח'} חייב ${money(sh(o.s))} באיחור.`);
  const tax = fc.rows.flatMap(w => w.events).filter(e => (e.type === 'tax' || e.type === 'arrangement') && e.date <= addDays(today, 7));
  for (const t of tax) warn('mid', `${t.label.replace(/\s*\(.*?\)\s*/g, ' ').trim()}: ${money(-sh(t.amount))} עד ${heDate(t.date)}.`);
  for (const w of r.warnings || []) W.push(w);
  W.sort((a, b) => (a.level === 'high' ? 0 : 1) - (b.level === 'high' ? 0 : 1));
  const high = W.filter(w => w.level === 'high').length;

  const lr = (r.leads && r.leads.received) || [], sent = r.sent || [], won = r.won || [], lost = r.lost || [], wait = (r.leads && r.leads.waiting) || [], act = r.activity || [];
  const dateHe = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric' }).format(new Date(today + 'T12:00:00Z'));

  // ---------- HTML ----------
  const F = `font-family:Arial,'Segoe UI',Helvetica,sans-serif;`;
  const h2 = (t) => `<tr><td style="padding:22px 20px 8px;${F}font-size:16px;font-weight:700;color:${C.ink}">${t}</td></tr>`;
  const card = (inner) => `<tr><td style="padding:0 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff;border:1px solid ${C.line};border-radius:10px">${inner}</table></td></tr>`;
  const tile = (label, value, color, note) => `<td width="33%" valign="top" style="padding:12px 8px;text-align:center;${F}"><div style="font-size:12px;color:${C.mute}">${label}</div><div style="font-size:20px;font-weight:700;color:${color};margin-top:4px;white-space:nowrap">${value}</div>${note ? `<div style="font-size:11px;color:${C.mute};margin-top:2px">${note}</div>` : ''}</td>`;
  const row = (cells, head) => `<tr>${cells.map((c, i) => `<td style="padding:7px 10px;${F}font-size:13px;${head ? `color:${C.mute};font-weight:700;border-bottom:1px solid ${C.line}` : `border-bottom:1px solid ${C.bg}`};text-align:${i ? 'left' : 'right'};white-space:nowrap">${c}</td>`).join('')}</tr>`;
  const li = (t, sub) => `<tr><td style="padding:8px 14px;${F}font-size:14px;color:${C.ink};border-bottom:1px solid ${C.bg}">${t}${sub ? `<div style="font-size:12px;color:${C.mute};margin-top:2px">${sub}</div>` : ''}</td></tr>`;
  const btn = (href, t) => `<a href="${esc(href)}" style="display:inline-block;background:${C.acc};color:#fff;text-decoration:none;${F}font-size:14px;font-weight:700;padding:10px 16px;border-radius:8px;margin:4px">${t}</a>`;
  const neg = (n) => `<span style="color:${(limit ? n < -limit : n < 0) ? C.red : (n < 0 ? C.amber : C.ink)};${limit && n < -limit ? 'font-weight:700' : ''}">${money(n)}</span>`;

  let H = `<!DOCTYPE html><html dir="rtl" lang="he"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:${C.bg}" dir="rtl"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg}" dir="rtl"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px" dir="rtl">
<tr><td style="padding:4px 20px 14px;${F}"><div style="font-size:13px;color:${C.mute}">דוח בוקר · ${esc(dateHe)}</div><div style="font-size:22px;font-weight:700;color:${C.ink}">${esc(r.company || '')}</div></td></tr>`;
  // מספרים ראשיים
  H += card(`<tr>${tile('בבנק היום', bankKnown ? money(sh(fc.opening)) : 'לא ידוע', bankKnown ? (fc.opening < 0 ? C.red : C.ink) : C.mute, bankKnown ? (limit ? `פנוי במסגרת ${money(limit + sh(fc.opening))}` : '') : 'הבנק לא נמשך')}
${tile(bankKnown ? `הכי נמוך ב-${nW} שבועות` : `נטו ב-${nW} שבועות`, bankKnown ? money(low ? low.balance : 0) : money(bal), (bankKnown ? (low && low.balance) : bal) < -limit ? C.red : ((bankKnown ? (low && low.balance) : bal) < 0 ? C.amber : C.green), bankKnown && low ? 'בשבוע של ' + heDate(low.from) + (limit ? ` · מסגרת ${money(limit)}` : '') : 'נכנס פחות יוצא')}
${tile('צפוי מהזמנות', money((r.cash && r.cash.totals && r.cash.totals.in) || 0), C.ink, (r.cash && r.cash.totals && r.cash.totals.overdue) ? `${money(r.cash.totals.overdue)} באיחור` : 'כולל מע"מ')}</tr>`);
  // ממה לחשוש
  H += h2('ממה לחשוש');
  H += card(W.length ? W.slice(0, 6).map(w => `<tr><td style="padding:10px 14px;${F}font-size:14px;line-height:1.5;color:${C.ink};background:${w.level === 'high' ? C.redBg : C.amberBg};border-bottom:2px solid #fff"><b style="color:${w.level === 'high' ? C.red : C.amber}">${w.level === 'high' ? 'דחוף' : 'לשים לב'} · </b>${esc(w.text)}</td></tr>`).join('')
    : `<tr><td style="padding:12px 14px;${F}font-size:14px;color:${C.green};background:${C.greenBg}">אין כרגע סימני אזהרה.</td></tr>`);
  // מכירות
  H += h2('מכירות ב-24 שעות');
  H += card(`<tr>${tile('בקשות שהגיעו', String(lr.length), C.ink)}${tile('הצעות שנשלחו', String(sent.length), C.ink, r.avgResponseH != null ? 'תגובה ממוצעת ' + hrs(r.avgResponseH) : '')}${tile('אושרו', String(won.length), won.length ? C.green : C.ink, won.length ? money(won.reduce((s, x) => s + x.net, 0)) : '')}</tr>`);
  const salesLines = [
    ...sent.map(x => li(`נשלחה הצעה ${esc(x.num)} ל${esc(x.customer)} · ${money(x.net)}`, x.reqAt ? `הבקשה הגיעה ${dayTime(x.reqAt)}, ענינו תוך ${hrs(x.hours)}` : '')),
    ...won.map(x => li(`<span style="color:${C.green}">אושרה</span> ${esc(x.num)} · ${esc(x.customer)} · ${money(x.net)}`)),
    ...lost.map(x => li(`נדחתה ${esc(x.num)} · ${esc(x.customer)}${x.reason ? ' (' + esc(x.reason) + ')' : ''}`)),
    ...wait.slice(0, 5).map(w => li(`<span style="color:${w.hours > ((r.leads && r.leads.respTarget) || 24) ? C.red : C.amber}">מחכה להצעה</span> · ${esc(w.customer || 'ללא שם')}`, `הגיעה ${dayTime(w.at)}, מחכה ${hrs(w.hours)}`)),
  ];
  if (salesLines.length) H += `<tr><td style="height:8px"></td></tr>` + card(salesLines.join(''));
  if (r.pipeline && r.pipeline.n) H += `<tr><td style="padding:6px 20px;${F}font-size:12px;color:${C.mute}">${r.pipeline.n} הצעות פתוחות מחכות לתשובה (${money(r.pipeline.net)} לפני מע"מ)</td></tr>`;
  // תזרים
  H += h2(`תזרים ל-${nW} שבועות`);
  H += card(row(['שבוע', 'נכנס', 'יוצא', bankKnown ? 'יתרה' : 'מצטבר'], true) + weeks.map(w => row([heDate(w.from), w.in ? money(w.in) : '—', w.out ? money(-w.out) : '—', neg(w.balance)])).join(''));
  // צ'קים
  if (chIn.length || chOut.length) {
    H += h2(`צ'קים ב-14 יום`);
    H += card([...chIn.map(c => li(`נכנס · ${esc(c.contact_name || '—')} · ${money(sh(c.amount))}`, 'פירעון ' + heDate(c.due_date))), ...chOut.map(c => li(`יוצא · ${esc(c.contact_name || '—')} · ${money(sh(c.amount))}`, 'פירעון ' + heDate(c.due_date)))].join(''));
  }
  // מה נעשה
  H += h2('מה נעשה בתוכנה');
  H += card(act.length ? act.slice(-12).map(a => li(esc(a.text), `${hhmm(a.at)}${a.who ? ' · ' + esc(a.who) : ''}`)).join('') + (act.length > 12 ? li(`ועוד ${act.length - 12} פעולות`) : '')
    : li(`<span style="color:${C.mute}">לא נרשמו פעולות ב-24 השעות האחרונות.</span>`));
  // בנק — רק כשצריך
  if (!bankKnown || fr.some(a => a.age == null || a.age >= 2)) {
    H += h2('איך מחברים את הבנק');
    H += card(li(`בתוכנת החשבונות ← "בנק ואשראי" ← ליד החשבון לוחצים <b>"🔄 משוך מהבנק"</b> ← בוחרים את הבנק ומקלידים קוד משתמש וסיסמה.`, 'הפרטים לא נשמרים: משמשים רק למשיכה עצמה. כך גם לכרטיסי אשראי.'));
  }
  H += `<tr><td align="center" style="padding:20px 10px 6px">${btn((metalUrl || '') + '/#cash', 'פתח תזרים והזמנות')}${btn(base || '#', 'פתח את תוכנת החשבונות')}</td></tr>
<tr><td style="padding:8px 20px 20px;${F}font-size:11px;color:${C.mute};text-align:center">נשלח אוטומטית כל בוקר ב-7:00. מי שעובד בתוכנה ומאשר בה הוא מנהל המפעל; הדוח רק מדווח.</td></tr>
</table></td></tr></table></body></html>`;

  // ---------- טקסט (גיבוי לתוכנות מייל בלי HTML) ----------
  const T = [`${r.company || ''} · דוח בוקר · ${dateHe}`, '', `בבנק היום: ${bankKnown ? money(sh(fc.opening)) : 'לא ידוע (הבנק לא נמשך)'}`,
    bankKnown && low ? `הכי נמוך ב-${nW} שבועות: ${money(low.balance)} (שבוע של ${heDate(low.from)})` : `נטו ב-${nW} שבועות: ${money(bal)}`, '',
    'ממה לחשוש:', ...(W.length ? W.slice(0, 6).map(w => `${w.level === 'high' ? '• דחוף: ' : '• '}${w.text}`) : ['• אין']), '',
    `מכירות ב-24 שעות: ${lr.length} בקשות, ${sent.length} הצעות נשלחו, ${won.length} אושרו.`, '', `לפרטים: ${(metalUrl || '')}/#cash`].join('\n');
  const subject = `${r.company || 'דוח'} · דוח בוקר ${heDate(today)}${high ? ` · ${high} דחופים` : ' · הכל תקין'}`;
  return { subject, text: T, html: H, warnings: W, weeks, fr };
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
          const s = await smtpSend(to.join(', '), rep.subject, rep.text, undefined, rep.html);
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
