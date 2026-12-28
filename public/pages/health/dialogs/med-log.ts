/**
 * The dialog of one medication log entry.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { openModal, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { readOnly } from '../access.ts';
import { findMedLog } from '../views/meds-model.ts';
import { deleteRowWithUndo } from '../undo-delete.ts';
import { reportError } from '../reload.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Einen Dosis-Eintrag korrigieren oder zurücknehmen (#701).
 *
 * Vorher gab es nur take/skip, also zwei Einbahnstraßen: ein Fehlgriff blieb
 * für immer stehen, und zwar nicht nur in der App, sondern auch im Export.
 *
 * Gelöscht werden kann nur, was nicht aus einem Zeitplan stammt. Ein geplanter
 * Eintrag wird zurückgenommen ("steht aus") statt entfernt, weil der Scheduler
 * ihn sonst beim nächsten Lauf wieder anlegt - das Löschen sähe aus wie ein
 * Erfolg und wäre eine Rückkehr auf Raten. Der Server weist es entsprechend ab.
 */
export function openMedLogModal(logId: number) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const entry = findMedLog(logId);
  if (!entry) return;

  const when = entry.taken_at || entry.scheduled_at || entry.created_at || '';
  const dateValue = String(when).slice(0, 10);
  const timeValue = String(when).length >= 16 ? String(when).slice(11, 16) : '';
  const isScheduled = Boolean(entry.schedule_id);

  const dialog = openModal({
    title: t('health.meds.log.editTitle'),
    size: 'sm',
    mount(body) {
      draw(body, html`
        <form id="medlog-form" class="form-stack" novalidate>
          <p class="form-hint">${entry.medName}</p>
          <div class="form-field">
            <label class="form-label" for="medlog-status">${t('health.meds.log.statusLabel')}</label>
            <select class="form-input" id="medlog-status">
              <option value="taken" ?selected=${entry.status === 'taken'}>${t('health.meds.status.taken')}</option>
              <option value="skipped" ?selected=${entry.status === 'skipped'}>${t('health.meds.status.skipped')}</option>
              <option value="pending" ?selected=${entry.status === 'pending'}>${t('health.meds.log.statusPending')}</option>
            </select>
          </div>
          <div class="modal-grid modal-grid--2" id="medlog-when">
            <div class="form-field">
              <label class="form-label" for="medlog-date">${t('health.meds.log.dateLabel')}</label>
              <yuvomi-datepicker id="medlog-date" type="date" value="${dateValue}"></yuvomi-datepicker>
            </div>
            <div class="form-field">
              <label class="form-label" for="medlog-time">${t('health.meds.log.timeLabel')}</label>
              <yuvomi-datepicker id="medlog-time" type="time" value="${timeValue}"></yuvomi-datepicker>
            </div>
          </div>
          <p class="form-hint">${isScheduled ? t('health.meds.log.scheduledHint') : t('health.meds.log.adhocHint')}</p>

          <div class="modal-panel__footer modal-panel__footer--plain">
            ${isScheduled ? nothing : html`<button type="button" class="btn btn--danger-outline" data-action="medlog-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>`}
            <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary">${t('common.save')}</button>
          </div>
        </form>`);
    },
    onSave(panel) {
      if (window.lucide) window.lucide.createIcons({ el: panel });

      const statusField = panel.querySelector('#medlog-status');
      const whenBox = panel.querySelector('#medlog-when');
      // Ein Zeitpunkt gehört zu "genommen". Bei den anderen beiden Ständen wäre
      // er ein Widerspruch in derselben Zeile, deshalb tritt er dort weg.
      //
      // `style.display` statt des hidden-Attributs: `.modal-grid` setzt
      // `display: grid`, und eine Klassenregel schlägt das Attribut - das Feld
      // wäre trotz `hidden` sichtbar geblieben.
      const syncWhen = () => { whenBox.style.display = statusField.value === 'taken' ? '' : 'none'; };
      statusField.addEventListener('change', syncWhen);
      syncWhen();

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="medlog-delete"]')?.addEventListener('click', () => deleteMedLog(entry, dialog));

      panel.querySelector('#medlog-form').addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        const submitBtn = panel.querySelector('[type="submit"]');
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const status = statusField.value;
        const body: { status: string; taken_at?: string; stock_deduct?: number; stock_credit?: number } = { status };
        if (status === 'taken') {
          const date = panel.querySelector('#medlog-date')?.value || dateValue;
          const time = panel.querySelector('#medlog-time')?.value || '00:00';
          if (date) body.taken_at = `${date}T${time.length === 5 ? time : '00:00'}:00`;
        }
        // Bestand wandert mit dem Statuswechsel (#3176), wie beim Abhaken
        // selbst: nur der tatsaechliche Wechsel bucht, in derselben Anfrage.
        // Ob es ein Wechsel IST, entscheidet der Server am aktuellen Stand der
        // Zeile, nicht der Dialog an seinem Schnappschuss vom Oeffnen: hat ein
        // anderer Tab den Eintrag inzwischen geaendert, fehlte sonst der Betrag
        // zu einem echten Wechsel (Codex-Review zu #3232). Der Betrag geht
        // deshalb immer mit; bleibt der Stand gleich, bucht der Server nichts.
        const dose = entry.dose_qty != null && Number.isFinite(entry.dose_qty) ? entry.dose_qty : null;
        if (dose != null) {
          if (status === 'taken') body.stock_deduct = dose;
          else body.stock_credit = dose;
        }
        submitBtn.disabled = true;
        try {
          await api.patch(`/health/logs/${entry.id}`, body);
          dialog.close({ force: true });
          showToast(t('health.meds.log.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadMedViews!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] med log save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.meds.log.saveError', healthHooks.reloadMedViews);
        }
      });
    },
  });
}

export function deleteMedLog(entry: { id: number } | null, dialog?: DialogHandle) {
  if (!entry?.id) return;
  dialog?.close({ force: true });
  deleteRowWithUndo({
    area: 'medLogs', id: entry.id, path: `/health/logs/${entry.id}`,
    message: t('health.meds.log.deleted'), reload: healthHooks.reloadMedViews!, errorKey: 'health.meds.log.saveError',
  });
}
