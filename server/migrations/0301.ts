export default {
  version: 301,
  description: 'Split expenses: budget subcategory beside the budget category (#2592)',
  up(database: { prepare(sql: string): { all(): Array<{ name: string }> }, exec(sql: string): void }) {
    const cols = database.prepare('PRAGMA table_info(expenses)').all();
    if (!cols.some((c) => c.name === 'budget_subcategory')) {
      database.exec('ALTER TABLE expenses ADD COLUMN budget_subcategory TEXT');
    }
  },
};
