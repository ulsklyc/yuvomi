/**
 * Module state of the calendar page that more than one part reads or writes.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import type { wireTablist } from '/utils/tablist.ts';
import type { mountMasterDetail } from '/utils/master-detail.ts';
import { createCalendarLoadCoordinator } from '/utils/calendar-delete.ts';

// --------------------------------------------------------
// Types of the data the page holds (the shapes of the API answers it reads)
// --------------------------------------------------------

/** The view the calendar page shows. */
export type CalendarView = 'month' | 'week' | 'blocks' | 'people' | 'day' | 'agenda';

/** The priorities a task can carry (server: TASK_PRIORITIES). */
export type CalendarTaskPriority = 'urgent' | 'high' | 'medium' | 'low' | 'none';

/** A person on an event or a task, as `assigned_users` carries them (AssignedPerson). */
interface CalendarPerson {
  id: number;
  display_name: string;
  color: string;
  avatar_data: string | null;
}

/** A household member as `/family/members` and `/auth/users` list them. */
export interface CalendarUser {
  id: number;
  display_name: string;
  color?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

/** The signed-in person as the router hands them in (`state.user`). */
export interface CalendarViewer {
  id: number;
  role?: string | null;
  access_scope?: string | null;
}

/** A calendar entry as the API carries it (CalendarEvent); a series comes expanded into occurrences. */
export interface CalendarEvent {
  id: number;
  title: string;
  description?: string | null;
  start_datetime: string;
  end_datetime: string | null;
  all_day: 0 | 1;
  is_marker?: boolean | 0 | 1;
  icon?: string;
  color?: string | null;
  cal_color?: string | null;
  cal_name?: string | null;
  recurrence_rule?: string | null;
  is_recurring_instance?: 0 | 1;
  is_series_start?: 0 | 1;
  /** The bell in the lists (#2687): a reminder of the caller will notify at this entry. Absent where the answer does not know the caller. */
  has_reminder?: boolean;
  series_id?: number | null;
  assigned_to?: number | null;
  assigned_users?: CalendarPerson[];
  created_by?: number;
  provider_status?: string | null;
  external_source?: 'local' | 'google' | 'apple' | 'ics' | 'caldav';
  /** UID at the provider; a changed occurrence of a mirrored series carries `<uid>::<key>`. */
  external_calendar_id?: string | null;
  /** Someone wants it out of iCloud: that waits, or iCloud refused it. Its changes stay here either way. */
  icloud_removal_pending?: boolean;
  icloud_removal_refused?: boolean;
  subscription_id?: number | null;
  /** 0: only the owner of the subscription sees the event, whatever `visibility` says. */
  subscription_shared?: 0 | 1 | null;
  calendar_ref_id?: number | null;
  source_calendar_ref_id?: number | null;
  source_calendar_name?: string | null;
  source_calendar_color?: string | null;
  local_calendar_id?: number | null;
  local_calendar_name?: string | null;
  local_calendar_color?: string | null;
  housekeeping_visit_id?: number | null;
  birthday_name?: string;
  /** The title without the years of this one day (localizeBirthdayEvent); what a form starts from. */
  plain_title?: string;
  named_in_birthday?: boolean;
  /** On an imported occurrence of a birthday (#4030): whom it names. For the person filter, no assignment. */
  birthday_person_ids?: number[];
  target_google_calendar_id?: string | null;
  target_caldav_account_id?: number | null;
  attachment_document_id: number | null;
  attachment_name?: string | null;
  attachment_mime?: string | null;
  attachment_preview_url: string | null;
  attachment_download_url: string | null;
  attachment_data: string | null;
}

/** A task with a due date, as the calendar's day cells read it (`GET /tasks`). */
export interface CalendarTask {
  id: number;
  title: string;
  priority: CalendarTaskPriority;
  status: string;
  due_date: string | null;
  due_time: string | null;
  archived_at?: string | null;
  is_routine?: number | boolean;
  assigned_users?: CalendarPerson[];
}

/** A household calendar of Yuvomi itself (LocalCalendarListItem). */
export interface CalendarLocalCalendar {
  id: number;
  name: string;
  color: string;
  is_default: boolean;
  sort_order: number;
  feed_token: string | null;
  feed_url: string | null;
  event_count: number;
  uploads_to_icloud: boolean;
  /** What a new event in this calendar starts with (#3793). */
  default_assignee_user_ids?: number[];
  default_visibility?: 'all' | 'assignees' | 'private';
}

/** A public or school holiday from the holiday cache (`GET /calendar/holidays`). */
export interface CalendarHoliday {
  id: number;
  type: 'public' | 'school';
  start_date: string;
  end_date: string;
  name: string;
  color: string;
  /** Short codes of the regions with this holiday, sent only when more than one region is configured. */
  regions?: string[];
}

/** A custom field of a shift type; shown in the overlay when `show_in_overlay` is set. */
interface CalendarShiftField {
  id: number;
  name: string;
  show_in_overlay?: boolean | 0 | 1;
}

/** A shift type as a schedule entry carries it (`shift_type`). */
export interface CalendarShiftType {
  id: number;
  name: string;
  short_code: string | null;
  start_time: string | null;
  end_time: string | null;
  color: string | null;
  icon: string | null;
  fields: CalendarShiftField[];
}

/** One day of a shift plan: a shift, a free day, or an extra shift, as `/schedule/entries` returns it. */
export interface CalendarScheduleEntry {
  user_id: number | null;
  date_key: string;
  source: 'pattern' | 'override' | 'extra' | 'plan';
  /** A lesson of a plan: ids, the plan it comes from, its room and teacher. */
  plan_id?: number;
  plan_item_id?: number;
  plan?: { name: string; category: string; kind: string };
  lesson?: { room: string | null; teacher: string | null };
  cancelled?: boolean;
  /** A school day as one entry (lesson-days.ts): its lessons, cancelled ones included. */
  lessons?: CalendarScheduleEntry[];
  shift_type_id: number | null;
  shift_type: CalendarShiftType | null;
  crosses_midnight: boolean;
  is_free: boolean;
  note: string | null;
  reminder_offset_minutes: number | null;
  /** Custom field values by field id, as text. */
  field_values: Record<string, string>;
  pattern_id?: number | null;
  pattern_day_id?: number | null;
  override_id?: number | null;
  extra_id?: number | null;
}

/** A day on which more than one shift pattern matches (the warnings of `/schedule/entries`). */
export interface CalendarScheduleWarning {
  user_id: number;
  date_key: string;
  pattern_ids: number[];
}

/** Where a waste pickup comes from (WasteOccurrenceOrigin). */
interface CalendarWasteOrigin {
  kind: 'schedule' | 'one_off' | 'import';
  schedule_id?: number;
  one_off_id?: number;
  source_id?: number;
  source_name?: string | null;
  original_summary?: string | null;
  original_date?: string | null;
  moved: boolean;
}

/** A waste pickup of one type on one day (WasteOccurrence). */
export interface CalendarWasteOccurrence {
  key: string;
  date_key: string;
  type_id: number;
  type_name: string | null;
  type_icon: string | null;
  type_color: string | null;
  type_sort_order: number;
  moved: boolean;
  coalesced: boolean;
  origins: CalendarWasteOrigin[];
  deep_link: string;
}

/** The household preferences the calendar reads (`/preferences`); every key is optional. */
export interface CalendarPreferences {
  week_start?: string | null;
  calendar_default_duration?: number | null;
  calendar_default_reminders?: Array<number | string> | null;
  calendar_default_assign_me?: boolean | null;
  calendar_default_target?: string | null;
  holiday_show_public?: boolean;
  holiday_show_school?: boolean;
  holiday_public_color?: string | null;
  holiday_school_color?: string | null;
}

/** The state of the calendar page that more than one part shares (`state` below). */
export interface CalendarPageState {
  view: CalendarView;
  /** Error of the last range load; null when it succeeded. */
  loadError: Error | null;
  today: string;
  /** Reference day of the view (YYYY-MM-DD); null before the first render. */
  cursor: string | null;
  events: CalendarEvent[];
  localCalendars: CalendarLocalCalendar[];
  localCalendarsError: Error | null;
  tasks: CalendarTask[];
  scheduleEntries: CalendarScheduleEntry[];
  scheduleWarnings: CalendarScheduleWarning[];
  users: CalendarUser[];
  /** Set by loadUsers(), not in the initial object. */
  userDirectory?: CalendarUser[];
  rangeFrom: string;
  rangeTo: string;
  holidays: CalendarHoliday[];
  holidayPrefs: CalendarPreferences;
  /** getDay() index of the week start: 0 = Sunday, 1 = Monday, 6 = Saturday. */
  weekStart: number;
  documentUploadBackend: string;
  layerHolidays: boolean;
  layerSchool: boolean;
  layerBirthdays: boolean;
  layerSchedule: boolean;
  layerWaste: boolean;
  wasteVisibleTypeIds: Set<number>;
  wasteOccurrences: CalendarWasteOccurrence[];
  /** Kept apart from loadError: a waste failure does not blank the other layers. */
  wasteLoadError: Error | null;
  monthTitles: boolean;
  scheduleDisplay: 'blocks' | 'compact';
  alldayExpanded: boolean;
  /** Time of the last cached state, when served offline. */
  offlineSince: Date | null;
  /** Default event duration in minutes, from the preferences. */
  defaultDuration: number;
  /** Set by applyEventFormPreferences(), not in the initial object. */
  defaultReminders?: number[];
  /** Set by applyEventFormPreferences(), not in the initial object. */
  defaultAssignMe?: boolean;
  /** Set by applyEventFormPreferences(), not in the initial object. */
  defaultSyncTarget?: string;
  currentUserId: number | null;
  user: CalendarViewer | null;
  assignedToMe: boolean;
  /** Selected person ids, plus 'none' for unassigned; an empty set means everyone. */
  people: Set<number | string>;
  /** Source key -> { name, color } of the hidden calendars and subscriptions. */
  hiddenSources: Map<string, { name: string; color: string | null }>;
}

/** The module variables of the calendar page that its parts reassign (`calState` below). */
export interface CalendarPageVars {
  viewTabs: ReturnType<typeof wireTablist> | null;
  _container: HTMLElement | null;
  _agendaMd: ReturnType<typeof mountMasterDetail> | null;
  searchActive: boolean;
  searchQuery: string;
  searchResults: CalendarEvent[];
  searchTotal: number;
  toolbarFitObserver: { target: HTMLElement; observer: ResizeObserver } | null;
  calendarsBtnWidth: number;
  statusTextWidth: number;
  labelFitObserver: { target: HTMLElement; observer: ResizeObserver } | null;
  periodTitleMeasure: { key: string; px: Partial<Record<CalendarView, number>> };
  _monthGridResizeObserver: ResizeObserver | null;
  _blocksResizeObserver: ResizeObserver | null;
  _monthFitRaf: number;
  _neighborTimer: number;
  _monthFocusDate: string | null;
  _monthCollapsed: boolean;
  _monthListQuietUntil: number;
  _monthSplitQuery: MediaQueryList | null;
  _pageListenersBound: boolean;
  _miniMonth: string | null;
  _upNext: { events: CalendarEvent[] | null; loading: Promise<void> | null; day: string | null; error: Error | null };
  _sidebarObserver: ResizeObserver | null;
  _renderedView: CalendarView | null;
  /** Detail sheet of an event opened over another page; see openEventById. */
  _away: { onChanged: ((...args: never[]) => void) | null; onRemoving: ((...args: never[]) => void) | null; ready: Promise<void> } | null;
}

/** Functions of a higher part that a lower part calls (`calHooks` below). */
export interface CalendarHooks {
  renderView: ((options?: { endSearch?: boolean }) => void) | null;
  renderToolbar: (() => void) | null;
  renderSidebar: (() => void) | null;
  syncFilterCount: (() => void) | null;
}

// --------------------------------------------------------
// State
// --------------------------------------------------------

export const state: CalendarPageState = {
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
export const calState: CalendarPageVars = {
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
  periodTitleMeasure: { key: '', px: {} },
  _monthGridResizeObserver: null,
  _blocksResizeObserver: null,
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
   * Die beiden Listener der Seite (Kuerzel aus shell/router/shortcuts.ts, 640er-Schwelle) haengen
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
export const calHooks: CalendarHooks = {
  /**
   * Draws the body of the current view (views/dispatch.ts); called after loads, filters, search and writes.
   * A running search keeps the body unless `endSearch` is set (#4038).
   */
  renderView: null,
  /** Builds the toolbar again (toolbar.ts); called by the sidebar and the filter sheet. */
  renderToolbar: null,
  /** Draws the sidebar again (sidebar.ts); called when a search starts. */
  renderSidebar: null,
  /** The count on the filter button alone (toolbar.ts); called by the sidebar when it comes, goes or is resized during a search. */
  syncFilterCount: null,
};
