/**
 * Modul: Passwort-vergessen-Seite
 * Zweck: Benutzername/E-Mail entgegennehmen und Reset-Link anfordern (anti-enumeration).
 * Abhängigkeiten: /api.js, /i18n.js, /utils/lit-draw.ts, /utils/auth-ui.ts, /shell/navigation.ts
 *
 * Gezeichnet mit lit-html (docs/frontend-templates.md). Die Stringbauer aus
 * utils/auth-ui.js (Kopf, Fehlerfeld) kommen als fremdes Markup über `foreign()`
 * hinein; sie bleiben Strings, solange auch die Einstellungen sie so nutzen.
 */
import { html } from 'lit-html';
import { auth } from '/api.js';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { authHeroHtml, authErrorHtml, flagField, hideAuthError } from '/utils/auth-ui.ts';
import { navigate } from '/shell/navigation.ts';

function wireLinks(container: HTMLElement) {
  container.querySelectorAll<HTMLAnchorElement>('a[data-link]').forEach((a) =>
    a.addEventListener('click', (e) => { e.preventDefault(); navigate(a.getAttribute('href')!); }));
}

/**
 * Zeigt, dass dieser Server keinen Passwort-Reset anbieten kann, und schickt
 * den Weg zurueck mit. Geteilt von beiden Reset-Seiten (#847).
 */
function renderUnavailable(container: HTMLElement) {
  draw(container, html`
    <main class="auth-page" id="main-content">
      ${foreign(authHeroHtml({ heading: false }))}
      <div class="auth-card card card--padded">
        <h1 class="auth-card__title">${t('forgotPassword.title')}</h1>
        <p class="auth-card__intro">${t('forgotPassword.unavailable')}</p>
        <p class="auth-form__forgot"><a href="/login" data-link>${t('forgotPassword.backToLogin')}</a></p>
      </div>
    </main>
  `);
  wireLinks(container);
}

export async function render(container: HTMLElement) {
  // Ein Reset, den dieser Server nicht durchfuehren kann, ist eine Sackgasse -
  // ohne SMTP/BASE_URL ebenso wie mit SSO als einzigem Anmeldeweg (#847). Die
  // Anmeldeseite blendet den Link dann schon aus; wer die Adresse direkt
  // aufruft, bekommt hier den Grund statt eines Formulars, dessen Absenden
  // folgenlos bliebe.
  //
  // Bewusst eine Auskunft und kein `navigate('/login')`: der Router verwirft
  // eine Navigation, die aus einem laufenden `render()` heraus startet
  // (`isNavigating`), und zurueck bliebe eine leere Seite. Ein Weiterschicken
  // ohne Begruendung waere hier ohnehin das schlechtere Verhalten - wer auf
  // "Passwort vergessen" geklickt hat, will wissen, warum das nicht geht.
  if (!(await auth.passwordResetAvailable())) {
    renderUnavailable(container);
    return;
  }

  draw(container, html`
    <main class="auth-page" id="main-content">
      ${foreign(authHeroHtml({ heading: false }))}
      <div class="auth-card card card--padded">
        <h1 class="auth-card__title">${t('forgotPassword.title')}</h1>
        <p class="auth-card__intro">${t('forgotPassword.intro')}</p>
        <form class="auth-form" id="forgot-form" novalidate>
          <div class="form-group">
            <label class="label" for="identifier">${t('forgotPassword.identifierLabel')}</label>
            <input class="input" type="text" id="identifier" name="identifier"
              autocomplete="username" autocapitalize="none" autocorrect="off" required />
          </div>
          ${foreign(authErrorHtml('forgot-error'))}
          <div class="form-success" id="forgot-success" role="status" aria-live="polite" hidden></div>
          <button type="submit" class="btn btn--primary auth-form__submit" id="forgot-btn">
            ${t('forgotPassword.submit')}
          </button>
        </form>
        <p class="auth-form__forgot"><a href="/login" data-link>${t('forgotPassword.backToLogin')}</a></p>
      </div>
    </main>
  `);

  const form = container.querySelector<HTMLFormElement>('#forgot-form')!;
  const identifierField = form.querySelector<HTMLInputElement>('#identifier')!;
  const successEl = container.querySelector<HTMLElement>('#forgot-success')!;
  const errorEl = container.querySelector<HTMLElement>('#forgot-error')!;
  const btn = container.querySelector<HTMLButtonElement>('#forgot-btn')!;
  wireLinks(container);

  // Wer zu tippen beginnt, korrigiert: die Meldung "fehlt" geht mit (Codex-Review zu #2059).
  identifierField.addEventListener('input', () => hideAuthError(form, errorEl));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAuthError(form, errorEl);
    const identifier = identifierField.value.trim();
    // Leer scheiterte stumm - nur der Fokus sprang ins Feld (Modern-Web-
    // Guidance-Audit, Befund 15). Jetzt sagt die Seite, was fehlt, am Feld.
    if (!identifier) {
      flagField(identifierField, errorEl);
      errorEl.textContent = t('forgotPassword.identifierRequired');
      errorEl.hidden = false;
      identifierField.focus();
      return;
    }
    btn.disabled = true;
    try {
      await auth.forgotPassword(identifier);
    } catch {
      // Anti-enumeration: surface the same message regardless of result.
    } finally {
      successEl.textContent = t('forgotPassword.sent');
      successEl.hidden = false;
      btn.disabled = false;
    }
  });
}
