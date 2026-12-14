/**
 * Modul: Einkaufslisten (Shopping)
 * Zweck: Multi-Listen-Tabs, Artikel mit Kategorie-Gruppierung, Quick-Add mit Autocomplete
 * Abhängigkeiten: /api.js
 */

import { beginRowFill, drawRowIcons, flushRowFill, afterNextPaint } from '/utils/row-fill.js';
import { api } from '/api.js';
import { stagger, vibrate, scheduleUndoableDelete, collapseOut, expandIn, acknowledgeCheck, durationToken, isImeComposing, drawIconsInSightOrder, wireScrollFade } from '/utils/ux.js';
import { wireSwipeRows, maybeShowSwipeHint, deferredRevealHtml } from '/utils/swipe-row.js';
import { flipSnapshot, flipPlay } from '/utils/flip.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { formRowsHtml, formRowHtml } from '/utils/form-row.js';
import { readRowHtml, readDetailsLabel } from '/utils/read-row.js';
import { promptModal, openModal, closeModal, captureModalContext, captureOpenContext, isModalContextCurrent, confirmModal, reportFieldError, refocusAfterRender, advancedSection } from '/components/modal.js';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.js';
import { addLocalDays, todayKey } from '/shared/date.js';
import { renderKitchenTabsBar, refreshKitchenBadges, setKitchenTabsTrailing } from '/utils/kitchen-tabs.js';
import { mayImportMealPlan, mayTransferShoppingToPantry, announceTransfer, transferMessage } from '/utils/kitchen-transfer.js';
import { mayWritePath } from '/utils/module-access.js';
import { mountEmptyState, mountLoadError } from '/utils/empty-state.js';
import { pageToolsMenuHtml, installPopoverMenus } from '/utils/popover-menu.js';
import { rowMenuHtml } from '/utils/row-action.js';
import '/components/category-manager.js';
import { findPageFab } from '/utils/fab.js';
import { setBulkPill, clearBulkPill, bulkPillLayer } from '/utils/bulk-pill.js';
import { makeSortable } from '/utils/sortable.js';
import { amountPlaceholder, formatMoney, currencyFractionDigits, centsToAmountInput, amountInputToCents, toDecimalString, breaksOffAtSeparator } from '/utils/money.js';
import { amountFieldError } from '/utils/amount-field.js';
import { PANTRY_UNITS } from '/shared/pantry-units.js';
import { ingredientMatchKey } from '/shared/ingredient-match-key.js';
import { startLiveFeed } from '/utils/live-feed.js';
import { createPageController } from '/utils/page-lifecycle.js';
import { errorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';


// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

/** Kategorienamen in DB-Reihenfolge. */
function categoryNames() {
  return state.categories.map((c) => c.name);
}

// --------------------------------------------------------
// State
// --------------------------------------------------------

const state = {
  lists:         [],
  activeListId:  null,
  items:         [],
  activeList:    null,
  categories:    [],   // { id, name, icon, sort_order }[]
  stores:        [],   // verwaltete Laeden fuer den Preis am Artikel (#1003)
  currency:      'EUR',// Haushaltswaehrung, nur fuer die Preisdarstellung
  /** Zwei getrennte Ladewege, zwei getrennte Fehler - sie haben verschiedene
   *  Wiederholungen: die Listen holt die ganze Seite neu, die Artikel nur die
   *  aktive Liste. Ein gemeinsames Feld hätte den einen Fehler mit der
   *  Wiederholung des anderen bedient. */
  listsError:    null,
  itemsError:    null,
  /** Wer gerade angemeldet ist - der Einklapp-Zustand der Kategorien ist pro
   *  Haushaltsmitglied gespeichert (#1039), nicht geteilt wie sonst nichts in
   *  diesem Modul: zwei Personen am selben Geraet sollen sich nicht gegenseitig
   *  die Gruppen zu- oder aufklappen. */
  currentUserId: null,
  /** Eingeklappte Kategorien der AKTIVEN Liste, als Menge stabiler Schluessel
   *  (siehe categoryStorageKey). Nur das Eingeklappte wird gespeichert - eine
   *  neu angelegte Kategorie ist damit ohne Zutun aufgeklappt (dieselbe Regel
   *  wie bei den Aufgaben-Gruppen, #812). */
  collapsedCategories: new Set(),
  /** Ist der Abschnitt „Abgehakt" der AKTIVEN Liste aufgeklappt (#1816)?
   *  Gespeichert wie die Kategorien - je Mitglied und Liste -, nur mit dem
   *  umgekehrten Grundzustand: er startet ZU, also wird das Offene gemerkt. */
  tickedOpen: false,
};

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

function groupItemsByCategory(items) {
  const grouped = {};
  for (const item of items) {
    const cat = item.category || (state.categories[0]?.name ?? DEFAULT_CATEGORY_NAME);
    (grouped[cat] = grouped[cat] || []).push(item);
  }
  // In DB-Reihenfolge zurückgeben; unbekannte Kategorien ans Ende
  const names   = categoryNames();
  const known   = names.filter((c) => grouped[c]).map((c) => [c, grouped[c]]);
  const unknown = Object.keys(grouped).filter((c) => !names.includes(c)).map((c) => [c, grouped[c]]);
  return [...known, ...unknown];
}

/** Die Kategorie, unter der ein Artikel steht - dieselbe Regel wie beim Gruppieren. */
function categoryOf(item) {
  return item.category || (state.categories[0]?.name ?? DEFAULT_CATEGORY_NAME);
}

/** Handsortierung, dann Eingabereihenfolge - wie `loadListItems` auf dem Server, ohne `is_checked`. */
function byRank(a, b) {
  return (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id;
}

/**
 * Die Liste in ihren zwei Teilen (#1816): je Kategorie die OFFENEN Artikel,
 * und EIN Abschnitt mit allem Abgehakten am Ende.
 *
 * Eine Kategorie bleibt auch ohne offenen Artikel in `groups` stehen (leer):
 * ihr Traeger wird gebraucht, sobald einer ihrer abgehakten Artikel
 * zurueckkommt - die Zeile wandert dann an Ort und Stelle, ohne Neuaufbau.
 *
 * Gelesen wird `checkedOf`, also die eigene Absicht vor dem Serverstand: die
 * Zeile steht dort, wo ihr Haken sie zeigt - ausser sie WARTET noch auf die
 * Pause (`heldRows`, siehe `holdPlacement`): dann steht sie, wo sie beim
 * Antippen stand, auch ueber einen Neuaufbau der Liste hinweg.
 */
function listSections(items) {
  const all = groupItemsByCategory(items);
  const position = new Map(all.map(([cat], idx) => [cat, idx]));
  const inTicked = (i) => (heldRows.has(i.id) ? heldRows.get(i.id) : Boolean(checkedOf(i)));
  const groups = all.map(([cat, members]) => [cat, members.filter((i) => !inTicked(i)).sort(byRank)]);
  const ticked = items.filter(inTicked)
    .sort((a, b) => position.get(categoryOf(a)) - position.get(categoryOf(b)) || byRank(a, b));
  return { groups, ticked };
}

/**
 * Wohin eine Zeile gehoert: in den Abschnitt „Abgehakt" oder in ihre
 * Kategorie, und vor welche Nachbarn. `following` nennt ALLE Artikel, die im
 * Ziel nach ihr stehen - der Aufrufer nimmt den ersten, dessen Zeile dort
 * schon steht (ein Nachbar kann selbst noch unterwegs sein).
 */
function placementOf(items, id) {
  const item = items.find((i) => i.id === id);
  if (!item) return null;
  const { groups, ticked } = listSections(items);
  const isTicked = ticked.includes(item);
  const category = categoryOf(item);
  const members = isTicked ? ticked : (groups.find(([cat]) => cat === category)?.[1] ?? []);
  return {
    ticked: isTicked,
    category,
    following: members.slice(members.indexOf(item) + 1).map((i) => i.id),
  };
}

// --------------------------------------------------------
// Abschnitt „Abgehakt": auf oder zu (#1816)
//
// Derselbe Speicherort und derselbe Zuschnitt wie bei den Kategorien darunter
// (localStorage, je Mitglied und Liste). Eine eigene Zeile und kein weiterer
// Schluessel in deren Menge: dort heisst ein Eintrag „zugeklappt" und faellt,
// sobald keine Gruppe mehr zu ihm passt - dieser Abschnitt ist aber von Haus
// aus zu, und gemerkt wird das Gegenteil.
// --------------------------------------------------------

const TICKED_OPEN_VERSION = 1;

function tickedOpenStorageKey(userId, listId) {
  return `yuvomi:shopping:tickedOpen:v${TICKED_OPEN_VERSION}:${userId ?? 'anon'}:${listId}`;
}

function loadTickedOpen(userId, listId) {
  try {
    return localStorage.getItem(tickedOpenStorageKey(userId, listId)) === '1';
  } catch {
    return false;
  }
}

function saveTickedOpen(userId, listId, open) {
  try {
    if (open) localStorage.setItem(tickedOpenStorageKey(userId, listId), '1');
    else localStorage.removeItem(tickedOpenStorageKey(userId, listId));
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

// --------------------------------------------------------
// Kategorie-Einklappen (#1039)
//
// GESPEICHERT WIRD PRO HAUSHALTSMITGLIED UND PRO LISTE, NICHT GETEILT: anders
// als die Aufgaben-Gruppen (eine einzige, ungescopte localStorage-Zeile, #812)
// hat der Einkauf mehrere Listen UND mehrere Nutzer desselben Geraets - eine
// geteilte Zeile haette „Moabit" und „Neukoelln" dieselbe Klapp-Ansicht
// aufgezwungen und einem zweiten Haushaltsmitglied die Gruppen des ersten
// zugeklappt vorgesetzt.
//
// GESPEICHERT WIRD NUR DIE STABILE ID, NICHT DER NAME: eine Kategorie-
// Umbenennung darf den Klapp-Zustand nicht verlieren. Nur Kategorien ohne ID
// (geloescht, oder Altbestand vor der Kategorie-Verwaltung) fallen auf den
// normalisierten Namen zurueck - das einzige, was sie stabil identifiziert.
// --------------------------------------------------------

const COLLAPSED_CATEGORIES_VERSION = 1;

function collapsedCategoriesStorageKey(userId, listId) {
  return `yuvomi:shopping:collapsedCategories:v${COLLAPSED_CATEGORIES_VERSION}:${userId ?? 'anon'}:${listId}`;
}

/** Stabiler Speicherschluessel einer Kategorie: ID wenn bekannt, sonst normalisierter Name. */
function categoryStorageKey(name) {
  const known = state.categories.find((c) => c.name === name);
  return known ? `id:${known.id}` : `name:${String(name ?? '').trim().toLowerCase()}`;
}

function loadCollapsedCategories(userId, listId) {
  try {
    const raw = JSON.parse(localStorage.getItem(collapsedCategoriesStorageKey(userId, listId)) ?? 'null');
    if (!raw || raw.version !== COLLAPSED_CATEGORIES_VERSION || !Array.isArray(raw.collapsed)) {
      return new Set();
    }
    return new Set(raw.collapsed.filter((key) => typeof key === 'string'));
  } catch {
    // Privatmodus/kaputtes JSON/Quota: die Gruppen starten dann offen, statt
    // die Seite an einem defekten Speicherwert scheitern zu lassen.
    return new Set();
  }
}

function saveCollapsedCategories(userId, listId, collapsedSet) {
  try {
    localStorage.setItem(
      collapsedCategoriesStorageKey(userId, listId),
      JSON.stringify({ version: COLLAPSED_CATEGORIES_VERSION, collapsed: [...collapsedSet] }),
    );
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

/**
 * Entfernt Schluessel, die zu keiner der GERADE gerenderten Gruppen mehr
 * gehoeren (geloeschte Kategorie, oder die letzte Zeile einer unbekannten
 * Kategorie ist weg). Laeuft erst, NACHDEM Listen- und Kategorie-Metadaten
 * vollstaendig geladen sind - vorher liesse sich „gehoert nicht mehr dazu"
 * nicht von „ist nur noch nicht geladen" unterscheiden.
 */
function pruneCollapsedCategories(groups) {
  const validKeys = new Set(groups.map(([cat]) => categoryStorageKey(cat)));
  let changed = false;
  for (const key of [...state.collapsedCategories]) {
    if (!validKeys.has(key)) {
      state.collapsedCategories.delete(key);
      changed = true;
    }
  }
  if (changed) saveCollapsedCategories(state.currentUserId, state.activeListId, state.collapsedCategories);
}

/** Klappt eine Kategorie in-place um (kein Listen-Rerender, siehe renderItems). */
function toggleCategoryCollapse(button) {
  const key = button.dataset.categoryToggle;
  const nowCollapsed = !state.collapsedCategories.has(key);

  if (nowCollapsed) state.collapsedCategories.add(key);
  else state.collapsedCategories.delete(key);

  foldGroup(button, nowCollapsed, () => state.collapsedCategories.has(key));

  saveCollapsedCategories(state.currentUserId, state.activeListId, state.collapsedCategories);
}

/**
 * Die Bewegung eines Gruppenkopfs, geteilt von Kategorie und „Abgehakt".
 * `stillCollapsed` fragt den ZUSTAND im Moment, in dem das Einklappen endet.
 */
function foldGroup(button, nowCollapsed, stillCollapsed) {
  const rowsEl = button.closest('.list-group')?.querySelector('.row-carrier');
  const chevron = button.querySelector('.list-group__chevron');
  button.setAttribute('aria-expanded', String(!nowCollapsed));
  chevron?.classList.toggle('list-group__chevron--collapsed', nowCollapsed);
  // Die Zeilen klappen, statt zu springen (Critique 2026-09-26, A3 P1-4), wie
  // in den Aufgaben. `hidden` faellt erst NACH dem Einklappen - vorher gaebe es
  // nichts mehr zu bewegen. Ein Gegenklick waehrend der Bewegung bricht sie ab
  // und zieht von der aktuellen Stelle wieder auf; das spaete `then` sieht am
  // Zustand, dass es nicht mehr gemeint ist.
  if (!rowsEl) return;
  rowsEl.getAnimations?.().forEach((anim) => anim.cancel());
  rowsEl.style.overflow = '';
  if (nowCollapsed) {
    collapseOut(rowsEl).then(() => {
      if (!stillCollapsed()) return;
      rowsEl.hidden = true;
      rowsEl.getAnimations?.().forEach((anim) => anim.cancel());
      rowsEl.style.overflow = '';
    });
  } else {
    rowsEl.hidden = false;
    expandIn(rowsEl);
  }
}

/** Klappt den Abschnitt „Abgehakt" um - an Ort und Stelle, wie eine Kategorie. */
function toggleTickedSection(button) {
  state.tickedOpen = !state.tickedOpen;
  foldGroup(button, !state.tickedOpen, () => !state.tickedOpen);
  saveTickedOpen(state.currentUserId, state.activeListId, state.tickedOpen);
}

// --------------------------------------------------------
// Nur-lesen (#1265 P4)
// --------------------------------------------------------

/**
 * Darf dieses Konto in den Einkauf schreiben? Regel 1 in utils/module-access.js:
 * `!mayWritePath('/shopping')` ist dasselbe Urteil wie
 * `isNavModuleReadOnly('shopping')`. Als Funktion, damit jedes Neuzeichnen neu
 * fragt - ein Rechtewechsel kommt ohne Neuladen an.
 *
 * WAS BEI `read` BLEIBT: die Listen-Reiter, das Auf- und Zuklappen der
 * Kategorien, der Haken als ZEICHEN (`.item-check--static`, gesetzt oder offen
 * - beides ist ein Zustand des Datensatzes) und, wo der Artikel mehr traegt als
 * die Zeile zeigt, eine Leseansicht (Regel 9). WAS GEHT: Quick-Add und FAB,
 * neue Liste, das ganze Listenmenue, Griff, Loeschen, Bearbeiten und beide
 * Wischgesten - die zwei letzten haben kein Markup und bleiben deshalb
 * unverdrahtet (Regel 3).
 *
 * KEIN WANDTABLETT: ein Display fuehrt `shopping` nicht in seiner Scope-Liste
 * (server/display-scopes.js) und erreicht diese Seite nicht; ein
 * `actingAsDisplay()` davor braucht es hier nicht.
 */
function readOnly() {
  return !mayWritePath('/shopping');
}

/**
 * Die `data-action`s dieser Seite, die NICHT schreiben - eine Positivliste wie
 * in waste.js: eine morgen ergaenzte Schreib-Aktion ist bei `read` damit zu,
 * bis sie hier ausdruecklich eingetragen wird. Das Klappen der Kategorien laeuft
 * ueber `data-category-toggle`, nicht ueber `data-action`, und steht davor.
 */
const READ_SAFE_ACTIONS = new Set(['switch-list', 'item-details']);

/** Der Riegel im delegierten Handler: laesst bei `read` nur die Positivliste durch. */
function readOnlyBlocks(action) {
  return readOnly() && !READ_SAFE_ACTIONS.has(action);
}

function shouldIgnoreShoppingRowToggle(target) {
  return Boolean(target?.closest?.('button, a, input, select, textarea, [data-no-row-toggle]'));
}

// --------------------------------------------------------
// Sammelaktions-Pille: Zustandsautomat (#1039)
//
// VORHER rief updateCheckedActions() bei JEDEM Aufruf setBulkPill() auf,
// solange irgendein Artikel abgehakt war - die Pille blieb dadurch dauerhaft
// stehen, sobald beim Laden schon etwas abgehakt war, und nahm der Liste einen
// Streifen Flaeche fuer eine Rueckmeldung, die zur einzelnen Abhak-Handlung
// gehoert, nicht zum Ladezustand.
//
// JETZT vier Zustaende:
//   idle       - nichts abgehakt (der naechste Treffer eroeffnet einen Batch)
//   visible    - Pille steht, Fuenf-Sekunden-Frist laeuft
//   deferred   - Frist abgelaufen, aber Zeiger/Tastatur stehen noch auf der
//                Pille; sie verschwindet erst, wenn die Interaktion endet
//   suppressed - Frist (oder deferred-Interaktion) ist zu Ende, der Batch
//                bleibt aber > 0: dieselbe Teilmenge zeigt die Pille nicht
//                erneut, bis sie auf 0 faellt
//
// GENERATION UND `container.isConnected` STATT EINES ROUTER-HOOKS: die Seite
// hat keinen Teardown-Callback - switchList()/render() ersetzen den Inhalt
// einfach. Ein gestellter Timer wuerde ohne Gegenmassnahme nach einem
// Listenwechsel oder einer Navigation noch feuern und setBulkPill()/
// clearBulkPill() auf der SHELL-Schicht ausloesen, die ueber die Seite hinaus
// lebt - sichtbar als eine fremde Pille (Pantry/Kontakte teilen dieselbe
// Schicht), die ploetzlich verschwindet. Jeder Timer traegt die Generation,
// unter der er entstand, und prueft sie plus die Verbindung seiner Wurzel zum
// Dokument, bevor er etwas anfasst.
// --------------------------------------------------------

let BULK_PILL_HOLD_MS_OVERRIDE = null; // nur fuer Tests, siehe __test unten
const BULK_PILL_HOLD_MS = 5000;

let pillTimer = null;
let pillPhase = 'idle'; // 'idle' | 'visible' | 'deferred' | 'suppressed'
let pillInteracting = false;
/** Die Seiten-Wurzel, der der aktuell sichtbare Batch gehoert - siehe unten. */
let pillOwnerContainer = null;

function clearPillTimer() {
  if (pillTimer) { clearTimeout(pillTimer); pillTimer = null; }
}

function schedulePillHide(container) {
  clearPillTimer();
  pillTimer = setTimeout(() => {
    pillTimer = null;
    // Verlassene Seite: die Wurzel haengt nicht mehr im Dokument (der Router
    // hat sie beim Navigieren ersetzt). `resetPillMachine()` raeumt jeden
    // Listenwechsel/Seitenaufbau selbst per `clearPillTimer()` auf, deshalb
    // genuegt hier die Verbindung zum Dokument als einzige Pruefung.
    if (!container.isConnected) return;
    if (pillInteracting) { pillPhase = 'deferred'; return; }
    pillPhase = 'suppressed';
    clearBulkPill();
  }, BULK_PILL_HOLD_MS_OVERRIDE ?? BULK_PILL_HOLD_MS);
}

/**
 * Haengt Hover/Fokus-Beobachtung einmalig an die geteilte Pillen-Schicht - sie
 * lebt app-weit, der Aufruf ist deshalb idempotent (dataset-Flag) statt an
 * einen bestimmten Seitenbesuch gebunden.
 */
function wirePillInteractionGuards() {
  const layer = bulkPillLayer();
  if (!layer || layer.dataset.shoppingPillWired) return;
  layer.dataset.shoppingPillWired = '1';

  layer.addEventListener('mouseenter', () => { pillInteracting = true; });
  layer.addEventListener('focusin', () => { pillInteracting = true; });

  const endInteraction = () => {
    pillInteracting = false;
    if (pillPhase !== 'deferred') return;
    pillPhase = 'suppressed';
    // Diese Schicht ist GETEILT (Pantry/Kontakte zeigen hier ihre eigene
    // Pille) und der Listener bleibt app-weit bestehen, auch nachdem der
    // Einkauf laengst verlassen wurde - ohne die Eigentuems-Pruefung wuerde
    // ein Maus-Verlassen auf einer FREMDEN, gerade sichtbaren Pille sie
    // versehentlich loeschen, nur weil `pillPhase` hier zufaellig noch
    // 'deferred' vom letzten Einkaufsbesuch war.
    if (pillOwnerContainer?.isConnected) clearBulkPill();
  };
  layer.addEventListener('mouseleave', endInteraction);
  layer.addEventListener('focusout', (e) => {
    if (layer.contains(e.relatedTarget)) return; // Fokus bleibt innerhalb der Pille
    endInteraction();
  });
}

/** Setzt den Automaten zurueck - bei Listenwechsel und bei jedem Rendern der Seite. */
function resetPillMachine() {
  clearPillTimer();
  pillPhase = 'idle';
  pillInteracting = false;
  pillOwnerContainer = null;
}

/**
 * DIE ABSICHT, NICHT DER STAND.
 *
 * `state.items` traegt ausschliesslich, was der Server zuletzt gesagt hat. Was
 * der Nutzer WILL, steht hier: id -> { value, seq, listId, delta }. Die Zeile
 * zeigt die Ueberlagerung von beidem (`checkedOf`).
 *
 * Der Vorlaeufer vermischte die zwei in einem Feld. Dann braucht ein
 * Fehlschlag eine Ruecksprung-Grundlage, die Grundlage braucht eine
 * Bestaetigungsnummer, die Bestaetigung eine Ladenummer - sechs Felder, die
 * sich gegenseitig ueberschreiben, und sieben Review-Runden lang fand jede
 * neue Wache eine neue Reihenfolge zwischen ihnen. Getrennt gehalten gibt es
 * keinen Wert mehr, der veralten kann: ein Ruecksprung ist das ENTFERNEN der
 * Absicht, und was dann steht, ist der Serverstand.
 *
 * Vier Regeln, mehr nicht:
 *   - Antippen setzt die Absicht.
 *   - Scheitert der Schreibvorgang, faellt sie. Sie war nie wahr.
 *   - Traegt eine Ladeantwort den gewollten Wert, faellt sie. Sie ist erfuellt.
 *   - Gelingt der Schreibvorgang und sagt eine SPAETER begonnene Antwort etwas
 *     anderes, faellt sie auch: der Server hat sie gesehen und seither
 *     geaendert - jemand anderes im Haushalt. Ohne diese Regel lebte die
 *     Absicht ewig weiter und niemand koennte die Zeile je zurueckholen.
 *
 * Der Schreib-ERFOLG allein raeumt bewusst nichts: die ueberholende Antwort
 * kommt gerade danach, und wer hier raeumte, liesse sie den Stand
 * zurueckdrehen. Er vermerkt nur `settledAt`, damit die vierte Regel weiss, ab
 * wann eine Antwort etwas ueber diese Absicht aussagen KANN.
 *
 * Was der Umbau wegnimmt, sind `rollback` und `confirmedAt` - genau die zwei
 * Felder, die vier Review-Runden lang Befunde erzeugt haben, weil sie einen
 * WERT festhielten, der veralten konnte. `settledAt` haelt keinen Wert fest,
 * sondern eine Reihenfolge, und hat nie einen Befund erzeugt. `delta` ist die
 * Buchungsquittung des Zaehlers: was beim Setzen gebucht wurde, damit das
 * Zuruecknehmen exakt dasselbe abzieht.
 */
const intents = new Map();
/** Monotone Folgenummer, damit ein zweites Antippen das erste ueberstimmt. */
let _checkSeq = 0;
/**
 * Artikel, die lokal schon weg sind, deren Loeschung der Server aber noch nicht
 * in jeder Antwort widerspiegelt: Id -> { listId, checked, removedAt } fuer das
 * Undo-Fenster (`deleteItemUndoable`, `clearCheckedUndoable`) und den Moment
 * danach.
 *
 * Dasselbe Muster wie `intents`, nur fuer das Loeschen: `state.items` traegt
 * den Serverstand, und der Server hat den Artikel im Undo-Fenster noch. Landet
 * in diesen fuenf Sekunden eine Live-Auffrischung (jemand anderes hat die
 * Liste bewegt), ersetzt `loadItems` den Bestand mit der Serverantwort - und
 * die Zeile stuende wieder da, unter dem Toast, der sie als geloescht meldet.
 * Schlimmer: die Quittung des DELETE traegt danach als `before` genau die
 * Marke, die die Auffrischung gesetzt hat, der Feed rueckt vor, und die
 * naechste Abfrage laedt NICHT nach. Die Zeile bliebe stehen, bis sich die
 * Liste das naechste Mal bewegt. Und ein Zuruecknehmen im Fenster legte den
 * Schnappschuss neben die schon wieder vorhandene Zeile: zweimal Milch.
 *
 * Deshalb filtert `loadItems` diese Ids aus jeder Antwort: der Bestand nach
 * der Auffrischung ist der Serverstand OHNE die schwebenden Loeschungen, und
 * genau das ist der Stand, den die Quittung des DELETE dann meint. `loadLists`
 * zieht die Eintraege vom Zaehler im Reiter ab, aus demselben Grund: der Server
 * zaehlt den Artikel noch mit, die Anzeige nicht mehr.
 *
 * DER ERFOLG DES DELETE RAEUMT NICHT SOFORT - dieselbe Regel wie `settledAt`
 * beim Abhaken. Eine Antwort, die VOR dem DELETE losgeschickt wurde und danach
 * eintrifft, traegt den Artikel noch: sie hat den Server gelesen, als er ihn
 * hatte. Waere die Schwebe da schon geraeumt, kaeme die Zeile zurueck - und
 * bliebe, weil die Quittung die Marke des Feeds schon vorgerueckt hat und keine
 * Abfrage mehr nachlaedt. Genau dieses Fenster oeffnet die Live-Auffrischung
 * selbst: eine Abfrage stoesst `loadItems` an, und das Undo-Fenster schliesst,
 * waehrend der GET noch unterwegs ist. Deshalb bekommt der Eintrag beim Erfolg
 * die Ladenummer `removedAt = _loadSeq`: jede Antwort, die bis dahin begonnen
 * hat (`startedAt <= removedAt`), wird weiter gefiltert; eine spaeter begonnene
 * ist die Wahrheit des Servers. Der Eintrag faellt, sobald kein Ladevorgang
 * mehr unterwegs ist, der ihn noch tragen koennte (`pruneSettledRemovals`) -
 * bei ruhiger Seite also sofort. Ein Zuruecknehmen und ein FEHLGESCHLAGENER
 * DELETE raeumen dagegen sofort: der Server hat den Artikel, `restore` bringt
 * ihn zurueck, und jede Antwort darf ihn wieder tragen.
 */
const pendingRemovals = new Map();
/**
 * Wann der Server einen Artikel zuletzt BESTAETIGT hat: id -> Ladenummer.
 *
 * Sie haengt am Artikel, nicht an der Absicht - denn sie ueberlebt diese. Wer
 * zweimal antippt, ersetzt die Absicht; die Bestaetigung des ersten Antippens
 * gilt trotzdem weiter, und eine Ladeantwort, die VOR ihr begann, darf den
 * Wert dieses Artikels nicht zurueckdrehen. Die uebrigen Artikel und die
 * Kategorien derselben Antwort landen ganz normal - deshalb je Artikel und
 * nicht als Wache ueber die ganze Antwort.
 */
const settledAt = new Map();

/**
 * Die Ladeordnung: eine Nummer je BEGONNENEM Ladevorgang, und je Liste die
 * Nummer des zuletzt ANGEWANDTEN.
 *
 * Die einzige verbliebene Zeitrechnung, und sie gehoert zum LADEN, nicht zur
 * Absicht: zwei Auffrischungen koennen sich ueberholen, und eine aeltere
 * Antwort darf den Stand nicht ueberschreiben, den eine juengere schon gesetzt
 * hat. Je Liste, weil ein Laden von Liste B ueber Liste A nichts aussagt.
 *
 * `_loadSeq` zaehlt Artikel- UND Listen-Ladevorgaenge: die Schwebe der
 * Loeschungen fragt bei beiden, ob eine Antwort vor oder nach dem DELETE
 * begonnen hat, und dafuer muss EINE Ordnung gelten. `_loadsInFlight` haelt
 * die Nummern der noch offenen Ladevorgaenge, damit die Schwebe weiss, ob noch
 * eine Antwort unterwegs ist, die einen geloeschten Artikel tragen koennte.
 */
let _loadSeq = 0;
const _appliedLoad = new Map();
// Die Nummer der zuletzt ANGEWANDTEN Listenantwort: eine aeltere, die danach
// eintrifft, ersetzt sie nicht (siehe `loadLists`).
let _appliedListsLoad = 0;
const _loadsInFlight = new Set();

/** Einen Ladevorgang beginnen: Nummer ziehen und als offen vermerken. */
function beginLoad() {
  const startedAt = ++_loadSeq;
  _loadsInFlight.add(startedAt);
  return startedAt;
}

/** Einen Ladevorgang abschliessen - angewandt, verworfen oder gescheitert. */
function endLoad(startedAt) {
  _loadsInFlight.delete(startedAt);
  pruneSettledRemovals();
}

/**
 * Ob eine Antwort, die bei `startedAt` begann, den schwebend geloeschten
 * Artikel noch tragen darf: im Undo-Fenster immer (der Server hat ihn), nach
 * dem DELETE nur, wenn sie vor der Bestaetigung losgeschickt wurde.
 */
function removalHides(entry, startedAt) {
  return entry.removedAt == null || entry.removedAt >= startedAt;
}

/**
 * Den Erfolg eines DELETE vermerken: ab jetzt filtert die Schwebe nur noch
 * Antworten, die vor diesem Moment begonnen haben.
 */
function confirmRemovals(ids) {
  for (const id of ids) {
    const entry = pendingRemovals.get(id);
    if (entry) entry.removedAt = _loadSeq;
  }
  pruneSettledRemovals();
}

/**
 * Bestaetigte Loeschungen fallen lassen, sobald keine Antwort mehr unterwegs
 * ist, die vor ihrer Bestaetigung begonnen hat. Ist nichts unterwegs, sofort.
 */
function pruneSettledRemovals() {
  let oldest = Infinity;
  for (const seq of _loadsInFlight) if (seq < oldest) oldest = seq;
  for (const [id, entry] of pendingRemovals) {
    if (entry.removedAt != null && entry.removedAt < oldest) pendingRemovals.delete(id);
  }
}
/**
 * Zu welcher Liste `state.items` gerade gehoert.
 *
 * `_appliedLoad` merkt sich je Liste, ob schon etwas Netzfrisches ankam -
 * `state.items` haelt aber immer nur EINE Liste. Ohne diese Unterscheidung
 * lehnte die Cache-Wache unten die gecachte Antwort fuer A ab, weil A irgendwann
 * einmal geladen war, und `switchList` zeichnete danach die noch liegenden
 * Artikel von B unter dem Reiter von A - ohne Fehlermeldung, und jede weitere
 * Aktion traf die falsche Liste.
 */
let _itemsListId = null;

/**
 * Den Bestand verwerfen - und mit ihm die Zugehoerigkeit.
 *
 * Die beiden gehoeren zusammen, und getrennt gesetzt laufen sie auseinander:
 * nach `state.items = []` im Fehlerzweig behauptete `_itemsListId` weiter, der
 * (leere) Bestand gehoere zu dieser Liste, und die Wache in `loadItems` lehnte
 * die einzige brauchbare Antwort - die gecachte - als Rueckschritt ab. Der
 * Aufrufer loeschte den Fehler, und die Liste stand als echt leer da.
 */
function clearItems() {
  state.items = [];
  _itemsListId = null;
}

/** Was die Zeile ZEIGT: die Absicht, sonst der Serverstand. */
function checkedOf(item) {
  const intent = intents.get(item?.id);
  return intent ? intent.value : (item?.is_checked ?? 0);
}

/**
 * Erfuellte Absichten fallen lassen: die Antwort traegt, was gewollt war.
 *
 * Der Vergleich ist der ganze Trick. Er braucht keine Uhr und keine
 * Ladenummer - eine Antwort, die den gewollten Wert traegt, BEWEIST, dass der
 * Server ihn hat, ganz gleich wann sie losgeschickt wurde. Und eine, die ihn
 * nicht traegt, beweist nichts: sie kann aelter sein als die Bearbeitung, aus
 * dem Offline-Cache kommen oder von einer fremden Aenderung erzaehlen. In
 * allen drei Faellen ist Warten richtig.
 */
function settleIntents(items, listId, { fromCache = false, startedAt = 0 } = {}) {
  // Eine Antwort aus dem Offline-Cache beweist nichts: sie kann beliebig alt
  // sein, und traegt sie den gewollten Wert zufaellig doch (zweimal antippen
  // fuehrt zum Ausgangswert zurueck), waere die Absicht faelschlich erfuellt.
  if (fromCache) return;
  for (const item of items) {
    const intent = intents.get(item.id);
    if (!intent || intent.listId !== listId) continue;
    // Erfuellt: die Antwort traegt, was gewollt war.
    const erfuellt = item.is_checked === intent.value;
    // Ueberholt: der Server hat diesen Artikel bestaetigt, und DIESE Antwort
    // begann danach - was sie sagt, ist juenger als die eigene Bearbeitung.
    const bestaetigt = settledAt.get(item.id);
    const ueberholt = bestaetigt != null && bestaetigt < startedAt;
    if (erfuellt || ueberholt) intents.delete(item.id);
  }
}

/** Der Haken einer Artikelzeile - das Element, das die Quittung traegt. */
function checkOf(container, id) {
  return container.querySelector(`.swipe-row[data-swipe-id="${id}"] .item-check`);
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.settleNow] die Zeile zieht sofort um statt nach der Pause
 * @param {object|null} [opts.extra] weitere Felder, die MIT dem Haken in
 *   derselben Anfrage geschrieben werden (das Zurueckholen ueber das
 *   Eingabefeld: Menge, Kategorie). Eine Anfrage, damit es kein Halb gibt -
 *   die Route schreibt alle Felder in einem UPDATE oder keines.
 * @returns {Promise<object|undefined>} die Antwort des Servers; undefined, wenn
 *   nichts geschrieben wurde oder der Schreibvorgang scheiterte
 */
async function toggleShoppingItem(id, checked, container, { settleNow = false, extra = null } = {}) {
  // Dritte Linie hinter Markup und Handler-Riegel: auch ein Aufruf, den ein
  // Rechtewechsel ueberholt hat, schickt nichts.
  if (readOnly()) return;
  const newVal = checked ? 0 : 1;
  const listId = state.activeListId;
  const item   = state.items.find((i) => i.id === id);

  // EINE ABSICHT, DIE HIER ERSETZT WIRD, MUSS ZWEI DINGE HINTERLASSEN.
  //
  // Ihre Zaehlerbuchung: die wird zurueckgenommen, denn die neue bucht gleich
  // ihre eigene. Sonst blieb die des ersten Antippens stehen, wenn dessen
  // Schreibvorgang spaeter schweigend scheitert (er ist ja ueberstimmt).
  //
  // Und ihren bestaetigten Wert: hat der Server sie schon angenommen, ist das
  // ab jetzt der SERVERSTAND. Ohne diese Zeile ging die Bestaetigung mit der
  // Absicht verloren, und ein Fehlschlag der neuen sprang an ihr vorbei auf
  // einen Stand zurueck, den der Server nicht mehr hatte.
  const vorher = intents.get(id);
  if (vorher) updateListCounter(vorher.listId, 0, -vorher.delta);

  // Das Delta zaehlt gegen den SERVERSTAND, nicht gegen das Gezeigte: so ist
  // jede Absicht fuer sich verrechenbar, und ihr Zuruecknehmen trifft genau
  // ihre eigene Buchung.
  const delta = (newVal ? 1 : 0) - (item?.is_checked ? 1 : 0);

  // Wo die Zeile JETZT steht - vor der neuen Absicht gelesen (siehe holdPlacement).
  const shownTicked = Boolean(item && checkedOf(item));
  const seq = ++_checkSeq;
  intents.set(id, { value: newVal, seq, listId, delta });
  // HAPTIK IM MOMENT DES TIPPS (Critique 2026-10-05, R16). Sie stand nach der
  // Serverantwort: die Zeile wechselte sofort, das Vibrieren kam mit der
  // Leitung hinterher. Die Zeile ist optimistisch, also ist es ihre Quittung auch.
  vibrate(10);
  if (item) {
    // Nur die betroffene Zeile aktualisieren — kein Komplett-Re-Render,
    // damit die Scroll-Position der Liste erhalten bleibt (Issue #276).
    updateItemRow(container, item);
    // DIE QUITTUNG GEHOERT DIESEM TIPP (R18). Sie hing als CSS-Animation an
    // `.item-check--checked` und lief deshalb bei jedem Neuzeichnen auf allen
    // abgehakten Zeilen. `updateItemRow` selbst quittiert nichts: es laeuft
    // auch fuer fremde Aenderungen und beim Zuruecksetzen nach einem Fehler.
    acknowledgeCheck(checkOf(container, id), { checked: newVal === 1 });
    // Die Zeile zieht um, sobald man innehaelt (#1816) - als einzelner Knoten,
    // die Liste um sie herum bleibt stehen. Das Zurueckholen ueber das
    // Eingabefeld wartet nicht: dort ist der Umzug selbst die Quittung.
    if (settleNow) settleItemPlacements(container, [id]);
    else holdPlacement(container, id, shownTicked);
    // userChecked NUR beim Abhaken selbst (#1039): das Zurueckholen eines
    // Artikels eroeffnet keinen neuen Feedback-Batch.
    updateCheckedActions(container, { userChecked: newVal === 1 });
    updateListCounter(listId, 0, delta);
    renderTabs(container);
  }

  try {
    const antwort = await api.patch(`/shopping/items/${id}`, { ...extra, is_checked: newVal });
    acknowledgeOwnChange(antwort);
    // BEWUSST OHNE AUFRAEUMEN. Die Absicht faellt erst, wenn eine Ladeantwort
    // den Wert traegt (`settleIntents`) - der Erfolg allein beweist der Zeile
    // nichts gegen eine Antwort, die gleich danach mit dem alten Stand kommt.
    //
    // Eine Ausnahme: ist diese Absicht schon ueberstimmt, wird ihr Ausgang
    // sonst gar nicht verbucht. Der Server steht jetzt auf `newVal`, also
    // gehoert das in den SERVERSTAND - nicht in die Absicht, die einem
    // spaeteren Antippen gehoert.
    // Der Server traegt jetzt `newVal` - das ist ab hier der SERVERSTAND, ganz
    // gleich ob diese Absicht noch die aktuelle ist. Der Zeitstempel daneben
    // schuetzt ihn vor einer Antwort, die vorher losgeschickt wurde.
    const current = state.items.find((i) => i.id === id);
    if (current) {
      // Verschiebt die Bestaetigung den Serverstand unter einer noch offenen
      // Absicht weg, war deren Buchung gegen die ALTE Basis gerechnet. Die
      // Anzeige aendert sich nicht (die Absicht ueberlagert weiter), also darf
      // der Zaehler jetzt nicht wandern - aber das Delta muss mitziehen,
      // damit sein Zuruecknehmen spaeter auf dem richtigen Wert landet.
      const offen = intents.get(id);
      if (offen) offen.delta -= (newVal ? 1 : 0) - (current.is_checked ? 1 : 0);
      current.is_checked = newVal;
    }
    settledAt.set(id, _loadSeq);
    return antwort;
  } catch (err) {
    // ZWEI GRUENDE, WARUM DIE EIGENE ABSICHT NICHT MEHR DA IST, und sie fuehren
    // auseinander. Ueberstimmt: ein neueres Antippen steht an, dessen Ausgang
    // entscheidet ueber Zeile, Zaehler UND Meldung - hier ist nichts zu tun.
    // Erfuellt: eine Antwort trug den Wert schon, weil jemand anderes im
    // Haushalt dasselbe getan hat. Dann steht die Zeile richtig, aber der
    // EIGENE Schreibvorgang ist trotzdem gescheitert und gehoert gemeldet.
    const intent = intents.get(id);
    if (intent && intent.seq !== seq) return;
    if (intent) {
      // DIE ABSICHT FAELLT, mehr passiert nicht. Was die Zeile danach zeigt,
      // ist der Serverstand - der aktuellste, den wir haben, auch wenn eine
      // Auffrischung ihn zwischendurch ausgetauscht hat. Es gibt keinen
      // gemerkten Wert mehr, der dabei veralten koennte.
      intents.delete(id);
      // Der Zaehler nimmt GENAU die Buchung zurueck, die das Setzen gemacht
      // hat - deshalb liegt sie in der Absicht und wird nicht neu berechnet.
      updateListCounter(intent.listId, 0, -intent.delta);
      const current = state.items.find((i) => i.id === id);
      if (current) {
        updateItemRow(container, current);
        // Der Haken ist zurueck, also auch die Zeile - aber nicht unter dem
        // Finger: laeuft gerade eine Pause, wartet sie mit.
        placeOrHold(container, id);
        updateCheckedActions(container);
      }
      renderTabs(container);
    }
    // ZURUECKGEROLLT HEISST: DIESER ARTIKEL, DIESER STAND, NOCH EINMAL (Critique
    // R21, D15). Wo die eigene Absicht zurueckgenommen wurde, nennt der Satz
    // den Artikel und wie er jetzt wieder steht. Hat jemand anderes dasselbe
    // getan (die Absicht ist erfuellt, die Zeile steht richtig), stimmt "wieder
    // offen" nicht - dort bleibt der allgemeine Satz.
    const name = state.items.find((i) => i.id === id)?.name;
    if (intent && name) {
      reportError(err, container, newVal ? 'common.errorCheckRolledBack' : 'common.errorUncheckRolledBack', { name });
    } else {
      reportError(err, container);
    }
  }
  return undefined;
}

/**
 * Löschen eines Artikels, fünf Sekunden lang widerrufbar: die Zeile geht sofort,
 * der Server-Delete erst nach Ablauf des Fensters (`scheduleUndoableDelete`).
 *
 * Benannt und geteilt, weil das Löschen in dieser Liste über ZWEI Wege geht -
 * den Knopf in der Zeile und die Wischgeste. Als Kopie nebeneinander lief das
 * auseinander: der Knopf hatte den Rückweg, der Wisch rief `api.delete` direkt
 * und löschte sofort und endgültig. Das war die einzige Stelle der App, an der
 * eine Geste unwiderruflich Daten entfernt - wer sie in Aufgaben und
 * Geburtstagen als harmlos gelernt hat, verlor hier ohne Rückweg.
 */
function deleteItemUndoable(id, container) {
  if (readOnly()) return;
  const item     = state.items.find((i) => i.id === id);
  const snapshot = item ? { ...item } : null;
  // Was die Zeile ZEIGT - danach richtet sich, was der Zaehler abzieht. Der
  // Schnappschuss daneben traegt den Serverstand, weil `state.items` nur den
  // fuehrt; eine noch laufende Absicht bleibt in ihrer Karte liegen und
  // ueberlagert den Artikel wieder, wenn das Loeschen zurueckgenommen wird.
  //
  // FRUEHER STAND HIER EIN SONDERFALL: der Merker musste beim Loeschen
  // aufgeraeumt und der Schnappschuss von einem optimistischen Wert
  // zurueckgezogen werden, sonst buchte ein spaeterer Fehlschlag ein zweites
  // Mal (gemessen: `item_total: 0, item_checked: -1`). Mit getrennter Absicht
  // gibt es nichts zurueckzuziehen und nichts doppelt zu buchen.
  const gebucht = Boolean(item && checkedOf(item));
  // DIE BUCHUNG DER OFFENEN ABSICHT IST MIT DIESEM LOESCHEN ABGEGOLTEN: der
  // Zaehler zieht gleich die ANZEIGE ab, und die enthaelt sie. Bliebe die
  // Quittung stehen, buchte ein spaeterer Fehlschlag ein zweites Mal ab -
  // gemessen `item_checked: -1` an einer einelementigen Liste.
  const offen = intents.get(id);
  if (offen) offen.delta = 0;
  // DIE LISTE GEHOERT ZUR AKTION, NICHT ZUM ZEITPUNKT DER RUECKNAHME. Das
  // Undo-Fenster ist fuenf Sekunden lang, und ein Listenwechsel darin tauscht
  // `state.items` samt `state.activeListId` aus. Wer danach zurueckholte, legte
  // den Artikel in die FALSCHE Liste und zaehlte deren Zaehler hoch. Steht so
  // schon seit dem Knopf; mit dem Wisch daneben ist es nur viel leichter zu
  // treffen.
  const listId = state.activeListId;

  // Optimistisch entfernen - und als schwebend vermerken, damit eine
  // Live-Auffrischung im Undo-Fenster die Zeile nicht zurueckbringt.
  pendingRemovals.set(id, { listId, checked: gebucht, removedAt: null });
  state.items = state.items.filter((i) => i.id !== id);
  updateItemsList(container);
  updateListCounter(listId, -1, gebucht ? -1 : 0);
  renderTabs(container);

  scheduleUndoableDelete({
    message: t('shopping.itemDeletedToast', { name: snapshot?.name ?? '' }),
    commit: async ({ keepalive }) => {
      let response;
      let alreadyGone = false;
      try {
        response = await api.delete(`/shopping/items/${id}`, { keepalive });
      } catch (err) {
        // JEMAND ANDERES HAT DEN ARTIKEL SCHON GELOESCHT: das Ziel ist
        // erreicht, also gilt das als Erfolg - kein Toast, und die Zeile kommt
        // nicht zurueck (`isAlreadyDeleted`). Alles andere ist ein Fehler.
        alreadyGone = isAlreadyDeleted(err, 'shopping_item_not_found');
        if (!alreadyGone) {
          // Schlaegt das DELETE fehl, bringt `restore` die Zeile zurueck, und
          // jede Antwort darf sie wieder tragen - sofort, nicht erst spaeter.
          pendingRemovals.delete(id);
          throw err;
        }
      }
      // Ohne Antwort gibt es keine Quittung: die Marke des Feeds bleibt stehen.
      if (response) acknowledgeOwnChange(response);
      // Bestaetigt, aber noch nicht geraeumt: eine Antwort, die vor dem DELETE
      // losging, traegt den Artikel noch (siehe `pendingRemovals`).
      confirmRemovals([id]);
      // Endgueltig weg: die Absicht kann von keiner Antwort mehr erfuellt oder
      // ueberholt werden und laege sonst tot in der Karte. Bis hierher bleibt
      // sie liegen - ein Zuruecknehmen im Undo-Fenster braucht sie, damit die
      // wiederhergestellte Zeile zeigt, was der Server inzwischen hat.
      intents.delete(id);
      // Der Stand der Seite war veraltet, also holt sie den frischen - still,
      // und erst NACH `confirmRemovals`: die Antwort beginnt dann nach der
      // Bestaetigung und gilt als Wahrheit des Servers, auch fuer den Zaehler.
      // Nicht beim Verlassen der Seite (`keepalive`): da zeichnet niemand mehr.
      if (alreadyGone && !keepalive) reloadAfterGone(container);
    },
    restore: (err) => {
      pendingRemovals.delete(id);
      if (snapshot) {
        // Der sichtbare Zustand nur, wenn die Liste noch die gezeigte ist -
        // sonst gehoert `state.items` bereits einer anderen. Der Server hat
        // nichts geloescht, also bringt `switchList` den Artikel beim
        // Zurueckwechseln ohnehin mit. Und nur, wenn die Zeile nicht schon
        // wieder da ist - sonst stuende sie zweimal.
        if (state.activeListId === listId && !state.items.some((i) => i.id === id)) {
          state.items.push(snapshot);
          state.items.sort((a, b) => a.id - b.id);
          updateItemsList(container);
        }
        // Zurueckgeholt wird die ANZEIGE, also samt der noch offenen Absicht -
        // und damit ist deren Quittung wieder gueltig. Sie wird berechnet,
        // nicht aufbewahrt: der Abstand zwischen dem, was sie will, und dem
        // Serverstand des Schnappschusses.
        if (offen && intents.get(id) === offen) {
          offen.delta = (offen.value ? 1 : 0) - (snapshot.is_checked ? 1 : 0);
        }
        updateListCounter(listId, 1, checkedOf(snapshot) ? 1 : 0);
        renderTabs(container);
      }
      if (err) reportError(err, container);
    },
  });
}

// --------------------------------------------------------
// Render-Bausteine
// --------------------------------------------------------

/**
 * Die Eintraege des Werkzeugmenues der gewaehlten Liste, in vier Gruppen:
 * Abgehakt | Liste | Stammdaten | Loeschen.
 *
 * DIE ABGEHAKT-GRUPPE (Critique 2026-10-05, R16). "In den Vorrat" und
 * "Abgehakt loeschen" lebten nur in der Sammel-Pille: fuenf Sekunden nach dem
 * ersten Abhaken eines Batches, danach unterdrueckt, bis die Zahl auf 0 faellt
 * (#1039). Wer im Laden zwanzig Artikel abhakt und zu Hause einraeumt, fand
 * den Weg in den Vorrat nicht wieder. Die Pille bleibt die Abkuerzung im
 * Moment des Abhakens; der DAUERHAFTE Ort ist dieses Menue - mit denselben
 * Handlern und denselben Rechtefragen (`pantryTransferOffered`, #1265).
 * Bei `read` entfaellt das ganze Menue (renderTabs), also auch die Gruppe.
 */
function listToolsItems() {
  const list = state.activeList;
  if (!list) return [];
  const checkedCount = state.items.filter((i) => checkedOf(i)).length;
  const checkedGroup = checkedCount ? [{
    group: t('shopping.checkedHint', { count: checkedCount }),
    items: [
      ...(pantryTransferOffered()
        ? [{ action: 'checked-to-pantry', label: t('shopping.toPantry'), icon: 'archive' }]
        : []),
      { action: 'clear-checked', label: t('shopping.clearChecked', { count: checkedCount }), icon: 'list-x', danger: true },
    ],
  }, { separator: true }] : [];
  return [
    ...checkedGroup,
    { action: 'rename-list', label: t('shopping.renameListLabel'), icon: 'pencil', id: list.id },
    { action: 'duplicate-list', label: t('shopping.duplicateListLabel'), icon: 'copy' },
    // Die Uebernahme schreibt auch in den Essensplan (`on_shopping_list`),
    // und die Route verlangt dafuer `meals: write` - schon fuer die
    // Vorschau (#1290). Ohne das endete der Eintrag im 403.
    ...(mayImportMealPlan(list.id)
      ? [{ action: 'import-meals', label: t('shopping.importMeals'), icon: 'utensils' }]
      : []),
    { action: 'send-list', label: t('shopping.sendList'), icon: 'mail' },
    { separator: true },
    // Nur am Finger (layout.css): holt die Griffe der Handsortierung zurueck,
    // die dort sonst neben dem Mehr-Knopf an der Daumenkante lagen (R23, D13,
    // list-row.css).
    { action: 'sort-mode', label: t('common.sortMode'), icon: 'arrow-up-down', checked: sortingMode },
    { action: 'manage-categories', label: t('shopping.manageCategories'), icon: 'tags' },
    { action: 'manage-stores', label: t('shopping.manageStores'), icon: 'store' },
    { separator: true },
    { action: 'delete-list', label: t('shopping.deleteListLabel'), icon: 'trash', id: list.id, danger: true },
  ];
}

function renderTabs(container) {
  const bar = container.querySelector('#list-tabs-bar');
  if (!bar) return;
  // DIE LEISTE SAGT, DASS SIE WEITERGEHT (R23, D13; Critique G3 "Listen-Chips:
  // + Neue Liste unter ..."). Mit zwei Listen lief sie am Telefon ueber, und
  // der Neu-Knopf stand angeschnitten hinter dem Werkzeugmenue - ohne Anriss
  // sah die Leiste vollstaendig aus. Einmal je Leiste verdrahtet (die Leiste
  // bleibt, nur ihr Inhalt wechselt).
  if (bar.dataset && !bar.dataset.fadeWired) {
    bar.dataset.fadeWired = '1';
    wireScrollFade(bar);
  }

  const tabsHtml = state.lists.map((list) => {
    const unchecked = list.item_total - list.item_checked;
    // Der Zähler ist aria-hidden, sonst klebt er am Buttonnamen („Einkauf23");
    // die Ansage steht als aria-label auf dem Tab selbst - dasselbe Muster wie
    // setSubTabBadge. „0 offene Artikel" deckt auch den ✓-Zustand ehrlich ab.
    //
    // DIE WAHL WIRD ANGESAGT, NICHT NUR GEFAERBT (R8 H11): bis dahin trug nur
    // `list-tab--active` den Zustand, und ein Screenreader las fuenf gleiche
    // Knoepfe. Die Leiste ist `role="group"` (sie haelt auch „Neue Liste"),
    // kein Tablist - `aria-selected` waere dort ungueltig, `aria-current`
    // sagt genau „das ist die gezeigte Liste".
    const active = list.id === state.activeListId;
    return `
      <button type="button" class="list-tab ${active ? 'list-tab--active' : ''}"
              data-action="switch-list" data-id="${list.id}"${active ? ' aria-current="true"' : ''}
              ${list.item_total > 0 ? `aria-label="${esc(list.name)}, ${esc(t('nav.shoppingOpen', { count: unchecked }))}"` : ''}>
        ${esc(list.name)}
        ${list.item_total > 0 ? `<span class="list-tab__count" aria-hidden="true">${unchecked > 0 ? unchecked : '✓'}</span>` : ''}
      </button>`;
  }).join('');

  bar.replaceChildren();
  // Führender Listen-Marker: signalisiert „das hier sind Listen" und grenzt die
  // Leiste sichtbar von den Küchen-Modul-Tabs darüber ab (dekorativ, aria-hidden).
  //
  // Am hinteren Ende die Aktionen der GEWÄHLTEN Liste. Sie standen bis 2026-08-11
  // in einem eigenen Kopf darunter, der den Namen der aktiven Liste ein zweites
  // Mal zeigte - der aktive Chip trägt ihn schon (Keine-sichtbare-
  // Titelwiederholung-Regel, DESIGN.md). Der Chip IST der Titel; was der Kopf
  // sonst noch trug, ist genau dieses Menü.
  //
  // Der Trigger klebt am rechten Rand (sticky), während die Chips darunter
  // durchscrollen - das Gegenstück zum Marker links. Sein Panel läuft über die
  // native Popover-API im Top-Layer und wird deshalb vom `overflow-x: auto`
  // dieser Leiste nicht geclippt; ein absolut positioniertes Eigenbau-Menü wäre
  // hier abgeschnitten worden.
  // Bei `read` entfaellt das GANZE Menue: jeder Eintrag schreibt (umbenennen,
  // duplizieren, uebernehmen, senden - ein POST -, verwalten, loeschen), und
  // ein Ausloeser ohne Eintraege waere ein Knopf, der nichts oeffnet.
  const ro = readOnly();
  const actionsHtml = state.activeList && !ro ? `
      ${pageToolsMenuHtml({
        id: 'list-actions-menu',
        // Der Name muss die Liste nennen: der Trigger steht nicht mehr neben
        // einer Überschrift, die den Bezug herstellt. „Mehr" allein ließe offen,
        // worauf sich „Löschen" bezieht - und das löscht die Liste des Haushalts.
        label: t('shopping.listActionsLabel', { name: state.activeList.name }),
        items: listToolsItems(),
      })}` : '';

  bar.insertAdjacentHTML('beforeend', `
    ${tabsHtml}
    ${ro ? '' : `<button class="list-tab__new" data-action="new-list" aria-label="${t('shopping.newListButton')}">
      <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>
    </button>`}
  `);
  if (window.lucide) window.lucide.createIcons({ el: bar });
  // Die gewaehlte Liste steht im Bild, auch wenn sie weiter rechts liegt -
  // nur wenn sie WECHSELT: ein Zaehlerstand baut die Leiste auch neu, und der
  // Daumen, der sie gerade quer geschoben hat, soll sie dort finden.
  if (bar.dataset && bar.dataset.activeList !== String(state.activeListId)) {
    bar.dataset.activeList = String(state.activeListId);
    const active = bar.querySelector('.list-tab--active');
    if (active && bar.scrollWidth > bar.clientWidth) {
      const a = active.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      if (a.left < b.left || a.right > b.right) bar.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
    }
  }

  // KUECHENKOPF (Kopfregel mobil, 2026-09-26): das Menue der gewaehlten Liste
  // ist das EINE Werkzeugmenue des Kopfs und steht im __actions-Slot - wie im
  // Essensplan und im Vorrat -, nicht mehr klebend am Ende der Chip-Leiste.
  // Eigener Traeger im Slot, weil der Router am Desktop den Primaerknopf in
  // denselben Slot dockt: ein replaceChildren() am Slot warfe ihn hinaus
  // (dieselbe Lehre wie #recipes-source-filter, test:hidden-cascade).
  const tools = container.querySelector('#shopping-tools');
  if (tools) {
    tools.replaceChildren();
    tools.insertAdjacentHTML('beforeend', actionsHtml);
    if (window.lucide) window.lucide.createIcons({ el: tools });
  }
}

/**
 * Die offene Liste an ein Haushaltsmitglied mailen (#944).
 *
 * ABSCHRIFT, KEIN ZUGANG. Der Dialog sagt beides: wie viele Artikel mitgehen
 * und dass es eine Momentaufnahme ist. Wer im Laden steht, haekelt nicht mit -
 * die Mail kann von spaeteren Aenderungen nichts wissen, und der Absender soll
 * das vorher lesen, nicht hinterher merken.
 *
 * Die Auswahl kennt nur Mitglieder MIT hinterlegter Adresse. Ein Name, den man
 * anklicken kann und der dann scheitert, ist eine Zusage, die nicht haelt; die
 * Route lehnt denselben Fall ohnehin ab, aber sie ist die zweite Verteidigung,
 * nicht die erste.
 */
async function openSendListDialog(container) {
  // Der Versand ist am Server ein POST und zaehlt dort als Schreiben.
  if (readOnly()) return;
  const listId = state.activeListId;
  const openCount = state.items.filter((item) => !checkedOf(item)).length;
  if (!openCount) {
    window.yuvomi.showToast(t('shopping.sendListEmpty'), 'warning');
    return;
  }

  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const context = captureOpenContext();
  let members = [];
  try {
    // Nicht `/family/members`: der zeigt dieselben Haushaltsmitglieder, prueft
    // aber nicht, ob jemand genau EINE gueltige Adresse hat. Dieser Endpunkt
    // fragt dieselbe Funktion wie die Versandroute, damit die Auswahl niemanden
    // anbietet, den der Server ablehnt - und umgekehrt.
    //
    // Sich selbst einzuschliessen ist Absicht: "schick mir die Liste aufs
    // Handy" ist derselbe Wunsch wie "schick sie meiner Mutter", und wer sie
    // sich selbst schickt, bekommt den Absendersatz nicht vorgesetzt (die
    // Route laesst ihn dann weg).
    const res = await api.get('/shopping/send-recipients');
    members = res.data || [];
  } catch {
    window.yuvomi.showToast(t('common.errorGeneric'), 'danger');
    return;
  }

  // WAEHREND DES LADENS KANN DIE LISTE GEWECHSELT HABEN. Der Dialog haelt
  // `listId` und die Artikelzahl von vorhin fest, sagt aber nirgends, welche
  // Liste er meint - er wuerde also die alte verschicken, waehrend auf dem
  // Bildschirm die neue steht. Bei etwas, das sich nicht zuruecknehmen laesst,
  // ist das der teuerste Fehler dieser Funktion.
  if (state.activeListId !== listId) return;
  if (!isModalContextCurrent(context)) return;

  if (!members.length) {
    window.yuvomi.showToast(t('shopping.sendListNoRecipients'), 'warning');
    return;
  }

  openModal({
    title: t('shopping.sendListTitle'),
    content: `
      <p class="form-hint">${esc(t('shopping.sendListDescription', { count: openCount }))}</p>
      <div class="form-group">
        <label class="form-label" for="send-list-recipient">${esc(t('shopping.sendListRecipient'))}</label>
        <select id="send-list-recipient" class="form-input">
          ${members.map((m) => `<option value="${m.id}">${esc(m.display_name)}</option>`).join('')}
        </select>
      </div>
      <p class="form-hint">${esc(t('shopping.sendListSnapshotHint'))}</p>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn--primary" id="send-list-confirm">${esc(t('shopping.sendListSubmit'))}</button>
      </div>`,
    onSave(panel) {
      panel.querySelector('#send-list-confirm').addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const select = panel.querySelector('#send-list-recipient');
        const userId = Number(select.value);
        const name = members.find((m) => m.id === userId)?.display_name ?? '';
        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          await api.post(`/shopping/${listId}/send`, { userId });
          closeModal({ force: true, context: modalContext });
          // BEWUSST KEIN success-Toast. Die Erfolgsmeldungen der App zeigen
          // nach 50 Bestaetigungen keine Flaeche mehr (`TOAST_SUCCESS_MAX` in
          // utils/toast-show.js; angesagt werden sie weiter) - richtig fuer
          // Handlungen, deren Ergebnis auf dem Bildschirm steht und die man
          // taeglich wiederholt. Ein Mailversand
          // ist das Gegenteil: er passiert selten, laesst sich nicht
          // zuruecknehmen, und sein Ergebnis liegt in einem fremden Postfach.
          // Wer hier nichts sieht, weiss nicht, ob die Liste unterwegs ist.
          window.yuvomi.showToast(t('shopping.sendListSent', { name }), 'info');
        } catch (err) {
          // Der Server nennt seinen Grund maschinenlesbar mit, damit die drei
          // Absagen hier in der Sprache der Oberflaeche stehen koennen. Alles
          // Unerwartete bekommt den allgemeinen Satz des Versands, nie den
          // Meldungstext des Servers (#1909).
          const byReason = {
            recipient_no_email: 'shopping.sendListRecipientNoEmail',
            smtp_unconfigured: 'shopping.sendListSmtpMissing',
            nothing_open: 'shopping.sendListEmpty',
          }[err.data?.reason];
          if (byReason) window.yuvomi.showToast(t(byReason), 'danger');
          else reportError(err, container, 'shopping.sendListError');
          btn.disabled = false;
        }
      });
    },
  });
}

/**
 * Liste duplizieren (#1103) - "der Einkauf letzte Woche war gut, das meiste
 * davon wieder", ohne die alte Liste anzutasten. Kategorie und Handsortierung
 * werden serverseitig immer übernommen; nur Häkchen/Menge/Notiz sind Flags.
 *
 * Artikelzahlen für die neue Liste kommen aus den schon geladenen Artikeln der
 * QUELL-Liste statt aus einem zweiten `GET /shopping` - genau die Zahlen, die
 * gleich kopiert werden, sind bereits im Client, ein Neuladen der ganzen
 * Listen-Übersicht dafür wäre eine Anfrage für eine Antwort, die schon da ist.
 */
async function openDuplicateListDialog(container) {
  if (readOnly()) return;
  const source = state.activeList;
  if (!source) return;

  openModal({
    title: t('shopping.duplicateListTitle', { name: source.name }),
    content: `
      <div class="form-group">
        <label class="form-label" for="duplicate-list-name">${esc(t('shopping.duplicateListNameLabel'))}</label>
        <input class="form-input" type="text" id="duplicate-list-name"
               value="${esc(t('shopping.duplicateDefaultName', { name: source.name }))}" autocomplete="off">
      </div>
      <div class="form-group">
        ${formSwitchRowHtml({ label: t('shopping.duplicateResetChecked'), checked: true, attrs: { id: 'duplicate-reset-checked' } })}
      </div>
      <div class="form-group">
        ${formSwitchRowHtml({ label: t('shopping.duplicateKeepQuantities'), checked: true, attrs: { id: 'duplicate-keep-quantities' } })}
      </div>
      <div class="form-group">
        ${formSwitchRowHtml({ label: t('shopping.duplicateKeepNotes'), checked: true, attrs: { id: 'duplicate-keep-notes' } })}
      </div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn--primary" id="duplicate-list-confirm">${esc(t('shopping.duplicateSubmit'))}</button>
      </div>`,
    onSave(panel) {
      panel.querySelector('#duplicate-list-confirm').addEventListener('click', async (event) => {
        const btn = event.currentTarget;
        const name = panel.querySelector('#duplicate-list-name').value.trim();
        if (!name) {
          reportFieldError(panel.querySelector('#duplicate-list-name'), t('common.nameRequired'));
          return;
        }
        const resetChecked   = panel.querySelector('#duplicate-reset-checked').checked;
        const keepQuantities = panel.querySelector('#duplicate-keep-quantities').checked;
        const keepNotes      = panel.querySelector('#duplicate-keep-notes').checked;

        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          const data = await api.post(`/shopping/${source.id}/duplicate`, {
            name, resetChecked, keepQuantities, keepNotes,
          });
          const itemTotal   = state.items.length;
          const itemChecked = resetChecked ? 0 : state.items.filter(checkedOf).length;
          state.lists.push({ ...data.data, item_total: itemTotal, item_checked: itemChecked });
          closeModal({ force: true, context: modalContext });
          await switchList(data.data.id, container);
          refocusAfterRender();
        } catch (err) {
          reportError(err, container, 'shopping.duplicateError');
          btn.disabled = false;
        }
      });
    },
  });
}

function renderListContent(container) {
  const content = container.querySelector('#list-content');
  if (!content) return;
  content.removeAttribute('aria-busy');

  // Listen nicht ladbar: Fehlerzustand statt Leerzustand. Muss VOR der
  // `!state.activeList`-Prüfung stehen - ohne geladene Listen ist auch keine
  // aktiv, und der Leerzustand darunter hätte „Keine Listen" behauptet und mit
  // „Neue Liste erstellen" ausgerechnet eine schreibende Handlung als einzigen
  // Ausweg angeboten (Critique P0, 2026-07-30).
  if (state.listsError) {
    mountLoadError(content, {
      title: t('shopping.listsLoadError'),
      description: t('common.loadErrorDescription'),
      error: state.listsError,
      retryLabel: t('common.retry'),
      // Das Router-Signal reist mit: ein Aufbau aus dem Retry-Knopf gehoert
      // zur selben Route und muss mit ihr fallen (#976).
      onRetry: () => render(container, { user: { id: state.currentUserId }, signal: _routeSignal }),
    });
    return;
  }

  if (!state.activeList) {
    // Ohne aktive Liste gibt es nichts zu benennen: renderTabs lässt die
    // Aktionszone der Leiste dann weg, statt vier tote Menü-Einträge zu zeigen.
    // Geteilter Renderer (utils/empty-state.js), damit dieser Zustand dieselbe
    // Reihenfolge und Rolle trägt wie die drei Geschwister-Tabs.
    // Bei `read` bleibt nur der Titel: Beschreibung und Hinweis laden zum
    // Anlegen und Fuellen ein, und der Knopf, den sie meinen, entfaellt
    // (Regel 9 in utils/module-access.js).
    const ro = readOnly();
    mountEmptyState(content, {
      icon: 'shopping-cart',
      title: t('shopping.noLists'),
      description: ro ? undefined : t('shopping.noListsDescription'),
      // Nennt die EINGEHENDE Station des Kreislaufs (der Essensplan füllt die
      // Liste) - wie der Vorrat, dessen Hinweis auf den Einkauf zeigt. Dieser
      // Zustand war der einzige der vier ohne Hinweis (Critique 2026-07-29).
      hint: ro ? undefined : t('shopping.noListsHint'),
      action: ro ? null : {
        tone: 'secondary',
        label: t('shopping.newListButton'),
        icon: 'plus',
        onClick: () => container.querySelector('[data-action="new-list"]')?.click(),
      },
    });
    return;
  }

  content.replaceChildren();
  content.insertAdjacentHTML('beforeend', `
    ${readOnly() ? '' : `<!-- Quick-Add -->
    <div class="quick-add">
      <form class="quick-add__form" id="quick-add-form" novalidate autocomplete="off">
        <div class="quick-add__input-wrap">
          <input class="quick-add__input" type="text" id="item-name-input"
                 placeholder="${t('shopping.itemNamePlaceholder')}" aria-label="${t('shopping.itemNameLabel')}" autocomplete="off">
          <div class="autocomplete-dropdown" id="autocomplete-dropdown" hidden></div>
        </div>
        <input class="quick-add__qty" type="text" id="item-qty-input"
               placeholder="${t('shopping.itemQtyPlaceholder')}" aria-label="${t('shopping.itemQtyLabel')}" autocomplete="off">
        <select class="quick-add__cat" id="item-cat-select" aria-label="${t('shopping.categoryLabel')}">
          ${state.categories.map((c) => `<option value="${esc(c.name)}" ${c.name === DEFAULT_CATEGORY_NAME ? 'selected' : ''}>${esc(categoryLabel(c.name))}</option>`).join('')}
        </select>
        <!-- EIN WORT STATT EINES ZEICHENS (R24, Critique G3-Einkauf-P3-1): hier
             stand eine nackte Return-Glyphe (Re-Critique 2026-09-28, A4 P2-4:
             kein zweites "+" neben der Kopf-Pille). Ein Pfeil ohne Wort sagt
             nur dem etwas, der Enter schon kennt; der ruhige Knopf mit
             „Hinzufuegen" sagt es jedem und bleibt dabei sekundaer. -->
        <button class="btn btn--secondary btn--sm quick-add__btn" type="submit">${esc(t('common.add'))}</button>
      </form>
    </div>`}

    <!-- Die Sammelaktions-Leiste stand hier als statischer Block über der
         Liste. Seit Etappe 5 ist sie eine Pille in der unteren Shell-Zone
         (utils/bulk-pill.js) - der Grund steht dort und an .list-bulkbar in
         layout.css: 103px Listenfläche für einen einzigen abgehakten Artikel.
         Die alte Begründung („Geschwister der Liste, nicht Kind: mountItems()
         leert #items-list") ist damit erledigt statt umgezogen - was gar nicht
         mehr in dieser Seite hängt, kann von ihrem Rendern nicht getroffen
         werden. -->

    <!-- Artikel-Liste; Inhalt via mountItems(), damit der Leerzustand über den
         geteilten Renderer läuft statt als HTML-String hier drin. -->
    <div class="list-scroller page-scrollport items-list" data-scroll-port="shopping" id="items-list"></div>

    <!-- Ansage für Umsortierungen (#678), wie im Kategorie-Manager: das
         aria-label des Griffs allein ist zu leise - ob ein Screenreader die
         Label-Änderung am fokussierten Element vorliest, ist von Programm zu
         Programm verschieden. Eine Live-Region ist die verlässliche Zusage. -->
    <div class="sr-only" role="status" aria-live="polite" id="items-reorder-announce"></div>
  `);

  // Der Listenteil kommt aus updateItemsList - mountItems, Stagger,
  // Wischgesten, Sortierung und die Sammelaktions-Leiste, die erst dann
  // feststeht, wenn die abgehakten Artikel im DOM stehen.
  //
  // NICHT ein zweites Mal aufgezählt: die Aufzählung stand hier neben der in
  // updateItemsList und hatte genau einen Schritt verloren. `wireSwipeGestures`
  // lief nur im Nachlade-Pfad, also erst, wenn die Liste ein ZWEITES Mal gebaut
  // wurde - beim ersten Öffnen der Seite antwortete keine Zeile auf die Geste.
  // Der Aufruf stand seit dem Tag falsch, an dem die Geste eingeführt wurde.
  updateItemsList(container);

  // Für den ganzen Inhalt, nicht nur die Liste: Quick-Add und Kopfzeile tragen
  // eigene Icons. Die Zeilen zeichnet updateItemsList in Sicht-Reihenfolge
  // (`drawItemIcons`) - ein Lauf ueber den ganzen Inhalt holte die
  // aufgeschobenen sofort nach.
  if (window.lucide) {
    for (const el of content.children) if (el.id !== 'items-list') window.lucide.createIcons({ el });
  }
  wireAutocomplete(container);
  wireQuickAdd(container);
  syncQuickAddDisclosure(container, false);
}

/**
 * Füllt den Artikel-Container: entweder Kategorie-Gruppen oder den
 * Leerzustand über den geteilten Renderer.
 *
 * Der Leerzustand lag vorher als HTML-String in `renderItems()` und trug als
 * einziger im Modul ein handgezeichnetes Inline-SVG statt eines Lucide-Icons -
 * dieselbe Warenkorb-Form, nur mit eigener Strichstärke (Critique 2026-07-29).
 */
function mountItems(listEl, container) {
  if (!listEl) return;

  // Artikel nicht ladbar: eigener Fehler mit eigener Wiederholung. Die Liste
  // existiert und ist im Kopf benannt - nur ihr Inhalt fehlt, also lädt der
  // Retry auch nur diese eine Liste nach.
  if (state.itemsError) {
    mountLoadError(listEl, {
      title: t('shopping.itemsLoadError'),
      description: t('common.loadErrorDescription'),
      error: state.itemsError,
      retryLabel: t('common.retry'),
      onRetry: container
        ? () => switchList(state.activeListId, container)
        : undefined,
    });
    return;
  }

  if (!state.items.length) {
    // Bei `read` nur der Zustand: Beschreibung („Der Name genuegt ...") und
    // Hinweis (abgehakte Artikel in den Vorrat) meinen beide eine Handlung.
    // Der Hinweis nennt die Kapsel „In den Vorrat" und steht deshalb nur, wo
    // sie auch steht (#1607) - dieselbe Frage wie in updateCheckedActions().
    const ro = readOnly();
    mountEmptyState(listEl, {
      icon: 'shopping-cart',
      title: t('shopping.emptyList'),
      description: ro ? undefined : t('shopping.emptyListDescription'),
      hint: ro || !pantryTransferOffered() ? undefined : t('emptyHint.shopping'),
      // KEIN KNOPF (R23 D14, Critique G3 P2): er klickte nur den FAB, und
      // ueber der leeren Liste steht die Schnelleingabe - zwei Wege genuegen.
    });
    return;
  }

  // DER ERSTE AUFBAU ZEICHNET NUR, WAS IM BILD STEHT (Critique R22-F, F2.1):
  // jede andere Zeile steht als Platzhalter in ihrer Hoehe (48px, die
  // Spalten verteilen also schon richtig) und kommt in Happen nach
  // (utils/row-fill.js). Jeder spaetere Aufbau zeichnet ganz.
  const fill = beginRowFill(listEl, { group: '.list-group' });
  listEl.replaceChildren();
  // EINE HUELLE UM DIE GRUPPEN (R11 H5): sie ist die Flaeche, die am Desktop
  // in zwei Spalten packt (shopping.css, `.items-lanes`). Der Scroller selbst
  // kann das nicht - mit begrenzter Hoehe liefe Multicol seitlich ueber.
  // Mobil ist sie `display: contents` und aendert nichts.
  listEl.insertAdjacentHTML('beforeend', `<div class="items-lanes">${renderItems(fill.rows)}</div>`);
  listEl.insertAdjacentHTML('beforeend', renderShoppingSummaryShell());
  // DIE SPALTEN SCHIEBEN AUF, WAS NICHT IN SICHT IST - erst nachdem jede
  // Kategorie einmal ganz gelegt ist und sich ihre Hoehe gemerkt hat
  // (shopping.css, `.items-lanes.is-sized`; Critique R22-F F2.2).
  const lanes = listEl.querySelector('.items-lanes');
  applyLaneFreeze(lanes);
  afterNextPaint().then(() => {
    if (!lanes?.isConnected) return;
    lanes.classList.add('is-sized');
    freezeLanes(lanes);
  });
  // Nachgekommene Zeilen bekommen Zeichen und Wischgeste wie die ersten.
  fill.start({
    onRows: (rows) => {
      drawRowIcons(rows);
      if (container && !readOnly()) wireSwipeGestures(container);
    },
  });
}

/*
 * DIE SPALTEN BLEIBEN, WIE SIE BEIM LADEN STANDEN (R23, D13; Critique G3
 * P1/P2 "Kategorien wechseln Spalte beim Abhaken"). Am Desktop verteilt
 * Multicol die Kategorien auf zwei Spalten und gleicht nach jeder
 * Hoehenaenderung neu aus: ein abgehakter Artikel machte „Fleisch & Fisch"
 * um eine Zeile kuerzer, und die Kategorie sprang in die linke Spalte - unter
 * dem Finger, der gerade die naechste Zeile treffen wollte.
 *
 * Nach dem ersten Bild einer Liste merkt sich die Seite, mit welcher
 * Kategorie die zweite Spalte beginnt, und erzwingt dort den Umbruch
 * (`break-before: column`, shopping.css). Mit genau einem erzwungenen Umbruch
 * und zwei Spalten kann der Ausgleich nichts mehr verschieben: links steht,
 * was davor kommt, rechts der Rest. Neu bestimmt wird nur beim Laden und beim
 * Listenwechsel (switchList setzt zurueck); jeder Neubau dazwischen setzt den
 * gemerkten Umbruch wieder. Leert sich die Kategorie am Umbruch, wandert er
 * auf die naechste sichtbare (syncGroupChrome).
 */
let laneBreak = { listId: null, key: null };

/** Sortiermodus am Finger (R23, D13, list-row.css): Griffe nur, solange er an ist. */
let sortingMode = false;

/** Schluessel einer Gruppe fuer den Spaltenumbruch: Kategorie oder „Abgehakt". */
function laneKey(groupEl) {
  return groupEl.classList.contains('item-ticked') ? '\u0000ticked' : (groupEl.dataset.category ?? '');
}

function laneGroups(lanes) {
  return Array.from(lanes?.children ?? []).filter((el) => el.classList?.contains('list-group'));
}

/** Setzt den gemerkten Umbruch auf die Gruppe mit diesem Schluessel (oder die naechste sichtbare). */
function applyLaneFreeze(lanes) {
  if (!lanes || laneBreak.listId !== state.activeListId || laneBreak.key == null) return;
  const groups = laneGroups(lanes);
  let target = groups.find((g) => laneKey(g) === laneBreak.key) ?? null;
  if (target?.hidden) target = groups.slice(groups.indexOf(target) + 1).find((g) => !g.hidden) ?? null;
  for (const g of groups) g.toggleAttribute('data-lane-break', g === target);
  lanes.classList.toggle('is-frozen', Boolean(target));
}

/** Liest nach dem ersten Bild, wo die zweite Spalte beginnt - nur einmal je Liste. */
function freezeLanes(lanes) {
  if (laneBreak.listId === state.activeListId && laneBreak.key != null) return;
  if (getComputedStyle(lanes).columnCount !== '2') return;
  const box = lanes.getBoundingClientRect();
  const mid = box.left + box.width / 2;
  const rtl = getComputedStyle(lanes).direction === 'rtl';
  const first = laneGroups(lanes).find((g) => {
    if (g.hidden) return false;
    const b = g.getBoundingClientRect();
    return rtl ? b.right <= mid : b.left >= mid;
  });
  if (!first) return;
  laneBreak = { listId: state.activeListId, key: laneKey(first) };
  applyLaneFreeze(lanes);
}

/**
 * @param {(items: object[], render: (item: object) => string) => string} [rowsHtml]
 *   baut die Zeilen einer Kategorie - der erste Aufbau setzt dort Platzhalter
 *   (utils/row-fill.js)
 */
function renderItems(rowsHtml = (items, render) => items.map(render).join('')) {
  const { groups, ticked } = listSections(state.items);
  pruneCollapsedCategories(groups);
  // Geteilte Gruppen-Grammatik (styles/list-row.css): .list-group ordnet,
  // .row-carrier trägt die Fläche und die Trennlinien. Die Zeilen selbst
  // sind flächenlos - vorher war Einkaufen eine Trennlinien-Liste und der Vorrat
  // eine Kartenliste, dieselbe Sache in zwei Paradigmen (Critique 2026-07-30).
  //
  // Gruppenkopf als echter Knopf im h2 (#1039, Muster aus tasks.js/#812): nur
  // ein <button> kennt die Tastatur und traegt aria-expanded ueberhaupt. Die
  // Zeilen (.row-carrier) bleiben bei [hidden] im DOM - ein Rerender wuerde
  // Sortable-Instanzen und Swipe-Closures verwerfen, nur um eine Gruppe
  // zuzuklappen.
  return groups.map(([cat, items], idx) => {
    const key = categoryStorageKey(cat);
    const collapsed = state.collapsedCategories.has(key);
    const rowsId = `shopping-category-rows-${idx}`;
    return `
    <div class="list-group item-category" data-category="${esc(cat)}" ${items.length ? '' : 'hidden'}>
      <h2 class="list-group__title">
        <button type="button" class="list-group__toggle" data-category-toggle="${esc(key)}"
                aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="${rowsId}">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${collapsed ? ' list-group__chevron--collapsed' : ''}"></i>
          <span>${esc(categoryLabel(cat))}</span>
        </button>
        <span class="list-group__count">${items.length}</span>
      </h2>
      <div class="row-carrier" id="${rowsId}" ${collapsed ? 'hidden' : ''}>
        ${rowsHtml(items, renderItem)}
      </div>
    </div>`;
  }).join('') + renderTickedSection(ticked);
}

/**
 * Der Abschnitt „Abgehakt" (#1816): EINE Gruppe am Listenende, von Haus aus
 * zu. Dieselbe Grammatik wie ein Kategoriekopf - Knopf im h2, Winkel, Wort,
 * Zaehlstand -, damit er sich bedient wie die Gruppen darueber.
 *
 * DER ZAEHLSTAND GEHOERT ZUM NAMEN DES KNOPFS (`aria-labelledby` auf Wort und
 * Zahl): zugeklappt ist die Zahl alles, was der Abschnitt ueber seinen Inhalt
 * sagt. Sie steht als eigener Knoten da, weil `syncGroupChrome` sie beim
 * Wandern einer Zeile fortschreibt.
 *
 * Steht auch leer im DOM (`hidden`): der erste abgehakte Artikel braucht
 * seinen Traeger, ohne dass die Liste neu gebaut wird.
 */
function renderTickedSection(ticked) {
  const open = state.tickedOpen;
  return `
    <div class="list-group item-ticked" ${ticked.length ? '' : 'hidden'}>
      <h2 class="list-group__title">
        <button type="button" class="list-group__toggle" data-ticked-toggle
                aria-expanded="${open ? 'true' : 'false'}" aria-controls="shopping-ticked-rows"
                aria-labelledby="shopping-ticked-label shopping-ticked-count">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${open ? '' : ' list-group__chevron--collapsed'}"></i>
          <span id="shopping-ticked-label">${t('shopping.tickedSection')}</span>
        </button>
        <span class="list-group__count" id="shopping-ticked-count">${ticked.length}</span>
      </h2>
      <div class="row-carrier" id="shopping-ticked-rows" ${open ? '' : 'hidden'}>
        ${ticked.map(renderItem).join('')}
      </div>
    </div>`;
}

/**
 * Dezente Inline-Indikatoren (Progressive Disclosure): zeigen an, dass ein
 * Artikel zusätzliche Details (Link/Notiz) trägt, ohne die Zeile zu überladen.
 * Rein visuell (aria-hidden) — der Zugang läuft über den beschrifteten Details-Button.
 */
function renderItemMeta(item) {
  const bits = [];
  if (item.url)   bits.push('<i data-lucide="link" class="item-meta__icon" aria-hidden="true"></i>');
  if (item.notes) bits.push('<i data-lucide="sticky-note" class="item-meta__icon" aria-hidden="true"></i>');
  return bits.length ? `<span class="item-meta">${bits.join('')}</span>` : '';
}

// Wie viele Tags eine Zeile zeigt, bevor sie zusammenfasst - wie auf den
// Aufgabenkarten, die am 12.08.2026 aus demselben Grund von drei auf EINEN
// gegangen sind: die Etiketten standen dort in einer Metazeile, die umbrach,
// hier auf einer dritten Zeile. Beides macht aus einer 64px-Zeile eine mit 91.
const ITEM_TAGS_VISIBLE = 1;

/**
 * Gespiegelte VTODO-CATEGORIES eines Einkaufspostens (#586).
 *
 * Anzeige, keine Bedienung: die Etiketten gehören der CalDAV-Quellliste, Yuvomi
 * verwaltet sie hier nicht und schreibt sie auch nicht zurück. Deshalb <span>
 * statt Button - anders als in den Aufgaben, wo ein Klick danach filtert.
 */
function renderItemTags(tags) {
  if (!tags?.length) return '';
  const shown = tags.slice(0, ITEM_TAGS_VISIBLE);
  const rest  = tags.length - shown.length;
  const chips = shown.map((tag) => `<span class="tag list-row__tag">${esc(tag)}</span>`);
  if (rest > 0) {
    chips.push(`<span class="tag list-row__tag list-row__tag--more"
                      title="${esc(tags.slice(ITEM_TAGS_VISIBLE).join(', '))}">+${rest}</span>`);
  }
  // KEIN eigener Block mehr: die Etiketten stehen in der Metazeile neben der
  // Menge, nicht als dritte Zeile darunter. Als Block kosteten sie 27px in
  // jeder Zeile, die welche hat - gemessen 90,9px gegen 64px, und das war die
  // ganze Streuung des Einkaufs.
  return chips.join('');
}

/**
 * Traegt der Artikel etwas, das NUR im Bearbeiten-Dialog steht? Name, Menge,
 * Etiketten und (ueber die Gruppe) die Kategorie zeigt die Zeile selbst; Preis,
 * Laden, Link und Notiz nicht. Nur dann hat die Leseansicht bei `read` etwas zu
 * sagen, und nur dann bekommt die Zeile ihren Knopf - die Antwort folgt dem
 * DATENSATZ (Regel 2), ein Knopf ohne neuen Inhalt sagte nichts, was die Zeile
 * nicht schon sagt.
 */
function hasReadDetails(item) {
  return item.price_cents != null || Boolean(storeName(item)) || Boolean(item.url) || Boolean(item.notes);
}

/** Name des Ladens eines Artikels, leer, wenn keiner (mehr) gesetzt ist. */
function storeName(item) {
  if (item?.store_id == null) return '';
  return state.stores.find((st) => st.id === item.store_id)?.name ?? '';
}

/**
 * Der Haken als ZEICHEN (#1265 P4, Bauart `.task-status-btn--static`): ein
 * `span role="img"`, dessen Beschriftung den Zustand nennt, statt eines
 * deaktivierten Knopfs, der „abhaken" verspraeche. Kein `data-action`: der
 * Zeilenklick sucht den Knopf ueber genau dieses Attribut und findet so nichts.
 */
function itemStateLabel(item) {
  return `${item.name}: ${t(checkedOf(item) ? 'shopping.itemStateChecked' : 'shopping.itemStateOpen')}`;
}

function renderItemCheck(item, isDone) {
  if (readOnly()) {
    return `
        <span class="item-check item-check--static ${isDone ? 'item-check--checked' : ''}"
              role="img" aria-label="${esc(itemStateLabel(item))}">
          <i data-lucide="check" class="item-check__icon" aria-hidden="true"></i>
        </span>`;
  }
  return `
        <button class="item-check ${isDone ? 'item-check--checked' : ''}"
                data-action="toggle-item" data-id="${item.id}" data-checked="${checkedOf(item)}"
                aria-label="${isDone ? t('shopping.markUndoneLabel', { name: esc(item.name) }) : t('shopping.markDoneLabel', { name: esc(item.name) })}">
          <i data-lucide="check" class="item-check__icon" aria-hidden="true"></i>
        </button>`;
}

/**
 * Die Bedienzone bei `read`: hoechstens der Knopf zur Leseansicht, und nur,
 * wenn es dort etwas zu lesen gibt. Der Container bleibt auch leer stehen,
 * damit die Zeile ihre Form behaelt.
 */
function renderReadActions(item) {
  if (!hasReadDetails(item)) return '';
  return `
          <button class="row-action" data-action="item-details" data-id="${item.id}"
                  aria-label="${esc(readDetailsLabel(item.name))}">
            <i data-lucide="info" class="icon-md" aria-hidden="true"></i>
          </button>`;
}

function renderItem(item) {
  const isDone = Boolean(checkedOf(item));
  const ro = readOnly();
  return `
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id="${item.id}" data-swipe-checked="${checkedOf(item)}">
      ${ro ? '' : `<div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">${deferredRevealHtml(`
        <i data-lucide="${isDone ? 'rotate-ccw' : 'check'}" class="icon-xl" aria-hidden="true"></i>
        <span>${isDone ? t('shopping.swipeBack') : t('shopping.swipeCheck')}</span>`)}
      </div>
      <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">${deferredRevealHtml(`
        <i data-lucide="trash-2" class="icon-xl" aria-hidden="true"></i>
        <span>${t('shopping.swipeDelete')}</span>`)}
      </div>`}
      <div class="list-row shopping-item ${isDone ? 'shopping-item--checked' : ''}${ro ? ' shopping-item--static' : ''}"
           data-item-id="${item.id}">
        ${renderItemCheck(item, isDone)}
        <div class="list-row__main">
          <div class="list-row__name">${esc(item.name)}${renderItemMeta(item)}</div>
          ${renderItemDetailsMeta(item) || item.tags?.length ? `<div class="list-row__meta">
            ${renderItemDetailsMeta(item)}
            ${renderItemTags(item.tags)}
          </div>` : ''}
        </div>
        <!-- Geteilte .row-action-Grammatik aus layout.css (app-weit von sieben
             Modulen genutzt), gruppiert in der geteilten .list-row__actions -
             vorher hingen die zwei Buttons als direkte Flex-Kinder in der Zeile,
             wodurch die Bedienzone in jedem Tab anders zusammengesetzt war. -->
        <div class="list-row__actions">
          ${ro ? renderReadActions(item) : `${/* ZWEI SICHTBAR, DER REST IM MEHR-KNOPF (Entscheidung 2026-10-07,
               utils/row-action.js): Stift und Papierkorb standen in jeder der
               23 Zeilen - drei Dauer-Aktionen neben dem Haken. Bearbeiten und
               Loeschen sind jetzt Eintraege mit Wort; Loeschen bleibt
               widerrufbar (Undo-Toast) und per Wischen erreichbar.
               MEHR VOR DEM GRIFF (R21, D10 Zeilen-Endzone): der Griff steht
               in jeder sortierbaren Liste ganz rechts, wie in den Aufgaben -
               hier stand er als einziges Modul vor dem Mehr-Knopf. */ ''}
          ${rowMenuHtml({
            id: `shopping-item-menu-${item.id}`,
            label: t('common.moreActionsNamed', { name: item.name }),
            defer: true,
            items: [
              { action: 'item-details', id: item.id, icon: 'pencil', label: t('common.edit') },
              { action: 'delete-item', id: item.id, icon: 'trash-2', label: t('common.delete'), danger: true },
            ],
          })}
          <!-- Griff für die Handsortierung (#678). Ein BUTTON, kein role="img"
               wie im Kategorie-Manager: dort steht daneben ein Auf/Ab-Paar als
               Tastaturpfad, hier trägt der Griff ihn selbst (Pfeiltasten bei
               Fokus). Die Einkaufszeile hat schon Abhaken, Details, Löschen und
               zwei Wischgesten - zwei weitere Knöpfe hätten die Bedienzone auf
               dem Handy zugestellt. -->
          <button class="row-action list-row__drag" data-action="reorder-handle" data-id="${item.id}"
                  aria-label="${t('shopping.reorderHandle', { name: esc(item.name) })}"
                  title="${t('shopping.reorderHandleHint')}">
            <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
          </button>
`}
        </div>
      </div>
    </div>`;
}

// --------------------------------------------------------
// Autocomplete
// --------------------------------------------------------

let autocompleteTimeout = null;

/** Gleicher Name, Gross-/Kleinschreibung egal - wie der Vorschlag selbst sucht (COLLATE NOCASE). */
function sameName(a, b) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
}

/**
 * Der abgehakte Artikel dieses Namens auf der OFFENEN Liste, sonst undefined.
 *
 * NUR, WENN DER BESTAND DIESER LISTE GEHOERT. Nach einem Listenwechsel traegt
 * `state.items` bis zum Ende des Ladens noch die verlassene Liste
 * (`_itemsListId`); ein Treffer dort holte einen Artikel auf einem Zettel
 * zurueck, den niemand mehr ansieht, und auf dem offenen entstuende nichts.
 * Dann gilt der Name als neu und wird auf der offenen Liste angelegt.
 */
function tickedItemNamed(name) {
  if (!String(name ?? '').trim()) return undefined;
  if (_itemsListId !== state.activeListId) return undefined;
  return state.items
    .filter((i) => checkedOf(i) && sameName(i.name, name))
    .sort((a, b) => byRank(a, b))[0];
}

/**
 * Holt eine abgehakte Zeile zurueck, statt eine zweite gleichen Namens
 * anzulegen (#1816). Der Haken faellt ueber denselben Weg wie ein Tipp auf die
 * Zeile (`toggleShoppingItem`: Absicht, Zaehler, Fehlerbild).
 *
 * WAS DAS FORMULAR SAGT, UEBERSCHREIBT; WAS ES NICHT SAGT, BLEIBT. Eine
 * getippte Menge ersetzt die der Zeile, ein leeres Mengenfeld laesst sie
 * stehen. Die Kategorie reist nur mit, wenn sie im Formular GEWAEHLT wurde
 * (`category` ist sonst undefined): das Auswahlfeld zeigt immer irgendeinen
 * Wert, und eine Zeile, deren Kategorie es dort gar nicht (mehr) gibt, wuerde
 * sonst still auf den zufaellig angezeigten umgeschrieben.
 *
 * @returns {Promise<boolean>} ob die Zeile wieder offen ist
 */
async function reviveTickedItem(container, item, { quantity, category }) {
  const id = item.id;
  const changes = {};
  if (quantity && quantity !== (item.quantity ?? null)) changes.quantity = quantity;
  if (category && category !== item.category) changes.category = category;
  const hatAenderung = Object.keys(changes).length > 0;

  // HAKEN UND FELDER IN EINER ANFRAGE. Als zwei Anfragen gab es ein Halb: der
  // Haken fiel, das Schreiben der Menge scheiterte, und das Formular meldete
  // trotzdem "ist wieder auf der Liste" und leerte sich - die getippte Menge
  // war weg und die Fehlermeldung von der Erfolgsmeldung ueberschrieben.
  const antwort = await toggleShoppingItem(id, 1, container, {
    settleNow: true, extra: hatAenderung ? changes : null,
  });

  const current = state.items.find((i) => i.id === id);
  if (!current || checkedOf(current)) return false;

  if (hatAenderung && antwort?.data) {
    // Den Haken traegt die Absicht bzw. die Bestaetigung von eben - die
    // Antwort hier kann ihn nicht besser kennen.
    Object.assign(current, antwort.data, { is_checked: current.is_checked });
    if ('category' in changes) updateItemsList(container);
    else refreshItemName(container, current);
  }
  return true;
}

/**
 * Übernimmt eine gewählte Vorschlagszeile ins Formular (#1103): Name immer,
 * Kategorie/Menge nur, wenn die Zeile sie kennt. Eine Kategorie, die es im
 * Haushalt nicht mehr gibt (umbenannt/gelöscht seit dem letzten Einkauf),
 * bleibt beim aktuellen Stand des Feldes stehen, statt eine ungültige Option
 * zu erzwingen - `<select>` würde sie ohnehin nur stillschweigend ignorieren.
 */
function applyAutocompleteSuggestion(container, el) {
  const nameInput = container.querySelector('#item-name-input');
  const qtyInput  = container.querySelector('#item-qty-input');
  const catSelect = container.querySelector('#item-cat-select');
  if (!nameInput) return;

  // Was hier ins Kategoriefeld kommt, hat niemand gewaehlt (siehe reviveTickedItem).
  quickAddCategoryChosen = false;

  // STEHT DER NAME ABGEHAKT AUF DIESER LISTE, MEINT DIE WAHL DIESE ZEILE (#1816).
  // Das Formular zeigt dann IHRE Werte, nicht die des juengsten Namensvetters
  // auf irgendeiner Liste: was beim Absenden zurueckkommt, soll dastehen. Ein
  // Merker ist dafuer nicht noetig - das Absenden gleicht den Namen selbst ab,
  // gewaehlt oder getippt.
  const ticked = tickedItemNamed(el.dataset.name);
  if (ticked) {
    nameInput.value = ticked.name;
    if (catSelect && [...catSelect.options].some((o) => o.value === ticked.category)) {
      catSelect.value = ticked.category;
    }
    if (qtyInput && ticked.quantity) qtyInput.value = ticked.quantity;
    return;
  }

  nameInput.value = el.dataset.name ?? '';
  if (catSelect && el.dataset.category
    && [...catSelect.options].some((o) => o.value === el.dataset.category)) {
    catSelect.value = el.dataset.category;
  }
  if (qtyInput && el.dataset.quantity) {
    qtyInput.value = el.dataset.quantity;
  }
}

function wireAutocomplete(container) {
  const input    = container.querySelector('#item-name-input');
  const dropdown = container.querySelector('#autocomplete-dropdown');
  if (!input || !dropdown) return;

  let activeIdx = -1;

  input.addEventListener('input', () => {
    clearTimeout(autocompleteTimeout);
    const q = input.value.trim();
    if (q.length < 1) { dropdown.hidden = true; return; }

    autocompleteTimeout = setTimeout(async () => {
      try {
        const data = await api.get(`/shopping/suggestions?q=${encodeURIComponent(q)}`);
        const suggestions = data.data ?? [];
        if (!suggestions.length) { dropdown.hidden = true; return; }

        dropdown.replaceChildren();
        // Angezeigt wird nur der Name - Kategorie/Menge reisen unsichtbar als
        // data-Attribute mit und füllen beim Wählen die übrigen Felder (#1103).
        // Ein Name, der abgehakt auf dieser Liste steht, sagt es (#1816): die
        // Wahl holt dann die Zeile zurueck, statt eine zweite anzulegen.
        dropdown.insertAdjacentHTML('beforeend', suggestions.map((s, i) =>
          `<div class="autocomplete-item" data-idx="${i}" data-name="${esc(s.name)}"
                data-category="${esc(s.category ?? '')}" data-quantity="${esc(s.quantity ?? '')}"><span>${esc(s.name)}</span>${
            tickedItemNamed(s.name) ? `<span class="autocomplete-item__state">${esc(t('shopping.itemStateChecked'))}</span>` : ''}</div>`
        ).join(''));
        dropdown.hidden = false;
        activeIdx = -1;

        dropdown.querySelectorAll('.autocomplete-item').forEach((el) => {
          el.addEventListener('mousedown', (e) => {
            e.preventDefault();
            applyAutocompleteSuggestion(container, el);
            dropdown.hidden = true;
          });
        });

        if (window.lucide) window.lucide.createIcons({ el: dropdown });
      } catch { dropdown.hidden = true; }
    }, 200);
  });

  input.addEventListener('keydown', (e) => {
    if (dropdown.hidden) return;
    const items = dropdown.querySelectorAll('.autocomplete-item');
    if (!items.length) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = Math.min(activeIdx + 1, items.length - 1);
      items.forEach((el, i) => el.classList.toggle('autocomplete-item--active', i === activeIdx));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = Math.max(activeIdx - 1, 0);
      items.forEach((el, i) => el.classList.toggle('autocomplete-item--active', i === activeIdx));
    } else if (e.key === 'Enter' && activeIdx >= 0 && !isImeComposing(e)) {
      e.preventDefault();
      applyAutocompleteSuggestion(container, items[activeIdx]);
      dropdown.hidden = true;
    } else if (e.key === 'Escape') {
      dropdown.hidden = true;
    }
  });

  input.addEventListener('blur', () => {
    setTimeout(() => { dropdown.hidden = true; }, 150);
  });
}

// --------------------------------------------------------
// Quick-Add Form
// --------------------------------------------------------

/**
 * Zeigt kurzes Checkmark-Feedback auf dem +-Button (700ms).
 * Verwendet DOM-API statt innerHTML um XSS-Risiken zu vermeiden.
 * @param {HTMLButtonElement|null} btn
 */
function _flashAddBtn(btn) {
  if (!btn) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('aria-hidden', 'true');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  poly.setAttribute('points', '20 6 9 17 4 12');
  svg.appendChild(poly);

  const saved = [...btn.childNodes];
  btn.classList.add('btn--success');
  btn.replaceChildren(svg);
  setTimeout(() => {
    btn.classList.remove('btn--success');
    btn.replaceChildren(...saved);
    if (window.lucide) window.lucide.createIcons({ el: btn });
  }, 700);
}

// --------------------------------------------------------
// Quick-Add als Disclosure (nur Touch)
// --------------------------------------------------------

/**
 * Auf Touch ist das Quick-Add eingeklappt und der FAB öffnet es.
 *
 * WARUM: Der Einkauf trug mobil 439 von 852px Chrome, bevor ein Artikel sichtbar
 * war (52%; bei 320px 495 von 720 = 69%). Das zweizeilige Quick-Add ist davon
 * 126px - und es ist der einzige Tab, dessen FAB kein Formular öffnet, sondern
 * nur ein bereits sichtbares Feld fokussiert. Ein Griff löst beides: der FAB tut
 * dasselbe wie in Mahlzeiten, Rezepten und Vorrat, und die Liste beginnt weiter
 * oben (Critique 2026-07-30, P1).
 *
 * KEIN BOTTOM-SHEET, obwohl der FAB unten sitzt und die Tastatur unten aufgeht:
 * das Feld bleibt an seinem Platz über der Liste, wird nur enthüllt und
 * eingescrollt. Ein Sheet wäre die schönere Geste und ein zweiter Overlay-Typ mit
 * eigenem Focus-Trap - „Modal als erster Gedanke" ist in diesem Projekt ein
 * ausdrücklich verbotenes Muster, und die Eingabe gehört sichtbar zur Liste, in
 * die sie schreibt.
 *
 * Der Zustand hängt an `.shopping-page--adding` (siehe shopping.css) statt an
 * einem `hidden` am Formular: das Kriterium ist die Zeigerfähigkeit, und die
 * kennt nur CSS. JS setzt die Absicht, CSS entscheidet, ob sie überhaupt eine
 * Wirkung hat - auf Desktop ist die Klasse ein No-op.
 *
 * @param {Element} container
 * @param {boolean} open
 */
/** Letzte Absicht des Quick-Add (offen/zu) - ein Zuklappen, das ein Oeffnen ueberholt hat, raeumt nicht mehr ab. */
let quickAddOpenIntent = false;

function syncQuickAddDisclosure(container, open) {
  const page = container.querySelector('.shopping-page');
  const fab = findPageFab('fab-new-item');
  if (!page || !fab) return;

  const collapsible = window.matchMedia('(hover: none)').matches && Boolean(state.activeList);
  const wasOpen = page.classList.contains('shopping-page--adding');
  const nowOpen = collapsible && open;
  quickAddOpenIntent = nowOpen;
  // DAS FELD ZIEHT AUF UND KLAPPT ZU (R16, Bewegung). Vorher schaltete nur
  // `display` um: die Liste darunter sprang um die Hoehe des Formulars (127px
  // bei 390). Der ZUSTAND bleibt die Klasse; die Bewegung liegt davor bzw.
  // dahinter, und wo nichts animiert (kein `animate`, reduzierte Bewegung -
  // dann loest collapseOut sofort auf), faellt sie im selben Takt wie bisher.
  const quick = page.querySelector?.('.quick-add') ?? null;
  const canAnimate = typeof quick?.animate === 'function';
  if (wasOpen && !nowOpen && canAnimate) {
    collapseOut(quick).then(() => {
      // Inzwischen wieder geoeffnet: das Oeffnen hat schon aufgeraeumt.
      if (quickAddOpenIntent) return;
      page.classList.remove('shopping-page--adding');
      // collapseOut haelt die Hoehe 0 (fill: forwards) - nach `display: none` verwerfen.
      quick.getAnimations?.().forEach((anim) => anim.cancel());
      quick.style.overflow = '';
    });
  } else {
    page.classList.toggle('shopping-page--adding', nowOpen);
    if (nowOpen && canAnimate) {
      quick.getAnimations?.().forEach((anim) => anim.cancel());
      quick.style.overflow = '';
      if (!wasOpen) expandIn(quick);
    }
  }

  // `aria-expanded` NUR wo der Knopf tatsächlich etwas aufklappt. Auf Desktop
  // fokussiert er ein sichtbares Feld; ein „eingeklappt" zu melden, was gar nicht
  // eingeklappt ist, wäre eine Falschaussage an den Screenreader.
  if (collapsible) {
    fab.setAttribute('aria-expanded', String(open));
    fab.setAttribute('aria-controls', 'quick-add-form');
  } else {
    fab.removeAttribute('aria-expanded');
    fab.removeAttribute('aria-controls');
  }
}

/**
 * Setzt die Kategorie-Auswahl des Quick-Add auf den Standard zurueck.
 *
 * Die Kategorie faellt nach dem Anlegen auf den Standard zurueck (#548:
 * neu = Sonstiges), statt fuer den NAECHSTEN, unverwandten Artikel stehen zu
 * bleiben. Ohne diesen Rueckfall blieb sie an der zuletzt gewaehlten
 * Kategorie haengen - ob von Hand gewaehlt oder von einem Vorschlag
 * uebernommen (applyAutocompleteSuggestion) - und ein danach eingetippter
 * Artikel landete dort, nicht in Sonstiges (gemeldet 2026-09-11: "Toast"
 * landete in "Milchprodukte", weil zuvor ein Milch-Vorschlag gewaehlt wurde).
 *
 * Eigene Funktion statt Inline-Zweig im Submit-Handler, damit das Verhalten
 * testbar ist (Review #1165: die reine Textprobe blieb auch bei totem Code
 * gruen). Fehlt "Sonstiges" (umbenannt/geloescht), bleibt die Auswahl stehen -
 * ein ungueltiger Wert im <select> waere schlimmer als eine stehende Kategorie.
 *
 * @param {HTMLSelectElement} catSelect
 */
function resetQuickAddCategory(catSelect) {
  quickAddCategoryChosen = false;
  if ([...catSelect.options].some((o) => o.value === DEFAULT_CATEGORY_NAME)) {
    catSelect.value = DEFAULT_CATEGORY_NAME;
  }
}

/**
 * Hat jemand die Kategorie im Eingabefeld GEWAEHLT? Das Feld zeigt immer einen
 * Wert - den Standard, oder was ein Vorschlag hineingesetzt hat. Nur eine
 * Wahl von Hand ist eine Aussage ueber den Artikel; sie faellt mit jedem
 * Zuruecksetzen und jeder Uebernahme aus einem Vorschlag.
 */
let quickAddCategoryChosen = false;

/**
 * DIE EINGABE SAGT, WO DER ARTIKEL GELANDET IST (R23, D13; Critique G3
 * "Quick-Add mobil ohne Rueckmeldung"). Am Telefon steht die neue Zeile in
 * ihrer Kategorie, oft unter der Tastatur oder weit unten - das Feld leerte
 * sich, und sonst geschah sichtbar nichts. Liegt die Zeile ausserhalb des
 * Bilds, nennt ein Toast Artikel und Kategorie; steht sie im Bild, ist sie
 * selbst die Rueckmeldung (kein Toast je Artikel beim schnellen Erfassen).
 */
function announceAddedOutOfSight(container, item) {
  if (!item?.id) return;
  const row = container.querySelector(`#items-list .swipe-row[data-swipe-id="${item.id}"]`);
  const port = container.querySelector('#items-list');
  // Ohne Zeile und Traeger laesst sich nichts sagen (kein Toast auf Verdacht).
  if (!row || !port || typeof row.getBoundingClientRect !== 'function') return;
  let inSight = false;
  if (shown(row)) {
    const r = row.getBoundingClientRect();
    const p = port.getBoundingClientRect();
    const vv = window.visualViewport;
    const bottom = Math.min(p.bottom, vv ? vv.offsetTop + vv.height : window.innerHeight);
    inSight = r.top >= p.top && r.bottom <= bottom;
  }
  if (inSight) return;
  window.yuvomi?.showToast?.(t('shopping.itemAddedToast', {
    name: item.name, category: categoryLabel(item.category),
  }), 'info');
}

function wireQuickAdd(container) {
  const form = container.querySelector('#quick-add-form');
  if (!form) return;

  // Esc klappt zu und gibt den Fokus an den FAB zurück - dieselbe Zusage wie im
  // Modal, wo Esc schließt und den Auslöser wieder fokussiert.
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const page = container.querySelector('.shopping-page');
    if (!page?.classList.contains('shopping-page--adding')) return;
    e.stopPropagation();
    syncQuickAddDisclosure(container, false);
    findPageFab('fab-new-item')?.focus();
  });

  container.querySelector('#item-cat-select')?.addEventListener?.('change', () => { quickAddCategoryChosen = true; });

  // EIN ABSENDEN ZUR ZEIT. Enter zweimal schnell hintereinander schickte sonst
  // zweimal: das erste holt die abgehakte Zeile zurueck, das zweite findet sie
  // schon offen und legt eine zweite an.
  let submitting = false;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return;
    const nameInput = container.querySelector('#item-name-input');
    const qtyInput  = container.querySelector('#item-qty-input');
    const catSelect = container.querySelector('#item-cat-select');

    const name     = nameInput.value.trim();
    const quantity = qtyInput.value.trim() || null;
    const category = catSelect.value;

    if (!name) { nameInput.focus(); return; }

    submitting = true;
    // Die Quittung des Zurueckholens kommt nach der Anfrage - nie im
    // naechsten Modul (Modul-Marke, R24).
    const scope = window.yuvomi?.feedbackScope?.() ?? null;
    try {
      // Steht der Name abgehakt auf dieser Liste, kommt DIESE Zeile zurueck
      // (#1816) - gewaehlt aus dem Vorschlag oder von Hand getippt, verglichen
      // wie der Vorschlag sucht. Jeder andere Name wird angelegt.
      const revive = tickedItemNamed(name);
      if (revive) {
        const back = await reviveTickedItem(container, revive, {
          quantity, category: quickAddCategoryChosen ? category : undefined,
        });
        if (!back) return;
        // Die Zeile taucht irgendwo in der Liste auf, nicht unter dem Feld:
        // ein Satz sagt, was aus der Eingabe geworden ist.
        window.yuvomi.showToast(t('shopping.itemBackToast', { name: revive.name }), 'info', 3000, null, { scope });
      } else {
        const data = await api.post(`/shopping/${state.activeListId}/items`, { name, quantity, category });
        acknowledgeOwnChange(data);
        state.items.push(data.data);
        // Einfügen in DOM ohne komplettes Re-Render
        updateItemsList(container);
        updateListCounter(state.activeListId, 1, 0);
        renderTabs(container);
        announceAddedOutOfSight(container, data.data);
      }
      nameInput.value = '';
      qtyInput.value  = '';
      resetQuickAddCategory(catSelect);
      // Erfolgs-Feedback auf dem +-Button (DOM-API, kein innerHTML)
      _flashAddBtn(form.querySelector('.quick-add__btn'));
      nameInput.focus();
      nameInput.classList.add('quick-add__input--flash');
      nameInput.addEventListener('animationend', () => nameInput.classList.remove('quick-add__input--flash'), { once: true });
    } catch (err) {
      reportError(err, container);
    } finally {
      submitting = false;
    }
  });
}

// --------------------------------------------------------
// Swipe-Affordance Hint (Long Loop)
// Zeigt den Nudge-Hinweis maximal 3x (gespeichert in localStorage).
// --------------------------------------------------------

// --------------------------------------------------------
// Handsortierung innerhalb einer Kategorie (#678)
// --------------------------------------------------------

/** Laufende Sortable-Instanzen, damit ein Neuaufbau der Liste sie abräumt. */
let itemSortables = [];

function destroyItemSortables() {
  itemSortables.forEach((inst) => { try { inst.destroy(); } catch { /* schon abgeräumt */ } });
  itemSortables = [];
}

/** Ziehbare (= nicht abgehakte) Zeilen einer Gruppe in DOM-Reihenfolge. */
function movableRows(rowsEl) {
  return Array.from(rowsEl.querySelectorAll(':scope > .swipe-row:not([data-swipe-checked="1"])'));
}

/**
 * Schreibt Position und Gesamtzahl in die Griff-Beschriftungen einer Gruppe.
 *
 * Nach jedem Zug erneut: der Griff ist bei der Tastaturbedienung das fokussierte
 * Element, und seine Beschriftung ist die einzige Rückmeldung darüber, wo der
 * Artikel jetzt steht. Ein statisches „Reihenfolge ändern" ließe Screenreader-
 * Nutzer nach dem Tastendruck ohne Bestätigung zurück.
 */
function refreshHandleLabels(rowsEl) {
  if (!rowsEl) return;
  const rows = movableRows(rowsEl);
  rows.forEach((row, idx) => {
    const handle = row.querySelector('.list-row__drag');
    const name   = row.querySelector('.list-row__name')?.textContent?.trim() ?? '';
    if (!handle) return;
    handle.removeAttribute('disabled');
    handle.setAttribute('aria-label', `${t('shopping.reorderHandle', { name })}, ${
      t('shopping.reorderPosition', { index: idx + 1, total: rows.length })}`);
  });
  // Abgehakte Artikel sortieren sich nicht: sie stehen im Abschnitt am
  // Listenende (#1816; bis zum Umzug noch kurz in ihrer Kategorie), ein Zug an
  // ihnen wäre folgenlos. Der Griff bleibt sichtbar, damit die Zeile ihre Form
  // behält.
  //
  // Beide Richtungen in EINER Funktion: das Zurückholen eines Artikels ist so
  // alltäglich wie das Abhaken, und ein nur gesetztes `disabled` hätte den Griff
  // bis zum nächsten Voll-Render tot gelassen.
  rowsEl.querySelectorAll(':scope > [data-swipe-checked="1"] .list-row__drag')
    .forEach((handle) => handle.setAttribute('disabled', ''));
}

/**
 * Sagt die neue Position einer bewegten Zeile über die Live-Region an.
 * Nutzt bewusst `category.reorderAnnounce` mit: der Satz ist wortgleich, und
 * eine zweite Fassung derselben Aussage wäre 24 Übersetzungen, die
 * auseinanderlaufen können.
 */
function announceItemMove(container, row) {
  const el = container?.querySelector('#items-reorder-announce');
  if (!el || !row) return;
  const rows = movableRows(row.parentElement);
  const idx  = rows.indexOf(row);
  if (idx === -1) return;
  el.textContent = t('category.reorderAnnounce', {
    name:     row.querySelector('.list-row__name')?.textContent?.trim() ?? '',
    position: idx + 1,
    total:    rows.length,
  });
}

/** Kategorien mit laufender Sicherung: Name -> { again: boolean }. */
const orderRuns = new Map();
/** Je Kategorie ALLE ihre Artikel beim letzten Zug (#1816). Was davon nicht im
 *  Traeger steht, haengt die Anfrage hinten an - das Abgehakte im Abschnitt am
 *  Listenende, aber auch eine eben zurueckgeholte Zeile, die dort noch auf die
 *  Pause wartet. Deshalb kein Filter auf den Haken: der Rest ist "nicht im
 *  Traeger", nicht "abgehakt". */
const tickedTails = new Map();

/**
 * Einen Sicherungslauf ausführen: liest die Reihenfolge JETZT aus dem DOM.
 *
 * `listId` kommt vom Einreihen und nicht aus `state.activeListId`: wechselt der
 * Nutzer die Liste, während eine Nachfolge aussteht, hält `groupEl` noch die
 * abgehängten Zeilen der alten Liste. Deren IDs gegen die inzwischen aktive
 * Liste zu schicken, quittiert die Route zu Recht mit 400 - gemeint war der Zug
 * in der alten Liste, und dorthin gehört er auch gesichert.
 */
async function sendItemOrder(groupEl, container, listId) {
  const rowsEl   = groupEl.querySelector('.row-carrier');
  const category = groupEl.dataset.category;
  if (!rowsEl) return true;

  // Alle Artikel der Kategorie, auch die abgehakten: die Route verlangt die
  // vollständige Gruppe, sonst kollidieren die neuen Ränge mit den alten.
  // Die abgehakten stehen seit #1816 nicht mehr in diesem Träger, sondern im
  // Abschnitt am Listenende - sie kommen aus dem Bestand dazu und hinten an,
  // wo der Server sie ohnehin einordnet (is_checked vor sort_order).
  const order = Array.from(rowsEl.querySelectorAll(':scope > .swipe-row'))
    .map((row) => Number(row.dataset.swipeId));
  if (!order.length) return true;
  const inCarrier = new Set(order);
  for (const id of tickedTails.get(category) ?? []) if (!inCarrier.has(id)) order.push(id);

  try {
    const data = await api.patch(`/shopping/${listId}/items/reorder`, { category, order });
    acknowledgeOwnChange(data);
    // Nur den State nachziehen, nicht neu zeichnen: das DOM steht bereits
    // richtig, und ein Re-Render würde den Fokus vom Griff nehmen - mitten in
    // einer Tastaturbedienung wäre das das Ende der Bedienkette.
    //
    // Und nur, solange dieselbe Liste offen ist: die Antwort trägt die Artikel
    // VON `listId`, ein zwischenzeitlicher Listenwechsel bekäme sonst den
    // Bestand der alten Liste in seinen State geschrieben.
    if (listId === state.activeListId) state.items = data.data ?? state.items;
    return true;
  } catch (err) {
    // Fehler einer Liste, die gar nicht mehr offen ist, nicht dem Nutzer
    // vorlegen und erst recht nicht die sichtbare Liste dafür neu bauen.
    if (listId !== state.activeListId) return false;
    reportError(err, container);
    updateItemsList(container);
    return false;
  }
}

/**
 * Neue Reihenfolge einer Gruppe sichern. Geteilter Persistenz-Pfad von Drag und
 * Pfeiltasten - beide haben das DOM vorher schon umgestellt, deshalb baut der
 * Fehlerfall die Liste aus dem unveränderten State neu auf.
 *
 * JE KATEGORIE IMMER NUR EINE LAUFENDE ANFRAGE. Zwei schnell nacheinander
 * gedrückte Pfeiltasten schickten sonst zwei PATCHes parallel los, und es
 * entschied die Ankunftsreihenfolge beim Server statt die Bedienreihenfolge:
 * traf der erste zuletzt ein, schrieb er den Zwischenstand fest, das DOM zeigte
 * aber den zweiten Zug. Der Nutzer sah seine Reihenfolge und bekam beim
 * nächsten Laden eine andere. Bewusst als Warteschlange und nicht als Entprellung:
 * die Sicherung bleibt sofort, nur eben der Reihe nach.
 *
 * Weitere Züge während eines Laufs werden zu EINER Nachfolge zusammengefasst -
 * die liest die dann aktuelle Reihenfolge, also genügt sie für beliebig viele.
 *
 * @param {HTMLElement} [movedRow] - die bewegte Zeile, für die Ansage
 */
function persistItemOrder(groupEl, container, movedRow) {
  const category = groupEl?.dataset.category;
  if (!groupEl || !category) return;

  refreshHandleLabels(groupEl.querySelector('.row-carrier'));
  announceItemMove(container, movedRow);

  // Die Kategorie wird JETZT gelesen, beim Zug, solange der Bestand zu dieser
  // Liste gehoert - der Lauf selbst kann einen Listenwechsel ueberdauern.
  tickedTails.set(category, state.items
    .filter((i) => categoryOf(i) === category)
    .map((i) => i.id));

  const running = orderRuns.get(category);
  if (running) { running.again = true; return; }

  const run    = { again: false };
  const listId = state.activeListId;
  orderRuns.set(category, run);
  (async () => {
    try {
      let ok = true;
      do {
        run.again = false;
        ok = await sendItemOrder(groupEl, container, listId);
      } while (run.again && ok);   // nach einem Fehler hat updateItemsList das DOM zurückgesetzt
    } finally {
      orderRuns.delete(category);
    }
  })();
}

/**
 * Verschiebt eine Zeile um einen Platz und hält den Fokus auf ihrem Griff.
 * @param {HTMLElement} row
 * @param {-1|1} delta
 */
function moveItemRow(row, delta, container) {
  const rowsEl = row.parentElement;
  const rows   = movableRows(rowsEl);
  const idx    = rows.indexOf(row);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= rows.length) return;

  if (delta < 0) rowsEl.insertBefore(row, rows[target]);
  else           rowsEl.insertBefore(row, rows[target].nextSibling);

  vibrate(15);
  row.querySelector('.list-row__drag')?.focus();
  persistItemOrder(rowsEl.closest('.list-group'), container, row);
}

/**
 * Verdrahtet je Kategorie-Gruppe das Ziehen und die Pfeiltasten am Griff.
 *
 * Je Gruppe eine eigene Instanz und kein `group`-Verbund: ein Zug von „Obst"
 * nach „Backwaren" wäre ein Kategoriewechsel, keine Umsortierung - dafür gibt es
 * den Detail-Dialog, und die Ränge gelten ohnehin je Kategorie.
 */
function wireItemReorder(container) {
  const listEl = container.querySelector('#items-list');
  if (!listEl) return;
  destroyItemSortables();

  listEl.querySelectorAll('.list-group').forEach((groupEl) => {
    const rowsEl = groupEl.querySelector('.row-carrier');
    if (!rowsEl) return;
    refreshHandleLabels(rowsEl);
    // „Abgehakt" sortiert sich nicht: der Abschnitt mischt Kategorien, und die
    // Ränge gelten je Kategorie. Seine Griffe hat refreshHandleLabels gesperrt.
    if (groupEl.classList.contains('item-ticked')) return;

    makeSortable(rowsEl, {
      handle: '.list-row__drag',
      draggable: '.swipe-row',
      // Abgehaktes bleibt liegen: es steht am Ende der Kategorie, und ein Zug
      // daran würde beim nächsten Laden zurückspringen.
      filter: '[data-swipe-checked="1"]',
      onEnd: (evt) => persistItemOrder(groupEl, container, evt?.item),
    }).then((inst) => { if (inst) itemSortables.push(inst); })
      .catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });
  });

  // Tastaturpfad, delegiert: derselbe Persistenz-Handler wie das Drag-Ende.
  // Einmal pro #items-list-Element - mountItems() tauscht nur dessen Inhalt aus,
  // ein Listener pro Aufruf hätte sich mit jedem Nachladen gestapelt.
  if (listEl.dataset.reorderWired) return;
  listEl.dataset.reorderWired = '1';
  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = e.target.closest?.('.list-row__drag');
    if (!handle || handle.disabled) return;
    e.preventDefault();
    moveItemRow(handle.closest('.swipe-row'), e.key === 'ArrowUp' ? -1 : 1, container);
  });
}

// --------------------------------------------------------
// Swipe-Gesten
// --------------------------------------------------------

function wireSwipeGestures(container) {
  const listEl = container.querySelector('#items-list');
  if (!listEl) return;

  wireSwipeRows(listEl, {
    card: '.shopping-item',
    ignore: '.list-row__drag',
    // Vor 2.0.0 löschte der Wisch zum Zeilenende hier sofort: eine der zwei
    // Listen, in denen die Seiten wirklich getauscht haben.
    sidesSwapped: true,
    // Beide Seiten führen dieselbe Aktion aus wie der Knopf in der Zeile -
    // über dieselbe Funktion, nicht über eine zweite Schreibweise daneben.
    //
    // Zeilenanfang: abhaken / zurueck - die primäre positive Aktion der Liste
    // (§2). Die Karte fliegt hinaus, die Zeile bleibt - nur ihr Zustand
    // wechselt (Issue #276: kein Re-Render der Liste).
    leading: {
      reveal: '.swipe-reveal--done',
      flyOut: true,
      run: (row) => toggleShoppingItem(
        Number(row.dataset.swipeId),
        Number(row.dataset.swipeChecked),
        container,
      ),
    },
    // Zeilenende: loeschen, widerrufbar - dieselbe Kante wie bei den
    // Geburtstagen. Die Karte federt zurück statt hinauszufliegen, aus
    // demselben Grund wie dort: eine hinausgeflogene Karte behauptet, die
    // Sache sei erledigt, während der Rückgängig-Weg noch fünf Sekunden
    // offen steht.
    trailing: {
      reveal: '.swipe-reveal--delete',
      run: (row) => deleteItemUndoable(Number(row.dataset.swipeId), container),
    },
  });
}

// --------------------------------------------------------
// DOM-Updates (ohne komplettes Re-Render)
// --------------------------------------------------------

/**
 * DIE PAUSE (#1816, Entscheidung 2026-10-08): abgehakte Zeilen ziehen erst um,
 * wenn man INNEHAELT - alle zusammen, nicht jede fuer sich.
 *
 * Mit einer Frist je Zeile (so stand es zuerst, 600 ms) verschob jede Zeile die
 * Liste, waehrend der Finger schon zur naechsten unterwegs war: gemessen lag
 * 750 ms nach dem ersten Haken die dritte Zeile dort, wo der Haken der zweiten
 * gewesen war. Das ist der Sprung, den #276 abgeschafft hatte. Jetzt gibt es
 * EINE Uhr: jeder eigene Haken (setzen wie zuruecknehmen) stellt sie fuer alle
 * wartenden Zeilen neu, und erst wenn sie ablaeuft, ziehen sie gemeinsam um.
 *
 * DIE DAUER ist das Dreifache des laengsten Bewegungsschritts
 * (`--duration-2xl`, 400 ms -> 1,2 s). Eine eigene Zeit gibt die Skala nicht
 * her, und sie muss LAENGER sein als der Abstand zweier Haken beim Abarbeiten
 * einer Liste, sonst ist sie keine Pause: 600 ms waren kuerzer als der Weg
 * des Fingers zur naechsten Zeile, 1,2 s sind es nicht mehr, und die Liste
 * wird trotzdem noch im selben Atemzug kuerzer. Eine Zeit und keine
 * Animation: sie gilt auch unter reduzierter Bewegung - dort entfaellt nur das
 * Gleiten danach.
 */
const SETTLE_PAUSE_STEPS = 3;
let SETTLE_PAUSE_MS_OVERRIDE = null; // nur fuer Tests, siehe __test unten
function settlePauseMs() {
  return SETTLE_PAUSE_MS_OVERRIDE ?? SETTLE_PAUSE_STEPS * durationToken('--duration-2xl', 400);
}

/**
 * Wartende Zeilen: Id -> steht sie gerade im Abschnitt „Abgehakt"? Der Wert
 * haelt fest, WO die Zeile wartet - `listSections` liest ihn, damit auch ein
 * Neuaufbau der Liste (jemand fuegt einen Artikel hinzu) sie nicht vorzeitig
 * umstellt.
 */
const heldRows = new Map();
let settleTimer = null;
let settleContainer = null;

/** Eine Zeile wartet auf die Pause, und die Uhr beginnt fuer alle neu. */
function holdPlacement(container, id, shownTicked) {
  if (!heldRows.has(id)) heldRows.set(id, shownTicked);
  clearTimeout(settleTimer);
  settleContainer = container;
  settleTimer = setTimeout(flushPlacements, settlePauseMs());
}

/**
 * Ein Umzug, den nicht der eigene Finger ausgeloest hat (Live-Auffrischung,
 * abgelehnter Schreibvorgang): sofort, solange hier niemand tippt - sonst
 * reiht er sich in die laufende Pause ein, OHNE sie zu verlaengern.
 */
function placeOrHold(container, id) {
  if (settleTimer == null) { settleItemPlacements(container, [id]); return; }
  if (heldRows.has(id)) return;
  const row = container?.querySelector?.('#items-list')?.querySelector?.(`.swipe-row[data-swipe-id="${id}"]`);
  if (row) heldRows.set(id, Boolean(row.closest('.item-ticked')));
}

/** Die Pause ist um: alles, was gewartet hat, zieht zusammen um. */
function flushPlacements() {
  const container = settleContainer;
  const ids = [...heldRows.keys()];
  resetPlacementHold();
  // Die Seite kann in der Wartezeit verlassen worden sein.
  if (!container || container.isConnected === false) return;
  settleItemPlacements(container, ids);
}

/** Die Pause verwerfen - beim Listenwechsel und beim Seitenaufbau. */
function resetPlacementHold() {
  clearTimeout(settleTimer);
  settleTimer = null;
  settleContainer = null;
  heldRows.clear();
}

/** Zaehlstaende und Sichtbarkeit der Gruppen nach einem Umzug fortschreiben. */
function syncGroupChrome(listEl) {
  listEl.querySelectorAll('.list-group').forEach((groupEl) => {
    const count = groupEl.querySelectorAll('.row-carrier > .swipe-row').length;
    const countEl = groupEl.querySelector('.list-group__count');
    if (countEl) countEl.textContent = String(count);
    groupEl.hidden = count === 0;
  });
  // Der Spaltenumbruch folgt einer geleerten Kategorie auf die naechste.
  applyLaneFreeze(listEl.querySelector('.items-lanes'));
}

/**
 * DIE ZAEHLER, WIE SIE NACH DEM UMZUG STEHEN (Critique R21, D3). Sie zogen erst
 * mit `syncGroupChrome` nach dem Austritt nach - gemessen ~1,7s nach dem Haken,
 * 400ms nachdem die Zeile zu gehen begann. Jetzt nehmen sie den Stand im
 * selben Frame an, in dem die Zeilen ausblenden: was bleibt, plus was
 * ankommt. Nur die Zahl - ob eine Gruppe verschwindet, entscheidet weiter
 * `syncGroupChrome` nach dem Umzug.
 */
function previewGroupCounts(listEl, moves) {
  const leaving = new Set(moves.map((m) => m.row));
  listEl.querySelectorAll('.list-group').forEach((groupEl) => {
    const countEl = groupEl.querySelector('.list-group__count');
    if (!countEl) return;
    const stay = Array.from(groupEl.querySelectorAll('.row-carrier > .swipe-row')).filter((r) => !leaving.has(r)).length;
    const arrive = moves.filter((m) => groupEl.contains(m.to)).length;
    const text = String(stay + arrive);
    if (countEl.textContent !== text) countEl.textContent = text;
  });
}

/** Steht das Element im Bild - weder selbst noch ueber einen Vorfahren `hidden`? */
function shown(el) {
  return Boolean(el) && !el.closest('[hidden]');
}

/**
 * Wer den Fokus bekommt, wenn die Zeile mit dem Fokus umzieht: die naechste
 * Zeile derselben ZONE, sonst die vorige. Die Zone der offenen Artikel ist die
 * ganze Liste in Lesereihenfolge, ueber Kategoriegrenzen hinweg - wer die
 * letzte Zeile von „Obst" abhakt, hakt bei „Milch" weiter und landet nicht am
 * Listenende. Die Zone des Abschnitts „Abgehakt" sind seine Zeilen. Zeilen, die
 * im selben Zug mit umziehen, zaehlen nicht.
 */
function focusSuccessor(listEl, row, moving) {
  const zone = row.closest('.item-ticked')
    ? Array.from(row.parentElement.querySelectorAll(':scope > .swipe-row'))
    : Array.from(listEl.querySelectorAll('.item-category:not([hidden]) > .row-carrier:not([hidden]) > .swipe-row'));
  const idx = zone.indexOf(row);
  const stays = (r) => !moving.has(r);
  const next = zone.slice(idx + 1).find(stays) ?? zone.slice(0, Math.max(idx, 0)).reverse().find(stays);
  return next?.querySelector('button.item-check') ?? null;
}

/**
 * Der Rueckfall, wenn die Zone leer ist: der Haken der umgezogenen Zeile
 * selbst, dort wo sie jetzt steht; ist ihr Traeger zugeklappt, der Kopf ihrer
 * Gruppe. Der Fokus faellt nie auf `body` - ein verschobener Knoten verliert
 * ihn, und ein Kopf, der mit der letzten Zeile verschwindet, ist kein Ziel.
 */
function focusFallback(row) {
  const own = row.querySelector('button.item-check');
  if (shown(own)) return own;
  const head = row.closest('.list-group')?.querySelector('.list-group__toggle');
  return shown(head) ? head : null;
}

/**
 * Stellt Zeilen dorthin, wo ihr Haken sie zeigt (#1816): abgehakt in den
 * Abschnitt am Listenende, offen in ihre Kategorie.
 *
 * EIN ABGLEICH, KEINE BEWEGUNG "VON A NACH B": gefragt wird nur, wo eine Zeile
 * hingehoert, und steht sie dort schon, passiert nichts. Deshalb darf jeder
 * rufen, der einen Haken geaendert hat - die abgelaufene Pause, eine
 * Live-Auffrischung, das Zuruecksetzen nach einem Fehler -, in beliebiger
 * Reihenfolge und beliebig oft.
 *
 * DIE ZEILE WANDERT ALS KNOTEN. Ein Neuaufbau der Liste verwuerfe die
 * Sortable-Instanzen und die Wisch-Verdrahtung, liesse alle Zeilen neu
 * einblenden und naehme der Tastatur ihren Platz - bei der haeufigsten Geste
 * der Seite. Fehlt das Ziel (die Liste wurde anders gebaut als erwartet),
 * bleibt der Neuaufbau als Rueckfall.
 *
 * ALLE ZUSAMMEN: die Zeilen klappen gleichzeitig zu und ziehen in EINEM
 * Schritt um - die Liste rueckt einmal zusammen, nicht je Zeile.
 *
 * DER FOKUS BLEIBT IN DER LISTE, siehe `focusSuccessor` und `focusFallback`.
 */
function settleItemPlacements(container, ids, { animate = true } = {}) {
  const listEl = container?.querySelector?.('#items-list');
  if (!listEl?.querySelector) return;
  const locate = (id) => {
    const row  = listEl.querySelector(`.swipe-row[data-swipe-id="${id}"]`);
    const plan = placementOf(state.items, id);
    if (!row || !plan) return null;
    const groupEl = plan.ticked
      ? listEl.querySelector('.item-ticked')
      : Array.from(listEl.querySelectorAll('.item-category')).find((g) => g.dataset.category === plan.category);
    return { row, plan, to: groupEl?.querySelector('.row-carrier') ?? null };
  };
  const due = () => ids.map(locate).filter((m) => m && m.to !== m.row.parentElement);

  const first = due();
  if (!first.length) return;
  if (first.some((m) => !m.to)) { updateItemsList(container); return; }
  const leaving = first.map((m) => m.row);

  const move = () => {
    for (const row of leaving) {
      row.getAnimations?.().forEach((anim) => anim.cancel());
      row.style.overflow = '';
    }
    // Neu gefragt: waehrend des Zusammenklappens kann ein Haken zurueckgenommen
    // oder die Liste neu gebaut worden sein.
    const moves = due();
    if (!moves.length) return;
    if (moves.some((m) => !m.to)) { updateItemsList(container); return; }

    const moving  = new Set(moves.map((m) => m.row));
    const focused = moves.find((m) => m.row.contains(document.activeElement))?.row ?? null;
    // VOR dem Umzug gelesen: danach steht die Zeile in einer anderen Zone.
    const successor = focused ? focusSuccessor(listEl, focused, moving) : null;

    const carriers = new Set();
    for (const { row, plan, to } of moves) {
      carriers.add(row.parentElement).add(to);
      const before = plan.following
        .map((nextId) => to.querySelector(`:scope > .swipe-row[data-swipe-id="${nextId}"]`))
        .find(Boolean) ?? null;
      to.insertBefore(row, before);
    }

    syncGroupChrome(listEl);
    carriers.forEach((carrier) => refreshHandleLabels(carrier));

    if (focused) (shown(successor) ? successor : focusFallback(focused))?.focus({ preventScroll: true });
    if (animate) for (const { row, to } of moves) if (!to.hidden) expandIn(row);
  };

  // Aus einem zugeklappten Traeger gibt es nichts zusammenzuklappen.
  const closingRows = animate ? leaving.filter((row) => !row.parentElement.hidden) : [];
  // Die Zaehler wechseln im Moment des Austritts, nicht nach ihm (D3).
  if (closingRows.length) previewGroupCounts(listEl, first);
  const closing = closingRows.map((row) => collapseOut(row));
  if (closing.length) Promise.all(closing).then(move);
  else move();
}

/**
 * Aktualisiert nur die DOM-Zeile eines einzelnen Artikels (Checked-Status),
 * ohne die gesamte Liste neu aufzubauen - so bleibt die Scroll-Position des
 * Listen-Containers erhalten (Issue #276). Wohin die Zeile danach gehoert,
 * entscheidet `settleItemPlacements`.
 */
function updateItemRow(container, item) {
  const row = container.querySelector(`.swipe-row[data-swipe-id="${item.id}"]`);
  if (!row) return;
  const isDone = Boolean(checkedOf(item));

  row.dataset.swipeChecked = String(checkedOf(item));
  renderShoppingSummary(container);

  row.querySelector('.shopping-item')?.classList.toggle('shopping-item--checked', isDone);

  const checkBtn = row.querySelector('.item-check');
  if (checkBtn) {
    checkBtn.classList.toggle('item-check--checked', isDone);
    // Das Zeichen bei `read` nennt den ZUSTAND; eine Live-Auffrischung (jemand
    // anderes hakt ab) laeuft ueber genau diese Stelle und darf ihm nicht die
    // Handlungs-Beschriftung des Knopfs anhaengen.
    if (checkBtn.classList.contains('item-check--static')) {
      checkBtn.setAttribute('aria-label', itemStateLabel(item));
    } else {
      checkBtn.dataset.checked = String(checkedOf(item));
      checkBtn.setAttribute('aria-label', isDone
        ? t('shopping.markUndoneLabel', { name: item.name })
        : t('shopping.markDoneLabel', { name: item.name }));
    }
  }

  // Der Sortiergriff hängt am Erledigt-Zustand (#678): abgehaktes sortiert sich
  // nicht, und die Positionsangaben der Gruppe verschieben sich mit.
  refreshHandleLabels(row.closest('.row-carrier'));

  // Swipe-Affordance (links) spiegelt den neuen Status
  const reveal = row.querySelector('.swipe-reveal--done');
  // Bleibt aufgeschoben, wie die Zeile sie gebaut hat (`deferredRevealHtml`):
  // erst die naechste Geste haengt sie ein.
  if (reveal) {
    reveal.replaceChildren();
    reveal.insertAdjacentHTML('beforeend', deferredRevealHtml(`
      <i data-lucide="${isDone ? 'rotate-ccw' : 'check'}" class="icon-xl" aria-hidden="true"></i>
      <span>${isDone ? t('shopping.swipeBack') : t('shopping.swipeCheck')}</span>`));
  }
}

/**
 * Aktualisiert Name, Menge und die Detail-Indikatoren (Link/Notiz) einer Zeile,
 * ohne das .shopping-item-Element zu ersetzen — so bleiben die
 * Swipe-Gesten-Closures (die die Karte einmalig referenzieren) intakt.
 *
 * Deckte vorher nur die Indikatoren ab: Name und Menge waren im Dialog gar nicht
 * änderbar (Critique 2026-07-30, P2). Seit sie es sind, muss die Zeile beide
 * mitziehen - und die Menge kann von „vorhanden" auf „leer" wechseln, also muss
 * das Meta-Element auch verschwinden können.
 */
function refreshItemName(container, item) {
  const card = container.querySelector(`.shopping-item[data-item-id="${item.id}"]`);
  const nameEl = card?.querySelector('.list-row__name');
  if (!nameEl) return;

  nameEl.replaceChildren(document.createTextNode(item.name));
  const metaHtml = renderItemMeta(item);
  if (metaHtml) {
    nameEl.insertAdjacentHTML('beforeend', metaHtml);
    if (window.lucide) window.lucide.createIcons({ el: nameEl });
  }

  /* Die Metazeile trägt seit dem Zeilenschnitt ZWEI Dinge, Menge und Etiketten.
   * `metaEl.textContent = …` hätte die Etiketten dabei mitgelöscht - deshalb
   * greift die Menge ihren eigenen Knoten. Die Zeile selbst verschwindet nur,
   * wenn beides fehlt. */
  const main = card.querySelector('.list-row__main');
  const metaEl = main?.querySelector('.list-row__meta');
  const detailsMetaHtml = renderItemDetailsMeta(item);
  const tagsHtml = renderItemTags(item.tags);

  if (detailsMetaHtml || tagsHtml) {
    if (!metaEl) {
      main?.insertAdjacentHTML('beforeend', `<div class="list-row__meta">${detailsMetaHtml}${tagsHtml}</div>`);
    } else {
      metaEl.replaceChildren();
      metaEl.insertAdjacentHTML('beforeend', `${detailsMetaHtml}${tagsHtml}`);
    }
  } else {
    metaEl?.remove();
  }
}

/**
 * Artikel bearbeiten.
 *
 * WAS HIER FALSCH WAR (Critique 2026-07-30, P2): dieser Dialog und das
 * strukturgleiche Vorrats-Modal sind dieselbe Handlung - „diesen Eintrag ändern" -
 * und waren zwei verschiedene Dinge. Der Vorrat: Titel „Artikel bearbeiten", acht
 * Felder, Löschen / Abbrechen / Speichern. Der Einkauf: der DATENWERT als Titel
 * („Cherry tomatoes"), zwei Felder (Link, Notiz), Schließen und Speichern - KEIN
 * Abbrechen, und Name und Menge waren gar nicht änderbar. Wer einen Tippfehler im
 * Artikelnamen hatte, musste die Zeile löschen und neu anlegen.
 *
 * Jetzt: derselbe Titel aus demselben Key, Name / Menge / Kategorie editierbar,
 * Abbrechen neben Speichern. Die Rich-Felder (Link, Notiz) bleiben, wo sie waren -
 * sie sind der Grund, aus dem der Dialog existiert, und der Quick-Add bleibt
 * bewusst schlank.
 *
 * KEIN LÖSCHEN im Dialog, anders als im Vorrat: die Einkaufszeile trägt es selbst
 * (× auf Zeigergeräten, Wischen auf Touch), und beide Wege haben Undo. Ein dritter
 * Weg an einer Stelle, an der man gerade einen Namen tippt, wäre eine
 * Fehlerquelle, kein Gewinn.
 */
/** Der Preis als Betrag in der Haushaltswaehrung, in deren kleinster Einheit gespeichert. */
function priceReadText(cents) {
  if (cents == null) return '';
  return formatMoney(Number(cents) / 10 ** currencyFractionDigits(state.currency), state.currency);
}

/**
 * @typedef {object} ShoppingPriceItem
 * @property {number|string|null} [price_cents]
 * @property {number|string|null} [estimated_price_cents]
 * @property {string|null} [quantity]
 */

/**
 * Liefert den maßgeblichen Zeilenpreis eines Artikels in Cents (#1003):
 * der tatsächliche Preis oder der Schätzpreis aus vorherigen Käufen, wie er ist.
 * @param {ShoppingPriceItem} item
 */
function itemPriceCents(item) {
  const price = item.price_cents ?? item.estimated_price_cents;
  if (price == null) return null;
  const cents = Number(price);
  return Number.isFinite(cents) && cents > 0 ? cents : null;
}

/**
 * Baut die kombinierte Metazeile aus Menge und Zeilenpreis (#1003):
 * z.B. "3 · 30,00 €" in einheitlicher Typografie.
 * @param {ShoppingPriceItem} item
 */
function renderItemDetailsMeta(item) {
  const qtyText = String(item.quantity ?? '').trim();
  const price = itemPriceCents(item);
  let priceHtml = '';

  if (price != null) {
    const isEstimated = item.price_cents == null && item.estimated_price_cents != null;
    const formatted = priceReadText(price);
    if (isEstimated) {
      priceHtml = `<span class="shopping-item__price shopping-item__price--estimated">${estimatedPriceHtml(formatted)}</span>`;
    } else {
      priceHtml = `<span class="shopping-item__price">${esc(formatted)}</span>`;
    }
  }

  const parts = [];
  if (qtyText) {
    parts.push(`<span class="shopping-item__quantity">${esc(qtyText)}</span>`);
  }
  if (priceHtml) {
    parts.push(priceHtml);
  }

  if (!parts.length) return '';
  const separator = `<span class="shopping-item__dot" aria-hidden="true">${esc(t('shopping.metaSeparator'))}</span>`;
  return `<span class="shopping-item__subtotal-group">${parts.join(separator)}</span>`;
}

/**
 * Ein geschaetzter Betrag (#1003): sichtbar "~ 3,00 €", gesprochen
 * "ungefaehr 3,00 €". Ein `aria-label` an einem rollenlosen `<span>` ist nach
 * ARIA 1.2 verboten und wird von Screenreadern uebergangen - sie laesen
 * "Tilde 3,00 €". Darum stehen Anzeige und Wortlaut getrennt.
 * @param {string} formatted
 */
function estimatedPriceHtml(formatted) {
  return `<span aria-hidden="true">${esc(t('shopping.estimatedPrice', { price: formatted }))}</span>`
    + `<span class="sr-only">${esc(t('shopping.estimatedPriceAria', { price: formatted }))}</span>`;
}

/**
 * Die Huelle der Summenzeile (#1003): drei benannte Werte, ausgeblendet, bis
 * `renderShoppingSummary()` sie fuellt. Jeder Wert hat eine sichtbare und eine
 * gesprochene Fassung (siehe `estimatedPriceHtml`).
 */
function renderShoppingSummaryShell() {
  /** @param {string} key @param {string} part */
  const item = (key, part) => `
      <span class="shopping-price-summary__item">
        <span class="shopping-price-summary__label">${esc(t(key))}</span>
        <span class="shopping-price-summary__value" data-summary="${part}"><span class="shopping-price-summary__shown" aria-hidden="true"></span><span class="sr-only"></span></span>
      </span>`;
  const dot = `
      <span class="shopping-price-summary__dot" aria-hidden="true">${esc(t('shopping.metaSeparator'))}</span>`;
  return `
    <div class="shopping-price-summary" id="shopping-price-summary" hidden>${item('shopping.summaryRemaining', 'pending')}${dot}${item('shopping.summaryPurchased', 'purchased')}${dot}${item('shopping.summaryTotal', 'total')}
    </div>`;
}

/**
 * Schreibt einen Summenwert: mit "~", sobald eine Schaetzung darin steckt.
 * @param {Element|null} el
 * @param {number} cents
 * @param {boolean} estimated
 */
function setSummaryValue(el, cents, estimated) {
  if (!el) return;
  const formatted = priceReadText(cents);
  const shown = el.querySelector('.shopping-price-summary__shown');
  const spoken = el.querySelector('.sr-only');
  if (shown) shown.textContent = estimated ? t('shopping.estimatedPrice', { price: formatted }) : formatted;
  if (spoken) spoken.textContent = estimated ? t('shopping.estimatedPriceAria', { price: formatted }) : formatted;
}

/**
 * Summenzeile fuer die Einkaufsliste (#1003): Ausstehend, Gekauft und Gesamt.
 * Bleibt ausgeblendet (hidden), solange kein Artikel einen Preis oder
 * Schaetzpreis hat, um die Oberflaeche sauber zu halten. Abgehakte Artikel
 * zaehlen mit ihrem Schaetzpreis in "Im Einkaufswagen": der Wagen ist, was an
 * der Kasse ansteht, und die Summe sprang sonst beim Abhaken nach unten.
 * @param {Element} container
 */
function renderShoppingSummary(container) {
  const root = /** @type {HTMLElement|null} */ (container.querySelector('#shopping-price-summary'));
  if (!root) return;
  let pending = 0;
  let purchased = 0;
  let pendingEstimated = false;
  let purchasedEstimated = false;
  /** @type {ShoppingPriceItem[]} */
  const items = state.items;
  for (const item of items) {
    const price = itemPriceCents(item);
    if (price == null) continue;
    const estimated = item.price_cents == null && item.estimated_price_cents != null;
    if (checkedOf(item)) {
      purchased += price;
      purchasedEstimated ||= estimated;
    } else {
      pending += price;
      pendingEstimated ||= estimated;
    }
  }
  if (pending === 0 && purchased === 0) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  setSummaryValue(root.querySelector('[data-summary="pending"]'), pending, pendingEstimated);
  setSummaryValue(root.querySelector('[data-summary="purchased"]'), purchased, purchasedEstimated);
  setSummaryValue(root.querySelector('[data-summary="total"]'), pending + purchased, pendingEstimated || purchasedEstimated);
}

/**
 * Der Artikel bei `shopping: read`: Leseansicht, sonst nichts (Regel 9,
 * Bauart `openNoteReadModal()` in notes.js). Alles, was der Bearbeiten-Dialog
 * zeigt - Menge, Kategorie, Preis, Laden, Link, Notiz -, als Wert statt als
 * Eingabe; der Name steht im Titel. Kein Fusszeilen-Knopf, das X schliesst.
 * Der Link bleibt ein Link: ihn zu oeffnen ist Lesen.
 */
function itemReadHtml(item) {
  const url = String(item.url ?? '').trim();
  const link = /^https?:\/\//i.test(url)
    ? `<a class="item-details__link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`
    : esc(url);
  return `
    <div class="item-details-read detail-view" data-view="read" data-item-id="${item.id}">
      <div class="detail-view__rows">
        ${readRowHtml({ icon: 'hash', label: t('shopping.itemQtyLabel'), value: item.quantity || '' })}
        ${readRowHtml({ icon: 'tag', label: t('shopping.categoryLabel'), value: item.category ? categoryLabel(item.category) : '' })}
        ${readRowHtml({ icon: 'receipt', label: t('shopping.priceLabel'), value: priceReadText(item.price_cents) })}
        ${readRowHtml({ icon: 'store', label: t('shopping.storeLabel'), value: storeName(item) })}
        <div id="item-details-read-last-purchased" hidden></div>
        ${readRowHtml({ icon: 'link', label: t('shopping.urlLabel'), valueHtml: link })}
        ${readRowHtml({ icon: 'align-left', label: t('shopping.notesLabel'), value: item.notes || '', multiline: true })}
      </div>
    </div>`;
}

function openItemReadModal(item) {
  openModal({
    title: item.name,
    size: 'md',
    content: itemReadHtml(item),
    onSave(panel) {
      window.lucide?.createIcons({ el: panel });
      const target = panel.querySelector('#item-details-read-last-purchased');
      if (target) {
        api.get(`/shopping/price-history?name=${encodeURIComponent(item.name)}&exclude_item_id=${item.id}&limit=1`).then((res) => {
          const last = res.data?.[0];
          // Ohne Kauf faellt der Platzhalter weg, der Zeilenabstand bleibt wie vorher.
          if (!last) { target.remove(); return; }
          const date = dateText(last.purchased_at);
          const price = priceReadText(last.price_cents);
          const line = last.store_name
            ? t('shopping.lastPurchasedLine', { price, store: last.store_name, date })
            : t('shopping.lastPurchasedLineNoStore', { price, date });
          target.insertAdjacentHTML('beforebegin', readRowHtml({ icon: 'history', label: t('shopping.lastPurchased'), value: line }));
          target.remove();
          window.lucide?.createIcons({ el: panel });
        }).catch(() => target.remove());
      }
    },
  });
}

/**
 * Die Nebenfelder des Artikel-Dialogs (Preis, Laden, Link, Notiz) - der Inhalt
 * von „Weitere Angaben" (R24, G3-Quer-P2-1).
 */
function itemMoreDetailsHtml(item, linkPreview) {
  return `
        ${/* PREIS UND LADEN (#1003).
            *
            * NICHT ALS ZWANGSDIALOG BEIM ABHAKEN. Das Ticket sagt "erfasst,
            * wenn man abhakt - da ist die Zahl bekannt", und das stimmt; ein
            * Dialog, der sich bei JEDEM Haken oeffnet, waere im Laden aber
            * unertraeglich: das Abhaken ist die schnellste Geste der App und
            * bleibt es. Die Felder stehen deshalb hier, wo der Artikel ohnehin
            * geoeffnet wird - nachtragen statt unterbrechen.
            *
            * Betont bei einem abgehakten Artikel: dann ist die Frage aktuell. */ ''}
        <div class="form-pair">
          <div class="form-group">
            <label class="form-label" for="item-details-price">${t('shopping.priceLabel')}</label>
            <input class="form-input" type="text" id="item-details-price" inputmode="decimal"
                   placeholder="${esc(amountPlaceholder(state.currency))}"
                   value="${item.price_cents != null ? esc(centsToAmountInput(item.price_cents, state.currency)) : ''}">
            <div id="item-details-last-purchased" class="form-hint item-details__last-purchased" hidden></div>
          </div>
          <div class="form-group">
            <label class="form-label" for="item-details-store">${t('shopping.storeLabel')}</label>
            ${/* COMBOBOX, KEIN SELECT (#1003).
                *
                * Eine reine Auswahlliste ist bei einem frischen Haushalt leer und
                * bleibt es: der erste Laden muesste anderswo entstehen. Ein Knopf
                * daneben hilft hier nicht - das geteilte Modal kennt bewusst kein
                * Stacking (siehe modal.js), ein Manager darueber raeumte dieses
                * Formular samt getippter Eingaben weg.
                *
                * Also tippen oder waehlen: die Liste kommt als datalist dazu, und
                * ein unbekannter Name legt beim Speichern den Laden an. Umbenennen
                * und Loeschen liegen im Listenmenue, wo der Manager ein Dialog
                * erster Ebene sein darf. */ ''}
            <input class="form-input" type="text" id="item-details-store" list="item-details-store-options"
                   autocomplete="off" placeholder="${esc(t('shopping.storePlaceholder'))}"
                   value="${esc(state.stores.find((st) => st.id === item.store_id)?.name ?? '')}">
            <datalist id="item-details-store-options">
              ${state.stores.map((st) => `<option value="${esc(st.name)}"></option>`).join('')}
            </datalist>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="item-details-url">${t('shopping.urlLabel')}</label>
          <input class="form-input" type="url" id="item-details-url" inputmode="url"
                 placeholder="${t('shopping.urlPlaceholder')}" value="${esc(item.url || '')}">
          <div class="item-details__link-wrap" id="item-details-link">${linkPreview(item.url)}</div>
        </div>
        <div class="form-group">
          <label class="form-label" for="item-details-notes">${t('shopping.notesLabel')}</label>
          <textarea class="form-input" id="item-details-notes" rows="4"
                    placeholder="${t('shopping.notesPlaceholder')}">${esc(item.notes || '')}</textarea>
        </div>
`;
}

function openItemDetails(itemId, container) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  // Der Riegel steht VOR jeder Vorbereitung: bei `read` geht die Leseansicht auf.
  if (readOnly()) {
    openItemReadModal(item);
    return;
  }

  const linkPreview = (value) => {
    const v = String(value ?? '').trim();
    if (!/^https?:\/\//i.test(v)) return '';
    return `
      <a class="item-details__link" href="${esc(v)}" target="_blank" rel="noopener noreferrer">
        <i data-lucide="external-link" class="icon-sm" aria-hidden="true"></i>${t('shopping.openLink')}
      </a>`;
  };

  // DIE LISTE IST EINE EIGENE FORMULARZEILE (#1700, Entscheidung 2026-10-08),
  // unter Menge und Kategorie - die beiden bleiben nebeneinander, wie sie
  // waren, und der Dialog sieht mit einer Liste genauso aus wie mit fuenf,
  // nur ohne diese Zeile: mit einer Liste gibt es nichts zu waehlen. Sie
  // spricht die Zielform des Hauses (utils/form-row.js, DESIGN.md
  // "Formularzeile"): Etikett links, der Wert rechts als randlose Auswahl.
  // Kein eigener "Verschieben"-Weg und kein Ziehen: der Dialog ist ohnehin der
  // Ort, an dem man einen Artikel umhaengt.
  const fromListId = state.activeListId;
  // Ziel ist nur eine Liste, die neue Artikel annimmt (#2283): eine nur lesbar
  // gespiegelte wiese den Upload ab. Die eigene bleibt immer stehen - sie ist
  // kein Umzug. Ohne das Feld (ältere Antwort) gilt eine Liste als offen.
  const targets = state.lists.filter((l) => l.id === fromListId || l.accepts_new_items !== 0);
  const listRow = targets.length > 1 ? formRowsHtml(formRowHtml({
    label: t('shopping.itemListLabel'),
    labelFor: 'item-details-list',
    field: true,
    control: `<select class="form-input" id="item-details-list">
              ${targets.map((l) => `<option value="${l.id}" ${l.id === fromListId ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
            </select>`,
  })) : '';

  openModal({
    title: t('common.editItem'),
    size: 'md',
    // Die Zeile oeffnen holt am Finger keine Tastatur (R23 D13; R24
    // G3-Quer-P2-1: Name fokussiert, Tastatur ueber dem halben Blatt).
    initialFocus: 'edit',
    content: `
      <form id="item-details-form" class="item-details-form form-stack" novalidate autocomplete="off">
        <div class="form-group">
          <label class="form-label" for="item-details-name">${t('common.nameLabel')}${REQUIRED_MARK}</label>
          <input class="form-input" type="text" id="item-details-name" required
                 value="${esc(item.name)}">
        </div>
        ${/* KATEGORIE NICHT HALB (R24, G3-Quer-P2-1): am Telefon stand
            * „Obst & Gemue..." abgeschnitten in der halben Zeile. `--wide`
            * stapelt das Paar, sobald zwei Spalten unter 11rem fielen. */ ''}
        <div class="form-pair form-pair--wide">
          <div class="form-group">
            <label class="form-label" for="item-details-qty">${t('shopping.itemQtyLabel')}</label>
            <input class="form-input" type="text" id="item-details-qty"
                   placeholder="${t('shopping.itemQtyPlaceholder')}" value="${esc(item.quantity || '')}">
          </div>
          <div class="form-group">
            <label class="form-label" for="item-details-cat">${t('shopping.categoryLabel')}</label>
            <select class="form-input" id="item-details-cat">
              ${state.categories.map((c) => `<option value="${esc(c.name)}" ${c.name === item.category ? 'selected' : ''}>${esc(categoryLabel(c.name))}</option>`).join('')}
            </select>
          </div>
        </div>
        ${listRow}
        ${/* PREIS, LADEN, LINK, NOTIZ HINTER „WEITERE ANGABEN" (R24, Critique
            * G3-Quer-P2-1): der Artikel-Dialog zeigte als einziger der Kueche
            * alles offen; Vorrat, Mahlzeit und Rezept falten ihre Nebenfelder.
            * Offen, sobald eines davon einen Wert traegt. */ ''}
        ${advancedSection(itemMoreDetailsHtml(item, linkPreview), {
          open: item.price_cents != null || item.store_id != null || !!item.url || !!item.notes,
          hint: t('shopping.moreDetailsHint'),
        })}
        ${/* LOESCHEN OHNE WISCHGESTE (A4 P1-1, WCAG 2.5.1). Am Touchgeraet
            * blendet shopping.css den Papierkorb der Zeile aus; einziger Weg
            * war das Wischen, das VoiceOver abfaengt. Jetzt links im Fuss wie
            * bei Mahlzeit und Rezept, und derselbe Weg wie Wisch und Knopf
            * (`deleteItemUndoable`: sofort weg, fuenf Sekunden Rueckgaengig). */ ''}
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--danger-outline" id="item-details-delete" data-delete-name="${esc(item.name)}"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${esc(t('common.delete'))}</button>
          <button type="button" class="btn btn--secondary" id="item-details-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.save')}</button>
        </div>
      </form>`,
    // Der Dialog meldet sich ab, wenn er zugeht (siehe `reloadAfterGone`).
    onClose: () => { if (_itemDialog?.id === item.id) _itemDialog = null; },
    onSave: (panel) => {
      // `context`: das Nachladen nach "gibt es nicht mehr" schliesst genau
      // diesen Dialog, nicht einen, der inzwischen offen ist (#1997).
      _itemDialog = { id: item.id, panel, context: captureModalContext() };
      const hint = panel.querySelector('#item-details-last-purchased');
      if (hint) {
        api.get(`/shopping/price-history?name=${encodeURIComponent(item.name)}&exclude_item_id=${item.id}&limit=1`).then((res) => {
          const last = res.data?.[0];
          if (!last) return;
          const date = dateText(last.purchased_at);
          const price = priceReadText(last.price_cents);
          const icon = document.createElement('i');
          icon.setAttribute('data-lucide', 'history');
          icon.className = 'icon-sm';
          icon.setAttribute('aria-hidden', 'true');
          const span = document.createElement('span');
          span.textContent = last.store_name
            ? t('shopping.lastPurchasedLine', { price, store: last.store_name, date })
            : t('shopping.lastPurchasedLineNoStore', { price, date });
          hint.replaceChildren(icon, span);
          hint.hidden = false;
          const details = panel.querySelector('.form-advanced');
          if (details) details.open = true;
          window.lucide?.createIcons({ el: hint });
        }).catch(() => {});
      }
      const form    = panel.querySelector('#item-details-form');
      const nameEl  = panel.querySelector('#item-details-name');
      const qtyEl   = panel.querySelector('#item-details-qty');
      const catEl   = panel.querySelector('#item-details-cat');
      const urlEl   = panel.querySelector('#item-details-url');
      const notesEl = panel.querySelector('#item-details-notes');
      const preview = panel.querySelector('#item-details-link');

      panel.querySelector('#item-details-cancel')?.addEventListener('click', () => closeModal());
      panel.querySelector('#item-details-delete')?.addEventListener('click', () => {
        // Der Dialog kann vor einem Rechtewechsel aufgegangen sein.
        if (readOnly()) return;
        // force: getippte, ungespeicherte Aenderungen gehen mit dem Artikel -
        // eine Rueckfrage "Verwerfen?" vor dem Loeschen fragte das Falsche.
        closeModal({ force: true });
        deleteItemUndoable(item.id, container);
      });

      urlEl?.addEventListener('input', () => {
        preview.replaceChildren();
        const html = linkPreview(urlEl.value);
        if (html) {
          preview.insertAdjacentHTML('beforeend', html);
          if (window.lucide) window.lucide.createIcons({ el: preview });
        }
      });

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        // Der Dialog kann vor einem Rechtewechsel aufgegangen sein.
        if (readOnly()) return;
        const name = nameEl.value.trim();
        if (!name) {
          reportFieldError(nameEl, t('common.nameRequired'));
          return;
        }
        const priceEl = panel.querySelector('#item-details-price');
        const storeEl = panel.querySelector('#item-details-store');
        // Der Preis kommt als Text herein und geht als ganze Cent hinaus: Geld
        // als Gleitkomma summiert sich sichtbar falsch, und die Historie, die
        // spaeter darauf aufbaut, addiert genau solche Zahlen. Ein leeres Feld
        // heisst "kein Preis", nicht "null Cent".
        // Der Grund steht benannt am Feld (D1): "1.200" unter de ist gruppiert,
        // nicht "ungueltig". 0 ist erlaubt (gratis), leer heisst "kein Preis".
        const priceProblem = amountFieldError(priceEl, state.currency, { sign: 'nonNegative' });
        if (priceProblem) {
          reportFieldError(...priceProblem);
          return;
        }
        const priceRoh = priceEl?.value.trim() ?? '';
        const priceCents = priceRoh === '' ? null : amountInputToCents(priceRoh, state.currency);
        const modalContext = captureModalContext();
        try {
          // Der Laden kommt als Name herein, die Zeile speichert eine ID. Ein
          // Name, den es noch nicht gibt, entsteht hier - der Server gibt bei
          // einem schon vorhandenen Namen dieselbe Zeile zurueck (COLLATE
          // NOCASE), zwei Schreibweisen werden also nicht zu zwei Laeden.
          const storeName = storeEl?.value.trim() ?? '';
          let storeId = null;
          if (storeName) {
            const bekannt = state.stores.find((st) => st.name.toLowerCase() === storeName.toLowerCase());
            if (bekannt) {
              storeId = bekannt.id;
            } else {
              const angelegt = await api.post('/shopping/stores', { name: storeName });
              state.stores.push(angelegt.data);
              storeId = angelegt.data.id;
            }
          }
          const payload = {
            name,
            quantity: qtyEl.value.trim() || null,
            category: catEl.value,
            notes: notesEl.value.trim() || null,
            url: urlEl.value.trim() || null,
            price_cents: priceCents,
            store_id: storeId,
          };
          // Die Zielliste reist nur mit, wenn sie eine andere ist (#1700):
          // ein gewöhnliches Speichern bleibt ein gewöhnliches Speichern.
          const targetListId = Number(panel.querySelector('#item-details-list')?.value) || fromListId;
          if (targetListId !== fromListId) payload.list_id = targetListId;
          const data = await api.patch(`/shopping/items/${item.id}`, payload);
          acknowledgeOwnChange(data);
          // Umgezogen ist er, wenn die Antwort die erbetene Liste traegt.
          if (payload.list_id !== undefined && data.data.list_id === payload.list_id) {
            closeModal({ force: true, context: modalContext });
            itemMovedAway(container, data.data, fromListId);
            return;
          }
          // DER ARTIKEL WIRD BEIM SPEICHERN NACHGESCHLAGEN, nicht beim Oeffnen
          // festgehalten: waehrend der Dialog offen war, kann eine
          // Live-Auffrischung `state.items` ersetzt haben - dann ist `item` ein
          // Objekt, das nirgends mehr haengt, und die Bearbeitung landete dort
          // statt in der Liste. Die Zeile zeigte weiter den alten Namen, und
          // weil die Quittung die Marke vorrueckt, holte auch keine Abfrage
          // das nach. Fehlt der Artikel ganz (jemand hat ihn inzwischen
          // geloescht, oder er ist noch nicht wieder geladen), bleibt der
          // Neuaufbau aus dem Bestand.
          const aktuell = state.items.find((i) => i.id === item.id);
          if (!aktuell) {
            closeModal({ force: true, context: modalContext });
            updateItemsList(container);
            return;
          }
          const categoryChanged = data.data.category !== aktuell.category;
          Object.assign(aktuell, data.data);
          renderShoppingSummary(container);
          // force: der Dirty-Guard vergleicht gegen den Snapshot vom Öffnen und
          // sähe die gerade gespeicherten Felder als ungespeicherte Änderungen.
          // Ohne das fragte Speichern „Änderungen verwerfen?" (Issue #625).
          closeModal({ force: true, context: modalContext });
          // Ein Kategoriewechsel verschiebt die Zeile in eine andere Gruppe - das
          // kann keine Zeilen-Auffrischung leisten, dafür muss die Liste neu
          // gruppiert werden. Sonst genügt der schonende Weg, der die
          // Swipe-Closures und die Scroll-Position erhält (Issue #276).
          if (categoryChanged) {
            updateItemsList(container);
          } else {
            updateItemRow(container, aktuell);
            refreshItemName(container, aktuell);
          }
        } catch (err) {
          reportError(err, container);
        }
      });
    },
  });
}

/**
 * Eine Zeile in einem zugeklappten Traeger (Kategorie oder „Abgehakt", #1816)
 * hat keine Lage: gemessen wird sie bei 0/0, und kaeme sie im Neubau ins Bild,
 * glitte sie aus der Fensterecke herein. Ohne Vorher-Lage erscheint sie wie
 * eine neue Zeile.
 */
function dropHiddenRows(listEl, before) {
  for (const row of listEl.querySelectorAll?.('.row-carrier[hidden] > .swipe-row[data-swipe-id]') ?? []) {
    before.delete(row.dataset.swipeId);
  }
}

/** So viele Zeilen bekommen ihre Zeichen sofort - mehr stehen auf keinem Bildschirm. */
const ICON_ROWS_NOW = 30;

/**
 * DIE ZEICHEN DER LISTE KOMMEN IN SICHT-REIHENFOLGE (Critique R22, D22; der
 * Baustein ist `drawIconsInSightOrder` in utils/ux.js, wie bei den Aufgaben).
 * Jede Zeile traegt Haken, Mehr-Knopf und Griff als Lucide-Platzhalter; bei
 * 259 Artikeln ersetzte `createIcons` rund 800 davon im Frame des Wechsels
 * (100 ms bei 4x CPU am Laptop).
 */
function drawItemIcons(listEl) {
  drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: ICON_ROWS_NOW });
}

function updateItemsList(container) {
  const listEl = container.querySelector('#items-list');
  if (listEl) {
    // FLIP (Re-Critique 2026-09-28, A4 P2-8): ein abgehakter Artikel sprang
    // beim Neubau ans Gruppenende. Die Lage wird VOR dem Neubau gemessen und
    // jede bewegte Zeile gleitet danach von dort an ihre neue Stelle
    // (utils/flip.js; reduzierte Bewegung springt wie bisher).
    const before = flipSnapshot(listEl, '.swipe-row[data-swipe-id]', 'data-swipe-id');
    dropHiddenRows(listEl, before);
    // mountItems() verdrahtet den CTA des Leerzustands selbst; der frühere
    // nachgelagerte #empty-cta-shopping-Listener entfällt damit.
    mountItems(listEl, container);
    flipPlay(listEl, '.swipe-row[data-swipe-id]', 'data-swipe-id', before);
    drawItemIcons(listEl);
    stagger(listEl.querySelectorAll('.shopping-item'), { host: listEl });
    // Regel 3 in utils/module-access.js: Wischen und Ziehen haben kein Markup,
    // das man wegnehmen koennte - bei `read` bleibt die VERDRAHTUNG aus. Ein
    // Riegel im Ende-Handler kaeme zu spaet, die Zeile waere schon weggewischt.
    // Der Wisch-Hinweis zeigte eine Geste, die es dann nicht gibt.
    if (readOnly()) {
      destroyItemSortables();
    } else {
      wireSwipeGestures(container);
      wireItemReorder(container);
      maybeShowSwipeHint(container);
    }
  }
  updateCheckedActions(container);
  renderShoppingSummary(container);
}

/**
 * Die Einheiten des Vorrats, wie man sie in eine Einkaufsmenge schreibt.
 *
 * Bis R23 las die Zerlegung nur g/kg/ml/l, „2 Dosen" und „1 Packung" landeten
 * bei „Stück" - und die Uebernahme legte damit eine zweite Zeile neben die
 * Dosen im Regal (Critique R23, G3: shopping.js ~3080). Gelesen werden jetzt die
 * metrischen Symbole, die Namen der Einheiten in der eingestellten Sprache in
 * allen Pluralformen (dieselben Keys, die der Vorrat anzeigt - so passt die
 * Liste zu jeder der 27 Sprachen, ohne einen zweiten Wortschatz zu pflegen) und
 * die englischen Kurzformen, die Etiketten und Rezepte sprachuebergreifend
 * benutzen. Kein Raten darueber hinaus: ein unbekanntes Wort bleibt „Stück",
 * und der Dialog zeigt die Einheit in einem Feld, das sich korrigieren laesst.
 */
const UNIT_SHORTHANDS = Object.freeze({
  pcs: ['pc', 'pcs', 'piece', 'pieces'],
  pkg: ['pkg', 'pack', 'packs', 'pck', 'pkt'],
  can: ['can', 'cans', 'tin', 'tins'],
  bottle: ['bottle', 'bottles', 'btl'],
  jar: ['jar', 'jars'],
  bag: ['bag', 'bags'],
  tube: ['tube', 'tubes'],
  roll: ['roll', 'rolls'],
  box: ['box', 'boxes'],
  portion: ['portion', 'portions'],
});

function pantryUnitWords(units) {
  const words = new Map();
  const add = (word, unit) => {
    const key = String(word ?? '').trim().toLocaleLowerCase().replace(/\.$/, '');
    if (key && !words.has(key)) words.set(key, unit);
  };
  for (const unit of units) {
    add(unit, unit);
    const base = `pantry.units.${unit}`;
    for (const count of [undefined, 0, 1, 2, 3, 5, 11, 21, 0.5]) {
      const label = t(base, count === undefined ? undefined : { count });
      if (label !== base) add(label, unit);
    }
    for (const word of UNIT_SHORTHANDS[unit] ?? []) add(word, unit);
  }
  return words;
}

/**
 * Zerlegt den Freitext einer Einkaufsmenge in Zahl + Vorrats-Einheit.
 *
 * Zahl und Einheit sind getrennt gelesen: die Zahl sprachunabhaengig ueber die
 * Region (unten), die Einheit ueber `pantryUnitWords()` oben. Alles andere
 * landet bei „Stück" und lässt sich im Dialog in einem Griff ändern.
 *
 * @param {string} raw
 * @param {Map<string,string>} [unitWords]  Wort -> Einheit; Standard: die Einheiten in der aktuellen Sprache
 */
function parseShoppingQuantity(raw, unitWords = pantryUnitWords(PANTRY_UNITS)) {
  const fallback = { quantity: 1, unit: 'pcs' };
  const text = String(raw ?? '').trim();
  if (!text) return fallback;

  // Dieselbe Umschrift wie die Betragsfelder (utils/money.js): sie leitet Ziffern
  // und Dezimaltrenner aus der eingestellten Region ab. Ein eigenes
  // `replace(',', '.')` stand hier und war in beide Richtungen falsch - unter
  // en-US gruppiert das Komma Tausender, aus „1,000 g" wurde die Menge 1, und
  // unter ar oder fa kam eine Eingabe in östlichen Ziffern gar nicht erst an
  // (`\d` ist ASCII). Beides ohne Fehlermeldung: die Zeile im Übernahme-Dialog
  // stand einfach auf 1.
  //
  // `freeText`, weil hier nur der ANFANG gelesen wird: eine Gruppierung weiter
  // hinten geht diese Zerlegung nichts an. Ohne das fiel „6 × 1.000 ml" auf die
  // Menge 1 zurueck, obwohl die 6 eindeutig ist.
  //
  // Eine gruppierte Zahl weist die Umschrift ab und liefert einen leeren String.
  // Dann bleibt es beim Standard, statt zwischen 1 und 1000 zu raten - dieselbe
  // Entscheidung wie beim Preis, hier aber mit dem sanfteren Ausgang: der Dialog
  // zeigt die Menge in einem Feld, das sich korrigieren lässt.
  const decimal = toDecimalString(text, { freeText: true });
  if (!decimal) return fallback;

  // Der Trenner ist hier immer der Punkt - die Umschrift oben hat den der Region
  // bereits übersetzt.
  const match = decimal.match(/^(\d+(?:\.\d+)?)/);
  if (!match) return fallback;

  // Bricht die Zahl mitten in einem Trennzeichen ab, ist sie nicht gelesen,
  // sondern abgeschnitten. Die Umschrift weist zwar eine erkannte Gruppierung
  // ab, aber nicht jede: „٢٬٥٠" hat nur zwei Stellen hinter dem Trenner, ist
  // also kein Gruppierungsmuster - und ein Trenner, den die Region nicht kennt,
  // steht ohnehin einfach da (unter fa trennt das ASCII-Komma nichts). Diese
  // Regex liest nur den ANFANG und nähme daraus wortlos die 2.
  //
  // Über die geteilte Prüfung aus utils/money.js, die genau die Trennzeichen der
  // wählbaren Regionen kennt: „irgendein Zeichen zwischen zwei Ziffern" war zu
  // breit und traf „2x500 g" mit, also die Multiplikator-Schreibweise, die
  // ausdrücklich lesbar bleiben soll.
  const rest = decimal.slice(match[1].length);
  if (breaksOffAtSeparator(rest)) return fallback;

  const quantity = Number(match[1]);
  if (!Number.isFinite(quantity) || quantity <= 0) return fallback;

  // Das Wort direkt hinter der Zahl, mit oder ohne Leerzeichen („500g",
  // „2 Dosen"). Nur Buchstaben und ein Abkuerzungspunkt: „2 x 500 g" liest das
  // „x", kennt es nicht und bleibt bei Stück - die 2 ist die Menge.
  const word = rest.match(/^\s*([\p{L}]+\.?)/u)?.[1] ?? '';
  const unit = word ? unitWords.get(word.toLocaleLowerCase().replace(/\.$/, '')) : null;
  return { quantity, unit: unit ?? 'pcs' };
}

/**
 * Wo und in welcher Einheit ein eingekaufter Artikel im Vorrat landet (R23, D3).
 *
 * Bis R23 galt EIN Lagerort fuer den ganzen Einkauf, und die Einheit kam allein
 * aus dem Freitext: die Milch ging in den Vorratsschrank, und „Milch" ohne Menge
 * stand als „1 Stück" neben dem Liter im Kuehlschrank (Critique R23, G3 P1: 6
 * Dubletten aus 10 Artikeln). Jetzt je Zeile vorbelegt, in dieser Reihenfolge:
 *
 *  1. Es gibt den Artikel schon (gleicher Name, normalisiert wie das Produkt):
 *     sein Lagerort, und seine Einheit, wenn die Menge selbst keine nennt.
 *  2. Sonst die Kategorie: der Ort, an dem der Haushalt die meisten Artikel
 *     dieser Einkaufskategorie lagert - gelernt aus dem eigenen Bestand, keine
 *     Tabelle, die in 27 Sprachen und jedem Haushalt anders stimmen muesste.
 *  3. Sonst die Kopfauswahl „Alle nach …" (der erste Ort).
 *
 * @returns {{ quantity: number, unit: string, locationId: string, source: 'stock'|'category'|'default' }}
 */
function pantryTransferPreset(item, pantry, unitWords, fallbackLocationId) {
  const parsed = parseShoppingQuantity(item.quantity, unitWords);
  const key = ingredientMatchKey(item.name);
  const stock = pantry.items.filter((p) => key && ingredientMatchKey(p.name) === key);
  if (stock.length) {
    const same = stock.find((p) => p.unit === parsed.unit) ?? stock[0];
    return {
      quantity: parsed.quantity,
      unit: parsed.unit === 'pcs' ? same.unit : parsed.unit,
      locationId: same.location_id == null ? '' : String(same.location_id),
      source: 'stock',
    };
  }
  const counts = new Map();
  for (const p of pantry.items) {
    if (p.category !== item.category || p.location_id == null) continue;
    counts.set(p.location_id, (counts.get(p.location_id) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort((x, y) => y[1] - x[1]);
  if (best) return { quantity: parsed.quantity, unit: parsed.unit, locationId: String(best[0]), source: 'category' };
  return { quantity: parsed.quantity, unit: parsed.unit, locationId: fallbackLocationId, source: 'default' };
}

/**
 * Übernahme-Dialog „Einkauf → Vorrat". Menge, Einheit und Lagerort je Zeile,
 * vorbelegt aus dem eigenen Bestand (`pantryTransferPreset`), dazu „Alle nach …"
 * im Kopf fuer den Einkauf, der in einen Beutel und an einen Ort geht.
 * Haltbarkeitsdaten bleiben hier bewusst außen vor - sie sind die Ausnahme,
 * nicht die Regel, und im Vorrat einen Tap entfernt.
 *
 * Zusammengefuehrt wird auf dem Server (routes/pantry.js, import-shopping): eine
 * Zeile wandert in die passende Charge, statt daneben eine zweite anzulegen.
 * Und der ganze Vorgang ist zuruecknehmbar - die Uebernahme war bis R23 der
 * einzige Kuechenweg, der ohne Rueckgaengig schrieb und dabei die Liste leerte.
 */
/** Wert des Platzhalters der Sammelwahl („Ort waehlen ...") - kein Ort. */
const PICK_PLACE = '__pick';

async function openPantryTransfer(container) {
  // Der Uebertrag schreibt in den VORRAT (Pfad-Guard `pantry`) - die Frage
  // gehoert dem fremden Modul, nicht dieser Seite (Regel 1).
  if (!mayTransferShoppingToPantry()) return;
  const checked = state.items.filter((i) => checkedOf(i));
  if (!checked.length) return;

  // Kommt die Antwort erst, nachdem der Nutzer einen anderen Dialog geoeffnet
  // oder die Seite verlassen hat, geht dieser Dialog nicht mehr auf (#1997).
  const context = captureOpenContext();
  // Bestand UND Orte in einem Aufruf: die Vorbelegung braucht beides.
  let pantry;
  try {
    const res = await api.get('/pantry');
    pantry = { items: res.data ?? [], locations: res.locations ?? [] };
  } catch (err) {
    reportError(err, container);
    return;
  }

  const { locationLabel } = await import('/utils/pantry-locations.js');
  if (!isModalContextCurrent(context)) return;

  const { locations } = pantry;
  const fallbackLocationId = locations.length ? String(locations[0].id) : '';
  const unitWords = pantryUnitWords(PANTRY_UNITS);

  const unitOptions = (selected) => PANTRY_UNITS
    .map((u) => `<option value="${esc(u)}" ${u === selected ? 'selected' : ''}>${esc(t(`pantry.units.${u}`))}</option>`)
    .join('');
  const locationOptions = (selected) => [
    `<option value="" ${selected === '' ? 'selected' : ''}>${esc(t('pantry.unlocated'))}</option>`,
    ...locations.map((loc) => `<option value="${loc.id}" ${String(loc.id) === selected ? 'selected' : ''}>${esc(locationLabel(loc.name))}</option>`),
  ].join('');

  const rows = checked.map((item) => {
    const preset = pantryTransferPreset(item, pantry, unitWords, fallbackLocationId);
    return `
      <li class="pantry-transfer__row" data-id="${item.id}" data-preset="${preset.source}">
        <span class="pantry-transfer__name">${esc(item.name)}</span>
        <input class="form-input pantry-transfer__qty" type="number" min="0" step="any" inputmode="decimal"
               value="${preset.quantity}" aria-label="${esc(`${t('pantry.quantityLabel')}: ${item.name}`)}">
        <select class="form-input pantry-transfer__unit" aria-label="${esc(`${t('pantry.unitLabel')}: ${item.name}`)}">
          ${unitOptions(preset.unit)}
        </select>
        <select class="form-input pantry-transfer__loc" aria-label="${esc(`${t('pantry.locationLabel')}: ${item.name}`)}">
          ${locationOptions(preset.locationId)}
        </select>
      </li>`;
  }).join('');

  openModal({
    title: t('shopping.toPantryTitle'),
    size: 'lg',
    content: `
      <p class="pantry-transfer__intro">${esc(t('shopping.toPantryDescription', { count: checked.length }))}</p>
      <div class="form-group pantry-transfer__all">
        <label class="form-label" for="pantry-transfer-location">${esc(t('shopping.toPantryAllTo'))}</label>
        ${/* NICHTS VORGEWAEHLT (R24, Critique G3-Einkauf-P3-4): hier stand der
            * erste Ort („Vorratsschrank"), waehrend die Zeilen darunter je eigene
            * Orte trugen - das Feld wirkte gesetzt, war es aber nicht. Bis zur
            * Wahl steht ein Platzhalter; erst die Wahl gilt fuer alle Zeilen. */ ''}
        <select id="pantry-transfer-location" class="form-input">
          <option value="${PICK_PLACE}" disabled selected>${esc(t('shopping.toPantryAllToPlaceholder'))}</option>
          ${locationOptions(null)}
        </select>
      </div>
      <ul class="pantry-transfer__list">${rows}</ul>
      <!-- Der Schalter der Moduldialoge (formSwitchRowHtml, R23 D8). Das war die
           folgenreichste Checkbox des Moduls -
           sie loescht die eingekauften Artikel von der Liste, ist standardmaessig
           aktiv, und war als nackte System-Checkbox in System-Groesse die
           unauffaelligste (Critique 2026-07-30, P2). Der Default bleibt aktiv: wer
           eingekauft und eingeraeumt hat, will nicht doppelt kaufen. Seit R23
           steht das Abraeumen unter demselben Rueckgaengig wie die Uebernahme.
           Das Abraeumen ist ein DELETE im EINKAUF: ohne dessen Schreibrecht
           entfaellt der Schalter, sonst endete der Uebertrag danach im 403 (#1265). -->
      ${readOnly() ? '' : formSwitchRowHtml({ label: t('shopping.toPantryClearList'), checked: true, attrs: { id: 'pantry-transfer-clear' } })}
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" data-action="close-modal">${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn--primary" id="pantry-transfer-confirm">${esc(t('common.apply'))}</button>
      </div>`,
    onSave(panel) {
      // „Alle nach …" gilt fuer ALLE Zeilen, auch die vorbelegten: es ist die
      // ausdrueckliche Sammelwahl, und eine Zeile laesst sich danach einzeln
      // zuruecksetzen.
      panel.querySelector('#pantry-transfer-location')?.addEventListener('change', (e) => {
        const value = e.currentTarget.value;
        if (value === PICK_PLACE) return;
        for (const select of panel.querySelectorAll('.pantry-transfer__loc')) select.value = value;
      });

      panel.querySelector('#pantry-transfer-confirm').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        // Beim Absenden neu gefragt: die Rechte koennen sich geaendert haben,
        // waehrend der Dialog offen stand.
        const clearList = !readOnly() && Boolean(panel.querySelector('#pantry-transfer-clear')?.checked);
        const listId = state.activeListId;

        const items = [...panel.querySelectorAll('.pantry-transfer__row')].map((row) => ({
          shopping_item_id: Number(row.dataset.id),
          quantity: Number(row.querySelector('.pantry-transfer__qty').value) || 1,
          unit: row.querySelector('.pantry-transfer__unit').value,
          // A number, not the option's digit text (#2810); '' (no place) is null.
          location_id: Number(row.querySelector('.pantry-transfer__loc')?.value) || null,
        }));

        const modalContext = captureModalContext();
        btn.disabled = true;
        try {
          const res = await api.post('/pantry/import-shopping', { list_id: listId, items });
          const stored = (res.data?.added ?? 0) + (res.data?.merged ?? 0);
          const changes = res.data?.changes ?? [];

          closeModal({ force: true, context: modalContext });
          // Der Vorrats-Tab zeigt jetzt eine andere Zahl.
          refreshKitchenBadges();
          if (!stored) {
            window.yuvomi.showToast(t('shopping.toPantryNothing'), 'info');
            return;
          }
          // Der Toast nennt den Ort, wenn ALLES an einen ging - sonst den Vorrat.
          const places = new Set(items.map((i) => i.location_id ?? ''));
          const [onlyPlace] = places;
          const locationName = places.size === 1 && onlyPlace
            ? (locations.find((l) => String(l.id) === String(onlyPlace))?.name ?? '')
            : '';
          const message = locationName
            ? t('shopping.toPantryDoneAt', { count: stored, location: locationLabel(locationName) })
            : t('shopping.toPantryDone', { count: stored });

          // Die Ruecknahme zieht im Vorrat genau ab, was die Uebernahme
          // dazugelegt hat (POST /pantry/import-shopping/undo). Ohne Schreibrecht
          // im Einkauf oder ohne Haken raeumt sie nur den Vorrat zurueck.
          const undoPantry = async () => {
            if (!changes.length) return;
            try {
              await api.post('/pantry/import-shopping/undo', { changes });
              refreshKitchenBadges();
            } catch (err) {
              reportError(err, container);
            }
          };
          if (clearList) {
            clearCheckedUndoable(container, { message, onUndo: undoPantry });
          } else {
            scheduleUndoableDelete({ message, commit: async () => {}, restore: (err) => { if (!err) undoPantry(); } });
          }
        } catch (err) {
          btn.disabled = false;
          reportError(err, container);
        }
      });
    },
  });
}

/**
 * Steht der Weg „In den Vorrat" auf dieser Seite? Der Vorrat muss eingeschaltet
 * sein und der Betrachter dort schreiben duerfen (#1265). Die Kapsel und der
 * Hinweis im Leerzustand fragen beide hier.
 */
function pantryTransferOffered() {
  return !window.yuvomi?.isModuleDisabled?.('pantry') && mayTransferShoppingToPantry();
}

/**
 * Baut die Sammelaktions-Leiste neu auf, die an abgehakten Artikeln hängt.
 * Reihenfolge: erst „In den Vorrat", dann „Erledigte löschen" — ein erledigter
 * Einkauf endet im Regal, nicht im Papierkorb, und die Übernahme räumt die Liste
 * auf Wunsch gleich mit ab.
 *
 * Die Leiste trägt eine erklärende Zeile („3 Artikel abgehakt.") - genau der Teil,
 * der im Kopf fehlte: dort standen zwei Buttons, ohne dass irgendwo stand, auf
 * welche Teilmenge sie wirken. Der Vorrat hatte diese Zeile schon, und der
 * Critique nannte sie als das, was funktioniert.
 *
 * `hidden` statt eines leeren Containers: die Leiste hat eine Fläche, einen Rahmen
 * und Polsterung - leer wäre sie ein sichtbarer 42px-Streifen über der Liste. Die
 * [hidden]-Durchsetzung für `.list-bulkbar` steht in layout.css, weil
 * `display: flex` das UA-`[hidden]` sonst schlägt.
 *
 * ZEIGT SICH NUR NOCH ALS FUENF-SEKUNDEN-FENSTER EINES NEUEN BATCHES (#1039),
 * ueber `pillPhase` gesteuert: `userChecked` markiert den EINEN Aufruf, der
 * einen frischen Batch eroeffnen darf (den echten Nutzer-Abhak-Klick aus
 * `toggleShoppingItem`); jeder andere Aufruf (Laden, Listenwechsel,
 * Rueckgaengig) aktualisiert eine bereits sichtbare Pille hoechstens, zeigt
 * aber nie von sich aus eine neue.
 */
function updateCheckedActions(container, { userChecked = false } = {}) {
  const checkedCount = state.items.filter((i) => checkedOf(i)).length;
  if (!checkedCount) {
    clearPillTimer();
    pillPhase = 'idle';
    pillInteracting = false;
    pillOwnerContainer = null;
    clearBulkPill();
    return;
  }

  // Weder ein frischer Nutzer-Treffer aus dem Ruhezustand noch eine schon
  // sichtbare Pille: verborgen bleiben (Ladezustand, Listenwechsel, oder ein
  // Batch, der schon einmal ausgeblendet wurde und noch nicht auf 0 fiel).
  if (!((userChecked && pillPhase === 'idle') || pillPhase === 'visible' || pillPhase === 'deferred')) {
    return;
  }

  const actions = [];
  // „In den Vorrat" schreibt in den VORRAT: abgeschaltet ODER ohne
  // Schreibrecht dort endete die Kapsel im Leeren bzw. im 403 (#1265).
  if (pantryTransferOffered()) {
    actions.push({
      label: t('shopping.toPantry'),
      onClick: () => openPantryTransfer(container),
    });
  }
  // Nur das Verb, nicht „Abgehakt löschen": das Label links nennt den Bezug,
  // und der ganze Satz steht im aria-label. Das Löschen der GANZEN Liste sitzt
  // woanders (Überlaufmenü) und hat einen eigenen Bestätigungsdialog.
  if (!readOnly()) actions.push({
    label: t('common.delete'),
    ariaLabel: t('shopping.clearChecked', { count: checkedCount }),
    // Die Zahl als Marke - sie wird sichtbar, wo das Subjekt links wegfällt
    // (unter 21rem Pillenbreite). Von den beiden Kapseln trägt sie diese, weil
    // ein „Löschen" ohne genanntes Objekt über einer Liste mit 23 Artikeln
    // gelesen werden kann wie „die Liste löschen".
    count: checkedCount,
    // DIE RÜCKFRAGE, UND ZWAR TROTZ DES UNDO (Critique 2026-08-13, P0). Die
    // Rücknahme war hier als Begründung geführt, sie zu lassen - sie hält
    // fünf Sekunden, sieht aus wie die Kapsel, die gerade danebenlag, und
    // steht 8px darunter. Das ist der Rettungsweg für einen Irrtum, den man
    // BEMERKT; die Frage ist der für den, den man nicht bemerkt.
    danger: true,
    confirm: { question: t('shopping.clearCheckedConfirm', { count: checkedCount }) },
    onClick: () => clearCheckedUndoable(container),
  });
  // Ohne eine einzige Aktion ist die Pille ein Satz ohne Anschluss - sie
  // erscheint dann gar nicht erst. Bei `shopping: read` kommt es ohnehin nie
  // dazu: nur das eigene Abhaken eroeffnet einen Batch.
  if (!actions.length) return;

  // KEINE Icons mehr. Sie kosteten je 12px Breite plus Abstand auf einer
  // Fläche, die einzeilig bleiben muss, und benannten nichts, was das Wort
  // daneben nicht schon sagt - „In den Vorrat" mit Archiv-Kiste, „Löschen" mit
  // Papierkorb. Auf dem Shell-Material trägt die Kapsel den Rang, nicht das
  // Zeichen darin (dieselbe Form wie .toast__undo).
  setBulkPill({
    label: t('shopping.checkedHint', { count: checkedCount }),
    actions,
  });

  if (pillPhase === 'idle') {
    // Nur hier moeglich, wenn userChecked die Bedingung oben erfuellt hat: ein
    // frischer Batch beginnt jetzt, mit genau EINER Fuenf-Sekunden-Frist.
    pillPhase = 'visible';
    pillOwnerContainer = container;
    wirePillInteractionGuards();
    schedulePillHide(container);
  }
  // 'visible'/'deferred': Zahl und Aktionen sind frisch, die laufende Frist
  // bzw. die Interaktions-Verlaengerung bleibt unangetastet (Anforderung: kein
  // Aufschub durch weitere Treffer).
}

/**
 * Hoechstens so viele Ids je DELETE der abgehakten Artikel: `maxItems` von
 * `ShoppingCheckedDeleteInput.ids` (MAX_SHOPPING_ITEMS in
 * server/openapi/array-limits.js, #2810). 1000 Ids bleiben auch als groesste
 * JSON-sichere Zahlen bei rund 17 KB, unter den 64 KiB, die ein Browser
 * `keepalive`-Ruempfen zugesteht. `test:shopping-ux` haelt beide Zahlen gleich.
 */
const CHECKED_DELETE_BATCH = 1000;

/**
 * Abgehakte löschen, mit Undo-Fenster. Stand bis Etappe 5 als Zweig im
 * delegierten Klick-Handler von `container`; die Pille lebt seitdem in der
 * Shell und ist von dort aus nicht mehr erreichbar - sie ruft direkt.
 */
function clearCheckedUndoable(container, { message = null, onUndo = null } = {}) {
  if (readOnly()) return;
  const checked = state.items.filter((i) => checkedOf(i));
  const count   = checked.length;
  if (!count) return;

  const snapshot = checked.map((i) => ({ ...i }));
  // DIESELBE REGEL WIE BEIM EINZELNEN ARTIKEL, hier mit schwererem Preis:
  // `commit` schlug die Liste bisher ERST beim Ausfuehren nach. Ein
  // Listenwechsel im Undo-Fenster schickte das DELETE damit an die gerade
  // geoeffnete Liste und raeumte deren abgehakte Artikel ab - waehrend der
  // Snapshot zur alten gehoerte und sie also nicht zurueckholen konnte.
  const listId = state.activeListId;

  // Optimistisch entfernen - und als schwebend vermerken, damit eine
  // Live-Auffrischung im Undo-Fenster die Zeilen nicht zurueckbringt.
  for (const item of checked) pendingRemovals.set(item.id, { listId, checked: true, removedAt: null });
  state.items = state.items.filter((i) => !checkedOf(i));
  updateItemsList(container);
  updateListCounter(listId, -count, -count);
  renderTabs(container);

  scheduleUndoableDelete({
    // Die Uebernahme in den Vorrat raeumt ueber denselben Weg ab und bringt
    // ihren eigenen Satz und ihre eigene Ruecknahme mit (R23, D3): EIN Toast,
    // EIN Rueckgaengig fuer Liste und Vorrat.
    message: message ?? t('shopping.itemsRemovedToast', { count }),
    commit: async ({ keepalive }) => {
      let responses;
      try {
        // GENAU DIE ARTIKEL, DIE DIE SEITE ENTFERNT HAT - nicht, was beim
        // Eintreffen abgehakt ist. Hat jemand anderes im Undo-Fenster einen
        // weiteren Artikel abgehakt (und eine Auffrischung ihn hergebracht),
        // naehme die Route ohne Liste ihn mit, und das Zuruecknehmen braechte
        // nur den eigenen Schnappschuss zurueck.
        //
        // In Happen zu CHECKED_DELETE_BATCH (die Grenze des Schemas, #2810),
        // alle im selben Takt abgeschickt: beim Verlassen der Seite
        // (`keepalive`) laeuft nach dem ersten `await` nichts mehr, ein
        // zweiter Happen danach ginge nie raus.
        const ids = checked.map((item) => item.id);
        const batches = [];
        for (let start = 0; start < ids.length; start += CHECKED_DELETE_BATCH) {
          batches.push(ids.slice(start, start + CHECKED_DELETE_BATCH));
        }
        responses = await Promise.all(batches.map((batch) => api.delete(`/shopping/${listId}/items/checked`, {
          keepalive,
          body: JSON.stringify({ ids: batch }),
        })));
      } catch (err) {
        // Sofort raeumen: `restore` bringt die Zeilen zurueck, und jede Antwort
        // darf sie wieder tragen.
        for (const item of checked) pendingRemovals.delete(item.id);
        throw err;
      }
      // Weniger als erbeten heisst: jemand hat einen der unseren im Fenster
      // zurueckgeholt, und der Server hat ihn behalten. Dann meint die Quittung
      // WENIGER als die eigene Anzeige, und rueckte sie die Marke vor, lade
      // keine Abfrage nach - die Zeile fehlte, bis die Liste sich das naechste
      // Mal bewegt. Also gilt sie nur, wenn der Server genau so viele entfernt
      // hat, wie die Seite entfernt hat - sonst sieht die naechste Abfrage die
      // Bewegung und holt die Zeile her. Bei mehreren Happen zaehlt die Summe;
      // quittiert wird dann jeder, in der Reihenfolge seiner Laufnummer, damit
      // jede Quittung an die vorige anschliesst.
      const deleted = responses.reduce((sum, response) => sum + (response?.deleted ?? 0), 0);
      if (deleted === count) {
        [...responses]
          .sort((a, b) => (a?.list_change?.before ?? 0) - (b?.list_change?.before ?? 0))
          .forEach(acknowledgeOwnChange);
      }
      confirmRemovals(checked.map((item) => item.id));
    },
    restore: (err) => {
      for (const item of checked) pendingRemovals.delete(item.id);
      if (state.activeListId === listId) {
        // Nur, was nicht schon wieder da ist - sonst stuende es zweimal.
        const vorhanden = new Set(state.items.map((i) => i.id));
        snapshot.forEach((item) => { if (!vorhanden.has(item.id)) state.items.push(item); });
        state.items.sort((a, b) => a.id - b.id);
        updateItemsList(container);
      }
      updateListCounter(listId, count, count);
      renderTabs(container);
      if (err) reportError(err, container);
      // Nur das Rueckgaengig nimmt auch den Vorrat zurueck - ein gescheitertes
      // Abraeumen laesst die gelungene Uebernahme stehen.
      else onUndo?.();
    },
  });
}

function updateListCounter(listId, totalDelta, checkedDelta) {
  const list = state.lists.find((l) => l.id === listId);
  if (list) {
    list.item_total   = (list.item_total   || 0) + totalDelta;
    list.item_checked = (list.item_checked || 0) + checkedDelta;
  }
}

/**
 * Der Artikel steht jetzt auf einer anderen Liste (#1700): er verlaesst den
 * Bestand der Liste, von der er kam, beide Zaehler in den Reitern folgen, und
 * eine Meldung sagt, wohin er gegangen ist - die Zeile ist ja einfach weg.
 *
 * `fromListId` kommt vom Oeffnen des Dialogs: waehrend er offen war, kann der
 * Zettel gewechselt worden sein, und dann gehoert `state.items` einer anderen
 * Liste. Der Zaehler der Herkunft zieht ab, was die Zeile GEZEIGT hat - eine
 * noch offene Abhak-Absicht ist damit abgegolten, wie beim Loeschen.
 */
function itemMovedAway(container, moved, fromListId) {
  const before = state.items.find((i) => i.id === moved.id);
  const shownChecked = before ? Boolean(checkedOf(before)) : Boolean(moved.is_checked);
  // DIE ABSICHT GEHT MIT DEM ARTIKEL. Sie haengt an der Liste, von der er kam
  // (`intent.listId`), und nur eine Ladeantwort DIESER Liste kann sie erfuellen
  // (`settleIntents`) - dort steht er aber nie wieder. Bliebe sie liegen,
  // ueberlagerte sie den Artikel auf seiner neuen Liste fuer immer: jemand
  // nimmt den Haken zurueck, und dieses Geraet zeigt ihn weiter abgehakt. Ihre
  // Buchung ist mit dem Abzug der ANZEIGE unten abgegolten.
  intents.delete(moved.id);

  updateListCounter(fromListId, -1, shownChecked ? -1 : 0);
  updateListCounter(moved.list_id, 1, moved.is_checked ? 1 : 0);
  if (before && state.activeListId === fromListId) {
    state.items = state.items.filter((i) => i.id !== moved.id);
    updateItemsList(container);
  }
  renderTabs(container);

  const target = state.lists.find((l) => l.id === moved.list_id);
  window.yuvomi.showToast(t('shopping.itemMovedToast', { name: moved.name, list: target?.name ?? '' }), 'info');

  // DIE BUCHUNG OBEN IST EINE ANNAHME, DER SERVER DIE WAHRHEIT. Landet eine
  // Live-Auffrischung zwischen dem Schreiben des Umzugs und seiner Antwort,
  // traegt `state.lists` die Zaehler von NACH dem Umzug schon, und die beiden
  // Abzuege oben zaehlen ihn ein zweites Mal - der Feed laedt danach nicht
  // mehr nach, er hat die Aenderung ja gesehen. Die Listenantwort enthaelt
  // keine Artikel, an ihr laesst sich also nicht ablesen, ob sie den Umzug
  // schon traegt. Deshalb wird nachgelesen: diese Antwort beginnt nach dem
  // Umzug und ersetzt jede fruehere (`loadLists`).
  return refreshListCounters(container);
}

/**
 * Die Zaehler der Reiter vom Server nachlesen, still: scheitert es, bleibt der
 * letzte Stand stehen (dieselbe Regel wie `refreshFromFeed`).
 */
async function refreshListCounters(container) {
  const previous = state.lists;
  await loadLists();
  if (state.listsError) {
    state.listsError = null;
    state.lists = previous;
    return;
  }
  renderTabs(container);
}

function openMealPlanImport(container) {
  if (!state.activeListId) return;
  // Zweite Linie hinter dem Menue (Regel 2 in utils/module-access.js).
  if (!mayImportMealPlan(state.activeListId)) return;
  const today = todayKey();
  const defaultTo = addLocalDays(today, 6);

  openModal({
    title: t('shopping.importMealsTitle'),
    size: 'sm',
    content: `
      <form id="shopping-import-meals-form" class="shopping-import-meals-form" novalidate autocomplete="off">
        <div class="form-group">
          <label class="form-label" for="shopping-import-from">${t('calendar.fromLabel')}</label>
          <yuvomi-datepicker type="date" id="shopping-import-from" value="${esc(today)}"></yuvomi-datepicker>
        </div>
        <div class="form-group">
          <label class="form-label" for="shopping-import-to">${t('calendar.toLabel')}</label>
          <yuvomi-datepicker type="date" id="shopping-import-to" value="${esc(defaultTo)}"></yuvomi-datepicker>
        </div>
        <p class="form-hint" id="shopping-import-preview" role="status" aria-live="polite"></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="shopping-import-cancel">${t('common.cancel')}</button>
          <!-- IMMER BEDIENBAR (R24, Dialogregel „primary-disabled"): bis R24 startete
               der Knopf gesperrt und wartete auf die Vorschau (Critique 2026-07-30,
               P2). Die Vorschau darueber sagt schon, was passiert; steht im Zeitraum
               nichts, sagt das Absenden es an derselben Zeile, statt dass ein
               grauer Knopf schweigt. -->
          <button type="submit" class="btn btn--primary" id="shopping-import-submit">${t('common.apply')}</button>
        </div>
      </form>`,
    onSave: (panel) => {
      const form = panel.querySelector('#shopping-import-meals-form');
      const cancelBtn = panel.querySelector('#shopping-import-cancel');
      cancelBtn?.addEventListener('click', () => closeModal());

      // Vorschau vor dem Import (Audit A1-22): dieselbe Route rechnet mit
      // preview:true nur, statt zu schreiben - der Dialog sagt, was passiert.
      const previewEl = panel.querySelector('#shopping-import-preview');
      async function updatePreview() {
        const from = panel.querySelector('#shopping-import-from')?.value || '';
        const to = panel.querySelector('#shopping-import-to')?.value || '';
        if (!from || !to || !previewEl) return;
        // Die Rechte koennen sich aendern, waehrend der Dialog offen steht; die
        // Vorschau verlangt serverseitig dieselben zwei wie der Import (#1290).
        if (!mayImportMealPlan(state.activeListId)) return;
        try {
          const data = await api.post(`/shopping/${state.activeListId}/import-meal-plan`, { from, to, preview: true });
          const transferred = Number(data.data?.transferred) || 0;
          const added = Number(data.data?.added) || 0;
          const skipped = Number(data.data?.skipped) || 0;
          const meals = Number(data.data?.meals) || 0;
          // Zwei Zahlachsen, eine Pluralmechanik: t() dekliniert nur über
          // `count`. Die Mahlzeiten-Angabe kommt deshalb als eigener, selbst
          // pluralisierter Teilstring herein (Audit A2-21: "aus 1 Mahlzeiten").
          //
          // Gezaehlt wird, was NEU auf die Liste kommt (R23, D2) - vorher die
          // Zahl der Quellzutaten, die zusammengefasste und schon vorhandene
          // mitzaehlte. Was schon darauf steht, sagt ein zweiter Satz.
          const parts = [];
          if (added) {
            parts.push(t('shopping.importMealsPreview', {
              count: added,
              mealsText: t('shopping.importMealsPreviewMeals', { count: meals }),
            }));
          }
          if (skipped) parts.push(t(added ? 'shopping.importMealsPreviewSkipped' : 'kitchen.transferAllPresent', { count: skipped }));
          previewEl.textContent = transferred ? parts.join(' ') : t('shopping.importMealsEmpty');
        } catch (err) {
          // Ein Zeitraum mit mehr Zutaten, als ein Rueckgaengig fasst (#2810,
          // Folge 5b): die Vorschau sagt es, bevor der Import es ablehnt.
          previewEl.textContent = /** @type {any} */ (err)?.data?.reason === 'kitchen_transfer_too_large' ? errorSentence(err) : '';
        }
      }
      updatePreview();
      panel.querySelector('#shopping-import-from')?.addEventListener('change', updatePreview);
      panel.querySelector('#shopping-import-to')?.addEventListener('change', updatePreview);
      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const from = panel.querySelector('#shopping-import-from')?.value || '';
        const to = panel.querySelector('#shopping-import-to')?.value || '';
        if (!from || !to) return;
        if (!mayImportMealPlan(state.activeListId)) return;
        const modalContext = captureModalContext();
        try {
          const listId = state.activeListId;
          const data = await api.post(`/shopping/${listId}/import-meal-plan`, { from, to });
          if (!data.data?.transferred) {
            // Die Antwort steht dort, wo die Vorschau sie schon sagte.
            if (previewEl) previewEl.textContent = t('shopping.importMealsEmpty');
            return;
          }
          if (!data.data.added) {
            closeModal({ force: true, context: modalContext });
            window.yuvomi.showToast(t('kitchen.transferAllPresent'), 'info');
            return;
          }
          await reloadAfterSave(() => Promise.all([loadLists(), loadItems(state.activeListId)]));
          renderTabs(container);
          renderListContent(container);
          wireListContentEvents(container);
          // force: siehe openItemDetails - ein geänderter Zeitraum ist nach dem
          // Import nichts, was noch zu verwerfen wäre.
          closeModal({ force: true, context: modalContext });
          // Derselbe Satz und dasselbe Rueckgaengig wie an Karte und Rezept
          // (R23, D2). Bis dahin stand hier ein Toast ohne Ruecknahme, der die
          // Quellzutaten zaehlte und den Listennamen als leeren Platzhalter
          // trug ("3 Zutaten auf  übernommen.").
          const listName = state.lists.find((l) => l.id === listId)?.name ?? '';
          announceTransfer({
            message: transferMessage('meals.transferSuccess', {
              added: Number(data.data.added) || 0, skipped: Number(data.data.skipped) || 0, list: listName,
            }),
            addedIds: data.data.added_ids ?? [],
            ingredientIds: data.data.ingredient_ids ?? [],
            onUndone: async () => {
              if (state.activeListId !== listId) return;
              await Promise.all([loadLists(), loadItems(listId)]);
              renderTabs(container);
              renderListContent(container);
              wireListContentEvents(container);
            },
          });
        } catch (err) {
          reportError(err, container);
        }
      });
    },
  });
}

// --------------------------------------------------------
// API-Aktionen
// --------------------------------------------------------

async function loadLists() {
  // In der Ladeordnung, weil die Schwebe der Loeschungen wissen muss, ob diese
  // Antwort vor oder nach einem DELETE begonnen hat (siehe `pendingRemovals`).
  const startedAt = beginLoad();
  try {
    const data   = await api.get('/shopping');
    // EINE AELTERE ANTWORT ERSETZT KEINE JUENGERE. Zwei Listenantworten koennen
    // sich ueberholen (eine Live-Auffrischung und das Nachladen nach einem
    // Umzug, #1700): die frueher begonnene hat den Server frueher gelesen und
    // truege die Zaehler von vor dem Umzug nach - und sie blieben, weil die
    // Quittung den Feed schon vorgerueckt hat. Dieselbe Regel wie
    // `_appliedLoad` bei den Artikeln.
    if (startedAt < _appliedListsLoad) return;
    _appliedListsLoad = startedAt;
    state.lists  = data.data ?? [];
    // Der Zaehler im Reiter zeigt, was die Zeilen zeigen: ein Artikel im
    // Undo-Fenster ist fuer den Server noch da, fuer die Anzeige nicht mehr
    // (`pendingRemovals`) - sonst zaehlte die Auffrischung ihn wieder mit, und
    // das Zuruecknehmen buchte ihn ein zweites Mal dazu. Dasselbe fuer eine
    // Antwort, die vor dem DELETE losging: der Server zaehlte ihn da noch.
    for (const entry of pendingRemovals.values()) {
      if (removalHides(entry, startedAt)) updateListCounter(entry.listId, -1, entry.checked ? -1 : 0);
    }
    state.listsError = null;
  } catch (err) {
    // Auch eine GESCHEITERTE aeltere Antwort ersetzt keine juengere: ihr
    // Fehler sagt nichts mehr ueber den Stand, den die Seite schon zeigt.
    if (startedAt < _appliedListsLoad) return;
    // Und sie ist selbst die juengste: eine noch aeltere Antwort, die erst
    // danach eintrifft, traegt einen Stand von davor und kommt nicht mehr zum Zug.
    _appliedListsLoad = startedAt;
    console.error('[Shopping] loadLists Fehler:', err);
    state.lists = [];
    // Fehler statt Toast: der Toast verging, während darunter „Keine Listen ·
    // [Neue Liste erstellen]" stehen blieb - bei 31 vorhandenen Artikeln
    // (Critique P0, 2026-07-30).
    state.listsError = err;
  } finally {
    endLoad(startedAt);
  }
}

async function loadCategories({ keepOnError = false } = {}) {
  try {
    const data       = await api.get('/shopping/categories');
    state.categories = data.data ?? [];
  } catch {
    // `keepOnError`: ein stilles Nachladen behaelt den letzten Stand, statt
    // aus einem Netzfehler "es gibt keine" zu machen (`reloadAfterGone`).
    if (!keepOnError) state.categories = [];
  }
}

/* Laeden und Waehrung fuer das Preisfeld (#1003).
 *
 * Beide Ausfaelle sind still und harmlos: ohne Laeden bleibt die Auswahl leer
 * (der Preis laesst sich trotzdem eintragen), ohne Waehrung gilt EUR. Ein
 * Einkaufszettel, der wegen eines Nebenfeldes gar nicht aufgeht, waere der
 * schlechtere Tausch. */
//
// NEBENEINANDER, NICHT NACHEINANDER (Critique R22, D22): die Waehrung wartete
// auf die Laeden, obwohl sie nichts von ihnen braucht - eine ganze Runde mehr
// vor den Artikeln (400 ms Latenz: Artikel erst nach 2,1 s).
async function loadStores({ keepOnError = false } = {}) {
  const [stores, prefs] = await Promise.allSettled([api.get('/shopping/stores'), api.get('/preferences')]);
  if (stores.status === 'fulfilled') state.stores = stores.value.data ?? [];
  else if (!keepOnError) state.stores = [];
  if (prefs.status === 'fulfilled') state.currency = prefs.value.data?.currency ?? 'EUR';
}

/**
 * DIE ARTIKEL LAUFEN MIT DER LISTE LOS, WENN IHRE ID SCHON BEKANNT IST
 * (Critique R22, D22). Der Aufbau wartete auf `/shopping`, um die erste Liste
 * zu kennen, und fragte erst dann nach ihren Artikeln - eine Runde mehr als
 * die Aufgaben. Bekannt ist die Id aus `?list=`, aus dem letzten Besuch in
 * dieser Sitzung oder, nach einem Neuladen, aus dem Merker des Geraets
 * (`firstListStorageKey`). Die Anfrage beginnt in der Ladeordnung wie jede
 * andere (`beginLoad`); `loadItems` nimmt sie, wenn die Liste die gewaehlte
 * ist, sonst laeuft sie ins Leere und schliesst nur ihre Nummer ab
 * (`dropItemsPrefetch`). Die Wahl der Liste selbst aendert sich nicht.
 */
const FIRST_LIST_VERSION = 1;

function firstListStorageKey(userId) {
  return `yuvomi:shopping:firstList:v${FIRST_LIST_VERSION}:${userId ?? 'anon'}`;
}

function rememberedFirstList(userId) {
  try {
    return parseInt(localStorage.getItem(firstListStorageKey(userId)), 10) || null;
  } catch {
    return null;
  }
}

function rememberFirstList(userId, listId) {
  try {
    if (listId) localStorage.setItem(firstListStorageKey(userId), String(listId));
    else localStorage.removeItem(firstListStorageKey(userId));
  } catch { /* Privatmodus: dann eben eine Runde mehr */ }
}

function prefetchItems(listId) {
  if (!listId) return null;
  const startedAt = beginLoad();
  const response = api.getWithSource(`/shopping/${listId}/items`);
  // Wer sie nie abholt, soll keine unbehandelte Ablehnung hinterlassen.
  response.catch(() => {});
  return { listId, startedAt, response };
}

function dropItemsPrefetch(prefetched) {
  if (!prefetched) return;
  const done = () => endLoad(prefetched.startedAt);
  prefetched.response.then(done, done);
}

async function loadItems(listId, { prefetched = null } = {}) {
  const own = prefetched?.listId === listId ? prefetched : null;
  const startedAt = own ? own.startedAt : beginLoad();
  // try/finally um den ganzen Rundlauf: die Ladeordnung schliesst ihn ab, ob
  // er angewandt, verworfen oder gescheitert ist (siehe `endLoad`).
  try {
    // `getWithSource`, weil dieser Pfad in der Offline-Whitelist des Service
    // Workers steht (`API_CACHE_WHITELIST` in sw.js): faellt das Netz aus, kommt
    // die zuletzt gecachte Antwort mit Status 200 zurueck, und die ist von einer
    // frischen sonst nicht zu unterscheiden.
    const { data, fromCache } = await (own ? own.response : api.getWithSource(`/shopping/${listId}/items`));
    // Ein Rundlauf kann von einem Listenwechsel ueberholt werden. Alle sechs
    // Aufrufer laden die GERADE aktive Liste - `switchList` setzt
    // `state.activeListId` sogar vor dem Warten -, die Antworten kommen aber in
    // beliebiger Reihenfolge zurueck. Wer nicht mehr die aktive Liste ist, darf
    // den globalen Stand nicht mehr anfassen: sonst stuenden die Artikel der
    // alten Liste unter dem neuen Reiter, und die naechste Bearbeitung traefe
    // die falschen. Das Fenster ist seit #1066 breiter geworden, weil die
    // Auffrischung des Kategorie-Managers laeuft, waehrend die Seite wieder
    // bedienbar ist.
    if (state.activeListId !== listId) return;
    // Wer aelter ist als das, was schon steht, fasst den Stand nicht mehr an.
    // Die Wache darueber deckt das nicht ab: dieselbe Liste, zwei Rundlaeufe.
    // Nur eine netzfrische Antwort setzt die Marke - bei wackligem Netz scheitert
    // die spaeter begonnene Anfrage oft zuerst und wird aus dem Cache bedient.
    if (startedAt < (_appliedLoad.get(listId) ?? 0)) return;
    // EINE GECACHTE ANTWORT ERSETZT KEINEN FRISCHEREN STAND. Sie ist beliebig
    // alt; steht fuer diese Liste schon etwas Netzfrisches, waere sie ein
    // Rueckschritt - offline gehoert der zuletzt bekannte Stand auf den Schirm,
    // nicht ein aelterer. Nur wenn noch gar nichts geladen wurde, ist sie das
    // Beste, was es gibt.
    // ... aber nur, wenn `state.items` diese Liste ueberhaupt zeigt. Gehoert der
    // Bestand einer anderen, ist die gecachte Antwort das Beste, was es gibt -
    // und allemal besser als die Artikel der falschen Liste.
    if (fromCache && _appliedLoad.has(listId) && _itemsListId === listId) return;
    if (!fromCache) _appliedLoad.set(listId, startedAt);

    // `state.items` traegt NUR den Serverstand - die Absichten liegen daneben und
    // ueberlagern beim Zeichnen. Deshalb wird hier nichts aufgetragen; es faellt
    // nur, was die Antwort erfuellt hat.
    // EIN BESTAETIGTER ARTIKEL WIRD VON EINER AELTEREN ANTWORT NICHT
    // ZURUECKGEDREHT. Die Antwort selbst bleibt gueltig - ihre uebrigen Artikel,
    // die Liste und die Kategorien werden gebraucht -, nur der eine Wert, von
    // dem wir sicher wissen, dass er juenger ist, bleibt stehen.
    const vorherige = new Map(state.items.map((i) => [i.id, i]));
    // EIN LOKAL GELOESCHTER ARTIKEL KOMMT NICHT ZURUECK, solange sein Undo-Fenster
    // laeuft: der Server hat ihn noch, die Anzeige nicht mehr (`pendingRemovals`).
    // Nur so ist der Bestand nach einer Auffrischung "Serverstand ohne die
    // schwebenden Loeschungen" - und die Quittung des spaeteren DELETE stimmt.
    // Und auch nicht aus einer Antwort, die VOR dem DELETE losging und erst
    // danach eintrifft: sie hat den Server gelesen, als er den Artikel noch hatte.
    const frisch = (data.data ?? []).filter((i) => {
      const entry = pendingRemovals.get(i.id);
      return !entry || !removalHides(entry, startedAt);
    });
    for (const item of frisch) {
      const bestaetigt = settledAt.get(item.id);
      if (bestaetigt != null && bestaetigt >= startedAt) {
        const alt = vorherige.get(item.id);
        if (alt) item.is_checked = alt.is_checked;
      }
    }
    state.items = frisch;
    _itemsListId = listId;
    settleIntents(state.items, listId, { fromCache, startedAt });
    state.activeList = data.list ?? null;
    // Dem Feed sagen, welchen Stand die Seite jetzt haelt: die Antwort traegt
    // die Laufnummer, zu der ihre Artikel gehoeren. Auch eine gecachte - sie
    // IST der Stand, den die Seite zeigt, und liegt er unter der Laufnummer,
    // ist das Nachladen bei der naechsten Abfrage genau richtig.
    _liveFeed?.hold(listId, data.version);
    // Kategorien aus API-Antwort übernehmen wenn vorhanden (immer aktuell)
    if (data.categories?.length) state.categories = data.categories;
  } finally {
    endLoad(startedAt);
  }
}

async function switchList(listId, container) {
  // Die Pille gehoert zur Teilmenge EINER Liste (dieselbe Regel wie beim
  // Seitenwechsel in router.js) - eine laufende Frist der alten Liste darf die
  // neue nicht treffen (#1039).
  resetPillMachine();
  clearBulkPill();
  // Die Pause gehoert den Zeilen der alten Liste (#1816).
  resetPlacementHold();
  // Eine andere Liste verteilt ihre Spalten neu (Spaltenumbruch, freezeLanes).
  laneBreak = { listId: null, key: null };
  state.activeListId = listId;
  state.collapsedCategories = loadCollapsedCategories(state.currentUserId, listId);
  state.tickedOpen = loadTickedOpen(state.currentUserId, listId);
  renderTabs(container);
  // Lade-Feedback beim Listenwechsel: dimmt den alten Inhalt (CSS), meldet
  // Screenreadern „busy" — bis renderListContent den neuen Inhalt setzt.
  container.querySelector('#list-content')?.setAttribute('aria-busy', 'true');
  try {
    await loadItems(listId);
    state.itemsError = null;
  } catch (err) {
    console.error('[Shopping] loadItems Fehler:', err);
    clearItems();
    state.activeList = state.lists.find((l) => l.id === listId) ?? null;
    state.itemsError = err;
  }
  renderListContent(container);
  wireListContentEvents(container);
}

// --------------------------------------------------------
// Live-Aktualisierung
// --------------------------------------------------------

/**
 * Takt der Laufnummern-Abfrage (GET /shopping/versions), solange der Tab
 * sichtbar ist. Zehn Sekunden sind der Tausch zwischen "es hat sich
 * aktualisiert" neben jemandem im Laden und einem Server, der von jedem
 * offenen Zettel eine kleine Anfrage je Takt bekommt - und einem Haushalt
 * hinter EINER Adresse, der sich den Limiter (300/min) teilt.
 */
const LIVE_POLL_MS = 10_000;

/** Controller der laufenden Live-Verdrahtung: faellt mit dem Router-Signal und beim naechsten render(). */
let _liveController = null;
/** Der laufende Feed - fuer die Quittung eigener Schreibvorgaenge. */
let _liveFeed = null;
/** Das Router-Signal des letzten Aufbaus - der Retry-Knopf reicht es an sein render() weiter. */
let _routeSignal = null;

/**
 * Die Quittung eines eigenen Schreibvorgangs an den Feed reichen.
 *
 * Die Artikel-Routen antworten mit `list_change: { list_id, before, after }`.
 * Ist `before` der Stand, den der Feed zuletzt gesehen hat, ist alles bis
 * `after` das eigene Werk, und die naechste Abfrage laedt die Liste nicht
 * umsonst nach - das waeren sonst zwei Anfragen je Tab und Haken, auch fuer
 * den Tab, der den Haken gesetzt hat.
 */
function acknowledgeOwnChange(response) {
  _liveFeed?.acknowledge(response?.list_change);
}

/**
 * Was ein frischer Stand an der Zeilen-Ansicht aendert.
 *
 * Zwei Faelle, und sie sind mit Absicht verschieden gross. Hat sich nur der
 * Abgehakt-Zustand bewegt - der haeufige Fall, zwei Leute im selben Laden -,
 * wird die Zeile umgefaerbt und als Knoten umgestellt, wie beim eigenen
 * Antippen: kein Neuaufbau, keine Einblend-Animation, die Scroll-Position
 * bleibt (#276). Abgehaktes zieht in den Abschnitt am Listenende (#1816) -
 * sofort, solange hier niemand tippt, sonst mit der laufenden Pause
 * (`placeOrHold`), nicht unter dem Finger weg. Ist ein Artikel dazugekommen, verschwunden,
 * umbenannt oder umsortiert, wird die Liste neu gebaut; das ist der Fall, den
 * die Animation meint. Umsortiert heisst: sein `sort_order` hat sich bewegt -
 * die Reihenfolge der ANTWORT allein nicht, denn die aendert sich schon mit
 * einem Haken (Abgehaktes sortiert der Server ans Ende), und ein Haken darf
 * keinen Neuaufbau kosten. Das Ziehen eines anderen bewegt `sort_order`; das
 * Abhaken laesst es stehen.
 *
 * Verglichen wird der SERVERSTAND vor und nach dem Laden, nicht das DOM: die
 * Seite haelt beides ohnehin deckungsgleich, und `updateItemRow` zeichnet die
 * Ueberlagerung mit der eigenen Absicht selbst (`checkedOf`).
 */
function liveRefreshPlan(previous, fresh) {
  const shape = (i) => JSON.stringify([
    i.id, i.category, i.name, i.quantity ?? '', i.notes ? 1 : 0, i.url ? 1 : 0,
    i.price_cents ?? '', i.store_id ?? '', i.tags ?? [], i.sort_order ?? '',
  ]);
  const before = previous.map(shape).sort();
  const after  = fresh.map(shape).sort();
  if (before.length !== after.length || before.some((s, idx) => s !== after[idx])) {
    return { rebuild: true, changed: [] };
  }
  const checkedBefore = new Map(previous.map((i) => [i.id, i.is_checked]));
  return {
    rebuild: false,
    changed: fresh.filter((i) => checkedBefore.get(i.id) !== i.is_checked),
  };
}

/**
 * Eine Liste nachladen, weil der Feed sie gemeldet hat.
 *
 * Still bei Fehlern, wie der stille Refresh des Dashboards: der Zettel zeigt
 * weiter den letzten bekannten Stand, und die naechste Meldung versucht es
 * wieder. Nur die AKTIVE Liste laedt ihre Artikel; fuer jede andere reicht die
 * Listenzeile mit ihrem Zaehler, und `switchList` laedt ohnehin frisch.
 *
 * Die eigene Bearbeitung ueberlebt das Nachladen: `loadItems` traegt nur den
 * Serverstand ein, die Absicht liegt daneben und faellt erst, wenn die Antwort
 * sie traegt (`settleIntents`). Deshalb darf der Feed auch die eigene
 * Aenderung melden - die Antwort darauf ist genau die, die die Absicht erfuellt.
 */
async function refreshFromFeed(container, listId, signal) {
  if (state.listsError) return;
  // Ohne aktive Liste (Leerzustand) gibt es keine Artikel nachzuladen - das
  // Nachladen nach "gibt es nicht mehr" kommt auch von dort.
  const active        = listId != null && listId === state.activeListId;
  const previous      = state.items;
  const previousLists = state.lists;
  // BEIDE Antworten abwarten, nicht nur bis zur ersten Ablehnung. `loadLists`
  // faengt selbst und vermerkt in `state.listsError`; brach `Promise.all` mit
  // dem Scheitern von `loadItems` ab, waehrend `loadLists` noch unterwegs war,
  // stand der Merker beim Lesen unten noch auf null und wurde DANACH gesetzt -
  // und blieb: die Wache oben wies ab da jede Meldung ab, ohne Fehlerbild,
  // mit leeren Reitern, bis zum naechsten Seitenaufbau.
  const [, items] = await Promise.allSettled([loadLists(), active ? loadItems(listId) : null]);
  const itemsFailed = items.status === 'rejected';
  if (itemsFailed) console.warn('[Shopping] Live-Aktualisierung fehlgeschlagen:', items.reason);
  // loadLists() faengt selbst und vermerkt den Fehler fuer den Seitenaufbau,
  // wo er ein Fehlerbild mit Wiederholung ergibt. Fuer eine STILLE
  // Auffrischung ist derselbe Vermerk das Gegenteil von still: leere Reiter
  // und ein Merker, der jede weitere Meldung abwiese. Also zurueck auf den
  // letzten Stand, und die naechste Meldung versucht es wieder.
  const listsFailed = Boolean(state.listsError);
  if (listsFailed) {
    state.listsError = null;
    state.lists = previousLists;
  }
  if (signal.aborted) return;
  // Was `loadItems` in `state.items` eingetragen hat, kommt auf den Schirm -
  // auch wenn die Listenzeile daneben gescheitert ist. Kehrte die Auffrischung
  // hier um, hielte die Seite einen Stand, den sie nie gezeichnet hat; die
  // naechste Meldung vergleicht Serverstand mit Serverstand (`liveRefreshPlan`),
  // faende nichts Neues, und die Zeile erschiene nie.
  //
  // Die aktive Liste ist weg - jemand anderes hat sie geloescht. Der Zettel
  // wechselt auf die erste verbliebene oder zeigt den Leerzustand, statt eine
  // Liste zu zeigen, die es nicht mehr gibt. Das kann nur eine frische
  // Listenantwort sagen, nicht der zurueckgeholte Stand.
  if (!listsFailed && state.activeListId != null && !state.lists.some((l) => l.id === state.activeListId)) {
    if (state.lists.length) {
      await switchList(state.lists[0].id, container);
      return;
    }
    state.activeListId = null;
    state.activeList = null;
    clearItems();
    renderTabs(container);
    renderListContent(container);
    return;
  }
  renderTabs(container);
  // Inzwischen umgeschaltet: switchList zeichnet die neue Liste selbst.
  if (!active || state.activeListId !== listId) return;
  // Gescheitert heisst: `state.items` ist unangetastet, es gibt nichts zu zeichnen.
  if (itemsFailed) return;
  if (state.itemsError) {
    // Der Fehlerzustand von vorhin ist ueberholt - die Antwort ist da.
    state.itemsError = null;
    updateItemsList(container);
    return;
  }
  const plan = liveRefreshPlan(previous, state.items);
  if (plan.rebuild) {
    updateItemsList(container);
    return;
  }
  for (const item of plan.changed) {
    updateItemRow(container, item);
    // Fremdes Abhaken zieht die Zeile sofort um - solange hier niemand
    // tippt. Laeuft eine eigene Pause, wartet es mit ihr: eine Zeile, die
    // jemand anderes bewegt, verschiebt die Liste genauso unter dem Finger.
    placeOrHold(container, item.id);
  }
  if (plan.changed.length) updateCheckedActions(container);
}

/**
 * Die Live-Aktualisierung eines Seitenaufbaus verdrahten. Alles haengt am
 * Signal DIESES Aufbaus (#976-Muster): der naechste Aufbau bricht den vorigen
 * ab, und das Router-Signal reisst beide beim Verlassen der Seite mit.
 *
 * Der Feed fragt die Laufnummern im Takt ab, solange der Tab sichtbar ist,
 * und sofort, wenn er sichtbar wird oder den Fokus bekommt - das ist der
 * Moment, in dem jemand aufs Telefon schaut und den aktuellen Stand erwartet.
 *
 * Meldungen laufen durch EINE Warteschlange: zwei Listen in einer Antwort
 * ergeben ein Nachladen nach dem anderen, nicht zwei, die sich ueberholen.
 */
function wireLiveUpdates(container, routeSignal) {
  _liveController?.abort();
  const controller = createPageController(routeSignal);
  _liveController = controller;
  const { signal } = controller;
  if (signal.aborted) return;

  const queue = new Set();
  let draining = false;
  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (queue.size && !signal.aborted) {
        const [listId] = queue;
        queue.delete(listId);
        await refreshFromFeed(container, listId, signal);
      }
    } finally {
      draining = false;
    }
  };
  const request = (listId) => {
    if (signal.aborted || listId == null) return;
    queue.add(listId);
    drain();
  };

  const feed = startLiveFeed({
    fetchVersions: async () => (await api.get('/shopping/versions')).data ?? [],
    onChange: request,
    signal,
    intervalMs: LIVE_POLL_MS,
  });
  _liveFeed = feed;
  signal.addEventListener('abort', () => { if (_liveFeed === feed) _liveFeed = null; });

  // Die erste Abfrage setzt die Marken; sie laeuft neben dem Laden der Seite.
  feed.poll();
  const wake = () => { if (!document.hidden) feed.poll(); };
  document.addEventListener('visibilitychange', wake, { signal });
  window.addEventListener('focus', wake, { signal });
}

// --------------------------------------------------------
// Fehler melden - und nachladen, wenn das Ziel verschwunden ist (#1909)
// --------------------------------------------------------

/**
 * DER EINE WEG, AUF DEM DIESE SEITE EINEN FEHLER MELDET.
 *
 * Der Toast sagt den Satz der App (`errorSentence`). Nennt der Server als
 * Grund, dass es das Ziel der Handlung nicht mehr gibt (`isGone`: Liste,
 * Artikel, Laden, Kategorie), war der Stand der Seite veraltet - jemand anderes
 * im Haushalt hat es geloescht. Dann holt die Seite den frischen Stand selbst
 * (`reloadAfterGone`); der Satz raet nicht mehr zum Neuladen, weil es nichts
 * mehr zu tun gibt. Der Toast bleibt: er sagt, WARUM etwas verschwunden ist.
 *
 * Erkannt wird am `reason`, nie am Text und nie am blanken Status 404.
 *
 * EINE AUSNAHME, und sie kommt hier gar nicht an: wer einen Artikel oder eine
 * Liste LOESCHT, die es nicht mehr gibt, hat sein Ziel erreicht
 * (`isAlreadyDeleted` in `deleteItemUndoable` und im Zweig `delete-list`) -
 * kein Toast, nur das stille Nachladen. Laden und Kategorie loescht der
 * Verwalter; er wertet denselben Fall als Erfolg (`alreadyDeletedReason`).
 *
 * @param {unknown} err
 * @param {Element} container
 * @param {string} [fallbackKey] - der allgemeine Satz dieser Stelle
 * @param {Record<string, unknown>} [params] - Werte fuer diesen Satz
 */
function reportError(err, container, fallbackKey, params) {
  window.yuvomi.showToast(errorSentence(err, fallbackKey, params), 'danger');
  if (isGone(err)) reloadAfterGone(container);
}

/** Laeuft gerade ein Nachladen, und wurde waehrenddessen ein weiteres erbeten? */
let _goneReloadRunning = null;
let _goneReloadWanted = false;
/** Der offene Bearbeiten-Dialog eines Artikels: { id, panel, context } - oder nichts. */
let _itemDialog = null;
const NEVER_ABORTED = Object.freeze({ aborted: false });

/**
 * Listen, Laeden, Kategorien und die Artikel der aktiven Liste neu holen und
 * zeichnen, weil der Server gemeldet hat, dass etwas nicht mehr da ist.
 *
 * - EIN Lauf zur Zeit. Ein zweiter Fehler waehrenddessen bestellt genau einen
 *   weiteren Lauf danach (sein Ding kann nach dem Lesen des ersten verschwunden
 *   sein), nie einen parallelen.
 * - KEINE SCHLEIFE: das Nachladen meldet seine eigenen Fehler nirgends, also
 *   kann es sich nicht selbst wieder ausloesen. Scheitert es, bleibt der
 *   letzte Stand stehen - wie bei der Live-Auffrischung.
 * - Die eigene Bearbeitung ueberlebt: es ist derselbe Weg wie die
 *   Live-Auffrischung (`refreshFromFeed`), mit Ladeordnung, Absichten und
 *   schwebenden Loeschungen. Auch der Fall "die aktive Liste ist weg" wird
 *   dort entschieden: erste verbliebene Liste oder Leerzustand.
 */
function reloadAfterGone(container) {
  _goneReloadWanted = true;
  if (_goneReloadRunning) return _goneReloadRunning;
  const run = (async () => {
    try {
      while (_goneReloadWanted) {
        _goneReloadWanted = false;
        await reloadAfterGoneOnce(container);
      }
    } catch (err) {
      console.warn('[Shopping] Nachladen nach "gibt es nicht mehr" fehlgeschlagen:', err);
    } finally {
      _goneReloadRunning = null;
      _goneReloadWanted = false;
    }
  })();
  _goneReloadRunning = run;
  return run;
}

async function reloadAfterGoneOnce(container) {
  const signal = _liveController?.signal ?? NEVER_ABORTED;
  const listBefore = state.activeListId;
  // Der Dialog, der offen war, als das Nachladen begann: nur ihn darf es am
  // Ende schliessen, nicht einen, den der Nutzer waehrenddessen geoeffnet hat
  // (#1997).
  const modalContext = captureModalContext();
  await Promise.all([
    loadCategories({ keepOnError: true }),
    loadStores({ keepOnError: true }),
  ]);
  await refreshFromFeed(container, listBefore, signal);
  if (signal.aborted || container?.isConnected === false) return;
  // Was die Seite zur AUSWAHL anbietet, kommt aus demselben Stand: die
  // Kategorie im Eingabefeld und die Felder eines offenen Dialogs. Getipptes
  // bleibt stehen - nur die Auswahl wird ersetzt, nicht das Formular.
  refreshQuickAddChoices(container);
  // EIN DIALOG ZU ETWAS, DAS ES NICHT MEHR GIBT, GEHT ZU. Die aktive Liste ist
  // weg: jeder Dialog dieser Seite meinte sie. Oder der Artikel, den der
  // Bearbeiten-Dialog zeigt, ist weg: Speichern kann nie mehr gelingen, und der
  // Toast hat gesagt, warum. In jedem anderen Fall (Laden, Kategorie oder
  // Zielliste verschwunden) bleibt der Dialog mit den Eingaben offen und
  // bekommt die frische Auswahl.
  const dialog = _itemDialog;
  const listGone = listBefore != null && state.activeListId !== listBefore;
  const itemGone = Boolean(dialog) && _itemsListId === state.activeListId
    && !state.items.some((i) => i.id === dialog.id);
  if (listGone || itemGone) {
    _itemDialog = null;
    await closeModal({ force: true, context: itemGone ? dialog.context : modalContext });
  } else if (dialog) {
    refreshItemDialogChoices(dialog.panel);
  }
}

/**
 * Die Optionen einer Auswahl ersetzen und die Wahl behalten, wenn es sie noch
 * gibt. Sonst gilt `fallback`, sonst die erste Option.
 */
function setOptions(el, options, fallback) {
  if (!el?.replaceChildren) return;
  const keep = el.value;
  el.replaceChildren(...options.map(({ value, label }) => {
    const option = document.createElement('option');
    option.value = String(value);
    if (label != null) option.textContent = label;
    return option;
  }));
  const has = (v) => v != null && options.some((o) => String(o.value) === String(v));
  if (has(keep)) el.value = keep;
  else if (has(fallback)) el.value = String(fallback);
}

const categoryOptions = () => state.categories.map((c) => ({ value: c.name, label: categoryLabel(c.name) }));

function refreshQuickAddChoices(container) {
  const select = container?.querySelector?.('#item-cat-select');
  if (!select) return;
  const before = select.value;
  setOptions(select, categoryOptions(), DEFAULT_CATEGORY_NAME);
  // Die gewaehlte Kategorie gibt es nicht mehr: das Feld steht wieder auf dem
  // Standard, und das ist keine Wahl von Hand mehr.
  if (select.value !== before) quickAddCategoryChosen = false;
}

function refreshItemDialogChoices(panel) {
  if (!panel?.querySelector) return;
  setOptions(panel.querySelector('#item-details-cat'), categoryOptions());
  setOptions(
    panel.querySelector('#item-details-list'),
    state.lists.map((l) => ({ value: l.id, label: l.name })),
    state.activeListId,
  );
  setOptions(
    panel.querySelector('#item-details-store-options'),
    state.stores.map((st) => ({ value: st.name })),
  );
}

// --------------------------------------------------------
// Event-Verdrahtung
// --------------------------------------------------------

function wireTabBar(container) {
  container.querySelector('#list-tabs-bar')?.addEventListener('click', async (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;

    if (target.dataset.action === 'switch-list') {
      await switchList(Number(target.dataset.id), container);
    }

    // Derselbe Riegel wie im Inhalt: nur die Positivliste kommt durch.
    if (readOnlyBlocks(target.dataset.action)) return;

    if (target.dataset.action === 'new-list') {
      const name = await promptModal(t('shopping.newListPrompt'));
      if (!name) return;
      try {
        const data = await api.post('/shopping', { name });
        state.lists.push({ ...data.data, item_total: 0, item_checked: 0 });
        await switchList(data.data.id, container);
        refocusAfterRender();
      } catch (err) {
        reportError(err, container);
      }
    }
  });
}

function wireListContentEvents(container) {
  // Delegations-Wurzel ist der Modul-Root, nicht #list-content: die Aktionen der
  // Liste (rename-list, import-meals, manage-categories, delete-list) stehen im
  // Überlaufmenü der Chip-Leiste und liegen damit außerhalb des Inhalts.
  // .shopping-page ist der nächste gemeinsame Vorfahre und wird - genau wie
  // #list-content vorher - pro render() genau einmal erzeugt, womit die
  // Einmal-Bindung unten weiter gilt.
  const root = container.querySelector('.shopping-page');
  if (!root) return;

  // Die Klick-Delegation nur EINMAL anhängen. renderListContent ersetzt lediglich
  // die Kinder (replaceChildren), nicht das Element selbst - würde der Listener
  // bei jedem switchList/rename erneut gebunden, feuerte ein Toggle-Klick
  // mehrfach und höbe sich auf (Issue #398).
  // Positionierung und Schließen der Überlaufmenüs. Idempotent, hängt an
  // derselben stabilen Wurzel wie die Klick-Delegation.
  installPopoverMenus(root);

  if (root.dataset.eventsWired) return;
  root.dataset.eventsWired = 'true';

  root.addEventListener('click', async (e) => {
    // ---- Kategorie auf-/zuklappen (#1039) ----
    // Eigener, frueher Zweig statt eines weiteren [data-action]-Falls: die
    // uebrigen Aktionen loesen serverseitige Aenderungen aus, dieser hier
    // toggelt nur lokal sichtbares DOM - kein `await`, kein try/catch noetig.
    const catToggle = e.target.closest('[data-category-toggle]');
    if (catToggle) {
      toggleCategoryCollapse(catToggle);
      return;
    }
    // ---- Abschnitt „Abgehakt" auf-/zuklappen (#1816): ebenso nur lokal, und
    // deshalb auch bei `read` offen.
    const tickedToggle = e.target.closest('[data-ticked-toggle]');
    if (tickedToggle) {
      toggleTickedSection(tickedToggle);
      return;
    }

    const target = e.target.closest('[data-action]');
    if (!target) {
      // Der Zeilenklick hakt ab - bei `read` gibt es nichts abzuhaken.
      if (readOnly()) return;
      if (shouldIgnoreShoppingRowToggle(e.target)) return;
      const row = e.target.closest('.shopping-item');
      if (!row) return;
      const toggle = row.querySelector('[data-action="toggle-item"]');
      if (!toggle) return;
      await toggleShoppingItem(Number(row.dataset.itemId), Number(toggle.dataset.checked), container);
      return;
    }
    const action = target.dataset.action;

    // Der eine Riegel fuer alle Aktionen darunter (siehe READ_SAFE_ACTIONS):
    // das Markup nimmt die Affordanz, diese Zeile den Effekt eines Knotens,
    // der trotzdem stehen geblieben ist.
    if (readOnlyBlocks(action)) return;

    // ---- Artikel abhaken ----
    if (action === 'toggle-item') {
      const id      = Number(target.dataset.id);
      const checked = Number(target.dataset.checked);
      await toggleShoppingItem(id, checked, container);
    }

    // ---- Artikel-Details (URL/Notiz) bearbeiten ----
    if (action === 'item-details') {
      openItemDetails(Number(target.dataset.id), container);
    }

    // ---- Artikel löschen (mit Undo, 5s Fenster) ----
    if (action === 'delete-item') {
      deleteItemUndoable(Number(target.dataset.id), container);
    }

    // ---- Kategorien verwalten ----
    if (action === 'manage-categories') {
      openCategoryManager(container);
    }

    // ---- Laeden verwalten (#1003) ----
    if (action === 'manage-stores') {
      openStoreManager(container);
    }

    // ---- Sortiermodus am Finger (R23, D13) ----
    if (action === 'sort-mode') {
      sortingMode = !sortingMode;
      container.querySelector('.shopping-page')?.classList.toggle('is-sorting', sortingMode);
      renderTabs(container);
    }

    if (action === 'import-meals') {
      openMealPlanImport(container);
    }

    // ---- Abgehakt-Gruppe des Werkzeugmenues (R16): dieselben Handler wie
    // die Sammel-Pille. Die Rueckfrage vor dem Sammel-Loeschen bleibt
    // (Critique 2026-08-13, P0) - hier als Dialog, weil ein Menue keine
    // zweite Stufe in sich traegt.
    if (action === 'checked-to-pantry') {
      if (pantryTransferOffered()) await openPantryTransfer(container);
    }

    if (action === 'clear-checked') {
      const count = state.items.filter((i) => checkedOf(i)).length;
      if (!count) return;
      // Ohne `danger`: das Loeschen ist fuenf Sekunden lang ruecknehmbar,
      // der Dialog droht also mit nichts Unwiederbringlichem.
      const confirmed = await confirmModal(
        t('shopping.clearCheckedConfirm', { count }),
        { confirmLabel: t('common.delete') },
      );
      if (confirmed) clearCheckedUndoable(container);
    }

    if (action === 'send-list') {
      await openSendListDialog(container);
    }

    // ---- Liste duplizieren (#1103) ----
    if (action === 'duplicate-list') {
      await openDuplicateListDialog(container);
    }

    // ---- Liste umbenennen ----
    if (action === 'rename-list') {
      const newName = await promptModal(t('shopping.renameListPrompt'), state.activeList?.name ?? '');
      if (!newName || newName === state.activeList?.name) return;
      try {
        const data = await api.put(`/shopping/${state.activeListId}`, { name: newName });
        const idx  = state.lists.findIndex((l) => l.id === state.activeListId);
        if (idx >= 0) state.lists[idx].name = data.data.name;
        state.activeList = data.data;
        renderTabs(container);
        renderListContent(container);
        wireListContentEvents(container);
        refocusAfterRender();
      } catch (err) {
        reportError(err, container);
      }
    }

    // ---- Liste löschen ----
    //
    // Der Sicherheitsgradient war invertiert (Critique 2026-07-30, P2): ein
    // einzelner Artikel hatte Undo und keine Rückfrage, die ganze Liste des
    // Haushalts hatte eine Rückfrage und kein Undo - und die Rückfrage nannte nicht
    // einmal, wie viel sie vernichtet („Liste \"Weekly Shop\" und alle Artikel
    // löschen?" - wie viele?).
    //
    // Jetzt BEIDES, und in dieser Reihenfolge: die Rückfrage nennt die Artikelzahl,
    // danach läuft der Commit über dieselbe 5s-Rücknahme wie jede andere Löschung im
    // Modul. Redundant ist das nicht - eine Rückfrage schützt vor dem Fehlgriff, ein
    // Undo vor dem falschen Entschluss, und hier hängen die Artikel eines ganzen
    // Haushalts dran.
    if (action === 'delete-list') {
      const deletedListId = state.activeListId;
      const snapshot = {
        list: state.activeList ? { ...state.activeList } : null,
        listEntry: state.lists.find((l) => l.id === deletedListId),
        items: state.items.map((i) => ({ ...i })),
        index: state.lists.findIndex((l) => l.id === deletedListId),
      };
      // Bei 0 Artikeln eine eigene Fassung: „und 0 Artikel löschen?" ist zwar
      // richtig, liest sich aber wie ein Fehler.
      const confirmed = await confirmModal(
        state.items.length
          ? t('shopping.deleteListConfirm', { name: state.activeList?.name ?? '', count: state.items.length })
          : t('shopping.deleteListConfirmEmpty', { name: state.activeList?.name ?? '' }),
        { danger: true, confirmLabel: t('common.delete'), detail: t('shopping.deleteListConfirmDetail') },
      );
      if (!confirmed) return;

      // Optimistisch aus der Leiste nehmen und auf die Nachbarliste wechseln.
      state.lists = state.lists.filter((l) => l.id !== deletedListId);
      state.activeListId = state.lists[0]?.id ?? null;
      if (state.activeListId) {
        await switchList(state.activeListId, container);
        refocusAfterRender();
      } else {
        clearItems();
        state.activeList = null;
        renderTabs(container);
        renderListContent(container);
        wireListContentEvents(container);
      }

      scheduleUndoableDelete({
        message: t('shopping.deletedListToast'),
        commit: async ({ keepalive }) => {
          let alreadyGone = false;
          try {
            await api.delete(`/shopping/${deletedListId}`, { keepalive });
          } catch (err) {
            // JEMAND ANDERES HAT DIE LISTE SCHON GELOESCHT: das Ziel ist
            // erreicht, also gilt das als Erfolg wie beim Artikel
            // (`isAlreadyDeleted`) - kein Toast, und `restore` holt die Liste
            // nicht fuer einen Augenblick zurueck. Alles andere ist ein Fehler.
            alreadyGone = isAlreadyDeleted(err, 'shopping_list_not_found');
            if (!alreadyGone) throw err;
          }
          // Erst wenn das Loeschen wirklich feststeht (Undo-Fenster verstrichen):
          // ein rueckgaengig gemachtes Loeschen soll den Klapp-Zustand behalten.
          // BEIDE Eintraege der Liste (#1929): der Abschnitt "Abgehakt" merkt
          // sich seit #1816 einen zweiten, und der blieb fuer immer liegen.
          try {
            localStorage.removeItem(collapsedCategoriesStorageKey(state.currentUserId, deletedListId));
            localStorage.removeItem(tickedOpenStorageKey(state.currentUserId, deletedListId));
          } catch { /* Privatmodus/Quota - unschaedlich, die Zeile war ohnehin verwaist */ }
          // Der Stand der Seite war veraltet, also holt sie den frischen -
          // still. Nicht beim Verlassen der Seite (`keepalive`): da zeichnet
          // niemand mehr.
          if (alreadyGone && !keepalive) reloadAfterGone(container);
        },
        restore: async (err) => {
          // Der Server hat nichts gelöscht (der Commit war aufgeschoben) - die Liste
          // muss also nur zurück in den State und an ihren alten Platz in der Leiste.
          if (snapshot.listEntry) {
            state.lists.splice(Math.max(0, snapshot.index), 0, snapshot.listEntry);
          }
          state.activeListId = deletedListId;
          state.activeList = snapshot.list;
          state.items = snapshot.items;
          renderTabs(container);
          renderListContent(container);
          wireListContentEvents(container);
          if (err) reportError(err, container, 'common.unknownError');
        },
      });
    }
  });
}

// Hier stand `wireRenameKeydown`: eine Bindung, die „Enter" auf dem Listen-Titel
// in einen Klick übersetzte. Sie war nötig, weil der Titel ein `<span
// role="button" tabindex="0">` war - ein nachgebauter Knopf, dem der Browser
// keine Tastaturbedienung schenkt. Umbenennen ist jetzt ein echter `<button>` im
// Überlaufmenü und braucht dafür keine Zeile JS.

// --------------------------------------------------------
// Kategorie-Verwaltung (kanonischer Ort, früher in Settings)
// --------------------------------------------------------

/**
 * Öffnet den Kategorie-Manager in einem Modal. Reagiert auf
 * `category-manager-changed`, um den lokalen State und die aktive Liste
 * zu aktualisieren. Schließen navigiert zurück nach /shopping (Query entfernen).
 * @param {Element} container Seiten-Container
 * @param {object}  [opts]
 * @param {boolean} [opts.fromDeepLink] true, wenn via ?manage=categories geöffnet
 */
/**
 * Laeden verwalten (#1003) - derselbe Manager wie fuer die Kategorien.
 *
 * Eine eigene Komponente waere die zweite Bauart fuer dieselbe Sache: eine
 * kurze, benannte Liste anlegen, umbenennen, loeschen. Der Manager kann das
 * bereits und braucht nur einen anderen `basePath`; deshalb hat der Server oben
 * ein PUT bekommen, das die Form spricht, die diese Komponente erwartet.
 *
 * Er haengt im Listenmenue und nicht im Artikel-Dialog: das geteilte Modal
 * kennt kein Stacking, ein Manager ueber dem Formular raeumte es weg. Angelegt
 * wird ein Laden deshalb beim Speichern des Artikels (siehe Combobox oben),
 * umbenannt und geloescht hier.
 * @param {Element} container Seiten-Container
 */
function openStoreManager(container) {
  if (readOnly()) return;
  // Die Arbeit haengt am Ereignis, nicht am Schliessen: `confirmOverModal`
  // raeumt beim Loeschen das Modal darunter gleich mit ab, das
  // `category-manager-changed` kommt also erst DANACH. Ein in onClose
  // ausgewerteter Merker stuende hier auf false, und `state.stores` boete
  // weiter einen Laden an, den es nicht mehr gibt - die naechste Speicherung
  // liefe in die 400-Antwort des Servers (gemessen 08.09.).
  const onChanged = async () => {
    await Promise.all([loadStores(), loadItems(state.activeListId)]);
    updateItemsList(container);
  };

  openModal({
    title: t('shopping.manageStores'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      if (!manager) return;
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/shopping/stores',
        titleKey: 'shopping.manageStores',
        hintKey: 'shopping.storesHint',
        // Der Standard liest "Neue Kategorie" - in einem Dialog mit dem Titel
        // "Laeden verwalten" waere das derselbe Bruch wie beim Vorrat.
        addPlaceholderKey: 'shopping.addStore',
        // Frage UND Folgentext: der Standard fragte "Kategorie ... loeschen?"
        // in einem Dialog, der "Laeden verwalten" heisst. Der Fremdschluessel
        // steht ausserdem auf SET NULL, nicht auf einer Ersatzzuordnung wie bei
        // den Kategorien dieses Moduls.
        deleteConfirmKey: 'shopping.storeDeleteConfirm',
        deleteDetailKey: 'shopping.storeDeleteConfirmDetail',
        // Und was danach kommt (#1929): der Toast sagte "Kategorie geloescht",
        // der Loeschknopf hiess "Kategorie Rewe loeschen". Alle vier Texte, die
        // im Verwalter das Ding beim Namen nennen.
        addedKey: 'shopping.storeAdded',
        renamedKey: 'shopping.storeRenamed',
        deletedKey: 'shopping.storeDeleted',
        deleteNamedKey: 'shopping.storeDeleteNamed',
        // Nie der Satz des Servers (#1909): bekannter Fall oder der allgemeine.
        errorFallbackKey: 'common.errorGeneric',
        // Einen Laden loeschen, den jemand anderes schon geloescht hat: erledigt,
        // kein Fehler - wie beim Artikel (`isAlreadyDeleted`).
        alreadyDeletedReason: 'shopping_store_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet: gemessen kommt das
    // Ereignis des Loeschens erst, wenn das Element schon aus dem Dokument ist
    // (confirmOverModal raeumt das Modal darunter mit ab, api.delete laeuft
    // danach weiter). Wer beim Schliessen abmeldet, verpasst genau die
    // Aenderung, die state.stores veralten laesst - und der Artikel-Dialog boete
    // danach einen Laden an, den der Server nicht mehr kennt (400 beim
    // Speichern). Das Element entsteht je Oeffnen neu und wird mit dem Overlay
    // verworfen; der Listener geht mit ihm.
  });
}

async function openCategoryManager(container, { fromDeepLink = false } = {}) {
  // Regel 7: der Aufrufer versteckt den Ausloeser, die Komponente fragt nicht.
  if (readOnly()) return;
  // Kein `await import('/components/modal.js')` mehr: das Modul ist oben schon
  // geladen, und das Warten darauf war nur ein Fenster, in dem der Nutzer einen
  // anderen Dialog oeffnen konnte, den dieser dann verdraengte (#1997).

  // Die geteilte Komponente (Audit F-15) dispatcht ohne Detail — der lokale
  // State wird nach jeder Mutation frisch vom Server geladen.
  //
  // Und wie beim Laden-Manager oben haengt die Auffrischung am Ereignis, nicht
  // am Schliessen: beim Loeschen raeumt `confirmOverModal` das Modal darunter
  // ab, bevor `api.delete` laeuft. Ein in onClose ausgewerteter `changed`-Merker
  // stuende genau dann auf false, und die sichtbare Liste behielte ihre
  // Gruppierung nach einer Kategorie, die es nicht mehr gibt.
  //
  // Und es reichen NICHT die Kategorien allein. Anders als Aufgaben, Kontakte
  // und Budget, die ueber einen stabilen `key` zeigen, steht die Kategorie im
  // Einkauf als NAME in `shopping_items.category` - der Server schreibt also in
  // die Artikelzeilen: Umbenennen per `UPDATE shopping_items SET category = ?`,
  // Loeschen weist sie der naechsten Kategorie zu. `loadCategories()` fasst
  // `state.items` nicht an, und `groupItemsByCategory` liest den Namen von dort;
  // die Zeilen landeten sonst unter der alten Ueberschrift am Listenende.
  const onCategoriesChanged = async () => {
    // Die Seite kann unter diesem Handler weggezogen sein. Kommt der Manager
    // aus dem Deep-Link `?manage=categories`, navigiert onClose sofort auf
    // /shopping - und weil diese Seite kein `update()` anbietet, baut der Router
    // sie ganz neu auf (`content.replaceChildren(...)` plus frisches
    // `render()`). Beim Loeschen laeuft dieser Handler erst DANACH: `container`
    // waere ein abgehaengter Knoten, und der neue Aufbau hat ohnehin schon
    // frisch geladen. Dieselbe Regel wie bei der Sammelaktions-Pille (#1039).
    if (!container.isConnected) return;
    await loadCategories();
    const listId = state.activeListId;
    if (listId) {
      try {
        await loadItems(listId);
        // Hat der Nutzer waehrenddessen die Liste gewechselt, gehoert das
        // Rendern `switchList` - `loadItems` hat den Stand oben schon
        // unangetastet gelassen.
        if (state.activeListId !== listId) return;
        state.itemsError = null;
      } catch (err) {
        // Ohne dieses catch bliebe eine unbeobachtete Rejection zurueck:
        // `_notifyChanged()` dispatcht synchron und sieht die Promise dieses
        // Listeners nie. Der Server hat die Artikel dann schon umgeschrieben,
        // und die Liste zeigte stillschweigend den alten Stand weiter - hier
        // stattdessen die Fehlerkarte mit Wiederholung, wie bei `switchList`.
        console.error('[Shopping] loadItems Fehler:', err);
        // Auch der Fehlerfall gehoert der Liste, fuer die geladen wurde: sonst
        // leerte ein Fehler der alten Liste die Artikel der neuen.
        if (state.activeListId !== listId) return;
        state.items      = [];
        state.itemsError = err;
      }
    }
    if (state.activeList) {
      renderListContent(container);
      wireListContentEvents(container);
    }
    refocusAfterRender();
  };

  openModal({
    title: t('shopping.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      if (!manager) return;
      manager.addEventListener('category-manager-changed', onCategoriesChanged);
      manager.configure({
        basePath: '/shopping/categories',
        // Die Reihenfolge als Zahlen (#2810), wie Vorrat und Inventar.
        numericKeys: true,
        labelResolver: (item) => categoryLabel(item.name),
        titleKey: 'shopping.manageCategories',
        hintKey: 'settings.shoppingCategoriesHint',
        // Anders als Budget/Tasks/Kontakte loescht der Einkauf auch belegte
        // Kategorien und schiebt die Artikel auf die naechste Kategorie.
        deleteDetailKey: 'shopping.categoryDeleteConfirmDetail',
        // Nie der Satz des Servers (#1909): bekannter Fall oder der allgemeine.
        errorFallbackKey: 'common.errorGeneric',
        // Eine Kategorie loeschen, die jemand anderes schon geloescht hat: erledigt,
        // kein Fehler - wie beim Artikel (`isAlreadyDeleted`).
        alreadyDeletedReason: 'shopping_category_not_found',
      });
    },
    // onClose traegt nur noch, was wirklich am Schliessen haengt. Kein
    // Listener-Abmelden: das liefe vor dem Loeschen, und das Element entsteht
    // je Oeffnen neu und geht mit dem Overlay.
    onClose: () => {
      // Deep-Link-Query entfernen, wenn der Manager über die URL geöffnet wurde.
      if (fromDeepLink && new URLSearchParams(window.location.search).has('manage')) {
        window.yuvomi?.navigate?.('/shopping');
      }
    },
  });
}

// --------------------------------------------------------
// Haupt-Render
// --------------------------------------------------------

/**
 * Die Daten des Seitenaufbaus: Kategorien, Laeden samt Waehrung und Listen
 * nebeneinander, die Artikel der gewaehlten Liste - und, wenn deren Id schon
 * bekannt ist, ebenfalls gleich mit (`prefetchItems`). Eigene Funktion, damit
 * die Reihenfolge der Anfragen ohne Seitenaufbau pruefbar ist
 * (test:shopping-gone-reload, R22).
 */
async function loadPageData() {
  state.itemsError = null;
  try {
    // loadCategories() und loadLists() fangen selbst; der äußere catch ist das
    // Netz für alles Unerwartete und bildet es auf denselben Fehlerzustand ab,
    // statt die Ausnahme in den globalen Fehlerbildschirm laufen zu lassen.
    const listParam = parseInt(new URLSearchParams(window.location.search).get('list'), 10) || null;
    const prefetched = prefetchItems(listParam ?? state.lists[0]?.id ?? rememberedFirstList(state.currentUserId));
    await Promise.all([loadCategories(), loadStores(), loadLists()]);
    if (!state.listsError) rememberFirstList(state.currentUserId, state.lists[0]?.id);
    if (!state.listsError && state.lists.length) {
      const target = listParam && state.lists.find((l) => l.id === listParam);
      state.activeListId = target ? target.id : state.lists[0].id;
      state.collapsedCategories = loadCollapsedCategories(state.currentUserId, state.activeListId);
      state.tickedOpen = loadTickedOpen(state.currentUserId, state.activeListId);
      if (prefetched?.listId !== state.activeListId) dropItemsPrefetch(prefetched);
      try {
        await loadItems(state.activeListId, { prefetched });
      } catch (err) {
        console.error('[Shopping] loadItems Fehler:', err);
        clearItems();
        state.activeList = state.lists.find((l) => l.id === state.activeListId) ?? null;
        state.itemsError = err;
      }
    } else {
      dropItemsPrefetch(prefetched);
    }
  } catch (err) {
    console.error('[Shopping] Ladefehler:', err);
    state.listsError = err;
  }
}

export async function render(container, { user, signal: routeSignal = null } = {}) {
  state.currentUserId = user?.id ?? null;
  _routeSignal = routeSignal;
  // Beim Verlassen gehen die Zieh-Instanzen mit (R20): SortableJS fuehrt sie in
  // einer eigenen Liste am Dokument und hielte die alte Liste sonst fest.
  routeSignal?.addEventListener('abort', destroyItemSortables, { once: true });
  // Ein Seitenaufbau ist immer ein neuer Batch fuer die Sammelaktions-Pille -
  // eine Frist der vorherigen Seite darf diese hier nicht treffen (#1039).
  resetPillMachine();
  // Ebenso die Pause der wartenden Zeilen (#1816): sie faellt mit dem Aufbau
  // und mit dem Verlassen der Seite.
  resetPlacementHold();
  routeSignal?.addEventListener?.('abort', resetPlacementHold, { once: true });
  // Jeder Seitenaufbau verteilt die Spalten neu (freezeLanes, R23 D13) und
  // beginnt ohne Sortiermodus.
  laneBreak = { listId: null, key: null };
  sortingMode = false;
  // VOR dem Laden: die erste Laufnummern-Abfrage laeuft neben dem Laden der
  // Seite. Die Reihenfolge der beiden Antworten ist damit NICHT entschieden -
  // und muss es nicht sein: die Artikel-Antwort traegt ihre Laufnummer, und
  // `loadItems` gibt sie dem Feed als den Stand, den die Seite haelt
  // (`hold`). Eine Aenderung zwischen den beiden Antworten faellt so nicht
  // durch, egal welche zuerst kam. Eine Meldung, die noch in den Aufbau
  // faellt, laedt hoechstens einmal umsonst; die Ladeordnung (`_loadSeq`)
  // haelt die Antworten auseinander.
  wireLiveUpdates(container, routeSignal);
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="shopping-page page-measure--narrow">
      <div class="list-tabs-bar" id="list-tabs-bar">
        <div class="skeleton skeleton-line skeleton-line--medium" style="height:36px;width:120px;border-radius:var(--radius-full)"></div>
        <div class="skeleton skeleton-line skeleton-line--short"  style="height:36px;width:80px; border-radius:var(--radius-full)"></div>
      </div>
      <div id="list-content" style="flex:1;display:flex;flex-direction:column">
        <div style="padding:var(--space-6)">
          ${[1,2,3].map(() => `
            <div class="skeleton skeleton-line skeleton-line--full" style="height:48px;margin-bottom:var(--space-2);border-radius:var(--radius-sm)"></div>
          `).join('')}
        </div>
      </div>
    </div>
  `);
  // Die Kuechen-Leiste gehoert in den SYNCHRONEN Teil des Aufbaus: das neue
  // Bild der View Transition wird direkt nach ihm aufgenommen (router.js,
  // swap). Kam sie erst nach den Daten, fehlte sie dort - die Leiste blendete
  // beim Wechsel Mahlzeiten -> Einkauf aus und sprang nach dem Laden zurueck,
  // statt zu stehen wie in den drei Geschwister-Tabs (Integration Runde 3).
  const kitchenBar = renderKitchenTabsBar(container, '/shopping');
  setKitchenTabsTrailing(null);
  await loadPageData();

  // Alles ausser der Leiste abraeumen: sie bleibt eingehaengt, damit ihre
  // Kapsel weitergleitet und der waagrechte Scrollstand nicht zurueckspringt.
  [...container.children].forEach((child) => { if (child !== kitchenBar) child.remove(); });
  container.insertAdjacentHTML('beforeend', `
    <div class="shopping-page page-measure--narrow">
      <h1 class="sr-only">${t('nav.shopping')}</h1>
      <!-- Die Listenwahl ist zugleich der Titel der Seite: der aktive Chip nennt
           die Liste, sein Nachbar am hinteren Ende traegt ihre Aktionen. Hier
           stand bis 2026-08-11 zusaetzlich ein page-toolbar-Kopf, der denselben
           Namen ein zweites Mal zeigte (Keine-sichtbare-Titelwiederholung-Regel,
           DESIGN.md) und mobil rund 64px kostete: /shopping lag bei 53 %
           Contentflaeche, waehrend /tasks und /budget nach ihrer Kopf-Diaet bei
           62-63 % standen.
           KEINE BACKTICKS IN DIESEM KOMMENTAR: er steht INNERHALB des
           Template-Literals, ein Backtick-Paar schliesst es und macht aus dem
           Rest ein Tagged Template ("TypeError: toolbar is not a function"). -->
      <!-- Seit der Kopfregel mobil (2026-09-26) wieder ein page-toolbar-Kopf,
           aber OHNE Titel: Zeile 2 des Kuechenkopfs. Kontext sind die
           Listen-Kapseln (sie nennen die Liste), am Ende das Werkzeugmenue
           der Liste; am Desktop dockt der Router davor den Primaerknopf an,
           wie in den drei Geschwister-Tabs. Kein --narrow (Re-Critique
           2026-09-27, D3): der Kopf endet an der Kuechen-Leiste, damit die
           Primaeraktion in allen vier Tabs an derselben Stelle steht. -->
      <div class="page-toolbar page-toolbar--in-group shopping-toolbar">
        <div class="page-toolbar__center">
          <div class="list-tabs-bar" id="list-tabs-bar" role="group" aria-label="${t('shopping.listsLabel')}"></div>
        </div>
        <div class="page-toolbar__actions">
          <div class="shopping-tools" id="shopping-tools"></div>
        </div>
      </div>
      <div id="list-content" style="flex:1;display:flex;flex-direction:column;overflow:hidden"></div>
      ${readOnly() ? '' : `<button class="page-fab" id="fab-new-item" aria-label="${t('shopping.addItemLabel')}" data-dock-label="${t('newLabel.shopping')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`}
    </div>
  `);

  renderTabs(container);
  wireTabBar(container);
  renderListContent(container);
  wireListContentEvents(container);

  findPageFab('fab-new-item')?.addEventListener('click', (e) => {
    if (readOnly()) return;
    const input = container.querySelector('#item-name-input');
    if (!input) {
      // Keine Liste aktiv → neue Liste erstellen
      container.querySelector('[data-action="new-list"]')?.click();
      return;
    }

    // Auf Touch ist das Quick-Add eingeklappt: der FAB schaltet es um, statt nur
    // ein sichtbares Feld zu fokussieren (siehe syncQuickAddDisclosure).
    if (e.currentTarget.getAttribute('aria-expanded') === 'true') {
      syncQuickAddDisclosure(container, false);
      return;
    }
    syncQuickAddDisclosure(container, true);

    // FAB = Erstell-Flow (wie Meals/Recipes): die Quick-Add-Fläche sichtbar
    // aktivieren — Scroll + Fokus + kurzer Puls als „hier entsteht das Neue".
    input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    input.focus();
    input.classList.add('quick-add__input--flash');
    input.addEventListener('animationend', () => input.classList.remove('quick-add__input--flash'), { once: true });
  });

  // Deep-Link: ?highlight=<id> scrollt zum Artikel
  const highlightId = parseInt(new URLSearchParams(window.location.search).get('highlight'), 10) || null;
  if (highlightId) revealHighlightedItem(container, highlightId);

  // Deep-Link: ?manage=categories öffnet den Kategorie-Manager sofort. Bei
  // `read` riegelt `openCategoryManager()` selbst ab - ein zweiter Riegel hier
  // waere von aussen nicht zu unterscheiden und damit von keinem Test belegt.
  if (new URLSearchParams(window.location.search).get('manage') === 'categories') {
    openCategoryManager(container, { fromDeepLink: true });
  }
}

/**
 * Fuehrt einen Suchtreffer (`?highlight=<id>`) ins Bild.
 *
 * Ueber die Zeile, nicht ueber den Abhak-Knopf: bei `read` steht dort ein
 * Zeichen ohne `data-action`, und ein Suchtreffer muss trotzdem ankommen.
 *
 * Steht der Treffer in einem zugeklappten Traeger, bleibt er bei [hidden]
 * unsichtbar, obwohl der Selektor ihn findet - ein globaler Suchtreffer darf
 * nie hinter persistiertem Zustand verschwinden. Der Traeger ist eine
 * Kategorie ODER der Abschnitt "Abgehakt" (#1816): ein abgehakter Treffer
 * steht dort, und der ist im Grundzustand zu.
 *
 * DAS AUFKLAPPEN WIRD HIER NICHT ABGEWARTET, SONDERN BEENDET. Es laeuft als
 * Bewegung von Hoehe 0 an, und `scrollIntoView` rechnet sein Ziel im selben
 * Augenblick aus: die Zeile lag dann am Ende des noch geschlossenen Inhalts,
 * das Rollen endete dort, und der Traeger wuchs danach nach unten aus dem
 * Bild - gemessen bei 390 px: der Treffer lag hinter der Navigationsleiste.
 * Beim Ankommen ueber einen Link sieht dem Aufklappen ohnehin niemand zu.
 */
function revealHighlightedItem(container, id) {
  // Die angesteuerte Zeile muss stehen, auch wenn sie im ersten Aufbau erst
  // spaeter gekommen waere (utils/row-fill.js).
  flushRowFill(container.querySelector?.('#items-list') ?? null);
  const el = container.querySelector(`.shopping-item[data-item-id="${id}"]`);
  if (!el) return;
  const rowsEl = el.closest('.row-carrier');
  if (rowsEl?.hidden) {
    const group = rowsEl.closest('.list-group');
    const toggleBtn = group?.querySelector('[data-category-toggle]');
    const tickedBtn = group?.querySelector('[data-ticked-toggle]');
    if (toggleBtn) toggleCategoryCollapse(toggleBtn);
    else if (tickedBtn) toggleTickedSection(tickedBtn);
    rowsEl.getAnimations?.().forEach((anim) => anim.finish());
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

export const __test = {
  itemPriceCents,
  renderItemDetailsMeta,
  renderShoppingSummary,
  renderShoppingSummaryShell,
  revealHighlightedItem,
  shouldIgnoreShoppingRowToggle,
  // Mengen-Zerlegung fuer den Vorrats-Uebertrag: haengt an der Format-Locale,
  // ist also nur verhaltensgetrieben pruefbar (siehe test-shopping-ux.js).
  parseShoppingQuantity,
  pantryUnitWords,
  pantryTransferPreset,
  // Kategorie-Einklappen (#1039): reine Schluessel-/Speicherfunktionen, ohne
  // DOM. `state` bleibt bewusst ERREICHBAR, nicht ERSETZBAR - Tests lesen und
  // schreiben ihre Felder direkt, wie beim Muster in test-health-meds.js.
  state,
  categoryStorageKey,
  collapsedCategoriesStorageKey,
  loadCollapsedCategories,
  saveCollapsedCategories,
  pruneCollapsedCategories,
  toggleCategoryCollapse,
  // Sammelaktions-Automat (#1039): eine echte, aber knapp bemessene Frist statt
  // eines Uhr-Objekts - dasselbe Muster wie beim Undo-Fenster in
  // test-ux-utils.js (dort ein `duration`-Parameter), hier als Setter, weil
  // die Frist an keiner Aufrufstelle durchgereicht wird.
  updateCheckedActions,
  resetPillMachine,
  getPillPhaseForTest: () => pillPhase,
  setPillInteractingForTest: (value) => { pillInteracting = value; },
  setBulkPillHoldMsForTest: (ms) => { BULK_PILL_HOLD_MS_OVERRIDE = ms; },
  // Abhaken gegen ueberholende Auffrischung: nur als Verhaltenstest pruefbar,
  // weil der Fehler in der REIHENFOLGE zweier Rundlaeufe steckt und nicht im
  // Vorhandensein einer Wache. Beide Wege gehoeren dazu - der Merker wird beim
  // Abhaken gesetzt und beim Laden gelesen.
  toggleShoppingItem,
  listToolsItems,
  loadItems,
  // R22 (D22): die Anfragen des Seitenaufbaus - Waehrung neben den Laeden,
  // Artikel mit der schon bekannten Listen-Id neben den Listen - und die
  // Zeichen der Liste in Sicht-Reihenfolge.
  loadPageData, firstListStorageKey, drawItemIcons, ICON_ROWS_NOW,
  deleteItemUndoable,
  clearCheckedUndoable,
  CHECKED_DELETE_BATCH,
  // Der Dialog rendert ueber den Modal-Stub des Loaders; die Tests greifen
  // sein onSave ab und loesen das Speichern nach einer Auffrischung aus.
  openItemDetails,
  itemMovedAway,
  loadLists,
  // Die schwebenden Loeschungen: geprueft wird, dass eine Auffrischung im
  // Undo-Fenster sie nicht zurueckbringt und das Fenster sie wieder raeumt.
  pendingRemovals,
  // GET /shopping/suggestions liefert seit #1103 Objekte ({name, category,
  // quantity}), keine blossen Namen - ein Nutzer meldete "[object Object]" im
  // Namensfeld, weil diese Uebernahme nie eine eigene Pruefung hatte (nur die
  // Server-Seite der Route war getestet).
  applyAutocompleteSuggestion,
  // #1816: der Abschnitt „Abgehakt" und der Rueckweg ueber den Vorschlag. Die
  // Aufteilung und das Ziel einer Zeile sind reine Logik; den Umzug selbst
  // (ein Knoten wechselt den Traeger) faehrt der Browser, nicht dieser Loader.
  listSections,
  placementOf,
  renderItems,
  loadTickedOpen,
  saveTickedOpen,
  tickedOpenStorageKey,
  toggleTickedSection,
  tickedItemNamed,
  reviveTickedItem,
  holdPlacement,
  placeOrHold,
  heldRows,
  resetPlacementHold,
  settleItemPlacements,
  switchList,
  setItemsListForTest: (listId) => { _itemsListId = listId; },
  wireQuickAdd,
  wireAutocomplete,
  persistItemOrder,
  setSettlePauseMsForTest: (ms) => { SETTLE_PAUSE_MS_OVERRIDE = ms; },
  settlePauseMs,
  // Quick-Add-Kategorie-Rueckfall (#548, Review #1165): als eigene Funktion
  // exportiert, damit der Test das VERHALTEN treibt statt den Quelltext zu
  // durchsuchen - die Textprobe blieb auch gruen, wenn der Zweig tot war.
  resetQuickAddCategory,
  // Die Absichten-Karte und ihre Lesefunktion: die Tests pruefen an ihnen die
  // Trennung selbst - dass `state.items` den Serverstand behaelt und die Zeile
  // die Ueberlagerung zeigt.
  intents,
  checkedOf,
  // Die Ladeordnung ueberlebt sonst von Test zu Test: `_loadSeq` waechst
  // global, und eine Wasserstandsmarke aus einem frueheren Fall verwirft die
  // Auffrischung des naechsten. Aufraeumen gehoert an den ANFANG jedes Falls.
  clearItems,
  loadsInFlightForTest: () => _loadsInFlight.size,
  resetLoadOrderForTest: () => { _appliedLoad.clear(); settledAt.clear(); _loadsInFlight.clear(); _itemsListId = null; _appliedListsLoad = 0; },
  // Live-Aktualisierung: der Plan ist reine Logik (Serverstand vorher/nachher),
  // das Nachladen und die Verdrahtung laufen ueber den api-Stub.
  liveRefreshPlan,
  refreshFromFeed,
  wireLiveUpdates,
  acknowledgeOwnChange,
  getLiveFeedForTest: () => _liveFeed,
  abortLiveUpdatesForTest: () => { _liveController?.abort(); _liveController = null; _liveFeed = null; },
  // #1290: die Uebernahme aus dem Essensplan braucht auch `meals: write` -
  // Menue und Einstieg werden als Programm gefahren (test-kitchen-transfer-ui.js).
  renderTabs,
  openMealPlanImport,
  // #1265 P4: Nur-lesen - Zeile, Leerzustaende, Leseansicht und Riegel werden
  // am echten Markup bzw. als Programm gefahren (test-shopping-readonly-ui.js).
  renderItem,
  renderListContent,
  mountItems,
  updateItemRow,
  updateItemsList,
  itemReadHtml,
  wireListContentEvents,
  wireTabBar,
  openPantryTransfer,
  openSendListDialog,
  openDuplicateListDialog,
  openCategoryManager,
  openStoreManager,
  // #1909: das Nachladen nach "gibt es nicht mehr". Die Tests fahren die
  // echten Aufrufer und warten hier auf den Lauf, den deren catch anstoesst.
  reloadAfterGone,
  goneReloadForTest: () => _goneReloadRunning,
  resetGoneReloadForTest: () => { _goneReloadRunning = null; _goneReloadWanted = false; _itemDialog = null; },
  READ_SAFE_ACTIONS,
  render,
};
