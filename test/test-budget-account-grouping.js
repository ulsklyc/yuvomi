/**
 * Test: Konten nach Typ gruppieren (#3320, PR #3321 in der kleineren Form)
 * Zweck: Ein Schalter, standardmaessig aus, wirkt auf dem Konten-Reiter und
 *        im Kontofilter des Hauptbuchs gleich; die Kontoliste im Werkzeug-Menue
 *        scrollt fuer sich, damit die Werkzeuge darunter erreichbar bleiben.
 *        Gemessen wird:
 *        1. `groupAccountsByType()` als Rechnung - Gruppen in Typreihenfolge,
 *           leere Gruppen weg, unbekannte Typen unter "other", Reihenfolge
 *           in der Gruppe wie vom Server, Eingabe unveraendert.
 *        2. der echte Render-Pfad: Konten-Reiter ungruppiert wie bisher,
 *           gruppiert mit Typ-Ueberschriften; das Menue hakt den Schalter,
 *           gruppiert dieselben Konten und behaelt ein gewaehltes
 *           archiviertes Konto sichtbar.
 *        3. die Verdrahtung: ein gespeicherter Schluessel fuer beide Stellen,
 *           gelesen beim Betreten der Seite.
 * Ausfuehren: npm run test:budget-account-grouping
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };

const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();

const { budgetDoor: budget } = await import('./budget-door.js');

/** @param {number} id @param {string} name @param {string} type @param {Record<string, unknown>} [over] */
const konto = (id, name, type, over = {}) => ({
  id, name, type, current_balance: id * 100, starting_balance: 0, archived: 0, color: '', ...over,
});
// Reihenfolge des Servers (sort_order): bewusst nicht nach Typ sortiert.
const KONTEN = [
  konto(1, 'Kreditkarte', 'credit'),
  konto(2, 'Girokonto', 'checking'),
  konto(3, 'Bargeld', 'cash'),
  konto(4, 'Sparkonto', 'savings'),
  konto(5, 'Zweitkonto', 'checking'),
  konto(6, 'Altlast', 'kein-typ'),
];

test('groupAccountsByType: Typreihenfolge, leere Gruppen weg, Unbekanntes unter other', () => {
  const groups = budget.groupAccountsByType(KONTEN);
  assert.deepEqual(groups.map((g) => g.type), ['checking', 'savings', 'cash', 'credit', 'other']);
  assert.deepEqual(groups[0].accounts.map((a) => a.id), [2, 5], 'in der Gruppe bleibt die Serverreihenfolge');
  assert.deepEqual(groups.at(-1)?.accounts.map((a) => a.id), [6]);
  assert.deepEqual(budget.groupAccountsByType([]), [], 'keine Konten, keine Gruppen');
  const copy = [...KONTEN];
  budget.groupAccountsByType(KONTEN);
  assert.deepEqual(KONTEN, copy, 'die Eingabe bleibt unveraendert');
});

/** @param {Record<string, unknown>} over @param {() => void} fn */
function withState(over, fn) {
  const before = { ...budget.state };
  Object.assign(budget.state, {
    accounts: KONTEN, accountsShowArchived: false, groupAccountsByType: false,
    accountFilterId: null, entries: [], month: '2026-09', ledgerSort: 'date',
    groupByResponsible: false, groupByDay: false, ...over,
  });
  try { return fn(); } finally { Object.assign(budget.state, before); }
}

test('Konten-Reiter: aus wie bisher eine Liste, an mit Typ-Ueberschriften', () => {
  withState({}, () => {
    const html = budget.renderAccountsPage();
    assert.match(html, /id="budget-group-account-type"[^>]*aria-pressed="false"/);
    assert.doesNotMatch(html, /budget-accounts__group/);
    assert.ok(html.indexOf('Kreditkarte') < html.indexOf('Girokonto'), 'Serverreihenfolge bleibt');
  });
  withState({ groupAccountsByType: true }, () => {
    const html = budget.renderAccountsPage();
    assert.match(html, /id="budget-group-account-type"[^>]*aria-pressed="true"/);
    const headings = [...html.matchAll(/budget-accounts__group-title">([^<]+)</g)].map((m) => m[1]);
    assert.deepEqual(headings, [
      'budget.accountType_checking', 'budget.accountType_savings', 'budget.accountType_cash',
      'budget.accountType_credit', 'budget.accountType_other',
    ]);
    assert.ok(html.indexOf('Girokonto') < html.indexOf('Sparkonto'));
    assert.ok(html.indexOf('Sparkonto') < html.indexOf('Kreditkarte'));
  });
});

test('Kontofilter: derselbe Schalter, gruppierte Liste, eigenes Scrollen, Archiviertes bleibt', () => {
  const archived = konto(7, 'Altkonto', 'savings', { archived: 1 });
  withState({ accounts: [...KONTEN, archived], accountFilterId: 7 }, () => {
    const menu = budget.listToolsMenu();
    assert.match(menu, /aria-checked="false" id="budget-ledger-group-account-type"/);
    assert.match(menu, /class="budget-ledger-accounts"/, 'die Liste scrollt fuer sich');
    assert.match(menu, /data-ledger-account="7"/, 'das gewaehlte archivierte Konto bleibt sichtbar');
    assert.doesNotMatch(menu, /popover-menu__label">budget\.accountType_/, 'aus: keine Typ-Ueberschriften');
  });
  withState({ accounts: [...KONTEN, archived], accountFilterId: 7, groupAccountsByType: true }, () => {
    const menu = budget.listToolsMenu();
    assert.match(menu, /aria-checked="true" id="budget-ledger-group-account-type"/);
    assert.match(menu, /popover-menu__label">budget\.accountType_checking</);
    assert.match(menu, /popover-menu__label">budget\.accountType_other</);
    assert.match(menu, /data-ledger-account="7"/);
    assert.ok(menu.indexOf('Girokonto') < menu.indexOf('Kreditkarte'), 'gruppiert statt Serverreihenfolge');
  });
});

test('Verdrahtung: ein Schluessel, gelesen beim Betreten, geschrieben an beiden Stellen', () => {
  /** @param {string} path */
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../public/pages/budget/constants.ts'),
    /GROUP_ACCOUNT_TYPE_KEY = 'yuvomi:budget:group-account-type'/);
  assert.match(read('../public/pages/budget/index.ts'),
    /state\.groupAccountsByType = localStorage\.getItem\(GROUP_ACCOUNT_TYPE_KEY\) === '1'/,
    'standardmaessig aus: nur ein gespeichertes 1 schaltet ein');
  for (const path of ['../public/pages/budget/views/accounts.ts', '../public/pages/budget/views/body.ts']) {
    assert.match(read(path), /localStorage\.setItem\(GROUP_ACCOUNT_TYPE_KEY, state\.groupAccountsByType \? '1' : '0'\)/, path);
  }
  const css = read('../public/styles/budget/ledger.css');
  assert.match(css, /\.budget-ledger-accounts \{[^}]*max-height: min\(240px, 30dvh\);[^}]*overflow-y: auto;/,
    'die Liste ist gedeckelt, damit die Werkzeuge darunter auf dem Schirm bleiben');
  assert.match(css, /\.budget-list-tools-menu \{[^}]*max-height: calc\(100dvh - 16px\);[^}]*overflow-y: auto;/,
    'das Menue selbst bleibt im Schirm und scrollt notfalls');
});
