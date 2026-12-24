export default {
    version: 296,
    description: 'Budget: an entry carries its confirmation and its due day, an ended series its grid (#3489, #3493)',
    // `confirmed_at`: until here "confirmed" was derived: not pending, and the
    // series still waits for confirmation. Switching that off made every
    // confirmed payment look like a generated entry, and an end date or a new
    // rhythm deleted it.
    //
    // BACKFILL: every entry that reads as confirmed today gets the mark, or the
    // confirmations of existing households would be the ones without protection.
    // `updated_at` is the closest time on record. The first entry of a series
    // was entered by hand and is never confirmed. Ending a series clears its
    // switch, so an ended one is recognised by an occurrence that still waits.
    // A running series whose switch was turned off before this migration leaves
    // no trace; its entries stay unmarked.
    //
    // `covers_until`: the end of the period a payment covers, the next due day on
    // the grid it was due on. Written when it is confirmed, because a new rhythm
    // begins there, and on an open occurrence that outlives a new rhythm, because
    // it still belongs to the old one. A later change of the series leaves no other
    // record of it. NULL: derived from the current grid.
    //
    // `due_date`: the day of the series an occurrence stands for, set once its
    // `date` is moved away from it; NULL means `date` is that day. Without it
    // the next look at the month created a second entry on the day left behind.
    // The index carries the question of occurrenceWriter(), asked per due day.
    //
    // `budget_series_ended` (#3493): ending a series deletes its definition, and
    // with it the start day and the day its last grid began. Started again, it read
    // as a new series from the date of its first entry: past months filled up, and
    // a corrected first entry moved every due day. The trigger that deletes the
    // definition writes this row first, with the rhythm from BEFORE the change,
    // because the same request may set another one. Only the grid, no amounts, names
    // or accounts: a series started again takes those from its first entry.
    // `ended_on` is the end date of the series, or the day it was switched off if
    // that is earlier: the route lowers it, a trigger does not know the household
    // zone. `anchor_date` tells whether the first entry was moved during the break.
    //
    // A series that ended before this migration is recognised by its occurrences.
    // Its start day is lost: NULL, the restart reads it from the last occurrences.
    // One that ended before its second due day leaves no trace.
    //
    // A future rebuild of budget_entries drops the trigger with the table, see v228.
    up: `
      ALTER TABLE budget_entries ADD COLUMN confirmed_at TEXT;
      ALTER TABLE budget_entries ADD COLUMN covers_until TEXT;
      ALTER TABLE budget_entries ADD COLUMN due_date TEXT;
      CREATE INDEX idx_budget_parent_due ON budget_entries(recurrence_parent_id, COALESCE(due_date, date));
      UPDATE budget_entries
         SET confirmed_at = COALESCE(updated_at, created_at)
       WHERE is_pending = 0
         AND recurrence_parent_id IN (
           SELECT id FROM budget_entries WHERE recurrence_confirm = 1
           UNION
           SELECT open.recurrence_parent_id
             FROM budget_entries open
             JOIN budget_entries anchor ON anchor.id = open.recurrence_parent_id
            WHERE open.is_pending = 1 AND anchor.is_recurring = 0);

      CREATE TABLE budget_series_ended (
        anchor_id                 INTEGER PRIMARY KEY REFERENCES budget_entries(id) ON DELETE CASCADE,
        start_date                TEXT,
        grid_from                 TEXT,
        recurrence_rule           TEXT,
        recurrence_interval       TEXT,
        recurrence_interval_count INTEGER,
        recurrence_virtual        INTEGER,
        ended_on                  TEXT,
        anchor_date               TEXT NOT NULL,
        created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
        updated_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
      INSERT INTO budget_series_ended
        (anchor_id, recurrence_rule, recurrence_interval, recurrence_interval_count, recurrence_virtual, anchor_date)
      SELECT e.id, e.recurrence_rule, e.recurrence_interval, e.recurrence_interval_count, e.recurrence_virtual, e.date
        FROM budget_entries e
       WHERE e.is_recurring = 0
         AND e.recurrence_parent_id IS NULL
         AND e.id IN (SELECT recurrence_parent_id FROM budget_entries);

      DROP TRIGGER IF EXISTS trg_budget_series_on_stop;
      CREATE TRIGGER trg_budget_series_on_stop
        AFTER UPDATE OF is_recurring ON budget_entries
        WHEN OLD.is_recurring = 1 AND NEW.is_recurring = 0
      BEGIN
        INSERT OR REPLACE INTO budget_series_ended
          (anchor_id, start_date, grid_from, recurrence_rule, recurrence_interval,
           recurrence_interval_count, recurrence_virtual, ended_on, anchor_date)
        SELECT s.anchor_id, COALESCE(s.start_date, OLD.date), s.grid_from, OLD.recurrence_rule,
               OLD.recurrence_interval, OLD.recurrence_interval_count, OLD.recurrence_virtual, s.end_date, NEW.date
          FROM budget_series s WHERE s.anchor_id = NEW.id;
        DELETE FROM budget_series WHERE anchor_id = NEW.id;
      END;
    `,
  };
