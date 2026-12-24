// @ts-nocheck - frozen append-only migration.

export default {
  version: 301,
  description: 'Calendar events: marker display flag (#2501)',
  up(database) {
    const cols = database.prepare('PRAGMA table_info(calendar_events)').all();
    if (!cols.some((c) => c.name === 'is_marker')) {
      database.exec('ALTER TABLE calendar_events ADD COLUMN is_marker INTEGER NOT NULL DEFAULT 0');
    }
  },
};
