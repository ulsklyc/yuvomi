/**
 * The period dialog.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { openModal, dialogInitialFocus, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { cycle } from '../views/cycle-model.ts';
import { readOnly } from '../access.ts';
import { deleteRowWithUndo } from '../undo-delete.ts';
import { reportError } from '../reload.ts';
import type { CyclePeriodRow } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

// Sichtbarkeit für ein Zyklus-Event vorauswählen: bestehender Wert gewinnt,
// sonst greift die persönliche Default-Preference aus den Cycle-Settings,
// sonst 'private'. Pro Event bleibt die Auswahl im Modal überschreibbar.
export function cycleVisibilityFor(row: { visibility?: string | null } | null | undefined) {
  return row?.visibility || cycle.settings?.default_visibility || 'private';
}

// --------------------------------------------------------
// Perioden-Modal (Anlegen/Bearbeiten inkl. Löschen)
// --------------------------------------------------------

// A-3: Serverseitig (server/routes/health/cycle.js) werden ueberlappende und
// zukuenftige Perioden bewusst zugelassen (Speichern bleibt erlaubt) - nur die
// weiche, nicht blockierende Warnung im Modal ist neu. Ueberlappung: zwei
// Bereiche [start,end] ueberschneiden sich, wenn jeweils der Beginn des einen
// nicht nach dem Ende des anderen liegt; eine laufende Periode (kein end_date)
// zaehlt dabei als bis auf Weiteres offen.
function periodOverlapsExisting(start: string, end: string | null | undefined, periods: CyclePeriodRow[], excludeId?: number | null) {
  const aEnd = end || '9999-12-31';
  return periods.some((p) => {
    if (excludeId && p.id === excludeId) return false;
    const bStart = String(p.start_date).slice(0, 10);
    const bEnd = p.end_date ? String(p.end_date).slice(0, 10) : '9999-12-31';
    return start <= bEnd && bStart <= aEnd;
  });
}

export function openPeriodModal(period: CyclePeriodRow | null) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const isEdit = Boolean(period && period.id);
  const startVal = isEdit ? String(period!.start_date).slice(0, 10) : todayKey();
  const endVal = isEdit && period!.end_date ? String(period!.end_date).slice(0, 10) : '';

  const dialog = openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.cycle.period.edit') : t('health.cycle.period.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'sm',
    mount(body) {
      draw(body, html`
      <form id="cycle-period-form" class="form-stack" novalidate>
        <div class="modal-grid modal-grid--2">
          <div class="form-field">
            <label class="form-label" for="cycle-start">${t('health.cycle.field.startDate')}</label>
            <yuvomi-datepicker id="cycle-start" type="date" value="${startVal}"></yuvomi-datepicker>
          </div>
          <div class="form-field">
            <label class="form-label" for="cycle-end">${t('health.cycle.field.endDate')}</label>
            <yuvomi-datepicker id="cycle-end" type="date" value="${endVal}"></yuvomi-datepicker>
          </div>
        </div>
        <p class="cycle-hint cycle-hint--warning" data-role="period-warning" hidden></p>
        <div class="form-field">
          <label class="form-label" for="cycle-visibility">${t('health.cycle.field.visibility')}</label>
          <select class="form-input" id="cycle-visibility">
            <option value="private" ?selected=${cycleVisibilityFor(period) !== 'family'}>${t('health.cycle.visibility.private')}</option>
            <option value="family" ?selected=${cycleVisibilityFor(period) === 'family'}>${t('health.cycle.visibility.family')}</option>
          </select>
        </div>
        <div class="form-field">
          <label class="form-label" for="cycle-note">${t('health.cycle.field.note')}</label>
          <textarea class="form-input" id="cycle-note" rows="2" maxlength="2000" .value=${live(period?.note || '')}></textarea>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button type="button" class="btn btn--danger-outline" data-action="cycle-delete-period"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>`);
    },
    onSave(panel) {
      // A-3: nicht blockierende Warnung bei Zukunftsdatum/Ueberschneidung -
      // aktualisiert bei jeder Datumsaenderung, Speichern bleibt moeglich.
      const startEl = panel.querySelector('#cycle-start');
      const endEl = panel.querySelector('#cycle-end');
      const warnEl = panel.querySelector('[data-role="period-warning"]');
      const updateWarning = () => {
        const start = startEl.value;
        const end = endEl.value;
        const messages = [];
        if (start && start > todayKey()) messages.push(t('health.cycle.period.warningFuture'));
        if (start && periodOverlapsExisting(start, end, cycle.periods, period?.id)) messages.push(t('health.cycle.period.warningOverlap'));
        warnEl.textContent = messages.join(' ');
        warnEl.hidden = messages.length === 0;
      };
      startEl.addEventListener('input', updateWarning);
      endEl.addEventListener('input', updateWarning);
      updateWarning();

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="cycle-delete-period"]')?.addEventListener('click', () => deletePeriod(period, dialog));
      panel.querySelector('#cycle-period-form').addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector('[type="submit"]');
        const start = panel.querySelector('#cycle-start').value;
        const end = panel.querySelector('#cycle-end').value;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        // Der Fehler steht am Feld, das ihn traegt, statt als ortloser Toast.
        if (reportFieldErrors([
          ...constraintErrors(e.currentTarget as HTMLFormElement),
          !start && [panel.querySelector('#cycle-start'), t('common.required')],
          start && end && end < start && [panel.querySelector('#cycle-end'), t('health.cycle.endBeforeStart')],
        ])) return;
        const body = {
          start_date: start,
          end_date: end || null,
          visibility: panel.querySelector('#cycle-visibility').value || 'private',
          note: panel.querySelector('#cycle-note').value.trim() || null,
        };
        submitBtn.disabled = true;
        try {
          if (isEdit) await api.patch(`/health/cycle/periods/${period!.id}`, body);
          else { await api.post('/health/cycle/periods', body); cycle.anchor = start; }
          dialog.close({ force: true });
          showToast(t('health.cycle.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadCycle!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] cycle period save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.cycle.saveError', healthHooks.reloadCycle);
        }
      });
    },
  });
}

export function deletePeriod(period: CyclePeriodRow | null | undefined, dialog?: DialogHandle) {
  if (!period?.id) return;
  dialog?.close({ force: true });
  deleteRowWithUndo({
    area: 'cyclePeriods', id: period.id, path: `/health/cycle/periods/${period.id}`,
    message: t('health.cycle.periodDeleted'), reload: healthHooks.reloadCycle!, errorKey: 'health.cycle.deleteError',
  });
}
