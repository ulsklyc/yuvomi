/**
 * Module: account sheet, single sign-on card
 * Purpose: linking and unlinking the own account with the single sign-on provider, and the
 *          outcome the provider's redirect leaves in the address.
 * Dependencies: lit-html, /api.js, /utils/lit-draw.ts, ./common.ts.
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { clearError, showError } from './common.ts';

type SettingsNotice = { kind: string; text: string };
export type OidcState = { enabled?: boolean; linked?: boolean; provider?: string | null; can_unlink?: boolean };

/**
 * Karte für die Verknüpfung mit dem Single-Sign-on-Konto (#832).
 *
 * Ohne sie bekam ein Nutzer, dessen IdP-Kontoname zufällig einem bestehenden
 * Yuvomi-Konto entspricht, bei der ersten SSO-Anmeldung ein zweites Konto -
 * gleicher Name, angehängte Ziffer, leere Daten. Zusammengeführt wird hier,
 * angemeldet: erst die Sitzung und dann der Provider belegen, dass beide Konten
 * derselben Person gehören.
 *
 * Ausgeblendet, solange kein OIDC konfiguriert ist - eine Karte, die von einer
 * Anmeldeart spricht, die es hier nicht gibt, erklärt nichts.
 */
export function oidcCard(state: OidcState | null, notice: SettingsNotice | null): Markup {
  if (!state?.enabled) return nothing;

  return html`
    <div class="settings-card">
      <h3 class="settings-card__title">${t('settings.oidcLinkTitle')}</h3>
      ${notice ? html`<p class="${notice.kind === 'error' ? 'form-error' : 'form-hint'}" role="${notice.kind === 'error' ? 'alert' : 'status'}">${notice.text}</p>` : nothing}
      ${state.linked ? html`
        <p class="form-hint">${state.provider
          ? t('settings.oidcLinkedWithProvider', { provider: state.provider })
          : t('settings.oidcLinked')}</p>
        ${state.can_unlink
          ? html`<button type="button" class="btn btn--danger-outline" id="oidc-unlink">${t('settings.oidcUnlink')}</button>`
          : html`<p class="form-hint">${t('settings.oidcUnlinkNeedsPassword')}</p>`}
      ` : html`
        <p class="form-hint">${t('settings.oidcLinkHint')}</p>
        <button type="button" class="btn btn--secondary" id="oidc-link">${t('settings.oidcLink')}</button>
      `}
      <div id="oidc-error" class="form-error" role="alert" hidden></div>
    </div>
  `;
}

/**
 * Rückmeldung des Verknüpfungs-Laufs. Der Provider schickt den Browser zurück
 * auf diese Seite, nicht in einen fetch - der Ausgang steht deshalb in der
 * Adresszeile und wird beim Lesen entfernt, damit ein Neuladen ihn nicht
 * wiederholt.
 */
export function consumeOidcNotice(): SettingsNotice | null {
  const params = new URLSearchParams(location.search);
  const ok     = params.get('oidc_linked');
  const err    = params.get('oidc_link_error');
  if (!ok && !err) return null;

  params.delete('oidc_linked');
  params.delete('oidc_link_error');
  const query = params.toString();
  history.replaceState(null, '', location.pathname + (query ? `?${query}` : ''));

  if (ok) return { kind: 'ok', text: t('settings.oidcLinkSuccess') };
  const known = ['already_linked', 'sub_taken'].includes(err!);
  return {
    kind: 'error',
    text: known ? t(`settings.oidcLinkError_${err}`) : t('settings.oidcLinkErrorGeneric'),
  };
}

/**
 * Verknüpfen und Lösen (#832).
 *
 * Der Start ist ein POST und keine Verlinkung: als GET genügte ein
 * untergeschobener Link, um das Konto eines Angreifers an die fremde Sitzung zu
 * heften. Die Antwort trägt die Adresse des Providers, dorthin geht der Browser
 * danach selbst.
 */
export function bindOidc(container: HTMLElement) {
  const error = container.querySelector<HTMLElement>('#oidc-error');

  container.querySelector('#oidc-link')?.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    clearError(error);
    button.disabled = true;
    try {
      const { url } = await api.post('/auth/oidc/link/start', {});
      if (url) location.href = url;
      else throw new Error('missing url');
    } catch (err) {
      button.disabled = false;
      showError(error, errorSentence(err, 'settings.oidcLinkErrorGeneric'));
    }
  });

  container.querySelector('#oidc-unlink')?.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    clearError(error);
    button.disabled = true;
    try {
      await api.delete('/auth/oidc/link');
      location.reload();
    } catch (err) {
      button.disabled = false;
      showError(error, errorSentence(err, 'settings.oidcLinkErrorGeneric'));
    }
  });
}
