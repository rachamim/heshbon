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
  const c = require('./secure').openCfg(JSON.parse(conn.config || '{}'));
  const p = PRESETS[c.provider] || {};
  return { id: conn.id, host: c.host || p.host, port: Number(c.port || p.port || 993), user: c.user, pass: c.pass, oauth: c.oauth || null, folder: c.folder || 'INBOX', since: c.since || null, company_id: c.company_id || null, read_old: !!c.read_old };
}
// פרטי ההתחברות: סיסמת אפליקציה, או טוקן (חיבור בלחיצה עם Google / Outlook)
async function auth(cfg) {
  if (cfg.oauth && cfg.oauth.refresh_token) return { user: cfg.user, accessToken: await require('./oauth').accessToken(cfg.id, cfg.oauth) };
  return { user: cfg.user, pass: cfg.pass };
}
// שליחת מייל מהתיבה המחוברת
async function smtpTransport(cfg) {
  const OA = require('./oauth');
  if (cfg.oauth && cfg.oauth.refresh_token) {
    const p = OA.PROVIDERS[cfg.oauth.provider];
    return require('nodemailer').createTransport({ host: p.smtp.host, port: p.smtp.port, secure: p.smtp.secure, auth: { type: 'OAuth2', user: cfg.user, accessToken: await OA.accessToken(cfg.id, cfg.oauth) } });
  }
  const smtpHost = { 'imap.gmail.com': 'smtp.gmail.com', 'outlook.office365.com': 'smtp.office365.com' }[cfg.host] || cfg.host.replace(/^imap\./, 'smtp.');
  const port = smtpHost === 'smtp.office365.com' ? 587 : 465;
  return require('nodemailer').createTransport({ host: smtpHost, port, secure: port === 465, auth: { user: cfg.user, pass: cfg.pass } });
}

async function withClient(cfg, fn) {
  const client = new ImapFlow({ host: cfg.host, port: cfg.port, secure: true, auth: await auth(cfg), logger: false, socketTimeout: 60000 });
  await client.connect();
  try { return await fn(client); } finally { try { await client.logout(); } catch { } }
}

// בדיקת חיבור — מחזיר את רשימת התיקיות
async function test(conn) {
  const cfg = cfgOf(conn);
  if (!cfg.host || !cfg.user || (!cfg.pass && !cfg.oauth)) throw new Error('חסרים פרטי חיבור');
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
      // סריקה ראשונה אחורה: מיילים ישנים (מעל 45 יום) נכנסים בלי קריאה אוטומטית — קוראים רק מה שצריך, כדי לא לשלם על כל קובץ
      const backfill = !state.lastUid; const oldCut = Date.now() - 45 * 864e5;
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
            no_ai: backfill && mail.date && mail.date.getTime() < oldCut && !cfg.read_old,
          });
          if (id) added++;
        }
        // בקשה להצעת מחיר → מודול המתכות של החברה (רק אם הופעל לחברה כלשהי)
        await require('./leads').fromMail(db, cfg, mail).catch((e) => console.error('lead mail', e.message));
        state.lastUid = Math.max(Number(state.lastUid || 0), msg.uid);
      }
    } finally { lock.release(); }
  });
  db.prepare(`UPDATE connections SET state = ?, last_run = datetime('now'), last_status = ? WHERE id = ?`)
    .run(JSON.stringify(state), `נבדקו ${scanned} מיילים, נוספו ${added} מסמכים`, conn.id);
  return { scanned, added };
}

module.exports = { auth, smtpTransport, PRESETS, test, sync, cfgOf };
