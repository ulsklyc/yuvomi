/**
 * Module state of the calendar page that more than one part reads or writes.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { createCalendarLoadCoordinator } from '/utils/calendar-delete.js';

// --------------------------------------------------------
// State
// --------------------------------------------------------

export const state = {
  view:          'month',
  // Fehlerobjekt des letzten Bereichs-Ladeversuchs, oder null. Nicht `true`:
  // `mountLoadError` liest daraus den Statuscode.
  loadError:     null,
  today:         '',
  cursor:        null,     // aktuell angezeigte Referenz-Datum (YYYY-MM-DD)
  events:        [],
  localCalendars: [],
  localCalendarsError: null,
  tasks:         [],       // Aufgaben mit due_date für Kalender-Anzeige
  scheduleEntries: [],
  scheduleWarnings: [],
  users:         [],
  rangeFrom:     '',
  rangeTo:       '',
  holidays:      [],       // cached entries from holiday_cache
  holidayPrefs:  {},       // subset of /preferences
  weekStart:     1,        // getDay()-Index des Wochenstarts (0=So,1=Mo,6=Sa)
  documentUploadBackend: 'local',
  layerHolidays: true,     // toggle for public holiday layer
  layerSchool:   true,     // toggle for school holiday layer
  layerBirthdays: true,    // toggle for the birthday layer (#778)
  layerSchedule: true,     // computed schedule overlay
  // Anders als holidays/school/schedule/birthdays (Vorgabe AN, Filter nimmt weg):
  // die Waste-Ebene startet bewusst AUS, wie das Dashboard-Widget selbst
  // (DEFAULT_HIDDEN_WIDGETS) - ein bestehender Haushalt bekommt beim Update
  // auf dieses Feature keinen ungefragt vollen Kalender voller Muelltermine.
  layerWaste:    false,    // computed Waste occurrence overlay (#1063 Phase 5) - opt-in
  wasteVisibleTypeIds: new Set(), // per-type visibility nested under the waste layer (#1063 Phase 10); empty = all
  wasteOccurrences: [],
  wasteLoadError: null,    // independent from loadError - a Waste fetch failure never blanks ordinary content
  // AUS ist die Vorgabe, und das ist eine Zusage an den Bestand: die Punkte
  // sind die gemessene Fassung (siehe den Block in calendar.css), und ein
  // Update, das die Monatsansicht jedes Telefons ungefragt umbaut, waere die
  // falsche Art, eine zweite Lesart anzubieten.
  monthTitles: false,      // Monat am Telefon: Titelzeilen statt Punkte
  // Zeitbloecke sind die Vorgabe (R23 D14): eine Schicht ist eine Zeitspanne
  // wie ein Termin; „F · LJ" als Chip war ein Code ohne Legende.
  scheduleDisplay: 'blocks',
  // Woche mobil: Ganztags-Zeile aufgeklappt (renderWeekView). Gilt fuer die
  // Sitzung, damit Blaettern den gewaehlten Zustand behaelt.
  alldayExpanded: false,
  offlineSince:  null,     // Date des letzten Cache-Stands, wenn offline bedient
  defaultDuration: 60,     // Standard-Termindauer (Minuten) aus den Präferenzen
  currentUserId: null,     // eigene User-ID für „Mir zugewiesen"-Filter
  // Der angemeldete Mensch, wie der Router ihn hereingibt. Gehalten fuer die
  // Aufgaben-Leseansicht (#918): an ihm haengt, wem seine eigenen Kommentare
  // gehoeren und wer eine gesperrte Aufgabe umschreiben darf. `currentUserId`
  // allein reichte dafuer nicht - die Rolle steht nicht darin.
  user: null,
  assignedToMe:  false,    // nur Termine/Aufgaben zeigen, die mir zugewiesen sind
  // Gewaehlte Personen als Set von User-IDs; LEER heisst ALLE, nicht KEINE.
  //
  // DIE ACHSE IST DIE PERSON, NICHT DER KALENDER - und das ist eine gemessene
  // Entscheidung, keine Auslegung. Die Critique vom 2026-08-28 verlangte einen
  // „Kalenderfilter mit Legende" nach Apples Muster. Eine FARBLEGENDE ist hier
  // aber nicht konstruierbar: `resolveEventColor()` (utils/event-color.js)
  // beantwortet die Farbe aus DREI Quellen in Rangfolge - eigene Terminfarbe,
  // Farbe der primaeren zugewiesenen Person, Kalenderfarbe. Eine Legende, die
  // „diese Farbe = jener Kalender" behauptet, waere bei jedem Termin falsch,
  // der eine eigene Farbe traegt oder von einer Person erbt - also bei der
  // Mehrheit. Die Person dagegen ist eindeutig: sie steht in
  // `assigned_users`, ihre Farbe gehoert ihr, und in einem FAMILIENplaner ist
  // „wessen Termin ist das" die Frage, die der Filter beantworten soll.
  people:        new Set(),
  hiddenSources: new Map(), // Quellschluessel -> { name, color }, siehe calendarSources()
};

export const calendarLoads = createCalendarLoadCoordinator();

// Eigener Koordinator statt calendarLoads: ein Waste-Fetchfehler darf den
// Ladezustand von Terminen/Aufgaben/Feiertagen/Schichtplan nicht anfassen,
// und umgekehrt - beide teilen sich dieselbe Generation-Logik, aber jede
// Generation zaehlt fuer sich.
export const wasteLoads = createCalendarLoadCoordinator();

/**
 * The module variables of the page that its parts reassign. An ES import is a read-only
 * binding, so a `let` shared between parts lives here as a field; the field keeps the name
 * of the variable it was (calendar.js before the cut), comments included.
 */
export const calState = {
  viewTabs: null, // wireTablist-Controller der View-Umschaltung (Sync aus switchToDayView)
  _container: null,
  // Liste + Detail der Agenda (R10 L5): am Desktop steht rechts der gewaehlte
  // Termin. Nur die Agenda traegt den Baustein - Monat, Woche und Tag sind
  // Flaechen. Je Neuaufbau der Agenda ein neuer Aufbau (renderAgendaView).
  _agendaMd: null,
  // Termin-Suche (#471): datumsunabhängiges Finden über den FTS-Index. Der
  // Suchmodus blendet eine Leiste unter der Toolbar ein und ersetzt den Ansichts-
  // Body durch eine chronologische Trefferliste; Schließen stellt die Ansicht her.
  searchActive:  false,
  searchQuery:   '',
  searchResults: [],
  searchTotal:   0,
  toolbarFitObserver: null,
  // Breite des Verwalten-Knopfs, gemessen, solange er steht: kompakt ist er aus
  // dem Bild, und die Rechnung darf nicht davon abhaengen, in welcher Form der
  // Kopf gerade steht (sonst pendelt sie).
  calendarsBtnWidth: 0,
  // Breite des Ueberlappungs-Status MIT Wort, gemessen, solange es steht - aus
  // demselben Grund: die Rechnung darf nicht an der gezeigten Form haengen.
  statusTextWidth: 0,
  /* DAS LABEL MISST NEU, WENN SEINE BOX SICH AENDERT, NICHT NUR DER KOPF (#1462).
   * Eingeklappt rueckt der Zeitraum in Zeile 1 - die Breite des Kopfs bleibt,
   * die des Labels nicht. Mit dem Ueberlappungszeichen in dieser Zeile hatte es
   * bei 390px 109 statt 158px und kappte „26.10. - 25.11.2026" mit Ellipse,
   * obwohl die kuerzere Fassung ohne Jahr passt (fitPeriodLabel). */
  labelFitObserver: null,
  /**
   * DIE PFEILE STEHEN STILL, AUCH OHNE FESTE LABELBREITE (#1797). Ab 1024px
   * stehen die Pfeile vor dem Titel; was hinter ihm steht („Heute", die
   * Ansichtswahl, die Werkzeuge), rueckte mit jeder Textbreite. Der Titel nimmt
   * deshalb die Breite der laengsten Fassung SEINER Ansicht in diesem Jahr
   * (zwoelf Monate, sieben Wochentage) - gemessen einmal je Ansicht, Sprache und
   * Jahr, nicht bei jedem Schritt.
   */
  periodTitleMeasure: { key: '', px: 0 },
  _monthGridResizeObserver: null,
  _monthFitRaf: 0,
  _neighborTimer: 0,
  // Der Tag, der im Raster den EINEN Tab-Stopp traegt. Er ueberlebt einen
  // Neuaufbau (Monatswechsel per Pfeil, Titel-Schalter), damit der Fokus nach
  // dem Wechsel dort weitermacht, wo er war - und nicht auf dem Cursor, den der
  // Monatsschritt auf „heute oder den 1." setzt.
  _monthFocusDate: null,
  // Eingeklappt (nur die Woche des gewählten Tags) gilt für die Sitzung auf
  // dieser Seite: ein Monatswechsel zeichnet neu und behält den Zustand, ein
  // neuer Seitenaufruf beginnt ausgeklappt (render()).
  _monthCollapsed: false,
  // Eigene Scroll-Folgen (neuer Tag in der Liste, Umklappen) sind keine Geste.
  _monthListQuietUntil: 0,
  _monthSplitQuery: null,
  /**
   * Die beiden Listener der Seite (Kuerzel aus router.js, 640er-Schwelle) haengen
   * sich im ersten render() an und bleiben dann: in jedem render() gebunden
   * verdoppelten sie sich mit jedem Besuch, beim Import gebunden waeren sie der
   * Seiteneffekt, den CONTRIBUTING.md fuer Seiten ausschliesst („no side effects
   * on import"). Beide pruefen selbst, ob die Seite noch steht.
   */
  _pageListenersBound: false,
  /** Der in der Uebersicht gezeigte Monat (`YYYY-MM-01`); `null` folgt dem Cursor. */
  _miniMonth: null,
  /**
   * Termine ab heute fuer „Als Naechstes" - eigener, kurzer Abruf. `error` haelt
   * einen gescheiterten Abruf fest: dann sagt der Abschnitt das und bietet
   * „Erneut versuchen" an, statt „nichts steht an" zu behaupten (Review #2049).
   */
  _upNext: { events: null, loading: null, day: null, error: null },
  _sidebarObserver: null,
  /** Welche Ansicht zuletzt im Koerper stand (renderView) - der Wechsel IN die Agenda fuellt in Happen. */
  _renderedView: null,
  /**
   * Das Blatt eines Termins ueber einer fremden Seite (openEventById), oder
   * null. Gesetzt beim Oeffnen; gelesen wird es nur, solange die Kalenderseite
   * NICHT steht (hostedHere) - steht sie, gilt ihr eigener Weg.
   * @type {null | { onChanged: Function|null, onRemoving: Function|null, ready: Promise<void> }}
   */
  _away: null,
};

/**
 * Functions of a higher part that a lower part calls. The parts form layers without a
 * runtime cycle (dependency-cruiser no-circular); a call that runs against the layers goes
 * through this object, and index.ts installs the functions when it loads, before any part
 * can run.
 */
export const calHooks = {
  /** Draws the body of the current view (views/dispatch.ts); called after loads, filters, search and writes. */
  renderView: null,
  /** Builds the toolbar again (toolbar.ts); called by the sidebar and the filter sheet. */
  renderToolbar: null,
};
