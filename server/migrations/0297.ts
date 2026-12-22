export default {
    version: 297,
    description: 'Budget: an ended series keeps its grid (#3493)',
    // Ending a series deletes its definition, and with it the start day and the
    // day its last grid began. Started again, it read as a new series from the
    // date of its first entry: past months filled up, and a corrected first entry
    // moved every due day. This table keeps the grid of an ended series: written
    // by the trigger that deletes the definition, from the row BEFORE the change,
    // because the same request may set another rhythm.
    //
    // Only the grid, no amounts, names or accounts: a series started again takes
    // those from its first entry.
    //
    // BACKFILL: a series that ended before this migration is recognised by its
    // occurrences. Its start day is lost, the date of the first entry is the only
    // one on record. One that ended before its second due day leaves no trace.
    //
    // A future rebuild of budget_entries drops the trigger with the table, see v228.
    up: `
      CREATE TABLE budget_series_ended (
        anchor_id                 INTEGER PRIMARY KEY REFERENCES budget_entries(id) ON DELETE CASCADE,
        start_date                TEXT NOT NULL,
        grid_from                 TEXT,
        recurrence_rule           TEXT,
        recurrence_interval       TEXT,
        recurrence_interval_count INTEGER,
        recurrence_virtual        INTEGER,
        created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );

      INSERT INTO budget_series_ended
        (anchor_id, start_date, recurrence_rule, recurrence_interval, recurrence_interval_count, recurrence_virtual)
      SELECT e.id, e.date, e.recurrence_rule, e.recurrence_interval, e.recurrence_interval_count, e.recurrence_virtual
        FROM budget_entries e
       WHERE e.is_recurring = 0
         AND e.recurrence_parent_id IS NULL
         AND e.id IN (SELECT recurrence_parent_id FROM budget_entries);

      DROP TRIGGER trg_budget_series_on_stop;
      CREATE TRIGGER trg_budget_series_on_stop
        AFTER UPDATE OF is_recurring ON budget_entries
        WHEN OLD.is_recurring = 1 AND NEW.is_recurring = 0
      BEGIN
        INSERT OR REPLACE INTO budget_series_ended
          (anchor_id, start_date, grid_from, recurrence_rule, recurrence_interval,
           recurrence_interval_count, recurrence_virtual)
        SELECT s.anchor_id, COALESCE(s.start_date, OLD.date), s.grid_from, OLD.recurrence_rule,
               OLD.recurrence_interval, OLD.recurrence_interval_count, OLD.recurrence_virtual
          FROM budget_series s WHERE s.anchor_id = NEW.id;
        DELETE FROM budget_series WHERE anchor_id = NEW.id;
      END;
    `,
  };
