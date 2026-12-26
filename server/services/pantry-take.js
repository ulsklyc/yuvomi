/**
 * Modul: Aus dem Vorrat nehmen (Rezept -> Vorrat)
 * Zweck: Die Zutaten eines gekochten Rezepts vom Vorrat abziehen - ueber die
 *        bestaetigten Zuordnungen Zutat -> Produkt des Haushalts (#1314,
 *        #1448 Teil 4) und ueber die Chargen dieses Produkts.
 * Abhaengigkeiten: public/shared/pantry-units.ts, public/shared/digits.ts,
 *        server/services/shopping-import.js (parseQuantity),
 *        server/services/pantry-reminders.js
 *
 * NUR WAS DER HAUSHALT ZUGEORDNET HAT. Eine Zutat ohne bestaetigtes Produkt
 * wird nicht angefasst - auch nicht, wenn eine Zeile genauso heisst. Dieselbe
 * Grenze wie bei der Zuordnung selbst (docs/DECISIONS.md Abschnitt 7): geraten
 * wird nichts.
 *
 * NUR WAS SICH RECHNEN LAESST. Die Menge einer Zutat ist Freitext. Abgezogen
 * wird, wenn vorne eine Zahl steht und die geschriebene Einheit zur Einheit der
 * Produkts passt - gleich, umrechenbar (g/kg, ml/l) oder ohne Einheit bei
 * einer zaehlenden Zeile („3" Eier von „10 Stueck"). „1 EL", „eine Prise" oder
 * „200 g" gegen eine Dose bleiben stehen und kommen als `skipped` zurueck,
 * damit die Oberflaeche sie nennen kann.
 *
 * NICHT GENUG DA HEISST: AUF 0, UND SAGEN. Eine Charge geht nie unter 0; reicht
 * der Bestand aller Chargen des Produkts nicht, stehen sie danach auf 0 und die
 * Antwort markiert die Zutat mit `short: true`. Die Zeile bleibt dabei stehen (Menge 0 ist im Vorrat
 * „aufgebraucht", nicht „geloescht") - so ueberlebt auch die Zuordnung.
 *
 * `changes` traegt das Rueckgaengig (POST /pantry/take/undo): je Zeile, wie viel
 * TATSAECHLICH abgezogen wurde. Die Ruecknahme legt genau das wieder dazu,
 * statt einen alten Stand zurueckzuschreiben - dieselbe Regel wie
 * /pantry/import-shopping/undo.
 */

import { asciiDigit, toAsciiDigits } from '../../public/shared/digits.ts';
import { ingredientAmountInPantryUnit, normalizePantryQuantity } from '../../public/shared/pantry-units.ts';
import { parseQuantity } from './shopping-import.js';
import { syncPantryExpiryReminder, resolvePantryAccess } from './pantry-reminders.js';
import { todayKey as householdToday } from '../utils/timezone.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { MAX_PANTRY_TAKE_CHANGES } from '../openapi/array-limits.js';

// Dieselben 18 Zeichen wie utils/scale-quantity.ts (#3310) - beide Tabellen
// muessen zusammen wachsen, sonst liest „Aus Vorrat nehmen" bei den
// Portionen der Zutat (Faktor 1, takeRecipeFromPantry() schickt {}) eine
// Menge, die der Skalierer schon konnte, wieder als no_amount.
const VULGAR_FRACTIONS = new Map([
  ['½', 1 / 2], ['⅓', 1 / 3], ['⅔', 2 / 3], ['¼', 1 / 4], ['¾', 3 / 4],
  ['⅕', 1 / 5], ['⅖', 2 / 5], ['⅗', 3 / 5], ['⅘', 4 / 5],
  ['⅙', 1 / 6], ['⅚', 5 / 6], ['⅐', 1 / 7],
  ['⅛', 1 / 8], ['⅜', 3 / 8], ['⅝', 5 / 8], ['⅞', 7 / 8],
  ['⅑', 1 / 9], ['⅒', 1 / 10],
]);

/**
 * Zahl und geschriebene Einheit einer Zutatenmenge, oder null, wenn vorne keine
 * Zahl steht. Zusaetzlich zu parseQuantity() (Dezimalzahlen, fremde Ziffern)
 * liest sie Brueche - „1/2 l", „1 1/2 kg", „½ Dose" -, die in gespeicherten und
 * gespiegelten Rezepten haeufig sind; der Portionen-Stepper schreibt sie beim
 * Umrechnen ohnehin als Dezimalzahl.
 * @param {string|null|undefined} text
 * @returns {{ amount: number, unit: string } | null}
 */
export function parseIngredientAmount(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const ascii = toAsciiDigits(raw);

  // GRUPPIERT IST MEHRDEUTIG: „1,000 g" ist im Englischen ein Kilo, im
  // Deutschen ein Gramm, „1.000 g" umgekehrt. parseQuantity() liest beides
  // als Dezimalzahl (1), und der Text der Zutat sagt nicht, in welcher Region
  // er geschrieben wurde. Abgezogen wird dann nichts statt das Falsche - wie
  // der Portionen-Skalierer, der eine gruppierte Menge stehen laesst
  // (utils/scale-quantity.ts). „0,250 kg" ist keine Gruppierung. Gemessen
  // wird mit umgeschriebenen Ziffern, aber den ORIGINALEN Trennern: die
  // arabischen sind eindeutig („١٫٢٥٠" ist 1,25, „١٬٢٥٠" ist 1250) und
  // parseQuantity() liest sie richtig - nach toAsciiDigits() saehen sie aus
  // wie die mehrdeutigen ASCII-Zeichen.
  const digitsOnly = [...raw].map((char) => asciiDigit(char) ?? char).join('');
  // EIN VORZEICHEN IST KEINE MENGE: „-200 g" laesst sich nicht abziehen, und
  // ein „+" vorne fiele an der verankerten Pruefung unten vorbei („+1,000 g"
  // waere wieder ein Gramm). Beides wird nicht gedeutet, die Zutat zaehlt als
  // `no_amount`.
  if (/^[+\-\u2212]/.test(digitsOnly)) return null;
  if (/^[1-9]\d{0,2}(?:[.,]\d{3})+(?!\d)/.test(digitsOnly)) return null;

  const vulgar = ascii.match(/^(\d+)?\s*([¼-¾⅐-⅞])\s*(.*)$/);
  if (vulgar) {
    const amount = Number(vulgar[1] ?? 0) + (VULGAR_FRACTIONS.get(vulgar[2]) ?? 0);
    return { amount, unit: vulgar[3].trim() };
  }

  const mixed = ascii.match(/^(\d+)\s+(\d+)\/(\d+)\s*(.*)$/);
  if (mixed && Number(mixed[3]) > 0) {
    return { amount: Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]), unit: mixed[4].trim() };
  }

  const frac = ascii.match(/^(\d+)\/(\d+)\s*(.*)$/);
  if (frac && Number(frac[2]) > 0) {
    return { amount: Number(frac[1]) / Number(frac[2]), unit: frac[3].trim() };
  }

  return parseQuantity(raw);
}

/**
 * Wie viel von einer Vorratszeile eine Zutat braucht, in deren Einheit - oder
 * der Grund, warum sich das nicht sagen laesst.
 * @param {string|null|undefined} quantityText
 * @param {string} pantryUnit
 * @returns {{ amount: number } | { reason: 'no_amount' | 'unit_mismatch' }}
 */
export function neededFromPantry(quantityText, pantryUnit) {
  const parsed = parseIngredientAmount(quantityText);
  if (!parsed || !Number.isFinite(parsed.amount) || parsed.amount <= 0) return { reason: 'no_amount' };
  const amount = ingredientAmountInPantryUnit(parsed.amount, parsed.unit, pantryUnit);
  if (amount === null || !Number.isFinite(amount)) return { reason: 'unit_mismatch' };
  // Weniger als die kleinste Menge, die der Vorrat fuehrt (0,01 nach derselben
  // Rundung wie jede Vorratsmenge): nichts, was sich abziehen liesse - eine
  // Menge, die sich nicht rechnen laesst, keine Abbuchung von 0.
  if (normalizePantryQuantity(amount, { fallback: 0 }) <= 0) return { reason: 'no_amount' };
  return { amount };
}

/**
 * Passt das Rueckgaengig dieser Abbuchung in EINE Anfrage? Obergrenze der
 * `changes` sind die Chargen mit Bestand in der Einheit der zugeordneten
 * Produkte; mehr als MAX_PANTRY_TAKE_CHANGES heisst: absagen, bevor etwas
 * geschrieben wird (der Aufrufer antwortet 400 `pantry_take_too_large`).
 * @param {any} database
 * @param {{ pantry_product_id: number|null }[]} ingredients
 */
export function pantryTakeTooLarge(database, ingredients) {
  const products = [...new Set(ingredients.map((ing) => ing.pantry_product_id).filter((id) => id))];
  if (!products.length) return false;
  const list = sqlInList(products);
  const { n } = database.prepare(`
    SELECT COUNT(*) AS n FROM pantry_items pi JOIN pantry_products p ON p.id = pi.product_id
    WHERE pi.product_id IN (${list.sql}) AND pi.unit = p.unit AND pi.quantity > 0
  `).get(list.param);
  return n > MAX_PANTRY_TAKE_CHANGES;
}

/** Die 400 einer Abbuchung, deren Rueckgaengig nicht in eine Anfrage passte. */
export const pantryTakeTooLargeAnswer = () => ({
  error: `A take from the pantry touches at most ${MAX_PANTRY_TAKE_CHANGES} batches at a time.`,
  code: 400,
  reason: 'pantry_take_too_large',
  params: { limit: MAX_PANTRY_TAKE_CHANGES },
});

/** Zwei Nachkommastellen, wie jede Menge im Vorrat (normalizePantryQuantity). */
const round2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;

/**
 * Zieht die Zutaten vom Vorrat ab. Laeuft in der Transaktion des Aufrufers.
 *
 * EINE ZUORDNUNG NENNT EIN PRODUKT, KEINE CHARGE (#1448 Teil 4): abgezogen
 * wird ueber die Chargen des Produkts, die zuerst ablaufende zuerst (ohne MHD
 * zuletzt, dann die aeltere Zeile) - so geht nichts als „nicht genug da"
 * durch, solange eine zweite Packung Bestand hat, und das Angebrochene mit dem
 * naechsten MHD wird zuerst leer. Alle Chargen eines Produkts tragen dessen
 * Einheit (pantry-products.js: Name UND Einheit machen das Produkt).
 *
 * Mehrere Zutaten koennen auf dasselbe Produkt zeigen („Butter" im Teig und in
 * der Fuellung): sie werden nacheinander vom JEWEILS aktuellen Stand
 * abgezogen, die zweite sieht also, was die erste uebrig liess.
 *
 * @param {any} database
 * @param {{ name: string, quantity: string|null, pantry_product_id: number|null }[]} ingredients
 * @returns {{
 *   taken: { name: string, pantry_product_id: number, pantry_product_name: string, quantity_taken: number, unit: string, remaining: number, short: boolean }[],
 *   skipped: { name: string, reason: 'not_matched' | 'no_amount' | 'unit_mismatch' }[],
 *   changes: { pantry_item_id: number, quantity_taken: number }[],
 * }}
 */
export function takeIngredientsFromPantry(database, ingredients) {
  const readProduct = database.prepare('SELECT id, name, unit FROM pantry_products WHERE id = ?');
  // Nur Chargen in der Einheit des Produkts: eine andere wird nicht geraten
  // umgerechnet, sondern bleibt stehen (nach assignPantryProduct gibt es sie
  // nicht, eine Zeile von Hand oder aus alter Zeit soll trotzdem nicht als
  // fremde Einheit gelesen werden).
  const readBatches = database.prepare(`
    SELECT * FROM pantry_items WHERE product_id = ? AND unit = ?
    ORDER BY CASE WHEN expires_on IS NULL THEN 1 ELSE 0 END, expires_on ASC, id ASC
  `);
  const write = database.prepare('UPDATE pantry_items SET quantity = ?, version = version + 1 WHERE id = ?');
  // Rechte und „heute" EINMAL fuer den ganzen Lauf (wie /pantry/import-shopping).
  /** @type {any} */
  const access = resolvePantryAccess(database);
  /** @type {any} */
  const today = householdToday(database);
  const now = new Date();

  const taken = [];
  /** @type {{ name: string, reason: 'not_matched' | 'no_amount' | 'unit_mismatch' }[]} */
  const skipped = [];
  /** @type {Map<number, number>} */
  const takenPerItem = new Map();

  for (const ing of ingredients) {
    const product = ing.pantry_product_id ? readProduct.get(ing.pantry_product_id) : null;
    if (!product) { skipped.push({ name: ing.name, reason: 'not_matched' }); continue; }

    const need = neededFromPantry(ing.quantity, product.unit);
    if ('reason' in need) {
      // Als Literale: der Grund steht in der 200-Antwort, nie an einer Absage.
      skipped.push(need.reason === 'no_amount'
        ? { name: ing.name, reason: 'no_amount' }
        : { name: ing.name, reason: 'unit_mismatch' });
      continue;
    }

    /** @type {any[]} */
    const batches = readBatches.all(product.id, product.unit);
    let open = round2(need.amount);
    let quantityTaken = 0;
    let remaining = 0;
    for (const batch of batches) {
      const before = Number(batch.quantity) || 0;
      // Kleiner als die kleinste Menge, die der Vorrat fuehrt (0,01), zaehlt
      // als gedeckt: sonst machte ein Rundungsrest aus „genau aufgebraucht"
      // ein „nicht genug da".
      const after = open > 0 ? normalizePantryQuantity(before - open, { fallback: 0 }) : before;
      const fromBatch = round2(before - after);
      remaining = round2(remaining + after);
      if (fromBatch <= 0) continue;
      open = round2(open - fromBatch);
      quantityTaken = round2(quantityTaken + fromBatch);
      write.run(after, batch.id);
      takenPerItem.set(batch.id, round2((takenPerItem.get(batch.id) ?? 0) + fromBatch));
      // Leer heisst: keine MHD-Erinnerung mehr (dieselbe Regel wie der Stepper).
      syncPantryExpiryReminder(database, { ...batch, quantity: after }, now, access, { clampToNextMorning: true, today });
    }
    taken.push({
      name: ing.name,
      pantry_product_id: product.id,
      pantry_product_name: product.name,
      quantity_taken: quantityTaken,
      unit: product.unit,
      remaining,
      short: open > 0,
    });
  }

  const changes = [...takenPerItem].map(([id, quantity]) => ({ pantry_item_id: id, quantity_taken: quantity }));
  return { taken, skipped, changes };
}

/**
 * Nimmt ein „Aus dem Vorrat nehmen" zurueck: legt je Zeile genau die
 * abgezogene Menge wieder dazu. Was es nicht mehr gibt, wird still uebergangen;
 * die Zahl sagt, was tatsaechlich zurueckging. Laeuft in der Transaktion des
 * Aufrufers.
 * @param {any} database
 * @param {{ pantry_item_id: number, quantity_taken: number }[]} changes
 * @returns {{ restored: number }}
 */
export function restoreTakenFromPantry(database, changes) {
  const read = database.prepare('SELECT * FROM pantry_items WHERE id = ?');
  const write = database.prepare('UPDATE pantry_items SET quantity = ?, version = version + 1 WHERE id = ?');
  /** @type {any} */
  const access = resolvePantryAccess(database);
  /** @type {any} */
  const today = householdToday(database);
  const now = new Date();
  let restored = 0;
  for (const change of changes) {
    const item = read.get(change.pantry_item_id);
    if (!item) continue;
    const quantity = normalizePantryQuantity(Number(item.quantity) + change.quantity_taken, { fallback: Number(item.quantity) });
    write.run(quantity, item.id);
    // Wieder da heisst: die MHD-Erinnerung ist wieder faellig.
    syncPantryExpiryReminder(database, { ...item, quantity }, now, access, { clampToNextMorning: true, today });
    restored += 1;
  }
  return { restored };
}
