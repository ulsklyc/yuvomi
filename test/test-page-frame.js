/**
 * Test: the lit twins of the page frame (public/utils/page-frame.ts) draw what the string helpers
 * of public/utils/page-layout.ts build: renderAppPage, renderPageHeader, renderPageTitle,
 * renderPageActions, renderPageBody, renderPageSection and renderListSection - the same elements,
 * classes, attributes in the same order, and the same slots left out. The test document of
 * lit-markup.js drops the text nodes that are only white space, so the comparison closes up the
 * space between tags; the line breaks themselves hold the golden masters of the pages drawn in a
 * browser (test:page-golden: birthdays and waste draw their shell with these twins).
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-page-frame.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markupOf as litMarkup } from './lit-markup.js';

/** @param {string} markup */
const tight = (markup) => markup.replace(/>\s+</g, '><');
/** @param {unknown} value */
const markupOf = (value) => tight(litMarkup(value));

const layout = await import('../public/utils/page-layout.ts');
const frame = await import('../public/utils/page-frame.ts');
const { pageColumnsFrame } = await import('../public/utils/page-columns-frame.ts');
const { html, nothing } = await import('lit-html');

test('the page root: mode, legacy alias, own class, id and extra attributes in the helper order', () => {
  /** @type {any} - null and '' are what the helper leaves out */
  const attrs = { 'data-a': '1', 'data-skip': '', 'data-n': null, 'aria-busy': 'true' };
  const body = '<p id="b">B &amp; C</p>';
  const bodyTpl = html`<p id="b">B &amp; C</p>`;
  assert.equal(markupOf(frame.appPageFrame({ body: bodyTpl })), tight(layout.renderAppPage({ body })),
    'the defaults: reading with the legacy alias');
  assert.equal(
    markupOf(frame.appPageFrame({ mode: 'dashboard', legacyAlias: false, className: 'x-page', id: 'x', attrs, body: bodyTpl })),
    tight(layout.renderAppPage({ mode: 'dashboard', legacyAlias: false, className: 'x-page', id: 'x', attrs, body })),
    'id and attributes after data-composition, empty values left out',
  );
  assert.throws(() => markupOf(frame.appPageFrame({ mode: 'nope' })), /Invalid composition mode/);
  assert.throws(() => markupOf(frame.appPageFrame({ attrs: { 'x onclick': 'f()' } })), /Invalid attribute name/,
    'a key that is no attribute name throws, as in renderAppPage');
});

test('the header: every modifier in the helper order, empty slots left out', () => {
  const flags = ['wrap', 'narrow', 'inGroup', 'capped', 'stacked', 'titleTools', 'foldSearch'];
  for (const flag of flags) {
    for (const on of [true, false]) {
      const opts = { [flag]: on, className: 'x-toolbar' };
      assert.equal(
        markupOf(frame.pageHeaderFrame({ ...opts, title: frame.pageTitleFrame('T'), actions: frame.pageActionsFrame(html`<button>m</button>`) })),
        tight(layout.renderPageHeader({ ...opts, title: layout.renderPageTitle('T'), actions: layout.renderPageActions('<button>m</button>') })),
        `${flag}: ${on}`,
      );
    }
  }
  assert.equal(
    markupOf(frame.pageHeaderFrame({ title: frame.pageTitleFrame('T', { className: 't' }), center: html`<input id="c">`, actions: frame.pageActionsFrame(html`<b></b>`, { className: 'a' }), bar: html`<nav id="bar"></nav>` })),
    tight(layout.renderPageHeader({ title: layout.renderPageTitle('T', { className: 't' }), center: '<input id="c">', actions: layout.renderPageActions('<b></b>', { className: 'a' }), bar: '<nav id="bar"></nav>' })),
    'all four slots, title and actions with their own class',
  );
  assert.equal(markupOf(frame.pageHeaderFrame({ title: frame.pageTitleFrame('T') })),
    tight(layout.renderPageHeader({ title: layout.renderPageTitle('T') })), 'only the title: no empty tools');
  assert.doesNotMatch(markupOf(frame.pageHeaderFrame({ title: frame.pageTitleFrame('T'), actions: nothing })), /page-toolbar__actions/,
    '`nothing` draws no tools, as the helper with `actions: \'\'`');
});

test('the body and its sections: id, bleed and measure', () => {
  const content = '<ul id="l"></ul>';
  const tpl = html`<ul id="l"></ul>`;
  assert.equal(markupOf(frame.pageBodyFrame({ content: tpl })), tight(layout.renderPageBody({ content })));
  assert.equal(markupOf(frame.pageBodyFrame({ className: 'b', id: 'body', content: tpl })), tight(layout.renderPageBody({ className: 'b', id: 'body', content })));
  for (const opts of [{}, { bleed: true }, { measure: false }, { bleed: true, measure: false }, { className: 's', id: 'sec' }]) {
    assert.equal(markupOf(frame.pageSectionFrame({ ...opts, content: tpl })), tight(layout.renderPageSection({ ...opts, content })), JSON.stringify(opts));
  }
  assert.equal(markupOf(frame.listSectionFrame({ className: 'x-list', id: 'l1', content: tpl })), tight(layout.renderListSection({ className: 'x-list', id: 'l1', content })));
  assert.equal(markupOf(frame.listSectionFrame({ content: tpl })), tight(layout.renderListSection({ content })));
});

/* The two shells drawn with the twins, as the pages call them: the waste page with its columns and
 * two rail sections (an array, joined without a break) and its read-only head without tools, the
 * birthdays page with a search in the center. Moved here from test-waste-ui ("page frame twins")
 * when the waste page gave up its own copies. */
const section = (/** @type {string} */ name) => `<h2 class="u-section-title">${name}</h2><div id="${name}-list"></div>`;
const sectionTpl = (/** @type {string} */ name) => html`<h2 class="u-section-title">${name}</h2><div id="${name}-list"></div>`;

/** @param {boolean} tools */
const wasteStrings = (tools) => layout.renderAppPage({
  mode: 'dashboard', className: 'waste-page app-page--columns', legacyAlias: false,
  header: layout.renderPageHeader({ narrow: true, titleTools: true, title: layout.renderPageTitle('Titel'), actions: tools ? layout.renderPageActions('<button>m</button>') : '' }),
  body: layout.renderPageBody({ content: layout.renderPageColumns({
    main: layout.renderListSection({ className: 'a', content: section('a') }),
    rail: [layout.renderListSection({ className: 'b', content: section('b') }), layout.renderListSection({ className: 'c', content: section('c') })].join('\n'),
  }) }),
  trailing: '<button class="page-fab">+</button>',
});

/** @param {boolean} tools */
const wasteTwins = (tools) => frame.appPageFrame({
  mode: 'dashboard', className: 'waste-page app-page--columns', legacyAlias: false,
  header: frame.pageHeaderFrame({ titleTools: true, title: frame.pageTitleFrame('Titel'), actions: tools ? frame.pageActionsFrame(html`<button>m</button>`) : nothing }),
  body: frame.pageBodyFrame({ content: pageColumnsFrame({
    main: frame.listSectionFrame({ className: 'a', content: sectionTpl('a') }),
    rail: html`${[frame.listSectionFrame({ className: 'b', content: sectionTpl('b') }), frame.listSectionFrame({ className: 'c', content: sectionTpl('c') })]}`,
  }) }),
  trailing: html`<button class="page-fab">+</button>`,
});

test('the waste shell: columns with a rail of two sections, with and without tools', () => {
  assert.equal(markupOf(wasteTwins(true)), tight(wasteStrings(true)));
  assert.equal(markupOf(wasteTwins(false)), tight(wasteStrings(false)), 'read only: the head without tools');
  assert.notEqual(tight(wasteStrings(false)), tight(wasteStrings(true)), 'the read-only case really leaves the tools out');
});

test('the birthdays shell: a reading page with search, tools and a list section', () => {
  const strings = layout.renderAppPage({
    mode: 'reading', className: 'birthdays-page', legacyAlias: false,
    header: layout.renderPageHeader({ wrap: true, narrow: true, titleTools: true, foldSearch: true, className: 'birthdays-toolbar',
      title: layout.renderPageTitle('Geburtstage'), center: '<input id="s">', actions: layout.renderPageActions('') }),
    body: layout.renderPageBody({ content: layout.renderListSection({ className: 'birthdays-list-section', content: '<div id="birthdays-list"></div>' }) }),
    trailing: '<button class="page-fab" id="fab"></button>',
  });
  const twins = frame.appPageFrame({
    mode: 'reading', className: 'birthdays-page', legacyAlias: false,
    header: frame.pageHeaderFrame({ wrap: true, narrow: true, titleTools: true, foldSearch: true, className: 'birthdays-toolbar',
      title: frame.pageTitleFrame('Geburtstage'), center: html`<input id="s">`, actions: frame.pageActionsFrame(nothing) }),
    body: frame.pageBodyFrame({ content: frame.listSectionFrame({ className: 'birthdays-list-section', content: html`<div id="birthdays-list"></div>` }) }),
    trailing: html`<button class="page-fab" id="fab"></button>`,
  });
  assert.equal(markupOf(twins), tight(strings), 'an empty tools slot keeps its frame, as renderPageActions(\'\')');
});

test('the title is text, never markup', () => {
  assert.equal(markupOf(frame.pageTitleFrame('<b>A & B</b>')), '<h1 class="page-toolbar__title">&lt;b&gt;A &amp; B&lt;/b&gt;</h1>');
});
