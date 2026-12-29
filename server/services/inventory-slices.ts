/**
 * Module: inventory - the inventory hits of the global search as one search slice
 *         (phase 2, section D)
 * Purpose: inventorySearchSlice(db, actor, query) answers the `inventory` bucket of
 *          services/search.js runTableSearch. No FTS index: the rows come in the
 *          SQL order and the first SEARCH_LIMIT that match stay. Household
 *          property: no row rule, the actor is unused; module rights and the
 *          household switch are checked by the orchestration before the call.
 *
 * THE SQL IS THE SEARCH'S. narrowByWords only spares rows the matcher would
 * drop, and the rows are read one by one, so the reading stops at the last hit.
 *
 * Dependencies: services/search-text.ts. Erasable TS syntax only.
 */

import type { Database } from '../authorize/index.ts';
import type { SearchActor, SearchRow, TableSearchQuery } from './search-text.ts';
import { SEARCH_LIMIT, firstMatches, narrowByWords, pick, withExcerpt } from './search-text.ts';

/** The inventory hits of the global search. */
export function inventorySearchSlice(db: Database, _actor: SearchActor, query: TableSearchQuery): SearchRow[] {
  const { text: q, matches } = query;
  const limit = SEARCH_LIMIT;
  const narrow = narrowByWords(['i.name', 'i.brand', 'i.model', 'i.notes'], query.words);
  // Inventar: aktive Gegenstaende zuerst, verkaufte/entsorgte bleiben
  // auffindbar (die Liste zeigt sie ueber den Statusfilter).
  return firstMatches(db.prepare(`
      SELECT i.id, i.name AS title, i.brand, i.model, i.status, i.notes
      FROM inventory_items i
      WHERE ${narrow.sql}
      -- A unique last key: firstMatches keeps the first SEARCH_LIMIT matches in this order.
      ORDER BY CASE i.status WHEN 'active' THEN 0 ELSE 1 END, i.name COLLATE NOCASE ASC, i.id ASC
    `).iterate(narrow.params) as Iterable<SearchRow>, matches, (i) => [i.title, i.brand, i.model, i.notes], limit)
    .map((i) => withExcerpt(pick(i, ['id', 'title', 'brand', 'model', 'status']), q, [i.brand, i.model, i.notes]));
}
