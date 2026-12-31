/**
 * Module: account sheet, password card
 * Purpose: the form "change password": its rules, its card and its events. A saved password
 *          signs other devices out and drops the passkeys, so their cards are drawn anew.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts, /settings/components.ts,
 *          /settings/passkeys.ts, /settings/sign-in-changes.ts, ./common.ts.
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { reportFieldError, reportFieldErrors } from '/components/form-feedback.ts';
import { settingRowTemplate } from '/settings/components.ts';
import { renderPasskeyCard } from '/settings/passkeys.ts';
import { renderSignInChanges } from '/settings/sign-in-changes.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { foreign, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SettingsUser } from '/settings/registry.ts';
import { clearError, showError, type ApiFailure } from './common.ts';

/** Mindestlaenge des neuen Passworts, wie server/auth.js (Zeichen der NFC-Form). */
const PASSWORD_MIN_LENGTH = 8;

/**
 * Was am Passwortformular fehlt oder nicht passt, als `[feld, schluessel]` -
 * alle Probleme zugleich, damit reportFieldErrors sie an ihre Felder stellt.
 * @returns {Array<['current'|'next'|'confirm', string]>}
 */
export function passwordProblems(current: string, next: string, confirm: string) {
  const problems: Array<['current' | 'next' | 'confirm', string]> = [];
  if (!current) problems.push(['current', 'common.required']);
  if (!next) problems.push(['next', 'common.required']);
  else if (next.normalize('NFC').length < PASSWORD_MIN_LENGTH) problems.push(['next', 'settings.passwordTooShort']);
  if (!confirm) problems.push(['confirm', 'common.required']);
  else if (next !== confirm) problems.push(['confirm', 'settings.passwordMismatch']);
  return problems;
}

/** Die Absage des Servers, die ans Feld "Aktuelles Passwort" gehoert, oder null. */
export function passwordRefusalKey(err: unknown) {
  return (err as ApiFailure | null | undefined)?.data?.reason === 'wrong_password' ? 'settings.currentPasswordWrong' : null;
}

/**
 * Die Karte "Passwort aendern" - nur fuer ein Konto, das ein Passwort HAT
 * (#1703). Ein per Single Sign-on angelegtes Konto traegt nur den Platzhalter;
 * das Formular verlangte von ihm das aktuelle Passwort, das es nicht gibt, und
 * konnte nie gelingen. Woran es haengt, sagt GET /auth/me (`sso_only`).
 *
 * Fehlt die Angabe (Antwort aus dem Speicher, /me nicht erreichbar), bleibt
 * die Karte stehen wie bisher: weggelassen wird sie nur auf ein
 * ausdrueckliches `true`. Ein Konto mit Passwort behaelt sie, verknuepft oder
 * nicht.
 */
export function passwordCard(user: SettingsUser | null | undefined): Markup {
  if (user?.sso_only === true) return nothing;
  return html`
    <div class="settings-card">
      <h3 class="settings-card__title">${t('settings.changePassword')}</h3>
      <p class="form-hint" id="password-passkeys-hint">${t('passkeys.passwordChangeWarning')}</p>
      <form id="password-form" class="settings-form" novalidate>
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('settings.currentPasswordLabel'), labelFor: 'current-password', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="password" id="current-password" autocomplete="current-password" aria-describedby="password-error password-passkeys-hint" required>`,
          })}
          ${settingRowTemplate({
            label: t('settings.newPasswordLabel'), labelFor: 'new-password', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="password" id="new-password" autocomplete="new-password" minlength="8" aria-describedby="password-error" required>`,
          })}
          ${settingRowTemplate({
            label: t('settings.confirmPasswordLabel'), labelFor: 'confirm-password', labelExtra: foreign(REQUIRED_MARK), field: true,
            control: html`<input class="form-input" type="password" id="confirm-password" autocomplete="new-password" minlength="8" aria-describedby="password-error" required>`,
          })}
        </div>
        <div id="password-error" class="form-error" role="alert" hidden></div>
        <div class="settings-form-actions">
          <button type="submit" class="btn btn--primary">${t('settings.savePassword')}</button>
        </div>
      </form>
    </div>
  `;
}

export function bindPassword(container: HTMLElement) {
  const passwordForm = container.querySelector<HTMLFormElement>('#password-form');
  passwordForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const passwordError = container.querySelector<HTMLElement>('#password-error');
    clearError(passwordError);

    const currentInput = container.querySelector<HTMLInputElement>('#current-password')!;
    const newInput = container.querySelector<HTMLInputElement>('#new-password')!;
    const confirmInput = container.querySelector<HTMLInputElement>('#confirm-password')!;
    const currentPassword = currentInput.value;
    const newPassword = newInput.value;
    const confirmPassword = confirmInput.value;
    const inputs = { current: currentInput, next: newInput, confirm: confirmInput };
    if (reportFieldErrors(passwordProblems(currentPassword, newPassword, confirmPassword)
      .map(([field, key]) => [inputs[field], t(key)]))) return;

    const submitButton = passwordForm.querySelector<HTMLButtonElement>('[type="submit"]')!;
    submitButton.disabled = true;
    try {
      await api.patch('/auth/me/password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      passwordForm.reset();
      // Wie "Auf anderen Geraeten abmelden": der Server beendet die
      // angemeldeten Geraete und den offenen Kopplungscode mit.
      passwordForm.dispatchEvent(new CustomEvent('other-sessions-ended', { bubbles: true }));
      const passkeyCard = container.querySelector<HTMLElement>('#passkeys-card');
      if (passkeyCard) {
        passkeyCard.replaceChildren();
        await renderPasskeyCard(passkeyCard, () => renderSignInChanges(container.querySelector<HTMLElement>('#sign-in-changes')));
      }
      void renderSignInChanges(container.querySelector<HTMLElement>('#sign-in-changes'));
      showToast(t('settings.passwordSavedToast'), 'success');
    } catch (error) {
      // Ein falsches aktuelles Passwort ist ein 400 mit Grund (server/auth.js),
      // kein 401 mehr: die Sitzung bleibt, die Eingaben auch, und der Satz
      // steht am Feld. Alles andere sagt die Karte, nie im Text des Servers.
      const atField = passwordRefusalKey(error);
      if (atField) {
        reportFieldError(currentInput, t(atField));
        currentInput.select?.();
      } else {
        showError(passwordError, errorSentence(error));
      }
    } finally {
      submitButton.disabled = false;
    }
  });
}
