/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 * Zweck: das Eingabefeld fuer einen lunaren Geburtstag (农历, #2759) - Monat
 * (mit Schaltmonats-Haken) und Tag des Mondkalenders, ohne Jahr (das erhebt
 * diese Eingabe nicht - siehe lunarAwareBirthDateText in ../common.ts). Baut
 * auf demselben Muster wie der Namenstag (name-day.ts): zwei Auswahlen plus
 * ein Zusatz, hier der Schaltmonats-Haken statt eines "Loeschen"-Knopfs.
 */

import { t } from '/i18n.js';
import { html } from 'lit-html';
import type { Birthday } from './types.ts';

const LUNAR_MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '腊月'];

export function renderLunarDateField(birthday: Pick<Birthday, 'lunar_month' | 'lunar_day' | 'lunar_leap'> | null = null) {
  const selectedMonth = birthday?.lunar_month ? String(birthday.lunar_month).padStart(2, '0') : '';
  const selectedDay = birthday?.lunar_day ? String(birthday.lunar_day).padStart(2, '0') : '';
  const leap = Boolean(birthday?.lunar_leap);
  const months = LUNAR_MONTH_NAMES.map((name, index) => {
    const value = String(index + 1).padStart(2, '0');
    return html`<option value=${value} ?selected=${value === selectedMonth}>${name}</option>`;
  });
  const days = Array.from({ length: 30 }, (_, index) => {
    const value = String(index + 1).padStart(2, '0');
    return html`<option value=${value} ?selected=${value === selectedDay}>${index + 1}</option>`;
  });
  return html`
    <div class="birthday-lunar-date" role="group" aria-labelledby="bd-birth-date-label">
      <div class="birthday-lunar-date__controls">
        <select class="form-input birthday-modal__select" id="bd-lunar-month" aria-label=${t('birthdays.lunarMonthLabel')}>
          <option value="">${t('birthdays.yearlessMonthPlaceholder')}</option>
          ${months}
        </select>
        <select class="form-input birthday-modal__select" id="bd-lunar-day" aria-label=${t('birthdays.lunarDayLabel')}>
          <option value="">${t('birthdays.yearlessDayPlaceholder')}</option>
          ${days}
        </select>
      </div>
      <label class="toggle birthday-lunar-date__leap">
        <input type="checkbox" role="switch" id="bd-lunar-leap" ?checked=${leap}>
        <span class="toggle__track" aria-hidden="true"></span>
        <span>${t('birthdays.lunarLeapLabel')}</span>
      </label>
    </div>`;
}

/** Liest die lunare Auswahl: `complete` ist false bei nur einer der beiden Auswahlen. */
export function readLunarDateSelection(panel: ParentNode): { complete: boolean; value: { month: number; day: number; leap: boolean } | null } {
  const month = (panel.querySelector('#bd-lunar-month') as HTMLSelectElement | null)?.value || '';
  const day = (panel.querySelector('#bd-lunar-day') as HTMLSelectElement | null)?.value || '';
  const leap = (panel.querySelector('#bd-lunar-leap') as HTMLInputElement | null)?.checked ?? false;
  if (!month && !day) return { complete: false, value: null };
  if (!month || !day) return { complete: false, value: null };
  return { complete: true, value: { month: Number(month), day: Number(day), leap } };
}
