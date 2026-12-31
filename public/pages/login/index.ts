/**
 * Modul: Login-Seite
 * Zweck: Anmeldeformular mit Username/Passwort, Fehlerbehandlung, Session-Start
 * Abhängigkeiten: /api.js, /utils/passkeys.ts, /i18n.js, /utils/lit-draw.ts, /utils/auth-ui.ts,
 *                 /shell/navigation.ts, /utils/account-storage.ts, /utils/connect-return.ts
 *
 * Gezeichnet mit lit-html (docs/frontend-templates.md). Kopf und Fehlerfeld
 * kommen als Templates aus utils/auth-ui.ts; das Pfeil-Symbol des
 * Feststelltasten-Hinweises zeichnet `draw()` mit.
 */

import { html, nothing } from 'lit-html';
import { api, auth } from '/api.js';
import { usePasskey, passkeyErrorText, passkeysSupported } from '/utils/passkeys.ts';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { authHero, authError, wirePasswordToggle, showAuthError } from '/utils/auth-ui.ts';
import { navigate } from '/shell/navigation.ts';
import { dropDeviceChoices } from '/utils/account-storage.ts';
import { connectIdOfSignIn, pathAfterSignIn, signInPath, ssoStartPath } from '/utils/connect-return.ts';
import { safeUrl } from '/utils/safe-url.ts';

/** Was `/auth/oidc/config` über die Anmeldewege sagt. */
interface OidcConfig {
  enabled?: boolean;
  provider?: string;
  password_login_enabled?: boolean;
  guest_password_login_enabled?: boolean;
}

/** Was `/version` für die Anmeldeseite mitbringt. */
interface VersionInfo {
  app_name?: string;
  version?: string;
  password_reset_enabled?: boolean;
}

/** Die Absage einer Anmeldung (ApiError aus /api.js): Status und Grund. */
type LoginFailure = { status?: number; data?: { reason?: string } } | null | undefined;

const VERSION_URL = '/api/v1/version';
const DEFAULT_APP_NAME = 'Yuvomi';
const APP_NAME_STORAGE_KEY = 'yuvomi-app-name';

function getStoredAppName() {
  return localStorage.getItem(APP_NAME_STORAGE_KEY) || DEFAULT_APP_NAME;
}

function setAppBranding(appName: unknown) {
  const name = String(appName || '').trim() || DEFAULT_APP_NAME;
  document.title = name;
  const titleEl = document.querySelector('.auth-hero__title');
  if (titleEl) titleEl.textContent = name;
}

/** Rendert die Login-Seite in den gegebenen Container. */
export async function render(container: HTMLElement): Promise<void> {
  dropDeviceChoices();
  const storedAppName = getStoredAppName();
  // Die Verbindungsanfrage, fuer die sich jemand anmeldet (#4166). Sie bleibt in
  // der Adresse stehen, damit Neuladen und Neuzeichnen sie nicht verlieren.
  const connectId = connectIdOfSignIn(location.search);

  // SSO-Kapabilität VOR dem ersten Paint ermitteln, damit der SSO-Block nicht
  // nachträglich einspringt und das zentrierte Formular verschiebt (Layout-Shift).
  // Gebändigt per Timeout, sodass ein langsamer/nicht erreichbarer Server das
  // Passwort-Login nie blockiert – dann wird ohne SSO gerendert.
  const oidc = await fetchOidcConfig();
  const ssoEnabled = oidc?.enabled === true;
  // Steht Home Assistant hinter dem SSO-Ablauf, sagt der Knopf das auch.
  const ssoLabel = oidc?.provider === 'homeassistant' ? t('login.loginWithHomeAssistant') : t('login.loginWithSso');
  // SSO als einziger Weg hinein (#847). Bewusst an `ssoEnabled` gekoppelt: eine
  // Anmeldeseite ganz ohne Weg hinein waere schlimmer als eine mit einem zu
  // viel. Der Server haelt dieselbe Regel, hier ist sie nur die Anzeige davon -
  // faellt der Aufruf aus (`oidc === null`), bleibt es beim Formular.
  const passwordLoginEnabled = !(ssoEnabled && oidc?.password_login_enabled === false);
  // Der zweite Weg hinein gilt AUSSCHLIESSLICH den Gaesten aus den geteilten
  // Ausgaben (#847). Ein Haushalt ohne einen einzigen solchen Gast sah ihn
  // trotzdem und las ihn als Loch im Riegel, den er gerade zugemacht hatte
  // (#962). Die Frage stellt der Server, weil nur er sie beantworten kann - und
  // er beantwortet sie mit einem Bit, nicht mit einer Gaesteliste.
  const guestPasswordLoginEnabled = oidc?.guest_password_login_enabled === true;

  draw(container, html`
    <main class="auth-page" id="main-content">
      ${authHero({ appName: storedAppName, tagline: t('login.tagline') })}
      <div class="auth-card card card--padded">
        ${!passwordLoginEnabled ? html`
        <div class="auth-form" id="sso-only-block">
          <p class="auth-form__sso-only">${t('login.ssoOnlyHint')}</p>
          <a href=${safeUrl(ssoStartPath(connectId))} class="btn btn--primary auth-form__submit">${ssoLabel}</a>
          ${guestPasswordLoginEnabled ? html`
          <p class="auth-form__forgot">
            <button type="button" class="auth-linkish" id="show-password-form">${t('login.guestPasswordLogin')}</button>
          </p>
          ` : nothing}
        </div>
        ` : nothing}
        <form class="auth-form" id="auth-form" novalidate ?hidden=${!passwordLoginEnabled}>
          <div class="form-group">
            <label class="label" for="username">${t('login.usernameLabel')}</label>
            <input
              class="input"
              type="text"
              id="username"
              name="username"
              autocomplete="username"
              autocapitalize="none"
              autocorrect="off"
              required
            />
          </div>

          <div class="form-group">
            <label class="label" for="password">${t('login.passwordLabel')}</label>
            <input
              class="input"
              type="password"
              id="password"
              name="password"
              autocomplete="current-password"
              required
            />
            <p class="auth-capslock" id="auth-capslock" role="status" hidden>
              <i data-lucide="arrow-up" aria-hidden="true"></i>
              <span>${t('login.capsLockWarning')}</span>
            </p>
          </div>

          ${authError('form-error')}

          <button type="submit" class="btn btn--primary auth-form__submit" id="auth-btn">
            <span class="auth-btn__label">${t('login.loginButton')}</span>
          </button>
          ${ssoEnabled && passwordLoginEnabled ? html`
          <div class="auth-divider">${t('login.orDivider')}</div>
          <a href=${safeUrl(ssoStartPath(connectId))} class="btn btn--secondary auth-form__submit">${ssoLabel}</a>
          ` : nothing}
          <p class="auth-form__forgot" hidden>
            <a href="/forgot-password" data-link>${t('login.forgotPassword')}</a>
          </p>
        </form>
        ${passkeysSupported() ? html`<div class="auth-form auth-passkeys--pending" id="passkey-login-slot">
          <button type="button" class="btn btn--secondary auth-form__submit" id="passkey-login" disabled>${t('passkeys.signIn')}</button>
          ${authError('passkey-login-error')}
        </div>` : nothing}
        <p class="auth-card__pair">
          <a href="/pair" data-link>${t('login.pairWallTablet')}</a>
        </p>
      </div>
      <p class="auth-version" id="auth-version"></p>
    </main>
  `);

  // Der SSO-Weg landet mit `?two_factor=1` hier: der Provider hat den Browser
  // umgeleitet, es gibt noch keine Sitzung, aber einen Wartezustand auf dem
  // Server (#672). Ohne diesen Zweig staende der Nutzer vor einem leeren
  // Anmeldeformular und wuesste nicht, dass ihm nur noch der Code fehlt.
  if (new URLSearchParams(location.search).has('two_factor')) {
    // Die Marke aus der Adresszeile nehmen, damit ein Neuladen sie nicht wiederholt.
    history.replaceState(null, '', connectId ? signInPath(connectId) : location.pathname);
    renderSecondFactor(container, { recoveryAvailable: true, connectId });
    return;
  }

  const form = container.querySelector<HTMLFormElement>('#auth-form')!;
  const errorEl = container.querySelector<HTMLElement>('#form-error')!;
  const submitBtn = container.querySelector<HTMLButtonElement>('#auth-btn')!;
  const usernameInput = form.querySelector<HTMLInputElement>('#username')!;
  const passwordInput = form.querySelector<HTMLInputElement>('#password')!;

  container.querySelectorAll<HTMLAnchorElement>('a[data-link]').forEach((a) =>
    a.addEventListener('click', (e) => { e.preventDefault(); navigate(a.getAttribute('href')!); }));

  // OIDC-Fehlermeldung aus URL-Parameter anzeigen (z.B. ?error=oidc_failed nach gescheitertem Callback)
  const urlParams = new URLSearchParams(window.location.search);
  const ssoError = urlParams.get('error');
  if (ssoError?.startsWith('oidc_')) {
    // Ein abgewiesenes Anlegen ist KEIN Fehlschlag der Anmeldung (#654): beim
    // Anbieter hat alles funktioniert, hier fehlt nur das Konto. Die
    // Sammelmeldung schickt den Nutzer sonst zu seinem Passwort, statt zu dem,
    // der ihm ein Konto anlegen kann.
    // Ebenso ein Konto, das sich nicht anmelden darf (#243): dieselbe Absage
    // wie beim Passwort-Login. "Bitte erneut versuchen" liesse den Nutzer einen
    // Weg wiederholen, der nie aufgeht.
    // Zwei Absagen, bei denen die Adresse kein Konto eindeutig und sicher
    // benennt (GHSA-6pmj-w42g-g6qv): beide nennen den Weg, der weiterhilft,
    // statt "bitte erneut versuchen" - ein neuer Versuch endet genauso.
    const ssoMessage = new Map<string, () => string>([
      ['oidc_signup_disabled', () => t('login.ssoNoAccount')],
      ['oidc_sign_in_blocked', () => t('login.accountCannotSignIn')],
      ['oidc_email_ambiguous', () => t('login.ssoEmailAmbiguous')],
      ['oidc_link_required', () => t('login.ssoLinkRequired')],
    ]).get(ssoError);
    showError(errorEl, ssoMessage ? ssoMessage() : t('login.ssoError'));
  }

  // Mit SSO als Hauptweg tritt das Formular zurueck, verschwindet aber NICHT
  // (#847): der Schalter gilt dem Haushalt, und die Gaeste aus den geteilten
  // Ausgaben sind keine - der Server laesst sie ausdruecklich weiter herein,
  // also braucht die Oberflaeche einen Weg fuer sie. Ein zweiter Klick ist der
  // Preis dafuer, dass der Haushalt SSO als DEN Weg sieht.
  container.querySelector('#show-password-form')?.addEventListener('click', (e) => {
    form.hidden = false;
    (e.currentTarget as Element).closest('p')?.remove();
    usernameInput.focus();
  });

  // K3: Passwort-Sichtbarkeits-Toggle - der geteilte Baustein (utils/auth-ui.ts).
  wirePasswordToggle(passwordInput, { show: t('login.showPassword'), hide: t('login.hidePassword') });

  // Caps-Lock-Hinweis: eine aktive Feststelltaste ist die häufigste Ursache für
  // vermeintlich falsche Passwörter. Nur am Passwortfeld, nur solange aktiv.
  // Das Pfeil-Symbol darin hat `draw()` schon gezeichnet (utils/lit-draw.ts).
  const capslockEl = container.querySelector<HTMLElement>('#auth-capslock')!;
  const updateCapsLock = (e: KeyboardEvent | Event) => {
    if (typeof (e as KeyboardEvent).getModifierState !== 'function') return;
    capslockEl.hidden = !(e as KeyboardEvent).getModifierState('CapsLock');
  };
  passwordInput.addEventListener('keydown', updateCapsLock);
  passwordInput.addEventListener('keyup', updateCapsLock);
  passwordInput.addEventListener('blur', () => { capslockEl.hidden = true; });

  setAppBranding(storedAppName);

  // Autofocus nur auf Zeigegeräten (Desktop): spart Rückkehrern den Klick, ohne
  // auf Touch sofort die virtuelle Tastatur hochzureißen und Hero/Branding zu
  // verdecken, bevor der Nutzer sich orientiert hat.
  if (window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
    usernameInput.focus();
  }

  hydrateFromVersion(container, storedAppName);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.hidden = true;

    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    const usernameGroup = usernameInput.closest('.form-group')!;
    const passwordGroup = passwordInput.closest('.form-group')!;

    usernameGroup.classList.toggle('form-group--error', !username);
    passwordGroup.classList.toggle('form-group--error', !password);
    usernameInput.setAttribute('aria-invalid', String(!username));
    passwordInput.setAttribute('aria-invalid', String(!password));

    if (!username || !password) {
      // Nicht nur rote Rahmen: einen angesagten Grund nennen (auch für SR) -
      // am ersten leeren Feld, mit dem Fokus dort (R23 D14, showAuthError).
      showAuthError(errorEl, t('login.fillAllFields'), !username ? usernameInput : passwordInput);
      return;
    }

    const labelEl = submitBtn.querySelector<HTMLElement>('.auth-btn__label')!;
    let pendingError: { sentence: string; field: HTMLInputElement | null } | null = null;

    submitBtn.disabled = true;
    usernameInput.disabled = true;
    passwordInput.disabled = true;
    labelEl.textContent = t('login.loggingIn');
    const spinner = document.createElement('span');
    spinner.className = 'auth-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    submitBtn.insertBefore(spinner, labelEl);

    try {
      const result = await auth.login(username, password);
      // Zweiter Faktor (#672): der Server hat noch keine Sitzung angelegt und
      // schickt statt des Nutzers nur diese Marke. Das Formular tritt zurueck
      // und macht der Code-Eingabe Platz.
      if (result?.twoFactorRequired) {
        renderSecondFactor(container, { recoveryAvailable: result.recoveryAvailable === true, connectId });
        return;
      }
      navigate(pathAfterSignIn(connectId), result.user);
    } catch (caught) {
      const err = caught as LoginFailure;
      // Die Seite hat sich fuer das Formular entschieden, der Server lehnt es
      // ab: dann lagen ihr die Anmeldewege beim Zeichnen nicht vor (#847). Das
      // passiert, wenn `/auth/oidc/config` in ihr Zeitfenster nicht geantwortet
      // hat - sie faellt dann bewusst auf das Formular zurueck, was ohne SSO
      // richtig ist und mit SSO-only einen Weg zeigt, den es nicht gibt.
      //
      // Statt das im Voraus zu erraten, heilt die Antwort des Servers die
      // Anzeige: neu zeichnen holt die Konfiguration erneut und baut die
      // richtige Fassung. Keine Schleife - das passiert nur auf ein Absenden
      // hin, und der zweite Versuch fragt eine Adresse, die gerade geantwortet
      // hat.
      // NUR dieser eine Grund. `POST /login` antwortet auch mit 403, wenn ein
      // Konto der Haushaltshilfe gehoert - das ist eine dauerhafte Absage, und
      // ein Neuzeichnen wuerde sie verschlucken und den Nutzer vor dasselbe
      // Formular stellen, ohne ihm je zu sagen, warum es nicht geht.
      if (err?.status === 403 && err.data?.reason === 'password_login_disabled') {
        return render(container);
      }

      // Fehler-Ehrlichkeit: nur 401 heißt „falsche Zugangsdaten". 429 ist die
      // Sperre; alles andere (Status 0 = offline, 5xx = Serverfehler) ist ein
      // Verbindungsproblem – der Nutzer darf nicht fälschlich an sich zweifeln.
      let message: string;
      // Ohne Zuruecksetzen per Mail (kein SMTP, Critique R24 G6-Zugang-P3-1)
      // stand nach falschen Zugangsdaten kein Weg da: der Satz sagt, wer hilft.
      const resetOffered = form.querySelector<HTMLElement>('.auth-form__forgot')?.hidden === false;
      if (err?.status === 429) message = t('login.tooManyAttempts');
      else if (err?.status === 401) message = t(resetOffered ? 'login.invalidCredentials' : 'login.invalidCredentialsAskAdmin');
      // Eine Absage ist kein Verbindungsproblem: wer „Verbindung fehlgeschlagen"
      // liest, versucht es weiter, statt sich an seine Verwaltung zu wenden.
      else if (err?.status === 403) message = t('login.accountCannotSignIn');
      else message = t('login.networkError');

      if (err?.status === 401) {
        // Beide Felder markieren (welches falsch ist, verrät der Server aus
        // Sicherheitsgründen nicht) und den Recovery-Weg sichtbar betonen.
        usernameGroup.classList.add('form-group--error');
        passwordGroup.classList.add('form-group--error');
        usernameInput.setAttribute('aria-invalid', 'true');
        passwordInput.setAttribute('aria-invalid', 'true');
        const forgot = container.querySelector<HTMLElement>('.auth-form__forgot');
        if (forgot && !forgot.hidden) forgot.classList.add('auth-form__forgot--emphasis');
      }

      // DIE MELDUNG STEHT AM PASSWORT, DER FOKUS AUCH (R23 D14, Critique G6
      // P3). Bei falschen Zugangsdaten ist das Passwort das Feld, das man neu
      // tippt (welches falsch ist, sagt der Server nicht); der Fokus lag auf
      // dem Kasten unter dem Formular. Sperre und Verbindung gehoeren keinem
      // Feld - dort steht die Meldung vor dem Knopf und nimmt den Fokus.
      // `finally` gibt die Felder erst danach wieder frei: der Fokus folgt dort.
      pendingError = { sentence: message, field: err?.status === 401 ? passwordInput : null };
    } finally {
      submitBtn.disabled = false;
      usernameInput.disabled = false;
      passwordInput.disabled = false;
      labelEl.textContent = t('login.loginButton');
      spinner.remove();
      if (pendingError) {
        showAuthError(errorEl, pendingError.sentence, pendingError.field);
        pendingError.field?.select();
      }
    }
  });

  for (const field of [usernameInput, passwordInput]) {
    field.addEventListener('input', () => {
      field.closest('.form-group')!.classList.remove('form-group--error');
      field.removeAttribute('aria-invalid');
    });
  }

  void enablePasskeySignIn(container, form, connectId);

}

/** Enables the separate username-less sign-in after password submission is wired. */
async function enablePasskeySignIn(container: HTMLElement, form: Element | null, connectId: string | null) {
  if (!passkeysSupported()) return;
  try {
    const { data: state } = await api.get('/auth/passkeys/config');
    if (!form?.isConnected) return;
    if (state?.enabled && state?.login_enabled) {
      const slot = container.querySelector<HTMLElement>('#passkey-login-slot');
      if (!slot) return;
      const button = slot.querySelector<HTMLButtonElement>('#passkey-login');
      if (!button) return;
      button.addEventListener('click', async () => {
        const error = slot.querySelector<HTMLElement>('#passkey-login-error')!;
        error.hidden = true; button.disabled = true;
        try {
          const { data: options } = await api.post('/auth/passkeys/login/options', {});
          const credential = await usePasskey(options);
          const result = await auth.loginWithPasskey(credential);
          if (result.twoFactorRequired) renderSecondFactor(container, { recoveryAvailable: result.recoveryAvailable === true, connectId });
          else navigate(pathAfterSignIn(connectId), result.user);
        } catch (failure) { showAuthError(error, passkeyErrorText(failure)); }
        finally { button.disabled = false; }
      });
      button.disabled = false;
      slot.classList.remove('auth-passkeys--pending');
    }
  } catch { /* Password and SSO remain usable if the capability request fails. */ }
}

/**
 * Zweiter Schritt der Anmeldung: die Code-Eingabe.
 *
 * Bewusst eine eigene Ansicht statt eines eingeblendeten Feldes im selben
 * Formular. Benutzername und Passwort sind an dieser Stelle bereits angenommen;
 * blieben sie sichtbar und aenderbar, waere unklar, worauf ein erneutes
 * Absenden sich bezieht - und der Passwortmanager wuerde ein zweites Mal
 * anbieten, dieselben Zugangsdaten zu speichern.
 */
function renderSecondFactor(container: HTMLElement, { recoveryAvailable, connectId }: { recoveryAvailable: boolean; connectId: string | null }) {
  const card = container.querySelector('.auth-card');
  if (!card) return;

  draw(card, html`
    <form class="auth-form" id="two-factor-form" novalidate>
      <p class="auth-form__lead">${t('login.twoFactorLead')}</p>
      <div class="form-group">
        <label class="label" for="two-factor-code">${t('login.twoFactorCodeLabel')}</label>
        <input
          class="input auth-form__code"
          type="text"
          id="two-factor-code"
          name="code"
          inputmode="numeric"
          autocomplete="one-time-code"
          autocapitalize="characters"
          spellcheck="false"
          maxlength="24"
          required
          aria-describedby="two-factor-hint"
        >
        <p class="form-hint" id="two-factor-hint">${t(recoveryAvailable ? 'login.twoFactorHintRecovery' : 'login.twoFactorHint')}</p>
      </div>
      ${authError('two-factor-error')}
      <button type="submit" class="btn btn--primary auth-form__submit" id="two-factor-btn">
        <span class="auth-btn__label">${t('login.twoFactorSubmit')}</span>
      </button>
      <p class="auth-form__forgot">
        <a href=${safeUrl(signInPath(connectId))} data-link>${t('login.twoFactorCancel')}</a>
      </p>
    </form>
  `);

  const form   = card.querySelector<HTMLFormElement>('#two-factor-form')!;
  const input  = card.querySelector<HTMLInputElement>('#two-factor-code')!;
  const error  = card.querySelector<HTMLElement>('#two-factor-error')!;
  const button = card.querySelector<HTMLButtonElement>('#two-factor-btn')!;
  const label  = button.querySelector<HTMLElement>('.auth-btn__label')!;

  input.focus();
  input.addEventListener('input', () => {
    error.hidden = true;
    input.removeAttribute('aria-invalid');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;

    const code = input.value.trim();
    if (!code) {
      showError(error, t('login.twoFactorMissing'));
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }

    button.disabled = true;
    input.disabled = true;
    label.textContent = t('login.twoFactorChecking');
    const spinner = document.createElement('span');
    spinner.className = 'auth-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    button.insertBefore(spinner, label);

    try {
      const result = await auth.verifyTwoFactor(code);
      navigate(pathAfterSignIn(connectId), result.user);
    } catch (caught) {
      const err = caught as LoginFailure;
      // 401 heisst hier zweierlei: falscher Code oder abgelaufener Wartezustand.
      // Der Unterschied zaehlt, weil das zweite nur durch einen neuen Anlauf
      // von vorn zu beheben ist.
      let message: string;
      if (err?.status === 429) message = t('login.tooManyAttempts');
      else if (err?.status === 401 && err.data?.reason === 'two_factor_no_pending_sign_in') message = t('login.twoFactorExpired');
      else if (err?.status === 401) message = t('login.twoFactorInvalid');
      else message = t('login.networkError');
      showError(error, message);
      input.setAttribute('aria-invalid', 'true');
      error.focus();
    } finally {
      button.disabled = false;
      input.disabled = false;
      label.textContent = t('login.twoFactorSubmit');
      spinner.remove();
    }
  });
}

function showError(el: HTMLElement, message: string) {
  el.textContent = message;
  el.hidden = false;
}

/**
 * Traegt Anwendungsname, Version und die Verfuegbarkeit des Passwort-Resets
 * nach, sobald `/version` geantwortet hat. Nicht blockierend: die Anmeldung
 * funktioniert auch, wenn dieser Aufruf ausbleibt.
 *
 * Geteilt von beiden Fassungen der Seite - der mit Formular und der mit
 * ausschliesslich SSO (#847). Der Reset-Link existiert in der zweiten gar
 * nicht, das `if` unten faellt dort schlicht ins Leere. `storedAppName` ist der
 * bereits angewandte Name, gegen Titel-Flackern.
 */
function hydrateFromVersion(container: HTMLElement, storedAppName: string) {
  fetch(VERSION_URL, { cache: 'no-store' })
    .then((r) => r.json())
    .then((d: VersionInfo | null) => {
      if (d?.app_name) {
        try { localStorage.setItem(APP_NAME_STORAGE_KEY, d.app_name); } catch {}
        // Nur neu anwenden, wenn sich der Name tatsächlich geändert hat –
        // verhindert ein sichtbares Titel-Flackern bei jedem Aufruf.
        if (d.app_name !== storedAppName) setAppBranding(d.app_name);
      }
      // „Passwort vergessen?" wie SSO gaten: nur anbieten, wenn der Server eine
      // Reset-Mail tatsächlich zustellen kann (SMTP + BASE_URL). Sonst Sackgasse.
      if (d?.password_reset_enabled) {
        const forgot = container.querySelector<HTMLElement>('.auth-form__forgot');
        if (forgot) forgot.hidden = false;
      }
      const versionEl = container.querySelector<HTMLElement>('#auth-version');
      if (versionEl) {
        versionEl.textContent = d?.version ? t('login.version', { version: d.version }) : '';
      }
    })
    .catch(() => {});
}

/**
 * Holt die OIDC/SSO-Kapabilität, bevor das Formular gerendert wird, damit der
 * SSO-Block bereits beim ersten Paint an Ort und Stelle ist (kein Layout-Shift).
 * Per AbortController-Timeout gebändigt: schlägt der Request fehl oder hängt er,
 * wird ohne SSO gerendert – das Passwort-Login darf nie am OIDC-Endpunkt hängen.
 */
function fetchOidcConfig(timeoutMs = 2000): Promise<OidcConfig | null> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); resolve(null); }, timeoutMs);
    fetch('/api/v1/auth/oidc/config', { cache: 'no-store', signal: controller.signal })
      .then((r) => r.json())
      .then((data: OidcConfig) => { clearTimeout(timer); resolve(data); })
      .catch(() => { clearTimeout(timer); resolve(null); });
  });
}
