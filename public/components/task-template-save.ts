/**
 * Module: "Save as template" in the menu of a task (#1278)
 * Purpose: asks for the name and saves. Apart from task-detail/, whose read view asks
 *          for no title in a dialog (test:task-groups).
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { promptModal } from '/components/modal/index.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';

export async function saveAsTemplate(task: { id: number | string; title: string }) {
  const name = await promptModal(t('tasks.templateNamePrompt'), task.title, { maxLength: 200 });
  if (!name) return;
  try {
    const res = await api.post('/tasks/templates', { task_id: Number(task.id), name });
    showToast(t(res.data?.visibility === 'private' ? 'tasks.templateSavedPrivate' : 'tasks.templateSaved'), 'success');
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  }
}
