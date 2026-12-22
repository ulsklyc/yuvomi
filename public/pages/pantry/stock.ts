/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

// The rule of a dose (#2069): a key per action, kept when the outcome is open.
import { doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { api } from '/api.js';
import { showToast } from '/utils/toast-show.js';
import { t, getLocale } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { pantryMod, pantryHooks, intents, unknownStock, settledAt } from './state.ts';
import { withIntent } from './format.ts';
import { liveRow, stateItem } from './common.ts';
import { loadPantry } from './data.ts';
import { renderFilters } from './views/filters.ts';
import { refreshRowQuantity } from './views/product.ts';
import { writeTimedOut, hasQueuedWrite, queueWrite } from './write-queue.ts';
import type { PantryIntent } from './types.ts';
import { takeParkedSteps, bookingLanded, stockAfterBooking, isNotice, parkedTooOld, PAGE_INSTANCE, unparkStep, restoreParkedStep, stillParked } from './outbox.ts';

/**
 * The quantity the server answered a take or its undo with, into the state
 * and the row: only the quantity, like a confirmed step (adjustQuantity). The
 * row, its product's total and the live region follow as after a step.
 *
 * The answer is the stock NOW, so a step still waiting for its write is put
 * on it with its net steps (rebaseWaitingStep): 250 g, 30 taken, one step of
 * 100 down shows 120; the undo puts 30 back, and the step then writes 150,
 * not 120 (#3307). It waits for sure: this runs in the batch's write queue
 * (queueWrite), so no PATCH of the step is out meanwhile. The net steps are
 * the distance to the stock the step was counted from (`base`), not to the
 * state: a reload outside the queue may already hold the booking. Moving the
 * step by what the take moved counted it twice then (#3339/10: PATCH 90
 * instead of 120); the distance to `base` counts what the user stepped, once.
 * A batch that was unknown is known again.
 *
 * Was a step sent before this booking and never answered, the answer tells
 * whether it was booked (landedOn, #3417). If it does not, someone else
 * booked as well: the waiting step falls like on any unknown stock, and the
 * list reads. The caller tells the user (`pantry.stepDropped`): only one
 * message stands at a time, and a take has its own to show.
 * @param {number} id
 * @param {any} data
 * @param {PantryBooking} booking what the server booked: the `taken` of a take, the amount of an undo
 * @returns {boolean} whether the waiting step fell
 */
export function applyServerQuantity(id: number, data: { quantity?: number | string | null } | null | undefined, booking: PantryBooking): boolean {
  const current = stateItem(id);
  if (!current) return false;
  current.quantity = normalizePantryQuantity(data?.quantity, { fallback: Number(current.quantity) });
  unknownStock.delete(id);
  settledAt.set(id, pantryMod._pantryLoadSeq);
  const waiting = intents.get(id);
  if (waiting?.sent.length) {
    const before = landedOn(waiting, booking, Number(current.quantity));
    if (before === null) {
      markStockUnknown(id);
      return true;
    }
    waiting.base = before;
    waiting.sent.length = 0;
  }
  rebaseWaitingStep(id, Number(current.quantity));
  const row = liveRow(id, null);
  if (row) refreshRowQuantity(row, withIntent(current), { stepped: true });
  if (renderFilters().wasReset) pantryHooks.renderList!();
  return false;
}

/** What a take or an undo moved, as the server booked it. */
interface PantryBooking {
  kind: 'take' | 'undo';
  amount: number;
}

/**
 * The stock a booking found, where steps sent before it got no answer
 * (#3417): the stock the waiting step was counted from, or a value one of
 * them sent - whichever the booking turns into `fresh`, its answer. 250 g, a
 * step sends 150 and its answer is lost, 30 are taken: 120 left says the step
 * was booked, 220 says it was not. `null` where none fits (someone else
 * booked too), or where several do and the answer does not tell them apart
 * (an undo that hit the maximum).
 *
 * Numbers only, no version. Two cases pass here that only the server could
 * refuse (#3388): another device that sets the stock to exactly a value sent
 * (150, the step not booked: it counts as booked, and the next step writes 20
 * instead of 0), and a PATCH that arrives after its timeout, behind the next
 * step (150 over the 50 of that step).
 */
function landedOn(waiting: PantryIntent, booking: PantryBooking, fresh: number): number | null {
  // A take answers with what it really took, so adding it back is exact, also
  // at 0. An undo is cut off at the maximum by the server: compare after it.
  const fits = (stock: number) => (booking.kind === 'take'
    ? stock === normalizePantryQuantity(fresh + booking.amount)
    : normalizePantryQuantity(stock + booking.amount) === fresh);
  const stocks = new Set([waiting.base, ...waiting.sent].filter(fits));
  return stocks.size === 1 ? [...stocks][0] : null;
}

/**
 * A step still waiting for its write, put on a stock the server confirmed:
 * the stock plus the steps the user tapped since the stock the step was
 * counted from (`quantity - base`), and that stock is its new base.
 * @param {number} id
 * @param {number} fresh
 */
function rebaseWaitingStep(id: number, fresh: number): void {
  const waiting = intents.get(id);
  if (!waiting) return;
  waiting.quantity = normalizePantryQuantity(fresh + (waiting.quantity - waiting.base), { fallback: waiting.quantity });
  waiting.base = fresh;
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
  if (!current || !intents.has(id)) return;
  rebaseWaitingStep(id, Number(current.quantity));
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
  // What this page parked for the step on a pagehide falls with it: the user
  // sees it dropped, so no later load may write it (#3307, #3339/3).
  unparkStep(id);
  const current = stateItem(id);
  const row = liveRow(id, null);
  if (row && current) refreshRowQuantity(row, withIntent(current));
  // The chips counted the step as well (#3339): a "low" it made, or took away,
  // goes with it, also when the list cannot be read afterwards.
  if (renderFilters().wasReset) pantryHooks.renderList!();
}

/**
 * The steps parked on the last pagehide (outbox.ts, #3339/3), decided against
 * the list just loaded. Stands the batch where the booking in front of the
 * step leaves the stock the step was counted from, the booking landed and
 * nothing else moved the batch: the step goes out on top of it, as it would
 * have if the page had lived. Anything else writes nothing - the step was
 * counted from a stock that is not there, in another unit, or too long ago -
 * and the user hears that the change could not be sent. A batch that is gone
 * takes its step with it.
 *
 * More than one step for a batch (two tabs, #3417) writes none of them: each
 * was checked against the same stock and is absolute, so the second would
 * write over the first (250, -100 and -50: 200 instead of 100). The user
 * hears it. A step that stays for a later load counts.
 *
 * Every batch whose step falls is named in ONE message: only one stands at a
 * time, a second would end the first. A step the server refuses later is
 * added to the names told before.
 *
 * Not decided here: what this page parked itself (it lives and sends its own
 * step: back from the background, or back on the pantry in the same tab), and
 * a batch this page is writing right now. Those entries stay for a later load.
 * @param {number} [now]
 */
export function replayParkedSteps(now: number = Date.now()): void {
  const stays = (entry: { batch: number; page: string }) =>
    entry.page === PAGE_INSTANCE || hasQueuedWrite(entry.batch) || intents.has(entry.batch);
  const entries = takeParkedSteps(pantryMod._userId, stays);
  const fell = new Map<number, string>();
  let decided = false;
  const tell = () => {
    const names = [...new Set(fell.values())];
    if (!names.length) return;
    showToast(names.length === 1
      ? t('pantry.parkedStepDropped', { name: names[0] })
      : t('pantry.parkedStepsDropped', { names: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(names) }), 'warning');
  };
  const drop = (id: number, name: string) => {
    fell.set(id, name);
    if (decided) tell();
  };
  for (const entry of entries) {
    const current = stateItem(entry.batch);
    if (!current) continue;
    if (entries.some((e) => e !== entry && e.batch === entry.batch) || stillParked(entry.batch, pantryMod._userId)) {
      drop(entry.batch, current.name);
      continue;
    }
    if (isNotice(entry) || parkedTooOld(entry, now) || entry.unit !== String(current.unit ?? '')
      || !bookingLanded(entry, current.quantity)) {
      drop(entry.batch, current.name);
      continue;
    }
    const quantity = normalizePantryQuantity(stockAfterBooking(entry) + entry.net, { fallback: Number(current.quantity) });
    queueWrite(entry.batch, async (signal) => {
      // keepalive: its entry is out of storage already, so a page that ends
      // now must not take the request with it.
      const res = await api.patch(`/pantry/${entry.batch}`, { quantity }, { keepalive: true, signal });
      const item = stateItem(entry.batch);
      if (!item) return;
      item.quantity = normalizePantryQuantity(res?.data?.quantity, { fallback: quantity });
      settledAt.set(entry.batch, pantryMod._pantryLoadSeq);
      // A tap while the replay was on its way counted from the stock before
      // it: put it on what the replay wrote, as any confirmed booking does
      // (applyServerQuantity), or it writes over the rescued step.
      rebaseWaitingStep(entry.batch, Number(item.quantity));
      const row = liveRow(entry.batch, null);
      if (row) refreshRowQuantity(row, withIntent(item));
      if (renderFilters().wasReset) pantryHooks.renderList!();
    }, { kind: 'step', quantity, keepalive: true }).catch((err) => {
      // Refused by the rate limit in front of every route: nothing booked,
      // the entry waits for the next load, as a step waits after a 429.
      if (err?.status === 429) {
        restoreParkedStep(entry);
        return;
      }
      // Written or not, nobody knows (a timeout, a lost answer, a 5xx): the
      // list asks the server, and the next step counts from what it holds.
      if (stockOutcomeOpen(err)) markStockUnknown(entry.batch);
      // Not only that something failed: the rescued change is gone, check the stock.
      drop(entry.batch, current.name);
    });
  }
  decided = true;
  tell();
}
