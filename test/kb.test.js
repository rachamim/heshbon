// מאגר המס — חלוקה לסעיפים, חיפוש, ותשובה עם מקורות (ויקיטקסט ומודל מדומים)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const DB = require('../src/db');
const KB = require('../src/kb');

const VAT = fs.readFileSync(path.join(__dirname, 'fixtures', 'vat-wikitext.txt'), 'utf8');

function fakeWikisource() {
  global.fetch = async (url) => {
    const u = new URL(url);
    if (u.host !== 'he.wikisource.org') throw new Error('לא צפוי ' + url);
    const page = u.searchParams.get('page');
    if (page === 'חוק מס ערך מוסף') return { ok: true, status: 200, json: async () => ({ parse: { title: page, wikitext: VAT } }) };
    if (u.searchParams.get('list') === 'search') return { ok: true, status: 200, json: async () => ({ query: { search: [] } }) };
    return { ok: true, status: 200, json: async () => ({ error: { code: 'missingtitle', info: 'missing' } }) };
  };
}

test('מאגר המס: חוק נקלט לפי סעיפים, עם קישור לסעיף ועם הפרק', async () => {
  const s = KB.splitSections(VAT, 'חוק מס ערך מוסף');
  assert.ok(s.length > 12);
  const s2 = s.find(x => x.ref === 'סעיף 2');
  assert.match(s2.heading, /הטלת מס ערך מוסף ושיעורו/); assert.match(s2.heading, /פרק ב/);
  assert.match(s2.text, /18%/); assert.ok(!/\{\{|\}\}/.test(s2.text), 'בלי תבניות ויקי');
  assert.match(decodeURIComponent(s2.url), /חוק_מס_ערך_מוסף#סעיף_2$/);
  assert.ok(s.filter(x => x.ref === 'סעיף 1').length > 1, 'סעיף ההגדרות הארוך מחולק לחלקים');
});

test('מאגר המס: קליטה, חיפוש בעברית עם תחיליות וגרשיים, ורענון בלי שינוי', async () => {
  const db = DB.open(':memory:'); KB.ensure(db); fakeWikisource();
  const r = await KB.ingestLaw(db, { title: 'חוק מס ערך מוסף', area: 'מע"מ' });
  assert.ok(r.chunks > 12);
  const hit = KB.search(db, 'מה שיעור המע״מ על עסקה בישראל', 5);
  assert.ok(hit.slice(0, 3).some(h => h.ref === 'סעיף 2'), 'סעיף 2 בשלוש הראשונות');
  const hit2 = KB.search(db, 'מע"מ על דברי אמנות ונכסים משומשים', 5);
  assert.ok(hit2.slice(0, 3).some(h => h.ref === 'סעיף 5'));
  const again = await KB.ingestLaw(db, { title: 'חוק מס ערך מוסף' });
  assert.ok(again.unchanged, 'בלי שינוי — לא נכתב מחדש');
  const miss = await KB.ingestLaw(db, { title: 'חוק שלא קיים' });
  assert.ok(miss.error); assert.strictEqual(KB.docs(db).find(d => d.title === 'חוק שלא קיים').status, 'error');
});

test('מאגר המס: תשובה רק מהמקורות, עם מספרי מקור, ונשמרת בהיסטוריה', async () => {
  const db = DB.open(':memory:'); KB.ensure(db); fakeWikisource();
  await KB.ingestLaw(db, { title: 'חוק מס ערך מוסף', area: 'מע"מ' });
  const prompts = [];
  const AI = { enabled: () => true, ask: async (p) => { prompts.push(p); return prompts.length === 1 ? 'שיעור מס ערך מוסף עסקה' : 'שיעור המע״מ נקבע בצו של שר האוצר, וכיום הוא 18% [1].\n\nמידע כללי מתוך החקיקה, לא ייעוץ מס.'; } };
  const r = await KB.ask(db, AI, 'כמה מע"מ משלמים?', { user: 'קובי' });
  assert.match(prompts[1], /רק\*\* על סמך קטעי המקור/); assert.match(prompts[1], /\[1\] חוק מס ערך מוסף — סעיף 2/);
  assert.ok(r.sources.find(s => s.n === 1 && s.used && /סעיף 2/.test(s.heading)));
  const q = db.prepare('SELECT * FROM kb_questions').get();
  assert.strictEqual(q.ok, 1); assert.strictEqual(q.user_name, 'קובי');
  await assert.rejects(KB.ask(db, { enabled: () => false }, 'שאלה ארוכה'), /מפתח AI/);
});

test('מאגר המס: מסמך PDF/דף — שורה עברית הפוכה מתוקנת; דף אינטרנט נקלט', async () => {
  assert.strictEqual(KB.fixRtlLine('םיסמה תושר לש רזוח'), 'חוזר של רשות המסים');
  assert.strictEqual(KB.fixRtlLine('חוזר של רשות המסים'), 'חוזר של רשות המסים');
  const db = DB.open(':memory:'); KB.ensure(db);
  const html = `<html><head><title>הוראת ביצוע 1/2026</title><script>x()</script></head><body><h1>הוראת ביצוע</h1><p>${'מספר הקצאה נדרש לחשבונית מס מעל 5,000 ש"ח לפני מע"מ. '.repeat(5)}</p></body></html>`;
  const r = await KB.ingestBuffer(db, { title: 'הוראת ביצוע 1/2026', url: 'https://www.gov.il/x', buf: Buffer.from(html), mime: 'text/html' });
  assert.ok(r.chunks >= 1);
  const h = KB.search(db, 'מספר הקצאה לחשבונית', 3);
  assert.strictEqual(h[0].title, 'הוראת ביצוע 1/2026'); assert.ok(!/x\(\)/.test(h[0].text), 'בלי סקריפטים');
});
