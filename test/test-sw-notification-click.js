/**
 * Module: Service Worker - tap on a push message (#3817)
 * Purpose: The worker used to load the address into the open window, which threw away
 *          a form there without a question. It now hands the address to the window and
 *          loads it itself only when the window SAYS nobody is signed in there; a window
 *          that stays silent is brought to the front and left alone, and one that closed
 *          in the meantime gives the tap on to another window or a new one (#3834).
 * Run: node --test test/test-sw-notification-click.js
 *
 * sw.js runs in a node:vm sandbox as in test-sw-network-first.js, and THE CLOCK BELONGS
 * TO THE TEST: `setTimeout` of the sandbox only stores the deadline.
 *
 * `clients` grants at most ONE window-interaction-consuming call per tap, as Chromium does:
 * focus() spends it, and a later openWindow() in the same tap is refused with the same
 * InvalidAccessError a real browser throws (#4054 review) - a stand-in that allowed any
 * number of calls could not see a fix that calls openWindow() after focus() by mistake.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { renderServiceWorker } from '../scripts/build/service-worker.ts';
import { readFileSync } from './read-source.js';

const SRC = renderServiceWorker(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
  precache: ['/'],
  locales: [],
  release: '0.0.0',
  revision: 'sw-notification-click-test',
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** @param {{ windows: any[] }} options */
function loadSw({ windows }) {
  /** @type {Record<string, (event: any) => void>} */
  const handlers = {};
  /** @type {Array<() => void>} */
  const deadlines = [];
  /** @type {string[]} */
  const opened = [];
  // A real notification tap grants exactly one window-interaction-consuming call; focus()
  // spends it, and openWindow() after that is refused (#4054 review).
  let interactionUsed = false;
  /** @type {any} */
  const sandbox = {
    self: {
      addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { handlers[type] = fn; },
      location: { origin: 'https://app.test' },
      registration: {},
    },
    clients: {
      matchAll: async () => windows.map((win) => {
        const focus = win.focus.bind(win);
        win.focus = () => {
          if (interactionUsed) throw new DOMException('Not allowed to focus a window.', 'InvalidAccessError');
          interactionUsed = true;
          focus();
        };
        return win;
      }),
      get: async (/** @type {string} */ id) => windows.find((win) => win.id === id && !win.gone),
      openWindow: async (/** @type {string} */ url) => {
        if (interactionUsed) throw new DOMException('Not allowed to open a window.', 'InvalidAccessError');
        interactionUsed = true;
        opened.push(url);
      },
    },
    caches: {},
    console,
    URL,
    MessageChannel,
    setTimeout: (/** @type {() => void} */ fn) => deadlines.push(fn),
    clearTimeout: (/** @type {number} */ id) => { deadlines[id - 1] = () => {}; },
  };
  sandbox.globalThis = sandbox;
  runInContext(SRC, createContext(sandbox));

  return {
    opened,
    passDeadline: () => deadlines.forEach((fn) => fn()),
    /** @param {string} url */
    tap(url) {
      const result = { closed: false, done: Promise.resolve() };
      handlers.notificationclick({
        notification: { data: { url }, close: () => { result.closed = true; } },
        waitUntil: (/** @type {Promise<void>} */ work) => { result.done = work; },
      });
      return result;
    },
  };
}

let lastId = 0;

/** @param {{ answers: boolean, takesOver?: boolean, gone?: boolean }} options `gone`: closed during the wait */
function makeWindow({ answers, takesOver = true, gone = false }) {
  const win = {
    id: `window-${lastId += 1}`,
    gone,
    focused: 0,
    /** @type {any[]} */
    messages: [],
    /** @type {string[]} */
    loaded: [],
    focus() { win.focused += 1; },
    async navigate(/** @type {string} */ url) {
      if (gone) throw new TypeError('the window is closed');
      win.loaded.push(url);
    },
    postMessage(/** @type {any} */ data, /** @type {MessagePort[]} */ [port]) {
      win.messages.push({ ...data });
      if (answers) port.postMessage({ ok: takesOver });
      port.close();
    },
  };
  return win;
}

test('an open window gets the address and is not loaded again', async () => {
  const win = makeWindow({ answers: true });
  const sw = loadSw({ windows: [win] });
  const tap = sw.tap('/calendar');
  await tap.done;
  sw.passDeadline();
  assert.equal(tap.closed, true);
  assert.equal(win.focused, 1);
  assert.deepEqual(win.messages, [{ type: 'OPEN_PAGE', url: '/calendar' }]);
  assert.deepEqual(win.loaded, [], 'a load would throw away what is typed there');
  assert.deepEqual(sw.opened, []);
});

test('a window that does not answer by the deadline is left focused, not loaded or replaced (#3834)', async () => {
  const win = makeWindow({ answers: false });
  const sw = loadSw({ windows: [win] });
  const tap = sw.tap('/tasks');
  await settle();
  assert.deepEqual(win.loaded, []);
  assert.equal(win.focused, 0, 'focus() spends the tap, so it waits until the window is known to be there');
  sw.passDeadline();
  await tap.done;
  assert.equal(win.focused, 1);
  assert.deepEqual(win.messages, [{ type: 'OPEN_PAGE', url: '/tasks' }]);
  assert.deepEqual(win.loaded, [], 'a load would throw away an unsaved form a frozen tab had no time to ask about');
  // Not openWindow() either: the queued OPEN_PAGE message is what the window
  // answers itself once it wakes up (answerPushTaps() in public/reminders.ts).
  assert.deepEqual(sw.opened, []);
});

test('a window with nobody signed in says so, and is loaded without the wait', async () => {
  const win = makeWindow({ answers: true, takesOver: false });
  const sw = loadSw({ windows: [win] });
  await sw.tap('/tasks').done;
  assert.equal(win.focused, 1);
  assert.deepEqual(win.loaded, ['/tasks'], 'the deadline never passed in this case');
  assert.deepEqual(sw.opened, []);
});

test('a window closed during the wait does not swallow the tap', async () => {
  const win = makeWindow({ answers: false, gone: true });
  const sw = loadSw({ windows: [win] });
  const tap = sw.tap('/tasks');
  await settle();
  sw.passDeadline();
  await tap.done;
  assert.equal(win.focused, 0);
  assert.deepEqual(sw.opened, ['/tasks']);
});

test('a window closed during the wait gives the tap on to the next open one', async () => {
  const closed = makeWindow({ answers: false, gone: true });
  const open = makeWindow({ answers: true });
  const sw = loadSw({ windows: [closed, open] });
  const tap = sw.tap('/tasks');
  await settle();
  sw.passDeadline();
  await tap.done;
  assert.deepEqual(open.messages, [{ type: 'OPEN_PAGE', url: '/tasks' }]);
  assert.equal(open.focused, 1);
  assert.deepEqual(sw.opened, []);
});

test('without an open window a new one opens', async () => {
  const sw = loadSw({ windows: [] });
  await sw.tap('/tasks').done;
  assert.deepEqual(sw.opened, ['/tasks']);
});
