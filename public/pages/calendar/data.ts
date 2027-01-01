/**
 * Loading: the range of a view, local calendars, users, preferences.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { setWeekStart } from '/i18n.js';
import { weekStartIndex, addLocalDays } from '/shared/date.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { applyPendingCalendarDeleteOverlay } from '/utils/calendar-delete.ts';
import { calHooks, calState, calendarLoads, state, wasteLoads } from './state.ts';
import type { CalendarEvent, CalendarHoliday, CalendarPreferences, CalendarScheduleEntry, CalendarScheduleWarning, CalendarTask, CalendarWasteOccurrence } from './state.ts';
import { addDays, getRangeForView } from './dates.ts';
import { UP_NEXT_DAYS, scheduleEnabled, wasteEnabled } from './filters-model.ts';
import { filterTasksForCalendar } from './day-items.ts';
import { hasRotationDay, mergeLessonDays } from './lesson-days.ts';
import { scheduleCrossesMidnight } from './overlays.ts';
import { showToast } from '/utils/toast-show.ts';

// --------------------------------------------------------
// API
// --------------------------------------------------------

/** The answers loadRange() collects in one generation; each API answer is an envelope with `data`. */
interface LoadRangeAnswers {
  evRes: { data?: CalendarEvent[] | null };
  taskRes: { data?: CalendarTask[] | null };
  holRes: { data?: CalendarHoliday[] | null };
  scheduleRes: { data?: { entries?: CalendarScheduleEntry[]; warnings?: CalendarScheduleWarning[] } | null };
  offlineSince: Date | null;
}

/**
 * Ladefenster mit einem Tag Rand an beiden Seiten.
 *
 * Extern synchronisierte Termine liegen als UTC in der Datenbank
 * (`2035-03-13T02:00:00Z`), der Serverfilter vergleicht deren UTC-Kalendertag
 * gegen die lokalen Tagesschluessel dieser Ansicht. Westlich von UTC faellt ein
 * Abendtermin dadurch auf den UTC-Folgetag und aus einem Fenster heraus, das
 * genau die angezeigten Tage umfasst: in der Tagesansicht (Fenster = ein Tag)
 * fehlte er komplett, in Woche und Monat nur am Rand (#824).
 *
 * Der Rand deckt jeden realen Zeitzonenversatz (UTC-12..UTC+14) ab. Welche
 * Termine wirklich auf einen Tag gehoeren, entscheidet ohnehin erst
 * buildDayIndex() lokal - dort klammert state.rangeFrom/rangeTo auf das
 * Anzeigefenster, weshalb die Randtage nichts Fremdes einblenden.
 */
export function fetchWindow(from: string, to: string) {
  return { from: addLocalDays(from, -1), to: addLocalDays(to, 1) };
}

/**
 * DIE SCHICHTEN EINES ZEITRAUMS SAMT VORTAG (#3137). Eine Nachtschicht
 * 20:00-04:00 gehoert zum Tag ihres Beginns; ihr Schwanz steht im Raster des
 * Folgetags. Fuer die erste Spalte des Zeitraums liegt dieser Beginn VOR
 * `from` - ohne den Vortag fehlte der Schwanz in der Tagesansicht immer und
 * in der Woche am ersten Tag. Geladen wird darum ab dem Vortag; davon bleibt
 * nur, was ueber Mitternacht reicht, und Ueberlappungs-Warnungen nur im
 * Zeitraum - ein Warnzeichen zeigt nichts vom unsichtbaren Vortag. Die
 * Legende im Filterblatt (`scheduleLegendHtml`) liest dagegen alle Eintraege:
 * Sie nennt die Schichtart einer Vortags-Nachtschicht mit, in Woche und Tag
 * passend zum sichtbaren Schwanz, in Monat, Agenda und Kompaktansicht auch
 * ohne sichtbaren Strich.
 */
function schedulePath(from: string, to: string): string {
  return `/schedule/entries?from=${addDays(from, -1)}&to=${to}`;
}

/** The schedule's answer for a range; the rotations come along only when a day of theirs has to be named. */
export async function fetchSchedule(from: string, to: string) {
  const res = await api.get(schedulePath(from, to)).catch(() => ({ data: { entries: [] } }));
  if (!Array.isArray(res.data?.entries) || !hasRotationDay(res.data.entries)) return res;
  const patterns = await api.get('/schedule/patterns').catch(() => ({ data: [] }));
  return { ...res, data: { ...res.data, patterns: patterns.data ?? [] } };
}

export function scheduleForRange(
  answer: { entries?: CalendarScheduleEntry[]; warnings?: CalendarScheduleWarning[]; patterns?: { id: number; name: string }[] } | null | undefined,
  from: string,
): { entries: CalendarScheduleEntry[]; warnings: CalendarScheduleWarning[] } {
  const entries = Array.isArray(answer?.entries) ? answer.entries : [];
  const warnings = Array.isArray(answer?.warnings) ? answer.warnings : [];
  return {
    // A school day is one entry; what is cancelled outside one does not take place and is not drawn.
    entries: mergeLessonDays(entries.filter((entry) => entry.date_key >= from || scheduleCrossesMidnight(entry)), answer?.patterns),
    warnings: warnings.filter((warning) => warning.date_key >= from),
  };
}

/**
 * Waste-Vorkommen fuer den sichtbaren Bereich, UNABHAENGIG von loadRange().
 *
 * Zwei Grunde fuer den eigenen Weg statt eines fuenften Eintrags im
 * Promise.all von loadRange(): erstens soll ein Ladefehler HIER sichtbar
 * bleiben (state.wasteLoadError), waehrend die anderen drei Nebenquellen
 * (Aufgaben/Feiertage/Schichtplan) ihren Fehler traditionell in eine leere
 * Liste uebersetzen und ihn damit von "keine Eintraege" ununterscheidbar
 * machen. Zweitens: ein abgeschaltetes oder ungelesenes Waste-Modul loest
 * ueberhaupt keinen Request aus (wasteEnabled()), waehrend der Schichtplan-Weg
 * nur die Modul-Abschaltung, nicht die Leserechte prueft - Waste verlangt
 * ausdruecklich beides, "eingeschaltet UND lesbar".
 */
async function loadWasteRange(from: string, to: string) {
  if (!wasteEnabled()) {
    state.wasteOccurrences = [];
    state.wasteLoadError = null;
    return;
  }
  const win = fetchWindow(from, to);
  const selection = { view: state.view, cursor: state.cursor, from, to };
  await wasteLoads.run(
    () => api.get(`/waste/occurrences?from=${win.from}&to=${win.to}`),
    {
      isCurrent: () => {
        const selected = getRangeForView(state.view, state.cursor!);
        return state.view === selection.view
          && state.cursor === selection.cursor
          && selected.from === selection.from
          && selected.to === selection.to;
      },
      apply: (res: { data?: CalendarWasteOccurrence[] | null }) => {
        state.wasteOccurrences = res.data ?? [];
        state.wasteLoadError = null;
      },
      applyError: (err: Error) => {
        console.error('[Calendar] loadWasteRange Fehler:', err);
        state.wasteOccurrences = [];
        state.wasteLoadError = err;
      },
    },
  );
}

/**
 * The visible range again because another device changed it (#2994). Unlike
 * loadRange() a failure changes nothing on screen. False: nothing applied.
 */
export async function reloadRangeQuietly(from: string, to: string, interrupted: () => boolean): Promise<boolean> {
  const win = fetchWindow(from, to);
  const selection = { view: state.view, cursor: state.cursor };
  return calendarLoads.run(
    async () => {
      const [events, taskRes, calendars] = await Promise.all([
        api.getWithSource(`/calendar?from=${win.from}&to=${win.to}`),
        // Without access to the tasks there are none to show; every other failure keeps
        // the ones on screen.
        api.getWithSource('/tasks?include_future=1').catch((err: { status?: number }) => {
          if (err?.status === 403) return { data: { data: [] }, fromCache: false };
          throw err;
        }),
        // An own calendar's name and colour come from this list, not from the event (#3941).
        api.getWithSource('/calendar/calendars').catch((err: { status?: number }) => {
          if (err?.status === 403) return null;
          throw err;
        }),
      ]);
      if (events.fromCache || taskRes.fromCache || calendars?.fromCache) throw new Error('offline copy');
      return { events: events.data, tasks: taskRes.data, calendars: calendars?.data?.data };
    },
    {
      isCurrent: () => state.view === selection.view && state.cursor === selection.cursor && !interrupted(),
      apply: ({ events, tasks, calendars }: { events: LoadRangeAnswers['evRes']; tasks: LoadRangeAnswers['taskRes']; calendars?: typeof state.localCalendars }) => {
        state.loadError = null;
        state.offlineSince = null;
        state.events = (events.data ?? []).map(localizeBirthdayEvent) as CalendarEvent[];
        applyPendingCalendarDeleteOverlay(state, { freshEvents: true });
        state.tasks = filterTasksForCalendar(tasks.data ?? []);
        if (Array.isArray(calendars)) {
          state.localCalendars = calendars;
          state.localCalendarsError = null;
        }
        calState._upNext.day = null;
      },
    },
  );
}

export async function loadRange(from: string, to: string) {
  const win     = fetchWindow(from, to);
  const calPath = `/calendar?from=${win.from}&to=${win.to}`;
  const selection = { view: state.view, cursor: state.cursor, from, to };
  // Parallel, aber ABSICHTLICH nicht Teil desselben Promise.all/Koordinators
  // weiter unten: loadWasteRange() traegt ihren eigenen Fehlerzustand
  // (state.wasteLoadError) und darf events/tasks/holidays/scheduleEntries bei
  // einem Fehlschlag nicht mit in den Fehlerzustand reissen.
  const wastePromise = loadWasteRange(from, to);
  await calendarLoads.run(
    async () => {
      const [evRes, taskRes, holRes, scheduleRes] = await Promise.all([
        api.get(calPath),
        api.get("/tasks?include_future=1").catch((err) => { console.warn("[Calendar] Tasks fetch failed:", err); return { data: [] }; }),
        api.get(`/calendar/holidays?from=${from}&to=${to}`).catch(() => ({ data: [] })),
        scheduleEnabled()
          ? fetchSchedule(from, to)
          : Promise.resolve({ data: { entries: [] } }),
      ]);
      const offlineSince = navigator.onLine ? null : await getCachedAt(calPath);
      return { evRes, taskRes, holRes, scheduleRes, offlineSince };
    },
    {
      isCurrent: () => {
        const selected = getRangeForView(state.view, state.cursor!);
        return state.view === selection.view
          && state.cursor === selection.cursor
          && selected.from === selection.from
          && selected.to === selection.to;
      },
      apply: ({ evRes, taskRes, holRes, scheduleRes, offlineSince }: LoadRangeAnswers) => {
        state.loadError = null;
        state.events = (evRes.data ?? []).map(localizeBirthdayEvent) as CalendarEvent[];
        applyPendingCalendarDeleteOverlay(state, { freshEvents: true });
        state.tasks = filterTasksForCalendar(taskRes.data ?? []);
        state.holidays = holRes.data ?? [];
        const schedule = scheduleForRange(scheduleRes.data, from);
        state.scheduleEntries = schedule.entries;
        state.scheduleWarnings = schedule.warnings;
        state.offlineSince = offlineSince;
        state.rangeFrom = from;
        state.rangeTo   = to;
        // Ein frischer Stand, der die naechsten Wochen beruehrt (Speichern,
        // Loeschen, Heute), gilt auch fuer „Als Naechstes" in der Seitenleiste.
        if (from <= addDays(state.today, UP_NEXT_DAYS) && to >= state.today) calState._upNext.day = null;
      },
      applyError: (err: Error) => {
        console.error('[Calendar] loadRange Fehler:', err);
        // Der Toast allein liess ein leeres Monatsgitter stehen - nicht zu
        // unterscheiden von einem Monat ohne Termine - und in der Agenda den
        // Leerzustand „Keine Termine" samt „Neuer Termin". Dieselbe Verwechslung,
        // die Einkauf und Essensplan 2026-07-30 hatten (Critique P0). `renderView`
        // prueft das Feld jetzt vor allen vier Ansichten.
        state.loadError = err;
        state.events   = [];
        state.tasks    = [];
        state.holidays = [];
        state.scheduleEntries = [];
        state.scheduleWarnings = [];
        state.offlineSince = null;
        state.rangeFrom = from;
        state.rangeTo   = to;
      },
    },
  );
  await wastePromise;
}

export async function loadLocalCalendars() {
  try {
    const res = await api.get('/calendar/calendars');
    state.localCalendars = Array.isArray(res.data) ? res.data : [];
    state.localCalendarsError = null;
  } catch (err) {
    console.warn('[Calendar] Local calendars fetch failed:', err);
    state.localCalendars = [];
    state.localCalendarsError = err as Error;
  }
}

/**
 * Eine Aufgabe aus dem Kalender öffnen (#918).
 *
 * Bis dahin sprang ein Klick auf einen Aufgaben-Chip ins Aufgabenmodul: Der
 * Kalender war weg, der Monat, den man gerade las, auch, und der Weg zurück
 * ging über die Navigation. Für das Abhaken einer Aufgabe, die man auf ihrem
 * Tag stehen sieht, war das der ganze Vorgang.
 *
 * Jetzt öffnet dieselbe Leseansicht, die das Aufgabenmodul öffnet - über den
 * einen Einstieg dort, nicht über eine zweite, kleinere Fassung hier. Das
 * Modul wird dafür nachgeladen und nicht mit importiert: Es zieht das
 * Aufgabenformular mit sich, und dessen Gewicht gehört nicht in den Start des
 * Kalenders.
 *
 * Nach einer Änderung wird der sichtbare Bereich neu geholt statt nur neu
 * gezeichnet: Abhaken, Ablegen und Löschen ändern, WELCHE Aufgaben auf einem
 * Tag stehen, nicht nur wie sie aussehen.
 */
export async function openTaskFromCalendar(taskId: number | string) {
  try {
    const { openTaskById } = await import('/pages/tasks/index.ts');
    await openTaskById(taskId, {
      user: state.user,
      container: calState._container,
      onChanged: async () => {
        await loadRange(state.rangeFrom, state.rangeTo);
        calHooks.renderView!();
      },
    });
  } catch (err) {
    console.error('[Calendar] Aufgabe konnte nicht geöffnet werden:', err);
    showToast(errorSentence(err, 'tasks.loadError'), 'danger');
  }
}

/** Steht die Serie mit dieser Stamm-ID im Zustand, als Stammzeile oder Vorkommen? */
export function includesSeries(events: CalendarEvent[], seriesId: string | number | null | undefined): boolean {
  const id = Number(seriesId);
  return events.some((ev) => Number(ev.series_id ?? ev.id) === id || Number(ev.id) === id);
}

/**
 * Nur die Kalender-Events der aktuell gewählten Ansicht neu laden (ohne Tasks/Feiertage).
 * Für serienweite Bearbeitungen (#532), bei denen sich lediglich die Expansion
 * ändert - vermeidet das Überholen unveränderter Tasks/Feiertage aus loadRange.
 * Die Ansicht wird aus Cursor + View neu berechnet statt aus rangeFrom/rangeTo
 * gelesen: ein Delete-Commit kann genau während eines Navigations-Loads fällig
 * werden, und dann gehört die autoritative Antwort bereits zum neuen Cursor.
 *
 * `fresh` ist nur wahr, wenn eine Netzantwort angekommen UND angewendet ist: ein
 * Fehler, ein Cache-Treffer des Service Workers oder eine von einem neueren Laden
 * ueberholte Antwort lassen den Aufrufer wissen, dass sein Schreibvorgang im
 * Zustand womoeglich fehlt.
 * @returns {Promise<{fresh: boolean}>}
 */
export async function reloadCalendarEventsOnly() {
  let fresh = false;
  let applied = false;
  try {
    const { from, to } = getRangeForView(state.view, state.cursor!);
    const selection = { view: state.view, cursor: state.cursor, from, to };
    const win = fetchWindow(from, to);
    applied = await calendarLoads.run(
      async () => {
        // Die Herkunft gehoert zum Ergebnis: eine Antwort aus dem Offline-Cache
        // des Service Workers ist ein Stand von VOR dem Schreibvorgang, der
        // dieses Neuladen ausgeloest hat.
        const { data, fromCache } = await api.getWithSource(`/calendar?from=${win.from}&to=${win.to}`);
        fresh = !fromCache;
        return data;
      },
      {
        isCurrent: () => {
          const selected = getRangeForView(state.view, state.cursor!);
          return state.view === selection.view
            && state.cursor === selection.cursor
            && selected.from === selection.from
            && selected.to === selection.to;
        },
        apply: (res: { data?: CalendarEvent[] | null }) => {
          state.events = (res.data ?? []).map(localizeBirthdayEvent) as CalendarEvent[];
          applyPendingCalendarDeleteOverlay(state, { freshEvents: true });
        },
      },
    );
  } catch (err) {
    console.error('[Calendar] reloadCalendarEventsOnly Fehler:', err);
    return { fresh: false };
  }
  return { fresh: applied && fresh };
}

/**
 * Reconcile every calendar layer after a delayed destructive commit.
 *
 * A delete changes only events, but this intentionally uses the full range
 * loader: it makes events, range bounds, load/offline state and every rendered
 * layer one authoritative snapshot after the five-second delay. Reusing the
 * event-only loader would leave the next reader tempted to restore the old
 * partial-state race this path exists to close.
 */
export async function reloadCalendarRangeAfterDelete() {
  const { from, to } = getRangeForView(state.view, state.cursor!);
  await loadRange(from, to);
}

/**
 * Liest den x-cached-at-Zeitstempel einer offline bedienten API-Antwort aus dem
 * Service-Worker-API-Cache. Findet den Cache versionsunabhängig per Prefix.
 * @returns {Promise<Date|null>}
 */
async function getCachedAt(path: string): Promise<Date | null> {
  if (typeof caches === 'undefined') return null;
  try {
    const names    = await caches.keys();
    const apiCache = names.find((n) => n.startsWith('yuvomi-api-'));
    if (!apiCache) return null;
    const cache = await caches.open(apiCache);
    const res   = await cache.match(`/api/v1${path}`);
    const ts    = res?.headers.get('x-cached-at');
    const ms    = ts ? Number(ts) : NaN;
    return Number.isFinite(ms) ? new Date(ms) : null;
  } catch {
    return null;
  }
}

/**
 * Auswahl und Personenfilter zeigen Haushaltsmitglieder (#1207). Die Namen
 * bestehender Dienstplan-Eintraege kommen aus dem Kontenverzeichnis: auch
 * Hauspersonal kann einen Plan haben, und sein Eintrag soll einen Namen tragen.
 */
export async function loadUsers() {
  const [members, directory] = await Promise.all([
    api.get('/family/members').then((res) => res.data ?? []).catch(() => []),
    api.get('/auth/users').then((res) => res.data ?? []).catch(() => []),
  ]);
  state.users = members;
  state.userDirectory = directory;
}

/**
 * Was das Terminformular aus den Praeferenzen liest: Wochenstart, Dauer,
 * Erinnerungen, "mir zuweisen", Sync-Ziel und der Speicherort fuer Anhaenge.
 * Die Kalenderseite holt sie beim Aufbau; ein Termin, der UEBER einer anderen
 * Seite bearbeitet wird (openEventById), holt sie selbst (loadAwayFormContext).
 */
export function applyEventFormPreferences(prefs: CalendarPreferences = {}, documentOptions: { active_upload_backend?: string | null } = {}) {
  state.holidayPrefs  = prefs ?? {};
  state.weekStart     = weekStartIndex(prefs?.week_start);
  // Der frische Wert auch fuer den Datepicker, der ihn aus i18n.js liest (#2533).
  if (prefs?.week_start) setWeekStart(prefs.week_start);
  state.defaultDuration = Number(prefs?.calendar_default_duration) || 60;
  // Standardwerte für neue Termine (#497/#498).
  state.defaultReminders = Array.isArray(prefs?.calendar_default_reminders)
    ? prefs.calendar_default_reminders.map(Number)
    : [];
  state.defaultAssignMe  = !!prefs?.calendar_default_assign_me;
  // Standard-Sync-Ziel für eigene neue Termine (#620).
  state.defaultSyncTarget = prefs?.calendar_default_target || '';
  state.documentUploadBackend = documentOptions?.active_upload_backend ?? 'local';
}

export async function reloadForView() {
  const { from, to } = getRangeForView(state.view, state.cursor!);
  // A navigation is a newer selection even when its range is already cached.
  // This invalidates an in-flight response for the range just left.
  calendarLoads.invalidate();

  if (from !== state.rangeFrom || to !== state.rangeTo) {
    await loadRange(from, to);
  }
}
