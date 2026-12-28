/**
 * Die Abzuege des Seiten-Golden-Masters als Fragen an die Kaskade: welche Seite zeichnet ein Element, und welcher Wert
 * gilt an ihm. Geteilt von test-control-cascade.js und test-control-cascade-pages.js.
 */
import assert from 'node:assert/strict';
import { appCss, flat, live, masters, within } from './drawn-app.js';
import { DESKTOP, at, px } from './css-cascade.js';

/** @typedef {Awaited<ReturnType<typeof masters>>[number]} Master */
/** @typedef {typeof DESKTOP} Env */
/** @typedef {import('./fake-dom.js').FakeElement} El */

export const MASTERS = await masters();
/** @param {string} page @param {string} [state] @returns {Master} */
export function master(page, state = 'admin') {
  const found = MASTERS.find((m) => m.page === page && m.state === state);
  assert.ok(found, `kein Abzug ${page}/${state}`);
  return found;
}
/** Jeder Abzug, der `selector` zeichnet, mit seinen Treffern. @param {string} selector @param {(m: Master) => boolean} [keep] */
export const drawing = (selector, keep = () => true) => MASTERS.filter(keep)
  .map((m) => ({ m, css: appCss(m.sheet), els: /** @type {El[]} */ ([...m.root.querySelectorAll(selector)]) }))
  .filter(({ els }) => els.length > 0);
/** Welche Seiten ein Element zeichnen. @param {ReturnType<typeof drawing>} hits */
export const pagesOf = (hits) => [...new Set(hits.map(({ m }) => m.page))];

/** @param {string} name */
export const token = (name) => appCss().resolve(`var(${name})`);
/** Eine Laenge in px, ohne Kerbe. @param {string | null} value */
export const len = (value) => px(flat(value));
export const WIDE = at(DESKTOP, { width: 1440 });

/**
 * Der Wert am Element; Container sind so breit wie das Fenster, `containers` nennt andere.
 * @param {ReturnType<typeof appCss>} css @param {El} el @param {string} prop @param {Env} env
 * @param {{ pseudo?: string, containers?: Record<string, number | null>, state?: any }} [more]
 */
export const val = (css, el, prop, env, { pseudo, containers, state = live() } = {}) => css.value(el, prop, { env: within(css, env, containers), state, pseudo });

/** Das erste gezeichnete `sel` einer Seite. @param {string} page @param {string} sel */
export function first(page, sel) {
  const [hit] = drawing(sel, (m) => m.page === page);
  assert.ok(hit, `Reichweite: ${page} zeichnet ${sel}`);
  return { css: hit.css, el: hit.els[0], m: hit.m };
}
