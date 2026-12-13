// PENDING-LITERAL fixture (F16): every line marked `pending-N` must be reported once, every
// other line must stay silent. The budget routes leave out pending bookings through bookedOnly().
/** @param {string} alias @returns {string} */
const bookedOnly = (alias = '') => `${alias}is_pending = 0`;

/** @param {any} db */
export function wrong(db) {
  const filtered = db.prepare(`SELECT id FROM budget_entries WHERE is_pending = 0`); // pending-1
  const aliased = db.prepare('SELECT id FROM budget_entries e WHERE e.date > ? AND e.is_pending = 0'); // pending-2
  return [filtered, aliased];
}

/** @param {any} db */
export function right(db) {
  return [
    // The filter comes from bookedOnly(): silent.
    db.prepare(`SELECT id FROM budget_entries WHERE date > ? AND ${bookedOnly()}`),
    // A write, not a read: silent.
    db.prepare('UPDATE budget_entries SET is_pending = 0 WHERE id = ?'),
    // The pending figure itself: silent.
    db.prepare(`SELECT id FROM budget_entries WHERE date > ? AND is_pending = 1`),
  ];
}
