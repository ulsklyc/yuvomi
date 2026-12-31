/**
 * Der Weg aus einem Küchen-Tab auf die Einkaufsliste.
 *
 * Drei Tabs erzeugen Artikel in einer fremden Liste - Vorrat, Rezept, Mahlzeit -
 * und alle drei laufen durch dieselbe Abfolge: Gibt es überhaupt eine Liste?
 * Welche? Was ist passiert, und wie nehme ich es zurück? Jeder Tab hatte darauf
 * eine eigene Antwort:
 *
 *   - „Es gibt keine Einkaufsliste" existierte in VIER Ausprägungen - zwei
 *     Zeichenketten, zwei Töne (`warning` im Vorrat, `danger` in Rezepten und
 *     Mahlzeiten) und genau ein Ausweg, nämlich der des Vorrats. Rot behauptet
 *     dabei, etwas sei kaputt; eine noch nicht angelegte Liste ist aber keine
 *     Störung, sondern eine fehlende Voraussetzung. Und die Rezepte liehen sich
 *     dafür `meals.noShoppingLists` - ein Refactor im Essensplan hätte den Text
 *     der Rezepte stillschweigend mitgenommen (Audit 2026-07-30, P1-A).
 *   - Zurücknehmen konnte man nur im Vorrat. Die Begründung, die dort im Code
 *     steht, gilt für die anderen beiden genauso: es ist der Pfad, der etwas
 *     ERZEUGT, und er ist leicht versehentlich auszulösen. Das Rezept überträgt
 *     sogar mehr auf einmal - eine ganze Zutatenliste - in eine Liste, die der
 *     Nutzer gerade nicht ansieht (P1-B).
 *
 * Deshalb kapselt dieses Modul die PRÜFUNG und die ANTWORT, nicht nur den Text.
 * Ein geteilter Locale-Key allein hätte die Töne, die Ausgänge und das fehlende
 * Undo unberührt gelassen - genau die Teile, die auseinandergelaufen waren.
 *
 * Der Namensraum der Keys ist `kitchen.*`. Vorher gehörte der Text einem der
 * aufrufenden Module; jetzt gehört er der Gruppe, und alle drei nutzen ihn
 * gleichberechtigt.
 *
 * DIE ZIELLISTE GEHOERT EINEM FREMDEN MODUL (#1265). Zwei Antworten dieses
 * Bausteins schreiben selbst in den Einkauf, egal von welchem Tab aus: der
 * Ausweg „Neue Liste erstellen" (`POST /shopping`) und die Ruecknahme
 * (`POST /shopping/items/undo-transfer`). Beide fragen deshalb das
 * Einkaufs-Recht ueber `mayWritePath()` und entfallen ohne es - eine Ruecknahme,
 * die im 403 endet, ist schlechter als keine, und ein Ausweg auf eine Seite,
 * auf der man nichts anlegen darf, ist eine Sackgasse. Den Transfer SELBST
 * misst der Pfad-Guard je nach Weg verschieden (Vorrat als `shopping`,
 * Mahlzeit und Rezept als `meals`); seit #1290 verlangt die Route in jedem
 * Fall das Einkaufs-Recht. Der Transfer-Knopf fragt deshalb BEIDE Riegel
 * (`mayTransferMealToShopping()`, `mayTransferRecipeToShopping()`), und
 * dasselbe tut die Gegenrichtung im Einkauf (`mayImportMealPlan()`).
 * Vorrat und Einkauf untereinander brauchen je Richtung nur den Riegel des
 * Ziels (`mayTransferPantryToShopping()`, `mayTransferShoppingToPantry()`).
 * `resolveShoppingTarget()` prueft bewusst nichts:
 * es ist die Listenwahl, nicht der Riegel - der sitzt am Knopf und im Handler.
 *
 * `selectModal` kommt aus `components/`, obwohl diese Datei in `utils/` liegt.
 * Die Alternative wäre, die Listenauswahl beim Aufrufer zu lassen - dann kapselt
 * der Helfer wieder nur den Text, und die Vorprüfung stünde erneut dreimal da.
 * Ein Zyklus entsteht nicht: `components/modal/` importiert keinen Kuechen-Tab.
 */

import { t } from '/i18n.js';
import { api } from '/api.js';
import { selectModal } from '/components/modal/index.ts';
import { refreshKitchenBadges } from '/utils/kitchen-tabs.ts';
import { mayWritePath } from '/utils/module-access.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { peekModules } from '/shell/modules.ts';
import { peekNavigation } from '/shell/navigation.ts';

type MissingShoppingListOptions = { beforeLeave?: (() => void) | null };

type ShoppingListTarget = { id: number; name: string };

type TransferCounts = { added: number; updated?: number; skipped?: number; usual?: number; list: string };

/** An item whose amount the transfer raised (#2877). */
type RaisedItem = { id: number; before: string | null; after: string };

/** A checked item the transfer unchecked instead of adding one (#3968). */
type ReopenedItem = { id: number; before: string | null; after: string | null; purchase_id?: number };

type TransferAnnouncement = {
  message: string;
  addedIds?: number[];
  ingredientIds?: number[];
  updatedItems?: RaisedItem[];
  reopenedItems?: ReopenedItem[];
  onUndone?: (() => void | Promise<void>) | null;
};

/**
 * Darf dieses Konto den AUSDRUECKLICHEN Transfer einer Mahlzeit bzw. eines
 * Rezepts in den Einkauf ausloesen (#1290)?
 *
 * ZWEI RIEGEL, UND BEIDE MUESSEN AUFGEHEN. Der Pfad-Guard in server/index.js
 * misst den Aufruf am Pfad - `/meals/...` und `/recipes/...` gehoeren beide
 * dem Scope-Modul `meals` -, und die Route verlangt dazu das Schreibrecht auf
 * `shopping`. Wer nur nach dem Ziel fragt, zeigt (bei der Mahlzeit) einem
 * Mitglied mit `meals: read` einen Knopf, den der Pfad-Guard abweist; wer nur
 * nach der Seite fragt, war der Stand vor diesem Fix.
 *
 * Was der Pfad-Guard verlangt, beantwortet `mayWritePath()`: fuer die Mahlzeit
 * `meals: write` (die Route kippt `on_shopping_list` im Essensplan), fuer das
 * Rezept nur `meals: read` - die zweite Serverausnahme, entschieden am
 * 22.09.2026 (`READ_LEVEL_WRITES` in server/scopes.js, Regel 8 in
 * utils/module-access.ts). Die Funktionen hier bilden also nichts selbst ab.
 *
 * Je Quelle eine Funktion mit dem Pfad als LITERAL, statt eines Parameters:
 * `npm run test:module-write-access` liest jede Frage an `mayWritePath()` als
 * Text und gleicht sie mit dem Urteil des Servers ab - ein durchgereichter
 * Pfad waere fuer den Guard unsichtbar.
 *
 * @param mealId
 * @returns
 */
export function mayTransferMealToShopping(mealId: number | string): boolean {
  return mayWritePath(`/meals/${mealId}/to-shopping-list`) && mayWritePath('/shopping');
}

/**
 * @param recipeId
 * @returns
 */
export function mayTransferRecipeToShopping(recipeId: number | string): boolean {
  return mayWritePath(`/recipes/${recipeId}/to-shopping-list`) && mayWritePath('/shopping');
}

/**
 * Die Gegenrichtung: „Aus dem Essensplan uebernehmen" im Einkauf (#1290).
 * Der Pfad-Guard misst `shopping`, die Route verlangt dazu `meals` - schon fuer
 * die Vorschau, weil die den Schreibvorgang ankuendigt.
 *
 * @param listId
 * @returns
 */
export function mayImportMealPlan(listId: number | string): boolean {
  return mayWritePath(`/shopping/${listId}/import-meal-plan`) && mayWritePath('/meals');
}

/**
 * Vorrat -> Einkauf: der Warenkorb einer Vorratszeile und die Sammel-Pille
 * „Alles auf die Einkaufsliste" (#1265).
 *
 * EIN RIEGEL, NICHT ZWEI. Der Pfad-Guard misst `POST /shopping/:id/import-pantry`
 * als `shopping`; die Route fragt dazu `pantry: read`, weil sie die
 * Vorratszeilen liest (`mayReadModule()`). Das zweite Recht muss hier niemand
 * fragen: der Knopf steht nur auf der Vorratsseite, und wer die sieht, hat den
 * Vorrat mindestens zum Lesen. Mit `shopping: read` endeten beide Wege bis
 * hierher im 403.
 *
 * OHNE LISTEN-ID: beim Zeichnen steht das Ziel noch nicht fest (es wird erst
 * nach dem Tippen gewaehlt), und das Urteil haengt nur am Praefix. Der Pfad
 * steht trotzdem als Literal da, damit `npm run test:module-write-access` ihn
 * gegen den Server lesen kann.
 *
 * @returns
 */
export function mayTransferPantryToShopping(): boolean {
  return mayWritePath('/shopping/:listId/import-pantry');
}

/**
 * Einkauf -> Vorrat: „In den Vorrat" in der Sammel-Pille des Einkaufs (#1265).
 * Der Pfad-Guard misst `POST /pantry/import-shopping` als `pantry`; die
 * Einkaufsseite fragte bisher nur, ob das Modul abgeschaltet ist, und zeigte
 * den Weg deshalb auch bei `pantry: read`. `shopping: read` verlangt die Route
 * zusaetzlich (sie liest die abgehakten Artikel), und das hat jeder, der die
 * Einkaufsseite sieht - also auch hier ein Riegel.
 *
 * @returns
 */
export function mayTransferShoppingToPantry(): boolean {
  return mayWritePath('/pantry/import-shopping');
}

/**
 * Standzeit der Transfer-Toasts.
 *
 * 5s statt der 3s des Defaults, weil diese Toasts eine Aktion tragen: der
 * Nutzer muss den Satz lesen UND sich entscheiden können. Der Vorrat stand
 * schon auf 5s, die anderen beiden auf dem Default - ein Undo-Fenster, das je
 * nach Tab unterschiedlich lang offen steht, ist keine verlässliche Zusage.
 */
export const TRANSFER_TOAST_MS = 5000;

/**
 * Fuehrt der Ausweg irgendwohin? Der Einkaufs-Tab muss erreichbar sein UND
 * dieser Nutzer muss dort eine Liste anlegen duerfen (`POST /shopping`) - mit
 * `shopping: read` landete er auf einer Seite, deren Anlegeweg ausgeblendet ist.
 */
function shoppingReachable() {
  return !peekModules()?.isModuleDisabled('shopping') && mayWritePath('/shopping');
}

/**
 * Die eine Antwort auf „es gibt noch keine Einkaufsliste".
 *
 * Ton `warning`, nicht `danger`: eine fehlende Voraussetzung, keine Störung.
 *
 * Der Ausweg ist ein Knopf, kein Satz. Der Vorrat nannte den Zielort im Text
 * („Lege im Tab Einkaufen eine an."), was zwei Nachteile hat: er benennt einen
 * Tab-Namen ein zweites Mal, und er lässt den Nutzer den Weg selbst gehen,
 * obwohl die Tab-Leiste direkt darüber steht. Ist das Einkaufsmodul
 * abgeschaltet, entfällt der Knopf - ein Ausweg, der ins Leere führt, ist
 * schlechter als keiner.
 *
 * @param [opts]
 * @param [opts.beforeLeave]  Läuft vor dem Wechsel; die Aufrufstelle
 *                                       räumt damit auf, was den Wechsel sonst
 *                                       blockiert (ein offenes Modal etwa).
 * @returns
 */
export function missingShoppingListAnswer({ beforeLeave }: MissingShoppingListOptions = {}): { message: string; action: { label: string; onClick: () => void } | null } {
  return {
    message: t('kitchen.noShoppingLists'),
    action: shoppingReachable()
      ? {
          label: t('kitchen.createShoppingList'),
          onClick: () => {
            beforeLeave?.();
            peekNavigation()?.navigate('/shopping');
          },
        }
      : null,
  };
}

/**
 * Bestimmt die Ziel-Liste eines Transfers - oder beantwortet, warum es keine gibt.
 *
 * Eine Liste → keine Rückfrage. Mehrere → einmal fragen. Keine → die geteilte
 * Antwort samt Ausweg.
 *
 * @param lists
 * @param [opts]  wie `missingShoppingListAnswer`
 * @returns  `null` heißt: nicht
 *          weitermachen. Die Aufrufstelle hat dann nichts mehr zu melden - die
 *          Antwort steht schon auf dem Bildschirm oder der Nutzer hat abgebrochen.
 */
export async function resolveShoppingTarget(lists: ShoppingListTarget[], opts?: MissingShoppingListOptions): Promise<ShoppingListTarget | null> {
  const available = Array.isArray(lists) ? lists : [];

  if (!available.length) {
    const { message, action } = missingShoppingListAnswer(opts);
    showToast(message, 'warning', TRANSFER_TOAST_MS, action);
    return null;
  }

  if (available.length === 1) {
    return { id: available[0].id, name: available[0].name };
  }

  const chosen = await selectModal(
    t('common.toShoppingListWhich'),
    available.map((list) => ({ value: String(list.id), label: list.name })),
  );
  if (chosen === null || chosen === undefined) return null;

  const id = Number(chosen);
  return { id, name: available.find((list) => list.id === id)?.name ?? '' };
}

/**
 * Hängt die geteilte Antwort inline in eine Fläche, auf der ein Toast danebenläge.
 *
 * Gebraucht vom Mahlzeiten-Modal: dort saß der Zustand als deaktiviertes
 * `<option>` in einem Auswahlfeld neben einem Knopf, der nichts tat. Ein
 * Bedienelement, das den Grund seiner Nutzlosigkeit in sich trägt, ist die
 * schlechteste der vier Formen - es sieht bedienbar aus.
 *
 * @param target
 * @param [opts]  wie `missingShoppingListAnswer`
 */
export function mountMissingShoppingList(target: HTMLElement | null, opts?: MissingShoppingListOptions): HTMLElement | null {
  if (!target) return null;
  const { message, action } = missingShoppingListAnswer(opts);

  const hint = document.createElement('p');
  hint.className = 'shopping-transfer__hint';
  hint.textContent = message;
  target.replaceChildren(hint);

  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--secondary shopping-transfer__btn';
    btn.textContent = action.label;
    btn.addEventListener('click', action.onClick);
    target.appendChild(btn);
  }
  return target;
}

/**
 * Der Satz eines Transfers: was neu auf der Liste steht, und - wenn etwas
 * schon darauf stand - wie viel (R23, D2: "5 Zutaten auf REWE übernommen.
 * 2 standen schon darauf."). Zwei vollständige Sätze, mit Leerzeichen
 * verbunden: ein Key mit beiden Zahlen muesste zwei Plurale in einem String
 * beugen, was Intl.PluralRules nicht kann (vorher so im Vorrat, jetzt fuer
 * alle Wege der Kueche).
 *
 * @param successKey  Erfolgssatz des Moduls mit `count` und `list`
 * @param counts
 */
export function transferMessage(successKey: string, { added, updated = 0, skipped = 0, usual = 0, list }: TransferCounts): string {
  return [
    added > 0 || !updated ? t(successKey, { count: added, list }) : '',
    updated > 0 ? t('kitchen.transferUpdated', { number: updated }) : '',
    skipped > 0 ? t('kitchen.transferSkipped', { count: skipped }) : '',
    usual > 0 ? t('kitchen.transferUsualSkipped', { count: usual }) : '',
  ].filter(Boolean).join(' ');
}

/** Why a transfer put nothing on the list: it is there already, or usually at home (#3792). */
export function nothingTransferredMessage({ skipped = 0, usual = 0 }: { skipped?: number; usual?: number }): string {
  if (!usual) return t('kitchen.transferAllPresent');
  if (!skipped) return t('kitchen.transferAllUsual');
  return `${t('kitchen.transferSkipped', { count: skipped })} ${t('kitchen.transferUsualSkipped', { count: usual })}`;
}

/**
 * Meldet einen gelungenen Transfer und bietet ihn zur Rücknahme an.
 *
 * Echtes Rücknehmen, kein verzögerter Commit: der Server überspringt Duplikate,
 * die Anzahl im Toast kennt also erst er. Ein verzögerter Commit müsste sie
 * vorher versprechen. Stattdessen liefert der Server die erzeugten IDs, und das
 * Undo löscht genau diese - über `POST /shopping/items/undo-transfer`, das die
 * Rücknahme in EINE Transaktion legt und beim Mahlzeit-Pfad zusätzlich das
 * `on_shopping_list`-Flag der Zutaten zurücksetzt.
 *
 * Ohne IDs (ältere Serverantwort) erscheint der Toast bewusst OHNE Aktion,
 * statt einen Knopf zu zeigen, der nichts zurücknehmen kann. Dasselbe ohne
 * Schreibrecht auf den Einkauf: der Transfer aus Mahlzeit oder Rezept gelingt
 * dann trotzdem (der Server urteilt ihn als `meals`), die Rücknahme ist aber
 * ein Einkaufs-Pfad und endete im 403 (#1265).
 *
 * `refreshKitchenBadges()` läuft hier statt an den drei Aufrufstellen: die Zahl
 * des Einkaufs-Tabs ändert sich in beide Richtungen, und beide Male genau hier.
 *
 * @param opts
 * @param opts.message     Aufgelöster Erfolgstext des Moduls.
 * @param [opts.addedIds]  `added_ids` aus der Transfer-Antwort.
 * @param [opts.ingredientIds]  `ingredient_ids` (nur Essensplan-Wege).
 * @param [opts.reopenedItems]  `reopened_items` (nur Essensplan-Wege).
 * @param [opts.onUndone]  Läuft nach erfolgreicher Rücknahme; die
 *                                    Aufrufstelle zeichnet damit ihre eigene
 *                                    Ansicht neu (der Essensplan etwa zeigt die
 *                                    Zutaten wieder als offen).
 */
export function announceTransfer({ message, addedIds = [], ingredientIds = [], updatedItems = [], reopenedItems = [], onUndone }: TransferAnnouncement = {} as TransferAnnouncement): void {
  refreshKitchenBadges();

  const ids = Array.isArray(addedIds) ? addedIds.filter((id) => Number.isFinite(Number(id))) : [];
  // Die Zutaten, die der Transfer markiert hat - auch die uebersprungenen
  // (R23, D2; server/services/kitchen-handover.js). Ohne sie bliebe nach dem
  // Rueckgaengig eine Zutat als "schon auf der Liste" stehen, deren Artikel
  // von vornherein ein anderer war.
  const ingredient_ids = Array.isArray(ingredientIds) ? ingredientIds.filter((id) => Number.isFinite(Number(id))) : [];
  const canUndo = mayWritePath('/shopping/items/undo-transfer');
  const undo = canUndo && (ids.length || updatedItems.length || reopenedItems.length)
    ? async () => {
        try {
          await api.post('/shopping/items/undo-transfer', {
            ids,
            ...(ingredient_ids.length ? { ingredient_ids } : {}),
            ...(updatedItems.length ? { updated_items: updatedItems } : {}),
            ...(reopenedItems.length ? { reopened_items: reopenedItems } : {}),
          });
          refreshKitchenBadges();
          await onUndone?.();
          // Zählfrei: die Anzahl stand eine Sekunde vorher im Toast, den der
          // Nutzer gerade angetippt hat. Ein zweiter Zähler wäre ein Key mit
          // _one/_few/_two-Kategorien über 23 Locales - für eine Bestätigung,
          // die nichts Neues sagt.
          showToast(t(ids.length || reopenedItems.length ? 'kitchen.transferUndone' : 'kitchen.transferAmountsUndone'), 'info');
        } catch (err) {
          showToast(errorSentence(err), 'danger');
        }
      }
    : null;

  showToast(message, 'success', TRANSFER_TOAST_MS, undo);
}
