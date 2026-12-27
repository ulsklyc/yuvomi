/**
 * Test: reading a recipe CSV file in the browser (#2882)
 * Run: node --test test/test-recipe-csv.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { readRecipeFile, guessMapping, buildRecipes, splitIngredient, MAX_IMPORT_BYTES } = await import('../public/utils/recipe-csv.ts');

const bytes = (/** @type {string} */ text) => new TextEncoder().encode(text);
const read = (/** @type {string} */ text) => /** @type {any} */ (readRecipeFile(bytes(text))).table;
const MEALS = { dinner: ['Dinner', 'Abendessen'], breakfast: ['Frühstück'], lunch: [], snack: [] };
const build = (/** @type {string} */ text) => {
  const table = read(text);
  return buildRecipes(table, guessMapping(table.header), MEALS);
};

test('a Windows-1252 file from German Excel is read, mapped by its headers and built', () => {
  const { table, problem } = /** @type {any} */ (readRecipeFile(readFileSync(new URL('./fixtures/recipes-import.csv', import.meta.url))));
  assert.equal(problem, undefined);
  const mapping = guessMapping(table.header);
  assert.deepEqual(mapping, { title: 0, category: 1, servings: 2, ingredients: 3, quantity: null, unit: null, preparation: 4, notes: null, url: 5 });
  const { recipes, unused } = buildRecipes(table, mapping, MEALS);
  assert.deepEqual(unused, ['Bewertung']);
  assert.deepEqual(recipes[0], {
    rows: [2], title: 'Käsespätzle', servings: '4', preparation: 'Teig machen.\nSchichten.', notes: '',
    recipe_url: 'https://example.org/spaetzle', meal_types: ['dinner'], extra: [],
    ingredients: [{ name: 'Mehl', quantity: '400 g' }, { name: 'Eier', quantity: '4' }, { name: 'Käse', quantity: '200 g' }],
  });
  // Row 3 is blank; the next one is row 4 as a spreadsheet counts it.
  assert.deepEqual([recipes[1].rows, recipes[1].meal_types, recipes[1].extra], [[4], [], ['Kategorie: Dessert']]);
  assert.deepEqual(recipes[1].ingredients, [{ name: 'Milch', quantity: '250 ml' }, { name: 'Salz', quantity: '1 Prise' }]);
});

test('commas, tabs, semicolons and a BOM', () => {
  for (const d of [',', ';', '\t']) {
    const table = read(`\uFEFFname${d}steps\nSoup${d}"a${d} b\nc"\n`);
    assert.deepEqual(table.header, ['name', 'steps']);
    assert.equal(table.records[0].cells[1], `a${d} b\nc`);
  }
});

test('the wrong file says what it is', () => {
  const problem = (/** @type {Uint8Array} */ input) => readRecipeFile(input).problem;
  assert.equal(problem(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])), 'xlsx');
  assert.equal(problem(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1])), 'not_text');
  assert.equal(problem(bytes('')), 'empty');
  assert.equal(problem(bytes('name,servings\n\n,\n')), 'header_only');
  assert.equal(problem(new Uint8Array(MAX_IMPORT_BYTES + 1).fill(65)), 'too_large');
  assert.equal(problem(bytes(`name\n${'a\n'.repeat(5001)}`)), 'too_many_rows');
});

test('ingredient text splits into quantity and name only when it is clear, and loses nothing', () => {
  const cases = {
    '200 g flour': ['200 g', 'flour'], '200g flour': ['200g', 'flour'], '1/2 tsp salt': ['1/2 tsp', 'salt'],
    '1 1/2 cups sugar': ['1 1/2 cups', 'sugar'], '1,5 l milk': ['1,5 l', 'milk'], '½ lemon': ['½', 'lemon'],
    '2 eggs': ['2', 'eggs'], '2-3 cloves garlic': ['2-3 cloves', 'garlic'], '2 EL Öl': ['2 EL', 'Öl'],
    'eggs': [null, 'eggs'], 'a pinch of salt': [null, 'a pinch of salt'], '100% juice': [null, '100% juice'],
    '2 x 400 g tomatoes': [null, '2 x 400 g tomatoes'], '200 g': [null, '200 g'], '00 flour': [null, '00 flour'],
    '5 large eggs': ['5', 'large eggs'], '-18 degrees ice': [null, '-18 degrees ice'],
  };
  for (const [line, [quantity, name]] of Object.entries(cases)) {
    assert.deepEqual(splitIngredient(line), { name, quantity }, line);
  }
});

test('several rows of one name, one ingredient each, make one recipe', () => {
  const { recipes } = build('name,ingredient,quantity,unit,steps\nBread,flour,500,g,Knead.\nBread,water,300,ml,\nbread,salt,,,\n');
  assert.equal(recipes.length, 1);
  assert.deepEqual(recipes[0].rows, [2, 3, 4]);
  assert.equal(recipes[0].preparation, 'Knead.');
  assert.deepEqual(recipes[0].ingredients, [
    { name: 'flour', quantity: '500 g' }, { name: 'water', quantity: '300 ml' }, { name: 'salt', quantity: null },
  ]);
});

test('rows of one name that disagree stay apart, and a quantity with no single ingredient is kept', () => {
  const { recipes } = build('name,ingredients,quantity,steps\nStew,beef,,Slow.\nStew,lamb,,Fast.\nMix,a; b,3,\n');
  assert.deepEqual(recipes.map((r) => r.title), ['Stew', 'Stew', 'Mix']);
  assert.deepEqual(recipes[2].extra, ['quantity: 3']);
  assert.deepEqual(recipes[2].ingredients, [{ name: 'a', quantity: null }, { name: 'b', quantity: null }]);
});

test('line breaks win over semicolons inside one cell', () => {
  const { recipes } = build('name,ingredients\nX,"1 onion; chopped\nsalt"\n');
  assert.deepEqual(recipes[0].ingredients, [{ name: 'onion; chopped', quantity: '1' }, { name: 'salt', quantity: null }]);
});

test('rows of one name without one ingredient each, or repeating it, stay two rows', () => {
  assert.equal(build('name,steps\nSoup,Boil.\nSoup,Boil.\n').recipes.length, 2);
  assert.equal(build('name,ingredients\nSoup,leek\nSoup,Leek\n').recipes.length, 2);
  assert.equal(build('name,ingredients\nSoup,leek\nSoup,\n').recipes.length, 2);
});

test('a file with one column is not cut at the commas of its names', () => {
  const table = read('name\nPasta, garlic and oil\n"Soup, green"\n');
  assert.deepEqual(table.records.map((/** @type {any} */ r) => r.cells), [['Pasta, garlic and oil'], ['Soup, green']]);
});

test('CRLF, doubled quotes, empty rows and decimal commas', () => {
  const { recipes } = build('name;ingredient;quantity;unit;steps\r\n\r\n;;;;\r\nMilk soup;milk;1,5;l;"Say ""hot""\r\nthen serve"\r\n');
  assert.deepEqual([recipes.length, recipes[0].rows, recipes[0].preparation], [1, [4], 'Say "hot"\nthen serve']);
  assert.deepEqual(recipes[0].ingredients, [{ name: 'milk', quantity: '1,5 l' }]);
});

test('a header that names no field maps nothing', () => {
  const table = read('foo;bar\n1;2\n');
  assert.ok(Object.values(guessMapping(table.header)).every((at) => at === null));
});

test('a row with many leftover cells still fits one request', () => {
  const { recipes } = build(`name\tsteps\nSoup\tBoil\t${Array.from({ length: 30 }, (_, i) => `x${i}`).join('\t')}\n`);
  assert.equal(recipes[0].extra.length, 20);
  assert.match(recipes[0].extra[19], /x29/);
});
