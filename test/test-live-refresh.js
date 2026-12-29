/**
 * Test: public/utils/live-refresh.ts (#2994)
 * Purpose: when a page loads again after a change number went up - and when it
 *        waits: the person is busy, the load failed, the tab is hidden, or the
 *        change was the page's own.
 * Run: npm run test:live-refresh (loader: live-refresh.ts reaches the toasts through undo-delete.ts)
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window = /** @type {any} */ (new EventTarget());
const { startLiveRefresh } = await import('../public/utils/live-refresh.ts');

/** Lets the promises of a poll and a load run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function advance(/** @type {number} */ ms) {
  for (let left = ms; left > 0; left -= 1000) {
    mock.timers.tick(Math.min(1000, left));
    await settle();
  }
}

/**
 * @param {import('node:test').TestContext} t
 * @param {Partial<Parameters<typeof startLiveRefresh>[0]>} [options]
 */
async function start(t, { areas = ['tasks'], ...options } = {}) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const controller = new AbortController();
  t.after(() => { controller.abort(); mock.timers.reset(); });
  const state = { tasks: 1, calendar: 1, busy: false, hidden: false, fail: false, loads: 0, polls: 0, down: false };
  startLiveRefresh({
    areas,
    signal: controller.signal,
    fetchVersions: async () => {
      state.polls += 1;
      if (state.down) throw new Error('offline');
      return [{ area: 'calendar', version: state.calendar }, { area: 'tasks', version: state.tasks }];
    },
    refresh: async () => { state.loads += 1; if (state.fail) throw new Error('offline'); },
    isBusy: () => state.busy,
    isHidden: () => state.hidden,
    ...options,
  });
  await settle();
  return { state, controller };
}

test('a change shows within ten seconds, and once', async (t) => {
  const { state } = await start(t);
  state.tasks = 2;
  await advance(10_000);
  assert.equal(state.loads, 1);
  await advance(30_000);
  assert.equal(state.loads, 1);
});

test('a page loads only for its own areas', async (t) => {
  const { state } = await start(t, { areas: ['tasks'] });
  state.calendar = 2;
  await advance(10_000);
  assert.equal(state.loads, 0);
});

test('two areas that moved together cost one load', async (t) => {
  const { state } = await start(t, { areas: ['tasks', 'calendar'] });
  state.calendar = 2;
  state.tasks = 2;
  await advance(10_000);
  assert.equal(state.loads, 1);
});

test('while the person is busy nothing is loaded; right after, it is', async (t) => {
  const { state } = await start(t);
  state.busy = true;
  state.tasks = 2;
  await advance(25_000);
  assert.equal(state.loads, 0);
  const asked = state.polls;
  state.busy = false;
  await advance(1000);
  assert.equal(state.loads, 1);
  assert.equal(state.polls, asked, 'waiting for the person asks the server nothing extra');
});

test('a failed load is tried again, ten seconds apart', async (t) => {
  const { state } = await start(t);
  state.fail = true;
  state.tasks = 2;
  await advance(30_000);
  assert.ok(state.loads >= 2 && state.loads <= 3, `${state.loads} tries in 30 s`);
  state.fail = false;
  await advance(10_000);
  const done = state.loads;
  await advance(30_000);
  assert.equal(state.loads, done);
});

test('a load that answers false counts as failed', async (t) => {
  let tries = 0;
  const { state } = await start(t, { refresh: async () => { tries += 1; return tries > 1; } });
  state.tasks = 2;
  await advance(25_000);
  assert.equal(tries, 2);
});

test('a server that does not answer is asked no more often', async (t) => {
  const { state } = await start(t);
  state.down = true;
  const before = state.polls;
  await advance(60_000);
  assert.equal(state.polls - before, 6);
});

test('a hidden page neither asks nor loads', async (t) => {
  const { state } = await start(t);
  state.busy = true;
  state.tasks = 2;
  await advance(10_000);
  state.busy = false;
  state.hidden = true;
  const asked = state.polls;
  await advance(60_000);
  assert.equal(state.polls, asked);
  assert.equal(state.loads, 0);
  state.hidden = false;
  await advance(1000);
  assert.equal(state.loads, 1);
});

test('the receipt of an own write spares the second load', async (t) => {
  const { state } = await start(t);
  state.tasks = 4;
  window.dispatchEvent(new CustomEvent('yuvomi:write', { detail: { path: '/tasks/1/status', receipt: 'tasks:1:4' } }));
  await advance(20_000);
  assert.equal(state.loads, 0);
});

test('an own write during a load makes its answer too old to draw, and the page loads again', async (t) => {
  let answer = () => {};
  /** @type {boolean[]} */
  const drawn = [];
  const { state } = await start(t, {
    refresh: async (interrupted) => {
      await new Promise((resolve) => { answer = () => resolve(undefined); });
      drawn.push(!interrupted());
      return drawn.at(-1);
    },
  });
  state.tasks = 2;
  await advance(10_000);
  state.tasks = 3;
  window.dispatchEvent(new CustomEvent('yuvomi:write', { detail: { path: '/tasks/reorder', receipt: 'tasks:2:3' } }));
  answer();
  await settle();
  assert.deepEqual(drawn, [false], 'the answer from before the write is not drawn');
  await advance(10_000);
  answer();
  await settle();
  assert.deepEqual(drawn, [false, true]);
  await advance(30_000);
  assert.equal(drawn.length, 2);
});

test('a receipt that does not start where the page stands does not hide the other change', async (t) => {
  const { state } = await start(t);
  state.tasks = 5;
  window.dispatchEvent(new CustomEvent('yuvomi:write', { detail: { path: '/tasks', receipt: 'tasks:3:5' } }));
  await advance(10_000);
  assert.equal(state.loads, 1);
});

test('leaving the page ends the polling and any waiting load', async (t) => {
  const { state, controller } = await start(t);
  state.busy = true;
  state.tasks = 2;
  await advance(10_000);
  controller.abort();
  state.busy = false;
  const asked = state.polls;
  await advance(60_000);
  assert.equal(state.polls, asked);
  assert.equal(state.loads, 0);
});

test('when the first question failed, the first answer loads the page once: a change in between may be missing (#3936)', async (t) => {
  let down = true;
  const { state } = await start(t, { fetchVersions: async () => {
    if (down) throw new Error('offline');
    return [{ area: 'tasks', version: 7 }];
  } });
  await advance(10_000);
  assert.equal(state.loads, 0, 'nothing is loaded while the server does not answer');
  down = false;
  await advance(10_000);
  assert.equal(state.loads, 1);
  await advance(30_000);
  assert.equal(state.loads, 1, 'and only once');
});

test('a server that is down later does not load the page for nothing (#3936)', async (t) => {
  const { state } = await start(t);
  state.down = true;
  await advance(20_000);
  state.down = false;
  await advance(30_000);
  assert.equal(state.loads, 0);
});

/** keepPlace() in a tree of test/fake-dom.js, whose size and overflow a case sets. */
async function withPage(/** @type {string} */ markup, /** @type {(page: { doc: any, root: any, draw: (html: string) => void }) => Promise<void>} */ fn) {
  const { FakeDocument } = await import('./fake-dom.js');
  const g = /** @type {any} */ (globalThis);
  const before = { document: g.document, CSS: g.CSS };
  const doc = /** @type {any} */ (new FakeDocument());
  // Whatever has an id is a box of 100 px with 1000 px in it.
  doc.rectOf = (/** @type {any} */ el) => (el.id ? { left: 0, top: 0, width: 100, height: 100, scrollHeight: 1000 } : null);
  g.document = doc;
  g.CSS = { escape: (/** @type {string} */ v) => v };
  doc.body.insertAdjacentHTML('beforeend', '<div class="page"></div>');
  const root = doc.querySelector('.page');
  const draw = (/** @type {string} */ html) => { root.replaceChildren(); root.insertAdjacentHTML('beforeend', html); };
  draw(markup);
  try { await fn({ doc, root, draw }); } finally {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete g[name]; else g[name] = value;
  }
}

test('a place scrolled to the very top stays there, although the redraw scrolls on its own (#3937)', async () => {
  const { keepPlace } = await import('../public/utils/keep-place.ts');
  const grid = '<div id="day-scroll" class="grid"><p>00:00</p></div>';
  await withPage(grid, async ({ root, draw }) => {
    for (const top of [0, 40]) {
      root.querySelector('#day-scroll').scrollTop = top;
      await keepPlace(root, () => { draw(grid); root.querySelector('#day-scroll').scrollTop = 480; });
      assert.equal(root.querySelector('#day-scroll').scrollTop, top);
    }
    await keepPlace(root, () => { draw(`${grid}<div id="new"></div>`); root.querySelector('#new').scrollTop = 90; });
    assert.equal(root.querySelector('#new').scrollTop, 90, 'what was not there before keeps the place the page gave it');
  });
});
