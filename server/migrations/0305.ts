export default {
    version: 305,
    description: 'notifications: a personal daily summary at a time of your choice (#3798)',
    // One row per account that ever set one up; no row means off. `locale` is the
    // language of the device that saved the setting, NULL reads the household's.
    // `last_day` is the household day already dealt with: it is written BEFORE the
    // summary goes out, so a restart in between never sends a second one.
    up: `
      CREATE TABLE daily_summary_settings (
        user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled    INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        send_time  TEXT    NOT NULL DEFAULT '07:00',
        locale     TEXT,
        last_day   TEXT,
        attempts   INTEGER NOT NULL DEFAULT 0,
        retry_at   TEXT,
        updated_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `,
  };
