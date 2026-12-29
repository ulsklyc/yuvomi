/**
 * The visit report dialog.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { openModal, closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { amountsHidden, avatarFace, dialogBody, scheduleLabel, visitTimeText, money } from '../common.ts';
import { readOnly } from '../access.ts';
import { loadData } from '../data.ts';
import { payVisit, unpayVisit } from '../visit-actions.ts';
import { visitWorkDetails, visitReceiptDetail } from '../views/visit-row.ts';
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
  let footerAction: Markup = nothing;
  if (writable && visit.can_mark_paid) {
    footerAction = html`
          <button class="btn btn--primary" type="button" id="visit-report-pay">
            <i data-lucide="check" class="icon-sm" aria-hidden="true"></i>${t('housekeeping.markPaid')}
          </button>`;
  } else if (writable && visit.can_mark_unpaid) {
    footerAction = html`
          <button class="btn btn--secondary" type="button" id="visit-report-unpay">
            <i data-lucide="rotate-ccw" class="icon-sm" aria-hidden="true"></i>${t('housekeeping.markUnpaid')}
          </button>`;
  }
  openModal({
    title: t('housekeeping.visitReportDetails'),
    size: 'md',
    mount: dialogBody(html`
      <div class="housekeeping-report-modal">
        <div class="housekeeping-staff-row">
          <div class="housekeeping-avatar" style="background:${visit.worker_avatar_color || 'var(--module-housekeeping)'}">
            ${avatarFace(visit.worker_avatar_data, visit.worker_name || '', visit.worker_name || 'HK')}
          </div>
          <div>
            <strong>${visit.worker_name || t('housekeeping.unnamedWorker')}</strong>
            ${amountsHidden(visit.total_amount) ? nothing : html`<span>${scheduleLabel(visit.payment_schedule)}</span>`}
          </div>
        </div>
        <dl class="housekeeping-report-details">
          <div><dt>${t('housekeeping.visitDate')}</dt><dd>${dateText(visit.check_in, { weekday: true })} · ${amountsHidden(visit.total_amount) ? visitTimeText(visit) : formatTime(visit.check_in)}</dd></div>
          ${visitWorkDetails(visit)}
          ${amountsHidden(visit.total_amount) ? nothing : html`
          <div><dt>${t('housekeeping.extras')}</dt><dd>${money(visit.extras)}</dd></div>
          <div><dt>${t('housekeeping.totalPayment')}</dt><dd>${money(visit.total_amount)}</dd></div>
          <div><dt>${t('housekeeping.paymentStatus')}</dt><dd>${paid ? t('housekeeping.paymentPaid') : t('housekeeping.paymentPending')}</dd></div>`}
          ${visit.payment_task_id ? html`<div><dt>${t('housekeeping.paymentTask')}</dt><dd>#${visit.payment_task_id}</dd></div>` : nothing}
          ${visit.calendar_event_id ? html`<div><dt>${t('housekeeping.calendarEvent')}</dt><dd>#${visit.calendar_event_id}</dd></div>` : nothing}
          ${visitReceiptDetail(visit)}
        </dl>
        ${footerAction !== nothing || editable ? html`
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${editable ? html`<button class="btn ${visit.can_mark_paid ? 'btn--secondary' : 'btn--primary'}" type="button" id="visit-report-edit">
            <i data-lucide="pencil" class="icon-sm" aria-hidden="true"></i>${t('common.edit')}
          </button>` : nothing}
          ${footerAction}
        </div>` : nothing}
      </div>
    `),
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
