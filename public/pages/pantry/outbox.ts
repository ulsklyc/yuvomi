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
 * does not decide what it parked itself while that step is under way. A step
 * going out in another tab never clears an entry of this one; the next load of
 * another tab or document, though, decides it like any entry not its own.
 *
 * AN ENTRY BELONGS TO ONE STEP, AND LEAVES FOR ONE OF TWO REASONS (#3722): the
 * step is settled (it goes out, or its answer was read), or the user has heard
 * that it fell. Keyed by the batch alone, whatever touched the batch cleared
 * the entries of other steps as well, and nobody heard of those. A step that
 * replaced one still open holds it in its quantity and answers for it
 * (`covers`, PantryIntent). A step that FALLS becomes a notice marked `fell`:
 * never written, told by the next load, or by this page once it is in view.
 * It goes after the message is up, not before: rather told twice than never.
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
import { PANTRY_OUTBOX_KEY as OUTBOX_KEY, sessionNumber } from '/utils/pantry-outbox.ts';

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
  /** The intent's number (#3722); an entry parked before that has none. */
  step?: number;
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
  /**
   * The step fell and nobody has heard it yet (#3722). An extra field on a
   * notice: a tab that still runs older code tells it like any other.
   */
  fell?: true;
  /** No answer came at all: the request may still reach the server (#3812). */
  late?: true;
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
  if (e.step !== undefined && !Number.isInteger(e.step)) return false;
  return Number.isFinite(e.base) && Number.isFinite(e.net) && typeof e.unit === 'string'
    && (e.baseVersion === undefined || (Number.isInteger(e.baseVersion) && e.baseVersion >= 1))
    && (e.booking?.kind === 'take' || e.booking?.kind === 'undo') && Number.isFinite(e.booking.amount);
}

/** Whether a parked step is only a notice (PantryParkedNotice). */
export function isNotice(entry: PantryParkedStep): entry is PantryParkedNotice {
  return 'notice' in entry && entry.notice === true;
}

/**
 * Whether the entry stands for a step nobody sends again (#3722): it fell, or
 * it is a replay that was on its way as its page closed. Only for the latter
 * something may still be under way, and its queue then holds back the message.
 */
export function hasFallen(entry: PantryParkedStep): boolean {
  return isNotice(entry) && entry.fell === true;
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
type PantryParkedInput = DistributiveOmit<PantryParkedStep, 'page' | 'user' | 'step'> & { user: number | null };
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The steps of one batch an entry answers for: the newest, and the ones it replaced while they were open. */
export interface PantryStepKey {
  batch: number;
  step: number;
  covers: readonly number[];
  /** The session the step was tapped in (sessionNumber): once it ended, nothing is parked for it. */
  session: number;
}

/** The key of a new step. */
export function stepKey(batch: number, step: number, replaced?: PantryStepKey): PantryStepKey {
  return { batch, step, covers: replaced ? [...replaced.covers, replaced.step] : [], session: sessionNumber() };
}

/** Whether this page parked the entry for one of these steps. */
function parkedFor(entry: PantryParkedStep, { batch, step, covers }: PantryStepKey): boolean {
  return entry.batch === batch && entry.page === PAGE_INSTANCE && entry.step != null
    && (entry.step === step || covers.includes(entry.step));
}

/**
 * Parks a step for this page, in place of what it parked for the same step or
 * for one this step covers. Nobody signed in, or the step's session over:
 * nothing is parked, nobody could have it decided.
 */
export function parkStep(key: PantryStepKey, entry: PantryParkedInput): void {
  if (entry.user === null || key.session !== sessionNumber()) return;
  const parked = { ...entry, batch: key.batch, step: key.step, page: PAGE_INSTANCE } as PantryParkedStep;
  writeAll([...readAll().filter((e) => !parkedFor(e, key)), parked]);
}

/** The step is settled, or the user has heard that it fell: its entry goes, another step's stays. */
export function unparkStep(key: PantryStepKey): void {
  const list = readAll();
  if (list.some((e) => parkedFor(e, key))) writeAll(list.filter((e) => !parkedFor(e, key)));
}

/** What this page parked for the step, or undefined. */
export function parkedStep(key: PantryStepKey): PantryParkedStep | undefined {
  return readAll().find((e) => parkedFor(e, key));
}

/**
 * Another write of this page goes out on the batch: whether the steps that
 * fell before it landed is decided by the stock it finds. Read from the stock
 * it leaves, the same amount would pass for theirs (#3722). Landed: the entry
 * goes. Not: it keeps no amount to compare later, and is told.
 *
 * With `mayLandLate`, a step no answer came for keeps its amount once more
 * (#3812): its request may still be on its way.
 * @returns whether one is left that may still land
 */
export function decideFallen(batch: number, landed: (entry: PantryParkedNotice) => boolean, mayLandLate = false): boolean {
  const list = readAll();
  const mine = (e: PantryParkedStep) => e.batch === batch && e.page === PAGE_INSTANCE && hasFallen(e);
  if (!list.some(mine)) return false;
  let open = false;
  writeAll(list.filter((e) => !(mine(e) && landed(e as PantryParkedNotice))).map((e) => {
    if (!mine(e)) return e;
    const { sent, sentVersion: _version, late, ...rest } = e as PantryParkedNotice;
    if (!mayLandLate || !late || sent == null) return rest;
    open = true;
    return e;
  }));
  return open;
}

/** Whether a step of this page fell without the user hearing it yet. */
export function hasUnheard(user: number | null): boolean {
  return readAll().some((e) => e.page === PAGE_INSTANCE && e.user === user && hasFallen(e));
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
  writeAll([...readAll().filter((e) => !(e.batch === entry.batch && e.page === entry.page && e.step === entry.step)), entry]);
}

/** Every parked step of this user, as it stands in storage. Nobody signed in: none. */
export function parkedSteps(user: number | null): PantryParkedStep[] {
  return user === null ? [] : readAll().filter((e) => e.user === user);
}

/** Another user's entries on this device: dropped without a word. */
export function dropForeignSteps(user: number | null): void {
  if (user === null) return;
  const list = readAll();
  if (list.some((e) => e.user !== user)) writeAll(list.filter((e) => e.user === user));
}

/** These entries are decided: out of storage, whoever parked them. */
export function removeParked(entries: readonly PantryParkedStep[]): void {
  if (!entries.length) return;
  const gone = new Set(entries.map((e) => JSON.stringify(e)));
  writeAll(readAll().filter((e) => !gone.has(JSON.stringify(e))));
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
