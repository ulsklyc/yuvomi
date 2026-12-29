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
import { readFileSync } from 'node:fs';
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
/** The window of the desktop masters. */
const DESKTOP_MASTER = DRAWN.find((m) => m.width === 1280)?.env;
/** @param {El} el */
const modesOf = (el) => MODES.filter((mode) => el.classList.contains(`app-page--${mode}`));
/** @param {El} el */
const inPage = (el) => el.parentElement?.closest('.app-page') ?? null;
/** The pages with their outermost frame. */
const FRAMED = DRAWN.map((m) => ({ m, css: appCss(m.sheet), root: /** @type {El | null} */ (m.root.querySelector('.app-page')) }))
  .filter((entry) => entry.root != null)
  .map((entry) => ({ ...entry, root: /** @type {El} */ (entry.root) }));

/** The pages in front of the app shell. */
const BEFORE_SHELL = /^(?:login|setup|join|forgot-password|reset-password|pair-display)$/;

test('PAGE-001/-015: every page declares exactly one mode, and a panel inside it the same one', () => {
  // Without a frame: BEFORE_SHELL, and three pages not migrated yet - the list only shrinks.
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
    body: layout.renderPageBody({ content: `${layout.renderMetricBand({ content: 'x' })}<div class="metric-grid" id="by-hand"></div><div class="list-group"></div><div class="list-rows"></div><div class="row-carrier"></div>${layout.renderPageSection({ bleed: true, content: 'y' })}` }),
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
    // The carriers of a list read it too: capped on their own, the header ended beside its list.
    for (const carrier of ['.list-group', '.list-rows', '.row-carrier']) assert.equal(read(carrier, 'max-width'), measure, `${mode}: ${carrier} ends with the header`);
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
// The width rule (DESIGN.md, "Die Breitenregel"): one regime, one edge and one threshold per page
// ------------------------------------------------------------------

test('PAGE-017/-018: every page stands in one of the regimes of DESIGN.md and is drawn in it, none on the dropped 960px measure', () => {
  const design = readFileSync(new URL('../DESIGN.md', import.meta.url), 'utf8');
  const from = design.indexOf('### Die Breitenregel');
  const section = design.slice(from, design.indexOf('\n## ', from));
  const rows = [...section.matchAll(/^\|\s*`([\w-]+)\.js`[^|]*\|\s*([^|]+?)\s*\|/gm)].map((m) => [m[1], m[2]]);
  const regimes = ['Lesemass', 'Liste + Detail', 'Flaeche'];
  for (const name of regimes) assert.ok(section.includes(`**${name}**`), `DESIGN.md does not define "${name}"`);
  assert.deepEqual(rows.filter(([, regime]) => !regimes.includes(regime)), []);
  // Complete both ways: a new page is missing on the day of its route, a row without a page is stale.
  // Subscriptions and split expenses have masters of their own and no route: they are drawn inside the budget.
  const drawn = DRAWN.map((m) => m.page).filter((page) => !/^(?:components-|settings-|shell$)/.test(page) && !BEFORE_SHELL.test(page));
  const behindShell = [...new Set([...drawn, ...ROUTES.filter((r) => r.requiresAuth).map((r) => /^\/pages\/([\w-]+)/.exec(r.page)?.[1] ?? r.page)])];
  assert.ok(behindShell.length >= 20, `reach: ${behindShell.length} pages`);
  assert.deepEqual(rows.map(([name]) => name).sort(), behindShell.sort());
  /** @type {string[]} */
  const wrong = [];
  for (const [name, regime] of rows) {
    const states = DRAWN.filter((m) => m.page.replace(/^settings-.*/, 'settings') === name);
    const split = states.some((m) => m.root.querySelector('.app-page--list-detail, .app-page--split, .settings-shell'));
    if (split !== (regime === 'Liste + Detail')) wrong.push(`${name}: ${regime}, drawn ${split ? 'with' : 'without'} list and detail`);
    const modes = new Set(states.flatMap((m) => m.root.querySelectorAll('.app-page').flatMap(modesOf)));
    if (regime === 'Lesemass' && ![...modes].some((mode) => mode === 'reading' || mode === 'form')) wrong.push(`${name}: Lesemass, drawn as ${[...modes]}`);
    // Extensions keep `data` (PAGE-012); housekeeping and inventory left 228px empty with it at 1440px.
    if (modes.has('data')) wrong.push(`${name}: data (960px)`);
  }
  assert.deepEqual(wrong, []);
});

/** The page `mode` around a list and its detail, or around `body`. @param {string} mode @param {string} modifier @param {string} [body] */
function surface(mode, modifier, body = '<div class="split-view"><div class="split-view__list"></div><section class="split-view__detail"></section></div>') {
  const css = appCss('');
  const root = /** @type {El} */ (parseHtml(`<html><body><div class="app-page app-page--${mode} ${modifier}">${layout.renderPageHeader({ title: layout.renderPageTitle('T') })}${body}</div></body></html>`));
  const state = live();
  return (/** @type {string} */ sel, /** @type {string} */ prop, /** @type {number} */ width, /** @type {typeof DESKTOP} */ base = DESKTOP) => {
    const el = root.querySelector(sel);
    assert.ok(el, `reach: ${sel}`);
    return css.value(el, prop, { env: within(css, base, { 'module-surface': width }), state });
  };
}
/** The width at which list and detail stand side by side. */
const SPLIT_AT = Number(px(flat(appCss('').resolve('var(--layout-split-threshold)', parseHtml('<html><body></body></html>').querySelector('body'), { env: DESKTOP }))));
/** The width at which the split stops growing. */
const SPLIT_CAP = Number(px(flat(surface('reading', 'app-page--list-detail')('.split-view', 'max-inline-size', SPLIT_AT))));

test('PAGE-019: list and detail part at one width of the PAGE, on tracks that end where the header ends', () => {
  const read = surface('reading', 'app-page--list-detail');
  assert.equal(read('.app-page', 'container-name', 1200), 'module-surface', 'the query measures the page, not the window beside the sidebar');
  assert.equal(read('.app-page', 'container-type', 1200), 'inline-size');
  assert.equal(read('.split-view__detail', 'display', SPLIT_AT - 1), 'none', 'below the threshold there is no detail column');
  assert.equal(read('.split-view__detail', 'display', SPLIT_AT), 'flex');
  assert.equal(read('.split-view', 'display', SPLIT_AT), 'grid');
  const tracks = (/** @type {number} */ width) => {
    const [first, rest] = String(read('.split-view', 'grid-template-columns', width)).split(/\s+(?![^(]*\))/);
    assert.equal(rest, 'minmax(0, 1fr)', `${width}px: the detail takes what is left`);
    return [...first.matchAll(/([\d.]+)(rem|px)/g)].map((m) => Number(m[1]) * (m[2] === 'rem' ? 16 : 1));
  };
  // Wide enough for rows of two lines, narrow enough that the detail reads.
  const [min, max] = tracks(SPLIT_AT);
  assert.ok(min >= 420 && min < max && max <= 520, `list track ${min}-${max}px`);
  // The cap is the column of the header plus the gutters list and detail pad themselves: uncapped the list began 178px left of the seal at 1920px.
  const cap = Number(px(flat(read('.split-view', 'max-inline-size', SPLIT_AT))));
  assert.equal(cap, Number(px(flat(read('.app-page', '--content-max-width', SPLIT_AT)))) + 2 * Number(px(flat(read('.app-page', '--page-gutter', SPLIT_AT)))));
  assert.deepEqual([read('.split-view', 'margin-inline-start', SPLIT_AT), read('.split-view', 'margin-inline-end', SPLIT_AT)], ['auto', 'auto']);
  // From the cap on the list takes more: at 1920px it cut its rows with room beside them.
  assert.equal(tracks(cap - 1)[1], max);
  const [wide, none] = tracks(cap);
  assert.ok(none === undefined && wide > max && wide <= 720, `wide list track ${wide}px`);
  // On a tablet the list is as wide as its header.
  assert.equal(read('.split-view', '--page-measure', 780, at(PHONE, { width: 820 })), '100%');
});

test('PAGE-019: every sheet that asks for the width of the split asks for the same one', () => {
  // A module that stayed behind on a change of the threshold would lay out at another width than the frame around it.
  /** @type {Map<string, Set<string>>} */
  const asked = new Map();
  for (const m of new Map(DRAWN.map((d) => [d.sheet, d])).values()) {
    for (const rule of appCss(m.sheet).rules) {
      for (const query of rule.at) {
        const hit = /^@container\s+(?:module|settings)-surface\s*\(min-width:\s*([\d.]+)(rem|px)\)/.exec(query);
        if (!hit) continue;
        const width = `${Number(hit[1]) * (hit[2] === 'rem' ? 16 : 1)}`;
        if (Number(width) === SPLIT_CAP) assert.match(rule.selector, /split-view/, `${m.sheet}: only the split itself widens at its cap`);
        asked.set(width, (asked.get(width) ?? new Set()).add(m.sheet));
      }
    }
  }
  assert.deepEqual([...asked.keys()].map(Number).sort((a, b) => a - b), [SPLIT_AT, SPLIT_CAP], 'the threshold and the cap of the split, no third width');
  assert.ok((asked.get(String(SPLIT_AT))?.size ?? 0) >= 8, 'reach');
  // The two navigation lists beside a sheet share one track.
  const nav = appCss('').resolve('var(--layout-nav-list)', parseHtml('<html><body></body></html>').querySelector('body'), { env: DESKTOP });
  for (const [page, sel] of [['health', '.health-split'], ['settings', '.settings-shell']]) {
    const m = DRAWN.find((d) => d.page.startsWith(page) && d.env === DESKTOP_MASTER && d.root.querySelector(sel));
    assert.ok(m, `reach: ${page}`);
    const css = appCss(m.sheet);
    const env = within(css, DESKTOP, { 'module-surface': 1100, 'settings-surface': 1100 });
    assert.equal(css.value(/** @type {El} */ (m.root.querySelector(sel)), 'grid-template-columns', { env, state: live() }), `${nav} minmax(0, 1fr)`, page);
  }
});

test('PAGE-020: a module keeps one outer edge - no tab changes its measure or the edge of its header', () => {
  // Housekeeping gave its overview a wide measure of its own, rewards the header of its catalogue: header and docked button jumped by up to 431px.
  /** @type {Map<string, Map<string, string>>} */
  const edges = new Map();
  for (const { m, css, root } of FRAMED) {
    if (/^components-|^shell$/.test(m.page) || m.env !== DESKTOP_MASTER) continue;
    const head = root.querySelectorAll('.page-toolbar').find((el) => el.closest('.app-page') === root);
    if (!head) continue;
    const env = within(css, DESKTOP);
    const state = live();
    const edge = ['--page-measure', '--page-inline-pad'].map((prop) => css.value(root, prop, { env, state })).join(' / ')
      + ` | ${['--page-measure', 'max-width', 'padding-inline-end'].map((prop) => css.value(head, prop, { env, state })).join(' / ')}`;
    // The calendar and the tasks change the regime with the view, on purpose (DESIGN.md).
    const view = root.classList.contains('is-reading-measure') ? ' (reading view)' : '';
    const seen = edges.get(m.page + view) ?? new Map();
    edges.set(m.page + view, seen.set(edge, m.state));
  }
  assert.ok(edges.size >= 14, `reach: ${edges.size} pages`);
  assert.deepEqual([...edges].filter(([, seen]) => seen.size > 1).map(([page, seen]) => `${page}: ${JSON.stringify([...seen])}`), []);
});

test('PAGE-020: a page with columns is their container and as wide as a dashboard; the list keeps the reading measure', () => {
  const users = FRAMED.filter(({ root }) => root.querySelector('.page-columns'));
  assert.deepEqual([...new Set(users.map(({ m }) => m.page).filter((page) => !page.startsWith('components-')))].sort(), ['housekeeping', 'rewards', 'waste']);
  for (const { m, root } of users) {
    assert.ok(root.classList.contains('app-page--columns'), `${m.page}/${m.state}: the columns have no container`);
    assert.deepEqual(modesOf(root), ['dashboard'], `${m.page}/${m.state}: on the reading measure the header would end at the list`);
  }
  const read = surface('dashboard', 'app-page--columns', '<div class="page-columns"><div class="page-columns__main"></div><aside class="page-columns__rail"></aside></div>');
  assert.equal(read('.app-page', 'container-name', 1200), 'module-surface');
  assert.equal(read('.app-page', 'container-type', 1200), 'inline-size');
  const tracks = String(read('.page-columns', 'grid-template-columns', SPLIT_AT));
  const [, main, rail] = /^minmax\(0, ([\d.]+)rem\) minmax\(([\d.]+)rem, 1fr\)$/.exec(tracks.replace(/(\d+)px/g, (_, n) => `${n / 16}rem`)) ?? [];
  assert.equal(Number(main) * 16, 720, tracks);
  assert.ok(Number(rail) * 16 >= 240, tracks);
  assert.notEqual(read('.page-columns', 'grid-template-columns', SPLIT_AT - 1), tracks, 'stacked below the threshold');
});

test('PAGE-012: a width an extension declares caps only a page that has a measure', () => {
  const css = appCss('');
  const widths = { reading: 720, content: 960, wide: 1200 };
  for (const mode of MODES) {
    for (const [name, want] of Object.entries(widths)) {
      const root = parseHtml(`<html><body><div class="app-page app-page--${mode}" data-page-width="${name}"></div></body></html>`).querySelector('.app-page');
      const measure = String(css.value(/** @type {El} */ (root), '--page-measure', { env: DESKTOP, state: hasState() }));
      if (MEASURE[mode] == null) assert.equal(measure, '100%', `${mode} owns its width`);
      else assert.equal(px(flat(measure), { percent: 2000 }), want, `${mode}, ${name}`);
    }
  }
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
