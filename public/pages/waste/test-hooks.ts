/**
 * The internals the tests reach (__test).
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { TYPE_PRESETS, WASTE_TYPE_COLORS } from './constants.ts';
import { nearestOrdinalAnchorDateKey, pickupWhenLabel, weekdayCodeOf } from './dates.ts';
import { state, wasteState } from './state.ts';
import { isUnscheduledType } from './common.ts';
import { deleteOrAlreadyGone, reportError } from './data.ts';
import { occurrenceRowHtml, originBadges, splitUpcomingByType } from './views/upcoming.ts';
import { recurrenceSummary, scheduleRowHtml, typeCardHtml, typeWithoutScheduleHtml, typeWithoutScheduleLine, unscheduledTypesHtml } from './views/types.ts';
import { onboardingHtml, remainingPresetsHtml, remainingTypePresets } from './views/onboarding.ts';
import { sourceHealthBadgeInfo, sourceRowHtml } from './views/sources.ts';
import { defaultScheduleType, fabIntent, isOnboarding, pageModeClasses, reloadAndRender, sectionVisibility } from './page-mode.ts';
import { createPresetType, moveType } from './type-actions.ts';
import { openTypeModal } from './dialogs/type.ts';
import { intervalStepperHtml, openScheduleModal, weekdayPickerHtml, weekdayPickerValue, wireIntervalStepper } from './dialogs/schedule.ts';
import { deletePickup, loadPickupAndEdit, openPickupModal } from './dialogs/pickup.ts';
import { labelTypeChipsHtml, labelTypesValue } from './dialogs/label-types.ts';
import { buildMappingDecisions, defaultLabelSelection, importErrorText, importLabelRowHtml, openImportWizard, unresolvedBlockingDiagnostics } from './dialogs/import-wizard.ts';
import { exportMappingProfileFile, loadSourceAndOpen, mappingTypesChanged, openMappingProfileImportModal, openSourceModal, sourceMappingRowHtml, triggerManualRefresh } from './dialogs/source.ts';
import { openUrlSourceWizard } from './dialogs/url-source.ts';
import { openReminderSettingsModal } from './dialogs/reminders.ts';
import { findScheduleOrigin, moveOccurrence, restoreOccurrence, skipOccurrence } from './occurrence-actions.ts';
import { deepLinkNeedsExpand, deepLinkSelectors, parseDeepLinkParams } from './deep-link.ts';
import type { WastePageState } from './types.ts';

/**
 * Die Messflaeche der Tests (test-waste-ui, test-waste-errors, test-late-modal-open).
 */
export const __test = {
  // R17/E2: wann eine Abholung ist, was unter einer Abfallart ohne Termin
  // steht, und welche Abfallart der Termin-Dialog des Primaerknopfs vorschlaegt.
  pickupWhenLabel, typeWithoutScheduleLine, defaultScheduleType, occurrenceRowHtml,
  // R17/E6: die Wochentage des Termin-Dialogs als Chips.
  weekdayPickerHtml, weekdayPickerValue, intervalStepperHtml, wireIntervalStepper,
  findScheduleOrigin, parseDeepLinkParams, deepLinkSelectors, recurrenceSummary, originBadges,
  defaultLabelSelection, unresolvedBlockingDiagnostics, buildMappingDecisions, sourceHealthBadgeInfo,
  // #2273: die Abfallarten eines Labels als Chips.
  labelTypeChipsHtml, labelTypesValue, mappingTypesChanged, importLabelRowHtml, sourceMappingRowHtml,
  splitUpcomingByType, deepLinkNeedsExpand, nearestOrdinalAnchorDateKey,
  // Die drei Zeilenbauer und die Palette: seit der Vereinheitlichung der
  // Zeilengrammatik (Audit UX 2026-09-12) tragen sie Bedingungen, die man
  // nicht mehr am Markup ablesen kann - welcher Eintrag bei welcher Position
  // im Menue steht, und dass die Preset-Farben allesamt im Raster liegen.
  typeCardHtml, scheduleRowHtml, sourceRowHtml, TYPE_PRESETS, typeWithoutScheduleHtml, remainingTypePresets, remainingPresetsHtml, WASTE_TYPE_COLORS,
  // R24 (G2-Entsorgung-P2-1/P3-2): Wochentag aus der ersten Abholung, leere Arten in einer Zeile.
  weekdayCodeOf, isUnscheduledType, unscheduledTypesHtml,
  isOnboarding, onboardingHtml, sectionVisibility, fabIntent, pageModeClasses,
  importErrorText,
  // #1909: die echten Aufrufer hinter den Fehler-Toasts, fuer test:waste-errors.
  state: () => state,
  setStateForTest(patch: Partial<WastePageState>) { Object.assign(state, patch); },
  setContainerForTest(container: HTMLElement) { wasteState._container = container; },
  reportError, reloadAndRender, deleteOrAlreadyGone,
  moveType, createPresetType, openTypeModal, openScheduleModal, openPickupModal, openSourceModal,
  loadSourceAndOpen, loadPickupAndEdit, deletePickup, openReminderSettingsModal,
  moveOccurrence, skipOccurrence, restoreOccurrence, exportMappingProfileFile,
  openImportWizard, openUrlSourceWizard, openMappingProfileImportModal, triggerManualRefresh,
};
