/**
 * Tests: der Schichtplan, gemessen an der Kaskade des gezeichneten Markups (R8, Phase 4).
 * Modul: public/styles/schedule.css (samt time-grid.css, typography.css) an den Abzuegen des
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
const WEEK = master('schedule', 'admin-week');
const SHIFTS = master('schedule', 'admin-shifts');
const PATTERNS = master('schedule', 'admin-patterns');
const STATISTICS = master('schedule', 'admin-statistics');
const CSS = appCss(WEEK.sheet);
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
const TABLET = at(DESKTOP, { width: 768 });
const PLAN = { '/schedule/patterns': { data: [{ id: 5, user_id: 1, name: 'W', cycle_length: 7, anchor_date: '2026-10-12', is_active: 1 }] }, '/schedule/patterns/5/days': { data: [] } };

// ------------------------------------------------------------------
// Uebersicht: das Raster des Kalenders
// ------------------------------------------------------------------

test('R22 D6: Tageskopf, Stundenachse und Jetzt-Linie sehen aus wie in der Kalender-Woche', () => {
  const calendar = master('calendar', 'admin-week');
  const css = appCss(calendar.sheet);
  /** @type {Array<[string, string[]]>} */
  const parts = [
    ['.week-view__day-header', ['display', 'align-items', 'padding-block-start', 'text-align']],
    ['.week-view__day-num', ['font-size', 'font-weight']],
    ['.week-view__day-num--today', ['background-color', 'color', 'border-radius', 'display']],
    ['.week-view__time-slot', ['height', 'padding-top', 'padding-inline-end']],
    ['.week-view__time-label', ['font-size', 'color', 'font-variant-numeric']],
    ['.week-view__now-line', ['position', 'height', 'background-color', 'z-index']],
  ];
  for (const env of [PHONE, DESKTOP]) {
    for (const [sel, props] of parts) {
      const ours = WEEK.root.querySelector(sel);
      const theirs = calendar.root.querySelector(sel);
      assert.ok(ours && theirs, `Vorbedingung: beide Wochen zeichnen ${sel}`);
      const values = props.map((prop) => read(theirs, prop, env, { css }));
      assert.ok(values.every((v) => v != null), `Vorbedingung: ${sel} traegt im Kalender jede Eigenschaft: ${values}`);
      assert.deepEqual(props.map((prop) => read(ours, prop, env)), values, `${sel} bei ${env.viewport}px`);
    }
  }
});

test('the hour axis stands closer to the grid on phones (#3821)', () => {
  const slot = WEEK.root.querySelector('.week-view__time-slot');
  const end = (/** @type {Env} */ env) => read(slot, 'padding-inline-end', env);
  assert.equal(end(PHONE), read(slot, '--space-1', PHONE) ?? '4px');
  assert.notEqual(end(PHONE), end(DESKTOP));
});

// R22-F/R24 S7b: seit EIN Port beide Achsen rollt, klebt der Titel an seiner sichtbaren Oberkante.
test('R22-F: der Titel einer Schicht klebt an der Oberkante seines Blocks, die Zeit eine Zeile darunter', () => {
  const blocks = WEEK.root.querySelectorAll('.schedule-overview__lane > .schedule-overview__block');
  assert.ok(blocks.length > 0, 'Vorbedingung: Bloecke auf der Achse');
  for (const block of blocks) {
    const title = one(block, '.schedule-overview__block-title');
    const time = one(block, '.schedule-overview__block-time');
    for (const env of [PHONE, DESKTOP]) {
      assert.deepEqual([read(title, 'position', env), read(title, 'top', env)], ['sticky', '0']);
      assert.equal(read(time, 'position', env), 'sticky');
      const line = px(read(title, 'font-size', env) ?? read(block, 'font-size', env)) * Number(read(title, 'line-height', env) ?? read(block, 'line-height', env));
      assert.equal(px(read(time, 'top', env)), line, 'die Zeit eine Zeile unter dem Titel');
      assert.equal(read(block, 'overflow', env), 'clip', 'der Block ist kein eigener Port: sonst haftete der Titel an ihm');
    }
  }
  const scroll = one(WEEK.root, '.schedule-overview__scroll');
  for (const env of [PHONE, DESKTOP]) assert.equal(read(scroll, 'overflow', env), 'auto', 'EIN Port rollt beide Achsen');
});

// R24 S7b (Entscheidung S7-F1): die Bauart der Kalender-Woche.
test('R24 S7b: die Seite ist gedeckelt, der Kopf der Tage steht ueber dem Port, jeder andere Reiter rollt in seinem', () => {
  for (const env of [PHONE, DESKTOP]) {
    const where = `${env.viewport}px`;
    const page = one(WEEK.root, '.schedule-page');
    assert.deepEqual([read(page, 'overflow', env), read(page, 'block-size', env)], ['hidden', '100%'], where);
    // Der Kopf liegt ausserhalb jedes Ports: ein kurzer Reiter braucht keinen Nachlauf.
    assert.equal(read(one(WEEK.root, '.schedule-body'), 'min-block-size', env), '0', `${where}: der Inhalt nimmt den Rest unter dem Kopf`);
    const head = one(WEEK.root, '.schedule-overview__head');
    assert.deepEqual([read(head, 'flex-grow', env), read(head, 'flex-shrink', env)], ['0', '0'], `${where}: die Tageskoepfe geben keine Hoehe ab`);
    assert.equal(head.closest('.schedule-overview__scroll'), null, 'und stehen nicht im Port');
    assert.equal(read(one(WEEK.root, '.schedule-overview'), 'gap', env), '0', `${where}: Kopfzeile und Raster stossen aneinander`);
    for (const m of [SHIFTS, PATTERNS, STATISTICS]) assert.equal(read(one(m.root, '.schedule-content'), 'overflow-y', env), 'auto', `${where} ${m.state}`);
    const margin = read(one(WEEK.root, '.schedule-toolbar'), 'margin-block-end', env);
    assert.ok(margin == null || px(margin) >= 0, `${where}: der Inhalt rueckt unter den Kopf (${margin})`);
  }
});

test('ein leerer Warnungs-Slot nimmt keine Zeile, ein gefuellter schon', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts' }, async ({ container }) => {
    const slot = one(container, '.schedule-today-slot');
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(slot, 'display', env, { state: emptiness(slot) }), 'none', 'ohne Warnung');
    slot.insertAdjacentHTML('beforeend', '<p>x</p>');
    for (const env of [PHONE, DESKTOP]) assert.notEqual(shown(slot, 'display', env, { state: emptiness(slot) }), 'none', 'mit Warnung');
  });
});

/**
 * Das Spaltenmass des Rasters in px: die Zeitspalte, die Zahl der Tage, die Breite eines Tages.
 * @param {{ days?: number, lanes?: number, width: number }} view  `width`: am Telefon das Fenster, sonst der Abschnitt
 * @param {Env} env
 */
function columns({ days = 7, lanes = 1, width }, env) {
  const section = one(WEEK.root, '.schedule-overview');
  const before = section.getAttribute('style');
  section.setAttribute('style', `--schedule-days:${days};--schedule-lanes:${lanes}`);
  try {
    const row = shown(one(section, '.schedule-overview__head-row'), 'grid-template-columns', env);
    assert.equal(shown(one(section, '.schedule-overview__grid'), 'grid-template-columns', env), row, 'Kopf und Raster teilen ein Spaltenmass');
    const m = /^(\S+) repeat\((\d+), (.+)\)$/.exec(String(row));
    if (!m) throw new Error(`unerwartetes Spaltenmass: ${row}`);
    const [, gutter, count, day] = m;
    const minmax = /^minmax\((.+), 1fr\)$/.exec(day);
    return { gutter: px(gutter), count: Number(count), elastic: Boolean(minmax), day: px(minmax ? minmax[1] : day, { cqi: width, vw: width }) };
  } finally {
    section.setAttribute('style', String(before));
  }
}

// R23 S11b: bei 1024px stand vom ersten Tag ein 4px-Streifen neben der Achse. Neben der Seitenleiste
// passen so viele GANZE Tage, wie das Mindestmass erlaubt - gemessen am Abschnitt, nicht am Fenster.
test('Uebersicht neben der Seitenleiste: ganze Tage, gemessen am Abschnitt; eine Person sieht ab 996px die Woche', () => {
  const least = px(read(one(WEEK.root, '.schedule-overview'), '--schedule-lane-min'));
  assert.equal(read(one(WEEK.root, '.schedule-overview'), 'container-type', TABLET), 'inline-size', 'der Abschnitt ist sein eigenes Mass');
  for (const [width, lanes, days, whole] of [[996, 1, 7, 7], [1156, 1, 7, 7], [804, 1, 7, 6], [804, 2, 7, 3], [1156, 3, 7, 3], [560, 5, 7, 1], [804, 1, 1, 1]]) {
    for (const env of [TABLET, DESKTOP]) {
      const c = columns({ days, lanes, width }, env);
      const where = `${width}px, ${lanes} Spuren, ${days} Tage`;
      assert.equal(c.count, days, where);
      assert.equal(Math.round(((width - c.gutter) / c.day) * 1000) / 1000, whole, `${where}: ganze Tage im Bild`);
      if (whole > 1) assert.ok(c.day >= lanes * least, `${where}: ein Tag ist ${c.day}px, das Mindestmass ${lanes * least}px`);
    }
  }
});

test('Uebersicht am Telefon: drei ganze Tage bei einer Person, sonst einer, die Tagesansicht in voller Breite', () => {
  const env = at(PHONE, { width: 390 });
  const content = 390 - 2 * px(CSS.resolve('var(--page-gutter)', one(WEEK.root, '.schedule-overview'), { env: within(CSS, env), state: STILL }));
  for (const [lanes, days, whole] of [[1, 7, 3], [2, 7, 1], [4, 7, 1], [1, 1, 1]]) {
    const c = columns({ lanes, days, width: 390 }, env);
    assert.equal(Math.round(((content - c.gutter) / c.day) * 1000) / 1000, whole, `${lanes} Spuren, ${days} Tage`);
  }
});

// Aeltere Browser ohne round() bzw. px/px: das Mindestmass bleibt stehen, die Tage teilen sich den Rest.
test('P12/R17: ohne round() passen sieben Tage einer Person in die 996px-Buehne', () => {
  for (const env of [PHONE, TABLET, DESKTOP]) {
    const old = /** @type {Env} */ ({ ...env, supports: false });
    const c = columns({ width: 996 }, old);
    assert.ok(c.elastic && c.count === 7, 'jeder Tag waechst mit dem Rest');
    // Die Buehne abzueglich der Zeitspalte und 12px Luft je Tag; mit 8rem je Spur stand der Sonntag draussen.
    const perDay = (996 - c.gutter - 7 * 12) / 7;
    assert.ok(c.day <= perDay, `ein Tag braucht ${c.day}px, die Buehne gibt ${perDay.toFixed(1)}px`);
    for (const lane of WEEK.root.querySelectorAll('.schedule-overview__lane')) assert.equal(read(lane, 'min-width', old), '0', 'keine feste Spur');
  }
});

// R23: am Telefon stand der erste sichtbare Tag halb unter der Stundenachse.
test('Uebersicht: jeder Tag rastet mit seiner Startkante an der Stundenachse ein', () => {
  const scroll = one(WEEK.root, '.schedule-overview__scroll');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(read(scroll, 'scroll-snap-type', env), 'x mandatory');
    assert.equal(px(read(scroll, 'scroll-padding-inline-start', env)), columns({ width: 996 }, env).gutter, 'eingerastet wird an der Kante der Zeitspalte');
    for (const day of scroll.querySelectorAll('.schedule-overview__day')) assert.equal(read(day, 'scroll-snap-align', env), 'start');
  }
});

// R23 (Critique G1 P2, "zwei Blocksprachen im Zeitraster"): auf der Achse spricht der Schichtblock wie der
// Termin im Kalender; den Punkt tragen nur Eintraege OHNE Stunde, wie die Schicht-Chips des Kalenders.
test('Planblock auf der Achse wie der Kalender-Termin, Punkt nur ohne Stunde', async () => {
  const { __test: calendar } = await import('../public/pages/calendar/index.ts');
  const event = { id: 9, title: 'Termin', start_datetime: '2026-10-14T09:00:00', end_datetime: '2026-10-14T11:00:00', all_day: 0, assigned_users: [], color: '#6366F1' };
  const week = parseHtml(calendar.renderWeekEvent(/** @type {any} */ (event), { colIndex: 0, totalCols: 1 }));
  const theirs = one(week, '.week-event');
  theirs.setAttribute('style', '--ev-color:#6366F1');
  const css = appCss(master('calendar', 'admin-week').sheet);
  const block = /** @type {any} */ (WEEK.root.querySelector('.schedule-overview__lane > .schedule-overview__block'));
  const allday = /** @type {any} */ (WEEK.root.querySelector('.schedule-overview__lane-cell > .schedule-overview__block'));
  const title = one(block, '.schedule-overview__block-title');
  const color = read(block, '--schedule-color');
  for (const env of [PHONE, DESKTOP]) {
    for (const prop of ['border-inline-start-width', 'border-inline-start-style', 'border-inline-start-color', 'color']) {
      const recipe = css.value(theirs, prop, { env: within(css, env), state: live() });
      assert.ok(recipe, `Vorbedingung: das Rezept des Kalenders fuer ${prop}`);
      assert.equal(read(block, prop, env), recipe.replace('#6366F1', String(color)), prop);
    }
    assert.equal(read(title, 'font-weight', env), css.value(one(week, '.week-event__title'), 'font-weight', { env: within(css, env), state: live() }), 'Titel so halbfett wie der Termin');
    assert.equal(read(title, 'content', env, { pseudo: 'before' }), null, 'kein Punkt auf der Achse');
    const dotted = one(allday, '.schedule-overview__block-title');
    assert.equal(read(dotted, 'content', env, { pseudo: 'before' }), "''", 'der Ganztagseintrag traegt den Punkt');
    assert.equal(read(dotted, 'background-color', env, { pseudo: 'before' }), read(allday, '--schedule-color', env));
    assert.equal(read(allday, 'border-inline-start-width', env), null, 'und keine Kante');
  }
  const holiday = { name: 'Tag X', color: '#16A34A', start_date: '2026-10-14', end_date: '2026-10-14' };
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: { ...PLAN, '/calendar/holidays': { data: [holiday] } } }, async ({ container }) => {
    const row = one(container, '.schedule-overview__holiday');
    assert.equal(shown(one(row, 'span'), 'background-color', DESKTOP, { pseudo: 'before' }), '#16A34A', 'der Feiertag traegt den Punkt in seiner Farbe');
    assert.equal(shown(row, 'border-inline-start-width'), null, 'der Feiertag bleibt ohne Kante');
  });
});

// ------------------------------------------------------------------
// Kopf und Werkzeuge
// ------------------------------------------------------------------

test('R16/R22: mobil EINE Werkzeugzeile unter den Reitern, Heute liegt auf dem Wert, der Zeitraum kuerzt', async () => {
  const nav = one(WEEK.root, '.schedule-nav');
  const tabs = one(WEEK.root, '.schedule-tabs');
  const stepper = one(nav, '.schedule-overview__stepper');
  const label = one(stepper, '.schedule-overview__week-label');
  const reset = one(stepper, '.period-stepper__reset');
  for (const width of [320, 390, 767]) {
    const env = at(PHONE, { width });
    assert.deepEqual([read(nav, 'flex-grow', env), read(nav, 'flex-basis', env)], ['1', '100%'], `${width}px: eine ganze Zeile`);
    const bar = tabs.closest('.page-toolbar__bar') ?? tabs;
    assert.ok(Number(read(nav, 'order', env)) > Number(read(bar, 'order', env) ?? 0), `${width}px: hinter der Reiterleiste`);
    assert.deepEqual([read(reset, 'position', env), read(reset, 'color', env)], ['absolute', 'transparent'], `${width}px: Heute liegt auf dem Wert`);
    // Vorher setzte die natuerliche Breite der Werkzeuge (441px bei 390) die Breite der ganzen Sektion.
    assert.equal(read(stepper, 'min-width', env), '0', `${width}px: der Zeitraum darf schrumpfen`);
    assert.deepEqual([read(label, 'text-overflow', env), read(label, 'overflow', env), read(label, 'white-space', env)], ['ellipsis', 'hidden', 'nowrap'], `${width}px`);
  }
  for (const env of [PHONE, DESKTOP]) assert.equal(read(one(WEEK.root, '.schedule-overview'), 'grid-template-columns', env), 'minmax(0, 1fr)', 'die Sektion waechst nicht mit ihrem Inhalt');
  assert.notEqual(read(nav, 'flex-basis', TABLET), '100%', 'ab 768px teilt der Zeitraum die Zeile mit dem Titel');
  assert.deepEqual([px(read(label, 'font-size', DESKTOP)), read(label, 'font-weight', DESKTOP)], [16, '600'], 'der Zeitraum 16 halbfett wie im Budget (G1-Schichtplan-P3-3)');
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/shifts' }, async ({ container }) => {
    const empty = one(container, '.schedule-nav');
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(empty, 'display', env, { state: emptiness(empty) }), 'none', 'ein anderer Reiter hat keinen Zeitraum: der leere Slot oeffnet keine Zeile');
  });
});

test('mobil: die Woche ueber Neujahr nennt Jahre und bekommt eine eigene Zeile statt einer Ellipse (#4013)', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/overview', answers: PLAN }, async (page) => {
    const parts = () => [one(page.container, '.schedule-nav'), one(page.container, '.schedule-overview__stepper'), one(page.container, '.schedule-overview__week-label')];
    const look = (/** @type {Env} */ env) => {
      const [nav, stepper, label] = parts();
      const state = live(new Map([[nav, new Set(stepper.classList.contains('schedule-overview__stepper--year') ? ['has(> .schedule-overview__stepper--year)'] : [])]]));
      return [shown(stepper, 'flex-basis', env, { state }), shown(label, 'white-space', env, { state })];
    };
    assert.deepEqual(look(PHONE), ['0', 'nowrap'], 'eine gewoehnliche Woche teilt die Zeile');
    for (let i = 0; i < 60 && !parts()[1].classList.contains('schedule-overview__stepper--year'); i += 1) await page.tap('[data-action="overview-week"][data-direction="next"]');
    assert.deepEqual(look(PHONE), ['100%', 'normal']);
    assert.deepEqual(look(DESKTOP).at(1), 'nowrap', 'ab 768px bleibt es eine Zeile');
    await page.tap('[data-action="overview-view-mode"][data-mode="day"]');
    assert.equal(parts()[1].classList.contains('schedule-overview__stepper--year'), false, 'ein Tag passt in die Zeile');
  });
});

// ------------------------------------------------------------------
// Schichtarten und Planung
// ------------------------------------------------------------------

test('Schichtarten: ab 720px zwei Spalten, und Kopf, Leerzustand, Liste und Vorlagen nehmen beide', async () => {
  const wide = { containers: { 'schedule-page': 720 } };
  const narrow = { containers: { 'schedule-page': 719 } };
  assert.deepEqual([read(one(SHIFTS.root, '.schedule-content'), 'container-name'), read(one(SHIFTS.root, '.schedule-content'), 'container-type')], ['schedule-page', 'inline-size'], 'gefragt wird die Breite des Inhalts');
  /** @type {Set<string>} */
  const seen = new Set();
  for (const types of [[], [shiftTypeRow()]]) {
    await withSchedule({ types, path: '/schedule/shifts' }, async ({ container }) => {
      const library = one(container, '.schedule-library--shifts');
      assert.equal(shown(library, 'grid-template-columns', DESKTOP, wide), 'repeat(2, minmax(0, 1fr))');
      assert.equal(shown(library, 'grid-template-columns', DESKTOP, narrow), null, 'darunter eine Spalte');
      for (const child of library.children) {
        const name = String(child.className);
        for (const part of ['schedule-library__head', 'empty-state', 'row-carrier', 'schedule-quickstart-actions--more']) if (name.split(' ').includes(part)) seen.add(part);
        assert.deepEqual([shown(child, 'grid-column-start', DESKTOP, wide), shown(child, 'grid-column-end', DESKTOP, wide)], ['1', '-1'], `${name}: die erste Karte rutschte sonst neben den Kopf`);
      }
    });
  }
  assert.deepEqual([...seen].sort(), ['empty-state', 'row-carrier', 'schedule-library__head', 'schedule-quickstart-actions--more'], 'Reichweite: jede Art von Kind war dabei');
});

test('R24 G1-Schichtplan-P3-2: das Gruppenlabel der Schichtarten ist klein, keine zweite Abschnittsstufe', () => {
  const group = one(SHIFTS.root, '.schedule-type-group__title');
  const heading = one(SHIFTS.root, '.schedule-library__head').querySelector('h2');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(px(read(group, 'font-size', env)), 12);
    assert.ok(px(read(heading, 'font-size', env)) > 12, 'der Abschnittstitel steht darueber');
  }
});

// R21 S7: die Planung stapelte drei Leerzustaende (299 + 145 + 145px).
test('R21 S7: Ausnahmen und Zusatzschichten ohne Eintrag sind eine ruhige Zeile', async () => {
  await withSchedule({ types: [shiftTypeRow()], path: '/schedule/patterns' }, async ({ container }) => {
    for (const section of ['.schedule-library--overrides', '.schedule-library--extras']) {
      const empty = one(container, `${section} > .empty-state--compact`);
      for (const env of [PHONE, DESKTOP]) assert.deepEqual([shown(empty, 'flex-direction', env), shown(empty, 'text-align', env)], ['row', 'start'], `${section}: Satz und Aktion nebeneinander, buendig`);
    }
    // Der erste Leerzustand der Planung bleibt einer.
    assert.notEqual(shown(one(container, '.schedule-library--patterns > .empty-state'), 'flex-direction'), 'row');
  });
});

test('R17/E1: ein verborgener Zyklustag verschwindet', () => {
  const m = master('schedule', 'admin-edit-pattern');
  const day = m.root.querySelector('.schedule-day-group');
  assert.ok(day, 'Vorbedingung: der Dialog zeigt Zyklustage');
  assert.notEqual(shown(day, 'display'), 'none');
  day.setAttribute('hidden', '');
  try {
    for (const env of [PHONE, DESKTOP]) assert.equal(shown(day, 'display', env), 'none');
  } finally { day.removeAttribute('hidden'); }
});

// P9: ein Farbpunkt von 0,7rem traegt die Glance-Information des Moduls; im Dark haelt ihn eine Kante,
// damit auch eine BESTANDSFARBE nicht in der Flaeche verschwindet.
test('P9: der Farbpunkt einer Schicht traegt in beiden Dark-Wegen eine Kante, im Hellen nicht', () => {
  const swatch = SHIFTS.root.querySelector('.schedule-swatch');
  const root = one(SHIFTS.root, 'html');
  const before = root.getAttribute('data-theme');
  const dark = /** @type {Env} */ ({ ...DESKTOP, media: { ...DESKTOP.media, 'prefers-color-scheme': 'dark' } });
  /** @param {string | null} theme @param {Env} env */
  const edge = (theme, env) => {
    if (theme) root.setAttribute('data-theme', theme); else root.removeAttribute('data-theme');
    return shown(swatch, 'box-shadow', env);
  };
  try {
    assert.match(String(edge('dark', DESKTOP)), /^inset 0 0 0 1px \S/, 'erzwungenes Dark');
    assert.match(String(edge(null, dark)), /^inset 0 0 0 1px \S/, 'System-Dark');
    assert.equal(edge('light', dark), null, 'erzwungenes Hell im System-Dark');
    assert.equal(edge(null, DESKTOP), null, 'hell');
  } finally {
    if (before == null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', before);
  }
});

// ------------------------------------------------------------------
// Auswertung
// ------------------------------------------------------------------

test('Auswertung: die Filter stehen mobil zu zweit mit Labels im Baum, ab 900px in einer Zeile, die Karten zu zweit', () => {
  const filters = one(STATISTICS.root, '.schedule-stat-filters');
  const labels = [one(filters, '.schedule-stat-range > .form-label'), filters.children[0].querySelector('.form-label')];
  for (const width of [320, 390, 639]) {
    const env = at(PHONE, { width });
    assert.equal(read(filters, 'grid-template-columns', env), 'repeat(2, minmax(0, 1fr))', `${width}px: Person und Zeitraum nebeneinander`);
    for (const field of [filters.children[0], one(filters, '.schedule-stat-range')]) assert.deepEqual([read(field, 'grid-column-start', env), read(field, 'grid-column-end', env)], ['auto', 'auto'], `${width}px: jedes Feld nimmt EINE Spalte`);
    for (const label of labels) {
      assert.equal(read(label, 'clip-path', env), 'inset(50%)', `${width}px: das Label steht nicht im Bild`);
      assert.notEqual(read(label, 'display', env), 'none', `${width}px: aber im Baum`);
    }
  }
  for (const label of labels) assert.equal(read(label, 'clip-path', DESKTOP), null, 'am Desktop steht das Label da');
  const sections = one(STATISTICS.root, '.schedule-stat-sections');
  for (const [width, columnsOf, pair] of /** @type {Array<[number, number, boolean]>} */ ([[900, 3, true], [899, 0, false]])) {
    const more = { containers: { 'schedule-page': width } };
    assert.equal(/ auto$/.test(String(read(filters, 'grid-template-columns', DESKTOP, more))), columnsOf === 3, `${width}px: Person, Zeitraum, Aktionen`);
    assert.equal(read(sections, 'grid-template-columns', DESKTOP, more) === 'repeat(2, minmax(0, 1fr))', pair, `${width}px`);
  }
});

// R9 M11: der Zeitraum rollte unter 400px seitwaerts, "Eigener Zeitraum" war nur durch Wischen zu finden.
test('R9 M11/R21 S7: ein schmales Zeitraum-Feld zeigt die Auswahl statt des Segments, das Segment steht in seiner Inhaltsbreite', () => {
  const range = one(STATISTICS.root, '.schedule-stat-range');
  const choices = one(range, '.schedule-stat-range__choices');
  const select = one(range, '.schedule-stat-range__select');
  assert.deepEqual([read(range, 'container-name'), read(range, 'container-type')], ['schedule-stat-range', 'inline-size'], 'das Feld ist der Container, nicht das Fenster');
  for (const base of [PHONE, DESKTOP]) {
    for (const [width, segment] of /** @type {Array<[number, boolean]>} */ ([[324, false], [399, false], [400, true], [788, true]])) {
      const more = { containers: { 'schedule-stat-range': width } };
      const where = `Feld ${width}px, Fenster ${base.viewport}px`;
      assert.equal(read(choices, 'display', base, more) !== 'none', segment, `${where}: Segment`);
      assert.equal(read(select, 'display', base, more) !== 'none', !segment, `${where}: Auswahlfeld`);
      for (const prop of ['overflow', 'overflow-x']) assert.doesNotMatch(String(read(choices, prop, base, more)), /auto|scroll/, `${where}: das Segment rollt nicht`);
      assert.equal(read(choices, 'inline-size', base, more), 'fit-content', where);
      for (const item of choices.querySelectorAll('.segmented__item')) assert.equal(read(item, 'flex-grow', base, more), '0', `${where}: kein Segment waechst in die Breite`);
    }
  }
});

test('R19: die Zeilen der Statistik-Karten stehen oben, und in der Karte liegt keine zweite Flaeche', () => {
  const cards = STATISTICS.root.querySelectorAll('.schedule-stat-card');
  assert.ok(cards.length > 1, 'Vorbedingung: Karten nebeneinander');
  for (const card of cards) {
    const list = one(card, '.schedule-stat-list');
    for (const env of [PHONE, DESKTOP]) {
      assert.equal(read(card, 'align-content', env), 'start');
      for (const prop of ['background', 'background-color']) assert.equal(read(list, prop, env), null, 'keine Karte in der Karte');
      for (const side of ['inline-start', 'inline-end', 'block-start', 'block-end']) assert.equal(px(read(list, `padding-${side}`, env) ?? '0'), 0, side);
    }
  }
});

test('im Druck der Auswertung fehlen Reiter, Filter und ihre Knoepfe, die Zahlen bleiben', () => {
  const paper = /** @type {Env} */ ({ ...DESKTOP, print: true });
  for (const sel of ['.schedule-tabs', '.schedule-stat-filters', '.schedule-stat-filter-actions']) {
    const el = one(STATISTICS.root, sel);
    assert.equal(read(el, 'display', paper), 'none', `${sel} hat auf Papier keinen Zweck`);
    assert.notEqual(read(el, 'display', DESKTOP), 'none', `${sel} am Bildschirm`);
  }
  for (const sel of ['.schedule-stat-metrics', '.schedule-stat-sections', '.schedule-stat-period']) {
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
  const css = sheet('schedule.css');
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
// 16px und einen rem-Teil, der mit der Grundschrift waechst (schedule.css);
// ab 18px steht der Name im Desktop-Dialog in eigener Zeile, darunter blieben
// ihm 38 bis 81px. `rem` in der Umgebung rechnet die Query-Laengen mit dieser
// Grundschrift (test/css-cascade.js). Eine Container-Query fragt die Breite
// der Liste, nicht das Fenster: DESKTOP steht hier nur als Umgebung. Ob der
// Name wirklich in seinen Kasten passt, misst
// test/test-schedule-field-row-browser.js im Browser.
test('#3130: die Feldzeile bleibt im Desktop-Dialog bei 16px Grundschrift einzeilig und bricht, bevor der Name zu schmal wird', () => {
  const css = sheet('schedule.css');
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
