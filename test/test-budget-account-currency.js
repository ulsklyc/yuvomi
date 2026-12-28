/**
 * Tests: the currency of an account is chosen in its dialog (#3785)
 * Module: public/pages/budget/dialogs/account.ts, public/pages/budget/entry-actions.ts
 *
 * The real page over test/budget-harness.js: the dialog is drawn, filled and saved, and the
 * test reads what it shows and what it sends.
 *
 * Run: npm run test:budget-account-currency
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, accountRow, settle } from './budget-harness.js';
import { event, set, writes, konto, buchung } from './budget-dialog-fixtures.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

/** The values of the options of a select. */
const options = (/** @type {FakeEl} */ panel, /** @type {string} */ id) => [...panel.querySelectorAll(`#${id} option`)].map((o) => o.getAttribute('value'));
/** The dialog of a new account. */
async function newAccount(/** @type {Page} */ page) {
  (await konto()).openAccountModal(null);
  await settle(20);
  return page.dialog();
}
/** The dialog of the first account. */
async function editAccount(/** @type {Page} */ page) {
  (await konto()).openAccountModal(page.state.accounts[0]);
  return page.dialog();
}


const YEN_ACCOUNT = [accountRow({ id: 5, name: 'Tokyo', currency: 'JPY', starting_balance: 1000 })];
const chosen = (/** @type {FakeEl} */ panel, /** @type {string} */ id) => /** @type {any} */ (panel.querySelector(`#${id}`)).value;
const choose = (/** @type {FakeEl} */ panel, /** @type {string} */ currency) => {
  set(panel, 'am-currency', currency);
  const el = /** @type {any} */ (panel.querySelector('#am-currency'));
  el.dispatchEvent(event('change', el));
};
const sent = (/** @type {Page} */ page) => writes(page).map(([method, path, body]) => [`${method} ${path}`, /** @type {any} */ (body).currency]);

test('#3785: a new account follows the household currency unless one is chosen', async () => {
  for (const [currency, want] of /** @type {const} */ ([['', null], ['JPY', 'JPY']])) {
    await withBudget({ entries: [], accounts: [] }, async (page) => {
      const panel = await newAccount(page);
      assert.equal(options(panel, 'am-currency')[0], '', 'the household currency stands first');
      assert.ok(options(panel, 'am-currency').includes('JPY'));
      assert.equal(chosen(panel, 'am-currency'), '');
      set(panel, 'am-name', 'Bar');
      if (currency) choose(panel, currency);
      await page.tap('#am-save');
      assert.deepEqual(sent(page), [['POST /budget/accounts', want]]);
      assert.deepEqual(page.confirms, []);
    });
  }
});

test('#3785: the amount fields of the account dialog follow the chosen currency', async () => {
  await withBudget({ entries: [], accounts: [] }, async (page) => {
    const panel = await newAccount(page);
    set(panel, 'am-name', 'Bar');
    choose(panel, 'JPY');
    assert.equal(panel.querySelector('#am-balance-unit')?.textContent, '¥');
    assert.equal(/** @type {any} */ (panel.querySelector('#am-credit-limit')).placeholder, '0');
    set(panel, 'am-balance', '12,50');
    await page.tap('#am-save');
    assert.deepEqual(page.fieldErrors.map((e) => e.field), ['am-balance'], 'yen have no hundredths');
    assert.deepEqual(writes(page), []);
  });
});

test('#3785: editing an account without touching the currency does not send it', async () => {
  await withBudget({ entries: [], accounts: YEN_ACCOUNT }, async (page) => {
    const panel = await editAccount(page);
    assert.equal(chosen(panel, 'am-currency'), 'JPY');
    await page.tap('#am-save');
    assert.deepEqual(sent(page), [['PUT /budget/accounts/5', undefined]]);
    assert.deepEqual(page.confirms, []);
  });
});

test('#3785: another currency for an existing account is asked about first', async () => {
  for (const confirm of [false, true]) {
    await withBudget({ entries: [], accounts: YEN_ACCOUNT }, async (page) => {
      const g = /** @type {any} */ (globalThis);
      /** @type {string[]} */
      const asked = [];
      g.__confirmOverModal = async (/** @type {string} */ question, /** @type {any} */ opts) => {
        asked.push(question);
        assert.equal(opts.closeOnConfirm, false, 'the form stays for a refused save');
        return confirm;
      };
      const panel = await editAccount(page);
      choose(panel, 'USD');
      await page.tap('#am-save');
      await settle(40);
      assert.deepEqual(asked, ['budget.accountCurrencyChangeConfirm{"currency":"USD"}']);
      delete g.__confirmOverModal;
      assert.deepEqual(sent(page), confirm ? [['PUT /budget/accounts/5', 'USD']] : []);
      if (confirm) assert.ok(page.asked.some((path) => path.startsWith('/budget/summary?month=2026-10')), 'the totals are read again');
    });
  }
});

test('#3785: a stored currency the list does not carry stays chosen', async () => {
  await withBudget({ entries: [], accounts: [accountRow({ id: 5, name: 'Old', currency: 'XYZ1' })] }, async (page) => {
    const panel = await editAccount(page);
    assert.equal(chosen(panel, 'am-currency'), 'XYZ1');
    await page.tap('#am-save');
    assert.deepEqual(sent(page), [['PUT /budget/accounts/5', undefined]]);
  });
});

test('#3785: confirming an expected booking checks the amount in the currency of its account', async () => {
  const expected = entryRow({ id: 41, title: 'Rent', amount: -12000, category: 'housing', date: '2026-10-03', is_pending: 1, account_id: 5 });
  await withBudget({ entries: [expected], accounts: YEN_ACCOUNT }, async (page) => {
    (await buchung()).openConfirmBookingModal(41);
    await settle(20);
    const panel = await page.dialog();
    set(panel, 'cb-amount', '12000,50');
    await page.tap('#cb-save');
    assert.deepEqual(page.fieldErrors.map((e) => e.field), ['cb-amount']);
    assert.deepEqual(writes(page), []);
  });
});

test('#3785: a stored balance that fits the new currency is not refused for its zeros', async () => {
  const accounts = [accountRow({ id: 5, name: 'Swiss', currency: 'CHF', starting_balance: 10 })];
  await withBudget({ entries: [], accounts }, async (page) => {
    const g = /** @type {any} */ (globalThis);
    g.__confirmOverModal = async () => true;
    const panel = await editAccount(page);
    choose(panel, 'JPY');
    assert.equal(/** @type {any} */ (panel.querySelector('#am-balance')).value, '10');
    await page.tap('#am-save');
    await settle(40);
    delete g.__confirmOverModal;
    assert.deepEqual(page.fieldErrors, []);
    assert.deepEqual(sent(page), [['PUT /budget/accounts/5', 'JPY']]);
  });
});
