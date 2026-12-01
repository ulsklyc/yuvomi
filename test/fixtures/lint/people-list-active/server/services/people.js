// PEOPLE-LIST-ACTIVE fixture (F16): every line marked `active-N` must be reported once, every
// other line must stay silent. The list without the predicate leaves former accounts out through
// activeAccountSql().
import { activeAccountSql } from './account-state.js';
import { householdMemberSql } from './household-members.js';

/** @param {any} db */
export function wrong(db) {
  const everyone = db.prepare(`SELECT u.id FROM users u WHERE ${activeAccountSql('u')}`).all(); // active-1
  const kept = db.prepare(`SELECT u.id, u.email FROM users u WHERE ${activeAccountSql('u')}`); // active-2
  return [everyone, kept];
}

/** @param {any} db */
export function right(db) {
  return [
    // The predicate next to the same filter: silent.
    db.prepare(`SELECT u.id FROM users u WHERE ${householdMemberSql('u')} AND ${activeAccountSql('u')}`).all(),
  ];
}
