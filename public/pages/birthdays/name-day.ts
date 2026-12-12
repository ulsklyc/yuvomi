/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { esc } from '/utils/html.js';
import type { Birthday } from './types.ts';

export function daysInNameDayMonth(month: string | number | null | undefined) {
  const numeric = Number(month);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 12) return 0;
  return new Date(Date.UTC(2000, numeric, 0)).getUTCDate();
}

export function normalizeNameDaySelection(month: string | null | undefined, day: string | null | undefined) {
  const rawMonth = String(month ?? '').trim();
  const rawDay = String(day ?? '').trim();
  if (!rawMonth && !rawDay) return { value: null, complete: true };
  if (!rawMonth || !rawDay) return { value: null, complete: false };
  const monthNumber = Number(rawMonth);
  const dayNumber = Number(rawDay);
  if (!Number.isInteger(monthNumber) || !Number.isInteger(dayNumber)
      || dayNumber < 1 || dayNumber > daysInNameDayMonth(monthNumber)) {
    return { value: null, complete: false };
  }
  return {
    value: `${String(monthNumber).padStart(2, '0')}-${String(dayNumber).padStart(2, '0')}`,
    complete: true,
  };
}

function nameDayDayOptions(month: string, selectedDay = '') {
  const count = daysInNameDayMonth(month);
  const options = [`<option value="">${esc(t('birthdays.nameDayDayPlaceholder'))}</option>`];
  for (let day = 1; day <= count; day++) {
    const value = String(day).padStart(2, '0');
    options.push(`<option value="${value}"${value === selectedDay ? ' selected' : ''}>${day}</option>`);
  }
  return options.join('');
}

export function renderNameDayField(birthday: Pick<Birthday, 'name_day'> | null = null) {
  const [selectedMonth = '', selectedDay = ''] = String(birthday?.name_day || '').split('-');
  const monthFormatter = new Intl.DateTimeFormat(getLocale(), { month: 'long', timeZone: 'UTC' });
  const months = Array.from({ length: 12 }, (_, index) => {
    const value = String(index + 1).padStart(2, '0');
    const label = monthFormatter.format(new Date(Date.UTC(2000, index, 1)));
    return `<option value="${value}"${value === selectedMonth ? ' selected' : ''}>${esc(label)}</option>`;
  }).join('');
  return `
    <div class="form-group birthday-name-day">
      <span class="form-label" id="bd-name-day-label">${t('birthdays.nameDayLabel')}</span>
      <div class="birthday-name-day__controls" role="group" aria-labelledby="bd-name-day-label">
        <select class="form-input birthday-modal__select" id="bd-name-day-month" aria-label="${t('birthdays.nameDayMonthLabel')}">
          <option value="">${t('birthdays.nameDayMonthPlaceholder')}</option>
          ${months}
        </select>
        <select class="form-input birthday-modal__select" id="bd-name-day-day" aria-label="${t('birthdays.nameDayDayLabel')}"${selectedMonth ? '' : ' disabled'}>
          ${nameDayDayOptions(selectedMonth, selectedDay)}
        </select>
        <button class="btn btn--secondary birthday-name-day__clear" type="button" id="bd-name-day-clear" aria-label="${t('birthdays.nameDayClear')}" title="${t('birthdays.nameDayClear')}">
          <i data-lucide="x" aria-hidden="true"></i><span>${t('birthdays.nameDayClear')}</span>
        </button>
      </div>
      <div class="birthday-name-day__hint">${t('birthdays.nameDayHint')}</div>
    </div>`;
}

/**
 * Der Namenstag als Tag und Monat („12. Mai") - so steht er im Editor, als
 * Monat und Tag, ohne Jahr. Das Jahr 2000 ist ein Schaltjahr, der 29.02.
 * bleibt also ein gueltiger Tag.
 */
export function nameDayReadText(nameDay: string | null | undefined) {
  const [month, day] = String(nameDay || '').split('-').map(Number);
  if (!month || !day) return '';
  return new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, month - 1, day)));
}
