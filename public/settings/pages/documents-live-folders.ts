import { html } from 'lit-html';
import { paperlessControl, paperlessApiError } from '/components/paperless-dom.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, foreign } from '/utils/lit-draw.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { showToast } from '/utils/toast-show.ts';
import { settingRowTemplate, settingSwitchRowTemplate, bindInstantSwitch, createInlineError, createRetryState } from '/settings/components.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type LiveAccount = {
  id: number;
  name: string;
  token_mode: string;
  has_personal_token: boolean;
  allowed_tag_ids: number[] | null;
  display_fields?: string[];
  revision: number;
};

const ROOT = '/documents/dms/paperless';
const DISPLAY_FIELDS = ['created', 'added', 'modified', 'correspondent', 'document_type', 'tags', 'archive_serial_number', 'filename'];
const key = (name: string) => `settings.liveFolders.${name}`;
const text = (name: string) => t(key(name));
function message(error: unknown) {
  const err = paperlessApiError(error);
  const reason = err?.data?.reason;
  if (reason === 'paperless_folder_changed') return t('documents.paperless.errors.changed');
  if (reason === 'paperless_tag_names_unavailable') return text('tagNamesUnavailable');
  if (reason === 'paperless_unavailable') return t('documents.paperless.errors.unavailable');
  if (reason === 'paperless_personal_token_invalid') return text('invalidToken');
  return text('error');
}

type SectionScope = {
  /** Whether the section still stands: an answer that comes later changes nothing. */
  current: () => boolean;
  options: { signal?: AbortSignal };
};

/** The form for one's own key; `update()` follows the account after a change of its rules. */
function tokenForm(account: LiveAccount, { current, options }: SectionScope) {
  const tokenId = `live-token-${account.id}`;

  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!current() || reportFieldErrors(constraintErrors(own))) return;
    submit.disabled = true;
    tokenError.replaceChildren();
    try {
      await api.put(`${ROOT}/live-settings/${account.id}/token`, { api_token: tokenInput.value });
      if (!current()) return;
      tokenInput.value = '';
      account.has_personal_token = true;
      update();
      showToast(text('saved'), 'success');
    } catch (err) { if (current()) tokenError.replaceChildren(createInlineError(message(err))); }
    finally { if (current()) submit.disabled = false; }
  };

  const forget = async () => {
    remove.disabled = true;
    tokenError.replaceChildren();
    try {
      await api.delete(`${ROOT}/live-settings/${account.id}/token`);
      if (!current()) return;
      tokenInput.value = '';
      account.has_personal_token = false;
      update();
    } catch (err) { if (current()) tokenError.replaceChildren(createInlineError(message(err))); }
    finally { if (current()) remove.disabled = false; }
  };

  const [own] = elementsOf(html`<form class="settings-form settings-form--compact" novalidate autocomplete="off">
    <p class="form-hint">${text('personalHint')}</p>
    <p class="form-hint" data-token-status></p>
    <div class="row-carrier settings-group">${settingRowTemplate({
      label: text('myToken'), labelFor: tokenId,
      control: html`<input class="form-input" type="password" id="${tokenId}" maxlength="500" required autocomplete="new-password">`,
    })}</div>
    <div data-token-error role="alert"></div>
    <div class="settings-form-actions">
      <button type="button" class="btn btn--secondary" data-delete-token>${text('deleteToken')}</button>
      <button type="submit" class="btn btn--primary">${text('saveToken')}</button>
    </div></form>`) as HTMLFormElement[];
  const status = paperlessControl<HTMLElement>(own, '[data-token-status]');
  const remove = paperlessControl<HTMLButtonElement>(own, '[data-delete-token]');
  const submit = paperlessControl<HTMLButtonElement>(own, '[type="submit"]');
  const tokenInput = paperlessControl<HTMLInputElement>(own, 'input');
  const tokenError = paperlessControl<HTMLElement>(own, '[data-token-error]');
  own.addEventListener('submit', save, options);
  remove.addEventListener('click', forget, options);

  const update = () => {
    own.hidden = account.token_mode !== 'personal';
    status.textContent = text(account.has_personal_token ? 'tokenSet' : 'tokenMissing');
    remove.hidden = !account.has_personal_token;
  };
  update();
  return { own, update };
}

/** The rules of an account, for whoever manages it: whose key, which tags, which fields show. */
function rulesForm(account: LiveAccount, { current, options }: SectionScope, onSaved: () => void) {
  const { id } = account;
  const [modeId, tagsId] = [`live-mode-${id}`, `live-tags-mode-${id}`];
  const [form] = elementsOf(html`<form class="settings-form settings-form--compact" novalidate>
    <div class="row-carrier settings-group">
      ${settingRowTemplate({ label: t('settings.liveFolders.tokenMode'), labelFor: modeId, description: text('tokenModeHint'),
        control: html`<select class="form-input" id="${modeId}"><option value="shared">${text('shared')}</option><option value="personal">${text('personal')}</option></select>` })}
      ${settingRowTemplate({ label: t('settings.liveFolders.tags'), labelFor: tagsId, description: text('tagsHint'),
        control: html`<select class="form-input" id="${tagsId}"><option value="all">${text('allTags')}</option><option value="selected">${text('selectedTags')}</option></select>` })}
    </div>
    <h4 class="settings-group__title" id="live-fields-${id}">${t('settings.liveFolders.displayFields')}</h4>
    <div class="row-carrier settings-group" data-display-fields role="group" aria-labelledby="live-fields-${id}">
      ${DISPLAY_FIELDS.map((field) => settingSwitchRowTemplate({ label: t(`documents.paperless.fields.${field}`),
        checked: account.display_fields?.includes(field), attrs: { value: field, 'data-instant-save': true } }))}
    </div>
    <p class="settings-group__footer form-hint">${text('displayFieldsHint')}</p>
    <div data-tags-picker>
      <h4 class="settings-group__title" id="live-tags-${id}">${text('tags')}</h4>
      <div class="row-carrier settings-group live-folder-settings__tags" data-tags-list role="group" aria-labelledby="live-tags-${id}"></div>
      <button type="button" class="btn btn--secondary btn--sm" data-more-tags>${t('documents.paperless.tags.more')}</button>
    </div>
    <div data-policy-error role="alert"></div>
    <div class="settings-form-actions"><button type="submit" class="btn btn--primary">${t('common.save')}</button></div>
  </form>`) as HTMLFormElement[];
  const mode = paperlessControl<HTMLSelectElement>(form, `#${modeId}`);
  const tagsMode = paperlessControl<HTMLSelectElement>(form, `#${tagsId}`);
  const list = paperlessControl<HTMLElement>(form, '[data-tags-list]');
  const more = paperlessControl<HTMLButtonElement>(form, '[data-more-tags]');
  const error = paperlessControl<HTMLElement>(form, '[data-policy-error]');
  const submit = paperlessControl<HTMLButtonElement>(form, '[type="submit"]');
  const displayInputs = [...form.querySelectorAll<HTMLInputElement>('[data-display-fields] input')];
  const selected = new Set(account.allowed_tag_ids || []);
  const tags = new Map<number, string>();
  let page = 0, loading = false;
  mode.value = account.token_mode;
  tagsMode.value = account.allowed_tag_ids === null ? 'all' : 'selected';

  const lockFields = (locked: boolean) => { for (const field of displayInputs) field.disabled = locked; };
  const shownFields = () => displayInputs.filter((field) => field.checked).map((field) => field.value);

  function drawTags() {
    const all = tagsMode.value === 'all';
    const choose = (event: Event) => {
      const box = event.target as HTMLInputElement;
      if (box.checked) selected.add(Number(box.value));
      else selected.delete(Number(box.value));
    };
    // Welche Schlagwoerter frei sind, ist eine Auswahl aus einer Menge, keine Einstellung:
    // die Haken-Zeile der Filterblaetter, kein Schalter.
    draw(list, html`${[...new Set([...selected, ...tags.keys()])].map((tag) => html`<div class="settings-setting-row" @change=${choose}
      >${foreign(toggleRowHtml({
        label: tags.has(tag) ? `${tags.get(tag)} (#${tag})` : `#${tag}`,
        checked: all || selected.has(tag), disabled: all, attrs: { value: tag },
      }))}</div>`)}`);
  }

  async function loadTags() {
    if (loading || !current()) return;
    loading = true; more.disabled = true; error.replaceChildren();
    try {
      const result = await api.get(`${ROOT}/live-settings/${id}/tags?page=${page + 1}`, options);
      if (!current()) return;
      page++;
      for (const tag of result.data) tags.set(tag.id, tag.name);
      more.hidden = !result.meta.has_more;
      drawTags();
    } catch (err) { if (current()) error.replaceChildren(createInlineError(message(err))); }
    finally { loading = false; if (current()) more.disabled = false; }
  }

  for (const input of displayInputs) bindInstantSwitch(input, {
    savedMessage: text('saved'),
    save: async () => {
      lockFields(true);
      error.replaceChildren();
      try {
        const result = await api.put(`${ROOT}/live-settings/${id}`, {
          token_mode: account.token_mode, allowed_tag_ids: account.allowed_tag_ids,
          display_fields: shownFields(), expected_revision: account.revision,
        });
        if (current()) Object.assign(account, result.data);
      } catch (err) {
        if (current()) error.replaceChildren(createInlineError(message(err)));
        throw err;
      } finally { if (current()) lockFields(false); }
    },
  });
  tagsMode.addEventListener('change', () => {
    drawTags();
    if (!page) loadTags();
  }, options);
  more.addEventListener('click', () => loadTags(), options);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!current() || submit.disabled || displayInputs.some((input) => input.disabled)) return;
    submit.disabled = true; lockFields(true); error.replaceChildren();
    try {
      const result = await api.put(`${ROOT}/live-settings/${id}`, { token_mode: mode.value, display_fields: shownFields(),
        allowed_tag_ids: tagsMode.value === 'all' ? null : [...selected], expected_revision: account.revision });
      if (!current()) return;
      Object.assign(account, result.data);
      onSaved();
      showToast(text('saved'), 'success');
    } catch (err) { if (current()) error.replaceChildren(createInlineError(message(err))); }
    finally { if (current()) { submit.disabled = false; lockFields(false); } }
  }, options);
  drawTags();
  return { form, loadTags };
}

function buildAccount(account: LiveAccount, { canManage, signal }: { canManage: boolean; signal?: AbortSignal }) {
  const scope = { current: () => !signal?.aborted && section.isConnected, options: signal ? { signal } : {} };
  const { own, update } = tokenForm(account, scope);
  const rules = canManage ? rulesForm(account, scope, update) : null;
  const [section] = elementsOf(html`<section class="settings-card"
    ><h3 class="settings-section__title">${account.name}</h3>${rules?.form
      ?? html`<p class="form-hint">${text(account.token_mode === 'shared' ? 'sharedHint' : 'personalHint')}</p>`
  }${own}</section>`);
  return { section, loadInitialTags: rules?.loadTags };
}

export async function render(container: HTMLElement, { signal }: SettingsRenderParams = {}) {
  draw(container, html`<section class="settings-section">
    <h2 class="settings-section__title">${text('title')}</h2>
    <p class="settings-card-description">${text('description')}</p>
    <div data-live-accounts></div></section>`);
  const host = paperlessControl<HTMLElement>(container, '[data-live-accounts]');
  try {
    const result = await api.get(`${ROOT}/live-settings`, { signal });
    if (signal?.aborted || !container.isConnected) return;
    if (!result.data.length) draw(host, html`<p class="form-hint">${text('noAccounts')}</p>`);
    for (const account of result.data) {
      const { section, loadInitialTags } = buildAccount(account, { canManage: result.meta.can_manage, signal });
      host.append(section);
      // Loads into a section that stands: `current()` asks for it.
      loadInitialTags?.();
    }
  } catch (err) {
    if (!signal?.aborted && container.isConnected) host.replaceChildren(createRetryState({
      message: message(err), onRetry: () => render(container, { signal }),
    }));
  }
}
