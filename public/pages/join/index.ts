/**
 * Modul: Einladung-annehmen-Seite
 * Zweck: Einladungstoken aus der URL prüfen und das eigene Konto anlegen.
 * Abhängigkeiten: /api.js, /i18n.js, /utils/lit-draw.ts, /utils/auth-ui.ts, /shell/navigation.ts
 *
 * Gezeichnet mit lit-html (docs/frontend-templates.md). Die Stringbauer aus
 * utils/auth-ui.js (Kopf, Fehlerfeld, Passwortregel) kommen als fremdes Markup
 * über `foreign()` hinein.
 */
import { html } from 'lit-html';
import { auth } from '/api.js';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { authHeroHtml, authErrorHtml, wirePasswordToggle, passwordRuleHtml, hideAuthError, showAuthError, getStoredAppName } from '/utils/auth-ui.ts';
import { navigate } from '/shell/navigation.ts';

/** Was die Vorschau einer Einladung meldet (GET /auth/invites/preview). */
interface InvitePreview {
  valid?: boolean;
  invited_by?: string;
  username?: string;
  display_name?: string;
  password_required?: boolean;
}

// Dieselbe Regel wie im Server (POST /auth/invites/accept). Sie hier zu spiegeln
// erspart dem Nutzer ein 400, das sich sonst nicht von einem toten Token
// unterscheiden ließe.
const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,64}$/;
// Ebenfalls aus dem Server gespiegelt. Ohne diese Prüfung käme ein zu langer
// Anzeigename als 400 zurück und sähe unten aus wie ein toter Token.
const MAX_DISPLAY_NAME = 128;

function wireLinks(container: HTMLElement) {
  container.querySelectorAll<HTMLAnchorElement>('a[data-link]').forEach((a) =>
    a.addEventListener('click', (e) => { e.preventDefault(); navigate(a.getAttribute('href')!); }));
}

export async function render(container: HTMLElement) {
  const token = new URLSearchParams(window.location.search).get('token') || '';
  draw(container, html`
    <main class="auth-page" id="main-content">
      ${foreign(authHeroHtml({ heading: false }))}
      <div class="auth-card card card--padded">
        <h1 class="auth-card__title" id="join-title">${t('join.title')}</h1>
        <p class="auth-card__intro" id="join-intro">${t('join.intro')}</p>
        ${foreign(authErrorHtml('join-error'))}
        <div class="form-success" id="join-success" role="status" aria-live="polite" hidden></div>
        <form class="auth-form" id="join-form" novalidate>
          <div class="form-group">
            <label class="label" for="join-username">${t('join.usernameLabel')}</label>
            <input class="input" type="text" id="join-username" name="username"
              autocomplete="username" autocapitalize="none" spellcheck="false" required />
            <p class="auth-form__hint" id="join-username-hint" hidden>${t('join.fieldFixed')}</p>
          </div>
          <div class="form-group">
            <label class="label" for="join-display-name">${t('join.displayNameLabel')}</label>
            <input class="input" type="text" id="join-display-name" name="displayName"
              autocomplete="name" maxlength="128" />
            <p class="auth-form__hint" id="join-display-name-hint" hidden>${t('join.fieldFixed')}</p>
          </div>
          <div class="form-group" id="join-password-group">
            <label class="label" for="join-password">${t('join.passwordLabel')}</label>
            <input class="input" type="password" id="join-password" name="password"
              autocomplete="new-password" minlength="8" aria-describedby="join-password-rule" required />
            ${foreign(passwordRuleHtml('join-password-rule', t('common.passwordMinLength')))}
          </div>
          <div class="form-group" id="join-confirm-group">
            <label class="label" for="join-confirm">${t('join.confirmLabel')}</label>
            <input class="input" type="password" id="join-confirm" name="confirm"
              autocomplete="new-password" required />
          </div>
          <button type="submit" class="btn btn--primary auth-form__submit" id="join-btn">
            ${t('join.submit')}
          </button>
        </form>
        <a class="btn btn--primary auth-form__submit" id="join-to-login" href="/login" data-link hidden>${t('join.toLogin')}</a>
        <p class="auth-form__forgot" id="join-login"><a href="/login" data-link>${t('forgotPassword.backToLogin')}</a></p>
      </div>
    </main>
  `);

  const intro = container.querySelector<HTMLElement>('#join-intro')!;
  const form = container.querySelector<HTMLFormElement>('#join-form')!;
  const errorEl = container.querySelector<HTMLElement>('#join-error')!;
  const successEl = container.querySelector<HTMLElement>('#join-success')!;
  const btn = container.querySelector<HTMLButtonElement>('#join-btn')!;
  const usernameEl = container.querySelector<HTMLInputElement>('#join-username')!;
  const passwordEl = container.querySelector<HTMLInputElement>('#join-password')!;
  const confirmEl = container.querySelector<HTMLInputElement>('#join-confirm')!;
  // Das Auge an beiden Passwortfeldern (utils/auth-ui.js): ein NEUES Passwort
  // tippte man hier zweimal blind.
  const eye = { show: t('login.showPassword'), hide: t('login.hidePassword') };
  wirePasswordToggle(passwordEl, eye);
  wirePasswordToggle(confirmEl, eye);
  const usernameHint = container.querySelector<HTMLElement>('#join-username-hint')!;
  const displayNameEl = container.querySelector<HTMLInputElement>('#join-display-name')!;
  const displayNameHint = container.querySelector<HTMLElement>('#join-display-name-hint')!;
  wireLinks(container);

  const show = (el: HTMLElement, msg: string) => { el.textContent = msg; el.hidden = false; };
  // Der Fokus wandert in die Fehlermeldung, damit auch sehende Tastaturnutzer
  // sie bemerken und nicht nur Screenreader über role="alert" (wie login/index.ts).
  const fail = (msg: string) => { show(errorEl, msg); errorEl.focus(); };
  // Ein toter Token macht das Formular sinnlos: nur die Meldung bleibt stehen -
  // und der Weg hinaus. KEINE SACKGASSE (Critique R21, a1; D15): die Meldung
  // sagt, was zu tun ist ("bitte um einen neuen"), und wer schon ein Konto hat,
  // findet die Anmeldung betont wie nach falschen Zugangsdaten (login/index.ts).
  //
  // DIE TOTE EINLADUNG IST DER ZUSTAND DER SEITE (Critique R22, D19). Der
  // Titel sagte weiter "Konto einrichten", der Ausweg war eine Textzeile, und
  // ein fehlender und ein ungueltiger Link sprachen zwei verschiedene Saetze
  // fuer dieselbe Lage. Jetzt nennt der Titel die ungueltige Einladung, EIN
  // Satz sagt, was zu tun ist, und "Zur Anmeldung" ist der Primaerknopf.
  const dead = () => {
    container.querySelector<HTMLElement>('#join-title')!.textContent = t('join.invalidTitle');
    show(errorEl, t('join.invalidToken'));
    form.hidden = true;
    intro.hidden = true;
    container.querySelector<HTMLElement>('#join-login')!.hidden = true;
    const toLogin = container.querySelector<HTMLAnchorElement>('#join-to-login')!;
    toLogin.hidden = false;
    toLogin.focus();
  };
  // Voruebergehend (429, Netz, Server): die Einladung kann gelten - Titel und
  // Rueckweg bleiben, nur das Formular ist zu, bis die Vorschau antwortet.
  const unknown = (msg: string) => {
    fail(msg);
    form.hidden = true;
    intro.hidden = true;
    container.querySelector('#join-login')?.classList.add('auth-form__forgot--emphasis');
  };

  if (!token) { dead(); return; }

  // Bis die Vorschau da ist, steht noch nicht fest, ob und mit welchen Vorgaben
  // die Einladung gilt.
  btn.disabled = true;
  let preview: InvitePreview | undefined;
  try {
    preview = (await auth.previewInvite(token))?.data;
  } catch {
    // Nur `valid: false` heißt "Token unbrauchbar". Ein Rate-Limit (429), ein
    // Serverfehler oder eine abgerissene Verbindung sind vorübergehend, und wer
    // dann "Einladung ungültig" liest, wirft einen intakten Link weg. Das
    // Formular bleibt trotzdem zu: ohne Vorschau sind die Vorgaben unbekannt.
    unknown(t('join.previewFailed'));
    return;
  }
  if (!preview?.valid) { dead(); return; }
  btn.disabled = false;
  // DIE EINLADUNG NENNT, WER EINLAEDT (Critique R24, G6-Zugang-P3-1): "Du
  // wurdest zu Yuvomi eingeladen" sagte weder wer noch wohin - und trug den
  // Produktnamen auch dort, wo ein Haushalt seinen eigenen Namen gesetzt hat.
  // Jetzt Person und Name der App, wie ihn die Marke darueber zeigt.
  if (preview.invited_by) {
    intro.textContent = t('join.introNamed', { name: preview.invited_by, app: getStoredAppName() });
  }

  // Was die Einladung vorgibt, steht fest: der Server nimmt ohnehin ihre Werte.
  // Das Feld wird deshalb schreibgeschützt UND sichtbar als vorgegeben markiert -
  // ein Feld, das aussieht wie ein Eingabefeld und keins annimmt, ist eine Falle.
  const fix = (field: HTMLInputElement, hint: HTMLElement, value: string) => {
    field.value = value;
    field.readOnly = true;
    field.classList.add('input--fixed');
    hint.hidden = false;
  };
  // Mit SSO als einzigem Anmeldeweg vergibt die Annahme kein Passwort (#847).
  // Zwei Pflichtfelder, deren Inhalt der Server verwirft, waeren schlimmer als
  // keine: der Eingeladene daechte, er haette eines gesetzt.
  const passwordRequired = preview.password_required !== false;
  if (!passwordRequired) {
    for (const id of ['#join-password-group', '#join-confirm-group']) {
      const group = container.querySelector<HTMLElement>(id);
      if (group) group.hidden = true;
    }
    for (const id of ['#join-password', '#join-confirm']) {
      const field = container.querySelector<HTMLInputElement>(id);
      if (field) { field.required = false; field.value = ''; }
    }
  }

  if (preview.username) fix(usernameEl, usernameHint, preview.username);
  if (preview.display_name) fix(displayNameEl, displayNameHint, preview.display_name);
  (preview.username ? displayNameEl : usernameEl).focus();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    hideAuthError(form, errorEl);
    const username = usernameEl.value.trim();
    const displayName = displayNameEl.value.trim();
    const password = passwordEl.value;
    const confirm = confirmEl.value;

    // DIE MELDUNG STEHT AM FELD, DER FOKUS AUCH (Critique R24 G6-Zugang-P2-1):
    // wie Anmeldung und Einrichtung (showAuthError). Bis R24 stand sie im
    // Kasten ueber dem Formular, der Fokus auf dem Kasten, das Feld blieb grau.
    if (!username) { showAuthError(errorEl, t('join.usernameRequired'), usernameEl); return; }
    if (!USERNAME_PATTERN.test(username)) { showAuthError(errorEl, t('join.usernameInvalid'), usernameEl); return; }
    if (displayName.length > MAX_DISPLAY_NAME) { showAuthError(errorEl, t('join.displayNameTooLong'), displayNameEl); return; }
    if (passwordRequired) {
      // Wie der Server (normalizePassword): auf macOS/Firefox kommen Umlaute als
      // NFD an und zählen roh doppelt, nach NFC bleibt weniger übrig (#608).
      if (password.normalize('NFC').length < 8) { showAuthError(errorEl, t('join.tooShort'), passwordEl); return; }
      if (password !== confirm) { showAuthError(errorEl, t('join.mismatch'), confirmEl); return; }
    }

    btn.disabled = true;
    try {
      await auth.acceptInvite({
        token, username, display_name: displayName,
        ...(passwordRequired ? { password } : {}),
      });
      form.hidden = true;
      intro.hidden = true;
      show(successEl, t('join.success'));
      setTimeout(() => navigate('/login'), 1500);
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (status === 409) {
        showAuthError(errorEl, t('join.usernameTaken'), usernameEl);
        btn.disabled = false;
        return;
      }
      // Ein 400 kann die Einladung meinen oder die Eingabe. Die Vorschau sagt,
      // welches von beidem: nur bei totem Token das Formular ausblenden, sonst
      // sperrte eine abgelehnte Eingabe den Eingeladenen dauerhaft aus.
      // Scheitert die Rückfrage selbst, gilt der Token als intakt: ein 429 darf
      // nicht dieselbe Wirkung haben wie ein abgelaufener Link.
      if (status === 400) {
        const stillValid = await auth.previewInvite(token).then((r: { data?: InvitePreview } | null) => r?.data?.valid).catch(() => true);
        if (!stillValid) { dead(); return; }
      }
      fail(t('join.error'));
      btn.disabled = false;
    }
  });
}
