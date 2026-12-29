export default {
    version: 322,
    description: 'CalDAV accounts keep why the last sync failed, per direction (#3530)',
    up: `
      -- NULL: the last run was clean. Events and reminders each have their own
      -- columns: both run against the same account, and a clean run of one must
      -- not clear the failure of the other. The reason is a case, never the text
      -- of the server, which carries its address.
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error_reason TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error_params TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_sync_error_at TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error_reason TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error_params TEXT;
      ALTER TABLE caldav_accounts ADD COLUMN last_reminders_error_at TEXT;
    `,
  };
