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
/** All sheets of a page as one, the shared ones first. @param {string} page */
function sheetsOf(page) {
  let css = pages.get(page);
  if (!css) {
    css = stylesheet(`${page}.css`, [...START, page].map((name) => read(`public/styles/${name}.css`).replace(/@import url\([^)]*\);/g, '')).join('\n'));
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
});

test('a section title that is only read out takes the jump link look when it gets the focus', () => {
  const html = (/** @type {string} */ cls) => `<h2 class="${cls}sr-only"></h2>`;
  for (const prop of ['color', 'margin-top', 'margin-left']) {
    const of = (/** @type {string} */ cls) => {
      const el = elementOf(html(cls), 'h2');
      return sheetsOf('settings').value(el, prop, { env: DESKTOP, state: new Map([[el, new Set(['focus-visible'])]]) });
    };
    assert.equal(of('settings-section__title '), of(''), prop);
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
