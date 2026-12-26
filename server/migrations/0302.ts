export default {
    version: 302,
    description: 'index: document reads past the file content, event countdowns',
    // family_documents keeps the file content in the middle of the row: every
    // column after it is reached through the content's overflow pages. The status
    // index now holds the ones the overview, the search and the list filter and
    // sort by. It keeps its name and replaces the one-column index: next to that
    // one SQLite, which has no statistics here, kept the narrower.
    // The second index spares the countdown card a walk over every event.
    up: `
      DROP INDEX IF EXISTS idx_family_documents_status;
      CREATE INDEX idx_family_documents_status
        ON family_documents(status, updated_at, id, created_by, expires_at, expiry_reminder_days, subject_user_id);
      CREATE INDEX IF NOT EXISTS idx_calendar_countdown
        ON calendar_events(countdown) WHERE countdown = 1;
    `,
  };
