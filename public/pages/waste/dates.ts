/**
 * Day-key arithmetic of the waste page: the n-th weekday anchor, the pickup label, the weekday of a day key.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { dateWithDistanceText } from '/utils/date-format.js';
import { todayKey, parseLocalDateKey, toLocalDateKey } from '/shared/date.js';
import { DAY_INDEX, WEEKDAY_CODES } from './constants.ts';

/** Same nth/last-weekday-of-month math as recurrence.js's own nthWeekdayOfMonth, for anchor pre-fill only.
 *  Rechnet auf LOKALEN Date-Feldern, damit das Ergebnis ohne Umweg ueber die
 *  UTC-Getter durch toLocalDateKey() zurueck zum Datums-Key darf - ein per
 *  Date.UTC gebautes Date liest toLocalDateKey westlich von UTC einen Tag
 *  frueher. Der Eingabe-Key kommt aus todayKey(), der Ausgabe-Key ist ein
 *  Kalendertag; Zonen kommen in dieser Rechnung nirgends vor. */
function nthWeekdayOfMonthLocal(year: number, month: number, weekday: number, ordinal: number) {
  if (ordinal === -1) {
    const last = new Date(year, month + 1, 0);
    const diff = (last.getDay() - weekday + 7) % 7;
    return new Date(year, month, last.getDate() - diff);
  }
  const first = new Date(year, month, 1);
  const diff = (weekday - first.getDay() + 7) % 7;
  return new Date(year, month, 1 + diff + (ordinal - 1) * 7);
}

/** Naechster Kalendertag am/nach "heute", der selbst das gewaehlte
 *  Ordinal-Vorkommen ist (n-ter/letzter Wochentag des Monats), als Datums-Key.
 *  Der Anker muss serverseitig selbst auf der Regel liegen (dieselbe
 *  Konsistenz-Invariante wie bei monthly_fixed_day), deshalb rechnet das
 *  Schedule-Modal ihn vor, statt den Nutzer ein passendes Datum von Hand
 *  suchen zu lassen. todayKeyValue ist injizierbar, damit der Test einen
 *  festen Tag unter einer fremden Zone anlegen kann; der Default bleibt
 *  todayKey(). */
export function nearestOrdinalAnchorDateKey(ordinal: number, weekdayCode: string, todayKeyValue: string = todayKey()) {
  const weekday = DAY_INDEX[weekdayCode];
  const today = parseLocalDateKey(todayKeyValue);
  const candidateInThisMonth = nthWeekdayOfMonthLocal(today.getFullYear(), today.getMonth(), weekday, ordinal);
  const target = candidateInThisMonth >= today
    ? candidateInThisMonth
    : nthWeekdayOfMonthLocal(today.getFullYear(), today.getMonth() + 1, weekday, ordinal);
  return toLocalDateKey(target);
}

/**
 * Pure: wann eine Abholung ist, so wie man danach fragt (Critique R17, E2):
 * Wochentag, Datum und der Abstand - "Fr., 30.10. · in 6 Tagen". Bis R17 stand
 * dort nur "09.10.2026": ob das diese oder naechste Woche ist und an welchem
 * Tag die Tonne raus muss, rechnete man selbst.
 *
 * Seit R23 (D11) die Regel von utils/date-format.js: "in 6 Tagen" statt
 * "6 Tage" (las sich wie eine Dauer), das Jahr nur ausserhalb des laufenden,
 * heute und morgen als Wort allein. Gerechnet auf den KEYS der Haushaltszone;
 * ein vergangener Tag traegt keinen Abstand.
 */
export function pickupWhenLabel(dateKey: string, today: string = todayKey()) {
  return dateWithDistanceText(dateKey, { today, past: false });
}

/**
 * DER WOCHENTAG FOLGT DER ERSTEN ABHOLUNG (Critique R24, G2-Entsorgung-P2-1).
 * Ein neuer Termin stand auf "Woechentlich" ohne gewaehlten Tag, waehrend
 * "Erste Abholung" schon heute trug - erst das Absenden sagte "Waehle
 * mindestens einen Wochentag". Jetzt ist der Tag der ersten Abholung
 * vorgewaehlt und zieht mit, wenn man sie aendert - bis man selbst einen Tag
 * waehlt; dann gehoert die Auswahl einem selbst.
 */
export function weekdayCodeOf(dateKey: string) {
  const date = parseLocalDateKey(dateKey);
  if (!date || Number.isNaN(date.getTime?.())) return null;
  const day = date.getDay();
  return WEEKDAY_CODES.find((code) => DAY_INDEX[code] === day) ?? null;
}
