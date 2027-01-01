/**
 * Internals exposed to the test suites (`__test`), re-exported by index.ts.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { hourOffset, alignedHourScroll, hourGutterLabel, compactHourLabel } from '/utils/time-grid.ts';
import { resolveEventColor } from '/shared/event-color.ts';
import { eventIconName, hasEventIcon, eventIconHtml } from '/utils/event-icon.ts';
import { timeSpanText } from '/utils/date-format.ts';
import { calState, state } from './state.ts';
import { EVENT_COLORS, UNASSIGNED, colorToSave, pickerColors, readOnly, sameColor } from './constants.ts';
import { attachmentUrls, calendarReminderIconHtml, calendarRepeatIconHtml, dayDeepLinkDate, deepLinkTargetDate, defaultCalendarView, setSavedCalendarView, defaultCalendarViewFromState, eventGlyphsHtml, findDeepLinkedOccurrence, getMonthRange, getRangeForView, getWeekRange, hasAttachment, monthDayTapAction, monthGridSpan, monthStepCursor, neighborCursor, newEventDate, newEventDefaultDate, normalizeCalendarView, openDeepLink, periodArrowLabels, periodStepOf, validDateParam } from './dates.ts';
import { activeFilterCount, agendaSegmentKind, calendarSources, eventEndDate, eventLocalCalendarDisplayName, eventSourceKey, eventsOnDay, isAllDayLike, isMultiDayEvent, isVisibleLayer, localCalendarDisplayName, passesPersonFilters, passesSourceFilter, sidebarShown, wasteEnabled } from './filters-model.ts';
import { chronological, clickedTime, eventTimeText, layoutOverlaps } from './time-text.ts';
import { bandSegments, bandSpokenWhen, isBandEvent, isMarkerEvent, markerBandSegments, multiDayPosition, multiDayPositionText, spokenDateSpan } from './bands.ts';
import { passesWasteTypeFilter, renderScheduleChip, renderScheduleTimeBlock, renderWasteChip, restoreWasteTypeFilter, scheduleBandLanes, scheduleBlockTimeRange, scheduleBlocksOnDay, scheduleCrossesMidnight, scheduleEntriesOnDay, scheduleEntryTitle, scheduleTimeLabel, wasteOccurrencesOnDay, wasteTypeOptions } from './overlays.ts';
import { AGENDA_SELECTED_ROW, agendaMdId, dayGroup, eventForChip, filterTasksForCalendar, occurrenceAttr, renderTaskChip, taskChipAriaLabel, tasksOnDay } from './day-items.ts';
import { fetchWindow } from './data.ts';
import { afterStartResolution, canonicalReminderOffsets, reminderOffsetFromEvent, reminderOwnerId, renderCalendarReminderSection } from './reminders.ts';
import { localCalendarUploadsToIcloud, syncLocalCalendarUploadHint, wantsIcloudRemoval } from './sync-targets.ts';
import { copyText, moveLocalCalendar, openLocalCalendarsModal, renderLocalCalendarRow } from './local-calendars.ts';
import { availableLayers, buildLayerRowsHtml, calendarFilterParts, openCalendarFilters, persistHiddenSources, personFilterChipsHtml, restoreAssignedToMe, restoreHiddenSources, restoreLayers, restorePeopleFilter } from './filters-sheet.ts';
import { calendarSaveErrorMessage, deleteUnlessGone, eventGone, occurrenceErrorMessage, resetIcsEvent, seriesEndConflict } from './series-scope.ts';
import { saveEvent } from './event-save.ts';
import { deleteEvent, deleteSingleOccurrence, deleteThisAndFollowing, requestDeleteEvent } from './event-delete.ts';
import { buildEventModalContent, eventAdvancedTopics, hasCurrentAttachment, openEventModal, wireEventForm, wireVisibilityWarning } from './event-form.ts';
import { agendaEventAriaLabel, attachmentNode, eventBlockAttrs, eventDetailHead, eventMapUrl, eventWhenRelative, eventWhenText, reminderSummary, remindersShownInDetail, renderAgendaEvent, renderEventDetail, unbreakable } from './detail.ts';
import { fitPeriodLabel, getRowWeekNumber, periodLabelFallbacks, periodTitleParts, syncTodayButton, updateLabel } from './period-title.ts';
import { addMonthsClamped, monthGridKeyTarget, monthRovingDate } from './views/month-keys.ts';
import { agendaDayHeadHtml, eventForAgendaMdId, renderAgendaView } from './views/agenda.ts';
import { closeCalendarSearch } from './search.ts';
import { handleGridKeydown, layoutScheduleBlocks, renderAllDayEvent, renderWeekBand, renderWeekEvent, scrollToHour } from './views/time-grid.ts';
import { fitMonthDayCells, monthDayVisibleCap } from './views/month-fit.ts';
import { monthCollapseStep, monthListHtml, renderMonthList } from './views/month-list.ts';
import { monthBandsHtml, monthDayAriaLabel, monthDayClasses, monthMarkersHtml, monthViewClasses, renderMonthDay, renderMonthView } from './views/month.ts';
import { renderWeekView } from './views/week.ts';
import { fitDayBlock, renderBlocksView } from './views/blocks.ts';
import { renderDayEvent, renderDayView } from './views/day.ts';
import { renderPeopleView } from './views/people.ts';
import { CAL_SWIPE_AXIS, _neighborData, alignPeriodGhost, buildPeriodGhost, periodSpan, prefetchNeighbors, stepFromSwipe } from './views/period-swipe.ts';
import type { NeighborPeriod } from './views/period-swipe.ts';
import { loadUpNext, miniMonthHtml, miniMonthWanted, sidebarFiltersHtml, upNextEvents, upNextHtml, upNextNeedsLoad } from './sidebar.ts';
import { viewSwapDirection } from './views/dispatch.ts';
import { CAL_SHORTCUT_KEYS, openScheduleWarnings, periodArrowKeys, periodNavHtml, scheduleStatusHtml, syncToolbarFit, toolbarHtml, viewMenuHtml } from './toolbar.ts';
import { onPhoneQueryChange } from './page-listeners.ts';

export const __test = {
  renderMonthList,
  sidebarShown,
  alignedHourScroll,
  // R24 G1 P1-1: der Morgen von Woche/Tag beginnt mit dem fruehesten Block.
  scrollToHour,
  // R19: die Seitenleiste ab ca. 1600px - Mini-Monat, Filter aus EINER Quelle, Als Naechstes.
  miniMonthHtml, sidebarFiltersHtml, calendarFilterParts, upNextEvents,
  // Review #2049: ein gescheiterter Abruf ist ein Fehler, kein leerer Tag.
  upNextHtml, loadUpNext, upNextNeedsLoad,
  get upNext() { return calState._upNext; },
  resetUpNext() { calState._upNext = { events: null, loading: null, day: null, error: null }; },
  // Sonde 19 (#882): eine Zeile nur, wenn sie passt.
  syncToolbarFit, periodLabelFallbacks, fitPeriodLabel, miniMonthWanted,
  // #1797/#1462: der Zeitraum als Titel, die Ueberlappung als Status-Zeichen.
  periodTitleParts, scheduleStatusHtml, openScheduleWarnings,
  // R17 Schritt 8: der Fokus nach der Suche, wenn ihr Knopf gefaltet ist.
  closeSearchForTest(container: HTMLElement) { calState._container = container; calState.searchActive = true; closeCalendarSearch({ restoreView: false }); },
  setSearchActiveForTest(active: boolean) { calState.searchActive = active; },
  // #1504: der Wechsel ueber die Telefonschwelle, gemessen am echten Renderer.
  onPhoneQueryChange,
  setContainerForTest(container: HTMLElement) { calState._container = container; },
  // R21 D2: der Nachbar als Bild - gezeichnet mit SEINEN Daten, der Zustand bleibt.
  buildPeriodGhost, neighborCursor, periodSpan, alignPeriodGhost, stepFromSwipe, CAL_SWIPE_AXIS,
  setNeighborDataForTest(key: string, data: NeighborPeriod) { _neighborData.set(key, { at: performance.now(), data }); },
  clearNeighborDataForTest() { _neighborData.clear(); },
  // R21 S8: beide Nachbarn in einem Abruf je Quelle.
  prefetchNeighbors,
  neighborDataForTest(key: string) { return _neighborData.get(key)?.data ?? null; },
  // test:initials: die Scheibe einer Person im Filterblatt.
  personFilterChipsHtml,
  viewSwapDirection, unbreakable,
  eventBlockAttrs,
  // R10 L5: Liste + Detail der Agenda - Auswahl-ID und ihr Termin.
  agendaMdId, eventForAgendaMdId,
  // #1607: welches Vorkommen ein Chip meint - das Attribut und sein Leser.
  occurrenceAttr, eventForChip,
  // Die Nur-lesen-Weiche (#467) und der Anlegeweg, den sie als erstes schliesst.
  readOnly, openEventModal,
  periodStepOf, periodArrowLabels, openCalendarFilters,
  buildEventModalContent, eventAdvancedTopics, wireVisibilityWarning,
  // #1974: die Detailzeile der Wiederholung, gemessen an der echten Verdrahtung.
  renderEventDetail,
  calendarSaveErrorMessage, occurrenceErrorMessage, eventGone, deleteUnlessGone,
  // #1909: die drei Loeschwege eines Termins, am echten Undo-Ablauf.
  deleteEvent, deleteThisAndFollowing, deleteSingleOccurrence,
  // D#2330: der Reset eines ICS-Termins zeigt den Feed-Stand ohne Reload.
  resetIcsEvent, AGENDA_SELECTED_ROW,
  hasCurrentAttachment,
  attachmentNode,
  fetchWindow,
  getWeekRange,
  resolveEventColor,
  isVisibleLayer,
  normalizeCalendarView,
  defaultCalendarViewFromState,
  newEventDefaultDate,
  filterTasksForCalendar,
  tasksOnDay,
  dayGroup,
  eventsOnDay,
  passesPersonFilters,
  eventMapUrl,
  eventSourceKey,
  passesSourceFilter,
  calendarSources,
  restorePeopleFilter,
  restoreAssignedToMe,
  restoreHiddenSources,
  localCalendarDisplayName, eventLocalCalendarDisplayName, renderLocalCalendarRow, moveLocalCalendar, localCalendarUploadsToIcloud, syncLocalCalendarUploadHint, wantsIcloudRemoval, copyText, openLocalCalendarsModal, localCalendarState: state,
  persistHiddenSources,
  activeFilterCount,
  UNASSIGNED,
  eventEndDate,
  isMultiDayEvent,
  eventWhenText,
  isAllDayLike,
  agendaSegmentKind,
  deepLinkTargetDate,
  dayDeepLinkDate,
  openDeepLink,
  findDeepLinkedOccurrence,
  validDateParam,
  hasAttachment,
  attachmentUrls,
  eventWhenRelative,
  eventDetailHead,
  agendaDayHeadHtml,
  agendaEventAriaLabel,
  calendarRepeatIconHtml,
  calendarReminderIconHtml,
  monthDayAriaLabel,
  clickedTime,
  seriesEndConflict,
  hourOffset,
  monthDayClasses,
  monthViewClasses,
  monthDayVisibleCap,
  monthGridSpan,
  getMonthRange,
  monthStepCursor,
  monthDayTapAction,
  monthCollapseStep,
  monthListHtml,
  newEventDate,
  pickerColors,
  colorToSave,
  eventIconName,
  eventIconHtml,
  sameColor,
  canonicalReminderOffsets,
  reminderOffsetFromEvent,
  reminderOwnerId,
  // Die Erinnerung nach dem Terminbeginn (#1260): der Abschnitt, der sie
  // benennt, die Regel, die sie nach einer Verschiebung neu bewertet, und die
  // Leseansicht, die denselben Zeitpunkt nennen muss. Gemessen wird am
  // AUFRUFER - die Verdrahtung ueber `wireEventForm`, das Ergebnis an dem, was
  // `saveEvent` wirklich sendet -, nicht an den Helfern dazwischen.
  renderCalendarReminderSection, afterStartResolution, reminderSummary, remindersShownInDetail,
  wireEventForm, saveEvent,
  // Die Frage nach der Reichweite eines Serientermins (#1284) - dieselbe fuer
  // Speichern und Loeschen, gemessen an beiden Aufrufern.
  requestDeleteEvent,
  EVENT_COLORS,
  renderScheduleChip,
  scheduleEntryTitle,
  scheduleEntriesOnDay,
  scheduleBlocksOnDay,
  scheduleCrossesMidnight,
  state,
  layoutOverlaps,
  layoutScheduleBlocks,
  scheduleBlockTimeRange,
  renderScheduleTimeBlock,
  scheduleBandLanes,
  renderWeekView,
  renderBlocksView,
  fitDayBlock,
  renderDayView,
  renderPeopleView,
  defaultCalendarView,
  setSavedCalendarView,
  getRangeForView,
  wasteEnabled,
  wasteOccurrencesOnDay,
  renderWasteChip,
  availableLayers,
  renderAgendaView,
  renderMonthView,
  passesWasteTypeFilter,
  wasteTypeOptions,
  restoreWasteTypeFilter,
  buildLayerRowsHtml,
  periodNavHtml,
  toolbarHtml,
  viewMenuHtml,
  hourGutterLabel,
  compactHourLabel,
  syncTodayButton,
  updateLabel,
  // Tastatur und Screenreader (Critique 2026-09-24, Schritt 3).
  renderMonthDay,
  monthRovingDate,
  monthGridKeyTarget,
  addMonthsClamped,
  taskChipAriaLabel,
  renderTaskChip,
  handleGridKeydown,
  chronological,
  CAL_SHORTCUT_KEYS,
  periodArrowKeys,
  // Eine Termingrammatik, ein Zeitformat (Critique 2026-09-24, Schritt 4).
  timeSpanText,
  eventTimeText,
  eventGlyphsHtml,
  hasEventIcon,
  renderWeekEvent,
  renderDayEvent,
  renderAllDayEvent,
  // Mehrtaegige Termine als Baender (Re-Kritik 2026-09-25).
  isBandEvent,
  isMarkerEvent,
  bandSegments,
  markerBandSegments,
  multiDayPosition,
  multiDayPositionText,
  spokenDateSpan,
  bandSpokenWhen,
  renderWeekBand,
  monthBandsHtml,
  monthMarkersHtml,
  fitMonthDayCells,
  renderAgendaEvent,
  scheduleTimeLabel,
  restoreLayers,
  // #2878: die Kalenderwoche einer Zeile - Monat und Wochentitel.
  getRowWeekNumber,
};
