import { api } from '/api.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { confirmModal, refocusAfterRender } from '/components/modal.js';
import {
  createDisclosure,
  createInlineError,
  createRetryState,
  createStatusSummary,
  settingRowHtml,
} from '/settings/components.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

type DmsAccount = { id: string; name: string; base_url: string };
type DmsTestResult = { ok?: boolean; status?: number };

function showToast(message: string, tone = 'default') {
  window.yuvomi?.showToast(message, tone);
}

function buildAddForm(container: HTMLElement) {
  const form = document.createElement('form');
  form.className = 'settings-form settings-form--compact';
  form.id = 'dms-form';
  form.noValidate = true;
  form.autocomplete = 'off';
  form.insertAdjacentHTML('beforeend', `
    ${/* EIN FORMULAR-DIALEKT (R19, Einstellungen B7): Anbieter, Name,
         Adresse, Organisation und Token als Zeilen der Gruppe. */ ''}
    <div class="row-carrier settings-group">
      ${settingRowHtml({
        label: t('settings.dmsProvider'), labelFor: 'dms-provider',
        control: `<select class="form-input" id="dms-provider">
          <option value="paperless">${t('settings.dmsProviderPaperless')}</option>
          <option value="papra">${t('settings.dmsProviderPapra')}</option>
        </select>`,
      })}
      ${settingRowHtml({
        label: t('settings.dmsName'), labelFor: 'dms-name', labelExtra: REQUIRED_MARK,
        control: `<input class="form-input" type="text" id="dms-name" maxlength="100" required />`,
      })}
      ${settingRowHtml({
        label: t('settings.dmsBaseUrl'), labelFor: 'dms-url', labelExtra: REQUIRED_MARK,
        control: `<input class="form-input" type="url" id="dms-url" required placeholder="https://..." />`,
      })}
      ${settingRowHtml({
        label: t('settings.dmsOrgId'), labelFor: 'dms-org-id',
        attrs: { id: 'dms-org-group', hidden: true },
        control: `<input class="form-input" type="text" id="dms-org-id" maxlength="200" />`,
      })}
      ${settingRowHtml({
        label: t('settings.dmsToken'), labelFor: 'dms-token', labelExtra: REQUIRED_MARK,
        control: `<input class="form-input" type="password" id="dms-token" required autocomplete="new-password" />`,
      })}
    </div>
    <div id="dms-form-error-host"></div>
    <div class="settings-form-actions">
      <button type="submit" class="btn btn--primary">${t('settings.dmsAddBtn')}</button>
    </div>
  `);

  const providerSelect = form.querySelector<HTMLSelectElement>('#dms-provider')!;
  const orgGroup = form.querySelector<HTMLElement>('#dms-org-group')!;
  const orgInput = form.querySelector<HTMLInputElement>('#dms-org-id')!;
  providerSelect.addEventListener('change', () => {
    const isPapra = providerSelect.value === 'papra';
    orgGroup.hidden = !isPapra;
    orgInput.required = isPapra;
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const errorHost = form.querySelector<HTMLElement>('#dms-form-error-host')!;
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
      orgGroup.hidden = true;
      orgInput.required = false;
      showToast(t('settings.dmsConnected'), 'success');
      await reloadAfterSave(() => loadDmsAccounts(container));
    } catch (err) {
      // Leeres Pflichtfeld, Adresse ohne Schema, Adresse schon verbunden: der
      // Server nennt den Fall (#1909), das Formular prueft selbst nichts.
      errorHost.replaceChildren(createInlineError(errorSentence(err)));
    }
  });

  return form;
}

function renderAccount(listEl: HTMLElement, account: DmsAccount, reload: () => Promise<void>) {
  const actions = document.createElement('div');
  actions.className = 'dms-account-meta';

  const testBtn = document.createElement('button');
  testBtn.type = 'button';
  testBtn.className = 'btn btn--secondary btn--sm';
  testBtn.textContent = t('settings.dmsTestBtn');
  testBtn.addEventListener('click', async () => {
    testBtn.disabled = true;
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
      testBtn.disabled = false;
    }
  });
  actions.appendChild(testBtn);

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn btn--danger btn--sm';
  delBtn.textContent = t('settings.dmsRemove');
  delBtn.addEventListener('click', async () => {
    if (!await confirmModal(t('settings.dmsRemoveConfirm'),
      { danger: true, detail: t('settings.dmsRemoveConfirmDetail') })) return;
    try {
      await api.delete(`/documents/dms/accounts/${account.id}`);
      await reload();
      refocusAfterRender();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  });
  actions.appendChild(delBtn);

  const card = createStatusSummary({
    title: account.name,
    status: account.base_url,
    details: [t('settings.dmsDescription')],
    tone: 'neutral',
    action: actions,
  });
  card.className += ' dms-account-item';
  card.dataset.id = account.id;

  listEl.appendChild(card);
}

function renderPage(container: HTMLElement) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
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

  listEl.replaceChildren();
  if (!accounts.length) {
    const empty = document.createElement('p');
    empty.className = 'dms-account-empty form-hint';
    empty.textContent = t('settings.dmsNone');
    listEl.appendChild(empty);
  } else {
    for (const account of accounts) {
      renderAccount(listEl, account, reload);
    }
  }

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

  window.lucide?.createIcons({ el: container });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams = {}) {
  renderPage(container);
  await loadDmsAccounts(container);
  window.lucide?.createIcons({ el: container });
}
