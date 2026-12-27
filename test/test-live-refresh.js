/**
 * Test: public/utils/live-refresh.ts (#2994)
 * Purpose: when a page loads again after a change number went up - and when it
 *        waits: the person is busy, the load failed, the tab is hidden, or the
 *        change was the page's own.
 * Run: node --test test/test-live-refresh.js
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

/**
 * One task row of the list, as far as keepPlace() asks: the check comes first, the
 * grip carries no data of its own.
 * @param {Array<{ tag: string, attrs: Record<string, string> }>} controls
 */
function taskRow(controls) {
  const row = { attributes: [{ name: 'data-id', value: '5' }] };
  const buttons = controls.map(({ tag, attrs }) => ({
    localName: tag,
    attributes: Object.entries(attrs).map(([name, value]) => ({ name, value })),
    classList: (attrs.class ?? '').split(' ').filter(Boolean),
    parentElement: { closest: () => row },
    isConnected: false,
    focused: false,
    focus() { this.focused = true; },
  }));
  /** Only the kind of selector nameOf() writes: `[row] tag[attr="x"].class`. */
  const matches = (/** @type {any} */ el, /** @type {string} */ selector) => {
    const own = selector.slice(selector.lastIndexOf(' ') + 1);
    return own.startsWith(el.localName)
      && [...own.matchAll(/\[([\w-]+)="([^"]*)"\]/g)].every(([, name, value]) => attrsOf(el)[name] === value)
      && [...own.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].every(([, name]) => el.classList.includes(name));
  };
  const attrsOf = (/** @type {any} */ el) => Object.fromEntries(el.attributes.map((/** @type {any} */ a) => [a.name, a.value]));
  return { buttons, find: (/** @type {string} */ selector) => buttons.find((el) => matches(el, selector)) ?? null };
}

test('a redraw gives the focus back to the same control, not to the check of the row', async (t) => {
  const g = /** @type {any} */ (globalThis);
  const before = { document: g.document, CSS: g.CSS };
  t.after(() => {
    for (const [name, value] of Object.entries(before)) { if (value === undefined) delete g[name]; else g[name] = value; }
  });
  const { keepPlace } = await import('../public/utils/keep-place.ts');
  g.CSS = { escape: String };
  /** @type {Array<{ tag: string, attrs: Record<string, string> }>} */
  const controls = [
    { tag: 'button', attrs: { class: 'task-status-btn check-ring', 'data-action': 'toggle-status', 'data-id': '5' } },
    { tag: 'button', attrs: { class: 'row-action list-row__drag' } },
    { tag: 'button', attrs: {} },
  ];
  const focusAfter = async (/** @type {number} */ index) => {
    const old = taskRow(controls);
    const drawn = taskRow(controls);
    g.document = { activeElement: old.buttons[index] };
    const root = /** @type {any} */ ({
      parentElement: null, scrollTop: 0, scrollLeft: 0, contains: () => true,
      querySelectorAll: () => [], querySelector: drawn.find,
    });
    await keepPlace(root, () => { g.document.activeElement = null; });
    return drawn.buttons.findIndex((el) => el.focused);
  };
  assert.equal(await focusAfter(0), 0, 'the check itself');
  assert.equal(await focusAfter(1), 1, 'the grip: Space on the check would complete the task');
  assert.equal(await focusAfter(2), -1, 'a control without a name gets no focus rather than the wrong one');
});
