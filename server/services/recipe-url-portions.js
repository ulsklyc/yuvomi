/**
 * Module: Servings and nutrition of an imported recipe page (#4150)
 * Purpose: Reads schema.org `recipeYield` and `nutrition` for recipe-url-import.js.
 *          Nothing is guessed (docs/DECISIONS.md Entry 8): a range, a fraction, a
 *          number of something else than servings, a value without its unit, or
 *          nutrition that does not say it is about ONE portion stays empty.
 *
 * Dependencies: server/services/health-fields.js,
 *               server/services/recipe-providers/markup-text.js (pure).
 */

import { MAX_NUTRIENT, NUTRIENT_KEYS } from './health-fields.js';
import { markupToText, servingsFrom } from './recipe-providers/markup-text.js';

// Page-controlled: a longer text is no number of servings and is not read at all.
const MAX_CHARS = 100;
const MAX_YIELDS = 20;

/** What counts as a serving, in the languages of the app. */
const SERVING_WORDS = new Set(`
  serving servings portion portions person persons people
  portionen personen porción porciones porcion ración raciones racion persona personas personnes
  porzione porzioni persone porção porções porcao porcoes pessoa pessoas portie porties personer portioner porsjon porsjoner
  porcja porcje porcji osoba osoby osób porce osob порция порции порций персона персоны человека человек порція порції порцій
  porsiyon kişilik μερίδα μερίδες άτομα
`.trim().split(/\s+/));
/** Words around the number that change nothing about it. */
const FILLER_WORDS = new Set('serves makes yield yields for für ergibt pour para per pro par por je'.split(' '));
const PER_WORDS = new Set(['per', 'pro', 'par', 'por', 'je']);

/** @param {unknown} value */
function plainText(value) {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string' || value.length > MAX_CHARS) return '';
  return markupToText(value).replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The unit of a `QuantitativeValue`. A code (UN/CEFACT) counts as a word of its own, "C62" is "one";
 * a unit in a form that is not read stays unknown and is never dropped.
 * @param {Record<string, unknown>} quantity
 */
function unitOf({ unitText, unitCode }) {
  return [unitText, unitCode === 'C62' ? '' : unitCode]
    .map((unit) => (unit === undefined || unit === null || unit === '' ? '' : plainText(unit) || '?')).join(' ');
}

/**
 * One statement of an amount: a string, a number, or a `QuantitativeValue`.
 * `count` is its number when it is the only one and every word is known;
 * `servings` says whether it speaks of servings, `numbers` lists all digits.
 * @param {unknown} entry
 */
function readAmount(entry) {
  const quantity = entry && typeof entry === 'object' && !Array.isArray(entry) ? /** @type {Record<string, unknown>} */ (entry) : null;
  const text = quantity ? `${plainText(quantity.value)} ${unitOf(quantity)}`.trim() : plainText(entry);
  // "Portion(en)" is one word; a point before a digit belongs to the number (".5" is no 5).
  const words = text.replace(/(\p{L})\((\p{L}+)\)/gu, '$1$2').split(/(?:[\s:]|\.(?!\d))+/).filter(Boolean);
  const numbers = words.filter((word) => /^\d+$/.test(word));
  const clear = words.every((word) => /^\d+$/.test(word) || SERVING_WORDS.has(word) || FILLER_WORDS.has(word));
  return {
    count: clear && numbers.length === 1 ? Number(numbers[0]) : null,
    servings: words.some((word) => SERVING_WORDS.has(word)) || words.includes('serves'),
    perServing: clear && !numbers.length && words.some((word) => PER_WORDS.has(word)) && words.some((word) => SERVING_WORDS.has(word)),
    numbers: (text.match(/\d+/g) ?? []).map(Number),
  };
}

/**
 * `recipeYield` as whole servings from 1 to 99, else null. A bare number counts
 * as servings, unless another entry says it counts something else ("24", "24 cookies").
 * Two different numbers ("4", "6 servings") leave it open.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function readServings(raw) {
  const amounts = (Array.isArray(raw) ? raw.slice(0, MAX_YIELDS) : [raw]).map(readAmount);
  const unclear = amounts.filter((amount) => amount.count === null);
  if (unclear.some((amount) => amount.servings)) return null;
  const counted = amounts.filter((amount) => amount.count !== null);
  const counts = new Set(counted.map((amount) => amount.count));
  if (counts.size !== 1) return null;
  const [count] = counts;
  if (!counted.some((amount) => amount.servings) && unclear.some((amount) => amount.numbers.includes(Number(count)))) return null;
  return servingsFrom(count);
}

/** Does `servingSize` say one portion? "250 g" or "1 slice" may be more or less. @param {unknown} raw */
function isOnePortion(raw) {
  if (Array.isArray(raw)) return false;
  // "1 serving (250 g)": the weight of that one portion.
  const amount = readAmount(typeof raw === 'string' && raw.length <= MAX_CHARS ? raw.replace(/\s\([^()]*\)\s*$/, '') : raw);
  return amount.count === 1 || amount.perServing;
}

const KCAL = new Map(['kcal', 'cal', 'calorie', 'calories', 'kilocalories', 'kalorien', 'kilokalorien', 'calorías', 'calorias', 'calorie(s)', 'ккал'].map((unit) => [unit, 1]));
const GRAMS = new Map([['g', 1], ['gr', 1], ['gram', 1], ['grams', 1], ['gramm', 1], ['grammes', 1], ['г', 1], ['mg', 1 / 1000], ['milligrams', 1 / 1000], ['milligramm', 1 / 1000], ['мг', 1 / 1000]]);

/**
 * One number with its unit in the unit of the recipe, else null.
 * @param {unknown} raw
 * @param {Map<string, number>} units
 * @param {number} [factor]
 */
function readNutrient(raw, units, factor = 1) {
  if (typeof raw !== 'string') return null;
  const match = /^(\d{1,9}(?:[.,]\d{1,6})?) ?([^\d\s]+)$/.exec(plainText(raw));
  const unit = match && units.get(match[2].replace(/\.$/, ''));
  // "1,200" is 1200 on one page and 1.2 on another.
  if (!match || !unit || /^[1-9]\d{0,2}[.,]\d{3}$/.test(match[1])) return null;
  const value = Number((Number(match[1].replace(',', '.')) * unit * factor).toFixed(6));
  return value <= MAX_NUTRIENT ? value : null;
}

/**
 * `nutrition` (`NutritionInformation`) as the eight values of one portion.
 * schema.org gives the values no reference of their own, so they count only when
 * `servingSize` names one portion.
 * @param {unknown} raw
 * @returns {Record<string, number | null>}
 */
export function readNutrition(raw) {
  const given = /** @type {Record<string, unknown>} */ (raw && typeof raw === 'object' ? raw : {});
  if (!isOnePortion(given.servingSize)) return Object.fromEntries(NUTRIENT_KEYS.map((key) => [key, null]));
  // Salt = sodium x 2.5, two places as on the pack: the rule of the Mealie mirror (recipe-providers/mealie.js).
  const salt = readNutrient(given.sodiumContent, GRAMS, 2.5);
  return {
    energy_kcal: readNutrient(given.calories, KCAL),
    fat_g: readNutrient(given.fatContent, GRAMS),
    saturated_fat_g: readNutrient(given.saturatedFatContent, GRAMS),
    carbs_g: readNutrient(given.carbohydrateContent, GRAMS),
    sugar_g: readNutrient(given.sugarContent, GRAMS),
    protein_g: readNutrient(given.proteinContent, GRAMS),
    salt_g: salt === null ? null : Math.round(salt * 100) / 100,
    fiber_g: readNutrient(given.fiberContent, GRAMS),
  };
}
