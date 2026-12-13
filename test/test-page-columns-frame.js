/**
 * Test: the lit twin of the page columns (public/utils/page-columns-frame.ts) draws what the
 * string helper renderPageColumns() (public/utils/page-layout.js) builds: the same elements,
 * classes and order. The test document of lit-markup.js drops the text nodes that are only
 * white space, so the comparison closes up the space between tags; the line breaks themselves
 * hold the golden masters of the pages drawn in a browser (test:page-golden).
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-page-columns-frame.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markupOf as litMarkup } from './lit-markup.js';

/** @param {unknown} value */
const markupOf = (value) => litMarkup(value).replace(/>\s+</g, '><');

const { renderPageColumns } = await import('../public/utils/page-layout.js');
const { pageColumnsFrame } = await import('../public/utils/page-columns-frame.ts');
const { html, nothing } = await import('lit-html');

test('without a rail: one main column, as the helper', () => {
  assert.equal(
    markupOf(pageColumnsFrame({ main: html`<section id="a">A &amp; B</section>` })),
    renderPageColumns({ main: '<section id="a">A &amp; B</section>' }).replace(/>\s+</g, '><'),
  );
  assert.doesNotMatch(markupOf(pageColumnsFrame({ main: html`<p></p>`, rail: nothing })), /page-columns__rail/,
    'an empty rail draws no column, as the helper with `rail: \'\'`');
});

/** @param {Parameters<typeof renderPageColumns>[0]} opts */
const columns = (opts) => renderPageColumns(opts).replace(/>\s+</g, '><');

test('with a rail, after or before the main column, and an own class', () => {
  const main = '<section id="a"></section>';
  const rail = '<aside id="b"></aside>';
  assert.equal(markupOf(pageColumnsFrame({ main: html`<section id="a"></section>`, rail: html`<aside id="b"></aside>` })),
    columns({ main, rail }));
  assert.equal(markupOf(pageColumnsFrame({ main: html`<section id="a"></section>`, rail: html`<aside id="b"></aside>`, railFirst: true, className: 'x-cols' })),
    columns({ main, rail, railFirst: true, className: 'x-cols' }));
  assert.equal(markupOf(pageColumnsFrame({ main: html`<section id="a"></section>`, railFirst: true })),
    columns({ main, railFirst: true }), 'rail first without a rail: no modifier');
});
