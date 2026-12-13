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
import { markupToText, servingsFrom } from './markup-text.js';
import { safeRequest } from '../../utils/http.js';
import { createGuardedLookup } from '../../utils/ssrf.js';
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
  const category = categorizeIngredient({ labelName: ing.food?.label?.name, foodName: linkedName });
  return { name, quantity, category };
}

/**
 * Beschreibung und Zubereitungsschritte zu einem `notes`-Text (#2363).
 * Yuvomi-Rezepte haben kein Schrittfeld; `notes` ist Klartext und wird im
 * Frontend per textContent mit white-space: pre-wrap gezeigt - Markdown (etwa
 * fette Titel) bliebe dort als Sternchen stehen, HTML als Tag (#2558). Deshalb
 * laeuft jeder Text durch markupToText(), dann: Beschreibung, eine Leerzeile,
 * je Schritt "N. Ueberschrift: Text". Mealie trennt die Abschnittsueberschrift
 * (`title`) von der Schrittueberschrift (`summary`, #2822): der Abschnitt steht
 * als eigene Zeile vor seinem Schritt, die Nummern laufen ueber Abschnitte
 * weiter wie in Mealie, derselbe Abschnitt auf Folgeschritten steht nur einmal. Ein Schritt, der nur einen Abschnitt traegt, bleibt ein
 * nummerierter Schritt mit diesem Wort. Leerzeilen INNERHALB eines Schritts
 * fallen weg, damit die Nummern die einzige Gliederung bleiben. Leere Schritte
 * (auch einer, der nur ein Bild war) fallen raus und zählen nicht mit; nichts
 * von beidem ergibt null wie bisher.
 */
function composeNotes(description, instructions) {
  const lines = [];
  let number = 0;
  let lastSection = '';
  for (const step of Array.isArray(instructions) ? instructions : []) {
    const section = markupToText(step?.title).replace(/\s+/g, ' ');
    const summary = markupToText(step?.summary).replace(/\s+/g, ' ');
    const text = markupToText(step?.text).replace(/\n{2,}/g, '\n');
    const body = summary && text ? `${summary}: ${text}` : summary || text;
    if (!body && !section) continue;
    // Ein Abschnitt steht einmal, auch wenn Mealie ihn auf Folgeschritten wiederholt.
    if (body && section && section !== lastSection) lines.push(section);
    if (section) lastSection = section;
    number += 1;
    lines.push(`${number}. ${body || section}`);
  }
  const parts = [markupToText(description), lines.join('\n')].filter(Boolean);
  return parts.length ? parts.join('\n\n') : null;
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
    // Rezepts, Zutatennotiz in Klammern (#2822, #2823, #2875).
    this.mirrorFormat = 4;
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
    return {
      id: detail.id,
      updatedAt: detail.updatedAt,
      slug: detail.slug,
      title: detail.name,
      notes: composeNotes(detail.description, detail.recipeInstructions),
      hasImage: Boolean(detail.image),
      // Mealie 1.x+: recipeServings (Zahl, 0 = keine Angabe). recipeYield ist
      // freier Text ("1 Laib") und bewusst KEINE Quelle fuer Portionen.
      servings: servingsFrom(detail.recipeServings),
      ingredients: (detail.recipeIngredient || []).map(flattenIngredient),
    };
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
