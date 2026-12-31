// Records which recipe an intake row came from (#1328), so the meal plan can read back
// who already logged a planned meal on that day without adding a column to `meals`.
// Numbers stay copied on the row: deleting or editing the recipe changes neither the
// numbers nor the row (ON DELETE SET NULL). No unique index: eating twice is allowed.
export default {
  version: 336,
  description: 'Add source_recipe_id to health_nutrition_entries (#1328)',
  up: `
    ALTER TABLE health_nutrition_entries
      ADD COLUMN source_recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL;
    CREATE INDEX idx_health_nutrition_entries_source_recipe
      ON health_nutrition_entries(user_id, source_recipe_id, consumed_at);
  `,
};
