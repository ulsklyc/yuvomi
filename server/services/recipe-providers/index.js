/**
 * Modul: Recipe-Provider Adapter Factory
 * Zweck: Löst eine konfigurierte recipe_provider_accounts-Zeile auf ihre
 *        konkrete Adapter-Instanz auf. Jeder Adapter implementiert dasselbe
 *        Interface, damit recipe-provider-sync.js/recipe-providers.js keinen
 *        einzigen Provider-spezifischen Codepfad brauchen:
 *
 *          constructor(account)                  account-Zeile: { base_url, external_url, api_token, ... }
 *          async testConnection()                -> { ok, status, error?, reason?, params?, linkContext? }
 *                                                     reason/params: der Fall eines Wurfs (#1909,
 *                                                     ./failure.js#probeFailure)
 *          async listRecipeSummaries()            -> Array<{ id, ref, updatedAt }>
 *                                                     id  = stabiler Provider-Schlüssel (Upsert-Key,
 *                                                           überlebt Umbenennungen)
 *                                                     ref = Schlüssel für den Detail-Abruf via getRecipe()
 *          async getRecipe(ref)                   -> { id, updatedAt, slug, title, notes, preparation, hasImage, servings, nutrition?,
 *                                                       ingredients: [{ name, quantity, category, label?, groupTitle? }] }
 *                                                     slug: opak, adapterdefiniert, wird in
 *                                                     recipes.provider_slug persistiert, damit
 *                                                     recipeUrl()/fetchThumbnail() ohne erneuten
 *                                                     Detail-Abruf rekonstruieren können
 *                                                     notes, preparation: Klartext (./markup-text.js), servings:
 *                                                     ganze Zahl 1-99 oder null
 *                                                     nutrition: alle NUTRIENT_KEYS je Portion, Zahl oder
 *                                                     null (leert); fehlt das Ganze oder ist es null,
 *                                                     bleibt der letzte bekannte Stand (#1329)
 *                                                     groupTitle: die Gruppe, die mit dieser Zutat
 *                                                     beginnt (#2822)
 *          recipeUrl(linkContext, { id, slug })   -> string | null   (Deep-Link zum Quell-Rezept)
 *          async fetchThumbnail({ id, slug })     -> { buffer: Buffer, mime: string }
 *          async listMealPlan(from, to) (optional) -> Array<{ date, entryType, title, text, recipeId, recipeName, wholeWeek }>
 *                                                     der Essensplan des Zeitraums (#1411); nur Mealie,
 *                                                     services/meal-plan-import.ts
 *          mirrorFormat (optional, Zahl)          Stand der getRecipe()-Abbildung; hochzaehlen
 *                                                     holt Bestandsrezepte einmal neu (#2363,
 *                                                     recipe-provider-sync.js#syncStamp)
 *          matchesLabels (optional, boolean)      getRecipe() liefert je Zutat `label`; der Sync
 *                                                     gleicht es mit den Einkaufskategorien ab (#3790)
 *
 *        `recipeUrl`/`fetchThumbnail` nehmen ein { id, slug }-Objekt statt zweier
 *        positionaler Argumente an, weil jeder Adapter sich das Feld greift, das
 *        er tatsächlich braucht: Mealies Link braucht slug, Tandoors id; Mealies
 *        Thumbnail braucht id, Tandoors slug (der gespeicherte Bildpfad). Eine
 *        einzige positionale Konvention würde bei einem der beiden Adapter
 *        stillschweigend das falsche Feld übergeben.
 * Dependencies: ./mealie.js, ./tandoor.js
 */
import { MealieAdapter } from './mealie.js';
import { TandoorAdapter } from './tandoor.js';

const ADAPTERS = {
  mealie: MealieAdapter,
  tandoor: TandoorAdapter,
};

export const SUPPORTED_PROVIDERS = Object.keys(ADAPTERS);

function defaultAdapterFactory(account) {
  if (!account?.provider) throw new Error('getAdapter: account.provider is required');
  // Only the table's own keys: `provider` comes from a request body, and a name
  // the plain object inherits (`constructor`, `toString`, `__proto__`) is no
  // adapter, whatever check stands before this one (#2810).
  const Adapter = Object.hasOwn(ADAPTERS, account.provider) ? ADAPTERS[account.provider] : null;
  if (!Adapter) throw new Error(`Unknown recipe provider: "${account.provider}". Supported: ${SUPPORTED_PROVIDERS.join(', ')}`);
  return new Adapter(account);
}

let adapterFactory = defaultAdapterFactory;

/** Test-Hook: injiziert einen Fake-Adapter statt echter HTTP-Requests. */
export function _setAdapterFactory(fn) {
  adapterFactory = fn || defaultAdapterFactory;
}

export function getAdapter(account) {
  return adapterFactory(account);
}
