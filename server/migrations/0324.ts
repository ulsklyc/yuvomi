// The column, and the change counter that has to see it: the update trigger of migration 307
// lists the columns it compares, so a marker switched alone would not reach the other devices.
// The trigger is rebuilt from its own text with this one comparison more.

export default {
  version: 324,
  description: 'Calendar events: marker display flag (#2501), told to live updates',
  up(db: import('../authorize/index.ts').Database) {
    const cols = db.prepare('PRAGMA table_info(calendar_events)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'is_marker')) {
      db.exec('ALTER TABLE calendar_events ADD COLUMN is_marker INTEGER NOT NULL DEFAULT 0');
    }
    const name = 'trg_live_calendar_events_au';
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string };
    if (sql.includes('NEW.is_marker')) return;
    const last = 'NEW.outbound_move_to IS NOT OLD.outbound_move_to';
    if (sql.split(last).length !== 2) throw new Error(`${name} does not compare the columns of migration 307.`);
    db.exec(`DROP TRIGGER ${name}`);
    db.exec(sql.replace(last, `${last} OR NEW.is_marker IS NOT OLD.is_marker`));
  },
};
