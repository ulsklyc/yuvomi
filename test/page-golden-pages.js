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
 * @typedef {string | { select: string, value: string } | { fill: string, value: string }} Step a click on a selector, the choice of an option of a select, or text typed into a field
 * @typedef {{ role: string, device?: 'desktop' | 'mobile' | 'tablet' | 'short', stubs?: Array<[string, string, unknown, number]>, console?: RegExp[], actions?: Step[], lucide?: boolean, rejects?: RegExp, params?: Record<string, unknown>, path?: string, offline?: boolean, shows?: string }} State
 * @typedef {{ module: string, style: string, navModule?: string | null, app?: boolean, params?: Record<string, unknown>, states: Record<string, State> }} PageSpec
 * `role`: a role of the visibility matrix seed, or `anonymous` (test/test-page-golden.js
 * ANONYMOUS) for the routes before the sign-in.
 * `navModule`: the module of the router's route that draws the page, which decides whether the
 * user only reads it (test/page-golden.js markModuleReadonly). The loader sets the page name when
 * the file names none; a page the app draws inside another one names its host (`budget`); a
 * route without a module (login, setup, ...) names `null` and gets no mark, as in the router.
 * `app`: the state loads the app itself (public/index.html with the router) at `path`
 * instead of rendering `module` into the harness document - the states the router draws
 * around a page (the `shell` page). `module` and `style` then name the router and the
 * sheet it loads for the route, for the reader; the app links its sheets itself.
 * `lucide`: the harness document loads the icons (a part that opens only with them).
 * `offline`: the connection drops once the state stood, before its `actions`.
 * `shows`: what the state is named after; without it on the page after the last step the state fails.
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
 * public/permissions.ts answers an unknown module with `write` (fail-open, as the
 * router), and the read-only states of that page would draw without
 * `html[data-module-readonly]`.
 * @param {Array<{ name: string, spec: PageSpec }>} pages
 */
export function checkNavModules(pages) {
  const names = new Set(pages.map((p) => p.name));
  for (const { name, spec } of pages) {
    if (spec.navModule !== undefined && spec.navModule !== null && !names.has(spec.navModule)) {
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
 * PARTS. CI runs the suite in parts, one job each (`page-golden` in .github/workflows/ci.yml,
 * its matrix `shard: ['1/4', ...]`): in one job it took 22-25 minutes at a limit of 25, with
 * every page about a minute (CI run 20.12.2026: 636 draws in 1,282 s, 2.0 s a draw). The job
 * passes its part as PAGE_GOLDEN_SHARD=<index>/<count>; without the variable the suite draws
 * every page, as `npm run test:page-golden` and test:document-guards do.
 *
 * A page goes to its part by its draws (two per state: markup and computed style), not by a
 * hand-kept list: the page with the most draws first, each to the part with the fewest so
 * far, a tie to the lower part. A new page needs no line here, and the parts stay level as
 * pages grow. test/test-page-golden-pages.js holds that the matrix in ci.yml draws every
 * page in exactly one part and that no part outgrows MAX_DRAWS_PER_SHARD.
 */

/**
 * The most draws one part may hold: 330 draws at 2.0 s are about 11 minutes, plus about a
 * minute for checkout, `npm ci`, the build and the browser start, under the 15 minutes the
 * job allows. A part above it needs one more part in the matrix.
 */
export const MAX_DRAWS_PER_SHARD = 330;

/**
 * Reads `<index>/<count>`; undefined or empty is no part (every page).
 * @param {string | undefined} value
 * @returns {{ index: number, count: number } | null}
 */
export function parseShard(value) {
  if (value === undefined || value === '') return null;
  const m = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(m?.[1]);
  const count = Number(m?.[2]);
  if (!m || count < 1 || index < 1 || index > count) {
    throw new Error(`PAGE_GOLDEN_SHARD=${value}: expected <index>/<count> with 1 <= index <= count`);
  }
  return { index, count };
}

/**
 * The draws of a page: markup and computed style of each state.
 * @param {PageSpec} spec
 */
export function drawsOf(spec) {
  return 2 * Object.keys(spec.states).length;
}

/**
 * The part of every page, 1-based.
 * @param {Record<string, PageSpec>} pages
 * @param {number} count
 * @returns {Map<string, number>}
 */
export function assignShards(pages, count) {
  const loads = Array.from({ length: count }, () => 0);
  /** @type {Map<string, number>} */
  const parts = new Map();
  const byDraws = Object.entries(pages)
    .sort(([a, sa], [b, sb]) => drawsOf(sb) - drawsOf(sa) || (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, spec] of byDraws) {
    let at = 0;
    for (let i = 1; i < count; i++) if (loads[i] < loads[at]) at = i;
    loads[at] += drawsOf(spec);
    parts.set(name, at + 1);
  }
  return parts;
}

/**
 * The pages one part draws, in page order; every page without a part.
 * @param {Record<string, PageSpec>} pages
 * @param {{ index: number, count: number } | null} shard
 * @returns {Record<string, PageSpec>}
 */
export function pagesOfShard(pages, shard) {
  if (shard === null) return pages;
  const parts = assignShards(pages, shard.count);
  return Object.fromEntries(Object.entries(pages).filter(([name]) => parts.get(name) === shard.index));
}

/**
 * The page seeds, in page order.
 * @param {SeedOptions} options
 */
export function seedPageExtras(options) {
  for (const page of PAGE_FILES) page.seed?.(options);
}
