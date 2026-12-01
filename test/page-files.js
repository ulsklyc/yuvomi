/**
 * The source files of the pages, for suites that read every page (phase 4, B4, decision E1).
 *
 * A page is `public/pages/<module>.js` or, once cut, the folder `public/pages/<module>/` with
 * `index.ts` as its one entry and private parts next to it. A suite that lists the directory
 * with `readdirSync()` and keeps the `.js` files sees the flat pages only; a folder page would
 * drop out of its guard without an error. `pageSourceFiles()` lists both forms, recursively,
 * and test:page-folders keeps every suite on it.
 */
import { readdirSync } from 'node:fs';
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
