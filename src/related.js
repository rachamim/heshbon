// בעלי מניות וחברות קשורות: מי חייב למי, העברות בין החברות, סעיף 3(ט), סעיף 3(ט1) והסכמי הלוואה.
// היתרה בכל חברה נשמרת בחשבון "חו"ז <שם>" (צד קשור). יתרת חובה = הצד הקשור חייב לחברה. יתרת זכות = החברה חייבת לו.
const L = require('./ledger');
const B = require('./bank');
const taxparams = require('./taxparams');
const { audit } = require('./db');

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // תאריך לפי שעון ישראל
const norm = (s) => String(s || '').replace(/[״"'׳.,\-–()]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

// יוצר צד קשור לכל אחת מהחברות שלנו (פעם אחת)
function ensureCompanyParties(db) {
  for (const c of db.prepare('SELECT * FROM companies').all()) {
    if (!db.prepare(`SELECT 1 FROM parties WHERE kind = 'company' AND company_id = ?`).get(c.id)) {
      const short = c.name.replace(/בע"?מ|בעמ/g, '').trim();
      db.prepare(`INSERT INTO parties(name, kind, id_number, company_id, hints) VALUES (?,?,?,?,?)`).run(c.name, 'company', c.vat_id || null, c.id, short);
    }
  }
}

function listParties(db) {
  ensureCompanyParties(db);
  return db.prepare('SELECT * FROM parties ORDER BY kind DESC, name').all().map(p => ({
    ...p, holdings: db.prepare('SELECT h.*, c.name AS company FROM holdings h JOIN companies c ON c.id = h.company_id WHERE h.party_id = ?').all(p.id),
  }));
}

function saveParty(db, d) {
  if (!d.name) throw L.httpErr(400, 'חסר שם');
  if (d.id) db.prepare('UPDATE parties SET name = ?, kind = ?, id_number = ?, hints = ?, address = ?, notes = ? WHERE id = ?')
    .run(d.name, d.kind || 'person', d.id_number || null, d.hints || null, d.address || null, d.notes || null, d.id);
  else d.id = Number(db.prepare('INSERT INTO parties(name, kind, id_number, hints, address, notes) VALUES (?,?,?,?,?,?)')
    .run(d.name, d.kind || 'person', d.id_number || null, d.hints || null, d.address || null, d.notes || null).lastInsertRowid);
  if (Array.isArray(d.holdings)) {
    db.prepare('DELETE FROM holdings WHERE party_id = ?').run(d.id);
    for (const h of d.holdings) if (h.company_id && Number(h.percent) > 0)
      db.prepare('INSERT INTO holdings(company_id, party_id, percent, is_controlling, is_director) VALUES (?,?,?,?,?)')
        .run(h.company_id, d.id, Number(h.percent), Number(h.percent) >= 10 || h.is_controlling ? 1 : 0, h.is_director ? 1 : 0);
  }
  return { id: d.id };
}

// חשבון חו"ז של צד קשור בתוך חברה (נוצר לפי הצורך)
function partyAccount(db, companyId, partyId) {
  const a = db.prepare('SELECT id FROM accounts WHERE company_id = ? AND party_id = ?').get(companyId, partyId);
  if (a) return a.id;
  const p = db.prepare('SELECT * FROM parties WHERE id = ?').get(partyId);
  if (!p) throw L.httpErr(404, 'צד קשור לא נמצא');
  if (p.kind === 'company' && p.company_id === companyId) throw L.httpErr(400, 'חברה לא יכולה להיות צד קשור של עצמה');
  let code = `RP${partyId}`; let i = 1; while (L.accountByCode(db, companyId, code)) code = `RP${partyId}-${i++}`;
  const id = L.createAccount(db, companyId, { code, name: `חו"ז ${p.name}`, type: 'asset', group_name: p.kind === 'person' ? 'בעלי מניות' : 'חברות קשורות' });
  db.prepare('UPDATE accounts SET party_id = ? WHERE id = ?').run(partyId, id);
  return id;
}

const balanceAt = (db, accountId, to) => db.prepare(`SELECT COALESCE(SUM(jl.debit - jl.credit),0) AS b FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
  WHERE jl.account_id = ? ${to ? 'AND je.date <= ?' : ''}`).get(...(to ? [accountId, to] : [accountId])).b;

// טבלת "מי חייב למי": לכל חברה ולכל צד קשור
function matrix(db, { to } = {}) {
  ensureCompanyParties(db);
  const rows = db.prepare(`SELECT a.id AS account_id, a.company_id, c.name AS company, a.party_id, p.name AS party, p.kind, p.company_id AS party_company
    FROM accounts a JOIN parties p ON p.id = a.party_id JOIN companies c ON c.id = a.company_id WHERE a.party_id IS NOT NULL ORDER BY p.kind DESC, p.name, c.name`).all()
    .map(r => ({ ...r, balance: balanceAt(db, r.account_id, to) }));
  // סיכום לכל אדם: חיובי = החברות חייבות לו, שלילי = הוא חייב לחברות
  const people = {};
  for (const r of rows.filter(r => r.kind === 'person')) {
    const p = people[r.party_id] = people[r.party_id] || { party_id: r.party_id, name: r.party, owedToHim: 0, heOwes: 0, net: 0 };
    if (r.balance < 0) p.owedToHim += -r.balance; else p.heOwes += r.balance;
    p.net += -r.balance;
  }
  // בדיקת התאמה בין חברות: היתרה של א' מול ב' צריכה להיות הפוכה ליתרה של ב' מול א'
  const mismatches = [];
  // משק בית: מול החברות הוא מיוצג על ידי בעל הבית (אדם), לא כחברה
  const homeOwner = Object.fromEntries(db.prepare(`SELECT id, owner_party_id FROM companies WHERE entity_type = 'household' AND owner_party_id IS NOT NULL`).all().map(h => [h.id, h.owner_party_id]));
  for (const r of rows.filter(r => r.kind === 'company' && r.party_company)) {
    if (homeOwner[r.party_company]) continue;
    if (homeOwner[r.company_id]) {
      const o = rows.find(x => x.company_id === r.party_company && x.party_id === homeOwner[r.company_id]);
      const ob = o ? o.balance : 0;
      if (r.balance + ob !== 0) mismatches.push({ a: r.company, b: r.party, aSays: r.balance, bSays: ob, diff: r.balance + ob });
      continue;
    }
    const other = rows.find(x => x.company_id === r.party_company && x.party_company === r.company_id);
    if (r.company_id > r.party_company && other) continue;
    const ob = other ? other.balance : 0;
    if (r.balance + ob !== 0) mismatches.push({ a: r.company, b: r.party, aSays: r.balance, bSays: ob, diff: r.balance + ob });
  }
  return { rows, people: Object.values(people), mismatches };
}

// יתרת פתיחה מול צד קשור (מתוך המאזן המבוקר האחרון). amount: חיובי = הצד חייב לחברה, שלילי = החברה חייבת לו (בשקלים)
function setOpening(db, companyId, partyId, date, amount, note) {
  const acc = partyAccount(db, companyId, partyId);
  const ag = L.toAg(Math.abs(amount)); if (!ag) throw L.httpErr(400, 'סכום חסר');
  const opening = L.accountByRole(db, companyId, 'opening').id;
  const lines = amount > 0 ? [{ account_id: acc, debit: ag }, { account_id: opening, credit: ag }] : [{ account_id: opening, debit: ag }, { account_id: acc, credit: ag }];
  const id = L.postEntry(db, companyId, { date, ref: 'פתיחה', description: `יתרת פתיחה צד קשור${note ? ' — ' + note : ''}`, source: 'opening', lines });
  audit(db, companyId, 'related.opening', { partyId, date, amount });
  return { entry_id: id };
}

// העברות בין החברות: תנועה יוצאת בחברה אחת ותנועה נכנסת באותו סכום בחברה אחרת, עד 4 ימים הפרש
function suggestTransfers(db) {
  ensureCompanyParties(db);
  const txns = db.prepare(`SELECT bt.*, ba.company_id, ba.name AS bank_name, c.name AS company FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
    JOIN companies c ON c.id = ba.company_id WHERE bt.status = 'new' ORDER BY bt.date`).all();
  const parties = db.prepare('SELECT * FROM parties').all();
  const used = new Set(); const pairs = []; const single = [];
  const days = (a, b) => Math.abs((new Date(a) - new Date(b)) / 864e5);
  for (const out of txns.filter(t => t.amount < 0)) {
    const inc = txns.find(t => !used.has(t.id) && t.amount === -out.amount && t.company_id !== out.company_id && days(t.date, out.date) <= 4);
    if (inc) { used.add(inc.id); used.add(out.id); pairs.push({ out, in: inc, amount: -out.amount }); }
  }
  for (const t of txns.filter(t => !used.has(t.id))) {
    const d = norm(`${t.description} ${t.reference || ''}`);
    const p = parties.find(p => p.company_id !== t.company_id && [p.name, ...(p.hints || '').split(',')].map(norm).filter(h => h.length >= 3).some(h => d.includes(h)));
    if (p) single.push({ txn: t, party: { id: p.id, name: p.name, kind: p.kind } });
  }
  return { pairs, single };
}

// רישום תנועת בנק כהעברה לצד קשור / ממנו
function postToParty(db, companyId, txnId, partyId) {
  const acc = partyAccount(db, companyId, Number(partyId));
  return B.postTxn(db, companyId, Number(txnId), { account_id: acc, vat_pct: 0 });
}
// רישום זוג העברה בין שתי חברות שלנו — בשני הצדדים
function postPair(db, outTxnId, inTxnId) {
  const get = (id) => db.prepare('SELECT bt.*, ba.company_id FROM bank_txns bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ?').get(id);
  const o = get(outTxnId), i = get(inTxnId); if (!o || !i) throw L.httpErr(404, 'תנועה לא נמצאה');
  ensureCompanyParties(db);
  const pOf = (cid) => db.prepare(`SELECT id FROM parties WHERE kind = 'company' AND company_id = ?`).get(cid).id;
  const tx = db.transaction(() => { postToParty(db, o.company_id, o.id, pOf(i.company_id)); postToParty(db, i.company_id, i.id, pOf(o.company_id)); });
  tx(); return { ok: true };
}

// סעיף 3(ט) ו־3(ט1): אזהרות לכל חברה מול כל אדם שחייב לה
function taxChecks(db, year = Number(today().slice(0, 4))) {
  const out = [];
  const rate = taxparams.get(db, year).section3t || 0;
  const prevEnd = `${year - 1}-12-31`;
  for (const r of matrix(db).rows.filter(r => r.kind === 'person')) {
    const now = balanceAt(db, r.account_id);
    const atPrevEnd = balanceAt(db, r.account_id, prevEnd);
    if (now > 0) out.push({ type: '3t', company_id: r.company_id, company: r.company, party: r.party, balance: now,
      interest: Math.round(now * rate / 100), rate,
      text: `${r.party} חייב ל${r.company} ${(now / 100).toLocaleString('he-IL')} ₪. לפי סעיף 3(ט) צריך לרשום ריבית של לפחות ${rate}% בשנה (כ-${Math.round(now * rate / 10000).toLocaleString('he-IL')} ₪), אחרת היא נזקפת כהכנסה.` });
    if (atPrevEnd > 0) {
      const stillOpen = Math.min(atPrevEnd, now);
      if (stillOpen > 0) out.push({ type: '3t1', company_id: r.company_id, company: r.company, party: r.party, balance: stillOpen, deadline: `${year}-12-31`,
        text: `יתרת חוב של ${r.party} מסוף ${year - 1} (${(atPrevEnd / 100).toLocaleString('he-IL')} ₪) עוד לא הוחזרה. אם לא תוחזר עד 31.12.${year}, לפי סעיף 3(ט1) היא עלולה להיחשב כדיבידנד או משכורת ולחייב מס.` });
    }
  }
  return out;
}

// ---------- דוח רבעוני: מי חייב למי ----------
// to: סוף הרבעון (YYYY-MM-DD). מחזיר יתרה בתחילת הרבעון, בסופו, והשינוי — לכל חברה מול כל צד.
function quarterBounds(to) {
  const d = to || today(); const y = Number(d.slice(0, 4)); const q = Math.floor((Number(d.slice(5, 7)) - 1) / 3);
  const fromM = q * 3 + 1, toM = fromM + 2; const last = new Date(Date.UTC(y, toM, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return { from: `${y}-${pad(fromM)}-01`, to: `${y}-${pad(toM)}-${pad(last)}`, label: `רבעון ${q + 1}/${y}`, prevEnd: fromM === 1 ? `${y - 1}-12-31` : `${y}-${pad(fromM - 1)}-${pad(new Date(Date.UTC(y, fromM - 1, 0)).getUTCDate())}` };
}
function quarterReport(db, { to } = {}) {
  const b = quarterBounds(to);
  const m = matrix(db, { to: b.to });
  const rows = m.rows.map(r => ({ ...r, opening: balanceAt(db, r.account_id, b.prevEnd), change: r.balance - balanceAt(db, r.account_id, b.prevEnd) }))
    .filter(r => r.balance || r.opening);
  const cross = require('./cards').listCross(db, { from: b.from, to: b.to });
  return { ...b, rows, people: m.people, mismatches: m.mismatches, cross, checks: taxChecks(db, Number(b.to.slice(0, 4))) };
}
function quarterHtml(db, opts) {
  const r = quarterReport(db, opts);
  const e = (s) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const f = (ag) => (ag / 100).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const who = (bal) => bal > 0 ? 'חייב לחברה' : bal < 0 ? 'החברה חייבת לו' : 'מאוזן';
  return `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>מי חייב למי — ${e(r.label)}</title>
<style>body{font-family:Arial,sans-serif;max-width:900px;margin:30px auto;color:#111;font-size:14px}h1{font-size:20px}h2{font-size:16px;margin-top:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:5px 8px;text-align:right}th{background:#eee}.n{direction:ltr;text-align:left}.warn{background:#fff7ed;border:1px solid #fdba74;padding:8px;margin:6px 0}.muted{color:#666;font-size:12px}@media print{button{display:none}}</style></head><body>
<button onclick="print()">🖨 הדפס / שמור PDF</button>
<h1>מי חייב למי — ${e(r.label)}</h1><p class="muted">${e(r.from)} עד ${e(r.to)}</p>
<h2>סיכום לכל בעל מניות</h2>
<table><tr><th>שם</th><th>החברות חייבות לו</th><th>הוא חייב לחברות</th><th>נטו</th></tr>
${r.people.map(p => `<tr><td>${e(p.name)}</td><td class="n">${f(p.owedToHim)}</td><td class="n">${f(p.heOwes)}</td><td class="n"><b>${f(p.net)}</b> ${p.net > 0 ? '(מגיע לו)' : p.net < 0 ? '(הוא חייב)' : ''}</td></tr>`).join('') || '<tr><td colspan="4">אין יתרות</td></tr>'}</table>
<h2>פירוט לפי חברה</h2>
<table><tr><th>חברה</th><th>מול</th><th>בתחילת הרבעון</th><th>תנועה ברבעון</th><th>בסוף הרבעון</th><th>מצב</th></tr>
${r.rows.map(x => `<tr><td>${e(x.company)}</td><td>${e(x.party)}</td><td class="n">${f(x.opening)}</td><td class="n">${f(x.change)}</td><td class="n"><b>${f(x.balance)}</b></td><td>${who(x.balance)}</td></tr>`).join('') || '<tr><td colspan="6">אין יתרות</td></tr>'}</table>
${r.cross.length ? `<h2>תשלומים בכרטיס של ישות אחרת ברבעון</h2><table><tr><th>תאריך</th><th>ההוצאה של</th><th>שולם בכרטיס של</th><th>ספק</th><th>סכום</th></tr>
${r.cross.map(x => `<tr><td>${e(x.date)}</td><td>${e(x.expense_company)}</td><td>${e(x.payer_company)}${x.last4 ? ' · ' + e(x.last4) : ''}</td><td>${e(x.contact_name)}</td><td class="n">${f(x.amount)}</td></tr>`).join('')}</table>` : ''}
${r.mismatches.length ? `<h2>אי התאמות בין החברות</h2>${r.mismatches.map(x => `<div class="warn">${e(x.a)} רושמת מול ${e(x.b)} ${f(x.aSays)}, ו-${e(x.b)} רושמת ${f(x.bSays)}. הפרש ${f(x.diff)}.</div>`).join('')}` : ''}
${r.checks.length ? `<h2>לתשומת לב (סעיפים 3(ט), 3(ט1))</h2>${r.checks.map(c => `<div class="warn">${e(c.text)}</div>`).join('')}` : ''}
<p class="muted">הופק מקולמוס חשבונות. לא ייעוץ מס — לעבור עם רואה החשבון.</p></body></html>`;
}

// ---------- הסכם הלוואה ----------
function agreementHtml(db, id) {
  const a = db.prepare('SELECT * FROM loan_agreements WHERE id = ?').get(id); if (!a) throw L.httpErr(404, 'לא נמצא');
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(a.company_id);
  const p = db.prepare('SELECT * FROM parties WHERE id = ?').get(a.party_id);
  const rate = a.interest_mode === 'section3t' ? taxparams.get(db, Number(a.date.slice(0, 4))).section3t : a.interest_mode === 'fixed' ? a.interest_rate : 0;
  const lender = a.direction === 'to_party' ? { n: c.name, id: c.vat_id, t: 'חברה' } : { n: p.name, id: p.id_number, t: p.kind === 'person' ? 'בעל מניות' : 'חברה' };
  const borrower = a.direction === 'to_party' ? { n: p.name, id: p.id_number, t: p.kind === 'person' ? 'בעל מניות' : 'חברה' } : { n: c.name, id: c.vat_id, t: 'חברה' };
  const e = (s) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const amt = (a.amount / 100).toLocaleString('he-IL', { minimumFractionDigits: 2 });
  const d = new Date(a.date).toLocaleDateString('he-IL');
  return `<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>הסכם הלוואה</title>
<style>body{font-family:David,Arial,sans-serif;max-width:760px;margin:40px auto;line-height:1.8;font-size:15px;color:#111}h1{text-align:center;font-size:22px}h2{font-size:16px;margin-top:22px}.sig{display:flex;justify-content:space-between;margin-top:60px}.sig div{width:45%;border-top:1px solid #000;padding-top:6px;text-align:center}.note{font-size:12px;color:#666;border:1px solid #ccc;padding:8px;margin-top:30px}@media print{.note{display:none}}</style></head><body>
<h1>הסכם הלוואה</h1>
<p style="text-align:center">שנערך ונחתם ביום ${d}</p>
<p><b>בין:</b> ${e(lender.n)}${lender.id ? `, מס' ${e(lender.id)}` : ''} (להלן: "<b>המלווה</b>")</p>
<p><b>לבין:</b> ${e(borrower.n)}${borrower.id ? `, מס' ${e(borrower.id)}` : ''} (להלן: "<b>הלווה</b>")</p>
<h2>הואיל</h2>
<p>ו${a.direction === 'to_party' ? `הלווה הוא ${e(borrower.t)} בחברה, והחברה הסכימה להעמיד לו הלוואה` : `המלווה הוא ${e(lender.t)} בחברה, והסכים להעמיד לחברה הלוואה לצורך פעילותה`}, בתנאים המפורטים להלן;</p>
<p><b>לפיכך הוסכם בין הצדדים כדלקמן:</b></p>
<h2>1. סכום ההלוואה</h2><p>המלווה מעמיד ללווה הלוואה בסך <b>${amt} ₪</b> (להלן: "ההלוואה"), שתועבר בהעברה בנקאית${a.date ? ` ביום ${d}` : ''} או בסמוך לכך.</p>
<h2>2. ריבית והצמדה</h2><p>${rate ? `ההלוואה תישא ריבית שנתית בשיעור <b>${rate}%</b>${a.interest_mode === 'section3t' ? ' — השיעור שנקבע לשנה זו לעניין סעיף 3(ט) לפקודת מס הכנסה, ויתעדכן בכל שנה לשיעור שייקבע' : ''}. הריבית תחושב על היתרה בפועל ותיזקף בסוף כל שנת מס.` : 'ההלוואה אינה נושאת ריבית.'}${a.linkage === 'cpi' ? ' קרן ההלוואה תהיה צמודה למדד המחירים לצרכן.' : ' ההלוואה אינה צמודה.'}</p>
<h2>3. פירעון</h2><p>${e(a.repayment) || (a.term_months ? `ההלוואה תיפרע בתוך ${a.term_months} חודשים מיום העמדתה. הלווה רשאי לפרוע את ההלוואה, כולה או חלקה, בכל עת וללא קנס.` : 'ההלוואה תיפרע לפי דרישת המלווה, בהודעה מראש של 30 יום. הלווה רשאי לפרוע בכל עת וללא קנס.')}</p>
${a.direction === 'to_party' && p.kind === 'person' ? `<h2>4. מועד אחרון להחזר</h2><p>הצדדים מודעים להוראות סעיף 3(ט1) לפקודת מס הכנסה. יתרת ההלוואה שתעמוד לחובת הלווה בתום שנת מס, ולא תוחזר עד תום שנת המס שלאחריה, עלולה להיחשב כהכנסה בידי הלווה.</p>` : ''}
<h2>${a.direction === 'to_party' && p.kind === 'person' ? 5 : 4}. רישום</h2><p>ההלוואה ותנועותיה יירשמו בספרי החברה בכרטיס חשבון נפרד ע"ש ${e(p.name)}. יתרת הכרטיס בספרי החברה תהווה ראיה לכאורה לגובה החוב.</p>
<h2>${a.direction === 'to_party' && p.kind === 'person' ? 6 : 5}. כללי</h2><p>שינוי בהסכם זה ייעשה בכתב בלבד ובחתימת שני הצדדים. על הסכם זה יחולו דיני מדינת ישראל.</p>
<div class="sig"><div>${e(lender.n)}<br>המלווה</div><div>${e(borrower.n)}<br>הלווה</div></div>
${c && (a.direction === 'from_party' || a.direction === 'to_party') ? `<p style="margin-top:30px;font-size:13px">אישור דירקטוריון ${e(c.name)}: ההתקשרות אושרה בהתאם לדין, לרבות הוראות חוק החברות בעניין עסקה עם בעל שליטה.</p>` : ''}
<div class="note">טיוטה שהופקה אוטומטית מתוכנת קולמוס חשבונות. מומלץ שעורך דין ורואה החשבון יעברו עליה לפני החתימה.</div>
<script>setTimeout(()=>window.print(),400)</script></body></html>`;
}

function saveAgreement(db, d) {
  if (!d.company_id || !d.party_id || !d.amount || !d.date) throw L.httpErr(400, 'חסרים פרטים: חברה, צד, סכום ותאריך');
  const r = db.prepare(`INSERT INTO loan_agreements(company_id, party_id, direction, amount, date, interest_mode, interest_rate, linkage, term_months, repayment)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(d.company_id, d.party_id, d.direction === 'from_party' ? 'from_party' : 'to_party', L.toAg(d.amount), d.date,
    d.interest_mode || (d.direction === 'to_party' ? 'section3t' : 'none'), d.interest_rate || null, d.linkage || 'none', d.term_months || null, d.repayment || null);
  partyAccount(db, Number(d.company_id), Number(d.party_id));
  return { id: Number(r.lastInsertRowid) };
}
const listAgreements = (db) => db.prepare(`SELECT a.*, c.name AS company, p.name AS party FROM loan_agreements a JOIN companies c ON c.id = a.company_id JOIN parties p ON p.id = a.party_id ORDER BY a.date DESC`).all();

module.exports = { quarterBounds, quarterReport, quarterHtml, ensureCompanyParties, listParties, saveParty, partyAccount, matrix, setOpening, suggestTransfers, postToParty, postPair, taxChecks, agreementHtml, saveAgreement, listAgreements };
