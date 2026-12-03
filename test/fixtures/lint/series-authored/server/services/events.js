// SERIES-AUTHORED fixture (F16): every line marked `series-N` must be reported once, every other
// line must stay silent. An INSERT INTO calendar_events names series_authored, or is an inbound
// copy with its source as a literal and without the mark.
/** @param {any} db @param {string} source */
export function wrong(db, source) {
  db.prepare(` // series-1
    INSERT INTO calendar_events (title, start_datetime, external_source)
    VALUES (?, ?, ?)`).run('a', 'b', source);
  db.prepare(` // series-2
    INSERT INTO calendar_events (title, external_source, series_authored)
    VALUES (?, 'google', 1)`).run('a');
}

/** @param {any} db */
export function right(db) {
  db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, series_authored)
    VALUES (?, ?, 1)`).run('a', 'b');
  db.prepare(`
    INSERT OR IGNORE INTO calendar_events (title, external_source)
    VALUES (?, 'caldav')`).run('a');
  db.prepare(`INSERT INTO calendar_events_archive (title) VALUES (?)`).run('a');
  db.prepare(`INSERT INTO calendar_event_assignments (event_id) VALUES (?)`).run(1);
}
