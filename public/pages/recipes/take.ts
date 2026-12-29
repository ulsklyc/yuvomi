/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { api } from '/api.js';
import { getLocale, t } from '/i18n.js';
import { refreshKitchenBadges } from '/utils/kitchen-tabs.ts';
import { scaledIngredients } from '/utils/scale-quantity.ts';
import { mayWritePath } from '/utils/module-access.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { DOSE_RETRY_WINDOW_MS, randomIdempotencyKey, doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { mayTakeFromPantry } from './access.ts';
import { chosenFactor, recipesMod } from './state.ts';
import { refreshPantryStock } from './stock-refresh.ts';
import { reportError } from './errors.ts';
import { showChangedRecipe } from './transfer.ts';
import type { PantrySkipped, PantryTaken, Recipe, RecipeIngredient, TakeAttempt } from './types.ts';

/**
 * Namen als Aufzaehlung der Oberflaechensprache („Mehl, Eier und Milch").
 */
function listOfNames(names: string[]) {
  const unique = [...new Set(names)];
  try {
    return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(unique);
  } catch {
    return unique.join(', ');
  }
}

/**
 * Was der Toast nach dem Abbuchen sagt - und ob er warnen muss.
 */
function takeFromPantryMessage({ taken = [], skipped = [] }: { taken?: PantryTaken[]; skipped?: PantrySkipped[] }) {
  const done = taken.filter((entry) => entry.quantity_taken > 0 && !entry.short);
  const short = taken.filter((entry) => entry.short);
  // „Nicht zugeordnet" ist der Normalfall (pantryMatchEl) und braucht kein
  // Wort; genannt wird nur, was zugeordnet ist und trotzdem stehen blieb.
  const unclear = skipped.filter((entry) => entry.reason !== 'not_matched');
  const parts: string[] = [];
  if (done.length) parts.push(t('recipes.takeFromPantryDone', { items: listOfNames(done.map((e) => e.pantry_product_name)) }));
  if (short.length) parts.push(t('recipes.takeFromPantryShort', { items: listOfNames(short.map((e) => e.pantry_product_name)) }));
  if (unclear.length) parts.push(t('recipes.takeFromPantrySkipped', { items: listOfNames(unclear.map((e) => e.name)) }));
  if (!done.length && !short.length) parts.unshift(t('recipes.takeFromPantryNone'));
  return { message: parts.join(' '), warn: short.length > 0 || unclear.length > 0 };
}

/**
 * Der offene Versuch je Rezept (#3288, die Regel der Einzelabbuchung in
 * pantry.js, #1891): geht die Antwort verloren, weiss der Browser nicht, ob
 * abgebucht wurde. Der naechste Tipp schickt dann DENSELBEN Idempotency-Key,
 * und der Server (server/middleware/idempotency.js) antwortet mit der ersten
 * Abbuchung, statt ein zweites Mal abzuziehen. Neu wird der Schluessel nach
 * bekanntem Ergebnis (Antwort oder klare Absage) und fuer andere Mengen: andere
 * Portionen sind eine andere Abbuchung. Und nur fuer eine Weile
 * (DOSE_RETRY_WINDOW_MS, wie bei einer Dosis): wer spaeter tippt - das Tablet
 * in der Kueche am naechsten Tag -, kocht neu und wiederholt nichts. Das
 * Fenster beginnt beim LETZTEN offenen Ausgang, nicht beim Absenden (wie
 * `failedAt` in createDoseAttempts()): eine Abbuchung, die drei Minuten haengt
 * und dann abreisst, ist beim sofortigen naechsten Tipp noch dieselbe.
 */
const takeAttempts = new Map<number, TakeAttempt>();

export async function takeRecipeFromPantry(recipe: Recipe, btn: HTMLButtonElement | null) {
  // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.ts).
  if (!mayTakeFromPantry(recipe.id)) return;
  if (btn) btn.disabled = true;
  const owner = recipesMod._container;
  // Der Versuch DIESES Aufrufs. Antworten raeumen nur ihn ab: laufen zwei
  // Abbuchungen desselben Rezepts mit verschiedenen Mengen gleichzeitig, darf
  // die Absage der ersten nicht den Schluessel der zweiten loeschen, die noch
  // offen enden kann.
  let attempt: TakeAttempt | undefined;
  try {
    // Die gewaehlten Portionen gehen mit, samt der Zeile je Menge - wie bei
    // transferRecipe(), und aus demselben Grund (409 statt falscher Zutat).
    const factor = chosenFactor(recipe);
    const body: { quantities?: (string | null)[]; ingredientIds?: Array<number | undefined> } = {};
    if (factor !== 1) {
      // Was der Skalierer nicht umrechnen konnte („½ l", „1,000 g", „eine
      // Prise"), bleibt bei ihm unveraendert stehen. Als Menge hinausgeschickt
      // zoege der Server die UNGESKALIERTE Zahl ab - bei doppelten Portionen
      // einen halben statt einen Liter. Solche Zutaten gehen als null hinaus,
      // der Server ueberspringt sie (`no_amount`): nichts wird geraten.
      const scaled = scaledIngredients(recipe.ingredients, factor);
      body.quantities = scaled.map((ing: RecipeIngredient, i: number) => (
        ing.quantity && ing.quantity !== (recipe.ingredients![i]?.quantity ?? null) ? ing.quantity : null));
      body.ingredientIds = recipe.ingredients!.map((ing) => ing.id);
    }
    // Dieselbe Abbuchung heisst: derselbe Rumpf UND dieselben Zutaten. Bei
    // Faktor 1 ist der Rumpf immer `{}`, auch nachdem das Rezept bearbeitet
    // wurde - der Server saehe dann denselben Fingerabdruck und spielte die
    // alte Antwort zurueck, statt die neuen Mengen abzuziehen.
    const sameRequest = JSON.stringify([body, (recipe.ingredients ?? []).map((ing) => [ing.id, ing.quantity])]);
    attempt = takeAttempts.get(recipe.id);
    if (!attempt || attempt.body !== sameRequest
      || (attempt.failedAt !== null && Date.now() - attempt.failedAt > DOSE_RETRY_WINDOW_MS)) {
      attempt = { key: randomIdempotencyKey(), body: sameRequest, failedAt: null };
      takeAttempts.set(recipe.id, attempt);
    }
    attempt.failedAt = null; // laeuft wieder
    /** @type {any} */
    const res = await api.post(`/recipes/${recipe.id}/take-from-pantry`, body, { headers: { 'Idempotency-Key': attempt.key } });
    // Ein 200, dessen Rumpf unterwegs abriss, kommt aus apiFetch() als `null`:
    // abgebucht ist vielleicht, gelesen ist nichts. Das ist ein offener
    // Ausgang (Status 0), der Schluessel bleibt fuer den naechsten Tipp.
    if (!res?.data) throw Object.assign(new Error('The take answered without a readable receipt.'), { status: 0 });
    // Abgebucht und beantwortet: ein weiterer Tipp ist ein weiteres Kochen.
    if (takeAttempts.get(recipe.id) === attempt) takeAttempts.delete(recipe.id);
    const changes = res.data?.changes ?? [];
    const { message, warn } = takeFromPantryMessage(res.data ?? {});
    refreshKitchenBadges();
    if (changes.length) void refreshPantryStock(owner);

    const undo = changes.length && mayWritePath('/pantry/take/undo')
      ? async () => {
          try {
            await api.post('/pantry/take/undo', { changes });
            refreshKitchenBadges();
            // The message outlives a change of the kitchen tab: the page shown now, not the one of the take.
            void refreshPantryStock(recipesMod._container);
            showToast(t('recipes.takeFromPantryUndone'), 'info');
          } catch (err) {
            showToast(errorSentence(err), 'danger');
          }
        }
      : null;
    // Mit Hinweis laenger: wer liest, welche Zutaten fehlen, braucht mehr als
    // die fuenf Sekunden einer Quittung.
    showToast(message, warn ? 'warning' : (changes.length ? 'success' : 'info'), warn ? 10000 : 5000, undo);
  } catch (err: any) {
    // Nur ein offener Ausgang (Netz, 5xx, 408/429, „laeuft noch") haelt den
    // Schluessel; jede andere Absage hat nichts gebucht.
    if (attempt && takeAttempts.get(recipe.id) === attempt) {
      if (outcomeUnknown(err)) attempt.failedAt = Date.now();
      else takeAttempts.delete(recipe.id);
    }
    reportError(err, { owner, recipeId: recipe.id });
    if (err?.data?.reason === 'recipes_ingredients_changed') showChangedRecipe(err.data.recipe, owner);
  } finally {
    if (btn) btn.disabled = false;
  }
}
