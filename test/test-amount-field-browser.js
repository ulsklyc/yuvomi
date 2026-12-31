/**
 * Module: the amount field (D1) in the component harness (#3391)
 * Purpose: what a user of any amount field can rely on, held once in a real browser: the shared
 *          block (utils/amount-field.ts, utils/money.ts) drawn and read in the household's number
 *          region, and three dialogs for what only a save path decides (what is sent, which amounts
 *          a stored record may keep, a tariff field that is switched off).
 *          That every page uses the block is structural: test:tree-rules-js, lint MONEY-NUMBER and
 *          DECIMAL-SWAP.
 * Run: npm run test:amount-field-browser (builds the test layout first, hangs in
 *      test:document-guards and in the CI job `renderer-browser`).
 */

import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const FIELD = '/utils/amount-field.js';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;
/** What the page tried to write: `[method, path, body]`. @type {Array<[string, string, any]>} */
let writes = [];

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness);
  components.page.on('request', (req) => {
    if (req.method() === 'GET') return;
    writes.push([req.method(), new URL(req.url()).pathname, JSON.parse(req.postData() || 'null')]);
  });
});

beforeEach(() => { writes = []; });

afterEach(async () => {
  await components.clear();
  assert.deepEqual(components.takeErrors(), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

/** @param {string} locale the household's number region */
const region = (locale) => components.page.evaluate((l) => localStorage.setItem('yuvomi-number-locale', l), locale);

/**
 * Draws one field of the block and reads it the way every save path does.
 * @param {string} currency
 * @param {{ value?: number | string, typed?: string, original?: number }} [opts]
 * @returns {Promise<{ shown: string, problem: string, value: number | null, sent: string }>}
 *   `problem`: the sentence at the field, '' when the amount may be saved
 */
function field(currency, opts = {}) {
  return /** @type {any} */ (components.render(FIELD, async (root, mod, cur, { value = '', typed, original }) => {
    const money = await import(/** @type {string} */ ('/utils/money.js'));
    root.insertAdjacentHTML('beforeend', mod.amountFieldHtml({ id: 'a', currency: cur, value }));
    const input = /** @type {HTMLInputElement} */ (root.querySelector('#a'));
    const shown = input.value;
    if (typed !== undefined) input.value = typed;
    const error = mod.amountFieldError(input, cur, { original: original ?? null });
    return { shown, problem: error ? error[1] : '', value: money.parseAmountInput(input.value), sent: money.toAmountDecimalString(input.value) };
  }, currency, opts));
}

test('the server gets a dot decimal, and only the decimal separator becomes the dot', async () => {
  for (const [locale, typed, sent] of [['de-DE', '12,50', '12.50'], ['en-US', '12.50', '12.50'], ['ar-EG', '١٢٫٥٠', '12.50']]) {
    await region(locale);
    const got = await field('EUR', { typed });
    assert.deepEqual([got.problem, got.sent, got.value], ['', sent, 12.5], `${locale} ${typed}`);
  }
  // The grouping sign of the region is refused, never read as a decimal point.
  for (const [locale, typed] of [['en-US', '1,000'], ['de-DE', '1.000'], ['de-DE', '1.000,50']]) {
    await region(locale);
    const got = await field('EUR', { typed });
    assert.deepEqual([got.sent, got.value], ['', null], `${locale} ${typed}`);
    assert.notEqual(got.problem, '', `${locale} ${typed}: named at the field`);
  }
});

test('a stored amount opens unrounded, in the digits of its currency', async () => {
  for (const [locale, currency, value, shown] of /** @type {const} */ ([
    ['de-DE', 'EUR', 200, '200,00'], ['en-US', 'EUR', '12.5', '12.50'], ['de-DE', 'JPY', 1300, '1300'],
    ['de-DE', 'JPY', 12.345, '12,345'], ['de-DE', 'KWD', 1.5, '1,500'], ['de-DE', 'EUR', '90071992547409.91', '90071992547409,91'],
  ])) {
    await region(locale);
    assert.equal((await field(currency, { value })).shown, shown, `${locale} ${currency} ${value}`);
  }
});

test('the grid check counts the decimals as written, without a tolerance', async () => {
  await region('de-DE');
  // 131072.02 * 100 is 13107201.999999998: a check on the scaled number refuses it.
  assert.equal((await field('EUR', { typed: '131072,02' })).problem, '');
  // A tolerance would let these pass.
  for (const [currency, typed] of [['EUR', '1,0000000000001'], ['EUR', '12,500'], ['JPY', '12,5']]) {
    assert.notEqual((await field(currency, { typed })).problem, '', `${currency} ${typed}`);
  }
  assert.equal((await field('KWD', { typed: '12,345' })).problem, '');
});

/** Submits the open dialog's form and lets the save path run. @param {string} form */
async function submit(form) {
  await components.page.evaluate(async (selector) => {
    /** @type {HTMLFormElement} */ (document.querySelector(selector)).requestSubmit();
    await new Promise((done) => setTimeout(done, 200));
  }, form);
}

/** Sets values as a user would leave them. @param {Record<string, string>} values selector -> value */
const type = (values) => components.page.evaluate((entries) => {
  for (const [selector, value] of entries) {
    const control = /** @type {HTMLInputElement} */ (document.querySelector(selector));
    control.value = value;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }
}, Object.entries(values));

/** Waits for the dialog, whose fields may be drawn after its first frame. @param {string} selector */
const drawn = (selector) => components.page.waitForSelector(selector, { timeout: 5000 });

test('a payment typed with the region comma leaves as a dot-decimal string', async () => {
  await region('de-DE');
  const path = '/api/v1/split-expenses/groups/1/settlements';
  components.hold('POST', path);
  await components.render('/pages/split-expenses/dialogs/settlement.js', async (_root, mod) => {
    const { state } = await import(/** @type {string} */ ('/pages/split-expenses/state.js'));
    Object.assign(state, {
      activeGroupId: 1, activityGroupId: 1, user: { id: 1 },
      groups: [{ id: 1, name: 'Flat', default_currency: 'EUR' }],
      groupMembers: [{ id: 1, display_name: 'Ana' }, { id: 2, display_name: 'Ben' }],
      members: [], balances: { simplified_debts: [] }, meta: { currencies: ['EUR'] },
    });
    mod.openSettlementModal();
  });
  await drawn('#split-settlement-form [name="amount"]');
  await type({ '#split-settlement-form [name="payee_id"]': '2', '#split-settlement-form [name="amount"]': '1.234' });
  await submit('#split-settlement-form');
  assert.equal(writes.length, 0, 'a grouped amount is not sent');
  await type({ '#split-settlement-form [name="amount"]': '12,50' });
  await submit('#split-settlement-form');
  assert.deepEqual(writes.map(([method, to, body]) => [method, to, body.amount]), [['POST', path, '12.50']]);
});

/**
 * Opens the edit dialog of a subscription that stores `amount`, types `typed` if given, saves.
 * @param {number} amount @param {string} [typed]
 * @returns {Promise<unknown[]>} the amounts sent
 */
async function saveSubscription(amount, typed) {
  await region('de-DE');
  components.hold('PUT', '/api/v1/budget/subscriptions/7');
  await components.render('/pages/subscriptions/dialogs/subscription.js', async (_root, mod, stored) => {
    mod.openSubscriptionModal({
      id: 7, name: 'Video', amount: stored, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1,
      next_payment_date: '2030-01-01', status: 'active', visibility: 'all',
    });
  }, amount);
  await drawn('#subscription-amount');
  if (typed !== undefined) await type({ '#subscription-amount': typed });
  writes = [];
  await submit('#subscription-form');
  const sent = /** @type {any[]} */ (writes).map(([, , body]) => body.amount);
  await components.clear();
  return sent;
}

test('an untouched stored amount stays saveable, a new one off the grid does not', async () => {
  assert.deepEqual(await saveSubscription(12.345), [12.345], 'untouched');
  assert.deepEqual(await saveSubscription(12.345, '12,346'), [], 'typed anew');
});

test('a subscription may cost nothing, not less', async () => {
  assert.deepEqual(await saveSubscription(9.99, '0'), [0]);
  assert.deepEqual(await saveSubscription(9.99, '-1'), []);
});

test('the tariff field of the other rate type is switched off and takes no part in the check', async () => {
  await region('en-US');
  components.hold('POST', '/api/v1/housekeeping/worker');
  await components.render('/pages/housekeeping/dialogs/staff.js', async (_root, mod) => {
    const { state } = await import(/** @type {string} */ ('/pages/housekeeping/state.js'));
    state.canManageWorkers = true;
    mod.openStaffModal({ id: 3, display_name: 'Maria', rate_type: 'daily', daily_rate: 45, hourly_rate: 20 }, null);
  });
  await drawn('[name="daily_rate"]');
  const fields = () => components.page.evaluate(() => ['daily_rate', 'hourly_rate'].map((name) => {
    const input = /** @type {HTMLInputElement} */ (document.querySelector(`[name="${name}"]`));
    return [input.value, input.disabled, input.willValidate];
  }));
  assert.deepEqual(await fields(), [['45.00', false, true], ['20.00', true, false]], 'on open');
  // A half-typed daily rate is left behind, then the type changes.
  await type({ '[name="daily_rate"]': '12,3456.7' });
  await type({ '[name="rate_type"]': 'hourly' });
  assert.deepEqual((await fields()).map(([, disabled, checked]) => [disabled, checked]), [[true, false], [false, true]], 'after the switch');
  await submit('#housekeeping-worker-form');
  assert.deepEqual(writes.map(([, , body]) => [body.daily_rate, body.hourly_rate]), [[45, 20]], 'saved, with the stored daily rate');
});
