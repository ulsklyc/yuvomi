/**
 * Modul: Kontrast an gezeichneten und gebauten Elementen (Rechner fuer test-drawn-contrast.js und
 *        test-drawn-contrast-states.js)
 * GRENZE: die Kette der Vorfahren, kein Layout - ein absolut gesetzter Text ueber einem Bild misst sich gegen seinen Kasten.
 */
import assert from 'node:assert/strict';
import { MASTERS } from './drawn-masters.js';
import { appCss, fontSize, inherited, live, snapshot, within } from './drawn-app.js';
import { color, cores } from './css-color.js';
import { DESKTOP } from './css-cascade.js';
import { composite, contrastRatio } from './text-contrast.js';
import { matchesComplex, parseComplex, parseCompound, parseHtml, splitTop } from './fake-dom.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */
/** @typedef {{ key: string, ground: number[], ink: string, alpha: number, off: boolean, el: El | null }} Spot */

const PAINT = /^(?:color|background|background-color|background-image|opacity|--.*)$/;
const KEPT = ['disabled', 'aria-disabled', 'aria-pressed', 'aria-selected', 'aria-current', 'aria-checked', 'style', 'id'];
/** Kein Text im Sinn von 1.4.3: abgeschaltet, unsichtbar oder nur Bild. */
const SILENT = /^(?:script|style|title|option|svg)$/;
// Ein `var()` ohne Wert und ohne Rueckfall ist im Browser ungueltig: die Farbe erbt, der Grund bleibt durchsichtig.
const inherits = (/** @type {string | null} */ v) => !v || /^(?:inherit|unset|initial|none|currentcolor)$/i.test(v) || v.includes('var(--');

/** @type {WeakMap<object, Set<string>>} */
const paintedClasses = new WeakMap();
/**
 * Die Klassen, an denen eine Farbregel des Blatts haengt; nur sie unterscheiden zwei Orte.
 * `cssOf` nur fuer die Gegenprobe, sonst gilt die echte Kaskade.
 * @param {string} sheet @param {(sheet: string) => ReturnType<typeof appCss>} [cssOf]
 */
function classesOf(sheet, cssOf = appCss) {
  const css = cssOf(sheet);
  let out = paintedClasses.get(css);
  if (!out) {
    out = new Set(css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => PAINT.test(d.prop)))
      .flatMap((r) => r.selectors).flatMap((s) => s.match(/\.[\w-]+/g) ?? []).map((c) => c.slice(1)));
    paintedClasses.set(css, out);
  }
  return out;
}

/** @type {WeakMap<object, Set<string>>} */
const paintedAttrs = new WeakMap();
/**
 * Die Attribute, an denen eine Farbregel des Blatts haengt. Zwei Orte, die sich nur darin unterscheiden
 * (`[data-phase]`), zaehlen sonst als einer und nur der erste wird gemessen (#4168).
 * @param {string} sheet @param {(sheet: string) => ReturnType<typeof appCss>} [cssOf]
 */
function attrsOf(sheet, cssOf = appCss) {
  const css = cssOf(sheet);
  let out = paintedAttrs.get(css);
  if (!out) {
    out = new Set();
    for (const rule of css.rules) {
      if (!rule.decls.some((/** @type {any} */ d) => PAINT.test(d.prop))) continue;
      for (const selector of rule.selectors) {
        for (const step of parseComplex(selector)) {
          for (const part of parseCompound(step.compound)) if (part.type === 'attr') out.add(part.name);
        }
      }
    }
    paintedAttrs.set(css, out);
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
  return { key, ground, ink, alpha: up.alpha * (Number.isFinite(opacity) ? opacity : 1), off: up.off || isOff(el), el };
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
// Der Wert eines Felds ist Text, steht aber in keinem Textknoten des Abzugs.
const carriesText = (/** @type {any} */ el) => ownText(el) || el.tag === 'textarea' || el.tag === 'select'
  || (el.tag === 'input' && !/^(?:checkbox|radio|range|color|hidden|file|image)$/i.test(el.getAttribute('type') ?? 'text'));
const isOff = (/** @type {any} */ el) => el.getAttribute('disabled') != null || el.getAttribute('aria-disabled') === 'true';

/**
 * Grund und Schrift eines Elements, durch alle Vorfahren gemalt.
 * @param {ReturnType<typeof appCss>} css @param {El} el @param {any} env @param {any} state
 */
export function spotOf(css, el, env, state) {
  /** @type {El[]} */
  const chain = [];
  for (let node = /** @type {El | null} */ (el); node && node.tag !== '#root'; node = /** @type {El | null} */ (node.parentElement)) chain.unshift(node);
  return chain.reduce((spot, node) => paint(css, node, spot, env, state, ''), START);
}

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

/**
 * Jeder verschiedene Text-Ort eines Themes. `cssOf` nur fuer die Gegenprobe: die Suite misst die echte Kaskade.
 * @param {'light' | 'dark'} theme @param {(sheet: string) => ReturnType<typeof appCss>} [cssOf]
 */
export function weakTexts(theme, cssOf = appCss) {
  /** @type {Map<string, Spot & { asked?: boolean }>} */
  const memo = new Map();
  /** @type {Map<string, string>} */
  const weak = new Map();
  let texts = 0;
  for (const m of MASTERS) {
    const css = cssOf(m.sheet);
    const painted = classesOf(m.sheet, cssOf);
    const attrs = attrsOf(m.sheet, cssOf);
    const state = snapshot();
    const env = within(css, { ...m.env, supports: () => true, media: { .../** @type {any} */ (m.env).media, 'prefers-color-scheme': theme } });
    const html = /** @type {El} */ (/** @type {any} */ (m.root).querySelector('html'));
    html.setAttribute('data-theme', theme);
    const walk = (/** @type {El} */ el, /** @type {Spot} */ up) => {
      const kept = [...new Set([...KEPT, ...attrs])];
      const marks = kept.map((name) => (el.getAttribute(name) == null ? '' : `[${name}=${el.getAttribute(name)}]`)).join('');
      const key = `${up.key}>${el.tag}.${el.className.split(/\s+/).filter((c) => painted.has(c)).sort().join('.')}${marks}`;
      const place = `${m.sheet}|${m.env.viewport}|${key}`;
      let spot = memo.get(place);
      if (!spot) memo.set(place, spot = paint(css, el, up, env, state, key));
      if (!spot.asked && !spot.off && !SILENT.test(el.tag) && carriesText(el)) {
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
 * Der Name traegt sein gemessenes Verhaeltnis (`name|4.44`): faellt es, wird der Fall rot, auch wenn der Name bleibt (#4168).
 * @type {Record<'light' | 'dark', { rest: string[], gesture: string[], undrawn: string[] }>}
 */
export const OPEN = {
  light: {
    rest: [
      '.cycle-ring__phase|3.77',
      '.doc-attach-picker__item-meta|4.30',
      '.kanban-col__title|4.44',
      '.waste-badge.waste-badge--coalesced|4.23'
    ],
    gesture: [
      '.btn--secondary:hover -> .btn.btn--secondary.btn--sm|4.25',
      '.budget-plan-row:not(.budget-plan-row--static):hover -> .budget-plan-row__foot span|4.44',
      '.doc-attach-picker__item:hover -> .doc-attach-picker__item-meta|4.30',
      '.list-row:hover -> .housekeeping-task__status|4.48',
      '.list-row:hover -> .pantry-badge.pantry-badge--danger|4.48',
      '.metric-card--tile:hover -> .metric-card__label|4.41',
      '.metric-card--tile:hover -> .metric-card__note|4.41',
      '.rw-standing__id:hover .rw-standing__name -> .rw-standing__name|4.23',
      '.subtask-item__add:hover -> .subtask-item__add span|4.23',
      '.widget__link:hover -> .widget__link|4.23'
    ],
    undrawn: [
      '.empty-state .empty-state__icon|2.27', // schmueckendes Zeichen (aria-hidden) ueber dem Titel
      '.settings-module-status--error|3.65' // settings.css
    ],
  },
  dark: {
    rest: [
      '.btn.btn--danger-outline.btn--sm|4.44',
      '.btn.btn--secondary.shopping-transfer__btn|4.14',
      '.note-card__creator span|4.23',
      '.recipe-row__stock.recipe-row__stock--out_of_stock|4.18',
      '.shopping-transfer__label|4.14',
      '.task-comment__mention.task-comment__mention--me|4.14'
    ],
    gesture: [
      '.btn--secondary:hover -> .btn.btn--secondary|4.44',
      '.btn--secondary:hover -> .btn.btn--secondary.btn--sm|3.82',
      '.btn--secondary:hover -> .btn.btn--secondary.housekeeping-check-small span|4.44',
      '.contacts-page .contact-item:hover -> .contact-item__meta-sep|4.20',
      '.dashboard .note-item:hover -> .note-md-p|4.09',
      '.list-row:hover -> .contact-item__meta-sep|4.20',
      '.list-row:hover -> .housekeeping-task__status|4.44',
      '.list-row:hover -> .pantry-badge.pantry-badge--danger|4.44'
    ],
    undrawn: [
      '.empty-state .empty-state__icon|2.93', // schmueckendes Zeichen (aria-hidden) ueber dem Titel
    ],
  },
};
/** Name und gemessenes Verhaeltnis, wie `OPEN` sie fuehrt. @param {string} place @param {string} ratio */
const listed = (place, ratio) => `${place}|${ratio}`;
/** @param {Map<string, string>} weak @param {string[]} open */
export function assertOnly(weak, open) {
  const found = [...weak].map(([place, where]) => listed(place, where.split(': ').at(-1) ?? '')).sort();
  assert.deepEqual(found.filter((line) => !open.includes(line)), [], 'unter dem Ziel');
  assert.deepEqual(open.filter((line) => !found.includes(line)).sort(), [], 'behoben oder veraendert: aus OPEN streichen');
}

/** Zeiger, Druck und Fokus in einem Selektor, ausserhalb von `:not()`. */
const GESTURES = ['hover', 'active', 'focus-visible', 'focus', 'focus-within'];
const gesturesOf = (/** @type {string} */ s) => GESTURES.filter((g) => new RegExp(`:${g}(?![\\w-])`).test(s.replace(/:not\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '')));

/**
 * Je Regel, die unter Zeiger, Druck oder Fokus Farbe oder Grund setzt, das erste Element, das sie trifft: seine Texte in diesem Zustand.
 * `cssOf` nur fuer die Gegenprobe: die Suite misst die echte Kaskade.
 * @param {'light' | 'dark'} theme @param {(sheet: string) => ReturnType<typeof appCss>} [cssOf]
 */
export function weakGestures(theme, cssOf = appCss) {
  /** @type {Map<string, string>} */
  const weak = new Map();
  /** @type {Set<string>} */
  const met = new Set();
  for (const m of MASTERS) {
    const css = cssOf(m.sheet);
    const root = /** @type {any} */ (m.root);
    const env = within(css, { ...m.env, supports: () => true, media: { .../** @type {any} */ (m.env).media, 'prefers-color-scheme': theme } });
    const html = /** @type {El} */ (root.querySelector('html'));
    const all = /** @type {El[]} */ ([...root.querySelectorAll('*')]);
    /** @type {Map<string, El[]>} */
    const byClass = new Map();
    /** @type {Map<string, El[]>} */
    const byTag = new Map();
    for (const el of all) {
      byTag.set(el.tag, [...(byTag.get(el.tag) ?? []), el]);
      for (const c of el.className.split(/\s+/)) byClass.set(c, [...(byClass.get(c) ?? []), el]);
    }
    html.setAttribute('data-theme', theme);
    for (const rule of css.rules) {
      if (!rule.decls.some((/** @type {any} */ d) => /^(?:color|background|background-color|--.*)$/.test(d.prop))) continue;
      for (const selector of rule.selectors) {
        const gestures = gesturesOf(selector);
        const id = `${m.sheet}|${m.env.viewport}|${selector}`;
        if (!gestures.length || /::/.test(selector) || met.has(id)) continue;
        const last = /** @type {string} */ (selector.split(/[\s>+~]+(?![^(]*\))/).at(-1));
        const plain = last.replace(/:[\w-]+\(.*\)/g, '');
        const cls = /\.([\w-]+)/.exec(plain)?.[1];
        // Ein Ziel ohne Klasse (`summary:hover`, `button:focus`) hat frueher hier aufgehoert (#4168).
        const tag = cls ? '' : /^([a-z][\w-]*)/.exec(plain)?.[1] ?? '';
        if (!cls && !tag) continue;
        for (const el of cls ? byClass.get(cls) ?? [] : byTag.get(tag) ?? []) {
          if (el.getAttribute('disabled') != null) continue;
          /** @type {Map<any, Set<string>>} */
          const held = new Map();
          for (let node = /** @type {El | null} */ (el); node && node.tag !== '#root'; node = /** @type {El | null} */ (node.parentElement)) held.set(node, new Set(gestures));
          const state = Object.assign(live(held), { snapshot: true });
          if (!matchesComplex(selector, el, /** @type {any} */ (state))) continue;
          met.add(id);
          const spot = spotOf(css, el, env, state);
          const below = (/** @type {El} */ node, /** @type {Spot} */ at) => {
            if (at.off || SILENT.test(node.tag)) return;
            if (carriesText(node)) {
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

/**
 * Ein Element, das `selector` trifft: Vorfahren und Geschwister nach seinen Schritten, je `--modifier`
 * auch seine Grundklasse, Gesten als gehaltener Zustand. `null`, wenn es sich so nicht bauen laesst.
 * @param {string} selector @param {'light' | 'dark'} theme
 */
function build(selector, theme) {
  const doc = parseHtml(`<html data-theme="${theme}"><body></body></html>`);
  let at = /** @type {any} */ (doc.querySelector('body'));
  /** @type {Map<any, Set<string>>} */
  const held = new Map();
  // `:where(.a > .b)` steht fuer die Schritte selbst.
  const steps = parseComplex(selector.replace(/:where\(([^()]*[\s>+~][^()]*)\)/g, '$1'));
  for (const [i, { combinator, compound }] of steps.entries()) {
    /** @type {{ tag: string, classes: Set<string>, attrs: Map<string, string>, pseudo: Set<string> }} */
    const want = { tag: '', classes: new Set(), attrs: new Map(), pseudo: new Set() };
    const take = (/** @type {string} */ text) => {
      for (const part of parseCompound(text)) {
        if (part.type === 'tag' && part.name !== '*') want.tag = part.name;
        else if (part.type === 'class') { want.classes.add(part.name); if (/[\w]--/.test(part.name)) want.classes.add(part.name.replace(/--.*$/, '')); }
        else if (part.type === 'id') want.attrs.set('id', part.name);
        else if (part.type === 'attr') want.attrs.set(part.name, part.value ?? '');
        else if (part.type === 'pseudo' && (part.name === 'is' || part.name === 'where')) take(splitTop(part.arg ?? '')[0]);
        else if (part.type === 'pseudo' && part.name !== 'not') want.pseudo.add(part.name);
      }
    };
    take(compound);
    if (want.tag === 'html' || want.tag === 'body' || want.pseudo.has('root')) {
      const top = /** @type {any} */ (doc.querySelector(want.tag === 'body' ? 'body' : 'html'));
      for (const [name, value] of want.attrs) top.setAttribute(name, value);
      if (want.classes.size) top.setAttribute('class', [...want.classes].join(' '));
      continue;
    }
    const attrs = [...want.attrs].map(([name, value]) => ` ${name}="${value}"`).join('');
    const parent = i > 0 && /[+~]/.test(combinator) ? at.parentElement : at;
    parent.insertAdjacentHTML('beforeend', `<${want.tag || 'div'} class="${[...want.classes].join(' ')}"${attrs}></${want.tag || 'div'}>`);
    at = parent.children.at(-1);
    held.set(at, want.pseudo);
  }
  // `:has(...)` gilt am gebauten Element als erfuellt: was es verlangt, faerbt das Kind, nicht dieses Element.
  const plain = live(held);
  const state = Object.assign((/** @type {any} */ el, /** @type {string} */ name, /** @type {string | undefined} */ arg) => (name === 'has' ? Boolean(held.get(el)?.has('has')) : plain(el, name, arg)), { snapshot: true });
  return matchesComplex(selector, at, /** @type {any} */ (state)) ? { el: /** @type {El} */ (at), state } : null;
}

/** Jeder Selektor, an dessen Element ein Abzug Text misst (Gesten zaehlen als gehalten); jeden anderen misst weakUndrawn() am gebauten Element. */
const drawnSelectors = once(() => {
  /** @type {Set<string>} */
  const hit = new Set();
  for (const m of MASTERS) {
    /** @type {Map<string, El[]>} */
    const byClass = new Map();
    for (const el of /** @type {El[]} */ ([.../** @type {any} */ (m.root).querySelectorAll('*')])) for (const c of new Set(el.className.split(/\s+/))) byClass.set(c, [...(byClass.get(c) ?? []), el]);
    for (const selector of inkSelectors(m.sheet)) {
      if (hit.has(selector)) continue;
      const calm = selector.replace(/:(?:hover|active|focus-visible|focus-within|focus)(?![\w-])/g, '');
      const cls = /\.([\w-]+)/.exec(/** @type {string} */ (calm.split(/[\s>+~]+(?![^(]*\))/).at(-1)).replace(/:[\w-]+\(.*\)/g, ''))?.[1];
      if (cls && (byClass.get(cls) ?? []).some((el) => carriesText(el) && !SILENT.test(el.tag) && !isOff(el) && matchesComplex(calm.replace(/(^|[\s>+~])(?=[\s>+~]|$)/g, '$1*'), el, /** @type {any} */ (snapshot())))) hit.add(selector);
    }
  }
  return hit;
});
/** @template T @param {() => T} fn @returns {() => T} */
function once(fn) {
  /** @type {{ value: T } | null} */
  let got = null;
  return () => (got ??= { value: fn() }).value;
}
// `:is(:enabled, :disabled)` und `:not(:disabled)` treffen auch den bedienbaren Knopf.
const onlyOff = (/** @type {string} */ s) => /:disabled|\[disabled\]|aria-disabled/.test(s.replace(/:is\([^()]*:enabled[^()]*\)/g, '').replace(/:not\([^()]*(?:\([^()]*\)[^()]*)*\)/g, ''));
/** Die Selektoren der Regeln, die Schrift oder Grund setzen. @param {string} sheet @param {(sheet: string) => ReturnType<typeof appCss>} [cssOf] */
const inkSelectors = (sheet, cssOf = appCss) => [...new Set(cssOf(sheet).rules
  .filter((r) => !r.at.some((/** @type {string} */ a) => /print|forced-colors|prefers-contrast/.test(a)) && r.decls.some((/** @type {any} */ d) => /^(?:color|background|background-color)$/.test(d.prop)))
  .flatMap((r) => r.selectors))].filter((s) => s !== 'html' && !s.includes('::') && !onlyOff(s));

/** Zeichen statt Text: 3:1 (WCAG 1.4.11). */
const GLYPHS = ['.dms-result__open', ':root .dms-result__open', '.rw-own__target-icon', '.selection-pane--confirming .selection-pane__icon',
  '.page-fab', '.page-fab:not(.page-fab--docked)', ':root .page-fab:not(.page-fab--docked)'];
/** Ihr Grund kommt erst zur Laufzeit (`style` aus `prefersInkText()`, test:contrast). */
const RUNTIME_GROUND = ['.nav-sidebar__avatar--ink', '.nav-sidebar__avatar--on-color', '.quick-link-face--ink'];

/**
 * @param {'light' | 'dark'} theme
 * @param {(sheet: string) => ReturnType<typeof appCss>} [cssOf] nur fuer die Gegenprobe: die Suite misst die echte Kaskade
 */
export function weakUndrawn(theme, cssOf = appCss) {
  /** @type {Map<string, string>} */
  const weak = new Map();
  /** @type {Set<string>} */
  const unbuilt = new Set();
  /** @type {Set<string>} */
  const measured = new Set();
  const drawn = drawnSelectors();
  // reminders.css gehoert keiner aufgezeichneten Seite: loadReminderStyles() haengt es zur Laufzeit an (offline.ts, #4168).
  for (const sheet of new Set([...MASTERS.map((m) => m.sheet), 'reminders.css'])) {
    const css = cssOf(sheet);
    const env = within(css, { ...DESKTOP, supports: () => true, media: { ...DESKTOP.media, 'prefers-color-scheme': theme } });
    for (const selector of inkSelectors(sheet, cssOf)) {
      if (drawn.has(selector) || measured.has(selector) || RUNTIME_GROUND.includes(selector)) continue;
      if (/\[data-theme="?(light|dark)/.exec(selector)?.[1] === (theme === 'light' ? 'dark' : 'light')) continue;
      const built = build(selector, theme);
      if (!built) { unbuilt.add(selector); continue; }
      const read = (/** @type {string} */ prop) => css.value(/** @type {any} */ (built.el), prop, { env, state: /** @type {any} */ (built.state) });
      // Ein Paar steht hier nur, wenn das Element beides selbst setzt; sonst entscheidet sein Ort, und den gibt es nicht.
      if (inherits(read('color')) || inherits(read('background-color')) || read('background-color') === 'transparent') continue;
      measured.add(selector);
      const spot = spotOf(css, built.el, env, built.state);
      const ratio = ratioOf(spot);
      if (ratio != null && ratio + 0.005 < 4.5 && !(ratio >= 3 && (GLYPHS.includes(selector) || isLarge(css, built.el, env)))) weak.set(selector, `${sheet}: ${ratio.toFixed(2)}`);
    }
  }
  return { measured: measured.size, weak, unbuilt };
}

const RECEDED = /--(?:done|checked|archived|inactive|completed|disabled|paused|exists|pending|settled|ended|expired|cancelled|canceled|dismissed|resolved|redeemed|fulfilled)(?![\w-])|\.is-inactive(?![\w-])/;
/**
 * Ein abgehakter, archivierter oder pausierter Eintrag ist lesbar, kein deaktiviertes Bedienelement: er dimmt
 * nicht ueber `opacity` (das zieht jeden Text darin mit), und seine Schrift haelt AA auf Karte und Zeilengrund.
 * @param {'light' | 'dark'} theme
 */
export function recededStates(theme) {
  /** @type {Set<string>} */
  const dimmed = new Set();
  /** @type {Set<string>} */
  const weak = new Set();
  /** @type {Set<string>} */
  const seen = new Set();
  let inks = 0;
  for (const sheet of new Set(MASTERS.map((m) => m.sheet))) {
    const css = appCss(sheet);
    const env = within(css, { ...DESKTOP, supports: () => true, media: { ...DESKTOP.media, 'prefers-color-scheme': theme } });
    for (const rule of css.rules) {
      const sets = (/** @type {string} */ prop) => rule.decls.some((/** @type {any} */ d) => d.prop === prop);
      if (!sets('opacity') && !sets('color')) continue;
      for (const selector of rule.selectors) {
        if (seen.has(selector) || !RECEDED.test(selector) || /:disabled|\[disabled\]|sortable-|::/.test(selector)) continue;
        seen.add(selector);
        const built = build(selector, theme);
        assert.ok(built, `nicht baubar: ${selector}`);
        const read = (/** @type {string} */ prop) => css.value(/** @type {any} */ (built.el), prop, { env, state: /** @type {any} */ (built.state) });
        if (sets('opacity') && Number(read('opacity')) !== 1) dimmed.add(selector);
        const token = (/** @type {string} */ name) => css.resolve(`var(${name})`, /** @type {any} */ (built.el), { env });
        const ink = read('color');
        if (!sets('color') || inherits(ink) || !inherits(read('background-color')) || ink === token('--color-text-disabled')) continue;
        inks += 1;
        for (const ground of ['--color-surface', '--color-surface-2']) {
          const under = composite(color(token(ground)), START.ground);
          const ratio = contrastRatio(composite(color(/** @type {string} */ (ink)), under), under);
          if (ratio + 0.005 < 4.5) weak.add(`${selector} auf ${ground}: ${ratio.toFixed(2)}`);
        }
      }
    }
  }
  return { seen: seen.size, inks, dimmed, weak };
}
