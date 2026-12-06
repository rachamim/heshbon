// ממשק התוכנה. JavaScript פשוט, בלי בנייה — קל לשנות.
'use strict';

// ---------- עזרים ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const e = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (ag, opts = {}) => {
  if (ag == null) return '—';
  const v = Math.round(ag) / 100 || 0;
  const s = v.toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return opts.plain ? s : `<span class="num ${v < 0 ? 'neg' : ''}">${s} ₪</span>`;
};
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); // תאריך לפי שעון ישראל
const thisMonth = () => today().slice(0, 7);
const prevMonth = (ym) => { let [y, m] = ym.split('-').map(Number); m--; if (!m) { m = 12; y--; } return `${y}-${String(m).padStart(2, '0')}`; };
const fmtDate = (d) => d ? d.split('-').reverse().join('/') : '';
const pct = (v) => `${Number(v || 0).toLocaleString('he-IL')}%`;

let _inflight = 0; const _busy = new Set();
async function api(url, opts = {}) {
  const o = { method: opts.method || 'GET', headers: {} };
  if (opts.body instanceof FormData) o.body = opts.body;
  else if (opts.body !== undefined) { o.body = JSON.stringify(opts.body); o.headers['Content-Type'] = 'application/json'; }
  const write = o.method !== 'GET'; if (write) _inflight++;
  let r; try { r = await fetch(url, o); } finally { if (write && --_inflight <= 0) { _inflight = 0; setTimeout(() => _busy.clear(), 300); } }
  let data = null; try { data = await r.json(); } catch { }
  if (r.status === 401 && !url.includes('/login')) { state.authed = false; render(); throw new Error('נדרשת כניסה'); }
  if (!r.ok) { const err = new Error((data && data.error) || `שגיאה ${r.status}`); err.data = data; throw err; }
  return data;
}
const post = (url, body) => api(url, { method: 'POST', body });
const put = (url, body) => api(url, { method: 'PUT', body });
const del = (url) => api(url, { method: 'DELETE' });

function toast(msg, err = false) {
  const d = document.createElement('div'); d.textContent = msg; if (err) d.className = 'err';
  $('#toast').appendChild(d); setTimeout(() => d.remove(), err ? 7000 : 3500);
}
const fail = (ex) => { if (ex.data?.preview?.code === 'company_details') return companyDetailsModal(ex.data.preview.missing, ex.message); toast(ex.message || String(ex), true); };
// חלון "חסרים פרטים להפקת מסמך": ממלאים פעם אחת ומשם ממשיכים
function companyDetailsModal(missing, msg) {
  const c = company(); const admin = state.user?.role === 'admin';
  modal('חסרים פרטים להפקת המסמך', `<p>${e(msg)}</p><p class="small muted">הפרטים האלה מודפסים על כל חשבונית וקבלה, ובלעדיהם המסמך לא תקף.</p>
    ${admin ? `<form id="cdf" class="form c2">
      <label class="f">${isNP() ? 'מספר עמותה' : 'ח.פ / עוסק מורשה'}<input name="vat_id" value="${e(c.vat_id || '')}" inputmode="numeric" required></label>
      <label class="f">כתובת העסק<input name="address" value="${e(c.address || '')}" required></label>
      ${noVat() ? '' : `<label class="f">דיווח מע"מ<select name="vat_period"><option value="bimonthly" ${c.vat_period !== 'monthly' ? 'selected' : ''}>דו־חודשי</option><option value="monthly" ${c.vat_period === 'monthly' ? 'selected' : ''}>חודשי</option></select></label>
      <label class="f">שיעור מקדמות מס הכנסה (%)<input name="advance_rate" type="number" step="0.1" value="${c.advance_rate || ''}" placeholder="מופיע בפנקס המקדמות"></label>`}
      <div class="actions full"><button class="primary">שמור והמשך</button></div></form>` : '<p class="alert warn">רק מנהל יכול לעדכן את פרטי העסק — בקש ממנו להשלים אותם בהגדרות.</p>'}`, { onOpen: (m, close) => {
    const f = $('#cdf', m); if (!f) return;
    f.onsubmit = async (ev) => { ev.preventDefault(); const v = formData(f); try { await put(`/api/companies/${c.id}`, v); Object.assign(c, v); toast('נשמר — אפשר להפיק את המסמך עכשיו'); close(); } catch (ex) { fail(ex); } };
  } });
}

function modal(title, body, { wide = false, onOpen } = {}) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="modal-bg"><div class="modal ${wide ? 'wide' : ''}"><h2><span>${title}</span><button class="x no-print" data-close>×</button></h2><div class="mbody">${body}</div></div></div>`;
  const close = () => { root.innerHTML = ''; };
  $$('[data-close]', root).forEach(b => b.onclick = close);
  $('.modal-bg', root).addEventListener('mousedown', (ev) => { if (ev.target.classList.contains('modal-bg')) close(); });
  if (onOpen) onOpen($('.modal', root), close);
  return close;
}
const formData = (form) => Object.fromEntries(new FormData(form).entries());

// ---------- מצב ----------
const state = { authed: false, needsSetup: false, companies: [], cid: Number(localStorage.getItem('cid')) || null, accounts: [], route: '' };
const company = () => state.companies.find(c => c.id === state.cid);
const MODULE_LABELS = { metal: '🛠️ תכנון ותמחור מתכות' };
const isNP = () => (company() || {}).entity_type === 'nonprofit';
const isExempt = () => (company() || {}).entity_type === 'exempt';
const isHome = () => (company() || {}).entity_type === 'household';
const noVat = () => isNP() || isExempt() || isHome(); // בלי מע"מ: עמותה, עוסק פטור או משק בית // בלי מע"מ: עמותה או עוסק פטור
// בעמותה (מלכ"ר): שמות אחרים למסכים, ובלי מסך מע"מ
const NP_LABELS = { sales: 'הכנסות וקבלות', proposals: 'דרישות תשלום', recurring: 'חיובים חוזרים', contacts: 'חברים, תורמים וספקים', related: 'צדדים קשורים' };
const C = (path) => `/api/c/${state.cid}${path}`;

async function loadCompanies() {
  state.companies = await api('/api/companies');
  if (!state.companies.find(c => c.id === state.cid)) state.cid = state.companies[0] ? state.companies[0].id : null;
  if (state.cid) localStorage.setItem('cid', state.cid);
}
async function loadAccounts() { state.accounts = state.cid ? await api(C('/accounts')) : []; }
const accountOptions = (selected, filter = () => true) => {
  const groups = {};
  for (const a of state.accounts.filter(a => a.active && filter(a))) (groups[a.group_name || a.type] = groups[a.group_name || a.type] || []).push(a);
  return '<option value="">— בחר חשבון —</option>' + Object.entries(groups).map(([g, list]) =>
    `<optgroup label="${e(g)}">${list.map(a => `<option value="${a.id}" ${a.id == selected ? 'selected' : ''}>${e(a.code)} · ${e(a.name)}</option>`).join('')}</optgroup>`).join('');
};

// רשימת חשבונות "עצלה" — נטענת רק כשפותחים אותה (מהיר גם עם מאות תנועות ומאות חשבונות)
const lazyAccSelect = (selected) => {
  const a = state.accounts.find(x => x.id == selected);
  return `<select class="acc" data-lazy style="flex:1">${a ? `<option value="${a.id}" selected>${e(a.code)} · ${e(a.name)}</option>` : '<option value="">— בחר חשבון —</option>'}</select>`;
};
function bindLazySelects(el) {
  $$('select[data-lazy]', el).forEach(s => {
    const fill = () => { if (s.dataset.filled) return; const v = s.value; s.innerHTML = accountOptions(v); s.value = v; s.dataset.filled = 1; };
    s.addEventListener('mousedown', fill); s.addEventListener('focus', fill); s.addEventListener('keydown', fill);
  });
}

// ---------- ניתוב ----------
const ROUTES = {
  '': ['לוח בקרה', pageDashboard, '🏠'],
  'todo': ['מה צריך לעשות', pageTodo, '⏰'],
  'inbox': ['תיבת קליטה', pageInbox, '📥'],
  'review': ['בדיקת רו״ח', pageReview, '🔎'],
  'missing': ['חשבוניות חסרות', pageMissing, '🧾'],
  'donations': ['תרומות', pageDonations, '🎁'],
  'sheets': ['טבלאות אקסל', pageSheets, '📑'],
  'sales': ['הכנסות וחשבוניות', (el) => pageDocs(el, 'sale'), '🧾'],
  'expenses': ['הוצאות', (el) => pageDocs(el, 'purchase'), '🛒'],
  'contacts': ['לקוחות וספקים', pageContacts, '📇'],
  'proposals': ['הצעות מחיר ודרישות תשלום', pageProposals, '📝'],
  'recurring': ['חשבוניות חוזרות', pageRecurring, '🔁'],
  'payables': ['תשלומים לספקים', pagePayables, '💸'],
  'bank': ['בנק ואשראי', pageBank, '🏦'],
  'cashflow': ["תזרים וצ'קים", pageCashflow, '💧'],
  'assets': ['נכסים והתחייבויות', pageAssets, '🚗'],
  'authorities': ['דיווחים לרשויות', pageReportsCenter, '🏛'],
  'arrangements': ['הסדרים עם רשויות', pageArrangements, '🤝'],
  'vat': ['מע"מ ומקדמות', pageVat, '📤'],
  'payroll': ['שכר ועובדים', pagePayroll, '👥'],
  'reports': ['דוחות', pageReports, '📊'],
  'archive': ['ארכיון דוחות', pageArchive, '🗄️'],
  'related': ['בעלי מניות וחברות קשורות', pageRelated, '🤝'],
  'bills': ['מרכז תשלומים', pageBills, '🧾'],
  'optimize': ['כל שקל — מה עוד אפשר לקבל', pageOptimize, '💎'],
  'household': ['משק בית — החזרי מס', pageHousehold, '🏡'],
  'savings': ['חיסכון וחריגים', pageSavings, '💰'],
  'advisor': ['יועץ מס ומכתבי רשויות', pageAdvisor, '🧠'],
  'ask': ['שאל שאלת מס', pageAsk, '🔎'],
  'journal': ['פקודות יומן', pageJournal, '📒'],
  'connections': ['חיבורים', pageConnections, '🔌'],
  'requests': ['בקשות ושינויים', pageRequests, '💬'],
  'clients': ['לקוחות ובקשות', pageHub, '🧭'],
  'help': ['חוברת הדרכה', pageHelp, '📘'],
  'settings': ['הגדרות', pageSettings, '⚙️'],
};
window.addEventListener('hashchange', () => render());

// מניעת לחיצה כפולה: כפתור שנלחץ נחסם עד שהבקשה לשרת חוזרת
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b || b.closest('.nav') || b.hasAttribute('data-close')) return;
  if (_busy.has(b)) { ev.preventDefault(); ev.stopImmediatePropagation(); return; }
  _busy.add(b); setTimeout(() => { if (!_inflight) _busy.delete(b); }, 350); setTimeout(() => _busy.delete(b), 8000);
}, true);
document.addEventListener('submit', (ev) => { const b = ev.submitter || ev.target.querySelector('button:not([type=button])'); if (b && _busy.has(b) && b.dataset.sent) { ev.preventDefault(); ev.stopImmediatePropagation(); } if (b) { b.dataset.sent = 1; setTimeout(() => delete b.dataset.sent, 1500); } }, true);
let _lastRoute = null;
async function render() {
  const app = $('#app');
  const _r = location.hash.split('?')[0]; if (_r !== _lastRoute) { const first = _lastRoute === null; _lastRoute = _r; const t = $('#toast'); if (t) t.querySelectorAll('div.err').forEach(x => x.remove()); if (!first) { const mr = $('#modal-root'); if (mr) mr.innerHTML = ''; } }
  if (!state.authed) return renderLogin(app);
  if (state.user && state.user.mfa && state.user.mfa !== 'ok') return renderMfa(app);
  if (state.user && state.user.must_change) return renderChangePw(app);
  const route = (location.hash.slice(2) || '').split('?')[0];
  const [title, fn] = ROUTES[route] || ROUTES[''];
  const overdue = state._overdue || 0;
  app.innerHTML = `<div class="layout">
    <aside class="side no-print">
      <div class="logo"><img class="mark" src="/kolmus-mark.png" alt=""><span style="white-space:nowrap">קולמוס חשבונות</span><button type="button" class="mnav" id="mnav">☰ תפריט</button></div>
      <select id="company-select">${state.companies.map(c => `<option value="${c.id}" ${c.id === state.cid ? 'selected' : ''}>${e(c.name)}${c.active ? '' : ' (לא פעילה)'}</option>`).join('')}
        ${state.user?.role === 'admin' ? '<option value="new">+ חברה חדשה…</option>' : ''}</select>
      ${(company()?.modules || []).length ? `<div class="modbtns">${company().modules.map(m => `<button type="button" class="small modopen" data-mod="${e(m)}">${MODULE_LABELS[m] || e(m)} ↗</button>`).join('')}</div>` : ''}
      ${navHtml(route)}
    </aside>
    <main class="main"><div class="helpbar no-print"><input id="helpq" type="search" autocomplete="off" placeholder="🔎 מה רוצים לעשות? למשל: לחבר מייל, להעלות תנועות בנק, עובד חדש"><div id="helpres" class="helpres" hidden></div></div><div id="upd"></div><div id="page"><div class="muted">טוען…</div></div></main></div>`;
  showUpdateBanner(); showWhatsNew();
  $('#company-select').onchange = async (ev) => {
    if (ev.target.value === 'new') { ev.target.value = state.cid || ''; return newCompanyModal(); }
    state.cid = Number(ev.target.value); localStorage.setItem('cid', state.cid); await loadAccounts(); render();
  };
  $('#logout').onclick = async () => { await post('/api/logout'); state.authed = false; render(); };
  $$('.modopen').forEach(btn => btn.onclick = async () => {
    // פותחים חלון מיד (לפני הבקשה) כדי שהדפדפן לא יחסום אותו כחלון קופץ
    const w = window.open('about:blank', '_blank');
    try { const r = await post(C(`/modules/${btn.dataset.mod}/open`), {}); if (w) w.location.href = r.url; else location.href = r.url; } catch (ex) { if (w) w.close(); fail(ex); }
  });
  bindNav();
  bindHelpSearch();
  document.title = `${title} · קולמוס חשבונות`;
  if (!state.cid && route !== '') { $('#page').innerHTML = `<div class="card empty">אין עדיין חברות. <a onclick="newCompanyModal()">הוסף חברה ראשונה</a></div>`; return; }
  try { await fn($('#page')); } catch (ex) { $('#page').innerHTML = `<div class="alert bad">${e(ex.message)}</div>`; }
}

function renderLogin(app) {
  const setup = state.needsSetup; const qs = new URLSearchParams(location.search);
  if (!setup && qs.get('reset')) return renderReset(app, qs.get('reset'));
  if (!setup && qs.get('recover')) return renderRecover(app, qs.get('recover'));
  app.innerHTML = `<div class="login"><div class="card">
    <img class="mark login-mark" src="/kolmus-mark.png" alt=""><h1>קולמוס חשבונות</h1>
    <p class="muted">${setup ? 'כניסה ראשונה: צור את משתמש המנהל.' : 'כניסה למערכת'}</p>
    <form id="lf" class="grid">${setup ? '<input name="name" placeholder="השם שלך" required>' : ''}
    <input name="username" placeholder="שם משתמש" autocomplete="username" dir="ltr" ${setup ? 'required' : ''} autofocus>
    <input type="password" name="password" placeholder="סיסמה" autocomplete="current-password" required minlength="${setup ? (state.cloud ? 10 : 6) : 1}">
    ${setup ? '<input type="password" name="password2" placeholder="שוב את הסיסמה" required><input type="email" name="email" placeholder="המייל שלך (לאיפוס סיסמה אם תשכח)" dir="ltr">' : ''}
    <button class="primary big">${setup ? 'קבע סיסמה והיכנס' : 'כניסה'}</button></form>
    ${setup ? '' : '<p style="margin-top:12px"><a href="#" id="forgot">שכחתי סיסמה</a></p><div id="fgbox" hidden><form id="fg" class="grid"><input name="who" placeholder="שם משתמש או מייל" dir="ltr" required><button class="big">שלח לי קישור לאיפוס</button></form><p class="small muted">אם אין לך מייל רשום — מנהל המערכת יכול לקבוע לך סיסמה חדשה ב"הגדרות ← משתמשים".</p></div>'}</div></div>`;
  if (!setup) {
    $('#forgot').onclick = (ev) => { ev.preventDefault(); $('#fgbox').hidden = false; $('#fg [name=who]').value = $('#lf [name=username]').value; $('#fg [name=who]').focus(); };
    $('#fg').onsubmit = async (ev) => { ev.preventDefault(); try { const r = await post('/api/forgot', { who: ev.target.who.value }); $('#fgbox').innerHTML = `<div class="alert info">${e(r.message)}</div>`; } catch (ex) { fail(ex); } };
  }
  $('#lf').onsubmit = async (ev) => {
    ev.preventDefault(); const d = formData(ev.target);
    try {
      if (setup) { if (d.password !== d.password2) return toast('הסיסמאות לא זהות', true); await post('/api/setup', { name: d.name, username: d.username, password: d.password, email: d.email, key: new URLSearchParams(location.search).get('key') || '' }); }
      else await post('/api/login', { username: d.username, password: d.password });
      await boot();
    } catch (ex) { fail(ex); }
  };
}

// ---------- אימות דו-שלבי: קוד מאפליקציה בטלפון ----------
async function renderMfa(app) {
  const logoutLink = '<p style="margin-top:12px"><a href="#" id="mfaout">יציאה</a></p>';
  const bindOut = () => { const a = $('#mfaout'); if (a) a.onclick = async (ev) => { ev.preventDefault(); await post('/api/logout'); state.authed = false; render(); }; };
  if (state.user.mfa === 'verify') {
    app.innerHTML = `<div class="login"><div class="card"><img class="mark login-mark" src="/kolmus-mark.png" alt=""><h1>קוד אימות</h1>
      <p class="muted">פותחים את אפליקציית הקודים בטלפון (Google Authenticator) ומקלידים את 6 הספרות שמופיעות ליד "קולמוס חשבונות".</p>
      <form id="mv" class="grid"><input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" dir="ltr" required autofocus style="font-size:1.4em;text-align:center;letter-spacing:.2em">
      <button class="primary big">כניסה</button></form>
      <p class="small muted">אין טלפון? אפשר להקליד אחד מקודי הגיבוי שקיבלת (בצורה xxxxx-xxxxx). אין גם קודי גיבוי — מנהל המערכת מאפס לך ב"הגדרות ← משתמשים".</p>${logoutLink}</div></div>`;
    bindOut();
    $('#mv').onsubmit = async (ev) => { ev.preventDefault(); try { const r = await post('/api/mfa/verify', { code: ev.target.code.value }); if (r.recovery_left != null) toast(`נכנסת עם קוד גיבוי. נשארו ${r.recovery_left} קודים.`); await boot(); } catch (ex) { fail(ex); ev.target.code.value = ''; } };
    return;
  }
  app.innerHTML = `<div class="login"><div class="card"><img class="mark login-mark" src="/kolmus-mark.png" alt=""><h1>אימות דו-שלבי</h1><p class="muted">טוען…</p></div></div>`;
  let st; try { st = await post('/api/mfa/setup', {}); } catch (ex) { fail(ex); return; }
  app.innerHTML = `<div class="login"><div class="card" style="max-width:460px"><img class="mark login-mark" src="/kolmus-mark.png" alt=""><h1>אימות דו-שלבי — פעם אחת</h1>
    <p>כדי להגן על הספרים, הכניסה לתוכנה היא עם סיסמה <b>וגם</b> קוד מהטלפון.</p>
    <ol class="small" style="text-align:right;line-height:1.8">
      <li>מתקינים בטלפון את <b>Google Authenticator</b> (חינם, באפליקציות של אנדרואיד ואייפון).</li>
      <li>באפליקציה לוחצים <b>+</b> ← "סריקת קוד QR" ומצלמים את הריבוע:</li></ol>
    <div style="text-align:center"><img src="${st.qr}" alt="קוד QR" width="200" height="200"></div>
    <p class="small muted" style="text-align:center">לא מצליח לסרוק? באפליקציה בוחרים "הזנת מפתח" ומקלידים:<br><b dir="ltr" style="font-family:monospace">${e(st.secret)}</b></p>
    <ol class="small" start="3" style="text-align:right"><li>מקלידים כאן את 6 הספרות שמופיעות באפליקציה:</li></ol>
    <form id="mc" class="grid"><input name="code" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" dir="ltr" required style="font-size:1.4em;text-align:center;letter-spacing:.2em">
    <button class="primary big">אישור</button></form>${logoutLink}</div></div>`;
  bindOut();
  $('#mc').onsubmit = async (ev) => {
    ev.preventDefault();
    try {
      const r = await post('/api/mfa/confirm', { code: ev.target.code.value });
      app.innerHTML = `<div class="login"><div class="card" style="max-width:460px"><h1>✔ מחובר</h1>
        <p><b>קודי גיבוי</b> — לשימוש אם הטלפון אבד. כל קוד עובד פעם אחת. כדאי לצלם או להדפיס ולשמור במקום בטוח:</p>
        <div dir="ltr" style="font-family:monospace;font-size:1.1em;columns:2;background:#f5f7fa;padding:12px;border-radius:8px">${r.recovery.map(c => `<div>${e(c)}</div>`).join('')}</div>
        <div class="row" style="margin-top:12px"><button id="mcp">📋 העתק</button><button id="mpr">🖨 הדפס</button><button class="primary" id="mgo">שמרתי — המשך</button></div></div></div>`;
      $('#mcp').onclick = () => { navigator.clipboard?.writeText(r.recovery.join('\n')); toast('הועתק'); };
      $('#mpr').onclick = () => window.print();
      $('#mgo').onclick = () => boot();
    } catch (ex) { fail(ex); ev.target.code.value = ''; }
  };
}

function renderReset(app, token) {
  app.innerHTML = `<div class="login"><div class="card"><img class="mark login-mark" src="/kolmus-mark.png" alt=""><h1>סיסמה חדשה</h1>
    <form id="rf" class="grid"><input type="password" name="password" placeholder="סיסמה חדשה" required minlength="${state.cloud ? 10 : 6}" autocomplete="new-password"><input type="password" name="password2" placeholder="שוב את הסיסמה" required>
    <button class="primary big">קבע סיסמה והיכנס</button></form></div></div>`;
  $('#rf').onsubmit = async (ev) => { ev.preventDefault(); const d = formData(ev.target); if (d.password !== d.password2) return toast('הסיסמאות לא זהות', true);
    try { await post('/api/reset', { token, password: d.password }); history.replaceState(null, '', '/'); toast('הסיסמה עודכנה'); await boot(); } catch (ex) { fail(ex); } };
}
async function renderRecover(app, key) {
  let admins = []; try { admins = await api('/api/admins?key=' + encodeURIComponent(key)); } catch { }
  app.innerHTML = `<div class="login"><div class="card"><img class="mark login-mark" src="/kolmus-mark.png" alt=""><h1>שחזור כניסת מנהל</h1>
    ${admins.length ? `<form id="rc" class="grid"><select name="username">${admins.map(a => `<option value="${e(a.username)}">${e(a.name)} (${e(a.username)})</option>`).join('')}</select>
    <input type="password" name="password" placeholder="סיסמה חדשה" required minlength="${state.cloud ? 10 : 6}" autocomplete="new-password"><input type="password" name="password2" placeholder="שוב את הסיסמה" required>
    <button class="primary big">קבע סיסמה והיכנס</button></form>` : '<p>קישור השחזור לא תקף.</p>'}</div></div>`;
  if ($('#rc')) $('#rc').onsubmit = async (ev) => { ev.preventDefault(); const d = formData(ev.target); if (d.password !== d.password2) return toast('הסיסמאות לא זהות', true);
    try { await post('/api/recover', { key, username: d.username, password: d.password }); history.replaceState(null, '', '/'); toast('הסיסמה עודכנה'); await boot(); } catch (ex) { fail(ex); } };
}

// ---------- תפריט צד: 3 קבועים, קבוצות מקופלות, שורת אייקונים ----------
const NAV = {
  top: ['', 'todo', 'inbox'],
  groups: [
    { key: 'income', icon: '💰', title: 'הכנסות', items: ['sales', 'donations', 'proposals', 'recurring', 'contacts'] },
    { key: 'spend', icon: '🛒', title: 'הוצאות ושכר', items: ['missing', 'expenses', 'payables', 'assets', 'payroll'] },
    { key: 'money', icon: '🏦', title: 'כסף', items: ['bills', 'bank', 'cashflow'] },
    { key: 'tax', icon: '🏛', title: 'רשויות ומס', items: ['optimize', 'household', 'authorities', 'vat', 'arrangements', 'ask', 'advisor'] },
    { key: 'reports', icon: '📊', title: 'דוחות', items: ['review', 'reports', 'archive', 'related', 'savings', 'journal', 'sheets'] },
  ],
  bottom: ['settings', 'connections', 'help', 'requests', 'clients'],
};
const NAV_SHORT = { settings: 'הגדרות', connections: 'חיבורים', help: 'חוברת', requests: 'בקשות', clients: 'לקוחות' };
const navOpen = () => { try { return JSON.parse(localStorage.getItem('navOpen') || '[]'); } catch { return []; } };
function navHtml(route) {
  const hidden = (k) => (isNP() && k === 'vat') || (k === 'donations' && !isNP()) || (k === 'household' && !state.companies.some(c => c.entity_type === 'household')) || (k === 'clients' && !(state.features?.hub === 'hub' && state.user?.role === 'admin')) || !ROUTES[k];
  const label = (k) => (isNP() && NP_LABELS[k]) || ROUTES[k][0];
  const badge = (k) => k === 'todo' && state._overdue ? `<span class="badge">${state._overdue}</span>` : k === 'inbox' && state._inbox ? `<span class="badge">${state._inbox}</span>` : '';
  const link = (k) => `<a href="#/${k}" class="${k === route ? 'active' : ''}"><span>${ROUTES[k][2]}</span>${label(k)}${badge(k)}</a>`;
  const open = navOpen(); const dots = state._navDots || {};
  return `<nav>${NAV.top.filter(k => !hidden(k)).map(link).join('')}<div class="sep"></div>
    ${NAV.groups.map(g => { const items = g.items.filter(k => !hidden(k)); if (!items.length) return '';
      const isOpen = items.includes(route) || open.includes(g.key);
      return `<div class="ngroup ${isOpen ? 'open' : ''}" data-g="${g.key}"><button type="button" class="nghead"><span>${g.icon}</span>${g.title}${!isOpen && dots[g.key] ? '<i class="ndot" title="יש משהו דחוף"></i>' : ''}<b class="ncaret">‹</b></button>
        <div class="ngitems">${items.map(link).join('')}</div></div>`; }).join('')}
    <div class="sep"></div>
    <div class="nbottom">${NAV.bottom.filter(k => !hidden(k)).map(k => `<a href="#/${k}" class="${k === route ? 'active' : ''}"><span>${ROUTES[k][2]}</span><small>${e(NAV_SHORT[k] || label(k))}</small></a>`).join('')}
      <a id="logout"><span>↩</span><small>יציאה</small></a></div></nav>`;
}
function bindNav() {
  const mb = $('#mnav'); if (mb) mb.onclick = () => $('.side').classList.toggle('mopen');
  $$('.side nav a[href]').forEach(a => a.addEventListener('click', () => { const sd = $('.side'); if (sd) sd.classList.remove('mopen'); }));
  $$('.ngroup .nghead').forEach(b => b.onclick = () => {
    const g = b.parentElement; g.classList.toggle('open');
    const o = new Set(navOpen()); g.classList.contains('open') ? o.add(g.dataset.g) : o.delete(g.dataset.g);
    try { localStorage.setItem('navOpen', JSON.stringify([...o])); } catch { }
    const dot = b.querySelector('.ndot'); if (dot && g.classList.contains('open')) dot.remove();
  });
}

async function boot() {
  const s = await api('/api/session');
  state.authed = s.authed; state.needsSetup = s.needsSetup; state.cloud = s.cloud; state.user = s.user;
  if (state.authed && s.user && s.user.mfa && s.user.mfa !== 'ok') return render();
  if (state.authed) {
    await loadCompanies(); await loadAccounts();
    try { state.features = await api('/api/features'); } catch { state.features = {}; }
    try { const d = await api('/api/deadlines?months=12'); state._overdue = d.filter(x => x.overdue).length; } catch { }
    try { state._inbox = (await api('/api/inbox/counts')).new || 0; } catch { }
    if (state.features && state.features.updates) api('/api/update').then(u => { state.update = u; showUpdateBanner(); }).catch(() => { });
  }
  render();
}

// ---------- עדכון גרסה ----------
function showUpdateBanner() {
  const el = $('#upd'); const u = state.update;
  if (!el || !u || !u.available) return;
  el.innerHTML = `<div class="alert info no-print" style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px">
    <span>🎁 יש גרסה חדשה של התוכנה (${e(u.latest)}). העדכון לוקח כחצי דקה, והנתונים לא משתנים.</span>
    <button class="primary" id="updgo">עדכן עכשיו</button></div>`;
  $('#updgo').onclick = async () => {
    $('#updgo').disabled = true; $('#updgo').textContent = 'מעדכן…';
    try { await post('/api/update'); } catch (ex) { fail(ex); $('#updgo').disabled = false; $('#updgo').textContent = 'עדכן עכשיו'; return; }
    el.innerHTML = '<div class="alert info">מתעדכן… החלון ייטען מחדש לבד.</div>';
    await new Promise(r => setTimeout(r, 3000));
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch('/api/session'); if (r.ok) { location.reload(); return; } } catch { }
      await new Promise(r => setTimeout(r, 1000));
    }
    el.innerHTML = '<div class="alert bad">העדכון לא הסתיים. סגור את התוכנה ופתח שוב מהאייקון.</div>';
  };
}

// ---------- חברה חדשה ----------
function companyForm(c = {}) {
  return `<form class="form" id="cf">
    <label class="f">שם החברה<input name="name" required value="${e(c.name)}"></label>
    <label class="f">ח.פ / עוסק מורשה / מספר עמותה<input name="vat_id" value="${e(c.vat_id)}"></label>
    <label class="f">סוג הגוף<select name="entity_type"><option value="company">חברה / עוסק</option><option value="nonprofit" ${c.entity_type === 'nonprofit' ? 'selected' : ''}>עמותה / איגוד (מלכ"ר)</option><option value="exempt" ${c.entity_type === 'exempt' ? 'selected' : ''}>עוסק פטור</option><option value="household" ${c.entity_type === 'household' ? 'selected' : ''}>משק בית (פרטי)</option></select></label>
    <label class="f">תיק ניכויים<input name="deductions_file" value="${e(c.deductions_file)}"></label>
    <label class="f">תדירות דיווח מע"מ<select name="vat_period"><option value="bimonthly" ${c.vat_period !== 'monthly' ? 'selected' : ''}>דו-חודשי</option><option value="monthly" ${c.vat_period === 'monthly' ? 'selected' : ''}>חודשי</option></select></label>
    <label class="f">שיעור מקדמות מס הכנסה (%)<input name="advance_rate" type="number" step="0.01" value="${e(c.advance_rate ?? 0)}"></label>
    <label class="f">מתחילים לנהל כאן מתאריך<input type="date" name="start_date" value="${e(c.start_date || (c.id ? '' : today().slice(0, 8) + '01'))}"></label>
    <label class="f">טלפון<input name="phone" value="${e(c.phone)}"></label>
    <label class="f full">כתובת<input name="address" value="${e(c.address)}"></label>
    ${c.id ? `<label class="f full">שמות נוספים לזיהוי במסמכים (מופרדים בפסיק, גם באנגלית)<input name="hints" value="${e(c.hints || '')}" placeholder="למשל: Smarti AAR Ltd, סמארטי"><span class="hint">כך חשבונית שהוצאה על שם באנגלית משויכת לבד לישות הנכונה בתיבת הקליטה.</span></label>` : ''}
    <label class="f">אימייל<input name="email" value="${e(c.email)}"></label>
    ${c.id ? `<label class="chk"><input type="checkbox" name="active" ${c.active ? 'checked' : ''}> חברה פעילה</label>` : ''}
    <label class="f full">הערות<textarea name="notes" rows="2">${e(c.notes)}</textarea></label>
    <p class="full hint">עמותה / איגוד (מלכ"ר): מפיקים קבלות ולא חשבוניות מס, אין מע"מ ואין מקדמות, מע"מ על הוצאות לא מקוזז, ובשכר מחושב מס שכר 7.5%. נפתחים סעיפי הכנסה של עמותת ספורט (דמי חבר, רישום, קורסים, תחרויות, תמיכות, תרומות).</p>
  </form>`;
}
function newCompanyModal() {
  modal('חברה חדשה', companyForm() + `<p class="hint">ייפתח אוטומטית מבנה חשבונות מלא. אפשר אחר כך לייבא את כל ההיסטוריה מקובץ מבנה אחיד של מנהל החשבונות.</p>
    <div class="actions"><button class="primary" id="save">שמור</button><button data-close>ביטול</button></div>`, {
    onOpen: (m, close) => $('#save', m).onclick = async () => {
      const f = $('#cf', m); if (!f.reportValidity()) return;
      try { const r = await post('/api/companies', formData(f)); state.cid = r.id; localStorage.setItem('cid', r.id); await loadCompanies(); await loadAccounts(); close(); location.hash = '#/settings'; render(); toast('החברה נוצרה'); } catch (ex) { fail(ex); }
    }
  });
}
window.newCompanyModal = newCompanyModal;

// ---------- לוח בקרה ----------
// חשבוניות ישראל: הרשאה שעומדת לפוג, וחשבוניות שלא קיבלו מספר הקצאה
function itaAlerts(d) {
  const a = (d.ita || []).map(x => `<div class="alert ${x.expired ? 'bad' : 'warn'}">🧾 ${e(x.name)}: ההרשאה ברשות המסים ${x.expired ? 'פגה' : `פגה בעוד ${x.days_left} ימים`} — בלי חיבור לא יתקבלו מספרי הקצאה. <a data-go="${x.company_id}" data-r="settings">לחיבור מחדש ←</a></div>`);
  const m = (d.allocMissing || []);
  if (m.length) a.push(`<div class="alert bad">🧾 ${m.length === 1 ? 'חשבונית אחת לא קיבלה' : `${m.length} חשבוניות לא קיבלו`} מספר הקצאה מרשות המסים${m[0].alloc_error ? ` (${e(m[0].alloc_error)})` : ''}. בלי המספר הלקוח לא יוכל לקזז את המע"מ. <a href="#/sales">לחשבוניות ←</a></div>`);
  return a.join('');
}

// חשבונות לתשלום בשבועיים הקרובים (מרכז תשלומים)
function billsAlert(list) {
  if (!list || !list.length) return '';
  const late = list.filter(b => b.overdue);
  const sum = list.reduce((s, b) => s + (b.amount || 0), 0);
  return `<div class="alert ${late.length ? 'bad' : 'warn'}">🧾 ${list.length === 1 ? 'חשבון אחד לתשלום' : `${list.length} חשבונות לתשלום`} בשבועיים הקרובים${sum ? ` (${money(sum)})` : ''}${late.length ? ` — ${late.length} באיחור` : ''}. <a href="#/bills">למרכז התשלומים ←</a></div>`;
}

// גיבוי מחוץ לשרת: למנהל בלבד — אם לא מחובר או שלא הצליח יומיים
function backupAlert(b) {
  if (!b || !state.features?.oauth?.google) return '';
  if (!b.connected) return `<div class="alert warn">💾 הגיבוי נשמר רק על השרת עצמו. כדאי לחבר גיבוי יומי לגוגל דרייב — לחיצה אחת. <a href="#/settings?t=system">לחיבור ←</a></div>`;
  if (b.stale) return `<div class="alert bad">💾 הגיבוי לגוגל דרייב לא הצליח ביומיים האחרונים${b.last_err ? ': ' + e(b.last_err) : ''}. <a href="#/settings?t=system">לבדיקה ←</a></div>`;
  return '';
}

async function pageDashboard(el) {
  const d = await api('/api/dashboard');
  state._overdue = (await api('/api/deadlines?months=12')).filter(x => x.overdue).length;
  if (!d.companies.length) return pageWelcome(el);
  // ברירת מחדל: רק החברה שנבחרה. "כל החברות" — במתג (נשמר)
  let all = false; try { all = localStorage.getItem('dashAll') === '1'; } catch { }
  const multi = d.companies.length > 1; const cur = company() && company().id;
  if (multi && !all && cur) {
    d.companies = d.companies.filter(c => c.id === cur);
    d.arrangements = (d.arrangements || []).filter(p => p.company_id === cur); d.fixedReminders = (d.fixedReminders || []).filter(r => r.company_id === cur);
    d.deadlines = d.deadlines.filter(x => !x.company_id || x.company_id === cur);
  }
  const one = d.companies.length === 1; const coCol = (v) => one ? '' : `<td>${e(v)}</td>`; const coTh = one ? '' : '<th>חברה</th>';
  const ob = await onboardingCard();
  const noMail = state.user && !state.user.email ? `<div class="alert info row" id="mymail">🔑 כדי שתוכל לאפס סיסמה אם תשכח — רשום את המייל שלך: <input type="email" id="mymailv" dir="ltr" placeholder="name@gmail.com" style="max-width:260px"><button class="small primary" id="mymails">שמור</button></div>` : '';
  el.innerHTML = `<div class="row between"><h1>לוח בקרה${one ? ' · ' + e(d.companies[0].name) : ''}</h1>${multi ? `<div class="seg"><a class="${!all ? 'active' : ''}" data-scope="0">החברה הנבחרת</a><a class="${all ? 'active' : ''}" data-scope="1">כל החברות</a></div>` : ''}</div>${noMail}${backupAlert(d.backup)}${itaAlerts(d)}${billsAlert(d.bills)}${ob}
    <div class="grid ${one ? '' : 'c2'}">${d.companies.map(c => `<div class="card company-card">
      <div class="row between"><h2><a data-go="${c.id}" data-r="">${e(c.name)}</a></h2><span class="muted small">${e(c.vat_id || '')}</span></div>
      <div class="grid c3">
        <div class="stat">הכנסות מתחילת השנה<b>${money(c.income)}</b></div>
        <div class="stat">${c.entity_type === 'nonprofit' ? 'עודף (גירעון) מתחילת השנה' : 'רווח מתחילת השנה'}<b class="${c.profit < 0 ? 'neg' : ''}">${money(c.profit)}</b></div>
        ${c.entity_type === 'household' ? '<div class="stat">החזר מס<b style="font-size:15px"><a href="#/household">לבדיקה ←</a></b></div>' : c.entity_type === 'nonprofit' ? '<div class="stat">מעמד<b style="font-size:15px">עמותה (מלכ"ר) · ללא מע"מ</b></div>' : c.entity_type === 'exempt' && c.exempt ? `<div class="stat">מחזור השנה מול תקרת עוסק פטור<b class="${c.exempt.pct >= 90 ? 'neg' : ''}">${money(c.exempt.turnover)} · ${c.exempt.pct}%</b></div>` : `<div class="stat">מע"מ צפוי ${e(c.vatPeriod)}<b>${money(c.vatEstimate)}</b></div>`}
        <div class="stat">לקוחות חייבים<b>${money(c.receivable)}</b></div>
        <div class="stat">חוב לספקים<b>${money(c.payable)}</b></div>
        <div class="stat">עובדים פעילים<b>${c.employees}</b></div>
      </div>
      <div style="margin-top:12px">${c.banks.map(b => `<div class="bank-chip"><span>${b.kind === 'bank' ? '🏦' : '💳'} ${e(b.name)}</span>${money(b.kind === 'bank' ? b.balance : -b.balance)}</div>`).join('') || '<span class="muted small">אין חשבונות בנק. <a data-go="' + c.id + '" data-r="bank">הוסף</a></span>'}</div>
      ${c.pendingBank ? `<div class="alert warn" style="margin:10px 0 0">${c.pendingBank} תנועות בנק/אשראי מחכות לשיוך. <a data-go="${c.id}" data-r="bank">לשיוך ←</a></div>` : ''}
      ${c.car && c.car.atRisk ? `<div class="alert bad" style="margin:10px 0 0">הוצאות רכב של ${money(c.car.vehicleExp)} בשנת ${c.car.year}, ובתלושים אין שווי רכב. בלי שווי רשום, רשות המסים עלולה לראות בהן הוצאה עודפת ולדרוש מקדמה של 45% (עד כ-${money(c.car.advanceRisk)}). כדאי לשייך כל רכב לעובד ולמלא "שווי רכב חודשי" בכרטיס העובד. <a data-go="${c.id}" data-r="payroll">לעובדים ←</a></div>` : ''}
      ${!['nonprofit', 'household'].includes(c.entity_type) && !c.advance_rate && c.profit > 0 ? `<div class="alert bad" style="margin:10px 0 0">החברה ברווח אבל שיעור המקדמות הוא 0%. מצטבר חוב מס. <a data-go="${c.id}" data-r="settings">עדכן שיעור</a></div>` : ''}
    </div>`).join('')}</div>

    ${d.fixedReminders && d.fixedReminders.length ? `<div class="card"><h2>📅 חידושים ותזכורות — רכבים, ביטוחים, חוזים</h2><table><tr><th>מועד</th>${coTh}<th>מה</th><th></th></tr>
      ${d.fixedReminders.map(r => `<tr><td class="${r.overdue || r.alert ? 'neg' : ''}">${r.alert ? '⚠' : fmtDate(r.due_date) + (r.overdue ? ' — עבר!' : '')}</td>${coCol(r.company)}<td>${e(r.label)}</td>
        <td>${r.id ? `<button class="small" data-renew="${r.id}" data-rc="${r.company_id}">חודש ✓</button>` : `<a class="small" href="#/assets?k=vehicle" data-go-co="${r.company_id}">לטפל ←</a>`}</td></tr>`).join('')}</table><div class="small" style="margin-top:8px"><a href="#/assets">לכל הנכסים וההתחייבויות ←</a></div></div>` : ''}
    ${d.arrangements && d.arrangements.length ? `<div class="card"><h2>🤝 הסדרים — תשלומים ב-30 הימים הקרובים</h2><table><tr><th>מועד</th>${coTh}<th>מה</th><th>סכום</th><th></th></tr>
      ${d.arrangements.map(p => `<tr><td class="${p.overdue ? 'neg' : ''}">${fmtDate(p.due_date)}${p.overdue ? ' — באיחור!' : ''}</td>${coCol(p.company)}<td>${e(p.label)}</td><td>${money(p.amount)}</td>
        <td><button class="small" data-arrpaid="${p.id}" data-arrc="${p.company_id}">שולם ✓</button></td></tr>`).join('')}</table><div class="small" style="margin-top:8px"><a href="#/arrangements">לכל ההסדרים ←</a></div></div>` : ''}
    ${d.deadlines.length ? `<div class="card"><h2>⏰ דיווחים קרובים ובאיחור</h2>${deadlineTable(d.deadlines.slice(0, 12))}<div class="small" style="margin-top:8px"><a href="#/todo">לכל המועדים ←</a></div></div>` : `<div class="alert ok">אין דיווחים פתוחים בשלושת השבועות הקרובים.</div>`}
`;
  bindOnboardingCard(el);
  $$('[data-scope]', el).forEach(a => a.onclick = () => { try { localStorage.setItem('dashAll', a.dataset.scope); } catch { } render(); });
  state._navDots = { tax: (d.arrangements || []).some(p => p.overdue) || d.deadlines.some(x => x.overdue), spend: (d.fixedReminders || []).some(r => r.overdue || r.alert) };
  for (const [g, on] of Object.entries(state._navDots)) { const h = document.querySelector(`.ngroup[data-g="${g}"]:not(.open) .nghead`); if (on && h && !h.querySelector('.ndot')) h.querySelector('.ncaret').insertAdjacentHTML('beforebegin', '<i class="ndot" title="יש משהו דחוף"></i>'); }
  $$('[data-renew]', el).forEach(b => b.onclick = async () => { const nd = prompt('חודש! מה התאריך הבא? (ריק = עוד שנה)', ''); if (nd === null) return; try { const r = await post(`/api/c/${b.dataset.rc}/asset-items/${b.dataset.renew}/renew`, { next_date: nd || undefined }); toast('המועד הבא: ' + fmtDate(r.next_date)); render(); } catch (ex) { fail(ex); } });
  $$('[data-go-co]', el).forEach(a => a.onclick = () => { state.cid = Number(a.dataset.goCo); localStorage.setItem('cid', state.cid); });
  $$('[data-arrpaid]', el).forEach(b => b.onclick = async () => { try { await post(`/api/c/${b.dataset.arrc}/arrangement-payments/${b.dataset.arrpaid}/paid`, {}); toast('סומן כשולם'); render(); } catch (ex) { fail(ex); } });
  if ($('#mymails', el)) $('#mymails', el).onclick = async () => { try { await put('/api/me/email', { email: $('#mymailv', el).value }); state.user.email = $('#mymailv', el).value; $('#mymail', el).remove(); toast('נשמר'); } catch (ex) { fail(ex); } };
  $$('[data-go]', el).forEach(a => a.onclick = async () => { state.cid = Number(a.dataset.go); localStorage.setItem('cid', state.cid); await loadAccounts(); location.hash = '#/' + a.dataset.r; render(); });
  bindDeadlineButtons(el);
  // מכתבים מרשויות + בדיקה חודשית של מצב החשבון ברשויות
  try {
    const a = await api('/api/authority');
    const urg = a.urgent, due = a.checks.filter(c => !c.done && (!cur || all || c.id === cur));
    if (urg.length || due.length) {
      const box = document.createElement('div'); box.className = 'card'; box.style.cssText = 'margin-bottom:14px;border:2px solid var(--bad)'; box.dataset.alerts = '1';
      box.innerHTML = `${urg.length ? `<div><b>🚨 מכתבים מרשויות בתיבת הקליטה</b></div>${urg.map(u => `<div class="small" style="margin-top:4px">${e(u.urgent)} · ${e(u.company_name || 'לא ברור לאיזו חברה')} · ${fmtDate((u.received_at || '').slice(0, 10))} · <a href="#/inbox">לפתוח</a></div>`).join('')}` : ''}
        ${due.length ? `<div style="margin-top:${urg.length ? 10 : 0}px"><b>🏛 בדיקת מצב חשבון ברשויות — ${e(a.period)}</b> <span class="muted small">מע"מ, מס הכנסה, ביטוח לאומי: האם יש חוב, קביעה, דוח שלא הוגש או עיקול? (באזור האישי ברשות המסים / אצל רו"ח)</span></div>
          ${due.map(c => `<div class="row small" style="margin-top:6px;gap:8px">${c.status === 'debt' ? '🔴' : '⚪'} <b>${e(c.name)}</b>${c.status === 'debt' ? ` — יש חוב: ${e(c.note || '')} (${e(c.checked_by || '')})` : ' — עוד לא נבדק החודש'}
            <button class="small" data-ack-ok="${c.id}">✔ נבדק, אין חוב</button><button class="small" data-ack-debt="${c.id}">יש חוב</button></div>`).join('')}` : ''}`;
      const h1 = el.querySelector('.row.between'); if (h1) h1.after(box); else el.prepend(box);
      $$('[data-ack-ok]', box).forEach(b => b.onclick = async () => { try { await post(`/api/c/${b.dataset.ackOk}/authority-check`, { status: 'ok' }); toast('נרשם'); render(); } catch (ex) { fail(ex); } });
      $$('[data-ack-debt]', box).forEach(b => b.onclick = async () => { const note = prompt('מה החוב, באיזו רשות, ומי מטפל?'); if (!note) return; try { await post(`/api/c/${b.dataset.ackDebt}/authority-check`, { status: 'debt', note }); toast('נרשם — יישאר אדום עד שיסומן "אין חוב"'); render(); } catch (ex) { fail(ex); } });
    }
  } catch { }
  // סיכום השבוע: מה נכנס, מה נרשם לבד ומה מחכה
  try {
    const w = await api('/api/weekly');
    const rows = w.rows.filter(r => !cur || all || r.id === cur);
    const t = rows.reduce((a, r) => { for (const k of ['received', 'recorded', 'auto', 'matched', 'waiting', 'ready', 'missing', 'review']) a[k] = (a[k] || 0) + r[k]; return a; }, {});
    const box = document.createElement('div'); box.className = 'card'; box.style.marginBottom = '14px';
    box.innerHTML = `<div class="row between"><b>📅 השבוע</b><span class="small"><a id="wksend">שלח לי עכשיו במייל</a>${state.user?.role === 'admin' ? ` · <label><input type="checkbox" id="wkon" ${w.on ? 'checked' : ''}> מייל אוטומטי ביום ראשון</label>` : ''}</span></div>
      <div class="small" style="margin-top:6px">נכנסו <b>${t.received || 0}</b> מסמכים · נרשמו <b>${t.recorded || 0}</b>${t.auto ? ` (מתוכם <b>${t.auto}</b> לבד)` : ''}${t.matched ? ` · <b>${t.matched}</b> תשלומים בבנק הותאמו לבד` : ''}</div>
      <div class="row small" style="margin-top:6px;gap:14px">${t.waiting ? `<a href="#/inbox">📥 ${t.waiting} בתיבת הקליטה${t.ready ? ` (${t.ready} מוכנים)` : ''}</a>` : ''}${t.missing ? `<a href="#/missing">🧾 ${t.missing} תשלומים בלי חשבונית</a>` : ''}${t.review ? `<a href="#/review">🔎 ${t.review} לבדיקת רו״ח</a>` : ''}${!t.waiting && !t.missing && !t.review ? 'אין מה לעשות 🎉' : ''}</div>`;
    const h1 = el.querySelector('[data-alerts]') || el.querySelector('.row.between'); if (h1) h1.after(box); else el.prepend(box);
    $('#wksend', box).onclick = async () => { try { const r = await post('/api/weekly/send', {}); toast(`נשלח ל-${w.email || 'המייל שלך'}`); } catch (ex) { fail(ex); } };
    if ($('#wkon', box)) $('#wkon', box).onchange = async (ev) => { try { await put('/api/weekly', { on: ev.target.checked }); toast(ev.target.checked ? 'יישלח כל יום ראשון בבוקר' : 'המייל השבועי כובה'); } catch (ex) { fail(ex); } };
  } catch { }
}

function deadlineTable(list) {
  if (!list.length) return '<div class="empty">אין</div>';
  return `<div class="table-wrap"><table><tr><th>מועד</th><th>חברה</th><th>מה</th><th>תקופה</th><th>סכום</th><th>מצב</th><th></th></tr>
    ${list.map(d => `<tr><td>${fmtDate(d.due_date)}</td><td>${e(d.company)}</td><td>${e(d.kind_label)}</td><td>${e(d.period_label)}</td>
      <td>${d.amount != null ? money(d.amount) : ''}${d.late && d.late.cost ? `<div class="small" style="color:#b91c1c">ריבית איחור משוערת: ${money(d.late.cost)} (${d.late.days} ימים) · עוד ${money(d.late.perMonth)} כל חודש</div>` : ''}</td>
      <td>${d.status === 'paid' ? '<span class="pill ok">שולם</span>' : d.status === 'filed' ? '<span class="pill info">דווח</span>' : d.overdue ? `<span class="pill bad">באיחור ${-d.days_left} ימים</span>` : d.days_left == null ? '<span class="pill">ללא מועד</span>' : `<span class="pill warn">${d.days_left === 0 ? 'היום' : `עוד ${d.days_left} ימים`}</span>`}</td>
      <td class="row">${d.kind === 'reminder' ? `<button class="small" data-rem="${d.reminder_id}">בוצע</button>` :
        d.status !== 'paid' ? `${['vat', 'advance'].includes(d.kind) && d.status === 'open' ? `<button class="small" data-open-vat="${d.company_id}" data-period="${d.period}">פתח דוח</button>` : ''}
        ${d.status === 'open' && d.kind === 'withholding' ? `<button class="small" data-open-pay="${d.company_id}" data-period="${d.period}">פתח שכר</button>` : ''}
        <button class="small" data-mark="${d.company_id}|${d.kind}|${d.period}|${d.status === 'open' ? 'filed' : 'paid'}">${d.status === 'open' ? 'סמן שדווח' : 'סמן ששולם'}</button>` : ''}</td></tr>`).join('')}</table></div>`;
}
function bindDeadlineButtons(el) {
  $$('[data-mark]', el).forEach(b => b.onclick = async () => {
    const [c, kind, period, status] = b.dataset.mark.split('|');
    const conf = status === 'filed' ? prompt('מספר אישור הגשה (לא חובה):', '') : null;
    if (conf === null && status === 'filed') return;
    try { await post(`/api/c/${c}/filings/status`, { kind, period, status, confirmation: conf || undefined }); toast('עודכן'); render(); } catch (ex) { fail(ex); }
  });
  $$('[data-rem]', el).forEach(b => b.onclick = async () => { await post(`/api/reminders/${b.dataset.rem}/done`); render(); });
  $$('[data-open-vat]', el).forEach(b => b.onclick = async () => { state.cid = Number(b.dataset.openVat); localStorage.setItem('cid', state.cid); await loadAccounts(); location.hash = `#/vat?p=${b.dataset.period}`; });
  $$('[data-open-pay]', el).forEach(b => b.onclick = async () => { state.cid = Number(b.dataset.openPay); localStorage.setItem('cid', state.cid); await loadAccounts(); location.hash = `#/payroll?p=${b.dataset.period}`; });
}
const qp = (k) => new URLSearchParams(location.hash.split('?')[1] || '').get(k);

// ---------- מה צריך לעשות ----------
async function pageTodo(el) {
  const list = await api('/api/deadlines?months=12');
  state._overdue = list.filter(x => x.overdue).length;
  const open = list.filter(d => d.status === 'open'), done = list.filter(d => d.status !== 'open');
  el.innerHTML = `<div class="row between"><h1>מה צריך לעשות</h1><button class="primary" id="add-rem">+ תזכורת</button></div>
    <div class="alert info">המועדים לפי דיווח מקוון: מע"מ ומקדמות עד ה־19 בחודש, ניכויים וביטוח לאומי (102) עד ה־15. רשות המסים דוחה לפעמים מועדים — כדאי לבדוק באתר שלה לפני חגים.</div>
    <div id="todo-extra"></div>
    <div class="card"><h2>פתוח (${open.length})</h2>${deadlineTable(open)}</div>
    <div class="card"><details><summary>הושלם (${done.length})</summary>${deadlineTable(done)}</details></div>`;
  bindDeadlineButtons(el);
  // חשבונות לתשלום + תזכורת רבעונית "מי חייב למי" (בחודש הראשון של כל רבעון)
  try {
    const b = (await api('/api/bills')).list.filter(x => x.overdue || (x.days_left != null && x.days_left <= 14));
    const t = today(); const firstMonth = (Number(t.slice(5, 7)) - 1) % 3 === 0;
    const hasOwners = state.companies.length > 1;
    $('#todo-extra', el).innerHTML = (b.length ? billsAlert(b) : '') + (firstMonth && hasOwners ? `<div class="alert info">📄 רבעון חדש התחיל — כדאי לעבור על דוח "מי חייב למי" של הרבעון שעבר (הלוואות בעלים, כרטיסים, העברות בין החברות). <a href="#/related">לדוח ←</a></div>` : '');
  } catch { }
  $('#add-rem').onclick = () => modal('תזכורת חדשה', `<form class="form" id="rf">
      <label class="f full">מה צריך לעשות<input name="title" required placeholder="למשל: לענות לשומה בהתכתבות על הוצאות עודפות"></label>
      <label class="f">עד מתי<input type="date" name="due_date" required></label>
      <label class="f">חברה<select name="company_id"><option value="">כללי</option>${state.companies.map(c => `<option value="${c.id}" ${c.id === state.cid ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
      <label class="f full">הערות<input name="notes"></label></form>
      <div class="actions"><button class="primary" id="s">שמור</button><button data-close>ביטול</button></div>`, {
    onOpen: (m, close) => $('#s', m).onclick = async () => { const f = $('#rf', m); if (!f.reportValidity()) return; await post('/api/reminders', formData(f)); close(); render(); }
  });
}

// ---------- מסמכים ----------
const KIND_LABEL = { sale_invoice: 'חשבונית מס', sale_invoice_receipt: 'חשבונית מס קבלה', sale_receipt: 'קבלה', sale_credit: 'חשבונית זיכוי', purchase_invoice: 'חשבונית ספק', purchase_credit: 'זיכוי מספק' };
async function pageDocs(el, side) {
  const q = qp('q') || '';
  const [docs, open] = await Promise.all([api(C(`/documents?side=${side}&q=${encodeURIComponent(q)}`)), api(C(`/reports/open?side=${side}`))]);
  const sale = side === 'sale';
  el.innerHTML = `<div class="row between"><h1>${sale ? (noVat() ? 'הכנסות וקבלות' : 'הכנסות וחשבוניות') : 'הוצאות'} · ${e(company().name)}</h1>
    <div class="row">${sale ? (noVat() ? `<button class="primary big" data-new="sale_receipt">+ קבלה</button>` : `<button class="primary" data-new="sale_invoice">+ חשבונית מס</button><button data-new="sale_invoice_receipt">+ חשבונית מס קבלה</button><button data-new="sale_receipt">+ קבלה</button><button data-new="sale_credit">+ זיכוי</button>`)
      : `<button class="primary big" data-new="purchase_invoice">+ קליטת חשבונית ספק</button><button data-new="purchase_credit">+ זיכוי מספק</button>`}</div></div>
    <div class="row" style="margin:-4px 0 12px">${sale ? `<a class="btn small" href="#/proposals">📝 ${isNP() ? 'דרישות תשלום' : 'הצעות מחיר ודרישות תשלום'}</a><a class="btn small" href="#/recurring">🔁 ${isNP() ? 'חיובים חוזרים' : 'חשבוניות חוזרות'}</a><button class="small" id="salesset">⚙ גבייה, תזכורות ורו"ח</button>`
      : `<a class="btn small" href="#/payables">💸 תשלומים לספקים</a>`}</div>
    ${open.length ? `<div class="card"><h2>${sale ? 'לקוחות עם יתרה פתוחה' : 'ספקים שעוד לא שולמו'}</h2><div class="row">${open.slice(0, 8).map(o => `<span class="pill ${sale ? 'warn' : 'info'}">${e(o.contact_name || '—')}: ${money(o.open)}</span>`).join('')}</div></div>` : ''}
    <div class="card"><div class="row" style="margin-bottom:10px"><input id="q" placeholder="חיפוש לפי שם, מספר או תיאור" value="${e(q)}" style="width:300px"><button id="qs">חפש</button></div>
    ${docs.length ? `<div class="table-wrap"><table><tr><th>תאריך</th><th>סוג</th><th>מספר</th><th>${sale ? (isNP() ? 'משלם' : 'לקוח') : 'ספק'}</th><th>תיאור</th><th>לפני מע"מ</th><th>מע"מ</th><th>סה"כ</th><th>מצב</th></tr>
      ${docs.map(d => `<tr class="click" data-id="${d.id}"><td>${fmtDate(d.date)}</td><td>${e(d.kind_label)}</td><td>${e(d.number || '')}</td><td>${e(d.contact_name || '')}</td><td class="small">${e(d.description || '')}${d.project ? ` <span class="pill">${e(d.project)}</span>` : ''}</td>
        <td>${money(d.net)}</td><td>${money(d.vat)}</td><td>${money(d.total)}${d.currency && d.currency !== 'ILS' ? `<div class="small muted" dir="ltr">${(d.total_fx / 100).toLocaleString('he-IL', { minimumFractionDigits: 2 })} ${e(d.currency)} × ${d.fx_rate}</div>` : ''}</td>
        <td>${d.status === 'cancelled' ? '<span class="pill bad">מבוטל</span>' : d.status === 'paid' ? '<span class="pill ok">שולם</span>' : ['sale_invoice', 'purchase_invoice'].includes(d.kind) ? (d.due_date && d.due_date < today() ? `<span class="pill bad">באיחור מ-${fmtDate(d.due_date)}</span>` : `<span class="pill warn">פתוח${d.due_date ? ' עד ' + fmtDate(d.due_date) : ''} ${d.paid_amount ? '(שולם חלקית)' : ''}</span>`) : ''}${d.sent_at ? ' <span title="נשלח ללקוח">📤</span>' : ''}
        ${d.kind.startsWith('sale_invoice') && d.net > 500000 && !d.allocation_number ? '<span class="pill bad">חסר מספר הקצאה?</span>' : ''}${d.file_name ? ' 📎' : ''}</td></tr>`).join('')}</table></div>`
      : `<div class="empty">אין עדיין מסמכים.${sale ? '' : ' לחץ "קליטת חשבונית ספק" כדי להתחיל.'}</div>`}</div>`;
  $$('[data-new]', el).forEach(b => b.onclick = () => (b.dataset.new.startsWith('sale') ? saleDocModal : purchaseDocModal)(b.dataset.new));
  if ($('#salesset', el)) $('#salesset', el).onclick = salesSettingsModal;
  $$('tr[data-id]', el).forEach(tr => tr.onclick = () => viewDoc(Number(tr.dataset.id)));
  const go = () => { location.hash = `#/${sale ? 'sales' : 'expenses'}?q=${encodeURIComponent($('#q').value)}`; };
  $('#qs').onclick = go; $('#q').onkeydown = (ev) => { if (ev.key === 'Enter') go(); };
}

// סניף / קבוצה (עמותה) — שדה עם השלמה מהסניפים שכבר נרשמו
async function projectField() {
  if (!isNP()) return '';
  const list = await api(C('/projects')).catch(() => []);
  return `<label class="f">סניף / קבוצה<input name="project" list="projects" autocomplete="off" placeholder="למשל: סניף חיפה, נבחרת נוער"><datalist id="projects">${list.map(p => `<option value="${e(p)}">`).join('')}</datalist></label>`;
}
const NP_INCOME_CODES = ['4200', '4210', '4220', '4230', '4300', '4310', '4400', '4000', '4900'];
async function contactsDatalist(kind) {
  const list = await api(C('/contacts'));
  return `<datalist id="contacts">${list.filter(c => kind === 'any' || c.kind === kind || c.kind === 'both').map(c => `<option value="${e(c.name)}">`).join('')}</datalist>`;
}

async function saleDocModal(kind, pre = {}) {
  const [{ next }, dl, banks, openInv, custs] = await Promise.all([api(C(`/documents/next-number/${kind}`)), contactsDatalist('customer'), api(C('/bank-accounts')), kind === 'sale_receipt' ? api(C('/documents?kind=sale_invoice&status=open')) : [], api(C('/contacts')).catch(() => [])]);
  const isReceipt = kind === 'sale_receipt', hasPayment = kind === 'sale_invoice_receipt' || isReceipt;
  const np = isNP(); const pf = await projectField();
  // פריטים מהמחירון: הצעה בשורת החשבונית, ומילוי המחיר בבחירה
  const items = isReceipt ? [] : (state._items && state._items.cid === state.cid ? state._items.list : (state._items = { cid: state.cid, list: await api(C('/items')).catch(() => []) }).list);
  const idl = items.length ? `<datalist id="itemsdl">${items.map(i => `<option value="${e(i.name)}">${i.sku ? e(i.sku) + ' · ' : ''}${(i.price / 100).toLocaleString('he-IL')} ₪</option>`).join('')}</datalist>` : '';
  modal(`${KIND_LABEL[kind]} מספר ${next}`, `<form id="df">${dl}${idl}
    <div class="form c3">
      ${pre.invoice_id ? `<input type="hidden" name="invoice_id" value="${pre.invoice_id}">` : ''}
      <label class="f">${np ? 'שם המשלם (הורה / ספורטאי / גוף)' : 'לקוח'}<input name="contact_name" list="contacts" required autocomplete="off" value="${e(pre.contact_name || '')}"></label>
      <label class="f">${np ? 'ת.ז / ח.פ (לא חובה)' : 'ח.פ / ע.מ של הלקוח'}<input name="contact_tax_id" value="${e(pre.contact_tax_id || '')}"></label>
      <label class="f">תאריך<input type="date" name="date" value="${today()}" required></label>
    </div>
    ${isReceipt ? `<div class="form c3" style="margin-top:12px"><label class="f">סכום שהתקבל (₪)<input name="total" type="number" step="0.01" required></label>
      ${np ? `<label class="f">סוג ההכנסה<select name="account_id" required>${accountOptions(state.accounts.find(a => a.code === '4200')?.id, a => a.type === 'income' && NP_INCOME_CODES.includes(a.code))}</select></label>${pf}` : ''}
      ${openInv.length ? `<label class="f">על חשבון חשבונית<select name="invoice_id"><option value="">—</option>${openInv.map(d => `<option value="${d.id}">${e(d.number)} · ${e(d.contact_name)} · ${money(d.total - d.paid_amount, { plain: true })}</option>`).join('')}</select></label>` : ''}</div>`
      : `<table class="lines" style="margin-top:14px"><tr><th style="width:55%">פירוט</th><th>כמות</th><th>מחיר ליחידה (לפני מע"מ)</th><th>סה"כ</th><th></th></tr><tbody id="lines"></tbody></table>
      <button type="button" class="small" id="addl" style="margin-top:6px">+ שורה</button>`}
    <div class="form c3" style="margin-top:14px">
      ${!isReceipt ? `<label class="chk"><input type="checkbox" name="vat_exempt" value="1"> ללא מע"מ (ייצוא / פטור)</label>` : ''}
      ${hasPayment && !np ? `<label class="f">נוכה במקור (₪)<input name="wht" type="number" step="0.01" min="0" placeholder="0"><span class="hint" id="whthint"></span></label>` : ''}
      ${hasPayment ? `<label class="f">אמצעי תשלום<select name="payment_method"><option value="transfer">העברה בנקאית</option><option value="check">המחאה</option><option value="cash">מזומן</option><option value="credit">כרטיס אשראי</option></select></label>
        <label class="f">לחשבון בנק<select name="bank_account_id">${banks.filter(b => b.kind === 'bank').map(b => `<option value="${b.id}">${e(b.name)}</option>`).join('') || '<option value="">בנק כללי</option>'}</select></label>` : ''}
      ${!isReceipt && kind !== 'sale_credit' ? `<label class="f">מספר הקצאה (חשבוניות ישראל)<input name="allocation_number" placeholder="9 ספרות"></label>` : ''}
      <label class="f full">הערה על המסמך<input name="description"></label>
    </div>
    ${!isReceipt ? `<div class="row" style="justify-content:flex-end;margin-top:10px"><div id="totals" class="small"></div></div>` : ''}
    <div id="alloc-hint"></div>
    ${pre.invoice_id ? `<div class="alert info">זיכוי לחשבונית ${e(pre.invoice_number || '')}. הזיכוי ייסגר מול החשבונית — אפשר להקטין סכומים לזיכוי חלקי.</div>` : ''}
    </form>
    <div class="actions"><button class="primary" id="save">הפק ${KIND_LABEL[kind]}</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const addLine = () => {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td><input name="ld" required${items.length ? ' list="itemsdl"' : ''}></td><td><input name="lq" type="number" step="0.01" value="1"></td><td><input name="lp" type="number" step="0.01" required></td><td class="num lt"></td><td><button type="button" class="small x">×</button></td>`;
        $('.x', tr).onclick = () => { tr.remove(); recalc(); };
        if (items.length) $('[name=ld]', tr).addEventListener('change', (ev) => { const it = items.find(i => i.name === ev.target.value.trim()); if (it && it.price && !$('[name=lp]', tr).value) { $('[name=lp]', tr).value = it.price / 100; recalc(); } });
        $('#lines', m).appendChild(tr); $$('input', tr).forEach(i => i.oninput = recalc);
      };
      const recalc = () => {
        if (isReceipt) return;
        let net = 0;
        $$('#lines tr', m).forEach(tr => { const t = Number($('[name=lq]', tr).value || 0) * Number($('[name=lp]', tr).value || 0); net += t; $('.lt', tr).textContent = t.toLocaleString('he-IL', { minimumFractionDigits: 2 }); });
        const exempt = $('[name=vat_exempt]', m).checked; const vat = exempt ? 0 : Math.round(net * 18) / 100;
        $('#totals', m).innerHTML = `לפני מע"מ: <b>${net.toLocaleString('he-IL', { minimumFractionDigits: 2 })}</b> · מע"מ 18%: <b>${vat.toLocaleString('he-IL', { minimumFractionDigits: 2 })}</b> · <span style="font-size:17px">סה"כ: <b>${(net + vat).toLocaleString('he-IL', { minimumFractionDigits: 2 })} ₪</b></span>`;
        $('#alloc-hint', m).innerHTML = kind !== 'sale_credit' && !exempt && net > 5000 && !($('[name=allocation_number]', m) || {}).value ? `<div class="alert warn">מעל 5,000 ₪ לפני מע"מ: אם הלקוח עוסק מורשה, הוא צריך מספר הקצאה כדי לקזז את המע"מ. מבקשים אותו באזור האישי באתר רשות המסים ("בקשה למספר הקצאה") ומדביקים כאן. אפשר להוסיף גם אחרי ההפקה.</div>` : '';
      };
      if (!isReceipt) { $('#addl', m).onclick = addLine;
        if (pre.lines && pre.lines.length) { for (const l of pre.lines) { addLine(); const tr = $$('#lines tr', m).at(-1); $('[name=ld]', tr).value = l.description || ''; $('[name=lq]', tr).value = l.quantity || 1; $('[name=lp]', tr).value = (l.unit_price || 0) / 100; } if (pre.vat_exempt) $('[name=vat_exempt]', m).checked = true; recalc(); }
        else addLine();
        $('[name=vat_exempt]', m).onchange = recalc; if ($('[name=allocation_number]', m)) $('[name=allocation_number]', m).oninput = recalc; }
      // ניכוי במקור: לפי השיעור שנשמר בכרטיס הלקוח, על הסכום שלפני מע"מ
      const wf = $('[name=wht]', m);
      if (wf) { const calc = () => { const c = custs.find(x => x.name === $('[name=contact_name]', m).value.trim()); const rate = c && Number(c.wht_rate);
          let gross = isReceipt ? Number($('[name=total]', m).value || 0) : $$('#lines tr', m).reduce((s2, tr) => s2 + Number($('[name=lq]', tr).value || 0) * Number($('[name=lp]', tr).value || 0), 0) * ($('[name=vat_exempt]', m)?.checked ? 1 : 1.18);
          const exempt = $('[name=vat_exempt]', m)?.checked; const before = isReceipt ? gross / 1.18 : gross / (exempt ? 1 : 1.18);
          if (rate) { if (!wf.dataset.touched) wf.value = (Math.round(before * rate) / 100).toFixed(2); $('#whthint', m).textContent = `הלקוח מנכה ${rate}% (מהסכום לפני מע"מ). לבנק נכנס: ${(gross - Number(wf.value || 0)).toLocaleString('he-IL', { minimumFractionDigits: 2 })} ₪`; }
          else $('#whthint', m).textContent = 'אם הלקוח ניכה מס במקור — רושמים כאן כמה. הסכום מקוזז מהמקדמות.'; };
        wf.oninput = () => { wf.dataset.touched = 1; calc(); }; m.addEventListener('input', (ev) => { if (ev.target !== wf) calc(); }); calc(); }
      $('#save', m).onclick = async () => {
        const f = $('#df', m); if (!f.reportValidity()) return;
        const d = formData(f); d.kind = kind;
        if (!isReceipt) d.lines = $$('#lines tr', m).map(tr => ({ description: $('[name=ld]', tr).value, quantity: $('[name=lq]', tr).value, unit_price: $('[name=lp]', tr).value }));
        if (!d.vat_exempt) delete d.vat_exempt;
        try { const r = await post(C('/documents'), d); close(); r.warnings.forEach(w => toast(w)); toast(`${KIND_LABEL[kind]} הופקה`); await viewDoc(r.id); render(); } catch (ex) { fail(ex); }
      };
    }
  });
}

const VAT_DED = [[100, 'מלא (100%)'], [66.67, 'רכב פרטי — הוצאות שוטפות / טלפון (2/3)'], [25, 'רבע (25%)'], [0, 'ללא קיזוז (כיבוד, מתנות, חו"ל)']];
async function purchaseDocModal(kind) {
  const dl = await contactsDatalist('supplier'); const np = isNP(); const pf = await projectField();
  const commonCodes = ['7300', '7310', '7320', '7330', '7340', '7350', '5000', '5100', '5200', '7000', '7010', '7020', '7030', '7040', '7050', '7060', '7070', '7080', '7090', '7100', '7110', '7120', '7190', '8000', '1500', '9000'];
  modal(KIND_LABEL[kind], `<form id="pf" class="form c3">${dl}
      <label class="f">ספק<input name="contact_name" list="contacts" required autocomplete="off"></label>
      <label class="f">ח.פ / ע.מ של הספק<input name="contact_tax_id"></label>
      <label class="f">תאריך החשבונית<input type="date" name="date" value="${today()}" required></label>
      <label class="f">מספר החשבונית אצל הספק<input name="number"></label>
      <label class="f">סכום כולל מע"מ (₪)<input name="total" type="number" step="0.01" required></label>
      <label class="f">מתוכו מע"מ (ריק = 18% אוטומטי)<input name="vat" type="number" step="0.01"></label>
      <label class="f full">סוג ההוצאה<select name="account_id" required>${accountOptions(null, a => ['cogs', 'expense', 'finance', 'other'].includes(a.type) || commonCodes.includes(a.code) || a.role === 'fixed_assets')}</select></label>
      ${np ? `<input type="hidden" name="vat_deductible_pct" value="0">${pf}<div class="hint">עמותה לא מקזזת מע"מ — כל הסכום נרשם כהוצאה.</div>` : `<label class="f">כמה מהמע"מ מקזזים<select name="vat_deductible_pct">${VAT_DED.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select></label>
      <label class="chk"><input type="checkbox" name="is_asset" value="1"> ציוד / רכוש קבוע (תשומות ציוד)</label>`}
      <label class="f">מספר הקצאה (אם מעל 5,000 ₪)<input name="allocation_number"></label>
      <label class="f full">תיאור<input name="description" placeholder="למשל: חומרי אלומיניום לפרויקט נתב&quot;ג"></label>
      <label class="f full">צילום / PDF של החשבונית<input type="file" name="file" accept=".pdf,image/*"></label>
      ${state.features && state.features.ai ? '<div class="full"><button type="button" id="ai" class="small">✨ קרא את החשבונית ומלא אוטומטית</button> <span class="hint">בחר קודם קובץ</span></div>' : ''}
      <div class="full hint" id="vat-hint"></div>
    </form><div class="actions"><button class="primary" id="save">שמור</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const f = $('#pf', m);
      const hint = () => {
        const t = Number(f.total.value || 0); const v = f.vat.value !== '' ? Number(f.vat.value) : Math.round(t * 18 / 118 * 100) / 100;
        const ded = Math.round(v * Number(f.vat_deductible_pct.value)) / 100;
        $('#vat-hint', m).textContent = t ? `לפני מע"מ: ${(t - v).toLocaleString('he-IL', { minimumFractionDigits: 2 })} ₪ · מע"מ: ${v.toLocaleString('he-IL', { minimumFractionDigits: 2 })} ₪ · יקוזז: ${ded.toLocaleString('he-IL', { minimumFractionDigits: 2 })} ₪` : '';
      };
      ['total', 'vat', 'vat_deductible_pct'].forEach(n => f[n].oninput = hint);
      f.contact_name.onchange = async () => { // זכירת סוג ההוצאה הקודם של הספק
        const prev = (await api(C(`/documents?side=purchase&q=${encodeURIComponent(f.contact_name.value)}`)))[0];
        if (prev && prev.contact_name === f.contact_name.value) { f.account_id.value = prev.account_id; f.vat_deductible_pct.value = String(prev.vat_deductible_pct); hint(); }
      };
      if ($('#ai', m)) $('#ai', m).onclick = async () => {
        if (!f.file.files[0]) return toast('בחר קודם קובץ', true);
        const b = $('#ai', m); b.disabled = true; b.textContent = 'קורא…';
        try {
          const fd = new FormData(); fd.append('file', f.file.files[0]);
          const x = await api(C('/documents/extract'), { method: 'POST', body: fd });
          if (x.supplier_name) f.contact_name.value = x.supplier_name; if (x.supplier_tax_id) f.contact_tax_id.value = x.supplier_tax_id;
          if (x.invoice_number) f.number.value = x.invoice_number; if (x.date) f.date.value = x.date; if (x.total) f.total.value = x.total;
          if (x.vat != null) f.vat.value = x.vat; if (x.allocation_number) f.allocation_number.value = x.allocation_number; if (x.description) f.description.value = x.description;
          if (x.account_id) f.account_id.value = x.account_id; if (x.vat_deductible_pct != null) f.vat_deductible_pct.value = String(x.vat_deductible_pct);
          hint(); toast('מולא אוטומטית — בדוק לפני שמירה');
        } catch (ex) { fail(ex); } finally { b.disabled = false; b.textContent = '✨ קרא את החשבונית ומלא אוטומטית'; }
      };
      $('#save', m).onclick = async () => {
        if (!f.reportValidity()) return;
        const d = formData(f); delete d.file; d.kind = kind; if (!d.is_asset) delete d.is_asset; if (d.vat === '') delete d.vat;
        const fd = new FormData(); fd.append('payload', JSON.stringify(d)); if (f.file.files[0]) fd.append('file', f.file.files[0]);
        try { await api(C('/documents'), { method: 'POST', body: fd }); close(); toast('נקלט ונרשם'); render(); } catch (ex) { fail(ex); }
      };
    }
  });
}

async function viewDoc(id) {
  const d = await api(C(`/documents/${id}`));
  const sale = d.kind.startsWith('sale');
  const co = d.company;
  const body = sale ? `<div class="doc-print">
      ${d.credits && d.credits.length ? `<div class="alert info no-print">זוכתה: ${d.credits.map(c => `זיכוי ${e(c.number)} (${money(c.total)})`).join(', ')}</div>` : ''}
      ${d.status === 'cancelled' ? `<div class="alert bad" style="text-align:center;font-size:18px"><b>מבוטל</b>${d.cancel_reason ? ' · ' + e(d.cancel_reason) : ''}${d.cancelled_at ? ' · ' + fmtDate(d.cancelled_at.slice(0, 10)) : ''}</div>` : ''}
      <div class="hd"><div><div class="title">${e(d.kind_label)} ${e(d.number)}</div><div class="muted">מקור</div></div>
        <div style="text-align:left"><b>${e(co.name)}</b><br>${co.vat_id ? `ח.פ ${e(co.vat_id)}<br>` : ''}${e(co.address || '')}<br>${e(co.phone || '')} ${e(co.email || '')}</div></div>
      <div class="row between" style="margin-bottom:14px"><div>לכבוד: <b>${e(d.contact_name)}</b>${d.contact_tax_id ? ` · ח.פ ${e(d.contact_tax_id)}` : ''}</div><div>תאריך: ${fmtDate(d.date)}</div></div>
      ${d.allocation_number ? `<div style="margin-bottom:10px">מספר הקצאה: <b>${e(d.allocation_number)}</b></div>` : ''}
      ${d.donation && d.don_report ? `<div style="margin-bottom:10px;font-weight:bold;font-size:1.1em">פרטי התרומה דווחו לרשות המסים · מספר דיווח: ${e(d.don_report)}</div>` : ''}
      ${d.lines.length ? `<table><tr><th>פירוט</th><th>כמות</th><th>מחיר</th><th>סה"כ</th></tr>${d.lines.map(l => `<tr><td>${e(l.description)}</td><td class="num">${l.quantity}</td><td>${money(l.unit_price)}</td><td>${money(l.total)}</td></tr>`).join('')}</table>` : `<p>${e(d.description || 'תקבול')}</p>`}
      <div class="tot">${d.kind !== 'sale_receipt' ? `<div><span>סה"כ לפני מע"מ</span>${money(d.net)}</div><div><span>מע"מ ${d.vat_rate}%</span>${money(d.vat)}</div>` : ''}<div class="grand"><span>סה"כ ${d.kind === 'sale_credit' ? 'לזיכוי' : 'לתשלום'}</span>${money(d.total)}</div></div>
      ${d.wht ? `<p class="small">נוכה מס במקור: ${money(d.wht)} · התקבל בפועל: ${money(d.total - d.wht)}</p>` : ''}
      ${d.ref_doc_id && d.kind === 'sale_credit' ? `<p class="small">זיכוי לחשבונית ${e(d.ref_number || '')}</p>` : ''}
      ${d.payment_method ? `<p class="small">שולם ב${{ transfer: 'העברה בנקאית', check: 'המחאה', cash: 'מזומן', credit: 'כרטיס אשראי' }[d.payment_method] || ''}</p>` : ''}
      ${d.description && d.lines.length ? `<p class="small">${e(d.description)}</p>` : ''}
      <p class="hint" style="margin-top:30px">מסמך ממוחשב</p></div>`
    : `<div class="grid c3"><div class="stat">ספק<b style="direction:rtl">${e(d.contact_name)}</b></div><div class="stat">תאריך<b>${fmtDate(d.date)}</b></div><div class="stat">מספר<b>${e(d.number || '—')}</b></div>
      <div class="stat">לפני מע"מ<b>${money(d.net)}</b></div><div class="stat">מע"מ (${d.vat_deductible_pct}% מקוזז)<b>${money(d.vat)}</b></div><div class="stat">סה"כ<b>${money(d.total)}</b>${d.currency && d.currency !== 'ILS' ? `<div class="small muted" dir="ltr">${(d.total_fx / 100).toLocaleString('he-IL', { minimumFractionDigits: 2 })} ${e(d.currency)} × ${d.fx_rate}</div>` : ''}</div></div>
      <p>${e(d.description || '')}</p>${d.file_name ? `<p><a href="${C(`/documents/${d.id}/file`)}" target="_blank">📎 פתח את קובץ החשבונית</a></p>` : ''}
      <div class="row small no-print" id="dasset"></div>`;
  modal(d.kind_label, body + `<div class="actions no-print">${sale && d.status !== 'cancelled' ? '<button class="primary" id="dsend">📤 שלח ללקוח</button>' : ''}${sale ? '<button onclick="window.print()">🖨 הדפסה / PDF</button>' : ''}
    ${d.kind.startsWith('sale_invoice') ? `<button id="alloc" class="${!d.allocation_number && d.net > 500000 ? 'primary' : ''}">🧾 ${d.allocation_number ? 'מספר הקצאה' : 'בקשת מספר הקצאה'}</button>` : ''}
    ${d.kind === 'sale_receipt' && d.status !== 'cancelled' ? '<button class="danger" id="rcancel">ביטול קבלה</button>' : ''}
    ${['sale_invoice', 'sale_invoice_receipt'].includes(d.kind) && (d.credits || []).reduce((s2, c) => s2 + c.total, 0) < d.total ? '<button id="dcredit">↩ זכה חשבונית זו</button>' : ''}
    ${!sale && d.status !== 'cancelled' ? '<button class="danger" id="delete">ביטול המסמך</button>' : ''}<button data-close>סגור</button></div>`, {
    wide: true, onOpen: (m, close) => {
      if ($('#alloc', m)) $('#alloc', m).onclick = () => { close(); allocationModal(d); };
      if ($('#dsend', m)) $('#dsend', m).onclick = () => { close(); sendModal('documents', d.id); };
      if ($('#dasset', m)) api(C('/assets')).then(ax => { if (!ax.list.length) return; $('#dasset', m).innerHTML = `📁 שייך ל: <select id="dass"><option value="">—</option>${ax.list.map(a => `<option value="${a.id}" ${d.asset_id === a.id ? 'selected' : ''}>${ax.kinds[a.kind].icon} ${e(a.name)}</option>`).join('')}</select>`;
        $('#dass', m).onchange = async (ev) => { await post(C(`/documents/${d.id}/asset`), { asset_id: ev.target.value || null }); toast('שויך'); }; }).catch(() => { });
      if ($('#dcredit', m)) $('#dcredit', m).onclick = () => { close(); saleDocModal('sale_credit', { invoice_id: d.id, invoice_number: d.number, contact_name: d.contact_name, contact_tax_id: d.contact_tax_id, vat_exempt: !d.vat, lines: d.lines.length ? d.lines.map(l => ({ description: l.description, quantity: l.quantity, unit_price: l.unit_price })) : [{ description: d.description || `זיכוי לחשבונית ${d.number}`, quantity: 1, unit_price: d.net }] }); };
      if ($('#rcancel', m)) $('#rcancel', m).onclick = () => { close(); modal(`ביטול קבלה ${e(d.number)}`, `<p>הקבלה נשארת במספר שלה ומסומנת "מבוטל", ונרשמת פקודה הפוכה. ${d.ref_doc_id ? 'החשבונית שהקבלה סגרה תחזור להיות פתוחה.' : ''}</p>
        <p class="small muted">אם הסכום פשוט היה שגוי — אחרי הביטול מפיקים קבלה חדשה בסכום הנכון.</p>
        <form id="rcf"><label class="f">סיבת הביטול<input name="reason" required placeholder="למשל: סכום שגוי, הצ'ק חזר"></label><div class="actions"><button class="danger">בטל את הקבלה</button><button type="button" data-close>חזרה</button></div></form>`, { onOpen: (m2, close2) => {
          $('#rcf', m2).onsubmit = async (ev) => { ev.preventDefault(); try { await post(C(`/documents/${d.id}/cancel-receipt`), { reason: $('#rcf', m2).reason.value }); toast('הקבלה בוטלה'); close2(); render(); } catch (ex) { fail(ex); } };
        } }); };
      if ($('#delete', m)) $('#delete', m).onclick = async () => { if (!confirm('לבטל את חשבונית הספק? היא נשארת בארכיון ומסומנת "מבוטל", ונרשמת פקודה הפוכה.')) return; try { await del(C(`/documents/${id}`)); close(); render(); } catch (ex) { fail(ex); } };
    }
  });
}

// ---------- בנק ואשראי ----------
async function pageBank(el) {
  const status = qp('s') || 'new';
  const [banks, txns] = await Promise.all([api(C('/bank-accounts')), api(C(`/bank/txns?status=${status}`))]);
  el.innerHTML = `<div class="row between"><h1>בנק ואשראי · ${e(company().name)}</h1><div class="row"><button id="addba">+ חשבון בנק / כרטיס אשראי</button></div></div>
    <div class="alert info">איך מחברים: מורידים מאתר הבנק או חברת האשראי את קובץ התנועות (אקסל או CSV) ומעלים כאן. התוכנה מזהה את העמודות לבד, לא מייבאת פעמיים את אותה תנועה, ומציעה לאיזה סעיף לשייך. אחרי שמשייכים ספק פעם אחת עם "זכור", זה קורה לבד.</div>
    <div class="grid c3">${banks.map(b => `<div class="card"><div class="row between"><b>${b.kind === 'bank' ? '🏦' : '💳'} ${e(b.name)}</b><span class="muted small">${e([b.bank, b.branch, b.number].filter(Boolean).join('-'))}</span></div>
      <div class="stat" style="margin:8px 0">יתרה בספרים<b>${money(b.kind === 'bank' ? b.balance : -b.balance)}</b></div>
      ${b.pending ? `<span class="pill warn">${b.pending} מחכות לשיוך</span>` : '<span class="pill ok">הכל משויך</span>'}
      <div class="row" style="margin-top:10px"><button class="primary small" data-sync="${b.id}">🔄 משוך מהבנק</button><button class="small" data-imp="${b.id}">⬆ ייבוא קובץ</button><button class="small" data-rec="${b.id}">התאמת בנק</button></div></div>`).join('') || '<div class="card empty">אין עדיין חשבונות. הוסף חשבון בנק או כרטיס אשראי.</div>'}</div>
    <div class="card"><div class="row between"><div class="tabs" style="margin:0;border:0">${[['new', 'לשיוך'], ['posted', 'משויכות'], ['ignored', 'הוסתרו']].map(([k, l]) => `<a class="${status === k ? 'active' : ''}" href="#/bank?s=${k}">${l}</a>`).join('')}</div>
      ${status === 'new' && txns.some(t => t.suggestion && t.suggestion.confidence === 'high') ? `<button class="primary" id="auto">✓ שייך אוטומטית את ${txns.filter(t => t.suggestion && t.suggestion.confidence === 'high').length} ההצעות הבטוחות</button>` : ''}</div>
    ${txns.length ? `<div class="table-wrap"><table><tr><th>תאריך</th><th>חשבון</th><th>תיאור</th><th>סכום</th>${status === 'new' ? '<th style="width:38%">שיוך</th><th></th>' : '<th></th>'}</tr>
      ${txns.map(t => `<tr data-t="${t.id}"><td>${fmtDate(t.date)}</td><td class="small">${e(t.bank_name)}</td><td>${e(t.description)}${t.reference ? `<div class="hint">אסמכתא ${e(t.reference)}</div>` : ''}</td><td>${money(t.amount)}</td>
        ${status === 'new' ? `<td>${t.suggestion && t.suggestion.type === 'document' ? `<label class="chk"><input type="checkbox" class="usedoc" checked> ${e(t.suggestion.label)}</label>` : ''}
          <div class="row assign" ${t.suggestion && t.suggestion.type === 'document' ? 'style="display:none"' : ''}>${lazyAccSelect(t.suggestion && t.suggestion.account_id)}
          ${t.amount < 0 ? `<select class="vatp" title="מע"מ לקיזוז"><option value="0">בלי מע"מ</option><option value="100" ${t.suggestion && t.suggestion.vat_pct == 100 ? 'selected' : ''}>כולל מע"מ</option><option value="66.67" ${t.suggestion && t.suggestion.vat_pct == 66.67 ? 'selected' : ''}>מע"מ 2/3</option></select>` : ''}
          <label class="chk small"><input type="checkbox" class="learn"> זכור</label></div>
          ${t.suggestion && t.suggestion.type !== 'document' ? `<div class="hint">${t.suggestion.type === 'cross' ? '🔁 ' + e(t.suggestion.label) : t.suggestion.confidence === 'high' ? '✓ לפי כלל שלמדת' : 'הצעה: ' + e(t.suggestion.label || '')}</div>` : ''}</td>
          <td class="row"><button class="primary small" data-post="${t.id}">שייך</button><button class="small" data-ign="${t.id}" title="לא רלוונטי (למשל העברה בין חשבונות שכבר נרשמה)">הסתר</button></td>`
        : `<td>${status === 'posted' ? `<button class="small" data-unpost="${t.id}">בטל שיוך</button>` : `<button class="small" data-unign="${t.id}">החזר</button>`}</td>`}</tr>`).join('')}</table></div>` : `<div class="empty">${status === 'new' ? 'אין תנועות שמחכות לשיוך 👍' : 'אין'}</div>`}</div>`;

  $('#addba').onclick = () => modal('חשבון בנק / כרטיס אשראי', `<form class="form" id="bf">
    <label class="f">סוג<select name="kind"><option value="bank">חשבון בנק</option><option value="credit_card">כרטיס אשראי</option></select></label>
    <label class="f">שם (למשל: פועלים עסקי / ישראכרט 1234)<input name="name" required></label>
    <label class="f">בנק / חברת אשראי<input name="bank"></label><label class="f">סניף<input name="branch"></label><label class="f">מספר חשבון / 4 ספרות אחרונות<input name="number"></label></form>
    <div class="actions"><button class="primary" id="s">שמור</button><button data-close>ביטול</button></div>`, {
    onOpen: (m, close) => $('#s', m).onclick = async () => { const f = $('#bf', m); if (!f.reportValidity()) return; try { await post(C('/bank-accounts'), formData(f)); await loadAccounts(); close(); render(); } catch (ex) { fail(ex); } }
  });
  $$('[data-imp]', el).forEach(b => b.onclick = () => importModal(Number(b.dataset.imp)));
  $$('[data-sync]', el).forEach(b => b.onclick = () => bankSyncModal(Number(b.dataset.sync)));
  $$('[data-rec]', el).forEach(b => b.onclick = async () => {
    const r = await api(C(`/bank-accounts/${b.dataset.rec}/reconcile`));
    modal(`התאמת בנק · ${e(r.bank.name)}`, r.statementDate ? `<div class="grid c3"><div class="stat">יתרה בדף הבנק (${fmtDate(r.statementDate)})<b>${money(r.statementBalance)}</b></div>
      <div class="stat">יתרה בספרים לאותו תאריך<b>${money(r.bank.kind === 'bank' ? r.booksBalance : -r.booksBalance)}</b></div><div class="stat">הפרש<b class="${r.difference ? 'neg' : ''}">${money(r.difference)}</b></div></div>
      ${r.difference ? `<div class="alert warn" style="margin-top:12px">יש הפרש. בדרך כלל זה בגלל ${r.pendingCount} תנועות שעוד לא שויכו (סה"כ ${money(r.pendingSum)}), או יתרת פתיחה שחסרה. שייך את התנועות, ואם נשאר הפרש — רשום פקודת יתרת פתיחה.</div>` : '<div class="alert ok" style="margin-top:12px">הספרים מתאימים לבנק ✓</div>'}`
      + (r.openingGap ? `<div class="alert info">לפי הקובץ, היתרה ב־${fmtDate(r.openingDate)} הייתה גבוהה ב־${money(r.openingGap)} ממה שרשום בספרים — כנראה יתרת פתיחה שעוד לא נרשמה.<br><button class="primary small" id="op" style="margin-top:8px">רשום יתרת פתיחה ${money(r.openingGap, { plain: true })} ₪</button></div>` : '')
      : '<div class="empty">הקובץ שיובא לא כולל עמודת יתרה, אז אי אפשר להשוות אוטומטית.</div>', {
      onOpen: (m, close) => { if ($('#op', m)) $('#op', m).onclick = async () => { const amt = r.bank.kind === 'bank' ? r.openingGap : -r.openingGap; await post(C(`/bank-accounts/${r.bank.id}/opening`), { date: r.openingDate, amount: amt }); close(); toast('יתרת הפתיחה נרשמה'); render(); }; }
    });
  });
  if ($('#auto')) $('#auto').onclick = async () => { try { const r = await post(C('/bank/auto'), {}); toast(`שויכו ${r.posted} תנועות`); r.errors.forEach(x => toast(x, true)); render(); } catch (ex) { fail(ex); } };
  $$('[data-post]', el).forEach(b => b.onclick = async () => {
    const tr = b.closest('tr'); const t = txns.find(x => x.id == b.dataset.post);
    const useDoc = $('.usedoc', tr) && $('.usedoc', tr).checked;
    const body = useDoc ? { document_id: t.suggestion.document_id } : { account_id: $('.acc', tr).value, vat_pct: $('.vatp', tr) ? $('.vatp', tr).value : 0, rule_id: t.suggestion && t.suggestion.rule_id, cross_id: t.suggestion && t.suggestion.type === 'cross' && String(t.suggestion.account_id) === $('.acc', tr).value ? t.suggestion.cross_id : undefined };
    if (!useDoc && !body.account_id) return toast('בחר חשבון', true);
    if (!useDoc && $('.learn', tr).checked) {
      const pattern = prompt('כל תנועה שהתיאור שלה כולל את הטקסט הזה תשויך אוטומטית לאותו חשבון:', t.description.replace(/\d{3,}/g, '').trim());
      if (pattern) Object.assign(body, { learn: true, pattern });
    }
    try { await post(C(`/bank/txns/${t.id}/post`), body); tr.remove(); toast('שויך'); } catch (ex) { fail(ex); }
  });
  bindLazySelects(el);
  $$('.usedoc', el).forEach(c => c.onchange = () => { $('.assign', c.closest('td')).style.display = c.checked ? 'none' : ''; });
  $$('[data-ign]', el).forEach(b => b.onclick = async () => { await post(C(`/bank/txns/${b.dataset.ign}/ignore`), {}); b.closest('tr').remove(); });
  $$('[data-unign]', el).forEach(b => b.onclick = async () => { await post(C(`/bank/txns/${b.dataset.unign}/ignore`), { ignore: false }); render(); });
  $$('[data-unpost]', el).forEach(b => b.onclick = async () => { if (!confirm('לבטל את השיוך ואת הרישום?')) return; await post(C(`/bank/txns/${b.dataset.unpost}/unpost`), {}); render(); });
}

function importModal(bankId, preview) {
  modal('ייבוא קובץ תנועות', `<form id="if"><label class="f">קובץ אקסל או CSV מהבנק / מחברת האשראי<input type="file" name="file" accept=".xlsx,.xls,.csv" required></label>
    ${preview ? `<div class="alert warn" style="margin-top:12px">לא זיהיתי את העמודות. בחר אותן ידנית:</div>
      <div class="table-wrap" style="max-height:200px"><table>${preview.slice(0, 8).map((r, i) => `<tr><td class="hint">${i}</td>${r.map(c => `<td class="small">${e(c)}</td>`).join('')}</tr>`).join('')}</table></div>
      <div class="form c3" style="margin-top:10px"><label class="f">שורת כותרת<input name="headerRow" type="number" value="0"></label>
      ${['date:תאריך', 'description:תיאור', 'amount:סכום (אם עמודה אחת)', 'debit:חובה', 'credit:זכות', 'balance:יתרה'].map(x => { const [k, l] = x.split(':'); return `<label class="f">עמודת ${l}<select name="m_${k}"><option value="">—</option>${(preview[0] || []).map((_, i) => `<option value="${i}">${i}</option>`).join('')}</select></label>`; }).join('')}</div>` : ''}
    </form><div class="actions"><button class="primary" id="go">ייבא</button><button data-close>ביטול</button></div>`, {
    onOpen: (m, close) => $('#go', m).onclick = async () => {
      const f = $('#if', m); if (!f.reportValidity()) return;
      const fd = new FormData(); fd.append('file', f.file.files[0]);
      if (preview) {
        const map = {}; for (const k of ['date', 'description', 'amount', 'debit', 'credit', 'balance']) if (f['m_' + k].value !== '') map[k] = Number(f['m_' + k].value);
        fd.append('mapping', JSON.stringify({ headerRow: f.headerRow.value, map }));
      }
      try { const r = await api(C(`/bank-accounts/${bankId}/import`), { method: 'POST', body: fd }); close(); toast(`נמצאו ${r.found} תנועות: ${r.added} חדשות${r.skipped ? `, ${r.skipped} כבר היו` : ''}`); render(); }
      catch (ex) { if (ex.data && ex.data.preview) { close(); importModal(bankId, ex.data.preview); } else fail(ex); }
    }
  });
}

// ---------- מע"מ ומקדמות ----------
async function pageVat(el) {
  const st0 = (company().start_date || '').slice(0, 7); let def = qp('p') || prevMonth(thisMonth());
  if (!qp('p') && st0 && def < st0) def = st0; // חברה חדשה: לא מציגים תקופות לפני תחילת העבודה בתוכנה
  const [v, a, filings] = await Promise.all([api(C(`/vat/${def}`)), api(C(`/advance/${def}`)), api(C('/filings'))]);
  const st = (f) => !f || f.status === 'open' ? '<span class="pill warn">טרם דווח</span>' : f.status === 'paid' ? '<span class="pill ok">שולם</span>' : '<span class="pill info">דווח' + (f.confirmation ? ` · אישור ${e(f.confirmation)}` : '') + '</span>';
  el.innerHTML = `<div class="row between"><h1>מע"מ ומקדמות · ${e(company().name)}</h1>
      <div class="row"><label class="small muted">חודש בתקופה</label><input type="month" id="per" value="${def}"></div></div>
    ${isExempt() ? `<div class="alert info">עוסק פטור: אין דוח מע"מ תקופתי — רק הצהרה שנתית על המחזור עד 31 בינואר. כאן מופיעות המקדמות למס הכנסה.</div><div hidden>` : ''}
    <div class="card"><div class="row between"><h2>דוח מע"מ ${e(v.period.label)} ${st(v.filing)}</h2><span class="muted">להגשה ותשלום עד <b>${fmtDate(v.dueDate)}</b></span></div>
      ${v.warnings.map(w => `<div class="alert warn">${e(w)}</div>`).join('')}
      <div class="vatbox">
        <div class="cell"><div class="l">עסקאות חייבות (לפני מע"מ)</div><div class="v">${money(v.taxableSales, { plain: true })}</div></div>
        <div class="cell"><div class="l">מע"מ על עסקאות</div><div class="v">${money(v.outputVat, { plain: true })}</div></div>
        <div class="cell"><div class="l">עסקאות פטורות / אפס</div><div class="v">${money(v.exemptSales, { plain: true })}</div></div>
        <div class="cell"><div class="l">מע"מ תשומות ציוד</div><div class="v">${money(v.inputAssetsVat, { plain: true })}</div></div>
        <div class="cell"><div class="l">מע"מ תשומות אחרות</div><div class="v">${money(v.inputVat, { plain: true })}</div></div>
        <div class="cell main"><div class="l">${v.payable >= 0 ? 'סה"כ לתשלום' : 'סה"כ להחזר'}</div><div class="v">${money(Math.abs(v.payable), { plain: true })} ₪</div></div>
      </div>
      <p class="small muted">אלה בדיוק השדות בטופס הדיווח המקוון. נכנסים לאזור האישי באתר רשות המסים ← "דיווח ותשלום מע"מ", מעתיקים את המספרים, ומשלמים. אחר כך לוחצים כאן "סגור תקופה" ומקלידים את מספר האישור.</p>
      <div class="row">${!v.filing || !v.filing.entry_id ? `<button class="primary" id="closev">✓ דיווחתי — סגור תקופה</button>` : `<button id="reopenv">פתח מחדש לתיקון</button>${v.filing.status !== 'paid' ? '<button id="paidv">סמן ששולם</button>' : ''}`}
        <a class="btn" href="https://www.gov.il/he/service/reporting-or-payment-of-vat-reports" target="_blank" rel="noopener">לאתר רשות המסים ↗</a></div></div>
    ${isExempt() ? '</div>' : ''}
    <div class="card"><div class="row between"><h2>מקדמות מס הכנסה ${e(a.period.label)} ${st(a.filing)}</h2><span class="muted">עד <b>${fmtDate(a.dueDate)}</b></span></div>
      ${a.warnings.map(w => `<div class="alert bad">${e(w)}</div>`).join('')}
      <div class="vatbox"><div class="cell"><div class="l">מחזור עסקאות בתקופה</div><div class="v">${money(a.turnover, { plain: true })}</div></div>
        <div class="cell"><div class="l">שיעור המקדמות</div><div class="v">${pct(a.rate)}</div></div>
        ${a.whtOffset ? `<div class="cell"><div class="l">מקדמה לפי מחזור</div><div class="v">${money(a.amount, { plain: true })}</div></div><div class="cell"><div class="l">פחות ניכוי במקור מלקוחות</div><div class="v">${money(-a.whtOffset, { plain: true })}</div></div>` : ''}
        <div class="cell main"><div class="l">מקדמה לתשלום</div><div class="v">${money(a.toPay ?? a.amount, { plain: true })} ₪</div></div></div>
      ${a.whtAvailable > a.whtOffset ? `<p class="small muted">נשאר ניכוי במקור לקיזוז בתקופות הבאות: ${money(a.whtAvailable - a.whtOffset)}</p>` : ''}
      <div class="row" style="margin-top:12px">${!a.filing || !a.filing.entry_id ? `<button class="primary" id="closea">✓ דיווחתי — רשום מקדמה</button>` : `<button id="reopena">פתח מחדש</button>${a.filing.status !== 'paid' ? '<button id="paida">סמן ששולם</button>' : ''}`}</div></div>
    <div class="card"><h2>היסטוריית דיווחים</h2>${filings.length ? `<table><tr><th>סוג</th><th>תקופה</th><th>סכום</th><th>מצב</th><th>אישור</th><th>עד</th></tr>${filings.map(f => `<tr><td>${{ vat: 'מע"מ', advance: 'מקדמות', withholding: 'ניכויים 102', payroll_tax: 'מס שכר', annual: 'שנתי' }[f.kind] || e(f.kind)}</td><td>${e(f.period)}</td><td>${money(f.amount)}</td><td>${st(f)}</td><td>${e(f.confirmation || '')}</td><td>${fmtDate(f.due_date)}</td></tr>`).join('')}</table>` : '<div class="empty">אין עדיין</div>'}</div>`;
  $('#per').onchange = (ev) => { location.hash = `#/vat?p=${ev.target.value}`; };
  const close = async (kind) => { const c = prompt('מספר אישור ההגשה מרשות המסים (לא חובה):', ''); if (c === null) return; try { await post(C(`/${kind}/${def}/close`), { confirmation: c }); toast('נרשם'); render(); } catch (ex) { fail(ex); } };
  const reopen = async (kind) => { if (!confirm('לפתוח מחדש? רישום הסגירה יבוטל.')) return; await post(C('/filings/reopen'), { kind, period: v.period.key }); render(); };
  const paid = async (kind) => { await post(C('/filings/status'), { kind, period: v.period.key, status: 'paid' }); render(); };
  if ($('#closev')) $('#closev').onclick = () => close('vat');
  if ($('#closea')) $('#closea').onclick = () => close('advance');
  if ($('#reopenv')) $('#reopenv').onclick = () => reopen('vat');
  if ($('#reopena')) $('#reopena').onclick = () => reopen('advance');
  if ($('#paidv')) $('#paidv').onclick = () => paid('vat');
  if ($('#paida')) $('#paida').onclick = () => paid('advance');
}

// ---------- שכר ----------
async function pagePayroll(el) {
  const period = qp('p') || prevMonth(thisMonth());
  const [emps, run] = await Promise.all([api(C('/employees')), api(C(`/payroll/${period}`))]); state._emps = emps;
  const t = run.totals;
  el.innerHTML = `<div class="row between"><h1>שכר ועובדים · ${e(company().name)}</h1><button id="adde">+ עובד</button></div>
    <div class="card"><h2>עובדים</h2>${emps.length ? `<table><tr><th>שם</th><th>ת.ז</th><th>תפקיד</th><th>ברוטו</th><th>נקודות זיכוי</th><th>פנסיה עובד/מעסיק/פיצויים</th><th>שווי רכב</th><th></th></tr>
      ${emps.map(x => `<tr class="click" data-e="${x.id}"><td>${e(x.name)} ${x.active ? '' : '<span class="pill">לא פעיל</span>'}</td><td>${e(x.id_number || '')}</td><td>${e(x.position || '')}</td><td>${x.pay_type === 'hourly' ? `${money(x.hourly_rate)} לשעה` : money(x.base_salary)}${x.agreement_file ? ' 📄' : ''}</td><td>${x.credit_points}</td><td>${x.pension_employee_pct}% / ${x.pension_employer_pct}% / ${x.severance_pct}%</td><td>${x.car_value ? money(x.car_value) : ''}</td><td><a>עריכה</a></td></tr>`).join('')}</table>`
      : '<div class="empty">אין עובדים. הוסף עובד כדי להפיק תלושים ודוח 102.</div>'}</div>
    <div class="card"><div class="row between"><h2>משכורות לחודש</h2><div class="row"><input type="month" id="per" value="${period}">
      ${run.status === 'posted' ? '<span class="pill ok">נרשם בהנהלת החשבונות</span><button id="unpost">בטל רישום</button>' : `<button class="primary" id="prep">${run.status === 'none' ? 'חשב שכר' : 'חשב מחדש'}</button>${run.status === 'draft' ? '<button class="primary" id="postr">✓ אשר ורשום</button>' : ''}`}</div></div>
      ${run.slips && run.slips.length ? `<div class="table-wrap"><table><tr><th>עובד</th><th>שעות</th><th>ברוטו</th><th>תוספות</th><th>מס הכנסה</th><th>ב"ל + בריאות</th><th>פנסיה עובד</th><th>ניכויים אחרים</th><th>נטו</th><th>עלות מעסיק</th><th></th></tr>
        ${run.slips.map(s => `<tr data-s="${s.employee_id}"><td>${e(s.name)}</td>
          <td>${s.data.hours != null ? (run.status === 'draft' ? `<input class="ov-hr num" type="number" step="0.5" style="width:70px" value="${(s.data.overrides && s.data.overrides.hours) || s.data.hours}">` : s.data.hours) : '—'}</td><td>${money(s.data.gross)}</td>
          <td>${run.status === 'draft' ? `<input class="ov-ex num" type="number" step="0.01" style="width:90px" value="${(s.data.overrides && s.data.overrides.extras) || ''}" placeholder="0">` : money(s.data.extras)}</td>
          <td>${money(s.data.incomeTax)}</td><td>${money(s.data.niEmployee + s.data.healthEmployee)}</td><td>${money(s.data.pensionEmployee + s.data.studyEmployee)}</td>
          <td>${run.status === 'draft' ? `<input class="ov-de num" type="number" step="0.01" style="width:90px" value="${(s.data.overrides && s.data.overrides.deductionsOther) || ''}" placeholder="0">` : money(s.data.deductionsOther)}</td>
          <td><b>${money(s.data.net)}</b></td><td>${money(s.data.employerCost)}</td><td><button class="small" data-slip="${s.employee_id}">תלוש</button></td></tr>`).join('')}
        <tr class="total"><td>סה"כ (${t.employees})</td><td></td><td>${money(t.gross)}</td><td></td><td>${money(t.incomeTax)}</td><td>${money(t.niEmployee + t.healthEmployee)}</td><td>${money(t.pensionEmployee + t.studyEmployee)}</td><td>${money(t.deductionsOther)}</td><td>${money(t.net)}</td><td>${money(t.employerCost)}</td><td></td></tr></table></div>
        ${run.status === 'draft' ? '<p class="hint">עובד שעתי — עדכן את השעות בחודש. שעות נוספות, בונוס או ניכוי חד-פעמי — הקלד בעמודות ולחץ "חשב מחדש".</p>' : ''}
        <div class="card" style="margin-top:14px;background:#fafbfc"><h2>דוח 102 לחודש ${e(period)} — מה מדווחים ומשלמים עד ה־15 בחודש הבא</h2>
          <div class="vatbox"><div class="cell"><div class="l">מספר עובדים</div><div class="v">${t.employees}</div></div><div class="cell"><div class="l">סה"כ שכר ברוטו</div><div class="v">${money(t.gross, { plain: true })}</div></div><div class="cell"><div class="l">מס הכנסה שנוכה</div><div class="v">${money(t.incomeTax, { plain: true })}</div></div>
          <div class="cell"><div class="l">ביטוח לאומי + בריאות עובד</div><div class="v">${money(t.niEmployee + t.healthEmployee, { plain: true })}</div></div><div class="cell"><div class="l">ביטוח לאומי מעסיק</div><div class="v">${money(t.niEmployer, { plain: true })}</div></div><div class="cell main"><div class="l">סה"כ תשלום לרשויות</div><div class="v">${money(t.incomeTax + t.niTotal, { plain: true })} ₪</div></div></div>
          <p class="small muted">נטו להעברה לעובדים: ${money(t.net)}</p></div>
        <div class="card" id="pens" style="margin-top:14px;background:#fafbfc"><h2>הפקדות לקופות הפנסיה וההשתלמות — ${e(period)}</h2><div class="muted">טוען…</div></div>`
      : '<div class="empty">לחץ "חשב שכר" כדי להכין את התלושים לחודש הזה.</div>'}</div>
    <div class="alert info small">החישוב לפי מדרגות המס, נקודות הזיכוי ושיעורי הביטוח הלאומי של השנה (מסך הגדרות ← פרמטרי מס). מקרים מיוחדים — תיאום מס, עובד מעל גיל פרישה, תושב חוץ, שכר מינימום שעתי — מזינים דרך נקודות הזיכוי או בדיקה מול חשב שכר בחודש הראשון.</div>`;
  $('#per').onchange = (ev) => { location.hash = `#/payroll?p=${ev.target.value}`; };
  $('#adde').onclick = () => employeeModal({});
  $$('tr[data-e]', el).forEach(tr => tr.onclick = () => employeeModal(emps.find(x => x.id == tr.dataset.e)));
  const overrides = () => Object.fromEntries($$('tr[data-s]', el).map(tr => [tr.dataset.s, { extras: $('.ov-ex', tr) ? $('.ov-ex', tr).value : 0, deductionsOther: $('.ov-de', tr) ? $('.ov-de', tr).value : 0, hours: $('.ov-hr', tr) ? $('.ov-hr', tr).value : undefined }]));
  if ($('#prep')) $('#prep').onclick = async () => { try { await post(C(`/payroll/${period}/prepare`), { overrides: overrides() }); render(); } catch (ex) { fail(ex); } };
  if ($('#postr')) $('#postr').onclick = async () => { if (!confirm('לאשר ולרשום את השכר בהנהלת החשבונות?')) return; try { await post(C(`/payroll/${period}/prepare`), { overrides: overrides() }); await post(C(`/payroll/${period}/post`)); toast('השכר נרשם. נוסף דיווח 102 ללוח המועדים.'); render(); } catch (ex) { fail(ex); } };
  if ($('#unpost')) $('#unpost').onclick = async () => { if (!confirm('לבטל את רישום השכר?')) return; await post(C(`/payroll/${period}/unpost`)); render(); };
  $$('[data-slip]', el).forEach(b => b.onclick = () => payslipModal(run, run.slips.find(s => s.employee_id == b.dataset.slip)));
  if ($('#pens')) api(C(`/pension/${period}`)).then(p => {
    $('#pens').innerHTML = `<h2>הפקדות לקופות הפנסיה וההשתלמות — ${e(period)}</h2>
      <p class="muted small">התוכנה מחשבת כמה להעביר לכל קופה, לפי האחוזים בהסכם של כל עובד. את ההעברה עצמה עושים מהבנק (או דרך פורטל המעסיקים של הקופה), ואז הקופה משייכת לפי הפירוט.</p>
      ${p.funds.map(f => `<div style="margin:10px 0"><b>${f.kind === 'study' ? 'קרן השתלמות' : 'פנסיה'} · ${e(f.name)}</b> — סה"כ להעברה <b>${money(f.total)}</b>
        <table class="small"><tr><th>עובד</th><th>ת.ז</th><th>חלק עובד</th><th>חלק מעסיק</th><th>פיצויים</th><th>סה"כ</th></tr>
        ${f.rows.map(r => `<tr><td>${e(r.employee)}</td><td>${e(r.id_number || '')}</td><td>${money(r.employee_part)}</td><td>${money(r.employer_part)}</td><td>${money(r.severance)}</td><td>${money(r.total)}</td></tr>`).join('')}</table></div>`).join('') || '<div class="empty">אין הפקדות</div>'}
      <div><b>סה"כ לכל הקופות: ${money(p.total)}</b></div>`;
  }).catch(() => { });
}

function employeeModal(x) {
  modal(x.id ? `עריכת עובד · ${e(x.name)}` : 'עובד חדש', `<form class="form c3" id="ef">
    <label class="f">שם מלא<input name="name" required value="${e(x.name)}"></label><label class="f">ת.ז<input name="id_number" value="${e(x.id_number)}"></label><label class="f">תפקיד<input name="position" value="${e(x.position)}"></label>
    <label class="f">תחילת עבודה<input type="date" name="start_date" value="${e(x.start_date)}"></label><label class="f">סיום עבודה<input type="date" name="end_date" value="${e(x.end_date)}"></label>
    ${x.id ? `<div class="full card" style="background:#f8fafc;margin:0">
      <div class="row between"><b>📄 הסכם העסקה</b>${x.agreement_file ? `<a href="${C(`/employees/${x.id}/agreement`)}" target="_blank">פתח את ההסכם</a>` : '<span class="muted small">עוד לא הועלה</span>'}</div>
      ${x.agreement_summary ? `<div class="small" style="white-space:pre-line;margin:6px 0">${e(x.agreement_summary)}</div>` : ''}
      <label class="small">העלה הסכם (PDF או צילום) — התנאים ייקראו וימולאו לבד לאישורך: <input type="file" id="agr" accept=".pdf,image/*"></label><div id="agrst" class="small"></div></div>` : '<div class="full hint">אחרי השמירה אפשר להעלות את הסכם העסקה — והתנאים יתמלאו ממנו.</div>'}
    <label class="f">סוג שכר<select name="pay_type"><option value="monthly">חודשי (גלובלי)</option><option value="hourly" ${x.pay_type === 'hourly' ? 'selected' : ''}>שעתי</option></select></label>
    <label class="f pt-m">שכר ברוטו חודשי (₪)<input name="base_salary" type="number" step="0.01" value="${x.base_salary != null ? x.base_salary / 100 : ''}"></label>
    <label class="f pt-h">תעריף לשעה (₪)<input name="hourly_rate" type="number" step="0.01" value="${x.hourly_rate ? x.hourly_rate / 100 : ''}"></label>
    <label class="f pt-h">שעות בחודש (ברירת מחדל)<input name="hours_per_month" type="number" step="0.5" value="${x.hours_per_month ?? 182}"></label>
    <label class="f">החזר נסיעות חודשי (₪)<input name="travel_monthly" type="number" step="0.01" value="${x.travel_monthly ? x.travel_monthly / 100 : ''}"></label>
    <label class="f">תוספות קבועות (₪)<input name="other_allowances" type="number" step="0.01" value="${x.other_allowances ? x.other_allowances / 100 : ''}"></label>
    <label class="f">ימי חופשה בשנה<input name="vacation_days" type="number" step="0.5" value="${x.vacation_days || ''}"></label>
    <label class="f">כתובת העובד (מופיעה בתלוש)<input name="address" value="${e(x.address || '')}"></label>
    <label class="f">ימי עבודה בחודש<input name="work_days" type="number" step="0.5" value="${x.work_days ?? ''}" placeholder="למשל 22"></label>
    <label class="f">יתרת חופשה (ימים)<input name="vacation_balance" type="number" step="0.5" value="${x.vacation_balance ?? ''}"></label>
    <label class="f">יתרת מחלה (ימים)<input name="sick_balance" type="number" step="0.5" value="${x.sick_balance ?? ''}"></label>
    <label class="f">ימי הבראה בשנה<input name="recuperation_days" type="number" step="0.5" value="${x.recuperation_days || ''}"></label>
    <label class="f">קופת פנסיה<input name="pension_fund" value="${e(x.pension_fund)}" placeholder="למשל: מגדל מקפת"></label>
    <label class="f">קרן השתלמות<input name="study_fund" value="${e(x.study_fund)}"></label>
    <label class="f">נקודות זיכוי<input name="credit_points" type="number" step="0.25" value="${x.credit_points ?? 2.25}"></label>
    <label class="f">שווי רכב חודשי (₪)<input name="car_value" type="number" step="0.01" value="${x.car_value ? x.car_value / 100 : ''}"></label>
    <label class="f">פנסיה עובד %<input name="pension_employee_pct" type="number" step="0.01" value="${x.pension_employee_pct ?? 6}"></label>
    <label class="f">פנסיה מעסיק %<input name="pension_employer_pct" type="number" step="0.01" value="${x.pension_employer_pct ?? 6.5}"></label>
    <label class="f">פיצויים %<input name="severance_pct" type="number" step="0.01" value="${x.severance_pct ?? 6}"></label>
    <label class="f">קרן השתלמות עובד %<input name="study_employee_pct" type="number" step="0.01" value="${x.study_employee_pct ?? 0}"></label>
    <label class="f">קרן השתלמות מעסיק %<input name="study_employer_pct" type="number" step="0.01" value="${x.study_employer_pct ?? 0}"></label>
    <label class="f">פרטי בנק להעברה<input name="bank_details" value="${e(x.bank_details)}"></label>
    <label class="chk"><input type="checkbox" name="active" ${x.active !== 0 ? 'checked' : ''}> עובד פעיל</label>
    <label class="f full">הערות<input name="notes" value="${e(x.notes)}"></label></form>
    <p class="hint">נקודות זיכוי: תושב 2.25, אישה 2.75, ועוד לפי ילדים / חייל משוחרר / תואר — לפי טופס 101 שהעובד מילא.</p>
    <div class="actions"><button class="primary" id="s">שמור</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const f = $('#ef', m);
      const pt = () => { $$('.pt-m', m).forEach(x => x.style.display = f.pay_type.value === 'monthly' ? '' : 'none'); $$('.pt-h', m).forEach(x => x.style.display = f.pay_type.value === 'hourly' ? '' : 'none'); };
      f.pay_type.onchange = pt; pt();
      if ($('#agr', m)) $('#agr', m).onchange = async (ev) => {
        const file = ev.target.files[0]; if (!file) return; const st = $('#agrst', m); st.textContent = 'מעלה וקורא את ההסכם…';
        try {
          const fd = new FormData(); fd.append('file', file);
          const r = await api(C(`/employees/${x.id}/agreement`), { method: 'POST', body: fd });
          if (!r.terms) { st.textContent = 'ההסכם נשמר. (קריאה אוטומטית לא מופעלת — מלא את התנאים ידנית.)'; return; }
          const t = r.terms; const filled = [];
          const set = (k, v) => { if (v == null || v === '' || !f[k]) return; f[k].value = v; filled.push(k); };
          for (const k of ['name', 'id_number', 'position', 'start_date', 'base_salary', 'hourly_rate', 'hours_per_month', 'travel_monthly', 'other_allowances', 'car_value', 'vacation_days', 'recuperation_days', 'pension_employee_pct', 'pension_employer_pct', 'severance_pct', 'study_employee_pct', 'study_employer_pct', 'pension_fund', 'study_fund']) set(k, t[k]);
          if (t.pay_type === 'hourly' || t.pay_type === 'monthly') { f.pay_type.value = t.pay_type; pt(); }
          $$('input,select', f).forEach(i => i.style.background = filled.includes(i.name) ? '#fef9c3' : '');
          st.innerHTML = `✔ מולאו ${filled.length} שדות מההסכם (מסומנים בצהוב). בדוק ולחץ "שמור".${t.summary ? `<div style="white-space:pre-line;margin-top:6px">${e(t.summary)}</div>` : ''}`;
        } catch (ex) { st.textContent = ''; fail(ex); }
      };
      $('#s', m).onclick = async () => {
        if (!f.reportValidity()) return; const d = formData(f); d.active = !!f.active.checked;
        if (d.pay_type === 'monthly' && !d.base_salary) return toast('חסר שכר חודשי', true);
        if (d.pay_type === 'hourly' && !d.hourly_rate) return toast('חסר תעריף לשעה', true);
        try { if (x.id) await put(C(`/employees/${x.id}`), d); else { const r = await post(C('/employees'), d); close(); toast('נשמר — עכשיו אפשר להעלות את ההסכם'); const list = await api(C('/employees')); employeeModal(list.find(z => z.id === r.id)); return; } close(); render(); } catch (ex) { fail(ex); }
      };
    }
  });
}

function payslipModal(run, s) {
  const d = s.data; const co = company();
  const row = (l, v) => `<tr><td>${l}</td><td>${money(v)}</td></tr>`;
  const emp = (state._emps || []).find(x => x.id === s.employee_id) || s;
  modal('תלוש שכר', `<div class="doc-print"><div class="hd"><div><div class="title">תלוש שכר ${e(run.period)}</div><div>${e(s.name)} · ת.ז ${e(s.id_number || '')}</div>${emp.address ? `<div class="small">${e(emp.address)}</div>` : ''}<div class="muted">${e(s.position || emp.position || '')}${(s.start_date || emp.start_date) ? ' · תחילת עבודה ' + fmtDate(s.start_date || emp.start_date) : ''}</div></div>
    <div style="text-align:left"><b>${e(co.name)}</b><br>${co.address ? e(co.address) + '<br>' : ''}${co.vat_id ? 'ח.פ ' + e(co.vat_id) : ''}${co.deductions_file ? '<br>תיק ניכויים ' + e(co.deductions_file) : ''}</div></div>
    <div class="row small" style="gap:18px;margin-bottom:8px">${d.hours ? `<span>שעות עבודה: <b>${d.hours}</b></span>` : ''}${emp.work_days ? `<span>ימי עבודה: <b>${emp.work_days}</b></span>` : ''}${emp.pay_type === 'hourly' ? `<span>שכר לשעה: <b>${money(emp.hourly_rate)}</b></span>` : `<span>שכר חודשי: <b>${money(emp.base_salary ?? d.base)}</b></span>`}${emp.vacation_balance != null ? `<span>יתרת חופשה: <b>${emp.vacation_balance}</b> ימים</span>` : ''}${emp.sick_balance != null ? `<span>יתרת מחלה: <b>${emp.sick_balance}</b> ימים</span>` : ''}</div>
    <div class="grid c2"><div><h3>תשלומים</h3><table>${row('שכר בסיס', d.base)}${d.travel ? row('החזר נסיעות', d.travel) : ''}${d.allowances ? row('תוספות קבועות', d.allowances) : ''}${d.extras ? row('תוספות החודש', d.extras) : ''}<tr class="total"><td>ברוטו</td><td>${money(d.gross)}</td></tr>${d.carValue ? row('שווי רכב (לצורכי מס)', d.carValue) : ''}</table></div>
    <div><h3>ניכויים</h3><table>${row('מס הכנסה', d.incomeTax)}${row('ביטוח לאומי', d.niEmployee)}${row('ביטוח בריאות', d.healthEmployee)}${row('פנסיה עובד', d.pensionEmployee)}${d.studyEmployee ? row('קרן השתלמות', d.studyEmployee) : ''}${d.deductionsOther ? row('ניכויים אחרים', d.deductionsOther) : ''}<tr class="total"><td>סה"כ ניכויים</td><td>${money(d.totalDeductions)}</td></tr></table></div></div>
    <div class="tot"><div class="grand"><span>נטו לתשלום</span>${money(d.net)}</div></div>${emp.pension_fund ? `<p class="small">קופת פנסיה: ${e(emp.pension_fund)}${emp.study_fund ? ' · קרן השתלמות: ' + e(emp.study_fund) : ''}</p>` : ''}
    <h3 style="margin-top:18px">הפרשות מעסיק ונתונים</h3><table class="small">${row('פנסיה מעסיק', d.pensionEmployer)}${row('פיצויים', d.severance)}${d.studyEmployer ? row('קרן השתלמות מעסיק', d.studyEmployer) : ''}${row('ביטוח לאומי מעסיק', d.niEmployer)}${row('הכנסה חייבת', d.taxable)}
      <tr><td>נקודות זיכוי</td><td class="num">${d.creditPointsCount} (${money(d.creditPoints)})</td></tr>${row('זיכוי פנסיה', d.pensionCredit)}</table></div>
    <div class="actions no-print"><button class="primary" onclick="window.print()">🖨 הדפסה / PDF</button><button data-close>סגור</button></div>`, { wide: true });
}

// ---------- דוחות ----------
async function pageReports(el) {
  const tab = qp('t') || 'pl';
  const y = today().slice(0, 4);
  const from = qp('from') || `${y}-01-01`, to = qp('to') || today();
  const tabs = [['pl', isNP() ? 'הכנסות והוצאות' : 'רווח והפסד'], ...(isNP() ? [['project', 'לפי סניף / קבוצה']] : []), ['balance', 'מאזן'], ['trial', 'מאזן בוחן'], ...(isNP() ? [] : [['wht', 'ניכוי במקור']]), ['ledger', 'כרטסת חשבון'], ['open', 'לקוחות וספקים פתוחים'], ['cpa', 'ייצוא לרואה החשבון']];
  el.innerHTML = `<h1>דוחות · ${e(company().name)}</h1><div class="tabs">${tabs.map(([k, l]) => `<a class="${tab === k ? 'active' : ''}" href="#/reports?t=${k}&from=${from}&to=${to}">${l}</a>`).join('')}</div>
    <div class="row no-print" style="margin-bottom:12px">${tab !== 'open' ? `${tab === 'balance' ? '' : `<label class="small muted">מתאריך</label><input type="date" id="from" value="${from}">`}<label class="small muted">${tab === 'balance' ? 'ליום' : 'עד'}</label><input type="date" id="to" value="${to}">` : ''}
    ${tab === 'ledger' ? `<select id="acc" style="min-width:280px">${accountOptions(qp('a'))}</select>` : ''}<button id="go">הצג</button><span class="spacer"></span><button id="csv">⬇ אקסל (CSV)</button><button onclick="window.print()">🖨 הדפסה</button></div><div id="rep"></div>`;
  const go = () => location.hash = `#/reports?t=${tab}&from=${$('#from') ? $('#from').value : from}&to=${$('#to') ? $('#to').value : to}${$('#acc') ? '&a=' + $('#acc').value : ''}`;
  $('#go').onclick = go;
  const rep = $('#rep'); let csv = [];
  if (tab === 'pl') {
    const p = await api(C(`/reports/pl?from=${from}&to=${to}`));
    const order = ['income', 'cogs', 'expense', 'finance', 'other'];
    const groups = p.groups.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
    rep.innerHTML = `<div class="card"><table>${groups.map(g => `<tr class="group"><td>${e(g.name)}</td><td>${money(g.total)}</td></tr>${g.accounts.map(a => `<tr class="click" data-a="${a.id}"><td style="padding-inline-start:28px">${e(a.code)} · ${e(a.name)}</td><td>${money(a.amount)}</td></tr>`).join('')}`).join('')}
      <tr class="total"><td>הכנסות</td><td>${money(p.income)}</td></tr>${isNP() ? `<tr class="total"><td>עודף (גירעון) לתקופה</td><td>${money(p.profit)}</td></tr>` : `<tr class="total"><td>רווח גולמי</td><td>${money(p.gross)}</td></tr><tr class="total"><td>רווח תפעולי</td><td>${money(p.operating)}</td></tr><tr class="total"><td>רווח (הפסד) לפני מס</td><td>${money(p.profit)}</td></tr>`}</table></div>`;
    csv = [['קבוצה', 'חשבון', 'סכום'], ...groups.flatMap(g => g.accounts.map(a => [g.name, `${a.code} ${a.name}`, a.amount / 100])), ['', 'רווח לפני מס', p.profit / 100]];
  } else if (tab === 'project') {
    const yr = from.slice(0, 4); const rows = await api(C(`/reports/by-project?year=${yr}`));
    rep.innerHTML = `<div class="card"><h2>הכנסות והוצאות לפי סניף / קבוצה · ${yr}</h2><p class="small muted">לפי המסמכים (קבלות וחשבוניות ספקים) שסומנו בסניף. שכר לא משויך לסניף.</p>
      ${rows.length ? `<table><tr><th>סניף / קבוצה</th><th>הכנסות</th><th>הוצאות</th><th>יתרה</th></tr>${rows.map(r => `<tr><td>${e(r.project)}</td><td>${money(r.income)}</td><td>${money(r.expenses)}</td><td class="${r.balance < 0 ? 'neg' : ''}">${money(r.balance)}</td></tr>`).join('')}</table>` : '<div class="empty">אין עדיין מסמכים בשנה הזו.</div>'}</div>`;
    csv = [['סניף', 'הכנסות', 'הוצאות', 'יתרה'], ...rows.map(r => [r.project, r.income / 100, r.expenses / 100, r.balance / 100])];
  } else if (tab === 'balance') {
    const b = await api(C(`/reports/balance?date=${to}`)); const N = b.now, P = b.prev;
    const amt = (side, g, a) => { const pg = P[side].groups.find(x => x.name === g.name); const pa = pg && pg.accounts.find(x => x.id === a.id); return pa ? pa.amount : 0; };
    const sect = (side, title) => `<tr class="group"><td colspan="3">${title}</td></tr>${N[side].groups.map(g => `<tr><td style="padding-inline-start:16px"><b>${e(g.name)}</b></td><td><b>${money(g.total)}</b></td><td class="muted">${money((P[side].groups.find(x => x.name === g.name) || {}).total || 0)}</td></tr>${g.accounts.map(a => `<tr class="click" data-a="${a.id}"><td style="padding-inline-start:32px">${e(a.code)} · ${e(a.name)}</td><td>${money(a.amount)}</td><td class="muted">${money(amt(side, g, a))}</td></tr>`).join('')}`).join('') || '<tr><td colspan="3" class="muted">אין</td></tr>'}
      <tr class="total"><td>סה"כ ${title}</td><td>${money(N[side].total)}</td><td>${money(P[side].total)}</td></tr>`;
    rep.innerHTML = `<div class="card"><h2>מאזן ליום ${fmtDate(to)}</h2>${N.balanced ? '' : '<div class="alert warn">המאזן לא מתאזן — כנראה יש יתרת פתיחה חסרה. כדאי להזין יתרות פתיחה.</div>'}
      <p class="small muted">${isNP() ? 'הדוח על המצב הכספי.' : ''} העמודה האפורה: סוף השנה הקודמת (${fmtDate(P.date)}). הרווח המצטבר מוצג בנפרד עד שרואה החשבון מעביר אותו להון בסגירת השנה.</p>
      <div class="table-wrap"><table><tr><th></th><th>${fmtDate(to)}</th><th>${fmtDate(P.date)}</th></tr>
      ${sect('assets', 'נכסים')}${sect('liabilities', 'התחייבויות')}${sect('equity', isNP() ? 'נכסים נטו' : 'הון')}
      <tr><td style="padding-inline-start:16px">${isNP() ? 'עודף (גירעון) מצטבר' : 'רווח (הפסד) מצטבר'}</td><td>${money(N.retained)}</td><td class="muted">${money(P.retained)}</td></tr>
      <tr class="total"><td>סה"כ התחייבויות ${isNP() ? 'ונכסים נטו' : 'והון'}</td><td>${money(N.totalLiabEq)}</td><td>${money(P.totalLiabEq)}</td></tr></table></div></div>`;
    csv = [['צד', 'קבוצה', 'חשבון', 'יתרה'], ...['assets', 'liabilities', 'equity'].flatMap(s => N[s].groups.flatMap(g => g.accounts.map(a => [s, g.name, `${a.code} ${a.name}`, a.amount / 100]))), ['', '', 'רווח מצטבר', N.retained / 100]];
  } else if (tab === 'wht') {
    const yr = to.slice(0, 4); const w = await api(C(`/reports/wht?year=${yr}`));
    const tbl = (rows, cap) => rows.length ? `<table><tr><th>שם</th><th>ח.פ</th><th>סכום ששולם</th><th>נוכה במקור</th></tr>${rows.map(r => `<tr><td>${e(r.name || '—')}</td><td>${e(r.tax_id || '')}</td><td>${money(r.gross || 0)}</td><td><b>${money(r.wht)}</b></td></tr>`).join('')}
      <tr class="total"><td>סה"כ</td><td></td><td>${money(rows.reduce((s, r) => s + (r.gross || 0), 0))}</td><td>${money(rows.reduce((s, r) => s + r.wht, 0))}</td></tr></table>` : `<div class="empty">${cap}</div>`;
    rep.innerHTML = `<div class="card"><h2>לקוחות שניכו מאיתנו מס במקור · ${yr}</h2><p class="small muted">המס שנוכה מקוזז מהמקדמות למס הכנסה (מסך מע"מ ומקדמות), והיתרה נלקחת בחשבון בדוח השנתי. כדאי לבקש מכל לקוח את האישור השנתי על הניכוי.</p>${tbl(w.customers, 'אין קבלות עם ניכוי במקור בשנה הזו')}</div>
      <div class="card"><h2>ספקים שניכינו מהם מס במקור · ${yr} (לדוח 856)</h2><p class="small muted">הניכוי נרשם כששיוך תשלום לספק בבנק נעשה לפי שיעור האישור שבכרטיס הספק. הסכום מדווח ומשולם כל חודש עם ה־102, ובסוף השנה מגישים 856.</p>${tbl(w.suppliers, 'לא נוכה מס במקור מספקים בשנה הזו')}</div>`;
    csv = [['כיוון', 'שם', 'ח.פ', 'סכום', 'נוכה'], ...w.customers.map(r => ['לקוח', r.name, r.tax_id, (r.gross || 0) / 100, r.wht / 100]), ...w.suppliers.map(r => ['ספק', r.name, r.tax_id, (r.gross || 0) / 100, r.wht / 100])];
  } else if (tab === 'trial') {
    const rows = await api(C(`/reports/trial?from=${from}&to=${to}`));
    const td = rows.reduce((s, r) => s + r.debit, 0), tc = rows.reduce((s, r) => s + r.credit, 0);
    rep.innerHTML = `<div class="card"><div class="table-wrap"><table><tr><th>קוד</th><th>חשבון</th><th>קבוצה</th><th>חובה</th><th>זכות</th><th>יתרה</th></tr>${rows.map(r => `<tr class="click" data-a="${r.id}"><td>${e(r.code)}</td><td>${e(r.name)}</td><td class="small muted">${e(r.group_name || '')}</td><td>${money(r.debit)}</td><td>${money(r.credit)}</td><td>${money(r.balance)}</td></tr>`).join('')}
      <tr class="total"><td></td><td>סה"כ</td><td></td><td>${money(td)}</td><td>${money(tc)}</td><td>${money(td - tc)}</td></tr></table></div></div>`;
    csv = [['קוד', 'חשבון', 'קבוצה', 'חובה', 'זכות', 'יתרה'], ...rows.map(r => [r.code, r.name, r.group_name, r.debit / 100, r.credit / 100, r.balance / 100])];
  } else if (tab === 'ledger') {
    const a = qp('a');
    if (!a) rep.innerHTML = '<div class="card empty">בחר חשבון</div>';
    else {
      const r = await api(C(`/reports/ledger/${a}?from=${from}&to=${to}`));
      rep.innerHTML = `<div class="card"><h2>${e(r.account.code)} · ${e(r.account.name)}</h2><div class="table-wrap"><table><tr><th>תאריך</th><th>אסמכתא</th><th>פרטים</th><th>חובה</th><th>זכות</th><th>יתרה</th></tr>
        <tr class="group"><td colspan="5">יתרת פתיחה</td><td>${money(r.opening)}</td></tr>${r.rows.map(x => `<tr class="click" data-en="${x.entry_id}"><td>${fmtDate(x.date)}</td><td>${e(x.ref || '')}</td><td>${e(x.description || '')}${x.memo ? ` <span class="hint">${e(x.memo)}</span>` : ''}</td><td>${x.debit ? money(x.debit) : ''}</td><td>${x.credit ? money(x.credit) : ''}</td><td>${money(x.balance)}</td></tr>`).join('')}
        <tr class="total"><td colspan="5">יתרת סגירה</td><td>${money(r.closing)}</td></tr></table></div></div>`;
      csv = [['תאריך', 'אסמכתא', 'פרטים', 'חובה', 'זכות', 'יתרה'], ...r.rows.map(x => [x.date, x.ref, x.description, x.debit / 100, x.credit / 100, x.balance / 100])];
    }
  } else if (tab === 'cpa') {
    rep.innerHTML = `<div class="card"><h2>חבילה לרואה החשבון (לביקורת ולדוח השנתי)</h2>
      <p>בחר טווח תאריכים למעלה (בדרך כלל שנה שלמה) והורד:</p>
      <div class="row"><a class="btn primary" href="${C(`/export/bkmv?from=${from}&to=${to}`)}">⬇ קובץ מבנה אחיד (BKMVDATA + INI)</a>
      <a class="btn" href="${C(`/export/journal?from=${from}&to=${to}`)}">⬇ כל פקודות היומן (אקסל)</a></div>
      <p class="small muted" style="margin-top:12px">קובץ המבנה האחיד הוא הפורמט שכל תוכנת הנהלת חשבונות יודעת לקלוט — רואה החשבון טוען אותו לתוכנה שלו ומקבל את כל הספרים. הוסף גם את מאזן הבוחן ואת רווח והפסד מהלשוניות הקודמות.</p>
      <div class="alert warn small">תוכנה שפיתחת לעצמך לא רשומה ברשות המסים, ולכן בקובץ אין מספר רישום תוכנה. אם התוכנה של רואה החשבון מסרבת לקלוט אותו, שלח את קובץ פקודות היומן באקסל.</div></div>`;
    $('#csv').style.display = 'none';
  } else {
    const [s, p] = await Promise.all([api(C('/reports/open?side=sale')), api(C('/reports/open?side=purchase'))]);
    const t = (list) => list.length ? `<table><tr><th>שם</th><th>מסמכים</th><th>הוותיק ביותר</th><th>יתרה פתוחה</th></tr>${list.map(o => `<tr><td>${e(o.contact_name)}</td><td>${o.docs}</td><td>${fmtDate(o.oldest)}</td><td>${money(o.open)}</td></tr>`).join('')}</table>` : '<div class="empty">אין</div>';
    rep.innerHTML = `<div class="grid c2"><div class="card"><h2>לקוחות שחייבים לנו</h2>${t(s)}</div><div class="card"><h2>ספקים שאנחנו חייבים</h2>${t(p)}</div></div>`;
    csv = [['סוג', 'שם', 'יתרה'], ...s.map(o => ['לקוח', o.contact_name, o.open / 100]), ...p.map(o => ['ספק', o.contact_name, o.open / 100])];
  }
  $$('[data-a]', rep).forEach(tr => tr.onclick = () => location.hash = `#/reports?t=ledger&from=${from}&to=${to}&a=${tr.dataset.a}`);
  $$('[data-en]', rep).forEach(tr => tr.onclick = () => viewEntry(tr.dataset.en));
  $('#csv').onclick = () => downloadCsv(csv, `${company().name}-${tab}-${from}-${to}.csv`);
}

function downloadCsv(rows, name) {
  const s = '﻿' + rows.map(r => r.map(c => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([s], { type: 'text/csv;charset=utf-8' })); a.download = name; a.click();
}

// ---------- פקודות יומן ----------
// ---------- ארכיון דוחות ----------
async function pageArchive(el) {
  const { kinds, list } = await api(C('/archive'));
  const years = [...new Set(list.map(d => d.year || 0))].sort((a, b) => b - a);
  const kb = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  const mi = state.user?.role === 'admin' ? await api('/api/admin/mail-import').catch(() => null) : null;
  el.innerHTML = `<div class="row between"><h1>ארכיון דוחות · ${e(company().name)}</h1></div>
    ${mi && mi.pending ? `<div class="card"><h2>📥 ${mi.pending} דוחות מחכים לייבוא מהמייל</h2>
      <p class="small">דוחות מבוקרים, מאזני בוחן ודוחות שנתיים של כל החברות, שנשלחו מ${e(mi.source || 'רואה החשבון')}. הם נכנסים לבד לחברה ולשנה הנכונות.</p>
      ${mi.mailbox ? `<button class="primary" id="miGo">ייבא עכשיו מ-${e(mi.mailbox)}</button><span id="miSt" class="small" style="margin-inline-start:10px"></span>`
        : '<div class="alert warn small">קודם מחברים את תיבת ה-Gmail שלך בדף "חיבורים" (עם סימון "רק לייבוא דוחות לארכיון"), ואז חוזרים לכאן.</div>'}</div>` : ''}
    <div class="card"><h2>העלאת מסמך</h2><form id="arf" class="form">
      <label class="f">סוג<select name="kind">${Object.entries(kinds).map(([k, l]) => `<option value="${k}">${e(l)}</option>`).join('')}</select></label>
      <label class="f">שנה<input name="year" type="number" min="2000" max="2100" value="${new Date().getFullYear() - 1}"></label>
      <label class="f">כותרת (לא חובה)<input name="title" placeholder="למשל: דוחות כספיים מבוקרים 2024"></label>
      <label class="f">קבצים (PDF / אקסל)<input name="files" type="file" multiple required></label></form>
      <div class="actions"><button class="primary" id="arup">⬆ העלה</button></div></div>
    ${list.length ? years.map(y => `<div class="card"><h2>${y || 'ללא שנה'}</h2><div class="table-wrap"><table><tr><th>סוג</th><th>מסמך</th><th>גודל</th><th></th></tr>
      ${list.filter(d => (d.year || 0) === y).map(d => `<tr><td><span class="pill info">${e(kinds[d.kind] || d.kind)}</span></td><td><a href="/api/archive/${d.id}/file" target="_blank" rel="noopener">${e(d.title)}</a></td><td class="small muted">${kb(d.size || 0)}</td>
        <td>${state.user?.role === 'admin' ? `<button class="small" data-del="${d.id}">מחק</button>` : ''}</td></tr>`).join('')}</table></div></div>`).join('')
      : '<div class="card empty">עוד אין מסמכים בארכיון של החברה הזו.</div>'}`;
  $('#arup').onclick = async () => {
    const f = $('#arf'); if (!f.reportValidity()) return;
    const fd = new FormData(f);
    try { const r = await fetch(C('/archive'), { method: 'POST', body: fd }).then(x => x.json()); if (r.error) throw new Error(r.error); toast(`נוספו ${r.added}${r.dup ? ` · ${r.dup} כבר היו` : ''}`); render(); } catch (ex) { fail(ex); }
  };
  $$('[data-del]', el).forEach(b => b.onclick = async () => { if (!confirmInline(b)) return; await del(`/api/archive/${b.dataset.del}`); render(); });
  if ($('#miGo', el)) $('#miGo', el).onclick = async () => {
    const b = $('#miGo', el); b.disabled = true; b.textContent = 'מייבא…';
    try {
      const j = await post('/api/admin/mail-import');
      const poll = async () => {
        const r = await api('/api/admin/mail-import?job=' + j.id); const s = r.job || {};
        $('#miSt', el).textContent = `${s.done || 0} מתוך ${s.total || 0}${s.current ? ' · ' + s.current : ''}`;
        if (s.status === 'running') return setTimeout(poll, 2500);
        toast(s.status === 'done' ? `נוספו ${s.added} מסמכים${s.missing && s.missing.length ? ` · ${s.missing.length} לא נמצאו` : ''}` : 'שגיאה: ' + s.error, s.status !== 'done');
        if (s.missing && s.missing.length) console.log('לא נמצאו:', s.missing);
        render();
      };
      poll();
    } catch (ex) { fail(ex); b.disabled = false; b.textContent = 'נסה שוב'; }
  };
}

// ---------- בעלי מניות וחברות קשורות ----------
async function pageRelated(el) {
  const d = await api('/api/related');
  const { parties, matrix, checks, agreements, rate } = d;
  const people = parties.filter(p => p.kind !== 'company');
  const sign = (b) => b > 0 ? `<span class="neg">חייב לחברה ${money(b)}</span>` : b < 0 ? `<span class="pos">החברה חייבת לו ${money(-b)}</span>` : '<span class="muted">0</span>';
  const cd = await api('/api/cards');
  const qEnd = (() => { const t = today(); const y = Number(t.slice(0, 4)), m = Number(t.slice(5, 7)); const qm = Math.floor((m - 1) / 3) * 3; return qm === 0 ? `${y - 1}-12-31` : `${y}-${String(qm).padStart(2, '0')}-${new Date(y, qm, 0).getDate()}`; })();
  el.innerHTML = `<div class="row between"><h1>בעלי מניות וחברות קשורות</h1><div class="row"><a class="btn" target="_blank" href="/api/related/quarter/print?to=${qEnd}">📄 דוח רבעוני (רבעון שעבר)</a><a class="btn" target="_blank" href="/api/related/quarter/print">📄 הרבעון הנוכחי</a><button id="addp">+ בעל מניות / צד קשור</button><button id="agr" class="primary">📝 הסכם הלוואה</button></div></div>
    ${matrix.people.map(p => `<div class="card"><h2>${e(p.name)} — התמונה המלאה</h2><div class="grid c3">
      <div class="stat">החברות חייבות לו<b class="pos">${money(p.owedToHim)}</b></div><div class="stat">הוא חייב לחברות<b class="neg">${money(p.heOwes)}</b></div>
      <div class="stat">נטו<b>${p.net >= 0 ? 'מגיע לו ' + money(p.net) : 'הוא חייב ' + money(-p.net)}</b></div></div></div>`).join('')}
    ${checks.length ? `<div class="card"><h2>⚠️ חשיפות מס</h2>${checks.map(c => `<div class="alert ${c.type === '3t1' ? 'bad' : 'warn'} small">${e(c.text)}</div>`).join('')}<p class="small muted">ריבית סעיף 3(ט) השנה: ${rate}%. ההחלטה מה לעשות — עם רו"ח.</p></div>` : ''}
    <div class="card"><h2>מי חייב למי</h2>${matrix.rows.length ? `<div class="table-wrap"><table><tr><th>חברה</th><th>מול</th><th>יתרה</th></tr>
      ${matrix.rows.map(r => `<tr><td>${e(r.company)}</td><td>${e(r.party)}</td><td>${sign(r.balance)}</td></tr>`).join('')}</table></div>`
      : '<div class="empty">עוד אין יתרות. מתחילים מיתרות הפתיחה שבדוח המבוקר האחרון (למטה), ואז משייכים העברות.</div>'}
      ${matrix.mismatches.length ? `<h3>אי-התאמות בין החברות</h3>${matrix.mismatches.map(m => `<div class="alert warn small">${e(m.a)} רושמת מול ${e(m.b)} ${money(m.aSays)}, והצד השני רושם ${money(m.bSays)}. הפרש ${money(m.diff)}.</div>`).join('')}` : ''}</div>
    <div class="card"><h2>💳 כרטיסי אשראי — של מי כל כרטיס</h2>
      <p class="small">כשחשבונית שולמה בכרטיס של ישות אחרת, התוכנה רושמת לבד מי חייב למי: קנית לחברה בכרטיס הפרטי ← החברה חייבת לך (הלוואת בעלים). הוצאה פרטית בכרטיס של החברה ← אתה חייב לחברה. מספיק להגדיר כאן 4 ספרות אחרונות של כל כרטיס.</p>
      <p class="small muted">💡 גוגל פיי, אפל פיי וארנקים אחרים מציגים לפעמים 4 ספרות אחרות מהכרטיס עצמו (בעיקר בחודשים הראשונים של כרטיס חדש). מוסיפים גם אותן כשורה נוספת לאותה ישות, עם כינוי "ארנק דיגיטלי" — וכך שני המספרים מזוהים.</p>
      ${cd.job && cd.job.running ? `<div class="alert info small">קורא מחדש מסמכים ישנים כדי למצוא מספרי כרטיסים: ${cd.job.done} מתוך ${cd.job.total} (נמצאו ${cd.job.found}). אפשר להמשיך לעבוד — רעננו בעוד כמה דקות.</div>`
        : state.user?.role === 'admin' && state.features?.ai ? `<div class="row"><button class="small" id="cdreread">🔍 חפש מספרי כרטיסים במסמכים הישנים</button>${cd.job && cd.job.finished ? `<span class="small muted">בפעם הקודמת: נקראו ${cd.job.done}, נמצאו ${cd.job.found}.</span>` : ''}</div>` : ''}
      ${cd.cards.filter(k => k.active).length ? `<table><tr><th>כרטיס</th><th>של</th><th>כינוי</th><th></th></tr>${cd.cards.filter(k => k.active).map(k => `<tr><td>💳 ${e(k.last4)}</td><td>${k.entity_type === 'household' ? '🏡 ' : ''}${e(k.company)}</td><td>${e(k.label || '')}</td><td><button class="small" data-dc="${k.id}">הסר</button></td></tr>`).join('')}</table>` : ''}
      ${cd.detected && cd.detected.length ? `<div class="alert info" style="margin-top:8px"><b>התוכנה מצאה ${cd.detected.length} כרטיסים</b> בפירוטי האשראי ובחשבוניות שכבר אושרו. מסמנים את הנכונים ולוחצים "הוסף מסומנים". אפשר לשנות לכל כרטיס של מי הוא.
        <table style="margin-top:6px"><tr><th></th><th>כרטיס</th><th>של</th><th>נמצא ב</th><th>מופיע גם אצל</th></tr>${cd.detected.map((x, i) => `<tr><td><input type="checkbox" data-dt="${i}" ${x.sure ? 'checked' : ''}></td><td>💳 ${e(x.last4)}</td>
          <td><select data-dtc="${i}">${state.companies.map(c => `<option value="${c.id}" ${c.id === x.company_id ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select>${x.wallet ? ' <span class="pill info">ארנק</span>' : ''}</td>
          <td class="small">${e(x.sources.join(', '))} · ${x.count}</td><td class="small">${e(x.others.join(', ')) || '—'}</td></tr>`).join('')}</table>
        <div class="actions"><button class="primary" id="dtadd">הוסף מסומנים</button></div></div>` : ''}
      <form id="cdf" class="form c3" style="margin-top:8px"><label class="f">4 ספרות אחרונות<input name="last4" inputmode="numeric" maxlength="4" required placeholder="1234"></label>
        <label class="f">של מי הכרטיס<select name="company_id">${state.companies.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}</select></label>
        <label class="f">כינוי<input name="label" placeholder="למשל: ויזה פרטי של רמי"></label></form>
      <div class="actions"><button id="cdadd">+ הוסף כרטיס</button></div>
      ${cd.cross.length ? `<h3>תשלומים אחרונים בכרטיס של ישות אחרת</h3><table><tr><th>תאריך</th><th>ההוצאה של</th><th>שולם בכרטיס של</th><th>ספק</th><th>סכום</th><th>נרשם אצל המשלם</th></tr>${cd.cross.slice(0, 15).map(x => `<tr><td>${fmtDate(x.date)}</td><td>${e(x.expense_company)}</td><td>${e(x.payer_company)}${x.last4 ? ' · ' + e(x.last4) : ''}</td><td>${e(x.contact_name || '')}</td><td>${money(x.amount)}</td><td>${x.entry_payer ? '✓' : '<span class="muted small">כשיגיע פירוט הכרטיס</span>'}</td></tr>`).join('')}</table>` : ''}
    </div>
    <div class="card"><h2>1. יתרות פתיחה מהדוח המבוקר</h2><p class="small">פותחים את הדוח המבוקר האחרון של כל חברה (בארכיון הדוחות), מוצאים בביאורים את "בעלי מניות" / "חברות קשורות", ומכניסים כאן את היתרה ליום המאזן. זו נקודת ההתחלה שרו"ח כבר חתם עליה.</p>
      <form id="opf" class="form"><label class="f">חברה<select name="company_id">${state.companies.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}</select></label>
      <label class="f">מול<select name="party_id">${parties.map(p => `<option value="${p.id}">${e(p.name)}</option>`).join('')}</select></label>
      <label class="f">ליום<input type="date" name="date" value="${new Date().getFullYear() - 1}-01-01"></label>
      <label class="f">סכום (₪)<input name="amount" type="number" step="0.01" required></label>
      <label class="f">כיוון<select name="dir"><option value="1">הצד חייב לחברה</option><option value="-1">החברה חייבת לצד</option></select></label>
      <label class="f">מקור<input name="note" placeholder="למשל: ביאור 7 לדוח 2024"></label></form>
      <div class="actions"><button class="primary" id="opgo">רשום יתרת פתיחה</button></div></div>
    <div class="card"><h2>2. העברות שמחכות לשיוך</h2><div id="trf" class="small muted">טוען…</div></div>
    <div class="card"><h2>בעלי מניות</h2>${people.length ? `<table><tr><th>שם</th><th>ת.ז</th><th>החזקות</th><th>זיהוי בבנק</th><th></th></tr>${people.map(p => `<tr><td>${e(p.name)}</td><td>${e(p.id_number || '')}</td><td class="small">${p.holdings.map(h => `${e(h.company)} ${h.percent}%`).join(' · ') || '—'}</td><td class="small">${e(p.hints || '')}</td><td><button class="small" data-ep="${p.id}">עריכה</button></td></tr>`).join('')}</table>` : '<div class="empty">הוסף את עצמך כבעל מניות, עם האחוזים בכל חברה ומילים לזיהוי בבנק (שם, מספר החשבון הפרטי).</div>'}</div>
    <div class="card"><h2>הסכמי הלוואה</h2>${agreements.length ? `<table><tr><th>תאריך</th><th>חברה</th><th>צד</th><th>כיוון</th><th>סכום</th><th></th></tr>${agreements.map(a => `<tr><td>${fmtDate(a.date)}</td><td>${e(a.company)}</td><td>${e(a.party)}</td><td>${a.direction === 'to_party' ? 'החברה מלווה' : 'הצד מלווה לחברה'}</td><td>${money(a.amount)}</td><td><a class="btn small" target="_blank" href="/api/related/agreements/${a.id}/print">🖨 הסכם</a></td></tr>`).join('')}</table>` : '<div class="empty">אין עדיין הסכמים.</div>'}</div>`;
  const partyModal = (p) => modal(p ? 'עריכת בעל מניות' : 'בעל מניות / צד קשור', `<form id="pf" class="form">
      <label class="f">שם<input name="name" required value="${e(p ? p.name : '')}"></label><label class="f">ת.ז / ח.פ<input name="id_number" value="${e(p ? p.id_number : '')}"></label>
      <label class="f">סוג<select name="kind"><option value="person">אדם (בעל מניות / קרוב)</option><option value="external" ${p && p.kind === 'external' ? 'selected' : ''}>חברה קשורה חיצונית</option></select></label>
      <label class="f full">מילים לזיהוי בתנועות בנק (מופרדות בפסיק)<input name="hints" placeholder="למשל: ישראל ישראלי, ישראלי ישראל, 123456" value="${e(p ? p.hints : '')}"></label>
      <label class="f full">כתובת (להסכמים)<input name="address" value="${e(p ? p.address : '')}"></label>
      <div class="full"><b>אחוזי החזקה</b>${state.companies.map(c => { const h = p && p.holdings.find(x => x.company_id === c.id); return `<div class="row small"><span style="width:240px">${e(c.name)}</span><input type="number" step="0.01" min="0" max="100" data-h="${c.id}" value="${h ? h.percent : ''}" style="width:90px"> %</div>`; }).join('')}</div></form>
      <div class="actions"><button class="primary" id="ps">שמור</button><button data-close>ביטול</button></div>`, { wide: true, onOpen: (m, close) => $('#ps', m).onclick = async () => {
        const f = $('#pf', m); if (!f.reportValidity()) return; const d = formData(f);
        d.holdings = $$('[data-h]', m).map(i => ({ company_id: Number(i.dataset.h), percent: Number(i.value || 0) })); if (p) d.id = p.id;
        try { await post('/api/related/parties', d); close(); render(); } catch (ex) { fail(ex); } } });
  $('#addp').onclick = () => partyModal(null);
  if ($('#dtadd')) $('#dtadd').onclick = async () => { const cards = cd.detected.map((x, i) => ({ x, i })).filter(({ i }) => $(`[data-dt="${i}"]`).checked).map(({ x, i }) => ({ last4: x.last4, company_id: Number($(`[data-dtc="${i}"]`).value), label: x.wallet ? 'ארנק דיגיטלי' : null }));
    if (!cards.length) return toast('לא סומן כרטיס', true); try { const r = await post('/api/cards/bulk', { cards }); toast(`נוספו ${r.added} כרטיסים`); render(); } catch (ex) { fail(ex); } };
  if ($('#cdreread')) $('#cdreread').onclick = async () => { if (!confirm('לקרוא מחדש את המסמכים הישנים כדי לשלוף מהם מספרי כרטיסים? זה עולה כמה דולרים בחשבון ה-AI.')) return; try { const j = await post('/api/cards/reread'); toast(`התחלתי: ${j.total} מסמכים`); render(); } catch (ex) { fail(ex); } };
  $('#cdadd').onclick = async () => { const f = $('#cdf'); if (!f.reportValidity()) return; try { await post('/api/cards', formData(f)); toast('הכרטיס נוסף'); render(); } catch (ex) { fail(ex); } };
  $$('[data-dc]', el).forEach(b => b.onclick = async () => { if (!confirm('להסיר את הכרטיס?')) return; try { await api('/api/cards/' + b.dataset.dc, { method: 'DELETE' }); render(); } catch (ex) { fail(ex); } });
  $$('[data-ep]', el).forEach(b => b.onclick = () => partyModal(people.find(p => p.id == b.dataset.ep)));
  $('#opgo').onclick = async () => { const f = $('#opf'); if (!f.reportValidity()) return; const d = formData(f);
    try { await post('/api/related/opening', { company_id: d.company_id, party_id: d.party_id, date: d.date, amount: Number(d.amount) * Number(d.dir), note: d.note }); toast('נרשם'); render(); } catch (ex) { fail(ex); } };
  $('#agr').onclick = () => modal('הסכם הלוואה', `<form id="af" class="form">
      <label class="f">חברה<select name="company_id">${state.companies.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}</select></label>
      <label class="f">מול<select name="party_id">${parties.map(p => `<option value="${p.id}">${e(p.name)}</option>`).join('')}</select></label>
      <label class="f">מי מלווה<select name="direction"><option value="to_party">החברה מלווה לצד</option><option value="from_party">הצד מלווה לחברה</option></select></label>
      <label class="f">סכום (₪)<input name="amount" type="number" step="0.01" required></label><label class="f">תאריך<input type="date" name="date" value="${today()}" required></label>
      <label class="f">ריבית<select name="interest_mode"><option value="section3t">לפי סעיף 3(ט) (${rate}% השנה)</option><option value="none">בלי ריבית</option><option value="fixed">ריבית קבועה</option></select></label>
      <label class="f">שיעור קבוע (%)<input name="interest_rate" type="number" step="0.01"></label>
      <label class="f">תקופה בחודשים (ריק = לפי דרישה)<input name="term_months" type="number"></label>
      <div class="full hint">כשהחברה מלווה לבעל מניות — חובה ריבית של 3(ט) לפחות, אחרת היא נזקפת כהכנסה. כשבעל המניות מלווה לחברה — אפשר בלי ריבית.</div></form>
      <div class="actions"><button class="primary" id="ag">צור הסכם להדפסה</button><button data-close>ביטול</button></div>`, { wide: true, onOpen: (m, close) => $('#ag', m).onclick = async () => {
        const f = $('#af', m); if (!f.reportValidity()) return;
        try { const r = await post('/api/related/agreements', formData(f)); close(); window.open(`/api/related/agreements/${r.id}/print`, '_blank'); render(); } catch (ex) { fail(ex); } } });
  // העברות לשיוך
  const t = await api('/api/related/transfers');
  const pOpts = (excl) => parties.filter(p => p.company_id !== excl).map(p => `<option value="${p.id}">${e(p.name)}</option>`).join('');
  $('#trf').innerHTML = (t.pairs.length || t.single.length) ? `${t.pairs.length ? `<h3>העברות בין החברות (נמצאו בשני הצדדים)</h3><table><tr><th>תאריך</th><th>מ־</th><th>אל</th><th>סכום</th><th></th></tr>${t.pairs.map((p, i) => `<tr><td>${fmtDate(p.out.date)}</td><td>${e(p.out.company)}</td><td>${e(p.in.company)}</td><td>${money(p.amount)}</td><td><button class="primary small" data-pair="${i}">רשום בשתי החברות</button></td></tr>`).join('')}</table>` : ''}
    ${t.single.length ? `<h3>תנועות שנראות כמו העברה לבעל מניות / חברה קשורה</h3><table><tr><th>תאריך</th><th>חברה</th><th>תיאור</th><th>סכום</th><th>מול</th><th></th></tr>${t.single.map((x, i) => `<tr><td>${fmtDate(x.txn.date)}</td><td>${e(x.txn.company)}</td><td class="small">${e(x.txn.description)}</td><td>${money(x.txn.amount)}</td><td><select data-sp="${i}">${pOpts(x.txn.company_id).replace(`value="${x.party.id}"`, `value="${x.party.id}" selected`)}</select></td><td><button class="small primary" data-one="${i}">שייך</button></td></tr>`).join('')}</table>` : ''}`
    : 'אין כרגע העברות שמחכות. אחרי שמושכים תנועות בנק בכל החברות, ההעברות ביניהן יופיעו כאן לבד.';
  $$('[data-pair]', el).forEach(b => b.onclick = async () => { const p = t.pairs[b.dataset.pair]; try { await post('/api/related/pair', { out_id: p.out.id, in_id: p.in.id }); toast('נרשם בשתי החברות'); render(); } catch (ex) { fail(ex); } });
  $$('[data-one]', el).forEach(b => b.onclick = async () => { const x = t.single[b.dataset.one]; try { await post('/api/related/post', { company_id: x.txn.company_id, txn_id: x.txn.id, party_id: $(`[data-sp="${b.dataset.one}"]`).value }); toast('שויך'); render(); } catch (ex) { fail(ex); } });
}

// ---------- מרכז תשלומים ----------
async function pageBills(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || ''); const status = q.get('s') || 'open';
  const d = await api('/api/bills?status=' + status);
  const kOpts = (sel) => Object.entries(d.kinds).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${e(v.label)}</option>`).join('');
  const total = d.list.filter(b => b.status === 'open').reduce((s, b) => s + (b.amount || 0), 0);
  el.innerHTML = `<div class="row between"><h1>מרכז תשלומים</h1><div class="row"><a class="btn ${status === 'open' ? 'primary' : ''}" href="#/bills">לתשלום</a><a class="btn ${status === 'paid' ? 'primary' : ''}" href="#/bills?s=paid">שולם</a><button id="badd" class="primary">+ חשבון לתשלום</button></div></div>
    <div class="alert info small">חשבונות שמגיעים במייל או בווטסאפ (חשמל, ארנונה, מים, טסט, דוחות) נכנסים לכאן לבד אחרי הקריאה בתיבת הקליטה. הכפתור "לתשלום" פותח את דף התשלום הרשמי. התוכנה לא מעבירה כסף בעצמה — לזה צריך רישיון מבנק ישראל.</div>
    ${status === 'open' && d.list.length ? `<div class="grid c3"><div class="stat">פתוח לתשלום<b>${money(total)}</b></div><div class="stat">באיחור<b class="${d.list.some(b => b.overdue) ? 'neg' : ''}">${d.list.filter(b => b.overdue).length}</b></div><div class="stat">בשבוע הקרוב<b>${d.list.filter(b => b.days_left != null && b.days_left >= 0 && b.days_left <= 7).length}</b></div></div>` : ''}
    <div class="card">${d.list.length ? `<div class="table-wrap"><table><tr><th>מועד אחרון</th><th>למי</th><th>סוג</th><th>ישות</th><th>מספר לתשלום</th><th>סכום</th><th></th></tr>
      ${d.list.map(b => `<tr class="${b.overdue ? 'late' : ''}"><td>${b.due_date ? fmtDate(b.due_date) : '—'}${b.overdue ? ' <span class="pill bad">באיחור</span>' : b.days_left != null && b.days_left <= 7 && b.status === 'open' ? ` <span class="pill warn">${b.days_left === 0 ? 'היום' : b.days_left === 1 ? 'מחר' : b.days_left + ' ימים'}</span>` : ''}</td>
        <td>${e(b.payee)}</td><td>${e(b.kind_label)}</td><td>${e(b.company || '—')}</td>
        <td>${b.ref ? `<b dir="ltr">${e(b.ref)}</b> <button class="small" data-cp="${e(b.ref)}" title="העתק">📋</button>` : ''}</td><td>${b.amount ? money(b.amount) : ''}</td>
        <td class="nowrap">${b.status === 'open' ? `${b.pay_url ? `<a class="btn small primary" target="_blank" rel="noopener" href="${e(b.pay_url)}">לתשלום ←</a>` : `<button class="small" data-eb="${b.id}">+ קישור לתשלום</button>`}
          <button class="small" data-paid="${b.id}">✓ שולם</button><button class="small" data-eb="${b.id}">עריכה</button>` : `<span class="muted small">שולם ${b.paid_at ? fmtDate(b.paid_at.slice(0, 10)) : ''}</span> <button class="small" data-reopen="${b.id}">החזר</button>`}</td></tr>`).join('')}</table></div>`
      : `<div class="empty">${status === 'open' ? 'אין חשבונות פתוחים. 🎉' : 'אין כאן כלום.'}</div>`}</div>
    <div class="card"><h2>תשלומים לרשות המסים</h2><p class="small">מע"מ ומקדמות מופיעים ב"מה צריך לעשות" עם הסכום. משלמים בדפים הרשמיים:</p>
      <div class="row"><a class="btn" target="_blank" rel="noopener" href="${e(d.tax.vat)}">דיווח ותשלום מע"מ</a><a class="btn" target="_blank" rel="noopener" href="${e(d.tax.advance)}">מקדמות מס הכנסה</a><a class="btn" target="_blank" rel="noopener" href="${e(d.kinds.fine.url)}">קנסות ודוחות (המרכז לגביית קנסות)</a><a class="btn" target="_blank" rel="noopener" href="${e(d.kinds.vehicle_license.url)}">אגרת רישוי רכב</a></div></div>`;
  const billModal = (b) => modal(b ? 'עריכת חשבון' : 'חשבון לתשלום', `<form id="bf" class="form">
      <label class="f">למי משלמים<input name="payee" required value="${e(b ? b.payee : '')}" placeholder="למשל: עיריית אופקים"></label>
      <label class="f">סוג<select name="kind">${kOpts(b ? b.kind : 'other')}</select></label>
      <label class="f">ישות<select name="company_id"><option value="">—</option>${state.companies.map(c => `<option value="${c.id}" ${b && b.company_id === c.id ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
      <label class="f">מספר לתשלום (חוזה / נכס / דוח)<input name="ref" value="${e(b ? b.ref : '')}"></label>
      <label class="f">סכום (₪)<input name="amount" type="number" step="0.01" value="${b && b.amount ? b.amount / 100 : ''}"></label>
      <label class="f">מועד אחרון<input type="date" name="due_date" value="${e(b ? b.due_date : '')}"></label>
      <label class="f full">קישור לדף התשלום הרשמי<input name="pay_url" dir="ltr" value="${e(b && b.pay_url ? b.pay_url : '')}" placeholder="https://"><span class="hint">נשמר לנותן השירות הזה, ויופיע לבד בחשבון הבא שלו.</span></label></form>
      <div class="actions"><button class="primary" id="bs">שמור</button><button data-close>ביטול</button></div>`, { wide: true, onOpen: (m, close) => $('#bs', m).onclick = async () => {
        const f = $('#bf', m); if (!f.reportValidity()) return; const x = formData(f); if (b) x.id = b.id;
        if (x.pay_url && !/^https:\/\//.test(x.pay_url)) return toast('קישור צריך להתחיל ב-https://', true);
        try { await post('/api/bills', x); close(); render(); } catch (ex) { fail(ex); } } });
  $('#badd').onclick = () => billModal(null);
  $$('[data-eb]', el).forEach(x => x.onclick = () => billModal(d.list.find(b => b.id == x.dataset.eb)));
  $$('[data-paid]', el).forEach(x => x.onclick = async () => { await post(`/api/bills/${x.dataset.paid}/status`, { status: 'paid' }); toast('סומן כשולם. את הקבלה מעלים לתיבת הקליטה.'); render(); });
  $$('[data-reopen]', el).forEach(x => x.onclick = async () => { await post(`/api/bills/${x.dataset.reopen}/status`, { status: 'open' }); render(); });
  $$('[data-cp]', el).forEach(x => x.onclick = () => { navigator.clipboard?.writeText(x.dataset.cp); toast('הועתק'); });
}

// ---------- כל שקל ----------
async function pageOptimize(el) {
  const d = await api('/api/optimize');
  const ICON = { refund: '💸', deadline: '⏳', yearend: '📅', allocation: '🧾', no_invoice: '📄', vat_partial: '🚗', section3t: '⚖️', section3t1: '⚠️' };
  el.innerHTML = `<h1>כל שקל — מה עוד אפשר לקבל</h1>
    <p class="muted">רשימה אחת של כסף שאפשר עוד להחזיר או לחסוך, בכל הישויות: מע"מ שלא קוזז, החזרי מס, וחובות בין הבעלים לחברות שעלולים לעלות במס.</p>
    ${d.items.length ? `<div class="grid c3"><div class="stat">פוטנציאל (הערכה)<b class="pos">${money(d.total)}</b></div><div class="stat">פריטים<b>${d.items.length}</b></div><div class="stat">דחוף<b class="${d.items.some(i => i.urgent) ? 'neg' : ''}">${d.items.filter(i => i.urgent).length}</b></div></div>
      ${d.items.map(i => `<div class="card" style="${i.urgent ? 'border-right:4px solid #dc2626' : ''}"><div class="row between"><h3 style="margin:0">${ICON[i.kind] || '•'} ${e(i.title)}</h3>${i.amount ? `<b class="pos">${money(i.amount)}</b>` : ''}</div>
        <div class="muted small">${e(i.company)}</div><p>${e(i.action)}</p>
        <div class="row">${i.route ? `<a class="btn small" data-go="${i.company_id}" data-r="${i.route}">לטיפול ←</a>` : ''}${i.link ? `<a class="btn small" target="_blank" rel="noopener" href="${e(i.link)}">לאתר רשות המסים</a>` : ''}</div></div>`).join('')}`
      : '<div class="card empty">לא נמצא כרגע כסף שנשאר על השולחן. 🎉</div>'}
    <p class="small muted">${e(d.disclaimer)}</p>`;
  $$('[data-go]', el).forEach(a => a.onclick = async () => { state.cid = Number(a.dataset.go); localStorage.setItem('cid', state.cid); await loadAccounts(); location.hash = '#/' + a.dataset.r; render(); });
}

// ---------- משק בית: החזרי מס ----------
async function pageHousehold(el) {
  const homes = state.companies.filter(c => c.entity_type === 'household');
  if (!homes.length) { el.innerHTML = `<div class="card"><h1>משק בית</h1><p>עוד לא נפתח משק בית. פותחים "+ חברה חדשה…" ובוחרים סוג "משק בית (פרטי)".</p></div>`; return; }
  const h = isHome() ? company() : homes[0];
  const d = await api(`/api/c/${h.id}/household/refund`);
  const yr = (y) => `<div class="card"><div class="row between"><h2 style="margin:0">שנת ${y.year}</h2>${y.total ? `<b class="pos">החזר משוער: ${money(y.total)}</b>` : '<span class="muted">לא נרשם מה שמזכה</span>'}</div>
    <table><tr><th>מה</th><th>נרשם</th><th>זיכוי משוער</th><th>הסבר</th></tr>${y.items.map(i => `<tr><td>${e(i.title)}</td><td>${i.amount ? money(i.amount) : '—'}</td><td>${i.credit ? money(i.credit) : '—'}</td><td class="small">${e(i.note)}${i.warn ? `<div class="alert warn small" style="margin:4px 0 0">${e(i.warn)}</div>` : ''}</td></tr>`).join('')}</table></div>`;
  el.innerHTML = `<div class="row between"><h1>🏡 ${e(h.name)} — החזרי מס</h1><a class="btn primary" target="_blank" rel="noopener" href="${e(d.link)}">להגשת בקשה להחזר (טופס 135) ←</a></div>
    <div class="alert warn">⏳ שנת ${d.closing.year} נסגרת להחזר מס ב-${fmtDate(d.closing.date)}. אחרי התאריך הזה כבר אי אפשר לבקש עליה החזר.</div>
    <p class="muted">איך זה עובד: מעלים לתיבת הקליטה קבלות על תרומות, אישורים שנתיים מחברות הביטוח והפנסיה וטופסי 106, ומשייכים אותם ל"${e(h.name)}". התוכנה מחשבת כמה מגיע בכל שנה.</p>
    ${yr(d.current)}${d.years.map(yr).join('')}
    <p class="small muted">${e(d.disclaimer)}</p>`;
}

// ---------- חיסכון וחריגים ----------
async function pageSavings(el) {
  const [g, c] = await Promise.all([api('/api/savings'), api(C('/savings'))]);
  const dormant = g.costs.filter(x => x.dormant);
  el.innerHTML = `<h1>חיסכון וחריגים</h1>
    <div class="card"><h2>כמה עולה להחזיק כל חברה (12 חודשים אחרונים)</h2><div class="table-wrap"><table><tr><th>חברה</th><th>הכנסות</th><th>הוצאות</th><th>רו"ח / הנה"ח</th><th>בנק</th><th>אגרות</th><th></th></tr>
      ${g.costs.map(x => `<tr><td>${e(x.name)}${x.active ? '' : ' <span class="pill">לא פעילה</span>'}</td><td>${money(x.income)}</td><td>${money(x.expenses)}</td><td>${money(x.cpa)}</td><td>${money(x.bank)}</td><td>${money(x.fees)}</td><td class="small">${x.hint ? `<span class="pill warn">${e(x.hint)}</span>` : ''}</td></tr>`).join('')}</table></div>
      ${dormant.length ? `<div class="alert info small">${dormant.length} חברות בלי הכנסות בשנה האחרונה. כל אחת עדיין עולה אגרה שנתית, דוח שנתי ושכ"ט. סגירה או הקפאה — החלטה עם רו"ח.</div>` : ''}
      <p class="small muted">רו"ח: הסכום שנרשם בשנה האחרונה. כשהתוכנה מכינה את הדיווחים החודשיים, נשאר לרו"ח בעיקר המאזן השנתי — בסיס טוב למשא ומתן על השכ"ט.</p></div>
    <div class="card"><h2>תשלומים בלי חשבונית — ${e(company().name)}</h2>${c.noInvoice.list.length ? `<p>${c.noInvoice.list.length} תשלומים בסך ${money(c.noInvoice.total)} נרשמו כהוצאה בלי חשבונית. מע"מ שלא קוזז: <b>${money(c.noInvoice.vatLost)}</b>.</p>
      <div class="table-wrap"><table><tr><th>תאריך</th><th>תיאור</th><th>סכום</th><th>מע"מ אבוד</th><th></th></tr>${c.noInvoice.list.slice(0, 60).map(x => `<tr><td>${fmtDate(x.date)}</td><td class="small">${e(x.description)}</td><td>${money(x.amount)}</td><td>${money(x.vatLost)}</td><td><a class="btn small" href="mailto:?subject=${encodeURIComponent('בקשה לחשבונית מס')}&body=${encodeURIComponent(`שלום,\n\nבתאריך ${new Date(x.date).toLocaleDateString('he-IL')} שילמנו לכם ${(x.amount / 100).toLocaleString('he-IL')} ₪ (${x.description}).\nנודה לשליחת חשבונית מס על התשלום לכתובת זו.\n\nתודה,\n${company().name}`)}">בקש חשבונית</a></td></tr>`).join('')}</table></div>` : '<div class="empty">אין תשלומים כאלה 👍</div>'}</div>
    <div class="card"><h2>גבייה — ${e(company().name)}</h2>${c.receivables.list.length ? `<div class="grid c4">${['0-30', '31-45', '46-60', '60+'].map(k => `<div class="stat">${k} ימים<b class="${k === '60+' ? 'neg' : ''}">${money(c.receivables.buckets[k] || 0)}</b></div>`).join('')}</div>
      <div class="table-wrap"><table><tr><th>לקוח</th><th>חשבונית</th><th>תאריך</th><th>ימים באיחור</th><th>פתוח</th><th>תזכורות</th><th></th></tr>${c.receivables.list.map(x => `<tr><td>${e(x.contact_name)}</td><td>${e(x.number)}</td><td>${fmtDate(x.date)}</td><td>${x.age < 0 ? `<span class="muted small">עוד ${-x.age} ימים</span>` : x.age}</td><td>${money(x.open)}</td><td class="small">${x.reminders || 0}${x.reminded_at ? ' · אחרונה ' + fmtDate(x.reminded_at.slice(0, 10)) : ''}</td><td>${x.age > 30 ? `<button class="small primary" data-rem="${x.id}" data-mail="${e(x.email || '')}">שלח תזכורת</button>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="empty">אין חשבוניות פתוחות.</div>'}</div>
    <div class="card"><h2>עמלות בנק</h2>${g.bank.fees.length ? `<table>${g.bank.fees.map(f => `<tr><td>${e(f.account)}</td><td>${money(f.yearly)} בשנה</td></tr>`).join('')}</table><p class="small muted">עם הסכום ביד מתמקחים מול הבנק על מסלול עמלות.</p>` : '<div class="empty">אין עדיין תנועות בנק לניתוח.</div>'}</div>
    <div class="card"><h2>מנויים וחיובים חוזרים</h2>${g.bank.subs.length ? `<table><tr><th>חיוב</th><th>לחודש</th><th>לשנה</th><th>חברות</th></tr>${g.bank.subs.slice(0, 40).map(x => `<tr><td class="small">${e(x.name)}</td><td>${money(x.monthly)}</td><td>${money(x.yearly)}</td><td class="small">${x.companies.map(e).join(', ')}${x.duplicate ? ' <span class="pill bad">כפול?</span>' : ''}</td></tr>`).join('')}</table>` : '<div class="empty">אין עדיין תנועות כרטיס/בנק לניתוח.</div>'}</div>
    <div class="card"><h2>ריבית על איחור ברשויות</h2><p class="small">בכל דיווח באיחור במסך "מה צריך לעשות" מוצגת הערכת ריבית והפרשי הצמדה. שיעור שנתי משוער: <input id="lr" type="number" step="0.1" value="${g.lateRate}" style="width:70px">% <button class="small" id="lrs">שמור</button></p></div>`;
  $('#lrs').onclick = async () => { await put('/api/savings/late-rate', { rate: $('#lr').value }); toast('נשמר'); };
  $$('[data-rem]', el).forEach(b => b.onclick = async () => {
    const r = await api(`/api/documents/${b.dataset.rem}/reminder`);
    modal('תזכורת תשלום', `<form id="rf" class="form"><label class="f full">אל (מייל הלקוח)<input name="to" type="email" required value="${e(b.dataset.mail)}" dir="ltr"></label>
      <label class="f full">נושא<input name="subject" value="${e(r.subject)}"></label><label class="f full">תוכן<textarea name="text" rows="9">${e(r.text)}</textarea></label></form>
      <div class="actions"><button class="primary" id="rs">שלח</button><button data-close>ביטול</button></div>`, { wide: true, onOpen: (m, close) => $('#rs', m).onclick = async () => {
        const f = $('#rf', m); if (!f.reportValidity()) return;
        try { const x = await post(`/api/documents/${b.dataset.rem}/reminder`, formData(f)); if (x.mailto) location.href = x.mailto; else toast('נשלח מ-' + x.from); close(); render(); } catch (ex) { fail(ex); } } });
  });
}

// ---------- יועץ מס ומכתבי רשויות ----------
// ---------- שאל שאלת מס: תשובה רק ממקורות רשמיים במאגר ----------
function kbAnswerHtml(text, sources) {
  const byN = Object.fromEntries((sources || []).map(x => [x.n, x]));
  return e(text).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\[(\d+)\]/g, (m, n) => byN[n] ? `<a class="cite" href="${e(byN[n].url || '#')}" target="_blank" rel="noopener" title="${e(byN[n].title + ' — ' + (byN[n].heading || ''))}">[${n}]</a>` : m)
    .split(/\n{2,}/).map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}
function kbSourcesHtml(sources) {
  const used = (sources || []).filter(x => x.used);
  return used.length ? `<h3 style="margin-top:14px">מקורות</h3><ol class="small">${used.map(x => `<li value="${x.n}"><a href="${e(x.url || '#')}" target="_blank" rel="noopener">${e(x.title)} — ${e(x.heading || '')}</a></li>`).join('')}</ol>` : '';
}
async function pageAsk(el) {
  const admin = state.user?.role === 'admin';
  el.innerHTML = `<h1>🔎 שאל שאלת מס</h1>
    <p class="muted">שואלים במילים פשוטות. התשובה נבנית רק מתוך החקיקה והמסמכים הרשמיים שבמאגר, עם מקור לכל טענה. מידע כללי — לא ייעוץ מס.</p>
    <div class="card"><form id="kbf" class="grid"><textarea name="q" rows="3" placeholder="למשל: תוך כמה זמן אפשר לקזז מע״מ על חשבונית ספק?" required></textarea><div class="row"><button class="primary">שאל</button></div></form><div id="kba"></div></div>
    <div class="card"><h2>שאלות אחרונות</h2><div id="kbh" class="muted small">טוען…</div></div>
    ${admin ? '<div class="card"><h2>📚 מאגר המקורות</h2><div id="kbd" class="muted small">טוען…</div></div>' : ''}`;
  const hist = async () => {
    const qs = await api('/api/kb/questions').catch(() => []);
    $('#kbh').innerHTML = qs.length ? qs.map(q => `<details style="margin:6px 0"><summary><b>${e(q.question)}</b> <span class="muted">· ${e(q.user_name || '')} · ${e(String(q.at).slice(0, 16))}</span>${q.ok ? '' : ' <span class="pill warn">בלי מקור</span>'}</summary><div class="kb-ans">${kbAnswerHtml(q.answer, q.sources)}${kbSourcesHtml(q.sources)}</div></details>`).join('') : 'עוד לא נשאלו שאלות.';
  };
  $('#kbf').onsubmit = async (ev) => {
    ev.preventDefault(); const q = ev.target.q.value.trim(); if (!q) return;
    const b = ev.target.querySelector('button'); b.disabled = true; b.textContent = 'מחפש במקורות…';
    $('#kba').innerHTML = '<p class="muted">מחפש בחקיקה ובמסמכים ובונה תשובה — עד חצי דקה.</p>';
    try { const r = await post('/api/kb/ask', { question: q }); $('#kba').innerHTML = `<div class="kb-ans" style="margin-top:12px">${kbAnswerHtml(r.answer, r.sources)}${kbSourcesHtml(r.sources)}</div>`; hist(); }
    catch (ex) { $('#kba').innerHTML = ''; fail(ex); }
    b.disabled = false; b.textContent = 'שאל';
  };
  hist();
  if (!admin) return;
  const docsView = async () => {
    const ds = await api('/api/kb/docs');
    const laws = ds.filter(d => d.kind === 'law'), other = ds.filter(d => d.kind !== 'law');
    const row = (d) => `<tr><td>${d.url ? `<a href="${e(d.url)}" target="_blank" rel="noopener">${e(d.title)}</a>` : e(d.title)}</td><td>${e(d.area || '')}</td><td>${d.status === 'ok' ? `<span class="ok">✓ ${d.chunks} קטעים</span>` : d.status === 'error' ? `<span class="neg" title="${e(d.error || '')}">שגיאה: ${e(d.error || '')}</span>` : '<span class="muted">ממתין…</span>'}</td><td class="small">${e(String(d.fetched_at || '').slice(0, 16))}</td><td>${d.kind !== 'law' ? `<button class="small" data-kbdel="${d.id}">הסר</button>` : ''}</td></tr>`;
    $('#kbd').innerHTML = `<p class="small">חקיקה מ"ספר החוקים הפתוח" (ויקיטקסט) — מתעדכנת לבד פעם בשבוע. אפשר להוסיף חוזרים והוראות ביצוע של רשות המסים: קישור ל-PDF או לדף, או קובץ.</p>
      <div class="table-wrap"><table><tr><th>מקור</th><th>תחום</th><th>מצב</th><th>עודכן</th><th></th></tr>${[...laws, ...other].map(row).join('') || '<tr><td colspan="5" class="muted">המאגר מתמלא ברקע — רעננו בעוד דקה.</td></tr>'}</table></div>
      <form id="kbadd" class="row" style="margin-top:10px"><input name="url" dir="ltr" placeholder="https://www.gov.il/…/circular.pdf" style="flex:2" required><input name="title" placeholder="שם המסמך (למשל: חוזר מס הכנסה 5/2025)" style="flex:2"><button class="primary">הוסף קישור</button></form>
      <form id="kbup" class="row" style="margin-top:8px"><input type="file" name="file" accept="application/pdf" required><input name="title" placeholder="שם המסמך" style="flex:2"><button>העלה PDF</button></form>
      <div class="row" style="margin-top:10px"><button id="kbref">רענן את החקיקה עכשיו</button><button id="kbev">מדידת החיפוש</button><button id="kbev2">מדידה כולל מונחי חוק מהמודל (כ-2 סנט)</button></div><div id="kbevr"></div>`;
    $('#kbadd').onsubmit = async (ev) => { ev.preventDefault(); const d = formData(ev.target); const b = ev.target.querySelector('button'); b.disabled = true; b.textContent = 'מוריד וקורא…'; try { const r = await post('/api/kb/docs', d); toast(`נוסף · ${r.chunks} קטעים`); } catch (ex) { fail(ex); } docsView(); };
    $('#kbup').onsubmit = async (ev) => { ev.preventDefault(); const fd = new FormData(ev.target); const b = ev.target.querySelector('button'); b.disabled = true; b.textContent = 'קורא…'; try { const r = await api('/api/kb/docs/upload', { method: 'POST', body: fd }); toast(`נוסף · ${r.chunks} קטעים`); } catch (ex) { fail(ex); } docsView(); };
    $('#kbref').onclick = async () => { try { await post('/api/kb/refresh', {}); toast('הרענון התחיל ברקע — כמה דקות'); } catch (ex) { fail(ex); } };
    const evalRun = async (kw) => { try { $('#kbevr').innerHTML = '<p class="muted">מודד…</p>'; const r = await api('/api/kb/eval' + (kw ? '?kw=1' : '')); $('#kbevr').innerHTML = `<p style="margin-top:10px">${e(r.mode)}: <b>${r.hits} מתוך ${r.total}</b> שאלות קבועות מצאו את הסעיף הנכון ב-${r.k} התוצאות הראשונות (${r.top3} בשלוש הראשונות).</p><table class="small"><tr><th>שאלה</th><th>מצופה</th><th>מקום</th><th>3 ראשונות</th></tr>${r.rows.map(x => `<tr><td>${e(x.q)}</td><td>${e(x.expected)}</td><td class="${x.hit ? 'ok' : 'neg'}">${x.rank || '—'}</td><td>${e(x.top.join(' | '))}</td></tr>`).join('')}</table>`; } catch (ex) { fail(ex); } };
    $('#kbev').onclick = () => evalRun(false); $('#kbev2').onclick = () => evalRun(true);
    $$('[data-kbdel]', el).forEach(b => b.onclick = async () => { try { await del(`/api/kb/docs/${b.dataset.kbdel}`); docsView(); } catch (ex) { fail(ex); } });
  };
  docsView();
}

async function pageAdvisor(el) {
  el.innerHTML = `<h1>יועץ מס ומכתבי רשויות</h1>
    <div class="alert info small">ההצעות נבנות רק מהנתונים שבתוכנה ונועדו לתכנון מס חוקי. כל הצעה ותשובה — טיוטה, ולא נשלח שום דבר בלי אישור שלך. לפני ביצוע מהלך מס — רו"ח.</div>
    <div class="card"><h2>הצעות לחיסכון במס</h2><div class="row"><select id="tpc"><option value="">כל החברות</option>${state.companies.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}</select><button class="primary" id="tpgo">🧠 נתח והצע</button></div><div id="tpout" style="white-space:pre-wrap;margin-top:12px"></div></div>
    <div class="card"><h2>תשובה למכתב מרשות המסים</h2><form id="arf" class="form">
      <label class="f">חברה<select name="company_id">${state.companies.map(c => `<option value="${c.id}" ${c.id === state.cid ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
      <label class="f">המכתב (PDF או צילום)<input type="file" name="file" accept=".pdf,image/*"></label>
      <label class="f full">או הדבק את תוכן המכתב<textarea name="text" rows="4"></textarea></label>
      <label class="f full">מה אתה יודע על העניין (לא חובה)<textarea name="notes" rows="2" placeholder="למשל: הרכב משמש רק לעבודה; כבר שילמנו חלק"></textarea></label></form>
      <div class="actions"><button class="primary" id="argo">✍️ הכן טיוטת תשובה</button></div>
      <div id="arout" style="display:none"><label class="f full">טיוטה (אפשר לערוך)<textarea id="ardraft" rows="18"></textarea></label>
        <div class="row"><input id="arto" type="email" placeholder="כתובת הנמען ברשות" dir="ltr" style="flex:1"><input id="arsub" placeholder="נושא"><label class="chk small"><input type="checkbox" id="arok"> קראתי ומאשר לשלוח</label><button id="arsend" class="primary">שלח</button><button id="arcopy">העתק</button></div></div></div>`;
  $('#tpgo').onclick = async () => { const b = $('#tpgo'); b.disabled = true; b.textContent = 'מנתח…'; $('#tpout').textContent = '';
    if (!state.features?.ai) { $('#tpout').textContent = 'הניתוח האוטומטי עדיין לא פעיל בשרת הזה — מי שהתקין את המערכת מפעיל אותו (חיבורים ← בינה מלאכותית).'; b.disabled = false; b.textContent = '🧠 נתח והצע'; return; }
    try { const r = await post('/api/advisor/tax-plan', { company_id: $('#tpc').value || null }); $('#tpout').textContent = r.text; } catch (ex) { fail(ex); } b.disabled = false; b.textContent = '🧠 נתח והצע'; };
  $('#argo').onclick = async () => { const b = $('#argo'); const fd = new FormData($('#arf')); if (!fd.get('text') && !(fd.get('file') && fd.get('file').size)) return toast('צרף את המכתב או הדבק את התוכן', true);
    b.disabled = true; b.textContent = 'כותב…';
    try { const r = await fetch('/api/advisor/authority', { method: 'POST', body: fd }).then(x => x.json()); if (r.error) throw new Error(r.error); $('#ardraft').value = r.text; $('#arout').style.display = ''; } catch (ex) { fail(ex); }
    b.disabled = false; b.textContent = '✍️ הכן טיוטת תשובה'; };
  $('#arcopy').onclick = () => { navigator.clipboard.writeText($('#ardraft').value); toast('הועתק'); };
  $('#arsend').onclick = async () => { if (!$('#arok').checked) return toast('סמן שקראת ואתה מאשר', true); if (!$('#arto').value) return toast('חסרה כתובת', true);
    try { const r = await post('/api/advisor/send', { to: $('#arto').value, subject: $('#arsub').value, text: $('#ardraft').value, approved: true }); if (r.mailto) location.href = r.mailto; else toast('נשלח'); } catch (ex) { fail(ex); } };
}

async function pageJournal(el) {
  const q = qp('q') || '';
  const list = await api(C(`/entries?q=${encodeURIComponent(q)}&limit=300`));
  const SRC = { manual: 'ידני', document: 'מסמך', bank: 'בנק', payroll: 'שכר', vat: 'מע"מ', advance: 'מקדמות', import: 'מיובא', opening: 'פתיחה' };
  el.innerHTML = `<div class="row between"><h1>פקודות יומן · ${e(company().name)}</h1><button class="primary" id="newe">+ פקודה ידנית</button></div>
    <div class="card"><div class="row" style="margin-bottom:10px"><input id="q" value="${e(q)}" placeholder="חיפוש" style="width:260px"><button id="qs">חפש</button></div>
    ${list.length ? `<div class="table-wrap"><table><tr><th>תאריך</th><th>אסמכתא</th><th>פרטים</th><th>מקור</th><th>סכום</th></tr>${list.map(x => `<tr class="click" data-en="${x.id}"><td>${fmtDate(x.date)}</td><td>${e(x.ref || '')}</td><td>${e(x.description || '')}</td><td><span class="pill">${SRC[x.source] || e(x.source)}</span></td><td>${money(x.amount)}</td></tr>`).join('')}</table></div>` : '<div class="empty">אין פקודות</div>'}</div>`;
  $$('[data-en]', el).forEach(tr => tr.onclick = () => viewEntry(tr.dataset.en));
  $('#qs').onclick = () => location.hash = `#/journal?q=${encodeURIComponent($('#q').value)}`;
  $('#newe').onclick = manualEntryModal;
}

async function viewEntry(id) {
  const x = await api(C(`/entries/${id}`));
  modal(`פקודה ${x.id} · ${fmtDate(x.date)}`, `<p>${e(x.description || '')} ${x.ref ? `<span class="muted">(${e(x.ref)})</span>` : ''}</p>
    <table><tr><th>חשבון</th><th>חובה</th><th>זכות</th><th>הערה</th></tr>${x.lines.map(l => `<tr><td>${e(l.code)} · ${e(l.account_name)}</td><td>${l.debit ? money(l.debit) : ''}</td><td>${l.credit ? money(l.credit) : ''}</td><td class="small">${e(l.memo || '')}</td></tr>`).join('')}</table>
    <div class="actions">${['manual', 'import', 'opening'].includes(x.source) ? '<button class="danger" id="del">מחק פקודה</button>' : '<span class="hint">פקודה אוטומטית — מבטלים אותה מהמקום שיצר אותה.</span>'}<button data-close>סגור</button></div>`, {
    onOpen: (m, close) => { if ($('#del', m)) $('#del', m).onclick = async () => { if (!confirm('למחוק?')) return; await del(C(`/entries/${id}`)); close(); render(); }; }
  });
}

function manualEntryModal() {
  modal('פקודת יומן ידנית', `<form id="mf"><div class="form c3"><label class="f">תאריך<input type="date" name="date" value="${today()}" required></label><label class="f">אסמכתא<input name="ref"></label><label class="f">פרטים<input name="description" required></label></div>
    <table class="lines" style="margin-top:12px"><tr><th style="width:50%">חשבון</th><th>חובה</th><th>זכות</th><th>הערה</th></tr><tbody id="ml"></tbody></table>
    <button type="button" class="small" id="addl">+ שורה</button> <span id="bal" class="small"></span></form>
    <div class="hint">דוגמאות: יתרת פתיחה בבנק (חובה בנק, זכות "יתרות פתיחה"), הלוואת בעלים, פחת שנתי.</div>
    <div class="actions"><button class="primary" id="s">רשום</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const add = () => { const tr = document.createElement('tr'); tr.innerHTML = `<td><select class="a">${accountOptions()}</select></td><td><input class="d num" type="number" step="0.01"></td><td><input class="c num" type="number" step="0.01"></td><td><input class="mm"></td>`; $('#ml', m).appendChild(tr); $$('input', tr).forEach(i => i.oninput = bal); };
      const bal = () => { let d = 0, c = 0; $$('#ml tr', m).forEach(tr => { d += Number($('.d', tr).value || 0); c += Number($('.c', tr).value || 0); }); $('#bal', m).innerHTML = Math.abs(d - c) < 0.005 ? `<span class="pos">מאוזן ✓ (${d.toLocaleString('he-IL')})</span>` : `<span class="neg">הפרש ${(d - c).toLocaleString('he-IL')}</span>`; };
      add(); add(); $('#addl', m).onclick = add;
      $('#s', m).onclick = async () => {
        const f = $('#mf', m); if (!f.reportValidity()) return; const d = formData(f);
        d.lines = $$('#ml tr', m).map(tr => ({ account_id: $('.a', tr).value, debit: $('.d', tr).value, credit: $('.c', tr).value, memo: $('.mm', tr).value })).filter(l => l.account_id && (l.debit || l.credit));
        try { await post(C('/entries'), d); close(); toast('נרשם'); render(); } catch (ex) { fail(ex); }
      };
    }
  });
}

// ---------- הגדרות ----------
const ROLE_LABELS = { cash: 'קופה', bank: 'בנק', customers: 'לקוחות', checks: 'המחאות לגבייה', vat_in: 'מע"מ תשומות', vat_in_assets: 'מע"מ תשומות ציוד', advances_paid: 'מקדמות ששולמו',
  wht_received: 'ניכוי במקור מלקוחות', fixed_assets: 'רכוש קבוע', depreciation_acc: 'פחת נצבר', suppliers: 'ספקים', vat_out: 'מע"מ עסקאות', vat_payable: 'מע"מ לתשלום',
  advances_payable: 'מקדמות לתשלום', tax_withheld: 'מס הכנסה ניכויים', ni_payable: 'ביטוח לאומי', pension_payable: 'קופות גמל', salary_payable: 'שכר לשלם', credit_card: 'כרטיס אשראי',
  loans: 'הלוואות', shareholders: 'בעלי מניות', share_capital: 'הון מניות', retained: 'עודפים', opening: 'יתרות פתיחה', sales: 'הכנסות חייבות', sales_exempt: 'הכנסות פטורות',
  purchases: 'קניות', salaries: 'משכורות', ni_employer: 'ב"ל מעסיק', pension_employer: 'פנסיה מעסיק', severance: 'פיצויים', study_employer: 'השתלמות מעסיק', depreciation: 'פחת',
  bank_fees: 'עמלות בנק', nondeductible: 'לא מוכרות', suspense: 'לבירור' };
const TYPE_LABELS = { asset: 'נכס', liability: 'התחייבות', equity: 'הון', income: 'הכנסה', cogs: 'עלות מכר', expense: 'הוצאה', finance: 'מימון', other: 'אחר' };

async function pageSettings(el) {
  const tab = qp('t') || 'company';
  const tabs = [['company', 'פרטי החברה'], ['accounts', 'חשבונות'], ['rules', 'כללי שיוך'], ['import', 'ייבוא מתוכנה קודמת'], ['items', 'פריטים ומחירון'], ['numbering', 'מספור מסמכים'], ['tax', 'פרמטרי מס'], ['users', 'משתמשים'], ['system', 'גיבוי ואבטחה']].filter(([k]) => state.user?.role === 'admin' || !['users', 'system'].includes(k));
  if (!tabs.some(([k]) => k === tab)) { location.hash = '#/settings?t=company'; return; }
  el.innerHTML = `<h1>הגדרות · ${e(company().name)}</h1><div class="tabs">${tabs.map(([k, l]) => `<a class="${tab === k ? 'active' : ''}" href="#/settings?t=${k}">${l}</a>`).join('')}</div><div id="st"></div>`;
  const st = $('#st');
  if (tab === 'company') {
    const ita = await api(C('/ita')).catch(() => null);
    const itaCard = !ita || company().entity_type === 'nonprofit' || company().entity_type === 'exempt' ? '' : `<div class="card"><h2>🧾 רשות המסים — מספרי הקצאה אוטומטיים</h2>
      ${qp('ita') === 'ok' ? '<div class="alert ok">✔ החברה חוברה לרשות המסים. מעכשיו כל חשבונית שחייבת מקבלת מספר הקצאה לבד.</div>' : qp('ita') === 'err' ? `<div class="alert warn">החיבור לא הושלם: ${e(qp('msg') || '')}</div>` : ''}
      ${!ita.enabled ? '<p class="muted">יופעל אחרי שהתוכנה תירשם בפורטל המפתחים של רשות המסים. עד אז — מבקשים מספר הקצאה מתוך החשבונית (כפתור "בקשת מספר הקצאה").</p>'
      : ita.connected ? `<p>מחובר${ita.by ? ` (חיבר: ${e(ita.by)})` : ''}. חשבונית מס מעל 5,000 ₪ לפני מע"מ ללקוח עוסק מורשה מקבלת מספר הקצאה ברגע ההפקה.${ita.env !== 'production' ? ' <span class="pill warn">סביבת בדיקות</span>' : ''}</p>
        ${ita.expired ? '<div class="alert bad">ההרשאה פגה — צריך לחבר שוב.</div>' : ita.days_left != null && ita.days_left <= 14 ? `<div class="alert warn">ההרשאה פגה בעוד ${ita.days_left} ימים — כדאי לחבר שוב.</div>` : ita.days_left != null ? `<p class="small muted">ההרשאה בתוקף עוד ${ita.days_left} ימים.</p>` : ''}
        ${state.user?.role === 'admin' ? '<div class="row"><button id="itago">חבר שוב</button><button class="danger" id="itaoff">נתק</button></div>' : ''}`
      : `<p>מתחברים פעם אחת עם הפרטים של האזור האישי ברשות המסים (מי שמורשה לפעול בשם החברה). מאז, כל חשבונית שחייבת מספר הקצאה מקבלת אותו לבד. את החיבור מחדשים כל כ-3 חודשים — התוכנה תזכיר.</p>
        <p class="small muted">לפני החיבור, באתר רשות המסים: רישום לשירותים הדיגיטליים, ולחברה בע"מ או שותפות — גם "רישום פרטי תאגיד" באזור האישי.</p>
        ${state.user?.role === 'admin' ? '<button class="primary" id="itago">התחבר לרשות המסים</button>' : '<p class="small">רק מנהל יכול לחבר.</p>'}`}</div>`;
    const mods = await api(C('/modules')).catch(() => []);
    const modCard = !mods.length ? '' : `<div class="card"><h2>🧩 תוכנות נוספות לחברה</h2><p class="muted small">לפי תחום הפעילות של החברה. מודול פעיל מופיע ככפתור מתחת לבחירת החברה, ונפתח בלי להתחבר שוב.</p>
      ${mods.map(m => `<label class="row" style="gap:8px;align-items:flex-start"><input type="checkbox" class="modon" value="${e(m.id)}" ${m.on ? 'checked' : ''} ${state.user?.role === 'admin' ? '' : 'disabled'}><span><b>${e(m.icon)} ${e(m.name)}</b><br><span class="small muted">${e(m.desc)}</span></span></label>`).join('')}
      ${state.user?.role === 'admin' ? '<div class="actions"><button id="mods">שמור מודולים</button></div>' : '<p class="small">רק מנהל יכול לשנות.</p>'}</div>`;
    st.innerHTML = `<div class="card">${companyForm(company())}<div class="actions"><button class="primary" id="s">שמור</button></div></div>${modCard}${itaCard}`;
    if ($('#mods')) $('#mods').onclick = async () => { try { await put(C('/modules'), { modules: $$('.modon', st).filter(x => x.checked).map(x => x.value) }); await loadCompanies(); toast('נשמר'); render(); } catch (ex) { fail(ex); } };
    if ($('#itago')) $('#itago').onclick = async () => { try { const r = await post(C('/ita/start'), {}); location.href = r.url; } catch (ex) { fail(ex); } };
    if ($('#itaoff')) $('#itaoff').onclick = async () => { if (!confirm('לנתק את החברה מרשות המסים? חשבוניות חדשות לא יקבלו מספר הקצאה אוטומטית.')) return; try { await del(C('/ita')); toast('נותק'); render(); } catch (ex) { fail(ex); } };
    $('#s').onclick = async () => { const f = $('#cf'); if (!f.reportValidity()) return; const d = formData(f); d.active = f.active.checked ? 1 : 0; try { await put(`/api/companies/${state.cid}`, d); await loadCompanies(); toast('נשמר'); render(); } catch (ex) { fail(ex); } };
  } else if (tab === 'accounts') {
    await loadAccounts();
    st.innerHTML = `<div class="card"><div class="row between"><p class="muted small">"תפקיד" אומר לתוכנה איזה חשבון משמש למע"מ, לקוחות, שכר וכו'. אחרי ייבוא ממנהל החשבונות, ודא שלכל תפקיד חשוב יש חשבון. "סוג" קובע אם החשבון נכנס לרווח והפסד.</p><button class="primary" id="adda">+ חשבון</button></div>
      <div class="table-wrap"><table><tr><th>קוד</th><th>שם</th><th>סוג</th><th>קבוצה</th><th>תפקיד</th><th>חייב במע"מ</th><th></th></tr>${state.accounts.map(a => `<tr data-id="${a.id}"><td><input class="code" value="${e(a.code)}" style="width:80px"></td><td><input class="name" value="${e(a.name)}"></td>
        <td><select class="type">${Object.entries(TYPE_LABELS).map(([k, l]) => `<option value="${k}" ${a.type === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td><td><input class="group" value="${e(a.group_name || '')}" style="width:130px"></td>
        <td><select class="role"><option value="">—</option>${Object.entries(ROLE_LABELS).map(([k, l]) => `<option value="${k}" ${a.role === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
        <td>${a.type === 'income' ? `<input type="checkbox" class="taxable" ${a.taxable ? 'checked' : ''}>` : ''}</td><td><button class="small" data-save>שמור</button></td></tr>`).join('')}</table></div></div>`;
    $$('[data-save]', st).forEach(b => b.onclick = async () => {
      const tr = b.closest('tr'); const a = state.accounts.find(x => x.id == tr.dataset.id);
      try { await put(C(`/accounts/${a.id}`), { code: $('.code', tr).value, name: $('.name', tr).value, type: $('.type', tr).value, group_name: $('.group', tr).value, role: $('.role', tr).value || null, taxable: $('.taxable', tr) ? $('.taxable', tr).checked : a.taxable, active: 1 }); toast('נשמר'); await loadAccounts(); } catch (ex) { fail(ex); }
    });
    $('#adda').onclick = () => modal('חשבון חדש', `<form class="form" id="af"><label class="f">קוד<input name="code" required></label><label class="f">שם<input name="name" required></label>
      <label class="f">סוג<select name="type">${Object.entries(TYPE_LABELS).map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label><label class="f">קבוצה<input name="group_name"></label></form>
      <div class="actions"><button class="primary" id="s">שמור</button><button data-close>ביטול</button></div>`, { onOpen: (m, close) => $('#s', m).onclick = async () => { const f = $('#af', m); if (!f.reportValidity()) return; try { await post(C('/accounts'), formData(f)); await loadAccounts(); close(); render(); } catch (ex) { fail(ex); } } });
  } else if (tab === 'rules') {
    const rules = await api(C('/rules'));
    st.innerHTML = `<div class="card"><p class="muted small">כלל = "כל תנועת בנק שהתיאור שלה כולל X — שייך לחשבון Y". נוצרים כשמסמנים "זכור" במסך הבנק, או כאן.</p>
      <form class="row" id="rf"><input name="pattern" placeholder="טקסט בתיאור (למשל: פז, סלקום, ארנונה)" required><select name="account_id" required>${accountOptions()}</select>
      <select name="vat_pct"><option value="0">בלי מע"מ</option><option value="100">כולל מע"מ מלא</option><option value="66.67">מע"מ 2/3</option></select><button class="primary">+ הוסף</button></form>
      <table style="margin-top:12px"><tr><th>טקסט</th><th>חשבון</th><th>מע"מ</th><th>שימושים</th><th></th></tr>${rules.map(r => `<tr><td>${e(r.pattern)}</td><td>${e(r.code)} · ${e(r.account_name)}</td><td>${r.vat_pct ? r.vat_pct + '%' : '—'}</td><td>${r.times_used}</td><td><button class="small danger" data-del="${r.id}">מחק</button></td></tr>`).join('')}</table></div>`;
    $('#rf').onsubmit = async (ev) => { ev.preventDefault(); await post(C('/rules'), formData(ev.target)); render(); };
    $$('[data-del]', st).forEach(b => b.onclick = async () => { await del(C(`/rules/${b.dataset.del}`)); render(); });
  } else if (tab === 'import') {
    const meta = await api('/api/migrate/meta'); const src = qp('src') || localStorage.getItem('mg_src') || 'rivhit';
    const isAdmin = state.user?.role === 'admin';
    st.innerHTML = `<div class="card"><h2>מעבר מתוכנה קודמת</h2>
      <p class="small muted">מכל תוכנה מעבירים את מה שצריך כדי להמשיך לעבוד מחר בבוקר: לקוחות וספקים, פריטים ומחירון, יתרות פתיחה, וחשבוניות פתוחות לגבייה ולתשלום. בוחרים מאיזו תוכנה עוברים:</p>
      <div class="row" style="flex-wrap:wrap;gap:6px">${Object.entries(meta.sources).map(([k, s]) => `<a class="btn small ${k === src ? 'primary' : ''}" href="#/settings?t=import&src=${k}">${e(s.name)}</a>`).join('')}</div>
      <h3 style="margin-top:14px">איך מוציאים את הנתונים מ${e(meta.sources[src].name)}</h3><ol class="small">${meta.sources[src].steps.map(s => `<li>${e(s)}</li>`).join('')}</ol>
      <p class="small muted">סדר מומלץ: 1. מבנה אחיד (אם יש). 2. לקוחות, ספקים ופריטים מאקסל. 3. חובות פתוחים מפורטים. 4. מספור מסמכים — ממשיכים מהמספר הבא (<a href="#/settings?t=numbering">מספור מסמכים</a>).</p></div>
      <div class="card"><h2>1. קובץ מבנה אחיד (BKMVDATA.TXT)</h2>
      <p class="small">כל תוכנה רשומה (חשבשבת, ריווחית, פריוריטי, חשבונית ירוקה, iCount…) מפיקה אותו. נקלטים ממנו החשבונות ופקודות היומן, המסמכים שהופקו (חשבוניות, קבלות, זיכויים) והצ'קים, כרטיסי הלקוחות והספקים והפריטים. אם התוכנה אצל רואה החשבון — מבקשים ממנו. זו זכותך, אלה הספרים שלך.</p>
      <form id="kf" class="form"><label class="f full">קובץ BKMVDATA.TXT<input type="file" name="file" required></label>
      <label class="f">מה לייבא<select name="mode"><option value="opening">רק יתרות פתיחה לתאריך (מומלץ — מתחילים נקי)</option><option value="full">את כל התנועות ההיסטוריות</option></select></label>
      <label class="f">יתרות נכון לתאריך<input type="date" name="cutoff" value="${Number(today().slice(0, 4)) - 1}-12-31"></label>
      <label class="f full"><span><input type="checkbox" name="parties" checked> ביתרות פתיחה: חובות של לקוחות וספקים נכנסים כחשבוניות פתוחות (אפשר לגבות, להפיק קבלה ולשלוח תזכורת)</span></label></form>
      <div id="kprev"></div><div class="actions"><button id="kp">בדוק את הקובץ</button><button class="primary" id="kgo" disabled>ייבא</button></div>
      <div class="alert info small" style="margin-top:14px">אחרי הייבוא: עבור ללשונית "חשבונות" וודא שלחשבונות המע"מ, הלקוחות, הספקים והבנק יש "תפקיד" נכון, ושה"סוג" של חשבונות ההכנסות וההוצאות נכון — כך הדוחות יהיו מדויקים.</div></div>
      <div class="card"><h2>2. קובצי אקסל / CSV מהתוכנה הקודמת</h2>
      <p class="small">רשימת לקוחות, רשימת ספקים, פריטים, מאזן בוחן או רשימת חשבוניות פתוחות. התוכנה מזהה לבד מה יש בקובץ ואילו עמודות, ואפשר לתקן לפני הייבוא. ייבוא חוזר של אותו קובץ לא יוצר כפילויות.</p>
      <form id="mf" class="form"><label class="f full">קובץ אקסל או CSV<input type="file" name="file" accept=".xlsx,.xls,.xlsm,.csv" required></label></form>
      <div id="mwiz"></div></div>
      <div class="card"><div class="row between"><div><h2>3. יתרות פתיחה ידניות</h2><p class="small muted">אין קובץ? מקלידים יתרת בנק, לקוחות שחייבים וספקים שמחכים לתשלום.</p></div><button class="primary" id="opman">יתרות פתיחה</button></div></div>`;
    localStorage.setItem('mg_src', src);
    $('#kp').onclick = async () => {
      const f = $('#kf'); if (!f.reportValidity()) return; const fd = new FormData(); fd.append('file', f.file.files[0]);
      try { const r = await api('/api/import/bkmv-preview', { method: 'POST', body: fd });
        $('#kprev').innerHTML = `<div class="alert ok">ח.פ בקובץ: <b>${e(r.vatId || '?')}</b> · ${r.accounts} חשבונות (${r.customers} לקוחות, ${r.suppliers} ספקים) · ${r.entries} פקודות (${r.moves} שורות) · ${r.docs} מסמכים · ${r.items} פריטים${r.from ? ` · מ־${fmtDate(r.from)} עד ${fmtDate(r.to)}` : ''}${company().vat_id && r.vatId && !r.vatId.includes(company().vat_id) ? `<br><b class="neg">שים לב: הח.פ בקובץ שונה מהח.פ של החברה שבחרת!</b>` : ''}</div>`;
        $('#kgo').disabled = false; } catch (ex) { fail(ex); }
    };
    $('#kgo').onclick = async () => {
      const f = $('#kf'); const fd = new FormData(); fd.append('file', f.file.files[0]); fd.append('mode', f.mode.value); fd.append('cutoff', f.cutoff.value); fd.append('parties', f.parties.checked ? '1' : '0');
      $('#kgo').disabled = true; $('#kgo').textContent = 'מייבא…';
      try { const r = await api(C('/import/bkmv'), { method: 'POST', body: fd }); await loadAccounts();
        toast(`יובאו ${r.accountsCreated} חשבונות, ${r.entries} פקודות${r.docs ? `, ${r.docs} מסמכים` : ''}${r.contacts ? `, ${r.contacts} לקוחות וספקים` : ''}${r.items ? `, ${r.items} פריטים` : ''}${r.openDocs ? `, ${r.openDocs} חובות פתוחים` : ''}`);
        location.hash = r.docs && !r.entries ? '#/sales' : '#/settings?t=accounts'; } catch (ex) { fail(ex); $('#kgo').disabled = false; $('#kgo').textContent = 'ייבא'; }
    };
    // אשף אקסל: קריאה ← סוג + עמודות ← תצוגה מקדימה ← ייבוא
    let file = null, sheets = [], cur = 0;
    const W = $('#mwiz');
    const needsDate = (t) => ['opening', 'open_docs', 'customers', 'suppliers'].includes(t);
    const opts = () => { const s = sheets[cur]; const map = {}; $$('[data-fld]', W).forEach(x => { if (x.value !== '') map[x.dataset.fld] = Number(x.value); });
      return { sheet: cur, type: $('#mtype', W).value, map, date: $('#mdate', W)?.value || null, side: $('#mside', W)?.value || 'customer', source: src, _s: s }; };
    const send = async (path, o) => { const fd = new FormData(); fd.append('file', file); const { _s, ...rest } = o; fd.append('opts', JSON.stringify(rest)); return api(C(path), { method: 'POST', body: fd }); };
    const draw = () => {
      const s = sheets[cur]; const F = meta.fields[s.type === 'customers' || s.type === 'suppliers' ? 'contacts' : s.type];
      const defDate = (() => { const d = new Date((company().start_date || today()) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();
      W.innerHTML = `${sheets.length > 1 ? `<label class="f">גיליון<select id="msheet">${sheets.map((x, i) => `<option value="${i}" ${i === cur ? 'selected' : ''}>${e(x.name)} (${x.count} שורות)</option>`).join('')}</select></label>` : ''}
        <div class="form"><label class="f">מה יש בקובץ<select id="mtype">${Object.entries(meta.types).map(([k, l]) => `<option value="${k}" ${k === s.type ? 'selected' : ''}>${e(l)}</option>`).join('')}</select></label>
        ${needsDate(s.type) ? `<label class="f">${s.type === 'opening' ? 'המאזן נכון לתאריך' : 'תאריך המעבר (חובות נכון ל־)'}<input type="date" id="mdate" value="${defDate}"></label>` : ''}
        ${s.type === 'open_docs' ? `<label class="f">החובות הם של<select id="mside"><option value="customer">לקוחות (חייבים לנו)</option><option value="supplier">ספקים (אנחנו חייבים)</option></select></label>` : ''}</div>
        ${s.type === 'customers' || s.type === 'suppliers' ? '<p class="small muted">אם יש עמודת יתרה — כל יתרה חיובית נכנסת כחוב פתוח לתאריך המעבר. בלי עמודת יתרה נקלטים רק הכרטיסים.</p>' : ''}
        ${s.type === 'opening' ? '<p class="small muted">כרטיסי לקוחות וספקים (לפי עמודת המיון) נכנסים ככרטיס + חוב פתוח. הכנסות והוצאות נסגרות לעודפים. חשבון שלא קיים נפתח לבד.</p>' : ''}
        <h3>התאמת עמודות</h3><div style="overflow:auto"><table class="small"><tr><th>שדה</th><th>עמודה בקובץ</th><th>דוגמה</th></tr>${Object.entries(F).map(([k, d]) => `<tr><td>${e(d.label)}${d.req ? ' *' : ''}</td><td><select data-fld="${k}"><option value="">— אין —</option>${s.headers.map((h, i) => `<option value="${i}" ${s.map[k] === i ? 'selected' : ''}>${e(h || `עמודה ${i + 1}`)}</option>`).join('')}</select></td><td class="muted">${s.map[k] != null ? e(String(s.rows[0]?.[s.map[k]] ?? '')) : ''}</td></tr>`).join('')}</table></div>
        <div id="mprev"></div><div class="actions"><button id="mchk">בדוק</button><button class="primary" id="mgo" disabled>ייבא ${s.count} שורות</button></div>
        ${isAdmin ? '' : '<p class="small muted">הייבוא עצמו — רק למנהל.</p>'}`;
      if ($('#msheet', W)) $('#msheet', W).onchange = (ev) => { cur = Number(ev.target.value); draw(); };
      $('#mtype', W).onchange = async (ev) => { s.type = ev.target.value; s.map = (await post(C('/migrate/map'), { type: s.type, headers: s.headers })).map; draw(); };
      $$('[data-fld]', W).forEach(x => x.onchange = () => { s.map[x.dataset.fld] = x.value === '' ? undefined : Number(x.value); $('#mgo', W).disabled = true; });
      $('#mchk', W).onclick = async () => {
        try { const p = await send('/migrate/preview', opts());
          const cols = Object.entries(F).filter(([k]) => p.sample.some(r => r[k] != null && r[k] !== '' && r[k] !== 0)).map(([k, d]) => [k, d.label]);
          const fmt = (k, v) => ['balance', 'amount', 'price', 'cost'].includes(k) ? Number(v).toLocaleString('he-IL', { minimumFractionDigits: 2 }) : ['date', 'due_date'].includes(k) && v ? fmtDate(v) : v;
          $('#mprev', W).innerHTML = `<div class="alert ${p.issues.length ? 'warn' : 'ok'}"><b>${p.total}</b> שורות לייבוא${p.existing ? ` · ${p.existing} כבר קיימים (יעודכנו בלי כפילות)` : ''}
            ${p.withBalance ? ` · ${p.withBalance} עם יתרה פתוחה (${money(Math.round(p.balanceSum * 100))})` : ''}${p.customers != null ? ` · ${p.customers} חובות לקוחות, ${p.suppliers} חובות לספקים, סה"כ ${money(Math.round(p.sum * 100))}` : ''}
            ${p.debit != null ? ` · חובה ${money(Math.round(p.debit * 100))} · זכות ${money(Math.round(p.credit * 100))} · ${p.parties} כרטיסי לקוחות/ספקים` : ''}
            ${p.issues.length ? `<ul>${p.issues.map(i => `<li>${e(i)}</li>`).join('')}</ul>` : ''}</div>
            <div style="overflow:auto"><table class="small"><tr>${cols.map(([, l]) => `<th>${e(l)}</th>`).join('')}</tr>${p.sample.map(r => `<tr>${cols.map(([k]) => `<td>${e(String(fmt(k, r[k]) ?? ''))}</td>`).join('')}</tr>`).join('')}</table></div>
            ${p.total > p.sample.length ? `<p class="small muted">מוצגות ${p.sample.length} שורות ראשונות.</p>` : ''}`;
          $('#mgo', W).disabled = !isAdmin || !p.total; } catch (ex) { fail(ex); }
      };
      $('#mgo', W).onclick = async () => {
        const b = $('#mgo', W); b.disabled = true; b.textContent = 'מייבא…';
        try { const r = await send('/migrate/run', opts());
          toast(`יובא: ${r.created} חדשים${r.updated ? `, ${r.updated} עודכנו` : ''}${r.docs ? `, ${r.docs} חובות פתוחים` : ''}${r.accounts ? `, ${r.accounts} חשבונות חדשים` : ''}${r.skipped ? `, ${r.skipped} דולגו` : ''}`);
          await loadAccounts(); $('#mprev', W).innerHTML = `<div class="alert ok">✔ הייבוא הסתיים. ${s.type === 'items' ? '<a href="#/settings?t=items">לרשימת הפריטים</a>' : s.type === 'open_docs' || r.docs ? '<a href="#/sales">לחשבוניות הפתוחות</a>' : ''}</div>`; b.textContent = 'יובא';
        } catch (ex) { fail(ex); b.disabled = false; b.textContent = 'ייבא'; }
      };
    };
    $('#mf').file.onchange = async (ev) => {
      file = ev.target.files[0]; if (!file) return; W.innerHTML = '<p class="muted">קורא את הקובץ…</p>';
      try { const fd = new FormData(); fd.append('file', file); sheets = (await api(C('/migrate/read'), { method: 'POST', body: fd })).sheets; cur = 0; draw(); } catch (ex) { W.innerHTML = ''; fail(ex); }
    };
  } else if (tab === 'items') {
    const q = qp('q') || ''; const items = await api(C(`/items${q ? `?q=${encodeURIComponent(q)}` : ''}`));
    st.innerHTML = `<div class="card"><div class="row between"><div><h2>פריטים ומחירון</h2><p class="small muted">המחירים לפני מע"מ. פריט שנבחר בשורת חשבונית ממלא לבד את המחיר. ייבוא מאקסל או ממבנה אחיד: לשונית "ייבוא מתוכנה קודמת".</p></div><button class="primary" id="inew">+ פריט</button></div>
      <form class="row" id="iq"><input name="q" value="${e(q)}" placeholder="חיפוש לפי שם, מק&quot;ט או ברקוד"><button>חפש</button></form>
      ${items.length ? `<div style="overflow:auto"><table style="margin-top:10px"><tr><th>מק"ט</th><th>שם</th><th>יחידה</th><th>מחיר מכירה</th><th>עלות</th><th>קטגוריה</th><th></th></tr>${items.map(i => `<tr><td>${e(i.sku || '')}</td><td>${e(i.name)}${i.vat_exempt ? ' <span class="pill">פטור</span>' : ''}</td><td>${e(i.unit || '')}</td><td>${money(i.price)}</td><td>${i.cost ? money(i.cost) : ''}</td><td>${e(i.category || '')}</td><td><button class="small" data-ed="${i.id}">ערוך</button> <button class="small danger" data-del="${i.id}">הסר</button></td></tr>`).join('')}</table></div>` : '<p class="empty">אין עדיין פריטים.</p>'}</div>`;
    $('#iq').onsubmit = (ev) => { ev.preventDefault(); location.hash = `#/settings?t=items&q=${encodeURIComponent(ev.target.q.value)}`; };
    const form = (i = {}) => modal(i.id ? 'עריכת פריט' : 'פריט חדש', `<form id="itf" class="form"><label class="f">שם<input name="name" required value="${e(i.name || '')}"></label><label class="f">מק"ט<input name="sku" value="${e(i.sku || '')}"></label>
      <label class="f">מחיר מכירה (לפני מע"מ)<input name="price" type="number" step="0.01" value="${i.price != null ? i.price / 100 : ''}"></label><label class="f">עלות<input name="cost" type="number" step="0.01" value="${i.cost ? i.cost / 100 : ''}"></label>
      <label class="f">יחידה<input name="unit" value="${e(i.unit || '')}"></label><label class="f">קטגוריה<input name="category" value="${e(i.category || '')}"></label>
      <label class="f full"><span><input type="checkbox" name="vat_exempt" ${i.vat_exempt ? 'checked' : ''}> פטור ממע"מ</span></label></form>
      <div class="actions"><button class="primary" id="s">שמור</button><button data-close>ביטול</button></div>`, { onOpen: (m, close) => $('#s', m).onclick = async () => {
        const f = $('#itf', m); if (!f.reportValidity()) return; const d = { name: f.name.value, sku: f.sku.value, price: f.price.value, cost: f.cost.value, unit: f.unit.value, category: f.category.value, vat_exempt: f.vat_exempt.checked };
        try { if (i.id) await put(C(`/items/${i.id}`), d); else await post(C('/items'), d); state._items = null; close(); render(); } catch (ex) { fail(ex); } } });
    $('#inew').onclick = () => form();
    $$('[data-ed]', st).forEach(b => b.onclick = () => form(items.find(i => i.id === Number(b.dataset.ed))));
    $$('[data-del]', st).forEach(b => b.onclick = async () => { await del(C(`/items/${b.dataset.del}`)); state._items = null; render(); });
  } else if (tab === 'numbering') {
    const kinds = ['sale_invoice', 'sale_invoice_receipt', 'sale_receipt', 'sale_credit'];
    const nums = await Promise.all(kinds.map(k => api(C(`/documents/next-number/${k}`))));
    st.innerHTML = `<div class="card"><p class="muted small">כשעוברים מתוכנה אחרת, ממשיכים את המספור מהמספר הבא. כך אין כפילויות ולא חורים במספור.</p>
      <table>${kinds.map((k, i) => `<tr><td>${KIND_LABEL[k]}</td><td><input type="number" class="nx" data-k="${k}" value="${nums[i].next}" style="width:120px"></td></tr>`).join('')}</table><div class="actions"><button class="primary" id="s">שמור</button></div></div>`;
    $('#s').onclick = async () => { for (const i of $$('.nx', st)) await post(C('/documents/sequence'), { kind: i.dataset.k, next: i.value }); toast('נשמר'); };
  } else if (tab === 'tax') {
    const year = Number(qp('y') || today().slice(0, 4));
    const p = await api(`/api/taxparams/${year}`);
    st.innerHTML = `<div class="card"><div class="row"><label>שנה</label><input type="number" id="ty" value="${year}" style="width:100px"><button id="tg">הצג</button></div>
      <p class="muted small">הערכים שהתוכנה משתמשת בהם לחישוב מע"מ, שכר ומועדי דיווח. ערכי 2026 לפי לוח העזר של רשות המסים ושיעורי הביטוח הלאומי מ־1.1.2026. בתחילת כל שנה מעדכנים לפי לוח העזר החדש — בדרך כלל אין צורך לגעת כאן.</p>
      <form id="tpf" class="form c3">
        <label class="f">מע"מ (%)<input name="vatRate" type="number" step="0.01" value="${p.vatRate ?? ''}"></label>
        <label class="f">ערך נקודת זיכוי לחודש (₪)<input name="creditPointValue" type="number" step="0.01" value="${p.creditPointValue ?? ''}"></label>
        <label class="f">תקרה למס יסף לחודש (₪)<input name="surtaxMonthly" type="number" value="${p.surtaxMonthly ?? ''}"></label>
        <label class="f">שיעור מס יסף (%)<input name="surtaxRate" type="number" step="0.01" value="${p.surtaxRate ?? ''}"></label>
        <label class="f">תקרת שכר לזיכוי פנסיה (₪)<input name="pensionCreditCeiling" type="number" value="${p.pensionCreditCeiling ?? ''}"></label>
        <label class="f">זיכוי פנסיה (%) / עד (%)<span class="row"><input name="pensionCreditRate" type="number" step="0.01" value="${p.pensionCreditRate ?? ''}"><input name="pensionCreditMaxPct" type="number" step="0.01" value="${p.pensionCreditMaxPct ?? ''}"></span></label>
        <label class="f">סעיף 3(ט) — ריבית רעיונית (%)<input name="section3t" type="number" step="0.01" value="${p.section3t ?? ''}"></label>
      </form>
      <h3>מדרגות מס הכנסה (לחודש)</h3>
      <table id="tpb"><tr><th>עד הכנסה חודשית של (₪)</th><th>שיעור המס (%)</th></tr>${(p.brackets || []).map(([c, r], i, a) => `<tr><td>${i === a.length - 1 ? '<span class="muted">ומעלה</span><input type="hidden" value="">' : `<input type="number" value="${c ?? ''}">`}</td><td><input type="number" step="0.01" value="${r}"></td></tr>`).join('')}</table>
      <h3>ביטוח לאומי ובריאות</h3>
      <div class="form c3">
        <label class="f">תקרת השכר המופחת (₪)<input id="ni_rc" type="number" value="${p.ni?.reducedCeiling ?? ''}"></label>
        <label class="f">הכנסה מרבית לחישוב (₪)<input id="ni_max" type="number" value="${p.ni?.maxIncome ?? ''}"></label>
        <span></span>
        <label class="f">עובד — ב"ל מופחת / מלא (%)<span class="row"><input id="ni_e1" type="number" step="0.01" value="${p.ni?.employee?.reducedNI ?? ''}"><input id="ni_e2" type="number" step="0.01" value="${p.ni?.employee?.fullNI ?? ''}"></span></label>
        <label class="f">עובד — בריאות מופחת / מלא (%)<span class="row"><input id="ni_h1" type="number" step="0.01" value="${p.ni?.employee?.reducedHealth ?? ''}"><input id="ni_h2" type="number" step="0.01" value="${p.ni?.employee?.fullHealth ?? ''}"></span></label>
        <label class="f">מעביד — מופחת / מלא (%)<span class="row"><input id="ni_r1" type="number" step="0.01" value="${p.ni?.employer?.reduced ?? ''}"><input id="ni_r2" type="number" step="0.01" value="${p.ni?.employer?.full ?? ''}"></span></label>
      </div>
      <h3>ימי דיווח בחודש</h3>
      <div class="form c3"><label class="f">מע"מ<input id="dl_vat" type="number" value="${p.deadlines?.vat ?? ''}"></label><label class="f">מקדמות<input id="dl_adv" type="number" value="${p.deadlines?.advance ?? ''}"></label><label class="f">ניכויים (102)<input id="dl_wh" type="number" value="${p.deadlines?.withholding ?? ''}"></label></div>
      <div class="actions"><button class="primary" id="s">שמור לשנת ${year}</button></div></div>`;
    $('#tg').onclick = () => location.hash = `#/settings?t=tax&y=${$('#ty').value}`;
    $('#s').onclick = async () => {
      const n = (v) => v === '' || v == null ? null : Number(v); const f = $('#tpf'); const o = JSON.parse(JSON.stringify(p));
      for (const el of f.querySelectorAll('input[name]')) o[el.name] = n(el.value);
      o.brackets = $$('#tpb tr').slice(1).map(tr => { const [c, r] = $$('input', tr); return [n(c.value), n(r.value)]; });
      o.ni = { ...(o.ni || {}), reducedCeiling: n($('#ni_rc').value), maxIncome: n($('#ni_max').value), employee: { reducedNI: n($('#ni_e1').value), fullNI: n($('#ni_e2').value), reducedHealth: n($('#ni_h1').value), fullHealth: n($('#ni_h2').value) }, employer: { reduced: n($('#ni_r1').value), full: n($('#ni_r2').value) } };
      o.deadlines = { ...(o.deadlines || {}), vat: n($('#dl_vat').value), advance: n($('#dl_adv').value), withholding: n($('#dl_wh').value) };
      try { await put(`/api/taxparams/${year}`, o); toast('נשמר'); } catch (ex) { fail(ex); }
    };
  } else if (tab === 'users') {
    if (!state.user || state.user.role !== 'admin') { st.innerHTML = '<div class="card">רק מנהל יכול לנהל משתמשים.</div>'; return; }
    const users = await api('/api/users');
    st.innerHTML = `<div class="card"><div class="row between"><h2>משתמשים</h2><button class="primary" id="addu">+ משתמש חדש</button></div>
      <p class="muted small">לכל אדם כניסה משלו. כל פעולה נרשמת ביומן עם שם מי שעשה אותה. "מנהל" יכול גם להוסיף משתמשים ולשנות הגדרות.</p>
      <table><tr><th>שם</th><th>שם משתמש</th><th>מייל</th><th>הרשאה</th><th>חברות</th><th>כניסה אחרונה</th><th>קוד בטלפון</th><th>מצב</th><th></th></tr>
      ${users.map(u => `<tr><td>${e(u.name)}</td><td dir="ltr">${e(u.username)}</td><td dir="ltr" class="small">${u.email ? e(u.email) : '<span class="muted">—</span>'}</td><td>${u.role === 'admin' ? 'מנהל' : 'משתמש'}</td><td class="small">${u.role === 'admin' || !u.company_ids ? 'כולן' : u.company_ids.map(id => e((state.companies.find(c => c.id === id) || {}).name || '')).join(', ')}</td><td class="small">${e(u.last_login || '—')}</td><td>${u.totp_on ? '<span class="ok">✓ מחובר</span>' : '<span class="muted">יחובר בכניסה הבאה</span>'}</td><td>${u.active ? 'פעיל' : '<span class="muted">חסום</span>'}</td>
        <td><button class="small" data-ured="${u.id}">ערוך</button>${u.totp_on ? ` <button class="small" data-umfa="${u.id}" title="למשל: הטלפון אבד">אפס קוד</button>` : ''}</td></tr>`).join('')}</table>
      <p class="small muted">הכניסה היא עם סיסמה וגם קוד מאפליקציה בטלפון (אימות דו-שלבי). מי שהטלפון שלו אבד — "אפס קוד", ובכניסה הבאה הוא מחבר אפליקציה מחדש.</p></div>
      <div class="card"><details id="alog"><summary><b>יומן כניסות</b> <span class="muted small">(נשמר 13 חודשים, מוצפן)</span></summary><div id="alogb" class="small muted">טוען…</div></details></div>`;
    $('#alog').ontoggle = async () => { if (!$('#alog').open) return; const r = await api('/api/auth-log').catch(() => []); const ev = { login: 'כניסה בסיסמה', 'mfa.verify': 'קוד מהטלפון', 'mfa.setup': 'חיבור אפליקציה', 'mfa.recovery': 'קוד גיבוי', 'mfa.reset_by_admin': 'איפוס קוד ע״י מנהל', reset: 'איפוס סיסמה במייל', recover: 'שחזור מנהל', password: 'החלפת סיסמה' };
      $('#alogb').innerHTML = `<div class="table-wrap"><table><tr><th>מתי</th><th>משתמש</th><th>פעולה</th><th>הצליח</th><th>כתובת</th></tr>${r.map(x => `<tr><td>${e(x.at)}</td><td dir="ltr">${e(x.username || '')}</td><td>${e(ev[x.event] || x.event)}</td><td>${x.ok ? '<span class="ok">✓</span>' : '<span class="neg">✗</span>'}</td><td dir="ltr">${e(x.ip || '')}</td></tr>`).join('')}</table></div>`; };
    const umodal = (u) => modal(u ? 'עריכת משתמש' : 'משתמש חדש', `<form id="uf" class="form">
        <label class="f">שם<input name="name" required value="${e(u && u.name)}"></label>
        <label class="f">שם משתמש (באנגלית)<input name="username" dir="ltr" required value="${e(u && u.username)}" ${u ? 'disabled' : ''}></label>
        <label class="f">מייל (לאיפוס סיסמה)<input name="email" type="email" dir="ltr" value="${e(u && u.email)}"></label>
        <label class="f">הרשאה<select name="role"><option value="user">משתמש</option><option value="admin" ${u && u.role === 'admin' ? 'selected' : ''}>מנהל</option></select></label>
        <label class="f">${u ? 'סיסמה חדשה (ריק = בלי שינוי)' : 'סיסמה ראשונית'}<input name="password" type="password" ${u ? '' : 'required'} minlength="${state.cloud ? 10 : 6}"></label>
        ${u ? `<label class="chk"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> פעיל</label>` : ''}
        ${state.companies.length > 1 ? `<div class="f full" id="ucos"><span>לאילו חברות המשתמש נכנס (משתמש רגיל; מנהל רואה הכל)</span><div class="row">${state.companies.map(c => `<label class="chk"><input type="checkbox" data-uco="${c.id}" ${!u || !u.company_ids || u.company_ids.includes(c.id) ? 'checked' : ''}> ${e(c.name)}</label>`).join('')}</div></div>` : ''}
        <div class="full hint">בכניסה הראשונה המשתמש יתבקש להחליף את הסיסמה.</div></form>
        <div class="actions"><button class="primary" id="usave">שמור</button><button data-close>ביטול</button></div>`, { onOpen: (m, close) => {
      $('#usave', m).onclick = async () => {
        const f = $('#uf', m); if (!f.reportValidity()) return; const d = formData(f);
        const boxes = $$('[data-uco]', m); const picked = boxes.filter(b => b.checked).map(b => Number(b.dataset.uco));
        if (boxes.length && !picked.length) return toast('צריך לבחור לפחות חברה אחת', true);
        d.company_ids = !boxes.length || picked.length === boxes.length ? null : picked;
        try { if (u) await put(`/api/users/${u.id}`, { name: d.name, role: d.role, email: d.email, password: d.password || undefined, active: !!d.active, company_ids: d.company_ids }); else await post('/api/users', d); close(); toast('נשמר'); render(); } catch (ex) { fail(ex); }
      };
    } });
    $('#addu').onclick = () => umodal();
    $$('[data-umfa]', st).forEach(b => b.onclick = async () => { if (!confirm('לאפס את הקוד בטלפון של המשתמש? בכניסה הבאה הוא יחבר אפליקציה מחדש.')) return; try { await post(`/api/users/${b.dataset.umfa}/mfa-reset`, {}); toast('אופס'); render(); } catch (ex) { fail(ex); } });
    $$('[data-ured]', st).forEach(b => b.onclick = () => umodal(users.find(u => u.id == b.dataset.ured)));
  } else {
    const [log, off] = await Promise.all([api('/api/audit'), api('/api/offsite')]);
    const when = (iso) => iso ? new Date(iso).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }) : '';
    const offCard = !off.available ? '' : `<div class="card"><h2>💾 גיבוי יומי לגוגל דרייב</h2>
      ${qp('drive') === 'ok' ? '<div class="alert ok">✔ חובר. הגיבוי הראשון רץ עכשיו ברקע — רעננו בעוד דקה.</div>' : qp('drive') === 'err' ? `<div class="alert warn">החיבור לא הושלם: ${e(qp('msg') || '')}</div>` : ''}
      ${off.connected ? `<p>מחובר ל-<b dir="ltr">${e(off.email)}</b>. כל לילה נשלח לדרייב עותק של הספרים וכל קובץ חדש שהועלה. נשמרים 30 הימים האחרונים, בתיקייה "קולמוס חשבונות - גיבוי".</p>
        <p class="small">${off.last_ok ? `גיבוי אחרון: <b>${when(off.last_ok)}</b>${off.last_size ? ` · ${Math.max(1, Math.round(off.last_size / 1024))} KB` : ''} · קבצים בדרייב: ${off.files_sent}${off.files_left ? ` (עוד ${off.files_left} בדרך)` : ''}` : 'עוד לא בוצע גיבוי.'}</p>
        ${off.last_err ? `<div class="alert ${off.stale ? 'bad' : 'warn'} small">ניסיון אחרון נכשל (${when(off.last_err_at)}): ${e(off.last_err)}</div>` : ''}
        <div class="row"><button class="primary" id="offrun">גבה עכשיו</button><button id="offre">חבר חשבון אחר</button><button class="danger" id="offdel">נתק</button></div>`
      : `<p>היום הגיבוי נשמר רק על השרת. אם השרת עצמו ייפגע — הגיבוי ילך איתו. מחברים פעם אחת את הגוגל דרייב שלך, ומאז כל לילה נשלח לשם עותק של הספרים ושל כל הקבצים.</p>
        <p class="small muted">התוכנה תקבל גישה רק לקבצים שהיא עצמה יוצרת בדרייב — לא לשאר הקבצים שלך.</p>
        <button class="primary" id="offon">חבר גוגל דרייב</button>`}</div>`;
    st.innerHTML = `<p class="small muted">גרסת התוכנה: ${e(state.features?.version || '')}</p>${offCard}<div class="grid c2"><div class="card"><h2>הורדת גיבוי למחשב</h2><p>כל הנתונים נמצאים בקובץ אחד. אפשר להוריד עותק בכל רגע.</p><a class="btn primary" href="/api/backup">⬇ הורד גיבוי עכשיו</a></div>
      <div class="card"><h2>החלפת סיסמה</h2><form id="pw" class="row"><input type="password" name="password" placeholder="סיסמה חדשה" minlength="${state.cloud ? 10 : 6}" required><button class="primary">החלף</button></form></div></div>
      <div class="card"><h2>יומן פעולות</h2><div class="table-wrap" style="max-height:400px"><table><tr><th>מתי</th><th>מי</th><th>חברה</th><th>פעולה</th><th>פרטים</th></tr>${log.map(l => `<tr><td class="small">${e(l.at)}</td><td>${e(l.user_name || '')}</td><td>${e(l.company || '')}</td><td>${e(AUDIT_LABEL[l.action] || l.action)}</td><td class="small">${e(auditText(l.details))}</td></tr>`).join('')}</table></div></div>`;
    $('#pw').onsubmit = async (ev) => { ev.preventDefault(); try { await post('/api/password', formData(ev.target)); toast('הסיסמה הוחלפה'); ev.target.reset(); } catch (ex) { fail(ex); } };
    const offStart = async () => { try { const r = await post('/api/offsite/start', {}); location.href = r.url; } catch (ex) { fail(ex); } };
    if ($('#offon')) $('#offon').onclick = offStart;
    if ($('#offre')) $('#offre').onclick = offStart;
    if ($('#offrun')) $('#offrun').onclick = async (ev) => { ev.target.disabled = true; ev.target.textContent = 'מגבה…'; try { const r = await post('/api/offsite/run', {}); toast(`הגיבוי נשמר בדרייב${r.files ? ` · ${r.files} קבצים חדשים` : ''}`); } catch (ex) { fail(ex); } render(); };
    if ($('#offdel')) $('#offdel').onclick = async () => { if (!confirm('לנתק את הגיבוי לדרייב? הגיבויים שכבר נשמרו שם נשארים.')) return; try { await del('/api/offsite'); toast('נותק'); render(); } catch (ex) { fail(ex); } };
  }
}

const AUDIT_LABEL = { 'advance.close': 'סגירת מקדמה', 'advisor.send': 'שליחת מכתב לרשות', 'bank.import': 'ייבוא תנועות בנק', 'bkmv.import': 'ייבוא מבנה אחיד', 'migrate.import': 'ייבוא מתוכנה קודמת', 'company.create': 'פתיחת חברה', 'company.update': 'עדכון פרטי חברה', 'document.create': 'הפקת מסמך', 'document.delete': 'מחיקת מסמך', 'document.cancel': 'ביטול קבלה', 'opening.manual': 'יתרות פתיחה', 'document.import': 'ייבוא מסמך', 'employee.agreement': 'הסכם עובד', 'entry.delete': 'מחיקת פקודת יומן', 'filing.reopen': 'פתיחה מחדש של דיווח', 'filing.status': 'עדכון מצב דיווח', 'payroll.post': 'רישום שכר', 'payroll.unpost': 'ביטול רישום שכר', 'proposal.approved': 'לקוח אישר הצעה', 'related.opening': 'יתרת פתיחה לצד קשור', 'reminder.auto': 'תזכורת תשלום נשלחה', 'user.create': 'משתמש חדש', 'mail.oauth': 'חיבור תיבת מייל בלחיצה', 'backup.drive': 'חיבור גיבוי לגוגל דרייב', 'ita.connect': 'חיבור לרשות המסים', 'ita.disconnect': 'ניתוק מרשות המסים', 'ita.request': 'בקשת מספר הקצאה', 'backup.run': 'גיבוי ידני לדרייב', 'backup.off': 'ניתוק גיבוי לדרייב', 'user.forgot': 'בקשת איפוס סיסמה', 'user.recover': 'שחזור כניסת מנהל', 'user.reset': 'איפוס סיסמה', 'user.update': 'עדכון משתמש', 'vat.close': 'סגירת תקופת מע"מ' };
const AUDIT_FIELD = { kind: (v) => KIND_LABEL[v] || v, number: (v) => v ? 'מס׳ ' + v : '', total: (v) => typeof v === 'number' ? (v / 100).toLocaleString('he-IL', { minimumFractionDigits: 2 }) + ' ₪' : '', name: (v) => v, username: (v) => 'משתמש ' + v, period: (v) => 'תקופה ' + v, gross: (v) => 'ברוטו ' + (v / 100).toLocaleString('he-IL') + ' ₪', count: (v) => v + ' שורות', status: (v) => v };
function auditText(details) { if (!details) return ''; let o; try { o = typeof details === 'string' ? JSON.parse(details) : details; } catch { return String(details); } if (!o || typeof o !== 'object') return String(o);
  return Object.entries(o).filter(([k, v]) => v != null && k !== 'id' && AUDIT_FIELD[k]).map(([k, v]) => AUDIT_FIELD[k](v)).filter(Boolean).join(' · '); }

boot().catch(fail);

// ---------- תיבת קליטה ----------
const INBOX_KIND = { purchase_invoice: 'חשבונית ספק', purchase_credit: 'זיכוי מספק', receipt: 'קבלה', bill: 'חשבון לתשלום', work_order: 'הזמנת עבודה / הצעת מחיר', other: 'אחר' };
async function pageInbox(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const status = q.get('s') || 'new';
  // לשוניות לפי ישות: כל חברה, משק הבית, ו"לא ברור" — כדי שהמסך הראשי לא יהיה מבולגן
  const ent = status === 'new' ? (q.get('e') || '') : '';
  const counts = await api('/api/inbox/counts'); // קודם: משייך מחדש מה שעוד לא שויך
  const items = await api(`/api/inbox?status=${status}${ent ? '&entity=' + ent : ''}`);
  state._inbox = counts.new || 0;
  const ai = state.features && state.features.ai;
  const be = counts.byEntity || {};
  const tabs = status === 'new' && (state.companies.length > 1 || be.none) ? `<div class="seg" style="margin:6px 0 10px;flex-wrap:wrap">
      <a class="${!ent ? 'active' : ''}" href="#/inbox?s=new">הכל (${counts.new || 0})</a>
      ${be.none ? `<a class="${ent === 'none' ? 'active' : ''}" href="#/inbox?s=new&e=none">❓ לא ברור (${be.none})</a>` : ''}
      ${state.companies.filter(c => be[c.id]).map(c => `<a class="${ent == c.id ? 'active' : ''}" href="#/inbox?s=new&e=${c.id}">${c.entity_type === 'household' ? '🏡 ' : ''}${e(c.name)} (${be[c.id]})</a>`).join('')}</div>` : '';
  el.innerHTML = `<div class="row between"><h1>תיבת קליטה</h1>
      <div class="row"><a class="btn ${status === 'new' ? 'primary' : ''}" href="#/inbox?s=new">ממתין (${counts.new || 0})</a>
      <a class="btn ${status === 'done' ? 'primary' : ''}" href="#/inbox?s=done">טופל (${counts.done || 0})</a>
      <a class="btn ${status === 'ignored' ? 'primary' : ''}" href="#/inbox?s=ignored">הוסתר (${counts.ignored || 0})</a></div></div>${tabs}
    <div class="card" id="drop" style="border:2px dashed #94a3b8;text-align:center;padding:22px;cursor:pointer">
      <b>גרור לכאן חשבוניות, קבלות והזמנות (PDF או תמונה)</b> — אפשר הרבה קבצים בבת אחת, גם מהעבר.<br>
      <span class="muted small">או לחץ כאן לבחירת קבצים. מסמכים מהמייל נכנסים לכאן לבד (מגדירים בדף "חיבורים").</span>
      <input type="file" id="upf" multiple accept=".pdf,image/*" style="display:none"></div>
    <div class="row" style="margin:-4px 0 10px"><button class="small" id="waexp">📲 ייבוא שיחת ווטסאפ (קובץ ZIP מהטלפון)</button></div>
    ${ai && counts.unread ? `<div class="alert info">📥 ${counts.unread} קבצים נכנסו בלי קריאה אוטומטית (ייבוא גדול). אפשר לפתוח כל אחד ולקרוא רק אותו ("✨ קרא שוב"), או לקרוא את כולם — בערך $${Math.max(1, Math.round(counts.unread * 0.03))}. <button class="small primary" id="readall">✨ קרא את כולם</button></div>` : ''}
    ${status === 'new' && items.some(i => i.ready) ? `<div class="alert ok">✅ ${items.filter(i => i.ready).length} חשבוניות מוכנות — ספק מוכר או סיווג ברור, כל הפרטים נקראו. רואה החשבון יבדוק אותן אחר כך במסך "בדיקת רו״ח". <button class="small primary" id="okready">אשר את כל המוכנות</button></div>` : ''}
    ${ai ? '' : '<div class="alert info small">טיפ: בדף "חיבורים" אפשר להפעיל קריאה אוטומטית — התוכנה תמלא לבד ספק, סכום, מע"מ וחברה.</div>'}
    <div class="card">${items.length ? `<table class="tbl"><thead><tr><th>התקבל</th><th>מקור</th><th>קובץ</th><th>חברה</th><th>מה זה</th><th>ספק</th><th>סכום</th><th></th></tr></thead><tbody>
      ${items.map(it => { const x = it.extracted || {}; return `<tr>
        <td>${fmtDate((it.received_at || '').slice(0, 10))}</td>
        <td>${it.source === 'email' ? '📧 ' + e((it.from_addr || '').replace(/<.*>/, '').slice(0, 25)) : it.source === 'whatsapp' ? '💬 ' + e((it.from_addr || '').replace(/^ווטסאפ( \(ייצוא\))?:\s*/, '').slice(0, 25)) : it.source === 'folder' ? '📁' : '⬆'}</td>
        <td><a href="/api/inbox/${it.id}/file" target="_blank">${e((it.original_name || '').slice(0, 40))}</a></td>
        <td>${e(it.company_name || '—')}</td>
        <td>${e(INBOX_KIND[it.kind] || (it.extract_error ? '⚠ לא נקרא' : it.no_ai && !it.extracted ? '— (לא נקרא)' : ai && status === 'new' ? 'נקרא…' : '—'))}</td>
        <td>${it.urgent ? `<span class="pill-bad">🚨 ${e(it.urgent)}</span> ` : ''}${e(x.supplier_name || '')}${it.ready ? ' <span class="pill-ok" title="מוכן לאישור">✔ מוכן</span>' : ''}</td><td>${x.total ? money(Math.round(x.total * 100)) : ''}</td>
        <td class="nowrap">${status === 'new' ? `<button class="primary small" data-open="${it.id}">טפל</button> <button class="small" data-ign="${it.id}">הסתר</button>`
          : it.document_id ? `<a class="small" onclick="viewDocOf(${it.company_id},${it.document_id})">ההוצאה</a>` : `<button class="small" data-res="${it.id}">החזר לטיפול</button>`}</td></tr>`; }).join('')}
      </tbody></table>` : `<div class="empty">${status === 'new' ? 'אין מסמכים שמחכים. 🎉' : 'אין כאן כלום.'}</div>`}</div>`;
  const upf = $('#upf', el), drop = $('#drop', el);
  const send = async (files) => {
    if (!files.length) return;
    const fd = new FormData(); [...files].forEach(f => fd.append('files', f));
    drop.innerHTML = `<b>מעלה ${files.length} קבצים…</b>`;
    try { const r = await api('/api/inbox/upload', { method: 'POST', body: fd }); toast(`נוספו ${r.added} מסמכים${r.dup ? ` · ${r.dup} כבר היו` : ''}${r.skipped ? ` · ${r.skipped} לא נתמכו` : ''}`); }
    catch (ex) { fail(ex); }
    render();
  };
  drop.onclick = () => upf.click(); upf.onchange = () => send(upf.files);
  drop.ondragover = (ev) => { ev.preventDefault(); drop.style.background = '#eff6ff'; };
  drop.ondragleave = () => { drop.style.background = ''; };
  drop.ondrop = (ev) => { ev.preventDefault(); send(ev.dataTransfer.files); };
  $$('[data-ign]', el).forEach(b => b.onclick = async () => { await post(`/api/inbox/${b.dataset.ign}/ignore`); render(); });
  $$('[data-res]', el).forEach(b => b.onclick = async () => { try { await post(`/api/inbox/${b.dataset.res}/restore`); render(); } catch (ex) { fail(ex); } });
  $$('[data-open]', el).forEach(b => b.onclick = () => inboxModal(items.find(i => i.id == b.dataset.open)));
  // רענון אוטומטי כל עוד יש מסמכים שעוד נקראים
  if ($('#readall', el)) $('#readall', el).onclick = async () => { try { const r = await post('/api/inbox/read-all', {}); toast(`קורא ${r.started} קבצים — זה לוקח כמה דקות`); render(); } catch (ex) { fail(ex); } };
  $('#waexp', el).onclick = () => waExportModal();
  if ($('#okready', el)) $('#okready', el).onclick = async (ev) => { ev.target.disabled = true; try { const r = await post('/api/inbox/approve-ready', {}); toast(`אושרו ${r.done} חשבוניות${r.failed.length ? ` · ${r.failed.length} נשארו לטיפול ידני (${r.failed.map(f => f.error).slice(0, 2).join('; ')})` : ''}`, !!r.failed.length); render(); } catch (ex) { fail(ex); ev.target.disabled = false; } };
  if (ai && status === 'new' && items.some(i => !i.extracted && !i.extract_error && !i.no_ai)) { const tok = state._inboxPoll = (state._inboxPoll || 0) + 1; setTimeout(() => inboxQuietRefresh(tok), 8000); }
}

// רענון שקט: בונה את הרשימה ברקע ומחליף רק כשהיא מוכנה, בלי לקפוץ למעלה.
// לא מרענן כשחלון פתוח או כשמקלידים — מנסה שוב אחר כך.
async function inboxQuietRefresh(tok) {
  if (tok !== state._inboxPoll || !location.hash.startsWith('#/inbox')) return;
  const page = $('#page'); const mr = $('#modal-root');
  const a = document.activeElement;
  if (!page || (mr && mr.children.length) || (a && /INPUT|SELECT|TEXTAREA/.test(a.tagName)) || window.getSelection().toString()) return setTimeout(() => inboxQuietRefresh(tok), 8000);
  const box = document.createElement('div');
  try { await pageInbox(box); } catch { return; }
  if (!location.hash.startsWith('#/inbox') || (mr && mr.children.length)) return;
  const y = window.scrollY; const tw = $('.table-wrap', page); const ty = tw ? tw.scrollTop : 0;
  page.replaceChildren(...box.childNodes);
  const tw2 = $('.table-wrap', page); if (tw2) tw2.scrollTop = ty;
  window.scrollTo(0, y);
}

// בדיקת רואה החשבון: כל מה שנרשם מתיבת הקליטה. משנים סעיף בלחיצה — היומן מתוקן והתוכנה לומדת
// תרומות: קבלה לכל תרומה, ומספר הדיווח ל"תרומות ישראל" (סעיף 46)
async function pageDonations(el) {
  const year = new URLSearchParams(location.hash.split('?')[1] || '').get('y') || String(new Date().getFullYear());
  const r = await api(C(`/donations?year=${year}`));
  const admin = state.user?.role === 'admin';
  const GOV = 'https://www.gov.il/he/service/report-public-institution-receipt-donation';
  const unreported = r.list.filter(d => d.status !== 'cancelled' && !d.don_report).length;
  el.innerHTML = `<div class="row between"><h1>תרומות</h1><div class="row"><button class="primary" id="dnnew">+ קבלה על תרומה</button>
      <select id="dny">${[0, 1, 2].map(i => String(new Date().getFullYear() - i)).map(y => `<option ${y === year ? 'selected' : ''}>${y}</option>`).join('')}</select></div></div>
    <div class="card small">${r.sec46 ? `✅ לעמותה אישור לפי סעיף 46 (בתוקף עד ${fmtDate(r.sec46_until)}). <b>כל תרומה מדווחת למערכת "תרומות ישראל" של רשות המסים</b> (חובה מ-1.1.2026), ומספר הדיווח מודפס על הקבלה עם הנוסח "פרטי התרומה דווחו לרשות המסים".<br>
        החיבור הישיר מהתוכנה עוד לא פעיל. בינתיים מדווחים ב<a href="${GOV}" target="_blank">שירות המקוון של רשות המסים</a> ומקלידים כאן את מספר הדיווח.${unreported ? ` <b>${unreported} קבלות עוד בלי מספר דיווח.</b> <a href="${C(`/donations/csv?year=${year}`)}">⬇ רשימה לדיווח (CSV)</a>` : ''}`
      : `ℹ לעמותה לא רשום אישור לפי סעיף 46. הקבלות כאן הן קבלות רגילות על תרומה (בלי זיכוי מס לתורם).`}
      ${admin ? `<div class="row" style="margin-top:8px"><label>אישור סעיף 46 בתוקף עד <input type="date" id="s46" value="${e(r.sec46_until || '')}"></label><button class="small" id="s46save">שמור</button></div>` : ''}</div>
    ${r.candidates.length ? `<div class="card"><b>כסף שנכנס לבנק ועוד לא שויך</b> <span class="muted small">— תרומה? לוחצים "🎁 זו תרומה" והקבלה נוצרת מהתנועה.</span>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>תאריך</th><th>תיאור</th><th>סכום</th><th></th></tr></thead><tbody>
      ${r.candidates.map(t => `<tr><td>${fmtDate(t.date)}</td><td>${e(t.description || '')}</td><td class="num">${money(t.amount)}</td><td><button class="small primary" data-dtx="${t.id}" data-amt="${t.amount}" data-desc="${e(t.description || '')}">🎁 זו תרומה</button></td></tr>`).join('')}
      </tbody></table></div></div>` : ''}
    <div class="card">${r.list.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>קבלה</th><th>תאריך</th><th>תורם</th><th>ת.ז / ח.פ</th><th>סכום</th><th>אמצעי</th>${r.sec46 ? '<th>מספר דיווח</th>' : ''}<th></th></tr></thead><tbody>
      ${r.list.map(d => `<tr class="${d.status === 'cancelled' ? 'muted' : ''}"><td>${e(d.number || '')}</td><td>${fmtDate(d.date)}</td><td>${e(d.contact_name)}</td><td>${d.contact_tax_id === '999999999' ? 'עילום שם' : d.contact_tax_id === '888888888' ? 'תושב חוץ' : e(d.contact_tax_id || '')}</td><td class="num">${money(d.total)}</td><td class="small">${e(d.pay)}</td>
        ${r.sec46 ? `<td>${d.status === 'cancelled' ? 'בוטלה' : `<input data-rep="${d.id}" value="${e(d.don_report || '')}" placeholder="להקליד אחרי הדיווח" style="width:150px">`}</td>` : ''}
        <td><a class="small" onclick="viewDocOf(${state.cid},${d.id})">הקבלה</a></td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty">אין עדיין קבלות על תרומות ב-${year}.</div>`}</div>`;
  $('#dny', el).onchange = (ev) => { location.hash = `#/donations?y=${ev.target.value}`; };
  if ($('#s46save', el)) $('#s46save', el).onclick = async () => { try { await put(C('/donations/sec46'), { until: $('#s46', el).value || null }); toast('נשמר'); render(); } catch (ex) { fail(ex); } };
  $$('[data-rep]', el).forEach(i => i.onchange = async () => { try { await post(C(`/donations/${i.dataset.rep}/report`), { report: i.value }); toast(i.value ? 'מספר הדיווח נשמר — יודפס על הקבלה' : 'נמחק'); } catch (ex) { fail(ex); } });
  const donModal = (t) => modal(t ? 'קבלה על תרומה מתנועת בנק' : 'קבלה על תרומה', `<form id="dnf" class="form">
      ${t ? `<div class="full small">${fmtDate(t.date || '')} · ${e(t.desc)} · <b>${money(t.amount)}</b></div>` : `<label class="f">תאריך<input type="date" name="date" value="${new Date().toISOString().slice(0, 10)}" required></label><label class="f">סכום ₪<input name="amount" type="number" step="0.01" required></label>`}
      <label class="f">שם התורם<input name="donor_name" placeholder="ריק = עילום שם"></label>
      <label class="f">ת.ז / ח.פ של התורם<input name="donor_id" inputmode="numeric" placeholder="ריק = עילום שם"></label>
      <label class="f full"><input type="checkbox" name="foreign"> תושב חוץ (בלי ת.ז ישראלית)</label>
      <label class="f full">איך שולם<select name="pay_code">${Object.entries(r.pay).map(([k, v]) => `<option value="${k}" ${k === (t ? '04' : '01') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <div class="full muted small">לזיכוי מס התורם צריך שם ומספר זהות. ${r.sec46 ? 'אחרי ההפקה — לדווח ל"תרומות ישראל" ולהקליד כאן את מספר הדיווח.' : ''}</div></form>
      <div class="actions"><button class="primary" id="dnok">הפק קבלה</button><button data-close>ביטול</button></div>`, { onOpen: (m, close) => {
      $('#dnok', m).onclick = async () => { const f = formData($('#dnf', m)); const body = { donor_name: f.donor_name, donor_id: f.foreign ? '888888888' : f.donor_id, pay_code: f.pay_code };
        if (t) body.txn_id = t.id; else { body.date = f.date; body.amount = f.amount; }
        try { await post(C('/donations'), body); close(); toast('הקבלה הופקה'); render(); } catch (ex) { fail(ex); } };
    } });
  $('#dnnew', el).onclick = () => donModal(null);
  $$('[data-dtx]', el).forEach(b => b.onclick = () => { const row = r.candidates.find(c => c.id == b.dataset.dtx); donModal({ id: row.id, date: row.date, amount: row.amount, desc: row.description || '' }); });
}

// חשבוניות חסרות: חיוב בבנק / באשראי בלי חשבונית ← בקשה מהספק בלחיצה
async function pageMissing(el) {
  const all = (location.hash.split('?')[1] || '').includes('all=1');
  const r = await api(C(`/missing${all ? '?all=1' : ''}`));
  const open = r.list.filter(x => !x.in_inbox && x.ack !== 'requested' && x.ack !== 'none');
  const sum = open.reduce((s, x) => s + x.amount, 0);
  el.innerHTML = `<div class="row between"><h1>חשבוניות חסרות</h1>
      <div class="row"><a class="btn ${all ? '' : 'primary'}" href="#/missing">חסרות</a><a class="btn ${all ? 'primary' : ''}" href="#/missing?all=1">כולל מה שסימנתי</a></div></div>
    <div class="alert info small">כאן כל תשלום מהבנק או מכרטיס האשראי שאין עליו חשבונית. רואה החשבון יצטרך חשבונית על כל אחד. לוחצים "בקש חשבונית" — נפתח מייל מוכן לספק, ונשלח רק כשלוחצים "שלח". כשהחשבונית מגיעה לתיבת הקליטה ומאושרת — התשלום נסגר מולה לבד.</div>
    ${open.length ? `<div class="alert warn">${open.length} תשלומים בלי חשבונית · ${money(sum)}</div>` : ''}
    <div class="card">${r.list.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>תאריך</th><th>מאיפה</th><th>תיאור</th><th>סכום</th><th>ספק</th><th>מצב</th><th></th></tr></thead><tbody>
      ${r.list.map(x => `<tr>
        <td>${fmtDate(x.date)}</td><td class="small">${x.bank_kind === 'credit_card' ? '💳' : '🏦'} ${e(x.bank_name)}</td><td>${e(x.description || '')}</td><td class="num">${money(x.amount)}</td>
        <td>${e(x.supplier || '')}</td>
        <td class="small">${x.in_inbox ? `<a href="#/inbox">📥 כנראה כבר בתיבת הקליטה</a>` : x.ack === 'requested' ? `✉ ביקשנו ${fmtDate((x.ack_at || '').slice(0, 10))}${x.to_addr ? ` (${e(x.to_addr)})` : ''}` : x.ack === 'none' ? 'לא צריך חשבונית' : '<b>חסרה</b>'}</td>
        <td class="nowrap">${x.in_inbox ? '' : `<button class="small primary" data-req="${x.id}">✉ בקש חשבונית</button> `}${x.ack === 'none' ? `<button class="small" data-unack="${x.id}">החזר</button>` : `<button class="small" data-none="${x.id}" title="למשל: תרומה, קנס, העברה לחשבון אחר">לא צריך</button>`}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">אין תשלומים בלי חשבונית. 🎉 (כדי שזה יעבוד צריך לייבא תנועות בנק ואשראי בדף "בנק")</div>'}</div>`;
  $$('[data-none]', el).forEach(b => b.onclick = async () => { try { await post(C(`/missing/${b.dataset.none}/ack`), { state: 'none' }); render(); } catch (ex) { fail(ex); } });
  $$('[data-unack]', el).forEach(b => b.onclick = async () => { try { await post(C(`/missing/${b.dataset.unack}/ack`), { state: null }); render(); } catch (ex) { fail(ex); } });
  $$('[data-req]', el).forEach(b => b.onclick = async () => {
    try {
      const d = await api(C(`/missing/${b.dataset.req}/request`));
      modal('בקשת חשבונית מהספק', `<form id="rqf" class="form">
        <label class="f full">למי (מייל הספק)<input name="to" type="email" required value="${e(d.to)}" placeholder="billing@supplier.co.il"></label>
        <label class="f full">נושא<input name="subject" value="${e(d.subject)}"></label>
        <label class="f full">הודעה<textarea name="text" rows="9">${e(d.text)}</textarea></label>
        <div class="full muted small">נשלח מתיבת המייל שמחוברת בתוכנה. אם אין — ייפתח המייל במחשב שלך.</div></form>
        <div class="actions"><button class="primary" id="rqsend">שלח</button><button data-close>ביטול</button></div>`, { onOpen: (m, close) => {
        $('#rqsend', m).onclick = async () => { const f = formData($('#rqf', m)); if (!f.to) return toast('חסר מייל של הספק', true);
          try { const x = await post(C(`/missing/${b.dataset.req}/request`), f); if (x.mailto) { location.href = x.mailto; await post(C(`/missing/${b.dataset.req}/ack`), { state: 'requested' }); } close(); toast(x.sent ? 'הבקשה נשלחה' : 'נפתח מייל במחשב — שלח משם'); render(); } catch (ex) { fail(ex); } };
      } });
    } catch (ex) { fail(ex); }
  });
}

async function pageReview(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const all = q.get('all') === '1';
  const [r, accounts] = await Promise.all([api(C(`/review${all ? '?all=1' : ''}`)), api(C('/accounts'))]);
  const exp = accounts.filter(a => a.active && (['cogs', 'expense', 'finance', 'other'].includes(a.type) || a.role === 'fixed_assets'));
  const SRC = { learned: '✔ ספק מוכר', ai: '✨ הצעת התוכנה', ai_unsure: '❓ ניחוש', user: '👤 המשתמש בחר' };
  el.innerHTML = `<div class="row between"><h1>בדיקת רואה חשבון</h1>
      <div class="row"><a class="btn ${all ? '' : 'primary'}" href="#/review">לבדיקה (${r.pending})</a><a class="btn ${all ? 'primary' : ''}" href="#/review?all=1">הכל</a></div></div>
    <div class="alert info small">כאן כל ההוצאות שנרשמו מתיבת הקליטה. משנים סעיף ← פקודת היומן מתוקנת, והחשבוניות הבאות מאותו ספק ייכנסו לסעיף החדש לבד. מה שתקין — מסמנים ✔ ולוחצים "סמן כנבדק".</div>
    <div class="card">${r.items.length ? `<div class="row" style="margin-bottom:8px"><label class="small"><input type="checkbox" id="rvall"> בחר הכל</label><button class="primary small" id="rvok">✔ סמן כנבדק</button></div>
      <div class="table-wrap"><table class="tbl"><thead><tr><th></th><th>תאריך</th><th>ספק</th><th>סכום</th><th>סעיף</th><th>מקור הסיווג</th><th>קובץ</th></tr></thead><tbody>
      ${r.items.map(d => `<tr>
        <td>${d.reviewed_at ? '✔' : `<input type="checkbox" data-rv="${d.id}">`}</td>
        <td>${fmtDate(d.date)}</td><td>${e(d.contact_name || '')}${d.description ? `<div class="muted small">${e(d.description.slice(0, 60))}</div>` : ''}</td>
        <td class="num">${money(d.total)}</td>
        <td><select data-acc="${d.id}">${exp.map(a => `<option value="${a.id}" ${a.id === d.account_id ? 'selected' : ''}>${e(a.code)} · ${e(a.name)}</option>`).join('')}</select></td>
        <td class="small">${e(SRC[d.class_src] || '')}${d.reviewed_by ? `<div class="muted">נבדק: ${e(d.reviewed_by)}</div>` : ''}</td>
        <td>${d.file_name ? `<a href="${C(`/documents/${d.id}/file`)}" target="_blank">📄</a>` : ''}</td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty">${all ? 'עוד לא נרשמו הוצאות מתיבת הקליטה.' : 'הכל נבדק. 🎉'}</div>`}</div>`;
  $$('[data-acc]', el).forEach(s => s.onchange = async () => { try { await post(C(`/review/${s.dataset.acc}/account`), { account_id: Number(s.value) }); toast('הסעיף עודכן — ולפעם הבאה התוכנה תדע'); render(); } catch (ex) { fail(ex); render(); } });
  if ($('#rvall', el)) $('#rvall', el).onchange = (ev) => $$('[data-rv]', el).forEach(c => c.checked = ev.target.checked);
  if ($('#rvok', el)) $('#rvok', el).onclick = async () => { const ids = $$('[data-rv]', el).filter(c => c.checked).map(c => Number(c.dataset.rv)); if (!ids.length) return toast('סמן קודם שורות', true); try { const x = await post(C('/review/ok'), { ids }); toast(`${x.done} סומנו כנבדקו`); render(); } catch (ex) { fail(ex); } };
}

async function viewDocOf(companyId, docId) {
  if (state.cid !== companyId) { state.cid = companyId; localStorage.setItem('cid', companyId); await loadAccounts(); }
  location.hash = '#/expenses'; setTimeout(() => viewDoc(docId), 300);
}

// "על מה הכסף?" — מי שאינו מנהל חשבונות בוחר במילים פשוטות, והתוכנה מוצאת את הסעיף
const PURPOSES = [
  ['🍽', 'אוכל וכיבוד', ['כיבוד', 'אירוח', 'מזון']],
  ['🏟', 'אולם / מקום לפעילות', ['אולמות', 'מתקני', 'שכר דירה', 'שכירות']],
  ['👕', 'ציוד לפעילות', ['ציוד ותלבושות', 'ציוד']],
  ['🚌', 'נסיעות והסעות', ['נסיעות', 'הסעות', 'תחבורה']],
  ['⛽', 'דלק ורכב', ['דלק', 'אחזקת רכב', 'רכב']],
  ['🧑‍🏫', 'מאמנים / שופטים', ['שיפוט', 'מאמנים']],
  ['🖇', 'משרד', ['משרדיות', 'משרד']],
  ['💻', 'תוכנה ומחשב', ['תוכנה', 'מחשוב']],
  ['📞', 'טלפון ואינטרנט', ['טלפון', 'אינטרנט']],
  ['💡', 'חשמל ומים', ['חשמל', 'מים']],
  ['⚖', 'רו״ח / עו״ד / יועץ', ['מקצועיים', 'ייעוץ', 'יעוץ']],
  ['🛡', 'ביטוח', ['ביטוח']],
  ['📣', 'פרסום', ['פרסום', 'שיווק']],
  ['🏛', 'אגרות ומיסים', ['אגרות', 'מיסים']],
  ['📦', 'סחורה / חומרים', ['קניות', 'חומרים']],
  ['❓', 'משהו אחר', ['שונות']],
];
const purposeChips = (accounts) => { const seen = new Set(); return PURPOSES.map(([ic, lbl, words]) => {
  const a = words.map(w => accounts.find(a => a.active && ['cogs', 'expense', 'finance', 'other'].includes(a.type) && a.name.includes(w))).find(Boolean);
  if (!a || seen.has(a.id)) return null; seen.add(a.id); return { ic, lbl, id: a.id, name: a.name }; }).filter(Boolean); };
const CLASS_SRC = { learned: '✔ כמו בפעם הקודמת אצל הספק הזה', ai: '✨ התוכנה הציעה לפי מה שכתוב בחשבונית', ai_unsure: '❓ התוכנה לא בטוחה — בחרו למטה על מה הכסף' };

async function inboxModal(it) {
  const x = it.extracted || {};
  let companyId = it.company_id || state.cid;
  const isImg = /^image\//.test(it.mime);
  const preview = isImg ? `<img src="/api/inbox/${it.id}/file" style="max-width:100%;max-height:70vh;border:1px solid #e2e8f0">`
    : `<iframe src="/api/inbox/${it.id}/file" style="width:100%;height:70vh;border:1px solid #e2e8f0"></iframe>`;
  const accFor = async (cid) => api(`/api/c/${cid}/accounts`);
  let accounts = companyId ? await accFor(companyId) : [];
  let cards = []; try { cards = (await api('/api/cards')).cards.filter(k => k.active); } catch { }
  const cardSel = () => { const l4s = [x.card_last4, x.card_last4_alt].map(v => String(v || '').replace(/\D/g, '').slice(-4)).filter(Boolean); const hit = cards.filter(k => l4s.includes(k.last4));
    return `<option value="0">בחשבון / בכרטיס של אותה ישות</option>${cards.map(k => `<option value="${k.id}" ${hit.length === 1 && hit[0].id === k.id ? 'selected' : ''}>💳 ${e(k.last4)} · ${e(k.company)}${k.label ? ' · ' + e(k.label) : ''}</option>`).join('')}`; };
  const accOpts = (sel) => '<option value="">— בחר סוג הוצאה —</option>' + accounts.filter(a => a.active && (['cogs', 'expense', 'finance', 'other'].includes(a.type) || a.role === 'fixed_assets'))
    .map(a => `<option value="${a.id}" ${a.id == sel ? 'selected' : ''}>${e(a.code)} · ${e(a.name)}</option>`).join('');
  modal('טיפול במסמך', `<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
    <div>${preview}</div>
    <div><form id="xf" class="form">
      <label class="f full">לאיזו חברה<select name="company_id" required><option value="">— בחר —</option>${state.companies.map(c => `<option value="${c.id}" ${c.id == companyId ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
      <label class="f full">מה זה<select name="kind">${Object.entries(INBOX_KIND).map(([k, l]) => `<option value="${k}" ${k === (it.kind || 'purchase_invoice') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div id="docfields" class="form" style="grid-column:1/-1">
        <label class="f">ספק<input name="contact_name" value="${e(x.supplier_name)}"></label>
        <label class="f">ח.פ ספק<input name="contact_tax_id" value="${e(x.supplier_tax_id)}"></label>
        <label class="f">תאריך<input type="date" name="date" value="${e(x.date || (it.received_at || '').slice(0, 10))}"></label>
        <label class="f">מספר חשבונית<input name="number" value="${e(x.invoice_number)}"></label>
        <label class="f">מטבע<select name="currency">${['ILS', 'USD', 'EUR', 'GBP', 'CHF', 'JPY', 'CAD', 'AUD'].map(c => `<option value="${c}" ${(String(x.currency || 'ILS').toUpperCase() === c) ? 'selected' : ''}>${c === 'ILS' ? '₪ שקל' : c}</option>`).join('')}</select></label>
        <label class="f fxrow">שער יציג<input name="fx_rate" type="number" step="0.0001" inputmode="decimal"><span class="hint" id="fxinfo"></span></label>
        <label class="f"><span id="totlbl">סכום כולל מע"מ</span><input name="total" type="number" step="0.01" value="${e(x.total)}"></label>
        <label class="f vatrow">מתוכו מע"מ<input name="vat" type="number" step="0.01" value="${e(x.vat)}"></label>
        <div class="full small fxrow" id="fxils"></div>
        <div class="f full"><span>על מה הכסף?</span><div class="chips" id="chips"></div><span class="hint" id="clshint">${e(CLASS_SRC[x.class_src] || (x.account_id ? '' : 'בחרו במילים פשוטות — התוכנה תדע לאיזה סעיף זה שייך'))}</span></div>
        <label class="f full">סוג ההוצאה (הסעיף בהנהלת החשבונות)<select name="account_id">${accOpts(x.account_id)}</select></label>
        <label class="f">קיזוז מע"מ<select name="vat_deductible_pct">${VAT_DED.map(([v, l]) => `<option value="${v}" ${Number(v) === Number(x.vat_deductible_pct ?? 100) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="f">מספר הקצאה<input name="allocation_number" value="${e(x.allocation_number)}"></label>
        ${cards.length ? `<label class="f full">שולם בכרטיס<select name="card_id">${cardSel()}</select><span class="hint">כרטיס של ישות אחרת ← נרשם אוטומטית מי חייב למי (הלוואת בעלים / חוב לחברה).${x.card_last4 ? ` בחשבונית מופיע כרטיס ${e(x.card_last4)}${x.card_last4_alt ? ' / ' + e(x.card_last4_alt) : ''}${x.card_wallet ? ' (ארנק דיגיטלי)' : ''}.` : ''}</span></label>` : ''}
        <label class="f full">תיאור<input name="description" value="${e(x.description)}"></label>
      </div>
      <label class="f full">הערה<input name="note" value="${e(it.note)}" placeholder="למשל: פרויקט, מספר הזמנה"></label>
      ${it.subject ? `<div class="full muted small">מהמייל: ${e(it.subject)}</div>` : ''}
      ${it.extract_error ? `<div class="full alert bad small">הקריאה האוטומטית נכשלה: ${e(it.extract_error)}</div>` : ''}
    </form>
    <div class="actions"><button class="primary" id="ok">אשר</button>${state.features && state.features.ai ? '<button id="reread">✨ קרא שוב</button>' : ''}<button data-close>סגור</button></div></div></div>`, {
    wide: true, onOpen: (m, close) => {
      const f = $('#xf', m);
      const sync = () => { $('#docfields', m).style.display = ['purchase_invoice', 'purchase_credit'].includes(f.kind.value) ? '' : 'none'; $('#ok', m).textContent = ['purchase_invoice', 'purchase_credit'].includes(f.kind.value) ? 'אשר ורשום הוצאה' : f.kind.value === 'bill' ? 'אשר והעבר למרכז התשלומים' : 'אשר ושמור בארכיון'; if (f.card_id) f.card_id.closest('label').style.display = f.kind.value === 'purchase_invoice' ? '' : 'none'; };
      f.kind.onchange = sync; sync();
      // כפתורי "על מה הכסף?"
      const chipsDraw = () => { const sel = Number(f.account_id.value); $('#chips', m).innerHTML = purposeChips(accounts).map(c => `<button type="button" data-acc="${c.id}" class="${c.id === sel ? 'on' : ''}" title="${e(c.name)}">${c.ic} ${e(c.lbl)}</button>`).join('');
        $$('[data-acc]', m).forEach(b => b.onclick = () => { f.account_id.value = b.dataset.acc; userPicked = true; chipsDraw(); $('#clshint', m).textContent = `נרשם כ: ${b.title}`; }); };
      let userPicked = false; f.account_id.addEventListener('change', () => { userPicked = true; chipsDraw(); }); chipsDraw();
      // מטבע חוץ: שער יציג מבנק ישראל לתאריך החשבונית, והסכום בשקלים
      const fxShow = () => { const cur = f.currency.value; const foreign = cur !== 'ILS';
        $$('.fxrow', m).forEach(x => x.style.display = foreign ? '' : 'none'); $('.vatrow', m).style.display = foreign ? 'none' : '';
        $('#totlbl', m).textContent = foreign ? `סכום ב-${cur}` : 'סכום כולל מע"מ';
        const t = Number(f.total.value), r = Number(f.fx_rate.value);
        $('#fxils', m).innerHTML = foreign && t && r ? `= <b>${money(Math.round(t * r * 100))}</b> לפי שער ${r} · חשבונית מחו"ל — בלי מע"מ ישראלי` : ''; };
      const fxLoad = async () => { if (f.currency.value === 'ILS') return fxShow(); if (!f.date.value) return fxShow();
        $('#fxinfo', m).textContent = 'מביא שער…';
        try { const r = await api(`/api/fx?currency=${f.currency.value}&date=${f.date.value}`); f.fx_rate.value = r.rate; $('#fxinfo', m).textContent = `שער יציג ${fmtDate(r.date)} · בנק ישראל`; }
        catch (ex) { $('#fxinfo', m).textContent = 'לא הצלחתי להביא שער — אפשר להקליד ידנית'; }
        fxShow(); };
      f.currency.onchange = fxLoad; f.date.addEventListener('change', fxLoad); f.total.addEventListener('input', fxShow); f.fx_rate.addEventListener('input', fxShow); fxLoad();
      f.company_id.onchange = async () => { companyId = Number(f.company_id.value); accounts = companyId ? await accFor(companyId) : []; f.account_id.innerHTML = accOpts(null); userPicked = true; chipsDraw(); };
      if ($('#reread', m)) $('#reread', m).onclick = async () => { try { await post(`/api/inbox/${it.id}/extract`); close(); toast('נקרא מחדש'); render(); } catch (ex) { fail(ex); } };
      $('#ok', m).onclick = async () => {
        const d = formData(f);
        if (!d.company_id) return toast('בחר חברה', true);
        const body = { company_id: Number(d.company_id), kind: d.kind, note: d.note, card_id: d.card_id !== undefined ? Number(d.card_id) : undefined,
          class_src: userPicked || Number(d.account_id) !== Number(x.account_id) ? 'user' : (x.class_src || 'user') };
        if (['purchase_invoice', 'purchase_credit'].includes(d.kind)) {
          if (!d.contact_name || !d.total || !d.account_id || !d.date) return toast('מלא ספק, תאריך, סכום וסוג הוצאה', true);
          body.document = { contact_name: d.contact_name, contact_tax_id: d.contact_tax_id, date: d.date, number: d.number, total: d.total, account_id: d.account_id,
            vat_deductible_pct: d.vat_deductible_pct, allocation_number: d.allocation_number, description: d.description || d.note };
          if (d.currency && d.currency !== 'ILS') { if (!Number(d.fx_rate)) return toast('חסר שער המרה', true); body.document.currency = d.currency; body.document.fx_rate = Number(d.fx_rate); }
          else if (d.vat !== '') body.document.vat = d.vat;
        }
        try { const r = await post(`/api/inbox/${it.id}/approve`, body); close(); toast(r.note ? r.note : r.cross ? `אושר. שולם בכרטיס של ${r.cross.payer} — נרשם כחוב ביניהם.` : 'אושר'); render(); } catch (ex) { fail(ex); }
      };
    }
  });
}

// ---------- חיבורים ----------
async function pageConnections(el) {
  const [{ connections, ai }, fold] = await Promise.all([api('/api/connections'), api('/api/folders')]);
  const mails = connections.filter(c => c.type === 'imap');
  el.innerHTML = `<h1>חיבורים</h1>
  <div class="grid2">
    <div class="card"><h2>📧 מייל — קליטת חשבוניות אוטומטית</h2>
      <p class="muted small">מחברים את תיבת המייל הקיימת של המשתמש. כל 10 דקות התוכנה בודקת מיילים חדשים, וקבצים מצורפים (PDF ותמונות) עוברים ל"תיבת קליטה". מה שלא נראה כמו חשבונית, קבלה או הזמנה — מוסתר לבד.</p>
      ${qp('oauth') === 'ok' ? `<div class="alert ok">✔ התיבה ${e(qp('mail') || '')} חוברה. הקליטה מתחילה בדקות הקרובות.</div>` : qp('oauth') === 'err' ? `<div class="alert warn">החיבור לא הושלם: ${e(qp('msg') || '')}</div>` : ''}
      ${mails.map(c => `<div class="card" style="margin:8px 0"><div class="row between"><b>${e(c.name)}</b>${c.config.oauth ? ' <span class="pill info">מחובר בלחיצה</span>' : ''}<span class="${c.active ? 'ok' : 'muted'}">${c.active ? '● פעיל' : 'מושהה'}</span></div>
        <div class="muted small">${e(c.config.user || '')} · תיקייה: ${e(c.config.folder || 'INBOX')}${c.last_run ? ` · נבדק ${e(c.last_run)}: ${e(c.last_status || '')}` : ''}</div>
        <div class="row" style="margin-top:8px"><button class="small primary" data-sync="${c.id}">בדוק עכשיו</button><button class="small" data-edit="${c.id}">ערוך</button><button class="small" data-del="${c.id}">מחק</button></div></div>`).join('') || '<div class="muted">אין עדיין תיבת מייל מחוברת.</div>'}
      ${state.features?.oauth?.google || state.features?.oauth?.microsoft ? `<div class="row" style="margin-top:10px">${state.features.oauth.google ? '<button class="primary" data-oauth="google">התחבר עם Google</button>' : ''}${state.features.oauth.microsoft ? '<button class="primary" data-oauth="microsoft">התחבר עם Outlook</button>' : ''}</div>
        <p class="small muted">בלחיצה: נפתח חלון של גוגל, בוחרים חשבון ומאשרים — וזהו. בלי סיסמת אפליקציה.</p>
        <details><summary class="small">דרך אחרת: עם סיסמת אפליקציה</summary><button id="addmail" style="margin-top:8px">+ חבר תיבת מייל</button></details>`
      : '<button class="primary" id="addmail" style="margin-top:10px">+ חבר תיבת מייל</button>'}</div>

    <div class="card" id="wacard"><h2>💬 ווטסאפ — קליטת חשבוניות</h2><div class="muted">טוען…</div></div>

    <div class="card"><h2>✨ קריאה אוטומטית של חשבוניות</h2>
      <p class="muted small">כשמופעל, התוכנה קוראת כל מסמך שנכנס וממלאת לבד: ספק, סכום, מע"מ, תאריך, סוג הוצאה ולאיזו חברה הוא שייך. נדרש מפתח של Claude (עלות של אגורות לחשבונית).</p>
      <div class="${ai.enabled ? 'ok' : 'muted'}">${ai.enabled ? '● מופעל' : 'לא מופעל'}</div>
      ${ai.fromEnv || state.user?.role !== 'admin' ? '' : `<form id="aif" class="row" style="margin-top:8px"><input name="key" type="password" placeholder="sk-ant-…" style="flex:1"><button class="primary">שמור</button></form>`}</div>

    ${state.cloud ? '' : `<div class="card"><h2>📁 תיקיית קליטה במחשב</h2>
      <p class="muted small">הכי פשוט: גוררים קבצים לתיקייה, והתוכנה קולטת אותם לבד תוך 2 דקות.<br>
      • <b>מסמכים</b> — חשבוניות, קבלות והזמנות (PDF או תמונה, גם סריקות) ← תיבת קליטה.<br>
      • <b>בנק</b> — לכל חשבון בנק וכרטיס אשראי יש תיקייה משלו. שומרים לשם את האקסל שהורדתם מהאתר ← התנועות נכנסות לבד.</p>
      <div class="small" dir="ltr" style="text-align:left;background:#f8fafc;padding:6px 8px;border-radius:6px">${e(fold.root)}</div>
      ${fold.last ? `<div class="muted small" style="margin-top:6px">אחרון: ${e(fold.last.text)}</div>` : ''}
      <div class="row" style="margin-top:8px">${fold.canOpen ? '<button class="primary small" id="fopen">פתח את התיקייה</button>' : ''}<button class="small" id="fscan">בדוק עכשיו</button></div></div>`}

    <div class="card"><h2>🏦 בנקים וכרטיסי אשראי</h2>
      <p class="muted small">מורידים מאתר הבנק / חברת האשראי קובץ אקסל של התנועות, ושומרים בתיקיית הקליטה של החשבון (או מעלים במסך "בנק ואשראי"). התוכנה מזהה כפילויות, ומסווגת לבד לפי מה שלמדה.</p>
      <p class="muted small">אפשר גם למשוך ישירות מהבנק: במסך "בנק ואשראי" לוחצים "🔄 משוך מהבנק" ומקלידים את פרטי הכניסה לבנק (הם לא נשמרים).</p>
      <a class="btn" href="#/bank">למסך הבנק</a></div>

    <div class="card"><h2>📒 רואה חשבון / חשבשבת</h2>
      <p class="muted small">ייבוא: קובץ "מבנה אחיד" (BKMVDATA) מכל תוכנה רשומה — כל ההיסטוריה נכנסת.<br>ייצוא: קובץ מבנה אחיד לרואה החשבון, מתוך מסך הדוחות.</p>
      <div class="row"><a class="btn" href="#/settings?t=import">ייבוא</a><a class="btn" href="#/reports">ייצוא לרו"ח</a></div></div>
  </div>`;
  $('#addmail', el).onclick = () => mailModal();
  $$('[data-oauth]', el).forEach(b => b.onclick = async () => { try { const r = await post(`/api/oauth/${b.dataset.oauth}/start`, { company_id: null }); location.href = r.url; } catch (ex) { fail(ex); } });
  waCard($('#wacard', el));
  if ($('#fopen', el)) $('#fopen', el).onclick = () => post('/api/folders/open').catch(fail);
  if ($('#fscan', el)) $('#fscan', el).onclick = async () => { try { const r = await post('/api/folders/scan'); toast(`נקלטו ${r.documents} מסמכים ו-${r.txns} תנועות בנק${r.errors.length ? ' · ' + r.errors.length + ' שגיאות' : ''}`, !!r.errors.length); render(); } catch (ex) { fail(ex); } };
  $$('[data-edit]', el).forEach(b => b.onclick = () => mailModal(mails.find(c => c.id == b.dataset.edit)));
  $$('[data-del]', el).forEach(b => b.onclick = async () => { if (!confirmInline(b)) return; await del(`/api/connections/${b.dataset.del}`); render(); });
  $$('[data-sync]', el).forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = 'בודק…';
    try { const r = await post(`/api/connections/${b.dataset.sync}/sync`); toast(`נבדקו ${r.scanned} מיילים · נוספו ${r.added} מסמכים`); } catch (ex) { fail(ex); }
    render();
  });
  if ($('#aif', el)) $('#aif', el).onsubmit = async (ev) => {
    ev.preventDefault(); try { const r = await put('/api/settings/ai', { key: ev.target.key.value }); state.features.ai = r.enabled; toast(r.enabled ? 'הקריאה האוטומטית הופעלה' : 'נשמר'); render(); } catch (ex) { fail(ex); }
  };
}

// כפתור מחיקה בשתי לחיצות (בלי חלון קופץ)
function confirmInline(b) {
  if (b.dataset.armed) return true;
  b.dataset.armed = 1; const t = b.textContent; b.textContent = 'בטוח? לחץ שוב'; b.classList.add('danger');
  setTimeout(() => { delete b.dataset.armed; b.textContent = t; b.classList.remove('danger'); }, 4000);
  return false;
}

function mailModal(c) {
  const cfg = (c && c.config) || { provider: 'gmail', folder: 'INBOX' };
  modal(c ? 'עריכת תיבת מייל' : 'חיבור תיבת מייל', `<form id="mf" class="form">
    <label class="f full">שם (לזיהוי)<input name="name" required value="${e(c ? c.name : 'חשבוניות')}"></label>
    <label class="f">ספק המייל<select name="provider"><option value="gmail" ${cfg.provider === 'gmail' ? 'selected' : ''}>Gmail</option><option value="outlook" ${cfg.provider === 'outlook' ? 'selected' : ''}>Outlook / Office 365</option><option value="other" ${cfg.provider === 'other' ? 'selected' : ''}>אחר</option></select></label>
    <label class="f">כתובת המייל<input name="user" required value="${e(cfg.user)}" dir="ltr"></label>
    <label class="f">סיסמת אפליקציה<input name="pass" type="password" required value="${e(cfg.pass)}" dir="ltr"></label>
    <label class="f">תיקייה / תווית<input name="folder" value="${e(cfg.folder || 'INBOX')}" dir="ltr"></label>
    <label class="f other">שרת IMAP<input name="host" value="${e(cfg.host)}" dir="ltr"></label>
    <label class="f other">פורט<input name="port" value="${e(cfg.port || 993)}" dir="ltr"></label>
    <label class="f">לקלוט מיילים מתאריך<input type="date" name="since" value="${e(cfg.since || new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10))}"></label>
    <label class="chk full"><input type="checkbox" name="read_old" ${cfg.read_old ? 'checked' : ''}> לקרוא אוטומטית גם מיילים ישנים (מעל 45 יום). בלי הסימון — הם נכנסים לתיבת הקליטה, וקוראים רק את מה שצריך (חוסך כסף בסריקה גדולה אחורה).</label>
    <label class="f">שייך תמיד לחברה (לא חובה)<select name="company_id"><option value="">— לפי המסמך —</option>${state.companies.map(x => `<option value="${x.id}" ${x.id == cfg.company_id ? 'selected' : ''}>${e(x.name)}</option>`).join('')}</select></label>
    <label class="chk full"><input type="checkbox" name="archive_only" ${cfg.archive_only ? 'checked' : ''}> רק לייבוא דוחות לארכיון — בלי קליטה אוטומטית של כל הקבצים מהתיבה (מתאים לתיבה אישית)</label>
    <div class="full alert info small"><b>ב-Gmail:</b> נכנסים ל-myaccount.google.com ← אבטחה ← "סיסמאות אפליקציה", יוצרים סיסמה בשם "חשבון" ומדביקים כאן (16 אותיות). צריך שאימות דו-שלבי יהיה מופעל. הסיסמה נשמרת רק במחשב הזה.</div>
  </form><div class="actions"><button class="primary" id="msave">שמור ובדוק חיבור</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const f = $('#mf', m);
      const tog = () => $$('.other', m).forEach(x => x.style.display = f.provider.value === 'other' ? '' : 'none'); f.provider.onchange = tog; tog();
      $('#msave', m).onclick = async () => {
        if (!f.reportValidity()) return;
        const d = formData(f); const config = { provider: d.provider, user: d.user, pass: d.pass, folder: d.folder || 'INBOX', since: d.since, company_id: d.company_id ? Number(d.company_id) : null, archive_only: !!f.archive_only.checked, read_old: !!(f.read_old && f.read_old.checked) };
        if (d.provider === 'other') { config.host = d.host; config.port = d.port; }
        try {
          let id = c && c.id;
          if (id) await put(`/api/connections/${id}`, { name: d.name, config }); else id = (await post('/api/connections', { type: 'imap', name: d.name, config })).id;
          $('#msave', m).textContent = 'בודק חיבור…';
          await post(`/api/connections/${id}/test`);
          close(); toast('החיבור עובד ✔ המיילים ייקלטו תוך כמה דקות'); render();
        } catch (ex) { fail(ex); $('#msave', m).textContent = 'שמור ובדוק חיבור'; }
      };
    }
  });
}

// ---------- תזרים וצ'קים ----------
async function pageCashflow(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const tab = q.get('t') || 'flow';
  el.innerHTML = `<div class="row between"><h1>תזרים וצ'קים · ${e(company().name)}</h1>
    <div class="row">${[['flow', 'תזרים מזומנים'], ['out', "צ'קים לספקים"], ['in', "צ'קים מלקוחות / במשמרת"], ['fixed', 'תשלומים קבועים']].map(([k, l]) =>
      `<a class="btn ${tab === k ? 'primary' : ''}" href="#/cashflow?t=${k}">${l}</a>`).join('')}</div></div><div id="cf"></div>`;
  const box = $('#cf', el);
  if (tab === 'flow') return cashflowView(box, Number(q.get('min') || 0));
  if (tab === 'fixed') return recurringView(box);
  return chequesView(box, tab);
}

async function cashflowView(box, min) {
  const f = await api(C(`/cashflow?weeks=13&min=${min}`));
  const typeIcon = { cheque_in: '🟢 צ\'ק', cheque_out: '🔴 צ\'ק', receivable: '🧾', payable: '🛒', tax: '🏛', payroll: '👥', recurring: '🔁' };
  box.innerHTML = `
    <div class="cards4">
      <div class="card stat"><div class="muted small">בבנק היום</div><div class="big">${money(f.opening)}</div>
        <div class="muted small">${f.banks.map(b => `${e(b.name)} ${e(b.number || '')}: ${money(b.balance, { plain: true })} ${b.source === 'bank' ? `(דף בנק ${fmtDate(b.asOf)})` : '(לפי הספרים)'}`).join('<br>') || 'אין חשבון בנק'}</div></div>
      <div class="card stat"><div class="muted small">צפוי להיכנס (13 שבועות)</div><div class="big">${money(f.totals.in)}</div></div>
      <div class="card stat"><div class="muted small">צפוי לצאת</div><div class="big">${money(f.totals.out)}</div></div>
      <div class="card stat"><div class="muted small">יתרה צפויה בסוף</div><div class="big">${money(f.rows.length ? f.rows[f.rows.length - 1].balance : f.opening)}</div></div>
    </div>
    ${!f.banks.length ? `<div class="alert info">כדי שהתחזית תהיה אמיתית צריך יתרת פתיחה בבנק. <a href="#/bank">להוסיף חשבון בנק ←</a> ואז יתרות פתיחה (בלוח הבקרה). עד אז היתרה נחשבת 0.</div>`
      : f.alerts.length ? (() => { const low = f.alerts.reduce((m, a) => a.balanceAfter < m.balanceAfter ? a : m, f.alerts[0]);
        return `<div class="alert warn">היתרה הצפויה יורדת מתחת ל־${money(f.minBalance, { plain: true })} ₪ ב־${fmtDate(f.alerts[0].date)}. הנקודה הנמוכה: ${money(low.balanceAfter, { plain: true })} ₪ ב־${fmtDate(low.date)}.
        <details style="margin-top:6px"><summary>פירוט (${f.alerts.length})</summary><ul style="margin:6px 0 0">${f.alerts.slice(0, 12).map(a => `<li>${fmtDate(a.date)} — ${e(a.label)} (${money(-a.amount, { plain: true })} ₪). אחרי: ${money(a.balanceAfter, { plain: true })} ₪</li>`).join('')}</ul></details></div>`; })()
      : '<div class="alert ok">✔ לפי התחזית, יש כיסוי לכל הצ\'קים והתשלומים ב-13 השבועות הקרובים.</div>'}
    <div class="row" style="margin:8px 0"><label class="small">להתריע כשהיתרה יורדת מתחת ל־ <input id="minb" type="number" value="${min}" style="width:110px"> ₪</label></div>
    <div class="card"><div class="table-wrap"><table><tr><th>שבוע</th><th>נכנס</th><th>יוצא</th><th>יתרה בסוף השבוע</th><th>פירוט</th></tr>
      ${f.rows.map((r, i) => `<tr><td class="nowrap">${fmtDate(r.from).slice(0, 5)} – ${fmtDate(r.to).slice(0, 5)}</td>
        <td>${money(r.inflow)}</td><td>${money(r.outflow)}</td><td><b class="${r.balance < f.minBalance ? 'neg' : ''}">${money(r.balance)}</b></td>
        <td>${r.events.length ? `<details><summary>${r.events.length} תנועות</summary>${r.events.map(ev => `<div class="small">${typeIcon[ev.type] || ''} ${fmtDate(ev.date)} ${e(ev.label)} ${money(ev.amount)}${ev.overdue ? ' <span class="pill bad">באיחור</span>' : ''}</div>`).join('')}</details>` : '<span class="muted">—</span>'}</td></tr>`).join('')}
    </table></div></div>
    <p class="muted small">התחזית כוללת: יתרות בנק, צ'קים פתוחים, חשבוניות פתוחות של לקוחות וספקים (לפי תאריך התשלום, או 30 יום מהחשבונית), מע"מ, מקדמות, ניכויים, משכורות ותשלומים קבועים. חשבוניות שכבר מכוסות בצ'ק — סמן אותן כשולמו כדי שלא ייספרו פעמיים.</p>`;
  $('#minb', box).onchange = (ev) => { location.hash = `#/cashflow?t=flow&min=${Number(ev.target.value || 0)}`; };
}

async function chequesView(box, dir) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const status = q.get('s') || 'pending';
  const [list, banks] = await Promise.all([api(C(`/cheques?status=${status}`)), api(C('/bank-accounts'))]);
  const rows = list.filter(x => x.direction === dir);
  const ST = { pending: 'ממתין', cleared: 'נפרע', bounced: 'חזר', cancelled: 'בוטל' };
  const sum = rows.reduce((s, x) => s + x.amount, 0);
  box.innerHTML = `<div class="row between" style="margin:10px 0">
      <div class="row">${Object.entries(ST).map(([k, l]) => `<a class="btn small ${status === k ? 'primary' : ''}" href="#/cashflow?t=${dir}&s=${k}">${l}</a>`).join('')}<a class="btn small ${status === 'all' ? 'primary' : ''}" href="#/cashflow?t=${dir}&s=all">הכל</a></div>
      <div class="row"><button class="primary" id="addq">+ צ'ק ${dir === 'out' ? 'לספק' : 'מלקוח'}</button><button id="impq">⬆ ייבוא מאקסל של הבנק</button></div></div>
    ${dir === 'in' ? '<div class="alert info small">צ\'קים במשמרת: באתר הבנק ← צ\'קים ← "צ\'קים במשמרת / לגבייה" ← ייצוא לאקסל, ומעלים כאן. התוכנה מסמנת לבד צ\'ק שנפרע כשהוא מופיע בדף הבנק.</div>'
      : '<div class="alert info small">רושמים כאן כל צ\'ק שניתן לספק. התוכנה בודקת מול התזרים שיש מספיק כסף ביום הפירעון, ומסמנת לבד צ\'ק שירד מהחשבון.</div>'}
    <div class="card">${rows.length ? `<div class="table-wrap"><table><tr><th>פירעון</th><th>מס' צ'ק</th><th>${dir === 'out' ? 'ספק' : 'לקוח / מושך'}</th><th>חשבון</th><th>סכום</th><th>מצב</th><th>הערה</th><th></th></tr>
      ${rows.map(x => `<tr><td>${fmtDate(x.due_date)}${x.status === 'pending' && x.due_date < today() ? ' <span class="pill bad">עבר</span>' : ''}</td><td>${e(x.number || '')}</td><td>${e(x.contact_name || '')}</td>
        <td class="small">${e(x.bank_name || '')} ${e(x.bank_number || '')}</td><td>${money(x.amount)}</td><td>${ST[x.status]}</td><td class="small">${e(x.note || '')}</td>
        <td class="nowrap">${x.status === 'pending' ? `<button class="small" data-st="cleared" data-id="${x.id}">נפרע</button><button class="small" data-st="bounced" data-id="${x.id}">חזר</button><button class="small" data-st="cancelled" data-id="${x.id}">בטל</button><button class="small" data-ed="${x.id}">ערוך</button>`
          : `<button class="small" data-st="pending" data-id="${x.id}">החזר לממתין</button>`}</td></tr>`).join('')}
      <tr><td colspan="4"><b>סה"כ</b></td><td><b>${money(sum)}</b></td><td colspan="3"></td></tr></table></div>` : '<div class="empty">אין צ\'קים כאן.</div>'}</div>`;
  const form = (x = {}) => `<form id="qf" class="form c3">
    <label class="f">${dir === 'out' ? 'לספק' : 'מלקוח / מושך'}<input name="contact_name" value="${e(x.contact_name)}" required></label>
    <label class="f">מספר צ'ק<input name="number" value="${e(x.number)}"></label>
    <label class="f">סכום (₪)<input name="amount" type="number" step="0.01" required value="${x.amount ? x.amount / 100 : ''}"></label>
    <label class="f">תאריך פירעון<input type="date" name="due_date" required value="${e(x.due_date || today())}"></label>
    <label class="f">תאריך כתיבה<input type="date" name="issue_date" value="${e(x.issue_date || today())}"></label>
    <label class="f">מחשבון<select name="bank_account_id"><option value="">—</option>${banks.filter(b => b.kind === 'bank').map(b => `<option value="${b.id}" ${b.id == x.bank_account_id ? 'selected' : ''}>${e(b.name)} ${e(b.number || '')}</option>`).join('')}</select></label>
    <label class="f full">הערה<input name="note" value="${e(x.note)}" placeholder="למשל: חשבונית 1234, פרויקט"></label></form>
    <div class="actions"><button class="primary" id="qsave">שמור</button><button data-close>ביטול</button></div>`;
  const open = (x) => modal(x ? 'עריכת צ\'ק' : `צ'ק ${dir === 'out' ? 'לספק' : 'מלקוח'}`, form(x), { wide: true, onOpen: (m, close) => {
    $('#qsave', m).onclick = async () => {
      const f = $('#qf', m); if (!f.reportValidity()) return; const d = { ...formData(f), direction: dir };
      try { if (x) await put(C(`/cheques/${x.id}`), d); else await post(C('/cheques'), d); close(); toast('נשמר'); render(); } catch (ex) { fail(ex); }
    };
  } });
  $('#addq', box).onclick = () => open();
  $$('[data-ed]', box).forEach(b => b.onclick = () => open(rows.find(x => x.id == b.dataset.ed)));
  $$('[data-st]', box).forEach(b => b.onclick = async () => { try { await post(C(`/cheques/${b.dataset.id}/status`), { status: b.dataset.st }); render(); } catch (ex) { fail(ex); } });
  $('#impq', box).onclick = () => modal('ייבוא צ\'קים מאקסל', `<form id="iq" class="form">
      <label class="f full">קובץ אקסל מהבנק<input type="file" name="file" accept=".xlsx,.xls,.csv" required></label>
      <label class="f">לחשבון<select name="bank_account_id"><option value="">—</option>${banks.filter(b => b.kind === 'bank').map(b => `<option value="${b.id}">${e(b.name)} ${e(b.number || '')}</option>`).join('')}</select></label>
      <div class="full hint">התוכנה מחפשת עמודות "תאריך פירעון" ו"סכום" (וגם מספר צ'ק ושם אם יש). צ'קים שכבר קיימים לא ייכנסו פעמיים.</div></form>
      <div class="actions"><button class="primary" id="iqgo">ייבא</button><button data-close>ביטול</button></div>`, { onOpen: (m, close) => {
    $('#iqgo', m).onclick = async () => {
      const f = $('#iq', m); if (!f.reportValidity()) return;
      const fd = new FormData(f); fd.append('direction', dir);
      try { const r = await api(C('/cheques/import'), { method: 'POST', body: fd }); close(); toast(`נוספו ${r.added} צ'קים${r.dup ? ` · ${r.dup} כבר היו` : ''}`); render(); } catch (ex) { fail(ex); }
    };
  } });
}

async function recurringView(box) {
  const list = await api(C('/recurring'));
  box.innerHTML = `<div class="row between" style="margin:10px 0"><p class="muted small" style="margin:0">תשלומים והכנסות שחוזרים כל חודש ולא מגיעים כחשבונית: שכירות, הלוואה, ליסינג, ביטוח, הוראות קבע.</p><button class="primary" id="addr">+ תשלום קבוע</button></div>
    <div class="card">${list.length ? `<table><tr><th>שם</th><th>יום בחודש</th><th>סכום</th><th>עד תאריך</th><th></th></tr>
      ${list.map(r => `<tr><td>${e(r.name)}</td><td>${r.day_of_month}</td><td>${money(r.amount)}</td><td>${r.end_date ? fmtDate(r.end_date) : 'ללא הגבלה'}</td>
        <td><button class="small" data-ed="${r.id}">ערוך</button><button class="small" data-del="${r.id}">מחק</button></td></tr>`).join('')}</table>` : '<div class="empty">אין עדיין תשלומים קבועים.</div>'}</div>`;
  const open = (r) => modal(r ? 'עריכה' : 'תשלום קבוע', `<form id="rf" class="form c3">
      <label class="f">שם<input name="name" required value="${e(r && r.name)}" placeholder="שכירות משרד"></label>
      <label class="f">כיוון<select name="direction"><option value="out" ${!r || r.amount < 0 ? 'selected' : ''}>יוצא</option><option value="in" ${r && r.amount > 0 ? 'selected' : ''}>נכנס</option></select></label>
      <label class="f">סכום חודשי (₪)<input name="amount" type="number" step="0.01" required value="${r ? Math.abs(r.amount) / 100 : ''}"></label>
      <label class="f">יום בחודש<input name="day_of_month" type="number" min="1" max="28" value="${r ? r.day_of_month : 1}"></label>
      <label class="f">עד תאריך (לא חובה)<input type="date" name="end_date" value="${e(r && r.end_date)}"></label></form>
      <div class="actions"><button class="primary" id="rsave">שמור</button><button data-close>ביטול</button></div>`, { wide: true, onOpen: (m, close) => {
    $('#rsave', m).onclick = async () => {
      const f = $('#rf', m); if (!f.reportValidity()) return;
      try { if (r) await put(C(`/recurring/${r.id}`), formData(f)); else await post(C('/recurring'), formData(f)); close(); render(); } catch (ex) { fail(ex); }
    };
  } });
  $('#addr', box).onclick = () => open();
  $$('[data-ed]', box).forEach(b => b.onclick = () => open(list.find(r => r.id == b.dataset.ed)));
  $$('[data-del]', box).forEach(b => b.onclick = async () => { if (!confirmInline(b)) return; await del(C(`/recurring/${b.dataset.del}`)); render(); });
}

// ---------- בקשות ושינויים ----------
async function pageRequests(el) {
  const r = await api('/api/requests');
  const PR = { urgent: '🔴 דחוף', normal: 'רגיל', idea: '💡 רעיון' };
  const ST = { sent: 'נשלח', done: '✔ בוצע', rejected: 'לא יבוצע' };
  el.innerHTML = `<h1>בקשות ושינויים</h1>
    <div class="card"><h2>מה היית רוצה שהתוכנה תעשה?</h2>
      <p class="muted small">כותבים במילים פשוטות מה חסר, מה לא נוח או מה לא עובד. ${r.hub ? 'הבקשה מגיעה ישר אלינו, והתשובה ("בוצע") חוזרת לכאן.' : 'הבקשה נשלחת לצוות התוכנה, והתיקון מגיע אליך בעדכון הבא.'}</p>
      <form id="rqf" class="form c3">
        <label class="f full">מה צריך (משפט אחד)<input name="title" required placeholder="למשל: להוסיף כפתור שמדפיס את כל החשבוניות של החודש"></label>
        <label class="f full">פירוט (לא חובה)<textarea name="details" rows="4" placeholder="איך זה צריך לעבוד, דוגמה, ממתי זה דחוף…"></textarea></label>
        <label class="f">דחיפות<select name="priority"><option value="normal">רגיל</option><option value="urgent">דחוף — מפריע לעבודה</option><option value="idea">רעיון לעתיד</option></select></label>
        <label class="f">באיזה מסך<select name="screen"><option value="">—</option>${Object.values(ROUTES).map(([t]) => `<option>${e(t)}</option>`).join('')}</select></label>
      </form><div class="actions"><button class="primary" id="rqsend">שלח בקשה</button></div>
      ${r.canSend || r.hub ? '' : '<div class="muted small">טיפ: אחרי חיבור תיבת מייל בדף "חיבורים", הבקשות יישלחו לבד. עד אז — נפתח מייל מוכן ולוחצים "שלח".</div>'}</div>
    <div class="card"><h2>בקשות קודמות</h2>${r.list.length ? `<table><tr><th>#</th><th>תאריך</th><th>מה</th><th>דחיפות</th><th>מצב</th><th></th></tr>
      ${r.list.map(x => `<tr><td>${x.id}</td><td>${fmtDate(x.created_at.slice(0, 10))}</td><td>${e(x.title)}${x.details ? `<div class="muted small">${e(x.details)}</div>` : ''}${x.answer ? `<div class="small ok">${e(x.answer)}</div>` : ''}</td>
        <td>${PR[x.priority] || ''}</td><td>${ST[x.status] || x.status}${x.status === 'sent' && !x.sent_ok ? ' <span class="muted small">(דרך המייל שלך)</span>' : ''}</td>
        <td>${x.status === 'sent' ? `<button class="small" data-done="${x.id}">סמן שבוצע</button>` : ''}</td></tr>`).join('')}</table>` : '<div class="empty">עוד לא נשלחו בקשות.</div>'}</div>
    ${state.user?.role !== 'admin' ? '' : `<details class="card"><summary>הגדרות</summary><form id="rqs" class="row" style="margin-top:8px"><label class="small">לאן לשלוח בקשות <input name="to" value="${e(r.to)}" dir="ltr"></label><button class="small">שמור</button></form></details>`}`;
  $('#rqsend', el).onclick = async () => {
    const f = $('#rqf', el); if (!f.reportValidity()) return;
    const b = $('#rqsend', el); b.disabled = true; b.textContent = 'שולח…';
    try {
      const x = await post('/api/requests', formData(f));
      if (x.sent) toast('הבקשה נשלחה ✔');
      else { toast('נפתח מייל מוכן — לחץ בו "שלח"'); location.href = x.mailto; }
      setTimeout(render, 600);
    } catch (ex) { fail(ex); b.disabled = false; b.textContent = 'שלח בקשה'; }
  };
  $$('[data-done]', el).forEach(b => b.onclick = async () => { await put(`/api/requests/${b.dataset.done}`, { status: 'done' }); render(); });
  $('#rqs', el).onsubmit = async (ev) => { ev.preventDefault(); await put('/api/requests/settings', { to: ev.target.to.value }); toast('נשמר'); };
}

// ---------- ארכיון טבלאות ----------
async function pageSheets(el) {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const search = q.get('q') || '', kind = q.get('k') || '';
  const { kinds, list } = await api(`/api/sheets?q=${encodeURIComponent(search)}&kind=${kind}`);
  el.innerHTML = `<h1>טבלאות אקסל</h1>
    <div class="card" id="sdrop" style="border:2px dashed #94a3b8;text-align:center;padding:22px;cursor:pointer">
      <b>גרור לכאן קובצי אקסל — כמה שרוצים, גם עשרות בבת אחת</b><br>
      <span class="muted small">התאמות, צ'קים, רשימות ספקים, דפי בנק, טבלאות שכר… כל גיליון נשמר, התוכנה מזהה מה הוא, ומה שאפשר — מייבאים לנתונים בלחיצה.</span>
      <input type="file" id="supf" multiple accept=".xlsx,.xlsm,.xls,.csv" style="display:none"></div>
    <div class="row" style="margin:10px 0;gap:8px"><input id="sq" placeholder="חיפוש בכל הטבלאות (שם, סכום, מספר צ'ק…)" value="${e(search)}" style="flex:1">
      <select id="sk"><option value="">כל הסוגים</option>${Object.entries(kinds).map(([k, l]) => `<option value="${k}" ${k === kind ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="card">${list.length ? `<div class="table-wrap"><table><tr><th>קובץ</th><th>גיליון</th><th>סוג</th><th>חברה</th><th>שורות</th><th>תיאור</th><th>מצב</th><th></th></tr>
      ${list.map(s => `<tr><td>${e(s.file_name)}</td><td>${e(s.sheet_name)}</td><td>${e(kinds[s.kind] || s.kind)}</td><td>${e(s.company_name || '—')}</td><td>${s.row_count}</td>
        <td class="small">${e(s.summary || '')}</td><td>${s.status === 'imported' ? `<span class="pill ok">יובא: ${e(s.imported)}</span>` : '<span class="pill">בארכיון</span>'}</td>
        <td><button class="small primary" data-open="${s.id}">פתח</button></td></tr>`).join('')}</table></div>` : '<div class="empty">אין עדיין טבלאות.</div>'}</div>`;
  const send = async (files) => {
    if (!files.length) return;
    const fd = new FormData(); [...files].forEach(f => fd.append('files', f));
    $('#sdrop', el).innerHTML = `<b>מעלה ${files.length} קבצים…</b>`;
    try { const r = await api('/api/sheets/upload', { method: 'POST', body: fd }); toast(`נקלטו ${r.files} קבצים (${r.sheets} גיליונות)${r.dup ? ` · ${r.dup} כבר היו` : ''}${r.failed.length ? ` · ${r.failed.length} נכשלו` : ''}`, !!r.failed.length); }
    catch (ex) { fail(ex); }
    render();
  };
  const drop = $('#sdrop', el), upf = $('#supf', el);
  drop.onclick = () => upf.click(); upf.onchange = () => send(upf.files);
  drop.ondragover = (ev) => { ev.preventDefault(); drop.style.background = '#eff6ff'; };
  drop.ondragleave = () => { drop.style.background = ''; };
  drop.ondrop = (ev) => { ev.preventDefault(); send(ev.dataTransfer.files); };
  const go = () => { location.hash = `#/sheets?q=${encodeURIComponent($('#sq', el).value)}&k=${$('#sk', el).value}`; };
  $('#sq', el).onchange = go; $('#sk', el).onchange = go;
  $$('[data-open]', el).forEach(b => b.onclick = () => sheetModal(Number(b.dataset.open), kinds));
}

async function sheetModal(id, kinds) {
  const s = await api(`/api/sheets/${id}?limit=200`);
  const banks = {};
  const bankOpts = async (cid) => { if (!cid) return '<option value="">— בחר חברה קודם —</option>'; banks[cid] = banks[cid] || await api(`/api/c/${cid}/bank-accounts`); return banks[cid].map(b => `<option value="${b.id}">${b.kind === 'bank' ? 'בנק' : 'כרטיס'} ${e(b.name)} ${e(b.number || '')}</option>`).join('') || '<option value="">אין חשבונות בחברה</option>'; };
  const preview = `<div class="table-wrap" style="max-height:45vh;overflow:auto"><table class="small"><tr>${s.headers.map(h => `<th>${e(h)}</th>`).join('')}</tr>
    ${s.rows.slice(0, 200).map(r => `<tr>${s.headers.map((_, i) => `<td>${e(r[i] ?? '')}</td>`).join('')}</tr>`).join('')}</table></div>
    ${s.row_count > 200 ? `<div class="muted small">מוצגות 200 מתוך ${s.row_count} שורות</div>` : ''}`;
  modal(`${e(s.file_name)} · ${e(s.sheet_name)}`, `${s.summary ? `<div class="alert info small">${e(s.summary)}</div>` : ''}${preview}
    <form id="shf" class="form c3" style="margin-top:12px">
      <label class="f">חברה<select name="company_id"><option value="">—</option>${state.companies.map(c => `<option value="${c.id}" ${c.id == s.company_id ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
      <label class="f">סוג הטבלה<select name="kind">${Object.entries(kinds).map(([k, l]) => `<option value="${k}" ${k === s.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="f">לייבא בתור<select name="as"><option value="">— רק לשמור בארכיון —</option><option value="bank" ${s.kind === 'bank' ? 'selected' : ''}>תנועות בנק / אשראי</option>
        <option value="cheques" ${s.kind === 'cheques' ? 'selected' : ''}>צ'קים</option><option value="contacts" ${s.kind === 'contacts' ? 'selected' : ''}>ספקים / לקוחות</option></select></label>
      <label class="f imp-bank">לחשבון<select name="bank_account_id">${await bankOpts(s.company_id)}</select></label>
      <label class="f imp-chq">כיוון<select name="direction"><option value="out">צ'קים שנתנו לספקים</option><option value="in">צ'קים מלקוחות / במשמרת</option></select></label>
    </form>
    <div class="actions"><button class="primary" id="shgo">שמור</button>${state.features && state.features.ai ? '<button id="shai">✨ תאר את הטבלה</button>' : ''}<button id="shdel" class="danger">מחק</button><button data-close>סגור</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const f = $('#shf', m);
      const sync = () => { $('.imp-bank', m).style.display = ['bank', 'cheques'].includes(f.as.value) ? '' : 'none'; $('.imp-chq', m).style.display = f.as.value === 'cheques' ? '' : 'none'; $('#shgo', m).textContent = f.as.value ? 'ייבא לנתונים' : 'שמור'; };
      f.as.onchange = sync; sync();
      f.company_id.onchange = async () => { f.bank_account_id.innerHTML = await bankOpts(f.company_id.value); };
      $('#shgo', m).onclick = async () => {
        const d = formData(f);
        try {
          await put(`/api/sheets/${id}`, { company_id: d.company_id ? Number(d.company_id) : null, kind: d.kind });
          if (d.as) { const r = await post(`/api/sheets/${id}/import`, d); toast(`יובאו ${r.text}`); } else toast('נשמר');
          close(); render();
        } catch (ex) { fail(ex); }
      };
      if ($('#shai', m)) $('#shai', m).onclick = async () => { try { await post(`/api/sheets/${id}/describe`); close(); sheetModal(id, kinds); } catch (ex) { fail(ex); } };
      $('#shdel', m).onclick = async () => { if (!confirmInline($('#shdel', m))) return; await del(`/api/sheets/${id}`); close(); render(); };
    }
  });
}

// ---------- מרכז דיווחים ----------
async function pageReportsCenter(el) {
  const r = await api('/api/reports-center');
  const ST = { open: '<span class="pill warn">ממתין</span>', filed: '<span class="pill info">הוגש</span>', paid: '<span class="pill ok">שולם</span>' };
  const copyBtn = (v) => `<button class="small" data-copy="${e(v)}" title="העתק">העתק</button>`;
  const num = (ag) => (Math.round(ag) / 100).toFixed(0);
  el.innerHTML = `<h1>דיווחים לרשויות</h1>
    <p class="muted">כל דיווח מוכן כאן: המספרים לפי השדות בטופס המקוון, קבצים להעלאה וקישור ישיר. מגישים באתר, וחוזרים לסמן "הוגש".</p>
    ${r.items.length ? r.items.map(it => `<div class="card">
      <div class="row between"><h2 style="margin:0">${e(it.kind_label)} ${e(it.period_label)} · ${e(it.company)}</h2>
        <div class="row">${ST[it.status] || ''} <span class="${it.overdue ? 'neg' : 'muted'}">${it.due_date ? 'עד ' + fmtDate(it.due_date) : 'ללא מועד'}${it.overdue ? ' — באיחור!' : it.days_left != null ? ` (עוד ${it.days_left} ימים)` : ''}</span></div></div>
      ${it.warnings.map(w => `<div class="alert warn small">${e(w)}</div>`).join('')}
      ${it.fields.length ? `<table style="max-width:620px;margin-top:8px">${it.fields.map(([l, ag, txt]) => `<tr><td>${e(l)}</td><td class="num"><b>${txt != null ? e(txt) : money(ag, { plain: true }) + ' ₪'}</b></td><td>${txt == null ? copyBtn(num(ag)) : ''}</td></tr>`).join('')}</table>` : ''}
      <div class="row" style="margin-top:10px;flex-wrap:wrap">
        <a class="btn primary" href="${e(it.link)}" target="_blank" rel="noopener">לאתר הדיווח ↗</a>
        ${it.files.map(f => `<a class="btn" href="${e(f.url)}" data-pcn="${e(f.url)}">⬇ ${e(f.label)}</a>`).join('')}
        ${['vat', 'advance'].includes(it.kind) ? `<a class="btn" onclick="state.cid=${it.company_id};localStorage.setItem('cid',${it.company_id});location.hash='#/vat?p=${it.period}'">סמן הוגש / שולם</a>`
          : `<button data-st="${it.company_id}|${it.kind}|${it.period}">סמן הוגש</button>`}
      </div></div>`).join('') : '<div class="card empty">אין דיווחים פתוחים 🎉</div>'}
    <div class="card"><h2>דיווחים שנתיים</h2><table><tr><th>חברה</th><th>מה</th><th>עד</th><th>איך</th><th></th></tr>
      ${r.annual.map(a => `<tr><td>${e(a.company)}</td><td>${e(a.title)}</td><td>${a.due ? fmtDate(a.due) : '—'}</td><td class="small">${e(a.how)}${(a.files || []).length ? '<br>' + a.files.map(f => `<a href="${e(f.url)}" target="_blank">📄 ${e(f.label)}</a>`).join(' · ') : ''}</td><td>${a.link ? `<a href="${e(a.link)}" target="_blank" rel="noopener">לאתר ↗</a>` : ''}</td></tr>`).join('')}</table></div>`;
  $$('[data-copy]', el).forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = '✔ הועתק'; setTimeout(() => b.textContent = 'העתק', 1500); } catch { toast(b.dataset.copy); } });
  $$('[data-pcn]', el).forEach(a => a.onclick = async (ev) => {
    const c = await api(a.dataset.pcn + '?check=1').catch(() => null);
    if (c && c.warnings.length) toast('לתשומת לב: ' + c.warnings[0], true);
  });
  $$('[data-st]', el).forEach(b => b.onclick = async () => {
    const [cid, kind, period] = b.dataset.st.split('|');
    try { await post(`/api/c/${cid}/filings/status`, { kind, period, status: 'filed' }); toast('סומן כהוגש'); render(); } catch (ex) { fail(ex); }
  });
}


// ---------- ייבוא שיחת ווטסאפ (ZIP) ----------
function waExportModal() {
  const ai = state.features && state.features.ai;
  modal('ייבוא שיחת ווטסאפ', `<div class="small" style="line-height:1.8">
      <b>בטלפון:</b> פותחים את הצ'אט ← ⋮ (או שם הצ'אט באייפון) ← "עוד" ← <b>"ייצוא צ'אט"</b> ← <b>"כולל מדיה"</b> ← שולחים את הקובץ לעצמך (מייל / גוגל דרייב) ושומרים אותו במחשב.<br>
      <b>כאן:</b> בוחרים את קובץ ה-ZIP. התוכנה לוקחת ממנו PDF ותמונות (בלי מדבקות, הקלטות וסרטונים), עם התאריך שבו כל קובץ נשלח.</div>
    <form id="wef" class="form" style="margin-top:8px">
      <label class="f full">קובץ ZIP<input type="file" name="file" accept=".zip,application/zip" required></label>
      <label class="f">רק קבצים מתאריך (לא חובה)<input type="date" name="since"></label>
      <label class="f">שייך לישות (לא חובה)<select name="company_id"><option value="">לפי המסמך</option>${state.companies.map(c => `<option value="${c.id}">${e(c.name)}</option>`).join('')}</select></label>
      ${ai ? `<label class="chk full"><input type="checkbox" name="auto_read"> לקרוא אוטומטית כל קובץ (בערך 3 סנט לקובץ). בלי הסימון — הקבצים נכנסים לתיבה, וקוראים רק את מה שצריך.</label>` : ''}
    </form><div id="weres"></div>
    <div class="actions"><button class="primary" id="wego">ייבא</button><button data-close>סגור</button></div>`, { onOpen: (m) => {
      $('#wego', m).onclick = async () => {
        const f = $('#wef', m); if (!f.reportValidity()) return;
        const fd = new FormData(); fd.append('file', f.file.files[0]); fd.append('since', f.since.value); fd.append('company_id', f.company_id.value); fd.append('auto_read', f.auto_read && f.auto_read.checked ? '1' : '0');
        $('#wego', m).disabled = true; $('#weres', m).innerHTML = '<div class="muted">מעלה וקורא את הקובץ…</div>';
        try { const r = await api('/api/inbox/whatsapp-export', { method: 'POST', body: fd });
          $('#weres', m).innerHTML = `<div class="alert ok">צ'אט "${e(r.chat)}": נמצאו ${r.found} קבצים · נוספו ${r.added}${r.dup ? ` · ${r.dup} כבר היו` : ''}${r.old ? ` · ${r.old} לפני התאריך` : ''}.</div>`;
          if (location.hash.startsWith('#/inbox')) render();
        } catch (ex) { $('#weres', m).innerHTML = ''; fail(ex); } finally { $('#wego', m).disabled = false; }
      };
    } });
}

// ---------- כרטיס ווטסאפ ----------
async function waCard(box) {
  if (!box || !document.body.contains(box)) return;
  const all = await api('/api/whatsapp');
  const nums = all.numbers || [all];
  const ai = state.features && state.features.ai;
  const S = { off: 'לא מחובר', connecting: 'מתחבר…', qr: 'ממתין לסריקה', connected: '● מחובר', reconnecting: 'מתחבר מחדש…', error: 'שגיאה' };
  const one = (w) => { const sel = new Set(w.settings.chats); const id = w.id || 'main';
    return `<div class="wanum" data-wid="${e(id)}" style="${nums.length > 1 ? 'border-top:1px solid #e5e7eb;padding-top:10px;margin-top:10px' : ''}">
    ${nums.length > 1 || id !== 'main' ? `<div class="row between"><b>📱 ${e(w.settings.label)}</b>${id !== 'main' ? '<button class="small danger" data-act="del">הסר מספר</button>' : ''}</div>` : ''}
    <div class="${w.state === 'connected' ? 'ok' : 'muted'}">${S[w.state] || w.state}${w.me ? ' · ' + e(w.me) : ''}${w.error ? ' · ' + e(w.error) : ''}</div>
    ${w.state === 'qr' && w.qr ? `<div style="text-align:center;margin:10px 0"><img src="${w.qr}" style="width:240px;height:240px;border:8px solid #fff;box-shadow:0 0 0 1px #ddd"><div class="small">בטלפון של ${e(w.settings.label)}: ווטסאפ ← ⋮ / הגדרות ← <b>מכשירים מקושרים</b> ← <b>קישור מכשיר</b> ← סורקים את הקוד</div></div>` : ''}
    ${['off', 'error'].includes(w.state) ? `<label class="f" style="max-width:260px;margin-top:8px">לסרוק אחורה חשבוניות מתאריך<input type="date" data-f="since" value="${e(w.settings.histSince)}"></label>
      <div class="small muted">בסריקת ה-QR ווטסאפ שולח לתוכנה את ההיסטוריה, והתוכנה מוציאה ממנה חשבוניות מהתאריך הזה.</div>
      ${ai ? `<label class="chk"><input type="checkbox" data-f="read" ${w.settings.histRead ? 'checked' : ''}> לקרוא אוטומטית גם את הקבצים מההיסטוריה (בערך 3 סנט לקובץ). בלי הסימון — נכנסים לתיבה, וקוראים רק את מה שצריך.</label>` : ''}` : ''}
    ${w.history && w.history.total ? `<div class="small" style="margin-top:6px">📜 סריקה אחורה: נמצאו ${w.history.total} קבצים · נקלטו ${w.history.done}${w.history.pending ? ` · ${w.history.pending} ממתינים (תמונות מצ'אטים שלא נבחרו)` : ''}${w.history.failed ? ` · ${w.history.failed} כבר לא זמינים בווטסאפ` : ''}${w.history.running ? ' · <b>קולט עכשיו…</b>' : ''}</div>` : ''}
    ${w.state === 'connected' && w.history && !w.history.total ? `<div class="small muted" style="margin-top:6px">כדי לסרוק אחורה חיבור שכבר קיים: "נתק לגמרי" וסורקים את ה-QR מחדש — ווטסאפ שולח את ההיסטוריה רק בחיבור חדש.</div>` : ''}
    <div class="row" style="margin-top:8px">${['off', 'error'].includes(w.state) ? '<button class="primary small" data-act="con">חבר ווטסאפ</button>' : '<button class="small" data-act="off">הפסק</button><button class="small danger" data-act="logout">נתק לגמרי</button>'}</div>
    ${w.state === 'connected' || w.chats.length ? `<details style="margin-top:10px" ${w.chats.length ? 'open' : ''}><summary>מאיפה לאסוף</summary>
      <label class="chk"><input type="checkbox" data-f="pdf" ${w.settings.pdfFromAll ? 'checked' : ''}> קובצי PDF מכל הצ'אטים</label>
      <label class="chk"><input type="checkbox" data-f="all" ${w.settings.mode === 'all' ? 'checked' : ''}> גם כל התמונות מכל הצ'אטים (לא מומלץ — ייכנסו גם תמונות פרטיות)</label>
      <div class="small muted" style="margin:6px 0">תמונות רק מהצ'אטים המסומנים. צ'אט מופיע כאן אחרי שנשלח ממנו קובץ (גם בהיסטוריה). מסמנים ושומרים — והתמונות מהעבר של הצ'אט נקלטות לבד:</div>
      ${w.chats.map(c => { const j = c.jid.includes('|') ? c.jid.split('|').slice(1).join('|') : c.jid; return `<label class="chk"><input type="checkbox" data-jid="${e(c.jid)}" ${sel.has(c.jid) ? 'checked' : ''}> ${e(c.name || j.split('@')[0])}${j.endsWith('@g.us') ? ' (קבוצה)' : ''} <span class="muted small">· ${c.media_count} קבצים</span></label>`; }).join('') || '<div class="muted small">עוד לא התקבלו קבצים.</div>'}
      <button class="small primary" data-act="save" style="margin-top:6px">שמור</button></details>` : ''}</div>`; };
  box.innerHTML = `<h2>💬 ווטסאפ — קליטת חשבוניות</h2>
    <p class="muted small">מחברים את הווטסאפ פעם אחת (כמו ווטסאפ ווב). חשבוניות שמגיעות מהצ'אטים שתבחר — תמונות ו-PDF — נכנסות לבד ל"תיבת קליטה" ומסווגות. התוכנה רק קוראת: לא שולחת, לא מסמנת "נקרא". אפשר לחבר כמה מספרים.</p>
    ${nums.map(one).join('')}
    <div class="row" style="margin-top:12px"><button class="small" id="waadd">+ חבר מספר ווטסאפ נוסף</button><button class="small" id="waexp2">📲 ייבוא שיחה מיוצאת (ZIP)</button></div>`;
  const re = () => waCard(box);
  $('#waadd', box).onclick = async () => { const label = prompt('שם למספר (למשל: הטלפון של טלי):'); if (label === null) return; try { await post('/api/whatsapp/numbers', { label }); re(); } catch (ex) { fail(ex); } };
  $('#waexp2', box).onclick = () => waExportModal();
  $$('.wanum', box).forEach(el => {
    const id = el.dataset.wid; const q = (f) => $(`[data-f="${f}"]`, el); const act = (a) => $(`[data-act="${a}"]`, el);
    if (act('con')) act('con').onclick = async () => { try { if (q('since')) await put('/api/whatsapp/settings', { id, histSince: q('since').value, histRead: !!(q('read') && q('read').checked) }); await post('/api/whatsapp/connect', { id }); setTimeout(re, 1500); } catch (ex) { fail(ex); } };
    if (act('off')) act('off').onclick = async () => { await post('/api/whatsapp/disconnect', { id }); re(); };
    if (act('logout')) act('logout').onclick = async () => { if (!confirmInline(act('logout'))) return; await post('/api/whatsapp/disconnect', { id, logout: true }); re(); };
    if (act('del')) act('del').onclick = async () => { if (!confirmInline(act('del'))) return; try { await api('/api/whatsapp/numbers/' + id, { method: 'DELETE' }); re(); } catch (ex) { fail(ex); } };
    if (act('save')) act('save').onclick = async () => {
      const chats = $$('[data-jid]', el).filter(x => x.checked).map(x => x.dataset.jid);
      await put('/api/whatsapp/settings', { id, chats, pdfFromAll: q('pdf').checked, mode: q('all').checked ? 'all' : 'selected' }); toast('נשמר');
    };
  });
  if (nums.some(w => ['qr', 'connecting', 'reconnecting'].includes(w.state) || (w.history && w.history.running))) setTimeout(re, 2500);
}


// ---------- משיכה ישירה מהבנק ----------
async function bankSyncModal(bankId) {
  const [providers, accts] = await Promise.all([api('/api/bank-providers'), api(C('/bank-accounts'))]);
  const ba = accts.find(a => a.id === bankId) || {};
  const guess = ba.provider || (/פועלים/.test(ba.name) ? 'hapoalim' : /לאומי/.test(ba.name) ? 'leumi' : /דיסקונט/.test(ba.name) ? 'discount' : /מזרחי/.test(ba.name) ? 'mizrahi' : /ישראכרט/.test(ba.name) ? 'isracard' : /מקס/.test(ba.name) ? 'max' : /כאל/.test(ba.name) ? 'visaCal' : 'hapoalim');
  const fieldsHtml = (p) => providers[p].fields.map(([k, l]) => `<label class="f">${e(l)}<input name="${k}" type="${k === 'password' ? 'password' : 'text'}" autocomplete="${k === 'password' ? 'current-password' : 'username'}" dir="ltr" required></label>`).join('');
  modal(`משיכת תנועות · ${e(ba.name || '')} ${e(ba.number || '')}`, `<form id="bsf" class="form">
      <label class="f full">בנק / חברת אשראי<select name="provider">${Object.entries(providers).map(([k, p]) => `<option value="${k}" ${k === guess ? 'selected' : ''}>${e(p.name)}</option>`).join('')}</select></label>
      <div id="bsfields" class="form full" style="grid-column:1/-1">${fieldsHtml(guess)}</div>
      <div class="full alert info small">🔒 פרטי הכניסה <b>לא נשמרים</b> — הם משמשים רק לכניסה הזו ונמחקים מיד. המשיכה לוקחת חצי דקה עד שתיים.<br>חשבון עסקי שדורש קוד SMS — עדיין לא נתמך; במקרה כזה משתמשים בייבוא קובץ.</div>
      <div id="bsst" class="full"></div></form>
    <div class="actions"><button class="primary" id="bsgo">משוך תנועות</button><button data-close>סגור</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const f = $('#bsf', m);
      f.provider.onchange = () => { $('#bsfields', m).innerHTML = fieldsHtml(f.provider.value); };
      $('#bsgo', m).onclick = async () => {
        if (!f.reportValidity()) return;
        const d = formData(f); const credentials = {}; providers[d.provider].fields.forEach(([k]) => credentials[k] = d[k]);
        $$('#bsfields input', m).forEach(i => i.value = ''); // לא משאירים את הסיסמה במסך
        const st = $('#bsst', m); const btn = $('#bsgo', m); btn.disabled = true;
        try {
          const { id } = await post(C(`/bank-accounts/${bankId}/sync`), { provider: d.provider, credentials });
          for (let i = 0; i < 120; i++) {
            const j = await api(`/api/bank-sync/${id}`);
            st.innerHTML = `<div class="alert ${j.state === 'error' ? 'bad' : j.state === 'done' ? 'ok' : 'info'}">${e(j.state === 'error' ? 'נכשל: ' + j.error : j.step)}</div>`;
            if (j.state !== 'running') { btn.disabled = false; if (j.state === 'done') { toast(j.step); setTimeout(() => { close(); render(); }, 1500); } return; }
            await new Promise(r => setTimeout(r, 2000));
          }
        } catch (ex) { fail(ex); btn.disabled = false; }
      };
    }
  });
}


function renderChangePw(app) {
  app.innerHTML = `<div class="login"><div class="card"><h1>שלום ${e(state.user.name)}</h1><p class="muted">זו כניסה ראשונה — בחר סיסמה אישית חדשה.</p>
    <form id="cpf" class="grid"><input type="password" name="password" placeholder="סיסמה חדשה" required minlength="${state.cloud ? 10 : 6}" autocomplete="new-password">
    <input type="password" name="password2" placeholder="שוב את הסיסמה" required><button class="primary big">שמור והמשך</button></form></div></div>`;
  $('#cpf').onsubmit = async (ev) => {
    ev.preventDefault(); const d = formData(ev.target);
    if (d.password !== d.password2) return toast('הסיסמאות לא זהות', true);
    try { await post('/api/password', { password: d.password }); await boot(); } catch (ex) { fail(ex); }
  };
}


// ---------- חוברת ההדרכה + "מה רוצים לעשות?" ----------
function helpBody(sec) {
  let html = '', ol = false;
  for (const line of sec.body) {
    const m = /^(\d+)\.\s*(.*)$/.exec(line);
    if (m) { if (!ol) { html += '<ol>'; ol = true; } html += `<li>${e(m[2])}</li>`; }
    else { if (ol) { html += '</ol>'; ol = false; } html += `<p>${e(line)}</p>`; }
  }
  return html + (ol ? '</ol>' : '');
}
function openHelp(sec) {
  const screen = sec.route !== undefined && ROUTES[sec.route.split('?')[0]] ? ROUTES[sec.route.split('?')[0]][0] : '';
  modal(`📘 ${e(sec.title)}`, `<div class="helptext">${helpBody(sec)}</div>
    <div class="actions">${screen ? `<button class="primary" id="hgo">עבור למסך "${e(screen)}" ←</button>` : ''}<a href="#/help" data-close>כל החוברת</a></div>`,
  { onOpen: (m, close) => { const b = $('#hgo', m); if (b) b.onclick = () => { close(); location.hash = '#/' + sec.route; }; $$('a[data-close]', m).forEach(a => a.addEventListener('click', close)); } });
}
function bindHelpSearch() {
  const inp = $('#helpq'), box = $('#helpres'); if (!inp) return;
  let t, last = [];
  const hide = () => { box.hidden = true; };
  const run = async () => {
    const q = inp.value.trim(); if (!q) return hide();
    try { last = await api('/api/help?q=' + encodeURIComponent(q)); } catch { return; }
    box.innerHTML = last.length ? last.map((r, i) => `<a data-i="${i}">${e(r.title)}</a>`).join('') + '<a class="muted small" href="#/help">כל החוברת ←</a>'
      : '<div class="muted small" style="padding:8px 12px">לא מצאתי. נסה מילים אחרות, או <a href="#/help">כל החוברת</a>.</div>';
    box.hidden = false;
    $$('a[data-i]', box).forEach(a => a.onclick = () => { hide(); openHelp(last[Number(a.dataset.i)]); });
  };
  inp.oninput = () => { clearTimeout(t); t = setTimeout(run, 200); };
  inp.onkeydown = (ev) => { if (ev.key === 'Enter' && last[0]) { ev.preventDefault(); hide(); openHelp(last[0]); } if (ev.key === 'Escape') { inp.value = ''; hide(); } };
  document.addEventListener('mousedown', (ev) => { if (!ev.target.closest('.helpbar')) hide(); });
}
async function pageHelp(el) {
  const secs = await api('/api/help');
  el.innerHTML = `<h1>📘 חוברת הדרכה</h1><p class="muted">כל מה שאפשר לעשות בתוכנה. אפשר גם לחפש בשורה למעלה: "מה רוצים לעשות?"</p>
    <div class="card"><div class="helptoc">${secs.map((s, i) => `<a href="#help-${e(s.key)}">${i + 1}. ${e(s.title)}</a>`).join('')}</div></div>
    ${secs.map((s, i) => `<div class="card helpsec" id="help-${e(s.key)}"><h2>${i + 1}. ${e(s.title)}</h2><div class="helptext">${helpBody(s)}</div>
      ${ROUTES[s.route.split('?')[0]] ? `<a class="btn small" href="#/${e(s.route)}">עבור למסך "${e(ROUTES[s.route.split('?')[0]][0])}" ←</a>` : ''}</div>`).join('')}`;
  $$('.helptoc a', el).forEach(a => a.onclick = (ev) => { ev.preventDefault(); $(a.getAttribute('href'), el).scrollIntoView({ behavior: 'smooth' }); });
}


// ---------- בקשת מספר הקצאה (חשבוניות ישראל) ----------
const ITA_ALLOC_URL = 'https://www.gov.il/he/service/request-assignment-number-for-tax-invoice';
function allocationModal(d) {
  const co = d.company || company();
  const f = [['ח.פ / ע.מ של המוכר (אנחנו)', co.vat_id || ''], ['ח.פ / ע.מ של הלקוח', d.contact_tax_id || ''], ['מספר חשבונית', d.number || ''],
    ['תאריך החשבונית', fmtDate(d.date)], ['סכום לפני מע"מ', (d.net / 100).toFixed(2)], ['מע"מ', (d.vat / 100).toFixed(2)], ['סה"כ כולל מע"מ', (d.total / 100).toFixed(2)]];
  const missing = !co.vat_id ? 'חסר ח.פ של החברה (הגדרות ← פרטי החברה).' : !d.contact_tax_id ? 'חסר ח.פ של הלקוח. בלי ח.פ של הלקוח רשות המסים לא תנפיק מספר הקצאה.' : '';
  modal(`🧾 מספר הקצאה · ${e(d.kind_label)} ${e(d.number)}`, `
    ${d.net <= 500000 ? '<div class="alert info small">החשבונית עד 5,000 ₪ לפני מע"מ — לא חייבת מספר הקצאה. אפשר לבקש בכל זאת.</div>' : ''}
    ${missing ? `<div class="alert bad small">${missing}</div>` : ''}
    <ol class="small">
      <li>לחץ "פתח את שירות רשות המסים", והיכנס לאזור האישי של החברה (או של מי שקיבל ממנה הרשאה).</li>
      <li>העתק לשם את הפרטים למטה — כל שדה עם כפתור "העתק".</li>
      <li>את המספר שהתקבל (9 ספרות) הדבק כאן ולחץ "שמור". המספר יודפס על החשבונית וייכנס לדוח PCN874.</li>
    </ol>
    <table class="tbl">${f.map(([k, v], i) => `<tr><td>${k}</td><td><b dir="ltr">${e(v) || '—'}</b></td><td>${v ? `<button class="small" data-cp="${i}">העתק</button>` : ''}</td></tr>`).join('')}</table>
    ${d.alloc_error && !d.allocation_number ? `<div class="alert warn small">ניסיון אוטומטי אחרון: ${e(d.alloc_error)}</div>` : ''}
    <div id="itaauto"></div>
    <div class="row" style="margin-top:12px"><a class="btn ${d.allocation_number ? '' : 'primary'}" href="${ITA_ALLOC_URL}" target="_blank" rel="noopener">פתח את שירות רשות המסים ↗</a></div>
    <div class="form" style="margin-top:14px"><label class="f">מספר ההקצאה שהתקבל<input id="alnum" inputmode="numeric" dir="ltr" value="${e(d.allocation_number || '')}" placeholder="9 ספרות"></label></div>
    <div class="actions"><button class="primary" id="alsave">שמור</button><button data-close>סגור</button></div>`, {
    onOpen: (m, close) => {
      api(C('/ita')).then(st => {
        if (!st.connected || d.allocation_number || !d.kind.startsWith('sale_invoice')) return;
        $('#itaauto', m).innerHTML = '<div class="alert info small row between">החברה מחוברת לרשות המסים — אפשר לבקש את המספר בלחיצה. <button class="primary small" id="itareq">בקש עכשיו</button></div>';
        $('#itareq', m).onclick = async (ev) => { ev.target.disabled = true; ev.target.textContent = 'מבקש…'; try { const r = await post(C(`/documents/${d.id}/allocation/request`), {}); toast(`התקבל מספר הקצאה ${r.allocation}`); close(); viewDoc(d.id); } catch (ex) { fail(ex); ev.target.disabled = false; ev.target.textContent = 'בקש עכשיו'; } };
      }).catch(() => { });
      $$('[data-cp]', m).forEach(b => b.onclick = async () => { try { await navigator.clipboard.writeText(f[Number(b.dataset.cp)][1]); b.textContent = '✓ הועתק'; } catch { prompt('העתק:', f[Number(b.dataset.cp)][1]); } });
      $('#alsave', m).onclick = async () => {
        const n = $('#alnum', m).value.replace(/\D/g, '');
        if (n && n.length !== 9) return toast('מספר הקצאה הוא 9 ספרות');
        await put(C(`/documents/${d.id}/allocation`), { allocation_number: n || null }); toast('נשמר'); close(); viewDoc(d.id);
      };
    }
  });
}

// ---------- לקוחות וספקים ----------
const TERMS = ['מיידי', 'שוטף', 'שוטף+30', 'שוטף+45', 'שוטף+60', 'שוטף+90', '30 יום', '60 יום', 'מזומן / העברה מראש'];
async function pageContacts(el) {
  const kind = qp('k') || 'customer', q = (qp('q') || '').trim();
  const [all, dc] = await Promise.all([api(C('/contacts')), api(C('/contacts/doc-counts'))]);
  const list = all.filter(c => (kind === 'all' || c.kind === kind || c.kind === 'both') && (!q || [c.name, c.tax_id, c.contact_person, c.email, c.phone].join(' ').includes(q)));
  const noTerms = all.filter(c => !c.payment_terms).length;
  el.innerHTML = `<div class="row between"><h1>לקוחות וספקים · ${e(company().name)}</h1><div class="row"><button class="primary" id="addc">+ לקוח / ספק</button></div></div>
    ${noTerms ? `<div class="alert warn small">ל-${noTerms} כרטיסים עוד לא נרשמו תנאי תשלום.</div>` : ''}
    <div class="tabs">${[['customer', 'לקוחות'], ['supplier', 'ספקים'], ['all', 'הכול']].map(([k, l]) => `<a class="${kind === k ? 'active' : ''}" href="#/contacts?k=${k}">${l} (${all.filter(c => k === 'all' || c.kind === k || c.kind === 'both').length})</a>`).join('')}</div>
    <div class="row" style="margin:10px 0"><input id="cq" value="${e(q)}" placeholder="חיפוש: שם, ח.פ, איש קשר"><button class="small" id="cqs">חפש</button></div>
    <div class="card">${list.length ? `<div class="table-wrap"><table class="tbl"><tr><th>שם</th><th>ח.פ</th><th>תנאי תשלום</th><th>איש קשר</th><th>טלפון</th><th>מייל</th><th>כתובת</th><th>📁</th></tr>
      ${list.map(c => `<tr class="click" data-c="${c.id}"><td><b>${e(c.name)}</b>${c.kind === 'both' ? ' <span class="pill">לקוח וספק</span>' : ''}</td><td>${e(c.tax_id || '')}</td>
        <td>${c.payment_terms ? e(c.payment_terms) : '<span class="pill warn">חסר</span>'}</td><td>${e(c.contact_person || '')}</td><td dir="ltr">${e(c.phone || '')}</td><td dir="ltr">${e(c.email || '')}</td><td class="small">${e(c.address || '')}</td><td>${dc[c.id] ? `📁 ${dc[c.id]}` : ''}</td></tr>`).join('')}</table></div>`
      : '<div class="empty">אין כרטיסים.</div>'}</div>`;
  const go = () => { location.hash = `#/contacts?k=${kind}&q=${encodeURIComponent($('#cq').value)}`; };
  $('#cqs').onclick = go; $('#cq').onkeydown = (ev) => { if (ev.key === 'Enter') go(); };
  $('#addc').onclick = () => contactModal({ kind: kind === 'all' ? 'customer' : kind });
  $$('tr[data-c]', el).forEach(tr => tr.onclick = () => contactModal(all.find(c => c.id === Number(tr.dataset.c))));
}
function contactModal(c) {
  const isNew = !c.id, custom = c.payment_terms && !TERMS.includes(c.payment_terms);
  modal(isNew ? 'לקוח / ספק חדש' : e(c.name), `<form id="cf" class="form c3">
    <label class="f">סוג<select name="kind">${[['customer', 'לקוח'], ['supplier', 'ספק'], ['both', 'לקוח וספק']].map(([k, l]) => `<option value="${k}" ${c.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="f">שם<input name="name" required value="${e(c.name || '')}"></label>
    <label class="f">ח.פ / ע.מ<input name="tax_id" inputmode="numeric" dir="ltr" value="${e(c.tax_id || '')}"></label>
    <label class="f">תנאי תשלום<select name="terms_sel"><option value="">— לבחור —</option>${TERMS.map(t => `<option ${c.payment_terms === t ? 'selected' : ''}>${t}</option>`).join('')}<option value="__other" ${custom ? 'selected' : ''}>אחר…</option></select></label>
    <label class="f" id="tother" ${custom ? '' : 'hidden'}>תנאי תשלום (אחר)<input name="terms_other" value="${custom ? e(c.payment_terms) : ''}"></label>
    <label class="f">איש קשר<input name="contact_person" value="${e(c.contact_person || '')}"></label>
    <label class="f">טלפון<input name="phone" dir="ltr" value="${e(c.phone || '')}"></label>
    <label class="f">מייל<input name="email" type="email" dir="ltr" value="${e(c.email || '')}"></label>
    <label class="f full">כתובת<input name="address" value="${e(c.address || '')}"></label>
    <label class="f">בנק (קוד, לתשלום לספק)<input name="bank_code" inputmode="numeric" dir="ltr" value="${e(c.bank_code || '')}" placeholder="למשל 12"></label>
    <label class="f">סניף<input name="bank_branch" inputmode="numeric" dir="ltr" value="${e(c.bank_branch || '')}"></label>
    <label class="f">מספר חשבון<input name="bank_account" inputmode="numeric" dir="ltr" value="${e(c.bank_account || '')}"></label>
    <label class="f">ניכוי מס במקור (%)<input name="wht_rate" type="number" step="0.01" min="0" max="50" value="${c.wht_rate ?? ''}" placeholder="${c.kind === 'supplier' ? 'לפי אישור הספק' : 'כמה הלקוח מנכה מאיתנו'}"></label>
    <label class="f">אישור הניכוי בתוקף עד<input name="wht_valid_until" type="date" value="${e(c.wht_valid_until || '')}"></label>
    <label class="f full">הערות<input name="notes" value="${e(c.notes || '')}"></label></form>
    ${isNew ? '<p class="muted small">אחרי השמירה אפשר להוסיף לכרטיס הסכמים ומסמכים.</p>' : `<div class="card" style="margin-top:14px"><div class="row between"><h2>📁 הסכמים ומסמכים</h2>
      <div class="row"><button class="small" id="cdfind">🔎 חפש הסכמים במייל</button><label class="btn small">⬆ העלה<input type="file" id="cdup" multiple hidden accept=".pdf,.doc,.docx,.xls,.xlsx,image/*"></label></div></div>
      <div id="cdlist" class="muted small">טוען…</div><div id="cdmail"></div></div>`}
    <div class="actions"><button class="primary" id="csave">שמור</button>${isNew ? '' : '<button class="danger" id="cdel">מחק</button>'}<button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const sel = $('[name=terms_sel]', m); sel.onchange = () => { $('#tother', m).hidden = sel.value !== '__other'; };
      $('#csave', m).onclick = async () => {
        const f = $('#cf', m); if (!f.reportValidity()) return; const v = formData(f);
        v.payment_terms = v.terms_sel === '__other' ? v.terms_other : v.terms_sel; delete v.terms_sel; delete v.terms_other;
        try { if (isNew) await post(C('/contacts'), v); else await put(C(`/contacts/${c.id}`), v); toast('נשמר'); close(); render(); } catch (ex) { fail(ex); }
      };
      if (!isNew) contactDocs(m, c);
      if ($('#cdel', m)) $('#cdel', m).onclick = async () => { if (!confirm(`למחוק את ${c.name}?`)) return; try { await del(C(`/contacts/${c.id}`)); close(); render(); } catch (ex) { fail(ex); } };
    }
  });
}

const CDOC_KIND = { agreement: 'הסכם / חוזה', quote: 'הצעת מחיר', order: 'הזמנה', terms: 'תנאי תשלום', other: 'אחר' };
async function contactDocs(m, c) {
  const box = $('#cdlist', m);
  const load = async () => {
    const docs = await api(C(`/contacts/${c.id}/docs`));
    box.className = '';
    box.innerHTML = docs.length ? docs.map(d => `<div class="cdoc"><div class="row between"><div><a href="${C(`/contact-docs/${d.id}/file`)}" target="_blank">📄 ${e(d.title)}</a>
        <span class="pill">${CDOC_KIND[d.kind] || ''}</span> <span class="muted small">${d.doc_date ? fmtDate(d.doc_date) : ''}${d.source === 'mail' ? ' · מהמייל' : ''}</span></div>
        <div class="row">${state.features && state.features.ai && /pdf|image/.test(d.mime || '') ? `<button class="small" data-sum="${d.id}">✨ ${d.summary ? 'סכם שוב' : 'סכם תנאים'}</button>` : ''}<button class="small danger" data-dd="${d.id}">×</button></div></div>
        ${d.summary ? `<div class="small" style="white-space:pre-wrap;margin-top:4px">${e(d.summary)}</div>` : ''}
        ${d.terms && d.terms !== c.payment_terms ? `<button class="small" data-terms="${e(d.terms)}" style="margin-top:4px">העבר "${e(d.terms)}" לתנאי התשלום של הכרטיס</button>` : ''}</div>`).join('')
      : '<div class="muted small">אין עדיין מסמכים. אפשר להעלות, או לחפש בתיבות המייל המחוברות.</div>';
    $$('[data-dd]', box).forEach(b => b.onclick = async () => { if (!confirm('למחוק את המסמך מהתיקייה?')) return; await del(C(`/contact-docs/${b.dataset.dd}`)); load(); });
    $$('[data-sum]', box).forEach(b => b.onclick = async () => { b.disabled = true; b.textContent = 'קורא…'; try { await post(C(`/contact-docs/${b.dataset.sum}/summarize`)); } catch (ex) { fail(ex); } load(); });
    $$('[data-terms]', box).forEach(b => b.onclick = () => { const sel = $('[name=terms_sel]', m); const t = b.dataset.terms;
      if ([...sel.options].some(o => o.value === t)) sel.value = t; else { sel.value = '__other'; $('#tother', m).hidden = false; $('[name=terms_other]', m).value = t; }
      toast('עודכן בטופס — לחץ "שמור"'); });
  };
  $('#cdup', m).onchange = async (ev) => {
    const fd = new FormData(); [...ev.target.files].forEach(f => fd.append('files', f)); fd.append('kind', 'agreement');
    try { const r = await api(C(`/contacts/${c.id}/docs`), { method: 'POST', body: fd }); toast(`נוספו ${r.added}${r.dup ? `, ${r.dup} כבר היו` : ''}`); } catch (ex) { fail(ex); }
    ev.target.value = ''; load();
  };
  $('#cdfind', m).onclick = async () => {
    const out = $('#cdmail', m), b = $('#cdfind', m); b.disabled = true; b.textContent = 'מחפש במייל…'; out.innerHTML = '<div class="muted small">מחפש בכל תיבות המייל המחוברות. זה יכול לקחת חצי דקה.</div>';
    try {
      const r = await post(C(`/contacts/${c.id}/docs/find-mail`));
      const rows = r.results.flatMap(x => x.attachments.map(a => ({ ...a, x })));
      out.innerHTML = `<div class="small muted" style="margin:8px 0">חיפשתי: ${r.terms.map(e).join(' · ')}${r.errors.length ? ` · ⚠️ ${r.errors.map(e).join('; ')}` : ''}</div>` + (rows.length ? `<table class="tbl small">
        <tr><th></th><th>קובץ</th><th>מייל</th><th>מאת</th><th>תאריך</th><th>סוג</th></tr>
        ${rows.map((a, i) => `<tr><td><input type="checkbox" data-pk="${i}" ${a.have ? 'disabled' : a.x.score >= 3 ? 'checked' : ''}></td><td>${e(a.filename)}${a.have ? ' <span class="pill">כבר בתיקייה</span>' : ''}</td><td>${e(a.x.subject)}</td><td>${e(a.x.from)}</td><td>${a.x.date ? fmtDate(a.x.date) : ''}</td>
          <td><select data-kd="${i}">${Object.entries(CDOC_KIND).map(([k, l]) => `<option value="${k}" ${/הצעת מחיר|quote/i.test(a.filename + a.x.subject) ? (k === 'quote' ? 'selected' : '') : k === 'agreement' ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('')}</table>
        <div class="actions"><button class="primary small" id="cdimp">הוסף את המסומנים לתיקייה</button></div>` : '<div class="muted small">לא נמצאו מיילים עם הסכמים. אפשר להעלות ידנית.</div>');
      if ($('#cdimp', out)) $('#cdimp', out).onclick = async () => {
        const picks = $$('[data-pk]', out).filter(x => x.checked).map(x => { const a = rows[Number(x.dataset.pk)]; return { conn_id: a.x.conn_id, uid: a.x.uid, i: a.i, filename: a.filename, kind: $(`[data-kd="${x.dataset.pk}"]`, out).value }; });
        if (!picks.length) return toast('לא סומן כלום');
        $('#cdimp', out).disabled = true; $('#cdimp', out).textContent = 'מוריד…';
        try { const r2 = await post(C(`/contacts/${c.id}/docs/import-mail`), { picks }); toast(`נוספו ${r2.added}${r2.dup ? `, ${r2.dup} כבר היו` : ''}${r2.errors.length ? ` · ${r2.errors.length} שגיאות` : ''}`); out.innerHTML = ''; } catch (ex) { fail(ex); }
        load();
      };
    } catch (ex) { out.innerHTML = `<div class="alert bad small">${e(ex.message)}</div>`; }
    b.disabled = false; b.textContent = '🔎 חפש הסכמים במייל';
  };
  load();
}

// ---------- שליחה ללקוח: מייל או ווטסאפ ----------
async function sendModal(table, id) {
  let m0; try { m0 = await post(C(`/${table}/${id}/share`)); } catch (ex) { return fail(ex); }
  const wa = (m0.phone || '').replace(/\D/g, '').replace(/^0/, '972');
  modal('📤 שליחה ללקוח', `<div class="form">
    <label class="f full">מייל של הלקוח<input id="sto" type="email" dir="ltr" value="${e(m0.email)}" placeholder="name@company.co.il"></label>
    <label class="f full">נושא<input id="ssub" value="${e(m0.subject)}"></label>
    <label class="f full">הודעה<textarea id="stext" rows="9">${e(m0.text)}</textarea></label></div>
    <p class="small muted">הלקוח מקבל קישור לצפייה במסמך, להדפסה ולשמירה כ-PDF${m0.text.includes('לתשלום מהיר') ? ', ולתשלום' : ''}.</p>
    <div class="actions"><button class="primary" id="ssend">📧 שלח במייל</button>
      <a class="btn" id="swa" target="_blank" rel="noopener">💬 שלח בווטסאפ</a>
      <button id="scopy">העתק קישור</button><a class="btn" href="${e(m0.link)}" target="_blank" rel="noopener">צפה כמו הלקוח ↗</a></div>`, {
    onOpen: (m, close) => {
      const waHref = () => `https://wa.me/${wa}?text=${encodeURIComponent($('#stext', m).value)}`;
      $('#swa', m).href = waHref(); $('#stext', m).oninput = () => { $('#swa', m).href = waHref(); };
      $('#scopy', m).onclick = async () => { try { await navigator.clipboard.writeText(m0.link); toast('הקישור הועתק'); } catch { prompt('העתק:', m0.link); } };
      $('#ssend', m).onclick = async () => {
        const to = $('#sto', m).value.trim(); if (!to) return toast('חסר מייל');
        try { const r = await post(C(`/${table}/${id}/send`), { to, subject: $('#ssub', m).value, text: $('#stext', m).value });
          if (r.sent) { toast(`נשלח מ-${r.from}`); close(); render(); } else if (r.mailto) { location.href = r.mailto; } } catch (ex) { fail(ex); }
      };
    }
  });
}

// ---------- הגדרות גבייה, תזכורות, קישור לתשלום ורו"ח ----------
async function salesSettingsModal() {
  const s = await api(C('/sales-settings'));
  const prevMonth = (() => { const d = new Date(); d.setDate(0); return d.toISOString().slice(0, 7); })();
  modal(`⚙ גבייה, תזכורות ורו"ח · ${e(company().name)}`, `<form id="ssf" class="form">
    <h3 class="full">תזכורות תשלום אוטומטיות</h3>
    <label class="chk full"><input type="checkbox" name="reminders" ${s.reminders ? 'checked' : ''}> לשלוח ללקוח תזכורת במייל כשחשבונית עוברת את מועד התשלום</label>
    <label class="f">כמה ימים אחרי המועד<input name="remind_after" type="number" min="0" value="${s.remind_after}"></label>
    <label class="f">לחזור כל (ימים)<input name="remind_every" type="number" min="1" value="${s.remind_every}"></label>
    <label class="f">מקסימום תזכורות<input name="remind_max" type="number" min="1" value="${s.remind_max}"></label>
    <p class="full small muted">מועד התשלום נקבע לפי תנאי התשלום בכרטיס הלקוח (שוטף+30 וכו'). נשלח רק ללקוח שיש לו מייל בכרטיס. כל תזכורת נרשמת.</p>
    <h3 class="full">קישור לתשלום</h3>
    <label class="f full">קישור לתשלום באשראי / ביט / העברה (מופיע בכל חשבונית ותזכורת)<input name="pay_link" dir="ltr" value="${e(s.pay_link)}" placeholder="https://..."></label>
    <label class="f full">לוגו החברה על המסמך (קישור לתמונה)<input name="logo" dir="ltr" value="${e(s.logo)}" placeholder="https://.../logo.png"></label>
    <h3 class="full">חבילה חודשית לרואה החשבון</h3>
    <label class="f full">מייל של רואה החשבון<input name="cpa_email" type="email" dir="ltr" value="${e(s.cpa_email)}"></label>
    <label class="chk full"><input type="checkbox" name="cpa_auto" ${s.cpa_auto ? 'checked' : ''}> לשלוח אוטומטית ב-2 לכל חודש את החומר של החודש הקודם</label>
    <p class="full small muted">בחבילה: רשימת כל המסמכים (אקסל), קובץ מבנה אחיד, וקבצי החשבוניות שנקלטו.${s.cpa_last ? ` נשלח לאחרונה: ${e(s.cpa_last)}.` : ''}</p>
    <div class="row full"><input id="cpm" type="month" value="${prevMonth}"><a class="btn small" id="cpdl">⬇ הורד חבילה</a><button type="button" class="small" id="cpsend">📧 שלח עכשיו לרו"ח</button></div>
  </form><div class="actions"><button class="primary" id="sssave">שמור</button><button data-close>סגור</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const dl = () => { $('#cpdl', m).href = C(`/cpa-package?month=${$('#cpm', m).value}`); }; dl(); $('#cpm', m).onchange = dl;
      $('#cpsend', m).onclick = async () => { try { const r = await post(C('/cpa-package/send'), { month: $('#cpm', m).value, to: $('[name=cpa_email]', m).value }); if (r.sent) toast('נשלח לרואה החשבון'); else if (r.mailto) toast('אין תיבת מייל מחוברת לשליחה'); } catch (ex) { fail(ex); } };
      $('#sssave', m).onclick = async () => { const f = $('#ssf', m); const v = formData(f); v.reminders = f.reminders.checked; v.cpa_auto = f.cpa_auto.checked;
        try { await put(C('/sales-settings'), v); toast('נשמר'); close(); } catch (ex) { fail(ex); } };
    }
  });
}

// ---------- שורות מוצר משותפות ----------
function linesEditor(m, initial) {
  const body = $('#plines', m);
  const recalc = () => { let net = 0; $$('tr', body).forEach(tr => { const q = Number($('[name=lq]', tr).value || 0), p = Number($('[name=lp]', tr).value || 0); $('.lt', tr).innerHTML = money(Math.round(q * p * 100)); net += q * p; }); const t = $('#ptot', m); if (t) t.innerHTML = `לפני מע"מ: ${money(Math.round(net * 100))}`; };
  const add = (l = {}) => { const tr = document.createElement('tr');
    tr.innerHTML = `<td><input name="ld" value="${e(l.description || '')}"></td><td><input name="lq" type="number" step="0.01" value="${l.quantity || 1}"></td><td><input name="lp" type="number" step="0.01" value="${l.unit_price || ''}"></td><td class="num lt"></td><td><button type="button" class="small x">×</button></td>`;
    $('.x', tr).onclick = () => { tr.remove(); recalc(); }; body.appendChild(tr); $$('input', tr).forEach(i => i.oninput = recalc); recalc(); };
  (initial && initial.length ? initial : [{}]).forEach(add);
  $('#paddl', m).onclick = () => add();
  return () => $$('tr', body).map(tr => ({ description: $('[name=ld]', tr).value, quantity: Number($('[name=lq]', tr).value || 1), unit_price: Number($('[name=lp]', tr).value || 0) })).filter(l => l.description && l.unit_price);
}
const LINES_HTML = `<table class="lines" style="margin-top:12px"><tr><th style="width:55%">פירוט</th><th>כמות</th><th>מחיר ליחידה (לפני מע"מ)</th><th>סה"כ</th><th></th></tr><tbody id="plines"></tbody></table>
  <div class="row between"><button type="button" class="small" id="paddl">+ שורה</button><span id="ptot" class="small"></span></div>`;

// ---------- הצעות מחיר ודרישות תשלום ----------
const PSTAT = { open: ['פתוחה', 'warn'], approved: ['אושרה ✓', 'ok'], converted: ['הופק מסמך', 'ok'], cancelled: ['בוטלה', ''] };
async function pageProposals(el) {
  const list = await api(C('/proposals'));
  el.innerHTML = `<div class="row between"><h1>הצעות מחיר ודרישות תשלום · ${e(company().name)}</h1><div class="row">${isNP() ? '' : '<button class="primary" data-pk="quote">+ הצעת מחיר</button>'}<button ${isNP() ? 'class="primary"' : ''} data-pk="demand">+ דרישת תשלום</button></div></div>
    <div class="alert info small">הצעת מחיר ודרישת תשלום אינן מסמכי מס ולא נרשמות בספרים. הלקוח מקבל קישור, יכול לאשר הצעה בלחיצה, וכשמאשרים — "הפק חשבונית" הופך אותה לחשבונית מס בלי להקליד שוב.</div>
    <div class="card">${list.length ? `<div class="table-wrap"><table class="tbl"><tr><th>סוג</th><th>מספר</th><th>תאריך</th><th>לקוח</th><th>סה"כ</th><th>מצב</th><th></th></tr>
      ${list.map(p => `<tr><td>${p.kind === 'quote' ? 'הצעת מחיר' : 'דרישת תשלום'}</td><td>${e(p.number)}</td><td>${fmtDate(p.date)}</td><td>${e(p.contact_name)}</td><td>${money(p.total)}</td>
        <td><span class="pill ${PSTAT[p.status][1]}">${PSTAT[p.status][0]}</span>${p.approved_name ? ` <span class="small muted">${e(p.approved_name)}</span>` : ''}${p.sent_at ? ' 📤' : ''}</td>
        <td class="row">${['open', 'approved'].includes(p.status) ? `<button class="small" data-ps="${p.id}">📤 שלח</button><button class="small primary" data-pc="${p.id}">${isNP() ? 'שולם — הפק קבלה' : 'הפק חשבונית'}</button><button class="small" data-px="${p.id}">בטל</button>` : ''}${p.document_id ? `<button class="small" data-pd="${p.document_id}">פתח ${isNP() ? 'קבלה' : 'חשבונית'}</button>` : ''}</td></tr>`).join('')}</table></div>`
      : '<div class="empty">אין עדיין הצעות.</div>'}</div>`;
  $$('[data-pk]', el).forEach(b => b.onclick = () => proposalModal(b.dataset.pk));
  $$('[data-ps]', el).forEach(b => b.onclick = () => sendModal('proposals', Number(b.dataset.ps)));
  $$('[data-pd]', el).forEach(b => b.onclick = () => viewDoc(Number(b.dataset.pd)));
  $$('[data-px]', el).forEach(b => b.onclick = async () => { if (!confirm('לבטל?')) return; await post(C(`/proposals/${b.dataset.px}/cancel`)); render(); });
  $$('[data-pc]', el).forEach(b => b.onclick = () => modal(isNP() ? 'הפקת קבלה מהדרישה' : 'הפקת חשבונית מההצעה', isNP() ? `<p>התשלום התקבל? תופק קבלה על הסכום.</p><div class="actions"><button class="primary" data-k="sale_receipt">הפק קבלה</button><button data-close>ביטול</button></div>` : `<p>איזה מסמך להפיק?</p><div class="actions"><button class="primary" data-k="sale_invoice">חשבונית מס</button><button data-k="sale_invoice_receipt">חשבונית מס קבלה (כבר שולם)</button><button data-close>ביטול</button></div>`, {
    onOpen: (m, close) => $$('[data-k]', m).forEach(k => k.onclick = async () => { try { const r = await post(C(`/proposals/${b.dataset.pc}/convert`), { kind: k.dataset.k }); close(); toast('החשבונית הופקה'); await render(); viewDoc(r.document_id); } catch (ex) { fail(ex); } }) }));
}
async function proposalModal(kind) {
  const dl = await contactsDatalist('customer');
  const valid = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  modal(kind === 'quote' ? 'הצעת מחיר חדשה' : 'דרישת תשלום חדשה', `<form id="pf">${dl}<div class="form c3">
    <label class="f">לקוח<input name="contact_name" list="contacts" required autocomplete="off"></label>
    <label class="f">ח.פ של הלקוח<input name="contact_tax_id"></label>
    <label class="f">תאריך<input type="date" name="date" value="${today()}" required></label>
    ${kind === 'quote' ? `<label class="f">בתוקף עד<input type="date" name="valid_until" value="${valid}"></label>` : ''}
    ${noVat() ? '<input type="hidden" name="vat_exempt" value="1">' : '<label class="chk"><input type="checkbox" name="vat_exempt" value="1"> ללא מע"מ</label>'}
    <label class="f full">הערה / תנאים<input name="description" placeholder="למשל: תנאי תשלום שוטף+30, אחריות שנה"></label></div>${LINES_HTML}</form>
    <div class="actions"><button class="primary" id="psave">שמור ושלח ללקוח</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const lines = linesEditor(m);
      $('#psave', m).onclick = async () => { const f = $('#pf', m); if (!f.reportValidity()) return; const v = formData(f); v.kind = kind; v.vat_exempt = noVat() || !!f.vat_exempt.checked; v.lines = lines();
        if (!v.lines.length) return toast('חובה שורה עם מחיר');
        try { const r = await post(C('/proposals'), v); close(); await render(); sendModal('proposals', r.id); } catch (ex) { fail(ex); } };
    }
  });
}

// ---------- חשבוניות חוזרות ----------
async function pageRecurring(el) {
  const list = await api(C('/recurring-invoices'));
  el.innerHTML = `<div class="row between"><h1>${isNP() ? 'חיובים חוזרים' : 'חשבוניות חוזרות'} · ${e(company().name)}</h1><button class="primary" id="radd">+ ${isNP() ? 'חיוב חוזר' : 'חשבונית חוזרת'}</button></div>
    <div class="alert info small">לקוח שמשלם כל חודש (או כל כמה חודשים) את אותו סכום — החשבונית מופקת לבד בתאריך שנקבע, ונשלחת ללקוח במייל עם קישור לתשלום.</div>
    <div class="card">${list.length ? `<div class="table-wrap"><table class="tbl"><tr><th>לקוח</th><th>פירוט</th><th>סכום לפני מע"מ</th><th>תדירות</th><th>ההפקה הבאה</th><th>שליחה</th><th>מצב</th><th></th></tr>
      ${list.map(r => `<tr><td>${e(r.contact_name || '')}</td><td class="small">${e(r.lines.map(l => l.description).join(', '))}</td><td>${money(Math.round(r.lines.reduce((s, l) => s + l.quantity * l.unit_price, 0) * 100))}</td>
        <td>${r.every_months === 1 ? 'כל חודש' : `כל ${r.every_months} חודשים`} ב-${r.day_of_month}</td><td>${fmtDate(r.next_date)}</td><td>${r.auto_send ? (r.contact_email ? '📧 אוטומטית' : '<span class="pill warn">אין מייל ללקוח</span>') : 'ידנית'}</td>
        <td>${r.active ? '<span class="pill ok">פעילה</span>' : '<span class="pill">מושהית</span>'}${r.last_error ? ` <span class="pill bad" title="${e(r.last_error)}">שגיאה</span>` : ''}</td>
        <td class="row"><button class="small" data-re="${r.id}">ערוך</button><button class="small" data-rt="${r.id}">${r.active ? 'השהה' : 'הפעל'}</button><button class="small danger" data-rd="${r.id}">מחק</button></td></tr>`).join('')}</table></div>`
      : '<div class="empty">אין עדיין חשבוניות חוזרות.</div>'}</div>`;
  $('#radd').onclick = () => recurringModal({});
  $$('[data-re]', el).forEach(b => b.onclick = () => recurringModal(list.find(r => r.id === Number(b.dataset.re))));
  $$('[data-rt]', el).forEach(b => b.onclick = async () => { await post(C(`/recurring-invoices/${b.dataset.rt}/toggle`)); render(); });
  $$('[data-rd]', el).forEach(b => b.onclick = async () => { if (!confirm('למחוק את החשבונית החוזרת? (חשבוניות שכבר הופקו נשארות)')) return; await del(C(`/recurring-invoices/${b.dataset.rd}`)); render(); });
}
async function recurringModal(r) {
  const dl = await contactsDatalist('customer');
  modal(r.id ? 'עריכת חשבונית חוזרת' : 'חשבונית חוזרת חדשה', `<form id="rf">${dl}<div class="form c3">
    <label class="f">לקוח<input name="contact_name" list="contacts" required autocomplete="off" value="${e(r.contact_name || '')}"></label>
    <label class="f">סוג<select name="kind">${noVat() ? '<option value="sale_receipt">קבלה (הוראת קבע / דמי חבר)</option>' : `<option value="sale_invoice">חשבונית מס</option><option value="sale_invoice_receipt" ${r.kind === 'sale_invoice_receipt' ? 'selected' : ''}>חשבונית מס קבלה (הוראת קבע)</option>`}</select></label>
    <label class="f">כל כמה חודשים<select name="every_months">${[1, 2, 3, 6, 12].map(n => `<option value="${n}" ${r.every_months === n ? 'selected' : ''}>${n === 1 ? 'כל חודש' : n === 12 ? 'פעם בשנה' : `כל ${n} חודשים`}</option>`).join('')}</select></label>
    <label class="f">ההפקה הבאה<input type="date" name="next_date" required value="${r.next_date || today()}"></label>
    <label class="f">עד תאריך (לא חובה)<input type="date" name="end_date" value="${r.end_date || ''}"></label>
    <label class="chk"><input type="checkbox" name="auto_send" ${r.auto_send === 0 ? '' : 'checked'}> לשלוח ללקוח במייל</label>
    ${noVat() ? '' : `<label class="chk"><input type="checkbox" name="vat_exempt" ${r.vat_exempt ? 'checked' : ''}> ללא מע"מ</label>`}
    <label class="f full">הערה על החשבונית<input name="description" value="${e(r.description || '')}"></label></div>${LINES_HTML}</form>
    <div class="actions"><button class="primary" id="rsave">שמור</button><button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const lines = linesEditor(m, r.lines);
      $('#rsave', m).onclick = async () => { const f = $('#rf', m); if (!f.reportValidity()) return; const v = formData(f);
        Object.assign(v, { id: r.id, lines: lines(), auto_send: f.auto_send.checked, vat_exempt: noVat() || f.vat_exempt.checked, every_months: Number(v.every_months) });
        try { await post(C('/recurring-invoices'), v); toast('נשמר'); close(); render(); } catch (ex) { fail(ex); } };
    }
  });
}

// ---------- תשלומים לספקים ----------
async function pagePayables(el) {
  const until = qp('u') || new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const list = await api(C(`/supplier-payments?until=${until}`));
  const tot = list.reduce((s, r) => s + r.pay, 0); const anyWht = list.some(r => r.wht);
  el.innerHTML = `<div class="row between"><h1>תשלומים לספקים · ${e(company().name)}</h1></div>
    <div class="alert info small">חשבוניות ספקים פתוחות לפי מועד התשלום (לפי תנאי התשלום בכרטיס הספק). מסמנים מה לשלם, מורידים קובץ העברות ומעלים לאתר הבנק כ"העברה מרוכזת". התשלום נרשם בספרים כשתנועת הבנק משויכת — כמו תמיד.</div>
    <div class="row" style="margin:10px 0">לשלם עד <input type="date" id="pu" value="${until}"><button class="small" id="pug">הצג</button><span class="muted small">${list.length} חשבוניות · ${money(tot)}</span></div>
    <div class="card">${list.length ? `<div class="table-wrap"><table class="tbl"><tr><th><input type="checkbox" id="pall"></th><th>ספק</th><th>חשבונית</th><th>תאריך</th><th>לתשלום עד</th><th>תנאים</th><th>סכום פתוח</th>${anyWht ? '<th>ניכוי במקור</th><th>להעברה</th>' : ''}<th>חשבון בנק</th><th></th></tr>
      ${list.map(r => `<tr><td><input type="checkbox" data-pi="${r.id}" ${r.pay_scheduled ? '' : 'checked'}></td><td>${e(r.contact_name || '')}</td><td>${e(r.number || '')}</td><td>${fmtDate(r.date)}</td>
        <td>${r.due < today() ? `<span class="pill bad">${fmtDate(r.due)}</span>` : fmtDate(r.due)}</td><td class="small">${e(r.payment_terms || '')}</td><td>${money(r.open)}</td>${anyWht ? `<td>${r.wht ? money(r.wht) + (r.wht_valid === false ? ' <span class="pill bad">האישור פג</span>' : '') : '<span class="muted small">—</span>'}</td><td><b>${money(r.pay)}</b></td>` : ''}
        <td dir="ltr" class="small">${r.bank_account ? `${e(r.bank_code || '')}-${e(r.bank_branch || '')}-${e(r.bank_account)}` : `<a data-cb="${r.contact_id}">+ פרטי בנק</a>`}</td>
        <td>${r.pay_scheduled ? `<span class="pill info">נשלח לתשלום ${fmtDate(r.pay_scheduled)}</span> <a class="small" data-un="${r.id}">בטל</a>` : ''}</td></tr>`).join('')}</table></div>
      <div class="actions"><button class="primary" id="pfile">⬇ קובץ העברות לבנק (המסומנים)</button></div>` : '<div class="empty">אין חשבוניות ספקים לתשלום עד התאריך הזה.</div>'}</div>`;
  $('#pug').onclick = () => { location.hash = `#/payables?u=${$('#pu').value}`; };
  if ($('#pall', el)) $('#pall', el).onchange = (ev) => $$('[data-pi]', el).forEach(x => { x.checked = ev.target.checked; });
  $$('[data-un]', el).forEach(a => a.onclick = async () => { await post(C('/supplier-payments/unschedule'), { id: Number(a.dataset.un) }); render(); });
  $$('[data-cb]', el).forEach(a => a.onclick = async () => { const all = await api(C('/contacts')); contactModal(all.find(c => c.id === Number(a.dataset.cb))); });
  if ($('#pfile', el)) $('#pfile', el).onclick = () => {
    const ids = $$('[data-pi]', el).filter(x => x.checked).map(x => x.dataset.pi); if (!ids.length) return toast('לא סומן כלום');
    const miss = list.filter(r => ids.includes(String(r.id)) && !r.bank_account).map(r => r.contact_name);
    if (miss.length && !confirm(`חסרים פרטי בנק ל: ${miss.join(', ')}. להמשיך בכל זאת?`)) return;
    location.href = C(`/supplier-payments/file?ids=${ids.join(',')}`); setTimeout(render, 1500);
  };
}

// ---------- אשף התחלה: "חבר והתחל" ----------
// לקוח חדש: נכנס פעם ראשונה ← פותח את הגופים שלו ← מחבר מייל, בנק, ווטסאפ ומשתמשים ← מתחיל לעבוד.
async function pageWelcome(el) {
  const isAdmin = state.user?.role === 'admin';
  if (!isAdmin) { el.innerHTML = `<div class="card"><h1>ברוכים הבאים</h1><p>עדיין לא נפתחו חברות או עמותות. מנהל המערכת צריך לפתוח אותן.</p></div>`; return; }
  const today1 = today().slice(0, 8) + '01';
  const rowHtml = (type) => `<div class="form c3 obrow" style="margin-bottom:8px">
      <label class="f">שם<input name="name" required placeholder="${type === 'nonprofit' ? 'שם העמותה' : type === 'household' ? 'למשל: רמי ומשפחה' : 'שם החברה / העסק'}"></label>
      <label class="f">${type === 'household' ? 'ת.ז של בעל הבית (לא חובה)' : 'מספר (ח.פ / עמותה / עוסק)'}<input name="vat_id" inputmode="numeric"></label>
      <label class="f">סוג<select name="entity_type"><option value="company">חברה / עסק</option><option value="nonprofit" ${type === 'nonprofit' ? 'selected' : ''}>עמותה / איגוד</option><option value="household" ${type === 'household' ? 'selected' : ''}>משק בית (פרטי)</option></select></label></div>`;
  el.innerHTML = `<div class="card" style="max-width:860px;margin:0 auto">
    <h1>👋 ברוכים הבאים${state.user?.name ? ', ' + e(state.user.name) : ''}</h1>
    <p class="muted">שלושה צעדים קצרים ומתחילים לעבוד. כל צעד אפשר גם לדלג ולחזור אליו אחר כך.</p>
    <div class="steps"><span class="pill info">1. מה מנהלים כאן</span> <span class="pill">2. חיבורים</span> <span class="pill">3. מתחילים</span></div>
    <h2 style="margin-top:18px">1. מה מנהלים כאן?</h2>
    <div class="row"><button class="big" data-t="company">🏢 חברה / עסק</button><button class="big" data-t="nonprofit">🤝 עמותה / איגוד</button><button class="big" data-t="household">🏡 משק בית (פרטי)</button></div>
    <p class="hint">משק בית: ההוצאות הפרטיות במקום אחד — תרומות, ביטוח חיים, פנסיה, חשמל וארנונה — והתוכנה מחשבת כמה מגיע בהחזר מס.</p>
    <form id="obf" hidden style="margin-top:14px"><div id="obrows"></div>
      <button type="button" class="small" id="obadd">+ עוד ${'גוף'}</button>
      <label class="f" style="max-width:260px;margin-top:10px">מתחילים לנהל כאן מתאריך<input type="date" name="start_date" value="${today1}"></label>
      <p class="hint">אם יש מנהל חשבונות קודם, אפשר אחר כך לייבא ממנו את כל ההיסטוריה (קובץ "מבנה אחיד").</p>
      <div class="actions"><button class="primary big" id="obgo">המשך ←</button></div></form></div>`;
  let type = 'company';
  $$('[data-t]', el).forEach(b => b.onclick = () => {
    type = b.dataset.t; $$('[data-t]', el).forEach(x => x.classList.toggle('primary', x === b));
    $('#obf', el).hidden = false; $('#obrows', el).innerHTML = rowHtml(type); $('[name=name]', el).focus();
  });
  $('#obadd', el).onclick = () => $('#obrows', el).insertAdjacentHTML('beforeend', rowHtml(type));
  $('#obgo', el).onclick = async (ev) => {
    ev.preventDefault(); const f = $('#obf', el); if (!f.reportValidity()) return;
    const start = f.start_date.value; let first = null;
    try {
      for (const r of $$('.obrow', el)) {
        const name = $('[name=name]', r).value.trim(); if (!name) continue;
        const res = await post('/api/companies', { name, vat_id: $('[name=vat_id]', r).value.trim(), entity_type: $('[name=entity_type]', r).value, start_date: start });
        first = first || res.id;
      }
      state.cid = first; localStorage.setItem('cid', first); await loadCompanies(); await loadAccounts();
      location.hash = '#/'; render(); setTimeout(() => toast('נפתח. עכשיו החיבורים 👇'), 300);
    } catch (ex) { fail(ex); }
  };
}

// כרטיס "צעדים ראשונים" בלוח הבקרה — מופיע עד שהכל מחובר או שמסתירים אותו
async function onboardingCard() {
  let s; try { s = await api('/api/onboarding'); } catch { return ''; }
  if (s.done) return '';
  const np = state.companies.length && state.companies.every(c => c.entity_type === 'nonprofit');
  const steps = [
    [s.companies > 0, np ? 'העמותות נפתחו' : 'הגופים נפתחו', '', ''],
    [s.details, 'להשלים פרטי עסק: מספר עוסק/ח.פ/עמותה וכתובת', 'מודפסים על כל חשבונית וקבלה — בלעדיהם המסמך לא תקף', '#/settings'],
    [s.opening, 'להזין יתרות פתיחה (בנק, לקוחות וספקים פתוחים)', 'עוברים מתוכנה אחרת (ריווחית, חשבשבת…)? מייבאים מבנה אחיד או אקסל במקום להקליד', 'opening'],
    [s.mail > 0, 'לחבר את תיבת המייל', 'החשבוניות שמגיעות במייל נקלטות לבד, ומשם שולחים קבלות ותזכורות', '#/connections'],
    [s.bank > 0, 'להוסיף חשבון בנק ולהעלות תנועות', 'כדי לראות יתרות ולשייך תשלומים לקבלות ולחשבוניות', '#/bank'],
    [s.whatsapp, 'לחבר ווטסאפ (לא חובה)', 'צילומי חשבוניות שנשלחים בווטסאפ נקלטים לבד', '#/connections'],
    [s.contacts > 0, np ? 'להוסיף משלמים וספקים (הורים, מתנ"סים, מאמנים)' : 'להוסיף לקוחות וספקים', 'אפשר גם להקליד שם ישר בקבלה — הכרטיס נפתח לבד', '#/contacts'],
    [s.docs > 0, np ? 'להפיק קבלה ראשונה או לקלוט חשבונית' : 'להפיק חשבונית ראשונה או לקלוט חשבונית ספק', '', '#/sales'],
    [s.users > 1, 'להוסיף משתמש נוסף (לא חובה)', 'למשל מנהלת החשבונות או רואה החשבון', '#/settings?t=users'],
  ];
  const ok = steps.filter(x => x[0]).length;
  const nextStep = steps.find(x => !x[0]);
  return `<details class="card" id="obcard" ${ok <= 2 ? 'open' : ''}><summary class="row between" style="cursor:pointer;list-style:none"><h2 style="margin:0">🚀 צעדים ראשונים · ${ok} מתוך ${steps.length}</h2><span class="small muted">${nextStep ? 'הבא: ' + e(nextStep[1]) + ' ⌄' : ''}</span></summary>
    ${state.user?.role === 'admin' ? '<div class="row" style="justify-content:flex-end"><button class="small" id="obhide">הסתרה</button></div>' : ''}
    <div class="progress" style="height:8px;background:var(--line,#e5e7eb);border-radius:6px;margin:6px 0 12px"><div style="height:8px;width:${Math.round(ok / steps.length * 100)}%;background:var(--ok,#16a34a);border-radius:6px"></div></div>
    ${steps.map(([done, t, sub, href]) => `<div class="row" style="padding:6px 0;border-bottom:1px solid var(--line,#eee)"><span style="width:26px">${done ? '✅' : '⬜'}</span>
      <div style="flex:1"><b style="${done ? 'opacity:.6' : ''}">${t}</b>${sub && !done ? `<div class="small muted">${sub}</div>` : ''}</div>${!done && href ? (href === 'opening' ? `<button class="small ${nextStep && nextStep[3] === href ? 'primary' : ''}" id="obopen">להתחיל ←</button>` : `<a class="btn small ${nextStep && nextStep[3] === href ? 'primary' : ''}" href="${href}">להתחיל ←</a>`) : ''}</div>`).join('')}
    <p class="small muted" style="margin-top:8px">נתקעתם? כתבו בשורת החיפוש למעלה מה רוצים לעשות — למשל "לחבר מייל".</p></details>`;
}
function bindOnboardingCard(el) {
  const b = $('#obhide', el); if (b) b.onclick = async () => { await post('/api/onboarding/done', {}); $('#obcard', el).remove(); };
  const o = $('#obopen', el); if (o) o.onclick = () => openingModal();
}

// יתרות פתיחה ידניות: בנק, לקוחות פתוחים, ספקים פתוחים — פקודה אחת
document.addEventListener('click', (ev) => { if (ev.target.closest('#opman')) openingModal(); });
async function openingModal() {
  const s = await api(C('/opening')); const c = company();
  const row = (k) => `<tr><td><input name="${k}_name" placeholder="שם"></td><td><input name="${k}_ref" placeholder="מס' חשבונית (לא חובה)"></td><td><input name="${k}_date" type="date"></td><td><input name="${k}_amount" type="number" step="0.01" placeholder="סכום כולל מע&quot;מ"></td></tr>`;
  modal(`יתרות פתיחה · ${e(c.name)}`, `${s.done ? '<div class="alert warn">כבר נרשמו יתרות פתיחה לחברה הזו. הזנה נוספת תתווסף עליהן — לתיקון פנה לרואה החשבון.</div>' : ''}
    <p class="small muted">היתרות ביום שלפני שמתחילים לעבוד כאן. החובות הפתוחים נשמרים כמסמכים, כך שאפשר להפיק עליהם קבלה ולשלוח תזכורת.</p>
    <form id="opf"><label class="f">נכון לתאריך<input type="date" name="date" required value="${(() => { const d = new Date((c.start_date || today()) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })()}"></label>
    <h3>בנק</h3>${s.banks.length ? `<table>${s.banks.map(b => `<tr><td>${e(b.name)}</td><td><input name="bank_${b.id}" type="number" step="0.01" placeholder="יתרה (מינוס = משיכת יתר)"></td></tr>`).join('')}</table>` : '<p class="small muted">אין עדיין חשבון בנק — מוסיפים במסך "בנק ואשראי" וחוזרים לכאן.</p>'}
    <h3>${isNP() ? 'משלמים שחייבים לנו' : 'לקוחות שחייבים לנו'}</h3><table id="opc"><tr><th>שם</th><th>אסמכתא</th><th>תאריך</th><th>סכום</th></tr>${row('c')}${row('c')}${row('c')}</table><button type="button" class="small" data-more="c">+ שורה</button>
    <h3>ספקים שאנחנו חייבים להם</h3><table id="ops"><tr><th>שם</th><th>אסמכתא</th><th>תאריך</th><th>סכום</th></tr>${row('s')}${row('s')}</table><button type="button" class="small" data-more="s">+ שורה</button>
    <div class="actions"><button class="primary">רשום יתרות פתיחה</button><button type="button" data-close>ביטול</button></div></form>`, { wide: true, onOpen: (m, close) => {
    m.querySelectorAll('[data-more]').forEach(b => b.onclick = () => $(b.dataset.more === 'c' ? '#opc' : '#ops', m).insertAdjacentHTML('beforeend', row(b.dataset.more)));
    $('#opf', m).onsubmit = async (ev) => { ev.preventDefault(); const f = ev.target;
      const list = (k) => [...$$(`#op${k} tr`, m)].slice(1).map(tr => { const g = (n) => tr.querySelector(`[name=${k}_${n}]`).value; return { name: g('name'), ref: g('ref'), date: g('date') || null, amount: g('amount') }; }).filter(x => x.name && Number(x.amount));
      const body = { date: f.date.value, banks: s.banks.map(b => ({ bank_account_id: b.id, amount: f[`bank_${b.id}`].value })).filter(b => Number(b.amount)), customers: list('c'), suppliers: list('s') };
      try { const r = await post(C('/opening'), body); toast(`נרשם · ${r.docs} חובות פתוחים`); close(); render(); } catch (ex) { fail(ex); } };
  } });
}

// ---------- מה חדש (פעם אחת אחרי עדכון) ----------
async function showWhatsNew() {
  if (state._wnChecked) return; state._wnChecked = true;
  let w; try { w = await api('/api/whatsnew'); } catch { return; }
  if (!w.items || !w.items.length) return;
  modal('✨ מה חדש בתוכנה', `<p class="muted small">עודכנה לגרסה ${e(w.version)}.</p>${w.items.map(x => `<h3 style="margin:10px 0 4px">גרסה ${e(x.v)}</h3><ul>${x.items.map(i => `<li>${e(i)}</li>`).join('')}</ul>`).join('')}
    <div class="actions"><button class="primary" id="wnok">הבנתי</button></div>`, { onOpen: (m, close) => { $('#wnok', m).onclick = async () => { await post('/api/whatsnew/seen', {}); close(); }; } });
}

// ---------- לקוחות ובקשות (מרכז — רק בהתקנה של הספק) ----------
async function pageHub(el) {
  if (state.features?.hub !== 'hub') { el.innerHTML = '<div class="card empty">המסך הזה קיים רק בהתקנה של ספק התוכנה.</div>'; return; }
  const d = await api('/api/hub'); const tab = qp('t') || 'req'; const st = qp('s') || 'open';
  const PRI = { urgent: '🔴 דחוף', normal: 'רגיל', idea: '💡 רעיון' };
  const cmpV = (a, b) => { const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
  const reqs = d.requests.filter(r => st === 'all' || (st === 'open' ? ['new', 'working'].includes(r.status) : !['new', 'working'].includes(r.status)));
  el.innerHTML = `<h1>לקוחות ובקשות</h1>
    <div class="tabs"><a class="${tab === 'req' ? 'active' : ''}" href="#/clients?t=req">בקשות (${d.requests.filter(r => ['new', 'working'].includes(r.status)).length} פתוחות)</a><a class="${tab === 'cl' ? 'active' : ''}" href="#/clients?t=cl">יומן לקוחות (${d.clients.length})</a></div>
    ${tab === 'req' ? `<div class="row" style="margin-bottom:10px">${[['open', 'פתוחות'], ['closed', 'סגורות'], ['all', 'הכל']].map(([k, l]) => `<a class="btn small ${st === k ? 'primary' : ''}" href="#/clients?t=req&s=${k}">${l}</a>`).join('')}</div>
      <div class="card">${reqs.length ? reqs.map(r => `<div class="hubreq" data-id="${r.id}" style="border-bottom:1px solid var(--line,#eee);padding:10px 0">
        <div class="row between"><div><b>${e(r.title)}</b> <span class="small">${PRI[r.priority] || ''}</span><div class="small muted">${e(r.client_name || '')} · ${e(r.user_name || '')} · ${e(r.screen || '')} · גרסה ${e(r.version || '')} · ${fmtDate(String(r.created_at).slice(0, 10))}</div>
          ${r.details ? `<div class="small" style="white-space:pre-wrap;margin-top:4px">${e(r.details)}</div>` : ''}</div></div>
        <div class="row" style="margin-top:6px"><select class="hs">${Object.entries(d.statuses).map(([k, l]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <input class="ha" placeholder="תשובה ללקוח (תופיע אצלו)" value="${e(r.answer || '')}" style="flex:1"><button class="small primary hsave">שמור</button></div></div>`).join('') : '<div class="empty">אין בקשות כאן.</div>'}</div>`
    : `<div class="grid c2">${d.clients.map(c => `<div class="card" data-cid="${c.id}"><div class="row between"><h2>${e(c.name || 'ללא שם')}</h2>${c.open_count ? `<span class="pill warn">${c.open_count} פתוחות</span>` : '<span class="pill ok">אין פתוחות</span>'}</div>
        <div class="small">${c.url ? `<a href="${e(c.url)}" target="_blank" rel="noopener" dir="ltr">${e(c.url.replace(/^https?:\/\//, ''))}</a> · ` : ''}גרסה ${e(c.version || '?')} ${cmpV(c.version, d.version) < 0 ? '<span class="pill bad">לא מעודכנת</span>' : '✓'} · נראתה לאחרונה ${e(String(c.last_seen || '').slice(0, 16))}</div>
        ${c.companies ? `<div class="small muted">${e(c.companies)}</div>` : ''}
        <label class="f" style="margin-top:8px">איש קשר<input class="cc" value="${e(c.contact || '')}" placeholder="שם, טלפון, מייל"></label>
        <label class="f">הערות ושינויים מיוחדים ללקוח הזה<textarea class="cn" rows="3">${e(c.notes || '')}</textarea></label>
        <label class="f">מתגים — תכונות שנדלקות רק אצלו<input class="cf" dir="ltr" value="${e(JSON.stringify(c.flags || {}))}"></label>
        <div class="actions"><button class="small primary csave">שמור</button><span class="small muted">${c.total_count} בקשות בסך הכל</span></div></div>`).join('') || '<div class="empty">עוד אין לקוחות מחוברים.</div>'}</div>`}`;
  $$('.hubreq', el).forEach(x => $('.hsave', x).onclick = async () => { try { await put(`/api/hub/requests/${x.dataset.id}`, { status: $('.hs', x).value, answer: $('.ha', x).value, scope: $('.hs', x).value === 'done_all' ? 'all' : $('.hs', x).value === 'done_client' ? 'client' : null }); toast('נשמר — הלקוח יראה את זה'); } catch (ex) { fail(ex); } });
  $$('[data-cid]', el).forEach(x => $('.csave', x).onclick = async () => { let flags; try { flags = JSON.parse($('.cf', x).value || '{}'); } catch { return toast('המתגים לא בפורמט נכון, למשל {"x":true}', true); }
    try { await put(`/api/hub/clients/${x.dataset.cid}`, { contact: $('.cc', x).value, notes: $('.cn', x).value, flags }); toast('נשמר'); } catch (ex) { fail(ex); } });
}

// ---------- הסדרים עם רשויות ----------
async function pageArrangements(el) {
  const d = await api(C('/arrangements'));
  const act = d.list.filter(a => a.status === 'active'), other = d.list.filter(a => a.status !== 'active');
  const card = (a) => {
    const pct = a.total_debt ? Math.round(a.paid / (a.paid + a.remaining || 1) * 100) : 0;
    return `<div class="card" data-arr="${a.id}"><div class="row between"><div><h2 style="margin:0">${e(a.authority)}${a.office ? ` · <span class="muted">${e(a.office)}</span>` : ''}</h2>
      <div class="small muted">${a.reference ? 'מס׳ ' + e(a.reference) + ' · ' : ''}${a.signed_date ? 'נחתם ' + fmtDate(a.signed_date) + ' · ' : ''}${a.method_label ? e(a.method_label) + ' · ' : ''}${a.contact ? e(a.contact) : ''}</div></div>
      <div class="row">${a.file_name ? `<a class="btn small" target="_blank" href="${C(`/arrangements/${a.id}/file`)}">📄 המסמך</a>` : ''}<button class="small" data-aed="${a.id}">ערוך</button></div></div>
      <div class="row" style="gap:24px;margin:8px 0"><div>חוב <b>${money(a.total_debt)}</b></div><div>שולם <b>${money(a.paid)}</b></div><div>נשאר <b>${money(a.remaining)}</b></div>${a.gap ? `<div class="pill warn">לוח התשלומים ${a.gap > 0 ? 'קטן' : 'גדול'} מהחוב ב־${money(Math.abs(a.gap))}</div>` : ''}
        ${a.next ? `<div>התשלום הבא: <b class="${a.next.due_date < today() ? 'neg' : ''}">${fmtDate(a.next.due_date)} · ${money(a.next.amount)}</b></div>` : `<span class="pill ok">${a.status === 'cancelled' ? 'בוטל' : 'שולם במלואו'}</span>`}</div>
      <div style="height:8px;background:var(--line,#e5e7eb);border-radius:6px"><div style="height:8px;width:${pct}%;background:var(--ok,#16a34a);border-radius:6px"></div></div>
      ${a.conditions ? `<div class="alert warn small" style="margin-top:8px">⚠ ${e(a.conditions)}</div>` : ''}
      <details style="margin-top:8px"><summary>לוח תשלומים (${a.payments.length})</summary><table><tr><th>#</th><th>מועד</th><th>סכום</th><th>מצב</th><th></th></tr>
        ${a.payments.map(p => `<tr><td>${p.n === 0 ? 'מקדמה' : p.n}</td><td>${fmtDate(p.due_date)}</td><td>${money(p.amount)}</td>
          <td>${p.paid_date ? `<span class="pill ok">שולם ${fmtDate(p.paid_date)}</span>` : p.due_date < today() ? '<span class="pill bad">באיחור</span>' : '<span class="pill">פתוח</span>'}</td>
          <td>${p.paid_date ? `<a class="small" data-unpay="${p.id}">בטל סימון</a>` : `<button class="small" data-pay="${p.id}">שולם ✓</button>`}</td></tr>`).join('')}</table></details></div>`;
  };
  el.innerHTML = `<div class="row between"><h1>הסדרים עם רשויות · ${e(company().name)}</h1><button class="primary" id="arradd">+ הסדר חדש</button></div>
    <p class="muted">פריסת חוב מול מע"מ, מס הכנסה, ביטוח לאומי, עירייה ועוד. כל תשלום נכנס לתזרים ולתזכורות בלוח הבקרה.</p>
    ${act.length ? act.map(card).join('') : '<div class="card empty">אין הסדרים פעילים.</div>'}
    ${other.length ? `<details><summary class="muted">הסדרים שהסתיימו (${other.length})</summary>${other.map(card).join('')}</details>` : ''}`;
  $('#arradd').onclick = () => arrangementModal(null, d);
  $$('[data-aed]', el).forEach(b => b.onclick = () => arrangementModal(d.list.find(a => a.id === Number(b.dataset.aed)), d));
  $$('[data-pay]', el).forEach(b => b.onclick = async () => { await post(C(`/arrangement-payments/${b.dataset.pay}/paid`), {}); render(); });
  $$('[data-unpay]', el).forEach(b => b.onclick = async () => { await post(C(`/arrangement-payments/${b.dataset.unpay}/paid`), { paid: false }); render(); });
}
function arrangementModal(a, d) {
  const sh = (x) => x ? (x / 100) : '';
  modal(a ? 'עריכת הסדר' : 'הסדר חדש עם רשות', `
    ${a ? '' : `<div class="alert info small">יש מכתב או צילום של ההסדר? <label class="btn small">📄 העלה ואני אמלא לבד<input type="file" id="arrfile" accept=".pdf,image/*" hidden></label> <span id="arrread" class="muted"></span></div>`}
    <form id="arf" class="form c3">
      <label class="f">רשות<select name="authority">${d.authorities.map(x => `<option ${a && a.authority === x ? 'selected' : ''}>${e(x)}</option>`).join('')}</select></label>
      <label class="f">משרד / סניף<input name="office" value="${e(a?.office || '')}" placeholder='למשל מע"מ פתח תקווה'></label>
      <label class="f">פקיד/ה וטלפון<input name="contact" value="${e(a?.contact || '')}"></label>
      <label class="f">מספר הסדר / תיק<input name="reference" value="${e(a?.reference || '')}"></label>
      <label class="f">תאריך ההסדר<input type="date" name="signed_date" value="${a?.signed_date || today()}"></label>
      <label class="f">אופן תשלום<select name="method"><option value="">—</option>${Object.entries(d.methods).map(([k, l]) => `<option value="${k}" ${a?.method === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="f">סה"כ החוב (₪)<input type="number" step="0.01" name="total_debt" value="${sh(a?.total_debt)}"></label>
      <label class="f">מקדמה (₪)<input type="number" step="0.01" name="down_payment" value="${sh(a?.down_payment)}"></label>
      <label class="f">תאריך המקדמה<input type="date" name="down_date" value="${a?.down_date || ''}"></label>
      <label class="f">מספר תשלומים<input type="number" name="installments" min="0" value="${a?.installments || ''}"></label>
      <label class="f">סכום כל תשלום (₪)<input type="number" step="0.01" name="installment_amount" value="${sh(a?.installment_amount)}" placeholder="ריק = מחלקים את היתרה"></label>
      <label class="f">תאריך התשלום הראשון<input type="date" name="first_date" value="${a?.first_date || ''}"></label>
      <label class="f full">תנאים חשובים (ריבית, מה קורה אם מפספסים תשלום, דוחות שחייבים להגיש)<textarea name="conditions" rows="2">${e(a?.conditions || '')}</textarea></label>
      <label class="f full">הערות<textarea name="notes" rows="2">${e(a?.notes || '')}</textarea></label>
      ${a ? `<label class="f full">מסמך ההסדר (PDF / צילום)<input type="file" name="file" accept=".pdf,image/*"></label>` : ''}
    </form>
    <div class="actions"><button class="primary" id="arsave">שמור</button>${a ? `<button id="ardone">${a.status === 'active' ? 'סמן שהסתיים' : 'החזר לפעיל'}</button><button class="danger" id="ardel">מחק</button>` : ''}<button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      let pending = null;
      const fill = (j) => { const f = $('#arf', m); for (const [k, v] of Object.entries(j || {})) { if (v == null || !f[k]) continue; if (f[k].tagName === 'SELECT' && ![...f[k].options].some(o => (o.value || o.text) === String(v))) continue; f[k].value = v; } };
      if ($('#arrfile', m)) $('#arrfile', m).onchange = async (ev) => {
        pending = ev.target.files[0]; if (!pending) return; $('#arrread', m).textContent = 'קורא את המסמך…';
        const fd = new FormData(); fd.append('file', pending);
        try { const r = await fetch(C('/arrangements/read'), { method: 'POST', body: fd }); const j = await r.json(); if (!r.ok) throw new Error(j.error); fill(j); $('#arrread', m).textContent = '✔ מולא מהמסמך — בדוק את השדות לפני שמירה'; }
        catch (ex) { $('#arrread', m).textContent = (ex.message || 'לא הצלחתי לקרוא') + ' — המסמך יישמר, מלא ידנית'; }
      };
      const upFile = async (id, file) => { if (!file) return; const fd = new FormData(); fd.append('file', file); await fetch(C(`/arrangements/${id}/file`), { method: 'POST', body: fd }); };
      $('#arsave', m).onclick = async () => {
        const f = $('#arf', m); const v = formData(f); delete v.file;
        try { const r = a ? (await put(C(`/arrangements/${a.id}`), v), { id: a.id }) : await post(C('/arrangements'), v);
          await upFile(r.id, pending || (f.file && f.file.files[0])); toast('נשמר — התשלומים נכנסו לתזרים'); close(); render(); } catch (ex) { fail(ex); }
      };
      if ($('#ardone', m)) $('#ardone', m).onclick = async () => { await post(C(`/arrangements/${a.id}/status`), { status: a.status === 'active' ? 'done' : 'active' }); close(); render(); };
      if ($('#ardel', m)) $('#ardel', m).onclick = async () => { if (!confirm('למחוק את ההסדר וכל לוח התשלומים?')) return; await del(C(`/arrangements/${a.id}`)); close(); render(); };
    }
  });
}

// ---------- נכסים והתחייבויות קבועות ----------
async function pageAssets(el) {
  const k = qp('k') || 'vehicle';
  const d = await api(C('/assets'));
  const list = d.list.filter(a => a.kind === k);
  const total = d.list.filter(a => a.active).reduce((s, a) => s + a.monthly, 0);
  const itemRow = (i) => `<tr><td>${i.type === 'payment' ? '💳' : '📅'} ${e(i.title)}</td><td>${i.type === 'payment' ? `${money(i.amount)} · ${i.every_months === 1 ? 'כל חודש' : i.every_months === 12 ? 'פעם בשנה' : i.every_months ? `כל ${i.every_months} חודשים` : 'פעם אחת'}` : ''}</td>
    <td class="${i.days_left != null && i.days_left < 0 ? 'neg' : i.days_left != null && i.days_left <= i.remind_days ? 'warn' : ''}">${i.next_date ? (i.type === 'payment' ? 'הבא: ' : 'עד ') + fmtDate(i.next_date) : '<span class="muted">חסר תאריך</span>'}${i.type === 'expiry' && i.days_left != null ? (i.days_left < 0 ? ' — עבר!' : ` (עוד ${i.days_left} ימים)`) : ''}</td>
    <td>${i.type === 'expiry' ? `<button class="small" data-ren="${i.id}">חודש ✓</button>` : ''}</td></tr>`;
  const card = (a) => {
    const dt = a.details; const facts = [];
    if (a.kind === 'vehicle') { if (dt.plate) facts.push('מ.ר ' + dt.plate); if (dt.license_type) facts.push(d.license[dt.license_type]); if (dt.employee_id) { const emp = d.employees.find(x => x.id === Number(dt.employee_id)); if (emp) facts.push('צמוד ל' + emp.name); } if (dt.leasing) facts.push('ליסינג: ' + dt.leasing); }
    if (a.kind === 'property') { if (dt.address) facts.push(dt.address); if (dt.landlord) facts.push('משכיר: ' + dt.landlord); if (dt.deposit) facts.push('ערבות: ' + dt.deposit); }
    if (a.kind === 'utility' || a.kind === 'insurance' || a.kind === 'subscription') { if (dt.provider) facts.push(dt.provider); if (dt.ref) facts.push('מס׳ ' + dt.ref); }
    return `<div class="card ${a.active ? '' : 'muted'}"><div class="row between"><div><h2 style="margin:0">${e(a.name)}${a.active ? '' : ' (לא פעיל)'}</h2><div class="small muted">${facts.map(e).join(' · ')}${a.contact_name ? ' · ספק: ' + e(a.contact_name) : ''}</div></div>
      <div class="row">${a.monthly ? `<span class="pill">${money(a.monthly)} לחודש</span>` : ''}<button class="small" data-ased="${a.id}">ערוך</button></div></div>
      ${a.alerts.map(x => `<div class="alert ${x.level === 'bad' ? 'bad' : 'warn'} small" style="margin-top:6px">⚠ ${e(x.text)}</div>`).join('')}
      ${a.anomaly ? `<div class="alert warn small" style="margin-top:6px">📈 החשבון האחרון (${fmtDate(a.anomaly.date)}) גבוה ב-${a.anomaly.pct}% מהממוצע: ${money(a.anomaly.last)} מול ${money(a.anomaly.avg)}</div>` : ''}
      ${a.items.length ? `<table style="margin-top:6px">${a.items.map(itemRow).join('')}</table>` : '<div class="small muted">אין תשלומים או מועדים — "ערוך" כדי להוסיף.</div>'}
      ${a.docs.length ? `<details style="margin-top:6px"><summary class="small">📁 חשבונות שתויקו (${a.docs.length})</summary><table>${a.docs.map(x => `<tr><td>${fmtDate(x.date)}</td><td>${e(x.contact_name || '')} ${e(x.number || '')}</td><td>${money(x.total)}</td><td><a class="small" data-vd="${x.id}">פתח</a></td></tr>`).join('')}</table></details>` : ''}</div>`;
  };
  el.innerHTML = `<div class="row between"><h1>נכסים והתחייבויות · ${e(company().name)}</h1><button class="primary" id="asadd">+ ${d.kinds[k].one} חדש</button></div>
    <p class="muted">כל מה שחוזר, מתחדש ונגמר — במקום אחד. תשלומים קבועים נכנסים לתזרים (${money(total)} לחודש בסך הכל), מועדי טסט, ביטוח וחוזים מופיעים בלוח הבקרה לפני שהם פגים, וחשבון ספק שמגיע מתויק לבד לפריט שלו.</p>
    <div class="tabs">${Object.entries(d.kinds).map(([kk, v]) => `<a class="${k === kk ? 'active' : ''}" href="#/assets?k=${kk}">${v.icon} ${v.label} (${d.list.filter(a => a.kind === kk).length})</a>`).join('')}</div>
    ${list.length ? list.map(card).join('') : `<div class="card empty">עוד אין ${d.kinds[k].label}. לחצו "+ ${d.kinds[k].one} חדש".</div>`}`;
  $('#asadd').onclick = () => assetModal({ kind: k, details: {}, items: d.templates[k].map(t => ({ ...t })) }, d);
  $$('[data-ased]', el).forEach(b => b.onclick = () => assetModal(d.list.find(a => a.id === Number(b.dataset.ased)), d));
  $$('[data-vd]', el).forEach(b => b.onclick = () => viewDoc(Number(b.dataset.vd)));
  $$('[data-ren]', el).forEach(b => b.onclick = async () => { const nd = prompt('חודש! מה התאריך הבא? (ריק = עוד שנה)', ''); if (nd === null) return; try { await post(C(`/asset-items/${b.dataset.ren}/renew`), { next_date: nd || undefined }); render(); } catch (ex) { fail(ex); } });
}
async function assetModal(a, d) {
  const dl = await contactsDatalist('supplier'); const contacts = await api(C('/contacts')).catch(() => []);
  const dt = a.details || {}; const k = a.kind;
  const f = (name, label, val, attrs = '') => `<label class="f">${label}<input name="d_${name}" value="${e(val || '')}" ${attrs}></label>`;
  const specific = {
    vehicle: `${f('plate', 'מספר רישוי', dt.plate, 'dir="ltr"')}
      <label class="f">סוג לפי רישיון הרכב<select name="d_license_type"><option value="">—</option>${Object.entries(d.license).map(([kk, l]) => `<option value="${kk}" ${dt.license_type === kk ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="f">צמוד לעובד<select name="d_employee_id"><option value="">— לא צמוד —</option>${d.employees.map(x => `<option value="${x.id}" ${Number(dt.employee_id) === x.id ? 'selected' : ''}>${e(x.name)}${x.car_value ? '' : ' (אין שווי בתלוש!)'}</option>`).join('')}</select></label>
      ${f('model', 'יצרן ודגם', dt.model)}${f('leasing', 'ליסינג / בעלות', dt.leasing, 'placeholder="למשל: בבעלות החברה / ליסינג אלבר"')}`,
    property: `${f('address', 'כתובת', dt.address)}${f('landlord', 'משכיר / בעלים', dt.landlord)}${f('deposit', 'ערבות / ביטחונות', dt.deposit)}${f('arnona_no', 'מספר נכס בארנונה', dt.arnona_no, 'dir="ltr"')}`,
    utility: `${f('provider', 'ספק (חברת החשמל, מי אביבים...)', dt.provider)}${f('ref', 'מספר חוזה / חשבון צרכן', dt.ref, 'dir="ltr"')}${f('site', 'לאיזה נכס', dt.site)}`,
    insurance: `${f('provider', 'חברת ביטוח / גוף מנפיק', dt.provider)}${f('ref', 'מספר פוליסה / רישיון', dt.ref, 'dir="ltr"')}${f('agent', 'סוכן', dt.agent)}`,
    subscription: `${f('provider', 'ספק', dt.provider)}${f('ref', 'מספר לקוח', dt.ref, 'dir="ltr"')}${f('card', 'באיזה כרטיס / חשבון', dt.card)}`,
  }[k];
  const itemRow = (i) => `<tr><td><select name="i_type"><option value="expiry" ${i.type !== 'payment' ? 'selected' : ''}>📅 מועד / תפוגה</option><option value="payment" ${i.type === 'payment' ? 'selected' : ''}>💳 תשלום קבוע</option></select></td>
    <td><input name="i_title" value="${e(i.title || '')}"></td><td><input name="i_amount" type="number" step="0.01" value="${i.amount ? (i.id ? i.amount / 100 : i.amount) : ''}" placeholder="₪" style="width:90px"></td>
    <td><select name="i_every">${[[0, 'פעם אחת'], [1, 'כל חודש'], [2, 'כל חודשיים'], [3, 'כל 3 חודשים'], [6, 'כל חצי שנה'], [12, 'כל שנה']].map(([v, l]) => `<option value="${v}" ${Number(i.every_months || 0) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
    <td><input name="i_next" type="date" value="${i.next_date || ''}"></td><td><input name="i_remind" type="number" value="${i.remind_days || 30}" style="width:60px" title="כמה ימים לפני להזכיר"></td>
    <td><input type="hidden" name="i_id" value="${i.id || ''}"><button type="button" class="small x">×</button></td></tr>`;
  modal(`${d.kinds[k].icon} ${a.id ? 'עריכת' : 'הוספת'} ${d.kinds[k].one}`, `<form id="asf">${dl}<div class="form c3">
      <label class="f">שם<input name="name" required value="${e(a.name || '')}" placeholder="${{ vehicle: 'למשל: טויוטה של אבי', property: 'למשל: המחסן באזור התעשייה', utility: 'למשל: חשמל — המחסן', insurance: 'למשל: ביטוח חבות מעבידים', subscription: 'למשל: Office 365' }[k]}"></label>
      ${specific}
      <label class="f">ספק / חברה (חשבונות ממנו יתויקו לכאן)<select name="contact_id"><option value="">—</option>${contacts.filter(c => c.kind !== 'customer').map(c => `<option value="${c.id}" ${a.contact_id === c.id ? 'selected' : ''}>${e(c.name)}</option>`).join('')}</select></label>
      <label class="f">מילות זיהוי בחשבון (מופרד בפסיק)<input name="match_text" value="${e(a.match_text || '')}" placeholder="למשל: חברת החשמל, 346123"></label>
      ${a.id ? `<label class="chk"><input type="checkbox" name="active" ${a.active ? 'checked' : ''}> פעיל</label>` : ''}
      <label class="f full">הערות<textarea name="notes" rows="2">${e(a.notes || '')}</textarea></label></div>
    <h3 style="margin-top:12px">תשלומים ומועדים</h3><p class="small muted">"מועד" = טסט, ביטוח, סיום חוזה — מופיע בלוח הבקרה לפני שהוא פג. "תשלום קבוע" = נכנס לתזרים.</p>
    <table class="lines"><tr><th>סוג</th><th>מה</th><th>סכום</th><th>כל כמה</th><th>תאריך (הבא)</th><th>להזכיר (ימים)</th><th></th></tr><tbody id="asitems">${(a.items || []).map(itemRow).join('')}</tbody></table>
    <button type="button" class="small" id="asaddi">+ שורה</button></form>
    <div class="actions"><button class="primary" id="assave">שמור</button>${a.id ? '<button class="danger" id="asdel">מחק</button>' : ''}<button data-close>ביטול</button></div>`, {
    wide: true, onOpen: (m, close) => {
      const bindX = () => $$('#asitems .x', m).forEach(b => b.onclick = () => b.closest('tr').remove()); bindX();
      $('#asaddi', m).onclick = () => { $('#asitems', m).insertAdjacentHTML('beforeend', itemRow({ type: 'expiry' })); bindX(); };
      $('#assave', m).onclick = async () => {
        const fm = $('#asf', m); if (!fm.reportValidity()) return;
        const details = {}; $$('[name^=d_]', fm).forEach(x => { if (x.value) details[x.name.slice(2)] = x.value; });
        const items = $$('#asitems tr', m).map(tr => ({ id: $('[name=i_id]', tr).value || null, type: $('[name=i_type]', tr).value, title: $('[name=i_title]', tr).value, amount: $('[name=i_amount]', tr).value, every_months: $('[name=i_every]', tr).value, next_date: $('[name=i_next]', tr).value, remind_days: $('[name=i_remind]', tr).value }));
        const body = { kind: k, name: fm.name.value, details, contact_id: fm.contact_id.value || null, match_text: fm.match_text.value, notes: fm.notes.value, active: fm.active ? fm.active.checked : true, items };
        try { if (a.id) await put(C(`/assets/${a.id}`), body); else await post(C('/assets'), body); toast('נשמר'); close(); render(); } catch (ex) { fail(ex); }
      };
      if ($('#asdel', m)) $('#asdel', m).onclick = async () => { if (!confirm('למחוק? (החשבונות עצמם לא נמחקים)')) return; await del(C(`/assets/${a.id}`)); close(); render(); };
    }
  });
}
