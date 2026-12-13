// CAL-SELECTION fixture (F16): every line marked `selection-N` must be reported once, every other
// line must stay silent. The selection is written in a loop over eventCalendars().
/** @param {any[]} list */
function eventCalendars(list) { return list; }

/** @param {any} db @param {any[]} calendars */
export function wrong(db, calendars) {
  for (const cal of calendars) {
    db.prepare(` // selection-1
      INSERT INTO caldav_calendar_selection (account_id, calendar_url) VALUES (?, ?)`).run(1, cal.url);
  }
  db.prepare('INSERT OR REPLACE INTO caldav_calendar_selection (account_id) VALUES (?)').run(1); // selection-2
}

/** @param {any} db @param {any[]} calendars */
export function right(db, calendars) {
  for (const cal of eventCalendars(calendars)) {
    db.prepare(`
      INSERT INTO caldav_calendar_selection (account_id, calendar_url) VALUES (?, ?)`).run(1, cal.url);
  }
  db.prepare('DELETE FROM caldav_calendar_selection WHERE account_id = ?').run(1);
  db.prepare('UPDATE caldav_calendar_selection SET enabled = 0').run();
}
