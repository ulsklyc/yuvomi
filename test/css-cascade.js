/**
 * Modul: Test-Infrastruktur - die EINE kleine Kaskade fuer gezeichnetes Markup.
 * Zweck: Eine Suite fragt das Stylesheet nicht, WIE eine Regel geschrieben ist,
 *        sondern WAS an einem gezeichneten Element gilt: das Markup kommt aus
 *        den echten Renderern (als Baum aus test/fake-dom.js), die Regeln aus
 *        `eachRule()` (test/css-rules.js), und hier wird ausgerechnet, welche
 *        Deklaration gewinnt (Bedingung der At-Regel, `!important`,
 *        Kaskadenschicht, Spezifitaet, Reihenfolge), welche Custom Property das Element erbt
 *        und was `var()`, `calc()` und `clamp()` daraus machen - bis zum
 *        Token in tokens.css. Ein Fall bleibt gruen, wenn eine Regel
 *        gleichwertig umgeschrieben wird, und wird rot, wenn sich der Wert
 *        aendert.
 *
 * WAS SIE RECHNET, WIE DER BROWSER:
 * - Kurzformen werden beim DEKLARIEREN in Langformen zerlegt (margin, padding
 *   samt logischen und physischen Seiten, border, border-<seite> (auch
 *   logisch, auch -width/-style/-color),
 *   border-color/-style/-width, outline, background, flex, flex-flow,
 *   container, grid-column, grid-row). Eine spaetere Kurzform schlaegt also
 *   eine fruehere Langform und umgekehrt. Steht in der Kurzform ein `var()`,
 *   zerlegt sie erst nach dem Einsetzen (wie "pending substitution").
 * - Schichten (`@layer`): die Reihenfolge nennt die Anweisung in tokens.css, die
 *   in der App vor jedem Blatt laedt; was sie nicht nennt, kommt danach. Ohne
 *   Schicht schlaegt jede Schicht, `!important` dreht die Reihenfolge um, und
 *   `revert-layer` gibt den Wert der Schicht darunter zurueck. Eine namenlose
 *   Schicht kennt sie nicht (eachRule() nennt keinen Namen).
 * - `::before`/`::after`: `value(el, prop, { pseudo: 'after' })` nimmt die
 *   Regeln des Pseudo-Elements; Custom Properties erbt es vom Element.
 * - `@import` am Kopf eines Blatts (nach @charset/@layer, vor jeder Regel,
 *   sonst ignoriert): die Regeln des eingebundenen Blatts stehen davor,
 *   `imports` nennt die Kette.
 *
 * WAS SIE NICHT IST: kein Browser. Klassen, Tags, ids, Attribute, die vier
 * Kombinatoren, `:first-child`, `:last-child`, `:not()/:is()/:where()`; jede
 * andere Pseudoklasse (`:hover`, `:focus-visible`, `:has()`) trifft nur, wenn
 * der Aufrufer sie als Zustand nennt (`state`). At-Bedingungen rechnet sie
 * gegen eine Umgebung (`env`): Fensterbreite und -hoehe, Breite eines
 * benannten Containers, Medienmerkmale; was sie nicht beantworten kann, gilt
 * als nicht erfuellt - ausser einem Container: haengt der gefragte Wert an einem,
 * den `env.containers` nicht nennt, wirft sie (`null`: den gibt es hier nicht). Die
 * Kurzform selbst bleibt abfragbar, wie sie zuletzt gewann - auch wenn danach
 * eine Langform gewann. Wo ein Befund an Layout haengt (Hoehen, Umbrueche),
 * misst die Sichtpruefung (test:document-guards), nicht sie.
 *
 * LIEST: tokens.css und jedes Blatt, nach dem eine Suite fragt (`sheet(name)`
 * unter public/styles/, samt seiner @import-Kette) - als Stylesheet, nicht als
 * Schreibweise.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Uebersichts-Suiten.
 */

import assert from 'node:assert/strict';
import { eachRule, stripComments } from './css-rules.js';
import { matchesComplex, parseComplex, parseCompound, parseHtml, select, splitTop } from './fake-dom.js';
import { readFileSync } from './read-source.js';

export { parseHtml, select, splitTop };

const REM = 16;
/** @type {WeakMap<object, number>} */
const ids = new WeakMap();
let lastId = 0;
/** Eine Nummer je Funktion (`state`, `env.supports`): JSON kennt sie nicht, der Merkzettel braucht sie. @param {unknown} fn */
function idOf(fn) {
  if (typeof fn !== 'function') return 0;
  if (!ids.has(fn)) ids.set(fn, lastId += 1);
  return ids.get(fn);
}
/** Der Rang des Inline-Stils, verglichen an der Identitaet. */
const INLINE = [Infinity];

/** @typedef {import('./fake-dom.js').FakeElement} CssNode */
/** @typedef {Map<CssNode, Set<string>> | ((el: CssNode, name: string, arg?: string) => boolean)} CssState Pseudoklassen je Element (`focus-visible`, `hover`), oder eine Funktion wie `hasState()` */
/** @typedef {{ viewport?: number, viewportHeight?: number, containers?: Record<string, number | null>, media?: Record<string, string>, supports?: boolean | ((condition: string) => boolean), rem?: number, print?: boolean }} CssEnv  `print`: die Seite wird gedruckt, `@media print` gilt und `@media screen` nicht; `supports`: alle @supports-Bloecke gelten (Vorgabe) oder keiner; eine Funktion beantwortet jede geklammerte Bedingung einzeln, erst dann rechnen `not`, `and` und `or`; `rem`: Grundschrift in px, mit der rem/em in At-Bedingungen (@container, @media) rechnen; ohne Angabe 16. Vereinfacht: im Browser rechnet `em` in @container mit der Schrift des Containers, rem/em in @media mit der Anfangsschriftgroesse (nicht der Grundschrift der Seite) */
/** @typedef {{ prop: string, value: string, important: boolean, short?: string, open?: string }} CssDecl  `short`: Langform, die erst aus dieser Kurzform gelesen wird; `open`: die @container-Bedingung, die der Aufrufer nicht beantwortet hat */
/** @typedef {{ env?: CssEnv, state?: CssState, pseudo?: string }} CssQuery */

/**
 * Deklarationen eines Rumpfs, in Reihenfolge (ohne Zerlegung der Kurzformen).
 * @param {string} body
 * @returns {CssDecl[]}
 */
export function declarations(body) {
  return splitTop(body, ';').flatMap((decl) => {
    const colon = decl.indexOf(':');
    if (colon < 0) return [];
    const prop = decl.slice(0, colon).trim();
    let value = decl.slice(colon + 1).trim().replace(/\s+/g, ' ');
    const important = /!\s*important$/i.test(value);
    if (important) value = value.replace(/\s*!\s*important$/i, '').trim();
    return [{ prop: prop.startsWith('--') ? prop : prop.toLowerCase(), value, important }];
  });
}

// --------------------------------------------------------------------------
// Kurzformen -> Langformen
// --------------------------------------------------------------------------

const SIDES = ['top', 'right', 'bottom', 'left'];
/** Physisch -> logisch (horizontal-tb, ltr): beide Namen sind dieselbe Langform. */
/** @type {Record<string, string>} */
const LOGICAL = { top: 'block-start', right: 'inline-end', bottom: 'block-end', left: 'inline-start' };
const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);

/** @param {string} value */
const words = (value) => splitTop(value, ' ');
/** Vier Seiten aus 1-4 Werten (oben, rechts, unten, links). @param {string[]} parts */
const fourSides = (parts) => { const [t, r = t, b = t, l = r] = parts; return { top: t, right: r, bottom: b, left: l }; };

/**
 * Die Langformen einer Kurzform: Name -> Leser, der aus dem (eingesetzten) Wert
 * der Kurzform den Wert der Langform holt.
 * @param {string} prop
 * @returns {Record<string, (value: string) => string> | null}
 */
function longhandsOf(prop) {
  /** @type {Record<string, (value: string) => string>} */
  const out = {};
  let m = /^(margin|padding)$/.exec(prop);
  if (m) {
    for (const side of SIDES) {
      const read = (/** @type {string} */ v) => /** @type {Record<string, string>} */ (fourSides(words(v)))[side];
      out[`${prop}-${side}`] = read;
      out[`${prop}-${LOGICAL[side]}`] = read;
    }
    return out;
  }
  m = /^(margin|padding)-(top|right|bottom|left|block-start|block-end|inline-start|inline-end)$/.exec(prop);
  if (m) {
    const side = SIDES.find((s) => s === m?.[2] || LOGICAL[s] === m?.[2]) ?? 'top';
    out[`${m[1]}-${side}`] = (v) => v;
    out[`${m[1]}-${LOGICAL[side]}`] = (v) => v;
    return out;
  }
  m = /^(margin|padding)-(inline|block)$/.exec(prop);
  if (m) {
    const [box, axis] = [m[1], m[2]];
    const [first, second] = axis === 'block' ? ['top', 'bottom'] : ['left', 'right'];
    const start = (/** @type {string} */ v) => words(v)[0];
    const end = (/** @type {string} */ v) => words(v)[1] ?? words(v)[0];
    Object.assign(out, { [`${box}-${first}`]: start, [`${box}-${LOGICAL[first]}`]: start, [`${box}-${second}`]: end, [`${box}-${LOGICAL[second]}`]: end });
    return out;
  }
  /** Teile einer Linie: Breite, Stil, Farbe. @type {(part: string) => (value: string) => string} */
  const line = (part) => (value) => {
    const ws = words(value);
    if (ws.length === 1 && /^(none|0)$/.test(ws[0])) return part === 'style' ? 'none' : part === 'width' ? '0' : 'currentcolor';
    const style = ws.find((w) => BORDER_STYLES.has(w)) ?? 'none';
    const width = ws.find((w) => w !== style && /^(?:-?[\d.]+[a-z%]*|thin|medium|thick|calc\(.*)$/.test(w)) ?? 'medium';
    if (part === 'style') return style;
    if (part === 'width') return width;
    return ws.filter((w) => w !== style && w !== width).join(' ') || 'currentcolor';
  };
  if (prop === 'border' || prop === 'outline') {
    for (const part of ['width', 'style', 'color']) {
      out[`${prop}-${part}`] = line(part);
      if (prop === 'border') {
        for (const side of SIDES) {
          out[`border-${side}-${part}`] = line(part);
          out[`border-${LOGICAL[side]}-${part}`] = line(part);
        }
      }
    }
    return out;
  }
  // Eine Seite, physisch oder logisch (horizontal-tb, ltr): beide Namen der
  // Langform, damit eine Frage nach `border-left-width` auch die Kante einer
  // `border-inline-start`-Regel sieht und umgekehrt.
  m = /^border-(top|right|bottom|left|block-start|block-end|inline-start|inline-end)(?:-(width|style|color))?$/.exec(prop);
  if (m) {
    const side = SIDES.find((s) => s === m?.[1] || LOGICAL[s] === m?.[1]) ?? 'top';
    for (const part of m[2] ? [m[2]] : ['width', 'style', 'color']) {
      const read = m[2] ? (/** @type {string} */ v) => v : line(part);
      out[`border-${side}-${part}`] = read;
      out[`border-${LOGICAL[side]}-${part}`] = read;
    }
    return out;
  }
  m = /^border-(width|style|color)$/.exec(prop);
  if (m) {
    for (const side of SIDES) {
      const read = (/** @type {string} */ v) => /** @type {Record<string, string>} */ (fourSides(words(v)))[side];
      out[`border-${side}-${m[1]}`] = read;
      out[`border-${LOGICAL[side]}-${m[1]}`] = read;
    }
    return out;
  }
  if (prop === 'background') {
    const image = (/** @type {string} */ v) => words(v).find((w) => /gradient\(|url\(/.test(w));
    return {
      'background-image': (v) => image(v) ?? 'none',
      'background-color': (v) => words(v).filter((w) => w !== image(v) && !/^(no-)?repeat|^(center|top|left|right|bottom)$/.test(w)).join(' ') || 'transparent',
    };
  }
  if (prop === 'flex') {
    const parts = (/** @type {string} */ v) => {
      const ws = words(v);
      if (ws[0] === 'none') return ['0', '0', 'auto'];
      if (ws[0] === 'auto') return ['1', '1', 'auto'];
      if (ws.length === 1 && !/^[\d.]+$/.test(ws[0])) return ['1', '1', ws[0]];
      const [grow = '0', shrink = '1', basis = '0%'] = ws;
      return [grow, ws.length === 2 && !/^[\d.]+$/.test(shrink) ? '1' : shrink, ws.length === 2 && !/^[\d.]+$/.test(shrink) ? shrink : basis];
    };
    return { 'flex-grow': (v) => parts(v)[0], 'flex-shrink': (v) => parts(v)[1], 'flex-basis': (v) => parts(v)[2] };
  }
  if (prop === 'flex-flow') {
    return {
      'flex-direction': (v) => words(v).find((w) => /^(row|column)(-reverse)?$/.test(w)) ?? 'row',
      'flex-wrap': (v) => words(v).find((w) => /^(nowrap|wrap|wrap-reverse)$/.test(w)) ?? 'nowrap',
    };
  }
  if (prop === 'container') {
    return {
      'container-name': (v) => splitTop(v, '/')[0] ?? 'none',
      'container-type': (v) => splitTop(v, '/')[1] ?? 'normal',
    };
  }
  m = /^grid-(column|row)$/.exec(prop);
  if (m) {
    const half = (/** @type {string} */ v) => splitTop(v, '/');
    return {
      [`${prop}-start`]: (v) => half(v)[0],
      [`${prop}-end`]: (v) => half(v)[1] ?? (/^[a-zA-Z][\w-]*$/.test(half(v)[0]) && half(v)[0] !== 'auto' ? half(v)[0] : 'auto'),
    };
  }
  return null;
}

/**
 * Eine Deklaration samt den Langformen, in die sie zerfaellt (jede mit `short`).
 * @param {CssDecl} decl
 * @returns {CssDecl[]}
 */
function expand(decl) {
  const longs = decl.prop.startsWith('--') ? null : longhandsOf(decl.prop);
  if (!longs) return [decl];
  return [decl, ...Object.keys(longs).filter((name) => name !== decl.prop).map((name) => ({ ...decl, prop: name, short: decl.prop }))];
}

// --------------------------------------------------------------------------
// Spezifitaet und At-Bedingungen
// --------------------------------------------------------------------------

/**
 * Spezifitaet eines komplexen Selektors als Zahl (ids, Klassen, Tags).
 * @param {string} selector
 * @returns {number}
 */
function specificity(selector) {
  let a = 0;
  let b = 0;
  let c = 0;
  let nested = 0;
  for (const { compound } of parseComplex(selector)) {
    for (const part of parseCompound(compound)) {
      if (part.type === 'id') a += 1;
      else if (part.type === 'class' || part.type === 'attr') b += 1;
      else if (part.type === 'pseudo' && (part.name === 'not' || part.name === 'is')) {
        nested += Math.max(0, ...splitTop(part.arg ?? '').map(specificity));
      } else if (part.type === 'pseudo' && part.name !== 'where') b += 1;
      else if ((part.type === 'tag' && part.name !== '*') || part.type === 'element') c += 1;
    }
  }
  return a * 1e6 + b * 1e3 + c + nested;
}

/**
 * @param {string} amount
 * @param {string | undefined} unit
 * @param {number} [rem] Grundschrift in px
 */
function toPx(amount, unit, rem = REM) {
  const n = Number(amount);
  return unit === 'rem' || unit === 'em' ? n * rem : n;
}

/**
 * @param {string} feature
 * @param {number | null | undefined} width
 * @param {CssEnv} env
 * @returns {boolean}
 */
function featureHolds(feature, width, env) {
  // Bereichsschreibweise (Media Queries 4): `(width < 960px)`, `(width >= 40rem)`.
  const range = /^\(\s*(width|height)\s*(<=|>=|<|>)\s*(-?[\d.]+)(px|rem|em)?\s*\)$/.exec(feature.trim());
  if (range) {
    const have = range[1] === 'width' ? width : env.viewportHeight;
    if (have == null) return false;
    const limit = toPx(range[3], range[4], env.rem);
    return { '<': have < limit, '<=': have <= limit, '>': have > limit, '>=': have >= limit }[range[2]] ?? false;
  }
  const m = /^\(\s*([\w-]+)\s*(?::\s*([^)]+))?\)$/.exec(feature.trim());
  if (!m) return false;
  const [, name, raw] = m;
  const value = raw?.trim();
  const len = value && /^(-?[\d.]+)(px|rem|em)?$/.exec(value);
  if (name === 'max-width' && len) return width != null && width <= toPx(len[1], len[2], env.rem);
  if (name === 'min-width' && len) return width != null && width >= toPx(len[1], len[2], env.rem);
  if (name === 'max-height' && len) return env.viewportHeight != null && env.viewportHeight <= toPx(len[1], len[2], env.rem);
  if (name === 'min-height' && len) return env.viewportHeight != null && env.viewportHeight >= toPx(len[1], len[2], env.rem);
  const media = env.media?.[name];
  return media != null && String(media) === value;
}

/**
 * Gilt die At-Praeambel in der Umgebung?
 * @param {string} preamble
 * @param {CssEnv} env
 * @returns {boolean}
 */
function atHolds(preamble, env) {
  let m = /^@container\s+(?:([a-zA-Z][\w-]*)\s+)?(.+)$/.exec(preamble);
  if (m) {
    const width = env.containers?.[m[1] ?? '*'];
    const query = m[2];
    // `a or b` gilt, wenn eine Seite gilt; CSS verbietet and/or ohne Klammern
    // in einer Ebene, darum genuegt das flache Teilen. Eine geklammerte
    // Mischung (`(a) or ((b) and (c))`) liest es nicht: lieber laut scheitern
    // als still false.
    return splitTop(query, ',').every((q) => q.split(/\s+or\s+/).some((alt) => alt.split(/\s+and\s+/).every((f) => {
      if (/[()]/.test(f.trim().slice(1, -1))) throw new Error(`css-cascade: nicht unterstuetzte @container-Bedingung: ${query}`);
      return featureHolds(f, width, env);
    })));
  }
  m = /^@media\s+(.+)$/.exec(preamble);
  if (m) {
    return splitTop(m[1], ',').some((q) => q.split(/\s+and\s+/).every((f) => {
      const t = f.trim();
      if (t === 'all') return true;
      if (t === 'screen' || t === 'print') return (t === 'print') === Boolean(env.print);
      return featureHolds(t, env.viewport, env);
    }));
  }
  m = /^@supports\s+(.+)$/.exec(preamble);
  if (m) {
    const knows = env.supports;
    if (typeof knows !== 'function') return knows !== false;
    return m[1].split(/\s+or\s+/).some((alt) => alt.split(/\s+and\s+/).every((term) => {
      const not = /^not\s+(.+)$/.exec(term.trim());
      return not ? !knows(not[1]) : knows(term.trim());
    }));
  }
  return false;
}

/**
 * Fragt die At-Praeambel nach einem Container, zu dem `env.containers` nichts sagt?
 * `null` ist eine Antwort: diesen Container gibt es hier nicht.
 * @param {string} preamble
 * @param {CssEnv} env
 */
function asksUnknownContainer(preamble, env) {
  const m = /^@container\s+(?:([a-zA-Z][\w-]*)\s+)?\(/.exec(preamble);
  return m != null && env.containers?.[m[1] ?? '*'] === undefined;
}

/**
 * Die gewinnende Deklaration. Gewaenne eine Regel, deren Container der Aufrufer nicht
 * genannt hat, gibt es keine Antwort: das Element saehe je nach Breite anders aus.
 * @param {Map<string, CssDecl>} decls
 * @param {string} prop
 */
function winner(decls, prop) {
  const decl = decls.get(prop);
  if (decl?.open) {
    throw new Error(`css-cascade: ${prop} haengt an "${decl.open}", und env.containers nennt diesen Container nicht (eine Breite in px, oder null, wenn es ihn hier nicht gibt)`);
  }
  return decl;
}

// --------------------------------------------------------------------------
// Schichten
// --------------------------------------------------------------------------

/** @type {string[] | null} */
let layerCache = null;
/** Die Schichten in der Reihenfolge, die tokens.css fuer die App festlegt. */
function layerOrder() {
  if (!layerCache) {
    const statement = /@layer\s+([^;{]+);/.exec(stripComments(read('../public/styles/tokens.css')));
    if (!statement) throw new Error('css-cascade: tokens.css nennt keine @layer-Reihenfolge');
    layerCache = splitTop(statement[1]);
  }
  return layerCache;
}

/**
 * Rang einer Schicht je Ebene ihres Namens (`a.b` -> Rang von a, Rang von b). Am Ende steht
 * Infinity: was direkt in einer Schicht steht, schlaegt ihre Unterschichten, und was in
 * keiner steht, schlaegt alle. `names` waechst um jede Schicht, die zum ersten Mal vorkommt.
 * @param {string} layer
 * @param {string[]} names
 * @returns {number[]}
 */
function layerRank(layer, names) {
  const parts = layer ? layer.split('.') : [];
  return [...parts.map((_, i) => {
    const name = parts.slice(0, i + 1).join('.');
    if (!names.includes(name)) names.push(name);
    return names.indexOf(name);
  }), Infinity];
}

/** @param {number[]} x @param {number[]} y */
function compareRank(x, y) {
  const i = x.findIndex((rank, at) => rank !== y[at]);
  return i < 0 ? 0 : x[i] < y[i] ? -1 : 1;
}

// --------------------------------------------------------------------------
// Die Kaskade
// --------------------------------------------------------------------------

/** @param {string} rel */
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

/**
 * Die `@import` am Kopf eines Blatts, die der Browser gelten laesst: nur vor
 * jeder anderen Regel, hoechstens nach @charset und @layer-Anweisungen (CSS
 * Cascade 5). Ein `@import` weiter unten ignoriert er still.
 * @param {string} css
 * @returns {string[]} Pfade relativ zu test/
 */
function headImports(css) {
  let rest = css.replace(/\/\*[\s\S]*?\*\//g, '').trimStart();
  /** @type {string[]} */
  const out = [];
  for (;;) {
    const statement = rest.match(/^@(charset|layer|import)\b[^;{]*;/);
    if (!statement) break;
    const target = statement[1] === 'import' && statement[0].match(/@import\s+(?:url\(\s*)?["']?\/styles\/([^"')\s]+)["']?/);
    if (target) out.push(`../public/styles/${target[1]}`);
    rest = rest.slice(statement[0].length).trimStart();
  }
  return out;
}

/** @type {Map<string, string> | null} */
let tokenCache = null;
/** Die Custom Properties der Basisebene von tokens.css (`:root` ohne At-Bedingung). */
export function rootTokens() {
  if (tokenCache) return tokenCache;
  /** @type {Map<string, string>} */
  const tokens = new Map();
  for (const rule of eachRule(read('../public/styles/tokens.css'))) {
    if (rule.at.length || !splitTop(rule.selector).includes(':root')) continue;
    for (const { prop, value } of declarations(rule.body)) if (prop.startsWith('--')) tokens.set(prop, value);
  }
  tokenCache = tokens;
  return tokens;
}

/**
 * Ein Stylesheet als Kaskade, samt seiner @import-Kette.
 * @param {string} rel Pfad relativ zu test/
 * @param {string} [cssText] statt der Datei dieser Text (Selbstprobe der Kaskade an einem Fixture)
 */
export function stylesheet(rel, cssText) {
  /** @type {string[]} */
  const imports = [];
  /** @param {string} path @param {string} [text] @returns {Array<{ selector: string, body: string, at: string[], layer: string }>} */
  const rulesOf = (path, text) => {
    const css = text ?? read(path);
    const head = headImports(css);
    imports.push(...head.map((p) => p.replace('../public/styles/', '')));
    return [...head.flatMap((p) => rulesOf(p)), ...eachRule(css)];
  };
  const layers = [...layerOrder()];
  const rules = rulesOf(rel, cssText).map((rule, order) => {
    const selectors = splitTop(rule.selector);
    return { ...rule, order, rank: layerRank(rule.layer, layers), decls: declarations(rule.body).flatMap(expand), selectors };
  });
  /** @type {WeakMap<object, Map<string, Map<string, CssDecl>>>} */
  const memo = new WeakMap();
  /** @type {Map<string, { rule: typeof rules[0], open: string | undefined }[]>} */
  const standing = new Map();
  /**
   * Die Regeln, deren At-Praeambeln in der Umgebung gelten. Das haengt an ihr allein, nicht am Element:
   * einmal je Umgebung gefragt (die Frage je Element und Regel war drei Viertel der Laufzeit).
   * @param {CssEnv} env @param {string} place die Umgebung als Schluessel
   */
  function rulesAt(env, place) {
    let found = standing.get(place);
    if (!found) {
      found = rules.filter((rule) => rule.at.every((preamble) => asksUnknownContainer(preamble, env) || atHolds(preamble, env)))
        .map((rule) => ({ rule, open: rule.at.find((preamble) => asksUnknownContainer(preamble, env)) }));
      standing.set(place, found);
    }
    return found;
  }

  /**
   * Die gewinnenden Deklarationen eines Elements (oder seines Pseudo-Elements): prop -> Deklaration.
   * @param {CssNode} el
   * @param {CssEnv} env
   * @param {CssState | undefined} state
   * @param {string} [pseudo]
   * @returns {Map<string, CssDecl>}
   */
  function cascaded(el, env, state, pseudo = '') {
    // Die Regelzahl gehoert dazu: manche Suite streicht oder ergaenzt `rules` nach dem Lesen.
    const place = `${rules.length}|${idOf(env.supports)}|${JSON.stringify(env)}`;
    const key = state && !(/** @type {any} */ (state).snapshot) ? null : `${pseudo}|${idOf(state)}|${place}`;
    const known = key == null ? undefined : memo.get(el)?.get(key);
    if (known) return known;
    const tail = new RegExp(`::?${pseudo}$`);
    /** @type {(CssDecl & { rank: number[], spec: number, order: number })[]} */
    const hits = [];
    for (const { rule, open } of rulesAt(env, place)) {
      const matched = rule.selectors.filter((s) => (pseudo
        ? tail.test(s) && matchesComplex(s.replace(tail, '') || '*', el, state)
        : matchesComplex(s, el, state)));
      if (!matched.length) continue;
      const spec = Math.max(...matched.map(specificity));
      for (const decl of rule.decls) hits.push({ ...decl, rank: rule.rank, spec, order: rule.order, ...(open && { open }) });
    }
    // Inline-Stil: schlaegt jede Regel, auch ihr `!important` mit seinem.
    if (!pseudo) for (const decl of declarations(el.attrs?.get('style') ?? '').flatMap(expand)) hits.push({ ...decl, rank: INLINE, spec: 0, order: Infinity });
    // `!important` dreht die Schichten um, nur der Inline-Stil bleibt vorn.
    const byLayer = (/** @type {typeof hits[0]} */ x, /** @type {typeof hits[0]} */ y) => {
      if (x.rank === INLINE || y.rank === INLINE) return Number(x.rank === INLINE) - Number(y.rank === INLINE);
      return x.important ? compareRank(y.rank, x.rank) : compareRank(x.rank, y.rank);
    };
    hits.sort((x, y) => (Number(x.important) - Number(y.important)) || byLayer(x, y) || (x.spec - y.spec) || (x.order - y.order));
    /** @type {Map<string, CssDecl>} */
    const out = new Map();
    for (const prop of new Set(hits.map((hit) => hit.prop))) {
      let left = hits.filter((hit) => hit.prop === prop);
      // `revert-layer`: die ganze Schicht tritt fuer diese Eigenschaft zurueck.
      while (left.at(-1)?.value === 'revert-layer') {
        const top = left[left.length - 1];
        left = left.filter((hit) => compareRank(hit.rank, top.rank) !== 0);
      }
      const won = left.at(-1);
      if (won) out.set(prop, won);
    }
    if (key != null) {
      const byKey = memo.get(el) ?? new Map();
      byKey.set(key, out);
      memo.set(el, byKey);
    }
    return out;
  }

  /**
   * Der Wert einer Custom Property am Element - geerbt bis zu tokens.css.
   * @param {CssNode | null} el
   * @param {string} name
   * @param {CssEnv} env
   * @param {CssState | undefined} state
   * @param {string} [pseudo]
   * @returns {{ value: string, from: CssNode | null, pseudo?: string } | null} `pseudo`: der Wert steht am Pseudo-Element selbst, seine `var()` rechnen dort
   */
  function customProperty(el, name, env, state, pseudo = '') {
    if (el && pseudo) {
      const own = winner(cascaded(el, env, state, pseudo), name);
      if (own) return { value: own.value, from: el, pseudo };
    }
    for (let node = el; node && node.tag !== '#root'; node = node.parentElement) {
      const own = winner(cascaded(node, env, state), name);
      if (own) return { value: own.value, from: node };
    }
    const token = rootTokens().get(name);
    return token == null ? null : { value: token, from: null };
  }

  /**
   * Setzt `var()` ein, solange es etwas einzusetzen gibt; Unbekanntes bleibt `var(--x)`.
   * @param {string} value
   * @param {CssNode | null} el
   * @param {CssEnv} env
   * @param {CssState | undefined} state
   * @param {number} [depth]
   * @param {string} [pseudo] das Pseudo-Element, dessen Wert gefragt ist: seine eigenen Custom Properties gehen vor
   * @returns {string}
   */
  function resolveVars(value, el, env, state, depth = 0, pseudo = '') {
    if (depth > 20) return value;
    let out = '';
    let i = 0;
    while (i < value.length) {
      const at = value.indexOf('var(', i);
      if (at < 0) { out += value.slice(i); break; }
      out += value.slice(i, at);
      let depthP = 0;
      let end = at + 3;
      for (; end < value.length; end += 1) {
        if (value[end] === '(') depthP += 1;
        else if (value[end] === ')') { depthP -= 1; if (depthP === 0) break; }
      }
      const inner = value.slice(at + 4, end);
      const [name, ...rest] = splitTop(inner);
      const fallback = rest.length ? inner.slice(inner.indexOf(',') + 1).trim() : null;
      const token = rootTokens().get(name);
      const found = el ? customProperty(el, name, env, state, pseudo) : (token == null ? null : { value: token, from: null });
      // Eine Custom Property, in der ein `var()` ohne Ersatz offen bleibt, ist im Browser ungueltig: dann gilt der Rueckfall.
      const inserted = found && resolveVars(found.value, found.from, env, state, depth + 1, found.pseudo);
      if (inserted != null && !(fallback != null && inserted.includes('var(--'))) out += inserted;
      else if (fallback != null) out += resolveVars(fallback, el, env, state, depth + 1, pseudo);
      else out += `var(${name})`;
      i = end + 1;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  return {
    rules,
    /** Die Blaetter, die dieses Blatt per `@import` am Kopf einbindet (Dateinamen, Kette in Reihenfolge). */
    imports,
    /**
     * Der Wert, den `prop` am Element (oder an seinem `::before`/`::after`) hat,
     * mit eingesetzten Custom Properties; eine Langform auch aus ihrer Kurzform.
     * @param {CssNode} el ein Knoten aus parseHtml()
     * @param {string} prop
     * @param {CssQuery} [opts]
     * @returns {string | null}
     */
    value(el, prop, { env = {}, state, pseudo } = {}) {
      if (prop.startsWith('--')) {
        const custom = customProperty(el, prop, env, state, pseudo);
        return custom == null ? null : resolveVars(custom.value, el, env, state, 0, custom.pseudo);
      }
      const decl = winner(cascaded(el, env, state, pseudo), prop);
      if (!decl) return null;
      const value = resolveVars(decl.value, el, env, state, 0, pseudo);
      return decl.short ? /** @type {Record<string, (v: string) => string>} */ (longhandsOf(decl.short))[prop](value) : value;
    },
    /**
     * Setzt Custom Properties eines freien Werts ein (gegen das Element oder nur tokens.css).
     * @param {string} value
     * @param {CssNode | null} [el]
     * @param {CssQuery} [opts]
     * @returns {string}
     */
    resolve(value, el = null, { env = {}, state } = {}) {
      return resolveVars(value, el, env, state);
    },
  };
}

/** @type {Map<string, ReturnType<typeof stylesheet>>} */
const SHEETS = new Map();

/**
 * Ein Zustand, der `:has()` am gezeichneten Baum beantwortet, statt es dem
 * Aufrufer zu ueberlassen: das Argument ist eine Liste relativer Selektoren aus
 * EINEM Schritt (`+ x`, `~ x`, `> x`, `x` fuer einen Nachfahren); fuer jedes
 * davon wird gesucht, ob ein Element in dieser Lage es trifft. Ein mehrstufiger
 * relativer Selektor (`> a > b`) gilt als nicht getroffen. Jede andere
 * Pseudoklasse beantwortet `more` (eine Map wie sonst), sonst nicht getroffen.
 * Opt-in, weil eine Suite damit Regeln trifft, die vorher stumm fehlten.
 * @param {Map<CssNode, Set<string>>} [more]
 * @returns {(el: CssNode, name: string, arg?: string) => boolean}
 */
export function hasState(more) {
  /** @type {(el: CssNode, name: string, arg?: string) => boolean} */
  const state = (el, name, arg) => {
    if (name !== 'has') return Boolean(more?.get(el)?.has(name));
    return splitTop(arg ?? '').some((raw) => {
      const rel = raw.trim();
      const m = /^([+~>])\s*(.*)$/s.exec(rel);
      const [comb, target] = m ? [m[1], m[2]] : [' ', rel];
      if (/[\s>+~]/.test(target.replace(/\([^)]*\)|\[[^\]]*\]/g, ''))) return false;
      const sibs = el.parentElement ? el.parentElement.children : [];
      const at = sibs.indexOf(el);
      const candidates = comb === '+' ? sibs.slice(at + 1, at + 2)
        : comb === '~' ? sibs.slice(at + 1)
          : comb === '>' ? el.children : [...el.descendants()];
      return candidates.some((c) => matchesComplex(target, c, state));
    });
  };
  return state;
}

/**
 * Ein Blatt unter public/styles/ als Kaskade, einmal je Lauf gelesen.
 * @param {string} file etwa `dashboard.css`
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
 * Ein Token aus tokens.css, aufgeloest.
 * @param {string} name
 * @returns {string}
 */
export function token(name) {
  return sheet('tokens.css').resolve(`var(${name})`);
}

/**
 * Das erste Element in `markup` (Markup oder schon ein Baum), das `selector`
 * trifft - Pflicht: sonst prueft der Fall Luft.
 * @param {string | CssNode} markup
 * @param {string} selector
 * @returns {CssNode}
 */
export function elementOf(markup, selector) {
  const [el] = select(typeof markup === 'string' ? parseHtml(markup) : markup, selector);
  assert.ok(el, `Reichweite: ${selector} steht im Markup`);
  return el;
}

const MEDIA = { 'prefers-reduced-motion': 'no-preference', 'prefers-color-scheme': 'light' };
/** Das Telefon: 390 x 844, Finger. @type {CssEnv & { viewport: number, media: Record<string, string> }} */
export const PHONE = { viewport: 390, viewportHeight: 844, media: { ...MEDIA, pointer: 'coarse', hover: 'none' } };
/** Der Desktop: 1280 x 800, Maus. @type {CssEnv & { viewport: number, media: Record<string, string> }} */
export const DESKTOP = { viewport: 1280, viewportHeight: 800, media: { ...MEDIA, pointer: 'fine', hover: 'hover' } };

/**
 * Ein Fenster wie `base`, mit anderer Breite oder anderem Zeiger.
 * @param {typeof PHONE} base
 * @param {{ width?: number, pointer?: string, hover?: string }} [change]
 * @returns {typeof PHONE}
 */
export const at = (base, { width = base.viewport, pointer = base.media.pointer, hover = base.media.hover } = {}) => ({
  ...base, viewport: width, media: { ...base.media, pointer, hover },
});

// --------------------------------------------------------------------------
// Laengen ausrechnen
// --------------------------------------------------------------------------

/**
 * Rechnet einen aufgeloesten Laengenausdruck in px aus (calc, clamp, min, max,
 * round(down, a, b), Zahlen mit px/rem/%). `percent` ist die Basis fuer `%`,
 * `cqi` die Breite des Containers, `vw` die des Fensters in px. Wirft bei allem,
 * was keine Laenge ist - ein Test soll dann rot werden, nicht still raten.
 * @param {string | null | undefined} expr
 * @param {{ percent?: number | null, cqi?: number | null, vw?: number | null }} [opts]
 * @returns {number}
 */
export function px(expr, { percent = null, cqi = null, vw = null } = {}) {
  const src = String(expr).trim();
  let i = 0;
  const ws = () => { while (/\s/.test(src[i] ?? '')) i += 1; };
  /** @type {(why: string) => never} */
  const fail = (why) => { throw new Error(`px(${src}): ${why} bei ${i}`); };
  /** @returns {number} */
  function primary() {
    ws();
    const fn = /^(?:(calc|clamp|min|max)\(|round\(\s*down\s*,)/.exec(src.slice(i));
    if (fn) {
      i += fn[0].length;
      /** @type {number[]} */
      const args = [sum()];
      ws();
      while (src[i] === ',') { i += 1; args.push(sum()); ws(); }
      if (src[i] !== ')') fail('erwartet )');
      i += 1;
      if (!fn[1] && args.length !== 2) fail('round() mit genau zwei Werten');
      if (!fn[1]) return Math.floor(args[0] / args[1]) * args[1];
      if (fn[1] === 'calc') return args[0];
      if (fn[1] === 'min') return Math.min(...args);
      if (fn[1] === 'max') return Math.max(...args);
      return Math.max(args[0], Math.min(args[1], args[2]));
    }
    if (src[i] === '(') { i += 1; const v = sum(); ws(); if (src[i] !== ')') fail('erwartet )'); i += 1; return v; }
    const num = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|%|cqi|vw)?/.exec(src.slice(i));
    if (!num) return fail('keine Zahl');
    i += num[0].length;
    const n = Number(num[1]);
    if (num[2] === 'rem') return n * REM;
    if (num[2] === '%') { if (percent == null) return fail('% ohne Basis'); return (n / 100) * percent; }
    if (num[2] === 'cqi' || num[2] === 'vw') {
      const base = num[2] === 'cqi' ? cqi : vw;
      return base == null ? fail(`${num[2]} ohne Basis`) : (n / 100) * base;
    }
    return n;
  }
  /** @returns {number} */
  function product() {
    let v = primary();
    for (;;) {
      ws();
      if (src[i] === '*') { i += 1; v *= primary(); } else if (src[i] === '/') { i += 1; v /= primary(); } else return v;
    }
  }
  /** @returns {number} */
  function sum() {
    let v = product();
    for (;;) {
      ws();
      if (src[i] === '+' && /\s/.test(src[i + 1] ?? '')) { i += 1; v += product(); } else if (src[i] === '-' && /\s/.test(src[i + 1] ?? '')) { i += 1; v -= product(); } else return v;
    }
  }
  const v = sum();
  ws();
  if (i < src.length) fail('Rest');
  return v;
}
