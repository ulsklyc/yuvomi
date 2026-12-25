/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

// The rule of a dose (#2069): a key per action, kept when the outcome is open.
import { doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { api } from '/api.js';
import { showToast } from '/utils/toast-show.ts';
import { t, getLocale } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { pantryMod, pantryHooks, intents, unknownStock, settledAt } from './state.ts';
import { withIntent } from './format.ts';
import { liveRow, stateItem } from './common.ts';
import { loadPantry } from './data.ts';
import { renderFilters } from './views/filters.ts';
import { refreshRowQuantity } from './views/product.ts';
import { writeTimedOut, hasQueuedWrite, queueWrite } from './write-queue.ts';
import type { PantryIntent, PantryItem } from './types.ts';
import { takeParkedSteps, bookingLanded, stockAfterBooking, expectedVersionAfterBooking, isNotice, parkedTooOld, PAGE_INSTANCE, unparkStep, restoreParkedStep, stillParked, sentLanded } from './outbox.ts';

/** Positive integer `version` of a batch, or null when unversioned. */
export function versionOf(item: { version?: unknown } | null | undefined): number | null {
  return typeof item?.version === 'number' && Number.isInteger(item.version) && item.version >= 1
    ? item.version
    : null;
}

/** Whether `err` is an optimistic-concurrency refusal (409 `pantry_item_changed`, #3388). */
export function isVersionConflict(err: unknown): boolean {
  const e = err as { status?: number; data?: { reason?: string } } | null;
  return e?.status === 409 && e?.data?.reason === 'pantry_item_changed';
}

/** The current batch carried on a 409 `pantry_item_changed` response, or null. */
export function versionConflictData(err: unknown): { quantity?: number | string | null; version?: unknown } | null {
  if (!isVersionConflict(err)) return null;
  const batch = (err as { data?: { data?: { quantity?: number | string | null; version?: unknown } } }).data?.data;
  return batch && typeof batch === 'object' ? batch : null;
}

/** Applies the server's quantity and version from a 409 conflict payload onto the local batch. */
export function applyConflictBatch(item: PantryItem, data: { quantity?: number | string | null; version?: unknown }): void {
  if (data.quantity !== undefined) {
    item.quantity = normalizePantryQuantity(data.quantity, { fallback: Number(item.quantity) });
  }
  const version = versionOf(data);
  if (version != null) item.version = version;
}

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
export function applyServerQuantity(id: number, data: { quantity?: number | string | null; version?: unknown } | null | undefined, booking: PantryBooking): boolean {
  const current = stateItem(id);
  if (!current) return false;
  current.quantity = normalizePantryQuantity(data?.quantity, { fallback: Number(current.quantity) });
  const freshVersion = versionOf(data);
  if (freshVersion != null) current.version = freshVersion;
  unknownStock.delete(id);
  settledAt.set(id, pantryMod._pantryLoadSeq);
  const waiting = intents.get(id);
  if (waiting?.sent.length) {
    const before = landedOn(waiting, booking, Number(current.quantity), freshVersion);
    if (before === null) {
      markStockUnknown(id);
      return true;
    }
    waiting.base = before;
    waiting.baseVersion = freshVersion;
    waiting.sent.length = 0;
  }
  rebaseWaitingStep(id, Number(current.quantity), versionOf(current));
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
 * (#3417, #3388): `(base, baseVersion)` or an entry in `sent` - whichever the
 * booking turns into `(fresh, freshVersion)`. 250 g (v1), a step sends 150
 * (producing v2) and its answer is lost, 30 are taken: (120, v3) says the step
 * was booked, (220, v2) says it was not. `null` where none fits (someone else
 * booked too, or an ABA sequence bumped the version past `candidate.version + 1`),
 * or where several quantities fit without versions to tell them apart (an undo
 * that hit the maximum on an unversioned server).
 *
 * Boundary of an integer version counter: if a sent step was NOT booked and
 * another device happened to hit the exact same stock in a single write (same
 * quantity AND same single version bump), both leave the same `(quantity, version)`.
 * Multi-write sequences, ABA, and late PATCHes arriving after a timeout are all
 * refused.
 */
function landedOn(waiting: PantryIntent, booking: PantryBooking, fresh: number, freshVersion: number | null): number | null {
  // A take answers with what it really took, so adding it back is exact, also
  // at 0. An undo is cut off at the maximum by the server: compare after it.
  const fitsQty = (stock: number) => (booking.kind === 'take'
    ? stock === normalizePantryQuantity(fresh + booking.amount)
    : normalizePantryQuantity(stock + booking.amount) === fresh);
  const candidates = [{ quantity: waiting.base, version: waiting.baseVersion }, ...waiting.sent];
  const stocks = new Set(
    candidates
      .filter((c) => fitsQty(c.quantity) && (freshVersion == null || c.version == null || c.version + 1 === freshVersion))
      .map((c) => c.quantity),
  );
  return stocks.size === 1 ? [...stocks][0] : null;
}

/**
 * A step still waiting for its write, put on a stock the server confirmed:
 * the stock plus the steps the user tapped since the stock the step was
 * counted from (`quantity - base`), and that stock (and its version) is its
 * new base.
 * @param {number} id
 * @param {number} fresh
 * @param {number | null} freshVersion
 */
function rebaseWaitingStep(id: number, fresh: number, freshVersion: number | null): void {
  const waiting = intents.get(id);
  if (!waiting) return;
  waiting.quantity = normalizePantryQuantity(fresh + (waiting.quantity - waiting.base), { fallback: waiting.quantity });
  waiting.base = fresh;
  waiting.baseVersion = freshVersion;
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
  rebaseWaitingStep(id, Number(current.quantity), versionOf(current));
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
  // A step sent as its page closed that the stock shows as landed (#3594) is
  // done: not told, and no second step beside another entry of its batch.
  const open = entries.filter((e) => {
    const item = stateItem(e.batch);
    return !item || !sentLanded(e, item.quantity, versionOf(item));
  });
  for (const entry of open) {
    const current = stateItem(entry.batch);
    if (!current) continue;
    if (open.some((e) => e !== entry && e.batch === entry.batch) || stillParked(entry.batch, pantryMod._userId)) {
      drop(entry.batch, current.name);
      continue;
    }
    if (isNotice(entry) || parkedTooOld(entry, now) || entry.unit !== String(current.unit ?? '')
      || !bookingLanded(entry, current.quantity, current.version)) {
      drop(entry.batch, current.name);
      continue;
    }
    const quantity = normalizePantryQuantity(stockAfterBooking(entry) + entry.net, { fallback: Number(current.quantity) });
    const expectedVersion = expectedVersionAfterBooking(entry) ?? versionOf(current);
    queueWrite(entry.batch, async (signal) => {
      // keepalive: its entry is out of storage already, so a page that ends
      // now must not take the request with it. Send `expected_version` (#3388)
      // so a write landing between the load and this replay is refused.
      const body = expectedVersion != null ? { quantity, expected_version: expectedVersion } : { quantity };
      const res = await api.patch(`/pantry/${entry.batch}`, body, { keepalive: true, signal });
      if (signal.aborted) return;
      if (!res?.data) throw Object.assign(new Error('The parked step answered without a readable receipt.'), { status: 0 });
      const item = stateItem(entry.batch);
      if (!item) return;
      item.quantity = normalizePantryQuantity(res.data.quantity, { fallback: quantity });
      const freshVersion = versionOf(res.data);
      if (freshVersion != null) item.version = freshVersion;
      settledAt.set(entry.batch, pantryMod._pantryLoadSeq);
      // A tap while the replay was on its way counted from the stock before
      // it: put it on what the replay wrote, as any confirmed booking does
      // (applyServerQuantity), or it writes over the rescued step.
      rebaseWaitingStep(entry.batch, Number(item.quantity), versionOf(item));
      const row = liveRow(entry.batch, null);
      if (row) refreshRowQuantity(row, withIntent(item));
      if (renderFilters().wasReset) pantryHooks.renderList!();
    }, { kind: 'step', quantity, expectedVersion, keepalive: true }).catch((err) => {
      // Refused by the rate limit in front of every route: nothing booked,
      // the entry waits for the next load, as a step waits after a 429.
      if (err?.status === 429) {
        restoreParkedStep(entry);
        return;
      }
      // Refused by optimistic concurrency (#3388): apply the current batch
      // from the 409 and re-read as for an unknown stock.
      const conflictData = versionConflictData(err);
      if (conflictData) {
        const item = stateItem(entry.batch);
        if (item) {
          applyConflictBatch(item, conflictData);
          const row = liveRow(entry.batch, null);
          if (row) refreshRowQuantity(row, withIntent(item));
        }
        markStockUnknown(entry.batch);
      } else if (stockOutcomeOpen(err)) {
        // Written or not, nobody knows (a timeout, a lost answer, a 5xx): the
        // list asks the server, and the next step counts from what it holds.
        markStockUnknown(entry.batch);
      }
      // Not only that something failed: the rescued change is gone, check the stock.
      drop(entry.batch, current.name);
    });
  }
  decided = true;
  tell();
}
