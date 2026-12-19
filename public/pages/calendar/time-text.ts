/**
 * Clock times of events and grid slots, as text and as minutes.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { assignLanesByPerson, memberRank } from '/utils/overlap-lanes.js';
import { nowFields } from '/shared/timezone.ts';
import { clockText, timeSpanText } from '/utils/date-format.js';
import { state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { measuredHourHeight } from './constants.ts';
import { addDays, localDate, localTime, pad, timeToMinutes } from './dates.ts';
import { agendaSegmentKind } from './filters-model.ts';

/**
 * Blöcke einer Rasterspalte in der Reihenfolge ihrer Uhrzeit - Schichten und
 * Termine gemischt. Die DOM-Reihenfolge IST die Tab-Reihenfolge: vorher
 * standen erst alle Schichten, dann die Termine in Ladereihenfolge, und Tab
 * sprang im Tag vor und zurück.
 */
export function chronological(items: Array<{ range: { start: number; end: number }; html: () => string }>): string {
  return [...items]
    .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end)
    .map((item) => item.html())
    .join('');
}

// MORNING_HOUR, EARLY_HOUR und alignedHourScroll() stehen im geteilten
// Zeitraster (utils/time-grid.js): dieselbe Regel gilt im Schichtplan.

/**
 * EIN ZEITFORMAT FUER DEN GANZEN KALENDER (Critique 2026-09-24, P2).
 *
 * Hier standen drei: im Raster ohne Leerzeichen mit Gedankenstrich, in der
 * Agenda mit Gedankenstrich und „Uhr", in der Detailansicht „10:00 Uhr -
 * 11:30 Uhr" - dieselbe Spanne in drei Schreibweisen, zwei davon mit dem
 * Gedankenstrich, den die Projektregel nicht kennt (test-calendar.js prueft,
 * dass er in dieser Datei nicht zurueckkommt). Jetzt gibt es eine: „17:00 - 18:30", der Trenner aus
 * `calendar.dayRangeLabel` (derselbe Key wie der Zeitraum im Tageskopf), die
 * Uhrzeiten aus formatTime() (12 Stunden, Ziffern und Trenner der Locale).
 *
 * Das Suffix („Uhr" im Deutschen, leer in den meisten Sprachen und im
 * 12-Stunden-Format) steht EINMAL am Ende der Spanne, nicht an jeder Uhrzeit.
 * `suffix: false` ist die Rasterfassung: im Zeitraster steht der Block an
 * seiner Uhrzeit, und jedes Zeichen fehlt dem Titel daneben. Liste,
 * Detailansicht, Schichtdetail und die gesprochenen Namen der Bloecke tragen
 * es - ein Termin klingt in jeder Ansicht gleich.
 *
 * Seit R23 (D11) wohnen withTimeSuffix/clockText/timeSpanText in
 * utils/date-format.js: der Schichtplan, die Haushaltshilfe und die Uebersicht
 * schreiben ihre Spannen jetzt mit derselben Regel.
 */

/**
 * Die Uhrzeit eines Termins fuer den Tag, auf dem er steht - in Raster
 * (`suffix: false`) und Liste dieselbe Antwort.
 *
 * Dieselbe Frage, die die Agenda laengst stellte: agendaSegmentKind() sagt, ob
 * dieser Tag der Anfang, das Ende oder der ganze Termin ist. 'start' bekommt
 * `calendar.spanFrom` mit der START zeit, 'end' `calendar.spanUntil` mit der
 * END zeit, alles andere den vollen Bereich. 'all-day' und 'middle' fragt die
 * Liste vorher selbst ab (dort steht „Ganztaegig"); im Raster kommen sie nicht
 * an (siehe gridTimeText()).
 */
export function eventTimeText(ev: CalendarEvent, dayStr: string | null | undefined, { suffix = true }: { suffix?: boolean } = {}): string {
  const kind = dayStr ? agendaSegmentKind(ev, dayStr) : 'single';
  if (kind === 'start') return t('calendar.spanFrom',  { time: clockText(ev.start_datetime, { suffix }) });
  if (kind === 'end')   return t('calendar.spanUntil', { time: clockText(ev.end_datetime, { suffix }) });
  return timeSpanText(ev.start_datetime, ev.end_datetime, { suffix });
}

/**
 * Der Zeit-Text eines Blocks im Zeitraster - fuer den Tag, auf dem er steht.
 * eventTimeText() in der Rasterfassung (ohne Suffix).
 *
 * Ohne die Tagesfrage trug ein Nacht-Termin in BEIDEN Spalten "22:00-01:30", obwohl er in
 * der zweiten um Mitternacht beginnt und um 01:30 vorbei ist - der Text nannte
 * dort einen Abend, den dieser Tag nicht hat (#1313, aus dem PR-Review).
 * Raster und Agenda beantworten damit dieselbe Frage ueber denselben Tag
 * gleich.
 *
 * 'all-day' und 'middle' erreichen das Raster nicht: was hier landet, dauert
 * weniger als 24 Stunden (isAllDayLike()) und beruehrt darum hoechstens zwei
 * Kalendertage. Sie fallen wie 'single' auf den vollen Bereich zurueck -
 * dasselbe, was ohne `dayStr` gilt.
 */
export function gridTimeText(ev: CalendarEvent, dayStr: string | null | undefined): string {
  return eventTimeText(ev, dayStr, { suffix: false });
}

/**
 * Nur die Startzeit eines Blocks - die schmale Fassung der vollen
 * Telefonwoche, wo „08:30 - 15:00" in eine 47px-Spalte nicht passt. Der Schwanz
 * eines Termins vom Vortag nennt weiter sein Ende („bis 01:30"); Ende und
 * volle Spanne stehen im gesprochenen Namen und im Tooltip des Blocks.
 */
export function gridStartTimeText(ev: CalendarEvent, dayStr: string | null | undefined): string {
  const kind = dayStr ? agendaSegmentKind(ev, dayStr) : 'single';
  if (kind === 'end') return t('calendar.spanUntil', { time: clockText(ev.end_datetime, { suffix: false }) });
  return clockText(ev.start_datetime, { suffix: false });
}

/**
 * Addiert eine Minutendauer auf eine Datum/Zeit-Kombination und trägt den
 * Überlauf über Mitternacht auf das Datum über.
 * @returns {{ date: string, time: string }} lokaler Datums-Key (YYYY-MM-DD) + HH:MM
 */
export function addDurationToDateTime(dateKey: string, timeStr: string, minutes: number): { date: string; time: string } {
  const total    = timeToMinutes(timeStr) + Math.max(0, minutes);
  const dayShift = Math.floor(total / (24 * 60));
  const dayMins  = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
  return {
    date: dayShift ? addDays(dateKey, dayShift) : dateKey,
    time: `${pad(Math.floor(dayMins / 60))}:${pad(dayMins % 60)}`,
  };
}

/** Minuten seit Mitternacht - der Bezug jeder Now-Linie. */
export function nowMinutes() {
  // Die Uhr des Haushalts (#829 Teil 3): sonst steht die Jetzt-Linie auf einem
  // Geraet in einer anderen Zone um deren Offset daneben - im selben Raster, in
  // dem die Termine bereits der Haushaltszone folgen.
  const { hour, minute } = nowFields();
  return hour * 60 + minute;
}

/** Berechnet die geklickte Uhrzeit (auf 30-Minuten gerundet) aus einem Click-Event
 *  relativ zum übergebenen Spalten-Element. Die Stundenhöhe wird an der Spalte
 *  gemessen (sie ist immer 24 Stunden hoch), nicht aus einer Zahl in dieser Datei
 *  gelesen - so stimmt der Treffer auch in der dichteren Tagesansicht. */
export function clickedTime(e: MouseEvent, colEl: Element): string {
  const rect = colEl.getBoundingClientRect();
  const hourHeight = measuredHourHeight(colEl);
  if (!hourHeight) return '09:00';
  const yOffset = Math.max(0, e.clientY - rect.top);
  const totalMinutes = Math.round((yOffset / hourHeight) * 60 / 30) * 30;
  const clamped = Math.min(Math.max(totalMinutes, 0), 23 * 60 + 30);
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}

/**
 * Zeit-Fenster eines Termins in Minuten seit Mitternacht - geklammert auf den
 * Tag, für den gefragt wird.
 *
 * `dayStr` ist der gerenderte Kalendertag. Ein Termin, der vor ihm begonnen
 * hat, startet in dieser Spalte um Mitternacht; einer, der nach ihm endet,
 * läuft bis zum Tagesende. Das ist dieselbe Arithmetik, die
 * scheduleBlockTimeRange() für eine Nachtschicht fährt (Ende nicht nach dem
 * Start heißt „geht über Mitternacht", Dauer bis `24 * 60`), nur aus
 * start_datetime/end_datetime statt aus dem Schichttyp (#1313).
 *
 * Ohne `dayStr` bleibt es beim ungeklammerten Fenster - der Aufrufer, der
 * keinen Tag nennt, fragt nach dem Termin, nicht nach seinem Anteil an einem
 * Tag.
 *
 * "ENDET SPAETER" FRAGT DEN ECHTEN ENDTAG, NICHT eventEndDate() (#1607).
 * eventEndDate() zieht ein Ende um exakt 00:00 auf den Vortag - richtig fuer
 * die Frage, auf welchen Tagen der Termin STEHT (#804), falsch fuer die Frage,
 * wie lang er an diesem Tag ist: 23:00-00:00 galt damit als "endet heute um
 * 00:00", also 0 Minuten, also vor dem Start, und stand als Strich von der
 * Mindesthoehe im Raster. Mitternacht am Folgetag ist das Tagesende. Fuer
 * jedes andere Ende sind beide Tage derselbe.
 */
export function timeRangeForEvent(ev: CalendarEvent, dayStr: string | null = null): { start: number; end: number } {
  const beginntFrueher = !!dayStr && dayStr > localDate(ev.start_datetime);
  const start = beginntFrueher ? 0 : timeToMinutes(localTime(ev.start_datetime));
  const endetSpaeter = !!dayStr && !!ev.end_datetime && dayStr < localDate(ev.end_datetime);
  const end = ev.end_datetime
    ? (endetSpaeter ? 24 * 60 : timeToMinutes(localTime(ev.end_datetime)))
    : start + 60;
  return {
    start,
    end: Math.max(end, start + 30),
  };
}

// `dayStr` reicht den gerenderten Tag bis in die Spanne durch: ein Termin über
// Mitternacht belegt in jeder Spalte nur seinen Anteil und zieht die
// Überlappungs-Gruppe des Nachbartags nicht auf (#1313).
// Schluessel ist das Termin-OBJEKT, nicht `ev.id`: zwei Vorkommen derselben Serie
// koennen an EINEM Tag liegen, seit ein kurzer Termin ueber Mitternacht ins Raster
// kommt (#1313). Bei einer taeglichen Nachtschicht 22:00-01:30 traegt der 15. den
// geklammerten Schwanz des 14. UND den Kopf des 15., und `expandRecurringEvents()`
// gibt keinem Vorkommen eine eigene id - beide tragen die der Serie. Mit `ev.id`
// schrieb der zweite Platz den ersten still tot, und der Schwanz wurde in voller
// Breite ueber den Termin gelegt, mit dem er sich die Spalte teilen muesste.
// Dieselbe Loesung wie in layoutScheduleBlocks() unten (#1043).
//
// WER NEBEN WEM STEHT, entscheidet die Person, nicht die Ankunft (#1633):
// assignLanesByPerson() gibt jeder Person der Gruppe ihre Spalte, in der
// Reihenfolge der Mitgliederliste. Der Rang wird hier nur GELESEN - der Index in
// `state.users`, so wie loadUsers() die Liste haelt. Wer die Liste anders reiht,
// reiht damit auch die Spalten; hier wird nichts sortiert. Die Personen eines
// Termins sind `assigned_users`, dieselbe Quelle wie Personenfilter und Farbe.
export function layoutOverlaps(events: CalendarEvent[], dayStr: string | null = null) {
  return assignLanesByPerson(events, {
    rangeFn: (ev: CalendarEvent) => timeRangeForEvent(ev, dayStr),
    peopleFn: (ev: CalendarEvent) => (ev.assigned_users ?? []).map((u) => u.id),
    rank: memberRank(state.users),
  } as Parameters<typeof assignLanesByPerson>[1]);
}
