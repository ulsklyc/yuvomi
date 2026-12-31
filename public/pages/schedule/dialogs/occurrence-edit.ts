/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import { openModal } from '/components/modal/index.ts';
import { scheduleMod } from '../state.ts';
import { userName } from '../access.ts';
import { wireRangeFollow } from '../range-fields.ts';
import { formField, typeOptions, reminderOffsetField } from '../form-fields.ts';
import { dayRowFieldsHtml } from '../views/patterns.ts';
import { wireOccurrenceFieldReactivity } from './editor.ts';
import { saveCreatedSchedule } from './create.ts';

type OverrideGroup = {
  user_id: number;
  shift_type_id: number | null;
  note?: string | null;
  field_values?: Record<string, string>;
  from: string;
  to: string;
};

type ExtraGroup = {
  user_id: number;
  shift_type_id: number;
  note?: string | null;
  reminder_offset_minutes?: number | null;
  field_values?: Record<string, string>;
  from: string;
  to: string;
  ids: number[];
};

/**
 * Bearbeitet eine ganze Gruppe (siehe overrideGroups()) statt eines einzelnen
 * Tages - auch ein Einzeltag ist nur eine Gruppe der Groesse 1. Von/Bis sind
 * bewusst EDITIERBAR (anders als frueher, wo nur das Datum stand): die Reihe
 * so anzupassen, wie man sie angelegt hat, statt sie erst zu loeschen und neu
 * zu fuellen, ist genau die Bedienung, die das Nutzer-Feedback nach dem
 * Live-Test verlangt hat. `saveCreatedSchedule()` gleicht Erweiterung und
 * Verkuerzung der Spanne beim Speichern automatisch ab (fill + Rest-Deltas).
 */
export function openOverrideEditModal(group: OverrideGroup) {
  const type = scheduleMod.state.types.find((item) => Number(item.id) === Number(group.shift_type_id));
  const view = html`<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="override-edit"><input type="hidden" name="user_id" ${fieldDefault(String(group.user_id))}><input type="hidden" name="original_from" ${fieldDefault(group.from)}><input type="hidden" name="original_to" ${fieldDefault(group.to)}>${formField(t('schedule.owner'), (id) => html`<input id="${id}" class="form-input" readonly ${fieldDefault(userName(group.user_id))}>`)}${formField(t('schedule.rangeFrom'), html`<yuvomi-datepicker required name="from" type="date" label="${t('schedule.rangeFrom')}" value="${group.from}"></yuvomi-datepicker>`, '', { required: true })}${formField(t('schedule.rangeTo'), html`<yuvomi-datepicker required name="to" type="date" label="${t('schedule.rangeTo')}" value="${group.to}"></yuvomi-datepicker>`, '', { required: true })}${formField(t('schedule.shiftType'), (id) => html`<select id="${id}" class="form-input" name="shift_type_id">${typeOptions(type?.id ?? null)}</select>`)}${formField(t('schedule.note'), (id) => html`<input id="${id}" class="form-input" name="note" maxlength="5000" ${fieldDefault(group.note ?? '')}>`)}${dayRowFieldsHtml(type?.id ?? null, group.field_values)}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${t('schedule.save')}</button></div></form>`;
  openModal({
    title: t('schedule.editOverride'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, view),
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}

/**
 * Additiv zu Muster/Override, deshalb ein eigenes, kleineres Formular statt
 * einer weiteren Verzweigung in openScheduleCreateModal(). Eine Gruppe statt
 * einer einzelnen Zeile - wie openOverrideEditModal(), eine einzelne Zusatz-
 * schicht ist nur eine Gruppe der Groesse 1 (from === to). Extras haben aber
 * kein ON CONFLICT wie Overrides: das Speichern legt fuer den neuen Zeitraum
 * zuerst frische Zeilen an und loescht die alten IDs erst danach - schlaegt
 * das Anlegen fehl, bleiben hoechstens Duplikate statt eines Datenverlusts.
 */
export function openExtraGroupEditModal(group: ExtraGroup) {
  const view = html`<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="extra-edit-range"><input type="hidden" name="ids" ${fieldDefault(group.ids.join(','))}><input type="hidden" name="user_id" ${fieldDefault(String(group.user_id))}>${formField(t('schedule.owner'), (id) => html`<input id="${id}" class="form-input" readonly ${fieldDefault(userName(group.user_id))}>`)}${formField(t('schedule.rangeFrom'), html`<yuvomi-datepicker required name="from" type="date" label="${t('schedule.rangeFrom')}" value="${group.from}"></yuvomi-datepicker>`, '', { required: true })}${formField(t('schedule.rangeTo'), html`<yuvomi-datepicker required name="to" type="date" label="${t('schedule.rangeTo')}" value="${group.to}"></yuvomi-datepicker>`, '', { required: true })}${formField(t('schedule.shiftType'), (id) => html`<select id="${id}" class="form-input" required name="shift_type_id">${typeOptions(group.shift_type_id, false)}</select>`, '', { required: true })}${formField(t('schedule.note'), (id) => html`<input id="${id}" class="form-input" name="note" maxlength="5000" ${fieldDefault(group.note ?? '')}>`)}${reminderOffsetField(group.reminder_offset_minutes)}${dayRowFieldsHtml(group.shift_type_id, group.field_values)}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${t('schedule.save')}</button></div></form>`;
  openModal({
    title: t('schedule.editExtraShift'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, view),
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form');
      form?.querySelector('[name="reminder_enabled"]')?.addEventListener('change', (event: Event) => {
        form.querySelector('[name="reminder_offset_minutes"]').disabled = !(event.currentTarget as HTMLInputElement).checked;
      });
      wireOccurrenceFieldReactivity(form);
      wireRangeFollow(form);
      form?.addEventListener('submit', saveCreatedSchedule);
    },
  });
}
