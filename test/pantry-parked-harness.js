/**
 * What the suites of a parked pantry step share (test-pantry-parked.js, test-pantry-unheard.js),
 * on top of pantry-take-harness.js: the window events, a step parked behind an undo, the next
 * load that finds it, and a step on its way as the page closes.
 */
import assert from 'node:assert/strict';
import {
  storage, OUTBOX, parked, P, BUTTER_ID, until, drain, gate, stubServer, stage, butter, take, windowListeners,
} from './pantry-take-harness.js';

const { pantryMod } = /** @type {any} */ (await import('../public/pages/pantry/state.ts'));

/** The window event as the browser fires it: every listener the page bound. */
export const fire = (/** @type {string} */ type) => { for (const fn of windowListeners[type] ?? []) fn({}); };

/**
 * Butter after a take of 30 (220), its undo of 30 held in transit, and one step
 * of 100 down whose write waits behind the undo; then the page goes (pagehide).
 * @param {{ debounceOpen?: boolean, user?: number | null }} [opts]
 * @returns {Promise<{ page: ReturnType<typeof stage>, server: ReturnType<typeof stubServer>, back: { release: () => void } }>}
 */
export async function parkBehindUndo({ debounceOpen = false, user = /** @type {number | null} */ (4) } = {}) {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(user);
  const undo = await take(page, '30');
  const back = gate();
  server.hold.undo = back;
  undo();
  await until(() => server.open === 1, 'the undo to be sent');
  // The step's debounce has run (its write waits in the queue), or it is still open.
  P.setQuantityDebounceMsForTest(debounceOpen ? 200 : 0);
  P.adjustQuantity(butter(), -1, page.row);
  if (!debounceOpen) await drain();
  P.intents.get(BUTTER_ID).flush();
  return { page, server, back };
}

/** The entry a step parked behind the undo of 30 leaves, without its time. */
export const PARKED_BEHIND_UNDO = { batch: BUTTER_ID, base: 220, baseVersion: 2, net: -100, booking: { kind: 'undo', amount: 30 }, unit: 'g', user: 4 };

/**
 * The next load of the page after a pagehide that ended it: the parked entry
 * as the last page left it, the server at `quantity`, the list loaded.
 * @param {number} quantity
 * @param {Record<string, unknown>} [over]
 */
export async function nextLoad(quantity, over = {}, version = 3) {
  const page = stage(220, 2);
  const server = stubServer(quantity, version);
  P.setUserForTest(4);
  storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'an-earlier-load', ...over }]));
  await P.loadPantry();
  return { page, server };
}

/** A step of 100 down from 250 sent the normal way, held in transit; the page is still there. */
export async function sentBeforePagehide() {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(4);
  const first = gate();
  server.hold.patch = first;
  P.setQuantityDebounceMsForTest(0);
  P.adjustQuantity(butter(), -1, page.row);
  await until(() => server.open === 1, 'the step to be sent without keepalive');
  assert.deepEqual(parked(), [], 'the page is not closing: nothing parked');
  return { page, server, first };
}

export const DROPPED = 'pantry.parkedStepDropped{"name":"Butter"}';

/** #3706: a step that went out as the page closed, whose outcome is unclear. */
export const UNCLEAR = 'pantry.parkedStepUnclear{"name":"Butter"}';

/** What the parked notices say was sent. */
export const sentOf = () => parked().map((/** @type {any} */ e) => [e.sent, e.sentVersion]);

/** The pantry is left for another module, as the router does it; returns the way back. */
export function leavePantry(/** @type {any} */ page) {
  const container = pantryMod._container;
  container.isConnected = false;
  page.row.isConnected = false;
  return () => {
    container.isConnected = true;
    page.row.isConnected = true;
  };
}
