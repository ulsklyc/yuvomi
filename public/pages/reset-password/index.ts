/**
 * Modul: Passwort-zuruecksetzen-Seite
 * Zweck: Token aus der URL lesen, neues Passwort setzen.
 * Abhängigkeiten: /api.js, /i18n.js, /utils/lit-draw.ts, /utils/friendly-error.js, /utils/auth-ui.js,
 *                 /shell/navigation.ts
 *
 * Gezeichnet mit lit-html (docs/frontend-templates.md). Die Stringbauer aus
 * utils/auth-ui.js (Kopf, Fehlerfeld, Passwortregel) kommen als fremdes Markup
 * über `foreign()` hinein.
 */
import { html } from 'lit-html';
import { auth } from '/api.js';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { errorSentence } from '/utils/friendly-error.js';
import { authHeroHtml, authErrorHtml, wirePasswordToggle, passwordRuleHtml, flagField, hideAuthError } from '/utils/auth-ui.js';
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
  // Hier zaehlt NICHT die Zustellbarkeit einer Mail, sondern ob es ueberhaupt
  // Passwoerter gibt (#847). Der Unterschied ist der eigentliche Zweck dieser
  // Seite: wer sie aufruft, hat seine Mail bereits bekommen. Haetten wir wie
  // die Vorgaengerseite auf `password_reset_enabled` geprueft, sperrte eine
  // zwischenzeitlich abgeschaltete oder kurz nicht erreichbare SMTP einen
  // gueltigen Token aus, den der Server bereitwillig eingeloest haette.
  //
  // Bewusst eine Auskunft und kein `navigate('/login')`: der Router verwirft
  // eine Navigation, die aus einem laufenden `render()` heraus startet
  // (`isNavigating`), und zurueck bliebe eine leere Seite.
  const token = new URLSearchParams(window.location.search).get('token') || '';
  // Gilt der Link noch? Der Server sagt es vorab, ohne ihn einzuloesen
  // (Critique R22, D19) - parallel zur Frage nach dem Anmeldeweg, damit die
  // Seite gleich im richtigen Zustand steht statt ein Formular zu zeigen und
  // es wieder wegzunehmen. Nur `valid: false` heisst "tot". Ein voller
  // Limiter (429), ein Netz- oder Serverfehler laesst das Formular stehen:
  // das Absenden fragt den Server ohnehin noch einmal, und wer bei einem
  // Aussetzer "Link ungueltig" liest, wirft einen intakten Link weg.
  const [loginEnabled, tokenAlive] = await Promise.all([
    auth.passwordLoginEnabled(),
    token
      ? auth.checkResetToken(token).then((r: { data?: { valid?: boolean } } | null) => r?.data?.valid !== false, () => true)
      : false,
  ]);
  if (!loginEnabled) {
    renderUnavailable(container);
    return;
  }

  draw(container, html`
    <main class="auth-page" id="main-content">
      ${foreign(authHeroHtml({ heading: false }))}
      <div class="auth-card card card--padded">
        <h1 class="auth-card__title" id="reset-title">${t('resetPassword.title')}</h1>
        <!-- Beide Meldungen stehen außerhalb des Formulars: der Erfolgsfall
             blendet das Formular aus, und ein Kind davon wäre mit ihm weg. -->
        ${foreign(authErrorHtml('reset-error'))}
        <div class="form-success" id="reset-success" role="status" aria-live="polite" hidden></div>
        <form class="auth-form" id="reset-form" novalidate>
          <div class="form-group">
            <label class="label" for="password">${t('resetPassword.passwordLabel')}</label>
            <input class="input" type="password" id="password" name="password"
              autocomplete="new-password" minlength="8" aria-describedby="reset-password-rule" required />
            ${foreign(passwordRuleHtml('reset-password-rule', t('common.passwordMinLength')))}
          </div>
          <div class="form-group">
            <label class="label" for="confirm">${t('resetPassword.confirmLabel')}</label>
            <input class="input" type="password" id="confirm" name="confirm"
              autocomplete="new-password" required />
          </div>
          <button type="submit" class="btn btn--primary auth-form__submit" id="reset-btn">
            ${t('resetPassword.submit')}
          </button>
        </form>
        <!-- Der Weg zu einem neuen Link steht nur, wenn dieser hier tot ist
             (dead() unten); sonst reicht der Rueckweg zur Anmeldung. -->
        <a class="btn btn--primary auth-form__submit" id="reset-request-new" href="/forgot-password" data-link hidden>${t('resetPassword.requestNew')}</a>
        <p class="auth-form__forgot"><a href="/login" data-link>${t('forgotPassword.backToLogin')}</a></p>
      </div>
    </main>
  `);

  const form = container.querySelector<HTMLFormElement>('#reset-form')!;
  const passwordField = form.querySelector<HTMLInputElement>('#password')!;
  const confirmField = form.querySelector<HTMLInputElement>('#confirm')!;
  const errorEl = container.querySelector<HTMLElement>('#reset-error')!;
  const successEl = container.querySelector<HTMLElement>('#reset-success')!;
  const btn = container.querySelector<HTMLButtonElement>('#reset-btn')!;
  // Das Auge an beiden Passwortfeldern (utils/auth-ui.js).
  const eye = { show: t('login.showPassword'), hide: t('login.hidePassword') };
  wirePasswordToggle(passwordField, eye);
  wirePasswordToggle(confirmField, eye);
  wireLinks(container);

  const show = (el: HTMLElement, msg: string) => { el.textContent = msg; el.hidden = false; };
  // KEINE SACKGASSE (Critique R21, Persona Inge; D15): ein toter Link macht
  // das Formular sinnlos. Statt eines gesperrten Formulars unter "kein
  // gueltiger Token" stehen der Satz mit dem naechsten Schritt und der Weg
  // dorthin, betont wie die Anmeldung auf /join (join/index.ts).
  // Seit R22 (D19) wie die tote Einladung: der Titel nennt den ungueltigen
  // Link, "Neuen Link anfordern" ist der Primaerknopf. Die Vorabpruefung oben
  // faengt den toten Link vor dem Tippen; das Absenden bleibt die zweite
  // Stelle, weil er in der Zwischenzeit ablaufen oder eingeloest werden kann.
  const dead = (msg: string) => {
    container.querySelector<HTMLElement>('#reset-title')!.textContent = t('resetPassword.invalidTitle');
    show(errorEl, msg);
    form.hidden = true;
    const again = container.querySelector<HTMLAnchorElement>('#reset-request-new')!;
    again.hidden = false;
    again.focus();
  };

  if (!token) { dead(t('resetPassword.missingToken')); return; }
  if (!tokenAlive) { dead(t('resetPassword.invalidToken')); return; }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAuthError(form, errorEl);
    const password = passwordField.value;
    const confirm = confirmField.value;
    // Jede Pruefung markiert das Feld, das sie meint (utils/auth-ui.js, flagField).
    // Gezaehlt wird wie auf dem Server (normalizePassword, NFC): sonst kaeme ein
    // zerlegtes "é" hier durch, der Server antwortete 400, und der Zweig unten
    // erklaerte einen gueltigen Link fuer tot.
    if (password.normalize('NFC').length < 8) { flagField(passwordField, errorEl); show(errorEl, t('resetPassword.tooShort')); return; }
    if (password !== confirm) { flagField(confirmField, errorEl); show(errorEl, t('resetPassword.mismatch')); return; }
    btn.disabled = true;
    try {
      await auth.resetPassword(token, password);
      form.hidden = true;
      show(successEl, t('resetPassword.success'));
      setTimeout(() => navigate('/login'), 1500);
    } catch (err) {
      // Ein 400 heisst hier: der Link gilt nicht (mehr) - die Laenge prueft
      // das Formular selbst, und ohne Token kaeme es gar nicht bis hierher.
      // Alles andere (429, Netz, Server) laesst das Formular stehen: ein
      // voller Limiter darf nicht wirken wie ein abgelaufener Link.
      if ((err as { status?: number } | null)?.status === 400) { dead(t('resetPassword.invalidToken')); return; }
      show(errorEl, errorSentence(err));
      btn.disabled = false;
    }
  });
}
