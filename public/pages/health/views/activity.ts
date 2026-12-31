/**
 * The activity area: week, chart and log.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing, svg } from 'lit-html';
import { t, formatTime } from '/i18n.js';
import { dateText, dateRangeText } from '/utils/date-format.ts';
import { draw, foreign, foreignSvg } from '/utils/lit-draw.ts';
import { CHART, chartScales, chartGridMarkup, calmDomain } from '/utils/chart.ts';
import { todayKey } from '/shared/date.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { activityType, weekSummary, activityTotals, stepActivityAnchor } from '/utils/health-activity.ts';
import { emptyHintHTML, cardEmptyRowHtml } from '/utils/empty-state.ts';
import { periodStepperHtml } from '/utils/period-stepper.ts';
import { healthState } from '../state.ts';
import type { ActivityRow } from '../types.ts';
import { areaEmptyHtml, areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { fmtNum } from '../format.ts';
import { chartRatioStyle, isPhone } from '../charts.ts';
import { canEditFor, readOnly } from '../access.ts';
import { activity, intensityLabel } from './activity-model.ts';
import { chartTableMarkup, readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { visibleRows } from '../undo-delete.ts';
import { openActivityModal } from '../dialogs/activity.ts';
import { refreshHealthFab } from '../fab.ts';
import { drawHealthCharts } from './vitals-cards.ts';
import { adoptSessionPerson, beginPersonRead, loadHealthMembers } from './vitals.ts';

// Wochentags-Label-Keys (Mo–So) als vollständige Konstanten — der Frontend-Audit
// extrahiert String-Literale direkt aus t()-Aufrufen; ein konkatenierter Präfix
// (z. B. `health.activity.weekday.` + var) würde als fehlender Key beanstandet.
const ACTIVITY_WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const ACTIVITY_WEEKDAY_LABEL_KEYS = ACTIVITY_WEEKDAY_KEYS.map((k) => `health.activity.weekday.${k}`);

export function maybeMountActivity(activeRoute: string) {
  if (activeRoute !== '/health/activity') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-activity-root]');
  if (!root) return;
  adoptSessionPerson(activity);
  if (activity.root === root && activity.loaded) return;
  activity.root = root;
  mountActivity();
}

async function mountActivity() {
  draw(activity.root!, areaLoadingMarkup('activity', 'chart'));

  try {
    await loadHealthMembers(activity, healthState.healthUser);
    const current = await loadActivity();
    activity.loaded = true;
    if (!current) return;
    activity.error = false;
  } catch (err) {
    console.error('[Health] activity mount error:', err);
    activity.error = err;
  }
  activity.loaded = true;
  renderActivityShell();
}

/** @returns false when a newer read or another person came meanwhile; the newer read draws */
async function loadActivity() {
  const query = activity.personId ? `?user_id=${encodeURIComponent(activity.personId)}` : '';
  const isCurrent = beginPersonRead(activity);
  let res;
  try {
    res = await api.get(`/health/activities${query}`);
  } catch (err) {
    if (!isCurrent()) return false;
    throw err;
  }
  if (!isCurrent()) return false;
  activity.rows = visibleRows('activity', res.data);
  return true;
}

async function switchActivityPerson() {
  activity.anchor = todayKey();
  try {
    if (!await loadActivity()) return;
    activity.error = false;
  } catch (err) {
    console.error('[Health] activity load error:', err);
    activity.error = err;
  }
  renderActivityShell();
}

export async function reloadActivity() {
  try {
    if (!await loadActivity()) return;
    activity.error = false;
  } catch (err) {
    console.error('[Health] activity reload error:', err);
    activity.error = err;
  }
  renderActivityShell();
}

function stepActivityWeek(dir: number) {
  activity.anchor = stepActivityAnchor(activity.anchor, dir);
}

// Einheiten der gewählten Woche, absteigend chronologisch (neueste zuerst).
function activityWeekRows(range: { from: string; to: string }) {
  return activity.rows
    .filter((r) => {
      const dk = String(r.performed_at).slice(0, 10);
      return dk >= range.from && dk <= range.to;
    })
    .sort((a, b) => {
      const ka = String(a.performed_at);
      const kb = String(b.performed_at);
      if (ka === kb) return (b.id || 0) - (a.id || 0);
      return ka < kb ? 1 : -1;
    });
}

export function renderActivityShell() {
  if (!activity.root?.isConnected) return;
  activity.root.replaceChildren();

  if (activity.error) {
    mountAreaLoadError(activity, 'activity', mountActivity);
    return;
  }

  const canAdd = canEditFor(activity.personId, activity.meId) && !readOnly();
  // NOCH NIE EINE EINHEIT: DER BEREICH IST LEER (R22, D12) - ohne Wochen-
  // Stepper, der durch leere Wochen blaettert.
  if (!activity.rows.length) {
    draw(activity.root, html`
      ${foreign(personSwitcherMarkup(activity.members, activity.personId, activity.meId,
        { menuId: 'health-person-menu-activity', label: t('health.activity.personsLabel') }))}
      ${readOnlyBannerMarkup(activity.members, activity.personId, canEditFor(activity.personId, activity.meId), activity.meId)}
      ${areaEmptyHtml('/health/activity', { action: canAdd ? { id: 'activity-add', label: t('health.activity.add') } : null })}`);
    wireActivity();
    refreshHealthFab();
    return;
  }

  const summary = weekSummary(activity.rows, { anchor: activity.anchor, weekStartsOn: 1 });
  const weekRows = activityWeekRows(summary);
  const totals = activityTotals(weekRows);
  // Leere Woche: nur der Stepper (Wochen-Navigation) und EINE Leerzustand-
  // Karte im Chart-Slot. Die "0 Einheiten"-Stat-Wand und die doppelte
  // Leer-Meldung im Log entfallen (Audit A2-09/A2-21).

  draw(activity.root, html`
    ${foreign(personSwitcherMarkup(activity.members, activity.personId, activity.meId,
      { menuId: 'health-person-menu-activity', label: t('health.activity.personsLabel') }))}
    ${readOnlyBannerMarkup(activity.members, activity.personId, canEditFor(activity.personId, activity.meId), activity.meId)}
    <div class="health-activity__toolbar health-period-row">
      <div class="health-activity__stepper">${foreign(periodStepperHtml({
        prev: { label: t('health.activity.prevWeek'), attrs: { 'data-step': '-1' } },
        value: { className: 'health-activity__period', text: dateRangeText(summary.from, summary.to) },
        next: { label: t('health.activity.nextWeek'), attrs: { 'data-step': '1' } },
      }))}</div>
    </div>
    ${totals.count === 0 ? nothing : html`<div class="health-activity__summary">${activityStatsMarkup(totals)}</div>`}
    ${/* EINE LEERE WOCHE IST EINE KARTE OHNE INHALT (R22, D12): die ruhige
         Zeile mit der Erfassen-Aktion statt eines grauen Satzes im Diagramm. */ nothing}
    ${totals.count === 0
      ? foreign(cardEmptyRowHtml(t('health.activity.noData'), { action: canAdd ? { id: 'activity-add', label: t('health.activity.addShort') } : null, className: 'card-empty-row--surface' }))
      : html`<div class="health-activity__chart">${activityChartMarkup(summary)}</div>`}
    ${totals.count === 0 ? nothing : html`<div class="health-activity__log">${activityLogMarkup(weekRows)}</div>`}
  `);
  drawHealthCharts(activity.root, 'health-activity');
  wireActivity();
  refreshHealthFab();
}

function activityStatsMarkup(totals: ReturnType<typeof activityTotals>) {
  const cards = [
    { icon: 'list', labelKey: 'health.activity.totals.count', value: fmtNum(totals.count) },
    { icon: 'clock', labelKey: 'health.activity.totals.duration', value: t('health.activity.unit.min', { value: fmtNum(totals.durationMin) }) },
    { icon: 'route', labelKey: 'health.activity.totals.distance', value: t('health.activity.unit.km', { value: fmtNum(totals.distanceKm) }) },
    { icon: 'flame', labelKey: 'health.activity.totals.calories', value: t('health.activity.unit.kcal', { value: fmtNum(totals.calories) }) },
  ];
  return cards.map((c) => html`
    <div class="metric-card">
      <span class="metric-card__head">
        <i data-lucide="${c.icon}" class="metric-card__icon" aria-hidden="true"></i>
        <span class="metric-card__label">${t(c.labelKey)}</span>
      </span>
      <span class="metric-card__value">${c.value}</span>
    </div>`);
}

// Nativer SVG-Balken-Chart: Gesamt-Dauer (Min) je Wochentag Mo–So.
export function activityChartMarkup(summary: ReturnType<typeof weekSummary>) {
  const buckets = summary.buckets;
  const peak = Math.max(...buckets.map((b) => b.durationMin), 0);
  if (peak <= 0) {
    return html`${foreign(emptyHintHTML(t('health.activity.noData'), { className: 'health-chart-empty' }))}`;
  }

  // MOBIL EINE HOEHERE FLAECHE MIT MEHR FUSS (Critique R18, 2026-10-07).
  // Gemessen bei 390px: das Diagramm stand 324x96, und weil die Geometrie
  // skaliert, die Achsenschrift aber nicht, war der Fuss (PAD_B = 26
  // Einheiten) nur 14px hoch - die Wochentage standen 3px IN den Balkenfuessen
  // und neben der "0" der Werteachse. Unter 640px rechnet das Diagramm auf
  // 600x320 mit 44 Einheiten Fuss (24px bei 324px Breite): die Flaeche steht
  // bei rund 170px, die Wochentage frei unter der Grundlinie.
  const geo = activityChartGeometry();
  const { W, H } = geo;
  const { left, right, top, bottom } = chartScales(geo);
  const n = buckets.length;
  const chartH = bottom - top;
  const slot = (right - left) / n;
  // SCHLANKE BALKEN (hoechstens ~24px am Bildschirm, der Rest der Spalte ist
  // Luft): die Breite steht in viewBox-Einheiten und folgt deshalb der
  // Geometrie - 40 Einheiten sind auf dem Telefon 22px, 18 am Desktop 22-26px.
  const barW = Math.min(slot * 0.6, geo === ACTIVITY_CHART_NARROW ? 40 : 18);
  // Ruhige Achse (R18): Grundlinie, Mitte, Obergrenze - die Werte stehen am
  // heutigen Balken, in den Kacheln darueber und in der Tabelle.
  const { max, steps } = calmDomain(peak, { integer: true });
  const today = todayKey();

  const bars = buckets.map((b, i) => {
    const h = (b.durationMin / max) * chartH;
    const x = left + i * slot + (slot - barW) / 2;
    const y = bottom - h;
    const isToday = b.date === today;
    const label = t(ACTIVITY_WEEKDAY_LABEL_KEYS[b.weekday ?? i]);
    const minutes = t('health.activity.unit.min', { value: fmtNum(b.durationMin) });
    const bar = b.durationMin > 0
      ? svg`<path class="health-activity-chart__bar${isToday ? ' health-activity-chart__bar--today' : ''} chart__bar" d="${activityBarPath(x, y, barW, bottom)}"><title>${`${label}: ${minutes}`}</title></path>`
      : nothing;
    // Der Wert steht nur am heutigen Balken (R18): eine Zahl an jedem Balken
    // waere eine zweite Achse; alle sieben stehen in der Tabelle darunter.
    const value = isToday && b.durationMin > 0
      ? svg`<text x="${(x + barW / 2).toFixed(1)}" y="${y.toFixed(1)}" dy="-0.5em" class="chart__axis health-activity-chart__value" text-anchor="middle">${minutes}</text>`
      : nothing;
    return svg`${bar}${value}
      <text x="${(x + barW / 2).toFixed(1)}" y="${H - 8}" class="chart__axis${isToday ? ' health-activity-chart__day--today' : ''}" text-anchor="middle">${label}</text>`;
  });

  // DIE ACHSE NENNT IHRE EINHEIT (R21, Critique 2026-10-21, D6): "0 / 35 / 70"
  // liess offen, ob Minuten, Kilometer oder Kalorien - die Kacheln darueber
  // fuehren alle drei. Der oberste Wert traegt sie ("70 Min"), in der Form der
  // Kacheln und Balken.
  const grid = foreignSvg(chartGridMarkup(0, max, (val, whole) => (Math.abs(val - max) < 1e-9
    ? t('health.activity.unit.min', { value: fmtNum(whole ? Math.round(val) : val) })
    : fmtNum(whole ? Math.round(val) : val)), geo, steps));

  const tableRows = buckets.map((b, i) => [
    t(ACTIVITY_WEEKDAY_LABEL_KEYS[b.weekday ?? i]),
    t('health.activity.unit.min', { value: fmtNum(b.durationMin) }),
  ]);
  const table = chartTableMarkup(
    t('health.activity.chartTitle'),
    [t('health.activity.col.day'), t('health.activity.totals.duration')],
    tableRows,
  );

  // `.chart` traegt 600 / 200 als Seitenverhaeltnis (panel.css); die hoehere
  // Flaeche sagt ihres selbst an (wie der Budget-Verlauf).
  return html`
    <svg class="chart health-chart health-activity-chart" viewBox="0 0 ${W} ${H}" style=${chartRatioStyle(geo)} role="img"
         aria-label="${t('health.activity.chartTitle')}">
      ${grid}
      ${bars}
    </svg>
    ${table}`;
}

/** Die Flaeche des Aktivitaets-Diagramms unter 640px (siehe activityChartMarkup). */
export const ACTIVITY_CHART_NARROW = Object.freeze({ ...CHART, H: 320, PAD_B: 44 });

function activityChartGeometry() {
  return isPhone() ? ACTIVITY_CHART_NARROW : CHART;
}

/**
 * Ein Balken, OBEN VOLL GERUNDET und unten gerade auf der Grundlinie: der
 * Radius ist die halbe Breite, bei sehr kleinen Werten die Balkenhoehe (ein
 * flacher Bogen statt einer Kappe, die ueber den Wert hinausragte). Ein
 * `<rect rx>` rundete auch die Fuesse - der Balken schwebte ueber der Achse.
 */
export function activityBarPath(x: number, y: number, width: number, bottom: number) {
  const r = Math.min(width / 2, bottom - y);
  const f = (v: number) => v.toFixed(1);
  return `M${f(x)},${f(bottom)} V${f(y + r)} A${f(width / 2)},${f(r)} 0 0 1 ${f(x + width)},${f(y + r)} V${f(bottom)} Z`;
}

function activityLogMarkup(rows: ActivityRow[]) {
  if (!rows.length) {
    return html`${foreign(cardEmptyRowHtml(t('health.activity.noEntries'), { className: 'card-empty-row--surface' }))}`;
  }
  const own = canEditFor(activity.personId, activity.meId);
  return html`
    <h3 class="health-activity__log-title u-section-title">${t('health.activity.logTitle')}</h3>
    <ul class="health-activity-list">${rows.map((r) => activityRowMarkup(r, own))}</ul>`;
}

export function activityRowMarkup(row: ActivityRow, own: boolean) {
  const preset = activityType(row.type);
  const icon = preset ? preset.icon : 'activity';
  const typeLabel = preset ? t(preset.labelKey) : row.type;
  const raw = String(row.performed_at);
  const dateKey = raw.slice(0, 10);
  // Jahr nur ausserhalb des laufenden (D11, utils/date-format.ts).
  const whenLabel = raw.includes('T')
    ? `${dateText(dateKey)} · ${formatTime(raw)}`
    : dateText(dateKey);

  const meta = [];
  if (row.duration_min != null) meta.push(t('health.activity.unit.min', { value: fmtNum(row.duration_min) }));
  if (row.distance_km != null) meta.push(t('health.activity.unit.km', { value: fmtNum(row.distance_km) }));
  if (row.calories != null) meta.push(t('health.activity.unit.kcal', { value: fmtNum(row.calories) }));
  if (row.intensity) meta.push(intensityLabel(row.intensity));
  const metaHtml = meta.length
    ? html`<span class="health-activity-row__meta">${meta.map((m) => html`<span class="health-activity-row__chip">${m}</span>`)}</span>`
    : nothing;
  const noteHtml = row.note ? html`<span class="health-activity-row__note">${row.note}</span>` : nothing;
  // DIE ZEILE OEFFNET (R23, Critique G5 P2): der Koerper ist der Knopf und
  // streckt sich ueber die Zeile (`.list-row__main--interactive`, list-row.css)
  // - vorher war ein Stift am Ende das einzige Ziel. Sein Name ist der Inhalt
  // der Zeile (Typ, Zeitpunkt, Dauer), wie bei jedem Zeilen-Oeffner. Der Typ
  // steht in der Zeilentitel-Stufe (16/500) statt 16/600.
  const body = html`
        <span class="health-activity-row__head">
          <span class="list-row__name health-activity-row__type">${typeLabel}</span>
          <span class="health-activity-row__when">${whenLabel}</span>
        </span>
        ${metaHtml}
        ${noteHtml}`;
  const main = own
    ? html`<button type="button" class="list-row__main list-row__main--interactive health-activity-row__body" data-activity-edit="${row.id}">${body}</button>`
    : html`<span class="list-row__main health-activity-row__body">${body}</span>`;

  return html`
    <li class="list-row health-activity-row">
      <span class="health-activity-row__icon" aria-hidden="true"><i data-lucide="${icon}"></i></span>
      ${main}
    </li>`;
}

export function wireActivity() {
  wireTablistKeys(activity.root);
  installPopoverMenus(activity.root!);
  wirePersonSwitcher(activity, switchActivityPerson);

  activity.root!.querySelectorAll<HTMLElement>('[data-step]').forEach((btn) =>
    btn.addEventListener('click', () => {
      stepActivityWeek(Number(btn.dataset.step));
      renderActivityShell();
    }));

  // Der Riegel vor der einen schreibenden Verdrahtung dieses Tabs (#1265).
  if (readOnly()) return;

  activity.root!.querySelectorAll('[data-action="activity-add"]').forEach((btn) =>
    btn.addEventListener('click', () => openActivityModal(null)));
  activity.root!.querySelectorAll<HTMLElement>('[data-activity-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.activityEdit);
      const row = activity.rows.find((r) => r.id === id);
      if (row) openActivityModal(row);
    }));
}
