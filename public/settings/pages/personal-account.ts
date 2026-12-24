/**
 * Module: settings sheet "account" (/settings/personal/account)
 * Purpose: loads the state of the own account and draws the sheet from its parts in
 *          ./personal-account/: profile, password, two-factor, oidc, sessions. The cards for
 *          passkeys, devices and the history of sign-in changes are shared settings parts.
 * Dependencies: lit-html, /api.js, /settings/passkeys.ts, /settings/sign-in-changes.ts,
 *          /settings/signed-in-devices.ts, /shell/navigation.ts.
 */
import { html, nothing } from 'lit-html';
import { api, auth } from '/api.js';
import { t } from '/i18n.js';
import { renderPasskeyCard } from '/settings/passkeys.ts';
import { renderSignInChanges, signInChangesCard } from '/settings/sign-in-changes.ts';
import { bindSignedInDevices, signedInDevicesCardHtml } from '/settings/signed-in-devices.ts';
import { clearSession, navigate } from '/shell/navigation.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { SettingsRenderParams, SettingsUser } from '/settings/registry.ts';
import { bindOidc, consumeOidcNotice, oidcCard, type OidcState } from './personal-account/oidc.ts';
import { bindPassword, passwordCard } from './personal-account/password.ts';
import { bindProfile, profileCard } from './personal-account/profile.ts';
import { bindOtherSessions, otherSessionsCard } from './personal-account/sessions.ts';
import { bindTwoFactor, twoFactorCard, type TwoFactorState } from './personal-account/two-factor.ts';
import { SETTINGS_ACCESS_NOTICE_KEY as SETTINGS_NOTICE_KEY } from '/utils/session-one-time-marks.ts';

// Einmaliger Zugriffs-Hinweis: wurde ein Mitglied von einem unzulässigen Blatt
// hierher umgeleitet, hinterlässt der Controller eine Notiz, die wir genau
// einmal konsumieren und als barrierefreien Banner anzeigen.
function consumeAccessNotice() {
  let notice = null;
  try {
    notice = sessionStorage.getItem(SETTINGS_NOTICE_KEY);
    if (notice) sessionStorage.removeItem(SETTINGS_NOTICE_KEY);
  } catch {
    return null;
  }
  return notice === 'accessRedirected' ? t('settings.accessRedirected') : null;
}

function renderPage(container: HTMLElement, user: SettingsUser, refreshFailed: boolean, accessNotice: string | null, oidcState: OidcState | null, oidcNotice: ReturnType<typeof consumeOidcNotice>, twoFactorState: TwoFactorState | null, gravatarAvailable = false) {
  draw(container, html`
    ${accessNotice ? html`
      <div class="settings-banner settings-banner--info" role="status">${accessNotice}</div>
    ` : nothing}

    ${refreshFailed ? html`
      <div class="settings-card">
        <p class="form-error" role="alert">${t('settings.loadError')}</p>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--secondary" id="account-retry">${t('settings.retry')}</button>
        </div>
      </div>
    ` : nothing}

    <section class="settings-section">
      ${/* "Mein Konto" unter dem Blatt "Konto" benennt keine Ebene, es
            wiederholt sie (Keine-sichtbare-Titelwiederholung-Regel, DESIGN.md;
            Critique 2026-10-16: drei Ueberschriften vor dem ersten Feld). Die
            Ueberschrift bleibt fuer die Gliederung, unsichtbar. */ ''}
      <h2 class="settings-section__title sr-only">${t('settings.sectionAccount')}</h2>

      ${profileCard(user, gravatarAvailable)}

      ${passwordCard(user)}

      <div id="passkeys-card"></div>

      ${twoFactorCard(twoFactorState)}

      ${signInChangesCard()}

      ${oidcCard(oidcState, oidcNotice)}

      ${/* Ein Ausgaben-Gast bekommt kein Geraet (mayHaveDevice, server/auth.js). */ ''}
      ${user?.access_scope === 'split_guest' ? nothing : foreign(signedInDevicesCardHtml())}

      ${otherSessionsCard()}
    </section>

    <section class="settings-section">
      <button class="btn btn--danger-outline settings-logout-btn" id="logout-btn">${t('settings.logout')}</button>
    </section>
  `);
}

function bindLogout(container: HTMLElement) {
  container.querySelector('#logout-btn')?.addEventListener('click', async () => {
    try {
      await auth.logout();
    } finally {
      clearSession();
      void navigate('/login');
    }
  });
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  let currentUser: SettingsUser = user || {};
  let refreshFailed = false;
  // Ohne frische Antwort kein Gravatar-Knopf: ob der Betreiber ihn
  // eingeschaltet hat, weiss nur der Server.
  let gravatarAvailable = false;
  // Der Dienst, den Hinweis und Fehlersaetze nennen: der Hostname, den der
  // Server aus der Basis-URL des Betreibers ableitet. Nie ein fester Name.
  let gravatarHost = '';

  try {
    const response = await auth.me();
    if (response?.user && user) Object.assign(user, response.user);
    else if (response?.user) currentUser = response.user;
    gravatarAvailable = response?.gravatarAvailable === true;
    gravatarHost = gravatarAvailable && typeof response?.gravatarHost === 'string' ? response.gravatarHost : '';
  } catch {
    refreshFailed = true;
  }

  const accessNotice = consumeAccessNotice();
  const oidcNotice   = consumeOidcNotice();

  // Ein Ausfall dieser Abfrage darf die Kontoseite nicht kosten: ohne Stand
  // bleibt die Karte weg, alles andere bleibt bedienbar.
  let oidcState: OidcState | null = null;
  try {
    oidcState = await api.get('/auth/oidc/link');
  } catch {
    oidcState = null;
  }

  // Dasselbe fuer den zweiten Faktor (#672).
  let twoFactorState: TwoFactorState | null = null;
  try {
    twoFactorState = (await auth.getTwoFactor())?.data ?? null;
  } catch {
    twoFactorState = null;
  }

  try {
    renderPage(container, currentUser, refreshFailed, accessNotice, oidcState, oidcNotice, twoFactorState, gravatarAvailable);
    bindOidc(container);
    bindProfile(container, currentUser, { gravatarHost });
    bindPassword(container);
    bindOtherSessions(container);
    bindLogout(container);
    bindTwoFactor(container, () => render(container, { user: currentUser }), () => renderSignInChanges(container.querySelector<HTMLElement>('#sign-in-changes')));
    bindSignedInDevices(container);
    container.querySelector('#account-retry')?.addEventListener('click', () => {
      render(container, { user: currentUser });
    });
    const history = container.querySelector<HTMLElement>('#sign-in-changes');
    await Promise.all([
      renderPasskeyCard(container.querySelector<HTMLElement>('#passkeys-card')!, () => renderSignInChanges(history)),
      renderSignInChanges(history),
    ]);
  } catch (error) {
    container.replaceChildren();
    throw error;
  }
}
