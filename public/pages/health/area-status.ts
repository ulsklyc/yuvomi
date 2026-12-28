/**
 * The status line of every row in the area list.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { vitalMetric } from '/utils/health-vitals.ts';
import { summarizeReport } from '/utils/health-labs.ts';
import { activityType } from '/utils/health-activity.ts';
import { PHASE } from '/shared/health-cycle/vocabulary.ts';
import { predictCycle } from '/shared/health-cycle/prediction.ts';
import { HEALTH_AREAS, HEALTH_OVERVIEW_ID } from '/utils/health-tabs.ts';
import { formatFastingDuration } from '/utils/health-fasting.ts';
import { healthPersonIsOther } from '/utils/health-person.ts';
import { medicationCurrentOn } from '/utils/health-meds.ts';
import { healthState } from './state.ts';
import type { CyclePrediction } from './views/cycle-model.ts';
import type { ActivityRow, CycleDayLogRow, CyclePeriodRow, CycleSettingsRow, LabReportRow, MedicationRow, PreventionRecordRow, VitalRow } from './types.ts';
import { fmtNum, vitalUnitText, vitalValueText } from './format.ts';
import { CYCLE_PHASE_LABEL_KEYS } from './views/cycle-model.ts';
import { overview } from './views/overview-model.ts';
import { isAvailableArea } from './detail-chrome.ts';
import { loadHealthSummary, readRoute, readSummary, type AreaRead } from './summary.ts';

// --------------------------------------------------------
// Letzter Wert / Status je Bereich (eigene Daten)
// --------------------------------------------------------
//
// Was die Zeile unter dem Namen sagt. Bewusst die EIGENEN Daten des
// angemeldeten Kontos: die Liste ist Navigation, kein Personen-Umschalter - wer
// eine andere Person ansieht, tut das im Bereich (Personen-Pille).
// Jeder Bereich für sich und still: fällt eine Abfrage aus, bleibt die Zeile
// ohne Status und die Navigation voll bedienbar. Ein Programmfehler (kein
// HTTP-Status) wird trotzdem gemeldet, statt im catch zu verschwinden.
// "Eigene" heisst beim Server `?user_id=<ich>` (#3501): ohne den Parameter
// liefern diese fuenf Bereiche auch, was andere teilen oder was man betreut,
// und der juengste Eintrag daraus stuende unter dem eigenen Namen. Vorsorge,
// Ernaehrung und Fasten nehmen ohne ihn von sich aus das eigene Konto.

/** The prediction fields the status line reads; predictCycle()'s JSDoc types the whole result as Object. */
/** A row of the due list: days_left is set there (services/prevention-due.js). */
type DueRecord = PreventionRecordRow & { days_left: number };

/** Letzte Messung ueber alle Arten: Name, Wert, Einheit. */
function vitalsStatusText(rows: VitalRow[]) {
  const latest = (rows || []).reduce((best: VitalRow | null, row: VitalRow) => (!best || String(row.measured_at) > String(best.measured_at) ? row : best), null);
  const metric = latest ? vitalMetric(latest.type) : null;
  if (!metric) return '';
  const unit = vitalUnitText(metric, latest);
  return `${t(metric.labelKey)} ${vitalValueText(metric, latest)}${unit ? ` ${unit}` : ''}`;
}

/** Die aktiven Medikamente beim Namen - was man sucht, wenn man hineingeht. */
function medsStatusText(list: MedicationRow[]) {
  const today = todayKey();
  return (list || []).filter((m) => medicationCurrentOn(m, today)).map((m) => m.name).filter(Boolean).join(', ');
}

/** Zyklustag und Phase - dieselbe Vorhersage wie Ring und Uebersicht. */
function cycleStatusText(periods: CyclePeriodRow[], settings: Partial<CycleSettingsRow> | null | undefined, logs: CycleDayLogRow[]) {
  const prediction = predictCycle(periods || [], settings || {}, todayKey(), logs || []) as CyclePrediction;
  if (prediction.isPregnant) return t('health.cycle.pregnancy.title');
  if (!prediction.hasData) return '';
  const phase = t(CYCLE_PHASE_LABEL_KEYS[prediction.phase] || CYCLE_PHASE_LABEL_KEYS[PHASE.FOLLICULAR]);
  return t('health.cycle.bubble.line1', { day: prediction.cycleDay, phase });
}

/** The areas whose list route has to be asked with the own id. */
const NEEDS_OWN_ID = new Set(['vitals', 'cycle', 'meds', 'labs', 'activity']);

const AREA_STATUS = {
  async vitals(read: AreaRead, own: string) {
    // Only the newest reading of every type: the line names the newest of all.
    return vitalsStatusText((await read('vitals', `/health/vitals${own}&latest=1`)).data);
  },
  async cycle(read: AreaRead, own: string) {
    const [periods, logs] = await Promise.all([
      read('cycle_periods', `/health/cycle/periods${own}`),
      read('cycle_logs', `/health/cycle/logs${own}`),
    ]);
    let settings = {};
    try { settings = (await read('cycle_settings', '/health/cycle/settings')).data || {}; } catch { settings = {}; }
    return cycleStatusText(periods.data, settings, logs.data);
  },
  async fasting(read: AreaRead) {
    const state = (await read('fasting', '/health/fasting/state')).data;
    const start = Date.parse(state?.active?.start_at ?? '');
    if (!Number.isFinite(start)) return '';
    return `${t('health.fasting.elapsed')}: ${formatFastingDuration((Date.now() - start) / 60000)}`;
  },
  async meds(read: AreaRead, own: string) {
    return medsStatusText((await read('medications', `/health/medications${own}`)).data);
  },
  async prevention(read: AreaRead) {
    const due = ((await read('prevention_due', '/health/prevention/due')).data || []).slice().sort((a: DueRecord, b: DueRecord) => a.days_left - b.days_left);
    const item = due[0];
    if (!item) return '';
    const when = item.days_left < 0
      ? t('health.prevention.overdueDays', { count: Math.abs(item.days_left) })
      : item.days_left === 0
        ? t('health.prevention.dueToday')
        : t('health.prevention.dueInDays', { count: item.days_left });
    return `${item.type_name} · ${when}`;
  },
  async labs(read: AreaRead, own: string) {
    const reports = (await read('labs', `/health/labs${own}`)).data || [];
    const latest = reports.reduce((best: LabReportRow | null, r: LabReportRow) => (!best || String(r.report_date) > String(best.report_date) ? r : best), null);
    if (!latest) return '';
    const sum = summarizeReport(latest);
    const date = dateText(latest.report_date);
    return sum.hasAbnormal ? `${date} · ${t('health.labs.abnormalBadge', { count: sum.abnormal })}` : date;
  },
  async activity(read: AreaRead, own: string) {
    const rows = (await read('activities', `/health/activities${own}`)).data || [];
    const latest = rows.reduce((best: ActivityRow | null, r: ActivityRow) => (!best || String(r.performed_at) > String(best.performed_at) ? r : best), null);
    if (!latest) return '';
    const preset = activityType(latest.type);
    return `${preset ? t(preset.labelKey) : latest.type} · ${dateText(latest.performed_at)}`;
  },
  async nutrition(read: AreaRead) {
    const summary = (await read('nutrition', '/health/nutrition/summary')).data;
    const kcal = Number(summary?.totals?.energy_kcal ?? 0);
    if (!(kcal > 0)) return '';
    return `${t('health.nutrition.todayTitle')}: ${fmtNum(kcal, { maximumFractionDigits: 0 })} ${t('health.nutrition.unit.kcal')}`;
  },
};

// DIE UEBERSICHT HAT DIESE DATEN SCHON. Werte, Medikamente und Zyklus laedt sie
// fuer die eigene Person ohnehin - die Zeilen lesen sie von dort, statt sie
// ein zweites Mal zu holen. Gemessen: ohne das kostete ein Aufruf der
// Gesundheit 24 statt 14 API-Anfragen, und eine Folge harter Neuladungen lief
// ins Anfragelimit des Servers (300/min).
const OVERVIEW_DERIVED = new Set(['vitals', 'meds', 'cycle']);
/** So lange haelt die Liste hoechstens ihre Marke: ein haengender Abruf
 * verbirgt die Navigation nicht. */
const STATUS_WAIT_MS = 800;

function revealAreaStatuses() {
  clearTimeout(healthState._statusRevealTimer);
  healthState._statusRevealPending = false;
  healthState._statusReveal = null;
  healthState._container?.querySelector('.health-areas')?.removeAttribute('data-health-status-pending');
}

export function maybeRevealAreaStatuses() {
  if (!healthState._statusReveal || healthState._statusReveal.loading) return;
  if (healthState._statusReveal.overview && !overview.loaded && !overview.error) return;
  revealAreaStatuses();
}

function setAreaStatus(id: string, text: string) {
  const el = healthState._container?.querySelector(`[data-health-area-status="${CSS.escape(id)}"]`);
  if (el && el.textContent !== text) el.textContent = text;
}

export async function refreshAreaStatus(id: string, read: AreaRead = readRoute) {
  const load = AREA_STATUS[id as keyof typeof AREA_STATUS];
  if (!load || !isAvailableArea(id)) return;
  const me = healthState.healthUser?.id;
  if (healthPersonIsOther(me)) { setAreaStatus(id, ''); return; }
  // Own id unknown: the line stays empty rather than asking for everyone.
  if (me == null && NEEDS_OWN_ID.has(id)) return;
  const gen = healthState._statusGen;
  let text = '';
  try {
    text = await load(read, `?user_id=${me}`);
  } catch (err) {
    if (!Number.isInteger((err as { status?: unknown })?.status)) console.error(`[Health] area status ${id}:`, err);
    return;
  }
  if (gen !== healthState._statusGen) return;
  setAreaStatus(id, text);
}

/** Werte, Medikamente, Zyklus aus der geladenen Uebersicht (eigene Person). */
export function applyOverviewStatuses() {
  // Against the page's own account, not overview.meId: while that is unknown it is
  // null like overview.personId, and the overview then holds everyone's rows.
  if (!healthState._statusesRequested || !overview.loaded || overview.error || overview.personId !== healthState.healthUser?.id) return false;
  setAreaStatus('vitals', vitalsStatusText(overview.vitals));
  setAreaStatus('meds', medsStatusText(overview.meds));
  if (healthState.cycleEnabled) setAreaStatus('cycle', cycleStatusText(overview.cyclePeriods, overview.cycleSettings, overview.cycleLogs));
  return true;
}

export function refreshAllAreaStatuses() {
  healthState._statusGen += 1;
  healthState._statusesRequested = true;
  // FREMDE PERSON, KEIN EIGENER STATUS (R23, D4): die Zeilen der Bereichsliste
  // lesen die eigenen Daten. Steht eine andere Person in der Gesundheit,
  // sagten sie "Blutdruck 120/80" ueber die falsche - sie bleiben dann leer.
  if (healthPersonIsOther(healthState.healthUser?.id)) {
    for (const area of HEALTH_AREAS({ cycleEnabled: healthState.cycleEnabled, fastingEnabled: healthState.fastingEnabled })) setAreaStatus(area.id, '');
    revealAreaStatuses();
    return;
  }
  // Steht die Uebersicht (oder laedt sie gerade fuer die eigene Person),
  // liefert sie ihre drei Zeilen selbst (renderOverviewShell).
  const overviewProvides = applyOverviewStatuses()
    || (healthState._activeArea === HEALTH_OVERVIEW_ID && !overview.loaded);
  const loads = [];
  // All rows from one request (#2360); the overview of the own account shares it.
  const me = healthState.healthUser?.id;
  const read = me == null ? readRoute : readSummary(loadHealthSummary(me));
  for (const area of HEALTH_AREAS({ cycleEnabled: healthState.cycleEnabled, fastingEnabled: healthState.fastingEnabled })) {
    if (overviewProvides && OVERVIEW_DERIVED.has(area.id)) continue;
    loads.push(refreshAreaStatus(area.id, read));
  }
  if (!healthState._statusRevealPending || healthState._statusReveal) return;
  const round = { loading: true, overview: overviewProvides };
  healthState._statusReveal = round;
  healthState._statusRevealTimer = setTimeout(revealAreaStatuses, STATUS_WAIT_MS);
  Promise.allSettled(loads).then(() => {
    if (healthState._statusReveal !== round) return;
    round.loading = false;
    maybeRevealAreaStatuses();
  });
}
