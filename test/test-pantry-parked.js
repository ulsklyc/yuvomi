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
import { leavePantry, fire, parkBehindUndo, PARKED_BEHIND_UNDO, nextLoad, sentBeforePagehide, DROPPED, UNCLEAR, sentOf } from './pantry-parked-harness.js';

/** The write queue, to tell an entry kept for nobody signed in from one kept for a busy batch. */
const WQ = /** @type {any} */ (await import('../public/pages/pantry/write-queue.ts'));
const { PAGE_INSTANCE } = await import('../public/pages/pantry/outbox.ts');

// --------------------------------------------------------
// 6. the step the page could not send before it ended (#3339/3)
// --------------------------------------------------------

// First in this file: the flush starts the first write of the document.
test('#3719: a step sent only as the page went, failed before it is back: the notice stays', async () => {
  for (const status of [0, 500, 429, 403, 409]) {
    try {
      const page = stage(250);
      const server = stubServer(250);
      P.setUserForTest(4);
      const transit = gate();
      server.hold.patch = transit;
      P.setQuantityDebounceMsForTest(200);
      P.adjustQuantity(butter(), -1, page.row);
      fire('pagehide');
      await until(() => server.open === 1, 'the step to be sent');
      server.refuse.patch = status;
      transit.release();
      await until(quiet(server), 'the step to fail');
      await drain();
      assert.deepEqual(parked().map((/** @type {any} */ e) => [e.notice, e.fell]), [[true, true]], `${status}: the fallen notice stays`);
      assert.deepEqual(parked().map((/** @type {any} */ e) => e.sent), [status === 0 ? 150 : undefined],
        `${status}: only what no answer came for may still land (#3812)`);
    } finally {
      fire('pageshow');
      cleanup();
    }
  }
});

test('#3339/3: pagehide with an undo in front of the step parks it, with ids, amounts and the unit only', async () => {
  for (const debounceOpen of [false, true]) {
    try {
      const { server } = await parkBehindUndo({ debounceOpen });
      const list = parked();
      assert.equal(list.length, 1, 'one step parked');
      const { at, step, ...entry } = list[0];
      assert.equal(typeof at, 'number');
      assert.equal(step, P.intents.get(BUTTER_ID).seq, 'it belongs to that step (#3722)');
      assert.deepEqual(entry, { ...PARKED_BEHIND_UNDO, page: P.pageInstance },
        debounceOpen ? 'the debounce still open: nothing of the step in the queue yet' : 'the step waits in the queue');
      assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing overtakes the undo');
    } finally {
      cleanup();
    }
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

test('#3339/3: next load, the undo landed and nothing else moved the batch: the step goes out on top of it', async () => {
  try {
    const { page, server } = await nextLoad(250);
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the parked step to be written');
    assert.deepEqual(server.log, ['patch 150 keepalive'], '250 after the undo, one step of 100 down');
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

test('#3339/3: next load, a step parked by another user is dropped without a word', async () => {
  try {
    const { page, server } = await nextLoad(250, { user: 5 });
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, [], 'not written for somebody else');
    assert.deepEqual(page.toasts, [], 'and not told to somebody else either');
    assert.deepEqual(parked(), [], 'it is gone');
  } finally {
    cleanup();
  }
});

test('#3339/3: next load, a step older than two hours, or one in another unit now, is not written: the user hears it', async () => {
  const twoHours = 2 * 60 * 60 * 1000;
  for (const [over, now, why] of /** @type {const} */ ([
    [{}, 1_000_000 + twoHours + 1, 'older than two hours: another change may have left the same stock'],
    [{ unit: 'kg' }, 1_000_000 + 60_000, 'parked in kg, the batch is in g now: -100 means something else'],
  ])) {
    try {
      const { page, server } = await nextLoad(250, over);
      P.replayParkedSteps(now);
      await drain();
      assert.deepEqual(server.log, [], why);
      assert.equal(page.toasts.length, 1, `${why}: never dropped without a word`);
      assert.equal(page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
      assert.deepEqual(parked(), []);
    } finally {
      cleanup();
    }
  }
  try {
    const { server } = await nextLoad(250);
    P.replayParkedSteps(1_000_000 + twoHours);
    await until(() => server.log.length === 1 && quiet(server)(), 'the step at the edge of the window');
    assert.deepEqual(server.log, ['patch 150 keepalive'], 'two hours to the millisecond is still written');
  } finally {
    cleanup();
  }
});

test('#3339/3: nobody signed in: nothing is parked, and nothing parked is decided', async () => {
  try {
    const { server, back } = await parkBehindUndo({ user: null });
    assert.deepEqual(parked(), [], 'nobody could have it decided');
    // Let the undo and the step run out, so that nothing of this batch is in its queue below.
    back.release();
    await until(quiet(server), 'the undo and the step to settle');
  } finally {
    cleanup();
  }
  try {
    const { page, server } = await nextLoad(250);
    P.setUserForTest(null);
    assert.equal(WQ.hasQueuedWrite(BUTTER_ID), false, 'nothing writes the batch: the entry is not kept for that');
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, []);
    assert.deepEqual(page.toasts, []);
    assert.equal(parked().length, 1, 'it stays for its user');
  } finally {
    cleanup();
  }
});

test('#3339/3: a stock unknown in front of the step: a notice is parked, and the next load says so without writing', async () => {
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
    const { at, step, ...entry } = list[0];
    assert.equal(typeof at, 'number');
    assert.equal(step, P.intents.get(BUTTER_ID).seq);
    assert.deepEqual(entry, { batch: BUTTER_ID, notice: true, user: 4, page: P.pageInstance }, 'no amounts: it is never written');
    // The page lives on after all: take B and the step settle, and the notice is void.
    answer.release();
    await until(quiet(server), 'take B and the step to settle');
    assert.deepEqual(parked(), []);
    cleanup();

    const next = await nextLoad(250, { notice: true, base: undefined, baseVersion: undefined, net: undefined, booking: undefined, unit: undefined });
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
  const { litDocument } = await import('./lit-markup.js');
  const pantry = await import('../public/pages/pantry/index.ts');
  /** @param {number} userId */
  const openAs = async (userId) => {
    stage(220, 2);
    const server = stubServer(250, 3);
    storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'an-earlier-load' }]));
    mock.timers.enable({ apis: ['Date'], now: 1_000_000 + 60_000 });
    // The page draws with lit-html: it stands in lit's own document.
    const prevDocument = globalThis.document;
    globalThis.document = /** @type {any} */ (litDocument);
    const prevWindow = G.window;
    G.window = /** @type {any} */ ({
      ...prevWindow, lucide: undefined, location: { search: '', pathname: '/pantry' },
      yuvomi: { ...prevWindow.yuvomi, isModuleDisabled: () => false }, matchMedia: () => ({ matches: false }),
      addEventListener() {}, removeEventListener() {},
    });
    try {
      await pantry.render(/** @type {any} */ (litDocument.createElement('main')), /** @type {any} */ ({ user: { id: userId } }));
      await until(quiet(server), 'the page to settle');
      await drain();
      return server.log;
    } finally {
      mock.timers.reset();
      G.window = prevWindow;
      globalThis.document = prevDocument;
      cleanup();
    }
  };
  assert.deepEqual(await openAs(5), [], 'another user on this device does not write the step of user 4');
  assert.deepEqual(await openAs(4), ['patch 150 keepalive'], 'the user who parked it gets it decided');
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
    assert.deepEqual(server.log, ['patch 150 keepalive', 'patch 50'], 'the tap moves the rescued 150 by one step, it does not write 150 over it');
  } finally {
    cleanup();
  }
});

/**
 * Butter whose stock nobody knows: the undo of a take is booked, its answer
 * lost, and the reload fails offline. Back online afterwards.
 */
async function unknownBatch() {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(4);
  const undo = await take(page, '30');
  server.lose.undo = true;
  server.offline = true;
  await undo();
  await drain();
  server.offline = false;
  return { page, server };
}

test('#3339/3: the entry of this page stays until its step really goes out, also while the step reads an unknown stock first', async () => {
  try {
    const { page, server } = await unknownBatch();
    const read = gate();
    server.hold.get = read;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: P.pageInstance, step: P.intents.get(BUTTER_ID).seq }]));
    await until(() => server.reads.length === 1, 'the step to read the unknown stock');
    assert.equal(parked().length, 1, 'a page that dies while the step reads keeps its entry: it is not lost without a word');
    read.release();
    await until(() => server.log.length === 3 && quiet(server)(), 'the step to go out');
    assert.deepEqual(parked(), [], 'the step went out: the entry is void');
  } finally {
    cleanup();
  }
});

test('#3339/3: the next render of a page that still lives leaves what it parked itself, and a batch it is writing, to a later load', async () => {
  try {
    const { page, server } = await nextLoad(250, { page: P.pageInstance });
    assert.equal(WQ.hasQueuedWrite(BUTTER_ID), false, 'nothing writes the batch: kept for being its own, not for being busy');
    assert.equal(P.intents.has(BUTTER_ID), false);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, [], 'back on the pantry in the same tab: its own step decides, not the replay');
    assert.deepEqual(page.toasts, []);
    assert.equal(parked().length, 1, 'the entry stays');
  } finally {
    cleanup();
  }
  try {
    const { page, server } = await nextLoad(250);
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, [], 'a step of this page waits on the batch: no replay beside it');
    assert.equal(parked().length, 1, 'the entry stays for a later load');
  } finally {
    cleanup();
  }
});

test('#3339/3: a step going out in this tab does not clear what another tab parked for the batch', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'another-tab' }]));
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1 && quiet(server)(), 'the step to go out');
    assert.deepEqual(parked().map((/** @type {any} */ e) => e.page), ['another-tab'], 'that tab decides its own entry');
  } finally {
    cleanup();
  }
});

test('#3339/3: a take in front of the step and a second take behind it: a notice is parked, also with the debounce still open', async () => {
  for (const debounceOpen of [false, true]) {
    try {
      const page = stage(250);
      const server = stubServer(250);
      P.setUserForTest(4);
      // Take A held in transit, take B queued behind it.
      const heldA = gate();
      server.hold.take = heldA;
      for (const amount of ['30', '20']) {
        const { panel, on } = takePanel({ '#pantry-take-amount': amount });
        P.openTakeModal(butter());
        page.opened.at(-1).onSave(panel);
        on['#pantry-take-form submit']({ preventDefault() {} });
      }
      await until(() => server.open === 1, 'take A to be sent');
      P.setQuantityDebounceMsForTest(debounceOpen ? 200 : 0);
      P.adjustQuantity(butter(), -1, page.row);
      if (!debounceOpen) await drain();
      P.intents.get(BUTTER_ID).flush();
      const list = parked();
      assert.equal(list.length, 1);
      assert.equal(list[0].notice, true,
        `two writes in front (debounce ${debounceOpen ? 'open' : 'run'}): where the step belongs cannot be told, only said`);
      // Both takes and the step run out here: the batch's queue outlives cleanup(), and a take left in it would book into the next case.
      heldA.release();
      await until(quiet(server), 'both takes and the step to settle');
    } finally {
      cleanup();
    }
  }
});

test('#3339/3: a parked step that falls while the page lives (an open outcome in front) takes its entry with it: the next document writes nothing', async () => {
  try {
    const { server, back } = await parkBehindUndo();
    const { at } = parked()[0];
    // The page lives on (an app switch on iOS): the undo is booked, its answer lost. The step falls, the user sees it.
    server.lose.undo = true;
    back.release();
    await until(quiet(server), 'the undo to settle and the step to fall');
    await drain();
    assert.deepEqual(parked(), [], 'the step the page showed as dropped is not left for the next document');
    // What the next document would decide if it were left: the undo landed (250), so it would write 150.
    storage.set(OUTBOX, JSON.stringify(parked().map((/** @type {any} */ e) => ({ ...e, page: 'the-document-before' }))));
    P.replayParkedSteps(at + 60_000);
    await drain();
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250'], 'no PATCH of the dropped step');
  } finally {
    cleanup();
  }
});

test('#3339/3: a parked step given up while it reads an unknown stock (the queue timeout) takes its entry with it', async () => {
  WQ.setWriteTimeoutMsForTest(20);
  try {
    const { page, server } = await unknownBatch();
    // A step of this page parked on a pagehide, the page lives on, and the step reads the unknown stock, which hangs.
    server.hold.get = gate();
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: P.pageInstance, step: P.intents.get(BUTTER_ID).seq }]));
    await until(() => page.toasts.some((/** @type {any} */ t) => t.msg === 'common.errorTimeout'), 'the step to be given up');
    assert.deepEqual(parked(), [], 'the step fell with a word: its entry goes with it');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/3: a take of this page on its way, without any step: a parked entry of the batch waits for a later load', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'an-earlier-load' }]));
    const held = gate();
    server.hold.take = held;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.open === 1, 'the take to be sent');
    assert.equal(P.intents.has(BUTTER_ID), false, 'no step: only the queue knows the batch is busy');
    P.replayParkedSteps(1_000_000 + 60_000);
    held.release();
    await until(quiet(server), 'the take to settle');
    await drain();
    assert.deepEqual(server.log, ['take -30 -> 220'], 'no replay behind the take');
    assert.equal(parked().length, 1, 'the entry stays');
  } finally {
    cleanup();
  }
});

test('#3339/3: the replayed PATCH is refused: the user hears the rescued change is gone; refused by the rate limit, the entry stays for the next load', async () => {
  try {
    const { page, server } = await nextLoad(250);
    server.refuse.patch = 500;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => page.toasts.length === 1 && quiet(server)(), 'the refusal');
    assert.equal(page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}', 'not only that something failed: that the rescued change is gone');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
  try {
    const { page, server } = await nextLoad(250);
    server.refuse.patch = 429;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(quiet(server), 'the refusal');
    await drain();
    assert.deepEqual(page.toasts, [], 'nothing booked, nothing lost');
    assert.equal(parked().length, 1, 'the entry waits for the next load, as a step waits after a 429');
    P.replayParkedSteps(1_000_000 + 120_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the next load to write it');
    assert.deepEqual(server.log, ['patch 150 keepalive']);
  } finally {
    cleanup();
  }
});

test('#3339/3: the replay outlives the page that sends it: its entry is out of storage already', async () => {
  try {
    const { server } = await nextLoad(250);
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the replay');
    assert.deepEqual(server.log, ['patch 150 keepalive'], 'the browser does not end it with the document');
  } finally {
    cleanup();
  }
});

test('#3339/3: the replay is booked and its answer lost: the stock is read, and the next step counts from what is there', async () => {
  try {
    const { page, server } = await nextLoad(250);
    server.cut.patch = true;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => page.toasts.length === 1 && quiet(server)(), 'the lost answer');
    await drain();
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 2 && quiet(server)(), 'the next step');
    assert.equal(server.log[1], 'patch 50', 'the rescued step stays: 250, two steps of 100 down');
  } finally {
    cleanup();
  }
});

test('#3417: next load, two tabs parked a step of the same batch and both would fit: neither is written, and the user hears it once', async () => {
  const entry = (/** @type {Record<string, unknown>} */ over) => ({ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-1', ...over });
  const other = entry({ page: 'tab-2', base: 280, net: -50, booking: { kind: 'take', amount: 30 } });
  try {
    // Each alone fits the 250 on the server; both absolute, the second would write over the first.
    const { page, server } = await nextLoad(250);
    storage.set(OUTBOX, JSON.stringify([entry({}), other]));
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    await until(quiet(server), 'nothing on its way');
    assert.deepEqual(server.log, [], 'no step is written over the other');
    assert.equal(butter().quantity, 250);
    assert.deepEqual(parked(), []);
    assert.deepEqual(page.toasts.map((/** @type {any} */ toast) => toast.msg), ['pantry.parkedStepDropped{"name":"Butter"}']);
  } finally {
    cleanup();
  }
});

test('#3417: next load, the second step of the batch belongs to another user, or to another batch: the own one goes out', async () => {
  for (const over of [{ user: 9 }, { batch: 99 }, { user: 9, page: PAGE_INSTANCE }]) {
    try {
      const { page, server } = await nextLoad(250);
      storage.set(OUTBOX, JSON.stringify([
        { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-1' },
        { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-2', ...over },
      ]));
      P.replayParkedSteps(1_000_000 + 60_000);
      await until(() => server.log.length === 1 && quiet(server)(), 'the parked step to be written');
      assert.deepEqual(server.log, ['patch 150 keepalive']);
      assert.deepEqual(page.toasts, []);
    } finally {
      cleanup();
    }
  }
});

test('#3417: next load, a step of the batch that stays for later counts as a second one: the other is not written', async () => {
  try {
    const { page, server } = await nextLoad(250);
    const own = { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: PAGE_INSTANCE };
    storage.set(OUTBOX, JSON.stringify([{ ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-1' }, own]));
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    await until(quiet(server), 'nothing on its way');
    assert.deepEqual(server.log, []);
    assert.deepEqual(parked(), [own], 'this page decides its own');
    assert.equal(page.toasts.length, 1);
  } finally {
    cleanup();
  }
});

test('#3417: next load, parked steps of several batches fall: the one message that stands names them all, also one refused later', async () => {
  const milk = { id: 8, product_id: 71, name: 'Milk', quantity: 5, unit: 'pcs', min_quantity: null, expires_on: null, category: 'Sonstiges', location_id: null };
  for (const refused of [false, true]) {
    try {
      const { page, server } = await nextLoad(250);
      P.state.items.push(milk);
      const entry = { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-1' };
      // Milk stands at 5, not where its booking leaves it. Butter: another unit now, or the server refuses it.
      storage.set(OUTBOX, JSON.stringify([{ ...entry, ...(refused ? {} : { unit: 'kg' }) }, { ...entry, batch: 8, unit: 'pcs' }]));
      if (refused) server.refuse.patch = 400;
      P.replayParkedSteps(1_000_000 + 60_000);
      await until(quiet(server), 'nothing on its way');
      await drain();
      const names = refused ? ['Milk', 'Butter'] : ['Butter', 'Milk'];
      const list = new Intl.ListFormat('de', { type: 'conjunction' }).format(names);
      assert.equal(page.toasts.at(-1).msg, `pantry.parkedStepsDropped${JSON.stringify({ names: list })}`);
      assert.equal(page.toasts.at(-1).type, 'warning');
      assert.equal(page.toasts.length, refused ? 2 : 1);
    } finally {
      cleanup();
    }
  }
});

test('#3388: ABA in the outbox: undo landed, another device took 30 and put 30 back (same stock 250, higher version) -> nothing is written, user hears it', async () => {
  try {
    // baseVersion was 2 -> undo alone leaves version 3; another device's -30 and +30 leave version 5.
    const { page, server } = await nextLoad(250, {}, 5);
    P.replayParkedSteps(1_000_000 + 60_000);
    await drain();
    assert.deepEqual(server.log, [], 'ABA is rejected by the version check');
    assert.equal(butter().quantity, 250);
    assert.equal(butter().version, 5);
    assert.deepEqual(parked(), []);
    assert.equal(page.toasts.length, 1);
    assert.equal(page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
    assert.equal(page.toasts[0].type, 'warning');
  } finally {
    cleanup();
  }
});

test('#3388: another device changes the batch between GET /pantry and the parked replay PATCH: server answers 409, nothing is overwritten, list reloads and user hears it', async () => {
  try {
    const { page, server } = await nextLoad(250, {}, 3);
    const held = gate();
    server.hold.patch = held;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.open === 1, 'the parked replay PATCH to be sent');
    // Another device took 40 between GET /pantry and the replay PATCH.
    server.quantity = 210;
    server.version = 4;
    held.release();
    await until(() => page.toasts.length === 1 && server.reads.length === 2 && quiet(server)(), 'the 409 and reload');
    await drain();
    assert.deepEqual(server.log, ['patch 150 keepalive (409)'], 'server refused the stale replay');
    assert.equal(server.quantity, 210);
    assert.equal(butter().quantity, 210);
    assert.equal(butter().version, 4);
    assert.equal(page.toasts[0].msg, 'pantry.parkedStepDropped{"name":"Butter"}');
    assert.equal(page.toasts[0].type, 'warning');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3388: a legacy parked entry without baseVersion stays backwards-compatible and still guards its replay PATCH with the loaded version', async () => {
  try {
    const { page, server } = await nextLoad(250, { baseVersion: undefined }, 7);
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the legacy entry to replay');
    assert.deepEqual(server.log, ['patch 150 keepalive']);
    assert.equal(butter().quantity, 150);
    assert.equal(butter().version, 8);
    assert.deepEqual(page.toasts, []);
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 7. a step that went out as the page closed, its answer maybe never read (#3594)
// --------------------------------------------------------

/** One step of 100 down from 250 (v1) with nothing in front, held in transit, and the page goes. */
async function sentOnPagehide() {
  const page = stage(250);
  const server = stubServer(250);
  P.setUserForTest(4);
  const transit = gate();
  server.hold.patch = transit;
  P.setQuantityDebounceMsForTest(200);
  P.adjustQuantity(butter(), -1, page.row);
  P.intents.get(BUTTER_ID).flush();
  await until(() => server.open === 1, 'the step to be sent');
  return { page, server, transit };
}

/**
 * The next load after the page that left `entries` behind is gone: what it tells.
 * @param {any[]} entries as that page left them
 * @param {number} quantity what the server holds by then
 * @param {number} version
 */
async function loadAfter(entries, quantity, version) {
  // The gone page's held requests run out first: the next load has a queue of its own.
  cleanup();
  await until(() => !WQ.hasQueuedWrite(BUTTER_ID), 'the old page to be done');
  cleanup();
  const page = stage(220, 2);
  const server = stubServer(quantity, version);
  P.setUserForTest(4);
  storage.set(OUTBOX, JSON.stringify(entries.map((e, i) => ({ ...e, page: `an-earlier-load-${i}` }))));
  await P.loadPantry();
  P.replayParkedSteps(entries[0].at + 60_000);
  await drain();
  assert.deepEqual(server.log, [], 'a notice writes nothing');
  assert.deepEqual(parked(), []);
  return page.toasts.map((/** @type {any} */ toast) => toast.msg);
}

test('#3594: a step sent on pagehide and refused with 409 after the page is gone: the next load says so', async () => {
  // 250 v1: refused, nothing moved. 300 v2: another device changed the batch. 150 v3: moved away and back.
  for (const [stock, version] of [[250, 1], [300, 2], [150, 3]]) {
    try {
      const { server } = await sentOnPagehide();
      server.refuse.patch = 409; // read by nobody: the gate stays shut until the page is gone
      const list = parked();
      assert.deepEqual(sentOf(), [[150, 1]], 'parked while the request is out');
      assert.deepEqual(await loadAfter(list, stock, version), [UNCLEAR], `${stock} v${version}`);
    } finally {
      cleanup();
    }
  }
});

test('#3594: the page lives and reads the 200, or the 409 it tells itself: no notice stays', async () => {
  for (const status of [200, 409]) {
    try {
      const { page, server, transit } = await sentOnPagehide();
      assert.equal(parked().length, 1, 'parked while the answer is open');
      if (status !== 200) server.refuse.patch = status;
      transit.release();
      await until(quiet(server), 'the step to settle');
      await drain();
      assert.deepEqual(parked(), [], `answered ${status}`);
      assert.equal(page.toasts.length, status === 200 ? 0 : 1);
    } finally {
      cleanup();
    }
  }
});

test('#3594: an earlier step landed with its answer lost, then pagehide: the step sent closing is told', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const answer = gate();
    server.holdAnswer.patch = answer;
    server.lose.patch = true;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1, 'the first step to be booked');
    // The second tap replaces the first, whose answer then turns out lost.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    answer.release();
    await until(() => server.open === 0, 'the lost answer');
    await drain();
    server.hold.patch = gate();
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.open === 1, 'the second step to be sent');
    assert.deepEqual(sentOf(), [[50, 1]]);
    // Released with the old page: the server refuses v1, and nobody is left to retry.
    server.refuse.patch = 409;
    assert.deepEqual(await loadAfter(parked(), 150, 2), [UNCLEAR]);
  } finally {
    cleanup();
  }
});

test('#3594: the retry after a matched open predecessor: the notice says what was sent last', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    const answer = gate();
    server.holdAnswer.patch = answer;
    server.lose.patch = true;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1, 'the first step to be booked');
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    answer.release();
    await until(() => server.open === 0, 'the lost answer');
    await drain();
    const first = gate();
    server.hold.patch = first;
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.open === 1, 'the second step to be sent');
    const retry = gate();
    server.hold.patch = retry;
    first.release();
    await until(() => server.log.length === 2 && server.open === 1, 'the 409 and the retry');
    assert.deepEqual(sentOf(), [[50, 2]]);
    retry.release();
    await until(quiet(server), 'the retry to settle');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3594: the page is gone before the answer and the step had landed: the next load says nothing', async () => {
  try {
    const page = stage(250);
    const server = stubServer(250);
    P.setUserForTest(4);
    server.holdAnswer.patch = gate();
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.log.length === 1, 'the step to be booked');
    const list = parked();
    assert.equal(list.length, 1);
    assert.deepEqual(await loadAfter(list, 150, 2), []);
  } finally {
    cleanup();
  }
});

test('#3594: two entries for one batch: a landed notice says nothing and does not block the other', async () => {
  const notice = { batch: BUTTER_ID, notice: true, sent: 150, sentVersion: 2, step: 1, at: 1_000_000, user: 4 };
  try {
    assert.deepEqual(await loadAfter([notice, notice], 150, 3), []);
    cleanup();
    assert.deepEqual(await loadAfter([notice, { ...notice, sent: 50 }], 150, 3), [UNCLEAR], 'the other one did not land');
    cleanup();
    // A notice without a version (unversioned server) compares the quantity only.
    assert.deepEqual(await loadAfter([{ ...notice, sentVersion: undefined }], 150, 9), []);
    cleanup();
    const { page, server } = await nextLoad(250);
    storage.set(OUTBOX, JSON.stringify([
      { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-1' },
      { ...notice, sent: 250, page: 'tab-2' },
    ]));
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.log.length === 1 && quiet(server)(), 'the parked step to be written');
    assert.deepEqual(server.log, ['patch 150 keepalive']);
    assert.deepEqual(page.toasts, []);
  } finally {
    cleanup();
  }
});

test('#3706: a notice for a step that went out says its outcome is unclear, not that it wasn\u2019t sent', async () => {
  try {
    const notice = { batch: BUTTER_ID, notice: true, sent: 50, sentVersion: 3, step: 1, at: 1_000_000, user: 4 };
    assert.deepEqual(await loadAfter([notice], 250, 1), [UNCLEAR], 'sent but refused: unclear, not "wasn\u2019t sent"');
  } finally {
    cleanup();
  }
});

test('#3706: one batch never sent, another sent and unclear: one message, each in its own wording', async () => {
  const milk = { id: 8, product_id: 71, name: 'Milk', quantity: 5, unit: 'pcs', min_quantity: null, expires_on: null, category: 'Sonstiges', location_id: null };
  try {
    // Storage holds both entries before the load, so the page's own replay on
    // load is the only one that ever runs (as loadAfter() does above).
    storage.set(OUTBOX, JSON.stringify([
      // Butter: a plain replay, too old to be written - never sent.
      { ...PARKED_BEHIND_UNDO, at: 0, page: 'tab-1' },
      // Milk: a notice for a step sent on pagehide, refused once the page was gone.
      { batch: 8, notice: true, sent: 4, sentVersion: 1, step: 1, at: 1_000_000, page: 'tab-2', user: 4 },
    ]));
    const page = stage(220, 2);
    const server = stubServer(250, 1);
    P.setUserForTest(4);
    server.refuse.patch = 409;
    await P.loadPantry();
    P.state.items.push(milk);
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(quiet(server), 'nothing on its way');
    await drain();
    assert.deepEqual(page.toasts.map((/** @type {any} */ toast) => toast.msg),
      [`${DROPPED} pantry.parkedStepUnclear{"name":"Milk"}`], 'a second toast would end the first');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3594: the PATCH breaks off while the resend beside it is out: the notice stays for the resend', async () => {
  for (const pageLives of [false, true]) {
    try {
      const { server, first } = await sentBeforePagehide();
      const resend = gate();
      server.hold.patch = resend;
      P.intents.get(BUTTER_ID).flush();
      assert.deepEqual(sentOf(), [[150, 1]]);
      // The first request is booked and its connection breaks; the resend is still out.
      server.cut.patch = true;
      first.release();
      await until(() => server.log.length === 1 && server.open === 1, 'the first request to break off');
      await drain();
      assert.deepEqual(sentOf(), [[150, 1]], 'nothing has answered');
      if (!pageLives) {
        assert.deepEqual(await loadAfter(parked(), 150, 2), [], 'it had landed');
        continue;
      }
      // The page lives on: the resend's refusal is read, and the failure was told already.
      resend.release();
      await until(quiet(server), 'the resend to be refused');
      await drain();
      assert.deepEqual(parked(), []);
    } finally {
      cleanup();
    }
  }
});

test('#3594: both requests hang and are given up on a page that lives: the failure was told, no notice stays', async () => {
  WQ.setWriteTimeoutMsForTest(300); // room for flush() below: the PATCH has to be out still
  try {
    const { page, server } = await sentBeforePagehide();
    server.hold.patch = gate();
    P.intents.get(BUTTER_ID).flush();
    assert.deepEqual(sentOf(), [[150, 1]]);
    await until(() => page.toasts.some((/** @type {any} */ t) => t.msg === 'common.errorTimeout'), 'the step to be given up');
    await until(() => parked().length === 0, 'the notice to go with the resend');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3594: the resend is given up before the PATCH beside it: its failure is still told', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide(); // the PATCH has the full timeout
    server.hold.patch = gate();
    WQ.setWriteTimeoutMsForTest(20);
    P.intents.get(BUTTER_ID).flush();
    // Sent later with a longer timeout: once this one is given up, the resend is too.
    WQ.setWriteTimeoutMsForTest(40);
    await assert.rejects(WQ.sendAlongside(BUTTER_ID, () => new Promise(() => {})), WQ.writeTimedOut);
    await drain();
    assert.deepEqual(page.toasts, [], 'the PATCH decides, and it is still out');
    server.refuse.patch = 500;
    first.release();
    await until(() => P.intents.size === 0 && WQ.runningWrite(BUTTER_ID) === null, 'the PATCH to fail');
    await drain();
    assert.deepEqual(page.toasts.map((/** @type {any} */ t) => t.type), ['danger']);
    assert.deepEqual(parked(), []);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

/**
 * A step in flight, the page goes (pagehide) and maybe comes back, then the
 * PATCH and its resend both end without telling whether the step was booked.
 * @param {{ status: number, order: string, back: boolean }} opts
 */
async function bothOpen({ status, order, back }) {
  const { page, server, first } = await sentBeforePagehide();
  const resend = gate();
  server.hold.patch = resend;
  fire('pagehide');
  if (back) fire('pageshow');
  for (const request of order === 'resend first' ? [resend, first] : [first, resend]) {
    assert.equal(parked().length, 1, 'parked while one is out');
    const open = server.open;
    server.refuse.patch = status;
    request.release();
    await until(() => server.open === open - 1, 'the request to end');
    await drain();
  }
  assert.deepEqual(page.toasts.map((/** @type {any} */ t) => t.type), ['danger'], 'told once');
  return { page, server };
}

for (const order of ['resend first', 'PATCH first']) {
  for (const status of [500, 503, 408, 0]) {
    test(`#3719: both requests end open (${status}, ${order}): the notice goes only if the page was in view when it told`, async () => {
      try {
        await bothOpen({ status, order, back: true });
        assert.deepEqual(parked(), [], 'back in view: the user has heard it');
        cleanup();
        await bothOpen({ status, order, back: false });
        assert.deepEqual(parked().map((/** @type {any} */ e) => [e.notice, e.fell]), [[true, true]], 'still away: the next load tells it');
        assert.deepEqual(sentOf(), [[undefined, undefined]], 'still away: the confirmed read decided it did not land');
      } finally {
        fire('pageshow');
        cleanup();
      }
    });
  }
}

test('#3719: nobody saw the message: hidden without a pagehide, or the row is gone with the page', async () => {
  for (const unseen of ['hidden', 'row gone']) {
    try {
      const { page, server, first } = await sentBeforePagehide();
      server.hold.patch = gate();
      fire('pagehide');
      fire('pageshow');
      if (unseen === 'hidden') G.document.visibilityState = 'hidden';
      else leavePantry(page);
      server.refuse.patch = 409;
      first.release();
      await until(() => server.open === 1, 'the PATCH to be refused');
      await drain();
      assert.deepEqual(sentOf(), [[150, 1]], unseen);
    } finally {
      delete G.document.visibilityState;
      cleanup();
    }
  }
});

test('#3719: the failure was heard, then the resend answers without a readable body: no notice stays', async () => {
  try {
    const { page, server, first } = await sentBeforePagehide();
    const resend = gate();
    server.hold.patch = resend;
    fire('pagehide');
    fire('pageshow');
    server.refuse.patch = 500;
    first.release();
    await until(() => server.open === 1, 'the PATCH to fail');
    await drain();
    assert.equal(page.toasts.length, 1);
    assert.equal(parked().length, 1, 'the resend is still out');
    server.lose.patch = true;
    resend.release();
    await until(() => server.open === 0, 'the resend to end');
    await drain();
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3719: a failure told in view does not cost the step another tab parked for the batch', async () => {
  try {
    await bothOpen({ status: 0, order: 'PATCH first', back: true });
    assert.deepEqual(parked(), [], 'nothing left behind');
    const left = parked().map((/** @type {any} */ e) => ({ ...e, at: 1_000_000, page: 'tab-1' }));
    cleanup();
    const { page, server } = await nextLoad(250);
    storage.set(OUTBOX, JSON.stringify([...left, { ...PARKED_BEHIND_UNDO, at: 1_000_000, page: 'tab-2' }]));
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(quiet(server), 'the parked step to settle');
    await drain();
    assert.deepEqual(server.log, ['patch 150 keepalive']);
    assert.deepEqual(page.toasts, []);
  } finally {
    cleanup();
  }
});

test('#3594: the answer of the resend removes the notice, also with the first PATCH still out', async () => {
  try {
    const { server, first } = await sentBeforePagehide();
    const resend = gate();
    server.hold.patch = resend;
    P.intents.get(BUTTER_ID).flush();
    assert.equal(parked().length, 1);
    resend.release();
    await until(() => server.log.length === 1, 'the resend to land');
    await drain();
    assert.deepEqual(parked(), []);
    first.release();
    await until(quiet(server), 'the first request to settle');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3594: a second pagehide, or a take queued behind the PATCH in flight: the notice goes with the answer', async () => {
  for (const behind of ['second pagehide', 'take']) {
    try {
      let page, server, held;
      if (behind === 'take') {
        ({ page, server, first: held } = await sentBeforePagehide());
        const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
        P.openTakeModal(butter());
        page.opened.at(-1).onSave(panel);
        on['#pantry-take-form submit']({ preventDefault() {} });
        await drain();
      } else {
        ({ server, transit: held } = await sentOnPagehide());
      }
      P.intents.get(BUTTER_ID).flush();
      assert.deepEqual(sentOf(), [[150, 1]], behind);
      held.release();
      await until(quiet(server), 'everything to settle');
      await drain();
      assert.deepEqual(parked(), [], `${behind}: nothing left to tell falsely`);
    } finally {
      cleanup();
    }
  }
});

test('#3594: the answer of a sent step leaves the notice of a later one', async () => {
  try {
    const { page, server, transit } = await sentOnPagehide();
    P.adjustQuantity(butter(), -1, page.row);
    P.intents.get(BUTTER_ID).flush();
    const second = gate();
    server.hold.patch = second;
    assert.equal(parked()[0].sent, undefined, 'the later step waits: a plain notice');
    transit.release();
    await until(() => server.log.length === 1 && server.open === 1, 'the first answered, the second out');
    assert.deepEqual(sentOf(), [[50, 2]]);
    second.release();
    await until(quiet(server), 'the second step to settle');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3594: pagehide while the stock is unknown: parked before the read, which the page may not survive', async () => {
  try {
    const { page, server } = await unknownBatch();
    const read = gate();
    server.hold.get = read;
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    P.intents.get(BUTTER_ID).flush();
    await drain();
    assert.equal(parked()[0]?.notice, true);
    read.release();
    await until(quiet(server), 'the read and the step to settle');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3729: replay gets a 409 from another tab carrying the exact amount and version it wanted: treated as landed', async () => {
  try {
    const { page, server } = await nextLoad(250);
    const readsBefore = server.reads.length;
    const transit = gate();
    server.hold.patch = transit;
    P.replayParkedSteps(1_000_000 + 60_000);
    await until(() => server.open === 1, 'the replay to be sent');
    // Another visible tab replayed the exact same parked step first.
    server.quantity = 150;
    server.version = 4;
    // A step tapped meanwhile counts from the stock before the replay: it must rebase onto (150, v4).
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    transit.release();
    await until(() => server.log.length >= 1 && quiet(server)(), 'the replay 409 to settle');
    await drain();
    assert.deepEqual(server.log, ['patch 150 keepalive (409)', 'patch 50']);
    assert.deepEqual([butter().quantity, butter().version], [50, 5]);
    assert.equal(server.reads.length, readsBefore, 'matched 409 did not mark the stock unknown');
    assert.deepEqual(page.toasts, [], 'no false not-sent notice');
    assert.deepEqual(parked(), []);
  } finally {
    cleanup();
  }
});

test('#3729: replay gets a 409 with a different amount or version: still dropped and reported', async () => {
  for (const [label, conflictQty, conflictVer] of /** @type {Array<[string, number, number]>} */ ([
    ['different version', 150, 5],
    ['different quantity', 160, 4],
  ])) {
    try {
      const { page, server } = await nextLoad(250);
      const transit = gate();
      server.hold.patch = transit;
      P.replayParkedSteps(1_000_000 + 60_000);
      await until(() => server.open === 1, 'the replay to be sent');
      server.quantity = conflictQty;
      server.version = conflictVer;
      transit.release();
      await until(() => page.toasts.length === 1 && quiet(server)(), `${label}: the conflict`);
      await drain();
      assert.deepEqual(page.toasts.map((/** @type {any} */ toast) => toast.msg), [DROPPED], label);
      assert.deepEqual([butter().quantity, butter().version], [conflictQty, conflictVer], label);
      assert.ok(server.reads.length >= 1, `${label}: stock re-read after real conflict`);
    } finally {
      cleanup();
    }
  }
});

test('#3729: replay without expected_version gets a 409: still dropped and reported', async () => {
  try {
    const page = stage(250, 1);
    const server = stubServer(250, 3);
    P.setUserForTest(4);
    storage.set(OUTBOX, JSON.stringify([{
      batch: BUTTER_ID, base: 220, net: -100, booking: { kind: 'undo', amount: 30 }, unit: 'g', at: 1_000_000, user: 4, page: 'an-earlier-load',
    }]));
    await P.loadPantry();
    delete butter().version;
    const savedPatch = G.__apiStub.patch;
    G.__apiStub.patch = async (/** @type {string} */ _path, /** @type {any} */ body) => {
      server.log.push(`patch ${body.quantity} (409)`);
      assert.equal(body.expected_version, undefined);
      throw Object.assign(new Error('conflict'), {
        status: 409,
        data: { error: 'conflict', code: 409, reason: 'pantry_item_changed', data: { id: BUTTER_ID, quantity: 150, version: 4 } },
      });
    };
    try {
      P.replayParkedSteps(1_000_000 + 60_000);
      await until(() => page.toasts.length === 1 && quiet(server)(), 'the conflict');
      await drain();
    } finally {
      G.__apiStub.patch = savedPatch;
    }
    assert.deepEqual(server.log, ['patch 150 (409)']);
    assert.deepEqual(page.toasts.map((/** @type {any} */ toast) => toast.msg), [DROPPED]);
  } finally {
    cleanup();
  }
});
