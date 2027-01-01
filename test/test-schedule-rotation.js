/**
 * Modul: Rotations-Editor und Eintragen-Dialog (Schichtplan)
 * Zweck: Verhalten statt Quelltext. Die reinen Teile (Vorlagen auf Schichtarten abbilden, Zyklusmodell,
 *        Malen, Zeilen fuer PUT /patterns/:id/days) laufen mit echten Eingaben; der Speichern-Weg laeuft
 *        gegen einen Api-Stub (Reihenfolge der Schreibvorgaenge, Rueckfrage bei Ueberlappung, kein
 *        Schreiben vor "Ja"); der Eintragen-Dialog beweist, wohin jede Wahl fuehrt.
 * Ausfuehren: npm run test:schedule-rotation
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const rotation = await import('../public/pages/schedule/rotation.ts');
const { __test } = await import('../public/pages/schedule/index.ts');
const editor = await import('../public/pages/schedule/rotation-editor.ts');
const add = await import('../public/pages/schedule/add-dialog.ts');

import { scheduleSource } from './schedule-source.js';
const scheduleSourceText = () => scheduleSource('shell');

const TYPES = [
  { id: 1, name: 'Frühschicht', short_code: 'F', color: '#0891B2', start_time: '06:00', end_time: '14:00', fields: [] },
  { id: 2, name: 'Spätschicht', short_code: 'S', color: '#D946EF', start_time: '14:00', end_time: '22:00', fields: [] },
  { id: 3, name: 'Nachtschicht', short_code: 'N', color: '#3B82F6', start_time: '22:00', end_time: '06:00', fields: [] },
  { id: 4, name: 'Büro', short_code: 'B', color: '#16A34A', start_time: '08:00', end_time: '17:00', fields: [{ id: 9, name: 'Raum' }] },
  { id: 5, name: 'Urlaub', short_code: 'U', color: '#78808C', start_time: null, end_time: null, fields: [] },
];

const templateIds = (/** @type {any} */ types) => rotation.availableTemplates(types).map((template) => template.id);

test('Vorlagen werden ueber Name und Tageszeit auf vorhandene Schichtarten abgebildet', () => {
  const three = rotation.resolveTemplate(/** @type {any} */ (rotation.ROTATION_TEMPLATES.find((item) => item.id === 'three-weeks')), TYPES);
  assert.equal(/** @type {any} */ (three).cycleLength, 21);
  // Woche 1 frueh (Mo-Fr), Woche 2 spaet, Woche 3 vier Tage Nacht, sonst frei.
  assert.deepEqual([0, 4, 7, 11, 14, 17].map((position) => /** @type {any} */ (three).cells.get(position)?.[0].shiftTypeId), [1, 1, 2, 2, 3, 3]);
  for (const position of [5, 6, 12, 13, 18, 19, 20]) assert.equal(/** @type {any} */ (three).cells.has(position), false, `Position ${position} ist frei`);
  const office = rotation.resolveTemplate(/** @type {any} */ (rotation.ROTATION_TEMPLATES.find((item) => item.id === 'office-week')), TYPES);
  assert.deepEqual([0, 4].map((position) => /** @type {any} */ (/** @type {any} */ (office).cells.get(position))[0].shiftTypeId), [4, 4], 'die Bueroschicht, ueber den Namen');
});

test('ohne Namenstreffer entscheidet die Tageszeit - und 24-h-Dienste dienen nie als Rolle', () => {
  const bare = [
    { id: 11, name: 'A', start_time: '05:30', end_time: '13:30' },
    { id: 12, name: 'B', start_time: '13:00', end_time: '21:00' },
    { id: 13, name: 'C', start_time: '21:30', end_time: '05:30' },
    { id: 14, name: 'D', start_time: '08:00', end_time: '08:00' },
  ];
  assert.equal(rotation.typeForRole('early', bare).id, 11);
  assert.equal(rotation.typeForRole('late', bare).id, 12);
  assert.equal(rotation.typeForRole('night', bare).id, 13);
  assert.equal(rotation.typeForRole('office', bare), null, 'ein 24-h-Dienst ist keine Buerowoche');
  assert.equal(rotation.typeForRole('early', [bare[3]]), null);
  assert.equal(rotation.typeForRole('night', [{ id: 15, name: 'Nachtdienst', start_time: '08:00', end_time: '08:00' }]), null, 'auch ein Namenstreffer: 24 h am Stueck ist keine Nachtschicht');
});

test('eine Vorlage, die sich nicht abbilden laesst, entfaellt - es entsteht nie eine Schichtart', () => {
  // Nur Frueh und Spaet: die Nachtrollen fehlen -> beide Rotationsvorlagen entfallen.
  const noNight = TYPES.filter((type) => type.id !== 3);
  assert.deepEqual(templateIds(noNight), ['office-week'], 'Rotationen entfallen, die Bueroschicht bleibt');
  assert.deepEqual(templateIds([]), []);
  const before = JSON.stringify(noNight);
  rotation.availableTemplates(noNight);
  assert.equal(JSON.stringify(noNight), before, 'die Schichtarten des Haushalts bleiben unberuehrt');
  assert.deepEqual(templateIds(TYPES), ['three-weeks', 'two-two-two', 'office-week'], 'ohne Schulschicht keine Schulwoche');
  assert.ok(templateIds([...TYPES, { id: 6, name: 'Schule', start_time: '08:00', end_time: '13:00' }]).includes('school-week'));
});

test('Malen: ersetzen, dazumalen (Stundenplan), frei machen', () => {
  const cells = new Map();
  rotation.paintCell(cells, 0, 1);
  assert.deepEqual(cells.get(0), [{ shiftTypeId: 1, fieldValues: {} }]);
  rotation.paintCell(cells, 0, 4, { add: true });
  assert.deepEqual(cells.get(0).map((/** @type {any} */ entry) => entry.shiftTypeId), [1, 4], 'zwei Eintraege an einem Tag');
  rotation.paintCell(cells, 0, 4, { add: true });
  assert.equal(cells.get(0).length, 2, 'dieselbe Schichtart wird nicht doppelt angelegt');
  rotation.paintCell(cells, 0, 2);
  assert.deepEqual(cells.get(0).map((/** @type {any} */ entry) => entry.shiftTypeId), [2], 'ohne Dazumalen ersetzt der Pinsel');
  cells.get(0)[0].fieldValues = { 9: 'A1' };
  rotation.paintCell(cells, 0, 2);
  assert.deepEqual(cells.get(0)[0].fieldValues, { 9: 'A1' }, 'dieselbe Schichtart nochmal malen behaelt die Feldwerte');
  rotation.paintCell(cells, 0, null);
  assert.deepEqual(cells.get(0), [], 'Frei leert den Tag');
});

test('Zyklusmodell: Zeilen fuer PUT /days - Mehrfacheintraege und Feldwerte laufen hin und zurueck', () => {
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES; // Feld 9 gehoert zu "Buero" (Id 4)
  const pattern = {
    cycle_length: 14,
    days: [
      { position: 0, shift_type_id: 1, field_values: {} },
      { position: 0, shift_type_id: 4, field_values: { 9: 'Raum 12' } },
      { position: 9, shift_type_id: 3, field_values: {} },
      { position: 3, shift_type_id: null, field_values: {} },
    ],
  };
  const cells = rotation.cellsFromPattern(/** @type {any} */ (pattern));
  assert.deepEqual(cells.get(0).map((/** @type {any} */ entry) => entry.shiftTypeId), [1, 4]);
  assert.equal(cells.has(3) && cells.get(3).length, 0, 'eine gespeicherte Freizeile ist ein freier Tag');
  assert.deepEqual(rotation.cellsToDays(cells, 14), [
    { position: 0, shift_type_id: 1, field_values: {} },
    { position: 0, shift_type_id: 4, field_values: { 9: 'Raum 12' } },
    { position: 9, shift_type_id: 3, field_values: {} },
  ]);
  // Schrumpfen schreibt nur, was in der Laenge liegt - die Zelle bleibt im Modell, wenn der Zyklus wieder waechst.
  assert.deepEqual(rotation.cellsToDays(cells, 7).map((row) => row.position), [0, 0]);
  assert.equal(rotation.cellsToDays(cells, 14).length, 3);
  state.types = typesBefore;
});

// Ein abgehaengtes Feld laesst seine Werte in der Rotation stehen; sie wuerden jeden Speichervorgang scheitern lassen.
test('cellsToDays schickt nur Feldwerte der Felder, die die Schichtart noch traegt', () => {
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  try {
    const cells = new Map([[0, [{ shiftTypeId: 4, fieldValues: { 9: 'R3', 77: 'stale' } }]]]);
    assert.deepEqual(rotation.cellsToDays(cells, 7), [{ position: 0, shift_type_id: 4, field_values: { 9: 'R3' } }]);
  } finally { state.types = typesBefore; }
});

// R3-m7: EIN Ort fuer "welche Rotation gilt an einem Tag" - bei Ueberschneidung gewinnt der juengste Beginn (Regel des Servers).
test('rotationOn: bei zwei gueltigen Plaenen gewinnt der mit dem juengeren Beginn; Monat und "Monat ausfuellen" fragen dieselbe Funktion', () => {
  const base = { user_id: 7, is_active: 1, anchor_date: '2026-11-30', cycle_length: 7, valid_until: null, days: [] };
  const patterns = [{ ...base, id: 1, valid_from: '2026-01-01' }, { ...base, id: 2, valid_from: '2026-11-01' }];
  assert.equal(/** @type {any} */ (rotation.rotationOn(7, '2026-12-01', /** @type {any} */ (patterns))).id, 2);
  assert.equal(/** @type {any} */ (rotation.rotationOn(7, '2026-06-01', /** @type {any} */ (patterns))).id, 1, 'vor dem Beginn des juengeren gilt der aeltere');
  assert.equal(rotation.rotationOn(7, '2025-01-01', /** @type {any} */ (patterns)), null);
});

// Stundenplan, Entscheidung 4: die Zieltage als Wochentags-Chips, bei mehreren Wochen nach Woche gruppiert, ohne den Quelltag.
test('Kopieren nach: Chips je Woche, der Quelltag fehlt, ein Zyklus ohne ganze Wochen zaehlt Tage', () => {
  const two = editor.copyPanelHtml('2026-11-30', 14, 8);
  assert.equal((two.match(/rotation-copy__week"/g) || []).length, 2, 'zwei Wochen, zwei Gruppen');
  assert.equal((two.match(/data-copy-target=/g) || []).length, 13, '14 Tage ohne den Quelltag');
  assert.doesNotMatch(two, /data-copy-target="8"/);
  assert.match(two, /rotation-copy__weekname">schedule\.rotation\.weekN\{&quot;n&quot;:2\}/);
  const one = editor.copyPanelHtml('2026-11-30', 7, 0);
  assert.doesNotMatch(one, /rotation-copy__weekname/, 'eine Woche braucht keine Wochenueberschrift');
  const days = editor.copyPanelHtml('2026-11-30', 8, 0);
  assert.match(days, /data-copy-target="1"><span>2<\/span>/, 'sonst Tagesnummern');
});

test('rotationTypeIdsOn: der gueltige aktive Plan nennt die Schichtarten seines Zyklustags, ein Stundenplan-Tag alle', () => {
  const patterns = [
    { id: 1, user_id: 7, is_active: 1, anchor_date: '2026-11-30', cycle_length: 7, valid_from: null, valid_until: null, days: [{ position: 0, shift_type_id: 1 }, { position: 1, shift_type_id: 4 }, { position: 1, shift_type_id: 5 }] },
    { id: 2, user_id: 7, is_active: 0, anchor_date: '2026-11-30', cycle_length: 7, days: [{ position: 0, shift_type_id: 9 }] },
  ];
  assert.deepEqual(rotation.rotationTypeIdsOn(7, '2026-12-07', /** @type {any} */ (patterns)), [1], 'Montag = Position 0; der inaktive Plan zaehlt nicht');
  assert.deepEqual(rotation.rotationTypeIdsOn(7, '2026-12-01', /** @type {any} */ (patterns)), [4, 5], 'beide Eintraege des Tages');
  assert.deepEqual(rotation.rotationTypeIdsOn(7, '2026-12-03', /** @type {any} */ (patterns)), [], 'ein freier Zyklustag');
  assert.deepEqual(rotation.rotationTypeIdsOn(8, '2026-12-07', /** @type {any} */ (patterns)), [], 'eine andere Person');
  assert.deepEqual(rotation.rotationTypeIdsOn(7, '2026-12-07', [/** @type {any} */ ({ ...patterns[0], valid_until: '2026-12-01' })]), [], 'ausserhalb der Gueltigkeit');
});

test('Wochenstunden je Zeile und Zyklusposition eines Datums', () => {
  const cells = new Map([[0, [{ shiftTypeId: 1 }]], [1, [{ shiftTypeId: 3 }]], [8, [{ shiftTypeId: 2 }, { shiftTypeId: 5 }]]]);
  assert.equal(rotation.cellsMinutes(/** @type {any} */ (cells), 0, 7, TYPES), 8 * 60 + 8 * 60, 'Frueh 8 h + Nacht 8 h');
  assert.equal(rotation.cellsMinutes(/** @type {any} */ (cells), 7, 14, TYPES), 8 * 60, 'Urlaub ohne Uhrzeit zaehlt keine Stunden');
  assert.equal(rotation.cyclePositionOf('2026-11-30', 21, '2026-11-30'), 0);
  assert.equal(rotation.cyclePositionOf('2026-11-30', 21, '2026-12-21'), 0, 'nach 21 Tagen wieder Position 0');
  assert.equal(rotation.cyclePositionOf('2026-11-30', 21, '2026-11-29'), 20, 'rueckwaerts vor dem Beginn');
});

// ---- Raster -------------------------------------------------------------------------------------

test('Raster: Wochen x Wochentage bei Vielfachen von 7, sonst ein Tagesstreifen', () => {
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  try {
    const ctx = editor.createContext({ userId: 7 });
    rotation.paintCell(ctx.cells, 0, 1);
    rotation.paintCell(ctx.cells, 0, 4, { add: true });
    // 2026-11-30 ist ein Montag.
    const weeks = editor.cycleHtml(ctx, '2026-11-30', 21);
    assert.match(weeks, /class="rotation-grid"/);
    assert.equal((weeks.match(/data-pos="/g) || []).length, 21, 'drei Wochen = 21 Zellen');
    assert.equal((weeks.match(/class="rotation-grid__row"/g) || []).length, 3);
    assert.equal((weeks.match(/data-week-hours="/g) || []).length, 3, 'Stunden je Zeile');
    assert.deepEqual([...weeks.matchAll(/<span>(calendar\.dayShort[A-Za-z]+)<\/span>/g)].map((m) => m[1]).slice(0, 2), ['calendar.dayShortMonday', 'calendar.dayShortTuesday'], 'die Spalten folgen dem Wochentag des Beginns');
    const strip = editor.cycleHtml(ctx, '2026-11-30', 10);
    assert.match(strip, /class="rotation-strip"/);
    assert.doesNotMatch(strip, /rotation-grid__row/);
    assert.equal((strip.match(/data-pos="/g) || []).length, 10, 'zehn Tage = zehn Zellen');
    // Ein Beginn am Mittwoch beginnt die Spalten am Mittwoch.
    assert.match(editor.cycleHtml(ctx, '2026-12-02', 14), /<span>calendar\.dayShortWednesday<\/span><span>calendar\.dayShortThursday<\/span>/);
    // Zwei Eintraege an einem Tag: gestapelte Kacheln, beide Namen am Knopf (Screenreader).
    const cell = /** @type {any} */ (editor.cycleHtml(ctx, '2026-11-30', 7).match(/<button type="button" class="rotation-cell[^"]*" data-pos="0"[^>]*>[\s\S]*?<\/button>/))[0];
    assert.match(cell, /rotation-cell__stack/);
    assert.match(cell, /aria-label="[^"]*Frühschicht, Büro"/);
    // Ein freier Tag ist ein benannter Knopf, kein leeres Feld.
    assert.match(editor.cycleHtml(ctx, '2026-11-30', 7), /data-pos="3"[^>]*aria-label="[^"]*schedule\.freeDay"/);
    // Stepper in Wochen, sonst Zahlenfeld in Tagen.
    assert.match(editor.lengthFieldHtml(14), /data-length-days hidden/);
    assert.doesNotMatch(editor.lengthFieldHtml(14), /data-length-weeks hidden/);
    assert.match(editor.lengthFieldHtml(10), /data-length-weeks hidden/);
    assert.match(editor.lengthFieldHtml(10), /name="cycle_length"[^>]*value="10"/);
  } finally { state.types = typesBefore; }
});

// ---- Auswaehlen statt Ueberschreiben, Wochentage, Ziehen, Leseansicht ---------------

const stacked = () => {
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true });
  const ctx = editor.createContext({ pattern: /** @type {any} */ ({ id: 5, user_id: 7, cycle_length: 7, days: [
    { position: 1, shift_type_id: 5, field_values: { 9: 'R12' } },
    { position: 1, shift_type_id: 4, field_values: { 9: 'R3' } },
  ] }) });
  return ctx;
};

test('ein Tipp auf einen Tag waehlt ihn nur aus - nichts wird ueberschrieben, solange kein Pinsel scharf ist', () => {
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  try {
    const ctx = stacked();
    const before = JSON.stringify(rotation.cellsToDays(ctx.cells, 7));
    assert.equal(ctx.painting, false, 'ein frisch geoeffneter Editor malt nicht');
    assert.equal(editor.activateCell(ctx, 1), false, 'kein Malen ohne scharfen Pinsel');
    assert.equal(ctx.selected, 1, 'der Tag ist gewaehlt (Tagesblatt)');
    assert.equal(ctx.focus, 1);
    assert.equal(JSON.stringify(rotation.cellsToDays(ctx.cells, 7)), before, 'beide Eintraege und ihre Feldwerte bleiben');
    // Auch ein Tipp auf einen anderen Tag und zurueck veraendert nichts.
    editor.activateCell(ctx, 3); editor.activateCell(ctx, 1);
    assert.equal(JSON.stringify(rotation.cellsToDays(ctx.cells, 7)), before);
    // Scharfer Pinsel: jetzt malt der Tipp.
    ctx.painting = true; ctx.brush = 1;
    assert.equal(editor.activateCell(ctx, 1), true);
    assert.deepEqual(/** @type {any} */ (ctx.cells.get(1)).map((/** @type {any} */ entry) => entry.shiftTypeId), [1], 'der Pinsel ersetzt');
    // Ohne Schreibrecht malt auch ein scharfer Pinsel nie.
    const readOnly = stacked(); readOnly.writable = false; readOnly.painting = true; readOnly.brush = 1;
    assert.equal(editor.activateCell(readOnly, 1), false);
    assert.equal(/** @type {any} */ (readOnly.cells.get(1)).length, 2);
    // Ausserhalb der Laenge: nichts.
    assert.equal(editor.activateCell(ctx, 9, 7), false);
  } finally { state.types = typesBefore; }
});

test('Wochentags-Vorlagen landen auf Mo-Fr, auch wenn der Zyklus am Sonntag oder Samstag beginnt', () => {
  const weekdayOf = (/** @type {any} */ anchor, /** @type {any} */ position) => new Date(`${anchor}T12:00:00`).getDay() + position;
  const office = rotation.resolveTemplate(/** @type {any} */ (rotation.ROTATION_TEMPLATES.find((item) => item.id === 'office-week')), TYPES);
  for (const [anchor, name] of [['2026-11-29', 'Sonntag'], ['2026-11-28', 'Samstag'], ['2026-12-02', 'Mittwoch'], ['2026-11-30', 'Montag']]) {
    const cells = rotation.rotateTemplateCells(/** @type {any} */ (office).cells, 7, new Date(`${anchor}T12:00:00`).getDay());
    const days = [...cells.keys()].map((position) => weekdayOf(anchor, position) % 7).sort();
    assert.deepEqual(days, [1, 2, 3, 4, 5], `${name}: Bueroschicht auf Mo-Fr`);
  }
  const three = rotation.resolveTemplate(/** @type {any} */ (rotation.ROTATION_TEMPLATES.find((item) => item.id === 'three-weeks')), TYPES);
  const sunday = rotation.rotateTemplateCells(/** @type {any} */ (three).cells, 21, 0);
  const earlyWeekdays = [...sunday].filter(([, entries]) => entries[0].shiftTypeId === 1).map(([position]) => (0 + position) % 7).sort();
  assert.deepEqual(earlyWeekdays, [1, 2, 3, 4, 5], 'die Fruehwoche liegt auf Mo-Fr');
  assert.equal(sunday.size, /** @type {any} */ (three).cells.size, 'beim Drehen geht keine Zelle verloren');
  // Welche Woche zuerst kommt: bei Sonntag- und Samstag-Beginn bleibt die Frueh-Woche die erste volle Woche.
  for (const weekday of [0, 6, 3]) {
    const rotated = rotation.rotateTemplateCells(/** @type {any} */ (three).cells, 21, weekday);
    const firstMonday = (((1 - weekday) % 7) + 7) % 7;
    assert.deepEqual([0, 1, 2, 3, 4].map((i) => rotated.get(firstMonday + i)?.[0].shiftTypeId), [1, 1, 1, 1, 1], `Beginn am Wochentag ${weekday}: Frueh zuerst`);
    assert.deepEqual([7, 8, 9, 10, 11].map((i) => rotated.get(firstMonday + i)?.[0].shiftTypeId), [2, 2, 2, 2, 2], 'dann Spaet');
  }
  // Montag: unveraendert; die 10-Tage-Folge ist nicht wochengebunden.
  assert.deepEqual([...rotation.rotateTemplateCells(/** @type {any} */ (office).cells, 7, 1).keys()], [0, 1, 2, 3, 4]);
  assert.equal(/** @type {any} */ (rotation.ROTATION_TEMPLATES.find((item) => item.id === 'two-two-two')).weekBound, false);
});

test('das Ziehen endet beim Loslassen irgendwo und bei einer Bewegung ohne gedrueckte Taste', () => {
  const listeners = new Map();
  const target = { addEventListener: (/** @type {any} */ name, /** @type {any} */ fn) => listeners.set(name, fn), removeEventListener: (/** @type {any} */ name) => listeners.delete(name) };
  const /** @type {any[]} */ painted = [];
  let armed = true;
  const drag = editor.createDragPainter({ paint: (position) => painted.push(position), armed: () => armed, target: /** @type {any} */ (target) });
  assert.equal(drag.down(0), true);
  drag.move(1, 1); drag.move(2, 1);
  assert.deepEqual(painted, [0, 1, 2]);
  // Loslassen ausserhalb des Formulars: das Fenster hoert es.
  assert.ok(listeners.has('pointerup'), 'das Ende der Geste haengt am Fenster');
  listeners.get('pointerup')();
  drag.move(5, 1);
  assert.deepEqual(painted, [0, 1, 2], 'nach dem Loslassen malt keine Bewegung mehr');
  assert.equal(listeners.size, 0, 'der Zuhoerer raeumt sich ab');
  // Eine Bewegung ohne Taste beendet es auch.
  drag.down(3);
  drag.move(4, 0);
  drag.move(5, 1);
  assert.deepEqual(painted, [0, 1, 2, 3], 'buttons=0 beendet das Ziehen');
  // Ohne scharfen Pinsel faengt nichts an.
  armed = false;
  assert.equal(drag.down(6), false);
  drag.move(7, 1);
  assert.deepEqual(painted, [0, 1, 2, 3]);
});

test('die Leseansicht laesst jeden Tag anwaehlen und lesen - Eintraege und Feldwerte, nichts editierbar', () => {
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  try {
    const ctx = stacked();
    ctx.writable = false;
    const cells = editor.cycleHtml(ctx, '2026-11-30', 7);
    assert.doesNotMatch(cells, /<button[^>]*rotation-cell[^>]*disabled/, 'die Zellen bleiben anwaehlbar');
    const entry = /** @type {any} */ (ctx.cells.get(1)).find((/** @type {any} */ item) => item.shiftTypeId === 4);
    const row = editor.entryRowHtml(/** @type {any} */ (entry), 0, /** @type {any} */ (2), false);
    assert.match(row, /<select[^>]*data-entry-type[^>]*disabled/, 'die Schichtart ist gesperrt');
    assert.doesNotMatch(row, /rotation-remove-entry/, 'kein Entfernen');
    assert.match(row, /value="R3"/, 'der Feldwert ist zu lesen');
    assert.match(row, /data-field-value="9"[^>]*disabled/);
    assert.match(editor.entryRowHtml(/** @type {any} */ (entry), 0, /** @type {any} */ (2), true), /rotation-remove-entry/);
  } finally { state.types = typesBefore; }
});

test('Tagesblatt: jede Zeile nennt die Zeit ihrer Schichtart - auch dort, wo die Zelle sie nicht zeigt (390 px)', () => {
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  try {
    const timeOf = (/** @type {any} */ shiftTypeId) => /schedule-day-row__time[^>]*>([^<]*)</.exec(editor.entryRowHtml({ shiftTypeId, fieldValues: {} }, 0, /** @type {any} */ (1), true))?.[1];
    assert.match(/** @type {any} */ (timeOf(1)), /06:00.*14:00/, 'die Fruehschicht nennt von-bis');
    assert.match(/** @type {any} */ (timeOf(1)), /schedule\.hoursValue/, 'und ihre Dauer');
    assert.match(/** @type {any} */ (timeOf(3)), /22:00.*06:00/, 'die Nacht ebenso');
    assert.equal(timeOf(5), 'schedule.allDay', 'ohne Zeiten steht "ganztaegig"');
    assert.equal(timeOf(99), undefined, 'eine unbekannte Schichtart traegt keine Zeile');
  } finally { state.types = typesBefore; }
});

test('Vorlagen im Schichthaushalt: Buero und Schule nur ueber den Namen, nie als Fruehdienst', () => {
  const nurses = [
    { id: 1, name: 'Frühdienst', start_time: '06:00', end_time: '14:00' },
    { id: 2, name: 'Spätdienst', start_time: '13:30', end_time: '21:30' },
    { id: 3, name: 'Nachtdienst', start_time: '21:15', end_time: '06:30' },
    { id: 4, name: 'Urlaub', start_time: null, end_time: null },
  ];
  assert.deepEqual(templateIds(nurses), ['three-weeks', 'two-two-two']);
  assert.equal(rotation.typeForRole('office', nurses), null);
  assert.equal(rotation.typeForRole('school', [{ id: 9, name: 'Stunde', start_time: '08:00', end_time: '08:45' }]), null);
});

test('Bedienung: "-" bei einer Woche ist gesperrt, die Personenwahl hat einen Tabstopp, Vorlagenkarten lesen nur ihren Namen', () => {
  assert.match(editor.lengthFieldHtml(7), /data-length-step="-1" disabled/);
  assert.doesNotMatch(editor.lengthFieldHtml(14), /data-length-step="-1" disabled/);
  assert.match(editor.lengthFieldHtml(52 * 7), /data-length-step="1" disabled/);
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }, { id: 8, display_name: 'Bo' }, { id: 9, display_name: 'Cy' }], me: 7, mayManageOthers: true, people: [{ id: 7 }, { id: 8 }, { id: 9 }] });
  try {
    const chips = editor.chipsHtml({ userId: 8 }, null);
    assert.equal((chips.match(/tabindex="0"/g) || []).length, 1, 'nur der gewaehlte Chip steht in der Tabfolge');
    assert.match(chips, /aria-checked="true" tabindex="0"[^>]*data-user="8"/);
    assert.equal((chips.match(/tabindex="-1"/g) || []).length, 2);
    // Eine nicht waehlbare Person faellt auf eine waehlbare zurueck.
    assert.notEqual(editor.createContext({ userId: 99 }).userId, 99);
    assert.equal(editor.createContext({ userId: 8 }).userId, 8);
  } finally { __test.setOwnerContext({}); }
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  const saved = /** @type {any} */ (globalThis).__openModal;
  let options;
  /** @type {any} */ (globalThis).__openModal = /** @type {any} */ ((/** @type {any} */ value) => { options = value; });
  try {
    editor.openRotationEditor({ userId: 7 });
    assert.match(/** @type {any} */ (options).content, /class="rotation-template__strip" aria-hidden="true"/, 'die 21 Kacheln gehoeren nicht in den Namen der Karte');
    assert.equal(/** @type {any} */ (options).initialFocus, 'first-field');
    editor.openRotationEditor({ pattern: { id: 5, user_id: 7, name: 'X', anchor_date: '2026-10-05', cycle_length: 7, days: [] } });
    assert.equal(/** @type {any} */ (options).initialFocus, 'edit', 'beim Bearbeiten kein Tastatur-Fokus auf das Namensfeld');
  } finally { /** @type {any} */ (globalThis).__openModal = saved; state.types = typesBefore; }
  // Der Leerzustand legt eine Rotation an, nicht die Auswahl.
  assert.match(scheduleSourceText(), /openCreateEntry\('entry', \{ mode: button\.dataset\.mode \|\| 'pattern' \}\)/);
});

// ---- Speichern ----------------------------------------------------------------------------------

function saveHarness(/** @type {any} */ { patterns = [], types = TYPES } = {}) {
  const /** @type {any[]} */ sent = [];
  const saved = { api: /** @type {any} */ (globalThis).__apiStub, confirm: /** @type {any} */ (globalThis).__confirmOverModal, close: /** @type {any} */ (globalThis).__closeModal, FormData: globalThis.FormData, window: globalThis.window, openModal: /** @type {any} */ (globalThis).__openModal };
  const /** @type {any[]} */ asked = [];
  let answer = true;
  /** @type {any} */ (globalThis).__apiStub = /** @type {any} */ ({
    post: async (/** @type {any} */ path, /** @type {any} */ body) => { sent.push(['POST', path, body]); return { data: { id: 99 } }; },
    put: async (/** @type {any} */ path, /** @type {any} */ body) => { sent.push(['PUT', path, body]); return { data: {} }; },
    get: async () => ({ data: [] }),
  });
  /** @type {any} */ (globalThis).__confirmOverModal = async (/** @type {any} */ title, /** @type {any} */ options) => { asked.push([title, options]); return answer; };
  /** @type {any} */ (globalThis).__closeModal = async () => true;
  globalThis.window = /** @type {any} */ ({ ...(saved.window ?? {}), yuvomi: /** @type {any} */ ({ showToast() {} }) });
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true, patterns });
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = types;
  const form = (/** @type {any} */ values, { id = null, active = true } = {}) => {
    const entries = Object.entries(values);
    globalThis.FormData = /** @type {any} */ (class { constructor() { return entries; } });
    return { dataset: id ? { id: String(id) } : {}, elements: { is_active: { checked: active } }, querySelector: () => null };
  };
  return {
    sent, asked, form, setAnswer: (/** @type {any} */ value) => { answer = value; },
    submit: (/** @type {any} */ target) => editor.saveRotation(/** @type {any} */ ({ preventDefault() {}, currentTarget: target })),
    restore() {
      /** @type {any} */ (globalThis).__apiStub = saved.api; /** @type {any} */ (globalThis).__confirmOverModal = saved.confirm; /** @type {any} */ (globalThis).__closeModal = saved.close;
      globalThis.FormData = saved.FormData; globalThis.window = saved.window; /** @type {any} */ (globalThis).__openModal = saved.openModal;
      state.types = typesBefore;
      __test.setOwnerContext({});
    },
  };
}

const BASE_FIELDS = { name: 'Woche', anchor_date: '2026-10-05', cycle_length: '7', valid_from: '', valid_until: '', user_id: '7' };

test('Speichern (neu): erst die Rotation, dann ihre Tage - mit Mehrfacheintrag und Feldwerten', async () => {
  const harness = saveHarness();
  try {
    const target = harness.form(BASE_FIELDS);
    const ctx = editor.createContext({ userId: 7 });
    editor.bindContext(/** @type {any} */ (target), ctx);
    rotation.paintCell(ctx.cells, 0, 1);
    rotation.paintCell(ctx.cells, 0, 4, { add: true });
    /** @type {any} */ (ctx.cells.get(0))[1].fieldValues = { 9: 'Raum 12' };
    rotation.paintCell(ctx.cells, 5, 3);
    await harness.submit(target);
    assert.deepEqual(harness.sent.map(([method, path]) => `${method} ${path}`), ['POST /schedule/patterns', 'PUT /schedule/patterns/99/days']);
    assert.deepEqual(harness.sent[0][2], { name: 'Woche', anchor_date: '2026-10-05', cycle_length: 7, valid_from: null, valid_until: null, is_active: true, user_id: 7 });
    assert.deepEqual(harness.sent[1][2].days, [
      { position: 0, shift_type_id: 1, field_values: {} },
      { position: 0, shift_type_id: 4, field_values: { 9: 'Raum 12' } },
      { position: 5, shift_type_id: 3, field_values: {} },
    ]);
    assert.equal(target.dataset.id, '99', 'scheitert das Schreiben der Tage, speichert der Dialog danach als Bearbeiten');
  } finally { harness.restore(); }
});

test('Speichern (Bearbeiten): Verkuerzen schreibt zuerst die Tage, Verlaengern zuerst die Angaben', async () => {
  const pattern = { id: 5, user_id: 7, name: 'Woche', anchor_date: '2026-10-05', cycle_length: 14, is_active: 1, valid_from: null, valid_until: null, days: [{ position: 10, shift_type_id: 1, field_values: {} }, { position: 2, shift_type_id: 2, field_values: {} }] };
  const harness = saveHarness({ patterns: [pattern] });
  try {
    const ctx = editor.createContext({ pattern });
    const shrink = harness.form({ ...BASE_FIELDS, cycle_length: '7' }, { id: /** @type {any} */ (5) });
    editor.bindContext(/** @type {any} */ (shrink), ctx);
    await harness.submit(shrink);
    assert.deepEqual(harness.sent.map(([method, path]) => `${method} ${path}`), ['PUT /schedule/patterns/5/days', 'PUT /schedule/patterns/5']);
    assert.deepEqual(harness.sent[0][2].days, [{ position: 2, shift_type_id: 2, field_values: {} }], 'Tage jenseits der neuen Laenge gehen nicht mit');
    harness.sent.length = 0;
    const grow = harness.form({ ...BASE_FIELDS, cycle_length: '21' }, { id: /** @type {any} */ (5) });
    editor.bindContext(/** @type {any} */ (grow), ctx);
    // Das Speichern hat die Seite neu geladen (der Api-Stub kennt keine Muster): der Stand des Servers wieder her.
    __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true, patterns: [pattern] });
    await harness.submit(grow);
    assert.deepEqual(harness.sent.map(([method, path]) => `${method} ${path}`), ['PUT /schedule/patterns/5', 'PUT /schedule/patterns/5/days']);
    assert.equal(harness.sent[1][2].days.length, 2, 'beim Verlaengern sind beide Tage wieder da');
  } finally { harness.restore(); }
});

test('Ueberlappung: eine neue aktive Rotation fragt zuerst - ohne "Ja" wird nichts geschrieben', async () => {
  const other = { id: 6, user_id: 7, name: 'Alt', is_active: 1, cycle_length: 7, valid_from: null, valid_until: null };
  const harness = saveHarness({ patterns: [other] });
  try {
    harness.setAnswer(false);
    const refused = harness.form(BASE_FIELDS);
    await harness.submit(refused);
    assert.equal(harness.asked.length, 1, 'die Rueckfrage kommt');
    assert.equal(harness.asked[0][1].closeOnConfirm, false, 'der Dialog bleibt stehen, falls das Schreiben scheitert');
    assert.deepEqual(harness.sent, [], 'ohne Bestaetigung kein POST');
    harness.setAnswer(true);
    await harness.submit(harness.form(BASE_FIELDS));
    assert.equal(harness.sent[0][1], '/schedule/patterns');
    // Inaktiv: keine Rueckfrage - eine inaktive Rotation ueberschreibt nichts.
    harness.sent.length = 0; harness.asked.length = 0;
    await harness.submit(harness.form(BASE_FIELDS, { active: false }));
    assert.equal(harness.asked.length, 0);
    assert.equal(harness.sent[0][1], '/schedule/patterns');
    // Bearbeiten: nur beim Umschalten aus -> an.
    harness.sent.length = 0; harness.asked.length = 0;
    const inactive = { id: 8, user_id: 7, name: 'Pause', is_active: 0, cycle_length: 7, valid_from: null, valid_until: null };
    __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true, patterns: [other, inactive] });
    harness.setAnswer(false);
    await harness.submit(harness.form(BASE_FIELDS, { id: /** @type {any} */ (8) }));
    assert.equal(harness.asked.length, 1, 'aus -> an fragt');
    assert.deepEqual(harness.sent, []);
    const running = { ...inactive, is_active: 1 };
    __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true, patterns: [other, running] });
    harness.asked.length = 0;
    await harness.submit(harness.form(BASE_FIELDS, { id: /** @type {any} */ (8) }));
    assert.equal(harness.asked.length, 0, 'ein schon aktiver Plan fragt beim Speichern nicht');
    assert.equal(harness.sent.length, 2);
  } finally { harness.restore(); }
});

test('Speichern: scheitert nach dem POST nur das Neuladen, speichert der zweite Versuch als Bearbeiten statt still nichts zu tun', async () => {
  const harness = saveHarness();
  try {
    const target = harness.form(BASE_FIELDS);
    const ctx = editor.createContext({ userId: 7 });
    ctx.created = { id: 99, user_id: 7, cycle_length: 7, is_active: 1 };
    target.dataset.id = '99';
    editor.bindContext(/** @type {any} */ (target), ctx);
    await harness.submit(target);
    assert.deepEqual(harness.sent.map(([method, path]) => `${method} ${path}`), ['PUT /schedule/patterns/99', 'PUT /schedule/patterns/99/days']);
  } finally { harness.restore(); }
});

// ---- Eintragen-Dialog ---------------------------------------------------------------------------

test('Eintragen: jede der vier Wahlen fuehrt in den passenden Weg, mit der gewaehlten Person', () => {
  const /** @type {any[]} */ trace = [];
  const open = /** @type {any} */ ((/** @type {any[]} */ ...args) => trace.push(args));
  const context = { userId: 7, dateKey: '2031-02-10', writable: [7, 8] };
  for (const choice of /** @type {const} */ (['day', 'absence', 'month', 'rhythm'])) add.ADD_CHOICES[choice](context, open);
  assert.deepEqual(trace, [
    ['day', { userId: 7, dateKey: '2031-02-10', choose: [7, 8] }],
    ['absence', { userId: 7 }],
    ['fill', { userId: 7, month: '2031-02' }],
    ['create', 'entry', { mode: 'pattern', userId: 7 }],
  ]);
  assert.deepEqual(Object.keys(add.ADD_CHOICES), ['day', 'absence', 'month', 'rhythm']);
});

test('Eintragen: die Person ist die gefragte, wenn waehlbar, sonst ich; ohne waehlbare Person gibt es nichts', () => {
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }, { id: 8, display_name: 'Bo' }], me: 7, mayManageOthers: true, people: [{ id: 7 }, { id: 8 }] });
  try {
    assert.deepEqual(add.addContext(8, '2031-02-10'), { userId: 8, dateKey: '2031-02-10', writable: [7, 8] });
    assert.equal(add.addContext(99, '2031-02-10')?.userId, 7);
    __test.setOwnerContext({ users: [{ id: 8, display_name: 'Bo' }], me: 7, people: [{ id: 8 }] });
    assert.equal(add.addContext(8, '2031-02-10'), null, 'ein fremder Plan ohne Recht: kein Eintragen');
  } finally { __test.setOwnerContext({}); }
});

test('Eintragen: Rhythmus und Zusatzschicht landen im echten Formular, die Person vorbelegt', async () => {
  const { openDialog } = await import('../public/pages/schedule/shared.ts');
  const saved = /** @type {any} */ (globalThis).__openModal;
  let content = '';
  /** @type {any} */ (globalThis).__openModal = /** @type {any} */ ((/** @type {any} */ options) => { content = options.content; });
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }, { id: 8, display_name: 'Bo' }], me: 7, mayManageOthers: true, people: [{ id: 7 }, { id: 8 }] });
  const state = __test.scheduleState();
  const typesBefore = state.types;
  state.types = TYPES;
  try {
    // Tagesblatt: Person + Tag, auch unter der Kennung 'patterns' - direkt das Formular, ohne Auswahl.
    for (const view of ['patterns', 'entry']) {
      content = '';
      openDialog('create', view, { mode: 'add', userId: 8, dateKey: '2026-12-24' });
      assert.doesNotMatch(content, /add-choice/, 'keine Auswahl davor');
      assert.match(content, /data-form="extra-create"/);
      assert.match(content, /<option value="8" selected>/, 'die Person');
      assert.match(content, /name="range_from"[^>]*value="2026-12-24"/, 'Von ist der Tag');
      assert.match(content, /name="range_to"[^>]*value="2026-12-24"/, 'Bis ist der Tag');
    }
    openDialog('create', 'entry', { mode: 'pattern', userId: 8 });
    assert.match(content, /class="form-stack schedule-modal-form rotation-form"/);
    assert.match(content, /name="user_id" value="8"/);
  } finally {
    /** @type {any} */ (globalThis).__openModal = saved;
    state.types = typesBefore;
    __test.setOwnerContext({});
  }
});

test('Eintragen-Dialog: die Wahlen sind Knoepfe mit vollem Text', () => {
  const html = add.addDialogHtml();
  const choices = [...html.matchAll(/<button type="button" class="add-choice" data-panel="choice" data-choice="([a-z-]+)">([\s\S]*?)<\/button>/g)];
  assert.deepEqual(choices.map((match) => match[1]), ['day', 'absence', 'month', 'rhythm']);
  for (const [, id, body] of choices) {
    assert.match(body, /<b>schedule\.(add|views)\./, `${id}: der Titel steht als Text im Knopf`);
    assert.match(body, /<i data-lucide="[a-z-]+" aria-hidden="true">/, `${id}: das Symbol ist Zierde`);
  }
});

test('one week reads "every week", not a number and a unit', () => {
  assert.match(editor.lengthFieldHtml(7), /data-length-text aria-live="polite">schedule\.rotation\.everyWeek</);
  assert.match(editor.lengthFieldHtml(21), /data-length-text aria-live="polite">common\.everyNWeeks\{&quot;count&quot;:3\}</);
});
