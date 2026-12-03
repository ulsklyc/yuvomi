/**
 * Modul: Test-Infrastruktur - eine kleine Kaskade fuer die Uebersicht.
 * Zweck: test-dashboard-today.js fragt das Stylesheet nicht mehr, WIE eine
 *        Regel geschrieben ist, sondern WAS an einem gezeichneten Element
 *        gilt: das Markup kommt aus den echten Renderern, die Regeln aus
 *        `eachRule()` (test/css-rules.js), und hier wird ausgerechnet, welche
 *        Deklaration gewinnt (Bedingung der At-Regel, Spezifitaet,
 *        Reihenfolge, `!important`), welche Custom Property das Element erbt
 *        und was `var()`, `calc()` und `clamp()` daraus machen - bis zum
 *        Token in tokens.css.
 *
 * WAS ER NICHT IST: kein Browser. Er kennt Klassen, Tags, ids, Attribute,
 * die vier Kombinatoren, `:first-child`, `:last-child` und `:not()` mit
 * einfachem Argument; jede andere Pseudoklasse (`:hover`, `:focus-visible`,
 * `:has()`) trifft nur, wenn der Aufrufer sie als Zustand nennt (`state`).
 * At-Bedingungen rechnet er gegen eine Umgebung (`env`): Fensterbreite,
 * Breite eines benannten Containers, Medienmerkmale. Eine Bedingung, die er
 * nicht beantworten kann, gilt als nicht erfuellt. Wo ein Befund an Layout
 * haengt (Hoehen, Umbrueche), misst die Sichtpruefung, nicht er.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Uebersichts-Suiten (C3).
 */

import { readFileSync } from 'node:fs';
import { eachRule } from './css-rules.js';

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const REM = 16;

/** @typedef {{ tag: string, attrs: Map<string, string>, classes: Set<string>, parent: CssNode | null, children: CssNode[] }} CssNode */
/** @typedef {Map<CssNode, Set<string>>} CssState Pseudoklassen je Element (`focus-visible`, `hover`) */
/** @typedef {{ viewport?: number, viewportHeight?: number, containers?: Record<string, number>, media?: Record<string, string>, supports?: boolean }} CssEnv */
/** @typedef {{ prop: string, value: string, important: boolean }} CssDecl */
/** @typedef {{ combinator: string, compound: string }} CssStep */
/** @typedef {{ type: string, name: string, op?: string, value?: string, arg?: string }} CssPart */

/**
 * Teilt an `sep` auf der obersten Klammerebene, ausserhalb von Strings.
 * @param {unknown} text
 * @param {string} [sep]
 * @returns {string[]}
 */
export function splitTop(text, sep = ',') {
  const parts = [''];
  let depth = 0;
  let quote = '';
  for (const ch of String(text)) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '(' || ch === '[') {
      depth += 1;
    } else if (ch === ')' || ch === ']') {
      depth -= 1;
    } else if (ch === sep && depth === 0) {
      parts.push('');
      continue;
    }
    parts[parts.length - 1] += ch;
  }
  return parts.map((p) => p.trim()).filter((p) => p !== '');
}

/**
 * Deklarationen eines Rumpfs, in Reihenfolge.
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
// Markup -> Baum
// --------------------------------------------------------------------------

/** @param {string} text */
function decodeEntities(text) {
  return text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * Ein Baum aus dem Markup eines Renderers; die Wurzel ist ein Dokument-Knoten.
 * Wer Klassen oder Attribute nachtraegt (was ein Skript zur Laufzeit setzt),
 * tut das VOR der ersten Frage an die Kaskade: sie merkt sich ihre Antworten
 * je Element.
 * @param {string} html
 * @returns {CssNode}
 */
export function parseHtml(html) {
  /** @type {CssNode} */
  const root = { tag: '#root', attrs: new Map(), classes: new Set(), parent: null, children: [] };
  /** @type {CssNode} */
  let current = root;
  const tagRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  for (const m of String(html).matchAll(tagRe)) {
    if (!m[2]) continue;
    const [, closing, rawTag, rawAttrs, selfClosing] = m;
    const tag = rawTag.toLowerCase();
    if (closing) {
      /** @type {CssNode | null} */
      let node = current;
      while (node && node.tag !== tag) node = node.parent;
      if (node?.parent) current = node.parent;
      continue;
    }
    const attrs = new Map();
    for (const a of rawAttrs.matchAll(/([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
      attrs.set(a[1].toLowerCase(), decodeEntities(a[2] ?? a[3] ?? a[4] ?? ''));
    }
    /** @type {CssNode} */
    const el = { tag, attrs, classes: new Set((attrs.get('class') ?? '').split(/\s+/).filter(Boolean)), parent: current, children: [] };
    current.children.push(el);
    if (!selfClosing && !VOID_TAGS.has(tag)) current = el;
  }
  return root;
}

// --------------------------------------------------------------------------
// Selektoren
// --------------------------------------------------------------------------

/** Zerlegt einen komplexen Selektor in Verbindungen `[{ combinator, compound }]` von links. */
/** @type {Map<string, CssStep[]>} */
const complexCache = new Map();
/**
 * @param {string} selector
 * @returns {CssStep[]}
 */
function parseComplex(selector) {
  const cached = complexCache.get(selector);
  if (cached) return cached;
  /** @type {CssStep[]} */
  const steps = [];
  let combinator = ' ';
  let buf = '';
  let depth = 0;
  const flush = () => {
    if (buf.trim()) steps.push({ combinator, compound: buf.trim() });
    buf = '';
  };
  for (const ch of selector.trim()) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (depth === 0 && (ch === '>' || ch === '+' || ch === '~')) {
      flush();
      combinator = ch;
      continue;
    }
    if (depth === 0 && /\s/.test(ch)) {
      if (buf.trim()) {
        flush();
        combinator = ' ';
      }
      continue;
    }
    buf += ch;
  }
  flush();
  complexCache.set(selector, steps);
  return steps;
}

/** Einfache Selektoren eines Compounds: Tag, .klasse, #id, [attr], :pseudo(...). */
/** @type {Map<string, CssPart[]>} */
const compoundCache = new Map();
/**
 * @param {string} compound
 * @returns {CssPart[]}
 */
function parseCompound(compound) {
  const cached = compoundCache.get(compound);
  if (cached) return cached;
  /** @type {CssPart[]} */
  const parts = [];
  const re = /(\*|[a-zA-Z][\w-]*)|\.((?:\\.|[\w-])+)|#([\w-]+)|\[([^\]=~|^$*\s]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]|::?([\w-]+)(?:\(((?:[^()]|\([^()]*\))*)\))?/g;
  for (const m of compound.matchAll(re)) {
    if (m[1]) parts.push({ type: 'tag', name: m[1].toLowerCase() });
    else if (m[2]) parts.push({ type: 'class', name: m[2].replace(/\\(.)/g, '$1') });
    else if (m[3]) parts.push({ type: 'id', name: m[3] });
    else if (m[4]) parts.push({ type: 'attr', name: m[4].toLowerCase(), op: m[5], value: m[6] ?? m[7] ?? m[8] });
    else if (m[9]) parts.push({ type: compound.includes(`::${m[9]}`) ? 'element' : 'pseudo', name: m[9].toLowerCase(), arg: m[10] });
  }
  compoundCache.set(compound, parts);
  return parts;
}

/** @param {CssNode} el */
const siblingsOf = (el) => (el.parent ? el.parent.children : [el]);

/**
 * @param {CssPart} part
 * @param {CssNode} el
 * @param {CssState} [state]
 * @returns {boolean}
 */
function matchesSimple(part, el, state) {
  switch (part.type) {
    case 'tag': return part.name === '*' || el.tag === part.name;
    case 'class': return el.classes.has(part.name);
    case 'id': return el.attrs.get('id') === part.name;
    case 'attr': {
      if (!el.attrs.has(part.name)) return false;
      const v = el.attrs.get(part.name) ?? '';
      if (!part.op) return true;
      if (part.op === '=') return v === part.value;
      if (part.op === '~=') return v.split(/\s+/).includes(part.value ?? '');
      if (part.op === '^=') return v.startsWith(part.value ?? '');
      if (part.op === '$=') return v.endsWith(part.value ?? '');
      if (part.op === '*=') return v.includes(part.value ?? '');
      if (part.op === '|=') return v === part.value || v.startsWith(`${part.value}-`);
      return false;
    }
    case 'element': return false; // ::before und Co. sind kein Element des Baums
    case 'pseudo': {
      if (part.name === 'first-child') return siblingsOf(el)[0] === el;
      if (part.name === 'last-child') return siblingsOf(el).at(-1) === el;
      if (part.name === 'not') return !splitTop(part.arg ?? '').some((s) => matchesComplex(s, el, state));
      if (part.name === 'is' || part.name === 'where') return splitTop(part.arg ?? '').some((s) => matchesComplex(s, el, state));
      return Boolean(state?.get(el)?.has(part.name));
    }
    default: return false;
  }
}

/**
 * @param {string} compound
 * @param {CssNode} el
 * @param {CssState} [state]
 */
const matchesCompound = (compound, el, state) => el.tag !== '#root' && parseCompound(compound).every((part) => matchesSimple(part, el, state));

/**
 * Trifft der komplexe Selektor `selector` das Element? (von rechts nach links)
 * @param {string} selector
 * @param {CssNode} el
 * @param {CssState} [state]
 * @returns {boolean}
 */
export function matchesComplex(selector, el, state) {
  const steps = parseComplex(selector);
  /** @type {(index: number, node: CssNode) => boolean} */
  const walk = (index, node) => {
    if (!matchesCompound(steps[index].compound, node, state)) return false;
    if (index === 0) return true;
    const { combinator } = steps[index];
    if (combinator === '>') return node.parent != null && walk(index - 1, node.parent);
    if (combinator === ' ') {
      for (let up = node.parent; up; up = up.parent) if (walk(index - 1, up)) return true;
      return false;
    }
    const sibs = siblingsOf(node);
    const at = sibs.indexOf(node);
    if (combinator === '+') return at > 0 && walk(index - 1, sibs[at - 1]);
    for (let i = at - 1; i >= 0; i -= 1) if (walk(index - 1, sibs[i])) return true;
    return false;
  };
  return steps.length > 0 && walk(steps.length - 1, el);
}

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
 * Alle Elemente unter `root`, die `selector` trifft, in Dokumentreihenfolge.
 * @param {CssNode} root
 * @param {string} selector
 * @param {CssState} [state]
 * @returns {CssNode[]}
 */
export function select(root, selector, state) {
  /** @type {CssNode[]} */
  const out = [];
  /** @param {CssNode} node */
  const visit = (node) => {
    for (const child of node.children) {
      if (splitTop(selector).some((s) => matchesComplex(s, child, state))) out.push(child);
      visit(child);
    }
  };
  visit(root);
  return out;
}

// --------------------------------------------------------------------------
// At-Bedingungen
// --------------------------------------------------------------------------

/**
 * @param {string} amount
 * @param {string | undefined} unit
 */
function toPx(amount, unit) {
  const n = Number(amount);
  return unit === 'rem' || unit === 'em' ? n * REM : n;
}

/**
 * @param {string} feature
 * @param {number | undefined} width
 * @param {CssEnv} env
 * @returns {boolean}
 */
function featureHolds(feature, width, env) {
  const m = /^\(\s*([\w-]+)\s*(?::\s*([^)]+))?\)$/.exec(feature.trim());
  if (!m) return false;
  const [, name, raw] = m;
  const value = raw?.trim();
  const len = value && /^(-?[\d.]+)(px|rem|em)?$/.exec(value);
  if (name === 'max-width' && len) return width != null && width <= toPx(len[1], len[2]);
  if (name === 'min-width' && len) return width != null && width >= toPx(len[1], len[2]);
  if (name === 'max-height' && len) return env.viewportHeight != null && env.viewportHeight <= toPx(len[1], len[2]);
  if (name === 'min-height' && len) return env.viewportHeight != null && env.viewportHeight >= toPx(len[1], len[2]);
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
    return splitTop(m[2], ',').every((q) => q.split(/\s+and\s+/).every((f) => featureHolds(f, width, env)));
  }
  m = /^@media\s+(.+)$/.exec(preamble);
  if (m) {
    return splitTop(m[1], ',').some((q) => q.split(/\s+and\s+/).every((f) => {
      const t = f.trim();
      if (t === 'screen' || t === 'all') return true;
      return featureHolds(t, env.viewport, env);
    }));
  }
  if (/^@supports\b/.test(preamble)) return env.supports !== false;
  return false;
}

// --------------------------------------------------------------------------
// Die Kaskade
// --------------------------------------------------------------------------

/** @param {string} rel */
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

/**
 * `margin` und `padding` samt ihren logischen Kurzformen zusaetzlich als
 * Langformen (horizontal-tb, ltr): wer `padding-inline-start` fragt, bekommt,
 * was zuletzt gewann - auch wenn das eine Kurzform war.
 */
/**
 * @param {CssDecl} decl
 * @returns {CssDecl[]}
 */
function expandBox(decl) {
  const m = /^(margin|padding)(?:-(inline|block|top|right|bottom|left))?$/.exec(decl.prop);
  if (!m) return [decl];
  const [, box, side] = m;
  const parts = splitTop(decl.value, ' ');
  /** @type {(name: string, value: string) => CssDecl} */
  const long = (name, value) => ({ ...decl, prop: `${box}-${name}`, value });
  if (!side) {
    const [t, r = t, b = t, l = r] = parts;
    return [decl, long('block-start', t), long('inline-end', r), long('block-end', b), long('inline-start', l)];
  }
  if (side === 'inline' || side === 'block') {
    const [start, end = start] = parts;
    return [decl, long(`${side}-start`, start), long(`${side}-end`, end)];
  }
  /** @type {Record<string, string>} */
  const sides = { top: 'block-start', bottom: 'block-end', left: 'inline-start', right: 'inline-end' };
  const logical = sides[side];
  return [decl, long(logical, decl.value)];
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
 * Ein Stylesheet als Kaskade.
 * @param {string} rel Pfad relativ zu test/
 */
export function stylesheet(rel) {
  const rules = [...eachRule(read(rel))].map((rule, order) => ({ ...rule, order, decls: declarations(rule.body), selectors: splitTop(rule.selector) }));
  /** @type {WeakMap<object, Map<string, Map<string, string>>>} */
  const memo = new WeakMap();

  /** Die gewinnenden Deklarationen eines Elements: Map prop -> value. */
  /**
   * @param {CssNode} el
   * @param {CssEnv} [env]
   * @param {CssState} [state]
   * @returns {Map<string, string>}
   */
  function cascaded(el, env = {}, state) {
    const key = state ? null : JSON.stringify(env);
    const known = key == null ? undefined : memo.get(el)?.get(key);
    if (known) return known;
    /** @type {(CssDecl & { spec: number, order: number })[]} */
    const hits = [];
    for (const rule of rules) {
      if (!rule.at.every((preamble) => atHolds(preamble, env))) continue;
      const matched = rule.selectors.filter((s) => matchesComplex(s, el, state));
      if (!matched.length) continue;
      const spec = Math.max(...matched.map(specificity));
      for (const decl of rule.decls.flatMap(expandBox)) hits.push({ ...decl, spec, order: rule.order });
    }
    // Inline-Stil: hoechste Spezifitaet unter den normalen Deklarationen.
    for (const decl of declarations(el.attrs?.get('style') ?? '').flatMap(expandBox)) hits.push({ ...decl, spec: 1e9, order: Infinity });
    hits.sort((x, y) => (Number(x.important) - Number(y.important)) || (x.spec - y.spec) || (x.order - y.order));
    const out = new Map();
    for (const hit of hits) out.set(hit.prop, hit.value);
    if (key != null) {
      const byEnv = memo.get(el) ?? new Map();
      byEnv.set(key, out);
      memo.set(el, byEnv);
    }
    return out;
  }

  /** Der Wert einer Custom Property am Element - geerbt bis zu tokens.css. */
  /**
   * @param {CssNode | null} el
   * @param {string} name
   * @param {CssEnv} env
   * @param {CssState} [state]
   * @returns {{ value: string, from: CssNode | null } | null}
   */
  function customProperty(el, name, env, state) {
    for (let node = el; node && node.tag !== '#root'; node = node.parent) {
      const own = cascaded(node, env, state).get(name);
      if (own != null) return { value: own, from: node };
    }
    const token = rootTokens().get(name);
    return token == null ? null : { value: token, from: null };
  }

  /** Setzt `var()` ein, solange es etwas einzusetzen gibt; Unbekanntes bleibt `var(--x)`. */
  /**
   * @param {string} value
   * @param {CssNode | null} el
   * @param {CssEnv} env
   * @param {CssState} [state]
   * @param {number} [depth]
   * @returns {string}
   */
  function resolveVars(value, el, env, state, depth = 0) {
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
      const found = el ? customProperty(el, name, env, state) : (token == null ? null : { value: token, from: null });
      if (found) out += resolveVars(found.value, found.from, env, state, depth + 1);
      else if (fallback != null) out += resolveVars(fallback, el, env, state, depth + 1);
      else out += `var(${name})`;
      i = end + 1;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  return {
    rules,
    /**
     * Der Wert, den `prop` am Element hat, mit eingesetzten Custom Properties.
     * @param {CssNode} el ein Knoten aus parseHtml()
     * @param {string} prop
     * @param {{ env?: CssEnv, state?: CssState }} [opts]
     * @returns {string | null}
     */
    value(el, prop, { env = {}, state } = {}) {
      const raw = prop.startsWith('--') ? customProperty(el, prop, env, state)?.value : cascaded(el, env, state).get(prop);
      return raw == null ? null : resolveVars(raw, el, env, state);
    },
    /**
     * Setzt Custom Properties eines freien Werts ein (gegen das Element oder nur tokens.css).
     * @param {string} value
     * @param {CssNode | null} [el]
     * @param {{ env?: CssEnv, state?: CssState }} [opts]
     * @returns {string}
     */
    resolve(value, el = null, { env = {}, state } = {}) {
      return resolveVars(value, el, env, state);
    },
  };
}

// --------------------------------------------------------------------------
// Laengen ausrechnen
// --------------------------------------------------------------------------

/**
 * Rechnet einen aufgeloesten Laengenausdruck in px aus (calc, clamp, min, max,
 * Zahlen mit px/rem/%). `percent` ist die Basis fuer `%`. Wirft bei allem,
 * was keine Laenge ist - ein Test soll dann rot werden, nicht still raten.
 * @param {string | null | undefined} expr
 * @param {{ percent?: number | null }} [opts]
 * @returns {number}
 */
export function px(expr, { percent = null } = {}) {
  const src = String(expr).trim();
  let i = 0;
  const ws = () => { while (/\s/.test(src[i] ?? '')) i += 1; };
  /** @type {(why: string) => never} */
  const fail = (why) => { throw new Error(`px(${src}): ${why} bei ${i}`); };
  /** @returns {number} */
  function primary() {
    ws();
    const fn = /^(calc|clamp|min|max)\(/.exec(src.slice(i));
    if (fn) {
      i += fn[0].length;
      /** @type {number[]} */
      const args = [sum()];
      ws();
      while (src[i] === ',') { i += 1; args.push(sum()); ws(); }
      if (src[i] !== ')') fail('erwartet )');
      i += 1;
      if (fn[1] === 'calc') return args[0];
      if (fn[1] === 'min') return Math.min(...args);
      if (fn[1] === 'max') return Math.max(...args);
      return Math.max(args[0], Math.min(args[1], args[2]));
    }
    if (src[i] === '(') { i += 1; const v = sum(); ws(); if (src[i] !== ')') fail('erwartet )'); i += 1; return v; }
    const num = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|%)?/.exec(src.slice(i));
    if (!num) return fail('keine Zahl');
    i += num[0].length;
    const n = Number(num[1]);
    if (num[2] === 'rem') return n * REM;
    if (num[2] === '%') { if (percent == null) return fail('% ohne Basis'); return (n / 100) * percent; }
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
