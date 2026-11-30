// מאגר המס ו"שאל שאלת מס": חקיקה ומסמכים רשמיים, חיפוש מלא (FTS5), ותשובה רק מתוך המקורות — עם מספר מקור לכל טענה.
const crypto = require('crypto');
const SRC = require('./kb-sources');

const UA = 'KolmusHeshbon/1.0 (https://heshbon.kolmus-ai.com; tax knowledge base)';
const WS = 'https://he.wikisource.org';
const CHUNK = 3000;

function ensure(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS kb_docs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, area TEXT, url TEXT, source_key TEXT UNIQUE,
      hash TEXT, status TEXT DEFAULT 'new', error TEXT, chunks INTEGER DEFAULT 0, fetched_at TEXT, added_by TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS kb_chunks (id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES kb_docs(id) ON DELETE CASCADE, ord INTEGER, ref TEXT, heading TEXT, text TEXT NOT NULL, url TEXT);
    CREATE INDEX IF NOT EXISTS ix_kb_chunks_doc ON kb_chunks(doc_id);
    CREATE TABLE IF NOT EXISTS kb_questions (id INTEGER PRIMARY KEY, user_name TEXT, question TEXT, answer TEXT, sources TEXT, ok INTEGER, at TEXT DEFAULT (datetime('now')));
  `);
  for (const c of ['sec_title TEXT', 'chapter TEXT']) { try { db.exec(`ALTER TABLE kb_chunks ADD COLUMN ${c}`); } catch { } }
  // אינדקס v2: כותרת הסעיף לבד (משקל גבוה), הפרק לבד (משקל נמוך) — אחרת כל סעיפי הפרק "תואמים" לכותרת הפרק
  const cols = db.prepare(`SELECT name FROM pragma_table_info('kb_fts')`).all().map(r => r.name);
  if (cols.length && !cols.includes('chapter')) { db.exec('DROP TABLE kb_fts'); db.exec(`UPDATE kb_docs SET hash = NULL, chunks = 0, status = 'new'`); }
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(title, heading, chapter, body, tokenize = 'unicode61 remove_diacritics 2')`);
}

// נרמול לחיפוש: בלי ניקוד, בלי גרשיים (מע"מ = מע״מ = מעמ), אותיות סופיות כרגילות לא נדרש (unicode61 משאיר אותן)
const norm = (s) => String(s || '').replace(/[֑-ׇ]/g, '').replace(/[״"׳'`]/g, '').replace(/[–—־]/g, ' ');

// ---------- ויקיטקסט של ספר החוקים הפתוח ----------
function cleanWiki(w) {
  let s = String(w);
  s = s.replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const tpl = (body) => {
    const parts = body.split('|'); const name = parts[0].trim(); const args = parts.slice(1);
    const pos = args.filter(a => !/^[^=\s]+=/.test(a));
    if (/^ח:(חיצוני|פנימי)$/.test(name)) return pos[1] ?? pos[0] ?? '';
    if (/^ח:ת+$/.test(name)) return `\n${pos[0] ? pos[0] + ' ' : ''}`;
    if (name === 'ח:הערה') return pos.length ? ` (${pos.join(' ')})` : '';
    if (/^ח:קטע\d$/.test(name)) return `\n\n${pos[1] || pos[0] || ''}\n`;
    if (name === 'ח:מפריד') return '\n';
    return '';
  };
  for (let i = 0; i < 20 && /\{\{[^{}]*\}\}/.test(s); i++) s = s.replace(/\{\{([^{}]*)\}\}/g, (_, b) => tpl(b));
  s = s.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/'''?/g, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
  return s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

// כל המופעים של תבנית בשם נתון, עם פרמטרים ברמה העליונה (תבניות מקוננות נשמרות בתוך הפרמטר)
function templates(w, name) {
  const out = []; const open = '{{' + name + '|'; let i = 0;
  while ((i = w.indexOf(open, i)) >= 0) {
    let depth = 0, j = i, args = [], cur = '';
    for (; j < w.length; j++) {
      if (w.startsWith('{{', j)) { depth++; if (depth > 1) cur += '{{'; j++; continue; }
      if (w.startsWith('}}', j)) { depth--; if (depth === 0) { args.push(cur); j += 2; break; } cur += '}}'; j++; continue; }
      if (w[j] === '|' && depth === 1) { args.push(cur); cur = ''; continue; }
      if (depth >= 1) cur += w[j];
    }
    out.push({ at: i, end: j, args: args.slice(1) });
    i = j;
  }
  return out;
}

// מחלקים לסעיפים לפי {{ח:סעיף|מספר|כותרת|...}}, וזוכרים את הפרק (ח:קטע) שמעליהם
function splitSections(wikitext, pageTitle) {
  const out = [];
  const marks = templates(wikitext, 'ח:סעיף').map(t => ({ at: t.at, end: t.end, num: (t.args[0] || '').trim(), title: (t.args[1] || '').trim() }));
  let chapter = '';
  const chapters = [...templates(wikitext, 'ח:קטע1'), ...templates(wikitext, 'ח:קטע2')].sort((a, b) => a.at - b.at).map(t => ({ at: t.at, title: cleanWiki(t.args[1] || t.args[0] || '') }));
  for (let i = 0; i < marks.length; i++) {
    const k = marks[i]; const body = wikitext.slice(k.end, i + 1 < marks.length ? marks[i + 1].at : wikitext.length);
    for (const c of chapters) if (c.at < k.at) chapter = c.title;
    const text = cleanWiki(body.replace(/\{\{ח:קטע\d[^}]*\}\}/g, '')).trim();
    if (!text) continue;
    const anchor = `סעיף ${k.num}`;
    const heading = `${anchor}${k.title ? ' – ' + cleanWiki(k.title) : ''}${chapter ? ` (${chapter})` : ''}`;
    const url = `${WS}/wiki/${encodeURIComponent(pageTitle.replace(/ /g, '_'))}#${encodeURIComponent(anchor.replace(/ /g, '_'))}`;
    // סעיף ארוך (כמו "הגדרות") — מחלקים לחלקים, כדי שהחיפוש יצביע על החלק הנכון
    const parts = text.length > CHUNK * 1.5 ? chunkText(text, '').map(c => c.text) : [text];
    const secTitle = k.title ? cleanWiki(k.title) : '';
    parts.forEach((t, j) => out.push({ ref: anchor, heading: parts.length > 1 ? `${heading} · חלק ${j + 1}` : heading, sec_title: `${anchor} ${secTitle}`, chapter, text: t, url }));
  }
  return out;
}

async function wsFetch(params) {
  const r = await fetch(`${WS}/w/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', ...params })}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) })
    .catch(e => { throw new Error(e.name === 'TimeoutError' ? 'ויקיטקסט לא ענה בזמן' : 'אין חיבור לוויקיטקסט (בעיית רשת)'); });
  if (!r.ok) throw new Error(`ויקיטקסט החזיר ${r.status}`);
  return r.json();
}
async function fetchLaw(title) {
  let j = await wsFetch({ action: 'parse', page: title, prop: 'wikitext', redirects: '1' });
  if (j.error && j.error.code === 'missingtitle') {
    const s = await wsFetch({ action: 'query', list: 'search', srsearch: title, srnamespace: '0', srlimit: '1' });
    const hit = s.query?.search?.[0]?.title; if (!hit) throw new Error('הדף לא נמצא בספר החוקים הפתוח');
    j = await wsFetch({ action: 'parse', page: hit, prop: 'wikitext', redirects: '1' });
  }
  if (j.error) throw new Error(j.error.info || j.error.code);
  return { title: j.parse.title, wikitext: j.parse.wikitext };
}

// ---------- מסמך כללי (PDF / דף אינטרנט) ----------
// PDF עברי לפעמים יוצא הפוך (סדר ויזואלי). מזהים לפי אותיות סופיות בתחילת מילה והופכים את השורה.
function fixRtlLine(line) {
  const words = line.match(/[א-ת]{2,}/g) || []; if (words.length < 2) return line;
  const finals = /[םןץףך]/;
  const atStart = words.filter(w => finals.test(w[0])).length, atEnd = words.filter(w => finals.test(w[w.length - 1])).length;
  return atStart > atEnd ? [...line].reverse().join('').replace(/[()[\]{}<>]/g, c => ({ '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<' }[c])) : line;
}
async function pdfText(buf) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map(t => t.split('\n').map(fixRtlLine).join('\n'));
}
function htmlText(html) {
  return String(html).replace(/<(script|style|nav|header|footer|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}
function chunkText(text, prefix) {
  const out = []; let cur = '';
  for (const para of String(text).split(/\n{2,}/)) {
    if ((cur + '\n\n' + para).length > CHUNK && cur) { out.push(cur.trim()); cur = ''; }
    if (para.length > CHUNK) { for (let i = 0; i < para.length; i += CHUNK) out.push(para.slice(i, i + CHUNK)); continue; }
    cur += '\n\n' + para;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map((t, i) => ({ ref: `${prefix} ${i + 1}`, heading: `${prefix} ${i + 1}`, text: t }));
}

// ---------- כתיבה למאגר ----------
function upsertDoc(db, d) {
  const cur = d.source_key && db.prepare('SELECT id FROM kb_docs WHERE source_key = ?').get(d.source_key);
  if (cur) { db.prepare('UPDATE kb_docs SET title = ?, area = COALESCE(?, area), url = ? WHERE id = ?').run(d.title, d.area || null, d.url || null, cur.id); return cur.id; }
  return Number(db.prepare('INSERT INTO kb_docs(kind, title, area, url, source_key, added_by) VALUES (?,?,?,?,?,?)').run(d.kind, d.title, d.area || null, d.url || null, d.source_key || null, d.added_by || null).lastInsertRowid);
}
function writeChunks(db, docId, title, chunks, hash) {
  db.exec('BEGIN');
  try {
    for (const r of db.prepare('SELECT id FROM kb_chunks WHERE doc_id = ?').all(docId)) db.prepare('DELETE FROM kb_fts WHERE rowid = ?').run(r.id);
    db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(docId);
    const ins = db.prepare('INSERT INTO kb_chunks(doc_id, ord, ref, heading, sec_title, chapter, text, url) VALUES (?,?,?,?,?,?,?,?)');
    const fts = db.prepare('INSERT INTO kb_fts(rowid, title, heading, chapter, body) VALUES (?,?,?,?,?)');
    chunks.forEach((c, i) => { const id = Number(ins.run(docId, i, c.ref || null, c.heading || null, c.sec_title || null, c.chapter || null, c.text, c.url || null).lastInsertRowid); fts.run(id, norm(title), norm(c.sec_title ?? c.heading), norm(c.chapter || ''), norm(c.text)); });
    db.prepare(`UPDATE kb_docs SET status = 'ok', error = NULL, chunks = ?, hash = ?, fetched_at = datetime('now') WHERE id = ?`).run(chunks.length, hash, docId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const fail = (db, id, e) => db.prepare(`UPDATE kb_docs SET status = 'error', error = ?, fetched_at = datetime('now') WHERE id = ?`).run(String(e.message || e).slice(0, 300), id);

async function ingestLaw(db, law) {
  ensure(db);
  const id = upsertDoc(db, { kind: 'law', title: law.title, area: law.area, url: `${WS}/wiki/${encodeURIComponent(law.title.replace(/ /g, '_'))}`, source_key: 'ws:' + law.title });
  try {
    const { title, wikitext } = await fetchLaw(law.title);
    const h = sha(wikitext); const cur = db.prepare('SELECT hash, chunks FROM kb_docs WHERE id = ?').get(id);
    if (cur.hash === h && cur.chunks > 0) { db.prepare(`UPDATE kb_docs SET status = 'ok', error = NULL, fetched_at = datetime('now') WHERE id = ?`).run(id); return { id, unchanged: true }; }
    let chunks = splitSections(wikitext, title);
    if (!chunks.length) chunks = chunkText(cleanWiki(wikitext), 'חלק');
    db.prepare('UPDATE kb_docs SET title = ?, url = ? WHERE id = ?').run(title, `${WS}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`, id);
    writeChunks(db, id, title, chunks, h);
    return { id, chunks: chunks.length };
  } catch (e) { fail(db, id, e); return { id, error: e.message }; }
}

async function ingestBuffer(db, { title, area, url, buf, mime, added_by, source_key }) {
  ensure(db);
  const id = upsertDoc(db, { kind: 'doc', title, area, url, source_key: source_key || (url ? 'url:' + url : 'file:' + sha(buf.toString('base64'))), added_by });
  try {
    let chunks;
    if (/pdf/i.test(mime) || buf.slice(0, 5).toString() === '%PDF-') {
      const pages = await pdfText(buf);
      chunks = pages.flatMap((t, i) => chunkText(t, `עמ' ${i + 1}`).map((c, j, a) => ({ ...c, ref: `עמ' ${i + 1}`, heading: a.length > 1 ? `עמ' ${i + 1} (${j + 1})` : `עמ' ${i + 1}`, url })));
    } else chunks = chunkText(htmlText(buf.toString('utf8')), 'חלק').map(c => ({ ...c, url }));
    chunks = chunks.filter(c => c.text.replace(/\s/g, '').length > 40);
    if (!chunks.length) throw new Error('לא נמצא טקסט במסמך (אולי סרוק כתמונה, או דף שנטען רק בדפדפן)');
    writeChunks(db, id, title, chunks, sha(buf.toString('base64')));
    return { id, chunks: chunks.length };
  } catch (e) { fail(db, id, e); return { id, error: e.message }; }
}

async function ingestUrl(db, { url, title, area, added_by }) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(60000) }).catch(e => ({ ok: false, status: e.name === 'TimeoutError' ? 'האתר לא ענה בזמן' : 'בעיית רשת' }));
  if (!r.ok) { const id = upsertDoc(db, { kind: 'doc', title: title || url, area, url, source_key: 'url:' + url, added_by }); fail(db, id, new Error(`לא הצלחתי להוריד (${r.status})`)); return { id, error: `לא הצלחתי להוריד (${r.status})` }; }
  const buf = Buffer.from(await r.arrayBuffer()); const mime = r.headers.get('content-type') || '';
  let t = title; if (!t && /html/i.test(mime)) t = (buf.toString('utf8').match(/<title[^>]*>([^<]+)/i) || [])[1]?.trim();
  return ingestBuffer(db, { title: t || decodeURIComponent(url.split('/').pop() || url), area, url, buf, mime, added_by });
}

let seeding = null;
function seedLaws(db, { force = false } = {}) {
  if (seeding) return seeding;
  seeding = (async () => { const out = []; for (const law of SRC.LAWS) { const cur = db.prepare('SELECT status, fetched_at FROM kb_docs WHERE source_key = ?').get('ws:' + law.title); if (!force && cur?.status === 'ok') continue; out.push({ title: law.title, ...(await ingestLaw(db, law)) }); } return out; })()
    .finally(() => { seeding = null; });
  return seeding;
}
function refreshAll(db) {
  if (seeding) return seeding;
  seeding = (async () => { const out = []; for (const law of SRC.LAWS) out.push({ title: law.title, ...(await ingestLaw(db, law)) }); return out; })().finally(() => { seeding = null; });
  return seeding;
}
// בהפעלה: אם המאגר ריק — ממלאים; פעם בשבוע — רענון החקיקה (רק מה שהשתנה נכתב מחדש)
function schedule(db) {
  ensure(db);
  const tick = () => {
    const last = db.prepare(`SELECT MAX(fetched_at) AS t FROM kb_docs WHERE kind = 'law'`).get().t;
    const missing = db.prepare(`SELECT COUNT(*) AS n FROM kb_docs WHERE kind = 'law' AND status = 'ok'`).get().n < SRC.LAWS.length;
    if (!last || (Date.now() - Date.parse(last + 'Z')) > 7 * 864e5) refreshAll(db).catch(() => { });
    else if (missing) seedLaws(db).catch(() => { });
  };
  setTimeout(tick, 45e3); setInterval(tick, 12 * 3600e3);
}

// ---------- חיפוש ----------
const STOP = new Set('של את על מה מי האם איך כמה מתי לגבי עם או גם זה זו יש אני אנחנו צריך צריכה אפשר כל לא כן הוא היא הם הן אם כי רק עוד אחרי לפני בין כדי אצל לי לנו שלי שלנו היה יהיה להיות'.split(' '));
const PREF1 = 'והבלמשכ', PREF2 = ['וה', 'וב', 'ול', 'ומ', 'וש', 'מה', 'שה', 'כש', 'לה', 'בה', 'שב', 'של', 'וכ'];
function variants(tok) {
  const v = new Set([tok]);
  if (tok.length >= 4 && PREF1.includes(tok[0])) v.add(tok.slice(1));
  if (tok.length >= 5 && PREF2.includes(tok.slice(0, 2))) v.add(tok.slice(2));
  for (const x of [...v]) {
    if (x.length >= 5 && /(ים|ות)$/.test(x)) v.add(x.slice(0, -2));
    if (x.length >= 4 && /ה$/.test(x)) v.add(x.slice(0, -1)); // חברה/חברות, הוצאה/הוצאות
  }
  return [...v].filter(x => x.length >= 2);
}
function ftsQuery(text) {
  const toks = [...new Set(norm(text).split(/[^א-תa-zA-Z0-9]+/).filter(t => t && !STOP.has(t) && (t.length > 1 || /\d/.test(t))))];
  const terms = toks.map(t => `(${variants(t).map(v => /^\d+$/.test(v) ? `"${v}"` : `"${v}"*`).join(' OR ')})`);
  // צמדי מילים כביטוי ("עוסק פטור", "מס תשומות") — מחזקים סעיף שבו הן מופיעות יחד
  const words = norm(text).split(/[^\u05D0-\u05EAa-zA-Z0-9]+/).filter(t => t && !STOP.has(t));
  for (let i = 0; i + 1 < words.length; i++) if (words[i].length > 1 && words[i + 1].length > 1) terms.push(`"${words[i]} ${words[i + 1]}"`);
  return terms.join(' OR ');
}
function search(db, text, limit = 10) {
  ensure(db);
  const q = ftsQuery(text); if (!q) return [];
  return db.prepare(`SELECT c.id, c.doc_id, d.title, d.area, c.ref, c.heading, c.text, COALESCE(c.url, d.url) AS url, bm25(kb_fts, 3.0, 5.0, 0.3, 1.0) AS score
    FROM kb_fts JOIN kb_chunks c ON c.id = kb_fts.rowid JOIN kb_docs d ON d.id = c.doc_id WHERE kb_fts MATCH ? ORDER BY score LIMIT ?`).all(q, limit);
}

// מדידה קבועה של החיפוש (בלי מודל): האם המקור/הסעיף הנכון בתוצאות
const sameTitle = (a, b) => norm(a).replace(/[יו]/g, '') === norm(b).replace(/[יו]/g, ''); // מסוימות = מסויימות
let lastKwError = null;
async function keywords(AI, question) {
  if (!AI || !AI.enabled()) return '';
  try { lastKwError = null; return await AI.ask(`שאלת מס בעברית: "${question}"\nכתוב בשורה אחת 6–12 מונחים בעברית כפי שהם מופיעים בחקיקת המס בישראל (פקודת מס הכנסה, חוק מע"מ, תקנות), שיעזרו למצוא את הסעיפים הרלוונטיים. מילים בלבד, מופרדות ברווח, בלי הסברים.`, 1000); } catch (e) { lastKwError = e.message; console.error('kb keywords:', e.message); return ''; }
}
// החיפוש כפי שהוא רץ בתשובה: השאלה עצמה + השאלה עם מונחי החוק מהמודל, ממוזגים
function retrieve(db, question, kw, k) {
  const seen = new Map();
  for (const r of [...search(db, question, k + 4), ...(kw ? search(db, `${question} ${kw}`, k + 4) : [])]) if (!seen.has(r.id) || seen.get(r.id).score > r.score) seen.set(r.id, r);
  return [...seen.values()].sort((a, b) => a.score - b.score).slice(0, k);
}
async function evalSearch(db, k = 8, AI = null) {
  const rows = [];
  for (const e of SRC.EVAL) {
    const kw = AI ? await keywords(AI, e.q) : '';
    const res = AI ? retrieve(db, e.q, kw, k) : search(db, e.q, k);
    const pos = res.findIndex(r => sameTitle(r.title, e.doc) && (!e.sec.length || e.sec.includes(String(r.ref || '').replace('סעיף ', ''))));
    rows.push({ q: e.q, expected: `${e.doc}${e.sec.length ? ' ס\' ' + e.sec.join('/') : ''}`, hit: pos >= 0, rank: pos >= 0 ? pos + 1 : null, top: res.slice(0, 3).map(r => `${r.title} · ${r.ref}`), kw: kw || undefined, kw_error: AI && !kw ? (lastKwError || 'תשובה ריקה') : undefined });
  }
  return { k, mode: AI ? 'עם מונחי חוק מהמודל' : 'חיפוש בלבד', hits: rows.filter(r => r.hit).length, top3: rows.filter(r => r.rank && r.rank <= 3).length, total: rows.length, rows };
}

// ---------- תשובה ----------
async function ask(db, AI, question, { user } = {}) {
  ensure(db);
  question = String(question || '').trim();
  if (question.length < 4) throw Object.assign(new Error('כתבו שאלה'), { status: 400 });
  if (!AI.enabled()) throw Object.assign(new Error('צריך מפתח AI בשרת כדי לענות על שאלות'), { status: 400 });
  // 1. מילות חיפוש משפטיות (שאלה בשפה חופשית → המונחים שבחוק)
  const kw = await keywords(AI, question);
  const hits = retrieve(db, question, kw, 8);
  if (!hits.length) {
    const a = 'לא מצאתי במאגר מקור שעונה על השאלה. נסו לנסח אחרת, או לבדוק עם רואה החשבון.';
    db.prepare('INSERT INTO kb_questions(user_name, question, answer, sources, ok) VALUES (?,?,?,?,0)').run(user || null, question, a, '[]');
    return { answer: a, sources: [] };
  }
  const ctx = hits.map((h, i) => `[${i + 1}] ${h.title} — ${h.heading || h.ref || ''}\n${h.text.slice(0, 3500)}`).join('\n\n---\n\n');
  const prompt = `אתה עוזר מס לעסק קטן בישראל. ענה בעברית פשוטה וקצרה על השאלה, **רק** על סמך קטעי המקור שלמטה.
כללים:
- כל טענה מקבלת מספר מקור בסוגריים מרובעים, למשל [2]. אסור לטעון דבר שאין לו מקור בקטעים.
- אם הקטעים לא מספיקים לתשובה מלאה — כתוב במפורש מה חסר ("במקורות שבמאגר אין התייחסות ל…"). אל תשלים מהזיכרון.
- אם יש כמה אפשרויות או תנאים — פרט אותם. סכומים ושיעורים שמתעדכנים (כמו תקרות ושווי) — ציין שהם מתעדכנים מדי שנה ויש לבדוק את הערך העדכני.
- בסוף שורה אחת: "מידע כללי מתוך החקיקה, לא ייעוץ מס — במקרה ספציפי כדאי לבדוק עם רואה החשבון."

השאלה: ${question}

קטעי המקור:
${ctx}`;
  const answer = (await AI.ask(prompt, 1500)).trim();
  const used = [...new Set([...answer.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1])))].filter(n => n >= 1 && n <= hits.length);
  const sources = hits.map((h, i) => ({ n: i + 1, title: h.title, heading: h.heading || h.ref, url: h.url, used: used.includes(i + 1), excerpt: h.text.slice(0, 400) }));
  db.prepare('INSERT INTO kb_questions(user_name, question, answer, sources, ok) VALUES (?,?,?,?,?)').run(user || null, question, answer, JSON.stringify(sources.filter(s => s.used)), used.length ? 1 : 0);
  return { answer, sources };
}

function docs(db) { ensure(db); return db.prepare('SELECT id, kind, title, area, url, status, error, chunks, fetched_at, added_by FROM kb_docs ORDER BY kind DESC, title').all(); }
function removeDoc(db, id) {
  ensure(db);
  for (const r of db.prepare('SELECT id FROM kb_chunks WHERE doc_id = ?').all(id)) db.prepare('DELETE FROM kb_fts WHERE rowid = ?').run(r.id);
  db.prepare('DELETE FROM kb_chunks WHERE doc_id = ?').run(id); db.prepare('DELETE FROM kb_docs WHERE id = ?').run(id);
}

module.exports = { ensure, cleanWiki, splitSections, fixRtlLine, ftsQuery, search, evalSearch, ask, ingestLaw, ingestUrl, ingestBuffer, seedLaws, refreshAll, schedule, docs, removeDoc, norm };
