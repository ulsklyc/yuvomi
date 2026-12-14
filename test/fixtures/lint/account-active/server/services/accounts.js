// ACCOUNT-ACTIVE fixture (F16): every line marked `active-N` must be reported once, every other
// line must stay silent. Ask activeAccountSql() whether an account is active.
import { activeAccountSql } from './account-state.js';

/** @param {any} db @param {any} row */
export function wrong(db, row) {
  const column = db.prepare('SELECT deactivated_at FROM users'); // active-1
  const template = db.prepare(`SELECT id FROM users u WHERE u.deactivated_at IS NULL`); // active-2
  const read = row.deactivated_at; // active-3
  const answer = { deactivated_at: null }; // active-4
  return [column, template, read, answer];
}

/** @param {any} row */
export function right(row) {
  return [
    // The predicate comes from account-state.js: silent.
    activeAccountSql('u'),
    // Another word, and a comment naming the column: silent.
    row.deactivated,
  ];
}
