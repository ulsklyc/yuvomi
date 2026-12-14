// CAL-UPLOAD-FLAG fixture (F16): every line marked `flag-N` must be reported once, every other
// line must stay silent. An UPDATE of calendar_events that gives external_source a provider sets
// color_modified as well.
/** @type {{ prepare: (sql: string) => { sql: string, run: () => void } }} */
const db = { prepare: (sql) => ({ sql, run: () => {} }) };

export function wrong() {
  db.prepare('UPDATE calendar_events SET external_source = ? WHERE id = ?').run(); // flag-1
  db.prepare(`UPDATE calendar_events SET color = ?, external_source = 'apple' WHERE id = ?`).run(); // flag-2
}

export function right() {
  // The flag in the SET list, a release back to 'local', and another table: silent.
  db.prepare('UPDATE calendar_events SET color = ?, color_modified = 1, external_source = ? WHERE id = ?').run();
  db.prepare(`UPDATE calendar_events SET external_source = 'local' WHERE id = ?`).run();
  db.prepare('UPDATE calendar_events_archive SET external_source = ? WHERE id = ?').run();
}
