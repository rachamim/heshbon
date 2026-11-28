// ייבוא מסמכים לארכיון ישירות מתיבת ה-Gmail המחוברת, לפי רשימה מוכנה (מזהה מייל + שם קובץ)
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const MAIL = require('./mail');
const AR = require('./archive');

const norm = (s) => String(s || '').normalize('NFC').replace(/["'״׳`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const jobs = {};

async function run(db, FILES, conn, items, job) {
  const cfg = MAIL.cfgOf(conn);
  const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false, socketTimeout: 120000 });
  await client.connect();
  try {
    const boxes = await client.list();
    const all = boxes.find(b => b.specialUse === '\\All') || boxes.find(b => /all mail|כל הדואר/i.test(b.path));
    if (!all) throw new Error('לא נמצאה תיקיית "כל הדואר" — זה עובד רק עם Gmail');
    const lock = await client.getMailboxLock(all.path);
    try {
      const byMsg = {};
      for (const it of items) (byMsg[it.msgid] = byMsg[it.msgid] || []).push(it);
      for (const [hex, list] of Object.entries(byMsg)) {
        job.current = list[0].title;
        try {
          let uids = await client.search({ emailId: BigInt('0x' + hex).toString() }, { uid: true }).catch(() => []);
          if (!uids || !uids.length) uids = await client.search({ gmraw: `filename:"${list[0].file.replace(/"/g, '')}"` }, { uid: true }).catch(() => []);
          if (!uids || !uids.length) { list.forEach(it => job.missing.push(`${it.title} — המייל לא נמצא`)); job.done += list.length; continue; }
          let mail = null;
          for (const uid of uids.slice(-10).reverse()) {
            const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
            const m = await simpleParser(msg.source);
            if (list.some(it => (m.attachments || []).some(x => norm(x.filename) === norm(it.file)))) { mail = m; break; }
            if (!mail) mail = m;
          }
          for (const it of list) {
            const a = (mail.attachments || []).find(x => norm(x.filename) === norm(it.file));
            if (!a) { job.missing.push(`${it.title} — הקובץ "${it.file}" לא נמצא במייל`); job.done++; continue; }
            const r = AR.add(db, FILES, { company_id: it.company_id, year: it.year, kind: it.kind, title: it.title, name: it.file, buffer: a.content, source: 'mail' });
            if (r.id) job.added++; else if (r.dup) job.dup++;
            job.done++;
          }
        } catch (e) { list.forEach(it => job.missing.push(`${it.title} — ${e.message}`)); job.done += list.length; }
      }
    } finally { lock.release(); }
  } finally { try { await client.logout(); } catch { } }
}

function start(db, FILES, conn, items) {
  const id = String(Date.now());
  const job = jobs[id] = { id, total: items.length, done: 0, added: 0, dup: 0, missing: [], status: 'running', current: null };
  run(db, FILES, conn, items, job).then(() => { job.status = 'done'; job.current = null; }, (e) => { job.status = 'error'; job.error = e.message; });
  return job;
}
module.exports = { start, get: (id) => jobs[id] || null };
