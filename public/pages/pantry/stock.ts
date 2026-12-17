/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

// The rule of a dose (#2069): a key per action, kept when the outcome is open.
import { doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.js';
import { normalizePantryQuantity } from '/shared/pantry-units.js';
import { t } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.js';
import { pantryMod, pantryHooks, intents, unknownStock, settledAt } from './state.ts';
import { withIntent } from './format.ts';
import { liveRow, stateItem } from './common.ts';
import { loadPantry } from './data.ts';
import { renderFilters } from './views/filters.ts';
import { refreshRowQuantity } from './views/product.ts';
import { writeTimedOut, hasQueuedWrite, queueWrite } from './write-queue.ts';

/**
 * The quantity the server answered a take or its undo with, into the state
 * and the row: only the quantity, like a confirmed step (adjustQuantity). The
 * row, its product's total and the live region follow as after a step.
 *
 * A step that still waits for its write was counted from the stock before
 * this take or undo, and it moves by `shift`, what the take or undo moved
 * (#3307): 250 g, 30 taken, one step of 100 down shows 120; the undo puts 30
 * back, and the step then writes 150, not 120. It waits for sure: this runs in
 * the batch's write queue (queueWrite), so no PATCH of the step is out
 * meanwhile. The shift comes from the answer and the request (`taken`), not
 * from the difference to the state: a reload outside the queue may already
 * have put the new stock there, and the difference would then be 0.
 * @param {number} id
 * @param {any} data
 * @param {number} shift - what the take (negative) or undo (positive) moved
 */
export function applyServerQuantity(id: number, data: { quantity?: number | string | null } | null | undefined, shift: number): void {
  const current = stateItem(id);
  if (!current) return;
  current.quantity = normalizePantryQuantity(data?.quantity, { fallback: Number(current.quantity) });
  const waiting = intents.get(id);
  // The answer is the stock now: a batch that was unknown is known again, and
  // its step moves by the distance to what it was counted from.
  if (unknownStock.has(id)) settleUnknownStock(id);
  else if (waiting) {
    waiting.quantity = normalizePantryQuantity(waiting.quantity + shift, { fallback: waiting.quantity });
  }
  settledAt.set(id, pantryMod._pantryLoadSeq);
  const row = liveRow(id, null);
  if (row) refreshRowQuantity(row, withIntent(current), { stepped: true });
  if (renderFilters().wasReset) pantryHooks.renderList!();
}

/**
 * The list as the server has it: after an outcome nobody knows (#3307), and
 * for a batch gone elsewhere. A failed read is not retried here: a batch it
 * was meant to settle stays unknown, and its next step reads first.
 */
export function reloadList() {
  loadPantry().then((load) => {
    // A batch with a write queued settles in its queue, behind that write
    // (#3339/7): a take or undo still on its way would otherwise be counted
    // twice, once here and once in its answer's shift. Its answer settles the
    // batch first; an outcome that stays open marks it again, newer than
    // this load, and this load settles nothing. Dropped as stale, the state
    // holds the newer load that won: it started later still, so it settles
    // as well (as in quantity.ts).
    const settledBy = load ?? pantryMod._pantryAppliedLoad;
    for (const id of [...unknownStock.keys()]) {
      if (!hasQueuedWrite(id)) settleUnknownStock(id, settledBy);
      else queueWrite(id, async () => settleUnknownStock(id, settledBy), { kind: 'settle' }).catch(() => {});
    }
    renderFilters();
    pantryHooks.renderList!();
  }).catch(() => {});
}

/**
 * The stock of a batch that was unknown is in the state again (a reload, an
 * answer): a step waiting since moves by the distance between that stock and
 * the one it was counted from, and the batch is known. `load` is the number
 * of the load whose stock is in the state; a load that started before the
 * batch became unknown settles nothing (#3339/7). An answer of the batch's own
 * write passes none: it is the stock now.
 * @param {number} id
 * @param {number} [load]
 */
export function settleUnknownStock(id: number, load?: number): void {
  const mark = unknownStock.get(id);
  if (mark == null) return;
  if (load != null && load <= mark) return;
  unknownStock.delete(id);
  const current = stateItem(id);
  const waiting = intents.get(id);
  if (!current || !waiting) return;
  const fresh = Number(current.quantity);
  waiting.quantity = normalizePantryQuantity(waiting.quantity + (fresh - waiting.base), { fallback: waiting.quantity });
  waiting.base = fresh;
  const row = liveRow(id, null);
  if (row) refreshRowQuantity(row, withIntent(current));
}

/**
 * Open, for the stock: an outcome nobody knows (outcomeUnknown), except a 429,
 * which the rate limit in front of every route answers before anything is
 * booked. The Idempotency-Key still follows outcomeUnknown (submitTake).
 * @param {any} err
 */
export function stockOutcomeOpen(err: any): boolean {
  return outcomeUnknown(err) && err?.status !== 429;
}

/**
 * The sentence of a failed write: a write the queue gave up (#3339/2) says it
 * took too long - errorSentence would call it offline (status 0) or a generic
 * error (408) - every other failure says what errorSentence knows.
 * @param {unknown} err
 */
export function writeErrorSentence(err: unknown): string {
  return writeTimedOut(err) ? t('common.errorTimeout') : errorSentence(err);
}

/**
 * After a take or undo whose outcome is open: the waiting step falls, the
 * batch is unknown until its stock is read again, and the list asks the server.
 * @param {number} id
 */
export function markStockUnknown(id: number): void {
  dropWaitingStep(id);
  unknownStock.set(id, pantryMod._pantryLoadSeq);
  bindOnlineRead();
  reloadList();
}

/**
 * BACK ONLINE, THE LIST READS WHAT NOBODY KNEW (#3339/4). A read that failed
 * offline left the batch unknown until the next step read for itself; until
 * then the row showed a stock the server may no longer hold. Bound once, like
 * the pagehide flush; reads only while the page is shown (the container stays
 * set after the page is left, so it asks isConnected) and a batch is unknown.
 */
function bindOnlineRead(): void {
  if (pantryMod._onlineReadBound) return;
  pantryMod._onlineReadBound = true;
  window.addEventListener('online', () => {
    if (!pantryMod._container?.isConnected || !unknownStock.size) return;
    reloadList();
  });
}

/**
 * A take or an undo whose outcome is open (#3307: no answer, an unreadable
 * one, a 5xx): the step still waiting for its write was counted from a stock
 * nobody knows now. Moving it would guess, and its absolute PATCH would write
 * over what may have been booked. It falls like a step whose write failed,
 * and the row shows the last stock the server confirmed.
 * @param {number} id
 */
function dropWaitingStep(id: number): void {
  const waiting = intents.get(id);
  if (!waiting) return;
  clearTimeout(waiting.timer);
  intents.delete(id);
  const current = stateItem(id);
  const row = liveRow(id, null);
  if (row && current) refreshRowQuantity(row, withIntent(current));
  // The chips counted the step as well (#3339): a "low" it made, or took away,
  // goes with it, also when the list cannot be read afterwards.
  if (renderFilters().wasReset) pantryHooks.renderList!();
}
