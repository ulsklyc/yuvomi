/**
 * Tests: Komponenten-Kanon an der Kaskade des gezeichneten Markups (R8, Phase 4).
 * Modul: public/styles/ an der Shell aus test/drawn-app.js und an den Abzuegen des Seiten-Golden-Masters
 *
 * WARUM: Diese Zusagen (Critique R22 bis R24, DESIGN.md "Komponenten-Kanon") standen als Regex auf Regeltext in
 * test-control-dialect.js. Hier zaehlt, welcher Wert am gezeichneten Element gilt: in jeder Seite, die es
 * traegt, mit ihrem Blatt, in dem Fenster, von dem die Zusage spricht.
 *
 * GRENZE: kein Browser. Hoehen, die aus dem Umbruch folgen, sieht nur test:document-guards. Ein Element, das kein
 * Abzug zeichnet (Sammel-Pille, Ziehplatz, Gast-Knopf), steht als kleines Markup im Fall.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-control-cascade.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, candidates, live, nameOf, one, snapshot, within, withShell } from './drawn-app.js';
import { MASTERS, WIDE, drawing, first, len, master, pagesOf, token, val } from './drawn-masters.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, stylesheet } from './css-cascade.js';
import { matchesComplex } from './fake-dom.js';
import { withOverview, withStage } from './overview-harness/index.js';
import { MODULE_ICON, moduleIconHTML } from '../public/nav-icons.ts';
import { cardEmptyRowHtml } from '../public/utils/empty-state.ts';
import { toggleRowHtml } from '../public/components/toggle-row.ts';
import { TOAST_SURFACES } from '../public/utils/toast-surface.ts';

/** @typedef {import('./drawn-masters.js').Master} Master */
/** @typedef {typeof PHONE} Env */
/** @typedef {import('./fake-dom.js').FakeElement} El */

// ------------------------------------------------------------------
// Zeilen
// ------------------------------------------------------------------

const OPENER = '.u-row-title, .list-row__main--interactive';
const CONTROLS = 'a[href], button, input, select, label, [role="button"], [role="checkbox"], [role="switch"]';

test('D10: der Oeffner einer Zeile streckt sich ueber die ganze Zeile, Steuerelemente stehen darueber', () => {
  // Gemessen vorher (390px, Tipp auf Metazeile, Polster oder Avatar): in Aufgaben, Rezepten, Vorrat, Geburtstagen,
  // Inventar, Kontakten und Haushaltshilfe ging nichts auf, nur der Titel (Aufgaben 29 % der Flaeche).
  const hits = drawing('.list-row', (m) => m.state === 'admin' || m.page === 'components-tasks');
  /** @type {Set<string>} */
  const stretched = new Set();
  const seen = { controls: 0 };
  for (const { m, css, els } of hits) {
    const rows = els.filter((row) => row.querySelector(OPENER));
    for (const row of rows.slice(0, 3)) {
      const where = `${m.page}/${m.state} ${nameOf(row)}`;
      assert.equal(val(css, row, 'position', m.env), 'relative', `${where}: Bezugsrahmen der Strecke`);
      assert.equal(val(css, row, 'isolation', m.env), 'isolate', `${where}: eigener Stapelkontext`);
      const opener = one(row, OPENER);
      assert.deepEqual(['content', 'position', 'inset'].map((p) => val(css, opener, p, m.env, { pseudo: 'after' })), ['""', 'absolute', '0'], `${where}: die Strecke des Oeffners`);
      stretched.add(m.page);
      for (const el of /** @type {El[]} */ ([...row.querySelectorAll(CONTROLS)])) {
        if (el.matches(OPENER) || opener.contains(el)) continue;
        assert.ok(Number(val(css, el, 'z-index', m.env)) >= 1, `${where}: ${nameOf(el)} liegt unter der Strecke`);
        assert.ok(!['static', null].includes(val(css, el, 'position', m.env)), `${where}: ${nameOf(el)} ohne position, z-index wirkt nicht`);
        seen.controls += 1;
      }
    }
  }
  for (const page of ['components-tasks', 'recipes', 'pantry', 'birthdays', 'inventory', 'contacts', 'housekeeping']) assert.ok(stretched.has(page), `Reichweite: ${page} (${[...stretched]})`);
  assert.ok(seen.controls > 30, `Reichweite: Steuerelemente in Zeilen (${seen.controls})`);
  // Die Abzuege tragen in solchen Zeilen nur Knoepfe; die uebrigen Arten stehen als Markup hier.
  const css = appCss();
  const KINDS = ['<a href="/x"></a>', '<button></button>', '<input>', '<select></select>', '<textarea></textarea>', '<label></label>', '<summary></summary>', '<span role="button"></span>', '<span role="checkbox"></span>', '<span role="switch"></span>'];
  for (const kind of KINDS) {
    const row = elementOf(`<div class="list-row"><span class="u-row-title">x</span><div class="probe">${kind}</div></div>`, '.probe');
    const el = /** @type {El} */ (row.children[0]);
    for (const env of [PHONE, DESKTOP]) assert.deepEqual([val(css, el, 'position', env), val(css, el, 'z-index', env)], ['relative', '1'], `${kind} liegt unter der Strecke`);
  }
});

test('D10: die Hebe-Regel hat keine Spezifitaet - ein Modul, das sein Steuerelement selbst setzt, behaelt recht', () => {
  // `:where()`: mit `:is()` schluege sie jede einfache Klassenregel, ein absolut gesetzter Knopf fiele in den Fluss.
  const css = stylesheet('../public/styles/list-row.css', "@import url('/styles/list-row.css');\n@layer components { .probe { position: absolute; z-index: 3; } }");
  const el = elementOf('<div class="list-row"><span class="u-row-title">x</span><button class="probe"></button></div>', '.probe');
  assert.deepEqual([val(css, el, 'position', DESKTOP), val(css, el, 'z-index', DESKTOP)], ['absolute', '3']);
});

test('D10: kein Modul stellt den Oeffner einer Zeile selbst auf position - die Strecke endete sonst an ihm', () => {
  let openers = 0;
  for (const { m, css, els } of drawing(OPENER)) {
    const suspects = new Set(candidates(css, m.root, 'position', /^(?:relative|absolute|fixed|sticky)$/));
    for (const el of els) {
      if (!el.closest('.list-row')) continue;
      openers += 1;
      if (!suspects.has(el)) continue;
      for (const env of [PHONE, DESKTOP]) assert.ok(['static', null].includes(val(css, el, 'position', env)), `${m.page}/${m.state}: ${nameOf(el)} { position: ${val(css, el, 'position', env)} }`);
    }
  }
  assert.ok(openers > 500, `Reichweite: Oeffner (${openers})`);
});

test('Zeilenaktionen sind dauerhaft sichtbar: kein Aktions-Traeger ruht auf opacity: 0', () => {
  // ignore.md (2026-08-17): Ruhe durch Kontrast, nicht durch Unsichtbarkeit; Tablet und Trackpad haben kein verlaessliches hover.
  // Ausgenommen: das Aufklapp-Menue der Schnellaktionen, keine Zeilenaktion.
  let carriers = 0;
  for (const { m, css, els } of drawing('.row-action, .row-actions, [class*="__actions"]')) {
    carriers += els.length;
    const suspects = new Set(candidates(css, m.root, 'opacity', /^0(?:\.0+)?$/));
    for (const el of els.filter((e) => suspects.has(e) && !e.closest('.fab-actions'))) {
      for (const env of [PHONE, DESKTOP]) assert.notEqual(Number(val(css, el, 'opacity', env) ?? 1), 0, `${m.page}/${m.state}: ${nameOf(el)} ist erst unter dem Zeiger zu sehen`);
    }
  }
  assert.ok(carriers > 3000, `Reichweite: Aktions-Traeger (${carriers})`);
});

test('R23 D13: am Finger steht der Griff nur im Sortiermodus (Aufgaben, Einkauf), am Zeiger fehlt der Menueeintrag', () => {
  for (const page of ['tasks', 'shopping']) {
    const m = master(page);
    const css = appCss(m.sheet);
    const frame = one(m.root, `.${page}-page`);
    const grip = /** @type {El} */ (one(m.root, '.list-row__drag'));
    const item = /** @type {El} */ (one(m.root, '.popover-menu__item[data-action="sort-mode"]'));
    assert.equal(val(css, grip, 'display', PHONE), 'none', `${page}: am Finger ohne Griff`);
    assert.notEqual(val(css, grip, 'display', DESKTOP), 'none', `${page}: am Zeiger steht er`);
    assert.notEqual(val(css, item, 'display', PHONE), 'none', `${page}: am Finger der Eintrag im Menue`);
    assert.equal(val(css, item, 'display', DESKTOP), 'none', `${page}: am Zeiger haette er keine Wirkung`);
    frame.classList.add('is-sorting');
    try { assert.notEqual(val(css, grip, 'display', PHONE), 'none', `${page}: im Sortiermodus steht der Griff`); } finally { frame.classList.remove('is-sorting'); }
  }
});

test('N3: der Ziehplatz ist ein leerer Schlitz, das Ziehbild traegt keine eigene Deckung', () => {
  // Vorher stand die Zeile zweimal halb da: der Platz als 40-%-Abbild, das Ziehbild mit 80 %.
  const hits = drawing('.list-row__drag', (m) => /^admin/.test(m.state));
  for (const { m, css, els } of hits) {
    const row = /** @type {El} */ (els[0].closest('.list-row') ?? els[0].parentElement);
    row.classList.add('sortable-ghost');
    try {
      assert.equal(val(css, row, 'opacity', m.env), '1', `${m.page}: der Platz ist deckend`);
      for (const child of row.children) assert.equal(val(css, child, 'visibility', m.env), 'hidden', `${m.page}: sein Inhalt ist unsichtbar (${nameOf(child)})`);
    } finally { row.classList.remove('sortable-ghost'); }
    const rest = val(css, row, 'opacity', m.env);
    row.classList.add('sortable-drag');
    try { assert.equal(val(css, row, 'opacity', m.env), rest, `${m.page}: das Ziehbild`); } finally { row.classList.remove('sortable-drag'); }
  }
  assert.ok(pagesOf(hits).length >= 8, `Reichweite: ${pagesOf(hits)}`);
});

// ------------------------------------------------------------------
// Bausteine der Shell
// ------------------------------------------------------------------

test('der Schalter der Einstellungen bringt seine Bahn aus der Shell mit', () => {
  const css = appCss();
  const row = elementOf(toggleRowHtml({ label: 'Push', checked: true, control: 'switch', attrs: { id: 'push-on' } }), '.toggle-row');
  const track = /** @type {El} */ (one(row, '.toggle__track'));
  const on = new Map([[one(row, 'input'), new Set(['checked'])]]);
  assert.ok(len(val(css, track, 'width', PHONE)) > 0 || len(val(css, track, 'inline-size', PHONE)) > 0, 'die Bahn hat eine Breite');
  const [off, lit] = [live(), live(on)].map((state) => val(css, track, 'background-color', PHONE, { state }));
  assert.ok(off && lit && off !== lit, `an und aus sehen verschieden aus (${off}, ${lit})`);
  assert.match(String(val(css, /** @type {El} */ (one(row, '.toggle-row__label')), 'flex', PHONE)), /^1\b/, 'das Wort nimmt den Rest, die Bahn steht rechts');
});

test('das Offline-Banner haelt die Statusleiste frei und am Desktop die Seitenleiste', () => {
  const m = master('shell');
  const css = appCss();
  const banner = /** @type {El} */ (one(m.root, '.offline-banner'));
  assert.equal(val(css, banner, 'position', PHONE), 'fixed');
  assert.match(String(val(css, banner, 'padding-top', PHONE)), /env\(safe-area-inset-top/, 'Uhr und Kerbe der installierten App');
  const left = String(val(css, banner, 'left', DESKTOP));
  const content = String(val(css, /** @type {El} */ (one(m.root, '.app-content')), 'margin-left', DESKTOP));
  assert.ok(len(content) > 100, `Vorbedingung: der Inhalt beginnt neben der Leiste (${content})`);
  assert.equal(len(left), len(content) + len(token('--sidebar-float-gap')), 'es beginnt rechts der schwebenden Tafel: Spalte plus Abstand');
});

test('Kopfsuche: EINE Breite in jedem Modul, kein Modul rueckt sie ans Zeilenende (A8 P3-2)', () => {
  const hits = drawing('.page-toolbar > label.page-search');
  const css0 = appCss();
  for (const { m, css, els } of hits) {
    const read = ['max-width', 'flex-grow', 'flex-basis', 'flex-shrink', 'margin-left'].map((p) => val(css, els[0], p, DESKTOP));
    assert.deepEqual(read, ['320px', '0', '320px', '1', '0'], `${m.page}/${m.state}`);
  }
  assert.ok(pagesOf(hits).length >= 7, `Reichweite: ${pagesOf(hits)}`);
  // Ein Slot, in dem nur die Suche steht, ist dieselbe Stelle.
  const slot = elementOf('<div class="page-toolbar"><div class="page-toolbar__center"><label class="page-search"><input></label></div></div>', '.page-toolbar__center');
  assert.deepEqual(['max-width', 'flex-grow', 'flex-basis', 'flex-shrink', 'margin-left'].map((p) => val(css0, slot, p, DESKTOP)), ['320px', '0', '320px', '1', '0']);
});

test('R23 D13: ab 1024px gibt die Suche nach, die Aktionen im Kopf schrumpfen nicht', () => {
  // Gemessen bei 1024: "+ Aufgabe" ragte 24px hinaus.
  const hits = drawing('.page-toolbar__actions');
  for (const { m, css, els } of hits) assert.equal(val(css, els[0], 'flex-shrink', at(DESKTOP, { width: 1024 })), '0', `${m.page}/${m.state}`);
  assert.ok(pagesOf(hits).length >= 15, `Reichweite: ${pagesOf(hits).length}`);
});

test('R22 S10: Loeschen und "Gast anlegen" stehen am Anfang des Dialogfusses, auch in einem Browser ohne :has()', () => {
  const guest = elementOf('<div class="modal-panel__footer"><button class="btn modal-panel__footer-start"></button><button class="btn"></button></div>', '.modal-panel__footer-start');
  const hits = drawing('.modal-panel__footer > .modal-panel__delete');
  assert.ok(pagesOf(hits).length >= 8, `Reichweite: ${pagesOf(hits)}`);
  for (const { m, css, el } of [...hits.map(({ m, css, els }) => ({ m: m.page, css, el: els[0] })), { m: 'Aufteilung', css: appCss('budget.css'), el: guest }]) {
    assert.equal(val(css, el, 'margin-right', DESKTOP), 'auto', `${m}: der Rest rueckt ans Ende`);
    // Firefox 115 kennt `:has()` nicht und verwirft eine Selektorliste mit ihm ganz.
    const holds = css.rules.some((r) => !r.at.length && r.selectors.every((s) => !/:has\(/.test(s))
      && r.decls.some((d) => d.prop === 'margin-inline-end' && d.value === 'auto') && r.selectors.some((s) => el.matches(s)));
    assert.ok(holds, `${m}: der Schub haengt an einer Liste mit :has()`);
  }
  // Steckt Loeschen in einer Gruppe, rueckt die Gruppe an den Anfang.
  const groups = drawing('.modal-panel__footer > * > .modal-panel__delete');
  assert.ok(groups.length > 0, 'Reichweite: eine gezeichnete Gruppe mit Loeschen');
  for (const { m, css, els } of groups) assert.equal(val(css, /** @type {El} */ (els[0].parentElement), 'margin-right', DESKTOP), 'auto', `${m.page}/${m.state}: die Gruppe`);
});

test('Auswahlkreis: EINE Form aus der Shell, kein Modul zeichnet ihn anders (R8 H14)', () => {
  const circle = elementOf('<button type="button" class="select-circle"></button>', '.select-circle');
  const FORM = ['width', 'height', 'border-radius', 'border-top-width', 'border-top-color', 'background-color'];
  /** @param {string} own */
  const form = (own) => FORM.map((p) => val(appCss(own), circle, p, PHONE));
  const shell = form('');
  assert.ok(shell.filter((v) => v != null).length >= 4, `die Shell allein zeichnet ihn (${shell})`);
  for (const own of new Set(MASTERS.map((m) => m.sheet))) assert.deepEqual(form(own), shell, own);
});

test('Sammel-Pille: Kapseln messen --target-md, die Pille haelt ihre Hoehe; die Detailzeile nimmt eine ganze Zeile und bricht um', () => {
  const css = appCss();
  const pill = elementOf('<div class="list-bulkbar list-bulkbar--confirming"><span class="list-bulkbar__subject"></span><div class="list-bulkbar__choices"><button class="list-bulkbar__action"></button></div><span class="list-bulkbar__detail"></span></div>', '.list-bulkbar');
  const action = /** @type {El} */ (one(pill, '.list-bulkbar__action'));
  const detail = /** @type {El} */ (one(pill, '.list-bulkbar__detail'));
  assert.equal(val(css, action, 'min-height', PHONE), token('--target-md'));
  assert.equal(val(css, action, 'font-size', PHONE), token('--text-sm'));
  const height = len(token('--bulk-pill-height'));
  assert.equal(len(val(css, pill, 'min-height', PHONE)), height, 'die Sicherheitszone am Scroll-Ende rechnet damit');
  const pad = len(val(css, pill, 'padding-top', PHONE));
  assert.equal(2 * pad + len(token('--target-md')) + 2 * len(token('--space-px')), height, 'Polster, Kapsel und Glaskante ergeben die Pillenhoehe');
  assert.deepEqual(['flex-grow', 'flex-shrink', 'flex-basis', 'white-space'].map((p) => val(css, detail, p, PHONE)), ['1', '0', '100%', 'normal']);
  assert.equal(val(css, detail, 'font-size', PHONE), token('--text-xs'), 'eine Schriftgroesse der Skala');
});

test('R24 G0-Shell-P3-2: am Zeiger misst jedes Kopf- und Abschnittswerkzeug 40px, nicht 44 oder 48', () => {
  const md = token('--target-md');
  assert.equal(len(md), 40);
  const small = drawing('.btn--icon.btn--sm');
  assert.ok(small.length, 'Reichweite: kleiner Icon-Knopf im Abschnittskopf');
  for (const { m, css, els } of small) assert.deepEqual([val(css, els[0], 'min-height', WIDE), val(css, els[0], 'min-width', WIDE)], [md, md], m.page);
  const person = drawing('.health-toolbar__person .health-person-switcher__trigger');
  assert.ok(person.length, 'Reichweite: Personenwahl');
  for (const { css, els } of person) assert.equal(val(css, els[0], 'min-height', WIDE), md, 'Personenwahl im Gesundheitskopf');
  const house = master('housekeeping');
  const css = appCss(house.sheet);
  const check = /** @type {El} */ (one(house.root, '.housekeeping-check-small'));
  const plain = elementOf('<button class="btn btn--secondary"></button>', '.btn');
  assert.equal(val(css, check, 'min-height', WIDE), val(css, plain, 'min-height', WIDE), '"Auschecken" ist so hoch wie jeder Knopf');
  // Die Personenwahl im Kopf des Plans (vorher "Personen vergleichen").
  const plan = master('schedule');
  const people = /** @type {El} */ (one(plan.root, '.sv-head__people [data-action="sv-people"]'));
  assert.equal(len(val(appCss(plan.sheet), people, 'padding-top', WIDE)), 0, 'Personenwahl im Planerkopf: kein Polster ueber der Untergrenze');
  assert.equal(val(appCss(plan.sheet), people, 'min-block-size', WIDE), md, 'Personenwahl im Planerkopf');
});

test('R24 G0-Shell-P3-3: EIN Etikett (.tag) in Aufgaben, Einkauf, Notizen, Uebersicht und Gesundheit', () => {
  const shell = appCss();
  const probe = elementOf('<span class="tag"></span>', '.tag');
  const FORM = ['background-color', 'color', 'border-radius'];
  const want = [token('--color-fill-well'), token('--color-text-secondary'), token('--radius-full')];
  assert.deepEqual(FORM.map((p) => val(shell, probe, p, DESKTOP)), want);
  const hits = drawing('.tag');
  for (const page of ['components-tasks', 'shopping', 'notes', 'health']) assert.ok(pagesOf(hits).includes(page), `Reichweite: ${page}`);
  const PILLS = '.task-tag, .list-row__tag, .note-category-badge, .note-item__category, .health-med-badge';
  // Gerechnet wird je Seite und Bauart (eigene Klassen, Klassen des Vorfahrenwegs) EIN Etikett: gleiche Bauart, gleicher Wert.
  const kinds = new Set();
  for (const { m, css, els } of drawing(PILLS)) {
    for (const el of els) {
      assert.ok(el.classList.contains('tag'), `${m.page}: ${nameOf(el)} ohne .tag`);
      let kind = m.page;
      for (let up = /** @type {any} */ (el); up?.getAttribute; up = up.parentNode) kind += `<${up.getAttribute('class') ?? ''}`;
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      assert.deepEqual([FORM[0], FORM[2]].map((p) => val(css, el, p, DESKTOP)), [want[0], want[2]], `${m.page}: ${nameOf(el)} mit eigener Pillenform`);
    }
  }
  for (const cls of ['task-tag', 'list-row__tag', 'health-med-badge']) {
    for (const own of ['tasks.css', 'shopping.css', 'health.css']) {
      const bare = elementOf(`<span class="${cls}"></span>`, `.${cls}`);
      assert.deepEqual(FORM.map((p) => val(appCss(own), bare, p, DESKTOP)), [null, null, null], `${own}: .${cls} zeichnet neben .tag eine zweite Pille`);
    }
  }
});

test('R23 D13: im Auswahlmodus bleibt der angedockte FAB als Platz stehen, der Filter der Aufgaben im Verlauf ebenso', () => {
  const m = master('shell');
  const css = appCss(m.sheet);
  const page = /** @type {El} */ (one(m.root, '.app-page'));
  const fab = /** @type {El} */ (one(m.root, '.page-fab--docked'));
  assert.equal(val(css, fab, 'visibility', DESKTOP), null, 'Vorbedingung: in Ruhe sichtbar');
  page.classList.add('is-selecting');
  try {
    assert.deepEqual([val(css, fab, 'display', DESKTOP), val(css, fab, 'visibility', DESKTOP)], ['inline-flex', 'hidden'], 'er behaelt seinen Platz in der Zeile');
    assert.equal(val(css, fab, 'display', PHONE), 'none', 'am Telefon weicht er der Pille');
  } finally { page.classList.remove('is-selecting'); }
  const tasks = master('tasks');
  const filter = /** @type {El} */ (one(tasks.root, '.tasks-toolbar button'));
  filter.classList.add('is-vacant');
  try { assert.equal(val(appCss(tasks.sheet), filter, 'visibility', DESKTOP), 'hidden', 'haelt den Platz, nimmt Zeiger und Tab-Folge'); } finally { filter.classList.remove('is-vacant'); }
});

// ------------------------------------------------------------------
// Module
// ------------------------------------------------------------------

test('Kategoriebalken: die Abo-Aufteilung hat Bahn und Fuellung der Kategoriezeile (R23)', () => {
  const subs = master('subscriptions');
  const css = appCss(subs.sheet);
  const track = /** @type {El} */ (one(subs.root, '.subscriptions-chart-row__track'));
  const fill = /** @type {El} */ (one(track, '.budget-bar-row__fill--expenses'));
  assert.equal(track.getAttribute('aria-hidden'), 'true', 'die Zahl steht daneben, die Bahn ist Zierde');
  assert.match(String(fill.getAttribute('style')), /--bar-scale:\s*[\d.]+/, 'der Anteil steht als Mass am Balken');
  const budget = MASTERS.find((m) => m.page === 'budget' && m.root.querySelector('.budget-bar-row__track'));
  assert.ok(budget, 'Reichweite: die Kategoriezeile');
  const twin = /** @type {El} */ (one(budget.root, '.budget-bar-row__track'));
  for (const prop of ['background-color', 'height', 'block-size', 'border-radius', 'overflow']) assert.equal(val(css, track, prop, DESKTOP), val(css, twin, prop, DESKTOP), prop);
  assert.equal(val(css, track, 'background-color', DESKTOP), token('--color-fill-well'));
  const label = /** @type {El} */ (one(subs.root, '.subscriptions-chart-row__label'));
  assert.ok(!/nowrap/.test(String(val(css, label, 'white-space', PHONE))) && val(css, label, 'text-overflow', PHONE) !== 'ellipsis', 'der Name bricht um');
});

test('R23 D13: der Kalender bleibt ab 1600px auf der Inhaltsspalte (Titelkante wie jedes Modul)', () => {
  // Kopf und Rahmen rueckten auf den Seitenrand: Titel bei 1920 auf x 252 statt 430.
  const cal = master('calendar', 'admin-week');
  const env = at(DESKTOP, { width: 1920 });
  const css = appCss(cal.sheet);
  const frame = /** @type {El} */ (one(cal.root, '.calendar-page.has-cal-sidebar .cal-frame'));
  assert.notEqual(val(css, frame, 'display', env, { containers: { 'cal-page': 1668 } }), null, 'Vorbedingung: die Seitenleiste steht');
  const notes = master('notes');
  const column = val(appCss(notes.sheet), /** @type {El} */ (one(notes.root, '.page-toolbar')), 'padding-left', env);
  assert.equal(val(css, /** @type {El} */ (one(cal.root, '.page-toolbar')), 'padding-left', env, { containers: { 'cal-page': 1668 } }), column, 'der Kopf');
  assert.equal(val(css, frame, 'padding-left', env, { containers: { 'cal-page': 1668 } }), column, 'der Rahmen');
});

test('R23 D13: Wochenplan - Rezepte als Leiste direkt unter dem Plan, schmal der Typ als Zeilenkopf und sieben Tage ab 128px', () => {
  const m = master('meals');
  const css = appCss(m.sheet);
  const NARROW = { containers: { 'meals-board': 1000 } };
  const BROAD = { containers: { 'meals-board': 1200 } };
  /** @param {string} sel */
  const $ = (sel) => /** @type {El} */ (one(m.root, sel));
  for (const board of [NARROW, BROAD]) {
    const read = ['grid-template-columns', 'grid-template-rows', 'align-content'].map((p) => val(css, $('.meals-layout'), p, DESKTOP, board));
    assert.deepEqual(read, ['minmax(0, 1fr)', 'minmax(0, max-content) auto', 'start'], 'EINE Spalte; beide Zeilen stehen oben zusammen, die Leiste folgt dem Plan');
  }
  assert.match(String(val(css, $('.week-grid'), 'grid-template-columns', DESKTOP, NARROW)), /^0 repeat\(7, minmax\(128px, 1fr\)\)$/);
  assert.equal(val(css, $('.week-gutter-label'), 'grid-column', DESKTOP, NARROW), '1 / -1', 'der Typ steht ueber seiner Reihe');
  assert.notEqual(val(css, $('.week-gutter-label'), 'grid-column', DESKTOP, BROAD), '1 / -1', 'Gegenprobe: breit steht er daneben');
});

test('R24 S13-F1: das Wochenraster ist so hoch wie sein Inhalt (1024x768 ohne Hochscrollen)', () => {
  // Gemessen vorher bei 1024x768: Woche 684px in 611px Port. Hoehen, die nicht aus dem Inhalt kamen: 72px Slot,
  // Aktionsleiste ohne Knopf, 20px Typzeile, 16er-Polster in der 128px-Spalte, 32px Seitenpolster.
  const m = master('meals');
  const css = appCss(m.sheet);
  const env = { ...at(DESKTOP, { width: 1024 }), viewportHeight: 768 };
  const board = { containers: { 'meals-board': 760 } };
  /** @param {string} sel @param {string} prop */
  const read = (sel, prop) => len(val(css, /** @type {El} */ (one(m.root, sel)), prop, env, board) ?? '0px');
  assert.equal(read('.week-grid .meal-slot', 'min-height'), len(token('--target-lg')), 'der Slot traegt nur die Hoehe seines Plus');
  /** Oben, seitlich, unten. @param {string} sel */
  const pad = (sel) => ['top', 'right', 'bottom', 'left'].map((side) => read(sel, `padding-${side}`));
  assert.deepEqual(pad('.week-grid .meal-card__open'), [12, 12, 0, 12]);
  const filled = '.week-grid .meal-card__actions';
  assert.deepEqual(pad(filled), [0, 12, 12, 12]);
  const actions = /** @type {El[]} */ ([...m.root.querySelectorAll(filled)]);
  const bare = actions.find((el) => !el.children.length);
  assert.ok(bare, 'Reichweite: eine Leiste ohne Knopf');
  assert.equal(len(val(css, bare, 'margin-top', env, board)), 0, 'eine Leiste ohne Knopf haelt keinen Abstand');
  const layout = /** @type {El} */ (one(m.root, '.meals-layout'));
  const had = layout.classList.contains('meals-layout--rail-hidden');
  layout.classList.add('meals-layout--rail-hidden');
  try { assert.equal(read('.meals-layout', 'padding-bottom'), 16); } finally { if (!had) layout.classList.remove('meals-layout--rail-hidden'); }
  assert.equal(val(css, /** @type {El} */ (one(m.root, '.week-gutter-label')), 'min-height', env, board), null, 'die Typzeile ist so hoch wie ihr Wort');
  assert.equal(read('.week-grid .meal-slot', 'margin-top'), 20);
  assert.equal(read('.week-grid .day-header', 'padding-top'), 8);
});

test('R24 S9: Karte am Board - Titel bis drei Zeilen, beide Zeichen in einem Ton, der Tageskopf mit ruhigem Plus', () => {
  const m = master('meals');
  const css = appCss(m.sheet);
  /** @param {string} sel */
  const $ = (sel) => /** @type {El} */ (one(m.root, sel));
  const quiet = token('--color-text-secondary');
  assert.equal(val(css, $('.meal-card__title-text'), '-webkit-line-clamp', DESKTOP), '3');
  for (const sel of ['.meal-card__action-btn--shopping', '.meal-card__action-btn--recipe']) assert.equal(val(css, $(sel), 'color', DESKTOP), quiet, sel);
  const add = $('.day-header > .day-add');
  assert.deepEqual([val(css, add, 'display', PHONE), val(css, add, 'margin-left', PHONE), val(css, add, 'color', PHONE)], ['flex', 'auto', quiet], 'das Plus steht am Telefon ruhig am Ende');
  for (const env of [PHONE, DESKTOP]) assert.notEqual(val(css, $('.day-header__date'), 'margin-left', env), 'auto', 'Tag und Datum stehen zusammen vorn');
});

test('R24 G2-Belohnungen-P2-1: eine Anfrage traegt EINE sichtbare Handlung, nie gefuellt; Ablehnen steht im Mehr', () => {
  const hits = drawing('[data-decide="fulfill"]', (m) => m.page === 'rewards');
  assert.ok(hits.length, 'Reichweite: offene Anfragen');
  for (const { m, els } of hits) {
    for (const go of els) {
      const row = /** @type {El} */ (go.closest('.rw-pending'));
      assert.ok(row, `${m.state}: die Anfrage ist eine Zeile`);
      const menu = [...row.querySelectorAll('[role="menuitem"]')];
      const shown = /** @type {El[]} */ ([...row.querySelectorAll('button')]).filter((b) => !menu.includes(b));
      assert.deepEqual(shown.filter((b) => !b.classList.contains('row-action--more')).map((b) => b.getAttribute('data-decide')), ['fulfill'], `${m.state}: eine Handlung und der Mehr-Knopf`);
      assert.ok(go.classList.contains('btn--secondary'), 'der Primaer ist der FAB');
      assert.ok(menu.some((b) => b.getAttribute('data-decide') === 'reject'), `${m.state}: Ablehnen im Zeilenmenue`);
    }
  }
});

test('R23 D13: Aufteilung mobil - die offene Gruppensuche nimmt die zweite Zeile', () => {
  const m = master('split-expenses');
  const css = appCss(m.sheet);
  const search = /** @type {El} */ (one(m.root, '.split-panel-head label.split-search'));
  const input = /** @type {El} */ (one(search, 'input'));
  const states = {
    fokussiert: live(new Map([[search, new Set(['focus-within'])], [input, new Set(['placeholder-shown'])]])),
    'mit Begriff': live(),
  };
  for (const [what, state] of Object.entries(states)) assert.deepEqual(['flex-grow', 'flex-shrink', 'flex-basis'].map((p) => val(css, search, p, PHONE, { state })), ['1', '0', '100%'], what);
});

test('R24 G0-Inv-5 / G4-Notizen-P3-2: die Notizkarte hat den Kartenradius, ihr Checklisten-Ring 20px', () => {
  const css = appCss('notes.css');
  const m = master('notes');
  assert.equal(val(css, /** @type {El} */ (one(m.root, '.note-card')), 'border-radius', DESKTOP), token('--radius-lg'));
  const box = elementOf(parseHtml('<article class="note-card"><button class="note-md-box"></button></article>'), '.note-md-box');
  assert.equal(len(val(css, box, 'font-size', DESKTOP)), 20, 'der Haken in em waechst mit');
});

// ------------------------------------------------------------------
// Herkunft, Felder und Knopfzeilen auf jeder gezeichneten Seite
// ------------------------------------------------------------------

test('ein Siegel nennt seine Herkunft, und jede Seite hat hoechstens einen Absender im Kopf', () => {
  // `.module-seal` selbst setzt den geerbten Modulton als Voreinstellung: das ist keine Herkunft.
  // Es zaehlt der Ton am Element oder die Regel des Traegers.
  /** @param {ReturnType<typeof appCss>} css @param {El} el */
  const named = (css, el) => /--seal-accent\s*:/.test(el.getAttribute('style') ?? '')
    || css.rules.some((r) => r.decls.some((d) => d.prop === '--seal-accent')
      && r.selectors.some((s) => s.trim() !== '.module-seal' && !/::/.test(s) && matchesComplex(s, /** @type {any} */ (el), /** @type {any} */ (live()))));
  const probe = parseHtml('<span class="module-seal"></span><span class="module-seal" style="--seal-accent: red"></span><span class="module-seal wall-row__seal"></span>');
  assert.deepEqual([...probe.querySelectorAll('.module-seal')].map((el) => named(appCss('dashboard.css'), /** @type {El} */ (el))), [false, true, true], 'Gegenprobe: nackt, inline, ueber den Traeger');
  const nameless = new Set();
  let seals = 0;
  for (const { m, els } of drawing('.module-seal:not(.module-seal--head)')) {
    // Die Abzuege der Shell zeigen die Uebersicht und nennen kein eigenes Blatt.
    const css = appCss(m.page === 'shell' ? 'dashboard.css' : m.sheet);
    for (const el of els) {
      seals += 1;
      if (!named(css, el)) nameless.add(`${m.page}: ${nameOf(el)}`);
    }
  }
  assert.ok(seals >= 400, `Reichweite: ${seals} Siegel`);
  assert.deepEqual([...nameless], [], 'an einer Mischstelle benennt jedes Siegel sein Modul (--seal-accent)');
  const heads = drawing('.module-seal--head');
  assert.ok(pagesOf(heads).length >= 5, `Reichweite: ${pagesOf(heads)}`);
  // Zwei Traeger des Kopf-Siegels: der Titel und die Gruppenleiste. Beide auf einer Seite hiesse zweimal Absender.
  assert.deepEqual(heads.filter(({ els }) => els.length > 1).map(({ m }) => `${m.page}/${m.state}`), []);
});

test('ein Personenzeichen steht nur an einem Siegel', () => {
  // Ob es ueberhaupt erscheint (Person vorhanden, Haushalt > 1), entscheidet utils/seal-pair.ts: test:initials.
  const marks = drawing('.seal-pair__who');
  assert.ok(marks.flatMap(({ els }) => els).length >= 50, 'Reichweite');
  for (const { m, els } of marks) {
    for (const el of els) {
      const pair = /** @type {El} */ (el.parentElement);
      assert.ok(pair.classList.contains('seal-pair') && pair.children.some((c) => c.classList.contains('module-seal')), `${m.page}: ${nameOf(el)} ohne Siegel`);
    }
  }
});

/** Das Zeichen in `host`: die eigene Zeichnung (gleich in welcher Reihenfolge der Attribute) oder der Name bei Lucide. @param {El} host */
function glyph(host) {
  const svg = host.querySelector('svg');
  if (svg) return JSON.stringify([...svg.descendants()].map((el) => [el.tag, [...el.attrs].sort()]));
  return host.querySelector('[data-lucide]')?.getAttribute('data-lucide') ?? null;
}

test('ein Modul fuehrt EIN Zeichen: in der Leiste, im Kachelkopf und in den Einstellungen dasselbe', async () => {
  // Notizen war einmal in der Leiste ein Zettel und im Kachelkopf eine Stecknadel.
  /** @type {Record<string, string>} */
  const icons = MODULE_ICON;
  /** @param {string} id */
  const drawn = (id) => glyph(/** @type {any} */ (parseHtml(moduleIconHTML(icons[id]))));
  /** @type {string[]} */
  const wrong = [];
  /** @param {string} id @param {El} host @param {string} where */
  const check = (id, host, where) => {
    if (glyph(host) == null || glyph(host) !== drawn(id)) wrong.push(`${where}: ${id}`);
  };
  let tiles = 0;
  for (const { m, els } of drawing('.widget__header .module-seal')) {
    for (const el of els) {
      const id = Object.keys(icons).find((key) => el.closest(`.widget--${key}`));
      if (!id) continue;
      tiles += 1;
      check(id, el, `Kachel (${m.state})`);
    }
  }
  assert.ok(tiles >= 40, `Reichweite: ${tiles} Kacheln`);
  for (const page of ['settings-modules-active', 'settings-modules-navigation']) {
    const rows = master(page).root.querySelectorAll('[data-module-row-id]').filter((row) => (row.getAttribute('data-module-row-id') ?? '') in icons);
    assert.ok(rows.length >= 12, `Reichweite: ${page} mit ${rows.length} Zeilen`);
    for (const row of rows) check(String(row.getAttribute('data-module-row-id')), row, page);
  }
  await withShell({ width: 1280 }, ({ $ }) => {
    const items = $('.nav-sidebar').querySelectorAll('[data-nav-id]').filter((el) => String(el.getAttribute('data-nav-id')) in icons);
    assert.ok(items.length >= 9, `Reichweite: ${items.length} Ziele`);
    for (const item of items) check(String(item.getAttribute('data-nav-id')), item, 'Seitenleiste');
  });
  assert.deepEqual([...new Set(wrong)], []);
});

test('ein versteckter Datei-Input ohne <label for> ist benannt und ausser Tab-Folge', () => {
  // Der sichtbare Knopf daneben oeffnet ihn; ohne beides steht die Tastatur auf einem unsichtbaren, namenlosen Ziel.
  const loose = new Set();
  const pages = new Set();
  for (const { m, els } of drawing('input[type="file"].sr-only')) {
    for (const el of els) {
      pages.add(m.page);
      if (el.id && m.root.querySelector(`label[for="${el.id}"]`)) continue;
      const named = String(el.getAttribute('aria-label') ?? '').trim() || el.getAttribute('aria-labelledby');
      if (!named || el.getAttribute('tabindex') !== '-1') loose.add(`${m.page}: ${nameOf(el)}`);
    }
  }
  assert.ok(pages.size >= 12, `Reichweite: ${[...pages]}`);
  assert.deepEqual([...loose], []);
});

test('ein Formularfeld traegt nur form-Klassen, die ein Stylesheet kennt', () => {
  // `form-select` stand an zwoelf Feldern und in keinem Blatt: sie fielen auf die Browservorgabe zurueck (19px hoch).
  /** @type {Map<string, Set<string>>} */
  const known = new Map();
  const unknown = new Set();
  let fields = 0;
  for (const { m, els } of drawing('select[class], input[class], textarea[class]')) {
    if (!known.has(m.sheet)) known.set(m.sheet, new Set(appCss(m.sheet).rules.flatMap((r) => r.selector.match(/\.[A-Za-z_][\w-]*/g) ?? []).map((c) => c.slice(1))));
    for (const el of els) {
      for (const name of el.className.split(/\s+/).filter((c) => c.startsWith('form-'))) {
        fields += 1;
        if (!known.get(m.sheet)?.has(name)) unknown.add(`${m.page}: <${el.tag} class="${name}">`);
      }
    }
  }
  assert.ok(fields >= 300, `Reichweite: ${fields} Felder`);
  assert.deepEqual([...unknown], []);
});

test('jede rechtsbuendige Knopfzeile sagt, ob sie umbricht, und ein Dialogknopf bricht seinen Text um (#872)', () => {
  // Ohne flex-wrap waechst die Zeile nach links aus ihrem Rahmen, und der Rahmen schneidet sie ab.
  const silent = new Set();
  const rows = new Set();
  const stiff = new Set();
  let buttons = 0;
  // Eine Knopfzeile ohne Abzug steht hier gebaut: viele gibt es nur in Dialogen, die kein Zustand oeffnet.
  const drawnClasses = new Set(MASTERS.flatMap((m) => [...m.root.descendants()].flatMap((el) => [...el.classList])));
  let built = 0;
  for (const own of new Set(MASTERS.map((m) => m.sheet))) {
    const css = appCss(own);
    const names = new Set(css.rules.filter((r) => r.decls.some((d) => d.prop === 'justify-content' && /end/.test(d.value)))
      .flatMap((r) => r.selectors).flatMap((s) => s.match(/\.[\w-]*(?:footer|actions)\b(?![\w-])/g) ?? []));
    for (const name of names) {
      if (drawnClasses.has(name.slice(1))) continue;
      const row = elementOf(`<div class="${name.slice(1)}"><button class="btn">Speichern</button></div>`, 'div');
      for (const env of [PHONE, DESKTOP]) {
        if (!/flex/.test(val(css, row, 'display', env) ?? '') || !/end/.test(val(css, row, 'justify-content', env) ?? '')) continue;
        built += 1;
        rows.add(row.className);
        if (val(css, row, 'flex-wrap', env) == null) silent.add(`${own}: ${name}`);
      }
      if (/^\.modal-/.test(name) && val(css, /** @type {El} */ (one(row, '.btn')), 'white-space', PHONE) !== 'normal') stiff.add(`${own}: ${name} .btn`);
    }
  }
  assert.ok(built >= 12 && ['budget-inline-modal__footer', 'modal-actions'].every((name) => rows.has(name)), `Reichweite: ${built} gebaute Zeilen, ${[...rows]}`);
  for (const m of MASTERS) {
    const css = appCss(m.sheet);
    for (const env of [PHONE, DESKTOP]) {
      for (const el of candidates(css, /** @type {any} */ (m.root), 'justify-content', /end/)) {
        if (!/(?:footer|actions)\b/.test(el.className) || !/flex/.test(val(css, el, 'display', env) ?? '') || !/end/.test(val(css, el, 'justify-content', env) ?? '')) continue;
        // Eine Reihe aus Symbolknoepfen hat feste Breiten; #872 sind Knoepfe mit Text.
        if (!el.querySelectorAll('button, a').some((b) => b.textContent.trim())) continue;
        rows.add(el.className);
        if (val(css, el, 'flex-wrap', env) == null) silent.add(`${m.page}: ${nameOf(el)}`);
      }
    }
    for (const row of m.root.querySelectorAll('.modal-panel__footer, .modal-actions')) {
      for (const group of row.children.filter((el) => el.tag === 'div')) {
        // Die einreihige Fusszeile (--one-row) bricht nicht um, sie schrumpft: Gruppe und beschriftete Knoepfe duerfen unter ihre Textbreite.
        const shrinks = val(css, group, 'min-width', PHONE) === '0' && group.querySelectorAll('.btn:not(.btn--icon)')
          .filter((b) => !b.classList.contains('modal-panel__delete'))
          .every((b) => val(css, b, 'min-width', PHONE) === '0' && val(css, b, 'overflow-wrap', PHONE) === 'anywhere');
        if (val(css, group, 'flex-wrap', PHONE) !== 'wrap' && !shrinks) stiff.add(`${m.page}: ${nameOf(group)}`);
      }
      for (const btn of row.querySelectorAll('.btn')) {
        buttons += 1;
        if (val(css, btn, 'white-space', PHONE) !== 'normal') stiff.add(`${m.page}: ${nameOf(btn)}`);
      }
    }
  }
  assert.ok(rows.size >= 12, `Reichweite: ${rows.size} Knopfzeilen`);
  assert.ok(buttons >= 100, `Reichweite: ${buttons} Dialogknoepfe`);
  assert.deepEqual([...silent], [], 'eine rechtsbuendige Knopfzeile ohne flex-wrap');
  assert.deepEqual([...stiff], [], 'ein zu breiter Knopf im Dialog wird abgeschnitten');
});

test('das aktive Segment ist ueberall dieselbe Pille: Flaeche, Schatten und Tinte zusammen', () => {
  const lift = token('--seg-active-shadow');
  const well = token('--seg-active-bg');
  const halves = new Set();
  const filled = new Set();
  let pills = 0;
  for (const m of MASTERS) {
    const css = appCss(m.sheet);
    const env = m.env;
    for (const el of candidates(css, /** @type {any} */ (m.root), 'background-color', /--seg-active-bg/)) {
      if (val(css, el, 'background-color', env) !== well) continue;
      pills += 1;
      const text = val(css, el, 'pointer-events', env) !== 'none';
      if (val(css, el, 'box-shadow', env) !== lift) halves.add(`${m.page}: ${nameOf(el)} ohne Schatten`);
      if (text && !/^color-mix\(in srgb, .+ 70%, .+\)$/.test(val(css, el, 'color', env) ?? '')) halves.add(`${m.page}: ${nameOf(el)} ohne Tinte`);
    }
    // Der Vollton gehoert dem Filter-Chip, nicht dem Umschalter.
    for (const el of m.root.querySelectorAll('.segmented__item.is-active, .sub-tab--active, .list-tab--active')) {
      if (val(css, el, 'color', env) === token('--color-ink-on-vivid')) filled.add(`${m.page}: ${nameOf(el)}`);
    }
  }
  assert.ok(pills >= 40, `Reichweite: ${pills} Pillen`);
  assert.deepEqual([...halves], []);
  assert.deepEqual([...filled], []);
});

test('Kueche: ein leerer Platz verschwindet am Telefon, und am Desktop schneidet das Raster keine Karte ab', () => {
  const m = master('meals');
  const css = appCss(m.sheet);
  const slots = m.root.querySelectorAll('.meal-slot');
  const empty = slots.filter((el) => el.classList.contains('meal-slot--empty'));
  assert.ok(empty.length >= 10 && empty.length < slots.length, `Reichweite: ${empty.length} von ${slots.length} leer`);
  for (const el of slots) {
    assert.equal(val(css, el, 'display', PHONE) === 'none', empty.includes(el), `am Telefon: ${nameOf(el)}`);
    // Der Radius-Beschnitt gehoert an das Kind, das eine Flaeche an die Ecke malt.
    for (const env of [PHONE, DESKTOP]) assert.doesNotMatch(`${val(css, el, 'overflow', env)} ${val(css, el, 'overflow-x', env)} ${val(css, el, 'overflow-y', env)}`, /hidden|clip/, nameOf(el));
  }
  // Mit auto-Zeilen war der Platz nur so hoch wie seine Mindesthoehe: bei 650px Fensterhoehe 27 Karten abgeschnitten.
  assert.equal(val(css, /** @type {El} */ (one(m.root, '.week-grid')), 'grid-auto-rows', DESKTOP), 'min-content');
});

test('beide Leisten zeigen die Modultoene als Legende, und der aktive Eintrag spricht mit der Stimme', async () => {
  // Bis 2026-08-17 hing die Legende an einem Breakpoint: am Telefon waren alle Zeichen grau.
  const css = appCss('');
  for (const [width, sel, env] of /** @type {const} */ ([[1280, '.nav-sidebar', DESKTOP], [390, '.nav-bottom', PHONE]])) {
    await withShell({ width, path: '/tasks' }, ({ $, updateNav }) => {
      updateNav('/tasks');
      /** @type {El[]} */
      const items = $(sel).querySelectorAll('.nav-item');
      // Den Modulton setzt die Shell per style.setProperty; die Kaskade liest das Attribut.
      for (const item of items) item.setAttribute('style', [.../** @type {any} */ (item).style.props].map(([k, v]) => `${k}: ${v}`).join('; '));
      const tones = new Set();
      let current = 0;
      for (const item of items) {
        // Das Zeichen erbt von seiner Mulde, wenn es selbst keine Farbe traegt.
        const well = item.querySelector('.nav-item__icon-well');
        if (!well) continue; // die Kontozeile traegt ein Portraet
        const icon = item.querySelector('.nav-item__icon');
        const color = (icon && val(css, icon, 'color', env)) ?? val(css, well, 'color', env);
        const own = val(css, item, '--item-module-accent', env);
        if (item.getAttribute('aria-current') === 'page') {
          current += 1;
          assert.equal(color, token('--color-accent'), `${sel}: der aktive Eintrag`);
        } else if (own) {
          tones.add(color);
          assert.equal(color, own, `${sel}: ${item.getAttribute('data-nav-id')}`);
        }
        // Text braucht 4,5:1, und sieben der neun Familientoene reissen das auf der Kapsel.
        const label = item.querySelector('.nav-item__label');
        if (label && own) assert.notEqual(val(css, label, 'color', env), own, `${sel}: das Label bleibt Text in Textfarbe`);
      }
      assert.equal(current, 1, `Reichweite: ${sel} hat einen aktiven Eintrag`);
      assert.ok(tones.size >= (width === 390 ? 2 : 9), `Reichweite: ${sel} mit ${tones.size} Toenen`);
    });
  }
});

test('Aufgaben: der Mehr-Knopf der Zeile steht auf jedem Geraet, und der einer Teilaufgabe ist ein volles Ziel (#925, #748)', () => {
  // Unter 640px war er einmal weg; die erste Teilaufgabe liess sich dort nicht anlegen (R18/D6).
  const rows = drawing('.task-card__inline-action');
  assert.ok(rows.flatMap(({ els }) => els).length >= 20, 'Reichweite');
  for (const { m, css, els } of rows) {
    for (const el of els) {
      for (const env of [PHONE, WIDE, DESKTOP]) assert.notEqual(val(css, el, 'display', env), 'none', `${m.page}/${m.state} ${env.viewport}px`);
    }
  }
  const actions = drawing('.subtask-item__action');
  assert.ok(actions.length > 0, 'Reichweite: Teilaufgaben mit Aktion');
  for (const { css, els } of actions) for (const el of els) assert.ok(px(val(css, el, 'min-height', PHONE)) >= 44, nameOf(el));
});

test('die Shell traegt die beiden Live-Regionen der Meldungen, hoeflich und dringend', async () => {
  // Der Toast selbst hat bewusst keine Rolle (test:toast-show): ohne diese beiden sagt ihn kein Screenreader an.
  await withShell({ width: 390 }, ({ $ }) => {
    const regions = Object.entries(TOAST_SURFACES).map(([kind, id]) => [kind, $(`#${id}`)?.getAttribute('aria-live')]);
    assert.deepEqual(regions, [['polite', 'polite'], ['assertive', 'assertive']]);
  });
});

// ------------------------------------------------------------------
// Die Wand
// ------------------------------------------------------------------

test('Wand: Groessen haengen an der knappen Seite, und hochkant traegt eine Zeile zwei Titelzeilen', () => {
  const HEIGHT = /(?<![\w.])(?:\d*\.)?\d+[dsl]?vh\b/i;
  const css = appCss('dashboard.css');
  const tall = [...new Set(css.rules.flatMap((r) => r.decls.filter((d) => HEIGHT.test(d.value)).map((d) => d.prop)))];
  assert.ok(tall.length > 0, 'Reichweite: das Blatt kennt Hoehen-Einheiten');
  /** Quer und hochkant dieselbe Tafel. @param {string} orientation @returns {Env} */
  const turned = (orientation) => ({ ...DESKTOP, media: { ...DESKTOP.media, orientation } });
  for (const state of ['admin-wall', 'admin-wall-timer']) {
    const wall = /** @type {El} */ (one(master('dashboard', state).root, '.dashboard--wall'));
    // vh wuechse hochkant mit der langen Seite. Nur die ganze Bildschirmhoehe ist keine Skala.
    /** @param {El} root */
    const scaled = (root) => tall.flatMap((prop) => candidates(css, /** @type {any} */ (root), prop, HEIGHT)
      .filter((el) => !(/^(?:min-|max-)?height$/.test(prop) && /^100[ds]vh$/.test(val(css, /** @type {El} */ (el), prop, DESKTOP) ?? '')))
      .map((el) => `${nameOf(el)} ${prop}`));
    assert.deepEqual(scaled(wall), [], state);
    // Was dieser Zustand nicht zeigt (Haken, Fehler, Zeilentoene): jede Wandklasse des Blatts einmal, in der Wand gebaut.
    // Der Ladeplatz ist ausgenommen: 40vh Leerraum um den Spinner, solange noch keine Zeile steht, keine Groesse einer Zeile.
    const names = new Set(css.rules.flatMap((r) => r.selectors).flatMap((s) => s.match(/\.wall[-_][\w-]+/g) ?? []).map((s) => s.slice(1)).filter((name) => name !== 'wall__loading'));
    assert.ok(names.size >= 60 && names.has('wall-tick'), `Reichweite: ${names.size} Wandklassen`);
    const board = elementOf(`<div class="dashboard dashboard--wall">${[...names].map((name) => `<div class="${name}"></div>`).join('')}<div class="wall-who__task wall-who__task--tick"><button class="wall-tick"></button></div></div>`, '.dashboard--wall');
    assert.deepEqual(scaled(/** @type {El} */ (board)), []);
    /** @param {string} sel @param {string} prop @param {string} orientation */
    const read = (sel, prop, orientation) => val(css, /** @type {El} */ (one(wall, sel)), prop, turned(orientation));
    assert.deepEqual([read('.wall-row__title', '-webkit-line-clamp', 'landscape'), read('.wall-row__title', '-webkit-line-clamp', 'portrait')], ['1', '2'], state);
    assert.deepEqual([read('.wall-weather__desc', 'white-space', 'landscape'), read('.wall-weather__desc', 'white-space', 'portrait')], ['nowrap', 'normal'], 'die Wetterzeile bricht nur hochkant um');
    assert.equal(read('.wall-weather__desc', '-webkit-line-clamp', 'portrait'), '2');
  }
});

test('Wand: Leisten und Plus-Knopf treten ab, der Knopf verschwindet aus dem Dokument', async () => {
  const css = appCss('dashboard.css');
  for (const wall of [true, false]) {
    await withShell({ width: 1280, wall }, ({ $ }) => {
      for (const env of [PHONE, DESKTOP]) {
        const shown = ['.nav-sidebar', '.nav-bottom'].filter((sel) => val(css, $(sel), 'display', env) !== 'none');
        assert.equal(shown.length, wall ? 0 : 1, `${env.viewport}px, Wand ${wall ? 'an' : 'aus'}: ${shown}`);
      }
    });
  }
  // Per CSS versteckt war er schon einmal unerreichbar (#634): die Uebersicht nimmt ihn heraus.
  for (const wall of [true, false]) {
    await withOverview({ width: 1280, wall, user: { id: 1, role: 'admin' } }, ({ doc }) => {
      assert.equal(doc.querySelectorAll('.page-fab').length > 0, !wall, `Wand ${wall ? 'an' : 'aus'}`);
    });
  }
});

// ------------------------------------------------------------------
// Lange Listen: was ausser Sicht ist, rechnet der Browser erst spaeter
// ------------------------------------------------------------------

/**
 * `live()`, in dem `:nth-child()` antwortet und `far` als `index`-tes Kind zaehlt: ein Abzug hat selten zwanzig Zeilen.
 * @param {El} far @param {number} index
 */
function standingAt(far, index) {
  const base = live();
  /** @type {(el: any, name: string, arg?: string) => boolean} */
  return (el, name, arg) => {
    if (name !== 'nth-child') return base(el, name, arg);
    const place = el === far ? index : el.parentElement.children.indexOf(el) + 1;
    const from = /^n\s*\+\s*(\d+)$/.exec(arg ?? '');
    return from ? place >= Number(from[1]) : place === Number(arg);
  };
}
/** Ein Browser ohne `contain-intrinsic-size: auto none` (Chrome 105 bis 116). @param {string} condition */
const NO_AUTO_NONE = (condition) => !/contain-intrinsic-size/.test(condition);
/**
 * Ob `el` an Stelle `index` aufgeschoben ist, und mit welcher Platzhalterhoehe.
 * @param {ReturnType<typeof appCss>} css @param {El} el @param {number} index @param {Env} env @param {Record<string, number>} [containers]
 */
function deferred(css, el, index, env, containers = {}) {
  const state = standingAt(el, index);
  const read = (/** @type {string} */ prop, more = {}) => css.value(el, prop, { env: { ...within(css, env, containers), ...more }, state });
  if (read('content-visibility') !== 'auto') return null;
  assert.notEqual(read('content-visibility', { supports: NO_AUTO_NONE }), 'auto', `${nameOf(el)}: ohne gemerkte Hoehe wird nicht aufgeschoben`);
  const size = /^auto none auto (.+)$/.exec(read('contain-intrinsic-size') ?? '');
  assert.ok(size, `${nameOf(el)}: ohne gemerkte Hoehe springt der Bildlaufbalken`);
  return len(size[1]);
}

test('R22 D4: lange Listen schieben ihre Zeilen erst ab der zwanzigsten auf, der Platzhalter ist die Content-Box der Zeile', () => {
  const NARROW = at(DESKTOP, { width: 700 });
  /** Seite, Zeile, gemessene Content-Box, Fenster, Containerbreiten. @type {[string, string, number | null, Env, Record<string, number>?][]} */
  const ROWS = [
    ['contacts', '.contact-group__list > .contact-item', 48, PHONE],
    ['contacts', '.contact-group__list > .contact-item', 48, DESKTOP],
    ['recipes', '.recipes-list .recipe-row-item', 64, PHONE],
    ['budget', '.budget-list > .list-row', 45, PHONE],
    ['budget', '.budget-ledger-section__rows > .list-row', 45, PHONE],
    // Dokumente nur im breiten Traeger: darunter brechen Titel auf zwei Zeilen.
    ['documents', '.documents-list--list > .document-row', 48, DESKTOP, { 'list-rows': 480 }],
    ['documents', '.documents-list--list > .document-row', null, DESKTOP, { 'list-rows': 479 }],
    ['tasks', '.task-group .row-carrier > .swipe-row', 64, PHONE],
    ['tasks', '.task-group .row-carrier > .swipe-row', 80, NARROW],
    // F4.8: neben der Detailspalte bricht der Titel um; die Bahn entscheidet, nicht das Fenster.
    ['tasks', '.task-group .row-carrier > .swipe-row', 101, DESKTOP, { 'list-rows': 440 }],
    ['tasks', '.task-group .row-carrier > .swipe-row', 80, DESKTOP, { 'list-rows': 441 }],
    // Der Einkauf in jeder Breite: der Platzhalter ist die echte Zeile, keine Kategorie wechselt die Spalte.
    ['shopping', '.items-lanes > .list-group .row-carrier > .swipe-row', 48, PHONE],
    ['shopping', '.items-lanes > .list-group .row-carrier > .swipe-row', 48, DESKTOP, { 'shopping-surface': 1200 }],
  ];
  for (const [page, sel, height, env, containers] of ROWS) {
    const [{ css, els }] = drawing(sel, (m) => m.page === page);
    const what = `${page} ${env.viewport} ${JSON.stringify(containers ?? {})}`;
    assert.equal(deferred(css, els[0], 19, env, containers), null, `${what}: Zeilen in der Falz stehen sofort`);
    assert.equal(deferred(css, els[0], 20, env, containers), height, what);
    if (page === 'budget') assert.ok(len(css.value(els[0], 'overflow-clip-margin', { env, state: standingAt(els[0], 20) })) > 0, `${what}: der Fokusring wuerde an der Zeile abgeschnitten`);
  }
  for (const { m, css, els } of drawing('.note-card', (one) => one.page === 'notes')) assert.equal(deferred(css, els[0], 20, DESKTOP), null, `${m.state}: das Notizraster verteilt nach Hoehe`);
  // #3832: im Auswahlmodus misst die Dokumentzeile ihren Kreis.
  const [{ css, els: [row] }] = drawing('.documents-list--list > .document-row', (m) => m.page === 'documents');
  const list = /** @type {El} */ (row.parentElement);
  list.classList.add('documents-list--selecting');
  try {
    assert.equal(deferred(css, row, 20, DESKTOP, { 'list-rows': 480 }), len(token('--target-base')), 'Auswahlmodus');
  } finally { list.classList.remove('documents-list--selecting'); }
});

test('R22-F F2.1: der Platzhalter einer noch nicht gezeichneten Zeile ist so hoch wie der aufgeschobene', () => {
  /** @type {[string, Env, Record<string, number>?][]} */
  const CASES = [['tasks', PHONE], ['tasks', DESKTOP], ['tasks', DESKTOP, { 'list-rows': 440 }], ['shopping', PHONE], ['shopping', DESKTOP]];
  for (const [page, env, containers = {}] of CASES) {
    const [{ css, els: [row] }] = drawing(page === 'tasks' ? '.task-group .row-carrier > .swipe-row' : '.items-lanes > .list-group .row-carrier > .swipe-row', (m) => m.page === page);
    const carrier = /** @type {El} */ (row.parentElement);
    carrier.insertAdjacentHTML('beforeend', '<div class="row-pending"></div>');
    const pending = /** @type {El} */ (one(carrier, '.row-pending'));
    try {
      assert.equal(val(css, pending, 'box-sizing', env), 'content-box', page);
      assert.equal(len(val(css, pending, 'block-size', env, { containers })), deferred(css, row, 20, env, containers), `${page} ${env.viewport}`);
    } finally { pending.remove(); }
  }
});

test('R21 S8: Gruppen ausser Sicht warten - Agenda, Vorrat, Inventar, Einkauf und Rechte, die erste steht immer', () => {
  /** @type {[string, string, Env, Record<string, number>?][]} */
  const GROUPS = [
    ['calendar', '.agenda-day', PHONE], ['pantry', '.pantry-group', PHONE], ['inventory', '.inventory-list > .list-group', PHONE],
    ['shopping', '.items-lanes > .list-group', PHONE, { 'shopping-surface': 390 }], ['settings-admin-permissions', '.perm-modgroup', DESKTOP],
  ];
  for (const [page, sel, env, containers = {}] of GROUPS) {
    const { css, els } = drawing(sel, (m) => m.page === page).find((hit) => hit.els.length > 1) ?? { css: appCss(), els: /** @type {El[]} */ ([]) };
    assert.ok(els.length > 1, `Reichweite: ${page} zeichnet zwei Gruppen`);
    const first = els.find((el) => el.parentElement?.children.filter((c) => els.includes(/** @type {El} */ (c)))[0] === el);
    const second = els.find((el) => els.includes(/** @type {El} */ (el.previousElementSibling)));
    assert.ok(first && second, page);
    assert.equal(deferred(css, first, 1, env, containers), null, `${page}: die erste Gruppe steht in der Falz`);
    assert.ok(Number(deferred(css, second, 2, env, containers)) > 0, `${page}: die zweite wartet mit einer Hoehe`);
    assert.ok(len(val(css, second, 'overflow-clip-margin', env, { containers })) > 0, `${page}: Schatten und Fokusring des Traegers wuerden abgeschnitten`);
  }
});

test('R22-F F2.2: Einkaufsspalten schieben erst nach dem ersten Bild auf, mit gemerkter Hoehe', () => {
  const [{ css, els }] = drawing('.items-lanes > .list-group', (m) => m.page === 'shopping');
  const second = /** @type {El} */ (els.find((el) => els.includes(/** @type {El} */ (el.previousElementSibling))));
  const lanes = /** @type {El} */ (second.parentElement);
  const containers = { 'shopping-surface': 960 };
  const sized = lanes.classList.contains('is-sized');
  try {
    lanes.classList.remove('is-sized');
    assert.equal(deferred(css, second, 2, DESKTOP, containers), null, 'vor dem ersten Bild gibt es keine gemerkte Hoehe');
    assert.match(val(css, second, 'contain-intrinsic-size', DESKTOP, { containers }) ?? '', /^auto none auto \d+px$/, 'ohne `auto` wechselten Kategorien die Spalte');
    lanes.classList.add('is-sized');
    assert.ok(Number(deferred(css, second, 2, DESKTOP, containers)) > 0);
    assert.equal(deferred(css, /** @type {El} */ (lanes.children[0]), 1, DESKTOP, containers), null, 'die erste Kategorie steht');
  } finally { lanes.classList.toggle('is-sized', sized); }
});

test('DW-P2-4: Kacheln der Uebersicht ausser Sicht warten, die erste Reihe je Spaltenzahl und der Anpassen-Modus nicht', () => {
  const [{ css, els: [tile] }] = drawing('.dashboard__grid > .widget-wrapper', (m) => m.page === 'dashboard');
  const grid = /** @type {El} */ (tile.parentElement);
  const style = tile.getAttribute('style');
  try {
    tile.setAttribute('style', '--tile-block-size: 321px');
    /** Die erste Stelle, ab der Kacheln warten. @param {number} width */
    const firstLazy = (width) => [1, 2, 3, 4, 5].find((n) => val(css, tile, 'content-visibility', at(width < 1024 ? PHONE : DESKTOP, { width }), { state: standingAt(tile, n) }) === 'auto');
    assert.deepEqual([390, 767, 768, 1023, 1024, 1440].map(firstLazy), [2, 2, 3, 3, 4, 4]);
    // Ab 768px kennt das Raster die Hoehe aus den Daten; `auto` braechte dort die alte mit.
    assert.equal(deferred(css, tile, 5, PHONE), 321, 'die Hoehe aus dem letzten Bild');
    assert.match(val(css, tile, 'contain-intrinsic-size', DESKTOP, { state: standingAt(tile, 5) }) ?? '', /^auto none calc\(/, 'mit Spalten aus den Zeilen der Kachel');
    assert.ok(len(val(css, tile, 'overflow-clip-margin', DESKTOP, { state: standingAt(tile, 5) })) > 0, 'der Kartenschatten wuerde abgeschnitten');
    tile.setAttribute('style', '');
    assert.equal(deferred(css, tile, 5, PHONE), 240, 'ohne sie der Schaetzwert');
    grid.classList.add('dashboard__grid--editing');
    assert.equal(deferred(css, tile, 5, PHONE), null, 'Leisten und Menues ragen ueber die Kachel');
  } finally {
    grid.classList.remove('dashboard__grid--editing');
    if (style == null) tile.removeAttribute('style'); else tile.setAttribute('style', style);
  }
});

// ------------------------------------------------------------------
// Critique R19 bis R24: Zeilen, Blaetter, Zustaende
// ------------------------------------------------------------------

test('D5: die Schnellzeile des Einkaufs traegt die Kapsel und den Fuellton der Suche, auch im Fokus', () => {
  const SKIN = ['border-radius', 'background-color', 'border-top-width', 'border-top-color', 'box-shadow', 'outline-width'];
  const { css } = first('shopping', '.quick-add__input');
  const field = elementOf('<input class="page-search__input">', 'input');
  for (const focus of [false, true]) {
    /** @param {El} el */
    const skin = (el) => SKIN.map((p) => val(css, el, p, DESKTOP, { state: live(new Map([[el, new Set(focus ? ['focus', 'focus-visible'] : [])]])) }));
    const want = skin(field);
    assert.equal(want[0], token('--radius-full'));
    if (!focus) assert.equal(want[1], token('--color-fill-field'));
    for (const cls of ['.quick-add__input', '.quick-add__qty', '.quick-add__cat']) assert.deepEqual(skin(first('shopping', cls).el), want, `${cls} ${focus ? 'im Fokus' : 'in Ruhe'}`);
  }
});

test('R22 S9/D15: Schnellzeile und erste Gruppe des Einkaufs - die Kategorie behaelt ihr Wort, am Finger Luft unter dem Kopf', () => {
  const form = first('shopping', '.quick-add__form');
  assert.match(val(form.css, form.el, 'grid-template-columns', DESKTOP) ?? '', /minmax\(8\.5rem, 3fr\)(?: auto)?$/);
  const { css, el: port } = first('shopping', '.shopping-page .list-scroller');
  const page = /** @type {El} */ (port.closest('.shopping-page'));
  const adding = page.classList.contains('shopping-page--adding');
  try {
    page.classList.remove('shopping-page--adding');
    assert.equal(val(css, port, 'padding-block-start', PHONE), token('--space-3'));
    page.classList.add('shopping-page--adding');
    assert.notEqual(val(css, port, 'padding-block-start', PHONE), token('--space-3'), 'die offene Schnellzeile bringt ihre Luft mit');
  } finally { page.classList.toggle('shopping-page--adding', adding); }
});

test('Mehr-Blatt: jede Sektion ist eine benannte Gruppe mit einer Zeilenliste, die Zeile 44px und einzeilig', () => {
  const [{ css, els: groups }] = drawing('.more-sheet__group');
  assert.ok(groups.length >= 3, `Reichweite: ${groups.length} Gruppen`);
  for (const group of groups) {
    const label = group.querySelector('.more-sheet__section-label');
    if (label) assert.deepEqual([group.getAttribute('role'), group.getAttribute('aria-labelledby')], ['group', label.id]);
    assert.equal(group.querySelectorAll('.more-sheet__list').length, 1);
    for (const row of /** @type {El[]} */ ([...group.querySelectorAll('.more-item')])) {
      assert.deepEqual([val(css, row, 'display', PHONE), val(css, row, 'align-items', PHONE)], ['flex', 'center']);
      assert.ok(!/column/.test(val(css, row, 'flex-direction', PHONE) ?? ''), 'keine Kachel');
      assert.equal(len(val(css, row, 'min-block-size', PHONE)), 44);
      assert.equal(val(css, /** @type {El} */ (one(row, '.more-item__label')), 'white-space', PHONE), 'nowrap');
      assert.ok(row.querySelector('[data-lucide="chevron-right"], .lucide-chevron-right'), `${nameOf(row)}: der Pfeil sagt "fuehrt weiter"`);
    }
  }
  assert.equal(val(css, groups[1], 'margin-block-start', PHONE), token('--space-1h'));
  const label = /** @type {El} */ (groups.map((g) => g.querySelector('.more-sheet__section-label')).find(Boolean));
  const side = elementOf('<span class="nav-section-label"></span>', 'span');
  for (const prop of ['font-size', 'font-weight', 'letter-spacing', 'text-transform']) assert.equal(val(css, label, prop, PHONE), val(css, side, prop, PHONE), `${prop}: dieselbe Rolle wie in der Seitenleiste`);
});

test('R22 D14: das Mehr-Blatt bleibt unter der Statusleiste und blendet jede Kante, hinter der Module liegen', () => {
  const [{ css, els: [sheet] }] = drawing('.more-sheet');
  assert.match(val(css, sheet, 'max-block-size', PHONE) ?? '', /safe-area-inset-top/);
  const body = /** @type {El} */ (one(sheet, '.more-sheet__body'));
  const had = body.className;
  try {
    /** @param {string[]} fades */
    const mask = (...fades) => { body.className = ['more-sheet__body', ...fades].join(' '); return val(css, body, 'mask-image', PHONE); };
    const [none, end, start, both] = [mask(), mask('has-fade-end'), mask('has-fade-start'), mask('has-fade-start', 'has-fade-end')];
    for (const fade of [end, start, both]) assert.match(fade ?? '', /^linear-gradient\(to bottom/);
    assert.equal(new Set([none, end, start, both]).size, 4);
  } finally { body.className = had; }
});

test('R22 D14: das gebaute Mehr-Blatt laesst seinen scrollenden Koerper blenden, nach unten', async () => {
  const g = /** @type {any} */ (globalThis);
  const had = g.__scrollFadeStub;
  /** @type {[any, { axis?: string } | undefined][]} */
  const wired = [];
  g.__scrollFadeStub = (/** @type {any} */ el, /** @type {any} */ opts) => { wired.push([el, opts]); };
  try {
    await withShell({}, async () => {
      const { buildMoreSheetBody } = await import('../public/shell/router/more-sheet.ts');
      const [body] = /** @type {any[]} */ (buildMoreSheetBody());
      assert.deepEqual(wired.filter(([el]) => el === body).map(([, opts]) => opts?.axis), ['y']);
    });
  } finally { g.__scrollFadeStub = had; }
});

test('R22 D17: ab 640px laeuft die Metazeile der Aufgabe unter den Avatar', () => {
  const { css, el: stack } = first('tasks', '.task-card__main > .avatar-stack');
  const main = /** @type {El} */ (stack.parentElement);
  const wide = at(DESKTOP, { width: 640 });
  assert.equal(val(css, main, 'display', wide), 'grid');
  assert.equal(val(css, /** @type {El} */ (one(main, '.task-card__body')), 'display', wide), 'contents');
  const meta = elementOf('<div class="task-card__main"><div class="task-card__body"><div class="task-card__meta"></div></div><div class="avatar-stack"></div></div>', '.task-card__meta');
  assert.deepEqual(['grid-column-start', 'grid-column-end'].map((p) => val(css, meta, p, wide)), ['2', '4']);
  assert.deepEqual(['grid-row-start', 'grid-row-end', 'align-self'].map((p) => val(css, stack, p, wide)), ['1', 'span 2', 'start'], 'ueber beiden Zeilen: in einer streckte er sie');
});

test('R22 S9: das Rezept-Detail fluchtet oben mit der Liste und haelt unten denselben Rand', () => {
  const list = first('recipes', '.recipes-list');
  const { css, el: pane } = first('recipes', '.recipes-page .split-view__detail');
  const top = val(css, list.el, 'padding-block-start', DESKTOP);
  assert.ok(len(top) > 0, 'Reichweite: der Auslauf der Liste');
  assert.equal(val(css, pane, 'margin-block-start', DESKTOP), top);
  assert.equal(val(css, pane, 'max-block-size', DESKTOP), `calc(100% - ${token('--space-8')})`);
});

test('R19: die Nadel der Notizkarte zeichnet so gross wie die Zeilenaktion daneben', () => {
  const css = appCss('notes.css');
  const [{ els: pins }] = drawing('.note-card__pin svg');
  for (const pin of pins) {
    const action = /** @type {El} */ (one(/** @type {El} */ (pin.closest('.note-card')), '.row-action svg'));
    for (const prop of ['width', 'height']) {
      assert.ok(val(css, action, prop, DESKTOP), 'Reichweite');
      assert.equal(val(css, pin, prop, DESKTOP), val(css, action, prop, DESKTOP), prop);
    }
  }
});

test('R20: das Einkaufskaestchen traegt die Kante des Abhakkreises', () => {
  const { css, el: box } = first('shopping', '.item-check');
  const ring = elementOf('<button class="check-ring"></button>', '.check-ring');
  const edge = (/** @type {El} */ el, /** @type {string} */ pseudo) => ['border-top-width', 'border-top-style', 'border-top-color'].map((p) => val(css, el, p, DESKTOP, { pseudo }));
  assert.deepEqual(edge(box, 'before'), edge(ring, 'after'));
  assert.equal(edge(box, 'before')[2], token('--color-text-tertiary'), 'der Ton, der 3:1 haelt (test:frontend-audit)');
});

test('R20: der Auswahlmodus nimmt Kapsel, FAB und Wisch-Pfeil weg und toent die gewaehlte Zeile', () => {
  const m = master('shell', 'admin-mobile');
  const css = appCss('tasks.css');
  const page = /** @type {El} */ (one(m.root, '.app-page'));
  page.insertAdjacentHTML('beforeend', '<div class="tasks-page is-selecting" id="probe"><div class="swipe-row"><article class="task-card is-selected"><div class="task-card__main"></div></article></div><div class="swipe-row"><article class="task-card task-card--selected"><div class="task-card__main"></div></article></div></div><div class="shell-bottom-stack" id="stack"></div>');
  const had = page.classList.contains('is-selecting');
  try {
    const nav = /** @type {El} */ (one(m.root, '.nav-bottom'));
    const [open, chosen] = /** @type {El[]} */ ([...page.querySelectorAll('#probe .task-card')]);
    const row = /** @type {El} */ (one(page, '#probe .swipe-row'));
    const fab = elementOf('<div class="app-content"><button class="page-fab"></button></div>', '.page-fab');
    const stack = /** @type {El} */ (one(page, '#stack'));
    const resting = val(css, stack, 'bottom', PHONE);
    assert.notEqual(val(css, nav, 'display', PHONE), 'none');
    page.classList.add('is-selecting');
    assert.ok(len(val(css, stack, 'bottom', PHONE)) < len(resting), 'die Pille rueckt an den Platz der Kapsel');
    assert.equal(val(css, nav, 'display', PHONE), 'none', 'mobil tritt die Kapsel ab');
    nav.insertAdjacentElement('afterend', /** @type {any} */ (fab));
    assert.equal(val(css, fab, 'display', PHONE), 'none', 'und der FAB');
    assert.equal(val(css, row, 'content', PHONE, { pseudo: 'after' }), 'none', 'kein Wisch-Pfeil an einer Zeile, die man waehlt');
    assert.equal(val(css, /** @type {El} */ (one(chosen, '.task-card__main')), 'background-color', PHONE), token('--color-accent-subtle'), 'im App-Akzent getoent (12 % auf der Flaeche)');
    assert.match(['background-color', 'box-shadow', 'border-top-color'].map((p) => val(css, open, p, DESKTOP)).join(), /transparent/, 'die Spalten-Markierung schweigt waehrend der Auswahl');
    fab.remove();
  } finally {
    page.classList.toggle('is-selecting', had);
    for (const sel of ['#probe', '#stack']) page.querySelector(sel)?.remove();
  }
});

test('R20: die Zaehlmarke der Wand waechst vom Gesicht weg, mit Titeln steht sie hinter dem Namen', () => {
  const css = appCss('dashboard.css');
  const count = /** @type {El} */ (one(master('dashboard', 'admin-wall').root, '.wall-who__count'));
  assert.deepEqual(['inset-inline-start', 'inset-inline-end'].map((p) => val(css, count, p, DESKTOP)), [`calc(100% - ${token('--space-3')})`, null]);
  const mark = first('dashboard', '.wall-who__list--tasks .wall-who__mark');
  assert.equal(val(css, mark.el, 'display', DESKTOP), 'contents');
});

test('R20: der Aufklapper des Einnahmeprotokolls hat einen Chevron, der sich dreht, und volle Zielhoehe', () => {
  const { css, el: summary } = first('health', '.health-medlog summary');
  const chevron = /** @type {El} */ (one(summary, '.health-medlog__chevron'));
  const details = /** @type {El} */ (summary.parentElement);
  assert.equal(len(val(css, summary, 'min-height', PHONE)), 48);
  const had = details.hasAttribute('open');
  try {
    details.removeAttribute('open');
    assert.doesNotMatch(val(css, chevron, 'transform', PHONE) ?? '', /180deg/);
    details.setAttribute('open', '');
    assert.match(val(css, chevron, 'transform', PHONE) ?? '', /rotate\(180deg\)/);
  } finally { if (!had) details.removeAttribute('open'); }
});

test('DW-P2-11: die ruhige Zeile haelt ihre Aktion neben dem Satz, und der Satz gibt nach', () => {
  const css = appCss('dashboard.css');
  const row = elementOf('<div class="widget"><div class="widget__empty card-empty-row"><span class="card-empty-row__text"></span><button class="card-empty-row__action"></button></div></div>', '.card-empty-row');
  const health = elementOf(cardEmptyRowHtml('x', { action: { label: 'y' } }), '.card-empty-row');
  for (const [sheet, el] of /** @type {[ReturnType<typeof appCss>, El][]} */ ([[css, row], [appCss('health.css'), health]])) {
    assert.equal(val(sheet, el, 'display', PHONE), 'flex');
    assert.notEqual(val(sheet, el, 'flex-wrap', PHONE), 'wrap');
    const text = /** @type {El} */ (one(el, '.card-empty-row__text'));
    assert.deepEqual(['flex-grow', 'flex-shrink', 'min-inline-size'].map((p) => val(sheet, text, p, PHONE)), ['1', '1', '0']);
    const action = /** @type {El} */ (one(el, '.card-empty-row__action'));
    assert.deepEqual(['flex-shrink', 'white-space'].map((p) => val(sheet, action, p, PHONE)), ['0', 'nowrap']);
  }
});

test('forced colors: Schalter, aktiver Chip, aktives Segment und Fokus im Feld behalten einen sichtbaren Zustand', () => {
  const FORCED = { ...DESKTOP, media: { ...DESKTOP.media, 'forced-colors': 'active' } };
  const css = appCss();
  /** @param {El} el @param {string} prop @param {string[]} [states] @param {string} [pseudo] */
  const read = (el, prop, states = [], pseudo = undefined) => val(css, el, prop, FORCED, { pseudo, state: live(new Map([[el, new Set(states)]])) });
  const SYS = /\b(?:Highlight|ButtonText|CanvasText)\b/;
  /** @param {string} kind @param {string} prop @param {string} [pseudo] */
  const track = (kind, prop, pseudo) => {
    const el = elementOf('<label class="toggle"><input type="checkbox"><span class="toggle__track"></span></label>', '.toggle__track');
    return val(css, el, prop, FORCED, { pseudo, state: live(new Map([[el.previousElementSibling, new Set([kind])]])) });
  };
  assert.match(track('', 'outline-color') ?? '', SYS, 'die Bahn');
  assert.match(track('', 'background-color', 'after') ?? '', SYS, 'der Knopf');
  assert.deepEqual([track('checked', 'background-color'), track('checked', 'background-color', 'after')], ['Highlight', 'HighlightText'], 'an');
  assert.equal(track('disabled', 'outline-color'), 'GrayText', 'gesperrt');
  for (const cls of ['form-input', 'input']) assert.match(read(elementOf(`<input class="${cls}">`, 'input'), 'outline-color', ['focus']) ?? '', /Highlight/, `.${cls} im Fokus`);
  // Ohne `forced-color-adjust: none` legt Chrome eine Canvas-Flaeche hinter den Text; damit braucht auch der Ring eine Systemfarbe.
  for (const markup of ['<button class="filter-chip filter-chip--active"></button>', '<button class="sub-tab sub-tab--active"></button>', '<div class="has-seg-indicator"><button data-seg-active></button></div>']) {
    const el = elementOf(markup, 'button');
    assert.deepEqual([read(el, 'forced-color-adjust'), read(el, 'background-color'), read(el, 'color')], ['none', 'Highlight', 'HighlightText'], markup);
    assert.match(read(el, 'outline-color', ['focus', 'focus-visible']) ?? '', /CanvasText/, `${markup}: Fokusring`);
  }
  assert.equal(read(elementOf('<span class="seg-indicator"></span>', 'span'), 'display'), 'none');
});

test('#2180: ein Knopf im Zustand Fehler, Erfolg oder Laden behaelt seine Farbe unter dem Zeiger, in jeder Variante', () => {
  const css = appCss('shopping.css');
  const variants = [...new Set(css.rules.flatMap((r) => r.selectors).filter((s) => /:hover/.test(s)).flatMap((s) => s.match(/\.(?:btn--[\w-]+|quick-add__btn)\b/g) ?? []))]
    .map((s) => s.slice(1)).filter((s) => !/^btn--(?:error-static|success|loading)$/.test(s));
  assert.ok(variants.length >= 3, `Reichweite: ${variants}`);
  // Laden nimmt nur die Schrift weg (der Kreisel steht darauf), der Grund bleibt der der Variante.
  for (const [state, ...props] of [['btn--error-static', 'background-color', 'color'], ['btn--success', 'background-color', 'color'], ['btn--loading', 'color']]) {
    for (const variant of variants) {
      for (const able of ['enabled', 'disabled']) {
        const el = elementOf(`<button class="btn ${variant} ${state}"${able === 'disabled' ? ' disabled' : ''}></button>`, 'button');
        /** @param {string[]} more */
        const skin = (...more) => props.map((p) => val(css, el, p, DESKTOP, { state: live(new Map([[el, new Set([able, ...more])]])) }));
        const plain = skin();
        assert.ok(plain.some((v) => v != null), `${state}: keine Farbe`);
        assert.deepEqual(skin('hover'), plain, `${state} an .${variant} (${able})`);
      }
    }
  }
});

test('F4.1 Dialog-Feldtakt: in einem Behaelter mit Luecke traegt kein Feld eine eigene Marge, und nie eine im Markup', () => {
  /** Kein Dialog: das Seitenformular der Einstellungen; und ein Feld mit Unterfeldern ist kein Behaelter. */
  const EXEMPT = ['settings-form', 'form-group'];
  const doubled = new Set();
  const inline = new Set();
  const seen = new Set();
  for (const m of MASTERS) {
    const css = appCss(m.sheet);
    const state = snapshot();
    const env = within(css, m.env);
    const read = (/** @type {El} */ el, /** @type {string} */ prop) => css.value(el, prop, { env, state });
    const gapOf = (/** @type {El} */ el) => len((read(el, 'row-gap') ?? read(el, 'gap') ?? '0').split(/ (?![^(]*\))/)[0]);
    for (const group of /** @type {El[]} */ ([...m.root.querySelectorAll('.form-group')])) {
      if (/margin/.test(group.getAttribute('style') ?? '')) inline.add(`${m.page}: ${nameOf(group)}`);
      /** @param {El} box @param {string} what */
      const check = (box, what) => {
        if (EXEMPT.some((c) => box.classList.contains(c)) || !/flex|grid/.test(read(box, 'display') ?? '') || !(gapOf(box) > 0)) return;
        for (const c of box.classList) seen.add(c);
        if (len(read(group, 'margin-bottom') ?? '0') !== 0) doubled.add(`${m.page}: ${what} in ${nameOf(box)}`);
      };
      const parent = /** @type {El} */ (group.parentElement);
      check(parent, 'Feld');
      // Das letzte Feld eines Blocks haelt sonst seine Marge vor der Luecke des Dialogs fest.
      if (parent.children.at(-1) === group && parent.parentElement && ['modal-panel__body', 'form-advanced__body', 'form-stack'].some((c) => parent.parentElement?.classList.contains(c)) && !/flex|grid/.test(read(parent, 'display') ?? '')) check(/** @type {El} */ (parent.parentElement), 'letztes Feld eines Blocks');
    }
  }
  for (const cls of ['modal-panel__body', 'form-advanced__body', 'form-stack', 'form-pair']) assert.ok(seen.has(cls), `Reichweite: .${cls} (${[...seen]})`);
  assert.deepEqual([...doubled].sort(), [], 'zwischen zwei Feldern zaehlen Luecke und Marge (16px) zusammen');
  assert.deepEqual([...inline], []);
});

// ------------------------------------------------------------------
// Namen, Pflicht und Hauptbereich an jeder gezeichneten Seite
// ------------------------------------------------------------------

/** Was ein Mensch sieht: ohne aria-hidden, sr-only und versteckte Teile. @param {any} node @returns {string} */
function visibleText(node) {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1 || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('hidden') || /^(?:svg|style|script)$/i.test(node.tagName)
    || node.classList.contains('sr-only') || node.classList.contains('visually-hidden')) return '';
  return [...node.childNodes].map(visibleText).join(' ');
}
/** @param {string} text */
const spoken = (text) => text.replace(/[\s\u00a0]+/g, ' ').trim().toLowerCase();

test('R20: Etiketten mit Text heissen, was sie zeigen (WCAG 2.5.3) - Kontoknopf, Monatszelle, Konto- und Ausgleichszeile', () => {
  // Der Inhalt traegt den Namen, kein `aria-label` daneben; Initialen und Zellzeichnung sind keine Texte.
  /** @type {[string, string][]} */
  const BY_CONTENT = [['calendar', '[role="gridcell"]'], ['budget', '.budget-account__main'], ['split-expenses', '.split-expense']];
  for (const [page, sel] of BY_CONTENT) {
    const hits = drawing(sel, (m) => m.page === page);
    assert.ok(hits.length, `Reichweite: ${page} ${sel}`);
    for (const el of hits.flatMap((h) => h.els)) {
      assert.equal(el.hasAttribute('aria-label'), false, `${page}: ${nameOf(el)}`);
      assert.ok(spoken(el.textContent ?? ''), `${page}: ${nameOf(el)} ohne Inhalt`);
    }
  }
  for (const { css, els } of drawing('.month-day', (m) => m.page === 'calendar')) {
    for (const cell of els) {
      assert.ok(one(cell, '.sr-only.month-day__label').textContent, 'die Zusammenfassung als Inhalt');
      const visual = /** @type {El} */ (one(cell, '.month-day__visual'));
      assert.equal(visual.getAttribute('aria-hidden'), 'true');
      assert.equal(val(css, visual, 'display', DESKTOP), 'contents', 'die Geometrie bleibt');
    }
  }
  const days = drawing('button.cycle-cal__day[aria-label]').flatMap((h) => h.els);
  assert.ok(days.length > 27, `Reichweite: ${days.length} Zyklustage`);
  for (const day of days) assert.equal(day.getAttribute('aria-label')?.split(',')[0], spoken(visibleText(day)), 'der Name beginnt mit der gezeigten Ziffer');
  for (const [sheet, sel] of [['dashboard.css', '.nav-sidebar__avatar'], ['rewards.css', '.rw-avatar--initials']]) {
    const css = appCss(sheet);
    const els = drawing(sel).flatMap((h) => h.els);
    assert.ok(els.length, `Reichweite: ${sel}`);
    for (const el of els) {
      if (!el.hasAttribute('data-initials')) { assert.ok(el.querySelector('img'), `${sel}: Bild oder Initialen`); continue; }
      assert.equal(spoken(visibleText(el)), '', `${sel}: Initialen als Zeichnung, kein Text im Etikett`);
      assert.equal(val(css, el, 'content', DESKTOP, { pseudo: 'before' }), 'attr(data-initials)');
    }
  }
});

test('R20: zwischen Reiter und Zahl steht ein Wortabstand - "Einkauf 23" ist Teil seines Namens', async () => {
  await withStage({}, async ({ doc }) => {
    const { renderSubTabs, setSubTabBadge } = await import('../public/utils/sub-tabs.ts');
    const host = doc.createElement('div');
    doc.body.append(host);
    const bar = /** @type {any} */ (renderSubTabs(/** @type {any} */ (host), /** @type {any} */ ({ semantics: 'tabs', tabs: [{ id: 'a', label: 'Einkauf' }, { id: 'b', label: 'Vorrat' }], activeId: 'b', ariaLabel: 'Kueche', panelFor: () => null, onSelect() {} })));
    setSubTabBadge(bar, 'a', { count: 23, label: 'Einkauf: 23 offene Artikel' });
    const tab = /** @type {any} */ (host.querySelector('[data-tab-id="a"]'));
    assert.equal(tab.textContent.trim(), 'Einkauf 23');
    assert.equal(tab.getAttribute('aria-label'), 'Einkauf: 23 offene Artikel');
  });
});

test('R20: jede Seite hat hoechstens einen Hauptbereich', () => {
  // `main#component-root` ist der Rahmen des Golden-Harness um eine Zugangsseite, nicht die App.
  let seen = 0;
  for (const m of MASTERS) {
    const mains = m.root.querySelectorAll('main:not(#component-root)').length;
    assert.ok(mains <= 1, `${m.page}/${m.state}`);
    seen += mains;
  }
  assert.ok(seen > 0, 'Reichweite: kein Hauptbereich gezeichnet');
});

test('Stern und Pflicht sagen dasselbe: ein Feld mit Stern ist required, ein Pflichtfeld in einem gemischten Formular traegt ihn', () => {
  // Ein Formular mit einem einzigen Feld braucht keinen Stern: Koppeln (beide Seiten), Abholung verschieben, Vorrat entnehmen.
  const SINGLE_FIELD = new Set(['display-name', 'pair-code', 'wmm-date', 'pantry-take-amount']);
  const bad = new Set();
  let seen = 0;
  for (const m of MASTERS) {
    for (const label of /** @type {El[]} */ ([...m.root.querySelectorAll('label[for]')])) {
      const field = /** @type {El | undefined} */ ([...m.root.querySelectorAll('input, select, textarea, yuvomi-datepicker')].find((f) => f.id === label.getAttribute('for')));
      if (!field || /^(?:checkbox|radio|hidden)$/.test(field.getAttribute('type') ?? '') || field.hasAttribute('disabled') || SINGLE_FIELD.has(field.id)) continue;
      seen += 1;
      const mark = label.querySelector('.required-marker');
      const starred = Boolean(mark) && !mark?.hasAttribute('hidden');
      const required = field.hasAttribute('required') || field.getAttribute('aria-required') === 'true';
      if (starred !== required) bad.add(`${m.page} #${field.id.replace(/-(?:new|existing)-\d+$/, '')}: ${starred ? 'Stern ohne Pflicht' : 'Pflicht ohne Stern'}`);
    }
  }
  assert.ok(seen > 250, `Reichweite: ${seen}`);
  assert.deepEqual([...bad].sort(), []);
});

test('Regeln der Uebersicht: Hover nur am Zeiger, Ziehen ohne eigene Deckkraft, Fuellwerte ohne Vererbung', () => {
  const { rules } = stylesheet('../public/styles/dashboard.css');
  const hover = rules.filter((r) => /:hover/.test(r.selector));
  assert.ok(hover.length >= 15, `Reichweite: ${hover.length} Hover-Regeln`);
  assert.deepEqual(hover.filter((r) => !r.at.some((a) => /\(hover:\s*hover\)/.test(a))).map((r) => r.selectors[0]), [], 'auf Touch klebt er');
  // DW-P2-3: gezogen wird ueber utils/sortable.ts, der Platz ist der geteilte Schlitz; das Attribut `draggable` naehme SortableJS die Geste.
  assert.deepEqual(rules.filter((r) => /\[draggable/.test(r.selector)).map((r) => r.selector), []);
  const drag = rules.filter((r) => /drag|drop-(?:before|after)|sortable-/.test(r.selector));
  assert.ok(drag.length >= 2, `Reichweite: ${drag.length} Zieh-Regeln`);
  assert.deepEqual(drag.filter((r) => r.decls.some((d) => d.prop === 'opacity')).map((r) => r.selector), []);
  for (const prop of ['--widget-fill-span', '--widget-fill-rows']) {
    assert.match(rules.find((r) => r.selector.trim() === `@property ${prop}`)?.body ?? '', /inherits:\s*false/, `${prop} erbt nicht`);
  }
});

test('Sammel-Pille: ihre Rueckfrage bricht um statt zu kappen, und Abbrechen und Loeschen bleiben beieinander', () => {
  const css = appCss();
  const box = parseHtml('<body><div class="list-bulkbar list-bulkbar--confirming"><span class="list-bulkbar__subject"></span><div class="list-bulkbar__choices"></div></div></body>');
  const [bar, ask, pair] = ['.list-bulkbar', '.list-bulkbar__subject', '.list-bulkbar__choices'].map((sel) => /** @type {El} */ (one(box, sel)));
  // Niederlaendisch riss bei 390px mit 153 von 149px: keine Breite entscheidet das, sondern der Bedarf der Sprache.
  for (const width of [240, 336, 560]) {
    const read = (/** @type {El} */ el, /** @type {string} */ prop) => val(css, el, prop, PHONE, { containers: { 'bulk-pill': width } });
    assert.deepEqual([read(bar, 'flex-wrap'), read(ask, 'flex-shrink'), read(ask, 'flex-basis'), read(ask, 'overflow'), read(ask, 'display') === 'none', read(pair, 'flex-shrink')], ['wrap', '0', 'auto', 'visible', false, '0'], `${width}px`);
  }
});

test('Sammel-Pille: sie tritt vor Dialog, Mehr-Blatt und Suche ab, und ohne Transparenz behaelt sie ihren dunklen Grund', async () => {
  await withShell({}, ({ doc, $ }) => {
    const layer = $('.bulk-pill-layer');
    layer.insertAdjacentHTML('beforeend', '<div class="list-bulkbar"></div>');
    const css = appCss();
    const display = () => val(css, layer, 'display', PHONE);
    const free = display();
    assert.notEqual(free, 'none', 'Reichweite: ohne Blatt steht sie');
    // R23 K2: ueber "In den Vorrat" stand sie als zweite Fusszeile, ihr Loeschen griff ins Leere.
    const over = (/** @type {string} */ html) => {
      doc.body.insertAdjacentHTML('beforeend', html);
      const got = display();
      /** @type {any} */ (doc.body.children.at(-1)).remove();
      return got;
    };
    assert.equal(over('<div class="modal-overlay"></div>'), 'none');
    assert.equal(over('<div class="search-overlay search-overlay--visible"></div>'), 'none');
    assert.equal(over('<div class="search-overlay"></div>'), free, 'die geschlossene Suche zaehlt nicht');
    const more = $('.more-sheet');
    for (const [hidden, want] of [['false', 'none'], ['true', free]]) {
      more.setAttribute('aria-hidden', /** @type {string} */ (hidden));
      assert.equal(display(), want, `Mehr-Blatt aria-hidden=${hidden}`);
    }
    // Auf --color-accent-light stand Weiss auf Fast-Weiss (1.08:1).
    $('.toast-container').insertAdjacentHTML('beforeend', '<div class="toast"></div>');
    const plain = { ...PHONE, media: { ...PHONE.media, 'prefers-reduced-transparency': 'reduce' } };
    for (const sel of ['.list-bulkbar', '.toast']) assert.equal(val(css, $(sel), 'background-color', plain), token('--toast-bg'), sel);
  });
});
