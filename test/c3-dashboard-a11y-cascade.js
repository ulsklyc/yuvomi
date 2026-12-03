/**
 * Testhelfer: was dashboard.css an einem gezeichneten Element BEWIRKT, statt
 * wie die Regel geschrieben ist (Phase 4, Text-Leser der Uebersicht).
 *
 * Duenne Schicht ueber test/css-cascade.js: das Markup kommt aus den echten
 * Renderern, `styleAt()` sucht darin das Element und fragt die Kaskade nach
 * dem gewinnenden, bis auf die Tokens aufgeloesten Wert. Zwei Fenster stehen
 * fest: das Telefon (390 px, Finger) und der Desktop (1280 px, Maus).
 */
import { parseHtml, select, stylesheet } from './css-cascade.js';

/** @typedef {import('./css-cascade.js').CssEnv & { viewport: number, media: Record<string, string> }} Env */

const MEDIA = { 'prefers-reduced-motion': 'no-preference', 'prefers-color-scheme': 'light' };
/** @type {Env} */
export const PHONE = { viewport: 390, viewportHeight: 844, media: { ...MEDIA, pointer: 'coarse', hover: 'none' } };
/** @type {Env} */
export const DESKTOP = { viewport: 1280, viewportHeight: 800, media: { ...MEDIA, pointer: 'fine', hover: 'hover' } };
/**
 * Ein Fenster mit anderer Breite oder anderem Zeiger.
 * @param {Env} base
 * @param {{ width?: number, pointer?: string, hover?: string }} [change]
 * @returns {Env}
 */
export const at = (base, { width = base.viewport, pointer = base.media.pointer, hover = base.media.hover } = {}) => ({
  ...base, viewport: width, media: { ...base.media, pointer, hover },
});

export const dashboardSheet = stylesheet('../public/styles/dashboard.css');

/**
 * Der Wert von `prop` am ersten Element von `html`, das `selector` trifft (wirft, wenn keins).
 * @param {string} html
 * @param {string} selector
 * @param {string} prop
 * @param {Env} env
 */
export function styleAt(html, selector, prop, env) {
  const [el] = select(parseHtml(html), selector);
  if (!el) throw new Error(`Reichweite: kein ${selector} im Markup`);
  return dashboardSheet.value(el, prop, { env });
}
