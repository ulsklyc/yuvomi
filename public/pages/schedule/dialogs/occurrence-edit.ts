/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import { openModal } from '/components/modal/index.ts';
import { scheduleMod } from '../state.ts';
import { userName } from '../access.ts';
import { wireRangeFollow } from '../range-fields.ts';
import { formField, typeOptions, reminderOffsetField } from '../form-fields.ts';
import { dayRowFieldsHtml } from '../views/patterns.ts';
import { wireOccurrenceFieldReactivity, wireEditorActions, overrideEntryRowHtml, syncOverrideList } from './editor.ts';
import { saveCreatedSchedule } from './create.ts';
import type { ScheduleOverrideEntry } from '../types.ts';

type OverrideGroup = {
  user_id: number;
  shift_type_id: number | null;
  entries?: ScheduleOverrideEntry[];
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
 * Edits a group of days (see overrideGroups()); a single day is a group of one.
 * From and To are editable, saving fills the new span and deletes what fell out.
 */
export function openOverrideEditModal(group: OverrideGroup) {
  const entries: ScheduleOverrideEntry[] = Array.isArray(group.entries)
    ? group.entries
    : (group.shift_type_id != null ? [{ shift_type_id: Number(group.shift_type_id), start_time: null, end_time: null }] : []);
  const primaryTypeId = entries[0]?.shift_type_id ?? null;
  const hasTypes = scheduleMod.state.types.length > 0;
  const addButton = hasTypes
    ? html`<button type="button" class="btn btn--secondary schedule-override-entries__add" data-action="add-override-entry-row"><i data-lucide="plus" aria-hidden="true"></i><span>${t('schedule.addOverrideEntry')}</span></button>`
    : nothing;
  const entriesSection = html`<div class="form-field schedule-override-entries-field">
    <span class="form-label">${t('schedule.overrideEntries')}</span>
    <div class="schedule-override-entries" data-override-entries>${entries.map(overrideEntryRowHtml)}</div>
    <p class="form-hint" data-override-free-hint ?hidden=${entries.length > 0}>${t('schedule.overrideFreeDayHint')}</p>
    ${addButton}
  </div>`;
  const view = html`<form id="schedule-create-form" novalidate class="form-stack schedule-modal-form" data-form="override-edit"><input type="hidden" name="user_id" ${fieldDefault(String(group.user_id))}><input type="hidden" name="original_from" ${fieldDefault(group.from)}><input type="hidden" name="original_to" ${fieldDefault(group.to)}>${formField(t('schedule.owner'), (id) => html`<input id="${id}" class="form-input" readonly ${fieldDefault(userName(group.user_id))}>`)}${formField(t('schedule.rangeFrom'), html`<yuvomi-datepicker required name="from" type="date" label="${t('schedule.rangeFrom')}" value="${group.from}"></yuvomi-datepicker>`, '', { required: true })}${formField(t('schedule.rangeTo'), html`<yuvomi-datepicker required name="to" type="date" label="${t('schedule.rangeTo')}" value="${group.to}"></yuvomi-datepicker>`, '', { required: true })}${entriesSection}${formField(t('schedule.note'), (id) => html`<input id="${id}" class="form-input" name="note" maxlength="5000" ${fieldDefault(group.note ?? '')}>`)}${dayRowFieldsHtml(primaryTypeId, group.field_values)}<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button><button type="submit" class="btn btn--primary">${t('schedule.save')}</button></div></form>`;
  openModal({
    title: t('schedule.editOverride'),
    size: 'md',
    mount: (body: HTMLElement) => draw(body, view),
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-create-form') as HTMLFormElement | null;
      wireEditorActions(form);
      form?.addEventListener('change', (event) => {
        if ((event.target as HTMLElement).matches('[data-override-shift-type]')) syncOverrideList(form);
      });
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
