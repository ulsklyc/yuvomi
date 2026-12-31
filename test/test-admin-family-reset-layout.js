/**
 * Test: Admin reset member layout UI in member settings (#1560)
 * Purpose: Verifies public/settings/member-layout-reset.ts and the row of admin-family/members.ts:
 *            - renders the reset layout menu item for active members (including self)
 *              and omits it for former (deactivated) members;
 *            - clicking opens confirmModal naming the person and explaining what is reset;
 *            - cancelling makes no API call and shows no toast;
 *            - confirming posts to /preferences/users/:id/reset-layout and shows a success toast;
 *            - resetting the admin's own layout updates live shell navigation state;
 *            - API failure shows a danger toast with the error sentence;
 *            - resetting the own layout drops the settings preferences cache, any other outcome keeps it.
 * Run: npm run test:admin-family-reset-layout
 */

import test from 'node:test';
import assert from 'node:assert/strict';

const { memberRow } = await import('../public/settings/pages/admin-family/members.ts');
const { bindResetLayoutButtons } = await import('../public/settings/member-layout-reset.ts');
const { markupOf } = await import('./lit-markup.js');
const { getPreferences, resetPreferencesCache } = await import('../public/settings/preferences-cache.ts');

/** @type {any} */
const g = globalThis;

/** @param {number} id @param {string} displayName @param {Record<string, unknown>} [extra] */
function member(id, displayName, extra = {}) {
  return {
    id,
    username: `u${id}`,
    display_name: displayName,
    role: 'member',
    family_role: 'parent',
    avatar_color: '#123456',
    is_household_member: true,
    is_worker: false,
    deactivated_at: null,
    ...extra,
  };
}

/** @param {Record<string, string>} dataset */
function fakeButton(dataset) {
  /** @type {(() => unknown) | null} */
  let clickHandler = null;
  /** @type {any[]} */
  let list = [];
  const btn = {
    dataset: { ...dataset },
    cloneNode() { return fakeButton(this.dataset); },
    /** @param {any} next */
    replaceWith(next) {
      const idx = list.indexOf(btn);
      if (idx !== -1) list[idx] = next;
      next._setList(list);
    },
    /** @param {string} type @param {() => unknown} fn */
    addEventListener(type, fn) {
      if (type === 'click') clickHandler = fn;
    },
    async click() {
      if (clickHandler) await clickHandler();
    },
    /** @param {any[]} nextList */
    _setList(nextList) { list = nextList; },
  };
  return btn;
}

/** @param {any[]} buttons */
function fakeContainer(buttons) {
  for (const btn of buttons) btn._setList(buttons);
  return {
    /** @param {string} selector */
    querySelectorAll(selector) {
      if (selector === '[data-reset-layout]') return [...buttons];
      return [];
    },
  };
}

test('memberRow shows reset-member-layout for active members (including self) and hides it for former members', () => {
  const otherRow = markupOf(memberRow(member(2, 'Alice'), 1, { orderable: true, aligned: true }));
  assert.match(otherRow, /data-action="reset-member-layout"/);
  assert.match(otherRow, /data-reset-layout="2"/);
  assert.match(otherRow, /data-name="Alice"/);
  assert.match(otherRow, /data-action="remove-member"/);

  const selfRow = markupOf(memberRow(member(1, 'Mara', { role: 'admin' }), 1, { orderable: true, aligned: true }));
  assert.match(selfRow, /data-action="reset-member-layout"/);
  assert.match(selfRow, /data-reset-layout="1"/);
  assert.match(selfRow, /data-name="Mara"/);
  assert.doesNotMatch(selfRow, /data-action="remove-member"/);

  const formerRow = markupOf(memberRow(member(3, 'Former', { deactivated_at: '2026-01-01T00:00:00Z' }), 1, { aligned: true }));
  assert.doesNotMatch(formerRow, /data-action="reset-member-layout"/);
  assert.match(formerRow, /data-action="reactivate-member"/);
  assert.match(formerRow, /data-reactivate-user="3"/);
  assert.match(formerRow, /data-action="remove-member"/);
});

test('cancelling confirmation does not call the API or show a toast', async () => {
  /** @type {Array<{ title: string, opts: any }>} */
  const confirms = [];
  /** @type {Array<{ path: string, body: unknown }>} */
  const posts = [];
  /** @type {Array<{ msg: string, type: string }>} */
  const toasts = [];
  g.__confirmModal = async (/** @type {string} */ title, /** @type {any} */ opts) => { confirms.push({ title, opts }); return false; };
  g.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {unknown} */ body) => { posts.push({ path, body }); return { data: {} }; },
  };
  g.window = {
    ...g.window,
    yuvomi: { showToast: (/** @type {string} */ msg, /** @type {string} */ type) => toasts.push({ msg, type }) },
  };

  try {
    const buttons = [fakeButton({ resetLayout: '2', name: 'Alice' })];
    const container = fakeContainer(buttons);
    bindResetLayoutButtons(/** @type {any} */ (container), { id: 1 });
    await buttons[0].click();

    assert.equal(confirms.length, 1);
    assert.match(confirms[0].title, /^settings\.resetMemberLayoutConfirm\{"name":"Alice"\}$/);
    assert.match(confirms[0].opts.detail, /^settings\.resetMemberLayoutConfirmDetail\{"name":"Alice"\}$/);
    assert.equal(confirms[0].opts.confirmLabel, 'settings.resetMemberLayoutLabel');
    assert.equal(posts.length, 0);
    assert.equal(toasts.length, 0);
  } finally {
    delete g.__confirmModal;
    delete g.__apiStub;
  }
});

test('confirming calls reset-layout endpoint and shows success toast; self updates live nav state', async () => {
  /** @type {Array<{ path: string, body: unknown }>} */
  const posts = [];
  /** @type {Array<{ msg: string, type: string }>} */
  const toasts = [];
  /** @type {Array<[string, unknown]>} */
  const shellCalls = [];
  /** @type {string[]} */
  const dropped = [];
  Object.defineProperty(g, 'localStorage', { configurable: true, value: { removeItem: (/** @type {string} */ key) => { dropped.push(key); } } });
  g.__confirmModal = async () => true;
  g.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {unknown} */ body) => { posts.push({ path, body }); return { data: {} }; },
  };
  g.window = {
    ...g.window,
    yuvomi: {
      showToast: (/** @type {string} */ msg, /** @type {string} */ type) => toasts.push({ msg, type }),
      setHiddenModules: (/** @type {unknown} */ v) => shellCalls.push(['hidden', v]),
      setModuleOrder: (/** @type {unknown} */ v) => shellCalls.push(['order', v]),
      setMobileNavOrder: (/** @type {unknown} */ v) => shellCalls.push(['mobile', v]),
    },
  };

  try {
    const otherBtns = [fakeButton({ resetLayout: '2', name: 'Alice' })];
    bindResetLayoutButtons(/** @type {any} */ (fakeContainer(otherBtns)), { id: 1 });
    await otherBtns[0].click();

    assert.deepEqual(posts, [{ path: '/preferences/users/2/reset-layout', body: undefined }]);
    assert.deepEqual(toasts, [{ msg: 'settings.resetMemberLayoutToast{"name":"Alice"}', type: 'success' }]);
    assert.deepEqual(shellCalls, []);
    assert.equal(dropped.length, 0);

    const selfBtns = [fakeButton({ resetLayout: '1', name: 'Admin' })];
    bindResetLayoutButtons(/** @type {any} */ (fakeContainer(selfBtns)), { id: 1 });
    await selfBtns[0].click();

    assert.deepEqual(posts[1], { path: '/preferences/users/1/reset-layout', body: undefined });
    assert.deepEqual(toasts[1], { msg: 'settings.resetMemberLayoutToast{"name":"Admin"}', type: 'success' });
    assert.deepEqual(shellCalls, [
      ['hidden', []],
      ['order', []],
      ['mobile', []],
    ]);
    assert.ok(dropped.includes('yuvomi-dash-layout-hint'), 'the skeleton forgets the old tiles');
  } finally {
    delete g.localStorage;
    delete g.__confirmModal;
    delete g.__apiStub;
  }
});

test('shows danger toast on API error', async () => {
  /** @type {Array<{ msg: string, type: string }>} */
  const toasts = [];
  g.__confirmModal = async () => true;
  g.__apiStub = {
    post: async () => { throw new Error('Network error'); },
  };
  g.window = {
    ...g.window,
    yuvomi: { showToast: (/** @type {string} */ msg, /** @type {string} */ type) => toasts.push({ msg, type }) },
  };

  try {
    const buttons = [fakeButton({ resetLayout: '2', name: 'Alice' })];
    bindResetLayoutButtons(/** @type {any} */ (fakeContainer(buttons)), { id: 1 });
    await buttons[0].click();

    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].type, 'danger');
  } finally {
    delete g.__confirmModal;
    delete g.__apiStub;
  }
});

/**
 * The settings cache outlives a sheet change: a Navigation sheet opened after an own reset must not
 * draw (and then save back) the old layout. Counts the GET requests behind getPreferences().
 */
/** @param {{ id: number, fails?: boolean }} options */
async function resetWithLoadedPreferences({ id, fails = false }) {
  const old = { module_order: ['tasks', 'calendar'], hidden_modules: ['budget'] };
  const fresh = { module_order: [], hidden_modules: [] };
  let stored = old;
  let reads = 0;
  g.__confirmModal = async () => true;
  g.__apiStub = {
    get: async () => { reads += 1; return { data: stored }; },
    post: async () => {
      if (fails) throw new Error('Network error');
      if (id === 1) stored = fresh;
      return { data: {} };
    },
  };
  g.window = { ...g.window, yuvomi: { showToast() {}, setHiddenModules() {}, setModuleOrder() {}, setMobileNavOrder() {} } };

  try {
    resetPreferencesCache();
    assert.deepEqual(await getPreferences(), old);
    const buttons = [fakeButton({ resetLayout: String(id), name: 'Someone' })];
    bindResetLayoutButtons(/** @type {any} */ (fakeContainer(buttons)), { id: 1 });
    await buttons[0].click();
    return { preferences: await getPreferences(), reads, old, fresh };
  } finally {
    resetPreferencesCache();
    delete g.__confirmModal;
    delete g.__apiStub;
  }
}

test('resetting the own layout drops the settings cache, the next read is a new request', async () => {
  const { preferences, reads, fresh } = await resetWithLoadedPreferences({ id: 1 });
  assert.equal(reads, 2);
  assert.deepEqual(preferences, fresh);
});

test('resetting another member keeps the settings cache', async () => {
  const { preferences, reads, old } = await resetWithLoadedPreferences({ id: 2 });
  assert.equal(reads, 1);
  assert.deepEqual(preferences, old);
});

test('a failed reset of the own layout keeps the settings cache', async () => {
  const { preferences, reads, old } = await resetWithLoadedPreferences({ id: 1, fails: true });
  assert.equal(reads, 1);
  assert.deepEqual(preferences, old);
});
