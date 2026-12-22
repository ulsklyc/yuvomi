export default {
    version: 296,
    description: 'Budget: an entry carries its confirmation and its due day (#3489)',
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
    // `confirmed_until`: the next due day at the time of the confirmation, the end
    // of the period the payment covers. A new rhythm begins there. Ending a series
    // deletes its definition, and with it the only record of where its last grid
    // began. NULL on what was confirmed before: then it is derived from the grid.
    //
    // `due_date`: the day of the series an occurrence stands for, set once its
    // `date` is moved away from it; NULL means `date` is that day. Without it
    // the next look at the month created a second entry on the day left behind.
    // The index carries the question of occurrenceWriter(), asked per due day.
    up: `
      ALTER TABLE budget_entries ADD COLUMN confirmed_at TEXT;
      ALTER TABLE budget_entries ADD COLUMN confirmed_until TEXT;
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
    `,
  };
