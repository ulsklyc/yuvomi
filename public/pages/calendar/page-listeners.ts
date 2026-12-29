/**
 * The two listeners of the page (shortcuts from shell/router/shortcuts.ts, the 640px threshold).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { calState, state } from './state.ts';
import { MOBILE_MEDIA_QUERY } from './constants.ts';
import { isMonthSplit, syncPeriodArrows } from './dates.ts';
import { reloadForView } from './data.ts';
import { updateLabel } from './period-title.ts';
import { onCalendarCommand } from './navigation.ts';
import { _neighborData } from './views/period-swipe.ts';
import { renderView } from './views/dispatch.ts';
import { renderToolbar } from './toolbar.ts';

/**
 * Ein Drehen ueber die 640er-Schwelle wechselt die Fassung der Ansicht - neu
 * zeichnen, sonst steht am Desktop die Telefonfassung und umgekehrt.
 *
 * DER MONAT wechselt zwischen geteilt und Raster; seine Daten sind dieselben.
 *
 * DIE WOCHE ist am Telefon ein 3-Tage-Fenster um den Cursor und am Desktop die
 * ganze Woche (renderWeekView) - und ALLES um sie herum folgt derselben Query:
 * das Ladefenster (getRangeForView), das Label (Tagesspanne statt KW) und die
 * Schrittweite der Pfeile. Bis #1504 zeichnete nur der Monat neu. Gemessen:
 * 1280 -> 390 liess sieben Spalten zu je 49px unter "KW 41" stehen, 390 -> 1280
 * drei Spalten zu je 311px unter "05.10. - 07.10.2026". Und weil loadRange()
 * eine Antwort nur anwendet, wenn ihr Fenster noch das aktuelle ist, fiel eine
 * Antwort, die waehrend des Drehens unterwegs war, ersatzlos weg, sobald das
 * Fenster der anderen Fassung ein anderes ist (Cursor am Wochenrand) - deshalb
 * erst nachladen, dann zeichnen.
 *
 * DER TAG behaelt Raster und Daten, nur sein Label nennt den Wochentag am
 * Telefon kurz.
 *
 * Die MediaQueryList haelt eine Variable auf Modulebene (wie in meals.js),
 * sonst darf die Engine sie einsammeln; angehaengt wird in bindPageListeners().
 */
export async function onPhoneQueryChange() {
  if (!calState._container?.isConnected) return;
  // The switcher offers People only past the phone width (#1062), during a search
  // too: closing it draws the view that stands here.
  const leavePeople = state.view === 'people' && isMonthSplit();
  if (leavePeople) state.view = 'agenda';
  renderToolbar();
  if (leavePeople) {
    await reloadForView();
    if (!calState._container?.isConnected || calState.searchActive) return;
    updateLabel();
    syncPeriodArrows();
    renderView();
    return;
  }
  if (calState.searchActive) return;
  if (state.view === 'month') { renderView(); return; }
  if (state.view === 'day') { updateLabel(); return; }
  if (state.view !== 'week') return;
  await reloadForView();
  // Waehrend des Ladens kann die Seite verlassen oder die Suche geoeffnet
  // worden sein; ein Ansichtswechsel zeichnet selbst, hier steht dann schlicht
  // der aktuelle Zustand.
  if (!calState._container?.isConnected || calState.searchActive) return;
  updateLabel();
  syncPeriodArrows();
  renderView();
}

export function bindPageListeners() {
  if (calState._pageListenersBound) return;
  calState._pageListenersBound = true;
  document.addEventListener?.('yuvomi:calendar-command', onCalendarCommand);
  // Jeder Schreibvorgang (api.js) verwirft die vorgeladenen Nachbarn (D2).
  window.addEventListener?.('yuvomi:write', () => _neighborData.clear());
  calState._monthSplitQuery = window.matchMedia?.(MOBILE_MEDIA_QUERY) ?? null;
  calState._monthSplitQuery?.addEventListener?.('change', onPhoneQueryChange);
}
