export default {
  version: 323,
  description: 'shopping: household-wide usual ingredient names kept off lists by default (#3792)',
  up: `
    -- Household-wide mark on the normalised ingredient name (#3792, part 2).
    -- Keyed by ingredientMatchKey(name) rather than recipe_ingredients.id,
    -- because mirrored recipes recreate their ingredient rows on every sync.
    CREATE TABLE shopping_usual_ingredients (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      ingredient_key TEXT    NOT NULL,
      name           TEXT    NOT NULL,
      created_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at     TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE (ingredient_key)
    );
  `,
};
