// Read-only Apple travel time in minutes (#2536), and the change counter that has to see it:
// trg_live_calendar_events_au lists the columns it compares, so a travel time changed on sync
// alone would not reach open pages without rebuilding it from its own SQL.

export default {
  version: 336,
  description: 'Calendar events: read-only travel_minutes from X-APPLE-TRAVEL-DURATION (#2536), told to live updates',
  up(db: import('../authorize/index.ts').Database) {
    const cols = db.prepare('PRAGMA table_info(calendar_events)').all() as { name: string }[];
    if (!cols.some((c) => c.name === 'travel_minutes')) {
      db.exec('ALTER TABLE calendar_events ADD COLUMN travel_minutes INTEGER CHECK(travel_minutes IS NULL OR (travel_minutes >= 0 AND travel_minutes <= 1440))');
    }
    // An unchanged feed answers 304 and is not parsed again, so its events would stay without
    // travel time: forget the validators once.
    db.exec('UPDATE ics_subscriptions SET etag = NULL, last_modified = NULL');
    const name = 'trg_live_calendar_events_au';
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name) as { sql: string };
    if (sql.includes('NEW.travel_minutes')) return;
    const last = 'NEW.is_marker IS NOT OLD.is_marker';
    if (sql.split(last).length !== 2) throw new Error(`${name} does not compare the columns of migration 324.`);
    db.exec(`DROP TRIGGER ${name}`);
    db.exec(sql.replace(last, `${last} OR NEW.travel_minutes IS NOT OLD.travel_minutes`));
  },
};
