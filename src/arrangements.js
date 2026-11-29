// הסדרים עם רשויות (מע"מ, מס הכנסה, ביטוח לאומי, ניכויים, עירייה...)
// לכל הסדר: חוב, מקדמה, תשלומים חודשיים. כל תשלום נכנס לתזרים ולתזכורות, ומסמנים "שולם".
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const AUTHORITIES = ['מע"מ', 'מס הכנסה', 'מס הכנסה — ניכויים', 'ביטוח לאומי', 'רשם החברות', 'עירייה — ארנונה', 'מכס', 'רשות האכיפה והגבייה', 'אחר'];
const METHODS = { standing: 'הוראת קבע', card: 'כרטיס אשראי', cheques: 'צ\'קים', transfer: 'העברה / תשלום באתר' };
const MIME = { '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic' };
const ag = (n) => Math.round(Number(n || 0) * 100);

function ensure(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS tax_arrangements (
    id INTEGER PRIMARY KEY, company_id INTEGER NOT NULL, authority TEXT NOT NULL, office TEXT, contact TEXT, reference TEXT,
    signed_date TEXT, total_debt INTEGER NOT NULL DEFAULT 0, down_payment INTEGER NOT NULL DEFAULT 0, down_date TEXT,
    installments INTEGER NOT NULL DEFAULT 0, installment_amount INTEGER NOT NULL DEFAULT 0, first_date TEXT, method TEXT,
    conditions TEXT, notes TEXT, file_name TEXT, original_name TEXT, mime TEXT, status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT DEFAULT (datetime('now')))`);
  db.exec(`CREATE TABLE IF NOT EXISTS arrangement_payments (
    id INTEGER PRIMARY KEY, arrangement_id INTEGER NOT NULL, n INTEGER NOT NULL, due_date TEXT NOT NULL, amount INTEGER NOT NULL,
    paid_date TEXT, note TEXT)`);
}

const addMonths = (iso, k) => { const [y, m, d] = iso.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1 + k, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`; };

// לוח תשלומים: מקדמה (0) + N תשלומים חודשיים. אם לא נתנו סכום תשלום — מחלקים את היתרה, והאחרון סוגר את העיגול.
function schedule(a) {
  const out = []; const n = Number(a.installments) || 0;
  if (a.down_payment > 0) out.push({ n: 0, due_date: a.down_date || a.signed_date || a.first_date, amount: a.down_payment });
  if (n > 0 && a.first_date) {
    const rest = Math.max(0, a.total_debt - a.down_payment);
    const each = a.installment_amount || Math.floor(rest / n);
    for (let i = 1; i <= n; i++) {
      const amt = (!a.installment_amount && i === n) ? rest - each * (n - 1) : each;
      out.push({ n: i, due_date: addMonths(a.first_date, i - 1), amount: amt });
    }
  }
  return out.filter(p => p.due_date && p.amount > 0);
}

function save(db, cid, b, id) {
  const a = {
    authority: String(b.authority || '').trim() || 'אחר', office: b.office || null, contact: b.contact || null, reference: b.reference || null,
    signed_date: b.signed_date || null, total_debt: ag(b.total_debt), down_payment: ag(b.down_payment), down_date: b.down_date || null,
    installments: Number(b.installments) || 0, installment_amount: ag(b.installment_amount), first_date: b.first_date || null,
    method: METHODS[b.method] ? b.method : null, conditions: b.conditions || null, notes: b.notes || null,
  };
  if (a.total_debt < 0 || a.installment_amount < 0 || a.down_payment < 0) throw Object.assign(new Error('סכום שלילי לא תקין'), { status: 400 });
  if (!a.total_debt && !a.installment_amount) throw Object.assign(new Error('חסר סכום החוב או סכום התשלום'), { status: 400 });
  if (!a.total_debt) a.total_debt = a.down_payment + a.installment_amount * a.installments;
  if (id) {
    const cur = db.prepare('SELECT * FROM tax_arrangements WHERE id = ? AND company_id = ?').get(id, cid); if (!cur) throw Object.assign(new Error('לא נמצא'), { status: 404 });
    db.prepare(`UPDATE tax_arrangements SET authority=@authority, office=@office, contact=@contact, reference=@reference, signed_date=@signed_date, total_debt=@total_debt,
      down_payment=@down_payment, down_date=@down_date, installments=@installments, installment_amount=@installment_amount, first_date=@first_date, method=@method,
      conditions=@conditions, notes=@notes WHERE id=@id`).run({ ...a, id });
  } else {
    id = Number(db.prepare(`INSERT INTO tax_arrangements(company_id, authority, office, contact, reference, signed_date, total_debt, down_payment, down_date, installments, installment_amount, first_date, method, conditions, notes)
      VALUES (@cid,@authority,@office,@contact,@reference,@signed_date,@total_debt,@down_payment,@down_date,@installments,@installment_amount,@first_date,@method,@conditions,@notes)`).run({ ...a, cid }).lastInsertRowid);
  }
  // בונים מחדש את הלוח, ושומרים מה שכבר סומן כשולם (לפי מספר התשלום)
  const paid = Object.fromEntries(db.prepare('SELECT n, paid_date, note FROM arrangement_payments WHERE arrangement_id = ? AND paid_date IS NOT NULL').all(id).map(p => [p.n, p]));
  db.prepare('DELETE FROM arrangement_payments WHERE arrangement_id = ?').run(id);
  const ins = db.prepare('INSERT INTO arrangement_payments(arrangement_id, n, due_date, amount, paid_date, note) VALUES (?,?,?,?,?,?)');
  for (const p of schedule(a)) ins.run(id, p.n, p.due_date, p.amount, paid[p.n]?.paid_date || null, paid[p.n]?.note || null);
  // מצב מחושב מחדש: אחרי עריכה שהוסיפה תשלומים ההסדר חוזר להיות פעיל
  const open = db.prepare('SELECT COUNT(*) n FROM arrangement_payments WHERE arrangement_id = ? AND paid_date IS NULL').get(id).n;
  db.prepare(`UPDATE tax_arrangements SET status = ? WHERE id = ? AND status IN ('active','done')`).run(open ? 'active' : 'done', id);
  return { id };
}

function list(db, cid) {
  return db.prepare('SELECT * FROM tax_arrangements WHERE company_id = ? ORDER BY status, signed_date DESC, id DESC').all(cid).map(a => {
    const pays = db.prepare('SELECT * FROM arrangement_payments WHERE arrangement_id = ? ORDER BY n').all(a.id);
    const paid = pays.filter(p => p.paid_date).reduce((s, p) => s + p.amount, 0);
    const next = pays.find(p => !p.paid_date);
    const scheduled = pays.reduce((s, p) => s + p.amount, 0);
    // "נשאר" = החוב פחות מה ששולם; אם הלוח לא מכסה את החוב — מסמנים פער
    const gap = a.total_debt && Math.abs(a.total_debt - scheduled) > 100 ? a.total_debt - scheduled : 0;
    return { ...a, payments: pays, paid, scheduled, gap, remaining: Math.max(0, (a.total_debt || scheduled) - paid), next, method_label: METHODS[a.method] || '' };
  });
}
function setPaid(db, cid, pid, paid) {
  const p = db.prepare(`SELECT p.* FROM arrangement_payments p JOIN tax_arrangements a ON a.id = p.arrangement_id WHERE p.id = ? AND a.company_id = ?`).get(pid, cid);
  if (!p) throw Object.assign(new Error('לא נמצא'), { status: 404 });
  db.prepare('UPDATE arrangement_payments SET paid_date = ? WHERE id = ?').run(paid ? (typeof paid === 'string' ? paid : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date())) : null, pid);
  const left = db.prepare('SELECT COUNT(*) n FROM arrangement_payments WHERE arrangement_id = ? AND paid_date IS NULL').get(p.arrangement_id).n;
  db.prepare(`UPDATE tax_arrangements SET status = ? WHERE id = ? AND status != 'cancelled'`).run(left ? 'active' : 'done', p.arrangement_id);
  return { ok: true };
}
function setStatus(db, cid, id, status) {
  if (!['active', 'done', 'cancelled'].includes(status)) throw Object.assign(new Error('מצב לא מוכר'), { status: 400 });
  db.prepare('UPDATE tax_arrangements SET status = ? WHERE id = ? AND company_id = ?').run(status, id, cid); return { ok: true };
}
function remove(db, FILES, cid, id) {
  const a = db.prepare('SELECT * FROM tax_arrangements WHERE id = ? AND company_id = ?').get(id, cid); if (!a) return { ok: true };
  if (a.file_name) try { fs.unlinkSync(path.join(FILES, path.basename(a.file_name))); } catch { }
  db.prepare('DELETE FROM arrangement_payments WHERE arrangement_id = ?').run(id); db.prepare('DELETE FROM tax_arrangements WHERE id = ?').run(id); return { ok: true };
}
function attach(db, FILES, cid, id, name, buffer) {
  const a = db.prepare('SELECT * FROM tax_arrangements WHERE id = ? AND company_id = ?').get(id, cid); if (!a) throw Object.assign(new Error('לא נמצא'), { status: 404 });
  const ext = path.extname(name || '').slice(0, 8).toLowerCase(); const safe = `arr-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(path.join(FILES, safe), buffer);
  if (a.file_name) try { fs.unlinkSync(path.join(FILES, path.basename(a.file_name))); } catch { }
  db.prepare('UPDATE tax_arrangements SET file_name = ?, original_name = ?, mime = ? WHERE id = ?').run(safe, name, MIME[ext] || 'application/octet-stream', id);
  return { ok: true };
}
// קריאת מכתב ההסדר עם בינה מלאכותית ← שדות מוכנים לטופס (המשתמש מאשר לפני שמירה)
async function readLetter(AI, buffer, mime) {
  const prompt = `זה מסמך הסדר תשלומים / פריסת חוב מול רשות בישראל (מע"מ, מס הכנסה, ביטוח לאומי, עירייה וכו'). החזר JSON בלבד:
{"authority": "אחת מ: ${AUTHORITIES.join(' | ')}", "office": "המשרד/הסניף, למשל מע\\"מ פתח תקווה, או null", "contact": "שם הפקיד/ה וטלפון, או null",
"reference": "מספר תיק/הסדר, או null", "signed_date": "YYYY-MM-DD או null", "total_debt": מספר בש"ח או null, "down_payment": מספר או null,
"down_date": "YYYY-MM-DD או null", "installments": מספר התשלומים או null, "installment_amount": סכום תשלום חודשי או null,
"first_date": "YYYY-MM-DD של התשלום הראשון או null", "method": "standing | card | cheques | transfer או null",
"conditions": "תנאים חשובים בקצרה: ריבית/הצמדה, מה קורה אם מפספסים תשלום, דוחות שחייבים להגיש, או null"}
אל תמציא. מה שלא כתוב — null.`;
  const text = await AI.askWithFile(prompt, buffer, mime, 1200);
  const m = String(text || '').match(/\{[\s\S]*\}/); if (!m) throw Object.assign(new Error('לא הצלחתי לקרוא את המסמך'), { status: 502 });
  return JSON.parse(m[0]);
}
// תשלומים שלא שולמו עד תאריך — לתזרים ולתזכורות
function upcoming(db, cid, until) {
  return db.prepare(`SELECT p.*, a.authority, a.office, a.installments, a.company_id FROM arrangement_payments p JOIN tax_arrangements a ON a.id = p.arrangement_id
    WHERE a.company_id = ? AND a.status = 'active' AND p.paid_date IS NULL AND p.due_date <= ? ORDER BY p.due_date`).all(cid, until);
}
const label = (p) => `הסדר ${p.authority}${p.office ? ' (' + p.office + ')' : ''} — ${p.n === 0 ? 'מקדמה' : `תשלום ${p.n}/${p.installments}`}`;

module.exports = { AUTHORITIES, METHODS, MIME, ensure, schedule, save, list, setPaid, setStatus, remove, attach, readLetter, upcoming, label, addMonths };
