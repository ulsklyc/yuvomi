/**
 * Module: fuzzy subsequence search
 * Purpose: match a query when its characters appear in order, and rank closer
 *          matches (consecutive characters, word boundaries) above scattered ones.
 * Dependencies: none.
 */

const CONSECUTIVE_BONUS = 10;
const BOUNDARY_BONUS = 4;
const GAP_PENALTY = 1;

function normalize(value: string | null | undefined): string {
  return String(value ?? '').toLowerCase();
}

function isWordBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  return !/[\p{L}\p{N}]/u.test(text[index - 1] ?? '');
}

/**
 * Score `text` against `query` as an ordered subsequence.
 *
 * A consecutive run gets a bonus for every joined character, a match at the
 * start of a word gets a boundary bonus, and each skipped character costs a
 * little. A query whose characters all match still returns a positive score
 * when the gap penalty would otherwise make it negative.
 *
 * @param query - what the user typed
 * @param text - candidate name, note or place
 * @returns a positive score when every query character appears in order; 0 otherwise
 */
export function fuzzyScore(query: string, text: string | null | undefined): number {
  const q = normalize(query);
  if (!q) return 0;
  const t = normalize(text);
  if (!t || q.length > t.length) return 0;

  const m = q.length;
  const n = t.length;
  let prevEnd: number[] = [];
  let best = -Infinity;

  for (let i = 0; i < m; i++) {
    const curEnd = new Array<number>(n).fill(-Infinity);
    // Best `prevEnd[k] + k * GAP_PENALTY` for k <= j - 2. That turns the
    // non-consecutive transition into O(1) per text position.
    let maxPlus = -Infinity;
    let curBest = -Infinity;

    for (let j = 0; j < n; j++) {
      if (i > 0 && j >= 2 && prevEnd[j - 2] > -Infinity) {
        maxPlus = Math.max(maxPlus, prevEnd[j - 2] + (j - 2) * GAP_PENALTY);
      }
      if (t[j] !== q[i]) continue;

      let score = -Infinity;
      if (i === 0) {
        score = 1 + (isWordBoundary(t, j) ? BOUNDARY_BONUS : 0);
      } else {
        if (j > 0 && prevEnd[j - 1] > -Infinity) {
          score = prevEnd[j - 1] + 1 + CONSECUTIVE_BONUS;
        }
        if (maxPlus > -Infinity) {
          const gapScore = maxPlus - (j - 1) * GAP_PENALTY + 1
            + (isWordBoundary(t, j) ? BOUNDARY_BONUS : 0);
          if (gapScore > score) score = gapScore;
        }
      }
      curEnd[j] = score;
      if (score > curBest) curBest = score;
    }

    prevEnd = curEnd;
    best = curBest;
  }

  return best > -Infinity ? Math.max(1, best) : 0;
}

/**
 * Is `text` a CLOSE match of `query`, or are the characters only scattered over
 * it? `fuzzyScore()` answers for any distance: "reis" is in "Kartoffelpüree
 * Instant" in that order.
 *
 * Close means: within one word ("mlch" in "Hafermilch"), or as an abbreviation
 * that begins at the start of a word and enters each further word at its start
 * ("bntm" for "Bunte Tomaten"); and within the words no more characters are
 * left out than were typed.
 *
 * @param query - what the user typed
 * @param text - candidate name
 */
export function isCloseMatch(query: string, text: string | null | undefined): boolean {
  const q = normalize(query);
  const t = normalize(text);
  if (!q || q.length > t.length) return false;
  const wordAt = [...t.matchAll(/[\p{L}\p{N}\p{M}]+/gu)];
  const starts = new Set(wordAt.map((word) => word.index));
  const inWord = new Set(wordAt.flatMap((word) => word[0].split('').map((_, i) => word.index + i)));

  // The fewest characters left out for a match ending at j, once for a match
  // that begins anywhere (one word only) and once for one from a word start.
  const fewest = (anywhere: boolean): number => {
    let row = t.split('').map((char, j) => (char === q[0] && (anywhere || starts.has(j)) ? 0 : Infinity));
    for (let i = 1; i < q.length; i++) {
      const next = new Array<number>(t.length).fill(Infinity);
      let sameWord = Infinity; // best `row[k] - k - 1` with no gap between words after k
      let earlier = Infinity; // best row[k] of any k before j
      for (let j = 1; j < t.length; j++) {
        // A character that is not in a word ends the run, unless it is the match itself.
        if (j >= 2 && !inWord.has(j - 1)) sameWord = Infinity;
        sameWord = Math.min(sameWord, row[j - 1] - j);
        earlier = Math.min(earlier, row[j - 1]);
        if (t[j] !== q[i]) continue;
        next[j] = Math.min(sameWord + j, !anywhere && starts.has(j) ? earlier : Infinity);
      }
      row = next;
    }
    return Math.min(...row);
  };
  return Math.min(fewest(true), fewest(false)) <= q.length;
}
