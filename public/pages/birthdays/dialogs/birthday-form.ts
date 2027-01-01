/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, captureModalContext, dialogInitialFocus } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { t, parseDateInput, isDateInputValid } from '/i18n.js';
import { mediaPickerBadgeHtml } from '/utils/media-picker.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign, fieldDefault } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { todayKey } from '/shared/date.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { birthDateFieldHtml, wireBirthDateField } from '/utils/birth-date.ts';
import { YEARLY_DAY_KINDS, isBirthdayKind, normalizeYearlyDayKind } from '/shared/yearly-day-kinds.ts';
import type { YearlyDayKind } from '/shared/yearly-day-kinds.ts';
import { renderUserMultiSelect, bindUserMultiSelect, getSelectedUserIds } from '/components/user-multi-select.ts';
import { withChosenPeople } from '/utils/people-picker.ts';
import { state } from '../state.ts';
import { mayChangeBirthday, readOnly, dialogBody, dateLabelForKind, kindLabel } from '../common.ts';
import { reminderOpensAdvanced, REMINDER_AMOUNT_MAX, reminderToSave, renderBirthdayReminderSection } from '../reminders.ts';
import { daysInNameDayMonth, normalizeNameDaySelection, renderNameDayField } from '../name-day.ts';
import { readLunarDateSelection, renderLunarDateField } from '../lunar-date.ts';
import { loadData, updateBirthdayBadge } from '../data.ts';
import { renderList } from '../views/list.ts';
import { deleteBirthday } from '../delete.ts';
import { birthdayAdvancedTopics, birthdayPreviewHtml } from './form-parts.ts';
import { openBirthdayReadModal } from './read.ts';
import { CONTACT_CHOICE_REFUSALS, mayLinkContacts, contactLinkFieldHtml, fillContactLinkOptions, applyContactLinkOptions } from './contact-link.ts';
import type { Birthday, BirthdayModalOptions, ImportCandidates, ReminderFields } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/** Der Koerper, den der Editor an POST und PUT /birthdays schickt; die Erinnerung kommt mit Object.assign dazu. */
interface BirthdayBody {
  contact_id?: number | null;
  person_ids?: number[];
  [field: string]: unknown;
}

const PEOPLE_INPUT = 'bd_people';

function sameIdSet(a: number[], b: number[]) {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

/**
 * Der Rumpf des Editors. Die Vorlage entsteht vor openModal: `mount` liest
 * sie spaeter (Vorlage 2c (13)).
 */
function birthdayFormMarkup(birthday: Birthday | null, { isEdit, photoData, today }: { isEdit: boolean; photoData: string | null; today: string }) {
  const currentKind = normalizeYearlyDayKind(birthday?.kind);
  const isBirthday = isBirthdayKind(currentKind);
  const isMemberBirthday = isEdit && Boolean(birthday?.family_user_id);
  const selectablePeople = withChosenPeople(state.members, isEdit ? birthday?.people : []);
  const selectedPersonIds = isEdit ? (birthday?.people ?? []).map((p) => p.id) : [];
  // EIN BEDIENELEMENT FUER DAS BILD (Critique R24 G1-Geburtstage-P3-1,
  // Baustein `.media-picker` in layout.css): die Scheibe IST die Wahl,
  // das Stift-Abzeichen sagt es; der zweite Knopf mit demselben Stift
  // daneben ist weg. "Bild entfernen" steht nur mit Bild darunter, als
  // Text - eine andere Handlung, kein zweiter Weg zur selben.
  return html`
      <div class="birthday-modal">
        <div class="birthday-modal__identity">
          <div class="birthday-modal__photo-wrap">
            <span class="media-picker">
              <button type="button" class="birthday-avatar-editor" id="birthday-preview" aria-label=${t('birthdays.photoLabel')}>
                ${birthdayPreviewHtml(birthday?.name || '', photoData)}
              </button>
              ${foreign(mediaPickerBadgeHtml())}
            </span>
            <input class="sr-only" id="bd-photo" type="file" accept="image/png,image/jpeg,image/webp"
                   aria-label=${t('birthdays.photoLabel')} tabindex="-1">
            <button type="button" class="btn btn--ghost btn--sm media-picker__remove" id="bd-remove-photo" ?hidden=${!photoData}>${t('birthdays.removePhoto')}</button>
          </div>
          <div class="birthday-modal__fields">
            ${isMemberBirthday ? nothing : html`
            <div class="form-group">
              <label class="form-label" for="bd-kind">${t('birthdays.kindLabel')}</label>
              <select class="form-input birthday-modal__select" id="bd-kind">
                ${YEARLY_DAY_KINDS.map((kind) => html`<option value=${kind} ?selected=${currentKind === kind}>${kindLabel(kind)}</option>`)}
              </select>
            </div>`}
            <div class="form-group">
              <label class="form-label" for="bd-name">${t('birthdays.nameLabel')}${foreign(REQUIRED_MARK)}</label>
              <input class="form-input" id="bd-name" type="text" ${fieldDefault(birthday?.name || '')} autocomplete="name" required>
            </div>
            <div id="bd-birth-date-wrap" ?hidden=${isBirthday && Boolean(birthday?.is_lunar)}>
              ${foreign(birthDateFieldHtml({
                id: 'bd-birth-date',
                label: dateLabelForKind(currentKind),
                value: birthday?.birth_date || '',
                yearUnknown: birthday?.year_unknown,
                max: today,
                required: true,
                // DER HINWEIS STEHT IM KOPF, BEIM DATUM (R24, Critique
                // G1-Geburtstage-P3-1): was mit dem Datum geschieht (Kalender,
                // Erinnerung), sagt der Hinweis des Felds, wo es eingegeben wird -
                // nicht mehr unter dem Aufklapper ueber dem Fuss.
                hint: t(isBirthday ? 'birthdays.calendarHint' : 'birthdays.yearlyDayHint'),
              }))}
            </div>
            <div class="form-group" id="bd-lunar-toggle-group" ?hidden=${!isBirthday}>
              <label class="toggle birth-date-field__toggle">
                <input type="checkbox" role="switch" id="bd-is-lunar" ?checked=${Boolean(birthday?.is_lunar)}>
                <span class="toggle__track" aria-hidden="true"></span>
                <span>${t('birthdays.lunarToggleLabel')}</span>
              </label>
            </div>
            <div class="form-group" id="bd-lunar-wrap" ?hidden=${!isBirthday || !birthday?.is_lunar}>
              ${renderLunarDateField(birthday)}
            </div>
          </div>
        </div>
        ${advancedSectionMarkup(html`
          ${selectablePeople.length > 0 ? html`
          <div class="form-group" id="bd-people-group">
            ${foreign(renderUserMultiSelect(selectablePeople, selectedPersonIds, PEOPLE_INPUT, 'birthdays.peopleForLabel'))}
            <p class="form-hint">${t('birthdays.peopleForHint')}</p>
          </div>` : nothing}
          ${mayLinkContacts(birthday) ? contactLinkFieldHtml(birthday, currentKind) : nothing}
          <div id="bd-name-day-wrap" ?hidden=${!isBirthday}>
            ${renderNameDayField(birthday)}
          </div>
          <div class="form-group">
            <label class="form-label" for="bd-notes">${t('birthdays.notesLabel')}</label>
            <textarea class="form-input" id="bd-notes" rows="3" placeholder=${isBirthday ? t('birthdays.notesPlaceholder') : ''} .defaultValue=${birthday?.notes || ''}></textarea>
          </div>
          ${renderBirthdayReminderSection(birthday)}`,
          { open: isEdit && (selectedPersonIds.length > 0 || !!birthday?.contact_id || (isBirthday && !!birthday?.name_day) || !!birthday?.notes || reminderOpensAdvanced(birthday)),
            hint: birthdayAdvancedTopics(mayLinkContacts(birthday), selectablePeople.length > 0, isBirthday) })}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="bd-delete">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : html`<div></div>`}
          <div class="birthday-modal__footer-actions">
            <button class="btn btn--secondary" type="button" id="bd-cancel">${t('common.cancel')}</button>
            <button class="btn btn--primary" type="button" id="bd-save">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </div>
      </div>
    `;

}

/**
 * Das lunare Datum (农历, #2759) zeigt/verbirgt sich gegen das Gregorianische
 * Feld - EIN Umschalter, der beide Seiten zugleich bedient, statt es dem
 * Aufrufer an zwei Stellen (hier und in `syncKindFields`) doppelt zu
 * ueberlassen.
 */
function wireLunarToggle(panel: HTMLElement): HTMLInputElement | null {
  const lunarToggle = panel.querySelector<HTMLInputElement>('#bd-is-lunar');
  const lunarWrap = panel.querySelector<HTMLElement>('#bd-lunar-wrap');
  const dateWrap = panel.querySelector<HTMLElement>('#bd-birth-date-wrap');
  lunarToggle?.addEventListener('change', () => {
    if (lunarWrap) lunarWrap.hidden = !lunarToggle.checked;
    if (dateWrap) dateWrap.hidden = lunarToggle.checked;
  });
  return lunarToggle;
}

function birthdaySaveError(
  panel: HTMLElement,
  nameInput: HTMLInputElement,
  isLunar: boolean,
  lunar: { complete: boolean },
  birth: { yearUnknown: boolean; complete: boolean },
  dateMissing: boolean,
) {
  // DER FEHLER STEHT AM FELD (R23, D8): Pflichtfelder landen im Feld, statt in
  // einem Sammel-Toast, der nicht sagt, welches gemeint ist.
  return reportFieldErrors([
    !nameInput.value.trim() && [nameInput, t('common.nameRequired')],
    isLunar && !lunar.complete && [panel.querySelector('#bd-lunar-month'), t('birthdays.lunarIncomplete')],
    !isLunar && birth.yearUnknown && (!birth.complete || dateMissing)
      && [panel.querySelector('#bd-birth-date-month'), t('birthdays.yearlessIncomplete')],
    !isLunar && !birth.yearUnknown && dateMissing && [panel.querySelector('#bd-birth-date'), t('common.required')],
  ]);
}

/**
 * Was beim Speichern aus dem lunaren Bereich in den Request geht: `null`, wenn
 * sich nichts am lunaren Zustand geaendert hat (#2759, dieselbe "nur
 * mitsenden, was sich geaendert hat"-Regel wie bei der Erinnerung).
 */
function lunarSaveFields(isEdit: boolean, isLunar: boolean, lunar: { month: number; day: number; leap: boolean } | null, birthday: Birthday | null) {
  const changed = !isEdit || isLunar !== Boolean(birthday?.is_lunar)
    || (isLunar && lunar !== null && (lunar.month !== birthday?.lunar_month || lunar.day !== birthday?.lunar_day || lunar.leap !== Boolean(birthday?.lunar_leap)));
  if (!changed) return null;
  return isLunar && lunar ? { is_lunar: true, lunar_month: lunar.month, lunar_day: lunar.day, lunar_leap: lunar.leap } : { is_lunar: false };
}

function wireKindSelect(
  panel: HTMLElement,
  birthday: Birthday | null,
  contactSelect: HTMLSelectElement | null,
  candidatesRef: { value: ImportCandidates | null },
) {
  const kindSelect = panel.querySelector<HTMLSelectElement>('#bd-kind');
  const selectedKind = (): YearlyDayKind => normalizeYearlyDayKind(kindSelect?.value ?? birthday?.kind ?? 'birthday');
  const syncKindFields = () => {
    const kind = selectedKind();
    const isBirthday = isBirthdayKind(kind);
    const dateLabel = panel.querySelector<HTMLElement>('#bd-birth-date-label');
    if (dateLabel) {
      const reqMark = dateLabel.querySelector('.required-marker');
      dateLabel.textContent = dateLabelForKind(kind);
      if (reqMark) dateLabel.appendChild(reqMark);
    }
    const dateHint = dateLabel?.closest('.form-group')?.querySelector<HTMLElement>('.form-hint');
    if (dateHint) dateHint.textContent = t(isBirthday ? 'birthdays.calendarHint' : 'birthdays.yearlyDayHint');
    const notes = panel.querySelector<HTMLTextAreaElement>('#bd-notes');
    if (notes) notes.placeholder = isBirthday ? t('birthdays.notesPlaceholder') : '';
    const nameDayWrap = panel.querySelector<HTMLElement>('#bd-name-day-wrap');
    if (nameDayWrap) nameDayWrap.hidden = !isBirthday;
    // A lunar date is only for birthdays (#2759): leaving the kind turns it off
    // the same way the server does, so the request that follows matches what
    // is shown.
    const lunarToggleGroup = panel.querySelector<HTMLElement>('#bd-lunar-toggle-group');
    const lunarWrap = panel.querySelector<HTMLElement>('#bd-lunar-wrap');
    const lunarCheckbox = panel.querySelector<HTMLInputElement>('#bd-is-lunar');
    const dateWrap = panel.querySelector<HTMLElement>('#bd-birth-date-wrap');
    if (lunarToggleGroup) lunarToggleGroup.hidden = !isBirthday;
    if (!isBirthday) {
      if (lunarCheckbox) lunarCheckbox.checked = false;
      if (lunarWrap) lunarWrap.hidden = true;
      if (dateWrap) dateWrap.hidden = false;
    } else if (lunarWrap && lunarCheckbox && dateWrap) {
      lunarWrap.hidden = !lunarCheckbox.checked;
      dateWrap.hidden = lunarCheckbox.checked;
    }
    const contactHint = panel.querySelector<HTMLElement>('#bd-contact-hint');
    if (contactHint) {
      contactHint.textContent = t(!isBirthday
        ? 'birthdays.contactLinkHintYearlyDay'
        : (birthday?.contact_id && birthday.date_follows_contact ? 'birthdays.contactLinkHintFollows' : 'birthdays.contactLinkHint'));
    }
    const advHint = panel.querySelector<HTMLElement>('.form-advanced__hint');
    if (advHint) advHint.textContent = birthdayAdvancedTopics(mayLinkContacts(birthday), !!panel.querySelector('#bd-people-group'), isBirthday);
    if (contactSelect && candidatesRef.value) {
      applyContactLinkOptions(panel, contactSelect, candidatesRef.value, birthday, { allowAlreadyImported: !isBirthday });
    }
  };
  kindSelect?.addEventListener('change', syncKindFields);
  return selectedKind;
}

export function openBirthdayModal({ mode, birthday = null }: BirthdayModalOptions) {
  // Der Riegel steht VOR jeder Vorbereitung: der Anlegeweg entfaellt ganz, ein
  // bestehender Geburtstag geht als Leseansicht auf (Muster aus notes.js).
  if (mode === 'edit' && birthday ? !mayChangeBirthday(birthday) : readOnly()) {
    if (mode === 'edit' && birthday) openBirthdayReadModal(birthday);
    return;
  }
  const isEdit = mode === 'edit';
  let photoData = birthday?.photo_data || null;
  const today = todayKey();

  const view = birthdayFormMarkup(birthday, { isEdit, photoData, today });

  openSharedModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t(isBirthdayKind(normalizeYearlyDayKind(birthday?.kind)) ? 'birthdays.editTitle' : 'birthdays.yearlyDayEditTitle') : t('birthdays.newTitle'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4).
    initialFocus: dialogInitialFocus(isEdit),
    mount: dialogBody(view),
    size: 'md',
    onSave(panel: HTMLElement) {
      const nameInput = panel.querySelector('#bd-name') as HTMLInputElement;
      const preview = panel.querySelector('#birthday-preview') as HTMLElement;
      const fileInput = panel.querySelector<HTMLInputElement>('#bd-photo');
      // Den Entfernen-Knopf gibt es nur mit Bild: ein roter Muelleimer fuer
      // ein Bild, das es nicht gibt, war eine Handlung ohne Gegenstand.
      const removePhoto = panel.querySelector('#bd-remove-photo') as HTMLButtonElement;
      const renderPreview = () => {
        draw(preview, birthdayPreviewHtml(nameInput.value.trim(), photoData));
        removePhoto.hidden = !photoData;
      };
      nameInput.addEventListener('input', renderPreview);
      preview.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        // Das Feld ist ein Transportmittel, kein Zustand - sofort leeren, wie
        // beim Kachelbild (`quick-links-manager.js`). Bleibt der Dateiname
        // stehen, feuert `change` beim nächsten Griff zu DERSELBEN Datei nicht
        // mehr, und „nochmal anders zuschneiden" täte gar nichts.
        (e.target as HTMLInputElement).value = '';
        let ImageProblemType = null;
        try {
          const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.ts');
          ImageProblemType = ImageProblem;
          const cropped = await pickCroppedImage(file);
          // Abgebrochener Zuschnitt: das bisherige Bild bleibt stehen.
          if (cropped === undefined) return;
          photoData = cropped;
          renderPreview();
        } catch (err) {
          // Die Pruefung des Bildes sagt ihren Satz; jeder andere Wurf den
          // allgemeinen, nie seinen eigenen, unuebersetzten Text (#1909).
          showToast(
            ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
            'danger',
          );
        }
      });
      removePhoto.addEventListener('click', () => {
        photoData = null;
        if (fileInput) fileInput.value = '';
        renderPreview();
        // Der Knopf verschwindet unter dem Fokus - der Fokus geht an "Bild
        // waehlen" daneben, nicht an BODY.
        preview?.focus();
      });

      const birthDateField = wireBirthDateField(panel, 'bd-birth-date');
      const lunarToggle = wireLunarToggle(panel);

      const hasPeopleWidget = !!panel.querySelector(`.user-ms[data-ms-name="${PEOPLE_INPUT}"]`);
      if (hasPeopleWidget) bindUserMultiSelect(panel, PEOPLE_INPUT);
      const peopleAsOpened = hasPeopleWidget ? getSelectedUserIds(panel, PEOPLE_INPUT) : [];

      const candidatesRef: { value: ImportCandidates | null } = { value: null };
      // Die Auswahl steht mit dem, was der Geburtstag schon weiss (verknuepft:
      // sein Kontakt, sonst "Keiner"); die uebrigen Kontakte kommen nach.
      const contactSelect = panel.querySelector<HTMLSelectElement>('#bd-contact');
      const contactAsOpened = contactSelect?.value ?? '';
      const selectedKind = wireKindSelect(panel, birthday, contactSelect, candidatesRef);
      if (contactSelect) {
        fillContactLinkOptions(panel, contactSelect, birthday, { allowAlreadyImported: !isBirthdayKind(selectedKind()) })
          .then((candidates) => {
            candidatesRef.value = candidates;
            if (candidates && contactSelect.isConnected) {
              applyContactLinkOptions(panel, contactSelect, candidates, birthday, { allowAlreadyImported: !isBirthdayKind(selectedKind()) });
            }
          });
      }

      const reminderOffset = panel.querySelector<HTMLSelectElement>('#bd-reminder-offset');
      const reminderCustom = panel.querySelector<HTMLElement>('#bd-reminder-custom');
      reminderOffset?.addEventListener('change', () => {
        if (reminderCustom) reminderCustom.hidden = reminderOffset.value !== 'custom';
      });
      // DIE ERINNERUNG GEHT NUR MIT, WENN JEMAND SIE GEWAEHLT HAT (#1363). Die
      // Auswahl zeigt fuer einen Geburtstag ohne gespeicherten Wert „am Tag"
      // (`storedReminderOffset()`), der Server fuehrt ihn als `null`. Wer den
      // Dialog nur oeffnet und speichert, soll keinen Wert festschreiben, den
      // niemand gewaehlt hat - auch nicht Anzahl und Einheit der eigenen
      // Angabe, die bei jeder anderen Vorgabe verborgen mitstehen.
      const readReminder = () => ({
        reminder_offset: (panel.querySelector('#bd-reminder-offset') as HTMLSelectElement).value,
        reminder_custom_amount: (panel.querySelector('#bd-reminder-custom-amount') as HTMLInputElement).value,
        reminder_custom_unit: (panel.querySelector('#bd-reminder-custom-unit') as HTMLSelectElement).value,
      });
      const reminderAsOpened: ReminderFields = readReminder();

      const nameDayMonth = panel.querySelector<HTMLSelectElement>('#bd-name-day-month');
      const nameDayDay = panel.querySelector<HTMLSelectElement>('#bd-name-day-day');
      const refreshNameDayDays = (preferredDay = '') => {
        if (!nameDayDay) return;
        const option = (value: string, label: string) => {
          const node = document.createElement('option');
          node.value = value;
          node.textContent = label;
          node.selected = value === preferredDay;
          return node;
        };
        const options = [option('', t('birthdays.nameDayDayPlaceholder'))];
        const dayCount = daysInNameDayMonth(nameDayMonth?.value);
        for (let day = 1; day <= dayCount; day++) {
          const value = String(day).padStart(2, '0');
          options.push(option(value, String(day)));
        }
        nameDayDay.replaceChildren(...options);
        nameDayDay.disabled = !nameDayMonth?.value;
      };
      nameDayMonth?.addEventListener('change', () => refreshNameDayDays(nameDayDay?.value));
      panel.querySelector('#bd-name-day-clear')?.addEventListener('click', () => {
        if (nameDayMonth) nameDayMonth.value = '';
        refreshNameDayDays();
        nameDayMonth?.focus();
      });

      (panel.querySelector('#bd-cancel') as HTMLButtonElement).addEventListener('click', () => closeModal());
      // Löschen verwirft die Eingaben ohnehin mit dem Datensatz: der Dirty-Guard
      // hätte hier erst nach dem Verwerfen von Feldern gefragt, die gleich mit
      // weggehen - zwei Rückfragen für eine Entscheidung (#625-Muster). Der
      // await hält das Löschen zurück, bis der Overlay-Slot wirklich frei ist;
      // das Shared-Modal kennt kein Stacking (siehe _suspendActiveModal).
      panel.querySelector<HTMLButtonElement>('#bd-delete')?.addEventListener('click', async () => {
        await closeModal({ force: true });
        deleteBirthday(birthday!.id);
      });
      (panel.querySelector('#bd-save') as HTMLButtonElement).addEventListener('click', async () => {
        const saveBtn = panel.querySelector('#bd-save') as HTMLButtonElement;
        const kind = selectedKind();
        const isBirthday = isBirthdayKind(kind);
        const isLunar = isBirthday && Boolean(lunarToggle?.checked);
        // Mit Jahr wie bisher aus dem Datumswaehler; ohne Jahr aus Monat und Tag
        // mit Platzhalterjahr (#2095); lunar (#2759) hat gar kein Feld dafuer.
        const birth = birthDateField.read();
        const birthDate = birth.yearUnknown ? birth.date : parseDateInput(birth.raw);
        const lunar = isLunar ? readLunarDateSelection(panel) : { complete: true, value: null };
        const nameInput = panel.querySelector('#bd-name') as HTMLInputElement;
        const dateMissing = !birthDate || !isDateInputValid(birth.raw);
        if (birthdaySaveError(panel, nameInput, isLunar, lunar, birth, dateMissing)) return;
        const nameDay = isBirthday ? normalizeNameDaySelection(nameDayMonth?.value, nameDayDay?.value) : { value: null, complete: true };
        if (!nameDay.complete) {
          showToast(t('birthdays.nameDayIncomplete'), 'warning');
          return;
        }
        const body: BirthdayBody = {
          name: (panel.querySelector('#bd-name') as HTMLInputElement).value.trim(),
          name_day: nameDay.value,
          notes: panel.querySelector<HTMLTextAreaElement>('#bd-notes')!.value.trim(),
          photo_data: photoData,
        };
        if (!isEdit || kind !== normalizeYearlyDayKind(birthday!.kind)) {
          body.kind = kind;
        }
        // Lunar geht nur mit, wenn es sich geaendert hat, wie die Erinnerung (#2759).
        const lunarFields = lunarSaveFields(isEdit, isLunar, lunar.value, birthday);
        if (lunarFields) Object.assign(body, lunarFields);
        // The date goes along only when it was changed here (#2124); a lunar
        // birthday derives its own date server-side and never sends one (#2759).
        if (!isLunar && (!isEdit || birthDate !== birthday!.birth_date || birth.yearUnknown !== Boolean(birthday!.year_unknown))) {
          body.birth_date = birthDate;
          body.year_unknown = birth.yearUnknown;
        }
        // Ein neuer Geburtstag schreibt, was die Auswahl zeigt; ein bestehender
        // nur, was sich seit dem Oeffnen geaendert hat. Fehlt das Feld, laesst
        // `PUT /birthdays/:id` den gespeicherten Wert stehen.
        // Geprueft wird nur, was mitgeht: eine gespeicherte Anzahl ausserhalb
        // 1-999, die niemand angefasst hat, laesst eine Namensaenderung nicht
        // scheitern - der Server nimmt sie unveraendert zurueck (#1384).
        // Die Verknuepfung geht nur mit, wenn sie sich geaendert hat - wie die
        // Erinnerung. Ein neuer Geburtstag ohne Auswahl schickt nichts.
        if (contactSelect && contactSelect.value !== contactAsOpened) {
          body.contact_id = contactSelect.value === '' ? null : Number(contactSelect.value);
        }
        if (hasPeopleWidget) {
          const pickedPeople = getSelectedUserIds(panel, PEOPLE_INPUT);
          if (!isEdit ? pickedPeople.length > 0 : !sameIdSet(pickedPeople, peopleAsOpened)) {
            body.person_ids = pickedPeople;
          }
        }
        const { reminder, invalid } = reminderToSave(readReminder());
        const reminderChanged = !isEdit
          || (Object.keys(reminder) as (keyof ReminderFields)[]).some((key) => reminder[key] !== reminderAsOpened[key]);
        if (reminderChanged) Object.assign(body, reminder);
        const reminderInvalid = reminderChanged && invalid;

        if (reminderInvalid) {
          showToast(t('birthdays.reminderAmountInvalid', { max: REMINDER_AMOUNT_MAX }), 'warning');
          panel.querySelector<HTMLInputElement>('#bd-reminder-custom-amount')?.focus();
          return;
        }

        saveBtn.disabled = true;
        const owner = state._container;
        const dialog = captureModalContext();
        try {
          if (isEdit) {
            await api.put(`/birthdays/${birthday!.id}`, body);
            showToast(t(isBirthdayKind(selectedKind()) ? 'birthdays.updatedToast' : 'birthdays.yearlyDaySavedToast'), 'success');
          } else {
            await api.post('/birthdays', body);
            showToast(t(isBirthdayKind(selectedKind()) ? 'birthdays.createdToast' : 'birthdays.yearlyDaySavedToast'), 'success');
          }
          await reloadAfterSave(() => loadData());
          renderList({ repaint: true, motion: true });
          // Nur dieser Dialog, nicht einer, der waehrend der Anfrage
          // aufgegangen ist (#1997).
          closeModal({ force: true, context: dialog });
        } catch (err) {
          showToast(errorSentence(err), 'danger');
          saveBtn.disabled = false;
          // Der gewaehlte Kontakt ist inzwischen vergeben oder weg (D7): der
          // Dialog bleibt offen und bietet die Kontakte an, die es jetzt gibt.
          if (contactSelect && CONTACT_CHOICE_REFUSALS.has((err as { data?: { reason?: string } } | null)?.data?.reason)) {
            fillContactLinkOptions(panel, contactSelect, birthday, { allowAlreadyImported: !isBirthdayKind(selectedKind()) })
              .then((candidates) => {
                candidatesRef.value = candidates;
                if (candidates && contactSelect.isConnected) {
                  applyContactLinkOptions(panel, contactSelect, candidates, birthday, { allowAlreadyImported: !isBirthdayKind(selectedKind()) });
                }
              });
          }
          // Den Geburtstag gibt es nicht mehr (#1909): das Formular geht zu,
          // solange es das offene ist, und der Eintrag faellt aus der Liste.
          if (isEdit && isAlreadyDeleted(err, 'birthdays_birthday_not_found')) {
            closeModal({ force: true, context: dialog });
            state.birthdays = state.birthdays.filter((b) => b.id !== birthday!.id);
            updateBirthdayBadge();
            if (state._container === owner) renderList({ repaint: true });
          }
        }
      });
    },
  });
}
