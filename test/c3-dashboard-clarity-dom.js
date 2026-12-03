/**
 * Testhelfer: ein Baum-DOM fuer den Neuaufbau der Uebersicht
 * (test:dashboard-clarity).
 *
 * WARUM: `rebuildDashboard()` (pages/dashboard/session/draw.ts) erfasst den
 * Fokus und die Kachel-Lagen VOR dem Zeichnen und spielt sie DANACH zurueck.
 * Ob das in dieser Reihenfolge geschieht, war bisher nur am Quelltext lesbar
 * (Position von `captureRebuildFocus` vor `setHtml`). Dieser Helfer baut aus
 * dem Markup, das die Seite schreibt, einen echten Baum: wer gezeichnet wird,
 * ersetzt die alten Knoten, ein fokussiertes Element, das dabei geht, laesst
 * den Fokus auf <body> fallen - wie im Browser. Damit wird die Reihenfolge
 * messbar: erfasst die Seite den Fokus erst nach dem Zeichnen, ist er weg.
 *
 * Bewusst klein: Selektoren aus Tag, #id, .klasse, [attr], [attr="wert"],
 * :not(...) und :is(...) mit Nachfahren- und Kind-Kombinator. Ein anderer
 * Pseudo-Selektor wirft, statt still nichts zu treffen. Layout gibt es nicht:
 * `getBoundingClientRect()` liefert, was der Test je Element vorgibt.
 */

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** @param {string} text */
function decode(text) {
  return text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/**
 * Teilt an Zeichen der obersten Ebene (nicht in Klammern oder Anfuehrungszeichen).
 * @param {string} text
 * @param {string} sep
 * @returns {string[]}
 */
function splitTop(text, sep) {
  /** @type {string[]} */
  const parts = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of text) {
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === sep && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** @typedef {{ combinator: string | null, compound: string }} Step */

/**
 * `a > b c` -> [{ combinator: null, compound: 'a' }, { combinator: '>', compound: 'b' }, ...]
 * @param {string} selector
 * @returns {Step[]}
 */
function steps(selector) {
  /** @type {Step[]} */
  const out = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  /** @type {string | null} */
  let comb = null;
  const flush = () => { if (cur.trim()) { out.push({ combinator: out.length ? (comb ?? ' ') : null, compound: cur.trim() }); comb = null; } cur = ''; };
  for (const ch of selector.trim()) {
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (depth === 0 && (ch === '>' || ch === ' ')) {
      if (cur.trim()) flush();
      if (ch === '>') comb = '>';
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

/**
 * @param {FakeElement} el
 * @param {string} compound
 * @returns {boolean}
 */
function matchesCompound(el, compound) {
  let rest = compound;
  const tag = /^([a-zA-Z][\w-]*|\*)/.exec(rest);
  if (tag) {
    if (tag[1] !== '*' && el.tagName.toLowerCase() !== tag[1].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest) {
    let m;
    if ((m = /^#([\w-]+)/.exec(rest))) {
      if (el.getAttribute('id') !== m[1]) return false;
    } else if ((m = /^\.([\w-]+)/.exec(rest))) {
      if (!el.classList.contains(m[1])) return false;
    } else if ((m = /^\[([\w-]+)(?:(\^|\$|\*|~)?=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest))) {
      const value = el.getAttribute(m[1]);
      if (value === null) return false;
      const want = m[3] ?? m[4] ?? m[5];
      if (want !== undefined) {
        const op = m[2];
        if (!op && value !== want) return false;
        if (op === '^' && !value.startsWith(want)) return false;
        if (op === '$' && !value.endsWith(want)) return false;
        if (op === '*' && !value.includes(want)) return false;
        if (op === '~' && !value.split(/\s+/).includes(want)) return false;
      }
    } else if ((m = /^:(not|is|where)\(/.exec(rest))) {
      let depth = 0;
      let end = m[0].length - 1;
      for (; end < rest.length; end += 1) {
        if (rest[end] === '(') depth += 1;
        if (rest[end] === ')') { depth -= 1; if (depth === 0) break; }
      }
      const inner = rest.slice(m[0].length, end);
      const any = splitTop(inner, ',').some((sel) => matches(el, sel));
      if (m[1] === 'not' ? any : !any) return false;
      rest = rest.slice(end + 1);
      continue;
    } else {
      throw new Error(`c3-dashboard-clarity-dom: Selektor nicht unterstuetzt: "${compound}"`);
    }
    rest = rest.slice(m[0].length);
  }
  return true;
}

/**
 * @param {FakeElement | null} el
 * @param {Step[]} list
 * @param {number} i
 * @returns {boolean}
 */
function matchesSteps(el, list, i) {
  if (!el || !matchesCompound(el, list[i].compound)) return false;
  if (i === 0) return true;
  const { combinator } = list[i];
  if (combinator === '>') return matchesSteps(el.parentElement, list, i - 1);
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (matchesSteps(up, list, i - 1)) return true;
  }
  return false;
}

/**
 * @param {FakeElement} el
 * @param {string} selector
 * @returns {boolean}
 */
export function matches(el, selector) {
  return splitTop(selector, ',').some((sel) => {
    const list = steps(sel);
    return matchesSteps(el, list, list.length - 1);
  });
}

/** @typedef {{ left: number, top: number, width: number, height: number }} Rect */

/** Das Dokument, zu dem die Elemente gehoeren: Fokus, Ereignisse, Rechtecke. */
export class FakeDocument {
  constructor() {
    /** @type {Array<{ el: FakeElement, options: unknown }>} */
    this.focusLog = [];
    /** @type {Array<{ el: FakeElement, keyframes: unknown, timing: unknown }>} */
    this.animations = [];
    /** Lage je Element; ohne Angabe 0x0 an 0/0. @type {(el: FakeElement) => Rect | null} */
    this.rectOf = () => null;
    /** Wird bei jedem animate() gerufen, mit dem Element. @type {((el: FakeElement) => void) | null} */
    this.onAnimate = null;
    /** @type {Map<string, Function[]>} */
    this.listeners = new Map();
    this.visibilityState = 'visible';
    this.hidden = false;
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    /** @type {FakeElement | null} */
    this.activeElement = this.body;
  }

  /** @param {string} tag */
  createElement(tag) { return new FakeElement(tag, this); }
  /** @param {unknown} text */
  createTextNode(text) { return { nodeType: 3, textContent: String(text) }; }
  /** @param {string} id */
  getElementById(id) { return this.body.querySelector(`#${id}`); }
  /** @param {string} sel */
  /** @param {string} sel @returns {FakeElement | null} */
  querySelector(sel) { return this.body.querySelector(sel); }
  /** @param {string} sel */
  /** @param {string} sel @returns {FakeElement[]} */
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
  /** @param {string} type @param {Function} fn */
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  /** @param {string} type @param {Function} fn */
  /** @param {string} type @param {Function} fn */
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }
  /** @param {FakeElement} el */
  /** @param {FakeElement | null} el */
  contains(el) { return this.body.contains(el); }
}

/** Ein frisches Dokument. */
export function createFakeDocument() {
  return new FakeDocument();
}

export class FakeElement {
  /**
   * @param {string} tag
   * @param {FakeDocument} doc
   */
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    this.ownerDocument = doc;
    /** @type {Map<string, string>} */ this.attributes = new Map();
    /** @type {FakeElement[]} */ this.children = [];
    /** @type {FakeElement|null} */ this.parentElement = null;
    this.text = '';
    /** @type {Map<string, Function[]>} */
    this.listeners = new Map();
    this.scrollTop = 0;
    /** @type {Map<string, string>} */
    const styleProps = new Map();
    /** @type {Record<string, any>} */
    const styleApi = {
      setProperty: (/** @type {string} */ k, /** @type {string} */ v) => { styleProps.set(k, v); },
      removeProperty: (/** @type {string} */ k) => { styleProps.delete(k); },
      getPropertyValue: (/** @type {string} */ k) => styleProps.get(k) ?? '',
    };
    /** @type {Record<string, any>} */
    this.style = new Proxy(styleApi, { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : styleProps.get(String(k)) ?? ''), set: (_t, k, v) => { styleProps.set(String(k), v); return true; } });
    const el = this;
    /** @type {Record<string, any>} */
    this.dataset = new Proxy({}, {
      get: (_t, k) => el.getAttribute(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) ?? undefined,
      set: (_t, k, v) => { el.setAttribute(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v); return true; },
      has: (_t, k) => el.hasAttribute(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`),
      deleteProperty: (_t, k) => { el.removeAttribute(`data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`); return true; },
    });
  }

  /** Kurz in Fehlermeldungen: ein ganzer Baum mit Proxies liesse assert minutenlang rechnen. */
  [Symbol.for('nodejs.util.inspect.custom')]() {
    const cls = this.getAttribute('class');
    return `<${this.tagName.toLowerCase()}${this.id ? `#${this.id}` : ''}${cls ? `.${cls.split(/\s+/).join('.')}` : ''}>`;
  }

  get id() { return this.getAttribute('id') ?? ''; }
  /** @param {string} v */
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  /** @param {string} v */
  set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  /** @param {boolean} v */
  set hidden(v) { this.toggleAttribute('hidden', Boolean(v)); }
  get disabled() { return this.hasAttribute('disabled'); }
  /** @param {boolean} v */
  set disabled(v) { this.toggleAttribute('disabled', Boolean(v)); }
  get tabIndex() { return Number(this.getAttribute('tabindex') ?? -1); }
  /** @param {number} v */
  set tabIndex(v) { this.setAttribute('tabindex', v); }
  /** @returns {string} */
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  /** @param {unknown} v */
  set textContent(v) { this.detachChildren(); this.text = String(v ?? ''); }
  get firstElementChild() { return this.children[0] ?? null; }
  /** @returns {FakeElement | null} */
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get childElementCount() { return this.children.length; }
  get isConnected() {
    let up = /** @type {FakeElement} */ (this);
    while (up.parentElement) up = up.parentElement;
    return up === this.ownerDocument.documentElement;
  }

  get offsetWidth() { return this.getBoundingClientRect().width; }
  get offsetHeight() { return this.getBoundingClientRect().height; }
  get clientWidth() { return this.getBoundingClientRect().width; }
  get clientHeight() { return this.getBoundingClientRect().height; }
  get scrollHeight() { return this.getBoundingClientRect().height; }

  get classList() {
    const el = this;
    const list = () => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
    const write = (/** @type {string[]} */ names) => el.setAttribute('class', [...new Set(names)].join(' '));
    const api = {
      contains: (/** @type {string} */ c) => list().includes(c),
      add: (/** @type {string[]} */ ...cs) => write([...list(), ...cs]),
      remove: (/** @type {string[]} */ ...cs) => write(list().filter((c) => !cs.includes(c))),
      toggle: (/** @type {string} */ c, /** @type {boolean | undefined} */ force) => {
        const on = force ?? !list().includes(c);
        if (on) api.add(c); else api.remove(c);
        return on;
      },
      get length() { return list().length; },
      [Symbol.iterator]: () => list()[Symbol.iterator](),
    };
    return /** @type {typeof api & Record<number, string>} */ (new Proxy(api, { get: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? list()[Number(k)] : /** @type {any} */ (t)[k]) }));
  }

  // Namen ohne Gross/klein, wie getAttribute() in einem HTML-Dokument (`viewBox`).
  /** @param {string} name */
  getAttribute(name) { return this.attributes.get(String(name).toLowerCase()) ?? null; }
  /** @param {string} name @param {unknown} value */
  setAttribute(name, value) { this.attributes.set(String(name).toLowerCase(), String(value)); }
  /** @param {string} name */
  hasAttribute(name) { return this.attributes.has(String(name).toLowerCase()); }
  /** @param {string} name */
  removeAttribute(name) { this.attributes.delete(String(name).toLowerCase()); }
  /** @param {string} name @param {boolean} [force] */
  toggleAttribute(name, force) {
    const key = String(name).toLowerCase();
    const on = force ?? !this.attributes.has(key);
    if (on) this.attributes.set(key, this.attributes.get(key) ?? ''); else this.attributes.delete(key);
    return on;
  }

  /** @param {string} sel */
  matches(sel) { return matches(this, sel); }
  /** @param {string} sel @returns {FakeElement | null} */
  closest(sel) {
    for (let up = /** @type {FakeElement|null} */ (this); up; up = up.parentElement) if (matches(up, sel)) return up;
    return null;
  }

  /** @returns {Generator<FakeElement>} */
  *descendants() {
    for (const child of this.children) {
      yield child;
      yield* child.descendants();
    }
  }

  /** @param {string} sel @returns {FakeElement[]} */
  querySelectorAll(sel) {
    // `:scope > x` - vom Element selbst aus.
    const scoped = /^:scope\s*>\s*(.*)$/.exec(sel.trim());
    if (scoped) return this.children.filter((c) => matches(c, scoped[1]));
    return [...this.descendants()].filter((el) => matches(el, sel));
  }

  /** @param {string} sel @returns {FakeElement | null} */
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  /** @param {FakeElement | null} el */
  contains(el) { for (let up = el; up; up = up.parentElement) if (up === this) return true; return false; }
  /** @param {string} tag */
  getElementsByTagName(tag) { return this.querySelectorAll(tag); }

  /** Kinder loesen: liegt der Fokus darin, faellt er auf <body> (wie im Browser). */
  detachChildren() {
    const doc = this.ownerDocument;
    for (const child of this.children) {
      if (doc.activeElement && child.contains(doc.activeElement)) doc.activeElement = doc.body;
      child.parentElement = null;
    }
    this.children = [];
    this.text = '';
  }

  /** @param {any} node */
  appendChild(node) {
    if (!(node instanceof FakeElement)) { this.text += node?.textContent ?? ''; return node; }
    node.remove();
    node.parentElement = this;
    this.children.push(node);
    return node;
  }

  /** @param {any[]} nodes */
  append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? { textContent: n } : n); }
  /** @param {any[]} nodes */
  prepend(...nodes) { const rest = this.children; this.children = []; this.append(...nodes); for (const r of rest) this.children.push(r); }
  /** @param {FakeElement} node @param {FakeElement | null} ref */
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    node.remove();
    node.parentElement = this;
    this.children.splice(this.children.indexOf(ref), 0, node);
    return node;
  }

  /** @param {any[]} nodes */
  replaceChildren(...nodes) { this.detachChildren(); this.append(...nodes); }
  /** @param {FakeElement[]} nodes */
  replaceWith(...nodes) {
    const parent = this.parentElement;
    if (!parent) return;
    const at = parent.children.indexOf(this);
    this.remove();
    nodes.forEach((n, i) => { n.remove?.(); n.parentElement = parent; parent.children.splice(at + i, 0, n); });
  }

  remove() {
    const parent = this.parentElement;
    if (!parent) return;
    const doc = this.ownerDocument;
    if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = doc.body;
    parent.children = parent.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  /** @param {string} position @param {string} html */
  insertAdjacentHTML(position, html) {
    const nodes = parseHtml(html, this.ownerDocument);
    if (position === 'beforeend') nodes.forEach((n) => this.appendChild(n));
    else if (position === 'afterbegin') { const rest = this.children; this.children = []; nodes.forEach((n) => this.appendChild(n)); this.children.push(...rest); }
    else if (position === 'beforebegin' || position === 'afterend') {
      const parent = this.parentElement;
      if (!parent) return;
      let at = parent.children.indexOf(this) + (position === 'afterend' ? 1 : 0);
      for (const n of nodes) { n.parentElement = parent; parent.children.splice(at, 0, n); at += 1; }
    } else throw new Error(`insertAdjacentHTML: ${position}`);
  }

  get innerHTML() { throw new Error('c3-dashboard-clarity-dom: innerHTML lesen gibt es hier nicht'); }

  /** @param {string} type @param {Function} fn @param {{ signal?: AbortSignal | null, capture?: boolean } | boolean} [opts] */
  addEventListener(type, fn, opts) {
    const signal = typeof opts === 'object' ? opts.signal : null;
    if (signal?.aborted) return;
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
    signal?.addEventListener?.('abort', () => this.removeEventListener(type, fn));
  }

  /** @param {string} type @param {Function} fn */
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }

  /** Ein Ereignis an diesem Element, das zu den Vorfahren aufsteigt. */
  /** @param {any} event */
  dispatchEvent(event) {
    const ev = Object.assign(event, { target: event.target ?? this, defaultPrevented: false });
    ev.preventDefault = () => { ev.defaultPrevented = true; };
    ev.stopPropagation = () => { ev.stopped = true; };
    for (let up = /** @type {FakeElement|null} */ (this); up && !ev.stopped; up = up.parentElement) {
      ev.currentTarget = up;
      for (const fn of up.listeners.get(ev.type) ?? []) fn(ev);
    }
    return !ev.defaultPrevented;
  }

  click() { this.dispatchEvent({ type: 'click', detail: 1, button: 0 }); }

  /** @param {unknown} [options] */
  focus(options) {
    this.ownerDocument.activeElement = this;
    this.ownerDocument.focusLog.push({ el: this, options });
  }

  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }

  getBoundingClientRect() {
    const r = this.ownerDocument.rectOf(this) ?? { left: 0, top: 0, width: 0, height: 0 };
    return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height };
  }

  getClientRects() { return [this.getBoundingClientRect()]; }
  scrollIntoView() {}
  /** @param {unknown} keyframes @param {unknown} timing */
  animate(keyframes, timing) {
    const anim = { keyframes, timing, cancel() {}, finish() {}, finished: Promise.resolve(), onfinish: null };
    this.ownerDocument.animations.push({ el: this, keyframes, timing });
    this.ownerDocument.onAnimate?.(this);
    return anim;
  }

  getAnimations() { return []; }
  showPopover() {}
  hidePopover() {}
}

/**
 * Markup in Elemente; Text zaehlt nur als textContent.
 * @param {string} html
 * @param {FakeDocument} doc
 * @returns {FakeElement[]}
 */
export function parseHtml(html, doc) {
  const root = new FakeElement('template', doc);
  /** @type {FakeElement[]} */
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      const tag = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tagName === tag) { stack.length = i; break; }
      }
      continue;
    }
    if (m[2]) {
      const el = new FakeElement(m[2], doc);
      for (const a of m[3].matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        el.setAttribute(a[1].toLowerCase(), decode(a[2] ?? a[3] ?? a[4] ?? ''));
      }
      el.parentElement = top;
      top.children.push(el);
      if (!m[4] && !VOID.has(m[2].toLowerCase())) stack.push(el);
      continue;
    }
    if (m[5] && m[5].trim()) top.text += decode(m[5]);
  }
  const nodes = root.children;
  for (const n of nodes) n.parentElement = null;
  return nodes;
}

/**
 * Eine Buehne fuer die Uebersicht: `window`, `document` und was die Seite beim
 * Zeichnen fragt, fuer die Dauer von `fn`, danach wie vorher.
 * @template T
 * @param {(stage: { doc: FakeDocument, window: Record<string, any> }) => T | Promise<T>} fn
 * @param {{ width?: number, reducedMotion?: boolean, phone?: boolean }} [opts]
 */
export async function withOverviewStage(fn, { width = 1280, reducedMotion = false } = {}) {
  const names = ['window', 'document', 'CSS', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'IntersectionObserver', 'MutationObserver', 'localStorage', 'location', 'history'];
  /** @type {Record<string, PropertyDescriptor | undefined>} */
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const doc = createFakeDocument();
  const query = (/** @type {string} */ q) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(q);
    const max = /\(max-width:\s*(\d+)px\)/.exec(q);
    if (min) return width >= Number(min[1]);
    if (max) return width <= Number(max[1]);
    if (/prefers-reduced-motion:\s*reduce/.test(q)) return reducedMotion;
    return false;
  };
  const win = {
    innerWidth: width,
    innerHeight: 900,
    matchMedia: (/** @type {string} */ q) => ({ matches: query(q), media: q, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (/** @type {(t: number) => void} */ cb) => { cb(0); return 0; },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    // Ohne Layout: jede Eigenschaft leer, der Radius 0px.
    getComputedStyle: () => new Proxy(/** @type {Record<string, any>} */ ({ getPropertyValue: () => '', borderTopLeftRadius: '0px' }), { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : '') }),
    yuvomi: { isModuleDisabled: () => false, navigate: async () => {}, showToast() {} },
    location: { pathname: '/', search: '', hash: '' },
  };
  /** @type {{ state: unknown, pushState: (state: unknown) => void, replaceState: (state: unknown) => void, back: () => void, go: () => void }} */
  const stageHistory = { state: null, pushState(state) { this.state = state; }, replaceState(state) { this.state = state; }, back() {}, go() {} };
  /** @type {Record<string, unknown>} */
  const values = {
    window: win,
    document: doc,
    CSS: { escape: (/** @type {unknown} */ v) => String(v).replace(/["\\]/g, '\\$&') },
    getComputedStyle: win.getComputedStyle,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: win.location,
    history: stageHistory,
  };
  // Timer der Seite (der Rundgang fokussiert nach 50 ms, die Uebersicht hat
  // ihren Viertelstundentakt) laufen nicht ueber die Buehne hinaus: sie fanden
  // danach kein `window` mehr. Am Ende geloescht.
  /** @type {ReturnType<typeof setTimeout>[]} */
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  values.setTimeout = (/** @type {Parameters<typeof setTimeout>} */ ...args) => { const handle = realSetTimeout(...args); timers.push(handle); return handle; };
  values.setInterval = (/** @type {Parameters<typeof setInterval>} */ ...args) => { const handle = realSetInterval(...args); timers.push(handle); return handle; };
  names.push('setTimeout', 'setInterval');
  saved.setTimeout = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
  saved.setInterval = Object.getOwnPropertyDescriptor(globalThis, 'setInterval');
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  try {
    return await fn({ doc, window: win });
  } finally {
    for (const handle of timers) { clearTimeout(handle); clearInterval(handle); }
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis))[name];
    }
  }
}
