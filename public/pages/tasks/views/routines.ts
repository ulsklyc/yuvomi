/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * The routines tab (#1713, #4156): what needs attention now, what is coming up,
 * and interval-less routines without a due date ("As needed"). Can also sort
 * every routine by when it was last done. The rows are the list's rows, so
 * ticking off, "who did it", the menu, the lock and the detail pane behave as
 * they do there.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import type { Markup } from '/utils/lit-draw.ts';
import { foreign } from '/utils/lit-draw.ts';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.ts';
import { routineDueText } from '/utils/task-fields.ts';
import { routinePeriodDays } from '/shared/routine.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { state } from '../state.ts';
import { setRoutineSort } from '../filters-store.ts';
import { renderSwipeRow, renderTaskCard } from './card.ts';
import type { RowsMarkup } from './list.ts';
import type { Task } from '../types.ts';

/** How far past its turn a routine is, in turns: a week late matters more on a daily one. */
function urgency(task: Task): number {
  const days = routineDueText(task.due_date)?.days ?? 0;
  return -days / Math.max(1, routinePeriodDays(task.recurrence_rule ?? ''));
}

/** Never-done first, then oldest completion first, then title. */
function compareByLastDone(a: Task, b: Task): number {
  const aAt = a.last_completion?.completed_at ?? '';
  const bAt = b.last_completion?.completed_at ?? '';
  if (!aAt && bAt) return -1;
  if (aAt && !bAt) return 1;
  if (aAt !== bAt) return aAt < bAt ? -1 : 1;
  return a.title.localeCompare(b.title);
}

export function routineGroups(tasks: Task[], sortMode: string = state.routineSort): Array<{ id: string; label: string; tasks: Task[] }> {
  if (sortMode === 'last_done') {
    return [
      { id: 'routines-last-done', label: t('tasks.routineSortLastDone'),
        tasks: [...tasks].sort(compareByLastDone) },
    ];
  }
  const withDue = tasks.filter((task) => Boolean(task.due_date));
  const manual = tasks.filter((task) => !task.due_date);
  const isNow = (task: Task) => (routineDueText(task.due_date)?.days ?? 0) <= 0;
  return [
    { id: 'routines-now', label: t('tasks.routinesNow'),
      tasks: withDue.filter(isNow).sort((a, b) => urgency(b) - urgency(a) || a.title.localeCompare(b.title)) },
    { id: 'routines-later', label: t('tasks.routinesLater'),
      tasks: withDue.filter((task) => !isNow(task))
        .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)) || a.title.localeCompare(b.title)) },
    { id: 'routines-manual', label: t('tasks.routineAsNeeded'),
      tasks: manual.sort(compareByLastDone) },
  ].filter((group) => group.tasks.length);
}

function renderRoutineSort(): Markup {
  const modes = [
    ['due', 'tasks.routineSortDue'],
    ['last_done', 'tasks.routineSortLastDone'],
  ];
  return html`
    <div class="segmented tasks-routine-sort" id="routine-sort-toggle" role="radiogroup" aria-label="${t('tasks.routineSortLabel')}">
      ${modes.map(([mode, key]) => {
        const on = state.routineSort === mode;
        return html`<button type="button" class="segmented__item${on ? ' is-active' : ''}" role="radio"
                data-tab-id="${mode}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">
          ${t(key)}</button>`;
      })}
    </div>`;
}

export function wireRoutineSort(listEl: HTMLElement, container: HTMLElement): void {
  const toggle = listEl.querySelector<HTMLElement>('#routine-sort-toggle');
  if (!toggle) return;
  wireTablist(toggle, {
    activeId: state.routineSort,
    activeClass: 'is-active',
    mode: 'select',
    onChange: (mode) => setRoutineSort(container, mode),
  });
  attachSegmentIndicator(toggle);
}

export function renderRoutineGroups(tasks: Task[], rowsMarkup: RowsMarkup): Markup {
  if (!tasks.length) {
    return html`${foreign(state.searchQuery.trim()
      ? searchEmptyHTML({ query: state.searchQuery, resetAttrs: { 'data-tasks-reset-search': '' } })
      : emptyStateHTML({
        icon: 'rotate-cw',
        title: t('tasks.routinesEmptyTitle'),
        description: t('tasks.routinesEmptyDescription'),
      }))}`;
  }
  const groups = routineGroups(tasks);
  return html`${renderRoutineSort()}${groups.map((group) => html`
    <div class="task-group list-group" data-group-id="${group.id}">
      <h2 class="list-group__title">
        <span>${group.label}</span>
        <span class="list-group__count">${group.tasks.length}</span>
      </h2>
      <div class="row-carrier">
        ${rowsMarkup(group.tasks, (task: Task) => renderSwipeRow(task, renderTaskCard(task, {
          expandedSubtasks: state.subtasksExpandedByDefault,
        })))}
      </div>
    </div>`)}`;
}
