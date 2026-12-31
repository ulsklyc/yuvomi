export default {
  version: 315,
  description: 'meals: ingredients keep their id in any order (#3856)',
  // Shown by `position`, then id. The rows already there all stay at 0, so they
  // keep the order they had.
  // Guarded like 312: a second run on a drifted database must not fail.
  up(database: import('../authorize/index.ts').Database) {
    const columns = database.prepare('PRAGMA table_info(meal_ingredients)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'position')) {
      database.exec('ALTER TABLE meal_ingredients ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
    }
  },
};
