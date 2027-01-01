/**
 * Personal choices and one-time marks on a shared browser (#3588):
 *   - every personal choice is kept per account: A sets it, B sees the default,
 *     A finds it again (another account starts with a freshly loaded app, #3593);
 *   - a value stored without an account goes once to the account whose session
 *     is found (auth.me), and to nobody who signs in afterwards;
 *   - the one-time sessionStorage marks end with the session (sign-out and a
 *     401), not with a reload.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-account-storage.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { installMiniDom, MiniElement } from './mini-dom.js';
import { litDocument } from './lit-document.mjs';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };

/** A Web Storage as a plain map. */
function storage() {
  /** @type {Map<string, string>} */
  const map = new Map();
  return {
    map,
    getItem: (/** @type {string} */ k) => map.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => { map.set(k, String(v)); },
    removeItem: (/** @type {string} */ k) => { map.delete(k); },
    clear: () => map.clear(),
  };
}
const local = storage();
const session = storage();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local });
Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: session });

// api.js runs in a page: a window that takes its events, a document with a cookie, a fetch.
globalThis.window = /** @type {any} */ ({
  location: { search: '', pathname: '/' },
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
});
globalThis.document = /** @type {any} */ ({ cookie: '', documentElement: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } } });
globalThis.CustomEvent = /** @type {any} */ (class { constructor(/** @type {string} */ type) { this.type = type; } });
let answer = { status: 200, body: {} };
globalThis.fetch = /** @type {any} */ (async () => ({
  status: answer.status, ok: answer.status < 300, headers: { get: () => null }, json: async () => answer.body,
}));

const { auth, api } = /** @type {any} */ (await import('../public/api.js'));
const { render: renderTasks, __test: tasks } = /** @type {any} */ (await import('../public/pages/tasks/index.ts'));
const { render: renderLogin } = /** @type {any} */ (await import('../public/pages/login/index.ts'));
const { render: renderPair } = /** @type {any} */ (await import('../public/pages/pair-display/index.ts'));
const { __test: calendar } = /** @type {any} */ (await import('../public/pages/calendar/index.ts'));
const filters = /** @type {any} */ (await import('../public/pages/calendar/filters-sheet.ts'));
const overlays = /** @type {any} */ (await import('../public/pages/calendar/overlays.ts'));
const { setCurrentUserId } = /** @type {any} */ (await import('../public/pages/schedule/shared.ts'));
const view = /** @type {any} */ (await import('../public/pages/schedule/view-state.ts'));
/** @type {any} */ (globalThis.document).createElement ??= litDocument.createElement.bind(litDocument);

const A = { id: 1 };
const B = { id: 2 };
const signIn = async (/** @type {{ id: number }} */ user) => {
  answer = { status: 200, body: { user } };
  await auth.me();
};

/** The real render() of a page. The mini DOM does not carry it to the end; what it does with the storage happens before. */
async function openPage(/** @type {(root: MiniElement) => Promise<void>} */ render) {
  const restoreDom = installMiniDom();
  class Root extends MiniElement {
    querySelector() { return /** @type {any} */ (new Root('div')); }
    querySelectorAll() { return []; }
  }
  try { await render(new Root('div')); } catch { /* see above */ } finally { restoreDom(); }
}
const openTasks = (/** @type {{ id: number }} */ user) => openPage((root) => renderTasks(root, { user }));

test('tasks: "assigned to me" and recent filters belong to the account', async () => {
  local.clear();
  const fresh = structuredClone(tasks.state.filters);
  // Another account gets a freshly loaded app (#3593): memory is empty, storage is not.
  const reload = () => { tasks.state.filters = structuredClone(fresh); };
  await openTasks(A);
  tasks.state.filters.assigned_to = ['1'];
  tasks.persistAssignedToMe();
  tasks.saveRecentFilter({ ...tasks.state.filters, priority: ['high'] });

  reload();
  await openTasks(B);
  assert.deepEqual(tasks.state.filters.assigned_to, [], "B does not see A's person filter");
  assert.deepEqual(tasks.storedRecentFilters(), [], "B does not see A's recent filters");
  tasks.persistAssignedToMe();

  reload();
  await openTasks(A);
  assert.deepEqual(tasks.state.filters.assigned_to, ['1']);
  assert.deepEqual(tasks.storedRecentFilters()[0].priority, ['high']);
});

test('calendar: person filter, "assigned to me" and waste types belong to the account', () => {
  local.clear();
  const users = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const open = (/** @type {{ id: number }} */ user) => {
    Object.assign(calendar.state, {
      user,
      assignedToMe: filters.restoreAssignedToMe(user),
      people: filters.restorePeopleFilter(users, user.id),
      wasteVisibleTypeIds: overlays.restoreWasteTypeFilter(user.id),
    });
    return [calendar.state.assignedToMe, [...calendar.state.people], [...calendar.state.wasteVisibleTypeIds]];
  };
  open(A);
  filters.persistAssignedToMe(true);
  calendar.state.people = new Set([3]);
  filters.persistPeopleFilter();
  calendar.state.wasteVisibleTypeIds = new Set([7]);
  overlays.persistWasteTypeFilter();

  assert.deepEqual(open(B), [false, [], []]);
  assert.deepEqual(open(A), [true, [3], [7]]);
});

test('schedule: the people of the overview belong to the account', () => {
  local.clear();
  const read = (/** @type {number} */ id) => { setCurrentUserId(id); return view.savedFilter(); };
  setCurrentUserId(A.id);
  view.rememberFilter([2, 3]);
  assert.equal(read(B.id), null, "B does not see A's choice");
  view.rememberFilter('all');
  assert.deepEqual(read(A.id), [2, 3]);
});

test('schedule: the last view (Day, Week, Month) belongs to the account', () => {
  local.clear();
  const viewOf = (/** @type {number | null} */ id) => { setCurrentUserId(id); return view.savedView(); };
  setCurrentUserId(A.id);
  view.rememberView('week');
  assert.equal(viewOf(A.id), 'week');
  assert.equal(viewOf(B.id), 'day', "B does not see A's choice");
  setCurrentUserId(null);
  view.rememberView('month');
  assert.deepEqual(Object.keys(stored()), [`yuvomi:schedule:view:${A.id}`], 'without an account nothing is kept');
});

test('schedule: list or timeline on Day belongs to the account', () => {
  local.clear();
  const modeOf = (/** @type {number} */ id) => { setCurrentUserId(id); return view.savedDayMode(); };
  setCurrentUserId(A.id);
  view.rememberDayMode('timeline');
  assert.equal(modeOf(A.id), 'timeline');
  assert.equal(modeOf(B.id), 'list', "B does not see A's choice");
  setCurrentUserId(null);
  view.rememberDayMode('timeline');
  assert.deepEqual(Object.keys(stored()), [`yuvomi:schedule:day:mode:${A.id}`], 'without an account nothing is kept');
});

const OLD = {
  'yuvomi:recentTaskFilters': '[{"priority":["high"]}]',
  'yuvomi:taskAssignedToMe': '1',
  'yuvomi:calendar:people': '[3]',
  'yuvomi:calendar:assignedToMe': '1',
  'yuvomi:calendar:waste:visibleTypes': '[7]',
  'yuvomi:schedule:overview:people': '[2]',
};
const seedOld = () => { local.clear(); for (const [k, v] of Object.entries(OLD)) local.setItem(k, v); };
const stored = () => Object.fromEntries(local.map);
const ownedBy = (/** @type {number} */ id) => Object.fromEntries(Object.entries(OLD).map(([k, v]) => [`${k}:${id}`, v]));

test('old values go once to the account whose session is found', async () => {
  seedOld();
  await signIn(A);
  assert.deepEqual(stored(), ownedBy(1));
  await signIn(B);
  assert.deepEqual(stored(), ownedBy(1), 'the next member gets nothing');
});

test('a choice the account already has wins over the old value', async () => {
  seedOld();
  local.setItem('yuvomi:calendar:people:1', '[2]');
  await signIn(A);
  assert.equal(local.getItem('yuvomi:calendar:people:1'), '[2]');
  assert.equal(local.getItem('yuvomi:calendar:people'), null);
});

test('full storage: the old value is removed even if it cannot be written again', async () => {
  seedOld();
  const { setItem } = local;
  local.setItem = () => { throw new Error('QuotaExceededError'); };
  try { await signIn(A); } finally { local.setItem = setItem; }
  assert.deepEqual(stored(), {});
});

test('blocked storage does not stop the sign-in', async () => {
  const { getItem, removeItem } = local;
  local.getItem = local.removeItem = () => { throw new Error('SecurityError'); };
  try { await signIn(A); } finally { Object.assign(local, { getItem, removeItem }); }
});

test('without a session the old values belong to nobody who signs in later', async () => {
  seedOld();
  answer = { status: 401, body: {} };
  await assert.rejects(auth.me({ quietExpiry: true }));
  assert.deepEqual(stored(), {});

  seedOld();
  answer = { status: 200, body: { user: B } };
  await auth.login('b', 'secret');
  await signIn(B);
  assert.deepEqual(stored(), {}, 'a sign-in from the login page inherits nothing');
});

test('opening the sign-in page or the pairing page ends the old values: SSO and a paired display inherit nothing', async () => {
  // SSO and pairing leave the page without auth.login(); the next start finds the new session.
  for (const [page, render] of [['login', renderLogin], ['pair-display', renderPair]]) {
    seedOld();
    answer = { status: 200, body: {} };
    await openPage((root) => render(root));
    await signIn(B);
    assert.deepEqual(stored(), {}, page);
  }
});

const MARKS = ['yuvomi:birthdays:autoImport', 'yuvomi-replay-tour', 'yuvomi:settings:notice'];
const setMarks = () => { session.clear(); for (const k of [...MARKS, 'yuvomi-health-tab']) session.setItem(k, '1'); };

test('the one-time marks stay over a reload', async () => {
  setMarks();
  await signIn(A);
  assert.equal(session.map.size, 4);
});

test('the one-time marks end with a sign-out, also an unreachable one', async () => {
  for (const status of [200, 500]) {
    setMarks();
    answer = { status, body: {} };
    await auth.logout().catch(() => {});
    assert.deepEqual([...session.map.keys()], ['yuvomi-health-tab'], `status ${status}`);
  }
});

test('the one-time marks end with a 401', async () => {
  setMarks();
  answer = { status: 401, body: {} };
  await assert.rejects(api.get('/tasks'));
  assert.deepEqual([...session.map.keys()], ['yuvomi-health-tab']);
});

test('signing out empties the offline cache, also when the server cannot be reached', async () => {
  const g = /** @type {any} */ (globalThis);
  let cleared = 0;
  g.__clearApiCache = () => { cleared += 1; };
  try {
    for (const status of [200, 500]) {
      answer = { status, body: {} };
      await auth.logout().catch(() => {});
    }
  } finally { delete g.__clearApiCache; }
  assert.equal(cleared, 2, 'the next person at this device would read the lists of the one before offline');
});
