/**
 * Reine Hilfslogik für scope-basiertes Bearbeiten/Löschen von Serienterminen (#532).
 *
 * „nur dieser Termin", „dieser und folgende", „ganze Serie" nutzen für lokale
 * verknüpfte Ausnahmen atomare Endpunkte. Lokal verwaltete Serien, die keine
 * verknüpften Ausnahmen nutzen können - einschließlich ausgehend synchronisierter
 * und generierter Serien - behalten den bisherigen mehrstufigen Ablauf
 * (Einzeltermin + EXDATE bzw. Kürzen + Folgeserie). Datumsarithmetik und
 * Request-Auswahl bleiben DOM-frei testbar.
 */

import { firstNthWeekdayFrom, nthWeekdayKey, parseNthWeekday } from './nth-weekday.ts';
import { parseLocalDateKey, addLocalDays } from '../shared/date.ts';
import { hasExplicitZone, isValidTimeZone, wallFromZone, wallInZone, wallTimeToInstantMs, zonedFields } from '../shared/timezone.ts';

type CalendarOccurrenceEvent = {
  is_local_recurring_series?: boolean;
  can_override_occurrence?: boolean;
  can_detach_occurrence?: boolean;
  recurrence_rule?: string | null;
  series_id?: number | string | null;
  recurrence_id?: string | null;
  tzid?: string | null;
  start_datetime?: string | null;
  is_recurring_instance?: number | boolean | null;
  is_series_start?: number | boolean | null;
  // Not read here: the callers hand over the event as the server sent it.
  id?: number | string;
  external_source?: string | null;
  calendar_ref_id?: number | null;
  subscription_id?: number | null;
};
type CalendarApiOptions = { keepalive?: boolean };
type CalendarApiResult = { data: { id?: number; [key: string]: unknown } };
type CalendarMutationApi = {
  post?: (path: string, body: unknown, options?: CalendarApiOptions) => Promise<unknown>;
  put?: (path: string, body: unknown, options?: CalendarApiOptions) => Promise<unknown>;
};
type CalendarDeleteApi = {
  post?: (path: string, body: unknown, options?: CalendarApiOptions) => Promise<unknown>;
  put?: (path: string, body: unknown, options?: CalendarApiOptions) => Promise<unknown>;
  delete?: (path: string, options?: CalendarApiOptions) => Promise<unknown>;
};
type OccurrenceMutationTarget = { method: 'put'; path: string; carriesReminderOffsets: boolean };
type OccurrenceDeleteTarget = { method: 'delete'; path: string };
type OrphanApiError = {
  status?: number;
  data?: {
    conflict?: string;
    orphaned_override_count?: number;
  };
};
type CalendarConfirm = (count: number) => boolean | Promise<boolean>;

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}/;

/**
 * Trägt eine Serie Yuvomi selbst, oder gehört sie einem anderen Kalender?
 *
 * Die Frage entscheidet über den Löschumfang, deshalb steht sie hier neben der
 * Scope-Arithmetik statt in der Seite: nur eine LOKALE Serie lässt sich in „nur
 * dieser Termin" / „dieser und folgende" / „ganze Serie" zerlegen. Bei einer
 * Serie aus Google, Apple, CalDAV oder einem ICS-Abo käme ein lokal
 * ausgenommenes Vorkommen beim nächsten Sync zurück (#489/#532).
 *
 * Die Antwort entscheidet das nicht hier, sondern trägt es als
 * `is_local_recurring_series`: der Server leitet es in `classifyLocalSeriesBatch()`
 * (`server/services/calendar-occurrence-overrides/read.js`) ab - `external_source` ist
 * 'local', und es gibt weder Kalender-, Abo- noch Objektbezug. Nur ein echtes `true`
 * zählt: fehlt das Feld, gilt die Serie als fremd und nimmt den vorsichtigen Weg
 * über die Rückfrage aus `isExternalRecurringSeries()`.
 */
export function isLocalRecurringSeries(event: CalendarOccurrenceEvent | null | undefined): boolean {
  return event?.is_local_recurring_series === true;
}

/** Whether this actor may use the occurrence-only mutation endpoints. */
export function canOverrideCalendarOccurrence(event: CalendarOccurrenceEvent | null | undefined): boolean {
  return event?.can_override_occurrence === true;
}

export function canEditCalendarOccurrence(event: CalendarOccurrenceEvent | null | undefined): boolean {
  return canOverrideCalendarOccurrence(event) || event?.can_detach_occurrence === true;
}

/** Whether this actor must acknowledge that only whole-series actions are available. */
export function requiresWholeSeriesConfirmation(event: CalendarOccurrenceEvent | null | undefined): boolean {
  return isLocalRecurringSeries(event) && !canEditCalendarOccurrence(event);
}

/**
 * Das Gegenstück: wiederkehrend, aber einem anderen Kalender gehörend. Genau
 * dieser Fall löscht mehr, als der angetippte Termin vermuten lässt, und muss
 * es deshalb sagen, bevor er es tut (#880).
 */
export function isExternalRecurringSeries(event: CalendarOccurrenceEvent | null | undefined): boolean {
  return !!event?.recurrence_rule && !isLocalRecurringSeries(event);
}

function serverSeriesId(event: CalendarOccurrenceEvent | null | undefined): number {
  const seriesId = Number(event?.series_id);
  if (!Number.isInteger(seriesId) || seriesId < 1) {
    throw new TypeError('A server-provided calendar series_id is required.');
  }
  return seriesId;
}

/**
 * Die drei Formen, in denen der Server ein Vorkommen benennt (#2034):
 * `YYYY-MM-DD` (ganztaegig, oder die alte Form), `YYYY-MM-DDTHH:MM:SSZ`
 * (Originalstart als UTC-Zeitpunkt) und `YYYY-MM-DDTHH:MM:SS` (schwebende
 * Wanduhr). Der Browser rechnet daran nichts aus - er reicht den Wert so
 * zurueck, wie er kam (im Pfad ueber `encodeURIComponent`).
 */
const RECURRENCE_ID_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z?)?$/;

function serverRecurrenceId(event: CalendarOccurrenceEvent | null | undefined): string {
  const recurrenceId = event?.recurrence_id;
  if (typeof recurrenceId !== 'string' || !RECURRENCE_ID_RE.test(recurrenceId)) {
    throw new TypeError('A server-provided calendar recurrence_id is required.');
  }
  return recurrenceId;
}

/**
 * Der Body fuer `POST /calendar/:id/exceptions`: das Vorkommen als
 * `recurrence_id`, genau wie der Server es nannte (#2034). Die alte Form geht
 * zusaetzlich als `date` mit - das Feld, das der Endpunkt schon immer kannte.
 */
function occurrenceExceptionBody(event: CalendarOccurrenceEvent | null | undefined) {
  const recurrenceId = serverRecurrenceId(event);
  return recurrenceId.length === 10
    ? { recurrence_id: recurrenceId, date: recurrenceId }
    : { recurrence_id: recurrenceId };
}

/**
 * Das Datum eines Zeitpunkts in einer IANA-Zone, oder null - ueber die eine
 * Zonen-Uhr der App (`zonedFields`), nicht ueber einen eigenen Formatter.
 */
function dateInZone(iso: string, zone: string): string | null {
  try {
    if (!isValidTimeZone(zone)) return null;
    const fields = zonedFields(iso, zone);
    if (!fields) return null;
    const p = (n: number) => String(n).padStart(2, '0');
    const key = `${fields.year}-${p(fields.month)}-${p(fields.day)}`;
    return DATE_KEY_RE.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * Der Serientag eines Vorkommens: der Tag, an dem die Regel es zaehlt - und
 * damit der Tag, vor dem ein UNTIL fuer "dieser und folgende" enden muss
 * (#2034).
 *
 * Bis zur Umstellung des Schluessels war das der Schluessel selbst
 * (`YYYY-MM-DD`), und so bleibt es fuer die alte Form und ganztaegige
 * Serien. Ein Schluessel mit Uhrzeit nennt den Originalstart: schwebend ist
 * sein Datum schon der Tag; als UTC-Zeitpunkt liegt der Tag in der Zone der
 * Serie (`tzid`) - fuer Los Angeles 23:30 ist das der Vortag des UTC-Datums,
 * und ein UNTIL auf dem UTC-Vortag liesse das gewaehlte Vorkommen in der alten
 * Serie stehen, waehrend die neue es noch einmal zeigt.
 */
export function recurrenceSeriesDay(event: CalendarOccurrenceEvent | null | undefined): string {
  const recurrenceId = serverRecurrenceId(event);
  if (!recurrenceId.endsWith('Z')) return recurrenceId.slice(0, 10);
  if (event?.tzid) return dateInZone(recurrenceId, event.tzid) ?? recurrenceId.slice(0, 10);
  // Ohne `tzid` laeuft die Serie auf dem Tag ihres gespeicherten Starts; ein
  // Start mit Offset (`T19:30:00-04:00`) traegt ihn in seinen ersten Ziffern.
  const start = String(event?.start_datetime ?? '');
  return /[+-]\d{2}:?\d{2}$/.test(start) && DATE_KEY_RE.test(start.slice(0, 10))
    ? start.slice(0, 10)
    : recurrenceId.slice(0, 10);
}

/** Selects the one server mutation used by each recurring edit scope. */
export function calendarOccurrenceMutationTarget(event: CalendarOccurrenceEvent | null | undefined, scope: string): OccurrenceMutationTarget {
  const seriesId = serverSeriesId(event);
  if (scope === 'series') {
    return { method: 'put', path: `/calendar/${seriesId}`, carriesReminderOffsets: false };
  }
  const recurrenceId = encodeURIComponent(serverRecurrenceId(event));
  if (scope === 'this') {
    return {
      method: 'put',
      path: `/calendar/${seriesId}/occurrences/${recurrenceId}`,
      carriesReminderOffsets: true,
    };
  }
  if (scope === 'following') {
    return {
      method: 'put',
      path: `/calendar/${seriesId}/occurrences/${recurrenceId}/following`,
      carriesReminderOffsets: true,
    };
  }
  throw new TypeError(`Unknown recurring calendar scope: ${scope}`);
}

/** Selects the atomic server delete used by each recurring delete scope. */
export function calendarOccurrenceDeleteTarget(event: CalendarOccurrenceEvent | null | undefined, scope: string): OccurrenceDeleteTarget {
  const seriesId = serverSeriesId(event);
  if (scope === 'series') return { method: 'delete', path: `/calendar/${seriesId}` };
  const recurrenceId = encodeURIComponent(serverRecurrenceId(event));
  if (scope === 'this') {
    return { method: 'delete', path: `/calendar/${seriesId}/occurrences/${recurrenceId}` };
  }
  if (scope === 'following') {
    return {
      method: 'delete',
      path: `/calendar/${seriesId}/occurrences/${recurrenceId}/following`,
    };
  }
  throw new TypeError(`Unknown recurring calendar scope: ${scope}`);
}

function orphanConflictCount(error: OrphanApiError): number | null {
  const data = error?.data;
  const count = data?.orphaned_override_count;
  if (error?.status !== 409
      || data?.conflict !== 'calendar_override_orphans'
      || !Number.isInteger(count)
      || count! < 0) return null;
  return count!;
}

/** Retries a series mutation only for the exact orphan count the user saw. */
export async function withCalendarOrphanConfirmation<T>(
  request: (confirmedCount: number | undefined) => Promise<T>,
  confirmCount: CalendarConfirm,
): Promise<T> {
  let confirmedCount: number | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await request(confirmedCount);
    } catch (error) {
      const currentCount = orphanConflictCount(error as OrphanApiError);
      if (currentCount === null || currentCount === confirmedCount) throw error;
      if (!await confirmCount(currentCount)) return null!;
      confirmedCount = currentCount;
    }
  }
  throw new Error('Calendar override conflict changed too many times; reload and try again.');
}

/** Selects linked deletion or the fallback for locally owned series without linked overrides. */
export function requestCalendarOccurrenceDelete({
  api,
  event,
  scope,
  keepalive = false,
}: { api: CalendarDeleteApi; event: CalendarOccurrenceEvent | null | undefined; scope: string; keepalive?: boolean }): Promise<unknown> {
  const target = calendarOccurrenceDeleteTarget(event, scope);
  if (event?.can_detach_occurrence && !canOverrideCalendarOccurrence(event)) {
    const path = `/calendar/${serverSeriesId(event)}`;
    if (scope === 'this') {
      return api.post!(`${path}/exceptions`, occurrenceExceptionBody(event), { keepalive });
    }
    if (scope === 'following' && !followingMeansWholeSeries(event)) {
      return api.put!(path, {
        recurrence_rule: truncateRuleBefore(event.recurrence_rule, recurrenceSeriesDay(event)),
      }, { keepalive });
    }
    return api.delete!(path, { keepalive });
  }
  return api.delete!(target.path, { keepalive });
}

/** Linked edits are atomic; locally owned fallback edits retain their legacy request sequence. */
export async function requestCalendarOccurrenceMutation({
  api,
  event,
  scope,
  body,
  reminderOffsets = [],
  confirmCount,
}: {
  api: CalendarMutationApi;
  event: CalendarOccurrenceEvent | null | undefined;
  scope: string;
  body: Record<string, unknown>;
  reminderOffsets?: number[] | null;
  confirmCount?: CalendarConfirm;
}): Promise<CalendarApiResult> {
  // Locally owned series that cannot use linked overrides retain the pre-#975 workflow (#532).
  // These separate requests intentionally retain its existing atomicity limits.
  if (event?.can_detach_occurrence && !canOverrideCalendarOccurrence(event) && scope !== 'series') {
    const path = `/calendar/${serverSeriesId(event)}`;
    const exceptionBody = occurrenceExceptionBody(event);
    if (scope === 'this') {
      const response = await api.post!('/calendar', { ...body, recurrence_rule: null });
      await api.post!(`${path}/exceptions`, exceptionBody);
      return response as CalendarApiResult;
    }
    if (scope === 'following' && !followingMeansWholeSeries(event)) {
      await api.put!(path, {
        recurrence_rule: truncateRuleBefore(event.recurrence_rule, recurrenceSeriesDay(event)),
      });
      return api.post!('/calendar', body) as Promise<CalendarApiResult>;
    }
    throw new TypeError('The first following occurrence must use the whole-series edit path.');
  }
  const target = calendarOccurrenceMutationTarget(event, scope);
  const payload = { ...body };
  if (target.carriesReminderOffsets) {
    if (scope === 'this') {
      for (const seriesOwnedField of [
        'target_google_calendar_id',
        'target_caldav_account_id',
        'target_caldav_calendar_url',
        'target_outlook_account_id',
        'target_outlook_calendar_id',
      ]) delete payload[seriesOwnedField];
      delete payload.recurrence_rule;
    }
    // `null` heisst: die Erinnerungen NICHT anfassen. Der Server laesst sie
    // dann, wie sie sind, statt sie aus Vorlaeufen neu zu schreiben - der Weg
    // fuer eine Erinnerung nach dem Terminbeginn, die sich als Vorlauf nicht
    // ausdruecken laesst (#1260). Ein leeres Array bleibt „alle entfernen".
    if (reminderOffsets !== null) payload.reminder_offsets = reminderOffsets;
  }
  return withCalendarOrphanConfirmation(
    (confirmedCount) => (api.put!(target.path, confirmedCount === undefined
      ? payload
      : { ...payload, confirmed_orphan_count: confirmedCount })) as Promise<CalendarApiResult>,
    confirmCount!,
  );
}

/**
 * Meint "dieser und alle folgenden" hier die GANZE Serie?
 *
 * Am Anfang einer Serie ist der Schnitt kein Schnitt: es bleibt nichts davor
 * stehen. Loeschen heisst dann die ganze Serie loeschen, Bearbeiten heisst den
 * Master aendern - in beiden Faellen ohne die Regel zu kuerzen.
 *
 * `is_recurring_instance` REICHT ALS FRAGE NICHT MEHR. Es sagt nur, ob das
 * Vorkommen vom gespeicherten Datum abweicht, und bis #960 fielen "weicht ab"
 * und "ist nicht der Anfang" zusammen. Seit ein Start neben dem Raster seiner
 * Regel liegen darf (15. Januar, "am Monatsletzten"), ist das erste Vorkommen
 * der 31.: eine Instanz, die abweicht, und trotzdem der Anfang. Der Schnitt
 * kuerzte die Regel dort auf den 30. - eine leere Serie, die der Server
 * ablehnt, womit sich der erste sichtbare Termin weder loeschen noch
 * bearbeiten liess.
 *
 * Fehlt `is_series_start` (aeltere Antwort, nicht expandierter Termin), bleibt
 * es beim vorherigen Verhalten.
 */
export function followingMeansWholeSeries(event: CalendarOccurrenceEvent | null | undefined): boolean {
  return !event?.is_recurring_instance || !!event?.is_series_start;
}

/** Tagesdifferenz (ganze Tage) zwischen zwei YYYY-MM-DD-Schlüsseln. */
function dayDelta(fromKey: string, toKey: string): number {
  return Math.round(((parseLocalDateKey(toKey) as Date & number) - (parseLocalDateKey(fromKey) as Date & number)) / 86400000);
}

/**
 * Endet die Regel vor dem Tag, an dem die Serie beginnt? (#1607)
 *
 * Dieselbe Frage wie `endsBeforeStart` in server/services/recurrence.js, und
 * dieselbe Antwort: verglichen werden Kalendertage, ein Ende am Starttag ist
 * eine Serie mit einem Vorkommen. Die Schluessel werden als Text verglichen -
 * ein Date dazwischen laese die Browser-Zone mit.
 *
 * Wohnt hier und nicht in rrule-ui.js: der Kalender fragt beim Speichern, und
 * dieses Modul ist DOM-frei (rrule-ui.js ist im Test-Loader ein Stub).
 *
 * @param rule       RRULE mit oder ohne Praefix
 * @param startDate       YYYY-MM-DD oder YYYY-MM-DDTHH:MM
 */
export function seriesEndsBeforeStart(rule: string | null | undefined, startDate: string): boolean {
  const start = String(startDate ?? '').slice(0, 10);
  const until = /(?:^|[;:])UNTIL=(\d{4})(\d{2})(\d{2})/i.exec(String(rule ?? ''));
  if (!until || !DATE_KEY_RE.test(start)) return false;
  return `${until[1]}-${until[2]}-${until[3]}` < start;
}

/**
 * Kürzt eine RRULE so, dass alle Vorkommen AB `occurrenceDateKey` entfallen.
 * Setzt UNTIL auf den Vortag (inklusive Grenze in der Expansion) und entfernt ein
 * evtl. vorhandenes UNTIL/COUNT. Reihenfolge bleibt FREQ;INTERVAL;BYDAY;UNTIL,
 * damit der Server-Validator (RRULE_RE) greift.
 *
 * @param rule              Bestehende RRULE (ggf. mit „RRULE:"-Präfix)
 * @param occurrenceDateKey YYYY-MM-DD des ersten zu entfernenden Vorkommens
 * @returns            Gekürzte RRULE oder null bei ungültiger Eingabe
 */
export function truncateRuleBefore(rule: string | null | undefined, occurrenceDateKey: string): string | null {
  if (!rule || !DATE_KEY_RE.test(occurrenceDateKey || '')) return null;
  const raw = rule.startsWith('RRULE:') ? rule.slice(6) : rule;
  const keep: string[] = [];
  let freq: string | null = null;
  let interval: string | null = null;
  let byday: string | null = null;
  let monthday: string | null = null;
  for (const segment of raw.split(';')) {
    const eq = segment.indexOf('=');
    if (eq === -1) continue;
    const key = segment.slice(0, eq).toUpperCase();
    const val = segment.slice(eq + 1);
    if (key === 'FREQ') freq = val;
    else if (key === 'INTERVAL') interval = val;
    else if (key === 'BYDAY') byday = val;
    // "Am letzten Tag des Monats" (#960) gehoert zur Aussage der Serie, nicht zu
    // ihrer Laenge. Ohne diese Zeile verlor der zurueckbleibende Teil beim
    // "diesen und alle folgenden"-Schnitt seinen Monatsletzten und lief danach
    // auf dem Tag seines Startdatums weiter - dieselbe stille Umschreibung, die
    // die Wortlaut-Regel in #756 an anderer Stelle verhindert.
    else if (key === 'BYMONTHDAY' && val.trim() === '-1') monthday = '-1';
    // UNTIL/COUNT werden bewusst verworfen und durch das neue UNTIL ersetzt.
  }
  if (!freq) return null;
  keep.push(`FREQ=${freq}`);
  if (interval && interval !== '1') keep.push(`INTERVAL=${interval}`);
  // "SU;BYSETPOS=3" is "3SU" (#2876): without its position the part left behind loses its days.
  const nth = parseNthWeekday(raw);
  if (nth) keep.push(`BYDAY=${nth.ordinal}${nth.weekday}`);
  else if (byday) keep.push(`BYDAY=${byday}`);
  // Nur bei MONTHLY, wie ueberall sonst auch: der Validator nimmt die Angabe
  // unter keiner anderen Frequenz an.
  if (monthday && String(freq).toUpperCase() === 'MONTHLY') keep.push('BYMONTHDAY=-1');
  const untilKey = addLocalDays(occurrenceDateKey.slice(0, 10), -1); // Vortag, inklusiv
  keep.push(`UNTIL=${untilKey.replace(/-/g, '')}`);
  return keep.join(';');
}

/**
 * Neuer Serien-Start (DTSTART) bei „ganze Serie"-Bearbeitung: Der im Modal
 * angezeigte Instanz-Start kann verschoben worden sein; dieselbe Verschiebung
 * wird auf den Master-Start angewendet, damit die Serie nicht neu verankert wird.
 *
 * @param masterStart   Aktueller DTSTART des Masters
 * @param instanceStart Ursprünglicher Start der geöffneten Instanz
 * @param editedStart   Im Modal gewählter Start
 * @param allDay        Ganztägig (datums-genaue Verschiebung)
 * @param rule          Die gespeichert werdende Regel
 * @param previousRule  Die bisher gespeicherte Regel der Serie
 * @param seriesZone    `tzid` of the series: the zone its weekday rule is counted in
 * @returns              Neuer Master-Start
 */
export function shiftSeriesStart(masterStart: string, instanceStart: string, editedStart: string, allDay: boolean, rule?: string | null, previousRule?: string | null, seriesZone?: string | null): string {
  // Everything counts on the clock of the series: that is where the server expands it, and the clock
  // of the display can change on another date. Only the result goes back to the display.
  const [firstStart, instance, edited] = [masterStart, instanceStart, editedStart]
    .map((value) => (allDay ? value.slice(0, 10) : wallInZone(value, seriesZone))) as [string, string, string];
  let shifted: string;
  if (allDay) {
    shifted = addLocalDays(firstStart, dayDelta(instance, edited));
  } else {
    // Wall time on both ends, read as UTC: no clock change gets in between (#3889).
    const at = (wall: string) => Date.parse(`${wall}Z`);
    shifted = new Date(at(firstStart) + at(edited) - at(instance)).toISOString().slice(0, 16);
  }
  const shownStart = (start: string) => {
    if (allDay) return start;
    return start === firstStart ? wallInZone(masterStart, null) : wallFromZone(start, seriesZone);
  };
  // MONATLICH AM N-TEN WOCHENTAG ZAEHLT DER MONAT, NICHT DER TAGESVERSATZ
  // (#2876): ein Versatz ueber die Monatsgrenze verschoebe bei INTERVAL > 1
  // alle Monate der Serie. Der Master bleibt in seinem Monat (plus den, um den
  // die Instanz selbst gewandert ist) und nimmt dort den Tag der Regel.
  const nth = parseNthWeekday(rule);
  const [from, to] = [instance.slice(0, 10), edited.slice(0, 10)];
  // Only a monthly rule has a month to keep; a weekly or daily one would start weeks earlier.
  if (!nth || (previousRule && !/(?:^|[;:])FREQ=MONTHLY(?:;|$)/i.test(previousRule))) return shownStart(shifted);
  // The month that counts is the one of the FIRST occurrence: a start beside the rule may have none
  // left in its own month, and the new day there would be an appointment the series never had.
  const previous = parseNthWeekday(previousRule);
  const intervalOf = (text?: string | null) => Number(/(?:^|[;:])INTERVAL=(\d+)/i.exec(text ?? '')?.[1]) || 1;
  const masterDay = firstStart.slice(0, 10);
  const master = (previous && firstNthWeekdayFrom(masterDay, previous, intervalOf(previousRule))) || masterDay;
  if (from === to) {
    // Another weekday or interval goes on from that first occurrence; anything else moves nothing.
    const sameChoice = !previous || (previous.ordinal === nth.ordinal && previous.weekday === nth.weekday && intervalOf(previousRule) === intervalOf(rule));
    return shownStart(sameChoice ? shifted : master + shifted.slice(10));
  }
  const monthsMoved = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
  return shownStart(nthWeekdayKey(Number(master.slice(0, 4)), Number(master.slice(5, 7)) - 1 + monthsMoved, nth) + shifted.slice(10));
}

type FormTimes = { allDay: boolean; start: string; end: string | null };

/** The distance of two wall times, read off the clock face. */
const wallLength = (from: string, to: string) => {
  const at = (wall: string) => Date.parse(wall.includes('T') ? `${wall}Z` : wall);
  return at(to) - at(from);
};
/** The time that really passes between them on the clock of the form. */
const elapsedLength = (from: string, to: string) => (wallTimeToInstantMs(to) ?? NaN) - (wallTimeToInstantMs(from) ?? NaN);
const crossesClockChange = (from: string, to: string) => elapsedLength(from, to) !== wallLength(from, to);

/**
 * The end the whole series gets (#3918). The server gives every occurrence of a
 * series with a zone the elapsed length of the series, so in the night of a clock
 * change the form can show an end an hour off. A length nobody changed is therefore the one of the
 * series itself, not the one of that night; a typed one counts as it stands.
 *
 * Where the series itself begins in such a night, or is moved into one, its two
 * wall times do not say how long an ordinary night is. There the elapsed length
 * of the form counts.
 *
 * @param shown  The times as the form opened
 * @param edited The times as they are saved
 * @param master The stored start and end of the series
 */
export function shiftSeriesEnd(
  newStart: string,
  shown: FormTimes | null | undefined,
  edited: FormTimes,
  master: { start_datetime: string; end_datetime?: string | null; tzid?: string | null },
): string | null {
  const fromForm = shiftEndForStart(newStart, edited.start, edited.end, edited.allDay);
  if (!fromForm || !edited.end || edited.allDay) return fromForm;
  const [first, last] = [master.start_datetime, master.end_datetime ?? ''].map((value) => wallInZone(value, null)) as [string, string];
  const timed = master.start_datetime.includes('T') && Number.isFinite(wallLength(first, last));
  const untouched = timed && shown?.end && !shown.allDay
    && wallLength(shown.start, shown.end) === wallLength(edited.start, edited.end);
  // Neither the start nor the length changed: the stored end stays, whatever the night.
  if (untouched && newStart === first) return last;
  const end = untouched ? shiftEndForStart(newStart, first, last, false)! : fromForm;
  // A series without a zone keeps its length on the clock in every night (#3970): no elapsed length there (#4051).
  const onTheClock = !master.tzid && ![master.start_datetime, master.end_datetime].some((value) => hasExplicitZone(value));
  if (onTheClock) return end;
  if (!crossesClockChange(newStart, end) && !(timed && crossesClockChange(first, last))) return end;
  const elapsed = wallInZone(new Date(wallTimeToInstantMs(newStart)! + elapsedLength(edited.start, edited.end)).toISOString(), null);
  // In the hour the clock repeats, a later end can read earlier than the start: what was typed is in order (#4051).
  return wallLength(newStart, elapsed) < 0 ? fromForm : elapsed;
}

/**
 * Ende passend zu einem neuen Start, unter Beibehaltung der im Modal gewählten
 * Dauer. Gibt null zurück, wenn kein Ende gesetzt ist.
 *
 * @param newStart    Neuer Start (Master oder neue Serie)
 * @param editedStart Im Modal gewählter Start
 * @param editedEnd   Im Modal gewähltes Ende
 * @param allDay      Ganztägig
 * @returns           Neues Ende oder null
 */
export function shiftEndForStart(newStart: string, editedStart: string, editedEnd: string | null | undefined, allDay: boolean): string | null {
  if (!editedEnd) return null;
  // An end that is a day without a time stays one: as midnight it could lie before the start (#4051).
  if (allDay || (editedStart.includes('T') && !editedEnd.includes('T'))) {
    const durationDays = dayDelta(editedStart.slice(0, 10), editedEnd.slice(0, 10));
    return addLocalDays(newStart.slice(0, 10), durationDays);
  }
  // Wall time on all three, read as UTC: the end keeps its days and time of day from the start on
  // the form, also where a night is an hour longer or shorter (#3918).
  const at = (wall: string) => Date.parse(wall.includes('T') ? `${wall}Z` : wall);
  return new Date(at(newStart) + at(editedEnd) - at(editedStart)).toISOString().slice(0, 16);
}
