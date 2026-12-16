/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey } from '/shared/date.js';
import { emptyStateHTML, loadErrorHTML } from '/utils/empty-state.js';
import { STATISTICS_RANGES, scheduleMod, scheduleHooks } from '../state.ts';
import { shiftMinutes, statisticBounds, DEFAULT_WEEKLY_HOURS, overtimeInfo, monthKey, formatHours } from '../model.ts';
import { userName } from '../access.ts';
import { formField, scheduleLoadingHtml, userOptions } from '../form-fields.ts';
import type { ShiftType } from '../types.ts';

type StatItem = { type: ShiftType; count: number; minutes: number; hasHours: boolean };

function statisticsSummary() {
  const types = new Map<number, StatItem>();
  let freeDays = 0;
  for (const entry of scheduleMod.statistics.entries) {
    if (!entry.shift_type) { freeDays += 1; continue; }
    const id = Number(entry.shift_type.id);
    const item = types.get(id) || { type: entry.shift_type, count: 0, minutes: 0, hasHours: false };
    const minutes = shiftMinutes(entry.shift_type);
    item.count += 1;
    if (minutes != null) { item.minutes += minutes; item.hasHours = true; }
    types.set(id, item);
  }
  const values = [...types.values()].sort((a, b) => b.count - a.count || a.type.name.localeCompare(b.type.name));
  return { values, freeDays, totalCount: values.reduce((total, item) => total + item.count, 0), totalMinutes: values.reduce((total, item) => total + item.minutes, 0) };
}

/**
 * `magnitudeOf` gives the raw number the bar length compares (count or
 * minutes); `valueFor` gives its display string ("9" vs "9 h"). The bar
 * scales relative to the largest item in THIS list, not a fixed axis - a
 * floor keeps the smallest bar visible instead of collapsing to a hairline.
 */
function statisticsRows(items: StatItem[], valueFor: (item: StatItem) => string, magnitudeOf: (item: StatItem) => number, emptyLabel: string): string {
  if (!items.length) return '<p class="schedule-stat-empty">' + esc(emptyLabel) + '</p>';
  const max = Math.max(...items.map(magnitudeOf), 1);
  return '<div class="schedule-stat-list">' + items.map((item) => {
    const scale = Math.max(0.03, magnitudeOf(item) / max).toFixed(3);
    const color = esc(item.type.color);
    const name = esc(shiftTypeLabel(item.type));
    return '<div class="schedule-stat-row">'
      + '<div class="schedule-stat-row__head">'
      + '<span class="schedule-swatch" style="--schedule-color:' + color + '"></span>'
      + '<span class="schedule-stat-row__name">' + name + '</span>'
      + '<strong>' + esc(valueFor(item)) + '</strong>'
      + '</div>'
      + '<div class="schedule-stat-row__track"><div class="schedule-stat-row__fill" style="--schedule-color:' + color + '; --bar-scale:' + scale + '"></div></div>'
      + '</div>';
  }).join('') + '</div>';
}

/**
 * Wechselt den Berichtszeitraum der Auswertung - aus dem Segment wie aus dem
 * schmalen Auswahlfeld (R9 M11).
 *
 * Review zu #1099: ++statisticsRequestId hier, aus demselben Grund wie beim
 * Wochenwechsel in Overview (++overviewRequestId) - ohne den Zaehler
 * weiterzudrehen, besteht eine noch laufende Anfrage von VOR dem Range-Wechsel
 * ihren statisticsRequest === statisticsRequestId-Vergleich weiterhin und
 * zeichnet die Zahlen des ALTEN Bereichs unter der neu gewaehlten Spanne.
 * `error: false` daneben, sonst ueberlebt ein Fehlerzustand vom vorigen
 * Bereich den Wechsel.
 */
export function setStatisticsRange(range: string): void {
  if (!STATISTICS_RANGES.some(([value]) => value === range)) return;
  scheduleMod.statistics = { ...scheduleMod.statistics, range, entries: [], bounds: null, loading: false, error: false };
  ++scheduleMod.statisticsRequestId;
  scheduleHooks.renderPage!();
  applyStatistics();
}

/**
 * KEIN ANWENDEN-KNOPF (R19, Critique 2026-10-16): wer Person oder Zeitraum
 * wechselte, sah bis zum Tipp auf "Auswertung anzeigen" die alten oder gar
 * keine Zahlen. Jede Aenderung im Filter rechnet jetzt sofort neu - ueber
 * denselben Weg wie vorher das Absenden (submitForm, Generationszaehler).
 */
export function applyStatistics(): void {
  scheduleMod.root?.querySelector<HTMLFormElement>('form[data-form="statistics"]')?.requestSubmit?.();
}

export function renderStatistics() {
  const bounds = scheduleMod.statistics.bounds || statisticBounds();
  const summary = statisticsSummary();
  const weeklyHours = scheduleMod.state.weeklyHours ?? DEFAULT_WEEKLY_HOURS;
  // S-24: aus heisst wirklich aus - keine Karte, kein Rechnen, nicht nur ein
  // verstecktes Ergebnis. `overtime?.over` unten bleibt dieselbe Pruefung wie
  // zuvor, `null` faellt einfach durch wie ein "kein Ueberschuss"-Ergebnis es
  // auch schon tat.
  const overtime = scheduleMod.state.overtimeEnabled ? overtimeInfo(scheduleMod.statistics.entries, weeklyHours) : null;
  const selectedUser = scheduleMod.statistics.userId || scheduleMod.currentUserId;
  const range = scheduleMod.statistics.range;
  const countItems = [...summary.values];
  const hourItems = summary.values.filter((item) => item.hasHours);
  const controls = range === 'months'
    ? formField(t('schedule.monthFrom'), '<input class="form-input" required type="month" name="month_from" value="' + esc(scheduleMod.statistics.monthFrom || monthKey()) + '">', '', { star: false })
      + formField(t('schedule.monthTo'), '<input class="form-input" required type="month" name="month_to" value="' + esc(scheduleMod.statistics.monthTo || monthKey()) + '">', '', { star: false })
    : range === 'custom'
      // S-06: "Valid from/until" ist Muster-Vokabular (patternFields() oben) -
      // ein Berichtszeitraum ist kein Gueltigkeitsfenster. rangeFrom/rangeTo
      // sind dieselben Schluessel, die Override-/Extra-Bereiche schon tragen.
      ? formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(scheduleMod.statistics.from || bounds?.from || todayKey()) + '"></yuvomi-datepicker>', '', { star: false })
        + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(scheduleMod.statistics.to || bounds?.to || todayKey()) + '"></yuvomi-datepicker>', '', { star: false })
      : '';
  // Ohne `bounds` gibt es keine Auswertung, sondern einen ungueltigen Zeitraum:
  // `statisticBounds()` antwortet mit null, `refreshStatistics()` wirft, und der
  // catch-Zweig rendert genau hierher zurueck. Vorher stand da `bounds.from` -
  // ein TypeError, noch bevor der Fehler-Toast lief. Die Seite blieb auf dem
  // vorigen Ergebnis stehen und sagte nichts.
  // Ein fehlgeschlagener Ladevorgang darf NIE als "0 Schichten - 0 h" landen -
  // das ist von einem echten leeren Monat nicht zu unterscheiden und ohne den
  // (laengst verschwundenen) Fehler-Toast bliebe der Nutzer bei einer stillen
  // Falschaussage. Eigener Zweig, denselben Fehlerzustand wie andere Module
  // (mountLoadError/emptyStateHTML variant:'error') statt erfundener Zahlen.
  const printable = !scheduleMod.statistics.loading && !scheduleMod.statistics.error && Boolean(bounds) && scheduleMod.statistics.entries.length > 0;
  const results = scheduleMod.statistics.loading
    ? scheduleLoadingHtml({ rows: 3, lines: 2 })
    : scheduleMod.statistics.error
      ? loadErrorHTML({ title: t('common.errorGeneric'), error: scheduleMod.statistics.error, attrs: { 'data-action': 'retry-statistics' } })
      : !bounds
      ? '<p class="card card--padded schedule-stat-empty" role="status">' + esc(t('schedule.invalidRange')) + '</p>'
      : !scheduleMod.statistics.entries.length
      // LEER IST EIN ZUSTAND, KEINE ZWEI LEEREN KARTEN (R19): ohne einen
      // Eintrag im Zeitraum standen "0 Schichten", "0 h" und zwei Karten mit
      // "Keine Daten". Jetzt EIN Leerzustand, der Zeitraum und Person nennt.
      ? '<p class="schedule-stat-period u-meta">' + esc(t('schedule.statisticsFor', { user: userName(selectedUser), from: dateText(bounds.from), to: dateText(bounds.to) })) + '</p>'
        + emptyStateHTML({ icon: 'chart-column', title: t('schedule.noStatistics') })
      : '<p class="schedule-stat-period u-meta">' + esc(t('schedule.statisticsFor', { user: userName(selectedUser), from: dateText(bounds.from), to: dateText(bounds.to) })) + '</p>'
      + '<div class="metric-grid schedule-stat-metrics' + (overtime?.over ? ' schedule-stat-metrics--with-overtime' : '') + '">'
      + '<article class="metric-card"><div class="metric-card__label">' + esc(t('schedule.shiftCounts')) + '</div><div class="metric-card__value">' + esc(String(summary.totalCount)) + '</div><div class="metric-card__note">' + esc(summary.freeDays ? t('schedule.shifts') + ' · ' + t('schedule.freeDaysCount', { count: summary.freeDays }) : t('schedule.shifts')) + '</div></article>'
      // Re-Critique 2026-09-28 (A2 P2-4): die Kachel zeigt die SUMME und heisst
      // so - vorher "Stunden je Schichtart" ueber einer Gesamtzahl. Die Summen
      // stehen nur hier; die Karten darunter tragen keine "Gesamt"-Zeile mehr.
      + '<article class="metric-card"><div class="metric-card__label">' + esc(t('schedule.totalHours')) + '</div><div class="metric-card__value">' + esc(formatHours(summary.totalMinutes)) + '</div><div class="metric-card__note">' + esc(t('schedule.plannedNote')) + '</div></article>'
      + (overtime?.over ? '<article class="metric-card metric-card--warning"><div class="metric-card__label">' + esc(t('schedule.overtime')) + '</div><div class="metric-card__value">+' + esc(formatHours(overtime.excessMinutes)) + '</div><div class="metric-card__note">' + esc(t('schedule.overtimeNote', { hours: weeklyHours })) + '</div></article>' : '')
      + '</div>'
      + '<div class="schedule-stat-sections">'
      + '<section class="card card--padded schedule-stat-card"><div><h2 class="u-section-title">' + esc(t('schedule.shiftCounts')) + '</h2><p class="u-meta">' + esc(t('schedule.shiftCountsDescription')) + '</p></div>' + statisticsRows(countItems, (item) => String(item.count), (item) => item.count, t('schedule.noStatistics')) + '</section>'
      + '<section class="card card--padded schedule-stat-card"><div><h2 class="u-section-title">' + esc(t('schedule.workedHours')) + '</h2><p class="u-meta">' + esc(t('schedule.workedHoursDescription')) + '</p></div>' + statisticsRows(hourItems, (item) => formatHours(item.minutes), (item) => item.minutes, t('schedule.noStatistics')) + '</section>'
      + '</div>';
  // DIE AUSWERTUNG OEFFNET MIT DEN ZAHLEN (Re-Critique 2026-09-27, A2 P1).
  // "Meine Einstellungen" stand als erste Karte ueber allem: mobil 525px hoch,
  // die erste Kennzahl bei y=994 unter einem 844er-Fenster - wer "Auswertung"
  // antippte, sah Einstellungen. Jetzt: Zeitraum, Zahlen, und die
  // Einstellungen dahinter. Sie bleiben auf diesem Tab, weil sie die Zahlen
  // betreffen (Wochenstunden -> Ueberstunden-Kachel).
  return '<section class="schedule-statistics">'
    + '<form class="card card--padded schedule-stat-filters" novalidate data-form="statistics">'
    // S-13 (UX-Audit, Entscheidung D-B): userOptions() statt der vollen
    // state.users-Liste - ein Nicht-Admin sieht hier nur sich selbst, ein
    // Admin weiterhin alle. Das ist eine reine Client-Einschraenkung der
    // AGGREGAT-Ansicht: GET /schedule/entries selbst bleibt fuer jeden mit
    // Schichtplan-Lesezugriff fuer JEDEN user_id abrufbar (Today-Karte/
    // Uebersicht/Kalender/Dashboard-Kachel brauchen genau das, absichtlich
    // haushaltweit) - diese Auswahl versteckt nur die bequeme Auswertungs-
    // Zusammenfassung fuer fremde Konten, sie sperrt keine Rohdaten.
    + formField(t('schedule.owner'), '<select class="form-input" required name="user_id">' + userOptions(scheduleMod.canManageOthers ? selectedUser : scheduleMod.currentUserId) + '</select>')
    + '<div class="form-field schedule-stat-range"><span class="form-label">' + esc(t('schedule.statisticsRange')) + '</span><div class="segmented schedule-stat-range__choices" role="group" aria-label="' + esc(t('schedule.statisticsRange')) + '">'
    + STATISTICS_RANGES.map(([value, label]) => '<button type="button" class="segmented__item' + (range === value ? ' is-active' : '') + '" data-action="statistics-range" data-range="' + value + '" aria-pressed="' + (range === value ? 'true' : 'false') + '">' + esc(t(label)) + '</button>').join('')
    + '</div>'
    // R9 M11: dieselbe Wahl als Auswahlfeld fuer ein schmales Feld. Drei
    // Segmente brauchen gemessen 387px; bei 390px stand das Feld auf 324px und
    // scrollte seitlich ("Eigener Zeitraum" endete bei x=418). Welche der beiden
    // Formen sichtbar ist, entscheidet die Breite des Felds (schedule.css,
    // Container `schedule-stat-range`), nicht das Fenster - die unsichtbare ist
    // `display: none` und damit auch fuer Screenreader weg.
    + '<select class="form-input schedule-stat-range__select" name="statistics_range" aria-label="' + esc(t('schedule.statisticsRange')) + '">'
    + STATISTICS_RANGES.map(([value, label]) => '<option value="' + value + '"' + (range === value ? ' selected' : '') + '>' + esc(t(label)) + '</option>').join('')
    + '</select></div>' + (controls ? '<div class="schedule-stat-dates">' + controls + '</div>' : '')
    // DRUCKEN NUR, WO ES ETWAS ZU DRUCKEN GIBT (R20, Re-Critique 2026-10-17 a3):
    // ueber dem Leerzustand druckte der Knopf eine leere Seite.
    + (printable ? '<div class="schedule-stat-filter-actions">'
    + '<button type="button" class="btn btn--secondary" data-action="print-statistics"><i data-lucide="printer" aria-hidden="true"></i>' + esc(t('schedule.print')) + '</button></div>' : '') + '</form>'
    + results + '</section>';
}
