// Lint fixture (phase 1b, section D; withTx since phase 2, F6): twelve findings of the transaction rules.
// better-sqlite3 throws on a returned promise and rolls back; code after the
// first await runs outside any transaction. Blind spots: a function from another file or a
// member, an aliased import of withTx, a synchronous function that returns a promise; the thenable
// guard in db.transaction() and withTx() catches these when they run.
const db = { transaction: (/** @type {Function} */ fn) => fn, prepare: (/** @type {string} */ sql) => ({ sql, run() {} }) };
db.transaction(async () => { await 1; db.prepare('x').run(); })();                // tx-async
db.transaction(() => { db.prepare('x').run(); })();                                // allowed
db.transaction(function () { const g = async () => { await 2; }; return g(); })(); // tx-await
// withTx() from server/db/tx.ts stands under the same two rules (it throws on a returned promise as well).
const withTx = (/** @type {object} */ conn, /** @type {Function} */ fn) => fn(conn);
withTx(db, async () => { await 1; db.prepare('x').run(); });                       // tx-async
withTx(db, () => { db.prepare('x').run(); });                                      // allowed
withTx(db, function () { const g = async () => { await 2; }; return g(); });       // tx-await
// TX-MANUAL (phase 2, F6b): a transaction statement written by hand, one line per spelling.
const conn = { exec: (/** @type {string} */ sql) => sql, prepare: db.prepare }; const name = 'x';
conn.exec('BEGIN');                                                                // tx-manual, string literal
conn.exec(`SAVEPOINT ${name}`);                                                    // tx-manual, template literal
conn.prepare('BEGIN IMMEDIATE').run();                                             // tx-manual, prepare with a string literal
conn.prepare(`ROLLBACK TO ${name}`).run();                                         // tx-manual, prepare with a template literal
conn.exec('SELECT 1');                                                             // allowed
conn.exec(`CREATE TABLE ${name} (id)`);                                            // allowed
// Passed by name (#2686): the argument is reported, the function may be fine for its other callers.
async function declared() { await 3; }
const stored = async () => 4; const alias = stored;
const nested = () => { const g = async () => { await 5; }; return g(); };
const plain = () => db.prepare('x').run();
db.transaction(declared);                                                          // tx-async, a declaration
withTx(db, stored);                                                                // tx-async, a constant
withTx(db, alias);                                                                 // tx-async, over an alias
db.transaction(nested);                                                            // tx-await, by name
withTx(db, plain);                                                                 // allowed
(function (/** @type {Function} */ stored) { withTx(db, stored); })(plain);        // allowed: a parameter of the same name
await stored(); await declared();                                                  // allowed: no transaction
let later = async () => 6; later = async () => 7;
withTx(db, later);                                                                 // allowed: assigned again, the name stands for no one function
