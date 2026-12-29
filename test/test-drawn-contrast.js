/**
 * Modul: Kontrast an den gezeichneten Seiten
 * Zweck: jeder Text der aufgezeichneten Seiten haelt WCAG AA auf dem Grund, auf dem er wirklich steht, hell und dunkel,
 *        in Ruhe und unter Zeiger, Druck und Fokus. Loest die Paar-Regeln am Quelltext ab (bis 2026-12-29 in
 *        test-frontend-audit.js): die sahen nur Regeln, die Farbe UND Untergrund selbst setzen.
 * GRENZE: die Kette der Vorfahren, kein Layout - ein absolut gesetzter Text ueber einem Bild misst sich gegen seinen Kasten.
 * Ausfuehren: npm run test:drawn-contrast
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MASTERS } from './drawn-masters.js';
import { appCss, fontSize, inherited, live, snapshot, within } from './drawn-app.js';
import { color, cores } from './css-color.js';
import { composite, contrastRatio } from './text-contrast.js';
import { matchesComplex } from './fake-dom.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */
/** @typedef {{ key: string, ground: number[], ink: string, alpha: number, off: boolean, el: El | null }} Spot */

const PAINT = /^(?:color|background|background-color|background-image|opacity|--.*)$/;
const KEPT = ['disabled', 'aria-disabled', 'aria-pressed', 'aria-selected', 'aria-current', 'aria-checked', 'style', 'id'];
/** Kein Text im Sinn von 1.4.3: abgeschaltet, unsichtbar oder nur Bild. */
const SILENT = /^(?:script|style|title|option|svg)$/;
// Ein `var()` ohne Wert und ohne Rueckfall ist im Browser ungueltig: die Farbe erbt, der Grund bleibt durchsichtig.
const inherits = (/** @type {string | null} */ v) => !v || /^(?:inherit|unset|initial|none|currentcolor)$/i.test(v) || v.includes('var(--');

/** @type {Map<string, Set<string>>} */
const paintedClasses = new Map();
/** Die Klassen, an denen eine Farbregel des Blatts haengt; nur sie unterscheiden zwei Orte. @param {string} sheet */
function classesOf(sheet) {
  let out = paintedClasses.get(sheet);
  if (!out) {
    out = new Set(appCss(sheet).rules.filter((r) => r.decls.some((/** @type {any} */ d) => PAINT.test(d.prop)))
      .flatMap((r) => r.selectors).flatMap((s) => s.match(/\.[\w-]+/g) ?? []).map((c) => c.slice(1)));
    paintedClasses.set(sheet, out);
  }
  return out;
}

/**
 * Was am Element zu dem dazukommt, was die Vorfahren schon gemalt haben.
 * @param {ReturnType<typeof appCss>} css @param {El} el @param {Spot} up @param {any} env @param {any} state @param {string} key @returns {Spot}
 */
function paint(css, el, up, env, state, key) {
  const read = (/** @type {string} */ prop) => css.value(/** @type {any} */ (el), prop, { env, state });
  const own = read('color');
  const ink = inherits(own) ? up.ink : String(own).replace(/currentcolor/gi, up.ink);
  const fill = read('background-color');
  let ground = up.ground;
  if (!inherits(fill)) ground = composite(color(String(fill).replace(/currentcolor/gi, ink)), ground);
  for (const core of cores(read('background-image'))) ground = composite(core, ground);
  const opacity = Number(read('opacity') ?? 1);
  return { key, ground, ink, alpha: up.alpha * (Number.isFinite(opacity) ? opacity : 1), off: up.off || el.getAttribute('disabled') != null || el.getAttribute('aria-disabled') === 'true', el };
}

/** Ein Ort ohne Seite und Zahl: die eigenen Klassen, sonst die des naechsten Vorfahren mit Klasse. @param {El} el */
function placeOf(el) {
  let owner = /** @type {El | null} */ (el);
  while (owner && !owner.className) owner = /** @type {El | null} */ (owner.parentElement);
  const classes = `.${(owner?.className ?? '').trim().split(/\s+/).join('.')}`;
  return owner === el ? classes : `${classes} ${el.tag}`;
}

const START = /** @type {Spot} */ ({ key: '', ground: [255, 255, 255], ink: '#000000', alpha: 1, off: false, el: null });
const ownText = (/** @type {any} */ el) => (el.childNodes ?? []).some((/** @type {any} */ c) => c.nodeType === 3 && String(c.textContent).trim());

/** @param {Spot} spot */
function ratioOf({ ink, ground, alpha }) {
  const [r, g, b, a] = color(ink);
  return a * alpha === 0 ? null : contrastRatio(composite([r, g, b, a * alpha], ground), ground);
}

/** WCAG 1.4.3: ab 24px, fett ab 18.66px. @param {ReturnType<typeof appCss>} css @param {El} el @param {any} env */
const isLarge = (css, el, env) => {
  const size = fontSize(css, el, env) ?? 0;
  return size >= 24 || (size >= 18.66 && /bold|[7-9]00/.test(String(inherited(css, el, 'font-weight', env))));
};

/** Jeder verschiedene Text-Ort eines Themes. @param {'light' | 'dark'} theme */
function weakTexts(theme) {
  /** @type {Map<string, Spot & { asked?: boolean }>} */
  const memo = new Map();
  /** @type {Map<string, string>} */
  const weak = new Map();
  let texts = 0;
  for (const m of MASTERS) {
    const css = appCss(m.sheet);
    const painted = classesOf(m.sheet);
    const state = snapshot();
    const env = within(css, { ...m.env, supports: () => true, media: { .../** @type {any} */ (m.env).media, 'prefers-color-scheme': theme } });
    const html = /** @type {El} */ (/** @type {any} */ (m.root).querySelector('html'));
    html.setAttribute('data-theme', theme);
    const walk = (/** @type {El} */ el, /** @type {Spot} */ up) => {
      const marks = KEPT.map((name) => (el.getAttribute(name) == null ? '' : `[${name}=${el.getAttribute(name)}]`)).join('');
      const key = `${up.key}>${el.tag}.${el.className.split(/\s+/).filter((c) => painted.has(c)).sort().join('.')}${marks}`;
      const place = `${m.sheet}|${m.env.viewport}|${key}`;
      let spot = memo.get(place);
      if (!spot) memo.set(place, spot = paint(css, el, up, env, state, key));
      if (!spot.asked && !spot.off && !SILENT.test(el.tag) && ownText(el)) {
        spot.asked = true;
        texts += 1;
        const ratio = ratioOf(spot);
        if (ratio != null && ratio + 0.005 < 4.5 && !(ratio >= 3 && isLarge(css, el, env))) weak.set(placeOf(el), `${m.page}: ${ratio.toFixed(2)}`);
      }
      for (const child of el.children) walk(/** @type {El} */ (child), spot);
    };
    walk(html, START);
    html.removeAttribute('data-theme');
  }
  return { texts, weak };
}

/**
 * Offene Stellen unter dem Ziel. Die Liste ist exakt: eine neue macht den Fall rot, eine behobene auch (dann hier streichen).
 * @type {Record<'light' | 'dark', { rest: string[], gesture: string[] }>}
 */
const OPEN = {
  light: {
    rest: [
      '.cycle-ring__phase', // health: 3.77
      '.doc-attach-picker__item-meta', // components-tasks: 4.30
      '.kanban-col__title', // tasks: 4.44
      '.perm-chip__avatar.perm-chip__avatar--ink', // settings-admin-permissions: 3.68
      '.waste-badge.waste-badge--coalesced', // waste: 4.23
    ],
    gesture: [
      '.btn--secondary:hover -> .btn.btn--secondary.btn--sm', // settings-admin-api: 4.25
      '.budget-plan-row:not(.budget-plan-row--static):hover -> .budget-plan-row__foot span', // budget: 4.44
      '.doc-attach-picker__item:hover -> .doc-attach-picker__item-meta', // components-tasks: 4.30
      '.list-row:hover -> .housekeeping-task__status', // housekeeping: 4.48
      '.list-row:hover -> .pantry-badge.pantry-badge--danger', // pantry: 4.48
      '.metric-card--tile:hover -> .metric-card__label', // shell: 4.41
      '.metric-card--tile:hover -> .metric-card__note', // shell: 4.41
      '.rrule-day--active:hover -> .rrule-day.rrule-day--active', // components-calendar: 1.24
      '.rw-standing__id:hover .rw-standing__name -> .rw-standing__name', // rewards: 4.23
      '.subtask-item__add:hover -> .subtask-item__add span', // components-tasks: 4.23
      '.widget__link:hover -> .widget__link', // dashboard: 4.23
    ],
  },
  dark: {
    rest: [
      '.btn.btn--danger-outline.btn--sm', // settings-module-kitchen: 4.44
      '.btn.btn--secondary.shopping-transfer__btn', // meals: 4.14
      '.note-card__creator span', // shell: 4.23
      '.perm-chip__avatar.perm-chip__avatar--ink', // settings-admin-permissions: 3.68
      '.recipe-row__stock.recipe-row__stock--out_of_stock', // recipes: 4.18
      '.shopping-transfer__label', // meals: 4.14
      '.task-comment__mention.task-comment__mention--me', // components-tasks: 4.14
    ],
    gesture: [
      '.btn--secondary:hover -> .btn.btn--secondary', // schedule: 4.44
      '.btn--secondary:hover -> .btn.btn--secondary.btn--sm', // settings-admin-api: 3.82
      '.btn--secondary:hover -> .btn.btn--secondary.housekeeping-check-small span', // housekeeping: 4.44
      '.contacts-page .contact-item:hover -> .contact-item__meta-sep', // contacts: 4.20
      '.dashboard .note-item:hover -> .note-md-p', // dashboard: 4.09
      '.list-row:hover -> .contact-item__meta-sep', // contacts: 4.20
      '.list-row:hover -> .housekeeping-task__status', // housekeeping: 4.44
      '.list-row:hover -> .pantry-badge.pantry-badge--danger', // pantry: 4.44
      '.rrule-day--active:hover -> .rrule-day.rrule-day--active', // components-calendar: 1.30
    ],
  },
};
/** @param {Map<string, string>} weak @param {string[]} open */
function assertOnly(weak, open) {
  assert.deepEqual([...weak].filter(([place]) => !open.includes(place)).map((x) => x.join('  ')).sort(), [], 'unter dem Ziel');
  assert.deepEqual(open.filter((place) => !weak.has(place)), [], 'behoben: aus OPEN streichen');
}

for (const theme of /** @type {const} */ (['light', 'dark'])) {
  test(`${theme === 'light' ? 'hell' : 'dunkel'}: jeder gezeichnete Text haelt 4,5:1 auf seinem Grund, grosse Schrift 3:1`, () => {
    const { texts, weak } = weakTexts(theme);
    assert.ok(texts >= 4000, `Reichweite: ${texts} Texte`);
    assertOnly(weak, OPEN[theme].rest);
  });
}

/** Zeiger, Druck und Fokus in einem Selektor, ausserhalb von `:not()`. */
const GESTURES = ['hover', 'active', 'focus-visible', 'focus', 'focus-within'];
const gesturesOf = (/** @type {string} */ s) => GESTURES.filter((g) => new RegExp(`:${g}(?![\\w-])`).test(s.replace(/:not\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '')));

/**
 * Je Regel, die unter Zeiger, Druck oder Fokus Farbe oder Grund setzt, das erste Element, das sie trifft: seine Texte in diesem Zustand.
 * @param {'light' | 'dark'} theme
 */
function weakGestures(theme) {
  /** @type {Map<string, string>} */
  const weak = new Map();
  /** @type {Set<string>} */
  const met = new Set();
  for (const m of MASTERS) {
    const css = appCss(m.sheet);
    const root = /** @type {any} */ (m.root);
    const env = within(css, { ...m.env, supports: () => true, media: { .../** @type {any} */ (m.env).media, 'prefers-color-scheme': theme } });
    const html = /** @type {El} */ (root.querySelector('html'));
    const all = /** @type {El[]} */ ([...root.querySelectorAll('*')]);
    /** @type {Map<string, El[]>} */
    const byClass = new Map();
    for (const el of all) for (const c of el.className.split(/\s+/)) byClass.set(c, [...(byClass.get(c) ?? []), el]);
    html.setAttribute('data-theme', theme);
    for (const rule of css.rules) {
      if (!rule.decls.some((/** @type {any} */ d) => /^(?:color|background|background-color|--.*)$/.test(d.prop))) continue;
      for (const selector of rule.selectors) {
        const gestures = gesturesOf(selector);
        const id = `${m.sheet}|${m.env.viewport}|${selector}`;
        if (!gestures.length || /::/.test(selector) || met.has(id)) continue;
        const last = /** @type {string} */ (selector.split(/[\s>+~]+(?![^(]*\))/).at(-1));
        const cls = /\.([\w-]+)/.exec(last.replace(/:[\w-]+\(.*\)/g, ''))?.[1];
        if (!cls) continue;
        for (const el of byClass.get(cls) ?? []) {
          if (el.getAttribute('disabled') != null) continue;
          /** @type {Map<any, Set<string>>} */
          const held = new Map();
          for (let node = /** @type {El | null} */ (el); node && node.tag !== '#root'; node = /** @type {El | null} */ (node.parentElement)) held.set(node, new Set(gestures));
          const state = Object.assign(live(held), { snapshot: true });
          if (!matchesComplex(selector, el, /** @type {any} */ (state))) continue;
          met.add(id);
          /** @type {El[]} */
          const chain = [];
          for (let node = /** @type {El | null} */ (el); node && node.tag !== '#root'; node = /** @type {El | null} */ (node.parentElement)) chain.unshift(node);
          let spot = START;
          for (const node of chain) spot = paint(css, node, spot, env, state, '');
          const below = (/** @type {El} */ node, /** @type {Spot} */ at) => {
            if (at.off || SILENT.test(node.tag)) return;
            if (ownText(node)) {
              const ratio = ratioOf(at);
              if (ratio != null && ratio + 0.005 < 4.5 && !(ratio >= 3 && isLarge(css, node, env))) weak.set(`${selector} -> ${placeOf(node)}`, `${m.page}: ${ratio.toFixed(2)}`);
            }
            for (const child of node.children) below(/** @type {El} */ (child), paint(css, /** @type {El} */ (child), at, env, state, ''));
          };
          below(el, spot);
          break;
        }
      }
    }
    html.removeAttribute('data-theme');
  }
  return { met: met.size, weak };
}

for (const theme of /** @type {const} */ (['light', 'dark'])) {
  test(`unter Zeiger, Druck und Fokus haelt jeder Text sein Paar (${theme === 'light' ? 'hell' : 'dunkel'})`, () => {
    const { met, weak } = weakGestures(theme);
    assert.ok(met >= 150, `Reichweite: ${met} Regeln`);
    assertOnly(weak, OPEN[theme].gesture);
  });
}
