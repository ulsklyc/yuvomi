/**
 * Modul: Kopfregel mobil (DESIGN.md „Kopfregel mobil") - gemessen, nicht gelesen.
 * Zweck: Was die Regel vom 2026-09-26 zusagt, steht hier an der GEZEICHNETEN
 *        Shell und an den gezeichneten Seiten (test/drawn-app.js), ausgerechnet
 *        von test/css-cascade.js:
 *        (1) die Tab-Kapsel liegt UEBER dem Inhalt, und ihre Zone ist ein
 *            Summand des Nachlaufs - sonst klebt die letzte Zeile unter dem Glas;
 *        (2) keine Chipreihe klebt (sticky/fixed) ueber dem Port;
 *        (3) nichts im Inhalt klebt an der Unterkante - dort liegt die Kapsel;
 *        (4) die Suche nimmt mobil ihre Icon-Form auch in einem Wrapper-Slot;
 *        (5) Kopf, Werkzeuge und Kennzahlen je Breite.
 *        Vorher standen diese Zusagen als Regex auf dem Regeltext: ob eine Regel
 *        das gezeichnete Element trifft und gewinnt, blieb offen.
 *
 * GRENZE: kein Layout. Kopfhoehen in px sind Browserarbeit (test:document-guards).
 *
 * Ausfuehren: npm run test:mobile-chrome
 */

import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import test from 'node:test';

import { DESKTOP, PHONE, at, elementOf, px } from './css-cascade.js';
import { FakeElement } from './fake-dom.js';
import { PAGES, appCss, candidates, dependsOn, flat, live, nameOf, one, withPage, withShell, within } from './drawn-app.js';
import { stage } from './overview-harness/stage.js';
import { readFileSync } from './read-source.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */
/** @typedef {typeof PHONE} Env */

const shellCss = appCss();
/** Das Telefon quer/gross, das Tablet und die erste Desktop-Breite. */
const [W767, W768, W834, W1023, W1024] = [767, 768, 834, 1023, 1024].map((w) => at(w < 1024 ? PHONE : DESKTOP, { width: w }));
const has = live();

/** Der Wert am Element, mit `:has()` am Baum. @param {any} css @param {any} el @param {string} prop @param {any} env @param {any} [state] @param {string} [pseudo] */
const val = (css, el, prop, env, state = has, pseudo = undefined) => css.value(el, prop, { env: within(css, env, env.containers), state, pseudo });
/** Der Wert in px, ohne Safe-Area. @param {any} css @param {any} el @param {string} prop @param {any} env @param {any} [state] */
const len = (css, el, prop, env, state = has) => px(flat(val(css, el, prop, env, state)));
const ROOT = elementOf('<html><body></body></html>', 'body');
/** Ein Token in px - Zielgroessen haengen am Zeiger, darum im Fenster `env`. */
const tok = (/** @type {string} */ name, /** @type {any} */ env = PHONE) => px(flat(shellCss.resolve(`var(${name})`, ROOT, { env })));
/** Steht das Element im Bild (weder `display: none` noch weggeschnitten)? @param {any} css @param {any} el @param {any} env @param {any} [state] */
const shown = (css, el, env, state = has) => val(css, el, 'display', env, state) !== 'none' && val(css, el, 'clip-path', env, state) !== 'inset(50%)';

/** `fn` je gezeichneter Seite, mindestens `min` davon muessen antworten. @param {number} min @param {(css: any, root: El, name: string) => number | void} fn */
async function everyPage(min, fn) {
  let reached = 0;
  for (const page of PAGES) await page.draw(390, (root) => { reached += Number(fn(appCss(page.sheet), root, page.name) ?? 0); });
  assert.ok(reached >= min, `Reichweite: ${reached} Stellen gemessen, erwartet mindestens ${min}`);
}

// ------------------------------------------------------------------ (1) die Kapsel

test('(1) die Tab-Kapsel liegt ueber dem Inhalt, und ihre leere Zone nimmt keinen Tipp', async () => {
  await withShell({}, ({ $ }) => {
    const nav = $('.nav-bottom');
    assert.match(String(val(shellCss, nav, 'position', PHONE)), /^(absolute|fixed)$/,
      'als Flex-Kind naehme die Leiste dem Scrollport ihre Zone, und unter dem Glas liefe nie Inhalt');
    assert.equal(len(shellCss, nav, 'bottom', PHONE), 0, 'die Zone sitzt an der Unterkante der Shell');
    assert.equal(val(shellCss, nav, 'pointer-events', PHONE), 'none', 'die transparente Zone schluckt keinen Tipp auf den Inhalt darunter');
    assert.equal(val(shellCss, $('.nav-bottom__items'), 'pointer-events', PHONE), 'auto', 'die Kapsel selbst nimmt Treffer an');
  });
});

test('(1) die Zone der Kapsel ist ein Summand des Nachlaufs, und nur dort, wo die Leiste steht', async () => {
  for (const [env, wall, stands] of /** @type {[Env, boolean, boolean][]} */ ([[PHONE, false, true], [W1023, false, true], [W1024, false, false], [DESKTOP, false, false], [PHONE, true, false]])) {
    await withShell({ width: env.viewport, wall }, ({ $ }) => {
      const where = `${env.viewport}px${wall ? ' an der Wand' : ''}`;
      const main = $('#main-content');
      const zone = len(shellCss, main, '--nav-bottom-height', env);
      assert.ok(zone > tok('--nav-height-mobile'), 'Vorbedingung: die Zone ist hoeher als die Kapsel');
      assert.equal(len(shellCss, main, '--nav-tail', env), stands ? zone : 0, `${where}: der Nachlauf der Leiste`);
      // An der Wand nimmt das Blatt der Uebersicht die Leiste weg.
      assert.equal(val(appCss('dashboard.css'), $('.nav-bottom'), 'display', env) !== 'none', stands, `${where}: die Leiste selbst`);
      // Der Nachlauf der Seite waechst um genau das, was die Leiste belegt.
      const tail = (/** @type {string} */ nav) => { main.setAttribute('style', `--nav-tail: ${nav}`); return len(shellCss, main, '--shell-tail', env); };
      assert.equal(tail('200px') - tail('0px'), 200, `${where}: ohne die Zone im Nachlauf endet jede Seite UNTER der Kapsel`);
    });
  }
});

test('(1) die Kapselzone rechnet mit der GEMESSENEN Kapselhoehe (Review zu #1475)', async () => {
  // `.nav-bottom__items` hat `min-height`: umbrechende Labels lassen die Kapsel ueber ihr Token wachsen.
  await withShell({}, ({ doc, $, observed }) => {
    const items = $('.nav-bottom__items');
    const root = doc.documentElement;
    const zone = () => {
      root.setAttribute('style', `--nav-capsule-height: ${root.style.getPropertyValue('--nav-capsule-height') || shellCss.resolve('var(--nav-height-mobile)')}`);
      return len(shellCss, $('.nav-bottom'), '--nav-bottom-height', PHONE);
    };
    const resting = zone();
    const watchers = observed.filter((o) => o.el === items);
    assert.ok(watchers.length, 'die Shell beobachtet die Kapsel, die sie gezeichnet hat');
    for (const o of watchers) o.report(tok('--nav-height-mobile') + 16);
    assert.equal(zone(), resting + 16, 'waechst die Kapsel um 16px, waechst die Zone mit');
    root.removeAttribute('style');
    assert.equal(len(shellCss, $('.nav-bottom'), '--nav-bottom-height', PHONE), resting, 'ohne Messung gilt die Token-Hoehe');
  });
});

test('(1) Fokus und scrollIntoView landen nicht unter der Kapsel', async () => {
  await withShell({ page: '<div class="page-transition"><div class="page-scrollport"><div class="card"></div></div></div>' }, ({ $ }) => {
    const port = $('.page-scrollport');
    assert.equal(len(shellCss, port, 'scroll-padding-block-end', PHONE), len(shellCss, port, '--nav-tail', PHONE));
    assert.ok(len(shellCss, port, 'padding-block-end', PHONE) >= len(shellCss, port, '--nav-tail', PHONE), 'und der Port haelt den Nachlauf frei');
  });
});

test('(1) keine Seite rechnet die Kapselzone ein zweites Mal in ihr Bodenpolster', async () => {
  // Die Zone traegt der Shell-Nachlauf. Wer sie zusaetzlich polstert, laesst am Listenende
  // eine zweite, leere Kapselhoehe stehen (Schichtplan, Geburtstage, Gesundheit, Dokumente).
  await everyPage(PAGES.length, (css, root, name) => {
    const moves = dependsOn(css, '--nav-bottom-height');
    for (const prop of ['padding-bottom', 'padding-block-end', 'margin-bottom', 'margin-block-end']) {
      for (const el of candidates(css, root, prop, moves)) {
        const at0 = (/** @type {string} */ zone) => { root.setAttribute('style', `--nav-bottom-height: ${zone}; --shell-tail: 0px; --nav-tail: 0px`); return val(css, el, prop, PHONE); };
        assert.equal(at0('500px'), at0('0px'), `${name}: ${nameOf(el)} polstert mit der Kapselzone (${prop})`);
      }
    }
    return 1;
  });
  // Reichweite: der Port der Shell haengt an der Zone, und der Filter dieses Falls findet ihn.
  await withShell({ page: '<div class="page-transition"><div class="page-scrollport"></div></div>' }, ({ app, $ }) => {
    assert.ok(candidates(shellCss, app, 'padding-block-end', dependsOn(shellCss, '--nav-bottom-height')).includes($('.page-scrollport')));
  });
});

/** Wie oft ein aufgeloester Wert den Home-Indikator enthaelt. @param {string | null} value */
const insets = (value) => (String(value).match(/safe-area-inset-bottom/g) ?? []).length;

test('(1) wer mit der Kapselzone rechnet, rechnet den Home-Indikator nicht ein zweites Mal', async () => {
  // Critique R21, a1: der Toast stand auf einem Telefon mit 34px Home-Indikator 58 statt 24px ueber der Kapsel.
  await withShell({}, ({ app, $ }) => {
    const zone = insets(shellCss.resolve('var(--nav-bottom-height)'));
    assert.equal(zone, 1, 'Vorbedingung: die Zone enthaelt den Inset');
    const measured = [];
    for (const prop of ['bottom', 'inset-block-end', 'padding-bottom', 'margin-bottom', 'max-block-size', 'height']) {
      for (const el of candidates(shellCss, app, prop, /--nav-bottom-height|safe-area-inset-bottom/)) {
        measured.push(el);
        assert.ok(insets(val(shellCss, el, prop, PHONE)) <= 1, `${nameOf(el)} { ${prop} } rechnet den Inset doppelt`);
      }
    }
    for (const sel of ['.shell-bottom-stack', '.more-sheet', '.nav-bottom']) assert.ok(measured.includes($(sel)), `Reichweite: ${sel} ist gemessen`);
  });
});

// --------------------------------------------------- (2)/(3) was klebt, klebt nicht im Weg

/** Eine Filterzeile: der Baustein, eine Reihe aus Chips oder eine Leiste mit diesem Namen. @param {El} el */
const isChipRow = (el) => el.classList.contains('page-chip-row') || /(?:^|\s)[\w-]*(?:chips?|filters?)(?:[-_]+(?:row|bar|strip|track|rail|list|group|scroll))?(?:\s|$)/.test(el.className)
  || (el.children.length > 1 && el.children.every((/** @type {El} */ c) => /(?:^|\s)[\w-]*chip(?:\s|$)/.test(c.className)));
const inOverlay = (/** @type {El} */ el) => el.closest('dialog, [popover], [role="dialog"], .modal-panel') != null;

test('(2) keine Chipreihe und keine Filterzeile klebt ueber dem Port', async () => {
  await everyPage(4, (css, root, name) => {
    const rows = root.querySelectorAll('*').filter((el) => isChipRow(el) && !inOverlay(el));
    for (const el of rows) {
      assert.doesNotMatch(String(val(css, el, 'position', PHONE)), /sticky|fixed/, `${name}: ${nameOf(el)} - Chips gehoeren IN den Scrollport oder hinter „Filter (n)"`);
    }
    return rows.length;
  });
});

test('(2) der Chipreihen-Baustein haelt in jedem Port seine Hoehe und scrollt waagerecht', async () => {
  // Im Grid-Port ist der Mindestbeitrag eines waagerechten Scroll-Containers NULL: ohne feste
  // Hoehe stand die Reihe im Vorrat 16px hoch, die Chips ragten in die erste Gruppe.
  await everyPage(2, (css, root, name) => {
    const rows = root.querySelectorAll('.page-chip-row');
    for (const row of rows) {
      assert.equal(val(css, row, 'overflow-x', PHONE), 'auto', `${name}: die Reihe scrollt selbst`);
      assert.equal(val(css, row, 'flex-shrink', PHONE), '0', `${name}: in einem Flex-Port darf sie nicht schrumpfen`);
      assert.equal(len(css, row, 'min-height', PHONE), tok('--target-lg') + 2 * tok('--space-2'), `${name}: ein Chip plus Luft, keine eigene Hoehe des Moduls`);
    }
    return rows.length;
  });
});

test('(3) nichts im Inhalt klebt mit bottom: 0 an der Unterkante - dort liegt die Kapsel', async () => {
  await everyPage(1, (css, root, name) => {
    const sticky = candidates(css, root, 'position', /sticky/).filter((el) => val(css, el, 'position', PHONE) === 'sticky' && !inOverlay(el));
    // Die Harnesses zeichnen ohne Shell: die Leiste belegt hier 200px, und wer unten klebt, steht darueber.
    root.setAttribute('style', '--nav-tail: 200px');
    for (const el of sticky) {
      for (const prop of ['bottom', 'inset-block-end']) {
        assert.doesNotMatch(String(val(css, el, prop, PHONE)), /^0(px)?$/, `${name}: ${nameOf(el)} klebt hinter dem Glas - bottom: var(--nav-tail)`);
      }
    }
    return sticky.length;
  });
});

test('(3) unter der Kapsel liegt keine feste Flaeche im Home-Indicator-Bereich', async () => {
  // In pwa.css stand ein `body::after` (fixed, bottom 0, Hoehe der Safe-Area): seit der Inhalt unter
  // der Kapsel laeuft (#1475), schnitt es ihn 34px ueber dem Rand ab und nahm die Tipps.
  for (const display of ['browser', 'standalone']) {
    await withShell({}, ({ doc, app }) => {
      const env = { ...PHONE, media: { ...PHONE.media, 'display-mode': display } };
      for (const el of [doc.documentElement, doc.body, app, ...app.children]) {
        for (const pseudo of [undefined, 'before', 'after']) {
          if (val(shellCss, el, 'position', env, has, pseudo) !== 'fixed') continue;
          const height = String(val(shellCss, el, 'height', env, has, pseudo));
          assert.equal(insets(height), 0, `${display}: ${nameOf(el)}${pseudo ? `::${pseudo}` : ''} deckt den Rand unter der Kapsel`);
        }
      }
    });
  }
});

// ------------------------------------------------------------------ (4) die Suche

test('(4) die Suche nimmt unter 768px ihre Icon-Form, auch in einem Wrapper-Slot', async () => {
  for (const name of ['birthdays', 'contacts', 'documents', 'inventory', 'notes', 'tasks']) {
    const page = PAGES.find((p) => p.name === name);
    const css = appCss(page?.sheet);
    await withPage(name, 390, (root) => {
      const search = one(root, '.page-toolbar .page-search');
      const input = one(search, 'input');
      const empty = live(new Map([[/** @type {any} */ (input), new Set(['placeholder-shown'])]]));
      const wide = { ...W767, containers: { 'page-head': 767, 'tasks-page': 767 } };
      assert.equal(len(css, search, 'width', wide, empty), tok('--target-base'), `${name}: ein Knopf, kein 248px-Feld (A6 P1-1)`);
      assert.equal(val(css, search, 'border-radius', wide, empty), shellCss.resolve('var(--radius-full)'), `${name}: rund wie die Icon-Knoepfe daneben`);
      assert.equal(val(css, search, 'border', wide, empty), `1.5px solid ${css.resolve('var(--color-border)', search)}`, `${name}: der Ring der Kopf-Icon-Haut (D1)`);
      assert.equal(val(css, one(search, '.page-search__icon'), 'color', wide, empty), css.resolve('var(--color-accent)', search), `${name}: das Zeichen in der Tinte von btn--secondary`);
      assert.notEqual(val(css, search, 'width', wide), shellCss.resolve('var(--target-base)'), `${name}: ein stehender Begriff bleibt als Feld sichtbar`);
      assert.notEqual(val(css, search, 'width', W768, empty), shellCss.resolve('var(--target-base)'), `${name}: ab 768px ist sie ein Feld`);
      // In einem Slot, wie das Inventar ihn hatte: dort blieb mit `>` ein 248px-Feld stehen.
      search.insertAdjacentHTML('beforebegin', '<div data-slot></div>');
      const slot = one(root, '[data-slot]');
      slot.append(search);
      const inSlot = live(new Map([[/** @type {any} */ (input), new Set(['placeholder-shown'])]]));
      assert.equal(len(css, search, 'width', wide, inSlot), tok('--target-base'), `${name}: auch im Slot ein Knopf`);
      assert.equal(val(css, slot, 'flex', wide, empty), '0 0 auto', `${name}: ein Slot, der nur die Suche traegt, schrumpft mit ihr`);
    });
  }
});

// ------------------------------------------------------------------ (5) Filter und Steuerhoehe

test('E13: das Filter-Popover dunkelt nichts ab, haengt am Fenster und hat einen Ein- und Ausgang', async () => {
  // Die Liste dahinter filtert live: ein Overlay oder eine Unschaerfe naehme dem Popover seinen Sinn.
  // Verhalten (Anker, Esc, Fokus) haelt test:task-filters.
  const s = stage({ width: 1280, globals: { HTMLElement: class { get popover() { return null; } } } });
  try {
    const { openFilterSheet, dismissFilterPopovers } = await import('../public/utils/filter-sheet.ts');
    s.doc.body.insertAdjacentHTML('beforeend', '<button id="knopf"></button>');
    const pop = /** @type {any} */ (openFilterSheet({ anchor: () => /** @type {any} */ (s.doc.getElementById('knopf')), groups: [{ heading: 'Status', html: '<button>Offen</button>' }] }));
    assert.ok(pop?.isConnected, 'Reichweite: das Popover steht im Dokument');
    assert.equal(pop.getAttribute('popover'), 'auto', 'Esc und Tipp daneben schliessen (Browser)');
    const open = live(new Map([[pop, new Set(['popover-open'])]]));
    for (const state of [has, open]) {
      assert.equal(val(shellCss, pop, 'position', DESKTOP, state), 'fixed');
      assert.equal(val(shellCss, pop, 'backdrop-filter', DESKTOP, state), null, 'keine Unschaerfe');
      assert.equal(val(shellCss, pop, 'background', DESKTOP, state, 'backdrop'), 'transparent', 'kein Abdunkeln dahinter');
    }
    assert.equal(val(shellCss, pop, 'opacity', DESKTOP), '0', 'geschlossen ist es weg');
    assert.equal(val(shellCss, pop, 'opacity', DESKTOP, open), '1');
    assert.notEqual(val(shellCss, pop, 'transform', DESKTOP), val(shellCss, pop, 'transform', DESKTOP, open), 'der Eingang waechst aus dem verkleinerten Zustand');
    const way = (/** @type {any} */ state) => String(val(shellCss, pop, 'transition', DESKTOP, state));
    assert.ok(way(has).includes(`overlay ${shellCss.resolve('var(--duration-xs)')} allow-discrete`), 'der Ausgang laeuft, bevor es den Top-Layer verlaesst');
    assert.ok(way(open).includes(`opacity ${shellCss.resolve('var(--duration-md)')}`), 'Eingang im Takt des Popover-Menues');
    const width = String(val(shellCss, pop, 'inline-size', DESKTOP)).replaceAll('100vw', '1280px');
    assert.equal(px(width), tok('--layout-rail-min'), 'so breit wie eine Seitenspalte');
    dismissFilterPopovers();
    assert.equal(s.doc.querySelector('.filter-popover'), null, 'ein Seitenwechsel raeumt es ab');
  } finally { s.restore(); }
});

test('R14: der Desktop-Kopf hat EINE Steuerhoehe', async () => {
  // Suche und „..." standen auf 44px, Segment, Filter und angedockte Pille auf 40px (12 Module, 1440px).
  let measured = 0;
  for (const name of ['birthdays', 'contacts', 'documents', 'inventory', 'notes', 'tasks', 'waste', 'pantry', 'recipes']) {
    const css = appCss(PAGES.find((p) => p.name === name)?.sheet);
    await withPage(name, 1280, (root) => {
      const controls = root.querySelectorAll('.page-toolbar .btn--icon, .page-toolbar .page-search__input').filter((el) => shown(css, el, DESKTOP));
      for (const el of controls) {
        measured += 1;
        assert.equal(len(css, el, 'min-height', DESKTOP), tok('--target-md'), `${name}: ${nameOf(el)}`);
        if (el.classList.contains('btn--icon')) assert.equal(len(css, el, 'min-width', DESKTOP), tok('--target-md'), `${name}: ${nameOf(el)} bleibt quadratisch`);
      }
    });
  }
  assert.ok(measured >= 12, `Reichweite: ${measured} Bedienelemente im Kopf`);
});

// ------------------------------------------------------------------ (5) der Kalenderkopf

const calendarCss = appCss('calendar.css');
/** Der gezeichnete Kopf des Kalenders. @param {(head: El, ausloeser: any) => unknown} fn */
async function withCalendarHead(fn) {
  const s = stage({ width: 390, globals: { getComputedStyle: (/** @type {any} */ el) => ({ overflowY: String(val(calendarCss, el, 'overflow-y', PHONE) ?? val(calendarCss, el, 'overflow', PHONE) ?? 'visible') }), Element: FakeElement, HTMLElement: class {}, customElements: { define() {}, get() {} } } });
  try {
    const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
    const { toolbarHtml } = await import('../public/pages/calendar/toolbar.ts');
    setPermissions({ admin: true, modules: {} });
    s.doc.body.insertAdjacentHTML('beforeend', `<div class="calendar-page app-page app-page--full"><div class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-title page-toolbar--period-as-title page-toolbar--capped cal-toolbar">${toolbarHtml()}</div></div>`);
    try { return await fn(/** @type {any} */ (s.doc.querySelector('.cal-toolbar')), s.doc); } finally { clearPermissions(); }
  } finally { s.restore(); }
}

test('R17 Z1: nur der markierte Zeitraum-Kopf loest mobil seine Bar-Zeile in die Titelzeile auf', async () => {
  const W639 = at(PHONE, { width: 639 });
  await withCalendarHead((head) => {
    const bar = one(head, '.page-toolbar__bar');
    assert.equal(val(calendarCss, bar, 'display', W639), 'contents', 'unter 640px stehen Lupe und Filter in Zeile 1');
    assert.notEqual(val(calendarCss, bar, 'display', at(PHONE, { width: 640 })), 'contents', 'ab 640px traegt der Kopf seine Bar-Zeile');
    // Ohne die Markierung bleibt derselbe Kopf zweizeilig: die Regel haengt am Zeitraum, nicht am Kalender.
    head.classList.remove('page-toolbar--period-title');
    assert.notEqual(val(calendarCss, bar, 'display', W639, live()), 'contents', 'ohne Markierung bricht die Regel „Zeile 1 traegt allein den Titel" nicht');
  });
  await everyPage(5, (css, root, name) => {
    const bars = root.querySelectorAll('.page-toolbar [class*="__bar"], .page-toolbar [class*="__tools"]');
    for (const el of bars) if (!el.closest('.page-toolbar--period-title')) assert.notEqual(val(css, el, 'display', PHONE), 'contents', `${name}: ${nameOf(el)} loest seine Zeile auf`);
    return bars.length;
  });
});

test('R17: der Kalenderkopf ist eingeklappt EINE Zeile, und was weicht, ist faltbar markiert', async () => {
  await withCalendarHead((head) => {
    const $ = (/** @type {string} */ sel) => one(head, sel);
    const parts = head.querySelectorAll('*').filter((el) => shown(calendarCss, el, PHONE));
    const wide = at(PHONE, { width: 640 });
    const partsWide = head.querySelectorAll('*').filter((el) => shown(calendarCss, el, wide));
    head.classList.add('is-collapsed');
    const now = live();
    const gone = parts.filter((el) => !shown(calendarCss, el, PHONE, now));
    // R20 6c: eingeklappt weichen die PFEILE; Filter, Suche und das Wort der Ansicht bleiben.
    for (const sel of ['.period-stepper__prev', '.period-stepper__next']) assert.ok(gone.includes($(sel)), `${sel} weicht`);
    for (const el of gone) assert.ok(el.hasAttribute('data-collapse-fold') || el.classList.contains('page-toolbar__title'), `${nameOf(el)} geht, ohne im Menue wiederzukommen`);
    assert.deepEqual(partsWide.filter((el) => !shown(calendarCss, el, wide, now)).filter((el) => !el.classList.contains('page-toolbar__title')).map(nameOf), [],
      'ab 640px gibt es kein Ansichtsmenue, in das gefaltet wird');
    const center = $('.page-toolbar__center');
    assert.equal(val(calendarCss, center, 'order', PHONE, now), '0', 'der Zeitraum rueckt in Zeile 1, vor die Werkzeuge');
    assert.equal(val(calendarCss, center, 'flex', PHONE, now), '1 1 0', 'und nimmt den Rest der Zeile statt einer eigenen');
    assert.equal(val(calendarCss, $('.cal-toolbar__today'), 'inset-inline', PHONE, now), '0', '„Heute" deckt das ganze Label - ein Tipp darauf springt zurueck');
    for (const sel of ['.period-stepper__prev', '.period-stepper__next', '.cal-toolbar__today']) assert.ok($(sel).hasAttribute('data-collapse-fold'), `${sel} kommt im Menue wieder`);
    assert.ok(!$('.cal-toolbar__filter-btn').hasAttribute('data-collapse-fold'), 'der Filter faltet nicht');
    const menu = $('[data-collapse-fold-menu]');
    assert.ok(head.querySelector(`#${menu.getAttribute('popovertarget')}`), 'das Ansichtsmenue nimmt die gefalteten Werkzeuge auf');
  });
});

test('R17: das Ansichtsmenue zeigt Stellvertreter nur eingeklappt, nur fuer Unsichtbares, nie fuer Gesperrtes', async () => {
  await withCalendarHead(async (head, doc) => {
    const { wireCollapsingHeader } = await import('../public/utils/collapsing-header.ts');
    const trigger = one(head, '[data-collapse-fold-menu]');
    const panel = one(head, `#${trigger.getAttribute('popovertarget')}`);
    const folded = ['.period-stepper__prev', '.period-stepper__next'].map((sel) => one(head, sel));
    doc.rectOf = (/** @type {El} */ el) => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10, el });
    const hidden = (/** @type {El[]} */ els) => { for (const el of head.querySelectorAll('[data-collapse-fold]')) /** @type {any} */ (el).getClientRects = () => (els.includes(el) ? [] : [{}]); };
    const wired = wireCollapsingHeader(/** @type {any} */ (head));
    const proxies = () => {
      panel.dispatchEvent({ type: 'beforetoggle', newState: 'open', bubbles: true });
      return panel.querySelectorAll('button.page-toolbar__fold-item').length;
    };
    hidden(folded);
    head.classList.remove('is-collapsed');
    assert.equal(proxies(), 0, 'ausgeklappt stuende dieselbe Handlung zweimal da');
    head.classList.add('is-collapsed');
    assert.equal(proxies(), 2, 'eingeklappt stehen beide Pfeile im Menue');
    hidden(folded.slice(0, 1));
    assert.equal(proxies(), 1, 'was sichtbar ist, bekommt keinen Stellvertreter');
    /** @type {any} */ (folded[0]).inert = true;
    assert.equal(proxies(), 0, 'ein inerter Knopf ist kein Eintrag');
    wired?.destroy();
  });
});

// ------------------------------------------------------------------ (5) Kopfvarianten der Shell

const DESIGN = readFileSync(new URL('../DESIGN.md', import.meta.url), 'utf8');

test('DESIGN.md benennt die Kopfvarianten mit ihrer Kennklasse', () => {
  for (const name of ['page-toolbar--period-title', 'page-toolbar--title-tools', 'page-toolbar--tabs-title']) assert.ok(DESIGN.includes(name), name);
  for (const rule of ['**Variante: Zeitraum-Kopf (Kalender).**', '**1a. Werkzeuge in der Titelzeile.**', 'Aufgaben unter 390px', 'Lupe und Werkzeug unter 390px']) assert.ok(DESIGN.includes(rule), rule);
});

test('R16: Werkzeuge in der Titelzeile - der Titel gibt nach, nie neben einer Bar-Zeile, nur unter 1024px', async () => {
  const carriers = /** @type {string[]} */ ([]);
  await everyPage(6, (css, root, name) => {
    const heads = root.querySelectorAll('.page-toolbar--title-tools');
    for (const head of heads) {
      carriers.push(name);
      assert.equal(head.querySelector('.page-toolbar__bar'), null, `${name}: ein Kopf mit Bar-Zeile traegt seine Werkzeuge dort`);
      const title = one(head, '.page-toolbar__title');
      assert.equal(val(css, title, 'flex', PHONE), '1 1 0', `${name}: der Titel gibt nach, die Knoepfe haben kein Label zum Anschneiden`);
      assert.equal(val(css, title, 'white-space', PHONE), 'nowrap', `${name}: ein langer Titel kuerzt, er bricht nicht um`);
      assert.equal(val(css, title, 'text-overflow', PHONE), 'ellipsis');
      // Re-Kritik 2026-10-17: am Tablet stand „Aufgab..." neben einem 386px-Suchfeld.
      assert.equal(val(css, title, 'flex', W834), '0 0 auto', `${name}: am Tablet gibt die Suche nach, nicht der Titel`);
      assert.equal(val(css, title, 'max-inline-size', W834), '50%', `${name}: ein sehr langer Titel kuerzt ab der halben Zeile`);
      const plain = { flex: val(css, title, 'flex', DESKTOP), max: val(css, title, 'max-inline-size', DESKTOP) };
      head.classList.remove('page-toolbar--title-tools');
      assert.deepEqual({ flex: val(css, title, 'flex', DESKTOP, live()), max: val(css, title, 'max-inline-size', DESKTOP, live()) }, plain, `${name}: ab 1024px wirkt die Variante nicht`);
      head.classList.add('page-toolbar--title-tools');
    }
    return heads.length;
  });
  assert.deepEqual([...new Set(carriers)].sort(), ['birthdays', 'contacts', 'documents', 'health', 'inventory', 'notes', 'tasks', 'waste'],
    'wer die Werkzeuge in die Titelzeile stellt, steht in DESIGN.md');
});

test('D8: die Titelzeile ist unter 768px in jedem Kopf ein Ziel hoch, der Titel steht mittig', async () => {
  await everyPage(10, (css, root, name) => {
    const titles = root.querySelectorAll('.page-toolbar > .page-toolbar__title').filter((el) => !el.closest('.page-toolbar--in-group'));
    for (const title of titles) {
      assert.equal(len(css, title, 'min-block-size', W767), tok('--target-base'), `${name}: sonst springt der Titel beim Modulwechsel 2-3px`);
      assert.equal(val(css, title, 'align-content', W767), 'center', name);
    }
    return titles.length;
  });
});

test('R19/R21: Reiter in der Titelzeile ab 768px, darunter und angedockt nennt der Kopf den Ort', async () => {
  for (const name of ['housekeeping', 'rewards']) {
    const css = appCss(`${name}.css`);
    await withPage(name, 390, (root) => {
      const head = one(root, '.page-toolbar--tabs-title');
      const bar = one(head, '.page-toolbar__bar');
      const title = one(head, '.page-toolbar__title');
      for (const [env, flex] of /** @type {[Env, string | null][]} */ ([[W768, '1 1 0'], [W1023, '1 1 0'], [W1024, null], [W767, null]])) {
        const got = val(css, bar, 'flex', env);
        if (flex) assert.equal(got, flex, `${name}: bei ${env.viewport}px nimmt die Leiste den Rest der Titelzeile`);
        else assert.notEqual(got, '1 1 0', `${name}: bei ${env.viewport}px steht die Leiste nicht in der Titelzeile`);
      }
      for (const env of [PHONE, W834]) {
        assert.equal(val(css, bar, 'block-size', env), 'auto', `${name}: so hoch wie ihre Reiter`);
        assert.ok(shown(css, title, env), `${name}: kein Kopf ohne Ortsangabe`);
        for (const seal of head.querySelectorAll('.module-seal--head')) assert.ok(shown(css, seal, env), `${name}: das Siegel bleibt`);
      }
      // Angedockt teilen sich Inline-Titel und Leiste EINE Zeile (R21 S7); den Titel haengt collapsing-header.ts ein.
      head.insertAdjacentHTML('beforeend', '<span class="page-toolbar__dock-title" aria-hidden="true">Ort</span>');
      head.classList.add('page-toolbar--dock-tabs', 'is-docked');
      const now = live();
      const dock = one(head, '.page-toolbar__dock-title');
      assert.equal(val(css, dock, 'flex', PHONE, now), '0 1 auto', name);
      assert.match(String(val(css, dock, 'max-inline-size', PHONE, now)), /^([1-4]?\d|50)%$/, `${name}: der Titel laesst der Leiste den groesseren Teil`);
      assert.equal(val(css, bar, 'flex', PHONE, now), '1 1 0', `${name}: mit Basis 0 bricht die Zeile nie um`);
      assert.equal(val(css, bar, 'min-inline-size', PHONE, now), '0', `${name}: die Leiste scrollt, statt den Titel zu verdraengen`);
    });
  }
});

test('R24: jeder mobile Kopf mit Bar-Zeile hat denselben Zeilenabstand wie der Zeitraum-Kopf', async () => {
  await everyPage(8, (css, root, name) => {
    const heads = root.querySelectorAll('.page-toolbar').filter((el) => !el.classList.contains('page-toolbar--in-group') && el.children.some((/** @type {El} */ c) => c.classList.contains('page-toolbar__title')));
    for (const head of heads) {
      const tight = head.classList.contains('page-toolbar--period') || head.children.some((/** @type {El} */ c) => c.classList.contains('page-toolbar__bar'));
      assert.equal(len(css, head, 'row-gap', W767), tok(tight ? '--space-1' : '--space-2'), `${name}: ${tight ? 'mit Bar-Zeile - sonst 121 statt 117px' : 'ohne Bar-Zeile der volle Abstand'}`);
    }
    return heads.length;
  });
});

test('#2425: unter 390px steht der Aufgabenfilter im Menue, seine Zahl am "..."', async () => {
  // Drei Knoepfe lassen dem Titel bei 360px 136px, „Aufgaben" braucht in Roboto 144.
  const css = appCss('tasks.css');
  await withPage('tasks', 360, (root) => {
    const page = one(root, '.tasks-page');
    const list = page.className;
    for (const view of ['', ' app-page--list-detail']) {
      page.className = `${list.replace(/\s*app-page--list-detail/, '')}${view}`;
      const names = String(val(css, page, 'container-name', PHONE, live()) ?? val(css, page, 'container', PHONE, live()));
      assert.match(names, /\btasks-page\b/, `die Seitenwurzel ist in jeder Ansicht der Container der Abfrage (${view || 'Liste'})`);
      if (view) assert.match(names, /\bmodule-surface\b/, 'Liste + Detail behaelt seinen Namen neben dem eigenen');
    }
    page.className = list;
    const button = one(root, '.tasks-toolbar__filter');
    const entry = one(root, '.popover-menu__item[data-action="open-filters"]');
    const count = one(root, '.tasks-tools-btn__count');
    count.removeAttribute('hidden'); // ein Filter steht (tasks/views/filters.ts, test:task-filters)
    for (const [w, folded] of /** @type {[number, boolean][]} */ ([[389, true], [390, false], [1280, false]])) {
      const env = { ...PHONE, containers: { 'tasks-page': w } };
      assert.equal(shown(css, button, env), !folded, `${w}px: der Knopf im Kopf`);
      assert.equal(shown(css, entry, env), folded, `${w}px: der Eintrag im Menue`);
      assert.equal(shown(css, count, env), folded, `${w}px: die Zahl am „..."`);
    }
    // Derselbe Name und dasselbe Zeichen wie der Knopf.
    assert.ok(entry.textContent.includes('common.filters'));
    const glyph = (/** @type {El} */ el) => el.querySelector('[data-lucide]')?.getAttribute('data-lucide');
    assert.equal(glyph(entry), glyph(button));
  });
});

test('#2443: unter 390px falten Lupe und Werkzeug ins "...", die Suche bleibt fokussierbar', async () => {
  for (const [name, reader] of /** @type {const} */ ([['notes', false], ['documents', false], ['birthdays', false], ['notes', true]])) {
    const css = appCss(`${name}.css`);
    await withPage(name, 360, (root, doc) => {
      const page = one(root, '.app-page--fold-head');
      assert.match(String(val(css, page, 'container-name', PHONE) ?? val(css, page, 'container', PHONE)), /\bpage-head\b/, `${name}: die Seitenwurzel ist der Container`);
      const search = one(root, '.page-toolbar .page-search');
      const input = one(search, 'input');
      const entry = one(root, '[data-fold-search]');
      if (reader) doc.documentElement.setAttribute('data-module-readonly', '');
      const state = (/** @type {string[]} */ ...on) => live(new Map([[/** @type {any} */ (input), new Set(['placeholder-shown'])], [/** @type {any} */ (search), new Set(on)]]));
      for (const [w, folded] of /** @type {[number, boolean][]} */ ([[389, !reader], [390, false]])) {
        const env = { ...PHONE, containers: { 'page-head': w } };
        assert.equal(shown(css, search, env, state()), !folded, `${name} ${w}px: die Lupe`);
        assert.notEqual(val(css, search, 'display', env, state()), 'none', `${name} ${w}px: \`display: none\` naehme ihr den Fokus`);
        assert.equal(shown(css, entry, env, state()), folded, `${name} ${w}px: der Eintrag`);
        assert.ok(shown(css, search, env, state('focus-within')), `${name} ${w}px: offen steht sie im Kopf`);
        search.classList.add('is-filled');
        assert.ok(shown(css, search, env, state()), `${name} ${w}px: ein stehender Begriff bleibt sichtbar`);
        search.classList.remove('is-filled');
        for (const el of root.querySelectorAll('.page-tools-btn--fold-only')) assert.equal(shown(css, el, env, state()), w < 390, `${name} ${w}px: das „..." zum Falten`);
        for (const el of root.querySelectorAll('.page-tools-btn--wide-only')) assert.equal(shown(css, el, env, state()), w >= 390, `${name} ${w}px: der Direktknopf`);
      }
    });
  }
});

test('#2443: der Entsorgungstitel kuerzt nur, wo er nicht passt', () => {
  // Kein Werkzeug zum Falten: bei 360px stehen 240px bereit, „Waste collection" braucht in Roboto 245.
  const read = (/** @type {string} */ f) => JSON.parse(readFileSync(new URL(`../public/locales/${f}`, import.meta.url), 'utf8'));
  const titles = Object.fromEntries(readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => [f.replace('.json', ''), read(f).waste.title]));
  const want = { de: 'Entsorgung', en: 'Waste', es: 'Basura', fil: 'Basura', fr: 'Déchets', id: 'Sampah', nb: 'Avfall', pl: 'Odpady', sv: 'Avfall', uk: 'Сміття', el: 'Απορρίμματα' };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, titles[k]])), want);
  assert.equal(read('en.json').nav.waste, 'Waste collection', 'die Navigation behaelt den langen Namen');
});

test('R20 + R23: der Gesundheits-Bereichskopf ist einzeilig, die Person rechts wie auf der Uebersicht', async () => {
  const css = appCss('health.css');
  await withPage('health', 390, (root) => {
    const head = one(root, '.health-toolbar');
    const order = head.children.map((/** @type {El} */ el) => el.className.split(' ')[0]);
    assert.ok(order.indexOf('page-toolbar__title') < order.indexOf('health-toolbar__person'), 'der Slot steht nach dem Titel, in Lesereihenfolge');
    const back = one(head, '.health-toolbar__back');
    back.removeAttribute('hidden');
    if (!head.querySelector('.module-seal--head')) head.insertAdjacentHTML('afterbegin', '<span class="module-seal module-seal--head"></span>');
    one(head, '.health-toolbar__person').insertAdjacentHTML('beforeend', '<button class="health-person-switcher__trigger"><span class="health-person-switcher__name">Ada</span></button>');
    // Neben dem Rueckweg nimmt der Titel seine Breite und darf schrumpfen: keine der beiden Stellen verlangt eine eigene Zeile.
    assert.equal(val(css, one(head, '.page-toolbar__title'), 'flex', PHONE), '0 1 auto');
    assert.equal(val(css, one(head, '.page-toolbar__title'), 'min-width', PHONE), '0');
    assert.equal(len(css, back, 'min-inline-size', PHONE), tok('--target-base'), 'der Rueckweg bleibt ein volles Ziel');
    assert.notEqual(val(css, back, 'flex-basis', PHONE), '100%', 'und nimmt keine eigene Zeile');
    const label = one(back, 'span');
    assert.ok(!shown(css, label, PHONE) && val(css, label, 'display', PHONE) !== 'none', 'sein Name verlaesst das Bild, nicht den Baum');
    const seal = one(head, '.module-seal--head');
    assert.ok(!shown(css, seal, PHONE), 'neben dem Rueckweg kein Siegel');
    const name = one(head, '.health-person-switcher__name');
    assert.ok(!shown(css, name, PHONE) && shown(css, name, W768), 'am Telefon ist die Person ein Gesicht');
    back.setAttribute('hidden', '');
    assert.ok(shown(css, seal, PHONE, live()), 'auf der Uebersicht steht das Siegel');
  });
});

// ------------------------------------------------------------------ (5) Kennzahlen, Segmente, Uebersicht

test('R16: die Kennzahl-Kurzzeile steht nur am Telefon, eingeklappt ohne Karten - ueberall mit den Regeln der Shell', async () => {
  // Gemessen mit den Blaettern der Shell allein: budget.css laedt nur im Budget.
  const { parseHtml } = await import('./fake-dom.js');
  const root = /** @type {any} */ (parseHtml('<div class="budget-glance"><button class="budget-glance__row"></button></div><div class="budget-glance-details"><div class="metric-card"></div><div class="metric-card metric-card--empty"></div></div>'));
  const [glance, details, empty] = ['.budget-glance', '.budget-glance-details', '.metric-card--empty'].map((sel) => one(root, sel));
  const [phone, wide] = [639, 640].map((w) => at(PHONE, { width: w }));
  assert.deepEqual([shown(shellCss, glance, phone), shown(shellCss, glance, wide)], [true, false], 'ab 640px gibt es den Traeger nicht');
  assert.deepEqual([shown(shellCss, details, phone), shown(shellCss, details, wide)], [false, true], 'eingeklappt stehen die Karten nicht');
  details.classList.add('is-expanded');
  assert.ok(shown(shellCss, details, phone, live()), 'aufgeklappt schon');
  assert.deepEqual([shown(shellCss, empty, phone, live()), shown(shellCss, empty, wide, live())], [false, true], 'eine leere Kennzahl entfaellt mobil');
  for (const name of ['inventory', 'housekeeping']) {
    const css = appCss(`${name}.css`);
    await withPage(name, 390, (page) => {
      const row = page.querySelectorAll('.budget-glance');
      assert.ok(row.length, `Reichweite: ${name} zeigt die Kurzzeile`);
      for (const el of row) for (const env of [PHONE, DESKTOP]) assert.ok(shown(css, el, env), `${name}: die Zeile steht in jeder Breite (${env.viewport}px)`);
      assert.equal(page.querySelector('.budget-glance-details'), null, `${name}: kein Aufklapper, keine Karten dahinter`);
    });
  }
});

test('R24: Zeichen-Segmente sind mindestens --target-md breit, die Aufgaben zeigen breit nur das Wort', async () => {
  for (const name of ['tasks', 'documents']) {
    await withPage(name, 1280, (root) => {
      const items = root.querySelectorAll('.segmented--icons .segmented__item');
      assert.ok(items.length >= 2, `Reichweite: ${name} hat ein Zeichen-Segment`);
      for (const el of items) assert.equal(len(appCss(`${name}.css`), el, 'min-inline-size', DESKTOP), tok('--target-md'), `${name}: nie schmaler als ein Kopfknopf`);
    });
  }
  const css = appCss('tasks.css');
  await withPage('tasks', 1280, (root) => {
    const item = one(root, '.tasks-view-toggle .segmented__item');
    const [icon, word] = [one(item, '[data-lucide], svg'), one(item, '.tasks-view-toggle__label')];
    for (const [w, wordShown] of /** @type {[number, boolean][]} */ ([[1439, false], [1440, true]])) {
      const env = at(DESKTOP, { width: w });
      assert.deepEqual([shown(css, icon, env), shown(css, word, env)], [!wordShown, wordShown], `${w}px: Wort oder Zeichen, nie beides`);
    }
  });
});

test('R24: das Werkzeugmenue eines Kopfs ist ueberall die Ellipse mit page-tools-btn', async () => {
  await everyPage(6, (css, root, name) => {
    const triggers = root.querySelectorAll('.page-toolbar__actions [popovertarget]').filter((el) => /-(?:page|tools)-menu$/.test(String(el.getAttribute('popovertarget'))));
    for (const el of triggers) {
      assert.ok(el.classList.contains('page-tools-btn'), `${name}: ${nameOf(el)} baut am Baustein vorbei`);
      assert.equal(el.querySelector('[data-lucide]')?.getAttribute('data-lucide'), 'ellipsis', `${name}: EIN Zeichen fuer das Menue`);
    }
    return name === 'dashboard' ? 0 : triggers.length;
  });
});

test('R24: der Kopf der Uebersicht steht wie ein Modulkopf (Werkzeuge y14, Blatt mobil <= 120)', async () => {
  const css = appCss('dashboard.css');
  await withPage('dashboard', 390, (root) => {
    const page = one(root, '.dashboard');
    const tools = one(root, '.dashboard-overview__tools');
    assert.equal(len(css, page, 'padding-block-start', DESKTOP), tok('--space-3'), 'Desktop: oben das Polster der Titelzeile');
    assert.equal(len(css, tools, 'min-block-size', DESKTOP), tok('--target-base', DESKTOP), 'die Werkzeugzeile ist ein Ziel hoch');
    assert.equal(val(css, tools, 'align-items', DESKTOP), 'center');
    for (const env of [PHONE, DESKTOP]) assert.equal(px(val(css, one(root, '.dashboard-masthead'), 'padding-top', env) ?? '0'), 0, 'das Kopfband polstert oben nicht');
    assert.equal(len(css, page, 'padding-top', PHONE), tok('--space-2'), 'mobil 8px bis zur Werkzeugzeile');
    assert.equal(len(css, one(root, '.today-cockpit'), 'padding-top', PHONE), 0, 'den Abstand zum Blatt traegt allein die Luecke des Kopfbands');
  });
});

test('R24 G5 P0-1: in der schmalen Zyklus-Spalte nimmt die Kennzahlseite die volle Breite', async () => {
  // `.cycle-stats` ist ein Groessen-Container ohne Eigenbreite: ohne `stretch` schrumpft die Seite auf ihr Polster (gemessen 8px).
  const { withHealth } = await import('./health-harness.js');
  const css = appCss('health.css');
  const answers = {
    '/health/cycle/periods': { data: [55, 54, 53].map((id, i) => ({ id, user_id: 1, start_date: `2026-${11 - i}-20`, end_date: `2026-${11 - i}-24` })) },
    '/health/cycle/logs': { data: [] },
    '/health/cycle/settings': { data: { enabled: 1 } },
  };
  await withHealth({ route: '/health/cycle', answers, width: 390 }, ({ container }) => {
    const hero = one(container, '.cycle-hero');
    const side = one(hero, '.cycle-hero__side');
    assert.match(String(val(css, one(side, '.cycle-stats'), 'container', PHONE)), /inline-size/, 'Vorbedingung: die Reihe ist ein Groessen-Container');
    const [narrow, wide] = [639, 640].map((w) => at(PHONE, { width: w }));
    assert.equal(val(css, hero, 'flex-direction', narrow), 'column');
    assert.equal(val(css, side, 'align-self', narrow), 'stretch', 'die Kennzahlseite streckt sich');
    assert.notEqual(val(css, hero, 'flex-direction', wide), 'column', 'ab 640px steht sie neben dem Ring');
  });
});

// ------------------------------------------------------------------ die Wand

test('#1917: der Fuss der Wand hat eine Scroll-Kante - kein Tipp, und sein Endabstand ist genau ihre Hoehe', async () => {
  const { withOverview } = await import('./overview-harness/index.js');
  const css = appCss('dashboard.css');
  await withOverview({ wall: true, width: 1280 }, ({ doc }) => {
    const wall = one(/** @type {any} */ (doc.body), '.wall');
    const foot = one(wall, '.wall__foot');
    for (const [w, scrolls] of /** @type {[number, boolean][]} */ ([[390, true], [519, true], [520, false], [1280, false]])) {
      const env = { ...at(w < 1024 ? PHONE : DESKTOP, { width: w }), containers: { wall: w } };
      const vmin = Math.min(w, env.viewportHeight ?? w) / 100;
      const m = (/** @type {any} */ el, /** @type {string} */ prop, /** @type {string} */ pseudo = '') => px(flat(val(css, el, prop, env, has, pseudo || undefined)).replace(/([\d.]+)vmin/g, (_, n) => `${n * vmin}px`));
      const edge = m(foot, 'block-size', 'before');
      assert.equal(m(wall, 'gap') + m(foot, 'margin-top'), edge, `${w}px: am Scrollende steht der letzte Eintrag genau frei ueber der Kante`);
      if (scrolls) assert.ok(edge >= 48, `${w}px: die Kante traegt erst ab der Hoehe eines Gesichts, hier ${edge}px`);
      else assert.equal(m(foot, 'margin-top'), 0, `${w}px: eine Wand scrollt nicht, die Flaeche wird nicht hoeher`);
      assert.equal(val(css, foot, 'position', env), 'sticky');
      assert.equal(m(foot, 'padding-top'), 0, `${w}px: ein deckendes Polster waere wieder die harte Kante`);
      const edgeOf = (/** @type {string} */ prop) => val(css, foot, prop, env, has, 'before');
      assert.equal(edgeOf('content'), '""', 'ohne `content` gibt es die Kante nicht');
      assert.equal(edgeOf('inset-block-end'), '100%', 'sie liegt UEBER dem Fuss, nicht in ihm');
      assert.equal(edgeOf('pointer-events'), 'none', 'ein Verlauf ueber dem Inhalt nimmt keinen Tipp');
      for (const prop of ['display', 'visibility', 'opacity', 'animation', 'animation-timeline']) assert.equal(edgeOf(prop), null, `die Kante steht still (${prop})`);
      const ground = val(css, foot, 'background', env);
      assert.equal(edgeOf('background'), `linear-gradient(to bottom, transparent, ${ground})`, 'sie muendet in den Grund des Fusses');
    }
  });
});

// ------------------------------------------------------------------ die Kapsel in Ruhe und beim Lesen

test('„Mehr" ist auf einem Einstellungsblatt sofort aktiv, auch nach dem Kaltstart (Critique R19)', async () => {
  // Ein Neuaufbau der Leiste reicht den rohen Pfad herein, zu dem es kein Ziel gibt.
  await withShell({ path: '/settings/personal/notifications' }, ({ $, updateNav }) => {
    const more = $('#more-btn');
    updateNav('/settings/personal/notifications');
    assert.equal(more.getAttribute('aria-current'), 'page');
    updateNav('/calendar');
    assert.equal(more.getAttribute('aria-current'), null, 'auf einem Ziel der Leiste nicht');
  });
});

test('Re-Kritik: die FAB-Reserve der Kapsel steht immer - Kapselbreite und Tabs springen nicht je Seite', async () => {
  await withShell({}, ({ $ }) => {
    const items = $('.nav-bottom__items');
    const layer = $('#fab-layer');
    const reserve = () => [val(shellCss, items, 'padding-inline-end', PHONE, live()), val(shellCss, items, 'inline-size', PHONE, live()), val(shellCss, items, 'width', PHONE, live())];
    const without = reserve();
    layer.insertAdjacentHTML('beforeend', '<button class="page-fab"></button>');
    assert.deepEqual(reserve(), without, 'mit und ohne Knopf dieselbe Kapsel');
    assert.equal(without[1], null, 'keine eigene Breite');
    assert.ok(len(shellCss, items, 'padding-inline-end', PHONE) >= tok('--fab-size'), 'der Knopf passt in die Reserve');
  });
});

/** Die Shell mit beim Lesen minimierter Kapsel (den Zustand setzt utils/nav-minimize.ts, test:ux-utils). @param {(shell: any) => unknown} fn */
const minimized = (fn) => withShell({}, (shell) => {
  shell.updateNav('/');
  const nav = shell.$('.nav-bottom');
  nav.classList.add('nav-bottom--minimized');
  nav.insertAdjacentHTML('beforeend', '<span class="nav-bottom__probe" aria-hidden="true"></span>');
  shell.doc.documentElement.classList.add('nav-minimized');
  shell.$('#fab-layer').insertAdjacentHTML('beforeend', '<div class="page-fab-group"><button class="page-fab"></button></div>');
  const tabs = shell.$('.nav-bottom__items').children;
  tabs[0].classList.add('nav-item--pill');
  return fn({ ...shell, nav, tabs, items: shell.$('.nav-bottom__items') });
});

test('R19/R20: beim Lesen wird die Kapsel eine Pille am aktiven Ziel - unsichtbare Tabs nehmen keinen Tipp', async () => {
  await minimized(({ nav, tabs, items, $, doc }) => {
    nav.setAttribute('style', '--nav-pill-width: 80px; --nav-pill-shift: -120px; --nav-fab-shift: 4px');
    const now = live();
    assert.equal(val(shellCss, items, 'inline-size', PHONE, now), '80px', 'die Kapsel wird zur Pille');
    assert.match(String(val(shellCss, items, 'margin-inline', PHONE, now)), /^max\(0px, .+\) auto$/, 'ihre Startkante steht fest, sie zentriert sich nicht');
    for (const tab of tabs) {
      assert.equal(val(shellCss, tab, 'flex', PHONE, now), 'none', 'die Tabs schrumpfen nicht mit');
      const label = one(tab, '.nav-item__label');
      assert.equal(val(shellCss, label, 'opacity', PHONE, now), '0', 'ohne Label');
      assert.ok(shown(shellCss, label, PHONE, now) && val(shellCss, label, 'visibility', PHONE, now) !== 'hidden', 'der Name bleibt im Baum');
    }
    assert.match(String(val(shellCss, tabs[0], 'translate', PHONE, now)), /-120px/, 'das aktive Ziel wandert per translate');
    assert.deepEqual([...tabs].slice(1).map((t) => val(shellCss, t, 'visibility', PHONE, now)), [...tabs].slice(1).map(() => 'hidden'), 'die anderen nehmen keine Treffer');
    // Mit Fokus in der Leiste faehrt sie aus.
    const focus = live(new Map([[nav, new Set(['focus-within'])]]));
    assert.notEqual(val(shellCss, items, 'inline-size', PHONE, focus), '80px');
    for (const t of tabs) assert.notEqual(val(shellCss, t, 'visibility', PHONE, focus), 'hidden');
    // Der FAB rueckt konzentrisch nach, unter RTL gespiegelt.
    const group = $('.page-fab-group');
    const shift = () => val(shellCss, group, 'translate', PHONE, live());
    const ltr = shift();
    assert.ok(ltr && ltr !== 'none', 'der FAB rueckt nach - per translate, ohne Layout');
    doc.documentElement.setAttribute('dir', 'rtl');
    assert.notEqual(shift(), ltr, 'unter dir=rtl in die andere Richtung');
    // Auf dem Rueckweg stehen die Tabs noch auf ihrer Breite.
    nav.classList.remove('nav-bottom--minimized');
    nav.classList.add('nav-bottom--settling');
    assert.equal(val(shellCss, tabs[1], 'flex', PHONE, live()), 'none', 'auch auf dem Rueckweg');
  });
});

test('R21: minimiert staucht sich die Kapsel per scale, ihre Layout-Hoehe und die Zone stehen still', async () => {
  const { navFlatScale } = await import('../public/utils/nav-minimize.ts');
  assert.deepEqual(navFlatScale(64, 56), { scale: 0.875, unscale: 1.1429 });
  assert.equal(navFlatScale(56, 56), null, 'nichts zu stauchen');
  assert.equal(navFlatScale(0, 56), null, 'ohne Messung kein Faktor');
  await minimized(({ nav, tabs, items, $ }) => {
    nav.setAttribute('style', '--nav-flat-scale: 0.875; --nav-flat-unscale: 1.1429');
    const now = live();
    assert.equal(val(shellCss, items, 'scale', PHONE, now), '1 0.875');
    assert.equal(val(shellCss, items, 'transform-origin', PHONE, now), '50% 100%', 'die Unterkante steht');
    assert.equal(val(shellCss, tabs[0], 'scale', PHONE, now), '1 1.1429', 'die Zeichen werden nicht mitgestaucht');
    const height = len(shellCss, items, 'min-height', PHONE, now);
    nav.classList.remove('nav-bottom--minimized');
    assert.equal(height, len(shellCss, items, 'min-height', PHONE, live()), 'per `min-height` wanderte die Oberkante samt Zone: ein Layout-Shift je Frame');
    nav.classList.add('nav-bottom--minimized');
    // Browser ohne `translate`: dort bleibt die flachere Hoehe.
    const flatHeight = tok('--nav-height-minimized');
    assert.equal(len(shellCss, items, 'min-height', { ...PHONE, supports: false }, live()), flatHeight);
    assert.equal(len(shellCss, $('.nav-bottom__probe'), 'min-height', PHONE), flatHeight, 'der Messfuehler loest die minimierte Hoehe auf');
    assert.ok(flatHeight >= tok('--target-base'), 'ein Ziel hoch: die Tabs behalten ihre Trefferflaeche');
    const way = String(val(shellCss, items, 'transition', PHONE, live()));
    assert.match(way, /inline-size/, 'die Breite gleitet');
    assert.match(way, /scale/, 'das Stauchen gleitet');
    const calm = { ...PHONE, media: { ...PHONE.media, 'prefers-reduced-motion': 'reduce' } };
    for (const el of [items, tabs[0], one(tabs[0], '.nav-item__label')]) assert.equal(val(shellCss, el, 'transition', calm, live()), 'none', `reduzierte Bewegung: ${nameOf(el)} gleitet nicht`);
  });
});

test('R20: der Shell-Nachlauf ist unsichtbar und damit kein Layout-Shift', async () => {
  await withShell({}, ({ $ }) => {
    const page = $('#main-content > .page-transition');
    assert.equal(px(flat(val(shellCss, page, 'block-size', PHONE, has, 'after'))), len(shellCss, page, '--shell-tail', PHONE), 'der Platz bleibt');
    assert.equal(val(shellCss, page, 'visibility', PHONE, has, 'after'), 'hidden');
  });
});

// ------------------------------------------------------------------ Blaetter

test('R21: die Titelkante im Blatt steht - die erste Zeile mittig neben den Knoepfen', async () => {
  // Von Aufgabe zu Aufgabe sprang der Titel um 12px, je nachdem ob er ein- oder zweizeilig war.
  const { parseHtml } = await import('./fake-dom.js');
  const root = /** @type {any} */ (parseHtml('<div class="modal-panel"><div class="modal-panel__header"><h2 class="modal-panel__title">Titel</h2><div class="modal-panel__header-actions"><button class="modal-panel__close"></button></div></div></div>'));
  const [head, title, close] = ['.modal-panel__header', '.modal-panel__title', '.modal-panel__close'].map((sel) => one(root, sel));
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(val(shellCss, head, 'align-items', env), 'flex-start', 'zentriert rutschte ein zweizeiliger Titel hoch');
    const line = len(shellCss, title, 'font-size', env) * Number(val(shellCss, title, 'line-height', env));
    const button = len(shellCss, close, 'height', env);
    assert.ok(Math.abs(len(shellCss, title, 'margin-block-start', env) - (button - line) / 2) < 0.01, `${env.viewport}px: die erste Zeile steht mittig neben dem Knopf`);
  }
});

test('R21 S7 / R22 S10: das Mehr-Blatt hat einen festen Fuss, gruppierten Grund und Worte mit voller Spalte', async () => {
  // Einstellungen, Hilfe, Neuigkeiten und Abmelden lagen am Ende des Koerpers: bei 375x667 ganz ausserhalb.
  await withShell({}, ({ $ }) => {
    const sheet = $('.more-sheet');
    const [body, foot, system] = [$('.more-sheet__body'), $('.more-sheet__foot'), $('.more-sheet__system')];
    assert.ok(foot.contains(system) && !body.contains(foot) && foot.parentElement === sheet, 'der Fuss steht neben dem Koerper, nicht in ihm');
    assert.equal(val(shellCss, foot, 'flex-shrink', PHONE), '0', 'der Fuss schrumpft nie');
    assert.match(String(val(shellCss, body, 'overflow-y', PHONE)), /auto|scroll/, 'nur die Module scrollen');
    const list = $('.more-sheet__list');
    assert.equal(val(shellCss, list, 'box-shadow', PHONE), null, 'keine Karte mit Schatten auf dem Blatt');
    assert.equal(val(shellCss, sheet, 'background-color', PHONE), shellCss.resolve('var(--color-bg)', /** @type {any} */ (sheet)), 'das Blatt traegt den gruppierten Grund');
    assert.notEqual(val(shellCss, list, 'background-color', PHONE) ?? val(shellCss, list, 'background', PHONE), val(shellCss, sheet, 'background-color', PHONE), 'und die Listen heben sich davon ab');
    const actions = system.querySelectorAll('.more-action');
    assert.equal(actions.length, 4);
    // „Einstel-lungen": 69px fuer ein Wort von rund 72px.
    for (const el of actions) for (const side of ['padding-left', 'padding-right']) assert.equal(len(shellCss, el, side, PHONE), 0, 'kein Innenrand in der Breite');
    assert.ok(len(shellCss, system, 'gap', PHONE) > 0, 'den Abstand gibt das Raster');
  });
});

// ------------------------------------------------------------------ Namen und Zustaende der Navigation

/** Die benannten Gruppen unter `root` als [Name, Ziele]. @param {any} root */
const groupsOf = (root) => [...root.querySelectorAll('[role="group"]')].map((group) => {
  const label = root.querySelector(`#${group.getAttribute('aria-labelledby')}`);
  return [label?.textContent, [...group.querySelectorAll('[data-nav-id]')].map((el) => el.dataset.navId)];
});

test('jede Sektion ist eine benannte Gruppe, in der Seitenleiste wie im Mehr-Blatt - eine einzelne Zeile traegt keinen Kopf', async () => {
  await withShell({ width: 1280 }, ({ $ }) => {
    for (const [where, least] of /** @type {[string, number][]} */ ([['.nav-sidebar', 3], ['.more-sheet', 3]])) {
      const groups = groupsOf($(where));
      assert.deepEqual(groups.map(([name]) => name).slice(0, 3), ['nav.sectionPlan', 'nav.sectionHousehold', 'nav.sectionPeople'], where);
      assert.ok(groups.length >= least);
      for (const [name, entries] of groups) assert.ok(entries.length >= 2, `${where}: ${name} steht ueber nur ${entries.length} Ziel`);
      const named = groups.flatMap(([, entries]) => entries);
      assert.ok(!named.includes('budget'), `${where}: Budget steht allein und damit ohne Kopf`);
      assert.ok($(where).querySelector('[data-nav-id="budget"]'), `${where}: Vorbedingung, Budget ist da`);
    }
  });
});

test('die Kueche ist EIN Ziel, heisst immer Kueche und sagt Vorlesern, wohin sie fuehrt', async () => {
  await withShell({ width: 1280 }, ({ $, updateNav }) => {
    for (const where of ['.nav-sidebar', '.nav-bottom', '.more-sheet']) {
      const entries = $(where).querySelectorAll('[data-nav-id="kitchen"]').length;
      assert.equal(entries, where === '.more-sheet' ? 0 : 1, `${where}: Essensplan, Rezepte, Einkauf und Vorrat stehen hinter einem Eintrag`);
    }
    for (const el of [$('#kitchen-btn'), $('#sidebar-kitchen-nav')]) {
      updateNav('/recipes');
      assert.equal(el.getAttribute('aria-current'), 'page');
      assert.equal(el.getAttribute('aria-label'), 'nav.kitchenActiveLabel{"section":"nav.recipes"}');
      assert.equal(el.querySelector('.nav-item__label')?.textContent, 'nav.kitchen', 'das sichtbare Wort bleibt stehen');
      updateNav('/tasks');
      assert.equal(el.getAttribute('aria-current'), null);
      assert.match(String(el.getAttribute('aria-label')), /^nav\.kitchenGoLabel\{"section":"nav\./);
      assert.equal(el.querySelector('.nav-item__label')?.textContent, 'nav.kitchen');
    }
  });
});

test('„Mehr" bleibt „Mehr": der Name nennt das Ziel dahinter, der Ton ist der des Ziels - in Ruhe keiner', async () => {
  await withShell({}, ({ $, updateNav }) => {
    const more = $('#more-btn');
    const tone = () => more.style.getPropertyValue('--item-module-accent');
    updateNav('/notes');
    assert.equal(more.getAttribute('aria-current'), 'page');
    assert.equal(more.getAttribute('aria-label'), 'nav.moreActiveLabel{"section":"nav.notes"}');
    assert.equal(tone(), 'var(--module-notes)');
    assert.equal(more.querySelector('.nav-item__label')?.textContent, 'nav.more', 'das sichtbare Wort bleibt');
    updateNav('/');
    assert.equal(more.getAttribute('aria-label'), 'nav.more');
    assert.equal(tone(), '', 'der Ueberlauf saehe mit Akzent aus wie der aktive Reiter');
    assert.equal(more.querySelector('.nav-item__label')?.textContent, 'nav.more');
  });
});

test('ein Aktiv-Indikator erscheint an seinem Ziel: unsichtbar gebaut, die erste Platzierung ohne Uebergang', async () => {
  for (const [width, selector] of /** @type {[number, string][]} */ ([[1280, '.nav-sidebar__indicator'], [390, '.nav-bottom__indicator']])) {
    await withShell({ width, path: '/tasks' }, async ({ $, doc }) => {
      const { positionSidebarIndicator, positionTabIndicator } = await import('../public/shell/router/nav-indicator.ts');
      const place = () => { positionSidebarIndicator(); positionTabIndicator(); };
      /** @type {(() => void)[]} */
      const frames = [];
      const raf = globalThis.requestAnimationFrame;
      /** @type {any} */ (globalThis).requestAnimationFrame = (/** @type {() => void} */ fn) => frames.push(fn);
      const drain = () => { while (frames.length) frames.shift()?.(); };
      try {
        const indicator = /** @type {any} */ ($(selector));
        assert.equal(indicator.style.opacity, '0', `${selector}: frisch gebaut unsichtbar`);
        for (const el of doc.querySelectorAll('.nav-item[data-route="/tasks"]')) el.setAttribute('aria-current', 'page');
        indicator.checkVisibility = () => false;
        place();
        assert.equal(indicator.style.transition, 'none', `${selector}: der erste Platz ist ein Sprung`);
        drain();
        assert.equal(indicator.dataset.placed, undefined, `${selector}: ungezeichnet gilt er nicht als platziert`);
        indicator.checkVisibility = () => true;
        place();
        assert.equal(indicator.style.transition, 'none', `${selector}: also springt auch der naechste`);
        drain();
        place();
        assert.equal(indicator.style.transition, '', `${selector}: gezeichnet und platziert gleitet er`);
      } finally { globalThis.requestAnimationFrame = raf; }
    });
  }
});

test('die Suche im Mehr-Blatt schliesst das Blatt sofort und oeffnet die Palette ein Bild spaeter, ohne den Fokus zurueckzuholen', async () => {
  await withShell({ path: '/tasks' }, async ({ app, $ }) => {
    const { initMoreSheet } = await import('../public/shell/router/more-sheet.ts');
    /** @type {string[]} */
    const log = [];
    /** @type {(() => void)[]} */
    const frames = [];
    const raf = globalThis.requestAnimationFrame;
    const sheet = $('#more-sheet');
    // Die Shell der Suite hat keine Palette; hier bekommt das Blatt eine.
    initMoreSheet(/** @type {any} */ (app), () => { log.push(`Palette, Blatt ${sheet.getAttribute('aria-hidden')}, Uebergang ${sheet.style.transition}`); });
    /** @type {any} */ (globalThis).requestAnimationFrame = (/** @type {() => void} */ fn) => frames.push(fn);
    try {
      sheet.setAttribute('aria-hidden', 'false');
      const search = $('#more-sheet-search');
      search.focus();
      const more = $('#more-btn');
      more.focus = () => { log.push('Fokus zurueck auf Mehr'); };
      search.dispatchEvent({ type: 'click', target: search, preventDefault() {} });
      assert.equal(sheet.getAttribute('aria-hidden'), 'true', 'das Blatt ist zu, bevor die Palette aufgeht');
      assert.deepEqual(log, [], 'die Palette wartet auf das naechste Bild');
      while (frames.length) frames.shift()?.();
      await new Promise((done) => { setTimeout(done, 5); }); // returnFocus() setzt den Fokus erst mit einem Timer
      assert.deepEqual(log, ['Palette, Blatt true, Uebergang none'], 'eine Bewegung, nicht zwei, und kein Fokus dazwischen');
      assert.equal(sheet.style.transition, '', 'danach gleitet das Blatt wieder');
    } finally { globalThis.requestAnimationFrame = raf; }
  });
});

test('ein Wandtablett sieht seine vier Ziele, ein haushaltweit abgeschaltetes nicht - die Uebersicht bleibt immer', async () => {
  await withShell({ width: 1280 }, async () => {
    const { routerState } = await import('../public/shell/router/state.ts');
    const { navItems } = await import('../public/shell/router/nav-items.ts');
    const paths = (/** @type {string[]} */ off) => {
      Object.assign(routerState, { currentUser: { id: 9, role: 'member', access_scope: 'display' }, _disabledModules: new Set(off) });
      return navItems().map((item) => item.path);
    };
    assert.deepEqual(paths([]), ['/', '/calendar', '/tasks', '/rewards']);
    // Der Router weist ein abgeschaltetes Modul ohnehin ab: der Tipp fuehrte zurueck auf die Uebersicht.
    assert.deepEqual(paths(['calendar', 'dashboard']), ['/', '/tasks', '/rewards']);
  });
});

test('die Kapsel ist eine benannte Navigation mit einem Knopf, der das Mehr-Blatt oeffnet - keine Reiterleiste', async () => {
  await withShell({}, ({ app, $ }) => {
    const nav = $('.nav-bottom');
    assert.equal(nav.tag, 'nav');
    assert.equal(nav.getAttribute('aria-label'), 'nav.navigation');
    assert.deepEqual([nav, $('.nav-sidebar'), ...nav.querySelectorAll('[role]'), ...$('.nav-sidebar').querySelectorAll('[role]')]
      .filter((el) => /^tab/.test(el.getAttribute('role') ?? '')).map(nameOf), []);
    const more = $('#more-btn');
    assert.deepEqual([more.tag, more.getAttribute('aria-expanded')], ['button', 'false']);
    assert.ok(app.querySelector(`#${more.getAttribute('aria-controls')}`)?.classList.contains('more-sheet'), 'der Knopf nennt sein Blatt');
    assert.equal($('#main-content').getAttribute('tabindex'), '-1', 'der Inhalt nimmt nach einem Wechsel den Fokus, steht aber nicht in der Tab-Folge');
    const search = $('#more-sheet-search');
    assert.deepEqual([search.tag, search.getAttribute('type'), search.getAttribute('role')], ['button', 'button', null], 'ein echter Knopf, keine Rolle auf einem div');
  });
});

test('ein Ziel im Mehr-Blatt schliesst es, auch wenn die Eintraege nach dem Verdrahten neu gebaut wurden', async () => {
  await withShell({}, ({ $ }) => {
    const [more, sheet, body] = [$('#more-btn'), $('#more-sheet'), $('.more-sheet__body')];
    /** @type {any} */ (more).click();
    assert.equal(sheet.getAttribute('aria-hidden'), 'false', 'Vorbedingung: das Blatt ist offen');
    // Ein neuer Favorit, ein abgeschaltetes Modul: dieselben Eintraege als neue Elemente.
    body.replaceChildren();
    body.insertAdjacentHTML('beforeend', '<a class="more-item" data-route="/notes"><span class="more-item__label">Notizen</span></a><p class="hinweis">kein Ziel</p>');
    /** @type {any} */ (one(body, '.hinweis')).click();
    assert.equal(sheet.getAttribute('aria-hidden'), 'false', 'was kein Ziel ist, schliesst nicht');
    /** @type {any} */ (one(body, '.more-item__label')).click();
    assert.equal(sheet.getAttribute('aria-hidden'), 'true');
  });
});

/** Ein Element mit seinen Pseudoklassen, sonst der Baum. @param {any} el @param {string[]} names */
const during = (el, ...names) => live(new Map([[el, new Set(names)]]));

test('der aktive Reiter: neutrale Mulden, EIN Indikator in der Stimme, das Wort in der Tinte, mit Luft und ohne zweite Toenung', async () => {
  await withShell({ path: '/tasks' }, ({ $, updateNav }) => {
    updateNav('/tasks');
    const state = live();
    const items = $('.nav-bottom__items').querySelectorAll('.nav-item');
    const [active, ...more] = items.filter((el) => el.getAttribute('aria-current') === 'page');
    assert.ok(active && !more.length, 'Vorbedingung: ein Reiter ist aktiv');
    const rest = items.filter((el) => el !== active);
    const ink = `color-mix(in srgb, ${shellCss.resolve('var(--color-accent)', ROOT, { env: PHONE })} 70%, ${shellCss.resolve('var(--color-text-primary)', ROOT, { env: PHONE })})`;
    const label = one(active, '.nav-item__label');
    assert.equal(val(shellCss, label, 'color', PHONE, state).replace(/([()]) | (?=\))/g, '$1'), ink, 'roher Akzent auf akzent-getoenter Flaeche riss AA');
    assert.equal(val(shellCss, label, 'font-weight', PHONE, state), '600');
    const wells = new Set(rest.map((el) => val(shellCss, one(el, '.nav-item__icon-well'), 'background-color', PHONE, state)));
    assert.equal(wells.size, 1, `jede ruhende Mulde sieht gleich aus: ${[...wells]}`);
    assert.doesNotMatch(String([...wells][0]), /color-mix/, 'neutral, ohne Akzent');
    assert.equal(val(shellCss, one(active, '.nav-item__icon-well'), 'background-color', PHONE, state), 'transparent', 'unter dem Indikator liegt keine zweite Flaeche');
    const pill = $('.nav-bottom__indicator');
    const accent = shellCss.resolve('var(--color-accent)', ROOT, { env: PHONE });
    for (const env of [PHONE, { ...PHONE, media: { ...PHONE.media, 'prefers-reduced-transparency': 'reduce' } }]) {
      assert.ok(String(val(shellCss, pill, 'background-color', env, state)).includes(String(accent)), 'die Pille traegt die Stimme, auch ohne Transparenz');
    }
    assert.ok([null, 'transparent', 'none'].includes(val(shellCss, pill, 'background-color', PHONE, state, 'before')), 'kein zweiter Ton auf der Pille: matschige Kante');
  });
});

test('Tastatur, Druck und Praeferenzen an der Kapsel: Ring um die Mulde, Druck an der Mulde, Unterstreichung und Rand', async () => {
  await withShell({ path: '/tasks' }, ({ $, updateNav }) => {
    updateNav('/tasks');
    const active = $('.nav-bottom__items .nav-item[aria-current="page"]');
    for (const item of $('.nav-bottom__items').querySelectorAll('.nav-item')) {
      const well = one(item, '.nav-item__icon-well');
      const focus = during(item, 'focus-visible');
      const name = nameOf(item);
      assert.equal(val(shellCss, item, 'outline-style', PHONE, focus), 'none', `${name}: der Ring liegt nicht hinter Zeichen und Wort`);
      assert.equal(val(shellCss, well, 'outline-style', PHONE, focus), 'solid', name);
      assert.ok(len(shellCss, well, 'outline-width', PHONE, focus) >= 2 && len(shellCss, well, 'outline-offset', PHONE, focus) > 0, `${name}: aussen um die Mulde`);
      assert.equal(val(shellCss, well, 'outline-color', PHONE, focus), shellCss.resolve('var(--color-accent)', ROOT, { env: PHONE }), `${name}: eine Ringfarbe fuer alle Reiter`);
      const press = during(item, 'active');
      assert.match(String(val(shellCss, well, 'transform', PHONE, press)), /scale\(0\.\d+\)/, `${name}: gedrueckt weicht die Mulde`);
      assert.ok([null, 'none'].includes(val(shellCss, item, 'transform', PHONE, press)), `${name}: das Ziel selbst schrumpft nicht unter dem Finger`);
      const still = { ...PHONE, media: { ...PHONE.media, 'prefers-reduced-motion': 'reduce' } };
      assert.equal(val(shellCss, well, 'transform', still, press), 'none', `${name}: reduzierte Bewegung`);
    }
    // Farbe allein traegt den Zustand weder bei hohem Kontrast noch in erzwungenen Farben.
    const media = (/** @type {Record<string, string>} */ more) => ({ ...PHONE, media: { ...PHONE.media, ...more } });
    assert.match(String(val(shellCss, active, 'text-decoration', media({ 'prefers-contrast': 'more' }))), /underline/);
    assert.deepEqual([val(shellCss, active, 'border-bottom-style', media({ 'forced-colors': 'active' })), val(shellCss, active, 'border-bottom-color', media({ 'forced-colors': 'active' }))], ['solid', 'Highlight']);
    const search = $('#more-sheet-search');
    const focused = during(search, 'focus-visible');
    assert.equal(val(shellCss, search, 'outline-style', PHONE, focused), 'solid', 'auch die Suche im Mehr-Blatt zeigt ihren Ring');
    assert.notEqual(val(shellCss, search, 'box-shadow', PHONE, focused) ?? 'none', 'none');
  });
});

test('Reiter: eine Mulde ab 44 x 40, das Wort bricht auf zwei Zeilen um, und die Kapsel waechst mit', async () => {
  await withShell({}, ({ $ }) => {
    const row = $('.nav-bottom__items');
    const height = len(shellCss, row, 'min-height', PHONE);
    assert.ok(height >= 60 && height <= 64, `Leiste ${height}px`);
    assert.ok([null, 'auto'].includes(val(shellCss, row, 'height', PHONE)), 'keine feste Hoehe: zwei Zeilen Wort brauchen Platz');
    for (const item of row.querySelectorAll('.nav-item')) {
      const [well, label] = [one(item, '.nav-item__icon-well'), one(item, '.nav-item__label')];
      const name = nameOf(item);
      assert.ok(len(shellCss, well, 'width', PHONE) >= 44 && len(shellCss, well, 'height', PHONE) >= 40, `${name}: kein 32px-Streifen`);
      assert.ok(len(shellCss, well, 'border-radius', PHONE) >= 20, `${name}: eine Kapsel`);
      for (const side of ['padding-top', 'padding-bottom']) assert.ok(len(shellCss, item, side, PHONE) <= 2, `${name}: ${side} naehme dem Wort die Hoehe`);
      assert.equal(val(shellCss, label, 'white-space', PHONE), 'normal', name);
      assert.equal(val(shellCss, label, '-webkit-line-clamp', PHONE), '2', name);
      assert.equal(val(shellCss, label, 'overflow-wrap', PHONE), 'anywhere', `${name}: ein langes Wort bricht`);
      assert.ok(Number(val(shellCss, label, 'line-height', PHONE)) >= 1.1, `${name}: Unterlaengen nicht beschnitten`);
      assert.equal(val(shellCss, label, 'max-width', PHONE), '100%', name);
    }
  });
  // In der Seitenleiste steht das Wort in EINER Zeile und kuerzt.
  await withShell({ width: 1280 }, ({ $ }) => {
    for (const label of $('.nav-sidebar__items').querySelectorAll('.nav-item__label')) {
      assert.deepEqual(['white-space', 'overflow', 'text-overflow'].map((p) => val(shellCss, label, p, DESKTOP)), ['nowrap', 'hidden', 'ellipsis']);
    }
  });
});

test('kein Wort der Kapsel ist in einer Sprache laenger, als zwei Zeilen fassen, und der Weg der Kueche nennt ueberall sein Ziel', () => {
  const bar = ['dashboard', 'calendar', 'tasks', 'notes', 'kitchen', 'contacts', 'birthdays', 'budget', 'documents', 'housekeeping',
    'rewards', 'health', 'settings', 'more', 'shopping', 'meals', 'recipes'];
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 10, `Reichweite: ${files.length} Sprachen`);
  for (const file of files) {
    const { nav } = JSON.parse(String(readFileSync(new URL(file, dir), 'utf8')));
    for (const key of bar) if (nav[key]) assert.ok(nav[key].length <= 24, `${file}: nav.${key} "${nav[key]}"`);
    assert.ok(nav.kitchenGoLabel?.includes('{{section}}'), `${file}: nav.kitchenGoLabel`);
  }
});

test('Mehr-Blatt und Suche blenden unter reduzierter Bewegung, statt zu fahren', async () => {
  await withShell({}, ({ $ }) => {
    const still = { ...PHONE, media: { ...PHONE.media, 'prefers-reduced-motion': 'reduce' } };
    for (const [el, open] of /** @type {[any, () => void][]} */ ([
      [$('#more-sheet'), () => $('#more-sheet').setAttribute('aria-hidden', 'false')],
      [$('#search-overlay'), () => $('#search-overlay').classList.add('search-overlay--visible')],
    ])) {
      const read = (/** @type {string} */ prop, /** @type {any} */ env) => String(val(shellCss, el, prop, env, live()));
      assert.match(read('transition', PHONE), /transform \d/, `${nameOf(el)}: sonst faehrt es`);
      const moves = () => read('transition', still).split(/,(?![^(]*\))/).filter((part) => /^\s*(?:transform|translate|all)\b/.test(part) && !/\b0m?s\b/.test(part));
      assert.deepEqual(moves(), [], `${nameOf(el)}: geschlossen`);
      assert.match(read('transition', still), /opacity (?!0m?s)\d/, `${nameOf(el)}: es blendet`);
      assert.equal(read('opacity', still), '0', nameOf(el));
      open();
      assert.equal(read('opacity', still), '1', nameOf(el));
      assert.deepEqual(moves(), [], `${nameOf(el)}: offen`);
    }
  });
});

// ------------------------------------------------------------------ Die Seitenleiste am Desktop

/** Die Hoehe eines Kastens aus seinen Regeln, `inner` ist sein Inhalt. @param {any} el @param {any} env @param {number} inner @param {any} state */
const boxed = (el, env, inner, state) => {
  const of = (/** @type {string} */ prop) => { const v = val(shellCss, el, prop, env, state); return v == null || v === 'auto' || v === 'none' ? 0 : /** @type {number} */ (px(flat(v))); };
  const pad = of('padding-top') + of('padding-bottom') + of('border-top-width') + of('border-bottom-width');
  return Math.max(of('height') || inner + pad, of('min-height')) + of('margin-top') + of('margin-bottom');
};

/** Was die gezeichnete Seitenleiste in einem Fenster von `height` px braucht. @param {any} $ @param {number} height */
function sidebarNeeds($, height) {
  const sidebar = $('.nav-sidebar');
  const state = live();
  const edges = ['top', 'bottom', 'padding-top', 'padding-bottom', 'border-top-width', 'border-bottom-width'].map((p) => len(shellCss, sidebar, p, DESKTOP, state));
  const room = height - edges.reduce((sum, v) => sum + v, 0);
  // Die Kurzfenster-Abfrage misst die Inhaltshoehe der Tafel.
  const env = { ...DESKTOP, viewportHeight: room };
  const gapOf = (/** @type {any} */ el) => { const v = val(shellCss, el, 'gap', env, state); return v == null ? 0 : /** @type {number} */ (px(flat(v))); };
  const label = (/** @type {any} */ el) => len(shellCss, el, 'font-size', env, state) * Number(val(shellCss, el, 'line-height', env, state));
  /** @type {(el: any) => number} */
  const tall = (el) => {
    if (el.classList.contains('nav-item')) return boxed(el, env, 0, state);
    if (el.classList.contains('nav-section-label')) return boxed(el, env, label(el), state);
    if (el.classList.contains('nav-sidebar__logo')) return boxed(el, env, 0, state);
    const kids = el.children.filter((/** @type {any} */ c) => !/indicator|hover|popover-menu(?!__trigger)/.test(c.className));
    return boxed(el, env, kids.reduce((/** @type {number} */ sum, /** @type {any} */ c) => sum + tall(c), 0) + gapOf(el) * Math.max(0, kids.length - 1), state);
  };
  return { room, need: sidebar.children.reduce((/** @type {number} */ sum, /** @type {any} */ c) => sum + tall(c), 0) };
}

test('die Seitenleiste zeigt jedes Modul ohne Scrollen, auf 1280 x 800 und verdichtet auf 1024 x 768', async () => {
  // Vorher brauchte die Liste 750px und sah 580: Geburtstage, Gesundheit und Budget lagen unter der Falz (Critique 2026-09-26).
  await withShell({ width: 1280 }, ({ $ }) => {
    assert.ok($('.nav-sidebar').querySelectorAll('.nav-item').length >= 16, 'Reichweite: jedes Modul, Einstellungen und Konto');
    // 800px Fenster sind genau die 758px der Abfrage: 801 ist das kleinste unverdichtete.
    for (const height of [900, 801, 800, 768]) {
      const { room, need } = sidebarNeeds($, height);
      assert.ok(need > 500, `Reichweite: ${need}px`);
      assert.ok(need <= room, `${height}px Fenster: die Leiste braucht ${need}px und hat ${room}px`);
    }
    for (const row of $('.nav-sidebar').querySelectorAll('.nav-item')) assert.ok(len(shellCss, row, 'min-height', DESKTOP) >= 24, `${nameOf(row)}: WCAG 2.5.8`);
    // Werkzeuge haben keine eigene Zeile: Suche und Einklappen in der Logo-Zeile, der Rest im Konto-Menue.
    for (const tool of ['.nav-sidebar__search', '.nav-sidebar__toggle']) assert.ok(one($('.nav-sidebar__logo'), tool));
    const menu = $('#nav-account-menu');
    assert.equal(menu.getAttribute('role'), 'menu');
    assert.equal($('.nav-sidebar__account-trigger').getAttribute('popovertarget'), 'nav-account-menu');
    for (const entry of ['.nav-account__help', '.nav-item--changelog', '.nav-account__logout']) assert.equal(one(menu, entry).getAttribute('role'), 'menuitem');
    // Die geteilte Menue-Bedienung: ein Tipp auf einen Eintrag schliesst, ohne dass das Menue selbst etwas dafuer tut.
    let closed = 0;
    /** @type {any} */ (menu).hidePopover = () => { closed += 1; };
    menu.insertAdjacentHTML('beforeend', '<button class="popover-menu__item" role="menuitem">Eintrag</button>');
    /** @type {any} */ (menu.querySelectorAll('.popover-menu__item').at(-1)).click();
    assert.equal(closed, 1, 'das Konto-Menue braucht installPopoverMenus()');
  });
});

test('eingeklappt steht jede Zeile der Seitenleiste dort, wo sie ausgeklappt steht', async () => {
  // Sonst springen die Zeilen beim Ausklappen per Hover unter dem Zeiger weg (Uebersicht y 127 -> 69).
  await withShell({ width: 1280 }, ({ $, doc }) => {
    const parts = ['.nav-sidebar__logo', '.nav-section-label', '.nav-sidebar__group', '.nav-sidebar__items .nav-item'].flatMap((sel) => $('.nav-sidebar').querySelectorAll(sel));
    assert.ok(parts.length >= 18, `Reichweite: ${parts.length}`);
    const PROPS = ['height', 'min-height', 'max-height', 'padding-top', 'padding-bottom', 'margin-top', 'margin-bottom', 'display', 'flex-direction', 'line-height', 'font-size', 'gap', 'position'];
    const env = { ...DESKTOP, viewportHeight: 800 };
    const read = () => { const state = live(); return parts.map((el) => PROPS.map((p) => val(shellCss, el, p, env, state))); };
    const open = read();
    const label = one($('.nav-sidebar__items .nav-item'), '.nav-item__label');
    assert.notEqual(val(shellCss, label, 'opacity', env, live()), '0');
    /** @type {any} */ (doc.documentElement).classList.add('sidebar-collapsed');
    assert.equal(val(shellCss, label, 'opacity', env, live()), '0', 'Vorbedingung: eingeklappt');
    assert.deepEqual(read(), open);
  });
});

test('Seitenleiste: der Scrollbalken ist mit der Maus zu greifen (#970), das Zaehl-Badge steht ausgeklappt am Zeilenende', async () => {
  await withShell({ width: 1280 }, ({ $, doc }) => {
    const list = $('.nav-sidebar__items');
    assert.equal(val(shellCss, list, 'scrollbar-width', DESKTOP), 'thin');
    assert.match(String(val(shellCss, list, 'scrollbar-color', DESKTOP)), /^color-mix\(.+\) transparent$/, 'der Daumen in der Farbe der App');
    assert.notEqual(val(shellCss, list, 'display', DESKTOP, has, '-webkit-scrollbar'), 'none');
    const wrap = one($('.nav-sidebar__items .nav-item'), '.nav-item__icon-wrap');
    wrap.insertAdjacentHTML('beforeend', '<span class="nav-badge">3</span>');
    const badge = one(wrap, '.nav-badge');
    assert.deepEqual(['position', 'margin-inline-start', 'order'].map((p) => val(shellCss, badge, p, DESKTOP, live())), ['static', 'auto', '1']);
    assert.equal(val(shellCss, wrap, 'display', DESKTOP, live()), 'contents', 'sonst schiebt es nur in der Mulde');
    /** @type {any} */ (doc.documentElement).classList.add('sidebar-collapsed');
    assert.equal(val(shellCss, badge, 'position', DESKTOP, live()), 'absolute', 'eingeklappt an der Mulde');
  });
});
