/**
 * Tests: the step the page could not send before it ended (#3339/3)
 * Modul: /public/pages/pantry/ (outbox.ts, quantity.ts, stock.ts)
 *
 * A step whose write waits behind an undo or a take when the page goes
 * (pagehide) cannot be sent with it: its value depends on what that write
 * changes. The page parks it (ids and amounts only) and decides it on the
 * next load, against what the server then holds: written on top of what
 * landed, or dropped with a word to the user. Driven through the real page
 * code against the stub server of the take suite (pantry-take-harness.js).
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-parked.js
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  G, storage, OUTBOX, parked, P, BUTTER_ID, until, drain, gate, stubServer, takePanel, stage, cleanup, butter, take, quiet,
} from './pantry-take-harness.js';

// --------------------------------------------------------
// 6. the step the page could not send before it ended (#3339/3)
// --------------------------------------------------------

/**
 * Butter after a take of 30 (220), its undo of 30 held in transit, and one step
 * of 100 down whose write waits behind the undo; then the page goes (pagehide).
 * @returns {Promise<{ page: ReturnType<typeof stage>, server: ReturnType<typeof stubServer>, back: { release: () => void } }>}
 */
async function parkBehindUndo() {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(4);
  const undo = await take(page, '30');
  const back = gate();
  server.hold.undo = back;
  undo();
  await until(() => server.open === 1, 'the undo to be sent');
  P.setQuantityDebounceMsForTest(0);
  P.adjustQuantity(butter(), -1, page.row);
  await drain();
  P.intents.get(BUTTER_ID).flush();
  return { page, server, back };
}

test('#3339/3: pagehide with an undo in front of the step parks it, with ids and amounts only', async () => {
  try {
    const { server } = await parkBehindUndo();
    const list = parked();
    assert.equal(list.length, 1, 'one step parked');
    const { at, ...entry } = list[0];
    assert.equal(typeof at, 'number');
    assert.deepEqual(entry, { batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, user: 4 });
    assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing overtakes the undo');
  } finally {
    cleanup();
  }
});

test('#3339/3: the page lives on (back from the background): the step goes out as before and the parked one is void', async () => {
  try {
    const { server, back } = await parkBehindUndo();
    back.release();
    await until(quiet(server), 'the undo and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150 keepalive']);
    assert.deepEqual(parked(), [], 'the step went out alive: nothing left for the next load');
  } finally {
    cleanup();
  }
});

/**
 * The next load of the page after a pagehide that ended it: the parked entry
 * as the last page left it, the server at `quantity`, the list loaded.
 * @param {number} quantity
 * @param {Record<string, unknown>} [over]
 */
async function nextLoad(quantity, over = {}) {
  const page = stage(220);
  const server = stubServer(quantity);
  P.setUserForTest(4);
  storage.set(OUTBOX, JSON.stringify([{ batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, at: 1_000_000, user: 4, ...over }]));
  await P.loadPantry();
  return { page, server };
}

test('#3339/3: next load, the undo landed and nothing else moved the batch: the step goes out on top of it', async () => {
  try {
    const { page, server } = await nextLoad(250);
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the parked step to be written');
    assert.deepEqual(server.log, ['patch 150'], '250 after the undo, one step of 100 down');
    assert.equal(butter().quantity, 150);
    assert.deepEqual(parked(), []);
    assert.deepEqual(page.toasts, [], 'it went as meant: nothing to say');
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, the undo never landed: nothing is written, and the user hears it', async () => {
  try {
    const { page, server } = await nextLoad(220);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, [], 'a step counted from before the undo is not written over a stock without it');
    assert.deepEqual(parked(), []);
    assert.equal(page.toasts.length, 1);
    assert.equal(page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
    assert.equal(page.toasts[0].type, 'warning');
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, another device changed the batch: nothing is written, and the user hears it', async () => {
  try {
    const { page, server } = await nextLoad(260);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, []);
    assert.equal(page.toasts.length, 1);
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, a step parked by another user or more than a day ago is dropped without a word', async () => {
  try {
    for (const [over, now] of /** @type {const} */ ([[{ user: 5 }, 1_000_000 + 60_000], [{}, 1_000_000 + 24 * 60 * 60 * 1000 + 1]])) {
      const { page, server } = await nextLoad(250, over);
      P.replayParkedSteps(now);
      await drain();
      assert.deepEqual(server.log, [], JSON.stringify(over));
      assert.deepEqual(page.toasts, []);
      assert.deepEqual(parked(), [], 'and it is gone');
      cleanup();
    }
  } finally {
    cleanup();
  }
});

test('#3339/3: several writes in front of the step, or a stock unknown: a notice is parked, and the next load says so without writing', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const undo = await take(page, '30');
    // The undo is booked, its answer lost, and the reload fails offline: the batch is unknown.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Take B held in transit, a step behind it, and the page goes.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 3, 'take B to be booked');
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    P.intents.get(BUTTER_ID).flush();
    const list = parked();
    assert.equal(list.length, 1, 'the step is not lost without a word');
    const { at, ...entry } = list[0];
    assert.equal(typeof at, 'number');
    assert.deepEqual(entry, { batch: BUTTER_ID, notice: true, user: 4 }, 'no amounts: it is never written');
    // The page lives on after all: take B and the step settle, and the notice is void.
    answer.release();
    await until(quiet(server), 'take B and the step to settle');
    assert.deepEqual(parked(), []);
    cleanup();

    const next = await nextLoad(250, { notice: true, base: undefined, net: undefined, booking: undefined });
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(next.server.log, [], 'a notice writes nothing, even where the stock would fit');
    assert.equal(next.page.toasts.length, 1);
    assert.equal(next.page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3339/3: render() takes the signed-in user from the router: a step parked by another user is never written', async () => {
  const { MiniElement, installMiniDom } = await import('./mini-dom.js');
  const pantry = await import('../public/pages/pantry/index.ts');
  /** @param {number} userId */
  const openAs = async (userId) => {
    stage(220);
    const server = stubServer(250);
    storage.set(OUTBOX, JSON.stringify([{ batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, at: 1_000_000, user: 4 }]));
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 + 60_000 });
    const restore = installMiniDom();
    const prevWindow = G.window;
    G.window = /** @type {any} */ ({
      ...prevWindow, lucide: undefined, location: { search: '', pathname: '/pantry' },
      yuvomi: { ...prevWindow.yuvomi, isModuleDisabled: () => false }, matchMedia: () => ({ matches: false }),
      addEventListener() {}, removeEventListener() {},
    });
    try {
      await pantry.render(/** @type {any} */ (new MiniElement('main')), /** @type {any} */ ({ user: { id: userId } }));
      await until(quiet(server), 'the page to settle');
      await drain();
      return server.log;
    } finally {
      mock.timers.reset();
      G.window = prevWindow;
      restore();
      cleanup();
    }
  };
  assert.deepEqual(await openAs(5), [], 'another user on this device does not write the step of user 4');
  assert.deepEqual(await openAs(4), ['patch 150'], 'the user who parked it gets it decided');
});

test('#3339/3: a tap while the replayed step is on its way counts from what the replay wrote, so the rescued step is not lost', async () => {
  try {
    const { page, server } = await nextLoad(250);
    const replay = gate();
    server.hold.patch = replay;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.open === 1, 'the replayed step to be sent');
    // The user taps the same batch: counted from the 250 the list shows.
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    replay.release();
    await until(() => server.log.length === 2 && quiet(server)(), 'the replay and the tap to settle');
    assert.deepEqual(server.log, ['patch 150', 'patch 50'], 'the tap moves the rescued 150 by one step, it does not write 150 over it');
  } finally {
    cleanup();
  }
});
