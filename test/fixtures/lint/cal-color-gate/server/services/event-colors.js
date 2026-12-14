// CAL-COLOR-GATE fixture (F16): every line marked `gate-N` must be reported once, every other
// line must stay silent. The inbound colour gate hangs on color_modified.
/** @param {any} db */
export function wrong(db) {
  const byUser = db.prepare(`UPDATE calendar_events SET color = CASE WHEN user_modified = 0 THEN ? ELSE color END WHERE id = ?`); // gate-1
  const byAnyEdit = db.prepare('UPDATE calendar_events SET color = CASE WHEN modified = 0 THEN ? ELSE color END WHERE id = ?'); // gate-2
  return [byUser, byAnyEdit];
}

/** @param {any} db */
export function right(db) {
  return [
    // The gate on color_modified: silent.
    db.prepare(`UPDATE calendar_events SET color = CASE WHEN color_modified = 0 THEN ? ELSE color END WHERE id = ?`),
    // The gate on another column sets another column: silent.
    db.prepare(`UPDATE calendar_events SET color = CASE WHEN user_modified = 0 THEN ? ELSE title END WHERE id = ?`),
  ];
}
