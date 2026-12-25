/**
 * Test: Pfeiltasten in der Erwaehnungsliste eines Kommentars (#3713)
 *
 * Zweck: `@l` oeffnet die Liste der passenden Personen im Kommentarfeld.
 *        ArrowDown/ArrowUp sollen die Auswahl in der Liste bewegen, Enter
 *        fuegt dann die GEWAEHLTE Person ein. Das Feld hoert denselben
 *        Tastendruck zweimal: `keydown` bewegt `active` und zeichnet die
 *        Liste neu, `keyup` ruft `sync()` fuer Pfeiltasten/Home/End, weil der
 *        Cursor sich bei diesen Tasten normalerweise bewegt hat - `sync()`
 *        setzt `active` dabei auf 0 zurueck. Waehrend die Liste offen ist,
 *        verhindert `keydown` mit `preventDefault()` aber genau diese
 *        Cursorbewegung fuer ArrowUp/ArrowDown: ihr `keyup` hat dann nichts
 *        zu lesen, `sync()` haette also nur die eben gewaehlte Zeile wieder
 *        auf die erste zurueckgesetzt.
 *
 * Ausfuehren: npm run test:task-comment-mentions
 */
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
import { installMiniDom } from './mini-dom.js';

installMiniDom();
globalThis.document.documentElement.classList = {
  toggle() {}, add() {}, remove() {}, contains() { return false; },
};

const { __test: detailTest } = await import('../public/components/task-detail.ts');

const USERS = [
  { id: 1, display_name: 'Leo' },
  { id: 2, display_name: 'Lea' },
];

/** Ein Knoten, genug fuer wireMentionSuggest(): addEventListener fuehrt in `.listeners`. */
function node() {
  return {
    attrs: {}, children: [], listeners: {}, className: '',
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(n) { this.children.push(n); return n; },
    replaceChildren() { this.children = []; },
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    remove() {},
  };
}

/** Das Kommentarfeld, wie wireMentionSuggest es liest/schreibt. */
function field(value, selectionStart) {
  return {
    value, selectionStart, listeners: {}, parentElement: node(),
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
    setSelectionRange(s) { this.selectionStart = s; },
    focus() {},
  };
}

test('#3713: ArrowDown behaelt die Wahl ueber keyup hinweg, Enter fuegt die gewaehlte Person ein', () => {
  const vorher = globalThis.document.createElement;
  globalThis.document.createElement = () => node();
  try {
    const f = field('@l', 2);
    detailTest.wireMentionSuggest(f, { users: USERS });
    f.listeners.input[0]({});
    const down = { key: 'ArrowDown', preventDefault() {} };
    f.listeners.keydown[0](down);
    // keyup fuer denselben Tastendruck: die Liste war offen, der Cursor hat
    // sich nicht bewegt - sync() darf die Wahl nicht zuruecksetzen.
    f.listeners.keyup[0]({ key: 'ArrowDown' });
    const enter = { key: 'Enter', preventDefault() {} };
    f.listeners.keydown[0](enter);
    assert.equal(f.value, '@Lea ', 'Enter fuegt die per Pfeiltaste gewaehlte Person ein, nicht die erste');
  } finally {
    globalThis.document.createElement = vorher;
  }
});

test('#3713: ohne Pfeiltaste bleibt sync() unveraendert - ein Klick oder Home/End liest den Cursor neu', () => {
  const vorher = globalThis.document.createElement;
  globalThis.document.createElement = () => node();
  try {
    const f = field('@l', 2);
    detailTest.wireMentionSuggest(f, { users: USERS });
    f.listeners.input[0]({});
    f.listeners.keydown[0]({ key: 'ArrowDown', preventDefault() {} });
    // Home bewegt den Cursor wirklich - an den Anfang des Feldes, aus der
    // Erwaehnung heraus. sync() muss dort schliessen, nicht die Wahl behalten.
    f.selectionStart = 0;
    f.listeners.keyup[0]({ key: 'Home' });
    f.listeners.keydown[0]({ key: 'Enter', preventDefault() {} });
    assert.equal(f.value, '@l', 'die Liste ist zu, Enter fuegt nichts mehr ein');
  } finally {
    globalThis.document.createElement = vorher;
  }
});
