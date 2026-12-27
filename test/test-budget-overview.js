/**
 * Tests: Uebersicht und Hauptbuch der Budget-Seite als Verhalten (Budget PR 3b, Phase 4).
 * Modul: public/pages/budget/ (die echte render() ueber test/budget-harness.js),
 *        die Regeln aus budget.css, panel.css und layout.css ueber test/css-cascade.js
 *
 * WARUM: Hier standen Text-Leser in test-budget-ui.js und test-budget-readonly-ui.js
 * (pageSource('budget'), budgetPartSource('plans.ts'), Regex auf budget.css). Sie
 * fragten, WIE die Uebersicht geschrieben ist - eine Bedingung `income === 0`, ein
 * Ternaer ueber drei Karten, ein localStorage-Schluessel; diese Faelle fragen die
 * gezeichnete Seite, was ein Monat ohne Einnahmen, ein Tipp auf "Nur Ausgaben" oder
 * ein Wiedereintritt zeigt, und die Kaskade, welche Farbe und Breite dabei gilt.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-budget-overview.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, accountRow, settle, typeSearch, META } from './budget-harness.js';
import { FakeElement } from './fake-dom.js';
import { stylesheet, token, hasState, DESKTOP, PHONE } from './css-cascade.js';
import { setPermissions } from '../public/permissions.ts';
import { mountedMarkup } from './lit-markup.js';
import { fitMetricLeads } from '../public/utils/metric-card.ts';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

/**
 * Was fitMetricLeads() beobachtet. Das Modul haelt EINEN ResizeObserver fuer seine
 * Lebenszeit und baut ihn beim ersten Aufruf - deshalb hier, vor dem ersten Fall.
 * @type {unknown[]}
 */
const FIT_OBSERVED = [];
{
  const g = /** @type {any} */ (globalThis);
  const before = g.ResizeObserver;
  g.ResizeObserver = class { observe(/** @type {unknown} */ el) { FIT_OBSERVED.push(el); } unobserve() {} disconnect() {} };
  fitMetricLeads(/** @type {any} */ ({ querySelectorAll: () => [{ closest: () => null }] }));
  g.ResizeObserver = before;
}

const MIETE = entryRow({ id: 1, title: 'Miete', amount: -950, category: 'housing', date: '2026-10-05' });
const GEHALT = entryRow({ id: 2, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-10-01' });
// Der Vormonat: ohne ihn gaebe es keinen Trend, dessen Fehlen etwas bewiese.
const MIETE_SEP = entryRow({ id: 5, title: 'Miete', amount: -900, category: 'housing', date: '2026-09-05' });
const GEHALT_SEP = entryRow({ id: 6, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-09-01' });

const EXPENSES_ONLY_KEY = 'yuvomi-budget-expenses-only';

/** @param {FakeEl} container */
const balanceCard = (container) => /** @type {FakeEl} */ (container.querySelector('.metric-grid .budget-balance-card'));
/** @param {FakeEl} container */
const cardKinds = (container) => [...container.querySelectorAll('.metric-grid > .metric-card')]
  .map((card) => ['income', 'expenses'].find((kind) => card.classList.contains(`metric-card--${kind}`)) ?? (card.classList.contains('budget-balance-card') ? 'balance' : '?'));

// --------------------------------------------------------
// Saldo entdramatisieren bei reinem Ausgaben-Tracking (#504)
// --------------------------------------------------------

test('#504: ohne Einnahmen ist der Saldo neutral und ohne Trend; mit Einnahmen behaelt er Farbe und Trend', async () => {
  // Ohne Einnahmen ist balance = -Ausgaben eine Tautologie; die rote Zahl liest
  // sich faelschlich als "im Minus", ein farbiger Trend darunter widerspraeche ihr.
  await withBudget({ entries: [MIETE, MIETE_SEP, GEHALT_SEP] }, async (page) => {
    const card = balanceCard(page.container);
    assert.ok(card.classList.contains('metric-card--balance-neutral'), card.className);
    assert.ok(!card.querySelector('.metric-card__trend'), 'kein Saldo-Trend im neutralen Ausgaben-Fall');
    assert.ok(page.container.querySelector('.metric-card--expenses .metric-card__trend'),
      'Vorbedingung: der Vormonat ist geladen, die Ausgaben-Karte traegt ihren Trend');
  });
  await withBudget({ entries: [MIETE, GEHALT, MIETE_SEP, GEHALT_SEP] }, async (page) => {
    const card = balanceCard(page.container);
    assert.ok(card.classList.contains('metric-card--balance-positive'), card.className);
    assert.ok(card.querySelector('.metric-card__trend'), 'echter Saldo: der Trend steht');
  });
  const KLEIN = entryRow({ id: 7, title: 'Rueckzahlung', amount: 100, category: 'Erwerbseinkommen', date: '2026-10-03' });
  await withBudget({ entries: [MIETE, KLEIN] }, async (page) => {
    assert.ok(balanceCard(page.container).classList.contains('metric-card--balance-negative'),
      'Einnahmen unter den Ausgaben: echte Mehrausgabe, rot');
  });
});

test('#504: die Saldo-Zahl nimmt je Fall ihre Farbe aus einem Token - neutral die Textfarbe', async () => {
  const css = stylesheet('../public/styles/panel.css');
  const cases = [
    { entries: [MIETE], tone: '--color-text-primary' },
    { entries: [MIETE, GEHALT], tone: '--color-success' },
    { entries: [MIETE, entryRow({ id: 7, title: 'R', amount: 100, category: 'Erwerbseinkommen', date: '2026-10-03' })], tone: '--color-danger' },
  ];
  for (const { entries, tone } of cases) {
    await withBudget({ entries }, async (page) => {
      const value = /** @type {FakeEl} */ (balanceCard(page.container).querySelector('.metric-card__value'));
      assert.equal(css.value(value, 'color', { env: DESKTOP }), token(tone), `${balanceCard(page.container).className}: ${tone}`);
    });
  }
});

// --------------------------------------------------------
// "Nur Ausgaben"-Umschalter (#504)
// --------------------------------------------------------

test('#504: "Nur Ausgaben" laesst nur die Ausgaben-Karte stehen, der Schalter sagt seinen Zustand an', async () => {
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    const toggle = /** @type {FakeEl} */ (page.container.querySelector('#budget-expenses-only'));
    assert.equal(toggle.getAttribute('role'), 'switch');
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    assert.deepEqual(cardKinds(page.container), ['income', 'expenses', 'balance']);
    await page.tap('#budget-expenses-only');
    assert.deepEqual(cardKinds(page.container), ['expenses'], 'Einnahmen und Saldo entfallen');
    assert.ok(page.container.querySelector('.metric-grid')?.classList.contains('metric-grid--expenses-only'));
    assert.equal(page.container.querySelector('#budget-expenses-only')?.getAttribute('aria-checked'), 'true');
    assert.ok(page.container.querySelector('#budget-list .budget-entry[data-id="2"]'),
      'die Liste bleibt unberuehrt: die Einnahme steht weiter darin');
  });
});

test('#504: "Nur Ausgaben" bleibt auf dem Geraet (localStorage) und gilt beim naechsten Oeffnen ohne Server', async () => {
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    const before = page.asked.length;
    await page.tap('#budget-expenses-only');
    assert.equal(page.stage.localStore.map.get(EXPENSES_ONLY_KEY), '1');
    await page.tap('#budget-expenses-only');
    assert.equal(page.stage.localStore.map.get(EXPENSES_ONLY_KEY), '0');
    // Jede Anfrage an /preferences nach dem Schalten, gleich mit welcher Methode
    // (asked fuehrt GET ohne, Schreiben mit Methode), ist ein Server-Roundtrip.
    assert.deepEqual(page.asked.slice(before).filter((path) => /\/preferences\b/.test(path)), [],
      'kein Server-Roundtrip fuer die Anzeige-Praeferenz');
  });
  await withBudget({ entries: [MIETE, GEHALT], local: [[EXPENSES_ONLY_KEY, '1']] }, async (page) => {
    assert.deepEqual(cardKinds(page.container), ['expenses'], 'gemerkt: die Seite oeffnet mit "Nur Ausgaben"');
  });
});

test('#504: im "Nur Ausgaben"-Modus traegt die Ausgaben-Karte die volle Breite', async () => {
  const css = stylesheet('../public/styles/panel.css');
  await withBudget({ entries: [MIETE], local: [[EXPENSES_ONLY_KEY, '1']] }, async (page) => {
    const grid = /** @type {FakeEl} */ (page.container.querySelector('.metric-grid'));
    assert.equal(css.value(grid, '--summary-cards', { env: DESKTOP }), '1');
    assert.equal(css.value(grid, 'grid-template-columns', { env: DESKTOP }), 'repeat(1, minmax(0, 1fr))', 'Desktop: eine Spalte');
    // Mobil regelt auto-fit die Spaltenzahl (panel.css, unter 640px): eine
    // einzelne Karte fuellt die Zeile ohnehin.
    assert.equal(css.value(grid, 'grid-template-columns', { env: PHONE }), 'repeat(auto-fit, minmax(150px, 1fr))');
    assert.equal(grid.querySelectorAll(':scope > .metric-card').length, 1);
  });
});

test('#504: der "Nur Ausgaben"-Schalter ist der geteilte Chip; budget.css gibt ihm keine eigene Farbe', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [MIETE] }, async (page) => {
    const toggle = /** @type {FakeEl} */ (page.container.querySelector('#budget-expenses-only'));
    assert.ok(toggle.classList.contains('filter-chip') && toggle.classList.contains('filter-chip--sm'), toggle.className);
    for (const prop of ['color', 'background-color', 'border-color']) {
      assert.equal(css.value(toggle, prop, { env: DESKTOP }), null, `${prop}: die Farbe kommt aus filter-chip.css (Tokens), nicht aus dem Budget`);
    }
  });
});

// --------------------------------------------------------
// Critique 2026-09-25, Schritt 4: Aussage und Kleinbefunde
// --------------------------------------------------------

test('Zukunftsmonat: die Bilanz heisst Prognose, der Saldo verliert den Ton der Tatsache', async () => {
  const css = stylesheet('../public/styles/panel.css');
  const NOV_MIETE = entryRow({ id: 11, title: 'Miete', amount: -950, category: 'housing', date: '2026-11-01' });
  const NOV_GEHALT = entryRow({ id: 12, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-11-01' });
  await withBudget({ entries: [MIETE, GEHALT, NOV_MIETE, NOV_GEHALT] }, async (page) => {
    assert.equal(page.container.querySelector('#budget-summary-title')?.textContent, 'budget.summaryTitle');
    assert.ok(balanceCard(page.container).classList.contains('metric-card--balance-positive'), 'der laufende Monat bleibt eine Bilanz');
    await page.tap('#budget-next');
    assert.ok(page.asked.includes('/budget?month=2026-11'), 'Vorbedingung: der November ist geladen');
    assert.equal(page.container.querySelector('#budget-summary-title')?.textContent, 'budget.summaryTitleForecast', 'der Titel sagt es als Text');
    const card = balanceCard(page.container);
    assert.ok(card.classList.contains('metric-card--forecast'), card.className);
    assert.ok(!card.classList.contains('metric-card--balance-positive'), 'kein gruener Saldo fuer Geld, das nicht geflossen ist');
    const value = /** @type {FakeEl} */ (card.querySelector('.metric-card__value'));
    assert.equal(css.value(value, 'color', { env: DESKTOP }), token('--color-text-secondary'));
  });
});

test('Zeilen nach heute: Ring statt Punkt, im laufenden Monat mit benanntem Symbol', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const SPAETER = entryRow({ id: 21, title: 'Strom', amount: -80, category: 'housing', date: '2026-10-28' });
  const NOV = entryRow({ id: 22, title: 'Strom', amount: -80, category: 'housing', date: '2026-11-02' });
  const NOV_ERWARTET = entryRow({ id: 23, title: 'Erstattung', amount: 40, category: 'Erwerbseinkommen', date: '2026-11-03', is_pending: 1 });
  await withBudget({ entries: [MIETE, SPAETER, NOV, NOV_ERWARTET] }, async (page) => {
    const upcoming = [...page.container.querySelectorAll('#budget-list .budget-entry--upcoming')];
    assert.deepEqual(upcoming.map((row) => row.getAttribute('data-id')), ['21'], 'nur die Zeile nach heute (heute: 2026-10-14)');
    const mark = upcoming[0].querySelector('[role="img"]');
    assert.equal(mark?.getAttribute('aria-label'), 'budget.upcomingLabel');
    const dot = /** @type {FakeEl} */ (upcoming[0].querySelector('.budget-entry__indicator'));
    assert.equal(css.value(dot, 'background-color', { env: DESKTOP }), 'transparent', 'Form statt Farbe');
    const ring = css.value(dot, 'box-shadow', { env: DESKTOP });
    assert.ok(ring && ring !== 'none', `der Ring: ${ring}`);
    const past = /** @type {FakeEl} */ (page.container.querySelector('#budget-list .budget-entry[data-id="1"] .budget-entry__indicator'));
    assert.notEqual(css.value(past, 'background-color', { env: DESKTOP }), 'transparent', 'gebucht: ein gefuellter Punkt');

    await page.tap('#budget-next');
    assert.ok(page.container.querySelector('#budget-list .budget-entry[data-id="23"]'), 'Vorbedingung: die erwartete Zeile steht im November');
    const nov = page.container.querySelector('#budget-list .budget-entry[data-id="22"]');
    assert.ok(nov?.classList.contains('budget-entry--upcoming'));
    assert.ok(!nov?.querySelector('[aria-label="budget.upcomingLabel"]'), 'im Prognose-Monat sagt es der Titel, nicht jede Zeile');
    assert.ok(!page.container.querySelector('#budget-list .budget-entry[data-id="23"]')?.classList.contains('budget-entry--upcoming'),
      'eine erwartete Buchung hat ihre eigene Markierung');
  });
});

test('Kennzahlen: Einnahmen und Ausgaben in Label-Farbe, Farbe nur am Saldo; Kategoriebetraege ebenso', async () => {
  const panel = stylesheet('../public/styles/panel.css');
  const budget = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    for (const kind of ['income', 'expenses']) {
      const value = /** @type {FakeEl} */ (page.container.querySelector(`.metric-card--${kind} .metric-card__value`));
      assert.equal(panel.value(value, 'color', { env: DESKTOP }), token('--color-text-primary'), `${kind}: kein konkurrierender Alarm in Rot/Gruen`);
    }
    const amounts = [...page.container.querySelectorAll('.budget-bar-row__amount')];
    assert.ok(amounts.length > 0, 'Vorbedingung: die Kategoriebalken stehen');
    for (const amount of amounts) {
      assert.equal(budget.value(amount, 'color', { env: DESKTOP }), token('--color-text-primary'), 'den Ton traegt der Balken');
      assert.equal(amount.getAttribute('style'), null, 'keine Farbe im style-Attribut');
    }
  });
});

test('der Titel-Knopf einer Buchung trifft auf seiner ganzen Hoehe, der Zustaendigen-Chip darueber bleibt treffbar', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const TANKEN = entryRow({ id: 3, title: 'Tanken', amount: -60, category: 'transport', date: '2026-10-08', responsible_users: [{ id: 3, display_name: 'Clara' }] });
  await withBudget({ entries: [TANKEN] }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('#budget-list .budget-entry[data-id="3"]'));
    const title = /** @type {FakeEl} */ (row.querySelector('button.budget-entry__title'));
    const chip = /** @type {FakeEl} */ (row.querySelector('.budget-responsible-chip'));
    assert.ok(title && chip, 'Vorbedingung: Titel-Knopf und Chip stehen');
    assert.equal(css.value(title, 'position', { env: DESKTOP }), 'relative');
    const z = (/** @type {FakeEl} */ el) => Number(css.value(el, 'z-index', { env: DESKTOP }));
    assert.equal(z(title), 1, 'der Knopf liegt ueber der Meta-Zeile');
    assert.ok(z(chip) > z(title), 'der Chip liegt ueber dem Knopf');
  });
});

test('Budget-Kopf: der Monats-Slot haelt die Stepper-Hoehe auch mit der Notiz (R14 P1)', async () => {
  const css = stylesheet('../public/styles/budget.css');
  for (const tab of ['budget', 'accounts']) {
    await withBudget({ tab }, async (page) => {
      const slot = /** @type {FakeEl} */ (page.container.querySelector('.budget-nav__month'));
      for (const env of [DESKTOP, PHONE]) {
        assert.equal(css.value(slot, 'min-block-size', { env }), token('--target-base'), `${tab}: sonst springt die Tab-Leiste`);
      }
    });
  }
});

// --------------------------------------------------------
// Suche im Hauptbuch (Re-Critique 2026-09-27, C6)
// --------------------------------------------------------

test('das Hauptbuch sucht ueber alle Monate beim Server, und ein Monatswechsel laedt die Treffer mit', async () => {
  await withBudget({ entries: [MIETE, MIETE_SEP] }, async (page) => {
    const input = /** @type {FakeEl} */ (page.container.querySelector('#budget-ledger-search'));
    assert.ok(input, 'das geteilte Suchfeld steht');
    const before = page.asked.length;
    await typeSearch(input, 'miete');
    const searches = page.asked.slice(before).filter((path) => path.startsWith('/budget?q='));
    assert.deepEqual(searches.map((path) => new URL(path, 'http://x').searchParams.get('q')), ['miete'],
      'EINE Anfrage nach der Entprellung, an den Server statt an die Zeilen des Monats');
    assert.deepEqual([...page.container.querySelectorAll('#budget-list .budget-entry')].map((row) => row.getAttribute('data-id')).sort(), ['1', '5'],
      'Treffer aus beiden Monaten');
    const mark = page.asked.length;
    await page.tap('#budget-prev');
    assert.ok(page.asked.slice(mark).some((path) => path.startsWith('/budget?q=miete')),
      'nach dem Laden eines Monats kommt die Suche mit (loadMonth)');
  });
});

test('die Hauptbuch-Suche entprellt: zwei schnelle Eingaben sind EINE Anfrage mit dem letzten Wert', async () => {
  await withBudget({ entries: [MIETE, MIETE_SEP] }, async (page) => {
    const input = /** @type {any} */ (page.container.querySelector('#budget-ledger-search'));
    const before = page.asked.length;
    input.value = 'mi';
    input.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('input', { target: input, bubbles: true }));
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    await typeSearch(input, 'miete');
    const searches = page.asked.slice(before).filter((path) => path.startsWith('/budget?q='));
    assert.deepEqual(searches.map((path) => new URL(path, 'http://x').searchParams.get('q')), ['miete'],
      `nach 100 ms ueberholt: ${searches.join(', ')}`);
  });
});

test('die Hauptbuch-Suche steht im Listenkopf, vor dem Menue, mit der Breite der Kopfsuche und mobil in Icon-Form (C6)', async () => {
  const layout = stylesheet('../public/styles/layout.css');
  const search = stylesheet('../public/styles/page-search.css');
  await withBudget({ entries: [MIETE] }, async (page) => {
    const head = /** @type {FakeEl} */ (page.container.querySelector('.budget-list-header'));
    assert.ok(head.classList.contains('section-toolbar'), 'der Listenkopf ist ein Abschnittskopf mit Suche');
    const kids = [...head.children];
    const field = kids.findIndex((el) => el.querySelector('#budget-ledger-search') || el.id === 'budget-ledger-search');
    const actions = kids.findIndex((el) => el.classList.contains('budget-list-header__actions'));
    assert.ok(field >= 0 && field < actions, 'das Feld steht IM Kopf, vor dem Menue');
    assert.ok(!page.container.querySelector('.budget-list-search'), 'keine eigene Suchzeile ueber der Liste');
    const label = /** @type {FakeEl} */ (page.container.querySelector('#budget-ledger-search')?.closest('label.page-search'));
    assert.ok(label, 'das geteilte Feld (label.page-search)');
    assert.equal(search.value(label, 'max-width', { env: DESKTOP }), search.value(label, '--page-search-width', { env: DESKTOP }),
      'Breite aus --page-search-width (page-search.css), keine Modulbreite');
    assert.equal(layout.value(label, 'width', { env: PHONE }), token('--target-base'), 'mobil die Icon-Form');
    assert.notEqual(layout.value(label, 'width', { env: DESKTOP }), token('--target-base'), 'breit das volle Feld');
  });
});

// --------------------------------------------------------
// Konten und Darlehen
// --------------------------------------------------------

test('Kontosaldo gibt nach, aber nie unter seinen Betrag - der Name ellipsiert (Re-Critique 2026-09-28 P1-2, #1774)', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ tab: 'accounts', accounts: [accountRow({ id: 1, name: 'Gemeinsames Girokonto', current_balance: 8544.47 })] }, async (page) => {
    const card = /** @type {FakeEl} */ (page.container.querySelector('.budget-account'));
    const figures = /** @type {FakeEl} */ (card.querySelector('.budget-account__figures'));
    const balance = /** @type {FakeEl} */ (card.querySelector('.budget-account__balance'));
    for (const env of [DESKTOP, PHONE]) {
      assert.notEqual(css.value(figures, 'min-width', { env }), '0', 'min-width:0 liesse den Betrag unter den Saldo laufen');
      assert.ok(!['hidden', 'clip'].includes(String(css.value(figures, 'overflow-x', { env }))), 'overflow kappt den Betrag nicht');
      assert.equal(css.value(balance, 'white-space', { env }), 'nowrap', 'der Betrag ist der Mindestwert der Spalte');
      assert.equal(css.value(/** @type {FakeEl} */ (card.querySelector('.budget-account__name-text')), 'text-overflow', { env }), 'ellipsis');
      assert.equal(css.value(/** @type {FakeEl} */ (card.querySelector('.budget-account__body')), 'min-width', { env }), '0', 'ohne min-width:0 ellipsiert der Name nicht');
    }
  });
});

const LOAN = {
  id: 1, title: 'Autokredit', borrower: 'Sparkasse', total_amount: 1200, installment_count: 12, start_month: '2026-01', status: 'active',
  currency: 'EUR', direction: 'borrowed', paid_count: 1, paid_amount: 100, remaining_amount: 1100, remaining_installments: 11,
  payments: [{ id: 5, installment_number: 1, paid_date: '2026-10-01', amount: 100 }],
};
/** @param {object[]} loans */
const loansAnswer = (loans) => ({ data: { loans, summary: { active_count: loans.length, remaining_principal: 1100, remaining_installments: 11, paid_amount: 100 } } });

test('R19: eine Ratenzeile nennt den Partner, die Meta-Zeile Datum und Rate; die Rate bricht nicht', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const BAU = { ...LOAN, id: 2, title: 'Baufinanzierung', borrower: 'sparkasse ', payments: [{ id: 6, installment_number: 3, paid_date: '2026-10-02', amount: 900 }] };
  await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer([LOAN]) } }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('.budget-entry--loan[data-loan-payment-id="5"]'));
    assert.equal(row.querySelector('.budget-entry__title')?.textContent, 'Sparkasse', 'der Gegenpartner ist der Titel, kein generiertes Praefix');
    const meta = /** @type {FakeEl} */ (row.querySelector('.budget-entry__meta'));
    assert.deepEqual([...meta.children].map((el) => el.className), ['budget-entry__date', 'budget-entry__installment'], 'Datum, dann die Rate');
    assert.ok(meta.querySelector('.budget-entry__installment > .budget-entry__sep'), 'der Trenner gehoert zur Rate (R20)');
    assert.equal(css.value(meta, 'white-space', { env: PHONE }), 'normal', 'die Zeile bricht zwischen Datum und Rate');
    assert.equal(css.value(/** @type {FakeEl} */ (meta.querySelector('.budget-entry__installment')), 'white-space', { env: PHONE }), 'nowrap');
  });
  await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer([LOAN, BAU]) } }, async (page) => {
    const titles = [...page.container.querySelectorAll('.budget-entry--loan .budget-entry__title')].map((el) => el.textContent).sort();
    assert.deepEqual(titles, ['Autokredit', 'Baufinanzierung'], 'teilen zwei Darlehen den Partner, unterscheidet sie ihr Name');
  });
});

test('Darlehen tragen eine Flaeche wie jede Karte, ohne Hover-Sprung; die Raten liegen in einem Traeger (Re-Critique 2026-09-28 P1-1)', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer([LOAN]) } }, async (page) => {
    const card = /** @type {FakeEl} */ (page.container.querySelector('.budget-loan-card'));
    assert.equal(css.value(card, 'background-color', { env: DESKTOP }), token('--color-surface'), 'Kartenflaeche wie .metric-card');
    assert.equal(css.value(card, 'border-radius', { env: DESKTOP }), token('--radius-lg'), 'Radius wie .metric-card');
    const hover = (/** @type {FakeEl} */ el, /** @type {string} */ name) => name === 'hover' && el === card;
    for (const prop of ['background-color', 'transform', 'border-top-color']) {
      assert.equal(css.value(card, prop, { env: DESKTOP, state: hover }), css.value(card, prop, { env: DESKTOP }), `${prop}: Hover faerbt oder bewegt die Karte nicht`);
    }
    assert.doesNotMatch(String(css.value(card, 'transition', { env: DESKTOP }) ?? ''), /border-color/, 'keine tote border-color-Transition');
    assert.ok(page.container.querySelector('.budget-loan-transactions__list')?.classList.contains('row-carrier'), 'die Ratenliste traegt .row-carrier');
  });
});

test('Darlehen: EINE Kurzzeile in jeder Breite, Leitwert Restschuld, keine Karten und keine Summenzeile (R14 P1, R24 E2)', async () => {
  const budget = stylesheet('../public/styles/budget.css');
  await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer([LOAN]) } }, async (page) => {
    const loans = /** @type {FakeEl} */ (page.container.querySelector('.budget-loans'));
    const glance = /** @type {FakeEl} */ (loans.querySelector('.budget-glance'));
    assert.ok(glance.classList.contains('budget-glance--everywhere') && glance.classList.contains('row-carrier'), glance.className);
    assert.ok(!loans.querySelector('.metric-grid, .budget-loans-more, [aria-controls]'), 'keine Karten, nichts aufzuklappen');
    assert.ok(!loans.querySelector('.budget-loans__summary'), 'die Summenzeile wiederholte die Restschuld und entfaellt');
    assert.equal(glance.querySelector('.budget-glance__label')?.textContent, 'budget.loanRemainingAmount', 'Leitwert ist die Restschuld');
    // Jede Regel von budget.css, die ein Element der Kurzzeile trifft, in
    // jeder Breite und jedem Zustand (Pseudoklassen abgestreift): keine.
    const bare = (/** @type {string} */ sel) => sel.replace(/::?[a-z-]+(?:\((?:[^()]|\([^()]*\))*\))?/g, '');
    const hits = budget.rules.filter((rule) => [glance, ...glance.querySelectorAll('*')].some((el) =>
      rule.selectors.some((sel) => { try { return el.matches(bare(sel)); } catch { return false; } })));
    assert.deepEqual(hits.map((rule) => rule.selector), [],
      'budget.css fuehrt keine zweite Fassung der Kurzzeile (sie steht in panel.css)');
  });
});

// --------------------------------------------------------
// Entscheidung R17 (E4): "Geplant" und "Gebucht"
// --------------------------------------------------------

/** Fuenf Zeilen nach heute (2026-10-14), absteigend geliefert, und zwei gebuchte. */
const GEPLANT = [24, 23, 22, 21, 20].map((day) => entryRow({ id: 100 + day, title: `Serie ${day}`, amount: -10, category: 'housing', date: `2026-10-${day}` }));
const GEBUCHT = [entryRow({ id: 31, title: 'Einkauf', amount: -40, category: 'food', date: '2026-10-03' }), entryRow({ id: 32, title: 'Miete', amount: -950, category: 'housing', date: '2026-10-01' })];

/** @param {FakeEl} section */
const rowIds = (section) => [...section.querySelectorAll('.budget-entry')].map((row) => Number(row.getAttribute('data-id')));

test('R17/E4: zwei Abschnitte mit Untertitel, "Geplant" aufsteigend und eingeklappt auf drei Zeilen', async () => {
  const typo = stylesheet('../public/styles/typography.css');
  await withBudget({ entries: [...GEPLANT, ...GEBUCHT] }, async (page) => {
    const sections = [...page.container.querySelectorAll('#budget-list .budget-ledger-section')];
    assert.deepEqual(sections.map((s) => s.classList.contains('budget-ledger-section--planned') ? 'planned' : s.classList.contains('budget-ledger-section--booked') ? 'booked' : '?'),
      ['planned', 'booked'], 'erst Geplant, dann Gebucht');
    const [planned, booked] = /** @type {FakeEl[]} */ (sections);
    const title = /** @type {FakeEl} */ (planned.querySelector('#budget-planned-title'));
    assert.ok(title.classList.contains('u-compact'), 'eine Stufe unter "Transaktionen"');
    assert.equal(typo.value(title, 'font-size', { env: DESKTOP }), token('--type-card-title'));
    assert.match(title.textContent, /^budget\.plannedTitle ?· 5$/);
    assert.equal(booked.querySelector('#budget-booked-title')?.textContent, 'budget.bookedTitle');

    assert.deepEqual(rowIds(planned), [120, 121, 122, 123, 124], 'das Naechste zuerst');
    assert.deepEqual([...planned.querySelectorAll('.budget-entry')].map((row) => row.classList.contains('budget-entry--more')),
      [false, false, false, true, true], 'drei stehen, der Rest wartet hinter dem Knopf');
    const toggle = /** @type {FakeEl} */ (planned.querySelector('[data-action="toggle-planned"]'));
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.getAttribute('aria-controls'), 'budget-planned-rows');
    assert.match(toggle.textContent, /budget\.showAllPlanned\{"count":5\}/, 'der Knopf nennt, wie viele es sind');
    assert.deepEqual(rowIds(booked), [31, 32], 'Gebucht in der Reihenfolge der Liste');
    assert.ok(!booked.querySelector('.budget-entry--more, [data-action="toggle-planned"]'));
  });
});

test('R17/E4: ohne Knopf bei hoechstens drei geplanten, mit Knopf ab einer versteckten; ohne Geplantes und im Prognose-Monat keine Abschnitte', async () => {
  await withBudget({ entries: [...GEPLANT.slice(2), ...GEBUCHT] }, async (page) => {
    assert.ok(page.container.querySelector('.budget-ledger-section--planned'));
    assert.ok(!page.container.querySelector('[data-action="toggle-planned"], .budget-entry--more'), 'drei: nichts versteckt');
  });
  await withBudget({ entries: [...GEPLANT.slice(1), ...GEBUCHT] }, async (page) => {
    assert.ok(page.container.querySelector('[data-action="toggle-planned"]'), 'vier: ein versteckter Eintrag hat einen Knopf');
    assert.equal(page.container.querySelectorAll('.budget-entry--more').length, 1);
  });
  await withBudget({ entries: GEBUCHT }, async (page) => {
    assert.ok(page.container.querySelector('#budget-list .budget-entry'), 'Vorbedingung: die Liste steht');
    assert.ok(!page.container.querySelector('.budget-ledger-section'), 'kein einzelner Abschnitt "Gebucht"');
  });
  const NOV = [1, 2, 3, 4].map((day) => entryRow({ id: 200 + day, title: `Nov ${day}`, amount: -10, category: 'housing', date: `2026-11-0${day}` }));
  await withBudget({ entries: [...GEBUCHT, ...NOV] }, async (page) => {
    await page.tap('#budget-next');
    assert.equal(page.container.querySelectorAll('#budget-list .budget-entry').length, 4, 'Vorbedingung: der November steht');
    assert.ok(!page.container.querySelector('.budget-ledger-section'), 'Prognose-Monat: der Titel der Bilanz sagt es');
  });
});

test('R17/E4: der Aufklapper schaltet ohne Neuaufbau, auch bei Nur-lesen, und gilt nur fuer seinen Monat', async () => {
  for (const access of /** @type {const} */ (['write', 'read'])) {
    // Im September stehen vier offene Buchungen: auch dort gibt es "Geplant" mit Aufklapper.
    const SEP_OFFEN = [130, 131, 132, 133].map((id, i) => entryRow({ id, title: `Offen ${i}`, amount: -10 - i, category: 'food', date: `2026-09-0${i + 1}`, is_pending: 1 }));
    await withBudget({ access, entries: [...GEPLANT, ...GEBUCHT, MIETE_SEP, ...SEP_OFFEN] }, async (page) => {
      const planned = /** @type {FakeEl} */ (page.container.querySelector('.budget-ledger-section--planned'));
      const firstRow = planned.querySelector('.budget-entry');
      const writesBefore = page.asked.filter((path) => / /.test(path)).length;
      await page.tap('[data-action="toggle-planned"]');
      assert.ok(planned.classList.contains('is-expanded'), `${access}: aufgeklappt`);
      assert.equal(planned.querySelector('[data-action="toggle-planned"]')?.getAttribute('aria-expanded'), 'true');
      assert.equal(planned.querySelector('[data-action="toggle-planned"]')?.textContent.trim(), 'budget.showFewerCategories');
      assert.equal(planned.querySelector('.budget-entry'), firstRow, `${access}: dieselben Knoten, kein Neuaufbau`);
      assert.equal(page.asked.filter((path) => / /.test(path)).length, writesBefore, 'aufklappen liest nur');
      assert.equal(page.confirms.length, 0, `${access}: keine Rueckfrage des Nur-lesen-Riegels`);

      await page.tap('#budget-prev');
      const september = page.container.querySelector('.budget-ledger-section--planned');
      assert.ok(september?.querySelector('[data-action="toggle-planned"]'), 'Vorbedingung: der September hat seinen eigenen Aufklapper');
      assert.ok(!september?.classList.contains('is-expanded'), 'der Nachbarmonat bleibt eingeklappt - der Zustand gehoert dem Monat');
      await page.tap('#budget-next');
      assert.ok(page.container.querySelector('.budget-ledger-section--planned')?.classList.contains('is-expanded'),
        'zurueck im Monat: weiter aufgeklappt');
      await page.tap('[data-action="toggle-planned"]');
      assert.ok(!page.container.querySelector('.budget-ledger-section--planned')?.classList.contains('is-expanded'));
      assert.match(page.container.querySelector('[data-action="toggle-planned"]')?.textContent ?? '', /budget\.showAllPlanned\{"count":5\}/);
    });
  }
});

test('R17/E4: eingeklappt sind die uebrigen Zeilen weg, geplante Betraege stehen sekundaer, die Abschnitte tragen Flaeche statt der Huelle', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [...GEPLANT, ...GEBUCHT] }, async (page) => {
    const planned = /** @type {FakeEl} */ (page.container.querySelector('.budget-ledger-section--planned'));
    const hidden = /** @type {FakeEl} */ (planned.querySelector('.budget-entry--more'));
    assert.equal(css.value(hidden, 'display', { env: DESKTOP }), 'none');
    const amount = /** @type {FakeEl} */ (planned.querySelector('.budget-entry__amount'));
    assert.equal(css.value(amount, 'color', { env: DESKTOP }), token('--color-text-secondary'), 'ein geplanter Betrag ist noch keine Tatsache');
    const bookedAmount = /** @type {FakeEl} */ (page.container.querySelector('.budget-ledger-section--booked .budget-entry__amount'));
    assert.notEqual(css.value(bookedAmount, 'color', { env: DESKTOP }), token('--color-text-secondary'), 'gebucht bleibt in seinem Ton');
    const has = (/** @type {FakeEl} */ el, /** @type {string} */ name, /** @type {string | undefined} */ arg) => name === 'has' && arg === '> .budget-ledger-section' && el.querySelector(':scope > .budget-ledger-section') != null;
    const list = /** @type {FakeEl} */ (page.container.querySelector('#budget-list'));
    assert.equal(css.value(list, 'background', { env: DESKTOP, state: has }), 'none', 'die Huelle gibt ihre Flaeche ab');
    assert.equal(css.value(list, 'box-shadow', { env: DESKTOP, state: has }), 'none');
    const rows = /** @type {FakeEl} */ (planned.querySelector('.budget-ledger-section__rows'));
    assert.equal(css.value(rows, 'box-shadow', { env: DESKTOP }), token('--shadow-sm'), 'die Abschnitte tragen sie');
    await page.tap('[data-action="toggle-planned"]');
    // Die Kaskade merkt sich ihr Ergebnis je Element: nach dem Umschalten ein frisches Blatt.
    assert.notEqual(stylesheet('../public/styles/budget.css').value(hidden, 'display', { env: DESKTOP }), 'none', 'aufgeklappt stehen alle');
  });
});

// --------------------------------------------------------
// Plan: Kategorien zuerst (R21 S7)
// --------------------------------------------------------

test('R21 S7: der Plan beginnt mit den Kategorien; ein gesetztes Sparziel steht davor, die Aufforderung dahinter', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const order = (/** @type {FakeEl} */ body) => [...body.children].map((el) => el.classList.contains('budget-plan__section') ? 'kategorien'
    : el.querySelector?.('.budget-savings') || el.classList.contains('budget-savings') || /savings/.test(el.className) ? 'sparziel' : el.className);
  await withBudget({ tab: 'plan' }, async (page) => {
    const body = /** @type {FakeEl} */ (page.container.querySelector('#budget-plan-body'));
    const seq = order(body).filter((kind) => kind === 'kategorien' || kind === 'sparziel');
    assert.deepEqual(seq, ['kategorien', 'sparziel'], 'ohne Ziel: die Aufforderung hinter den Kategorien');
    assert.equal(css.value(body, 'grid-auto-flow', { env: { ...DESKTOP, containers: { 'budget-page': 1200 } } }), 'row dense',
      'breit fuellt das Raster die Seitenspalte trotzdem von oben');
  });
  const savings = { target_amount: 5000, saved_amount: 1200, monthly_target: 200, month: '2026-10' };
  await withBudget({ tab: 'plan', answers: { '/budget/plans': { data: { plans: [], savings, isCurrentMonth: true } } } }, async (page) => {
    const body = /** @type {FakeEl} */ (page.container.querySelector('#budget-plan-body'));
    const seq = order(body).filter((kind) => kind === 'kategorien' || kind === 'sparziel');
    assert.deepEqual(seq, ['sparziel', 'kategorien'], 'ein gesetztes Ziel ist Zustand und steht vorn');
  });
});

// --------------------------------------------------------
// Gerichteter Wechsel (R16): Reiter und Zeitraum ueber die geteilten Helfer
// --------------------------------------------------------

test('Budget: Reiterwechsel und Blaettern blenden in Schrittrichtung ein, "Aktuell" aus der Richtung des laufenden Monats (R16)', async () => {
  /** @type {number[]} */
  const steps = [];
  const g = /** @type {any} */ (globalThis);
  // Der Loader stubbt /utils/content-swap.ts; ueber diesen Haken meldet er, wer
  // mit welcher Richtung einen Tausch anfragt (test/test-browser-loader.mjs).
  g.__motionStub = (/** @type {string} */ name, /** @type {FakeEl} */ host, /** @type {{ direction?: number }} */ opts) => {
    if (name === 'swapContent' && host?.id === 'budget-body') steps.push(Math.sign(opts?.direction ?? 0));
  };
  try {
    await withBudget({ entries: [MIETE] }, async (page) => {
      // Genau EIN Tausch je Schritt: ein Schritt ohne Tausch gaebe sonst die Richtung des vorigen zurueck.
      const step = async (/** @type {string} */ sel) => {
        const before = steps.length;
        await page.tap(sel);
        assert.equal(steps.length, before + 1, `${sel}: genau ein Tausch`);
        return steps.at(-1);
      };
      assert.equal(await step('#budget-next'), 1, 'weiter: von rechts');
      await step('#budget-prev');
      assert.equal(await step('#budget-prev'), -1, 'zurueck: von links');
      assert.equal(await step('#budget-today'), 1, '"Aktuell" aus dem September: der laufende Monat liegt rechts');
      assert.equal(await step('#budget-tab-accounts'), 1, 'Reiter nach rechts: von rechts');
      assert.equal(await step('#budget-tab-budget'), -1, 'Reiter nach links: von links');
      assert.ok(!page.container.querySelector('.budget-tab-panel--entering'), 'keine eigene Einblend-Klasse neben dem Helfer');
    });
    // Die Berichte blaettern ueber ihren eigenen Zweig (stepPeriod/jumpToCurrentPeriod, reports).
    await withBudget({ tab: 'reports', entries: [MIETE] }, async (page) => {
      const step = async (/** @type {string} */ sel) => {
        const before = steps.length;
        await page.tap(sel);
        assert.equal(steps.length, before + 1, `Berichte ${sel}: genau ein Tausch`);
        return steps.at(-1);
      };
      assert.equal(await step('#budget-prev'), -1, 'Berichte zurueck: von links');
      await step('#budget-prev');
      assert.equal(await step('#budget-next'), 1, 'Berichte weiter: von rechts');
      assert.equal(await step('#budget-today'), 1, 'Berichte "Aktuell" aus der Vergangenheit: von rechts');
    });
  } finally {
    delete g.__motionStub;
  }
});

// --------------------------------------------------------
// D8 (Critique R21): eine Veraenderung ist keine Warnung
// --------------------------------------------------------

test('D8: der Trend der Kennzahlkarten traegt keine Valenzfarbe - auch nicht, wenn die Ausgaben steigen', async () => {
  await withBudget({ entries: [MIETE, GEHALT, MIETE_SEP, GEHALT_SEP] }, async (page) => {
    const trends = [...page.container.querySelectorAll('.metric-grid .metric-card__trend')];
    assert.equal(trends.length, 3, 'Vorbedingung: Einnahmen, Ausgaben (gestiegen) und Saldo tragen ihren Trend');
    for (const trend of trends) assert.ok(trend.classList.contains('metric-card__trend--neutral'), trend.className);
    assert.ok(trends.some((trend) => /budget\.trendDelta/.test(String(trend.textContent))), 'die gestiegenen Ausgaben nennen ihre Veraenderung - neutral heisst nicht "gleich"');
  });
});

// --------------------------------------------------------
// Nur-lesen (#1265 P7): der Riegel vor dem Effekt, gemessen an der Seite
// --------------------------------------------------------

/** @param {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} page */
const writes = (page) => page.asked.filter((path) => /^(POST|PUT|PATCH|DELETE) /.test(path));
/** @param {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} page */
const tapFab = async (page) => {
  const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
  assert.ok(fab, 'Vorbedingung: der FAB steht');
  fab.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('click', { target: fab, bubbles: true }));
  await settle(10);
};

const PENDING = entryRow({ id: 41, title: 'Stromabschlag', amount: -84.5, category: 'housing', date: '2026-10-03', is_pending: 1 });
const KONTO = accountRow({ id: 4, name: 'Girokonto', current_balance: 1200 });

test('Nur-lesen: der Riegel haelt jede schreibende Aktion der Seite auf, laesst die lesenden durch und den Zeilen-Tipp aufs Leseblatt', async () => {
  // Gezeichnet mit Schreibrecht, dann auf `read` gesetzt (ein Rechtewechsel
  // erreicht eine Seite, die schon steht): die Knoepfe sind noch da, der Riegel
  // haelt sie auf.
  await withBudget({ access: 'write', entries: [PENDING, ...GEPLANT] }, async (page) => {
    setPermissions({ admin: false, modules: { budget: 'read' }, widgets: {}, capabilities: {} });
    await page.tap('#budget-list [data-action="confirm"]');
    assert.deepEqual([page.opened.length, writes(page)], [0, []], 'Verbuchen: kein Dialog, kein Schreiben');
    await page.tap('[data-action="toggle-planned"]');
    assert.ok(page.container.querySelector('.budget-ledger-section--planned')?.classList.contains('is-expanded'), 'aufklappen ist lesend');
    await page.tap('#budget-list .budget-entry[data-id="41"] .budget-entry__title');
    assert.equal(page.details.length, 1, 'die Zeile oeffnet das Leseblatt');
    assert.equal(page.details[0].title, 'Stromabschlag');
    assert.deepEqual(page.details[0].actions ?? [], [], 'ohne Bearbeiten');
    assert.equal(page.opened.length, 0, 'nicht den Editor');
  });
  await withBudget({ access: 'write', entries: [PENDING] }, async (page) => {
    await page.tap('#budget-list .budget-entry[data-id="41"] .budget-entry__title');
    assert.ok((page.details[0]?.actions ?? []).length > 0, 'das Paar: mit Schreibrecht traegt das Blatt eine Handlung');
  });
});

/** Ein Klick wie im Browser, mit dem Ereignis in der Hand: die Erfassungsphase am Panel zuerst. */
const clickEvent = (/** @type {FakeEl} */ el) => {
  const ev = new (/** @type {any} */ (globalThis).Event)('click', { target: el, bubbles: true });
  el.dispatchEvent(ev);
  return ev;
};

test('Nur-lesen: der Riegel am Panel (readOnlyLatch) haelt jede schreibende Aktion und jeden WRITE_HOOK schon in der Erfassungsphase an, die lesenden nicht', async () => {
  // Die Handler dahinter fragen selbst noch einmal (zweite und dritte Linie);
  // gemessen wird hier die erste: das Ereignis erreicht keinen Handler.
  await withBudget({ access: 'write', entries: [PENDING, ...GEPLANT] }, async (page) => {
    const confirm = /** @type {FakeEl} */ (page.container.querySelector('#budget-list [data-action="confirm"]'));
    const planned = /** @type {FakeEl} */ (page.container.querySelector('[data-action="toggle-planned"]'));
    assert.ok(confirm && planned, 'Vorbedingung: beide Knoepfe stehen');
    setPermissions({ admin: false, modules: { budget: 'read' }, widgets: {}, capabilities: {} });
    let reached = 0;
    confirm.addEventListener('click', () => { reached += 1; });
    const held = clickEvent(confirm);
    assert.equal(reached, 0, 'vor dem Listener am Knopf selbst (Erfassungsphase)');
    assert.ok(held.stopped && held.defaultPrevented, 'Verbuchen endet am Panel');
    assert.ok(!clickEvent(planned).stopped, 'aufklappen liest nur');
  });
  await withBudget({ tab: 'accounts', access: 'write', accounts: [KONTO] }, async (page) => {
    const edit = /** @type {FakeEl} */ (page.container.querySelector('[data-edit="4"]'));
    const drill = /** @type {FakeEl} */ (page.container.querySelector('[data-drill="4"]'));
    assert.ok(!clickEvent(drill).stopped && !clickEvent(edit).stopped, 'mit Schreibrecht haelt der Riegel nichts an');
    setPermissions({ admin: false, modules: { budget: 'read' }, widgets: {}, capabilities: {} });
    assert.ok(clickEvent(edit).stopped, 'der Stift (WRITE_HOOKS, ohne data-action) endet am Panel');
    assert.ok(!clickEvent(drill).stopped, 'der Kontoauszug liest nur');
  });
});

test('Nur-lesen: Konten - Bearbeiten weg und gesperrt, Kontoauszug und Archiv-Filter bleiben; der FAB legt nur mit Schreibrecht an', async () => {
  const ALT = accountRow({ id: 5, name: 'Altkonto', archived: 1 });
  await withBudget({ tab: 'accounts', access: 'write', accounts: [KONTO, ALT] }, async (page) => {
    assert.ok(page.container.querySelector('[data-edit="4"]'), 'mit Schreibrecht der Stift');
    assert.ok(!page.container.querySelector('.budget-add-account, #budget-add-account'), 'mit Konten kein zweiter Anlegeknopf im Panel');
    await tapFab(page);
    assert.equal(page.opened.length, 1, 'der FAB des Reiters legt ein Konto an');
  });
  await withBudget({ tab: 'accounts', access: 'read', accounts: [KONTO, ALT] }, async (page) => {
    assert.ok(!page.container.querySelector('[data-edit], .budget-account__edit'), 'kein Bearbeiten');
    assert.ok(page.container.querySelector('[data-drill="4"]'), 'der Kontoauszug liest nur und bleibt');
    assert.ok(page.container.querySelector('#budget-toggle-archived'), 'der Archiv-Umschalter ist ein Filter');
    await tapFab(page);
    assert.equal(page.opened.length, 0, 'der Anlege-Handler fragt selbst, auch wenn CSS den FAB versteckt');
  });
});

test('Nur-lesen: jeder schreibende Bedienhaken ohne data-action (WRITE_HOOKS) steht wirklich auf der Seite - und nur mit Schreibrecht', async () => {
  const hooks = String(/** @type {any} */ ((await import('../public/pages/budget/read-only.ts'))).WRITE_HOOKS).split(',').map((s) => s.trim()).sort();
  assert.deepEqual(hooks, ['#budget-add-account-empty', '#budget-empty-loan', '#budget-manage-categories', '#empty-cta-budget', '[data-edit]'],
    'die Liste selbst: ein Haken, der wegfaellt, waere sonst nur auf der Seite unbewacht');
  /** @type {Set<string>} */
  const seen = new Set();
  const states = [
    { tab: 'budget', entries: [] },
    { tab: 'budget', entries: [MIETE] },
    { tab: 'accounts', accounts: [KONTO] },
    { tab: 'accounts', accounts: [] },
    { tab: 'loans' },
  ];
  for (const state of states) {
    await withBudget({ ...state, access: 'write' }, async (page) => {
      for (const hook of hooks) if (page.container.querySelector(hook)) seen.add(hook);
    });
    await withBudget({ ...state, access: 'read' }, async (page) => {
      for (const hook of hooks) assert.ok(!page.container.querySelector(hook), `${hook} steht bei read (${state.tab})`);
    });
  }
  assert.deepEqual([...seen].sort(), hooks, 'ein Haken im Riegel, der nirgends mehr gezeichnet wird, ist tot');
  for (const reading of ['[data-drill]', '[data-responsible]', '#budget-toggle-archived', '#budget-clear-loan-filter']) {
    assert.ok(!hooks.includes(reading), `${reading} liest nur`);
  }
});

test('Nur-lesen: READ_SAFE_ACTIONS nennt nur lesende Aktionen; die schreibenden stehen gezeichnet daneben', async () => {
  const { READ_SAFE_ACTIONS } = /** @type {any} */ (await import('../public/pages/budget/read-only.ts'));
  assert.deepEqual([...READ_SAFE_ACTIONS], ['loan-filter', 'toggle-planned', 'toggle-loan-payments']);
  /** @type {Set<string>} */
  const actions = new Set();
  const collect = (/** @type {any} */ page) => { for (const el of page.container.querySelectorAll('[data-action]')) actions.add(String(el.getAttribute('data-action'))); };
  await withBudget({ entries: [PENDING, ...GEPLANT] }, collect);
  const paid = { ...LOAN, payments: Array.from({ length: 7 }, (_, i) => ({ id: 50 + i, installment_number: i + 1, paid_date: `2026-0${(i % 9) + 1}-01`, amount: 100 })) };
  await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer([paid]) } }, collect);
  for (const writing of ['confirm', 'loan-pay', 'loan-payment-delete']) {
    assert.ok(actions.has(writing), `${writing} steht nicht mehr auf der Seite`);
    assert.ok(!READ_SAFE_ACTIONS.has(writing));
  }
  for (const reading of READ_SAFE_ACTIONS) assert.ok(actions.has(reading), `${reading}: die Positivliste nennt nur, was es gibt`);
});

test('Leerzustaende: ein leerer Monat ist ein Satz und ein Knopf; Darlehen ohne Verweis auf die +-Schaltflaeche', async () => {
  await withBudget({ access: 'write', entries: [] }, async (page) => {
    assert.ok(!page.container.querySelector('.metric-grid, .budget-overview__aside'), 'ohne Buchung keine Bilanz aus drei Nullen');
    assert.ok(page.container.querySelector('#empty-cta-budget'));
  });
  for (const access of /** @type {const} */ (['write', 'read'])) {
    await withBudget({ tab: 'loans', access }, async (page) => {
      assert.doesNotMatch(String(page.container.querySelector('#budget-body')?.textContent), /budget\.loansEmptyDescription/);
      assert.equal(Boolean(page.container.querySelector('#budget-empty-loan')), access === 'write', `${access}: Anlegen-CTA`);
    });
  }
});

test('Plan: kein zweites "+ Budget festlegen" im Koerper - der FAB oeffnet den Dialog mit den Kategorien ohne Plan', async () => {
  const plans = { plans: [{ category: 'food', planned: 400, actual: 310, ratio: 0.775, over: false, remaining: 90 }], savings: null, isCurrentMonth: true };
  await withBudget({ tab: 'plan', answers: { '/budget/plans': { data: plans } } }, async (page) => {
    assert.ok(page.container.querySelector('#budget-plan-rows'), 'Vorbedingung: der Plan steht');
    assert.ok(!page.container.querySelector('.budget-plan-add'), 'der Koerper traegt keinen eigenen Anlegen-Knopf');
    await tapFab(page);
    assert.equal(page.opened.length, 1, 'der FAB oeffnet den Dialog direkt');
    // openAddPlan() zeichnet ueber `mount`; mountedMarkup fuehrt es aus.
    const markup = mountedMarkup(page.opened[0]);
    const offered = [...markup.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]);
    assert.ok(offered.includes('housing') && offered.includes('transport'), `angeboten werden die Kategorien ohne Plan: ${offered.join(', ')}`);
    assert.ok(!offered.includes('food'), 'nicht die, die schon einen Plan hat');
  });
  await withBudget({ tab: 'plan', access: 'read', answers: { '/budget/plans': { data: plans } } }, async (page) => {
    await tapFab(page);
    assert.equal(page.opened.length, 0, 'bei budget: read oeffnet nichts');
  });
});

test('R24 S10-F3: der Tipp auf ein Konto oeffnet sein Leseblatt; das x am Konto-Chip fuehrt in die Konten zurueck', async () => {
  await withBudget({ tab: 'accounts', accounts: [KONTO], entries: [MIETE] }, async (page) => {
    await page.tap('.budget-account__main[data-drill="4"]');
    assert.equal(page.details.length, 1, 'das Blatt, nicht der Auszug');
    assert.equal(page.details[0].title, 'Girokonto');
    assert.equal(page.state.activeTab, 'accounts', 'der Reiter bleibt');
    const statement = page.details[0].actions.find((/** @type {any} */ a) => a.id === 'budget-account-read-statement');
    statement.onClick?.();
    await settle(20);
    assert.equal(page.state.activeTab, 'budget', 'die Nebenhandlung zeigt die Buchungen des Kontos');
    await page.tap('#budget-clear-account-filter');
    assert.equal(page.state.activeTab, 'accounts', 'das x fuehrt dorthin zurueck, woher der Auszug kam');
  });
});

// --------------------------------------------------------
// Sortierung und Konto im Kopf der Liste (Critique R19)
// --------------------------------------------------------

test('Listen-Menue: nach Betrag sortiert die Liste, merkt die Wahl je Geraet und nennt sie im Kopf; das Konto laedt den Auszug vom Server', async () => {
  const KLEIN = entryRow({ id: 51, title: 'Kaffee', amount: -3, category: 'food', date: '2026-10-09' });
  await withBudget({ entries: [MIETE, KLEIN, GEHALT], accounts: [KONTO, accountRow({ id: 9, name: 'Tagesgeld' })] }, async (page) => {
    assert.ok(!page.container.querySelector('#budget-ledger-sort-note'), 'nach Datum (Standard) keine Sortierzeile');
    await page.tap('#budget-list-tools-menu [data-ledger-sort="amount"]');
    assert.equal(page.stage.localStore.map.get('yuvomi:budget:ledger-sort'), 'amount', 'gemerkt je Geraet');
    const note = page.container.querySelector('.budget-list-header #budget-ledger-sort-note');
    assert.match(String(note?.textContent), /budget\.ledgerSortActive/, 'die Sortierzeile steht im Kopf der Liste');
    assert.deepEqual([...page.container.querySelectorAll('#budget-list .budget-entry')].map((row) => row.getAttribute('data-id')), ['1', '51', '2'],
      'erst Ausgaben, dann Einnahmen, je nach Betrag (sortLedger)');
    assert.ok(page.doc.activeElement?.classList.contains('budget-list-tools'), 'der Fokus kehrt an den Menueknopf zurueck');
    const before = page.asked.length;
    await page.tap('#budget-list-tools-menu [data-ledger-account="9"]');
    assert.ok(page.asked.slice(before).some((path) => /^\/budget\?month=2026-10&.*account_id=9/.test(path) || /^\/budget\?.*account_id=9/.test(path)),
      `das Konto laedt den Kontoauszug vom Server: ${page.asked.slice(before).join(', ')}`);
    assert.equal(page.state.accountFilterId, 9);
    assert.ok(page.doc.activeElement?.classList.contains('budget-list-tools'));
  });
  await withBudget({ entries: [MIETE, KLEIN, GEHALT], local: [['yuvomi:budget:ledger-sort', 'amount']] }, async (page) => {
    assert.ok(page.container.querySelector('#budget-ledger-sort-note'), 'die gemerkte Wahl gilt beim naechsten Oeffnen');
  });
});

test('#3342: zwei Raten am selben Tag mit derselben Nummer stehen in der Reihenfolge des Servers, nicht der gewaehlten Kartensortierung', async () => {
  const A = { ...LOAN, id: 1, title: 'Autokredit', borrower: 'Bank A', remaining_amount: 100, payments: [{ id: 61, installment_number: 2, paid_date: '2026-10-01', amount: 100 }] };
  const B = { ...LOAN, id: 2, title: 'Kueche', borrower: 'Bank B', remaining_amount: 5000, payments: [{ id: 62, installment_number: 2, paid_date: '2026-10-01', amount: 100 }] };
  for (const order of [[A, B], [B, A]]) {
    await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer(order) } }, async (page) => {
      const payments = () => [...page.container.querySelectorAll('.budget-entry--loan')].map((row) => Number(row.getAttribute('data-loan-id')));
      const server = order.map((loan) => loan.id);
      assert.deepEqual(payments(), server, 'Gleichstand: die Reihenfolge des Servers');
      for (const sort of ['balance', 'rate', 'start']) {
        await page.tap(`#budget-loan-tools-menu [data-loan-sort="${sort}"]`);
        assert.deepEqual(payments(), server, `Kartensortierung ${sort}: die Ratenliste tauscht nicht`);
      }
    });
  }
});

test('#3342: ein gefiltertes Darlehen zeigt in der Ratenliste nur seine eigenen Raten', async () => {
  const A = { ...LOAN, id: 1, title: 'Autokredit', borrower: 'Bank A', payments: [{ id: 71, installment_number: 1, paid_date: '2026-09-01', amount: 100 }] };
  const B = { ...LOAN, id: 2, title: 'Kueche', borrower: 'Bank B', payments: [{ id: 72, installment_number: 1, paid_date: '2026-10-01', amount: 100 }] };
  await withBudget({ tab: 'loans', answers: { '/budget/loans': loansAnswer([A, B]) } }, async (page) => {
    const payments = () => [...page.container.querySelectorAll('.budget-entry--loan')].map((row) => Number(row.getAttribute('data-loan-id')));
    assert.deepEqual(payments(), [2, 1], 'Vorbedingung: ungefiltert beide, die neuere zuerst');
    const filters = () => [...page.container.querySelectorAll('[data-action="loan-filter"]')]
      .map((f) => [f.getAttribute('data-id'), f.getAttribute('role'), f.getAttribute('aria-checked')]).sort();
    assert.deepEqual(filters(), [['1', 'menuitemcheckbox', 'false'], ['2', 'menuitemcheckbox', 'false']]);
    await page.tap('[data-action="loan-filter"][data-id="1"]');
    assert.equal(page.state.loanFilterId, 1);
    assert.deepEqual(filters(), [['1', 'menuitemcheckbox', 'true']], 'der Umschalter sagt an, dass gefiltert ist');
    assert.deepEqual(payments(), [1], 'nur die Raten des gefilterten Darlehens');
  });
});

test('#3342: eine spaete Suchantwort ueberschreibt das geleerte Suchfeld nicht - die Liste bleibt beim Monat', async () => {
  /** @type {Array<() => void>} */
  const held = [];
  const entries = [MIETE, GEHALT, MIETE_SEP];
  const budgetAnswer = (/** @type {string} */ path) => {
    const url = new URL(path, 'http://x');
    const q = url.searchParams.get('q');
    if (q == null) return { data: structuredClone(entries.filter((e) => String(e.date).startsWith(url.searchParams.get('month') ?? ''))) };
    // Die Suche haengt, bis der Fall sie freigibt: sie kommt nach dem Leeren an.
    return new Promise((resolve) => { held.push(() => resolve({ data: structuredClone(entries.filter((e) => /miete/i.test(String(e.title)))), meta: { truncated: false } })); });
  };
  await withBudget({ entries, answers: { '/budget': budgetAnswer } }, async (page) => {
    const ids = () => [...page.container.querySelectorAll('#budget-list .budget-entry')].map((row) => row.getAttribute('data-id')).sort();
    assert.deepEqual(ids(), ['1', '2'], 'Vorbedingung: der Oktober');
    const input = /** @type {FakeEl} */ (page.container.querySelector('#budget-ledger-search'));
    await typeSearch(input, 'miete');
    assert.equal(held.length, 1, 'Vorbedingung: die Suche ist unterwegs');
    await typeSearch(input, '');
    assert.deepEqual(ids(), ['1', '2'], 'Vorbedingung: das geleerte Feld zeigt den Monat');
    held[0]();
    await settle(20);
    // Bei leerem Feld zeichnet die Liste den Monat ohnehin, die Zeilen koennen hier
    // nicht kippen; was die alte Antwort anrichtet, steht im Zustand, den findEntry()
    // und die naechste Zeichnung lesen. Die Zeilen misst der Fall darunter.
    assert.equal(page.state.ledgerResults, null, 'die Treffer der ueberholten Suche bleiben draussen');
  });
});

test('#3342: zwei Suchen ueberholen sich - die Liste zeigt die Treffer der letzten, nicht der zuletzt angekommenen', async () => {
  const MILCH = entryRow({ id: 7, title: 'Milch', amount: -3, category: 'food', date: '2026-10-09' });
  const entries = [MIETE, GEHALT, MIETE_SEP, MILCH];
  /** @type {Array<() => void>} */
  const held = [];
  const budgetAnswer = (/** @type {string} */ path) => {
    const url = new URL(path, 'http://x');
    const q = url.searchParams.get('q');
    if (q == null) return { data: structuredClone(entries.filter((e) => String(e.date).startsWith(url.searchParams.get('month') ?? ''))) };
    const answer = { data: structuredClone(entries.filter((e) => String(e.title).toLowerCase().includes(q.toLowerCase()))), meta: { truncated: false } };
    // "mi" haengt, bis der Fall sie freigibt; "miete" kommt sofort.
    if (q === 'mi') return new Promise((resolve) => { held.push(() => resolve(answer)); });
    return answer;
  };
  await withBudget({ entries, answers: { '/budget': budgetAnswer } }, async (page) => {
    const ids = () => [...page.container.querySelectorAll('#budget-list .budget-entry')].map((row) => row.getAttribute('data-id')).sort();
    const input = /** @type {FakeEl} */ (page.container.querySelector('#budget-ledger-search'));
    await typeSearch(input, 'mi');
    assert.equal(held.length, 1, 'Vorbedingung: die erste Suche ist unterwegs');
    await typeSearch(input, 'miete');
    assert.deepEqual(ids(), ['1', '5'], 'Vorbedingung: die zweite Suche zeigt ihre Treffer');
    held[0]();
    await settle(20);
    assert.deepEqual(ids(), ['1', '5'], 'die spaet angekommene erste Suche zeichnet ihre Treffer (Milch) nicht ueber die zweite');
  });
});

// --------------------------------------------------------
// Aufbau der Uebersicht: Kopfzeilen, Diagramm, Kurzzeile, Listenkopf
// --------------------------------------------------------

const SCHMAL = { ...DESKTOP, containers: { 'budget-page': 700 } };
const BREIT = { ...DESKTOP, containers: { 'budget-page': 1100 } };
const HANDY = { ...PHONE, containers: { 'budget-page': 390 } };
const AUSGABEN = ['housing', 'food', 'transport', 'leisure', 'education'].map((category, i) => entryRow({ id: 300 + i, title: category, amount: -500 + i * 100 - 50, category, date: `2026-10-0${i + 1}` }));
const q = (/** @type {{ container: FakeEl }} */ page, /** @type {string} */ sel) => {
  const el = /** @type {any} */ (page.container.querySelector(sel));
  assert.ok(el, `${sel} fehlt`);
  return el;
};

test('Buchungszeile: geplant, Wiederkehr und Beleg stehen am Datum, vor der Kategorie', async () => {
  const ALLES = entryRow({ id: 70, title: 'Strom', amount: -60, category: 'housing', date: '2026-10-28', is_recurring: 1, recurrence_interval: 'monthly', attachments: [{ id: 1 }], attachment_count: 1 });
  await withBudget({ entries: [ALLES] }, async (page) => {
    const meta = q(page, '.budget-entry[data-id="70"] .budget-entry__meta');
    const icons = [...meta.querySelectorAll('[data-lucide]')].map((i) => i.getAttribute('data-lucide'));
    assert.deepEqual(icons.length, 3, `drei Zeichen: ${icons.join(', ')}`);
    const words = [...meta.childNodes].map((n) => (n.nodeType === 3 ? String(n.textContent).trim() : (n.nodeType === 1 ? '#' : ''))).filter(Boolean);
    assert.match(words[0], /28/, 'erst das Datum');
    assert.deepEqual(words.slice(1, 4), ['#', '#', '#'], 'dann die Zeichen');
    assert.match(words.slice(4).join(' '), /budget\.categoryHousing/, 'dann die Kategorie');
  });
});

test('"Nur Ausgaben" steht im Kopf der Bilanz, dessen Zeile die Trefferhoehe fasst und an der Bahn endet; Hoehe und Form kommen vom Chip', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [MIETE] }, async (page) => {
    const head = q(page, '.budget-summary-head');
    const toggle = head.querySelector('#budget-expenses-only');
    assert.ok(toggle && head.querySelector('h2#budget-summary-title'), 'Titel und Umschalter teilen eine Zeile');
    for (const env of [BREIT, HANDY]) {
      assert.equal(css.value(head, 'min-height', { env }), token('--target-base'));
      for (const prop of ['min-height', 'padding', 'font-size', 'border']) assert.equal(css.value(toggle, prop, { env }), null, prop);
      assert.equal(css.value(toggle, 'content', { env, pseudo: 'before' }), null, 'keine eigene Treffflaeche daneben');
    }
    assert.equal(css.value(head, 'max-width', { env: SCHMAL }), css.value(q(page, '.budget-list-section'), 'max-width', { env: SCHMAL }) ?? css.value(head, 'max-width', { env: HANDY }));
    assert.notEqual(css.value(head, 'max-width', { env: SCHMAL }), 'none', 'einspaltig endet der Umschalter an der Bahn');
  });
});

test('Jeder Abschnittstitel des Moduls ist ein h2 in einem Stil, auch unter Plan, Konten und Darlehen', async () => {
  const css = stylesheet('../public/styles/typography.css');
  const titles = '.budget-chart-section__title, .budget-list-header__title, .panel-head__title, .budget-plan__section-title, .budget-loan-transactions__title';
  /** @type {Array<[string, Record<string, unknown>, number]>} */
  const tabs = [['budget', {}, 2], ['accounts', {}, 1], ['loans', { answers: { '/budget/loans': LOANS() } }, 1], ['plan', { answers: { '/budget/plans': { data: { plans: [{ category: 'food', amount: 300, actual: -20 }], savings: null, isCurrentMonth: true } } } }, 1], ['reports', { answers: { '/budget/stats': { data: { range: 'month', from: '2026-10-01', to: '2026-10-31', series: [{ period: '2026-10-05', income: 0, expenses: -950 }], totals: { income: 0, expenses: -950 }, byCategory: [{ category: 'housing', income: 0, expenses: -950 }], comparison: null, plans: null } } } }, 1]];
  for (const [tab, options, least] of tabs) {
    await withBudget({ tab, entries: [MIETE], accounts: [KONTO], ...options }, async (page) => {
      const found = /** @type {FakeEl[]} */ ([...page.container.querySelectorAll(titles)]);
      assert.ok(found.length >= least, `${tab}: ${found.length} Titel`);
      for (const el of found) {
        assert.equal(el.tagName.toLowerCase(), 'h2', `${tab}: .${el.className}`);
        assert.equal(css.value(el, 'font-size', { env: DESKTOP }), token('--text-xl'), `${tab}: .${el.className}`);
        assert.ok(!['uppercase'].includes(String(css.value(el, 'text-transform', { env: DESKTOP }))), 'kein Versal-Label');
      }
      if (tab === 'plan') assert.ok(!page.container.querySelector('#budget-plan-panel h3'), 'kein h3 direkt unter dem h1');
    });
  }
});

test('Der Trend einer Kennzahl zeigt ein Symbol, kein Textzeichen', async () => {
  await withBudget({ entries: [MIETE, MIETE_SEP, GEHALT, entryRow({ id: 8, title: 'Gehalt', amount: 2500, category: 'Erwerbseinkommen', date: '2026-09-01' })] }, async (page) => {
    const icon = (/** @type {string} */ card) => q(page, `${card} .metric-card__trend [data-lucide]`).getAttribute('data-lucide');
    assert.equal(icon('.metric-card--expenses'), 'trending-up');
    assert.equal(icon('.metric-card--income'), 'trending-down');
    assert.doesNotMatch(String(q(page, '.metric-grid').textContent), /[▲▼]/);
    for (const file of ['typography.css', 'panel.css']) assert.ok(!['uppercase'].includes(String(stylesheet(`../public/styles/${file}`).value(q(page, '.metric-card__label'), 'text-transform', { env: DESKTOP }))), `${file}: das Kennzahl-Label ist kein Versal-Label`);
  });
});

test('Kategorie-Diagramm: einspaltig stehen nur die drei groessten Ausgaben und die Einnahmen-Summe, zweispaltig und aufgeklappt alles', async () => {
  // Die Kaskade merkt sich je Element ihr Ergebnis: nach einem Klassenwechsel neu lesen.
  let css = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [...AUSGABEN, GEHALT] }, async (page) => {
    const section = q(page, '.budget-chart-section');
    const shown = (/** @type {any} */ el, /** @type {any} */ env) => {
      for (let n = el; n && n !== page.container; n = n.parentElement) if (css.value(n, 'display', { env }) === 'none') return false;
      return true;
    };
    const rows = (/** @type {any} */ env) => [...section.querySelectorAll('.budget-bar-row')].filter((r) => shown(r, env)).length;
    const income = q(page, '.budget-chart-head__income');
    const more = q(page, '#budget-chart-more');
    assert.deepEqual([rows(BREIT), rows(SCHMAL)], [6, 3]);
    assert.ok(!shown(q(page, '.budget-chart-block--income'), SCHMAL), 'die Einnahmen fuellen nicht auf');
    assert.deepEqual([shown(income, BREIT), shown(income, SCHMAL)], [false, true], 'ihre Summe steht dafuer im Titel');
    assert.deepEqual([shown(more, BREIT), shown(more, SCHMAL), shown(more, HANDY)], [false, true, false], 'am Telefon klappt die Kurzzeile auf');
    assert.ok(q(page, '.budget-chart-head').contains(more) && q(page, '.budget-chart-head').contains(income), 'Knopf und Summe in der Titelzeile');
    assert.equal(more.getAttribute('aria-expanded'), 'false');
    assert.equal(more.getAttribute('aria-controls'), 'budget-chart');
    await page.tap('#budget-chart-more');
    css = stylesheet('../public/styles/budget.css');
    assert.equal(rows(SCHMAL), 6, 'aufgeklappt steht alles');
    assert.ok(shown(section, HANDY), 'auch am Telefon');
    assert.deepEqual(['#budget-chart-more', '#budget-categories-more'].map((s) => q(page, s).getAttribute('aria-expanded')), ['true', 'true'], 'beide Knoepfe melden denselben Zustand');
    assert.equal(q(page, '.budget-chart-more__label').textContent, 'budget.showFewerCategories');
    assert.ok(q(page, '.budget-chart-section') === section, 'ohne Neuaufbau');
    await page.tap('#budget-categories-more');
    assert.equal(more.getAttribute('aria-expanded'), 'false');
  });
  await withBudget({ entries: [GEHALT] }, async (page) => {
    assert.ok(page.container.querySelector('.budget-chart-block--income.budget-chart-block--lead'), 'ohne Ausgaben fuehren die Einnahmen');
  });
  await withBudget({ entries: AUSGABEN.slice(0, 3) }, async (page) => {
    assert.ok(!page.container.querySelector('#budget-chart-more'), 'nichts verborgen: kein Knopf');
  });
});

test('Uebersicht mobil: die Kurzzeile steht vorn und klappt die Bilanz auf; ab Tablet-Breite stehen die Karten', async () => {
  let css = stylesheet('../public/styles/budget.css');
  let panel = stylesheet('../public/styles/panel.css');
  const neuLesen = () => { css = stylesheet('../public/styles/budget.css'); panel = stylesheet('../public/styles/panel.css'); };
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    const aside = q(page, '.budget-overview__aside');
    assert.deepEqual([...aside.children].slice(0, 2).map((c) => (c.classList.contains('budget-glance') ? 'glance' : c.id)), ['glance', 'budget-balance-details']);
    const details = q(page, '#budget-balance-details');
    assert.ok(details.querySelector('.budget-summary-head') && details.querySelector('.metric-grid'), 'Titel und Karten warten hinter der Zeile');
    const glance = q(page, '.budget-glance');
    const display = (/** @type {any} */ el, /** @type {any} */ env) => css.value(el, 'display', { env, state: hasState() }) ?? panel.value(el, 'display', { env, state: hasState() });
    assert.deepEqual([display(glance, HANDY), display(glance, BREIT)], ['block', 'none']);
    assert.deepEqual([display(details, HANDY) === 'none', display(details, BREIT) === 'none'], [true, false]);
    assert.equal(display(q(page, '.budget-chart-section'), HANDY), 'none');
    const text = (/** @type {string} */ sel) => String(q(page, sel).textContent).replace(/\s+/g, ' ').trim();
    assert.equal(text('.budget-glance__value--positive'), '1.450,00 €');
    assert.deepEqual([...glance.querySelectorAll('.budget-glance__flow')].map((f) => String(f.textContent).replace(/\s+/g, '')), ['budget.income2.400,00€', 'budget.expenses950,00€']);
    assert.equal(text('.budget-glance__title'), 'budget.showAllCategories{"count":2}');
    // Eingeklappt EINE Zeile: Etikett und Saldo, sonst nichts.
    const flows = q(page, '.budget-glance__flows');
    const cats = q(page, '.budget-glance__categories');
    assert.deepEqual([display(flows, HANDY), display(cats, HANDY)], ['none', 'none']);
    assert.equal(panel.value(q(page, '.budget-glance__lead'), 'flex-direction', { env: HANDY }), 'row');
    const more = q(page, '#budget-balance-more');
    assert.deepEqual([more.getAttribute('aria-expanded'), more.getAttribute('aria-controls')], ['false', 'budget-balance-details']);
    await page.tap('#budget-balance-more');
    neuLesen();
    assert.ok(q(page, '#budget-balance-more') === more, 'kein Neuaufbau');
    assert.equal(more.getAttribute('aria-expanded'), 'true');
    assert.notEqual(display(details, HANDY), 'none', 'aufgeklappt stehen die Karten');
    await page.tap('#budget-categories-more');
    neuLesen();
    assert.notEqual(display(q(page, '.budget-chart-section'), HANDY), 'none', '"Alle Kategorien" klappt das Diagramm auf');
    assert.notEqual(display(flows, HANDY), 'none');
    assert.notEqual(display(cats, HANDY), 'none');
    await page.tap('#budget-balance-more');
    neuLesen();
    assert.equal(display(details, HANDY), 'none');
  });
  await withBudget({ entries: [MIETE, GEHALT], local: [[EXPENSES_ONLY_KEY, '1']] }, async (page) => {
    assert.equal(q(page, '.budget-glance__label').textContent, 'budget.expenses');
    assert.ok(!page.container.querySelector('.budget-glance__flows'));
  });
  await withBudget({ entries: [MIETE, entryRow({ id: 11, title: 'Miete', amount: -950, category: 'housing', date: '2026-11-01' })] }, async (page) => {
    await page.tap('#budget-next');
    assert.equal(q(page, '.budget-glance__label').textContent, 'budget.summaryTitleForecast');
    assert.ok(page.container.querySelector('.budget-glance__value--forecast'));
  });
});

test('Uebersicht mobil (#1508): was die Kurzzeile aufklappt, blendet ein statt zu springen; am Desktop bewegt sich das Diagramm nicht', async () => {
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    /** @type {string[]} */
    const moved = [];
    const names = new Map(['#budget-balance-details', '.budget-chart-section'].map((sel) => [q(page, sel), sel]));
    const stub = /** @type {any} */ (globalThis);
    stub.__expandIn = (/** @type {any} */ el) => { moved.push(names.get(el) ?? 'etwas anderes'); };
    const real = globalThis.getComputedStyle;
    let folded = 'none';
    globalThis.getComputedStyle = /** @type {any} */ (() => ({ opacity: '1', display: folded, getPropertyValue: () => '' }));
    try {
      await page.tap('#budget-balance-more');
      assert.deepEqual(moved, ['#budget-balance-details']);
      await page.tap('#budget-categories-more');
      assert.deepEqual(moved, ['#budget-balance-details', '.budget-chart-section']);
      await page.tap('#budget-balance-more');
      await page.tap('#budget-categories-more');
      folded = 'block';
      await page.tap('#budget-categories-more');
      assert.equal(moved.length, 2, 'Zuklappen und der schon sichtbare Abschnitt bewegen nichts');
    } finally { globalThis.getComputedStyle = real; delete stub.__expandIn; }
  });
});

test('Listenkopf: Gruppierung, Kategorien und CSV stehen in EINEM Menue; ein leerer Monat bietet weder Export noch Gruppierung', async () => {
  const MIT = entryRow({ id: 71, title: 'Kino', amount: -20, category: 'leisure', date: '2026-10-03', responsible_users: [{ id: 3, display_name: 'Clara' }] });
  await withBudget({ entries: [MIT] }, async (page) => {
    const actions = q(page, '.budget-list-header__actions');
    assert.deepEqual([...actions.children].filter((c) => c.tagName.toLowerCase() === 'button').map((b) => b.getAttribute('popovertarget')), ['budget-list-tools-menu'], 'genau ein Knopf');
    const menu = page.menu('budget-list-tools-menu');
    assert.equal(menu.getAttribute('role'), 'menu');
    const roleOf = (/** @type {string} */ sel) => menu.querySelector(sel)?.getAttribute('role');
    assert.deepEqual([roleOf('#budget-group-responsible'), roleOf('#budget-manage-categories'), roleOf('.budget-csv-export')], ['menuitemcheckbox', 'menuitem', 'menuitem']);
    assert.equal(menu.querySelector('.budget-csv-export')?.getAttribute('href'), '/api/v1/budget/export?month=2026-10');
    await page.tap('#budget-group-responsible');
    assert.equal(page.menu('budget-list-tools-menu').querySelector('#budget-group-responsible')?.getAttribute('aria-checked'), 'true');
  });
  await withBudget({ entries: [] }, async (page) => {
    const menu = page.container.querySelector('#budget-list-tools-menu') ? page.menu('budget-list-tools-menu') : null;
    assert.ok(!menu?.querySelector('.budget-csv-export') && !menu?.querySelector('#budget-group-responsible'));
  });
});

test('Der Reiter steht in der Adresse, ohne neuen Verlaufseintrag; fremde Parameter bleiben', async () => {
  await withBudget({ entries: [MIETE], search: '?tab=budget&group=4' }, async (page) => {
    const history = /** @type {any} */ (page.stage.history);
    /** @type {string[]} */
    const pushed = [];
    const push = history.pushState;
    history.pushState = (/** @type {unknown[]} */ ...args) => { pushed.push(String(args[2])); push.apply(history, args); };
    await page.tap('#budget-tab-loans');
    const params = new URLSearchParams(/** @type {any} */ (globalThis).location.search);
    assert.deepEqual([params.get('tab'), params.get('group')], ['loans', '4']);
    assert.equal(history.state?.path, '/budget?tab=loans&group=4', 'popstate findet den Reiter');
    assert.deepEqual(pushed, []);
  });
});

test('Loeschen rechnet die Buchung sofort aus Bilanz und Diagramm, Rueckgaengig wieder hinein - im anderen Monat nicht', async () => {
  const KINO = entryRow({ id: 72, title: 'Kino', amount: -40, category: 'leisure', date: '2026-10-04' });
  const SERIE = [entryRow({ id: 73, title: 'Abo', amount: -10, category: 'food', date: '2026-10-05', is_recurring: 1, recurrence_interval: 'weekly' }), entryRow({ id: 74, title: 'Abo', amount: -10, category: 'food', date: '2026-10-12', recurrence_parent_id: 73 })];
  const expenses = (/** @type {any} */ page) => String(q(page, '.metric-card--expenses .metric-card__value').textContent).replace(/\s/g, ' ');
  const { deleteEntry } = await import('../public/pages/budget/entry-actions.ts');
  await withBudget({ entries: [MIETE, KINO, MIETE_SEP] }, async (page) => {
    const before = page.asked.length;
    await deleteEntry(72);
    await settle(40);
    assert.equal(expenses(page), '950,00 €');
    assert.ok(!page.container.querySelector('.budget-entry[data-id="72"]'));
    assert.ok(!page.container.querySelector('[data-bar-key="expenses:leisure"]'), 'die leere Kategorie faellt aus dem Diagramm');
    assert.equal(page.asked.length, before, 'ohne Server');
    page.undos.at(-1).restore();
    await settle(40);
    assert.equal(expenses(page), '990,00 €');
    assert.ok(page.container.querySelector('.budget-entry[data-id="72"]') && page.container.querySelector('[data-bar-key="expenses:leisure"]'));
    await deleteEntry(72);
    await page.tap('#budget-prev');
    page.undos.at(-1).restore();
    await settle(40);
    assert.equal(expenses(page), '900,00 €', 'nach dem Blaettern rechnet Rueckgaengig nicht in den falschen Monat');
    assert.ok(!page.state.entries.some((/** @type {Record<string, unknown>} */ e) => e.id === 72), 'und stellt die Buchung nicht in seine Liste');
  });
  await withBudget({ entries: [MIETE, ...SERIE] }, async (page) => {
    const deleting = deleteEntry(73);
    await page.dialog();
    await page.tap('#rcs-series');
    await deleting;
    await settle(40);
    assert.equal(expenses(page), '950,00 €', 'die ganze Serie');
    page.undos.at(-1).restore();
    await settle(40);
    assert.equal(expenses(page), '970,00 €');
  });
});

test('Der Punkt einer Ausgabe traegt Farbe und Schraffur ihrer Kategorie wie der Balken; eine Einnahme hat keine', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [...AUSGABEN, GEHALT] }, async (page) => {
    const dot = (/** @type {number} */ id) => q(page, `.budget-entry[data-id="${id}"] .budget-entry__indicator`);
    const colors = new Set();
    for (const e of AUSGABEN) {
      const track = q(page, `[data-bar-key="expenses:${e.category}"]`).parentElement;
      const color = /--bar-fill:([^;]+)/.exec(track.getAttribute('style'))?.[1];
      assert.ok(color, `${e.category}: die Bahn traegt die Farbe, der Stummel liest sie dort (#2084)`);
      assert.doesNotMatch(String(track.firstElementChild.getAttribute('style')), /--bar-fill/, 'das Fuell-Element erbt sie');
      assert.equal(/--entry-color:([^;]+)/.exec(dot(Number(e.id)).getAttribute('style'))?.[1].trim(), color.trim(), String(e.category));
      assert.equal(dot(Number(e.id)).getAttribute('data-texture'), track.firstElementChild.getAttribute('data-texture') ?? track.getAttribute('data-texture'), `${e.category}: Schraffur`);
      colors.add(color.trim());
    }
    assert.equal(colors.size, AUSGABEN.length, 'jede Kategorie eine eigene');
    assert.ok(!/--entry-color/.test(dot(2).getAttribute('style') ?? ''));
    const housing = q(page, '[data-bar-key="expenses:housing"]');
    const want = css.value(housing, 'background-color', { env: DESKTOP });
    assert.match(String(want), /^#/);
    assert.equal(css.value(dot(300), 'background-color', { env: DESKTOP }), want, 'der Punkt malt dieselbe Farbe');
    assert.equal(css.value(housing.parentElement, 'background-color', { env: DESKTOP, pseudo: 'after' }), want, 'der Stummel am Bahnanfang auch');
  });
  // Eine Kategorie ohne Balken (die Bilanz kennt sie nicht): die Farbe kommt aus dem Katalog.
  const punkt = async (/** @type {Record<string, unknown>} */ answers) => {
    let style = null;
    await withBudget({ entries: AUSGABEN, answers }, (page) => { style = q(page, '.budget-entry[data-id="304"] .budget-entry__indicator').getAttribute('style'); });
    return style;
  };
  const leer = { month: '2026-10', income: 0, expenses: 0, balance: 0, byCategory: [], transfers: 0, pending: { count: 0, income: 0, expenses: 0 } };
  const ohneBilanz = await punkt({ '/budget/summary': { data: leer } });
  assert.match(String(ohneBilanz), /--entry-color/);
  assert.equal(ohneBilanz, await punkt({}), 'dieselbe wie mit Balken');
  // Aufgeklappt: die Unterkategorien tragen die Farbe ihrer Kategorie (einen Stummel haben sie nicht).
  const [first, second] = META.subcategories.housing;
  const wohnen = [first, second].map((sub, i) => entryRow({ id: 310 + i, title: sub.key, amount: -(i + 1) * 100, category: 'housing', subcategory: sub.key, date: '2026-10-04' }));
  await withBudget({ entries: [...wohnen, AUSGABEN.find((e) => e.category !== 'housing') ?? {}] }, async (page) => {
    await page.tap('[data-category-filter="housing"]');
    const want = stylesheet('../public/styles/budget.css').value(q(page, '[data-bar-key="expenses:housing"]'), 'background-color', { env: DESKTOP });
    const bars = [...page.container.querySelectorAll('[data-subcategory-filter] .budget-bar-row__fill')];
    assert.equal(bars.length, 2);
    for (const bar of bars) assert.equal(css.value(bar, 'background-color', { env: DESKTOP }), want, 'Unterkategorie: der Balken');
  });
});

test('Das Werkzeug-Menue der Liste geht ueber die Haken der Seite auf: Eintraege eingehaengt, Ausloeser gemeldet, Pfeiltasten, nach der Wahl zu', async () => {
  // page.menu() haengt die Eintraege selbst ein; hier muss es die Seite tun (installPopoverMenus).
  await withBudget({ entries: [MIETE], globals: { HTMLElement: FakeElement } }, async (page) => {
    const menu = q(page, '#budget-list-tools-menu');
    const trigger = q(page, '[popovertarget="budget-list-tools-menu"]');
    const fire = (/** @type {any} */ target, /** @type {string} */ type, /** @type {Record<string, unknown>} */ init) => {
      target.dispatchEvent(Object.assign(new (/** @type {any} */ (globalThis).Event)(type, { bubbles: true }), { target, preventDefault() {}, ...init }));
    };
    fire(menu, 'beforetoggle', { newState: 'open' });
    const items = [...menu.querySelectorAll('.popover-menu__item')];
    assert.ok(items.length > 1, 'die Eintraege stehen im Menue');
    fire(menu, 'toggle', { newState: 'open' });
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const first = items.indexOf(page.doc.activeElement);
    assert.ok(first >= 0, 'der Fokus steht auf einem Eintrag');
    fire(items[first], 'keydown', { key: 'ArrowDown' });
    assert.equal(items.indexOf(page.doc.activeElement), (first + 1) % items.length, 'Pfeil nach unten wandert weiter');
    let closed = 0;
    menu.hidePopover = () => { closed += 1; };
    items[first].click();
    assert.equal(closed, 1, 'die Wahl schliesst das Menue');
  });
});

test('#1844: die erwartete Abo-Zeile fuehrt in den Abo-Reiter, auch bei Nur-lesen, und nimmt dort die Filter weg', async () => {
  const abos = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts')).__test.state;
  const zuvor = { query: abos.query, categoryId: abos.categoryId, paymentMethodId: abos.paymentMethodId, status: abos.status, sort: abos.sort };
  const ERWARTET_ABO = { ...entryRow({ id: -5, title: 'Fitness', amount: -30, category: 'leisure', date: '2026-10-20', is_pending: 1 }), expected: true, subscription_id: 5 };
  try {
    for (const access of /** @type {const} */ (['write', 'read'])) {
      await withBudget({ access, entries: [MIETE, ERWARTET_ABO] }, async (page) => {
        Object.assign(abos, { query: 'gym', categoryId: '4', paymentMethodId: '6', status: 'paused', sort: 'name' });
        await page.tap('[data-open-subscription]');
        await settle(20);
        assert.equal(page.state.activeTab, 'subscriptions', access);
        assert.deepEqual([abos.query, abos.categoryId, abos.paymentMethodId, abos.status], ['', '', '', 'all'], 'das Abo, zu dem die Zeile fuehrt, steht da');
        assert.equal(abos.sort, 'name', 'die Sortierung nimmt nichts weg und bleibt');
        assert.equal(page.doc.activeElement?.id, 'budget-tab-subscriptions');
        assert.equal(page.details.length, 0, 'kein Leseblatt');
      });
    }
  } finally { Object.assign(abos, zuvor); }
});

test('Die Leitzahl misst nach jedem Zeichnen, ob sie passt (fitMetricLeads)', async () => {
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    const measured = (/** @type {string} */ sel) => FIT_OBSERVED.includes(q(page, sel));
    assert.ok(measured('.budget-balance-card') && measured('#budget-balance-more'), 'beim ersten Bild: Karte und Kurzzeile');
    const before = q(page, '.budget-balance-card');
    await page.tap('#budget-next');
    await page.tap('#budget-prev');
    assert.ok(q(page, '.budget-balance-card') !== before || FIT_OBSERVED.filter((el) => el === before).length > 1, 'Vorbedingung: neu gezeichnet');
    assert.ok(measured('.budget-balance-card'), 'und nach dem Neuaufbau');
  });
  const ABO = { id: 5, name: 'Gym', amount: 12, currency: 'EUR', billing_cycle: 'monthly', next_payment_date: '2026-11-01', status: 'active' };
  await withBudget({ tab: 'subscriptions', answers: { '/budget/subscriptions': { data: { subscriptions: [ABO], summary: { active_count: 1, base_currency: 'EUR', monthly_total: 12, monthly_budget: 0, remaining_budget: null, by_category: [], by_payment_method: [] }, rates: null } } } }, async (page) => {
    const lead = /** @type {FakeEl | null} */ (page.container.querySelector('#budget-subscriptions-panel .metric-card--lead, #budget-subscriptions-panel .budget-glance--lead .budget-glance__row'));
    assert.ok(lead && FIT_OBSERVED.includes(lead), 'die Leitzahl der Abos ebenso');
  });
});

// --------------------------------------------------------
// Konten und Darlehen
// --------------------------------------------------------

test('Konten: das Nettovermoegen ist eine Kurzzeile ueber den Konten, in Textfarbe; rot ist nur ein Minus', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const panel = stylesheet('../public/styles/panel.css');
  const MINUS = accountRow({ id: 9, name: 'Dispo', current_balance: -500 });
  for (const [accounts, tone] of /** @type {Array<[any[], string]>} */ ([[[KONTO], 'neutral'], [[KONTO, MINUS], 'negative'], [[], 'neutral']])) {
    const konten = accounts.map((a) => (a.id === 4 ? { ...a, current_balance: 100 } : a));
    await withBudget({ tab: 'accounts', accounts: konten, entries: [MIETE] }, async (page) => {
      const wrap = q(page, '.budget-accounts');
      const glance = q(page, '.budget-glance');
      assert.ok(wrap.children[0] === glance, 'Kurzzeile zuerst, dann die Liste oder der Leerzustand');
      assert.ok(glance.classList.contains('budget-glance--everywhere'));
      assert.equal(glance.querySelectorAll('.budget-glance__value').length, 1);
      assert.ok(q(page, '.budget-glance__value').classList.contains(`budget-glance__value--${tone}`), tone);
      assert.ok(!page.container.querySelector('#budget-body .metric-card'), 'keine Karte daneben');
      const colors = [...page.container.querySelectorAll('.budget-account__balance')].map((el) => [DESKTOP, PHONE].map((env) => css.value(/** @type {any} */ (el), 'color', { env })));
      assert.deepEqual(colors, konten.map((a) => { const ton = a.current_balance < 0 ? token('--color-danger') : null; return [ton, ton]; }));
      if (!konten.length) return;
      // Mobil: der Saldo neben dem Namen, darunter die Art - ohne Startsaldo.
      assert.doesNotMatch(String(q(page, '.budget-account').textContent), /starting/i);
      assert.equal(css.value(q(page, '.budget-account__figures'), 'display', { env: HANDY }), 'contents');
      assert.equal(css.value(q(page, '.budget-account__balance'), 'grid-row', { env: HANDY }), '1');
      assert.equal(css.value(q(page, '.budget-account__type'), 'grid-column', { env: HANDY }), '2 / 4');
      assert.ok(panel.value(glance, 'display', { env: DESKTOP }) !== 'none', 'in jeder Breite');
    });
  }
});

const HAUS = {
  id: 9, title: 'Haus <&>', borrower: 'Bank', direction: 'borrowed', status: 'active', currency: 'EUR',
  total_amount: 250000, remaining_amount: 230000, remaining_principal: 174644.93, paid_amount: 12915, paid_installments: 8,
  installment_count: 312, remaining_installments: 304, next_due_month: '2026-11', is_settled: 0,
  interest: { principal: 180000, monthly_payment: 922.5, mode: 'fixed', fixed_rate: 3.65, remaining_after_binding: 0, followup_rate: 0 },
  payments: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, installment_number: i + 1, paid_date: `2026-0${i + 1}-01`, amount: 900 })),
};
function LOANS(loan = HAUS) { return { data: { loans: [loan], summary: { active_count: 1, remaining_amount: loan.remaining_amount, remaining_installments: 304 } } }; }

test('Darlehenskarte: der Titel ist ein Knopf auf den Bericht, die Flaeche auch, "Rate buchen" nicht; Bearbeiten und Loeschen stehen im Bericht', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ tab: 'loans', answers: { '/budget/loans': LOANS() } }, async (page) => {
    const open = q(page, '.budget-loan-card__open');
    assert.deepEqual([open.tagName.toLowerCase(), open.getAttribute('type'), open.getAttribute('aria-haspopup')], ['button', 'button', 'dialog']);
    assert.equal(String(open.textContent).trim(), 'Haus <&>');
    assert.ok(!open.querySelector('[data-lucide="chevron-right"]'), 'kein Chevron fuer ein Blatt');
    assert.deepEqual([...page.container.querySelectorAll('.budget-loan-card button[data-action]')].filter((b) => !b.closest('[popover]')).map((b) => b.getAttribute('data-action')), ['loan-pay'], 'hoechstens eine Folgeaktion');
    await page.tap('.budget-loan-card__open');
    assert.equal(page.opened.length, 1, 'der Knopf oeffnet ihn einmal, nicht noch einmal ueber die Karte');
    const report = await page.dialog();
    assert.ok(report.querySelector('#loan-report-delete') && report.querySelector('#loan-report-edit'));
    await page.tap('.budget-loan-card__meta');
    assert.equal(page.opened.length, 2, 'die Flaeche bleibt bedienbar');
    await page.tap('[data-action="loan-pay"]');
    assert.equal(page.opened.filter((o) => o === page.opened[0] || o.title === page.opened[0].title).length, 2, '"Rate buchen" oeffnet den Bericht nicht mit');
    // Die Zahl fuehrt, "Restschuld" steht leise in der Bezugszeile.
    const amounts = q(page, '.budget-loan-card__amounts');
    assert.equal(amounts.children[0].tagName.toLowerCase(), 'strong');
    assert.match(String(amounts.children[0].textContent), /174\.644,93/);
    assert.match(String(amounts.children[1].textContent), /^budget\.loanRemainingPrincipal · budget\.loanRemainingOf/);
    const label = q(page, '.budget-loan-card__amount-label');
    assert.equal(css.value(label, 'display', { env: DESKTOP }), 'inline');
    for (const prop of ['text-transform', 'letter-spacing']) assert.equal(css.value(label, prop, { env: DESKTOP }), null, prop);
  });
  await withBudget({ entries: [MIETE] }, async (page) => {
    assert.ok(!page.container.querySelector('#budget-list [data-action="delete"]'), 'auch das Hauptbuch hat keinen Papierkorb an der Zeile');
  });
});

test('Raten: die letzten sechs stehen da, der Rest hinter einem Knopf; der Trenner faellt beim Umbruch aus der Zeile', async () => {
  let css = stylesheet('../public/styles/budget.css');
  await withBudget({ tab: 'loans', answers: { '/budget/loans': LOANS() } }, async (page) => {
    const rows = () => [...page.container.querySelectorAll('.budget-loan-transactions .budget-entry--loan')].filter((r) => css.value(/** @type {any} */ (r), 'display', { env: DESKTOP }) !== 'none').length;
    const toggle = q(page, '[data-action="toggle-loan-payments"]');
    assert.deepEqual([rows(), toggle.getAttribute('aria-expanded'), String(toggle.textContent).trim()], [6, 'false', 'budget.showAllPlanned{"count":8}']);
    await page.tap('[data-action="toggle-loan-payments"]');
    css = stylesheet('../public/styles/budget.css');
    assert.deepEqual([rows(), toggle.getAttribute('aria-expanded')], [8, 'true']);
    const sep = q(page, '.budget-entry--loan .budget-entry__sep');
    assert.deepEqual([css.value(sep, 'position', { env: PHONE }), css.value(sep, 'inset-inline-end', { env: PHONE })], ['absolute', '100%']);
    assert.equal(css.value(q(page, '.budget-entry--loan .budget-entry__meta'), 'flex-wrap', { env: PHONE }), 'wrap');
  });
  await withBudget({ tab: 'loans', answers: { '/budget/loans': LOANS({ ...HAUS, payments: HAUS.payments.slice(0, 6) }) } }, async (page) => {
    assert.ok(!page.container.querySelector('[data-action="toggle-loan-payments"]'), 'bis sechs kein Knopf');
  });
});

// --------------------------------------------------------
// Die Liste nach Tagen (#1889)
// --------------------------------------------------------

const GROUP_DAY_KEY = 'yuvomi:budget:group-day';
const GROUP_PERSON_KEY = 'yuvomi:budget:group-responsible';
const BY_DAY = /** @type {[string, string][]} */ ([[GROUP_DAY_KEY, '1']]);

// Drei gebuchte Tage bis heute (2026-10-14), dazu eine Umbuchung und eine Kreditrate.
const TAGE = [
  entryRow({ id: 201, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-10-01' }),
  entryRow({ id: 202, title: 'Miete', amount: -950.1, category: 'housing', date: '2026-10-01' }),
  entryRow({ id: 203, title: 'Markt', amount: -20.2, category: 'food', date: '2026-10-05' }),
  entryRow({ id: 204, title: 'Sparen raus', amount: -300, date: '2026-10-05', transfer_entry_id: 205, transfer_account_id: 2 }),
  entryRow({ id: 205, title: 'Sparen rein', amount: 300, date: '2026-10-05', transfer_entry_id: 204, transfer_account_id: 1 }),
  entryRow({ id: 206, title: 'Kreditrate', amount: -150, category: 'financial', date: '2026-10-14', loan_payment_id: 4, loan_id: 2 }),
  entryRow({ id: 207, title: 'Erstattung', amount: 0.3, category: 'Erwerbseinkommen', date: '2026-10-14' }),
];
const SPAETER = entryRow({ id: 208, title: 'Strom', amount: -80, category: 'housing', date: '2026-10-20' });
const OFFEN = entryRow({ id: 209, title: 'Bonus', amount: 500, category: 'Erwerbseinkommen', date: '2026-10-05', is_pending: 1 });

/** Die Tageskoepfe, wie sie stehen: Tag, Ueberschrift-Ebene, Summen, Zeilen. */
const dayGroups = (/** @type {any} */ page) => [...page.container.querySelectorAll('#budget-list .budget-day-group')].map((g) => ({
  day: g.getAttribute('data-day'),
  level: g.querySelector('.budget-day-group__title')?.tagName,
  title: String(g.querySelector('.budget-day-group__title')?.textContent).trim(),
  sums: Object.fromEntries([...g.querySelectorAll('.budget-day-group__sum')].map((s) => [
    String(s.querySelector('dt')?.textContent).trim(), String(s.querySelector('dd')?.textContent).replace(/\s+/g, ' ').trim(),
  ])),
  rows: [...g.querySelectorAll('.budget-entry')].map((r) => Number(r.getAttribute('data-id'))),
}));
const sums = (/** @type {string} */ income, /** @type {string} */ expenses) => ({ 'budget.income': income, 'budget.expenses': expenses });

test('Nach Tagen (#1889): je Tag ein Kopf mit Einnahmen und Ausgaben, neuester zuerst; Umbuchungen zaehlen nicht', async () => {
  await withBudget({ entries: TAGE, local: BY_DAY }, async (page) => {
    const groups = dayGroups(page);
    assert.deepEqual(groups.map((g) => [g.day, g.sums]), [
      ['2026-10-14', sums('0,30 €', '150,00 €')],
      ['2026-10-05', sums('0,00 €', '20,20 €')],
      ['2026-10-01', sums('2.400,00 €', '950,10 €')],
    ]);
    assert.deepEqual(groups.map((g) => g.level), ['H3', 'H3', 'H3'], 'ohne "Gebucht" direkt unter "Transaktionen"');
    assert.deepEqual(groups.map((g) => g.rows.length), [2, 3, 2], 'die Umbuchung steht in der Liste ihres Tages');
    assert.equal(groups[0].title, 'common.today', 'der heutige Tag heisst Heute');
    assert.match(groups[1].title, /5/, 'ein aelterer Tag nennt sein Datum');
    assert.match(groups[2].title, /1/);
    // Ueber alle Tage dieselben Zahlen wie die Karten des Monats.
    const card = (/** @type {string} */ kind) => String(q(page, `.metric-card--${kind} .metric-card__value`).textContent).replace(/\s+/g, ' ').trim();
    assert.deepEqual([card('income'), card('expenses')], ['2.400,30 €', '1.120,30 €']);
  });
});

test('Nach Tagen (#1889): Geplantes und Erwartetes aendern keine Tagessumme und bleiben ueber den Tagen', async () => {
  /** @type {unknown} */
  let ohne;
  await withBudget({ entries: TAGE, local: BY_DAY }, async (page) => { ohne = dayGroups(page).map((g) => [g.day, g.sums]); });
  await withBudget({ entries: [...TAGE, SPAETER, OFFEN], local: BY_DAY }, async (page) => {
    assert.deepEqual(dayGroups(page).map((g) => [g.day, g.sums]), ohne);
    assert.deepEqual(dayGroups(page).map((g) => g.level), ['H4', 'H4', 'H4'], 'unter "Gebucht" (h3)');
    const planned = q(page, '.budget-ledger-section--planned');
    assert.equal(planned.querySelectorAll('.budget-entry').length, 2);
    assert.ok(!planned.querySelector('.budget-day-group'));
    assert.equal(q(page, '.budget-ledger-section--booked').querySelectorAll('.budget-day-group').length, 3);
  });
});

test('Nach Tagen (#1889): ausgeschaltet bleibt die Liste, wie sie war; der Schalter wird gemerkt und behaelt den Fokus', async () => {
  await withBudget({ entries: [...TAGE, SPAETER] }, async (page) => {
    const list = () => mountedMarkup(q(page, '#budget-list'));
    const before = list();
    assert.deepEqual(dayGroups(page), []);
    const item = () => page.menu('budget-list-tools-menu').querySelector('#budget-group-day');
    assert.deepEqual([item()?.getAttribute('role'), item()?.getAttribute('aria-checked')], ['menuitemcheckbox', 'false']);
    await page.tap('#budget-group-day');
    assert.equal(item()?.getAttribute('aria-checked'), 'true');
    assert.equal(dayGroups(page).length, 3);
    assert.equal(localStorage.getItem(GROUP_DAY_KEY), '1');
    assert.ok(/** @type {any} */ (page.doc).activeElement === q(page, '.budget-list-tools'), 'der Fokus bleibt am Menueknopf');
    await page.tap('#budget-group-day');
    assert.equal(localStorage.getItem(GROUP_DAY_KEY), '0');
    assert.equal(list(), before);
  });
});

test('Nach Tagen und nach Zustaendigen (#1889): immer nur eine der beiden', async () => {
  const MIT = entryRow({ id: 210, title: 'Kino', amount: -20, category: 'leisure', date: '2026-10-03', responsible_users: [{ id: 3, display_name: 'Clara' }] });
  // Der alte gespeicherte Wert gilt weiter.
  await withBudget({ entries: [MIT], local: [[GROUP_PERSON_KEY, '1']] }, async (page) => {
    const checked = () => ['#budget-group-responsible', '#budget-group-day']
      .map((s) => page.menu('budget-list-tools-menu').querySelector(s)?.getAttribute('aria-checked'));
    const shown = () => [page.container.querySelectorAll('.budget-responsible-group').length, dayGroups(page).length];
    assert.deepEqual([checked(), shown()], [['true', 'false'], [1, 0]]);
    await page.tap('#budget-group-day');
    assert.deepEqual([checked(), shown()], [['false', 'true'], [0, 1]]);
    assert.deepEqual([localStorage.getItem(GROUP_PERSON_KEY), localStorage.getItem(GROUP_DAY_KEY)], ['0', '1']);
    await page.tap('#budget-group-responsible');
    assert.deepEqual([checked(), shown()], [['true', 'false'], [1, 0]]);
    assert.deepEqual([localStorage.getItem(GROUP_PERSON_KEY), localStorage.getItem(GROUP_DAY_KEY)], ['1', '0']);
  });
  // Stehen beide gespeichert, gilt eine.
  await withBudget({ entries: [MIT], local: [[GROUP_PERSON_KEY, '1'], [GROUP_DAY_KEY, '1']] }, async (page) => {
    assert.deepEqual([page.container.querySelectorAll('.budget-responsible-group').length, dayGroups(page).length], [1, 0]);
  });
});

test('Nach Tagen (#1889): die Summen folgen den sichtbaren Zeilen, "Nur Ausgaben" laesst die Einnahmen weg', async () => {
  await withBudget({ entries: TAGE, local: BY_DAY }, async (page) => {
    page.state.categoryFilter = 'food';
    page.door.renderBodyForTest(page.container);
    assert.deepEqual(dayGroups(page).map((g) => [g.day, g.sums]), [['2026-10-05', sums('0,00 €', '20,20 €')]]);
  });
  await withBudget({ entries: TAGE, local: [...BY_DAY, [EXPENSES_ONLY_KEY, '1']] }, async (page) => {
    assert.deepEqual(dayGroups(page)[0].sums, { 'budget.expenses': '150,00 €' });
  });
});

test('Nach Tagen (#1889): weder in den Suchtreffern noch in einem Prognose-Monat', async () => {
  const NOV = entryRow({ id: 211, title: 'Miete', amount: -950, category: 'housing', date: '2026-11-01' });
  await withBudget({ entries: [...TAGE, NOV], local: BY_DAY }, async (page) => {
    await typeSearch(q(page, '#budget-ledger-search'), 'Miete');
    await page.quiet();
    assert.equal(page.container.querySelectorAll('#budget-list .budget-entry').length, 2);
    assert.deepEqual(dayGroups(page), []);
  });
  await withBudget({ entries: [...TAGE, NOV], local: BY_DAY }, async (page) => {
    await page.tap('#budget-next');
    assert.deepEqual(dayGroups(page), []);
    assert.equal(page.container.querySelectorAll('#budget-list .budget-entry').length, 1);
    assert.ok(!page.menu('budget-list-tools-menu').querySelector('#budget-group-day'), 'nichts Gebuchtes: kein Schalter');
  });
});

test('Nach Tagen (#1889): beim Loeschen kennt die Zeile ihren Tag - mit der letzten Buchung klappt auch sein Kopf aus', async () => {
  const { deleteEntry } = await import('../public/pages/budget/entry-actions.ts');
  const g = /** @type {any} */ (globalThis);
  await withBudget({ entries: TAGE, local: BY_DAY }, async (page) => {
    /** @type {any[]} */
    const rows = [];
    g.__motionStub = (/** @type {string} */ name, /** @type {any} */ row, /** @type {any} */ opts) => {
      // Gezaehlt wird jetzt: das Neuzeichnen danach leert die Gruppe.
      if (name === 'collapseRow') rows.push([row?.getAttribute('data-id'), opts.group?.getAttribute('data-day'), opts.group?.querySelectorAll(opts.selector).length]);
    };
    try {
      await deleteEntry(202);
      await page.quiet();
      await deleteEntry(201);
      await page.quiet();
    } finally { delete g.__motionStub; }
    assert.deepEqual(rows, [['202', '2026-10-01', 2], ['201', '2026-10-01', 1]], 'bei 1 klappt collapseRow() die Gruppe aus');
    assert.deepEqual(dayGroups(page).map((d) => d.day), ['2026-10-14', '2026-10-05'], 'der leere Tag ist weg');
  });
});

// --------------------------------------------------------
// Totals over accounts in several currencies (#3785)
// --------------------------------------------------------

const JPY_MISSING = { approx: false, rates_at: null, unconverted: [{ currency: 'JPY', income: 0, expenses: -20000, transfers: 0 }] };
const noteOf = (/** @type {any} */ page) => [...page.container.querySelectorAll('.budget-conversion-note')].map((n) => String(n.textContent).trim());

test('Fremdwaehrung (#3785): Uebersicht, Statistik und Plan sagen, was in ihren Summen fehlt', async () => {
  const entries = [entryRow({ id: 301, title: 'Miete', amount: -500, category: 'housing', date: '2026-10-05' })];
  await withBudget({ entries }, async (page) => assert.deepEqual(noteOf(page), [], 'ohne Fremdwaehrung kein Hinweis'));
  const summary = { month: '2026-10', income: 0, expenses: -500, balance: -500, transfers: 0, pending: { count: 0, income: 0, expenses: 0 },
    byCategory: [{ category: 'housing', income: 0, expenses: -500, total: -500 }], conversion: JPY_MISSING };
  await withBudget({ entries, answers: { '/budget/summary': { data: summary } } }, async (page) => {
    assert.match(noteOf(page).join(), /^budget\.missingRateNote/);
  });
  // Expected payments have their own total and their own gap: the note follows that line.
  const { conversion, ...booked } = summary;
  const expected = { ...booked, pending: { count: 1, income: 0, expenses: 0, conversion } };
  await withBudget({ entries, answers: { '/budget/summary': { data: expected } } }, async (page) => {
    assert.match(noteOf(page).join(), /^budget\.missingRateNote/);
    const line = page.container.querySelector('.budget-pending-note');
    assert.ok(line?.nextElementSibling?.classList.contains('budget-conversion-note'), 'right below the expected payments');
  });
  const APPROX = { approx: true, rates_at: '2026-10-09T08:00:00.000Z', unconverted: [] };
  const both = { ...summary, conversion: APPROX, pending: { ...expected.pending, conversion: APPROX } };
  await withBudget({ entries, answers: { '/budget/summary': { data: both } } }, async (page) => {
    assert.equal(noteOf(page).length, 1, 'the same sentence stands once');
  });
  // The month before: its gap is named with the month, or the trend reads as a change that never was.
  const before = { ...booked, month: '2026-09', pending: summary.pending, conversion };
  await withBudget({ entries, answers: { '/budget/summary': (/** @type {string} */ path) => ({ data: path.includes('2026-09') ? before : { ...booked, pending: summary.pending } }) } }, async (page) => {
    assert.match(noteOf(page).join('|'), /^Sep: budget\.missingRateNote[^|]*$/);
  });
  await withBudget({ tab: 'plan', answers: { '/budget/plans': { data: { plans: [], savings: null, isCurrentMonth: true, conversion: JPY_MISSING } } } }, async (page) => {
    assert.match(noteOf(page).join(), /^budget\.missingRateNote/);
  });
});
