// Plans and subjects of the shift schedule, their changes of single dates and
// the own times of a shift.
//
// `schedule_plans`: a timetable or working hours of one person. The versions of
// a plan ("effective from") share `series_id`; `revision` is raised by every
// write, and a save from an older copy is refused. `source_pattern_id` is the
// rotation a plan was converted from, so it is not converted twice.
//
// `schedule_day_changes`: one lesson on one date. `kept_color` and
// `kept_no_room` hold what a lesson showed before its substitute subject was
// deleted, where a title and a room cannot say it.
//
// `schedule_entry_times`: own times of an override or an extra shift, and
// `keep_lessons`, an override that keeps the day's lessons and may stand without
// own times. Both belong to the shift they were set for: another shift type on
// the same row drops them (the two triggers). A later migration that rebuilds
// `schedule_overrides` or `schedule_extra_shifts` needs `foreignKeysOff`, or
// its DROP TABLE deletes these rows by cascade, and has to create the trigger
// of that table again.
export default {
    version: 336,
    description: 'Schedule: plans, subjects, day changes and own times of a shift',
    up: `
      CREATE TABLE schedule_subjects (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name       TEXT    NOT NULL COLLATE NOCASE,
        short_name TEXT,
        room       TEXT,
        teacher    TEXT,
        color      TEXT,
        created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        UNIQUE (user_id, name)
      );

      CREATE TABLE schedule_plans (
        id                    INTEGER PRIMARY KEY AUTOINCREMENT,
        series_id             INTEGER,
        user_id               INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name                  TEXT    NOT NULL,
        category              TEXT    NOT NULL,
        kind                  TEXT    NOT NULL DEFAULT 'timetable' CHECK (kind IN ('timetable', 'times')),
        weeks                 INTEGER NOT NULL DEFAULT 1 CHECK (weeks BETWEEN 1 AND 8),
        anchor_date           TEXT    NOT NULL,
        valid_from            TEXT,
        valid_until           TEXT,
        active                INTEGER NOT NULL DEFAULT 1,
        only_without_others   INTEGER NOT NULL DEFAULT 0,
        pause_school_holidays INTEGER NOT NULL DEFAULT 0,
        pause_public_holidays INTEGER NOT NULL DEFAULT 0,
        counts_as_work        INTEGER NOT NULL DEFAULT 0,
        revision              INTEGER NOT NULL DEFAULT 1,
        source_pattern_id     INTEGER REFERENCES schedule_patterns(id) ON DELETE SET NULL,
        created_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at            TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      CREATE INDEX idx_schedule_plans_user ON schedule_plans(user_id);
      CREATE INDEX idx_schedule_plans_series ON schedule_plans(series_id);
      CREATE INDEX idx_schedule_plans_source_pattern ON schedule_plans(source_pattern_id);

      CREATE TABLE schedule_plan_blocks (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id   INTEGER NOT NULL REFERENCES schedule_plans(id) ON DELETE CASCADE,
        date_from TEXT    NOT NULL,
        date_to   TEXT    NOT NULL
      );
      CREATE INDEX idx_schedule_plan_blocks_plan ON schedule_plan_blocks(plan_id);

      CREATE TABLE schedule_plan_periods (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id    INTEGER NOT NULL REFERENCES schedule_plans(id) ON DELETE CASCADE,
        number     INTEGER NOT NULL,
        start_time TEXT    NOT NULL,
        end_time   TEXT    NOT NULL,
        UNIQUE (plan_id, number)
      );

      CREATE TABLE schedule_plan_items (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        plan_id    INTEGER NOT NULL REFERENCES schedule_plans(id) ON DELETE CASCADE,
        week_index INTEGER,
        weekday    INTEGER,
        date       TEXT,
        period     INTEGER,
        start_time TEXT,
        end_time   TEXT,
        subject_id INTEGER REFERENCES schedule_subjects(id) ON DELETE SET NULL,
        title      TEXT,
        label      TEXT,
        room       TEXT,
        teacher    TEXT,
        color      TEXT
      );
      CREATE INDEX idx_schedule_plan_items_plan ON schedule_plan_items(plan_id);
      CREATE INDEX idx_schedule_plan_items_subject ON schedule_plan_items(subject_id);

      CREATE TABLE schedule_day_changes (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id      INTEGER NOT NULL REFERENCES schedule_plan_items(id) ON DELETE CASCADE,
        date_key     TEXT    NOT NULL,
        cancelled    INTEGER NOT NULL DEFAULT 0,
        subject_id   INTEGER REFERENCES schedule_subjects(id) ON DELETE SET NULL,
        title        TEXT,
        room         TEXT,
        teacher      TEXT,
        start_time   TEXT,
        end_time     TEXT,
        note         TEXT,
        kept_color   TEXT,
        kept_no_room INTEGER NOT NULL DEFAULT 0,
        UNIQUE (item_id, date_key)
      );
      CREATE INDEX idx_schedule_day_changes_subject ON schedule_day_changes(subject_id);

      CREATE TABLE schedule_entry_times (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        override_id  INTEGER UNIQUE REFERENCES schedule_overrides(id) ON DELETE CASCADE,
        extra_id     INTEGER UNIQUE REFERENCES schedule_extra_shifts(id) ON DELETE CASCADE,
        start_time   TEXT,
        end_time     TEXT,
        keep_lessons INTEGER NOT NULL DEFAULT 0,
        CHECK ((override_id IS NULL) <> (extra_id IS NULL)),
        CHECK ((start_time IS NULL) = (end_time IS NULL))
      );

      CREATE TRIGGER trg_schedule_subjects_updated_at AFTER UPDATE ON schedule_subjects FOR EACH ROW BEGIN
        UPDATE schedule_subjects SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = OLD.id; END;
      CREATE TRIGGER trg_schedule_plans_updated_at AFTER UPDATE ON schedule_plans FOR EACH ROW BEGIN
        UPDATE schedule_plans SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = OLD.id; END;
      CREATE TRIGGER trg_schedule_entry_times_override_retyped
      AFTER UPDATE OF shift_type_id ON schedule_overrides
      WHEN OLD.shift_type_id IS NOT NEW.shift_type_id
      BEGIN
        DELETE FROM schedule_entry_times WHERE override_id = OLD.id;
      END;
      CREATE TRIGGER trg_schedule_entry_times_extra_retyped
      AFTER UPDATE OF shift_type_id ON schedule_extra_shifts
      WHEN OLD.shift_type_id IS NOT NEW.shift_type_id
      BEGIN
        DELETE FROM schedule_entry_times WHERE extra_id = OLD.id;
      END;
    `,
  };
