export default {
    version: 305,
    description: 'Notifications: a personal daily summary at a chosen time (#3798)',
    foreignKeysOff: true,
    // One row per member who ever saved the setting. `active_since`: a time that
    // had passed when it was set starts the next day. `last_day`: the household
    // day whose summary was last queued, so there is one per day.
    //
    // A due summary is a `daily_summary` row in `reminders`, delivered like any
    // other; the CHECK list only grows by rebuilding the table (as in v260, whose
    // values and triggers all stand here again).
    up: `
      CREATE TABLE daily_summary_settings (
        user_id         INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        enabled         INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        send_time       TEXT    NOT NULL DEFAULT '07:00',
        include_overdue INTEGER NOT NULL DEFAULT 0 CHECK (include_overdue IN (0, 1)),
        include_meals   INTEGER NOT NULL DEFAULT 0 CHECK (include_meals IN (0, 1)),
        locale          TEXT,
        active_since    TEXT    NOT NULL,
        last_day        TEXT
      );

      DROP TRIGGER IF EXISTS trg_reminders_tasks_ad;
      DROP TRIGGER IF EXISTS trg_reminders_events_ad;
      DROP TRIGGER IF EXISTS trg_reminders_shopping_move_notices_ad;
      DROP TRIGGER IF EXISTS trg_reminders_tasks_due_cleared;
      CREATE TABLE reminders_new (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        entity_type TEXT    NOT NULL CHECK(entity_type IN ('task', 'event', 'subscription', 'inventory_item', 'inventory_tracked_date', 'pantry_item', 'cycle_period', 'cycle_log_nudge', 'schedule_entry', 'schedule_extra_entry', 'waste_pickup', 'document_expiry', 'health_prevention_due', 'fasting_goal', 'fasting_next_start', 'shopping_move_returned', 'daily_summary')),
        entity_id   INTEGER NOT NULL,
        remind_at   TEXT    NOT NULL,
        dismissed   INTEGER NOT NULL DEFAULT 0,
        created_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        pushed_at   TEXT,
        assigned_from INTEGER REFERENCES users(id) ON DELETE SET NULL
      );
      INSERT INTO reminders_new (id, entity_type, entity_id, remind_at, dismissed, created_by, created_at, pushed_at, assigned_from)
        SELECT id, entity_type, entity_id, remind_at, dismissed, created_by, created_at, pushed_at, assigned_from FROM reminders;
      DROP TABLE reminders;
      ALTER TABLE reminders_new RENAME TO reminders;
      CREATE INDEX idx_reminders_entity ON reminders(entity_type, entity_id);
      CREATE INDEX idx_reminders_remind ON reminders(remind_at);
      CREATE INDEX idx_reminders_user ON reminders(created_by);
      CREATE INDEX idx_reminders_assigned_from ON reminders(assigned_from);

      CREATE TRIGGER trg_reminders_tasks_ad
      AFTER DELETE ON tasks BEGIN
        DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = OLD.id;
      END;
      CREATE TRIGGER trg_reminders_tasks_due_cleared
      AFTER UPDATE OF due_date ON tasks
      WHEN OLD.due_date IS NOT NULL AND NEW.due_date IS NULL
      BEGIN
        DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = NEW.id;
      END;
      CREATE TRIGGER trg_reminders_events_ad
      AFTER DELETE ON calendar_events BEGIN
        DELETE FROM reminders WHERE entity_type = 'event' AND entity_id = OLD.id;
      END;
      CREATE TRIGGER trg_reminders_shopping_move_notices_ad
      AFTER DELETE ON shopping_move_notices BEGIN
        DELETE FROM reminders WHERE entity_type = 'shopping_move_returned' AND entity_id = OLD.id;
      END;
    `,
  };
