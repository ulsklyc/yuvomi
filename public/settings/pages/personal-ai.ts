/**
 * Module: Settings, account: AI apps
 * Purpose: the sheet /settings/personal/ai - the address to enter in an AI app, one's own
 *          connections, and which apps the others in the household connected.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/ai-apps.ts
 *
 * ENDING ALWAYS WORKS: with AI apps switched off the sheet shows its lists as before and says that
 * the connections are paused. Why they are paused is a matter of the server and stays with the
 * administration.
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { confirmModal } from '/components/modal/index.ts';
import { appRowTemplate, copyFieldTemplate, focusAfterRow, refreshAiAppsVisible, wireCopyFields, type AiApp } from '/settings/ai-apps.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';
import { settingRowTemplate } from '/settings/components.ts';
import { dateText, dateTimeText } from '/utils/date-format.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { showToast } from '/utils/toast-show.ts';

type OwnConnection = { id: number; app: AiApp; redirect_host: string; scopes: string[]; created_at: string; last_used_at: string | null };
type OtherConnection = { id?: number; person: { id: number; name: string }; app: AiApp };
type Connections = {
  own: OwnConnection[]; others: OtherConnection[]; may_connect: boolean; paused: boolean; mcp_url: string | null;
};

/** "Tasks: read and write": one entry per module, the higher level counts. */
function rightsOf(scopes: string[]): string {
  const levels = new Map<string, string>();
  for (const scope of scopes) {
    const [module, level] = scope.split(':');
    if (level === 'write' || !levels.has(module)) levels.set(module, level);
  }
  return [...levels].map(([module, level]) => `${t(`settings.apiTokenScopeModules.${module}`)}: ${
    t(level === 'write' ? 'aiConnect.levelWrite' : 'settings.apiTokenScopeRead')}`).join(' · ');
}

const disconnectAction = (id: number, label: string) => foreign(rowActionHtml({
  icon: 'unplug', label, attrs: { 'data-ai-disconnect': id },
}));

/** Where an app comes from: the name is its own claim, so the button and the question say this too. */
const originOf = (app: AiApp, redirectHost = ''): string => app.host
  ?? [t('settings.aiApps.registeredByHand'), redirectHost].filter(Boolean).join(' · ');

const ownRow = (connection: OwnConnection) => appRowTemplate({
  id: connection.id,
  app: connection.app,
  facts: [
    // An app registered by hand has no address of its own; where it is answered says which it is.
    connection.app.host ? '' : connection.redirect_host,
    rightsOf(connection.scopes),
    [
      t('settings.aiApps.connectedOn', { date: dateText(new Date(connection.created_at)) }),
      connection.last_used_at
        ? `${t('settings.apiTokenLastUsed')}: ${dateTimeText(new Date(connection.last_used_at))}`
        : t('settings.devicesNeverUsed'),
    ].join(' · '),
  ],
  action: disconnectAction(connection.id, `${t('settings.aiApps.disconnectNamed', { app: connection.app.name })} (${originOf(connection.app, connection.redirect_host)})`),
});

/** Only an administrator gets the id, and with it the button. */
const otherRow = (connection: OtherConnection) => appRowTemplate({
  id: connection.id ?? '',
  app: connection.app,
  facts: [connection.person.name],
  action: connection.id === undefined ? nothing : disconnectAction(connection.id,
    `${t('settings.aiApps.disconnectNamedOther', { app: connection.app.name, name: connection.person.name })} (${originOf(connection.app)})`),
});

const banner = (data: Connections): Markup => {
  const text = data.paused ? 'settings.aiApps.paused' : data.may_connect ? null : 'settings.aiApps.notAllowed';
  return text ? html`<p class="settings-banner settings-banner--info" id="ai-apps-state">${t(text)}</p>` : nothing;
};

const connectSection = (data: Connections, admin: boolean): Markup => {
  if (!data.mcp_url || !data.may_connect) return nothing;
  return html`
    <section class="settings-section">
      <h2 class="settings-section__title">${t('settings.aiApps.connectTitle')}</h2>
      <p class="settings-section__intro">${t('settings.aiApps.connectText')}</p>
      <div class="row-carrier settings-group">
        ${settingRowTemplate({
          label: t('settings.aiApps.addressLabel'), labelFor: 'ai-apps-address',
          description: t('settings.aiApps.addressHint'), descriptionId: 'ai-apps-address-hint',
          stacked: true,
          control: copyFieldTemplate({ id: 'ai-apps-address', value: data.mcp_url, copyLabel: t('common.copyAddress'), hintId: 'ai-apps-address-hint' }),
        })}
      </div>
      ${admin ? html`<p class="form-hint settings-group__footer">${t('settings.aiApps.whoHint')}
        <a href="/settings/admin/permissions" id="ai-apps-permissions-link">${t('settings.pagePermissions')}</a></p>` : nothing}
    </section>`;
};

/** The listener sits on the lists that hold a button: a click anywhere else on the sheet does nothing. */
const lists = (data: Connections, onClick: (event: Event) => void): Markup => html`
  <section class="settings-section">
    <h2 class="settings-section__title" id="ai-apps-own-title">${t('settings.aiApps.ownTitle')}</h2>
    <div class="settings-card">
      <ul class="settings-members row-divided" id="ai-apps-own" @click=${data.own.length ? onClick : nothing}>${data.own.length
        ? data.own.map(ownRow)
        : html`<li class="form-hint">${t('settings.aiApps.ownEmpty')}</li>`}</ul>
      ${data.own.length ? html`<p class="form-hint">${t('settings.aiApps.ownEnds')}</p>` : nothing}
    </div>
  </section>
  ${data.others.length ? html`
    <section class="settings-section">
      <h2 class="settings-section__title" id="ai-apps-others-title">${t('settings.aiApps.othersTitle')}</h2>
      <div class="settings-card">
        <ul class="settings-members row-divided" id="ai-apps-others" @click=${data.others.some((entry) => entry.id !== undefined) ? onClick : nothing}>${data.others.map(otherRow)}</ul>
        <p class="form-hint">${t('settings.aiApps.othersHint')}</p>
      </div>
    </section>` : nothing}`;

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  const { data } = await api.get('/oauth/connections') as { data: Connections };
  const disconnect = async (event: Event) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-ai-disconnect]');
    if (!button || button.disabled) return;
    const id = Number(button.dataset.aiDisconnect);
    const own = data.own.find((entry) => entry.id === id);
    const other = data.others.find((entry) => entry.id === id);
    const connection = own ?? other;
    if (!connection) return;
    const which = [originOf(connection.app, own?.redirect_host), other?.person.name].filter(Boolean).join(' · ');
    const confirmed = await confirmModal(t('settings.disconnectAccountConfirmTitle', { name: connection.app.name }), {
      danger: true, confirmLabel: t('settings.disconnect'), detail: `${which} - ${t('settings.aiApps.disconnectDetail')}`,
    });
    if (!confirmed) return;
    button.disabled = true;
    try {
      await api.delete(`/oauth/connections/${id}`);
    } catch (err) {
      // Ended somewhere else meanwhile: that is what was asked for.
      if ((err as { data?: { reason?: string } } | null)?.data?.reason !== 'ai_connection_not_found') {
        button.disabled = false;
        showToast(errorSentence(err), 'danger');
        return;
      }
    }
    const listId = own ? '#ai-apps-own' : '#ai-apps-others';
    const at = [...host.querySelectorAll(`${listId} .ai-app`)].findIndex((row) => row.getAttribute('data-ai-app') === String(id));
    data.own = data.own.filter((entry) => entry.id !== id);
    data.others = data.others.filter((entry) => entry.id !== id);
    showToast(t('settings.disconnectedToast', { provider: connection.app.name }), 'success');
    void refreshAiAppsVisible();
    if (!host.isConnected) return;
    draw(host, lists(data, disconnect));
    focusAfterRow(host.querySelector(listId), at, host.querySelector<HTMLElement>(own ? '#ai-apps-own-title' : '#ai-apps-others-title')
      ?? host.querySelector<HTMLElement>('#ai-apps-own-title'));
  };

  draw(container, html`${banner(data)}${connectSection(data, user?.role === 'admin')}<div id="ai-apps-lists">${lists(data, disconnect)}</div>`);
  const host = container.querySelector<HTMLElement>('#ai-apps-lists')!;
  if (container.querySelector('#ai-apps-address')) {
    wireCopyFields(container, { 'ai-apps-address': { toast: 'common.addressCopied', label: 'settings.aiApps.addressLabel' } });
  }
}
