export default {
    version: 316,
    description: 'shopping: a changed purchase history moves the lists that estimate from it (#3280)',
    // The estimate of an unpriced item is read from shopping_purchases by name,
    // so a purchase recorded on one list changes what other lists show. As in
    // v196 the rule lives in triggers, not in the routes. The name comparison is
    // the one of ESTIMATED_PRICE_SQL (routes/shopping/core.ts).
    //
    // The UPDATE trigger only fires when a column the estimate reads changed:
    // every save of a ticked item rewrites its purchase, and clearing checked
    // items empties shopping_item_id.
    // `IN` and not two comparisons with OR: only so it uses the index below.
    up: `
      CREATE INDEX IF NOT EXISTS idx_shopping_items_unpriced_name
        ON shopping_items(name COLLATE NOCASE, list_id) WHERE price_cents IS NULL;

      CREATE TRIGGER IF NOT EXISTS trg_shopping_purchases_change_ai AFTER INSERT ON shopping_purchases BEGIN
        INSERT INTO shopping_list_changes (list_id, version)
          SELECT DISTINCT list_id, 1 FROM shopping_items
           WHERE price_cents IS NULL AND name = NEW.item_name COLLATE NOCASE
          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_shopping_purchases_change_au AFTER UPDATE ON shopping_purchases
        WHEN NEW.item_name IS NOT OLD.item_name OR NEW.price_cents IS NOT OLD.price_cents
          OR NEW.purchased_at IS NOT OLD.purchased_at
        BEGIN
        INSERT INTO shopping_list_changes (list_id, version)
          SELECT DISTINCT list_id, 1 FROM shopping_items
           WHERE price_cents IS NULL
             AND name COLLATE NOCASE IN (NEW.item_name, OLD.item_name)
          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
      END;

      CREATE TRIGGER IF NOT EXISTS trg_shopping_purchases_change_ad AFTER DELETE ON shopping_purchases BEGIN
        INSERT INTO shopping_list_changes (list_id, version)
          SELECT DISTINCT list_id, 1 FROM shopping_items
           WHERE price_cents IS NULL AND name = OLD.item_name COLLATE NOCASE
          ON CONFLICT(list_id) DO UPDATE SET version = version + 1;
      END;
    `,
  };
