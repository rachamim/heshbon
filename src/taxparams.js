// פרמטרי מס לפי שנה. ערכי 2026 נלקחו מלוח העזר של רשות המסים (אחרי ריווח המדרגות, 31.3.2026)
// ומאתר המוסד לביטוח לאומי (שיעורים ותקרות מ־1.1.2026). אפשר לערוך אותם מתוך המסך "הגדרות".
// כל הסכומים בשקלים (לא באגורות) לטובת קריאוּת.

const PARAMS = {
  2024: {
    section3t: 6.91, // ריבית מינימלית להלוואה לצד קשור (סעיף 3(ט))
    vatRate: 17,
    brackets: [[7010, 10], [10060, 14], [16150, 20], [22440, 31], [46690, 35], [Infinity, 47]],
    surtaxMonthly: 60130, surtaxRate: 3,
    creditPointValue: 242,
    pensionCreditCeiling: 9700, pensionCreditRate: 35, pensionCreditMaxPct: 7,
    ni: { reducedCeiling: 7522, maxIncome: 49030,
      employee: { reducedNI: 0.4, reducedHealth: 3.1, fullNI: 7, fullHealth: 5 },
      employer: { reduced: 3.55, full: 7.6 } },
    deadlines: { vat: 19, advance: 19, withholding: 15, ni: 15 }
  },
  2025: {
    section3t: 6.69,
    vatRate: 18,
    // מדרגות מס חודשיות על הכנסה מיגיעה אישית
    brackets: [[7010, 10], [10060, 14], [16150, 20], [22440, 31], [46690, 35], [Infinity, 47]],
    surtaxMonthly: 60130, surtaxRate: 3,
    creditPointValue: 242,
    pensionCreditCeiling: 9700, pensionCreditRate: 35, pensionCreditMaxPct: 7,
    ni: { reducedCeiling: 7522, maxIncome: 50695,
      employee: { reducedNI: 1.04, reducedHealth: 3.23, fullNI: 7, fullHealth: 5.17 },
      employer: { reduced: 4.51, full: 7.6 } },
    deadlines: { vat: 19, advance: 19, withholding: 15, ni: 15 }
  },
  2026: {
    section3t: 6.53, // פורסם בק"ת 12151, התשפ"ו
    vatRate: 18,
    brackets: [[7010, 10], [10060, 14], [19000, 20], [25100, 31], [46690, 35], [Infinity, 47]],
    surtaxMonthly: 60130, surtaxRate: 3,
    creditPointValue: 242,
    pensionCreditCeiling: 9700, pensionCreditRate: 35, pensionCreditMaxPct: 7,
    ni: { reducedCeiling: 7703, maxIncome: 51910,
      employee: { reducedNI: 1.04, reducedHealth: 3.23, fullNI: 7, fullHealth: 5.17 },
      employer: { reduced: 4.51, full: 7.6 } },
    deadlines: { vat: 19, advance: 19, withholding: 15, ni: 15 }
  }
};

function seed(db) {
  const ins = db.prepare('INSERT OR IGNORE INTO tax_params(year, data) VALUES (?, ?)');
  for (const [y, p] of Object.entries(PARAMS)) ins.run(Number(y), JSON.stringify(p, (k, v) => v === Infinity ? 'Infinity' : v));
}

function get(db, year) {
  let row = db.prepare('SELECT data FROM tax_params WHERE year = ?').get(year);
  if (!row) row = db.prepare('SELECT data FROM tax_params WHERE year <= ? ORDER BY year DESC LIMIT 1').get(year)
    || db.prepare('SELECT data FROM tax_params ORDER BY year DESC LIMIT 1').get();
  return JSON.parse(row.data, (k, v) => v === 'Infinity' ? Infinity : v);
}

function save(db, year, data) {
  db.prepare('INSERT INTO tax_params(year, data) VALUES (?, ?) ON CONFLICT(year) DO UPDATE SET data = excluded.data')
    .run(year, JSON.stringify(data, (k, v) => v === Infinity ? 'Infinity' : v));
}

module.exports = { PARAMS, seed, get, save };
