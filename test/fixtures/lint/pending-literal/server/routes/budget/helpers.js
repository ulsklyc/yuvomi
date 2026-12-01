// The rule is on under the planned, entry and stats routes only: the literal filter in the
// helper stays silent, it is the one source the others use.
/** @param {any} db */
export function bookedOnlySql(db) {
  return db.prepare('SELECT id FROM budget_entries WHERE is_pending = 0');
}
