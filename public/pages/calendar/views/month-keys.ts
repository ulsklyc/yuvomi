/**
 * Keyboard focus in the month grid (ARIA grid, roving tabindex).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { calState, state } from '../state.ts';
import { addDays, dayHeadingText, isMonthSplit, isoDate, startOfWeekOf } from '../dates.ts';
import { dayGroup } from '../day-items.ts';

// --------------------------------------------------------
// Monatsraster: Tastatur (ARIA-Grid, roving tabindex)
// --------------------------------------------------------

/** Welcher Tag im gezeichneten Raster den Tab-Stopp bekommt. */
export function monthRovingDate(dates: string[], firstInMonth: string = dates[0]): string {
  if (calState._monthFocusDate && dates.includes(calState._monthFocusDate)) return calState._monthFocusDate;
  if (dates.includes(state.cursor!)) return state.cursor!;
  return firstInMonth;
}

/**
 * Wohin eine Taste im Monatsraster fuehrt - als reine Entscheidung, damit
 * Rand, Wochenstart, RTL und der Monatsueberlauf ohne Browser pruefbar sind.
 *
 *   Pfeil links/rechts  ein Tag (RTL gespiegelt: „vor" zeigt nach links)
 *   Pfeil hoch/runter   eine Woche
 *   Pos1 / Ende         Anfang / Ende DIESER Woche (nach dem Wochenstart des
 *                       Haushalts, nicht nach der Spalte)
 *   Bild auf / ab       ein Monat, Tageszahl geklemmt (31. Jan -> 28. Feb)
 *
 * Liefert den Zieltag oder null fuer eine Taste, die das Raster nicht nimmt.
 * Ob der Zieltag noch im gezeichneten Raster steht oder den Monat wechselt,
 * entscheidet der Aufrufer - die Rechnung ist fuer beide Faelle dieselbe.
 */
export function monthGridKeyTarget(date: string, key: string, { weekStart = state.weekStart, rtl = false }: { weekStart?: number; rtl?: boolean } = {}): string | null {
  switch (key) {
    case 'ArrowLeft':  return addDays(date, rtl ? 1 : -1);
    case 'ArrowRight': return addDays(date, rtl ? -1 : 1);
    case 'ArrowUp':    return addDays(date, -7);
    case 'ArrowDown':  return addDays(date, 7);
    case 'Home':       return startOfWeekOf(date, weekStart);
    case 'End':        return addDays(startOfWeekOf(date, weekStart), 6);
    case 'PageUp':     return addMonthsClamped(date, -1);
    case 'PageDown':   return addMonthsClamped(date, 1);
    default:           return null;
  }
}

/** Monatsschritt mit geklemmter Tageszahl: der 31. wird zum Monatsletzten. */
export function addMonthsClamped(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(day, last));
  return isoDate(d);
}

/** Den Tab-Stopp auf `date` legen und die Zelle fokussieren, falls sie steht. */
export function focusMonthCell(date: string): boolean {
  const grid = calState._container?.querySelector<HTMLElement>('#month-grid');
  const cell = grid?.querySelector<HTMLElement>(`.month-day[data-date="${CSS.escape(date)}"]`);
  if (!cell) return false;
  grid!.querySelectorAll<HTMLElement>('.month-day[tabindex="0"]').forEach((c) => { if (c !== cell) c.tabIndex = -1; });
  cell.tabIndex = 0;
  calState._monthFocusDate = date;
  cell.focus();
  return true;
}

/**
 * Nach dem Wechsel in die Tagesansicht per Tastatur: Fokus auf den ersten
 * Eintrag des Tages (Ganztags-Zeile, dann das Raster). Ein LEERER Tag hat
 * keinen - dann der Hinweis im Raster („Noch keine Termine …"), nicht mehr
 * der Reiter „Tag" (R20, Re-Critique 2026-10-17 A3, Sam): Enter auf einen
 * leeren Monatstag landete oben in der Ansichtswahl, und der Screenreader
 * sagte „Tag, Registerkarte" statt, was an diesem Tag ist. Der Reiter bleibt
 * der letzte Rueckfall (ein Tag mit Schicht, aber ohne Knopf darin).
 */
export function focusFirstDayEntry() {
  const body = calState._container?.querySelector<HTMLElement>('#cal-body');
  const first = body?.querySelector<HTMLElement>('.day-view [role="button"][tabindex="0"]')
    ?? body?.querySelector<HTMLElement>('#day-empty-hint');
  (first ?? calState._container?.querySelector<HTMLElement>('#cal-view-tab-day'))?.focus();
}

/**
 * Die Ansage beim Wechsel der Tagesliste: „Mittwoch, 24.09.2026, 3 Einträge".
 * NUR bei einer Auswahl - nicht bei jedem Neuaufbau, sonst redete die Seite
 * bei jedem Filterwechsel dazwischen. Der Leerlauf vor dem Setzen laesst den
 * Screenreader denselben Text ein zweites Mal ansagen (derselbe Tag, erneut
 * gewaehlt nach einem Monatswechsel).
 */
export function announceMonthDay(date: string) {
  const live = calState._container?.querySelector<HTMLElement>('#cal-live');
  if (!live || !isMonthSplit()) return;
  const group = dayGroup(date);
  const count = group.events.length + group.tasks.length + group.holidays.length
    + group.schedule.length + group.waste.length;
  const text = `${dayHeadingText(date, { long: true })}, ${count
    ? t('calendar.monthDayEntries', { count }) : t('calendar.agendaDayEmpty')}`;
  live.textContent = '';
  requestAnimationFrame(() => { live.textContent = text; });
}
