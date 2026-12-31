/**
 * Modul: Kanten und Bahnen von Bedienelementen an den gezeichneten Seiten
 * Zweck: Feldkante, Schalter und Segmentdaumen heben sich in jedem Theme mit 3:1 ab (WCAG 1.4.11), gemessen gegen
 *        den Grund, auf dem sie stehen; der Schalterknopf rastet in RTL auf der fuehrenden Seite ein.
 * Ausfuehren: npm run test:drawn-contrast
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DESKTOP } from './css-cascade.js';
import { color } from './css-color.js';
import { live, nameOf, snapshot, within } from './drawn-app.js';
import { drawing, len } from './drawn-masters.js';
import { spotOf } from './drawn-contrast.js';
import { composite, contrastRatio } from './text-contrast.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */
/** @typedef {ReturnType<typeof drawing>[number]} Hit */
/** @typedef {{ m: Hit['m'], css: Hit['css'], el: El, env: any, theme: string, calm: any }} Place */

/** Beide Dark-Bloecke zaehlen: der gewaehlte (`data-theme`) und der des Systems. */
const THEMES = [{ name: 'hell', attr: 'light', scheme: 'light' }, { name: 'dunkel', attr: 'dark', scheme: 'dark' }, { name: 'dunkel vom System', attr: '', scheme: 'dark' }];

/** `fn` an jedem Treffer, einmal je Seite und Kette, in jedem Theme. @param {string} selector @param {(place: Place) => void} fn */
function everywhere(selector, fn) {
  /** @type {Set<string>} */
  const pages = new Set();
  for (const { m, css, els } of drawing(selector)) {
    const html = /** @type {El} */ (/** @type {any} */ (m.root).querySelector('html'));
    for (const theme of THEMES) {
      if (theme.attr) html.setAttribute('data-theme', theme.attr);
      const env = within(css, { ...DESKTOP, supports: () => true, media: { ...DESKTOP.media, 'prefers-color-scheme': theme.scheme } });
      /** @type {Set<string>} */
      const asked = new Set();
      const calm = snapshot();
      for (const el of els) {
        let key = '';
        for (let node = /** @type {El | null} */ (el); node; node = /** @type {El | null} */ (node.parentElement)) key += `${node.tag}.${node.className}<`;
        if (asked.has(key)) continue;
        asked.add(key);
        pages.add(m.page);
        fn({ m, css, el, env, theme: theme.name, calm });
      }
      html.removeAttribute('data-theme');
    }
  }
  return pages;
}
/** Jeder Schalter einer Seite an - ein Zustand je Abzug und Theme, damit sich die Kaskade merkt, was sie rechnet. @type {WeakMap<object, any>} */
const onStates = new WeakMap();
/** @param {any} root @param {object} calm der ruhige Zustand desselben Themes */
function switchedOn(root, calm) {
  let state = onStates.get(calm);
  if (!state) onStates.set(calm, state = Object.assign(live(new Map([...root.querySelectorAll('input')].map((el) => [el, new Set(['checked'])]))), { snapshot: true }));
  return state;
}
const lum = (/** @type {number[]} */ rgb) => contrastRatio(rgb, [0, 0, 0]);
const on = (/** @type {string | null} */ value, /** @type {number[]} */ ground) => composite(color(/** @type {string} */ (value)), ground);

/** Felder auf einem getoenten Kasten, knapp unter dem Ziel (2,76 bis 2,94). Exakt: behoben heisst hier streichen. */
const OPEN = [
  'dunkel meals .shopping-transfer__select', 'dunkel vom System meals .shopping-transfer__select', 'hell meals .form-input', 'hell meals .shopping-transfer__select',
  'hell settings-admin-api .form-input', 'hell settings-admin-family .form-input', 'hell split-expenses .form-input',
];

test('Feldkanten halten 3:1 gegen den Grund, auf dem das Feld steht', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  /** In Ruhe ohne Kante: die Fuellung zeigt das Feld (Suchkapsel, Wert einer Einstellungszeile). @type {Set<string>} */
  const bare = new Set();
  /** @type {Set<string>} */
  const still = new Set();
  let edges = 0;
  const pages = everywhere('input, select, textarea', ({ m, css, el, env, theme, calm: state }) => {
    if (el.classes.has('ydp__native') || /^(?:checkbox|radio|range|color|file|hidden|submit|button)$/.test(el.getAttribute('type') ?? '') || el.getAttribute('disabled') != null) return;
    const read = (/** @type {El} */ node, /** @type {string} */ prop) => css.value(/** @type {any} */ (node), prop, { env, state });
    // Die Kante zeichnet das Feld oder die Huelle, die es allein umschliesst.
    const drawn = (/** @type {El} */ node) => !['none', null, 'hidden'].includes(read(node, 'border-bottom-style')) && !/^0(?:px)?$/.test(read(node, 'border-bottom-width') ?? '0');
    let edge = /** @type {El | null} */ (el);
    for (let up = 0; edge && !drawn(edge) && up < 2; up += 1) edge = /** @type {El | null} */ (edge.parentElement);
    if (!edge || !drawn(edge) || read(edge, 'border-bottom-color') === 'transparent') { bare.add(`.${el.className.split(/\s+/)[0]}`); return; }
    edges += 1;
    const ground = spotOf(css, /** @type {El} */ (edge.parentElement), env, state).ground;
    const line = read(edge, 'border-bottom-color');
    const ratio = contrastRatio(on(line, ground), ground);
    if (ratio + 0.005 >= 3) return;
    const place = `${theme} ${m.page} .${edge.className.split(/\s+/)[0]}`;
    if (OPEN.includes(place) && ratio >= 2.75) still.add(place);
    else wrong.add(`${place} ${line} ${ratio.toFixed(2)}`);
  });
  assert.ok(pages.size >= 12 && edges >= 60, `Reichweite: ${edges} Kanten auf ${[...pages]}`);
  assert.deepEqual([...bare].sort(), ['.budget-amount-field__unit', '.form-input', '.page-search__input', '.quick-add__cat', '.quick-add__input', '.quick-add__qty', '.search-overlay__input']);
  assert.deepEqual([...still].sort(), OPEN, 'behoben: aus OPEN streichen');
  assert.deepEqual([...wrong].sort(), []);
});

test('der Schalter: Bahn 3:1 auf ihrem Grund, der Knopf heller als die Bahn und 3:1, aus und an', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  const pages = everywhere('.toggle__track', ({ m, css, el, env, theme, calm }) => {
    const input = /** @type {El} */ (/** @type {any} */ (el.parentElement).querySelector('input'));
    assert.ok(input, `${m.page}: der Schalter hat sein Kaestchen`);
    if (input.getAttribute('disabled') != null) return;
    const ground = spotOf(css, /** @type {El} */ (el.parentElement), env, calm).ground;
    for (const checked of [false, true]) {
      const state = checked ? switchedOn(m.root, calm) : calm;
      const read = (/** @type {string} */ prop, /** @type {string} */ pseudo = '') => css.value(/** @type {any} */ (el), prop, { env, state: /** @type {any} */ (state), pseudo });
      const track = on(read('background-color'), ground);
      const knob = on(read('background-color', 'after'), track);
      const say = (/** @type {string} */ what) => wrong.add(`${theme} ${m.page} ${checked ? 'an' : 'aus'}: ${what}`);
      if (!checked && contrastRatio(track, ground) + 0.005 < 3) say(`Bahn ${contrastRatio(track, ground).toFixed(2)}`);
      if (contrastRatio(knob, track) + 0.005 < 3) say(`Knopf ${contrastRatio(knob, track).toFixed(2)}`);
      if (lum(knob) <= lum(track)) say('Knopf dunkler als die Bahn');
    }
  });
  assert.ok(pages.size >= 10, `Reichweite: ${[...pages]}`);
  assert.deepEqual([...wrong].sort(), []);
});

test('der Schalterknopf rastet in RTL auf der fuehrenden Seite ein', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  const pages = everywhere('.toggle__track', ({ m, css, el, env }) => {
    const html = /** @type {El} */ (/** @type {any} */ (m.root).querySelector('html'));
    const input = /** @type {any} */ (el.parentElement).querySelector('input');
    const before = html.getAttribute('dir');
    const [ltr, rtl] = ['ltr', 'rtl'].map((dir) => {
      html.setAttribute('dir', dir);
      const read = (/** @type {string} */ prop) => css.value(/** @type {any} */ (el), prop, { env, state: /** @type {any} */ (live(new Map([[input, new Set(['checked'])]]))), pseudo: 'after' });
      if (read('left') || read('right') || !read('inset-inline-start')) wrong.add(`${m.page} ${dir}: die Ruhelage folgt der Schreibrichtung nicht`);
      return len(/^translateX\((.+)\)$/.exec(read('transform') ?? '')?.[1] ?? null);
    });
    if (before == null) html.removeAttribute('dir'); else html.setAttribute('dir', before);
    if (!(ltr > 0) || rtl !== -ltr) wrong.add(`${m.page}: an verschiebt um ${ltr} und in RTL um ${rtl}`);
  });
  assert.ok(pages.size >= 10, `Reichweite: ${[...pages]}`);
  assert.deepEqual([...wrong].sort(), []);
});

test('der Segmentdaumen ist heller als seine Bahn, traegt eine 3:1-Kante, und die Schrift darauf haelt 4,5:1', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  let thumbs = 0;
  const pages = everywhere('.segmented__item.is-active, .group-toggle__btn--active, .segmented > .seg-indicator, .group-toggle > .seg-indicator', ({ m, css, el, env, theme, calm }) => {
    const read = (/** @type {string} */ prop) => css.value(/** @type {any} */ (el), prop, { env, state: calm });
    const shadow = /^inset 0 0 0 1px (#[0-9a-f]{6})\b/i.exec(read('box-shadow') ?? '');
    const say = (/** @type {string} */ what) => wrong.add(`${theme} ${m.page} ${nameOf(el)} ${what}`);
    // Der Reiter (.sub-tab) ist eine getoente Kapsel und kein Daumen. Ein gleitender Daumen zeichnet die Flaeche fuer seinen Eintrag; der selbst bleibt dann ohne.
    if (read('background-color') === 'transparent' || read('display') === 'none') return;
    thumbs += 1;
    const track = spotOf(css, /** @type {El} */ (el.parentElement), env, calm).ground;
    const { ground: thumb, ink } = spotOf(css, el, env, calm);
    if (!shadow) say(`ohne Kante: ${read('box-shadow')}`);
    else if (contrastRatio(color(shadow[1]), track) + 0.005 < 3) say(`Kante ${contrastRatio(color(shadow[1]), track).toFixed(2)}`);
    if (lum(thumb) <= lum(track)) say('nicht heller als die Bahn');
    if (!el.classes.has('seg-indicator') && contrastRatio(on(ink, thumb), thumb) + 0.005 < 4.5) say(`Schrift ${contrastRatio(on(ink, thumb), thumb).toFixed(2)}`);
  });
  assert.ok(pages.size >= 5 && thumbs >= 20, `Reichweite: ${thumbs} Daumen auf ${[...pages]}`);
  assert.deepEqual([...wrong].sort(), []);
});
