/**
 * Modul: Test-Infrastruktur - Bewegung aus dem Stylesheet AUSRECHNEN.
 * Zweck: Drei Dinge, die test/css-cascade.js nicht kennt und die jede Suite ueber Bewegung braucht:
 *   1. `animation`, `transition` in Langformen, damit `animation-duration` nach `animation: none`
 *      (und umgekehrt) in der richtigen Reihenfolge gewinnt (`motionCss`),
 *   2. `@keyframes` als Stuetzpunkte mit Deklarationen (`frames`), nicht als Textstueck,
 *   3. der Baum der View Transition (`pictures`): Gruppe, altes und neues Bild je Name, samt dem
 *      Stylesheet des Browsers darunter und seiner Vererbung (css-view-transitions-1, 7.1). Erst so
 *      laesst sich fragen, wie lange ein Bild WIRKLICH blendet - eine Dauer an der Gruppe erbt das
 *      Bild, ein `animation: none` nimmt ihm mit der Bewegung auch die Fuellung.
 *
 * GRENZE: kein Browser. Ob die Animation laeuft, sieht nur test:document-guards.
 *
 * Ausfuehren: keine eigene Suite; die Selbstproben stehen in test-view-transition-cascade.js.
 */
import assert from 'node:assert/strict';
import { freshCss, live } from './drawn-app.js';
import { declarations, parseHtml, splitTop } from './css-cascade.js';
import { stripComments } from './css-rules.js';
import { parseComplex, parseCompound } from './fake-dom.js';
import { readFileSync } from './read-source.js';
import { readdirSync } from 'node:fs';

/** @typedef {ReturnType<typeof freshCss>} Css */
/** @typedef {{ name: string, ms: number, delay: number, curve: string, fill: string, count: string }} Run  Was eine Animation am Element tut. */

const STYLES = new URL('../public/styles/', import.meta.url);
/** Alle Blaetter der App (die Eingaenge; ein geteiltes Blatt liest sich mit seinen Teilen). */
export const SHEETS = readdirSync(STYLES).filter((f) => f.endsWith('.css')).sort();

const TIME = /^-?[\d.]+m?s$/;
const CURVE = /^(?:ease|linear|ease-in|ease-out|ease-in-out|step-start|step-end)$|^(?:cubic-bezier|linear|steps)\(/;
const FILL = /^(?:none|forwards|backwards|both)$/;
/** Eine Zeit, die erst am Element feststeht (`var()` aus dem Skript) oder gerechnet wird: kein Name, und als ms NaN - nie still 0. */
const OPEN_TIME = /^(?:var|calc)\(/;
const OTHER = /^(?:normal|reverse|alternate|alternate-reverse|running|paused)$/;
/** @param {string} time */
export const inMs = (time) => (time.endsWith('ms') ? Number.parseFloat(time) : Number.parseFloat(time) * 1000);

/**
 * Eine `animation`-Kurzform in ihre Langformen, nach dem Einsetzen der Tokens.
 * @param {string} value @returns {Record<string, string>}
 */
export function animationLonghands(value) {
  const out = { name: 'none', duration: '0s', delay: '0s', 'timing-function': 'ease', 'fill-mode': 'none', 'iteration-count': '1' };
  if (value !== 'none') {
    let times = 0;
    for (const word of splitTop(value, ' ')) {
      if (TIME.test(word) || OPEN_TIME.test(word)) { if (times === 0) out.duration = word; else out.delay = word; times += 1; }
      else if (CURVE.test(word)) out['timing-function'] = word;
      else if (FILL.test(word)) out['fill-mode'] = word;
      else if (/^(?:infinite|[\d.]+)$/.test(word)) out['iteration-count'] = word;
      else if (!OTHER.test(word)) { assert.equal(out.name, 'none', `zwei Namen in einer Animation: ${value}`); out.name = word; }
    }
  }
  return Object.fromEntries(Object.entries(out).map(([key, v]) => [`animation-${key}`, v]));
}

/**
 * Die Kaskade der App (`own`: mit diesem Seitenblatt), in der jede `animation` als Langformen steht und
 * jede `transition` auch als `transition-property` und `transition-duration`.
 * Mehrere Animationen in einer Kurzform kennt sie nicht: sie wirft, statt die Regel still zu uebergehen.
 * @param {string} [own]
 */
export function motionCss(own = '') {
  const css = freshCss(own);
  for (const rule of css.rules) {
    rule.decls = rule.decls.flatMap((/** @type {any} */ decl) => {
      if (decl.prop === 'transition') {
        const items = decl.value === 'none' ? [['none', '0s']] : splitTop(css.resolve(decl.value)).map((item) => splitTop(item, ' '));
        const duration = items.map((item) => item.find((word) => TIME.test(word) || OPEN_TIME.test(word)) ?? '0s').join(', ');
        return [decl, { ...decl, prop: 'transition-property', value: items.map(([prop]) => prop).join(', ') }, { ...decl, prop: 'transition-duration', value: duration }];
      }
      if (decl.prop !== 'animation') return [decl];
      assert.equal(splitTop(decl.value).length, 1, `mehrere Animationen an ${rule.selector}: css-motion.js kennt nur eine`);
      return [decl, ...Object.entries(animationLonghands(css.resolve(decl.value))).map(([prop, value]) => ({ ...decl, prop, value }))];
    });
  }
  return css;
}

/**
 * Die Animation, die am Element steht - `null`, wenn keine laeuft.
 * @param {Css} css aus `motionCss()` @param {any} el @param {{ env?: any, state?: any, pseudo?: string }} [query] @returns {Run | null}
 */
export function runOf(css, el, query = {}) {
  /** @param {string} key @param {string} initial */
  const at = (key, initial) => css.value(el, `animation-${key}`, { state: live(), ...query }) ?? initial;
  const run = { name: at('name', 'none'), ms: inMs(at('duration', '0s')), delay: inMs(at('delay', '0s')), curve: at('timing-function', 'ease'), fill: at('fill-mode', 'none'), count: at('iteration-count', '1') };
  return run.name === 'none' ? null : run;
}

/** @type {Map<string, Map<string, { file: string, stops: Map<number, Map<string, string>> }>>} */
const parsed = new Map();
/** Jede `@keyframes` der App: Name -> Blatt und Stuetzpunkte (Prozent -> Eigenschaft -> Wert). */
export function allFrames() {
  const known = parsed.get('');
  if (known) return known;
  const out = new Map();
  for (const file of SHEETS) {
    const src = stripComments(readFileSync(new URL(file, STYLES), 'utf8'));
    for (const head of src.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      const stops = new Map();
      let i = head.index + head[0].length;
      for (;;) {
        const open = src.indexOf('{', i);
        const close = src.indexOf('}', i);
        if (open < 0 || close < open) break;
        const body = src.slice(open + 1, src.indexOf('}', open));
        for (const stop of splitTop(src.slice(i, open).trim())) {
          const at = stop === 'from' ? 0 : stop === 'to' ? 100 : Number.parseFloat(stop);
          const decls = stops.get(at) ?? new Map();
          for (const { prop, value } of declarations(body)) decls.set(prop, value);
          stops.set(at, decls);
        }
        i = src.indexOf('}', open) + 1;
      }
      out.set(head[1], { file, stops });
    }
  }
  parsed.set('', out);
  return out;
}

/** Die Stuetzpunkte einer Animation - Pflicht. @param {string} name */
export function frames(name) {
  const got = allFrames().get(name);
  assert.ok(got, `@keyframes ${name} fehlt`);
  return got.stops;
}

/** Welche Eigenschaften eine Animation bewegt, sortiert. @param {string} name */
export const moved = (name) => [...new Set([...frames(name).values()].flatMap((decls) => [...decls.keys()]))].sort();

// ------------------------------------------------------------------
// Der Baum der View Transition
// ------------------------------------------------------------------

/** Das Stylesheet des Browsers fuer diese Knoten; die Keyframes der Bilder heissen hier `ua-fade-*`. */
const UA = `
  :where(.vt-group) { animation-name: ua-group; animation-duration: 0.25s; animation-timing-function: ease; animation-fill-mode: both; }
  :where(.vt-old, .vt-new) { animation-duration: inherit; animation-timing-function: inherit; animation-fill-mode: inherit; animation-delay: inherit; mix-blend-mode: plus-lighter; }
  :where(.vt-old) { animation-name: ua-fade-out; }
  :where(.vt-new) { animation-name: ua-fade-in; }`;

/** `::view-transition-old(x)` -> ein Tag, `(*)` -> eine Klasse ohne Spezifitaet: so wiegt es wie im Browser. @param {string} selector */
const asTree = (selector) => selector
  .replace(/::view-transition-(group|old|new)\(\s*\*\s*\)/g, ' :where(.vt-$1)')
  .replace(/::view-transition-(group|old|new)\(\s*([\w-]+)\s*\)/g, ' vt-$1-$2')
  .trim();

/** @type {Map<string, Css>} */
const vtSheets = new Map();
/** Die Kaskade, deren View-Transition-Selektoren auf den gebauten Baum zeigen. @param {string} own */
function vtCss(own) {
  let css = vtSheets.get(own);
  if (css) return css;
  css = motionCss(own);
  // Nur Regeln fuer diese Knoten und fuer die Wurzel: `*` trifft im Browser kein Pseudo-Element.
  for (const rule of css.rules) rule.selectors = rule.selectors.map(asTree).filter((s) => /\bvt-(?:group|old|new)\b/.test(s) || /^(?:html|:root)[^\s>+~]*$/.test(s));
  css.rules.splice(0, css.rules.length, ...css.rules.filter((rule) => rule.selectors.length));
  css.rules.unshift(...uaRules());
  vtSheets.set(own, css);
  return css;
}

/** Die Regeln aus `UA`, unter jeder Schicht der App. @returns {any[]} */
function uaRules() {
  return [...UA.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m, i) => ({
    selector: m[1].trim(), selectors: [m[1].trim()], body: m[2], at: [], layer: '', order: i - 100, rank: [-1, Infinity], decls: declarations(m[2]),
  }));
}

/**
 * Eine View Transition mit diesen Namen: was tut jede Gruppe und jedes Bild?
 * @param {object} what
 * @param {Record<string, 'both' | 'old' | 'new'>} what.names welches Bild es je Name gibt
 * @param {string[]} [what.classes] Klassen an <html> @param {string[]} [what.types] Typen der Transition
 * @param {string} [what.dir] @param {any} what.env @param {string} [what.own] Seitenblatt
 */
export function pictures({ names, classes = [], types = [], dir = '', env, own = '' }) {
  const css = vtCss(own);
  const doc = parseHtml(`<html class="${classes.join(' ')}"${dir ? ` dir="${dir}"` : ''}><body></body>${Object.entries(names).map(([name, has]) => `<vt-group-${name} class="vt-group">${has !== 'new' ? `<vt-old-${name} class="vt-old"></vt-old-${name}>` : ''}${has !== 'old' ? `<vt-new-${name} class="vt-new"></vt-new-${name}>` : ''}</vt-group-${name}>`).join('')}</html>`);
  const plain = live();
  /** @type {any} */
  const state = (/** @type {any} */ el, /** @type {string} */ name, /** @type {string} */ arg) => (name === 'active-view-transition-type'
    ? splitTop(arg ?? '').some((type) => types.includes(type)) : plain(el, name, arg));
  /** @param {string} kind @param {string} name */
  const node = (kind, name) => {
    const el = /** @type {any} */ (doc).querySelector(`vt-${kind}-${name}`);
    assert.ok(el, `Reichweite: ${kind}(${name}) steht im Baum`);
    return el;
  };
  /** @param {any} el @param {string} prop @returns {string | null} */
  const value = (el, prop) => {
    const got = css.value(el, prop, { env, state });
    return got === 'inherit' ? value(el.parentElement, prop) : got;
  };
  return {
    /** @param {'group' | 'old' | 'new'} kind @param {string} name @param {string} prop */
    value: (kind, name, prop) => value(node(kind, name), prop),
    /**
     * Was das Bild tut: `weg` (nicht gezeichnet), `steht` (keine oder keine Dauer) oder seine Bewegung.
     * @param {'group' | 'old' | 'new'} kind @param {string} name @returns {'weg' | 'steht' | Run}
     */
    run(kind, name) {
      const el = node(kind, name);
      if (value(el, 'display') === 'none') return 'weg';
      /** @param {string} key @param {string} initial */
      const at = (key, initial) => value(el, `animation-${key}`) ?? initial;
      const run = { name: at('name', 'none'), ms: inMs(at('duration', '0s')), delay: inMs(at('delay', '0s')), curve: at('timing-function', 'ease'), fill: at('fill-mode', 'none'), count: at('iteration-count', '1') };
      return run.name === 'none' || run.ms === 0 ? 'steht' : run;
    },
    /** Setzt die Custom Properties eines Werts am Bild ein. @param {'group' | 'old' | 'new'} kind @param {string} name @param {string} raw */
    resolve: (kind, name, raw) => css.resolve(raw, node(kind, name), { env, state }),
  };
}

// ------------------------------------------------------------------
// Ein Element aus einem Selektor
// ------------------------------------------------------------------

/**
 * Baut das Element, das ein Selektor meint, samt seinen Vorfahren - fuer Klassen, die kein Abzug zeigt
 * (ein laufender Spinner, eine schliessende Tafel). `:not()` und `:has()` baut es nicht nach; ob der
 * Selektor das Gebaute wirklich trifft, prueft der Aufrufer an der Kaskade.
 * @param {string} selector
 * @returns {{ el: any, root: any, pseudo: string | undefined, states: Map<any, Set<string>> }} `states`: die Pseudoklassen je Element, fuer `live()`
 */
export function builtFrom(selector) {
  const root = /** @type {any} */ (parseHtml('<html><body></body></html>'));
  const html = root.querySelector('html');
  /** @type {any} */
  let at = root.querySelector('body');
  /** @type {any} */
  let el = null;
  /** @type {string | undefined} */
  let pseudo;
  const states = new Map();
  for (const { combinator, compound } of parseComplex(selector)) {
    /** @type {any[]} */
    const parts = [];
    /** @param {string} text */
    const take = (text) => {
      for (const part of parseCompound(text)) {
        if (part.type === 'pseudo' && (part.name === 'is' || part.name === 'where')) take(splitTop(part.arg ?? '')[0]);
        else parts.push(part);
      }
    };
    take(compound);
    const tag = parts.find((p) => p.type === 'tag' && p.name !== '*')?.name;
    const isRoot = tag === 'html' || parts.some((p) => p.type === 'pseudo' && p.name === 'root');
    let node = isRoot ? html : null;
    if (!node) {
      const parent = el && (combinator === '+' || combinator === '~') ? el.parentElement : at;
      const name = tag ?? 'div';
      parent.insertAdjacentHTML('beforeend', `<${name}></${name}>`);
      node = parent.children.at(-1);
      at = node;
    }
    for (const part of parts) {
      if (part.type === 'class') node.classList.add(part.name);
      else if (part.type === 'id') node.setAttribute('id', part.name);
      else if (part.type === 'attr') node.setAttribute(part.name, part.value ?? '');
      else if (part.type === 'element') pseudo = part.name;
      else if (part.type === 'pseudo' && !['not', 'has', 'root'].includes(part.name)) states.set(node, new Set([...(states.get(node) ?? []), part.name]));
    }
    el = node;
  }
  return { el, root, pseudo, states };
}
