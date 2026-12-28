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
import { appCss, candidates, flat, live, masters, nameOf, one, within } from './drawn-app.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, stylesheet } from './css-cascade.js';
import { toggleRowHtml } from '../public/components/toggle-row.ts';

/** @typedef {Awaited<ReturnType<typeof masters>>[number]} Master */
/** @typedef {typeof PHONE} Env */
/** @typedef {import('./fake-dom.js').FakeElement} El */

const MASTERS = await masters();
/** @param {string} page @param {string} [state] @returns {Master} */
function master(page, state = 'admin') {
  const found = MASTERS.find((m) => m.page === page && m.state === state);
  assert.ok(found, `kein Abzug ${page}/${state}`);
  return found;
}
/** Jeder Abzug, der `selector` zeichnet, mit seinen Treffern. @param {string} selector @param {(m: Master) => boolean} [keep] */
const drawing = (selector, keep = () => true) => MASTERS.filter(keep)
  .map((m) => ({ m, css: appCss(m.sheet), els: /** @type {El[]} */ ([...m.root.querySelectorAll(selector)]) }))
  .filter(({ els }) => els.length > 0);
/** Welche Seiten ein Element zeichnen. @param {ReturnType<typeof drawing>} hits */
const pagesOf = (hits) => [...new Set(hits.map(({ m }) => m.page))];

/** @param {string} name */
const token = (name) => appCss().resolve(`var(${name})`);
/** Eine Laenge in px, ohne Kerbe. @param {string | null} value */
const len = (value) => px(flat(value));
const WIDE = at(DESKTOP, { width: 1440 });

/**
 * Der Wert am Element; Container sind so breit wie das Fenster, `containers` nennt andere.
 * @param {ReturnType<typeof appCss>} css @param {El} el @param {string} prop @param {Env} env
 * @param {{ pseudo?: string, containers?: Record<string, number | null>, state?: any }} [more]
 */
const val = (css, el, prop, env, { pseudo, containers, state = live() } = {}) => css.value(el, prop, { env: within(css, env, containers), state, pseudo });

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
  const plan = master('schedule');
  assert.equal(len(val(appCss(plan.sheet), /** @type {El} */ (one(plan.root, '.schedule-overview__people')), 'padding-top', WIDE)), 0, 'Personen vergleichen: kein Polster ueber der Untergrenze');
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
