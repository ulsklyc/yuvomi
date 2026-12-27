/**
 * Saving the subscription dialog: logo file, validation and the write.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { api } from '/api.js';
import { beginModalOpen, closeModal, captureModalContext } from '/components/modal.js';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { isDateInputValid, parseDateInput, t } from '/i18n.js';
import { parseAmountInput } from '/utils/money.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import type { MissedAnswer } from '/components/missed-dates-choice.ts';
import { pageOwner, state } from '../state.ts';
import { readOnly } from '../common.ts';
import { isCompleted } from '../dates.ts';
import { reload } from '../data.ts';
import { PageProblem, errorText, reportError, selectedMetaGone } from '../errors.ts';
import { offerCurrentAccounts, offerCurrentMeta } from './fields.ts';
import { missedPaymentsChoice } from './missed-payments.ts';
import { openEarlierPaymentsDialog } from './earlier-payments.ts';
import type { ApiErrorLike, Subscription } from '../types.ts';

/** Ein Datumsfeld (yuvomi-datepicker): sein `value` ist der ISO-Tag. */
type DatePickerField = HTMLElement & { value: string };

/** Ein Eintrag fuer reportFieldErrors: Feld und Meldung (wie components/form-feedback.ts). */
type FieldProblem = [Element | null | undefined, string];

/**
 * Die Pruefwerte des Betragsfelds. amountFieldError liest `precision` aus dem
 * Code, der JSDoc in amount-field.js nennt es nicht.
 */
type AmountCheck = {
  sign: 'nonNegative';
  original: number | string | null;
  originalCurrency: string | null;
  precision: boolean;
};

/* Muss dem accept-Attribut des Logo-Felds entsprechen (test/test-image-picker.js
 * hält beide deckungsgleich). Bewusst NICHT pickCroppedImage() (#901): ein Logo
 * lebt von Transparenz und darf SVG sein - der Zuschnitt gibt immer ein
 * 256-px-JPEG zurück und zerstörte beides. */
const LOGO_ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

export async function fileToDataUrl(file: File | null): Promise<string | null> {
  if (!file) return null;
  if (!LOGO_ACCEPTED_TYPES.includes(file.type)) throw new PageProblem(t('subscriptions.logoTypeError'));
  if (file.size > 500000) throw new PageProblem(t('subscriptions.logoTooLarge'));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    // Roh weitergereicht war das der ProgressEvent - `err.message` im Toast
    // des Aufrufers zeigte dann `undefined`.
    reader.onerror = () => reject(new PageProblem(t('documents.fileReadError')));
    reader.readAsDataURL(file);
  });
}

export async function saveSubscription(panel: HTMLElement, existing: Subscription | null, searchedLogoData: string | null = null) {
  if (readOnly()) return;
  const dateInput = panel.querySelector<DatePickerField>('#subscription-next-date')!;
  const currencyInput = panel.querySelector<HTMLSelectElement>('#subscription-currency')!;
  // Alle Feldfehler auf einmal, Fokus aufs erste im Bild (Critique R19): bis
  // hierher brach die Pruefung beim ersten ab, ein Fehler je Klick.
  const fieldErrors: FieldProblem[] = [];
  const nextDateValid = isDateInputValid(dateInput.value);
  if (!nextDateValid) {
    // Fehler am Feld statt als ortloser Toast (geteiltes Muster, Critique P1).
    fieldErrors.push([dateInput, t('subscriptions.invalidDate')]);
  }
  if (!currencyInput.value) {
    // Seit R24 eine Wahl im Suffix des Betrags - leer kann sie nur ein
    // Nachbau sein; die Meldung steht dann an ihr.
    fieldErrors.push([currencyInput, t('subscriptions.currencyRequired')]);
  }
  // Ende-Bedingung (#594): nur das aktive Zusatzfeld liefert einen Wert.
  const endType = panel.querySelector<HTMLSelectElement>('#subscription-end-type')!.value;
  const staysCompleted = isCompleted(existing) && !panel.querySelector<HTMLInputElement>('#subscription-enabled')!.checked;
  let endDate = null;
  let occurrenceCount = null;
  if (endType === 'on_date') {
    const endDateInput = panel.querySelector<DatePickerField>('#subscription-end-date')!;
    if (!isDateInputValid(endDateInput.value)) {
      fieldErrors.push([endDateInput, t('subscriptions.invalidDate')]);
    } else {
      endDate = parseDateInput(endDateInput.value);
      // Dieselbe Regel wie der Server (endConfigErrors), vor dem Absenden und am
      // Feld statt als Toast (Review-Runde 1 zu #2010). Ein abgeschlossenes Abo
      // mit Enddatum steht immer nach seinem Ende: wer es wieder aufnimmt,
      // braucht ein spaeteres. Bleibt es abgeschlossen, gilt der Vergleich nicht.
      if (nextDateValid && !staysCompleted && endDate < parseDateInput(dateInput.value)) {
        fieldErrors.push([endDateInput, t('subscriptions.errorEndBeforeNextPayment')]);
      }
    }
  } else if (endType === 'after_count') {
    const countInput = panel.querySelector<HTMLInputElement>('#subscription-end-count')!;
    const count = Number(countInput.value);
    if (!Number.isInteger(count) || count < 1) {
      fieldErrors.push([countInput, t('subscriptions.endCountInvalid')]);
    } else if (!staysCompleted && count <= Number(existing?.occurrences_done || 0)) {
      fieldErrors.push([countInput, t('subscriptions.errorOccurrenceCountTooLow')]);
    }
    occurrenceCount = count;
  }
  // Der Betrag als TEXT (D1): "1.200" unter de ist abgewiesen und benannt,
  // nie still 1,2. Ein Bestandsbetrag neben dem Raster bleibt unangetastet
  // speicherbar (`original`), ein neuer nicht. Ohne Waehrung gibt es kein
  // Raster - dann meldet fuer die Stellen nur das Waehrungsfeld. Leer meldet
  // `constraintErrors` unten (Pflichtfeld).
  const amountInput = panel.querySelector<HTMLInputElement>('#subscription-amount');
  const targetCurrency = currencyInput.value.trim().toUpperCase();
  const amountProblem = amountFieldError(amountInput, targetCurrency || state.settings.base_currency, {
    sign: 'nonNegative',
    original: existing?.amount ?? null,
    originalCurrency: existing?.currency ?? null,
    precision: Boolean(targetCurrency),
  } as AmountCheck);
  if (amountProblem) fieldErrors.push(amountProblem);
  // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/modal.js).
  // Was die eigenen Pruefungen oben schon nennen, steht nicht doppelt.
  for (const entry of constraintErrors(panel.querySelector<HTMLFormElement>('#subscription-form'))) {
    if (!fieldErrors.some(([field]) => field === entry[0])) fieldErrors.push(entry);
  }
  if (reportFieldErrors(fieldErrors)) return;

  const submit = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
  submit.disabled = true;
  // Automatic renewal with a date before today asks first (#1233); cancelled, the form stays open.
  let missed: MissedAnswer | undefined;
  try {
    missed = await missedPaymentsChoice({
      auto_renew: panel.querySelector<HTMLInputElement>('#subscription-auto-renew')!.checked,
      enabled: panel.querySelector<HTMLInputElement>('#subscription-enabled')!.checked,
      book_expense: panel.querySelector<HTMLInputElement>('#subscription-book-expense')!.checked,
      next_payment_date: parseDateInput(dateInput.value),
      billing_cycle: panel.querySelector<HTMLSelectElement>('#subscription-cycle')!.value,
      cycle_interval: Number(panel.querySelector<HTMLInputElement>('#subscription-interval')!.value),
      end_date: endDate,
      occurrence_count: occurrenceCount,
    }, existing);
  } finally {
    submit.disabled = false;
  }
  if (missed === null || readOnly()) return;
  submit.disabled = true;
  // Der Dialog und die Seite dieser Handlung, vor jeder Anfrage gemerkt (reportError).
  const dialog = captureModalContext();
  const owner = pageOwner();
  try {
    const file = panel.querySelector<HTMLInputElement>('#subscription-logo')!.files![0];
    const logoData = searchedLogoData || (file ? await fileToDataUrl(file) : existing?.logo_data || null);
    const payload: Record<string, unknown> = {
      name: panel.querySelector<HTMLInputElement>('#subscription-name')!.value.trim(),
      description: panel.querySelector<HTMLInputElement>('#subscription-description')!.value.trim() || null,
      amount: parseAmountInput(panel.querySelector<HTMLInputElement>('#subscription-amount')!.value),
      currency: panel.querySelector<HTMLSelectElement>('#subscription-currency')!.value.trim().toUpperCase(),
      billing_cycle: panel.querySelector<HTMLSelectElement>('#subscription-cycle')!.value,
      cycle_interval: Number(panel.querySelector<HTMLInputElement>('#subscription-interval')!.value),
      next_payment_date: parseDateInput(dateInput.value),
      reminder_days: Number(panel.querySelector<HTMLInputElement>('#subscription-reminder')!.value),
      reminder_enabled: panel.querySelector<HTMLInputElement>('#subscription-reminder-enabled')!.checked,
      auto_renew: panel.querySelector<HTMLInputElement>('#subscription-auto-renew')!.checked,
      category_id: Number(panel.querySelector<HTMLInputElement>('#subscription-category')!.value) || null,
      payment_method_id: Number(panel.querySelector<HTMLInputElement>('#subscription-method')!.value) || null,
      website_url: existing?.website_url || null,
      brand_color: panel.querySelector<HTMLInputElement>('#subscription-color')!.value,
      logo_data: logoData,
      notes: panel.querySelector<HTMLTextAreaElement>('#subscription-notes')!.value.trim() || null,
      // Konto/Benutzername des Dienstes (#1004) - unverschluesselt und
      // absichtlich KEIN Passwortfeld; die Grenze steht in docs/SCOPE.md.
      account_username: panel.querySelector<HTMLInputElement>('#subscription-account')!.value.trim() || null,
      enabled: panel.querySelector<HTMLInputElement>('#subscription-enabled')!.checked,
      book_expense: panel.querySelector<HTMLInputElement>('#subscription-book-expense')!.checked,
      end_type: endType,
      end_date: endDate,
      occurrence_count: occurrenceCount,
    };
    if (missed) payload.missed = missed;
    // Konto und Sichtbarkeit nur, wenn der Dialog sie zeigt (#1277, #1701):
    // ohne Kontofeld bleibt das Konto des Abos stehen, im geteilten Modus
    // entscheidet der Server die Sichtbarkeit.
    const accountSelect = panel.querySelector<HTMLSelectElement>('#subscription-account-id');
    if (accountSelect) payload.account_id = Number(accountSelect.value) || null;
    const visibilitySelect = state.meta.budget_mode === 'personal' ? panel.querySelector<HTMLSelectElement>('#subscription-visibility') : null;
    if (visibilitySelect) payload.visibility = visibilitySelect.value === 'private' ? 'private' : 'shared';
    // Read before the dialog closes (#1056).
    const addHistory = payload.book_expense === true && panel.querySelector<HTMLInputElement>('#subscription-add-history')!.checked;
    const saved: { data: Subscription } = existing
      ? await api.put(`/budget/subscriptions/${existing.id}`, payload)
      : await api.post('/budget/subscriptions', payload);
    // Nur DIESEN Dialog: einen inzwischen geoeffneten anderen laesst die
    // spaete Antwort stehen (#1997).
    await closeModal({ force: true, context: dialog });
    // Aborted by any dialog opened from now on, and by leaving the page.
    const history = addHistory ? beginModalOpen() : null;
    if (await reloadAfterSave(() => reload(undefined, { motion: true, owner }))) refocusAfterRender();
    showToast(t(existing ? 'subscriptions.savedToast' : 'subscriptions.addedToast'), 'success');
    if (history && !history.aborted) openEarlierPaymentsDialog(saved.data);
  } catch (err) {
    const goneSelect = selectedMetaGone(err);
    if (goneSelect) {
      showToast(errorText(err), 'danger');
      await offerCurrentMeta(panel, goneSelect, (err as ApiErrorLike).data!.reason, owner);
      return;
    }
    if ((err as ApiErrorLike)?.data?.reason === 'subscriptions_account_not_found') {
      showToast(errorText(err), 'danger');
      await offerCurrentAccounts(panel, owner);
      return;
    }
    reportError(err, { owner, dialog });
  } finally {
    submit.disabled = false;
  }
}
