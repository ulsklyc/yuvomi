// MEMBER-ORDER fixture (F16): every line marked `order-N` must be reported once, every other
// line must stay silent. A list of people is ordered by memberOrderSql().
import { memberOrderSql } from './household-members.js';

/** @param {any} db */
export function wrong(db) {
  const byName = db.prepare('SELECT * FROM users u ORDER BY u.display_name'); // order-1
  const collated = db.prepare(`SELECT * FROM users u ORDER BY u.display_name COLLATE NOCASE`); // order-2
  const continued = db.prepare(` // order-3
    SELECT u.id, gm.role
    FROM users u JOIN group_members gm ON gm.user_id = u.id
    ORDER BY gm.role,
      u.display_name`);
  return [byName, collated, continued];
}

/** @param {any} db */
export function right(db) {
  return [
    // The order comes from memberOrderSql(): silent.
    db.prepare(`SELECT * FROM users u ORDER BY ${memberOrderSql('u')}`),
    // display_name in the select list, another column in the order: silent.
    db.prepare('SELECT u.display_name FROM users u ORDER BY u.id'),
    db.prepare(`SELECT * FROM users u ORDER BY u.created_at`),
  ];
}
