/**
 * Modul: `npm run dev` (Phase 1a, Abschnitt D8)
 * Zweck: Vite liefert unter `npm run dev` die Quellen aus public/ und reicht,
 *        was der Express-Server selbst beantwortet, an ihn durch. Zwei Fehler
 *        aus dem Review von #2631:
 *   1. Ein Proxy-Schluessel ist bei Vite ein PRAEFIX: `/api` traf auch die
 *      Fassade `/api.js`, die index.html direkt laedt - Express antwortet im
 *      Dev-Modus mit 404, und die App startete nicht. Jeder Schluessel muss an
 *      einer Pfadgrenze enden und darf keine Datei unter public/ treffen
 *      (Ausnahme mit Grund: /sw.js, die ungebaute Quelle soll nicht ausgeliefert werden).
 *   2. PORT aus .env kam nur beim Server an (`--import dotenv/config`), nicht
 *      bei Vite - der Proxy zielte auf 3000, der Server lief woanders.
 *   3. Dateien aus npm-Paketen (PACKAGE_COPIES) liegen nicht unter public/: Vite
 *      muss sie unter derselben Adresse ausliefern wie der Build.
 * Ausfuehren: node --test test/test-dev-server.js
 * Abhaengigkeiten: scripts/build/dev-proxy.ts, scripts/dev.mjs, scripts/build/vite-plugins.ts, test/tmp-dir.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { devProxy } from '../scripts/build/dev-proxy.ts';
import { devEnvironment } from '../scripts/dev.mjs';
import { packageFileContent, packageFiles, packageFilesDevPlugin, sourceFiles } from '../scripts/build/vite-plugins.ts';
import { tempDir } from './tmp-dir.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));

/**
 * Wie Vite einen Proxy-Schluessel liest (vite/src/node/server/middlewares/proxy.ts):
 * beginnt er mit `^`, ist er ein regulaerer Ausdruck gegen die URL, sonst ein Praefix.
 * @param {string} key
 * @param {string} url
 */
const viteMatches = (key, url) => (key.startsWith('^') ? new RegExp(key).test(url) : url.startsWith(key));

test('jeder Proxy-Schluessel trifft die Server-Pfade und keine Datei unter public/', () => {
  const keys = Object.keys(devProxy(3000));
  assert.ok(keys.length >= 9, `nur ${keys.length} Schluessel`);
  const proxied = (/** @type {string} */ url) => keys.some((key) => viteMatches(key, url));
  for (const url of ['/api', '/api/v1/version', '/api/v1/modules/assets/x/index.js?v=1', '/auth/oidc/callback', '/sw.js', '/sw.js?v=2',
    '/openapi.json', '/docs', '/docs/', '/modules/x', '/feed/calendar/abc.ics', '/mcp', '/manifest.webmanifest',
    '/oauth/authorize?client_id=x', '/oauth/token', '/.well-known/oauth-authorization-server']) {
    assert.ok(proxied(url), `${url} geht nicht an den Server`);
  }
  // Seiten der App liefert Vite (appType spa), auch /health mit HTML-Accept.
  for (const url of ['/', '/calendar', '/health', '/settings', '/m/beispiel', '/apix', '/feeds', '/documents', '/oauthx', '/xwell-known/x']) {
    assert.ok(!proxied(url), `${url} ginge an den Server statt an Vite`);
  }
  const DELIBERATE = new Set(['/sw.js']);
  const hits = sourceFiles(PUBLIC).map((rel) => `/${rel}`).filter((url) => !DELIBERATE.has(url) && proxied(url));
  assert.deepEqual(hits, [], 'diese Dateien aus public/ (Fassaden, Startskripte) gingen an den Server, der unter npm run dev 404 antwortet');
  for (const facade of ['/api.js', '/i18n.js', '/utils/html.js']) assert.ok(!proxied(facade), facade);
});

test('der Proxy zielt auf PORT und BIND_ADDRESS des Servers', () => {
  // Express lauscht mit app.listen(PORT, BIND_ADDRESS); mit einer LAN-Adresse
  // in .env scheiterte jede durchgereichte Anfrage an localhost (Codex auf #2631).
  /** @param {number} port @param {string | undefined} bind */
  const targets = (port, bind) => [...new Set(Object.values(devProxy(port, bind)).map((rule) => rule.target))];
  assert.deepEqual(targets(4321, undefined), ['http://localhost:4321']);
  assert.deepEqual(targets(4321, ''), ['http://localhost:4321']);
  assert.deepEqual(targets(4321, '192.0.2.10'), ['http://192.0.2.10:4321']);
  assert.deepEqual(targets(4321, '0.0.0.0'), ['http://127.0.0.1:4321']);
  assert.deepEqual(targets(4321, '::'), ['http://[::1]:4321']);
  assert.deepEqual(targets(4321, '2001:db8::5'), ['http://[2001:db8::5]:4321']);
  assert.throws(() => devProxy(4321, 'yuvomi.local'), /BIND_ADDRESS/, 'ein Hostname ist wie beim Server ein Fehler');
});

test('PORT aus .env erreicht beide Prozesse, eine gesetzte Umgebung gewinnt', () => {
  const dir = tempDir('yuvomi-dev-env-');
  try {
    writeFileSync(path.join(dir, '.env'), 'PORT=4321\nOTHER=x\n');
    assert.equal(devEnvironment(dir, {}).PORT, '4321');
    assert.equal(devEnvironment(dir, { PORT: '5000' }).PORT, '5000', 'die Shell ueberstimmt .env wie bei dotenv');
    rmSync(path.join(dir, '.env'));
    assert.equal(devEnvironment(dir, {}).PORT, '3000', 'ohne .env der Standard des Servers');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Vite liefert die Paketdateien unter der Adresse des Builds, der Import bleibt stehen', async () => {
  const cacheDir = tempDir('yuvomi-dev-vite-');
  const vite = await createServer({
    configFile: false, root: PUBLIC, publicDir: false, cacheDir, logLevel: 'silent', appType: 'custom',
    optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false },
    plugins: [packageFilesDevPlugin(fileURLToPath(new URL('../', import.meta.url)))],
  });
  const server = createHttpServer(vite.middlewares);
  try {
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
    const address = server.address();
    assert.ok(address && typeof address === 'object', 'der Testserver lauscht nicht');
    const { port } = address;
    const files = packageFiles(fileURLToPath(new URL('../', import.meta.url)));
    assert.ok(files.size >= 21, `nur ${files.size} Paketdateien`);
    for (const [rel, source] of files) {
      const res = await fetch(`http://127.0.0.1:${port}/${rel}`);
      assert.equal(res.status, 200, rel);
      assert.ok(Buffer.from(await res.arrayBuffer()).equals(packageFileContent(rel, source)), `${rel}: andere Bytes als im Build`);
      // Ein Modul mit falschem Typ lehnt der Browser ab.
      if (/\.m?js$/.test(rel)) assert.match(res.headers.get('content-type') ?? '', /^text\/javascript/, rel);
    }
    const viewer = await (await fetch(`http://127.0.0.1:${port}/pages/documents/dialogs/viewer-pdf.ts`)).text();
    assert.match(viewer, /import\(\s*["']\/vendor\/pdfjs\/pdf\.min\.mjs["']\s*\)/, 'Vite hat die Adresse von pdf.js umgeschrieben');
  } finally {
    server.closeAllConnections();
    server.close();
    await vite.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
});
