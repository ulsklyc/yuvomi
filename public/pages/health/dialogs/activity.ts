/**
 * The activity dialog.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { nowDateTimeValue } from '/shared/timezone.ts';
import { openModal, dialogInitialFocus, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { ACTIVITY_TYPES } from '/utils/health-activity.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { defaultVisibility, ownerField, readOnly } from '../access.ts';
import { activity, activityTypeSelectMarkup, intensityOptionsHtml } from '../views/activity-model.ts';
import { formRowsTemplate, formRowTemplate, formCompositeTemplate, type FormCompositeInputAttrs } from '../form-rows.ts';
import { deleteRowWithUndo } from '../undo-delete.ts';
import { reportError } from '../reload.ts';
import type { ActivityRow } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/** Was der Dialog von aussen bekommt: der Rueckweg nach dem Speichern. */
interface OpenActivityOptions {
  onSaved?: (() => void | Promise<void>) | null;
}

/** Der abzusendende Datensatz eines Trainings. */
interface ActivityBody {
  type: string;
  performed_at: string;
  visibility: string;
  duration_min?: number;
  distance_km?: number;
  calories?: number;
  intensity?: string;
  note?: string;
}

/** Eine Zahlenfeld-Zeile des Dialogs: [id, i18n-Key, Bestand, Attribute]. */
type ActivityNumField = [string, string, number | null | undefined, FormCompositeInputAttrs];

export function openActivityModal(row: ActivityRow | null, opts: OpenActivityOptions = {}) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const isEdit = Boolean(row && row.id);
  const val = (v: unknown) => (v == null ? '' : String(v));
  const isPreset = row && ACTIVITY_TYPES.some((a) => a.value === row.type);
  const customValue = isEdit && !isPreset ? val(row!.type) : '';
  const dateValue = isEdit && row!.performed_at
    ? String(row!.performed_at).slice(0, 16)
    : nowDateTimeValue(new Date());
  const visibility = row?.visibility || defaultVisibility('activities');

  const dialog = openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.activity.edit') : t('health.activity.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit, '#activity-type'),
    size: 'md',
    mount(body) {
      draw(body, html`
      <form id="activity-form" class="form-stack" novalidate>
        ${/* GRUPPIERTE ZEILEN wie die Messung (Re-Kritik 2026-10-17): Art,
             Zeitpunkt, Kennzahlen und Sichtbarkeit standen in drei Rastern
             gestapelt unter ihren Etiketten - der zweite Dialekt im selben
             Bereich. ids, Reihenfolge und Verhalten sind die alten; die
             eigene Art bleibt eine verborgene Zeile, bis "Eigene" gewaehlt
             ist. Die Notiz bleibt ein freies Feld. */ nothing}
        ${formRowsTemplate([
          formRowTemplate({
            label: t('health.activity.field.type'),
            labelFor: 'activity-type', labelExtra: foreign(REQUIRED_MARK),
            field: true,
            control: html`<select class="form-input" id="activity-type" required>${activityTypeSelectMarkup(isEdit ? row!.type : null)}</select>`,
          }),
          formRowTemplate({
            label: t('health.activity.field.customType'),
            labelFor: 'activity-custom',
            field: true,
            attrs: { id: 'activity-custom-field', hidden: !customValue },
            control: html`<input class="form-input" id="activity-custom" type="text" maxlength="50" .value=${live(customValue)}>`,
          }),
          formRowTemplate({
            label: t('health.activity.field.performedAt'),
            labelFor: 'activity-performed-at',
            wide: true,
            field: true,
            control: html`<yuvomi-datepicker id="activity-performed-at" type="datetime" value="${dateValue}"></yuvomi-datepicker>`,
          }),
        ])}
        ${formRowsTemplate(([
          ['activity-duration', 'health.activity.field.duration', row?.duration_min, { inputmode: 'numeric', step: '1' }],
          ['activity-distance', 'health.activity.field.distance', row?.distance_km, { inputmode: 'decimal', step: 'any' }],
          ['activity-calories', 'health.activity.field.calories', row?.calories, { inputmode: 'numeric', step: '1' }],
        ] as ActivityNumField[]).map(([id, key, value, attrs]) => formRowTemplate({
          label: t(key),
          labelFor: id,
          field: true,
          control: formCompositeTemplate({
            parts: [{ id, value: val(value) || null, attrs: { type: 'number', min: '0', ...attrs } }],
          }),
        })))}
        ${formRowsTemplate([
          formRowTemplate({
            label: t('health.activity.field.intensity'),
            labelFor: 'activity-intensity',
            control: html`<select class="form-input" id="activity-intensity">${intensityOptionsHtml(row?.intensity)}</select>`,
          }),
          formRowTemplate({
            label: t('health.activity.field.visibility'),
            labelFor: 'activity-visibility',
            control: html`<select class="form-input" id="activity-visibility">
              <option value="private" ?selected=${visibility !== 'family'}>${t('health.activity.visibility.private')}</option>
              <option value="family" ?selected=${visibility === 'family'}>${t('health.activity.visibility.family')}</option>
            </select>`,
          }),
        ])}
        <div class="form-field">
          <label class="form-label" for="activity-note">${t('health.activity.field.note')}</label>
          <textarea class="form-input" id="activity-note" rows="2" maxlength="2000" .value=${live(val(row?.note))}></textarea>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button type="button" class="btn btn--danger-outline" data-action="activity-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>`);
    },
    onSave(panel: HTMLElement) {
      const typeSelect = panel.querySelector<HTMLSelectElement>('#activity-type')!;
      const customField = panel.querySelector<HTMLElement>('#activity-custom-field')!;
      const customInput = panel.querySelector<HTMLElement>('#activity-custom')!;

      const syncCustom = () => {
        const show = typeSelect.value === '__custom__';
        customField.hidden = !show;
        if (show) customInput.focus();
      };
      typeSelect.addEventListener('change', syncCustom);

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="activity-delete"]')?.addEventListener('click', () => deleteActivity(row, dialog));

      panel.querySelector<HTMLFormElement>('#activity-form')!.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        // Dazu, was das Markup nicht weiss: Zeitpunkt und die eigene Art.
        const customType = panel.querySelector<HTMLInputElement>('#activity-custom');
        if (reportFieldErrors([
          ...constraintErrors(e.currentTarget as HTMLFormElement),
          !panel.querySelector<HTMLInputElement>('#activity-performed-at')?.value
            && [panel.querySelector('#activity-performed-at'), t('common.required')],
          panel.querySelector<HTMLSelectElement>('#activity-type')?.value === '__custom__' && !customType?.value.trim()
            && [customType, t('common.required')],
        ])) return;
        const body = collectActivityBody(panel);
        if (!body) {
          showToast(t('health.activity.invalid'), 'danger');
          return;
        }
        submitBtn.disabled = true;
        try {
          if (isEdit) {
            await api.patch(`/health/activities/${row!.id}`, body);
          } else {
            await api.post('/health/activities', { ...body, ...ownerField(activity.personId, activity.meId) });
            activity.anchor = zonedDateKey(body.performed_at);
          }
          dialog.close({ force: true });
          showToast(t('health.activity.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadActivity!());
          await opts.onSaved?.();
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] activity save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.activity.saveError', healthHooks.reloadActivity);
        }
      });
    },
  });
}

function collectActivityBody(panel: HTMLElement) {
  const typeSelect = panel.querySelector<HTMLSelectElement>('#activity-type');
  const performedAt = panel.querySelector<HTMLInputElement>('#activity-performed-at')?.value;
  if (!performedAt) return null;

  let type = typeSelect?.value;
  if (type === '__custom__') {
    type = panel.querySelector<HTMLInputElement>('#activity-custom')?.value.trim();
  }
  if (!type) return null;

  const numField = (sel: string) => {
    const raw = panel.querySelector<HTMLInputElement>(sel)?.value.trim();
    if (raw === '' || raw == null) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  };
  const duration = numField('#activity-duration');
  const distance = numField('#activity-distance');
  const calories = numField('#activity-calories');
  if ([duration, distance, calories].some((n) => Number.isNaN(n))) return null;

  const strField = (sel: string) => panel.querySelector<HTMLInputElement>(sel)?.value.trim() || undefined;
  const body: ActivityBody = {
    type,
    performed_at: performedAt,
    visibility: panel.querySelector<HTMLSelectElement>('#activity-visibility')?.value || 'private',
  };
  if (duration !== undefined) body.duration_min = duration;
  if (distance !== undefined) body.distance_km = distance;
  if (calories !== undefined) body.calories = calories;
  const intensity = strField('#activity-intensity');
  if (intensity) body.intensity = intensity;
  const note = strField('#activity-note');
  if (note) body.note = note;
  return body;
}

export function deleteActivity(row: ActivityRow | null, dialog?: DialogHandle) {
  if (!row?.id) return;
  dialog?.close({ force: true });
  deleteRowWithUndo({
    area: 'activity', id: row.id, path: `/health/activities/${row.id}`,
    message: t('health.activity.deleted'), reload: healthHooks.reloadActivity!, errorKey: 'health.activity.deleteError',
  });
}
