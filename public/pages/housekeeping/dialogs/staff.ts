/**
 * The staff profile dialog (create and edit).
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api, auth } from '/api.js';
import { t } from '/i18n.js';
import { birthDateControlHtml, wireBirthDateField } from '/utils/birth-date.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html, nothing } from 'lit-html';
import { draw, fieldDefault, foreign, namedImage } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { openModal, closeModal, captureModalContext, dialogInitialFocus } from '/components/modal/index.ts';
import { btnLoading, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { parseAmountInput, amountToInput } from '/utils/money.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { USER_COLOR_DEFAULT } from '/utils/color.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { avatarFace, dialogBody } from '../common.ts';
import { mayManageWorkers } from '../access.ts';
import { loadData, reportWriteError } from '../data.ts';
import { openStaffReadModal } from './staff-read.ts';
import { renderStaff } from '../views/staff.ts';
import type { HousekeepingWorker } from '../types.ts';

export function openStaffModal(worker: HousekeepingWorker | null, content: HTMLElement | null, options: { afterSave?: () => unknown } = {}) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg entfaellt ganz, eine
  // bestehende Person geht als Leseansicht auf (wie `openNoteModal()`).
  if (!mayManageWorkers()) {
    if (worker) openStaffReadModal(worker);
    return;
  }
  const item: Partial<HousekeepingWorker> = worker || {};
  state.workerAvatar = item.avatar_data ?? null;
  openModal({
    title: item.id ? t('housekeeping.editWorker') : t('housekeeping.addWorker'),
    initialFocus: dialogInitialFocus(Boolean(item.id)),
    size: 'lg',
    mount: dialogBody(html`
      <form id="housekeeping-worker-form" class="housekeeping-worker-form" novalidate>
        <input type="hidden" name="id" ${fieldDefault(String(item.id || ''))}>
        <div class="housekeeping-profile-editor">
          <button class="housekeeping-avatar housekeeping-avatar--lg" type="button" id="housekeeping-avatar-btn"
                  style="background:${item.avatar_color || 'var(--module-housekeeping)'}" aria-label="${t('housekeeping.profilePicture')}">
            ${avatarFace(item.avatar_data, item.display_name || '', item.display_name || 'HK')}
          </button>
          <input class="sr-only" type="file" id="housekeeping-avatar-file" accept="image/png,image/jpeg,image/webp"
                 aria-label="${t('housekeeping.profilePicture')}" tabindex="-1">
          <div class="housekeeping-profile-editor__fields">
            <label class="housekeeping-field">
              <span>${t('housekeeping.workerName')}${foreign(REQUIRED_MARK)}</span>
              <input name="display_name" required maxlength="128" ${fieldDefault(item.display_name || '')}>
            </label>
            <label class="housekeeping-field">
              <span>${t('housekeeping.workerUsername')}</span>
              <input name="username" maxlength="64" autocomplete="off" ${fieldDefault(item.username || '')}>
            </label>
          </div>
        </div>
        ${/* NAME UND ABRECHNUNG OBEN, DER REST BENANNT DAHINTER (Critique R24,
              G2-Haushaltshilfe-P2-1). Fuenfzehn Felder standen offen in drei
              Spalten mit versetzten Zeilen (Telefon/E-Mail gegen Geburtstag),
              829 von 900px hoch. Was eine Haushaltshilfe ausmacht, ist wer sie
              ist und wie sie bezahlt wird - das steht oben. Kontakt,
              Geburtstag, Farben und Notizen liegen hinter "Weitere Angaben",
              beim Bearbeiten offen, sobald eines davon einen Wert traegt
              (DESIGN.md D4, dieselbe Regel wie die Buchung im Budget). */ nothing}
        <div class="housekeeping-form-grid housekeeping-form-grid--wide housekeeping-billing">
          <label class="housekeeping-field">
            <span>${t('housekeeping.rateType')}</span>
            <select name="rate_type">
              <option value="daily" ?selected=${!item.rate_type || item.rate_type === 'daily'}>${t('housekeeping.rateDaily')}</option>
              <option value="hourly" ?selected=${item.rate_type === 'hourly'}>${t('housekeeping.rateHourly')}</option>
              <option value="none" ?selected=${item.rate_type === 'none'}>${t('housekeeping.rateNone')}</option>
            </select>
          </label>
          <label class="housekeeping-field" id="housekeeping-field-daily-rate" ?hidden=${item.rate_type === 'none'}>
            <span>${t('housekeeping.dailyRate')}</span>
            <input name="daily_rate" ${amountAttrs(state.currency, item.daily_rate ?? 0)}>
          </label>
          <label class="housekeeping-field" id="housekeeping-field-hourly-rate" ?hidden=${item.rate_type !== 'hourly'}>
            <span>${t('housekeeping.hourlyRate')}</span>
            <input name="hourly_rate" ${amountAttrs(state.currency, item.hourly_rate ?? 0)}>
          </label>
          <label class="housekeeping-field" id="housekeeping-field-payment-schedule" ?hidden=${item.rate_type === 'none'}>
            <span>${t('housekeeping.paymentSchedule')}</span>
            <select name="payment_schedule">
              <option value="daily" ?selected=${item.payment_schedule === 'daily'}>${t('housekeeping.scheduleDaily')}</option>
              <option value="twice_monthly" ?selected=${item.payment_schedule === 'twice_monthly'}>${t('housekeeping.scheduleTwiceMonthly')}</option>
              <option value="monthly" ?selected=${!item.payment_schedule || item.payment_schedule === 'monthly'}>${t('housekeeping.scheduleMonthly')}</option>
            </select>
          </label>
        </div>
        ${advancedSectionMarkup(html`
        <div class="housekeeping-form-grid housekeeping-form-grid--pair">
          <label class="housekeeping-field">
            <span>${t('housekeeping.workerPhone')}</span>
            <input name="phone" type="tel" autocomplete="tel" ${fieldDefault(item.phone || '')}>
          </label>
          <label class="housekeeping-field">
            <span>${t('housekeeping.workerEmail')}</span>
            <input name="email" type="email" autocomplete="email" ${fieldDefault(item.email || '')}>
          </label>
        </div>
        <div class="housekeeping-field">
          <span id="housekeeping-worker-birth-date-label">${t('housekeeping.workerBirthDate')}</span>
          ${foreign(birthDateControlHtml({
            id: 'housekeeping-worker-birth-date',
            value: item.birth_date || '',
            yearUnknown: item.birth_year_unknown,
          }))}
        </div>
        <div class="housekeeping-field housekeeping-field--color">
          <span id="housekeeping-calendar-color-label">${t('housekeeping.calendarColor')}</span>
          ${foreign(colorPickerHtml({ name: 'calendar_color', value: item.calendar_color || USER_COLOR_DEFAULT, labelledBy: 'housekeeping-calendar-color-label' }))}
        </div>
        <div class="housekeeping-field housekeeping-field--color">
          <span id="housekeeping-profile-color-label">${t('housekeeping.profileColor')}</span>
          ${foreign(colorPickerHtml({ name: 'avatar_color', value: item.avatar_color || USER_COLOR_DEFAULT, labelledBy: 'housekeeping-profile-color-label' }))}
        </div>
        <label class="housekeeping-field">
          <span>${t('housekeeping.workerNotes')}</span>
          <textarea name="notes" rows="3" maxlength="5000" .defaultValue=${item.notes || ''}></textarea>
        </label>`, {
          hint: t('housekeeping.workerMoreHint'),
          open: Boolean(item.id && (item.phone || item.email || item.birth_date || item.notes)),
        })}
        <div class="modal-panel__footer">
          <button class="btn btn--secondary" type="button" data-action="close-modal">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit">${item.id ? t('common.save') : t('common.add')}</button>
        </div>
      </form>
    `),
    onSave: (panel: HTMLElement) => {
      wireColorPicker(panel);
      // Geburtstag ohne Jahr wie im Geburtstags-Editor (#2095).
      const workerBirthField = panel.querySelector('#housekeeping-worker-birth-date')
        ? wireBirthDateField(panel, 'housekeeping-worker-birth-date')
        : null;
      panel.querySelector<HTMLFormElement>('#housekeeping-worker-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!mayManageWorkers()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement))) return;
        const form = event.currentTarget as HTMLFormElement;
        const fields = form.elements as HTMLFormControlsCollection & Record<string, HTMLInputElement>;
        // Der Satz als TEXT (D1): "1.200" unter de ist abgewiesen und am Feld
        // benannt, nie still 1,2. Ein Bestandssatz neben dem Raster bleibt
        // unangetastet speicherbar, ein neu eingegebener Wert nicht.
        const isHourly = fields.rate_type.value === 'hourly';
        const rateField = isHourly ? fields.hourly_rate : fields.daily_rate;
        const rateOriginal = isHourly ? item.hourly_rate : item.daily_rate;
        // Nur der Satz zum gewählten Tarif-Typ zählt. Der andere wird unten
        // trotzdem mitgesendet - dort geht der gespeicherte Wert raus, nicht
        // eine liegengebliebene Eingabe: wer 12,5 als Tagessatz tippt und dann
        // auf Stundensatz umstellt, schriebe sonst den ungeprüften Rest weg.
        const inactiveField = isHourly ? fields.daily_rate : fields.hourly_rate;
        const inactiveOriginal = isHourly ? item.daily_rate : item.hourly_rate;
        if (inactiveField) inactiveField.value = amountToInput(inactiveOriginal ?? 0, state.currency);
        // Ohne Abrechnung (#1704) zaehlt kein Satz: geprueft wird keiner, gesendet 0.
        const unbilled = fields.rate_type.value === 'none';
        if (!unbilled && reportFieldErrors([
          amountFieldError(rateField, state.currency, { sign: 'nonNegative', original: rateOriginal ?? null }),
        ])) return;
        const workerBirth = workerBirthField?.read() ?? { date: null, yearUnknown: false, complete: true };
        if (workerBirth.yearUnknown && !workerBirth.complete) {
          showToast(t('birthdays.yearlessIncomplete'), 'warning');
          return;
        }
        const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
        const stopLoading = submit ? btnLoading(submit) : () => {};
        const modalContext = captureModalContext();
        try {
          await api.post('/housekeeping/worker', {
            // Die ID als Zahl (#2810): Ziffern-Text nimmt der Server nur noch als Altform.
            id: Number(fields.id.value) || null,
            display_name: fields.display_name.value.trim(),
            username: fields.username.value.trim() || null,
            phone: fields.phone.value.trim() || null,
            email: fields.email.value.trim() || null,
            birth_date: workerBirth.date || null,
            birth_year_unknown: workerBirth.yearUnknown,
            daily_rate: unbilled ? 0 : parseAmountInput(fields.daily_rate.value) ?? 0,
            rate_type: fields.rate_type.value,
            hourly_rate: unbilled ? 0 : parseAmountInput(fields.hourly_rate?.value) ?? 0,
            payment_schedule: fields.payment_schedule.value,
            calendar_color: fields.calendar_color.value,
            avatar_color: fields.avatar_color.value,
            avatar_data: state.workerAvatar,
            notes: fields.notes.value.trim() || null,
          });
          // Eine neue Kraft kann ein Modul mitlesen: `othersCanRead` neu holen.
          await auth.me().catch(() => {});
          showToast(t('housekeeping.workerSavedToast'), 'success');
          await reloadAfterSave(() => loadData());
          closeModal({ force: true, context: modalContext });
          if (typeof options.afterSave === 'function') options.afterSave();
          else renderStaff(content!);
        } catch (err) {
          stopLoading();
          await reportWriteError(err);
        }
      });
    },
  });

  const panel = document.querySelector<HTMLElement>('.modal-panel');

  wireRateFields(panel);

  const avatarFile = panel?.querySelector<HTMLInputElement>('#housekeeping-avatar-file');
  const avatarButton = panel?.querySelector<HTMLButtonElement>('#housekeeping-avatar-btn');
  avatarButton?.addEventListener('click', () => avatarFile?.click());
  avatarFile?.addEventListener('change', async () => {
    const file = avatarFile!.files?.[0];
    if (!file) return;
    // Das Feld ist ein Transportmittel, kein Zustand - sofort leeren, wie
    // beim Kachelbild (`quick-links-manager.js`). Bleibt der Dateiname
    // stehen, feuert `change` beim nächsten Griff zu DERSELBEN Datei nicht
    // mehr, und „nochmal anders zuschneiden" täte gar nichts.
    avatarFile!.value = '';
    let ImageProblemType: typeof import('/utils/avatar-crop.ts').ImageProblem | null = null;
    try {
      const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.ts');
      ImageProblemType = ImageProblem;
      const cropped = await pickCroppedImage(file);
      if (cropped === undefined) return; // abgebrochen: bisheriges Bild bleibt
      state.workerAvatar = cropped;
      draw(avatarButton!, html`${namedImage(state.workerAvatar!, '')}`);
    } catch (err) {
      // Vorher verschwand hier JEDER Fehler in einem leeren `catch` - eine zu
      // große oder falsch getypte Datei sah aus wie ein Abbruch, und der
      // Reader warf ohnehin einen Error ohne Text. Jetzt gibt es eine Meldung:
      // die Pruefung des Bildes sagt ihren Satz, jeder andere Wurf den
      // allgemeinen, nie seinen eigenen, unuebersetzten Text (#1909).
      showToast(
        ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
        'danger',
      );
    }
  });
  if (window.lucide) window.lucide.createIcons({ el: panel });
}

/** The rate type decides which of the rate fields and the payment schedule the form shows. */
function wireRateFields(panel: HTMLElement | null) {
  // Wire rate_type toggle to show/hide daily/hourly rate fields
  const scheduleField = panel?.querySelector<HTMLElement>('#housekeeping-field-payment-schedule');
  const rateTypeSelect = panel?.querySelector<HTMLSelectElement>('[name="rate_type"]');
  const dailyRateField = panel?.querySelector<HTMLElement>('#housekeeping-field-daily-rate');
  const hourlyRateField = panel?.querySelector<HTMLElement>('#housekeeping-field-hourly-rate');
  function updateRateFields() {
    const isHourly = rateTypeSelect?.value === 'hourly';
    const unbilled = rateTypeSelect?.value === 'none';
    if (scheduleField) scheduleField.hidden = unbilled;
    if (dailyRateField) dailyRateField.hidden = isHourly || unbilled;
    if (hourlyRateField) hourlyRateField.hidden = !isHourly;
    // Das Label zu verstecken genügt nicht: ein verstecktes Feld nimmt weiter an
    // der Formularprüfung des Browsers teil. Ein liegengebliebener Tagessatz von
    // 12,5 blockierte damit unter JPY (Schrittweite 1) das Speichern, ohne dass
    // irgendwo etwas zu sehen war - der Absenden-Knopf tat schlicht nichts.
    // `disabled` nimmt das Feld aus der Prüfung; sein Wert bleibt lesbar, und
    // der Speicherpfad liest ihn direkt über form.elements, nicht über FormData.
    const dailyInput = dailyRateField?.querySelector<HTMLInputElement>('input');
    const hourlyInput = hourlyRateField?.querySelector<HTMLInputElement>('input');
    if (dailyInput) dailyInput.disabled = isHourly || unbilled;
    if (hourlyInput) hourlyInput.disabled = !isHourly;
  }
  rateTypeSelect?.addEventListener('change', updateRateFields);
  // Einmal beim Öffnen: das Markup setzt zwar `hidden`, aber nicht `disabled` -
  // ohne diesen Aufruf bliebe das inaktive Feld von Anfang an in der Prüfung.
  updateRateFields();
}
