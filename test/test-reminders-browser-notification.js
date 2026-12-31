import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from './read-source.js';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    this.dataset = {};
    this.style = { setProperty() {} };
    // `contains` und `matches` braucht capPersistentToasts (toast-surface.js,
    // R22 S10): Platz macht nur eine aeltere Erinnerung, nie die Rueckmeldung.
    this.classList = { add() {}, contains: (c) => String(this.className ?? '').split(/\s+/).includes(c) };
  }
  matches(selector) {
    return selector.split(',').some((part) => {
      const cls = part.trim().match(/^\.([\w-]+)$/)?.[1];
      return Boolean(cls) && this.classList.contains(cls);
    });
  }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  querySelectorAll() { return this.children.filter((child) => child.className?.includes('toast')); }
  remove() { this.removed = true; }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

/**
 * What the service worker sends when a push message is tapped (sw.js).
 * @param {EventTarget} worker
 * @returns {(url: unknown, type?: string) => boolean | null} whether the window takes it over, null without an answer
 */
function pushTapper(worker) {
  return (url, type = 'OPEN_PAGE') => {
    /** @type {boolean | null} */
    let takesOver = null;
    worker.dispatchEvent(Object.assign(new Event('message'), {
      data: { type, url },
      ports: [{ postMessage: (/** @type {{ ok: boolean }} */ answer) => { takesOver = answer.ok; } }],
    }));
    return takesOver;
  };
}

/** @param {{ tapPush: (url: unknown, type?: string) => unknown, navigated: string[] }} app */
async function otherMessagesDoNothing({ tapPush, navigated }) {
  const before = navigated.length;
  assert.equal(tapPush('//elsewhere.test/'), null);
  assert.equal(tapPush(undefined), null);
  assert.equal(tapPush('/tasks', 'SOMETHING_ELSE'), null);
  await settle();
  assert.equal(navigated.length, before);
}

/**
 * The last tap wins while the page of the one before still loads (#3834), as navigate() has it.
 * @param {{ tapPush: (url: unknown) => unknown, tapToast: () => void, navigated: string[] }} app
 */
async function lastTapWins({ tapPush, tapToast, navigated }) {
  const { navigate } = window.yuvomi;
  /** @type {Array<() => void>} */
  const loads = [];
  window.yuvomi.navigate = (/** @type {string} */ path) => {
    navigated.push(path);
    globalThis.location.pathname = path;
    return new Promise((resolve) => { loads.push(() => resolve(undefined)); });
  };
  const before = navigated.length;
  tapToast();
  await settle();
  tapPush('/budget');
  await settle();
  assert.deepEqual(navigated.splice(before), ['/calendar', '/budget']);
  for (const loaded of loads) loaded();
  await settle();
  window.yuvomi.navigate = navigate;
}

/**
 * An ordinary navigation overtaking a reminder tap keeps the reminder (#3863).
 * @param {{ tapToast: () => void, dismissed: string[] }} app
 */
async function overtakenByOrdinaryNavigation({ tapToast, dismissed }) {
  const { navigate } = window.yuvomi;
  const beforePath = globalThis.location.pathname;
  /** @type {() => void} */
  let finishReminder = () => {};
  window.yuvomi.navigate = () => new Promise((resolve) => {
    finishReminder = () => resolve(undefined);
  });
  const dismissedBefore = dismissed.length;
  globalThis.location.pathname = '/tasks';
  tapToast();
  await settle();
  globalThis.location.pathname = '/budget';
  finishReminder();
  await settle();
  assert.equal(dismissed.length, dismissedBefore, 'reminder must stay when another navigation took over');
  globalThis.location.pathname = beforePath;
  window.yuvomi.navigate = navigate;
}

/**
 * A page that sends on inside its own area is reached, its reminder goes (#3863): without
 * fasting `/health/fasting` lands on `/health`, and the toast would come back with every poll.
 * @param {{ tapToast: () => void, dismissed: string[], url: string }} app
 */
async function sentOnInsideItsArea({ tapToast, dismissed, url }) {
  const { navigate } = window.yuvomi;
  const beforePath = globalThis.location.pathname;
  const dismissedBefore = dismissed.length;
  window.yuvomi.navigate = async () => { globalThis.location.pathname = `/${url.split(/[/?]/)[1]}/elsewhere`; };
  globalThis.location.pathname = '/tasks';
  tapToast();
  await settle();
  assert.equal(dismissed.length, dismissedBefore + 1, 'the page was reached');
  globalThis.location.pathname = beforePath;
  window.yuvomi.navigate = navigate;
}

/**
 * A page that asks before it is left (utils/leave-guard.ts) gets its answer from the user only.
 * @param {{ tapPush: (url: unknown) => unknown, navigated: string[] }} app
 */
async function onlyTheUserLeavesThePage({ tapPush, navigated }) {
  const { mayLeave, setLeaveGuard } = await import('../public/utils/leave-guard.ts');
  const { navigate } = window.yuvomi;
  let leave = (/** @type {boolean} */ _yes) => {};
  let questions = 0;
  let closed = 0;
  const release = setLeaveGuard(() => { questions += 1; return new Promise((resolve) => { leave = resolve; }); });
  window.yuvomi.navigate = async (/** @type {string} */ path) => { if (await mayLeave(path)) navigated.push(path); };
  Object.assign(globalThis, { __closeModal: async () => { closed += 1; return true; } });
  const before = navigated.length;
  tapPush('/budget');
  await settle();
  tapPush('/tasks');
  await settle();
  assert.deepEqual([questions, closed], [1, 1], 'the second tap neither asks again nor closes the question');
  leave(false);
  await settle();
  assert.equal(navigated.length, before, 'the page stays');
  release();
  window.yuvomi.navigate = navigate;
}

/**
 * A routine moves the same row on to its next turn (#3813): nobody dismissed
 * the first toast, and the new time still has to be told, once.
 * @param {{ notifications: any[], setPending: (rows: any[]) => void, refresh: () => unknown }} app
 */
async function routineTurnsRepeatOnce({ notifications, setPending, refresh }) {
  const routine = (/** @type {string} */ at) => [{ id: 106, entity_type: 'task', entity_title: 'Feed the cat', remind_at: at }];
  const told = () => notifications.filter((n) => n.options.body === 'Feed the cat').length;
  for (const [at, times, why] of /** @type {[string, number, string][]} */ ([
    ['2026-12-27T08:00:00', 1, 'the first turn'], ['2026-12-27T08:00:00', 1, 'the same turn asked again'],
    ['2026-12-28T08:00:00', 2, 'the next turn'], ['2026-12-28T08:00:00', 2, 'and that one once'],
  ])) {
    setPending(routine(at));
    refresh();
    await settle();
    assert.equal(told(), times, why);
  }
}

/**
 * A meal reminder (#1702) names the meal and its note, and leads to that meal.
 * @param {{ notifications: any[], navigated: string[], setPending: (rows: any[]) => void, refresh: () => unknown }} app
 */
async function mealReminderLeadsToItsMeal({ notifications, navigated, setPending, refresh }) {
  const meal = { entity_type: 'meal', entity_id: 7, entity_title: 'Chili', target_url: '/meals?open=7&date=2026-12-24' };
  const told = async (/** @type {Record<string, unknown>} */ row) => {
    setPending([{ ...meal, ...row }]);
    refresh();
    await settle();
    return notifications.at(-1);
  };
  const withNote = await told({ id: 204, note: 'Thaw the beef' });
  assert.deepEqual([withNote.title, withNote.options.body], ['nav.meals', 'Chili - Thaw the beef']);
  withNote.onclick();
  await settle();
  assert.equal(navigated.at(-1), meal.target_url);
  assert.equal((await told({ id: 205, note: null })).options.body, 'Chili');
  // A meal moved within the past keeps its row under another time: told once.
  // Moved ahead, it comes back as a new row (services/meal-reminders.js).
  const once = notifications.length;
  await told({ id: 206, note: null, remind_at: '2026-12-24T08:00:00' });
  await told({ id: 206, note: null, remind_at: '2026-12-23T08:00:00' });
  assert.equal(notifications.length, once + 1, 'the same row is told once');
  await told({ id: 207, note: null, remind_at: '2026-12-25T08:00:00' });
  assert.equal(notifications.length, once + 2, 'a new row is told');
}

/**
 * Every origin the server writes leads from the toast to the page of its push message, under the
 * same module name. One the client does not know falls back to the bell and leads nowhere.
 * @param {{ container: Element, notifications: any[], navigated: string[], setPending: (rows: any[]) => void, refresh: () => unknown }} app
 */
async function everyOriginLeadsWhereItsPushLeads({ container, notifications, navigated, setPending, refresh }) {
  process.env.DB_PATH ||= ':memory:';
  const { VALID_ENTITY_TYPES } = await import('../server/routes/reminders.js');
  /** @type {{ REMINDER_ORIGINS: Record<string, { titleKey: string, url: string }> }} */
  const { REMINDER_ORIGINS } = await import('../server/services/notifications.js');
  assert.deepEqual(Object.keys(REMINDER_ORIGINS).sort(), [...VALID_ENTITY_TYPES].sort(),
    'a push of an origin without an entry is titled with the name of the app');
  for (const [i, type] of VALID_ENTITY_TYPES.entries()) {
    setPending([{ id: 300 + i, entity_type: type, entity_id: 7, entity_title: 'X' }]);
    refresh();
    await settle();
    const toast = container.children.at(-1);
    assert.equal(notifications.at(-1).title, REMINDER_ORIGINS[type].titleKey, `${type}: the name of the module`);
    // The region announces the toast; a live role of its own would say it twice.
    assert.deepEqual([toast.role, toast['aria-live']], [undefined, undefined], type);
    navigated.length = 0;
    toast.children[1].listeners.click();
    await settle();
    assert.deepEqual(navigated, [REMINDER_ORIGINS[type].url], `${type}: toast and push lead to the same page`);
  }
}

test('reminder toast text follows the document direction in RTL locales', () => {
  const css = readFileSync(new URL('../public/styles/reminders.css', import.meta.url), 'utf8');
  const rule = css.match(/\.toast__reminder-text\s*\{[^}]+\}/)?.[0] || '';
  assert.match(rule, /text-align:\s*start/);
  assert.doesNotMatch(rule, /text-align:\s*left/);
});

test('polling localizes fasting reminders on the device, and a tap opens the page of the origin', async () => {
  const container = new Element('div');
  /** @type {any[]} */
  const notifications = [];
  const navigated = [];
  const dismissed = [];
  let focused = 0;
  let pageStays = false;
  /** @type {any[]} */
  let pending = [{ id: 101, entity_type: 'fasting_goal', entity_id: 7, entity_title: null }];

  class FakeNotification {
    static permission = 'granted';
    constructor(title, options) {
      this.title = title;
      this.options = options;
      notifications.push(this);
    }
    close() { this.closed = true; }
  }

  globalThis.document = {
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    getElementById: () => container,
    querySelectorAll: () => [],
  };
  globalThis.window = {
    Notification: FakeNotification,
    focus: () => { focused += 1; },
    yuvomi: {
      navigate: async (/** @type {string} */ path) => {
        navigated.push(path);
        if (!pageStays) globalThis.location.pathname = path;
      },
    },
  };
  globalThis.Notification = FakeNotification;
  const hadServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  const worker = new EventTarget();
  Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  const tapPush = pushTapper(worker);
  // Die Glocke fragt, ob sie ueber einer Wand laeuft (wallShowsOn, #1817): eine
  // Seite hat immer einen Pfad. Ohne ihn scheiterte die Frage im stillen catch
  // des Polls, und kein Toast erschien.
  const hadLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { pathname: '/tasks' }, configurable: true, writable: true });
  globalThis.__apiStub = {
    get: async () => ({ data: pending }),
    patch: async (path) => { dismissed.push(path); return {}; },
  };
  let keepsForm = false;
  Object.assign(globalThis, { __closeModal: async () => !keepsForm });
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  globalThis.setTimeout = () => 1;
  globalThis.setInterval = () => 2;
  globalThis.clearInterval = () => {};

  const { answerPushTaps, init, refresh, stop } = await import('../public/reminders.ts');
  let signedIn = true;
  try {
    // Before the reminders start, and for accounts where they never do (#3834).
    answerPushTaps(() => signedIn);
    assert.equal(tapPush('/tasks'), true);
    await settle();
    assert.deepEqual(navigated.splice(0), ['/tasks']);
    init();
    await settle();

    const goalToast = container.children.at(-1);
    const goalAction = goalToast.children[1];
    assert.equal(goalAction.tag, 'button');
    assert.equal(goalAction.type, 'button');
    assert.equal(goalAction.children[1].textContent, 'health.fasting.goalReached');
    assert.equal(notifications.at(-1).title, 'health.fasting.title');
    assert.equal(notifications.at(-1).options.body, 'health.fasting.goalReached');
    goalAction.listeners.click();
    await settle();
    assert.deepEqual(navigated, ['/health/fasting']);
    assert.deepEqual(dismissed, ['/reminders/101/dismiss']);

    // The system notification asks before it leaves an open form, like the toast.
    keepsForm = true;
    notifications[0].onclick();
    await settle();
    assert.deepEqual(navigated, ['/health/fasting'], 'whoever keeps the form stays on the page');
    keepsForm = false;
    notifications[0].onclick();
    await settle();
    assert.equal(focused, 2);
    assert.deepEqual(navigated, ['/health/fasting', '/health/fasting']);
    assert.equal(notifications[0].closed, true);

    pending = [{ id: 102, entity_type: 'fasting_next_start', entity_id: 7, entity_title: null }];
    refresh();
    await settle();
    assert.equal(container.children.at(-1).children[1].children[1].textContent, 'health.fasting.remindNext');
    assert.equal(notifications.at(-1).options.body, 'health.fasting.remindNext');

    pending = [{ id: 103, entity_type: 'task', entity_title: 'Buy milk' }];
    refresh();
    await settle();
    const taskToast = container.children.at(-1);
    const taskAction = taskToast.children[1];
    assert.equal(taskAction.tag, 'button');
    assert.equal(taskAction.type, 'button');
    assert.equal(taskAction.children[1].textContent, 'Buy milk');
    const taskNotification = notifications.at(-1);
    assert.equal(taskNotification.options.body, 'Buy milk');
    assert.equal(typeof taskNotification.onclick, 'function');
    // An open form with unsaved input asks first: whoever keeps it keeps the reminder.
    keepsForm = true;
    taskAction.listeners.click();
    await settle();
    assert.notEqual(taskToast.removed, true);
    assert.equal(dismissed.length, 1);
    assert.equal(navigated.length, 2);
    keepsForm = false;
    taskAction.listeners.click();
    await settle();
    assert.equal(taskToast.removed, true);
    assert.deepEqual(dismissed, ['/reminders/101/dismiss', '/reminders/103/dismiss']);

    // While the question is up, a second activation must not close the question itself.
    pending = [{ id: 105, entity_type: 'event', entity_title: 'Dentist' }];
    refresh();
    await settle();
    const eventAction = container.children.at(-1).children[1];
    const eventNotification = notifications.at(-1);
    let asked = 0;
    let answer = (/** @type {boolean} */ _closed) => {};
    Object.assign(globalThis, { __closeModal: () => { asked += 1; return asked === 1 ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve(true); } });
    eventAction.listeners.click();
    eventAction.listeners.click();
    eventNotification.onclick();
    await settle();
    assert.equal(asked, 1, 'one question at a time');
    assert.equal(navigated.length, 3, 'nothing leaves the page before the answer');
    answer(false);
    await settle();
    assert.equal(navigated.length, 3);
    assert.equal(dismissed.length, 2, 'the form and the reminder stay');
    Object.assign(globalThis, { __closeModal: async () => !keepsForm });

    // A question asked by something else (the X of the form) already lies over a parked form.
    Object.assign(globalThis, { __modalParked: true });
    eventAction.listeners.click();
    eventNotification.onclick();
    await settle();
    assert.equal(navigated.length, 3, 'nobody but the user answers that question');
    Object.assign(globalThis, { __modalParked: false });

    // The page itself may refuse to be left (utils/leave-guard.ts): the reminder stays then.
    pageStays = true;
    eventAction.listeners.click();
    await settle();
    assert.deepEqual(navigated.splice(3), ['/calendar']);
    assert.equal(dismissed.length, 2, 'the page stayed, so did the reminder');
    pageStays = false;

    // A tap on a push message (#3817) asks before it leaves an open form as well. The
    // answer to the worker does not wait for the user: it would load the page otherwise.
    keepsForm = true;
    assert.equal(tapPush('/budget?tab=subscriptions'), true);
    await settle();
    assert.equal(navigated.length, 3, 'whoever keeps the form stays on the page');
    keepsForm = false;
    assert.equal(tapPush('/budget?tab=subscriptions'), true);
    await settle();
    assert.deepEqual(navigated.splice(3), ['/budget?tab=subscriptions']);
    await otherMessagesDoNothing({ tapPush, navigated });
    await lastTapWins({ tapPush, tapToast: eventAction.listeners.click, navigated });
    assert.equal(dismissed.length, 2, 'the overtaken page counts as not seen, its reminder stays');
    await overtakenByOrdinaryNavigation({ tapToast: eventAction.listeners.click, dismissed });
    await onlyTheUserLeavesThePage({ tapPush, navigated });
    await sentOnInsideItsArea({ tapToast: eventAction.listeners.click, dismissed, url: '/calendar' });
    Object.assign(globalThis, { __closeModal: async () => !keepsForm });

    // An origin this client does not know has no page: a tap keeps the reminder.
    pending = [{ id: 104, entity_type: 'from_a_newer_server', entity_id: 7, entity_title: null }];
    refresh();
    await settle();
    const unknownToast = container.children.at(-1);
    assert.equal(notifications.at(-1).onclick, undefined);
    unknownToast.children[1].listeners.click();
    await settle();
    assert.notEqual(unknownToast.removed, true);
    assert.equal(dismissed.length, 3);
    assert.deepEqual(navigated, ['/health/fasting', '/health/fasting', '/tasks']);
    unknownToast.children[2].listeners.click();
    await settle();
    assert.equal(unknownToast.removed, true);
    assert.equal(dismissed.at(-1), '/reminders/104/dismiss');

    await mealReminderLeadsToItsMeal({ notifications, navigated, setPending: (rows) => { pending = rows; }, refresh });

    await routineTurnsRepeatOnce({ notifications, setPending: (rows) => { pending = rows; }, refresh });

    await everyOriginLeadsWhereItsPushLeads({ container, notifications, navigated, setPending: (rows) => { pending = rows; }, refresh });

    // Nobody is signed in: the answer says so, and the worker loads the address at once (#3834).
    stop();
    signedIn = false;
    navigated.length = 0;
    assert.equal(tapPush('/tasks'), false);
    await settle();
    assert.deepEqual(navigated, []);
  } finally {
    stop();
    globalThis.setTimeout = realSetTimeout;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    delete globalThis.__apiStub;
    Reflect.deleteProperty(globalThis, '__closeModal');
    if (hadLocation) Object.defineProperty(globalThis, 'location', hadLocation);
    else delete globalThis.location;
    delete globalThis.Notification;
    if (hadServiceWorker) Object.defineProperty(navigator, 'serviceWorker', hadServiceWorker);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
    delete globalThis.window;
    delete globalThis.document;
  }
});
