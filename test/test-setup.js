import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';
import { readDist } from './dist-build.js';

// Start, Portwahl und Abbau liegen im Helfer - inklusive des Grundes, warum
// hier kein `process.exit(0)` mehr steht.
const { baseUrl: BASE } = await startTestServer({
  prefix: 'oikos-setup-test-',
  env: {
    SESSION_SECRET: 'test-setup-secret-minimum-32-chars-x',
    APP_BUILD_REVISION: 'acceptance-route-test',
    // Die Suite misst die Antworten von Setup, nicht den Login-Limiter (#3268).
    // Mit dessen Vorgabe von 5 lief der 403-Fall mit null Reserve: vier 400er
    // plus er selbst. Setup (201) und Login (200) zaehlen erst mit und werden
    // beim `finish` ihrer Antwort zurueckgenommen - darauf wartet `fetch`
    // nicht, und stand die Ruecknahme des Logins noch aus, kam 429. Den
    // Limiter selbst haelt test:auth-facade.
    RATE_LIMIT_MAX_ATTEMPTS: '100',
  },
});

// Validation tests run first (DB is empty at this point)

test('POST /api/v1/auth/setup: 400 when required fields missing', async () => {
  const res = await fetch(`${BASE}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin' }),
  });
  assert.equal(res.status, 400);
});

test('POST /api/v1/auth/setup: 400 when username invalid', async () => {
  const res = await fetch(`${BASE}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'a!b', display_name: 'Test', password: 'password123' }),
  });
  assert.equal(res.status, 400);
});

test('POST /api/v1/auth/setup: 400 when password too short', async () => {
  const res = await fetch(`${BASE}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', display_name: 'Test', password: 'short' }),
  });
  assert.equal(res.status, 400);
});

test('POST /api/v1/auth/setup: 400 when display_name too long', async () => {
  const res = await fetch(`${BASE}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', display_name: 'x'.repeat(129), password: 'password123' }),
  });
  assert.equal(res.status, 400);
});

test('GET /api/v1/version: setup_required is true when no users exist', async () => {
  const res = await fetch(`${BASE}/api/v1/version`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.setup_required, true);
  assert.equal(data.version, undefined);
});

test('GET /api/v1/version: names the product and the client contract without a credential', async () => {
  const res = await fetch(`${BASE}/api/v1/version`);
  assert.equal(res.status, 200);
  const data = await res.json();
  // `app_name` taugt nicht als Erkennung: ein Haushalt kann ihn umbenennen.
  assert.equal(data.product, 'yuvomi');
  // 1: Geraete, Kopplung, kommende Erinnerungen und die 39 Client-Operationen.
  assert.equal(data.client_api, 1, 'client_api names the contract this server holds');
  assert.equal(data.version, undefined, 'the exact version stays behind sign-in');
  assert.equal(data.max_upload_bytes, undefined);
});

test('GET /sw.js serves the built worker with its revision and forbids intermediary caching', async () => {
  // Seit dem Build (Phase 1a, Abschnitt D) setzt `npm run build` Revision,
  // Version und Precache-Liste in dist/sw.js ein; der Server liefert die Datei
  // so aus und ersetzt nichts mehr (das APP_BUILD_REVISION dieses Servers
  // aendert sie nicht - das Image baut mit derselben Revision).
  const res = await fetch(`${BASE}/sw.js`);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store, max-age=0');
  assert.equal(body, readDist('sw.js'), 'the server serves dist/sw.js as built');
  assert.match(body, /^self\.__PRECACHE__ = \[/);
  assert.match(body, /const APP_BUILD_REVISION = '[A-Za-z0-9._-]{1,80}'/);
  assert.doesNotMatch(body, /__YUVOMI_(?:BUILD_REVISION|APP_RELEASE)__/);
});

test('the shell fallback answers only extensionless routes, a missing file is a 404', async () => {
  // Nach einem Release sind die Chunk-Adressen offener Tabs weg. Bekamen sie
  // 200 mit index.html, legte der Service Worker (networkFirst) diese HTML-
  // Seite ueber die gute Precache-Kopie des Chunks (Review auf #2631).
  for (const path of ['/assets/nicht-da-abc123.js', '/utils/nicht-da.js', '/pages/calendar.js', '/styles/nicht-da.css', '/locales/xx.json']) {
    const res = await fetch(`${BASE}${path}`, { headers: { accept: '*/*' } });
    assert.equal(res.status, 404, `${path}: ${res.status} ${res.headers.get('content-type')}`);
    assert.doesNotMatch(await res.text(), /<!DOCTYPE html>/i, `${path} bekam die Shell`);
  }
  for (const path of ['/calendar', '/settings/admin/family', '/m/beispiel', '/health']) {
    const res = await fetch(`${BASE}${path}`, { headers: { accept: 'text/html' } });
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/, path);
  }
});

test('GET /openapi.json: 401 without authentication', async () => {
  const res = await fetch(`${BASE}/openapi.json`);
  assert.equal(res.status, 401);
});

test('GET /api/v1/openapi.json: 401 without authentication', async () => {
  const res = await fetch(`${BASE}/api/v1/openapi.json`);
  assert.equal(res.status, 401);
});

test('GET /docs: 401 without authentication in development', async () => {
  const res = await fetch(`${BASE}/docs`, { redirect: 'manual' });
  assert.equal(res.status, 401);
});

test('GET /settings: no trailing-slash redirect despite public/settings/ directory', async () => {
  // Regression: the public/settings/ module directory must not make express.static
  // 301-redirect /settings → /settings/. The trailing slash breaks the SPA router,
  // which then falls back to the dashboard on a hard load of the Settings route.
  const res = await fetch(`${BASE}/settings`, { redirect: 'manual' });
  assert.notEqual(res.status, 301, '/settings must not be redirected to /settings/');
  assert.equal(res.headers.get('location'), null, '/settings must not emit a redirect Location');
});

test('POST /api/v1/auth/setup: 201 creates first admin from a form-encoded body', async () => {
  // So ruft das YunoHost-Paket die Route (`ulsklyc/yuvomi_ynh`, scripts/install:
  // `curl --data-urlencode username=... display_name=... password=... timezone=...`),
  // und ein 4xx dort laesst die Einrichtungsseite offen im Netz stehen. Den
  // JSON-Rumpf des Web-Installers haelt test:setup-language. Ein Body-Parser,
  // der nur JSON liest, oder eine Medientyp-Pruefung vor der Route macht aus
  // diesem Aufruf ein 400, ohne dass sonst eine Suite es merkt.
  const body = new URLSearchParams({
    username: 'admin',
    display_name: 'Test Ädmin & Co',
    password: 'password123',
    timezone: 'Europe/Berlin',
  });
  const res = await fetch(`${BASE}/api/v1/auth/setup`, { method: 'POST', body });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.user.username, 'admin');
  assert.equal(data.user.display_name, 'Test Ädmin & Co');
  assert.equal(data.user.role, 'admin');
  assert.ok(typeof data.user.id === 'number');
  assert.ok(typeof data.user.avatar_color === 'string' && data.user.avatar_color.startsWith('#'));
});

test('GET /api/v1/version: setup_required is false after admin exists', async () => {
  const res = await fetch(`${BASE}/api/v1/version`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.setup_required, false);
  assert.equal(data.version, undefined);
});

test('GET /api/v1/version: includes version for authenticated session', async () => {
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'password123' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.ok(cookie?.includes('yuvomi.sid='));

  const res = await fetch(`${BASE}/api/v1/version`, {
    headers: { Cookie: cookieHeader(cookie) },
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(typeof data.version, 'string');
  assert.equal(data.setup_required, false);
  assert.equal(data.product, 'yuvomi', 'the same fields for a signed-in caller');
  assert.ok(Number.isInteger(data.client_api));
});

test('POST /api/v1/auth/setup: 403 when users already exist', async () => {
  const res = await fetch(`${BASE}/api/v1/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin2', display_name: 'Another', password: 'password123' }),
  });
  assert.equal(res.status, 403);
  const data = await res.json();
  assert.equal(data.code, 403);
});
