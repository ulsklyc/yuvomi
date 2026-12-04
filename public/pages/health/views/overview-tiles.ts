/**
 * The tiles of the overview: due doses, adherence, vitals, cycle, upcoming, export.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { dateText, dateRangeText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { addLocalDays, todayKey } from '/shared/date.js';
import { nowFields } from '/shared/timezone.js';
import { openModal } from '/components/modal.js';
import { pageToolsMenuHtml } from '/utils/popover-menu.js';
import { computeVitalSeries, VITAL_METRICS } from '/utils/health-vitals.js';
import { computeDueDoses, computeAdherence } from '/utils/health-meds.js';
import { upcomingDoses, computeAdherenceStreak } from '/utils/health-overview.js';
import { predictCycle } from '/shared/health-cycle.js';
import { cardEmptyRowHtml } from '/utils/empty-state.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { healthState } from '../state.ts';
import type { MedicationRow, MedicationLogRow } from '../types.ts';
import { fmtDelta, fmtNum, fmtVitalDelta, vitalCardValue, vitalUnitText } from '../format.ts';
import { canEditFor, readOnly } from '../access.ts';
import { ADHERENCE_WINDOW_DAYS } from './meds-model.ts';
import { EXPORT_AREAS, OVERVIEW_EXPORT_DAYS, overview, overviewAllLogs, overviewAllSchedules, overviewFindLog, overviewScheduledLogs } from './overview-model.ts';
import { reportError } from '../reload.ts';
import { deltaMarkup, sparklineMarkup } from './vitals-cards.ts';
import { OVERVIEW_DOSE_HOOKS, acknowledgeDose, doseActionsMarkup, doseCheckMarkup, doseInFlight, markDoseCheck, medNameOf, sendScheduledDose, setDoseBusy } from './meds-doses.ts';
import { reloadMedViews } from './meds.ts';
import { cycleCountdownText, cyclePregnancyWeekText } from './cycle-bubble.ts';

/**
 * @param {string} icon
 * @param {string} titleKey
 * @param {string} body
 * @param {string} [part]
 * @param {{ action?: string }} [link]  Mit `action` ist der Titel der Weg in
 *        den Bereich hinter der Karte (`.section-title-link`, layout.css) -
 *        kein zweiter "Alle anzeigen"-Knopf, kein neuer Text.
 */
export function overviewCard(icon: string, titleKey: string, body: string, part = '', { action = '' }: { action?: string } = {}) {
  const title = action
    ? `<button type="button" class="section-title-link" data-action="${esc(action)}">${esc(t(titleKey))}<i data-lucide="chevron-right" aria-hidden="true"></i></button>`
    : esc(t(titleKey));
  return `
    <section class="health-overview__card${part ? ` health-overview__card--${part}` : ''}">
      <header class="health-overview__card-head">
        <i data-lucide="${esc(icon)}" class="health-overview__card-icon" aria-hidden="true"></i>
        <h3 class="health-overview__card-title u-section-title">${title}</h3>
      </header>
      <div class="health-overview__card-body">${body}</div>
    </section>`;
}

/**
 * Das Werkzeug im Modulkopf: der CSV-Export. Ein Eintrag ist ein Knopf, kein
 * Menue (Kopfregel, `pageToolsMenuHtml`); kommt ein zweiter dazu, wird daraus
 * von selbst das "..."-Menue.
 */
export function healthToolsHtml() {
  return pageToolsMenuHtml({
    id: 'health-tools-menu',
    label: t('common.moreActions'),
    items: [{ action: 'health-export', label: t('health.export.title'), icon: 'download' }],
  });
}

/** Der Export als Dialog: Zeitraum und je Bereich ein Download. */
export function openHealthExport() {
  if (!overview.exportRange.from && !overview.exportRange.to) {
    const today = todayKey();
    overview.exportRange = { from: addLocalDays(today, -(OVERVIEW_EXPORT_DAYS - 1)), to: today };
  }
  openModal({
    title: t('health.export.title'),
    content: overviewExportMarkup(),
    size: 'sm',
    dirtyGuard: false,
    onSave(panel) {
      if (window.lucide) window.lucide.createIcons({ el: panel });
      const fromEl = panel.querySelector('#ov-export-from');
      const toEl = panel.querySelector('#ov-export-to');
      const rerender = () => rerenderExportButtons(panel);
      fromEl?.addEventListener('change', () => { overview.exportRange.from = fromEl.value || null; rerender(); });
      toEl?.addEventListener('change', () => { overview.exportRange.to = toEl.value || null; rerender(); });
    },
  });
}

// --- Zyklus-Kachel ("Nächste Periode") ---
//
// Dieselbe predictCycle()-Funktion wie der Zyklus-Tab, keine zweite Rechnung -
// nur mit den unter eigenem Namen geladenen Ressourcen (overview.cyclePeriods/
// -Logs/-Settings, siehe loadOverview()). Sichtbarkeit ergibt sich allein aus
// den Daten: cycleEnabled blendet die Kachel fuer einen Betrachter aus, dem
// der Zyklus-Tab selbst schon verborgen waere, und `hasData` blendet sie aus,
// wenn die gezeigte Person (eigene oder Familienperson) keine auswertbare
// Perioden-Historie hat - die API filtert dabei schon nach Sichtbarkeit
// (visibilityClause), hier ist keine zweite Pruefung noetig.

/** Die Felder der Vorhersage, die die Kachel liest (predictCycle() liefert `Object`). */
interface CyclePrediction {
  hasData: boolean;
  isPregnant: boolean;
  pregnancy?: { hasDue?: boolean } | null;
  perimenopause?: boolean;
  nextStart: string;
  nextStartRange?: { min: string; max: string } | null;
}

function overviewCyclePrediction(): CyclePrediction | null {
  if (!healthState.cycleEnabled) return null;
  const settings = (overview.personId === overview.meId && overview.cycleSettings) ? overview.cycleSettings : {};
  return predictCycle(overview.cyclePeriods, settings, todayKey(), overview.cycleLogs) as CyclePrediction;
}

export function overviewCycleTileMarkup() {
  const prediction = overviewCyclePrediction();
  if (!prediction || !prediction.hasData) return '';

  let titleKey;
  let value;
  let sub = '';
  if (prediction.isPregnant) {
    // Schwangerschaft: SSW-Zeile statt Vorhersage (cyclePregnancyWeekText(),
    // dieselbe Funktion wie cycleBubbleMarkup() - nicht zweimal ausrechnen).
    // Ohne Entbindungstermin bleibt nur der Titel selbst, exakt wie dort.
    const p: { hasDue?: boolean } = prediction.pregnancy || {};
    titleKey = 'health.cycle.pregnancy.title';
    value = p.hasDue ? cyclePregnancyWeekText(p) : t('health.cycle.pregnancy.title');
  } else {
    titleKey = 'health.cycle.status.nextPeriod';
    // Perimenopause: Spanne statt Einzeldatum, mit dem Mittelwert als
    // Unterzeile - dieselbe Fallunterscheidung wie cycleStatsMarkup() im
    // Zyklus-Tab selbst (siehe dort für die ausführliche Begründung).
    const range = (prediction.perimenopause && prediction.nextStartRange) ? prediction.nextStartRange : null;
    value = range
      ? dateRangeText(range.min, range.max)
      : dateText(prediction.nextStart);
    sub = range
      ? t('health.cycle.status.nextPeriodRangeSub', { date: dateText(prediction.nextStart) })
      : cycleCountdownText(prediction);
  }

  // Ganze Kachel klickbar (button statt section) - deshalb Ueberschrift als
  // <span>, kein <h3>: ein Button darf laut Inhaltsmodell keine
  // Ueberschriften-Kindelemente tragen, nur Phrasing Content.
  return `
    <button type="button" class="health-overview__card health-overview__card--link" data-action="ov-go-cycle">
      <span class="health-overview__card-head">
        <i data-lucide="droplet" class="health-overview__card-icon" aria-hidden="true"></i>
        <span class="health-overview__card-title u-section-title">${esc(t(titleKey))}</span>
      </span>
      <span class="health-overview__card-body">
        <span class="health-overview__cycle-value">${esc(value)}</span>
        ${sub ? `<span class="health-overview__cycle-sub">${esc(sub)}</span>` : ''}
      </span>
    </button>`;
}

// --- Heute fällig (identische Logik wie dueTodayMarkup im Meds-Tab) ---

/** Eine faellige Dosis, wie computeDueDoses() sie liefert. */
type DueDose = { scheduleId: number | null; medicationId: number | null; date: string; time: string; scheduledAt: string; dose_qty: number | null };

export function overviewDueMarkup() {
  const today = todayKey();
  const due = computeDueDoses(overviewAllSchedules(), { from: today, to: today });
  if (!due.length) {
    // Die Karte "Heute faellig" ohne Dosis: die ruhige Zeile der Karten (R22, D12).
    return cardEmptyRowHtml(t('health.meds.dueToday.empty'));
  }
  const own = canEditFor(overview.personId, overview.meId);
  const rows = due.map((dose) => {
    const med = overview.meds.find((m) => m.id === dose.medicationId);
    return overviewDueRowMarkup(dose, med, overviewFindLog(dose), own);
  }).join('');
  return `<ul class="health-meds__due-list">${rows}</ul>`;
}

export function overviewDueRowMarkup(dose: DueDose, med: MedicationRow | null | undefined, log: MedicationLogRow | null | undefined, own: boolean) {
  const name = med ? med.name : '';
  const doseText = dose.dose_qty != null ? ` · ${t('health.meds.doseQty', { count: fmtNum(dose.dose_qty) })}` : '';
  // Dieselbe rechte Seite wie im Medikamente-Tab, aus DEMSELBEN Renderer:
  // hier fehlten einmal Klasse und Label-Span, und der Fix von dort erreichte
  // diese Zeile nicht (Critique 2026-08-13).
  return `
    <li class="list-row health-dose health-dose--check">
      ${doseCheckMarkup(dose, log, name, own, OVERVIEW_DOSE_HOOKS)}
      <span class="health-dose__time">${esc(dose.time)}</span>
      <span class="list-row__name health-dose__name">${esc(name)}${esc(doseText)}</span>
      ${doseActionsMarkup(dose, log, name, own, OVERVIEW_DOSE_HOOKS)}
    </li>`;
}

export async function handleOverviewDose(btn: HTMLButtonElement, action: string) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const medId = Number(btn.dataset.medId);
  if (doseInFlight.has(medId)) return;
  const logId = btn.dataset.logId ? Number(btn.dataset.logId) : null;
  const scheduleId = btn.dataset.scheduleId ? Number(btn.dataset.scheduleId) : null;
  const scheduledAt = btn.dataset.scheduledAt || null;
  const dose = btn.dataset.dose !== '' ? Number(btn.dataset.dose) : null;

  setDoseBusy(medId, true);
  if (action === 'take') markDoseCheck(btn, true);
  try {
    const booked = await sendScheduledDose({ medId, logId, scheduleId, scheduledAt, dose, action });

    acknowledgeDose(booked, medNameOf(medId), action);
    await reloadAfterSave(() => reloadMedViews());
    setDoseBusy(medId, false);
  } catch (err) {
    console.error('[Health] overview dose error:', err);
    setDoseBusy(medId, false);
    markDoseCheck(btn, false);
    reportError(err, 'health.meds.doseError', reloadMedViews, { fromDialog: false });
  }
}

// --- Adherence-Quote + Streak ---

export function overviewAdherenceMarkup() {
  const today = todayKey();
  // Die Quote über dasselbe Fenster wie die Medikamenten-Seite; die Serie
  // darunter zählt weiter über die ganze geladene Rückschau.
  const from = addLocalDays(today, -(ADHERENCE_WINDOW_DAYS - 1));
  const schedules = overviewAllSchedules();
  const planned = computeDueDoses(schedules, { from, to: today }).length;
  const logs = overviewScheduledLogs().filter((l) => {
    const k = String(l.scheduled_at || l.taken_at || l.created_at || '').slice(0, 10);
    return k >= from && k <= today;
  });
  const a = computeAdherence(logs, planned);
  const streak = computeAdherenceStreak(schedules, overviewScheduledLogs(), { today });

  if (a.rate === null) {
    return `<div class="metric-card__note">${esc(t('health.overview.adherence.noData'))}</div>`;
  }
  // Frühzustand ohne Vorwurf: solange nichts protokolliert ist, kein „0 %".
  if (a.taken === 0) {
    return `<div class="metric-card__note">${esc(t('health.overview.adherence.notStarted'))}</div>`;
  }
  const pct = Math.round(a.rate * 100);
  // Die Streak-Kachel erscheint erst ab Tag 1 — eine „🔥 0"-Serie zu zeigen wäre
  // demotivierend statt anspornend.
  const streakStat = streak > 0
    ? `<div class="health-overview__stat">
        <span class="health-overview__stat-value">
          <i data-lucide="flame" class="health-overview__streak-icon" aria-hidden="true"></i>${esc(fmtNum(streak))}
        </span>
        <span class="health-overview__stat-label">${esc(t('health.overview.adherence.streakLabel'))}</span>
      </div>`
    : '';
  return `
    <div class="health-overview__adherence">
      <div class="health-overview__stat">
        <span class="health-overview__stat-value">${esc(fmtNum(pct))}%</span>
        <span class="health-overview__stat-label">${esc(t('health.overview.adherence.period', { days: ADHERENCE_WINDOW_DAYS }))}</span>
        <div class="metric-card__progress"><span style="--fill:${pct / 100}"></span></div>
      </div>
      ${streakStat}
    </div>`;
}

// --- Letzte Vitalwerte (Karten, Klick navigiert zum Vitalwerte-Tab) ---

/** Wie viele Vitalkennzahlen die Uebersicht auf dem Telefon zeigt. */
const OVERVIEW_PHONE_VITALS = 2;

/**
 * ZWEI KERNWERTE AUF DEM TELEFON (Critique 2026-10-05, R16). Neun Kacheln
 * waren dort 575px - unter "Heute faellig" und der Bereichsliste, auf einer
 * Seite, deren Wurzel die Uebersicht IST. Die zwei zuletzt gemessenen bleiben
 * (EINE Reihe im zweispaltigen Raster; mit vieren mass die Seite 1521px, das
 * Ziel sind unter 1500);
 * die uebrigen tragen `--extra` und sind unter der Telefon-Grenze per CSS
 * verborgen (health.css). Sie bleiben im Baum, damit die Breite allein
 * entscheidet - kein Neuzeichnen beim Drehen. Der Kartentitel fuehrt zu allen.
 *
 * NUR WAS GEMESSEN IST, BEKOMMT EINE KACHEL (R21, Critique 2026-10-21, D6). Ohne
 * Wert stand je Messart ein graues Feld mit "-" und "Noch kein Wert" - bei
 * einem Kind ohne Messung neun davon, 145.200px² am Laptop fuer keine einzige
 * Auskunft. Eine Messart ohne Wert faellt weg (erfasst wird ueber "Schnell
 * erfassen" oder den Bereich); ist gar nichts gemessen, steht EINE ruhige
 * Zeile mit der Erfassen-Aktion da.
 */
export function overviewVitalsMarkup() {
  const today = todayKey();
  const entries = VITAL_METRICS.map((metric) => ({
    metric,
    series: computeVitalSeries(overview.vitals, { type: metric.type, range: 'month', anchor: today }),
  })).filter((entry) => entry.series.latest);
  if (!entries.length) return overviewVitalsEmptyMarkup();
  const core = new Set(entries
    .slice()
    .sort((a, b) => (String((a.series.latest as { measured_at: string }).measured_at) < String((b.series.latest as { measured_at: string }).measured_at) ? 1 : -1))
    .slice(0, OVERVIEW_PHONE_VITALS)
    .map((entry) => entry.metric.type));
  const cards = entries
    .map(({ metric, series }) => overviewVitalCardMarkup(metric, series, { extra: !core.has(metric.type) }))
    .join('');
  return `<div class="health-overview__vitals-grid metric-rows">${cards}</div>`;
}

/** Die ruhige Zeile, wenn noch nichts gemessen ist. */
function overviewVitalsEmptyMarkup() {
  // Ohne eigene Erfassen-Aktion (R24, E9): sie stand als zweiter Weg neben
  // dem FAB-Menue „+ Erfassen", das den Messwert ebenso anbietet.
  return cardEmptyRowHtml(t('health.vitals.emptyTitle'));
}

/**
 * DER SATZ OBEN (R21, Critique 2026-10-21, D6 "Gesundheit als Briefing"). Die
 * Uebersicht begann mit einer Wand aus Kennzahlen; was sich getan hat, musste
 * man aus neun Kacheln und ihren Pfeilen zusammensetzen. Jetzt steht oben EIN
 * Satz aus vorhandenen Daten: was sich seit der letzten Messung veraendert hat,
 * die drei zuletzt gemessenen Messarten. Er nennt Richtung und Betrag, nie eine
 * Bewertung ("besser", "zu hoch") - die Zahl gehoert der Person, das Urteil
 * ihrer Aerztin. Die Stimmung bleibt draussen: ihr Unterschied ist eine Stufe,
 * keine Menge. Ohne Vorwert nennt der Satz den letzten Wert; ohne jede Messung
 * gibt es keinen Satz (die ruhige Zeile der Vitalwerte sagt es).
 */
export function overviewBriefMarkup() {
  const today = todayKey();
  const measured = VITAL_METRICS
    .filter((metric) => metric.format !== 'scale')
    .map((metric) => ({ metric, series: computeVitalSeries(overview.vitals, { type: metric.type, range: 'month', anchor: today }) }))
    .filter(({ series }) => series.latest)
    .sort((a, b) => (String((a.series.latest as { measured_at: string }).measured_at) < String((b.series.latest as { measured_at: string }).measured_at) ? 1 : -1));
  if (!measured.length) return '';
  const changed = measured.filter(({ series }) => series.deltas.value_num !== null).slice(0, 3);
  const text = changed.length
    ? t('health.overview.brief.changes', { list: briefList(changed.map(({ metric, series }) => briefChangeText(metric, series))) })
    : t('health.overview.brief.latest', { list: briefList(measured.slice(0, 3).map(({ metric, series }) => {
      const card = vitalCardValue(metric, series.latest);
      return t('health.overview.brief.item', { metric: t(metric.labelKey), value: `${card.value}${card.unit ? ` ${card.unit}` : ''}` });
    })) });
  return `<p class="health-brief" role="status">${esc(text)}</p>`;
}

/** Eine Vitalkennzahl, wie VITAL_METRICS sie fuehrt. */
interface VitalMetric {
  type: string;
  icon: string;
  labelKey: string;
  format?: string;
}

/** Eine Veraenderung als Satzteil: "Gewicht -0,2 kg", "Blutdruck -4/-2 mmHg", "Schlaf unveraendert". */
function briefChangeText(metric: VitalMetric, series: ReturnType<typeof computeVitalSeries>) {
  const label = t(metric.labelKey);
  const d = series.deltas;
  const unit = vitalUnitText(metric, series.latest);
  const withUnit = (value: string) => (unit ? `${value} ${unit}` : value);
  if (metric.format === 'pair') {
    if (!d.value_num && !d.value_num2) return t('health.overview.brief.same', { metric: label });
    return t('health.overview.brief.item', { metric: label, value: withUnit(`${fmtDelta(d.value_num ?? 0)}/${fmtDelta(d.value_num2 ?? 0)}`) });
  }
  if (!d.value_num) return t('health.overview.brief.same', { metric: label });
  const delta = fmtVitalDelta(metric, d.value_num);
  return t('health.overview.brief.item', { metric: label, value: metric.format === 'duration' ? delta : withUnit(delta) });
}

/** "A, B und C" in der Grammatik der App-Sprache. */
function briefList(items: string[]) {
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(items);
  } catch {
    return items.join(', ');
  }
}

export function overviewVitalCardMarkup(metric: VitalMetric, series: ReturnType<typeof computeVitalSeries>, { extra = false }: { extra?: boolean } = {}) {
  const latest = series.latest;
  const label = t(metric.labelKey);

  let valueHtml;
  let metaHtml = `<span class="metric-card__note">${esc(t('health.vitals.noValue'))}</span>`;
  if (latest) {
    const card = vitalCardValue(metric, latest);
    const unit = esc(card.unit);
    valueHtml = `<span class="metric-card__value">${esc(card.value)}</span>${unit ? ` <span class="metric-card__unit">${unit}</span>` : ''}`;
    metaHtml = `
      <span class="metric-card__meta">
        ${deltaMarkup(series.deltas.value_num, metric)}
        <span>${esc(dateText((latest as { measured_at: string }).measured_at))}</span>
      </span>`;
  } else {
    valueHtml = '<span class="metric-card__value metric-card__value--empty">-</span>';
  }

  // --inset: die Kachel liegt IN der Übersichtskarte (Kasten-in-Kasten,
  // Muster vorher .health-overview__card .health-metric-card).
  // EINE KACHEL (R24, Critique G5 P2-6): dieselbe Bauform wie im Bereich -
  // Kopf, Wert, Trendlinie, Meta. Die Uebersicht trug sie ohne Trendlinie,
  // als zweite Kachelsorte neben der des Bereichs.
  return `
    <button type="button" class="metric-card metric-card--select metric-card--inset${extra ? ' health-overview__vital--extra' : ''}" data-vital-nav="${esc(metric.type)}">
      <span class="metric-card__head">
        <i data-lucide="${esc(metric.icon)}" class="metric-card__icon" aria-hidden="true"></i>
        <span class="metric-card__label">${esc(label)}</span>
      </span>
      <span class="metric-card__body">${valueHtml}</span>
      ${latest ? sparklineMarkup(series.points, 'value_num', metric) : ''}
      ${metaHtml}
    </button>`;
}

// --- Nächste Erinnerungen (heute noch offene Zeitfenster, reine Anzeige) ---

export function overviewUpcomingMarkup() {
  // „Welche Dosis steht heute noch aus" ist eine Frage an die Uhr, also an die
  // Anzeigezone. `toLocalDateKey(new Date())` war der Browser-Tag und
  // `getHours()` die Browser-Stunde: auf einem Geraet in einer anderen Zone
  // wurden Zeitfenster als verstrichen gefuehrt, die es noch gar nicht waren
  // (#829, Nachlese #851).
  const now = nowFields();
  const p2 = (n: number) => String(n).padStart(2, '0');
  const today = `${now.year}-${p2(now.month)}-${p2(now.day)}`;
  const nowTime = `${p2(now.hour)}:${p2(now.minute)}`;
  const up = upcomingDoses(overviewAllSchedules(), overviewAllLogs(), { today, nowTime, limit: 5 });
  if (!up.length) {
    return cardEmptyRowHtml(t('health.overview.reminders.empty'));
  }
  const rows = up.map((dose) => {
    const med = overview.meds.find((m) => m.id === dose.medicationId);
    const doseText = dose.dose_qty != null ? ` · ${t('health.meds.doseQty', { count: fmtNum(dose.dose_qty) })}` : '';
    return `
      <li class="list-row health-overview-reminder">
        <span class="health-dose__time">${esc(dose.time)}</span>
        <span class="list-row__name health-dose__name">${esc(med ? med.name : '')}${esc(doseText)}</span>
      </li>`;
  }).join('');
  return `<ul class="health-overview__reminders-list">${rows}</ul>`;
}

// --- CSV-Export je Bereich (Server-Route, Muster wie Budget-Stats-Export) ---

function overviewExportHref(area: string) {
  const { from, to } = overview.exportRange;
  const params = new URLSearchParams();
  if (overview.personId) params.set('user_id', String(overview.personId));
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const q = params.toString();
  return `/api/v1/health/export/${area}${q ? `?${q}` : ''}`;
}

function exportButtonsMarkup() {
  return EXPORT_AREAS.map((e) => `
    <a class="btn btn--secondary health-overview__export-btn" href="${esc(overviewExportHref(e.area))}"
       download data-export-area="${esc(e.area)}">
      <i data-lucide="${esc(e.icon)}" class="icon-md" aria-hidden="true"></i>${esc(t(e.labelKey))}
    </a>`).join('');
}

export function overviewExportMarkup() {
  const { from, to } = overview.exportRange;
  return `
    <div class="health-overview__export">
      <div class="health-overview__export-range">
        <div class="form-field">
          <label class="form-label" for="ov-export-from">${esc(t('health.export.rangeFrom'))}</label>
          <yuvomi-datepicker id="ov-export-from" type="date" value="${esc(from || '')}"></yuvomi-datepicker>
        </div>
        <div class="form-field">
          <label class="form-label" for="ov-export-to">${esc(t('health.export.rangeTo'))}</label>
          <yuvomi-datepicker id="ov-export-to" type="date" value="${esc(to || '')}"></yuvomi-datepicker>
        </div>
      </div>
      <div class="health-overview__export-buttons" id="ov-export-buttons">${exportButtonsMarkup()}</div>
      <div class="health-overview__export-hint">${esc(t('health.export.hint'))}</div>
    </div>`;
}

function rerenderExportButtons(root = overview.root) {
  const host = root?.querySelector('#ov-export-buttons');
  if (!host) return;
  host.replaceChildren();
  host.insertAdjacentHTML('beforeend', exportButtonsMarkup());
  if (window.lucide) window.lucide.createIcons({ el: host });
}
