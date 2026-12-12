/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import type { BirthdayReminderFields, ReminderFields } from './types.ts';
import { t, formatUnit } from '/i18n.js';
import { esc } from '/utils/html.js';

// Die Werte sind Minuten vor 12:00 am Geburtstag, so wie `getOffsetMinutes()`
// in server/services/birthdays.js sie liest. '' ist „Keine": der Server legt
// dann weder Erinnerung noch Kalendertermin an.
//
// '0' heisst „Am Tag selbst" mit einem EIGENEN Schluessel, nicht mit dem
// „Zum Startzeitpunkt" des Kalenders (`reminders.offsetAtTime`): ein
// Geburtstag hat keinen Startzeitpunkt, erinnert wird mittags am Tag.
const REMINDER_OFFSETS = () => [
  { value: '',      label: t('reminders.offsetNone')  },
  { value: '0',     label: t('birthdays.reminderOnDay') },
  { value: '1440',  label: t('reminders.offset1day')  },
  { value: '2880',  label: t('reminders.offset2days') },
  { value: '10080', label: t('reminders.offset1week') },
  { value: 'custom', label: t('reminders.offsetCustom') },
];

/**
 * Der Vorlauf, mit dem der Server erinnert, als Wert der Auswahl.
 *
 * KEIN GESPEICHERTER WERT HEISST „AM TAG" (#1363). Vier Wege legen einen
 * Geburtstag ohne `reminder_offset` an - Kontakt-Import, Haushaltsmitglied,
 * Gast einer geteilten Ausgabe, `POST /birthdays` ohne das Feld -, und
 * `getOffsetMinutes()` rechnet `null` als 0: erinnert wird mittags am
 * Geburtstag selbst. Der Editor zeigte hier „1 Tag vorher" und schrieb es beim
 * naechsten Speichern fest; die Erinnerung rutschte um einen Tag, ohne dass
 * jemand sie angefasst hatte. Entschieden ist: der Editor folgt dem Server.
 * Editor und Leseansicht lesen den Wert beide hier, damit sie dasselbe sagen.
 */
function storedReminderOffset(birthday: BirthdayReminderFields) {
  if (birthday.reminder_offset == null) return '0';
  const stored = String(birthday.reminder_offset);
  if (REMINDER_OFFSETS().some((o) => o.value === stored)) return stored;
  // Ein Wert, den die Liste nicht in DIESER Schreibweise fuehrt, aber in ihrer
  // Wirkung („01440", "1440.0"), steht auf der Vorgabe, die dasselbe tut.
  const preset = String(storedReminderMinutes(stored));
  return REMINDER_OFFSETS().some((o) => o.value === preset) ? preset : stored;
}

/** Die Minuten vor 12:00, so wie `getOffsetMinutes()` sie aus dem Text liest. */
function storedReminderMinutes(value: string) {
  return Number.parseInt(value, 10) || 0;
}

/**
 * Die Auswahl fuer DIESEN Geburtstag: die Vorgaben, und ein gespeicherter
 * Wert, den keine Vorgabe kennt, als eigene Option (#1367).
 *
 * Solche Werte gibt es wirklich: von Mai bis Juli 2026 (bis v1.6.5) bot der
 * Editor '15', '60' und '20160' an, und `POST`/`PUT /birthdays` nehmen jede
 * Zahl an. Der Server erinnert dann genau so viele Minuten vor 12:00. Ohne
 * eigene Option stand die Auswahl auf der ersten, „Keine" - das Gegenteil
 * dessen, was geschieht. Die Option heisst nach ihrer Wirkung („2 Wochen
 * vorher") und traegt den gespeicherten Wert unveraendert: wer nichts waehlt,
 * schreibt nichts (#1363), und wer „Keine" waehlt, hat damit wirklich etwas
 * geaendert.
 */
function birthdayReminderOptions(birthday: BirthdayReminderFields | null) {
  const options = REMINDER_OFFSETS();
  const shown = birthday ? storedReminderOffset(birthday) : '1440';
  if (options.some((o) => o.value === shown)) return options;
  const custom = options.findIndex((o) => o.value === 'custom');
  options.splice(custom, 0, { value: shown, label: unlistedReminderLabel(shown) });
  return options;
}

/**
 * Die Beschriftung eines Werts, den keine Vorgabe kennt: die Minuten in der
 * groessten Einheit, die glatt aufgeht („2 Wochen", „90 Minuten"), mit Wort
 * und Pluralform aus `formatUnit()` (#1365). Ein negativer Wert erinnert NACH
 * 12:00 - so rechnet `birthdayReminderAt()`, und so steht er da.
 */
function unlistedReminderLabel(value: string) {
  const minutes = storedReminderMinutes(value);
  const abs = Math.abs(minutes);
  const [amount, unit] = abs % 10080 === 0 ? [abs / 10080, 'week']
    : abs % 1440 === 0 ? [abs / 1440, 'day']
      : abs % 60 === 0 ? [abs / 60, 'hour']
        : [abs, 'minute'];
  const duration = formatUnit(amount, unit, { unitDisplay: 'long' });
  return minutes < 0
    ? t('birthdays.reminderAfterNoon', { duration })
    : t('birthdays.reminderBefore', { duration });
}

/**
 * Klappt die Erinnerung „Weitere Einstellungen" auf? Ja, wenn sie von der
 * Vorgabe eines neuen Geburtstags ('1440') abweicht - gemessen an dem, was die
 * Auswahl zeigt, nicht am Rohwert: `null` und '0' heissen beide „Am Tag
 * selbst" und klappen gleich auf (#1363). „Keine" ('') klappt wie bisher
 * nicht auf.
 */
export function reminderOpensAdvanced(birthday: BirthdayReminderFields | null | undefined) {
  if (!birthday) return false;
  const shown = storedReminderOffset(birthday);
  return shown !== '' && shown !== '1440';
}

// Obergrenze der eigenen Anzahl, wie im Server (`MAX_REMINDER_AMOUNT`,
// server/routes/birthdays.js) und im Zahlenfeld des Editors.
export const REMINDER_AMOUNT_MAX = 999;

/**
 * Die Erinnerung, wie der Editor sie speichern darf (Nachzug zu #1384).
 *
 * Bei "Eigene Angabe" muss die Anzahl eine ganze Zahl von 1 bis 999 sein, sonst
 * haelt `invalid` das Speichern an - der Hinweis kommt dann aus t(), nicht als
 * englische Servermeldung. Bei einer Vorgabe stehen Anzahl und Einheit nur
 * verborgen mit; ist die Anzahl dort ungueltig (getippt, dann doch eine Vorgabe
 * gewaehlt), gehen beide nicht mit, statt das Speichern an einem unsichtbaren
 * Feld scheitern zu lassen.
 *
 * @param {{ reminder_offset: string, reminder_custom_amount: string, reminder_custom_unit: string }} reminder
 * @returns {{ reminder: object, invalid: boolean }}
 */
export function reminderToSave(reminder: ReminderFields): { reminder: ReminderFields; invalid: boolean } {
  const raw = String(reminder.reminder_custom_amount ?? '');
  const amount = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const valid = amount >= 1 && amount <= REMINDER_AMOUNT_MAX;
  if (reminder.reminder_offset === 'custom') return { reminder, invalid: !valid };
  if (valid) return { reminder, invalid: false };
  const { reminder_custom_amount: _amount, reminder_custom_unit: _unit, ...rest } = reminder;
  return { reminder: rest, invalid: false };
}

export function renderBirthdayReminderSection(birthday: BirthdayReminderFields | null = null) {
  // Ein neuer Geburtstag beginnt bei „1 Tag vorher" und schreibt es beim Anlegen.
  const currentOffset = birthday ? storedReminderOffset(birthday) : '1440';
  const customAmount = birthday?.reminder_custom_amount || 1;
  const customUnit = birthday?.reminder_custom_unit || 'days';
  return `
    <div class="reminder-section">
      <div class="form-group">
        <label class="form-label" for="bd-reminder-offset">${t('reminders.offsetLabel')}</label>
        <select class="form-input birthday-modal__select" id="bd-reminder-offset">
          ${birthdayReminderOptions(birthday).map((o) =>
            `<option value="${esc(o.value)}" ${currentOffset === o.value ? 'selected' : ''}>${esc(o.label)}</option>`
          ).join('')}
        </select>
      </div>
      <div class="modal-grid modal-grid--2 reminder-custom" id="bd-reminder-custom" ${currentOffset === 'custom' ? '' : 'hidden'}>
        <div class="form-group">
          <label class="form-label" for="bd-reminder-custom-amount">${t('reminders.customAmountLabel')}</label>
          <input class="form-input" type="number" id="bd-reminder-custom-amount" min="1" max="${REMINDER_AMOUNT_MAX}" step="1" value="${customAmount}">
        </div>
        <div class="form-group">
          <label class="form-label" for="bd-reminder-custom-unit">${t('reminders.customUnitLabel')}</label>
          <select class="form-input" id="bd-reminder-custom-unit">
            <option value="minutes" ${customUnit === 'minutes' ? 'selected' : ''}>${t('reminders.customMinutes')}</option>
            <option value="hours" ${customUnit === 'hours' ? 'selected' : ''}>${t('reminders.customHours')}</option>
            <option value="days" ${customUnit === 'days' ? 'selected' : ''}>${t('reminders.customDays')}</option>
            <option value="weeks" ${customUnit === 'weeks' ? 'selected' : ''}>${t('reminders.customWeeks')}</option>
          </select>
        </div>
      </div>
    </div>`;
}

// Die Einheiten des Editors („Benutzerdefiniert") als Intl-Einheiten. Ein
// unbekannter Wert zaehlt als Minuten - so rechnet `getOffsetMinutes()` in
// server/services/birthdays.js, und so zeigt ihn der Editor (die erste Option).
const REMINDER_UNIT_TO_INTL: Record<string, string> = {
  minutes: 'minute', hours: 'hour', days: 'day', weeks: 'week',
};

/**
 * Die Erinnerung, so wie die Leseansicht sie nennt - oder '' fuer „keine Zeile".
 *
 * Eine VORGABE heisst wie im Editor („1 Tag vorher", „Keine"). Eine eigene
 * Angabe steht als Dauer da („3 Tage"): der Editor zeigt sie als zwei Felder,
 * Anzahl und Einheit, und der Zahlformatierer setzt die Pluralform, die ein
 * zusammengeklebtes „3" + „Tage" in keiner Sprache sicher traefe. Er kommt
 * aus `formatUnit()` (#1365): Wort und Pluralform aus der UI-Sprache, die Zahl
 * aus der Format-Locale der Region (#521) - wie in `formatFastingDuration()`
 * (utils/health-fasting.js).
 *
 * KEIN GESPEICHERTER WERT HEISST „AM TAG", wie im Editor. Bis #1363 schwieg die
 * Leseansicht hier, weil Editor („1 Tag vorher") und Server (am Tag selbst)
 * sich widersprachen; seit beide `storedReminderOffset()` folgen, nennt sie
 * dieselbe Angabe. Ein Wert, den keine Vorgabe kennt, heisst wie seine Option
 * im Editor („2 Wochen vorher", `birthdayReminderOptions()`, #1367).
 */
export function reminderReadText(birthday: BirthdayReminderFields) {
  const offset = storedReminderOffset(birthday);
  if (offset === 'custom') {
    const amount = Number.parseInt(birthday.reminder_custom_amount as string, 10) || 1;
    const unit = REMINDER_UNIT_TO_INTL[birthday.reminder_custom_unit || 'days'] || 'minute';
    return formatUnit(amount, unit, { unitDisplay: 'long' });
  }
  return birthdayReminderOptions(birthday).find((o) => o.value === offset)?.label ?? '';
}
