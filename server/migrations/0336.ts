export default {
    version: 336,
    description: 'Housekeeping: a worker without billing (#1704)',
    // DROP TABLE would otherwise run ON DELETE SET NULL on every visit.
    foreignKeysOff: true,
    // SQLite cannot widen a CHECK in place. The columns keep their order.
    up: `
      CREATE TABLE housekeeping_workers_new (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id          INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        daily_rate       REAL    NOT NULL DEFAULT 0 CHECK(daily_rate >= 0),
        payment_schedule TEXT    NOT NULL DEFAULT 'monthly'
                                  CHECK(payment_schedule IN ('daily', 'twice_monthly', 'monthly')),
        notes            TEXT,
        created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      , calendar_color TEXT NOT NULL DEFAULT '#7C3AED', rate_type TEXT NOT NULL DEFAULT 'daily'
        CHECK(rate_type IN ('daily', 'hourly', 'none')), hourly_rate REAL NOT NULL DEFAULT 0 CHECK(hourly_rate >= 0));
      INSERT INTO housekeeping_workers_new SELECT * FROM housekeeping_workers;
      -- The id high-water mark goes with the table: a removed worker's id is not handed out again.
      DELETE FROM sqlite_sequence WHERE name = 'housekeeping_workers_new';
      INSERT INTO sqlite_sequence (name, seq)
        SELECT 'housekeeping_workers_new', seq FROM sqlite_sequence WHERE name = 'housekeeping_workers';
      DROP TABLE housekeeping_workers;
      ALTER TABLE housekeeping_workers_new RENAME TO housekeeping_workers;
      CREATE INDEX idx_housekeeping_workers_user ON housekeeping_workers(user_id);
      CREATE TRIGGER trg_housekeeping_workers_updated_at
        AFTER UPDATE ON housekeeping_workers FOR EACH ROW
        BEGIN UPDATE housekeeping_workers SET updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = OLD.id; END;
    `,
  };
