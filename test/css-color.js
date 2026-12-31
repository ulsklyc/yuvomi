/**
 * Modul: Test-Infrastruktur - Farben aus der Kaskade.
 * Zweck: rechnet einen aufgeloesten Farbwert (`css.value()` aus test/css-cascade.js: Hex, rgb(a),
 *        `color-mix(in srgb | oklab, ...)`, `transparent`) in Kanaele um und komponiert den Grund, auf dem
 *        ein gezeichnetes Element steht. Die Mischung und der Kontrast kommen aus test/text-contrast.js.
 *
 * GRENZE: kein Layout und kein Blur. Der Grund ist die Kette der Vorfahren; ein Lichtfeld zaehlt mit
 * dem Kern jedes Kreises uebereinander, also mit dem schlechtesten Punkt, den es haben kann.
 * `opacity` zaehlt nicht mit: so ausgeblendete Schrift misst sich wie volle.
 *
 * Ausfuehren: keine eigene Suite - Helfer von test-material.js, test-toast-placement.js und
 * test-old-browser-fallbacks.js.
 */
import assert from 'node:assert/strict';
import { DESKTOP, px, splitTop } from './css-cascade.js';
import { composite } from './text-contrast.js';

/** @typedef {[number, number, number, number]} Rgba r, g, b in 0..255, Alpha 0..1 */

/** sRGB (0..255) nach Oklab und zurueck, die Deckung bleibt (CSS Color 4). @param {Rgba} c @returns {Rgba} */
function toOklab([r, g, b, a]) {
  const [x, y, z] = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s, a];
}
/** @param {Rgba} c @returns {Rgba} */
function fromOklab([L, A, B, a]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const out = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((v) => Math.min(1, Math.max(0, v))).map((v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  return [out[0], out[1], out[2], a];
}

/** @param {string} raw @returns {Rgba | null} null: kein Farbwert */
function parse(raw) {
  const value = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) {
    const six = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
    return [parseInt(six.slice(0, 2), 16), parseInt(six.slice(2, 4), 16), parseInt(six.slice(4), 16), 1];
  }
  if (value === 'transparent') return [0, 0, 0, 0];
  if (value === 'white') return [255, 255, 255, 1];
  if (value === 'black') return [0, 0, 0, 1];
  const fn = /^rgba?\(([^()]*)\)$/i.exec(value);
  if (fn) {
    const [r, g, b, a = '1'] = fn[1].split(/[\s,/]+/).filter(Boolean);
    return [Number(r), Number(g), Number(b), a.endsWith('%') ? parseFloat(a) / 100 : Number(a)];
  }
  const mix = /^color-mix\(\s*in (srgb|oklab)\s*,(.*)\)$/is.exec(value);
  if (!mix) return null;
  /** @param {string} part @returns {{ rgba: Rgba | null, share: number | null }} */
  const read = (part) => {
    const words = splitTop(part, ' ');
    const at = words.findIndex((w) => /%/.test(w) && !/^color-mix/i.test(w));
    const share = at < 0 ? null : px(words[at], { percent: 100 }) / 100;
    return { rgba: parse(words.filter((_, i) => i !== at).join(' ')), share };
  };
  const [one, two] = splitTop(mix[2]).map(read);
  if (!one?.rgba || !two?.rgba) return null;
  const p = one.share ?? (two.share == null ? 0.5 : 1 - two.share);
  const q = two.share ?? 1 - p;
  // CSS Color 5: normiert auf 100 %, was darunter bleibt, wird Transparenz; gemischt wird vormultipliziert.
  const sum = p + q;
  const [x, y] = [p / sum, q / sum];
  const lab = mix[1].toLowerCase() === 'oklab';
  const [c, d] = lab ? [toOklab(one.rgba), toOklab(two.rgba)] : [one.rgba, two.rgba];
  const alpha = c[3] * x + d[3] * y;
  const channel = (/** @type {number} */ i) => (alpha ? (c[i] * c[3] * x + d[i] * d[3] * y) / alpha : 0);
  /** @type {Rgba} */
  const mixed = [channel(0), channel(1), channel(2), alpha * Math.min(1, sum)];
  return lab ? fromOklab(mixed) : mixed;
}

/** Ein aufgeloester Farbwert als Kanaele; alles andere wirft. @param {string | null | undefined} value @returns {Rgba} */
export function color(value) {
  const rgba = parse(String(value));
  assert.ok(rgba && rgba.every(Number.isFinite), `kein Farbwert: ${value}`);
  return rgba;
}

/** Die Kerne (erster Stopp) jedes Verlaufs in einem `background-image`. @param {string | null} image */
export const cores = (image) => (image && /radial-gradient\(/.test(image)
  ? splitTop(image).map((g) => splitTop(/^radial-gradient\((.*)\)$/s.exec(g.trim())?.[1] ?? '')[1]).map((stop) => color(splitTop(stop, ' ').slice(0, -1).join(' ')))
  : []);

/**
 * Der deckende Grund, auf dem `el` steht: die Flaechen seiner Vorfahren von unten nach oben, die eigene zuletzt.
 * @param {{ value: (el: any, prop: string, query?: any) => string | null }} css
 * @param {any} el
 * @param {any} env
 * @param {any} [state]
 * @returns {number[]}
 */
export function groundOf(css, el, env, state) {
  /** @type {any[]} */
  const chain = [];
  for (let node = el; node && node.tag !== '#root'; node = node.parentElement) chain.unshift(node);
  let ground = [255, 255, 255];
  for (const node of chain) {
    const flat = css.value(node, 'background-color', { env, state });
    if (flat && !/^(?:none|inherit|unset|initial)$/.test(flat)) ground = composite(color(flat), ground);
    for (const core of cores(css.value(node, 'background-image', { env, state }))) ground = composite(core, ground);
  }
  return ground;
}

/** Jeder Browser, der alles kennt - `@supports not (...)` gilt dort nicht. */
export const MODERN = { ...DESKTOP, supports: () => true };

/**
 * Hell, dunkel per Vorliebe des Geraets und dunkel per Wahl in der App: die Umgebung und das
 * `data-theme` am Dokument.
 * @type {readonly { name: string, scheme: string, choice: string | null }[]}
 */
export const THEMES = Object.freeze([
  { name: 'hell', scheme: 'light', choice: null },
  { name: 'dunkel per Vorliebe', scheme: 'dark', choice: null },
  { name: 'dunkel per Wahl', scheme: 'light', choice: 'dark' },
]);

/**
 * `fn` je Theme, mit gesetztem `data-theme` an `html`.
 * @param {any} html das Dokumentelement
 * @param {any} base Umgebung ohne Theme
 * @param {(env: any, theme: string) => void} fn
 */
export function eachTheme(html, base, fn) {
  assert.equal(html?.tag, 'html', 'das Theme steht am Dokument');
  const before = html.getAttribute('data-theme');
  try {
    for (const { name, scheme, choice } of THEMES) {
      if (choice) html.setAttribute('data-theme', choice); else html.removeAttribute('data-theme');
      fn({ ...base, media: { ...base.media, 'prefers-color-scheme': scheme } }, name);
    }
  } finally {
    if (before == null) html.removeAttribute('data-theme'); else html.setAttribute('data-theme', before);
  }
}
