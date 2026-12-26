/**
 * Modul: Vorrat - Schritte mit offenem Ausgang (#3417)
 * Zweck: A step whose PATCH got no answer, replaced by a later tap, counts once
 *        when a take or its undo is booked in between. The answer of that booking
 *        tells whether the step was booked; where it does not, nothing is guessed:
 *        the waiting step falls, the list reads and the user hears it.
 *
 * Runs the real page code against the stub server of the take suite
 * (pantry-take-harness.js); every wait is on a condition, never a fixed sleep.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-open-steps.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  G, P, BUTTER_ID, parked, until, drain, gate, stubServer, takePanel, stage, cleanup, butter, take, quiet,
} from './pantry-take-harness.js';

/** The write queue, for its timeout. */
const WQ = /** @type {any} */ (await import('../public/pages/pantry/write-queue.ts'));

/**
 * A step whose outcome stays open while a later tap has replaced it (#3417).
 * Sends the step and holds it; the returned function lets it end without an
 * answer, booked (`landed`) or not.
 * @param {ReturnType<typeof stage>} page @param {ReturnType<typeof stubServer>} server @param {number} [direction]
 */
async function stepInTransit(page, server, direction = -1) {
  const held = gate();
  server.hold.patch = held;
  P.adjustQuantity(butter(), direction, page.row);
  await until(() => server.open === 1 && !server.hold.patch, 'the step to be sent');
  return (/** @type {boolean} */ landed) => {
    if (landed) server.cut.patch = true;
    else server.refuse.patch = 0;
    held.release();
  };
}

/** Submits a take and does not wait for it. @param {ReturnType<typeof stage>} page @param {string} [amount] */
function submitTake(page, amount = '30') {
  const { panel, on } = takePanel({ '#pantry-take-amount': amount });
  P.openTakeModal(butter());
  page.opened.at(-1).onSave(panel);
  on['#pantry-take-form submit']({ preventDefault() {} });
}

/** The one message that stands: each new one ends the one before (utils/toast-show.ts). @param {ReturnType<typeof stage>} page */
const standing = (page) => page.toasts.at(-1);

const DROPPED = 'pantry.stepDropped{"name":"Butter"}';

const warnings = (/** @type {ReturnType<typeof stage>} */ page) =>
  page.toasts.filter((/** @type {any} */ toast) => toast.type === 'warning').map((/** @type {any} */ toast) => toast.msg);

/** Takes 30 and returns the undo, with the log empty again. @param {ReturnType<typeof stage>} page @param {ReturnType<typeof stubServer>} server */
async function tookThirty(page, server) {
  P.setQuantityDebounceMsForTest(0);
  const undo = await take(page, '30');
  server.log.length = 0;
  return undo;
}

for (const landed of [true, false]) {
  const how = landed ? 'booked' : 'not booked';

  test(`#3417: step, take, step: the first step's answer is lost (${how}), and it counts once`, async () => {
    for (const [start, end] of [[250, 20], [120, 0]]) {
      const page = stage(start);
      const server = stubServer(start);
      try {
        P.setQuantityDebounceMsForTest(0);
        const end1 = await stepInTransit(page, server);
        submitTake(page);
        P.adjustQuantity(butter(), -1, page.row);
        await drain();
        end1(landed);
        await until(quiet(server), 'all writes');
        assert.equal(server.quantity, end, `${start} - 100 - 30 - 100, not below 0: ${server.log.join(', ')}`);
        assert.equal(butter().quantity, end);
        assert.equal(server.reads.length, 0, 'the answer of the take tells it, no read');
        assert.deepEqual(warnings(page), []);
      } finally {
        cleanup();
      }
    }
  });

  test(`#3417: step, undo, step: the first step's answer is lost (${how}), and it counts once`, async () => {
    // From 120 the second tap only shows 20 -> 0: it counts what it visibly changed.
    for (const [start, end] of [[250, 80], [120, 30]]) {
      const page = stage(start + 30);
      const server = stubServer(start + 30);
      try {
        const undo = await tookThirty(page, server);
        const end1 = await stepInTransit(page, server);
        const undone = undo();
        P.adjustQuantity(butter(), -1, page.row);
        await drain();
        end1(landed);
        await undone;
        await until(quiet(server), 'all writes');
        assert.equal(server.quantity, end, `from ${start}: ${server.log.join(', ')}`);
        assert.equal(butter().quantity, end);
        assert.deepEqual(warnings(page), []);
      } finally {
        cleanup();
      }
    }
  });

  test(`#3417: step, step, take: the first step's answer is lost (${how}), the second holds it`, async () => {
    const page = stage(250);
    const server = stubServer(250);
    try {
      P.setQuantityDebounceMsForTest(0);
      const end1 = await stepInTransit(page, server);
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      submitTake(page);
      end1(landed);
      await until(() => server.log.some((entry) => entry.startsWith('take')) && quiet(server)(), 'all writes');
      assert.equal(server.quantity, 20, server.log.join(', '));
      assert.equal(butter().quantity, 20);
    } finally {
      cleanup();
    }
  });

  for (const secondLanded of [true, false]) {
    test(`#3417: two steps in a row without an answer (${how}, then ${secondLanded ? 'booked' : 'not booked'}), a take, a third step: each counts once`, async () => {
      // Down twice; and down and up again, so the second sends the very stock both counted from.
      for (const [start, second, end] of [[350, -1, 20], [250, 1, 120]]) {
        const page = stage(start);
        const server = stubServer(start);
        try {
          P.setQuantityDebounceMsForTest(0);
          const end1 = await stepInTransit(page, server);
          P.adjustQuantity(butter(), second, page.row);
          await drain();
          const held = gate();
          server.hold.patch = held;
          end1(landed);
          await until(() => server.open === 1 && !server.hold.patch, 'the second step to be sent');
          await drain();
          submitTake(page);
          P.adjustQuantity(butter(), -1, page.row);
          await drain();
          if (secondLanded) server.cut.patch = true;
          else server.refuse.patch = 0;
          held.release();
          await until(quiet(server), 'all writes');
          assert.equal(server.quantity, end, `from ${start}: ${server.log.join(', ')}`);
          assert.equal(butter().quantity, end);
          assert.deepEqual(warnings(page), []);
        } finally {
          cleanup();
        }
      }
    });
  }
}

for (const kind of ['take', 'undo']) {
  test(`#3417: someone else booked as well: after the ${kind} the waiting step falls, the list reads, and the user hears it`, async () => {
    const page = stage(280);
    const server = stubServer(280);
    try {
      const undo = await tookThirty(page, server);
      const end1 = await stepInTransit(page, server);
      const undone = kind === 'undo' ? undo() : submitTake(page);
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      // Neither 250 (the base) nor 150 (what the step sent).
      server.quantity = 400;
      end1(false);
      await undone;
      const left = kind === 'undo' ? 430 : 370;
      await until(() => server.reads.length === 1 && quiet(server)(), 'the read');
      await drain();
      assert.equal(server.quantity, left, `no step written: ${server.log.join(', ')}`);
      assert.equal(butter().quantity, left);
      assert.ok(standing(page).msg.includes(DROPPED), `the message that stands says it: ${standing(page).msg}`);
      if (kind === 'take') {
        assert.ok(standing(page).msg.startsWith('pantry.taken{'), 'and what was taken');
        assert.equal(typeof standing(page).action, 'function', 'and keeps the undo');
      }
    } finally {
      cleanup();
    }
  });
}

test('#3417: the take found nothing and the waiting step falls: the one message that stands says both', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.setQuantityDebounceMsForTest(0);
    const end1 = await stepInTransit(page, server);
    submitTake(page);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    server.quantity = 0;
    end1(false);
    await until(() => server.reads.length === 1 && quiet(server)(), 'the read');
    await drain();
    assert.ok(standing(page).msg.startsWith('pantry.takenNothing'));
    assert.ok(standing(page).msg.includes(DROPPED));
  } finally {
    cleanup();
  }
});

test('#3417: the page was left before the take answered: the receipt is not shown, the fallen step still is', async () => {
  // 400: 30 were taken. 0: the take found nothing, and its own message carries the step.
  for (const [elsewhere, said] of /** @type {[number, string][]} */ ([[400, DROPPED], [0, `pantry.takenNothing{"name":"Butter"} ${DROPPED}`]])) {
    const page = stage(250);
    const server = stubServer(250);
    try {
      // As showToast does with a scope of a module that was left: nothing but a warning appears.
      const show = G.window.yuvomi.showToast;
      G.window.yuvomi.showToast = (/** @type {any[]} */ ...args) => (args[1] === 'warning' ? show(...args) : false);
      P.setQuantityDebounceMsForTest(0);
      const end1 = await stepInTransit(page, server);
      submitTake(page);
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      server.quantity = elsewhere;
      end1(false);
      await until(() => server.reads.length === 1 && quiet(server)(), 'the read');
      await drain();
      assert.deepEqual(page.toasts.map((/** @type {any} */ toast) => toast.msg), [said]);
    } finally {
      cleanup();
    }
  }
});

test('#3417: the step was booked and its 200 arrived without a body: an open outcome like a lost answer', async () => {
  for (const kind of ['take', 'undo']) {
    const page = stage(280);
    const server = stubServer(280);
    try {
      const undo = await tookThirty(page, server);
      const held = gate();
      server.hold.patch = held;
      server.lose.patch = true;
      P.adjustQuantity(butter(), -1, page.row);
      await until(() => server.open === 1 && !server.hold.patch, 'the step to be sent');
      const undone = kind === 'undo' ? undo() : submitTake(page);
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      held.release();
      await undone;
      await until(quiet(server), 'all writes');
      assert.equal(server.quantity, kind === 'undo' ? 80 : 20, server.log.join(', '));
    } finally {
      cleanup();
    }
  }
});

test('#3417: amounts with decimals: the stock before the take is compared rounded', async () => {
  const page = stage(1.3);
  const server = stubServer(1.3);
  page.row.querySelector('.pantry-stepper').dataset.step = '0.5';
  try {
    P.setQuantityDebounceMsForTest(0);
    const end1 = await stepInTransit(page, server);
    submitTake(page, '0.1');
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    end1(true);
    await until(quiet(server), 'all writes');
    assert.deepEqual(server.log, ['patch 0.8', 'take -0.1 -> 0.7', 'patch 0.2'], '1.3 - 0.5 - 0.1 - 0.5');
    assert.deepEqual(warnings(page), []);
  } finally {
    cleanup();
  }
});

test('#3417: the page ends with a value still open: a notice is parked, no step the next load could write on a guess', async () => {
  // Both land on a stock the next load could take for "the take landed on the base".
  for (const [start, first, amount] of /** @type {[number, number, string][]} */ ([[50, 1, '150'], [250, -1, '300']])) {
    const page = stage(start);
    const server = stubServer(start);
    try {
      P.setUserForTest(4);
      P.setQuantityDebounceMsForTest(0);
      const end1 = await stepInTransit(page, server, first);
      submitTake(page, amount);
      const takeHeld = gate();
      server.holdAnswer.take = takeHeld;
      P.adjustQuantity(butter(), 1, page.row);
      await drain();
      end1(true);
      await until(() => server.log.length === 2, 'the take to be booked');
      P.intents.get(BUTTER_ID).flush();
      assert.equal(parked().length, 1);
      assert.equal(parked()[0].notice, true, `from ${start}: ${JSON.stringify(parked()[0])}`);
      takeHeld.release();
      await until(quiet(server), 'all writes');
      assert.equal(server.quantity, 100, `the page lived on: ${server.log.join(', ')}`);
    } finally {
      cleanup();
    }
  }
});

test('#3417/#3388: an undo that hits the maximum: with versions it tells landed from not landed; without versions nothing is guessed', async () => {
  const max = 1_000_000;
  // With versions (#3388): version distinguishes whether step A landed (v4) or not (v3).
  for (const landed of [true, false]) {
    const page = stage(max);
    const server = stubServer(max);
    try {
      const undo = await tookThirty(page, server);
      const end1 = await stepInTransit(page, server, 1);
      const undone = undo();
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      end1(landed);
      await undone;
      await until(quiet(server), 'all writes');
      assert.equal(server.reads.length, 0, 'version tells the two outcomes apart without a read');
      assert.equal(server.quantity, landed ? max - 100 : max - 70, `landed=${landed}: ${server.log.join(', ')}`);
      assert.deepEqual(warnings(page), []);
    } finally {
      cleanup();
    }
  }
  // Without versions (legacy server): ambiguous at the cap, so the waiting step falls and nothing is guessed.
  for (const landed of [true, false]) {
    const page = stage(max);
    delete butter().version;
    const server = stubServer(max);
    server.unversioned = true;
    try {
      const undo = await tookThirty(page, server);
      const end1 = await stepInTransit(page, server, 1);
      const undone = undo();
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      end1(landed);
      await undone;
      await until(() => server.reads.length === 1 && quiet(server)(), 'the read');
      await drain();
      assert.deepEqual(server.log, [...(landed ? [`patch ${max}`] : []), `undo +30 -> ${max}`]);
      assert.equal(standing(page).msg, DROPPED);
    } finally {
      cleanup();
    }
  }
});

test('#3417: the first step was booked and its answer timed out: the take after it counts it once', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(40);
  try {
    P.setQuantityDebounceMsForTest(0);
    server.holdAnswer.patch = gate();
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1, 'the step to be booked');
    submitTake(page);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 3 && P.intents.size === 0, 'the take and the second step');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120', 'patch 20']);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3417: the second step is refused while the first one\'s outcome is open: the list reads, the row does not keep the old stock', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.setQuantityDebounceMsForTest(0);
    const end1 = await stepInTransit(page, server);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    const second = gate();
    server.hold.patch = second;
    end1(true);
    await until(() => server.open === 1 && !server.hold.patch, 'the second step to be sent');
    server.refuse.patch = 429;
    second.release();
    await until(() => server.reads.length === 1 && quiet(server)(), 'the read');
    await drain();
    assert.equal(butter().quantity, 150, 'the row shows what the server holds');
  } finally {
    cleanup();
  }
});

test('#3417: an answer in between settles it: a refused step after a resolved one reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.setQuantityDebounceMsForTest(0);
    const end1 = await stepInTransit(page, server);
    submitTake(page);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    const second = gate();
    server.hold.patch = second;
    end1(true);
    await until(() => server.log.length === 2 && server.open === 1 && !server.hold.patch, 'the take, and the second step to be sent');
    server.refuse.patch = 429;
    second.release();
    await until(quiet(server), 'the refusal');
    await drain();
    assert.equal(server.reads.length, 0);
    assert.equal(butter().quantity, 120, 'the stock the take answered');
  } finally {
    cleanup();
  }
});

test('#3417: a step refused outright, or confirmed by a later one, leaves nothing open: the next refusal reads nothing', async () => {
  for (const first of ['refused', 'lost, the next one confirmed']) {
    const page = stage(350);
    const server = stubServer(350);
    try {
      P.setQuantityDebounceMsForTest(0);
      const end1 = await stepInTransit(page, server);
      /** Taps once more and holds that step; ends the one before it with `end`. @param {() => void} end */
      const tapBehind = async (end) => {
        P.adjustQuantity(butter(), -1, page.row);
        await drain();
        const held = gate();
        server.hold.patch = held;
        end();
        await until(() => server.open === 1 && !server.hold.patch, 'the next step to be sent');
        return held;
      };
      let held;
      if (first === 'refused') {
        // Released first, refused then: the stub reads `refuse` when the request leaves transit.
        held = await tapBehind(() => { end1(false); server.refuse.patch = 429; });
      } else {
        const second = await tapBehind(() => end1(true));
        held = await tapBehind(() => second.release());
      }
      server.refuse.patch = 429;
      held.release();
      await until(quiet(server), 'the refusal');
      await drain();
      assert.equal(server.reads.length, 0, `nothing open: ${server.log.join(', ')}`);
      // In 'lost, the next one confirmed', step B's 409 confirmed step A (250) and yielded to step C, which then got 429.
      assert.equal(butter().quantity, first === 'refused' ? 350 : 250);
    } finally {
      cleanup();
    }
  }
});

test('#3417: a booked step loses its answer and no later tap replaced it: the list reads, the next step counts from what the server holds', async () => {
  for (const lost of ['the body of its 200', 'the whole answer', 'nothing, it was refused']) {
    const page = stage(250);
    const server = stubServer(250);
    try {
      P.setQuantityDebounceMsForTest(0);
      if (lost === 'the body of its 200') server.lose.patch = true;
      else if (lost === 'the whole answer') server.cut.patch = true;
      else server.refuse.patch = 429;
      P.adjustQuantity(butter(), -1, page.row);
      await until(() => page.toasts.length === 1 && quiet(server)(), 'the step to fail');
      await drain();
      const booked = lost !== 'nothing, it was refused';
      assert.equal(server.reads.length, booked ? 1 : 0, lost);
      assert.equal(butter().quantity, server.quantity, `${lost}: the row shows what the server holds`);
      assert.equal(standing(page).type, 'danger');
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      await until(quiet(server), 'the next step');
      assert.equal(server.quantity, booked ? 50 : 150, `${lost}: ${server.log.join(', ')}`);
    } finally {
      cleanup();
    }
  }
});

test('#3417: the step is refused while its keepalive resend landed: the list still reads, once', async () => {
  for (const status of [429, 0]) {
    const page = stage(250);
    const server = stubServer(250);
    try {
      P.setQuantityDebounceMsForTest(0);
      const held = gate();
      server.hold.patch = held;
      P.adjustQuantity(butter(), -1, page.row);
      await until(() => server.open === 1 && !server.hold.patch, 'the step to be sent');
      P.intents.get(BUTTER_ID).flush();
      await until(() => server.log.includes('patch 150 keepalive'), 'the resend to land');
      server.refuse.patch = status;
      held.release();
      await until(() => server.reads.length > 0 && quiet(server)(), 'the read');
      await drain();
      assert.equal(server.reads.length, 1, `status ${status}`);
      assert.equal(butter().quantity, 150, `status ${status}`);
    } finally {
      cleanup();
    }
  }
});

test('#3388: step A lost and not booked, another device writes multiple steps to hit 150 or ABA back to 250: version catches it and drops the waiting step', async () => {
  for (const [label, otherQty, otherVersion] of /** @type {Array<[string, number, number]>} */ ([
    ['two writes hitting sent value 150', 150, 3],
    ['ABA back to base 250', 250, 3],
  ])) {
    const page = stage(250);
    const server = stubServer(250);
    try {
      P.setQuantityDebounceMsForTest(0);
      const end1 = await stepInTransit(page, server);
      submitTake(page);
      P.adjustQuantity(butter(), -1, page.row);
      await drain();
      // Step A never landed; another device did two writes leaving (otherQty, v3).
      server.quantity = otherQty;
      server.version = otherVersion;
      end1(false);
      await until(() => server.reads.length === 1 && quiet(server)(), `${label}: the reload`);
      await drain();
      assert.equal(server.quantity, otherQty - 30, `${label}: waiting step must not write over other device`);
      assert.equal(butter().quantity, otherQty - 30, label);
      assert.ok(standing(page).msg.includes(DROPPED), `${label}: user hears step was dropped`);
    } finally {
      cleanup();
    }
  }
});

test('#3388: step A timed out after landing, tap B replaced it: B sees 409 matching A, rebases onto A, and retries against A\'s version', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(25);
  try {
    P.setQuantityDebounceMsForTest(0);
    server.holdAnswer.patch = gate();
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.includes('patch 150'), 'step A to book on server');
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.quantity === 50 && P.intents.size === 0, 'step B to settle after rebasing on A');
    await drain();
    assert.deepEqual(server.log, ['patch 150', 'patch 50 (409)', 'patch 50']);
    assert.equal(server.version, 3);
    assert.equal(butter().quantity, 50);
    assert.equal(butter().version, 3);
    assert.equal(server.reads.length, 0, 'no reload needed: 409 confirmed step A');
    assert.deepEqual(warnings(page), []);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});
