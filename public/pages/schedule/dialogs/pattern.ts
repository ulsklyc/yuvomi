/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, fieldDefault, isEmptyMarkup } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { scheduleMod, scheduleHooks } from '../state.ts';
import { patternDaysExceedingCycleLength, findOverlappingActivePattern } from '../model.ts';
import { canWrite, userName } from '../access.ts';
import { scheduleErrorMessage } from '../errors.ts';
import { formData } from '../form-values.ts';
import { formField, patternFields } from '../form-fields.ts';
import { patternDaysEditorHtml, updateCycleDayHeadersFor, dayRowFieldsHtml } from '../views/patterns.ts';
import { wireEditorActions, syncPatternDayGroups, collectPatternDays } from './editor.ts';
import type { SchedulePattern } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

type PatternForm = HTMLFormElement & { elements: HTMLFormControlsCollection & { is_active: HTMLInputElement } };

/**
 * Bearbeiten eines Schichtplans: DERSELBE Dialog wie das Anlegen (Entscheidung
 * R17, E1), dazu die Zyklustage - und EIN "Speichern" fuer beides. Ohne
 * Schreibrecht ist er eine Leseansicht: alle Felder gesperrt, im Fuss nur
 * "Schliessen".
 */
export function openPatternEditModal(pattern: SchedulePattern) {
  const writable = canWrite(pattern.user_id);
  const view = html`<form id="schedule-edit-form" novalidate class="form-stack schedule-modal-form" data-form="pattern-update" data-id="${pattern.id}">${formField(t('schedule.owner'), (id) => html`<input id="${id}" class="form-input" readonly ${fieldDefault(userName(pattern.user_id))}>`)}<fieldset class="schedule-pattern-fields" data-field="pattern-fields" ?disabled=${!writable}>${patternFields(pattern)}</fieldset>${patternDaysEditorHtml(pattern, writable)}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t(writable ? 'common.cancel' : 'common.close')}</button>${writable ? html`<button type="submit" class="btn btn--primary">${t('schedule.save')}</button>` : nothing}</div></form>`;
  openModal({
    title: writable ? t('schedule.editPattern') : pattern.name,
    size: 'md',
    mount: (body: HTMLElement) => draw(body, view),
    dirtyGuard: writable,
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-edit-form') as HTMLFormElement | null;
      if (!writable) return;
      wireEditorActions(form);
      const onFieldEdit = (event: Event) => {
        const name = (event.target as Element)?.getAttribute?.('name');
        if (name === 'cycle_length') syncPatternDayGroups(form as HTMLFormElement);
        updateCycleDayHeadersFor(event.target as HTMLElement);
      };
      form?.addEventListener('input', onFieldEdit);
      form?.addEventListener('change', (event) => {
        onFieldEdit(event);
        // Der gewaehlte Schichttyp entscheidet, welche Felder die Zeile zeigt -
        // ein Wechsel baut den Unterblock neu aus dem NEUEN Typ, ohne die
        // bereits getippten Werte anderer Zeilen anzufassen.
        if (!(event.target as Element).matches?.('[data-day]')) return;
        const row = (event.target as HTMLElement).closest('[data-day-row]');
        const existing = row?.querySelector('[data-day-row-fields]');
        const fields = dayRowFieldsHtml((event.target as HTMLSelectElement).value);
        if (existing) {
          draw(existing, fields, 'afterend');
          existing.remove();
        } else if (!isEmptyMarkup(fields)) draw(row!, fields, 'beforeend');
      });
      form?.addEventListener('submit', savePatternEdit);
    },
  });
}

/**
 * In welcher Reihenfolge Angaben und Tage geschrieben werden. Der Server
 * weist eine Zykluslaenge ab, die belegte Tage ausschliesst, und Tage jenseits
 * der gespeicherten Laenge: wird der Zyklus KUERZER, gehen deshalb zuerst die
 * Tage (alle innerhalb der neuen UND der alten Laenge), sonst zuerst die Angaben.
 */
export function patternSaveOrder(oldCycleLength: number, newCycleLength: number) {
  return Number(newCycleLength) < Number(oldCycleLength) ? ['days', 'pattern'] : ['pattern', 'days'];
}

export async function savePatternEdit(event: Event) {
  event.preventDefault();
  const form = event.currentTarget as PatternForm;
  // KEINE BROWSER-BLASEN (Critique R21, Muster der Gesundheit): das Formular
  // traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const id = form.dataset.id;
  const pattern = scheduleMod.state.patterns.find((item) => Number(item.id) === Number(id));
  if (!pattern || !canWrite(pattern.user_id)) return;
  const data: Record<string, any> = formData(form);
  data.cycle_length = Number(data.cycle_length);
  data.is_active = form.elements.is_active.checked;
  const days = collectPatternDays(form);
  // S-02/S-37: vorab pruefen statt den Rohtext des Servers abzuwarten -
  // dieselbe Bedingung, die der Server durchsetzt (siehe
  // patternDaysExceedingCycleLength()), jetzt gegen die Tage IM DIALOG:
  // syncPatternDayGroups() haelt sie zur Laenge passend, die Pruefung faengt
  // den Rest (eine Laenge ausserhalb der Feldgrenzen laesst den Editor stehen).
  const conflict = patternDaysExceedingCycleLength(days.filter((day) => day.shift_type_id != null), data.cycle_length);
  if (conflict) {
    reportFieldError(form.querySelector('[name="cycle_length"]'), t('schedule.cycleLengthTooShort', conflict));
    return;
  }
  // VOR der Rueckfrage: confirmOverModal parkt diesen Dialog, und geschlossen
  // wird am Ende nur er (#1997).
  const modalContext = captureModalContext();
  try {
    // S-05: ein Umschalten von aus -> an kann denselben stillen
    // Ueberlappungs-Sieg ausloesen wie ein neu angelegter aktiver Plan.
    // confirmOverModal: dieser Dialog ist noch offen, "Abbrechen" soll die
    // getippten Felder nicht loeschen; closeOnConfirm: false, weil erst der
    // Erfolgspfad unten schliesst (siehe saveCreatedSchedule()).
    if (data.is_active && !pattern.is_active) {
      const overlap = findOverlappingActivePattern(scheduleMod.state.patterns, pattern.user_id, data.valid_from || null, data.valid_until || null, pattern.id as any);
      if (overlap) {
        const confirmed = await confirmOverModal(
          t('schedule.patternOverlapConfirmTitle', { user: userName(pattern.user_id) }),
          { confirmLabel: t('schedule.patternOverlapConfirmAction'), detail: t('schedule.patternOverlapConfirmDetail', { name: overlap.name }), closeOnConfirm: false },
        );
        if (!confirmed) return;
      }
    }
    for (const step of patternSaveOrder(pattern.cycle_length, data.cycle_length)) {
      if (step === 'pattern') await api.put(`/schedule/patterns/${id}`, data);
      else await api.put(`/schedule/patterns/${id}/days`, { days });
    }
    // Geschrieben ist: erst schliessen, dann neu bauen. Die Zeile mit dem
    // ausloesenden "Bearbeiten" entsteht dabei neu - refocusAfterRender()
    // zieht den Fokus dorthin nach statt ihn auf <body> fallen zu lassen.
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => scheduleHooks.reloadAfterWrite!());
    scheduleHooks.renderPage!();
    refocusAfterRender();
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Zwei Schreibvorgaenge, kein gemeinsamer Abschluss: scheitert der zweite,
    // steht der erste schon. Der Dialog bleibt offen (die Eingabe ist nicht
    // verloren), die Seite dahinter zeigt den Stand des Servers.
    showToast(scheduleErrorMessage(error), 'danger');
    try { await scheduleHooks.reloadAfterWrite!(); scheduleHooks.renderPage!(); } catch { /* der Toast oben nennt den Fehler */ }
  }
}
