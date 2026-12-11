/**
 * The ?type=&date= deep link: parse, find and highlight its target.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { wasteState } from './state.ts';
import { splitUpcomingByType } from './views/upcoming.ts';
import type { WasteOccurrence } from './types.ts';

/** Pure: does the deep-linked occurrence live in the collapsed "rest" section, not a type's own visible primary row? */
export function deepLinkNeedsExpand(occurrences: WasteOccurrence[], { typeId, date }: DeepLink) {
  if (!typeId || !date) return false;
  return splitUpcomingByType(occurrences).rest.some((occ) => occ.type_id === typeId && occ.date_key === date);
}

/** The `?type=&date=` deep link as parseDeepLinkParams() reads it. */
interface DeepLink { typeId: number | null; date: string | null }

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Pure parse of the `?type=<id>&date=<YYYY-MM-DD>` deep-link contract (Phase 0). */
export function parseDeepLinkParams(search: string) {
  const params = new URLSearchParams(search);
  const typeId = Number(params.get('type'));
  const rawDate = params.get('date');
  const date = rawDate && DATE_KEY_RE.test(rawDate) ? rawDate : null;
  return { typeId: Number.isInteger(typeId) && typeId > 0 ? typeId : null, date };
}

/** Pure selector-building for the deep-link target: an occurrence row if a date is given, else the type's card. */
export function deepLinkSelectors({ typeId, date }: DeepLink) {
  if (!typeId) return null;
  return {
    rowSelector: date ? `.waste-occurrence-row[data-type-id="${typeId}"][data-date="${date}"]` : null,
    cardSelector: `.waste-type-card[data-type-id="${typeId}"]`,
  };
}

/**
 * Highlights the matching upcoming row when it's within the loaded window;
 * otherwise falls back to highlighting the type's own card, since the
 * occurrence may be outside the 90-day upcoming window this page loads by
 * default.
 */
export function applyDeepLink() {
  const selectors = deepLinkSelectors(parseDeepLinkParams(window.location.search));
  if (!selectors) return;

  const row = selectors.rowSelector ? wasteState._container!.querySelector(selectors.rowSelector) : null;
  const target = row || wasteState._container!.querySelector(selectors.cardSelector);
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.add('waste-deep-link-highlight');
    setTimeout(() => target.classList.remove('waste-deep-link-highlight'), 2000);
  }
}
