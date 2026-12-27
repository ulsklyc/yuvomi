/**
 * Modul: Test-Infrastruktur - das kleinste DOM von test:master-detail.
 * Zweck: Knoten mit Klassen und Attributen und ein Selektorweg fuer genau die Formen, die
 *        utils/master-detail.ts benutzt; ein unbekannter Selektor wirft. `display` legt der Test um.
 *
 * Ausfuehren: keine eigene Suite - Helfer von test-master-detail.js.
 */

/** Ein Compound wie `[data-md-id].is-selected` oder `[aria-current="true"]`. @param {any} node @param {string} compound @returns {boolean} */
function matchesCompound(node, compound) {
  if (!node?.classList) return false;
  const parts = compound.match(/\.[\w-]+|\[[\w-]+(?:="[^"]*")?\]/g) ?? [];
  if (!parts.length || parts.join('') !== compound) throw new Error(`Stub kennt den Selektor nicht: ${compound}`);
  return parts.every((part) => {
    if (part.startsWith('.')) return node.classList.contains(part.slice(1));
    const [, name, value] = /** @type {any} */ (part.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/));
    const attr = node.getAttribute(name);
    return value === undefined ? attr !== null : attr === value;
  });
}

/** @param {any} node @param {string} selector @returns {boolean} */
function matches(node, selector) {
  return selector.split(',').some((alt) => {
    const chain = alt.trim().split(/\s+/);
    if (!matchesCompound(node, chain[chain.length - 1])) return false;
    let at = node.parent;
    for (let i = chain.length - 2; i >= 0; i -= 1) {
      while (at && !matchesCompound(at, chain[i])) at = at.parent;
      if (!at) return false;
      at = at.parent;
    }
    return true;
  });
}

/** Ein Knoten: Klassen, Attribute, Baum, Lauscher. */
export class Node {
  /** @param {string} [classes] @param {Record<string, string>} [attrs] */
  constructor(classes = '', attrs = {}) {
    /** @type {any} */
    this.parent = null;
    /** @type {any[]} */
    this.children = [];
    this.attrs = new Map(Object.entries(attrs));
    this.hidden = false;
    this.focused = false;
    this.scrollTop = 0;
    /** @type {{ type: string, handler: (event: any) => void }[]} */
    this.listeners = [];
    this.isConnected = true;
    this.display = 'block';
    /** @type {any[]} */
    this.content = [];
    const set = new Set(String(classes).split(/\s+/).filter(Boolean));
    this.classList = {
      add: (/** @type {string} */ c) => set.add(c),
      remove: (/** @type {string} */ c) => set.delete(c),
      contains: (/** @type {string} */ c) => set.has(c),
    };
    const node = this;
    this.dataset = /** @type {Record<string, string | undefined>} */ (new Proxy({}, {
      get(_, key) {
        const name = `data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
        return node.attrs.has(name) ? node.attrs.get(name) : undefined;
      },
      set(_, key, value) {
        node.attrs.set(`data-${String(key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, String(value));
        return true;
      },
    }));
  }

  /** @param {...any} kids */
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } return this; }
  /** @param {string} name */
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  /** @param {string} name @param {unknown} value */
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  /** @param {string} name */
  removeAttribute(name) { this.attrs.delete(name); }
  focus() { /** @type {any} */ (document).activeElement = this; }
  scrollIntoView() {}
  getClientRects() { return this.hidden ? [] : [{}]; }
  /** @param {any} other */
  contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; }
  /** @param {string} sel @returns {any} */
  closest(sel) { for (let n = /** @type {any} */ (this); n; n = n.parent) if (n.classList && matches(n, sel)) return n; return null; }
  /** @returns {Generator<any>} */
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  /** @param {string} sel @returns {any[]} */
  querySelectorAll(sel) { return [...this.walk()].filter((n) => matches(n, sel)); }
  /** @param {string} sel @returns {any} */
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  /** @param {...any} kids */
  replaceChildren(...kids) { this.children = []; this.content = []; this.append(...kids); }
  /** @param {string} type @param {(event: any) => void} handler */
  addEventListener(type, handler) { this.listeners.push({ type, handler }); }
  /** @param {string} type @param {any} event */
  dispatch(type, event) {
    // Aufsteigen wie im Browser: das Modul haengt am Listen-Container und
    // an der Detailspalte, das Ereignis entsteht an der Zeile.
    for (let n = event.target; n; n = n.parent) {
      for (const l of n.listeners) if (l.type === type) l.handler(event);
    }
  }
}

/** Ein Tastendruck am Knoten; `true`, wenn das Modul ihn genommen hat. @param {any} target @param {string} keyName @param {object} [extra] */
export function key(target, keyName, extra = {}) {
  let prevented = false;
  const event = {
    target, key: keyName, altKey: false, ctrlKey: false, metaKey: false,
    defaultPrevented: false,
    preventDefault() { prevented = true; this.defaultPrevented = true; },
    ...extra,
  };
  target.dispatch('keydown', event);
  return prevented;
}

/** Elemente, wie bulk-pill.js sie baut, auf dem kleinsten DOM dieser Suite. */
export class El extends Node {
  /** @param {string} tag */
  constructor(tag) { super(); this.tagName = String(tag).toUpperCase(); this._text = ''; }
  /** @param {string} v */
  set className(v) { for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c); }
  /** @param {any} kid */
  appendChild(kid) { this.append(kid); return kid; }
  /** @param {unknown} v */
  set textContent(v) { this._text = String(v); }
  /** @returns {string} */
  get textContent() { return this._text + this.children.map((c) => c.textContent ?? '').join(''); }
}
