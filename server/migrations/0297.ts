export default {
    version: 297,
    description: 'CalDAV: a failed sync is visible, not just in the server log (#3530)',
    up: `
      -- CardDAV has had this since migration 93 (carddav_accounts.last_error,
      -- carddav_accounts.last_error_at); CalDAV had no such column, so a sync
      -- that started failing after a password change on the server kept
      -- showing "Connected" and the last successful date, with a success
      -- toast on every manual "Sync now" - the only trace was a log line.
      -- NULL: the account's last run was clean.
      --
      -- EVENTS AND REMINDERS GET THEIR OWN COLUMNS, not one shared pair: both
      -- run on the same schedule against the same server, and a clean run of
      -- one direction cleared the still-standing error of the other.
      -- _reason/_params hold the case (CASE_PARAMS, #1909; built by
      -- classifyCaldavFailure(), server/services/caldav-outcome.js) for the
      -- translated sentence; _error keeps the raw text for the log and the
      -- API, as CardDAV and the recipe providers (migration 255) already do.
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error_reason TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error_params TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error_at TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error_reason TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error_params TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error_at TEXT;
    `,
  };
