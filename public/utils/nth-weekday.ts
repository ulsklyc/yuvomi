/**
 * Modul: Monatlich am n-ten Wochentag (#2876)
 * Zweck: Die Wahl "dritter Sonntag" lesen, aus einem Datum vorschlagen und in
 *        Daten umrechnen. DOM-frei; Keys rein, Keys raus, ohne Zonen.
 * Abhaengigkeiten: shared/date.ts
 */

import { toLocalDateKey } from '../shared/date.ts';

export const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** 1. bis 4. und letzter (-1) - der Umfang, den server/services/recurrence.js rechnet. */
export const NTH_ORDINALS = [1, 2, 3, 4, -1];

export interface NthWeekday {
  ordinal: number;
  weekday: string;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Jahr, Monat (0-basiert) und Tag eines Keys; null, wenn es den Tag nicht gibt. */
function partsOf(dateKey: string | null | undefined) {
  const match = DATE_KEY.exec(String(dateKey ?? ''));
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const date = new Date(year, month, day);
  if (date.getMonth() !== month || date.getDate() !== day) return null;
  return { year, month, day, weekday: date.getDay() };
}

/**
 * Die Wahl, die eine Regel traegt: "BYDAY=3SU" oder, wie Fremdkalender es auch
 * schreiben, "BYDAY=SU;BYSETPOS=3". Alles andere ist null und bleibt dem
 * Formular fremd. Dieselbe Grenze wie `bydayOrdinal` im Server.
 */
export function parseNthWeekday(rule: string | null | undefined): NthWeekday | null {
  const parts = new Map(String(rule ?? '').replace(/^RRULE:/i, '').split(';')
    .map((segment) => segment.split('=', 2))
    .map(([key, value]) => [key!.toUpperCase(), (value ?? '').trim().toUpperCase()]));
  if (parts.get('FREQ') !== 'MONTHLY') return null;
  if (['BYMONTHDAY', 'BYMONTH', 'BYYEARDAY', 'BYWEEKNO'].some((key) => parts.has(key))) return null;
  const day = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(parts.get('BYDAY') ?? '');
  if (!day) return null;
  const setPos = parts.get('BYSETPOS');
  if (day[1] && setPos !== undefined) return null;
  const ordinal = Number(day[1] ?? setPos);
  return NTH_ORDINALS.includes(ordinal) ? { ordinal, weekday: day[2]! } : null;
}

/**
 * Der Vorschlag zu einem Datum: sein Wochentag und die wievielte Woche. Eine
 * fuenfte gibt es nicht in jedem Monat, sie heisst "letzter". `preferLast`
 * entscheidet am vierten, der zugleich der letzte ist.
 */
export function nthWeekdayOf(dateKey: string | null | undefined, preferLast = false): NthWeekday | null {
  const date = partsOf(dateKey);
  if (!date) return null;
  const week = Math.ceil(date.day / 7);
  const isLast = date.day + 7 > new Date(date.year, date.month + 1, 0).getDate();
  return { ordinal: week > 4 || (preferLast && isLast) ? -1 : week, weekday: WEEKDAY_CODES[date.weekday]! };
}

/** Der Tag der Wahl im Monat; `month` 0-basiert und darf ueberlaufen. */
export function nthWeekdayKey(year: number, month: number, { ordinal, weekday }: NthWeekday): string {
  const target = WEEKDAY_CODES.indexOf(weekday);
  let day: number;
  if (ordinal === -1) {
    const last = new Date(year, month + 1, 0);
    day = last.getDate() - ((last.getDay() - target + 7) % 7);
  } else {
    day = 1 + ((target - new Date(year, month, 1).getDay() + 7) % 7) + (ordinal - 1) * 7;
  }
  return toLocalDateKey(new Date(year, month, day));
}

/** Der erste Termin ab `dateKey`, wie `nextOccurrence` im Server ihn findet. */
export function firstNthWeekdayFrom(dateKey: string, nth: NthWeekday, interval = 1): string | null {
  const date = partsOf(dateKey);
  if (!date) return null;
  const sameMonth = nthWeekdayKey(date.year, date.month, nth);
  return sameMonth >= dateKey ? sameMonth : nthWeekdayKey(date.year, date.month + interval, nth);
}

/** Trifft die Wahl diesen Tag? */
function matchesNthWeekday(nth: NthWeekday, dateKey: string): boolean {
  const date = partsOf(dateKey);
  return !!date && nthWeekdayKey(date.year, date.month, nth) === dateKey;
}

/**
 * Das Startdatum wandert: eine Wahl, die den alten Start traf, zieht auf den
 * neuen mit. Eine, die ihn nicht traf, hat jemand so gewollt und bleibt.
 */
export function followNthWeekday(nth: NthWeekday, oldKey: string, newKey: string): NthWeekday {
  if (matchesNthWeekday(nth, newKey) || !matchesNthWeekday(nth, oldKey)) return nth;
  return nthWeekdayOf(newKey, nth.ordinal === -1) ?? nth;
}
