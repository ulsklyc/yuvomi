/**
 * Test: rules of `@layer components` that a page must let through.
 *
 * A rule of `pages` beats every rule of `components`, whatever the specificity. Until the
 * sheets had their layers, 23 pairs of rules lived on specificity: the shared press ground of
 * a row, the toolbar title, the field states. Each case here asks what an element shows with
 * ALL sheets of its page loaded, in the order of index.html. It turns red when a page rule
 * covers the shared state again, and stays green when the rules are written differently.
 *
 * Reads: every stylesheet the page loads, through the cascade of test/css-cascade.js.
 * Run: npm run test:layer-pairs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elementOf, stylesheet, DESKTOP } from './css-cascade.js';
import { eachRule } from './css-rules.js';
import { readFileSync } from './read-source.js';

const read = (/** @type {string} */ rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
/** The sheets every page loads, in the order of index.html. */
const START = [...read('public/index.html').matchAll(/<link rel="stylesheet" href="\/styles\/([\w-]+)\.css"/g)].map((m) => m[1]);
const PHONE = { ...DESKTOP, viewport: 390 };

/** @type {Map<string, ReturnType<typeof stylesheet>>} */
const pages = new Map();
/** All sheets of a page as one, the shared ones first, each with what it imports. @param {string} page */
function sheetsOf(page) {
  let css = pages.get(page);
  if (!css) {
    css = stylesheet(`${page}.css`, [...START, page].map((name) => `@import url('/styles/${name}.css');`).join('\n'));
    pages.set(page, css);
  }
  return css;
}

/**
 * What `prop` of the element comes to, and what the same page makes of the wanted value.
 * @param {string} page @param {string} html @param {string} sel @param {string[]} on states
 * @param {string} prop @param {string} want a CSS value, e.g. a token
 */
function shows(page, html, sel, on, prop, want, env = DESKTOP) {
  const css = sheetsOf(page);
  const el = elementOf(html, sel);
  const wanted = elementOf(`<i style="${prop}: ${want}"></i>`, 'i');
  const got = css.value(el, prop, { env, state: new Map([[el, new Set(on)]]) });
  assert.equal(got, css.value(wanted, prop, { env }), `${sel}${on.map((s) => `:${s}`).join('')} { ${prop} } on ${page}`);
}

test('reach: the shared sheets are read from index.html', () => {
  assert.ok(START.length >= 14 && START.includes('list-row') && START.includes('layout'), START.join(', '));
});

test('reach: a sheet the page imports is part of the cascade', () => {
  const imported = { settings: 'settings-shell', calendar: 'time-grid', schedule: 'time-grid', dashboard: 'fasting-controls', health: 'fasting-controls', budget: 'split-expenses' };
  for (const [page, name] of Object.entries(imported)) assert.ok(sheetsOf(page).imports.includes(`${name}.css`), `${page} without ${name}`);
  assert.ok(sheetsOf('budget').imports.includes('subscriptions.css'));
  // The names alone prove little: one rule of an imported sheet has to reach its element.
  assert.equal(sheetsOf('settings').value(elementOf('<div class="settings-page"><a class="settings-shell__skip"></a></div>', 'a'), 'display', { env: DESKTOP }), 'none');
});

test('a pressed row of the overview shows the press ground, not its resting surface', () => {
  const rows = {
    '.today-cockpit-card': '<a class="today-cockpit-card" data-route="/tasks"></a>',
    '.today-cockpit-card--group': '<div class="today-cockpit-card today-cockpit-card--group"></div>',
    '.today-cockpit__more': '<button class="today-cockpit__more today-cockpit__more--link"></button>',
    '.quick-link-tile': '<a class="quick-link-tile"></a>',
    '.widget__link': '<a class="widget__link"></a>',
  };
  for (const [sel, html] of Object.entries(rows)) {
    for (const on of [['active'], ['active', 'hover']]) {
      shows('dashboard', `<div class="dashboard">${html}</div>`, sel, on, 'background-color', 'var(--color-surface-hover)');
      shows('dashboard', `<div class="dashboard">${html}</div>`, sel, on, 'transition-duration', 'var(--duration-2xs)');
    }
  }
});

test('the two press blocks of list-row.css are one rule: same tail, same declarations, one per layer', () => {
  const flat = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();
  const blocks = [...eachRule(read('public/styles/list-row.css'))].filter((r) => /^:is\(/.test(r.selector.trim()) && /\):active:not\(:has\(/.test(r.selector));
  assert.deepEqual(blocks.map((r) => r.layer), ['components', 'pages']);
  const [shared, page] = blocks;
  const tail = (/** @type {{ selector: string }} */ r) => flat(r.selector).replace(/^.*?\):active/, ':active');
  assert.equal(tail(page), tail(shared));
  assert.equal(flat(page.body), flat(shared.body));
  assert.deepEqual(page.at, shared.at);
});

test('a figure tile of the overview takes the shared hover ground', () => {
  const css = sheetsOf('dashboard');
  const tile = (/** @type {string} */ wrap) => {
    const el = elementOf(`${wrap}<a class="metric-card metric-card--tile"></a></div></div>`, '.metric-card');
    return (/** @type {string[]} */ ...on) => css.value(el, 'background-color', { env: DESKTOP, state: new Map([[el, new Set(on)]]) });
  };
  const here = tile('<div class="dashboard"><div class="metric-tiles">');
  const elsewhere = tile('<div><div>');
  assert.notEqual(here('hover'), here());
  assert.equal(here('hover'), elsewhere('hover'));
});

test('the calendar title is a page title from 1024px on and a stepper value below', () => {
  const html = '<div class="page-toolbar cal-toolbar page-toolbar--period page-toolbar--period-title page-toolbar--period-as-title"><div class="page-toolbar__center"><span class="period-stepper__value page-toolbar__period-title cal-toolbar__label"></span></div></div>';
  shows('calendar', html, '.cal-toolbar__label', [], 'font-size', 'var(--type-toolbar-title)');
  shows('calendar', html, '.cal-toolbar__label', [], 'font-weight', 'var(--font-weight-bold)');
  shows('calendar', html, '.cal-toolbar__label', [], 'font-size', 'var(--text-base)', PHONE);
});

test('the calendar title takes least width and edge from the head from 1024px on', () => {
  const html = (/** @type {string} */ head) => `<div class="page-toolbar cal-toolbar ${head}"><div class="page-toolbar__center"><span class="period-stepper__value cal-toolbar__label"></span></div></div>`;
  const at = (/** @type {string} */ head, /** @type {string} */ prop, env = DESKTOP) => sheetsOf('calendar').value(elementOf(html(head), '.cal-toolbar__label'), prop, { env });
  assert.equal(at('page-toolbar--period-as-title', 'min-width'), null, 'no least width of its own next to the one of the head');
  assert.equal(at('page-toolbar--period-as-title', 'min-inline-size'), 'auto', 'the head sets --period-title-min once it has measured');
  assert.equal(at('page-toolbar--period-as-title', 'min-width', PHONE), '7ch', 'reach: below, the sheet of the calendar sets it');
  assert.equal(at('page-toolbar--period-as-title', 'text-align'), 'start');
  assert.equal(at('page-toolbar--period-as-title', 'text-align', PHONE), 'center', 'reach: the sheet of the calendar has its own edge');
});

test('the signs before an agenda title keep the display of the title', () => {
  for (const sign of ['calendar-repeat-icon', 'calendar-reminder-icon']) {
    shows('calendar', `<div class="agenda-event__title"><span class="${sign}"></span></div>`, `.${sign}`, [], 'display', '-webkit-box');
  }
});

test('the chosen swatch shows its ring, also the one that inherits its color', () => {
  const swatch = (/** @type {string} */ extra) => `<button class="color-swatch color-swatch--inherit ${extra}"></button>`;
  shows('calendar', swatch('color-swatch--active'), '.color-swatch', [], 'border-top-color', 'var(--color-text-primary)');
  shows('calendar', swatch(''), '.color-swatch', [], 'border-top-color', 'var(--color-border)');
});

test('the agenda leaves the space under its last entry to the shell', () => {
  const css = sheetsOf('calendar');
  const bottom = (/** @type {string} */ cls) => css.value(elementOf(`<div class="app-shell"><div class="page-scrollport ${cls}"></div></div>`, '.page-scrollport'), 'padding-bottom', { env: PHONE });
  assert.match(String(bottom('')), /--shell-tail/, 'the shell keeps the last entry clear of the navigation');
  assert.match(String(bottom('agenda-view')), /--shell-tail/);
  assert.equal(bottom('agenda-view'), String(bottom('')).replace('0px', css.resolve('var(--space-2)')), 'and its own share on top');
});

test('without the rule of the shell the agenda keeps its own space at the end', () => {
  const css = sheetsOf('calendar');
  const own = css.resolve('var(--space-2)');
  assert.equal(css.value(elementOf('<div class="agenda-view page-scrollport"></div>', 'div'), 'padding-bottom', { env: PHONE }), own);
  // A browser without `:has()` drops the shell rule, so whatever hands the bottom over has to fall with it.
  const handsOver = css.rules.filter((r) => r.selectors.some((s) => s.includes('.agenda-view')) && r.decls.some((d) => d.prop === 'padding-bottom' && d.value === 'revert-layer'));
  assert.equal(handsOver.length, 1, 'reach');
  const condition = ':not(:has(.page-scrollport))';
  assert.ok(css.rules.some((r) => r.selectors.includes(`.app-shell .page-scrollport${condition}`)), 'the rule of the shell');
  assert.deepEqual(handsOver[0].selectors, [`.app-shell .agenda-view${condition}`], 'the same condition as the rule of the shell');
});

test('the option a search hit marks shows the mark on a card and on a switch row', () => {
  const css = sheetsOf('settings');
  const at = (/** @type {string} */ html, /** @type {string} */ prop) => css.value(elementOf(html, '.settings-search-target'), prop, { env: DESKTOP });
  const bare = (/** @type {string} */ prop) => at('<div class="settings-search-target"></div>', prop);
  for (const prop of ['background-color', 'box-shadow', 'border-radius']) {
    assert.ok(bare(prop), `reach: ${prop}`);
    assert.equal(at('<div class="settings-card settings-search-target"></div>', prop), bare(prop), `card { ${prop} }`);
    assert.equal(at('<div class="settings-group"><div class="settings-setting-row--switch"><label class="toggle-row settings-search-target"></label></div></div>', prop), bare(prop), `switch row { ${prop} }`);
  }
});

test('the button the first start points to answers the pointer like every secondary button', () => {
  const css = sheetsOf('dashboard');
  const edge = (/** @type {string} */ hint, /** @type {string[]} */ ...on) => {
    const el = elementOf(`<button class="btn btn--secondary btn--icon dashboard-icon-btn ${hint}"></button>`, 'button');
    return css.value(el, 'border-top-color', { env: DESKTOP, state: new Map([[el, new Set(on)]]) });
  };
  assert.equal(edge('dashboard-icon-btn--hint', 'hover'), edge('', 'hover'));
  assert.notEqual(edge('dashboard-icon-btn--hint'), edge(''), 'reach: at rest the hint tints the edge');
});

test('a section title that is only read out takes the jump link look when it gets the focus', () => {
  const html = (/** @type {string} */ cls) => `<h2 class="${cls}sr-only"></h2>`;
  for (const prop of ['color', 'margin-top', 'margin-left']) {
    const of = (/** @type {string} */ cls, page = 'settings') => {
      const el = elementOf(html(cls), 'h2');
      return sheetsOf(page).value(el, prop, { env: DESKTOP, state: new Map([[el, new Set(['focus-visible'])]]) });
    };
    assert.equal(of('settings-section__title '), of(''), prop);
    assert.equal(of(''), of('', 'notes'), `${prop}: the sheets of the settings leave the shared look alone`);
  }
});

test('a field of the housekeeping form keeps the states of the shared field', () => {
  const field = '<div class="housekeeping-field"><input class="form-input"></div>';
  const css = sheetsOf('housekeeping');
  const plain = elementOf('<input class="form-input">', 'input');
  const inForm = elementOf(field, 'input');
  for (const [on, prop] of [['disabled', 'background-color'], ['disabled', 'color'], ['focus', 'border-top-color'], ['focus-visible', 'border-top-color']]) {
    const at = (/** @type {any} */ el) => css.value(el, prop, { env: DESKTOP, state: new Map([[el, new Set([on])]]) });
    assert.equal(at(inForm), at(plain), `:${on} { ${prop} }`);
  }
  const native = (/** @type {string} */ cls) => css.value(elementOf(`<div class="${cls}"><div class="color-picker"><input class="color-picker__native"></div></div>`, 'input'), 'border-top-style', { env: DESKTOP });
  assert.equal(native('housekeeping-field'), native('other'), 'the native colour input gets no frame');
});

test('without color-mix() a note of the overview keeps no shadow under the pointer', () => {
  const el = elementOf('<html><div class="dashboard"><div class="note-item"></div></div></html>', '.note-item');
  // `supports: true` lets every @supports block apply, so the fallbacks of reset.css too.
  const shadow = (/** @type {boolean} */ hover) => sheetsOf('dashboard').value(el, 'box-shadow', {
    env: { ...DESKTOP, supports: true }, state: new Map([[el, new Set(hover ? ['hover'] : [])]]),
  });
  assert.match(String(shadow(false)), /inset/, 'reach: the fallback applies');
  assert.equal(shadow(true), 'none');
});

// --------------------------------------------------------
// #3704: four rows and one button answered the pointer with nothing, or with their resting look
// --------------------------------------------------------

test('#3704: an activity row and a prevention row show the hover ground of every row', () => {
  for (const row of ['health-activity-row', 'health-prevention-row']) {
    shows('health', `<ul><li class="list-row ${row}"></li></ul>`, 'li', ['hover'], 'background-color', 'var(--color-surface-hover)');
    assert.equal(sheetsOf('health').value(elementOf(`<ul><li class="list-row ${row}"></li></ul>`, 'li'), 'background-color', { env: DESKTOP }), null, `${row} has no ground of its own at rest`);
  }
});

test('#3704: the row of a birthday today shows the hover ground and the press ground', () => {
  const row = '<article class="list-row birthday-item birthday-item--today" data-md-id="1"></article>';
  shows('birthdays', row, 'article', ['hover'], 'background-color', 'var(--color-surface-hover)');
  shows('birthdays', row, 'article', ['active'], 'background-color', 'var(--color-surface-hover)');
  shows('birthdays', row, 'article', ['active'], 'transition-duration', 'var(--duration-2xs)');
  const rest = sheetsOf('birthdays').value(elementOf(row, 'article'), 'background-color', { env: DESKTOP });
  assert.match(String(rest), /color-mix/, 'at rest the tint of the day stays');
});

test('#3704: the info button of a document darkens under the pointer on the phone too', () => {
  const button = '<button class="btn btn--ghost btn--sm document-viewer__info-toggle"></button>';
  for (const env of [PHONE, { ...PHONE, viewport: 639 }]) {
    shows('documents', button, 'button', [], 'color', 'var(--color-text-secondary)', env);
    shows('documents', button, 'button', ['hover'], 'color', 'var(--color-text-primary)', env);
  }
});

test("#3704: today's birthday that is selected in the split view shows the selection", () => {
  const row = (/** @type {string} */ cls) => `<div class="split-view"><article class="list-row birthday-item ${cls}" data-md-id="1"></article></div>`;
  const css = sheetsOf('birthdays');
  const ground = (/** @type {string} */ cls, /** @type {number} */ width) => css.value(elementOf(row(cls), 'article'), 'background-color', { env: { ...DESKTOP, supports: false, containers: { 'module-surface': width } } });
  assert.ok(ground('is-selected', 1200), 'reach: the split view colours its selection');
  assert.equal(ground('birthday-item--today is-selected', 1200), ground('is-selected', 1200));
  assert.equal(ground('birthday-item--today is-selected', 800), ground('birthday-item--today', 800), 'below the split the tint of the day stays');
});

test('meals: the suggestions of the dialog are opaque like a menu (#1507)', () => {
  shows('meals', '<div class="meal-modal__autocomplete"></div>', '.meal-modal__autocomplete', [], 'background-color', 'var(--color-surface)');
});

test('settings: a section title starts on the line of the content it heads (#1772)', () => {
  const title = '<section class="settings-section"><h2 class="settings-section__title">T</h2></section>';
  shows('settings', title, 'h2', [], 'margin', '0 0 var(--space-3)', PHONE);
});
