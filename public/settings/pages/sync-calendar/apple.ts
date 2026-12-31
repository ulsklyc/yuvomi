/**
 * Module: the Apple card of the calendar synchronisation sheet (phase 4, R2)
 * Purpose: the older way to an iCloud calendar; new accounts are led to CalDAV.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { elementsOf, foreign, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { confirmModal } from '/components/modal/index.ts';
import { constraintErrors, reportFieldErrors } from '/components/form-feedback.ts';
import { createInlineError, settingRowTemplate } from '/settings/components.ts';
import { errorSentence, errorSentenceWithDetail } from '/utils/friendly-error.ts';
import {
  askDeleteMirrored, connectErrorSentence, hintLine, isAdmin, mirroredCleanup, providerCard, providerConnectionStatus,
  redrawSheet, statusLine, syncButton, type User,
} from './common.ts';

type AppleStatus = {
  configured?: boolean;
  connected?: boolean;
  lastSync?: string | null;
  lastError?: string | null;
  mirroredEvents?: number;
  /** Events iCloud did not delete although someone took them out; they stay connected. */
  refusedRemovals?: number;
};

export const APPLE_PROVIDER_ID = 'sync-provider-apple';

async function sync() {
  try {
    await api.post('/calendar/apple/sync', {});
    showToast(t('settings.syncSuccess', { provider: 'Apple Calendar' }), 'success');
  } catch (err) {
    showToast(errorSentenceWithDetail(err, 'settings.connectionFailedDetail'), 'danger');
  }
}

export function appleProvider(status: AppleStatus | null | undefined, user: User): HTMLElement {
  const admin = isAdmin(user);

  const disconnect = async () => {
    if (!await confirmModal(t('settings.appleDisconnectConfirm'),
      { danger: true, detail: t('settings.appleDisconnectConfirmDetail') })) return;
    const deleteEvents = await askDeleteMirrored(status?.mirroredEvents);
    try {
      await api.delete(`/calendar/apple/disconnect?deleteEvents=${deleteEvents ? 'true' : 'false'}`);
      showToast(t('settings.disconnectedToast', { provider: 'Apple Calendar' }), 'default');
      void redrawSheet();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  };

  const connection = (): Markup => {
    if (status?.configured) {
      return html`<div class="settings-sync-actions">${syncButton(sync)}${status.connected && admin
        ? html`<button type="button" class="btn btn--danger-outline" @click=${disconnect}>${t('settings.disconnect')}</button>`
        : nothing}</div>`;
    }
    return admin ? html`${appleConnectForm()}` : hintLine(t('settings.appleOnlyAdmin'));
  };

  const cleanup = !status?.connected && admin
    ? mirroredCleanup({ count: status?.mirroredEvents || 0, endpoint: '/calendar/apple/mirrored-events' })
    : nothing;

  return providerCard({
    id: APPLE_PROVIDER_ID,
    name: t('settings.appleCalendar'),
    legacy: true,
  }, html`${statusLine(providerConnectionStatus(status), status?.lastError)}${admin && status?.refusedRemovals
    ? createInlineError(t('settings.appleRemovalRefused', { count: status.refusedRemovals }))
    : nothing}<p class="form-hint settings-legacy-hint">${t('settings.appleLegacyHint')}</p
    >${connection()}${cleanup}`);
}

function appleConnectForm(): HTMLElement {
  const connect = async (event: Event) => {
    event.preventDefault();
    if (reportFieldErrors(constraintErrors(form))) return;
    const field = <T extends HTMLElement>(id: string) => form.querySelector<T>(`#${id}`)!;
    const errorEl = field('apple-connect-error');
    errorEl.hidden = true;
    const url = field<HTMLInputElement>('apple-caldav-url').value.trim();
    const username = field<HTMLInputElement>('apple-username').value.trim();
    const password = field<HTMLInputElement>('apple-password').value;
    const btn = field<HTMLButtonElement>('apple-connect-btn');

    btn.disabled = true;
    btn.textContent = t('settings.appleConnecting');
    try {
      await api.post('/calendar/apple/connect', { url, username, password });
      showToast(t('settings.appleConnectedToast'), 'success');
      void redrawSheet();
    } catch (err) {
      errorEl.textContent = connectErrorSentence(err);
      errorEl.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = t('settings.appleConnectBtn');
    }
  };

  // KEINE BROWSER-BLASEN (Critique R21): die Regeln des Markups melden sich
  // am Feld (constraintErrors, components/form-feedback.ts).
  // EIN FORMULAR-DIALEKT (R19, Einstellungen B7): die drei Felder als Zeilen
  // der Gruppe, der Passwort-Hinweis unter seiner Zeile.
  const [form] = elementsOf(html`<form class="settings-form settings-form--compact" novalidate @submit=${connect}>
    <div class="row-carrier settings-group">
      ${settingRowTemplate({
        label: t('settings.caldavUrlLabel'), labelFor: 'apple-caldav-url', labelExtra: foreign(REQUIRED_MARK),
        control: html`<input class="form-input" type="url" id="apple-caldav-url" placeholder="${t('settings.caldavUrlPlaceholder')}" required>`,
      })}
      ${settingRowTemplate({
        label: t('settings.appleIdLabel'), labelFor: 'apple-username', labelExtra: foreign(REQUIRED_MARK),
        control: html`<input class="form-input" type="email" id="apple-username" autocomplete="off" maxlength="254" required>`,
      })}
      ${settingRowTemplate({
        label: t('settings.applePasswordLabel'), labelFor: 'apple-password', labelExtra: foreign(REQUIRED_MARK),
        description: t('settings.applePasswordHint'), descriptionId: 'apple-password-hint',
        control: html`<input class="form-input" type="password" id="apple-password" maxlength="4096" autocomplete="new-password" aria-describedby="apple-password-hint" required>`,
      })}
    </div>
    <div id="apple-connect-error" class="form-error" role="alert" hidden></div>
    <div class="settings-form-actions">
      <button type="submit" class="btn btn--primary" id="apple-connect-btn">${t('settings.appleConnectBtn')}</button>
    </div>
  </form>`) as HTMLFormElement[];
  return form;
}
