// Per-day schedule override entries (#1566): an override replaces a day with
// an ordered list of shift entries, each optionally carrying its own start and
// end times that override the shift type's times for that entry only. Zero
// entries means an explicit free day (same meaning as shift_type_id IS NULL).
//
// `schedule_override_entries.shift_type_id` uses ON DELETE RESTRICT to match
// schedule_overrides, schedule_pattern_days and schedule_extra_shifts: deleting
// a shift type that is still referenced must fail with 409 rather than silently
// dropping an entry from a user's day.
//
// `schedule_reminder_entries` gains `override_entry_id` so multiple timed
// entries on the same override day each receive their own reminder anchor
// instead of colliding on (user_id, date_key, 0).
export default {
  version: 336,
  description: 'Schedule: per-day override entries with optional custom times (#1566)',
  up: `
    CREATE TABLE schedule_override_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      override_id INTEGER NOT NULL REFERENCES schedule_overrides(id) ON DELETE CASCADE,
      position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
      shift_type_id INTEGER NOT NULL REFERENCES schedule_shift_types(id) ON DELETE RESTRICT,
      start_time TEXT,
      end_time TEXT,
      CHECK ((start_time IS NULL) = (end_time IS NULL))
    );
    CREATE INDEX idx_schedule_override_entries_override ON schedule_override_entries(override_id, position);

    INSERT INTO schedule_override_entries (override_id, position, shift_type_id, start_time, end_time)
      SELECT id, 0, shift_type_id, NULL, NULL
      FROM schedule_overrides
      WHERE shift_type_id IS NOT NULL
      ORDER BY id;

    ALTER TABLE schedule_reminder_entries ADD COLUMN override_entry_id INTEGER;
    -- An override day's anchor moves onto its one entry, so the next sync finds it
    -- again instead of dropping a reminder that is already on screen.
    UPDATE schedule_reminder_entries SET override_entry_id = (
      SELECT e.id FROM schedule_override_entries e
      JOIN schedule_overrides o ON o.id = e.override_id
      WHERE o.user_id = schedule_reminder_entries.user_id
        AND o.date_key = schedule_reminder_entries.date_key
        AND e.shift_type_id = schedule_reminder_entries.shift_type_id
    ) WHERE pattern_day_id IS NULL;
    DROP INDEX idx_schedule_reminder_entries_slot;
    CREATE UNIQUE INDEX idx_schedule_reminder_entries_slot
      ON schedule_reminder_entries(user_id, date_key, COALESCE(pattern_day_id, 0), COALESCE(override_entry_id, 0));
  `,
};
