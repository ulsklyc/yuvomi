export default {
    version: 301,
    description: 'index: event window reads',
    // A window read asks for single events that have not ended before it
    // (eventWindowSql); without this it walks every event ever stored.
    up: `
      CREATE INDEX IF NOT EXISTS idx_calendar_single_end
        ON calendar_events(end_datetime, start_datetime) WHERE recurrence_rule IS NULL;
    `,
  };
