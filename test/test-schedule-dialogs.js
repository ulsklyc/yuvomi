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
/** Hakt einen Schalter an oder ab. */
function check(/** @type {any} */ form, /** @type {string} */ name, on = true) {
  const el = form.querySelector(`[name="${name}"]`);
  assert.ok(el, `Schalter ${name} fehlt`);
  el.checked = on;
  el.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
}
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
    assert.deepEqual(page.bodies[0][2], { user_id: 1, from: '2026-10-22', to: '2026-10-26', entries: [{ shift_type_id: 1, start_time: null, end_time: null }], note: '', field_values: {} });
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

test('Adjust day pre-fills current entries, allows add/remove/retime, and saves entries or free day', async () => {
  const types = [
    shiftTypeRow({ id: 1, name: 'AM', short_code: 'AM', start_time: '09:00', end_time: '12:00' }),
    shiftTypeRow({ id: 2, name: 'PM', short_code: 'PM', start_time: '14:00', end_time: '18:00' }),
    shiftTypeRow({ id: 3, name: 'Vacation', short_code: 'V', start_time: null, end_time: null }),
  ];
  const entries = [
    { date_key: '2026-10-14', user_id: 1, source: 'pattern', pattern_id: 5, pattern_day_id: 101, shift_type_id: 1, shift_type: types[0], note: null, field_values: {} },
    { date_key: '2026-10-14', user_id: 1, source: 'pattern', pattern_id: 5, pattern_day_id: 102, shift_type_id: 2, shift_type: types[1], note: null, field_values: {} },
  ];
  await withSchedule({ types, path: '/schedule/overview', answers: { '/schedule/entries': { data: { entries, warnings: [] } } } }, async (page) => {
    await page.tap('[data-action="view-schedule-entry"]');
    const detail = await page.dialog();
    const adjustBtn = at(detail, '[data-action="adjust-day"]');
    adjustBtn.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('click', { bubbles: true }));
    await settle(30);
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    const rows = form.querySelectorAll('[data-override-entry-row]');
    assert.equal(rows.length, 2, 'pre-filled with both current pattern entries');

    // Change first row to Vacation 09:00-12:00.
    const firstSelect = rows[0].querySelector('[data-override-shift-type]');
    firstSelect.value = '3';
    firstSelect.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
    const firstStart = rows[0].querySelector('[data-override-start]');
    const firstEnd = rows[0].querySelector('[data-override-end]');
    firstStart.value = '09:00';
    firstEnd.value = '12:00';

    await submit(form);
    assert.deepEqual(page.asks, [], 'single-day adjust saves without range confirm dialog');
    assert.deepEqual(writes(page), ['POST /schedule/overrides/fill']);
    assert.deepEqual(page.bodies[0][2], {
      user_id: 1,
      from: '2026-10-14',
      to: '2026-10-14',
      entries: [
        { shift_type_id: 3, start_time: '09:00', end_time: '12:00' },
        { shift_type_id: 2, start_time: null, end_time: null },
      ],
      note: '',
      field_values: {},
    });
  });

  // Half-filled time blocks save with danger toast.
  await withSchedule({ types, path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [overrideRow('2026-10-20')] } } }, async (page) => {
    await page.tap('[data-action="edit-override"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    const startEl = at(form, '[data-override-start]');
    startEl.value = '10:00';
    await submit(form);
    assert.deepEqual(writes(page), [], 'half-filled time does not write');
    assert.equal(page.toasts.at(-1)?.[1], 'danger');
  });

  // Removing all entries saves an explicit free day (entries: []).
  await withSchedule({ types, path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [overrideRow('2026-10-20')] } } }, async (page) => {
    await page.tap('[data-action="edit-override"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    at(form, '[data-action="remove-override-entry-row"]').dispatchEvent(new (/** @type {any} */ (globalThis).Event)('click', { bubbles: true }));
    await settle(20);
    assert.equal(form.querySelectorAll('[data-override-entry-row]').length, 0);
    assert.equal(at(form, '[data-override-free-hint]').hidden, false);
    await submit(form);
    assert.deepEqual(page.bodies[0][2], {
      user_id: 1,
      from: '2026-10-20',
      to: '2026-10-20',
      entries: [],
      note: '',
      field_values: {},
    });
  });
});

test('another member\'s shift offers no Adjust day to a member who may not write it', async () => {
  const type = shiftTypeRow();
  const entries = [{ date_key: '2026-10-14', user_id: 1, source: 'pattern', pattern_id: 5, pattern_day_id: 101, shift_type_id: 1, shift_type: type, note: null, field_values: {} }];
  for (const [user, access, offered] of [[{ id: 1, role: 'member' }, 'write', true], [{ id: 2, role: 'member' }, 'write', false], [{ id: 1, role: 'member' }, 'read', false]]) {
    await withSchedule({ types: [type], user: /** @type {any} */ (user), access: /** @type {any} */ (access), path: '/schedule/overview' }, async (page) => {
      // Opened directly: the overview only draws the people chosen in its picker.
      const { openScheduleEntryDetailModal } = await import('../public/pages/schedule/entry-detail.ts');
      openScheduleEntryDetailModal(/** @type {any} */ (entries[0]));
      const detail = await page.dialog();
      assert.equal(Boolean(detail.querySelector('[data-action="adjust-day"]')), offered, `${/** @type {any} */ (user).id} ${access}`);
    });
  }
});

test('override edit syncs custom fields when the first entry changes type or is removed', async () => {
  const types = [
    shiftTypeRow({ id: 1, name: 'AM', fields: [{ id: 10, name: 'Room', position: 0, show_in_overlay: false }] }),
    shiftTypeRow({ id: 2, name: 'PM', fields: [] }),
  ];
  const ov = overrideRow('2026-10-20', { shift_type_id: 1, entries: [{ shift_type_id: 1, start_time: null, end_time: null }], field_values: { 10: 'Room 1' } });
  await withSchedule({ types, path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [ov] } } }, async (page) => {
    await page.tap('[data-action="edit-override"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    assert.ok(form.querySelector('[data-field-value="10"]'), 'custom field starts visible for first entry');
    const select = at(form, '[data-override-shift-type]');
    select.value = '2';
    select.dispatchEvent(new (/** @type {any} */ (globalThis).Event)('change', { bubbles: true }));
    await settle(20);
    assert.equal(form.querySelector('[data-field-value="10"]'), null, 'custom field disappears when first entry switches type');
    await submit(form);
    assert.deepEqual(/** @type {any} */ (page.bodies[0][2]).field_values, {});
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
    assert.deepEqual(page.bodies[0][2], { user_id: 1, from: '2026-10-14', to: '2026-10-16', entries: [{ shift_type_id: 1 }], note: '', field_values: {} });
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
    const start = page.asked.length;
    await page.tap('[data-action="quick-start-shifts"][data-template="work"]');
    assert.ok(page.asked.slice(start).includes('/schedule/shift-types'), 'der Schnellstart laedt danach neu');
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
  // Urlaub und Krank haengen an jeder Vorlage, ueberall ohne Uhrzeit.
  for (const template of ['work', 'school', 'university']) {
    await withSchedule({ path: '/schedule/shifts' }, async (page) => {
      await page.tap(`[data-action="quick-start-shifts"][data-template="${template}"]`);
      const posted = page.bodies.filter(([m, p]) => m === 'POST' && p === '/schedule/shift-types').map(([, , body]) => /** @type {any} */ (body));
      for (const key of ['vacation', 'sick']) {
        const body = posted.find((b) => b.name === `schedule.presets.${key}`);
        assert.ok(body, `${template}/${key} gehoert zur Vorlage`);
        assert.deepEqual([body.start_time, body.end_time], [null, null], `${template}/${key} ist zeitlos`);
      }
    });
  }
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
// Lucide-Liste meldet die geteilte Symbolwahl (components/icon-picker.ts)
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

// ------------------------------------------------------------------
// Planung: ein Anlege-Dialog mit drei Arten, Muster bearbeiten
// ------------------------------------------------------------------

const patternRow = (over = {}) => ({ id: 5, user_id: 1, name: 'Wechsel', cycle_length: 7, anchor_date: '2026-10-12', is_active: 1, valid_from: null, valid_until: null, ...over });
const patternAnswers = (/** @type {Record<string, unknown>[]} */ patterns) => ({
  '/schedule/patterns': { data: patterns },
  ...Object.fromEntries(patterns.map((p) => [`/schedule/patterns/${p.id}/days`, { data: [{ position: 0, shift_type_id: 1, field_values: {} }, { position: 5, shift_type_id: 1, field_values: {} }] }])),
});
/** Die Gruppen des Anlege-Dialogs: data-field -> 'an' | 'aus' (aus = hidden UND disabled). @param {any} form */
const groups = (form) => Object.fromEntries([...form.querySelectorAll('fieldset[data-field]')].map((fs) => [fs.dataset.field, fs.disabled && fs.hidden ? 'aus' : (!fs.disabled && !fs.hidden ? 'an' : 'halb')]));
/** Was der Verwerfen-Vergleich des Modals sieht: dessen eigenes serializeForm (components/modal/dirty.ts), keine Kopie. @param {any} form */
const dirtySnapshot = async (form) => (await import('./modal-internals.js')).modalInternals.serializeForm(form);

// Muster, Ausnahmen und Zusatzschichten sind EIN Reiter mit EINEM Anlege-Dialog
// in drei Arten. Jede nicht gewaehlte Gruppe ist verborgen UND gesperrt (nur
// verborgen schickte sie ihre Felder mit - der Fehler, der ausgeliefert war).
// Ersetzen bietet "frei" an, eine Zusatzschicht nennt immer eine echte Schicht.
test('die Planung legt Muster, Ausnahme und Zusatzschicht in einem Dialog an; nur die gewaehlte Art ist aktiv', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: { ...patternAnswers([patternRow()]), '/schedule/overrides': { data: [overrideRow('2026-10-20')] }, '/schedule/extras': { data: [extraRow(11, '2026-10-21')] } } }, async (page) => {
    const sections = ['patterns', 'overrides', 'extras'].map((name) => Boolean(page.container.querySelector(`.schedule-body .schedule-library--${name}`)));
    assert.deepEqual(sections, [true, true, true], 'drei Abschnitte in einem Reiter');
    assert.equal(page.container.querySelectorAll('[data-action="open-create-override"], [data-action="open-create-extra"]').length, 0,
      'mit Eintraegen traegt kein Abschnittskopf einen eigenen Anlege-Knopf (der FAB legt an)');
    await page.tap('#schedule-fab');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    assert.deepEqual([...form.querySelectorAll('[data-mode]')].map((b) => b.dataset.mode), ['pattern', 'replace', 'add']);
    assert.equal(form.querySelector('[name="mode"]').value, 'pattern');
    assert.deepEqual(groups(form), { 'mode-pattern': 'an', 'one-time-shared': 'aus', 'mode-replace': 'aus', 'mode-add': 'aus' });
    const before = await dirtySnapshot(form);
    form.querySelector('[data-mode="add"]').click();
    await settle(10);
    assert.equal(form.querySelector('[name="mode"]').value, 'add');
    assert.deepEqual(groups(form), { 'mode-pattern': 'aus', 'one-time-shared': 'an', 'mode-replace': 'aus', 'mode-add': 'an' });
    assert.equal(await dirtySnapshot(form), before, 'ein blosser Wechsel der Art ist keine ungespeicherte Eingabe (S-14)');
    const free = (/** @type {string} */ field) => [...form.querySelectorAll(`[data-field="${field}"] select[name="shift_type_id"] option`)].some((o) => o.getAttribute('value') === '');
    assert.deepEqual([free('mode-replace'), free('mode-add')], [true, false], 'frei nur beim Ersetzen');
    set(form, 'range_to', '2026-10-14');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/extras']);
    assert.equal(/** @type {any} */ (page.bodies[0][2]).date_key, '2026-10-14');
  });
  // Die Leerzustaende rufen denselben Dialog in ihrer Art, keinen eigenen.
  for (const [action, mode] of [['open-create-override', 'replace'], ['open-create-extra', 'add']]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async (page) => {
      await page.tap(`[data-action="${action}"]`);
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      assert.equal(form.dataset.form, 'pattern-create', `${action}: der gemeinsame Dialog`);
      assert.equal(form.querySelector('[name="mode"]').value, mode);
    });
  }
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async (page) => {
    await page.tap('#schedule-fab');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    set(form, 'name', 'Neu');
    check(form, 'is_active', false);
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/patterns']);
    assert.equal(/** @type {any} */ (page.bodies[0][2]).mode, 'pattern');
  });
});

// S-05: ein neues AKTIVES Muster und ein wieder eingeschaltetes fragen, bevor
// sie ein aktives Muster derselben Person still ueberstimmen - ueber dem
// geparkten Dialog, und ein gescheitertes Speichern findet ihn noch vor.
test('ein aktives Muster, das ein anderes ueberstimmt, fragt beim Anlegen und beim Einschalten ueber dem Dialog', async () => {
  const active = patternRow({ id: 5, is_active: 1 });
  for (const confirm of [true, false]) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', confirm, answers: patternAnswers([active]) }, async (page) => {
      await page.tap('#schedule-fab');
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      set(form, 'name', 'Zweites');
      check(form, 'is_active', true);
      await submit(form);
      assert.deepEqual(page.asks.map((a) => [a.kind, a.opts.closeOnConfirm]), [['over', false]]);
      assert.deepEqual(writes(page), confirm ? ['POST /schedule/patterns'] : []);
      assert.equal(page.closed.length, confirm ? 1 : 0);
    });
  }
  const off = patternRow({ id: 6, name: 'Pause', is_active: 0 });
  for (const [turnOn, expectAsk] of /** @type {Array<[boolean, boolean]>} */ ([[true, true], [false, false]])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', confirm: false, answers: patternAnswers([active, off]) }, async (page) => {
      const edit = /** @type {any} */ ([...page.container.querySelectorAll('[data-action="edit-pattern"]')].find((b) => b.dataset.id === '6'));
      assert.ok(Boolean(edit), 'das ausgeschaltete Muster hat einen Bearbeiten-Eintrag');
      edit.click();
      await settle(20);
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      check(form, 'is_active', turnOn);
      await submit(form);
      assert.deepEqual(page.asks.map((a) => [a.kind, a.opts.closeOnConfirm]), expectAsk ? [['over', false]] : [], turnOn ? 'aus -> an fragt' : 'bleibt aus: keine Frage');
      if (expectAsk) assert.deepEqual(writes(page), [], 'abgelehnt schreibt nichts');
    });
  }
  // Zwei schon aktive Muster derselben Person: das Speichern eines davon ist
  // kein Wechsel aus -> an und fragt nicht, obwohl sie sich ueberschneiden.
  const alsoActive = patternRow({ id: 6, name: 'Pause', is_active: 1 });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: patternAnswers([active, alsoActive]) }, async (page) => {
    const edit = /** @type {any} */ ([...page.container.querySelectorAll('[data-action="edit-pattern"]')].find((b) => b.dataset.id === '6'));
    edit.click();
    await settle(20);
    await submit((await page.dialog()).querySelector('form'));
    assert.deepEqual(page.asks, [], 'ein schon aktives Muster speichern fragt nicht (nur der Wechsel aus -> an)');
    assert.ok(writes(page).includes('PUT /schedule/patterns/6'));
  });
});

// Die Zykluslaenge wird gegen die Tage IM DIALOG geprueft, bevor irgendetwas
// geschrieben wird: die Meldung steht am Feld, nicht als Toast. Getippt blendet
// der Editor ueberzaehlige Tage aus (sie zaehlen dann nicht mit).
test('eine zu kurze Zykluslaenge meldet sich am Feld und schreibt nichts; getippt zaehlen ausgeblendete Tage nicht', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: patternAnswers([patternRow()]) }, async (page) => {
    await page.tap('[data-action="edit-pattern"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    form.querySelector('[name="cycle_length"]').value = '3';
    await submit(form);
    // Die volle Meldung: ausgeschlossen ist nur der belegte Tag 6 (Position 5);
    // die freien Tage 4, 5 und 7 zaehlen nicht.
    assert.deepEqual(page.fieldErrors.map((e) => e.message), ['schedule.cycleLengthTooShort{"from":6,"to":6}']);
    assert.deepEqual(writes(page), [], 'vor der Pruefung kein PUT');
    assert.equal(page.toasts.length, 0, 'kein Toast');
  });
  // Reichen nur freie Tage ueber die neue Laenge, ist das kein Konflikt: der Plan wird geschrieben.
  const onlyFirstTyped = { ...patternAnswers([patternRow()]), '/schedule/patterns/5/days': { data: [{ position: 0, shift_type_id: 1, field_values: {} }] } };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: onlyFirstTyped }, async (page) => {
    await page.tap('[data-action="edit-pattern"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    form.querySelector('[name="cycle_length"]').value = '3';
    await submit(form);
    assert.deepEqual(page.fieldErrors, [], 'freie Tage jenseits der Laenge melden nichts');
    assert.ok(writes(page).includes('PUT /schedule/patterns/5'), 'der Plan wird geschrieben');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: patternAnswers([patternRow()]) }, async (page) => {
    await page.tap('[data-action="edit-pattern"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    set(form, 'cycle_length', '3');
    await submit(form);
    assert.deepEqual(page.fieldErrors, []);
    const daysPut = page.bodies.find(([m, p]) => m === 'PUT' && p === '/schedule/patterns/5/days');
    assert.ok(daysPut, 'die Tage werden geschrieben');
    assert.deepEqual(/** @type {any} */ (daysPut[2]).days.map((/** @type {any} */ d) => d.position), [0, 1, 2], 'Positionen zaehlen ab 0');
  });
});

// Jeder Schreibweg laedt ueber reloadAfterWrite() nach - auf der Uebersicht
// samt der angezeigten Woche, auf den anderen Reitern nur die Stammdaten.
test('nach einem Schreiben laedt die Seite neu, auf der Uebersicht auch die Woche', async () => {
  for (const [path, week] of /** @type {Array<[string, boolean]>} */ ([['/schedule/overview', true], ['/schedule/shifts', false]])) {
    await withSchedule({ types: [shiftTypeRow(), shiftTypeRow({ id: 2, name: 'Spaet', short_code: 'S' })], path }, async (page) => {
      const start = page.asked.length;
      if (path === '/schedule/shifts') await page.tap('[data-action="delete-shift"]');
      else {
        await page.tap('#schedule-fab');
        const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
        set(form, 'name', 'Neu');
        check(form, 'is_active', false);
        await submit(form);
      }
      const after = page.asked.slice(start);
      assert.ok(after.some((p) => !p.startsWith('GET') && /^(POST|DELETE) /.test(p)), `${path}: geschrieben`);
      assert.ok(after.includes('/schedule/shift-types'), `${path}: die Stammdaten werden neu geladen`);
      assert.equal(after.some((p) => /^\/schedule\/entries\?from=2026-10-1[12]&to=2026-10-1[78]$/.test(p)), week, `${path}: Woche ${week ? '' : 'nicht '}neu geladen`);
    });
  }
});

// Ein eigenes Feld anlegen schreibt es und laedt die Stammdaten neu
// (reloadAfterWrite, wie jeder Schreibweg).
test('ein eigenes Feld wird angelegt und die Seite laedt danach neu', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts' }, async (page) => {
    await page.tap('[data-action="open-create-custom-field"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    set(form, 'name', 'Station');
    const start = page.asked.length;
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/custom-fields']);
    assert.ok(page.asked.slice(start).includes('/schedule/shift-types'), 'danach laedt die Seite neu');
    assert.equal(page.closed.length, 1);
  });
});

// R17/E1: Schichtarten und Plaene sind Zeilen ohne eingebettetes Formular;
// bearbeitet wird im Dialog mit EINEM Speichern, das beide Haelften schreibt.
// Scheitert die zweite Haelfte, ist die erste schon gespeichert: die Seite
// laedt den Serverstand nach, statt den alten zu zeigen (Review von #1767).
test('eine Schichtart ist eine Zeile; ihr Dialog speichert Art und Felder mit einem Knopf, halb gespeichert laedt nach', async () => {
  const typed = [shiftTypeRow({ fields: [] })];
  // Der Feld-Editor steht nur im Dialog, wenn der Haushalt eigene Felder hat.
  const fieldAnswers = { '/schedule/custom-fields': { data: [{ id: 4, name: 'Station', type: 'text' }] } };
  /** @param {any} form */
  const submits = (form) => form.closest('.modal-panel').querySelectorAll('button[type="submit"]').length;
  await withSchedule({ types: typed, path: '/schedule/shifts', answers: fieldAnswers }, async (page) => {
    const rows = page.container.querySelectorAll('.list-row');
    assert.ok(rows.length >= 1);
    assert.equal(page.container.querySelectorAll('.schedule-body details, .schedule-body form, .schedule-body input, .schedule-body select').length, 0,
      'kein Akkordeon und kein Formular in der Liste (Scan)');
    await page.tap('[data-action="edit-shift-type"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    assert.ok(form.classList.contains('schedule-modal-form'), 'die Formularklasse des Anlege-Dialogs');
    assert.equal(submits(form), 1, 'genau ein Speichern');
    assert.equal(form.closest('.modal-panel').querySelectorAll('[data-action^="save-"]').length, 0, 'kein eigener Speichern-Knopf eines Teils (Scan)');
    const start = page.asked.length;
    await submit(form);
    assert.deepEqual(writes(page), ['PUT /schedule/shift-types/1', 'PUT /schedule/shift-types/1/fields'], 'erst die Art, dann ihre Felder');
    assert.equal(page.closed.length, 1);
    assert.ok(page.asked.slice(start).includes('/schedule/shift-types'), 'nach dem Speichern laedt die Seite neu');
  });
  const write = (/** @type {string} */ method, /** @type {string} */ path) => { if (method === 'PUT' && path.endsWith('/fields')) throw Object.assign(new Error('boom'), { status: 500 }); return { data: {} }; };
  await withSchedule({ types: typed, path: '/schedule/shifts', answers: fieldAnswers, write }, async (page) => {
    await page.tap('[data-action="edit-shift-type"]');
    const start = page.asked.length;
    await submit((await page.dialog()).querySelector('form'));
    assert.deepEqual(writes(page), ['PUT /schedule/shift-types/1', 'PUT /schedule/shift-types/1/fields']);
    assert.equal(page.closed.length, 0, 'der Dialog bleibt offen');
    assert.ok(page.toasts.some((args) => args[1] === 'danger'), 'eine Fehlermeldung');
    assert.ok(page.asked.slice(start).includes('/schedule/shift-types'), 'nach halbem Speichern laedt die Seite den Serverstand');
  });
  await withSchedule({ types: typed, path: '/schedule/shifts', answers: fieldAnswers, write: () => { throw Object.assign(new Error('boom'), { status: 500 }); } }, async (page) => {
    await page.tap('[data-action="edit-shift-type"]');
    const start = page.asked.length;
    await submit((await page.dialog()).querySelector('form'));
    assert.ok(!page.asked.slice(start).includes('/schedule/shift-types'), 'nichts gespeichert: kein Nachladen');
  });
});

test('#1773: each cycle day has one small plus that names its day, and the new row takes the focus', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: patternAnswers([patternRow()]) }, async (page) => {
    await page.tap('[data-action="edit-pattern"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    const plus = [...form.querySelectorAll('[data-action="add-pattern-day-row"]')];
    assert.deepEqual(plus.map((el) => el.getAttribute('aria-label')), Array.from({ length: 7 }, (_, i) => `schedule.addCycleDayShift{"day":${i + 1}}`));
    assert.ok(plus.every((el) => el.classList.contains('row-action') && !el.classList.contains('btn')), 'the row action of the app, no full button per day');
    const group = form.querySelector('[data-day-group="2"]');
    assert.equal(plus[2].parentElement, group.querySelector('[data-day-group-label]').parentElement, 'next to the name of its day');
    assert.equal(group.querySelector('select[data-day]').getAttribute('aria-labelledby'), group.querySelector('[data-day-group-label]').id, 'the field that takes the focus is named after its day');
    const before = group.querySelectorAll('[data-day-row]').length;
    plus[2].click();
    const rows = group.querySelectorAll('[data-day-row]');
    assert.equal(rows.length, before + 1);
    assert.equal(page.doc.activeElement, rows[rows.length - 1].querySelector('select[data-day]'));
  });
});

// Ein Plan ist ebenso eine Zeile; die Zyklustage sind ein Block seines
// Dialogs ohne eigenes Speichern. Getippt wird die Laenge bei jedem
// Tastendruck (7 -> "1" -> "14"): ueberzaehlige Tage werden verborgen, nie
// entfernt, sonst kamen sie leer zurueck und ueberschrieben die belegten. Der
// Server lehnt eine Laenge ab, die gespeicherte Tage ausschliesst: kuerzer
// schreibt erst die Tage, laenger erst den Plan.
test('ein Plan ist eine Zeile; sein Dialog haelt die Tage beim Tippen und schreibt in der Reihenfolge, die der Server annimmt', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: patternAnswers([patternRow()]) }, async (page) => {
    assert.ok(Boolean(page.container.querySelector('.row-carrier > .list-row.schedule-pattern-row')), 'die Plaene stehen in einem Zeilentraeger');
    assert.equal(page.container.querySelectorAll('.schedule-library--patterns details, .schedule-library--patterns form, .schedule-library--patterns select').length, 0);
    await page.tap('[data-action="edit-pattern"]');
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    assert.ok(form.classList.contains('schedule-modal-form'));
    assert.equal(form.closest('.modal-panel').querySelectorAll('button[type="submit"]').length, 1, 'die Tage haben kein eigenes Speichern');
    assert.equal(form.querySelectorAll('[data-day-group]').length, 7, 'eine Gruppe je Zyklustag');
    set(form, 'cycle_length', '1');
    set(form, 'cycle_length', '14');
    const day0 = form.querySelector('[data-day-group="0"] select[data-day]');
    const day5 = form.querySelector('[data-day-group="5"] select[data-day]');
    assert.deepEqual([day0.value, day5.value], ['1', '1'], 'die belegten Tage ueberleben das Tippen');
    assert.equal(form.querySelectorAll('[data-day-group]:not([hidden])').length, 14);
    set(form, 'cycle_length', '7');
    const start = page.asked.length;
    await submit(form);
    assert.deepEqual(writes(page), ['PUT /schedule/patterns/5', 'PUT /schedule/patterns/5/days'], 'gleich lang: erst der Plan');
    assert.ok(page.asked.slice(start).includes('/schedule/shift-types'), 'nach dem Speichern laedt die Seite neu');
  });
  for (const [length, order] of /** @type {Array<[string, string[]]>} */ ([
    ['6', ['PUT /schedule/patterns/5/days', 'PUT /schedule/patterns/5']],
    ['8', ['PUT /schedule/patterns/5', 'PUT /schedule/patterns/5/days']],
  ])) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers: patternAnswers([patternRow()]) }, async (page) => {
      await page.tap('[data-action="edit-pattern"]');
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      set(form, 'cycle_length', length);
      await submit(form);
      assert.deepEqual(writes(page), order, `7 -> ${length}`);
      const daysPut = page.bodies.find(([, p]) => p === '/schedule/patterns/5/days');
      assert.ok(daysPut, 'die Tage werden geschrieben');
      assert.equal(/** @type {any} */ (daysPut[2]).days.length, Number(length));
    });
  }
});

// ------------------------------------------------------------------
// Lesen, Leerzustaende, Vorlagen-Auswahl
// ------------------------------------------------------------------

// S-17: einen Eintrag ansehen ist Lesen - auch ein Mitglied mit Leserecht
// oeffnet sein Detail, ohne Verwerfen-Rueckfrage (es gibt nichts zu verwerfen).
test('ein Eintrag der Uebersicht oeffnet sein Detail auch mit Leserecht', async () => {
  const entry = { date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: 3, shift_type_id: 1 };
  for (const access of /** @type {Array<'read' | 'write'>} */ (['read', 'write'])) {
    await withSchedule({ access, types: [shiftTypeRow()], path: '/schedule/overview', answers: { '/schedule/entries': { data: { entries: [entry], warnings: [] } } } }, async (page) => {
      await page.tap('[data-action="view-schedule-entry"][data-schedule-key="2026-10-14:1:extra:3"]');
      assert.deepEqual(page.opened.map((o) => [o.title, o.size, o.dirtyGuard]), [['schedule.entryDetailTitle', 'sm', false]], `${access}: das Detail oeffnet`);
      const panel = await page.dialog();
      assert.match(panel.textContent, /schedule\.extraBadgeLabel/, `${access}: es zeigt die Herkunft`);
      assert.deepEqual(writes(page), []);
    });
  }
});

// S-07: ohne Schichtart und ohne alles andere fuehrt Uebersicht wie Planung
// EIN Leerzustand zu den Schichtarten. Gibt es schon einen freien Tag (eine
// Ausnahme ohne Schichtart), steht die Planung offen - dann nennt der leere
// Plan-Abschnitt den Hinweis, zuerst eine Schichtart anzulegen.
test('ohne Schichtart verweisen Uebersicht und Planung zuerst auf die Schichtarten', async () => {
  for (const path of ['/schedule/overview', '/schedule/patterns']) {
    await withSchedule({ types: [], path }, async (page) => {
      const needs = /** @type {any} */ (page.container.querySelector('.empty-state [data-action="go-to-shift-types"]'));
      assert.ok(Boolean(needs), `${path}: ein Weg zu den Schichtarten`);
      needs.click();
      await settle(20);
      assert.equal(page.navigated.at(-1), '/schedule/shifts');
    });
  }
  const freeDay = { ...overrideRow('2026-10-20'), shift_type_id: null };
  for (const [types, hint] of /** @type {Array<[Record<string, unknown>[], boolean]>} */ ([[[], true], [[shiftTypeRow()], false]])) {
    await withSchedule({ types, path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [freeDay] } } }, async (page) => {
      const empty = /** @type {any} */ (page.container.querySelector('.schedule-library--patterns .empty-state'));
      assert.ok(Boolean(empty), 'ohne Plan der Leerzustand');
      assert.equal(/schedule\.noShiftTypesHint/.test(empty.textContent), hint, hint ? 'ohne Schichtart der Hinweis' : 'mit Schichtart kein Hinweis');
      assert.equal(Boolean(page.container.querySelector('[data-action="go-to-shift-types"]')), false, 'kein zweiter Leerzustand');
    });
  }
});

// Konsolidierte Anlege-Wege: Ausnahme und Zusatzschicht haben im Abschnittskopf
// nur die Ueberschrift; anlegen geht ueber den FAB oder, nur leer, ueber die
// Aufforderung des Leerzustands.
test('die Anlege-Aufforderungen der Planung stehen nur im Leerzustand, der Kopf ist nur Ueberschrift', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async (page) => {
    for (const [section, action] of [['overrides', 'open-create-override'], ['extras', 'open-create-extra']]) {
      const node = /** @type {any} */ (page.container.querySelector(`.schedule-library--${section}`));
      assert.equal(node.firstElementChild?.tagName, 'H2', `${section}: zuerst die Ueberschrift`);
      assert.equal(node.firstElementChild.querySelectorAll('button, [data-action]').length, 0, `${section}: der Kopf traegt keinen Knopf (Scan)`);
      const ctas = node.querySelectorAll(`[data-action="${action}"]`);
      assert.equal(ctas.length, 1, `${section}: eine Aufforderung`);
      assert.ok(Boolean(ctas[0].closest('.empty-state')), `${section}: sie steht im Leerzustand`);
    }
  });
});

// S-22: die Vorlagen-Auswahl im Schichtart-Dialog gruppiert nach Vorlage,
// achtet dieselbe Haushaltseinstellung wie der Schnellstart, und Klausur steht
// mit Urlaub und Krank einmal in der gemeinsamen Gruppe statt doppelt.
test('die Vorlagen-Auswahl gruppiert nach Vorlage und achtet die ausgeblendeten Vorlagen', async () => {
  /** @param {string[]} hidden */
  const groupsOf = async (hidden) => {
    /** @type {Array<[string, string[]]>} */
    let result = [];
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts', answers: { '/preferences': { data: { schedule_hidden_templates: hidden } } } }, async (page) => {
      await page.tap('#schedule-fab');
      const select = (await page.dialog()).querySelector('select[name="shift_preset"]');
      assert.ok(select, 'die Vorlagen-Auswahl');
      result = [...select.querySelectorAll('optgroup')].map((g) => [g.getAttribute('label') ?? '', [...g.querySelectorAll('option')].map((o) => o.value)]);
    });
    return result;
  };
  const all = await groupsOf([]);
  assert.deepEqual(all.map(([label]) => label), ['schedule.templateWork', 'schedule.templateSchool', 'schedule.templateUniversity', 'schedule.presetShared']);
  const values = all.flatMap(([, options]) => options);
  assert.equal(values.filter((v) => v === 'exam').length, 1, 'Klausur einmal');
  assert.deepEqual(all.at(-1)?.[1], ['vacation', 'sick', 'exam']);
  assert.deepEqual((await groupsOf(['school', 'university'])).map(([label]) => label), ['schedule.templateWork', 'schedule.presetShared'], 'ausgeblendet heisst auch hier ausgeblendet');
});

// ------------------------------------------------------------------
// Zeitraum, Vorlagen anderer Sprache, Titel, fehlende Schichtart
// ------------------------------------------------------------------

// #1777: in jedem Dialog mit Von und Bis zieht ein spaeteres Von das Bis mit,
// statt einen verkehrten Zeitraum stehen zu lassen.
test('jeder Dialog mit Von und Bis zieht das Bis mit', async () => {
  // Der Anlege-Dialog nennt die Felder range_from/range_to, die Bearbeiten-Dialoge from/to.
  const openers = /** @type {Array<[string, string, Record<string, unknown>, [string, string]]>} */ ([
    ['Anlegen', '[data-action="open-create-override"]', {}, ['range_from', 'range_to']],
    ['Ausnahme bearbeiten', '[data-action="edit-override"]', { '/schedule/overrides': { data: overrideDays(3) } }, ['from', 'to']],
    ['Zusatzschicht bearbeiten', '[data-action="edit-extra-range"]', { '/schedule/extras': { data: [extraRow(11, '2026-10-20'), extraRow(12, '2026-10-21')] } }, ['from', 'to']],
  ]);
  for (const [label, opener, answers, [fromName, toName]] of openers) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns', answers }, async (page) => {
      await page.tap(opener);
      const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
      set(form, toName, '2026-10-22');
      set(form, fromName, '2026-10-27');
      assert.equal(form.querySelector(`[name="${toName}"]`).value, '2026-10-27', `${label}: Bis folgt`);
      set(form, fromName, '2026-10-24');
      assert.equal(form.querySelector(`[name="${toName}"]`).value, '2026-10-27', `${label}: ein frueheres Von laesst Bis stehen`);
    });
  }
});

// R20: eine Vorlage, die schon in einer anderen Sprache angelegt wurde (anderer
// Name, anderer Kurzcode, gleiches Symbol und gleiche Farbe), gilt als
// vorhanden - der Schnellstart legt sie nicht ein zweites Mal an.
test('der Schnellstart erkennt eine Vorlage aus einer anderen Sprache an Symbol und Farbe', async () => {
  /** @type {any} */
  let early = null;
  await withSchedule({ path: '/schedule/shifts' }, async (page) => {
    await page.tap('[data-action="quick-start-shifts"][data-template="work"]');
    early = page.bodies.map(([, , body]) => /** @type {any} */ (body)).find((b) => b.name === 'schedule.presets.early');
  });
  assert.ok(early, 'die Fruehschicht der Vorlage');
  const german = shiftTypeRow({ id: 9, name: 'Frühschicht', short_code: 'X', icon: early.icon, color: String(early.color).toLowerCase() });
  for (const [type, skipped] of /** @type {Array<[Record<string, unknown>, boolean]>} */ ([[german, true], [{ ...german, icon: 'briefcase' }, false]])) {
    await withSchedule({ types: [type], path: '/schedule/shifts' }, async (page) => {
      await page.tap('[data-action="quick-start-shifts"][data-template="work"]');
      const names = page.bodies.map(([, , body]) => /** @type {any} */ (body).name);
      assert.equal(names.includes('schedule.presets.early'), !skipped, skipped ? 'gleiches Aussehen: vorhanden' : 'anderes Symbol: eine eigene Art, die Vorlage kommt dazu');
    });
  }
});

// R24 P3-2: eine Ausnahme und eine Zusatzschicht heissen nach ihrer Schicht;
// Datum und Person stehen in der Meta, die Schicht dort nicht noch einmal.
test('Ausnahme und Zusatzschicht tragen die Schicht als Titel', async () => {
  const types = [
    shiftTypeRow({ id: 5, name: 'Urlaub', short_code: 'U', start_time: null, end_time: null }),
    shiftTypeRow({ id: 6, name: 'Bereitschaft', short_code: 'B', start_time: '18:00', end_time: '22:00' }),
  ];
  await withSchedule({ types, path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [overrideRow('2026-11-02', { id: 1, shift_type_id: 5 })] }, '/schedule/extras': { data: [extraRow(2, '2026-10-28', { shift_type_id: 6, note: null })] } } }, async (page) => {
    for (const [section, title, other] of [['overrides', 'U · Urlaub', /Urlaub/], ['extras', 'B · Bereitschaft', /Bereitschaft/]]) {
      const row = /** @type {any} */ (page.container.querySelector(`.schedule-library--${section} .list-row`));
      assert.ok(row, `${section}: eine Zeile`);
      assert.equal(row.querySelector('.list-row__name').textContent.trim(), title);
      const meta = row.querySelector('.list-row__meta').textContent.trim();
      assert.match(meta, /Admin$/, `${section}: die Person in der Meta`);
      assert.doesNotMatch(meta, /** @type {RegExp} */ (other), `${section}: die Schicht nicht doppelt`);
    }
  });
  await withSchedule({ types, path: '/schedule/shifts' }, async (page) => {
    assert.ok(page.container.querySelectorAll('.schedule-type-group__title').length > 0, 'Gruppenlabels');
    assert.equal(page.container.querySelectorAll('.schedule-type-group__title.u-meta').length, 0, 'das Gruppenlabel ist keine Meta-Zeile (Scan)');
  });
});

// R24 S12: eine Zusatzschicht braucht eine Schichtart. Fehlt jede, sperrt der
// Dialog den Knopf nicht, sondern meldet sich beim Absenden am Hinweis: der
// wird zur Meldung und nimmt den Fokus, gesendet wird nichts. Ersetzen kann
// frei sein und braucht keine Schichtart.
test('eine Zusatzschicht ohne Schichtart meldet sich beim Absenden am Hinweis', async () => {
  const freeDay = { ...overrideRow('2026-10-20'), shift_type_id: null };
  await withSchedule({ types: [], path: '/schedule/patterns', answers: { '/schedule/overrides': { data: [freeDay] } } }, async (page) => {
    await page.tap('[data-action="open-create-extra"]');
    const panel = await page.dialog();
    const form = /** @type {any} */ (panel.querySelector('form'));
    assert.equal([...panel.querySelectorAll('button[type="submit"]')].filter((b) => b.disabled).length, 0, 'kein gesperrter Knopf');
    const hint = form.querySelector('.schedule-no-types-hint');
    assert.ok(hint, 'der Hinweis steht im Dialog');
    assert.ok(/** @type {any} */ (globalThis).document.activeElement !== hint, 'vor dem Absenden liegt der Fokus nicht am Hinweis');
    assert.ok(!hint.classList.contains('form-hint--danger'), 'vor dem Absenden ist er Hinweis, keine Meldung');
    assert.equal(hint.getAttribute('role'), null, 'und noch kein alert');
    await submit(form);
    assert.deepEqual(writes(page), [], 'nichts gesendet');
    assert.ok(hint.classList.contains('form-hint--danger'), 'der Hinweis wird zur Meldung');
    assert.equal(hint.getAttribute('role'), 'alert');
    assert.ok(/** @type {any} */ (globalThis).document.activeElement === hint, 'und nimmt den Fokus');
    form.querySelector('[data-mode="replace"]').click();
    await settle(10);
    await submit(form);
    assert.ok(writes(page).length > 0, 'Ersetzen (frei) sendet ohne Schichtart');
  });
});

// Der Fake-DOM loest `form.elements` wie der Browser auf: ein Feld, das wie
// eine Array-Methode heisst, ist das Feld; length, item und namedItem bleiben
// die Glieder der Sammlung (Review 3b, gilt fuer jede Suite des Fake-DOM).
test('form.elements im Fake-DOM: Feldnamen vor Array-Methoden, die Glieder der Sammlung bleiben', async () => {
  const { FakeDocument } = await import('./fake-dom.js');
  const doc = new FakeDocument();
  doc.body.insertAdjacentHTML('beforeend', '<form><input name="values" value="a"><input name="find" value="b"><input name="length" value="c"><input id="extra" value="d"></form>');
  const elements = /** @type {any} */ (doc.querySelector('form')).elements;
  assert.equal(elements.values.value, 'a');
  assert.equal(elements.find.value, 'b');
  assert.equal(elements.length, 4, 'length ist die Zahl der Felder');
  assert.equal(elements.item(1).value, 'b');
  assert.equal(elements.namedItem('length').value, 'c');
  assert.equal(elements.extra.value, 'd', 'auch ueber die id');
  assert.equal(elements.nope, undefined);
  assert.equal(elements.filter, undefined, 'keine Array-Methoden, wie im Browser');
  assert.equal([...elements].length, 4, 'aber durchlaufbar');
});

// `type` und `name` sind gespiegelt: ohne sie laese serializeForm (modal.js)
// eine angehakte und eine leere Checkbox gleich, und kein Vergleich saehe den Wechsel.
test('type und name im Fake-DOM: gespiegelt, mit dem Standard des Browsers', async () => {
  const { FakeDocument } = await import('./fake-dom.js');
  const doc = new FakeDocument();
  doc.body.insertAdjacentHTML('beforeend', '<form><input><input type="checkbox" name="a"><button></button><button type="button"></button><select></select><select multiple></select><textarea></textarea></form><div></div>');
  const form = /** @type {any} */ (doc.querySelector('form'));
  assert.deepEqual([...form.children].map((n) => n.type), ['text', 'checkbox', 'submit', 'button', 'select-one', 'select-multiple', 'textarea']);
  assert.deepEqual([...form.children].slice(0, 2).map((n) => n.name), ['', 'a']);
  const div = /** @type {any} */ (doc.querySelector('div'));
  assert.deepEqual([div.type, div.name], [undefined, undefined]);
  const before = await dirtySnapshot(form);
  form.children[1].checked = true;
  assert.ok(await dirtySnapshot(form) !== before, 'der Verwerfen-Vergleich sieht den Haken');
});
