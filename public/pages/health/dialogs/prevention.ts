/**
 * The prevention dialog.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { advancedSectionTemplate } from '../ui-parts.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { todayKey } from '/shared/date.ts';
import { openModal, dialogInitialFocus, type DialogHandle } from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { intervalMonthsToInput, intervalInputToMonths } from '/utils/health-prevention.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { defaultVisibility, ownerField, readOnly } from '../access.ts';
import { loadPreventionTypes, prevention } from '../views/prevention-model.ts';
import { commitPendingDelete, markPendingDelete, pendingDeletes } from '../undo-delete.ts';
import { reportError, restoreOrReload } from '../reload.ts';
import type { PreventionRecordRow } from '../types.ts';
import { showToast } from '/utils/toast-show.ts';

/** Der Fehlerkoerper, den api.js im catch wirft (Envelope aus status/data). */
interface ApiErrorLike {
  data: { reason?: unknown };
}

/** Der abzusendende Datensatz einer Vorsorge. */
interface PreventionBody {
  type_id: number | null;
  given_on: string;
  visibility: string;
  name?: string;
  dose_number?: number;
  interval_months?: number | null;
  reminder_offset_days?: number;
  next_due_on?: string | null;
  provider?: string;
  batch?: string;
  note?: string;
}

// --------------------------------------------------------
// Erfassungs-Modal (Anlegen/Bearbeiten inkl. Löschen)
// --------------------------------------------------------

/**
 * SPEICHERN SCHEITERT NUR AN DER GEWAEHLTEN ART (#1909): jemand hat sie in den
 * Einstellungen geloescht, waehrend der Dialog offen war. Der Dialog bleibt,
 * die Eingaben bleiben; die Seite holt den frischen Stand, die Auswahl steht
 * danach auf "keine Art" (nie still auf einer anderen), das Namensfeld ist
 * wieder da, und der Fokus steht auf der Auswahl. Dasselbe Muster wie in der
 * Abfuhr (`waste_selected_type_not_found`).
 *
 * @returns {Promise<boolean>} true: behandelt, der Aufrufer meldet nichts mehr
 */
async function keepDialogForMissingType(err: unknown, select: HTMLSelectElement | null, syncName?: () => void) {
  if (!select || !isGone(err) || (err as ApiErrorLike).data.reason !== 'health_prevention_selected_type_not_found') return false;
  showToast(errorSentence(err), 'danger');
  // Die Arten zuerst: reloadPrevention() holt nur Eintraege und Faelligkeiten,
  // und die Auswahl boete sonst die geloeschte Art weiter an. Scheitert das
  // Nachladen, faellt wenigstens die gewaehlte Art heraus - der Server hat
  // gerade gesagt, dass es sie nicht mehr gibt (Codex an #1971).
  const chosen = Number(select.value);
  try {
    await loadPreventionTypes();
  } catch (loadErr) {
    console.error('[Health] prevention types reload error:', loadErr);
    prevention.types = prevention.types.filter((type) => type.id !== chosen);
  }
  await healthHooks.reloadPrevention!();
  draw(select, preventionTypeSelectMarkup(null));
  select.value = '';
  syncName?.();
  select.focus();
  return true;
}

function preventionTypeSelectMarkup(current: number | null) {
  const options = prevention.types.map((type) =>
    html`<option value="${type.id}" ?selected=${type.id === current}>${type.name}</option>`);
  return html`
    <option value="">${t('health.prevention.field.noType')}</option>
    ${options}`;
}

/** Monate/Jahre-Optionen fuer das Intervall-Override - dieselben Beschriftungen
 *  wie der Wiederholungs-Editor (rrule.unitMonths/unitYears), kein zweites
 *  Vokabular fuer denselben Begriff. */
function preventionIntervalUnitOptions(selectedUnit: string) {
  return [
    ['months', t('rrule.unitMonths')],
    ['years', t('rrule.unitYears')],
  ].map(([value, label]) => html`<option value="${value}" ?selected=${selectedUnit === value}>${label}</option>`);
}

export function openPreventionModal(row: PreventionRecordRow | null) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const isEdit = Boolean(row && row.id);
  const val = (v: unknown) => (v == null ? '' : String(v));
  const advancedOpen = (isEdit && (row!.interval_months != null || row!.next_due_on || row!.reminder_offset_days != null)) as boolean;
  const interval = intervalMonthsToInput(row?.interval_months ?? null);
  const visibility = row?.visibility || defaultVisibility('prevention');

  const advancedFields = html`
    <div class="modal-grid modal-grid--2">
      <div class="form-field">
        <label class="form-label" for="prevention-interval">${t('health.prevention.field.intervalMonths')}</label>
        <span class="form-composite">
          <input class="form-input form-composite__part form-composite__part--wide" id="prevention-interval" type="number" inputmode="numeric" min="1" step="1" .value=${live(val(interval.value))}>
          <select class="form-input" id="prevention-interval-unit" aria-label="${t('common.unit')}">${preventionIntervalUnitOptions(interval.unit)}</select>
        </span>
      </div>
      <div class="form-field">
        <label class="form-label" for="prevention-next-due">${t('health.prevention.field.nextDueOn')}</label>
        <yuvomi-datepicker id="prevention-next-due" type="date" value="${val(row?.next_due_on)}"></yuvomi-datepicker>
      </div>
    </div>
    <div class="form-field">
      <label class="form-label" for="prevention-offset">${t('health.prevention.field.reminderOffsetDays')}</label>
      <input class="form-input" id="prevention-offset" type="number" inputmode="numeric" min="0" max="365" step="1"
             .value=${live(val(row?.reminder_offset_days))} placeholder="30">
    </div>`;

  const dialog = openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.prevention.edit') : t('health.prevention.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'md',
    mount(body) {
      draw(body, html`
      <form id="prevention-form" class="form-stack" novalidate>
        <div class="modal-grid modal-grid--2">
          <div class="form-field">
            <label class="form-label" for="prevention-type">${t('health.prevention.field.type')}</label>
            <select class="form-input" id="prevention-type">${preventionTypeSelectMarkup(row?.type_id ?? null)}</select>
          </div>
          ${/* OHNE ART IST DER NAME PFLICHT - UND SAGT ES (R24, Critique G5 P2-4):
               das Feld trug keinen Stern, war aber das einzige, das den Eintrag
               benennt. `required` folgt der Sichtbarkeit (syncName, gleich beim Oeffnen). */ nothing}
          <div class="form-field" id="prevention-name-field" ?hidden=${Boolean(row?.type_id)}>
            <label class="form-label" for="prevention-name">${t('health.prevention.field.name')}${foreign(REQUIRED_MARK)}</label>
            <input class="form-input" id="prevention-name" type="text" maxlength="200" required .value=${live(val(row?.name))}>
          </div>
        </div>
        <div class="modal-grid modal-grid--2">
          <div class="form-field">
            <label class="form-label" for="prevention-given-on">${t('health.prevention.field.givenOn')}</label>
            <yuvomi-datepicker id="prevention-given-on" type="date" value="${row?.given_on || todayKey()}"></yuvomi-datepicker>
          </div>
          <div class="form-field">
            <label class="form-label" for="prevention-dose">${t('health.prevention.field.doseNumber')}</label>
            <input class="form-input" id="prevention-dose" type="number" inputmode="numeric" min="1" step="1" .value=${live(val(row?.dose_number))}>
          </div>
        </div>
        <div class="modal-grid modal-grid--2">
          <div class="form-field">
            <label class="form-label" for="prevention-provider">${t('health.prevention.field.provider')}</label>
            <input class="form-input" id="prevention-provider" type="text" maxlength="100" .value=${live(val(row?.provider))}>
          </div>
          <div class="form-field">
            <label class="form-label" for="prevention-batch">${t('health.prevention.field.batch')}</label>
            <input class="form-input" id="prevention-batch" type="text" maxlength="100" .value=${live(val(row?.batch))}>
          </div>
        </div>
        <div class="form-field">
          <label class="form-label" for="prevention-note">${t('health.prevention.field.note')}</label>
          <textarea class="form-input" id="prevention-note" rows="2" maxlength="5000" .value=${live(val(row?.note))}></textarea>
        </div>
        <div class="form-field">
          <label class="form-label" for="prevention-visibility">${t('health.prevention.field.visibility')}</label>
          <select class="form-input" id="prevention-visibility">
            <option value="private" ?selected=${visibility !== 'family'}>${t('health.prevention.visibility.private')}</option>
            <option value="family" ?selected=${visibility === 'family'}>${t('health.prevention.visibility.family')}</option>
          </select>
        </div>
        ${advancedSectionTemplate(advancedFields, {
          open: advancedOpen,
          hint: [t('health.prevention.field.intervalMonths'), t('health.prevention.field.nextDueOn'), t('health.prevention.field.reminderOffsetDays')].join(', '),
        })}
        <div class="modal-panel__footer modal-panel__footer--plain">
          ${isEdit ? html`<button type="button" class="btn btn--danger-outline" data-action="prevention-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
          <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
        </div>
      </form>`);
    },
    onSave(panel: HTMLElement) {
      const typeSelect = panel.querySelector<HTMLSelectElement>('#prevention-type')!;
      const nameField = panel.querySelector<HTMLElement>('#prevention-name-field')!;
      const nameInput = panel.querySelector<HTMLInputElement>('#prevention-name')!;
      const syncName = () => { nameField.hidden = !!typeSelect.value; nameInput.required = !typeSelect.value; };
      syncName();
      typeSelect.addEventListener('change', syncName);

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="prevention-delete"]')?.addEventListener('click', () => deletePreventionRecord(row, dialog));

      panel.querySelector<HTMLFormElement>('#prevention-form')!.addEventListener('submit', async (e: SubmitEvent) => {
        e.preventDefault();
        const submitBtn = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        // Dazu, was das Markup nicht weiss: ohne Art ist der Name Pflicht, und
        // das Intervall hat seine Grenze in MONATEN (50 Jahre = 600 Monate).
        const intervalInput = panel.querySelector<HTMLInputElement>('#prevention-interval');
        const intervalUnit = (panel.querySelector<HTMLSelectElement>('#prevention-interval-unit')?.value || 'months') as 'months' | 'years';
        const intervalMonths = intervalInput?.value.trim() ? intervalInputToMonths(intervalInput!.value.trim(), intervalUnit) : undefined;
        if (reportFieldErrors([
          ...constraintErrors(e.currentTarget as HTMLFormElement),
          !panel.querySelector<HTMLSelectElement>('#prevention-type')?.value && !panel.querySelector<HTMLInputElement>('#prevention-name')?.value.trim()
            && [panel.querySelector<HTMLInputElement>('#prevention-name'), t('common.required')],
          !panel.querySelector<HTMLInputElement>('#prevention-given-on')?.value
            && [panel.querySelector<HTMLInputElement>('#prevention-given-on'), t('common.required')],
          typeof intervalMonths === 'number' && intervalMonths > 600
            && [intervalInput, t('common.fieldMax', { max: intervalUnit === 'years' ? 50 : 600 })],
        ])) return;
        const body = collectPreventionBody(panel);
        if (!body) {
          showToast(t('health.prevention.invalid'), 'danger');
          return;
        }
        submitBtn.disabled = true;
        try {
          if (isEdit) {
            await api.patch(`/health/prevention/records/${row!.id}`, body);
          } else {
            await api.post('/health/prevention/records', { ...body, ...ownerField(prevention.personId, prevention.meId) });
          }
          dialog.close({ force: true });
          showToast(t('health.prevention.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadPrevention!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] prevention save error:', err);
          submitBtn.disabled = false;
          if (await keepDialogForMissingType(err, typeSelect, syncName)) return;
          reportError(err, 'health.prevention.saveError', healthHooks.reloadPrevention);
        }
      });
    },
  });
}

function collectPreventionBody(panel: HTMLElement) {
  const typeId = panel.querySelector<HTMLSelectElement>('#prevention-type')?.value;
  const name = panel.querySelector<HTMLInputElement>('#prevention-name')?.value.trim();
  if (!typeId && !name) return null;
  const givenOn = panel.querySelector<HTMLInputElement>('#prevention-given-on')?.value;
  if (!givenOn) return null;

  const numField = (sel: string) => {
    const raw = panel.querySelector<HTMLInputElement>(sel)?.value.trim();
    if (raw === '' || raw == null) return undefined;
    const n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  };
  const dose = numField('#prevention-dose');
  const offset = numField('#prevention-offset');
  const intervalRaw = panel.querySelector<HTMLInputElement>('#prevention-interval')?.value.trim();
  const intervalUnit = (panel.querySelector<HTMLSelectElement>('#prevention-interval-unit')?.value || 'months') as 'months' | 'years';
  // undefined (nicht mitgeschickt) wie bei den anderen numField()-Werten,
  // wenn das Feld leer ist - sonst wuerde ein leer gelassenes Intervall bei
  // JEDEM Speichern eine bestehende Override loeschen, nicht nur beim
  // bewussten Zuruecksetzen.
  const interval = intervalRaw === '' ? undefined : intervalInputToMonths(intervalRaw as string, intervalUnit);
  if ([dose, interval, offset].some((n) => Number.isNaN(n))) return null;
  if (typeof interval === 'number' && (interval < 1 || interval > 600)) return null;

  const strField = (sel: string) => panel.querySelector<HTMLInputElement>(sel)?.value.trim() || undefined;
  const body: PreventionBody = {
    // Die Id als Zahl (#2810): der Wert des Selects ist Text, das Dokument
    // nimmt Ziffern-Text nur noch als Altform an.
    type_id: typeId ? Number(typeId) : null,
    given_on: givenOn,
    visibility: panel.querySelector<HTMLSelectElement>('#prevention-visibility')?.value || 'private',
  };
  if (!typeId) body.name = name;
  if (dose !== undefined) body.dose_number = dose;
  if (interval !== undefined) body.interval_months = interval;
  if (offset !== undefined) body.reminder_offset_days = offset;
  // Der Input existiert nur, wenn die "Erweitert"-Sektion offen ist (siehe
  // advancedOpen oben) - und die oeffnet sich ueberhaupt nur, wenn next_due_on
  // (oder Intervall/Vorlauf) schon einen Wert traegt. Ist sie offen, ist das
  // Feld also in Reichweite dieser Bearbeitung: ein geleertes Feld muss den
  // Wert loeschen (`null`), nicht `undefined` senden und ihn dadurch fuer
  // immer stehen lassen - anders als bei den anderen numField()-Werten oben,
  // die absichtlich "nicht beruehrt" bedeuten, wenn das Formular sie nie
  // gezeigt hat.
  const nextDueInput = panel.querySelector<HTMLInputElement>('#prevention-next-due');
  if (nextDueInput) body.next_due_on = nextDueInput.value || null;
  const provider = strField('#prevention-provider');
  if (provider) body.provider = provider;
  const batch = strField('#prevention-batch');
  if (batch) body.batch = batch;
  const note = strField('#prevention-note');
  if (note) body.note = note;
  return body;
}

async function deletePreventionRecord(row: PreventionRecordRow | null, dialog?: DialogHandle) {
  if (!row?.id) return;
  dialog?.close({ force: true });
  const idx = prevention.records.findIndex((r) => r.id === row.id);
  if (idx === -1) return;
  const [removed] = prevention.records.splice(idx, 1);
  markPendingDelete('prevention', row.id);
  healthHooks.renderPreventionShell!();
  scheduleUndoableDelete({
    commit: ({ keepalive }: { keepalive?: boolean } = {}) => commitPendingDelete('prevention', row.id,
      () => api.delete(`/health/prevention/records/${row.id}`, { keepalive })),
    restore: (err) => restoreOrReload(err, 'health.prevention.saveError', healthHooks.reloadPrevention,
      () => { pendingDeletes.prevention.delete(row.id); prevention.records.splice(idx, 0, removed); healthHooks.renderPreventionShell!(); }),
    message: t('health.prevention.deleted'),
  });
}
