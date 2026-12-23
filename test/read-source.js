/**
 * Module: test infrastructure - reads a source file as text, a cut stylesheet whole
 * Purpose: A large sheet under public/styles/ is a list of its parts (phase 4, R6); the app
 *          ships them joined. A suite that reads styles/layout.css as text means the whole
 *          sheet, not its list, so it takes `readFileSync` (or `readFile`) from here instead
 *          of node:fs. Same arguments, same answer for every other file.
 *          The join is the one of the build (scripts/build/css-parts.ts), so a test reads
 *          exactly what ships. test:css-parts holds that no suite reads a sheet around it.
 * Dependencies: node:fs, scripts/build/css-parts.ts
 * Run: no suite of its own - a helper.
 */
import { readFileSync as read } from 'node:fs';
import { readFile as readAsync } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readStylesheet } from '../scripts/build/css-parts.ts';

/** The path when `file` is a sheet directly under public/styles/, else null. @param {unknown} file */
function sheetPath(file) {
  const path = file instanceof URL ? fileURLToPath(file) : file;
  return typeof path === 'string' && /(?:^|[\\/])public[\\/]styles[\\/][^\\/]+\.css$/.test(path) ? path : null;
}

/** @type {typeof read} */
export const readFileSync = /** @type {any} */ ((/** @type {any} */ file, /** @type {any} */ options) => {
  const sheet = sheetPath(file);
  if (!sheet) return read(file, options);
  const text = readStylesheet(sheet);
  return options ? text : Buffer.from(text);
});

/** @type {typeof readAsync} */
export const readFile = /** @type {any} */ (async (/** @type {any} */ file, /** @type {any} */ options) => (
  sheetPath(file) ? readFileSync(file, options) : readAsync(file, options)));

/**
 * The `<style>` tags of these sheets, for a probe page that a browser opens as a file: under
 * `file://` the `@import url('/styles/...')` of a cut sheet points at the root of the disk.
 * @param {readonly string[]} names sheets of public/styles, without `.css`, in cascade order
 * @returns {string}
 */
export function styleTags(names) {
  return names.map((name) => `<style>${readFileSync(new URL(`../public/styles/${name}.css`, import.meta.url), 'utf8')}</style>`).join('\n');
}
