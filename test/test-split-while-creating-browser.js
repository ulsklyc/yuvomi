/**
 * Test: split an expense while creating it, in the browser (#2592)
 * Purpose: the switch in the new-entry dialog, the group field of the handover,
 *          and that a repeated submit creates nothing twice, a payment included. The real budget
 *          page in real Chrome with the real routers, like
 *          test-budget-refusals-browser.js.
 * Run: npm run test:split-while-creating-browser
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { fileURLToPath } from 'node:url';
import { serveTs, LIT_IMPORT_MAP } from './serve-public.js';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const dbmod = await import('../server/db.js');
const { default: splitRouter } = await import('../server/routes/split-expenses/index.ts');
const { default: idempotency } = await import('../server/middleware/idempotency.js');
const { default: budgetRouter } = await import('../server/routes/budget.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { todayKey } = await import('../server/utils/timezone.js');
const db = dbmod.get();
const A = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('a','Anna','x','admin')").run().lastInsertRowid;
const TODAY = todayKey(db);

const B = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('b','Ben','x','member')").run().lastInsertRowid;
const C = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('c','Cem','x','member')").run().lastInsertRowid;
/**
 * @param {string} name
 * @param {(number | bigint)[]} members
 */
function group(name, members) {
  const id = Number(db.prepare("INSERT INTO expense_groups (name, type, default_currency, status, created_by) VALUES (?, 'general', 'EUR', 'active', ?)").run(name, A).lastInsertRowid);
  members.forEach((/** @type {number | bigint} */ uid, /** @type {number} */ i) => db.prepare('INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, ?, ?)').run(id, uid, i ? 'guest' : 'owner'));
  return id;
}
const HOME = group('Home', [A, B]);
const TRIP = group('Trip', [A, C]);
// The group used last belongs to the account, not to the device.
const LAST_GROUP = `yuvomi-split-last-group:${A}`;
// The answer to the next POST of this path is lost after the server has saved.
let loseNextAnswer = '';
// The next member list of a split group fails.
let failMembers = false;
// How the next member lists answer, one after the other: how late, and whether they fail.
/** @type {{ delay: number, fail?: boolean }[]} */
let memberAnswers = [];
// The upload of a receipt fails.
let failUpload = false;
// How long the answer to GET /split-expenses/groups takes.
let groupsDelay = 0;
// How late the next answers to it come, one after the other.
/** @type {number[]} */
let groupsAnswers = [];
// The next answer to the group list or to the dashboard is a failure.
let failNext = '';
// How long the answer to GET /split-expenses/dashboard takes.
let dashboardDelay = 0;

/** @type {any} */
let server;
/** @type {string} */
let baseUrl;
/** @type {any} */
let browser;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', (/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    req.authUserId = A; req.authRole = 'admin'; req.session = { userId: A };
    next();
  });
  app.use('/api/v1', (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    if (failNext && req.method === 'GET' && req.path === failNext) {
      failNext = '';
      return res.status(500).json({ error: 'boom', code: 500 });
    }
    if (groupsAnswers.length && req.method === 'GET' && req.path === '/split-expenses/groups') return setTimeout(next, groupsAnswers.shift());
    if (groupsDelay && req.method === 'GET' && req.path === '/split-expenses/groups') return setTimeout(next, groupsDelay);
    if (dashboardDelay && req.path === '/split-expenses/dashboard') return setTimeout(next, dashboardDelay);
    if (failMembers && req.method === 'GET' && /^\/split-expenses\/groups\/\d+\/members$/.test(req.path)) {
      failMembers = false;
      return res.status(500).json({ error: 'boom', code: 500 });
    }
    if (memberAnswers.length && req.method === 'GET' && /^\/split-expenses\/groups\/\d+\/members$/.test(req.path)) {
      const { delay, fail } = /** @type {{ delay: number, fail?: boolean }} */ (memberAnswers.shift());
      return setTimeout(() => (fail ? res.status(500).json({ error: 'boom', code: 500 }) : next()), delay);
    }
    if (req.method === 'POST' && req.path === '/documents') {
      const id = Number(db.prepare(`INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, created_by)
        VALUES ('Receipt', 'receipt.txt', 'text/plain', 1, 'x', ?)`).run(A).lastInsertRowid);
      return setTimeout(() => (failUpload ? res.status(500).json({ error: 'boom', code: 500 }) : res.status(201).json({ data: { id, name: 'Receipt' } })), 700);
    }
    if (req.method === 'POST' && loseNextAnswer && req.path.startsWith(loseNextAnswer)) {
      loseNextAnswer = '';
      res.json = () => res.status(502).type('text').send('Bad Gateway');
    }
    next();
  });
  // Before the routers, as in server/index.js.
  app.use('/api/v1', idempotency);
  app.get('/api/v1/preferences', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: { currency: 'EUR', budget_mode: 'shared' } }));
  app.get('/api/v1/family/members', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [{ id: A, display_name: 'Anna' }, { id: B, display_name: 'Ben' }, { id: C, display_name: 'Cem' }] }));
  // The central error handler answers the 400 of validateRequest() as JSON (#2810).
  app.use('/api/v1/budget', budgetRouter, createErrorHandler({ warn: () => {}, error: () => {} }));
  app.use('/api/v1/split-expenses', splitRouter, createErrorHandler({ warn: () => {}, error: () => {} }));
  app.use('/api/v1', (/** @type {any} */ _req, /** @type {any} */ res) => res.json({ data: [] }));
  app.get('/__budget-probe.html', (/** @type {any} */ _req, /** @type {any} */ res) => res.type('html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">${LIT_IMPORT_MAP}<link rel="stylesheet" href="/styles/tokens.css"></head>
<body><main id="c"></main><script type="module">
  import { initI18n } from '/i18n.js';
  import { setPermissions } from '/permissions.ts';
  import '/components/datepicker/index.ts';
  await initI18n();
  setPermissions({ admin: true, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
  const { render } = await import('/pages/budget/index.ts');
  // Die Seite betreten - und, fuer #1593, noch einmal: das Modul bleibt geladen,
  // sein Zustand auch, genau wie beim Wechsel zu einer anderen Seite und zurueck.
  window.__enter = () => render(document.getElementById('c'), { user: { id: ${A}, role: 'admin' } });
  window.__toasts = [];
  window.yuvomi = { ...(window.yuvomi ?? {}), showToast: (message, kind) => { window.__toasts.push({ message, kind }); } };
  await window.__enter();
  window.__ready = true;
</script></body></html>`));
  // showToast ist ein Modul (utils/toast-show.ts); die Sonde liest Rueckmeldungen
  // aber an ihrem window.yuvomi.showToast-Stub - derselbe Weg wie im Loader
  // (test-browser-loader.mjs), der Rest des Moduls bleibt echt (?echt).
  app.get('/utils/toast-show.ts', (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => (req.query.echt === undefined
    ? res.type('text/javascript').send(`export * from '/utils/toast-show.ts?echt';
export const showToast = (...args) => window.yuvomi?.showToast?.(...args);`)
    : next()));
  app.use(serveTs(PUBLIC));
  app.use(express.static(PUBLIC));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.on('listening', () => resolve(undefined)));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

const waitToast = (/** @type {any} */ page) => page.waitForFunction(() => /** @type {any} */ (window).__toasts.length > 0, { timeout: 5000 });
const setValue = (/** @type {any} */ page, /** @type {string} */ selector, /** @type {string} */ value, event = 'input') => page.$eval(selector, (/** @type {HTMLInputElement} */ el, /** @type {string} */ v, /** @type {string} */ ev) => {
  el.value = v;
  el.dispatchEvent(new Event(ev, { bubbles: true }));
}, value, event);

/**
 * @param {(page: any) => Promise<any>} probe
 * @param {{ lastGroup?: number | null, stored?: Record<string, string> }} [options]
 */
async function withPage(probe, { lastGroup = null, stored = {} } = {}) {
  const page = await browser.newPage();
  /** @type {string[]} */
  const errors = [];
  page.on('pageerror', (/** @type {Error} */ e) => errors.push(e.message));
  try {
    await page.evaluateOnNewDocument((/** @type {Record<string, string>} */ entries) => {
      localStorage.clear();
      for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value);
    }, { ...stored, ...(lastGroup ? { [LAST_GROUP]: String(lastGroup) } : {}) });
    await page.goto(`${baseUrl}/__budget-probe.html`);
    await page.waitForFunction(() => /** @type {any} */ (window).__ready === true, { timeout: 20000 });
    const result = await probe(page);
    assert.deepEqual(errors, [], 'no errors in the page');
    return result;
  } finally {
    await page.close();
  }
}

const count = (/** @type {string} */ table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const counts = () => [count('budget_entries'), count('expenses')];
const wipe = () => db.exec('DELETE FROM expenses; DELETE FROM budget_entries; DELETE FROM idempotency_keys');
const press = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {HTMLElement} */ el) => el.click());
const value = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {HTMLInputElement} */ el) => el.value);
const hidden = (/** @type {any} */ page, /** @type {string} */ selector) => page.$eval(selector, (/** @type {HTMLElement} */ el) => el.hidden);
/** The names of the ticked participants of the dialog. */
const sharers = (/** @type {any} */ page, /** @type {string} */ root) => page.$$eval(`${root} input[name="participants"]`, (/** @type {HTMLInputElement[]} */ inputs) => inputs
  .filter((i) => i.checked).map((i) => Number(i.value)).sort((x, y) => x - y));
const waitRows = (/** @type {any} */ page, /** @type {string} */ root, /** @type {number | bigint} */ userId) => page.waitForFunction(
  (/** @type {string} */ sel) => Boolean(document.querySelector(sel)), { timeout: 5000 }, `${root} input[name="participants"][value="${userId}"]`,
);

async function openNewExpense(/** @type {any} */ page) {
  await press(page, '#fab-new-budget');
  await page.waitForSelector('#bm-split:not([hidden])', { timeout: 5000 });
  await setValue(page, '#bm-title', 'Dinner');
  await setValue(page, '#bm-amount', '10');
  await setValue(page, '#bm-category', 'food', 'change');
  await setValue(page, '#bm-subcategory', 'restaurants_bars', 'change');
}

test('the switch preselects the group used last, saves both and remembers the chosen group', async () => {
  wipe();
  const seen = await withPage(async (page) => {
    await openNewExpense(page);
    const closed = await hidden(page, '#bm-split-fields');
    await press(page, '#bm-split-on');
    await waitRows(page, '#bm-split', C);
    const preselected = await value(page, '#bm-split-group');
    await setValue(page, '#bm-split-group', String(HOME), 'change');
    await waitRows(page, '#bm-split', B);
    const beforeSave = counts();
    await press(page, '#bm-save');
    await waitToast(page);
    return {
      closed, preselected, beforeSave,
      remembered: await page.evaluate((/** @type {string} */ key) => localStorage.getItem(key), LAST_GROUP),
    };
  }, { lastGroup: TRIP });
  assert.deepEqual(seen, { closed: true, preselected: String(TRIP), beforeSave: [0, 0], remembered: String(HOME) });
  assert.deepEqual(counts(), [1, 1]);
  const expense = db.prepare('SELECT group_id, budget_category, budget_subcategory, amount_minor FROM expenses').get();
  assert.deepEqual({ ...expense }, { group_id: HOME, budget_category: 'food', budget_subcategory: 'restaurants_bars', amount_minor: 1000 });
});

test('income and recurring entries offer no split, and a switched-on split does not travel with them', async () => {
  wipe();
  const seen = await withPage(async (page) => {
    await openNewExpense(page);
    await press(page, '#bm-split-on');
    await waitRows(page, '#bm-split', B);
    await press(page, '#bm-recurring');
    const recurring = await hidden(page, '#bm-split');
    await press(page, '#bm-recurring');
    const back = await hidden(page, '#bm-split');
    await press(page, '[data-tab-id="income"]');
    const income = await hidden(page, '#bm-split');
    await setValue(page, '#bm-category', await page.$eval('#bm-category', (/** @type {HTMLSelectElement} */ el) => [...el.options].find((/** @type {HTMLOptionElement} */ o) => o.value)?.value ?? ''), 'change');
    await setValue(page, '#bm-subcategory', await page.$eval('#bm-subcategory', (/** @type {HTMLSelectElement} */ el) => [...el.options].find((/** @type {HTMLOptionElement} */ o) => o.value)?.value ?? ''), 'change');
    await press(page, '#bm-save');
    await waitToast(page);
    return { recurring, back, income };
  });
  assert.deepEqual(seen, { recurring: true, back: false, income: true });
  assert.deepEqual(counts(), [1, 0]);
});

test('a second tap after a lost answer creates nothing twice', async () => {
  wipe();
  await withPage(async (page) => {
    await openNewExpense(page);
    await press(page, '#bm-split-on');
    await waitRows(page, '#bm-split', B);
    loseNextAnswer = '/budget';
    await press(page, '#bm-save');
    await page.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('#bm-save')).disabled), { timeout: 5000 });
    assert.deepEqual(counts(), [1, 1], 'precondition: the first request saved both');
    await press(page, '#bm-save');
    await page.waitForFunction(() => !document.querySelector('#bm-save'), { timeout: 5000 });
  });
  assert.deepEqual(counts(), [1, 1]);
});

test('the handover of a saved entry asks for the group, carries both categories and waits for the confirmation', async () => {
  wipe();
  const id = db.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by, owner_id, visibility)
    VALUES ('Fuel', -30, 'food', 'groceries', ?, ?, ?, 'shared')`).run(TODAY, A, A).lastInsertRowid;
  db.prepare('INSERT INTO budget_entry_responsibles (entry_id, user_id) VALUES (?, ?)').run(id, A);
  const seen = await withPage(async (page) => {
    await press(page, `#budget-list .budget-entry[data-id="${id}"]`);
    await page.waitForSelector('#bm-to-split, #budget-read-edit', { timeout: 5000 });
    if (!await page.$('#bm-to-split')) await press(page, '#budget-read-edit');
    await page.waitForSelector('#bm-to-split', { timeout: 5000 });
    await press(page, '#bm-to-split');
    await page.waitForSelector('#split-handover-group', { timeout: 5000 });
    const start = {
      group: await value(page, '#split-handover-group'),
      category: await value(page, '#split-expense-form [name="budget_category"]'),
      subcategory: await value(page, '#split-expense-form [name="budget_subcategory"]'),
    };
    await setValue(page, '#split-handover-group', String(HOME), 'change');
    await waitRows(page, '#split-expense-form', B);
    await page.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('#split-save-expense')).disabled), { timeout: 5000 });
    const afterChange = await sharers(page, '#split-expense-form');
    const beforeSave = count('expenses');
    await press(page, '#split-save-expense');
    await page.waitForFunction(() => !document.querySelector('#split-expense-form'), { timeout: 5000 });
    return { start, afterChange, beforeSave };
  }, { lastGroup: TRIP });
  assert.deepEqual(seen, {
    start: { group: String(TRIP), category: 'food', subcategory: 'groceries' },
    afterChange: [Number(A)],
    beforeSave: 0,
  });
  const expense = db.prepare('SELECT group_id, budget_category, budget_subcategory FROM expenses').get();
  assert.deepEqual({ ...expense }, { group_id: HOME, budget_category: 'food', budget_subcategory: 'groceries' });
});

test('without the members of the group nothing is saved, and choosing again loads them', async () => {
  wipe();
  await withPage(async (page) => {
    await openNewExpense(page);
    failMembers = true;
    await press(page, '#bm-split-on');
    await waitToast(page);
    await press(page, '#bm-save');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(counts(), [0, 0]);
    assert.equal(await page.$eval('#bm-save', (/** @type {HTMLButtonElement} */ el) => el.disabled), false);
    assert.equal(await page.$eval('#bm-split-group', (/** @type {HTMLElement} */ el) => el.getAttribute('aria-invalid')), 'true');
    await setValue(page, '#bm-split-group', String(HOME), 'change');
    await waitRows(page, '#bm-split', B);
    await press(page, '#bm-save');
    await page.waitForFunction(() => !document.querySelector('#bm-save'), { timeout: 5000 });
  });
  assert.deepEqual(counts(), [1, 1]);
});

test('a last-used group that is gone is not preselected', async () => {
  wipe();
  const preselected = await withPage(async (page) => {
    await openNewExpense(page);
    await press(page, '#bm-split-on');
    await waitRows(page, '#bm-split', A);
    return value(page, '#bm-split-group');
  }, { lastGroup: 999 });
  assert.ok([String(HOME), String(TRIP)].includes(preselected), preselected);
});

/** Opens the handover dialog of a new saved entry that Anna is responsible for. */
async function openHandover(/** @type {any} */ page) {
  await press(page, `#budget-list .budget-entry[data-id="${savedEntry}"]`);
  await page.waitForSelector('#budget-read-edit', { timeout: 5000 });
  await press(page, '#budget-read-edit');
  await page.waitForSelector('#bm-to-split', { timeout: 5000 });
  await press(page, '#bm-to-split');
  await page.waitForSelector('#split-handover-group', { timeout: 5000 });
}

let savedEntry = 0;
function saveEntry() {
  savedEntry = Number(db.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by, owner_id, visibility)
    VALUES ('Fuel', -30, 'food', 'groceries', ?, ?, ?, 'shared')`).run(TODAY, A, A).lastInsertRowid);
  db.prepare('INSERT INTO budget_entry_responsibles (entry_id, user_id) VALUES (?, ?)').run(savedEntry, A);
}

test('the handover creates one split expense on a double submit', async () => {
  wipe();
  saveEntry();
  await withPage(async (page) => {
    await openHandover(page);
    await page.$eval('#split-save-expense', (/** @type {HTMLButtonElement} */ el) => { el.click(); el.click(); });
    await page.waitForFunction(() => !document.querySelector('#split-expense-form'), { timeout: 5000 });
  });
  assert.equal(count('expenses'), 1);
});

test('the handover creates one split expense when the answer is lost and it is sent again', async () => {
  wipe();
  saveEntry();
  await withPage(async (page) => {
    await openHandover(page);
    loseNextAnswer = '/split-expenses/groups/';
    await press(page, '#split-save-expense');
    await waitToast(page);
    assert.equal(count('expenses'), 1, 'precondition: the first request saved it');
    await press(page, '#split-save-expense');
    await page.waitForFunction(() => !document.querySelector('#split-expense-form'), { timeout: 5000 });
  });
  assert.equal(count('expenses'), 1);
});

test('the handover lists the members of the preselected group, not the household', async () => {
  wipe();
  saveEntry();
  const rows = await withPage(async (page) => {
    await openHandover(page);
    return page.$$eval('#split-expense-form input[name="participants"]', (/** @type {HTMLInputElement[]} */ inputs) => inputs.map((i) => Number(i.value)));
  }, { lastGroup: TRIP });
  assert.deepEqual(rows, [Number(A), Number(C)]);
});

test('the handover opens when the first of its two draws gets its answers last', async (t) => {
  t.after(() => { groupsAnswers = []; memberAnswers = []; });
  wipe();
  saveEntry();
  const rows = await withPage(async (page) => {
    groupsAnswers = [600];
    memberAnswers = [{ delay: 1200 }, { delay: 1500 }];
    await openHandover(page);
    return page.$$eval('#split-expense-form input[name="participants"]', (/** @type {HTMLInputElement[]} */ inputs) => inputs.map((i) => Number(i.value)));
  }, { lastGroup: TRIP });
  assert.deepEqual(rows, [Number(A), Number(C)]);
});

test('the handover opens when another load of the group starts while it loads', async (t) => {
  t.after(() => { memberAnswers = []; });
  wipe();
  saveEntry();
  const rows = await withPage(async (page) => {
    // Both draws of the handover, then the load that overtakes them (an ended undo window does this).
    memberAnswers = [{ delay: 900 }, { delay: 900 }, { delay: 1500 }];
    const opened = openHandover(page);
    await page.waitForSelector('#split-groups', { timeout: 5000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    await page.evaluate(async () => {
      const { loadGroupData } = await import(/** @type {any} */ ('/pages/split-expenses/data.ts'));
      void loadGroupData();
    });
    await opened;
    return page.$$eval('#split-expense-form input[name="participants"]', (/** @type {HTMLInputElement[]} */ inputs) => inputs.map((i) => Number(i.value)));
  }, { lastGroup: TRIP });
  assert.deepEqual(rows, [Number(A), Number(C)]);
});

test('groups that arrive late leave an untouched dialog untouched, and a typed one changed', async (t) => {
  groupsDelay = 700;
  t.after(() => { groupsDelay = 0; });
  for (const typed of [false, true]) {
    const open = await withPage(async (page) => {
      await press(page, '#fab-new-budget');
      await page.waitForSelector('#bm-title', { timeout: 5000 });
      if (typed) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await setValue(page, '#bm-title', 'Dinner');
      }
      await page.waitForSelector('#bm-split:not([hidden])', { timeout: 5000 });
      await page.keyboard.press('Escape');
      await new Promise((resolve) => setTimeout(resolve, 600));
      return Boolean(await page.$('.modal-panel'));
    });
    assert.equal(open, typed, typed ? 'typed text still asks' : 'nothing typed, nothing to discard');
  }
});

test('the group another account used last on this device is not preselected', async () => {
  wipe();
  const preselected = [];
  for (const id of [HOME, TRIP]) {
    preselected.push(await withPage(async (page) => {
      await openNewExpense(page);
      return value(page, '#bm-split-group');
    }, { stored: { [`yuvomi-split-last-group:${B}`]: String(id), 'yuvomi-split-last-group': String(id) } }));
  }
  assert.equal(preselected[0], preselected[1], 'the choice of the other account decides nothing');
});

test('a group that cannot be loaded in the handover leaves the one before, in the dialog and behind it', async () => {
  wipe();
  saveEntry();
  const seen = await withPage(async (page) => {
    await openHandover(page);
    failMembers = true;
    await setValue(page, '#split-handover-group', String(HOME), 'change');
    await waitToast(page);
    const state = {
      group: await value(page, '#split-handover-group'),
      members: await page.$$eval('#split-expense-form input[name="participants"]', (/** @type {HTMLInputElement[]} */ inputs) => inputs.map((i) => Number(i.value))),
      saveOff: await page.$eval('#split-save-expense', (/** @type {HTMLButtonElement} */ el) => el.disabled),
    };
    // The page behind the dialog: a new expense belongs to the group it shows.
    const behind = await page.evaluate(async () => {
      const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
      return { active: split.activeGroupId, loaded: split.groupMembers.length };
    });
    return { ...state, ...behind };
  }, { lastGroup: TRIP });
  assert.deepEqual(seen, { group: String(TRIP), members: [Number(A), Number(C)], saveOff: false, active: TRIP, loaded: 2 });
});

test('a group chosen again while its first load still runs: only the second one counts', async (t) => {
  t.after(() => { memberAnswers = []; });
  for (const fail of [true, false]) {
    wipe();
    saveEntry();
    const seen = await withPage(async (page) => {
      await openHandover(page);
      const saveOff = () => page.$eval('#split-save-expense', (/** @type {HTMLButtonElement} */ el) => el.disabled);
      memberAnswers = [{ delay: 500, fail }, { delay: 0 }, { delay: 1500 }];
      for (const id of [HOME, TRIP, HOME]) {
        await setValue(page, '#split-handover-group', String(id), 'change');
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      await new Promise((resolve) => setTimeout(resolve, 800));
      const between = { group: await value(page, '#split-handover-group'), saveOff: await saveOff() };
      await page.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('#split-save-expense')).disabled), { timeout: 5000 });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const behind = await page.evaluate(async () => {
        const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
        return { active: split.activeGroupId, loaded: split.groupMembers.map((/** @type {any} */ m) => Number(m.user_id ?? m.id)) };
      });
      return {
        between,
        group: await value(page, '#split-handover-group'),
        members: await page.$$eval('#split-expense-form input[name="participants"]', (/** @type {HTMLInputElement[]} */ inputs) => inputs.map((i) => Number(i.value))),
        ...behind,
      };
    }, { lastGroup: TRIP });
    // The page behind keeps its group until the expense is saved.
    assert.deepEqual(seen, { between: { group: String(HOME), saveOff: true }, group: String(HOME), members: [Number(A), Number(B)], active: TRIP, loaded: [Number(A), Number(C)] }, fail ? 'the first one fails' : 'the first one is overtaken');
  }
});

test('the group cannot change while a receipt of the handover uploads: the expense stays in the one it was split in', async (t) => {
  t.after(() => { failUpload = false; });
  for (const fail of [false, true]) {
    wipe();
    saveEntry();
    failUpload = fail;
    const after = await withPage(async (page) => {
      await openHandover(page);
      await page.evaluate(() => {
        const input = /** @type {HTMLInputElement} */ (document.querySelector('#split-expense-form [data-doc-attach-input]'));
        const files = new DataTransfer();
        files.items.add(new File(['x'], 'receipt.txt', { type: 'text/plain' }));
        input.files = files.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await press(page, '#split-save-expense');
      await new Promise((resolve) => setTimeout(resolve, 200));
      const locked = await page.$$eval('#split-handover-group, #split-save-expense', (/** @type {HTMLInputElement[]} */ els) => els.map((el) => el.disabled));
      assert.deepEqual(locked, [true, true], 'neither the group nor Save while the receipt uploads');
      // What a person can do: a disabled field does not change.
      await page.$eval('#split-handover-group', (/** @type {HTMLSelectElement} */ el, /** @type {string} */ v) => {
        if (el.disabled) return;
        el.value = v;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, String(HOME));
      await page.waitForFunction(() => !document.querySelector('#split-expense-form') || /** @type {any} */ (window).__toasts.length > 0, { timeout: 5000 });
      return page.evaluate(() => (/** @type {HTMLSelectElement | null} */ (document.querySelector('#split-handover-group')))?.disabled ?? 'closed');
    }, { lastGroup: TRIP });
    assert.equal(after, fail ? false : 'closed', 'after a failed upload the group can be chosen again');
    assert.deepEqual(db.prepare('SELECT group_id FROM expenses').all().map((/** @type {any} */ e) => e.group_id), fail ? [] : [TRIP]);
  }
});

/** As a late answer to the search does it: the list of the page is another one, and so is its group. */
const pageGoesTo = (/** @type {any} */ page, /** @type {number} */ only) => page.evaluate(async (/** @type {number} */ id) => {
  const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
  const { loadGroupData } = await import(/** @type {any} */ ('/pages/split-expenses/data.ts'));
  split.groups = split.groups.filter((/** @type {any} */ g) => g.id === id);
  split.activeGroupId = id;
  await loadGroupData();
}, only);
/** The group the page is on, whether its list knows it, and what it draws. */
const pageGroup = (/** @type {any} */ page) => page.evaluate(async () => {
  const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
  return {
    active: split.activeGroupId,
    listed: split.groups.some((/** @type {any} */ g) => g.id === split.activeGroupId),
    drawn: document.querySelector('.split-group--active')?.getAttribute('data-group-id') ?? null,
    settle: Boolean(document.querySelector('#split-settle')),
  };
});
const dialogClosed = (/** @type {any} */ page) => page.waitForFunction(() => !document.querySelector('#split-expense-form'), { timeout: 5000 });
/** Closes the dialog without saving, past the question about the filled fields. */
const discard = (/** @type {any} */ page) => page.evaluate(async () => {
  const { closeModal } = await import(/** @type {any} */ ('/components/modal/index.ts'));
  await closeModal({ force: true });
});
/** The next expense of the page opens and lands in `groupId`. */
async function addNext(/** @type {any} */ page, /** @type {number} */ groupId) {
  db.exec('DELETE FROM expenses');
  await press(page, '#fab-new-budget');
  await page.waitForSelector('#split-expense-form', { timeout: 5000 });
  await setValue(page, '#split-expense-form [name="title"]', 'Next');
  await setValue(page, '#split-expense-form [name="amount"]', '8');
  await press(page, '#split-save-expense');
  await dialogClosed(page);
  assert.deepEqual(db.prepare('SELECT group_id FROM expenses').all().map((/** @type {any} */ e) => e.group_id), [groupId]);
}

test('the page behind loads while the handover changes its group: the chosen group arrives, and the page can draw the one it is on', async (t) => {
  t.after(() => { memberAnswers = []; });
  for (const save of [true, false]) {
    wipe();
    saveEntry();
    await withPage(async (page) => {
      await openHandover(page);
      memberAnswers = [{ delay: 400 }];
      await setValue(page, '#split-handover-group', String(HOME), 'change');
      await new Promise((resolve) => setTimeout(resolve, 100));
      await pageGoesTo(page, TRIP);
      await page.waitForFunction(() => !(/** @type {HTMLButtonElement} */ (document.querySelector('#split-save-expense')).disabled), { timeout: 3000 });
      assert.equal(await value(page, '#split-handover-group'), String(HOME));
      assert.deepEqual(await page.$$eval('#split-expense-form input[name="participants"]', (/** @type {HTMLInputElement[]} */ inputs) => inputs.map((i) => Number(i.value))), [Number(A), Number(B)]);
      // Saved, the page shows the group of the expense; cancelled, it stays where it was.
      const on = save ? HOME : TRIP;
      if (save) await press(page, '#split-save-expense');
      else await discard(page);
      await dialogClosed(page);
      await page.waitForFunction((/** @type {string} */ id) => document.querySelector('.split-group--active')?.getAttribute('data-group-id') === id, { timeout: 5000 }, String(on));
      assert.deepEqual(db.prepare('SELECT group_id FROM expenses').all().map((/** @type {any} */ e) => e.group_id), save ? [HOME] : []);
      assert.deepEqual(await pageGroup(page), { active: on, listed: true, drawn: String(on), settle: true }, save ? 'saved' : 'cancelled');
      await addNext(page, on);
    }, { lastGroup: TRIP });
  }
});

test('a new expense lands in the group its dialog was opened in, even when the page behind has gone to another', async () => {
  wipe();
  saveEntry();
  await withPage(async (page) => {
    await openHandover(page);
    await discard(page);
    await dialogClosed(page);
    await press(page, '#fab-new-budget');
    await page.waitForSelector('#split-expense-form', { timeout: 5000 });
    await setValue(page, '#split-expense-form [name="title"]', 'Tent');
    await setValue(page, '#split-expense-form [name="amount"]', '8');
    await pageGoesTo(page, HOME);
    await press(page, '#split-save-expense');
    await dialogClosed(page);
  }, { lastGroup: TRIP });
  assert.deepEqual(db.prepare('SELECT group_id FROM expenses').all().map((/** @type {any} */ e) => e.group_id), [TRIP]);
});

test('a group still on screen but gone from the list that has just arrived opens nothing', async () => {
  wipe();
  saveEntry();
  await withPage(async (page) => {
    await openHandover(page);
    await discard(page);
    await dialogClosed(page);
    await pageGoesTo(page, TRIP);
    await press(page, `#split-groups [data-group-id="${HOME}"]`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const { active, listed } = await pageGroup(page);
    assert.deepEqual({ active, listed }, { active: TRIP, listed: true });
    await addNext(page, TRIP);
  }, { lastGroup: TRIP });
});

test('after the save of the handover the page is on its group at once, with its members, and a search that hides it ends', async (t) => {
  t.after(() => { dashboardDelay = 0; });
  for (const searched of [false, true]) {
    wipe();
    saveEntry();
    dashboardDelay = 0;
    await withPage(async (page) => {
      await openHandover(page);
      await setValue(page, '#split-handover-group', String(HOME), 'change');
      await waitRows(page, '#split-expense-form', B);
      if (searched) {
        await setValue(page, '#split-group-search', 'Trip');
        await page.waitForFunction((/** @type {number} */ id) => !document.querySelector(`#split-groups [data-group-id="${id}"]`), { timeout: 5000 }, HOME);
      }
      dashboardDelay = 1500;
      await press(page, '#split-save-expense');
      await dialogClosed(page);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const seen = await page.evaluate(async () => {
        const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
        return {
          active: split.activeGroupId, members: split.groupMembers.map((/** @type {any} */ m) => Number(m.user_id ?? m.id)),
          query: split.query, field: (/** @type {HTMLInputElement} */ (document.querySelector('#split-group-search'))).value, groups: split.groups.length,
        };
      });
      assert.deepEqual(seen, { active: HOME, members: [Number(A), Number(B)], query: '', field: '', groups: 2 }, searched ? 'under a search' : 'in the open list');
    }, { lastGroup: TRIP });
  }
});

/**
 * After a load that failed: the page is on `groupId` with its members, its list has the group, it says so once,
 * and the button for a new expense opens the dialog of that group.
 */
async function standsOn(/** @type {any} */ page, /** @type {number} */ groupId, /** @type {(number | bigint)[]} */ members, /** @type {string} */ what) {
  await page.waitForFunction(() => /** @type {any} */ (window).__unhandled.length > 0, { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const seen = await page.evaluate(async () => {
    const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
    return {
      active: split.activeGroupId, loaded: split.activityGroupId, status: split.groupStatus,
      members: split.groupMembers.map((/** @type {any} */ m) => Number(m.user_id ?? m.id)),
      listed: split.groups.some((/** @type {any} */ g) => g.id === split.activeGroupId),
      drawn: Number(/** @type {HTMLElement | null} */ (document.querySelector('#split-groups .split-group--active'))?.dataset.groupId),
      tab: /** @type {HTMLElement} */ (document.querySelector('#split-status-filter [aria-checked="true"]')).dataset.tabId,
      failures: /** @type {any} */ (window).__unhandled.length,
    };
  });
  assert.deepEqual(seen, {
    active: groupId, loaded: groupId, status: 'active', members: members.map(Number), listed: true, drawn: groupId, tab: 'active', failures: 1,
  }, what);
  await press(page, '#fab-new-budget');
  await page.waitForSelector('#split-expense-form', { timeout: 5000 });
  assert.deepEqual(await sharers(page, '#split-expense-form'), members.map(Number), what);
  await discard(page);
  await dialogClosed(page);
}
/** The shell shows a rejection nobody caught as a toast (shell/router/global-events.ts); the probe has no shell and counts them. */
const countUnhandled = (/** @type {any} */ page) => page.evaluate(() => {
  /** @type {any} */ (window).__unhandled = [];
  window.addEventListener('unhandledrejection', (e) => { e.preventDefault(); /** @type {any} */ (window).__unhandled.push(String(e.reason)); });
});

test('a group, a filter or a search whose load fails leaves the page on the group whose data it shows', async (t) => {
  t.after(() => { memberAnswers = []; failNext = ''; });
  const fails = {
    'the group': async (/** @type {any} */ page) => {
      memberAnswers = [{ delay: 0, fail: true }];
      await press(page, `#split-groups [data-group-id="${HOME}"]`);
    },
    'the list of the filter': async (/** @type {any} */ page) => {
      failNext = '/split-expenses/groups';
      await press(page, '#split-status-filter [data-tab-id="archived"]');
    },
    'the list of the search': async (/** @type {any} */ page) => {
      failNext = '/split-expenses/groups';
      await setValue(page, '#split-group-search', 'Home');
    },
    'the group the search found': async (/** @type {any} */ page) => {
      memberAnswers = [{ delay: 0, fail: true }];
      await setValue(page, '#split-group-search', 'Home');
    },
  };
  for (const [what, fail] of Object.entries(fails)) {
    wipe();
    saveEntry();
    await withPage(async (page) => {
      await openHandover(page);
      await discard(page);
      await dialogClosed(page);
      await countUnhandled(page);
      await fail(page);
      await standsOn(page, TRIP, [A, C], what);
    }, { lastGroup: TRIP });
  }
});

test('a saved handover whose reload fails leaves the page on one group, with its dialogs alive', async (t) => {
  t.after(() => { memberAnswers = []; failNext = ''; });
  for (const [what, fail, stands, members] of /** @type {[string, () => void, number, (number | bigint)[]][]} */ ([
    ['the dashboard', () => { failNext = '/split-expenses/dashboard'; }, HOME, [A, B]],
    ['the group', () => { memberAnswers = [{ delay: 0, fail: true }]; }, TRIP, [A, C]],
  ])) {
    wipe();
    saveEntry();
    await withPage(async (page) => {
      await openHandover(page);
      await setValue(page, '#split-handover-group', String(HOME), 'change');
      await waitRows(page, '#split-expense-form', B);
      await countUnhandled(page);
      fail();
      await press(page, '#split-save-expense');
      await dialogClosed(page);
      await standsOn(page, stands, members, what);
    }, { lastGroup: TRIP });
    assert.equal(count('expenses'), 1, what);
  }
});

test('an earlier answer to the group search does not replace the later one', async (t) => {
  t.after(() => { groupsDelay = 0; });
  wipe();
  saveEntry();
  await withPage(async (page) => {
    await openHandover(page);
    await discard(page);
    await dialogClosed(page);
    const search = (/** @type {string} */ query) => page.evaluate(async (/** @type {string} */ q) => {
      const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
      const { loadGroups } = await import(/** @type {any} */ ('/pages/split-expenses/data.ts'));
      split.query = q;
      await loadGroups();
      return split.groups.length;
    }, query);
    groupsDelay = 600;
    const slow = search('Home');
    await new Promise((resolve) => setTimeout(resolve, 150));
    groupsDelay = 0;
    assert.equal(await search(''), 2, 'precondition: both groups without a search');
    assert.equal(await slow, 2);
    assert.equal((await pageGroup(page)).active, TRIP);
  }, { lastGroup: TRIP });
});

test('a restored group becomes the one of the page only once the list has it', async (t) => {
  t.after(() => { dashboardDelay = 0; db.prepare("UPDATE expense_groups SET status = 'active'").run(); });
  wipe();
  saveEntry();
  await withPage(async (page) => {
    await openHandover(page);
    await discard(page);
    await dialogClosed(page);
    db.prepare("UPDATE expense_groups SET status = 'archived' WHERE id = ?").run(TRIP);
    dashboardDelay = 500;
    // The list of the active groups has just arrived, without the one that is being restored.
    await page.evaluate(async (/** @type {{ home: number, trip: number }} */ { home, trip }) => {
      const { state: split } = await import(/** @type {any} */ ('/pages/split-expenses/state.ts'));
      const { restoreGroup } = await import(/** @type {any} */ ('/pages/split-expenses/group-actions.ts'));
      split.groups = split.groups.filter((/** @type {any} */ g) => g.id === home);
      split.activeGroupId = home;
      /** @type {any} */ (window).__restored = restoreGroup(trip);
    }, { home: HOME, trip: TRIP });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const { active: during, listed } = await pageGroup(page);
    assert.deepEqual({ during, listed }, { during: HOME, listed: true });
    await page.evaluate(() => /** @type {any} */ (window).__restored);
    assert.deepEqual(await pageGroup(page), { active: TRIP, listed: true, drawn: String(TRIP), settle: true });
  }, { lastGroup: TRIP });
});

/** Ben has paid 25 for both: the payment dialog opens with Anna's debt of 12.50 filled in. */
async function openPayment(/** @type {any} */ page) {
  await press(page, '#budget-tab-split-expenses');
  await page.waitForSelector('#split-settle:not([disabled])', { timeout: 5000 });
  await press(page, '#split-settle');
  await page.waitForSelector('#split-settlement-form', { timeout: 5000 });
}
const paymentClosed = (/** @type {any} */ page) => page.waitForFunction(() => !document.querySelector('#split-settlement-form'), { timeout: 5000 });
async function oweBen() {
  wipe();
  db.exec('DELETE FROM settlements');
  const res = await fetch(`${baseUrl}/api/v1/split-expenses/groups/${HOME}/expenses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Dinner', amount: '25.00', currency: 'EUR', payer_id: Number(B), split_method: 'equal', expense_date: TODAY, participants: [Number(A), Number(B)] }),
  });
  assert.equal(res.status, 201, await res.text());
}

test('a double tap registers one payment', async () => {
  await oweBen();
  await withPage(async (page) => {
    await openPayment(page);
    await page.$eval('#split-save-settlement', (/** @type {HTMLButtonElement} */ el) => { el.click(); el.click(); });
    await paymentClosed(page);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }, { lastGroup: HOME });
  assert.equal(count('settlements'), 1);
});

test('a payment whose answer is lost can be sent again and is registered once', async () => {
  await oweBen();
  await withPage(async (page) => {
    await openPayment(page);
    loseNextAnswer = '/split-expenses/groups/';
    await press(page, '#split-save-settlement');
    await waitToast(page);
    assert.equal(count('settlements'), 1, 'precondition: the first request saved it');
    await press(page, '#split-save-settlement');
    await paymentClosed(page);
  }, { lastGroup: HOME });
  assert.equal(count('settlements'), 1);
});
