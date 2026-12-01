// BOOKED-ONLY fixture (F16): every line marked `booked-N` must be reported once, every other
// line must stay silent. A sum over budget_entries leaves out pending bookings.
/** @param {string} alias @returns {string} */
const bookedOnly = (alias = '') => `${alias}is_pending = 0`;

/** @param {any} db */
export function wrong(db) {
  const total = db.prepare(`SELECT SUM(amount) AS total FROM budget_entries WHERE date BETWEEN ? AND ?`); // booked-1
  const sum = db.prepare('SELECT SUM(amount) FROM budget_entries'); // booked-2
  return [total, sum];
}

/** @param {any} db */
export function right(db) {
  return [
    // The filter comes from bookedOnly(): silent.
    db.prepare(`SELECT SUM(amount) AS total FROM budget_entries WHERE date BETWEEN ? AND ${bookedOnly()}`),
    db.prepare(`SELECT SUM(e.amount) AS total FROM budget_entries e WHERE ${bookedOnly('e')}`),
    // The statement names is_pending itself: silent.
    db.prepare(`SELECT SUM(amount) AS total FROM budget_entries WHERE date BETWEEN ? AND ? AND is_pending = 1`),
    // Another table, and a select without a sum: silent.
    db.prepare(`SELECT SUM(amount) AS total FROM budget_plans WHERE month = ?`),
    db.prepare('SELECT amount FROM budget_entries WHERE date = ?'),
  ];
}
