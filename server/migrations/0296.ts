export default {
    version: 296,
    description: 'Budget: a confirmed entry carries the time of its confirmation (#3489)',
    // Until here "confirmed" was derived: not pending, and the series still
    // waits for confirmation. Switching that off made every confirmed payment
    // look like a generated entry, and an end date or a new rhythm deleted it.
    //
    // BACKFILL: every entry that reads as confirmed today gets the mark, or the
    // confirmations of existing households would be the ones without protection.
    // `updated_at` is the closest time on record. The first entry of a series
    // was entered by hand and is never confirmed.
    up: `
      ALTER TABLE budget_entries ADD COLUMN confirmed_at TEXT;
      UPDATE budget_entries
         SET confirmed_at = COALESCE(updated_at, created_at)
       WHERE is_pending = 0
         AND recurrence_parent_id IN (SELECT id FROM budget_entries WHERE recurrence_confirm = 1);
    `,
  };
