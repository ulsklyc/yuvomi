export default {
    version: 318,
    description: 'pantry: an optional purchase date per batch (#2883)',
    // The calendar day a batch was bought, YYYY-MM-DD. NULL (every existing row)
    // means unknown and stays unknown: no backfill from created_at.
    // Guarded like 308: a second run on a drifted database must not fail.
    up(database: import('../authorize/index.ts').Database) {
      const columns = database.prepare('PRAGMA table_info(pantry_items)').all() as { name: string }[];
      if (!columns.some((c) => c.name === 'purchased_on')) {
        database.exec('ALTER TABLE pantry_items ADD COLUMN purchased_on TEXT');
      }
    },
  };
