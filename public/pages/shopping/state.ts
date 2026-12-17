/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import type { ShoppingPageState, ShopModuleState, ShopHooks } from './types.ts';





// --------------------------------------------------------
// State
// --------------------------------------------------------

export const state: ShoppingPageState = {
  lists:         [],
  activeListId:  null,
  items:         [],
  activeList:    null,
  categories:    [],   // { id, name, icon, sort_order }[]
  stores:        [],   // verwaltete Laeden fuer den Preis am Artikel (#1003)
  currency:      'EUR',// Haushaltswaehrung, nur fuer die Preisdarstellung
  shoppingWebhookConfigured: false,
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
  /** Eingeklappte Laden-Gruppen in der Ansicht „Nach Laden" (#2825). */
  collapsedShops: new Set(),
  /** Aktiver Laden-Filter (Geraetezustand je Mitglied und Liste, #2825). */
  shopFilter: 'all',
  /** Gruppierung der AKTIVEN Liste: 'aisle' (Standard) oder 'shop' (#2825). */
  groupMode: 'aisle',
  /** Ist der Abschnitt „Abgehakt" der AKTIVEN Liste aufgeklappt (#1816)?
   *  Gespeichert wie die Kategorien - je Mitglied und Liste -, nur mit dem
   *  umgekehrten Grundzustand: er startet ZU, also wird das Offene gemerkt. */
  tickedOpen: false,
};

// --------------------------------------------------------
// Modul-Zustand: die Variablen, die die Teile neu setzen
// --------------------------------------------------------

/** Die frueheren Modul-`let`s von shopping.js, als Felder EINES Objekts: ein Import ist nur lesbar. */
export const shopState: ShopModuleState = {
  BULK_PILL_HOLD_MS_OVERRIDE: null, // nur fuer Tests, siehe __test unten
  pillTimer: null,
  pillPhase: 'idle', // 'idle' | 'visible' | 'deferred' | 'suppressed'
  pillInteracting: false,
  /** Die Seiten-Wurzel, der der aktuell sichtbare Batch gehoert - siehe unten. */
  pillOwnerContainer: null,
  /** Monotone Folgenummer, damit ein zweites Antippen das erste ueberstimmt. */
  _checkSeq: 0,
  // Siehe die Ladeordnung in sync.ts.
  _loadSeq: 0,
  // Die Nummer der zuletzt ANGEWANDTEN Listenantwort: eine aeltere, die danach
  // eintrifft, ersetzt sie nicht (siehe `loadLists`).
  _appliedListsLoad: 0,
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
  _itemsListId: null,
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
  laneBreak: { listId: null, key: null },
  /** Sortiermodus am Finger (R23, D13, list-row.css): Griffe nur, solange er an ist. */
  sortingMode: false,
  autocompleteTimeout: null,
  /** Letzte Absicht des Quick-Add (offen/zu) - ein Zuklappen, das ein Oeffnen ueberholt hat, raeumt nicht mehr ab. */
  quickAddOpenIntent: false,
  /**
   * Hat jemand die Kategorie im Eingabefeld GEWAEHLT? Das Feld zeigt immer einen
   * Wert - den Standard, oder was ein Vorschlag hineingesetzt hat. Nur eine
   * Wahl von Hand ist eine Aussage ueber den Artikel; sie faellt mit jedem
   * Zuruecksetzen und jeder Uebernahme aus einem Vorschlag.
   */
  quickAddCategoryChosen: false,
  /** A name that stays as it is ("7 Up"): chosen from the suggestions, or split once and typed back. */
  quickAddSettledName: null,
  /** Laufende Sortable-Instanzen, damit ein Neuaufbau der Liste sie abräumt. */
  itemSortables: [],
  SETTLE_PAUSE_MS_OVERRIDE: null, // nur fuer Tests, siehe __test unten
  settleTimer: null,
  settleContainer: null,
  /** Controller der laufenden Live-Verdrahtung: faellt mit dem Router-Signal und beim naechsten render(). */
  _liveController: null,
  /** Der laufende Feed - fuer die Quittung eigener Schreibvorgaenge. */
  _liveFeed: null,
  /** Das Router-Signal des letzten Aufbaus - der Retry-Knopf reicht es an sein render() weiter. */
  _routeSignal: null,
  /** Laeuft gerade ein Nachladen, und wurde waehrenddessen ein weiteres erbeten? */
  _goneReloadRunning: null,
  _goneReloadWanted: false,
  /** Der offene Bearbeiten-Dialog eines Artikels: { id, panel, context } - oder nichts. */
  _itemDialog: null,
};

/** Die Aufrufe eines tieferen Teils nach oben; index.ts setzt sie. */
export const shopHooks: ShopHooks = {
  acknowledgeOwnChange: null,
  deleteItemUndoable: null,
  openPantryTransfer: null,
  refreshItemName: null,
  render: null,
  reportError: null,
  switchList: null,
  toggleShoppingItem: null,
  updateItemsList: null,
  updateListCounter: null,
  wireListContentEvents: null,
};
