/**
 * Modul: Rezepte (Recipes)
 * Zweck: Gespeicherte Rezepte verwalten und in den Essensplan uebernehmen
 */

import { api } from '/api.js';
import { t, getLocale, formatDateInput, parseDateInput, isDateInputValid, getNumberFormat } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc, REQUIRED_MARK, externalHref } from '/utils/html.js';
import { openModal as openSharedModal, closeModal as closeSharedModal, advancedSection, wireBlurValidation, reportFieldError, refocusAfterRender, captureModalContext, captureOpenContext, isModalContextCurrent, isOwnModalOpen } from '/components/modal.js';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.js';
import { renderKitchenTabsBar, mountKitchenSearchTrailing, refreshKitchenBadges } from '/utils/kitchen-tabs.js';
import { resolveShoppingTarget, announceTransfer, transferMessage, mayTransferRecipeToShopping } from '/utils/kitchen-transfer.js';
import { popoverMenuHtml, installPopoverMenus } from '/utils/popover-menu.js';
import { ingredientRowHTML } from '/utils/ingredient-row.js';
import { scheduleUndoableDelete } from '/utils/ux.js';
import { normalizeRecipeMealTypes, RECIPE_MEAL_TYPE_KEYS } from '/shared/recipe-meal-types.js';
import { mealPayloadFromRecipe } from '/utils/recipe-to-meal.js';
import { scaleQuantityText, scaledIngredients, servingsFactor } from '/utils/scale-quantity.js';
import { servingsStepperHtml, wireServingsSteppers, setServingsValue } from '/utils/servings-stepper.js';
import { todayKey } from '/shared/date.js';
import '/components/datepicker.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { mountEmptyState, mountLoadError, mountSearchEmpty } from '/utils/empty-state.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { mealTypeList, ensureMealTypeNames } from '/utils/meal-types.js';
import { recipeThumbEl, recipeHeroEl } from '/utils/recipe-thumb.js';
import { navModuleAccess } from '/permissions.js';
import { mountMasterDetail, splitViewDetailHtml, detailPaneHeaderEl, releaseAddressOnClose } from '/utils/master-detail.js';
import { openDetailView, closeDetailView, detailFooterEl, withPrimaryEdit } from '/components/detail-view.js';
import { mayWritePath } from '/utils/module-access.js';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.js';
import { showToast } from '/utils/toast-show.js';
import { ingredientMatchKey } from '/shared/ingredient-match-key.js';
import { pantryQuantityLabel } from '/shared/pantry-units.js';
import { locationLabel } from '/utils/pantry-locations.js';
import { randomIdempotencyKey, doseOutcomeUnknown as outcomeUnknown, DOSE_RETRY_WINDOW_MS } from '/utils/health-meds.js';

/** @type {any} */
let _container = null;
/** Laufende Nummer fuer die Label-IDs der Portionen-Stepper (Spalte + Blatt). */
let _stepperSeq = 0;
/**
 * Rezepte, deren Loeschen gerade im Ruecknahme-Fenster steht: sie stehen noch
 * in `state.recipes` (Rueckgaengig stellt sie zurueck), aber nicht mehr in der
 * Liste. Ein Neuzeichnen in diesem Fenster - etwa nach "gibt es nicht mehr"
 * an einem ANDEREN Rezept - baut die Liste ohne sie (Codex an #2001).
 */
const _pendingDeleteIds = new Set();
/** Handle des geteilten Suchfelds (setValue/clear), gesetzt in render(). */
let _search = null;
/** Handle von Liste + Detail (utils/master-detail.js), gesetzt in render(). */
let _md = null;

const state = {
  recipes: [],
  categories: [],
  // Einkaufslisten für „Auf die Einkaufsliste": nur die Auswahl, keine Artikel.
  lists: [],
  query: '',
  /** Gefangener Fehler des letzten Rezept-Ladevorgangs, sonst null. */
  loadError: null,
  // 'all' | 'native' | 'mealie' | 'tandoor' | ... - Filter-Pille ist nur
  // sichtbar, sobald mindestens ein gespiegeltes Rezept existiert (siehe
  // renderSourceFilter).
  sourceFilter: 'all',
  // Rezept-IDs, die im Wochenplan der AKTUELLEN Woche stehen (loadPlannedRecipes).
  plannedRecipeIds: new Set(),
  // Gewaehlte Portionen je Rezept (R24, E12): der Stepper ueber den Zutaten.
  // Fuer den Besuch der Seite, nicht gespeichert - die gespeicherte Zahl ist
  // die des Rezepts. Einplanen und „Auf die Einkaufsliste" nehmen die Wahl mit.
  servingsChoice: new Map(),
};

/** Die gewaehlten Portionen eines Rezepts (sonst seine eigenen bzw. 1). */
function chosenServings(recipe) {
  return state.servingsChoice.get(recipe.id) ?? recipe.servings ?? 1;
}

/** Der Faktor der aktuellen Wahl gegenueber den gespeicherten Mengen. */
function chosenFactor(recipe) {
  return servingsFactor(recipe.servings ?? null, chosenServings(recipe));
}

/**
 * Darf dieses Konto Rezepte schreiben? Regel 1 in utils/module-access.js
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
function readOnly() {
  return !mayWritePath('/recipes');
}

/**
 * „In den Essensplan" legt eine Mahlzeit an (`POST /meals`). Dasselbe
 * Scope-Modul wie die Rezepte, gefragt wird trotzdem mit dem Pfad, den der
 * Knopf schreibt (Regel 1).
 */
function mayPlanRecipe() {
  return mayWritePath('/meals');
}

/**
 * Die `data-action`s der Seite, die NICHT in die Kueche schreiben - eine
 * Positivliste wie in pantry.js: eine morgen ergaenzte Schreib-Aktion ist bei
 * `read` zu, bis sie hier ausdruecklich steht. `to-shopping` schreibt in den
 * Einkauf und traegt seinen eigenen Riegel (`transferRecipe`).
 */
const READ_SAFE_ACTIONS = new Set(['open-detail', 'to-shopping']);

/**
 * EIN WEG FUER DIE FEHLER-TOASTS DER SEITE (#1909). Der Toast sagt den Satz der
 * App (`errorSentence`): den Fall, den der Server mit `reason` nennt, sonst den
 * allgemeinen Satz der Stelle - nie den Text des Servers.
 *
 * Sagt der Grund, dass es das Ziel der Handlung nicht mehr gibt (`isGone`: ein
 * anderes Haushaltsmitglied hat das Rezept oder die Einkaufsliste geloescht,
 * der Abgleich mit einer Rezeptquelle hat das Rezept entfernt oder seine
 * Zutaten ersetzt), nimmt die Seite genau dieses Ding aus ihrem Stand
 * (`dropGone`) und zeichnet neu. KEIN NACHLADEN der ganzen Liste: eine
 * verspaetete Antwort ersetzte sonst, was der Nutzer inzwischen getan hat,
 * und die Objekte, die ein offener Dialog haelt (Zuschnitt nach Codex an
 * #2001). Die Aufrufstelle nennt, worum es ging (`recipeId`, `ingredientName`,
 * `listId`). `dialog` ist der Modal-Kontext der Handlung
 * (`captureModalContext()` vor der Anfrage): geschlossen wird nur, wenn genau
 * dieser Dialog noch offen ist - einen inzwischen geoeffneten anderen laesst
 * die Antwort stehen (Codex an #1994).
 *
 * `owner` ist der Container der Seite, VOR der Anfrage gemerkt (wie
 * `dialog`). Erst nach der Antwort gelesen, waere es nach "Seite verlassen
 * und zurueck" der NEUE Container - und eine spaete Antwort nahme etwas aus
 * dem frisch geladenen Stand, das der Nutzer dort inzwischen wieder angelegt
 * hat (Codex an #2001). Zeigt die Seite nicht mehr diesen Container, bleibt
 * es beim Satz: kein Entfernen, kein Zeichnen.
 *
 * @param {unknown} err
 * @param {{ owner?: object|null, fallbackKey?: string, dialog?: object|null, recipeId?: number|null,
 *   recipeRef?: object|null, ingredientName?: string|null, listId?: number|null }} [options]
 */
async function reportError(err, {
  owner = null, fallbackKey = 'common.errorGeneric', dialog = null, recipeId = null, recipeRef = null,
  ingredientName = null, listId = null,
} = {}) {
  window.yuvomi?.showToast(errorSentence(err, fallbackKey), 'danger');
  if (!isGone(err)) return;
  if (dialog && isModalContextCurrent(dialog)) await closeSharedModal({ force: true });
  // Wer die Seite inzwischen verlassen hat (oder neu betreten), bekommt weder
  // seinen Stand angefasst noch etwas gezeichnet.
  if (!stillShown(owner)) return;
  if (!dropGone(err.data.reason, { recipeId, recipeRef, ingredientName, listId })) return;
  // War das das letzte Rezept der gewaehlten Quelle, gibt es die Quelle im
  // Filter nicht mehr: sonst stuende eine leere Liste unter einem leeren Label.
  if (state.sourceFilter !== 'all' && !state.recipes.some((r) => r.source === state.sourceFilter)) {
    state.sourceFilter = 'all';
  }
  renderSourceFilter();
  renderRecipeList({ repaint: true });
  // Der Ausloeser ist mit der Liste neu gebaut: den Fokus auf seinen
  // Nachfolger tragen.
  refocusAfterRender();
}

/**
 * Nimmt aus dem Stand der Seite, was der Server als "gibt es nicht mehr"
 * gemeldet hat. Nur per ID bzw. Name, und `filter` statt Neuaufbau: die
 * uebrigen Rezept- und Zutatenobjekte bleiben dieselben, ein offener
 * Zuordnungsdialog schreibt also weiter in den aktuellen Stand.
 *
 * - Rezept weg (`recipes_recipe_not_found`, beim Einplanen
 *   `meals_selected_recipe_not_found`): das Rezept faellt aus der Liste.
 * - Zutat weg (`recipes_ingredient_not_found`): jede Zutat mit demselben
 *   Schluessel faellt aus dem Rezept - der Server sucht mit
 *   `ingredientMatchKey()` (getrimmt, Leerraum gefaltet, klein), "gibt es
 *   nicht mehr" gilt also fuer "Salz" und "salz" zugleich. Hat der Abgleich die Zutaten ERSETZT, kennt die Seite die neuen
 *   nicht - die zeigt erst das naechste Laden der Seite.
 * - Einkaufsliste weg (`shopping_list_not_found`): die Liste faellt aus der
 *   Auswahl.
 *
 * @returns {boolean} ob sich der Stand geaendert hat
 */
function dropGone(reason, { recipeId, recipeRef, ingredientName, listId }) {
  if (reason === 'recipes_recipe_not_found' || reason === 'meals_selected_recipe_not_found') {
    if (recipeId == null) return false;
    const before = state.recipes.length;
    state.recipes = state.recipes.filter((r) => r.id !== recipeId);
    return state.recipes.length !== before;
  }
  if (reason === 'recipes_ingredient_not_found') {
    // NUR an dem Rezept-Objekt, an dem die Anfrage hing (`recipeRef`, vor
    // der Anfrage gemerkt). Hat der Nutzer das Rezept inzwischen gespeichert,
    // steht dort ein neues Objekt mit dem Stand des Servers - eine spaete
    // Antwort nimmt ihm keine Zutat, die das Speichern wieder angelegt hat
    // (Codex an #2001). Rezepte und Listen brauchen das nicht: eine ID, die
    // es einmal nicht mehr gab, kommt nicht zurueck.
    const recipe = state.recipes.find((r) => r.id === recipeId);
    if (!recipe || recipe !== recipeRef || ingredientName == null) return false;
    const before = (recipe.ingredients ?? []).length;
    const key = ingredientMatchKey(ingredientName);
    recipe.ingredients = (recipe.ingredients ?? []).filter((i) => ingredientMatchKey(i.name) !== key);
    return recipe.ingredients.length !== before;
  }
  if (reason === 'shopping_list_not_found') {
    if (listId == null) return false;
    const before = state.lists.length;
    state.lists = state.lists.filter((l) => l.id !== listId);
    return state.lists.length !== before;
  }
  return false;
}

/**
 * Zeigt die Seite noch diesen Container? Die Navigation in ein anderes Modul
 * leert `_container` nicht, die Variable zeigt dann weiter auf den
 * abgehaengten Container. "Derselbe Container" allein haelt deshalb nicht: er muss
 * auch noch im DOM haengen (Codex an #2001). Sonst zeichnete ein spaetes
 * Nachladen in eine Seite, die niemand mehr sieht, und zoege den Fokus auf
 * der neuen Seite weg.
 */
function stillShown(owner) {
  return Boolean(owner) && _container === owner && owner.isConnected === true;
}

const isSelectedPantryItemGone = (err) => isGone(err) && err.data.reason === 'recipes_selected_pantry_item_not_found';

/** Die Rezepte der Liste: ohne die, deren Loeschen gerade laeuft. */
function listedRecipes() {
  return state.recipes.filter((r) => !_pendingDeleteIds.has(r.id));
}

// Client-seitige Suche über Titel, Notizen und Zutaten (Audit A1-21):
// die Rezeptliste ist vollständig geladen, ein Server-Roundtrip wäre Umweg.
function filteredRecipes() {
  const q = state.query.toLowerCase();
  return listedRecipes().filter((r) => {
    if (state.sourceFilter !== 'all' && r.source !== state.sourceFilter) return false;
    if (!q) return true;
    return r.title?.toLowerCase().includes(q)
      || r.notes?.toLowerCase().includes(q)
      || (r.ingredients ?? []).some((i) => i.name?.toLowerCase().includes(q));
  });
}

function mealCategories() {
  return state.categories.filter((c) => c.name !== 'Haushalt' && c.name !== 'Drogerie');
}

// Kleines Badge für gespiegelte Rezepte (source: 'mealie'/'tandoor'/...). Der
// Account-Name als Tooltip hilft bei mehreren Accounts desselben Providers zu
// unterscheiden.
function sourceBadge(recipe) {
  const badge = document.createElement('span');
  badge.className = `source-badge source-badge--${recipe.source}`;
  badge.textContent = t(`recipes.source${recipe.source[0].toUpperCase()}${recipe.source.slice(1)}`);
  if (recipe.provider_account_name) badge.title = recipe.provider_account_name;
  return badge;
}

// Vorschaubild fuer ein gespiegeltes Rezept. Die beiden Faelle - kein Bild beim
// Provider, Bild seit dem letzten Sync verschwunden - stehen samt Begruendung in
// utils/recipe-thumb.js; seit #1059 zeigen auch Planer und Uebersichtskachel
// dasselbe Bild und teilen sich denselben Ruecksturz.
function recipeThumb(recipe) {
  return recipeThumbEl({
    recipeId: recipe.id,
    hasImage: recipe.provider_has_image,
    hasOwnImage: recipe.has_own_image,
    imageVersion: recipe.provider_updated_at,
    className: 'recipe-row__thumb',
  });
}

/**
 * Traegt die Zeile ein Vorschaubild?
 *
 * DIE FRAGE IST "HAT ES EIN BILD", NICHT "WOHER KOMMT ES" (Critique 2026-10-05,
 * R16). Die Bedingung war `isMirrored`: ein eigenes Rezept bekam im Editor ein
 * Bild, der Wochenplan zeigte es, die Rezeptliste nicht. Gespiegelte Rezepte
 * behalten ihre Regel aus #1059 (Bild oder Platzhalter - die Herkunft ist Teil
 * der Zeile); ein eigenes Rezept ohne Bild bleibt eine Textzeile.
 */
function rowShowsThumb(recipe) {
  return recipe.source !== 'native' || Boolean(recipe.has_own_image);
}

function mealTypeOptions() {
  return mealTypeList().map(({ key, label }) => ({ key, label }));
}

/**
 * Der Ladefehler bleibt im Modul, statt aus `render()` heraus zu propagieren.
 *
 * Vorher hatte diese Funktion als einzige der vier Küchen-Loader kein
 * try/catch: ein HTTP 500 auf `/recipes` riss die gesamte App in den globalen
 * Fehlerbildschirm - Navigation weg, die drei anderen Tabs unerreichbar, obwohl
 * nur eine Liste fehlte (Critique P0, 2026-07-30). Ein Modul, das seine Daten
 * nicht bekommt, darf höchstens sich selbst verlieren.
 */
async function loadRecipes() {
  try {
    const res = await api.get('/recipes');
    state.recipes = res.data ?? [];
    state.loadError = null;
  } catch (err) {
    console.error('[Recipes] loadRecipes Fehler:', err);
    state.recipes = [];
    state.loadError = err;
  }
}

async function loadCategories() {
  try {
    const res = await api.get('/shopping/categories');
    state.categories = res.data;
  } catch {
    state.categories = [];
  }
}

// Ist das Einkaufsmodul deaktiviert oder gibt es keine Liste, bleibt state.lists
// leer und die Karte zeigt die Übernahme-Aktion gar nicht erst an.
async function loadShoppingLists() {
  if (window.yuvomi?.isModuleDisabled?.('shopping')) {
    state.lists = [];
    return;
  }
  try {
    const res = await api.get('/shopping');
    state.lists = res.data ?? [];
  } catch {
    state.lists = [];
  }
}

// „Diese Woche geplant": die Rezepteliste kannte ihren eigenen Wochenplan
// nicht - die Verbindung der beiden Kuechen-Raeume war nur im Meals-Tab
// sichtbar, und die Liste las sich als kontextlose CRUD-Ablage (Critique
// 2026-08-27, P2). Die Zuordnung steht laengst in meals.recipe_id; der Server
// liefert ohne week-Parameter die aktuelle Woche. Ein Fehler laesst die
// Angabe schlicht weg - die Liste haengt nicht an ihr.
async function loadPlannedRecipes() {
  if (window.yuvomi?.isModuleDisabled?.('meals')) {
    state.plannedRecipeIds = new Set();
    return;
  }
  try {
    const res = await api.get('/meals');
    state.plannedRecipeIds = new Set((res.data ?? []).map((m) => m.recipe_id).filter(Boolean));
  } catch {
    state.plannedRecipeIds = new Set();
  }
}

/**
 * Oeffnet das per ?open=<id> benannte Rezept, wenn es in der geladenen Liste steht.
 *
 * Lesen statt Bearbeiten: wer aus dem Essensplan kommt, will kochen, nicht
 * aendern - dieselbe Entscheidung wie beim Antippen einer Zeile. Unter der
 * Schwelle oeffnet das Rezept seit R19 als Leseblatt (wie Kontakte, Inventar,
 * Aufgaben), nicht mehr als Aufklapper in der Liste.
 *
 * Ein Rezept ohne Detailinhalt (keine Zutaten, keine Notiz, keine Quelle) hat
 * kein Leseblatt. Dann bleibt das Scrollen als das, was zu holen ist: die
 * Zeile zeigen, statt still nichts zu tun.
 */
function openRecipeFromQuery() {
  const raw = new URLSearchParams(window.location.search).get('open');
  const id = Number.parseInt(raw ?? '', 10);
  if (!Number.isInteger(id)) return;

  const row = _container?.querySelector(`.recipe-row-item[data-id="${id}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'nearest' });

  // In der Detailspalte hat der Baustein das Rezept beim Einhaengen schon
  // ausgewaehlt - er liest denselben Parameter (`param: 'open'` in
  // mountRecipeDetail).
  if (_md?.isSplit()) return;

  const recipe = state.recipes.find((r) => r.id === id);
  if (recipe && row.querySelector('[data-action="open-detail"]')) {
    openRecipeSheet(recipe);
    // Das Leseblatt schliesst - `?open=` geht mit ihm (R22, D2).
    releaseAddressOnClose('open', raw);
  }
}

/**
 * Der Anlegeknopf - oder `null` bei `read`: der Knopf steht dann nicht im
 * Markup, statt per CSS (html[data-module-readonly]) nur ausgeblendet zu sein.
 */
function fabEl() {
  if (readOnly()) return null;
  const fab = document.createElement('button');
  fab.className = 'page-fab';
  fab.type = 'button';
  fab.id = 'fab-new-recipe';
  fab.setAttribute('aria-label', t('recipes.addRecipe'));
  fab.dataset.dockLabel = t('newLabel.recipes');
  const fabIcon = document.createElement('i');
  fabIcon.dataset.lucide = 'plus';
  fabIcon.setAttribute('aria-hidden', 'true');
  fab.appendChild(fabIcon);
  return fab;
}

export async function render(container, { signal } = {}) {
  _container = container;
  _md = null;

  // `state` ueberlebt den Seitenwechsel. Wer zuletzt nach "Suppe" gesucht oder
  // auf Mealie gefiltert hat, kaeme sonst per Deep-Link auf eine Liste zurueck,
  // in der das verlangte Rezept gar nicht steht - und der Sprung endete
  // wortlos im Nichts. Ein benanntes Ziel schlaegt einen alten Filter, also
  // faellt der weg, und zwar VOR dem Bau des Suchfelds, damit die Zeile darueber
  // nicht einen Begriff zeigt, nach dem die Liste nicht mehr filtert (#936).
  if (new URLSearchParams(window.location.search).has('open')) {
    state.query = '';
    state.sourceFilter = 'all';
  }

  const page = document.createElement('div');
  // `app-page--list-detail`: Regime „Liste + Detail" der Breitenregel
  // (DESIGN.md). Unter der Schwelle bleibt es Lesemass, ab 65rem Modulflaeche
  // steht rechts das ausgewaehlte Rezept (utils/master-detail.js).
  page.className = 'recipes-page app-page app-page--reading app-page--list-detail page-measure--narrow';
  page.dataset.composition = 'reading';

  // sr-only Titel: die geteilte Kitchen-Tabs-Leiste labelt das Modul bereits
  // sichtbar — konsistent mit Mahlzeiten/Einkauf. Der FAB ist die einzige
  // Create-Affordanz (kein redundanter sichtbarer Kopf-Titel mehr).
  const title = document.createElement('h1');
  title.className = 'sr-only';
  title.textContent = t('nav.recipes');

  // Suchfeld über der Liste: Rezepte waren als einziges Kitchen-Modul nicht
  // durchsuchbar (Audit A1-21).
  // Kanonischer Kopf in der Gruppen-Variante: --in-group gibt Akzentstreifen und
  // oberste Sticky-Position an die .kitchen-tabs-bar darüber ab, die beides schon
  // trägt. Genau der Doppelstreifen aus Issue #577 war der Grund, warum diese
  // Zeile vorher als eigene .recipes-toolbar gebaut war - mit dem Ergebnis, dass
  // alle vier Küchen-Tabs eine andere Kopf-Grammatik hatten (Critique
  // 2026-07-29). Die Variante löst den Konflikt, ohne den Kopf zu meiden.
  const toolbar = document.createElement('div');
  // Kein --narrow (Re-Critique 2026-09-27, D3): der Kuechenkopf gehoert der
  // Kuechen-Leiste und endet an ihrer Kante wie in den drei Geschwister-Tabs -
  // sonst sprang die angedockte Primaeraktion beim Tabwechsel zwischen
  // Lesemass (x 865) und Leistenkante (x 1288). Test: test-meals.js (D3).
  toolbar.className = 'page-toolbar page-toolbar--in-group';
  // Geteilter Baustein (utils/page-search.js) statt eines eigenen Inputs. Er
  // bringt Lupe, Leeren-Knopf, `<label for>` und die mobilen Eingabe-Attribute
  // mit; der Nachbau hatte keines davon und ließ den Placeholder die
  // Beschriftung tragen, die beim ersten Zeichen verschwindet.
  // Die Suche IST der Center-Slot (Re-Critique 2026-09-27, D4): Breite und
  // Stelle traegt page-search.css, wie in Dokumenten - kein Wrapper, keine
  // Modulbreite.
  toolbar.insertAdjacentHTML('beforeend', renderPageSearch({
    id: 'recipes-search',
    // Label und Placeholder aus demselben Key, wie im Vorrat und in den drei
    // Referenzmodulen: „Rezepte durchsuchen" benennt das Feld vollständig.
    label: t('recipes.searchPlaceholder'),
    placeholder: t('recipes.searchPlaceholder'),
    value: state.query,
    clearLabel: t('common.searchClear'),
    // Feld statt Lupe auch mobil (R19): die Zeile traegt nur die Suche.
    className: 'recipes-search page-toolbar__center page-search--field',
  }));

  // Trigger im __actions-Slot statt einer eigenen Pillen-Zeile darunter -
  // dieselbe Behandlung wie „Lagerorte verwalten" im Vorrat (btn--icon im
  // Kopf, kein zusätzliches Kopf-Element). Die frühere Chip-Reihe brauchte auf
  // schmalen Bildschirmen eine ganze eigene Zeile, nur für drei Optionen, von
  // denen fast immer "Alle" aktiv ist. Nur sichtbar, sobald mindestens ein
  // gespiegeltes Rezept existiert (renderSourceFilter füllt/versteckt sie nach
  // dem Laden).
  //
  // SLOT UND FILTER SIND ZWEI KNOTEN. In `.page-toolbar__actions` dockt der
  // Router auf dem Desktop den FAB an (dockFabIntoToolbar in router.js). Solange
  // der Slot selbst der Filter war, stand der „Neues Rezept"-Knopf ohne
  // gespiegelte Rezepte in einem `hidden`-Container, und mit ihnen warf
  // renderSourceFilter() ihn per replaceChildren() aus dem DOM. Der Slot wird
  // deshalb nie ausgeblendet und nie geleert; der Filter hat seinen eigenen
  // Container darin (test:hidden-cascade haelt beides).
  const actions = document.createElement('div');
  actions.className = 'page-toolbar__actions';
  const sourceFilter = document.createElement('div');
  sourceFilter.className = 'recipes-source-filter';
  sourceFilter.id = 'recipes-source-filter';
  sourceFilter.hidden = true;
  actions.appendChild(sourceFilter);
  toolbar.appendChild(actions);

  const list = document.createElement('div');
  list.className = 'list-scroller page-scrollport recipes-list split-view__list';
  list.dataset.scrollPort = 'recipes';
  list.id = 'recipes-list';
  // Lade-Skeleton bis loadRecipes() aufgelöst ist (Router blendet den Wrapper
  // bereits vor dem Daten-await ein).
  list.setAttribute('aria-busy', 'true');
  list.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 5, lines: 2 }));
  // Kein wireScrollFade mehr: die Liste kachelt nicht länger mit 320px-Mindest-
  // breite, sondern ist eine Zeilenliste in der 720er-Lesespalte. Der frühere
  // 32px-Überlauf bei 320px war eine Eigenschaft des Rasters und ist mit ihm weg.

  const fab = fabEl();

  // Liste + Detail: der Scrollport wird `.split-view__list` und steht mit der
  // Detailspalte in einer Huelle an seinem bisherigen Platz. Unter der
  // Schwelle ist die Spalte `display: none` und die Huelle eine Flex-Spalte -
  // die Liste steht wie vorher. Der Kuechenkopf (kitchen-tabs) sitzt ausserhalb
  // der Seitenwurzel und laeuft damit ueber beide Spalten.
  const split = document.createElement('div');
  split.className = 'split-view';
  split.appendChild(list);
  split.insertAdjacentHTML('beforeend', splitViewDetailHtml({
    id: 'recipes',
    label: t('recipes.detailPaneLabel'),
    empty: { icon: 'book-text', title: t('recipes.pickOne'), hint: t('recipes.pickOneHint') },
  }));

  page.append(...[title, toolbar, split, fab].filter(Boolean));
  container.replaceChildren(page);
  renderKitchenTabsBar(container, '/recipes');

  mountKitchenSearchTrailing({
    toolbar, container,
    searchId: 'recipes-search',
    ariaLabel: t('recipes.searchPlaceholder'),
    btnClass: 'recipes-search-toggle',
  });

  // Positionierung und Schliessen der Zeilen-Ueberlaufmenues. Idempotent, haengt an
  // der stabilen Seitenwurzel - die Liste darin wird bei jedem Filter neu gebaut.
  installPopoverMenus(page);

  if (window.lucide) window.lucide.createIcons({ el: container });

  await Promise.all([loadRecipes(), loadCategories(), loadShoppingLists(), loadPlannedRecipes(), ensureMealTypeNames()]);
  // Ein Seitenwechsel waehrend des Ladens: die Seite ist schon abgebaut, ein
  // Einhaengen jetzt schriebe in eine fremde Adresse.
  if (signal?.aborted || !page.isConnected) return;
  renderSourceFilter();
  // VOR dem ersten Listenbau: der Baustein loest `?open=` beim Einhaengen ein
  // und braucht dafuer die geladenen Rezepte, nicht die Zeilen -
  // renderRecipeList() setzt danach die Markierung (refresh).
  _md = mountRecipeDetail(split, signal);
  renderRecipeList();

  // Deep-Link: ?open=<id> klappt das Rezept auf und scrollt es ins Bild.
  // Dieselbe Schreibweise wie in Kontakten und auf der Startseite, damit nicht
  // jedes Modul seinen eigenen Parameter erfindet.
  //
  // Gebraucht wird er von den Essenskarten (#936): ein Essen liess sich mit
  // einem Rezept verknuepfen, aber die Verknuepfung hatte keinen Ausgang - der
  // Aktionsknopf gab es nur fuer eine externe `recipe_url`, nicht fuer ein
  // Rezept aus dem eigenen Haus.
  openRecipeFromQuery();

  // Bei `read` gibt es keinen FAB (fabEl). Der Riegel selbst sitzt in
  // openRecipeModal() - dort muenden alle Anlege- und Bearbeitungswege.
  fab?.addEventListener('click', () => openRecipeModal('create'));

  // Handle im Modul halten: der Zurücksetzen-Pfad des Suchtreffer-Leerzustands
  // braucht `clear()`, nicht nur `input.value = ''` - sonst bliebe der
  // Leeren-Knopf über einem leeren Feld stehen.
  _search = wirePageSearch(toolbar, {
    id: 'recipes-search',
    onQuery: (value) => {
      state.query = value.trim();
      renderRecipeList();
    },
  });

  // An der Huelle, nicht an der Liste: die Kreislauf-Ausgaenge und die
  // Vorrats-Zuordnung stehen in der Spalten-Darstellung in der Detailspalte,
  // mit denselben `data-action`-Knoepfen wie im Aufklapper.
  split.addEventListener('click', (e) => onSplitClick(e, list));

  // Kein eigener keydown-Handler mehr: das Aufklappen sitzt auf einem echten
  // <button>, der Enter und Space von sich aus verarbeitet. Der frühere Handler
  // gehörte zur Karte, die role="button" trug und damit ein Bedienelement mit
  // Bedienelementen darin war.
}

async function onSplitClick(e, list) {
  // Der Hauptknopf der Zeile: in der Spalte waehlt er aus, darunter oeffnet
  // er das Leseblatt oder das Formular - der Baustein entscheidet ueber open().
  // Auswaehlen und Oeffnen sind Lesen; den Weg ins Formular schliesst
  // openRecipeModal() selbst.
  const main = e.target.closest('.recipe-row__toggle');
  if (main && list.contains(main)) {
    if (_md) _md.open(main.dataset.id, main);
    else openRecipeNarrow(main.dataset.id, main);
    return;
  }

  const actionBtn = e.target.closest('[data-action]');
  if (!actionBtn) return;

  // Der eine Riegel fuer alle Aktionen darunter (siehe READ_SAFE_ACTIONS): das
  // Markup nimmt die Affordanz, die Positivliste den Effekt - auch fuer einen
  // Knoten, der einen Rechtewechsel ueberlebt hat.
  if (readOnly() && !READ_SAFE_ACTIONS.has(actionBtn.dataset.action)) return;

  const run = SPLIT_ACTIONS[actionBtn.dataset.action];
  if (!run) return;

  const recipeId = Number(actionBtn.dataset.id);
  const recipe = state.recipes.find((r) => r.id === recipeId);
  if (!recipe) return;

  await run(recipe, actionBtn);
}

/**
 * Was eine `data-action` der Seite TUT - eine Tabelle statt einer Kette aus
 * `if`, damit der Riegel davor (`READ_SAFE_ACTIONS` in onSplitClick) an EINER
 * Stelle ueber alle Eintraege urteilt, auch ueber einen, der morgen dazukommt
 * und noch keinen eigenen Riegel traegt. `open-detail` fehlt hier: der
 * Hauptknopf der Zeile ist vorher abgezweigt.
 */
const SPLIT_ACTIONS = {
  edit: (recipe) => openRecipeModal('edit', recipe),
  'match-ingredient': (recipe, btn) => openPantryMatchModal(recipe, btn.dataset.ingredient),
  'match-ingredients': (recipe) => openPantryBulkMatchModal(recipe),
  delete: (recipe) => removeRecipe(recipe),
  duplicate: (recipe) => duplicateRecipe(recipe),
  'to-shopping': (recipe, btn) => transferRecipe(recipe, btn),
  'add-to-meals': (recipe, btn) => planRecipe(recipe, btn),
  'take-from-pantry': (/** @type {any} */ recipe, /** @type {any} */ btn) => takeRecipeFromPantry(recipe, btn),
};

// Mehrwege-Filter (Alle/Nativ/pro Provider) als Trigger + Popover-Menü im
// __actions-Slot, dieselbe Behandlung wie „Lagerorte verwalten" im Vorrat -
// ein btn--icon im Kopf statt einer eigenen Zeile, die auf schmalen
// Bildschirmen für wenige Optionen (fast immer "Alle" aktiv) eine ganze
// Kopf-Zeile kostete. Bleibt versteckt, solange kein Provider-Account
// gespiegelte Rezepte liefert - der Filter wäre sonst leere Ornamentik.
function renderSourceFilter() {
  const el = _container.querySelector('#recipes-source-filter');
  if (!el) return;

  const hasMirrored = state.recipes.some((r) => r.source !== 'native');
  if (!hasMirrored) {
    el.hidden = true;
    state.sourceFilter = 'all';
    return;
  }

  el.hidden = false;
  const options = [
    { value: 'all', label: t('recipes.sourceAll') },
    { value: 'native', label: t('recipes.sourceNative') },
    ...[...new Set(state.recipes.map((r) => r.source).filter((s) => s !== 'native'))].sort().map((s) => ({
      value: s, label: t(`recipes.source${s[0].toUpperCase()}${s.slice(1)}`),
    })),
  ];
  const activeLabel = options.find((o) => o.value === state.sourceFilter)?.label ?? '';

  el.replaceChildren();
  el.insertAdjacentHTML('beforeend', `
    <button type="button" class="btn btn--ghost btn--icon popover-menu__trigger"
            popovertarget="recipes-source-filter-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${esc(t('recipes.sourceFilterLabel'))}: ${esc(activeLabel)}"
            title="${esc(t('recipes.sourceFilterLabel'))}: ${esc(activeLabel)}">
      <i data-lucide="filter" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu recipes-source-filter-menu" id="recipes-source-filter-menu" popover role="menu"
         aria-label="${esc(t('recipes.sourceFilterLabel'))}">
      ${options.map((opt) => {
        const active = state.sourceFilter === opt.value;
        return `
          <button type="button" role="menuitemradio" aria-checked="${active}"
                  class="popover-menu__item" data-source-value="${esc(opt.value)}">
            <i data-lucide="check" class="icon-md popover-menu__item-check${active ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>
            <span>${esc(opt.label)}</span>
          </button>`;
      }).join('')}
    </div>`);

  for (const btn of el.querySelectorAll('[data-source-value]')) {
    btn.addEventListener('click', () => {
      const value = btn.dataset.sourceValue;
      if (state.sourceFilter === value) return;
      state.sourceFilter = value;
      renderSourceFilter();
      renderRecipeList();
    });
  }
  if (window.lucide) window.lucide.createIcons({ el });
}

/**
 * Baut die Liste neu und gleicht danach Liste + Detail ab - auf JEDEM Weg,
 * auch dem Leer-, Fehler- und Kein-Treffer-Zustand: sonst stuende rechts ein
 * Rezept, das die Liste links gerade nicht mehr zeigt.
 *
 * `repaint` nach dem Speichern: das Detail rechts zeigte sonst den Stand vor
 * dem Formular.
 */
function renderRecipeList({ repaint = false } = {}) {
  buildRecipeList();
  syncRowMode();
  _md?.refresh({ repaint });
}

/* LISTE + DETAIL (Breitenregel, Regime 2 - DESIGN.md)
 *
 * Ab 65rem Modulflaeche steht links die Liste, rechts das ausgewaehlte Rezept
 * mit eigenem Kopf (Titel, Bearbeiten, Duplizieren, Loeschen) und dem
 * Aufklapper-Inhalt darunter - wie Notizen und Erinnerungen auf dem Mac.
 * Darunter bleibt alles, wie es war: die Zeile klappt auf, und ein Rezept
 * ohne Detail oeffnet das Formular.
 *
 * DER PARAMETER IST `open` (Standard des Bausteins, hier ausdruecklich).
 * `/recipes?open=<id>` ist der Deep-Link, den die Essenskarten schon setzen
 * (#936). Die Auswahl schreibt
 * dieselbe Schreibweise, damit ein Rezept genau EINE Adresse hat - ein
 * zweiter Parameter hiesse zwei Adressen fuer dieselbe Sache und einen Link
 * aus dem Essensplan, der rechts nichts auswaehlt.
 */
function mountRecipeDetail(root, signal) {
  const md = mountMasterDetail({
    root,
    param: 'open',
    signal,
    renderDetail: (id, body) => renderRecipePane(id, body),
    openNarrow: (id, trigger) => openRecipeNarrow(id, trigger),
    // Unter der Schwelle loest openRecipeFromQuery() den Link ein, NACH dem
    // Listenbau - beim Einhaengen sind die Rezepte noch nicht geladen.
    deepLinkNarrow: false,
    // Darunter oeffnet die Zeile ein LESEBLATT (R19, "Zeilentipp oeffnet"):
    // vorher klappte sie in der Liste auf, als einziges Modul neben Aufgaben,
    // Kontakten und Inventar, die ihr Element oeffnen.
    narrow: 'sheet',
    // Und bei Zurueck/Vor auf `?open=` (Eintraege aus der Spalte, Fenster
    // inzwischen schmal) dieselbe Einloesung (Codex an #1477).
    onNarrowSync: () => openRecipeFromQuery(),
  });
  // Der Moduswechsel (Fenster, Seitenleiste) aendert, was der Hauptknopf der
  // Zeile IST: Aufklapper darunter, Auswahl in der Spalte. Seine ARIA-Angaben
  // ziehen hier nach; die Geometrie entscheidet das CSS.
  if (typeof ResizeObserver === 'function') {
    let last = md.isSplit();
    const ro = new ResizeObserver(() => {
      const now = md.isSplit();
      if (now === last) return;
      last = now;
      syncRowMode();
    });
    ro.observe(root);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
  return md;
}

/**
 * Das ausgewaehlte Rezept in der Detailspalte. `false` heisst: diese ID gibt es
 * (nicht mehr) - der Baustein faellt dann auf den Leerzustand zurueck.
 */
function renderRecipePane(id, body) {
  const recipe = state.recipes.find((r) => String(r.id) === String(id));
  if (!recipe) return false;
  // Dieselbe Regel wie die Zeilenaktionen: gespiegelte Rezepte sind
  // schreibgeschuetzt, Duplizieren legt eine eigene Kopie an.
  const isMirrored = recipe.source !== 'native';
  // Bei `read` gibt es keinen Fuss: alle drei Knoepfe schreiben.
  // BEARBEITEN IST DER PRIMAERKNOPF AM ENDE DES FUSSES (R19, withPrimaryEdit) -
  // wie in jeder anderen Detailspalte; vorher stand es umrandet im Kopf.
  const footer = readOnly() ? null : detailFooterEl(recipeActions(recipe, {
    // In der Spalte bearbeiten, nicht in einem Fenster darueber (R19).
    edit: { id: 'recipes-detail-edit', dock: true, onClick: () => openRecipeModal('edit', recipe) },
    duplicate: () => duplicateRecipe(recipe),
    remove: () => removeRecipe(recipe),
  }));
  if (footer) footer.className = 'detail-view__footer split-view__detail-footer';

  const detail = document.createElement('div');
  detail.className = 'recipe-detail recipe-detail--pane';
  fillRecipeDetail(detail, recipe);
  body.replaceChildren(...[detailPaneHeaderEl({ title: recipe.title }), detail, footer].filter(Boolean));
  return undefined;
}

/**
 * Die Aktionen eines Rezepts im Fuss von Leseblatt und Detailspalte: Loeschen
 * am Anfang, Duplizieren im Mehr-Menue (R24), Bearbeiten als Primaerknopf
 * am Ende (withPrimaryEdit). Ein gespiegeltes Rezept ist schreibgeschuetzt:
 * nur Duplizieren (legt eine eigene Kopie an).
 */
function recipeActions(recipe, { edit, duplicate, remove }) {
  const isMirrored = recipe.source !== 'native';
  return withPrimaryEdit([
    !isMirrored && {
      id: 'recipe-detail-delete', label: t('common.delete'), icon: 'trash-2',
      variant: 'danger-outline', align: 'start', onClick: remove,
    },
    { id: 'recipe-detail-duplicate', label: t('recipes.duplicate'), icon: 'copy', more: true, onClick: duplicate },
  ], isMirrored ? null : { label: t('common.edit'), ...edit });
}

/**
 * Das Rezept als LESEBLATT unter der Schwelle (R19, Critique 2026-10-16:
 * "Zeilentipp hat vier Bedeutungen"). Derselbe Inhalt wie die Detailspalte
 * (fillRecipeDetail), dasselbe Blatt wie Kontakte und Inventar
 * (openDetailView), Bearbeiten unten als Hauptaktion. Die Knoepfe IM Detail
 * (Einplanen, Einkauf, Vorrat zuordnen) laufen ueber dieselbe Tabelle wie in
 * der Liste (SPLIT_ACTIONS) samt Nur-lesen-Riegel.
 */
function openRecipeSheet(recipe) {
  const detail = document.createElement('div');
  detail.className = 'recipe-detail recipe-detail--sheet';
  fillRecipeDetail(detail, recipe);
  detail.addEventListener('click', (e) => onSplitClick(e, detail));
  // Erst das Blatt schliessen, dann das naechste Fenster: das geteilte Modal
  // kennt kein Stapeln (closeDetailView).
  const leave = (next) => async ({ close } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    next();
  };
  openDetailView({
    title: recipe.title,
    key: `recipe:${recipe.id}`,
    sections: [{ node: detail }],
    actions: readOnly() ? [] : recipeActions(recipe, {
      edit: { id: 'recipe-sheet-edit', onClick: leave(() => openRecipeModal('edit', recipe)) },
      duplicate: leave(() => duplicateRecipe(recipe)),
      remove: leave(() => removeRecipe(recipe)),
    }),
  });
}

/**
 * Unter der Schwelle: das Leseblatt, wenn es ein Detail gibt, sonst das
 * Formular - ein gespiegeltes Rezept ohne Detail tut nichts (siehe
 * buildRecipeList).
 */
function openRecipeNarrow(id, trigger) {
  const btn = trigger
    ?? _container?.querySelector(`.recipe-row__toggle[data-id="${CSS.escape(String(id))}"]`);
  if (!btn) return;
  const recipe = state.recipes.find((r) => String(r.id) === String(id));
  if (!recipe) return;
  if (btn.dataset.action === 'open-detail') {
    openRecipeSheet(recipe);
    return;
  }
  if (btn.dataset.action === 'edit') openRecipeModal('edit', recipe);
}

/**
 * ARIA des Hauptknopfs je Darstellung. Unter der Schwelle oeffnet er ein
 * Leseblatt (`aria-haspopup="dialog"`, seit R19 statt eines Aufklappers); in
 * der Spalte waehlt er aus - dort zeigt `aria-controls` auf die Detailspalte,
 * und die Auswahl traegt der Baustein als `aria-current`.
 */
function syncRowMode() {
  const list = _container?.querySelector('#recipes-list');
  if (!list) return;
  const split = _md?.isSplit() ?? false;
  // Die Klasse traegt die Darstellung ins Stylesheet (Aufklapper und Chevron
  // weg, recipes.css). Sie folgt der gerechneten Darstellung der Spalte statt
  // einer eigenen Abfrage: eine zweite `@container`-Schwelle hier liefe der in
  // layout.css davon, und PAGE-019 bewacht nur die eine.
  list.classList.toggle('recipes-list--split', split);
  for (const btn of list.querySelectorAll('.recipe-row__toggle')) {
    // In der Spalte steuert der Knopf die Detailspalte; darunter oeffnet er
    // ein Blatt (aria-haspopup) oder das Formular.
    if (split) {
      btn.setAttribute('aria-controls', 'recipes-detail');
      btn.removeAttribute('aria-haspopup');
    } else {
      btn.removeAttribute('aria-controls');
      if (btn.dataset.action === 'open-detail') btn.setAttribute('aria-haspopup', 'dialog');
    }
    if ('narrowInert' in btn.dataset) {
      btn.tabIndex = split ? 0 : -1;
      btn.classList.toggle('list-row__main--interactive', split);
    }
  }
}

/**
 * Der Leerzustand der Rezeptliste. Bei `read` nur der ZUSTAND (Regel 9): Knopf,
 * Beschreibung („Speichere ...") und Hinweis laden alle zu einer Handlung ein,
 * die es dann nicht gibt.
 */
function emptyListOptions() {
  if (readOnly()) return { icon: 'book-text', title: t('recipes.emptyTitle') };
  return {
    icon: 'book-text',
    title: t('recipes.emptyTitle'),
    description: t('recipes.emptyDescription'),
    hint: t('emptyHint.recipes'),
    action: {
      label: t('recipes.emptyAction'),
      icon: 'plus',
      onClick: () => document.querySelector('.page-fab')?.click(),
    },
  };
}

function buildRecipeList() {
  const list = _container.querySelector('#recipes-list');
  if (!list) return;
  list.removeAttribute('aria-busy');

  list.replaceChildren();

  // Fehlerzustand vor Leerzustand: nach einem Fehler ist `state.recipes`
  // ebenfalls leer, und nur die Reihenfolge trennt „nichts angelegt" von
  // „nicht geladen".
  if (state.loadError) {
    mountLoadError(list, {
      title: t('recipes.loadError'),
      description: t('common.loadErrorDescription'),
      error: state.loadError,
      retryLabel: t('common.retry'),
      onRetry: async () => {
        list.setAttribute('aria-busy', 'true');
        await loadRecipes();
        renderRecipeList();
      },
    });
    return;
  }

  if (!listedRecipes().length) {
    // Geteilter Renderer (utils/empty-state.js): erzwingt Reihenfolge und
    // ARIA-Rolle. Vorher fehlte hier als einzigem Küchen-Leerzustand das Icon.
    mountEmptyState(list, emptyListOptions());
    return;
  }

  const visible = filteredRecipes();
  // „DIESE WOCHE GEPLANT" UNTERSCHEIDET NUR, WENN NICHT ALLE ES SIND (R24,
  // Critique G3-Rezepte-P3-1): im Seed standen 6 von 6 Zeilen damit da - eine
  // Angabe in jeder Zeile sagt nichts. Gemessen an der ganzen Sammlung, nicht
  // an der Suche: ein Treffer verliert sein Wort nicht, weil er allein steht.
  const allPlanned = listedRecipes().every((r) => state.plannedRecipeIds.has(r.id));
  if (!visible.length) {
    // Geteilter Renderer, Variante 'no-results' (role="status", sekundärer CTA).
    // Vorher war das hier ein nacktes <p class="recipes-search-empty"> - die eine
    // Stelle im Modul, die den erzwingenden Baustein umging, während die
    // Schwester im Vorrat im identischen Zustand Icon, Überschrift, den
    // Suchbegriff und einen Zurücksetzen-Pfad lieferte (Critique 2026-07-30).
    // Seit R19 der EINE Leerzustand einer leeren Suche (mountSearchEmpty).
    mountSearchEmpty(list, {
      query: state.query,
      onReset: () => {
        state.query = '';
        // clear() versteckt zugleich den Leeren-Knopf; ein blankes
        // `value = ''` ließe ihn über dem leeren Feld stehen.
        _search?.clear();
        renderRecipeList();
        _search?.input.focus();
      },
    });
    return;
  }

  // Eine Zeilenliste, keine Kacheln: das Kartenraster war der letzte Tab mit
  // eigener Zeilen-Grammatik (20px Radius, 408px Höhe, drei CTA-Grundlinien,
  // 48px Bodenversatz in derselben Rasterzeile). Als Zeile teilt es Fläche,
  // Trennlinie, Textspalte und Bedienzone mit Einkauf und Vorrat.
  const rows = document.createElement('ul');
  rows.className = 'row-carrier';

  for (const recipe of visible) {
    // Mirror-Rezepte sind read-only (der Provider bleibt Quelle der Wahrheit); steuert
    // weiter unten sowohl die Zeilenaktionen als auch das Aufklapp-Detail.
    const isMirrored = recipe.source !== 'native';
    const ro = readOnly();
    const ingredients = recipe.ingredients ?? [];
    // Bei `read` hat JEDE Zeile ein Detail: dort stehen dann immer die
    // Mahlzeiten (fillRecipeDetail), und der Weg „ohne Detail direkt ins
    // Formular" ist zu - die Zeile waere sonst ein Knopf, der nichts tut.
    const hasDetail = ro || Boolean(ingredients.length || recipe.notes || recipe.recipe_url);

    const li = document.createElement('li');
    li.className = 'recipe-row-item';
    li.dataset.id = String(recipe.id);
    // Liste + Detail: die Zeile ist auswaehlbar, ihr Hauptknopf traegt den Fokus
    // der Pfeiltasten (utils/master-detail.js).
    li.dataset.mdId = String(recipe.id);

    const row = document.createElement('div');
    row.className = 'list-row recipe-row';

    // Kanonisches Accordion-Muster: Überschrift umschließt den Button. Die
    // Überschrift trägt die Dokumentstruktur, der Button den Zustand - vorher
    // war die ganze Karte ein role="button" MIT Buttons darin, was für
    // Hilfsmittel ein verschachteltes Bedienelement ist.
    const heading = document.createElement('h2');
    heading.className = 'list-row__main recipe-row__heading';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'list-row__main--interactive recipe-row__toggle';
    toggle.dataset.action = 'open-detail';
    toggle.dataset.id = String(recipe.id);
    toggle.dataset.mdFocus = "";

    // Herkunft ist Teil der Identität der Zeile, nicht erst ein Detail: wer
    // durch eine gemischte Liste scrollt, muss vor dem Aufklappen sehen können,
    // welche Rezepte gespiegelt (und schreibgeschützt) sind, nicht erst
    // danach.
    if (rowShowsThumb(recipe)) toggle.appendChild(recipeThumb(recipe));

    const name = document.createElement('span');
    name.className = 'list-row__name';
    name.textContent = recipe.title;
    toggle.appendChild(name);

    if (isMirrored) {
      // Eigener, unsichtbarer Slot statt das Badge selbst als Flex-Item zu
      // verwenden: unter der Container-Query unten braucht das Badge eine
      // erzwungene eigene Zeile (wie die Zutatenzahl), aber ein `flex-basis:
      // 100%` DIREKT am Badge würde die Pille selbst auf volle Zeilenbreite
      // dehnen (sie trägt einen sichtbaren Hintergrund, anders als der reine
      // Text der Zutatenzahl). Der Slot dehnt sich, die Pille darin bleibt
      // ihrer Inhaltsbreite treu.
      const badgeSlot = document.createElement('span');
      badgeSlot.className = 'recipe-row__badge-slot';
      badgeSlot.appendChild(sourceBadge(recipe));
      toggle.appendChild(badgeSlot);
    }

    // Die Zutatenzahl ersetzt das frühere „+N": dort stand ein <li> mit
    // cursor: pointer, ohne role, ohne tabindex, ohne aria-expanded, dessen
    // Klick nachweislich nichts tat (Kartenhöhe 408 → 408px an sechs Karten
    // gemessen, Critique 2026-07-30). Jetzt ist die Zahl die Beschriftung
    // dessen, was das Aufklappen zeigt.
    //
    // IMMER gerendert, auch bei 0: die Mindestbreite von .list-row__meta
    // (15ch, siehe recipes.css) hält alles davor - das Mealie/Tandoor-Badge -
    // an derselben Stelle. Fehlte das Element ganz, würde der Name per
    // flex-grow den freiwerdenden Platz schlucken und das Badge nach rechts
    // schieben, sobald ein Rezept ganz ohne Zutaten in der Liste steht.
    const meta = document.createElement('span');
    meta.className = 'list-row__meta';
    meta.textContent = t('meals.ingredientCount', { count: ingredients.length });
    // Zutatenzahl und „Diese Woche geplant" teilen sich einen Slot: breit
    // nimmt er per `display: contents` nicht am Layout teil, schmal wird er
    // die zweite Zeile unter dem Namen - BEIDE Angaben darin, statt dass die
    // zweite allein neben dem Namen haengen bleibt (recipes.css).
    const sub = document.createElement('span');
    sub.className = 'recipe-row__sub';
    sub.appendChild(meta);

    // Zweite Meta-Angabe, getrennt ueber den Mittelpunkt des +-Kombinators
    // (Hausform, Vorrat): neutraler Sekundaertext, keine Flaeche - der
    // Zustand ist eine Meldung, keine Identitaet (Skalen-Regel).
    if (state.plannedRecipeIds.has(recipe.id) && !allPlanned) {
      const planned = document.createElement('span');
      planned.className = 'recipe-row__planned';
      planned.textContent = t('recipes.plannedThisWeek');
      sub.appendChild(planned);
    }
    toggle.appendChild(sub);

    if (hasDetail) {
      // Die Zeile oeffnet das Rezept. KEIN Chevron (R21, D10 Zeilen-Endzone):
      // ein Wegweiser steht nur an reiner Navigation (Bereiche der Gesundheit,
      // Einstellungen); eine Zeile, die ein Objekt oeffnet UND einen
      // Mehr-Knopf traegt, zeigt keinen - der Chevron stand 12px versetzt
      // neben dem Mehr-Knopf und war die einzige Zeile dieser Art.
      toggle.setAttribute('aria-haspopup', 'dialog');
    } else if (!isMirrored) {
      // Ohne Detail kein Versprechen: kein Chevron, kein aria-expanded. Der
      // Button öffnet dann direkt das Bearbeiten-Formular.
      toggle.dataset.action = 'edit';
    } else {
      // Gespiegelt UND ohne Detail (kein Slug-Link, keine Zutaten, keine
      // Notiz - selten, aber möglich, wenn Mealies /users/self keinen
      // groupSlug liefert): weder aufklappbar noch bearbeitbar. Der Button
      // bliebe sonst interaktiv aussehend, ohne dass ein Klick etwas täte -
      // oder schlimmer, er würde über den generischen edit-Handler ein
      // Bearbeitungsformular öffnen, dessen Speichern serverseitig ohnehin
      // mit 403 abgewiesen wird (provider_account_id-Guard, routes/recipes.js).
      delete toggle.dataset.action;
      toggle.classList.remove('list-row__main--interactive');
      toggle.tabIndex = -1;
      // Nur unter der Schwelle stumm: in der Spalte zeigt auch dieses Rezept
      // sein Detail rechts, also ist die Zeile dort ein Knopf wie jede andere
      // (syncRowMode).
      toggle.dataset.narrowInert = "";
    }

    heading.appendChild(toggle);
    row.appendChild(heading);

    // Mirror-Rezepte sind read-only (der Provider bleibt Quelle der Wahrheit) - Edit
    // und Delete entfallen, Duplizieren bleibt: das legt eine eigenständige,
    // frei bearbeitbare Kopie an (duplicateRecipe() postet immer als natives
    // Rezept, unabhängig von der Quelle des Originals).
    // Bei `read` bleibt keine: alle drei schreiben (Duplizieren legt ein
    // Rezept an). Die Bedienzone entfaellt dann samt Ueberlaufmenue.
    const ROW_ACTIONS = ro ? [] : [
      !isMirrored && { action: 'edit',      icon: 'pencil',  label: t('common.edit') },
      { action: 'duplicate', icon: 'copy',    label: t('recipes.duplicate') },
      !isMirrored && { action: 'delete',    icon: 'trash-2', label: t('common.delete'), danger: true },
    ].filter(Boolean);

    const actions = document.createElement('div');
    actions.className = 'list-row__actions';

    // DIE ZEILE TRAEGT NUR DEN MEHR-KNOPF, AUF JEDER BREITE (R21, Critique
    // 2026-10-21, Zeilen-Endzone D10). Ab 30rem standen hier Stift,
    // Duplizieren und ein dauerhaft sichtbarer Papierkorb nebeneinander - bei
    // 1920px drei Icons je Zeile, der Titel ~130px gekuerzt, und die
    // Detailspalte daneben bot dieselben drei noch einmal. Die Zeile oeffnet das
    // Rezept (Leseblatt bzw. Detailspalte), Bearbeiten steht dort; was die Zeile
    // selbst anbietet, liegt im Ueberlaufmenue, Loeschen als letzter, roter
    // Eintrag (R18, `danger: true`). Die frueheren Inline-Knoepfe baute
    // `document.createElement` - darum sah row-danger-visible sie nicht
    // (test-control-dialect.js, `domRowActions`).
    const more = document.createElement('div');
    more.className = 'recipe-row__more';
    more.insertAdjacentHTML('beforeend', popoverMenuHtml({
      id: `recipe-menu-${recipe.id}`,
      label: t('common.moreActions'),
      triggerClass: 'row-action',
      items: ROW_ACTIONS.map((a) => ({ ...a, id: recipe.id })),
    }));
    actions.appendChild(more);

    if (ROW_ACTIONS.length) row.appendChild(actions);
    li.appendChild(row);

    rows.appendChild(li);
  }

  list.appendChild(rows);

  if (window.lucide) window.lucide.createIcons({ el: list });
}

/**
 * Der Inhalt eines Rezeptdetails: Mahlzeit-Chips, Zutaten samt Vorrats-
 * Zuordnung, Notizen und die beiden Kreislauf-Ausgaenge. EINE Quelle fuer
 * zwei Orte - den Aufklapper der Zeile (unter der Schwelle) und die
 * Detailspalte (Liste + Detail), damit beide nie auseinanderlaufen.
 */
function fillRecipeDetail(detail, recipe) {
  const ingredients = recipe.ingredients ?? [];
  const mealTypes = normalizeRecipeMealTypes(recipe.meal_types);
  // Das eigene Bild als Kopf des Details (R16) - ohne Bild kein Platzhalterblock
  // (utils/recipe-thumb.js). OHNE BILD BEGINNT DAS DETAIL MIT SEINEM INHALT
  // (R20, Entscheidung Ulas 2026-10-17): das flache Band im Kuechenton aus R18
  // ist weg - am Desktop stand es als 480px breiter Stummel ueber den Zutaten,
  // und den Titel traegt der Kopf des Rahmens ohnehin. Scheitert ein Bild beim
  // Laden, nimmt es seinen Rahmen mit (keine Luecke, kein Ersatz).
  const hero = recipeHeroEl({ recipeId: recipe.id, hasOwnImage: recipe.has_own_image });
  if (hero) detail.appendChild(hero);

  // Chips nur, wenn sie unterscheiden: gilt ein Rezept für alle Mahlzeiten,
  // ist die volle Chip-Reihe reine Ornamentik (Audit A1-21). Das
  // Herkunfts-Badge sitzt jetzt schon in der Zeilenüberschrift (immer sichtbar,
  // nicht erst nach dem Aufklappen) und wird hier nicht noch einmal gezeigt.
  //
  // BEI `read` IMMER (Regel 9 in utils/module-access.js): im Formular stehen
  // die Mahlzeiten als Chips, und wer es nicht oeffnen darf, saehe „gilt fuer
  // alle" sonst nur daran, dass hier nichts steht.
  const showMealTypeBadges = mealTypes.length && (readOnly() || mealTypes.length < mealTypeOptions().length);
  if (showMealTypeBadges) {
    const badges = document.createElement('div');
    badges.className = 'recipe-card__meal-types';
    badges.append(...mealTypeOptions()
      .filter((option) => mealTypes.includes(option.key))
      .map((option) => {
        const badge = document.createElement('span');
        badge.className = `meal-type-badge meal-type-badge--${option.key}`;
        badge.textContent = option.label;
        return badge;
      }));
    detail.appendChild(badges);
  } else if (!mealTypes.length) {
    // Keine Mahlzeit ist eine Aussage und braucht ein Wort: Das Rezept fällt
    // aus Menüplan und Zufallsauswahl heraus (#750). Ohne Hinweis wäre der
    // Zustand von „gilt für alle" nur daran zu unterscheiden, dass hier
    // nichts steht - und genau diese Stille war der gemeldete Fehler.
    const none = document.createElement('div');
    none.className = 'recipe-card__meal-types';
    const badge = document.createElement('span');
    badge.className = 'meal-type-badge meal-type-badge--none';
    badge.textContent = t('recipes.mealTypeNone');
    none.appendChild(badge);
    detail.appendChild(none);
  }

  // VOLLSTÄNDIGE Zutatenliste, nicht die ersten vier: das Kürzen war nur
  // nötig, um die Kartenhöhe zu bändigen. Ein Detail, das sich öffnet, hat
  // keinen Grund, etwas zu verschweigen.
  if (ingredients.length) {
    detail.appendChild(ingredientsSectionEl(recipe));
    wireServingsSteppers(detail, (stepper, value, factor) => {
      state.servingsChoice.set(recipe.id, value);
      rescaleIngredientSections(recipe, value, factor);
    });
  }

  if (recipe.notes) {
    const section = detailSectionEl(t('recipes.notesLabel'));
    const notes = document.createElement('p');
    notes.className = 'recipe-detail__notes';
    notes.textContent = recipe.notes;
    section.appendChild(notes);
    detail.appendChild(section);
  }

  // Die beiden Kreislauf-Ausgänge stehen im Detail, nicht in der Zeile, und
  // sind dort BESCHRIFTET. Grund: derselbe Weg hieß im Modul dreimal etwas
  // anderes - ein 24px-Glyph im Essensplan, ein 48px-Glyph im Vorrat, ein
  // 167px-Pill in den Rezepten (Critique 2026-07-30). Und man entscheidet
  // sich fürs Einplanen, nachdem man gesehen hat, was drin ist. Der Preis
  // ist ein zusätzlicher Tap für den häufigsten Weg; die Zeile bleibt dafür
  // scanbar und auf 393px ohne fünf konkurrierende Bedienelemente.
  const detailActions = document.createElement('div');
  detailActions.className = 'recipe-detail__actions';
  // Fuer syncPantryTakeButton(): die erste Zuordnung bringt den Knopf mit.
  detailActions.dataset.recipeId = String(recipe.id);

  // „In den Essensplan" legt eine Mahlzeit an - ohne Schreibrecht entfaellt
  // der Knopf (Regel 2), der Riegel dazu steht in planRecipe().
  // SEKUNDAER (R19): der Fuss von Leseblatt und Detailspalte traegt
  // Bearbeiten als den EINEN Primaerknopf (withPrimaryEdit); zwei gefuellte
  // Knoepfe in einer Ansicht stritten um die Hauptaktion.
  if (mayPlanRecipe()) {
    const addToMeals = document.createElement('button');
    addToMeals.className = 'btn btn--secondary';
    addToMeals.type = 'button';
    addToMeals.dataset.action = 'add-to-meals';
    addToMeals.dataset.id = String(recipe.id);
    addToMeals.textContent = t('recipes.addToMeals');
    detailActions.appendChild(addToMeals);
  }

  const addToShopping = shoppingTransferButton(recipe, ingredients);
  if (addToShopping) detailActions.appendChild(addToShopping);

  const takeFromPantry = pantryTakeButton(recipe, ingredients);
  if (takeFromPantry) detailActions.appendChild(takeFromPantry);

  const recipeHref = externalHref(recipe.recipe_url);
  if (recipeHref) {
    const link = document.createElement('a');
    link.className = 'btn btn--ghost';
    link.href = recipeHref;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.insertAdjacentHTML('beforeend',
      '<i data-lucide="external-link" class="icon-md" aria-hidden="true"></i>');
    const linkLabel = document.createElement('span');
    linkLabel.textContent = t('recipes.openLink');
    link.appendChild(linkLabel);
    detailActions.appendChild(link);
  }

  // Bei `read` ohne Einkaufsrecht und ohne Link bliebe eine leere Leiste.
  if (detailActions.childNodes.length) detail.appendChild(detailActions);
}

/* ABSCHNITTSKOEPFE, DIE MAN ANSPRINGEN KANN (Re-Critique 2026-09-27, W2).
 *
 * Zutaten und Notizen standen als zwei gleich graue 17px-Bloecke untereinander,
 * ohne Wort dafuer, was sie sind - das Detail las sich wie ein Formular-Nachdruck,
 * nicht wie ein Rezept, und die Ueberschriften-Navigation eines Screenreaders
 * fand darin nichts. Jetzt traegt jeder Abschnitt eine echte Ueberschrift in der
 * Bereichsrolle (`u-section-title u-compact`, typography.css). Eine Stufe unter
 * dem Rezepttitel: der ist im Aufklapper wie in der Detailspalte ein <h2>
 * (`recipe-row__heading`, `detailPaneHeaderEl`). Die Worte sind die Feldnamen
 * des Formulars - dieselbe Sache heisst an beiden Stellen gleich. */
function detailSectionEl(title, { headExtraHtml = '' } = {}) {
  const section = document.createElement('section');
  section.className = 'recipe-detail__section';
  const heading = document.createElement('h3');
  heading.className = 'recipe-detail__section-title u-section-title u-compact';
  heading.textContent = title;
  if (!headExtraHtml) {
    section.appendChild(heading);
    return section;
  }
  // Ueberschrift plus Werkzeug in EINER Zeile (Portionen-Stepper, R24 E12).
  const head = document.createElement('div');
  head.className = 'recipe-detail__section-head';
  head.appendChild(heading);
  head.insertAdjacentHTML('beforeend', headExtraHtml);
  section.appendChild(head);
  return section;
}

/**
 * Der Zutaten-Abschnitt als EIN Element mit Rezept-ID, damit eine geaenderte
 * Zuordnung ihn an beiden Orten (Aufklapper und Detailspalte) als Ganzes neu
 * bauen kann - samt Sammelknopf, dessen Zahl sich mitaendert.
 */
function ingredientsSectionEl(recipe) {
  const ingredients = recipe.ingredients ?? [];
  // PORTIONEN NEBEN DER UEBERSCHRIFT (R24, E12): „Zutaten ... Portionen − 4 +".
  // Der Stepper rechnet die Mengen darunter live um; ohne gespeicherte
  // Portionen in Vielfachen (utils/servings-stepper.js).
  const factor = chosenFactor(recipe);
  const section = detailSectionEl(t('recipes.ingredientsLabel'), {
    headExtraHtml: servingsStepperHtml({
      id: `recipe-servings-${recipe.id}-${++_stepperSeq}`,
      base: recipe.servings ?? null,
      value: chosenServings(recipe),
    }),
  });
  section.classList.add('recipe-detail__ingredients-section');
  section.dataset.recipeId = String(recipe.id);
  const ul = document.createElement('ul');
  ul.className = 'recipe-detail__ingredients';
  for (const ing of ingredients) {
    const item = document.createElement('li');
    item.className = 'recipe-detail__ingredient';
    const label = document.createElement('span');
    label.className = 'recipe-detail__ingredient-name';
    // DIE MENGE HAT IHRE EIGENE SPALTE (Critique R18): rechtsbuendig und in
    // gleich breiten Ziffern vor dem Namen, sodass "200 g", "1 EL" und "2"
    // an EINER Kante enden und die Namen an einer beginnen. Vorher stand sie
    // im selben Text ("200 g · Mehl") - jede Zeile begann woanders. Die Zelle
    // steht auch ohne Menge da (leer), damit der Name seine Spalte haelt.
    const quantity = document.createElement('span');
    quantity.className = 'recipe-detail__ingredient-quantity';
    quantity.dataset.quantity = ing.quantity ?? '';
    quantity.textContent = scaleQuantityText(ing.quantity ?? '', factor) ?? '';
    item.appendChild(quantity);
    label.textContent = ing.name;
    item.appendChild(label);
    // Die Einkaufskategorie steht sonst NUR im Formular. Bei `read` deshalb
    // hier, wo der Tipp landet (Regel 9) - als Text, nicht als Auswahl.
    // IM Namen statt als drittes Kind: die Zeile verteilt ihre Kinder auf die
    // beiden Raender (Zutat links, Zuordnung rechts, recipes.css).
    if (readOnly() && ing.category) {
      const category = document.createElement('span');
      category.className = 'recipe-detail__ingredient-category';
      category.textContent = categoryLabel(ing.category);
      label.append(' ', category);
    }
    item.appendChild(pantryMatchEl(recipe, ing));
    ul.appendChild(item);
  }
  section.appendChild(ul);
  const bulk = pantryMatchBulkEl(recipe);
  if (bulk) section.appendChild(bulk);
  return section;
}

/**
 * Rechnet die Mengen jedes Zutaten-Abschnitts dieses Rezepts um (Spalte und
 * offenes Blatt) - im Platz, ohne Neubau: der Fokus bleibt auf dem Stepper.
 */
function rescaleIngredientSections(recipe, value, factor) {
  const sel = `.recipe-detail__ingredients-section[data-recipe-id="${CSS.escape(String(recipe.id))}"]`;
  for (const section of document.querySelectorAll(sel)) {
    const stepper = section.querySelector('[data-servings-stepper]');
    if (stepper && Number(stepper.dataset.value) !== value) setServingsValue(stepper, value);
    for (const cell of section.querySelectorAll('.recipe-detail__ingredient-quantity')) {
      cell.textContent = scaleQuantityText(cell.dataset.quantity ?? '', factor) ?? '';
    }
  }
}

/** Baut jeden Zutaten-Abschnitt dieses Rezepts neu (Aufklapper + Spalte). */
function renderIngredientSections(recipe) {
  const sections = _container?.querySelectorAll(
    `.recipe-detail__ingredients-section[data-recipe-id="${CSS.escape(String(recipe.id))}"]`) ?? [];
  for (const el of sections) el.replaceWith(ingredientsSectionEl(recipe));
  if (sections.length && window.lucide) window.lucide.createIcons({ el: _container });
  syncPantryTakeButton(recipe);
}

/**
 * „Aus dem Vorrat nehmen" steht nur da, wo eine Zutat zugeordnet ist
 * (pantryTakeButton). Die Zuordnung zeichnet aber nur die Zutatenliste neu,
 * nicht die Leiste darunter - ohne diesen Abgleich erschiene der Knopf nach der
 * ersten Zuordnung erst beim naechsten Oeffnen des Details (und ginge nach der
 * letzten nicht weg). Ein Knopf, der schon steht, bleibt (samt `disabled`).
 * @param {any} recipe
 */
function syncPantryTakeButton(recipe) {
  const bars = _container?.querySelectorAll(
    `.recipe-detail__actions[data-recipe-id="${CSS.escape(String(recipe.id))}"]`) ?? [];
  for (const bar of bars) {
    const current = bar.querySelector('[data-action="take-from-pantry"]');
    const wanted = pantryTakeButton(recipe, recipe.ingredients ?? []);
    if (current && !wanted) current.remove();
    if (current || !wanted) continue;
    // Vor dem Link zur Quelle, wie beim ersten Zeichnen (fillRecipeDetail).
    const link = bar.querySelector('a.btn');
    if (link) bar.insertBefore(wanted, link);
    else bar.appendChild(wanted);
  }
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
function pantryAccess() {
  if (window.yuvomi?.isModuleDisabled?.('pantry')) return 'none';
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
function mayMatchIngredient(recipeId) {
  return pantryAccess() === 'write' && mayWritePath(`/recipes/${recipeId}/ingredient-match`);
}

/**
 * Der Zuordnungs-Zustand einer Zutat als Element.
 *
 * Bei `read` bleibt der ZUSTAND stehen und nur die HANDLUNG geht (die Regel aus
 * #467): ein Mitglied, das den Vorrat nur ansehen darf, sieht die Zuordnung,
 * kann sie aber nicht aendern. Bei `none` steht hier gar nichts - wer den
 * Vorrat nicht sehen darf, erfaehrt auch nicht, dass es dort eine Zeile gibt.
 *
 * NUR DIE BESTEHENDE ZUORDNUNG STEHT AN DER ZEILE (Re-Critique 2026-09-27, W2).
 * Hier stand an jeder offenen Zutat „Nicht zugeordnet" - sechsmal je Rezept,
 * unterstrichen, lauter als die Menge. Die Zuordnung ist ein Werkzeug fuer den
 * Vorrat, kein Zustand des Rezepts; ihr Fehlen ist der Normalfall und braucht
 * kein Wort je Zeile. Der Weg dorthin steht EINMAL unter der Liste
 * (`pantryMatchBulkEl`). Das Wort „fehlt" bleibt weiter ausgeschlossen (Kopf
 * dieses Abschnitts): wo nichts steht, behauptet die Zeile auch nichts.
 */
function pantryMatchEl(recipe, ing) {
  const access = pantryAccess();
  if (access === 'none') return document.createDocumentFragment();

  const matched = Boolean(ing.pantry_product_id);
  if (!matched) return document.createDocumentFragment();
  const text = ing.pantry_product_name;

  if (!mayMatchIngredient(recipe.id)) {
    const span = document.createElement('span');
    span.className = 'recipe-detail__ingredient-match';
    span.textContent = text;
    return span;
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'recipe-detail__ingredient-match';
  btn.dataset.action = 'match-ingredient';
  btn.dataset.id = String(recipe.id);
  btn.dataset.ingredient = ing.name;
  btn.textContent = text;
  // Der sichtbare Text ist der Zustand, nicht die Handlung - deshalb sagt das
  // Zugaengliche-Name-Feld, was der Knopf TUT, und nennt die Zutat dazu: in
  // einer Liste aus acht Zutaten waere „Zuordnen" achtmal derselbe Name.
  btn.setAttribute('aria-label', t('recipes.ingredientMatchAction', { name: ing.name }));
  return btn;
}

/**
 * DER EINE WEG ZU DEN OFFENEN ZUORDNUNGEN: ein stiller Knopf unter der Liste,
 * der sagt, wie viele Zutaten noch keine Vorratszeile haben, und sie in EINEM
 * Dialog zuordnen laesst. Nur fuer Konten, die den Vorrat schreiben duerfen -
 * Nur-Lesende sehen die bestehenden Zuordnungen und keine Handlung (#467).
 * `null`, wenn es nichts zu tun gibt.
 */
/**
 * Die offenen Zutaten eines Rezepts, je Schreibweise EINE (#1448, Teil 4): die
 * Zuordnung gilt fuer die Schreibweise, zwei gleich geschriebene Zutaten waeren
 * zwei Auswahlfelder fuer dieselbe Frage, und das zuletzt gespeicherte gewaenne
 * still. Die erste in der Liste steht fuer sie.
 * @param {{ ingredients?: any[] }} recipe
 */
function openMatchIngredients(recipe) {
  const seen = new Set();
  return (recipe.ingredients ?? []).filter((ing) => {
    if (ing.pantry_product_id) return false;
    const key = ingredientMatchKey(ing.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function pantryMatchBulkEl(recipe) {
  if (!mayMatchIngredient(recipe.id)) return null;
  const open = openMatchIngredients(recipe);
  if (!open.length) return null;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn btn--ghost recipe-detail__match-open';
  btn.dataset.action = 'match-ingredients';
  btn.dataset.id = String(recipe.id);
  btn.insertAdjacentHTML('beforeend', '<i data-lucide="link" class="icon-md" aria-hidden="true"></i>');
  const label = document.createElement('span');
  label.textContent = t('recipes.ingredientMatchOpen', { count: open.length });
  btn.appendChild(label);
  return btn;
}

/**
 * Die Produkte des Haushalts aus der Antwort von GET /pantry, fuer die Auswahl
 * (#1448, Teil 4): je Produkt Name, Einheit, Summe und die Orte seiner Chargen.
 * Ein Produkt ohne Charge steht mit 0 darin - es ueberlebt seine letzte
 * Packung, und eine Zuordnung darauf bleibt richtig.
 * @param {{ data?: Array<{ product_id?: number|null, location_id?: number|null, location_name?: string|null }>, products?: Array<{ id: number, name: string, unit: string, total_quantity?: number }> }} body
 * @returns {Array<{ id: number, name: string, unit: string, total: number, places: Array<string|null> }>}
 */
function pantryChoices(body) {
  /** @type {Map<number, Map<string, string|null>>} */
  const places = new Map();
  for (const batch of body?.data ?? []) {
    if (batch.product_id == null) continue;
    if (!places.has(batch.product_id)) places.set(batch.product_id, new Map());
    places.get(batch.product_id)?.set(String(batch.location_id ?? 'none'), batch.location_name ?? null);
  }
  return (body?.products ?? []).map((product) => ({
    id: product.id,
    name: product.name,
    unit: product.unit,
    total: Number(product.total_quantity) || 0,
    places: [...(places.get(product.id)?.values() ?? [])],
  }));
}

/**
 * Ein Produkt im Auswahlfeld, wie die Produktzeile im Vorrat es sagt:
 * "Milch · 2 l insgesamt · 2 Orte", mit einem Ort "Milch · 1 l · Kühlschrank",
 * ohne Charge "Zahnpasta · 0 Stück".
 * @param {{ name: string, unit: string, total: number, places: Array<string|null> }} product
 */
function pantryOptionLabel(product) {
  const quantity = pantryQuantityLabel(product.total, product.unit, {
    t, formatNumber: (/** @type {number} */ n) => getNumberFormat({ maximumFractionDigits: 2 }).format(n),
  });
  const teile = [product.name];
  if (product.places.length > 1) {
    teile.push(t('pantry.productTotal', { quantity }), t('pantry.productPlaces', { count: product.places.length }));
  } else {
    teile.push(quantity);
    if (product.places.length === 1) {
      const place = product.places[0];
      teile.push(place ? locationLabel(place) : t('pantry.unlocated'));
    }
  }
  return teile.join(' · ');
}

/**
 * Die Optionen EINER Vorrats-Auswahl: "nicht zugeordnet" und je Produkt sein
 * Name samt Menge und Ort. Ein Helfer fuer jede Auswahl - Einzel- und
 * Sammeldialog und den Neuaufbau nach "das gewaehlte Produkt gibt es nicht
 * mehr", damit sie nicht auseinanderlaufen.
 * @param {Array<{ id: number, name: string, unit: string, total: number, places: Array<string|null> }>} products
 * @param {number|null} [selectedId]
 */
function pantrySelectOptionsHtml(products, selectedId = null) {
  return `<option value="">${esc(t('recipes.ingredientMatchNone'))}</option>${products.map((product) => `<option value="${esc(String(product.id))}"${
    product.id === selectedId ? ' selected' : ''
  }>${esc(pantryOptionLabel(product))}</option>`).join('')}`;
}

/**
 * Die Antwort einer Zuordnung in den geladenen Stand tragen: an JEDE Zutat
 * jedes Rezepts mit derselben Schreibweise (#1448, Teil 4) - die Zuordnung
 * gilt fuer den Haushalt, und die Seite soll das zeigen, ohne die Liste neu
 * zu laden. `own` ist die Zutat des Dialogs, falls der Stand sie inzwischen
 * durch ein frisches Objekt ersetzt hat. Gibt die betroffenen Rezepte zurueck.
 * @param {{ ingredient_key?: string, pantry_product_id: number|null, pantry_product_name: string|null, pantry_item_id?: number|null, pantry_item_name?: string|null }} data
 * @param {any} own
 */
function applyHouseholdMatch(data, own) {
  const key = data.ingredient_key ?? ingredientMatchKey(own?.name ?? '');
  const fields = {
    pantry_product_id: data.pantry_product_id ?? null,
    pantry_product_name: data.pantry_product_name ?? null,
    pantry_item_id: data.pantry_item_id ?? null,
    pantry_item_name: data.pantry_item_name ?? null,
  };
  if (own) Object.assign(own, fields);
  /** @type {any[]} */
  const touched = [];
  for (const recipe of /** @type {any[]} */ (state.recipes)) {
    let hit = false;
    for (const ing of recipe.ingredients ?? []) {
      if (ingredientMatchKey(ing.name) !== key) continue;
      Object.assign(ing, fields);
      hit = true;
    }
    if (hit) touched.push(recipe);
  }
  return touched;
}

/**
 * Die im Dialog GEWAEHLTE Vorratszeile ist weg (#1909): der Dialog bleibt mit
 * seiner Auswahl offen, jede Auswahl bekommt den aktuellen Vorrat. Eine Wahl,
 * die es noch gibt, bleibt stehen; eine weggefallene steht danach auf "nicht
 * zugeordnet", und die erste davon traegt den Fokus. Scheitert das Nachladen,
 * bleibt die Auswahl, wie sie war - der Satz steht schon da.
 *
 * @param {HTMLSelectElement[]} selects
 */
async function offerCurrentPantryItems(selects) {
  let items;
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    console.warn('[Recipes] pantry reload failed:', err);
    return;
  }
  const present = new Set(items.map((item) => String(item.id)));
  let focusTarget = null;
  for (const select of selects) {
    const chosen = String(select.value ?? '');
    select.replaceChildren();
    select.insertAdjacentHTML('beforeend', pantrySelectOptionsHtml(items));
    const keep = chosen !== '' && present.has(chosen);
    select.value = keep ? chosen : '';
    if (!keep && chosen !== '' && !focusTarget) focusTarget = select;
  }
  focusTarget?.focus();
}

async function openPantryMatchModal(recipe, ingredientName) {
  // Zweite Linie hinter dem Markup, VOR dem Laden des Vorrats.
  if (!mayMatchIngredient(recipe.id)) return;
  const ing = (recipe.ingredients ?? []).find((i) => i.name === ingredientName);
  if (!ing) return;

  let items = [];
  const owner = _container;
  // Kommt der Vorrat erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht die Zuordnung nicht mehr auf (#1997).
  const context = captureOpenContext();
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    reportError(err, { owner, fallbackKey: 'recipes.ingredientMatchLoadError' });
    return;
  }
  if (!isModalContextCurrent(context)) return;

  openSharedModal({
    title: t('recipes.ingredientMatchTitle', { name: ingredientName }),
    size: 'sm',
    content: `
      <p class="form-hint">${t('recipes.ingredientMatchHint')}</p>
      ${items.length ? `
        <div class="form-group">
          <label class="form-label" for="pantry-match-select">${t('recipes.ingredientMatchLabel')}</label>
          <select id="pantry-match-select" class="form-input">
            ${pantrySelectOptionsHtml(items, ing.pantry_product_id ?? null)}
          </select>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-match-cancel" type="button">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="pantry-match-save" type="button">${t('common.save')}</button>
        </div>
      ` : `
        <p class="form-hint">${t('recipes.ingredientMatchEmpty')}</p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-match-cancel" type="button">${t('common.close')}</button>
        </div>
      `}
    `,
    onSave(panel) {
      panel.querySelector('#pantry-match-cancel')?.addEventListener('click', () => closeSharedModal());
      panel.querySelector('#pantry-match-save')?.addEventListener('click', async () => {
        const raw = panel.querySelector('#pantry-match-select')?.value ?? '';
        const pantryProductId = raw === '' ? null : Number(raw);
        // Die Rechte koennen sich aendern, waehrend der Dialog offen steht.
        if (!mayMatchIngredient(recipe.id)) return;
        const dialog = captureModalContext();
        const owner = _container;
        try {
          const res = await api.put(`/recipes/${recipe.id}/ingredient-match`, {
            name: ingredientName,
            pantryProductId,
          });
          // Den geladenen Stand nachziehen statt neu zu holen: die Antwort
          // traegt die Felder, die sich geaendert haben - an jeder Zutat mit
          // derselben Schreibweise, in jedem geladenen Rezept.
          const touched = applyHouseholdMatch(res.data, ing);
          // force: der Schreibvorgang ist durch, eine Verwerfen-Frage waere
          // eine Frage nach etwas, das schon gespeichert ist. `context`: nur
          // DIESEN Dialog - einen inzwischen geoeffneten anderen laesst die
          // spaete Antwort stehen, samt allem, was darin getippt ist (#1997).
          const ownDialog = isOwnModalOpen(dialog);
          closeSharedModal({ force: true, context: dialog });
          window.yuvomi?.showToast(
            pantryProductId === null ? t('recipes.ingredientMatchCleared') : t('recipes.ingredientMatchSaved'),
            'success',
          );
          // Seite verlassen (oder neu betreten): nichts zeichnen, keinen Fokus
          // ziehen - wie reportError.
          if (!stillShown(owner)) return;
          // NUR DEN ZUTATEN-ABSCHNITT NEU BAUEN, kein renderRecipeList(): das
          // Zutaten-Detail ist gerade aufgeklappt, und ein Neuaufbau der Liste
          // klappte es zu - der Nutzer stuende nach dem Speichern vor der
          // geschlossenen Zeile, aus der er kam.
          //
          // Die Zutat steht an ZWEI Stellen - im Aufklapper der Zeile und in
          // der Detailspalte. Beide ziehen nach, sonst zeigte der Aufklapper
          // nach dem naechsten Schmalerziehen den alten Stand. Als ganzer
          // Abschnitt, weil der Sammelknopf darunter seine Zahl mitaendert.
          // Und jedes andere Rezept mit derselben Schreibweise, das gerade
          // aufgeklappt steht.
          renderIngredientSections(recipe);
          for (const other of touched) if (other !== recipe) renderIngredientSections(other);
          // Der Ausloeser ist mit dem Abschnitt ersetzt: den Fokus auf seinen
          // Nachfolger tragen (gleiches data-action/data-id) - nur, wenn es
          // dieser Dialog war, der eben zuging. Sonst gehoert der Fokus dem,
          // was der Nutzer inzwischen tut.
          if (ownDialog) refocusAfterRender();
        } catch (err) {
          if (isSelectedPantryItemGone(err)) {
            window.yuvomi?.showToast(errorSentence(err), 'danger');
            // Wie reportError: nur, solange Seite und Dialog noch dieselben sind.
            if (!stillShown(owner) || !isModalContextCurrent(dialog)) return;
            await offerCurrentPantryItems([panel.querySelector('#pantry-match-select')].filter(Boolean));
            return;
          }
          reportError(err, { owner, dialog, recipeId: recipe.id, recipeRef: recipe, ingredientName });
        }
      });
    },
  });
}

/**
 * Alle offenen Zuordnungen eines Rezepts in EINEM Dialog: je Zutat ein
 * Auswahlfeld, beschriftet mit der Zutat. Gespeichert wird nur, was sich
 * geaendert hat, Zutat fuer Zutat ueber denselben Endpunkt wie der
 * Einzeldialog - er kennt keine Sammelform, und eine eigene waere eine zweite
 * Fassung derselben Regel (Yuvomi raet nichts, es gilt nur Bestaetigtes).
 */
async function openPantryBulkMatchModal(recipe) {
  if (!mayMatchIngredient(recipe.id)) return;
  const open = openMatchIngredients(recipe);
  if (!open.length) return;

  let items = [];
  const owner = _container;
  // Kommt der Vorrat erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht die Zuordnung nicht mehr auf (#1997).
  const context = captureOpenContext();
  try {
    items = pantryChoices(await api.get('/pantry'));
  } catch (err) {
    reportError(err, { owner, fallbackKey: 'recipes.ingredientMatchLoadError' });
    return;
  }
  if (!isModalContextCurrent(context)) return;
  const fields = open.map((ing, i) => `
        <div class="form-group">
          <label class="form-label" for="pantry-bulk-match-${i}">${esc(ing.quantity ? `${ing.quantity} · ${ing.name}` : ing.name)}</label>
          <select id="pantry-bulk-match-${i}" class="form-input" data-ingredient-index="${i}">
            ${pantrySelectOptionsHtml(items)}
          </select>
        </div>`).join('');

  openSharedModal({
    title: t('recipes.ingredientMatchBulkTitle'),
    size: 'sm',
    content: `
      <p class="form-hint">${t('recipes.ingredientMatchBulkHint')}</p>
      ${items.length ? `${fields}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-bulk-match-cancel" type="button">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="pantry-bulk-match-save" type="button">${t('common.save')}</button>
        </div>
      ` : `
        <p class="form-hint">${t('recipes.ingredientMatchEmpty')}</p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button class="btn btn--secondary" id="pantry-bulk-match-cancel" type="button">${t('common.close')}</button>
        </div>
      `}
    `,
    onSave(panel) {
      panel.querySelector('#pantry-bulk-match-cancel')?.addEventListener('click', () => closeSharedModal());
      const save = panel.querySelector('#pantry-bulk-match-save');
      save?.addEventListener('click', async () => {
        const chosen = [...panel.querySelectorAll('select[data-ingredient-index]')]
          .filter((sel) => sel.value !== '')
          .map((sel) => ({ ing: open[Number(sel.dataset.ingredientIndex)], pantryProductId: Number(sel.value) }));
        if (!chosen.length) { closeSharedModal({ force: true }); return; }
        if (!mayMatchIngredient(recipe.id)) return;
        save.disabled = true;
        let saved = 0;
        // Die Zutat, an der ein Fehler haengt: "gibt es nicht mehr" nimmt sie
        // aus dem Stand (reportError).
        let current = null;
        // Andere Rezepte mit derselben Schreibweise ziehen mit (#1448, Teil 4).
        const touched = new Set();
        const dialog = captureModalContext();
        const owner = _container;
        try {
          for (const { ing, pantryProductId } of chosen) {
            current = ing;
            const res = await api.put(`/recipes/${recipe.id}/ingredient-match`, { name: ing.name, pantryProductId });
            for (const other of applyHouseholdMatch(res.data, ing)) touched.add(other);
            saved += 1;
          }
          // Wie im Einzeldialog: nur diesen Dialog schliessen, nur auf dieser
          // Seite zeichnen und den Fokus nur zurueckgeben, wenn er es war (#1997).
          const ownDialog = isOwnModalOpen(dialog);
          closeSharedModal({ force: true, context: dialog });
          window.yuvomi?.showToast(t('recipes.ingredientMatchSaved'), 'success');
          if (!stillShown(owner)) return;
          renderIngredientSections(recipe);
          for (const other of touched) if (other !== recipe) renderIngredientSections(other);
          if (ownDialog) refocusAfterRender();
        } catch (err) {
          // Was bis zum Fehler gespeichert ist, bleibt gespeichert und steht
          // gleich in der Liste; der Dialog bleibt fuer den Rest offen.
          if (saved && stillShown(owner)) {
            renderIngredientSections(recipe);
            for (const other of touched) if (other !== recipe) renderIngredientSections(other);
          }
          save.disabled = false;
          if (isSelectedPantryItemGone(err)) {
            window.yuvomi?.showToast(errorSentence(err), 'danger');
            // Wie reportError: nur, solange Seite und Dialog noch dieselben sind.
            if (!stillShown(owner) || !isModalContextCurrent(dialog)) return;
            await offerCurrentPantryItems([...panel.querySelectorAll('select[data-ingredient-index]')]);
            return;
          }
          reportError(err, { owner, dialog, recipeId: recipe.id, recipeRef: recipe, ingredientName: current?.name ?? null });
        }
      });
    },
  });
}

/* ENTFERNT: openRecipeReadModal (Nur-Lese-Modal fürs Kochen, Audit A1-21).
 *
 * Es zeigte volle Zutatenliste, Notizen und Link - genau das, was jetzt das
 * Aufklapp-Detail der Zeile zeigt, nur ohne Kontextverlust, ohne Overlay und
 * ohne einen zweiten Weg zur selben Information (Kriterium aus distill:
 * „wenn es woanders steht, wiederhole es nicht"). Sein Auslöser war zusätzlich
 * eine Karte mit role="button", die Buttons enthielt.
 *
 * Der Zweck bleibt erfüllt: Lesen erzwingt weiter kein Bearbeiten-Formular. Das
 * Herkunfts-Badge, das hier stand, sitzt jetzt in der Zeilenüberschrift selbst -
 * sichtbar, bevor man überhaupt aufklappt (siehe sourceBadge() weiter oben).
 */

/**
 * Fuss des Rezept-Dialogs nach dem Kanon `[Loeschen links] ... [Abbrechen]
 * [Primaer]` (R8 H10). Loeschen gab es bis dahin nur im Detailkopf und im
 * Zeilenmenue. Gespiegelte Rezepte bleiben ohne: sie gehoeren dem Provider,
 * dieselbe Regel wie in `ROW_ACTIONS`.
 */
function recipeModalFooterHtml(isEdit, recipe) {
  const canDelete = isEdit && recipe?.source === 'native';
  return `
      <div class="modal-panel__footer modal-panel__footer--plain">
        ${canDelete ? `<button type="button" class="btn btn--danger-outline" id="recipe-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}</button>` : ''}
        <button class="btn btn--secondary" id="recipe-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="recipe-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>`;
}

function openRecipeModal(mode, recipe = null) {
  // Der Riegel steht VOR jeder Vorbereitung, und er steht HIER, weil FAB,
  // Leerzustand, Zeile, Ueberlaufmenue und Detailkopf alle diesen Weg nehmen.
  // Eine eigene Leseansicht geht nicht auf: die ist der Aufklapper der Zeile
  // bzw. die Detailspalte (siehe readOnly()).
  if (readOnly()) return;
  const isEdit = mode === 'edit';

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('recipes.editRecipe') : t('recipes.addRecipe'),
    size: 'md',
    // Bearbeiten holt am Finger keine Tastatur (R23 D13, R24 S9).
    initialFocus: isEdit ? 'edit' : 'first-field',
    content: `
      <div class="form-group">
        <label class="form-label" for="recipe-title">${t('common.nameLabel')}${REQUIRED_MARK}</label>
        <input id="recipe-title" class="form-input" type="text" required placeholder="${t('recipes.titlePlaceholder')}">
      </div>
      <div class="form-group">
        <span class="form-label" id="recipe-meal-types-label">${t('meals.mealTypeLabel')}</span>
        <!-- UMSCHALT-CHIPS STATT CHECKBOX PLUS BADGE (Re-Critique 2026-09-28,
             A4 P2-7): jede Option trug eine native Checkbox UND ein Farbbadge -
             zwei Zeichen fuer eine Wahl; der Kanon fuehrt die native Checkbox
             fuer Mehrfachauswahl unter "Nicht mehr". -->
        <div class="recipe-meal-types" id="recipe-meal-types" role="group" aria-labelledby="recipe-meal-types-label">
          ${mealTypeOptions().map((option) => `
            <button type="button" class="filter-chip recipe-meal-types__chip" data-meal-type="${option.key}" aria-pressed="false">${esc(option.label)}</button>
          `).join('')}
          <input type="hidden" id="recipe-meal-types-value" value="">
        </div>
      </div>
      <div class="form-group recipe-servings-field">
        <label class="form-label" for="recipe-servings">${t('recipes.servingsLabel')}</label>
        <input id="recipe-servings" class="form-input" type="number" min="1" max="99" step="1" inputmode="numeric"
               aria-describedby="recipe-servings-hint">
        <p class="form-hint" id="recipe-servings-hint">${esc(t('recipes.servingsHint'))}</p>
      </div>
      <div class="form-group">
        <label class="form-label">${t('recipes.ingredientsLabel')}</label>
        <div class="recipe-ingredient-list" id="recipe-ingredient-list"></div>
        <button class="btn btn--secondary recipe-add-ingredient" type="button" id="recipe-add-ingredient"><i data-lucide="plus" class="icon-md" aria-hidden="true"></i>${t('meals.addIngredient')}</button>
      </div>
      ${advancedSection(`
        <div class="form-group">
          <label class="form-label" for="recipe-notes">${t('recipes.notesLabel')}</label>
          <textarea id="recipe-notes" class="form-input" rows="3" placeholder="${t('recipes.notesPlaceholder')}"></textarea>
        </div>
        ${/* Ein eigenes Bild (#1059, Schritt 2) - fuer gespiegelte Rezepte
            * ausgeblendet: die sind hier ohnehin schreibgeschuetzt, ihr Inhalt
            * gehoert dem Provider. */ ''}
        <div class="form-group" id="recipe-image-group"${isEdit && recipe?.source !== 'native' ? ' hidden' : ''}>
          <label class="form-label">${t('recipes.imageLabel')}</label>
          <div class="recipe-image-editor">
            <button type="button" class="recipe-image-preview" id="recipe-image-preview"
                    aria-label="${esc(t('recipes.imageLabel'))}"></button>
            <input class="sr-only" id="recipe-image" type="file" accept="image/png,image/jpeg,image/webp"
                   aria-label="${esc(t('recipes.imageLabel'))}" tabindex="-1">
            <button type="button" class="btn btn--secondary btn--sm" id="recipe-image-pick">${t('recipes.imageChoose')}</button>
            <button type="button" class="btn btn--ghost btn--sm" id="recipe-image-remove">${t('recipes.imageRemove')}</button>
          </div>
          <p class="form-hint">${t('recipes.imageHint')}</p>
        </div>
        <div class="form-group">
          <label class="form-label" for="recipe-url">${t('recipes.urlLabel')}</label>
          <input id="recipe-url" class="form-input" type="url" placeholder="${t('recipes.urlPlaceholder')}">
        </div>`,
        { open: isEdit && (!!recipe.notes || !!recipe.recipe_url), hint: t('recipes.moreDetailsHint') })}
      ${recipeModalFooterHtml(isEdit, recipe)}
    `,
    onSave(panel) {
      panel.querySelector('#recipe-title').value = isEdit ? recipe.title : '';
      panel.querySelector('#recipe-notes').value = isEdit && recipe.notes ? recipe.notes : '';
      panel.querySelector('#recipe-url').value = isEdit && recipe.recipe_url ? recipe.recipe_url : '';
      panel.querySelector('#recipe-servings').value = isEdit && recipe.servings ? String(recipe.servings) : '';

      /* BILD (#1059, Schritt 2) - dasselbe Vorgehen wie beim Gegenstandsfoto:
       * Auswahl, Zuschnitt und Groessenpruefung macht `pickCroppedImage`.
       *
       * `bildStand` traegt DREI Zustaende, und die dritte ist der Grund fuer die
       * Fallunterscheidung beim Speichern: `undefined` heisst "nicht angefasst"
       * (der Server laesst das gespeicherte Bild stehen), `null` heisst "entfernt",
       * eine Data-URL heisst "das hier". Ohne den Unterschied schickte jedes
       * Speichern eines bebilderten Rezepts entweder null (Bild weg) oder muesste
       * die ganze Data-URL erneut hochladen. */
      let bildStand;
      const bildVorschau = panel.querySelector('#recipe-image-preview');
      const bildInput = panel.querySelector('#recipe-image');
      const zeigeBild = () => {
        if (!bildVorschau) return;
        bildVorschau.replaceChildren();
        // Beim Bearbeiten kommt das gespeicherte Bild ueber die Route, nicht aus
        // den Listendaten - dort steht nur das Flag (die Data-URL waere zu gross).
        const quelle = bildStand !== undefined
          ? bildStand
          : (isEdit && recipe?.has_own_image ? `/api/v1/recipes/${recipe.id}/image` : null);
        if (quelle) {
          const img = document.createElement('img');
          img.className = 'recipe-image-preview__img';
          img.src = quelle;
          img.alt = '';
          bildVorschau.appendChild(img);
        } else {
          bildVorschau.insertAdjacentHTML('beforeend', '<i data-lucide="image-plus" class="icon-md" aria-hidden="true"></i>');
          if (window.lucide) window.lucide.createIcons({ el: bildVorschau });
        }
      };
      zeigeBild();
      bildVorschau?.addEventListener('click', () => bildInput?.click());
      panel.querySelector('#recipe-image-pick')?.addEventListener('click', () => bildInput?.click());
      bildInput?.addEventListener('change', async (e) => {
        const datei = e.target.files?.[0];
        // Sofort zuruecksetzen: sonst feuert dieselbe Datei nach einem
        // abgebrochenen Zuschnitt kein zweites `change`.
        e.target.value = '';
        let ImageProblemType = null;
        try {
          const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.js');
          ImageProblemType = ImageProblem;
          const zugeschnitten = await pickCroppedImage(datei, {
            messageKeys: { dataTooLarge: 'recipes.imageTooLarge' },
          });
          if (zugeschnitten === undefined) return; // abgebrochen
          bildStand = zugeschnitten;
          zeigeBild();
        } catch (err) {
          // Die Pruefung des Bildes sagt ihren Satz; jeder andere Wurf (ein
          // Ladefehler, ein Programmfehler) den allgemeinen, nie seinen
          // eigenen, unuebersetzten Text (#1909).
          window.yuvomi?.showToast(
            ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
            'danger',
          );
        }
      });
      panel.querySelector('#recipe-image-remove')?.addEventListener('click', () => {
        bildStand = null;
        zeigeBild();
      });
      panel.dataset.bildGesetzt = '';
      panel._bildStand = () => bildStand;
      const selectedMealTypes = normalizeRecipeMealTypes(isEdit ? recipe.meal_types : RECIPE_MEAL_TYPE_KEYS);
      // Der Dialog vergleicht fuer "Aenderungen verwerfen?" die Werte seiner
      // Felder (modal.js); ein Knopf hat keinen. Das versteckte Feld traegt die
      // Auswahl als Wert - ohne es verwarf Schliessen eine geaenderte Auswahl still.
      const typesValue = panel.querySelector('#recipe-meal-types-value');
      const syncTypesValue = () => {
        typesValue.value = [...panel.querySelectorAll('#recipe-meal-types [aria-pressed="true"]')]
          .map((chip) => chip.dataset.mealType).join(',');
      };
      panel.querySelectorAll('#recipe-meal-types [data-meal-type]').forEach((chip) => {
        const setPressed = (on) => {
          chip.setAttribute('aria-pressed', String(on));
          chip.classList.toggle('filter-chip--active', on);
        };
        setPressed(selectedMealTypes.includes(chip.dataset.mealType));
        chip.addEventListener('click', () => {
          setPressed(chip.getAttribute('aria-pressed') !== 'true');
          syncTypesValue();
        });
      });
      syncTypesValue();

      const ingList = panel.querySelector('#recipe-ingredient-list');
      if (isEdit && recipe.ingredients?.length) {
        ingList.insertAdjacentHTML('beforeend', recipe.ingredients.map((i) => ingredientRowHTML({
          name: i.name,
          quantity: i.quantity ?? '',
          category: i.category ?? DEFAULT_CATEGORY_NAME,
          categories: mealCategories(),
        })).join(''));
      }

      panel.querySelector('#recipe-add-ingredient')?.addEventListener('click', () => {
        ingList.insertAdjacentHTML('beforeend', ingredientRowHTML({ categories: mealCategories() }));
        if (window.lucide) window.lucide.createIcons({ el: ingList });
      });

      ingList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action="remove-ingredient"]');
        if (!btn) return;
        btn.closest('.ingredient-row')?.remove();
      });

      panel.querySelector('#recipe-cancel')?.addEventListener('click', closeModal);
      panel.querySelector('#recipe-delete')?.addEventListener('click', () => {
        closeModal({ force: true });
        removeRecipe(recipe);
      });
      panel.querySelector('#recipe-save')?.addEventListener('click', () => saveRecipe(panel, mode, recipe));
      // Pflichtfelder melden sich beim Verlassen inline (geteiltes Muster).
      wireBlurValidation(panel);

      if (window.lucide) window.lucide.createIcons({ el: panel });
    },
  });
}

// Reicht `context` durch (#1997): ein Wrapper, der nur `force` weitergibt,
// schloesse nach einer spaeten Antwort wieder den Dialog, der gerade offen ist.
function closeModal({ force = false, context = null } = {}) {
  return closeSharedModal({ force, context });
}

async function saveRecipe(panel, mode, recipe) {
  // Die Rechte koennen sich aendern, waehrend der Dialog offen steht.
  if (readOnly()) return;
  const saveBtn = panel.querySelector('#recipe-save');
  const title = panel.querySelector('#recipe-title')?.value.trim() || '';
  const notes = panel.querySelector('#recipe-notes')?.value.trim() || null;
  const recipe_url = panel.querySelector('#recipe-url')?.value.trim() || null;
  const meal_types = [...panel.querySelectorAll('#recipe-meal-types [aria-pressed="true"]')].map((chip) => chip.dataset.mealType);

  if (!title) {
    // Fehler am Feld statt als ortloser Toast (geteiltes Muster, Critique P1).
    reportFieldError(panel.querySelector('#recipe-title'), t('common.nameRequired'));
    return;
  }

  // Portionen (R24, E12): leer heisst „nicht angegeben", sonst 1 bis 99.
  const servingsField = panel.querySelector('#recipe-servings');
  const servingsRaw = servingsField?.value.trim() ?? '';
  const servings = servingsRaw === '' ? null : Number(servingsRaw);
  if (servings !== null && (!Number.isInteger(servings) || servings < 1 || servings > 99)) {
    reportFieldError(servingsField, t('recipes.servingsInvalid'));
    return;
  }

  const ingredients = [];
  panel.querySelectorAll('.ingredient-row').forEach((row) => {
    const name = row.querySelector('.ingredient-row__name')?.value.trim() || '';
    const quantity = row.querySelector('.ingredient-row__qty')?.value.trim() || null;
    const category = row.querySelector('.ingredient-row__cat')?.value || DEFAULT_CATEGORY_NAME;
    if (name) ingredients.push({ name, quantity, category });
  });

  // Nur mitschicken, wenn der Nutzer das Bild angefasst hat: ein fehlendes Feld
  // laesst das gespeicherte stehen (#1059).
  const bildStand = panel._bildStand?.();
  const bildFeld = bildStand === undefined ? {} : { image_data: bildStand };

  saveBtn.disabled = true;
  const dialog = captureModalContext();
  const owner = _container;

  try {
    let createdId = null;
    if (mode === 'create') {
      const res = await api.post('/recipes', { title, notes, recipe_url, meal_types, servings, ingredients, ...bildFeld });
      state.recipes.push(res.data);
      createdId = res.data?.id ?? null;
    } else {
      const res = await api.put(`/recipes/${recipe.id}`, { title, notes, recipe_url, meal_types, servings, ingredients, ...bildFeld });
      // Neue Portionen: die Wahl des Steppers beginnt wieder bei der gespeicherten Zahl.
      state.servingsChoice.delete(recipe.id);
      const idx = state.recipes.findIndex((r) => r.id === recipe.id);
      if (idx >= 0) state.recipes[idx] = res.data;
    }

    // Nur diesen Dialog: einen inzwischen geoeffneten anderen laesst die
    // spaete Antwort stehen (#1997).
    closeModal({ force: true, context: dialog });
    renderRecipeList({ repaint: true });
    // In der Spalte steht das neue Rezept gleich rechts - wie eine neue Notiz
    // in Notizen. Darunter bleibt die Liste, wie sie war.
    if (createdId != null) selectOwnRecipe(createdId);
    window.yuvomi?.showToast(mode === 'create' ? t('recipes.created') : t('recipes.updated'), 'success');
  } catch (err) {
    saveBtn.disabled = false;
    reportError(err, { owner, dialog, recipeId: mode === 'create' ? null : recipe.id });
  }
}

// --------------------------------------------------------
// Zutaten → Einkaufsliste
// --------------------------------------------------------

/**
 * Übernimmt die Zutaten eines Rezepts auf eine Einkaufsliste. Bei genau einer
 * Liste ohne Rückfrage, sonst über die geteilte Auswahl - dasselbe Muster wie
 * transferMeal() im Essensplan, damit sich der Weg in beiden Modulen gleich
 * anfühlt. Der Server überspringt Zutaten, die schon unabgehakt auf der Liste
 * liegen; die Rückmeldung nennt beide Zahlen.
 */
/**
 * Rezept in den Essensplan übernehmen: fragt „Für wann?" hier und legt die
 * Mahlzeit direkt an.
 *
 * Vorher navigierte dieser Weg auf `/meals?recipe=<id>`, wo ein Formular mit 27
 * Feldern aufging - Titel „Mahlzeit hinzufügen" ohne das Rezept zu nennen, das
 * Datumsfeld leer, 42 % des Dialogs unter der Sichtkante. Nach Escape blieb
 * `?recipe=` in der URL und ein Reload öffnete das Formular erneut, beliebig oft
 * (Critique 2026-07-29). Als einziger der fünf Transfers folgte er nicht dem
 * Muster der anderen.
 *
 * Jetzt zwei Entscheidungen statt neun Feldern, kein Seitenwechsel, und der
 * Query-Parameter existiert nicht mehr - der Zombie ist damit strukturell weg,
 * nicht per `replaceState` kaschiert. Details lassen sich danach im Essensplan
 * bearbeiten, wie bei jeder anderen Mahlzeit.
 */
async function planRecipe(recipe, btn) {
  if (!mayPlanRecipe()) return;
  const declared = normalizeRecipeMealTypes(recipe.meal_types);
  // Erklärt das Rezept keine Mahlzeit, stehen hier trotzdem alle zur Wahl: Der
  // leere Zustand hält es aus der Zufallsauswahl heraus (#750), nicht aus dem
  // Menüplan. Ohne diesen Rückgriff bliebe das Auswahlfeld leer und der Dialog
  // hätte nichts anzubieten, was der Nutzer bestätigen könnte.
  const types = declared.length ? declared : RECIPE_MEAL_TYPE_KEYS.slice();
  // Vorauswahl: erklärt das Rezept genau einen Typ, ist die Sache klar. Erklärt
  // es mehrere - was der Default ist, wenn niemand etwas gesetzt hat -, dann
  // stand bisher „Frühstück" da, weil es in der Liste zuerst kommt: der Dialog
  // schlug für ein Curry das Frühstück vor (Critique 2026-07-30). Ohne Signal
  // vom Rezept ist das Abendessen die ehrlichere Annahme, es ist die Mahlzeit,
  // die Haushalte am häufigsten planen.
  const vorauswahl = types.length === 1 ? types[0] : (types.includes('dinner') ? 'dinner' : types[0]);
  const typeOpts = mealTypeOptions()
    .filter(({ key }) => types.includes(key))
    .map(({ key, label }) =>
      `<option value="${key}"${key === vorauswahl ? ' selected' : ''}>${esc(label)}</option>`)
    .join('');

  const today = todayKey();

  openSharedModal({
    title: t('recipes.planTitle', { name: recipe.title }),
    size: 'sm',
    content: `
      <div class="form-group">
        <label class="form-label" for="plan-date">${t('meals.dateLabel')}</label>
        <yuvomi-datepicker type="date" id="plan-date" value="${esc(formatDateInput(today))}"></yuvomi-datepicker>
      </div>
      <div class="form-group">
        <label class="form-label" for="plan-type">${t('meals.mealTypeLabel')}</label>
        <select class="form-input" id="plan-type">${typeOpts}</select>
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
        <!-- „Übernehmen", nicht die Wiederholung des Auslöser-Labels: die drei
             anderen Transfer-Dialoge bestätigen genauso, und der Dialogtitel
             nennt Rezept und Ziel bereits (Critique 2026-07-30). -->
        <button type="button" class="btn btn--primary" id="plan-confirm">${esc(t('common.apply'))}</button>
      </div>`,
    onSave(panel) {
      panel.querySelector('#plan-confirm').addEventListener('click', async (e) => {
        const confirmBtn = e.currentTarget;
        const dateField = panel.querySelector('#plan-date');
        if (!isDateInputValid(dateField.value)) {
          reportFieldError(dateField, t('calendar.invalidDate'));
          return;
        }
        const date = parseDateInput(dateField.value);
        const mealType = panel.querySelector('#plan-type').value;

        if (!mayPlanRecipe()) return;
        confirmBtn.disabled = true;
        const dialog = captureModalContext();
        const owner = _container;
        try {
          // Mit den gewaehlten Portionen (R24, E12): die Mahlzeit traegt die
          // umgerechneten Mengen als ihre eigenen Zutaten.
          const factor = chosenFactor(recipe);
          const source = factor === 1 ? recipe : { ...recipe, ingredients: scaledIngredients(recipe.ingredients, factor) };
          await api.post('/meals', mealPayloadFromRecipe(source, date, mealType));
          closeSharedModal({ force: true, context: dialog });
          window.yuvomi?.showToast(
            t('recipes.planSuccess', { name: recipe.title, date: dateText(date, { weekday: true }) }),
            'success',
          );
        } catch (err) {
          confirmBtn.disabled = false;
          reportError(err, { owner, dialog, recipeId: recipe.id });
        }
      });
    },
  });

  if (btn) btn.blur();
}

/**
 * Der Knopf „Auf die Einkaufsliste" im Rezeptdetail - oder `null`, wenn er
 * nichts ausloesen koennte: ohne Liste, ohne Zutaten, oder weil der Server ihn
 * abwiese. Das sind ZWEI Riegel (#1290): `/recipes` misst der Pfad-Guard als
 * `meals`, die Route verlangt dazu `shopping`. Mit `shopping: read` laedt
 * `state.lists` trotzdem - die Liste allein ist also keine Erlaubnis.
 */
function shoppingTransferButton(recipe, ingredients) {
  if (!state.lists.length || !ingredients.length) return null;
  if (!mayTransferRecipeToShopping(recipe.id)) return null;
  const btn = document.createElement('button');
  btn.className = 'btn btn--secondary';
  btn.type = 'button';
  btn.dataset.action = 'to-shopping';
  btn.dataset.id = String(recipe.id);
  btn.textContent = t('common.toShoppingList');
  return btn;
}

async function transferRecipe(recipe, btn) {
  // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.js).
  if (!mayTransferRecipeToShopping(recipe.id)) return;
  // Vorprüfung, Listenwahl und die Antwort auf „es gibt keine Liste" liegen im
  // geteilten Baustein. Vorher lieh sich diese Stelle `meals.noShoppingLists` -
  // der Text der Rezepte hing damit an einem fremden Modul, und ein Refactor im
  // Essensplan hätte ihn stillschweigend mitgenommen (Audit 2026-07-30, P1-A).
  const target = await resolveShoppingTarget(state.lists);
  if (!target) return;

  if (btn) btn.disabled = true;
  const owner = _container;
  try {
    // Die gewaehlten Portionen gehen mit (R24, E12): der Server ersetzt die
    // Mengen je Zutat, Namen und Kategorien bleiben die des Rezepts.
    // Jede Menge nennt die Zeile, zu der sie gehoert (Codex an #2364): hat
    // jemand das Rezept seit dem Laden gespeichert, antwortet der Server 409,
    // statt die Mengen positionsweise auf andere Zutaten zu legen.
    const factor = chosenFactor(recipe);
    const body = { listId: target.id };
    if (factor !== 1) {
      body.quantities = scaledIngredients(recipe.ingredients, factor).map((ing) => ing.quantity);
      body.ingredientIds = recipe.ingredients.map((ing) => ing.id);
    }
    const res = await api.post(`/recipes/${recipe.id}/to-shopping-list`, body);
    const added = res.data?.transferred ?? 0;
    const skipped = res.data?.skipped ?? 0;

    if (added > 0) {
      // t() wählt die _one-Form selbst, sobald count numerisch ist (i18n.js).
      // `list` nennt das Ziel: „5 Zutaten übernommen." sagte nicht, in welche der
      // Listen (Critique 2026-07-30, P1).
      //
      // Rücknahme über den geteilten Baustein: dieser Pfad überträgt am meisten
      // auf einmal - eine ganze Zutatenliste - in eine Liste, die der Nutzer
      // gerade nicht ansieht (Audit 2026-07-30, P1-B).
      //
      // Was schon darauf stand, nennt der Satz mit (R23, D2): vorher sagte er
      // "3 Zutaten übernommen" und verschwieg die zwei, die er übersprungen hat.
      announceTransfer({
        message: transferMessage('recipes.toShoppingSuccess', { added, skipped, list: target.name }),
        addedIds: res.data?.added_ids ?? [],
      });
    } else if (skipped > 0) {
      window.yuvomi?.showToast(t('kitchen.transferAllPresent'), 'info');
    } else {
      window.yuvomi?.showToast(t('recipes.toShoppingNoIngredients'), 'info');
    }
  } catch (err) {
    reportError(err, { owner, recipeId: recipe.id, listId: target.id });
    if (err?.data?.reason === 'recipes_ingredients_changed') showChangedRecipe(err.data.recipe, owner);
  } finally {
    if (btn) btn.disabled = false;
  }
}

/**
 * Das Rezept, wie der Server es jetzt kennt (409 `recipes_ingredients_changed`
 * traegt es mit): genau dieses eine ersetzen, wie nach dem eigenen Speichern -
 * kein Nachladen der ganzen Liste. Die Portionswahl bleibt; der Nutzer sieht
 * die neuen Zutaten und uebernimmt noch einmal.
 */
function showChangedRecipe(fresh, owner) {
  if (!fresh || fresh.id == null || !stillShown(owner)) return;
  const idx = state.recipes.findIndex((r) => r.id === fresh.id);
  if (idx < 0) return;
  state.recipes[idx] = fresh;
  renderRecipeList({ repaint: true });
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
function mayTakeFromPantry(recipeId) {
  return pantryAccess() === 'write' && mayWritePath(`/recipes/${recipeId}/take-from-pantry`);
}

/**
 * Der Knopf „Aus dem Vorrat nehmen" im Rezeptdetail - oder `null`, wenn er
 * nichts ausloesen koennte: ohne Recht oder ohne eine einzige zugeordnete
 * Zutat (dann fuehrt der Weg erst ueber „mit dem Vorrat verknuepfen").
 * @param {{ id: number }} recipe
 * @param {{ pantry_product_id?: number | null }[]} ingredients
 */
function pantryTakeButton(recipe, ingredients) {
  if (!ingredients.some((ing) => ing.pantry_product_id)) return null;
  if (!mayTakeFromPantry(recipe.id)) return null;
  const btn = document.createElement('button');
  btn.className = 'btn btn--secondary';
  btn.type = 'button';
  btn.dataset.action = 'take-from-pantry';
  btn.dataset.id = String(recipe.id);
  btn.textContent = t('recipes.takeFromPantry');
  return btn;
}

/**
 * Namen als Aufzaehlung der Oberflaechensprache („Mehl, Eier und Milch").
 * @param {string[]} names
 */
function listOfNames(names) {
  const unique = [...new Set(names)];
  try {
    return new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(unique);
  } catch {
    return unique.join(', ');
  }
}

/**
 * @typedef {{ name: string, pantry_product_name: string, quantity_taken: number, short: boolean }} PantryTaken
 * @typedef {{ name: string, reason: string }} PantrySkipped
 */

/**
 * Was der Toast nach dem Abbuchen sagt - und ob er warnen muss.
 * @param {{ taken?: PantryTaken[], skipped?: PantrySkipped[] }} result
 */
function takeFromPantryMessage({ taken = [], skipped = [] }) {
  const done = taken.filter((entry) => entry.quantity_taken > 0 && !entry.short);
  const short = taken.filter((entry) => entry.short);
  // „Nicht zugeordnet" ist der Normalfall (pantryMatchEl) und braucht kein
  // Wort; genannt wird nur, was zugeordnet ist und trotzdem stehen blieb.
  const unclear = skipped.filter((entry) => entry.reason !== 'not_matched');
  const parts = [];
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
 * @type {Map<number, { key: string, body: string, failedAt: number | null }>}
 */
const takeAttempts = new Map();

/**
 * @param {any} recipe
 * @param {HTMLButtonElement | null} btn
 */
async function takeRecipeFromPantry(recipe, btn) {
  // Zweite Linie hinter dem Markup (Regel 2 in utils/module-access.js).
  if (!mayTakeFromPantry(recipe.id)) return;
  if (btn) btn.disabled = true;
  const owner = _container;
  // Der Versuch DIESES Aufrufs. Antworten raeumen nur ihn ab: laufen zwei
  // Abbuchungen desselben Rezepts mit verschiedenen Mengen gleichzeitig, darf
  // die Absage der ersten nicht den Schluessel der zweiten loeschen, die noch
  // offen enden kann.
  /** @type {{ key: string, body: string, failedAt: number | null } | undefined} */
  let attempt;
  try {
    // Die gewaehlten Portionen gehen mit, samt der Zeile je Menge - wie bei
    // transferRecipe(), und aus demselben Grund (409 statt falscher Zutat).
    const factor = chosenFactor(recipe);
    /** @type {{ quantities?: (string | null)[], ingredientIds?: number[] }} */
    const body = {};
    if (factor !== 1) {
      // Was der Skalierer nicht umrechnen konnte („½ l", „1,000 g", „eine
      // Prise"), bleibt bei ihm unveraendert stehen. Als Menge hinausgeschickt
      // zoege der Server die UNGESKALIERTE Zahl ab - bei doppelten Portionen
      // einen halben statt einen Liter. Solche Zutaten gehen als null hinaus,
      // der Server ueberspringt sie (`no_amount`): nichts wird geraten.
      const scaled = scaledIngredients(recipe.ingredients, factor);
      body.quantities = scaled.map((/** @type {any} */ ing, /** @type {number} */ i) => (
        ing.quantity && ing.quantity !== (recipe.ingredients[i]?.quantity ?? null) ? ing.quantity : null));
      body.ingredientIds = recipe.ingredients.map((/** @type {any} */ ing) => ing.id);
    }
    // Dieselbe Abbuchung heisst: derselbe Rumpf UND dieselben Zutaten. Bei
    // Faktor 1 ist der Rumpf immer `{}`, auch nachdem das Rezept bearbeitet
    // wurde - der Server saehe dann denselben Fingerabdruck und spielte die
    // alte Antwort zurueck, statt die neuen Mengen abzuziehen.
    const sameRequest = JSON.stringify([body, (recipe.ingredients ?? []).map((/** @type {any} */ ing) => [ing.id, ing.quantity])]);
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

    const undo = changes.length && mayWritePath('/pantry/take/undo')
      ? async () => {
          try {
            await api.post('/pantry/take/undo', { changes });
            refreshKitchenBadges();
            showToast(t('recipes.takeFromPantryUndone'), 'info');
          } catch (err) {
            showToast(errorSentence(err), 'danger');
          }
        }
      : null;
    // Mit Hinweis laenger: wer liest, welche Zutaten fehlen, braucht mehr als
    // die fuenf Sekunden einer Quittung.
    showToast(message, warn ? 'warning' : (changes.length ? 'success' : 'info'), warn ? 10000 : 5000, undo);
  } catch (/** @type {any} */ err) {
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

async function removeRecipe(recipe) {
  // Vor dem Ausblenden der Zeile: sonst verschwaende sie, und das
  // Rueckgaengig-Fenster endete im 403.
  if (readOnly()) return;
  const itemEl = _container.querySelector(`.recipe-row-item[data-id="${recipe.id}"]`);
  if (itemEl) itemEl.style.display = 'none';
  // Auch jedes Neuzeichnen im Ruecknahme-Fenster laesst das Rezept weg.
  _pendingDeleteIds.add(recipe.id);
  // Steht das Rezept rechts in der Detailspalte, geht es dort mit: sonst
  // zeigte die Spalte ein Rezept, das die Liste schon nicht mehr fuehrt.
  // Rueckgaengig waehlt es wieder aus.
  const wasSelected = _md?.selectedId() === String(recipe.id);
  if (wasSelected) {
    _md.clear({ history: 'replace' });
    _container?.querySelector('#recipes-detail')?.focus();
  }

  scheduleUndoableDelete({
    message: t('recipes.deleted'),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/recipes/${recipe.id}`, { keepalive });
      } catch (err) {
        _pendingDeleteIds.delete(recipe.id);
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): ein anderes Haushaltsmitglied
        // war schneller. Rezepte haben keine Sichtbarkeit, und ein
        // gespiegeltes Rezept weist DELETE vorher mit 403 ab - die 404 heisst
        // hier also nur "gibt es nicht mehr". Kein Toast, die Zeile kommt
        // nicht zurueck. Alles andere bleibt ein Fehler.
        if (!isAlreadyDeleted(err, 'recipes_recipe_not_found')) throw err;
      }
      _pendingDeleteIds.delete(recipe.id);
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      state.recipes = state.recipes.filter((r) => r.id !== recipe.id);
      renderRecipeList();
    },
    restore: (err) => {
      _pendingDeleteIds.delete(recipe.id);
      if (itemEl) itemEl.style.display = '';
      // Wurde die Liste im Fenster neu gebaut, haengt die alte Zeile nicht
      // mehr: dann steht das Rezept erst mit dem naechsten Bau wieder da.
      if (itemEl?.isConnected === false && stillShown(_container)) renderRecipeList();
      if (wasSelected && _md?.isSplit()) _md.select(recipe.id, { history: 'replace' });
      if (err) window.yuvomi?.showToast(errorSentence(err, 'common.unknownError'), 'danger');
    },
  });
}

/**
 * Waehlt in der Spalte ein Rezept aus, das die Seite gerade selbst angelegt
 * hat (Neu, Duplizieren).
 *
 * Ein benanntes Ziel schlaegt einen alten Filter (#936, dort fuer den
 * Deep-Link). Die Kopie eines Mealie-Rezepts ist nativ und faellt aus dem
 * Quellenfilter "Mealie"; ein neues Rezept passt nicht zwingend zur Suche.
 * Unbedingt ausgewaehlt stand rechts ein Rezept ohne Zeile links (Codex an
 * #1477). Also fallen Suche und Filter weg, BEVOR ausgewaehlt wird - und nur
 * dann, wenn das Rezept sonst fehlte: wer unter "Suppe" eine Suppe anlegt,
 * behaelt seine Suche.
 */
function selectOwnRecipe(id) {
  if (!_md?.isSplit()) return;
  if (!filteredRecipes().some((r) => String(r.id) === String(id))) {
    state.query = '';
    state.sourceFilter = 'all';
    _search?.clear();
    renderSourceFilter();
    renderRecipeList();
  }
  _md.select(id);
}

async function duplicateRecipe(recipe) {
  if (readOnly()) return;
  const copySuffix = t('recipes.copySuffix');
  const title = `${recipe.title} (${copySuffix})`;
  const notes = recipe.notes || null;
  const recipe_url = recipe.recipe_url || null;
  const ingredients = (recipe.ingredients || []).map((ing) => ({
    name: ing.name,
    quantity: ing.quantity || null,
    category: ing.category || DEFAULT_CATEGORY_NAME,
  }));

  const owner = _container;
  try {
    // Die Kopie nimmt die Portionen mit: ihre Mengen gelten fuer dieselbe Zahl.
    const res = await api.post('/recipes', { title, notes, recipe_url, servings: recipe.servings ?? null, ingredients });
    state.recipes.push(res.data);
    renderRecipeList();
    // Die Kopie ist das, was man als Naechstes bearbeitet: in der Spalte steht
    // sie deshalb gleich rechts.
    if (res.data?.id != null) selectOwnRecipe(res.data.id);
    window.yuvomi?.showToast(t('recipes.duplicated'), 'success');
  } catch (err) {
    reportError(err, { owner });
  }
}

export const __test = {
  // #1290: der Transfer in den Einkauf braucht BEIDE Schreibrechte - Knopf und
  // Handler werden als Programm gefahren (test-kitchen-transfer-ui.js).
  state,
  shoppingTransferButton,
  transferRecipe,
  // R8 H10: Loeschen links im Dialogfuss.
  recipeModalFooterHtml,
  // R16: eigene Rezepte zeigen ihr Bild in Liste und Detail.
  rowShowsThumb, fillRecipeDetail,
  // #1265: Nur-lesen in den Rezepten - Zeile, Detail, Positivliste und jeder
  // Schreibweg als Programm (test-kitchen-readonly-ui.js).
  READ_SAFE_ACTIONS,
  SPLIT_ACTIONS,
  fabEl,
  emptyListOptions,
  buildRecipeList,
  setContainerForTest(container) { _container = container; },
  renderRecipePane,
  onSplitClick,
  openRecipeModal,
  saveRecipe,
  planRecipe,
  removeRecipe,
  duplicateRecipe,
  openPantryMatchModal,
  openPantryBulkMatchModal,
  pantryMatchEl,
  pantryMatchBulkEl,
  // #1448 Teil 4: die Auswahl listet Produkte, und eine Zuordnung gilt fuer jede
  // Zutat derselben Schreibweise (test-kitchen-readonly-ui.js).
  pantryChoices,
  pantrySelectOptionsHtml,
  applyHouseholdMatch,
  // #3288: aus dem Vorrat nehmen, mit einem Idempotency-Key je Versuch
  // (test-recipe-take-from-pantry-ui.js).
  takeRecipeFromPantry,
  renderIngredientSections,
};
