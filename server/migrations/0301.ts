// @ts-nocheck - eingefrorene Migration (append-only): Typen nachziehen hiesse den Text aendern.

export default {
  version: 301,
  description: 'Shopping items: planned shop per item (#2825)',
  up(database) {
    const cols = database.prepare('PRAGMA table_info(shopping_items)').all();
    if (!cols.some((c) => c.name === 'planned_store_id')) {
      database.exec(`
        ALTER TABLE shopping_items
        ADD COLUMN planned_store_id INTEGER REFERENCES shopping_stores(id) ON DELETE SET NULL;
      `);
    }
    database.exec(`
      CREATE INDEX IF NOT EXISTS idx_shopping_items_planned_store
        ON shopping_items(planned_store_id);

      DROP TRIGGER IF EXISTS trg_shopping_items_change_au;
      CREATE TRIGGER trg_shopping_items_change_au AFTER UPDATE ON shopping_items
        WHEN NEW.list_id IS NOT OLD.list_id OR NEW.name IS NOT OLD.name
          OR NEW.quantity IS NOT OLD.quantity OR NEW.category IS NOT OLD.category
          OR NEW.is_checked IS NOT OLD.is_checked OR NEW.notes IS NOT OLD.notes
          OR NEW.url IS NOT OLD.url OR NEW.sort_order IS NOT OLD.sort_order
          OR NEW.price_cents IS NOT OLD.price_cents OR NEW.store_id IS NOT OLD.store_id
          OR NEW.planned_store_id IS NOT OLD.planned_store_id
        BEGIN
        INSERT INTO shopping_list_changes (list_id, version) VALUES (NEW.list_id, 1)
          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
      END;
    `);
  },
};
