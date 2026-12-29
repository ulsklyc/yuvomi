/**
 * Test: larger text per member (#2886)
 * Purpose: `large_text` is a personal preference (only the member who sets it gets it), and the
 *          device keeps a copy so the first picture already has the size: utils/large-text.ts
 *          writes it, the classic theme-init.js reads it before any module runs.
 * Run: npm run test:large-text
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import vm from 'node:vm';
import { createPreferencesApp, PREFERENCES_PREFIX } from './preferences-app.js';
import { DESKTOP, PHONE, elementOf, parseHtml, sheet } from './css-cascade.js';
import { readFileSync } from './read-source.js';

const actor = { userId: 1, role: 'member' };
const app = await createPreferencesApp({
  mount: ['preferences'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = actor.userId;
    req.authRole = actor.role;
    next();
  },
});
const server = http.createServer(app);
await new Promise((/** @type {(value?: unknown) => void} */ r) => server.listen(0, '127.0.0.1', () => r()));
const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}${PREFERENCES_PREFIX}`;
test.after(() => server.close());
test.afterEach(() => { actor.userId = 1; });

/** @param {string} method @param {unknown} [body] @returns {Promise<{ status: number, json: any }>} */
async function call(method, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

test('large_text is off by default and belongs to the member who sets it', async () => {
  assert.equal((await call('GET')).json.data.large_text, false);
  assert.equal((await call('PUT', { large_text: true })).json.data.large_text, true);
  assert.equal((await call('GET')).json.data.large_text, true);
  actor.userId = 2;
  assert.equal((await call('GET')).json.data.large_text, false);
});

test('large_text takes a boolean only', async () => {
  for (const value of ['1', 1, null, {}]) {
    const { status } = await call('PUT', { large_text: value });
    assert.equal(status, 400, JSON.stringify(value));
  }
  assert.equal((await call('GET')).json.data.large_text, true);
});

/** A document element and a localStorage, as far as the two writers use them. */
function device(stored = {}) {
  const attributes = new Set();
  const values = new Map(Object.entries(stored));
  return {
    attributes,
    values,
    documentElement: {
      setAttribute: (/** @type {string} */ n) => attributes.add(n),
      removeAttribute: (/** @type {string} */ n) => attributes.delete(n),
      toggleAttribute: (/** @type {string} */ n, /** @type {boolean} */ on) => (on ? attributes.add(n) : attributes.delete(n)),
      hasAttribute: (/** @type {string} */ n) => attributes.has(n),
      getAttribute: () => null,
    },
    localStorage: {
      getItem: (/** @type {string} */ k) => values.get(k) ?? null,
      setItem: (/** @type {string} */ k, /** @type {string} */ v) => values.set(k, String(v)),
      removeItem: (/** @type {string} */ k) => values.delete(k),
      key: () => null,
      length: 0,
    },
  };
}

/**
 * Runs the classic head script on a device, the way the browser does before any stylesheet.
 * @param {ReturnType<typeof device>} dev
 * @param {string} [pathname]
 * @param {unknown[]} [metas] the theme-color metas of the page
 */
function firstPaint(dev, pathname = '/tasks', metas = []) {
  vm.runInNewContext(readFileSync(new URL('../public/theme-init.js', import.meta.url), 'utf8'), {
    document: { documentElement: dev.documentElement, querySelectorAll: () => metas, querySelector: () => null },
    localStorage: dev.localStorage,
    sessionStorage: device().localStorage,
    location: { pathname },
  });
}

test('the device copy decides the size before the first paint, offline too', async () => {
  const dev = device();
  Object.assign(globalThis, { document: dev, localStorage: dev.localStorage });
  const { applyStoredLargeText, applyLargeText } = await import('../public/utils/large-text.ts');

  applyStoredLargeText({ data: { large_text: true } });
  assert.ok(dev.attributes.has('data-large-text'));

  const reload = device(Object.fromEntries(dev.values));
  firstPaint(reload);
  assert.ok(reload.attributes.has('data-large-text'), 'a reload starts large');

  const login = device(Object.fromEntries(dev.values));
  firstPaint(login, '/login');
  assert.ok(!login.attributes.has('data-large-text'), '/login opens at the default size despite a stale device copy (#4013)');

  // Every page before signing in, taken from the routes themselves.
  const { ROUTES } = await import('../public/shell/router/routes.ts');
  const open = ROUTES.filter((/** @type {any} */ route) => !route.requiresAuth).map((/** @type {any} */ route) => route.path);
  assert.ok(open.length >= 5, String(open));
  for (const path of open) {
    const page = device(Object.fromEntries(dev.values));
    firstPaint(page, path);
    assert.ok(!page.attributes.has('data-large-text'), `${path} opens at the default size (#4013)`);
  }

  // The offline snapshot of /preferences does not carry the field: the device copy stands.
  applyStoredLargeText({ offlineSnapshot: true, data: {} });
  assert.ok(dev.attributes.has('data-large-text'));

  // Session end, and an answer without the field (the next account, a paired display).
  applyLargeText(false);
  assert.equal(dev.values.size, 0, 'nothing of the previous person stays on the device');
  const next = device(Object.fromEntries(dev.values));
  firstPaint(next);
  assert.ok(!next.attributes.has('data-large-text'));

  applyLargeText(true);
  applyStoredLargeText({ data: {} });
  assert.ok(!dev.attributes.has('data-large-text'));
});

test('an answer that arrives late does not bring a size back', async () => {
  const dev = device();
  Object.assign(globalThis, { document: dev, localStorage: dev.localStorage });
  const { applyLargeText, largeTextMark, applyFetchedLargeText, saveLargeText, forgetLargeText } = await import('../public/utils/large-text.ts');
  const big = () => dev.attributes.has('data-large-text');
  const held = () => Promise.withResolvers();

  // The session ends while the save is on its way: the next person stays at the default.
  const first = held();
  const saving = saveLargeText(true, () => first.promise);
  forgetLargeText();
  first.resolve(undefined);
  await saving;
  assert.ok(!big(), 'a save answered after sign-out applies nothing');
  assert.equal(dev.values.size, 0);

  // A read that started before the newer choice.
  const mark = largeTextMark();
  await saveLargeText(true, async () => {});
  applyFetchedLargeText(false, mark);
  assert.ok(big(), 'an older read does not undo the save');

  // A read with nothing in between applies, one without the field leaves things alone.
  applyFetchedLargeText(false, largeTextMark());
  assert.ok(!big());
  applyFetchedLargeText(undefined, largeTextMark());
  assert.ok(!big());

  // A read that starts while the save is on its way may still hold the state from before the write.
  applyLargeText(false);
  const slow = held();
  const savingSlow = saveLargeText(true, () => slow.promise);
  const during = largeTextMark();
  slow.resolve(undefined);
  await savingSlow;
  applyFetchedLargeText(false, during);
  assert.ok(big(), 'a read from during the save does not undo it');
  assert.equal(dev.values.size, 1, 'and the device copy stays');

  // The same for the session's own read of /preferences (a reconnect after offline).
  const { applyStoredLargeText } = await import('../public/utils/large-text.ts');
  const early = largeTextMark();
  await saveLargeText(true, async () => {});
  applyStoredLargeText({ data: { large_text: false } }, early);
  assert.ok(big(), 'a start answer older than the save does not undo it');
  applyStoredLargeText({ data: {} }, largeTextMark());
  assert.ok(!big());

  // A refused save changes nothing.
  await assert.rejects(saveLargeText(true, async () => { throw new Error('no'); }));
  assert.ok(!big());
});

test('a save in flight wins over a cached preferences answer and notifies on settle (#4013)', async () => {
  const dev = device();
  Object.assign(globalThis, { document: dev, localStorage: dev.localStorage });
  const mod = await import('../public/utils/large-text.ts');
  const big = () => dev.attributes.has('data-large-text');
  const held = () => Promise.withResolvers();

  mod.applyLargeText(false);
  /** @type {Array<boolean | null>} */
  const seen = [];
  const stop = mod.onLargeTextChange(() => seen.push(mod.pendingLargeText()));

  // Start saving true; simulate leaving and returning before it is answered.
  const first = held();
  const savingFirst = mod.saveLargeText(true, () => first.promise);
  assert.equal(mod.pendingLargeText(), true);
  assert.equal(mod.displayedLargeText(false, mod.largeTextMark()), true, 'pending choice beats stale cache');

  // A read arriving during the save must not clobber the document either.
  mod.applyLargeText(true);
  mod.applyFetchedLargeText(false, mod.largeTextMark());
  assert.ok(big(), 'a read while a save is pending does not revert the size');
  mod.applyLargeText(false);

  first.resolve(undefined);
  await savingFirst;
  assert.equal(mod.pendingLargeText(), null);
  assert.ok(big());
  assert.equal(mod.displayedLargeText(true, mod.largeTextMark()), true);
  assert.deepEqual(seen, [true, null]);

  // A save that settles between taking the mark and awaiting the cached read wins over the stale answer.
  mod.applyLargeText(false);
  const second = held();
  const savingSecond = mod.saveLargeText(true, () => second.promise);
  const markDuringSave = mod.largeTextMark();
  second.resolve(undefined);
  await savingSecond;
  assert.equal(mod.displayedLargeText(false, markDuringSave), true, 'stale cached false does not win after save resolved');

  // A rejected save clears pending and reverts displayedLargeText to the applied size.
  mod.applyLargeText(false);
  const third = held();
  const savingThird = mod.saveLargeText(true, () => third.promise);
  assert.equal(mod.pendingLargeText(), true);
  assert.equal(mod.displayedLargeText(false, mod.largeTextMark()), true);
  third.reject(new Error('refused'));
  await assert.rejects(savingThird);
  assert.equal(mod.pendingLargeText(), null);
  assert.ok(!big());
  assert.equal(mod.displayedLargeText(false, mod.largeTextMark()), false);

  // Signing out during an in-flight save clears pending without letting the late resolve write it back.
  const fourth = held();
  const savingFourth = mod.saveLargeText(true, () => fourth.promise);
  mod.forgetLargeText();
  assert.equal(mod.pendingLargeText(), null);
  fourth.resolve(undefined);
  await savingFourth;
  assert.equal(mod.pendingLargeText(), null);
  assert.ok(!big());

  stop();
});

test('opening the sheet again lets go of the switch of the one before (#4013)', async () => {
  const dev = device();
  Object.assign(globalThis, { document: dev, localStorage: dev.localStorage });
  const { bindTheme } = await import('../public/settings/pages/personal-appearance/theme.ts');
  const { forgetLargeText } = await import('../public/utils/large-text.ts');
  const open = () => {
    let drawn = 0;
    const toggle = Object.assign(new EventTarget(), { isConnected: true, disabled: false });
    Object.defineProperty(toggle, 'checked', { get: () => false, set: () => { drawn += 1; } });
    bindTheme(/** @type {any} */ ({ querySelector: (/** @type {string} */ sel) => (sel === '#large-text-toggle' ? toggle : null) }));
    return () => drawn;
  };
  const first = open();
  const second = open();
  const before = [first(), second()];
  forgetLargeText();
  assert.deepEqual([first(), second()], [before[0], before[1] + 1], 'only the sheet that stands is told');
});

test('overview on a narrow phone: a long word in the today card gets a second line (#4013)', () => {
  const lines = (/** @type {string} */ attr, /** @type {number} */ width) => sheet('dashboard.css').value(
    elementOf(`<html${attr}><body><span class="today-cockpit-card__value"></span></body></html>`, '.today-cockpit-card__value'), '-webkit-line-clamp', { env: { ...PHONE, viewport: width, containers: { 'today-cockpit': width - 32 } } });
  assert.deepEqual([lines('', 320), lines('', 390), lines(' data-large-text', 375), lines(' data-large-text', 430)], ['2', '1', '2', '1']);
});

test('event dialog on a phone: an error does not pull the "To" label beside the start time (#4013)', () => {
  const flow = (/** @type {string} */ attr, /** @type {any} */ env, more = '') => sheet('calendar.css').value(
    elementOf(`<html${attr}><body><div class="cal-when form-field--error${more}"></div></body></html>`, '.cal-when'), 'grid-auto-flow', { env });
  // Date and time stand below each other there, and the cell beside the time stays empty: `dense` fills it.
  assert.equal(flow(' data-large-text', PHONE), 'row');
  // Everywhere else the time still fills its place beside the date.
  assert.equal(flow('', PHONE), 'row dense');
  assert.equal(flow(' data-large-text', DESKTOP), 'row dense');
  assert.equal(flow(' data-large-text', PHONE, ' cal-when--dates'), 'row dense');
});

test('the chosen theme colours the status bar before the first paint, on the app and on the offline page', () => {
  for (const name of ['index.html', 'offline.html']) {
    const page = readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');
    const metas = () => [...parseHtml(page).querySelectorAll('meta[name="theme-color"]')];
    const [light, dark] = metas();
    const colour = (/** @type {any} */ m) => m.getAttribute('content');
    assert.deepEqual([light, dark].map((m) => m.getAttribute('media')), ['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'], name);
    assert.ok(parseHtml(page).querySelector('script[src="/theme-init.js"]'), `${name} runs the script`);
    for (const [choice, want] of /** @type {[string | null, string[]][]} */ ([['dark', [colour(dark), colour(dark)]], ['light', [colour(light), colour(light)]], [null, [colour(light), colour(dark)]]])) {
      const drawn = metas();
      firstPaint(device(choice ? { 'yuvomi-theme': choice } : {}), '/tasks', drawn);
      assert.deepEqual(drawn.map(colour), want, `${name}: ${choice}`);
    }
  }
});
