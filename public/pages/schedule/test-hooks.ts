/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { initialOverviewSelection, normalizeOverviewSelection, scheduleMod } from './state.ts';
import { rangeDifference, overtimeInfo, sameFieldValues, overlayMeta, patternDaysExceedingCycleLength, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern, resolveWinningPatternId, scheduleEntryMatchKey } from './model.ts';
import { scheduleErrorMessage } from './errors.ts';
import { wireRangeFollow, reportReversedRange } from './range-fields.ts';
import { PRESET_TEMPLATES, presetShortCode, presetAlreadyThere, NUMERIC_PRESET_CODES, setShiftIconButtonIcon } from './presets.ts';
import { patternFields, formField, shiftFields, reminderOffsetField, userOptions, setOwnerContext } from './form-fields.ts';
import { overviewFetchRange } from './data.ts';
import { shiftTypeGroups, shiftTypeListHtml, availableTypeFields, shiftTypeFieldsEditor, syncTypeFieldPicker, shiftTypeRow, emptyShiftTypesState, emptyCustomFieldsState, customFieldsSection } from './views/shift-types.ts';
import { patternRow, patternDaysEditorHtml, emptyPatternState, patternsInMemberOrder } from './views/patterns.ts';
import { emptyOverrideState, emptyExtraShiftsState, overrideGroups, extraGroups } from './views/occurrences.ts';
import { planningPanel } from './views/planning.ts';
import { renderStatistics } from './views/statistics.ts';
import { renderOverview, overviewLaneHeader, buildOverviewLanes, isOvernightEntry, overviewEntryBlock, alignOverviewToNow, renderOverviewNav } from './views/overview.ts';
import { editorAction } from './dialogs/editor.ts';
import { saveCustomField } from './dialogs/custom-field.ts';
import { saveShiftTypeEdit } from './dialogs/shift-type.ts';
import { patternSaveOrder, savePatternEdit } from './dialogs/pattern.ts';
import { reportMissingShiftTypes, saveCreatedSchedule } from './dialogs/create.ts';
import { scheduleFabIntent } from './views/shell.ts';
import { action } from './actions.ts';
import type { ScheduleEntry, ScheduleOverview } from './types.ts';

// Reines Verhalten statt Text-Muster (PR #930 review): beide Funktionen sind
// bereits pur bzw. nehmen ihre Eingabe jetzt als Parameter statt sie fest aus
// `state` zu lesen - ein Test kann so echte Tage hineingeben und das Ergebnis
// pruefen, statt nur zu belegen, dass der Funktionsname im Quelltext steht.
const testDoor = { action, reportMissingShiftTypes, shiftTypeGroups, shiftTypeListHtml, PRESET_TEMPLATES, presetShortCode, presetAlreadyThere, NUMERIC_PRESET_CODES, setStatisticsEntries: (entries: ScheduleEntry[]) => { scheduleMod.statistics = { ...scheduleMod.statistics, entries }; }, availableTypeFields, shiftTypeFieldsEditor, syncTypeFieldPicker, editorAction, shiftTypeRow, patternRow, patternDaysEditorHtml, patternSaveOrder, initialOverviewSelection, renderOverview, overviewLaneHeader, planningPanel, scheduleFabIntent, renderStatistics, patternFields, formField, shiftFields, reminderOffsetField, emptyShiftTypesState, emptyPatternState, emptyOverrideState, emptyExtraShiftsState, emptyCustomFieldsState, customFieldsSection, scheduleState: () => scheduleMod.state, userOptions, setOwnerContext, overrideGroups, extraGroups, patternsInMemberOrder, rangeDifference, wireRangeFollow, reportReversedRange, saveCreatedSchedule, saveCustomField, saveShiftTypeEdit, savePatternEdit, setRootForTest: (element: HTMLElement | undefined) => { scheduleMod.root = element; scheduleMod.scheduleTablist = null; }, setShiftIconButtonIcon, overtimeInfo, sameFieldValues, overlayMeta, buildOverviewLanes, normalizeOverviewSelection, setOverviewForTest: (next: Partial<ScheduleOverview>) => { scheduleMod.overview = { ...scheduleMod.overview, ...next }; }, isOvernightEntry, overviewEntryBlock, alignOverviewToNow, renderOverviewNav, overviewFetchRange, patternDaysExceedingCycleLength, scheduleErrorMessage, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern, resolveWinningPatternId, scheduleEntryMatchKey };

/**
 * The test door, loosened like the budget and shopping doors: the suites call the functions with
 * plain objects and read back what they return, so the parameters stay open (any); the return
 * values and the constants keep their types.
 */
type LooseDoor<T> = {
  [K in keyof T]: T[K] extends (...args: any[]) => infer R ? (...args: any[]) => R : T[K];
};

export const __test: LooseDoor<typeof testDoor> = testDoor;
