/**
 * The source files of the pages, for suites that read every page (phase 4, B4, decision E1).
 *
 * A page is `public/pages/<module>.js` or, once cut, the folder `public/pages/<module>/` with
 * `index.ts` as its one entry and private parts next to it. A suite that lists the directory
 * with `readdirSync()` and keeps the `.js` files sees the flat pages only; a folder page would
 * drop out of its guard without an error. `pageSourceFiles()` lists both forms, recursively,
 * and test:page-folders keeps every suite on it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PAGES_DIR = fileURLToPath(new URL('../public/pages/', import.meta.url));

/**
 * Every `.js` and `.ts` file under the pages directory, as a path relative to it with `/`
 * separators (`budget.js`, `notes/index.ts`, `notes/grid.ts`), sorted. The result works with
 * `new URL(file, pagesDirUrl)`, `join(PAGES_DIR, file)` and `../public/pages/${file}` alike.
 * @param {string} [dir]
 * @returns {string[]}
 */
export function pageSourceFiles(dir = PAGES_DIR) {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((file) => file.split('\\').join('/'))
    .filter((file) => /\.(js|ts)$/.test(file))
    .sort();
}

/**
 * The entry of each page: `<module>.js` at the top or `<module>/index.ts`, sorted. These are the
 * files the router loads (`import.meta.glob` in public/router.js).
 * @param {string} [dir]
 * @returns {string[]}
 */
export function pageEntries(dir = PAGES_DIR) {
  return pageSourceFiles(dir).filter((file) => /^[^/]+\.js$/.test(file) || /^[^/]+\/index\.ts$/.test(file));
}

/**
 * The modules that stand in both forms, `<module>.js` and `<module>/index.ts`: the router would
 * load one of the two by the route table and the other would be dead code that its guards still
 * read. Sorted module names, empty when every module has one form.
 * @param {string} [dir]
 * @returns {string[]}
 */
export function pagesInBothForms(dir = PAGES_DIR) {
  const entries = pageEntries(dir);
  const flat = new Set(entries.filter((file) => !file.includes('/')).map((file) => file.slice(0, -'.js'.length)));
  return entries.filter((file) => file.includes('/')).map((file) => file.split('/')[0]).filter((name) => flat.has(name)).sort();
}

/**
 * The source of one page as one text: `<module>.js`, or every file of the folder
 * `<module>/` joined in sorted order. Suites that read the page as text keep reading the
 * whole page after it is cut into a folder (phase 4, C, step 2 of a page).
 * @param {string} module
 * @param {string} [dir]
 * @returns {string}
 */
export function pageSource(module, dir = PAGES_DIR) {
  const flat = join(dir, `${module}.js`);
  if (existsSync(flat)) return readFileSync(flat, 'utf8');
  return pageSourceFiles(join(dir, module)).map((file) => readFileSync(join(dir, module, file), 'utf8')).join('\n');
}
