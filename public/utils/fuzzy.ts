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
