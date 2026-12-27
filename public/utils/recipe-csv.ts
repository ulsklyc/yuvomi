/**
 * Module: recipes from a CSV file (#2882)
 * Purpose: pure, DOM-free: which column is what, and the recipes the rows make.
 *          Nothing is judged here - the server validates and decides.
 * Dependencies: utils/csv.ts
 */

import { decodeBytes, parseCsv, headerDelimiter, type CsvRecord } from './csv.ts';

export const MAX_IMPORT_BYTES = 1024 * 1024;
const MAX_IMPORT_LINES = 5000;
const MAX_EXTRA = 20;

export const FIELDS = ['title', 'category', 'servings', 'ingredients', 'quantity', 'unit', 'preparation', 'notes', 'url'] as const;
export type Field = typeof FIELDS[number];
export type Mapping = Record<Field, number | null>;
export interface RecipeTable { header: string[]; records: CsvRecord[] }
export type FileProblem = 'xlsx' | 'not_text' | 'empty' | 'header_only' | 'too_large' | 'too_many_rows';
export interface ImportIngredient { name: string; quantity: string | null }
export interface ImportRecipe {
  /** Every row of the file that went into this recipe. */
  rows: number[];
  title: string;
  servings: string;
  preparation: string;
  notes: string;
  recipe_url: string;
  meal_types: string[];
  /** "Column: value" of what has no field of its own; kept in the notes. */
  extra: string[];
  ingredients: ImportIngredient[];
}

export function readRecipeFile(bytes: Uint8Array): { table: RecipeTable; problem?: undefined } | { problem: FileProblem; table?: undefined } {
  if (bytes.length > MAX_IMPORT_BYTES) return { problem: 'too_large' };
  // An .xlsx file is a zip archive.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3) return { problem: 'xlsx' };
  if (bytes.includes(0)) return { problem: 'not_text' };
  const text = decodeBytes(bytes);
  const [head, ...records] = parseCsv(text, headerDelimiter(text));
  if (!head) return { problem: 'empty' };
  if (!records.length) return { problem: 'header_only' };
  if (records.length > MAX_IMPORT_LINES) return { problem: 'too_many_rows' };
  return { table: { header: head.cells.map((c) => c.trim()), records } };
}

/* Header names in English and German, compared without case and punctuation. */
const HEADER_WORDS: Record<Field, string[]> = {
  title: ['name', 'title', 'recipe', 'recipe name', 'dish', 'titel', 'rezept', 'rezeptname', 'gericht'],
  category: ['category', 'meal', 'meal type', 'type', 'kategorie', 'mahlzeit', 'art'],
  servings: ['servings', 'serves', 'portions', 'portion', 'yield', 'portionen', 'personen'],
  ingredients: ['ingredients', 'ingredient', 'zutaten', 'zutat'],
  quantity: ['quantity', 'qty', 'amount', 'menge', 'anzahl'],
  unit: ['unit', 'einheit'],
  preparation: ['steps', 'instructions', 'directions', 'method', 'preparation', 'zubereitung', 'anleitung', 'schritte'],
  notes: ['notes', 'note', 'comment', 'comments', 'description', 'notizen', 'notiz', 'kommentar', 'bemerkung', 'bemerkungen', 'beschreibung'],
  url: ['url', 'link', 'source', 'website', 'quelle'],
};

const norm = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function guessMapping(header: string[]): Mapping {
  const names = header.map(norm);
  return Object.fromEntries(FIELDS.map((field) => {
    const at = names.findIndex((name) => HEADER_WORDS[field].includes(name));
    return [field, at === -1 ? null : at];
  })) as Mapping;
}

const UNITS = 'g|kg|mg|ml|cl|dl|l|liter|litre|liters|litres|tsp|tbsp|cups?|oz|lbs?|pinch|pcs?|pieces?|cloves?|slices?|cans?|bunch|'
  + 'el|tl|prise|prisen|stück|stk|dosen?|becher|bund|zehen?|scheiben?|packung|packungen|päckchen|pck|pkg|msp|tassen?|glas';
const NUMBER = String.raw`(?:\d+\s+\d+\/\d+|\d+\/\d+|[1-9]\d*(?:[.,]\d+)?(?:\s?[½⅓⅔¼¾⅛])?|0[.,]\d+|[½⅓⅔¼¾⅛])`;
/* A leading number, optionally a range and a unit, then a space and the name. */
const QUANTITY = new RegExp(String.raw`^(${NUMBER}(?:\s?[-\u2013]\s?${NUMBER})?(?:\s?(?:${UNITS})(?![\p{L}])\.?)?)\s+(.+)$`, 'iu');
const UNIT_ALONE = new RegExp(String.raw`^(?:${UNITS})\.?$`, 'iu');

/** The quantity is the text as written; a line that is not clearly "amount, name" stays whole. */
export function splitIngredient(line: string): ImportIngredient {
  const text = line.trim();
  const match = QUANTITY.exec(text);
  // "2 x 400 g tomatoes" is one thing, and "200 g" names no ingredient.
  if (!match || /^[x×*]\s/i.test(match[2]) || UNIT_ALONE.test(match[2])) return { name: text, quantity: null };
  return { name: match[2], quantity: match[1] };
}

/** Line breaks separate; a cell without any is separated at semicolons. */
function ingredientLines(cell: string): string[] {
  return cell.split(cell.trim().includes('\n') ? '\n' : ';').map((s) => s.trim()).filter(Boolean);
}

function rowRecipe(record: CsvRecord, header: string[], mapping: Mapping, mealWords: Record<string, string[]>): ImportRecipe {
  const cell = (field: Field) => {
    const at = mapping[field];
    return at === null ? '' : (record.cells[at] ?? '').trim();
  };
  const extra: string[] = [];
  const keep = (at: number, value: string) => extra.push(header[at] ? `${header[at]}: ${value}` : value);

  const mealTypes = new Set<string>();
  const unknown = cell('category').split(/[,;/]/).map((s) => s.trim()).filter((word) => {
    const type = Object.keys(mealWords).find((key) => [key, ...mealWords[key]].some((w) => norm(w) === norm(word)));
    if (type) mealTypes.add(type);
    return word && !type;
  });
  if (unknown.length) keep(mapping.category!, unknown.join(', '));

  const lines = ingredientLines(cell('ingredients'));
  let ingredients = lines.map(splitIngredient);
  const amount = [cell('quantity'), cell('unit')].filter(Boolean).join(' ');
  if (amount && lines.length === 1) {
    // Its own column says the quantity, so the ingredient cell is the name.
    ingredients = [{ name: lines[0], quantity: amount }];
  } else if (amount) {
    keep((cell('quantity') ? mapping.quantity : mapping.unit)!, amount);
  }
  // Cells beyond the header row belong to no column, and are not dropped.
  extra.push(...record.cells.slice(header.length).map((c) => c.trim()).filter(Boolean));

  return {
    rows: [record.row], title: cell('title'), servings: cell('servings'), preparation: cell('preparation'),
    notes: cell('notes'), recipe_url: cell('url'), meal_types: [...mealTypes], extra, ingredients,
  };
}

const SINGLE = ['servings', 'preparation', 'notes', 'recipe_url'] as const;

/** Rows of one name with exactly one ingredient each, none twice, which contradict each other nowhere. */
function merge(group: ImportRecipe[]): ImportRecipe | null {
  if (group.some((r) => r.ingredients.length !== 1)) return null;
  if (new Set(group.map((r) => r.ingredients[0].name.toLocaleLowerCase())).size !== group.length) return null;
  if (SINGLE.some((key) => new Set(group.map((r) => r[key]).filter(Boolean)).size > 1)) return null;
  const merged = { ...group[0] };
  for (const key of SINGLE) merged[key] = group.find((r) => r[key])?.[key] ?? '';
  merged.rows = group.flatMap((r) => r.rows);
  merged.ingredients = group.flatMap((r) => r.ingredients);
  merged.meal_types = [...new Set(group.flatMap((r) => r.meal_types))];
  merged.extra = [...new Set(group.flatMap((r) => r.extra))];
  return merged;
}

/**
 * @param mealWords  Meal type key to the words a file may call it by.
 */
export function buildRecipes(table: RecipeTable, mapping: Mapping, mealWords: Record<string, string[]>): { recipes: ImportRecipe[]; unused: string[] } {
  const groups = new Map<string, ImportRecipe[]>();
  for (const record of table.records) {
    const recipe = rowRecipe(record, table.header, mapping, mealWords);
    // Rows without a name never belong together.
    const key = recipe.title.normalize('NFC').replace(/\s+/g, ' ').toLocaleLowerCase() || `\n${record.row}`;
    groups.set(key, [...(groups.get(key) ?? []), recipe]);
  }
  const recipes = [...groups.values()]
    .flatMap((group) => { const one = merge(group); return one ? [one] : group; })
    .sort((a, b) => a.rows[0] - b.rows[0]);
  // One request takes so many; the rest share the last one.
  for (const r of recipes) {
    if (r.extra.length > MAX_EXTRA) r.extra = [...r.extra.slice(0, MAX_EXTRA - 1), r.extra.slice(MAX_EXTRA - 1).join('\n')];
  }
  const used = new Set(Object.values(mapping));
  return { recipes, unused: table.header.filter((name, at) => name && !used.has(at)) };
}
