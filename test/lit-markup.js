/**
 * Modul: Test-Infrastruktur - was ein lit-html-Template zeichnet, als Markup.
 * Zweck: Renderer der Seiten geben seit Phase 4 (Schritt 2c) ein Template
 *        statt eines Strings zurueck. `markupOf(value)` zeichnet es mit dem
 *        echten lit-html in einen test/fake-dom.js-Baum und gibt das Markup
 *        zurueck, das der Browser an dieser Stelle zeigt - ohne die Marken von
 *        lit-html (Kommentare), so wie der Golden Master es liest. Ein String
 *        (ein Renderer, der noch nicht umgestellt ist) kommt unveraendert
 *        zurueck, `nothing`/null/undefined als ''.
 * GRENZEN: Leerraum zwischen Tags faellt weg (fake-dom), Text in Elementen
 *        behaelt seinen. Ein Template wird bei jedem Aufruf frisch gezeichnet.
 *        lit-html muss vorher ueber test/test-browser-loader.mjs geladen sein
 *        (jede Seite, die ein Template liefert, hat das getan).
 * Ausfuehren: keine eigene Suite - Helfer der Seiten-Suiten.
 */
import { litDocument } from './lit-document.mjs';

const RENDER = Symbol.for('yuvomi.test.litRender');
const COMMENT_NODE = 8;

/**
 * Eine Kopie des Knotens ohne Kommentarknoten (die Marken von lit-html) - als
 * Baum, nicht per Regex ueber das Markup: der Serialisierer kennt die Grenzen
 * der Knoten, ein Muster ueber den Text nicht. Das Original bleibt, wie es ist.
 * @param {any} node
 * @returns {any}
 */
function withoutComments(node) {
  if (typeof node?.cloneNode !== 'function') return node;
  const copy = node.cloneNode(true);
  /** @param {any} parent */
  const strip = (parent) => {
    for (const child of [...(parent.childNodes ?? [])]) {
      if (child.nodeType === COMMENT_NODE) parent.removeChild(child);
      else strip(child);
    }
  };
  strip(copy);
  return copy;
}

/**
 * @param {unknown} value ein Template, ein Markup-String, `nothing`, null
 * @returns {string}
 */
export function markupOf(value) {
  if (typeof value === 'string') return value;
  if (value == null || typeof value === 'symbol') return '';
  const render = /** @type {any} */ (globalThis)[RENDER];
  if (typeof render !== 'function') throw new Error('lit-markup: lit-html ist nicht ueber test/test-browser-loader.mjs geladen');
  // Direktiven (repeat) und foreign() lesen `document` zur Laufzeit: waehrend
  // des Zeichnens gilt das von lit-html (eine Suite mit test/mini-dom.js als
  // `document` bekaeme sonst Knoten eines anderen Baums).
  const own = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  try {
    const frag = litDocument.createDocumentFragment();
    render(value, frag, { creationScope: litDocument });
    return withoutComments(frag).innerHTML;
  } finally {
    if (own) Object.defineProperty(globalThis, 'document', own);
    else delete (/** @type {any} */ (globalThis)).document;
  }
}

/**
 * Ruft `fn` mit dem Dokument von lit-html als `document`: fuer einen Renderer,
 * der fertige Knoten liefert (`elementsOf()` ohne eigenes Dokument), in einer
 * Suite, deren `document` eine andere Attrappe ist (test/mini-dom.js). Synchron.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function inLitDocument(fn) {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    if (own) Object.defineProperty(globalThis, 'document', own);
    else delete (/** @type {any} */ (globalThis)).document;
  }
}

/** Das Dokument von lit-html: fuer Attrappen, die ein `ownerDocument` brauchen, in das gezeichnet wird. */
export { litDocument };

/**
 * Das Markup von Knoten, die eine Seite einer Attrappe reicht (`replaceChildren(frag)`,
 * `prepend(frag)`): ein Fragment zaehlt mit seinen Kindern, Marken von lit-html fallen weg.
 * @param {unknown[]} nodes
 * @returns {string}
 */
export function nodesMarkup(nodes) {
  return nodes.map((node) => {
    if (typeof node === 'string') return node;
    const n = /** @type {any} */ (node);
    if (n?.nodeType === COMMENT_NODE) return '';
    const bare = withoutComments(n);
    return bare?.isFragment ? bare.innerHTML : (bare?.outerHTML ?? bare?.textContent ?? '');
  }).join('');
}

/**
 * Was ein Dialog in seinen Rumpf zeichnet, der mit `openModal({ mount })` aufgeht
 * (docs/frontend-templates.md, "The dialog: `mount` and the signal"): `mount`
 * bekommt einen leeren Rumpf aus dem Dokument von lit-html, das Ergebnis ist
 * sein Markup ohne die Marken von lit-html - an der Stelle, an der eine Attrappe
 * vorher `config.content` las. Ein Dialog mit `content` liefert diesen String.
 * @param {{ content?: unknown, mount?: (body: any, lifecycle: { signal: AbortSignal }) => unknown }} config
 * @returns {string}
 */
export function mountedMarkup(config) {
  if (typeof config?.mount !== 'function') return typeof config?.content === 'string' ? config.content : '';
  const own = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: litDocument, configurable: true, writable: true });
  try {
    const body = litDocument.createElement('div');
    config.mount(body, { signal: new AbortController().signal });
    return withoutComments(body).innerHTML;
  } finally {
    if (own) Object.defineProperty(globalThis, 'document', own);
    else delete (/** @type {any} */ (globalThis)).document;
  }
}

/**
 * Laesst einen test/mini-dom.js-Baum Knoten von lit-html annehmen: das
 * `ownerDocument` jedes Mini-Elements ist das von lit-html (dort zeichnen
 * `draw()`/`elementsOf()`), und `append`/`appendChild` nehmen einen fremden
 * Knoten als das Markup, fuer das er steht - wie `insertAdjacentHTML`. Ein
 * eigenes Dokument (`el.ownerDocument = doc`) bleibt setzbar. Einmal je Prozess.
 * @param {{ MiniElement: any, MiniText: any }} miniDom
 */
export function miniDomTakesLitNodes({ MiniElement, MiniText }) {
  if (MiniElement.prototype[LIT_ADOPTED]) return;
  MiniElement.prototype[LIT_ADOPTED] = true;
  Object.defineProperty(MiniElement.prototype, 'ownerDocument', {
    get() { return this.ownDocument ?? litDocument; },
    set(doc) { this.ownDocument = doc; },
    configurable: true,
  });
  /** @param {unknown} n */
  const asMarkup = (n) => (typeof n === 'string' || n instanceof MiniElement || n instanceof MiniText
    ? n : { outerHTML: nodesMarkup([n]) });
  const append = MiniElement.prototype.append;
  MiniElement.prototype.append = function appendLit(/** @type {unknown[]} */ ...nodes) { append.call(this, ...nodes.map(asMarkup)); };
  const appendChild = MiniElement.prototype.appendChild;
  MiniElement.prototype.appendChild = function appendChildLit(/** @type {unknown} */ node) { appendChild.call(this, asMarkup(node)); return node; };
}
const LIT_ADOPTED = Symbol.for('yuvomi.test.miniDomTakesLitNodes');
