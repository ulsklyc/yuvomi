/**
 * The dialog to add or edit a subscription.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { closeModal, openModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, fieldDefault, foreign, imageSource } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { todayKey } from '/shared/date.ts';
import { CURRENCY_CODES } from '/shared/currency-codes.ts';
import { amountFieldHtml, setAmountCurrency } from '/utils/amount-field.ts';
import { mediaPickerBadgeHtml } from '/utils/media-picker.ts';
import { toggleRowHtml, formSwitchRowHtml } from '/components/toggle-row.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { intervalSentenceHtml } from '/utils/interval-sentence.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { SUBSCRIPTION_COLOR_DEFAULT, dialogBody, readOnly } from '../common.ts';
import { DEFAULT_REMINDER_DAYS, isCompleted } from '../dates.ts';
import { errorText } from '../errors.ts';
import { deleteSubscription } from '../actions.ts';
import { accountFieldHtml, metaComboboxMarkup, subscriptionColorOptions, visibilityFieldHtml, wireAccountField, wireCombobox } from './fields.ts';
import { openLogoPickerModal } from './logo-picker.ts';
import { fileToDataUrl, saveSubscription } from './subscription-save.ts';
import { openSubscriptionReadView } from './read-view.ts';
import type { Subscription } from '../types.ts';

/** The fields behind "Weitere Angaben": organisation and service. */
function advancedFieldsMarkup(subscription: Subscription | null) {
  return html`
      <section class="subscription-form__section">
        <h3 class="subscription-form__title">${t('subscriptions.organizationDetails')}</h3>
        ${visibilityFieldHtml(subscription)}
        <div class="subscription-form__organization-grid">
          ${metaComboboxMarkup('subscription-category', subscription?.category_id || '')}
          ${metaComboboxMarkup('subscription-method', subscription?.payment_method_id || '')}
          <div class="form-group subscription-form__color">
            <span class="form-label" id="subscription-color-label">${t('subscriptions.brandColorLabel')}</span>
            ${foreign(colorPickerHtml({ id: 'subscription-color', value: subscription?.brand_color || SUBSCRIPTION_COLOR_DEFAULT, labelledBy: 'subscription-color-label', options: subscriptionColorOptions() }))}
          </div>
        </div>
      </section>

      <section class="subscription-form__section">
        <h3 class="subscription-form__title">${t('subscriptions.serviceDetails')}</h3>
        <div class="form-group">
          <label class="form-label" for="subscription-account">${t('subscriptions.accountUsernameLabel')}</label>
          <input class="form-input" type="text" id="subscription-account" maxlength="200"
                 autocomplete="off" spellcheck="false" ${fieldDefault(subscription?.account_username || '')}>
          <p class="form-hint">${t('subscriptions.accountUsernameHint')}</p>
        </div>
        <div class="form-group">
          <label class="form-label" for="subscription-notes">${t('subscriptions.notesLabel')}</label>
          <textarea class="form-input" id="subscription-notes" rows="3" .defaultValue=${subscription?.notes || ''}></textarea>
        </div>
      </section>`;
}

/** Without booking, renewing only moves the date (#3788). */
const autoRenewHintKey = (booked: boolean) => (booked ? 'subscriptions.autoRenewHint' : 'subscriptions.autoRenewHintUnbooked');

/** The form of the dialog; `advancedOpen` opens "Weitere Angaben" when it holds a value off the defaults. */
function subscriptionFormMarkup(subscription: Subscription | null, { edit, formCurrency, formCycle, initialLogo, initialName, advancedOpen }: {
  edit: boolean; formCurrency: string; formCycle: string; initialLogo: string; initialName: string; advancedOpen: boolean;
}) {
  return html`
    <form id="subscription-form" class="subscription-form" novalidate>
      <section class="subscription-form__section subscription-form__identity">
        ${/* DAS LOGO IST EIN BEDIENELEMENT (Critique R24 G4-Budget-P3-3,
             Baustein `.media-picker`): die Kachel IST die Dateiwahl, das
             Abzeichen an ihrer Ecke sagt es - "Logo hochladen" als zweite
             Beschriftung darunter ist weg. "Logo finden" bleibt eine eigene
             Handlung (Suche im Netz), als ruhiger Knopf darunter. */ nothing}
        <div class="subscription-logo-tools">
          <span class="media-picker">
            <button type="button" class="subscription-logo-picker" id="subscription-logo-button" aria-label="${t('subscriptions.logoLabel')}">
              <span id="subscription-logo-preview">
                ${initialLogo
                  ? html`<img ${imageSource(initialLogo)} alt="">`
                  : html`<strong>${initialName.slice(0, 2).toUpperCase() || '+'}</strong>`}
              </span>
            </button>
            ${foreign(mediaPickerBadgeHtml())}
          </span>
          <input class="sr-only" id="subscription-logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"
                 aria-label="${t('subscriptions.logoLabel')}" tabindex="-1">
          <button class="btn btn--secondary btn--sm subscription-find-logo-btn" type="button" id="subscription-find-logo">
            <i data-lucide="scan-search" aria-hidden="true"></i>${t('subscriptions.findLogo')}
          </button>
        </div>
        <div class="subscription-form__identity-fields">
          <div class="form-group">
            <label class="form-label" for="subscription-name">${t('subscriptions.nameLabel')}${foreign(REQUIRED_MARK)}</label>
            <input class="form-input" id="subscription-name" maxlength="200" required ${fieldDefault(initialName)}>
          </div>
          <div class="form-group">
            <label class="form-label" for="subscription-description">${t('subscriptions.descriptionLabel')}</label>
            <input class="form-input" id="subscription-description" maxlength="5000" ${fieldDefault(subscription?.description || '')}>
          </div>
        </div>
      </section>

      <section class="subscription-form__section">
        <h3 class="subscription-form__title">${t('subscriptions.billingDetails')}</h3>
        <div class="subscription-form__billing-grid">
          ${/* DIE WAEHRUNG STEHT IM BETRAG (R22 D9, Critique R24
               G4-Budget-P1-1): bis R24 eine eigene Such-Combobox mit Lupe
               ("EUR · Euro") neben dem Betrag. Jetzt die Wahl als Code im
               Suffix des Felds, derselbe Baustein wie Ausgabe und Serie. */ nothing}
          <div class="form-group">
            <label class="form-label" for="subscription-amount">${t('subscriptions.amountLabel')}${foreign(REQUIRED_MARK)}</label>
            ${foreign(amountFieldHtml({ id: 'subscription-amount', currency: formCurrency, value: subscription?.amount ?? '', currencies: CURRENCY_CODES as string[], currencyId: 'subscription-currency', currencyName: 'currency' }))}
          </div>
          ${/* DER ZYKLUS IST EIN SATZ (Critique R24 G4-Budget-P3-3): "Alle [1] [Monat]"
               statt "Abrechnungszyklus" als Suchfeld und daneben "Alle" ueber einer
               nackten 1 (utils/interval-sentence.ts). Die Woerter der Wahl folgen der
               Zahl und kommen aus dem Satz der Einheit (S4, F1). */ nothing}
          <div class="form-group subscription-form__cycle">
            <span class="form-label" id="subscription-cycle-label">${t('subscriptions.billingCycleLabel')}</span>
            ${foreign(intervalSentenceHtml({
              units: { id: 'subscription-cycle', options: state.meta.billing_cycles, selected: formCycle },
              labelledBy: 'subscription-cycle-label',
              count: subscription?.cycle_interval || 1,
              countHtml: `<input class="form-input" id="subscription-interval" type="number" min="1" max="365" step="1" inputmode="numeric" value="${Number(subscription?.cycle_interval || 1)}" aria-labelledby="subscription-cycle-label">`,
            }))}
          </div>
          ${/* DIE NAECHSTE ZAHLUNG GEHOERT ZUR ABRECHNUNG (Critique R24
               G4-Budget-P3-3): sie hing unter dem Erinnerungs-Schalter, weit
               weg von Betrag und Turnus, aus denen sie folgt. */ nothing}
          <div class="form-group subscription-form__next">
            <label class="form-label" for="subscription-next-date">${t('subscriptions.nextPaymentLabel')}${foreign(REQUIRED_MARK)}</label>
            <yuvomi-datepicker id="subscription-next-date" type="date" required
                   value="${subscription?.next_payment_date || todayKey()}"></yuvomi-datepicker>
            ${isCompleted(subscription) ? html`<p class="form-hint" id="subscription-next-date-hint">${t('subscriptions.nextPaymentCompletedHint')}</p>` : nothing}
          </div>
        </div>
        ${/* Zwei Entscheidungen (#3788): laeuft es, und wird es gebucht. */ nothing}
        ${foreign(formSwitchRowHtml({
          label: t('subscriptions.enabledLabel'), checked: subscription?.enabled !== false,
          hint: t('subscriptions.enabledHint'), hintId: 'subscription-enabled-hint', attrs: { id: 'subscription-enabled' },
        }))}
        ${foreign(formSwitchRowHtml({
          label: t('subscriptions.bookExpenseLabel'), checked: subscription?.book_expense !== false,
          hint: t('subscriptions.bookExpenseHint'), hintId: 'subscription-book-expense-hint', attrs: { id: 'subscription-book-expense' },
        }))}
        <div id="subscription-booking-fields" ?hidden=${subscription?.book_expense === false}>
          ${accountFieldHtml(subscription)}
          ${foreign(formSwitchRowHtml({
            label: t('subscriptions.historySwitch'), hint: t('subscriptions.historySwitchHint'), hintId: 'subscription-add-history-hint',
            attrs: { id: 'subscription-add-history' },
          }))}
        </div>
      </section>

      <section class="subscription-form__section">
        <h3 class="subscription-form__title">${t('subscriptions.renewalDetails')}</h3>
        ${foreign(formSwitchRowHtml({
          label: t('subscriptions.autoRenewLabel'), hint: t(autoRenewHintKey(subscription?.book_expense !== false)), hintId: 'subscription-auto-renew-hint',
          checked: Boolean(subscription?.auto_renew),
          attrs: { id: 'subscription-auto-renew' },
        }))}
        ${foreign(toggleRowHtml({
          label: t('subscriptions.reminderEnabledLabel'), control: 'switch',
          checked: subscription?.reminder_enabled !== false,
          attrs: { id: 'subscription-reminder-enabled' },
        }))}
        <div class="form-group">
          <label class="form-label" for="subscription-reminder">${t('subscriptions.reminderDaysLabel')}</label>
          <input class="form-input" id="subscription-reminder" type="number" min="0" max="365" step="1" ${fieldDefault(String(subscription?.reminder_days ?? DEFAULT_REMINDER_DAYS))} ?disabled=${subscription?.reminder_enabled === false}>
        </div>
        <div class="form-group">
          <label class="form-label" for="subscription-end-type">${t('subscriptions.endLabel')}</label>
          <select class="form-input" id="subscription-end-type">
            <option value="never">${t('subscriptions.endNever')}</option>
            <option value="on_date">${t('subscriptions.endOnDate')}</option>
            <option value="after_count">${t('subscriptions.endAfterCount')}</option>
          </select>
        </div>
        <div class="form-grid-2">
          <div class="form-group" id="subscription-end-date-field" ?hidden=${subscription?.end_type !== 'on_date'}>
            <label class="form-label" for="subscription-end-date">${t('subscriptions.endDateLabel')}</label>
            <yuvomi-datepicker id="subscription-end-date" type="date"
                   value="${subscription?.end_date || ''}"></yuvomi-datepicker>
          </div>
          <div class="form-group" id="subscription-end-count-field" ?hidden=${subscription?.end_type !== 'after_count'}>
            <label class="form-label" for="subscription-end-count">${t('subscriptions.endCountLabel')}</label>
            <input class="form-input" id="subscription-end-count" type="number" min="1" max="1200" step="1" ${fieldDefault(String(subscription?.occurrence_count ?? ''))}>
          </div>
        </div>
      </section>

      ${advancedSectionMarkup(advancedFieldsMarkup(subscription), { open: advancedOpen, hint: t('subscriptions.moreDetailsHint') })}
      <div class="modal-panel__footer subscriptions-modal-footer">
        ${edit ? html`<button type="button" class="btn btn--danger-outline" id="subscription-delete"
                aria-label="${t('common.deleteNamed', { name: subscription!.name })}">
          <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
        </button>` : nothing}
        <button class="btn btn--secondary" type="button" id="subscription-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" type="submit">${edit ? t('common.save') : t('common.add')}</button>
      </div>
    </form>
  `;
}

/** Wires the open dialog: logo, comboboxes, fields that follow each other, delete and save. */
function wireSubscriptionForm(panel: HTMLElement, subscription: Subscription | null) {
  wireColorPicker(panel);
  let searchedLogoData: string | null = null;
  const logoPreview = panel.querySelector<HTMLElement>('#subscription-logo-preview')!;
  const showLogo = (data: string | null) => {
    draw(logoPreview, data
      ? html`<img ${imageSource(data)} alt="">`
      : html`<strong>${panel.querySelector<HTMLInputElement>('#subscription-name')!.value.slice(0, 2).toUpperCase() || '+'}</strong>`);
  };
  // Die Kachel oeffnet die Dateiwahl (media-picker): das Feld selbst ist
  // versteckt und nicht im Tab-Lauf.
  panel.querySelector<HTMLButtonElement>('#subscription-logo-button')!.addEventListener('click', () => panel.querySelector<HTMLInputElement>('#subscription-logo')!.click());
  // Ein Abo darf 0 kosten (Gratis-Tarif, Server prüft amount >= 0): das
  // Speichern prueft deshalb mit `sign: 'nonNegative'`.
  panel.querySelector<HTMLSelectElement>('#subscription-currency')!.addEventListener('change', (event: Event) => {
    setAmountCurrency(panel.querySelector<HTMLInputElement>('#subscription-amount'), (event.target as HTMLSelectElement).value);
  });
  wireCombobox(panel, 'subscription-category');
  wireCombobox(panel, 'subscription-method');
  wireAccountField(panel);
  // Account and earlier payments belong to the booking (#3788).
  const bookExpense = panel.querySelector<HTMLInputElement>('#subscription-book-expense')!;
  bookExpense.addEventListener('change', () => {
    panel.querySelector<HTMLElement>('#subscription-booking-fields')!.hidden = !bookExpense.checked;
    panel.querySelector<HTMLElement>('#subscription-auto-renew-hint')!.textContent = t(autoRenewHintKey(bookExpense.checked));
  });
  const visibility = panel.querySelector<HTMLSelectElement>('#subscription-visibility');
  visibility?.addEventListener('change', () => {
    panel.querySelector<HTMLElement>('#subscription-visibility-hint')!.textContent = t(`subscriptions.visibilityHint_${visibility!.value}`);
  });
  const reminderEnabled = panel.querySelector<HTMLInputElement>('#subscription-reminder-enabled')!;
  reminderEnabled.addEventListener('change', () => {
    panel.querySelector<HTMLInputElement>('#subscription-reminder')!.disabled = !reminderEnabled.checked;
  });
  // Ende-Bedingung (#594): das passende Zusatzfeld ein-/ausblenden.
  const endTypeSelect = panel.querySelector<HTMLSelectElement>('#subscription-end-type')!;
  endTypeSelect.value = subscription?.end_type || 'never';
  const syncEndFields = () => {
    panel.querySelector<HTMLElement>('#subscription-end-date-field')!.hidden = endTypeSelect.value !== 'on_date';
    panel.querySelector<HTMLElement>('#subscription-end-count-field')!.hidden = endTypeSelect.value !== 'after_count';
  };
  endTypeSelect.addEventListener('change', syncEndFields);
  syncEndFields();
  panel.querySelector<HTMLButtonElement>('#subscription-cancel')!.addEventListener('click', closeModal as () => void);
  // EINE ZEILENBEDIENUNG (R14 P8): Loeschen steht hier im Fuss, nicht mehr
  // als Papierkorb an der Zeile. Erst schliessen, dann fragen - die
  // Rueckfrage steht dann nicht ueber einem offenen Formular.
  panel.querySelector<HTMLButtonElement>('#subscription-delete')?.addEventListener('click', () => {
    closeModal({ force: true });
    void deleteSubscription(subscription!);
  });
  panel.querySelector<HTMLInputElement>('#subscription-logo')!.addEventListener('change', async (event: Event) => {
    const file = (event.target as HTMLInputElement).files![0];
    if (!file) return;
    try {
      searchedLogoData = await fileToDataUrl(file);
      showLogo(searchedLogoData);
    } catch (err) {
      (event.target as HTMLInputElement).value = '';
      showToast(errorText(err), 'danger');
    }
  });
  panel.querySelector<HTMLInputElement>('#subscription-name')!.addEventListener('input', () => {
    if (!logoPreview.querySelector('img')) showLogo(null);
  });
  panel.querySelector<HTMLButtonElement>('#subscription-find-logo')!.addEventListener('click', async () => {
    openLogoPickerModal(panel, subscription?.website_url || panel.querySelector<HTMLInputElement>('#subscription-name')!.value.trim(), (logoData) => {
      searchedLogoData = logoData;
      showLogo(searchedLogoData);
      showToast(t('subscriptions.logoFound'), 'success');
    });
  });
  panel.querySelector<HTMLFormElement>('#subscription-form')!.addEventListener('submit', async (event: Event) => {
    event.preventDefault();
    await saveSubscription(panel, subscription, searchedLogoData);
  });
}

export function openSubscriptionModal(subscription: Subscription | null = null) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg entfaellt ganz, ein
  // bestehendes Abo geht als Leseansicht auf (P1-Muster wie openNoteModal).
  if (readOnly()) {
    if (subscription) openSubscriptionReadView(subscription);
    return;
  }
  const edit = Boolean(subscription);
  // Jedes Abo trägt seine eigene Währung; das Betragsfeld richtet sich danach
  // und wird beim Wechsel der Währungs-Combobox nachgezogen.
  const formCurrency = subscription?.currency || state.settings.base_currency;
  const formCycle = subscription?.billing_cycle || 'monthly';
  const initialLogo = subscription?.logo_data || '';
  const initialName = subscription?.name || '';

  // Sekundärfelder: Organisation + Service hinter „Weitere Einstellungen".
  // Beim Bearbeiten automatisch geöffnet, falls bereits Werte abseits der Defaults gesetzt sind.
  const advancedOpen = edit && (
    !!subscription!.category_id
    || !!subscription!.payment_method_id
    || (!!subscription!.brand_color && subscription!.brand_color !== SUBSCRIPTION_COLOR_DEFAULT)
    || !!subscription!.notes
    || (state.meta.budget_mode === 'personal' && subscription!.visibility === 'private')
  );

  const content = subscriptionFormMarkup(subscription, { edit, formCurrency, formCycle, initialLogo, initialName, advancedOpen });
  openModal({
    staged: !edit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: edit ? t('subscriptions.editTitle') : t('subscriptions.addTitle'),
    initialFocus: edit ? 'edit' : 'first-field',
    mount: dialogBody(content),
    size: 'lg',
    onSave(panel: HTMLElement) {
      wireSubscriptionForm(panel, subscription);
    },
  });
}
