/**
 * Test: the lit twins of the page frame (public/utils/page-frame.ts) draw what the string helpers
 * of public/utils/page-layout.ts build: renderAppPage, renderPageHeader, renderPageTitle,
 * renderPageActions, renderPageBody, renderPageSection and renderListSection - the same elements,
 * classes, attributes in the same order, and the same slots left out. The test document of
 * lit-markup.js drops the text nodes that are only white space, so the comparison closes up the
 * space between tags; the line breaks themselves hold the golden masters of the pages drawn in a
 * browser (test:page-golden: birthdays and waste draw their shell with these twins).
 * Below that, the composition contract itself (docs/PAGE-COMPOSITION.md, PAGE-001 to PAGE-016): on
 * every page the golden masters hold, and on the frames the helpers build, through the cascade.
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-page-frame.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, PHONE, at, hasState, parseHtml, px } from './css-cascade.js';
import { appCss, candidates, flat, live, masters, nameOf, snapshot, within } from './drawn-app.js';
import { COMPOSITION_PENDING } from './composition-pending.js';
import { markupOf as litMarkup } from './lit-markup.js';

/** @param {string} markup */
const tight = (markup) => markup.replace(/>\s+</g, '><');
/** @param {unknown} value */
const markupOf = (value) => tight(litMarkup(value));

const layout = await import('../public/utils/page-layout.ts');
const frame = await import('../public/utils/page-frame.ts');
const { pageColumnsFrame } = await import('../public/utils/page-columns-frame.ts');
const { ROUTES } = await import('../public/shell/router/routes.ts');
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

// ------------------------------------------------------------------
// PAGE-001 to PAGE-016: the contract on every drawn page
// ------------------------------------------------------------------

/** @typedef {import('./css-cascade.js').CssNode} El */
/** @typedef {import('./css-cascade.js').CssEnv} Env */

const MODES = layout.COMPOSITION_MODES;
const DRAWN = await masters(() => true);
/** @param {El} el */
const modesOf = (el) => MODES.filter((mode) => el.classList.contains(`app-page--${mode}`));
/** @param {El} el */
const inPage = (el) => el.parentElement?.closest('.app-page') ?? null;
/** The pages with their outermost frame. */
const FRAMED = DRAWN.map((m) => ({ m, css: appCss(m.sheet), root: /** @type {El | null} */ (m.root.querySelector('.app-page')) }))
  .filter((entry) => entry.root != null)
  .map((entry) => ({ ...entry, root: /** @type {El} */ (entry.root) }));

test('PAGE-001/-015: every page declares exactly one mode, and a panel inside it the same one', () => {
  // Without a frame: the pages in front of the app shell, and three pages not migrated yet - the list only shrinks.
  const BEFORE_SHELL = /^(?:login|setup|join|forgot-password|reset-password|pair-display)$/;
  // A page nobody drew would pass unseen: every route of the shell has its masters.
  const drawn = new Set(DRAWN.map((m) => m.page.replace(/^settings-.*/, 'settings')));
  const routed = [...new Set(ROUTES.map((r) => /^\/pages\/([\w-]+)/.exec(r.page)?.[1] ?? r.page))];
  assert.ok(routed.length >= 20, `reach: ${routed.length} routed pages`);
  assert.deepEqual(routed.filter((name) => !drawn.has(name)), []);
  const framed = new Set(FRAMED.map(({ m }) => m.page));
  assert.ok(framed.size >= 18, `reach: ${framed.size} pages`);
  const bare = new Set(DRAWN.filter((m) => !framed.has(m.page) && !BEFORE_SHELL.test(m.page)).map((m) => m.page.replace(/^settings-.*/, 'settings')));
  assert.deepEqual([...bare].sort(), [...COMPOSITION_PENDING], 'a page behind the shell without a frame, or a migrated one still on the list');
  // The comparison alone would let the list grow with the page. Lower the number when a page moves (PAGE-011).
  assert.equal(COMPOSITION_PENDING.length, 3, `PAGE-011: ${COMPOSITION_PENDING.length} pages without a frame`);
  /** @type {Set<string>} */
  const wrong = new Set();
  let panels = 0;
  for (const { m } of FRAMED) {
    for (const el of m.root.querySelectorAll('.app-page')) {
      const modes = modesOf(el);
      if (modes.length !== 1 || el.getAttribute('data-composition') !== modes[0]) wrong.add(`${m.page}: ${nameOf(el)} [${modes}]`);
      const page = inPage(el);
      if (!page) continue;
      panels += 1;
      // A mode of its own moved the measure below a header that ends elsewhere: the KPI band ran to 1200px under a 720px head.
      if (modesOf(page)[0] !== modes[0]) wrong.add(`${m.page}: panel ${modes} in a ${modesOf(page)} page`);
    }
  }
  assert.ok(panels >= 2, `reach: ${panels} panels`);
  assert.deepEqual([...wrong], []);
});

test('PAGE-003/-006: the page root, its body and the blocks on it take the width the shell gives them, no own cap and no negative margin', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  let blocks = 0;
  for (const { m, css, root } of FRAMED) {
    const body = root.children.find((el) => el.classList.contains('app-page__body'));
    // Parts inside a block (a chip, an avatar) keep their own width; a bleed section goes out by contract (PAGE-002/-004).
    const measured = [root, ...root.children, ...(body?.children ?? []), ...root.querySelectorAll('.metric-grid')].filter((el) => !['page-section--bleed', 'sr-only', 'page-fab'].some((name) => el.classList.contains(name)));
    blocks += measured.length;
    for (const base of [PHONE, at(PHONE, { width: 820 }), DESKTOP]) {
      const env = within(css, base);
      const state = snapshot();
      const measure = String(css.value(root, '--page-measure', { env, state }));
      for (const el of measured) {
        /** @param {string} prop */
        const read = (prop) => css.value(el, prop, { env, state });
        const cap = read('max-width');
        // The columns of a reading page add the rail to the measure (tokens only).
        if (cap != null && !/^(?:none|100%)$/.test(cap) && !cap.includes(measure)) wrong.add(`${m.page}: ${nameOf(el)} max-width ${cap}`);
        for (const side of ['left', 'right', 'inline-start', 'inline-end']) {
          const margin = read(`margin-${side}`);
          if (margin != null && /-/.test(margin)) wrong.add(`${m.page}: ${nameOf(el)} margin-${side} ${margin}`);
        }
      }
    }
  }
  assert.ok(blocks >= FRAMED.length * 3, `reach: ${blocks} blocks on ${FRAMED.length} drawn pages`);
  assert.deepEqual([...wrong], []);
});

test('PAGE-006b: a page without a measure does not narrow its header', () => {
  // The narrow header fell back to 720px beside a body as wide as the page (#929, notes).
  const wide = FRAMED.filter(({ root }) => ['full', 'split'].includes(modesOf(root)[0]));
  assert.ok(new Set(wide.map(({ m }) => m.page)).size >= 7, 'reach');
  assert.deepEqual(wide.flatMap(({ m, root }) => root.querySelectorAll('.page-toolbar--narrow').map((el) => `${m.page}/${m.state}: ${nameOf(el)}`)), []);
});

/**
 * PAGE-016: what a page puts on its measure while its header runs full width.
 * D3: the kitchen header ends at the bar above it on purpose, so the rows of the pantry and their group are free there.
 * @param {{ m: { page: string }, css: ReturnType<typeof appCss>, root: El }} drawn
 */
function cappedUnderWideHeader({ m, css, root }) {
  const mode = modesOf(root)[0];
  const heads = root.querySelectorAll('.page-toolbar').filter((el) => el.closest('.app-page') === root);
  if (mode === 'full' || mode === 'split' || !heads.length || heads.some((el) => el.classList.contains('page-toolbar--narrow'))) return null;
  const env = within(css, DESKTOP);
  const measure = css.value(root, '--page-measure', { env, state: live() });
  /** @type {string[]} */
  const free = m.page === 'pantry' && heads.some((el) => el.classList.contains('page-toolbar--in-group')) ? ['row-carrier', 'list-group'] : [];
  return candidates(css, /** @type {any} */ (root), 'max-width', /--page-measure/)
    .filter((el) => css.value(el, 'max-width', { env, state: live() }) === measure)
    .filter((el) => !free.some((name) => el.classList.contains(name)))
    .map((el) => `${m.page}: ${nameOf(el)}`);
}

test('PAGE-016: a page whose header runs full width puts nothing on the measure', () => {
  // A measure the header does not show is seen on exactly the elements that happen to take it (schedule, notes, subscriptions).
  const measured = FRAMED.map((drawn) => ({ drawn, hits: cappedUnderWideHeader(drawn) })).filter(({ hits }) => hits != null);
  const pages = new Set(measured.map(({ drawn }) => drawn.m.page));
  for (const page of ['health', 'recipes']) assert.ok(pages.has(page), `reach: ${page}`);
  assert.deepEqual([...new Set(measured.flatMap(({ hits }) => hits ?? []))], []);
  // Counterproof: a metric band on the measure under a header that runs on is a hit, under a narrowed one it is none.
  const drawn = (/** @type {boolean} */ narrow) => ({
    m: { page: 'built' },
    css: appCss(''),
    root: /** @type {El} */ (parseHtml(layout.renderAppPage({
      mode: 'reading', legacyAlias: false,
      header: layout.renderPageHeader({ narrow, title: layout.renderPageTitle('T') }),
      body: layout.renderPageBody({ content: layout.renderMetricBand({ content: 'x' }) }),
    })).querySelector('.app-page')),
  });
  assert.equal(cappedUnderWideHeader(drawn(true)), null);
  assert.ok(cappedUnderWideHeader(drawn(false))?.some((hit) => hit.includes('metric-grid')));
});

test('#758: what the measure caps does not carry the inset of the page as well', () => {
  // The cap counts the padding in (border-box): such an element shows its content narrower than the rows beside it.
  /** @type {Set<string>} */
  const wrong = new Set();
  const seen = new Set();
  for (const { m, css, root } of FRAMED) {
    const env = within(css, DESKTOP);
    const state = snapshot();
    const inset = css.value(root, '--page-inline-pad', { env, state });
    assert.match(String(inset), /32px/, 'reach: the inset of the page');
    for (const el of candidates(css, /** @type {any} */ (root), 'max-width', /--page-measure/)) {
      if (css.value(el, 'max-width', { env, state }) !== css.value(root, '--page-measure', { env, state })) continue;
      // The header and the parts of the kitchen count the inset into their cap.
      seen.add(el.classList[0]);
      for (const side of ['padding-inline-start', 'padding-inline-end']) {
        if (css.value(el, side, { env, state }) === inset) wrong.add(`${m.page}: ${nameOf(el)}`);
      }
    }
  }
  assert.ok(seen.size >= 5, `reach: ${[...seen]}`);
  assert.deepEqual([...wrong], []);
});

// ------------------------------------------------------------------
// The frames the helpers build, through the cascade
// ------------------------------------------------------------------

/** What the measure of each mode is, in px; null: as wide as the page. @type {Record<string, number | null>} */
const MEASURE = { reading: 720, form: 720, data: 960, dashboard: 1200, split: null, full: null };

/**
 * One page of `mode` as renderAppPage() builds it, and its values.
 * @param {string} mode
 */
function framePage(mode) {
  const css = appCss('');
  const root = parseHtml(layout.renderAppPage({
    mode,
    legacyAlias: false,
    header: layout.renderPageHeader({ narrow: true, title: layout.renderPageTitle('T'), bar: '<nav class="page-toolbar__bar"></nav>' }),
    body: layout.renderPageBody({ content: `${layout.renderMetricBand({ content: 'x' })}<div class="metric-grid" id="by-hand"></div>${layout.renderPageSection({ bleed: true, content: 'y' })}` }),
  }));
  return (/** @type {string} */ sel, /** @type {string} */ prop, /** @type {Env} */ env = DESKTOP, /** @type {string | undefined} */ pseudo = undefined) => {
    const el = root.querySelector(sel);
    assert.ok(el, `reach: ${sel}`);
    return css.value(el, prop, { env, state: hasState(), pseudo });
  };
}

test('PAGE-002/-004: header, metric band and body of a page share the measure of its mode', () => {
  assert.deepEqual([...MODES].sort(), Object.keys(MEASURE).sort());
  for (const mode of MODES) {
    const read = framePage(mode);
    const want = MEASURE[mode];
    const measure = String(read('.app-page', '--page-measure'));
    // `100%`, never `none`: the header formulas subtract the variable, and `none` is no length in calc().
    if (want == null) assert.equal(measure, '100%', mode);
    else assert.equal(px(flat(measure), { percent: 2000 }), want, mode);
    // The second one is written by hand, without the class the helper adds, as the budget does.
    for (const band of ['.metric-grid', '#by-hand']) assert.equal(read(band, 'max-width'), measure, `${mode}: ${band} ends with the header`);
    // The bar header caps itself through its padding: the measure of ITS page, not the reading width (PAGE-013).
    const pad = String(read('.page-toolbar', 'padding-inline-end'));
    assert.ok(pad.includes(`100% - ${measure} -`), `${mode}: the bar header subtracts ${pad}`);
    // A header without a bar ends with its rest slot, by the same measure.
    const rest = String(read('.page-toolbar', 'flex-basis', DESKTOP, 'after'));
    assert.ok(rest.includes(`100% - ${measure})`), `${mode}: the rest slot subtracts ${rest}`);
    assert.equal(read('.app-page', 'gap'), '12px', `${mode}: the frame spaces header and body`);
    // Bleed: out by the gutter of the page and in again by the same.
    const gutter = String(read('.app-page', '--page-inline-pad'));
    assert.equal(read('.page-section--bleed', 'margin-left'), `calc(-1 * ${gutter})`, mode);
    assert.equal(read('.page-section--bleed', 'padding-left'), gutter, mode);
  }
});

test('PAGE-009/-013: split lays its two columns on the BODY by the width of the page, and full/split take the shell height', () => {
  const read = framePage('split');
  /** @param {number} width @returns {Env} */
  const wide = (width) => ({ ...DESKTOP, containers: { '*': width } });
  // A grid on the root would put the header into the left column; the viewport is wider than the page beside the sidebar.
  assert.equal(read('.app-page', 'container-type'), 'inline-size', 'without it the container query never matches');
  assert.equal(read('.app-page', 'display', wide(900)), 'flex');
  assert.equal(read('.app-page', 'grid-template-columns', wide(900)), null);
  assert.equal(read('.app-page__body', 'display', wide(900)), 'grid');
  assert.equal(read('.app-page__body', 'grid-template-columns', wide(900)), 'minmax(0, min(720px, 50%)) minmax(0, 1fr)', 'the master never takes more than half');
  assert.notEqual(read('.app-page__body', 'display', wide(700)), 'grid', 'stacked below 768px of page width');
  for (const width of [700, 900]) assert.equal(read('.app-page__body', 'padding-left', wide(width)), read('.app-page', '--page-inline-pad', wide(width)), 'the body carries the gutter, stacked too');
  for (const mode of MODES) assert.equal(framePage(mode)('.app-page', 'height'), MEASURE[mode] == null ? '100%' : null, mode);
});

// ------------------------------------------------------------------
// The string helpers: slots and escaping
// ------------------------------------------------------------------

test('PAGE-007b: a header keeps its slots as direct children, whatever the options', () => {
  // Head seal, dock title and the large-title rules look for `.page-toolbar > .page-toolbar__title`; a wrapper hid it on /birthdays.
  const slots = {
    title: '<h1 class="page-toolbar__title">T</h1>',
    center: '<div class="page-search"></div>',
    actions: '<div class="page-toolbar__actions"></div>',
  };
  for (const opts of [{}, { narrow: true }, { narrow: false }, { measured: true, narrow: false }, { measured: true }]) {
    const root = parseHtml(layout.renderPageHeader({ ...slots, ...opts }));
    assert.deepEqual(root.children.map((el) => el.classList.contains('page-toolbar')), [true], JSON.stringify(opts));
    assert.deepEqual(root.children[0].children.map((el) => el.className), ['page-toolbar__title', 'page-search', 'page-toolbar__actions'], JSON.stringify(opts));
  }
});

test('PAGE-014: the helpers escape every attribute they emit and refuse a key that is none', () => {
  const hostile = 'x" onclick="alert(1)';
  /** @type {[string, string][]} */
  const cases = [
    ['renderAppPage id', layout.renderAppPage({ id: hostile })],
    ['renderAppPage className', layout.renderAppPage({ className: hostile })],
    ['renderAppPage attrs value', layout.renderAppPage({ attrs: { 'data-x': hostile } })],
    ['renderPageHeader className', layout.renderPageHeader({ className: hostile })],
    ['renderPageTitle className', layout.renderPageTitle('T', { className: hostile })],
    ['renderPageActions className', layout.renderPageActions('', { className: hostile })],
    ['renderPageBody id', layout.renderPageBody({ id: hostile })],
    ['renderPageBody className', layout.renderPageBody({ className: hostile })],
    ['renderPageSection id', layout.renderPageSection({ id: hostile })],
    ['renderPageSection className', layout.renderPageSection({ className: hostile })],
    ['renderListSection id', layout.renderListSection({ id: hostile })],
    ['renderMetricBand className', layout.renderMetricBand({ content: '', className: hostile })],
  ];
  for (const [name, markup] of cases) {
    assert.doesNotMatch(markup, /onclick="/, `${name} lets a quote close the attribute`);
    assert.match(markup, /&quot; onclick=&quot;/, `${name} escapes the quote, it does not drop it`);
  }
  // A key stands outside the quotes: a space or `=` ends it, and esc() knows neither.
  for (const key of [hostile, 'data-x onmouseover=alert(1) z', 'x=y', 'a\tb', '', '1x', 'data-"']) {
    assert.throws(() => layout.renderAppPage({ attrs: { [key]: 'v' } }), /Invalid attribute name/, JSON.stringify(key));
  }
  // Parsed, not read as a string: exactly the declared attributes, and every value comes back as text.
  const [root] = parseHtml(layout.renderAppPage({ id: hostile, className: hostile, attrs: { 'data-x': hostile, 'aria-label': '<b>&', 'data-ok': 'v' } })).children;
  assert.deepEqual([...root.attrs.keys()].sort(), ['aria-label', 'class', 'data-composition', 'data-ok', 'data-x', 'id']);
  const decode = (/** @type {string | null} */ v) => String(v).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  assert.deepEqual([root.getAttribute('id'), root.getAttribute('data-x'), root.getAttribute('aria-label')].map(decode), [hostile, hostile, '<b>&']);
  assert.match(layout.renderPageBody({ content: '<p>x</p>' }), /<p>x<\/p>/, 'a content slot is markup and passes through');
});
