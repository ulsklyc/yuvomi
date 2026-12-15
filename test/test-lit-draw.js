/**
 * Module: what `draw()` (public/utils/lit-draw.ts) hands over - Lucide icons included (#3319)
 * Purpose: a page drawn with lit-html puts its markup in through `draw()`, not
 *          through `insertAdjacentHTML`/`replaceChildren`. The frontend-audit
 *          rule "render functions with several callers materialise their icons
 *          themselves" only sees those two calls, so a lit render function
 *          could emit `<i data-lucide>` and leave `createIcons` to its callers,
 *          and the next caller would show an empty button (the error class of
 *          #668). Instead of teaching a text guard a third insertion point,
 *          `draw()` materialises the icons of what it draws itself: the rule
 *          then holds for every lit page by construction, whoever calls it.
 *
 *          Measured before the change (15.12.2026): 126 files draw through
 *          `draw()`; none of them looks for an `<i data-lucide>` it drew
 *          afterwards (the three places that set `data-lucide` by hand build
 *          the element with createElement, or remove `i[data-lucide], svg.lucide`
 *          alike). A caller's own `createIcons` after a draw stays harmless:
 *          the scoped createIcons (public/lucide-scope.js) replaces an
 *          `svg[data-lucide]` with the same SVG again.
 *
 * Runs the real `draw()` on the fake DOM of the browser loader (lit-html draws
 * there, test/lit-document.mjs) with a stand-in for `lucide.createIcons` that
 * replaces `[data-lucide]` under `el`, as the scoped Lucide of the app does.
 * Run: npm run test:lit-draw
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { html } from 'lit-html';
import { FakeDocument } from './fake-dom.js';
import { draw, elementsOf } from '../public/utils/lit-draw.ts';

/** @type {any[]} */
let scopes = [];

/**
 * The scoped createIcons of public/lucide-scope.js, in short: replace each
 * placeholder under `el`, marked `scoped` as the patch marks it.
 * @param {{ el?: any }} [opts]
 */
function scopedCreateIcons({ el } = {}) {
  scopes.push(el);
  if (!el || typeof el.querySelectorAll !== 'function') return;
  for (const node of el.querySelectorAll('[data-lucide]')) {
    if (node.tagName?.toLowerCase() === 'svg') continue;
    const svg = node.ownerDocument.createElement('svg');
    svg.setAttribute('data-lucide', node.getAttribute('data-lucide'));
    svg.setAttribute('class', `lucide lucide-${node.getAttribute('data-lucide')}`);
    node.replaceWith(svg);
  }
}
scopedCreateIcons.scoped = true;
const lucide = { createIcons: scopedCreateIcons };

beforeEach(() => {
  scopes = [];
  /** @type {any} */ (globalThis).lucide = lucide;
});

afterEach(() => {
  delete (/** @type {any} */ (globalThis)).lucide;
});

/**
 * A stage element in a document of its own, as a page container is.
 * @returns {any} a fake-dom element standing in for an Element
 */
function stage() {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  return host;
}

/** @param {any} root */
const placeholders = (root) => [...root.querySelectorAll('i[data-lucide]')].length;
/** @param {any} root */
const icons = (root) => [...root.querySelectorAll('[data-lucide]')].map((el) => `${el.tagName.toLowerCase()}:${el.getAttribute('data-lucide')}`);

for (const position of /** @type {const} */ (['replace', 'afterbegin', 'beforeend'])) {
  test(`draw(${position}): the icons arrive materialised, no caller has to call createIcons`, () => {
    const host = stage();
    draw(host, html`<button type="button"><i data-lucide="pencil" aria-hidden="true"></i><span>Edit</span></button><i data-lucide=${'trash-2'}></i>`, position);
    assert.equal(placeholders(host), 0, 'draw() left <i data-lucide> placeholders for its callers');
    assert.deepEqual(icons(host), ['svg:pencil', 'svg:trash-2']);
  });
}

for (const position of /** @type {const} */ (['beforebegin', 'afterend'])) {
  test(`draw(${position}): icons drawn next to the target arrive materialised as well`, () => {
    const host = stage();
    const parent = host.parentElement;
    draw(host, html`<p><i data-lucide="info"></i></p>`, position);
    assert.equal(placeholders(parent), 0);
    assert.deepEqual(icons(parent), ['svg:info']);
  });
}

test('draw(): the icons are materialised in the drawn nodes before they are inserted, never by a scan of the target', () => {
  const host = stage();
  host.appendChild(host.ownerDocument.createElement('i')).setAttribute('data-lucide', 'old');
  draw(host, html`<i data-lucide="new"></i>`, 'beforeend');
  assert.equal(scopes.length, 1, 'one createIcons call per draw');
  assert.notEqual(scopes[0], host, 'draw() scanned the target instead of the nodes it drew');
  assert.deepEqual(icons(host), ['i:old', 'svg:new'], 'what was there before is not draw()\'s to touch');
});

test('elementsOf(): the elements a page inserts itself carry materialised icons too', () => {
  const [row] = elementsOf(html`<li><i data-lucide="grip-vertical"></i></li>`, /** @type {any} */ (new FakeDocument()));
  assert.deepEqual(icons(row), ['svg:grip-vertical']);
});

test('draw() never calls an unscoped createIcons: the bundled Lucide 0.469 would scan the whole document', () => {
  // The bundle's createIcons({ icons, nameAttr, attrs }) has no root; only
  // public/lucide-scope.js gives `el` a meaning and marks its version `scoped`.
  /** @type {unknown[]} */
  const calls = [];
  /** @type {any} */ (globalThis).lucide = { createIcons: (/** @type {unknown} */ opts) => calls.push(opts) };
  const host = stage();
  draw(host, html`<i data-lucide="pencil"></i>`);
  assert.deepEqual(calls, [], 'draw() called a createIcons that ignores `el`');
  assert.deepEqual(icons(host), ['i:pencil'], 'without the scoped Lucide the placeholders stay for the caller, as before');
});

test('draw() of markup without icons calls no createIcons at all', () => {
  const host = stage();
  draw(host, html`<p>No icon here</p>`);
  assert.equal(scopes.length, 0);
});

test('draw() without Lucide (no global, as in a node test or before lucide.min.js) still draws the placeholders', () => {
  delete (/** @type {any} */ (globalThis)).lucide;
  const host = stage();
  draw(host, html`<i data-lucide="pencil"></i>`);
  assert.deepEqual(icons(host), ['i:pencil']);
});
