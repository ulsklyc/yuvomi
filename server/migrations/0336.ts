// CalDAV accounts and ICS subscriptions keep how many scheduled sync attempts
// in a row have failed, and whether the admins were already told about this
// streak (#3663, point 2 of the open points: a connection that keeps failing,
// not a refused sign-in, used to tell nobody).
//
// A successful sync resets both columns to 0 - that is what re-arms the notice
// for the next streak - so NULL never occurs and NOT NULL DEFAULT 0 is enough;
// no backfill is needed for existing rows.
export default {
    version: 336,
    description: 'CalDAV accounts and ICS subscriptions track consecutive sync failures (#3663)',
    up: `
      ALTER TABLE caldav_accounts ADD COLUMN sync_consecutive_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE caldav_accounts ADD COLUMN sync_failure_notified INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ics_subscriptions ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE ics_subscriptions ADD COLUMN failure_notified INTEGER NOT NULL DEFAULT 0;
    `,
  };
