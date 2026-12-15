import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACCOUNT_TYPES,
  normalizeAccountSort,
  normalizeAccountGroup,
  sortAccounts,
  groupAccounts,
} from '../public/utils/account-order.js';

// Reuse the project's small browser environment instead of maintaining a second stub.
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();

/** @type {Map<string, string>} */
const storage = new Map();
globalThis.localStorage = {
  get length() { return storage.size; },
  clear: () => storage.clear(),
  getItem: (key) => storage.get(key) ?? null,
  key: (index) => [...storage.keys()][index] ?? null,
  setItem: (key, value) => { storage.set(key, String(value)); },
  removeItem: (key) => { storage.delete(key); },
};
const { __test: budgetUi } = await import('../public/pages/budget.js');

const accounts = [
  { id: 1, name: 'Zulu', type: 'savings', sort_order: 0, current_balance: 10 },
  { id: 2, name: 'alpha', type: 'credit', sort_order: 1, current_balance: -20 },
  { id: 3, name: 'Beta', type: 'cash', sort_order: 2, current_balance: 30 },
  { id: 4, name: 'alpha', type: 'credit', sort_order: 3, current_balance: -40 },
  { id: 5, name: 'Legacy', type: 'unknown', sort_order: 4, current_balance: 50 },
];

test('account view normalization falls back to the unchanged default', () => {
  assert.equal(normalizeAccountSort('name'), 'name');
  assert.equal(normalizeAccountSort('unexpected'), 'default');
  assert.equal(normalizeAccountGroup('type'), 'type');
  assert.equal(normalizeAccountGroup('unexpected'), 'none');
});

test('default order is server order and name order is localized, stable and non-mutating', () => {
  const original = [...accounts];
  assert.deepEqual(sortAccounts(accounts, 'default').map((a) => a.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(accounts, original);
  assert.deepEqual(sortAccounts(accounts, 'name', 'en').map((a) => a.id), [2, 4, 3, 5, 1]);
  assert.deepEqual(accounts, original, 'the input remains unchanged after name sorting');
});

test('type grouping follows the known type order and folds unknown types into other', () => {
  const sections = groupAccounts(accounts, { sort: 'name', group: 'type', locale: 'en' });
  assert.deepEqual(sections.map((s) => s.type), ['savings', 'cash', 'credit', 'other']);
  assert.deepEqual(sections.map((s) => s.accounts.map((a) => a.id)), [[1], [3], [2, 4], [5]]);
  assert.deepEqual(ACCOUNT_TYPES, ['checking', 'savings', 'cash', 'credit', 'investment', 'other']);
  assert.deepEqual(groupAccounts([], { group: 'type' }), [], 'empty groups are omitted');
});

test('account view preferences are normalized and stored only in this browser', () => {
  const previous = { ...budgetUi.state };
  const previousSort = localStorage.getItem('yuvomi:budget:account-sort');
  const previousGroup = localStorage.getItem('yuvomi:budget:account-group');
  try {
    Object.assign(budgetUi.state, { accountSort: null, accountGroup: null });
    budgetUi.setAccountViewSort('name');
    budgetUi.toggleAccountViewGroup();
    assert.equal(budgetUi.accountViewSort(), 'name');
    assert.equal(budgetUi.accountViewGroup(), 'type');
    assert.equal(localStorage.getItem('yuvomi:budget:account-sort'), 'name');
    assert.equal(localStorage.getItem('yuvomi:budget:account-group'), 'type');
    budgetUi.setAccountViewSort('invalid');
    assert.equal(budgetUi.accountViewSort(), 'default');
  } finally {
    Object.assign(budgetUi.state, previous);
    if (previousSort == null) localStorage.removeItem('yuvomi:budget:account-sort');
    else localStorage.setItem('yuvomi:budget:account-sort', previousSort);
    if (previousGroup == null) localStorage.removeItem('yuvomi:budget:account-group');
    else localStorage.setItem('yuvomi:budget:account-group', previousGroup);
  }
});

test('ledger menu keeps All accounts above grouped options and the selected archived account visible', () => {
  const previous = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, {
      accounts: [
        { id: 20, name: 'Current', type: 'checking', archived: 0 },
        { id: 21, name: 'Archived card', type: 'credit', archived: 1 },
      ],
      accountFilterId: 21,
      accountSort: 'default',
      accountGroup: 'type',
    });
    const html = budgetUi.ledgerViewMenuHtml();
    assert.ok(html.includes('data-account-group="type"'));
    assert.ok(html.includes('Archived card'));
    assert.ok(html.includes('data-account-sort="name"'));
    const allIndex = html.indexOf('data-ledger-account=""');
    const currentIndex = html.indexOf('data-ledger-account="20"');
    const archivedIndex = html.indexOf('data-ledger-account="21"');
    assert.ok(allIndex >= 0 && allIndex < currentIndex && currentIndex < archivedIndex);
  } finally {
    Object.assign(budgetUi.state, previous);
  }
});

test('Accounts tab and ledger menu share order, expose controls and keep tools outside the scroller', () => {
  const previous = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, {
      accounts: accounts.map((a) => ({ ...a, archived: 0 })),
      accountFilterId: null,
      accountSort: 'name',
      accountGroup: 'type',
      accountsShowArchived: false,
      entries: [],
    });
    const page = budgetUi.renderAccountsPage();
    assert.ok(page.includes('id="budget-account-view-sort"'));
    assert.ok(page.includes('id="budget-account-view-group"'));
    assert.equal([...page.matchAll(/<section class="budget-accounts__group">/g)].length, 4);
    assert.ok(page.indexOf('Zulu') < page.indexOf('Beta')
      && page.indexOf('Beta') < page.indexOf('alpha')
      && page.indexOf('alpha') < page.indexOf('Legacy'),
    'groups follow type order and names are sorted within each group');
    const tools = budgetUi.listToolsMenuHtml();
    assert.ok(tools.includes('budget-ledger-accounts'));
    assert.ok(tools.indexOf('budget-ledger-accounts') < tools.indexOf('budget-manage-categories'));
    assert.equal(budgetUi.state.accountsShowArchived, false);
    assert.ok(page.includes('Legacy'), 'unknown account types remain visible under other');
  } finally {
    Object.assign(budgetUi.state, previous);
  }
});
