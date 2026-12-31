/**
 * Modul: Geburtsdatum mit oder ohne Jahr (public/utils/birth-date.ts, #2095)
 * Zweck: Ein Geburtstag kann nur Tag und Monat tragen. Gespeichert bleibt ein
 *        volles Datum mit dem Platzhalterjahr 2000 (birthdays.year_unknown,
 *        contacts.birthday_year_unknown); hier stehen die zwei Stellen, die das
 *        Jahr dann nie zeigen duerfen: die Anzeige und das Eingabefeld im
 *        Editor. Geteilt von Geburtstagen und Kontakten, damit dasselbe Datum
 *        in beiden gleich aussieht und gleich eingegeben wird.
 * Abhaengigkeiten: /i18n.js, /utils/html.ts
 */
import { t, formatDate, formatDayMonth, getLocale } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.ts';

/** Spiegel von YEAR_UNKNOWN_PLACEHOLDER in server/services/birthdays.js. */
const YEAR_UNKNOWN_PLACEHOLDER = 2000;

function isYearUnknown(flag: unknown): boolean {
  return flag === true || flag === 1;
}

/** Tage eines Monats im Schaltjahr: der 29.02. bleibt waehlbar. */
function daysInMonthOfLeapYear(month: unknown): number {
  const numeric = Number(month);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 12) return 0;
  return new Date(Date.UTC(YEAR_UNKNOWN_PLACEHOLDER, numeric, 0)).getUTCDate();
}

/** Tag und Monat ausgeschrieben, ohne Jahr: "15. März", "March 15". */
function monthDayText(month: unknown, day: unknown): string {
  const m = Number(month);
  const d = Number(day);
  if (!m || !d) return '';
  return new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(YEAR_UNKNOWN_PLACEHOLDER, m - 1, d)));
}

/**
 * Das Geburtsdatum zum Lesen. Ohne Jahr ausgeschrieben ("15. März"): eine
 * Ziffernfolge "15.03." saehe nach abgeschnittenem Datum aus.
 * @param date  YYYY-MM-DD
 * @param yearUnknown
 */
export function birthDateText(date: string | null | undefined, yearUnknown: unknown): string {
  if (!date) return '';
  if (!isYearUnknown(yearUnknown)) return formatDate(date);
  const [, month, day] = String(date).split('-');
  return monthDayText(month, day);
}

/** Das Geburtsdatum knapp, fuer Spalten mit Ziffern-Daten: "15.03." ohne Jahr. */
export function birthDateShort(date: string | null | undefined, yearUnknown: unknown): string {
  if (!date) return '';
  return isYearUnknown(yearUnknown) ? formatDayMonth(date) : formatDate(date);
}

function monthOptions(selected: string): string {
  const formatter = new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', month: 'long', timeZone: 'UTC' });
  return Array.from({ length: 12 }, (_, index) => {
    const value = String(index + 1).padStart(2, '0');
    const label = formatter.format(new Date(Date.UTC(YEAR_UNKNOWN_PLACEHOLDER, index, 1)));
    return `<option value="${value}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
}

function dayOptionNodes(month: string, selected: string): HTMLOptionElement[] {
  const option = (value: string, label: string): HTMLOptionElement => {
    const node = document.createElement('option');
    node.value = value;
    node.textContent = label;
    node.selected = value === selected;
    return node;
  };
  const nodes = [option('', t('birthdays.yearlessDayPlaceholder'))];
  for (let day = 1; day <= daysInMonthOfLeapYear(month); day++) {
    const value = String(day).padStart(2, '0');
    nodes.push(option(value, String(day)));
  }
  return nodes;
}

function dayOptionsHtml(month: string, selected: string): string {
  const options = [`<option value="">${esc(t('birthdays.yearlessDayPlaceholder'))}</option>`];
  for (let day = 1; day <= daysInMonthOfLeapYear(month); day++) {
    const value = String(day).padStart(2, '0');
    options.push(`<option value="${value}"${value === selected ? ' selected' : ''}>${day}</option>`);
  }
  return options.join('');
}

/**
 * DAS EINGABEFELD: Datum mit Jahr, darunter "Jahr unbekannt". Angehakt weicht
 * der Datumswaehler zwei Auswahlen fuer Monat und Tag - dieselbe Bauart wie der
 * Namenstag im selben Dialog. Ein Datumswaehler mit ausgeblendetem Jahr
 * verlangte trotzdem eines, und ein erfundenes Jahr ist genau der Fehler, um
 * den es geht.
 * @param opts
 */
export function birthDateFieldHtml({ id, label, value = '', yearUnknown = false, max = '', hint = '', required = false }: { id: string; label: string; value?: string | null; yearUnknown?: boolean | number; max?: string; hint?: string; required?: boolean }): string {
  return `
    <div class="form-group">
      <label class="form-label" for="${esc(id)}" id="${esc(id)}-label">${esc(label)}${required ? REQUIRED_MARK : ''}</label>
      ${birthDateControlHtml({ id, value, yearUnknown, max, required })}
      ${hint ? `<p class="form-hint">${esc(hint)}</p>` : ''}
    </div>`;
}

/**
 * Nur das Bedienelement, ohne Gruppe und Beschriftung: fuer Zeilen, die ihre
 * Beschriftung selbst setzen (`formRowHtml` in den Einstellungen, Profil und
 * Mitglied). Die Beschriftung muss die id `${id}-label` tragen - die Auswahl
 * ohne Jahr nennt sie als ihren Namen.
 * @param opts
 */
export function birthDateControlHtml({ id, value = '', yearUnknown = false, max = '', describedBy = '', required = false }: { id: string; value?: string | null; yearUnknown?: boolean | number; max?: string; describedBy?: string; required?: boolean }): string {
  const unknown = isYearUnknown(yearUnknown);
  const [, month = '', day = ''] = String(value || '').split('-');
  const described = describedBy ? ` aria-describedby="${esc(describedBy)}"` : '';
  return `
    <div class="birth-date-field" data-birth-date-field="${esc(id)}">
      <yuvomi-datepicker id="${esc(id)}" type="date"${required ? ' required' : ''}${max ? ` max="${esc(max)}"` : ''} value="${unknown ? '' : esc(value || '')}"${described}${unknown ? ' hidden' : ''}></yuvomi-datepicker>
      <div class="birth-date-field__yearless" id="${esc(id)}-yearless" role="group" aria-labelledby="${esc(id)}-label"${unknown ? '' : ' hidden'}>
        <select class="form-input birth-date-field__select" id="${esc(id)}-month" aria-label="${esc(t('birthdays.yearlessMonthLabel'))}">
          <option value="">${esc(t('birthdays.yearlessMonthPlaceholder'))}</option>
          ${monthOptions(unknown ? month : '')}
        </select>
        <select class="form-input birth-date-field__select" id="${esc(id)}-day" aria-label="${esc(t('birthdays.yearlessDayLabel'))}"${unknown && month ? '' : ' disabled'}>
          ${dayOptionsHtml(unknown ? month : '', unknown ? day : '')}
        </select>
        <input class="form-input birth-date-field__select" id="${esc(id)}-year" type="text" inputmode="numeric" maxlength="4" autocomplete="off" aria-label="${esc(t('birthdays.yearLabel'))}" placeholder="${esc(t('birthdays.yearLabel'))}" hidden>
      </div>
      <label class="toggle birth-date-field__toggle">
        <input type="checkbox" role="switch" id="${esc(id)}-year-unknown"${unknown ? ' checked' : ''}>
        <span class="toggle__track" aria-hidden="true"></span>
        <span>${esc(t('birthdays.yearUnknown'))}</span>
      </label>
    </div>`;
}

/** Was das Speichern aufhaelt: das Feld, an dem die Meldung steht, und ihr Text. */
export type BirthDateProblem = { field: HTMLElement; text: string };

/**
 * Verdrahtet das Feld und liefert den Leser. Beim Umschalten wandern Tag und
 * Monat mit, in beide Richtungen; das Jahr eines zuvor gewaehlten Datums kommt
 * zurueck, wenn man den Haken wieder wegnimmt.
 *
 * OHNE BEKANNTES JAHR BLEIBEN MONAT UND TAG STEHEN (#4231), und daneben
 * erscheint ein leeres Jahresfeld. Der Datumswaehler kann kein Datum ohne Jahr
 * halten; ihn zu fuellen hiesse, eines zu erfinden. Dasselbe gilt, wenn Tag und
 * Monat im gemerkten Jahr kein Datum ergeben (29.02.).
 * @param root
 * @param id
 * @returns
 */
export function wireBirthDateField(root: ParentNode, id: string): { read: () => { date: string | null; yearUnknown: boolean; raw: string; field: HTMLElement; problem: BirthDateProblem | null } } {
  const picker = root.querySelector<HTMLInputElement>(`#${id}`)!;
  const yearless = root.querySelector<HTMLElement>(`#${id}-yearless`)!;
  const monthSel = root.querySelector<HTMLSelectElement>(`#${id}-month`)!;
  const daySel = root.querySelector<HTMLSelectElement>(`#${id}-day`)!;
  const yearInput = root.querySelector<HTMLInputElement>(`#${id}-year`)!;
  const toggle = root.querySelector<HTMLInputElement>(`#${id}-year-unknown`)!;
  let rememberedYear = '';
  // Steht das Jahresfeld neben Monat und Tag, statt des Datumswaehlers?
  let askYear = false;

  const refreshDays = (preferred: string = ''): void => {
    daySel.replaceChildren(...dayOptionNodes(monthSel.value, preferred));
    daySel.disabled = !monthSel.value;
  };
  monthSel.addEventListener('change', () => refreshDays(daySel.value));

  /** Das Datum aus Jahr, Monat und Tag, oder '', wenn es keines gibt. */
  const dateOf = (year: string): string => {
    if (!/^[1-9]\d{3}$/.test(year) || !monthSel.value || !daySel.value) return '';
    const lastDay = new Date(Date.UTC(Number(year), Number(monthSel.value), 0)).getUTCDate();
    return Number(daySel.value) <= lastDay ? `${year}-${monthSel.value}-${daySel.value}` : '';
  };

  const showYearField = (withYear: boolean): void => {
    askYear = withYear;
    yearInput.hidden = !withYear;
    yearless.classList.toggle('birth-date-field__yearless--with-year', withYear);
  };

  toggle.addEventListener('change', () => {
    if (toggle.checked) {
      if (!askYear) {
        const [year = '', month = '', day = ''] = String(picker.value || '').split('-');
        rememberedYear = year;
        if (month) {
          monthSel.value = month;
          refreshDays(day);
        }
      } else {
        rememberedYear = yearInput.value.trim();
      }
      showYearField(false);
      picker.hidden = true;
      yearless.hidden = false;
      monthSel.focus();
      return;
    }
    const date = dateOf(rememberedYear);
    // Monat oder Tag gewaehlt, aber kein Datum daraus: beides bleibt sichtbar.
    if (!date && (monthSel.value || daySel.value)) {
      yearInput.value = rememberedYear;
      showYearField(true);
      yearInput.focus();
      return;
    }
    if (date) picker.value = date;
    yearless.hidden = true;
    picker.hidden = false;
  });

  return {
    read() {
      const unknown = toggle.checked;
      // `field`: wo eine Meldung zu einem fehlenden Datum steht - nie ein verborgenes.
      const result = (date: string | null, problem: BirthDateProblem | null = null) => (
        { date, yearUnknown: unknown, raw: date ?? '', field: picker.hidden ? monthSel : picker, problem }
      );
      if (!unknown && !askYear) return result(picker.value || null);
      const month = monthSel.value;
      const day = daySel.value;
      const year = unknown ? '' : yearInput.value.trim();
      if (!month && !day && !year) return result(null);
      if (!month || !day) return result(null, { field: monthSel, text: t('birthdays.yearlessIncomplete') });
      if (unknown) return result(`${YEAR_UNKNOWN_PLACEHOLDER}-${month}-${day}`);
      if (!/^[1-9]\d{3}$/.test(year)) return result(null, { field: yearInput, text: t('birthdays.yearMissing') });
      const date = dateOf(year);
      const max = picker.getAttribute('max');
      if (!date || (max && date > max)) return result(null, { field: yearInput, text: t('birthdays.yearInvalid') });
      return result(date);
    },
  };
}
