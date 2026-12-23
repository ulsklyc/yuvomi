/**
 * Modul: Wochenstreifen (Dashboard, Kalender-Widget in 2x1)
 * Zweck: Aus einer Terminliste das Modell von sieben Tagen ab heute machen -
 *        je Tag die Punkte der Zeittermine, dazu die Baender der ganztaegigen
 *        und mehrtaegigen Termine mit ihrer Spur. Rein: kein DOM, kein t(),
 *        damit die Tageszuordnung ohne Browser pruefbar ist.
 * Abhaengigkeiten: ./timezone.js, ./event-color.js
 * Guards: test/test-dashboard-week.js, test/test-calendar.js (packLanes)
 *
 * DER TAG KOMMT AUS DER ANZEIGEZONE, nie aus dem Geraet. In `start_datetime`
 * liegen zwei Formen in einer Spalte (zonenlose Wanduhrzeit und Instants mit
 * Zone, siehe utils/timezone.js); `zonedFields` liest die erste und rechnet die
 * zweite um. Ein Umweg ueber `new Date()` und `getDate()` haette einen
 * synchronisierten Termin um 23:30 Haushaltszeit auf dem Telefon eines
 * Reisenden auf den Folgetag gelegt - der Fehler, den `eventOccurrenceDateKey`
 * in pages/dashboard.js bis zu diesem Streifen hatte.
 *
 * DIE REGELN FUER „WELCHE TAGE BELEGT EIN TERMIN" SIND DIE DES KALENDERS
 * (pages/calendar/filters-model.ts: eventEndDate, isAllDayLike, spansFullDayOrLonger), hier
 * nachgebaut statt importiert, weil jene Datei eine ganze Seite ist. Wer dort
 * eine Regel aendert, prueft sie hier:
 *   - ganztaegig speichert sein Ende INKLUSIV (Reise 07.-09.09. endet
 *     '2026-09-09T00:00'),
 *   - ein Zeittermin, der exakt um Mitternacht endet, belegt den Folgetag
 *     nicht (#804),
 *   - ein Band wird ein Termin erst ab 24 Stunden ueber mehrere Tage; ein
 *     kurzer Nachttermin ist an beiden Tagen ein Punkt (#1313).
 */

import { zonedFields, displayTimeZone } from '../shared/timezone.ts';
import { resolveEventColor } from '../shared/event-color.ts';
import type { EventColorSource } from '../shared/event-color.ts';

interface WeekStripEvent extends EventColorSource {
  id?: number | string | null;
  title?: string | null;
  start_datetime?: string | null;
  end_datetime?: string | null;
  all_day?: boolean | number | null;
}

interface EventDaySpan {
  startKey: string;
  endKey: string;
  band: boolean;
  startMinutes: number;
}

interface WeekStripDot {
  id?: number | string | null;
  color: string;
  title: string;
}

interface WeekStripBand {
  id?: number | string | null;
  color: string;
  title: string;
  startIndex: number;
  endIndex: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
  lane: number;
}

interface WeekStripDay {
  key: string;
  index: number;
  isToday: boolean;
  weekday: number;
  dayOfMonth: number;
  dots: WeekStripDot[];
  more: number;
  count: number;
  titles: string[];
}

interface WeekStripModel {
  days: WeekStripDay[];
  bands: WeekStripBand[];
  laneCount: number;
}

interface StripEntry {
  id?: number | string | null;
  color: string;
  title: string;
  first: number;
  last: number;
  startMinutes: number;
  startKey: string;
  endKey: string;
}

export const WEEK_STRIP_DAYS = 7;
export const WEEK_STRIP_MAX_DOTS = 6;
export const WEEK_STRIP_MAX_LANES = 2;

const DAY_MS = 86400000;
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 'YYYY-MM-DD' -> ms der UTC-Mitternacht; reine Feldarithmetik, kein Zeitpunkt. */
function keyMs(key: string | null | undefined): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key ?? ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
}

function shiftKey(key: string, days: number): string {
  const ms = keyMs(key);
  if (!Number.isFinite(ms)) return key;
  const d = new Date(ms + days * DAY_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((keyMs(b) - keyMs(a)) / DAY_MS);
}

/** Tag und Minute eines gespeicherten Werts in der Anzeigezone. */
function wall(value: string | null | undefined, timeZone: string | null): { key: string; minutes: number } | null {
  const f = zonedFields(value, timeZone);
  if (!f) return null;
  return { key: `${f.year}-${pad2(f.month)}-${pad2(f.day)}`, minutes: f.hour * 60 + f.minute };
}

/**
 * Welche Tage belegt ein Termin, und ist er ein Band?
 * @returns
 */
export function eventDaySpan(event: WeekStripEvent | null | undefined, timeZone: string | null = displayTimeZone()): EventDaySpan | null {
  const startRaw = String(event?.start_datetime ?? '');
  if (!startRaw) return null;
  const allDay = Boolean(event!.all_day) || !startRaw.includes('T');
  const endRaw = event!.end_datetime ? String(event!.end_datetime) : '';

  if (allDay) {
    // Ganztaegig ist ein Kalendertag, kein Zeitpunkt: gelesen wird das Datum,
    // nie umgerechnet - auch dann nicht, wenn ein Import es mit 'T00:00Z'
    // gespeichert hat.
    const startKey = startRaw.slice(0, 10);
    const endCandidate = endRaw ? endRaw.slice(0, 10) : startKey;
    const endKey = endCandidate > startKey ? endCandidate : startKey;
    if (!Number.isFinite(keyMs(startKey))) return null;
    return { startKey, endKey, band: true, startMinutes: -1 };
  }

  const start = wall(startRaw, timeZone);
  if (!start) return null;
  const end = endRaw ? wall(endRaw, timeZone) : null;
  let endKey = start.key;
  if (end && end.key > start.key) {
    endKey = end.minutes === 0 ? shiftKey(end.key, -1) : end.key;
    if (endKey < start.key) endKey = start.key;
  }
  const spanMinutes = end
    ? daysBetween(start.key, end.key) * 1440 + end.minutes - start.minutes
    : 0;
  const band = endKey !== start.key && spanMinutes >= 1440;
  return { startKey: start.key, endKey, band, startMinutes: start.minutes };
}

/**
 * Das Modell des Streifens.
 *
 * @param events   serialisierte Termine (auch expandierte Vorkommen)
 * @param fromKey  der erste Tag, 'YYYY-MM-DD' - „heute" des Haushalts
 * @param opts
 * @param opts.days
 * @param opts.maxDots   Punkte je Tag, der Rest zaehlt als `more`
 * @param opts.maxLanes  Spuren fuer Baender, der Rest zaehlt als `more`
 * @param opts.timeZone Anzeigezone; Standard wie ueberall
 * @returns
 */
export function buildWeekStrip(events: WeekStripEvent[] | null | undefined, fromKey: string, {
  days = WEEK_STRIP_DAYS,
  maxDots = WEEK_STRIP_MAX_DOTS,
  maxLanes = WEEK_STRIP_MAX_LANES,
  timeZone = displayTimeZone(),
}: { days?: number; maxDots?: number; maxLanes?: number; timeZone?: string | null } = {}): WeekStripModel {
  const dayList: WeekStripDay[] = Array.from({ length: days }, (_, index) => {
    const key = shiftKey(fromKey, index);
    const ms = keyMs(key);
    return {
      key,
      index,
      isToday: index === 0,
      weekday: new Date(ms).getUTCDay(),
      dayOfMonth: new Date(ms).getUTCDate(),
      dots: [],
      more: 0,
      count: 0,
      titles: [],
    };
  });
  const lastKey = dayList[dayList.length - 1]?.key ?? fromKey;

  const timed: StripEntry[] = [];
  const bandCandidates: StripEntry[] = [];
  for (const event of Array.isArray(events) ? events : []) {
    const span = eventDaySpan(event, timeZone);
    if (!span || span.endKey < fromKey || span.startKey > lastKey) continue;
    const first = Math.max(0, daysBetween(fromKey, span.startKey));
    const last = Math.min(days - 1, daysBetween(fromKey, span.endKey));
    const entry = {
      id: event.id,
      color: resolveEventColor(event),
      title: String(event.title ?? ''),
      first,
      last,
      startMinutes: span.startMinutes,
      startKey: span.startKey,
      endKey: span.endKey,
    };
    for (let i = first; i <= last; i++) {
      dayList[i].count++;
      if (entry.title) dayList[i].titles.push(entry.title);
    }
    (span.band ? bandCandidates : timed).push(entry);
  }

  // Punkte: in zeitlicher Reihenfolge, je Tag gedeckelt.
  timed.sort((a, b) => a.startKey.localeCompare(b.startKey) || a.startMinutes - b.startMinutes);
  for (const entry of timed) {
    for (let i = entry.first; i <= entry.last; i++) {
      const day = dayList[i];
      if (day.dots.length < maxDots) day.dots.push({ id: entry.id, color: entry.color, title: entry.title });
      else day.more++;
    }
  }

  // Baender: das frueheste und bei Gleichstand das laengste zuerst in die
  // niedrigste freie Spur - dieselbe Packung wie die Ganztagszeile und der
  // Monat im Kalender (packLanes()).
  bandCandidates.sort((a, b) => a.first - b.first || (b.last - b.first) - (a.last - a.first));
  const { lanes, laneCount } = packLanes(bandCandidates, { maxLanes });
  const bands: WeekStripBand[] = [];
  bandCandidates.forEach((entry, index) => {
    const lane = lanes[index];
    if (lane === -1) {
      for (let i = entry.first; i <= entry.last; i++) dayList[i].more++;
      return;
    }
    bands.push({
      id: entry.id,
      color: entry.color,
      title: entry.title,
      startIndex: entry.first,
      endIndex: entry.last,
      continuesBefore: entry.startKey < fromKey,
      continuesAfter: entry.endKey > lastKey,
      lane,
    });
  });

  return { days: dayList, bands, laneCount };
}

/**
 * DIE EINE SPURPACKUNG FUER BAENDER - Wochenstreifen der Uebersicht, die
 * Ganztagszeile der Woche und der Monat im Kalender (Re-Kritik 2026-09-25).
 * Vorher stand sie nur hier; der Kalender zeichnete mehrtaegige Termine als
 * Einzelstuecke je Tag und brauchte keine.
 *
 * Nimmt Spannen `{ first, last }` (Spaltenindizes, inklusiv) in der
 * Reihenfolge, in der sie Vorrang haben - die Sortierung ist Sache des
 * Aufrufers - und legt jede in die niedrigste Spur, deren letzte Spanne vor
 * ihr endet. Rein und stabil: gleiche Eingabe, gleiche Spuren.
 *
 * @param spans
 * @param opts  mehr Spuren gibt es nicht; wer keinen
 *   Platz findet, bekommt -1 (der Aufrufer zaehlt ihn als „weitere")
 * @returns
 */
export function packLanes<T extends { first: number; last: number }>(spans: T[], { maxLanes = Infinity }: { maxLanes?: number } = {}): { lanes: number[]; laneCount: number } {
  const laneEnds: number[] = [];
  const lanes = spans.map(({ first, last }) => {
    let lane = laneEnds.findIndex((end) => end < first);
    if (lane === -1 && laneEnds.length < maxLanes) lane = laneEnds.length;
    if (lane !== -1) laneEnds[lane] = last;
    return lane;
  });
  return { lanes, laneCount: laneEnds.length };
}
