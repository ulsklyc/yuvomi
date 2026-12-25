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
 * Only ids, amounts and the unit are kept, never a token. An entry belongs
 * to the user who parked it (another user on the same device drops it, and
 * nobody signed in parks nothing) and to the household of this origin
 * (localStorage is per origin, an instance is one household).
 *
 * An entry also names the page that parked it (PAGE_INSTANCE, one per load
 * of the document, not per render): a page that went to the background or
 * left the pantry and came back still lives and sends its own step, so it
 * neither decides nor clears what it parked itself. Its step clears the
 * entry when it goes out, or when it falls (an open outcome, a timeout): the
 * user saw it dropped then, and no later load may write it. A step going out
 * in another tab never clears an entry of this one; the next load of another
 * tab or document, though, decides it like any entry not its own.
 *
 * A STEP SENT WHILE THE PAGE CLOSES (#3594) parks a notice too: nobody may be
 * left to read its answer. It carries what was sent (quantity, expected
 * version) and the step's number. A living page that reads the answer, or
 * tells the failure on a pantry in view (#3719), removes it. Left behind, the next load
 * says nothing if the batch holds that quantity one version on (quantity alone
 * where no version is known), and tells the change as dropped otherwise.
 *
 * When `baseVersion` is present (#3388), the next load also requires the batch's
 * `version` to be `baseVersion + 1` (the single booking in front of the step),
 * closing ABA (another device moving the stock away and back to the same number)
 * and sending `expected_version` on the replay PATCH so a concurrent write
 * between load and replay is refused by the server as well. Entries without
 * `baseVersion` (parked before the upgrade) keep the stock-only check within the
 * two-hour window.
 */

import { normalizePantryQuantity } from '/shared/pantry-units.ts';
import { PANTRY_OUTBOX_KEY as OUTBOX_KEY } from '/utils/pantry-outbox.ts';

/** How long a parked step may be written on the next load; older ones are only told. */
const OUTBOX_MAX_AGE_MS = 2 * 60 * 60 * 1000;

/**
 * This load of the page: a random id per document, so an entry tells the page
 * that parked it from any other (another tab, a later load). Not
 * crypto.randomUUID: a self-hosted instance on a plain LAN address is no
 * secure context.
 */
export const PAGE_INSTANCE = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** A step parked on pagehide behind a take or an undo of its batch, to be written on top of it. */
interface PantryParkedReplay {
  /** The batch (pantry item id). */
  batch: number;
  /** The server stock the step was counted from, before the booking in front of it. */
  base: number;
  /** The batch `version` at `base`, before the booking in front of it (#3388). */
  baseVersion?: number;
  /** The steps the user tapped from `base`: what the step adds on top of the stock. */
  net: number;
  /** The booking that was on its way in front of the step. */
  booking: { kind: 'take' | 'undo'; amount: number };
  /** The unit the amounts are in: a batch now in another unit is not written. */
  unit: string;
  /** When it was parked (ms since the epoch). */
  at: number;
  /** The user who parked it. */
  user: number;
  /** The page load that parked it (PAGE_INSTANCE). */
  page: string;
}

/**
 * A step parked behind more than that one booking, or on a stock not known:
 * where the next load finds the batch says nothing about whether the step
 * belongs on top. It is never written; the next load only tells the user
 * that the change was not taken over, so no step is lost without a word.
 */
interface PantryParkedNotice {
  batch: number;
  notice: true;
  /** For a step that went out as the page closed (#3594): the quantity it sent, */
  sent?: number;
  /** the `expected_version` it sent with it, */
  sentVersion?: number;
  /** and its intent's number, so only its own answer removes the notice. */
  step?: number;
  at: number;
  user: number;
  page: string;
}

type PantryParkedStep = PantryParkedReplay | PantryParkedNotice;

function isParkedStep(entry: unknown): entry is PantryParkedStep {
  const e = entry as (PantryParkedReplay & { notice?: unknown }) | null;
  if (!e || !Number.isInteger(e.batch) || e.batch <= 0 || !Number.isFinite(e.at)) return false;
  if (!Number.isInteger(e.user) || typeof e.page !== 'string') return false;
  if (e.notice === true) {
    const n = e as unknown as PantryParkedNotice;
    return (n.sent === undefined || Number.isFinite(n.sent))
      && (n.sentVersion === undefined || (Number.isInteger(n.sentVersion) && n.sentVersion >= 1))
      && (n.step === undefined || Number.isInteger(n.step));
  }
  return Number.isFinite(e.base) && Number.isFinite(e.net) && typeof e.unit === 'string'
    && (e.baseVersion === undefined || (Number.isInteger(e.baseVersion) && e.baseVersion >= 1))
    && (e.booking?.kind === 'take' || e.booking?.kind === 'undo') && Number.isFinite(e.booking.amount);
}

/** Whether a parked step is only a notice (PantryParkedNotice). */
export function isNotice(entry: PantryParkedStep): entry is PantryParkedNotice {
  return 'notice' in entry && entry.notice === true;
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

/** What a caller hands to parkStep: the page that parks it is this one. */
type PantryParkedInput = DistributiveOmit<PantryParkedStep, 'page' | 'user'> & { user: number | null };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * Parks the step of a batch for this page; a step this page parked before for
 * the same batch is replaced. Nobody signed in: nothing is parked, nobody
 * could have it decided.
 */
export function parkStep(entry: PantryParkedInput): void {
  if (entry.user === null) return;
  const parked = { ...entry, user: entry.user, page: PAGE_INSTANCE } as PantryParkedStep;
  writeAll([...readAll().filter((e) => !(e.batch === entry.batch && e.page === PAGE_INSTANCE)), parked]);
}

/**
 * The page lives on and the step's own write goes out: what this page parked
 * for the batch is void. An entry of another tab stays; that tab decides it.
 */
export function unparkStep(batch: number): void {
  const list = readAll();
  if (list.some((e) => e.batch === batch && e.page === PAGE_INSTANCE)) {
    writeAll(list.filter((e) => !(e.batch === batch && e.page === PAGE_INSTANCE)));
  }
}

/** The answer of the step sent as `step` was read (#3594): its notice goes, a later step's stays. */
export function unparkSent(batch: number, step: number): void {
  const list = readAll();
  const own = (e: PantryParkedStep) => e.batch === batch && e.page === PAGE_INSTANCE && isNotice(e) && e.step === step;
  if (list.some(own)) writeAll(list.filter((e) => !own(e)));
}

/** Whether the batch shows that the step a notice stands for landed (#3594). */
export function sentLanded(entry: PantryParkedStep, stock: unknown, version: number | null): boolean {
  if (!isNotice(entry) || entry.sent == null) return false;
  if (normalizePantryQuantity(stock, { fallback: NaN }) !== entry.sent) return false;
  return entry.sentVersion == null || version == null || version === entry.sentVersion + 1;
}

/**
 * A parked step whose replay the rate limit refused (429, nothing booked):
 * back into storage as it was, for the next load to decide.
 */
export function restoreParkedStep(entry: PantryParkedStep): void {
  writeAll([...readAll().filter((e) => !(e.batch === entry.batch && e.page === entry.page)), entry]);
}

/**
 * The parked steps to decide on this load, taken out of storage. An entry
 * `stays` stays in storage untouched (one this page parked itself, or a
 * batch this page is writing right now). Of the rest, the ones of `user` are
 * returned; another user's are dropped without a word. Nobody signed in:
 * nothing is taken.
 */
export function takeParkedSteps(user: number | null, stays: (entry: PantryParkedStep) => boolean): PantryParkedStep[] {
  if (user === null) return [];
  const list = readAll();
  if (!list.length) return [];
  const kept = list.filter(stays);
  if (kept.length === list.length) return [];
  writeAll(kept);
  return list.filter((e) => !kept.includes(e) && e.user === user);
}

/** Whether a step of this user for the batch is still parked, left for a later load. */
export function stillParked(batch: number, user: number | null): boolean {
  return readAll().some((e) => e.batch === batch && e.user === user);
}

/** Whether a parked step is too old (or from a clock ahead) to be written; it is only told then. */
export function parkedTooOld(entry: PantryParkedStep, now: number): boolean {
  return now - entry.at < 0 || now - entry.at > OUTBOX_MAX_AGE_MS;
}

/**
 * The stock the booking leaves behind on `base`, as the server books it
 * (routes/pantry.js shiftQuantity: MIN(max, MAX(0, ROUND(q + delta, 2)))).
 */
export function stockAfterBooking(entry: PantryParkedReplay): number {
  // The route normalizes the amount before it books (routes/pantry.js, take
  // and undo), with the same shared function: an amount of 1.005 books 1.
  const amount = normalizePantryQuantity(entry.booking.amount, { fallback: 0 });
  // The base is a stock the server stored (the state holds nothing else), on
  // the same grid of two decimals: the server's SQL ROUND only ever sees a
  // sum of two such numbers plus binary noise, and rounds it as
  // normalizePantryQuantity does (test:pantry-outbox holds this against the
  // real take and undo routes).
  const { base } = entry;
  return normalizePantryQuantity(entry.booking.kind === 'take' ? base - amount : base + amount, { fallback: base });
}

/**
 * The batch `version` the single booking in front of the parked step leaves
 * behind (`baseVersion + 1`), or null for a legacy entry without `baseVersion`.
 */
export function expectedVersionAfterBooking(entry: PantryParkedReplay): number | null {
  return entry.baseVersion != null ? entry.baseVersion + 1 : null;
}

/**
 * Whether the batch stands where the booking leaves it, so the step may go out
 * on top. When `entry.baseVersion` is set (#3388), the batch's `version` must
 * equal `baseVersion + 1` as well, rejecting ABA sequences where another device
 * moved the stock away and back to the same number.
 */
export function bookingLanded(entry: PantryParkedReplay, stock: unknown, version?: unknown): boolean {
  if (stock == null || stock === '') return false;
  const now = normalizePantryQuantity(stock, { fallback: NaN });
  if (!Number.isFinite(now) || now !== stockAfterBooking(entry)) return false;
  const expectedVersion = expectedVersionAfterBooking(entry);
  if (expectedVersion != null) {
    return typeof version === 'number' && Number.isInteger(version) && version === expectedVersion;
  }
  return true;
}
