/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import type { TaskHooks, TaskModuleState, TaskPageState } from './types.ts';

// --------------------------------------------------------
// Seiten-State
// --------------------------------------------------------

/**
 * Der Ruhezustand des Statusfilters: die Liste zeigt, was zu tun ist.
 *
 * EINE QUELLE fuer drei Stellen (Critique 2026-10-05, R16): den Startwert des
 * Zustands, den Zaehler am Filterknopf und das Zuruecksetzen im Blatt. Sie
 * liefen auseinander - der Startwert war „Offen", der Zaehler zaehlte ihn als
 * Filter („Filter 1" im Ruhezustand), und „Alle Filter aufheben" fuehrte in
 * einen dritten Zustand mit leerem Status, der auch Erledigtes zeigt.
 *
 * OFFEN + IN BEARBEITUNG (#4163): eine begonnene Aufgabe ist nicht erledigt -
 * „Bis heute faellig" und die Routinen-Ansicht behandeln sie seit jeher als
 * noch zu tun. Der Standard der Liste tat das nicht, und nichts merkte sich
 * eine Wahl von „In Bearbeitung" ueber ein Neuladen hinweg: eine gerade erst
 * begonnene Aufgabe verschwand aus der Liste, bis man den Statusfilter von
 * Hand wieder weitete.
 */
export const DEFAULT_STATUS_FILTER = Object.freeze(['open', 'in_progress']);
export const defaultFilters = () => ({
  status: [...DEFAULT_STATUS_FILTER], priority: [], assigned_to: [], category: [], tags: [],
  creator: /** @type {number|null} */ (null),
});

export const state: TaskPageState = {
  tasks:           [],
  // Das Fehlerobjekt des letzten Ladeversuchs, oder null. Nicht `true`:
  // `mountLoadError` liest daraus den Statuscode.
  loadError:       null,
  // Der angemeldete Nutzer, wie ihn render() bekommt. Gehalten fuer den
  // Wiederholen-Weg des Ladefehlers: aus `currentUserId` allein liesse sich
  // `isAdmin` nicht rekonstruieren, und der Retry haette die Rechte gesenkt.
  user:            null,
  users:           [],
  categories:      [],
  allTags:         [],       // [{ tag, count }] für Filterleiste und Vorschläge (#586)
  syncedLists:     [],       // [{ id, name, account_name }], the reminder lists of the filter sheet (#3800)
  /** Welche Referenzlisten sind gerade NICHT nachweislich frisch?
   *
   *  Zwei Wege dorthin, und beide enden gleich. Erstens der Offline-Cache:
   *  `/tasks` steht in `API_CACHE_WHITELIST` (sw.js), also auch
   *  `/tasks/meta/options`, `/tasks/tags` und `/tasks/categories` - und
   *  `networkFirstApi` antwortet bei Netzfehler mit dem Cache und Status 200.
   *  Zweitens eine fehlgeschlagene Auffrischung, die die alte Liste stehen
   *  laesst (`refreshTags`). In beiden Faellen sind die Listen beliebig alt,
   *  und eine Filterentscheidung darauf ist keine. Siehe `getRecentFilters`.
   *
   *  Deshalb heisst das Feld nicht `metaFromCache`: der Cache ist nur der
   *  haeufigere der beiden Wege.
   *
   *  UND JE LISTE, nicht als ein Flag fuer drei. Die drei Endpunkte sind
   *  getrennte Cache-Eintraege und werden getrennt aufgefrischt: `refreshTags`
   *  holt nur `/tasks/tags`, der Kategorie-Manager nur `/tasks/categories`,
   *  und allein `/tasks/meta/options` bringt alle drei. Als EIN gemeinsames
   *  Flag erklaerte eine netzfrische Tag-Auffrischung die noch gecachten
   *  Kategorien und Mitglieder fuer autoritativ - und das Beschneiden warf
   *  dann ein Chip weg, das es noch gibt. */
  metaStale:       { users: false, categories: false, tags: false, syncedLists: false },
  defaultPoints:   0,        // Haushalt-Standard für neue Aufgaben (#578), 0 = aus
  currentUserId:   null,
  isAdmin:         false,    // darf fremde Kommentare entfernen (#734)
  /** Wer an diesem Wandtablett abhaken darf (#1209) - leer fuer jeden Menschen. */
  displayPeople:   [],
  // `tags` ist eine Liste, keine Auswahl: mehrere Tags engen UND-verknüpft ein,
  // wie jeder andere Filter in dieser Leiste auch (#586).
  // Status, Priorität und Person halten mehrere Werte (#671); innerhalb einer
  // Achse wirken sie ODER, zwischen den Achsen UND. Tags bleiben UND-verknüpft.
  filters:         defaultFilters(),
  groupMode:       'category',   // 'category' | 'due'
  viewMode:        'list',       // 'list' | 'kanban' | 'history' | 'routines' (resolved at render time)
  // Der Verlauf (#791) hat einen eigenen Bestand, weil er etwas anderes zeigt
  // als `tasks`: nicht Aufgaben, sondern Vorgänge. Er wird geblättert statt
  // gefiltert - deshalb ein Cursor und kein Seitenindex.
  history:         { entries: [], hasMore: false, cursor: null, userId: null, loading: null, error: null, days: 30, stats: null, statsError: null },
  showFuture:      false,
  subtasksExpandedByDefault: false,
  showCreator:     false,
  // Persönliche Standard-Erinnerungsliste für neue Aufgaben (#695), leer = nur
  // lokal. Wird beim Öffnen des Dialogs als Vorauswahl gesetzt.
  defaultSyncTarget: '',
  expandedTasks:   new Set(),
  // Eingeklappte Gruppen (#812), als "<modus>:<gruppen-id>" - derselbe Name
  // kann in beiden Gruppierungen vorkommen und meint dort Verschiedenes.
  collapsedGroups: new Set(),
  // Eingeklappte Brett-Spalten (#1250), als Status. Eine EIGENE Ablage neben
  // den Gruppen: die Liste gruppiert nach Kategorie oder Faelligkeit, das Brett
  // nach Status, und ein gemeinsamer Speicher haette den Status "done" der
  // einen Ansicht in der anderen verschwinden lassen.
  collapsedKanbanCols: new Set(),
  // Das offene Filterblatt (Modal-Panel), damit ein Filterwechsel von aussen
  // - Tag an der Karte, geloeschte Kategorie - seine Chips nachzieht. `null`,
  // solange keins offen ist; ein geschlossenes erkennt renderFilters am
  // fehlenden isConnected.
  filterSheet:     null,
  bulkSelectMode:  false,
  selectedTaskIds: new Set(),
  searchQuery:     '',
  // „Bis heute faellig" (Re-Critique 2026-09-27): ein Filter, den die ADRESSE
  // setzt (`?due=today`, der Link „+n weitere heute" der Uebersicht) und das
  // Filterblatt wieder nimmt. Bewusst nicht gemerkt: er gehoert zum Besuch,
  // nicht zum Geraet - wer die Aufgaben spaeter normal oeffnet, sieht alle.
  dueToday:        false,
  // Hat „Bis heute faellig" den Standard-Status selbst geweitet? Nur dann nimmt
  // das Ausschalten die Weitung zurueck - ein bewusst gewaehlter Status bleibt.
  dueTodayWidened: false,
};

/* DIESES MODUL FUEHRT DIE ZAHL NICHT MEHR (#868).
 *
 * Das Badge beantwortet „wie viele Aufgaben im Haushalt sind ueberfaellig".
 * `state.tasks` beantwortet eine andere Frage: es ist die GEFILTERTE Liste
 * dieser Ansicht. Der Standardfilter zeigt nur `open` (schliesst also
 * „In Bearbeitung" aus), das Kanban laesst den Statusfilter ganz weg, und
 * Priorität, Zuweisung und Tags engen zusaetzlich ein. Aus dieser Liste
 * gezaehlt sprang die Zahl beim blossen Wechsel zwischen Liste und Kanban -
 * ohne dass sich an den Daten etwas geaendert haette. Dieselbe Zahl stand
 * ausserdem in zwei ZONEN: der Server rechnet in der Haushaltszone, eine
 * Client-Rechnung im Automatikmodus in der des Browsers.
 *
 * Der Server zaehlt also, und dass sich etwas geaendert hat, meldet nicht
 * dieses Modul, sondern die API-Schicht (`notifyCountedMutation` in api.js) -
 * eine Stelle statt siebzehn Schreibpfaden allein hier. Es gibt deshalb keine
 * `updateOverdueBadge()` mehr; sie hing am RENDERN und feuerte bei jedem
 * Tastenanschlag in der Suche. */

// --------------------------------------------------------
// Swipe-Gesten (Mobil: links = erledigt, rechts = bearbeiten)
// --------------------------------------------------------

export const RECENT_FILTERS_KEY = 'yuvomi:recentTaskFilters';
export const RECENT_FILTERS_MAX = 3;
export const COLLAPSED_GROUPS_KEY = 'yuvomi:taskCollapsedGroups';
export const COLLAPSED_KANBAN_KEY = 'yuvomi:taskCollapsedKanbanCols';
export const SHOW_FUTURE_KEY = 'yuvomi:taskShowFuture';
export const ASSIGNED_TO_ME_KEY = 'yuvomi:taskAssignedToMe';
export const GROUP_MODE_KEY = 'yuvomi-tasks-group';
export const GROUP_MODES = ['category', 'due'];

/** The module state that more than one part reads or writes (the lets of tasks.js). */
export const taskState: TaskModuleState = {

  // --------------------------------------------------------
  // Verknüpfte Dokumente (#503, #733)
  //
  // Das Feld ist seit #733 die geteilte Komponente aus components/document-attach.ts
  // - dieselbe, die Budget, Gemeinsame Ausgaben und Inventar benutzen. Vorher
  // führten die Aufgaben als einziges Modul eine eigene Auswahlliste, und die
  // konnte nur verknüpfen, was schon abgelegt war: eine Datei AN der Aufgabe
  // hochzuladen ging nirgends, obwohl der Baustein dafür seit #583 im Haus liegt.
  //
  // `taskDocuments` ist der Controller des offenen Formulars. commit() lädt
  // wartende Dateien hoch und liefert die vollständige ID-Liste, die
  // handleFormSubmit als Replace-Set an PUT /tasks/:id/documents gibt.
  taskDocuments: null,

  // --------------------------------------------------------
  // Task-Modal (Erstellen / Bearbeiten)
  // --------------------------------------------------------

  // --------------------------------------------------------
  // Tags (#586)
  // Freie Etiketten, gespiegelt aus VTODO CATEGORIES. Bewusst getrennt von der
  // Kategorie: eine Aufgabe liegt in einer Schublade, trägt aber beliebig viele
  // Etiketten.
  // --------------------------------------------------------
  // Working-Set des offenen Bearbeiten-Dialogs, analog zu den verknüpften
  // Dokumenten. Wird beim Öffnen aus der Aufgabe gefüllt und beim Speichern gelesen.
  modalTags: [],

  /**
   * MOBIL IST DAS BRETT EIN BLAETTERN, KEINE LAENGERE LISTE (R9 M2, A3 P2-7).
   *
   * Gemessen 390x844 vorher: die Spalten standen untereinander, „In Bearbeitung"
   * begann bei y=1561 - zwei Bildschirme Wischen bis zur zweiten Spalte. Unter
   * 640px legt tasks.css die Spalten nebeneinander in einen Scroll-Snap-Traeger,
   * eine Spalte je Seite. Die Punkte darueber sagen, wo man ist, und fuehren per
   * Tipp dorthin - der Spaltenkopf nennt Titel und Zahl, die Punkte nur die Lage.
   * Ab 640px sind sie ausgeblendet; dort stehen die Spalten ohnehin nebeneinander.
   *
   * DIE SEITE UEBERLEBT DAS NEUZEICHNEN. renderKanban() baut das Brett nach
   * jedem Spaltenwechsel neu, und ohne den Merker spraenge es danach auf die
   * erste Spalte zurueck - genau dann, wenn man in einer anderen arbeitet.
   */
  kanbanPage: null,
  kanbanPagerObserver: null,

  /**
   * Die Karten des Boards, gezogen ueber den projektweiten Sortable-Wrapper.
   *
   * VORHER STANDEN HIER ZWEI IMPLEMENTIERUNGEN: natives HTML5-DnD fuer die Maus
   * und eine eigene Touch-Simulation mit selbstgebautem Ghost-Element daneben.
   * Die Touch-Haelfte war der Grund fuer #808 - sie hatte eine Schwelle, aber die
   * falsche Sorte: acht Pixel Weg und KEINE Zeit. Wer auf dem Telefon ueber einer
   * Karte scrollte, hatte die acht Pixel nach einem Wimpernschlag zusammen, und
   * `preventDefault()` nahm der Geste danach das Scrollen weg. Die Karte fuhr mit.
   *
   * Der Wrapper macht seit jeher genau die Unterscheidung, die der Melder
   * vorgeschlagen hat: `delay: 120` mit `delayOnTouchOnly` - halten greift,
   * Wischen bleibt Scrollen, und die Maus zieht unveraendert sofort.
   *
   * ZWEI DINGE, DIE DIE UMSTELLUNG MITTRAGEN MUSSTE:
   *
   * 1. Der Drop haengt an mehr als der Geste. Zwischen den Spalten liegt ein
   *    Statuswechsel, und die vierte Spalte ist gar kein Status, sondern die
   *    Ablage (#688). Beides entscheidet unveraendert `runColumnMove` - der eine
   *    Weg, den auch der Weiterschalt-Knopf geht. Hier wird nur noch die Spalte
   *    abgelesen.
   * 2. `sort: false`. Das Board speichert KEINE Reihenfolge innerhalb einer
   *    Spalte, und was es nicht speichert, darf es nicht anbieten: eine
   *    umsortierte Karte bliebe sonst an ihrem neuen Platz liegen, bis
   *    irgendetwas anderes neu zeichnet. Zwischen den Spalten bleibt der Zug
   *    erlaubt - genau das ist `sort: false` mit `group`.
   */
  kanbanSortables: [],

  // --------------------------------------------------------
  // Handordnung innerhalb einer Kategorie
  // --------------------------------------------------------

  taskSortables: [],
  /** Gruppen mit laufender Sicherung: Gruppen-ID -> Lauf (reorder.ts). */
  orderRuns: new Map(),

  /** Zaehler der Handordnungs-Zuege - aeltere fetchTasks()-Antworten zeichnen nicht darueber. */
  orderEpoch: 0,

  /** Zaehler der Ansichtswechsel - nur der juengste zeichnet (setViewMode). */
  viewSwitchSeq: 0,

  // --------------------------------------------------------
  // Haupt-Render
  // --------------------------------------------------------

  // Die Aufgabe, deren Leseansicht mit offener Teilaufgaben-Zeile aufgehen soll
  // (Aktion `add-subtask` der Liste). Einmal gelesen, dann verbraucht - sonst
  // oeffnete jede spaetere Ansicht derselben Aufgabe das Feld mit.
  composeSubtaskFor: null,

  // --------------------------------------------------------
  // Liste + Detail (Breitenregel, DESIGN.md; utils/master-detail.ts)
  //
  // Ab der Schwelle steht rechts neben der Liste das Detail der AUSGEWAEHLTEN
  // Aufgabe - wie in Erinnerungen auf dem Mac. In der Liste und im Verlauf
  // (#1550: neben einem Eintrag steht seine Aufgabe), nicht im Brett: das
  // braucht die ganze Flaeche. Die Wurzel traegt `.app-page--list-detail`
  // deshalb nur dort (syncViewChrome), darunter und im Brett bleibt alles, wie
  // es war. Beide Ansichten zeichnen in dasselbe `#task-list` und teilen sich
  // EINE Instanz des Bausteins (es gibt je Seite hoechstens eine).
  //
  // Die Adresse ist `?open=<id>` und nicht `?id=`: diesen Deep-Link gibt es seit
  // der globalen Suche (shell/router/search-results.ts), und EIN Parameter fuer beide Regime heisst,
  // dass derselbe Link am Handy das Sheet oeffnet und am Desktop die Zeile waehlt.
  // --------------------------------------------------------

  /** Handle des Bausteins, solange die Seite steht; sonst null. */
  taskMd: null,
  /** Das Router-Signal der Seite - der Wiederholen-Weg des Ladefehlers baut damit neu auf. */
  pageSignal: null,
  /** Stand der ausgewaehlten Aufgabe beim letzten Zeichnen des Details. */
  paneTaskSig: null,
  /** Eine Aktion der Spalte (Status, Ablage) hat sie abgemeldet - neu malen. */
  paneRepaintDue: false,
};

/** Calls from a lower part up into a higher one, installed by index.ts. */
export const taskHooks: TaskHooks = {
  archiveTaskIds: null,
  loadTasks: null,
  openTaskSheet: null,
  openTaskView: null,
  render: null,
  renderFilters: null,
  renderTaskList: null,
  updateBulkActionsBar: null,
};
