// GET-LATE-WRITE fixture (F16): markSeen() and saveTokens() write, read() only reads - the routes
// in ../routes/reports.js reach them through `import * as store`.
/** @type {{ prepare: (sql: string) => { sql: string, run: () => void, all: () => any[] } }} */
const db = { prepare: (sql) => ({ sql, run: () => {}, all: () => [] }) };

/** @param {string} id @returns {any[]} */
export function read(id) {
  return db.prepare('SELECT id FROM report_rows WHERE id = ?').all();
}

/** @param {unknown[]} rows @returns {unknown[]} */
export function markSeen(rows) {
  db.prepare('INSERT INTO report_seen (id) VALUES (?)').run();
  return rows;
}

/** @param {unknown[]} tokens @returns {unknown[]} */
export function saveTokens(tokens) {
  db.prepare('INSERT INTO report_tokens (token) VALUES (?)').run();
  return tokens;
}

/** @returns {{ on: (event: string, callback: () => void) => void }} */
export function client() {
  return { on: () => {} };
}
