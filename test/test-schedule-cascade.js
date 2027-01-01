/**
 * Tests: der Schichtplan, gemessen an der Kaskade des gezeichneten Markups (R8, Phase 4).
 * Modul: public/styles/schedule*.css (samt typography.css) an den Abzuegen des
 *        Seiten-Golden-Masters und, wo kein Abzug den Stand traegt, an der Seite aus test/schedule-harness.js
 *
 * WARUM: Diese Zusagen standen als Regex auf Regeltext in test-schedule.js. Eine Regel galt dort als
 * eingehalten, wenn sie im Blatt STAND; ob sie das gezeichnete Element trifft und gewinnt, blieb offen.
 * Das Verhalten der Seite messen test-schedule-page.js und test-schedule-dialogs.js.
 *
 * GRENZE: kein Layout. Gerechnet wird nur, was sich aus einer Breite und den geltenden Laengen ergibt.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-schedule-cascade.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, live, masters, one, snapshot, within } from './drawn-app.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, sheet } from './css-cascade.js';
import { scheduleDoor as __test } from './schedule-door.js';
import { shiftTypeRow, withSchedule } from './schedule-harness.js';

/** @typedef {Awaited<ReturnType<typeof masters>>[number]} Master */
/** @typedef {typeof PHONE} Env */
const ALL = await masters((/** @type {string} */ state) => state.startsWith('admin'));
/** @param {string} page @param {string} state @returns {Master} */
const master = (page, state) => {
  const m = ALL.find((x) => x.page === page && x.state === state);
  if (!m) throw new Error(`kein Abzug ${page}/${state}`);
  return m;
};
const SETUP = master('schedule', 'admin-setup');
const STATISTICS = master('schedule', 'admin-statistics');
const CSS = appCss('schedule.css');
/** Die Abzuege aendern sich nicht: die Kaskade merkt sich ihre Antworten. Wer am Baum dreht, nimmt `live()`. */
const STILL = snapshot();
/**
 * Der geltende Wert am Element. `containers` sagt, wie breit die benannten Container sind.
 * @param {any} el @param {string} prop @param {Env} [base]
 * @param {{ css?: typeof CSS, containers?: Record<string, number | null>, state?: any, pseudo?: string }} [more]
 */
const read = (el, prop, base = DESKTOP, { css = CSS, containers, state = STILL, pseudo } = {}) =>
  css.value(el, prop, { env: within(css, base, containers), state, pseudo });
/** @param {any} el @param {string} prop @param {Env} [base] @param {Parameters<typeof read>[3]} [more] */
const shown = (el, prop, base, more) => read(el, prop, base, { state: live(), ...more });
/** `live()`, das `:empty` an diesem Element vom Baum beantworten laesst (Text zaehlt, die Marken von lit nicht). @param {any} el */
const emptiness = (el) => live(new Map([[el, new Set(el.matches(':empty') ? ['empty'] : [])]]));
/** Die Woche der Seite selbst (test/schedule-harness.js), auf dem Telefon.
 * @param {Record<string, any>} options @param {(page: any) => unknown} fn */
const withWeek = (options, fn) => withSchedule({ types: [shiftTypeRow()], path: '/schedule/week', width: 390, ...options }, fn);

// ------------------------------------------------------------------
// Woche und Geruest
// ------------------------------------------------------------------

test('R22 D6: der Tageskopf der Woche sieht aus wie in der Kalender-Woche', async () => {
  const calendar = master('calendar', 'admin-week');
  const css = appCss(calendar.sheet);
  await withWeek({}, ({ container }) => {
    // Die Woche zeichnet ihren eigenen, dichteren Kopf (sieben Tage auf einem Telefonschirm): die Ziffer ist kleiner,
    // Gewicht, Rundung und der Akzentkreis fuer heute sind die des Kalenders.
    /** @type {Array<[string, string, string[]]>} */
    const parts = [
      ['.week-view__day-num', '.sv-dayhead__num', ['font-weight', 'border-radius']],
      ['.week-view__day-num--today', '.sv-daycell.is-today .sv-dayhead__num', ['background-color', 'color', 'border-radius', 'font-weight']],
    ];
    for (const env of [PHONE, DESKTOP]) {
      for (const [theirSel, ourSel, props] of parts) {
        const ours = one(container, ourSel);
        const theirs = calendar.root.querySelector(theirSel);
        assert.ok(theirs, `Vorbedingung: der Kalender zeichnet ${theirSel}`);
        const values = props.map((prop) => read(theirs, prop, env, { css }));
        assert.ok(values.every((v) => v != null), `Vorbedingung: ${theirSel} traegt im Kalender jede Eigenschaft: ${values}`);
        assert.deepEqual(props.map((prop) => shown(ours, prop, env)), values, `${ourSel} bei ${env.viewport}px`);
      }
    }
  });
});

// Die Stundenachse gehoert dem Kalender; der Schichtplan zeichnet keine mehr,
// der Waechter bleibt an der Kalender-Woche.
test('the hour axis stands closer to the grid on phones (#3821)', () => {
  const calendar = master('calendar', 'admin-week');
  const css = appCss(calendar.sheet);
  const slot = calendar.root.querySelector('.week-view__time-slot');
  const end = (/** @type {Env} */ env) => read(slot, 'padding-inline-end', env, { css });
  assert.equal(end(PHONE), read(slot, '--space-1', PHONE, { css }) ?? '4px');
  assert.notEqual(end(PHONE), end(DESKTOP));
});

test('R24 S7b: die Seite ist gedeckelt, jeder Reiter rollt in seinem Port', async () => {
  for (const view of ['day', 'week', 'month', 'setup', 'statistics']) {
    await withSchedule({ types: [shiftTypeRow()], path: `/schedule/${view}` }, ({ container }) => {
      for (const env of [PHONE, DESKTOP]) {
        const where = `${view} ${env.viewport}px`;
        const page = one(container, '.schedule-page');
        assert.deepEqual([shown(page, 'overflow', env), shown(page, 'block-size', env)], ['hidden', '100%'], where);
        assert.equal(shown(one(container, '.schedule-body'), 'min-block-size', env), '0', `${where}: der Inhalt nimmt den Rest unter dem Kopf`);
        assert.equal(shown(one(container, '.schedule-content'), 'overflow-y', env), 'auto', where);
        const margin = shown(one(container, '.sv-head'), 'margin-block-end', env);
        assert.ok(margin == null || px(margin) >= 0, `${where}: der Inhalt rueckt unter den Kopf (${margin})`);
      }
    });
  }
});

test('ein leerer Warnungs-Slot nimmt keine Zeile, ein gefuellter schon', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async ({ container }) => {
    const slot = one(container, '.schedule-today-slot');
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(slot, 'display', env, { state: emptiness(slot) }), 'none', 'ohne Warnung');
    slot.insertAdjacentHTML('beforeend', '<p>x</p>');
    for (const env of [PHONE, DESKTOP]) assert.notEqual(shown(slot, 'display', env, { state: emptiness(slot) }), 'none', 'mit Warnung');
  });
});

test('der Feiertag des Haushalts traegt den Punkt in seiner Farbe und keine Kante', async () => {
  const holiday = { name: 'Tag X', color: '#16A34A', start_date: '2026-10-14', end_date: '2026-10-14' };
  await withWeek({ answers: { '/calendar/holidays': { data: [holiday] } } }, ({ container }) => {
    const chip = one(container, '.sv-holiday');
    assert.equal(shown(one(chip, 'span'), 'background', DESKTOP, { pseudo: 'before' }), '#16A34A', 'der Punkt');
    assert.equal(shown(chip, 'border-block-end'), null, 'der Feiertag bleibt ohne Kante');
    assert.equal(shown(chip, 'border-inline-start-width'), null);
  });
});

// ------------------------------------------------------------------
// Kopf und Werkzeuge
// ------------------------------------------------------------------

test('R16/R22: mobil EINE Werkzeugzeile unter den Reitern, Heute liegt auf dem Wert, der Zeitraum wird nie gekuerzt (#4073)', async () => {
  // Schedule views: oben Umschalter und Menue, darunter EINE Zeile mit Zeitraum und Personen.
  await withWeek({}, async ({ container }) => {
    const content = one(container, '.sv-head__content');
    const label = one(container, '.sv-period__main');
    for (const width of [320, 390, 430]) {
      const env = at(PHONE, { width });
      const containers = { 'sv-head': width };
      assert.equal(shown(content, 'grid-template-areas', env, { containers }), '"views views menu" "period people people"', `${width}px`);
      for (const [el, name] of [[one(container, '.sv-head__period'), 'period'], [one(container, '.sv-head__people'), 'people']]) {
        assert.equal(shown(el, 'grid-area', env, { containers }), name, `${width}px`);
      }
      assert.equal(shown(one(container, '.sv-period'), 'min-inline-size', env, { containers }), '0', `${width}px: der Zeitraum darf schrumpfen`);
      assert.deepEqual([shown(label, 'text-overflow', env, { containers }), shown(label, 'overflow', env, { containers })], [null, null], `${width}px: nie gekuerzt`);
    }
    // Die Kaskade der Tests rechnet keine Bereichs-Syntax (`inline-size >= 36rem`): hier steht die Regel selbst.
    const { eachRule } = await import('./css-rules.js');
    const { scheduleCss } = await import('./schedule-source.js');
    const wide = [...eachRule(scheduleCss())].find((r) => r.selector.trim() === '.sv-head__content' && r.at.some((x) => /sv-head \(inline-size >= 36rem\)/.test(x)));
    assert.match(wide?.body ?? '', /grid-template-areas:\s*"views period people menu"/, 'breit: alles in einer Zeile');
  });
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/setup' }, async ({ container }) => {
    const empty = one(container, '.schedule-nav');
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(empty, 'display', env, { state: emptiness(empty) }), 'none', 'Einrichten hat keine Werkzeuge: der leere Slot oeffnet keine Zeile');
  });
});

test('Month on phones: the period is never cut, Today lies on the value (#4105)', async () => {
  // Away from today the value itself is the way back and says so below: no button of its own takes room.
  await withWeek({}, async ({ container, tap }) => {
    await tap('[data-action="sv-step"][data-direction="next"]');
    const title = one(container, '.sv-period__title');
    assert.equal(title.getAttribute('data-action'), 'sv-today');
    assert.ok(title.querySelector('.sv-period__today'), 'Today stands in the value');
    assert.ok(!container.querySelector('.sv-period .period-stepper__reset'));
    for (const width of [320, 390, 767]) {
      const env = at(PHONE, { width });
      for (const sel of ['.sv-period__main', '.sv-period__sub']) {
        const el = one(container, sel);
        assert.deepEqual([shown(el, 'text-overflow', env), shown(el, 'overflow', env)], [null, null], `${sel} ${width}px`);
      }
    }
  });
});

// ------------------------------------------------------------------
// Einrichten
// ------------------------------------------------------------------

test('R24 G1-Schichtplan-P3-2: das Gruppenlabel der Schichtarten ist klein, keine zweite Abschnittsstufe', () => {
  const group = one(SETUP.root, '.schedule-type-group__title');
  const heading = one(SETUP.root, '.schedule-library__head').querySelector('h2');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(px(read(group, 'font-size', env)), 12);
    assert.ok(px(read(heading, 'font-size', env)) > 12, 'der Abschnittstitel steht darueber');
  }
});

// ------------------------------------------------------------------
// Auswertung
// ------------------------------------------------------------------

test('R19: die Karten der Auswertung stehen oben, und in der Karte liegt keine zweite Flaeche', () => {
  const list = one(STATISTICS.root, '.schedule-stat-list');
  const card = /** @type {any} */ (list.closest('.schedule-stat-card'));
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(read(card, 'align-content', env), 'start');
    for (const prop of ['background', 'background-color']) assert.equal(read(list, prop, env), null, 'keine Karte in der Karte');
    for (const side of ['inline-start', 'inline-end', 'block-start', 'block-end']) assert.equal(px(read(list, `padding-${side}`, env) ?? '0'), 0, side);
  }
});

test('im Druck der Auswertung fehlen Reiter, Werkzeuge und Knoepfe, die Zahlen bleiben', async () => {
  const paper = /** @type {Env} */ ({ ...DESKTOP, print: true });
  for (const sel of ['.schedule-stat-mode', '.schedule-stat-stepper > button', '.schedule-stat-card__head > .btn']) {
    const el = one(STATISTICS.root, sel);
    assert.equal(read(el, 'display', paper), 'none', `${sel} hat auf Papier keinen Zweck`);
    assert.notEqual(read(el, 'display', DESKTOP), 'none', `${sel} am Bildschirm`);
  }
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/statistics' }, ({ container }) => {
    const head = one(container, '.sv-head');
    assert.equal(shown(head, 'display', paper), 'none', 'der Kopf hat auf Papier keinen Zweck');
    assert.notEqual(shown(head, 'display', DESKTOP), 'none');
  });
  for (const sel of ['.schedule-stat-metrics', '.schedule-stat-list', '.schedule-stat-period']) {
    for (let el = STATISTICS.root.querySelector(sel); el; el = el.parentElement) assert.notEqual(read(el, 'display', paper), 'none', `${sel} steht auf dem Papier`);
  }
});

// ------------------------------------------------------------------
// Der Dialog einer Schichtart
// ------------------------------------------------------------------

// #3130: die Feldzeile einer Schichtart passt auf schmalen Schirmen nicht in
// eine Flex-Zeile (Griff + Name + Schalter + drei 48px-Knoepfe). Gemessen bei
// 360px brach die erste Fassung (`flex: 1 1 100%` am Namen) in VIER Zeilen:
// Griff allein, Name, Schalter + Pfeile, x allein. Jetzt zwei Zeilen: Griff +
// Name, darunter Schalter + Pfeile + x - in DOM- und damit Fokusreihenfolge.
// Ein komponenteninterner Umbruch ist eine Container-Query (DESIGN.md,
// Breakpoints), kein neuer Viewport-Breakpoint. Gefragt wird die Kaskade an
// der Zeile, die die echte shiftTypeFieldsEditor() schreibt (test/css-cascade.js),
// nicht die Schreibweise des Blatts: 302px ist die Liste im Dialog eines
// 360px-Telefons, 486px die im Desktop-Dialog.
test('#3130: die Feldzeile bricht per Container-Query in zwei Zeilen, Griff + Name oben', () => {
  const css = sheet('schedule-setup.css');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const editor = parseHtml(__test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] }));
    const list = elementOf(editor, '.schedule-type-fields-rows');
    assert.equal(css.value(list, 'container-name', { env: PHONE }), 'schedule-type-fields', 'die Liste ist der benannte Container der Zeilen');
    assert.equal(css.value(list, 'container-type', { env: PHONE }), 'inline-size');
    const row = elementOf(list, '.schedule-type-field-row');
    // Die Raster-Platzierung unten ergibt nur mit genau diesen sechs Kindern in
    // dieser Reihenfolge zwei Reihen; ein siebtes Kind oeffnet eine dritte.
    assert.deepEqual(row.children.map((c) => c.getAttribute('data-direction') ?? c.getAttribute('data-action') ?? String(c.getAttribute('class')).split(' ').at(-1)),
      ['schedule-type-field-row__handle', 'schedule-type-field-row__name', 'schedule-type-field-row__overlay', 'up', 'down', 'remove-type-field'],
      'Griff, Name, Schalter, hoch, runter, entfernen');
    const phone = { env: { ...PHONE, containers: { 'schedule-type-fields': 302 } } };
    assert.equal(css.value(row, 'display', phone), 'grid', 'schmal ist die Zeile ein Raster');
    assert.equal(css.value(row, 'grid-template-columns', phone), 'auto 1fr auto auto auto', 'Spalten: Griff, Rest, drei Knoepfe');
    const name = elementOf(row, '.schedule-type-field-row__name');
    assert.deepEqual([css.value(name, 'grid-column-start', phone), css.value(name, 'grid-column-end', phone)], ['2', '-1'], 'der Name nimmt die erste Reihe neben dem Griff');
    const overlay = elementOf(row, '.schedule-type-field-row__overlay');
    assert.deepEqual([css.value(overlay, 'grid-column-start', phone), css.value(overlay, 'grid-column-end', phone)], ['1', '3'], 'der Schalter beginnt die zweite Reihe, die Knoepfe folgen');
    const desktop = { env: { ...DESKTOP, containers: { 'schedule-type-fields': 486 } } };
    assert.notEqual(css.value(row, 'display', desktop), 'grid', 'der Desktop-Dialog bleibt einzeilig');
    // Kein Viewport-Breakpoint: ein schmales Fenster allein macht noch kein Raster.
    assert.notEqual(css.value(row, 'display', { env: { ...PHONE, viewport: 320, containers: { 'schedule-type-fields': 486 } } }), 'grid', 'nur die Breite der Liste schaltet um, nicht die des Fensters');
  } finally {
    state.customFields = savedFields;
  }
});

// #3130, Folge: DIE SCHWELLE. Die Desktop-Liste hat 486px, mit einer 17px-
// Scrollbar im Dialogkoerper 469px - bei 16px Grundschrift bleibt die Zeile
// dort einzeilig; 30rem (480px) kippte sie in zwei Zeilen. Griff, Schalter
// samt Label, drei Knoepfe und Abstaende brauchen einzeilig 391px bei 16px
// Grundschrift, 398px bei 17px, 405px bei 18px (fr, Maus; Touch 8px mehr;
// gemessen in Chrome, nicht hier). Die Schwelle hat darum einen px-Teil fuer
// 16px und einen rem-Teil, der mit der Grundschrift waechst (schedule-setup.css);
// ab 18px steht der Name im Desktop-Dialog in eigener Zeile, darunter blieben
// ihm 38 bis 81px. `rem` in der Umgebung rechnet die Query-Laengen mit dieser
// Grundschrift (test/css-cascade.js). Eine Container-Query fragt die Breite
// der Liste, nicht das Fenster: DESKTOP steht hier nur als Umgebung. Ob der
// Name wirklich in seinen Kasten passt, misst
// test/test-schedule-field-row-browser.js im Browser.
test('#3130: die Feldzeile bleibt im Desktop-Dialog bei 16px Grundschrift einzeilig und bricht, bevor der Name zu schmal wird', () => {
  const css = sheet('schedule-setup.css');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const editor = parseHtml(__test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] }));
    const row = elementOf(editor, '.schedule-type-field-row');
    const at = (/** @type {number} */ width, /** @type {number} */ rem) => css.value(row, 'display', { env: { ...DESKTOP, rem, containers: { 'schedule-type-fields': width } } });
    assert.notEqual(at(469, 16), 'grid', '16px Grundschrift, Desktop-Dialog mit 17px-Scrollbar: einzeilig (78px fuer den Namen)');
    assert.equal(at(468, 16), 'grid', '16px, 468px: darunter liegen nur schmale Fenster und Telefone, zwei Zeilen');
    assert.notEqual(at(486, 17), 'grid', '17px, Desktop-Dialog: einzeilig (88px fuer den Namen)');
    assert.equal(at(476, 17), 'grid', '17px, 476px: der rem-Teil (28rem) kippt die Zeile');
    assert.equal(at(486, 18), 'grid', '18px, Desktop-Dialog: einzeilig blieben 81px (Touch 73px), der Name bekommt die eigene Zeile');
    assert.equal(at(486, 24), 'grid', '24px, Desktop-Dialog: einzeilig blieben 43px, ohne rem-Teil liefe der Name in den Schalter');
  } finally {
    state.customFields = savedFields;
  }
});

test('a narrow sheet shows tile names one size smaller, and the rhythm footer keeps its words whole on a phone', async () => {
  const { readFileSync } = await import('./read-source.js');
  const css = readFileSync(new URL('../public/styles/schedule-dialogs.css', import.meta.url), 'utf8');
  assert.match(css, /@container \(max-width: 18rem\) \{\s*\.day-sheet__type-name \{ font-size: var\(--text-sm\); \}/);
  assert.match(css, /\.day-sheet__tiles \{ container-type: inline-size; \}/);
  assert.match(css, /@media \(max-width: 639px\) \{[^@]*:has\(\.rotation-form\) > \.modal-panel__footer \.btn:not\(\.modal-panel__delete\)/);
});

test('a word as short code in a rhythm cell is cut at its end, and the row hint gives way before the row title', async () => {
  const { readFileSync } = await import('./read-source.js');
  const css = readFileSync(new URL('../public/styles/schedule-dialogs.css', import.meta.url), 'utf8');
  assert.match(css, /\.rotation-cell \.schedule-shift__code,\s*\.rotation-cell \.schedule-shift__time \{\s*overflow: hidden;[^}]*text-overflow: ellipsis;/);
  assert.doesNotMatch(css, /\.rotation-cell > \.schedule-shift--block \{\s*align-items: center;/, 'centred text overflows at both ends');
  assert.match(css, /\.rotation-cell__stack \.schedule-shift--tile \{\s*flex: 1 1 100%;\s*justify-content: flex-start;/);
  assert.match(css, /\.day-sheet__row > \.day-sheet__row-hint \{ flex: 0 1000 auto; min-inline-size: 0; \}/);
});
