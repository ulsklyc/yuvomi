/**
 * Module: Service Worker - tap on a push message (#3817)
 * Purpose: The worker used to load the address into the open window, which threw away
 *          a form there without a question. It now hands the address to the window and
 *          loads it only when the window does not answer.
 * Run: node --test test/test-sw-notification-click.js
 *
 * sw.js runs in a node:vm sandbox as in test-sw-network-first.js, and THE CLOCK BELONGS
 * TO THE TEST: `setTimeout` of the sandbox only stores the deadline.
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
  /** @type {any} */
  const sandbox = {
    self: {
      addEventListener: (/** @type {string} */ type, /** @type {any} */ fn) => { handlers[type] = fn; },
      location: { origin: 'https://app.test' },
      registration: {},
    },
    clients: {
      matchAll: async () => windows,
      openWindow: async (/** @type {string} */ url) => { opened.push(url); },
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

/** @param {{ answers: boolean, takesOver?: boolean, gone?: boolean }} options */
function makeWindow({ answers, takesOver = true, gone = false }) {
  const win = {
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

test('a window that does not answer by the deadline keeps what it has; a new window opens (#3834)', async () => {
  const win = makeWindow({ answers: false });
  const sw = loadSw({ windows: [win] });
  const tap = sw.tap('/tasks');
  await settle();
  assert.deepEqual(win.loaded, []);
  sw.passDeadline();
  await tap.done;
  assert.deepEqual(win.loaded, [], 'a load would throw away an unsaved form a frozen tab had no time to ask about');
  assert.deepEqual(sw.opened, ['/tasks']);
});

test('a window with nobody signed in says so, and is loaded without the wait', async () => {
  const win = makeWindow({ answers: true, takesOver: false });
  const sw = loadSw({ windows: [win] });
  await sw.tap('/tasks').done;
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
  assert.deepEqual(sw.opened, ['/tasks']);
});

test('without an open window a new one opens', async () => {
  const sw = loadSw({ windows: [] });
  await sw.tap('/tasks').done;
  assert.deepEqual(sw.opened, ['/tasks']);
});
