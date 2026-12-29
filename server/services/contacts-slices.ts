/**
 * Module: contacts - the contact hits of the global search as one search slice
 *         (phase 2, section D)
 * Purpose: contactsSearchSlice(db, actor, query) answers the `contacts` bucket of
 *          services/search.js runSearch. Contacts are household property: no row
 *          rule, every member finds every contact (#471); only the module rights
 *          and the household switch decide, and the orchestration in
 *          services/search.js checks those before it calls the slice.
 *
 * THE SQL IS THE SEARCH'S, WORD FOR WORD.
 *
 * The title is the name as the household wants it shown (#3791); the hits and
 * their order are those of the stored name.
 *
 * Dependencies: services/search-text.ts, services/contact-names.ts. Erasable TS syntax only.
 */

import type { Database } from '../authorize/index.ts';
import type { IndexSearchQuery, SearchActor, SearchRow } from './search-text.ts';
import { CONTACT_NAME_COLUMNS, contactNamer } from './contact-names.ts';
import type { ShownContactRow } from '../../public/shared/contact-name.ts';
import { SEARCH_LIMIT, withExcerpt } from './search-text.ts';

/** The contact hits of the global search; the actor is unused (household property). */
export function contactsSearchSlice(db: Database, _actor: SearchActor, query: IndexSearchQuery): SearchRow[] {
  const { text: q, match } = query;
  const limit = SEARCH_LIMIT;
  const names = contactNamer(db);
  return (db.prepare(`
    SELECT c.id, ${CONTACT_NAME_COLUMNS}, s.body AS _body
    FROM search_index s
    JOIN contacts c ON c.id = s.entity_id
    WHERE s.entity = 'contact' AND s.search_index MATCH @match
    -- A unique last key: SQL leaves ties open, and the LIMIT picks from them.
    ORDER BY c.name ASC, c.id ASC
    LIMIT @limit
  `).all({ match, limit }) as SearchRow[]).map((row) => (
    withExcerpt({ id: row.id, title: names.shown(row as ShownContactRow), _body: row._body }, q, [row._body])
  ));
}
