export default {
  version: 336,
  description: 'shopping: remember item names after they leave the lists (#2806)',
  up: `
    -- One row per normalised name. name, category and quantity are the last
    -- ones seen, so suggestions survive clearing or deleting a list.
    CREATE TABLE shopping_known_names (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name_key     TEXT    NOT NULL UNIQUE,
      name         TEXT    NOT NULL,
      category     TEXT,
      quantity     TEXT,
      use_count    INTEGER NOT NULL,
      last_used_at TEXT    NOT NULL
    );
  `,
  // Backfilled in JS because SQLite lower() is ASCII only.
  afterUp(database: import('../authorize/index.ts').Database) {
    // Frozen copy of ingredientMatchKey() (public/shared/ingredient-match-key.ts).
    const frozenKey = (name: unknown): string => String(name ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const rows = database.prepare(`
      SELECT name, category, quantity, created_at FROM shopping_items
      ORDER BY created_at DESC, id DESC
    `).all() as Array<{ name: string, category: string, quantity: string | null, created_at: string }>;

    // Newest first: the first row of a key supplies the remembered values.
    const byKey = new Map<string, (typeof rows)[number] & { uses: number }>();
    for (const row of rows) {
      const key = frozenKey(row.name);
      if (!key) continue;
      const known = byKey.get(key);
      if (known) known.uses += 1;
      else byKey.set(key, { ...row, uses: 1 });
    }

    const insert = database.prepare(`
      INSERT INTO shopping_known_names (name_key, name, category, quantity, use_count, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const [key, row] of byKey) {
      insert.run(key, row.name, row.category, row.quantity, row.uses, row.created_at);
    }
  },
};
