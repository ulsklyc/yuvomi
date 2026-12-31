/**
 * Modul: Mealie API Adapter
 * Zweck: Bearer-authentifizierter Read-Only-Client gegen eine selbst gehostete
 *        Mealie-Instanz. Kein Schreibzugriff - Mealie bleibt Quelle der Wahrheit
 *        für Rezeptinhalte, dieser Adapter liest nur zum Spiegeln
 *        (recipe-provider-sync.js). Implementiert das gemeinsame Adapter-
 *        Interface aus ./index.js.
 *
 *        Requests laufen über den SSRF-gehärteten Client (server/utils/http.js),
 *        nicht über globales fetch(): base_url ist admin-eingegeben und muss
 *        deshalb dieselbe Anti-Rebinding-Prüfung (server/utils/ssrf.js) wie
 *        WebDAV-Dokumentenspeicher und ICS-Abos durchlaufen. Opt-in-Flag
 *        RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK hebt das gezielt auf (Docker-
 *        internes base_url).
 * Dependencies: server/utils/http.js (SSRF-gehärteter HTTP-Client),
 *               server/utils/ssrf.js, ./categorize.js
 */
import { categorizeIngredient } from './categorize.js';
import { markupToText, numberedSteps, servingsFrom } from './markup-text.js';
import { safeRequest } from '../../utils/http.js';
import { createGuardedLookup } from '../../utils/ssrf.js';
import { MAX_NUTRIENT } from '../health-fields.js';
// Opt-in RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK: eine Stelle fuer beide Adapter
// und die Route, damit der Schalter in der Fehlermeldung derselbe ist wie hier.
import { isPrivateNetworkAllowed, isPrivateNetworkRefusal } from './private-network.js';
import { probeFailure, ProviderResponseError } from './failure.js';

const REQUEST_TIMEOUT_MS = 8000;
const PAGE_SIZE = 50;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 20 * 1024 * 1024;

/**
 * Request-Optionen inkl. Timeout und (sofern kein Opt-in gesetzt) dem
 * Anti-Rebinding-Lookup aus ssrf.js - gemeinsam für #request/testConnection/
 * fetchThumbnail, damit keine der drei Stellen den Guard vergisst.
 */
function guardedRequestOptions(headers) {
  const opts = { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
  if (!isPrivateNetworkAllowed()) opts.lookup = createGuardedLookup();
  return opts;
}

/**
 * Liest safeRequest()s Body-Stream größenbegrenzt in einen Buffer (Idiom aus
 * document-storage.js#readResponseBuffer) - global fetch()s eingebautes
 * res.json()/res.arrayBuffer() gibt es hier nicht, safeRequest liefert
 * stattdessen eine rohe Readable von Buffers.
 */
async function drainBody(res, maxBytes, tooLargeMessage) {
  const chunks = [];
  let total = 0;
  for await (const value of res.body) {
    const chunk = Buffer.from(value);
    total += chunk.byteLength;
    if (total > maxBytes) {
      res.body.destroy();
      throw new ProviderResponseError(tooLargeMessage);
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function readJson(res) {
  const buffer = await drainBody(res, MAX_RESPONSE_BYTES, 'Mealie response exceeds the 10 MB limit.');
  return JSON.parse(buffer.toString('utf8'));
}

function formatQuantity(quantity, unit) {
  // Bewusst falsy-Check: Mealies eigene API defaultet quantity auf 0, wenn keine
  // Menge gesetzt ist (OpenAPI-Schema: "default": 0) - 0 ist dort also Mealies
  // eigenes Signal für "keine Menge", nicht ein echter Zutatenwert (niemand
  // schreibt "0 Tassen Mehl" in ein Rezept). quantity == null würde bei den
  // meisten mengenlosen Zutaten fälschlich eine "0" voranstellen.
  if (!quantity) return null;
  const amount = Number.isInteger(quantity) ? String(quantity) : String(Math.round(quantity * 100) / 100);
  if (!unit) return amount;
  const label = (unit.useAbbreviation && unit.abbreviation) || unit.name;
  return label ? `${amount} ${label}` : amount;
}

/**
 * Mealies recipeIngredient-Objekt (quantity/unit/food getrennt) auf das flache
 * name/quantity/category-Schema von recipe_ingredients abbilden. Ohne verknüpftes
 * food (freie Texteingabe in Mealie) übernimmt display/originalText die komplette
 * Zeile als Name, Menge bleibt leer - sie steckt dann schon im Text. Zeigt die
 * Zutat auf ein anderes Rezept (food null, referencedRecipe gesetzt), hielte
 * display nur Menge und Einheit ("500 Gramm"); der Name kommt dann aus dem
 * Rezept (#2823). Die Notiz der Zeile ("red, small") steht in Klammern hinter
 * dem Namen, damit sie im Rezept und auf der Einkaufsliste ankommt (#2875);
 * eine Freitextzeile traegt sie schon in display. Nur intern gebraucht
 * (innerhalb getRecipe()), kein anderes Modul importiert diese Funktion.
 */
function flattenIngredient(ing) {
  const foodName = ing.food?.name?.trim();
  const linkedName = foodName || ing.referencedRecipe?.name?.trim();
  const note = typeof ing.note === 'string' ? ing.note.trim() : '';
  const name = linkedName
    ? (note ? `${linkedName} (${note})` : linkedName)
    : (ing.display || ing.originalText || '').trim() || '?';
  const quantity = linkedName ? formatQuantity(ing.quantity, ing.unit) : null;
  const label = ing.food?.label?.name?.trim();
  const category = categorizeIngredient({ labelName: label, foodName: linkedName });
  // Die Gruppe nennt Mealie nur an ihrer ersten Zutat (#2822); so bleibt es auch hier.
  const groupTitle = typeof ing.title === 'string' ? ing.title.trim() : '';
  // `label` geht mit: ob es eine Kategorie des Haushalts nennt, entscheidet der Sync.
  return { name, quantity, category, ...(label && { label }), ...(groupTitle && { groupTitle }) };
}

/**
 * Mealies Naehrwerte je Portion auf die acht eigenen (#1329). Mealie schickt sie
 * als Text ohne Einheit: Energie in kcal, Natrium in mg, alles andere in g. Die
 * Angabe gilt schon fuer EINE Portion, durch recipeServings wird nicht geteilt.
 * Was keine blosse Zahl ist, wird nicht gedeutet, sondern bleibt leer (NULL ist
 * nicht 0). Cholesterin, Transfette und ungesaettigte Fette haben hier keinen
 * Platz (docs/DECISIONS.md Abschnitt 8).
 *
 * `null` heisst: die Quelle sagt gar nichts ueber Naehrwerte. Der Sync laesst
 * dann den letzten bekannten Stand stehen.
 * @param {unknown} nutrition
 */
function nutritionFrom(nutrition) {
  if (!nutrition || typeof nutrition !== 'object' || Array.isArray(nutrition)) return null;
  const given = /** @type {Record<string, unknown>} */ (nutrition);
  const amount = (/** @type {string} */ field, factor = 1) => {
    const text = ['string', 'number'].includes(typeof given[field]) ? String(given[field]).trim() : '';
    if (!/^\d+(\.\d+)?$/.test(text)) return null;
    const value = Number(text) * factor;
    return value <= MAX_NUTRIENT ? value : null;
  };
  // Salz = Natrium x 2,5 (Verordnung (EU) Nr. 1169/2011, Anhang I), auf zwei Stellen wie auf der Packung.
  const salt = amount('sodiumContent', 2.5 / 1000);
  return {
    energy_kcal: amount('calories'),
    fat_g: amount('fatContent'),
    saturated_fat_g: amount('saturatedFatContent'),
    carbs_g: amount('carbohydrateContent'),
    sugar_g: amount('sugarContent'),
    protein_g: amount('proteinContent'),
    salt_g: salt === null ? null : Math.round(salt * 100) / 100,
    fiber_g: amount('fiberContent'),
  };
}

export class MealieAdapter {
  constructor(account) {
    this.provider = 'mealie';
    // Stand der Abbildung getRecipe() -> recipes. Hochzaehlen, wenn getRecipe()
    // ein Feld neu oder anders spiegelt: der Sync haengt die Zahl an
    // provider_updated_at und holt so jedes schon gespiegelte Rezept einmal neu,
    // auch wenn es sich bei Mealie nicht geaendert hat (recipe-provider-sync.js,
    // syncStamp). 2 = Zubereitungsschritte in notes (#2363), 3 = Schritte als
    // Klartext statt Markdown/HTML und Portionen aus recipeServings (#2558),
    // 4 = Abschnitt und Schrittueberschrift in notes, Name eines verknuepften
    // Rezepts, Zutatennotiz in Klammern (#2822, #2823, #2875), 5 = Schritte
    // in preparation statt in notes (#1751), 6 = Label gegen die
    // Einkaufskategorien des Haushalts (#3790), 7 = Naehrwerte je Portion (#1329),
    // 8 = Gruppenueberschriften der Zutaten (#2822),
    // 9 = wiederholte Gruppenueberschriften auf Folgezutaten weglassen (#4004).
    this.mirrorFormat = 9;
    // getRecipe() liefert je Zutat `label`; der Sync holt ein Rezept dann auch
    // neu, wenn sich die Einkaufskategorien aendern.
    this.matchesLabels = true;
    this.base = String(account.base_url || '').replace(/\/+$/, '');
    this.token = account.api_token;
    // `base_url` muss vom Server aus erreichbar sein (z. B. ein Docker-internes
    // Compose-Hostname) und ist deshalb oft für den Browser des Nutzers
    // blackholed. `external_url` ist die optionale, von außen erreichbare
    // Adresse fürs "In Mealie öffnen"-Link - fehlt sie, ist base_url auch von
    // außen erreichbar und dient als Fallback.
    this.linkBase = String(account.external_url || account.base_url || '').replace(/\/+$/, '');
  }

  headers(extra = {}) {
    return { Authorization: `Bearer ${this.token}`, Accept: 'application/json', ...extra };
  }

  async #request(path, opts = {}) {
    const reqOpts = { ...opts, ...guardedRequestOptions(this.headers(opts.headers)) };
    const res = await safeRequest(`${this.base}${path}`, reqOpts);
    if (!res.ok) {
      const err = new Error(`Mealie request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return res;
  }

  // GET /api/users/self validiert den Token und liefert gleich den groupSlug,
  // den recipeUrl() für den "In Mealie öffnen"-Link auf jedem Rezept braucht.
  async testConnection() {
    try {
      const res = await safeRequest(`${this.base}/api/users/self`, guardedRequestOptions(this.headers()));
      if (!res.ok) return { ok: false, status: res.status };
      const user = await readJson(res);
      return { ok: true, status: res.status, linkContext: { groupSlug: user.groupSlug || null } };
    } catch (err) {
      // Phase 0 section H: the result goes to the browser as it is, so it
      // carries the class (probeFailure), never the network's text. The
      // lookup hook's refusal is our own sentence and stays: the route reads
      // it to name the private-network switch.
      const error = isPrivateNetworkRefusal(err?.message) ? err.message : 'The recipe provider could not be reached.';
      return { ok: false, status: 0, error, ...probeFailure(err) };
    }
  }

  // Zusammenfassungen aller Rezepte (ohne Zutaten - die liefert erst getRecipe()
  // pro Rezept; die Mealie-Listenroute gibt bewusst nur Summaries zurück).
  // summary.id ist Mealies stabile UUID (Upsert-Key, überlebt Umbenennungen),
  // summary.slug wird als `ref` für den Detail-Abruf gebraucht.
  async listRecipeSummaries() {
    const summaries = [];
    let page = 1;
    let totalPages = 1;
    do {
      const res = await this.#request(`/api/recipes?page=${page}&perPage=${PAGE_SIZE}`);
      const body = await readJson(res);
      for (const item of body.items || []) {
        summaries.push({ id: item.id, ref: item.slug, updatedAt: item.updatedAt });
      }
      totalPages = body.total_pages || 1;
      page += 1;
    } while (page <= totalPages);
    return summaries;
  }

  async getRecipe(ref) {
    const res = await this.#request(`/api/recipes/${encodeURIComponent(ref)}`);
    const detail = await readJson(res);
    let lastGroup = '';
    const ingredients = (detail.recipeIngredient || []).map((/** @type {any} */ ing) => {
      const flat = flattenIngredient(ing);
      const groupTitle = typeof flat.groupTitle === 'string' ? flat.groupTitle : '';
      if (!groupTitle) return flat;
      // Wie lastSection in numberedSteps() (markup-text.js) beendet ein leerer
      // Titel die Gruppe nicht. Anders als dort zaehlen auch Gross-/Klein-
      // schreibung und Leerzeichenfolgen nicht als neue Gruppe (#4004).
      const groupKey = groupTitle.replace(/\s+/g, ' ').toLowerCase();
      if (groupKey === lastGroup) {
        delete flat.groupTitle;
        return flat;
      }
      lastGroup = groupKey;
      return flat;
    });
    return {
      id: detail.id,
      updatedAt: detail.updatedAt,
      slug: detail.slug,
      title: detail.name,
      notes: markupToText(detail.description) || null,
      preparation: numberedSteps(detail.recipeInstructions),
      hasImage: Boolean(detail.image),
      // Mealie 1.x+: recipeServings (Zahl, 0 = keine Angabe). recipeYield ist
      // freier Text ("1 Laib") und bewusst KEINE Quelle fuer Portionen.
      servings: servingsFrom(detail.recipeServings),
      nutrition: nutritionFrom(detail.nutrition),
      ingredients,
    };
  }

  /**
   * The household's meal plan of a date range, both ends included (#1411). An
   * entry has a recipe, or a title and text of its own; `entryType` stays
   * Mealie's word (breakfast, lunch, dinner, side, snack, drink, dessert).
   * `wholeWeek`: planned for a week without a day (`endDate`, newer Mealie
   * versions). Mealie hands these over only on request; an older one ignores
   * the parameter and has none.
   * @param {string} from
   * @param {string} to
   */
  async listMealPlan(from, to) {
    const entries = [];
    let page = 1;
    let totalPages = 1;
    do {
      const query = new URLSearchParams({ start_date: from, end_date: to, page: String(page), perPage: String(PAGE_SIZE), include_week_entries: 'true' });
      const res = await this.#request(`/api/households/mealplans?${query}`);
      const body = await readJson(res);
      for (const item of body.items || []) {
        entries.push({
          date: item.date,
          entryType: item.entryType,
          title: item.title || '',
          text: item.text || '',
          recipeId: item.recipeId || null,
          recipeName: item.recipe?.name || '',
          wholeWeek: Boolean(item.endDate),
        });
      }
      totalPages = body.total_pages || 1;
      page += 1;
    } while (page <= totalPages);
    return entries;
  }

  recipeUrl(linkContext, { slug }) {
    if (!linkContext?.groupSlug) return null;
    return `${this.linkBase}/g/${encodeURIComponent(linkContext.groupSlug)}/r/${encodeURIComponent(slug)}`;
  }

  // Mealies eigenes Thumbnail (min-original.webp, eine kleinere Ableitung des
  // Originalbilds) - über `this.base` (server-erreichbar), NICHT `this.linkBase`:
  // dies ist ein Server-zu-Server-Abruf mit Bearer-Token, kein Browser-Link.
  // Der Token darf den Client nie erreichen (server/routes/recipes.js proxied
  // die Bytes), deshalb kann kein <img src> direkt auf Mealie zeigen - die
  // Medien-Route dort verlangt denselben Bearer-Token wie jeder andere Endpunkt.
  async fetchThumbnail({ id }) {
    const url = `${this.base}/api/media/recipes/${encodeURIComponent(id)}/images/min-original.webp`;
    const res = await safeRequest(url, guardedRequestOptions(this.headers({ Accept: 'image/*' })));
    if (!res.ok) {
      const err = new Error(`Mealie thumbnail request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const buffer = await drainBody(res, MAX_THUMBNAIL_BYTES, 'Mealie thumbnail exceeds the 20 MB limit.');
    return { buffer, mime: res.headers.get('content-type') || 'image/webp' };
  }
}
