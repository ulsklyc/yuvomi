/**
 * Module: Settings, administration: AI apps
 * Purpose: a section of /settings/admin/api with its own loading, so that an error here leaves the
 *          tokens alone: the household switch and why it cannot work, ending all connections, and
 *          the apps registered by hand.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/ai-apps.ts
 *
 * THE SECRET OF A NEW APP STANDS IN THE ANSWER AND NOWHERE ELSE. It lives in the drawn field until
 * the sheet is left; nothing stores or logs it. A second request would register a second app, so
 * nothing here repeats one by itself.
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { beginModalOpen, confirmModal } from '/components/modal/index.ts';
import { appRowTemplate, copyFieldTemplate, focusAfterRow, refreshAiAppsVisible, wireCopyFields } from '/settings/ai-apps.ts';
import { createRetryState, settingRowTemplate, settingSwitchRowTemplate } from '/settings/components.ts';
import { savePreferences } from '/settings/preferences-cache.ts';
import { dateText } from '/utils/date-format.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { showToast } from '/utils/toast-show.ts';

type Status = { enabled: boolean; blocked_reason: string | null; active_connections: number };
type Client = {
  id: number; client_id: string; name: string; redirect_uris: string[]; auth_method: string; created_at: string; revoked_at: string | null;
};
/** 'off': behind the switch, the server has no list. 'failed': there is one, but it could not be read. */
type ClientList = Client[] | 'off' | 'failed';
type Created = { id: number; client_id: string; client_secret: string | null };

const BLOCKED: Record<string, string> = {
  base_url_missing: 'settings.aiApps.blockedMissing',
  base_url_not_https: 'settings.aiApps.blockedHttp',
  base_url_not_origin: 'settings.aiApps.blockedOrigin',
};
const MAX_REDIRECTS = 10;

const works = (status: Status) => status.enabled && !status.blocked_reason;

const statusLine = (status: Status): string => (status.active_connections
  ? t(works(status) ? 'settings.aiApps.active' : 'settings.aiApps.waiting', { count: status.active_connections })
  : '');

const household = (status: Status): Markup => html`
  <section class="settings-section">
    <h2 class="settings-section__title">${t('settings.aiApps.title')}</h2>
    ${status.blocked_reason
      ? html`<p class="settings-banner settings-banner--error" id="ai-apps-blocked">${t(BLOCKED[status.blocked_reason])}</p>` : nothing}
    <div class="row-carrier settings-group">
      ${settingSwitchRowTemplate({
        label: t('settings.aiApps.switchLabel'),
        checked: status.enabled,
        description: t('settings.aiApps.switchHint'),
        descriptionId: 'ai-apps-switch-hint',
        extra: html`<p class="settings-setting-row__description" id="ai-apps-count" role="status">${statusLine(status)}</p>`,
        attrs: { id: 'ai-apps-switch', 'aria-describedby': 'ai-apps-switch-hint ai-apps-count' },
      })}
      ${settingRowTemplate({
        label: t('settings.aiApps.whoLabel'), description: t('settings.aiApps.whoHint'),
        control: html`<a class="btn btn--secondary" href="/settings/admin/permissions" id="ai-apps-permissions-link">${t('settings.pagePermissions')}</a>`,
      })}
      ${settingRowTemplate({
        label: t('settings.aiApps.endAll'), labelId: 'ai-apps-end-all-label', description: t('settings.aiApps.endAllHint'),
        control: html`<button type="button" class="btn btn--danger-outline" id="ai-apps-end-all" aria-describedby="ai-apps-end-all-label">${t('settings.disconnect')}</button>`,
      })}
    </div>
    <p class="form-hint settings-group__footer">${t('settings.aiApps.minimumAge')}</p>
    <p class="form-hint settings-group__footer">${t('settings.aiApps.restoreHint')}</p>
  </section>`;

const clientRow = (client: Client) => appRowTemplate({
  id: client.id,
  app: { name: client.name, host: `${t('settings.aiApps.clientId')}: ${client.client_id}` },
  facts: [
    client.redirect_uris.join(' · '),
    [
      t('settings.aiApps.clientSince', { date: dateText(new Date(client.created_at)) }),
      client.revoked_at ? t('settings.aiApps.clientRevokedAt', { date: dateText(new Date(client.revoked_at)) }) : null,
    ].filter(Boolean).join(' · '),
  ],
  action: client.revoked_at ? nothing : foreign(rowActionHtml({
    icon: 'ban', label: t('settings.aiApps.clientRevokeNamed', { app: client.name }), attrs: { 'data-ai-revoke': client.id },
  })),
});

const clientLists = (clients: Client[]): Markup => {
  const active = clients.filter((client) => !client.revoked_at);
  const revoked = clients.filter((client) => client.revoked_at);
  return html`
    <ul class="settings-members row-divided" id="ai-apps-clients-list">${active.length
      ? active.map(clientRow) : html`<li class="form-hint">${t('settings.aiApps.clientsEmpty')}</li>`}</ul>
    ${revoked.length ? html`
      <h4 class="settings-card__title">${t('settings.aiApps.clientsRevoked')}</h4>
      <ul class="settings-members row-divided" id="ai-apps-clients-revoked">${revoked.map(clientRow)}</ul>` : nothing}`;
};

const createdOutput = (created: Created): Markup => html`
  <div class="settings-token-output settings-form" id="ai-apps-created" data-client="${created.id}">
    <p class="form-hint" id="ai-apps-created-hint">${t('settings.aiApps.clientCreated')}</p>
    <div class="form-field">
      <label class="form-label" for="ai-apps-client-id">${t('settings.aiApps.clientId')}</label>
      ${copyFieldTemplate({ id: 'ai-apps-client-id', value: created.client_id, copyLabel: t('settings.aiApps.clientIdCopy'), hintId: 'ai-apps-created-hint' })}
    </div>
    ${created.client_secret ? html`
      <div class="form-field"><label class="form-label" for="ai-apps-client-secret">${t('settings.aiApps.clientAuth')}</label>
      ${copyFieldTemplate({
        id: 'ai-apps-client-secret', value: created.client_secret, copyLabel: t('settings.aiApps.clientSecretCopy'), hintId: 'ai-apps-client-secret-hint',
      })}
      <p class="form-hint" id="ai-apps-client-secret-hint">${t('settings.aiApps.clientSecretHint')}</p></div>` : nothing}
  </div>`;

const clientsCard = (clients: ClientList, retry: () => Promise<void>): Markup => html`
  <div class="settings-card">
    <h3 class="settings-card__title" id="ai-apps-clients-title">${t('settings.aiApps.clientsTitle')}</h3>
    <p class="settings-card-description">${t(clients === 'off' ? 'settings.aiApps.clientsOff' : 'settings.aiApps.clientsHint')}</p>
    ${clients === 'failed' ? createRetryState({ message: t('settings.loadError'), onRetry: retry }) : nothing}
    ${Array.isArray(clients) ? html`
      <div id="ai-apps-clients">${clientLists(clients)}</div>
      <form id="ai-apps-client-form" class="settings-form" autocomplete="off" novalidate>
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('settings.aiApps.clientName'), labelFor: 'ai-apps-client-name', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="text" id="ai-apps-client-name" maxlength="120" required>`,
          })}
          ${settingRowTemplate({
            label: t('settings.aiApps.clientRedirects'), labelFor: 'ai-apps-client-redirects', labelExtra: foreign(REQUIRED_MARK),
            description: t('settings.aiApps.clientRedirectsHint'), descriptionId: 'ai-apps-client-redirects-hint', field: true, stacked: true,
            control: html`<textarea class="form-input" id="ai-apps-client-redirects" rows="2" required inputmode="url" spellcheck="false" autocapitalize="off" aria-describedby="ai-apps-client-redirects-hint"></textarea>`,
          })}
          ${settingRowTemplate({
            label: t('settings.aiApps.clientAuth'), labelFor: 'ai-apps-client-auth',
            // The name of the method does not fit beside the label on a phone.
            stacked: true,
            control: html`<select class="form-input" id="ai-apps-client-auth">
              <option value="client_secret_post" selected>${t('settings.aiApps.clientAuthPost')}</option>
              <option value="client_secret_basic">${t('settings.aiApps.clientAuthBasic')}</option>
              <option value="none">${t('settings.aiApps.clientAuthNone')}</option>
            </select>`,
          })}
        </div>
        <div id="ai-apps-client-output"></div>
        <div id="ai-apps-client-error" class="form-error" role="alert" hidden></div>
        <div class="settings-form-actions">
          <button type="submit" class="btn btn--primary">${t('settings.aiApps.clientAdd')}</button>
        </div>
      </form>` : nothing}
  </div>`;

const readStatus = async (): Promise<Status> => (await api.get('/oauth/status')).data;
const readClients = async (status: Status): Promise<ClientList> => {
  if (!works(status)) return 'off';
  try {
    return (await api.get('/oauth/clients')).data;
  } catch {
    return 'failed';
  }
};

/** Wires the card; the answer draws a newly read list and leaves the form and a shown secret alone. */
function wireClients(host: HTMLElement, list: Client[], refreshCount: () => Promise<void>, reload: () => Promise<void>): (next: Client[]) => void {
  let clients = list;
  const form = host.querySelector<HTMLFormElement>('#ai-apps-client-form')!;
  const listHost = host.querySelector<HTMLElement>('#ai-apps-clients')!;
  const output = host.querySelector<HTMLElement>('#ai-apps-client-output')!;
  const errorEl = host.querySelector<HTMLElement>('#ai-apps-client-error')!;
  const name = host.querySelector<HTMLInputElement>('#ai-apps-client-name')!;
  const redirects = host.querySelector<HTMLTextAreaElement>('#ai-apps-client-redirects')!;
  const auth = host.querySelector<HTMLSelectElement>('#ai-apps-client-auth')!;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    if (submit.disabled) return;
    errorEl.hidden = true;
    if (reportFieldErrors(constraintErrors(form))) return;
    const lines = redirects.value.split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length || lines.length > MAX_REDIRECTS) {
      reportFieldError(redirects, t('settings.aiApps.clientRedirectsInvalid'));
      return;
    }
    submit.disabled = true;
    const body = { name: name.value.trim(), redirect_uris: lines, auth_method: auth.value };
    try {
      const { data: created } = await api.post('/oauth/clients', body) as { data: Created };
      if (!form.isConnected) return;
      // Only now: a request that failed leaves the secret of the app before it standing.
      clients.unshift({ ...body, id: created.id, client_id: created.client_id, created_at: new Date().toISOString(), revoked_at: null });
      draw(listHost, clientLists(clients));
      form.reset();
      draw(output, createdOutput(created));
      host.querySelector<HTMLInputElement>('#ai-apps-client-id')?.focus();
    } catch (err) {
      if ((err as { data?: { reason?: string } } | null)?.data?.reason === 'ai_client_redirect_uri_invalid') {
        reportFieldError(redirects, t('settings.aiApps.clientRedirectsInvalid'));
      } else {
        errorEl.textContent = errorSentence(err);
        errorEl.hidden = false;
      }
    } finally {
      submit.disabled = false;
    }
  });

  listHost.addEventListener('click', async (event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-ai-revoke]');
    const client = clients.find((entry) => entry.id === Number(button?.dataset.aiRevoke));
    if (!button || !client || button.disabled) return;
    const confirmed = await confirmModal(t('settings.aiApps.clientRevokeTitle', { app: client.name }), {
      danger: true, confirmLabel: t('settings.invites.revoke'), detail: t('settings.aiApps.clientRevokeDetail'),
    });
    if (!confirmed) return;
    button.disabled = true;
    try {
      await api.delete(`/oauth/clients/${client.id}`);
    } catch (err) {
      // Revoked somewhere else meanwhile: that is what was asked for. Any other 404 is the switch,
      // turned off elsewhere: nothing was revoked, and the sheet has to say how things stand.
      if ((err as { data?: { reason?: string } } | null)?.data?.reason !== 'ai_client_not_found') {
        button.disabled = false;
        showToast(errorSentence(err), 'danger');
        await reload();
        // The card went off and took the button along: its heading is the nearest place left.
        if (host.isConnected && document.activeElement === document.body && !host.querySelector(`[data-ai-revoke="${client.id}"]`)) {
          focusAfterRow(null, 0, host.querySelector<HTMLElement>('#ai-apps-clients-title'));
        }
        refocusAfterRender();
        return;
      }
    }
    const at = [...listHost.querySelectorAll('#ai-apps-clients-list .ai-app')].findIndex((row) => row.contains(button));
    client.revoked_at = new Date().toISOString();
    if (output.querySelector(`[data-client="${client.id}"]`)) output.replaceChildren();
    showToast(t('settings.aiApps.clientRevokeDone', { app: client.name }), 'success');
    void refreshCount();
    if (!listHost.isConnected) return;
    draw(listHost, clientLists(clients));
    focusAfterRow(listHost.querySelector('#ai-apps-clients-list'), at, host.querySelector<HTMLElement>('#ai-apps-clients-title'));
  });

  return (next) => {
    clients = next;
    draw(listHost, clientLists(clients));
  };
}

export async function render(container: HTMLElement) {
  let status = await readStatus();
  const first = await readClients(status);
  draw(container, html`<div id="ai-apps-household"></div><section class="settings-section" id="ai-apps-registered"></section>`);
  wireCopyFields(container, {
    'ai-apps-client-id': { toast: 'settings.aiApps.copied', label: 'settings.aiApps.clientId' },
    'ai-apps-client-secret': { toast: 'settings.aiApps.copied', label: 'settings.aiApps.clientAuth' },
  });
  const top = container.querySelector<HTMLElement>('#ai-apps-household')!;
  const registered = container.querySelector<HTMLElement>('#ai-apps-registered')!;
  /** Set while the card shows its list and form. */
  let updateList: ((next: Client[]) => void) | null = null;

  const showCount = () => { top.querySelector('#ai-apps-count')!.textContent = statusLine(status); };
  const refreshCount = async () => {
    status = await readStatus().catch(() => status);
    showCount();
  };
  const drawClients = (list: ClientList) => {
    draw(registered, clientsCard(list, retryClients));
    updateList = Array.isArray(list) ? wireClients(registered, list, refreshCount, reload) : null;
  };
  const retryClients = async () => {
    drawClients(await readClients(status));
    const again = registered.querySelector<HTMLElement>('.settings-retry-state__button');
    focusAfterRow(null, 0, again ?? registered.querySelector<HTMLElement>('#ai-apps-clients-title'));
  };
  /** Reads the state again after a refusal, so that the switch and the card say what is true. */
  const reload = async () => {
    let next: Status;
    try {
      next = await readStatus();
    } catch {
      return;
    }
    const list = await readClients(next);
    if (!container.isConnected) return;
    const same = next.enabled === status.enabled && next.blocked_reason === status.blocked_reason;
    status = next;
    if (same) showCount(); else drawHousehold();
    if (!updateList) drawClients(list);
    else if (Array.isArray(list)) updateList(list);
    // A list that could not be read again leaves the one on the sheet, and a secret beside it.
    else if (list === 'off') drawClients(list);
  };

  const drawHousehold = () => {
    draw(top, household(status));
    const input = top.querySelector<HTMLInputElement>('#ai-apps-switch')!;
    input.addEventListener('change', async () => {
      const next = input.checked;
      input.disabled = true;
      const wish = beginModalOpen();
      try {
        // How many come back counts now, not when the sheet was opened.
        if (next) status = await readStatus();
        const asks = next && !status.blocked_reason && status.active_connections > 0;
        // Left the sheet or opened another dialog meanwhile: nothing is switched on unasked.
        if (asks && (wish.aborted || !await confirmModal(t('settings.aiApps.resumeTitle'), {
          confirmLabel: t('settings.aiApps.resumeConfirm'), detail: t('settings.aiApps.resumeDetail', { count: status.active_connections }),
        }))) {
          input.checked = false;
          return;
        }
        await savePreferences({ ai_connect_enabled: next });
        status = { ...status, enabled: next };
        showCount();
        void refreshAiAppsVisible();
        // The switch is saved. A list that cannot be read is said in its card (readClients never throws).
        drawClients(await readClients(status));
      } catch (err) {
        input.checked = status.enabled;
        showToast(errorSentence(err), 'danger');
      } finally {
        input.disabled = false;
        if (input.isConnected && (!document.activeElement || document.activeElement === document.body)) input.focus({ preventScroll: true });
      }
    });

    const endAll = top.querySelector<HTMLButtonElement>('#ai-apps-end-all')!;
    endAll.addEventListener('click', async () => {
      if (endAll.disabled || !await confirmModal(t('settings.aiApps.endAllTitle'), {
        danger: true, confirmLabel: t('settings.disconnect'), detail: t('settings.aiApps.endAllDetail'),
      })) return;
      endAll.disabled = true;
      try {
        await api.delete('/oauth/connections');
        showToast(t('settings.aiApps.endAllDone'), 'success');
        await Promise.all([refreshCount(), refreshAiAppsVisible()]);
      } catch (err) {
        showToast(errorSentence(err), 'danger');
      } finally {
        endAll.disabled = false;
        if (endAll.isConnected && document.activeElement === document.body) endAll.focus({ preventScroll: true });
      }
    });
  };

  drawHousehold();
  drawClients(first);
}
