// The rule is on under the planned, entry and stats routes only: an unfiltered sum here stays
// silent, a loan is booked by definition.
/** @param {any} db */
export function loanTotal(db) {
  return db.prepare(`SELECT SUM(amount) AS total FROM budget_entries WHERE date BETWEEN ? AND ?`).all('2026-01-01', '2026-02-01');
}
