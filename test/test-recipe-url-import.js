/**
 * Test: Generic schema.org JSON-LD recipe URL importer (#1890)
 * Covers:
 * - Plain `Recipe` JSON-LD block
 * - `@graph` block (with WebPage, BreadcrumbList, ImageObject)
 * - `@type` as array containing `Recipe` and `https://schema.org/Recipe`
 * - `recipeIngredient` kept whole in `name` with `quantity: null` (DECISIONS.md Entry 8)
 * - `recipeInstructions` as strings, `HowToStep`, and `HowToSection` lists
 * - `image` as string, `ImageObject`, array, relative URL resolution
 * - Malformed JSON-LD block skipped in favor of a valid block
 * - Page without a `Recipe` block -> 422 `recipes_import_no_recipe`
 * - SSRF refusal: loopback, RFC1918, link-local, IPv6, localhost, .local,
 *   IPv4-mapped IPv6 DNS answer, and redirect to private IP
 * - Fetch limits: Content-Type, response size, redirects, HTTP status, timeout
 * - Safe image fetching: valid PNG data URL, SVG/mismatch/oversized/private omitted
 * - Express route: validation, SSRF refusal, no-DB-write guarantee, duplicate source URL detection
 *
 * Run: node --test test/test-recipe-url-import.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
// @ts-expect-error express has no bundled types in this repo
import express from 'express';

import {
  RecipeUrlImportError,
  canonicalSourceUrl,
  createImportLookup,
  extractImageUrl,
  extractIngredients,
  extractInstructions,
  extractJsonLdBlocks,
  fetchHtmlPage,
  fetchRecipeImage,
  findRecipeNode,
  importRecipeFromUrl,
  parseRecipeFromHtml,
  validateImportUrl,
} from '../server/services/recipe-url-import.js';
import { safeRequest } from '../server/utils/http.js';
import { MAX_PREPARATION } from '../server/api/formats.ts';
import { MAX_INGREDIENTS } from '../server/openapi/array-limits.js';

const dbmod = await import('../server/db.js');
const { default: recipesRouter, createImportUrlHandler, findDuplicateBySourceUrl } = await import('../server/routes/recipes.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { validateRequest } = await import('../server/api/validate-request.ts');

// Minimal valid 1x1 PNG bytes.
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const FIXTURE_PLAIN_RECIPE = `<!doctype html>
<html>
<head>
  <title>Simple Pancakes</title>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Recipe",
    "name": "Simple &amp; Fluffy Pancakes",
    "recipeIngredient": [
      "200 g flour",
      "2 eggs",
      "300 ml milk",
      "   ",
      "1 pinch salt"
    ],
    "recipeInstructions": [
      "Whisk flour, eggs, milk, and salt.",
      "Cook in a lightly greased pan until golden."
    ],
    "image": "https://example.com/images/pancakes.png"
  }
  </script>
</head>
<body><h1>Not scraped</h1></body>
</html>`;

const FIXTURE_GRAPH_RECIPE = `<!doctype html>
<html>
<head>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "WebPage", "@id": "https://chef.example/spaghetti/#webpage", "name": "Page" },
      { "@type": "BreadcrumbList", "itemListElement": [] },
      {
        "@type": ["CreativeWork", "https://schema.org/Recipe"],
        "name": "Spaghetti Aglio e Olio",
        "image": {
          "@type": "ImageObject",
          "url": "/media/spaghetti.jpg",
          "width": 1200,
          "height": 800
        },
        "recipeIngredient": [
          "400 g Spaghetti",
          "4 Knoblauchzehen",
          "80 ml Olivenöl"
        ],
        "recipeInstructions": [
          { "@type": "HowToStep", "name": "Pasta kochen", "text": "Spaghetti in Salzwasser bissfest kochen." },
          { "@type": "HowToStep", "text": "Knoblauch in Olivenöl sanft anbraten." },
          { "@type": "HowToStep", "name": "Vermengen", "text": "Vermengen" }
        ]
      }
    ]
  }
  </script>
</head>
<body></body>
</html>`;

const FIXTURE_HOWTO_SECTIONS = `<!doctype html>
<html>
<head>
  <script type="application/ld+json">{ invalid json here </script>
  <script type="application/ld+json; charset=utf-8">
  {
    "@context": "https://schema.org",
    "@type": "Recipe",
    "name": "Tarte aux Pommes",
    "image": [
      "javascript:alert(1)",
      { "@type": "ImageObject", "contentUrl": "https://cdn.example/tarte.webp" }
    ],
    "recipeIngredient": [
      "1 sheet puff pastry",
      "4 <b>apples</b>"
    ],
    "recipeInstructions": [
      {
        "@type": "HowToSection",
        "name": "Vorbereitung",
        "itemListElement": [
          { "@type": "HowToStep", "text": "Backofen auf 200 °C vorheizen." },
          { "@type": "HowToStep", "name": "Äpfel schneiden", "text": "Äpfel schälen und in feine Scheiben schneiden." }
        ]
      },
      {
        "@type": "HowToSection",
        "name": "Backen",
        "itemListElement": [
          "Teig ausrollen und mit Äpfeln belegen.",
          { "@type": "HowToStep", "text": "25 Minuten goldbraun backen." }
        ]
      }
    ]
  }
  </script>
</head>
<body></body>
</html>`;

const FIXTURE_NO_RECIPE = `<!doctype html>
<html>
<head>
  <title>Just a blog post</title>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Article", "headline": "Kitchen tips" },
      { "@type": "WebPage", "name": "Blog" }
    ]
  }
  </script>
</head>
<body><p>Hello world</p></body>
</html>`;

// ---------------------------------------------------------------------------
// Parsing unit tests (pure)
// ---------------------------------------------------------------------------

test('plain Recipe JSON-LD block maps title, whole-line ingredients, instructions, and URL', () => {
  const parsed = parseRecipeFromHtml(FIXTURE_PLAIN_RECIPE, 'https://example.com/pancakes');
  assert.ok(parsed);
  assert.equal(parsed.title, 'Simple & Fluffy Pancakes');
  assert.equal(parsed.recipe_url, 'https://example.com/pancakes');
  assert.equal(parsed.notes, null);
  assert.equal(parsed.image_url, 'https://example.com/images/pancakes.png');

  // DECISIONS.md Entry 8: ingredients stay whole in `name`, never split into quantity.
  assert.deepEqual(
    parsed.ingredients.map((i) => ({ name: i.name, quantity: i.quantity })),
    [
      { name: '200 g flour', quantity: null },
      { name: '2 eggs', quantity: null },
      { name: '300 ml milk', quantity: null },
      { name: '1 pinch salt', quantity: null },
    ],
  );
  assert.equal(parsed.ingredients[0].category, 'Backwaren');
  assert.equal(parsed.ingredients[2].category, 'Milchprodukte');
  assert.equal(
    parsed.preparation,
    '1. Whisk flour, eggs, milk, and salt.\n2. Cook in a lightly greased pan until golden.',
  );
});

test('@graph JSON-LD block resolves Recipe node, ImageObject relative URL, and HowToStep list', () => {
  const parsed = parseRecipeFromHtml(FIXTURE_GRAPH_RECIPE, 'https://chef.example/spaghetti/');
  assert.ok(parsed);
  assert.equal(parsed.title, 'Spaghetti Aglio e Olio');
  assert.equal(parsed.image_url, 'https://chef.example/media/spaghetti.jpg');
  assert.deepEqual(
    parsed.ingredients.map((i) => ({ name: i.name, quantity: i.quantity })),
    [
      { name: '400 g Spaghetti', quantity: null },
      { name: '4 Knoblauchzehen', quantity: null },
      { name: '80 ml Olivenöl', quantity: null },
    ],
  );
  // Step 3 has identical name & text, so it must not duplicate as "Vermengen: Vermengen".
  assert.equal(
    parsed.preparation,
    [
      '1. Pasta kochen: Spaghetti in Salzwasser bissfest kochen.',
      '2. Knoblauch in Olivenöl sanft anbraten.',
      '3. Vermengen',
    ].join('\n'),
  );
});

test('HowToSection instructions flatten cleanly and malformed earlier script blocks are skipped', () => {
  const parsed = parseRecipeFromHtml(FIXTURE_HOWTO_SECTIONS, 'https://bakery.example/tarte');
  assert.ok(parsed);
  assert.equal(parsed.title, 'Tarte aux Pommes');
  assert.equal(parsed.image_url, 'https://cdn.example/tarte.webp');
  assert.deepEqual(
    parsed.ingredients.map((i) => i.name),
    ['1 sheet puff pastry', '4 apples'],
  );
  assert.equal(
    parsed.preparation,
    [
      'Vorbereitung',
      '1. Backofen auf 200 °C vorheizen.',
      '2. Äpfel schneiden: Äpfel schälen und in feine Scheiben schneiden.',
      'Backen',
      '3. Teig ausrollen und mit Äpfeln belegen.',
      '4. 25 Minuten goldbraun backen.',
    ].join('\n'),
  );
});

test('page without a Recipe node returns null', () => {
  assert.equal(parseRecipeFromHtml(FIXTURE_NO_RECIPE, 'https://blog.example/tips'), null);
  assert.equal(extractJsonLdBlocks('<html></html>').length, 0);
  assert.equal(findRecipeNode([{ '@type': 'Organization' }]), null);
});

test('extractImageUrl ignores non-http(s) URLs and supports arrays/objects', () => {
  assert.equal(extractImageUrl('data:image/png;base64,AAAA', 'https://example.com/'), null);
  assert.equal(extractImageUrl('file:///etc/passwd', 'https://example.com/'), null);
  assert.equal(extractImageUrl(['/a.jpg', '/b.jpg'], 'https://example.com/sub/page'), 'https://example.com/a.jpg');
  assert.equal(extractImageUrl({ contentUrl: 'https://cdn.example/x.png' }, 'https://example.com/'), 'https://cdn.example/x.png');
  assert.equal(extractInstructions(null), null);
  assert.deepEqual(extractIngredients(null), []);
});

test('canonicalSourceUrl strips fragment and trailing slash for duplicate matching', () => {
  assert.equal(
    canonicalSourceUrl('https://Example.COM/recipe/pasta/#comments'),
    canonicalSourceUrl('https://example.com/recipe/pasta'),
  );
  assert.equal(
    canonicalSourceUrl('https://example.com/recipe/pasta/'),
    canonicalSourceUrl('https://example.com/recipe/pasta'),
  );
});

// ---------------------------------------------------------------------------
// SSRF guard tests
// ---------------------------------------------------------------------------

test('validateImportUrl refuses invalid schemes and private/reserved targets', () => {
  const invalidUrls = ['', 'not-a-url', 'file:///etc/passwd', 'ftp://example.com/r', 'javascript:alert(1)', 123];
  for (const url of invalidUrls) {
    assert.throws(
      () => validateImportUrl(url),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 400 && err.reason === 'recipes_import_url_invalid',
      `expected invalid for ${String(url)}`,
    );
  }

  const blockedUrls = [
    'http://127.0.0.1/recipe',
    'http://10.0.0.1/recipe',
    'http://172.16.0.5/recipe',
    'http://192.168.1.20/recipe',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/recipe',
    'http://localhost/recipe',
    'http://recipe.local/',
    'http://internal.home.arpa/',
  ];
  for (const url of blockedUrls) {
    assert.throws(
      () => validateImportUrl(url),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 400 && err.reason === 'recipes_import_blocked',
      `expected SSRF block for ${url}`,
    );
  }
});

test('fetchHtmlPage refuses DNS resolving to private IP or IPv4-mapped IPv6', async () => {
  const privateDns = (/** @type {any} */ _host, /** @type {any} */ _opts, /** @type {any} */ cb) => cb(null, [{ address: '::ffff:192.168.0.1', family: 6 }]);
  await assert.rejects(
    () => fetchHtmlPage('http://public-name.example/recipe', { lookup: privateDns }),
    (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 400 && err.reason === 'recipes_import_blocked',
  );
});

test('a name that resolves to any internal address is refused: IPv4, IPv6, mapped, link-local, metadata', async () => {
  const answers = [
    '127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.1.1', '100.100.100.200', '169.254.169.254', '0.0.0.0',
    '::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::a9fe:a9fe',
  ];
  for (const address of answers) {
    const family = address.includes(':') ? 6 : 4;
    // Behind a public address as well: one internal answer is enough.
    const dns = (/** @type {any} */ _host, /** @type {any} */ _opts, /** @type {any} */ cb) => cb(null, [
      { address: '93.184.216.34', family: 4 }, { address, family },
    ]);
    await assert.rejects(
      () => fetchHtmlPage('http://public-name.example/recipe', { lookup: dns }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.reason === 'recipes_import_blocked',
      `DNS answer ${address}`,
    );
  }
});

// ---------------------------------------------------------------------------
// Local HTTP fixture server tests (redirects, limits, charset, image fetch)
// ---------------------------------------------------------------------------

/**
 * @param {http.RequestListener} handler
 * @param {(base: string) => Promise<void>} fn
 */
async function withFixtureServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
}

test('importRecipeFromUrl fetches HTML + PNG image and returns draft', async () => {
  await withFixtureServer((req, res) => {
    if (req.url === '/recipe') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Recipe',
        name: 'Fixture Soup',
        recipeIngredient: ['500 ml vegetable broth', '2 carrots'],
        recipeInstructions: [{ '@type': 'HowToStep', text: 'Simmer for 20 minutes.' }],
        image: '/soup.png',
        recipeYield: ['4', '4 servings'],
        nutrition: { servingSize: '1 serving', calories: '180 kcal' },
      })}</script></head><body></body></html>`);
      return;
    }
    if (req.url === '/soup.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(TINY_PNG.length) });
      res.end(TINY_PNG);
      return;
    }
    res.writeHead(404);
    res.end();
  }, async (base) => {
    const draft = await importRecipeFromUrl(`${base}/recipe`, { allowPrivate: true });
    assert.equal(draft.title, 'Fixture Soup');
    assert.equal(draft.recipe_url, `${base}/recipe`);
    assert.equal(draft.preparation, '1. Simmer for 20 minutes.');
    assert.equal(draft.notes, null);
    assert.deepEqual(draft.ingredients.map((i) => i.name), ['500 ml vegetable broth', '2 carrots']);
    assert.equal(draft.ingredients[0].quantity, null);
    assert.deepEqual([draft.servings, draft.nutrition.energy_kcal, draft.nutrition.fat_g], [4, 180, null]);
    assert.equal(draft.image_data, `data:image/png;base64,${TINY_PNG.toString('base64')}`);
  });
});

test('importRecipeFromUrl throws recipes_import_no_recipe when HTML has no Recipe JSON-LD', async () => {
  await withFixtureServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(FIXTURE_NO_RECIPE);
  }, async (base) => {
    await assert.rejects(
      () => importRecipeFromUrl(`${base}/blog`, { allowPrivate: true }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 422 && err.reason === 'recipes_import_no_recipe',
    );
  });
});

test('fetchHtmlPage enforces content-type, size limit, HTTP status, redirect limit, and SSRF on redirect', async () => {
  await withFixtureServer((req, res) => {
    if (req.url === '/json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"not":"html"}');
      return;
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('x'.repeat(2000));
      return;
    }
    if (req.url === '/error') {
      res.writeHead(404, { 'Content-Type': 'text/html' });
      res.end('missing');
      return;
    }
    if (req.url === '/loop') {
      res.writeHead(302, { Location: '/loop' });
      res.end();
      return;
    }
    if (req.url === '/latin1') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=iso-8859-1' });
      res.end(Buffer.from('<p>Käsekuchen</p>', 'latin1'));
      return;
    }
    if (req.url === '/slow') {
      const timer = setTimeout(() => {
        if (!res.destroyed) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('late');
        }
      }, 400);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (req.url === '/to-private') {
      res.writeHead(302, { Location: 'http://127.0.0.1:1/secret' });
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  }, async (base) => {
    await assert.rejects(
      () => fetchHtmlPage(`${base}/json`, { allowPrivate: true }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 422 && err.reason === 'recipes_import_not_html',
    );
    await assert.rejects(
      () => fetchHtmlPage(`${base}/big`, { allowPrivate: true, maxBytes: 500 }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 422 && err.reason === 'recipes_import_too_large',
    );
    await assert.rejects(
      () => fetchHtmlPage(`${base}/error`, { allowPrivate: true }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError
        && err.status === 502
        && err.reason === 'recipes_import_http_status'
        && err.params?.status === 404,
    );
    await assert.rejects(
      () => fetchHtmlPage(`${base}/loop`, { allowPrivate: true, maxRedirects: 2 }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 502 && err.reason === 'recipes_import_unreachable',
    );
    await assert.rejects(
      () => fetchHtmlPage(`${base}/slow`, { allowPrivate: true, timeoutMs: 80 }),
      (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.status === 504 && err.reason === 'recipes_import_timeout',
    );
    const latin = await fetchHtmlPage(`${base}/latin1`, { allowPrivate: true });
    assert.equal(latin, '<p>Käsekuchen</p>');
  });
});

/**
 * A connect lookup under the REAL guard with one exception: `fixture.test` is
 * the local fixture server. Every other name and address is judged as in
 * production, so a redirect away from the fixture meets the real rules.
 * @param {Record<string, string>} [dns] further names and what DNS answers
 */
function fixtureLookup(dns = {}) {
  const guard = createImportLookup({
    lookup: (/** @type {string} */ host, /** @type {any} */ _o, /** @type {any} */ cb) => {
      const address = dns[host] ?? host;
      cb(null, [{ address, family: address.includes(':') ? 6 : 4 }]);
    },
  });
  return (/** @type {string} */ host, /** @type {any} */ opts, /** @type {any} */ cb) => {
    if (host !== 'fixture.test') return guard(host, opts, cb);
    return opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4);
  };
}

const isBlocked = (/** @type {any} */ err) => err instanceof RecipeUrlImportError && err.reason === 'recipes_import_blocked';

test('every redirect is checked again: private literals, names and DNS answers are never connected', async () => {
  let secretHits = 0;
  let target = '';
  await withFixtureServer((req, res) => {
    if (req.url === '/secret') { secretHits += 1; res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('secret'); return; }
    res.writeHead(302, { Location: target });
    res.end();
  }, async (base) => {
    const port = new URL(base).port;
    for (const host of [
      '127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', 'localhost', 'localhost.',
      '2130706433', '0.0.0.0', '169.254.169.254', '[fe80::1]', 'nas.local', 'rebind.example',
    ]) {
      target = `http://${host}:${port}/secret`;
      await assert.rejects(
        () => fetchHtmlPage(`http://fixture.test:${port}/start`, {
          connectLookup: fixtureLookup({ 'rebind.example': '127.0.0.1', 'localhost.': '127.0.0.1' }),
        }),
        isBlocked,
        `redirect to ${host}`,
      );
    }
    assert.equal(secretHits, 0);
  });
});

test('an internal host name is refused whatever DNS answers for it', async () => {
  const publicDns = (/** @type {any} */ _h, /** @type {any} */ _o, /** @type {any} */ cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]);
  for (const host of ['localhost', 'nas.local', 'db.internal', 'router.home.arpa']) {
    const err = await new Promise((resolve) => createImportLookup({ lookup: publicDns })(host, { all: true }, resolve));
    assert.equal(/** @type {Error} */ (err)?.name, 'BlockedAddressError', host);
  }
});

test('a socket another caller left open never carries an import past the guard', async () => {
  let hits = 0;
  await withFixtureServer((_req, res) => {
    hits += 1;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('internal');
  }, async (base) => {
    const url = `http://pooled.example:${new URL(base).port}/`;
    const dns = (/** @type {string} */ _h, /** @type {any} */ opts, /** @type {any} */ cb) => (
      opts?.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4));
    // A subsystem that may reach the home network (Immich, WebDAV) used this host.
    const first = await safeRequest(url, { lookup: dns });
    for await (const _ of first.body);
    await new Promise((resolve) => setImmediate(resolve));
    await assert.rejects(() => fetchHtmlPage(url, { lookup: dns }), isBlocked);
    assert.equal(hits, 1);
  });
});

test('an address that grows past the link limit when encoded is refused before the fetch', () => {
  assert.throws(() => validateImportUrl(`https://example.com/${'ü'.repeat(400)}`), (/** @type {any} */ e) => e.reason === 'recipes_import_url_invalid');
});

test('a URL that carries a user name or password is refused', () => {
  for (const url of ['https://user:pw@example.com/r', 'https://user@example.com/r']) {
    assert.throws(() => validateImportUrl(url), (/** @type {any} */ e) => e.reason === 'recipes_import_url_invalid', url);
  }
});

test('the time limit covers a body that trickles, gzip included', async () => {
  await withFixtureServer((req, res) => {
    const gzip = req.url === '/gz';
    res.writeHead(200, { 'Content-Type': 'text/html', ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
    res.write(gzip ? zlib.gzipSync('<p>').subarray(0, 5) : '<p>');
  }, async (base) => {
    for (const path of ['/plain', '/gz']) {
      await assert.rejects(
        () => fetchHtmlPage(`${base}${path}`, { allowPrivate: true, timeoutMs: 150 }),
        (/** @type {any} */ e) => e.reason === 'recipes_import_timeout',
        path,
      );
    }
  });
});

test('the time limit is named also where the broken body does not say why', async () => {
  // A body may end with a bare ECONNRESET, without the timeout as its cause.
  const read = Readable.prototype[Symbol.asyncIterator];
  Readable.prototype[Symbol.asyncIterator] = /** @type {any} */ (/** @this {Readable} */ async function* bare() {
    try {
      yield* { [Symbol.asyncIterator]: () => read.call(this) };
    } catch {
      throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
    }
  });
  try {
    await withFixtureServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<p>');
      if (req.url === '/cut') setImmediate(() => res.destroy());
    }, async (base) => {
      const reason = async (/** @type {string} */ path, /** @type {number} */ timeoutMs) => {
        const e = await fetchHtmlPage(`${base}${path}`, { allowPrivate: true, timeoutMs }).then(() => null, (/** @type {any} */ err) => err);
        return [e?.reason, e?.status];
      };
      assert.deepEqual(await reason('/slow', 150), ['recipes_import_timeout', 504]);
      assert.deepEqual(await reason('/cut', 5000), ['recipes_import_unreachable', 502], 'cut before the limit is no timeout');
    });
  } finally {
    Readable.prototype[Symbol.asyncIterator] = read;
  }
});

test('the size limit counts the unpacked page', async () => {
  await withFixtureServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
    res.end(zlib.gzipSync('x'.repeat(100_000)));
  }, async (base) => {
    await assert.rejects(
      () => fetchHtmlPage(`${base}/bomb`, { allowPrivate: true, maxBytes: 1000 }),
      (/** @type {any} */ e) => e.reason === 'recipes_import_too_large',
    );
  });
});

test('hostile markup is read in linear time', () => {
  const started = Date.now();
  extractJsonLdBlocks('<script '.repeat(100_000));
  extractJsonLdBlocks('<script>'.repeat(100_000));
  extractIngredients(Array.from({ length: 2000 }, () => '['.repeat(20_000)));
  extractInstructions(Array.from({ length: 2000 }, () => ({ '@type': 'HowToStep', text: '<!--'.repeat(5000) })));
  parseRecipeFromHtml(`<script type="application/ld+json">${JSON.stringify({
    '@type': 'Recipe', name: '<a '.repeat(200_000),
  })}</script>`, 'https://example.com/');
  assert.ok(Date.now() - started < 4000, `took ${Date.now() - started} ms`);
});

test('a page cannot hand over more ingredients or longer text than a recipe may hold', () => {
  const many = extractIngredients(Array.from({ length: 900 }, (_, i) => `item ${i}`));
  assert.equal(many.length, MAX_INGREDIENTS);
  const long = extractInstructions(Array.from({ length: 100 }, () => 'word '.repeat(200)));
  assert.ok(long && long.length <= MAX_PREPARATION);
});

/** @param {Record<string, unknown>} recipe @param {unknown[]} [graph] */
const pageOf = (recipe, graph = []) => `<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@graph': [{ '@type': 'Recipe', name: 'X', ...recipe }, ...graph],
})}</script>`;

test('what an import leaves out is named, whichever limit cut it', () => {
  const truncated = (/** @type {Record<string, unknown>} */ recipe) => parseRecipeFromHtml(pageOf(recipe), 'https://example.com/')?.truncated;
  const step = (/** @type {string} */ text) => ({ '@type': 'HowToStep', text });
  assert.deepEqual(truncated({ recipeInstructions: [step('Boil.')], recipeIngredient: ['1 egg'] }), []);
  assert.deepEqual(truncated({}), []);
  // The limit of the recipe field: 20000 characters.
  assert.deepEqual(truncated({ recipeInstructions: Array.from({ length: 30 }, () => step('word '.repeat(190))) }), ['preparation']);
  // The limits of the import, although the text would fit: steps, one step, markup.
  assert.deepEqual(truncated({ recipeInstructions: Array.from({ length: 201 }, (_, i) => step(`s${i}`)) }), ['preparation']);
  assert.deepEqual(truncated({ recipeInstructions: Array.from({ length: 200 }, (_, i) => step(`s${i}`)) }), []);
  assert.deepEqual(truncated({ recipeInstructions: [step('a'.repeat(4001))] }), ['preparation']);
  assert.deepEqual(truncated({ recipeInstructions: `<p class="${'x'.repeat(60)}">Step.</p>`.repeat(400) }), ['preparation']);
  assert.deepEqual(truncated({ recipeInstructions: [{ '@type': 'HowToSection', name: 'A', itemListElement: Array.from({ length: 300 }, () => step(`<b class="${'x'.repeat(200)}">s</b>`)) }] }), ['preparation']);
  assert.deepEqual(truncated({ recipeIngredient: Array.from({ length: MAX_INGREDIENTS }, (_, i) => `i${i}`) }), []);
  assert.deepEqual(truncated({ recipeIngredient: Array.from({ length: MAX_INGREDIENTS + 1 }, (_, i) => `i${i}`) }), ['ingredients']);
  assert.deepEqual(truncated({ recipeIngredient: ['long '.repeat(60)] }), ['ingredients']);
  // Empty entries are nothing to miss.
  assert.deepEqual(truncated({ recipeIngredient: [...Array.from({ length: MAX_INGREDIENTS }, (_, i) => `i${i}`), '', ' '] }), []);
});

test('a picture named by @id is read from the same document, within bounds', () => {
  const image = (/** @type {unknown} */ ref, /** @type {unknown[]} */ graph) => parseRecipeFromHtml(pageOf({ image: ref }, graph), 'https://example.com/r')?.image_url;
  const primary = { '@type': 'ImageObject', '@id': 'https://example.com/r#primaryimage', url: '/img/a.jpg' };
  const ref = { '@id': 'https://example.com/r#primaryimage' };
  // The shape of a Chefkoch page.
  assert.equal(image(ref, [primary]), 'https://example.com/img/a.jpg');
  assert.equal(image([ref], [primary]), 'https://example.com/img/a.jpg');
  assert.equal(image({ '@id': '#p' }, [{ '@type': 'WebPage', primaryImageOfPage: { '@id': '#p', contentUrl: 'https://cdn.example.com/b.jpg' } }]), 'https://cdn.example.com/b.jpg');
  assert.equal(image(ref, []), null, 'a reference that leads nowhere is not an address');
  assert.equal(image(ref, [{ ...primary, url: 'javascript:alert(1)' }]), null);
  // Circles and long chains end.
  assert.equal(image({ '@id': 'a' }, [{ '@id': 'a', image: { '@id': 'b' } }, { '@id': 'b', image: { '@id': 'a' } }]), null);
  const chain = Array.from({ length: 50 }, (_, i) => ({ '@id': `n${i}`, image: { '@id': `n${i + 1}` } }));
  assert.equal(image({ '@id': 'n0' }, [...chain, { '@id': 'n50', url: 'https://example.com/far.jpg' }]), null);
  assert.equal(image(ref, [...Array.from({ length: 5_000 }, () => ({ x: 1 })), primary]), 'https://example.com/img/a.jpg');
  assert.equal(image(ref, [...Array.from({ length: 20_000 }, () => ({ x: 1 })), primary]), null);
  // Bounded in number: the picture behind too many other nodes is not searched for.
  const started = Date.now();
  assert.equal(image(Array.from({ length: 20_000 }, (_, i) => ({ '@id': `x${i}` })), Array.from({ length: 20_000 }, (_, i) => ({ '@id': `y${i}` }))), null);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  // Many references to one node with a long address it cannot use: the node is read once.
  const again = Date.now();
  const refs = Array.from({ length: 40_000 }, () => ({ '@id': 'n' }));
  assert.equal(image(refs, [{ '@id': 'n', url: `ftp://x/${'a'.repeat(1_000_000)}` }]), null);
  assert.equal(image(refs, [{ '@id': 'n', url: `ftp://x/${'ü'.repeat(3_000)}` }]), null);
  assert.ok(Date.now() - again < 1000, `took ${Date.now() - again} ms`);
  assert.equal(image(`https://example.com/${'a'.repeat(5_000)}.jpg`, []), null, 'no address is that long');
});

test('POST /from-url has a budget of its own per account, spent before the address is read', async () => {
  const app = express();
  app.use(express.json());
  app.use(defaultEmptyBody);
  app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    req.authUserId = Number(req.get('x-user'));
    req.session = { userId: req.authUserId, role: 'member' };
    next();
  });
  app.use('/api/v1/recipes', recipesRouter);
  app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const ask = async (/** @type {number} */ user, /** @type {unknown} */ body = { url: 'http://127.0.0.1/' }) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/recipes/from-url`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': String(user) }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    for (let i = 0; i < 30; i += 1) assert.equal((await ask(901)).status, 400, `call ${i + 1}`);
    const refused = await ask(901);
    assert.equal(refused.status, 429);
    assert.equal(refused.body.code, 429);
    assert.equal((await ask(901, {})).status, 429, 'before the check of the request');
    assert.equal((await ask(902)).body.reason, 'recipes_import_blocked', 'another account has its own');
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('shapes real pages use: mainEntity, ItemList, one string, HTML entities, a name that only repeats the text', () => {
  assert.equal(findRecipeNode([{ '@type': 'WebPage', mainEntity: { '@type': 'Recipe', name: 'X' } }])?.name, 'X');
  assert.equal(extractInstructions({ '@type': 'ItemList', itemListElement: [
    { '@type': 'ListItem', item: { '@type': 'HowToStep', text: 'Boil.' } },
  ] }), '1. Boil.');
  assert.equal(extractInstructions('<ol><li>Chop.</li><li>Fry.</li></ol>'), '- Chop.\n\n- Fry.');
  assert.equal(extractInstructions([{ '@type': 'HowToStep', name: 'Heat the oil...', text: 'Heat the oil in a pan.' }]),
    '1. Heat the oil in a pan.');
  assert.deepEqual(extractIngredients(['1 Zwiebel, gew&uuml;rfelt &Auml; &constructor;']).map((i) => i.name),
    ['1 Zwiebel, gewürfelt Ä &constructor;']);
});

test('a Recipe that only refers to another node leads to that node', () => {
  const page = (/** @type {unknown[]} */ ...graph) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': graph })}</script>`;
  const title = (/** @type {string} */ html) => parseRecipeFromHtml(html, 'https://x.example/r')?.title;
  const ref = { '@type': 'WebPage', mainEntity: { '@type': 'Recipe', '@id': '#b' } };
  const a = { '@type': 'Recipe', '@id': '#a', name: 'Side dish' };
  const b = { '@type': 'Recipe', '@id': '#b', name: 'Curry', recipeIngredient: ['1 onion'] };
  assert.equal(title(page(ref, b)), 'Curry');
  assert.equal(title(page(ref, a, b)), 'Curry', 'the one it names, not the first one');
  assert.equal(title(page(ref, a)), 'Side dish', 'the target is missing: the first with a name');
  assert.equal(title(page(a, ref, b)), 'Side dish', 'a full recipe before the reference stays the one');
  assert.equal(title(page({ '@type': 'Recipe', name: ' ' }, b)), 'Curry', 'one without a name is no recipe to import');
  assert.equal(title(page(ref)), undefined);
});

// ── Servings and nutrition (#4150) ──────────────────────────────────────────

/** @param {Record<string, unknown>} fields */
const draftOf = (fields) => {
  const node = { '@context': 'https://schema.org', '@type': 'Recipe', name: 'Curry', ...fields };
  return /** @type {any} */ (parseRecipeFromHtml(`<script type="application/ld+json">${JSON.stringify(node)}</script>`, 'https://x.example/r'));
};
const NO_NUTRITION = {
  energy_kcal: null, fat_g: null, saturated_fat_g: null, carbs_g: null, sugar_g: null, protein_g: null, salt_g: null, fiber_g: null,
};

test('#4150: servings are taken where the page names one whole number of them', () => {
  /** @type {Array<[unknown, number | null]>} */
  const cases = [
    [4, 4], ['4', 4], ['4 servings', 4], ['Serves 4', 4], ['Makes 4 servings', 4], ['Servings: 4', 4], ['für 4 Personen', 4],
    ['4&nbsp;Portionen', 4], ['4 Portion(en)', 4], ['6 personnes', 6], ['4 порции', 4], [['4', '4 servings'], 4], [['6', '24 cookies'], 6],
    [['4 servings', '1 loaf'], 4], [{ '@type': 'QuantitativeValue', value: 4, unitText: 'servings' }, 4], ['1', 1], ['99', 99],
    // A text, a range, a fraction, more than one number, out of bounds, nothing.
    ['a big pot', null], ['four servings', null], ['4-6', null], ['4 - 6 servings', null], ['4 to 6 servings', null], ['4–6 Portionen', null],
    ['4+ servings', null], ['about 4 servings', null], ['4.5 servings', null], ['4½ servings', null], ['1 1/2 servings', null], ['4 servings of 2', null],
    [0, null], ['0', null], [100, null], ['100 servings', null], [-4, null], ['-4', null], [4.5, null], [null, null], [undefined, null], ['', null], [true, null], [{}, null],
    // A number of something else, alone or behind a bare number that repeats it, and two that differ.
    ['1 loaf', null], ['12 cookies', null], [['24', '24 cookies'], null], [['4 servings', '6 servings'], null], [['4', '6'], null], [['4', '4-6 servings'], null],
    [['4', '6 servings'], null], [['6 servings', '4'], null],
    // The point of a decimal is no separator, the one of a sentence is.
    ['.5 servings', null], ['0.5 servings', null], ['Serves .5', null], ['Serves 4.', 4], ['Serves: 4', 4],
    // A unit given as a code (UN/CEFACT) or in a form that is not read is a unit; C62 is "one".
    [{ value: 4, unitCode: 'KGM' }, null], [{ value: 4, unitCode: 'KGM', unitText: 'servings' }, null], [{ value: 4, unitText: ['kg'] }, null],
    [{ value: 4, unitCode: 'C62' }, 4], [{ value: 4, unitCode: 'C62', unitText: 'servings' }, 4], [{ value: 4 }, 4], [{ value: 4, unitCode: '', unitText: null }, 4],
  ];
  for (const [recipeYield, servings] of cases) assert.equal(draftOf({ recipeYield }).servings, servings, JSON.stringify(recipeYield));
});

test('#4150: nutrition of one portion is taken value by value, each with its unit', () => {
  const nutrition = {
    '@type': 'NutritionInformation', servingSize: '1 serving', calories: '640 kcal', fatContent: '22,5 g', saturatedFatContent: '9 grams',
    carbohydrateContent: '80g', sugarContent: '500 mg', proteinContent: '0 g', sodiumContent: '800 mg', fiberContent: '0.125 g', cholesterolContent: '30 mg',
  };
  assert.deepEqual(draftOf({ nutrition }).nutrition, {
    energy_kcal: 640, fat_g: 22.5, saturated_fat_g: 9, carbs_g: 80, sugar_g: 0.5, protein_g: 0, salt_g: 2, fiber_g: 0.125,
  });
  /** @type {Array<[string, unknown, string, number | null]>} */
  const cases = [
    ['calories', '240 calories', 'energy_kcal', 240], ['calories', '240 Kalorien', 'energy_kcal', 240],
    // No unit, another unit, a range, a limit, words, digits that can be read two ways, out of bounds.
    ['calories', '240', 'energy_kcal', null], ['calories', 240, 'energy_kcal', null], ['calories', '1000 kJ', 'energy_kcal', null],
    ['calories', '1004 kJ (240 kcal)', 'energy_kcal', null], ['calories', '200-240 kcal', 'energy_kcal', null], ['calories', '1,200 kcal', 'energy_kcal', null],
    ['calories', '100001 kcal', 'energy_kcal', null], ['calories', '-5 kcal', 'energy_kcal', null],
    ['fatContent', '9', 'fat_g', null], ['fatContent', '< 1 g', 'fat_g', null], ['fatContent', 'little', 'fat_g', null], ['fatContent', '9 g 14%', 'fat_g', null],
    ['fatContent', ['9 g'], 'fat_g', null], ['fatContent', '', 'fat_g', null], ['sodiumContent', '1 kcal', 'salt_g', null], ['sodiumContent', '0.4 g', 'salt_g', 1],
  ];
  for (const [field, given, key, value] of cases) {
    assert.deepEqual(draftOf({ nutrition: { servingSize: '1', [field]: given } }).nutrition, { ...NO_NUTRITION, [key]: value }, JSON.stringify(given));
  }
});

test('#4150: nutrition whose reference is not clearly one portion stays out', () => {
  const read = (/** @type {unknown} */ servingSize) => draftOf({ nutrition: { calories: '240 kcal', servingSize } }).nutrition.energy_kcal;
  for (const one of [1, '1', '1 serving', 'per serving', 'pro Portion', '1 Portion', '1 serving (250 g)', '1 person']) assert.equal(read(one), 240, String(one));
  for (const other of [undefined, null, '', '100 g', '250 ml', '1 cup', '1 slice', '2 servings', '1/2 serving', '1-2 servings', '.1 serving', 'whole recipe', 4, {}, { value: 1, unitCode: 'GRM' }]) {
    assert.equal(read(other), null, JSON.stringify(other));
  }
  for (const nutrition of [undefined, null, 'low', [], 7]) assert.deepEqual(draftOf({ nutrition }).nutrition, NO_NUTRITION, JSON.stringify(nutrition));
});

test('#4150: hostile servings and nutrition are read in linear time', () => {
  const long = `${'4 '.repeat(500_000)}servings`;
  const started = performance.now();
  const draft = draftOf({ recipeYield: Array(20_000).fill(long.slice(0, 50)).concat(long), nutrition: { servingSize: `1 ${'('.repeat(500_000)}`, calories: `${'1'.repeat(500_000)} kcal` } });
  assert.deepEqual([draft.servings, draft.nutrition], [null, NO_NUTRITION]);
  assert.ok(performance.now() - started < 2000);
});

test('a relative picture address is read against the page the redirects ended on', async () => {
  await withFixtureServer((req, res) => {
    if (req.url === '/short') { res.writeHead(302, { Location: '/recipes/soup/' }); res.end(); return; }
    if (req.url === '/recipes/soup/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<script type="application/ld+json">${JSON.stringify({ '@type': 'Recipe', name: 'Soup', image: 'soup.png' })}</script>`);
      return;
    }
    if (req.url === '/recipes/soup/soup.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(TINY_PNG); return; }
    res.writeHead(404);
    res.end();
  }, async (base) => {
    const draft = await importRecipeFromUrl(`${base}/short`, { allowPrivate: true });
    assert.equal(draft.image_data, `data:image/png;base64,${TINY_PNG.toString('base64')}`);
    assert.equal(draft.recipe_url, `${base}/short`);
  });
});

test('fetchRecipeImage omits SVG, mismatched magic bytes, oversized, and private images', async () => {
  await withFixtureServer((req, res) => {
    if (req.url === '/svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      res.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
      return;
    }
    if (req.url === '/fake-png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end('<html>not a png</html>');
      return;
    }
    if (req.url === '/big-png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.concat([TINY_PNG, Buffer.alloc(1024)]));
      return;
    }
    res.writeHead(404);
    res.end();
  }, async (base) => {
    assert.equal(await fetchRecipeImage(`${base}/svg`, { allowPrivate: true }), null);
    assert.equal(await fetchRecipeImage(`${base}/fake-png`, { allowPrivate: true }), null);
    assert.equal(await fetchRecipeImage(`${base}/big-png`, { allowPrivate: true, maxBytes: 100 }), null);
    assert.equal(await fetchRecipeImage(`${base}/soup.png`, { allowPrivate: false }), null);
  });
});

// ---------------------------------------------------------------------------
// Express route + DB integration tests (no-DB-write & duplicate detection)
// ---------------------------------------------------------------------------

test('POST /api/v1/recipes/from-url enforces SSRF, never writes to DB, and reports duplicates', async () => {
  const db = dbmod.get();
  const userId = db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES ('importer', 'Importer', 'x', 'member')`,
  ).run().lastInsertRowid;

  const stubApp = express();
  stubApp.use(express.json());
  stubApp.use(defaultEmptyBody);
  stubApp.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    req.authUserId = userId;
    req.authRole = 'member';
    req.session = { userId, role: 'member' };
    next();
  });
  stubApp.use('/api/v1/recipes', recipesRouter);

  // Separate mount for verifying draft response + duplicate detection without weakening production SSRF.
  const draftApp = express();
  draftApp.use(express.json());
  draftApp.use(defaultEmptyBody);
  draftApp.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    req.authUserId = userId;
    req.authRole = 'member';
    req.session = { userId, role: 'member' };
    next();
  });
  const stubRouter = express.Router();
  stubRouter.post('/from-url', validateRequest(), createImportUrlHandler(async (/** @type {string} */ url) => ({
    title: 'Imported Pasta',
    preparation: '1. Boil pasta.',
    notes: null,
    recipe_url: url,
    ingredients: [{ name: '250 g pasta', quantity: null, category: 'Backwaren' }],
    image_data: null,
  })));
  draftApp.use('/api/v1/recipes', stubRouter);
  stubApp.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  draftApp.use(createErrorHandler({ warn: () => {}, error: () => {} }));

  const s1 = stubApp.listen(0, '127.0.0.1');
  const url1 = await new Promise((resolve) => s1.once('listening', () => resolve(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (s1.address()).port}`)));
  const s2 = draftApp.listen(0, '127.0.0.1');
  const url2 = await new Promise((resolve) => s2.once('listening', () => resolve(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (s2.address()).port}`)));
  try {
    const countRecipes = () => /** @type {{ n: number }} */ (db.prepare('SELECT COUNT(*) AS n FROM recipes').get()).n;
    const before = countRecipes();

    // Missing url -> 400 validation error, no DB write.
    const badRes = await fetch(`${url1}/api/v1/recipes/from-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(badRes.status, 400);
    assert.equal(countRecipes(), before);

    // Private IP via real router -> 400 recipes_import_blocked, no DB write.
    const ssrfRes = await fetch(`${url1}/api/v1/recipes/from-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:8080/internal' }),
    });
    const ssrfBody = await ssrfRes.json();
    assert.equal(ssrfRes.status, 400);
    assert.equal(ssrfBody.reason, 'recipes_import_blocked');
    assert.equal(countRecipes(), before);

    // Valid draft import -> 200, duplicate null, NO DB WRITE.
    const firstRes = await fetch(`${url2}/api/v1/recipes/from-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/pasta/' }),
    });
    const firstBody = await firstRes.json();
    assert.equal(firstRes.status, 200);
    assert.equal(firstBody.data.title, 'Imported Pasta');
    assert.equal(firstBody.data.duplicate, null);
    assert.equal(countRecipes(), before);

    // Save a recipe with the same URL (without trailing slash) via real DB insert.
    const savedId = Number(db.prepare(
      `INSERT INTO recipes (title, recipe_url, created_by) VALUES ('Existing Pasta', 'https://example.com/pasta', ?)`,
    ).run(userId).lastInsertRowid);

    // Re-importing with trailing slash + fragment reports the existing recipe and STILL writes nothing.
    const secondRes = await fetch(`${url2}/api/v1/recipes/from-url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/pasta/#steps' }),
    });
    const secondBody = await secondRes.json();
    assert.equal(secondRes.status, 200);
    assert.deepEqual(secondBody.data.duplicate, {
      id: savedId,
      title: 'Existing Pasta',
      recipe_url: 'https://example.com/pasta',
      source: 'native',
    });
    assert.equal(countRecipes(), before + 1);
    assert.equal(findDuplicateBySourceUrl(db, 'https://example.com/other'), null);
    // A fault of this server is not the website's fault.
    await assert.rejects(
      () => createImportUrlHandler(async () => { throw new TypeError('bug'); })({ body: { url: 'https://example.com/' } }, {}),
      TypeError,
    );
  } finally {
    s1.closeAllConnections?.();
    s2.closeAllConnections?.();
    s1.close();
    s2.close();
  }
});
