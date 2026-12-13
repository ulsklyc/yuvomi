// HEALTH-SCOPE fixture (F16): every line marked `scope-N` must be reported once, every other
// line must stay silent. A health route scopes a child row through writableChild()/writableClause().
/** @param {any} db @param {number} id */
export function wrong(db, id) {
  const byChild = db.prepare('SELECT * FROM care_tasks m WHERE m.user_id = ?').all(id); // scope-1
  const byOwner = db.prepare(`SELECT * FROM care_tasks s WHERE s.id = ? AND s.user_id = ?`).all(id, id); // scope-2
  return [byChild, byOwner];
}

/** @param {any} db @param {string} alias @param {number} id */
export function right(db, alias, id) {
  return [
    // No alias: the bare column stays silent.
    db.prepare('SELECT * FROM care_tasks WHERE user_id = ?').all(id),
    db.prepare('SELECT * FROM care_tasks m WHERE m.user_id IN (?)').all(id),
    // The scope comes from writableClause(): the alias is interpolated, no literal alias.
    db.prepare(`SELECT * FROM care_tasks WHERE ${alias}.user_id = ?`).all(id),
  ];
}
