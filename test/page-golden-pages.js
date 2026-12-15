/**
 * Module: the pages of the page golden master, one file each (test/page-golden/<page>.js)
 * Purpose: Phase 4 writes one golden master PR per page, several at once. While every
 *          page sat in one `PAGES` object of test/test-page-golden.js and one seed file,
 *          two of those PRs always collided. Now a page is a file of its own and this
 *          module collects them: test/test-page-golden.js draws `PAGES`,
 *          test/golden-server.js runs `seedPageExtras()` for every golden suite (the
 *          overview's included, whose masters must not move).
 *
 * A PAGE FILE exports
 *   - `order`: its position in the Phase 4 plan, a whole number no other page has. The
 *     suite draws the pages in this order and the seeds run in it, so a new page takes
 *     the next free number and the ids of the rows before it stay where they are;
 *   - `spec`: the states it draws (PageSpec below, explained in test/test-page-golden.js);
 *   - `seed` (optional): the rows only this page reads.
 * The file name is the page name: the masters lie under
 * test/fixtures/page-golden/<page>/ and test/fixtures/page-computed-style/<page>/, and
 * test/test-page-golden.js holds both directory lists equal to the files here.
 *
 * Collected with readdir, not a static import list: a list is one shared line per page
 * again, and two PRs that add the next page each touch the same place. Two PRs that take
 * the same `order` fail here instead of merging silently.
 *
 * THE SEEDS. The matrix seed and the overview extras fill what the overview and the search
 * read. A page reads more (vitals, lab reports, a task series, folders, groups, a meal
 * week); without rows there its master holds only the empty state, and a cut could break
 * the charts, tables and dialogs unseen. The rows belong to the admin (private), so the
 * other roles keep drawing the page without them. They come straight into the database,
 * like the matrix seed: the reminders a write through the routes would add (cycle and
 * prevention reminders) would otherwise show up in the calendar and on the overview.
 * They run after `seedOverviewExtras()` on the same database and only insert; no id of an
 * earlier row moves.
 * Dependencies: node:fs, node:url
 */

import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {{ role: string, device?: 'desktop' | 'mobile' | 'tablet' | 'short', stubs?: Array<[string, string, unknown, number]>, console?: RegExp[], actions?: string[], rejects?: RegExp, params?: Record<string, unknown>, path?: string }} State
 * @typedef {{ module: string, style: string, navModule?: string, params?: Record<string, unknown>, states: Record<string, State> }} PageSpec
 * `navModule`: the module of the router's route that draws the page, which decides whether the
 * user only reads it (test/page-golden.js markModuleReadonly). The loader sets the page name when
 * the file names none; a page the app draws inside another one names its host (`budget`).
 * The statements a seed uses; `get` only on an INSERT ... RETURNING id.
 * @typedef {{ prepare: (sql: string) => { run: (...params: unknown[]) => unknown, get: (...params: unknown[]) => { id: number } } }} Database
 * @typedef {{ db: Database, ids: Record<string, number>, shift: (key: string, days: number) => string, dates: { today: string } }} SeedOptions
 * @typedef {{ name: string, order: number, spec: PageSpec, seed?: (options: SeedOptions) => void }} PageFile
 */

export const PAGE_DIR = new URL('./page-golden/', import.meta.url);

/**
 * Every page file, checked and sorted by `order`.
 * @returns {Promise<PageFile[]>}
 */
async function loadPages() {
  const files = readdirSync(fileURLToPath(PAGE_DIR)).filter((f) => f.endsWith('.js')).sort();
  /** @type {PageFile[]} */
  const pages = [];
  for (const file of files) {
    const mod = await import(new URL(file, PAGE_DIR).href);
    const name = file.slice(0, -'.js'.length);
    if (!Number.isInteger(mod.order) || mod.order < 1) throw new Error(`test/page-golden/${file}: \`order\` must be a whole number from 1`);
    if (!mod.spec || typeof mod.spec.module !== 'string' || typeof mod.spec.style !== 'string' || !mod.spec.states) {
      throw new Error(`test/page-golden/${file}: \`spec\` needs module, style and states`);
    }
    if (mod.seed !== undefined && typeof mod.seed !== 'function') throw new Error(`test/page-golden/${file}: \`seed\` must be a function`);
    const same = pages.find((p) => p.order === mod.order);
    if (same) throw new Error(`test/page-golden/${file} and ${same.name}.js both take order ${mod.order} - the later page takes the next free number`);
    pages.push({ name, order: mod.order, spec: { navModule: name, ...mod.spec }, seed: mod.seed });
  }
  checkNavModules(pages);
  return pages.sort((a, b) => a.order - b.order);
}

/**
 * Every `navModule` names a page with a file here. A typo would not fail on its own:
 * public/permissions.js answers an unknown module with `write` (fail-open, as the
 * router), and the read-only states of that page would draw without
 * `html[data-module-readonly]`.
 * @param {Array<{ name: string, spec: PageSpec }>} pages
 */
export function checkNavModules(pages) {
  const names = new Set(pages.map((p) => p.name));
  for (const { name, spec } of pages) {
    if (spec.navModule !== undefined && !names.has(spec.navModule)) {
      throw new Error(`test/page-golden/${name}.js: \`navModule\` '${spec.navModule}' is no page under test/page-golden/`);
    }
  }
}

export const PAGE_FILES = await loadPages();

/**
 * The pages with a master, in the order of the Phase 4 plan. A page gets its
 * file before it is cut (the plan's rule), never in the same PR as the cut.
 * @type {Record<string, PageSpec>}
 */
export const PAGES = Object.fromEntries(PAGE_FILES.map((p) => [p.name, p.spec]));

/**
 * The page seeds, in page order.
 * @param {SeedOptions} options
 */
export function seedPageExtras(options) {
  for (const page of PAGE_FILES) page.seed?.(options);
}
