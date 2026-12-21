/**
 * Modul: Setup-Seite (First-Run)
 * Zweck: Anlegen des ersten Admin-Accounts in der Web-GUI beim erstmaligen Start.
 *        Visuell konsistent mit der Login-Seite (gleiche auth.css-Klassen).
 * Abhängigkeiten: /api.js, /i18n.js, /utils/lit-draw.ts, /utils/auth-ui.js, /shared/timezone.js,
 *                 /shell/navigation.ts
 *
 * Gezeichnet mit lit-html (docs/frontend-templates.md). Die Stringbauer aus
 * utils/auth-ui.js (Kopf, Fehlerfeld, Passwortregel) kommen als fremdes Markup
 * über `foreign()` hinein.
 */

import { html } from 'lit-html';
import { auth, ApiError } from '/api.js';
import { getLocale, t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { authHeroHtml, authErrorHtml, wirePasswordToggle, passwordRuleHtml, flagField, hideAuthError, showAuthError } from '/utils/auth-ui.js';
import { browserTimeZone } from '/shared/timezone.js';
import { navigate } from '/shell/navigation.ts';

const VERSION_URL = '/api/v1/version';
const DEFAULT_APP_NAME = 'Yuvomi';
const APP_NAME_STORAGE_KEY = 'yuvomi-app-name';
const USERNAME_RE = /^[a-zA-Z0-9._-]{3,64}$/;

function getStoredAppName() {
  return localStorage.getItem(APP_NAME_STORAGE_KEY) || DEFAULT_APP_NAME;
}

function setAppBranding(appName: unknown) {
  const name = String(appName || '').trim() || DEFAULT_APP_NAME;
  document.title = name;
  const titleEl = document.querySelector('.auth-hero__title');
  if (titleEl) titleEl.textContent = name;
}

/** Rendert die Setup-Seite in den gegebenen Container. */
export async function render(container: HTMLElement) {
  const storedAppName = getStoredAppName();
  draw(container, html`
    <main class="auth-page" id="main-content">
      ${foreign(authHeroHtml({ appName: storedAppName, tagline: t('setup.tagline') }))}
      <div class="auth-card card card--padded">
        <form class="auth-form" id="setup-form" novalidate>
          <div class="form-group">
            <label class="label" for="username">${t('setup.usernameLabel')}</label>
            <input class="input" type="text" id="username" name="username"
              autocomplete="username" autocapitalize="none" autocorrect="off" required />
          </div>
          <div class="form-group">
            <label class="label" for="display_name">${t('setup.displayNameLabel')}</label>
            <input class="input" type="text" id="display_name" name="display_name"
              autocomplete="name" required />
          </div>
          <div class="form-group">
            <label class="label" for="password">${t('setup.passwordLabel')}</label>
            <input class="input" type="password" id="password" name="password"
              autocomplete="new-password" minlength="8" aria-describedby="setup-password-rule"
              required />
            ${foreign(passwordRuleHtml('setup-password-rule', t('common.passwordMinLength')))}
          </div>
          <div class="form-group">
            <label class="label" for="confirm_password">${t('setup.confirmPasswordLabel')}</label>
            <input class="input" type="password" id="confirm_password" name="confirm_password"
              autocomplete="new-password"
              required />
          </div>
          ${foreign(authErrorHtml('setup-error'))}
          <button type="submit" class="btn btn--primary auth-form__submit" id="setup-btn">
            <span class="auth-btn__label">${t('setup.submitButton')}</span>
          </button>
        </form>
      </div>
      <p class="auth-version" id="setup-version"></p>
    </main>
  `);

  const form = container.querySelector<HTMLFormElement>('#setup-form')!;
  const errorEl = container.querySelector<HTMLElement>('#setup-error')!;
  const submitBtn = container.querySelector<HTMLButtonElement>('#setup-btn')!;
  const versionEl = container.querySelector<HTMLElement>('#setup-version')!;
  const usernameInput = form.querySelector<HTMLInputElement>('#username')!;
  const displayNameInput = form.querySelector<HTMLInputElement>('#display_name')!;
  const passwordInput = form.querySelector<HTMLInputElement>('#password')!;
  const confirmInput = form.querySelector<HTMLInputElement>('#confirm_password')!;

  // Das Auge an BEIDEN Feldern - der geteilte Baustein (utils/auth-ui.js). Bis
  // R16 trug es nur das erste; die Wiederholung tippte man blind.
  const eye = { show: t('setup.showPassword'), hide: t('setup.hidePassword') };
  wirePasswordToggle(passwordInput, eye);
  wirePasswordToggle(confirmInput, eye);

  setAppBranding(storedAppName);

  // Der erste Schritt ohne Klick (R23 S10, Critique G6 P2), wie die Anmeldung:
  // nur auf Zeigegeraeten - am Telefon riss der Fokus sofort die Tastatur hoch.
  if (window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
    usernameInput.focus();
  }

  fetch(VERSION_URL, { cache: 'no-store' })
    .then((r) => r.json())
    .then((d: { app_name?: string; version?: string } | null) => {
      if (d?.app_name) {
        try { localStorage.setItem(APP_NAME_STORAGE_KEY, d.app_name); } catch {}
        setAppBranding(d.app_name);
      }
      versionEl.textContent = d?.version ? t('login.version', { version: d.version }) : '';
    })
    .catch(() => {});

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAuthError(form, errorEl);

    const username = usernameInput.value.trim();
    const displayName = displayNameInput.value.trim();
    const password = passwordInput.value;
    const confirm = confirmInput.value;

    // Jede Pruefung markiert das Feld, das sie meint, die Meldung steht an
    // ihm und der Fokus geht hin (R23 D14, showAuthError). Leere Felder: alle
    // markiert, Meldung und Fokus am ersten. Vorher hiess das "Account konnte
    // nicht erstellt werden" - als waere etwas schiefgegangen.
    if (!username || !displayName || !password) {
      const empty = [!username && usernameInput, !displayName && displayNameInput, !password && passwordInput]
        .filter((field): field is HTMLInputElement => Boolean(field));
      for (const field of empty.slice(1)) flagField(field, errorEl);
      showAuthError(errorEl, t('setup.errorRequired'), empty[0]);
      return;
    }
    if (!USERNAME_RE.test(username)) {
      showAuthError(errorEl, t('setup.errorUsernameInvalid'), usernameInput);
      return;
    }
    if (password.length < 8) {
      showAuthError(errorEl, t('setup.errorPasswordTooShort'), passwordInput);
      return;
    }
    if (password !== confirm) {
      showAuthError(errorEl, t('setup.errorPasswordMismatch'), confirmInput);
      return;
    }

    const labelEl = submitBtn.querySelector<HTMLElement>('.auth-btn__label')!;
    submitBtn.disabled = true;
    labelEl.textContent = t('setup.creating');
    const spinner = document.createElement('span');
    spinner.className = 'auth-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    submitBtn.insertBefore(spinner, labelEl);

    try {
      // Die Sprache, in der diese Seite gerade steht: der Server macht daraus
      // die Datensprache des Haushalts, statt still auf Englisch zu fallen.
      // Dazu die Zone dieses Browsers als Haushaltszone, sonst rechnet der
      // Server "heute" in der Zone des Containers (im Container meist UTC, und
      // "heute" liegt oestlich davon stundenlang auf gestern). Nennt der
      // Browser keine brauchbare, fehlt das Feld ganz: `undefined` laesst
      // JSON.stringify weg, ein `null` reiste als Wert mit.
      const language = getLocale();
      const timezone = browserTimeZone() ?? undefined;
      try {
        await auth.setup(username, displayName, password, language, timezone);
      } catch (err) {
        // Der Server prueft die Zone gegen SEINE ICU-Daten und lehnt eine
        // unbekannte mit 400 und `reason: invalid_timezone` ab. Das darf kein
        // Admin-Konto kosten: einmal ohne Zone wiederholen, sie ist in den
        // Einstellungen nachtraeglich waehlbar. NUR an diesem Anker, nicht an
        // jedem 400: Setup haengt am Login-Limiter, und eine Wiederholung je
        // Fehleingabe verbrauchte die fuenf Versuche doppelt so schnell.
        const zoneRejected = err instanceof ApiError && err.status === 400
          && err.data?.reason === 'invalid_timezone';
        if (!zoneRejected) throw err;
        await auth.setup(username, displayName, password, language);
      }
      // Setup erfolgreich -> direkt einloggen
      const result = await auth.login(username, password);
      navigate('/', result.user);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        showAuthError(errorEl, t('setup.errorUsernameTaken'), usernameInput);
      } else if (err instanceof ApiError && err.status === 403) {
        // Setup wurde zwischenzeitlich abgeschlossen
        navigate('/login');
        return;
      } else if (err instanceof ApiError && err.status === 429) {
        showAuthError(errorEl, t('login.tooManyAttempts'));
      } else {
        showAuthError(errorEl, t('setup.errorGeneric'));
      }
    } finally {
      submitBtn.disabled = false;
      labelEl.textContent = t('setup.submitButton');
      spinner.remove();
    }
  });

  for (const field of [usernameInput, displayNameInput, passwordInput, confirmInput]) {
    field.addEventListener('input', () => hideAuthError(form, errorEl));
  }
}


