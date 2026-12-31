export default {
    version: 317,
    description: 'one comments table for records, starting with calendar events (#3799)',
    // One table for every record type that is not a task or an expense. `entity_id`
    // carries no foreign key because it points at a different table per type, so the
    // trigger below removes the comments of a deleted event on every delete path.
    //
    // `held_key` / `held_at`: a Google sync run deletes the row of an event that moved
    // to another calendar and inserts it again. Its comments wait under the provider's
    // event id until the new row is there (services/event-comments.ts).
    up: `
    CREATE TABLE IF NOT EXISTS comments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT    NOT NULL CHECK (entity_type IN ('calendar_event', 'budget_entry', 'document')),
      entity_id   INTEGER,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      comment     TEXT    NOT NULL,
      created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      updated_at  TEXT,
      held_key    TEXT,
      held_at     TEXT,
      CHECK (entity_id IS NOT NULL OR held_key IS NOT NULL)
    );
    CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_type, entity_id, id);
    CREATE INDEX IF NOT EXISTS idx_comments_held ON comments(held_key) WHERE held_key IS NOT NULL;

    CREATE TRIGGER IF NOT EXISTS trg_comments_event_ad AFTER DELETE ON calendar_events BEGIN
      DELETE FROM comments WHERE entity_type = 'calendar_event' AND entity_id = OLD.id;
    END;
`,
  };
