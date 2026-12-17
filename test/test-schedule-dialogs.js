/**
 * Modul: Die Dialoge des Schichtplans als Programm (Phase 4, Schichtplan PR 3b).
 * Zweck: Die echte Seite (test/schedule-harness.js) oeffnet ihre Dialoge, ein
 *        Fall fuellt sie aus und sendet ab. Gemessen wird, was geschrieben
 *        wird, in welcher Reihenfolge, was nachfragt und was offen bleibt -
 *        nicht, wie der Quelltext der Dialoge aussieht.
 * Ausfuehren: npm run test:schedule-dialogs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, shiftTypeRow, settle } from './schedule-harness.js';

/** @typedef {Awaited<ReturnType<typeof import('./schedule-harness.js').renderSchedule>>} Page */

/** Setzt ein Feld des Formulars wie eine Eingabe (input und change). */
function set(/** @type {any} */ form, /** @type {string} */ name, /** @type {string} */ value) {
  const el = form.querySelector(`[name="${name}"]`);
  assert.ok(el, `Feld ${name} fehlt`);
  el.value = value;
  for (const type of ['input', 'change']) el.dispatchEvent(new (/** @type {any} */ (globalThis).Event)(type, { bubbles: true }));
}
/**
 * Das erste Element unter `root`, das `selector` trifft - Pflicht.
 * @param {any} root
 * @param {string} selector
 * @returns {any}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(Boolean(el), `${selector} steht`);
  return el;
};
/** Sendet das Formular ab, wie Enter oder der Speichern-Knopf. */
async function submit(/** @type {any} */ form) {
  form.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('submit', { cancelable: true, bubbles: true }));
  await settle(30);
}
/** Die Schreibwege der Seite, ohne GET: [Methode, Pfad]. */
const writes = (/** @type {Page} */ page) => page.bodies.map(([method, path]) => `${method} ${path}`);

const extraRow = (/** @type {number} */ id, /** @type {string} */ date_key, over = {}) => ({
  id, user_id: 1, date_key, shift_type_id: 1, note: 'Bereitschaft', reminder_offset_minutes: null, field_values: {}, ...over,
});
const overrideRow = (/** @type {string} */ date_key, over = {}) => ({ user_id: 1, date_key, shift_type_id: 1, note: '', field_values: {}, ...over });
/** Zehn Tage Ausnahme ab dem 20.10. */
const overrideDays = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => overrideRow(`2026-10-${String(20 + i).padStart(2, '0')}`));

// ------------------------------------------------------------------
// Bereiche: Ausnahmen und Zusatzschichten (Rueckfrage, Reihenfolge, Reste)
// ------------------------------------------------------------------

// Ein verkuerzter Bereich fuellt die neue Spanne und loescht, was ausserhalb
// liegt. Gefragt wird ueber confirmOverModal (das Formular bleibt geparkt,
// confirmModal wuerde es schliessen), und zwar mit closeOnConfirm: false -
// sonst stuende ein Fehlschlag des POST ueber einem schon geschlossenen Dialog.
test('ein verkuerzter Ausnahme-Bereich fragt ueber dem Formular, fuellt die neue Spanne und loescht die Reste', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: { '/schedule/overrides': { data: overrideDays(10) } } }, async (page) => {
    assert.equal(page.container.querySelectorAll('[data-action="edit-override"]').length, 1, 'zehn gleiche Tage sind eine Zeile');
    await page.tap('[data-action="edit-override"]');
    const form = (await page.dialog()).querySelector('form');
    set(form, 'from', '2026-10-22');
    set(form, 'to', '2026-10-26');
    await submit(form);
    assert.deepEqual(page.asks.map((a) => [a.kind, a.opts.closeOnConfirm]), [['over', false]]);
    assert.deepEqual(writes(page), [
      'POST /schedule/overrides/fill',
      'DELETE /schedule/overrides?user_id=1&from=2026-10-20&to=2026-10-21',
      'DELETE /schedule/overrides?user_id=1&from=2026-10-27&to=2026-10-29',
    ]);
    assert.deepEqual(page.bodies[0][2], { user_id: 1, from: '2026-10-22', to: '2026-10-26', shift_type_id: 1, note: '', field_values: {} });
    assert.equal(page.closed.length, 1, 'erst der Erfolg schliesst');
  });
});

test('ein fehlgeschlagenes Speichern eines Ausnahme-Bereichs laesst den Dialog offen und loescht nichts', async () => {
  const write = (/** @type {string} */ method) => { if (method === 'POST') throw Object.assign(new Error('boom'), { status: 500 }); return { data: {} }; };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', write, answers: { '/schedule/overrides': { data: overrideDays(3) } } }, async (page) => {
    await page.tap('[data-action="edit-override"]');
    const form = (await page.dialog()).querySelector('form');
    set(form, 'to', '2026-10-21');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/overrides/fill']);
    assert.equal(page.closed.length, 0, 'der Dialog bleibt mit der Eingabe offen');
    assert.equal(page.toasts.at(-1)?.[1], 'danger');
  });
});

test('Loeschen eines Ausnahme-Bereichs fragt zuerst; abgelehnt bleibt alles stehen', async () => {
  for (const confirm of [true, false]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', confirm, answers: { '/schedule/overrides': { data: overrideDays(3) } } }, async (page) => {
      await page.tap('[data-action="delete-override-range"]');
      assert.deepEqual(page.asks.map((a) => [a.kind, a.opts.danger]), [['modal', true]]);
      assert.deepEqual(writes(page), confirm ? ['DELETE /schedule/overrides?user_id=1&from=2026-10-20&to=2026-10-22'] : []);
    });
  }
});

// Zusatzschichten haben kein ON CONFLICT: erst die neuen Zeilen anlegen, dann
// die alten loeschen. Ein Einzeltag nimmt den einfachen Weg, mehrere Tage /fill.
test('ein Zusatzschicht-Bereich legt zuerst neu an und loescht erst danach die alten Zeilen', async () => {
  const two = [extraRow(11, '2026-10-20'), extraRow(12, '2026-10-21')];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: { '/schedule/extras': { data: two } } }, async (page) => {
    assert.equal(page.container.querySelectorAll('[data-action="edit-extra-range"]').length, 1, 'zwei gleiche Tage sind eine Zeile');
    await page.tap('[data-action="edit-extra-range"]');
    const form = (await page.dialog()).querySelector('form');
    set(form, 'to', '2026-10-23');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/extras/fill', 'DELETE /schedule/extras/11', 'DELETE /schedule/extras/12']);
    assert.deepEqual(page.bodies[0][2], { user_id: 1, shift_type_id: 1, note: 'Bereitschaft', reminder_offset_minutes: null, field_values: {}, from: '2026-10-20', to: '2026-10-23' });
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: { '/schedule/extras': { data: two } } }, async (page) => {
    await page.tap('[data-action="edit-extra-range"]');
    const form = (await page.dialog()).querySelector('form');
    set(form, 'to', '2026-10-20');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/extras', 'DELETE /schedule/extras/11', 'DELETE /schedule/extras/12']);
    assert.equal(/** @type {any} */ (page.bodies[0][2]).date_key, '2026-10-20');
  });
  const write = (/** @type {string} */ method) => { if (method === 'POST') throw Object.assign(new Error('boom'), { status: 500 }); return { data: {} }; };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', write, answers: { '/schedule/extras': { data: two } } }, async (page) => {
    await page.tap('[data-action="edit-extra-range"]');
    await submit((await page.dialog()).querySelector('form'));
    assert.deepEqual(writes(page), ['POST /schedule/extras/fill'], 'scheitert das Anlegen, bleibt das Alte stehen');
  });
});

test('Zusatzschichten gruppieren nur gleiche Folgetage; Loeschen fragt und entfernt jede Zeile', async () => {
  const rows = [extraRow(11, '2026-10-20'), extraRow(12, '2026-10-21'), extraRow(13, '2026-10-22', { reminder_offset_minutes: 15 })];
  for (const confirm of [true, false]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', confirm, answers: { '/schedule/extras': { data: rows } } }, async (page) => {
      const ids = [...page.container.querySelectorAll('[data-action="delete-extra-range"]')].map((b) => b.dataset.ids);
      assert.deepEqual(ids, ['11,12', '13'], 'eine andere Erinnerung trennt die Reihe');
      assert.deepEqual([...page.container.querySelectorAll('[data-action]')].map((b) => b.dataset.action).filter((name) => /extra/.test(name) && !/range$|^open-create-extra$/.test(name)), [],
        'keine Einzelzeilen-Aktion neben der Gruppe (der alte edit-extra-Weg)');
      await page.tap('[data-action="delete-extra-range"]');
      assert.deepEqual(page.asks.map((a) => a.kind), ['modal']);
      assert.deepEqual(writes(page), confirm ? ['DELETE /schedule/extras/11', 'DELETE /schedule/extras/12'] : []);
    });
  }
});

// "Ersetzen" im Anlege-Dialog: ein Tag schreibt ohne Rueckfrage, mehrere Tage
// fragen ueber dem geparkten Formular (closeOnConfirm: false, Review zu #1099).
// Abgelehnt oder gescheitert bleibt das Formular offen.
test('Ersetzen ueber mehrere Tage fragt ueber dem geparkten Formular; ein Tag schreibt direkt', async () => {
  /** @param {Page} page @param {string} to */
  const replace = async (page, to) => {
    await page.tap('[data-action="open-create-override"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    assert.equal(form.querySelector('[name="mode"]').value, 'replace');
    set(form, 'shift_type_id', '1');
    set(form, 'range_to', to);
    await submit(form);
  };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async (page) => {
    await replace(page, '2026-10-14');
    assert.deepEqual(page.asks, [], 'ein Tag fragt nicht');
    assert.deepEqual(writes(page), ['PUT /schedule/overrides/2026-10-14']);
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async (page) => {
    await replace(page, '2026-10-16');
    assert.deepEqual(page.asks.map((a) => [a.kind, a.opts.closeOnConfirm]), [['over', false]]);
    assert.deepEqual(writes(page), ['POST /schedule/overrides/fill']);
    assert.deepEqual(page.bodies[0][2], { user_id: 1, from: '2026-10-14', to: '2026-10-16', shift_type_id: 1, note: '', field_values: {} });
    assert.equal(page.closed.length, 1);
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', confirm: false }, async (page) => {
    await replace(page, '2026-10-16');
    assert.deepEqual(writes(page), [], 'abgelehnt schreibt nichts');
    assert.equal(page.closed.length, 0, 'und das Formular bleibt');
  });
  const write = () => { throw Object.assign(new Error('boom'), { status: 500 }); };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', write }, async (page) => {
    await replace(page, '2026-10-16');
    assert.equal(page.closed.length, 0, 'ein gescheitertes Fuellen findet das Formular noch vor');
    assert.equal(page.toasts.at(-1)?.[1], 'danger');
  });
});

// ------------------------------------------------------------------
// Schichtarten: Schnellstart, Loeschen, Symbolwahl
// ------------------------------------------------------------------

/** Die Vorlagen-Knoepfe des Reiters, in Reihenfolge. @param {Page} page */
const quickstarts = (page) => [...page.container.querySelectorAll('[data-action="quick-start-shifts"]')].map((b) => b.dataset.template);

// Die Haushaltseinstellung blendet Vorlagen aus (schedule_hidden_templates):
// der Leerzustand und die Zeile unter der Liste zeigen nur die sichtbaren.
test('der Schnellstart bietet nur die Vorlagen, die der Haushalt nicht ausgeblendet hat', async () => {
  const hide = (/** @type {string[]} */ list) => ({ '/preferences': { data: { schedule_hidden_templates: list } } });
  await withSchedule({ types: [], path: '/schedule/shifts', answers: hide(['school']) }, async (page) => {
    assert.deepEqual(quickstarts(page), ['work', 'university']);
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', answers: hide([]) }, async (page) => {
    assert.deepEqual(quickstarts(page), ['work', 'school', 'university']);
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', answers: hide(['work', 'school', 'university']) }, async (page) => {
    assert.deepEqual(quickstarts(page), []);
    assert.equal(Boolean(page.container.querySelector('.schedule-quickstart-actions')), false, 'kein leerer Rahmen');
  });
});

// App-weite UX-Durchsicht 2026-09-12 + R20/R24: mit Schichtarten steht der
// Schnellstart als Zeile kleiner Zweitknoepfe UNTER der Liste, mit einem
// Etikett, das sagt, was sie tun - kein `.segmented` (einmalige Aktionen sind
// kein Umschalter), kein Platz im Kopf.
test('mit Schichtarten steht der Schnellstart als Knopfzeile mit Etikett unter der Liste', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts' }, async (page) => {
    const panel = at(page.container, '.schedule-library--shifts');
    const row = at(panel, '.schedule-quickstart-actions');
    assert.equal(Boolean(panel.querySelector('.segmented')), false, 'kein Umschalter');
    const buttons = [...row.querySelectorAll('[data-action="quick-start-shifts"]')];
    assert.ok(buttons.length > 0 && buttons.every((b) => b.matches('.btn.btn--secondary.btn--sm') && b.getAttribute('type') === 'button'));
    const label = at(row, '#schedule-quickstart-label');
    assert.match(label.textContent, /schedule\.quickStartShiftTypes/);
    const order = [...panel.querySelectorAll('[data-action="edit-shift-type"], .schedule-quickstart-actions')].map((el) => (el.matches('.schedule-quickstart-actions') ? 'quickstart' : 'row'));
    assert.deepEqual(order, ['row', 'quickstart'], 'die Vorlagen folgen der Liste');
  });
});

// Eine Vorlage legt nur an, was fehlt: eine zweite Vorlage ist nicht gesperrt,
// nur weil schon Schichtarten da sind, und Urlaub und Krank sind zeitlose
// Vorlagen (keine Uhrzeiten), wie eine Abwesenheit.
test('eine Vorlage legt an, was fehlt, ueberspringt Vorhandenes, und Urlaub und Krank tragen keine Uhrzeit', async () => {
  const early = shiftTypeRow({ id: 1, name: 'schedule.presets.early', short_code: 'X' });
  await withSchedule({ types: [early], path: '/schedule/shifts' }, async (page) => {
    await page.tap('[data-action="quick-start-shifts"][data-template="work"]');
    const posted = page.bodies.filter(([m, p]) => m === 'POST' && p === '/schedule/shift-types').map(([, , body]) => /** @type {any} */ (body));
    assert.ok(posted.length >= 3, 'eine Vorlage laeuft, obwohl schon eine Schichtart da ist');
    const names = posted.map((b) => b.name);
    assert.ok(!names.includes('schedule.presets.early'), 'die vorhandene Fruehschicht wird uebersprungen');
    for (const key of ['vacation', 'sick']) {
      const body = posted.find((b) => b.name === `schedule.presets.${key}`);
      assert.ok(body, `${key} gehoert zur Vorlage`);
      assert.deepEqual([body.start_time, body.end_time], [null, null], `${key} ist zeitlos`);
    }
    assert.equal(new Set(posted.map((b) => b.short_code)).size, posted.length, 'jede neue Schichtart hat ihr eigenes Kuerzel');
  });
});

test('Loeschen einer Schichtart fragt mit ihrem Namen und loescht erst nach dem Ja', async () => {
  for (const confirm of [true, false]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', confirm }, async (page) => {
      await page.tap('[data-action="delete-shift"]');
      assert.equal(page.asks.length, 1);
      assert.equal(page.asks[0].kind, 'modal');
      assert.equal(page.asks[0].opts.danger, true);
      assert.match(String(page.asks[0].opts.detail), /schedule\.deleteShiftTypeDetail.*Fruehdienst/);
      assert.deepEqual(writes(page), confirm ? ['DELETE /schedule/shift-types/1'] : []);
    });
  }
});

// Der Dialog haengt ausserhalb der Seite: die Delegation der Seite erreicht
// seinen Symbol-Knopf nicht, er braucht einen eigenen Hoerer. Ohne geladene
// Lucide-Liste meldet die geteilte Symbolwahl (components/icon-picker.js)
// sich als nicht verfuegbar - die Meldung belegt, dass der Knopf sie oeffnet.
test('der Symbol-Knopf im Anlegen- und im Bearbeiten-Dialog oeffnet die geteilte Symbolwahl', async () => {
  for (const open of ['#schedule-fab', '[data-action="edit-shift-type"]']) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts' }, async (page) => {
      await page.tap(open);
      const panel = await page.dialog();
      at(panel, 'form [name="icon"]');
      at(panel, '[data-action="pick-shift-icon"]').click();
      await settle(40);
      assert.deepEqual(page.toasts.map(([text]) => text), ['iconPicker.unavailable'], `${open}: der Knopf ruft die Symbolwahl`);
    });
  }
});
