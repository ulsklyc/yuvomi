import type { ScheduleView } from './types.ts';
import type { ViewActivation } from './types.ts';
import type { Tally } from './types.ts';
import type { DayBounds, ScheduleEntry, SchedulePerson, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, getLocale, getNumberFormat, formatMonthYear } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey, parseLocalDateKey, addLocalDays, monthPeriodKeys, shiftMonth, weekStartIndex, weekdayOrder } from '/shared/date.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { emptyStateHTML, loadErrorHTML } from '/utils/empty-state.ts';
import { periodStepperHtml, periodArrowKeys } from '/utils/period-stepper.ts';
import { CHART, chartScales, chartY, chartGridMarkup, calmDomain } from '/utils/chart.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { openFilterSheet, filterChipsHtml } from '/utils/filter-sheet.ts';
import { safeHexColor } from '/utils/color.ts';
import { countsAsWork } from '/utils/schedule-plan.ts';
import { requestActivate, bumpStatisticsRequestId, canManageOthers, currentUserId, formData, formField, formValue, formatHours,  monthKey, members, renderSchedulePage, root, setStatistics, shiftMinutes, shiftCode, shiftUnitHtml, personDiscHtml, dayHeadHtml, isOffDay, tally, state, statistics, statisticsRequestId, userName, weekdayShortByIndex } from './shared.ts';

// Die drei Ansichten der Auswertung - EINE Liste fuer Segment und Zustand.
const MODES = [['month', 'schedule.stats.modeMonth'], ['trend', 'schedule.stats.modeTrend'], ['custom', 'schedule.stats.modeRange']];
const TREND_SPANS = [6, 12];
const ALL = 'all';
// Ab dieser Spanne zeigt "Tage, an denen alle frei haben" nur noch die Zahl.
const COMMON_FREE_LIST_MAX_DAYS = 62;

const modeOf = () => (MODES.some(([id]) => id === statistics.range) ? statistics.range : 'month');
const spanOf = () => (statistics.span === 12 ? 12 : 6);
const cursorMonth = () => (/^\d{4}-\d{2}$/.test(statistics.month || '') ? statistics.month : monthKey());

function monthBounds(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return null;
  const value = Number(month.slice(5));
  return value < 1 || value > 12 ? null : monthPeriodKeys(month);
}

function statisticBounds() {
  const mode = modeOf();
  if (mode === 'month') return monthBounds(cursorMonth());
  if (mode === 'trend') {
    const first = monthBounds(shiftMonth(cursorMonth(), 1 - spanOf()));
    const last = monthBounds(cursorMonth());
    return first && last ? { from: first.from, to: last.to } : null;
  }
  if (!statistics.from || !statistics.to || statistics.from > statistics.to) return null;
  return { from: statistics.from, to: statistics.to };
}

const daysIn = (bounds: DayBounds) => Math.round((Number(parseLocalDateKey(bounds.to)) - Number(parseLocalDateKey(bounds.from))) / 86400000) + 1;

// Personenbezogen und konfigurierbar (users.schedule_weekly_hours), NICHT ein
// Haushaltsfeld - ein Teilzeit- und ein Vollzeit-Mitglied im selben Haushalt
// haben unterschiedliche Sollstunden. 40 ist der Rueckfall, solange niemand
// einen eigenen Wert gesetzt hat; die Markierung bleibt ein Hinweis, kein
// Urteil - es gibt keine Ablehnung, nur eine Zahl neben einer anderen.
const DEFAULT_WEEKLY_HOURS = 40;
const typeKey = (type: any) => (type.id == null ? String(type.name) : Number(type.id));

function overtimeInfo(entries: ScheduleEntry[], weeklyHours = DEFAULT_WEEKLY_HOURS) {
  const days = entries
    .filter(countsAsWork)
    .map((entry: ScheduleEntry) => ({ day: parseLocalDateKey(entry.date_key).getTime(), minutes: entry.shift_type ? (shiftMinutes(entry.shift_type) ?? 0) : 0 }))
    .sort((a, b) => a.day - b.day);
  const sixDaysMs = 6 * 86400000;
  let windowStart = 0;
  let windowSum = 0;
  let worstWindowMinutes = 0;
  for (let end = 0; end < days.length; end += 1) {
    windowSum += days[end].minutes;
    while (days[windowStart].day < days[end].day - sixDaysMs) {
      windowSum -= days[windowStart].minutes;
      windowStart += 1;
    }
    worstWindowMinutes = Math.max(worstWindowMinutes, windowSum);
  }
  const excessMinutes = Math.max(0, worstWindowMinutes - weeklyHours * 60);
  return { over: excessMinutes > 0, excessMinutes };
}

// ---------------------------------------------------------------------------
// Personen: "Alle" (Haushalt) und je Person. Ein Nicht-Admin sieht nur sich
// selbst (S-13, Entscheidung D-B) - dann gibt es weder Chips noch "Alle".
// ---------------------------------------------------------------------------

function statPeople() {
  const pool = members.length ? members : state.users;
  const people = pool
    .filter((person) => canManageOthers || Number(person.id) === Number(currentUserId))
    .map((person) => ({ ...person, display_name: person.display_name || person.username || String(person.id) }));
  if (!people.some((person) => Number(person.id) === Number(currentUserId))) {
    const me = state.users.find((user) => Number(user.id) === Number(currentUserId));
    if (me) people.push({ ...me, display_name: me.display_name || me.username });
  }
  return people.sort((a, b) => Number(Number(b.id) === Number(currentUserId)) - Number(Number(a.id) === Number(currentUserId)));
}

const canShowAll = () => statPeople().length > 1;

function selectedPerson() {
  if (statistics.userId === ALL && canShowAll()) return ALL;
  const id = Number(statistics.userId);
  return statPeople().some((person) => Number(person.id) === id) ? id : Number(currentUserId);
}

/** The first name is short enough for a head; two of one name show all of it. */
function shortName(person: SchedulePerson) {
  const first = (one: SchedulePerson) => String(one.display_name).split(/\s+/)[0];
  return statPeople().filter((other) => first(other) === first(person)).length > 1 ? String(person.display_name) : first(person);
}

/** What the head's button offers: everyone, then me, then the others. */
const whoItems = () => {
  const selected = String(selectedPerson());
  return [
    { value: ALL, label: t('common.all'), active: selected === ALL, swatchColor: null, swatchLabel: '' },
    ...statPeople().map((person) => ({ value: String(person.id), label: String(person.display_name), active: selected === String(person.id), swatchColor: person.avatar_color ?? null, swatchLabel: String(person.display_name).slice(0, 1) })),
  ];
};

/** Whom the page is about, in its head; with nobody else to choose there is no button. */
function whoHtml() {
  const people = statPeople();
  if (people.length < 2) return '';
  const person = people.find((item) => Number(item.id) === selectedPerson());
  const name = person ? shortName(person) : t('common.all');
  return '<button type="button" class="sv-people sv-people--stack schedule-stat-who" data-action="stats-who" aria-haspopup="dialog" aria-label="' + esc(t('schedule.owner') + ': ' + (person?.display_name ?? name)) + '">'
    + (person ? personDiscHtml(person, { size: 24 }) : '') + '<span class="schedule-stat-who__name">' + esc(name) + '</span><i data-lucide="chevron-down" aria-hidden="true"></i></button>';
}

const headHtml = () => '<div class="sv-head__page schedule-stat-head"><button type="button" class="btn btn--ghost sv-back" data-action="sv-back"><i data-lucide="chevron-left" class="sv-flip" aria-hidden="true"></i>' + esc(t('common.back')) + '</button>'
  + '<h2 class="sv-head__heading">' + esc(t('schedule.tabs.statistics')) + '</h2>' + whoHtml() + '</div>';

function openWho() {
  const panel = openFilterSheet({
    title: t('schedule.owner'),
    groups: [{ heading: '', html: filterChipsHtml('stats-who', t('schedule.owner'), whoItems()) }],
    resetLabel: null,
    anchor: () => root?.querySelector<HTMLElement>('[data-action="stats-who"]') ?? null,
  });
  panel?.addEventListener('click', (event: UiEvent) => {
    const chip = event.target.closest?.('[data-filter="stats-who"]');
    if (!chip) return;
    panel.querySelectorAll<HTMLElement>('[data-filter="stats-who"]').forEach((el) => {
      const on = el.dataset.value === chip.dataset.value;
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    void actions['stats-person']({ dataset: { person: chip.dataset.value } } as unknown as HTMLElement);
  });
}

// ---------------------------------------------------------------------------
// Zahlen
// ---------------------------------------------------------------------------

const entriesOf = (entries: ScheduleEntry[], userId: number) => entries.filter((entry: ScheduleEntry) => Number(entry.user_id) === Number(userId));

const isOwn = (userId: number) => Number(userId) === Number(currentUserId);

// EINE Regel fuer Soll und Ueberstunden: nur die angemeldete Person (nur ihr
// Wochensoll kennt der Client) UND nur bei eingeschalteter Ueberstunden-
// Verfolgung (S-24: aus heisst aus). Der Wert ist der gespeicherte oder - wie
// im Einstellungsblatt - die 40.
function weeklyTargetFor(userId: number) {
  if (!isOwn(userId) || !state.overtimeEnabled) return null;
  return Number(state.weeklyHours ?? DEFAULT_WEEKLY_HOURS);
}

/** Notiz der Stundenkachel: das Soll, oder warum es keines gibt (fremde Person; bei "aus" schweigt sie). */
function hoursNote(userId: number, target: number | null) {
  if (target != null) return t('schedule.stats.ofTarget', { target: formatHours(target) });
  return isOwn(userId) ? '' : t('schedule.stats.targetOwnOnly');
}

/** Die Ueberstunden-Kachel ueber die Spanne `entries`; nichts bei fremder Person oder ausgeschalteter Verfolgung. */
function overtimeCard(entries: ScheduleEntry[], userId: number) {
  const weekly = weeklyTargetFor(userId);
  if (weekly == null) return '';
  const overtime = overtimeInfo(entries, weekly);
  return overtime.over
    ? metricCard({ label: t('schedule.overtime'), value: '+' + formatHours(overtime.excessMinutes), note: t('schedule.stats.overtimeShort', { hours: weekly }), rule: t('schedule.overtimeNote', { hours: weekly }), tone: 'warning' })
    : metricCard({ label: t('schedule.overtime'), value: formatHours(0), note: t('schedule.stats.overtimeNone', { hours: weekly }) });
}

const targetMinutes = (weeklyHours: number | null, days: number) => (weeklyHours == null ? null : Math.round((weeklyHours * 60 * days) / 7));

function signedHours(minutes: number) {
  if (minutes === 0) return formatHours(0);
  return (minutes > 0 ? '+' : '−') + formatHours(Math.abs(minutes));
}

/** `rule`: the exact wording behind a short note, opened by a tap on it. */
function metricCard({ label, value, note = '', rule = '', tone = '', meter = null }: { label: string; value: string | number; note?: string; rule?: string; tone?: string; meter?: number | null }) {
  // Feste Anatomie (`.metric-rows`): Kopf, Wert, Meter-Zeile, Notiz - jede Zeile steht in jeder Kachel an derselben Stelle.
  return '<article class="metric-card' + (tone ? ' metric-card--' + tone : '') + '">'
    + '<div class="metric-card__head"><span class="metric-card__label">' + esc(label) + '</span></div>'
    + '<div class="metric-card__body"><span class="metric-card__value">' + esc(value) + '</span></div>'
    + '<div class="metric-card__spark">' + (meter == null ? '' : '<div class="metric-card__progress" aria-hidden="true"><span style="--fill:' + Math.min(1, Math.max(0, meter)).toFixed(3) + '"></span></div>') + '</div>'
    + '<div class="metric-card__note">' + (rule ? '<details class="schedule-stat-rule"><summary>' + esc(note) + '</summary><p>' + esc(rule) + '</p></details>' : esc(note)) + '</div>'
    + '</article>';
}

function counterCards(counts: Tally) {
  return metricCard({ label: t('schedule.stats.nights'), value: String(counts.nights), note: t('schedule.stats.nightsNote') })
    + (counts.full24 ? metricCard({ label: t('schedule.stats.full24'), value: String(counts.full24), note: t('schedule.stats.full24Note') }) : '')
    + metricCard({ label: t('schedule.stats.weekends'), value: String(counts.weekends), note: t('schedule.stats.weekendsNote') });
}

function metricsHtml(entries: ScheduleEntry[], bounds: DayBounds, userId: number) {
  const counts = tally(entries);
  const target = targetMinutes(weeklyTargetFor(userId), daysIn(bounds));
  return '<div class="schedule-stat-metrics metric-rows">'
    + metricCard({ label: t('schedule.stats.hours'), value: formatHours(counts.minutes), note: hoursNote(userId, target), meter: target ? counts.minutes / target : null })
    + overtimeCard(entries, userId)
    + metricCard({ label: t('schedule.stats.shifts'), value: String(counts.shifts), note: counts.freeDays ? t('schedule.freeDaysCount', { count: counts.freeDays }) : '' })
    + counterCards(counts)
    + '</div>';
}

// ---------------------------------------------------------------------------
// Monat: "Tag fuer Tag" und "Nach Schichtart"
// ---------------------------------------------------------------------------

function heatLevel(minutes: number) {
  if (minutes <= 0) return 0;
  if (minutes <= 6 * 60) return 1;
  if (minutes <= 10 * 60) return 2;
  if (minutes < 16 * 60) return 3;
  return 4;
}

function monthHeatHtml(entries: ScheduleEntry[], bounds: DayBounds) {
  const byDay = new Map();
  for (const entry of entries) {
    if (!entry.shift_type || (entry.source === 'plan' && !countsAsWork(entry))) continue;
    const day = byDay.get(entry.date_key) ?? { minutes: 0, types: [] };
    day.minutes += countsAsWork(entry) ? (shiftMinutes(entry.shift_type) ?? 0) : 0;
    day.types.push(entry.shift_type);
    byDay.set(entry.date_key, day);
  }
  const weekStart = weekStartIndex(state.weekStartPref);
  const lead = (parseLocalDateKey(bounds.from).getDay() - weekStart + 7) % 7;
  const today = todayKey();
  const heads = weekdayOrder(weekStart).map((index) => '<li class="schedule-stat-heat__head" aria-hidden="true">' + esc(weekdayShortByIndex(index)) + '</li>').join('');
  const cells = [];
  for (let i = 0; i < lead; i += 1) cells.push('<li class="schedule-stat-day schedule-stat-day--blank" aria-hidden="true"></li>');
  for (let key = bounds.from; key <= bounds.to; key = addLocalDays(key, 1)) {
    const day = byDay.get(key);
    const num = '<span class="schedule-stat-day__num' + (key === today ? ' schedule-stat-day__num--today' : '') + '">' + parseLocalDateKey(key).getDate() + '</span>';
    if (!day) {
      cells.push('<li class="schedule-stat-day" aria-label="' + esc(dateText(key, { weekday: true })) + '">' + num + '</li>');
      continue;
    }
    const type = day.types[0];
    const label = dateText(key, { weekday: true }) + ': ' + day.types.map((item: any) => shiftTypeLabel(item)).join(', ') + (day.minutes ? ', ' + formatHours(day.minutes) : '');
    cells.push('<li class="schedule-stat-day schedule-stat-day--shift" data-heat="' + heatLevel(day.minutes) + '" style="--shift-color:' + esc(safeHexColor(type.color)) + '" aria-label="' + esc(label) + '">'
      + num
      + '<span class="schedule-stat-day__code">' + esc(shiftCode(type)) + (day.types.length > 1 ? '+' : '') + '</span>'
      + (day.minutes ? '<span class="schedule-stat-day__hours">' + esc(formatHours(day.minutes)) + '</span>' : '')
      + '</li>');
  }
  return '<section class="card card--padded schedule-stat-card"><div><h2 class="u-section-title">' + esc(t('schedule.stats.dayByDay')) + '</h2><p class="u-meta">' + esc(t('schedule.stats.dayByDayDescription')) + '</p></div>'
    + '<ol class="schedule-stat-heat">' + heads + cells.join('') + '</ol></section>';
}

function printAction() {
  return '<button type="button" class="btn btn--secondary btn--sm" data-action="print-statistics"><i data-lucide="printer" aria-hidden="true"></i>' + esc(t('schedule.print')) + '</button>';
}

/** Balken in Stunden auf neutraler Bahn; die Zahl steht daneben, der Balken ist nicht ihr einziger Traeger. */
function typeBarsHtml(counts: Tally) {
  const timed = counts.perType.filter((item: any) => item.minutes > 0);
  const untimed = counts.perType.filter((item: any) => item.minutes === 0);
  const max = Math.max(...timed.map((item: any) => item.minutes), 1);
  const rows = timed.map((item: any) => {
    const scale = Math.max(0.03, item.minutes / max).toFixed(3);
    return '<div class="schedule-stat-row">'
      + '<div class="schedule-stat-row__head">'
      + '<span class="schedule-stat-row__name">' + shiftUnitHtml(item.type, { variant: 'pill', nameOnly: true }) + '</span>'
      + '<strong>' + esc(t('schedule.stats.byTypeValue', { hours: formatHours(item.minutes), shifts: item.count })) + '</strong>'
      + '</div>'
      + '<div class="schedule-stat-row__track"><div class="schedule-stat-row__fill" style="--schedule-color:' + esc(safeHexColor(item.type.color)) + '; --bar-scale:' + scale + '"></div></div>'
      + '</div>';
  }).join('');
  const other = untimed.length
    ? '<p class="u-meta schedule-stat-empty">' + esc(t('schedule.stats.otherDays', { n: untimed.reduce((sum: number, item: any) => sum + item.count, 0) })) + '</p>'
    : '';
  return '<section class="card card--padded schedule-stat-card"><div class="schedule-stat-card__head"><div><h2 class="u-section-title">' + esc(t('schedule.stats.byType')) + '</h2><p class="u-meta">' + esc(t('schedule.workedHoursDescription')) + '</p></div>' + printAction() + '</div>'
    + (rows ? '<div class="schedule-stat-list">' + rows + '</div>' : '<p class="schedule-stat-empty">' + esc(t('schedule.noStatistics')) + '</p>')
    + other + '</section>';
}

// ---------------------------------------------------------------------------
// Verlauf: gestapelte Balken je Monat gegen die Soll-Linie, dieselben Zahlen als Tabelle
// ---------------------------------------------------------------------------

function trendMonths(bounds: DayBounds) {
  const months = [];
  for (let month = bounds.from.slice(0, 7); month <= bounds.to.slice(0, 7); month = shiftMonth(month, 1)) months.push(month);
  return months;
}

/** Je Monat: tally, Soll (falls bekannt) und Differenz. */
function trendRows(entries: ScheduleEntry[], bounds: DayBounds, userId: number) {
  const weekly = weeklyTargetFor(userId);
  const perMonth = new Map(trendMonths(bounds).map((month): [string, ScheduleEntry[]] => [month, []]));
  for (const entry of entries) perMonth.get(String(entry.date_key).slice(0, 7))?.push(entry);
  return [...perMonth.entries()].map(([month, list]) => {
    const counts = tally(list);
    const target = targetMinutes(weekly, daysIn(monthBounds(month)!));
    return { month, counts, target, diff: target == null ? null : counts.minutes - target };
  });
}

// Gregorianisch erzwungen wie formatMonthYear (i18n.js): fa/ar rechnen sonst im eigenen Kalender,
// neben einer Tabelle mit gregorianischen Monaten.
function monthShort(month: string) {
  const [year, value] = month.split('-').map(Number);
  const options: Intl.DateTimeFormatOptions = { month: 'short', timeZone: 'UTC', calendar: 'gregory' };
  let formatter;
  try { formatter = new Intl.DateTimeFormat(getLocale(), options); }
  catch { formatter = new Intl.DateTimeFormat('en', options); }
  return formatter.format(new Date(Date.UTC(year, value - 1, 1)));
}

/** Ein Balkenstueck mit abgerundeter Oberkante (Kanon: oben rund, an der Grundlinie eckig), als ein Pfad. */
function roundedTopPath(x: number, y: number, w: number, h: number, radius: number) {
  const r = Math.min(radius, w / 2, h);
  return 'M' + x.toFixed(1) + ' ' + (y + h).toFixed(1) + ' V' + (y + r).toFixed(1)
    + ' A' + r.toFixed(1) + ' ' + r.toFixed(1) + ' 0 0 1 ' + (x + r).toFixed(1) + ' ' + y.toFixed(1)
    + ' H' + (x + w - r).toFixed(1)
    + ' A' + r.toFixed(1) + ' ' + r.toFixed(1) + ' 0 0 1 ' + (x + w).toFixed(1) + ' ' + (y + r).toFixed(1)
    + ' V' + (y + h).toFixed(1) + ' Z';
}

function trendChartHtml(rows: any[]) {
  // Auf dem Telefon hoeher, damit Balken und Schriften nicht zu einer Zeile zusammenfallen (wie der Budget-Verlauf).
  const geo = window.matchMedia?.('(max-width: 639px)').matches ? { ...CHART, H: 300 } : CHART;
  const { left, right } = chartScales(geo);
  const totals = rows.map((row: any) => row.counts.minutes / 60);
  const targets = rows.map((row: any) => (row.target == null ? 0 : row.target / 60));
  const axis = calmDomain(Math.max(...totals, ...targets, 1));
  const slot = (right - left) / rows.length;
  // Hoechstens ~24px breit: auf dem Telefon (Massstab ~0,6) mehr Einheiten als am Desktop (~1,8).
  const barWidth = Math.min(slot * 0.55, geo.H === CHART.H ? 14 : 36);
  // Reihenfolge der Schichtarten im Stapel: gleich in jedem Monat (haeufigste Stunden unten).
  const typeMinutes = new Map();
  for (const row of rows) for (const item of row.counts.perType) typeMinutes.set(typeKey(item.type), (typeMinutes.get(typeKey(item.type)) ?? 0) + item.minutes);
  const order = [...typeMinutes.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  const unit = t('schedule.hoursValue', { value: '' }).trim();
  const bars = rows.map((row: any, index: number) => {
    const cx = left + slot * (index + 0.5);
    let base = 0;
    const stack = [...row.counts.perType].filter((item) => item.minutes > 0).sort((a, b) => order.indexOf(typeKey(a.type)) - order.indexOf(typeKey(b.type)));
    const segments = stack.map((item, at) => {
      const y1 = chartY(base, 0, axis.max, geo);
      base += item.hours;
      const y2 = chartY(base, 0, axis.max, geo);
      const x = cx - barWidth / 2;
      const color = ' style="--shift-color:' + esc(safeHexColor(item.type.color)) + '"';
      if (at === stack.length - 1) return '<path class="schedule-stat-chart__seg" d="' + roundedTopPath(x, y2, barWidth, Math.max(0, y1 - y2), 3) + '"' + color + '/>';
      return '<rect class="schedule-stat-chart__seg" x="' + x.toFixed(1) + '" y="' + y2.toFixed(1) + '" width="' + barWidth.toFixed(1) + '" height="' + Math.max(0, y1 - y2).toFixed(1) + '"' + color + '/>';
    }).join('');
    const target = row.target == null ? '' : '<line class="schedule-stat-chart__target" x1="' + (cx - slot * 0.45).toFixed(1) + '" x2="' + (cx + slot * 0.45).toFixed(1) + '" y1="' + chartY(row.target / 60, 0, axis.max, geo).toFixed(1) + '" y2="' + chartY(row.target / 60, 0, axis.max, geo).toFixed(1) + '" vector-effect="non-scaling-stroke"/>';
    // Bei vielen Balken traegt nur jeder zweite eine Beschriftung (vom letzten an gezaehlt).
    const labelled = rows.length <= 8 || (rows.length - 1 - index) % 2 === 0;
    const label = labelled ? '<text class="chart__axis" x="' + cx.toFixed(1) + '" y="' + (geo.H - 7) + '" text-anchor="middle">' + esc(monthShort(row.month)) + '</text>' : '';
    return segments + target + label;
  }).join('');
  // Nur Arten mit Balken (wie die Segmente: Stunden > 0).
  const present = order.map((id) => rows.flatMap((row: any) => row.counts.perType).find((item: any) => typeKey(item.type) === id && item.minutes > 0)?.type).filter(Boolean);
  const legend = present.map((type) => '<li>' + shiftUnitHtml(type, { variant: 'pill', nameOnly: true }) + '</li>').join('')
    + (rows.some((row: any) => row.target != null) ? '<li class="schedule-stat-chart__legend-target"><svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" class="schedule-stat-chart__target" vector-effect="non-scaling-stroke"/></svg>' + esc(t('schedule.stats.targetLine')) + '</li>' : '');
  const summary = rows.map((row: any) => monthShort(row.month) + ' ' + formatHours(row.counts.minutes)).join(', ');
  return '<div class="chart-host">'
    + '<p class="sr-only">' + esc(t('schedule.stats.chartSummary', { summary })) + '</p>'
    + '<svg class="chart schedule-stat-chart" viewBox="0 0 ' + geo.W + ' ' + geo.H + '"' + (geo.H === CHART.H ? '' : ' style="aspect-ratio: ' + geo.W + ' / ' + geo.H + '"') + ' aria-hidden="true">'
    + chartGridMarkup(0, axis.max, (value) => getNumberFormat({ maximumFractionDigits: 1 }).format(value), geo, axis.steps, { unit })
    + bars + '</svg></div>'
    + '<ul class="schedule-stat-chart__legend">' + legend + '</ul>';
}

function trendTableHtml(rows: any[]) {
  const hasTarget = rows.some((row: any) => row.target != null);
  const head = ['schedule.stats.colMonth', 'schedule.stats.hours']
    .concat(hasTarget ? ['schedule.stats.colTarget', 'schedule.stats.colDifference'] : [])
    .concat(['schedule.stats.shifts', 'schedule.stats.nights', 'schedule.stats.full24', 'schedule.stats.weekends']);
  const body = rows.slice().reverse().map((row: any) => {
    const [year, value] = row.month.split('-').map(Number);
    return '<tr><th scope="row">' + esc(formatMonthYear(year, value)) + '</th>'
      + '<td>' + esc(formatHours(row.counts.minutes)) + '</td>'
      + (hasTarget ? '<td>' + (row.target == null ? '\u2013' : esc(formatHours(row.target))) + '</td><td>' + (row.diff == null ? '\u2013' : esc(signedHours(row.diff))) + '</td>' : '')
      + '<td>' + row.counts.shifts + '</td><td>' + row.counts.nights + '</td><td>' + row.counts.full24 + '</td><td>' + row.counts.weekends + '</td></tr>';
  }).join('');
  return '<div class="schedule-stat-table-wrap" role="region" tabindex="0" aria-label="' + esc(t('schedule.stats.tableLabel')) + '">'
    + '<table class="schedule-stat-table"><thead><tr>' + head.map((key, index) => '<th scope="col"' + (index === 0 ? '' : ' class="schedule-stat-table__num"') + '>' + esc(t(key)) + '</th>').join('') + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}

function spanSwitchHtml() {
  return '<div class="segmented schedule-stat-span" role="group" aria-label="' + esc(t('schedule.stats.span')) + '">'
    + TREND_SPANS.map((span) => '<button type="button" class="segmented__item' + (spanOf() === span ? ' is-active' : '') + '" data-action="stats-span" data-span="' + span + '" aria-pressed="' + (spanOf() === span ? 'true' : 'false') + '">' + esc(t('schedule.stats.monthsCount', { n: span })) + '</button>').join('')
    + '</div>';
}

function trendHtml(entries: ScheduleEntry[], bounds: DayBounds, userId: number) {
  const rows = trendRows(entries, bounds, userId);
  const total = tally(entries);
  const target = rows.every((row) => row.target != null) ? rows.reduce((sum, row) => sum + Number(row.target), 0) : null;
  const months = rows.length;
  const spanSwitch = spanSwitchHtml();
  return '<div class="schedule-stat-metrics metric-rows">'
    + metricCard({ label: t('schedule.stats.hoursInMonths', { n: months }), value: formatHours(total.minutes), note: hoursNote(userId, target), meter: target ? total.minutes / target : null })
    + overtimeCard(entries, userId)
    + metricCard({ label: t('schedule.stats.average'), value: formatHours(Math.round(total.minutes / months)), note: target != null ? t('schedule.stats.averageTarget', { target: formatHours(Math.round(target / months)) }) : '' })
    + counterCards(total)
    + '</div>'
    + '<section class="card card--padded schedule-stat-card"><div class="schedule-stat-card__head"><div><h2 class="u-section-title">' + esc(t('schedule.stats.hoursPerMonth')) + '</h2></div>' + spanSwitch + '</div>'
    + trendChartHtml(rows) + '</section>'
    + '<section class="card card--padded schedule-stat-card"><div class="schedule-stat-card__head"><h2 class="u-section-title">' + esc(t('schedule.stats.numbers')) + '</h2>' + printAction() + '</div>' + trendTableHtml(rows) + '</section>';
}

// ---------------------------------------------------------------------------
// Alle: eine Karte je Person + gemeinsame freie Tage
// ---------------------------------------------------------------------------

/** Tage im Zeitraum, an denen jede der Personen frei hat (`isOffDay`, shared.ts). */
function commonFreeDays(entries: ScheduleEntry[], bounds: DayBounds, people: SchedulePerson[], previous: ScheduleEntry[] = []) {
  const ids = people.map((person: SchedulePerson) => Number(person.id));
  const byDay = new Map();
  for (const entry of [...previous, ...entries]) {
    const key = entry.date_key + ':' + Number(entry.user_id);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(entry);
  }
  const of = (dateKey: string, id: number) => byDay.get(dateKey + ':' + id) ?? [];
  const free: any[] = [];
  for (let key = bounds.from; key <= bounds.to; key = addLocalDays(key, 1)) {
    if (ids.every((id: number) => isOffDay(of(key, id), of(addLocalDays(key, -1), id)))) free.push(key);
  }
  return free;
}

function personCardHtml(person: SchedulePerson, entries: ScheduleEntry[]) {
  const counts = tally(entries);
  const mix = counts.perType.filter((item) => item.minutes > 0)
    .map((item) => '<span class="schedule-stat-mix__seg" style="--shift-color:' + esc(safeHexColor(item.type.color)) + '; flex-grow:' + item.minutes + '" title="' + esc(shiftTypeLabel(item.type) + ' · ' + formatHours(item.minutes)) + '"></span>').join('');
  const stat = (label: string, value: any) => '<div class="schedule-stat-mini"><span class="schedule-stat-mini__label">' + esc(label) + '</span><span class="schedule-stat-mini__value">' + value + '</span></div>';
  return '<article class="card card--padded schedule-stat-person">'
    + '<div class="schedule-stat-person__head">' + personDiscHtml(person, { size: 28 }) + '<h3 class="schedule-stat-person__name">' + esc(person.display_name) + '</h3><strong class="schedule-stat-person__hours">' + esc(formatHours(counts.minutes)) + '</strong></div>'
    + '<div class="schedule-stat-mix" role="img" aria-label="' + esc(counts.perType.map((item) => shiftTypeLabel(item.type) + ' ' + formatHours(item.minutes)).join(', ') || t('schedule.noStatistics')) + '">' + mix + '</div>'
    + '<div class="schedule-stat-person__stats">'
    + stat(t('schedule.stats.shifts'), counts.shifts)
    + stat(t('schedule.stats.nights'), counts.nights)
    + (counts.full24 ? stat(t('schedule.stats.full24'), counts.full24) : '')
    + stat(t('schedule.stats.weekends'), counts.weekends)
    + '</div></article>';
}

/** Die freien Tage als Liste; ueber mehrere Monate je Monat eine Zeile mit dem Monatsnamen, jeder Tag mit vollem Datum fuer Screenreader. */
function commonFreeListHtml(free: any[]) {
  const months = new Map();
  for (const key of free) months.set(key.slice(0, 7), [...(months.get(key.slice(0, 7)) ?? []), key]);
  const labelled = months.size > 1;
  return '<div class="schedule-stat-free" role="list">' + [...months.entries()].map(([month, keys]) => {
    const [year, value] = month.split('-').map(Number);
    return '<div class="schedule-stat-free__month" role="presentation">'
      + (labelled ? '<span class="schedule-stat-free__label">' + esc(formatMonthYear(year, value)) + '</span>' : '')
      + keys.map((key: string) => '<span role="listitem" aria-label="' + esc(dateText(key, { weekday: true })) + '" title="' + esc(dateText(key, { weekday: true })) + '">' + dayHeadHtml(key, { className: 'schedule-stat-free__day' }) + '</span>').join('')
      + '</div>';
  }).join('') + '</div>';
}

function householdHtml(entries: ScheduleEntry[], bounds: DayBounds) {
  const people = statPeople();
  const free = commonFreeDays(entries, bounds, people, statistics.previous ?? []);
  const list = daysIn(bounds) <= COMMON_FREE_LIST_MAX_DAYS && free.length ? commonFreeListHtml(free) : '';
  return (modeOf() === 'trend' ? '<div class="schedule-stat-span-row">' + spanSwitchHtml() + '</div>' : '')
    + '<div class="schedule-stat-people-cards">' + people.map((person) => personCardHtml(person, entriesOf(entries, person.id))).join('') + '</div>'
    + '<section class="card card--padded schedule-stat-card"><div class="schedule-stat-card__head"><div><h2 class="u-section-title">' + esc(t('schedule.stats.commonFree')) + '</h2><p class="u-meta">' + esc(t('schedule.stats.commonFreeCount', { n: free.length })) + ' \u00b7 ' + esc(t('schedule.stats.commonFreeHint')) + '</p></div>' + printAction() + '</div>' + list + '</section>';
}

// ---------------------------------------------------------------------------
// Seite
// ---------------------------------------------------------------------------

function scheduleLoadingHtml({ rows, lines }: { rows: number; lines: number }) {
  return `<div class="schedule-stat-loading" role="status" aria-live="polite"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows, lines })}</div>`;
}

function periodNoteHtml(person: number | typeof ALL, bounds: DayBounds) {
  const who = person === ALL ? t('common.all') : userName(person);
  return '<p class="schedule-stat-period u-meta">' + esc(t('schedule.statisticsFor', { user: who, from: dateText(bounds.from), to: dateText(bounds.to) })) + '</p>';
}

function rangeFormHtml(bounds: DayBounds | null) {
  return '<form class="card card--padded schedule-stat-filters" novalidate data-form="statistics">'
    + '<div class="schedule-stat-dates">'
    + formField(t('schedule.rangeFrom'), '<yuvomi-datepicker required name="from" type="date" label="' + esc(t('schedule.rangeFrom')) + '" value="' + esc(statistics.from || bounds?.from || todayKey()) + '"></yuvomi-datepicker>', '', { star: false })
    + formField(t('schedule.rangeTo'), '<yuvomi-datepicker required name="to" type="date" label="' + esc(t('schedule.rangeTo')) + '" value="' + esc(statistics.to || bounds?.to || todayKey()) + '"></yuvomi-datepicker>', '', { star: false })
    + '</div></form>';
}

function renderStatistics() {
  const mode = modeOf();
  const bounds = statistics.bounds || statisticBounds();
  const person = selectedPerson();
  const entries = statistics.entries;
  // Ein fehlgeschlagener Ladevorgang darf NIE als "0 Schichten - 0 h" landen: eigener Zweig.
  let results;
  if (statistics.loading) results = scheduleLoadingHtml({ rows: 3, lines: 2 });
  else if (statistics.error) results = loadErrorHTML({ title: t('common.errorGeneric'), error: statistics.error, attrs: { 'data-action': 'retry-statistics' } });
  else if (!bounds) results = '<p class="card card--padded schedule-stat-empty" role="status">' + esc(t('schedule.invalidRange')) + '</p>';
  else if (!entries.length) results = periodNoteHtml(person, bounds) + emptyStateHTML({ icon: 'chart-column', title: t('schedule.noStatistics') });
  else if (person === ALL) results = periodNoteHtml(person, bounds) + householdHtml(entries, bounds);
  else if (mode === 'trend') results = periodNoteHtml(person, bounds) + trendHtml(entries, bounds, person);
  else {
    const counts = tally(entries);
    results = periodNoteHtml(person, bounds)
      + metricsHtml(entries, bounds, person)
      + (mode === 'month' ? '<div class="schedule-stat-pair">' + monthHeatHtml(entries, bounds) + typeBarsHtml(counts) + '</div>' : typeBarsHtml(counts));
  }
  return '<section class="schedule-statistics">'
    + (mode === 'custom' ? rangeFormHtml(bounds) : '')
    + results + '</section>';
}

// ---------------------------------------------------------------------------
// Laden (Generationszaehler gegen Wettrennen)
// ---------------------------------------------------------------------------

// Liest `statisticsRequestId` bewusst OHNE Parameter: der Aufrufer erhoeht den
// geteilten Zaehler synchron, BEVOR er diese Funktion ruft (kein await dazwischen).
// Kommt die Antwort zurueck, nachdem ein juengerer Aufruf den Zaehler
// weitergedreht hat, ist sie veraltet und darf `statistics` nicht mehr
// ueberschreiben.
async function refreshStatistics() {
  const requestId = statisticsRequestId;
  const bounds = statisticBounds();
  // S-06: ein ungueltiger Zeitraum ist kein Verbindungsfehler - kein Fetch,
  // nur der "Waehle einen gueltigen Zeitraum"-Zustand.
  if (!bounds) {
    if (requestId !== statisticsRequestId) return;
    setStatistics({ ...statistics, bounds: null, loading: false });
    return;
  }
  const person = selectedPerson();
  const user = person === ALL ? '' : '&user_id=' + encodeURIComponent(person);
  // "Alle" prueft die freien Tage auch am ersten Tag des Zeitraums: dafuer braucht es den Vortag (eine Nacht oder ein 24-h-Dienst von dort
  // reicht herein). Er geht NIE in die Summen: `previous` bleibt getrennt von `entries`.
  const from = person === ALL ? addLocalDays(bounds.from, -1) : bounds.from;
  const result = await api.get('/schedule/entries?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(bounds.to) + user);
  if (requestId !== statisticsRequestId) return;
  const all = result.data?.entries ?? [];
  setStatistics({ ...statistics, userId: person, entries: all.filter((entry: ScheduleEntry) => entry.date_key >= bounds.from), previous: all.filter((entry: ScheduleEntry) => entry.date_key < bounds.from), bounds, loading: false });
}

/** Zustand aendern, Anfrage reservieren, laden, zeichnen - der EINE Weg aller Wechsel (Person, Zeitraum, Ansicht). */
async function reloadWith(patch: Record<string, any>) {
  const requestId = bumpStatisticsRequestId();
  setStatistics({ ...statistics, ...patch, entries: [], previous: [], bounds: null, loading: true, error: false });
  renderSchedulePage();
  try { await refreshStatistics(); }
  catch (error) {
    if (requestId !== statisticsRequestId) return;
    setStatistics({ ...statistics, loading: false, error });
  }
  if (requestId === statisticsRequestId) renderSchedulePage();
}

function setStatisticsMode(range: string) {
  if (!MODES.some(([id]) => id === range)) return Promise.resolve();
  return reloadWith({ range });
}

/** Rechnet mit dem Formular des freien Zeitraums neu (keine Anwenden-Taste). */
function applyStatistics() {
  root?.querySelector<HTMLFormElement>('form[data-form="statistics"]')?.requestSubmit?.();
}

async function submitStatisticsForm(event: UiEvent) {
  event.preventDefault();
  const form = event.target;
  // Keine Browser-Blasen: das Formular traegt `novalidate`, die Regeln melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const data = formData(form);
  if (form.dataset.form !== 'statistics') return;
  await reloadWith({ from: formValue(form, 'from', data.from || statistics.from), to: formValue(form, 'to', data.to || statistics.to) });
}

// ---------------------------------------------------------------------------
// Kopf: Zeitraum, Ansicht, Personen
// ---------------------------------------------------------------------------

function periodLabel() {
  const month = cursorMonth();
  const [year, value] = month.split('-').map(Number);
  if (modeOf() === 'month') return formatMonthYear(year, value);
  const [fy, fm] = shiftMonth(month, 1 - spanOf()).split('-').map(Number);
  return formatMonthYear(fy, fm, { month: 'short' }) + ' \u2013 ' + formatMonthYear(year, value, { month: 'short' });
}

function statisticsNavHtml() {
  const mode = modeOf();
  const away = cursorMonth() !== monthKey();
  const stepper = mode === 'custom' ? '' : '<div class="schedule-stat-stepper" role="group" aria-label="' + esc(periodLabel()) + '">' + periodStepperHtml({
    prev: { label: t('calendar.prevMonth'), keys: periodArrowKeys().prev, attrs: { 'data-action': 'stats-period', 'data-direction': 'prev' } },
    value: { className: 'schedule-stat-stepper__label' + (away ? ' period-stepper__value--away' : ''), text: periodLabel(), live: true },
    next: { label: t('calendar.nextMonth'), keys: periodArrowKeys().next, attrs: { 'data-action': 'stats-period', 'data-direction': 'next' } },
    reset: { label: t('calendar.today'), current: !away, attrs: { 'data-action': 'stats-period', 'data-direction': 'today' } },
  }) + '</div>';
  const segmented = '<div class="segmented schedule-stat-mode" role="group" aria-label="' + esc(t('schedule.statisticsRange')) + '">'
    + MODES.map(([value, label]) => '<button type="button" class="segmented__item' + (mode === value ? ' is-active' : '') + '" data-action="stats-mode" data-mode="' + value + '" aria-pressed="' + (mode === value ? 'true' : 'false') + '">' + esc(t(label)) + '</button>').join('')
    + '</div>';
  // The mode first and over the full width, the period under it.
  return segmented + stepper;
}

function renderNav() {
  const slot = root?.querySelector<HTMLElement>('.schedule-nav');
  if (!slot) return;
  slot.replaceChildren();
  slot.insertAdjacentHTML('beforeend', statisticsNavHtml());
  window.lucide?.createIcons({ el: slot });
  const mode = slot.querySelector<HTMLElement>('.schedule-stat-mode');
  if (mode) attachSegmentIndicator(mode, { key: 'schedule-stat-mode' });
}

/** Die Spannen-Wahl im Verlauf entsteht mit jedem Zeichnen neu. */
function afterRender(body: HTMLElement) {
  const span = body.querySelector<HTMLElement>('.schedule-stat-span');
  if (span) attachSegmentIndicator(span, { key: 'schedule-stat-span' });
}

/**
 * data-action-Handler des Statistik-Reiters (Klick-Delegat in der Huelle). Alle
 * Aktionen lesen nur (READ_SAFE).
 */
const actions = {
  'print-statistics': async () => {
    window.print();
  },
  'stats-mode': async (button: HTMLElement) => {
    await setStatisticsMode(button.dataset.mode!);
  },
  'stats-who': async () => { openWho(); },
  'stats-person': async (button: HTMLElement) => {
    const value = button.dataset.person === ALL ? ALL : Number(button.dataset.person);
    await reloadWith({ userId: value });
  },
  'stats-span': async (button: HTMLElement) => {
    await reloadWith({ span: Number(button.dataset.span) === 12 ? 12 : 6 });
  },
  'stats-period': async (button: HTMLElement) => {
    const direction = button.dataset.direction;
    const month = direction === 'today' ? monthKey() : shiftMonth(cursorMonth(), direction === 'prev' ? -1 : 1);
    await reloadWith({ month });
  },
  // Wiederholen-CTA des Fehlerzustands: derselbe Weg wie ein Tab-Wechsel (activateView()).
  'retry-statistics': async () => {
    await requestActivate('statistics', {});
  },
};

const readSafeActions = Object.keys(actions);

/** Laden beim Oeffnen des Reiters; `paint()` zeichnet (mit Blende beim Reiterwechsel). */
async function activate({ paint }: ViewActivation) {
  const requestId = bumpStatisticsRequestId();
  setStatistics({ ...statistics, entries: [], bounds: null, loading: true, error: false });
  paint();
  try { await refreshStatistics(); }
  catch (error) {
    if (requestId !== statisticsRequestId) return;
    setStatistics({ ...statistics, loading: false, error });
  }
  if (requestId === statisticsRequestId) renderSchedulePage();
}

/** Die Tage des freien Zeitraums rechnen sofort neu (kein Anwenden-Knopf). */
function onChange(event: UiEvent) {
  if (event.target.closest('form[data-form="statistics"]')) applyStatistics();
}

/** Bei jedem Seitenbesuch: ich, dieser Monat, nichts vom letzten Besuch (M-5). */
function reset() {
  setStatistics({ ...statistics, userId: currentUserId, range: 'month', month: monthKey(), span: 6, from: monthKey() + '-01', to: todayKey(), entries: [], bounds: null, error: false });
}

/** Der Reiter-Deskriptor: die Huelle (pages/schedule/index.ts) schlaegt ihn nur nach. */
export const view: ScheduleView = {
  id: 'statistics',
  render: renderStatistics,
  headHtml,
  renderNav,
  activate,
  reset,
  afterRender,
  onChange,
  onSubmit: submitStatisticsForm,
  // Eine reine Leseansicht: kein "Anlegen".
  fabIntent: () => null,
  actions,
  readSafeActions,
  testApi: {
    renderStatistics, statisticsNavHtml, headHtml, whoItems, overtimeInfo, trendRows, commonFreeDays,
    setStatisticsEntries: (entries: ScheduleEntry[]) => { setStatistics({ ...statistics, entries }); },
    setStatisticsForTest: (patch: Record<string, any>) => { setStatistics({ ...statistics, ...patch }); },
  },
};
