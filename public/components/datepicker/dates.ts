/**
 * Module: date picker - calendar arithmetic of the month grid (phase 4, R3)
 * Purpose: canonical ISO day keys in the browser's wall clock and the labels of the grid.
 *          No DOM and no lit-html, so Node suites run it directly.
 * Dependencies: /shared/date.ts (week order).
 */
import { weekdayOrder, startOfLocalWeekKey, parseLocalDateKey } from '/shared/date.ts';

/** A calendar day: `m` counts from 0 like `Date#getMonth()`. */
export interface DayFields { y: number; m: number; d: number }

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const isoOf = (y: number, m: number, d: number) => `${y}-${pad2(m + 1)}-${pad2(d)}`;

export function parseIso(iso: string | null | undefined): DayFields | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
}

/**
 * Short weekday names and the month/year label come from Intl alone - no locale strings of
 * our own for the calendar. The order follows the household's week start (`weekStart` as a
 * getDay() index); until #2533 it was fixed to Monday.
 */
export function weekdayLabels(locale: string, weekStart: number): string[] {
  // timeZone 'UTC' because the days are built with Date.UTC() - without it Intl would slip
  // back to the previous day west of UTC and shift the names.
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  // 2024-01-07 was a Sunday, so 7 + getDay() index hits the day.
  return weekdayOrder(weekStart).map((day: number) => fmt.format(new Date(Date.UTC(2024, 0, 7 + day))));
}

export function monthLabel(locale: string, year: number, month: number): string {
  // timeZone 'UTC' to match the Date.UTC() construction: otherwise the label shows the
  // previous month west of UTC (UTC midnight of the 1st falls on the 30th/31st locally).
  return new Intl.DateTimeFormat(locale, { calendar: 'gregory', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(year, month, 1)));
}

/** One cell of the month grid. */
export interface CalendarDay {
  iso: string;
  day: number;
  outside: boolean;
  today: boolean;
  selected: boolean;
  disabled: boolean;
  /** The one day that takes the keyboard focus (roving tabindex). */
  tabStop: boolean;
}

export interface MonthOptions {
  year: number;
  month: number;
  /** The household's week start as a getDay() index (#2533). */
  weekStart: number;
  selected: string;
  today: string;
  min?: string | null;
  max?: string | null;
}

/**
 * The 42 cells of a month: the first is the household's week start on or before the 1st. The
 * selected day carries the tab stop; with none in the grid, the first focusable day of the
 * month does.
 */
export function monthDays({ year, month, weekStart, selected, today, min, max }: MonthOptions): CalendarDay[] {
  const start = parseLocalDateKey(startOfLocalWeekKey(isoOf(year, month, 1), weekStart));
  const days: CalendarDay[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const iso = isoOf(d.getFullYear(), d.getMonth(), d.getDate());
    days.push({
      iso,
      day: d.getDate(),
      outside: d.getMonth() !== month,
      today: iso === today,
      selected: iso === selected,
      disabled: Boolean((min && iso < min) || (max && iso > max)),
      tabStop: iso === selected,
    });
  }
  if (!days.some((day) => day.tabStop)) {
    const firstIn = days.find((day) => !day.outside && !day.disabled);
    if (firstIn) firstIn.tabStop = true;
  }
  return days;
}
