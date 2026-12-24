/**
 * Tests: Gesundheit — Statuszeilen der Bereichsliste (#3501)
 * Zweck: Aus test-health-nav.js ausgezogen, damit beide Dateien unter
 *        max-lines bleiben. Deckt area-status.ts ab: die fuenf Abrufe
 *        (vitals, meds, cycle, labs, activity), die seit #3501 mit
 *        ?user_id=<eigene ID> fragen, statt - ohne Query - die eigenen
 *        Zeilen UND die careAwareClause()-geteilten einer anderen Person zu
 *        bekommen.
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs test/test-health-area-status.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

const { withHealth } = await import('./health-harness.js');

test('#3501: labs und activity fragen ihre Statuszeile mit ?user_id=<eigene ID> - immer, auch auf der Uebersicht', async () => {
  // Ohne user_id liefert careAwareClause() die eigenen Zeilen UND die geteilten
  // einer anderen Person. Der Pfad ohne Query steht fuer genau diese alte,
  // ungefragte Antwort: traegt die Statuszeile ihren Inhalt, fragt der Code
  // noch ohne user_id. labs/activity gehoeren nicht zu OVERVIEW_DERIVED, die
  // Uebersicht liefert sie also nie selbst - deshalb hier auf /health.
  await withHealth({ route: '/health', width: 1280, answers: {
    '/health/labs?user_id=1': { data: [] },
    '/health/labs': { data: [{ report_date: '2099-01-01', values: {} }] },
    '/health/activities?user_id=1': { data: [] },
    '/health/activities': { data: [{ id: 1, user_id: 2, type: 'run', performed_at: '2099-01-01T08:00' }] },
  } }, async ({ container, asked }) => {
    for (const path of ['/health/labs?user_id=1', '/health/activities?user_id=1']) {
      assert.ok(asked.includes(path), `${path} wird mit der eigenen user_id gefragt, gefragt: ${asked.join(', ')}`);
    }
    for (const id of ['labs', 'activity']) {
      assert.equal(/** @type {FakeEl} */ (container.querySelector(`[data-health-area-status="${id}"]`)).textContent, '', `${id}: keine geteilte Fremdeintragung statt der eigenen (leeren) Antwort`);
    }
  });
});

test('#3501: vitals/meds/cycle fragen ihre Statuszeile mit ?user_id=<eigene ID>, wenn der Bereich direkt geoeffnet wird (die Uebersicht hat noch nicht geladen)', async () => {
  // Kommt man direkt in einen Bereich, ohne zuvor die Uebersicht geladen zu
  // haben, liefert refreshAllAreaStatuses() die Zeile selbst (ueber
  // AREA_STATUS), statt sie von der (noch ungeladenen) Uebersicht zu
  // uebernehmen - genau der Fall aus #3501.
  for (const [area, ownPath, sharedPath, ownAnswer, sharedAnswer] of /** @type {const} */ ([
    ['vitals', '/health/vitals?user_id=1', '/health/vitals', { data: [] }, { data: [{ id: 1, user_id: 2, type: 'weight', value_num: 95, unit: 'kg', measured_at: '2099-01-01T08:00' }] }],
    ['meds', '/health/medications?user_id=1', '/health/medications', { data: [] }, { data: [{ id: 1, user_id: 2, name: 'Fremdolol', active: 1, prn: 0, schedules: [] }] }],
  ])) {
    await withHealth({ route: `/health/${area}`, width: 1280, answers: { [ownPath]: ownAnswer, [sharedPath]: sharedAnswer } }, async ({ container, asked }) => {
      assert.ok(asked.includes(ownPath), `${area}: ${ownPath} wird mit der eigenen user_id gefragt, gefragt: ${asked.join(', ')}`);
      assert.equal(/** @type {FakeEl} */ (container.querySelector(`[data-health-area-status="${area}"]`)).textContent, '', `${area}: keine geteilte Fremdeintragung statt der eigenen (leeren) Antwort`);
    });
  }
  await withHealth({ route: '/health/cycle', width: 1280, answers: {
    '/health/cycle/periods?user_id=1': { data: [] },
    '/health/cycle/logs?user_id=1': { data: [] },
    '/health/cycle/settings?user_id=1': { data: { enabled: 1 } },
    '/health/cycle/periods': { data: [{ id: 1, user_id: 2, start_date: '2099-01-01', end_date: null }] },
  } }, async ({ container, asked }) => {
    for (const path of ['/health/cycle/periods?user_id=1', '/health/cycle/logs?user_id=1']) {
      assert.ok(asked.includes(path), `${path} wird mit der eigenen user_id gefragt, gefragt: ${asked.join(', ')}`);
    }
    assert.equal(/** @type {FakeEl} */ (container.querySelector('[data-health-area-status="cycle"]')).textContent, '', 'cycle: keine geteilte Fremdeintragung statt der eigenen (leeren) Antwort');
  });
});
