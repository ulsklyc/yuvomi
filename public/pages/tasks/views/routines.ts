/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * The routines tab (#1713): what needs attention now, then what is coming up.
 * The rows are the list's rows, so ticking off, "who did it", the menu, the
 * lock and the detail pane behave as they do there.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import type { Markup } from '/utils/lit-draw.ts';
import { foreign } from '/utils/lit-draw.ts';
import { emptyStateHTML, searchEmptyHTML } from '/utils/empty-state.ts';
import { routineDueText } from '/utils/task-fields.ts';
import { routinePeriodDays } from '/shared/routine.ts';
import { state } from '../state.ts';
import { renderSwipeRow, renderTaskCard } from './card.ts';
import type { RowsMarkup } from './list.ts';
import type { Task } from '../types.ts';

/** How far past its turn a routine is, in turns: a week late matters more on a daily one. */
function urgency(task: Task): number {
  const days = routineDueText(task.due_date)?.days ?? 0;
  return -days / Math.max(1, routinePeriodDays(task.recurrence_rule ?? ''));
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
  const isNow = (task: Task) => (routineDueText(task.due_date)?.days ?? 0) <= 0;
  const groups = [
    { id: 'routines-now', label: t('tasks.routinesNow'),
      tasks: tasks.filter(isNow).sort((a, b) => urgency(b) - urgency(a) || a.title.localeCompare(b.title)) },
    { id: 'routines-later', label: t('tasks.routinesLater'),
      tasks: tasks.filter((task) => !isNow(task))
        .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)) || a.title.localeCompare(b.title)) },
  ];
  return html`${groups.filter((group) => group.tasks.length).map((group) => html`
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
