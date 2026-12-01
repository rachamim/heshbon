// משק בית, כרטיסים חוצי ישויות, דוח רבעוני, מרכז תשלומים, "כל שקל"
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../src/db');
const L = require('../src/ledger');
const D = require('../src/documents');
const B = require('../src/bank');
const R = require('../src/related');
const C = require('../src/cards');
const HH = require('../src/household');
const BL = require('../src/bills');
const IN = require('../src/inbox');
const OPT = require('../src/optimize');

function setup() {
  const db = DB.open(':memory:');
  const co = L.createCompany(db, { name: 'דמרי מתכות בע"מ', vat_id: '515974020' });
  const home = L.createCompany(db, { name: 'רמי ומשפחה', entity_type: 'household' });
  return { db, co, home };
}

test('משק בית: בלי מע"מ, חשבונות זיכוי, בעל בית', () => {
  const { db, home } = setup();
  const c = db.prepare('SELECT * FROM companies WHERE id = ?').get(home);
  assert.equal(c.entity_type, 'household');
  assert.ok(c.owner_party_id);
  assert.equal(db.prepare('SELECT name FROM parties WHERE id = ?').get(c.owner_party_id).name, 'רמי');
  assert.ok(L.accountByCode(db, home, '7500'));
  // חשבונית ספק במשק בית: כל הסכום הוצאה, בלי מע"מ תשומות
  const don = L.accountByCode(db, home, '7500').id;
  D.createDocument(db, home, { kind: 'purchase_invoice', date: '2025-05-01', contact_name: 'עמותה', total: 1000, account_id: don });
  const r = HH.refundYear(db, home, 2025);
  const d = r.items.find(i => i.key === 'donation');
  assert.equal(d.amount, 100000); assert.equal(d.credit, 35000);
  assert.throws(() => D.createDocument(db, home, { kind: 'sale_invoice', date: '2025-05-01', contact_name: 'x', total: 10 }), /משק בית/);
});

test('תרומה מתחת למינימום 2026 — אין זיכוי', () => {
  const { db, home } = setup();
  D.createDocument(db, home, { kind: 'purchase_invoice', date: '2026-03-01', contact_name: 'עמותה', total: 150, account_id: L.accountByCode(db, home, '7500').id });
  const d = HH.refundYear(db, home, 2026).items.find(i => i.key === 'donation');
  assert.equal(d.credit, 0); assert.ok(d.warn);
});

test('כרטיס פרטי שילם הוצאה של החברה ← החברה חייבת לרמי; ובפירוט הכרטיס — הצעה אוטומטית', () => {
  const { db, co, home } = setup();
  C.save(db, { last4: '1234', company_id: home, label: 'ויזה פרטי' });
  const doc = D.createDocument(db, co, { kind: 'purchase_invoice', date: '2026-10-05', contact_name: 'ספק', total: 1170, account_id: L.accountByCode(db, co, '7070').id });
  const x = C.onDocument(db, doc.id, { last4: '1234' });
  assert.ok(x);
  assert.equal(db.prepare('SELECT status FROM documents WHERE id = ?').get(doc.id).status, 'paid');
  const m = R.matrix(db);
  const rami = m.people.find(p => p.name === 'רמי');
  assert.equal(rami.owedToHim, 117000);
  // פירוט הכרטיס של משק הבית
  const ccAcc = L.accountByRole(db, home, 'credit_card').id;
  const ba = Number(db.prepare(`INSERT INTO bank_accounts(company_id, kind, name, account_id) VALUES (?, 'credit_card', 'ויזה', ?)`).run(home, ccAcc).lastInsertRowid);
  B.importStatement(db, ba, { rows: [{ date: '2026-10-06', amount: -117000, description: 'ספק', reference: '' }] });
  const t = B.listTxns(db, home, { status: 'new' })[0];
  assert.equal(t.suggestion.type, 'cross');
  B.postTxn(db, home, t.id, { account_id: t.suggestion.account_id, cross_id: t.suggestion.cross_id });
  assert.ok(db.prepare('SELECT entry_payer FROM cross_payments').get().entry_payer);
  const m2 = R.matrix(db);
  assert.equal(m2.mismatches.length, 0, JSON.stringify(m2.mismatches));
});

test('כרטיס החברה שילם הוצאה פרטית ← רמי חייב לחברה, אזהרת 3(ט)', () => {
  const { db, co, home } = setup();
  C.save(db, { last4: '9999', company_id: co });
  const doc = D.createDocument(db, home, { kind: 'purchase_invoice', date: '2026-11-01', contact_name: 'מסעדה', total: 500, account_id: L.accountByCode(db, home, '7620').id });
  C.onDocument(db, doc.id, { last4: '9999' });
  // צד החברה: חיוב בכרטיס החברה
  const ba = Number(db.prepare(`INSERT INTO bank_accounts(company_id, kind, name, account_id) VALUES (?, 'credit_card', 'כרטיס חברה', ?)`).run(co, L.accountByRole(db, co, 'credit_card').id).lastInsertRowid);
  B.importStatement(db, ba, { rows: [{ date: '2026-11-02', amount: -50000, description: 'מסעדה', reference: '' }] });
  const t = B.listTxns(db, co, { status: 'new' })[0];
  assert.equal(t.suggestion.type, 'cross');
  B.autoPost(db, co);
  const rami = R.matrix(db).people.find(p => p.name === 'רמי');
  assert.equal(rami.heOwes, 50000);
  assert.ok(R.taxChecks(db, 2026).some(c => c.type === '3t'));
  const q = R.quarterReport(db, { to: '2026-12-31' });
  assert.equal(q.label, 'רבעון 4/2026'); assert.equal(q.cross.length, 1);
  assert.match(R.quarterHtml(db, { to: '2026-12-31' }), /מי חייב למי/);
});

test('אותן 4 ספרות אצל שתי ישויות — לא מנחשים', () => {
  const { db, co, home } = setup();
  C.save(db, { last4: '5555', company_id: co }); C.save(db, { last4: '5555', company_id: home });
  assert.equal(C.byLast4(db, '5555'), null);
});

test('קליטה: לשוניות לפי ישות, שיוך משק בית לפי ת.ז, חשבון לתשלום', () => {
  const { db, co, home } = setup();
  db.prepare('UPDATE parties SET id_number = ? WHERE id = (SELECT owner_party_id FROM companies WHERE id = ?)').run('029450814', home);
  assert.equal(IN.guessCompany(db, { buyer_tax_id: '029450814' }), home);
  assert.equal(IN.guessCompany(db, { buyer_tax_id: '515974020' }), co);
  db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, sha1, status) VALUES (?, 'upload', 'a', 'a', 'new'), (NULL, 'upload', 'b', 'b', 'new'), (?, 'upload', 'c', 'c', 'new')`).run(co, home);
  const cnt = IN.counts(db);
  assert.equal(cnt.byEntity[co], 1); assert.equal(cnt.byEntity.none, 1); assert.equal(cnt.byEntity[home], 1);
  assert.equal(IN.list(db, { entity: 'none' }).length, 1);
  assert.equal(IN.list(db, { entity: String(home) }).length, 1);
  const b = BL.fromInbox(db, { id: 3, company_id: home }, { doc_type: 'bill', supplier_name: 'חברת החשמל', bill_kind: 'electricity', total: 412.5, due_date: '2026-12-20', pay_ref: '123456' });
  assert.ok(b.id);
  assert.equal(BL.fromInbox(db, { id: 3, company_id: home }, { doc_type: 'bill' }), null); // לא פעמיים
  const l = BL.list(db, {});
  assert.equal(l[0].amount, 41250); assert.match(l[0].pay_url, /iec\.co\.il/);
  BL.save(db, { payee: 'עיריית אופקים', kind: 'arnona', amount: 900, pay_url: 'https://example.org/pay' });
  assert.equal(BL.urlFor(db, 'עיריית אופקים', 'arnona'), 'https://example.org/pay');
  BL.setStatus(db, b.id, 'paid');
  assert.equal(BL.list(db, {}).length, 1);
});

test('כל שקל: חשבונית בלי הקצאה, שנה נסגרת להחזר', () => {
  const { db, co, home } = setup();
  const big = D.createDocument(db, co, { kind: 'purchase_invoice', date: '2026-07-01', contact_name: 'ספק גדול', total: 11800, account_id: L.accountByCode(db, co, '7070').id });
  const vat = db.prepare('SELECT vat FROM documents WHERE id = ?').get(big.id).vat;
  D.createDocument(db, home, { kind: 'purchase_invoice', date: '2020-06-01', contact_name: 'ביטוח', total: 2000, account_id: L.accountByCode(db, home, '7510').id });
  const s = OPT.scan(db, { now: '2026-12-01' });
  assert.ok(s.items.find(i => i.kind === 'allocation' && i.amount === vat));
  const dl = s.items.find(i => i.kind === 'deadline');
  assert.ok(dl && dl.urgent && dl.amount === 50000, JSON.stringify(dl));
});

test('קליטה: שם באנגלית לפי מילות זיהוי של בעל הבית, ושיוך מחדש', () => {
  const { db, home } = setup();
  db.prepare(`UPDATE parties SET hints = 'Rami Damri, רחמים דמרי' WHERE id = (SELECT owner_party_id FROM companies WHERE id = ?)`).run(home);
  db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, sha1, status, extracted) VALUES (NULL, 'email', 'r', 'r', 'new', ?)`).run(JSON.stringify({ buyer_name: 'Rami Damri', total: 96.78 }));
  assert.equal(IN.reguess(db), 1);
  assert.equal(IN.counts(db).byEntity[home], 1);
});

test('משק בית: מתחבר לבעל מניות קיים במקום ליצור כפול', () => {
  const db = DB.open(':memory:');
  db.prepare(`INSERT INTO parties(name, kind, hints) VALUES ('רמי (רחמים) דמרי', 'person', 'רמי דמרי')`).run();
  const home = L.createCompany(db, { name: 'רמי ומשפחה', entity_type: 'household' });
  assert.equal(db.prepare(`SELECT COUNT(*) n FROM parties WHERE kind = 'person'`).get().n, 1);
  assert.equal(db.prepare('SELECT p.name FROM companies c JOIN parties p ON p.id = c.owner_party_id WHERE c.id = ?').get(home).name, 'רמי (רחמים) דמרי');
});

test('קליטה: שם חברה באנגלית לפי מילות הזיהוי שלה', () => {
  const { db, co } = setup();
  R.ensureCompanyParties(db);
  db.prepare(`UPDATE parties SET hints = 'smarti aar ltd, סמארטי' WHERE kind = 'company' AND company_id = ?`).run(co);
  assert.equal(IN.guessCompany(db, { buyer_name: 'Smarti AAR LTD.' }), co);
});

test('כרטיסים: זיהוי אוטומטי מפירוטי אשראי ומחשבוניות', () => {
  const { db, co, home } = setup();
  db.prepare(`INSERT INTO bank_accounts(company_id, kind, name, number, account_id) VALUES (?, 'credit_card', 'ויזה עסקי', '4580-****-****-7788', ?)`).run(co, L.accountByRole(db, co, 'credit_card').id);
  db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, sha1, status, extracted) VALUES (?, 'email', 'x1', 'x1', 'done', ?), (?, 'email', 'x2', 'x2', 'done', ?)`).run(home, JSON.stringify({ card_last4: '1111' }), home, JSON.stringify({ card_last4: '1111' }));
  const d = C.detect(db);
  assert.ok(d.find(x => x.last4 === '7788' && x.company_id === co && x.sure));
  assert.ok(d.find(x => x.last4 === '1111' && x.company_id === home));
  C.save(db, { last4: '7788', company_id: co });
  assert.ok(!C.detect(db).find(x => x.last4 === '7788'));
});

test('כרטיסים: ארנק דיגיטלי — מספר נוסף לאותה ישות מזוהה בתשלום', () => {
  const { db, co, home } = setup();
  C.save(db, { last4: '1111', company_id: home }); C.save(db, { last4: '9876', company_id: home, label: 'ארנק דיגיטלי' });
  const doc = D.createDocument(db, co, { kind: 'purchase_invoice', date: '2026-10-05', contact_name: 'ספק', total: 100, account_id: L.accountByCode(db, co, '7070').id });
  assert.ok(C.onDocument(db, doc.id, { last4: ['5555', '9876'] }));
  db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, sha1, status, extracted) VALUES (?, 'email', 'w', 'w', 'done', ?)`).run(co, JSON.stringify({ card_last4: '4444', card_last4_alt: '3333', card_wallet: true }));
  const d = C.detect(db);
  assert.ok(d.find(x => x.last4 === '4444' && x.wallet)); assert.ok(d.find(x => x.last4 === '3333'));
});

test('כרטיסים: קריאה חוזרת משנה רק את מספר הכרטיס', async () => {
  const { db, co } = setup();
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rr-')); fs.writeFileSync(path.join(dir, 'f.pdf'), 'x');
  db.prepare(`INSERT INTO inbox_items(company_id, source, file_name, mime, sha1, status, kind, extracted) VALUES (?, 'email', 'f.pdf', 'application/pdf', 'f', 'done', 'purchase_invoice', ?)`).run(co, JSON.stringify({ supplier_name: 'ספק', total: 50 }));
  const AI = { extractInvoice: async () => ({ supplier_name: 'אחר', total: 999, doc_type: 'other', card_last4: '****1234', card_wallet: 'true' }) };
  await C.rereadCards(db, dir, AI);
  while (C.job.running) await new Promise(r => setTimeout(r, 10));
  const it = db.prepare('SELECT * FROM inbox_items').get();
  const ex = JSON.parse(it.extracted);
  assert.equal(ex.supplier_name, 'ספק'); assert.equal(ex.total, 50); assert.equal(ex.card_last4, '1234'); assert.equal(ex.card_wallet, true);
  assert.equal(it.status, 'done'); assert.equal(C.job.found, 1);
});
