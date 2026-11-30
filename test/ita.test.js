// חשבוניות ישראל — מול רשות מסים מדומה (בלי רשת)
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../src/db');
const L = require('../src/ledger');
const D = require('../src/documents');
const ITA = require('../src/ita');

process.env.ITA_CLIENT_ID = 'cid'; process.env.ITA_CLIENT_SECRET = 'sec';

function fakeITA({ approve = true, code = 460 } = {}) {
  const calls = [];
  global.fetch = async (url, opt = {}) => {
    const body = opt.body && typeof opt.body === 'string' && opt.body.startsWith('{') ? JSON.parse(opt.body) : String(opt.body || '');
    calls.push({ url: String(url), headers: opt.headers, body });
    const json = (o, status = 200) => ({ ok: status < 400, status, json: async () => o });
    if (/oauth2\/token/.test(url)) {
      const p = new URLSearchParams(opt.body);
      assert.match(opt.headers.Authorization, /^Basic /);
      return json({ access_token: 'AT-' + p.get('grant_type'), refresh_token: 'RT2', expires_in: 3600 });
    }
    if (/Invoices\/v2\/Approval/.test(url)) {
      assert.strictEqual(opt.headers.Authorization.startsWith('Bearer AT'), true);
      return approve ? json({ status: 200, message: 'Invoice approved', confirmation_number: '20260000123456789', approved: true })
        : json({ status: 200, message: { errors: [{ code, message: 'Invoice not approved', param: 'vat_number', location: 'approval' }] }, confirmation_number: '0', approved: false });
    }
    throw new Error('לא צפוי ' + url);
  };
  return calls;
}

function setup() {
  const db = DB.open(':memory:'); ITA.ensure(db);
  const cid = L.createCompany(db, { name: 'דמרי בע"מ', vat_id: '515974020', address: 'הרצל 1', start_date: '2026-01-01' });
  return { db, cid };
}
async function connect(db, cid) {
  const url = new URL(ITA.startUrl(cid, 'https://heshbon.kolmus-ai.com', { name: 'רמי' }));
  assert.strictEqual(url.searchParams.get('redirect_uri'), 'https://heshbon.kolmus-ai.com/oauth/ita/callback');
  assert.strictEqual(url.searchParams.get('response_type'), 'code');
  await ITA.callback(db, { code: 'C1', state: url.searchParams.get('state') });
}
const sale = (db, cid, o = {}) => D.createDocument(db, cid, { kind: 'sale_invoice', date: '2026-11-25', contact_name: 'פסגות הרבי', contact_tax_id: '513456780', net: 12000, ...o });

test('חשבוניות ישראל: חשבונית מעל 5,000 ללקוח עוסק — מתקבל מספר הקצאה ונשמר (9 ספרות ימניות)', async () => {
  const { db, cid } = setup(); const calls = fakeITA();
  assert.strictEqual(ITA.status(db, cid).connected, false);
  await connect(db, cid);
  const st = ITA.status(db, cid);
  assert.strictEqual(st.connected, true); assert.ok(st.days_left >= 89); assert.ok(!('access_token' in st), 'הטוקן לא חוזר למסך');
  const r = sale(db, cid);
  const a = await ITA.request(db, r.id, { user: 'רמי' });
  assert.strictEqual(a.allocation, '123456789');
  const d = db.prepare('SELECT * FROM documents WHERE id = ?').get(r.id);
  assert.strictEqual(d.allocation_number, '123456789'); assert.strictEqual(d.alloc_raw, '20260000123456789');
  const req = calls.find(c => /Approval/.test(c.url)).body;
  assert.strictEqual(req.invoice_type, 305); assert.strictEqual(req.vat_number, 515974020); assert.strictEqual(req.customer_vat_number, 513456780);
  assert.strictEqual(req.payment_amount, 12000); assert.strictEqual(req.vat_amount, d.vat / 100); assert.strictEqual(req.payment_amount_including_vat, d.total / 100);
  assert.strictEqual(req.invoice_date, '2026-11-25'); assert.strictEqual(req.invoice_reference_number, d.number); assert.strictEqual(req.user_name, 'רמי');
  assert.ok(req.invoice_id && req.accounting_software_number);
  // בקשה חוזרת לא שולחת שוב
  const n = calls.length; await ITA.request(db, r.id); assert.strictEqual(calls.length, n);
});

test('חשבוניות ישראל: לא מבקשים כשלא צריך — מתחת לסף, בלי ח.פ לקוח, זיכוי, לא מחובר', async () => {
  const { db, cid } = setup(); const calls = fakeITA();
  const below = sale(db, cid, { net: 5000 });
  assert.ok((await ITA.request(db, below.id)).skipped, 'בדיוק 5,000 — לא מעל הסף');
  const noId = sale(db, cid, { contact_tax_id: '' });
  assert.ok((await ITA.request(db, noId.id)).skipped);
  const before = sale(db, cid, { date: '2026-05-20', net: 8000 });
  assert.strictEqual(ITA.eligible(db.prepare('SELECT * FROM documents WHERE id = ?').get(before.id)), false, 'במאי 2026 הסף היה 10,000');
  const ok = sale(db, cid);
  assert.ok((await ITA.request(db, ok.id)).skipped, 'לא מחובר — לא פונים');
  assert.strictEqual(calls.length, 0);
});

test('חשבוניות ישראל: סירוב נרשם עם הסבר בעברית, וניסיון חוזר מצליח', async () => {
  const { db, cid } = setup(); fakeITA({ approve: false, code: 431 });
  await connect(db, cid);
  const r = sale(db, cid);
  const a = await ITA.request(db, r.id);
  assert.match(a.error, /מספר העוסק של הלקוח שגוי/);
  assert.strictEqual(db.prepare('SELECT alloc_status FROM documents WHERE id = ?').get(r.id).alloc_status, 'error');
  fakeITA();
  db.prepare(`UPDATE documents SET alloc_at = datetime('now', '-2 hours') WHERE id = ?`).run(r.id);
  db.prepare(`UPDATE documents SET date = ? WHERE id = ?`).run(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()), r.id);
  const rp = await ITA.retryPending(db);
  assert.strictEqual(rp.ok, 1);
  assert.ok(db.prepare('SELECT allocation_number FROM documents WHERE id = ?').get(r.id).allocation_number);
});

test('חשבוניות ישראל: טוקן שפג מתחדש לבד; ניתוק', async () => {
  const { db, cid } = setup(); const calls = fakeITA();
  await connect(db, cid);
  const SEC = require('../src/secure');
  const raw = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(`ita_${cid}`).value;
  assert.ok(SEC.isEnc(raw) && !raw.includes('RT2') && !raw.includes('AT-'), 'ההרשאה שמורה מוצפנת');
  const s = SEC.decJson(raw);
  s.exp = 0; db.prepare(`UPDATE settings SET value = ? WHERE key = ?`).run(SEC.encJson(s), `ita_${cid}`);
  const r = sale(db, cid);
  assert.ok((await ITA.request(db, r.id)).allocation);
  assert.ok(calls.some(c => /oauth2\/token/.test(c.url) && /grant_type=refresh_token/.test(c.body)), 'חידוש עם refresh_token');
  ITA.disconnect(db, cid); assert.strictEqual(ITA.status(db, cid).connected, false);
});
