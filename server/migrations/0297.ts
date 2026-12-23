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
      ALTER TABLE caldav_accounts ADD COLUMN last_error TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_error_at TEXT;
    `,
  };
