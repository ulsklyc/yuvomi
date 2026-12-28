/**
 * The edit visit dialog with its receipt field.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { btnLoading, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { parseAmountInput } from '/utils/money.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { amountAttrs } from '/utils/amount-attrs.ts';
import { maxUploadBytes, maxUploadMb } from '/utils/upload-limit.ts';
import { holdDocumentAttachStyle } from '/components/document-attach.ts';
import { pathAccess, mayWritePath } from '/utils/module-access.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { housekeepingHooks, state } from '../state.ts';
import { amountsHidden, dialogBody, money, readFileAsDataUrl, visitTextPayload } from '../common.ts';
import { readOnly } from '../access.ts';
import { loadData, loadStaffVisits } from '../data.ts';
import { receiptHiddenFromViewer } from '../views/visit-row.ts';
import { renderStaff } from '../views/staff.ts';
import type { HousekeepingVisit } from '../types.ts';

/**
 * Der Beleg im Einsatz-Dialog. Er schreibt in ein FREMDES Modul (#1265).
 *
 * Hochladen ist `POST /documents`, und der Server misst das als `documents`,
 * nicht als `housekeeping`. Wer die Haushaltshilfe pflegen, Dokumente aber nur
 * lesen darf, sah die Ablage, und das Speichern endete am 403 - vor dem
 * Einsatz selbst, der danach ungespeichert blieb. `applyModuleReadonly()` sieht
 * das nicht, es urteilt ueber das offene Nav-Modul. Gefragt wird deshalb AM
 * Bedienelement, mit dem Pfad, den die Handlung schreibt (Regel 1 in
 * utils/module-access.ts), und in den drei Stufen des Anhangsfelds
 * (components/document-attach.ts):
 *   - `write`: die Ablage wie bisher;
 *   - `read`: keine Ablage. Ein schon verknuepfter Beleg bleibt als Angabe
 *     stehen - gesetzt heisst sichtbar -, ohne Beleg faellt die Stelle weg;
 *   - `none`: nichts, dort antwortet schon das Lesen mit 403.
 * Die Verknuepfung selbst (`receipt_document_id`) speichert der Einsatz ueber
 * seinen eigenen Pfad, sie bleibt unangetastet.
 */
export function receiptField(visit: HousekeepingVisit): Markup {
  if (pathAccess('/documents') !== 'none' && receiptHiddenFromViewer(visit)) {
    return html`
        <dl class="housekeeping-report-details">
          <div><dt>${t('housekeeping.receiptLabel')}</dt><dd>${t('documentAttach.lockedPrivate')}</dd></div>
        </dl>`;
  }
  if (mayWritePath('/documents')) {
    return html`
        <label class="document-dropzone" id="housekeeping-receipt-dropzone" for="housekeeping-receipt-file">
          <input class="sr-only" id="housekeeping-receipt-file" type="file" accept="image/png,image/jpeg,image/webp,application/pdf,text/plain,text/csv">
          <span class="document-dropzone__icon">
            <i data-lucide="receipt" aria-hidden="true"></i>
          </span>
          <span class="document-dropzone__title">${t('housekeeping.receiptUploadTitle')}</span>
          <span class="document-dropzone__hint">${t('housekeeping.receiptUploadHint')}</span>
          <span class="document-dropzone__file" id="housekeeping-receipt-selected" ?hidden=${!visit.receipt_document_name}>
            ${visit.receipt_document_name || ''}
          </span>
        </label>`;
  }
  if (pathAccess('/documents') === 'none' || !visit.receipt_document_name) return nothing;
  return html`
        <dl class="housekeeping-report-details">
          <div><dt>${t('housekeeping.receiptLabel')}</dt><dd>${visit.receipt_document_name}</dd></div>
        </dl>`;
}

export function openVisitEditModal(visit: HousekeepingVisit, content: HTMLElement | null, { onDone }: { onDone?: (content: HTMLElement) => unknown } = {}) {
  // Der Riegel steht VOR jeder Vorbereitung, und ein bestehender Besuch geht
  // bei `read` als Leseansicht auf: der Einsatzbericht zeigt alles, was der
  // Dialog zeigt (Muster: `openNoteModal()` in notes.js, #1265 P1).
  if (readOnly()) {
    housekeepingHooks.openVisitReportModal(visit);
    return;
  }
  const worker = state.workers.find((item) => String(item.id) === String(visit.worker_id)) || null;
  // Der Tag des Besuchs auf der Uhr des Haushalts, nicht `check_in.slice(0, 10)`
  // (der UTC-Tag, #1540). Er geht beim Speichern als `original_date` mit: der
  // Server verschiebt den Besuch um den Abstand zu DIESEM Tag, weil seine Uhr
  // ohne eingestellte Haushaltszone eine andere sein kann als die des Browsers.
  const visitDay = zonedDateKey(visit.check_in);
  openModal({
    title: t('housekeeping.editVisit'),
    size: 'md',
    mount: dialogBody(html`
      <form id="housekeeping-visit-form" class="housekeeping-worker-form" novalidate>
        <label class="housekeeping-field">
          <span>${t('housekeeping.visitDate')}</span>
          <yuvomi-datepicker name="date" type="date" value="${visitDay}"></yuvomi-datepicker>
        </label>
        <div class="housekeeping-form-grid" ?hidden=${amountsHidden(visit.daily_rate)}>
          ${visit.rate_type === 'hourly' ? html`
            <label class="housekeeping-field">
              <span>${t('housekeeping.minutesWorked')}</span>
              <input name="minutes_worked" type="number" min="0" step="1" inputmode="numeric" id="hk-visit-minutes" ${fieldDefault(String(visit.minutes_worked ?? 0))}>
            </label>
            <label class="housekeeping-field">
              <span>${t('housekeeping.computedAmount')}</span>
              <output id="hk-visit-computed">${money(visit.daily_rate ?? 0)}</output>
            </label>
          ` : html`
            <label class="housekeeping-field">
              <span>${t('housekeeping.dailyRate')}</span>
              <input name="daily_rate" ${amountAttrs(state.currency, visit.daily_rate ?? 0)}>
            </label>
          `}
          <label class="housekeeping-field">
            <span>${t('housekeeping.extras')}</span>
            <input name="extras" ${amountAttrs(state.currency, visit.extras ?? 0)}>
          </label>
        </div>
        ${receiptField(visit)}
        <div class="modal-panel__footer">
          <button class="btn btn--secondary" type="button" data-action="close-modal">${t('common.cancel')}</button>
          <button class="btn btn--primary" type="submit">${t('common.save')}</button>
        </div>
      </form>
    `),
    onSave: (panel: HTMLElement) => {
      // The receipt this dialog already uploaded: after a failed save the next
      // try links it instead of storing the same file a second time.
      let uploaded: { file: File; id: number } | null = null;
      panel.querySelector<HTMLFormElement>('#housekeeping-visit-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (readOnly()) return;
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des
        // Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement))) return;
        const form = event.currentTarget as HTMLFormElement;
        const fields = form.elements as HTMLFormControlsCollection & Record<string, HTMLInputElement>;
        const dateValue = fields.date.value;
        const minutesWorked = visit.rate_type === 'hourly'
          ? Number(fields.minutes_worked?.value || 0)
          : null;
        // Die Betraege als TEXT (D1): "1.200" unter de ist abgewiesen und am
        // Feld benannt, nie still 1,2. 0 ist erlaubt, leer zaehlt als 0. Ein
        // Bestandswert neben dem Raster bleibt unangetastet speicherbar.
        if (reportFieldErrors([
          !dateValue && [fields.date, t('common.required')],
          visit.rate_type !== 'hourly' && amountFieldError(fields.daily_rate, state.currency, { sign: 'nonNegative', original: visit.daily_rate ?? null }),
          amountFieldError(fields.extras, state.currency, { sign: 'nonNegative', original: visit.extras ?? null }),
        ])) return;
        const dailyRate = visit.rate_type === 'hourly'
          ? null
          : (parseAmountInput(fields.daily_rate.value) ?? 0);
        const extras = parseAmountInput(fields.extras.value) ?? 0;
        // Der zweite Riegel fuer den Beleg: ohne Schreibrecht auf die
        // Dokumente wird nichts hochgeladen, auch wenn ein Feld aus einem
        // aelteren Stand noch eine Datei traegt. Der Einsatz speichert dann
        // mit der Verknuepfung, die er schon hat. Ebenso bei einem Beleg,
        // den der Server nicht nennt (#1358): ihn ersetzen weist der Server
        // mit 403 ab, das hochgeladene Dokument bliebe verwaist liegen.
        const file = mayWritePath('/documents') && !receiptHiddenFromViewer(visit)
          ? panel.querySelector<HTMLInputElement>('#housekeeping-receipt-file')?.files?.[0]
          : null;
        // Ein Beleg ueber der Grenze ist kein Fehlschlag des Speicherns,
        // sondern eine Eingabe, die nicht durchgeht: Satz und Abbruch VOR
        // jeder Anfrage (#2258). Im try geworfen, ueberschrieb ihn das catch.
        if (file && file.size > maxUploadBytes()) {
          showToast(t('documents.fileTooLarge', { size: maxUploadMb() }), 'danger');
          return;
        }
        let receiptDocumentId = visit.receipt_document_id || null;
        const submit = panel.querySelector<HTMLButtonElement>('[type="submit"]');
        const stopLoading = submit ? btnLoading(submit) : () => {};
        const modalContext = captureModalContext();
        try {
          if (file && uploaded?.file === file) {
            receiptDocumentId = uploaded.id;
          } else if (file) {
            const receipt = await api.post('/documents', {
              name: t('housekeeping.receiptDocumentName', {
                name: worker?.display_name || t('housekeeping.unnamedWorker'),
                date: dateText(dateValue),
              }),
              description: t('housekeeping.receiptDocumentDescription', {
                name: worker?.display_name || t('housekeeping.unnamedWorker'),
                date: dateText(dateValue),
              }),
              category: 'finance',
              visibility: 'family',
              status: 'active',
              allowed_member_ids: [],
              original_name: file.name,
              content_data: await readFileAsDataUrl(file),
              folder_key: 'housekeeping',
              folder_name: t('documents.housekeepingFolder'),
            });
            receiptDocumentId = receipt.data?.id || receiptDocumentId;
            if (receipt.data?.id) uploaded = { file, id: receipt.data.id };
          }
          await api.put(`/housekeeping/visits/${visit.id}`, {
            date: dateValue,
            original_date: visitDay,
            ...(visit.rate_type === 'hourly'
              ? { minutes_worked: minutesWorked }
              : { daily_rate: dailyRate }),
            extras,
            receipt_document_id: receiptDocumentId,
            ...visitTextPayload(worker, dateValue, dailyRate ?? visit.daily_rate, extras),
          });
          showToast(t('housekeeping.visitSavedToast'), 'success');
          await reloadAfterSave(() => loadData());
          state.staffLogMonth = dateValue.slice(0, 7);
          await reloadAfterSave(() => loadStaffVisits());
          closeModal({ force: true, context: modalContext });
          (onDone || renderStaff)(content!);
        } catch (err) {
          stopLoading();
          // A refusal may be about the receipt itself (gone meanwhile): then the next try uploads again.
          const status = (err as { status?: number })?.status ?? 0;
          if (status >= 400 && status < 500) uploaded = null;
          // Der Dialog bleibt offen mit der Eingabe; nur der Satz (#1909).
          showToast(errorSentence(err), 'danger');
        }
      });
    },
  });
  const panel = document.querySelector<HTMLElement>('.modal-panel')!;
  if (visit.rate_type === 'hourly') {
    const minutesInput = panel?.querySelector<HTMLInputElement>('#hk-visit-minutes');
    const computedOutput = panel?.querySelector<HTMLOutputElement>('#hk-visit-computed');
    function updateComputed() {
      if (!minutesInput || !computedOutput) return;
      const mins = Math.max(0, Number(minutesInput.value) || 0);
      const rounded = Math.round(mins / 15) * 15;
      const amount = (rounded / 60) * (Number(visit.hourly_rate) || 0);
      const fmt = getNumberFormat({ style: 'currency', currency: state.currency || 'EUR' });
      computedOutput.textContent = fmt.format(amount);
    }
    minutesInput?.addEventListener('input', updateComputed);
    updateComputed();
  }
  holdDocumentAttachStyle(panel?.querySelector<HTMLElement>('#housekeeping-receipt-dropzone'));
  const receiptInput = panel?.querySelector<HTMLInputElement>('#housekeeping-receipt-file');
  const receiptSelected = panel?.querySelector<HTMLElement>('#housekeeping-receipt-selected');
  receiptInput?.addEventListener('change', () => {
    const file = receiptInput!.files?.[0];
    if (!receiptSelected) return;
    receiptSelected.hidden = !file && !visit.receipt_document_name;
    receiptSelected.textContent = file
      ? t('documents.selectedFileLabel', { name: file.name })
      : (visit.receipt_document_name || '');
  });
  if (window.lucide) window.lucide.createIcons({ el: panel });
}
