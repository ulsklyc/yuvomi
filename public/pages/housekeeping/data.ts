/**
 * Loading the page data and the staff log, the report month request, and the error reports of writes and loads.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { todayKey } from '/shared/date.js';
import { errorSentence, loadErrorSentence, isGone, isAlreadyDeleted } from '/utils/friendly-error.js';
import { showToast } from '/utils/toast-show.js';
import { state, housekeepingState, housekeepingHooks } from './state.ts';
import { localDayParams } from './common.ts';
import type { HousekeepingTask, VisitReport } from './types.ts';

export async function loadStaffVisits(workerId: number | string | null = state.selectedStaffId, monthValue: string = state.staffLogMonth) {
  if (!workerId) {
    state.staffVisits = [];
    return;
  }
  const res = await api.get(`/housekeeping/visits?month=${encodeURIComponent(monthValue)}&worker_id=${encodeURIComponent(workerId)}`);
  state.staffVisits = res.data?.visits || [];
}

export async function loadData() {
  const loadSeq = ++housekeepingState.loadDataSeq;
  const dayParams = localDayParams();
  // Waehrend dieses Neuladens kann jemand schon den naechsten Monat gewaehlt
  // haben (#1137): kommt dessen Bericht zuerst an, darf die Antwort hier ihn
  // nicht mit dem alten Monat ueberschreiben. Scheitert der Schritt dagegen,
  // bleibt dieses Neuladen der neueste Stand und gilt (#1174).
  const reportSeq = ++housekeepingState.reportFetchSeq;
  const reportMonth = state.reportMonth;
  const [dashboard, tasks, current, report, templates, workers, prefs] = await Promise.all([
    api.get(`/housekeeping/dashboard?${dayParams.toString()}`),
    api.get('/housekeeping/decay-tasks'),
    api.get('/housekeeping/visits'),
    // Der Berichte-Tab behaelt seinen Monat ueber jedes Neuladen (#1137). Jede
    // Aktion der Seite laedt hierueber nach; stuende der Monat nur im
    // Bedienelement, spraenge der Bericht nach dem ersten Bezahlen zurueck.
    reportMonth ? api.get(reportVisitsPath(reportMonth)) : null,
    api.get('/housekeeping/task-templates'),
    api.get(`/housekeeping/workers?${dayParams.toString()}`),
    api.get('/preferences'),
  ]);
  if (loadSeq !== housekeepingState.loadDataSeq) return;
  state.dashboard = dashboard.data;
  state.tasks = (tasks.data || []).filter((it: HousekeepingTask) => !housekeepingState.pendingTaskDeletes.has(String(it.id)));
  const currentReport = current.data || { visits: [], totals: {} };
  state.currentMonth = currentReport.month || todayKey().slice(0, 7);
  // Die Uebersicht zeigt die juengsten Besuche, egal welchen Monat der
  // Berichte-Tab gerade offen hat.
  state.recentVisits = currentReport.visits || [];
  if (reportSeq > housekeepingState.appliedReportSeq) {
    applyVisitReport(report ? report.data : currentReport);
    housekeepingState.appliedReportSeq = reportSeq;
    // Der Stepper rechnet vom angezeigten Monat aus. Ist ein Schritt inzwischen
    // gescheitert, hat er den Monat auf den damals angezeigten zurueckgestellt,
    // und dieser Bericht zeigt womoeglich einen anderen (#1174). Laeuft dagegen
    // ein spaeter gestarteter Schritt noch, gehoert der Monat ihm: er wendet
    // seinen Bericht an oder stellt beim Scheitern auf diesen hier zurueck.
    if (!(housekeepingState.reportStepInFlight > reportSeq)) state.reportMonth = reportMonth;
  }
  state.templates = templates.data || [];
  state.workers = workers.data || [];
  state.canManageWorkers = workers.can_manage === true;
  state.worker = state.workers[0] || null;
  state.currency = prefs.data?.currency ?? 'EUR';
}

/* DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin zeigte jeder
 * gescheiterte Schreibvorgang hier `err.message` - den englischen Text des
 * Servers ("Visit not found.") oder den des Browsers. Jetzt nennt der Server
 * den Fall (`reason`, server/routes/housekeeping/), und
 * utils/friendly-error.js haelt den Satz dazu; alles andere bekommt den
 * allgemeinen Satz.
 *
 * Ist das Ziel inzwischen weg (eine andere Person hat den Einsatz oder die
 * Aufgabe geloescht, schon ausgecheckt) oder schon eingecheckt, kommt die
 * Seite frisch - sonst stuende der alte Stand weiter da und scheiterte beim
 * naechsten Versuch genauso. Ein offener Dialog bleibt mit seiner Eingabe. */
/** Loeschen, das schon erledigt ist, ist kein Fehler: `reason` nennt, was hier geloescht werden sollte. */
export async function deleteUnlessGone(path: string, reason: string, options?: { keepalive?: boolean }) {
  try {
    await api.delete(path, options);
  } catch (err) {
    if (!isAlreadyDeleted(err, reason)) throw err;
  }
}

export async function reportWriteError(err: unknown) {
  showToast(errorSentence(err), 'danger');
  if (!isGone(err) && (err as { data?: { reason?: string } } | null)?.data?.reason !== 'housekeeping_already_checked_in') return;
  try {
    await loadData();
    if (state.selectedStaffId) await loadStaffVisits();
    housekeepingHooks.renderCurrentTab(document.querySelector('.page-transition') || document.body);
  } catch { /* der Toast oben nennt den Fehler */ }
}

/* Ein Ladefehler nach dem ersten Aufbau (Monat wechseln, Person waehlen): der
 * Satz zur Ursache, sonst der Ladesatz der Seite - nie der Text des Servers. */
export function reportLoadError(err: unknown) {
  showToast(loadErrorSentence(err) ?? t('housekeeping.loadError'), 'danger');
}

export function reportVisitsPath(monthValue: string) {
  return `/housekeeping/visits?month=${encodeURIComponent(monthValue)}`;
}

export function applyVisitReport(data: VisitReport | null | undefined) {
  state.visitReport = data || { visits: [], totals: {} };
  state.reports = state.visitReport.visits || [];
}
