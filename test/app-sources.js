/**
 * Module: the source files of the app under public/, for every suite that scans a directory of it
 * Purpose: one collector instead of one extension filter per suite. Phase 4 renames public/ from
 *          `.js` to `.ts` file by file. A suite with its own `/\.js$/` filter stays green through
 *          that and reads less and less: on 2026-12-22 test:lucide-icons read 36 of 637 `.ts`
 *          files and no page at all, test:hidden-cascade 290 of 552 `.hidden =` sites.
 *
 *   - `appSources()` lists `.js` AND `.ts`, recursively, under the names the files have today.
 *   - Every call checks FLOOR: a directory that yields fewer files than it holds is an error, not
 *     a smaller scan. A rename keeps the count, a filter that drops an extension does not.
 *   - `appSourceDirs()` derives the directories, for a scan that goes folder by folder. A list
 *     written by hand misses the next folder (public/settings/shell/ was missing in six scans).
 *   - `appSourceAsJs()` gives TypeScript without its types, for patterns written for JavaScript.
 *
 * Third-party code (public/vendor/, `*.min.js`) and declarations (`*.d.ts`) never count.
 * Pages as whole texts: test/page-files.js. test:app-sources holds the suites to this module.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

/**
 * The least number of `.js` and `.ts` files a scan of each directory has to see, about 95 % of
 * the count on 2026-12-23 (908 in all). Lower a number only when files really went away.
 * @type {Record<string, number>}
 */
export const FLOOR = {
  '': 960, pages: 540, components: 68, 'components/modal': 17, 'components/category-manager': 5, 'components/comments': 3, 'components/datepicker': 5, 'components/detail-view': 11, 'components/task-detail': 10, settings: 91, 'settings/pages': 70, 'settings/pages/admin-backup': 6, 'settings/pages/admin-family': 7, 'settings/pages/modules-calendar': 3, 'settings/pages/modules-navigation': 2, 'settings/pages/modules-active': 1, 'settings/pages/personal-account': 6, 'settings/pages/personal-appearance': 7, 'settings/pages/sync-calendar': 7, 'settings/shell': 7,
  shared: 36, shell: 33, utils: 173,
};

/** @param {string} dir @returns {string[]} every file below, relative to `dir`, `/` separated, sorted */
const filesBelow = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => join(e.parentPath, e.name).slice(dir.length).split('\\').join('/').replace(/^\//, ''))
  .sort();

const foreign = (/** @type {string} */ file) => /^vendor\/|\.min\.js$|\.d\.ts$/.test(file);

/**
 * The `.js` and `.ts` files under public/, as paths relative to it (`pages/tasks/index.ts`).
 * @param {object} [options]
 * @param {string[]} [options.dirs]  directories under public/, recursive; default: all of it
 * @param {boolean} [options.html]  the `.html` files too
 * @param {boolean} [options.css]  the `.css` files too
 * @param {string} [options.root]  another tree (server/services/, or one a test made); without a floor
 * @returns {string[]}
 */
export function appSources({ dirs = [''], html = false, css = false, root } = {}) {
  const wanted = new RegExp(`\\.(?:js|ts${html ? '|html' : ''}${css ? '|css' : ''})$`);
  const out = new Set();
  for (const raw of dirs) {
    const dir = raw.replace(/^\/|\/$/g, '');
    const prefix = dir ? `${dir}/` : '';
    const found = filesBelow(join(root ?? PUBLIC_DIR, dir)).map((f) => prefix + f).filter((f) => wanted.test(f) && !foreign(f));
    if (!root) {
      assert.ok(dir in FLOOR, `public/${dir}: no floor in test/app-sources.js`);
      const code = found.filter((f) => /\.(?:js|ts)$/.test(f)).length;
      assert.ok(code >= FLOOR[dir], `public/${dir}: ${code} source files read, at least ${FLOOR[dir]} expected - the scan lost files`);
    }
    for (const f of found) out.add(f);
  }
  return [...out].sort();
}

/**
 * The directories that hold source files directly, at or below `dir` (`settings`, `settings/pages`,
 * `settings/shell`), sorted.
 * @param {string} dir
 * @returns {string[]}
 */
export function appSourceDirs(dir) {
  return [...new Set(appSources({ dirs: [dir] }).map((f) => f.slice(0, f.lastIndexOf('/'))))].sort();
}

/** @param {string} file relative to public/ @returns {string} */
export const readAppSource = (file) => readFileSync(join(PUBLIC_DIR, file), 'utf8');

/**
 * The source as JavaScript. Spaces stand in place of the types, so lines and columns stay.
 * @param {string} file relative to public/
 * @returns {string}
 */
export function appSourceAsJs(file) {
  const text = readAppSource(file);
  return file.endsWith('.ts') ? stripTypeScriptTypes(text, { mode: 'strip' }) : text;
}
