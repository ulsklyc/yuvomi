/**
 * Tests: the write queue of a pantry batch as a state machine (#3339)
 * Modul: /public/pages/pantry/write-queue.ts
 *
 * The module holds no DOM; its transitions are driven here directly, with
 * gates instead of sleeps. What a transition means on the page (the row, the
 * filters, a toast) is test:pantry-take, through the page.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-write-queue.js
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const Q = await import('../public/pages/pantry/write-queue.ts');
const { intents, unknownStock } = await import('../public/pages/pantry/state.ts');

const ID = 7;

/** @returns {{ promise: Promise<void>, release: () => void }} */
function gate() {
  /** @type {() => void} */
  let release = () => {};
  const promise = new Promise((resolve) => { release = () => resolve(undefined); });
  return { promise, release };
}

/** One macrotask turn: every promise chain already started has run to its end. */
const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  Q.resetWriteQueuesForTest();
  intents.clear();
  unknownStock.clear();
});

test('a batch with nothing queued is known', () => {
  assert.equal(Q.phaseOf(ID), 'known');
  assert.equal(Q.hasQueuedWrite(ID), false);
  assert.equal(Q.runningWrite(ID), null);
  assert.equal(Q.writesBehind(ID), 0);
});

test('a waiting step intent is step-waiting, its write in flight is write-in-flight, and the batch is known again after it', async () => {
  intents.set(ID, /** @type {any} */ ({ quantity: 3, seq: 1 }));
  assert.equal(Q.phaseOf(ID), 'step-waiting');

  const held = gate();
  const running = { kind: /** @type {const} */ ('step'), seq: 1, quantity: 3 };
  const done = Q.queueWrite(ID, async () => { await held.promise; return 'ok'; }, running);
  await drain();
  assert.equal(Q.phaseOf(ID), 'write-in-flight');
  assert.deepEqual(Q.runningWrite(ID), running);
  assert.equal(Q.writesBehind(ID), 0);

  held.release();
  assert.equal(await done, 'ok');
  intents.delete(ID);
  await drain();
  assert.equal(Q.phaseOf(ID), 'known');
  assert.equal(Q.hasQueuedWrite(ID), false);
});

test('writes of one batch run one after another, in the order they were queued; another batch does not wait', async () => {
  /** @type {string[]} */
  const order = [];
  const first = gate();
  const a = Q.queueWrite(ID, async () => { order.push('take start'); await first.promise; order.push('take end'); }, { kind: 'take' });
  const b = Q.queueWrite(ID, async () => { order.push('undo'); }, { kind: 'undo' });
  const other = Q.queueWrite(ID + 1, async () => { order.push('other batch'); }, { kind: 'step' });
  await other;
  await drain();
  assert.deepEqual(order, ['take start', 'other batch'], 'the undo waits for the take, the other batch does not');
  assert.equal(Q.runningWrite(ID)?.kind, 'take');
  assert.equal(Q.writesBehind(ID), 1, 'the undo waits behind the take');

  first.release();
  await Promise.all([a, b]);
  assert.deepEqual(order, ['take start', 'other batch', 'take end', 'undo']);
});

test('a failed write does not stop the next one of the batch', async () => {
  const failed = Q.queueWrite(ID, async () => { throw new Error('refused'); }, { kind: 'take' });
  const next = Q.queueWrite(ID, async () => 'next', { kind: 'step' });
  await assert.rejects(failed, /refused/);
  assert.equal(await next, 'next');
  await drain();
  assert.equal(Q.hasQueuedWrite(ID), false);
});

test('an unknown stock wins over everything else the batch has going', async () => {
  intents.set(ID, /** @type {any} */ ({ quantity: 3, seq: 1 }));
  const held = gate();
  const run = Q.queueWrite(ID, async () => { await held.promise; }, { kind: 'undo' });
  await drain();
  unknownStock.set(ID, 0);
  assert.equal(Q.phaseOf(ID), 'stock-unknown');
  held.release();
  await run;
});

test('a write sent alongside runs at once, counts as nothing waiting behind, and the next queued write waits for it too', async () => {
  /** @type {string[]} */
  const order = [];
  const step = gate();
  const resend = gate();
  const first = Q.queueWrite(ID, async () => { await step.promise; order.push('step'); }, { kind: 'step', seq: 1, quantity: 3 });
  await drain();
  Q.sendAlongside(ID, async () => { order.push('resend start'); await resend.promise; order.push('resend end'); });
  assert.deepEqual(order, ['resend start'], 'beside the step, not behind it');
  assert.equal(Q.writesBehind(ID), 0);
  const later = Q.queueWrite(ID, async () => { order.push('take'); }, { kind: 'take' });
  step.release();
  await first;
  await drain();
  assert.deepEqual(order, ['resend start', 'step'], 'the take waits for the resend as well');
  resend.release();
  await later;
  assert.deepEqual(order, ['resend start', 'step', 'resend end', 'take']);
  await drain();
  assert.equal(Q.hasQueuedWrite(ID), false);
});

test('a write sent alongside a batch with nothing on its way is not sent', async () => {
  let sent = false;
  Q.sendAlongside(ID, async () => { sent = true; });
  assert.equal(sent, false);
  assert.equal(Q.hasQueuedWrite(ID), false);
});

test('a write that never settles is aborted after the timeout, ends as an open outcome, and frees its batch', async () => {
  Q.setWriteTimeoutMsForTest(10);
  try {
    /** @type {AbortSignal | null} */
    let seen = null;
    const hanging = Q.queueWrite(ID, (/** @type {AbortSignal} */ signal) => { seen = signal; return new Promise(() => {}); }, { kind: 'take' });
    const next = Q.queueWrite(ID, async () => 'next', { kind: 'undo' });
    const err = await hanging.catch((/** @type {unknown} */ e) => e);
    assert.equal(Q.writeTimedOut(err), true);
    assert.equal(/** @type {any} */ (err).status, 408, 'an open outcome for every caller that reads the status');
    assert.equal(/** @type {any} */ (seen)?.aborted, true, 'the request is aborted');
    assert.equal(await next, 'next', 'the batch writes again, although the hanging request never settled');
  } finally {
    Q.setWriteTimeoutMsForTest(null);
  }
});

test('a write that settles in time is not aborted, and other errors are no timeout', async () => {
  Q.setWriteTimeoutMsForTest(50);
  try {
    /** @type {AbortSignal | null} */
    let seen = null;
    assert.equal(await Q.queueWrite(ID, async (/** @type {AbortSignal} */ signal) => { seen = signal; return 'ok'; }), 'ok');
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(/** @type {any} */ (seen)?.aborted, false, 'the timer ends with the write');
    const err = await Q.queueWrite(ID, async () => { throw Object.assign(new Error('x'), { status: 0 }); }).catch((/** @type {unknown} */ e) => e);
    assert.equal(Q.writeTimedOut(err), false);
  } finally {
    Q.setWriteTimeoutMsForTest(null);
  }
});

test('a write sent alongside that never settles is aborted after the timeout as well, ends as an open outcome, and frees its batch', async () => {
  Q.setWriteTimeoutMsForTest(20);
  try {
    const step = gate();
    const first = Q.queueWrite(ID, async () => { await step.promise; }, { kind: 'step', seq: 1, quantity: 3 });
    await drain();
    /** @type {AbortSignal | null} */
    let seen = null;
    const resend = Q.sendAlongside(ID, (/** @type {AbortSignal} */ signal) => { seen = signal; return new Promise(() => {}); });
    step.release();
    await first;
    const next = Q.queueWrite(ID, async () => 'next', { kind: 'take' });
    const err = await /** @type {Promise<unknown>} */ (resend).catch((/** @type {unknown} */ e) => e);
    assert.equal(Q.writeTimedOut(err), true, 'given up like a queued write: an open outcome');
    assert.equal(/** @type {any} */ (seen)?.aborted, true, 'the resend is aborted');
    assert.equal(await next, 'next', 'the batch writes again, although the resend never settled');
  } finally {
    Q.setWriteTimeoutMsForTest(null);
  }
});
