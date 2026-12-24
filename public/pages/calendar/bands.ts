/**
 * Multi-day events drawn as bands across a row of days.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { packLanes } from '/utils/week-strip.ts';
import { clockText } from '/utils/date-format.ts';
import { localDate } from './dates.ts';
import { daysBetween, eventEndDate, eventsOnDay, isAllDayLike, isMultiDayEvent } from './filters-model.ts';
import type { CalendarEvent } from './state.ts';

// --------------------------------------------------------
// Mehrtaegige Termine als Baender (Re-Kritik 2026-09-25, P2)
//
// „Städtereise" 13.-15.10. stand im Monat als drei gleiche Chips und in der
// Ganztagszeile der Woche als drei Chips a 128px, jeder mit Icon und Avataren,
// ohne Anschluss; der Screenreader hoerte dreimal „Ganztaegig". Die
// Uebersichtskachel (utils/week-strip.ts) zeichnete dieselben Termine laengst
// als Baender. Jetzt tut es der Kalender auch, mit derselben Spurpackung
// (packLanes()): EIN Balken je Wochenzeile, Titel und Glyphen einmal, am echten
// Anfang die Kante, ueber die Zeile hinaus ein offenes Ende.
// --------------------------------------------------------

/**
 * Wird dieser Termin als Band gezeichnet? Dieselbe Regel wie die Ganztagszeile
 * (isAllDayLike()) und der Wochenstreifen der Uebersicht: mehrere Kalendertage
 * UND ganztaegig oder mindestens 24 Stunden. Ein kurzer Nachttermin
 * (22:00-01:30) bleibt an beiden Tagen ein eigener Eintrag (#1313).
 */
export function isBandEvent(ev: CalendarEvent): boolean {
  return Boolean(ev?.start_datetime) && isMultiDayEvent(ev) && isAllDayLike(ev);
}

/** Als Markierung gesetzt (#2501): ein schmales Band, kein Chip, nicht in "+N". */
export function isMarkerEvent(ev: CalendarEvent | null | undefined): boolean {
  return Boolean(ev?.is_marker);
}

/**
 * Der wievielte Tag eines mehrtaegigen Termins ist `dayStr`? `{ day, count }`
 * (1-basiert), oder null fuer eintaegige Termine und Tage ausserhalb. Gezaehlt
 * werden die Tage, auf denen der Termin im Raster steht (eventEndDate(), #804).
 */
export function multiDayPosition(ev: CalendarEvent, dayStr: string): { day: number; count: number } | null {
  if (!isMultiDayEvent(ev)) return null;
  const start = localDate(ev.start_datetime);
  const count = daysBetween(start, eventEndDate(ev)) + 1;
  const day = daysBetween(start, dayStr) + 1;
  return day >= 1 && day <= count ? { day, count } : null;
}

/** „Tag 2 von 3", oder '' - Tagesliste, Agenda, Monatszelle und Tagesansicht. */
export function multiDayPositionText(ev: CalendarEvent, dayStr: string): string {
  const pos = multiDayPosition(ev, dayStr);
  return pos ? t('calendar.multiDayPosition', { day: pos.day, total: pos.count }) : '';
}

/**
 * Eine Tagesspanne zum Vorlesen: „13. bis 15. Oktober", „30. Oktober bis
 * 2. November", ueber den Jahreswechsel mit Jahr.
 *
 * Die Verdichtung (Monat nur einmal) kommt aus `Intl.DateTimeFormat`
 * `formatRangeToParts`, das Bindewort aus der Locale: der Bereichstrenner der
 * Locale ist ein Gedankenstrich, und den liest nicht jeder Screenreader als
 * „bis" - und in UI-Text gehoert er ohnehin nicht (CLAUDE.md). Gregorianisch,
 * weil das Raster gregorianisch ist (`fa` formatierte sonst persische Monate
 * neben gregorianischen Ziffern); in UTC, weil ein Tagesschluessel ein
 * Kalendertag ist und kein Zeitpunkt.
 */
const RANGE_DASH = /^(.*?)\s*[\u2012\u2013\u2014\u2015~\uff5e-]\s*(.*)$/s;

export function spokenDateSpan(fromKey: string, toKey: string): string {
  const utc = (key: string): Date => {
    const [y, m, d] = String(key).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  };
  const opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', timeZone: 'UTC', calendar: 'gregory' };
  if (String(fromKey).slice(0, 4) !== String(toKey).slice(0, 4)) opts.year = 'numeric';
  let fmt: Intl.DateTimeFormat;
  try { fmt = new Intl.DateTimeFormat(getLocale(), opts); }
  catch { fmt = new Intl.DateTimeFormat(undefined, opts); }
  const a = utc(fromKey);
  const b = utc(toKey);
  if (typeof fmt.formatRangeToParts === 'function') {
    const parts = fmt.formatRangeToParts(a, b);
    const sep = parts.findIndex((part, i) => part.type === 'literal' && part.source === 'shared'
      && parts.slice(0, i).some((p) => p.source === 'startRange')
      && parts.slice(i + 1).some((p) => p.source === 'endRange'));
    const split = sep === -1 ? null : RANGE_DASH.exec(parts[sep].value);
    if (split) {
      const text = (list: Intl.DateTimeRangeFormatPart[]) => list.map((p) => p.value).join('');
      return t('calendar.dateSpanSpoken', {
        from: `${text(parts.slice(0, sep))}${split[1]}`.trim(),
        to: `${split[2]}${text(parts.slice(sep + 1))}`.trim(),
      });
    }
  }
  return t('calendar.dateSpanSpoken', { from: fmt.format(a), to: fmt.format(b) });
}

/**
 * Die Baender einer Zeile aufeinanderfolgender Tage - eine Wochenzeile des
 * Monats oder die Spalten der Woche.
 *
 * Je Termin ein Segment mit seinen Spalten (`first`/`last`, inklusiv, auf die
 * Zeile geklammert) und seinen offenen Enden (`continuesBefore`/`After`: der
 * Termin laeuft ueber die Zeile hinaus). Die Spur vergibt packLanes(), stabil
 * nach dem ECHTEN Anfang und bei Gleichstand der echten Laenge - nicht nach
 * der geklammerten Spalte, damit zwei Termine, die aus der Vorwoche kommen,
 * in jeder Zeile dieselbe Reihenfolge haben.
 *
 * `depth[i]` ist die Zahl der Spuren, die an Tag i belegt sind (hoechste Spur
 * plus eins): so viel Platz haelt die Monatszelle ueber ihren eigenen Chips
 * frei. `events` sind die Termin-OBJEKTE der Baender - die Zelle laesst sie aus
 * ihren Chips weg, zaehlt und nennt sie aber weiter.
 */
function packSegments(days: string[], eventsFor: (dateStr: string) => CalendarEvent[], include: (ev: CalendarEvent) => boolean) {
  const rowStart = days[0];
  const rowEnd = days[days.length - 1];
  const events = new Set<CalendarEvent>();
  for (const day of days) {
    for (const ev of eventsFor(day)) if (include(ev)) events.add(ev);
  }
  const entries = [...events].map((ev) => {
    const startKey = localDate(ev.start_datetime);
    const endKey = eventEndDate(ev);
    return {
      ev, startKey, endKey,
      first: Math.max(0, daysBetween(rowStart, startKey)),
      last: Math.min(days.length - 1, daysBetween(rowStart, endKey)),
      continuesBefore: startKey < rowStart,
      continuesAfter: endKey > rowEnd,
    };
  });
  entries.sort((x, y) => x.startKey.localeCompare(y.startKey)
    || daysBetween(y.startKey, y.endKey) - daysBetween(x.startKey, x.endKey));
  const { lanes, laneCount } = packLanes(entries);
  const bands = entries.map((entry, i) => ({ ...entry, lane: lanes[i] }));
  const depth = days.map((_, col) => bands.reduce(
    (max, band) => (band.first <= col && col <= band.last ? Math.max(max, band.lane + 1) : max), 0));
  return { bands, laneCount, depth, events };
}

export function bandSegments(days: string[], eventsFor: (dateStr: string) => CalendarEvent[] = eventsOnDay) {
  return packSegments(days, eventsFor, (ev) => isBandEvent(ev) && !isMarkerEvent(ev));
}

export function markerBandSegments(days: string[], eventsFor: (dateStr: string) => CalendarEvent[] = eventsOnDay) {
  return packSegments(days, eventsFor, (ev) => Boolean(ev?.start_datetime) && isMarkerEvent(ev));
}

/**
 * Was ein Band zum Vorlesen sagt, nach dem Zeitteil der Agenda-Zeile: die
 * Spanne („13. bis 15. Oktober"), bei einem Zeittermin Anfang und Ende, und
 * „Fortsetzung", wenn dieses Stueck nicht am Anfang des Termins steht.
 */
export function bandSpokenWhen(ev: CalendarEvent, { continued = false }: { continued?: boolean } = {}): string {
  const timed = !ev.all_day && ev.start_datetime.includes('T');
  return [
    spokenDateSpan(localDate(ev.start_datetime), eventEndDate(ev)),
    timed ? t('calendar.spanFrom', { time: clockText(ev.start_datetime) }) : '',
    timed && ev.end_datetime ? t('calendar.spanUntil', { time: clockText(ev.end_datetime) }) : '',
    continued ? t('calendar.bandContinued') : '',
  ].filter(Boolean).join(', ');
}

/**
 * Das dezente Fortsetzungszeichen am offenen Ende eines Bands. Ein Chevron in
 * der Tinte des Titels, gespiegelt in RTL (calendar.css) - die offene Kante
 * allein ist bei 3px Radius zu leise, das Zeichen allein waere es ohne sie.
 */
export function bandContinuationHtml(side: 'before' | 'after'): string {
  return `<i data-lucide="${side === 'before' ? 'chevron-left' : 'chevron-right'}" class="cal-band__cont cal-band__cont--${side}" aria-hidden="true"></i>`;
}

export function bandClasses(base: string, { continuesBefore, continuesAfter }: { continuesBefore: boolean; continuesAfter: boolean }): string {
  return [base, 'cal-band', continuesBefore ? 'cal-band--before' : '', continuesAfter ? 'cal-band--after' : '']
    .filter(Boolean).join(' ');
}
