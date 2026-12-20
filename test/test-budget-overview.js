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
import { withBudget, entryRow, accountRow, settle, typeSearch } from './budget-harness.js';
import { stylesheet, token, DESKTOP, PHONE } from './css-cascade.js';
import { setPermissions } from '../public/permissions.js';
import { mountedMarkup } from './lit-markup.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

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
  // Der Loader stubbt /utils/content-swap.js; ueber diesen Haken meldet er, wer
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
    const held = clickEvent(confirm);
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
