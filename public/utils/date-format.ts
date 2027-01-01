/**
 * Modul: Datums- und Zeitschreibweise (R23, D11)
 * Zweck: EINE Stelle, die sagt, wie die App ein Datum, eine Uhrzeit, eine
 *        Zeitspanne, einen Abstand und einen Anteil hinschreibt.
 * Abhaengigkeiten: i18n.js, utils/timezone.js, utils/countdown.ts
 *
 * WARUM EINE DATEI. Die Critique vom 24.10.2026 (Q5) fand dieselbe Auskunft in
 * fuenf Schreibweisen: der Schichtplan schrieb "06:00-14:00" roh in 24 Stunden,
 * auch wer 12 Stunden eingestellt hat; die Entsorgung "6 Tage" wie eine Dauer,
 * die Geburtstage "in 6 Tagen"; das Budget "19.10." neben "25.10.2026"; der
 * Wochenplan das Jahr an beiden Enden; das Abo einen Prozentwert von Hand.
 * Jede dieser Stellen hatte fuer sich einen Grund - zusammen sprach die App
 * fuenf Dialekte. Die Regeln stehen jetzt hier, und die Module fragen sie.
 *
 * DIE REGELN
 *   - Uhrzeit: `formatTime` der i18n (12-/24-Stunden-Einstellung, Ziffern der
 *     Sprache). Das Zeitwort ("Uhr") steht EINMAL am Ende, nie im
 *     12-Stunden-Format (`timeSuffix`).
 *   - Spanne: "06:00 - 14:00" ueber `calendar.dayRangeLabel` (Trenner der
 *     Sprache), eine Schicht ueber Mitternacht mit "+1".
 *   - Datum: kurzer Wochentag auf Wunsch, Tag und Monat in der Schreibweise
 *     der Region, das JAHR NUR AUSSERHALB DES LAUFENDEN - "Sa., 24.10.", aber
 *     "Fr., 08.01.2027".
 *   - Zeitraum: das Jahr hoechstens einmal, am Ende ("19.10. - 25.10."; ueber
 *     den Jahreswechsel an beiden Enden).
 *   - Abstand: "Heute", "Morgen", "Gestern", sonst "in 6 Tagen" / "vor 3
 *     Tagen" (Intl.RelativeTimeFormat der Sprache), ab 31 Tagen in Wochen,
 *     Monaten, Jahren - dieselben Schwellen wie der Countdown (#647).
 *   - Anteil: Intl mit `style: 'percent'` der Region ("53 %", "53%").
 *
 * ZONE. "Heute" ist `todayKey()` der HAUSHALTSZONE (utils/timezone.js), nie
 * der Browserzone. Ein Datums-Key ('2026-10-24') wird GELESEN, ein Zeitpunkt
 * ('2026-10-24T22:30:00Z') in die Anzeigezone UMGERECHNET (`zonedDateKey`).
 * Gerechnet wird nur auf Keys (Date.UTC ueber Jahr/Monat/Tag), der Wochentag
 * kommt aus dem UTC-Mittag des Keys mit `timeZone: 'UTC'` - nichts hier liest
 * die Browser-Getter eines Datums (Guard in test:display-timezone).
 *
 * Browser-absolute Importe wie day-label.js: unter test-browser-loader.mjs
 * bekommt diese Datei denselben i18n-Stub wie die Seite, die sie ruft;
 * test:date-format bildet die Pfade selbst auf public/ ab und faehrt das
 * Original.
 */

import {
  t, getLocale, getNumberFormat, getTimeFormat, formatDate, formatDayMonth, formatTime, timeSuffix,
} from '/i18n.js';
import { todayKey as householdToday, zonedDateKey } from '/shared/timezone.ts';
import { budgetPeriod } from '/shared/budget-period.ts';
import { daysBetweenDateKeys, COUNTDOWN_EXACT_DAYS, COUNTDOWN_WEEKS_UNTIL, COUNTDOWN_MONTHS_UNTIL } from '/utils/countdown.ts';

const KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Der Kalendertag eines Wertes: ein Key bleibt, ein Zeitpunkt wird umgerechnet. */
function dayKeyOf(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string' && KEY.test(value)) return value;
  return zonedDateKey(value as string | number | Date);
}

function noonUtc(key: string): Date | null {
  const m = KEY.exec(key);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)) : null;
}

// ---------------------------------------------------------------- Uhrzeit

/** Haengt das Zeitwort der Sprache an ("Uhr"), im 12-Stunden-Format nichts. */
export function withTimeSuffix(text: string): string {
  return `${text} ${timeSuffix()}`.trimEnd();
}

/**
 * Eine Uhrzeit in der Einstellung des Nutzers. Nimmt einen Zeitpunkt, eine
 * zonenlose Wanduhr ('2026-10-24T09:00') oder eine reine Uhrzeit ('09:00').
 * `suffix: false` ist die Rasterfassung ohne "Uhr".
 */
export function clockText(value: unknown, { suffix = true }: { suffix?: boolean } = {}): string {
  const time = formatTime(value);
  if (!time) return '';
  return suffix ? withTimeSuffix(time) : time;
}

/**
 * Von-bis: "10:00 - 11:30 Uhr", das Zeitwort einmal am Ende. Ohne Ende die
 * Anfangszeit allein; ein Ende gleich dem Anfang zaehlt als keines.
 */
export function timeSpanText(start: unknown, end: unknown, { suffix = true }: { suffix?: boolean } = {}): string {
  if (!end || end === start) return clockText(start, { suffix });
  const span = t('calendar.dayRangeLabel', { from: formatTime(start), to: formatTime(end) });
  return suffix ? withTimeSuffix(span) : span;
}

/** Das Ende liegt am Folgetag: die Marke der langen Form ("22:00 - 06:00 +1") und der Sammelblock im Raster ("6-8 +1"). */
export const NEXT_DAY_MARK = ' +1';

/**
 * Die Spanne einer Schichtart ({start_time, end_time} als 'HH:MM'):
 * "22:00 - 06:00 +1" ueber Mitternacht, "06:00 - 06:00 · 24 h" rund um die
 * Uhr, '' ohne Zeiten (ganztaegig - den Wortlaut waehlt der Aufrufer).
 */
export function shiftTimeText(type: { start_time?: string | null; end_time?: string | null } | null | undefined, { suffix = false }: { suffix?: boolean } = {}): string {
  if (!type?.start_time || !type?.end_time) return '';
  const fullDay = type.end_time === type.start_time;
  const crossesDay = type.end_time < type.start_time;
  const span = withOptionalSuffix(
    t('calendar.dayRangeLabel', { from: formatTime(type.start_time), to: formatTime(type.end_time) }),
    suffix,
  );
  return span + (crossesDay || fullDay ? NEXT_DAY_MARK : '') + (fullDay ? ` · ${fullDayText()}` : '');
}

/** "24 h" in den Ziffern und der Einheit der Sprache (schedule.hoursValue). */
function fullDayText() {
  return t('schedule.hoursValue', { value: getNumberFormat({ useGrouping: false }).format(24) });
}

function withOptionalSuffix(text: string, suffix: boolean): string {
  return suffix ? withTimeSuffix(text) : text;
}

/** Eine Tageszahl in den Ziffern der Sprache (wie die Uhrzeit daneben): in fa "۱۴", nicht lateinisch "14". */
export function dayNumberText(day: number) {
  return getNumberFormat({ useGrouping: false }).format(day);
}

/**
 * Ein Bereich "von-bis" bleibt in rechts-nach-links-Sprachen (ar, fa) in Leserichtung der Zahlen: zwei Zahlenfolgen mit einem
 * neutralen Bindestrich dazwischen stellte der Bidi-Algorithmus sonst um ("6-14" erschiene als "14-6"). U+2066 ... U+2069
 * isolieren ihn; in links-nach-rechts-Sprachen bleibt der Text unveraendert.
 */
export function isolateRange(text: string) {
  return ['ar', 'fa'].includes(getLocale()) ? `\u2066${text}\u2069` : text;
}

/** „8:00 AM" -> „8 AM"; alles andere (24-Stunden-Schreibweisen) bleibt. */
export function compactHourLabel(full: string) {
  const twelve = String(full).match(/^(\d{1,2}):00 ([AP]M)$/);
  return twelve ? `${twelve[1]} ${twelve[2]}` : full;
}

/**
 * Eine Uhrzeit fuer dichte Raster, ohne Nullen: "6", "14", "16:30" in 24 Stunden,
 * "6 AM", "4:30 PM" in 12. Wie `clockText` aus der Einstellung des Nutzers.
 */
function gridClock(value: any) {
  const parts = /^(\d{1,2}):(\d{2})/.exec(String(value));
  const text = formatTime(value);
  if (!parts || !text) return text;
  const whole = Number(parts[2]) === 0;
  if (getTimeFormat() === '12h') return whole ? compactHourLabel(text) : text;
  if (whole) return getNumberFormat({ useGrouping: false }).format(Number(parts[1]));
  // Die Minuten bleiben, nur die fuehrende Null der Stunde faellt ("06:30" -> "6:30").
  return Number(parts[1]) < 10 && /^\p{Nd}\p{Nd}/u.test(text) ? text.slice(1) : text;
}

/** "6", "16:30", "6 AM": die dichte Uhrzeit im Satz ("ab 8 frei"), auf Wunsch mit Zeitwort ("davor bis 6 Uhr"). */
export function shortClockText(value: unknown, { suffix = false }: { suffix?: boolean } = {}): string {
  const time = gridClock(value);
  return time && suffix ? withTimeSuffix(time) : time;
}

/**
 * Eine volle Stunde als Achsenbeschriftung eines Tageslineals ("0", "6", "24" in
 * 24 Stunden, "6 AM" in 12). 24 ist das Ende des Tages, nicht sein Anfang.
 */
export function hourAxisText(hour: number) {
  if (hour === 24 && getTimeFormat() !== '12h') return getNumberFormat({ useGrouping: false }).format(24);
  return gridClock(`${String(hour % 24).padStart(2, '0')}:00`);
}

/**
 * Die Spanne einer Schichtart fuer dichte Raster ("6-14", "22-6", "16-24", "8-16:30"):
 * ohne Nullen, Zeitwort und "+1". Ein Ende um Mitternacht steht als Ende des
 * Tages ("16-24"), nicht als Beginn des naechsten ("16-0"). Rund um die Uhr
 * (Ende = Beginn) steht "24 h", ohne Zeiten (ganztaegig) das Wort der
 * Schichtplan-Seite.
 */
export function shiftTimeShortText(type: Parameters<typeof shiftTimeText>[0]) {
  if (!type?.start_time || !type?.end_time) return t('schedule.allDay');
  if (type.end_time === type.start_time) return fullDayText();
  let from = gridClock(type.start_time);
  const to = /^0{1,2}:00/.test(type.end_time) ? hourAxisText(24) : gridClock(type.end_time);
  // 12 Stunden: "9 - 11 AM" statt "9 AM - 11 AM", wenn beide Enden dieselbe Haelfte tragen.
  const half = /\s(AM|PM)$/.exec(to)?.[1];
  if (half && from.endsWith(` ${half}`)) from = from.slice(0, -(half.length + 1));
  return isolateRange(`${from}\u2013${to}`);
}

// ---------------------------------------------------------------- Datum

/** Der kurze Wochentag eines Tages in der App-Sprache ("Sa."). */
export function weekdayShort(value: unknown): string {
  const noon = noonUtc(dayKeyOf(value));
  if (!noon) return '';
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'short', timeZone: 'UTC' }).format(noon);
}

/**
 * Ein Tag als Datum: "24.10." im laufenden Jahr, "08.01.2027" ausserhalb,
 * mit `weekday: true` davor der kurze Wochentag ("Sa., 24.10.").
 * Reihenfolge und Trenner folgen der Datumsformat-Einstellung der Region.
 * `year: true` erzwingt das Jahr (Felder, deren Aussage das Jahr ist).
 */
export function dateText(value: unknown, { weekday = false, year = false, today = householdToday() }: { weekday?: boolean; year?: boolean; today?: string } = {}): string {
  const key = dayKeyOf(value);
  if (!key) return value ? formatDate(value) : '';
  const showYear = year || key.slice(0, 4) !== String(today).slice(0, 4);
  const date = showYear ? formatDate(key) : formatDayMonth(key);
  return weekday ? `${weekdayShort(key)}, ${date}` : date;
}

/**
 * Ein Zeitpunkt mit Tag und Uhrzeit: "24.10. 14:30 Uhr", ausserhalb des
 * laufenden Jahres "08.01.2027 14:30 Uhr", im 12-Stunden-Format ohne
 * Zeitwort. Die Stempel "zuletzt synchronisiert", "zuletzt gesehen",
 * "installiert am" der Einstellungen schrieben das vorher achtmal von Hand,
 * immer mit Jahr und ohne "Uhr".
 */
export function dateTimeText(value: unknown, { suffix = true, today = householdToday() }: { suffix?: boolean; today?: string } = {}): string {
  const date = dateText(value, { today });
  const time = clockText(value, { suffix });
  return [date, time].filter(Boolean).join(' ');
}

/**
 * Ein Zeitraum zweier Tage: das Jahr hoechstens einmal. "19.10. - 25.10." im
 * laufenden Jahr, "19.10.2027 - 25.10.2027" -> "19.10. - 25.10.2027" in einem
 * anderen, "28.12.2026 - 03.01.2027" ueber den Jahreswechsel.
 */
export function dateRangeText(from: unknown, to: unknown, { today = householdToday() }: { today?: string } = {}): string {
  const a = dayKeyOf(from);
  const b = dayKeyOf(to);
  if (!a || !b) return dateText(a || b, { today });
  if (a === b) return dateText(a, { today });
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  const current = String(today).slice(0, 4);
  let left;
  let right;
  if (sameYear && a.slice(0, 4) === current) {
    left = formatDayMonth(a);
    right = formatDayMonth(b);
  } else if (sameYear) {
    left = formatDayMonth(a);
    right = formatDate(b);
  } else {
    left = formatDate(a);
    right = formatDate(b);
  }
  return t('calendar.dayRangeLabel', { from: left, to: right });
}

/** The days behind a budget month's name, or behind `month` to `last` (#2063); '' while they are calendar months. */
export function budgetRangeText(month: string, startDay: number, last = month): string {
  if (startDay === 1) return '';
  return dateRangeText(budgetPeriod(month, startDay).from, budgetPeriod(last, startDay).end);
}

/** A budget month's name as written in running text: its days stand beside it. */
export function withBudgetRange(name: string, month: string, startDay: number): string {
  const range = budgetRangeText(month, startDay);
  return range ? `${name} (${range})` : name;
}

/** The same for a budget year, the twelve months named after it. */
export function withBudgetYearRange(year: string, startDay: number): string {
  const range = budgetRangeText(`${year}-01`, startDay, `${year}-12`);
  return range ? `${year} (${range})` : year;
}

// ---------------------------------------------------------------- Abstand

/**
 * Die Zahl eines RelativeTimeFormat-Ergebnisses in den Ziffern der REGION -
 * wie `formatUnit` in i18n.js: das Wort gehoert der Sprache, die Zahl dem
 * Haushalt.
 */
function relativeUnit(value: number, unit: Intl.RelativeTimeFormatUnit): string {
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'always' });
  const parts = rtf.formatToParts(value, unit);
  const number = getNumberFormat({ maximumFractionDigits: 0 }).format(Math.abs(value));
  let replaced = false;
  return parts.map((part) => {
    if (part.type === 'literal') return part.value;
    if (replaced) return '';
    replaced = true;
    return number;
  }).join('');
}

/**
 * Wie weit ein Tag von heute weg ist, in Worten: "Heute", "Morgen", "Gestern",
 * sonst "in 6 Tagen" / "vor 3 Tagen"; ab 31 Tagen "in 5 Wochen", ab 61
 * "in 3 Monaten", ab 365 "in 2 Jahren".
 */
export function relativeDayText(value: unknown, { today = householdToday() }: { today?: string } = {}): string {
  const key = dayKeyOf(value);
  const days = key ? daysBetweenDateKeys(today, key) : null;
  return days === null ? '' : daysFromTodayText(days);
}

/**
 * Dasselbe fuer eine schon gezaehlte Tagesdifferenz - fuer Antworten, in denen
 * der Server den Abstand auf dem Tag der Haushaltszone mitliefert
 * (`days_until` der Geburtstage).
 */
export function daysFromTodayText(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const days = Math.trunc(Number(value));
  if (!Number.isFinite(days)) return '';
  if (days === 0) return t('common.today');
  if (days === 1) return t('common.tomorrow');
  if (days === -1) return t('common.yesterday');
  const sign = days < 0 ? -1 : 1;
  const abs = Math.abs(days);
  if (abs <= COUNTDOWN_EXACT_DAYS) return relativeUnit(days, 'day');
  if (abs <= COUNTDOWN_WEEKS_UNTIL) return relativeUnit(sign * Math.round(abs / 7), 'week');
  if (abs <= COUNTDOWN_MONTHS_UNTIL) return relativeUnit(sign * Math.round(abs / 30.44), 'month');
  return relativeUnit(sign * Math.max(1, Math.round(abs / 365.25)), 'year');
}

/**
 * Datum und Abstand in einer Zeile: "Fr., 30.10. · in 6 Tagen". Heute und
 * morgen sagen beide Haelften dasselbe - dann steht das Wort allein da.
 * Vergangenes traegt keinen Abstand, wenn `past: false`.
 */
export function dateWithDistanceText(value: unknown, { today = householdToday(), weekday = true, past = true }: { today?: string; weekday?: boolean; past?: boolean } = {}): string {
  const key = dayKeyOf(value);
  if (!key) return '';
  const days = daysBetweenDateKeys(today, key);
  if (days === 0 || days === 1) return relativeDayText(key, { today });
  // Jede Haelfte bricht nicht in sich ("Fr., 30.10. · in | 6 Tagen" stand
  // mobil so da), umbrechen darf die Zeile nur am Trenner.
  const date = unbreakable(dateText(key, { weekday, today }));
  if (days === null || (days < 0 && !past)) return date;
  return `${date} · ${unbreakable(relativeDayText(key, { today }))}`;
}

function unbreakable(text: unknown): string {
  return String(text).replace(/ /g, '\u00a0');
}

// ---------------------------------------------------------------- Anteil

/**
 * Ein Anteil in der Schreibweise der Region. `value` ist ein Prozentwert
 * (53 fuer 53 %), mit `ratio: true` ein Bruch (0.53). Ganze Prozent, bis
 * `maximumFractionDigits` es anders will.
 */
export function percentText(value: unknown, { ratio = false, maximumFractionDigits = 0 }: { ratio?: boolean; maximumFractionDigits?: number } = {}): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return getNumberFormat({ style: 'percent', maximumFractionDigits }).format(ratio ? n : n / 100);
}
