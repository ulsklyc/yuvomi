/**
 * Tests: Betraege eines Kontos in dessen Waehrung - Buchungsdialog und
 * Kontoseite (#2302)
 * Module: public/pages/budget/
 *
 * ENTSCHEIDUNG (Ulas, 27.10.2026): Ein Betrag auf einem Konto in Fremdwaehrung
 * steht in der Waehrung des Kontos. Der Buchungsdialog zeigt deshalb die
 * Einheit des gewaehlten Kontos und prueft die Stellen nach ihr; die Kontoseite
 * schreibt Saldo, Startsaldo und verfuegbaren Rahmen in der Kontowaehrung. Das
 * Nettovermoegen ueber mehrere Waehrungen ist eine Naeherung in der
 * Budget-Waehrung ("≈", Kursdatum darunter); fehlt ein Kurs, steht die Summe
 * je Waehrung da.
 *
 * Ausfuehren: npm run test:account-currency-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountedMarkup } from './lit-markup.js';

global.HTMLElement = class HTMLElement {};
global.customElements = { define() {}, get() { return undefined; } };
global.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, yuvomi: {} };
global.document = {
  getElementById: () => null,
  createElement: () => Object.assign(new global.HTMLElement(), {
    style: {}, setAttribute() {}, appendChild() {}, addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
  }),
  addEventListener() {},
  documentElement: { lang: 'de' },
};
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

const { budgetDoor: budgetUi } = await import('./budget-door.js');
const { formatMoney, currencySymbol, amountPlaceholder } = await import('../public/utils/money.ts');

const ACCOUNTS = [
  { id: 1, name: 'Giro', type: 'checking', currency: null, current_balance: 100, starting_balance: 10, archived: 0 },
  { id: 2, name: 'Tokio', type: 'checking', currency: 'JPY', current_balance: 5000, starting_balance: 1000, archived: 0 },
  { id: 3, name: 'Chase', type: 'credit', currency: 'USD', current_balance: -40, starting_balance: 0, archived: 0, credit_limit: 500, available_limit: 460 },
];

function withState(patch, fn) {
  const before = { ...budgetUi.state };
  Object.assign(budgetUi.state, { currency: 'EUR', accounts: ACCOUNTS, ...patch });
  try { return fn(); } finally { Object.assign(budgetUi.state, before); }
}

/** Der Buchungsdialog als Markup - openModal ist im Loader ein Griff (__openModal). */
function dialog(entry) {
  const prev = globalThis.__openModal;
  let last = null;
  globalThis.__openModal = (o) => { last = o; };
  try {
    withState({
      month: '2026-06', members: [], budgetMode: 'shared',
      meta: { expenseCategories: [{ key: 'food', name: 'Essen' }], incomeCategories: [], subcategories: {} },
    }, () => budgetUi.openBudgetModal(entry ? { mode: 'edit', entry } : { mode: 'create' }));
  } finally {
    if (prev === undefined) delete globalThis.__openModal; else globalThis.__openModal = prev;
  }
  // Seit Budget PR 2c zeichnet der Dialog per mount.
  return mountedMarkup(last ?? {});
}

/** Ein Panel aus Attrappen fuer genau die Felder, die der Dialog liest. */
function fakePanel(accountValue, amountValue = '') {
  const fields = {
    '#bm-account': { value: accountValue, listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } },
    '#bm-amount': { value: amountValue, placeholder: '' },
    '#bm-amount-unit': { textContent: '' },
  };
  return { fields, querySelector: (sel) => fields[sel] ?? null };
}

test('Dialog: eine Buchung auf dem JPY-Konto zeigt Yen-Einheit und Yen-Platzhalter', () => {
  const html = dialog({ id: 7, title: 'Ramen', amount: -1200, category: 'food', subcategory: '', date: '2026-06-03', account_id: 2 });
  assert.ok(html.includes(`id="bm-amount-unit">${currencySymbol('JPY')}<`), 'die Einheit des Kontos, nicht €');
  assert.ok(html.includes(`placeholder="${amountPlaceholder('JPY')}"`));
});

test('Dialog: ohne Konto bleibt die Budget-Waehrung', () => {
  const html = dialog(null);
  assert.ok(html.includes(`id="bm-amount-unit">${currencySymbol('EUR')}<`));
});

test('Dialog: die Kontowahl stellt Einheit und Platzhalter um', () => {
  withState({}, () => {
    const panel = fakePanel('');
    budgetUi.bindEntryAccountCurrency(panel);
    panel.fields['#bm-account'].value = '3';
    panel.fields['#bm-account'].listeners.change();
    assert.equal(panel.fields['#bm-amount-unit'].textContent, currencySymbol('USD'));
    assert.equal(panel.fields['#bm-amount'].placeholder, amountPlaceholder('USD'));
    panel.fields['#bm-account'].value = '';
    panel.fields['#bm-account'].listeners.change();
    assert.equal(panel.fields['#bm-amount-unit'].textContent, currencySymbol('EUR'));
  });
});

test('Dialog: die Stellen werden nach der Waehrung des gewaehlten Kontos geprueft', () => {
  withState({}, () => {
    const values = { title: 'x', category: 'food', subcategory: '', date: '2026-06-03' };
    const amountError = (account) => budgetUi.entryFormErrors(fakePanel(account, '12,50'), values)
      .find((e) => e && e[0]?.value === '12,50');
    assert.ok(amountError('2'), '12,50 Yen gibt es nicht');
    assert.equal(amountError('1'), undefined, '12,50 € schon');
  });
});

test('Kontoseite: Saldo und Rahmen stehen in der Kontowaehrung; der Startsaldo steht im Auszug, nicht in der Zeile (R24)', () => {
  const html = withState({ netWorth: 0, netWorthInfo: { approx: false, ratesAt: null, byCurrency: [] } },
    () => budgetUi.renderAccountsPage());
  assert.ok(html.includes(formatMoney(5000, 'JPY')), 'Saldo des Yen-Kontos in Yen');
  assert.ok(!html.includes(formatMoney(1000, 'JPY')), 'kein Startsaldo in der Zeile (Critique G4-Budget-P3-1)');
  assert.doesNotMatch(html, /budget\.startingBalanceShort/);
  // R24 E2: das Nettovermoegen ist EINE Kurzzeile oben in jeder Breite, keine Leistenkarte.
  assert.match(html, /class="row-carrier budget-glance budget-glance--lead budget-glance--everywhere"/);
  assert.doesNotMatch(html, /metric-grid--rail/);
  assert.ok(html.indexOf('budget-glance--everywhere') < html.indexOf('budget-accounts__list'), 'die Zahl steht ueber den Konten');
  // Der Startsaldo im Kopf des Kontoauszugs: test:budget-dialogs (Budget PR 3c).
  assert.ok(html.includes(formatMoney(460, 'USD')), 'verfuegbarer Rahmen in Dollar');
  assert.ok(html.includes(formatMoney(100, 'EUR')), 'das Konto ohne eigene Waehrung in der Budget-Waehrung');
  assert.ok(!html.includes(formatMoney(5000, 'EUR')), 'kein Yen-Betrag mit Euro-Zeichen');
});

test('Kontoseite: das Nettovermoegen ueber Kurse ist als Naeherung gekennzeichnet', () => {
  const html = withState({
    netWorth: 145.5, netWorthInfo: { approx: true, ratesAt: '2026-10-27T08:00:00Z', byCurrency: [] },
  }, () => budgetUi.renderAccountsPage());
  assert.match(html, /class="budget-glance__value[^"]*">≈ /, 'die Kurzzeile traegt das ≈');
  assert.match(html, /class="budget-glance__flow">[^<]+</, 'daneben der Hinweis mit dem Kursdatum');
  assert.match(html, /budget\.netWorthApproxNote|27\.10\.2026/);
});

test('Kontoseite: ohne Kurs steht die Summe je Waehrung, keine Gesamtzahl', () => {
  const html = withState({
    netWorth: null,
    netWorthInfo: { approx: false, ratesAt: null, byCurrency: [{ currency: 'EUR', amount: 100 }, { currency: 'USD', amount: -40 }] },
  }, () => budgetUi.renderAccountsPage());
  assert.ok(html.includes(`${formatMoney(100, 'EUR')} · ${formatMoney(-40, 'USD')}`), 'die Summe je Waehrung in der Kurzzeile');
  assert.doesNotMatch(html, /class="metric-card/, 'keine Karte, keine erfundene Gesamtzahl');
  assert.match(html, /budget\.netWorthPerCurrencyNote/);
});

// --------------------------------------------------------------------------
// Die gefilterte Uebersicht (#2302, Stufe c)
// --------------------------------------------------------------------------

const SUMMARY = { income: 1000, expenses: -400, balance: 600, transfers: 50, transfers_in: 20, byCategory: [] };

test('Filter: ohne Kontofilter bleibt die Budget-Waehrung, mit Filter gilt die des Kontos', () => {
  withState({ accountFilterId: null }, () => assert.equal(budgetUi.viewCurrency(), 'EUR'));
  withState({ accountFilterId: 2 }, () => assert.equal(budgetUi.viewCurrency(), 'JPY'));
  withState({ accountFilterId: 1 }, () => assert.equal(budgetUi.viewCurrency(), 'EUR', 'Konto ohne eigene Waehrung'));
});

test('Filter: Bilanz-Kurzzeile und Umbuchungskarte stehen zusammen in der Kontowaehrung', () => {
  const glance = withState({ accountFilterId: 3 }, () => budgetUi.balanceGlance(SUMMARY, { expensesOnly: false, forecast: false, balanceTone: '' }));
  for (const n of [600, 1000, 400]) {
    assert.ok(glance.includes(formatMoney(n, 'USD').replace('-', '')) || glance.includes(formatMoney(n, 'USD')), `${n} in USD`);
  }
  assert.ok(!glance.includes(currencySymbol('EUR')), 'kein Euro-Zeichen im Kontofilter');
  const transfers = withState({ accountFilterId: 3 }, () => budgetUi.transferSummary(SUMMARY));
  assert.ok(transfers.includes(currencySymbol('USD')), 'Eingang und Ausgang in USD');
  assert.ok(!transfers.includes(currencySymbol('EUR')));
});

test('Filter: das Kategoriediagramm folgt der Kontowaehrung', () => {
  const rows = [{ category: 'food', income: 0, expenses: -400, total: -400 }];
  const filtered = withState({ accountFilterId: 2 }, () => budgetUi.renderCategoryBars(rows));
  assert.ok(filtered.includes(currencySymbol('JPY')), 'Yen im Diagramm des Yen-Kontos');
  assert.ok(!filtered.includes(currencySymbol('EUR')));
  const plain = withState({ accountFilterId: null }, () => budgetUi.renderCategoryBars(rows));
  assert.ok(plain.includes(currencySymbol('EUR')), 'ungefiltert in der Budget-Waehrung');
});

test('Liste: eine Buchung steht in der Waehrung ihres Kontos', () => {
  const rows = withState({ accountFilterId: null, month: '2026-06', members: [] }, () => budgetUi.entryRows([
    { id: 1, title: 'Ramen', amount: -1200, category: 'food', subcategory: '', date: '2026-06-03', account_id: 2, responsible_users: [], attachments: [] },
    { id: 2, title: 'Brot', amount: -3, category: 'food', subcategory: '', date: '2026-06-03', account_id: 1, responsible_users: [], attachments: [] },
  ]));
  assert.ok(rows.includes(currencySymbol('JPY')), 'die Yen-Buchung in Yen');
  assert.ok(rows.includes(currencySymbol('EUR')), 'die Giro-Buchung in Euro');
});

// Jede Karte der Bilanz in der Waehrung des Kontos misst test:budget-dialogs an der
// gezeichneten Seite (Budget PR 3c).

test('Filter: die Vergleichszeile unter einer Karte steht in derselben Waehrung', () => {
  const trend = withState({ accountFilterId: 3 }, () => budgetUi.renderTrend(1100, 1000, 'Mai'));
  assert.ok(trend.includes(currencySymbol('USD')), trend);
  assert.ok(!trend.includes(currencySymbol('EUR')));
});

// --------------------------------------------------------------------------
// Sums over accounts in several currencies (#3785)
// --------------------------------------------------------------------------

const RATED = ACCOUNTS.map((a) => (a.id === 2 ? { ...a, household_rate: 0.006 } : a.id === 3 ? { ...a, household_rate: null } : a));
const booking = (/** @type {number} */ id, /** @type {number} */ account_id, /** @type {number} */ amount, extra = {}) => ({
  id, account_id, amount, title: `B${id}`, category: 'food', subcategory: '', date: '2026-06-03', ...extra,
});

test('Tage, Unterkategorien, Filterzeile: umgerechnet, ohne Kurs in eigener Waehrung daneben', () => {
  withState({ accounts: RATED }, () => {
    const rows = [booking(1, 1, -500), booking(2, 2, -20000)];
    assert.equal(budgetUi.sumText(rows, 'total'), formatMoney(620, 'EUR'));
    assert.equal(budgetUi.sumText([...rows, booking(3, 3, -40)], 'total'), `${formatMoney(620, 'EUR')} · ${formatMoney(40, 'USD')}`);
    assert.equal(budgetUi.sumText([booking(3, 3, -40)], 'total'), formatMoney(40, 'USD'), 'kein 0 € davor');
    assert.equal(budgetUi.sumText([], 'total'), formatMoney(0, 'EUR'));
  });
  withState({ accounts: RATED, accountFilterId: 2 }, () => {
    assert.equal(budgetUi.sumText([booking(2, 2, -20000)], 'total'), formatMoney(20000, 'JPY'), 'im Kontofilter die Kontowaehrung');
  });
});

test('Loeschen rechnet eine Buchung mit dem Betrag heraus, mit dem sie in der Bilanz steht', () => {
  withState({ accounts: RATED }, () => {
    const summary = { month: '2026-06', income: 0, expenses: -620, balance: -620, byCategory: [{ category: 'food', income: 0, expenses: -620, total: -620 }] };
    assert.equal(budgetUi.summaryWith(summary, [booking(2, 2, -20000)], -1).expenses, -500);
    assert.equal(budgetUi.summaryWith(summary, [booking(3, 3, -40)], -1).expenses, -620, 'ohne Kurs stand sie nie darin');
    // The accounts did not load: nobody knows in which currency the amount is.
    const unknown = budgetUi.summaryWith({ ...summary, pending: { count: 1, income: 0, expenses: -5 } }, [booking(9, 99, -20000), { ...booking(10, 99, -20000), is_pending: 1 }], -1);
    assert.equal(unknown.expenses, -620, 'the total waits for the server');
    assert.deepEqual([unknown.pending.count, unknown.pending.expenses], [0, -5], 'only the count is certain');
  });
});

test('Der Hinweis nennt das Kursdatum und jeden Betrag ohne Kurs', async () => {
  const { conversionText } = await import('../public/utils/budget-conversion.ts');
  const { formatSignedAmount } = await import('../public/utils/money.ts');
  assert.equal(conversionText(undefined), '');
  assert.match(conversionText({ approx: true, rates_at: '2026-10-01T06:00:00Z', unconverted: [] }), /netWorthApproxNote/);
  const text = conversionText({ approx: false, rates_at: null, unconverted: [{ currency: 'JPY', income: 0, expenses: -20000, transfers: 0 }] });
  assert.match(text, /^budget\.missingRateNote/);
  assert.ok(text.includes(formatSignedAmount(-20000, { role: 'flow', currency: 'JPY' }).text), text);
});

/** A server with a fresh rate for the yen: totals and accounts both use it. */
async function withServerRate(/** @type {any[]} */ accounts, /** @type {(asked: string[]) => Promise<void>} */ fn) {
  const before = { ...budgetUi.state };
  const g = /** @type {any} */ (globalThis);
  const api = g.__apiStub;
  const rows = [booking(1, 1, -500), booking(2, 2, -20000)];
  const fresh = RATED.map((a) => (a.id === 2 ? { ...a, household_rate: 0.007 } : a));
  /** @type {string[]} */
  const asked = [];
  g.__apiStub = { get: async (/** @type {string} */ url) => {
    asked.push(url);
    if (url.startsWith('/budget/accounts')) return { data: { accounts: accounts.some((a) => a.household_rate !== undefined) ? fresh : accounts, net_worth: 0 } };
    if (url.startsWith('/budget/summary')) return { data: { income: 0, expenses: -640, balance: -640, byCategory: [] } };
    if (url === '/budget/loans') return { data: { loans: [], summary: {} } };
    return { data: rows };
  } };
  Object.assign(budgetUi.state, {
    currency: 'EUR', accounts, month: '2026-06', entries: rows, budgetMode: 'shared', accountFilterId: null, ledgerQuery: '',
    summary: { income: 0, expenses: -620, balance: -620, byCategory: [] },
  });
  try { await fn(asked); } finally { Object.assign(budgetUi.state, before); g.__apiStub = api; }
}
const pageAndServer = () => [budgetUi.sumText(budgetUi.state.entries, 'total'), formatMoney(-budgetUi.state.summary.expenses, 'EUR')];

test('after new rates, the sums of the page match the totals of the month (#3819)', async () => {
  for (const known of [RATED, RATED.map((a) => (a.id === 2 ? { ...a, household_rate: null } : a))]) {
    await withServerRate(known, async () => {
      await budgetUi.loadMonth('2026-06');
      assert.deepEqual(pageAndServer(), [formatMoney(640, 'EUR'), formatMoney(640, 'EUR')]);
    });
  }
});

test('accounts read with a new rate bring the month along (#3819)', async () => {
  await withServerRate(RATED, async (asked) => {
    assert.equal(await budgetUi.loadAccounts(), true);
    assert.deepEqual(pageAndServer(), [formatMoney(640, 'EUR'), formatMoney(640, 'EUR')]);
    asked.length = 0;
    assert.equal(await budgetUi.loadAccounts(), false, 'the same rate again');
    assert.deepEqual(asked, ['/budget/accounts?include_archived=1']);
  });
});

test('without an account in another currency, a month does not ask for the accounts', async () => {
  await withServerRate(ACCOUNTS.slice(0, 1), async (asked) => {
    await budgetUi.loadMonth('2026-06');
    assert.deepEqual(asked.filter((url) => url.startsWith('/budget/accounts')), []);
  });
});
