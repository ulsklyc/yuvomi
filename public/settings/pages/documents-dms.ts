import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, foreign } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import {
  createDisclosure,
  createInlineError,
  createRetryState,
  createStatusSummary,
  settingRowTemplate,
} from '/settings/components.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type DmsAccount = { id: string; name: string; base_url: string };
type DmsTestResult = { ok?: boolean; status?: number };

function buildAddForm(container: HTMLElement): HTMLElement {
  const chooseProvider = () => {
    const isPapra = providerSelect.value === 'papra';
    orgGroup.hidden = !isPapra;
    orgInput.required = isPapra;
  };

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    errorHost.replaceChildren();
    const provider = providerSelect.value;
    const name = form.querySelector<HTMLInputElement>('#dms-name')!.value.trim();
    const base_url = form.querySelector<HTMLInputElement>('#dms-url')!.value.trim();
    const api_token = form.querySelector<HTMLInputElement>('#dms-token')!.value;
    const payload: { provider: string; name: string; base_url: string; api_token: string; org_id?: string } = { provider, name, base_url, api_token };
    if (provider === 'papra') payload.org_id = orgInput.value.trim();
    try {
      await api.post('/documents/dms/accounts', payload);
      form.reset();
      chooseProvider();
      showToast(t('settings.dmsConnected'), 'success');
      await reloadAfterSave(() => loadDmsAccounts(container));
    } catch (err) {
      // Leeres Pflichtfeld, Adresse ohne Schema, Adresse schon verbunden: der
      // Server nennt den Fall (#1909), das Formular prueft selbst nichts.
      errorHost.replaceChildren(createInlineError(errorSentence(err)));
    }
  };

  const [form] = elementsOf(html`<form id="dms-form" class="settings-form settings-form--compact" novalidate autocomplete="off" @submit=${submit}>
    ${/* EIN FORMULAR-DIALEKT (R19, Einstellungen B7): Anbieter, Name,
         Adresse, Organisation und Token als Zeilen der Gruppe. */ ''}
    <div class="row-carrier settings-group">
      ${settingRowTemplate({
        label: t('settings.dmsProvider'), labelFor: 'dms-provider',
        control: html`<select class="form-input" id="dms-provider" @change=${chooseProvider}>
          <option value="paperless">${t('settings.dmsProviderPaperless')}</option>
          <option value="papra">${t('settings.dmsProviderPapra')}</option>
        </select>`,
      })}
      ${settingRowTemplate({
        label: t('settings.dmsName'), labelFor: 'dms-name', labelExtra: foreign(REQUIRED_MARK),
        control: html`<input class="form-input" type="text" id="dms-name" maxlength="100" required>`,
      })}
      ${settingRowTemplate({
        label: t('settings.dmsBaseUrl'), labelFor: 'dms-url', labelExtra: foreign(REQUIRED_MARK),
        control: html`<input class="form-input" type="url" id="dms-url" required placeholder="https://...">`,
      })}
      ${settingRowTemplate({
        label: t('settings.dmsOrgId'), labelFor: 'dms-org-id', id: 'dms-org-group', hidden: true,
        control: html`<input class="form-input" type="text" id="dms-org-id" maxlength="200">`,
      })}
      ${settingRowTemplate({
        label: t('settings.dmsToken'), labelFor: 'dms-token', labelExtra: foreign(REQUIRED_MARK),
        control: html`<input class="form-input" type="password" id="dms-token" required autocomplete="new-password">`,
      })}
    </div>
    <div id="dms-form-error-host"></div>
    <div class="settings-form-actions">
      <button type="submit" class="btn btn--primary">${t('settings.dmsAddBtn')}</button>
    </div>
  </form>`) as HTMLFormElement[];
  const providerSelect = form.querySelector<HTMLSelectElement>('#dms-provider')!;
  const orgGroup = form.querySelector<HTMLElement>('#dms-org-group')!;
  const orgInput = form.querySelector<HTMLInputElement>('#dms-org-id')!;
  const errorHost = form.querySelector<HTMLElement>('#dms-form-error-host')!;
  return form;
}

function accountCard(account: DmsAccount, reload: () => Promise<void>): HTMLElement {
  const test = async (event: Event) => {
    // `currentTarget` is gone after the first await.
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      const res = await api.post(`/documents/dms/accounts/${account.id}/test`);
      const result: DmsTestResult = res.data ?? {};
      if (result.ok) {
        showToast(t('settings.dmsTestOk'), 'success');
      } else {
        showToast(t('settings.dmsTestFail', { status: result.status }), 'danger');
      }
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    } finally {
      button.disabled = false;
    }
  };

  const remove = async () => {
    if (!await confirmModal(t('settings.dmsRemoveConfirm'),
      { danger: true, detail: t('settings.dmsRemoveConfirmDetail') })) return;
    try {
      await api.delete(`/documents/dms/accounts/${account.id}`);
      await reload();
      refocusAfterRender();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  };

  const [actions] = elementsOf(html`<div class="dms-account-meta"
    ><button type="button" class="btn btn--secondary btn--sm" @click=${test}>${t('settings.dmsTestBtn')}</button><button type="button"
      class="btn btn--danger btn--sm" @click=${remove}>${t('settings.dmsRemove')}</button></div>`);
  const card = createStatusSummary({
    title: account.name,
    status: account.base_url,
    details: [t('settings.dmsDescription')],
    tone: 'neutral',
    action: actions,
  });
  card.classList.add('dms-account-item');
  card.dataset.id = account.id;
  return card;
}

function renderPage(container: HTMLElement) {
  draw(container, html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.dmsTitle')}</h2>
      <div class="settings-card" id="dms-card">
        <p class="settings-card-description">${t('settings.dmsDescription')}</p>
        <div class="dms-account-list" id="dms-account-list"></div>
        <div id="dms-add-host"></div>
      </div>
    </section>
  `);
}

async function loadDmsAccounts(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#dms-account-list');
  const addHost = container.querySelector<HTMLElement>('#dms-add-host');
  if (!listEl || !addHost) return;

  const reload = () => loadDmsAccounts(container);

  let accounts: DmsAccount[];
  try {
    const res = await api.get('/documents/dms/accounts');
    accounts = res.data ?? [];
  } catch (err) {
    listEl.replaceChildren(createRetryState({
      message: loadErrorSentence(err) ?? t('common.errorGeneric'),
      onRetry: reload,
    }));
    addHost.replaceChildren();
    return;
  }

  draw(listEl, accounts.length
    ? html`${accounts.map((account) => accountCard(account, reload))}`
    : html`<p class="dms-account-empty form-hint">${t('settings.dmsNone')}</p>`);

  const addForm = buildAddForm(container);
  if (accounts.length) {
    // With existing accounts the add form is tucked behind a disclosure.
    addHost.replaceChildren(createDisclosure({
      id: 'dms-add',
      summary: t('settings.dmsAddBtn'),
      content: addForm,
    }));
  } else {
    addHost.replaceChildren(addForm);
  }
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams = {}) {
  void user;
  renderPage(container);
  await loadDmsAccounts(container);
}
