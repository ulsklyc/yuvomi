// CAL-COLOR-READ fixture (F16): every line marked `read-N` must be reported once, every other
// line must stay silent. Every cal_color a read path delivers reads both pots.
/** @param {any} db @param {number} id */
export function wrong(db, id) {
  const fromTemplate = db.prepare(`SELECT ec.color AS cal_color FROM calendar_events ec WHERE ec.id = ?`).get(id); // read-1
  const fromString = db.prepare('SELECT isub.color AS cal_color FROM x').get(id); // read-2
  return [fromTemplate, fromString];
}

/** @param {any} db @param {number} id */
export function right(db, id) {
  return [
    // Both pots through COALESCE: silent.
    db.prepare(`SELECT COALESCE(ec.color, isub.color) AS cal_color FROM calendar_events ec WHERE ec.id = ?`).get(id),
    db.prepare(`SELECT COALESCE(ec.color,isub.color)  AS  cal_color FROM calendar_events ec WHERE ec.id = ?`).get(id),
    // Another name: silent.
    db.prepare(`SELECT ec.color AS cal_colour FROM calendar_events ec WHERE ec.id = ?`).get(id),
  ];
}
