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
import { withSchedule, shiftTypeRow, deferred, settle } from './schedule-harness.js';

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
/**
 * Oeffnet einen geteilten Dialog der Seite (`openDialog`, pages/schedule/shared.ts), wie Tagesblatt und "+" es tun.
 * @param {string} name
 * @param {...unknown} args
 */
async function open(name, ...args) {
  const { openDialog } = await import('../public/pages/schedule/shared.ts');
  openDialog(name, ...args);
  await settle(20);
}
/** @param {Record<string, unknown>[]} rows */
const extraGroup = async (rows) => (await import('../public/pages/schedule/day-sheet.ts')).extraGroups(/** @type {any} */ (rows), [{ id: 1, display_name: 'Admin' }])[0];
/** Die Schreibwege der Seite, ohne GET: [Methode, Pfad]. */
const writes = (/** @type {Page} */ page) => page.bodies.map(([method, path]) => `${method} ${path}`);

const extraRow = (/** @type {number} */ id, /** @type {string} */ date_key, over = {}) => ({
  id, user_id: 1, date_key, shift_type_id: 1, note: 'Bereitschaft', reminder_offset_minutes: null, field_values: {}, ...over,
});

// ------------------------------------------------------------------
// Bereiche: Urlaub/Krank (ein Bulk-Aufruf) und Zusatzschichten (Reihenfolge, Reste)
// ------------------------------------------------------------------

/** Urlaub/Krank vom 14. bis 16.10. eintragen, wie vom "+" aus. @param {Page} page */
async function enterAbsence(page) {
  await open('absence', { userId: 1, from: '2026-10-14' });
  const panel = /** @type {any} */ (await page.dialog());
  at(panel, '[data-panel="day"][data-date="2026-10-16"]').click();
  await settle(20);
  at(panel, '[data-panel="kind"][data-type-id=""]').click();
  at(panel, '[data-panel="submit"]').click();
  await settle(30);
  return panel;
}

test('ein fehlgeschlagenes Speichern eines Bereichs laesst das Blatt offen und loescht nichts', async () => {
  const write = () => { throw Object.assign(new Error('boom'), { status: 500 }); };
  await withSchedule({ types: [shiftTypeRow({ start_time: null, end_time: null })], width: 390, path: '/schedule/week', write }, async (page) => {
    await enterAbsence(page);
    assert.deepEqual(writes(page), ['PUT /schedule/overrides/bulk']);
    assert.equal(page.closed.length, 0, 'das Blatt bleibt mit der Eingabe offen');
    assert.equal(page.toasts.at(-1)?.[1], 'danger');
  });
});

test('ein zweiter Tipp auf Eintragen, waehrend der erste laeuft, schreibt nicht noch einmal', async () => {
  const slow = deferred();
  await withSchedule({ types: [shiftTypeRow({ start_time: null, end_time: null })], width: 390, path: '/schedule/week', write: () => slow.promise }, async (page) => {
    const panel = await enterAbsence(page);
    at(panel, '[data-panel="submit"]').click();
    await settle(20);
    assert.deepEqual(writes(page), ['PUT /schedule/overrides/bulk']);
    slow.resolve({ data: {} });
    await settle(30);
  });
});

// Zusatzschichten haben kein ON CONFLICT: erst die neuen Zeilen anlegen, dann
// die alten loeschen. Ein Einzeltag nimmt den einfachen Weg, mehrere Tage /fill.
test('ein Zusatzschicht-Bereich legt zuerst neu an und loescht erst danach die alten Zeilen', async () => {
  const two = [extraRow(11, '2026-10-20'), extraRow(12, '2026-10-21')];
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week' }, async (page) => {
    await open('extra-edit', await extraGroup(two));
    const form = (await page.dialog()).querySelector('form');
    set(form, 'to', '2026-10-23');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/extras/fill', 'DELETE /schedule/extras/11', 'DELETE /schedule/extras/12']);
    assert.deepEqual(page.bodies[0][2], { user_id: 1, shift_type_id: 1, note: 'Bereitschaft', reminder_offset_minutes: null, field_values: {}, from: '2026-10-20', to: '2026-10-23' });
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week' }, async (page) => {
    await open('extra-edit', await extraGroup(two));
    const form = (await page.dialog()).querySelector('form');
    set(form, 'to', '2026-10-20');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/extras', 'DELETE /schedule/extras/11', 'DELETE /schedule/extras/12']);
    assert.equal(/** @type {any} */ (page.bodies[0][2]).date_key, '2026-10-20');
  });
  const write = (/** @type {string} */ method) => { if (method === 'POST') throw Object.assign(new Error('boom'), { status: 500 }); return { data: {} }; };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', write }, async (page) => {
    await open('extra-edit', await extraGroup(two));
    await submit((await page.dialog()).querySelector('form'));
    assert.deepEqual(writes(page), ['POST /schedule/extras/fill'], 'scheitert das Anlegen, bleibt das Alte stehen');
  });
});

// A value of a field that was taken off the shift type is not in the form, and the dialog writes new rows: it hands
// the stored values on, unless another shift type is chosen.
test('ein Zusatzschicht-Bereich nimmt die Werte abgenommener Felder mit, solange die Schichtart bleibt', async () => {
  const detached = { 7: 'Mathe' };
  const two = [extraRow(11, '2026-10-20', { detached_field_values: detached }), extraRow(12, '2026-10-21', { detached_field_values: detached })];
  for (const [type, expected] of /** @type {Array<[string, object | undefined]>} */ ([['1', detached], ['2', undefined]])) {
    await withSchedule({ types: [shiftTypeRow(), shiftTypeRow({ id: 2 })], path: '/schedule/week' }, async (page) => {
      await open('extra-edit', await extraGroup(two));
      const form = (await page.dialog()).querySelector('form');
      set(form, 'shift_type_id', type);
      await submit(form);
      assert.deepEqual(/** @type {any} */ (page.bodies[0][2]).detached_field_values, expected, `shift type ${type}`);
    });
  }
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
  await withSchedule({ types: [], path: '/schedule/setup', answers: hide(['school']) }, async (page) => {
    assert.deepEqual(quickstarts(page), ['work']);
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', answers: hide([]) }, async (page) => {
    assert.deepEqual(quickstarts(page), ['work'], 'school and university are plans, not sets of shift types');
    assert.ok(Boolean(page.container.querySelector('[data-action="setup-plans"]')), 'a line leads to the plans');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', answers: hide(['work', 'school', 'university']) }, async (page) => {
    assert.deepEqual(quickstarts(page), []);
    assert.equal(Boolean(page.container.querySelector('.schedule-quickstart-actions')), false, 'kein leerer Rahmen');
  });
});

// App-weite UX-Durchsicht 2026-09-12 + R20/R24: mit Schichtarten steht der
// Schnellstart als Zeile kleiner Zweitknoepfe UNTER der Liste, mit einem
// Etikett, das sagt, was sie tun - kein `.segmented` (einmalige Aktionen sind
// kein Umschalter), kein Platz im Kopf.
test('mit Schichtarten steht der Schnellstart als Knopfzeile mit Etikett unter der Liste', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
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
  await withSchedule({ types: [early], path: '/schedule/setup' }, async (page) => {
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
  for (const template of ['work']) {
    await withSchedule({ path: '/schedule/setup' }, async (page) => {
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
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', confirm }, async (page) => {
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
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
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
// Nachladen nach dem Schreiben, eigene Felder, Schichtart-Dialog
// ------------------------------------------------------------------

// ------------------------------------------------------------------
// Das Formular der Zusatzschicht
// ------------------------------------------------------------------

/** Was der Verwerfen-Vergleich des Modals sieht: dessen eigenes serializeForm (components/modal/dirty.ts), keine Kopie. @param {any} form */
const dirtySnapshot = async (form) => (await import('./modal-internals.js')).modalInternals.serializeForm(form);

// Eine Zusatzschicht nennt immer eine echte Schicht; "frei" gibt es nur im Tagesblatt.
test('das Formular der Zusatzschicht legt sie an und bietet kein "frei"', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week' }, async (page) => {
    await open('create', 'entry', { mode: 'add' });
    const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
    assert.equal(form.dataset.form, 'extra-create');
    assert.equal([...form.querySelectorAll('select[name="shift_type_id"] option')].some((o) => o.getAttribute('value') === ''), false);
    set(form, 'shift_type_id', '1');
    set(form, 'range_to', '2026-10-14');
    await submit(form);
    assert.deepEqual(writes(page), ['POST /schedule/extras']);
    assert.equal(/** @type {any} */ (page.bodies[0][2]).date_key, '2026-10-14');
    assert.equal(page.closed.length, 1);
  });
});

// Jeder Schreibweg laedt ueber reloadAfterWrite() nach - in Tag, Woche und Monat
// samt dem angezeigten Zeitraum, auf den Seiten hinter dem Menue nur die Stammdaten.
test('nach einem Schreiben laedt die Seite neu, in der Woche auch den Zeitraum', async () => {
  for (const [path, week] of /** @type {Array<[string, boolean]>} */ ([['/schedule/week', true], ['/schedule/setup', false]])) {
    await withSchedule({ types: [shiftTypeRow(), shiftTypeRow({ id: 2, name: 'Spaet', short_code: 'S' })], path }, async (page) => {
      const start = page.asked.length;
      if (path === '/schedule/setup') await page.tap('[data-action="delete-shift"]');
      else {
        await open('create', 'entry', { mode: 'add' });
        const form = /** @type {any} */ ((await page.dialog()).querySelector('form'));
        set(form, 'shift_type_id', '2');
        await submit(form);
      }
      const after = page.asked.slice(start);
      assert.ok(after.some((p) => /^(POST|DELETE) /.test(p)), `${path}: geschrieben`);
      assert.ok(after.includes('/schedule/shift-types'), `${path}: die Stammdaten werden neu geladen`);
      assert.equal(after.includes('/schedule/entries?from=2026-10-11&to=2026-10-18'), week, `${path}: Zeitraum ${week ? '' : 'nicht '}neu geladen`);
    });
  }
});

// Ein eigenes Feld anlegen schreibt es und laedt die Stammdaten neu
// (reloadAfterWrite, wie jeder Schreibweg).
test('ein eigenes Feld wird angelegt und die Seite laedt danach neu', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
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
  await withSchedule({ types: typed, path: '/schedule/setup', answers: fieldAnswers }, async (page) => {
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
  await withSchedule({ types: typed, path: '/schedule/setup', answers: fieldAnswers, write }, async (page) => {
    await page.tap('[data-action="edit-shift-type"]');
    const start = page.asked.length;
    await submit((await page.dialog()).querySelector('form'));
    assert.deepEqual(writes(page), ['PUT /schedule/shift-types/1', 'PUT /schedule/shift-types/1/fields']);
    assert.equal(page.closed.length, 0, 'der Dialog bleibt offen');
    assert.ok(page.toasts.some((args) => args[1] === 'danger'), 'eine Fehlermeldung');
    assert.ok(page.asked.slice(start).includes('/schedule/shift-types'), 'nach halbem Speichern laedt die Seite den Serverstand');
  });
  await withSchedule({ types: typed, path: '/schedule/setup', answers: fieldAnswers, write: () => { throw Object.assign(new Error('boom'), { status: 500 }); } }, async (page) => {
    await page.tap('[data-action="edit-shift-type"]');
    const start = page.asked.length;
    await submit((await page.dialog()).querySelector('form'));
    assert.ok(!page.asked.slice(start).includes('/schedule/shift-types'), 'nichts gespeichert: kein Nachladen');
  });
});

// ------------------------------------------------------------------
// Lesen, Leerzustaende, Vorlagen-Auswahl
// ------------------------------------------------------------------

// S-17: einen Eintrag ansehen ist Lesen - auch ein Mitglied mit Leserecht
// oeffnet das Tagesblatt, ohne Verwerfen-Rueckfrage (es gibt nichts zu verwerfen).
test('ein Tag in der Woche oeffnet sein Tagesblatt auch mit Leserecht, ohne Schreibwege', async () => {
  const entry = { date_key: '2026-10-14', user_id: 1, source: 'extra', extra_id: 3, shift_type_id: 1, shift_type: shiftTypeRow(), field_values: {} };
  for (const access of /** @type {Array<'read' | 'write'>} */ (['read', 'write'])) {
    await withSchedule({ access, width: 390, types: [shiftTypeRow()], path: '/schedule/week', answers: { '/schedule/entries': { data: { entries: [entry], warnings: [] } } } }, async (page) => {
      await page.tap('[data-action="sv-open"][data-date="2026-10-14"]');
      assert.deepEqual(page.opened.map((o) => [o.size, o.dirtyGuard]), [['sm', false]], `${access}: das Blatt oeffnet`);
      const panel = await page.dialog();
      at(panel, '.day-sheet');
      assert.equal(Boolean(panel.querySelector('[data-panel="change"]')), access === 'write', `${access}: Aktionen nur mit Schreibrecht`);
      assert.equal(Boolean(panel.querySelector('[data-panel="extra-delete"]')), access === 'write', `${access}: auch an der Zusatzschicht`);
      assert.deepEqual(writes(page), []);
    });
  }
});

// S-07: ohne Schichtart fuehrt jeder Reiter ausser Einrichten in EINEN
// Leerzustand zu den Schichtarten.
test('ohne Schichtart verweisen Tag, Woche, Monat und Auswertung zuerst auf die Schichtarten', async () => {
  for (const path of ['/schedule/day', '/schedule/week', '/schedule/month', '/schedule/statistics']) {
    await withSchedule({ types: [], path }, async (page) => {
      const needs = [...page.container.querySelectorAll('.empty-state [data-action="go-to-shift-types"]')];
      assert.equal(needs.length, 1, `${path}: ein Weg zu den Schichtarten`);
      /** @type {any} */ (needs[0]).click();
      await settle(20);
      assert.equal(page.navigated.at(-1), '/schedule/setup');
    });
  }
});

// S-22: die Vorlagen-Auswahl im Schichtart-Dialog gruppiert nach Vorlage,
// achtet dieselbe Haushaltseinstellung wie der Schnellstart, und Klausur steht
// mit Urlaub und Krank einmal in der gemeinsamen Gruppe statt doppelt.
test('die Vorlagen-Auswahl gruppiert nach Vorlage und achtet die ausgeblendeten Vorlagen', async () => {
  /** @param {string[]} hidden */
  const groupsOf = async (hidden) => {
    /** @type {Array<[string, string[]]>} */
    let result = [];
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup', answers: { '/preferences': { data: { schedule_hidden_templates: hidden } } } }, async (page) => {
      await page.tap('#schedule-fab');
      const select = (await page.dialog()).querySelector('select[name="shift_preset"]');
      assert.ok(select, 'die Vorlagen-Auswahl');
      result = [...select.querySelectorAll('optgroup')].map((g) => [g.getAttribute('label') ?? '', [...g.querySelectorAll('option')].map((o) => o.value)]);
    });
    return result;
  };
  const all = await groupsOf([]);
  assert.deepEqual(all, [['schedule.templateWork', ['early', 'late', 'night', 'day', 'fullDay']], ['schedule.presetShared', ['vacation', 'sick']]], 'no school or university set');
  assert.deepEqual((await groupsOf(['work'])).map(([label]) => label), ['schedule.presetShared'], 'ausgeblendet heisst auch hier ausgeblendet');
});

test('the dialog for a new shift type leads to the plans, as the page does', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async (page) => {
    await page.tap('#schedule-fab');
    const dialog = /** @type {any} */ (await page.dialog());
    assert.match(dialog.querySelector('[data-action="type-to-plans"]').textContent, /schedule\.setup\.toPlans/);
    await page.tap('[data-action="type-to-plans"]');
    await settle(30);
    assert.equal(page.navigated.at(-1), '/schedule/plans');
  });
});

// ------------------------------------------------------------------
// Zeitraum, Vorlagen anderer Sprache, Titel, fehlende Schichtart
// ------------------------------------------------------------------

// #1777: in jedem Dialog mit Von und Bis zieht ein spaeteres Von das Bis mit,
// statt einen verkehrten Zeitraum stehen zu lassen.
test('jeder Dialog mit Von und Bis zieht das Bis mit', async () => {
  // Das Anlegen nennt die Felder range_from/range_to, das Bearbeiten from/to.
  const openers = /** @type {Array<[string, () => Promise<void>, [string, string]]>} */ ([
    ['Zusatzschicht anlegen', () => open('create', 'entry', { mode: 'add' }), ['range_from', 'range_to']],
    ['Zusatzschicht bearbeiten', async () => open('extra-edit', await extraGroup([extraRow(11, '2026-10-20'), extraRow(12, '2026-10-21')])), ['from', 'to']],
  ]);
  for (const [label, opener, [fromName, toName]] of openers) {
    await withSchedule({ types: [shiftTypeRow()], path: '/schedule/week' }, async (page) => {
      await opener();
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
  await withSchedule({ path: '/schedule/setup' }, async (page) => {
    await page.tap('[data-action="quick-start-shifts"][data-template="work"]');
    early = page.bodies.map(([, , body]) => /** @type {any} */ (body)).find((b) => b.name === 'schedule.presets.early');
  });
  assert.ok(early, 'die Fruehschicht der Vorlage');
  const german = shiftTypeRow({ id: 9, name: 'Frühschicht', short_code: 'X', icon: early.icon, color: String(early.color).toLowerCase() });
  for (const [type, skipped] of /** @type {Array<[Record<string, unknown>, boolean]>} */ ([[german, true], [{ ...german, icon: 'briefcase' }, false]])) {
    await withSchedule({ types: [type], path: '/schedule/setup' }, async (page) => {
      await page.tap('[data-action="quick-start-shifts"][data-template="work"]');
      const names = page.bodies.map(([, , body]) => /** @type {any} */ (body).name);
      assert.equal(names.includes('schedule.presets.early'), !skipped, skipped ? 'gleiches Aussehen: vorhanden' : 'anderes Symbol: eine eigene Art, die Vorlage kommt dazu');
    });
  }
});

// R24 S12: eine Zusatzschicht braucht eine Schichtart. Fehlt jede, sperrt der
// Dialog den Knopf nicht, sondern meldet sich beim Absenden am Hinweis: der
// wird zur Meldung und nimmt den Fokus, gesendet wird nichts. Ein freier Tag
// kommt aus dem Tagesblatt und braucht keine Schichtart.
test('eine Zusatzschicht ohne Schichtart meldet sich beim Absenden am Hinweis', async () => {
  await withSchedule({ types: [], path: '/schedule/week' }, async (page) => {
    await open('create', 'entry', { mode: 'add' });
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
