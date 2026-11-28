// מתאם קטן מעל SQLite המובנה ב־Node (node:sqlite) — בלי רכיבים שצריך לקמפל.
// כך התוכנה רצה בכל מחשב Windows בלי התקנות.
const { DatabaseSync } = require('node:sqlite');

class Database {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.depth = 0;
  }
  exec(sql) { this.db.exec(sql); return this; }
  pragma(s) { this.db.exec(`PRAGMA ${s}`); }
  prepare(sql) {
    const st = this.db.prepare(sql);
    // כמו better-sqlite3: מתעלמים משדות נוספים באובייקט הפרמטרים
    if (st.setAllowUnknownNamedParameters) st.setAllowUnknownNamedParameters(true);
    const fix = (args) => args.map(a => (a === undefined ? null : typeof a === 'boolean' ? (a ? 1 : 0) : a));
    const isObj = (a) => a && typeof a === 'object' && !Buffer.isBuffer(a) && !(a instanceof Uint8Array);
    // ב־node:sqlite אובייקט הפרמטרים בשם חייב להיות ראשון (ב־better-sqlite3 הוא יכול להיות בכל מקום)
    const fixObj = (args) => {
      const i = args.findIndex(isObj);
      if (i < 0) return fix(args);
      const named = Object.fromEntries(Object.entries(args[i]).map(([k, v]) => [k, v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v]));
      return [named, ...fix(args.filter((_, j) => j !== i))];
    };
    return {
      run: (...a) => { const r = st.run(...fixObj(a)); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
      get: (...a) => st.get(...fixObj(a)),
      all: (...a) => st.all(...fixObj(a)),
    };
  }
  // טרנזקציה (תומך גם בקינון בעזרת SAVEPOINT)
  transaction(fn) {
    return (...args) => {
      const name = `sp${this.depth}`;
      this.db.exec(this.depth === 0 ? 'BEGIN' : `SAVEPOINT ${name}`);
      this.depth++;
      try {
        const r = fn(...args);
        this.depth--;
        this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
        return r;
      } catch (e) {
        this.depth--;
        this.db.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
        throw e;
      }
    };
  }
  // גיבוי לקובץ
  backup(file) {
    return new Promise((resolve, reject) => {
      try {
        require('fs').rmSync(file, { force: true });
        this.db.prepare('VACUUM INTO ?').run(file);
        resolve();
      } catch (e) { reject(e); }
    });
  }
  close() { this.db.close(); }
}

module.exports = Database;
