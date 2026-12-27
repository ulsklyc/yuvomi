/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

// The rule of a dose (#2069): a key per action, kept when the outcome is open.
import { doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { sessionNumber } from '/utils/pantry-outbox.ts';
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
import { writeTimedOut, hasQueuedWrite, queueWrite, queuedWritesEnd, pageInView, onBackInView } from './write-queue.ts';
import type { PantryIntent, PantryItem } from './types.ts';
import {
  bookingLanded, stockAfterBooking, expectedVersionAfterBooking, isNotice, hasFallen, parkedTooOld, PAGE_INSTANCE, sentLanded,
  decideFallen, parkStep, unparkStep, parkedStep, parkedSteps, removeParked, dropForeignSteps, restoreParkedStep, hasUnheard, stepKey, type PantryStepKey,
} from './outbox.ts';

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

/** Whether a 409 conflict payload matches `(quantity, version)`. */
export function conflictMatches(data: { quantity?: number | string | null; version?: unknown }, quantity: number, version: number): boolean {
  return versionOf(data) === version
    && normalizePantryQuantity(data.quantity, { fallback: NaN }) === quantity;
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
  const found = foundBy(booking, normalizePantryQuantity(data?.quantity, { fallback: NaN }), versionOf(data));
  decideFallen(id, (e) => e.sent != null && found(e.sent, e.sentVersion != null ? e.sentVersion + 1 : null));
  current.quantity = normalizePantryQuantity(data?.quantity, { fallback: Number(current.quantity) });
  const freshVersion = versionOf(data);
  if (freshVersion != null) current.version = freshVersion;
  unknownStock.delete(id);
  settledAt.set(id, pantryMod._pantryLoadSeq);
  const waiting = intents.get(id);
  if (waiting?.sent.length) {
    const before = landedOn(waiting, booking, Number(current.quantity), freshVersion);
    if (before === null) return markStockUnknown(id);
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
  const found = foundBy(booking, fresh, freshVersion);
  const candidates = [{ quantity: waiting.base, version: waiting.baseVersion }, ...waiting.sent];
  const stocks = new Set(
    candidates
      .filter((c) => found(c.quantity, c.version))
      .map((c) => c.quantity),
  );
  return stocks.size === 1 ? [...stocks][0] : null;
}

/** Whether a booking that left `(fresh, freshVersion)` found this stock before it. */
function foundBy(booking: PantryBooking, fresh: number, freshVersion: number | null): (stock: number, version: number | null) => boolean {
  // A take answers with what it really took, so adding it back is exact, also
  // at 0. An undo is cut off at the maximum by the server: compare after it.
  return (stock, version) => (booking.kind === 'take'
    ? stock === normalizePantryQuantity(fresh + booking.amount)
    : normalizePantryQuantity(stock + booking.amount) === fresh)
    && (freshVersion == null || version == null || version + 1 === freshVersion);
}

/**
 * Decides the steps that fell on this batch by the stock in the state, which the server confirmed (decideFallen).
 * @returns whether one is left that may still land (`mayLandLate`)
 */
export function decideFallenOnStock(id: number, mayLandLate = false): boolean {
  const known = stateItem(id);
  return known ? decideFallen(id, (e) => sentLanded(e, known.quantity, versionOf(known)), mayLandLate) : false;
}

/** How long after the first read a step given up without an answer is still looked for (#3812). */
const LATE_LANDING_MS = 60_000;

/** The batches with a second look ahead, and its timer. */
const lateLooks = new Map<number, ReturnType<typeof setTimeout>>();

/** For tests only: no look of one case reaches into the next. */
export function dropLateLooks(): void {
  for (const timer of lateLooks.values()) clearTimeout(timer);
  lateLooks.clear();
}

/**
 * A STEP GIVEN UP MAY LAND LATE (#3812): the read right after shows the old
 * stock, and the server books the step after that. So it keeps what it sent
 * for one more read, and that one decides for good, also when it fails: a
 * later booking of the same amount must not pass for the step (#3729), and it
 * is told rather once too often than never. A write of this page decides it
 * before, by the stock it finds.
 */
function lookForLateLanding(id: number): void {
  if (lateLooks.has(id)) return;
  lateLooks.set(id, setTimeout(() => {
    lateLooks.delete(id);
    // Told or settled meanwhile: nothing to look for.
    if (!parkedSteps(pantryMod._userId).some((e) => e.batch === id && e.page === PAGE_INSTANCE && hasFallen(e))) return;
    reloadList().then(() => decideFallenOnStock(id));
  }, pantryMod.LATE_LANDING_MS_OVERRIDE ?? LATE_LANDING_MS));
}

/**
 * A take or an undo, in the batch's write queue. It changes the stock, and may
 * leave just the amount a step that fell before it had sent (#3722): what that
 * step came to is decided on the way in, by the stock the booking finds. While
 * nobody knows that stock, the receipt tells it (applyServerQuantity). Without
 * a receipt to go by (an open outcome, the replay of an earlier try) nothing
 * tells the two apart, and the step is told: rather once too often than never.
 */
export function queueBooking<T>(id: number, booking: PantryBooking, write: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const undecided = () => decideFallen(id, () => false);
  return queueWrite(id, (signal) => {
    if (!unknownStock.has(id)) decideFallenOnStock(id);
    return write(signal);
  }, booking).then((res) => {
    undecided();
    return res;
  }, (err) => {
    if (stockOutcomeOpen(err)) undecided();
    throw err;
  });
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
 * @returns whether the list was read
 */
export function reloadList(): Promise<boolean> {
  return loadPantry().then((load) => {
    settleLoaded(load);
    renderFilters();
    pantryHooks.renderList!();
    return true;
  }).catch(() => false);
}

/**
 * What a read of the list means for the batches nobody knew: also the first
 * one of a page, which would otherwise read again for its next step (#3339/9).
 * @param load as loadPantry() resolved
 */
export function settleLoaded(load: number | null): void {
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
  if (!current) return;
  if (decideFallenOnStock(id, true)) lookForLateLanding(id);
  if (!intents.has(id)) return;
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
 * @returns whether a waiting step fell: the caller tells it (`pantry.stepDropped`)
 *   and then calls stepsHeard(); untold, the step stays parked (#3722)
 */
export function markStockUnknown(id: number): boolean {
  const fell = dropWaitingStep(id);
  unknownStock.set(id, pantryMod._pantryLoadSeq);
  bindOnlineRead();
  reloadList();
  return fell;
}

/** What a step sent; `late`: no answer came, it may still land. */
interface PantrySent {
  quantity: number;
  version: number | null | undefined;
  late?: boolean;
}

/**
 * What a step that failed with `err` keeps of what it sent, for the stock to
 * show whether it landed after all: nothing where the server clearly refused
 * it (400, 403, 429), or a later booking of the same amount would pass for it
 * (#3812). A conflict and an open outcome mark the batch unknown, and the next
 * read decides them.
 */
export function sentOpen(err: unknown, quantity: number, version: number | null | undefined): PantrySent | null {
  if (!isVersionConflict(err) && !stockOutcomeOpen(err)) return null;
  const status = (err as { status?: number } | null)?.status;
  return { quantity, version, late: writeTimedOut(err) || !status || status === 504 };
}

/**
 * A STEP FALLS (#3722): the one way for it. It is parked as fallen, whether
 * anything stood in storage for it or not, and leaves once the user has heard
 * it. `sent` is what its own write carried, if one went out: should that have
 * landed after all, nothing is told (sentLanded). `null` where the server
 * refused it for sure (sentOpen): nothing of it is kept to compare (#3812).
 */
export function stepFalls(key: PantryStepKey, sent?: PantrySent | null): void {
  const before = parkedStep(key);
  const carried = sent === null ? {}
    : sent ? { sent: sent.quantity, ...(sent.version != null ? { sentVersion: sent.version } : {}), ...(sent.late ? { late: true as const } : {}) }
    : before && isNotice(before) && before.step === key.step && before.sent != null
      ? { sent: before.sent, ...(before.sentVersion != null ? { sentVersion: before.sentVersion } : {}), ...(before.late ? { late: true as const } : {}) } : {};
  parkStep(key, { batch: key.batch, notice: true, fell: true, ...carried, at: Date.now(), user: pantryMod._userId });
  bindUnheard();
}

/**
 * A message that names the batch is up: it stands for every step of this page
 * that fell there. On a page out of view nobody has read it, and they stay.
 */
export function stepsHeard(id: number): void {
  if (!pageInView()) return;
  removeParked(parkedSteps(pantryMod._userId).filter((e) => e.batch === id && e.page === PAGE_INSTANCE && hasFallen(e)));
}

/** A waiting step fell where no other message comes up: this one says so, if the user can see it. */
export function tellStepFell(id: number): void {
  if (!pageInView() || !liveRow(id, null)) {
    tellUnheard();
    return;
  }
  showToast(t('pantry.stepDropped', { name: stateItem(id)?.name ?? '' }), 'warning');
  stepsHeard(id);
}

/** Whether the parked steps of other loads wait for this page to come into view. */
let replayDue = false;

/**
 * What fell unheard, once the page is in view: the list is read first, so a
 * step that landed after all is not told. A list that cannot be read tells it
 * once the network is back, a page left for another module on the next render.
 */
export function tellUnheard(): void {
  if (!pageInView() || !pantryMod._container?.isConnected) return;
  if (!replayDue && !hasUnheard(pantryMod._userId)) return;
  reloadList().then((read) => {
    if (read && pantryMod._container?.isConnected) replayParkedSteps(Date.now(), !replayDue);
  });
}

/** The batches whose writes this page waits for, to tell what fell on them. */
const tellAfter = new Set<number>();
function tellUnheardAfterWrites(id: number): void {
  if (tellAfter.has(id)) return;
  tellAfter.add(id);
  queuedWritesEnd(id).then(() => {
    tellAfter.delete(id);
    tellUnheard();
  });
}

/** The replays on their way, by their step: what a closing page parks for each. */
const replaysOut = new Map<number, () => void>();

let unheardBound = false;
/** Bound once: back in view, the page tells what fell unheard; closing, it parks the replays on their way. */
function bindUnheard(): void {
  if (unheardBound) return;
  unheardBound = true;
  onBackInView(tellUnheard);
  bindOnlineRead();
  window.addEventListener('pagehide', () => { for (const park of replaysOut.values()) park(); });
}

/**
 * BACK ONLINE, THE LIST READS WHAT NOBODY KNEW (#3339/4). A read that failed
 * offline left the batch unknown until the next step read for itself; until
 * then the row showed a stock the server may no longer hold. Bound once, like
 * the pagehide flush; reads only while the page is shown (the container stays
 * set after the page is left, so it asks isConnected) and a batch is unknown
 * or a step fell unheard (#3722).
 */
function bindOnlineRead(): void {
  if (pantryMod._onlineReadBound) return;
  pantryMod._onlineReadBound = true;
  window.addEventListener('online', () => {
    if (!pantryMod._container?.isConnected) return;
    if (pageInView() && (replayDue || hasUnheard(pantryMod._userId))) tellUnheard();
    else if (unknownStock.size) reloadList();
  });
}

/**
 * A take or an undo whose outcome is open (#3307: no answer, an unreadable
 * one, a 5xx): the step still waiting for its write was counted from a stock
 * nobody knows now. Moving it would guess, and its absolute PATCH would write
 * over what may have been booked. It falls like a step whose write failed,
 * and the row shows the last stock the server confirmed.
 * @param {number} id
 * @returns whether one was waiting
 */
function dropWaitingStep(id: number): boolean {
  const waiting = intents.get(id);
  if (!waiting) return false;
  clearTimeout(waiting.timer);
  intents.delete(id);
  // What this page parked for the step on a pagehide falls with it: no later
  // load may write it (#3307, #3339/3), only tell it.
  stepFalls(waiting.key);
  const current = stateItem(id);
  const row = liveRow(id, null);
  if (row && current) refreshRowQuantity(row, withIntent(current));
  // The chips counted the step as well (#3339): a "low" it made, or took away,
  // goes with it, also when the list cannot be read afterwards.
  if (renderFilters().wasReset) pantryHooks.renderList!();
  return true;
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
 * hears it. A step that stays for a later load counts. One that fell does not
 * where the parked step knows its `baseVersion` (#3722): it is never written,
 * and had it landed after all, the version check refuses the step.
 *
 * Every batch whose step falls is named in ONE message: only one stands at a
 * time, a second would end the first. A step the server refuses later is
 * added to the names told before.
 *
 * Not decided here: what this page parked for a step still under way (it lives
 * and sends it: back from the background, or back on the pantry in the same
 * tab), and a batch this page is writing right now. Those entries stay for a
 * later load. What fell on this page is told like the rest (#3722). A page out
 * of view decides nothing yet: nobody would read what it says.
 * @param {number} [now]
 * @param {boolean} [own] only what this page parked: it was here all along
 */
export function replayParkedSteps(now: number = Date.now(), own: boolean = false): void {
  const user = pantryMod._userId;
  if (user === null) return;
  bindUnheard();
  if (!pageInView()) {
    replayDue ||= !own;
    return;
  }
  if (!own) {
    replayDue = false;
    dropForeignSteps(user);
  }
  const all = parkedSteps(user);
  const entries = all.filter((e) => (e.page === PAGE_INSTANCE ? hasFallen(e) : !own && !intents.has(e.batch)) && !hasQueuedWrite(e.batch));
  // What fell on a batch this page writes right now is told after that write.
  for (const e of all) if (e.page === PAGE_INSTANCE && hasFallen(e) && hasQueuedWrite(e.batch)) tellUnheardAfterWrites(e.batch);
  const fell = new Map<number, string>();
  // A batch dropped here because a step of it went out as the page closed
  // (#3594): its outcome is unclear, never "wasn't sent" - the two say
  // different things (#3706). A batch can get both kinds of drop (its notice,
  // and a plain entry of the same batch); then the sent one wins, since
  // telling the user "wasn't sent" would be wrong for what was.
  const sentBatches = new Set<number>();
  let decided = false;
  const sentence = (all: string[], oneKey: string, manyKey: string): string[] => {
    const names = [...new Set(all)];
    if (!names.length) return [];
    return [names.length === 1
      ? t(oneKey, { name: names[0] })
      : t(manyKey, { names: new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(names) })];
  };
  const tell = () => {
    const namesOf = (sent: boolean) => [...fell].filter(([id]) => sentBatches.has(id) === sent).map(([, name]) => name);
    const sentences = [
      ...sentence(namesOf(false), 'pantry.parkedStepDropped', 'pantry.parkedStepsDropped'),
      ...sentence(namesOf(true), 'pantry.parkedStepUnclear', 'pantry.parkedStepsUnclear'),
    ];
    // One message, also for both kinds: a second toast would end the first unread.
    if (sentences.length) showToast(sentences.join(' '), 'warning', 3000 * sentences.length);
  };
  const drop = (id: number, name: string, sent = false) => {
    fell.set(id, name);
    if (sent) sentBatches.add(id);
    if (decided) tell();
  };
  // A step sent as its page closed that the stock shows as landed (#3594) is
  // done: not told, and no second step beside another entry of its batch.
  const landed = new Set(entries.filter((e) => {
    const item = stateItem(e.batch);
    return item && sentLanded(e, item.quantity, versionOf(item));
  }));
  /** Whether another entry of the batch keeps this one from being written. */
  const contested = (entry: (typeof all)[number]) => all.some((e) => e !== entry && e.batch === entry.batch && !landed.has(e)
    && !(hasFallen(e) && !isNotice(entry) && entry.baseVersion != null));
  for (const entry of entries) {
    if (landed.has(entry)) continue;
    const current = stateItem(entry.batch);
    if (!current) continue;
    if (contested(entry)) {
      drop(entry.batch, current.name, isNotice(entry) && entry.sent != null);
      continue;
    }
    if (isNotice(entry)) {
      drop(entry.batch, current.name, entry.sent != null);
      continue;
    }
    if (parkedTooOld(entry, now) || entry.unit !== String(current.unit ?? '')
      || !bookingLanded(entry, current.quantity, current.version)) {
      drop(entry.batch, current.name);
      continue;
    }
    const quantity = normalizePantryQuantity(stockAfterBooking(entry) + entry.net, { fallback: Number(current.quantity) });
    const expectedVersion = expectedVersionAfterBooking(entry) ?? versionOf(current);
    // The replay is a step of this page from here on (#3722).
    const key = stepKey(entry.batch, ++pantryMod._quantitySeq);
    const sent = { sent: quantity, ...(expectedVersion != null ? { sentVersion: expectedVersion } : {}) };
    // `fell`: it is never sent again, so it keeps no other step from being written.
    replaysOut.set(key.step, () => parkStep(key, { batch: entry.batch, notice: true, fell: true, ...sent, at: Date.now(), user }));
    queueWrite(entry.batch, async (signal) => {
      // keepalive: its entry is out of storage already, so a page that ends
      // now must not take the request with it. Send `expected_version` (#3388)
      // so a write landing between the load and this replay is refused.
      const body = expectedVersion != null ? { quantity, expected_version: expectedVersion } : { quantity };
      let res;
      try {
        res = await api.patch(`/pantry/${entry.batch}`, body, { keepalive: true, signal });
      } catch (err) {
        if (signal.aborted) throw err;
        const conflictData = versionConflictData(err);
        // Another visible tab replayed the same parked step first, leaving the
        // exact quantity and version this replay wanted: treat it as confirmed (#3729).
        if (expectedVersion != null && conflictData && conflictMatches(conflictData, quantity, expectedVersion + 1)) {
          res = { data: conflictData };
        } else {
          throw err;
        }
      }
      if (signal.aborted) return;
      if (!res?.data) throw Object.assign(new Error('The parked step answered without a readable receipt.'), { status: 0 });
      unparkStep(key);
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
        if (key.session === sessionNumber()) restoreParkedStep(entry);
        unparkStep(key);
        return;
      }
      stepFalls(key, sentOpen(err, quantity, expectedVersion));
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
      // Not only that something failed: the rescued change is gone, check the
      // stock. A step that waited behind it fell as well: the same message.
      drop(entry.batch, current.name);
      stepsHeard(entry.batch);
    }).finally(() => replaysOut.delete(key.step));
  }
  decided = true;
  tell();
  // After the message, not before (#3722). A replay starts only after this.
  removeParked(entries);
}
