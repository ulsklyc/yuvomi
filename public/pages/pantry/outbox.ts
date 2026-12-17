/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 *
 * A STEP THE PAGE COULD NOT SEND BEFORE IT ENDED (#3339/3). On pagehide the
 * stepper flushes its waiting step with keepalive, in the batch's write queue.
 * With a take or an undo still on its way in front of it, the step waits for
 * that booking - and a page that really ends meanwhile never sends it.
 * Sending it at once would be worse: the step is an absolute quantity counted
 * from the stock before the booking, and landing after it, it would erase it.
 *
 * So the step is parked here, in localStorage, and decided on the next load
 * of the page: is the batch now exactly where the booking leaves the stock
 * the step was counted from, the booking landed and nothing else moved it,
 * and the step goes out on top of it (its net steps). Anything else - the
 * booking did not land, another device changed the batch, the batch is gone -
 * writes nothing, and the user hears that the change was not taken over.
 *
 * Only ids and amounts are kept, never a token. An entry belongs to the user
 * who parked it (another user on the same device drops it) and to the
 * household of this origin (localStorage is per origin, an instance is one
 * household). It expires after a day: a step older than that is no longer
 * what anybody means.
 */

import { normalizePantryQuantity } from '/shared/pantry-units.js';

const OUTBOX_KEY = 'yuvomi:pantry:outbox';

/** How long a parked step is worth deciding on the next load. */
const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** A step parked on pagehide behind a take or an undo of its batch. */
interface PantryParkedStep {
  /** The batch (pantry item id). */
  batch: number;
  /** The server stock the step was counted from, before the booking in front of it. */
  base: number;
  /** The steps the user tapped from `base`: what the step adds on top of the stock. */
  net: number;
  /** The booking that was on its way in front of the step. */
  booking: { kind: 'take' | 'undo'; amount: number };
  /** When it was parked (ms since the epoch). */
  at: number;
  /** The user who parked it. */
  user: number | null;
}

function isParkedStep(entry: unknown): entry is PantryParkedStep {
  const e = entry as PantryParkedStep | null;
  return Boolean(e)
    && Number.isInteger(e!.batch) && e!.batch > 0
    && Number.isFinite(e!.base) && Number.isFinite(e!.net) && Number.isFinite(e!.at)
    && (e!.booking?.kind === 'take' || e!.booking?.kind === 'undo') && Number.isFinite(e!.booking.amount)
    && (e!.user === null || Number.isInteger(e!.user));
}

function readAll(): PantryParkedStep[] {
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(isParkedStep) : [];
  } catch {
    return [];
  }
}

function writeAll(list: PantryParkedStep[]): void {
  try {
    if (list.length) localStorage.setItem(OUTBOX_KEY, JSON.stringify(list));
    else localStorage.removeItem(OUTBOX_KEY);
  } catch {
    // Storage full or blocked: the step is lost as before #3339/3.
  }
}

/** Parks the step of a batch; a step parked before for the same batch is replaced. */
export function parkStep(entry: PantryParkedStep): void {
  writeAll([...readAll().filter((e) => e.batch !== entry.batch), entry]);
}

/** The page lives on and the step's own write runs: what was parked for the batch is void. */
export function unparkStep(batch: number): void {
  const list = readAll();
  if (list.some((e) => e.batch === batch)) writeAll(list.filter((e) => e.batch !== batch));
}

/**
 * Every parked step, taken out of storage: the ones of `user` not older than
 * a day are returned to be decided, the rest is dropped without a word.
 */
export function takeParkedSteps(user: number | null, now: number): PantryParkedStep[] {
  const list = readAll();
  if (!list.length) return [];
  writeAll([]);
  return list.filter((e) => e.user === user && now - e.at >= 0 && now - e.at <= OUTBOX_MAX_AGE_MS);
}

/**
 * The stock the booking leaves behind on `base`, as the server books it
 * (routes/pantry.js shiftQuantity: MIN(max, MAX(0, ROUND(q + delta, 2)))).
 */
export function stockAfterBooking(entry: PantryParkedStep): number {
  const delta = entry.booking.kind === 'take' ? -entry.booking.amount : entry.booking.amount;
  // The same rounding and bounds as the server (normalizePantryQuantity).
  return normalizePantryQuantity(entry.base + delta, { fallback: entry.base });
}

/** Whether the batch stands where the booking leaves it, so the step may go out on top. */
export function bookingLanded(entry: PantryParkedStep, stock: unknown): boolean {
  if (stock == null || stock === '') return false;
  const now = normalizePantryQuantity(stock, { fallback: NaN });
  return Number.isFinite(now) && now === stockAfterBooking(entry);
}
