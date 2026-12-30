/**
 * Module: Remembered shopping names (#2806)
 * Purpose: the only writer of shopping_known_names (besides migration 336), so that
 *          suggestions survive clearing or deleting a list.
 * Dependencies: public/shared/ingredient-match-key.ts (isomorphic)
 *
 * Every function takes the database handle and runs synchronously, inside the
 * caller's transaction.
 */

import type { Database } from '../authorize/index.ts';
import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';

/** `category` or `quantity` left out keeps the remembered value; `null` clears it. */
export type KnownName = {
  name: string;
  category?: string | null;
  quantity?: string | null;
  /** The category the item was filed under; used only for a name not known yet. */
  storedCategory?: string;
};

function write(database: Database, { name, category, quantity, storedCategory }: KnownName, isUse: boolean) {
  const key = ingredientMatchKey(name);
  if (!key) return;
  database.prepare(`
    INSERT INTO shopping_known_names (name_key, name, category, quantity, use_count, last_used_at)
    VALUES (@key, @name, @category, @quantity, 1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    ON CONFLICT(name_key) DO UPDATE SET
      name         = excluded.name,
      category     = CASE WHEN @hasCategory THEN excluded.category ELSE category END,
      quantity     = CASE WHEN @hasQuantity THEN excluded.quantity ELSE quantity END,
      use_count    = use_count + @uses,
      last_used_at = CASE WHEN @uses THEN excluded.last_used_at ELSE last_used_at END
  `).run({
    key,
    name: name.trim(),
    category: category === undefined ? storedCategory ?? null : category,
    quantity: quantity ?? null,
    hasCategory: category === undefined ? 0 : 1,
    hasQuantity: quantity === undefined ? 0 : 1,
    uses: isUse ? 1 : 0,
  });
}

/** An item was put on a list: counts one use. */
export function rememberAddedName(database: Database, item: KnownName) {
  write(database, item, true);
}

/** An item was edited: no use counted, except that an unknown (renamed) name starts at 1. */
export function rememberEditedName(database: Database, item: KnownName) {
  write(database, item, false);
}

/** An item's name was corrected: an old name used only once was a typo, so it is forgotten. */
export function forgetReplacedName(database: Database, from: string, to: string) {
  const key = ingredientMatchKey(from);
  if (key === ingredientMatchKey(to)) return;
  database.prepare('DELETE FROM shopping_known_names WHERE name_key = ? AND use_count = 1').run(key);
}

/** A shopping category was renamed or deleted. */
export function replaceKnownCategory(database: Database, from: string, to: string | null) {
  database.prepare('UPDATE shopping_known_names SET category = ? WHERE category = ?').run(to, from);
}
