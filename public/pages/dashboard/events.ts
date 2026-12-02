import { t, formatTime } from '/i18n.js';
import { parseLocalDateKey, addLocalDays } from '/shared/date.js';
import { zonedDateKey, zonedTimeKey } from '/shared/timezone.js';
import { localizeBirthdayEvent } from '/utils/birthday-event.js';
import type { OverviewData, OverviewEvent } from './state.ts';

/* DER TAG EINES TERMINS IST DER TAG DER HAUSHALTSZONE, nicht der des Browsers.
 *
 * Hier stand `toLocalDateKey(new Date(value))`, und das las einen
 * synchronisierten Termin (`…Z` oder mit Offset) in der Zone des GERAETS:
 * `toLocalDateKey` sieht die Haushaltszone bewusst nie (CLAUDE.md, Fallen).
 * Mit Haushalt in Berlin und Telefon in Tokio stand ein Termin um 23:30 am
 * Folgetag - in der Liste, im Tagesprogramm, im Familien-Widget und im
 * Kalender-Link. Zonenlose Wanduhrzeit fiel nicht auf, weil der Umweg ueber
 * `new Date()` dieselben Ziffern zurueckgibt.
 *
 * `zonedDateKey` ist dieselbe Antwort, die der Kalender gibt (`localDate` in
 * pages/calendar.js): Wanduhrzeit wird gelesen, ein Zeitpunkt in die
 * Anzeigezone umgerechnet, ohne gesetzte Zone bleibt es beim Browser. */
export function eventOccurrenceDateKey(event: OverviewEvent | null | undefined) {
  const value = String(event?.start_datetime || '');
  if (!value) return '';
  if (value.length <= 10) return value.slice(0, 10);
  return zonedDateKey(value) || value.slice(0, 10);
}

// All-day events store start_datetime as a date-only key ("2026-07-10"). Parsing
// that with `new Date()` yields UTC midnight, which shifts the calendar day back
// one day west of UTC. Parse date-only values as local calendar dates so all-day
// events land on the correct day in the dashboard widget (issue #466).
export function eventStartDate(event: OverviewEvent | null | undefined) {
  const value = String(event?.start_datetime || '');
  if (!value) return null;
  if (value.length <= 10) return parseLocalDateKey(value);
  return new Date(value);
}

export function calendarEventRoute(event: OverviewEvent | null | undefined) {
  if (!event?.id) return '/calendar';
  const params = new URLSearchParams({ open: String(event.id) });
  const occurrenceDate = eventOccurrenceDateKey(event);
  if (/^\d{4}-\d{2}-\d{2}$/.test(occurrenceDate)) params.set('date', occurrenceDate);
  return `/calendar?${params.toString()}`;
}

/**
 * The span of an event on one day, as the overview shows it.
 * `day` is the row's day (household zone), `carried` means it began before today and
 * reaches into today, `allDay` covers all-day and carried events, `until` is the end
 * when a carried event ends today (otherwise null).
 */
export interface EventSpan {
  day: string;
  carried: boolean;
  allDay: boolean;
  until: string | null;
}

/**
 * Ein Zeitpunkt oder eine Wanduhrzeit als Stempel des Haushalts
 * ('YYYY-MM-DDTHH:MM', Anzeigezone): Wanduhrzeit wird gelesen, ein Zeitpunkt
 * umgerechnet. Leer, wenn der Wert keinen hergibt. Termin-Kachel, Heute-Blatt
 * und Familienkarte vergleichen mit DIESEM Stempel.
 */
export function householdStamp(value: Date | string | number) {
  const day = zonedDateKey(value);
  const time = zonedTimeKey(value);
  return day && time ? `${day}T${time}` : '';
}

/** Jetzt als Wanduhr-Stempel des Haushalts ('YYYY-MM-DDTHH:MM'). */
export function householdNowStamp(now: Date = new Date()) {
  return householdStamp(now);
}

/** Geburtstags-Termine tragen serverseitig einen sprachneutralen Titel (#524) -
 * in beiden Terminlisten der Antwort, der der Kachel und der der Familienkarte. */
export function localizeEventLists(payload: OverviewData | null | undefined) {
  for (const key of ['upcomingEvents', 'familyEvents'] as const) {
    if (Array.isArray(payload?.[key])) payload[key] = payload[key].map(localizeBirthdayEvent) as OverviewEvent[];
  }
}

/**
 * Ist dieser Termin vorbei (#1449)? „Vorbei" heisst: sein ENDE liegt hinter
 * uns, gelesen in der Wanduhr des Haushalts - dieselbe Regel wie serverseitig
 * in `getUpcomingEvents` (`keepEndedToday`). Ein laufender Termin zaehlt also
 * noch, ein ganztaegiger endet nie an seinem eigenen Tag, und ohne Ende ist
 * der Start das Ende.
 *
 * Gefragt wird hier und nicht nur beim Laden, weil ein Termin auch zwischen
 * zwei Abrufen endet: das unberuehrte Wandtablet soll um 9:31 nicht mehr den
 * Termin bis 9:30 zeigen, sondern erst in einer Viertelstunde.
 */
export function eventHasEnded(event: OverviewEvent | null | undefined, nowStamp: string) {
  if (!event || event.all_day) return false;
  const end = String(event.end_datetime || event.start_datetime || '');
  if (end.length <= 10) return false;
  const endStamp = householdStamp(end);
  return endStamp !== '' && endStamp <= nowStamp;
}

/**
 * Wo die Uebersicht einen Termin HEUTE fuehrt (#1457).
 *
 * `upcomingEvents` bringt seit #1457 auch, was vor heute begann und heute
 * noch laeuft - die Reise von gestern 18:00 bis morgen 12:00. Nach ihrem
 * Beginn stuende sie auf gestern und fiele aus Kachel, Heute-Blatt, Wand und
 * Familienkarte; mit ihrer Startzeit neben den heutigen Eintraegen log sie.
 * Hier bekommt sie deshalb den Tag heute und die Form, die der Kalender fuer
 * denselben Tag waehlt (agendaSegmentKind): endet sie heute, heisst es
 * „bis 12:00" (`until`), laeuft sie weiter, steht sie wie ganztaegig da.
 *
 * `day`     der Tag der Zeile (Haushaltszone)
 * `carried` begann vor heute und reicht in heute
 * `allDay`  ganztaegig oder ueber heute hinweg
 * `until`   das Ende, wenn ein mitgetragener Termin heute endet, sonst null
 */
export function overviewEventSpan(event: OverviewEvent | null | undefined, todayKey: string): EventSpan {
  const raw = String(event?.start_datetime || '');
  const allDay = Boolean(event?.all_day) || raw.length <= 10;
  const day = eventOccurrenceDateKey(event);
  if (!day || !todayKey || day >= todayKey || !eventReachesInto(event, todayKey, allDay)) {
    return { day, carried: false, allDay, until: null };
  }
  const end = String(event?.end_datetime || '');
  // Ein Ende um genau 00:00 schliesst den Tag davor (#804): bis Mitternacht
  // heisst „bis heute 24:00", nicht „laeuft morgen weiter".
  const endsToday = !allDay && end.length > 10 && (zonedDateKey(end) === todayKey
    || householdStamp(end) === `${addLocalDays(todayKey, 1)}T00:00`);
  return { day: todayKey, carried: true, allDay: allDay || !endsToday, until: endsToday ? end : null };
}

/** Reicht der Termin ueber die Mitternacht vor `dayKey` hinaus? Ganztaegig inklusiv, wie im Kalender. */
function eventReachesInto(event: OverviewEvent | null | undefined, dayKey: string, allDay: boolean) {
  const raw = String(event?.start_datetime || '');
  if (allDay) {
    const startKey = raw.slice(0, 10);
    const endKey = event?.end_datetime ? String(event.end_datetime).slice(0, 10) : startKey;
    return (endKey > startKey ? endKey : startKey) >= dayKey;
  }
  const endStamp = householdStamp(String(event?.end_datetime || raw));
  return endStamp !== '' && endStamp > `${dayKey}T00:00`;
}

/** Die Zeitangabe eines Termins auf der Uebersicht: „bis 12:00", „Ganztaegig" oder der Beginn. */
export function overviewEventTime(event: OverviewEvent, span: EventSpan) {
  if (span.until) return t('dashboard.todayUntil', { time: formatTime(span.until) });
  if (span.allDay) return t('dashboard.allDay');
  return formatTime(event.start_datetime);
}

/**
 * Der Name des Kalenders, zu dem ein Termin gehoert - oder leer (#1698).
 *
 * `source_calendar_name` VOR `cal_name`, dieselbe Reihenfolge wie im
 * Kalendermodul (calendar.js): `cal_name` kommt ueber die Verknuepfung des
 * schon synchronisierten Termins und fehlt, solange ein neu angelegter Termin
 * noch auf seinen Upload wartet; waehrend eines ausstehenden Umzugs nennt er
 * noch den alten Kalender. `source_calendar_name` nennt in beiden Faellen das
 * Ziel, das der Mensch gewaehlt hat.
 */
export function eventCalendarName(event: OverviewEvent | null | undefined) {
  return String(event?.source_calendar_name ?? '').trim() || String(event?.cal_name ?? '').trim();
}

/**
 * Das Ende eines Termins fuer die WAND (#1698, D#988), fertig formatiert -
 * oder leer, wenn die Zeile beim Beginn allein bleibt. Die Wand schreibt es
 * hinter die Zeitangabe, die `overviewEventTime` liefert: Beginn UND Ende.
 *
 * „Frueh 6:00" sagt, wann die Schicht anfaengt; an der Wand will man wissen,
 * wann sie vorbei ist. Wo `overviewEventTime` schon etwas anderes als den
 * Beginn nennt („bis 12:00", „Ganztaegig"), bleibt es dabei - das Ende steht
 * dort schon, oder es gibt keins.
 *
 * KEINE SPANNE OHNE ECHTES ENDE: fehlt es, liegt es nicht nach dem Beginn, oder
 * liegt es einen ganzen Tag oder mehr danach, bleibt der Beginn allein. „22:00
 * - 06:00" liest jeder als die Nacht; „18:00 - 12:00" fuer eine Reise bis
 * uebermorgen laese sich wie ein Fehler.
 *
 * „EIN TAG ODER MEHR" IST EINE FRAGE AN DIE WANDUHR, NICHT AN DIE STOPPUHR.
 * Verglichen werden die Stempel des Haushalts: das Ende gegen den Beginn am
 * Folgetag zur selben Uhrzeit. Hier standen zuerst Millisekunden
 * (`new Date(end) - new Date(start) >= 24 h`), und das war zweimal falsch: in
 * der Nacht der Zeitumstellung hat der Tag 23 Stunden, Samstag 22:00 bis
 * Sonntag 22:00 las sich als „22:00 - 22:00"; und `new Date('…T22:00')` liest
 * die Ziffern in der Zone des GERAETS, die Antwort hing also am Tablett statt
 * am Haushalt (dieselbe Falle wie #1534).
 *
 * Der Bindestrich ist dieselbe Form wie bei den Schichten des Blatts
 * (utils/today-sheet.js).
 */
export function wallEventEnd(event: OverviewEvent | null | undefined, span: EventSpan) {
  if (span.until || span.allDay) return '';
  const end = String(event?.end_datetime || '');
  // Ein Ende ohne Uhrzeit ('YYYY-MM-DD') ist kein Ende einer Spanne. Der
  // Riegel steht HIER und nicht im Stempel: `householdStamp('2026-09-25')`
  // liest Mitternacht, und aus „18:00 bis zum 25." wuerde „18:00 - 00:00" -
  // eine Uhrzeit, die niemand eingetragen hat.
  if (end.length <= 10) return '';
  const startStamp = householdStamp(String(event?.start_datetime || ''));
  const endStamp = householdStamp(end);
  if (!startStamp || !endStamp || endStamp <= startStamp) return '';
  const dayLater = `${addLocalDays(startStamp.slice(0, 10), 1)}${startStamp.slice(10)}`;
  if (endStamp >= dayLater) return '';
  return formatTime(end);
}
