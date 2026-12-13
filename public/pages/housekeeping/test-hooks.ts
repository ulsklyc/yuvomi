/**
 * The internals the tests reach (__test).
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { state } from './state.ts';
import { amountsHidden, visitTimeText, knownAreas, areaDatalist, shiftMonth, avatarFace } from './common.ts';
import { readOnly, readOnlyLatch, READ_SAFE_CONTROLS } from './access.ts';
import { loadData } from './data.ts';
import { payVisit, unpayVisit } from './visit-actions.ts';
import { toggleSession } from './session-actions.ts';
import { completeTask, deleteTask, focusTaskRowAfterDelete, createTask } from './task-actions.ts';
import { visitRow, visitWorkDetails, visitMenuHtml, visitPaymentMeta } from './views/visit-row.ts';
import { renderTasks } from './views/tasks.ts';
import { renderDashboard, renderWorkerSummary } from './views/dashboard.ts';
import { renderReports, showReportMonth, stepReportMonth, reportMonthNavHtml, syncReportPeriod, placeReportPeriod, REPORT_PERIOD_HEAD_QUERY } from './views/reports.ts';
import { openStaffReadModal } from './dialogs/staff-read.ts';
import { renderStaffVisitLog, renderStaff } from './views/staff.ts';
import { openTaskCreateModal } from './dialogs/task-create.ts';
import { openTaskEditModal } from './dialogs/task-edit.ts';
import { receiptField, openVisitEditModal } from './dialogs/visit-edit.ts';
import { openVisitReportModal } from './dialogs/visit-report.ts';
import { openStaffModal } from './dialogs/staff.ts';
import { renderShell } from './shell.ts';
import { describeDeepLinkError, openVisitFromDeepLink } from './deep-link.ts';

// Nur fuer die Tests (test-housekeeping-ui.js, test-housekeeping-editvisit.js):
// die Seite laeuft dort ohne DOM.
export const __test = {
  amountsHidden, visitTimeText, visitRow, visitWorkDetails,
  // R24 (G2-Haushaltshilfe-P3-1): Bereich als Auswahl der vorhandenen.
  knownAreas, areaDatalist,
  // Phase 4 (lit-html): das Gesicht einer Person, Bild oder Initialen.
  __avatarFace: avatarFace,
  describeDeepLinkError,
  openVisitFromDeepLink,
  loadData,
  renderReports,
  renderStaffVisitLog,
  showReportMonth,
  stepReportMonth,
  shiftMonth,
  visitMenuHtml,
  visitPaymentMeta,
  // #1265 P6 (test-module-readonly-ui.js): die Nur-lesen-Regel am erzeugten
  // Markup, an den Einstiegen und am Riegel.
  readOnly,
  readOnlyLatch,
  READ_SAFE_CONTROLS,
  renderShell,
  renderDashboard,
  renderWorkerSummary,
  renderTasks,
  openTaskCreateModal,
  completeTask,
  reportMonthNavHtml,
  syncReportPeriod,
  placeReportPeriod,
  REPORT_PERIOD_HEAD_QUERY,
  renderStaff,
  receiptField,
  openVisitEditModal,
  openVisitReportModal,
  openTaskEditModal,
  deleteTask,
  focusTaskRowAfterDelete,
  openStaffModal,
  openStaffReadModal,
  toggleSession,
  createTask,
  payVisit,
  unpayVisit,
  state: () => state,
};
