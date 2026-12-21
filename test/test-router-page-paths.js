/**
 * test:router-page-paths - every page the router table names actually exists (#3222).
 *
 * public/router.js is browser-coupled and not importable (window.matchMedia and friends run at
 * module load), so this reads it as text: every `page: '...'` literal in ROUTES, SETTINGS_ROUTES,
 * HEALTH_PAGE_ROUTES and SCHEDULE_PAGE_ROUTES is a page path relative to public/ (the router's own
 * comment at router.js:532 explains the shape - `pages/<module>.js` or `pages/<module>/index.ts`,
 * isPageEntry() in scripts/build/vite-plugins.ts is the same test the build itself uses to tell a
 * page entry from a private part). A mutant that breaks one of these paths (for example the
 * `/tasks` entry, router.js:137) survived every Node suite and test:page-golden; only the
 * hand-run test:document-guards loads a page in a browser, and only for the pages it covers.
 *
 * Two checks:
 *   - every page resolves to a real file under public/, in the shape the build's own page-vs-part
 *     test (isPageEntry) accepts;
 *   - once built, dist/index.html's `#yuvomi-page-urls` script (scripts/build/vite-plugins.ts,
 *     indexHtmlPlugin) names a built chunk for every one of them - the same table the router reads
 *     for modulepreload, so a page present in the glob but dropped from the bundle (a vite config
 *     mistake, not a missing file) is caught too. Needs `npm run build` first, same as
 *     test-restore-drill.js's dist/index.html check - no build, no guard.
 *
 * Ausfuehren: node --test test/test-router-page-paths.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPageEntry } from '../scripts/build/vite-plugins.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = join(REPO, 'public');
const DIST_DIR = join(REPO, 'dist');
const ROUTER_SRC = readFileSync(join(PUBLIC_DIR, 'router.js'), 'utf8');
const PAGES_PREFIX = '/pages/';

/** Every distinct `page: '...'` path literal in the route table, as the text names them. */
function routerPagePaths() {
  const paths = new Set();
  for (const m of ROUTER_SRC.matchAll(/page:\s*'([^']+)'/g)) paths.add(m[1]);
  return [...paths].sort();
}

test('the router table names at least its known pages', () => {
  // A regression in the regex above (or router.js dropping the `page:` key entirely) would make
  // every check below vacuously pass; a floor catches that.
  const paths = routerPagePaths();
  assert.ok(paths.length >= 20, `nur ${paths.length} Seiten gefunden - liest routerPagePaths() noch den Text?`);
  assert.ok(paths.includes('/pages/tasks/index.ts'));
});

test('every page the router table names is a page, not a private part, and exists under public/', () => {
  for (const page of routerPagePaths()) {
    assert.ok(page.startsWith(PAGES_PREFIX), `${page} liegt nicht unter ${PAGES_PREFIX}`);
    const belowPages = page.slice(PAGES_PREFIX.length);
    assert.ok(isPageEntry(belowPages), `${page} hat nicht die Form einer Seite (pages/<modul>.js oder pages/<modul>/index.ts)`);
    assert.ok(existsSync(join(PUBLIC_DIR, page)), `${page} fehlt unter public/`);
  }
});

test('every page the router table names is in the built bundle (nach npm run build)', () => {
  const indexHtml = join(DIST_DIR, 'index.html');
  if (!existsSync(indexHtml)) throw new Error('dist/index.html fehlt: erst `npm run build`');
  const html = readFileSync(indexHtml, 'utf8');
  const script = html.match(/<script[^>]*\bid="yuvomi-page-urls"[^>]*>([\s\S]*?)<\/script>/);
  assert.ok(script, 'dist/index.html hat kein #yuvomi-page-urls');
  const urls = JSON.parse(script[1]);
  const missing = routerPagePaths().filter((page) => !(page in urls));
  assert.deepEqual(missing, [], `Seiten ohne gebauten Chunk in #yuvomi-page-urls: ${missing.join(', ')}`);
});
