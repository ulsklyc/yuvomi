// The rule is on under server/routes/health/ only: the same scope in a sibling route stays
// silent, because an ordinary route scopes a row by its own id.
/** @param {any} db @param {number} id */
export function otherRows(db, id) {
  return db.prepare(`SELECT * FROM care_tasks m WHERE m.user_id = ?`).all(id);
}
