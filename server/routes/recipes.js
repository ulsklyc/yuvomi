/**
 * Modul: Rezepte (Recipes)
 * Zweck: REST-API-Routen fuer Rezept-CRUD inkl. Zutaten
 * Abhaengigkeiten: express, server/db.js
 */

import { createLogger } from '../logger.js';
import express from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { str, collectErrors, MAX_TITLE, MAX_TEXT, MAX_SHORT, MAX_PREPARATION } from '../api/formats.ts';
import { normalizeRecipeMealTypes } from '../../public/shared/recipe-meal-types.ts';
import { ingredientMatchKey } from '../../public/shared/ingredient-match-key.ts';
import { computeRecipeCookability } from '../../public/shared/recipe-cookability.ts';
import { getAdapter } from '../services/recipe-providers/index.js';
import { dataUrlContentMatches } from '../utils/file-signature.js';
import { mayReadModule, mayWriteModule } from '../authorize/index.ts';
import { handOverToShoppingList, handoverTooLarge, handoverTooLargeAnswer, namesLeftOut, usualIngredientKeys } from '../services/kitchen-handover.js';
import { assignPantryProduct } from '../services/pantry-products.js';
import { takeIngredientsFromPantry, pantryTakeTooLarge, pantryTakeTooLargeAnswer } from '../services/pantry-take.js';
import { validateRequest } from '../api/validate-request.ts';
import { RECIPE_NUTRITION_COLUMNS } from '../services/health-fields.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import {
  RecipeUrlImportError,
  canonicalSourceUrl,
  importRecipeFromUrl,
} from '../services/recipe-url-import.js';

const log = createLogger('Recipes');
const router = express.Router();

// Nicht-skriptfähige Rasterformate (kein SVG), dieselbe Allowlist wie der
// DMS-Vorschau-Proxy (server/routes/dms.js) - dort wie hier landet ein
// Content-Type, den ein Drittsystem liefert, direkt im Response-Header.
const THUMBNAIL_MIME = new Set(['image/webp', 'image/jpeg', 'image/png']);
function normalizeMime(value) { return String(value || '').split(';')[0].trim().toLowerCase(); }

// Mirror-Rezepte tragen provider_account_id; native Rezepte haben diese Spalte
// NULL. `source` liest den tatsaechlichen Provider-Namen (mealie/tandoor/...)
// vom verknuepften Account statt ihn hart zu verdrahten - das ist der einzige
// Unterschied, den Frontend und Zugriffsschutz brauchen, um ein Rezept korrekt
// zu behandeln, und er erweitert sich automatisch um jeden neuen Provider.
function withSource(recipe) {
  // DAS BILD SELBST GEHT NIE MIT (#1059, Schritt 2). `SELECT r.*` zieht die
  // Spalte mit, und eine Data-URL von bis zu 5 MB je Zeile machte aus der
  // Rezeptliste ein Vielfaches ihrer selbst - fuer eine Vorschau von 32 Pixeln,
  // die ohnehin ueber `GET /recipes/:id/image` kommt. Uebrig bleibt das Flag,
  // das die Oberflaeche wirklich braucht: gibt es eins?
  const { image_data, ...rest } = recipe;
  return {
    ...rest,
    has_own_image: !!image_data,
    source: recipe.provider_account_id ? recipe.provider_type : 'native',
  };
}

/* DIE BESTAETIGTE ZUORDNUNG ZU EINEM PRODUKT DES HAUSHALTS (#1314, #1448 Teil 4).
 *
 * Eine Zuordnung sagt "diese Schreibweise meint dieses Produkt", fuer den
 * ganzen Haushalt: `pantry_product_matches` haengt am normalisierten
 * Zutatennamen allein (ingredientMatchKey), nicht an einem Rezept und nicht an
 * `recipe_ingredients.id` - PUT /:id weiter unten loescht alle Zutaten eines
 * Rezepts und legt sie neu an, der Provider-Sync ebenso. Einmal bestaetigt,
 * gilt sie in jedem Rezept mit derselben Schreibweise, und weil sie ein
 * Produkt nennt und keine Charge, nimmt das Aufbrauchen einer Packung sie
 * nicht mehr mit.
 *
 * WAS HIER NICHT PASSIERT: nichts wird geraten. Eine Zutat ohne Zeile in
 * `pantry_product_matches` bekommt `pantry_product_id: null` und sonst gar
 * nichts - kein "fehlt", kein "vorhanden". Unbekannt ist nicht fehlend
 * (docs/DECISIONS.md Abschnitt 7).
 *
 * `pantry_item_id`/`pantry_item_name` BLEIBEN fuer die Abkuendigungsfrist
 * (CHANGELOG, Deprecated): eine Charge des Produkts, die mit der kleinsten ID,
 * oder null, wenn das Produkt keine Charge mehr hat. Ein Client von gestern,
 * der daran "zugeordnet" abliest, liest es weiter.
 */
const NO_PANTRY_MATCH = Object.freeze({
  pantry_product_id: null, pantry_product_name: null, pantry_item_id: null, pantry_item_name: null,
  pantry_stock_status: null,
});

// Ohne Zuordnung ist der Bestand unbekannt; `null` (oben) heisst "darf ihn nicht lesen".
const UNMATCHED_PANTRY = Object.freeze({ ...NO_PANTRY_MATCH, pantry_stock_status: 'unknown' });

/**
 * Die Zuordnungen des Haushalts, je Schreibweise mit Produkt, der Charge fuer
 * die abgekuendigten Felder und dem gerundeten Summenbestand des Produkts
 * ueber alle Chargen (#1688). Gelesen wird die ganze Tabelle: sie hat eine
 * Zeile je bestaetigter Schreibweise, eine Zutatenliste dagegen ist unbegrenzt.
 * @param {string|null} [onlyKey] nur diese Schreibweise
 * @returns {Map<string, { pantry_product_id: number, pantry_product_name: string, pantry_item_id: number|null, pantry_item_name: string|null, pantry_stock_status: 'in_stock'|'out_of_stock' }>}
 */
function householdMatches(onlyKey = null) {
  const rows = db.get().prepare(`
    SELECT m.ingredient_key, p.id AS pantry_product_id, p.name AS pantry_product_name,
           b.id AS pantry_item_id, b.name AS pantry_item_name,
           ROUND(COALESCE((SELECT SUM(pi.quantity) FROM pantry_items pi WHERE pi.product_id = p.id), 0), 2) AS total_quantity
    FROM pantry_product_matches m
    JOIN pantry_products p ON p.id = m.product_id
    LEFT JOIN pantry_items b ON b.id = (SELECT MIN(pi.id) FROM pantry_items pi WHERE pi.product_id = p.id)
    ${onlyKey === null ? '' : 'WHERE m.ingredient_key = ?'}
  `).all(...(onlyKey === null ? [] : [onlyKey]));
  return new Map(rows.map((/** @type {any} */ { ingredient_key: key, total_quantity: total, ...match }) => [
    key,
    { ...match, pantry_stock_status: total > 0 ? 'in_stock' : 'out_of_stock' },
  ]));
}

/**
 * @param {any} req
 * @param {Array<{ recipe_id: number, name: string }>} ingredients
 * @returns {Array<any>}
 */
function attachPantryMatches(req, ingredients) {
  if (!ingredients.length) return ingredients;

  // DAS RECHT AM LESEWEG, spiegelbildlich zum Schreibweg weiter unten. Der Pfad
  // haengt unter /recipes und gehoert dem Scope-Modul `meals`; der globale
  // Riegel in server/index.js urteilt am ersten Pfadsegment und fragt deshalb
  // nie nach `pantry`. Benannt wird hier aber ein Produkt des VORRATS, mit
  // seinem Namen und Bestand. Dieselbe Mischstelle wie die Import-Kandidaten
  // in server/routes/birthdays.js (Pfad `calendar`, Inhalt aus `contacts`), und
  // derselbe Aufruf schliesst sie: `mayReadModule` prueft beide Achsen,
  // Mitgliedsrecht UND Token-Scope.
  //
  // Dass `pantryMatchEl()` in public/pages/recipes/views/pantry-match.ts bei `access === 'none'`
  // nichts zeichnet, ist KEIN Ersatz: das ist eine Darstellungsentscheidung,
  // und GET /api/v1/recipes beantwortet die Frage am Browser vorbei.
  //
  // Was zurueckbleibt, ist `null` und nicht das Weglassen der Felder: die Zutat
  // ist fuer diesen Betrachter unzugeordnet, und die Antwort behaelt ihre Form.
  if (!mayReadModule(req, 'pantry')) {
    return ingredients.map((ing) => ({ ...ing, ...NO_PANTRY_MATCH }));
  }
  const matches = householdMatches();
  return ingredients.map((ing) => ({ ...ing, ...(matches.get(ingredientMatchKey(ing.name)) ?? UNMATCHED_PANTRY) }));
}

function loadRecipeWithIngredients(req, id) {
  const recipe = db.get().prepare(`
    SELECT r.*, u.display_name AS creator_name, u.avatar_color AS creator_color,
           p.name AS provider_account_name, p.provider AS provider_type
    FROM recipes r
    LEFT JOIN users u ON u.id = r.created_by
    LEFT JOIN recipe_provider_accounts p ON p.id = r.provider_account_id
    WHERE r.id = ?
  `).get(id);

  if (!recipe) return null;

  const canReadPantry = mayReadModule(req, 'pantry');
  const ingredients = attachPantryMatches(req, db.get().prepare(`
    SELECT * FROM recipe_ingredients
    WHERE recipe_id = ?
    ORDER BY id ASC
  `).all(id));

  return withSource({
    ...recipe,
    meal_types: normalizeRecipeMealTypes(recipe.meal_types),
    ingredients,
    cookability: canReadPantry ? computeRecipeCookability(ingredients) : null,
  });
}

// Unerwartete Fehler gehen an den zentralen Fehlerhandler (#2810): 500 mit
// `Internal server error.` und einer Logzeile mit Methode und Routenmuster.
// Einen eigenen catch hat nur noch der Thumbnail-Proxy (404/502 des Providers).
router.get('/', validateRequest(), (req, res) => {
  const recipes = db.get().prepare(`
    SELECT r.*, u.display_name AS creator_name, u.avatar_color AS creator_color,
           p.name AS provider_account_name, p.provider AS provider_type
    FROM recipes r
    LEFT JOIN users u ON u.id = r.created_by
    LEFT JOIN recipe_provider_accounts p ON p.id = r.provider_account_id
    -- A unique last key in the title's direction: equal titles stand in creation order.
    ORDER BY r.title COLLATE NOCASE ASC, r.id ASC
  `).all();

  const canReadPantry = mayReadModule(req, 'pantry');
  const ids = recipes.map((r) => r.id);
  let ingredientMap = {};

  if (ids.length > 0) {
    const idList = sqlInList(ids);
    const ingredients = attachPantryMatches(req, db.get().prepare(`
      SELECT * FROM recipe_ingredients
      WHERE recipe_id IN (${idList.sql})
      ORDER BY id ASC
    `).all(idList.param));

    for (const ing of ingredients) {
      if (!ingredientMap[ing.recipe_id]) ingredientMap[ing.recipe_id] = [];
      ingredientMap[ing.recipe_id].push(ing);
    }
  }

  res.json({ data: recipes.map((r) => {
    const ingredients = ingredientMap[r.id] || [];
    return withSource({
      ...r,
      meal_types: normalizeRecipeMealTypes(r.meal_types),
      ingredients,
      cookability: canReadPantry ? computeRecipeCookability(ingredients) : null,
    });
  }) });
});

/* EIN EIGENES BILD JE REZEPT (#1059, Schritt 2).
 *
 * Dieselbe Regel wie beim Gegenstandsfoto (routes/inventory/items.js) und beim
 * Geburtstagsbild: eine Bild-Data-URL, dieselbe Groessengrenze, und der Inhalt
 * muss zu seinem deklarierten Typ passen (#937) - der Praefix kommt aus dem
 * Browser des Absenders und ist fuer sich genommen keine Auskunft.
 *
 * `undefined` heisst "nicht mitgeschickt" und laesst das gespeicherte Bild
 * stehen; `null` oder der leere String loeschen es. Ohne diese Unterscheidung
 * raeumte jedes Teil-Update das Bild ab - derselbe Fehler, den `meal_types`
 * weiter unten schon einmal hatte.
 */
// Exportiert: das OpenAPI-Dokument nennt dieselbe Zahl, test:validate-recipes-pantry haelt beide gleich (#2810).
export const MAX_RECIPE_IMAGE_LENGTH = 6_990_507; // ~5 MB Rohbild in base64, wie inventory/birthdays
const RECIPE_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function validateRecipeImage(val) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  const s = String(val).trim();
  if (s.length > MAX_RECIPE_IMAGE_LENGTH) return { value: null, error: 'Image is too large.' };
  if (!RECIPE_IMAGE_RE.test(s)) return { value: null, error: 'Image must be a valid image data URL.' };
  if (!dataUrlContentMatches(s)) return { value: null, error: 'Image content does not match its image type.' };
  return { value: s, error: null };
}

/* WAS DAS SCHEMA SCHON SAGT, PRUEFT DER HANDLER NICHT NOCH EINMAL (#2810).
 *
 * validateRequest() steht vor jedem Handler dieser Datei und weist ab, was nicht
 * zum Schema in server/openapi/paths/recipes.js passt: ein fehlender Rumpf oder
 * eine Liste als Rumpf (frueher `bodyOf()`, #2197), `ingredients`, die keine
 * Liste von Objekten ist (frueher "Ingredients must be a list." und das stille
 * Ueberspringen), `servings` als Text, Wahrheitswert, Bruch oder ausserhalb von
 * 1..99 (frueher "Servings must be ..."). Was hier ankommt, hat diese Form schon.
 * Der Handler prueft nur noch, was das Schema nicht sagen kann: leer oder zu
 * lang NACH dem Trimmen (in UTF-16), Bildinhalt und Signatur, Datenbankzustand.
 */

/* PORTIONEN (R24, E12): fuer wie viele Portionen die Mengen gelten.
 *
 * `undefined` heisst "nicht mitgeschickt" und laesst den gespeicherten Wert
 * stehen (Teil-Update, wie Bild und meal_types); `null` loescht ihn. Sonst eine
 * ganze Zahl von 1 bis 99: das Schema (`integer`, minimum/maximum) ist der
 * Riegel, dieselbe Grenze haelt der CHECK der Spalte (Migration 270), und
 * test:validate-recipes-pantry haelt beide gleich.
 */

router.post('/', validateRequest(), (req, res) => {
  const body = req.body;
  const ingredients = body.ingredients ?? [];

  const vTitle = str(body.title, 'title', { max: MAX_TITLE });
  const vNotes = str(body.notes, 'notes', { max: MAX_TEXT, required: false });
  const vRecipeUrl = str(body.recipe_url, 'recipe_url', { max: MAX_TEXT, required: false });
  const vPreparation = str(body.preparation, 'preparation', { max: MAX_PREPARATION, required: false });
  const mealTypes = normalizeRecipeMealTypes(body.meal_types);

  const vImage = validateRecipeImage(body.image_data);
  const errors = collectErrors([vTitle, vNotes, vRecipeUrl, vPreparation, vImage]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const recipeId = withTx(db.get(), () => {
    const result = db.get().prepare(`
      INSERT INTO recipes (title, notes, recipe_url, preparation, meal_types, image_data, servings, created_by,
        ${RECIPE_NUTRITION_COLUMNS.join(', ')})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, @${RECIPE_NUTRITION_COLUMNS.join(', @')})
    `).run(vTitle.value, vNotes.value, vRecipeUrl.value, vPreparation.value, mealTypes.join(','),
      vImage.value ?? null, body.servings ?? null, req.authUserId || req.session.userId,
      // `?? null`, nie `|| null`: 0 ist eine Angabe (#1327).
      Object.fromEntries(RECIPE_NUTRITION_COLUMNS.map((column) => [column, body[column] ?? null])));

    const rid = Number(result.lastInsertRowid);
    const insertIng = db.get().prepare(`
      INSERT INTO recipe_ingredients (recipe_id, name, quantity, category)
      VALUES (?, ?, ?, ?)
    `);

    for (const ing of ingredients) {
      const name = String(ing.name || '').trim().slice(0, MAX_TITLE);
      const quantity = String(ing.quantity || '').trim().slice(0, MAX_SHORT) || null;
      const category = String(ing.category || '').trim().slice(0, MAX_SHORT) || 'Sonstiges';
      if (name) insertIng.run(rid, name, quantity, category);
    }

    return rid;
  });

  const created = loadRecipeWithIngredients(req, recipeId);
  res.status(201).json({ data: created });
});

/**
 * Find an existing recipe (native or mirrored) whose `recipe_url` matches the
 * given URL after normalizing fragment and trailing slash.
 * @param {any} database
 * @param {string} url
 * @returns {{ id: number, title: string, recipe_url: string, source: string } | null}
 */
export function findDuplicateBySourceUrl(database, url) {
  const target = canonicalSourceUrl(url);
  if (!target) return null;
  const rows = database.prepare(`
    SELECT r.id, r.title, r.recipe_url, r.provider_account_id, p.provider AS provider_type
    FROM recipes r
    LEFT JOIN recipe_provider_accounts p ON p.id = r.provider_account_id
    WHERE r.recipe_url IS NOT NULL AND r.recipe_url != ''
    ORDER BY r.id ASC
  `).all();
  const match = rows.find((/** @type {any} */ r) => canonicalSourceUrl(r.recipe_url) === target);
  if (!match) return null;
  return {
    id: match.id,
    title: match.title,
    recipe_url: match.recipe_url,
    source: match.provider_account_id ? match.provider_type : 'native',
  };
}

const IMPORT_ERROR_MESSAGES = new Map([
  ['recipes_import_url_invalid', 'Enter a valid http:// or https:// URL.'],
  ['recipes_import_blocked', 'This address cannot be fetched.'],
  ['recipes_import_no_recipe', 'No recipe found on this page.'],
  ['recipes_import_not_html', 'This page is not an HTML document.'],
  ['recipes_import_too_large', 'This page is too large to import.'],
  ['recipes_import_timeout', 'The website took too long to respond.'],
  ['recipes_import_unreachable', 'The website could not be reached.'],
]);

/**
 * POST /api/v1/recipes/from-url handler factory (#1890).
 * Fetches and parses a schema.org JSON-LD `Recipe` draft without writing
 * anything to the database, and reports any existing recipe with the same
 * source URL in `duplicate`.
 * @param {(url: string) => Promise<any>} [importer]
 */
export function createImportUrlHandler(importer = importRecipeFromUrl) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    try {
      const draft = await importer(req.body.url);
      const duplicate = findDuplicateBySourceUrl(db.get(), draft.recipe_url || req.body.url);
      return res.json({ data: { ...draft, duplicate } });
    } catch (err) {
      if (err instanceof RecipeUrlImportError) {
        const message = err.reason === 'recipes_import_http_status'
          ? `The website answered with HTTP ${err.params?.status ?? 'error'}.`
          : (IMPORT_ERROR_MESSAGES.get(err.reason) ?? 'The website could not be reached.');
        return res.status(err.status).json({
          error: message,
          code: err.status,
          reason: err.reason,
          ...(err.params ? { params: err.params } : {}),
        });
      }
      // Not the website's fault: the central handler answers (#2810).
      throw err;
    }
  };
}

// A budget of its own (#1890): every call makes this server fetch up to 7 MB from an
// address the member names, and the API limiter (300 a minute) is sized for reading.
// Thirty in ten minutes is an evening of collecting recipes. Per account like the
// module installs (routes/modules.js): behind a proxy the household shares one address.
const importUrlLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (/** @type {any} */ req) => (req.authUserId ? `user:${req.authUserId}` : ipKeyGenerator(req.ip || '')),
  message: { error: 'Too many recipe imports. Please wait a few minutes.', code: 429 },
});

router.post('/from-url', importUrlLimiter, validateRequest(), createImportUrlHandler());

router.put('/:id', validateRequest(), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

  const existing = db.get().prepare('SELECT id, provider_account_id, meal_types FROM recipes WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });
  // KEIN Besitzer-Riegel (#1577, Entscheidung 30.09.2026): Rezepte gehoeren
  // dem Haushalt wie Aufgaben, Einkauf und Notizen. Wer das Modulrecht
  // `meals: write` hat, bearbeitet und loescht jedes Rezept - das prueft der
  // Modul-Riegel in server/index.js (moduleAccessVerdict), fuer Mitglieds-
  // rechte und Token-Scopes; `meals: read` bleibt dort abgewiesen. `created_by`
  // sagt nur, wer ein Rezept angelegt hat, nicht wer es aendern darf.
  //
  // Mirror-Rezepte sind read-only: der Quell-Provider bleibt Quelle der
  // Wahrheit für ihren Inhalt - fuer jeden, auch fuer den Nutzer, der den
  // Provider-Account angelegt hat (und damit als created_by dieser Rezepte gilt).
  if (existing.provider_account_id) return res.status(403).json({ error: 'Mirrored recipes are managed by their source provider and cannot be edited here.', code: 403, reason: 'recipe_mirrored' });

  const body = req.body;
  const ingredients = body.ingredients ?? [];

  const vTitle = str(body.title, 'title', { max: MAX_TITLE });
  const vNotes = str(body.notes, 'notes', { max: MAX_TEXT, required: false });
  const vRecipeUrl = str(body.recipe_url, 'recipe_url', { max: MAX_TEXT, required: false });
  const vPreparation = str(body.preparation, 'preparation', { max: MAX_PREPARATION, required: false });
  // Fehlt das Feld, bleibt die gespeicherte Auswahl stehen - ein Teil-Update
  // darf sie nicht mitnehmen. Ohne den Rückgriff schriebe jeder Aufruf ohne
  // meal_types wieder alle vier Mahlzeiten hin und machte eine bewusst leere
  // Auswahl (#750) beim nächsten Speichern zunichte.
  const mealTypes = normalizeRecipeMealTypes(
    body.meal_types === undefined ? existing.meal_types : body.meal_types
  );
  const vImage = validateRecipeImage(body.image_data);
  const errors = collectErrors([vTitle, vNotes, vRecipeUrl, vPreparation, vImage]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  withTx(db.get(), () => {
    // COALESCE fuer das Bild: ein nicht mitgeschicktes Feld (undefined -> NULL
    // als Bindung) laesst das gespeicherte stehen. Geloescht wird nur mit
    // ausdruecklichem null/'' - dann traegt vImage.value ebenfalls null, und
    // die Fallunterscheidung unten setzt es. Dasselbe fuer die Portionen und
    // die Zubereitung (#1751): ein Client, der das Feld nicht kennt, raeumt sie nicht ab.
    db.get().prepare(`
      UPDATE recipes
      SET title = ?, notes = ?, recipe_url = ?, meal_types = ?,
          image_data = CASE WHEN ? = 1 THEN ? ELSE image_data END,
          servings = CASE WHEN ? = 1 THEN ? ELSE servings END,
          preparation = CASE WHEN ? = 1 THEN ? ELSE preparation END,
          ${RECIPE_NUTRITION_COLUMNS.map((column) => `${column} = CASE WHEN ? = 1 THEN ? ELSE ${column} END`).join(', ')}
      WHERE id = ?
    `).run(vTitle.value, vNotes.value, vRecipeUrl.value, mealTypes.join(','),
      vImage.value === undefined ? 0 : 1, vImage.value ?? null,
      body.servings === undefined ? 0 : 1, body.servings ?? null,
      body.preparation === undefined ? 0 : 1, vPreparation.value,
      // Naehrwerte je Portion (#1327): wie die Portionen - fehlt das Feld,
      // bleibt der Wert; `null` leert ihn.
      ...RECIPE_NUTRITION_COLUMNS.flatMap((column) => [body[column] === undefined ? 0 : 1, body[column] ?? null]),
      id);

    db.get().prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(id);

    const insertIng = db.get().prepare(`
      INSERT INTO recipe_ingredients (recipe_id, name, quantity, category)
      VALUES (?, ?, ?, ?)
    `);

    for (const ing of ingredients) {
      const name = String(ing.name || '').trim().slice(0, MAX_TITLE);
      const quantity = String(ing.quantity || '').trim().slice(0, MAX_SHORT) || null;
      const category = String(ing.category || '').trim().slice(0, MAX_SHORT) || 'Sonstiges';
      if (name) insertIng.run(id, name, quantity, category);
    }

    // KEIN ABRAEUMEN DER ZUORDNUNGEN MEHR (#1448, Teil 4). Bis dahin hing eine
    // Zuordnung an (Rezept, Zutat) und wurde hier geloescht, sobald das Rezept
    // die Zutat nicht mehr trug - sonst haette eine spaeter wieder auftauchende
    // Schreibweise eine Bestaetigung zurueckbekommen, die fuer DIESES Rezept
    // niemand gegeben hatte. Jetzt sagt eine Zuordnung "diese Schreibweise
    // meint dieses Produkt" fuer den ganzen Haushalt (pantry_product_matches):
    // sie gehoert keinem Rezept, und dieselbe Schreibweise in einem anderen
    // oder spaeteren Rezept meint genau das, was der Haushalt bestaetigt hat.
    // Ein Speichern laesst sie deshalb stehen; geloest wird sie nur ueber
    // PUT /:id/ingredient-match.
  });

  const updated = loadRecipeWithIngredients(req, id);
  res.json({ data: updated });
});

/**
 * GET /api/v1/recipes/:id/image
 * Liefert das selbst hochgeladene Rezeptbild als Datei (#1059, Schritt 2).
 *
 * ALS ROUTE UND NICHT IN DER LISTE. Die Spalte traegt eine Data-URL von bis zu
 * 5 MB; sie an jeder Mahlzeit einer Wochenansicht mitzuschicken waere ein
 * Vielfaches der ganzen uebrigen Antwort, fuer eine Vorschau von 32 Pixeln.
 * Die Listen tragen deshalb nur ein Flag, und das Bild holt sich der Browser
 * hier - genau wie beim Provider-Thumbnail nebenan, das aus demselben Grund
 * ein Proxy ist.
 */
router.get('/:id/image', validateRequest(), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

  const row = db.get().prepare('SELECT image_data FROM recipes WHERE id = ?').get(id);
  if (!row?.image_data) return res.status(404).json({ error: 'No image available.', code: 404 });

  const match = /^data:(image\/[a-z+]+);base64,(.+)$/i.exec(row.image_data);
  if (!match) return res.status(415).json({ error: 'Stored image is not readable.', code: 415 });

  const buffer = Buffer.from(match[2], 'base64');
  res.setHeader('Content-Type', match[1]);
  res.setHeader('Content-Length', String(buffer.length));
  // Dieselben Kopfzeilen wie der Provider-Proxy: der Browser soll den Typ
  // nicht raten, und ein Bild aus der eigenen Datenbank bleibt nicht als
  // Kopie im Browser-Cache liegen - der ueberlebt das Abmelden.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.end(buffer);
});

router.delete('/:id', validateRequest(), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

  const existing = db.get().prepare('SELECT id, provider_account_id FROM recipes WHERE id = ?').get(id);
  if (!existing) return res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });
  // Siehe PUT /:id: kein Besitzer-Riegel, das Modulrecht `meals: write`
  // genuegt (#1577). Mirror-Rezepte lassen sich nur durch Löschen des
  // Provider-Accounts entfernen (DELETE /recipe-providers/accounts/:id), nicht
  // einzeln hier.
  if (existing.provider_account_id) return res.status(403).json({ error: 'Mirrored recipes are managed by their source provider and cannot be deleted here.', code: 403, reason: 'recipe_mirrored' });

  const result = db.get().prepare('DELETE FROM recipes WHERE id = ?').run(id);
  if (result.changes === 0) return res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });

  res.status(204).end();
});

/**
 * GET /api/v1/recipes/:id/provider-thumbnail
 * Proxied das Rezeptbild eines Recipe-Providers (Mealie, Tandoor, ...). Kein
 * direkter <img src> auf den Provider möglich: dessen Medien-Route verlangt
 * denselben Bearer-Token wie jeder andere Endpunkt, und der darf den Client nie
 * erreichen (siehe publicAccount() in routes/recipe-providers.js) - also holt
 * der Server die Bytes und reicht sie durch, wie der DMS-Vorschau-Proxy es für
 * Paperless/Papra tut.
 *
 * CACHEBAR UEBER `?v=` (#2048). Vorher holte jeder Aufruf die Bytes live beim
 * Provider und antwortete `no-store`: eine Liste mit 500 gespiegelten Rezepten
 * kostete bei jedem Oeffnen 500 Abrufe bei Mealie und 500 Anfragen aus dem
 * 300er-Budget des apiLimiter. Jetzt nennt die Liste die Version in der
 * Adresse (wie die Profilbilder in routes/people.js, #2056).
 *
 * DIE VERSION IST `provider_updated_at`. Mealie und Tandoor setzen ihr
 * `updatedAt` neu, wenn ein Rezept gespeichert wird, ein neues Bild
 * eingeschlossen; der Sync schreibt `provider_slug` und `provider_has_image`
 * ohnehin nur, wenn dieser Wert wechselt (services/recipe-provider-sync.js).
 * Eine neue Version heisst also eine neue Adresse und einen frischen Abruf.
 *
 * DAS ETAG HAENGT AN DERSELBEN VERSION, NICHT AN DEN BYTES. So beantwortet die
 * Route eine Nachfrage mit 304, ohne den Provider zu fragen - ein ETag ueber
 * die Bytes muesste sie dafuer erst holen.
 *
 * IMMER `no-cache`, NIE `max-age` (Codex-Review zu #2067). Ein `immutable`
 * fuer ein Jahr liess das Bild nach dem Abmelden oder einem Kontowechsel im
 * selben Browser aus dem HTTP-Cache kommen, ohne dass requireAuth oder das
 * meals-Gate liefen - das Abmelden leert nur den Cache des Service Workers.
 * Mit `no-cache` fragt der Browser jedes Mal nach, die Nachfrage laeuft durch
 * alle Gates, und die Antwort ist ein 304 ohne Bytes und ohne Provider-Abruf.
 * Die Flut bleibt trotzdem weg: das Teure war der Abruf beim Provider, und die
 * Bildabrufe zaehlen im eigenen imageLimiter (server/index.js). `?v=` haelt
 * die Adresse je Version eindeutig, damit der Browser nie ein altes Bild als
 * Kandidaten fuer die Nachfrage nimmt.
 */
router.get('/:id/provider-thumbnail', validateRequest(), async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

    const recipe = db.get().prepare(
      'SELECT provider_account_id, provider_recipe_id, provider_slug, provider_has_image, provider_updated_at FROM recipes WHERE id = ?'
    ).get(id);
    if (!recipe?.provider_account_id || !recipe.provider_has_image) {
      return res.status(404).json({ error: 'No thumbnail available.', code: 404 });
    }

    const account = db.get().prepare('SELECT * FROM recipe_provider_accounts WHERE id = ?').get(recipe.provider_account_id);
    if (!account) return res.status(404).json({ error: 'No thumbnail available.', code: 404 });

    const version = recipe.provider_updated_at ? String(recipe.provider_updated_at) : null;
    const etag = version
      ? `"${createHash('sha256').update(`${id}|${recipe.provider_account_id}|${version}`).digest('hex').slice(0, 32)}"`
      : null;
    // Ueberschreibt das `no-store`, das server/index.js jeder API-Antwort setzt.
    // `private`: das Bild gehoert zu einer Sitzung, kein geteilter Cache
    // dazwischen darf es halten. `no-cache`: siehe Kopfkommentar.
    const cacheControl = etag ? 'private, no-cache' : 'no-store';
    // Die Kopfzeilen erst an den beiden Erfolgswegen: ein 404 oder 502 von
    // unten behaelt das globale `no-store` und bleibt nie ein Jahr liegen.
    if (etag && req.get('If-None-Match') === etag) {
      res.setHeader('Cache-Control', cacheControl);
      res.setHeader('ETag', etag);
      return res.status(304).end();
    }

    const thumb = await getAdapter(account).fetchThumbnail({ id: recipe.provider_recipe_id, slug: recipe.provider_slug });
    const mime = normalizeMime(thumb?.mime);
    if (!thumb?.buffer?.length || !THUMBNAIL_MIME.has(mime)) {
      return res.status(415).json({ error: 'Thumbnail not available.', code: 415 });
    }
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(thumb.buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
    res.setHeader('Cache-Control', cacheControl);
    if (etag) res.setHeader('ETag', etag);
    res.end(thumb.buffer);
  } catch (err) {
    if (err.status === 404) return res.status(404).json({ error: 'No thumbnail available.', code: 404 });
    log.error('GET /:id/provider-thumbnail error:', err);
    res.status(502).json({ error: 'Recipe provider thumbnail proxy failed.', code: 502 });
  }
});

/** RECHTE OHNE ZEILENBEZUG STEHEN VOR validateRequest() (#2810).
 *
 * Dieselbe Regel wie im Essensplan (#1290, ausfuehrlich in routes/meals.js):
 * `/recipes` gehoert dem Scope-Modul `meals`, angelegt werden
 * `shopping_items`. Wer in den Einkauf schreibt, braucht dessen Schreibrecht -
 * als Mitglied wie als Token. Als Routen-Middleware vor der Schemapruefung und
 * vor den 404ern: ohne Recht bleibt es 403 fuer jeden Rumpf, nie ein 400, das
 * Felder nennt, und keine Antwort bestaetigt eine Rezept- oder Listen-ID.
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
function requireShoppingWrite(req, res, next) {
  if (!mayWriteModule(req, 'shopping')) {
    return res.status(403).json({ error: 'Write access to the shopping list is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

/** Dasselbe fuer die bestaetigte Zuordnung zum Vorrat (Begruendung an der
 * Route PUT /:id/ingredient-match unten): das Schreibrecht des Vorrats, vor
 * validateRequest() und vor den 404ern.
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
function requirePantryWrite(req, res, next) {
  if (!mayWriteModule(req, 'pantry')) {
    return res.status(403).json({ error: 'Write access to the pantry is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

// --------------------------------------------------------
// Integration: Rezeptzutaten → Einkaufsliste
// --------------------------------------------------------

/**
 * POST /api/v1/recipes/:id/to-shopping-list
 * Zutaten eines Rezepts auf eine Einkaufsliste übernehmen.
 * Body: { listId: number, quantities?: (string|null)[], ingredientIds?: number[] }
 * (`ingredientIds` ist Pflicht, sobald `quantities` mitkommt.)
 * Response: { data: { transferred: number, skipped: number, added_ids: number[] } }
 *
 * Anders als bei Mahlzeiten wird hier NICHTS am Rezept markiert: ein Rezept ist
 * eine Vorlage, die beliebig oft gekocht wird - ein „schon übertragen"-Flag wie
 * meal_ingredients.on_shopping_list wäre nach dem ersten Einkauf für immer
 * gesetzt. Stattdessen überspringt der Import, was unter demselben Namen bereits
 * unabgehakt auf der Liste liegt; doppeltes Übernehmen fügt also nichts hinzu,
 * statt die Liste zu verdoppeln.
 *
 * `added_ids` trägt das Undo im Client, wie bei `/shopping/:listId/import-pantry`.
 * Ohne die IDs gäbe es nichts zurückzunehmen: die Anzahl kennt erst der Server
 * (er überspringt Duplikate), und dieser Pfad überträgt am meisten auf einmal -
 * eine ganze Zutatenliste in eine Liste, die der Nutzer gerade nicht ansieht
 * (Audit 2026-07-30, P1-B).
 */
router.post('/:id/to-shopping-list', requireShoppingWrite, validateRequest(), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

  const recipe = db.get().prepare('SELECT id FROM recipes WHERE id = ?').get(id);
  if (!recipe) return res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });

  // `listId` ist laut Schema Pflicht und eine ganze Zahl (#2810).
  const { listId, quantities, ingredientIds } = req.body;
  const list = db.get().prepare('SELECT id FROM shopping_lists WHERE id = ?').get(listId);
  // Derselbe Grund wie im Einkauf: die Liste wurde inzwischen geloescht.
  if (!list) return res.status(404).json({ error: 'Shopping list not found.', code: 404, reason: 'shopping_list_not_found' });

  const ingredients = db.get().prepare(
    'SELECT id, name, quantity, category FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC',
  ).all(id);

  // UMGERECHNETE MENGEN (R24, E12). Wer das Rezept fuer mehr oder weniger
  // Portionen ansieht, uebernimmt auch diese Mengen. Gerechnet wird im
  // Browser (scaleQuantityText, utils/scale-quantity.ts - dieselbe Rechnung
  // wie im Mahlzeit-Dialog); hierher kommt nur der Text je Zutat. Namen und
  // Kategorien bleiben die des Rezepts: die Liste ersetzt die Menge, sie
  // legt keine Zutat an.
  //
  // JE MENGE DIE ZEILE, ZU DER SIE GEHOERT (Codex an #2364). Die Mengen
  // lagen positionsweise auf den Zutaten DIESER Abfrage; aenderte jemand das
  // Rezept zwischen Laden und Uebernahme (oder ein Abgleich mit der
  // Rezeptquelle die Reihenfolge), landeten sie still bei falschen Zutaten.
  // `ingredientIds` nennt deshalb die Zeilen-ID je Menge, und sie ist Pflicht:
  // Speichern und Abgleich legen alle Zutaten neu an, eine geaenderte Zeile
  // hat also immer eine neue ID - auch eine geaenderte Grundmenge, auf der
  // die umgerechnete aufbaut. Weicht der Stand ab, 409 mit dem Rezept, wie es
  // jetzt ist, statt still falsch zuzuordnen.
  //
  // Die Form sagt das Schema (#2810): `quantities` eine Liste aus Text oder
  // null, `ingredientIds` eine Liste ganzer Zahlen ab 1. Hier bleibt, was es
  // nicht sagen kann: die Laenge in UTF-16 (das Schema zaehlt Codepunkte), die
  // Pflicht von `ingredientIds` neben `quantities`, gleiche Laenge, sichere
  // ganze Zahlen (1e20 ist fuer das Schema eine ganze Zahl).
  if (quantities !== undefined) {
    if (quantities.some((/** @type {string | null} */ q) => q !== null && q.length > MAX_SHORT)) {
      return res.status(400).json({ error: 'Quantities must be one text per ingredient.', code: 400 });
    }
    if (!Array.isArray(ingredientIds) || ingredientIds.length !== quantities.length
      || ingredientIds.some((v) => !Number.isSafeInteger(v) || v < 1)) {
      return res.status(400).json({ error: 'Quantities need the ingredientIds they belong to, one per quantity.', code: 400 });
    }
    if (ingredientIds.length !== ingredients.length || ingredients.some((ing, i) => ing.id !== ingredientIds[i])) {
      return res.status(409).json({
        error: 'The recipe ingredients changed since they were loaded.', code: 409,
        reason: 'recipes_ingredients_changed', recipe: loadRecipeWithIngredients(req, id),
      });
    }
    quantities.forEach((q, i) => { ingredients[i].quantity = q?.trim() || null; });
  }
  if (!ingredients.length) return res.json({ data: { transferred: 0, skipped: 0, added_ids: [] } });
  const usualBefore = usualIngredientKeys(db.get());
  const wantedBefore = ingredients.filter((/** @type {any} */ ing) => !usualBefore.has(ingredientMatchKey(ing.name)));
  // Das Rueckgaengig schickt `added_ids` in EINER Anfrage zurueck; passt das
  // nicht, 400 vor dem Schreiben (#2810, Folge 5b, services/kitchen-handover.js).
  if (handoverTooLarge(wantedBefore.length)) return res.status(400).json(handoverTooLargeAnswer());

  // Die Regel ist die der ganzen Kueche (services/kitchen-handover.js, R23 D2):
  // dieser Weg hatte sie als einziger schon, die drei anderen nicht.
  // Ingredients marked as usually at home (#3792) are left out and reported.
  const result = withTx(db.get(), () => {
    const usual = usualIngredientKeys(db.get());
    const wanted = ingredients.filter((/** @type {any} */ ing) => !usual.has(ingredientMatchKey(ing.name)));
    const usualSkipped = namesLeftOut(ingredients, wanted);
    if (!wanted.length) {
      return { transferred: 0, skipped: 0, added_ids: [], ...(usualSkipped ? { usual_skipped: usualSkipped } : {}) };
    }
    const { added_ids: addedIds, skipped } = handOverToShoppingList(db.get(), listId, wanted.map(({ name, quantity, category }) => ({ name, quantity, category })));
    return { transferred: addedIds.length, skipped, added_ids: addedIds, ...(usualSkipped ? { usual_skipped: usualSkipped } : {}) };
  });

  res.json({ data: result });
});

// --------------------------------------------------------
// Integration: Rezept gekocht → Vorrat verringern
// --------------------------------------------------------

/**
 * POST /api/v1/recipes/:id/take-from-pantry
 * Zieht die Zutaten eines Rezepts vom Vorrat ab - ueber die bestaetigten
 * Zuordnungen Zutat -> Produkt (PUT /:id/ingredient-match) und die Chargen
 * des Produkts, die zuerst ablaufende zuerst.
 * Body: { quantities?: (string|null)[], ingredientIds?: number[] }
 * Response: { data: { taken, skipped, changes } }
 *
 * DIE MENGEN wie bei /:id/to-shopping-list: ohne `quantities` die
 * gespeicherten, mit ihnen die im Browser umgerechneten (Portionen-Stepper) -
 * und dann mit `ingredientIds`, damit keine Menge still bei einer anderen Zutat
 * landet (409 `recipes_ingredients_changed`, wie dort).
 *
 * WAS ABGEZOGEN WIRD, sagt server/services/pantry-take.js: nur zugeordnete
 * Zutaten mit rechenbarer Menge und passender Einheit; nie unter 0 - reicht der
 * Bestand nicht, stehen die Chargen auf 0 und die Zutat traegt `short: true`.
 * `changes` traegt das Rueckgaengig (POST /pantry/take/undo).
 *
 * DAS RECHT wie bei der Zuordnung nebenan: der Pfad gehoert dem Scope-Modul
 * `meals`, geschrieben wird der Vorrat - also dessen Schreibrecht auf beiden
 * Achsen, vor validateRequest() und vor den 404ern (requirePantryWrite).
 */
router.post('/:id/take-from-pantry', requirePantryWrite, validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

  const recipe = db.get().prepare('SELECT id FROM recipes WHERE id = ?').get(id);
  if (!recipe) return res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });

  // attachPantryMatches() kennt nur recipe_id und name; die Zeilen tragen die
  // gelesenen Spalten und die Zuordnung dazu.
  const ingredients = /** @type {{ id: number, name: string, quantity: string | null, pantry_product_id: number | null }[]} */ (
    /** @type {unknown} */ (attachPantryMatches(req, db.get().prepare(
      'SELECT id, recipe_id, name, quantity FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id ASC',
    ).all(id))));

  // Dieselben Pruefungen wie bei /:id/to-shopping-list (Begruendung dort).
  /** @type {{ quantities?: (string | null)[], ingredientIds?: number[] }} */
  const { quantities, ingredientIds } = req.body ?? {};
  if (quantities !== undefined) {
    if (quantities.some((q) => q !== null && q.length > MAX_SHORT)) {
      return res.status(400).json({ error: 'Quantities must be one text per ingredient.', code: 400 });
    }
    if (!Array.isArray(ingredientIds) || ingredientIds.length !== quantities.length
      || ingredientIds.some((v) => !Number.isSafeInteger(v) || v < 1)) {
      return res.status(400).json({ error: 'Quantities need the ingredientIds they belong to, one per quantity.', code: 400 });
    }
    if (ingredientIds.length !== ingredients.length || ingredients.some((ing, i) => ing.id !== ingredientIds[i])) {
      return res.status(409).json({
        error: 'The recipe ingredients changed since they were loaded.', code: 409,
        reason: 'recipes_ingredients_changed', recipe: loadRecipeWithIngredients(req, id),
      });
    }
    quantities.forEach((q, i) => { ingredients[i].quantity = q?.trim() || null; });
  }

  // Das Rueckgaengig muss in eine Anfrage passen: sonst absagen, bevor etwas
  // geschrieben wird (in derselben Transaktion gezaehlt wie abgebucht).
  const result = withTx(db.get(), () => (pantryTakeTooLarge(db.get(), ingredients)
    ? null
    : takeIngredientsFromPantry(db.get(), ingredients)));
  if (!result) return res.status(400).json(pantryTakeTooLargeAnswer());
  res.json({ data: result });
});

// --------------------------------------------------------
// Integration: Rezeptzutat → Produkt im Vorrat (#1314, #1448 Teil 4)
// --------------------------------------------------------

/**
 * PUT /api/v1/recipes/:id/ingredient-match
 * Die bestaetigte Zuordnung einer Schreibweise zu einem Produkt des Haushalts
 * setzen oder loesen, aus einem Rezept heraus.
 * Body: { name: string, pantryProductId?: number|null, pantryItemId?: number|null }
 * Response: { data: { name, ingredient_key, pantry_product_id, pantry_product_name,
 *                      pantry_item_id, pantry_item_name } }
 *
 * NUR AUF BESTAETIGUNG, UND DESHALB ALS EIGENER WEG. Die Zuordnung haette auch
 * ein Feld im Rezept-PUT sein koennen - dann haette jeder Speichervorgang,
 * jedes Formular und jeder Client sie mitgeschrieben, und ein Client, der das
 * Feld nicht kennt, haette sie geloescht. Ein eigener Aufruf ist die einzige
 * Form, in der "ein Mensch hat das bestaetigt" auch technisch stimmt: es gibt
 * keinen anderen Weg, auf dem eine Zuordnung entsteht (docs/DECISIONS.md
 * Abschnitt 7 - eine geratene Zuordnung ist der gepflegte Katalog, eine
 * Ableitung nach der anderen).
 *
 * FUER DEN HAUSHALT, NICHT FUER DIESES REZEPT (#1448, Teil 4). Gespeichert wird
 * "diese Schreibweise meint dieses Produkt"; jedes Rezept mit derselben
 * Schreibweise liest sie, und das Loesen loest sie ueberall. Das Rezept im Pfad
 * ist der Ort, an dem der Mensch bestaetigt: die Zutat muss darin stehen.
 *
 * `pantryProductId` nennt das Produkt. `pantryItemId` (eine Charge) bleibt fuer
 * die Abkuendigungsfrist und meint das Produkt dieser Charge. Beide zugleich
 * mit einer Zahl sind ein 400; ohne beide (oder mit null) wird geloest.
 *
 * DAS RECHT. Wie bei /recipes/:id/to-shopping-list nebenan: der Pfad haengt
 * unter `/recipes` und gehoert damit dem Scope-Modul `meals` - der globale
 * Riegel in server/index.js urteilt am ersten Pfadsegment und fragt nur danach.
 * Benannt wird hier aber ein Produkt des VORRATS, und es wird dauerhaft in ein
 * anderes Modul eingehaengt. Wer das tut, braucht das Schreibrecht des Vorrats,
 * auf beiden Achsen (Mitgliedsrecht und Token-Scope). Der Riegel
 * (requirePantryWrite) steht vor validateRequest() und vor den 404ern, damit
 * die Antwort keine Rezept- und Vorrats-IDs bestaetigt.
 */
router.put('/:id/ingredient-match', requirePantryWrite, validateRequest(), (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid recipe ID.', code: 400 });

  // Das Label steht im englischen Satz ("Ingredient is required."), bis #2810
  // stand hier ein deutsches.
  const vName = str(req.body.name, 'Ingredient', { max: MAX_TITLE });
  const errors = collectErrors([vName]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const key = ingredientMatchKey(vName.value);
  if (!key) return res.status(400).json({ error: 'Ingredient must not be empty.', code: 400 });

  // Laut Schema je eine ganze Zahl oder null; weggelassen heisst wie null.
  const { pantryProductId, pantryItemId } = req.body;
  const byProduct = pantryProductId !== null && pantryProductId !== undefined;
  const byItem = pantryItemId !== null && pantryItemId !== undefined;
  // Was das Schema nicht sagen kann: zwei Antworten auf dieselbe Frage.
  if (byProduct && byItem) {
    return res.status(400).json({ error: 'Send pantryProductId or pantryItemId, not both.', code: 400 });
  }

  const recipe = db.get().prepare('SELECT id FROM recipes WHERE id = ?').get(id);
  if (!recipe) return res.status(404).json({ error: 'Recipe not found.', code: 404, reason: 'recipes_recipe_not_found' });

  // DIE ZUTAT MUSS ES GEBEN. Bestaetigt wird an einer Zutat, die der Mensch vor
  // sich hat - nicht an einer Schreibweise, die dieses Rezept gar nicht traegt.
  const ingredients = db.get().prepare('SELECT name FROM recipe_ingredients WHERE recipe_id = ?').all(id);
  const treffer = ingredients.find((i) => ingredientMatchKey(i.name) === key);
  // Ein Grund fuer sich (#1909): das Rezept wurde inzwischen geaendert, oder
  // der Abgleich mit der Rezeptquelle hat seine Zutaten ersetzt.
  if (!treffer) return res.status(404).json({ error: 'Ingredient not found in this recipe.', code: 404, reason: 'recipes_ingredient_not_found' });

  const answer = () => ({
    data: { name: treffer.name, ingredient_key: key, ...(householdMatches(key).get(key) ?? UNMATCHED_PANTRY) },
  });

  if (!byProduct && !byItem) {
    db.get().prepare('DELETE FROM pantry_product_matches WHERE ingredient_key = ?').run(key);
    return res.json(answer());
  }

  const userId = req.authUserId || req.session.userId;
  const confirmed = withTx(db.get(), () => {
    let productId;
    if (byProduct) {
      productId = db.get().prepare('SELECT id FROM pantry_products WHERE id = ?').get(pantryProductId)?.id ?? null;
    } else {
      const item = db.get().prepare('SELECT id, product_id FROM pantry_items WHERE id = ?').get(pantryItemId);
      // Eine Charge ohne Produkt schreibt nur eine aeltere Version
      // (DB_ALLOW_NEWER_SCHEMA), bis der naechste Start sie aufnimmt: hier
      // bekommt sie es gleich, mit derselben Regel wie jeder Schreibweg.
      productId = !item ? null : item.product_id ?? assignPantryProduct(db.get(), item.id, { userId, syncCategory: false });
    }
    if (productId === null) return false;
    // Ein erneutes Bestaetigen ERSETZT die alte Aussage (Primaerschluessel ist
    // die Schreibweise), statt eine zweite danebenzulegen - auch wenn sie aus
    // einem anderen Rezept kam.
    db.get().prepare(`
      INSERT INTO pantry_product_matches (ingredient_key, product_id, confirmed_by)
      VALUES (?, ?, ?)
      ON CONFLICT(ingredient_key) DO UPDATE SET
        product_id   = excluded.product_id,
        confirmed_by = excluded.confirmed_by
    `).run(key, productId, userId);
    return true;
  });
  // Nicht das Rezept, sondern das im Dialog GEWAEHLTE Produkt (oder die
  // genannte Charge) fehlt (#1909): die Seite haelt den Dialog offen und bietet
  // den aktuellen Vorrat an. Derselbe Grund fuer beide Felder, weil es dieselbe
  // Lage ist und ein Client von gestern genau diesen Grund kennt.
  if (!confirmed) {
    return res.status(404).json({
      error: byProduct ? 'Pantry product not found.' : 'Pantry item not found.',
      code: 404,
      reason: 'recipes_selected_pantry_item_not_found',
    });
  }

  res.json(answer());
});

export default router;
