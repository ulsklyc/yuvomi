/**
 * Stepping through periods: arrows, today, keyboard shortcuts of the page.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { swapPeriod } from '/utils/period-stepper.ts';
import { calHooks, calState, state } from './state.ts';
import type { CalendarView } from './state.ts';
import { VIEWS } from './constants.ts';
import { currentPeriodStep, neighborCursor } from './dates.ts';
import { reloadForView } from './data.ts';
import { updateLabel } from './period-title.ts';
import { announceMonthDay, focusMonthCell } from './views/month-keys.ts';
import { closeCalendarSearch } from './search.ts';

/** The detail of the shell's keyboard command event (shell/router/shortcuts.ts SHORTCUTS). */
interface CalendarCommandDetail {
  command?: string;
  view?: string;
}

/* PFEILE UND KUERZEL BLAETTERN WIE DER WISCH (R16, Bewegung): der neue
 * Zeitraum kommt von der Seite, zu der man blaettert (swapPeriod,
 * utils/period-stepper.ts). Bisher glitt nur der Touch-Pfad; Maus und Tastatur
 * schnitten hart. `swap: false` setzt der Wisch, der sein eigenes Hereingleiten
 * mitbringt. */
export async function navigate(dir: number, { swap = true }: { swap?: boolean } = {}): Promise<void> {
  if (calState.searchActive) closeCalendarSearch({ restoreView: false });
  const gridFocus = monthGridHasFocus();
  calState._monthFocusDate = null;
  const step = currentPeriodStep();
  state.cursor = neighborCursor(dir);
  await reloadForView();
  updateLabel();
  if (swap) swapPeriod(calState._container?.querySelector<HTMLElement>('#cal-body'), dir, calHooks.renderView);
  else calHooks.renderView!();
  if (gridFocus) focusMonthCell(state.cursor!);
  // Eingeklappt waehlt der Schritt einen anderen Tag - die Liste darunter
  // wechselt, und das sagt die Ansage wie beim Tipp (announceMonthDay).
  else if (step.unit === 'week' && state.view === 'month') announceMonthDay(state.cursor!);
}

export async function goToday(): Promise<void> {
  if (calState.searchActive) closeCalendarSearch({ restoreView: false });
  const gridFocus = monthGridHasFocus();
  calState._monthFocusDate = null;
  // Aus welcher Richtung "Heute" kommt: vor oder hinter dem gezeigten Zeitraum.
  // Tagesschluessel (YYYY-MM-DD) vergleichen sich als Text.
  const towardsToday = state.today === state.cursor ? 0 : (state.today < state.cursor! ? -1 : 1);
  state.cursor = state.today;
  await reloadForView();
  updateLabel();
  swapPeriod(calState._container?.querySelector<HTMLElement>('#cal-body'), towardsToday, calHooks.renderView);
  if (gridFocus) focusMonthCell(state.cursor);
  else if (state.view === 'month') announceMonthDay(state.cursor);
}

/**
 * Stand der Fokus im Monatsraster, als ein Kuerzel (t, j, k) den Zeitraum
 * wechselte? Dann geht er nach dem Neuaufbau zurueck ins Raster - sonst
 * landete er auf <body>, und der naechste Pfeil taete nichts.
 */
function monthGridHasFocus(): boolean {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  return Boolean(active?.closest?.('#month-grid'));
}

/**
 * Die Kuerzel des Kalenders kommen aus dem Tastatur-Dispatcher der Shell
 * (shell/router/shortcuts.ts, SHORTCUTS mit `route: '/calendar'`) als Ereignis - die Seite
 * entscheidet, was „heute" oder „vor" in ihrer Ansicht heisst. Angehaengt
 * in bindPageListeners(), einmal pro Sitzung.
 */
export function onCalendarCommand(e: CustomEvent<CalendarCommandDetail>): void {
  if (!calState._container?.isConnected) return;
  const { command, view } = e.detail ?? {};
  if (command === 'today') goToday();
  else if (command === 'prev') navigate(-1);
  else if (command === 'next') navigate(1);
  else if (command === 'view' && VIEWS.includes(view as CalendarView) && view !== state.view) calState.viewTabs?.setActive(view);
}
