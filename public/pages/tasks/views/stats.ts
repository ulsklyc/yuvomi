/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * The numbers above the history feed (#1753): how many tasks are open, in
 * progress and done, and how many were completed on each day of a range.
 */

import { api } from '/api.js';
import { t, formatDayMonth } from '/i18n.js';
import { html, svg, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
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

export async function loadStats(): Promise<void> {
  const days = state.history.days ?? 30;
  const params = statsQuery();
  params.set('days', String(days));
  try {
    const res = await api.get(`/tasks/stats?${params}`);
    // A later range choice wins over a slower answer.
    if (days !== (state.history.days ?? 30)) return;
    state.history.stats = res.data?.counts ? res.data : null;
    state.history.statsError = null;
  } catch (err) {
    console.error('[Tasks] statistics failed to load:', err);
    state.history.stats = null;
    state.history.statsError = err;
  }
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

export function renderStats(): Markup {
  const { stats, statsError, days = 30 } = state.history;
  if (statsError) return html`<p class="task-stats task-stats__note">${t('tasks.statsLoadError')}</p>`;
  if (!stats) return nothing;
  const counts = [
    ['open', t('tasks.statusOpen'), stats.counts.open],
    ['in_progress', t('tasks.statusInProgress'), stats.counts.in_progress],
    ['done', t('tasks.statusDone'), stats.counts.done],
  ];
  const filters = statsQuery();
  return html`
    <section class="task-stats">
      <dl class="task-stats__counts">
        ${counts.map(([key, label, n]) => html`<div class="task-stats__count" data-stats-count="${key}"><dt>${label}</dt><dd>${n}</dd></div>`)}
      </dl>
      ${filters.toString() ? html`<p class="task-stats__note">${t('tasks.statsFiltered')}</p>` : nothing}
      <div class="task-stats__head">
        <h2 class="task-stats__title">${t('tasks.statsPerDay')}</h2>
        <div class="page-chip-row" role="group" aria-label="${t('tasks.statsRange')}">
          ${RANGES.map((n) => html`<button type="button" class="filter-chip ${n === days ? 'filter-chip--active' : ''}" aria-pressed="${n === days ? 'true' : 'false'}" data-stats-days="${n}">${t('tasks.statsDays', { count: n })}</button>`)}
        </div>
      </div>
      ${renderChart(stats.days)}
    </section>`;
}

/** Wire the range chips; `redraw` paints the view again with the new numbers. */
export function wireStats(root: HTMLElement, redraw: () => void): void {
  root.querySelectorAll<HTMLElement>('[data-stats-days]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.history.days = Number(btn.dataset.statsDays);
      await loadStats();
      // Another view may have taken the list element while the answer was on its way.
      if (state.viewMode !== 'history') return;
      redraw();
      root.querySelector<HTMLElement>(`[data-stats-days="${state.history.days}"]`)?.focus();
    });
  });
}
