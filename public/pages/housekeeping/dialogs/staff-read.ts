/**
 * The read-only staff profile dialog.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t } from '/i18n.js';
import { birthDateText } from '/utils/birth-date.ts';
import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { openModal } from '/components/modal/index.ts';
import { amountsHidden, avatarFace, dialogBody, money, scheduleLabel } from '../common.ts';
import type { HousekeepingWorker } from '../types.ts';

/**
 * Das Profil einer Person bei `housekeeping: read`: Leseansicht, sonst nichts
 * (#1265 P6, Muster: `openNoteReadModal()` in notes.js, #1265 P1).
 *
 * Warum ein eigener Dialog und nicht der Bearbeiten-Dialog mit gesperrten
 * Feldern: jedes Stueck davon SCHREIBT - das Bild waehlt eine Datei, jedes Feld
 * ist eine Eingabe, die Fusszeile speichert. Uebrig bleiben die Werte, und genau
 * die zeigt dieser Dialog: alles, was der Bearbeiten-Dialog zeigt, und nichts,
 * was er nicht zeigt. Der Tarif erscheint wie dort nur mit dem Satz, der zur
 * Abrechnungsart gehoert.
 *
 * Die Antwort folgt dem DATENSATZ: ein leeres Feld (kein Benutzername, keine
 * E-Mail, keine Notiz) bekommt keine Zeile - ein Strich waere ein Wert, den es
 * nicht gibt. Die beiden Farben stehen als Farbfeld MIT ihrem Wert, damit die
 * Auskunft nicht allein an der Farbe haengt.
 */
export function openStaffReadModal(worker: HousekeepingWorker) {
  const hourly = worker.rate_type === 'hourly';
  const row = (labelKey: string, value: Markup | string) => html`
          <div><dt>${t(labelKey)}</dt><dd>${value}</dd></div>`;
  const swatch = (color: string) => html`<span class="housekeeping-swatch" style="--swatch:${color}" aria-hidden="true"></span>${color}`;
  openModal({
    title: t('housekeeping.profileTitle'),
    size: 'md',
    mount: dialogBody(html`
      <div class="housekeeping-report-modal" data-view="read">
        <div class="housekeeping-staff-row">
          <div class="housekeeping-avatar" style="background:${worker.avatar_color || 'var(--module-housekeeping)'}">
            ${avatarFace(worker.avatar_data, worker.display_name)}
          </div>
          <div>
            <strong>${worker.display_name}</strong>
          </div>
        </div>
        <dl class="housekeeping-report-details">
          ${worker.username ? row('housekeeping.workerUsername', worker.username) : nothing}
          ${worker.phone ? row('housekeeping.workerPhone', worker.phone) : nothing}
          ${worker.email ? row('housekeeping.workerEmail', worker.email) : nothing}
          ${worker.birth_date ? row('housekeeping.workerBirthDate', birthDateText(worker.birth_date, worker.birth_year_unknown as boolean | number)) : nothing}
          ${worker.rate_type === 'none' ? row('housekeeping.rateType', t('housekeeping.rateNone')) : amountsHidden(worker.daily_rate) ? nothing : html`${row('housekeeping.rateType', t(hourly ? 'housekeeping.rateHourly' : 'housekeeping.rateDaily'))}
          ${hourly
    ? row('housekeeping.hourlyRate', money(worker.hourly_rate))
    : row('housekeeping.dailyRate', money(worker.daily_rate))}
          ${row('housekeeping.paymentSchedule', scheduleLabel(worker.payment_schedule))}`}
          ${worker.calendar_color ? row('housekeeping.calendarColor', swatch(worker.calendar_color)) : nothing}
          ${worker.avatar_color ? row('housekeeping.profileColor', swatch(worker.avatar_color)) : nothing}
          ${worker.notes ? html`
          <div class="housekeeping-report-details__block"><dt>${t('housekeeping.workerNotes')}</dt><dd>${worker.notes}</dd></div>` : nothing}
        </dl>
      </div>
    `),
  });
}
