/**
 * Test: Preferences – module_colors per-user override (#1115)
 * Zweck: GET gibt module_colors als leeres Objekt zurueck, wenn nichts gesetzt
 *        ist; PUT speichert Farben als {light, dark}-Paare und gibt sie im Echo
 *        zurueck; PUT wirft 400 auf ungueltige Farb-Strings; unbekannte Modul-IDs
 *        werden still ignoriert; null/leerer Wert entfernt den Eintrag;
 *        maximal 30 Eintraege.
 * Ausführen: npm run test:preferences-module-colors
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createPreferencesApp, PREFERENCES_PREFIX } from './preferences-app.js';

// Modulweiter Akteur wie in test-preferences-routes.js: die Auth-Stufe der
// echten Kette (createPreferencesApp) liest ihn zur Request-Zeit. Eine eigene
// Express-App ohne diese Stufe liess den Akteur unaufgeloest (Display), und die
// Trennung je Person - der Kern von #1115 - blieb ungeprueft.
const actor = { userId: 1, role: 'member' };
const app = await createPreferencesApp({
  mount: ['preferences'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = actor.userId;
    req.authRole = actor.role;
    next();
  },
});
const PREFIX = PREFERENCES_PREFIX;
const server = http.createServer(app);
await new Promise((/** @type {(value?: unknown) => void} */ r) => server.listen(0, '127.0.0.1', () => r()));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
test.after(() => server.close());
test.afterEach(() => { actor.userId = 1; actor.role = 'member'; });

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

// Uebernahme #2406: ein Theme ohne eigene Wahl folgt dem Token. Vorher
// verlangte der Server immer beide Werte, und die Seite schickte beim Aendern
// des hellen Tons den dunklen STANDARD als Literal mit - beim naechsten
// Token-Wechsel blieb diese Person auf dem alten Ton stehen.
test('PUT: a pair with only one theme is stored as that theme alone', async () => {
  let res = await call('PUT', { module_colors: { tasks: { light: '#4f46e5' } } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(res.json.data.module_colors.tasks, { light: '#4f46e5' }, 'dark folgt dem Token');
  res = await call('PUT', { module_colors: { tasks: { light: null, dark: '#818cf8' } } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(res.json.data.module_colors.tasks, { dark: '#818cf8' }, 'null nimmt eine Seite zurueck');
  await call('PUT', { module_colors: { tasks: null } });
});

test('PUT: 400 when neither theme is given', async () => {
  const { status } = await call('PUT', { module_colors: { tasks: {} } });
  assert.equal(status, 400);
});

test('module colours are per person: user 2 neither sees nor overwrites user 1', async () => {
  actor.userId = 1;
  await call('PUT', { module_colors: { budget: { light: '#123456', dark: '#abcdef' } } });
  actor.userId = 2;
  assert.equal((await call('GET')).json.data.module_colors.budget, undefined, 'user 2 sieht nichts von user 1');
  await call('PUT', { module_colors: { budget: { light: '#654321' } } });
  actor.userId = 1;
  assert.deepEqual((await call('GET')).json.data.module_colors.budget, { light: '#123456', dark: '#abcdef' }, 'user 1 bleibt unberuehrt');
  await call('PUT', { module_colors: { budget: null } });
  actor.userId = 2;
  await call('PUT', { module_colors: { budget: null } });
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

// Die Seite fuehrt die Kueche als eine Zeile (Koordination #2406); der Schluessel
// `kitchen` steht nicht im Muster der Modulreihenfolge, die vier Kinder schon.
// Ohne eigenes Muster verwarf der Server die Wahl still und die Seite zeigte nach
// dem Neuladen wieder den Standard.
test('PUT: die Kueche als eine Zeile wird gespeichert und gelesen', async () => {
  let res = await call('PUT', { module_colors: { kitchen: { light: '#B91C1C' } } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.deepEqual(res.json.data.module_colors.kitchen, { light: '#B91C1C' });
  res = await call('GET');
  assert.deepEqual(res.json.data.module_colors.kitchen, { light: '#B91C1C' }, 'auch nach dem Neuladen');
  await call('PUT', { module_colors: { kitchen: null } });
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

test('#2406: Standardfarben sind aus tokens.css berechnet, nicht als Konstante kopiert', () => {
  // Statt den Quelltext auf eine hartkodierte Hex-Zeile abzusuchen (ein
  // Schreibweise-Block, der schon beim naechsten gleichwertigen Umbau rot
  // waere): ein zweiter, bewusst anderer Satz Token-Regeln muss andere
  // Ergebniswerte liefern - eine fest einkopierte Farbe wuerde das nicht tun.
  const maps = overrides.themeDeclarations(tokenRules());
  const defaults = overrides.builtinModuleColors(maps);
  const surfaces = overrides.surfaceColors(maps);

  const altRules = tokenRules().map((r) => ({
    ...r,
    decls: r.decls.map(([name, value]) => /** @type {[string, string]} */ ([name, /^#[0-9a-fA-F]{6}$/.test(value) ? '#010203' : value])),
  }));
  const altMaps = overrides.themeDeclarations(altRules);
  const altDefaults = overrides.builtinModuleColors(altMaps);
  const altSurfaces = overrides.surfaceColors(altMaps);

  for (const id of overrides.BUILTIN_COLOR_MODULES) {
    assert.notEqual(altDefaults[id].light, defaults[id].light, `${id} hell folgt tokens.css, keine Konstante`);
    assert.notEqual(altDefaults[id].dark, defaults[id].dark, `${id} dunkel folgt tokens.css, keine Konstante`);
  }
  assert.notDeepEqual(altSurfaces.light, surfaces.light, 'Flaechen folgen tokens.css, keine Konstante');
});

test('#2406: jede eingebaute Modulfarbe loest sich je Theme aus tokens.css auf', () => {
  const maps = overrides.themeDeclarations(tokenRules());
  const defaults = overrides.builtinModuleColors(maps);
  assert.equal(overrides.BUILTIN_COLOR_MODULES.length, 15);
  for (const id of overrides.BUILTIN_COLOR_MODULES) {
    assert.match(defaults[id]?.light ?? '', /^#[0-9a-fA-F]{6}$/, `${id} hell`);
    assert.match(defaults[id]?.dark ?? '', /^#[0-9a-fA-F]{6}$/, `${id} dunkel`);
    assert.notEqual(String(defaults[id].light).toUpperCase(), String(defaults[id].dark).toUpperCase(), `${id}: Dark hat eigene Toene`);
  }
  const surfaces = overrides.surfaceColors(maps);
  assert.equal(surfaces.light.length, 3, 'hell: Grund, Karte, erhoehte Kachel');
  assert.equal(surfaces.dark.length, 3, 'dunkel: Grund, Karte, erhoehte Kachel');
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

/** Ein minimales Dokument fuer applyModuleColorOverrides() (nur <style> im <head>). */
function fakeDocument() {
  /** @type {Map<string, any>} */
  const byId = new Map();
  const head = { appendChild: (/** @type {any} */ el) => { byId.set(el.id, el); el.remove = () => byId.delete(el.id); } };
  return { head, getElementById: (/** @type {string} */ id) => byId.get(id) ?? null, createElement: () => ({ id: '', textContent: '' }) };
}

test('#2406: ein Theme ohne eigene Wahl bekommt keine Override-Zeile, eine fremde Kennung nie eine', () => {
  const doc = /** @type {any} */ (fakeDocument());
  const saved = globalThis.document;
  globalThis.document = doc;
  try {
    overrides.applyModuleColorOverrides(/** @type {any} */ ({
      tasks: { light: '#111111' },
      budget: { dark: '#222222' },
      'x;}body{color:red': { light: '#333333', dark: '#333333' },
    }));
    const css = doc.getElementById('module-color-overrides')?.textContent ?? '';
    assert.match(css, /:root \{\n {2}--module-tasks: #111111;\n\}/, 'hell nur tasks');
    assert.doesNotMatch(css, /--module-budget: (?!#222222)/, 'budget hell folgt dem Token');
    assert.equal((css.match(/--module-budget: #222222;/g) ?? []).length, 2, 'budget dunkel in beiden Dark-Bloecken');
    assert.doesNotMatch(css, /--module-tasks: (?!#111111)/, 'tasks dunkel folgt dem Token');
    assert.doesNotMatch(css, /body\{|#333333/, 'eine Kennung ausserhalb des Musters schreibt nichts');
  } finally {
    globalThis.document = saved;
  }
});

// Uebernahme #2406, Koordination: --module-* ist an rund 30 Stellen Textfarbe
// (meals.css, subscriptions.css, health.css ...). Die Wahl gilt deshalb wie die
// eigenen Toene (tokens.css, "der Grund ist auch eine Zusage"): 4,5:1 auf Grund
// und Karte, wo Text steht, 3:1 auf allen drei Flaechen fuer Icons. 3:1 allein
// liess eine Farbe still durch, die als Text nicht lesbar ist.
test('#2406: die Wahl braucht 4,5:1 fuer Text auf Grund und Karte und 3:1 fuer Icons', () => {
  const maps = overrides.themeDeclarations(tokenRules());
  const surfaces = overrides.surfaceColors(maps);
  const defaults = overrides.builtinModuleColors(maps);
  for (const id of overrides.BUILTIN_COLOR_MODULES) {
    assert.equal(overrides.moduleColorReadable(/** @type {string} */ (defaults[id].light), surfaces.light), true, `${id} hell: der Standard warnt nie`);
    assert.equal(overrides.moduleColorReadable(/** @type {string} */ (defaults[id].dark), surfaces.dark), true, `${id} dunkel: der Standard warnt nie`);
  }
  // #949494 hat auf Weiss 3,03:1 - als Icon genug, als Text nicht.
  assert.equal(overrides.moduleColorReadable('#949494', surfaces.light), false, 'hell: Text unter 4,5:1');
  assert.equal(overrides.moduleColorReadable('#767676', surfaces.dark), false, 'dunkel: Text unter 4,5:1');
});

// Uebernahme #2406, Koordination: "keine Zeile, die nichts bewirkt". Die Kueche
// ist in Navigation, Akzent und Statusleiste EIN Modul (--module-kitchen, die
// vier Kinder-Tokens nur auf Dashboard-Kacheln; --module-recipes las niemand),
// die Kostenteilung ein Tab unter Budget (--module-split-expenses). Eine Zeile
// schreibt deshalb jedes Token, das ihr Modul auf dem Schirm faerbt.
test('#2406: Kueche und Budget faerben jede ihrer Flaechen, Erinnerungen stehen nicht in der Liste', () => {
  assert.ok(overrides.BUILTIN_COLOR_MODULES.includes('kitchen'), 'eine Zeile Kueche');
  for (const id of ['meals', 'recipes', 'shopping', 'pantry', 'split-expenses', 'reminders']) {
    assert.equal(overrides.BUILTIN_COLOR_MODULES.includes(id), false, `${id} hat keine eigene Zeile`);
  }
  assert.deepEqual(overrides.moduleColorTokens('kitchen'), ['kitchen', 'meals', 'recipes', 'shopping', 'pantry']);
  assert.deepEqual(overrides.moduleColorTokens('budget'), ['budget', 'split-expenses']);
  assert.deepEqual(overrides.moduleColorTokens('tasks'), ['tasks']);

  const doc = /** @type {any} */ (fakeDocument());
  const saved = globalThis.document;
  globalThis.document = doc;
  try {
    overrides.applyModuleColorOverrides({ kitchen: { light: '#111111' }, budget: { dark: '#222222' } });
    const css = doc.getElementById('module-color-overrides')?.textContent ?? '';
    for (const id of ['kitchen', 'meals', 'recipes', 'shopping', 'pantry']) {
      assert.match(css, new RegExp(`:root \\{[^}]*--module-${id}: #111111;`), `${id} folgt der Kueche`);
    }
    assert.equal((css.match(/--module-split-expenses: #222222;/g) ?? []).length, 2, 'Kostenteilung folgt Budget');
  } finally {
    globalThis.document = saved;
  }
});

test('#2406: jede Zeile faerbt etwas - ihr Token steht ausserhalb von tokens.css in Gebrauch', async () => {
  const { readdir } = await import('node:fs/promises');
  const root = new URL('../public/', import.meta.url);
  /** @type {string[]} */
  const sources = [];
  for (const entry of await readdir(root, { recursive: true })) {
    if (!/\.(css|js|ts)$/.test(entry) || entry.endsWith('tokens.css') || entry.includes('module-color-overrides')) continue;
    if (entry.startsWith('vendor') || entry.includes('.min.')) continue;
    sources.push(readFileSync(new URL(entry, root), 'utf8'));
  }
  const all = sources.join('\n');
  for (const id of overrides.BUILTIN_COLOR_MODULES) {
    const used = overrides.moduleColorTokens(id).filter((tok) => all.includes(`var(--module-${tok})`));
    assert.ok(used.length > 0, `die Zeile ${id} faerbt nichts`);
  }
});

test('#2406: der Kontrasthinweis der Seite ruft denselben moduleColorReadable wie der Helfer', () => {
  // Kopplung: der Name kommt aus dem laufenden Modul (nicht abgetippt), die
  // Seite muss ihn tatsaechlich im Text aufrufen - sonst waere der Hinweis
  // von einer eigenen, unbeobachteten Schwelle gesteuert.
  const page = readFileSync(new URL('../public/settings/pages/personal-appearance.js', import.meta.url), 'utf8');
  assert.equal(typeof overrides.moduleColorReadable, 'function');
  assert.ok(page.includes(`${overrides.moduleColorReadable.name}(`), 'Seite ruft den geteilten Kontrast-Helfer');
});
