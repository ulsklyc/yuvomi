/**
 * Test helper: counts the occurrences a run builds from recurring events. Every
 * occurrence of `expandRRULE` goes into a list with `push` and carries a uid of
 * the form `<uid>__<date>`; counting them needs neither a clock nor the heap.
 */

/**
 * @template T
 * @param {() => T} fn
 * @returns {{ result?: T, error?: any, built: number }}
 */
export function countOccurrences(fn) {
  const { push } = Array.prototype;
  let built = 0;
  Array.prototype.push = function countingPush(/** @type {any[]} */ ...items) {
    if (items.length === 1 && typeof items[0]?.uid === 'string' && /__\d{4}-\d{2}-\d{2}$/.test(items[0].uid)) built++;
    return push.apply(this, items);
  };
  try {
    return { result: fn(), built };
  } catch (error) {
    return { error, built };
  } finally {
    Array.prototype.push = push;
  }
}
