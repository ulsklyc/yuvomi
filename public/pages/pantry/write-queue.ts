/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 *
 * THE WRITES OF ONE BATCH, AS ONE STATE MACHINE (#3339). Since #3307/#3335 the
 * per-batch write path carried its state in four places of the page, each
 * added for one case: the stepper intent (`intents`), the queue
 * (`writeQueues`), the unknown stock after an open outcome (`unknownStock`)
 * and the load-order guard (`settledAt`). Together they are one machine per
 * batch, and this module names it:
 *
 *   known           nothing waits, nothing runs, the state holds the stock
 *   step-waiting    a stepper intent waits for its debounce or its turn
 *   write-in-flight a PATCH, take or undo of the batch is on its way
 *   stock-unknown   a take or undo ended with an open outcome: booked or not,
 *                   nobody knows until the stock is read again
 *
 * The phase (phaseOf) is a view derived from that state, not a machine that
 * drives itself: the transitions are made by the callers in stock.ts and
 * quantity.ts (a step queued or settled, a take or undo with an open outcome,
 * a read that settles), which also say what one means on the page (the row,
 * the filters, a toast). This module holds no DOM; it owns the queue, its
 * timeout and the derived phase. Tested on the module
 * (test:pantry-write-queue) and, through the page, by test:pantry-take.
 */

import { intents, unknownStock } from './state.ts';

/**
 * What a write of the batch is: the stepper's absolute PATCH, or a take or undo
 * (a delta). A `settle` is no write: it puts a list already read in its turn
 * behind the writes before it (stock.ts, reloadList) and sends nothing.
 */
type PantryWriteKind = 'step' | 'take' | 'undo' | 'settle';

/** The write a batch has on its way. */
export interface PantryRunningWrite {
  kind: PantryWriteKind;
  /** For a step: the intent's sequence number, quantity, and optimistic-concurrency version it sends. */
  seq?: number;
  quantity?: number;
  expectedVersion?: number | null;
  /** For a take or an undo: the amount it books (a parked step needs it, outbox.ts). */
  amount?: number;
  /** Whether this write already goes out with keepalive, or has a keepalive resend beside it. */
  keepalive?: boolean;
}

/** The queue of one batch: its end, how many writes are queued or running, and the one running. */
interface PantryBatchWrites {
  tail: Promise<void>;
  pending: number;
  running: PantryRunningWrite | null;
  /** Writes sent beside the running one (sendAlongside), counted in `pending`. */
  alongside: number;
  /** Settles waiting for their turn, counted in `pending`. */
  settles: number;
}

export type PantryWritePhase = 'known' | 'step-waiting' | 'write-in-flight' | 'stock-unknown';

/**
 * ONE WRITE AT A TIME PER BATCH (#3307): the stepper's PATCH, a take and its
 * undo. They speak in two languages - the stepper sends the quantity the row
 * showed (absolute), a take and its undo send an amount the server adds or
 * subtracts (a delta). In flight side by side, whichever arrives last wins: an
 * undo pressed while a step's PATCH was on its way could be overwritten by it,
 * or overtake it. In a row, every write starts from what the one before left.
 *
 * The tail of each batch never rejects, so one failed write does not stop the
 * next.
 */
const batches = new Map<number, PantryBatchWrites>();

/**
 * Runs `write` after every write of this batch already queued.
 *
 * A WRITE THAT NEVER SETTLES DOES NOT HOLD ITS BATCH (#3339/2). api.js sets no
 * fetch timeout; without one here, a request that hung blocked every later
 * write of the batch, the pagehide flush included. After `WRITE_TIMEOUT_MS`
 * the queue aborts the request (`signal`) and the write ends as an open
 * outcome (writeTimedOut, status 408): written or not, nobody knows, so the
 * caller treats it like a lost answer. The next write starts then, also when
 * the request ignored the abort.
 *
 * The abort is no guarantee that nothing lands: a request already on its way
 * (a proxy's buffer, a network that held it) can still reach the server after
 * a later write, and an absolute PATCH then writes over a take or a newer
 * step. The client cannot see that; only the server can refuse it (#3388:
 * optimistic concurrency for PATCH /pantry/:id).
 * @template T
 */
export function queueWrite<T>(id: number, write: (signal: AbortSignal) => Promise<T>, running: PantryRunningWrite = { kind: 'step' }): Promise<T> {
  const batch = batches.get(id) ?? { tail: Promise.resolve(), pending: 0, running: null, alongside: 0, settles: 0 };
  batches.set(id, batch);
  batch.pending += 1;
  if (running.kind === 'settle') batch.settles += 1;
  const run = batch.tail.then(() => {
    if (running.kind === 'settle') batch.settles -= 1;
    batch.running = running;
    return withTimeout(write);
  });
  const end = run.then(() => {}, () => {}).then(() => {
    batch.running = null;
    batch.pending -= 1;
    if (batches.get(id) === batch && batch.pending === 0) batches.delete(id);
  });
  batch.tail = end;
  return run;
}

/** Whether any write of the batch is queued or on its way. */
export function hasQueuedWrite(id: number): boolean {
  return batches.has(id);
}

/** Resolves once what is queued for the batch now has ended; more may have been queued since. */
export function queuedWritesEnd(id: number): Promise<void> {
  return batches.get(id)?.tail ?? Promise.resolve();
}

/** The write the batch has on its way, or null. */
export function runningWrite(id: number): PantryRunningWrite | null {
  return batches.get(id)?.running ?? null;
}

/**
 * How many writes of the batch wait behind the one on its way. A settle does
 * not count (#3339): it sends nothing, so it neither overwrites a keepalive
 * resend nor is overwritten by one, and counting it left a step without the
 * resend when the page went.
 */
export function writesBehind(id: number): number {
  const batch = batches.get(id);
  if (!batch) return 0;
  return batch.pending - batch.alongside - batch.settles - (batch.running ? 1 : 0);
}

/**
 * Sends `write` NOW, beside the write on its way, and makes every later write
 * of the batch wait for both. Only for a write that carries the same absolute
 * value as the one running, with nothing queued behind it: the keepalive
 * resend of a step whose own PATCH is on its way when the page goes (#3339/1).
 * The resend outlives the document, the PATCH without keepalive may not; two
 * landings of the same absolute value leave the same stock.
 */
export function sendAlongside(id: number, write: (signal: AbortSignal) => Promise<unknown>): Promise<unknown> {
  const batch = batches.get(id);
  if (!batch) return Promise.resolve();
  batch.pending += 1;
  batch.alongside += 1;
  // The same timeout as a queued write: a resend that hangs (the page came
  // back from the bfcache, the app was switched) does not hold the batch for
  // good. Given up, it is an open outcome like any other (writeTimedOut).
  const sent = withTimeout(write);
  const done = sent.then(() => {}, () => {});
  const tail = batch.tail;
  const end = Promise.all([tail, done]).then(() => {
    batch.alongside -= 1;
    batch.pending -= 1;
    if (batches.get(id) === batch && batch.pending === 0) batches.delete(id);
  });
  batch.tail = end;
  return sent;
}

/**
 * Runs `write` with the batch's timeout (#3339/2): after `WRITE_TIMEOUT_MS`
 * the request is aborted (`signal`) and the promise rejects with an open
 * outcome (writeTimedOut), also when the request ignored the abort.
 *
 * ONLY VISIBLE TIME COUNTS. A step tapped, the phone locked, woken after
 * more than the timeout: the browser held the request and the timer alike,
 * and the overdue timer runs at once on waking - before the answer, maybe
 * before the page hears it is visible again. Restarting it on
 * visibilitychange would lose that race. So the timer, when it runs, asks how
 * long the page was visible since the write started (hiddenMs) and waits out
 * the rest of the timeout if that was less.
 * @template T
 */
function withTimeout<T>(write: (signal: AbortSignal) => Promise<T>): Promise<T> {
  watchVisibility();
  const controller = new AbortController();
  const limit = writeTimeoutOverride ?? WRITE_TIMEOUT_MS;
  const started = clock();
  const hiddenAtStart = hiddenMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    const check = () => {
      // Visible again without the event (it can stay out, WebKit standalone):
      // the hidden span ends now, or it would grow forever and the write
      // would never be given up.
      if (hiddenSince != null && typeof document !== 'undefined' && document.visibilityState === 'visible') pageShown();
      const visible = clock() - started - (hiddenMs() - hiddenAtStart);
      if (visible < limit) {
        timer = setTimeout(check, limit - visible);
        return;
      }
      controller.abort();
      reject(writeTimeoutError());
    };
    timer = setTimeout(check, limit);
  });
  return Promise.race([write(controller.signal), expired]).finally(() => clearTimeout(timer));
}

/**
 * The clock of the timeout: monotonic, so a wall clock set back (a time
 * sync, a zone change) does not stretch the wait.
 */
let clock: () => number = () => performance.now();

/** Test hook: another clock (a mocked Date.now); null restores performance.now. */
export function setClockForTest(fn: (() => number) | null): void {
  clock = fn ?? (() => performance.now());
}

/** How long the page was hidden, in all, since the queue started watching (ms). */
let hiddenTotal = 0;
/** Since when the page is hidden (ms since the epoch), or null while it is visible. */
let hiddenSince: number | null = null;
let watching = false;

/**
 * The hidden time so far, the span still running included: a timer that runs
 * on waking, before visibilitychange arrives, counts the time asleep as hidden.
 */
function hiddenMs(): number {
  return hiddenTotal + (hiddenSince == null ? 0 : clock() - hiddenSince);
}

/** Follows the page's visibility from the first write on (bfcache included: pagehide/pageshow). */
export function watchVisibility(): void {
  if (watching || typeof document === 'undefined') return;
  watching = true;
  if (document.visibilityState === 'hidden') pageHidden();
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? pageHidden() : pageShown()));
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', pageHidden);
    window.addEventListener('pageshow', pageShown);
  }
}

/** The page went out of view: a hidden span starts, unless one runs. */
function pageHidden(): void {
  if (hiddenSince == null) hiddenSince = clock();
}

/** The page is in view again: the hidden span ends and counts. */
function pageShown(): void {
  // `pageshow` also fires in a tab behind another one: not in view yet, the
  // visibilitychange follows (#3722).
  if (hiddenSince == null || document.visibilityState === 'hidden') return;
  hiddenTotal += clock() - hiddenSince;
  hiddenSince = null;
  for (const back of backInView) back();
}

/** Called each time the page comes back into view (#3722). */
const backInView: Array<() => void> = [];
export function onBackInView(fn: () => void): void {
  watchVisibility();
  backInView.push(fn);
}

/** Whether the user can see the page now: from pagehide on not, until it is shown again. */
export function pageInView(): boolean {
  return hiddenSince == null && document.visibilityState !== 'hidden';
}

/** Where the batch stands in the machine (see the head of this file). */
export function phaseOf(id: number): PantryWritePhase {
  if (unknownStock.has(id)) return 'stock-unknown';
  const running = batches.get(id)?.running;
  if (running && running.kind !== 'settle') return 'write-in-flight';
  if (intents.has(id)) return 'step-waiting';
  return 'known';
}

/** Test hook: every queue empty, as on a fresh page. */
export function resetWriteQueuesForTest(): void {
  batches.clear();
  hiddenTotal = 0;
  hiddenSince = null;
}

/** The error a write ends with when the queue gave it up: an open outcome (408), named TimeoutError. */
function writeTimeoutError(): Error & { status: number } {
  return Object.assign(new Error('The write took too long and was given up.'), { name: 'TimeoutError', status: 408 });
}

/** Whether a write ended because the queue gave it up (#3339/2). */
export function writeTimedOut(err: unknown): boolean {
  return (err as { name?: string; status?: number } | null)?.name === 'TimeoutError' && (err as { status?: number }).status === 408;
}

/** How long a write of a batch may take before the queue gives it up (#3339/2). */
export const WRITE_TIMEOUT_MS = 20_000;

let writeTimeoutOverride: number | null = null;

/** Test hook: a shorter timeout; null restores the default. */
export function setWriteTimeoutMsForTest(ms: number | null): void {
  writeTimeoutOverride = ms;
}
