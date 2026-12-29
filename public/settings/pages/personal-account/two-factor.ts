/**
 * Module: account sheet, two-factor card
 * Purpose: the second factor of the own account: off, being set up, on; the recovery codes
 *          and the question for a code before a change. Every step draws the card anew.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /utils/lit-draw.ts, ./common.ts.
 */
import { html, nothing } from 'lit-html';
import { auth } from '/api.js';
import { t } from '/i18n.js';
import { reportFieldError } from '/components/form-feedback.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { draw, imageSource, type Markup } from '/utils/lit-draw.ts';
import { clearError, showError, type ApiFailure } from './common.ts';

export type TwoFactorState = { enabled: boolean; pending?: boolean; recovery_remaining: number; required: boolean };
type TwoFactorSetup = { secret: string; uri: string; qr: string };
type TwoFactorTexts = { title: string; lead: string; confirm: string; danger?: boolean };

/**
 * Zwei-Faktor-Anmeldung (#672).
 *
 * Drei Zustaende in einer Karte: aus, in Einrichtung, an. Die Einrichtung wird
 * bewusst nicht in einen Dialog gelegt - der QR-Code will nebenher offen
 * bleiben, waehrend man in einer zweiten App den Code abliest.
 */
export function twoFactorCard(state: TwoFactorState | null): Markup {
  if (!state) return nothing;

  const body = state.enabled
    ? html`
      <p class="form-hint settings-2fa__status settings-2fa__status--on">
        <i data-lucide="shield-check" aria-hidden="true"></i>
        <span>${t('settings.twoFactorActive')}</span>
      </p>
      <p class="form-hint settings-2fa__note">${t('settings.twoFactorRecoveryLeft', { count: state.recovery_remaining })}</p>
      ${state.recovery_remaining === 0
        ? html`<p class="form-error settings-2fa__note" role="status">${t('settings.twoFactorNoRecoveryLeft')}</p>`
        : nothing}
      <div class="settings-form-actions settings-2fa__actions">
        <button type="button" class="btn btn--secondary" id="two-factor-regenerate">${t('settings.twoFactorNewCodes')}</button>
        ${state.required
          ? nothing
          : html`<button type="button" class="btn btn--danger-outline" id="two-factor-disable">${t('settings.twoFactorDisable')}</button>`}
      </div>
      ${state.required ? html`<p class="form-hint settings-2fa__note">${t('settings.twoFactorRequiredByHousehold')}</p>` : nothing}
    `
    : html`
      <p class="form-hint">${t('settings.twoFactorHint')}</p>
      ${state.required ? html`<p class="form-error settings-2fa__note" role="status">${t('settings.twoFactorRequiredSetUpNow')}</p>` : nothing}
      <div class="settings-form-actions settings-2fa__actions">
        <button type="button" class="btn btn--secondary" id="two-factor-start">${t('settings.twoFactorSetUp')}</button>
      </div>
    `;

  return html`
    <div class="settings-card" id="two-factor-card">
      <h3 class="settings-card__title">${t('settings.twoFactorTitle')}</h3>
      ${body}
      <div id="two-factor-error" class="form-error settings-2fa__note" role="alert" hidden></div>
    </div>
  `;
}

/**
 * Der Einrichtungsschritt: QR-Bild, Geheimnis zum Abtippen, Code-Eingabe.
 * @param {HTMLElement} card
 * @param {{ secret: string, uri: string, qr: string }} setup
 */
function renderTwoFactorSetup(card: HTMLElement, setup: TwoFactorSetup) {
  // Das Geheimnis wird in Vierergruppen gezeigt: 32 Zeichen am Stueck tippt
  // niemand fehlerfrei ab, und abtippen muss, wer die Kamera nicht nutzen kann.
  const grouped = setup.secret.replace(/(.{4})/g, '$1 ').trim();

  draw(card, html`
    <h3 class="settings-card__title">${t('settings.twoFactorTitle')}</h3>
    <ol class="settings-2fa__steps">
      <li>${t('settings.twoFactorStepScan')}</li>
      <li>${t('settings.twoFactorStepEnter')}</li>
    </ol>
    <div class="settings-2fa__qr">
      <img ${imageSource(setup.qr)} alt="${t('settings.twoFactorQrAlt')}" width="222" height="222">
    </div>
    <p class="form-hint">${t('settings.twoFactorManualHint')}</p>
    <p class="settings-2fa__secret"><code>${grouped}</code></p>
    <form id="two-factor-enable-form" class="settings-form" novalidate>
      <div class="form-group form-field">
        <label class="form-label" for="two-factor-code">${t('settings.twoFactorCodeLabel')}</label>
        <input class="form-input settings-2fa__code" type="text" id="two-factor-code"
               inputmode="numeric" autocomplete="one-time-code" spellcheck="false"
               maxlength="8" required aria-describedby="two-factor-error">
      </div>
      <div id="two-factor-error" class="form-error" role="alert" hidden></div>
      <div class="settings-form-actions">
        <button type="button" class="btn btn--secondary" id="two-factor-cancel">${t('common.cancel')}</button>
        <button type="submit" class="btn btn--primary">${t('settings.twoFactorConfirm')}</button>
      </div>
    </form>
  `);
  card.querySelector<HTMLInputElement>('#two-factor-code')?.focus();
}

/**
 * Die Wiederherstellungscodes. Sie stehen genau hier und genau einmal - danach
 * kennt der Server nur noch ihre Hashes. Deshalb kein beilaeufiger Hinweis,
 * sondern ein eigener Schritt, den man bestaetigen muss.
 *
 * @param {HTMLElement} card
 * @param {string[]} codes
 * @param {() => void} onDone
 */
function renderRecoveryCodes(card: HTMLElement, codes: string[], onDone: () => void) {
  draw(card, html`
    <h3 class="settings-card__title">${t('settings.twoFactorRecoveryTitle')}</h3>
    <p class="form-hint">${t('settings.twoFactorRecoveryLead')}</p>
    <ul class="settings-2fa__codes">
      ${codes.map((code) => html`<li><code>${code}</code></li>`)}
    </ul>
    <div class="settings-form-actions settings-2fa__actions">
      <button type="button" class="btn btn--secondary" id="two-factor-copy">${t('settings.twoFactorCopyCodes')}</button>
      <button type="button" class="btn btn--secondary" id="two-factor-download">${t('settings.twoFactorDownloadCodes')}</button>
      <button type="button" class="btn btn--primary" id="two-factor-done">${t('settings.twoFactorCodesSaved')}</button>
    </div>
    <p class="form-hint settings-2fa__note" id="two-factor-copy-status" role="status"></p>
  `);

  const status = card.querySelector<HTMLElement>('#two-factor-copy-status')!;

  card.querySelector('#two-factor-copy')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      status.textContent = t('settings.twoFactorCopied');
    } catch {
      // Ohne Zwischenablage-Recht bleibt der sichtbare Text der Weg - die Codes
      // stehen ja oben. Ein Fehlerbanner waere hier groesser als das Problem.
      status.textContent = t('settings.twoFactorCopyFailed');
    }
  });

  card.querySelector('#two-factor-download')?.addEventListener('click', () => {
    const blob = new Blob([`${codes.join('\n')}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'yuvomi-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  });

  card.querySelector('#two-factor-done')?.addEventListener('click', onDone);
}

/**
 * Fragt einen zweiten Faktor ab, bevor eine Handlung ihn verlangt (Abschalten,
 * neue Codes). Bewusst kein Passwort: OIDC-Konten haben keins, und gegen eine
 * gekaperte Sitzung hilft nur der Faktor selbst.
 *
 * @param {HTMLElement} card
 * @param {{ title: string, lead: string, confirm: string, danger?: boolean }} texts
 * @param {(code: string) => Promise<void>} onConfirm
 * @param {() => void} onCancel
 */
function askForCode(card: HTMLElement, texts: TwoFactorTexts, onConfirm: (code: string) => Promise<void>, onCancel: () => void) {
  draw(card, html`
    <h3 class="settings-card__title">${texts.title}</h3>
    <p class="form-hint">${texts.lead}</p>
    <form id="two-factor-confirm-form" class="settings-form settings-2fa__form" novalidate>
      <div class="form-group form-field">
        <label class="form-label" for="two-factor-confirm-code">${t('settings.twoFactorCodeOrRecoveryLabel')}</label>
        <input class="form-input settings-2fa__code" type="text" id="two-factor-confirm-code"
               inputmode="text" autocomplete="one-time-code" spellcheck="false"
               maxlength="24" required aria-describedby="two-factor-error">
      </div>
      <div id="two-factor-error" class="form-error" role="alert" hidden></div>
      <div class="settings-form-actions">
        <button type="button" class="btn btn--secondary" id="two-factor-cancel">${t('common.cancel')}</button>
        <button type="submit" class="btn ${texts.danger ? 'btn--danger' : 'btn--primary'}">${texts.confirm}</button>
      </div>
    </form>
  `);

  const form  = card.querySelector<HTMLFormElement>('#two-factor-confirm-form')!;
  const input = card.querySelector<HTMLInputElement>('#two-factor-confirm-code')!;
  const error = card.querySelector<HTMLElement>('#two-factor-error');
  input.focus();

  card.querySelector('#two-factor-cancel')?.addEventListener('click', onCancel);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(error);
    const code = input.value.trim();
    if (!code) {
      reportFieldError(input, t('settings.twoFactorCodeMissing'));
      return;
    }
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    button.disabled = true;
    try {
      await onConfirm(code);
    } catch (err) {
      button.disabled = false;
      // Ein falscher Code gehoert ans Feld, alles andere (Bremse, Haushaltspflicht)
      // an die Karte.
      if ((err as ApiFailure | null | undefined)?.data?.reason === 'invalid_code') reportFieldError(input, twoFactorErrorText(err));
      else showError(error, twoFactorErrorText(err));
      input.select();
    }
  });
}

/**
 * Uebersetzt einen Fehler der 2FA-Routen. Der Server nennt den Grund in
 * `reason`, damit die Oberflaeche nicht am englischen Text hangeln muss.
 * @param {any} err
 * @returns {string}
 */
function twoFactorErrorText(err: unknown) {
  if ((err as ApiFailure | null | undefined)?.status === 429) return t('settings.twoFactorTooManyAttempts');
  const reason = (err as ApiFailure | null | undefined)?.data?.reason;
  if (reason === 'invalid_code') return t('settings.twoFactorInvalidCode');
  if (reason === 'required')     return t('settings.twoFactorRequiredByHousehold');
  if (reason === 'not_enabled')  return t('settings.twoFactorNotEnabled');
  // Ein zweiter Tab hat sie inzwischen eingeschaltet, oder die Einrichtung ist
  // abgelaufen (#1909): beides behebt nur ein neuer Anlauf.
  if (reason === 'already_enabled')  return t('settings.twoFactorAlreadyEnabled');
  if (reason === 'no_pending_setup') return t('settings.twoFactorSetupExpired');
  return errorSentence(err, 'settings.twoFactorGenericError');
}

/**
 * Haengt die Karte an ihre Schaltflaechen. Jeder Schritt zeichnet die Karte neu,
 * statt Felder ein- und auszublenden - so gibt es zu jedem Zeitpunkt genau eine
 * sichtbare Handlung und keinen halb ausgefuellten Zwischenstand.
 *
 * @param {HTMLElement} container
 * @param {() => Promise<void>} reload  zeichnet die Seite neu
 * @param {() => void} [onChanged]  zeichnet den Verlauf der Anmeldewege neu,
 *   sobald der Server eine Aenderung gebucht hat (#3002) - nicht erst, wenn die
 *   Wiederherstellungscodes geschlossen sind
 */
export function bindTwoFactor(container: HTMLElement, reload: () => Promise<void>, onChanged: () => void = () => {}) {
  const card = container.querySelector<HTMLElement>('#two-factor-card');
  if (!card) return;
  const error = card.querySelector<HTMLElement>('#two-factor-error');

  card.querySelector('#two-factor-start')?.addEventListener('click', async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    clearError(error);
    button.disabled = true;
    try {
      const { data } = await auth.setupTwoFactor();
      renderTwoFactorSetup(card, data);
      bindSetupForm(card, reload, onChanged);
    } catch (err) {
      button.disabled = false;
      showError(error, twoFactorErrorText(err));
    }
  });

  card.querySelector('#two-factor-disable')?.addEventListener('click', () => {
    askForCode(card, {
      title:   t('settings.twoFactorDisableTitle'),
      lead:    t('settings.twoFactorDisableLead'),
      confirm: t('settings.twoFactorDisable'),
      danger:  true,
    }, async (code) => {
      await auth.disableTwoFactor(code);
      await reload();
    }, () => { reload(); });
  });

  card.querySelector('#two-factor-regenerate')?.addEventListener('click', () => {
    askForCode(card, {
      title:   t('settings.twoFactorNewCodes'),
      lead:    t('settings.twoFactorNewCodesLead'),
      confirm: t('settings.twoFactorNewCodes'),
    }, async (code) => {
      const { data } = await auth.regenerateRecoveryCodes(code);
      onChanged();
      renderRecoveryCodes(card, data.recovery_codes, () => { reload(); });
    }, () => { reload(); });
  });
}

/**
 * Das Formular des Einrichtungsschritts.
 * @param {HTMLElement} card
 * @param {() => Promise<void>} reload
 * @param {() => void} [onChanged]  wie bei bindTwoFactor
 */
function bindSetupForm(card: HTMLElement, reload: () => Promise<void>, onChanged: () => void = () => {}) {
  const form  = card.querySelector<HTMLFormElement>('#two-factor-enable-form')!;
  const input = card.querySelector<HTMLInputElement>('#two-factor-code')!;
  const error = card.querySelector<HTMLElement>('#two-factor-error');

  card.querySelector('#two-factor-cancel')?.addEventListener('click', () => { reload(); });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError(error);
    const code = input.value.trim();
    if (!code) {
      reportFieldError(input, t('settings.twoFactorCodeMissing'));
      return;
    }
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    button.disabled = true;
    try {
      const { data } = await auth.enableTwoFactor(code);
      // Neu gezeichnet wird erst, wenn die Wiederherstellungscodes zu sind; die
      // Geraete hat der Server schon jetzt abgemeldet.
      form.dispatchEvent(new CustomEvent('other-sessions-ended', { bubbles: true }));
      onChanged();
      renderRecoveryCodes(card, data.recovery_codes, () => { reload(); });
    } catch (err) {
      button.disabled = false;
      // Ein falscher Code gehoert ans Feld, alles andere (Bremse, Haushaltspflicht)
      // an die Karte.
      if ((err as ApiFailure | null | undefined)?.data?.reason === 'invalid_code') reportFieldError(input, twoFactorErrorText(err));
      else showError(error, twoFactorErrorText(err));
      input.select();
    }
  });
}
