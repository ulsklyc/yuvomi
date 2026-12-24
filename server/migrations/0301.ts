// The change feed of the Health API (#1002). `health_changes` is the order in
// which vitals and activities were written and removed: `seq` only grows, so a
// position in it cannot tie the way `updated_at` (whole seconds) does. A row has
// one live entry (removed = 0), rewritten on every change. A removal entry
// (removed = 1) says who could read the row when it went: deleted, or taken out
// of sharing. It carries no health values and no foreign key, so it outlives the
// row and the account. Triggers, so that every way a row changes is covered,
// cascades included. The 90 days in the delete trigger are FEED_RETENTION_DAYS
// (server/services/health-fields.js); a migration cannot import a value that may change.
export default {
  version: 301,
  description: 'Health: change feed for vitals and activities (#1002)',
  up: `
    CREATE TABLE health_changes (
      seq        INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT    NOT NULL CHECK(kind IN ('vital', 'activity')),
      row_id     INTEGER NOT NULL,
      removed    INTEGER NOT NULL DEFAULT 0,
      user_id    INTEGER,
      visibility TEXT,
      changed_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    );
    CREATE INDEX idx_health_changes_row ON health_changes(kind, row_id);
    CREATE INDEX idx_health_changes_removed ON health_changes(changed_at) WHERE removed = 1;

    -- One row, written on first use. 'secret' seals the cursors, 'epoch' changes
    -- with every restore.
    CREATE TABLE health_feed_state (
      id          INTEGER PRIMARY KEY CHECK(id = 1),
      epoch       TEXT    NOT NULL,
      secret      TEXT    NOT NULL,
      restored_at TEXT
    );

    INSERT INTO health_changes (kind, row_id, changed_at)
      SELECT kind, id, updated_at FROM (
        SELECT 'vital' AS kind, id, updated_at FROM health_vitals
        UNION ALL
        SELECT 'activity', id, updated_at FROM health_activities
      ) ORDER BY updated_at, kind, id;

    CREATE TRIGGER trg_health_vitals_feed_ai AFTER INSERT ON health_vitals BEGIN
      INSERT INTO health_changes (kind, row_id) VALUES ('vital', NEW.id);
    END;

    CREATE TRIGGER trg_health_vitals_feed_au AFTER UPDATE ON health_vitals BEGIN
      DELETE FROM health_changes WHERE kind = 'vital' AND row_id = OLD.id
        AND (removed = 0 OR (OLD.visibility = 'family' AND NEW.visibility <> 'family' AND visibility = 'family'));
      INSERT INTO health_changes (kind, row_id, removed, user_id, visibility)
        SELECT 'vital', OLD.id, 1, OLD.user_id, 'family'
        WHERE OLD.visibility = 'family' AND NEW.visibility <> 'family';
      INSERT INTO health_changes (kind, row_id) VALUES ('vital', NEW.id);
    END;

    CREATE TRIGGER trg_health_vitals_feed_ad AFTER DELETE ON health_vitals BEGIN
      DELETE FROM health_changes WHERE kind = 'vital' AND row_id = OLD.id
        AND (removed = 0 OR (OLD.visibility = 'family' AND visibility = 'family'));
      INSERT INTO health_changes (kind, row_id, removed, user_id, visibility)
        VALUES ('vital', OLD.id, 1, OLD.user_id, OLD.visibility);
      DELETE FROM health_changes WHERE removed = 1 AND changed_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-90 days');
    END;

    CREATE TRIGGER trg_health_activities_feed_ai AFTER INSERT ON health_activities BEGIN
      INSERT INTO health_changes (kind, row_id) VALUES ('activity', NEW.id);
    END;

    CREATE TRIGGER trg_health_activities_feed_au AFTER UPDATE ON health_activities BEGIN
      DELETE FROM health_changes WHERE kind = 'activity' AND row_id = OLD.id
        AND (removed = 0 OR (OLD.visibility = 'family' AND NEW.visibility <> 'family' AND visibility = 'family'));
      INSERT INTO health_changes (kind, row_id, removed, user_id, visibility)
        SELECT 'activity', OLD.id, 1, OLD.user_id, 'family'
        WHERE OLD.visibility = 'family' AND NEW.visibility <> 'family';
      INSERT INTO health_changes (kind, row_id) VALUES ('activity', NEW.id);
    END;

    CREATE TRIGGER trg_health_activities_feed_ad AFTER DELETE ON health_activities BEGIN
      DELETE FROM health_changes WHERE kind = 'activity' AND row_id = OLD.id
        AND (removed = 0 OR (OLD.visibility = 'family' AND visibility = 'family'));
      INSERT INTO health_changes (kind, row_id, removed, user_id, visibility)
        VALUES ('activity', OLD.id, 1, OLD.user_id, OLD.visibility);
      DELETE FROM health_changes WHERE removed = 1 AND changed_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-90 days');
    END;
  `,
};
