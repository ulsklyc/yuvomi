/**
 * Tests: taking an amount from a pantry batch, its undo and the stepper beside it (#3307)
 * Modul: /public/pages/pantry/
 *
 * Three edge cases Codex found on #2850, each driven through the real page
 * code against a stub server that keeps a quantity of its own:
 *
 *   1. A take, its undo and the debounced stepper write of the same batch run
 *      one after another, and a step still waiting for its write is rebased by
 *      what the take or undo changed. The stepper writes an absolute quantity
 *      computed from what the row showed; a take and its undo are deltas on
 *      the server. Before, an undo pressed while a step waited wrote 120 g
 *      where 150 g were meant (250 - 30 taken, -100 stepped, +30 undone).
 *   2. A 200 whose body never arrived is an open outcome, not a refusal: the
 *      take may be booked, so the dialog stays and keeps its Idempotency-Key.
 *   3. The take dialog that waits for the item dialog's closing animation
 *      opens only if nothing else took the dialog slot or the page meanwhile.
 *
 * Timing: the stepper's debounce is shortened through the page's test hook,
 * and every wait is on a condition (`until`), never a fixed sleep.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-take.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { litDocument } from './lit-markup.js';
import {
  G, windowListeners, makeNode, P, BUTTER_ID, until, drain, gate, stubServer, takePanel, takeHandle, stage, cleanup, butter, take, quiet,
} from './pantry-take-harness.js';

const WQ = /** @type {any} */ (await import('../public/pages/pantry/write-queue.ts'));
const { unknownStock } = await import('../public/pages/pantry/state.ts');
const { reloadList } = await import('../public/pages/pantry/stock.ts');

// --------------------------------------------------------
// 1. take, undo and the stepper write one after another
// --------------------------------------------------------

test('#3307: undo pressed while a step waits for its write: the step lands on the restored stock (150, not 120)', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    assert.equal(server.quantity, 220);
    // -100 g on the row: it shows 120, the PATCH waits behind the debounce.
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 120);
    // Undo before the debounce fires.
    await undo();
    await until(quiet(server), 'the step and the undo to settle');
    assert.equal(server.quantity, 150, `30 back and one step down from 250 - server saw: ${server.log.join(', ')}`);
    assert.equal(butter().quantity, 150, 'the state says what the server holds');
    assert.match(page.quantityEl.textContent, /^150\b/, 'and so does the row');
  } finally {
    cleanup();
  }
});

test('#3307: undo pressed while the step\'s PATCH is still in transit waits for it instead of overtaking it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    const undone = undo();
    // Every chance to go out: it must not while the PATCH runs.
    await drain();
    assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing reached the server behind the PATCH in transit');
    assert.equal(server.open, 1, 'only the PATCH is out; the undo waits for its answer');
    patch.release();
    await undone;
    await until(quiet(server), 'the PATCH and the undo to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120', 'undo +30 -> 150'], 'the undo follows the write it was pressed after');
    assert.equal(butter().quantity, 150);
    assert.match(page.quantityEl.textContent, /^150\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a step pressed while the undo is in transit is rebased onto what the undo restored', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    const back = gate();
    server.hold.undo = back;
    const undone = undo();
    await until(() => server.open === 1, 'the undo to be sent');
    // The row still shows 220: one step down is 120 against that.
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 120);
    back.release();
    await undone;
    await until(quiet(server), 'the undo and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150'],
      'the step waits for the undo pressed before it, and is moved by the 30 g it put back');
    assert.equal(server.quantity, 150, `the 30 g put back count - server saw: ${server.log.join(', ')}`);
    assert.equal(butter().quantity, 150);
    assert.match(page.quantityEl.textContent, /^150\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a take while a step waits for its write subtracts from what the row showed', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // -100 g: the row shows 150, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    await take(page, '30');
    await until(quiet(server), 'the take and the step to settle');
    assert.equal(server.quantity, 120, `150 shown, 30 taken - server saw: ${server.log.join(', ')}`);
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a take submitted while the step\'s PATCH is in transit waits for it instead of overtaking it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    // -100 g: the row shows 150, the PATCH goes out and is held on the way.
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    // The listener starts submitTake() and returns nothing to wait for.
    on['#pantry-take-form submit']({ preventDefault() {} });
    await drain();
    assert.deepEqual(server.log, [], 'the take does not overtake the PATCH');
    patch.release();
    await until(quiet(server), 'the PATCH and the take to settle');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120']);
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

test('#3307: a reload that lands between the booked take and its answer does not swallow the shift of a waiting step', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // -100 g: the row shows 150, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    const answer = gate();
    server.holdAnswer.take = answer;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 1, 'the take to be booked');
    // A reload outside the queue (another item saved, the location manager)
    // answers now, and its rows already hold the 220 the take left.
    await P.loadPantry();
    assert.equal(butter().quantity, 220);
    answer.release();
    await until(quiet(server), 'the take and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'], 'the step moves by the 30 g the take reports, not by a difference to the state');
    assert.equal(butter().quantity, 120);
    assert.match(page.quantityEl.textContent, /^120\b/);
  } finally {
    cleanup();
  }
});

test('#3307: an undo whose answer never arrived drops the waiting step instead of letting it write over the undo, and reloads', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // -100 g on 220: the row shows 120, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    server.lose.undo = true;
    const before = page.toasts.length;
    await undo();
    await until(() => quiet(server)() && butter().quantity === 250, 'the reload after the open undo');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250'],
      'no PATCH counted from before the undo: it would erase what may have been put back');
    assert.deepEqual(server.reads, ['/pantry'], 'the stock is unknown, so the list asks the server');
    assert.equal(page.toasts.length, before + 1);
    assert.equal(page.toasts.at(-1).type, 'danger', 'and the user hears that it is open');
  } finally {
    cleanup();
  }
});

test('#3307: a take whose answer never arrived drops the waiting step; the retry with the same key is the same take', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // -100 g: the row shows 150, the PATCH waits.
    P.adjustQuantity(butter(), -1, page.row);
    server.lose.take = true;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)(), 'the open take to settle');
    assert.deepEqual(server.log, ['take -30 -> 220'], 'the step counted before the open take does not write over it');
    assert.deepEqual(page.closed, [], 'the dialog stays');
    assert.equal(page.toasts[0].type, 'danger');

    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)(), 'the retry to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take replayed'], 'booked once');
    assert.equal(server.quantity, 220);
    assert.equal(butter().quantity, 220, 'the state says what the server holds');
    assert.deepEqual(page.closed, [{ force: true }]);
  } finally {
    cleanup();
  }
});

test('#3307: pagehide while an undo is in transit sends the waiting step once, behind the undo and moved by it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    const back = gate();
    server.hold.undo = back;
    undo();
    await until(() => server.open === 1, 'the undo to be sent');
    // One step down on the 220 shown: 120, and the debounce runs out behind
    // the undo: with a debounce of 0 its timer is the first in line, so one
    // macrotask turn later it has fired and its write waits in the queue.
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    // The page goes into the background: the flush must not overtake the undo,
    // and the write already queued must not go out a second time.
    P.intents.get(BUTTER_ID).flush();
    await drain();
    assert.deepEqual(server.log, ['take -30 -> 220'], 'nothing overtakes the undo in transit');
    back.release();
    await until(quiet(server), 'the undo and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150 keepalive'],
      'one PATCH, after the undo, with the 30 g put back, and with keepalive since the page may be gone');
    assert.equal(butter().quantity, 150);
  } finally {
    cleanup();
  }
});

test('#3307: after an open take the list reads the server, and a replayed receipt does not overwrite a step confirmed since', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    server.lose.take = true;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)() && butter().quantity === 220, 'the reload after the open take');
    assert.deepEqual(server.reads, ['/pantry'], 'the stock is unknown, so the list asks the server: the take was booked');
    // A step from what the server holds: 220 - 100 = 120, confirmed.
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.equal(server.quantity, 120);
    // The retry with the same key: the server answers with the first receipt, 220 from before the step.
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)() && server.reads.length === 2, 'the retry and its reload');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120', 'take replayed']);
    assert.equal(butter().quantity, 120, 'the receipt of a retry may be a replay from before the step; the list says what the server holds');
    assert.deepEqual(page.closed, [{ force: true }]);
    assert.match(page.toasts[1].msg, /^pantry\.taken\{/, 'the receipt still says what was taken, and its undo puts that back');
  } finally {
    cleanup();
  }
});

test('#3339/1: pagehide while the step\'s own PATCH is on its way sends the same value once more, with keepalive', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    // The page goes: the PATCH on its way has no keepalive and dies with the
    // document. The same absolute value again, with keepalive, is safe -
    // nothing waits behind the step.
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.log.includes('patch 150 keepalive'), 'the keepalive resend to land');
    // A second pagehide (or the queued send of the timer) sends nothing a third time.
    P.intents.get(BUTTER_ID)?.flush();
    patch.release();
    await until(quiet(server), 'both PATCHes to settle');
    await drain();
    assert.deepEqual(server.log, ['patch 150 keepalive', 'patch 150 (409)'],
      'the resend landed first; the original PATCH carried the same expected_version and is refused instead of writing twice');
    assert.equal(butter().quantity, 150);
    assert.equal(butter().version, 2);
    assert.deepEqual(page.toasts, [], 'the 409 matched our own keepalive resend: no error toast');
  } finally {
    cleanup();
  }
});

test('#3339: pagehide while a settle waits behind the step\'s PATCH still sends the keepalive resend, once', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    // The batch became unknown meanwhile, and a list read since is to settle
    // it: with the PATCH on its way, that settle waits its turn (reloadList).
    unknownStock.set(BUTTER_ID, 0);
    await reloadList();
    assert.equal(WQ.hasQueuedWrite(BUTTER_ID), true);
    assert.equal(unknownStock.has(BUTTER_ID), true, 'the settle has not run');
    P.intents.get(BUTTER_ID).flush();
    await drain();
    P.intents.get(BUTTER_ID)?.flush();
    await drain();
    assert.deepEqual(server.log, ['patch 150 keepalive'], 'the PATCH may die with the page: the resend goes out, once');
    patch.release();
    await until(quiet(server), 'both PATCHes to settle');
    await drain();
    assert.deepEqual(server.log, ['patch 150 keepalive', 'patch 150 (409)']);
    assert.equal(butter().quantity, 150);
    assert.equal(unknownStock.has(BUTTER_ID), false);
    assert.deepEqual(page.toasts, []);
  } finally {
    cleanup();
  }
});

test('#3339/1: a write queued while the keepalive resend is on its way waits for it as well', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const first = gate();
    server.hold.patch = first;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    const resend = gate();
    // The resend is the next PATCH to reach the stub: it is held as well.
    server.hold.patch = resend;
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.open === 2, 'the keepalive resend to be sent');
    first.release();
    await until(() => server.log.length === 1, 'the first PATCH to land');
    // The page stays after all (back from the background): a take now must
    // not overtake the resend still on its way, or the resend writes 150 over it.
    const took = take(page, '30');
    await drain();
    assert.deepEqual(server.log, ['patch 150'], 'the take waits for the resend');
    resend.release();
    await took;
    await until(quiet(server), 'everything to settle');
    assert.deepEqual(server.log, ['patch 150', 'patch 150 keepalive (409)', 'take -30 -> 120']);
    assert.equal(butter().quantity, 120);
  } finally {
    cleanup();
  }
});

test('#3339/1: pagehide while the step\'s PATCH runs and a take waits behind it resends nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const patch = gate();
    server.hold.patch = patch;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    const took = take(page, '30');
    await drain();
    // A resend now could land after the take and write 150 over its 120.
    P.intents.get(BUTTER_ID)?.flush();
    await drain();
    assert.equal(server.open, 1, 'no resend while a write waits behind the step');
    patch.release();
    await took;
    await until(quiet(server), 'everything to settle');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120']);
  } finally {
    cleanup();
  }
});

test('#3307: a step tapped while the stock is unknown after an open undo counts from what the server holds', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // The undo is booked (250), its answer is lost, and the reload it starts is slow.
    server.lose.undo = true;
    const slowRead = gate();
    server.hold.get = slowRead;
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    // The row still shows 220: one step down is 120 against that.
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150'],
      'the step reads the stock before it writes, and moves by what it finds: 250 - 100');
    assert.equal(butter().quantity, 150);
    assert.match(page.quantityEl.textContent, /^150\b/);
    slowRead.release();
    await drain();
    assert.equal(butter().quantity, 150, 'the slow reload from before the step does not turn it back');
  } finally {
    cleanup();
  }
});

test('#3339/9: a step that reads the unknown stock first draws the whole list from that read, before it writes', async () => {
  const page = stage(250);
  const server = stubServer(250);
  const { pantryHooks } = await import('../public/pages/pantry/state.ts');
  const real = pantryHooks.renderList;
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.hold.get = gate();
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    /** @type {number[]} */
    const draws = [];
    pantryHooks.renderList = () => { draws.push(server.log.length); };
    const sent = server.log.length;
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(draws, [sent], 'once, with the read and ahead of the PATCH');
    assert.equal(server.log.at(-1), 'patch 150');
  } finally {
    pantryHooks.renderList = real;
    cleanup();
  }
});

test('#3307: a reload that lands before the step is sent moves it at once, and the step then needs no read of its own', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    const slowRead = gate();
    server.hold.get = slowRead;
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    // A debounce that does not run out by itself: the flush sends the step below.
    P.setQuantityDebounceMsForTest(60_000);
    P.adjustQuantity(butter(), -1, page.row);
    assert.match(page.quantityEl.textContent, /^120\b/, 'counted from the 220 shown');
    slowRead.release();
    await until(() => butter().quantity === 250, 'the reload to land');
    assert.equal(P.quantityOf(butter()), 150, 'the waiting step moves by what the reload found');
    assert.match(page.quantityEl.textContent, /^150\b/, 'and the row says so before anything is sent');
    P.intents.get(BUTTER_ID).flush();
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.reads, ['/pantry'], 'the stock is known again: no second read');
    assert.equal(server.log.at(-1), 'patch 150 keepalive');
  } finally {
    cleanup();
  }
});

test('#3307: a take on a batch whose stock is unknown settles it from its answer, and a waiting step counts from there', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.hold.get = gate();
    await undo();
    await until(() => server.reads.length === 1, 'the reload to be sent');
    // 220 shown, one step down: 120, waiting. Then 30 taken from the 120 shown.
    P.setQuantityDebounceMsForTest(60_000);
    P.adjustQuantity(butter(), -1, page.row);
    await take(page, '30');
    assert.equal(butter().quantity, 220, 'the answer of the take: 250 put back, 30 taken');
    assert.equal(P.quantityOf(butter()), 120, 'the step moves by the distance between that and the 220 it was counted from: none');
    P.intents.get(BUTTER_ID).flush();
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'take -30 -> 220', 'patch 120 keepalive'],
      '250 - 100 - 30, and no read of its own: the answer settled the stock');
  } finally {
    cleanup();
  }
});

test('#3307: a step replaced while it reads the unknown stock sends nothing; the newer step writes once', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // The first step's write reads the stock first, and that read is slow.
    const slowRead = gate();
    server.hold.get = slowRead;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.reads.length === 1, 'the first step to read the stock');
    // A second step replaces the first while it reads: 220 - 200 = 20 shown.
    P.setQuantityDebounceMsForTest(60_000);
    P.adjustQuantity(butter(), -1, page.row);
    slowRead.release();
    await drain();
    P.intents.get(BUTTER_ID).flush();
    await until(quiet(server), 'the steps to settle');
    assert.deepEqual(server.log.filter((l) => l.startsWith('patch')), ['patch 50 keepalive'],
      'one PATCH, of the newer step, moved by the 30 g put back: 250 - 200');
  } finally {
    cleanup();
  }
});

test('#3307: a take refused by the rate limit (429) books nothing and keeps the waiting step', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.adjustQuantity(butter(), -1, page.row);
    server.refuse.take = 429;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)(), 'the refusal and the step to settle');
    assert.deepEqual(server.log, ['patch 150'], 'the step still writes: the limit answered before the route');
    assert.deepEqual(server.reads, [], 'the stock is known, nothing to read');
  } finally {
    cleanup();
  }
});

test('#3307: offline after an open undo, a step does not write a stock nobody confirmed', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    const before = page.toasts.length;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => quiet(server)() && page.toasts.length > before, 'the step to give up');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250'], 'no PATCH from a stock that could not be read');
    assert.equal(page.toasts.at(-1).type, 'danger', 'the user hears it');
    assert.equal(P.intents.size, 0, 'the step falls like a failed write');
    // Online again: the next step reads first, then writes.
    server.offline = false;
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the next step to settle');
    assert.deepEqual(server.log.at(-1), 'patch 150');
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 2. a lost success body is an open outcome
// --------------------------------------------------------

test('#3307: a take whose 200 body never arrived keeps the dialog and its key; the retry is the same take', async () => {
  const page = stage(250);
  const server = stubServer(250);
  // The first take is booked, but apiFetch() could not read its body.
  server.lose.take = true;
  try {
    P.openTakeModal(butter());
    const { panel, fields, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened[0].onSave(panel);
    await on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && quiet(server)() && server.reads.length === 1, 'the open take and the reload');
    assert.deepEqual(page.closed, [], 'the dialog stays: the take may be booked');
    assert.equal(fields['#pantry-take-submit'].disabled, false, 'and can be sent again');
    assert.equal(page.toasts[0].type, 'danger');
    assert.equal(page.toasts[0].action, undefined, 'no undo for a take nobody confirmed');
    await until(() => butter().quantity === 220, 'the stock the server holds');

    await on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)(), 'the answer of the retry');
    assert.equal(server.keys.length, 2);
    assert.equal(server.keys[1], server.keys[0], 'the retry carries the same Idempotency-Key, so it is not booked twice');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take replayed']);
    assert.deepEqual(page.closed, [{ force: true }], 'the confirmed take closes the dialog');
    await until(() => server.reads.length === 2 && butter().quantity === 220, 'the list read again after the retry');
    assert.match(page.toasts[1].msg, /^pantry\.taken\{/);
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 3. the delayed take dialog belongs to the request that opened it
// --------------------------------------------------------

/**
 * The item dialog of Butter with its "Take an amount" wired; the item dialog's
 * closing animation is held until `closing.release()`. Every dialog that opens
 * takes the slot, as openModal() does (a new context id).
 * @param {ReturnType<typeof stage>} page
 */
function itemDialogClosingSlowly(page) {
  let slot = 1;
  G.__modalContextId = () => `slot-${slot}`;
  G.__openModal = (/** @type {any} */ opts) => { slot += 1; page.opened.push(opts); return takeHandle(page.closed); };
  const closing = gate();
  G.__whenModalClosed = () => closing.promise;
  P.openItemModal('edit', butter());
  const { panel, on } = takePanel();
  page.opened.at(-1).onSave(panel);
  return {
    closing,
    clickTake: () => on['#pantry-take click'](),
    /** The page leaves: the router ends every modal context (leaveModalRoute). */
    navigateAway: () => { slot += 1; },
  };
}

test('#3307: another item opened during the closing animation wins; the old take dialog never opens', async () => {
  const page = stage(250);
  P.state.items.push({ ...butter(), id: 8, product_id: 71, name: 'Milch', unit: 'l', quantity: 2 });
  try {
    const flow = itemDialogClosingSlowly(page);
    await flow.clickTake();
    P.openItemModal('edit', P.state.items[1]);
    const milk = page.opened.at(-1);
    flow.closing.release();
    await drain();
    assert.equal(page.opened.at(-1), milk, 'the newer dialog stays on top');
    assert.equal(page.opened.filter((/** @type {any} */ o) => /pantry\.takeTitle/.test(o.title)).length, 0, 'no take dialog for Butter');
  } finally {
    cleanup();
  }
});

test('#3307: leaving the page during the closing animation drops the take dialog; staying opens it', async () => {
  const page = stage(250);
  try {
    const left = itemDialogClosingSlowly(page);
    await left.clickTake();
    left.navigateAway();
    left.closing.release();
    await drain();
    assert.equal(page.opened.filter((/** @type {any} */ o) => /pantry\.takeTitle/.test(o.title)).length, 0, 'nothing opens over the next page');

    // The control: nothing happens in between, and the take dialog opens.
    page.opened.length = 0;
    const stayed = itemDialogClosingSlowly(page);
    await stayed.clickTake();
    stayed.closing.release();
    await until(() => page.opened.some((/** @type {any} */ o) => /pantry\.takeTitle/.test(o.title)), 'the take dialog');
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 4. the edge cases of #3339, on the write queue (write-queue.ts)
// --------------------------------------------------------

/**
 * Gives the staged page its filter bar, which `renderFilters` draws into.
 * @param {ReturnType<typeof stage>} page
 */
function withFilterBar(page) {
  const bar = litDocument.createElement('div');
  const live = makeNode();
  P.setContainerForTest({
    /** @param {string} sel */
    querySelector: (sel) => {
      if (sel === '#pantry-filters') return bar;
      if (sel === '#pantry-live') return live;
      if (sel === `.pantry-row[data-id="${BUTTER_ID}"]`) return page.row;
      return null;
    },
    querySelectorAll: () => [],
    isConnected: true,
  });
  return bar;
}

test('#3339/5: a step that falls after an open undo takes its chip with it, also when the list cannot be read', async () => {
  const page = stage(250);
  const server = stubServer(250);
  const bar = withFilterBar(page);
  // Low below 200 g: the step down to 120 makes the butter low.
  P.state.products[0].min_quantity = 200;
  try {
    const undo = await take(page, '30');
    P.adjustQuantity(butter(), -1, page.row);
    assert.match(bar.innerHTML, /data-filter="low"/, 'the step shows 120 g: the butter is low');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    assert.equal(P.intents.size, 0, 'the step fell');
    assert.doesNotMatch(bar.innerHTML, /data-filter="low"/,
      'the row is back on 220 g, and the chip "low" does not count a step that is gone');
  } finally {
    cleanup();
  }
});

test('#3339/2: a step whose PATCH never answers gives up after the timeout, the list asks the server, and the batch writes again', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    // Held and never released: a request that never settles.
    server.hold.patch = gate();
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => page.toasts.length === 1, 'the step to give up');
    assert.equal(page.toasts[0].type, 'danger');
    assert.equal(page.toasts[0].msg, 'common.errorTimeout', 'the user hears that it took too long, not that they are offline');
    assert.equal(P.intents.size, 0, 'the step falls');
    await until(() => server.reads.length === 1, 'the list to be read');
    // Written or not, nobody knows: the next step of the batch is not held behind the hanging one.
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 1, 'the next step to be written');
    assert.deepEqual(server.log, ['patch 150']);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/2: an undo that never answers gives up after the timeout like an open outcome: the waiting step falls, the list reads', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    WQ.setWriteTimeoutMsForTest(20);
    server.hold.undo = gate();
    P.adjustQuantity(butter(), -1, page.row);
    const before = page.toasts.length;
    await undo();
    await until(() => server.reads.length === 1, 'the list to be read');
    assert.equal(P.intents.size, 0, 'the step counted from before the undo falls');
    assert.deepEqual(server.log, ['take -30 -> 220'], 'no PATCH counted from a stock nobody knows');
    assert.equal(page.toasts.length, before + 1, 'one toast, from the undo');
    assert.equal(page.toasts.at(-1).msg, 'common.errorTimeout pantry.stepDropped{"name":"Butter"}', 'it says that the step fell, too (#3722)');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/2: a take that never answers keeps its dialog like any open outcome, and the retry is not held behind it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    server.hold.take = gate();
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1, 'the take to give up');
    assert.equal(page.toasts[0].msg, 'common.errorTimeout');
    assert.deepEqual(page.closed, [], 'the dialog stays');
    await until(() => server.reads.length === 1, 'the list to be read');
    // The retry goes out at once, not behind the hanging try.
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2, 'the retry to be answered');
    assert.deepEqual(server.log, ['take -30 -> 220']);
    assert.deepEqual(page.closed, [{ force: true }]);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/4: back online after an open undo, the list reads the batch nobody knew, and the next step needs no read of its own', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    assert.deepEqual(server.reads, [], 'offline: the reload after the open undo found nothing');
    assert.equal(butter().quantity, 220, 'the row still shows the stock before the undo');
    server.offline = false;
    for (const fn of windowListeners.online ?? []) fn();
    await until(() => server.reads.length === 1 && butter().quantity === 250, 'the read when the connection is back');
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.reads, ['/pantry'], 'the batch is known again: the step writes without reading first');
    assert.equal(server.log.at(-1), 'patch 150');
  } finally {
    cleanup();
  }
});

test('#3339/4: back online with every batch known, the list reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    await take(page, '30');
    for (const fn of windowListeners.online ?? []) fn();
    await drain();
    assert.deepEqual(server.reads, []);
  } finally {
    cleanup();
  }
});

test('#3339/4: back online after the page was left, the list reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Another page took the view: the pantry's container is detached, but still set.
    P.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [], isConnected: false });
    for (const fn of windowListeners.online ?? []) fn();
    await drain();
    assert.deepEqual(server.reads, [], 'no read for a page nobody sees');
  } finally {
    cleanup();
  }
});

test('#3339/2: a step given up while it reads the unknown stock does not settle the batch when its read lands late', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    const undo = await take(page, '30');
    // The undo is booked (250), its answer lost, and the reload fails offline: the batch is unknown.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Step S1 reads the unknown stock first, and that read (R1) hangs: the queue gives S1 up.
    const r1 = gate();
    server.hold.get = r1;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => page.toasts.some((/** @type {any} */ t) => t.msg === 'common.errorTimeout'), 'S1 to give up');
    await until(() => server.reads.length >= 2, 'the list to be read after the timeout');
    await drain();
    // Take T is booked (250 -> 220), its answer lost, and its reload fails offline: unknown again.
    server.offline = true;
    server.lose.take = true;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 3, 'T to be booked');
    await drain();
    server.offline = false;
    // R1 lands late, with the 250 from before T.
    r1.release();
    await drain();
    await drain();
    // The next step reads what the server holds and counts from it: 220 - 100.
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => quiet(server)() && server.log.length === 4, 'the next step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'take -30 -> 220', 'patch 120'],
      'the late read of a given-up step does not hide T: no PATCH from the stock before it');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

for (const versioned of [true, false]) test(`#3339/1: a keepalive resend that never answers gives up after the timeout, and a take is not held behind it: ${
  versioned ? 'the PATCH has its receipt, so nothing is unknown (#3812)' : 'without a version it may still land, the batch is unknown and the list reads'}`, async () => {
  const page = stage(250);
  const server = stubServer(250);
  if (!versioned) {
    server.unversioned = true;
    delete butter().version;
  }
  WQ.setWriteTimeoutMsForTest(20);
  try {
    const first = gate();
    server.hold.patch = first;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    // The resend hangs for good (the page went to the bfcache and came back).
    server.hold.patch = gate();
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.open === 2, 'the keepalive resend to be sent');
    first.release();
    await until(() => server.log.length === 1, 'the first PATCH to land');
    if (!versioned) await until(() => server.reads.length === 1, 'the list to be read after the resend gave up');
    await take(page, '30');
    await until(() => server.log.length === 2, 'the take to be booked');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120'], 'the take is not held behind the hanging resend');
    assert.equal(server.reads.length, versioned ? 0 : 1);
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/2: a step given up with its row out of view (a filter, a search) still leaves the batch unknown', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    server.hold.patch = gate();
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    P.setContainerForTest({ querySelector: () => null, querySelectorAll: () => [], isConnected: true });
    page.row.isConnected = false;
    await until(() => server.reads.length === 1, 'the list to read the batch after the timeout');
    assert.equal(P.intents.size, 0, 'the step falls');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/2: a step given up after a later tap replaced it leaves the batch to the newer step: it holds the first and writes what the row shows, without a read', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    server.hold.patch = gate();
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    P.adjustQuantity(butter(), -1, page.row);
    // The first PATCH gives up. The newer step is absolute and already holds it: a read and a shift
    // by the stock read would count the first step twice where it landed (0 instead of 50). That an
    // aborted PATCH can still land after the newer one is the server's to refuse (the follow-up issue
    // on optimistic concurrency for PATCH /pantry/:id); the client cannot tell.
    await until(() => server.log.length === 1, 'the newer step to be written');
    assert.deepEqual(server.log, ['patch 50']);
    assert.equal(server.reads.length, 0, 'no read: nothing the newer step does not already hold');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/7+11: a reload that started before the batch became unknown again does not settle it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.openTakeModal(butter());
    const { panel, on, fields } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    // Take A: booked (250 -> 220), its answer lost. The reload R1 it starts is held.
    const r1 = gate();
    server.hold.get = r1;
    server.lose.take = true;
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && server.reads.length === 1, 'take A to stay open and R1 to start');
    // Take B, another amount and so another take: booked (220 -> 180), its answer lost too. R2 is held.
    const r2 = gate();
    server.hold.get = r2;
    server.lose.take = true;
    fields['#pantry-take-amount'].value = '40';
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && server.reads.length === 2, 'take B to stay open and R2 to start');
    // R1 lands first, with 220: older than take B, it must not settle the batch.
    r1.release();
    await until(() => butter().quantity === 220, 'R1 to land');
    P.adjustQuantity(butter(), -1, page.row);
    await until(quiet(server), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'take -40 -> 180', 'patch 80'],
      'the step reads before it writes and keeps take B: 220 - 100 shown, moved by the 40 taken since');
  } finally {
    cleanup();
  }
});

test('#3339/7: a reload that holds a take still waiting for its answer does not count the take twice', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // The undo is booked (220 -> 250), its answer lost, and the reload fails offline: the batch is unknown.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // A step down on the 220 shown, waiting for its debounce: 120.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    // Take B: booked at once (250 -> 220), its answer held.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 3, 'take B to be booked');
    // Back online: the reload reads 220, take B included, and lands before take B's answer.
    for (const fn of windowListeners.online ?? []) fn();
    await until(() => server.reads.length === 1, 'the reload to be read');
    await drain();
    answer.release();
    await until(() => quiet(server)() && server.log.length === 4, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'take -30 -> 220', 'patch 120'],
      '220 after take B, one step of 100 down: the take counts once');
  } finally {
    cleanup();
  }
});

test('#3339/2: an error of the step\'s write that is no timeout is not swallowed', async () => {
  const page = stage(250);
  const server = stubServer(250);
  /** @type {unknown[]} */
  const surfaced = [];
  /** @param {unknown} reason */
  const onUnhandled = (reason) => { surfaced.push(reason); };
  // The runner listens itself and would fail the case on the rejection it is about.
  const runners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', onUnhandled);
  try {
    server.refuse.patch = 500;
    const held = gate();
    server.hold.patch = held;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    // A fault in the failure path itself (here: the row lookup throws) must surface, not vanish.
    const boom = new Error('row lookup broke');
    P.setContainerForTest({ querySelector: () => { throw boom; }, querySelectorAll: () => [], isConnected: true });
    held.release();
    await until(() => surfaced.length === 1, 'the fault to surface as an unhandled rejection');
    assert.equal(surfaced[0], boom);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    for (const listener of runners) process.on('unhandledRejection', listener);
    cleanup();
  }
});

test('#3339/2: a step given up while it reads, replaced by a later tap, settles nothing: a take booked meanwhile counts once', async () => {
  const page = stage(250);
  const server = stubServer(250);
  WQ.setWriteTimeoutMsForTest(20);
  try {
    const undo = await take(page, '30');
    // Mark M: the undo is booked (250), its answer lost, and the reload fails offline.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Step A reads the unknown stock first; that read (L) hangs and answers what the server holds when it lands.
    const l = gate();
    server.hold.get = l;
    server.readLate = true;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.reads.length === 1, 'A to read');
    // Tap B replaces A and waits longer than the timeout.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    // Take T, queued between A and B: booked at once when it runs, its answer held.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    // A runs into the timeout; T books (250 -> 220).
    await until(() => server.log.length === 3, 'T to be booked after A gave up');
    // L lands with the stock after T, then T's answer.
    l.release();
    await drain();
    await drain();
    answer.release();
    await until(() => quiet(server)() && server.log.length === 4, 'B to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'take -30 -> 220', 'patch 20'],
      'two steps of 100 from 250, and T once: 20, not 0');
  } finally {
    WQ.setWriteTimeoutMsForTest(null);
    cleanup();
  }
});

test('#3339/7: a reload dropped as stale settles from the newer load that won, and the next step needs no read of its own', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // Mark M: the undo is booked (250), its answer lost, and the reload fails offline.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    // Back online: the list reads (R_a), slowly.
    const ra = gate();
    server.hold.get = ra;
    for (const fn of windowListeners.online ?? []) fn();
    await until(() => server.reads.length === 1, 'R_a to be sent');
    // A newer load from elsewhere (a save) lands first: it started after M, and the state holds it.
    await P.loadPantry();
    ra.release();
    await drain();
    await drain();
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => quiet(server)() && server.log.length === 3, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150']);
    assert.equal(server.reads.length, 2, 'the batch is known: no third read');
  } finally {
    cleanup();
  }
});

test('#3339/1: the original PATCH fails while its keepalive resend landed: the batch is read, not turned back, and the next step counts from what landed', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const first = gate();
    server.hold.patch = first;
    P.setQuantityDebounceMsForTest(0);
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the PATCH to be sent');
    // The page goes: the resend lands (150), then the original dies with status 0.
    P.intents.get(BUTTER_ID).flush();
    await until(() => server.log.includes('patch 150 keepalive'), 'the resend to land');
    server.refuse.patch = 0;
    first.release();
    await until(() => server.reads.length === 1, 'the list to read the batch whose step may have landed');
    await until(quiet(server), 'everything to settle');
    await drain();
    assert.equal(butter().quantity, 150, 'the row shows what the resend wrote, not the 250 from before');
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 2 && quiet(server)(), 'the next step to settle');
    assert.deepEqual(server.log, ['patch 150 keepalive', 'patch 50'], 'two steps of 100 from 250');
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 5. the later edge cases of #3339 (7-12)
// --------------------------------------------------------

test('#3339/12: the retry after a 429 is no possible replay: the waiting step keeps its place and the list reads nothing', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    server.refuse.take = 429;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1, 'the refusal');
    // A step down while the dialog is still open, waiting for its debounce.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && quiet(server)(), 'the retry and the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'],
      'the rate limit answered before the route: the retry is the first take, and the step moves by it');
    assert.deepEqual(server.reads, [], 'nothing was open, nothing to read');
  } finally {
    cleanup();
  }
});

test('#3339/6: the retry of a take that was never booked is an ordinary take: the waiting step keeps its place', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // An open outcome (500), and nothing was booked.
    server.refuse.take = 500;
    P.openTakeModal(butter());
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 1 && server.reads.length === 1 && quiet(server)(), 'the refusal and its reload');
    await drain();
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => page.toasts.length === 2 && !P.intents.has(BUTTER_ID) && quiet(server)(), 'the retry and the step to settle');
    assert.equal(server.keys[0], server.keys.at(-1), 'the same key');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'], 'the step moves by the take instead of falling');
    assert.equal(server.reads.length, 1, 'the receipt is fresh: no second read of the list');
    assert.doesNotMatch(page.toasts[1].msg, /stepDropped/);
    assert.equal(butter().quantity, 120);
  } finally {
    cleanup();
  }
});

test('#3339/10: a step tapped after a reload that already holds the take is not moved by the take again', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // Take 30: booked at once (250 -> 220), its answer held.
    const answer = gate();
    server.holdAnswer.take = answer;
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    await until(() => server.log.length === 1, 'the take to be booked');
    // A reload from outside the queue (a save, the location manager) lands first: 220, the take included.
    await P.loadPantry();
    assert.equal(butter().quantity, 220);
    // One step down from the 220 shown: 120.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    answer.release();
    await until(() => quiet(server)() && server.log.length === 2, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'patch 120'], 'the take counts once (Codex on #3335: PATCH 90)');
  } finally {
    cleanup();
  }
});

test('#3339/8: a second tap after a load that did not settle the unknown batch keeps the base of the first', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    const undo = await take(page, '30');
    // The undo is booked (220 -> 250), its answer lost, and the reload fails offline: unknown, the row shows 220.
    server.lose.undo = true;
    server.offline = true;
    await undo();
    await drain();
    server.offline = false;
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 120);
    // A load from outside (a save) lands and does not settle: the state says 250, the row 120.
    await P.loadPantry();
    // A second step down: 20 shown, two steps of 100 from the 220 the first one counted from.
    P.adjustQuantity(butter(), -1, page.row);
    assert.equal(P.quantityOf(butter()), 20);
    await until(() => quiet(server)() && server.log.length === 3, 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 50'],
      'the step reads 250 and writes two steps below it, not 20');
  } finally {
    cleanup();
  }
});

test('#3339/10: a step waiting through a take and its undo is moved by both, each from where the last one left it', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    // One step of 100 down (250 -> 150) waits for its debounce.
    P.setQuantityDebounceMsForTest(200);
    P.adjustQuantity(butter(), -1, page.row);
    // A take of 30 lands (220) and moves the step to 120; its undo lands (250) and moves it back to 150.
    const undo = await take(page, '30');
    await undo();
    await until(() => server.log.length === 3 && quiet(server)(), 'the step to settle');
    assert.deepEqual(server.log, ['take -30 -> 220', 'undo +30 -> 250', 'patch 150'],
      'the step counts from the stock the undo left, not twice from the one before the take');
  } finally {
    cleanup();
  }
});

test('#3339/8: a step confirmed while a later tap replaced it counts once: a take between the two moves only the open step', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.setQuantityDebounceMsForTest(0);
    const first = gate();
    server.hold.patch = first;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the first step to be sent');
    const { panel, on } = takePanel({ '#pantry-take-amount': '30' });
    P.openTakeModal(butter());
    page.opened.at(-1).onSave(panel);
    on['#pantry-take-form submit']({ preventDefault() {} });
    P.adjustQuantity(butter(), -1, page.row);
    await drain();
    first.release();
    await until(() => server.log.length === 3 && quiet(server)(), 'all three writes');
    assert.deepEqual(server.log, ['patch 150', 'take -30 -> 120', 'patch 20'], '250 - 100 - 30 - 100');
  } finally {
    cleanup();
  }
});

// --------------------------------------------------------
// 6. optimistic concurrency for PATCH /pantry/:id (#3388)
// --------------------------------------------------------

test('#3388: a 409 conflict on a stepper PATCH updates the batch, re-reads as for an unknown stock, warns, and the next step counts from the fresh version', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.setQuantityDebounceMsForTest(0);
    // Another device took 30 and put 30 back (ABA: stock is 250 again, version is 3).
    server.version = 3;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.reads.length === 1 && quiet(server)(), 'the conflict and reload');
    await drain();
    assert.deepEqual(server.log, ['patch 150 (409)'], 'refused on stale expected_version');
    assert.equal(butter().quantity, 250);
    assert.equal(butter().version, 3);
    assert.equal(page.toasts.length, 1);
    assert.equal(page.toasts[0].type, 'warning');
    assert.equal(page.toasts[0].msg, 'pantry.stepDropped{"name":"Butter"}');
    // The next step uses the fresh version 3 and succeeds.
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.log.length === 2 && quiet(server)(), 'the next step');
    assert.deepEqual(server.log, ['patch 150 (409)', 'patch 150']);
    assert.equal(butter().quantity, 150);
    assert.equal(butter().version, 4);
  } finally {
    cleanup();
  }
});

test('#3388: a 409 conflict while a newer tap replaced the step drops the newer tap too and re-reads', async () => {
  const page = stage(250);
  const server = stubServer(250);
  try {
    P.setQuantityDebounceMsForTest(0);
    const held = gate();
    server.hold.patch = held;
    P.adjustQuantity(butter(), -1, page.row);
    await until(() => server.open === 1, 'the first PATCH to be sent');
    // Another device took 30 while the PATCH was in transit.
    server.quantity = 220;
    server.version = 2;
    // User taps again before the 409 arrives.
    P.adjustQuantity(butter(), -1, page.row);
    held.release();
    await until(() => server.reads.length === 1 && quiet(server)(), 'the conflict and reload');
    await drain();
    assert.deepEqual(server.log, ['patch 150 (409)'], 'the newer tap does not send against stale stock');
    assert.equal(butter().quantity, 220);
    assert.equal(butter().version, 2);
    assert.equal(page.toasts.length, 1);
    assert.equal(page.toasts[0].msg, 'pantry.stepDropped{"name":"Butter"}');
  } finally {
    cleanup();
  }
});

test('#3388: a late absolute PATCH arriving after its timeout behind a newer step or a take is refused with 409', async () => {
  for (const behind of ['step', 'take']) {
    const page = stage(250);
    const server = stubServer(250);
    WQ.setWriteTimeoutMsForTest(25);
    try {
      const lateA = gate();
      server.hold.patch = lateA;
      P.setQuantityDebounceMsForTest(0);
      P.adjustQuantity(butter(), -1, page.row);
      await until(() => server.open === 1 && !server.hold.patch, 'step A to be in transit');
      if (behind === 'step') {
        // Tap B replaces A; A times out, B writes 50 (v1 -> v2).
        P.adjustQuantity(butter(), -1, page.row);
        await until(() => server.log.includes('patch 50'), 'step B to land');
      } else {
        // A times out, then a take of 30 books (250 -> 220, v1 -> v2).
        await until(() => page.toasts.some((/** @type {any} */ toast) => toast.msg === 'common.errorTimeout'), 'step A to time out');
        await until(() => server.reads.length === 1, 'the reload after timeout');
        await take(page, '30');
      }
      const expectedQty = behind === 'step' ? 50 : 220;
      assert.equal(server.quantity, expectedQty);
      // Now the timed-out PATCH A finally reaches the server from the network buffer.
      lateA.release();
      await until(() => server.log.includes('patch 150 (409)'), 'late PATCH A to be refused');
      await drain();
      assert.equal(server.quantity, expectedQty, `late PATCH A must not overwrite ${behind}`);
      assert.equal(butter().quantity, expectedQty);
    } finally {
      WQ.setWriteTimeoutMsForTest(null);
      cleanup();
    }
  }
});

test('#3388/1: open predecessor: step A times out after tap B replaced it, then B fails without a timeout -> batch marked unknown and reloaded', async () => {
  for (const landed of [true, false]) {
    for (const status of [500, 429, 0]) {
      const page = stage(250);
      const server = stubServer(250);
      WQ.setWriteTimeoutMsForTest(25);
      try {
        P.setQuantityDebounceMsForTest(0);
        if (landed) {
          server.holdAnswer.patch = gate();
        } else {
          server.hold.patch = gate();
        }
        P.adjustQuantity(butter(), -1, page.row);
        await until(() => server.open === 1, 'step A to be sent');
        // Tap B replaces A; once A times out, hold B and fail it without a timeout.
        const holdB = gate();
        P.adjustQuantity(butter(), -1, page.row);
        server.hold.patch = holdB;
        await until(() => server.open === 2 && !server.hold.patch, 'step B to start after A timed out');
        server.refuse.patch = status;
        holdB.release();
        await until(() => server.reads.length === 1 && P.intents.size === 0, 'the reload after B failed');
        await drain();
        assert.equal(butter().quantity, landed ? 150 : 250,
          `landed=${landed}, status=${status}: the row shows the real server stock`);
      } finally {
        WQ.setWriteTimeoutMsForTest(null);
        cleanup();
      }
    }
  }
});
