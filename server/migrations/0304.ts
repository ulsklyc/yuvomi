export default {
    version: 304,
    description: 'calendar: default people and visibility on an own calendar (#3793)',
    // What the event form presets for a new event in this calendar. `all` is what
    // a new event starts with anyway, so it is also "no default". The people
    // have the shape of those of a synced calendar (migration 265).
    up: `
      ALTER TABLE local_calendars ADD COLUMN default_visibility TEXT NOT NULL DEFAULT 'all'
        CHECK (default_visibility IN ('all', 'assignees', 'private'));

      CREATE TABLE local_calendar_assignees (
        calendar_id INTEGER NOT NULL REFERENCES local_calendars(id) ON DELETE CASCADE,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (calendar_id, user_id)
      );
      CREATE INDEX idx_local_calendar_assignees_user ON local_calendar_assignees(user_id);
    `,
  };
