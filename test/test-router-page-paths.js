/**
 * test:router-page-paths - every page the router table names exists (#3222).
 *
 * Reads the table the router uses (allRoutes() in public/shell/router/routes.ts), not its text.
 * A broken page path survived every Node suite and test:page-golden: only the hand-run
 * test:document-guards opens pages by their address, and only the ones it covers.
 *
 *   - every page has the form of a page entry (isPageEntry(), the test the build itself uses)
 *     and stands under public/;
 *   - the built app names a chunk for it (`#yuvomi-page-urls` in dist/index.html), so a page the
 *     build drops is seen as well. Needs `npm run build` first.
 *
 * Run: npm run test:router-page-paths
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import { isPageEntry } from '../scripts/build/vite-plugins.ts';
import { readDist } from './dist-build.js';
import { readFileSync } from './read-source.js';
import { useLivePublic } from './live-public-loader.js';
import { withStage } from './overview-harness/stage.js';

useLivePublic();

const PAGES_PREFIX = '/pages/';

/** Every page of the route table once. */
async function routerPages() {
  const routes = await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes());
  const pages = [...new Set(routes.map((route) => route.page))].sort();
  assert.ok(pages.length >= 20, `only ${pages.length} pages in the table`);
  return pages;
}

test('every page the router table names is a page entry and exists under public/', async () => {
  for (const page of await routerPages()) {
    assert.ok(page.startsWith(PAGES_PREFIX) && isPageEntry(page.slice(PAGES_PREFIX.length)), `${page} is no page entry`);
    assert.ok(existsSync(new URL(`../public${page}`, import.meta.url)), `${page} is missing under public/`);
  }
});

test('every page the router table names is in the built app', async () => {
  const json = readDist('index.html').match(/<script type="application\/json" id="yuvomi-page-urls">(.*?)<\/script>/)?.[1];
  assert.ok(json, 'dist/index.html has no #yuvomi-page-urls');
  const built = JSON.parse(json);
  assert.deepEqual((await routerPages()).filter((page) => !(page in built)), [], 'pages without a built chunk');
});

test('every route names its document title, and only sign-in and first setup leave it to the app name', async () => {
  const routes = await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes());
  const undeclared = routes.filter((route) => route.titleKey === undefined).map((route) => route.path);
  assert.deepEqual(undeclared, [], 'a route without titleKey announces nothing when the page changes (WCAG 2.4.2)');
  assert.deepEqual(routes.filter((route) => route.titleKey === null).map((route) => route.path).sort(), ['/login', '/setup']);
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  const missing = routes.filter(({ titleKey }) => titleKey && typeof String(titleKey).split('.').reduce((at, key) => at?.[key], de) !== 'string');
  assert.deepEqual(missing.map((route) => `${route.path}: ${route.titleKey}`), [], 'the key has to exist');
});

test('the document title is "page · app" on every titled route and the bare app name on the two untitled ones', async () => {
  await withStage({}, async () => {
    const { allRoutes } = await import('../public/shell/router/routes.ts');
    const { updateBranding } = await import('../public/shell/router/branding.ts');
    const wrong = [];
    updateBranding('/login');
    const appName = document.title;
    assert.ok(appName && !appName.includes('·'), `the app name alone: ${appName}`);
    for (const { path, titleKey } of allRoutes()) {
      updateBranding(path);
      const expected = titleKey ? `${titleKey} · ${appName}` : appName;
      if (document.title !== expected) wrong.push(`${path}: ${document.title}`);
    }
    assert.deepEqual(wrong, []);
  });
});
