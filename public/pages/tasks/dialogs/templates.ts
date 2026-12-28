/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * The task templates (#1278): one picker that makes a task from a template and
 * renames and deletes them. Saving one is in the task's menu (components/task-detail/menus.ts).
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, whenModalClosed, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { constraintErrors, reportFieldErrors } from '/components/form-feedback.ts';
import { whenHistorySettled } from '/utils/overlay-history.ts';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { emptyStateEl, loadErrorEl } from '/utils/empty-state.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';

type Template = { id: number; name: string; steps: string[]; visibility: 'all' | 'private' };

/** What one row shows instead of itself; at most one row at a time. */
type Asking = { id: number; what: 'rename' | 'delete' } | null;

/** `onCreated` runs once the picker is gone, with the id of the new task. */
export function openTemplatePicker({ onCreated }: { onCreated: (taskId: number) => unknown }) {
  openSharedModal({
    title: t('tasks.newFromTemplate'),
    content: '<div class="task-templates"></div>',
    onSave(panel: HTMLElement) { fillPicker(panel.querySelector<HTMLElement>('.task-templates')!, onCreated); },
  });
}

function fillPicker(root: HTMLElement, onCreated: (taskId: number) => unknown) {
  const dialog = captureModalContext();
  let templates: Template[] = [];
  let asking: Asking = null;
  let busy = false;

  const paint = () => {
    draw(root, templates.length
      ? html`<ul class="task-templates__list">${templates.map(row)}</ul>`
      : html`${emptyStateEl({ icon: 'copy', title: t('tasks.templatesEmptyTitle'), description: t('tasks.templatesEmptyHint') })}`);
  };

  const load = async () => {
    try {
      templates = (await api.get('/tasks/templates')).data ?? [];
      paint();
    } catch (err) {
      draw(root, html`${loadErrorEl({ error: err, retryLabel: t('common.retry'), onRetry: load })}`);
    }
  };

  const ask = (next: Asking) => {
    asking = next;
    paint();
    root.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  };

  /** One write at a time; a refusal is said, and the list is read again. */
  const write = async (request: () => Promise<unknown>) => {
    if (busy) return false;
    busy = true;
    try {
      await request();
      return true;
    } catch (err) {
      showToast(errorSentence(err), 'danger');
      asking = null;
      await load();
      return false;
    } finally {
      busy = false;
    }
  };

  const use = async (template: Template) => {
    let taskId = 0;
    const made = await write(async () => {
      const res = await api.post(`/tasks/templates/${template.id}/tasks`, {
        visibility: state.defaultVisibility, locked: state.defaultLocked,
      });
      taskId = res.data.id;
    });
    if (!made) return;
    closeModal({ force: true, context: dialog });
    showToast(t('tasks.createdToast'), 'success');
    await whenModalClosed();
    await whenHistorySettled();
    await onCreated(taskId);
    refocusAfterRender();
  };

  const rename = async (event: Event, template: Template) => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if (reportFieldErrors(constraintErrors(form))) return;
    const name = form.querySelector('input')!.value.trim();
    if (!name) return;
    if (!await write(() => api.put(`/tasks/templates/${template.id}`, { name }))) return;
    asking = null;
    await load();
  };

  const remove = async (template: Template) => {
    if (!await write(() => api.delete(`/tasks/templates/${template.id}`))) return;
    asking = null;
    await load();
  };

  const cancel = html`<button type="button" class="btn btn--secondary" @click=${() => ask(null)}>${t('common.cancel')}</button>`;

  function row(template: Template) {
    if (asking?.id === template.id && asking.what === 'rename') {
      return html`<li class="task-templates__row" data-template-id=${template.id}>
        <form class="task-templates__ask" novalidate @submit=${(event: Event) => rename(event, template)}>
          <input class="form-input" name="name" data-autofocus required maxlength="200" autocomplete="off"
                 aria-label=${t('tasks.templateNamePrompt')} .value=${template.name}>
          ${cancel}
          <button type="submit" class="btn btn--primary" data-template="save-name">${t('common.save')}</button>
        </form>
      </li>`;
    }
    if (asking?.id === template.id) {
      return html`<li class="task-templates__row" data-template-id=${template.id}>
        <div class="task-templates__ask">
          <p class="task-templates__question">${t('tasks.templateDeleteConfirm', { name: template.name })}</p>
          ${cancel}
          <button type="button" class="btn btn--danger" data-template="confirm-delete" data-autofocus
                  @click=${() => remove(template)}>${t('common.delete')}</button>
        </div>
      </li>`;
    }
    const meta = [
      t('tasks.templateSteps', { count: template.steps.length }),
      template.visibility === 'private' ? t('common.visibility.private') : '',
    ].filter(Boolean).join(' · ');
    return html`<li class="task-templates__row" data-template-id=${template.id}>
      <button type="button" class="task-templates__use" data-template="use" @click=${() => use(template)}>
        <span class="task-templates__name">${template.name}</span>
        <span class="task-templates__meta">${meta}</span>
      </button>
      <button type="button" class="btn btn--ghost btn--icon" data-template="rename"
              aria-label=${t('common.editNamed', { name: template.name })}
              @click=${() => ask({ id: template.id, what: 'rename' })}>
        <i data-lucide="pencil" class="icon-md" aria-hidden="true"></i>
      </button>
      <button type="button" class="btn btn--ghost btn--icon" data-template="delete"
              aria-label=${t('common.deleteNamed', { name: template.name })}
              @click=${() => ask({ id: template.id, what: 'delete' })}>
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>
      </button>
    </li>`;
  }

  load();
}
