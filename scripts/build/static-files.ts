/**
 * Module: what the build ships besides the module graph (Phase 1a, section D)
 * Purpose: Vite bundles what `index.html` and the facades reach through `import`.
 *          Everything else the app loads by URL - classic scripts in <head>, the
 *          stylesheets the router attaches per page, locale files fetched by
 *          i18n.js, icons - is copied from public/ to dist/ by name from this
 *          list, and files of npm packages from PACKAGE_COPIES. `publicDir` is off on
 *          purpose: it copies whatever someone drops in, this list makes every
 *          shipped file a decision (`test:static-copy-list` holds it against the
 *          directory). Plain data, no imports: the tests read it natively.
 * Paths are relative to public/. An entry is a file, a directory ending in `/`
 * (copied recursively) or `dir/*.ext` (one level, one extension). The first
 * matching entry decides whether a file is precached by the service worker.
 * Abhaengigkeiten: keine (reine Daten; Build-Plugins und Tests lesen sie nativ)
 */

export interface CopyEntry {
  path: string;
  precache: boolean;
  why: string;
}

/** Ungehashed module entries with a fixed path: the third-party module contract (docs/SPEC.md, "Third-Party Modules"). */
export const FACADES: readonly string[] = ['api.js', 'i18n.js', 'utils/html.js'];

/**
 * The classic scripts (`<script src>` without `type="module"`) the app writes
 * itself. They stay .js on purpose: a classic script is shipped as written,
 * nothing compiles it, and the ones before the browser floor must parse on a
 * browser below it (test:browser-floor-page). Each carries `// @ts-check` and
 * JSDoc; public/tsconfig.classic.json checks exactly these files against lib
 * es2015 + dom (`npm run typecheck`: no API younger than ES2015 unguarded;
 * TypeScript 7 has no lower lib than that - `es5` resolves the same), and
 * test:static-copy-list holds this list against that project, the HTML pages
 * and the top level of public/. The syntax floor (ES5) is test:browser-floor-page.
 * lucide.min.js comes from the npm package lucide (PACKAGE_COPIES), not ours,
 * and is not on this list.
 */
export const CLASSIC_SCRIPTS: readonly string[] = [
  'browser-floor.js',
  'night-hours.js',
  'theme-init.js',
  'lang-init.js',
  'static-page-title.js',
  'boot-fetch.js',
  'lucide-scope.js',
];

export const COPY_LIST: readonly CopyEntry[] = [
  { path: 'browser-floor.js', precache: true, why: 'classic ES5 script, first in <head> of index.html and offline.html: sends a browser below the floor to browser-too-old.html' },
  { path: 'browser-too-old.html', precache: true, why: 'the static notice for browsers below the floor; precached so a worker from before an update serves it offline too' },
  { path: 'static-page-title.js', precache: true, why: 'classic ES5 script at the end of browser-too-old.html and offline.html, sets <title> in the page language' },
  { path: 'night-hours.js', precache: true, why: 'classic script in <head> of index.html and offline.html' },
  { path: 'theme-init.js', precache: true, why: 'classic script in <head>, sets the theme before the first paint' },
  { path: 'lang-init.js', precache: true, why: 'classic script in <head>, sets lang before the first paint' },
  { path: 'boot-fetch.js', precache: true, why: 'classic script in <head>, starts the boot requests' },
  { path: 'lucide-scope.js', precache: true, why: 'classic deferred script right after the icon bundle' },
  { path: 'favicon.ico', precache: true, why: 'linked from index.html' },
  { path: 'icons/', precache: true, why: 'linked from index.html, manifest.json and the push handler in sw.js' },
  { path: 'manifest.json', precache: true, why: 'the PWA manifest file (the /manifest.webmanifest route renders its own)' },
  { path: 'offline.html', precache: true, why: 'the service worker answers with it when nothing else is cached' },
  { path: 'robots.txt', precache: false, why: 'for crawlers, not for the app' },
  { path: 'locales/de.json', precache: true, why: 'DEFAULT_LOCALE of i18n.js: the fallback language must be there offline' },
  { path: 'locales/*.json', precache: false, why: 'fetched by i18n.js; the worker caches the device language on demand (CACHE_LOCALE)' },
  { path: 'styles/', precache: true, why: 'linked from index.html (vite-ignore keeps the cascade order) or attached by the router per page' },
  { path: 'vendor/', precache: false, why: 'license and notes of the one hand-copied glyph (balloon in utils/event-icon.ts)' },
];

/**
 * Files of an npm package that the build copies as they are, instead of
 * bundling them. The exact pin in package.json and the hash in the lockfile say
 * where they come from; test:vendor-policy holds the list (COPIED_PACKAGES) and
 * the notices. Only for what must keep an address of its own - everything else
 * is imported and bundled.
 */
export interface PackageCopy {
  /** Package name in package.json, pinned exactly. */
  pkg: string;
  /** File in the package, or a directory ending in `/` (all files below it). */
  from: string;
  /** Path in dist/; for a directory the target directory. */
  to: string;
  precache: boolean;
  why: string;
  /** The file names a source map that is not shipped: its last line, `//# sourceMappingURL=...`, is left out. */
  dropSourceMapLine?: true;
}

export const PACKAGE_COPIES: readonly PackageCopy[] = [
  // legacy/build, not build/: build/ is untranspiled and drops the older browsers of docs/installation.md.
  { pkg: 'pdfjs-dist', from: 'legacy/build/pdf.min.mjs', to: 'vendor/pdfjs/pdf.min.mjs', precache: false, why: 'imported by the document viewer and the thumbnails at runtime; a bundled chunk would land in the precache, and documents are not offline (#2634)' },
  { pkg: 'pdfjs-dist', from: 'legacy/build/pdf.worker.min.mjs', to: 'vendor/pdfjs/pdf.worker.min.mjs', precache: false, why: 'started by pdf.js by its address (GlobalWorkerOptions.workerSrc)' },
  { pkg: 'pdfjs-dist', from: 'standard_fonts/', to: 'vendor/pdfjs/standard_fonts/', precache: false, why: 'fetched by pdf.js by name for PDFs that embed no fonts (standardFontDataUrl), with their licenses' },
  { pkg: 'pdfjs-dist', from: 'LICENSE', to: 'vendor/pdfjs/LICENSE', precache: false, why: 'the license next to the files it covers' },
  { pkg: 'lucide', from: 'dist/umd/lucide.min.js', to: 'lucide.min.js', precache: true, dropSourceMapLine: true, why: 'classic deferred script in <head>, the icon bundle (window.lucide); lucide-scope.js right after it wraps the global' },
  { pkg: 'lucide', from: 'LICENSE', to: 'vendor/lucide/LICENSE', precache: false, why: 'the header of lucide.min.js points at a LICENSE file' },
];

/**
 * Shipped, but left out of the precache although the copy list or the module
 * graph reaches them. Same set as the hand lists in sw.js before the build:
 * opt-in modules most installations never open, the sign-up and recovery pages
 * that make no sense offline, and stylesheets that were never precached.
 */
export const OFFLINE_EXCLUDED: readonly string[] = [
  'pages/join/index.ts',
  'pages/forgot-password/index.ts',
  'pages/reset-password/index.ts',
  'pages/setup/index.ts',
  'pages/waste/index.ts',
  'pages/schedule/index.ts',
  'pages/housekeeping/index.ts',
  'styles/waste.css',
  'styles/housekeeping.css',
  'styles/subscriptions.css',
  'styles/split-expenses.css',
  'styles/rewards.css',
  'styles/health.css',
];

/** Files under public/ that never reach dist/ as they are. */
export const NOT_COPIED: readonly { path: string; why: string }[] = [
  { path: 'index.html', why: 'the HTML entry, written by Vite' },
  { path: 'sw.js', why: 'written to dist/ by the service-worker plugin with the precache list filled in' },
  { path: 'tsconfig.json', why: 'type checking of the sources, not part of the app' },
  { path: 'tsconfig.classic.json', why: 'type checking of the classic scripts (CLASSIC_SCRIPTS) against lib es2015, not part of the app' },
  { path: 'tsconfig.sw.json', why: 'type checking of sw.js against lib webworker, not part of the app' },
  { path: 'components/category-manager/types.ts', why: 'types only (configuration and rows of the category manager); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'components/detail-view/types.ts', why: 'types only (options and shared state of the read view); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'components/comments/types.ts', why: 'types only (what the comment thread reads); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'components/task-detail/types.ts', why: 'types only (what the read view of a task reads and passes on); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'components/modal/types.ts', why: 'types only (options and handle of the shared dialog); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'utils/quick-add/types.ts', why: 'types only (vocabulary and results of the quick-add parser); the parser imports it with `import type`, which leaves nothing at run time' },
  { path: 'pages/documents/types.ts', why: 'types only (rows and state of the documents page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/meals/types.ts', why: 'types only (rows and state of the meals page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/health/types.ts', why: 'types only (rows and state of the health page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/split-expenses/types.ts', why: 'types only (rows and state of the split expenses page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/tasks/types.ts', why: 'types only (rows and state of the tasks page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/waste/types.ts', why: 'types only (rows and state of the waste page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/housekeeping/types.ts', why: 'types only (rows and state of the housekeeping page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/subscriptions/types.ts', why: 'types only (rows and state of the subscriptions page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/inventory/types.ts', why: 'types only (rows and state of the inventory page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/rewards/types.ts', why: 'types only (rows and state of the rewards page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/birthdays/types.ts', why: 'types only (rows and state of the birthdays page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/contacts/types.ts', why: 'types only (rows and state of the contacts page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/notes/types.ts', why: 'types only (rows and state of the notes page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/budget/types.ts', why: 'types only (rows and state of the budget page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/pantry/types.ts', why: 'types only (rows and state of the pantry page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/shopping/types.ts', why: 'types only (rows and state of the shopping page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'utils/schedule-types.ts', why: 'types only (shift types and entries of the schedule, shared with the dashboard tile); the importers use `import type`, which leaves nothing at run time' },
  { path: 'pages/schedule/types.ts', why: 'types only (rows and state of the schedule page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'pages/recipes/types.ts', why: 'types only (rows and state of the recipes page); the parts import it with `import type`, which leaves nothing at run time' },
  { path: 'utils/safe-url.ts', why: 'the gate for URL bindings of lit-html templates (Phase 3, E5); no template binds a URL yet, it is bundled with its first importer' },
];

/** Is `rel` (relative to public/) matched by `entry`? */
export function matchesEntry(entry: CopyEntry, rel: string): boolean {
  if (entry.path.endsWith('/')) return rel.startsWith(entry.path);
  const star = entry.path.indexOf('/*.');
  if (star >= 0) {
    const dir = entry.path.slice(0, star + 1);
    const ext = entry.path.slice(star + 2);
    return rel.startsWith(dir) && !rel.slice(dir.length).includes('/') && rel.endsWith(ext);
  }
  return rel === entry.path;
}

/** The entry that puts `rel` into dist/: a package file by its target, else the first match in COPY_LIST, or null. */
export function copyEntryFor(rel: string): CopyEntry | null {
  const fromPackage = PACKAGE_COPIES.map(({ to, precache, why }) => ({ path: to, precache, why }));
  return [...fromPackage, ...COPY_LIST].find((entry) => matchesEntry(entry, rel)) ?? null;
}
