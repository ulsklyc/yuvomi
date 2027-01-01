// Deleted occurrences of a series in a CalDAV calendar that are not yet written
// into its object (#1711).
//
// `reach` 'this' is one occurrence, 'following' it and all later ones.
// `recurrence_id` is the key of the chosen occurrence, `day` the day its changed
// occurrence row is named by, `until_day` the local end of the shortened series.
// `failed` is set once a write did not get through; the app then says so.
// A row goes when the object on the server holds the change, or with its series.
export default {
    version: 336,
    description: 'Calendar: exclusions of synced occurrences that wait for the CalDAV server (#1711)',
    up: `
      CREATE TABLE calendar_pending_exclusions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id      INTEGER NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
        reach         TEXT    NOT NULL CHECK(reach IN ('this', 'following')),
        recurrence_id TEXT    NOT NULL,
        day           TEXT    NOT NULL,
        until_day     TEXT,
        failed        INTEGER NOT NULL DEFAULT 0,
        created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE(event_id, reach, recurrence_id)
      );
    `,
  };
