/**
 * Tests: "Diese Serie endet am ..." neben dem Loeschen einer Serienbuchung (#1742).
 * Modul: public/pages/budget/ (openSeriesEndModal(), die echte Seite ueber test/budget-harness.js)
 *
 * Ausfuehren: npm run test:budget-series-end
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, accountRow, settle } from './budget-harness.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

/** Das Ereignis der Buehne (die Harness setzt es fuer die Dauer eines Falls). */
const event = (/** @type {string} */ type, /** @type {unknown} */ target) => new (/** @type {any} */ (globalThis).Event)(type, { target, bubbles: true });
/** Setzt ein Feld wie eine Eingabe (input und change). */
const set = (/** @type {FakeEl} */ panel, /** @type {string} */ id, /** @type {string} */ value) => {
  const el = /** @type {any} */ (panel.querySelector(`#${id}`));
  assert.ok(el, `Feld #${id} fehlt`);
  el.value = value;
  el.dispatchEvent(event('input', el));
  el.dispatchEvent(event('change', el));
};
/** Was die Seite geschrieben hat: [Methode, Pfad, Body]. */
const writes = (/** @type {Page} */ page) => /** @type {Array<[string, string, any]>} */ (page.bodies);
/** Oeffnet den Bearbeiten-Dialog einer Zeile ueber ihr Leseblatt. */
async function editRow(/** @type {Page} */ page, /** @type {number} */ id) {
  await page.tap(`#budget-list .budget-entry[data-id="${id}"] .budget-entry__title`);
  const edit = page.details.at(-1)?.actions?.find((/** @type {any} */ a) => a.id === 'budget-read-edit');
  assert.ok(edit, 'das Leseblatt traegt Bearbeiten');
  await edit.onClick({ close: () => {} });
  await settle(20);
  return page.dialog();
}

const KONTEN = [accountRow({ id: 3, name: 'Giro', entry_count: 1 })];
const SERIE = 5;
const VORKOMMEN = entryRow({ id: 51, title: 'Strom', amount: -60, category: 'housing', subcategory: 'utilities', date: '2026-10-07', recurrence_parent_id: SERIE, account_id: null });
const ANKER = entryRow({ id: SERIE, title: 'Strom', amount: -60, category: 'housing', subcategory: 'utilities', date: '2026-10-02', is_recurring: 1, account_id: 3 });


/** Tippt "Loeschen" an einer Serienbuchung an und waehlt "Serie endet am ..."; gibt den Enddialog zurueck. */
async function openSeriesEnd(/** @type {Page} */ page, /** @type {number} */ id) {
  void page.door.deleteEntry(id);
  await settle(20);
  assert.ok((await page.dialog()).querySelector('#rcs-end'), 'die Loeschfrage bietet das Ende an');
  await page.tap('#rcs-end');
  return page.dialog();
}
const field = (/** @type {FakeEl} */ panel) => /** @type {any} */ (panel.querySelector('#bm-end-date'));
const saveEnd = async (/** @type {Page} */ page) => { await page.tap('#se-save'); await settle(20); };
const ENDED = () => ({ data: { series: { end_date: '2026-10-07' } } });

test('#1742: aus einem Vorkommen heraus geht nur das Ende an die Serie, vorbelegt mit dem Tag der Buchung', async () => {
  await withBudget({ entries: [VORKOMMEN, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    const panel = await openSeriesEnd(page, 51);
    assert.equal(field(panel).getAttribute('value'), '2026-10-07');
    set(panel, 'bm-end-date', '2026-10-31');
    await saveEnd(page);
    assert.deepEqual(writes(page), [['PUT', '/budget/51/series', { end_date: '2026-10-31' }]]);
    assert.equal(page.toasts.at(-1)?.[0], 'budget.recurringSeriesSaved');
  });
});

test('#1742: eine vorverlegte Buchung ist mit ihrem Faelligkeitstag vorbelegt, sonst loescht der Server sie beim Speichern', async () => {
  // Der Server schneidet nach due_date (applySeriesEnd); mit dem 3. fiele die Buchung weg, die am 5. faellig ist.
  await withBudget({ entries: [{ ...VORKOMMEN, date: '2026-10-03', due_date: '2026-10-05' }, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    const panel = await openSeriesEnd(page, 51);
    assert.equal(field(panel).getAttribute('value'), '2026-10-05');
  });
});

test('#1742: ein gespeichertes Ende ist vorbelegt, ein geleertes Feld hebt es auf', async () => {
  await withBudget({ entries: [{ ...VORKOMMEN, series_end_date: '2027-12-31' }, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    const panel = await openSeriesEnd(page, 51);
    assert.equal(field(panel).getAttribute('value'), '2027-12-31');
    set(panel, 'bm-end-date', '');
    await saveEnd(page);
    assert.deepEqual(writes(page), [['PUT', '/budget/51/series', { end_date: null }]]);
  });
});

test('#1742: ein nicht lesbares Datum beendet nichts und hebt nichts auf', async () => {
  await withBudget({ entries: [VORKOMMEN, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    const panel = await openSeriesEnd(page, 51);
    set(panel, 'bm-end-date', '');
    const typed = page.doc.createElement('input');
    typed.className = 'ydp__input';
    typed.value = '31.11.2027';
    field(panel).append(typed);
    await saveEnd(page);
    assert.equal(writes(page).length, 0);
    assert.match(JSON.stringify(page.fieldErrors), /bm-end-date.*calendar\.invalidDate/);
  });
});

test('#1742: ist die Serie schon abgeschaltet, sagt die Seite es statt Erfolg zu melden', async () => {
  await withBudget({ entries: [VORKOMMEN], accounts: KONTEN, write: () => ({ data: { series: null } }) }, async (page) => {
    await openSeriesEnd(page, 51);
    await saveEnd(page);
    assert.equal(page.toasts.at(-1)?.[0], 'budget.recurringEndNotRunning');
  });
});

test('#1742: die Loeschfrage bietet das Ende nur an Serien an, nicht beim Speichern und nicht an Umbuchungen', async () => {
  const transfer = { ...VORKOMMEN, id: 52, transfer_entry_id: 53 };
  await withBudget({ entries: [VORKOMMEN, transfer, ANKER], accounts: KONTEN }, async (page) => {
    void page.door.deleteEntry(52);
    await settle(20);
    assert.equal((await page.dialog()).querySelector('#rcs-end'), null);
    const panel = await editRow(page, 51);
    set(panel, 'bm-title', 'Strom neu');
    await page.tap('#bm-save');
    assert.equal((await page.dialog()).querySelector('#rcs-end'), null);
  });
});

test('#1742: ein Ende vor dem Beginn weist der Server ab, und der Dialog meldet es am Feld', async () => {
  const refuse = () => { throw Object.assign(new Error('refused'), { status: 400, data: { reason: 'series_end_before_start' } }); };
  await withBudget({ entries: [VORKOMMEN, ANKER], accounts: KONTEN, write: refuse }, async (page) => {
    const panel = await openSeriesEnd(page, 51);
    set(panel, 'bm-end-date', '2020-01-01');
    await saveEnd(page);
    assert.match(JSON.stringify(page.fieldErrors), /bm-end-date.*calendar\.endBeforeStart/);
    assert.equal(page.toasts.length, 0);
  });
});

test('#3924: vorgeschlagen wird nie ein Tag vor dem Beginn der Serie', async () => {
  const moved = { ...ANKER, date: '2026-10-03', series_start_date: '2026-10-05' };
  await withBudget({ entries: [moved], accounts: KONTEN, write: ENDED }, async (page) => {
    const panel = await openSeriesEnd(page, moved.id);
    assert.equal(field(panel).getAttribute('value'), '2026-10-05');
  });
});

test('#3924: ein spaeterer Tag und ein gespeichertes Ende bleiben der Vorschlag', async () => {
  const later = { ...VORKOMMEN, series_start_date: '2026-01-31' };
  await withBudget({ entries: [later, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    assert.equal(field(await openSeriesEnd(page, 51)).getAttribute('value'), '2026-10-07');
  });
  await withBudget({ entries: [{ ...later, series_end_date: '2027-12-31' }, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    assert.equal(field(await openSeriesEnd(page, 51)).getAttribute('value'), '2027-12-31');
  });
});

test('#3924: wer einen frueheren Tag waehlt, liest am Feld, an welchem Tag die Serie beginnt', async () => {
  await withBudget({ entries: [{ ...VORKOMMEN, series_start_date: '2026-01-31' }, ANKER], accounts: KONTEN, write: ENDED }, async (page) => {
    const panel = await openSeriesEnd(page, 51);
    set(panel, 'bm-end-date', '2026-01-30');
    await saveEnd(page);
    assert.equal(writes(page).length, 0);
    assert.match(JSON.stringify(page.fieldErrors), /bm-end-date.*budget\.seriesEndBeforeStartDay/);
    set(panel, 'bm-end-date', '2026-01-31');
    await saveEnd(page);
    assert.deepEqual(writes(page), [['PUT', '/budget/51/series', { end_date: '2026-01-31' }]]);
  });
});
