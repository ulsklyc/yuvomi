/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * `/tasks?tap=<id>` (#1712): the link of an NFC tag or QR code. Opening it only
 * reads; the one write is the ordinary PATCH /:id/status behind the button.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { confirmModal, beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { showToast } from '/utils/toast-show.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { formatDueDate, routineDueText, repeatsElsewhere, seriesDoneText } from '/utils/task-fields.ts';
import { whenHistorySettled } from '/utils/overlay-history.ts';
import { tapIdOf } from '/utils/tap-link.ts';
import { state } from './state.ts';
import { readOnly, actingAsDisplay } from './access.ts';
import { loadTasks, loadTaskForEdit } from './data.ts';
import { openTaskSheet } from './master-detail.ts';

/** The parameter leaves the address once answered: a reload must not ask again. */
async function dropTapFromAddress(id: string, signal?: AbortSignal | null) {
  // The dialog hands its history entry back first (utils/overlay-history.js).
  await whenHistorySettled();
  if (signal?.aborted || location.pathname !== '/tasks' || tapIdOf(location.search) !== id) return;
  const params = new URLSearchParams(location.search);
  params.delete('tap');
  const address = params.size ? `/tasks?${params}` : '/tasks';
  history.replaceState({ ...history.state, path: address }, '', address);
}

export async function openTapLink(container: HTMLElement, signal?: AbortSignal | null) {
  const id = tapIdOf(location.search);
  if (!id) return;
  // Taken before the requests: whoever opened a dialog or left in the meantime
  // does not get this one on top.
  const wish = beginModalOpen();
  let link;
  let task;
  try {
    ({ data: link } = await api.get(`/tasks/tap/${id}`));
    task = await loadTaskForEdit(link.task_id);
  } catch (err: any) {
    if (signal?.aborted) return;
    // Anything but "there is nothing for you here" is passing: the address
    // stays, a reload tries again.
    if (err?.status !== 404) {
      showToast(errorSentence(err), 'danger');
      return;
    }
    showToast(t('tasks.tapNotFound'), 'danger');
    await dropTapFromAddress(id, signal);
    return;
  }
  if (signal?.aborted || wish.aborted) return;

  const open = link.state === 'open';
  const mayTick = open && !readOnly() && !actingAsDisplay() && !repeatsElsewhere(task);
  // The signed-in person did it, so the points follow them (done_by_user_id).
  // Only a household member can be named (server, #1207).
  const member = state.users.some((u: any) => Number(u.id) === Number(state.currentUserId));
  const note = !open
    ? t(link.state === 'archived' ? 'tasks.tapArchived' : 'tasks.tapAlreadyDone')
    : repeatsElsewhere(task) ? t('tasks.foreignSeriesDetail')
      // A wall display ticks off through the task itself (person button), so it gets no "view only".
      : !mayTick ? (actingAsDisplay() ? '' : t('tasks.tapViewOnly'))
        : member ? t('tasks.tapAsYou') : '';
  // A routine is never overdue, it waits for its turn (#1713).
  const due = task.is_routine && open ? routineDueText(task.due_date) : formatDueDate(task.due_date, task.due_time, !open);
  const detail = [
    due?.label,
    link.done_today ? t('tasks.tapDoneToday') : '',
    note,
  ].filter(Boolean).join(' · ');

  if (mayTick) {
    const tick = async () => {
      const response = await api.patch(`/tasks/${task.id}/status`, {
        status: 'done',
        ...(member ? { done_by_user_id: Number(state.currentUserId) } : {}),
      });
      showToast(seriesDoneText(response, { title: task.title }) ?? t('tasks.checkedDoneNamed', { title: task.title }), 'success');
    };
    // `onConfirm` holds the button while the request runs (a double tap sends
    // one write) and shows a refusal in the dialog.
    const ticked = await confirmModal(task.title, { confirmLabel: t('tasks.detailFinish'), detail, onConfirm: tick });
    await dropTapFromAddress(id, signal);
    if (ticked && !signal?.aborted) {
      await loadTasks(container);
      refocusAfterRender();
    }
    return;
  }

  const wantsTask = await confirmModal(task.title, {
    confirmLabel: t('tasks.tapOpenTask'),
    cancelLabel: t('common.close'),
    detail,
  });
  await dropTapFromAddress(id, signal);
  if (wantsTask && !signal?.aborted) {
    await openTaskSheet(task.id, container, signal);
    refocusAfterRender();
  }
}
