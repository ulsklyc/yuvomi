/**
 * The internals the tests reach (__test).
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { healthState } from './state.ts';
import { CYCLE_TREND_CHART, VITAL_SHEET_CHART } from './charts.ts';
import { cycle } from './views/cycle-model.ts';
import { READ_SAFE_ACTIONS, WRITE_HOOKS, canEditFor, cycleCanEdit, readOnly } from './access.ts';
import { meds } from './views/meds-model.ts';
import { overview } from './views/overview-model.ts';
import { activity } from './views/activity-model.ts';
import { labs } from './views/labs-model.ts';
import { prevention } from './views/prevention-model.ts';
import { vitals } from './vitals-state.ts';
import { chartMarkup } from './views/vital-chart.ts';
import { openVitalModal, valueFieldsMarkup, vitalPatchBody } from './dialogs/vital.ts';
import { deleteMedLog, openMedLogModal } from './dialogs/med-log.ts';
import { deleteMed, openMedModal } from './dialogs/med.ts';
import { deleteLabReport, openLabModal, renderResultEditor, resultEditRowMarkup, resultFormMarkup } from './dialogs/lab.ts';
import { deleteActivity, openActivityModal } from './dialogs/activity.ts';
import { openPreventionModal } from './dialogs/prevention.ts';
import { openNutritionModal, openNutritionTargetModal } from './dialogs/nutrition.ts';
import { deletePeriod, openPeriodModal } from './dialogs/period.ts';
import { openCycleImportModal } from './dialogs/cycle-import.ts';
import { deleteDayLog, openDayLogModal } from './dialogs/day-log.ts';
import { openCycleSettingsModal } from './dialogs/cycle-settings.ts';
import { overviewCaptureItems } from './fab.ts';
import { backToVitalSheet, openVitalSheet, recentMeasurementsMarkup, vitalSheetMarkup } from './views/vital-sheet.ts';
import { cardMarkup, moreMetricsMarkup } from './views/vitals-cards.ts';
import { deleteVitalWithUndo, loadHealthMembers } from './views/vitals.ts';
import { adherenceMarkup, dueRowMarkup, dueTodayMarkup, medLogHistoryMarkup, prnMeds, prnRowMarkup } from './views/meds-doses.ts';
import { medCardMarkup, medListMarkup, wireMeds } from './views/meds.ts';
import { labDetailMarkup, labTrendChart, wireLabs, wireLabsDetail } from './views/labs.ts';
import { ACTIVITY_CHART_NARROW, activityBarPath, activityChartMarkup, activityRowMarkup, wireActivity } from './views/activity.ts';
import { preventionRowMarkup, wirePrevention } from './views/prevention.ts';
import { nutritionProgressRowMarkup, nutritionRowMarkup } from './views/nutrition.ts';
import { cycleCalendarMarkup, cycleDayLabel } from './views/cycle-calendar.ts';
import { cycleBubbleMarkup, cyclePregnancyMarkup } from './views/cycle-bubble.ts';
import { cycleFooterMarkup, cycleHistoryMarkup } from './views/cycle-history.ts';
import { cycleEndPeriodToday, cyclePairMarkup, cycleStartPeriodToday, cycleTodayActionsMarkup, wireCycle } from './views/cycle.ts';
import { healthToolsHtml, overviewAdherenceMarkup, overviewBriefMarkup, overviewDueMarkup, overviewDueRowMarkup, overviewExportMarkup, overviewUpcomingMarkup, overviewVitalCardMarkup, overviewVitalsMarkup } from './views/overview-tiles.ts';
import { overviewGridMarkup, wireOverview } from './views/overview.ts';

/** The named views of setViewStateForTest(). */
type HealthViewName = 'vitals' | 'meds' | 'labs' | 'activity' | 'prevention' | 'overview' | 'cycle';

export const __test = {
  canEditFor,
  loadHealthMembers,
  personSwitcherMarkup,
  // #1265 P2: Nur-lesen-Oberflaeche. Die beiden Fragen und die Positivliste
  // des Riegels, damit die Suite sie messen kann statt sie abzuschreiben.
  readOnly,
  cycleCanEdit,
  READ_SAFE_ACTIONS,
  WRITE_HOOKS,
  // Die Verdrahtungen der Bereiche, je ueber der Wurzel ihres Views: die zweite
  // Linie des Riegels (#1265) misst die Suite an einer Wurzel, die noch das
  // Markup mit Schreibrecht traegt.
  wireCycle,
  wireMeds,
  wireActivity,
  wirePrevention,
  wireLabs,
  wireLabsDetail,
  wireOverview,
  // Die Renderer der Tabs. Reine Funktionen ueber dem Modulzustand - was sie
  // brauchen, setzt `setViewStateForTest()`.
  recentMeasurementsMarkup,
  // R8 H9: Bearbeiten von Messung und Analyt.
  openVitalModal,
  // R18: die Wertefelder des Dialogs als Formularzeilen (Paar, Dauer, Skala).
  valueFieldsMarkup,
  // Re-Critique 2026-09-27 (M3): das mobile Detailblatt und die Zeile der
  // leeren Metriken.
  openVitalSheet,
  vitalSheetMarkup,
  cardMarkup,
  moreMetricsMarkup,
  chartMarkup,
  // C4: Laborbefunde auf der Zeitachse.
  labTrendChart,
  // C7: Kalender und Trends als Paar.
  cyclePairMarkup,
  VITAL_SHEET_CHART,
  // R18: die Balken der Aktivitaet (Flaeche, Balkenform, heute im Vollton).
  activityChartMarkup, activityBarPath, ACTIVITY_CHART_NARROW,
  CYCLE_TREND_CHART,
  backToVitalSheetForTest: (type: string) => backToVitalSheet(type),
  vitalPatchBody,
  resultEditRowMarkup,
  resultFormMarkup,
  renderResultEditor,
  dueRowMarkup,
  prnRowMarkup,
  medCardMarkup,
  // R20: der Medikament-Dialog in einem Schritt (Entwurf des Einnahmeplans).
  openMedModal,
  medLogHistoryMarkup,
  labDetailMarkup,
  activityRowMarkup,
  preventionRowMarkup,
  // Naehrwerte (#1326): die Zeile des Tagebuchs und die Fortschrittszeile.
  // Beide nehmen ihre Daten als Parameter - die Fortschrittszeile bekommt
  // die Bilanz uebergeben, statt sie aus dem Modulzustand zu lesen, genau
  // damit ein Test sie fahren kann, ohne den Tab zu mounten.
  nutritionRowMarkup,
  nutritionProgressRowMarkup,
  overviewDueRowMarkup,
  // #1950: die Leser der Faelligkeit selbst, nicht nur ihre Zeile - an ihnen
  // haengt, WELCHE Medikamente heute zaehlen.
  dueTodayMarkup, overviewDueMarkup, overviewUpcomingMarkup, medListMarkup,
  // Einnahmetreue auf beiden Flaechen (R16): dieselbe Zahl, derselbe Zeitraum.
  adherenceMarkup, overviewAdherenceMarkup,
  // #1942: die Bedarfsliste - auch sie laesst ein beendetes Medikament aus.
  prnMeds,
  // Uebersicht mobil (R16): Export im Kopf, drei Kernwerte.
  overviewGridMarkup, healthToolsHtml, overviewExportMarkup, overviewVitalsMarkup,
  overviewVitalCardMarkup,
  // R21 D6: der Satz oben.
  overviewBriefMarkup,
  // R24 E9: das Erfassen-Menue am FAB (vorher die Karte „Schnell erfassen").
  overviewCaptureItems,
  cycleBubbleMarkup,
  cyclePregnancyMarkup,
  cycleTodayActionsMarkup,
  // R17 E10: der Tages-Dialog (Stufung "Weitere Angaben").
  openDayLogModal,
  cycleCalendarMarkup,
  cycleDayLabel,
  cycleHistoryMarkup,
  cycleFooterMarkup,
  // #1909: die Fehlerwege bis in ihr catch - Loeschen, Zyklus heute, und die
  // Dialoge mit eigenem Fall (gewaehlte Vorsorgeart, Import der Historie).
  deleteMed, deleteMedLog, deleteLabReport, deleteActivity, deletePeriod, deleteDayLog, deleteVitalWithUndo,
  cycleStartPeriodToday, cycleEndPeriodToday,
  openPreventionModal, openCycleImportModal,
  // #1997: die uebrigen Dialoge, deren Erfolgsweg nach dem await schliesst.
  openMedLogModal, openLabModal, openActivityModal, openNutritionTargetModal,
  openNutritionModal, openPeriodModal, openCycleSettingsModal,
  // Codex an #1971: welche Messungen die Seite gerade zeigt (nur die Ids).
  vitalRowIdsForTest: () => vitals.rows.map((row) => row.id),
  /**
   * Testseam fuer die Tab-Zustaende: EIN benannter View, EIN Patch. Die Views
   * selbst bleiben drinnen - ein Test kann Felder setzen, nicht die Objekte
   * tauschen. Wer ihn benutzt, raeumt hinterher auf; die Views sind
   * Modul-Singletons und ueberleben den einzelnen Test.
   */
  setViewStateForTest(name: HealthViewName, patch: Record<string, unknown>) {
    const views = { vitals, meds, labs, activity, prevention, overview, cycle };
    const view = views[name];
    if (!view) throw new Error(`unbekannter View: ${name}`);
    Object.assign(view, patch);
  },
  // Testseam fuer #1031: setzt `careFor` fuer die drei Berechtigungsfaelle
  // (eigene Daten, betreute Person, unbeteiligtes Mitglied), ohne das Array
  // selbst nach aussen zu geben - Tests koennen die Betreuungsliste nur ganz
  // ersetzen, nicht das Modul-interne Array direkt mutieren.
  setCareForForTest(list: unknown) {
    healthState.careFor = Array.isArray(list) ? [...list] : [];
  },
};
