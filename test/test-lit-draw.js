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
 *          Measured (15.12.2026): 126 files draw through `draw()`. Two of
 *          them look for the `<i data-lucide>` they drew afterwards, on
 *          purpose: the task and shopping lists draw their icons in sight
 *          order (R20/R22, `drawIconsInSightOrder` in utils/stagger.ts,
 *          `drawRowIcons` in utils/row-fill.ts), so they pass
 *          `{ icons: false }` (on the list draw: held by test:tasks-page and
 *          test:shopping-readonly-ui; the elementsOf rows of their first
 *          build are reached by no node harness). The three places that set `data-lucide`
 *          by hand build the element with createElement, or remove
 *          `i[data-lucide], svg.lucide` alike. A caller's own `createIcons`
 *          after a draw stays harmless: the scoped createIcons
 *          (public/lucide-scope.js) replaces an `svg[data-lucide]` with the
 *          same SVG again. The `scoped` mark is checked against the real file.
 *
 * Runs the real `draw()` on the fake DOM of the browser loader (lit-html draws
 * there, test/lit-document.mjs) with a stand-in for `lucide.createIcons` that
 * replaces `[data-lucide]` under `el`, as the scoped Lucide of the app does.
 * Run: npm run test:lit-draw
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { html } from 'lit-html';
import { FakeDocument, FakeElement } from './fake-dom.js';
import { draw, elementsOf } from '../public/utils/lit-draw.ts';
import { deferredReveal } from '../public/utils/swipe-reveal.ts';
import { REVEAL_ATTR, deferredRevealHtml } from '../public/utils/swipe-row.ts';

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

test('draw(..., { icons: false }) and elementsOf(..., { icons: false }) leave the placeholders to a caller that draws them in sight order', () => {
  // The task and shopping lists (R20/R22): their rows keep `<i data-lucide>`
  // for drawIconsInSightOrder (utils/stagger.ts) and drawRowIcons (utils/row-fill.ts).
  const host = stage();
  draw(host, html`<li><i data-lucide="check"></i></li>`, 'replace', { icons: false });
  const [row] = elementsOf(html`<li><i data-lucide="grip-vertical"></i></li>`, /** @type {any} */ (new FakeDocument()), { icons: false });
  assert.equal(scopes.length, 0, 'createIcons ran although the caller owns its icons');
  assert.deepEqual(icons(host), ['i:check']);
  assert.deepEqual(icons(row), ['i:grip-vertical']);
});

// deferredReveal() (public/utils/swipe-reveal.ts, #3338): the lit twin of
// deferredRevealHtml() in utils/swipe-row.ts. A swipe panel's content waits in
// a <template data-swipe-reveal> until the first swipe; expandSwipeReveals()
// materialises its icons then (R22), so the draw must leave them alone.

/** @param {any} tpl the children of a template's content, without lit's comment markers */
const contentOf = (tpl) => tpl.content.childNodes.filter((/** @type {any} */ n) => n.nodeType !== 8).map((/** @type {any} */ n) => n.outerHTML);

test('deferredReveal(): the content waits in a <template data-swipe-reveal>, its icons stay placeholders', () => {
  const host = stage();
  draw(host, html`<div class="swipe-reveal"><i data-lucide="grip-vertical"></i>${deferredReveal(html`<i data-lucide="check" class="icon-xl" aria-hidden="true"></i><span>Done</span>`)}</div>`);
  const tpl = host.querySelector('template');
  assert.ok(tpl, 'no <template> drawn');
  assert.ok(tpl.hasAttribute(REVEAL_ATTR), `the template lacks ${REVEAL_ATTR}: expandSwipeReveals() would never find it`);
  assert.deepEqual(icons(host), ['svg:grip-vertical'], 'the icons outside the template arrive materialised, nothing inside it is in the tree');
  assert.equal(placeholders(tpl.content), 1, 'the held-back icon was materialised at draw time; expandSwipeReveals() owns it');
  assert.ok(!scopes.includes(tpl.content), 'createIcons ran on the held-back content');
});

test('deferredReveal() draws what deferredRevealHtml() parses: the same element, attribute and content', () => {
  const inner = '<i data-lucide="check" class="icon-xl" aria-hidden="true"></i><span>Done</span>';
  const fromString = stage();
  fromString.insertAdjacentHTML('afterbegin', deferredRevealHtml(inner));
  const fromLit = stage();
  draw(fromLit, html`${deferredReveal(html`<i data-lucide="check" class="icon-xl" aria-hidden="true"></i><span>Done</span>`)}`);
  const a = fromString.querySelector('template');
  const b = fromLit.querySelector('template');
  assert.ok(a && b, 'one of the two ways drew no <template>');
  assert.deepEqual(b.getAttributeNames(), a.getAttributeNames());
  assert.equal(b.getAttribute(REVEAL_ATTR), a.getAttribute(REVEAL_ATTR));
  assert.deepEqual(contentOf(b), contentOf(a));
});

test('deferredReveal() belongs in child position', () => {
  assert.throws(() => draw(stage(), html`<div ${deferredReveal(html`<span>x</span>`)}></div>`), /child position/);
});

test('the real public/lucide-scope.js marks its createIcons `scoped`, and draw() materialises through it', async () => {
  // Without the mark draw() would quietly materialise nothing and every other
  // case here would stay green on the stand-in. So: the real file, on a
  // minimal Lucide with the three members the patch needs.
  const doc = new FakeDocument();
  /** @type {unknown[]} */
  const unscoped = [];
  const bundle = {
    createIcons: (/** @type {unknown} */ opts) => { unscoped.push(opts); },
    createElement: () => doc.createElement('svg'),
    icons: { Pencil: [] },
  };
  const g = /** @type {any} */ (globalThis);
  const hadWindow = 'window' in g;
  const windowBefore = g.window;
  g.window = { lucide: bundle };
  g.lucide = bundle;
  // The patch copies the placeholder's attributes through `node.attributes`;
  // the fake DOM only has getAttributeNames(). Lent for this case alone.
  Object.defineProperty(FakeElement.prototype, 'attributes', {
    configurable: true,
    get() { return this.getAttributeNames().map((/** @type {string} */ name) => ({ name, value: this.getAttribute(name) })); },
  });
  try {
    // Imported once in this suite: the patch runs on the Lucide set up above.
    await import('../public/lucide-scope.js');
    assert.equal(/** @type {any} */ (bundle.createIcons).scoped, true, 'lucide-scope.js no longer marks its createIcons `scoped`');
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    draw(/** @type {any} */ (host), html`<button><i data-lucide="pencil" class="btn__icon"></i></button>`);
    assert.deepEqual(icons(host), ['svg:pencil'], 'draw() did not materialise through the real scoped createIcons');
    assert.equal(unscoped.length, 0, 'the bundled, unscoped createIcons ran');
  } finally {
    delete (/** @type {any} */ (FakeElement.prototype)).attributes;
    if (hadWindow) g.window = windowBefore;
    else delete g.window;
  }
});
