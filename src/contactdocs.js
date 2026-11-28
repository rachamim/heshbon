// תיקייה לכל לקוח וספק: הסכמים, הצעות מחיר, הזמנות ותנאי תשלום.
// מסמכים נכנסים מהעלאה ידנית או מחיפוש בתיבות המייל המחוברות (כל התיבות, כל המשתמשים — לא רק של רמי).
'use strict';
const fs = require('fs'); const path = require('path'); const crypto = require('crypto');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const MAIL = require('./mail');

const KINDS = { agreement: 'הסכם / חוזה', quote: 'הצעת מחיר', order: 'הזמנה', terms: 'תנאי תשלום / תנאים מסחריים', other: 'אחר' };
const MIME = { '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xls': 'application/vnd.ms-excel', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.txt': 'text/plain' };
const DOC_EXT = /\.(pdf|docx?|xlsx?|jpe?g|png)$/i;

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS contact_docs (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, contact_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'agreement', title TEXT NOT NULL, doc_date TEXT,
    file_name TEXT NOT NULL, original_name TEXT, mime TEXT, size INTEGER, sha1 TEXT,
    source TEXT, mail_subject TEXT, mail_from TEXT, summary TEXT, terms TEXT,
    created_at TEXT DEFAULT (datetime('now')))`);
  db.exec('CREATE INDEX IF NOT EXISTS ix_contact_docs ON contact_docs(company_id, contact_id)');
}

function add(db, FILES, { company_id, contact_id, kind, title, date, name, buffer, source, mail_subject, mail_from }) {
  if (!buffer || !buffer.length) return { skipped: 'ריק' };
  const c = db.prepare('SELECT id FROM contacts WHERE id = ? AND company_id = ?').get(contact_id, company_id);
  if (!c) throw Object.assign(new Error('כרטיס לא נמצא'), { status: 404 });
  const sha1 = crypto.createHash('sha1').update(buffer).digest('hex');
  const dup = db.prepare('SELECT id FROM contact_docs WHERE contact_id = ? AND sha1 = ?').get(contact_id, sha1);
  if (dup) return { dup: dup.id };
  const ext = path.extname(name || '').slice(0, 8).toLowerCase();
  const safe = `cdoc-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(FILES, safe), buffer);
  const r = db.prepare(`INSERT INTO contact_docs(company_id, contact_id, kind, title, doc_date, file_name, original_name, mime, size, sha1, source, mail_subject, mail_from)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(company_id, contact_id, KINDS[kind] ? kind : 'agreement', String(title || name || 'מסמך').slice(0, 200), date || null,
    safe, name || safe, MIME[ext] || 'application/octet-stream', buffer.length, sha1, source || 'upload', mail_subject || null, mail_from || null);
  return { id: Number(r.lastInsertRowid) };
}
const list = (db, company_id, contact_id) => db.prepare(`SELECT id, kind, title, doc_date, original_name, mime, size, source, mail_subject, mail_from, summary, terms, created_at
  FROM contact_docs WHERE company_id = ? AND contact_id = ? ORDER BY COALESCE(doc_date, created_at) DESC`).all(company_id, contact_id);
const counts = (db, company_id) => Object.fromEntries(db.prepare('SELECT contact_id, COUNT(*) n FROM contact_docs WHERE company_id = ? GROUP BY contact_id').all(company_id).map(r => [r.contact_id, r.n]));
const get = (db, id) => db.prepare('SELECT * FROM contact_docs WHERE id = ?').get(id);
function remove(db, FILES, company_id, id) {
  const d = db.prepare('SELECT * FROM contact_docs WHERE id = ? AND company_id = ?').get(id, company_id); if (!d) return;
  db.prepare('DELETE FROM contact_docs WHERE id = ?').run(id);
  try { fs.unlinkSync(path.join(FILES, path.basename(d.file_name))); } catch { }
}

// ---------- חיפוש בתיבות המייל ----------
const STRIP = /\b(בע"?מ|בעמ|בע''מ|ltd\.?|limited|inc\.?|חברה|ושות'?|שיווק|רשת|סופרמרקטים)\b/gi;
function nameTerms(contact) {
  const base = String(contact.name || '').replace(/["'״׳]/g, '').replace(STRIP, ' ').replace(/[^\p{L}\p{N}\s.]/gu, ' ').trim();
  const words = base.split(/\s+/).filter(w => w.length >= 3);
  const terms = new Set();
  if (words.length) terms.add(words.slice(0, 2).join(' '));
  if (words[0] && words[0].length >= 4) terms.add(words[0]);
  if (contact.tax_id) terms.add(String(contact.tax_id));
  const dom = (contact.email || '').split('@')[1];
  if (dom && !/gmail|walla|hotmail|yahoo|outlook|012|013|bezeq|netvision/i.test(dom)) terms.add('@' + dom);
  return [...terms];
}
const DOC_WORDS = ['הסכם', 'חוזה', 'agreement', 'contract', 'הצעת מחיר', 'תנאי תשלום', 'הזמנת עבודה', 'נספח', 'SLA'];

// מחפש בכל תיבות המייל המחוברות מיילים עם קבצים מצורפים שמזכירים את הלקוח/ספק ומילת הסכם
async function findInMail(db, contact, { limit = 40 } = {}) {
  const conns = db.prepare(`SELECT * FROM connections WHERE type = 'imap' AND active = 1`).all();
  if (!conns.length) throw Object.assign(new Error('אין תיבת מייל מחוברת. מחברים בדף "חיבורים".'), { status: 400 });
  const terms = nameTerms(contact);
  if (!terms.length) throw Object.assign(new Error('אין שם או ח.פ לחיפוש'), { status: 400 });
  const out = []; const errors = [];
  for (const conn of conns) {
    const cfg = MAIL.cfgOf(conn);
    const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false, socketTimeout: 90000 });
    try {
      await client.connect();
      const boxes = await client.list();
      const gmailAll = boxes.find(b => b.specialUse === '\\All');
      const box = gmailAll ? gmailAll.path : (cfg.folder || 'INBOX');
      const lock = await client.getMailboxLock(box);
      try {
        let uids = [];
        if (gmailAll) {
          const who = terms.map(t => `"${t.replace(/"/g, '')}"`).join(' OR ');
          const what = DOC_WORDS.map(w => `"${w}"`).join(' OR ');
          uids = await client.search({ gmraw: `has:attachment (${who}) (${what})` }, { uid: true }).catch(() => []);
        } else {
          for (const t of terms) {
            const r = await client.search({ or: [{ subject: t }, { body: t }] }, { uid: true }).catch(() => []);
            uids.push(...(r || []));
          }
        }
        uids = [...new Set(uids || [])].sort((a, b) => b - a).slice(0, limit);
        for (const uid of uids) {
          const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
          const m = await simpleParser(msg.source);
          const atts = (m.attachments || []).map((a, i) => ({ i, filename: a.filename || `קובץ-${i + 1}`, size: a.size || (a.content || []).length })).filter(a => DOC_EXT.test(a.filename) && a.size > 2000);
          if (!atts.length) continue;
          const hay = `${m.subject || ''} ${atts.map(a => a.filename).join(' ')} ${(m.text || '').slice(0, 3000)}`;
          const score = DOC_WORDS.reduce((s, w) => s + (hay.toLowerCase().includes(w.toLowerCase()) ? 1 : 0), 0) + (/(הסכם|חוזה|agreement|contract)/i.test(atts.map(a => a.filename).join(' ')) ? 3 : 0);
          out.push({ conn_id: conn.id, mailbox: cfg.user, uid, subject: m.subject || '', from: (m.from && m.from.text) || '', date: m.date ? m.date.toISOString().slice(0, 10) : null, score, attachments: atts });
        }
      } finally { lock.release(); }
    } catch (e) { errors.push(`${cfg.user}: ${e.message}`); }
    finally { try { await client.logout(); } catch { } }
  }
  const have = new Set(db.prepare('SELECT original_name FROM contact_docs WHERE contact_id = ?').all(contact.id).map(r => r.original_name));
  out.forEach(r => r.attachments.forEach(a => { a.have = have.has(a.filename); }));
  out.sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date)));
  return { terms, results: out, errors };
}

// מייבא קבצים נבחרים מהמייל לתיקיית הכרטיס
async function importFromMail(db, FILES, company_id, contact, picks) {
  const res = { added: 0, dup: 0, errors: [] };
  const byConn = {};
  for (const p of picks || []) (byConn[p.conn_id] = byConn[p.conn_id] || []).push(p);
  for (const [connId, list] of Object.entries(byConn)) {
    const conn = db.prepare('SELECT * FROM connections WHERE id = ?').get(connId); if (!conn) continue;
    const cfg = MAIL.cfgOf(conn);
    const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false, socketTimeout: 90000 });
    try {
      await client.connect();
      const boxes = await client.list();
      const gmailAll = boxes.find(b => b.specialUse === '\\All');
      const lock = await client.getMailboxLock(gmailAll ? gmailAll.path : (cfg.folder || 'INBOX'));
      try {
        for (const p of list) {
          try {
            const msg = await client.fetchOne(String(p.uid), { source: true }, { uid: true });
            const m = await simpleParser(msg.source);
            const a = (m.attachments || []).find(x => x.filename === p.filename) || (m.attachments || [])[p.i];
            if (!a) { res.errors.push(`${p.filename}: לא נמצא`); continue; }
            const r = add(db, FILES, { company_id, contact_id: contact.id, kind: p.kind || 'agreement', title: p.title || a.filename.replace(/\.[^.]+$/, ''),
              date: m.date ? m.date.toISOString().slice(0, 10) : null, name: a.filename, buffer: a.content, source: 'mail', mail_subject: m.subject || null, mail_from: (m.from && m.from.text) || null });
            if (r.id) res.added++; else if (r.dup) res.dup++;
          } catch (e) { res.errors.push(`${p.filename}: ${e.message}`); }
        }
      } finally { lock.release(); }
    } catch (e) { res.errors.push(`${cfg.user}: ${e.message}`); }
    finally { try { await client.logout(); } catch { } }
  }
  return res;
}

// סיכום הסכם בעזרת הקריאה האוטומטית: תנאי תשלום, תקופה, התחייבויות
async function summarize(db, FILES, AI, id) {
  const d = get(db, id); if (!d) throw Object.assign(new Error('מסמך לא נמצא'), { status: 404 });
  if (!/pdf|image/.test(d.mime || '')) throw Object.assign(new Error('אפשר לסכם רק PDF או תמונה'), { status: 400 });
  const buf = fs.readFileSync(path.join(FILES, path.basename(d.file_name)));
  const prompt = `זה הסכם / הצעת מחיר / מסמך תנאים בין עסק ישראלי לבין לקוח או ספק. החזר JSON בלבד:
{"title": "שם קצר למסמך", "doc_date": "YYYY-MM-DD או null", "parties": "הצדדים", "payment_terms": "תנאי התשלום בקצרה, למשל שוטף+60, או null",
"period": "תקופת ההסכם ותנאי חידוש/סיום, או null", "prices": "מחירים/תעריפים עיקריים בקצרה, או null",
"summary": "4-7 שורות בעברית: מה מוכרים/נותנים, מחירים, תנאי תשלום, תקופה, אחריות, קנסות, יציאה מההסכם, ודברים חריגים"}
אל תמציא. מה שלא מופיע — null.`;
  const text = await AI.askWithFile(prompt, buf, d.mime, 1500);
  const mm = String(text || '').match(/\{[\s\S]*\}/); if (!mm) throw Object.assign(new Error('לא התקבל סיכום'), { status: 502 });
  const j = JSON.parse(mm[0]);
  const summary = [j.parties && `צדדים: ${j.parties}`, j.payment_terms && `תנאי תשלום: ${j.payment_terms}`, j.period && `תקופה: ${j.period}`, j.prices && `מחירים: ${j.prices}`, j.summary].filter(Boolean).join('\n');
  db.prepare('UPDATE contact_docs SET summary = ?, terms = ?, doc_date = COALESCE(doc_date, ?) WHERE id = ?').run(summary, j.payment_terms || null, j.doc_date || null, id);
  return { ...j, summary };
}

module.exports = { KINDS, ensure, add, list, counts, get, remove, nameTerms, findInMail, importFromMail, summarize };
