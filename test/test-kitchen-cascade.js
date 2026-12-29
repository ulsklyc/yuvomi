/**
 * Tests: Kuechen-Leiste und Auswahl-Kapsel, gemessen am gezeichneten Markup (R8, Phase 4).
 * Modul: public/styles/kitchen-tabs.css und sub-tabs.css an den Abzuegen des Seiten-Golden-Masters,
 *        public/utils/kitchen-tabs.ts und segment-indicator.ts an der echten Leiste
 *
 * WARUM: Diese Zusagen standen als Regex auf Regel- und Quelltext in test-kitchen-tabs.js. Eine Regel
 * galt dort als eingehalten, wenn sie im Blatt STAND; ob sie das gezeichnete Element trifft und gewinnt,
 * blieb offen. Die reinen Funktionen und die Mathematik der Kapsel misst weiter jene Suite.
 *
 * GRENZE: kein Layout. Die gerenderte Breite misst test:kitchen-tabs-fit-browser.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-kitchen-cascade.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, live, masters, nameOf, one, snapshot, within, withShell } from './drawn-app.js';
import { readFileSync } from './read-source.js';
import { DESKTOP, PHONE, at, parseHtml, px, token } from './css-cascade.js';
import { FakeElement } from './fake-dom.js';
import { withMeals } from './meals-harness.js';
import { stage } from './overview-harness/stage.js';
import { mountKitchenSearchTrailing, renderKitchenTabsBar } from '../public/utils/kitchen-tabs.ts';
import { ingredientRowHTML } from '../public/utils/ingredient-row.ts';
import { swapPage } from '../public/utils/view-transition.ts';
import { todayKey } from '../public/shared/date.ts';

const KITCHEN = ['meals', 'pantry', 'recipes', 'shopping'];
const ALL = await masters(() => true);
/** Jede Kuechen-Leiste der Abzuege. */
const BARS = ALL.flatMap((m) => {
  const bar = m.root.querySelector('.kitchen-tabs-bar');
  return bar ? [{ ...m, bar, css: appCss(m.sheet), where: `${m.page}/${m.state}` }] : [];
});
/** @typedef {(typeof BARS)[number]} Bar */
/** Die Abzuege aendern sich nicht: die Kaskade merkt sich ihre Antworten. Wer am Baum dreht, nimmt `live()`. */
const STILL = snapshot();
/** Der geltende Wert am Element einer Seite. @param {Pick<Bar, 'css'>} m @param {any} el @param {string} prop @param {typeof PHONE} base @param {{ pseudo?: string, state?: any }} [more] */
const read = (m, el, prop, base, more = {}) => m.css.value(el, prop, { env: within(m.css, base), state: STILL, ...more });
/** Eine Seite je Station: dort ist der Stand admin-mobile gezeichnet. */
const MOBILE = BARS.filter((b) => b.state === 'admin-mobile');
/** Die Breiten der Telefon-Fassung, samt der letzten vor dem Umbruch. */
const PHONES = [320, 375, 430, 639].map((width) => at(PHONE, { width }));

test('Reichweite: jede Kuechen-Station steht mit ihrer Leiste in den Abzuegen', () => {
  assert.deepEqual([...new Set(BARS.map((b) => b.page))].sort(), KITCHEN);
  assert.deepEqual(MOBILE.map((b) => b.page).sort(), KITCHEN);
});

// D11 (Critique R21): die Kapsel war mobil ein 58x48-Fast-Kreis mit 3px Luft, "Vorrat11" klebte.
test('Kueche mobil D11: Kapsel 36-40px hoch, 12px Luft ums Wort, der Zaehler mit Abstand', () => {
  for (const m of MOBILE) {
    for (const env of PHONES) {
      const where = `${m.page} bei ${env.viewport}px`;
      const block = px(read(m, m.bar, '--seg-pill-block', env));
      assert.ok(block >= 36 && block <= 40, `${where}: die aktive Kapsel ist ${block}px hoch`);
      const outset = px(read(m, m.bar, '--seg-pill-outset', env));
      for (const tab of m.bar.querySelectorAll('.sub-tab')) {
        for (const side of ['padding-inline-start', 'padding-inline-end']) assert.equal(px(read(m, tab, side, env)) + outset, 12, `${where}: ${side} plus Ueberstand der Kapsel`);
        assert.ok(px(read(m, tab, 'gap', env)) >= 4, `${where}: der Zaehler klebt am Wort`);
        const badge = one(tab, '.sub-tab__badge');
        for (const side of ['padding-inline-start', 'padding-inline-end']) assert.ok(px(read(m, badge, side, env)) >= 4, `${where}: der Zaehler hat keine Luft in seiner Marke`);
        // In der zurueckgenommenen Tinte des Reiters stand die Zahl bei 4.02:1.
        assert.equal(read(m, badge, 'color', env), token('--color-text-primary'), `${where}: die Zahl traegt volle Tinte`);
      }
    }
  }
});

test('Kueche: eine Seite heisst in ihrer Ueberschrift wie ihr Reiter, und der Weg in den Einkauf heisst ueberall gleich', () => {
  const words = (/** @type {any} */ el) => String(el.textContent).trim();
  for (const m of MOBILE) assert.equal(words(one(/** @type {any} */ (m.root), 'h1')), words(one(m.bar, '[aria-current="page"], [aria-selected="true"]')).replace(/\d+$/, ''), m.page);
  const { toShoppingList, toShoppingListNamed } = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).common;
  const named = new RegExp(`^${toShoppingListNamed.replace(/\{\{\w+\}\}/g, '.+')}$`);
  for (const page of ['meals', 'recipes']) {
    const said = BARS.filter((m) => m.page === page).flatMap((m) => [...m.root.querySelectorAll('button')]).map((el) => el.getAttribute('aria-label') ?? words(el));
    assert.ok(said.some((s) => s === toShoppingList || named.test(s)), page);
  }
});

test('Kueche mobil: Siegel und Titel weichen, jede Zahl bleibt eine Zahl, kein Seitenkopf rueckt in die Leiste', () => {
  for (const m of MOBILE) {
    for (const env of PHONES) {
      const where = `${m.page} bei ${env.viewport}px`;
      for (const sel of ['.module-seal', '.sub-tabs-bar__title']) assert.equal(read(m, one(m.bar, sel), 'display', env), 'none', `${where}: ${sel}`);
      for (const badge of m.bar.querySelectorAll('.sub-tab__badge')) {
        assert.notEqual(read(m, badge, 'color', env), 'transparent', `${where}: der Zaehler schrumpft zum Punkt`);
        assert.ok(px(read(m, badge, 'min-width', env)) >= 16, `${where}: der Zaehler bleibt eine Pille`);
      }
      const head = one(m.root, '.page-toolbar');
      const margin = read(m, head, 'margin-block-start', env) ?? read(m, head, 'margin-top', env);
      assert.ok(margin == null || px(margin) >= 0, `${where}: der Kopf rueckt in die Zeile der Leiste (${margin})`);
    }
    assert.notEqual(read(m, one(m.bar, '.module-seal'), 'display', DESKTOP), 'none', `${m.page}: am Desktop steht das Siegel`);
  }
});

/**
 * R9: vier Tabs passen bei 375px ohne Scrollen. Alle Laengen kommen aus der Kaskade am gezeichneten
 * Element; nur die Wortbreiten sind gemessen (de, --text-sm, inaktiv/aktiv; Deutsch ist die laengste
 * Locale, fuer die die Leiste ausgelegt ist).
 */
test('Kueche mobil: die Leiste passt bei 375px in allen vier Tabs ohne Scrollen (R9)', () => {
  /** @type {Record<string, [number, number]>} */
  const WORD = { '/meals': [72, 73.7], '/recipes': [53.9, 55], '/shopping': [48.8, 50.2], '/pantry': [40.9, 42] };
  const DIGITS = 15.8;
  const env = at(PHONE, { width: 375 });
  for (const m of MOBILE) {
    const len = (/** @type {any} */ el, /** @type {string} */ prop) => px(read(m, el, prop, env) ?? '0', { percent: 375 });
    const tabs = [...m.bar.querySelectorAll('.sub-tab')];
    assert.equal(tabs.length, 4, m.page);
    let need = len(m.bar, 'padding-inline-start') + 3 * len(m.bar, 'gap');
    for (const tab of tabs) {
      const id = tab.dataset.tabId;
      const active = id === `/${m.page}`;
      need += WORD[id][active ? 1 : 0] + len(tab, 'padding-inline-start') + len(tab, 'padding-inline-end');
      if (active || !['/shopping', '/pantry'].includes(id)) continue;
      const badge = one(tab, '.sub-tab__badge');
      need += len(tab, 'gap') + len(badge, 'margin-inline-start') + Math.max(len(badge, 'min-width'), DIGITS + len(badge, 'padding-inline-start') + len(badge, 'padding-inline-end'));
    }
    const zone = one(m.bar, '.kitchen-tabs-bar__trailing');
    const button = zone.querySelector('button');
    assert.equal(button != null, ['recipes', 'pantry'].includes(m.page), `${m.page}: nur Rezepte und Vorrat tragen einen Suchschalter`);
    if (button) {
      const width = len(button, 'min-width');
      assert.ok(width >= 24, `${m.page}: Suchschalter ${width}px breit - WCAG 2.5.8 braucht 24px`);
      assert.equal(read(m, button, 'max-width', env), null, 'min-width gewinnt gegen max-width: ein Deckel wirkte nicht und verdeckte genau das');
      const margin = len(zone, 'margin-inline-start');
      assert.equal(margin, -px(token('--space-0h')), 'der Rand neben dem Schalter ist --space-0h (#2050)');
      need += margin + len(zone, 'padding-inline-start') + width;
      // Die Trefferflaeche holt das ::before auf --target-base zurueck.
      const inset = px(read(m, button, 'inset-block', env, { pseudo: 'before' }));
      assert.equal(len(button, 'min-height') - 2 * inset, px(m.css.resolve('var(--target-base)', button, { env: within(m.css, env), state: STILL })), `${m.page}: Trefferhoehe des Schalters`);
      assert.equal(read(m, button, 'position', env), 'relative', 'der Bezugsrahmen der Trefferflaeche');
    } else {
      need += len(m.bar, 'padding-inline-end');
    }
    assert.ok(need <= 375, `${m.page}: die Leiste braucht ${need.toFixed(1)}px von 375 - sie scrollt fuer vier Tabs`);
  }
});

test('Trailing-Zone: bis 639px klebt sie an der Endkante, ab 640px ist sie weg', () => {
  for (const m of MOBILE) {
    const zone = one(m.bar, '.kitchen-tabs-bar__trailing');
    for (const env of PHONES) {
      assert.equal(read(m, zone, 'display', env), 'flex', `${m.page} bei ${env.viewport}px`);
      assert.equal(read(m, zone, 'position', env), 'sticky');
      assert.notEqual(read(m, zone, 'inset-inline-end', env), null, 'die Zone klebt am ENDE der Leserichtung');
      for (const side of ['right', 'left']) assert.equal(read(m, zone, side, env), null, `physisches ${side} ist RTL-unsicher`);
    }
    for (const env of [at(PHONE, { width: 640 }), at(PHONE, { width: 820 }), DESKTOP]) assert.equal(read(m, zone, 'display', env), 'none', `${m.page} bei ${env.viewport}px: die Suche steht im Kopf`);
  }
});

test('Die Kuechen-Leiste traegt nur Tabs aus Wort und Zahl, jedes Werkzeug steht in der Trailing-Zone', () => {
  for (const { bar, where } of BARS) {
    for (const el of bar.querySelectorAll('button, .btn')) assert.ok(el.closest('.kitchen-tabs-bar__trailing'), `${where}: ${nameOf(el)} steht zwischen den Tabs`);
    for (const tab of bar.querySelectorAll('.sub-tab')) assert.deepEqual([...tab.children].map((/** @type {any} */ c) => c.className), ['sub-tab__label', 'sub-tab__badge'], where);
  }
});

// ── Die Kapsel aller Leisten ────────────────────────────────────────────────

/** Jede Leiste mit gleitender Kapsel, in jedem Abzug. */
const INDICATED = ALL.flatMap((m) => [...m.root.querySelectorAll('.has-seg-indicator')].map((bar) => ({ ...m, bar, css: appCss(m.sheet), where: `${m.page}/${m.state}: ${nameOf(bar)}` })));

// `offsetLeft` der Eintraege zaehlt ab der Leiste, solange sie positioniert ist. `:where(.has-seg-indicator)` hat
// Spezifitaet 0: eine Regel mit `static` schlaegt es, und in einer gescrollten Leiste steht die Kapsel daneben.
test('Indikator: jede Leiste mit Kapsel ist deren Bezugsrahmen, in jeder Fassung', () => {
  assert.ok(INDICATED.length > 200, `Reichweite: ${INDICATED.length} Leisten`);
  for (const m of INDICATED) {
    for (const env of [m.env, at(PHONE, { width: 375 }), at(PHONE, { width: 820 }), DESKTOP]) assert.match(String(read(m, m.bar, 'position', env)), /^(?:relative|sticky)$/, `${m.where} bei ${env.viewport}px`);
  }
  // Das Vitalwert-Blatt steht in keinem Abzug.
  const sheet = appCss('health.css');
  const ranges = one(parseHtml('<div class="segmented health-vitals__ranges health-vital-sheet__ranges has-seg-indicator"></div>'), '.has-seg-indicator');
  for (const env of [PHONE, DESKTOP]) assert.equal(read({ css: sheet }, ranges, 'position', env), 'relative', 'Vitalwert-Blatt');
});

test('Indikator: eine Kapsel je Leiste, hinter den Worten, gemessen an ihrer Ecke; der aktive Eintrag gibt seine Flaeche ab', () => {
  for (const m of INDICATED) {
    const pills = m.bar.querySelectorAll('.seg-indicator');
    assert.equal(pills.length, 1, m.where);
    const value = (/** @type {any} */ el, /** @type {string} */ prop) => read(m, el, prop, m.env);
    assert.deepEqual(['position', 'z-index', 'transform-origin'].map((p) => value(pills[0], p)), ['absolute', '-1', '0 0'], m.where);
    for (const active of m.bar.querySelectorAll('[data-seg-active]')) assert.deepEqual(['background-color', 'box-shadow'].map((p) => value(active, p)), ['transparent', 'none'], `${m.where}: zwei Flaechen uebereinander`);
  }
});

// R24 E3: ein Reiter steht auf keiner Bahn, sein Ring haette keinen Traeger. Das Segment behaelt Daumen und Kante.
test('R24 E3: der aktive Reiter ist eine getoente Kapsel ohne Ring, das Segment behaelt den Daumen', () => {
  const TINT = 'color-mix(in srgb, var(--active-module-accent, var(--color-accent)) var(--tint-state), transparent)';
  const face = (/** @type {typeof INDICATED[number]} */ m, /** @type {any} */ el, state = /** @type {any} */ (STILL)) => ['background-color', 'box-shadow'].map((p) => read(m, el, p, m.env, { state }));
  const want = (/** @type {typeof INDICATED[number]} */ m, /** @type {any} */ el, /** @type {string} */ value, state = /** @type {any} */ (STILL)) => m.css.resolve(value, el, { env: within(m.css, m.env), state });
  const bare = new Set();
  const tabs = INDICATED.filter((m) => m.bar.querySelector('.sub-tab'));
  const segments = INDICATED.filter((m) => m.bar.classList.contains('segmented'));
  assert.ok(tabs.length > 50 && segments.length > 50, `Reichweite: ${tabs.length} Reiter-Leisten, ${segments.length} Segmente`);
  for (const m of segments) {
    const pill = one(m.bar, '.seg-indicator');
    assert.deepEqual(face(m, pill), [want(m, pill, 'var(--seg-active-bg)'), want(m, pill, 'var(--seg-active-shadow)')], m.where);
  }
  for (const m of tabs) {
    const pill = one(m.bar, '.seg-indicator');
    assert.deepEqual(face(m, pill), [want(m, pill, TINT), 'none'], m.where);
    // Ohne die Kapsel (vor dem Skript) traegt der Reiter dieselbe Flaeche selbst: einmal je Seite.
    if (bare.has(m.page)) continue;
    bare.add(m.page);
    const active = one(m.bar, '.sub-tab--active');
    m.bar.classList.remove('has-seg-indicator');
    active.removeAttribute('data-seg-active');
    try {
      assert.deepEqual(face(m, active, live()), [want(m, active, TINT, live()), 'none'], `${m.where}: ohne Kapsel`);
    } finally {
      m.bar.classList.add('has-seg-indicator');
      active.setAttribute('data-seg-active', '');
    }
  }
});

test('Seitenleiste: Pille und Hover-Flaeche hoechstens 300ms aus der Dauer-Skala, Ausklappen wartet 150-250ms (A1 P2-2 / P3-1)', async () => {
  const scale = ['2xs', 'xs', 'sm', 'md', 'lg', 'xl'].map((n) => parseFloat(token(`--duration-${n}`)));
  const css = appCss();
  const env = within(css, DESKTOP);
  await withShell({ width: 1280, path: '/tasks' }, ({ doc, app, $ }) => {
    const durations = (/** @type {any} */ el, /** @type {any} */ state = live()) => {
      const found = [...String(css.value(el, 'transition', { env, state })).matchAll(/(?<![\w.-])([\d.]+)ms/g)].map((m) => Number(m[1]));
      assert.ok(found.length, `${nameOf(el)} bewegt sich ohne Uebergang`);
      for (const ms of found) assert.ok(scale.includes(ms) && ms <= 300, `${nameOf(el)}: ${ms}ms steht nicht in der Skala bis --duration-xl`);
    };
    const pills = app.querySelectorAll('.nav-sidebar__indicator');
    assert.equal(pills.length, 2, 'Reichweite: die Pille der Liste und die des gepinnten Eintrags');
    pills.forEach((/** @type {any} */ el) => durations(el));
    const hover = $('.nav-sidebar__hover');
    durations(hover);
    const pressed = $('.nav-sidebar__items .nav-item:not([aria-current="page"])');
    durations(hover, live(new Map([[pressed, new Set(['active'])]])));

    const intent = parseFloat(token('--sidebar-hover-intent'));
    assert.ok(intent >= 150 && intent <= 250, `--sidebar-hover-intent ${intent}ms`);
    doc.documentElement.classList.add('sidebar-collapsed');
    const side = $('.nav-sidebar');
    const opening = (/** @type {string[]} */ ...states) => String(css.value(side, 'transition', { env, state: live(new Map([[side, new Set(states)]])) }));
    assert.ok(opening('hover').startsWith(`width ${token('--duration-xl')} ${token('--ease-out')} ${intent}ms`), `der Zeiger wartet die Absicht ab: ${opening('hover')}`);
    for (const now of [opening(), opening('hover', 'focus-within')]) assert.doesNotMatch(now, new RegExp(`\\) ${intent}ms`), 'Einklappen und Tastaturfokus warten nicht');
  });
});

// ── Die echte Leiste ────────────────────────────────────────────────────────

/** Lage je Tab: offsetLeft, offsetWidth. @type {Record<string, [number, number]>} */
const LANE = { '/meals': [16, 80], '/recipes': [96, 60], '/shopping': [156, 90], '/pantry': [246, 70] };

/**
 * Die Kuechen-Leiste auf einer Buehne mit Lage und Beobachtern, die der Fall selbst ausloest.
 * @param {{ width?: number }} options
 * @param {(k: { doc: any, port: any, tapped: string[], asked: string[], observers: any[], sizes: any[], show: (route: string, from?: string | null) => Promise<any>, pillAt: () => string }) => unknown} fn
 */
async function withKitchen({ width = 390 }, fn) {
  /** @type {any[]} */
  const observers = [];
  /** @type {any[]} */
  const sizes = [];
  const observer = (/** @type {any[]} */ list) => class {
    constructor(/** @type {any} */ cb) { this.cb = cb; this.on = /** @type {any[]} */ ([]); this.off = false; list.push(this); }
    observe(/** @type {any} */ el, /** @type {any} */ options) { this.on.push({ el, options }); }
    unobserve() {}
    disconnect() { this.off = true; }
    /** Was der Browser seit dem letzten Mal gesehen haette. */
    fire(/** @type {any} */ target) { if (!this.off) this.cb([{ target }], this); }
  };
  /** @type {string[]} */
  const tapped = [];
  /** @type {string[]} */
  const asked = [];
  const s = stage({ width, media: { pointer: 'coarse', hover: 'none' },
    rect: (el) => (LANE[el.dataset?.tabId] ? { left: LANE[el.dataset.tabId][0], top: 0, width: LANE[el.dataset.tabId][1], height: 48 } : null),
    // Eine angenommene Navigation, deren Seite noch laedt.
    yuvomi: { navigate: (/** @type {string} */ route) => { tapped.push(route); return new Promise(() => {}); } },
    globals: { MutationObserver: observer(observers), ResizeObserver: observer(sizes), __apiStub: { get: async (/** @type {string} */ path) => { asked.push(path); return { data: { shopping: { open: 4 }, pantry: { attention: 2 } } }; } } } });
  for (const [name, side] of /** @type {const} */ ([['offsetLeft', 'left'], ['offsetTop', 'top']])) Object.defineProperty(FakeElement.prototype, name, { configurable: true, get() { return this.getBoundingClientRect()[side]; } });
  try {
    s.doc.body.insertAdjacentHTML('beforeend', '<main id="main-content"></main>');
    const port = /** @type {any} */ (s.doc.querySelector('#main-content'));
    await fn({ doc: s.doc, port, tapped, asked, observers, sizes,
      async show(route, from = null) {
        let bar;
        await swapPage(() => {
          const next = s.doc.createElement('div');
          port.replaceChildren(next);
          globalThis.location.pathname = route;
          bar = renderKitchenTabsBar(/** @type {any} */ (next), route);
        }, { from, animate: false });
        return bar;
      },
      pillAt: () => port.querySelector('.seg-indicator').style.transform });
  } finally {
    for (const name of ['offsetLeft', 'offsetTop']) delete (/** @type {any} */ (FakeElement.prototype))[name];
    s.restore();
  }
}
const activeTab = (/** @type {any} */ bar) => bar.querySelectorAll('.sub-tab--active').map((/** @type {any} */ el) => el.dataset.tabId);

// Critique R22 (D1): die Kapsel glitt seit dem Tipp und stand am Ziel, bevor der Koerper wechselte.
test('Kueche D1: Auswahl, Zahlen und Kapsel wechseln erst mit dem Inhalt - nicht beim Tipp, und dann ohne Gleiten', async () => {
  await withKitchen({}, async ({ doc, port, tapped, observers, show, pillAt }) => {
    const bar = await show('/meals');
    assert.equal(pillAt(), 'translate(16px, 0px)', 'Reichweite: die Kapsel steht unter Mahlzeiten');
    const badge = one(bar, '[data-tab-id="/shopping"] .sub-tab__badge');
    for (let i = 0; i < 100 && !badge.textContent; i += 1) await new Promise((r) => { setTimeout(r, 10); });
    assert.equal(badge.textContent, '4', 'Reichweite: der Einkauf traegt seine Zahl');

    bar.querySelector('[data-tab-id="/shopping"]').click();
    for (const o of observers) o.fire(bar);
    assert.deepEqual(tapped, ['/shopping']);
    assert.deepEqual([activeTab(bar), pillAt(), badge.hidden], [['/meals'], 'translate(16px, 0px)', false], 'der Tipp bewegt Kapsel oder Zahlen vor dem Inhalt');

    const same = await show('/shopping', '/meals');
    assert.equal(same, bar, 'innerhalb der Kueche bleibt es derselbe Knoten');
    assert.deepEqual([activeTab(bar), pillAt(), badge.hidden], [['/shopping'], 'translate(156px, 0px)', true], 'die Kapsel steht im Frame des neuen Inhalts am Ziel');
    for (const o of observers) o.fire(bar);
    assert.deepEqual(doc.animations, [], 'im Tausch gleitet die Kapsel noch - sie stuende erst nach dem Inhalt am Ziel');
    assert.equal(port.querySelectorAll('.seg-indicator').length, 1, 'eine Kapsel, nie mehr');
  });
});

test('Kueche: die Zahl ersetzt nie den Namen des Reiters, zaehlt nur Offenes und fragt mit dem Tag des Haushalts', async () => {
  await withKitchen({}, async ({ asked, show }) => {
    const bar = await show('/meals');
    const tab = (/** @type {string} */ route) => one(bar, `[data-tab-id="${route}"]`);
    const badge = (/** @type {string} */ route) => one(tab(route), '.sub-tab__badge');
    for (let i = 0; i < 100 && !badge('/pantry').textContent; i += 1) await new Promise((r) => { setTimeout(r, 10); });
    assert.equal(asked[0], `/kitchen/summary?today=${todayKey()}`, 'der Server rechnet sonst in UTC');
    for (const [route, name, state] of [['/shopping', 'nav.shopping', 'nav.shoppingOpen{"count":4}'], ['/pantry', 'nav.pantry', 'nav.pantryAttention{"count":2}']]) {
      assert.equal(tab(route).getAttribute('aria-label'), `${name}: ${state}`);
      assert.equal(badge(route).getAttribute('aria-hidden'), 'true', 'der Name nennt sie schon');
    }
    // Rezepte und Mahlzeiten waeren Bestand oder Abwesenheit, nichts, das wartet.
    for (const route of ['/meals', '/recipes']) assert.equal(badge(route).textContent, '', route);
  });
});

// Gemessen 2026-09-27: nach dem Einklappen Kapsel x=417, Tab x=437. Die Leiste wuchs um ihr Polster, ihre
// Content-Box blieb 1280px, und ein Beobachter der Content-Box meldete nichts.
test('Indikator: beobachtet die Leiste als BORDER-Box und zieht die Kapsel ohne Gleiten nach (A1 P2-1)', async () => {
  await withKitchen({ width: 1440 }, async ({ doc, sizes, show, pillAt }) => {
    const bar = await show('/recipes');
    const watch = sizes.flatMap((o) => o.on.map((/** @type {any} */ t) => ({ ...t, o }))).find((t) => t.el === bar);
    assert.equal(watch?.options?.box, 'border-box');
    LANE['/recipes'][0] += 20;
    try {
      watch.o.fire(bar);
      assert.equal(pillAt(), 'translate(116px, 0px)');
      assert.deepEqual(doc.animations, []);
    } finally {
      LANE['/recipes'][0] -= 20;
    }
  });
});

/** Eine Seite mit Suchfeld im Kopf, wie Rezepte und Vorrat sie dem Helfer reichen. */
const mountSearch = (/** @type {any} */ port) => {
  port.insertAdjacentHTML('beforeend', '<div class="page-toolbar"><input id="probe-search"></div>');
  const toolbar = port.querySelector('.page-toolbar');
  mountKitchenSearchTrailing({ toolbar, searchId: 'probe-search', ariaLabel: 'Suchen', btnClass: 'probe-toggle', container: port });
  return toolbar;
};

test('Trailing-Zone: der Helfer legt den schmalen Suchschalter in die Zone, ein Tipp setzt den Fokus ins Feld', async () => {
  await withKitchen({}, async ({ doc, port, show }) => {
    const bar = await show('/recipes');
    mountSearch(port);
    const [button, ...rest] = one(bar, '.kitchen-tabs-bar__trailing').children;
    assert.equal(rest.length, 0);
    // Ohne btn--icon-tight ist er 48px statt 24px breit (#2050); die Laenge selbst misst der Fall R9 oben.
    for (const cls of ['btn', 'btn--icon', 'btn--icon-tight', 'probe-toggle']) assert.ok(button.classList.contains(cls), cls);
    assert.equal(button.getAttribute('aria-label'), 'Suchen');
    button.click();
    assert.equal(/** @type {any} */ (doc.activeElement)?.id, 'probe-search');
  });
});

test('Trailing-Zone: Zeile 2 klappt am Telefon genau einmal ein, sobald sie faltbar ist; ab 640px nie', async () => {
  for (const width of [390, 639, 640, 1280]) {
    await withKitchen({ width }, async ({ port, observers, show }) => {
      await show('/pantry');
      const toolbar = mountSearch(port);
      const watching = observers.filter((o) => o.on.some((/** @type {any} */ t) => t.el === toolbar));
      if (width >= 640) {
        assert.equal(watching.length, 0, `${width}px: der Kopf bleibt offen`);
        return;
      }
      assert.equal(watching.length, 1, `${width}px`);
      const collapsed = () => toolbar.classList.contains('is-collapsed');
      watching[0].fire(toolbar);
      assert.equal(collapsed(), false, 'vor der Faltzeile gibt es nichts einzuklappen');
      toolbar.classList.add('page-toolbar--fold-row');
      watching[0].fire(toolbar);
      assert.equal(collapsed(), true);
      toolbar.classList.remove('is-collapsed');
      watching[0].fire(toolbar);
      assert.equal(collapsed(), false, 'wer die Zeile aufklappt, behaelt sie');
    });
  }
});

test('Trailing-Zone: Mahlzeiten leeren sie und haengen keinen Suchschalter ein', async () => {
  /** @type {unknown[]} */
  const zone = [];
  await withMeals({ globals: { __setKitchenTabsTrailing: (/** @type {unknown} */ content) => { zone.push(content); }, __mountKitchenSearchTrailing: () => { zone.push('Suchschalter'); } } }, () => {
    assert.deepEqual(zone, [null], 'die stehende Leiste behielte sonst die Lupe der Rezepte');
  });
});

// ── Kopf, Suche, Zutaten, Typ-Chips ─────────────────────────────────────────

// D3: trugen Rezepte, Vorrat und Einkauf `--narrow`, endete ihr Kopf am Lesemass und der Plus-Knopf sprang beim Tabwechsel um 420px.
test('D3 Kueche: jede Station hat genau einen Gruppenkopf an der Leistenkante, und ihr FAB traegt ein Nomen zum Andocken', () => {
  for (const m of BARS) {
    const heads = m.root.querySelectorAll('.page-toolbar--in-group');
    assert.equal(heads.length, 1, m.where);
    assert.equal(heads[0].classList.contains('page-toolbar--narrow'), false, m.where);
  }
  for (const m of BARS.filter((b) => b.state === 'admin')) assert.ok(one(m.root, '.page-fab').getAttribute('data-dock-label')?.trim(), m.where);
});

// R19/R20 (Critique 2026-10-16): die Zeile trug nur Lupe (und Ortsnadel) - 65px fuer ein Icon.
test('Kueche mobil: die Suche bleibt ein Feld und fuellt ihre Zeile, wo andere Koepfe zur Lupe schrumpfen', () => {
  const shape = (/** @type {any} */ m, /** @type {number} */ width) => {
    const box = one(m.root, '.page-toolbar .page-search');
    const input = one(box, '.page-search__input');
    const state = live(new Map([[input, new Set(['placeholder-shown'])]]));
    const css = appCss(m.sheet);
    const env = within(css, at(PHONE, { width }));
    const get = (/** @type {any} */ el, /** @type {string} */ prop) => css.value(el, prop, { env, state });
    return { grow: get(box, 'flex-grow'), basis: get(box, 'flex-basis'), square: get(box, 'width') === '48px' && get(box, 'max-width') === '48px', placeholder: css.value(input, 'color', { env, state, pseudo: 'placeholder' }) !== 'transparent' && get(input, 'color') !== 'transparent' };
  };
  const tasks = ALL.find((m) => m.page === 'tasks' && m.state === 'admin-mobile');
  assert.ok(tasks, 'Reichweite: Aufgaben am Telefon');
  for (const width of [320, 390, 639, 767]) {
    assert.deepEqual(shape(tasks, width), { grow: '0', basis: 'auto', square: true, placeholder: false }, `${width}px: Aufgaben zeigen die Lupe - sonst misst der Fall nichts`);
    for (const m of MOBILE.filter((b) => ['recipes', 'pantry'].includes(b.page))) assert.deepEqual(shape(m, width), { grow: '1', basis: 'auto', square: false, placeholder: true }, `${m.page} bei ${width}px`);
  }
});

// Re-Critique 2026-09-28 (A4 P2-7): drei Felder in EINER Flex-Reihe - im 520px-Dialog las sich die Kategorie als "Fleisch &...".
/** The lines of an ingredient row, each as its columns; the labels stand on lines of their own. @param {unknown} value */
const gridLines = (value) => [...String(value).matchAll(/"([^"]+)"/g)].map((m) => m[1].trim().split(/\s+/));
/** @param {unknown} value */
const fieldLines = (value) => gridLines(value).filter((line) => !line.some((name) => name.endsWith('-label')));

test('#1507: the labels of the ingredient fields stand once, right above the fields of the first row', () => {
  const edit = ALL.find((m) => m.page === 'recipes' && m.state === 'admin-edit');
  assert.ok(edit, 'Reichweite: das Rezeptformular');
  const css = appCss(edit.sheet);
  const list = one(parseHtml(`<div class="recipe-ingredient-list">${ingredientRowHTML({ name: 'Mehl' })}${ingredientRowHTML()}</div>`), '.recipe-ingredient-list');
  const [first, second] = list.querySelectorAll('.ingredient-row');
  for (const width of [300, 543, 544, 642]) {
    const get = (/** @type {any} */ el, /** @type {string} */ prop) => css.value(el, prop, { env: within(css, DESKTOP, { 'ingredient-rows': width }), state: STILL });
    const shown = (/** @type {any} */ row) => [...row.querySelectorAll('.ingredient-row__label')].map((el) => get(el, 'display') !== 'none');
    assert.deepEqual([shown(first), shown(second)], [[true, true, true], [false, false, false]], `${width}px`);
    const lines = gridLines(get(first, 'grid-template-areas'));
    const cell = (/** @type {string} */ sel) => { const area = String(get(one(first, sel), 'grid-area')); const line = lines.findIndex((l) => l.includes(area)); return [line, lines[line]?.indexOf(area)]; };
    for (const part of ['name', 'qty', 'cat']) {
      const [line, column] = cell(`.ingredient-row__${part}`);
      assert.ok(line > 0, `${width}px: ${part}`);
      assert.deepEqual(cell(`.ingredient-row__label--${part}`), [line - 1, column], `${width}px: ${part}`);
    }
  }
});

test('Zutatenzeile: in der schmalen Liste steht der Name allein in Zeile eins, Menge und Kategorie teilen Zeile zwei', () => {
  const edit = ALL.find((m) => m.page === 'recipes' && m.state === 'admin-edit');
  assert.ok(edit, 'Reichweite: das Rezeptformular');
  const css = appCss(edit.sheet);
  const rows = edit.root.querySelectorAll('.ingredient-row');
  assert.ok(rows.length > 0, 'Reichweite: gezeichnete Zutaten');
  for (const [base, width, lines] of /** @type {const} */ ([[PHONE, 300, 2], [PHONE, 358, 2], [DESKTOP, 480, 2], [DESKTOP, 543, 2], [DESKTOP, 544, 1], [DESKTOP, 642, 1]])) {
    const get = (/** @type {any} */ el, /** @type {string} */ prop) => css.value(el, prop, { env: within(css, base, { 'ingredient-rows': width }), state: STILL });
    for (const row of rows) {
      assert.equal(get(row, 'display'), 'grid', `${width}px`);
      const areas = fieldLines(get(row, 'grid-template-areas'));
      assert.equal(areas.length, lines, `${width}px`);
      /** Die Zeile, in der ein Feld steht. */
      const lineOf = (/** @type {string} */ sel) => areas.findIndex((line) => line.includes(String(get(one(row, sel), 'grid-area'))));
      const last = lines - 1;
      assert.deepEqual(['.ingredient-row__name', '.row-action', '.ingredient-row__qty', '.ingredient-row__cat'].map(lineOf), [0, 0, last, last], `${width}px: Name und Entfernen, dann Menge und Kategorie`);
      for (const field of row.querySelectorAll('.form-input')) for (const prop of ['width', 'max-width']) assert.doesNotMatch(String(get(field, prop)), /^\d+px$/, `${width}px: ${nameOf(field)} ist auf ein festes Mass gekappt`);
    }
  }
});

// R20: im Plan traegt jeder Typ seinen Punkt; im Dialog standen die Chips neutral.
test('R20: die Typ-Chips tragen den Punkt ihres Mahlzeit-Tons, in beiden Dialogen', () => {
  for (const [page, state] of [['meals', 'admin-new-meal'], ['recipes', 'admin-new']]) {
    const m = ALL.find((x) => x.page === page && x.state === state);
    assert.ok(m, `Reichweite: ${page}/${state}`);
    const css = appCss(m.sheet);
    const chips = m.root.querySelectorAll('.filter-chip[data-meal-type]');
    assert.deepEqual(chips.map((/** @type {any} */ c) => c.dataset.mealType), ['breakfast', 'lunch', 'dinner', 'snack'], page);
    const dots = chips.map((/** @type {any} */ chip) => {
      const dot = (/** @type {string} */ prop) => css.value(chip, prop, { env: within(css, m.env), state: STILL, pseudo: 'before' });
      assert.ok(dot('content') != null && px(dot('width')) > 0 && px(dot('height')) > 0, `${page}: der Punkt ist gezeichnet`);
      const tone = dot('background-color') ?? dot('background');
      assert.equal(tone, token(`--meal-${chip.dataset.mealType}`), `${page}: ${chip.dataset.mealType}`);
      return tone;
    });
    assert.equal(new Set(dots).size, 4, 'vier verschiedene Toene');
  }
});

test('Zeilenname der Kueche: er bricht in Woertern um, mit Trennstrich, nie gekuerzt und nie auf ein Zeichen schmal', () => {
  const names = ALL.filter((m) => KITCHEN.includes(m.page)).flatMap((m) => [...m.root.querySelectorAll('.list-row__name')].map((el) => ({ css: appCss(m.sheet), el, page: m.page })));
  assert.deepEqual(['pantry', 'recipes', 'shopping'].filter((page) => !names.some((n) => n.page === page)), [], 'Reichweite');
  // Bei 320px blieben von "Broccoli" vier Zeichen, und als Flex-Kind, das nicht waechst, stand der Name 8px breit.
  const wrong = names.map((n) => [n, ...['overflow-wrap', 'hyphens', 'flex-grow', 'text-overflow', 'white-space'].map((prop) => read(n, n.el, prop, at(PHONE, { width: 320 })))])
    .filter(([, wrap, hyphens, grow, overflow, space]) => wrap !== 'anywhere' || hyphens !== 'auto' || grow !== '1' || overflow === 'ellipsis' || space === 'nowrap')
    .map(([n, ...got]) => { const { page, el } = /** @type {(typeof names)[number]} */ (n); return `${page}: ${nameOf(el)} ${got}`; });
  assert.deepEqual([...new Set(wrong)], []);
});

test('Rezeptzeile: der Mehr-Knopf steht auf jeder Breite, und schmal rueckt die Zutatenzahl unter den Namen', () => {
  const m = ALL.find((x) => x.page === 'recipes' && x.root.querySelector('.recipe-row__more') && x.root.querySelector('.recipe-row__sub'));
  assert.ok(m, 'Reichweite');
  const css = appCss(m.sheet);
  /** @param {string} sel @param {string} prop @param {number} rows */
  const got = (sel, prop, rows) => css.value(one(m.root, sel), prop, { env: within(css, PHONE, { 'list-rows': rows }), state: STILL });
  for (const rows of [288, 480, 481, 720]) assert.equal(got('.recipe-row__more', 'display', rows), 'flex', `${rows}px`);
  for (const [rows, basis] of [[288, '100%'], [480, '100%']]) {
    assert.deepEqual([got('.recipe-row__sub', 'display', Number(rows)), got('.recipe-row__sub', 'flex-basis', Number(rows))], ['block', basis], `${rows}px`);
  }
  assert.notEqual(got('.recipe-row__sub', 'flex-basis', 481), '100%', 'breit steht sie neben dem Namen');
});
