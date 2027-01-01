/**
 * Modul: Test-Infrastruktur - EIN Baum-DOM fuer Seiten, die wirklich laufen.
 * Zweck: Die Uebersicht (und jede Seite, die Phase 4 danach umbaut) zeichnet in
 *        echte Knoten: `insertAdjacentHTML` baut Elemente und Textknoten,
 *        `querySelector` sucht mit denselben Selektoren wie das Stylesheet,
 *        Zuhoerer haengen am Knoten und ein Ereignis steigt auf, ein
 *        fokussiertes Element, das beim Neuzeichnen geht, laesst den Fokus auf
 *        <body> fallen - wie im Browser. Dieselben Knoten fragt die Kaskade
 *        (test/css-cascade.js): `parseHtml()` hier ist ihr Baum.
 *
 * WARUM: Die Uebersichts-Suiten lasen frueher, WIE eine Stelle geschrieben
 * war; als Verhaltenstests brauchen sie eine Flaeche, in die die Seite
 * zeichnet. Fuenf Attrappen mit verschiedener Treue (Markup als Text, ids per
 * String-Suche, Knoepfe ohne Baum) waren eine zu viel: jede neue Suite haette
 * sich die naechste gebaut. Diese eine ist so genau wie die genaueste davon.
 *
 * GRENZEN: kein Browser. Kein Layout: `getBoundingClientRect()` liefert, was
 * der Fall ueber `document.rectOf` je Element vorgibt (sonst 0x0 an 0/0;
 * dort auch scrollHeight/scrollWidth eines Ports),
 * `animate()` schreibt nur mit (`document.animations`, `document.onAnimate`).
 * Leerer Text zwischen Tags faellt weg. Der Inhalt eines <template> steht in
 * `content`, nicht im Baum. Raeumt die Buehne ab (`document.closed`), haengt
 * kein Element mehr im Dokument (`isConnected` false). Selektoren: Tag, #id, .klasse,
 * [attr] mit allen Operatoren, die vier Kombinatoren, :not/:is/:where,
 * :first-child, :last-child, :root, :scope, :focus, :checked, :disabled; jede andere
 * Pseudoklasse WIRFT in einer DOM-Abfrage, statt still nichts zu treffen (die
 * Kaskade dagegen fragt dafuer ihren `state`). `innerHTML =` wirft wie die
 * Lint-Regel der App; lesen liefert das serialisierte Markup.
 *
 * test/mini-dom.js bleibt daneben stehen: ein flacher Markup-Sammler ohne
 * Selektoren und Ereignisse fuer ueber 70 Suiten, die nur `outerHTML` lesen.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Uebersichts-Suiten.
 */

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/** @typedef {{ left: number, top: number, width: number, height: number, scrollWidth?: number, scrollHeight?: number }} Rect */
/** @typedef {{ combinator: string, compound: string }} SelectorStep */
/** @typedef {{ type: string, name: string, op?: string, value?: string, arg?: string }} SelectorPart */
/** Pseudoklassen je Element (`hover`) - oder, in DOM-Abfragen, eine Funktion, die sie live beantwortet. */
/** @typedef {Map<FakeElement, Set<string>> | ((el: FakeElement, name: string, arg?: string) => boolean)} SelectorState  Eine Funktion bekommt das Argument der Pseudoklasse mit (`:has(+ x)` -> `+ x`). */

// --------------------------------------------------------------------------
// Selektoren
// --------------------------------------------------------------------------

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

/** @type {Map<string, SelectorStep[]>} */
const complexCache = new Map();
/**
 * Ein komplexer Selektor als Verbindungen `[{ combinator, compound }]` von links.
 * @param {string} selector
 * @returns {SelectorStep[]}
 */
export function parseComplex(selector) {
  const cached = complexCache.get(selector);
  if (cached) return cached;
  /** @type {SelectorStep[]} */
  const steps = [];
  let combinator = ' ';
  let buf = '';
  let depth = 0;
  let quote = '';
  const flush = () => {
    if (buf.trim()) steps.push({ combinator, compound: buf.trim() });
    buf = '';
  };
  for (const ch of selector.trim()) {
    if (quote) { if (ch === quote) quote = ''; buf += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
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

/** @type {Map<string, SelectorPart[]>} */
const compoundCache = new Map();
/**
 * Die einfachen Selektoren eines Compounds: Tag, .klasse, #id, [attr], :pseudo(...), ::element.
 * @param {string} compound
 * @returns {SelectorPart[]}
 */
export function parseCompound(compound) {
  const cached = compoundCache.get(compound);
  if (cached) return cached;
  /** @type {SelectorPart[]} */
  const parts = [];
  const re = /(\*|[a-zA-Z][\w-]*)|\.((?:\\.|[\w-])+)|#([\w-]+)|\[([^\]=~|^$*\s]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*\]|::?([\w-]+)(?:\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\))?/g;
  for (const m of compound.matchAll(re)) {
    if (m[1]) parts.push({ type: 'tag', name: m[1].toLowerCase() });
    else if (m[2]) parts.push({ type: 'class', name: m[2].replace(/\\(.)/g, '$1') });
    else if (m[3]) parts.push({ type: 'id', name: m[3] });
    else if (m[4]) parts.push({ type: 'attr', name: m[4].toLowerCase(), op: m[5], value: m[6] ?? m[7] ?? m[8] });
    else if (m[9]) parts.push({ type: m[0].startsWith('::') ? 'element' : 'pseudo', name: m[9].toLowerCase(), arg: m[10] });
  }
  compoundCache.set(compound, parts);
  return parts;
}

/** @param {FakeElement} el */
const siblingsOf = (el) => (el.parentElement ? el.parentElement.children : [el]);

/**
 * @param {SelectorPart} part
 * @param {FakeElement} el
 * @param {SelectorState | undefined} state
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
      const want = part.value ?? '';
      if (!part.op) return true;
      if (part.op === '=') return v === want;
      if (part.op === '~=') return v.split(/\s+/).includes(want);
      if (part.op === '^=') return v.startsWith(want);
      if (part.op === '$=') return v.endsWith(want);
      if (part.op === '*=') return v.includes(want);
      if (part.op === '|=') return v === want || v.startsWith(`${want}-`);
      return false;
    }
    case 'element': return false; // ::before und Co. sind kein Element des Baums
    case 'pseudo': {
      if (part.name === 'first-child') return siblingsOf(el)[0] === el;
      if (part.name === 'last-child') return siblingsOf(el).at(-1) === el;
      // Das Dokumentelement: <html>, wie im Browser (tokens.css setzt seine Themes an `:root`).
      if (part.name === 'root') return el.tag === 'html';
      if (part.name === 'not') return !splitTop(part.arg ?? '').some((s) => matchesComplex(s, el, state));
      if (part.name === 'is' || part.name === 'where') return splitTop(part.arg ?? '').some((s) => matchesComplex(s, el, state));
      if (typeof state === 'function') return state(el, part.name, part.arg);
      return Boolean(state?.get(el)?.has(part.name));
    }
    default: return false;
  }
}

/**
 * Trifft der komplexe Selektor `selector` das Element? (von rechts nach links)
 * @param {string} selector
 * @param {FakeElement} el
 * @param {SelectorState} [state]
 * @returns {boolean}
 */
export function matchesComplex(selector, el, state) {
  const steps = parseComplex(selector);
  /** @type {(index: number, node: FakeElement) => boolean} */
  const walk = (index, node) => {
    if (node.tag === '#root' || !parseCompound(steps[index].compound).every((part) => matchesSimple(part, node, state))) return false;
    if (index === 0) return true;
    const { combinator } = steps[index];
    if (combinator === '>') return node.parentElement != null && walk(index - 1, node.parentElement);
    if (combinator === ' ') {
      for (let up = node.parentElement; up; up = up.parentElement) if (walk(index - 1, up)) return true;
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
 * Alle Elemente unter `root`, die `selector` trifft, in Dokumentreihenfolge.
 * @param {FakeElement} root
 * @param {string} selector
 * @param {SelectorState} [state]
 * @returns {FakeElement[]}
 */
export function select(root, selector, state) {
  const list = splitTop(selector);
  return [...root.descendants()].filter((el) => list.some((s) => matchesComplex(s, el, state)));
}

/**
 * Die Pseudoklassen, die eine DOM-Abfrage live beantwortet; alles andere wirft.
 * @param {FakeElement} el
 * @param {string} name
 */
function liveState(el, name) {
  if (name === 'focus' || name === 'focus-visible') return el.ownerDocument.activeElement === el;
  if (name === 'checked') return el.hasAttribute('checked');
  if (name === 'disabled') return el.hasAttribute('disabled');
  // showPopover()/hidePopover() unten setzen und nehmen diese Markierung.
  if (name === 'popover-open') return el.hasAttribute('data-popover-open');
  // Kommentare (auch die Marken von lit) zaehlen nicht, Text schon - auch Leerraum.
  if (name === 'empty') return !el.childNodes.some((n) => n instanceof FakeElement || (n.nodeType === 3 && n.textContent !== ''));
  throw new Error(`fake-dom: Pseudoklasse :${name} kennt diese Attrappe nicht`);
}

/**
 * Eine DOM-Abfrage unter `root`; `:scope` ist `root` selbst, auch am Anfang einer Kette (`:scope > a > b`).
 * @param {FakeElement} root
 * @param {string} sel
 * @returns {FakeElement[]}
 */
function queryAll(root, sel) {
  return select(root, sel, (el, name) => (name === 'scope' ? el === root : liveState(el, name)));
}

// --------------------------------------------------------------------------
// Knoten
// --------------------------------------------------------------------------

/** @param {string} text */
function decodeEntities(text) {
  return text.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
/** @param {string} text */
const escapeText = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** @param {string} text */
const escapeAttr = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
/** @param {string} key */
const dataAttr = (key) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/**
 * Die Nachbarn eines Knotens unter seinem Elternteil (lit-html geht mit
 * `nextSibling` von Marke zu Marke).
 * @param {FakeNode} node @param {number} step
 * @returns {FakeNode | null}
 */
const siblingOf = (node, step) => {
  const list = node.parentElement?.childNodes;
  if (!list) return null;
  const at = list.indexOf(node);
  return at < 0 ? null : list[at + step] ?? null;
};

/** Ein Textknoten. */
export class FakeText {
  /** @param {unknown} text */
  constructor(text) {
    this.nodeType = 3;
    this.nodeName = '#text';
    this.textContent = String(text ?? '');
    /** @type {FakeElement | null} */
    this.parentElement = null;
  }
  /** lit-html schreibt einen geaenderten Text ueber `data`. */
  get data() { return this.textContent; }
  set data(v) { this.textContent = String(v ?? ''); }
  get parentNode() { return this.parentElement; }
  /** @returns {FakeNode | null} */
  get nextSibling() { return siblingOf(this, 1); }
  /** @returns {FakeNode | null} */
  get previousSibling() { return siblingOf(this, -1); }
  get outerHTML() { return escapeText(this.textContent); }
  cloneNode() { return new FakeText(this.textContent); }
  remove() { this.parentElement?.removeChild(this); }
}

/**
 * Ein Kommentar. Das Markup der App traegt keine (der Parser laesst sie aus),
 * lit-html aber setzt seine Marken als Kommentare: im Inhalt eines
 * <template>, das es selbst parst, und beim Zeichnen.
 */
export class FakeComment {
  /** @param {unknown} data */
  constructor(data) {
    this.nodeType = 8;
    this.nodeName = '#comment';
    this.data = String(data ?? '');
    /** @type {FakeElement | null} */
    this.parentElement = null;
  }
  /** Ein Kommentar zaehlt nicht zum Text seines Elternteils (wie im Browser). */
  get textContent() { return ''; }
  get parentNode() { return this.parentElement; }
  /** @returns {FakeNode | null} */
  get nextSibling() { return siblingOf(this, 1); }
  /** @returns {FakeNode | null} */
  get previousSibling() { return siblingOf(this, -1); }
  get outerHTML() { return `<!--${this.data}-->`; }
  cloneNode() { return new FakeComment(this.data); }
  remove() { this.parentElement?.removeChild(this); }
}

/** @typedef {FakeElement | FakeText | FakeComment} FakeNode */
/** Methoden, die je Element gebunden sind. */
const BOUND = ['querySelector', 'querySelectorAll', 'insertAdjacentHTML', 'closest', 'matches', 'contains', 'addEventListener', 'removeEventListener', 'getBoundingClientRect', 'focus'];
/** @typedef {{ type: string, target?: unknown, currentTarget?: unknown, defaultPrevented?: boolean, stopped?: boolean, [key: string]: any }} FakeEvent */
/** @typedef {((event: any) => unknown) | { handleEvent(event: any): unknown }} FakeListener */

/** Zuhoerer, die in der Erfassungsphase laufen (`addEventListener(type, fn, true)`). @type {WeakSet<object>} */
const CAPTURING = new WeakSet();

/**
 * Ruft einen Zuhoerer wie der Browser: eine Funktion direkt, ein Objekt ueber
 * `handleEvent` (EventListenerObject - so haengt sich lit-html an).
 * @param {FakeListener} fn @param {any} event
 */
function callListener(fn, event) {
  return typeof fn === 'function' ? fn(event) : fn.handleEvent(event);
}

export class FakeElement {
  /**
   * @param {string} tag
   * @param {FakeDocument} doc
   */
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase();
    this.nodeType = 1;
    /** Ein Fragment (createDocumentFragment, Inhalt eines <template>): eingefuegt gibt es seine Kinder ab. */
    this.isFragment = false;
    this.ownerDocument = doc;
    /** Attribute, Namen klein (wie in einem HTML-Dokument). @type {Map<string, string>} */
    this.attrs = new Map();
    /** @type {FakeNode[]} */
    this.childNodes = [];
    /** @type {FakeElement | null} */
    this.parentElement = null;
    /** Die Zuhoerer je Ereignistyp (ein Fall darf sie direkt rufen). @type {Map<string, any[]>} */
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollLeft = 0;
    /** Der Inhalt eines <template>: ein eigener Baum, nicht Teil des Dokuments (wie im Browser). */
    /** @type {FakeElement | null} */
    this.content = this.tagName === 'TEMPLATE' ? FakeElement.fragment(doc) : null;
    /** @type {string | undefined} */
    this._classKey = undefined;
    /** @type {Set<string> | undefined} */
    this._classSet = undefined;
    /** Die Rueckgaben der Zuhoerer beim letzten dispatchEvent (zum Abwarten). @type {unknown[] | undefined} */
    this.lastDispatch = undefined;
    // Ein Fall darf eine Methode herausnehmen und spaeter rufen (`const find = el.querySelector`).
    for (const name of BOUND) /** @type {any} */ (this)[name] = /** @type {any} */ (this)[name].bind(this);
    /** @type {Map<string, string>} */
    const props = new Map();
    const styleApi = {
      props,
      /** @param {string} k @param {unknown} v */
      setProperty: (k, v) => { props.set(k, String(v)); },
      /** @param {string} k */
      removeProperty: (k) => { props.delete(k); },
      /** @param {string} k */
      getPropertyValue: (k) => props.get(k) ?? '',
    };
    /** Inline-Stil; `props` haelt, was gesetzt wurde. @type {Record<string, any> & typeof styleApi} */
    this.style = new Proxy(styleApi, {
      get: (t, k) => (typeof k === 'string' && k in t ? /** @type {any} */ (t)[k] : props.get(String(k)) ?? ''),
      set: (_t, k, v) => { props.set(String(k), String(v)); return true; },
    });
    const el = this;
    /** @type {Record<string, any>} */
    this.dataset = new Proxy({}, {
      get: (_t, k) => (typeof k === 'string' ? el.getAttribute(dataAttr(k)) ?? undefined : undefined),
      set: (_t, k, v) => { el.setAttribute(dataAttr(String(k)), v); return true; },
      has: (_t, k) => el.hasAttribute(dataAttr(String(k))),
      deleteProperty: (_t, k) => { el.removeAttribute(dataAttr(String(k))); return true; },
      ownKeys: () => [...el.attrs.keys()].filter((n) => n.startsWith('data-')).map((n) => n.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())),
      getOwnPropertyDescriptor: (_t, k) => (el.hasAttribute(dataAttr(String(k))) ? { value: el.getAttribute(dataAttr(String(k))), enumerable: true, configurable: true, writable: true } : undefined),
    });
  }

  /** Kurz in Fehlermeldungen: ein ganzer Baum mit Proxies liesse assert minutenlang rechnen. */
  [Symbol.for('nodejs.util.inspect.custom')]() {
    const cls = this.getAttribute('class');
    return `<${this.tag}${this.id ? `#${this.id}` : ''}${cls ? `.${cls.split(/\s+/).join('.')}` : ''}>`;
  }

  /** Der Tag klein - so fragt ihn auch die Kaskade. */
  get tag() { return this.tagName.toLowerCase(); }
  get localName() { return this.tag; }
  /** Die Klassen als Menge (fuer Selektoren und Kaskade, je Klassen-String einmal gebaut). */
  get classes() {
    const raw = this.attrs.get('class') ?? '';
    if (this._classKey !== raw) { this._classKey = raw; this._classSet = new Set(raw.split(/\s+/).filter(Boolean)); }
    return /** @type {Set<string>} */ (this._classSet);
  }
  get parentNode() { return this.parentElement; }
  get nodeName() { return this.tagName; }
  /** @returns {FakeNode | null} */
  get nextSibling() { return siblingOf(this, 1); }
  /** @returns {FakeNode | null} */
  get previousSibling() { return siblingOf(this, -1); }
  /** @returns {FakeElement[]} */
  get children() { return /** @type {FakeElement[]} */ (this.childNodes.filter((n) => n instanceof FakeElement)); }
  /** @returns {FakeElement | null} */
  get firstElementChild() { return this.children[0] ?? null; }
  /** @returns {FakeElement | null} */
  get lastElementChild() { return this.children.at(-1) ?? null; }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.childNodes[0] ?? null; }
  /** @returns {FakeElement | null} */
  get previousElementSibling() { const s = this.parentElement?.children ?? []; return s[s.indexOf(this) - 1] ?? null; }
  /** @returns {FakeElement | null} */
  get nextElementSibling() { const s = this.parentElement?.children ?? []; const i = s.indexOf(this); return i < 0 ? null : s[i + 1] ?? null; }
  get isConnected() {
    let up = /** @type {FakeElement} */ (this);
    while (up.parentElement) up = up.parentElement;
    return up === this.ownerDocument.documentElement && !this.ownerDocument.closed;
  }

  // `type` und `name` wie im Browser gespiegelt: ohne Attribut gilt der
  // Standard des Elements, und Formular-Leser (serializeForm im Modal) sehen
  // eine Checkbox als Checkbox. An Elementen ohne diese Eigenschaft bleibt sie
  // undefined, solange das Attribut fehlt.
  /** @returns {string | undefined} */
  get type() {
    const given = this.getAttribute('type')?.toLowerCase();
    if (this.tag === 'input') return given || 'text';
    if (this.tag === 'button') return given || 'submit';
    if (this.tag === 'select') return this.hasAttribute('multiple') ? 'select-multiple' : 'select-one';
    if (['textarea', 'fieldset', 'output'].includes(this.tag)) return this.tag;
    return given;
  }
  set type(v) { this.setAttribute('type', v); }
  /** @returns {string | undefined} */
  get name() {
    return this.getAttribute('name') ?? (['input', 'button', 'select', 'textarea', 'fieldset', 'output', 'form'].includes(this.tag) ? '' : undefined);
  }
  set name(v) { this.setAttribute('name', v); }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(v) { this.setAttribute('class', v); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) { this.toggleAttribute('hidden', Boolean(v)); }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(v) { this.toggleAttribute('disabled', Boolean(v)); }
  // Wie Chromium am Datei-Input: die Ordnerwahl als gespiegeltes Attribut (`'webkitdirectory' in input`).
  get webkitdirectory() { return this.hasAttribute('webkitdirectory'); }
  set webkitdirectory(v) { this.toggleAttribute('webkitdirectory', Boolean(v)); }
  get checked() { return this.hasAttribute('checked'); }
  set checked(v) { this.toggleAttribute('checked', Boolean(v)); }
  // Wie HTMLFormElement.elements: die Steuerelemente des Formulars in
  // Dokumentreihenfolge, dazu Zugriff ueber `name` oder `id` (bei mehreren
  // Treffern, etwa Radios, eine Liste mit `value` des gewaehlten) und namedItem().
  // Ein benanntes Custom Element zaehlt mit: im Browser stehen
  // formular-assoziierte Elemente (yuvomi-datepicker) in `elements`, und der
  // Fake-DOM kennt ihre Klasse nicht - dieselbe Regel wie FormData im Harness.
  get elements() {
    if (this.tagName !== 'FORM') return undefined;
    const controls = /** @type {any} */ ([...this.descendants()].filter((/** @type {FakeElement} */ n) => n instanceof FakeElement
      && (['input', 'select', 'textarea', 'button', 'fieldset', 'output'].includes(n.tag) || (n.tag.includes('-') && n.hasAttribute('name')))));
    const named = (/** @type {string} */ key) => {
      const hits = controls.filter((/** @type {FakeElement} */ c) => c.getAttribute('name') === key || c.id === key);
      if (hits.length < 2) return hits[0] ?? null;
      return Object.assign(hits, { get value() { return hits.find((/** @type {FakeElement} */ c) => c.checked)?.getAttribute('value') ?? ''; } });
    };
    controls.namedItem = named;
    controls.item = (/** @type {number} */ i) => controls[i] ?? null;
    // Wie HTMLFormControlsCollection: nur deren eigene Glieder (length, item,
    // namedItem) und Indizes gehen vor; jeder andere Name ist ein Feld oder
    // nichts - Array-Methoden wie filter hat die Sammlung im Browser nicht.
    const own = new Set(['length', 'item', 'namedItem']);
    return new Proxy(controls, {
      get(target, key, receiver) {
        if (typeof key === 'string' && !own.has(key) && !/^\d+$/.test(key)) {
          return named(key) ?? /** @type {any} */ (Object.prototype)[key];
        }
        return Reflect.get(target, key, receiver);
      },
    });
  }
  // Wie im Browser waehlt `option.selected = true` die Option (die Auswahl liest
  // sie ueber `value`); ohne den Setzer blieb es eine lose Eigenschaft.
  get selected() { return this.hasAttribute('selected'); }
  set selected(v) { this.toggleAttribute('selected', Boolean(v)); }
  get href() { return this.getAttribute('href') ?? ''; }
  set href(v) { this.setAttribute('href', v); }
  get rel() { return this.getAttribute('rel') ?? ''; }
  set rel(v) { this.setAttribute('rel', v); }
  /** Die Optionen einer Auswahl in Baumreihenfolge, wie `HTMLSelectElement.options`. */
  get options() {
    return this.tag === 'select' ? [...this.descendants()].filter((n) => n.tag === 'option') : undefined;
  }
  /** @returns {string} */
  get value() {
    // Eine Auswahl ohne gesetzten Wert hat den der gewaehlten Option, sonst den
    // der ersten, die nicht gesperrt ist (auch nicht ueber ihre <optgroup>) - wie im
    // Browser; sind alle gesperrt, ist nichts gewaehlt. Ein gesetzter Wert steht als Attribut.
    if (this.tag === 'select' && !this.hasAttribute('value')) {
      const options = [...this.descendants()].filter((n) => n.tag === 'option');
      const pick = options.find((o) => o.hasAttribute('selected')) ?? options.find((o) => !o.disabled && !o.closest('optgroup[disabled]'));
      return pick ? (pick.getAttribute('value') ?? pick.textContent) : '';
    }
    return this.getAttribute('value') ?? '';
  }
  set value(v) {
    // Wie im Browser: ein leerer Wert leert die Auswahl eines Datei-Inputs.
    if (this.tag === 'input' && this.getAttribute('type') === 'file' && String(v ?? '') === '') /** @type {any} */ (this).files = [];
    this.setAttribute('value', v);
  }
  // Der Vorgabewert wie im Browser: bei einem Textfeld sein Inhalt, sonst das
  // Attribut `value` (lit bindet so den Inhalt eines <textarea>, `.defaultValue=`).
  get defaultValue() { return this.tag === 'textarea' ? this.textContent : (this.getAttribute('value') ?? ''); }
  set defaultValue(v) {
    if (this.tag === 'textarea') this.textContent = String(v ?? '');
    else this.setAttribute('value', v);
  }
  get tabIndex() { return Number(this.getAttribute('tabindex') ?? -1); }
  set tabIndex(v) { this.setAttribute('tabindex', v); }
  /** @returns {string} */
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) { this.detachChildren(); const text = String(v ?? ''); if (text) this.appendChild(new FakeText(text)); }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  /** Das Markup der Kinder, serialisiert. */
  /** @returns {string} */
  get innerHTML() { return (this.content ?? this).childNodes.map((/** @type {FakeNode} */ n) => n.outerHTML).join(''); }
  /**
   * Zuweisen wirft wie die Lint-Regel der App - ausser an einem <template>:
   * dort parst lit-html seine Vorlage (Marken als Kommentare), und nur dort.
   */
  set innerHTML(v) {
    if (!this.content) throw new Error('fake-dom: innerHTML zuweisen gibt es in der App nicht (insertAdjacentHTML/replaceChildren)');
    this.content.replaceChildren(...parseNodes(String(v ?? ''), this.ownerDocument, { comments: true }));
  }
  get outerHTML() {
    const attrs = [...this.attrs].map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${escapeAttr(v)}"`)).join('');
    return VOID_TAGS.has(this.tag) ? `<${this.tag}${attrs}>` : `<${this.tag}${attrs}>${this.innerHTML}</${this.tag}>`;
  }

  get offsetWidth() { return this.getBoundingClientRect().width; }
  get offsetHeight() { return this.getBoundingClientRect().height; }
  get clientWidth() { return this.getBoundingClientRect().width; }
  get clientHeight() { return this.getBoundingClientRect().height; }
  // Die Inhaltsgroesse eines Ports: was der Fall in `rectOf` als
  // scrollHeight/scrollWidth vorgibt, sonst die eigene Groesse (nichts zu rollen).
  get scrollHeight() { return this.ownerDocument.rectOf(this)?.scrollHeight ?? this.getBoundingClientRect().height; }
  get scrollWidth() { return this.ownerDocument.rectOf(this)?.scrollWidth ?? this.getBoundingClientRect().width; }

  get classList() {
    const el = this;
    const list = () => [...el.classes];
    const write = (/** @type {string[]} */ names) => el.setAttribute('class', [...new Set(names)].join(' '));
    const api = {
      contains: (/** @type {string} */ c) => el.classes.has(c),
      add: (/** @type {string[]} */ ...cs) => write([...list(), ...cs]),
      remove: (/** @type {string[]} */ ...cs) => write(list().filter((c) => !cs.includes(c))),
      toggle: (/** @type {string} */ c, /** @type {boolean | undefined} */ force) => {
        const on = force ?? !el.classes.has(c);
        if (on) api.add(c); else api.remove(c);
        return on;
      },
      get length() { return el.classes.size; },
      [Symbol.iterator]: () => list()[Symbol.iterator](),
    };
    return /** @type {typeof api & Record<number, string>} */ (new Proxy(api, { get: (t, k) => (typeof k === 'string' && /^\d+$/.test(k) ? list()[Number(k)] : /** @type {any} */ (t)[k]) }));
  }

  /** @param {string} name */
  getAttribute(name) { return this.attrs.get(String(name).toLowerCase()) ?? null; }
  /** @param {string} name @param {unknown} value */
  setAttribute(name, value) { this.attrs.set(String(name).toLowerCase(), String(value)); }
  /** @param {string} name */
  hasAttribute(name) { return this.attrs.has(String(name).toLowerCase()); }
  /** @param {string} name */
  removeAttribute(name) { this.attrs.delete(String(name).toLowerCase()); }
  /** @param {string} name @param {boolean} [force] */
  toggleAttribute(name, force) {
    const key = String(name).toLowerCase();
    const on = force ?? !this.attrs.has(key);
    if (on) this.attrs.set(key, this.attrs.get(key) ?? ''); else this.attrs.delete(key);
    return on;
  }
  getAttributeNames() { return [...this.attrs.keys()]; }
  hasAttributes() { return this.attrs.size > 0; }

  /** @param {boolean} [deep] @returns {FakeElement} */
  cloneNode(deep = false) {
    const copy = new FakeElement(this.tagName, this.ownerDocument);
    copy.isFragment = this.isFragment;
    for (const [k, v] of this.attrs) copy.attrs.set(k, v);
    if (deep) {
      for (const child of this.childNodes) copy.appendChild(child.cloneNode(true));
      if (this.content && copy.content) for (const child of this.content.childNodes) copy.content.appendChild(child.cloneNode(true));
    }
    return copy;
  }

  /** Ein leeres Fragment im Dokument `doc`. @param {FakeDocument} doc */
  static fragment(doc) {
    const frag = new FakeElement('#root', doc);
    frag.isFragment = true;
    return frag;
  }

  /** @param {string} sel */
  matches(sel) { return splitTop(sel).some((s) => matchesComplex(s, this, liveState)); }
  /** @param {string} sel @returns {FakeElement | null} */
  closest(sel) {
    for (let up = /** @type {FakeElement | null} */ (this); up; up = up.parentElement) if (up.matches(sel)) return up;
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
  querySelectorAll(sel) { return queryAll(this, sel); }
  /** @param {string} sel @returns {FakeElement | null} */
  querySelector(sel) { return queryAll(this, sel)[0] ?? null; }
  /** @param {string} tag */
  getElementsByTagName(tag) { return this.querySelectorAll(tag); }
  /** @param {unknown} el */
  contains(el) {
    for (let up = /** @type {any} */ (el); up; up = up.parentElement) if (up === this) return true;
    return false;
  }

  /** Kinder loesen: liegt der Fokus darin, faellt er auf <body> (wie im Browser). */
  detachChildren() {
    const doc = this.ownerDocument;
    for (const child of this.childNodes) {
      if (child instanceof FakeElement && doc.activeElement && child.contains(doc.activeElement)) doc.activeElement = doc.body;
      child.parentElement = null;
    }
    this.childNodes = [];
  }
  /** @param {FakeNode} node */
  removeChild(node) {
    const doc = this.ownerDocument;
    if (node instanceof FakeElement && doc.activeElement && node.contains(doc.activeElement)) doc.activeElement = doc.body;
    const at = this.childNodes.indexOf(node);
    if (at > -1) this.childNodes.splice(at, 1);
    node.parentElement = null;
    return node;
  }
  /** @param {unknown} node @returns {FakeNode} */
  static nodeOf(node) {
    return node instanceof FakeElement || node instanceof FakeText || node instanceof FakeComment ? node : new FakeText(/** @type {any} */ (node)?.textContent ?? node);
  }
  /**
   * @template T
   * @param {T} node
   * @param {FakeNode | null} [ref]
   * @returns {T}
   */
  insertBefore(node, ref = null) {
    const child = FakeElement.nodeOf(node);
    // Ein Fragment gibt seine Kinder ab und bleibt leer zurueck (wie im Browser).
    if (child instanceof FakeElement && child.isFragment) {
      for (const n of [...child.childNodes]) this.insertBefore(n, ref);
      return /** @type {any} */ (child);
    }
    if (child.parentElement) child.parentElement.removeChild(child);
    // Eingefuegt gehoert der Knoten diesem Dokument (adoptNode): lit-html baut
    // seine Knoten im Dokument, das beim Laden galt, nicht in dem der Buehne.
    if (child instanceof FakeElement && child.ownerDocument !== this.ownerDocument) child.adopt(this.ownerDocument);
    child.parentElement = this;
    const at = ref ? this.childNodes.indexOf(ref) : -1;
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child);
    return /** @type {any} */ (child);
  }
  /** Wie insertBefore, ohne den Knoten zu loesen (der Fokus bleibt). @param {FakeElement} node @param {FakeNode | null} ref */
  moveBefore(node, ref) {
    const from = node.parentElement?.childNodes.indexOf(node) ?? -1;
    if (from > -1) node.parentElement?.childNodes.splice(from, 1);
    node.parentElement = this;
    const at = ref ? this.childNodes.indexOf(ref) : -1;
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
  }
  /** @template T @param {T} node @returns {T} */
  appendChild(node) { return this.insertBefore(node, null); }
  /** Dieses Element samt Teilbaum gehoert ab jetzt `doc`. @param {FakeDocument} doc */
  adopt(doc) {
    this.ownerDocument = doc;
    for (const child of this.childNodes) if (child instanceof FakeElement) child.adopt(doc);
    if (this.content) this.content.adopt(doc);
  }
  /** @param {any[]} nodes */
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  /** @param {any[]} nodes */
  prepend(...nodes) { const first = this.childNodes[0] ?? null; for (const n of nodes) this.insertBefore(n, first); }
  /** @param {any[]} nodes */
  before(...nodes) { for (const n of nodes) this.parentElement?.insertBefore(n, this); }
  /** @param {any[]} nodes */
  after(...nodes) { const next = this.parentElement?.childNodes[this.parentElement.childNodes.indexOf(this) + 1] ?? null; for (const n of nodes) this.parentElement?.insertBefore(n, next); }
  /** @param {any[]} nodes */
  replaceChildren(...nodes) {
    // Neue Optionen, neue Wahl: der Wert einer Auswahl haengt im Browser an der
    // gewaehlten Option und geht mit ihr.
    if (this.tag === 'select') this.removeAttribute('value');
    this.detachChildren();
    this.append(...nodes);
  }
  /** @param {any[]} nodes */
  replaceWith(...nodes) { const parent = this.parentElement; if (!parent) return; this.before(...nodes); parent.removeChild(this); }
  remove() { this.parentElement?.removeChild(this); }

  /** @param {string} position @param {string} html */
  insertAdjacentHTML(position, html) {
    const nodes = parseNodes(html, this.ownerDocument);
    if (position === 'beforeend') this.append(...nodes);
    else if (position === 'afterbegin') this.prepend(...nodes);
    else if (position === 'beforebegin') this.before(...nodes);
    else if (position === 'afterend') this.after(...nodes);
    else throw new Error(`insertAdjacentHTML: ${position}`);
  }
  /** @param {InsertPosition} position @param {FakeElement} el */
  insertAdjacentElement(position, el) {
    if (position === 'beforeend') this.append(el);
    else if (position === 'afterbegin') this.prepend(el);
    else if (position === 'beforebegin') this.before(el);
    else if (position === 'afterend') this.after(el);
    else throw new Error(`insertAdjacentElement: ${position}`);
    return el;
  }

  /** @param {string} type @param {FakeListener} fn @param {{ signal?: AbortSignal | null, once?: boolean, capture?: boolean } | boolean} [opts] */
  addEventListener(type, fn, opts) {
    const options = typeof opts === 'object' ? opts : {};
    if (options.signal?.aborted) return;
    const capture = typeof opts === 'boolean' ? opts : Boolean(options.capture);
    const run = options.once || capture ? (/** @type {any} */ event) => { if (options.once) this.removeEventListener(type, run); return callListener(fn, event); } : fn;
    if (capture) CAPTURING.add(run);
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), run]);
    options.signal?.addEventListener?.('abort', () => this.removeEventListener(type, run), { once: true });
  }
  /** @param {string} type @param {FakeListener} fn */
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn)); }
  /**
   * Ein Ereignis an diesem Element, wie der Browser es fuehrt: erst die Erfassungsphase von
   * oben bis zum Elternteil (Zuhoerer mit `capture`), dann das Element selbst, dann der
   * Aufstieg zu den Vorfahren (`bubbles: false` haelt ihn an; Zuhoerer mit `capture` laufen
   * dort nicht noch einmal). `stopPropagation()` haelt jede Phase an. Ein Handler `on<typ>`
   * am Element laeuft mit. Gibt die Rueckgaben der Zuhoerer zurueck.
   * @param {FakeEvent} event
   */
  dispatchEvent(event) {
    // A real Event (`new CustomEvent(...)` in the app) keeps these as read-only getters on its
    // prototype: they get own, writable properties, so the walk below can set them.
    if ('target' in event && !Object.hasOwn(event, 'target')) {
      const own = /** @param {unknown} value */ (value) => ({ value, writable: true, configurable: true });
      Object.defineProperties(event, {
        target: own(/** @type {any} */ (event).target),
        currentTarget: own(null),
        defaultPrevented: own(false),
        preventDefault: own(() => { event.defaultPrevented = true; }),
        stopPropagation: own(() => { event.stopped = true; }),
      });
    }
    const ev = Object.assign(event, { target: event.target ?? this, defaultPrevented: Boolean(event.defaultPrevented) });
    ev.preventDefault ??= () => { ev.defaultPrevented = true; };
    ev.stopPropagation ??= () => { ev.stopped = true; };
    /** @type {unknown[]} */
    const results = [];
    /** @type {FakeElement[]} */
    const above = [];
    for (let up = this.parentElement; up; up = up.parentElement) above.unshift(up);
    for (const up of above) {
      if (ev.stopped) break;
      ev.currentTarget = up;
      for (const fn of up.listeners.get(ev.type) ?? []) if (CAPTURING.has(fn)) results.push(callListener(fn, ev));
    }
    for (let up = /** @type {FakeElement | null} */ (ev.stopped ? null : this); up && !ev.stopped; up = ev.bubbles === false ? null : up.parentElement) {
      ev.currentTarget = up;
      for (const fn of up.listeners.get(ev.type) ?? []) if (up === this || !CAPTURING.has(fn)) results.push(callListener(fn, ev));
      const handler = /** @type {any} */ (up)[`on${ev.type}`];
      if (typeof handler === 'function') results.push(handler.call(up, ev));
    }
    this.lastDispatch = results;
    return !ev.defaultPrevented;
  }
  click() { this.dispatchEvent({ type: 'click', detail: 1, button: 0 }); }
  /** Markiert den Inhalt eines Felds - ohne Wirkung, die ein Test saehe. */
  select() {}
  /**
   * Wie HTMLFormElement.requestSubmit(): ein abbrechbares, aufsteigendes
   * `submit` am Formular. Die Constraint-Pruefung des Browsers laeuft hier nur
   * mit `novalidate` gleich (das tragen die Formulare, die es nutzen); ohne
   * wirft der Aufruf, statt still anders zu senden als der Browser.
   */
  requestSubmit() {
    if (this.tagName !== 'FORM') throw new TypeError('requestSubmit gibt es nur am Formular');
    if (!this.hasAttribute('novalidate')) throw new Error('fake-dom: requestSubmit ohne novalidate pruefte der Browser erst - hier nicht nachgebaut');
    this.dispatchEvent({ type: 'submit', bubbles: true, cancelable: true });
  }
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
  scrollTo() {}
  /** @param {unknown} keyframes @param {unknown} timing */
  animate(keyframes, timing) {
    const anim = { keyframes, timing, playState: 'running', cancel() {}, finish() {}, finished: Promise.resolve(), onfinish: null };
    this.ownerDocument.animations.push({ el: this, keyframes, timing });
    this.ownerDocument.onAnimate?.(this);
    return anim;
  }
  getAnimations() { return []; }
  showPopover() { this.setAttribute('data-popover-open', ''); }
  hidePopover() { this.removeAttribute('data-popover-open'); }
}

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
    this.visibilityState = 'visible';
    this.hidden = false;
    /** Die Seite ist weg (die Buehne abgeraeumt): kein Element haengt mehr im Dokument. */
    this.closed = false;
    /** @type {unknown[]} */
    this.styleSheets = [];
    this.documentElement = new FakeElement('html', this);
    this.head = this.documentElement.appendChild(new FakeElement('head', this));
    this.body = this.documentElement.appendChild(new FakeElement('body', this));
    /** @type {FakeElement | null} */
    this.activeElement = this.body;
    /** Das Dokument als Ereignisziel: Zuhoerer am Dokument stehen an <html>. */
    this.listeners = this.documentElement.listeners;
  }

  /** @param {string} tag */
  createElement(tag) { return new FakeElement(tag, this); }
  /** @param {string} _ns @param {string} tag */
  createElementNS(_ns, tag) { return new FakeElement(tag, this); }
  /** @param {unknown} text */
  createTextNode(text) { return new FakeText(text); }
  createDocumentFragment() { return FakeElement.fragment(this); }
  /** @param {unknown} data */
  createComment(data) { return new FakeComment(data); }
  /** @template {FakeNode} T @param {T} node @param {boolean} [deep] @returns {T} */
  importNode(node, deep = false) {
    const copy = /** @type {any} */ (node).cloneNode(deep);
    if (copy instanceof FakeElement) copy.adopt(this);
    return copy;
  }
  /**
   * Ein TreeWalker ueber Elemente (whatToShow 1) und Kommentare (128) - die
   * Masken, mit denen lit-html seine Marken in einer Vorlage findet.
   * @param {FakeElement | FakeDocument} root @param {number} [whatToShow]
   */
  createTreeWalker(root, whatToShow = 0xFFFFFFFF) {
    const shows = (/** @type {FakeNode} */ n) => ((n.nodeType === 1 && (whatToShow & 1)) || (n.nodeType === 3 && (whatToShow & 4)) || (n.nodeType === 8 && (whatToShow & 128)));
    const walker = {
      /** @type {any} */
      currentNode: root,
      nextNode() {
        const top = walker.currentNode instanceof FakeDocument ? walker.currentNode.documentElement : walker.currentNode;
        /** @type {FakeNode | null} */
        let node = top;
        for (;;) {
          if (node instanceof FakeElement && node.childNodes.length) node = node.childNodes[0];
          else {
            while (node && node !== root && !node.nextSibling) node = node.parentElement;
            if (!node || node === root) return null;
            node = node.nextSibling;
          }
          if (node && shows(node)) { walker.currentNode = node; return node; }
          if (!node) return null;
        }
      },
    };
    return walker;
  }
  /** @param {string} id */
  getElementById(id) { return this.documentElement.querySelector(`#${id}`); }
  /** @param {string} sel */
  querySelector(sel) { return this.documentElement.querySelector(sel); }
  /** @param {string} sel */
  querySelectorAll(sel) { return this.documentElement.querySelectorAll(sel); }
  /** @param {string} type @param {FakeListener} fn @param {any} [opts] */
  addEventListener(type, fn, opts) { this.documentElement.addEventListener(type, fn, opts); }
  /** @param {string} type @param {FakeListener} fn */
  removeEventListener(type, fn) { this.documentElement.removeEventListener(type, fn); }
  /** Ein Ereignis am Dokument selbst (steigt nicht weiter). @param {FakeEvent} event */
  dispatchEvent(event) { return this.documentElement.dispatchEvent(Object.assign(event, { target: event.target ?? this, bubbles: false })); }
  /** @param {unknown} el */
  contains(el) { return this.documentElement.contains(el); }
}

/**
 * Markup in Knoten (Elemente und Textknoten, ohne Elternteil).
 * @param {string} html
 * @param {FakeDocument} doc
 * @param {{ comments?: boolean }} [opts] Kommentare behalten (nur die Vorlage von lit-html)
 * @returns {FakeNode[]}
 */
export function parseNodes(html, doc, { comments = false } = {}) {
  const root = new FakeElement('#root', doc);
  /** Offene Elemente; Kinder kommen in `into` (bei <template> sein Inhalt). @type {Array<{ el: FakeElement, into: FakeElement }>} */
  const stack = [{ el: root, into: root }];
  const re = /<!--[\s\S]*?-->|<\?[^>]*>|<\/([a-zA-Z][\w-]*)\s*>|<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const m of String(html).matchAll(re)) {
    const top = stack[stack.length - 1].into;
    // Kommentare nur auf Wunsch (die Vorlage von lit-html): `<?...>` ist wie
    // im HTML-Parser ein Kommentar ohne die spitzen Klammern.
    if (m[0].startsWith('<!--') || m[0].startsWith('<?')) {
      if (comments) top.appendChild(new FakeComment(m[0].startsWith('<!--') ? m[0].slice(4, -3) : m[0].slice(1, -1)));
      continue;
    }
    if (m[1]) {
      const tag = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].el.tagName === tag) { stack.length = i; break; }
      }
      continue;
    }
    if (m[2]) {
      const el = new FakeElement(m[2], doc);
      for (const a of m[3].matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        el.attrs.set(a[1].toLowerCase(), decodeEntities(a[2] ?? a[3] ?? a[4] ?? ''));
      }
      el.parentElement = top;
      top.childNodes.push(el);
      if (!m[4] && !VOID_TAGS.has(m[2].toLowerCase())) stack.push({ el, into: el.content ?? el });
      continue;
    }
    if (m[5] && m[5].trim()) top.appendChild(new FakeText(decodeEntities(m[5])));
  }
  const nodes = root.childNodes;
  for (const n of nodes) n.parentElement = null;
  return nodes;
}

/** @type {FakeDocument | null} */
let looseDoc = null;

/**
 * Markup als Baum unter einer Wurzel (`#root`, kein Element des Dokuments) -
 * fuer die Kaskade und fuer Faelle, die nur Markup lesen.
 * @param {string} html
 * @param {FakeDocument} [doc]
 * @returns {FakeElement}
 */
export function parseHtml(html, doc) {
  const owner = doc ?? (looseDoc ??= new FakeDocument());
  const root = new FakeElement('#root', owner);
  root.append(...parseNodes(html, owner));
  return root;
}

/**
 * Ein freies Element (ohne Dokument-Baum) mit eigenen Feldern - fuer einen
 * Knopf, ein Ziel, einen Halter, den ein Fall der Seite reicht. `extra`
 * ueberschreibt Methoden und Getter am Element.
 * @param {Record<string, any>} [extra]
 * @param {{ tag?: string, doc?: FakeDocument }} [opts]
 * @returns {any} ein FakeElement; `any`, damit ein Fall jedes Feld ersetzen darf
 */
export function element(extra = {}, { tag = 'div', doc } = {}) {
  const el = new FakeElement(tag, doc ?? /** @type {any} */ (globalThis.document instanceof FakeDocument ? globalThis.document : (looseDoc ??= new FakeDocument())));
  for (const [key, value] of Object.entries(extra)) {
    if (key === 'dataset') { for (const [k, v] of Object.entries(value ?? {})) if (v != null) el.dataset[k] = v; continue; }
    // Ein Attribut mit Setter (id, hidden, textContent ...) bleibt ein Attribut; alles andere ersetzt das Feld.
    let proto = Object.getPrototypeOf(el);
    while (proto && !Object.getOwnPropertyDescriptor(proto, key)) proto = Object.getPrototypeOf(proto);
    if (proto && Object.getOwnPropertyDescriptor(proto, key)?.set) /** @type {any} */ (el)[key] = value;
    else Object.defineProperty(el, key, { value, configurable: true, writable: true, enumerable: true });
  }
  return /** @type {any} */ (el);
}
