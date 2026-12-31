/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { navModuleAccess } from '/permissions.ts';
import { mayWritePath } from '/utils/module-access.ts';
import { isModuleDisabled } from '/shell/modules.ts';

/**
 * Darf dieses Konto Rezepte schreiben? Regel 1 in utils/module-access.ts
 * (`/recipes` gehoert dem Scope-Modul `meals`). Als Funktion, damit jedes
 * Neuzeichnen neu fragt.
 *
 * WAS BEI `read` BLEIBT: Suche, Quellenfilter, die Zeile mit Bild, Herkunft,
 * Zutatenzahl und „Diese Woche geplant" - und der Tipp auf sie. Der fuehrt
 * hier schon immer in eine Leseansicht: den Aufklapper der Zeile bzw. die
 * Detailspalte. Was sonst nur im Formular stand (die Mahlzeiten, wenn alle
 * gelten, und die Einkaufskategorie je Zutat), steht bei `read` deshalb DORT -
 * einen eigenen Lese-Dialog gibt es nicht (Regel 9, zweiter Absatz).
 * WAS GEHT: Anlegen (FAB, Leerzustand), Bearbeiten, Duplizieren, Loeschen in
 * Zeile, Ueberlaufmenue und Detailkopf, „In den Essensplan" und die
 * Vorrats-Zuordnung. „AUF DIE EINKAUFSLISTE" FOLGT NICHT DIESEM RECHT: der
 * Server senkt den Pfad-Guard dafuer auf `meals: read` und verlangt
 * `shopping: write` (Regel 8, `mayTransferRecipeToShopping()`) - mit
 * `meals: read` und `shopping: write` bleibt der Knopf also stehen.
 *
 * KEIN WANDTABLETT: siehe readOnly() in meals.js.
 */
export function readOnly() {
  return !mayWritePath('/recipes');
}

/**
 * „In den Essensplan" legt eine Mahlzeit an (`POST /meals`). Dasselbe
 * Scope-Modul wie die Rezepte, gefragt wird trotzdem mit dem Pfad, den der
 * Knopf schreibt (Regel 1).
 */
export function mayPlanRecipe() {
  return mayWritePath('/meals');
}

/**
 * "Als gegessen erfassen" (#1327) schreibt in das Gesundheits-Tagebuch: gefragt
 * wird mit dessen Pfad (Regel 1), und ein abgeschaltetes Modul zaehlt nicht.
 */
export function mayLogRecipe() {
  return !isModuleDisabled('health') && mayWritePath('/health/nutrition/entries/from-recipe');
}

/**
 * Die `data-action`s der Seite, die NICHT in die Kueche schreiben - eine
 * Positivliste wie in pantry.js: eine morgen ergaenzte Schreib-Aktion ist bei
 * `read` zu, bis sie hier ausdruecklich steht. `to-shopping` schreibt in den
 * Einkauf und traegt seinen eigenen Riegel (`transferRecipe`), `log-eaten` in
 * die Gesundheit (`logRecipe`).
 */
export const READ_SAFE_ACTIONS = new Set(['open-detail', 'to-shopping', 'log-eaten', 'toggle-usual-ingredient']);

/**
 * Darf dieses Konto eine Zutat als "meist zu Hause" markieren oder die Markierung
 * loesen? Die Markierung gehoert dem Haushalt (shopping_usual_ingredients), nicht
 * dem Rezept - derselbe Schreibweg wie im Einkauf
 * (public/pages/shopping/dialogs/usual-ingredients.ts): `shopping: write`, nicht
 * das Rezeptrecht. `toggle-usual-ingredient` steht deshalb in READ_SAFE_ACTIONS,
 * und dieser Helfer ist die zweite Linie im Handler (#3792).
 */
export function mayManageUsualIngredients() {
  return !isModuleDisabled('shopping') && mayWritePath('/shopping/usual-ingredients');
}

/* DIE BESTAETIGTE ZUORDNUNG ZU EINEM PRODUKT DES HAUSHALTS (#1314, #1448 Teil 4).
 *
 * Sie steht im Rezeptdetail, neben der Zutat, und nirgends sonst: eine eigene
 * Zuordnungsseite oeffnet niemand ein zweites Mal (#1314, Punkt 2). Yuvomi
 * schlaegt dabei NICHTS vor - auch dann nicht, wenn ein Produkt genauso
 * heisst. Ein geratener Treffer waere der gepflegte Katalog, eine Ableitung
 * nach der anderen (docs/DECISIONS.md Abschnitt 7).
 *
 * SIE GILT FUER DEN HAUSHALT. Gespeichert ist "diese Schreibweise meint dieses
 * Produkt": einmal bestaetigt, steht sie an jedem Rezept mit derselben
 * Schreibweise, und das Aufbrauchen einer Packung nimmt sie nicht mit. Die
 * Auswahl listet deshalb Produkte, nicht Chargen, und der Hinweis des Dialogs
 * sagt dazu, dass die Wahl ueberall gilt (im selben Satz der Uebersetzung,
 * damit jede Sprache ihren Abstand selbst setzt).
 *
 * UND DAS WORT ZAEHLT. Eine Zutat ohne Zuordnung heisst „nicht zugeordnet",
 * niemals „fehlt": Stufe 1 weiss nur, worauf der Haushalt gezeigt hat, und
 * nichts ueber den Bestand. Ein „fehlt" waere eine vollstaendige Auskunft auf
 * halber Datenlage - genau das, was der Abschnitt unter „What counts as undoing
 * it" nennt.
 */

/** 'none' | 'read' | 'write' - was dieses Konto mit dem Vorrat darf. */
export function pantryAccess() {
  if (isModuleDisabled('pantry')) return 'none';
  return navModuleAccess('pantry');
}

/**
 * Darf dieses Konto eine Zutat zuordnen? ZWEI RIEGEL, wie beim Transfer in den
 * Einkauf (Regel 8): `PUT /recipes/:id/ingredient-match` misst der Pfad-Guard
 * als `meals`, und die Route verlangt dazu `pantry: write`
 * (server/routes/recipes.js). Bis #1265 fragte die Oberflaeche nur den Vorrat -
 * mit `meals: read` und `pantry: write` standen Knopf und Dialog da, und das
 * Speichern endete im 403.
 *
 * @param {number|string} recipeId
 */
export function mayMatchIngredient(recipeId: number | string) {
  return pantryAccess() === 'write' && mayWritePath(`/recipes/${recipeId}/ingredient-match`);
}

/* AUS DEM VORRAT NEHMEN.
 *
 * Wer ein Rezept gekocht hat, zieht seine Zutaten in EINEM Schritt vom Vorrat
 * ab, statt jede Zeile einzeln herunterzuzaehlen. Abgezogen wird nur, was der
 * Haushalt zugeordnet hat (die Zuordnung oben) und was sich rechnen laesst:
 * „250 g" von „1 kg Mehl" ja, „1 EL" von „500 g Zucker" nein - die Regel steht
 * in server/services/pantry-take.js. Mit den gewaehlten Portionen, wie
 * „Auf die Einkaufsliste".
 *
 * REICHT DER BESTAND NICHT, steht die Zeile danach auf 0, und der Toast sagt,
 * welche (Warnung statt Erfolg) - ebenso, was sich nicht abbuchen liess.
 * Rueckgaengig legt genau das Abgezogene wieder dazu (POST /pantry/take/undo).
 */

/**
 * Darf dieses Konto abbuchen? ZWEI RIEGEL wie bei der Zuordnung
 * (mayMatchIngredient): der Pfad gehoert `meals`, die Route verlangt dazu
 * `pantry: write`.
 * @param {number|string} recipeId
 */
export function mayTakeFromPantry(recipeId: number | string) {
  return pantryAccess() === 'write' && mayWritePath(`/recipes/${recipeId}/take-from-pantry`);
}
