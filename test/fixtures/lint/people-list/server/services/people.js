// PEOPLE-LIST fixture (F16): every line marked `people-N` must be reported once, every other line
// must stay silent. A list of people from users goes through householdMemberSql(), and its query
// names no activeAccountSql().
import { householdMemberSql } from './household-members.js';

/** @param {any} db */
export function wrong(db) {
  const everyone = db.prepare('SELECT id, display_name FROM users').all(); // people-1
  const kept = db.prepare(`SELECT u.id FROM users u WHERE u.active = 1`); // people-2
  return [everyone, kept];
}

/** @param {any} db */
export function right(db) {
  return [
    // The predicate in the WHERE of the leading users table: silent.
    db.prepare(`SELECT u.id FROM users u WHERE ${householdMemberSql('u')}`).all(),
    // One row, and a list of records that joins users for a name: silent.
    db.prepare('SELECT id FROM users WHERE id = ?').get(1),
    db.prepare(`SELECT t.id, u.display_name FROM tasks t JOIN users u ON u.id = t.user_id`).all(),
  ];
}
