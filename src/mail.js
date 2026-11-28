// חיבור לתיבת מייל (IMAP): מוריד קבצים מצורפים (PDF ותמונות) לתיבת הקליטה.
// Gmail: imap.gmail.com, משתמש = כתובת המייל, סיסמה = "סיסמת אפליקציה" (לא הסיסמה הרגילה).
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const Inbox = require('./inbox');

const PRESETS = {
  gmail: { host: 'imap.gmail.com', port: 993 },
  outlook: { host: 'outlook.office365.com', port: 993 },
};

function cfgOf(conn) {
  const c = JSON.parse(conn.config || '{}');
  const p = PRESETS[c.provider] || {};
  return { host: c.host || p.host, port: Number(c.port || p.port || 993), user: c.user, pass: c.pass, folder: c.folder || 'INBOX', since: c.since || null, company_id: c.company_id || null };
}

async function withClient(cfg, fn) {
  const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: { user: cfg.user, pass: cfg.pass }, logger: false, socketTimeout: 60000 });
  await client.connect();
  try { return await fn(client); } finally { try { await client.logout(); } catch { } }
}

// בדיקת חיבור — מחזיר את רשימת התיקיות
async function test(conn) {
  const cfg = cfgOf(conn);
  if (!cfg.host || !cfg.user || !cfg.pass) throw new Error('חסרים פרטי חיבור');
  return withClient(cfg, async (client) => (await client.list()).map(b => b.path));
}

// מושך מיילים חדשים מאז הפעם הקודמת
async function sync(db, FILES, conn) {
  const cfg = cfgOf(conn);
  const state = JSON.parse(conn.state || '{}');
  let added = 0, scanned = 0;
  await withClient(cfg, async (client) => {
    const lock = await client.getMailboxLock(cfg.folder);
    try {
      const box = client.mailbox;
      if (state.uidValidity && String(state.uidValidity) !== String(box.uidValidity)) state.lastUid = 0;
      state.uidValidity = String(box.uidValidity);
      let range;
      if (state.lastUid) range = { uid: `${Number(state.lastUid) + 1}:*` };
      else {
        const since = cfg.since ? new Date(cfg.since) : new Date(Date.now() - 30 * 864e5);
        const uids = await client.search({ since }, { uid: true });
        if (!uids || !uids.length) { state.lastUid = Math.max(0, (box.uidNext || 1) - 1); return; }
        range = { uid: uids.join(',') };
      }
      for await (const msg of client.fetch(range.uid, { uid: true, source: true }, { uid: true })) {
        if (state.lastUid && msg.uid <= state.lastUid) continue;
        scanned++;
        const mail = await simpleParser(msg.source);
        for (const a of mail.attachments || []) {
          if (!a.content || a.content.length < 1500) continue; // לוגואים וחתימות
          const name = a.filename || 'attachment';
          if (!Inbox.ACCEPT.test(name) && !/^(application\/pdf|image\/)/.test(a.contentType || '')) continue;
          const id = Inbox.addFile(db, FILES, {
            buffer: a.content, name, mime: a.contentType, source: 'email', company_id: cfg.company_id,
            from: mail.from && mail.from.text, subject: mail.subject, date: (mail.date || new Date()).toISOString(),
          });
          if (id) added++;
        }
        state.lastUid = Math.max(Number(state.lastUid || 0), msg.uid);
      }
    } finally { lock.release(); }
  });
  db.prepare(`UPDATE connections SET state = ?, last_run = datetime('now'), last_status = ? WHERE id = ?`)
    .run(JSON.stringify(state), `נבדקו ${scanned} מיילים, נוספו ${added} מסמכים`, conn.id);
  return { scanned, added };
}

module.exports = { PRESETS, test, sync, cfgOf };
