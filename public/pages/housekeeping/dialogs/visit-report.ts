/**
 * The visit report dialog.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { initials } from '/utils/initials.js';
import { openModal, closeModal, refocusAfterRender } from '/components/modal.js';
import { amountsHidden, scheduleLabel, visitTimeText, money } from '../common.ts';
import { readOnly } from '../access.ts';
import { loadData } from '../data.ts';
import { payVisit, unpayVisit } from '../visit-actions.ts';
import { visitWorkDetailsHtml, visitReceiptDetailHtml } from '../views/visit-row.ts';
import { renderReports } from '../views/reports.ts';
import { openVisitEditModal } from './visit-edit.ts';
import type { HousekeepingVisit } from '../types.ts';

/* `onRefresh` rendert die Ansicht neu, aus der der Bericht geoeffnet wurde (Uebersicht,
 * Personal, Deep-Link). Ohne ihn ist es der Berichte-Tab in `content`. */
export function openVisitReportModal(visit: HousekeepingVisit, content: HTMLElement | null = null, { onRefresh = null }: { onRefresh?: (() => unknown) | null } = {}) {
  const paid = !!visit.paid_at;
  // Die Ruecknahme bietet nur an, wem der Server sie zugesteht
  // (`can_mark_unpaid`, #1136) - die Admin-Regel wird hier nicht nachgebaut.
  // Bei `housekeeping: read` liest der Bericht nur: weder Bezahlen noch
  // Zuruecknehmen, auch wenn die Felder aus einer aelteren Antwort stammen.
  const writable = !readOnly();
  // DER BERICHT IST EIN LESEBLATT (R23 S10, Critique G2 P2). Er trug
  // "Abbrechen" neben "Als bezahlt markieren" - Abbrechen von nichts, das
  // Blatt schliesst das X - und keinen Weg zum Bearbeiten, den es nur im
  // Mehr-Menue der Zeile gab. Jetzt: Bearbeiten (wo der Server es zugesteht)
  // und die Zahlung; ist keine Zahlung offen, ist Bearbeiten die Hauptaktion.
  const editable = writable && visit.can_edit;
  let footerAction = '';
  if (writable && visit.can_mark_paid) {
    footerAction = `
          <button class="btn btn--primary" type="button" id="visit-report-pay">
            <i data-lucide="check" class="icon-sm" aria-hidden="true"></i>${esc(t('housekeeping.markPaid'))}
          </button>`;
  } else if (writable && visit.can_mark_unpaid) {
    footerAction = `
          <button class="btn btn--secondary" type="button" id="visit-report-unpay">
            <i data-lucide="rotate-ccw" class="icon-sm" aria-hidden="true"></i>${esc(t('housekeeping.markUnpaid'))}
          </button>`;
  }
  openModal({
    title: t('housekeeping.visitReportDetails'),
    size: 'md',
    content: `
      <div class="housekeeping-report-modal">
        <div class="housekeeping-staff-row">
          <div class="housekeeping-avatar" style="background:${esc(visit.worker_avatar_color) || 'var(--module-housekeeping)'}">
            ${visit.worker_avatar_data ? `<img src="${esc(visit.worker_avatar_data)}" alt="${esc(visit.worker_name || '')}">` : esc(initials(visit.worker_name || 'HK'))}
          </div>
          <div>
            <strong>${esc(visit.worker_name || t('housekeeping.unnamedWorker'))}</strong>
            ${amountsHidden(visit.total_amount) ? '' : `<span>${esc(scheduleLabel(visit.payment_schedule))}</span>`}
          </div>
        </div>
        <dl class="housekeeping-report-details">
          <div><dt>${esc(t('housekeeping.visitDate'))}</dt><dd>${esc(dateText(visit.check_in, { weekday: true }))} · ${esc(amountsHidden(visit.total_amount) ? visitTimeText(visit) : formatTime(visit.check_in))}</dd></div>
          ${visitWorkDetailsHtml(visit)}
          ${amountsHidden(visit.total_amount) ? '' : `
          <div><dt>${esc(t('housekeeping.extras'))}</dt><dd>${esc(money(visit.extras))}</dd></div>
          <div><dt>${esc(t('housekeeping.totalPayment'))}</dt><dd>${esc(money(visit.total_amount))}</dd></div>
          <div><dt>${esc(t('housekeeping.paymentStatus'))}</dt><dd>${esc(paid ? t('housekeeping.paymentPaid') : t('housekeeping.paymentPending'))}</dd></div>`}
          ${visit.payment_task_id ? `<div><dt>${esc(t('housekeeping.paymentTask'))}</dt><dd>#${esc(visit.payment_task_id)}</dd></div>` : ''}
          ${visit.calendar_event_id ? `<div><dt>${esc(t('housekeeping.calendarEvent'))}</dt><dd>#${esc(visit.calendar_event_id)}</dd></div>` : ''}
          ${visitReceiptDetailHtml(visit)}
        </dl>
        ${footerAction || editable ? `
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${editable ? `<button class="btn ${visit.can_mark_paid ? 'btn--secondary' : 'btn--primary'}" type="button" id="visit-report-edit">
            <i data-lucide="pencil" class="icon-sm" aria-hidden="true"></i>${esc(t('common.edit'))}
          </button>` : ''}
          ${footerAction}
        </div>` : ''}
      </div>
    `,
    onSave(panel: HTMLElement) {
      panel.querySelector('#visit-report-edit')?.addEventListener('click', () => {
        closeModal({ force: true });
        openVisitEditModal(visit, content, {
          onDone: async () => {
            if (onRefresh) await onRefresh();
            else if (content?.isConnected) renderReports(content);
            refocusAfterRender();
          },
        });
      });
      panel.querySelector('#visit-report-pay')?.addEventListener('click', () => payVisit(visit, async () => {
        closeModal({ force: true });
        await loadData();
        if (onRefresh) await onRefresh();
        else if (content?.isConnected) renderReports(content);
        refocusAfterRender();
      }));
      panel.querySelector('#visit-report-unpay')?.addEventListener('click', () => unpayVisit(visit, async () => {
        closeModal({ force: true });
        await loadData();
        if (onRefresh) await onRefresh();
        else if (content?.isConnected) renderReports(content);
        refocusAfterRender();
      }));
    },
  });
}
