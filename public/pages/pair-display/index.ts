/**
 * Modul: Kopplungsseite fuer ein Wandtablett (#1208)
 * Zweck: Den Kopplungscode entgegennehmen und gegen das Geraete-Credential
 *        tauschen. Danach ist dieses Geraet ein Display.
 * Abhaengigkeiten: /api.js, /sw-register.ts, /i18n.js, /utils/lit-draw.ts, /utils/auth-ui.ts,
 *                  /utils/friendly-error.ts, /shell/navigation.ts, /utils/account-storage.ts
 *
 * SIE BRAUCHT KEINE ANMELDUNG, UND ZWAR AUS DEMSELBEN GRUND WIE /login: ein
 * frisch aufgehaengtes Tablett hat nichts, womit es sich ausweisen koennte. Was
 * es hat, ist ein Code, den ein Mensch ihm aus den Einstellungen eintippt.
 *
 * WAS DIE SEITE NICHT TUT: sie zeigt kein Ergebnis-Geheimnis, sie merkt sich
 * nichts, und sie hat keinen zweiten Weg. Das Credential kommt als httpOnly-
 * Cookie zurueck - dieses Skript bekommt es nie zu sehen, und genau das ist der
 * Punkt. Nach dem Tausch fuehrt der Weg auf die Uebersicht, und von da an ist
 * das Tablett ein Display.
 *
 * Gezeichnet mit lit-html (docs/frontend-templates.md); der Kopf
 * kommt als Template aus utils/auth-ui.ts.
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { clearApiCache } from '/sw-register.ts';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { authHero, flagField, showAuthError } from '/utils/auth-ui.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { navigate } from '/shell/navigation.ts';
import { dropDeviceChoices } from '/utils/account-storage.ts';

// Die Laenge des Kopplungscodes (server/services/display-accounts.js CODE_LENGTH).
const PAIR_CODE_LENGTH = 10;

function wireLinks(container: HTMLElement) {
  container.querySelectorAll<HTMLAnchorElement>('a[data-link]').forEach((a) =>
    a.addEventListener('click', (e) => { e.preventDefault(); navigate(a.getAttribute('href')!); }));
}

export async function render(container: HTMLElement) {
  dropDeviceChoices();
  draw(container, html`
    <main class="auth-page" id="main-content">
      ${/* DIE MARKE WIE AUF JEDER AUTH-SEITE (R23 S10, Critique G6 P3
            "Kopfvarianten"): Einladung und Reset tragen sie ueber der Karte,
            die Kopplung stand als einzige ohne. */ ''}
      ${authHero({ heading: false })}
      <div class="auth-card card card--padded">
        <h1 class="auth-card__title">${t('pairDisplay.title')}</h1>
        <p class="auth-card__intro">${t('pairDisplay.intro')}</p>
        <form id="pair-form" class="auth-form" autocomplete="off" novalidate>
          <div class="form-group">
            <label class="form-label" for="pair-code">${t('pairDisplay.codeLabel')}</label>
            <input class="form-input" type="text" id="pair-code" required
                   autocapitalize="characters" autocorrect="off" spellcheck="false"
                   inputmode="text" maxlength="14" />
            <p class="form-hint">${t('pairDisplay.codeHint')}</p>
            ${/* DER FEHLER STEHT AM FELD (Critique R22, D19): beide Meldungen
                  meinen den Code - sie standen als Banner unter dem Formular,
                  und das Feld selbst zeigte keinen Fehler. */ ''}
            <div id="pair-error" class="form-error" role="alert" tabindex="-1" hidden></div>
          </div>
          <div class="form-group">
            <label class="form-label" for="pair-label">${t('pairDisplay.labelLabel')}</label>
            <input class="form-input" type="text" id="pair-label" maxlength="120" />
            <p class="form-hint">${t('pairDisplay.labelHint')}</p>
          </div>
          <button type="submit" class="btn btn--primary auth-form__submit">${t('pairDisplay.submit')}</button>
        </form>
        ${/* Der Weg zurueck (D19): wer hier ohne Code landet oder ein
              Mitglieds-Geraet meint, kam bisher nur ueber die Adresszeile weg. */ ''}
        <p class="auth-form__forgot"><a href="/login" data-link>${t('forgotPassword.backToLogin')}</a></p>
      </div>
    </main>
  `);

  const form = container.querySelector<HTMLFormElement>('#pair-form')!;
  const errorEl = container.querySelector<HTMLElement>('#pair-error')!;
  wireLinks(container);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errorEl.hidden = true;
    const codeEl = container.querySelector<HTMLInputElement>('#pair-code')!;
    const code = codeEl.value.trim();
    const label = container.querySelector<HTMLInputElement>('#pair-label')!.value.trim();
    // KEINE BROWSER-BLASE (Critique R21): `novalidate`; das leere Pflichtfeld
    // sagt das eine Fehlerfeld der Seite, und das Feld traegt den Bezug.
    if (!code) {
      showAuthError(errorEl, t('pairDisplay.codeRequired'), codeEl);
      return;
    }
    // DIE LAENGE VOR DEM VERSUCH (R23 S10, Critique G1 P3). Der Code hat zehn
    // Zeichen (Leerzeichen und Bindestriche zaehlen nicht, wie am Server,
    // normalizePairingCode). Ein vertippter Code ging bis zum Server und kam
    // als "gilt nicht" zurueck - und kostete einen der fuenf Versuche.
    if (code.replace(/[\s-]/g, '').length !== PAIR_CODE_LENGTH) {
      showAuthError(errorEl, t('pairDisplay.codeLength'), codeEl);
      return;
    }
    const btn = form.querySelector<HTMLButtonElement>('[type=submit]')!;
    btn.disabled = true;
    try {
      await api.post('/displays/pair', { code, label: label || null });
      // DER OFFLINE-CACHE MUSS WEG, BEVOR NEU GELADEN WIRD. Wer ein Tablett
      // koppelt, auf dem vorher ein Mitglied angemeldet war, wechselt hier den
      // Nutzer - und der Service Worker haelt Antworten von `/dashboard`,
      // `/tasks` und `/calendar` nach Request-URL vor und liefert sie aus, wenn
      // das Netz fehlt. Ohne dieses Leeren bekaeme das eingeschraenkte Display
      // im Offline-Fall die privaten Daten der Person, die das Geraet vorher
      // benutzt hat. Abmelden und Sitzungsende tun dasselbe und aus demselben
      // Grund (api.js, router.ts).
      // GEWARTET, NICHT NUR ABGESCHICKT: das Neuladen unten darf erst
      // losgehen, wenn der Worker den Cache wirklich geleert hat.
      await clearApiCache();
      // Ein voller Neuaufbau statt einer Navigation im Router: das Cookie ist
      // gerade erst entstanden, und alles, was die App ueber „wer bin ich"
      // schon im Speicher hat, stammt von davor.
      window.location.href = '/';
    } catch (err) {
      // Der Server unterscheidet unbekannt, abgelaufen und schon benutzt
      // bewusst nicht - diese Seite tut es also auch nicht. Ein 400 ist der
      // Code; alles andere (Bremse, Netz, Server) ist nicht seine Schuld und
      // bekommt seinen eigenen Satz - nie den englischen Text des Servers.
      const codeEl = container.querySelector<HTMLInputElement>('#pair-code')!;
      const status = (err as { status?: number } | null)?.status;
      if (status === 400) flagField(codeEl, errorEl);
      errorEl.textContent = status === 400 ? t('pairDisplay.failed') : errorSentence(err);
      errorEl.hidden = false;
      btn.disabled = false;
      (status === 400 ? codeEl : errorEl).focus();
    }
  });
}
