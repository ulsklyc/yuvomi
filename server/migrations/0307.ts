export default {
  version: 307,
  description: 'meals: ingredients keep their id in any order (#3856)',
  // Shown by `position`, then id. The rows already there all stay at 0, so they
  // keep the order they had.
  up: `ALTER TABLE meal_ingredients ADD COLUMN position INTEGER NOT NULL DEFAULT 0;`,
};
