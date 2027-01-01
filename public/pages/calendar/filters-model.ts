/**
 * Filters and the day index: which events, tasks and layers a view shows.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { moduleAccess } from '/permissions.ts';
import { calState, state } from './state.ts';
import { UNASSIGNED } from './constants.ts';
import { addDays, localDate, localTime, timeToMinutes } from './dates.ts';
import type { CalendarEvent, CalendarLocalCalendar, CalendarTask } from './state.ts';
import { isModuleDisabled } from '/shell/modules.ts';

/** Who is on an item for the person filters: an event, a task or a shift entry. */
interface PersonFilterItem {
  birthday_name?: string;
  birthday_person_ids?: number[];
  assigned_users?: Array<{ id: number }>;
}

/** One source row of the filter sheet and of calendarSources(). */
export interface CalendarSource {
  key: string;
  name: string;
  color: string | null;
}

/** The day buckets of one render pass (see the comment below). */
interface DayIndex {
  active: boolean;
  events: Map<string, CalendarEvent[]>;
  tasks: Map<string, CalendarTask[]>;
}

// Per-Render-Pass Day-Buckets. Vermeidet, dass jede der 42 Monats-Zellen die
// komplette state.events/state.tasks-Liste neu filtert und pro Event ein neues
// Date parst (O(Zellen × Events) → O(Events + Zellen)).
// _dayIndex.active signalisiert, dass die Maps für die aktuelle Render-Phase
// gültig sind; ansonsten fallen die Helfer auf direktes Filtern zurück.
export const _dayIndex: DayIndex = {
  active:  false,
  events:  new Map<string, CalendarEvent[]>(), // isoDate -> Event[]
  tasks:   new Map<string, CalendarTask[]>(), // isoDate -> Task[]
};

/**
 * Baut die Tages-Buckets für Events und Tasks einmal pro Render-Durchlauf.
 * Jedes Datum wird genau einmal geparst; mehrtägige Events werden in jeden
 * Tag ihres Bereichs (geklammert auf das geladene Fenster) einsortiert.
 */
export function buildDayIndex() {
  const evMap = new Map<string, CalendarEvent[]>();
  // Events in Originalreihenfolge durchlaufen, damit pro Tag die Reihenfolge
  // identisch zum bisherigen .filter()-Verhalten bleibt.
  const lo = state.rangeFrom || '';
  const hi = state.rangeTo   || '';
  for (const e of state.events) {
    const start = localDate(e.start_datetime);
    const end   = eventEndDate(e);
    // Auf das geladene Fenster klammern, damit mehrtägige/fehlerhafte Events
    // keinen unbegrenzten Bereich erzeugen.
    let from = lo && start < lo ? lo : start;
    const to = hi && end > hi ? hi : end;
    if (from > to) continue;
    for (let day = from; day <= to; day = addDays(day, 1)) {
      const bucket = evMap.get(day);
      if (bucket) bucket.push(e);
      else evMap.set(day, [e]);
    }
  }

  const taskMap = new Map<string, CalendarTask[]>();
  for (const t of state.tasks) {
    if (!t.due_date) continue;
    const bucket = taskMap.get(t.due_date);
    if (bucket) bucket.push(t);
    else taskMap.set(t.due_date, [t]);
  }

  _dayIndex.events = evMap;
  _dayIndex.tasks  = taskMap;
  _dayIndex.active = true;
}

/**
 * True, wenn der „Mir zugewiesen"-Filter aus ist oder das Element der eigenen
 * User-ID zugewiesen ist. Wird auf Termine und Kalender-Aufgaben angewandt.
 */
function belongsToMe(item: PersonFilterItem) {
  if (!state.assignedToMe || state.currentUserId == null) return true;
  return (item.assigned_users ?? []).some((u) => u.id === state.currentUserId);
}

/**
 * True, solange der Personenfilter aus ist oder eine der gewaehlten Personen
 * zugewiesen ist.
 *
 * EIN LEERES SET HEISST „ALLE", NICHT „KEINE" - und das ist die einzige
 * Lesart, die einen Ruecknahmeweg hat. Die Umkehrung (leer = nichts zeigen)
 * haette einen Zustand erzeugt, aus dem der leere Kalender selbst nicht mehr
 * herausfuehrt: wer alle Haekchen entfernt, saehe nichts mehr und haette
 * ausserhalb des Blatts keinen Hinweis darauf, warum.
 *
 * Termine OHNE Zuweisung haben seit #1064 einen eigenen Eintrag auf dieser
 * Achse: `UNASSIGNED`, die Antwort „niemandes" auf „wessen Termin". Steht er in
 * der Auswahl, bleiben sie stehen; allein gewaehlt zeigt er nur sie. Ein Filter,
 * der VOR #1064 gespeichert wurde, kennt den Eintrag nicht und behaelt damit
 * sein Verhalten: ein Termin ohne Person faellt heraus.
 */
function matchesPeopleFilter(item: PersonFilterItem) {
  if (state.people.size === 0) return true;
  const zugewiesen = item.assigned_users ?? [];
  if (zugewiesen.length === 0) return state.people.has(UNASSIGNED);
  return zugewiesen.some((u) => state.people.has(u.id));
}

/**
 * Does the People view (#1062) draw this person's column (or the one of the unassigned entries)?
 *
 * The chosen people are the columns, and "assigned to me" only narrows the entries inside them:
 * an entry of mine and of a chosen person has to stand in that person's column (#3871).
 * Without a choice "assigned to me" leaves my own column.
 */
export function showsPerson(id: number | typeof UNASSIGNED): boolean {
  const chosen = state.people.size > 0;
  if (chosen && !state.people.has(id)) return false;
  if (!state.assignedToMe || state.currentUserId == null) return true;
  return chosen ? id !== UNASSIGNED : id === state.currentUserId;
}

/** An event of the birthdays module, or a changed occurrence of one that a sync imported (#4030). */
export function isBirthday(item: PersonFilterItem): boolean {
  return Boolean(item.birthday_name || item.birthday_person_ids);
}

/**
 * Beide Personen-Achsen in einem Praedikat - „mir" und die Auswahl.
 *
 * Ein Geburtstag ohne genannte Personen bleibt eine Ebene fuer alle (#1054, #2233):
 * er traegt keine Zuweisung und bleibt unter jeder Personenauswahl und unter
 * „Mir zugewiesen" stehen; ausblenden tut ihn dann allein seine Ebene
 * (isVisibleLayer). Sobald ein Geburtstag Personen nennt (`assigned_users`,
 * am eingelesenen Vorkommen `birthday_person_ids`),
 * greift derselbe Personenfilter wie bei anderen Terminen.
 */
export function passesPersonFilters(item: PersonFilterItem) {
  if (isBirthday(item)) {
    const people = [...(item.assigned_users ?? []), ...(item.birthday_person_ids ?? []).map((id) => ({ id }))];
    if (!people.length) return true;
    return belongsToMe({ assigned_users: people }) && matchesPeopleFilter({ assigned_users: people });
  }
  return belongsToMe(item) && matchesPeopleFilter(item);
}

/**
 * Die Quelle eines Termins als Schluessel, oder null fuer einen eigenen (#1064).
 *
 * CalDAV-, Google- und Apple-Kalender haengen ueber `calendar_ref_id` an
 * `external_calendars`, ICS-Abos ueber `subscription_id`. Outlook schreibt nur
 * hinaus und bringt keine Termine mit, die eine Quelle haetten.
 *
 * `source_calendar_ref_id` loest der Server auf: `calendar_ref_id`, sonst der
 * gewaehlte Zielkalender. Ein neuer Termin fuer einen ausgeblendeten Kalender
 * traegt `calendar_ref_id` erst nach dem Hochladen - ohne das Ziel bliebe er
 * bis dahin stehen, bei scheiterndem Sync auf Dauer.
 */
export function eventSourceKey(ev: CalendarEvent | null | undefined): string | null {
  if (ev?.subscription_id) return `sub:${ev.subscription_id}`;
  const ref = ev?.source_calendar_ref_id ?? ev?.calendar_ref_id;
  if (ref) return `cal:${ref}`;
  if (ev?.local_calendar_id) return `local:${ev.local_calendar_id}`;
  return null;
}

/** True, solange der lokale Kalender oder die externe Quelle des Termins nicht ausgeblendet ist. */
export function passesSourceFilter(item: CalendarEvent): boolean {
  const key = eventSourceKey(item);
  return !key || !state.hiddenSources?.has(key);
}

/**
 * Die Kalender und Abos fuer das Filterblatt (#1064).
 *
 * Aus den geladenen Terminen, dazu jede ausgeblendete Quelle, auch ohne Termin
 * im Zeitraum - sonst liesse sich nur zurueckholen, was gerade zu sehen waere.
 * Die lokale Kalenderquelle wird separat geladen, weil sie eigene Kalender
 * verwaltet und nicht an eine externe Synchronisationsquelle gebunden ist.
 */
export function calendarSources(): CalendarSource[] {
  const quellen = new Map<string, CalendarSource>();
  for (const calendar of state.localCalendars ?? []) {
    quellen.set(`local:${calendar.id}`, {
      key: `local:${calendar.id}`,
      name: localCalendarDisplayName(calendar),
      color: calendar.color,
    });
  }
  for (const ev of state.events ?? []) {
    const key = eventSourceKey(ev);
    if (!key) continue;
    const bekannt = quellen.get(key);
    // Name und Farbe der QUELLE: `source_calendar_*` loest der Server auch fuer
    // einen noch nicht hochgeladenen Termin ueber sein Ziel auf, `cal_name` und
    // `cal_color` folgen nur `calendar_ref_id` - und tragen bei Abos die Werte
    // des Abos. Fehlt beides, fuellt ein anderer Termin oder der Merker nach.
    const name = ev.source_calendar_name || eventLocalCalendarDisplayName(ev);
    const color = ev.source_calendar_color || ev.cal_color || ev.local_calendar_color || null;
    if (bekannt) {
      bekannt.name ||= name;
      bekannt.color ||= color;
      continue;
    }
    quellen.set(key, { key, name, color });
  }
  for (const [key, merk] of state.hiddenSources ?? []) {
    const bekannt = quellen.get(key);
    if (!bekannt) {
      quellen.set(key, { key, name: merk.name || '', color: merk.color || null });
    } else {
      bekannt.name ||= merk.name || '';
      bekannt.color ||= merk.color || null;
    }
  }
  return [...quellen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Wie viele Filter gerade etwas wegnehmen - die Zahl am Filterknopf. */
/**
 * Steht die Seitenleiste mit Kalendern und Personen im Bild? Dann gehoeren
 * diese beiden Achsen IHR (R23, Critique G1 P3 "doppelte Steuerung ab
 * 1920"): das Filterblatt traegt nur noch Ebenen und Anzeige, und sein Zaehler
 * zaehlt nur, was es selbst zeigt - eine Achse, ein Ort je Breite.
 */
export function railCarriesFilters() {
  return sidebarShown(calState._container?.querySelector('#cal-sidebar'));
}

export function activeFilterCount() {
  let n = 0;
  const rail = railCarriesFilters();
  if (!rail && state.assignedToMe) n += 1;
  if (!rail && state.people.size > 0) n += 1;
  if (!rail && state.hiddenSources?.size > 0) n += 1;
  const hp = state.holidayPrefs ?? {};
  if (hp.holiday_show_public && !state.layerHolidays) n += 1;
  if (hp.holiday_show_school && !state.layerSchool) n += 1;
  if (!state.layerBirthdays) n += 1;
  if (!state.layerTasks) n += 1;
  if (scheduleEnabled() && !state.layerSchedule) n += 1;
  // Die AUS-Stellung der Waste-Ebene zaehlt NICHT: sie ist Opt-in und AUS ist
  // ihre Vorgabe (siehe state.layerWaste und #cal-filters-reset), also nimmt
  // sie im Auslieferungszustand nichts weg - sonst bliebe ein Filter aktiv,
  // der nichts wegnimmt, und der Zaehler am Knopf loege ab dem ersten Laden;
  // Reset koennte die 0 nie erreichen, weil er layerWaste selbst auf false
  // setzt. Dieselbe Regel, nach der die Feiertage oben nur zaehlen, wenn der
  // Haushalt sie an hat und dieses Geraet sie abgewaehlt hat. Eine gewaehlte
  // Typ-Teilmenge dagegen blendet wirklich etwas aus und zaehlt.
  if (wasteEnabled() && state.layerWaste && state.wasteVisibleTypeIds.size > 0) n += 1;
  return n;
}

/**
 * True, solange die Ebene sichtbar ist, zu der ein Termin gehoert (#778).
 *
 * Geburtstage kommen aus den Kontakten und fuellen bei einem grossen Adressbuch
 * den Kalender mit Terminen, die niemand als Termin plant. Sie einzeln zu
 * loeschen half nicht: der naechste Abgleich legt sie wieder an - was der
 * Melder als "keeps coming back" beschrieb. Sie sind deshalb eine Ebene wie die
 * Feiertage, keine Sammlung loeschbarer Eintraege.
 *
 * Woran sie zu erkennen sind, sagt `isBirthday()`.
 */
export function isVisibleLayer(ev: CalendarEvent, showBirthdays: boolean = state.layerBirthdays) {
  return showBirthdays || !isBirthday(ev);
}

export function eventsOnDay(dateStr: string): CalendarEvent[] {
  const list = _dayIndex.active
    ? (_dayIndex.events.get(dateStr) ?? [])
    : state.events.filter((e) => {
        const start = localDate(e.start_datetime);
        const end   = eventEndDate(e);
        return start <= dateStr && end >= dateStr;
      });
  // Not filter(isVisibleLayer): filter hands the index to showBirthdays (#3109).
  const layered = state.layerBirthdays ? list : list.filter((ev) => isVisibleLayer(ev));
  // Quelle UND Person (#1064), wie Ebenen und Personen schon zusammenwirken.
  // Hier und nicht in passesPersonFilters: Aufgaben und Schichten haben keine Quelle.
  return layered.filter((e) => passesSourceFilter(e) && passesPersonFilters(e));
}

/**
 * Letzter Kalendertag, auf dem ein Event erscheint.
 *
 * Ein Zeit-Event, das exakt um Mitternacht endet, belegt den Folgetag nicht:
 * 21:00-24:00 ist ein Freitagstermin, kein Freitag-und-Samstag-Termin (#804).
 * Ohne diese Korrektur galt das Ende als inklusiv, das Event landete im
 * Tages-Bucket des Folgetags und wurde zusaetzlich als mehrtaegig eingestuft -
 * dadurch rutschte es ueber isAllDayLike() faelschlich in die Ganztags-Zeile.
 *
 * Ganztags-Events sind bewusst ausgenommen: sie speichern ihr Ende als
 * T00:00 und meinen es INKLUSIV (eine Reise 07.-09.09. endet auf
 * '2026-09-09T00:00'). Die Regel gilt daher nur fuer Zeit-Events.
 */
export function eventEndDate(ev: CalendarEvent): string {
  const start = localDate(ev.start_datetime);
  if (!ev.end_datetime) return start;
  const end = localDate(ev.end_datetime);
  if (end <= start) return start;
  if (ev.all_day || !ev.end_datetime.includes('T')) return end;
  return localTime(ev.end_datetime) === '00:00' ? addDays(end, -1) : end;
}

/** True, wenn Start- und Enddatum auf verschiedene Kalendertage fallen. */
export function isMultiDayEvent(ev: CalendarEvent | null | undefined): boolean {
  if (!ev || !ev.start_datetime || !ev.end_datetime) return false;
  return localDate(ev.start_datetime) !== eventEndDate(ev);
}

/**
 * Ganze Kalendertage zwischen zwei Tagesschlüsseln (b - a).
 *
 * Über `Date.UTC` gerechnet und NICHT über zwei lokale Date-Objekte: die
 * Differenz zweier lokaler Mitternachten ist an einer Zeitumstellung 23 oder
 * 25 Stunden lang, und die Division durch einen Tag macht daraus 0,96 bzw.
 * 1,04. Dieselbe Rechnung wie `daysBetweenDateKeys()` in utils/countdown.ts,
 * das dort seinen Anlass hatte; ein gemeinsamer Ort in utils/date.js beträfe
 * fünf Aufrufer und gehört in eine eigene Runde - einer davon steht in DIESER
 * Datei: wireDurationMemory() hält ein eigenes, lokales daysBetween(), das
 * dieses hier beschattet.
 */
export function daysBetween(aKey: string, bKey: string): number {
  const utcMidnight = (key: string): number => {
    const [y, m, d] = String(key).split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utcMidnight(bKey) - utcMidnight(aKey)) / (24 * 60 * 60 * 1000));
}

/**
 * Dauert dieser Termin 24 Stunden oder länger?
 *
 * Die EINE Stelle, an der die Tagesgrenze als LÄNGE gefragt wird, und damit
 * der Unterschied zu isMultiDayEvent(), das nur nach verschiedenen
 * Kalendertagen fragt: ein Termin 22:00-01:30 berührt zwei Tage und dauert
 * dreieinhalb Stunden (#1313). Ab 24 Stunden bleibt es beim durchgehenden
 * Balken - ein Zeitblock, der in jeder Spalte von oben bis unten läuft, sagt
 * weniger als ein Band über die Tage.
 *
 * Gerechnet wird in der WANDUHRZEIT der Anzeigezone (localDate/localTime), wie
 * eventEndDate() und das Raster selbst: der UTC-Tag eines Zeitpunkts kippt je
 * nach Zone und Uhrzeit auf den Nachbartag.
 */
function spansFullDayOrLonger(ev: CalendarEvent | null | undefined): boolean {
  if (!ev?.start_datetime || !ev.end_datetime) return false;
  const dayMinutes = 24 * 60;
  const span = daysBetween(localDate(ev.start_datetime), localDate(ev.end_datetime)) * dayMinutes
    + timeToMinutes(localTime(ev.end_datetime))
    - timeToMinutes(localTime(ev.start_datetime));
  return span >= dayMinutes;
}

/**
 * Events, die in der Ganztags-Zeile statt im Zeitraster gezeigt werden:
 * echte Ganztags-Events, datums-only Events und Zeit-Events, die über mehrere
 * Kalendertage laufen UND dabei mindestens 24 Stunden dauern.
 * Diese erscheinen dadurch als durchgehender Balken über alle Tage, statt auf
 * jedem Tag fälschlich als identischer Zeitblock (#225).
 *
 * Die Längenfrage kam mit #1313 dazu: ohne sie galt jeder Termin, der
 * Mitternacht überschreitet, als ganztägig - 22:00 bis 01:30 stand als Chip
 * ohne Uhrzeit über zwei Tagen, und die 90 Minuten nach Mitternacht waren im
 * Raster nicht zu finden. Ein kurzer Nacht-Termin gehört ins Zeitraster beider
 * Tage, an der Tagesgrenze geklammert (siehe timeRangeForEvent()).
 * agendaSegmentKind() bleibt davon unberührt und fragt weiter nur nach den
 * Kalendertagen: die Agenda nennt für solche Termine schon heute „ab 22:00"
 * und „bis 01:30" statt zweimal denselben Zeitraum.
 */
export function isAllDayLike(ev: CalendarEvent): boolean {
  return !!ev.all_day || !ev.start_datetime.includes('T')
    || (isMultiDayEvent(ev) && spansFullDayOrLonger(ev));
}

/**
 * Einordnung eines Events für einen bestimmten Tag in der Agenda:
 *   'all-day' | 'single' | 'start' | 'middle' | 'end'.
 * Mehrtägige Events liefern je nach Tag start/middle/end, damit die Uhrzeit den
 * durchgehenden Zeitraum widerspiegelt statt auf jedem Tag start-end (#225).
 */
export function agendaSegmentKind(ev: CalendarEvent, dayStr: string) {
  if (ev.all_day || !ev.start_datetime.includes('T')) return 'all-day';
  if (!isMultiDayEvent(ev)) return 'single';
  const startDay = localDate(ev.start_datetime);
  const endDay   = eventEndDate(ev);
  if (dayStr === startDay) return 'start';
  if (dayStr === endDay)   return 'end';
  return 'middle';
}

/**
 * Ist der Schichtplan im Haushalt ueberhaupt eingeschaltet UND lesbar?
 *
 * `disabled_modules` heisst "dieses Modul gibt es hier nicht". Der Routen-Guard
 * schuetzt `/schedule` - der Kalender ist aber eine MISCHSTELLE: sein Pfad nennt
 * ein Modul, sein Inhalt kommt aus mehreren. Ohne diese Frage laedt und zeigt er
 * die Schichten eines abgeschalteten Moduls weiter, samt Ebenen-Knopf. Dasselbe
 * Muster wie in dashboard.js und recipes.js.
 *
 * Zusaetzlich `moduleAccess`, wie wasteEnabled() gleich daneben: ein Mitglied
 * mit Schedule-Recht 'none' sah trotzdem die Ebenen-Zeile im Filter-Blatt UND
 * loeste bei jedem Kalender-Laden ein garantiertes 403 auf
 * GET /schedule/entries aus (Konsolenrauschen, live verifiziert).
 */
export function scheduleEnabled() {
  return !isModuleDisabled('schedule') && moduleAccess('schedule') !== 'none';
}

/**
 * Ist Waste ueberhaupt eingeschaltet UND lesbar? Anders als scheduleEnabled()
 * prueft dies zusaetzlich die Modulrechte (moduleAccess) - eine Rolle mit
 * read:none auf Waste soll nicht einmal den Fetch ausloesen. Die verbindliche
 * Durchsetzung bleibt serverseitig (moduleAccessVerdict); dies ist reine UX,
 * wie ueberall in permissions.js dokumentiert.
 */
export function wasteEnabled() {
  return !isModuleDisabled('waste') && moduleAccess('waste') !== 'none';
}

/** Wie weit „Als Naechstes" vorausschaut (Tage). */
export const UP_NEXT_DAYS = 21;

/** Steht die Spalte (Container-Abfrage) - oder ist sie unter der Schwelle verborgen? */
// Die Leiste steht erst ab dieser Breite der Kalenderseite (calendar.css,
// `@container cal-page (min-width: 86.25rem)`). Die Seite ist nie breiter als
// das Fenster: darunter steht sie sicher nicht.
const SIDEBAR_MIN_MEDIA = '(min-width: 86.25rem)';

export function sidebarShown(aside: HTMLElement | null | undefined): boolean {
  if (!aside || aside.hidden) return false;
  // ERST DAS FENSTER, DANN DIE BOX (R22-F, F1 Punkt 5). getComputedStyle
  // muss hier die Container-Abfrage aufloesen und erzwang mitten im Aufbau
  // ein Layout (4x CPU 5-6 ms) - auch am Telefon, wo die Leiste nie steht.
  if (typeof window.matchMedia === 'function' && !window.matchMedia(SIDEBAR_MIN_MEDIA).matches) return false;
  return getComputedStyle(aside).display !== 'none';
}

export function localCalendarDisplayName(calendar: Pick<CalendarLocalCalendar, 'name'> | null | undefined): string {
  return calendar?.name ?? '';
}

export function eventLocalCalendarDisplayName(ev: CalendarEvent | null | undefined): string {
  if (ev?.local_calendar_id && state.localCalendars.length <= 1) return '';
  const localCalendar = state.localCalendars.find((calendar) => Number(calendar.id) === Number(ev?.local_calendar_id));
  return localCalendar
    ? localCalendarDisplayName(localCalendar)
    : (ev?.cal_name || ev?.local_calendar_name || '');
}
