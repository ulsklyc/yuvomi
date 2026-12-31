export default {
  version: 336,
  description: 'Calendar: reminder rules per synced calendar and event_rule reminder origin (#1408)',
  foreignKeysOff: true,
  up: `
    ALTER TABLE external_calendars ADD COLUMN reminder_offsets TEXT;
    ALTER TABLE ics_subscriptions ADD COLUMN reminder_offsets TEXT;

    -- One anchor per (event, original occurrence_key, user, offset_minutes).
    -- Keeping the anchor tied to the original occurrence key lets moved
    -- occurrences (single events or RECURRENCE-ID overrides) reuse their anchor.
    CREATE TABLE calendar_rule_reminder_entries (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id       INTEGER NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
      occurrence_key TEXT    NOT NULL,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      offset_minutes INTEGER NOT NULL,
      UNIQUE(event_id, occurrence_key, user_id, offset_minutes)
    );
    CREATE INDEX idx_calendar_rule_reminder_entries_event ON calendar_rule_reminder_entries(event_id);
    CREATE INDEX idx_calendar_rule_reminder_entries_user  ON calendar_rule_reminder_entries(user_id);

    -- Rebuild reminders to widen entity_type CHECK with 'event_rule' (same
    -- pattern as v334: foreignKeysOff prevents ON DELETE CASCADE on
    -- notification_deliveries from wiping delivery history during DROP TABLE).
    DROP TRIGGER IF EXISTS trg_reminders_tasks_ad;
    DROP TRIGGER IF EXISTS trg_reminders_tasks_due_cleared;
    DROP TRIGGER IF EXISTS trg_reminders_events_ad;
    DROP TRIGGER IF EXISTS trg_reminders_shopping_move_notices_ad;
    DROP TRIGGER IF EXISTS trg_reminders_meals_ad;
    CREATE TABLE reminders_new (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type   TEXT    NOT NULL CHECK(entity_type IN ('task', 'event', 'subscription', 'inventory_item', 'inventory_tracked_date', 'pantry_item', 'cycle_period', 'cycle_log_nudge', 'schedule_entry', 'schedule_extra_entry', 'waste_pickup', 'document_expiry', 'health_prevention_due', 'fasting_goal', 'fasting_next_start', 'shopping_move_returned', 'meal', 'event_rule')),
      entity_id     INTEGER NOT NULL,
      remind_at     TEXT    NOT NULL,
      dismissed     INTEGER NOT NULL DEFAULT 0,
      created_by    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      pushed_at     TEXT,
      assigned_from INTEGER REFERENCES users(id) ON DELETE SET NULL,
      note          TEXT
    );
    INSERT INTO reminders_new (id, entity_type, entity_id, remind_at, dismissed, created_by, created_at, pushed_at, assigned_from, note)
      SELECT id, entity_type, entity_id, remind_at, dismissed, created_by, created_at, pushed_at, assigned_from, note FROM reminders;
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
    CREATE TRIGGER trg_reminders_meals_ad
    AFTER DELETE ON meals BEGIN
      DELETE FROM reminders WHERE entity_type = 'meal' AND entity_id = OLD.id;
    END;
    CREATE TRIGGER trg_reminders_calendar_rule_entries_ad
    AFTER DELETE ON calendar_rule_reminder_entries BEGIN
      DELETE FROM reminders WHERE entity_type = 'event_rule' AND entity_id = OLD.id;
    END;
  `,
};
