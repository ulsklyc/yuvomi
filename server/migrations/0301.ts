export default {
    version: 301,
    description: 'Recipes: drop the per-recipe pantry match table of v222 (#1448)',
    // THE WAY BACK HAS HAD ITS RELEASE (#1448). v288 carried every batch match
    // of `recipe_ingredient_pantry_matches` (v222) over to
    // `pantry_product_matches` and left the old table standing, unread and
    // unwritten, for one release, so the previous version, started again on
    // the database, still found its matches (the answer on #1448). v288 shipped
    // in 2.101.0, and 2.102.0 is out: no version since 2.101.0 reads the table.
    //
    // Nothing references it: it is a child of `recipes`, `pantry_items` and
    // `users` only, so the drop runs with foreign keys on. Its index
    // (`idx_ripm_pantry_item`) and its trigger (`trg_ripm_updated_at`) go with
    // it. `pantry_product_matches` is not touched.
    up: 'DROP TABLE IF EXISTS recipe_ingredient_pantry_matches',
  };
