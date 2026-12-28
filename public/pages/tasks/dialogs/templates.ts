/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 *
 * The task templates (#1278): one picker that makes a task from a template and
 * renames and deletes them. Saving one is in the task's menu (components/task-detail/menus.ts).
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, whenModalClosed, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { constraintErrors, reportFieldError, reportFieldErrors } from '/components/form-feedback.ts';
import { whenHistorySettled } from '/utils/overlay-history.ts';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { emptyStateEl, loadErrorEl } from '/utils/empty-state.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { hidesPrivacyControls } from '/utils/household.ts';
import { state } from '../state.ts';
import { offeredDefaultTarget } from './sync-target.ts';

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

  /** The task form's warning (wireVisibilityWarning): nobody is assigned here. */
  const onlyMeHint = () => (state.defaultVisibility === 'assignees' && !hidesPrivacyControls('tasks')
      && templates.some((template) => template.visibility !== 'private')
    ? html`<p class="task-field-hint field-hint--warn" role="status"><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.assigneesNobodyHint')}</span></p>`
    : nothing);

  const paint = () => {
    draw(root, templates.length
      ? html`${onlyMeHint()}<ul class="task-templates__list">${templates.map(row)}</ul>`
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

  const focusOn = (id: number, control: string) =>
    root.querySelector<HTMLElement>(`[data-template-id="${id}"] [data-template="${control}"]`)?.focus();

  const ask = (next: Asking) => {
    const was = asking;
    asking = next;
    paint();
    if (next) root.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    else if (was) focusOn(was.id, was.what);
  };

  /**
   * Reads the list again after a write to row `id`. The control that had the focus
   * is drawn anew: it goes to `control` of that row, or to the row now in its place.
   */
  const reread = async (id: number, control: string) => {
    const at = templates.findIndex((template) => template.id === id);
    if (asking?.id === id) asking = null;
    await load();
    // Somebody who has moved on meanwhile keeps their place.
    if (document.activeElement !== document.body) return;
    if (templates.some((template) => template.id === id)) return focusOn(id, control);
    const next = templates[Math.min(at, templates.length - 1)];
    if (next) focusOn(next.id, 'use');
    else root.closest('.modal-panel')?.querySelector<HTMLElement>('[data-action="close-modal"]')?.focus();
  };

  /** One write at a time; a refusal is said, and the list is read again. */
  const write = async (id: number, request: () => Promise<unknown>) => {
    if (busy) return false;
    busy = true;
    try {
      await request();
      return true;
    } catch (err) {
      showToast(errorSentence(err), 'danger');
      await reread(id, 'use');
      return false;
    } finally {
      busy = false;
    }
  };

  const use = async (template: Template) => {
    let taskId = 0;
    const made = await write(template.id, async () => {
      const res = await api.post(`/tasks/templates/${template.id}/tasks`, {
        visibility: state.defaultVisibility, locked: state.defaultLocked,
        sync_target: await offeredDefaultTarget(),
      });
      taskId = res.data.id;
    });
    if (!made) return;
    closeModal({ force: true, context: dialog });
    showToast(t('tasks.createdToast'), 'success');
    await whenModalClosed();
    await whenHistorySettled();
    await reloadAfterSave(async () => {
      await onCreated(taskId);
    });
    refocusAfterRender();
  };

  const rename = async (event: Event, template: Template) => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    if (reportFieldErrors(constraintErrors(form))) return;
    const input = form.querySelector('input')!;
    const name = input.value.trim();
    // Spaces pass `required`; said at the field, as promptModal() does.
    if (!name) return reportFieldError(input, t('common.required'));
    if (!await write(template.id, () => api.put(`/tasks/templates/${template.id}`, { name }))) return;
    await reread(template.id, 'rename');
  };

  const remove = async (template: Template) => {
    if (!await write(template.id, () => api.delete(`/tasks/templates/${template.id}`))) return;
    await reread(template.id, 'use');
  };

  const cancel = html`<button type="button" class="btn btn--secondary" @click=${() => ask(null)}>${t('common.cancel')}</button>`;

  function row(template: Template) {
    if (asking?.id === template.id && asking.what === 'rename') {
      return html`<li class="task-templates__row" data-template-id=${template.id}>
        <form class="task-templates__ask" novalidate @submit=${(event: Event) => rename(event, template)}>
          <div class="form-field">
            <input class="form-input" name="name" data-autofocus required maxlength="200" autocomplete="off"
                   aria-label=${t('tasks.templateNamePrompt')} .value=${template.name}>
          </div>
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
