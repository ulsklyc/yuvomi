/**
 * Modul: Recipe-Provider-Adapter-Test (Mealie)
 * Zweck: Validiert MealieAdapter (testConnection/listRecipeSummaries/getRecipe/
 *        recipeUrl) gegen einen echten lokalen HTTP-Server - keine echte
 *        Netzwerkverbindung nach außen. Seit der SSRF-Härtung läuft der Adapter
 *        über server/utils/http.js#safeRequest statt globalem fetch() (siehe
 *        test-http.js für den generischen Client-Test), deshalb wird hier
 *        gegen einen echten Server statt gegen ein gemocktes fetch getestet -
 *        gleiche Konvention wie test-ics-subscription.js#fetchAndParse.
 *        getRecipe() liefert die normalisierte { id, updatedAt, slug, title,
 *        notes, hasImage, ingredients } Form; flattenIngredient ist nicht mehr
 *        exportiert und wird deshalb nur noch indirekt über getRecipe() geprüft.
 *        Deckt außerdem die Wortgrenzen-Regression in categorizeIngredient ab
 *        (#'ei' in 'Fleisch').
 * Ausführen: node --test test/test-recipe-provider-adapter.js
 */
import assert from 'node:assert/strict';
import test, { before, after, beforeEach } from 'node:test';
import http from 'node:http';
import { MealieAdapter } from '../server/services/recipe-providers/mealie.js';
import { getAdapter, SUPPORTED_PROVIDERS } from '../server/services/recipe-providers/index.js';
import { categorizeIngredient } from '../server/services/recipe-providers/categorize.js';
import {
  classifyProbe, classifyProviderFailure, ProviderResponseError,
} from '../server/services/recipe-providers/failure.js';
import { safeRequest } from '../server/utils/http.js';
import { BlockedAddressError } from '../server/utils/ssrf.js';
import { markupToText } from '../server/services/recipe-providers/markup-text.js';

const ENV_FLAG = 'RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK';

let calls;
let handler;
let server;
let base;
/** @type {{ base_url: string, api_token: string, external_url?: string }} */
let account;

before(async () => {
  // Der Adapter routet jetzt über safeRequest()s Anti-Rebinding-Lookup; ohne
  // das Opt-in würde jede Anfrage an 127.0.0.1 (dieser Testserver) als privates
  // Netzwerkziel geblockt. Die Guard-Logik selbst ist in test-ssrf.js/test-http.js
  // abgedeckt, hier geht es um das Adapter-Verhalten.
  process.env[ENV_FLAG] = 'true';
  server = http.createServer((req, res) => {
    calls.push({ url: `${base}${req.url}`, opts: { headers: { Authorization: req.headers.authorization } } });
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  account = { base_url: base, api_token: 'tok123' };
});

after(async () => {
  delete process.env[ENV_FLAG];
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  calls = [];
  handler = (_req, res) => { res.writeHead(500); res.end(); };
});

/** @param {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void} fn */
function mockHandler(fn) {
  handler = fn;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {unknown} body
 */
function sendJson(res, body, status = 200) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': buf.length });
  res.end(buf);
}

// Für die Netzwerkfehler-Tests: ein Port, an dem garantiert niemand lauscht
// (Server kurz geöffnet, sofort wieder geschlossen) → ECONNREFUSED wie beim
// alten "globalThis.fetch wirft" Mock, nur über eine echte Verbindung.
async function deadBaseUrl() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return `http://127.0.0.1:${port}`;
}

test('Konstruktor entfernt trailing slash von base_url', () => {
  const adapter = new MealieAdapter({ ...account, base_url: `${base}/` });
  assert.equal(adapter.base, base);
});

test('testConnection: setzt Bearer-Header, liefert linkContext.groupSlug aus UserOut', async () => {
  mockHandler((req, res) => sendJson(res, { groupSlug: 'home' }));
  const adapter = new MealieAdapter(account);
  const out = await adapter.testConnection();
  assert.equal(calls[0].url, `${base}/api/users/self`);
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok123');
  assert.equal(out.ok, true);
  assert.equal(out.linkContext.groupSlug, 'home');
});

test('testConnection: ok=false bei 401, kein Wurf', async () => {
  mockHandler((req, res) => sendJson(res, {}, 401));
  const adapter = new MealieAdapter(account);
  const out = await adapter.testConnection();
  assert.equal(out.ok, false);
  assert.equal(out.status, 401);
});

test('testConnection: Netzwerkfehler → ok=false, status=0, error gesetzt', async () => {
  const adapter = new MealieAdapter({ ...account, base_url: await deadBaseUrl() });
  const out = await adapter.testConnection();
  assert.equal(out.ok, false);
  assert.equal(out.status, 0);
  // Phase 0, Abschnitt H: der Fall, nie der Text des Netzes (Adresse, Port).
  assert.equal(out.error, 'The recipe provider could not be reached.');
  assert.equal(out.reason, 'recipe_providers_sync_unreachable');
});

test('listRecipeSummaries: paginiert bis total_pages erreicht ist', async () => {
  /** @type {URL[]} */
  const asked = [];
  mockHandler((req, res) => {
    asked.push(new URL(String(req.url), account.base_url));
    const page = Number(new URL(req.url ?? '/', base).searchParams.get('page'));
    if (page === 1) return sendJson(res, { items: [{ id: 'id-a', slug: 'a' }, { id: 'id-b', slug: 'b' }], total_pages: 2 });
    return sendJson(res, { items: [{ id: 'id-c', slug: 'c' }], total_pages: 2 });
  });
  const adapter = new MealieAdapter(account);
  const summaries = await adapter.listRecipeSummaries();
  assert.equal(calls.length, 2);
  assert.deepEqual(summaries.map((s) => s.ref), ['a', 'b', 'c']);
  assert.deepEqual(summaries.map((s) => s.id), ['id-a', 'id-b', 'id-c']);
});

test('listRecipeSummaries: einzelne Seite (total_pages fehlt) → genau ein Request', async () => {
  mockHandler((req, res) => sendJson(res, { items: [{ id: 'id-solo', slug: 'solo' }] }));
  const adapter = new MealieAdapter(account);
  const summaries = await adapter.listRecipeSummaries();
  assert.equal(calls.length, 1);
  assert.equal(summaries.length, 1);
});

test('getRecipe: fragt /api/recipes/{slug} ab, url-kodiert den Slug, liefert normalisierte Form', async () => {
  mockHandler((req, res) => sendJson(res, { id: 'id-1', name: 'Süßspeise', slug: 'süßspeise', updatedAt: 't1', description: 'Lecker', image: 'x.jpg', recipeIngredient: [] }));
  const adapter = new MealieAdapter(account);
  const recipe = await adapter.getRecipe('süßspeise');
  assert.equal(calls[0].url, `${base}/api/recipes/s%C3%BC%C3%9Fspeise`);
  assert.equal(recipe.id, 'id-1');
  assert.equal(recipe.title, 'Süßspeise');
  assert.equal(recipe.slug, 'süßspeise');
  assert.equal(recipe.updatedAt, 't1');
  assert.equal(recipe.notes, 'Lecker');
  assert.equal(recipe.hasImage, true);
  assert.deepEqual(recipe.ingredients, []);
});

test('getRecipe: kein Bild → hasImage=false, keine Notes → notes=null', async () => {
  mockHandler((req, res) => sendJson(res, { id: 'id-2', name: 'Ohne Bild', slug: 'ohne-bild', updatedAt: 't1', description: null, image: null, recipeIngredient: [] }));
  const adapter = new MealieAdapter(account);
  const recipe = await adapter.getRecipe('ohne-bild');
  assert.equal(recipe.hasImage, false);
  assert.equal(recipe.notes, null);
});

// #2363, #1751: Mealies recipeInstructions landen als nummerierte Liste in
// `preparation` (Klartext), die Beschreibung bleibt allein in `notes`.
/** @param {Record<string, any>} extra */
function mealieDetail(extra) {
  return { id: 'id-s', name: 'Mit Schritten', slug: 'mit-schritten', updatedAt: 't1', image: null, recipeIngredient: [], ...extra };
}

test('getRecipe: Beschreibung + recipeInstructions → preparation mit nummerierten Schritten (#2363)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    description: 'Omas Rezept',
    recipeInstructions: [
      { id: 'a', title: 'Teig', text: 'Mehl und Eier verrühren.', ingredientReferences: [] },
      { id: 'b', title: '', text: '   ', ingredientReferences: [] },
      { id: 'c', title: null, text: '  Ruhen lassen.\nDann ausrollen.  ', ingredientReferences: [] },
      { id: 'd', title: 'Backen', text: '', ingredientReferences: [] },
    ],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  // Seit #2822 ist `title` ein Abschnitt und steht als eigene Zeile vor dem Schritt.
  assert.equal(recipe.notes, 'Omas Rezept');
  assert.equal(recipe.preparation, 'Teig\n1. Mehl und Eier verrühren.\n2. Ruhen lassen.\nDann ausrollen.\n3. Backen');
});

test('getRecipe: nur recipeInstructions ohne Beschreibung → preparation statt notes (#2363)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    description: '',
    recipeInstructions: [{ text: 'Alles mischen.' }, { text: 'Servieren.' }],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.equal(recipe.notes, null);
  assert.equal(recipe.preparation, '1. Alles mischen.\n2. Servieren.');
});

test('getRecipe: nur Beschreibung, leere oder fehlende Schritte → notes = Beschreibung bzw. null (#2363)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({ description: 'Nur Text', recipeInstructions: [{ title: ' ', text: '' }] })));
  assert.equal((await new MealieAdapter(account).getRecipe('mit-schritten')).notes, 'Nur Text');
  mockHandler((req, res) => sendJson(res, mealieDetail({ description: null, recipeInstructions: [{ title: '', text: ' ' }] })));
  assert.equal((await new MealieAdapter(account).getRecipe('mit-schritten')).notes, null);
  mockHandler((req, res) => sendJson(res, mealieDetail({ description: null, recipeInstructions: null })));
  assert.equal((await new MealieAdapter(account).getRecipe('mit-schritten')).notes, null);
});

// #2822: Mealie trennt die Abschnittsueberschrift (title) von der
// Schrittueberschrift (summary). Der Abschnitt steht als eigene Zeile vor
// seinem ersten Schritt, die Schrittueberschrift mit Doppelpunkt vor dem Text.
test('getRecipe: Abschnitt (title) als eigene Zeile, Schrittueberschrift (summary) vor dem Text (#2822)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    description: null,
    recipeInstructions: [
      { title: 'Dough', summary: 'Preheat oven', text: 'Preheat to 180 °C.' },
      { title: '', summary: 'Bake base', text: 'Bake 20 minutes.' },
      { title: 'Filling', summary: '', text: 'Mix everything.' },
      { title: '', summary: 'Rest', text: '' },
    ],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.equal(recipe.preparation, 'Dough\n1. Preheat oven: Preheat to 180 °C.\n2. Bake base: Bake 20 minutes.\nFilling\n3. Mix everything.\n4. Rest');
});

test('getRecipe: derselbe Abschnitt auf Folgeschritten steht nur einmal (#2822)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    description: null,
    recipeInstructions: [
      { title: 'Dough', text: 'Mix.' },
      { title: 'Dough', text: 'Knead.' },
      { title: 'Filling', text: 'Stir.' },
    ],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.equal(recipe.preparation, 'Dough\n1. Mix.\n2. Knead.\nFilling\n3. Stir.');
});

test('MealieAdapter: mirrorFormat >= 5, damit Bestandsspiegel Notizen, verknuepfte Rezepte und Abschnitte einmal nachholen (#2822, #2823, #2875)', () => {
  assert.ok(new MealieAdapter(account).mirrorFormat >= 5);
});

test('MealieAdapter nennt ein mirrorFormat, damit Bestandsrezepte die Schritte einmal nachholen (#2363)', () => {
  assert.ok(Number.isInteger(new MealieAdapter(account).mirrorFormat) && new MealieAdapter(account).mirrorFormat >= 2);
});

// #2558: Mealies Schritte sind Markdown mit eingebettetem HTML (der Editor
// legt ein eingefuegtes Bild als <img src="/api/media/..."> ab). notes ist
// Klartext (textContent), also kommt beides als lesbarer Text an: kein Tag,
// kein Sternchen, keine Entity. Bilder fallen weg - ihre src ist ein Mealie-
// Pfad, im Browser nicht ladbar; das Rezept verlinkt ohnehin nach Mealie.
test('getRecipe: HTML und Markdown aus Mealie-Schritten werden Klartext, Bilder fallen weg (#2558)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    description: 'Omas **Lieblings**gericht &amp; schnell',
    recipeInstructions: [
      { title: '', text: 'Zwiebeln **fein** würfeln &amp; anbraten.\n\n<img src="/api/media/recipes/eda6cdde-a444-4622-acab-697b112b2282/assets/3rxf2k-webp.webp" height="100%" width="100%"/>\n\n* Salz\n* Pfeffer' },
      { title: 'Braten', text: '<p>Hackfleisch zugeben.</p><p>10&nbsp;Minuten braten, bis es &lt;krümelig&gt; ist.<br>Gut rühren.</p><ul><li>Tomaten</li><li>Basilikum</li></ul>' },
      { text: '## Servieren\nMit [Rezeptidee](https://example.com/idee) und *frischem* Brot. ![Foto](/api/media/recipes/x/assets/foto.webp)' },
      { text: '<img src="/api/media/recipes/x/assets/nur-bild.webp"/>' },
    ],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.equal(recipe.notes, 'Omas Lieblingsgericht & schnell');
  assert.equal(recipe.preparation, [
    '1. Zwiebeln fein würfeln & anbraten.',
    '- Salz',
    '- Pfeffer',
    'Braten',
    '2. Hackfleisch zugeben.',
    '10 Minuten braten, bis es <krümelig> ist.',
    'Gut rühren.',
    '- Tomaten',
    '- Basilikum',
    '3. Servieren',
    'Mit Rezeptidee (https://example.com/idee) und frischem Brot.',
  ].join('\n'));
  assert.doesNotMatch(recipe.preparation, /<img|api\/media|&amp;|&nbsp;|\*\*/);
});

// #2558 (Review): ein einzelner Ersetzungsdurchgang laesst aus verschachtelten
// Tags einen neuen stehen. notes geht per textContent raus, trotzdem soll der
// Spiegel nie Markup tragen: kein "<script", kein "<!--", kein "<img" im Ergebnis.
test('markupToText: verschachtelte Tags und Kommentare hinterlassen kein Markup (#2558)', () => {
  for (const payload of [
    '<<script>script>alert(1)<</script>/script>',
    '<scr<script>ipt>alert(1)</script>',
    '<!<!-- a -->-- b -->Text',
    '<<img src=x>img src=/api/media/x.webp>',
    '<a href="https://example.com"><<b>b>fett</b></a>',
  ]) {
    const out = markupToText(payload);
    assert.doesNotMatch(out, /<[a-z!/]/i, `${payload} -> ${out}`);
  }
  assert.equal(markupToText('2 < 3 und 5 > 4'), '2 < 3 und 5 > 4');
  assert.equal(markupToText('&lt;b&gt; bleibt Text'), '<b> bleibt Text');
});

// #2558 (Review): ein Markdown-Autolink ist kein Tag - die URL bleibt.
test('markupToText: Markdown-Autolink behaelt die URL (#2558)', () => {
  assert.equal(markupToText('Follow <https://example.com/technique> before baking.'), 'Follow https://example.com/technique before baking.');
});

test('getRecipe: Klartext bleibt Klartext - "<" im Text, Escapes, Wort_mit_Unterstrich (#2558)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    description: null,
    recipeInstructions: [{ text: '2 < 3 Eier, \\*nicht\\* mehr; vom snake_case_teig 2*3 Stück, 180&deg;C' }],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.equal(recipe.preparation, '1. 2 < 3 Eier, *nicht* mehr; vom snake_case_teig 2*3 Stück, 180°C');
});

// #2558 / #2355: die Portionen des Quellrezepts sind die Basis des Portions-
// Reglers; ohne sie zeigt Yuvomi "x 1" auf Mengen, die fuer 5 gedacht sind.
test('getRecipe: recipeServings wird servings, nur als ganze Zahl 1-99 (#2558)', async () => {
  const servingsOf = async (recipeServings) => {
    mockHandler((req, res) => sendJson(res, mealieDetail({ recipeServings })));
    return (await new MealieAdapter(account).getRecipe('mit-schritten')).servings;
  };
  assert.equal(await servingsOf(5), 5);
  assert.equal(await servingsOf(0), null, 'Mealies Default 0 heisst "keine Angabe"');
  assert.equal(await servingsOf(2.5), null);
  assert.equal(await servingsOf(120), null);
  assert.equal(await servingsOf(undefined), null);
  assert.equal(await servingsOf('4'), null);
});

test('MealieAdapter: mirrorFormat >= 3, damit Bestandsspiegel Klartext und Portionen einmal nachholen (#2558)', () => {
  assert.ok(new MealieAdapter(account).mirrorFormat >= 3);
});

// #1329: `nutrition` steht in derselben Detailantwort, je Portion, als Text ohne
// Einheit - die Werte unten sind die echte Antwort aus dem Issue.
const nutritionOf = async (/** @type {unknown} */ nutrition) => {
  let requests = 0;
  mockHandler((_req, res) => { requests += 1; sendJson(res, mealieDetail({ recipeServings: 6, nutrition })); });
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.equal(requests, 1, 'die Naehrwerte kosten keinen eigenen Abruf');
  return recipe.nutrition;
};
const NO_VALUES = { energy_kcal: null, fat_g: null, saturated_fat_g: null, carbs_g: null, sugar_g: null, protein_g: null, salt_g: null, fiber_g: null };

test('getRecipe: nutrition wird auf die acht Werte je Portion abgebildet, nie durch die Portionen geteilt (#1329)', async () => {
  assert.deepEqual(await nutritionOf({
    calories: '307', carbohydrateContent: '18', cholesterolContent: '58', fatContent: '18', fiberContent: '3',
    proteinContent: '20', saturatedFatContent: '9', sodiumContent: '577', sugarContent: '10',
    transFatContent: null, unsaturatedFatContent: null,
  }), { energy_kcal: 307, fat_g: 18, saturated_fat_g: 9, carbs_g: 18, sugar_g: 10, protein_g: 20, salt_g: 1.44, fiber_g: 3 });
});

test('getRecipe: Salz ist Natrium in mg mal 2,5 durch 1000 (#1329)', async () => {
  for (const [sodium, salt] of [['400', 1], ['1000', 2.5], ['0', 0], ['12.5', 0.03]]) {
    assert.deepEqual(await nutritionOf({ sodiumContent: sodium }), { ...NO_VALUES, salt_g: salt }, String(sodium));
  }
});

test('getRecipe: was keine blosse Zahl ist, bleibt leer, und 0 bleibt 0 (#1329)', async () => {
  for (const odd of [null, '', ' ', '12 g', '350 kcal', 'viel', '-3', '1,5', '1e3', '0x10', 'Infinity', '100001', {}, [5], true]) {
    assert.deepEqual(await nutritionOf({ fatContent: odd }), NO_VALUES, JSON.stringify(odd));
  }
  assert.deepEqual(await nutritionOf({ fatContent: '0', sugarContent: ' 2.5 ', calories: 120 }), { ...NO_VALUES, fat_g: 0, sugar_g: 2.5, energy_kcal: 120 });
});

test('getRecipe: ohne nutrition-Objekt sagt der Adapter nichts ueber die Naehrwerte (#1329)', async () => {
  for (const none of [undefined, null, 'string', []]) assert.equal(await nutritionOf(none), null, JSON.stringify(none));
  assert.deepEqual(await nutritionOf({}), NO_VALUES);
});

test('MealieAdapter: mirrorFormat >= 7, damit Bestandsspiegel die Naehrwerte einmal nachholen (#1329)', () => {
  assert.ok(new MealieAdapter(account).mirrorFormat >= 7);
});

// #2822: Mealie nennt die Gruppe nur an ihrer ersten Zutat (`title`).
test('getRecipe: die Gruppenueberschrift steht an der ersten Zutat ihrer Gruppe, ohne Ueberschrift fehlt sie (#2822)', async () => {
  const line = (/** @type {string} */ name, /** @type {object} */ extra) => ({ food: { name }, quantity: 1, ...extra });
  mockHandler((_req, res) => sendJson(res, mealieDetail({ recipeIngredient: [
    line('flour', { title: ' Dough ' }), line('water', { title: null }), line('apples', { title: 'Filling' }),
    line('sugar', { title: '  ' }), line('salt', {}), line('oil', { title: 5 }), { display: '1 pinch', title: 'Rest' },
  ] })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.deepEqual(recipe.ingredients.map((/** @type {any} */ i) => [i.name, i.groupTitle ?? null]), [
    ['flour', 'Dough'], ['water', null], ['apples', 'Filling'], ['sugar', null], ['salt', null], ['oil', null], ['1 pinch', 'Rest'],
  ]);
});

test('MealieAdapter: mirrorFormat >= 8, damit Bestandsspiegel die Gruppen einmal nachholen (#2822)', () => {
  assert.ok(new MealieAdapter(account).mirrorFormat >= 8);
});

test('getRecipe: wiederholte Gruppenueberschrift auf Folgezutaten erzeugt keine zweite, nicht-benachbarte Wiederholung bleibt (#4004)', async () => {
  const line = (/** @type {string} */ name, /** @type {object} */ extra) => ({ food: { name }, quantity: 1, ...extra });
  mockHandler((_req, res) => sendJson(res, mealieDetail({ recipeIngredient: [
    line('salt', { title: null }),
    line('flour', { title: ' Dough ' }),
    line('water', { title: 'Dough' }),
    line('yeast', { title: 'dough' }),
    line('oil', { title: '   ' }),
    line('milk', { title: 5 }),
    line('butter', { title: 'dough' }),
    line('apples', { title: 'Filling' }),
    line('sugar', { title: ' filling ' }),
    line('crumb', { title: 'Dough' }),
  ] })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.deepEqual(recipe.ingredients.map((/** @type {any} */ i) => [i.name, i.groupTitle ?? null]), [
    ['salt', null],
    ['flour', 'Dough'],
    ['water', null],
    ['yeast', null],
    ['oil', null],
    ['milk', null],
    ['butter', null],
    ['apples', 'Filling'],
    ['sugar', null],
    ['crumb', 'Dough'],
  ]);
  assert.ok(new MealieAdapter(account).mirrorFormat >= 9);
});

test('getRecipe: HTTP-Fehler wirft mit Statuscode', async () => {
  mockHandler((req, res) => sendJson(res, {}, 404));
  const adapter = new MealieAdapter(account);
  await assert.rejects(() => adapter.getRecipe('missing'), /Mealie request failed \(404\)/);
});

test('recipeUrl: baut /g/{groupSlug}/r/{slug}, null ohne groupSlug', () => {
  const adapter = new MealieAdapter(account);
  assert.equal(adapter.recipeUrl({ groupSlug: 'home' }, { slug: 'pancakes' }), `${base}/g/home/r/pancakes`);
  assert.equal(adapter.recipeUrl(null, { slug: 'pancakes' }), null);
  assert.equal(adapter.recipeUrl({ groupSlug: null }, { slug: 'pancakes' }), null);
});

test('recipeUrl: nutzt external_url statt base_url, wenn gesetzt (Docker-interne base_url ist fuer den Browser sonst blackholed)', () => {
  const adapter = new MealieAdapter({ ...account, external_url: 'https://recipes.example.com/' });
  assert.equal(adapter.recipeUrl({ groupSlug: 'home' }, { slug: 'pancakes' }), 'https://recipes.example.com/g/home/r/pancakes');
  // base_url selbst bleibt fuer Requests unveraendert - nur der Link-Aufbau weicht ab.
  assert.equal(adapter.base, base);
});

test('recipeUrl: leere external_url faellt auf base_url zurueck', () => {
  const adapter = new MealieAdapter({ ...account, external_url: '' });
  assert.equal(adapter.recipeUrl({ groupSlug: 'home' }, { slug: 'pancakes' }), `${base}/g/home/r/pancakes`);
});

// --------------------------------------------------------------------------
// flattenIngredient (intern, nur über getRecipe() prüfbar): Mealies
// quantity/unit/food → flaches name/quantity/category
// --------------------------------------------------------------------------

test('getRecipe: verknüpftes food → name=food.name, quantity aus quantity+unit', async () => {
  mockHandler((req, res) => sendJson(res, {
    id: 'id-3', name: 'Pfannkuchen', slug: 'pfannkuchen', updatedAt: 't1', description: null, image: null,
    recipeIngredient: [{ quantity: 2, unit: { name: 'cups', useAbbreviation: false, abbreviation: '' }, food: { name: 'flour' } }],
  }));
  const adapter = new MealieAdapter(account);
  const recipe = await adapter.getRecipe('pfannkuchen');
  assert.equal(recipe.ingredients.length, 1);
  assert.deepEqual(recipe.ingredients[0], { name: 'flour', quantity: '2 cups', category: 'Backwaren' });
});

test('getRecipe: Abkürzung bevorzugt, wenn useAbbreviation gesetzt ist', async () => {
  mockHandler((req, res) => sendJson(res, {
    id: 'id-4', name: 'Latte', slug: 'latte', updatedAt: 't1', description: null, image: null,
    recipeIngredient: [{ quantity: 1, unit: { name: 'liter', useAbbreviation: true, abbreviation: 'l' }, food: { name: 'Milch' } }],
  }));
  const adapter = new MealieAdapter(account);
  const recipe = await adapter.getRecipe('latte');
  assert.equal(recipe.ingredients[0].quantity, '1 l');
});

test('getRecipe: ohne food (Freitext) → display/originalText wird zum Namen, quantity bleibt leer', async () => {
  mockHandler((req, res) => sendJson(res, {
    id: 'id-5', name: 'Salz', slug: 'salz', updatedAt: 't1', description: null, image: null,
    recipeIngredient: [{ quantity: 0, unit: null, food: null, display: 'a pinch of salt', originalText: 'a pinch of salt' }],
  }));
  const adapter = new MealieAdapter(account);
  const recipe = await adapter.getRecipe('salz');
  assert.equal(recipe.ingredients[0].name, 'a pinch of salt');
  assert.equal(recipe.ingredients[0].quantity, null);
});

// #2823: eine Zutat, die auf ein anderes Rezept zeigt, hat food = null; ihr
// display ist nur Menge und Einheit ("500 Gramm"). Der Name kommt dann aus dem
// verknuepften Rezept, die Menge wie bei einem food.
test('getRecipe: Zutat mit verknuepftem Rezept heisst wie das Rezept, Menge aus quantity+unit (#2823)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    recipeIngredient: [
      { quantity: 2, unit: { name: 'Stueck' }, food: { name: 'Ei' } },
      { quantity: 500, unit: { name: 'Gramm' }, food: null, display: '500 Gramm', referencedRecipe: { id: 'r2', name: 'Sub Recipe Test', slug: 'sub-recipe-test' } },
    ],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.deepEqual(recipe.ingredients.map((/** @type {any} */ { name, quantity }) => ({ name, quantity })), [
    { name: 'Ei', quantity: '2 Stueck' },
    { name: 'Sub Recipe Test', quantity: '500 Gramm' },
  ]);
});

// #2875: die Notiz einer Zutatenzeile ("red, small") wird Teil des Namens, in
// Klammern, damit sie im Rezept und auf der Einkaufsliste steht. Eine
// Freitextzeile traegt sie schon in display und bekommt sie kein zweites Mal.
test('getRecipe: Notiz einer Zutat steht in Klammern hinter dem Namen, ohne Notiz bleibt der Name (#2875)', async () => {
  mockHandler((req, res) => sendJson(res, mealieDetail({
    recipeIngredient: [
      { quantity: 1, unit: null, food: { name: 'Onion' }, note: '  red, small ' },
      { quantity: 1, unit: null, food: { name: 'Garlic' }, note: '' },
      { quantity: 1, unit: null, food: { name: 'Salt' } },
      { quantity: 1, unit: null, food: null, referencedRecipe: { name: 'Pesto' }, note: 'homemade' },
      { quantity: 0, unit: null, food: null, display: 'a pinch of pepper, freshly ground', note: 'freshly ground' },
    ],
  })));
  const recipe = await new MealieAdapter(account).getRecipe('mit-schritten');
  assert.deepEqual(recipe.ingredients.map((/** @type {any} */ i) => i.name),
    ['Onion (red, small)', 'Garlic', 'Salt', 'Pesto (homemade)', 'a pinch of pepper, freshly ground']);
});

test('getRecipe: Mealie-Food-Label geht der Namens-Keyword-Suche vor', async () => {
  // 'chicken broth' triggert für sich allein kein Fleisch-Keyword; das Label schon.
  mockHandler((req, res) => sendJson(res, {
    id: 'id-6', name: 'Brühe', slug: 'bruehe', updatedAt: 't1', description: null, image: null,
    recipeIngredient: [{ quantity: 1, unit: { name: 'liter' }, food: { name: 'chicken broth', label: { name: 'Fleisch' } } }],
  }));
  const adapter = new MealieAdapter(account);
  const recipe = await adapter.getRecipe('bruehe');
  assert.equal(recipe.ingredients[0].category, 'Fleisch & Fisch');
});

// --------------------------------------------------------------------------
// categorizeIngredient: Wortgrenzen-Regression
// --------------------------------------------------------------------------

test('categorizeIngredient: "ei" (Ei) matcht nicht als Teilstring in "Fleisch"', () => {
  assert.equal(categorizeIngredient({ labelName: 'Fleisch' }), 'Fleisch & Fisch');
});

test('categorizeIngredient: "ei" (Ei) matcht nicht als Teilstring in "Reis"', () => {
  assert.equal(categorizeIngredient({ foodName: 'Reis' }), 'Sonstiges');
});

test('categorizeIngredient: eigenständiges "Eier" matcht weiterhin', () => {
  assert.equal(categorizeIngredient({ foodName: 'Eier' }), 'Milchprodukte');
});

test('categorizeIngredient: mehrwortiges Stichwort ("baking powder") matcht als Phrase', () => {
  assert.equal(categorizeIngredient({ foodName: 'baking powder' }), 'Backwaren');
});

test('categorizeIngredient: kein Treffer → Fallback Sonstiges', () => {
  assert.equal(categorizeIngredient({ foodName: 'Xyzzy' }), 'Sonstiges');
});


// --------------------------------------------------------------------------
// categorizeIngredient: norwegische Stichworte
// --------------------------------------------------------------------------

test('categorizeIngredient: norwegisches "hvetemel" → Backwaren', () => {
  assert.equal(categorizeIngredient({ foodName: 'hvetemel' }), 'Backwaren');
});

test('categorizeIngredient: norwegisches "frosne erter" → Tiefkühl', () => {
  assert.equal(categorizeIngredient({ foodName: 'frosne erter' }), 'Tiefkühl');
});

test('categorizeIngredient: norwegisches "oppvaskmiddel" → Haushalt', () => {
  assert.equal(categorizeIngredient({ foodName: 'oppvaskmiddel' }), 'Haushalt');
});

test('categorizeIngredient: Kompositum "kyllinglår" bleibt bei der Wortgrenze → Sonstiges', () => {
  assert.equal(categorizeIngredient({ foodName: 'kyllinglår' }), 'Sonstiges');
});

// --------------------------------------------------------------------------
// DER FALL EINES GESCHEITERTEN ABRUFS (#1909). Die Konto-Karte sagt ihn als
// Satz der App; geurteilt wird ueber das, was der Adapter WIRKLICH wirft -
// gegen den lokalen Server, nie nach dem Wortlaut einer Meldung.
// --------------------------------------------------------------------------

async function thrownBy(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  assert.fail('kein Wurf');
}

test('Fall: der Status einer Antwort ohne Erfolg (401/403 Token, 404 Adresse, sonst mit Zahl)', async () => {
  for (const [status, expected] of [
    [401, { reason: 'recipe_providers_sync_auth_failed' }],
    [403, { reason: 'recipe_providers_sync_auth_failed' }],
    [404, { reason: 'recipe_providers_sync_wrong_url' }],
    [500, { reason: 'recipe_providers_sync_http_status', params: { status: 500 } }],
    [503, { reason: 'recipe_providers_sync_http_status', params: { status: 503 } }],
  ]) {
    mockHandler((req, res) => sendJson(res, {}, status));
    const err = await thrownBy(() => new MealieAdapter(account).listRecipeSummaries());
    assert.deepEqual(classifyProviderFailure(err), expected, `Status ${status}`);
    // Der Verbindungstest wirft nicht, er meldet den Status - derselbe Fall.
    const probe = await new MealieAdapter(account).testConnection();
    assert.deepEqual(classifyProbe(probe), expected, `Verbindungstest, Status ${status}`);
  }
});

test('Fall: kein Server am Port ist "nicht erreichbar", auch im Verbindungstest', async () => {
  const dead = { ...account, base_url: await deadBaseUrl() };
  const err = await thrownBy(() => new MealieAdapter(dead).listRecipeSummaries());
  assert.deepEqual(classifyProviderFailure(err), { reason: 'recipe_providers_sync_unreachable' });
  const probe = await new MealieAdapter(dead).testConnection();
  assert.equal(probe.reason, 'recipe_providers_sync_unreachable');
  assert.deepEqual(classifyProbe(probe), { reason: 'recipe_providers_sync_unreachable' });
});

test('Fall: unlesbares JSON und eine zu grosse Antwort sind "unlesbar"', async () => {
  mockHandler((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('<html>login</html>'); });
  const parseErr = await thrownBy(() => new MealieAdapter(account).listRecipeSummaries());
  assert.deepEqual(classifyProviderFailure(parseErr), { reason: 'recipe_providers_sync_bad_response' });
  const probe = await new MealieAdapter(account).testConnection();
  assert.equal(probe.reason, 'recipe_providers_sync_bad_response');

  const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x20);
  mockHandler((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(big); });
  const sizeErr = await thrownBy(() => new MealieAdapter(account).listRecipeSummaries());
  assert.ok(sizeErr instanceof ProviderResponseError, 'die Groessengrenze wirft ihre eigene Klasse');
  assert.match(sizeErr.message, /10 MB/, 'die Meldung fuer Log und API bleibt');
  assert.deepEqual(classifyProviderFailure(sizeErr), { reason: 'recipe_providers_sync_bad_response' });
});

test('Fall: eine private Adresse ohne Opt-in ist "privates Netz", auch im Verbindungstest', async () => {
  delete process.env[ENV_FLAG];
  try {
    const err = await thrownBy(() => new MealieAdapter(account).listRecipeSummaries());
    assert.ok(err instanceof BlockedAddressError);
    assert.deepEqual(classifyProviderFailure(err), { reason: 'recipe_providers_private_network' });
    const probe = await new MealieAdapter(account).testConnection();
    assert.equal(probe.reason, 'recipe_providers_private_network');
  } finally {
    process.env[ENV_FLAG] = 'true';
  }
  assert.equal(calls.length, 0, 'abgelehnt vor jeder Verbindung');
});

test('Fall: das Ende der Wartezeit ist "Zeitueberschreitung" (AbortSignal.timeout, wie im Adapter)', async () => {
  mockHandler(() => { /* antwortet nie */ });
  const err = await thrownBy(() => safeRequest(`${base}/api/recipes`, { signal: AbortSignal.timeout(50) }));
  assert.deepEqual(classifyProviderFailure(err), { reason: 'recipe_providers_sync_timeout' });
});

test('Fall: Fehlercodes von Netz und TLS nach Klasse, Unbekanntes ohne Fall', () => {
  const coded = (code) => Object.assign(new Error('irgendein Text'), { code });
  for (const [err, expected] of [
    [coded('ENOTFOUND'), 'recipe_providers_sync_unreachable'],
    [coded('EAI_AGAIN'), 'recipe_providers_sync_unreachable'],
    [coded('ECONNRESET'), 'recipe_providers_sync_unreachable'],
    [coded('EHOSTUNREACH'), 'recipe_providers_sync_unreachable'],
    [coded('ETIMEDOUT'), 'recipe_providers_sync_timeout'],
    [coded('DEPTH_ZERO_SELF_SIGNED_CERT'), 'recipe_providers_sync_certificate'],
    [coded('SELF_SIGNED_CERT_IN_CHAIN'), 'recipe_providers_sync_certificate'],
    [coded('CERT_HAS_EXPIRED'), 'recipe_providers_sync_certificate'],
    [coded('ERR_TLS_CERT_ALTNAME_INVALID'), 'recipe_providers_sync_certificate'],
  ]) {
    assert.deepEqual(classifyProviderFailure(err), { reason: expected }, err.code);
  }
  // Der Wortlaut allein entscheidet nie: eine Meldung, die nach privatem Netz
  // klingt, ohne die Klasse des Lookup-Hooks, hat keinen Fall.
  assert.equal(classifyProviderFailure(new Error('URL resolves to a private IP address: 10.0.0.1')), null);
  assert.equal(classifyProviderFailure(new Error('Too many redirects')), null);
  assert.equal(classifyProviderFailure(new TypeError('body.items is not iterable')), null);
  assert.equal(classifyProviderFailure(null), null);
  assert.equal(classifyProviderFailure('ECONNREFUSED'), null);
  // Ein Verbindungstest ohne eingeordneten Wurf hat keinen Fall; ein ok-Test nie.
  assert.equal(classifyProbe({ ok: false, status: 0, error: 'x', reason: null }), null);
  assert.equal(classifyProbe({ ok: true, status: 200 }), null);
});

// The adapter lookup takes only the table's own keys (#2810, CodeQL
// js/unvalidated-dynamic-method-call): `provider` comes from a request body,
// and since group 2A the request schema's enum is the only check before it.
// A name the plain object inherits (`constructor`, `toString`, `__proto__`)
// must not reach `new Adapter(...)`.
test('getAdapter: an inherited name is an unknown provider, never an adapter', () => {
  for (const provider of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    assert.throws(() => getAdapter({ provider, base_url: 'https://x.example', api_token: 't' }),
      { message: `Unknown recipe provider: "${provider}". Supported: ${SUPPORTED_PROVIDERS.join(', ')}` }, provider);
  }
  assert.throws(() => getAdapter({ provider: 'chefkoch' }), /Unknown recipe provider: "chefkoch"/);
  for (const provider of SUPPORTED_PROVIDERS) {
    assert.ok(getAdapter({ provider, base_url: 'https://x.example', api_token: 't' }), `${provider} still has its adapter`);
  }
});

// --------------------------------------------------------------------------
// listMealPlan (#1411)
// --------------------------------------------------------------------------

test('listMealPlan: asks for the range and returns normalized entries over all pages', async () => {
  /** @type {URL[]} */
  const asked = [];
  mockHandler((req, res) => {
    asked.push(new URL(String(req.url), account.base_url));
    const page = Number(new URL(String(req.url), account.base_url).searchParams.get('page'));
    sendJson(res, page === 1
      ? { total_pages: 2, items: [{ date: '2026-12-28', entryType: 'dinner', title: '', text: '', recipeId: 'r-1', recipe: { name: 'Miso ramen' } }] }
      : { total_pages: 2, items: [{ date: '2026-12-30', entryType: 'side', title: 'Eating out', text: null, recipeId: null, recipe: null },
        { date: '2026-12-28', endDate: '2027-01-03', entryType: 'dinner', title: 'Any day', text: '', recipeId: null, recipe: null }] });
  });
  const entries = await new MealieAdapter(account).listMealPlan('2026-12-28', '2027-01-03');
    assert.deepEqual(asked.map((u) => u.pathname), ['/api/households/mealplans', '/api/households/mealplans']);
  assert.deepEqual(asked.map((u) => [u.searchParams.get('start_date'), u.searchParams.get('end_date'), u.searchParams.get('page')]),
    [['2026-12-28', '2027-01-03', '1'], ['2026-12-28', '2027-01-03', '2']]);
  assert.ok(asked.every((u) => u.searchParams.get('include_week_entries') === 'true'), 'Mealie leaves week entries out unless asked');
  assert.deepEqual(entries, [
    { date: '2026-12-28', entryType: 'dinner', title: '', text: '', recipeId: 'r-1', recipeName: 'Miso ramen', wholeWeek: false },
    { date: '2026-12-30', entryType: 'side', title: 'Eating out', text: '', recipeId: null, recipeName: '', wholeWeek: false },
    { date: '2026-12-28', entryType: 'dinner', title: 'Any day', text: '', recipeId: null, recipeName: '', wholeWeek: true },
  ]);
});

test('listMealPlan: a token that may not read plans throws with its status', async () => {
  mockHandler((_req, res) => sendJson(res, { detail: 'no' }, 403));
  await assert.rejects(new MealieAdapter(account).listMealPlan('2026-12-28', '2027-01-03'), { status: 403 });
});
