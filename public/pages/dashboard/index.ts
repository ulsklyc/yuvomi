/**
 * Modul: Dashboard
 * Zweck: Startseite mit Begrüßung, Terminen, Aufgaben, Essen, Notizen und FAB
 * Abhängigkeiten: /api.js
 */

import { relativeDateLabel } from '/utils/day-label.ts';
import { WALL_ROW_CAP } from './clock.ts';
import { mergePhoneDisplayCfg, renderWidgetCustomizeControls, renderWidgetSizeMenu, renderWidgetTileMenu } from './customize/controls.ts';
import { loadCalendarSources, loadShoppingLists } from './customize/options-data.ts';
import { customizeHasChanges, customizeLeaveAllowed, renderCustomizeFootnote, renderDashboardOverview } from './customize/overview.ts';
import { openWidgetOptions } from './dialogs/widget-options.ts';
import { calendarEventRoute, eventOccurrenceDateKey, eventStartDate } from './events.ts';
import { FAB_ACTIONS, FAB_NEW_BTN, NEW_SHEETS, initFab, openNewTarget, renderFab, renderNewPill, setCustomizeFabHidden, wireNewMenu } from './fab.ts';
import { formatDueDate, normalizeVisibleMealTypes } from './format.ts';
import { dashboardTileListed, dashboardTileRenderers, renderDashboardLayout, renderDashboardSkeleton, renderWidgetBody, renderWidgetError, renderWidgetWrapper } from './layout.ts';
import { wireLinks } from './links.ts';
import { onboardingCardPlacement } from './onboarding.ts';
import { overviewMemoKey, overviewSignature, usableOverviewMemo, watchOverviewWrites } from './overview-memo.ts';
import { arrangeChildren, captureRebuildFocus, captureTileRects, focusKeyOf, focusTarget, measureTileFlip, nearestScrollDelta, placeBefore, playGridShift, playTileFlip, restoreFocusAfterRebuild, rowsArriving, shownRowKeys, startTileFlip, syncCustomizeControls, tileBodyChanged, tileDrawKey, todayFocusFallbacks } from './rebuild.ts';
import { overviewState } from './state.ts';
import { applyRowFill, calendarRowCap, carryTileSizes, gridHoleSuggestion, listRowCap, rememberGridHint, renderGridHint, tileSpanOf, watchTileSizes } from './tile-grid.ts';
import { widgetHeader } from './tile-parts.ts';
import { METRIC_TILE_ORDER, renderBudgetWidget } from './tiles/budget.ts';
import { calendarTileModel, renderCalendarWidget, renderUpcomingEvents } from './tiles/calendar.ts';
import { renderCountdowns } from './tiles/dates.ts';
import { familyManageHref, renderFamilyWidget } from './tiles/family.ts';
import { renderCycleWidget, renderFastingWidget, renderNutritionWidget, wireFastingWidget } from './tiles/health.ts';
import { renderHousekeepingWidget } from './tiles/housekeeping.ts';
import { renderTodayMeals } from './tiles/meals.ts';
import { renderMetricTiles, selectMetricTiles, shoppingSoleListRoute } from './tiles/metrics.ts';
import { renderPinnedNotes } from './tiles/notes.ts';
import { renderPantryWidget } from './tiles/pantry.ts';
import { renderQuickLinks } from './tiles/quick-links.ts';
import { renderRewardsWidget } from './tiles/rewards.ts';
import { renderScheduleWidget } from './tiles/schedule.ts';
import { renderSchoolWidget, schoolLayout, schoolPeople } from './tiles/school.ts';
import { renderShoppingLists, renderShoppingTile } from './tiles/shopping.ts';
import { renderUrgentTasks } from './tiles/tasks.ts';
import { renderWasteWidget } from './tiles/waste.ts';
import { buildTodayCockpitModel, todayMoreRoute, wireTodayMore, wireTodayOverdue } from './today/cockpit-model.ts';
import { createPhoneProgramFit, renderTodayCockpit } from './today/cockpit.ts';
import { PROGRAM_ROW_CAP, PROGRAM_ROW_CAP_PHONE, buildTodayHighlights, buildTodayProgram, childDefaultFor, createPendingIcons, programRowsThatFit, taskForOthersOnly } from './today/program.ts';
import { buildTodayTimeline, placeTodayTimelineFlag, renderTodayMiniTimeline, renderTodayPeek, revealTodayPeekTarget, todayPeekTarget, updateTodayTimelineNow, wireTodayTimeline } from './today/timeline.ts';
import { WALL_WHO_LADDER, createWallFit, fitWallWho, planWallWhoLines, renderWallProgram, renderWallWho, shedWallProgram } from './wall/program.ts';
import { rebuildWall, renderWallSurface, renderWallWeather } from './wall/surface.ts';
import { renderWeatherUnavailable, renderWeatherWidget, weatherDayLabel, weatherMotionKey, weatherSpanModel, weatherTempBand, weatherTodayRange, weatherToneKey } from './weather.ts';
import { weatherAvailableFrom } from './widgets.ts';
import { STOP } from './session/types.ts';
import type { OverviewSession, SessionUser } from './session/types.ts';
import type { OverviewMemo } from './state.ts';
import { installSlices } from './session/slices.ts';
import { installConfig } from './session/config.ts';
import { installGrid } from './session/grid.ts';
import { installCustomize } from './session/customize.ts';
import { installDraw } from './session/draw.ts';
import { installRefresh } from './session/refresh.ts';
import { phase1, phase2, phase3, phase4 } from './session/start.ts';
import { loadPendingReminders, loadScheduleSlice, todayFingerprint } from './session/helpers.ts';

// Hält den AbortController des aktuellen FAB-Listeners - wird bei jedem render() erneuert.

export async function render(container: HTMLElement, { user, signal: routeSignal = null }: { user?: SessionUser | null; signal?: AbortSignal | null } = {}) {
  const ses = { container, user, routeSignal, render } as OverviewSession;
  installSlices(ses);
  installConfig(ses);
  installGrid(ses);
  installCustomize(ses);
  installDraw(ses);
  installRefresh(ses);
  if (phase1(ses) === STOP) return;
  if (await phase2(ses) === STOP) return;
  if (phase3(ses) === STOP) return;
  if (phase4(ses) === STOP) return;
}

export const __test = {
mergePhoneDisplayCfg, onboardingCardPlacement,
  usableOverviewMemo, overviewMemoKey, overviewSignature, watchOverviewWrites,  getOverviewMemo: () => overviewState.overviewMemo,
  setOverviewMemo: (memo: OverviewMemo | null) => { overviewState.overviewMemo = memo; },
  childDefaultFor, taskForOthersOnly, customizeLeaveAllowed, setCustomizeFabHidden, renderCalendarWidget, renderRewardsWidget, loadScheduleSlice, renderUrgentTasks, renderUpcomingEvents, buildTodayHighlights, buildTodayProgram, buildTodayCockpitModel, renderTodayCockpit, renderPinnedNotes, renderScheduleWidget, renderSchoolWidget, schoolLayout, schoolPeople, renderWasteWidget, renderPantryWidget, renderFamilyWidget, formatDueDate, normalizeVisibleMealTypes, renderTodayMeals, calendarEventRoute, eventOccurrenceDateKey, eventStartDate, renderWallSurface, renderWallProgram, renderWallWho, planWallWhoLines, fitWallWho, createWallFit, rebuildWall, shedWallProgram, WALL_WHO_LADDER, renderDashboardOverview, selectMetricTiles, METRIC_TILE_ORDER, PROGRAM_ROW_CAP, WALL_ROW_CAP, weatherToneKey, weatherMotionKey, weatherTempBand, weatherSpanModel, weatherDayLabel, weatherTodayRange, renderWeatherWidget, renderWeatherUnavailable, weatherAvailableFrom, renderWallWeather, relativeDateLabel, listRowCap, calendarRowCap, calendarTileModel, tileSpanOf, renderDashboardSkeleton, rememberGridHint, carryTileSizes, watchTileSizes, createPendingIcons, openWidgetOptions, renderFab, widgetHeader, renderDashboardLayout, renderMetricTiles, renderGridHint, captureTileRects, playTileFlip, measureTileFlip, startTileFlip, playGridShift, arrangeChildren, placeBefore, focusTarget, nearestScrollDelta, tileDrawKey, dashboardTileRenderers, dashboardTileListed, renderWidgetBody, renderWidgetWrapper, familyManageHref, customizeHasChanges, focusKeyOf, captureRebuildFocus, restoreFocusAfterRebuild, shoppingSoleListRoute, todayMoreRoute, wireTodayMore, wireTodayOverdue, renderWidgetSizeMenu, renderNewPill, FAB_ACTIONS, FAB_NEW_BTN, NEW_SHEETS, wireNewMenu, initFab, rowsArriving, shownRowKeys, renderCustomizeFootnote, applyRowFill, gridHoleSuggestion, programRowsThatFit, PROGRAM_ROW_CAP_PHONE, createPhoneProgramFit, renderWidgetError, renderWidgetCustomizeControls, renderWidgetTileMenu, syncCustomizeControls, wireLinks, renderFastingWidget, renderNutritionWidget, renderQuickLinks, renderShoppingLists };

// HIER STAND `wireFabAutoHide()` - der Speed-Dial wich beim Runterscrollen nach
// unten aus, damit er die „Alle"-Header-Links der Widgets nicht überdeckte
// (Critique P2). Diese Begründung ist entfallen, bevor der Mechanismus fiel:
// `--fab-safe-zone` verkürzt den Scrollport, sodass bei JEDEM Scrollstand nichts
// Bedienbares mehr unter dem FAB liegt - und seit der Speed-Dial ein `.page-fab`
// ist, gilt das auch hier.
//
// Übrig blieb dieselbe Mechanik, die `.page-fab--retracted` schon einmal gekostet
// hat (#634): ein Zustand an einer Klasse, den nur ein weiteres Scroll-Ereignis
// wieder abnahm. Ein einziges Abwärts-Delta ohne Nutzergeste - die iOS-
// Adressleiste, Scroll-Anchoring beim Nachladen eines Widgets - machte die
// Primäraktion unerreichbar.
//
// Die CSS-Seite davon hält test-frontend-audit.js als Regel fest: keine Regel,
// die `.page-fab` trifft, darf `opacity: 0` oder `pointer-events: none`
// schreiben - und seit der Dial eine `.page-fab-group` ist, trifft das auch ihn.

// Test-Tor fuer die Klarheits-Runde (test/test-dashboard-clarity.js): eigene
// Zeile statt Verlaengerung der langen `__test`-Liste oben, damit parallele
// Aenderungen an beiden nicht in derselben Zeile kollidieren.
Object.assign(__test, { renderUpcomingEvents, renderShoppingLists, renderShoppingTile, loadShoppingLists, loadPendingReminders, renderDashboardLayout, wireLinks });

// Test-Tor fuer die Uebersichts-Bugs vom 2026-09-29 (#1449, #1451-#1457).
Object.assign(__test, { renderBudgetWidget });
// Review p11: der Weg zum Anlegen-Blatt, wenn die Seite waehrenddessen geht.
Object.assign(__test, { openNewTarget });
// Review p11 (B4): wann eine Kachel im Anpassen-Modus neu gezeichnet und verdrahtet wird.
Object.assign(__test, { tileBodyChanged });
// Review p11 (B5): die Fasten-Kachel im Anpassen-Modus.
Object.assign(__test, { wireFastingWidget });

// Test-Tor fuer die Kalender-Auswahl der Kalender-Kachel (#2062).
Object.assign(__test, { loadCalendarSources });
Object.assign(__test, { renderCountdowns, renderHousekeepingWidget, renderCycleWidget, todayFingerprint });

// Test-Tor fuer die Zeitleiste (Critique 2026-10-26, Lauf 2): Verdrahtung,
// Minutentakt, Fahne und der Fokus ueber den Buehnenwechsel.
Object.assign(__test, { wireTodayTimeline, updateTodayTimelineNow, placeTodayTimelineFlag, todayFocusFallbacks });
// D3 (Lauf 2): das Bild als Tippziel auf dem Telefon.
Object.assign(__test, { renderTodayMiniTimeline, renderTodayPeek, todayPeekTarget, revealTodayPeekTarget });
// D6 (Lauf 2): die Gliederung unter der breiten Buehne gegen das Modell der Leiste.
Object.assign(__test, { buildTodayTimeline });
export { renderUpcomingBirthdays } from './tiles/dates.ts';
export { eventLinkOf, eventRowRemovedBy } from './links.ts';
export { maybeUpdateAutoLocation } from './weather.ts';
