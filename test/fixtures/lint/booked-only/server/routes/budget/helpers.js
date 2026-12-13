// The booked filter as the helper writes it: the literal stands here, the rule is on, and the
// statement names is_pending itself, so it stays silent.
/** @param {any} db */
export function bookedTotal(db) {
  return db.prepare(`SELECT SUM(amount) AS total FROM budget_entries WHERE date BETWEEN ? AND ? AND is_pending = 0`);
}
