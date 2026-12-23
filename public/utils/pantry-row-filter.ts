/**
 * Module: Plain word filter for choosing a pantry stock row (#1630)
 * Purpose: Lists candidate pantry rows for a checked shopping item using plain
 *          word substring matching — no similarity score, no fuzzy ranking,
 *          no stemming, no synonym catalogue (docs/DECISIONS.md, 7).
 * Dependencies: public/shared/ingredient-match-key.ts
 */

import { ingredientMatchKey } from '../shared/ingredient-match-key.ts';

export type PantryRowCandidate = {
  id: number;
  name: string;
  unit: string;
  quantity: number;
  location_id: number | null;
  location_name?: string | null;
  expires_on?: string | null;
  category?: string | null;
};

/**
 * Split a free-text item name or query into lowercase words.
 * Punctuation separates words; single-character tokens are dropped when at
 * least one longer token exists so stray initials or unit letters ("l", "g")
 * do not flood the candidate list.
 */
export function wordsOf(text: unknown): string[] {
  const normalized = ingredientMatchKey(text);
  if (!normalized) return [];
  const raw = normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const longer = raw.filter((word) => word.length >= 2);
  const selected = longer.length ? longer : raw;
  return [...new Set(selected)];
}

/**
 * True when both names match after trimming, collapsing whitespace and
 * lowercasing (the household product key rule, no guessing).
 */
export function isExactMatchRow(shoppingItemName: string, rowName: string): boolean {
  const key = ingredientMatchKey(shoppingItemName);
  return Boolean(key) && ingredientMatchKey(rowName) === key;
}

/**
 * Filter pantry rows for a shopping item.
 *
 * - With a non-empty `searchQuery`: plain substring match requiring every
 *   word from the query to appear in the row name (searches the full pantry).
 * - Without a query: plain substring match requiring at least one word from
 *   the shopping item name to appear in the row name.
 *
 * Exact matches come first so the preselected row sits at the top; beyond
 * that, the caller's server order is preserved (no similarity score).
 */
export function filterPantryCandidateRows<T extends PantryRowCandidate>(
  rows: readonly T[],
  shoppingItemName: string,
  searchQuery = '',
): T[] {
  const queryWords = wordsOf(searchQuery);
  let matched: T[];

  if (queryWords.length) {
    matched = rows.filter((row) => {
      const hay = ingredientMatchKey(row.name);
      return queryWords.every((word) => hay.includes(word));
    });
  } else {
    const itemWords = wordsOf(shoppingItemName);
    if (!itemWords.length) return [];
    matched = rows.filter((row) => {
      const hay = ingredientMatchKey(row.name);
      return itemWords.some((word) => hay.includes(word));
    });
  }

  const exact: T[] = [];
  const other: T[] = [];
  for (const row of matched) {
    if (isExactMatchRow(shoppingItemName, row.name)) exact.push(row);
    else other.push(row);
  }
  return [...exact, ...other];
}

/**
 * Choose which candidate row (if any) should be preselected for an item.
 * Only an exact name match is ever preselected. When an explicit unit was
 * written on the shopping item, only a row with that exact same unit is
 * preselected; otherwise the first exact match is returned so the form can
 * show its unit without any conversion.
 */
export function preselectExactMatchRow<T extends PantryRowCandidate>(
  candidates: readonly T[],
  shoppingItemName: string,
  entryUnit: string,
  hasExplicitUnit: boolean,
): T | null {
  const exact = candidates.filter((row) => isExactMatchRow(shoppingItemName, row.name));
  if (!exact.length) return null;
  const sameUnit = exact.find((row) => row.unit === entryUnit);
  if (sameUnit) return sameUnit;
  return hasExplicitUnit ? null : exact[0];
}
