export default {
  version: 296,
  description: 'settlements: optional link and snapshot for a confirmed budget income entry (#2593)',
  up(database: import('../authorize/index.ts').Database) {
    const cols = database.prepare('PRAGMA table_info(settlements)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'budget_entry_id')) {
      database.exec('ALTER TABLE settlements ADD COLUMN budget_entry_id INTEGER REFERENCES budget_entries(id) ON DELETE SET NULL');
    }
    if (!cols.some((c) => c.name === 'budget_entry_snapshot')) {
      database.exec('ALTER TABLE settlements ADD COLUMN budget_entry_snapshot TEXT');
    }
    database.exec('CREATE INDEX IF NOT EXISTS idx_settlements_budget_entry ON settlements(budget_entry_id) WHERE budget_entry_id IS NOT NULL');
  },
};
