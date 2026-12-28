/** Tag names and assignment stay live in Paperless, never in a local snapshot. */
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { paperlessControl, paperlessApiError } from '/components/paperless-dom.ts';
import { html } from 'lit-html';
import { api } from '/api.js';
import type { Tag } from '../../types/paperless.d.ts';
import { t } from '/i18n.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';

const ROOT = '/documents/dms/paperless';
const key = (name: string) => `documents.paperless.tags.${name}`;
function message(error: unknown) {
  const err = paperlessApiError(error);
  const reason = err?.data?.reason;
  if (reason === 'paperless_tags_changed') return t(key('changed'));
  if (reason === 'paperless_personal_token_required') return t('settings.liveFolders.tokenRequired');
  if (err?.status === 403) return t(key('forbidden'));
  if (err?.status === 404 || reason === 'paperless_folder_changed') return t('documents.paperless.errors.gone');
  if (reason === 'paperless_tags_restricted') return t('settings.liveFolders.tagsRestricted');
  if (reason === 'paperless_tags_invalid') return t(key('invalid'));
  return t('documents.paperless.errors.unavailable');
}

export interface PaperlessTagsOptions {
  path: string;
  title: string;
  signal?: AbortSignal;
  onSaved?: () => unknown;
}

export function openPaperlessTags({ path, title, signal, onSaved = () => {} }: PaperlessTagsOptions) {
  openModal({ ...{
    title: t(key('title'), { name: title }), size: 'sm',
    mount(body: HTMLElement) { draw(body, html`<form class="document-form" id="paperless-tags-form" novalidate>
      <p class="form-hint">${t(key('hint'))}</p>
      <p role="status" data-pl-tag-status>${t('common.loading')}</p>
      ${foreign(renderPageSearch({ ...{ id: 'pl-tag-search', label: t(key('search')), clearLabel: t('common.searchClear') } }))}
      <fieldset class="paperless-tags__choices" disabled><legend>${t(key('assigned'))}</legend><div data-pl-tag-list></div></fieldset>
      <button type="button" class="btn btn--ghost btn--sm" data-pl-tag-more hidden>${t(key('more'))}</button>
      <p class="form-hint" role="status" data-pl-tag-names-warning hidden>${t('settings.liveFolders.tagNamesUnavailable')}</p>
      <p class="form-error" role="alert" data-pl-tag-error hidden></p>
      <div class="modal-panel__footer">
        <button type="button" class="btn btn--secondary" data-pl-tag-reload>${t('documents.paperless.refresh')}</button>
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.close')}</button>
        <button type="submit" class="btn btn--primary" disabled hidden>${t('common.save')}</button>
      </div>
    </form>`); },
    onSave(panel: HTMLElement, { signal: shown }: { signal: AbortSignal }) {
      const context = captureModalContext();
      const current = () => !signal?.aborted && !shown.aborted;
      const form = paperlessControl<HTMLFormElement>(panel, 'form');
      const fieldset = paperlessControl<HTMLFieldSetElement>(panel, 'fieldset');
      const list = paperlessControl<HTMLElement>(panel, '[data-pl-tag-list]');
      const search = paperlessControl<HTMLInputElement>(panel, '#pl-tag-search');
      const status = paperlessControl<HTMLElement>(panel, '[data-pl-tag-status]');
      const error = paperlessControl<HTMLElement>(panel, '[data-pl-tag-error]');
      const namesWarning = paperlessControl<HTMLElement>(panel, '[data-pl-tag-names-warning]');
      const more = paperlessControl<HTMLButtonElement>(panel, '[data-pl-tag-more]');
      const reload = paperlessControl<HTMLButtonElement>(panel, '[data-pl-tag-reload]');
      const save = paperlessControl<HTMLButtonElement>(panel, '[type="submit"]');
      let tags: Map<number, Tag> = new Map();
      let selected: Set<number> = new Set();
      let expected: number[] = [];
      let unresolved: Set<number> = new Set();
      let accountId: number | undefined;
      let catalogueFolderId: number | undefined;
      let editableTagIds: number[] | null = null;
      let page = 0;
      let canEdit = false;
      let busy = false;
      let ready = false;
      const showError = (err: unknown) => { error.textContent = message(err); error.hidden = false; };
      function lock(value: boolean) {
        busy = value;
        // Only an in-flight operation locks Save. Readiness is checked on
        // submit so a failed load remains retryable with an explicit message.
        if (value) save.disabled = true;
        else save.disabled = false;
        reload.disabled = value;
        more.disabled = value;
        fieldset.disabled = value || !canEdit || !ready;
      }
      function drawTags() {
        namesWarning.hidden = unresolved.size === 0;
        const query = search.value.trim().toLocaleLowerCase();
        const rows = [...tags.values()].filter((tag) => String(tag.name).toLocaleLowerCase().includes(query) || String(tag.id).includes(query));
        draw(list, html`${rows.map((tag) => html`<label class="paperless-tags__choice"><input type="checkbox" ${fieldDefault(String(tag.id))} ?checked=${selected.has(tag.id)} ?disabled=${editableTagIds !== null && !editableTagIds.includes(tag.id)}> <span>${tag.name}${tag.name === `#${tag.id}` ? '' : ` (#${tag.id})`}</span></label>`)}`);
        status.textContent = t(key(selected.size ? 'selection' : 'empty'), { count: selected.size });
      }
      async function catalogue() {
        const result = await api.get(`${ROOT}/tags?account_id=${accountId}&page=${page + 1}${catalogueFolderId ? `&folder_id=${catalogueFolderId}` : ''}`, { signal });
        if (!current()) return;
        page++;
        for (const tag of result.data) { tags.set(tag.id, tag); unresolved.delete(tag.id); }
        more.hidden = !result.meta.has_more;
        drawTags();
      }
      async function load() {
        if (busy || !current()) return;
        ready = false;
        lock(true);
        error.hidden = true;
        more.hidden = true;
        status.textContent = t('common.loading');
        try {
          const result = await api.get(path, { signal });
          if (!current()) return;
          expected = result.data.tag_ids;
          unresolved = new Set(result.data.unresolved_tag_ids || []);
          selected = new Set(expected);
          tags = new Map(result.data.tags.map((tag: Tag) => [tag.id, tag]));
          accountId = result.data.account_id;
          catalogueFolderId = result.data.catalogue_folder_id;
          editableTagIds = result.data.editable_tag_ids ?? null;
          canEdit = result.data.can_edit;
          page = 0;
          searchControl?.setValue('');
          search.disabled = false;
          save.hidden = !canEdit;
          drawTags();
          if (canEdit) await catalogue();
          if (!current()) return;
          ready = true;
        } catch (err) { if (current()) showError(err); }
        finally { if (current()) lock(false); }
      }
      const searchControl = wirePageSearch(panel, { id: 'pl-tag-search', onQuery: drawTags, delay: 0 });
      list.addEventListener('change', (event) => {
        const input = event.target as HTMLInputElement | null;
        if (busy || !canEdit || !input || !input.matches('input[type="checkbox"]')) return;
        const id = Number(input.value);
        if (input.checked) selected.add(id); else selected.delete(id);
        status.textContent = t(key(selected.size ? 'selection' : 'empty'), { count: selected.size });
      });
      reload.addEventListener('click', load);
      more.addEventListener('click', async () => {
        if (busy || !ready || !canEdit) return;
        lock(true); error.hidden = true;
        try { await catalogue(); } catch (err) { if (current()) showError(err); }
        finally { if (current()) lock(false); }
      });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy || !canEdit || !current()) return;
        if (!ready) { await load(); return; }
        lock(true); error.hidden = true;
        try {
          await api.put(path, { tags: [...selected], expected_tags: expected });
          if (!current()) return;
          await closeModal({ force: true, context });
          if (!signal?.aborted) {
            await reloadAfterSave(async () => {
              await onSaved();
              refocusAfterRender();
            });
          }
        } catch (err) {
          if (current()) {
            showError(err);
            if ([409, 404].includes(paperlessApiError(err)?.status || 0)) ready = false;
          }
        } finally { if (current()) lock(false); }
      });
      load();
    },
  } });
}
