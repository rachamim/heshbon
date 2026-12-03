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
{"notice": "אם זה מכתב מרשות (מע\"מ, מס הכנסה, ביטוח לאומי, הוצאה לפועל, עירייה) ולא חשבונית — תיאור קצר, למשל: צו עיקול — מע\"מ / דרישת תשלום — ביטוח לאומי / התראה לפני עיקול — מס הכנסה; אחרת null", "doc_type": "invoice לחשבונית מס / receipt לקבלה בלבד / bill לחשבון או דרישה לתשלום שעוד לא שולמו (חשמל, מים, ארנונה, גז, טלפון, אגרת רישוי רכב, דוח חנייה או תנועה, קנס, דרישת מס) / work_order להזמנת עבודה או הצעת מחיר / other לכל דבר אחר (תמונה אישית, פרסומת, מסמך שאינו כספי)", "buyer_name": "שם הלקוח שהמסמך הוצא לו", "buyer_tax_id": "ח.פ או ת.ז של הלקוח אם מופיע", "currency": "קוד המטבע של הסכומים במסמך: ILS לשקלים, USD, EUR, GBP וכו'", "card_last4": "4 הספרות האחרונות של כרטיס האשראי שבו שולם, אם מופיעות, אחרת ריק", "card_last4_alt": "אם מופיעים במסמך שני מספרי כרטיס (למשל מספר ארנק דיגיטלי Google Pay / Apple Pay / אסימון, ולידו מספר הכרטיס) — 4 הספרות של המספר השני, אחרת ריק", "card_wallet": "true אם שולם בארנק דיגיטלי (Google Pay, Apple Pay, Samsung Pay, Bit, Pay), אחרת false", "due_date": "YYYY-MM-DD מועד אחרון לתשלום, אם מופיע", "pay_ref": "מספר לתשלום שמופיע במסמך: מספר חוזה / מספר נכס / מספר דוח / מספר רכב / קוד אינטרנט, אחרת ריק", "bill_kind": "רק לחשבון לתשלום: electricity / water / arnona / gas / phone / vehicle_license / fine / tax / insurance / other", "supplier_name": "", "supplier_tax_id": "ח.פ/ע.מ של הספק, 9 ספרות", "invoice_number": "", "date": "YYYY-MM-DD", "total": מספר כולל מע"מ, "vat": סכום המע"מ, "allocation_number": "מספר הקצאה אם מופיע, אחרת ריק", "description": "תיאור קצר של מה נקנה", "account_id": המספר מהרשימה שמתאים ביותר לסוג ההוצאה, "account_sure": true אם ברור מהמסמך מה נקנה ולאיזה סעיף זה שייך, false אם זה ניחוש, "vat_deductible_pct": 100 או 66.67 (הוצאות שוטפות של רכב פרטי — דלק, תיקונים; טלפון נייד) או 0 (כיבוד, מתנות, וגם קנייה או ליסינג של רכב פרטי — אין קיזוז לפי תקנה 14)}
רשימת חשבונות ההוצאה:
${accList}`;
  const body = {
    model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    max_tokens: 1000,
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

// קריאת הסכם העסקה (PDF / תמונה / Word לא נתמך) והחזרת התנאים
async function extractAgreement(buffer, mimeType) {
  if (!enabled()) return null;
  const isPdf = /pdf/i.test(mimeType);
  if (!isPdf && !/^image\//i.test(mimeType)) throw L.httpErr(400, 'אפשר לקרוא הסכם רק מ-PDF או תמונה');
  const prompt = `זה הסכם העסקה / מכתב תנאים של עובד בישראל. החזר JSON בלבד בשדות (null אם לא מופיע):
{"name": "", "id_number": "", "position": "", "start_date": "YYYY-MM-DD", "pay_type": "monthly או hourly", "base_salary": שכר ברוטו חודשי בש"ח, "hourly_rate": תעריף לשעה, "hours_per_month": שעות בחודש,
"travel_monthly": החזר נסיעות חודשי בש"ח, "other_allowances": תוספות קבועות חודשיות אחרות בש"ח, "car_value": שווי רכב חודשי, "vacation_days": ימי חופשה בשנה, "recuperation_days": ימי הבראה בשנה,
"pension_employee_pct": אחוז הפרשת עובד לפנסיה, "pension_employer_pct": אחוז הפרשת מעסיק לתגמולים, "severance_pct": אחוז פיצויים, "study_employee_pct": קרן השתלמות עובד, "study_employer_pct": קרן השתלמות מעסיק,
"pension_fund": "שם קופת הפנסיה", "study_fund": "שם קרן ההשתלמות", "summary": "3-5 שורות בעברית: עיקרי התנאים, כולל דברים מיוחדים (בונוסים, שעות נוספות, סעיף 14, הודעה מוקדמת)"}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': keyGetter(), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: 1200, messages: [{ role: 'user', content: [
      isPdf ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } }
        : { type: 'image', source: { type: 'base64', media_type: mimeType.toLowerCase().replace('jpg', 'jpeg'), data: buffer.toString('base64') } },
      { type: 'text', text: prompt }] }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw L.httpErr(502, `שגיאה בקריאת ההסכם: ${(j.error && j.error.message) || r.status}`);
  const m = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('').match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : null;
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
  const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  // תשובה בלי טקסט — מדווחים למה (למשל max_tokens נגמר על חשיבה), במקום להחזיר ריק בשקט
  if (!text.trim()) throw L.httpErr(502, `המודל החזיר תשובה בלי טקסט (stop_reason=${j.stop_reason}; תוכן: ${(j.content || []).map(c => c.type).join(',') || 'אין'}; max_tokens=${maxTokens})`);
  return text;
}

// שאלה עם מסמך מצורף (PDF/תמונה) — למכתבים מרשויות
async function askWithFile(prompt, buffer, mimeType, maxTokens = 2500) {
  if (!enabled()) throw L.httpErr(400, 'קריאה אוטומטית לא מופעלת');
  const content = [];
  if (buffer) content.push(mimeType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } }
    : { type: 'image', source: { type: 'base64', media_type: mimeType || 'image/jpeg', data: buffer.toString('base64') } });
  content.push({ type: 'text', text: prompt });
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': keyGetter(), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: maxTokens, messages: [{ role: 'user', content }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw L.httpErr(502, `שגיאה: ${(j.error && j.error.message) || r.status}`);
  return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
}

module.exports = { enabled, extractInvoice, setKeyGetter, ask, askWithFile, extractAgreement };
