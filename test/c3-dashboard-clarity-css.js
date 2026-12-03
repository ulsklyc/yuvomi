/**
 * Testhelfer: CSS am gezeichneten Element fuer test:dashboard-clarity.
 *
 * Die CSS-Zusagen der Klarheits-Runde fragen, was an einem Element der echten
 * Renderer gilt, nicht, wie eine Regel geschrieben ist. Die Kaskade selbst
 * rechnet test/css-cascade.js; hier stehen nur der Zugriff darauf und eine
 * LOKALE ERWEITERUNG: css-cascade.js loest nur margin/padding in Langformen
 * auf. Gefragt wird hier auch nach border-style, outline-style,
 * border-*-color, background-color/-image, flex-grow/-shrink/-basis,
 * flex-direction/-wrap und container-name/-type. Gesetzt die Langform selbst,
 * gilt sie; sonst wird sie aus der gewinnenden Kurzform gelesen. Grenze: steht
 * an einem Element die Langform in einer frueheren Regel und die Kurzform in
 * einer spaeteren, gewinnt hier die Langform (der Browser naehme die Kurzform).
 */
import assert from 'node:assert/strict';
import { parseHtml, select, stylesheet } from './css-cascade.js';

/** @typedef {import('./css-cascade.js').CssNode} CssNode */
/** @typedef {import('./css-cascade.js').CssEnv} CssEnv */
/** @typedef {import('./css-cascade.js').CssState} CssState */

/** @type {Map<string, ReturnType<typeof stylesheet>>} */
const SHEETS = new Map();

/**
 * Ein Blatt unter public/styles/ als Kaskade (einmal je Lauf gelesen).
 * @param {string} file
 */
export function sheet(file) {
  let css = SHEETS.get(file);
  if (!css) {
    css = stylesheet(`../public/styles/${file}`);
    SHEETS.set(file, css);
  }
  return css;
}

/**
 * Das erste Element in `html`, das `selector` trifft (Pflicht: sonst prueft der Fall Luft).
 * @param {string} html
 * @param {string} selector
 * @returns {CssNode}
 */
export function elementOf(html, selector) {
  const el = select(parseHtml(html), selector)[0];
  assert.ok(el, `Reichweite: ${selector} steht im Markup`);
  return el;
}

/**
 * Ein Token aus tokens.css, aufgeloest.
 * @param {string} name
 * @returns {string}
 */
export function token(name) {
  return sheet('dashboard.css').resolve(`var(${name})`);
}

const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);

/**
 * Die Langform `prop` aus dem Wert ihrer Kurzform.
 * @param {string} prop
 * @param {string} value
 * @returns {string | null}
 */
function fromShorthand(prop, value) {
  const words = value.split(/\s+(?![^(]*\))/);
  const box = /^(border|outline)-(style|width|color)$/.exec(prop) ?? /^(border)-(?:top|right|bottom|left)-(color|style|width)$/.exec(prop);
  if (box) {
    if (words.length === 1 && /^(none|0)$/.test(words[0])) return box[2] === 'style' ? 'none' : box[2] === 'width' ? '0' : 'currentcolor';
    const style = words.find((w) => BORDER_STYLES.has(w)) ?? 'none';
    const width = words.find((w) => w !== style && /^(?:[\d.]+[a-z%]*|thin|medium|thick|calc\()/.test(w)) ?? 'medium';
    if (box[2] === 'style') return style;
    if (box[2] === 'width') return width;
    return words.filter((w) => w !== style && w !== width).join(' ') || 'currentcolor';
  }
  if (prop === 'background-color' || prop === 'background-image') {
    const image = words.find((w) => /gradient\(|url\(/.test(w));
    return prop === 'background-image' ? image ?? 'none' : words.filter((w) => w !== image).join(' ') || 'transparent';
  }
  if (/^flex-(grow|shrink|basis)$/.test(prop)) {
    const [grow = '0', shrink = '1', basis = '0%'] = words[0] === 'none' ? ['0', '0', 'auto'] : words;
    return prop === 'flex-grow' ? grow : prop === 'flex-shrink' ? shrink : basis;
  }
  if (prop === 'flex-direction') return words.find((w) => /^(row|column)(-reverse)?$/.test(w)) ?? 'row';
  if (prop === 'flex-wrap') return words.find((w) => /^(nowrap|wrap|wrap-reverse)$/.test(w)) ?? 'nowrap';
  if (prop === 'container-name' || prop === 'container-type') {
    const [name, type = 'normal'] = value.split('/').map((x) => x.trim());
    return prop === 'container-name' ? name : type;
  }
  return null;
}

/**
 * Die Kurzformen, aus denen eine Langform kommen kann, in Vorrang-Reihenfolge.
 * @param {string} prop
 * @returns {string[]}
 */
function shorthandsOf(prop) {
  if (/^border-(?:top|right|bottom|left)-color$/.test(prop)) return ['border-color', 'border'];
  if (/^border-(style|width|color)$/.test(prop)) return ['border'];
  if (/^outline-/.test(prop)) return ['outline'];
  if (/^background-/.test(prop)) return ['background'];
  if (/^flex-(grow|shrink|basis)$/.test(prop)) return ['flex'];
  if (/^flex-(direction|wrap)$/.test(prop)) return ['flex-flow'];
  if (/^container-/.test(prop)) return ['container'];
  return [];
}

/**
 * Der Wert von `prop` an `el` in der Umgebung, Kurzformen eingerechnet.
 * @param {string} file Blatt unter public/styles/
 * @param {CssNode} el
 * @param {string} prop
 * @param {CssEnv} [env]
 * @param {CssState} [state]
 * @returns {string | null}
 */
export function cssValue(file, el, prop, env = {}, state = undefined) {
  const css = sheet(file);
  const own = css.value(el, prop, { env, state });
  if (own != null) return own;
  for (const short of shorthandsOf(prop)) {
    const value = css.value(el, short, { env, state });
    if (value == null) continue;
    return short === 'border-color' ? value.split(/\s+(?![^(]*\))/)[0] : fromShorthand(prop, value);
  }
  return null;
}

/**
 * Die kleinste Fensterbreite (320-1920px), ab der layout.css die Seitenleiste
 * zeigt - gerechnet am Element, nicht an einer Zahl im Stylesheet.
 * @returns {number | undefined}
 */
export function sidebarBreakpoint() {
  const sidebar = elementOf('<nav class="nav-sidebar" aria-label="Navigation"></nav>', '.nav-sidebar');
  return Array.from({ length: 1601 }, (_, n) => 320 + n).find((viewport) => cssValue('layout.css', sidebar, 'display', { viewport }) !== 'none');
}
