/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * The numbers above the history feed (#1753): how many tasks are open, in
 * progress and done, and how many were completed on each day of a range.
 */

import { api } from '/api.js';
import { t, formatDayMonth } from '/i18n.js';
import { html, svg, nothing } from 'lit-html';
import { elementsOf, type Markup } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { taskQuery } from '../data.ts';
import { activeCreatorFilter } from '../filters-store.ts';

const RANGES = [7, 30, 90];

/** The server-side filters of the list. Status is what the counts split by. */
function statsQuery(): URLSearchParams {
  const params = new URLSearchParams(taskQuery());
  params.delete('status');
  params.delete('archived');
  const creator = activeCreatorFilter();
  if (creator) params.set('created_by', String(creator));
  return params;
}

/** The number of the latest request, and whether its answer is still out. */
let latest = 0;
let pending = false;

/**
 * Only the latest request writes, on success and on failure (#3841): a range
 * or a filter chosen meanwhile wins over a slower answer. `current` for that one.
 *
 * `keepOnFailure`: nobody asked for this load (#2994). A failure or a copy out of the
 * offline cache leaves the numbers as they are, and a request still out is not
 * overtaken. `ok` is false then: ask again later.
 */
export async function loadStats({ keepOnFailure = false } = {}): Promise<{ current: boolean; ok: boolean }> {
  if (keepOnFailure && pending) return { current: false, ok: false };
  const seq = ++latest;
  pending = true;
  const params = statsQuery();
  params.set('days', String(state.history.days ?? 30));
  let stats: typeof state.history.stats = null;
  let error: unknown = null;
  try {
    const { data: res, fromCache } = await api.getWithSource(`/tasks/stats?${params}`);
    if (keepOnFailure && fromCache) throw new Error('offline copy');
    if (res.data?.counts) stats = res.data;
  } catch (err) {
    console.error('[Tasks] statistics failed to load:', err);
    error = err;
  }
  if (seq !== latest) return { current: false, ok: true };
  pending = false;
  if (error && keepOnFailure) return { current: false, ok: false };
  state.history.stats = stats;
  state.history.statsError = error;
  return { current: true, ok: !error };
}

function renderChart(days: Array<{ date: string; count: number }>): Markup {
  const max = Math.max(...days.map((d) => d.count));
  if (max === 0) return html`<p class="task-stats__note">${t('tasks.statsNone')}</p>`;
  const bar = 10;
  return html`
    <svg class="task-stats__chart" viewBox="0 0 ${days.length * bar} 100" preserveAspectRatio="none" aria-hidden="true">
      ${days.map((d, i) => svg`<rect x="${i * bar + 1}" y="${100 - (d.count / max) * 100}" width="${bar - 2}" height="${(d.count / max) * 100}"><title>${formatDayMonth(d.date)}: ${d.count}</title></rect>`)}
    </svg>
    <div class="task-stats__axis" aria-hidden="true">
      <span>${formatDayMonth(days[0].date)}</span>
      <span>${t('tasks.statsMax', { count: max })}</span>
      <span>${formatDayMonth(days[days.length - 1].date)}</span>
    </div>
    <div class="sr-only">
      <table>
        <caption>${t('tasks.statsPerDay')}</caption>
        <thead><tr><th scope="col">${t('tasks.statsDate')}</th><th scope="col">${t('tasks.statsCount')}</th></tr></thead>
        <tbody>${days.map((d) => html`<tr><th scope="row">${formatDayMonth(d.date)}</th><td>${d.count}</td></tr>`)}</tbody>
      </table>
    </div>`;
}

/**
 * The sentence about the filters, only where it is true (#3841): "due today"
 * and the search work in the browser and do not reach the counts, and
 * including future tasks takes nothing away.
 */
function filterNote(): Markup {
  const filters = statsQuery();
  filters.delete('include_future');
  if (!filters.toString()) return nothing;
  const text = state.dueToday || state.searchQuery.trim()
    ? t('tasks.statsFilteredPart', { filter: t('tasks.filterDueToday') })
    : t('tasks.statsFiltered');
  return html`<p class="task-stats__note">${text}</p>`;
}

function renderCounts(counts: NonNullable<typeof state.history.stats>['counts']): Markup {
  const entries = [
    ['open', t('tasks.statusOpen'), counts.open],
    ['in_progress', t('tasks.statusInProgress'), counts.in_progress],
    ['done', t('tasks.statusDone'), counts.done],
  ];
  return html`
      <dl class="task-stats__counts">
        ${entries.map(([key, label, n]) => html`<div class="task-stats__count" data-stats-count="${key}"><dt>${label}</dt><dd>${n}</dd></div>`)}
      </dl>
      ${filterNote()}`;
}

/** Heading and range stay in every state, so a failure has a way out (#3841). */
export function renderStats(): Markup {
  const { stats, statsError, days = 30 } = state.history;
  if (!stats && !statsError && !pending) return nothing;
  const body = statsError
    ? html`<p class="task-stats__note" role="alert">${t('tasks.statsLoadError')}</p>
      <div><button type="button" class="btn btn--secondary" data-stats-retry>${t('common.retry')}</button></div>`
    : stats ? renderChart(stats.days)
      : html`<p class="task-stats__note" role="status">${t('common.loading')}</p>`;
  return html`
    <section class="task-stats">
      ${stats && !statsError ? renderCounts(stats.counts) : nothing}
      <div class="task-stats__head">
        <h2 class="task-stats__title">${t('tasks.statsPerDay')}</h2>
        <div class="page-chip-row" role="group" aria-label="${t('tasks.statsRange')}">
          ${RANGES.map((n) => html`<button type="button" class="filter-chip ${n === days ? 'filter-chip--active' : ''}" aria-pressed="${n === days ? 'true' : 'false'}" data-stats-days="${n}">${t('tasks.statsDays', { count: n })}</button>`)}
        </div>
      </div>
      ${body}
    </section>`;
}

/** Draws the section again in place; the feed below keeps its rows and its scroll position. */
export function redrawStats(root: HTMLElement): void {
  const old = root.querySelector<HTMLElement>('.task-stats');
  if (!old) return;
  const hadFocus = old.contains(document.activeElement);
  old.replaceWith(...elementsOf(renderStats(), root.ownerDocument));
  wireStats(root);
  if (hadFocus) root.querySelector<HTMLElement>('[data-stats-days][aria-pressed="true"]')?.focus({ preventScroll: true });
}

/** Wire the range chips and the retry. */
export function wireStats(root: HTMLElement): void {
  const reload = async () => {
    // Another view may have taken the list element while the answer was on its way.
    if ((await loadStats()).current && state.viewMode === 'history') redrawStats(root);
  };
  root.querySelectorAll<HTMLElement>('[data-stats-days]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.history.days = Number(btn.dataset.statsDays);
      void reload();
    });
  });
  root.querySelector<HTMLElement>('[data-stats-retry]')?.addEventListener('click', () => { void reload(); });
}
