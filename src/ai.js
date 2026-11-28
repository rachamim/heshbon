// קריאת חשבונית ספק מתמונה / PDF בעזרת Claude (אופציונלי).
// עובד רק אם מוגדר ANTHROPIC_API_KEY בסודות (Secrets) של השרת. בלי מפתח — הכפתור פשוט לא מופיע.
const L = require('./ledger');

let keyGetter = () => process.env.ANTHROPIC_API_KEY;
// המפתח יכול להגיע גם מההגדרות בתוכנה (דף חיבורים)
const setKeyGetter = (fn) => { keyGetter = () => process.env.ANTHROPIC_API_KEY || fn(); };
const enabled = () => !!keyGetter();

async function extractInvoice(buffer, mimeType, accounts) {
  if (!enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת: חסר ANTHROPIC_API_KEY בהגדרות השרת');
  const isPdf = /pdf/i.test(mimeType);
  if (!isPdf && !/^image\/(png|jpe?g|webp|gif)$/i.test(mimeType)) throw L.httpErr(400, 'אפשר לקרוא רק PDF או תמונה');
  const accList = accounts.filter(a => ['cogs', 'expense', 'finance', 'other'].includes(a.type) || a.role === 'fixed_assets').map(a => `${a.id}=${a.code} ${a.name}`).join('\n');
  const prompt = `זו חשבונית מספק ישראלי. החזר JSON בלבד, בלי טקסט נוסף, בשדות:
{"doc_type": "invoice לחשבונית מס / receipt לקבלה בלבד / work_order להזמנת עבודה או הצעת מחיר / other לכל דבר אחר (תמונה אישית, פרסומת, מסמך שאינו כספי)", "buyer_name": "שם הלקוח שהמסמך הוצא לו", "buyer_tax_id": "ח.פ של הלקוח אם מופיע", "supplier_name": "", "supplier_tax_id": "ח.פ/ע.מ של הספק, 9 ספרות", "invoice_number": "", "date": "YYYY-MM-DD", "total": מספר כולל מע"מ, "vat": סכום המע"מ, "allocation_number": "מספר הקצאה אם מופיע, אחרת ריק", "description": "תיאור קצר של מה נקנה", "account_id": המספר מהרשימה שמתאים ביותר לסוג ההוצאה, "vat_deductible_pct": 100 או 66.67 (רכב פרטי, טלפון נייד) או 0 (כיבוד, מתנות)}
רשימת חשבונות ההוצאה:
${accList}`;
  const body = {
    model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    max_tokens: 800,
    messages: [{ role: 'user', content: [
      isPdf ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } }
        : { type: 'image', source: { type: 'base64', media_type: mimeType.toLowerCase().replace('jpg', 'jpeg'), data: buffer.toString('base64') } },
      { type: 'text', text: prompt }
    ] }]
  };
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': keyGetter(), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw L.httpErr(502, `שגיאה בקריאת החשבונית: ${(j.error && j.error.message) || r.status}`);
  const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw L.httpErr(502, 'לא הצלחתי לקרוא את החשבונית. מלא ידנית.');
  const out = JSON.parse(m[0]);
  if (out.account_id && !accounts.find(a => a.id === Number(out.account_id))) delete out.account_id;
  return out;
}

// שאלה כללית (טקסט בלבד)
async function ask(prompt, maxTokens = 600) {
  if (!enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': keyGetter(), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw L.httpErr(502, `שגיאה: ${(j.error && j.error.message) || r.status}`);
  return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
}

module.exports = { enabled, extractInvoice, setKeyGetter, ask };
