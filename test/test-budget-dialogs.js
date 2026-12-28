/**
 * Tests: die Dialoge der Budget-Seite als Verhalten (Budget PR 3c, Phase 4).
 * Modul: public/pages/budget/ (die echte render() ueber test/budget-harness.js,
 *        Dialoge ueber page.dialog()), die Regeln aus budget.css ueber test/css-cascade.js
 *
 * WARUM: Hier standen Text-Leser in test-budget-ui.js (pageSource('budget'),
 * Ausschnitte aus openBudgetModal, saveLoanFromPanel, Regex auf budget.css). Sie
 * fragten, WIE ein Dialog geschrieben ist - ein Literal im Body, ein Import, eine
 * Bedingung vor dem Serien-PUT. Diese Faelle oeffnen den Dialog ueber die Seite,
 * fuellen ihn und lesen, was er zeichnet, am Feld meldet und an den Server schickt.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-budget-dialogs.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, accountRow, settle, META, barsOf, arrowRight } from './budget-harness.js';
import { stylesheet, token, DESKTOP, PHONE } from './css-cascade.js';
import { PlainEvent } from './overview-harness/stage.js';
import { setPermissions } from '../public/permissions.ts';
import { nodesMarkup } from './lit-markup.js';
import {
  event, set, writes, ERWARTET, GRUPPE, ZWEI_KONTEN, FormularDaten, DARLEHEN, ABO, AUSGABE, DAUER, mitAufteilung, mitAbos, mitDarlehen, mitPlan, UMBUCHUNG, mitUmbuchung, seiten, konto, darlehen, buchung, formular, plan, aboTat, aboMeta, gruppeTat, gruppeDialog, mitglied, klick, absenden, feld, ISO_FELDER,
} from './budget-dialog-fixtures.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

/** Hakt einen Schalter an oder ab. */
const check = (/** @type {FakeEl} */ panel, /** @type {string} */ id, on = true) => {
  const el = /** @type {any} */ (panel.querySelector(`#${id}`));
  assert.ok(el, `Schalter #${id} fehlt`);
  el.checked = on;
  el.dispatchEvent(event('change', el));
};
/** Die Werte der Optionen einer Auswahl. */
const options = (/** @type {FakeEl} */ panel, /** @type {string} */ id) => [...panel.querySelectorAll(`#${id} option`)].map((o) => o.getAttribute('value'));
/** Oeffnet "Neue Buchung" ueber den FAB und zeichnet den Dialog. */
async function newEntry(/** @type {Page} */ page) {
  const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
  fab.dispatchEvent(event('click', fab));
  await settle(20);
  return page.dialog();
}
/** Fuellt eine gueltige Ausgabe (Lebensmittel mit Unterkategorie). */
function fillExpense(/** @type {FakeEl} */ panel, { amount = '12,50', title = 'Brot', date = '2026-10-05' } = {}) {
  set(panel, 'bm-amount', amount);
  set(panel, 'bm-title', title);
  set(panel, 'bm-category', 'food');
  set(panel, 'bm-subcategory', /** @type {string} */ (options(panel, 'bm-subcategory').find(Boolean)));
  set(panel, 'bm-date', date);
}

// --------------------------------------------------------
// Wiederholung: Einheit + Anzahl (#636)
// --------------------------------------------------------

test('#636: das Intervall bietet Woche, Monat und Jahr (kein half_year), die Anzahl 1 bis 99 und das Einheitenwort aus rrule-ui', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {Array<[string, number]>} */
  const asked = [];
  g.__intervalUnitLabel = (/** @type {string} */ unit, /** @type {number} */ count) => { asked.push([unit, count]); return `unit:${unit}:${count}`; };
  try {
    await withBudget({ entries: [] }, async (page) => {
      const panel = await newEntry(page);
      assert.deepEqual(options(panel, 'bm-interval'), ['weekly', 'monthly', 'yearly'], 'half_year ist als Rhythmus abgeloest (monatlich x 6)');
      const count = /** @type {FakeEl} */ (panel.querySelector('#bm-interval-count'));
      assert.deepEqual([count.getAttribute('min'), count.getAttribute('max')], ['1', '99']);
      set(panel, 'bm-interval', 'weekly');
      set(panel, 'bm-interval-count', '3');
      assert.equal(panel.querySelector('#bm-interval-unit')?.textContent, 'unit:weekly:3', 'das Wort neben der Zahl kommt aus der geteilten Quelle');
      assert.deepEqual(asked.at(-1), ['weekly', 3]);
    });
  } finally {
    delete g.__intervalUnitLabel;
  }
});

test('#636: die Anzahl reist mit dem Eintrag zum Server, auf 1 bis 99 geklemmt', async () => {
  for (const [typed, sent] of /** @type {const} */ ([['3', 3], ['150', 99], ['0', 1]])) {
    await withBudget({ entries: [] }, async (page) => {
      const panel = await newEntry(page);
      fillExpense(panel);
      check(panel, 'bm-recurring');
      set(panel, 'bm-interval', 'weekly');
      set(panel, 'bm-interval-count', typed);
      await page.tap('#bm-save');
      const post = writes(page).find(([method, path]) => method === 'POST' && path === '/budget');
      assert.ok(post, `${typed}: die Buchung geht an POST /budget`);
      assert.deepEqual([post[2].is_recurring, post[2].recurrence_interval, post[2].recurrence_interval_count], [1, 'weekly', sent], `${typed} -> ${sent}`);
    });
  }
});

// --------------------------------------------------------
// Bestaetigung vor der Buchung (#637)
// --------------------------------------------------------


test('#637: eine erwartete Buchung traegt Marke, eigenen Zeilenzustand und Buchen-Knopf - beides gestylt', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withBudget({ entries: [ERWARTET, entryRow({ id: 2, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-10-01' })] }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector('#budget-list .budget-entry[data-id="41"]'));
    assert.ok(row.classList.contains('budget-entry--pending'), 'die Zeile traegt ihren Zustand');
    const badge = /** @type {FakeEl} */ (row.querySelector('.budget-badge--pending'));
    assert.equal(badge?.textContent, 'budget.pendingBadge');
    assert.ok(row.querySelector('[data-action="confirm"]'), 'buchbar an der Zeile');
    assert.ok(css.value(badge, 'color', { env: DESKTOP }), 'die Marke hat ihren Stil');
    const indicator = /** @type {FakeEl} */ (row.querySelector('.budget-entry__indicator'));
    assert.match(String(css.value(indicator, 'background-image', { env: DESKTOP }) ?? css.value(indicator, 'background', { env: DESKTOP })), /repeating-linear-gradient/, 'der Zeilenzustand hat seinen Stil');
    const booked = page.container.querySelector('#budget-list .budget-entry[data-id="2"]');
    assert.ok(!booked?.classList.contains('budget-entry--pending') && !booked?.querySelector('[data-action="confirm"]'), 'eine gebuchte Zeile nicht');
  });
});

test('#637: der Bestaetigen-Dialog laesst Betrag und Datum korrigieren und schickt sie an /confirm; ein ungueltiger Betrag steht am Feld', async () => {
  await withBudget({ entries: [ERWARTET] }, async (page) => {
    await page.tap('#budget-list [data-action="confirm"]');
    const panel = await page.dialog();
    assert.equal(panel.querySelector('#cb-date')?.tagName.toLowerCase(), 'yuvomi-datepicker', 'das Datum ueber die geteilte Komponente');
    assert.equal(panel.querySelector('#cb-date')?.getAttribute('value'), '2026-10-03');
    set(panel, 'cb-amount', 'abc');
    await page.tap('#cb-save');
    assert.equal(writes(page).length, 0, 'ein unlesbarer Betrag geht nicht raus');
    assert.deepEqual(page.fieldErrors.map((e) => e.field), ['cb-amount'], 'die Pruefung meldet am Feld (D1)');
    set(panel, 'cb-amount', '90,10');
    set(panel, 'cb-date', '2026-10-04');
    await page.tap('#cb-save');
    assert.deepEqual(writes(page)[0], ['PATCH', '/budget/41/confirm', { amount: 90.1, date: '2026-10-04' }]);
  });
});

test('#637: was noch aussteht, steht als eigene Zeile unter den Summenkarten - gestylt', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const summary = { month: '2026-10', income: 0, expenses: -950, balance: -950, byCategory: [], transfers: 0, pending: { count: 1, income: 0, expenses: -84.5 } };
  await withBudget({ entries: [ERWARTET, entryRow()], answers: { '/budget/summary': { data: summary } } }, async (page) => {
    const note = /** @type {FakeEl} */ (page.container.querySelector('.budget-pending-note'));
    assert.ok(note, 'die Hinweiszeile steht');
    assert.match(String(note.textContent), /budget\.pendingSummary/);
    assert.equal(css.value(note, 'display', { env: DESKTOP }), 'flex', 'mit eigenem Stil');
  });
  await withBudget({ entries: [entryRow()] }, async (page) => {
    assert.ok(!page.container.querySelector('.budget-pending-note'), 'ohne Ausstehendes keine Zeile');
  });
});

// --------------------------------------------------------
// Bearbeiten: echter Eintrag, Serienumfang, Vorkommen (#638/#859, #973, #1035, #1546)
// --------------------------------------------------------

/** Oeffnet den Bearbeiten-Dialog einer Zeile ueber ihr Leseblatt. */
async function editRow(/** @type {Page} */ page, /** @type {number} */ id) {
  await page.tap(`#budget-list .budget-entry[data-id="${id}"] .budget-entry__title`);
  const edit = page.details.at(-1)?.actions?.find((/** @type {any} */ a) => a.id === 'budget-read-edit');
  assert.ok(edit, 'das Leseblatt traegt Bearbeiten');
  await edit.onClick({ close: () => {} });
  await settle(20);
  return page.dialog();
}

test('#859: Bearbeiten einer Darlehensrate laedt den echten Eintrag nach (GET /budget?loan_id=), nie den Nachbau aus der Rate', async () => {
  const loan = { id: 9, title: 'Autokredit', borrower: 'Bank', direction: 'borrowed', status: 'active', currency: 'USD',
    total_amount: 6000, remaining_amount: 4000, paid_amount: 2000, paid_installments: 4, installment_count: 12, next_due_month: '2026-11', is_settled: 0,
    payments: [{ id: 31, installment_number: 4, amount: 500, paid_date: '2026-10-01', budget_entry_id: 77 }] };
  const real = entryRow({ id: 77, title: 'Rate Autokredit (Konto)', amount: -463.2, subcategory: 'utilities', date: '2026-10-01', loan_payment_id: 31, loan_id: 9, visibility: 'private' });
  await withBudget({ tab: 'loans', answers: {
    '/budget/loans': { data: { loans: [loan], summary: { active_count: 1, remaining_amount: 4000, remaining_installments: 8 } } },
    '/budget?loan_id=9': { data: [entryRow({ id: 76, loan_payment_id: 30 }), real] },
  } }, async (page) => {
    page.menu('loan-payment-menu-31');
    const before = page.asked.length;
    await page.tap('[data-action="loan-payment-edit"][data-payment-id="31"]');
    assert.ok(page.asked.slice(before).includes('/budget?loan_id=9'), 'der Eintrag kommt aus dem Drilldown');
    const panel = await page.dialog();
    assert.equal(/** @type {any} */ (panel.querySelector('#bm-title')).value, 'Rate Autokredit (Konto)', 'die Zeile mit DIESER Rate, nicht der Nachbau');
    assert.match(String(/** @type {any} */ (panel.querySelector('#bm-amount')).value), /^463[,.]20$/, 'der Budget-Betrag, nicht der Ratenbetrag in Darlehenswaehrung');
  });
});

const SERIE = 5;
const VORKOMMEN = entryRow({ id: 51, title: 'Strom', amount: -60, category: 'housing', subcategory: 'utilities', date: '2026-10-07', recurrence_parent_id: SERIE, account_id: null });
const ANKER = entryRow({ id: SERIE, title: 'Strom', amount: -60, category: 'housing', subcategory: 'utilities', date: '2026-10-02', is_recurring: 1, account_id: 3 });
const KONTEN = [accountRow({ id: 3, name: 'Giro', entry_count: 1 })];

test('#1546: ein Vorkommen zeigt keinen Wiederholungs-Schalter; die erste Buchung zeigt ihn angehakt', async () => {
  await withBudget({ entries: [VORKOMMEN, ANKER] }, async (page) => {
    const panel = await editRow(page, 51);
    const group = /** @type {FakeEl} */ (panel.querySelector('#bm-recurring')?.closest('.form-group'));
    assert.ok(group?.hasAttribute('hidden'), 'das Vorkommen traegt den Rhythmus seiner Serie nicht');
  });
  await withBudget({ entries: [VORKOMMEN, ANKER] }, async (page) => {
    const panel = await editRow(page, SERIE);
    const box = /** @type {any} */ (panel.querySelector('#bm-recurring'));
    assert.ok(!box.closest('.form-group')?.hasAttribute('hidden') && box.checked, 'an der ersten Buchung steht der Schalter, angehakt');
  });
});

test('#973: "alle kuenftigen" aus einer kontolosen Instanz nimmt der Serie ihr Konto nicht; eine geleerte Zuordnung schon', async () => {
  for (const [entry, account, expectKey] of /** @type {const} */ ([[VORKOMMEN, null, false], [{ ...VORKOMMEN, account_id: 3 }, null, true]])) {
    await withBudget({ entries: [entry, ANKER], accounts: KONTEN }, async (page) => {
      const panel = await editRow(page, 51);
      assert.equal(/** @type {any} */ (panel.querySelector('#bm-account')).value, entry.account_id == null ? '' : '3', 'Vorbedingung: das Feld zeigt das Konto der Instanz');
      set(panel, 'bm-account', account ?? '');
      set(panel, 'bm-title', 'Strom neu');
      await page.tap('#bm-save');
      const choice = await page.dialog();
      assert.ok(choice.querySelector('#rcs-series'), `die Umfangsfrage steht: ${JSON.stringify(page.fieldErrors)}`);
      await page.tap('#rcs-series');
      const put = writes(page).find(([method, path]) => method === 'PUT' && path === '/budget/51/series');
      assert.ok(put, 'der Serien-PUT geht raus');
      assert.equal('account_id' in put[2], expectKey, expectKey ? 'ein geleertes Konto ist ein Wunsch' : 'ein leeres Feld einer kontolosen Instanz ist der Zustand dieser Zeile');
      if (expectKey) assert.equal(put[2].account_id, null);
      assert.equal(put[2].title, 'Strom neu', 'gesendet wird der Body des Dialogs');
    });
  }
});

test('#1035: auch die ERSTE Buchung einer Serie fragt nach dem Umfang - ausser "wiederkehrend" ist abgewaehlt, dann endet die Serie ueber PUT /:id', async () => {
  await withBudget({ entries: [ANKER], accounts: KONTEN }, async (page) => {
    const panel = await editRow(page, SERIE);
    set(panel, 'bm-title', 'Strom neu');
    const opened = page.opened.length;
    await page.tap('#bm-save');
    assert.equal(page.opened.length, opened + 1, 'die Umfangsfrage oeffnet');
    assert.equal(page.opened.at(-1).title, 'budget.recurringSeriesScope');
    assert.equal(writes(page).length, 0, 'vor der Antwort geht nichts raus');
  });
  await withBudget({ entries: [ANKER], accounts: KONTEN }, async (page) => {
    const panel = await editRow(page, SERIE);
    check(panel, 'bm-recurring', false);
    const opened = page.opened.length;
    await page.tap('#bm-save');
    assert.equal(page.opened.length, opened, 'das Ende der Serie ist kein Umfang');
    const put = writes(page).find(([method]) => method === 'PUT');
    assert.deepEqual([put?.[1], put?.[2].is_recurring], [`/budget/${SERIE}`, 0]);
  });
  await withBudget({ entries: [entryRow({ id: 60, title: 'Einmal', subcategory: 'utilities' })] }, async (page) => {
    const panel = await editRow(page, 60);
    set(panel, 'bm-title', 'Einmal neu');
    const opened = page.opened.length;
    await page.tap('#bm-save');
    assert.equal(page.opened.length, opened, 'eine Einzelbuchung fragt nicht');
    assert.equal(writes(page)[0]?.[1], '/budget/60');
  });
});

/** Speichert die offene Buchung und beantwortet die Umfangsfrage, wenn sie kommt. */
async function saveWith(/** @type {any} */ page, /** @type {string|null} */ choice) {
  await page.tap('#bm-save');
  if (choice) {
    assert.ok((await page.dialog()).querySelector(choice), `die Umfangsfrage steht: ${JSON.stringify(page.fieldErrors)}`);
    await page.tap(choice);
  }
  return writes(page).at(-1);
}

test('#1742: das Enddatum geht aus dem Feld in die Anfrage - fuer die ganze Serie wie bei "nur dieser Eintrag"', async () => {
  const anchor = { ...ANKER, series_end_date: '2027-12-31' };
  for (const [choice, path] of [['#rcs-series', `/budget/${SERIE}/series`], ['#rcs-this', `/budget/${SERIE}`]]) {
    for (const [value, sent] of [['2027-06-30', '2027-06-30'], ['', null]]) {
      await withBudget({ entries: [anchor], accounts: KONTEN }, async (page) => {
        const panel = await editRow(page, SERIE);
        set(panel, 'bm-end-date', /** @type {string} */ (value));
        const put = await saveWith(page, choice);
        assert.deepEqual([put?.[1], put?.[2].end_date], [path, sent], `${choice} ${value || 'leer'}`);
      });
    }
  }
});

test('#1742: ein nicht lesbares Enddatum haelt das Speichern an, statt das gespeicherte zu loeschen', async () => {
  await withBudget({ entries: [{ ...ANKER, series_end_date: '2027-12-31' }], accounts: KONTEN }, async (page) => {
    const panel = await editRow(page, SERIE);
    // So steht der Datepicker nach "31.11.2027": Text im Feld, `value` leer.
    set(panel, 'bm-end-date', '');
    const typed = page.doc.createElement('input');
    typed.className = 'ydp__input';
    typed.value = '31.11.2027';
    panel.querySelector('#bm-end-date')?.append(typed);
    const opened = page.opened.length;
    await page.tap('#bm-save');
    assert.equal(page.opened.length, opened, 'keine Umfangsfrage');
    assert.equal(writes(page).length, 0, 'nichts geht raus');
    assert.match(JSON.stringify(page.fieldErrors), /bm-end-date.*calendar\.invalidDate/);
  });
});

test('#1742: ein Ende vor dem Beginn meldet der Dialog am Feld, bevor er schliesst; ein unveraendertes haelt niemanden auf', async () => {
  await withBudget({ entries: [ANKER], accounts: KONTEN }, async (page) => {
    const panel = await editRow(page, SERIE);
    set(panel, 'bm-end-date', '2026-10-01');
    await page.tap('#bm-save');
    assert.equal(writes(page).length, 0);
    assert.match(JSON.stringify(page.fieldErrors), /bm-end-date.*calendar\.endBeforeStart/);
  });
  // Die erste Buchung wurde einzeln verschoben: ihr Datum liegt hinter dem Ende
  // der Serie, deren Starttag nur der Server kennt.
  await withBudget({ entries: [{ ...ANKER, series_end_date: '2026-10-01' }], accounts: KONTEN }, async (page) => {
    const panel = await editRow(page, SERIE);
    set(panel, 'bm-title', 'Strom neu');
    const put = await saveWith(page, '#rcs-series');
    assert.equal(put?.[2].title, 'Strom neu');
  });
  // Auch ihr Datum darf hinter das unveraenderte Ende ruecken: "nur dieser
  // Eintrag" laesst den Starttag der Serie stehen (#1742). Fuer die ganze Serie
  // prueft es der Server, der den Starttag kennt.
  for (const [choice, path] of [['#rcs-this', `/budget/${SERIE}`], ['#rcs-series', `/budget/${SERIE}/series`]]) {
    await withBudget({ entries: [{ ...ANKER, series_end_date: '2026-10-20' }], accounts: KONTEN }, async (page) => {
      const panel = await editRow(page, SERIE);
      set(panel, 'bm-date', '2026-10-25');
      assert.equal((await saveWith(page, choice))?.[1], path);
    });
  }
});

// --------------------------------------------------------
// Split-Ausgaben: EINE Neu-Aktion, und sie wohnt im Budget-Kopf
// --------------------------------------------------------


test('Split-Ausgaben legt ueber den Budget-Kopf an: der FAB traegt "Ausgabe hinzufuegen" und oeffnet den Dialog der Unterseite; eingebettet kein eigener Knopf', async () => {
  await withBudget({ tab: 'split-expenses', answers: GRUPPE }, async (page) => {
    await settle(50);
    const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
    assert.equal(fab.hidden, false, 'der Kopf traegt die Aktion');
    assert.equal(fab.getAttribute('aria-label'), 'splitExpenses.addExpense');
    assert.equal(fab.dataset.dockLabel, 'newLabel.splitExpenses');
    assert.ok(!page.container.querySelector('#split-fab'), 'eingebettet kein eigener #split-fab');
    assert.ok(!page.container.querySelector('#split-add-expense'), 'eingebettet kein eigener Kopfknopf');
    assert.ok(!page.container.querySelector('#budget-split-expenses-panel h1'), 'eingebettet keine zweite <h1>');
    fab.dispatchEvent(event('click', fab));
    await settle(30);
    assert.deepEqual(page.opened.map((o) => o.title), ['splitExpenses.addExpense'], 'der Ausgaben-Dialog der Unterseite');
  });
});

test('Split-Ausgaben: im Archiv verschwindet die Neu-Aktion aus dem Kopf, zurueck im Aktiven steht sie wieder', async () => {
  await withBudget({ tab: 'split-expenses', answers: GRUPPE }, async (page) => {
    await settle(50);
    const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
    await page.tap('#split-status-filter [data-tab-id="archived"]');
    await settle(30);
    assert.equal(fab.hidden, true, 'ein Archiv-Wechsel zieht den Kopf nach');
    fab.dispatchEvent(event('click', fab));
    await settle(30);
    assert.equal(page.opened.length, 0, 'im Archiv keine neue Ausgabe');
    await page.tap('#split-status-filter [data-tab-id="active"]');
    await settle(30);
    assert.equal(fab.hidden, false);
  });
});

// --------------------------------------------------------
// Darlehen anlegen: EINE Feldliste fuer beide Einstiege (#1648)
// --------------------------------------------------------

/** Die Felder eines Darlehensformulars in Dokumentreihenfolge. */
const loanFields = (/** @type {FakeEl} */ panel) => [...panel.querySelectorAll('input, select, textarea')]
  .map((el) => el.getAttribute('id') ?? '').filter((id) => id.startsWith('lm-'));
/** Ein Monat `n` vor `month` (YYYY-MM). */
const monthsBefore = (/** @type {string} */ month, /** @type {number} */ n) => {
  const [y, m] = month.split('-').map(Number);
  const total = y * 12 + (m - 1) - n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
};

/** Beide Einstiege: "Neuer Eintrag" mit Typ Kredit und "Neues Darlehen" im Darlehen-Tab. */
const LOAN_DIALOGS = /** @type {const} */ ([
  ['Neuer Eintrag, Typ Kredit', {}, async (/** @type {Page} */ page) => {
    const panel = await newEntry(page);
    await page.tap('#type-loan');
    return panel;
  }],
  ['Darlehen-Tab, Neues Darlehen', { tab: 'loans' }, async (/** @type {Page} */ page) => {
    const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
    fab.dispatchEvent(event('click', fab));
    await settle(20);
    return page.dialog();
  }],
]);

test('#1648: beide Einstiege zeichnen dieselbe Darlehens-Feldliste, jedes Feld einmal, "gezahlte Raten" unter Startmonat und Tag', async () => {
  /** @type {string[][]} */
  const lists = [];
  for (const [name, options, open] of LOAN_DIALOGS) {
    await withBudget({ entries: [], ...options }, async (page) => {
      const ids = loanFields(await open(page));
      assert.ok(ids.includes('lm-paid') && ids.includes('lm-start'), `${name}: Vorbedingung, die Darlehensfelder stehen`);
      assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], `${name}: ein doppeltes Feld ist eine zweite Liste`);
      assert.deepEqual(ids.slice(ids.indexOf('lm-start') + 1, ids.indexOf('lm-paid') + 1), ['lm-due-day', 'lm-paid'], name);
      lists.push(ids);
    });
  }
  assert.deepEqual(lists[0], lists[1], 'beide Dialoge bauen aus derselben Liste');
});

test('#1648: in beiden Einstiegen schlaegt die Verdrahtung die gezahlten Raten vor, gedeckelt an der Ratenanzahl, und laesst eine eigene Zahl stehen', async () => {
  for (const [name, options, open] of LOAN_DIALOGS) {
    await withBudget({ entries: [], ...options }, async (page) => {
      const panel = await open(page);
      const value = (/** @type {string} */ id) => String(/** @type {any} */ (panel.querySelector(`#${id}`)).value);
      set(panel, 'lm-start', monthsBefore(value('lm-start'), 4));
      assert.equal(value('lm-paid'), '4', `${name}: vier Monate zurueck, vier Raten`);
      set(panel, 'lm-installments', '3');
      assert.equal(value('lm-paid'), '3', `${name}: nie mehr als die Ratenanzahl`);
      set(panel, 'lm-paid', '1');
      set(panel, 'lm-installments', '24');
      set(panel, 'lm-start', monthsBefore(value('lm-start'), 2));
      assert.equal(value('lm-paid'), '1', `${name}: eine selbst gesetzte Zahl bleibt stehen`);
    });
  }
});

// The defaults of a new loan count the way the loan does: in budget months
// without a due day, in calendar months with one (#2063).
const loanValue = (/** @type {FakeEl} */ panel, /** @type {string} */ id) => String(/** @type {any} */ (panel.querySelector(`#${id}`)).value);

test('#2063: the suggested paid installments count budget months without a due day, calendar months with one', async () => {
  // [start day, today, first month, without a due day, on day 10]
  for (const [startDay, now, start, without, withDay] of /** @type {const} */ ([
    [6, '2026-11-03', '2026-10', '0', '1'],
    [6, '2026-11-06', '2026-10', '1', '1'],
    [27, '2026-10-28', '2026-10', '1', '0'],
    [27, '2026-10-26', '2026-10', '0', '0'],
    [1, '2026-11-03', '2026-10', '1', '1'],
  ])) {
    for (const [name, options, open] of LOAN_DIALOGS) {
      const at = `${name}, start day ${startDay}, today ${now}`;
      await withBudget({ entries: [], ...options, now: `${now}T12:00:00`, preferences: { budget_month_start: startDay } }, async (page) => {
        const panel = await open(page);
        set(panel, 'lm-start', start);
        assert.equal(loanValue(panel, 'lm-paid'), without, `${at}: no due day`);
        set(panel, 'lm-due-day', '10');
        assert.equal(loanValue(panel, 'lm-paid'), withDay, `${at}: due day set`);
        assert.equal(loanValue(panel, 'lm-start'), start, `${at}: a month the user set stays`);
        set(panel, 'lm-due-day', '');
        assert.equal(loanValue(panel, 'lm-paid'), without, `${at}: due day cleared`);
        set(panel, 'lm-paid', '3');
        set(panel, 'lm-due-day', '10');
        assert.equal(loanValue(panel, 'lm-paid'), '3', `${at}: a number the user set stays`);
      });
    }
  }
});

test('#2063: a new loan opens on the running budget month, and on the calendar month once it has a due day', async () => {
  for (const [startDay, now, without, withDay] of /** @type {const} */ ([
    [6, '2026-11-03', '2026-10', '2026-11'],
    [27, '2026-10-28', '2026-11', '2026-10'],
    [1, '2026-11-03', '2026-11', '2026-11'],
  ])) {
    for (const [name, options, open] of LOAN_DIALOGS) {
      const at = `${name}, start day ${startDay}, today ${now}`;
      await withBudget({ entries: [], ...options, now: `${now}T12:00:00`, preferences: { budget_month_start: startDay } }, async (page) => {
        const panel = await open(page);
        const both = () => [loanValue(panel, 'lm-start'), loanValue(panel, 'lm-paid')];
        assert.deepEqual(both(), [without, '0'], `${at}: no due day`);
        set(panel, 'lm-due-day', '10');
        assert.deepEqual(both(), [withDay, '0'], `${at}: due day set`);
        set(panel, 'lm-due-day', '');
        assert.deepEqual(both(), [without, '0'], `${at}: due day cleared`);
      });
    }
  }
});

test('#2063: a loan added in another month starts in the month shown, whatever its due day', async () => {
  // With a due day the first month is the calendar month whose due date lies in the month shown.
  for (const [startDay, dueDays] of /** @type {const} */ ([
    [28, [['10', '2027-03'], ['28', '2027-02']]],
    [27, [['10', '2027-03'], ['28', '2027-02'], ['31', '2027-02']]],
    [16, [['15', '2027-03'], ['16', '2027-02']]],
    [15, [['15', '2027-03'], ['14', '2027-04']]],
    [6, [['10', '2027-03'], ['5', '2027-04']]],
    [1, [['1', '2027-03'], ['31', '2027-03']]],
  ])) {
    await withBudget({ entries: [], preferences: { budget_month_start: startDay } }, async (page) => {
      for (let i = 0; i < 6 && page.state.month < '2027-03'; i += 1) await page.tap('#budget-next');
      assert.equal(page.state.month, '2027-03', 'precondition: March 2027 is open');
      const panel = await LOAN_DIALOGS[0][2](page);
      for (const [dueDay, month] of [['', '2027-03'], ...dueDays, ['', '2027-03']]) {
        if (dueDay !== loanValue(panel, 'lm-due-day')) set(panel, 'lm-due-day', dueDay);
        assert.equal(loanValue(panel, 'lm-start'), month, `start day ${startDay}, due day "${dueDay}"`);
      }
    });
  }
});

test('#2063: a week of the running budget month without today opens a loan like the overview does', async () => {
  const options = { entries: [], now: '2026-11-03T12:00:00', preferences: { budget_month_start: 6 } };
  await withBudget(options, async (page) => {
    (await formular()).openBudgetModal({ mode: 'create', initialType: 'loan', period: { from: '2026-10-12', to: '2026-10-18' } });
    await settle(20);
    const panel = await page.dialog();
    const both = () => [loanValue(panel, 'lm-start'), loanValue(panel, 'lm-paid')];
    assert.deepEqual(both(), ['2026-10', '0'], 'no due day: the running budget month');
    set(panel, 'lm-due-day', '10');
    assert.deepEqual(both(), ['2026-11', '0'], 'a due day: the running calendar month, nothing paid yet');
  });
});

// --------------------------------------------------------
// Umbuchung: zwei verschiedene Konten (#3342 Punkt 2)
// --------------------------------------------------------


/** Oeffnet "Neue Buchung" mit dem Typ Umbuchung und fuellt Betrag und Datum. */
async function newTransfer(/** @type {Page} */ page) {
  const panel = await newEntry(page);
  await page.tap('#type-transfer');
  set(panel, 'bt-amount', '50');
  set(panel, 'bt-date', '2026-10-06');
  return panel;
}

test('Umbuchung: mitgelieferte Unterkategorien stehen uebersetzt da, eigene mit ihrem Namen', async () => {
  const own = { key: 'financial_other_depot', category_key: 'financial_other', name: 'Depot Oma', sort_order: 9 };
  const meta = { ...META, subcategories: { ...META.subcategories, financial_other: [...META.subcategories.financial_other, own] } };
  await withBudget({ entries: [], accounts: ZWEI_KONTEN, answers: { '/budget/meta': { data: meta } } }, async (page) => {
    const panel = await newTransfer(page);
    set(panel, 'bt-category', 'financial_other');
    const shown = Object.fromEntries([...panel.querySelectorAll('#bt-subcategory option')].map((o) => [o.getAttribute('value'), o.textContent.trim()]));
    assert.deepEqual(shown, {
      '': 'budget.subcategoryPlaceholder',
      loans_interest: 'budget.subcatLoansInterest', bank_fees: 'budget.subcatBankFees', insurance_other: 'budget.subcatInsuranceOther',
      investments: 'budget.subcatInvestments', taxes: 'budget.subcatTaxes', saving: 'budget.catSaving',
      financial_other_depot: 'Depot Oma',
    });
  });
});

test('#3342: eine Umbuchung braucht zwei verschiedene Konten - dasselbe zweimal steht am Zielfeld und geht nicht raus', async () => {
  await withBudget({ entries: [], accounts: ZWEI_KONTEN }, async (page) => {
    const panel = await newTransfer(page);
    set(panel, 'bt-from', '3');
    set(panel, 'bt-to', '3');
    await page.tap('#bm-save');
    assert.equal(writes(page).length, 0, 'gleiche Konten gehen nicht an den Server');
    assert.deepEqual(page.fieldErrors, [{ field: 'bt-to', message: 'budget.transferChooseAccounts' }]);
    set(panel, 'bt-to', '4');
    page.fieldErrors.length = 0;
    await page.tap('#bm-save');
    const post = writes(page).find(([method, path]) => method === 'POST' && path === '/budget/transfers');
    assert.ok(post, `Gegenprobe: verschiedene Konten gehen raus (${JSON.stringify(page.fieldErrors)})`);
    assert.deepEqual([post[2].from_account_id, post[2].to_account_id, post[2].amount], [3, 4, 50]);
  });
});

// --------------------------------------------------------
// Absagen am Feld, nie der Satz des Servers (#1656, #1668)
// --------------------------------------------------------

const SERVER_SENTENCE = 'Server sagt: so nicht.';
/** Eine Absage, wie api.js sie wirft. */
const refusal = (/** @type {string} */ reason, status = 400) => Object.assign(new Error(SERVER_SENTENCE), { status, data: { error: SERVER_SENTENCE, code: status, reason } });
/** Ein Schreiber, der jede Schreibanfrage mit `reason` ablehnt. */
const refuseWith = (/** @type {string} */ reason) => () => { throw refusal(reason); };
/** Was die Seite gezeigt hat: Meldungen am Feld und Toasts. */
const shown = (/** @type {Page} */ page) => ({ fields: page.fieldErrors.map((e) => `${e.field}:${e.message}`), toasts: page.toasts.map((x) => String(x[0])) });

test('#1668: jeder Speicherweg eines Dialogs gibt die Absage ans Feld, im Satz der Oberflaeche', async () => {
  // Buchung
  await withBudget({ entries: [], write: refuseWith('entry_amount_invalid') }, async (page) => {
    fillExpense(await newEntry(page));
    await page.tap('#bm-save');
    assert.deepEqual(shown(page), { fields: ['bm-amount:budget.validAmountRequired'], toasts: [] }, 'Buchung');
  });
  // Bestaetigen
  await withBudget({ entries: [ERWARTET], write: refuseWith('entry_date_invalid') }, async (page) => {
    await page.tap('#budget-list [data-action="confirm"]');
    await page.dialog();
    await page.tap('#cb-save');
    assert.deepEqual(shown(page), { fields: ['cb-date:calendar.invalidDate'], toasts: [] }, 'Bestaetigen');
  });
  // Umbuchung
  await withBudget({ entries: [], accounts: ZWEI_KONTEN, write: refuseWith('transfer_account_archived') }, async (page) => {
    const panel = await newTransfer(page);
    set(panel, 'bt-from', '3');
    set(panel, 'bt-to', '4');
    await page.tap('#bm-save');
    assert.deepEqual(shown(page), { fields: ['bt-from:budget.transferAccountArchived'], toasts: [] }, 'Umbuchung');
  });
  // Darlehen
  await withBudget({ entries: [], tab: 'loans', write: refuseWith('loan_title_invalid') }, async (page) => {
    const panel = await LOAN_DIALOGS[1][2](page);
    set(panel, 'lm-borrower', 'Bank');
    set(panel, 'lm-amount', '1200');
    set(panel, 'lm-installments', '12');
    await page.tap('#lm-save');
    assert.deepEqual(shown(page), { fields: ['lm-title:budget.loanTitleInvalid'], toasts: [] }, 'Darlehen');
  });
});

test('#1668: eine Absage ohne bekannten Grund wird der allgemeine Satz im Toast, nie der Satz des Servers', async () => {
  await withBudget({ entries: [], write: refuseWith('etwas_neues') }, async (page) => {
    fillExpense(await newEntry(page));
    await page.tap('#bm-save');
    const { fields, toasts } = shown(page);
    assert.deepEqual(fields, []);
    assert.deepEqual(toasts, ['budget.saveFailed']);
    assert.ok(!JSON.stringify(page.toasts).includes(SERVER_SENTENCE), 'der Satz des Servers erreicht keinen Toast');
  });
});

test('#1668: der Darlehens-Dialog nennt beim Pruefen am Feld, wie viele Raten es gibt - ohne Zins die Ratenanzahl, mit Zins die Laufzeit der Vorschau', async () => {
  await withBudget({ entries: [], tab: 'loans' }, async (page) => {
    const panel = await LOAN_DIALOGS[1][2](page);
    set(panel, 'lm-borrower', 'Bank');
    set(panel, 'lm-amount', '1200');
    set(panel, 'lm-installments', '3');
    set(panel, 'lm-paid', '5');
    await page.tap('#lm-save');
    assert.deepEqual(shown(page).fields, ['lm-paid:budget.loanPaidInstallmentsMax{"max":3}']);
    assert.equal(writes(page).length, 0);
  });
  const write = (/** @type {string} */ method, /** @type {string} */ path) => (path === '/budget/loans/preview' ? { data: { ok: true, total_months: 12 } } : { data: {} });
  await withBudget({ entries: [], tab: 'loans', write }, async (page) => {
    const panel = await LOAN_DIALOGS[1][2](page);
    set(panel, 'lm-borrower', 'Bank');
    set(panel, 'lm-interest-mode', 'fixed');
    set(panel, 'lm-principal', '10000');
    set(panel, 'lm-fixed-rate', '3');
    set(panel, 'lm-initial-repayment', '5');
    set(panel, 'lm-paid', '20');
    await page.tap('#lm-save');
    assert.deepEqual(shown(page).fields, ['lm-paid:budget.loanPaidInstallmentsMax{"max":12}']);
    assert.deepEqual(writes(page).map(([m, p]) => `${m} ${p}`), ['POST /budget/loans/preview'], 'nach der Vorschau geht nichts raus');
  });
});

// --------------------------------------------------------
// Kopf: der Zeitraum steht mobil in der Titelzeile (R16, R19, #2440/#2443)
// --------------------------------------------------------
// Die Klassen `is-collapsed`, `page-toolbar--capped` und `budget-nav--period-own-row`
// setzen Scroll-Einklappen und Messung (watchHeadFit) zur Laufzeit; hier setzt der
// Fall sie selbst und fragt, was die Kaskade dann am gezeichneten Kopf rechnet. Ob
// der Kopf im Browser so misst, pruefen test:budget-head-fit-browser und die Sichtpruefung.

const TABLET = { ...PHONE, viewport: 834 };
/** Die Teile des gezeichneten Budgetkopfs. */
const head = (/** @type {Page} */ page) => {
  const q = (/** @type {string} */ s) => /** @type {FakeEl} */ (page.container.querySelector(s));
  return { bar: q('.page-toolbar.budget-nav'), title: q('.budget-nav > .page-toolbar__title'), tabs: q('.budget-nav > .page-toolbar__bar'),
    center: q('.budget-nav > .page-toolbar__center'), label: q('.budget-nav__label'), reset: q('.period-stepper__reset') };
};
const flex = (/** @type {any} */ css, /** @type {FakeEl} */ el, /** @type {any} */ env, /** @type {any} */ state = undefined) => ['flex-grow', 'flex-shrink', 'flex-basis'].map((p) => css.value(el, p, { env, state })).join(' ');

test('R16: der Budgetkopf fuehrt den Zeitraum mobil in der Titelzeile - der Titel gibt nach, der Stepper nicht, das Label hat die Kurzform und eine feste Breite', async () => {
  await withBudget({ entries: [] }, async (page) => {
    const { bar, title, center, label } = head(page);
    assert.ok(bar.classList.contains('page-toolbar--period-inline'), 'der Kopf traegt das Muster');
    const layout = stylesheet('../public/styles/layout.css');
    for (const env of [PHONE, TABLET]) {
      assert.equal(flex(layout, title, env), '1 1 0', `${env.viewport}px: der Titel gibt nach (Basis 0)`);
      assert.equal(flex(layout, center, env), '0 0 auto', `${env.viewport}px: der Stepper beansprucht keine eigene Zeile`);
    }
    assert.notEqual(flex(layout, title, DESKTOP), '1 1 0', 'am Desktop gilt die Regel nicht');
    assert.equal(label.getAttribute('data-short'), new Intl.DateTimeFormat('de', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 9, 1))),
      'das Label traegt die Kurzform des Monats');
    const css = stylesheet('../public/styles/budget.css');
    assert.ok(!['auto', null, undefined].includes(css.value(label, 'inline-size', { env: PHONE })), 'feste Labelbreite - sonst wandern die Pfeile beim Blaettern');
  });
});

test('R16: der Ruecksprung liegt durchsichtig ueber dem Wert, zwischen den Pfeilen; am laufenden Monat verschwindet er, daneben traegt der Wert den Modulton', async () => {
  await withBudget({ entries: [] }, async (page) => {
    await page.tap('#budget-prev');
    const layout = stylesheet('../public/styles/layout.css');
    const { center, reset } = head(page);
    assert.ok(reset && !reset.classList.contains('is-current'), 'Vorbedingung: neben dem laufenden Monat steht der Ruecksprung');
    const at = (/** @type {string} */ prop) => layout.value(reset, prop, { env: PHONE });
    assert.deepEqual([at('position'), at('color')], ['absolute', 'transparent']);
    assert.equal(at('inset-inline'), token('--target-base'), 'zwischen den Pfeilen (je ein volles Ziel breit), beidseits gleich');
    assert.ok(![at('display'), at('visibility'), at('opacity')].some((v) => v === 'none' || v === 'hidden' || v === '0'), 'der Knopf bleibt fokussierbar samt Ring');
    const away = /** @type {FakeEl} */ (center.querySelector('.period-stepper__value--away'));
    assert.ok(away, 'Vorbedingung: der Wert sagt, dass man neben dem laufenden Monat steht');
    assert.equal(layout.value(away, 'color', { env: PHONE }), 'var(--module-accent)', 'im Modulton (die Seite setzt ihn)');
    reset.classList.add('is-current');
    assert.equal(stylesheet('../public/styles/layout.css').value(reset, 'display', { env: PHONE }), 'none', 'am laufenden Monat kein Ruecksprung');
    assert.ok(!layout.rules.some((/** @type {any} */ r) => r.at.some((/** @type {string} */ a) => /max-width/.test(a)) && /:has\(> \.page-toolbar__center > \.btn--secondary/.test(r.selector)),
      'der Titel verlaesst das Bild nicht mehr, solange der Ruecksprung steht');
  });
});

test('R19: eingeklappt teilen Reiter und Zeitraum eine Zeile, der Titel weicht aus dem Bild; Notiz und Wippe weichen ebenso', async () => {
  await withBudget({ entries: [] }, async (page) => {
    const { bar, title, tabs, center } = head(page);
    bar.classList.add('page-toolbar--capped', 'is-collapsed');
    const layout = stylesheet('../public/styles/layout.css');
    for (const env of [PHONE, TABLET]) {
      assert.equal(flex(layout, tabs, env), '1 1 0', `${env.viewport}px: die Leiste nimmt den Rest der Zeile`);
      assert.deepEqual([layout.value(tabs, 'order', { env }), layout.value(center, 'order', { env })], ['2', '3'], 'die Reiter vor dem Stepper am Zeilenende');
      assert.notEqual(layout.value(title, 'position', { env }), 'static', 'der Titel haelt Zeile 1 nicht offen');
      assert.equal(layout.value(title, 'clip-path', { env }), 'inset(50%)', 'aus dem Bild, nicht aus dem Baum');
    }
    const css = stylesheet('../public/styles/budget.css');
    const withNote = (/** @type {FakeEl} */ el, /** @type {string} */ name, /** @type {string | undefined} */ arg) => name === 'has' && el === center && /budget-nav__note/.test(String(arg));
    assert.equal(css.value(center, 'display', { env: PHONE, state: withNote }), 'none', 'eine Notiz statt Stepper weicht eingeklappt');
    assert.notEqual(css.value(center, 'display', { env: PHONE }), 'none', 'Gegenprobe: der Stepper selbst bleibt');
    bar.insertAdjacentHTML('beforeend', '<div class="budget-scope"></div>');
    const scope = /** @type {FakeEl} */ (bar.querySelector(':scope > .budget-scope') ?? bar.querySelector('.budget-scope'));
    assert.equal(stylesheet('../public/styles/budget.css').value(scope, 'display', { env: PHONE }), 'none', 'ebenso die Wippe Mein Budget / Haushalt');
  });
});

test('#2440/#2443: steht der Titel neben dem Stepper nicht ganz, bekommt der Zeitraum eine eigene Zeile - ausgeklappt, ohne den Titel anzufassen', async () => {
  await withBudget({ entries: [] }, async (page) => {
    const { bar, title, center, label } = head(page);
    const before = stylesheet('../public/styles/budget.css');
    const titleBefore = ['font-size', 'flex-basis'].map((p) => before.value(title, p, { env: PHONE }));
    bar.classList.add('budget-nav--period-own-row');
    const hasShown = (/** @type {FakeEl} */ el, /** @type {string} */ name) => name === 'has' && el === center;
    const css = stylesheet('../public/styles/budget.css');
    const at = (/** @type {FakeEl} */ el, /** @type {string} */ prop) => css.value(el, prop, { env: PHONE, state: hasShown });
    assert.equal(flex(css, center, PHONE, hasShown), '1 1 100%', 'der Slot nimmt die ganze Zeile');
    assert.deepEqual([at(center, 'inline-size'), at(center, 'margin-inline-start'), at(center, 'margin-inline-end')], ['auto', '0', '0']);
    assert.equal(flex(css, label, PHONE, hasShown), '1 1 0', 'die Pfeile stehen an den Zeilenenden');
    assert.deepEqual(['font-size', 'flex-basis'].map((p) => css.value(title, p, { env: PHONE })), titleBefore, 'die Regel fasst den Titel nicht an');
    center.insertAdjacentHTML('beforeend', '<p class="budget-nav__note">x</p>');
    const note = /** @type {FakeEl} */ (center.querySelector('.budget-nav__note'));
    assert.equal(stylesheet('../public/styles/budget.css').value(note, 'text-align', { env: PHONE }), 'start', 'die Notiz steht unter dem Titel');
    bar.classList.add('is-collapsed');
    const collapsed = stylesheet('../public/styles/budget.css');
    assert.notEqual(flex(collapsed, center, PHONE, hasShown), '1 1 100%', 'eingeklappt teilen Reiter und Stepper weiter eine Zeile');
    for (const viewport of [360, 389, 430]) {
      const fresh = stylesheet('../public/styles/budget.css');
      bar.classList.remove('budget-nav--period-own-row', 'is-collapsed');
      assert.notEqual(flex(fresh, center, { ...PHONE, viewport }, hasShown), '1 1 100%', `${viewport}px: ohne Messung keine eigene Zeile - EIN Ausloeser`);
      bar.classList.add('budget-nav--period-own-row');
    }
    // Die Viewport-Schleife sieht @container-Regeln nie (kein env.containers): darum der Regel-Scan.
    for (const sheet of ['../public/styles/budget.css', '../public/styles/layout.css']) {
      assert.ok(!stylesheet(sheet).rules.some((/** @type {any} */ r) => r.at.some((/** @type {string} */ a) => /^@container\b/.test(a)) && /budget-nav__month|budget-nav__label/.test(r.selector)),
        `${sheet}: eine feste Containerbreite setzt die eigene Zeile ein zweites Mal`);
    }
  });
});

test('R16: ein Kontoname bricht auf zwei Zeilen um, statt gekappt zu werden', async () => {
  await withBudget({ tab: 'accounts', accounts: [accountRow({ id: 3, name: 'Gemeinschaftskonto Haushalt und Urlaub' })] }, async (page) => {
    const name = /** @type {FakeEl} */ (page.container.querySelector('.budget-account__name-text'));
    assert.ok(name, 'Vorbedingung: die Kontokarte steht');
    const css = stylesheet('../public/styles/budget.css');
    const at = (/** @type {string} */ prop) => css.value(name, prop, { env: PHONE });
    assert.equal(at('-webkit-line-clamp'), '2', 'hoechstens zwei Zeilen');
    assert.notEqual(at('white-space'), 'nowrap', 'einzeilig mit Ellipse war der Befund');
    assert.equal(at('overflow-wrap'), 'anywhere', 'ein langes Wort ohne Leerzeichen laeuft sonst unter den Saldo');
    // #1774: ohne Grenze trennt `hyphens: auto` "Wertpapierde-pot".
    assert.deepEqual([at('hyphens'), at('hyphenate-limit-chars')], ['auto', '6 4 4']);
    const figures = /** @type {FakeEl} */ (page.container.querySelector('.budget-account__figures'));
    assert.equal(flex(css, figures, PHONE), '0 1 auto', 'die Saldo-Spalte gibt vor dem Namen nach');
    assert.notEqual(css.value(figures, 'min-width', { env: PHONE }), '0', 'aber nie unter den Betrag');
  });
});

// --------------------------------------------------------
// Balkenzeilen der Uebersicht (#1593, Anteil hinter dem Betrag)
// --------------------------------------------------------

test('#1593: die Kategoriezeile ist ein Knopf mit Zielgroesse; eine Vergleichszeile ohne Knopf traegt nichts davon; die Bahn behaelt ihre Hoehe', async () => {
  await withBudget({ entries: [entryRow({ id: 1, amount: -900, subcategory: 'rent_mortgage' }), entryRow({ id: 3, category: 'food', subcategory: 'groceries', amount: -50 })] }, async (page) => {
    const css = stylesheet('../public/styles/budget.css');
    const button = /** @type {FakeEl} */ (page.container.querySelector('button.budget-bar-row'));
    assert.ok(button, 'Vorbedingung: die Uebersicht zeichnet ihre Kategorien als Knoepfe');
    assert.equal(css.value(button, 'min-block-size', { env: DESKTOP }), token('--target-base'));
    const track = /** @type {FakeEl} */ (button.querySelector('.budget-bar-row__track'));
    assert.equal(css.value(track, 'height', { env: DESKTOP }), token('--space-2'), 'die Bahn behaelt ihre Hoehe');
    assert.ok(button.querySelector('.budget-bar-row__share'), 'der Anteil steht hinter dem Betrag, nicht in der Bahn');
    assert.ok(!css.rules.some((/** @type {any} */ r) => r.selectors.some((/** @type {string} */ sel) => /__pct\b/.test(sel))), 'kein Anteil mitten in der Bahn');
    page.container.insertAdjacentHTML('beforeend', '<div class="budget-bar-row"></div>');
    const plain = /** @type {FakeEl} */ ([...page.container.querySelectorAll('div.budget-bar-row')].at(-1));
    const fresh = stylesheet('../public/styles/budget.css');
    for (const prop of ['min-block-size', 'background-color', 'transition-property', 'transition']) {
      assert.ok([null, undefined, 'auto', 'transparent', 'none', 'all', 'initial'].includes(fresh.value(plain, prop, { env: DESKTOP })), `eine Vergleichszeile ist kein Knopf (${prop}: ${fresh.value(plain, prop, { env: DESKTOP })})`);
    }
  });
});

// --------------------------------------------------------
// Kontoauszug: Waehrung des Kontos (aus test-account-currency-ui, R24, #2302)
// --------------------------------------------------------

const YEN = [accountRow({ id: 1, name: 'Giro' }), accountRow({ id: 2, name: 'Yen-Konto', currency: 'JPY', starting_balance: 1000, sort_order: 1 })];
const YEN_MONTH = [
  entryRow({ id: 11, title: 'Ramen', amount: -1200, category: 'food', subcategory: 'groceries', account_id: 2, date: '2026-10-03' }),
  entryRow({ id: 12, title: 'Lohn', amount: 300000, category: 'Erwerbseinkommen', account_id: 2, date: '2026-10-01' }),
  entryRow({ id: 13, title: 'Stromabschlag', amount: -84, category: 'housing', subcategory: 'utilities', account_id: 2, date: '2026-10-20', is_pending: 1 }),
];
/** Waehlt im Hauptbuch das Konto `id` (Kontoauszug). */
async function statementOf(/** @type {Page} */ page, /** @type {number} */ id) {
  await page.tap(`[data-ledger-account="${id}"]`);
  await settle(20);
}

test('Kontoauszug: der Startsaldo steht im Kopf des Auszugs, in der Waehrung des Kontos (R24)', async () => {
  await withBudget({ accounts: YEN, entries: YEN_MONTH }, async (page) => {
    assert.ok(![...page.container.querySelectorAll('.budget-list-header__filter')].some((el) => /startingBalanceShort/.test(String(el.textContent))), 'ohne Kontofilter kein Startsaldo');
    await statementOf(page, 2);
    const head = [...page.container.querySelectorAll('.budget-list-header__filter')].map((el) => String(el.textContent));
    const start = head.find((text) => text.startsWith('budget.startingBalanceShort'));
    assert.ok(start, `der Startsaldo steht im Kopf des Auszugs: ${JSON.stringify(head)}`);
    assert.match(start, /¥/, 'in Yen');
    assert.doesNotMatch(start, /€/);
  });
});

test('Kontoauszug: jede Karte der Bilanz und das Ausstehende rechnen in der Waehrung des Kontos (#2302)', async () => {
  const summary = { month: '2026-10', income: 300000, expenses: -1200, balance: 298800, byCategory: [], transfers: 0, pending: { count: 1, income: 0, expenses: -84 } };
  await withBudget({ accounts: YEN, entries: YEN_MONTH, answers: { '/budget/summary': { data: summary } } }, async (page) => {
    await statementOf(page, 2);
    const amounts = [...page.container.querySelectorAll('.metric-card__value, .budget-glance__value, .budget-glance__amount, .budget-pending-note')]
      .map((el) => String(el.textContent)).filter((text) => /\d/.test(text));
    assert.equal(amounts.length, 7, `Vorbedingung: drei Kennzahlkarten, drei Werte des Blicks, die Ausstehend-Zeile: ${JSON.stringify(amounts)}`);
    for (const text of amounts) {
      assert.match(text, /¥/, `in Yen: ${text}`);
      assert.doesNotMatch(text, /€/, `kein Euro-Zeichen im Kontofilter: ${text}`);
    }
  });
});

// --------------------------------------------------------
// Ladefehler ohne zweiten Toast (aus test-load-error, Critique R19)
// --------------------------------------------------------

test('Kategorien fehlen, die Seite steht: genau ein Toast; zeigt die Seite ihren Ladefehler, kein Toast daneben', async () => {
  const metaDown = () => { throw Object.assign(new Error('429'), { status: 429 }); };
  await withBudget({ entries: [entryRow()], answers: { '/budget/meta': metaDown } }, async (page) => {
    assert.deepEqual(page.toasts.map((x) => String(x[0])), ['budget.metaLoadError'], 'die Seite steht, die Kategorien fehlen');
  });
  await withBudget({ entries: () => { throw Object.assign(new Error('429'), { status: 429 }); }, answers: { '/budget/meta': metaDown } }, async (page) => {
    assert.ok(page.container.querySelector('.load-error, [data-load-error], .empty-state'), 'Vorbedingung: die Seite zeigt ihren Ladefehler');
    assert.ok(page.state.loadError, 'Vorbedingung: der Zustand traegt den Ladefehler');
    assert.deepEqual(page.toasts, [], 'kein Toast neben dem Fehlerzustand');
  });
});

test('#1668: jedes Feld, das eine Absage der Budget-Routen nennt, steht in einem gezeichneten Dialog der Seite', async () => {
  const { BUDGET_REFUSALS } = await import('../public/pages/budget/refusals.ts');
  const ids = new Set();
  const collect = (/** @type {FakeEl} */ panel) => { for (const el of panel.querySelectorAll('[id]')) ids.add(el.getAttribute('id')); };
  await withBudget({ entries: [ERWARTET], accounts: ZWEI_KONTEN }, async (page) => {
    collect(await newEntry(page));
    await page.tap('#type-transfer');
    collect(/** @type {FakeEl} */ ([...page.doc.querySelectorAll('.modal-panel')].at(-1)));
  });
  await withBudget({ entries: [ERWARTET] }, async (page) => {
    await page.tap('#budget-list [data-action="confirm"]');
    collect(await page.dialog());
  });
  await withBudget({ tab: 'accounts', accounts: ZWEI_KONTEN }, async (page) => {
    const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
    fab.dispatchEvent(event('click', fab));
    await settle(20);
    collect(await page.dialog());
  });
  assert.ok(['bm-amount', 'bt-to', 'cb-date', 'am-name'].every((id) => ids.has(id)), 'Vorbedingung: alle vier Dialoge sind gezeichnet');
  const missing = [];
  for (const [reason, [fields]] of BUDGET_REFUSALS) {
    for (const selector of String(fields ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
      assert.match(selector, /^#(bm|am|cb|bt)-[a-z-]+$/, `${reason}: ${selector}`);
      if (!ids.has(selector.slice(1))) missing.push(`${reason}: ${selector}`);
    }
  }
  assert.deepEqual(missing, [], 'eine Absage nennt ein Feld, das kein Dialog hat - sie landete still im Toast');
});

test('neue Eintraege landen im angezeigten Monat der Liste, nicht im heutigen; der laufende Monat behaelt heute', async () => {
  // Ersatz fuer zwei Leser auf der Schreibweise (test-budget-ui "Datum neuer
  // Eintraege", test-date-utils "importieren es auch"): gemessen wird das Feld,
  // das der Nutzer sieht. Den Zeitraum der Statistik prueft test:budget-stats-page (#1775).
  await withBudget({}, async (page) => {
    await page.tap('#budget-prev');
    await settle(20);
    const past = await newEntry(page);
    assert.equal(/** @type {any} */ (past.querySelector('#bm-date')).value, '2026-09-01', 'ein vergangener Monat: sein Erster');
  });
  await withBudget({}, async (page) => {
    const now = await newEntry(page);
    assert.equal(/** @type {any} */ (now.querySelector('#bm-date')).value, '2026-10-14', 'im laufenden Monat bleibt es heute');
  });
});

// --------------------------------------------------------
// Nur-lesen: die dritte Linie - jeder Einstieg und jedes Speichern fragt selbst
// --------------------------------------------------------

/*
 * Ein Rechtewechsel erreicht eine Seite, die schon steht, und einen Dialog, der
 * schon offen ist. Jeder Fall laeuft deshalb zweimal auf derselben Seite: nach dem
 * Entzug darf nichts geschehen - kein Dialog, keine Rueckfrage, kein Loeschen mit
 * Rueckgaengig, keine Anfrage an den Server, kein Toast, keine Meldung am Feld und
 * kein anderes Bild (Seite wie Dialog) -, und mit dem Recht zurueck MUSS derselbe
 * Griff genau die Spur ziehen, die in seiner Zeile steht (sonst misst der Fall
 * nichts, oder zwei vertauschte Knoepfe fallen nicht auf).
 *
 * NICHT HIER: der Kategorien-Verwalter (eigenes Element, test:category-manager), die
 * Logo-Suche im Abo-Dialog, ein Rechteentzug bei schon offener Rueckfrage und das
 * Rueckgaengig im Toast.
 */
const darf = (/** @type {'write' | 'read'} */ access) => setPermissions({ admin: false, modules: { budget: access }, widgets: {}, capabilities: {} });
/** Was die Seite bisher getan hat, je Art in ihrer Reihenfolge. */
const spur = (/** @type {Page} */ page) => [
  ...page.bodies.map(([method, path]) => `${method} ${path}`),
  ...page.opened.map((o) => `Dialog ${o.title}`),
  ...page.confirms.map((frage) => `Frage ${frage}`),
  ...page.undos.map((u) => `Undo ${u.message}`),
  ...[...page.doc.querySelectorAll('.budget-inline-modal')].map(() => 'Overlay'),
  ...page.asked.filter((path) => path.startsWith('/budget?loan_id=')).map((path) => `GET ${path}`), // die Rate laedt ihre Buchung nach
];
/** Was davon seit `before` dazukam. @param {string[]} before @param {string[]} after */
const neu = (before, after) => { const rest = [...before]; return after.filter((x) => { const i = rest.indexOf(x); if (i >= 0) rest.splice(i, 1); return i < 0; }); };
/** Was man sieht: Seite und Dialog als Markup, dazu die Meldungen. */
const bild = (/** @type {Page} */ page) => ({ markup: nodesMarkup([...page.doc.body.children]), toasts: page.toasts.length, fieldErrors: page.fieldErrors.length });

/**
 * Faehrt `open` mit Schreibrecht, dann `act` nach dem Entzug (traegt `open` ein `fill`: erst leer, dann
 * ausgefuellt) und noch einmal mit dem Recht zurueck.
 * @param {string} name
 * @param {Record<string, unknown>} options
 * @param {(((page: Page) => unknown) & { fill?: (panel: FakeEl) => unknown }) | null} open
 * @param {(page: Page, panel: FakeEl) => unknown} act
 * @param {string} fault
 * @param {string[]} want die Spur mit Schreibrecht
 */
async function nurMitRecht(name, options, open, act, fault, want) {
  await withBudget({ entries: [ERWARTET, ...SERIE_IM_MONAT], accounts: [accountRow({ id: 3, name: 'Giro', entry_count: 1 }), accountRow({ id: 4, name: 'Tagesgeld', sort_order: 1 })], globals: { FormData: FormularDaten }, ...options }, async (page) => {
    if (page.state.activeTab !== 'budget') await page.quiet();
    const panel = /** @type {FakeEl} */ (await open?.(page));
    const still = async (/** @type {string} */ wo) => {
      const before = spur(page);
      const seen = bild(page);
      await act(page, panel);
      await settle(40);
      const now = bild(page);
      assert.deepEqual(neu(before, spur(page)), [], `${name}${wo}: ${fault}`);
      assert.ok(now.markup === seen.markup, `${name}${wo}: ${fault} (das Bild aendert sich)`);
      assert.deepEqual([now.toasts, now.fieldErrors], [seen.toasts, seen.fieldErrors], `${name}${wo}: ${fault} (Toast oder Meldung am Feld)`);
    };
    darf('read');
    // Erst unausgefuellt: ein Riegel HINTER der Pruefung meldete hier ein Pflichtfeld.
    if (open?.fill) { await still(' (leer)'); await open.fill(panel); }
    await still('');
    darf('write');
    const before = spur(page);
    await act(page, panel);
    await settle(40);
    assert.deepEqual(neu(before, spur(page)), want, `${name}: die Spur mit Schreibrecht`);
  });
}
const SERIE_IM_MONAT = [entryRow({ id: 5, title: 'Strom', amount: -60, date: '2026-10-02', is_recurring: 1, account_id: 3 }), entryRow({ id: 8, title: 'Brot', amount: -3, date: '2026-10-03' })];

/** Name, Seite, Griff, Spur mit Schreibrecht. @type {Array<[string, () => Record<string, unknown>, (page: Page) => unknown, string[]]>} */
const EINSTIEGE = [
  ['Konto', () => ({}), async () => (await konto()).openAccountModal(null), ['Dialog budget.newAccount']],
  ['Darlehen', () => ({}), async () => (await darlehen()).openLoanModal(null), ['Dialog budget.newLoan']],
  ['Rate buchen', mitDarlehen, async () => (await darlehen()).markLoanPayment(9), ['POST /budget/loans/9/payments']],
  ['Darlehen loeschen', mitDarlehen, async () => (await darlehen()).deleteLoan(9), ['Undo budget.loanDeletedToast']],
  ['Rate loeschen', mitDarlehen, async () => (await darlehen()).deleteLoanPayment(9, 31), ['Undo budget.deletedToast']],
  ['Bestaetigen', () => ({}), async () => (await buchung()).openConfirmBookingModal(ERWARTET.id), ['Dialog budget.confirmTitle']],
  ['Buchung loeschen', () => ({}), async () => (await buchung()).deleteEntry(8), ['Undo budget.deletedToast']],
  ['Serie loeschen', () => ({}), async () => (await import(`${seiten}/budget/dialogs/series.ts`)).deleteEntrySeries(5), ['Undo budget.recurringSeriesDeleted']],
  ['Serie endet am', () => ({}), async (page) => (await import(`${seiten}/budget/dialogs/series.ts`)).openSeriesEndModal(page.state.entries.find((/** @type {Record<string, unknown>} */ e) => e.id === 5)), ['Dialog budget.recurringEndOn']],
  ['Kategorien', () => ({}), async () => (await import(`${seiten}/budget/dialogs/category-manager.ts`)).openCategoryManager(), ['Dialog budget.manageCategories']],
  ['Neue Buchung', () => ({}), async () => (await formular()).openBudgetModal({ mode: 'create' }), ['Dialog budget.newEntry']],
  ['Buchung bearbeiten', () => ({}), async (page) => (await formular()).openBudgetModal({ mode: 'edit', entry: page.state.entries[0] }), ['Dialog budget.editEntry']],
  ['Plan anlegen', mitPlan, async () => (await plan()).openAddPlan(), ['Dialog budget.planAddBudget']],
  ['Abo verlaengern', mitAbos, async () => (await aboTat()).renewSubscription(/** @type {any} */ (ABO)), ['POST /budget/subscriptions/4/renew']],
  ['Abo loeschen', mitAbos, async () => (await aboTat()).deleteSubscription(/** @type {any} */ (ABO)), ['Undo common.deletedNamed{"name":"Streaming"}']],
  ['Abo-Einstellungen', mitAbos, async () => (await import(`${seiten}/subscriptions/dialogs/settings.ts`)).openSettingsModal(), ['Dialog subscriptions.settingsTitle']],
  ['Abo-Metadaten', mitAbos, async () => (await aboMeta()).openMetadataModal(), ['Dialog subscriptions.manageMetadata']],
  ['Abo', mitAbos, async () => (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(/** @type {any} */ (ABO)), ['Dialog subscriptions.editTitle']],
  ['Gruppe archivieren', mitAufteilung, async () => (await gruppeTat()).archiveGroup(1), ['POST /split-expenses/groups/1/archive', 'Frage splitExpenses.archiveGroupConfirm']],
  ['Gruppe zurueckholen', mitAufteilung, async () => (await gruppeTat()).restoreGroup(1), ['POST /split-expenses/groups/1/unarchive']],
  ['Gruppe loeschen', mitAufteilung, async () => (await gruppeTat()).deleteGroup(1), ['DELETE /split-expenses/groups/1', 'Frage splitExpenses.deleteGroupConfirm']],
  ['Zahlung stornieren', mitAufteilung, async () => (await gruppeTat()).reverseSettlement(6), ['POST /split-expenses/groups/1/settlements/6/reverse', 'Frage splitExpenses.reversePaymentConfirm']],
  ['Gruppe', mitAufteilung, async () => (await gruppeDialog()).openGroupModal(null), ['Dialog splitExpenses.addGroup']],
  ['Zahlung', mitAufteilung, async () => (await import(`${seiten}/split-expenses/dialogs/settlement.ts`)).openSettlementModal(), ['Dialog splitExpenses.registerPayment']],
  ['Mitglied', mitAufteilung, async () => (await mitglied()).openMemberModal(), ['Dialog splitExpenses.addMember']],
  ['Gast', mitAufteilung, async () => (await mitglied()).openGuestModal(), ['Dialog splitExpenses.createGuest']],
  ['Ausgabe', mitAufteilung, async () => (await import(`${seiten}/split-expenses/dialogs/expense.ts`)).openExpenseModal(/** @type {any} */ (AUSGABE)), ['Dialog splitExpenses.editExpense']],
  ['Dauerausgabe', mitAufteilung, async () => (await import(`${seiten}/split-expenses/dialogs/recurring.ts`)).openRecurringModal(null), ['Dialog splitExpenses.recurring.add']],
];

test('Nur-lesen: jeder Einstieg in einen Schreibweg (Budget, Abos, Aufteilung) tut nach dem Entzug des Rechts nichts mehr', async () => {
  for (const [name, options, enter, want] of EINSTIEGE) {
    await nurMitRecht(name, options(), null, enter, 'der Einstieg fragt nicht nach dem Recht', want);
  }
});

/** Oeffnet ueber `enter` und zeichnet den Dialog. */
const dialogVon = (/** @type {string} */ name) => async (/** @type {Page} */ page) => {
  await /** @type {any} */ (EINSTIEGE.find(([n]) => n === name))[2](page);
  await settle(20);
  return page.dialog();
};
/** @template {(page: Page) => Promise<FakeEl>} F @param {F} open @param {(panel: FakeEl) => unknown} fill */
const gefuellt = (open, fill) => Object.assign((/** @type {Page} */ page) => open(page), { fill });

/** Name, Seite, Dialog oeffnen, Griff, Spur mit Schreibrecht. @type {Array<[string, () => Record<string, unknown>, ((page: Page) => unknown) & { fill?: (panel: FakeEl) => unknown }, ((page: Page, panel: FakeEl) => unknown) & { selector?: string }, string[]]>} */
const SPEICHERN = [
  ['Buchung #bm-save', () => ({}), gefuellt(dialogVon('Neue Buchung'), fillExpense), klick('#bm-save'), ['POST /budget']],
  ['Buchung #bm-delete', () => ({}), async (page) => { (await formular()).openBudgetModal({ mode: 'edit', entry: page.state.entries.find((/** @type {Record<string, unknown>} */ e) => e.id === 8) }); await settle(20); return page.dialog(); }, klick('#bm-delete'), ['Undo budget.deletedToast']],
  ['Kategorie im Buchungsdialog', () => ({}), dialogVon('Neue Buchung'), klick('#bm-add-category'), ['Overlay']],
  ['Unterkategorie im Buchungsdialog', () => ({}), gefuellt(dialogVon('Neue Buchung'), fillExpense), klick('#bm-add-subcategory'), ['Overlay']],
  ['Konto #am-save', () => ({}), gefuellt(dialogVon('Konto'), (panel) => set(panel, 'am-name', 'Bar')), klick('#am-save'), ['POST /budget/accounts']],
  ['Konto #am-archive', () => ({}), kontoDialog, klick('#am-archive'), ['PUT /budget/accounts/3']],
  ['Konto #am-delete', () => ({}), kontoDialog, klick('#am-delete'), ['DELETE /budget/accounts/3']],
  ['Bestaetigen #cb-save', () => ({}), dialogVon('Bestaetigen'), klick('#cb-save'), ['PATCH /budget/41/confirm']],
  ['Serie endet am #se-save', () => ({}), dialogVon('Serie endet am'), klick('#se-save'), ['PUT /budget/5/series']],
  ['Darlehen #lm-save', () => ({}), gefuellt(dialogVon('Darlehen'), (panel) => { set(panel, 'lm-borrower', 'Bank'); set(panel, 'lm-amount', '1200'); set(panel, 'lm-installments', '12'); }), klick('#lm-save'), ['POST /budget/loans']],
  ['Darlehensbericht loeschen', mitDarlehen, berichtDialog, klick('#loan-report-delete'), ['Undo budget.loanDeletedToast']],
  ['Darlehensbericht bearbeiten', mitDarlehen, berichtDialog, klick('#loan-report-edit'), ['Dialog budget.editLoan']],
  ['Plan #plan-save', mitPlan, gefuellt(dialogVon('Plan anlegen'), (panel) => set(panel, 'plan-amount', '100')), klick('#plan-save'), ['PUT /budget/plans/housing']],
  ['Plan #plan-delete', mitPlan, planEditor, klick('#plan-delete'), ['DELETE /budget/plans/food']],
  ['Umbuchung #bt-save', mitUmbuchung, umbuchungDialog, klick('#bt-save'), ['PUT /budget/transfers/61']],
  ['Umbuchung #bt-delete', mitUmbuchung, umbuchungDialog, klick('#bt-delete'), ['Undo budget.deletedToast']],
  // Ein Knoten aus einem aelteren Bild haengt nicht mehr unter dem Riegel am Panel.
  ['Planzeile aus einem aelteren Bild', mitPlan, abgehaengt('.budget-plan-row'), (_page, row) => { /** @type {any} */ (row).click(); }, ['Dialog budget.categoryFood']],
  ['Rate bearbeiten aus einem aelteren Bild', mitDarlehen, abgehaengt('[data-action="loan-payment-edit"][data-payment-id="31"]'), (_page, button) => { /** @type {any} */ (button).click(); }, ['Dialog budget.editEntry', 'GET /budget?loan_id=9']],
  ['Abo', mitAbos, gefuellt(dialogVon('Abo'), (panel) => { /** @type {any} */ (panel.querySelector('#subscription-logo')).files = []; }), absenden('#subscription-form'), ['PUT /budget/subscriptions/4']],
  ['Abo #subscription-delete', mitAbos, dialogVon('Abo'), klick('#subscription-delete'), ['Undo common.deletedNamed{"name":"Streaming"}']],
  ['Abo-Einstellungen', mitAbos, dialogVon('Abo-Einstellungen'), absenden('#subscriptions-settings-form'), ['PUT /budget/subscriptions/settings']],
  ['Abo-Kategorie anlegen', mitAbos, gefuellt(dialogVon('Abo-Metadaten'), (panel) => feld(panel, '#subscription-new-category', 'Sport')), klick('#subscription-add-category'), ['POST /budget/subscriptions/categories', 'Dialog subscriptions.manageMetadata']],
  ['Zahlungsart anlegen', mitAbos, gefuellt(dialogVon('Abo-Metadaten'), (panel) => feld(panel, '#subscription-new-method', 'Bar')), klick('#subscription-add-method'), ['POST /budget/subscriptions/payment-methods', 'Dialog subscriptions.manageMetadata']],
  ['Abo-Kategorie umbenennen', mitAbos, gefuellt(dialogVon('Abo-Metadaten'), (panel) => feld(panel, '.subscriptions-metadata-edit-name', 'Klang')), klick('[data-act="save"]'), ['PUT /budget/subscriptions/categories/1', 'Dialog subscriptions.manageMetadata']],
  ['Abo-Kategorie loeschen', mitAbos, dialogVon('Abo-Metadaten'), klick('[data-act="delete"]'), ['DELETE /budget/subscriptions/categories/1', 'Dialog subscriptions.manageMetadata']],
  ['Abo-Kategorie nach unten', mitAbos, dialogVon('Abo-Metadaten'), klick('[data-move="1"]'), ['PUT /budget/subscriptions/meta/order', 'Dialog subscriptions.manageMetadata']],
  ['Abo-Kategorie nach oben', mitAbos, dialogVon('Abo-Metadaten'), klick('[data-id="2"] [data-move="-1"]'), ['PUT /budget/subscriptions/meta/order', 'Dialog subscriptions.manageMetadata']],
  ['Abo-Kategorien ordnen', mitAbos, dialogVon('Abo-Metadaten'), async (_page, panel) => {
    await (await import(`${seiten}/subscriptions/dialogs/metadata-rows.ts`)).persistMetaOrder(/** @type {any} */ (panel.querySelector('#subscription-category-list')), [2, 1]);
  }, ['PUT /budget/subscriptions/meta/order', 'Dialog subscriptions.manageMetadata']],
  ['Gruppe', mitAufteilung, gefuellt(dialogVon('Gruppe'), (panel) => feld(panel, '[name="name"]', 'Urlaub')), absenden('#split-group-form'), ['POST /split-expenses/groups']],
  ['Mitglied', mitAufteilung, dialogVon('Mitglied'), absenden('#split-member-form'), ['POST /split-expenses/groups/1/members']],
  ['Gast', mitAufteilung, gefuellt(dialogVon('Gast'), (panel) => { feld(panel, '[name="display_name"]', 'Gast'); feld(panel, '[name="password"]', 'test-passwort'); }), absenden('#split-guest-form'), ['POST /split-expenses/groups/1/guests']],
  ['Zahlung', mitAufteilung, gefuellt(dialogVon('Zahlung'), (panel) => { feld(panel, '[name="amount"]', '5'); feld(panel, '[name="payer_id"]', '1'); feld(panel, '[name="payee_id"]', '2'); }), absenden('#split-settlement-form'), ['POST /split-expenses/groups/1/settlements']],
  ['Ausgabe', mitAufteilung, dialogVon('Ausgabe'), absenden('#split-expense-form'), ['PUT /split-expenses/expenses/12']],
  ['Ausgabe loeschen', mitAufteilung, dialogVon('Ausgabe'), klick('#split-delete-expense'), ['Undo common.deletedNamed{"name":"Pizza"}']],
  ['Dauerausgabe', mitAufteilung, gefuellt(dauerDialog, (panel) => feld(panel, '[name="title"]', 'Fenster')), absenden('#split-recurring-form'), ['PUT /split-expenses/recurring/13']],
  ['Dauerausgabe loeschen', mitAufteilung, dauerDialog, klick('#split-delete-recurring'), ['DELETE /split-expenses/recurring/13']],
];
/** @param {Page} page */
async function kontoDialog(page) { (await konto()).openAccountModal(page.state.accounts[0]); return page.dialog(); }
/** @param {Page} page */
async function umbuchungDialog(page) { (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (UMBUCHUNG) }); await settle(20); return page.dialog(); }
/** @param {string} selector */
function abgehaengt(selector) {
  return async (/** @type {Page} */ page) => {
    const el = /** @type {FakeEl} */ (page.container.querySelector(selector));
    assert.ok(el, `${selector} fehlt auf der Seite`);
    el.remove();
    return el;
  };
}
/** @param {Page} page */
async function berichtDialog(page) { (await import(`${seiten}/budget/dialogs/loan-report.ts`)).openLoanReport(/** @type {any} */ (DARLEHEN)); return page.dialog(); }
/** @param {Page} page */
async function planEditor(page) { await page.tap('.budget-plan-row'); return page.dialog(); }
/** @param {Page} page */
async function dauerDialog(page) { (await import(`${seiten}/split-expenses/dialogs/recurring.ts`)).openRecurringModal(/** @type {any} */ (DAUER)); return page.dialog(); }

test('Nur-lesen: Speichern und Loeschen im schon offenen Dialog (Budget, Abos, Aufteilung) fragt auch - je Griff der Tabelle', async () => {
  for (const [name, options, open, act, want] of SPEICHERN) {
    await nurMitRecht(name, options(), open, act, 'schreibt, ohne nach dem Recht zu fragen', want);
  }
});

/** Griffe in den Dialogen, die nichts schreiben; "Abbrechen" erkennt der Fall an seiner Beschriftung. @type {Record<string, string>} */
const OHNE_SCHREIBEN = {
  '#type-expense': 'Typwahl im Formular', '#type-income': 'Typwahl im Formular', '#type-loan': 'Typwahl im Formular', '#type-transfer': 'Typwahl im Formular',
  '.color-swatch': 'Farbwahl im Formular', '[role="option"]': 'Auswahl im Formular', '.doc-attach__action': 'Belegwahl: geschrieben wird mit dem Formular',
  '#subscription-logo-button': 'oeffnet die Dateiauswahl', '#subscription-find-logo': 'oeffnet die Logo-Suche (Grenze im Kopf des Abschnitts)',
  '#split-new-guest': 'oeffnet den Gast-Dialog (Einstieg "Gast")', '#subscriptions-metadata-close': 'schliesst', '#loan-report-close': 'schliesst',
  '#subscriptions-sheet-reset': 'setzt Filter zurueck', '[data-resume="skip"]': 'Antwort an das Formular darunter', '[data-resume="book"]': 'Antwort an das Formular darunter',
  '[data-act="edit"]': 'klappt die Zeile zum Bearbeiten auf', '.popover-menu__trigger': 'oeffnet das Zeilenmenue',
  '.subscriptions-metadata-row__handle': 'Ziehen und Pfeiltasten enden in persistMetaOrder (Zeile "Abo-Kategorien ordnen")',
};
/** Der Name eines Griffs: id, sonst sein Haken, sonst die Klasse, an der OHNE_SCHREIBEN ihn kennt. @param {FakeEl} el */
const griff = (el) => {
  if (el.id) return `#${el.id}`;
  for (const attr of ['data-act', 'data-move', 'data-resume']) if (el.getAttribute(attr) != null) return `[${attr}="${el.getAttribute(attr)}"]`;
  if (el.getAttribute('role') === 'option') return '[role="option"]';
  const classes = String(el.className).split(' ').map((c) => `.${c}`);
  return classes.find((c) => c in OHNE_SCHREIBEN) ?? classes.join('');
};

/**
 * Jeder Dialog der drei Bereiche mit dem Griff, der ihn oeffnet und zeichnet (null: der Einstieg oeffnet
 * keinen). Wer einen neuen baut, traegt ihn hier oder unter EINSTIEGE ein.
 * @type {Array<[string, () => Record<string, unknown>, (page: Page) => Promise<FakeEl | null>]>}
 */
const DIALOGE = [
  ...EINSTIEGE.filter(([name]) => name !== 'Kategorien') // ein eigenes Element, gemessen in test:category-manager
    .map(([name, options, enter]) => /** @type {[string, () => Record<string, unknown>, (page: Page) => Promise<FakeEl | null>]} */ ([name, options, async (page) => {
      await enter(page);
      await settle(20);
      return page.opened.length ? page.dialog() : null;
    }])),
  ['Konto bearbeiten', () => ({}), kontoDialog], ['Umbuchung', mitUmbuchung, umbuchungDialog],
  ['Plan bearbeiten', mitPlan, planEditor], ['Dauerausgabe bearbeiten', mitAufteilung, dauerDialog],
  ['Darlehensbericht', mitDarlehen, berichtDialog],
  ['Abo-Filter', mitAbos, async (page) => { (await import(`${seiten}/subscriptions/dialogs/filter-sheet.ts`)).openFilterSheet(); return page.dialog(); }],
  ['Versaeumte Termine', mitAufteilung, async (page) => {
    // Das Versprechen loest erst die Antwort ein.
    void (await import(`${seiten}/split-expenses/dialogs/recurring-missed.ts`)).recurringResumeChoice(/** @type {any} */ ({ ...DAUER, missed_count: 2, resume_date: '2026-12-02' }));
    return page.dialog();
  }],
];

test('Nur-lesen: jedes Formular und jeder Knopf eines Dialogs steht in der Tabelle der Schreibgriffe oder als Ausnahme', async () => {
  // Ein neuer Schreibgriff in einem bekannten Dialog faellt sonst still aus der Messung oben.
  const measured = new Set(SPEICHERN.flatMap(([, , , act]) => act.selector?.split(' ').at(-1) ?? []));
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const missing = [];
  for (const [name, options, open] of DIALOGE) {
    await withBudget({ entries: [ERWARTET, ...SERIE_IM_MONAT], accounts: ZWEI_KONTEN, globals: { FormData: FormularDaten }, ...options() }, async (page) => {
      const panel = /** @type {FakeEl | null} */ (await open(page));
      for (const el of panel?.querySelectorAll('form, button') ?? []) {
        // Der Absende-Knopf gehoert zu seinem Formular.
        if (el.tagName.toLowerCase() === 'button' && el.getAttribute('type') === 'submit' && el.closest('form')) continue;
        if (String(el.textContent).trim() === 'common.cancel' || el.getAttribute('aria-label') === 'common.cancel') continue;
        const key = griff(el);
        seen.add(key);
        if (!measured.has(key) && !(key in OHNE_SCHREIBEN)) missing.push(`${name}: ${key}`);
      }
    });
  }
  assert.deepEqual([...new Set(missing)], [], 'in SPEICHERN messen, oder mit Grund in OHNE_SCHREIBEN nennen');
  assert.deepEqual([...measured, ...Object.keys(OHNE_SCHREIBEN)].filter((key) => !seen.has(/** @type {string} */ (key))), [], 'ein genannter Griff steht in keinem Dialog mehr');
});

// --------------------------------------------------------
// Auswahl-Leisten in den Dialogen (die der Seite: test:budget-page)
// --------------------------------------------------------

test('Jede Auswahl-Leiste in einem Dialog (Budget, Abos, Aufteilung) benennt ihre Wahl und folgt den Pfeiltasten', async () => {
  // Auch Dialoge ohne Leiste laufen mit: bekommt einer eine, gilt die Regel sofort.
  /** @type {string[]} */
  const seen = [];
  for (const [name, options, open] of DIALOGE) {
    await withBudget({ entries: [ERWARTET, ...SERIE_IM_MONAT], accounts: ZWEI_KONTEN, globals: { FormData: FormularDaten }, ...options() }, async (page) => {
      const panel = await open(page);
      if (!panel) return;
      for (const group of panel.querySelectorAll('[role="group"]')) {
        const stated = group.querySelector('[aria-selected], [aria-pressed], [aria-checked]');
        assert.ok(!stated, `${name}: eine Sammelgruppe meldet einen Auswahlzustand - role="radiogroup" benennt das richtig`);
      }
      for (const bar of barsOf(panel)) {
        const look = String(bar.className);
        seen.push(`${name}: ${look.split(' ').filter((c) => c !== 'has-seg-indicator').join(' ')}`);
        // Die Farbreihe der App ist ein eigener Baustein, jede andere Leiste .segmented.
        if (!/color-picker/.test(look)) assert.match(look, /\bsegmented\b/, `${name}: Leiste "${look}" baut eine eigene Optik`);
        const { before, after, count } = await arrowRight(bar);
        assert.ok(before >= 0 && count >= 2, `${name}: Leiste "${look}" nennt keine Wahl`);
        assert.equal(after, (before + 1) % count, `${name}: Leiste "${look}" folgt der Pfeiltaste nicht`);
      }
    });
  }
  for (const want of ['Neue Buchung: segmented budget-type-toggle', 'Buchung bearbeiten: segmented budget-type-toggle', 'Konto: color-picker__swatches']) {
    assert.ok(seen.includes(want), `${want} fehlt (${seen.join(', ')})`);
  }
});

test('Der Klick auf eine Buchungszeile oeffnet ihr Leseblatt, Bearbeiten nur mit Schreibrecht; eine verborgene Buchung oeffnet nichts', async () => {
  const offen = entryRow({ id: 8, title: 'Brot', amount: -3, date: '2026-10-03' });
  const verborgen = entryRow({ id: 9, title: '', amount: -7, date: '2026-10-04', category: '__private__', subcategory: '', details_hidden: true });
  for (const [access, want] of /** @type {Array<['write' | 'read', string[]]>} */ ([['write', ['budget-read-edit']], ['read', []]])) {
    await withBudget({ entries: [offen, verborgen], access }, async (page) => {
      await page.tap('#budget-list .budget-badge--masked');
      assert.equal(page.details.length, 0, 'verborgen: kein Blatt');
      await page.tap('#budget-list .budget-entry[data-id="8"] .budget-entry__title');
      assert.equal(page.opened.length, 0, 'die Zeile oeffnet nie gleich den Editor');
      assert.deepEqual(page.details.map((d) => (/** @type {any} */ (d).actions ?? []).map((/** @type {{ id: string }} */ a) => a.id)), [want], `budget: ${access}`);
    });
  }
});

// --------------------------------------------------------
// Was ein Dialog zeigt, bevor jemand tippt, und was er beim Wechsel tut
// --------------------------------------------------------

const feldWert = (/** @type {FakeEl} */ panel, /** @type {string} */ id) => /** @type {any} */ (panel.querySelector(`#${id}`))?.value;
const platzhalter = (/** @type {FakeEl} */ panel, /** @type {string} */ id) => { const el = /** @type {any} */ (panel.querySelector(`#${id}`)); return el.placeholder ?? el.getAttribute('placeholder'); };

test('Jedes Betragsfeld zeigt den Bestand in den Stellen seiner Waehrung (200,00 statt 200)', async () => {
  /** @type {Array<[string, string, Record<string, unknown>, (page: Page) => unknown]>} */
  const faelle = [
    ['bm-amount', '200,00', {}, async () => (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (entryRow({ id: 8, title: 'Brot', ...ISO_FELDER })) })],
    ['cb-amount', '84,50', {}, async () => (await buchung()).openConfirmBookingModal(ERWARTET.id)],
    ['bt-amount', '50,00', mitUmbuchung(), async () => (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (UMBUCHUNG) })],
    ['lm-amount', '1200,00', mitDarlehen(), async () => (await darlehen()).openLoanModal(/** @type {any} */ (DARLEHEN))],
    ['plan-amount', '300,00', mitPlan(), async (page) => page.tap('.budget-plan-row')],
    ['subscription-amount', '12,00', mitAbos(), async () => (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(/** @type {any} */ (ABO))],
  ];
  for (const [id, want, options, open] of faelle) {
    await withBudget({ entries: [ERWARTET], accounts: ZWEI_KONTEN, ...options }, async (page) => {
      await open(page);
      await settle(20);
      assert.equal(feldWert(await page.dialog(), id), want, id);
    });
  }
});

test('Wer die Waehrung wechselt, sieht die Null der neuen Waehrung im Betragsfeld', async () => {
  const YEN = [accountRow({ id: 3, name: 'Giro', entry_count: 1 }), accountRow({ id: 4, name: 'Tokio', currency: 'JPY', sort_order: 1 })];
  await withBudget({ entries: [], accounts: YEN }, async (page) => {
    const panel = await newEntry(page);
    assert.equal(platzhalter(panel, 'bm-amount'), '0,00');
    set(panel, 'bm-account', '4');
    assert.equal(platzhalter(panel, 'bm-amount'), '0', 'Buchung: das Konto bestimmt die Waehrung');
    await page.tap('#type-transfer');
    set(panel, 'bt-from', '4');
    assert.equal(platzhalter(panel, 'bt-amount'), '0', 'Umbuchung: das Quellkonto bestimmt sie');
    await page.tap('#type-loan');
    set(panel, 'lm-currency', 'JPY');
    assert.equal(platzhalter(panel, 'lm-amount'), '0', 'Darlehen');
  });
  await withBudget(mitAbos(), async (page) => {
    const panel = await dialogVon('Abo')(page);
    set(panel, 'subscription-currency', 'JPY');
    assert.equal(platzhalter(panel, 'subscription-amount'), '0', 'Abo');
  });
  for (const [name, form] of /** @type {const} */ ([['Zahlung', '#split-settlement-form'], ['Ausgabe', '#split-expense-form']])) {
    await withBudget(mitAufteilung(), async (page) => {
      const panel = await dialogVon(name)(page);
      const currency = /** @type {any} */ (panel.querySelector(`${form} [name="currency"]`));
      currency.value = 'JPY';
      currency.dispatchEvent(event('change', currency));
      const amount = /** @type {any} */ (panel.querySelector(`${form} [name="amount"]`));
      assert.equal(amount.placeholder ?? amount.getAttribute('placeholder'), '0', name);
    });
  }
});

test('Buchungsdialog: Betrag zuerst, dann Titel, Kategorie, Datum und Konto; Seltenes steht hinter "Weitere Angaben", offen sobald es einen Wert traegt', async () => {
  const members = [{ id: 1, display_name: 'Alex' }, { id: 3, display_name: 'Clara' }];
  const globals = { __renderUserMultiSelect: (/** @type {unknown} */ _people, /** @type {unknown} */ _chosen, /** @type {string} */ name) => `<div data-ms-name="${name}"></div>` };
  await withBudget({ entries: [], accounts: ZWEI_KONTEN, preferences: { budget_mode: 'personal' }, answers: { '/family/members': { data: members } }, globals }, async (page) => {
    const panel = await newEntry(page);
    const entry = [...panel.querySelectorAll('.js-entry-field [id]')].map((el) => el.id);
    const order = ['bm-amount', 'bm-title', 'bm-category', 'bm-subcategory', 'bm-date', 'bm-account', 'bm-visibility', 'bm-recurring'];
    assert.deepEqual(entry.filter((id) => order.includes(id)), order);
    const mehr = (/** @type {string} */ sel) => Boolean(panel.querySelector(sel)?.closest('details.form-advanced'));
    for (const sel of ['#bm-visibility', '[data-ms-name="bm-responsible"]', '#bm-recurring', '#bm-confirm-first', '.doc-attach']) assert.ok(mehr(sel), `${sel} gehoert hinter "Weitere Angaben"`);
    for (const sel of ['#bm-amount', '#bm-title', '#bm-category', '#bm-date', '#bm-account']) assert.ok(panel.querySelector(sel) && !mehr(sel), `${sel} steht vorne`);
    const pair = panel.querySelector('.budget-entry-pair');
    assert.ok(pair?.querySelector('#bm-date') && pair.querySelector('#bm-account'), 'Datum und Konto teilen eine Zeile');
    assert.equal(page.opened.at(-1)?.size, 'md');
    const fold = /** @type {FakeEl} */ (panel.querySelector('#bm-recurring')?.closest('details'));
    assert.equal(fold.hasAttribute('open'), false, 'neu: zugeklappt');
    // Darlehen: Person und Betrag vorne, Titel, Konto, Waehrung und Notizen dahinter.
    for (const id of ['lm-title', 'lm-account', 'lm-currency', 'lm-notes']) assert.ok(mehr(`#${id}`), `${id} gehoert hinter "Weitere Angaben"`);
    const loan = [...panel.querySelectorAll('#bm-loan-fields [id]')].map((el) => el.id);
    assert.ok(!mehr('#lm-borrower') && loan.indexOf('lm-borrower') < loan.indexOf('lm-amount'), 'Person vor Betrag');
  });
  for (const [what, over, want] of /** @type {Array<[string, Record<string, unknown>, boolean]>} */ ([
    ['nichts Seltenes', {}, false], ['nur das Konto', { account_id: 3 }, false],
    ['eine Zustaendigkeit', { responsible_users: [{ id: 3, display_name: 'Clara' }] }, true],
  ])) {
    await withBudget({ entries: [], accounts: ZWEI_KONTEN }, async (page) => {
      (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (entryRow({ id: 8, title: 'Brot', ...ISO_FELDER, ...over })) });
      const panel = await page.dialog();
      assert.equal(panel.querySelector('#bm-recurring')?.closest('details')?.hasAttribute('open'), want, `Bearbeiten, gesetzt ist ${what}`);
    });
  }
  await withBudget({ entries: [], accounts: [] }, async (page) => {
    const panel = await newEntry(page);
    assert.ok(!panel.querySelector('#bm-account'), 'ohne Konten kein Feld');
  });
});

test('Buchungsdialog: der Betrag ist gross mit gleich breiten Ziffern, das Zeichen faengt keinen Tipp, "+ Kategorie" trifft voll ohne die Zeile zu strecken', async () => {
  await withBudget({ entries: [], accounts: ZWEI_KONTEN }, async (page) => {
    const panel = await newEntry(page);
    const amount = /** @type {FakeEl} */ (panel.querySelector('#bm-amount'));
    assert.deepEqual([amount.getAttribute('inputmode'), amount.getAttribute('aria-describedby')], ['decimal', 'bm-amount-unit'], 'Zifferntastatur, und die Waehrung wird vorgelesen');
    const css = stylesheet('../public/styles/budget.css');
    const at = (/** @type {string} */ sel) => /** @type {FakeEl} */ (panel.querySelector(sel));
    for (const env of [PHONE, DESKTOP]) {
      const value = (/** @type {string} */ sel, /** @type {string} */ prop, /** @type {'before' | undefined} */ pseudo = undefined) => css.value(at(sel), prop, { env, ...(pseudo ? { pseudo } : {}) });
      assert.equal(value('#bm-amount', 'font-variant-numeric'), 'tabular-nums');
      assert.equal(value('#bm-amount', 'font-size'), token('--text-xl'));
      assert.equal(value('#bm-amount-unit', 'pointer-events'), 'none');
      assert.equal(at('#bm-amount-unit').textContent, '€');
      assert.match(String(value('.budget-entry-pair', 'grid-template-columns')), /^repeat\(auto-fit/);
      assert.equal(value('#bm-add-category', 'height', 'before'), token('--target-base'), 'Treffflaeche');
      assert.equal(value('#bm-add-category', 'bottom', 'before'), '0', 'sie waechst nach oben, nie ins Auswahlfeld darunter');
      assert.ok(!value('#bm-add-category', 'top', 'before') && !value('#bm-add-category', 'transform', 'before'));
      assert.ok(!value('.budget-field-header', 'min-height'), 'die Zeile ist so hoch wie ein Label');
      assert.equal(value('.budget-field-header', 'margin-bottom'), token('--space-1'));
    }
  });
});

test('Neu ist keine Kategorie gewaehlt; eine Unterkategorie nur, wenn es genau eine gibt; der Typwechsel raet nicht; Speichern meldet alle leeren Pflichtfelder zugleich', async () => {
  const meta = { ...META, subcategories: { ...META.subcategories, leisure: META.subcategories.leisure.slice(0, 1) } };
  await withBudget({ entries: [], answers: { '/budget/meta': { data: meta } } }, async (page) => {
    const panel = await newEntry(page);
    const sub = () => /** @type {any} */ (panel.querySelector('#bm-subcategory'));
    const group = /** @type {FakeEl} */ (panel.querySelector('#bm-subcategory-group'));
    assert.equal(feldWert(panel, 'bm-category'), '');
    assert.equal(/** @type {FakeEl} */ (panel.querySelector('#bm-category')).hasAttribute('required'), true);
    assert.equal(group.hidden, true, 'ohne Kategorie keine Unterkategorie');
    await page.tap('#bm-save');
    assert.deepEqual(page.fieldErrors.map((e) => e.field), ['bm-amount', 'bm-category'], 'beide zugleich');
    set(panel, 'bm-category', 'food');
    assert.deepEqual([group.hidden, sub().value, sub().required], [false, '', true], 'mehrere: nichts vorgewaehlt, Pflicht');
    page.fieldErrors.length = 0;
    set(panel, 'bm-amount', '5');
    await page.tap('#bm-save');
    assert.deepEqual(page.fieldErrors.map((e) => e.field), ['bm-subcategory']);
    assert.deepEqual(writes(page), [], 'nichts davon ging raus');
    set(panel, 'bm-category', 'leisure');
    assert.deepEqual([sub().value, sub().required], [meta.subcategories.leisure[0].key, false], 'genau eine: sie steht da');
    await page.tap('#type-income');
    assert.equal(feldWert(panel, 'bm-category'), '', 'die Ausgabenkategorie wird nicht still zur ersten Einnahme');
  });
  for (const [category, subcategory] of /** @type {Array<[string, string]>} */ ([['food', META.subcategories.food[1].key], ['food', '']])) {
    await withBudget({ entries: [] }, async (page) => {
      (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (entryRow({ id: 8, title: 'Pizza', ...ISO_FELDER, category, subcategory })) });
      const panel = await page.dialog();
      assert.deepEqual([feldWert(panel, 'bm-category'), feldWert(panel, 'bm-subcategory')], [category, subcategory], 'Bearbeiten zeigt den Bestand, nicht die erste Unterkategorie');
    });
  }
});

test('Ohne Unterkategorien gibt es keine Pflicht: die Einnahme geht mit einem POST raus; eine fremde Unterkategorie faellt auf den Platzhalter', async () => {
  const category = String(META.incomeCategories[0].key);
  const meta = { ...META, subcategories: { ...META.subcategories, [category]: [] } };
  await withBudget({ entries: [], answers: { '/budget/meta': { data: meta } } }, async (page) => {
    const panel = await newEntry(page);
    await page.tap('#type-income');
    set(panel, 'bm-amount', '5');
    set(panel, 'bm-title', 'Flohmarkt');
    set(panel, 'bm-category', category);
    const sub = /** @type {any} */ (panel.querySelector('#bm-subcategory'));
    assert.deepEqual([sub.required, sub.options.length], [false, 0]);
    await page.tap('#bm-save');
    assert.deepEqual(page.fieldErrors, []);
    assert.equal(writes(page).length, 1, 'ein POST');
  });
  await withBudget({ entries: [] }, async (page) => {
    (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (entryRow({ id: 8, title: 'Pizza', ...ISO_FELDER, category: 'food', subcategory: 'gibt-es-nicht' })) });
    const panel = await page.dialog();
    assert.equal(feldWert(panel, 'bm-subcategory'), '', 'nicht die erste, sondern die offene Wahl');
    assert.equal(/** @type {any} */ (panel.querySelector('#bm-subcategory')).required, true);
  });
});

test('Darlehen bearbeiten: "Weitere Angaben" steht offen, sobald Titel, Notiz oder Konto gesetzt ist', async () => {
  for (const [what, over, want] of /** @type {Array<[string, Record<string, unknown>, boolean]>} */ ([
    ['nichts', {}, false], ['Titel', { title: 'Auto' }, true], ['Notiz', { notes: 'Rate am 3.' }, true], ['Konto', { account_id: 3 }, true],
  ])) {
    await withBudget({ ...mitDarlehen(), accounts: ZWEI_KONTEN }, async (page) => {
      (await import(`${seiten}/budget/dialogs/loan-save.ts`)).openLoanModal(/** @type {any} */ ({ ...DARLEHEN, title: '', notes: '', account_id: null, ...over }));
      const panel = await page.dialog();
      assert.equal(panel.querySelector('#lm-notes')?.closest('details')?.hasAttribute('open'), want, what);
    });
  }
});

test('Der Buchungstyp sagt beim Oeffnen an, was gilt; Bearbeiten bietet kein Darlehen', async () => {
  for (const [name, open, want] of /** @type {Array<[string, Record<string, unknown>, Record<string, string>]>} */ ([
    ['neu', { mode: 'create' }, { expense: 'true', income: 'false', loan: 'false' }],
    ['Darlehen', { mode: 'create', initialType: 'loan' }, { expense: 'false', income: 'false', loan: 'true' }],
    ['Einnahme', { mode: 'edit', entry: entryRow({ id: 8, title: 'Lohn', amount: 1200, category: 'Erwerbseinkommen' }) }, { expense: 'false', income: 'true' }],
  ])) {
    await withBudget({ entries: [] }, async (page) => {
      (await formular()).openBudgetModal(/** @type {any} */ (open));
      const panel = await page.dialog();
      const radios = [...panel.querySelectorAll('.budget-type-toggle [role="radio"]')];
      assert.deepEqual(Object.fromEntries(radios.map((r) => [r.getAttribute('data-tab-id'), r.getAttribute('aria-checked')])), want, name);
      assert.equal(panel.querySelector('.budget-type-toggle')?.getAttribute('aria-label'), 'budget.typeGroupLabel');
      assert.equal(/** @type {FakeEl} */ (panel.querySelector('#bm-loan-fields')).hidden, want.loan !== 'true');
    });
  }
});

test('Der Typwechsel haelt die Hoehe des Dialogs: er springt nicht zusammen', async () => {
  await withBudget({ entries: [], accounts: ZWEI_KONTEN }, async (page) => {
    const panel = /** @type {any} */ (await newEntry(page));
    let height = 612.4;
    panel.getBoundingClientRect = () => ({ height });
    await page.tap('#type-transfer');
    assert.equal(panel.style.minBlockSize, '612px');
    height = 500;
    await page.tap('#type-expense');
    assert.equal(panel.style.minBlockSize, '612px', 'ein kuerzerer Typ senkt sie nicht');
  });
});

test('Loeschen im Buchungsdialog nennt die Buchung', async () => {
  await withBudget({ entries: [] }, async (page) => {
    (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (entryRow({ id: 8, title: 'Brot', ...ISO_FELDER })) });
    const panel = await page.dialog();
    assert.equal(panel.querySelector('#bm-delete')?.getAttribute('aria-label'), 'budget.deleteLabel{"title":"Brot"}');
  });
});

test('Kontofarben: jeder Ton kommt aus einem Token und heisst mit seinem Namen, nie mit dem Hexcode', async () => {
  await withBudget({ entries: [], accounts: ZWEI_KONTEN }, async (page) => {
    const panel = await dialogVon('Konto')(page);
    const swatches = [...panel.querySelectorAll('.color-swatch')];
    assert.ok(swatches.length >= 6);
    for (const s of swatches) {
      assert.match(String(s.getAttribute('aria-label')), /^budget\.(color|accountColor)[A-Z]/);
      assert.doesNotMatch(`${s.getAttribute('data-color')}${s.getAttribute('style')}`, /#[0-9a-f]{3,8}/i);
    }
  });
});

test('"+ Kategorie" oeffnet einen vollwertigen Dialog: Escape bricht ab, Tab bleibt darin, Enter legt an, der Fokus kehrt zurueck', async () => {
  await withBudget({ entries: [], write: (/** @type {string} */ method, /** @type {string} */ path) => (path === '/budget/categories' ? { data: { key: 'food' } } : { data: {} }) }, async (page) => {
    const panel = await newEntry(page);
    const opener = /** @type {any} */ (panel.querySelector('#bm-add-category'));
    const open = async () => {
      opener.focus();
      await page.tap('#bm-add-category');
      const overlay = /** @type {any} */ (panel.querySelector('.budget-inline-modal'));
      assert.ok(overlay, 'das Overlay steht im Dialog');
      assert.equal(page.doc.activeElement?.id, 'budget-inline-name', 'der Fokus beginnt im Namen');
      return overlay;
    };
    const key = (/** @type {any} */ el, /** @type {string} */ name, more = {}) => {
      const ev = new PlainEvent('keydown', { key: name, target: el, bubbles: true, ...more });
      el.dispatchEvent(ev);
      return ev;
    };
    let overlay = await open();
    const box = overlay.querySelector('[role="dialog"]');
    assert.deepEqual([box?.getAttribute('aria-modal'), box?.getAttribute('aria-label')], ['true', 'budget.newCategoryTitle']);
    const stops = [...overlay.querySelectorAll('button, input')];
    stops.at(-1).focus();
    key(stops.at(-1), 'Tab');
    assert.ok(page.doc.activeElement === stops[0], 'Tab am Ende springt an den Anfang');
    key(stops[0], 'Tab', { shiftKey: true });
    assert.ok(page.doc.activeElement === stops.at(-1), 'Umschalt+Tab zurueck ans Ende');
    key(overlay.querySelector('#budget-inline-name'), 'Escape');
    await settle(20);
    assert.ok(!panel.querySelector('.budget-inline-modal'), 'Escape schliesst');
    assert.ok(page.doc.activeElement === opener, 'und gibt den Fokus zurueck');
    assert.deepEqual(writes(page), [], 'ohne etwas anzulegen');
    overlay = await open();
    const input = overlay.querySelector('#budget-inline-name');
    input.value = ' Hund ';
    key(input, 'Enter');
    await settle(40);
    assert.deepEqual(writes(page), [['POST', '/budget/categories', { name: 'Hund', type: 'expense' }]]);
    assert.equal(feldWert(panel, 'bm-category'), 'food', 'die neue Kategorie ist gewaehlt');
  });
});

test('Nach dem Neuaufbau kehrt der Fokus zurueck: Umbuchung speichern und loeschen, Buchung loeschen, Werkzeugmenue, Kontofilter', async () => {
  const g = /** @type {any} */ (globalThis);
  let back = 0;
  g.__refocusAfterRender = () => { back += 1; };
  try {
    for (const [name, options, open, selector] of /** @type {Array<[string, () => Record<string, unknown>, (page: Page) => Promise<unknown>, string]>} */ ([
      ['Umbuchung speichern', mitUmbuchung, umbuchungDialog, '#bt-save'],
      ['Umbuchung loeschen', mitUmbuchung, umbuchungDialog, '#bt-delete'],
      ['Buchung loeschen', () => ({}), async (page) => { (await formular()).openBudgetModal({ mode: 'edit', entry: page.state.entries[0] }); return page.dialog(); }, '#bm-delete'],
    ])) {
      await withBudget({ entries: [entryRow({ id: 8, title: 'Brot', amount: -3, date: '2026-10-03' })], accounts: ZWEI_KONTEN, ...options() }, async (page) => {
        await open(page);
        back = 0;
        await page.tap(selector);
        await settle(40);
        assert.equal(back, 1, name);
      });
    }
  } finally { delete g.__refocusAfterRender; }
  await withBudget({ entries: [entryRow({ id: 8, title: 'Brot', amount: -3, date: '2026-10-03', responsible_users: [{ id: 3, display_name: 'Clara' }] })], accounts: ZWEI_KONTEN }, async (page) => {
    for (const selector of ['[data-ledger-sort="amount"]', '[data-ledger-account="3"]', '#budget-group-responsible']) {
      page.menu('budget-list-tools-menu');
      await page.tap(selector);
      await settle(40);
      assert.match(String(/** @type {any} */ (page.doc.activeElement)?.className), /\bbudget-list-tools\b/, selector);
    }
    page.state.accountFilterId = 3;
    page.state.accountFilterFrom = 'accounts';
    await page.tap('#budget-clear-account-filter');
    assert.equal(page.state.activeTab, 'accounts');
    assert.equal(page.doc.activeElement?.id, 'budget-body', 'zurueck in die Konten');
  });
});

test('Der Konto-Dialog meldet Name und Startsaldo zugleich', async () => {
  await withBudget({ entries: [], accounts: ZWEI_KONTEN }, async (page) => {
    const panel = await dialogVon('Konto')(page);
    set(panel, 'am-balance', '1,2,3');
    await page.tap('#am-save');
    assert.deepEqual(page.fieldErrors.map((e) => e.field), ['am-name', 'am-balance']);
    assert.deepEqual(writes(page), []);
  });
});

// --------------------------------------------------------
// Bankdatei einlesen (#1000)
// --------------------------------------------------------

/** Eine Datei, deren Lesen der Test in der Hand hat. @param {string} title */
function csvFile(title) {
  /** @type {() => void} */
  let read = () => {};
  const bytes = new Promise((resolve) => {
    read = () => resolve(new TextEncoder().encode(`Date;Text;Amount\n2026-10-13;${title};-9,00\n2026-10-14;${title};-8,00\n`).buffer);
  });
  return { file: { size: 100, arrayBuffer: () => bytes }, read: () => read() };
}
/** Waehlt eine Datei im Import-Dialog. */
const choose = (/** @type {FakeEl} */ panel, /** @type {unknown} */ file) => {
  const input = /** @type {any} */ (panel.querySelector('#bi-file'));
  input.files = [file];
  input.dispatchEvent(event('change', input));
};
/** Oeffnet den Import, liest eine Datei und ordnet zu, was die Seite nie raet. */
async function importDialog(/** @type {Page} */ page) {
  page.menu('budget-list-tools-menu');
  await page.tap('#budget-import-csv');
  return page.dialog();
}
function mapColumns(/** @type {FakeEl} */ panel) {
  for (const [id, value] of [['bi-date', '0'], ['bi-dateFormat', 'iso'], ['bi-title', '1'], ['bi-amount', '2'], ['bi-decimal', ',']]) set(panel, id, value);
}
const MAPPINGS = { '/budget/import/mappings': { data: [] } };

test('#1000: gelesen gilt die zuletzt gewaehlte Datei, auch wenn die erste spaeter fertig wird', async () => {
  await withBudget({ entries: [], answers: MAPPINGS, write: () => ({ data: { imported: 2, skipped: [], failed: [] } }) }, async (page) => {
    const panel = await importDialog(page);
    const a = csvFile('Alt');
    const b = csvFile('Neu');
    choose(panel, a.file);
    choose(panel, b.file);
    b.read();
    await settle(20);
    a.read();
    await settle(20);
    mapColumns(panel);
    await page.tap('#bi-submit');
    const [, path, body] = writes(page)[0];
    assert.equal(path, '/budget/import');
    assert.deepEqual(body.rows.map((/** @type {any} */ r) => r.title), ['Neu', 'Neu']);
  });
});

test('#1000: eine Antwort nach dem Schliessen laesst den Dialog in Ruhe, der inzwischen offen ist, und sagt das Ergebnis', async () => {
  const g = /** @type {any} */ (globalThis);
  let snapshots = 0;
  let back = 0;
  g.__refreshDirtySnapshot = () => { snapshots += 1; };
  g.__refocusAfterRender = () => { back += 1; };
  try {
    for (const [name, other, fails] of /** @type {const} */ ([['offen', false, false], ['ersetzt', true, false], ['ersetzt, gescheitert', true, true]])) {
      snapshots = 0;
      back = 0;
      await withBudget({
        entries: [], answers: MAPPINGS,
        write: () => {
          if (other) g.__modalContextId = () => 'neue-buchung';
          if (fails) throw Object.assign(new Error('Server'), { status: 500 });
          return { data: { imported: 2, skipped: [], failed: [] } };
        },
      }, async (page) => {
        const panel = await importDialog(page);
        const { file, read } = csvFile('Brot');
        choose(panel, file);
        read();
        await settle(20);
        mapColumns(panel);
        await page.tap('#bi-submit');
        await settle(40);
        assert.deepEqual([snapshots, back], other ? [0, 0] : [1, 1], name);
        assert.equal(page.toasts.length, other ? 1 : 0, name);
        if (other && !fails) assert.match(String(page.toasts[0][0]), /^budget\.importResult/, name);
      });
      delete g.__modalContextId;
    }
  } finally {
    delete g.__refreshDirtySnapshot;
    delete g.__refocusAfterRender;
    delete g.__modalContextId;
  }
});
