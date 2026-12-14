/**
 * Test: Preferences – module_colors per-user override (#1115)
 * Zweck: GET gibt module_colors als leeres Objekt zurueck, wenn nichts gesetzt
 *        ist; PUT speichert Farben als {light, dark}-Paare und gibt sie im Echo
 *        zurueck; PUT wirft 400 auf ungueltige Farb-Strings; unbekannte Modul-IDs
 *        werden still ignoriert; null/leerer Wert entfernt den Eintrag;
 *        maximal 30 Eintraege.
 * Ausführen: node --experimental-sqlite --test test/test-preferences-module-colors.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const { default: preferencesRouter } = await import('../server/routes/preferences.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');

const actor = { userId: 1, role: 'member' };
const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = actor.userId;
  req.authRole = actor.role;
  next();
});
const PREFIX = '/api/v1/preferences';
app.use(defaultEmptyBody);
app.use(PREFIX, preferencesRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = http.createServer(app);
await new Promise((/** @type {(value?: unknown) => void} */ r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
test.after(() => server.close());

/**
 * @param {string} method
 * @param {unknown} [body]
 * @returns {Promise<{ status: number, json: any }>}
 */
async function call(method, body) {
  const res = await fetch(base + PREFIX, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

test('GET: module_colors is an empty object by default', async () => {
  const { status, json } = await call('GET');
  assert.equal(status, 200);
  assert.deepEqual(json.data.module_colors, {});
});

test('PUT: valid {light, dark} pairs are stored and echoed', async () => {
  const colors = {
    tasks:    { light: '#4f46e5', dark: '#818cf8' },
    calendar: { light: '#16a34a', dark: '#4ade80' },
  };
  const { status, json } = await call('PUT', { module_colors: colors });
  assert.equal(status, 200);
  assert.deepEqual(json.data.module_colors.tasks,    { light: '#4f46e5', dark: '#818cf8' });
  assert.deepEqual(json.data.module_colors.calendar, { light: '#16a34a', dark: '#4ade80' });
});

test('GET after PUT: persisted colours are returned', async () => {
  const { json } = await call('GET');
  assert.deepEqual(json.data.module_colors.tasks,    { light: '#4f46e5', dark: '#818cf8' });
  assert.deepEqual(json.data.module_colors.calendar, { light: '#16a34a', dark: '#4ade80' });
});

test('PUT: null value removes a colour entry', async () => {
  const { json } = await call('PUT', { module_colors: { tasks: null } });
  assert.equal(json.data.module_colors.tasks, undefined);
  assert.deepEqual(json.data.module_colors.calendar, { light: '#16a34a', dark: '#4ade80' });
});

test('PUT: 400 on flat hex string instead of {light, dark}', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: '#4f46e5' } });
  assert.equal(status, 400);
});

test('PUT: 400 when light is missing', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: { dark: '#818cf8' } } });
  assert.equal(status, 400);
});

test('PUT: 400 when dark is missing', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: { light: '#4f46e5' } } });
  assert.equal(status, 400);
});

test('PUT: 400 on invalid hex in light', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: { light: 'blue', dark: '#818cf8' } } });
  assert.equal(status, 400);
});

test('PUT: 400 on 3-digit hex in dark', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: { light: '#4f46e5', dark: '#abc' } } });
  assert.equal(status, 400);
});

test('PUT: array coercion is rejected (typeof check)', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: { light: ['#4f46e5'], dark: '#818cf8' } } });
  assert.equal(status, 400);
});

test('PUT: unknown module id is silently ignored', async () => {
  const { status, json } = await call('PUT', {
    module_colors: {
      nonexistent_module: { light: '#ff0000', dark: '#cc0000' },
      budget:             { light: '#cc0000', dark: '#ff4444' },
    },
  });
  assert.equal(status, 200);
  assert.equal(json.data.module_colors.nonexistent_module, undefined);
  assert.deepEqual(json.data.module_colors.budget, { light: '#cc0000', dark: '#ff4444' });
});

test('PUT: 400 when more than 30 entries', async () => {
  /** @type {Record<string, { light: string, dark: string }>} */
  const colors = {};
  for (let i = 0; i < 31; i++) {
    colors[`third-party-mod${String(i).padStart(2, '0')}a`] = { light: '#ff0000', dark: '#cc0000' };
  }
  const { status } = await call('PUT', { module_colors: colors });
  assert.equal(status, 400);
});

test('PUT: 400 when module_colors is an array', async () => {
  const { status } = await call('PUT', { module_colors: ['#ff0000'] });
  assert.equal(status, 400);
});

test('PUT: empty object is a no-op (PATCH semantics)', async () => {
  await call('PUT', { module_colors: { budget: { light: '#ff0000', dark: '#cc0000' } } });
  const { json } = await call('PUT', { module_colors: {} });
  assert.deepEqual(json.data.module_colors.budget, { light: '#ff0000', dark: '#cc0000' });
  await call('PUT', { module_colors: { budget: null } });
});

// Uebernahme von #2406: die Standardfarben und die Flaechen der Kontrastpruefung
// kommen aus tokens.css, nicht als Hex-Kopie in der Seite. Eine Kopie driftet:
// die Dark-Flaeche stand als #191816 (--color-bg) neben der hellen #FFFFFF
// (--color-surface), und beim naechsten Token-Wechsel saehe die Seite andere
// Farben als die App. Der Leser bekommt die Regeln von tokens.css in derselben
// Form, wie der Browser sie im CSSOM liefert.
import { readFileSync } from 'node:fs';
import { eachRule } from './css-rules.js';

const overrides = await import('../public/utils/module-color-overrides.js');
const TOKENS_CSS = readFileSync(new URL('../public/styles/tokens.css', import.meta.url), 'utf8');

/** tokens.css als Liste `{ selector, conditions, decls }`, wie readThemeDeclarations() sie aus dem CSSOM baut. */
function tokenRules() {
  return [...eachRule(TOKENS_CSS)].map((r) => ({
    selector: r.selector.trim(),
    conditions: r.at.map((/** @type {string} */ a) => a.replace(/^@(media|supports)\s*/, '').trim()),
    decls: r.body.split(';').map((d) => d.trim()).filter((d) => d.startsWith('--')).map((d) => {
      const i = d.indexOf(':');
      return /** @type {[string, string]} */ ([d.slice(0, i).trim(), d.slice(i + 1).trim()]);
    }),
  }));
}

test('#2406: die Seite und der Helfer tragen keine Farbe als Hex-Kopie', () => {
  for (const rel of ['../public/settings/pages/personal-appearance.js', '../public/utils/module-color-overrides.js']) {
    const code = readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.doesNotMatch(code, /['"`]#[0-9a-fA-F]{6}['"`]/, `${rel}: Standardfarben und Flaechen kommen aus tokens.css`);
  }
});

test('#2406: jede eingebaute Modulfarbe loest sich je Theme aus tokens.css auf', () => {
  const maps = overrides.themeDeclarations(tokenRules());
  const defaults = overrides.builtinModuleColors(maps);
  assert.ok(overrides.BUILTIN_COLOR_MODULES.length >= 18);
  for (const id of overrides.BUILTIN_COLOR_MODULES) {
    assert.match(defaults[id]?.light ?? '', /^#[0-9a-fA-F]{6}$/, `${id} hell`);
    assert.match(defaults[id]?.dark ?? '', /^#[0-9a-fA-F]{6}$/, `${id} dunkel`);
    assert.notEqual(defaults[id].light.toUpperCase(), defaults[id].dark.toUpperCase(), `${id}: Dark hat eigene Toene`);
  }
  const surfaces = overrides.surfaceColors(maps);
  assert.equal(surfaces.light.length, 2, 'hell: --color-bg und --color-surface');
  assert.equal(surfaces.dark.length, 2, 'dunkel: --color-bg und --color-surface');
  for (const hex of [...surfaces.light, ...surfaces.dark]) assert.match(hex, /^#[0-9a-fA-F]{6}$/);
});

test('#2406: der Leser nimmt nur die Basisregeln, nie die eigenen Overrides oder bedingte Bloecke', () => {
  const maps = overrides.themeDeclarations([
    { selector: ':root', conditions: [], decls: [['--_family-work', '#111111'], ['--module-tasks', 'var(--_family-work)']] },
    { selector: ':root', conditions: ['(max-width: 639px)'], decls: [['--_family-work', '#222222']] },
    { selector: ':root:not([data-theme="light"])', conditions: ['screen and (prefers-color-scheme: dark)'], decls: [['--_family-work', '#333333']] },
    { selector: '[data-theme="dark"]', conditions: ['screen'], decls: [['--_family-work', '#444444']] },
  ]);
  assert.equal(overrides.resolveThemeColor(maps, '--module-tasks', 'light'), '#111111');
  assert.equal(overrides.resolveThemeColor(maps, '--module-tasks', 'dark'), '#444444', 'var() loest im Dark gegen die Dark-Familie auf');
  assert.equal(overrides.resolveThemeColor(maps, '--module-nope', 'dark'), null);
});

test('#2406: Kontrast gegen die schwaechere Flaeche des Themes', () => {
  assert.equal(Math.round(overrides.contrastRatio('#000000', '#FFFFFF')), 21);
  assert.equal(overrides.lowestContrast('#777777', ['#FFFFFF', '#F5F3ED']), overrides.contrastRatio('#777777', '#F5F3ED'));
});
