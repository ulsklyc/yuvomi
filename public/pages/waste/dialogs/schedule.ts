/**
 * The schedule dialog: weekday chips, interval stepper, monthly and ordinal fields.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { todayKey } from '/shared/date.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { btnLoading, reportFieldError, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { sentenceParts, setIntervalSentenceKey } from '/utils/interval-sentence.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { ORDINAL_LABEL_KEYS, ORDINAL_WEEKDAY_VALUES, WEEKDAY_CODES, WEEKDAY_LABEL_KEYS } from '../constants.ts';
import { nearestOrdinalAnchorDateKey, weekdayCodeOf } from '../dates.ts';
import { dialogBody, scheduleSavedSentence, typeById } from '../common.ts';
import { deleteOrAlreadyGone, reportError } from '../data.ts';
import { defaultScheduleType, reloadAndRender } from '../page-mode.ts';
import { keepDialogForMissingType, typeOptionsHtml } from '../dialogs/type-select.ts';
import type { ApiErrorLike, WasteSchedule, WasteType } from '../types.ts';

// -------------------------------------------------------------------------
// Schedule modal
// -------------------------------------------------------------------------

/* Wochentage als Chips (R17, E6): bis dahin sieben rohe 13x13-Checkboxen in
 * 31px hohen Labels. Jetzt der Chip des Kanons (`.filter-chip`, `aria-pressed`)
 * in einer benannten Gruppe; der gewaehlte Stand steht zusaetzlich in einem
 * versteckten Feld, damit der Verwerfen-Schutz des Dialogs die Aenderung sieht.
 * `weekdayPickerValue()` liest die Chips, `wireWeekdayPicker()` schaltet sie. */
/**
 * "ALLE N WOCHEN" ALS STEPPER (R20, Re-Critique 2026-10-17 a2 P3). Ein nacktes
 * Zahlenfeld verlangte fuer "alle 2 Wochen" die Tastatur; die Werte sind fast
 * immer 1, 2 oder 4. Das Feld bleibt das native `<input type="number">` (sein
 * `<label for>`, Tastatur und Pfeiltasten wie gehabt), links und rechts ein
 * Knopf, der um eins schreibt und `input` meldet - der Dialog liest weiter
 * `#wsm-interval`. An den Grenzen (1, 52) ist der Knopf `disabled`: hier ist
 * das die Auskunft "weiter geht es nicht", kein toter Weg.
 */
export function intervalStepperHtml(value: number | string | null | undefined): Markup {
  const v = Math.min(52, Math.max(1, Number(value) || 1));
  return html`<div class="waste-interval-stepper"><button type="button" class="btn btn--secondary btn--icon" data-interval-step="-1" aria-controls="wsm-interval" aria-label="${t('waste.intervalDecrease')}" ?disabled=${v <= 1}><i data-lucide="minus" class="icon-md" aria-hidden="true"></i></button><input type="number" class="form-input waste-interval-stepper__input" id="wsm-interval" min="1" max="52" step="1" inputmode="numeric" ${fieldDefault(String(v))} aria-labelledby="wsm-interval-label"><button type="button" class="btn btn--secondary btn--icon" data-interval-step="1" aria-controls="wsm-interval" aria-label="${t('waste.intervalIncrease')}" ?disabled=${v >= 52}><i data-lucide="plus" class="icon-md" aria-hidden="true"></i></button></div>`;
}

/* DER INTERVALL-SATZ ALS LIT-ZWILLING von intervalSentenceHtml()
 * (utils/interval-sentence.ts) fuer den Fall dieses Dialogs: ein Satzschluessel,
 * kein Einheitenwahl-Feld. Die Woerter kommen aus demselben sentenceParts(),
 * setIntervalSentenceKey() schreibt sie wie gehabt um. Der String-Helfer nimmt
 * das Zahlfeld als Markup-Text; hier ist es eine Vorlage. Paritaetstest:
 * test-waste-ui, "interval sentence twin". */
const intervalWord = (text: string, role: string): Markup => (text
  ? html`<span class="interval-sentence__word" data-interval-part=${role}>${text}</span>`
  : nothing);

export function intervalSentenceTemplate({ key, count, countPart, labelledBy, className }: { key: string; count: number; countPart: Markup; labelledBy: string; className: string }): Markup {
  const { before, suffix, after } = sentenceParts(key, count);
  return html`<div class="interval-sentence ${className}" role="group" aria-labelledby=${labelledBy} data-interval-key=${key}>${intervalWord(before, 'before')}${countPart}${intervalWord(suffix, 'suffix')}${intervalWord(after, 'after')}</div>`;
}

/** Verdrahtet den Stepper: Knopf schreibt den Wert, das Feld haelt die Knoepfe nach. */
export function wireIntervalStepper(root: HTMLElement) {
  const input = root.querySelector<HTMLInputElement>('#wsm-interval');
  if (!input) return;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('[data-interval-step]')];
  const sync = () => {
    const v = Number(input.value) || 1;
    for (const btn of buttons) btn.disabled = Number(btn.dataset.intervalStep) < 0 ? v <= 1 : v >= 52;
  };
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const next = Math.min(52, Math.max(1, (Number(input.value) || 1) + Number(btn.dataset.intervalStep)));
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      sync();
      // An der Grenze wird der Knopf disabled und verloere den Fokus - dann zum Feld.
      if (btn.disabled) input.focus();
    });
  }
  input.addEventListener('input', sync);
}

export function weekdayPickerHtml(selected: string | null | undefined) {
  const set = new Set(String(selected ?? '').split(',').filter(Boolean));
  const chosen = WEEKDAY_CODES.filter((code) => set.has(code));
  return html`<div class="waste-weekday-picker" role="group" aria-labelledby="wsm-weekdays-label">${WEEKDAY_CODES.map((code) => html`
    <button type="button" class="filter-chip${set.has(code) ? ' filter-chip--active' : ''}" data-weekday="${code}"
            aria-pressed="${set.has(code) ? 'true' : 'false'}">${t(WEEKDAY_LABEL_KEYS[code])}</button>`)}
    <input type="hidden" name="weekdays" ${fieldDefault(String(chosen.join(',')))}></div>`;
}

function setWeekdayPickerValue(root: HTMLElement, codes: string[]) {
  const picker = root.querySelector('.waste-weekday-picker');
  if (!picker) return;
  const set = new Set(codes);
  picker.querySelectorAll<HTMLElement>('[data-weekday]').forEach((chip) => {
    const on = set.has(chip.dataset.weekday!);
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    chip.classList.toggle('filter-chip--active', on);
  });
  const hidden = picker.querySelector<HTMLInputElement>('input[name="weekdays"]');
  if (hidden) hidden.value = WEEKDAY_CODES.filter((code) => set.has(code)).join(',');
}

export function weekdayPickerValue(root: HTMLElement) {
  return [...root.querySelectorAll('.waste-weekday-picker [data-weekday][aria-pressed="true"]')]
    .map((el) => (el as HTMLElement).dataset.weekday!);
}

/**
 * "Mindestens ein Wochentag" an der Tagesgruppe statt im Toast (Re-Critique
 * 2026-10-17). Die Meldung steht unter den Chips, die Gruppe beschreibt sie
 * (aria-describedby), der Fokus geht auf den ersten Tag - der Baustein selbst
 * faende nur das versteckte Feld. Die naechste Wahl raeumt die Meldung weg:
 * das versteckte Feld meldet `input`, und das blubbert zur Gruppe.
 */
function reportWeekdaysMissing(root: HTMLElement) {
  const picker = root.querySelector<HTMLElement>('.waste-weekday-picker');
  if (!picker) return false;
  reportFieldError(picker, t('waste.errorScheduleWeekdaysRequired'), { focus: false });
  picker.querySelector<HTMLElement>('[data-weekday]')?.focus({ preventScroll: true });
  picker.scrollIntoView?.({ block: 'center' });
  return false;
}

function wireWeekdayPicker(root: HTMLElement) {
  const picker = root.querySelector('.waste-weekday-picker');
  picker?.addEventListener('click', (event) => {
    const chip = (event.target as HTMLElement).closest('[data-weekday]');
    if (!chip) return;
    const on = chip.getAttribute('aria-pressed') !== 'true';
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    chip.classList.toggle('filter-chip--active', on);
    const hidden = picker.querySelector<HTMLInputElement>('input[name="weekdays"]');
    if (hidden) {
      hidden.value = weekdayPickerValue(root).join(',');
      hidden.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}

/* `type` ist die Abfallart der Zeile, aus der der Dialog kommt. Vom
 * Primaerknopf kommt er OHNE (null): dann waehlt man die Abfallart im Dialog,
 * vorbelegt ueber defaultScheduleType(). */
export function openScheduleModal(type: WasteType | null, schedule: WasteSchedule | null = null) {
  const isEdit = !!schedule;
  const pickType = !type;
  const suggested = pickType ? defaultScheduleType() : null;
  const typeField = pickType ? html`
    <div class="form-group">
      <label class="form-label" for="wsm-type">${t('waste.typeSelectLabel')}</label>
      <select class="form-input" id="wsm-type">${typeOptionsHtml(suggested?.id ?? null)}</select>
    </div>` : '';
  const kind = schedule?.recurrence_kind ?? 'weekly';
  const isOrdinal = kind === 'monthly_ordinal_weekday';

  const content = html`${typeField}
    <div class="form-group">
      <label class="form-label" for="wsm-kind">${t('waste.recurrenceKindLabel')}</label>
      <select class="form-input" id="wsm-kind">
        <option value="weekly" ?selected=${kind === 'weekly'}>${t('waste.recurrenceWeekly')}</option>
        <option value="monthly_fixed_day" ?selected=${kind === 'monthly_fixed_day'}>${t('waste.recurrenceMonthly')}</option>
        <option value="monthly_ordinal_weekday" ?selected=${isOrdinal}>${t('waste.recurrenceMonthlyOrdinal')}</option>
      </select>
    </div>
    <div class="form-group form-field" id="wsm-weekly-fields" ?hidden=${kind !== 'weekly'}>
      <span class="form-label" id="wsm-weekdays-label">${t('waste.weekdaysLabel')}</span>
      ${weekdayPickerHtml(schedule?.weekdays ?? weekdayCodeOf(schedule?.anchor_date ?? todayKey()))}
    </div>
    <div class="form-group" id="wsm-monthly-fields" ?hidden=${kind !== 'monthly_fixed_day'}>
      <label class="form-label" for="wsm-month-day">${t('waste.monthDayLabel')}</label>
      <input type="number" class="form-input" id="wsm-month-day" min="1" max="31" ${fieldDefault(String((schedule?.month_day ?? -1) === -1 ? 1 : schedule!.month_day))}>
      ${foreign(formSwitchRowHtml({ label: t('waste.monthDayLastDay'), checked: schedule?.month_day === -1, attrs: { id: 'wsm-last-day' } }))}
    </div>
    <div class="form-group" id="wsm-ordinal-fields" ?hidden=${!isOrdinal}>
      <label class="form-label" for="wsm-ordinal-position">${t('waste.ordinalPositionLabel')}</label>
      <select class="form-input" id="wsm-ordinal-position">
        ${ORDINAL_WEEKDAY_VALUES.map((v) => html`<option value="${v}" ?selected=${isOrdinal && schedule!.month_day === v}>${t(ORDINAL_LABEL_KEYS[v])}</option>`)}
      </select>
      <label class="form-label" for="wsm-ordinal-weekday">${t('waste.ordinalWeekdayLabel')}</label>
      <select class="form-input" id="wsm-ordinal-weekday">
        ${WEEKDAY_CODES.map((code) => html`<option value="${code}" ?selected=${isOrdinal && schedule!.weekdays === code}>${t(WEEKDAY_LABEL_KEYS[code])}</option>`)}
      </select>
    </div>
    <div class="form-group">
      <span class="form-label" id="wsm-interval-label">${t('waste.intervalLabel')}</span>
      ${intervalSentenceTemplate({
        key: kind === 'weekly' ? 'common.everyNWeeks' : 'common.everyNMonths',
        count: schedule?.interval ?? 1,
        countPart: intervalStepperHtml(schedule?.interval ?? 1),
        labelledBy: 'wsm-interval-label', className: 'wsm-interval-sentence',
      })}
    </div>
    <div class="form-group">
      <label class="form-label" for="wsm-anchor">${t('waste.anchorDateLabel')}${foreign(REQUIRED_MARK)}</label>
      <yuvomi-datepicker required id="wsm-anchor" name="anchor_date" type="date" value="${schedule?.anchor_date ?? todayKey()}"></yuvomi-datepicker>
    </div>
    <div class="form-group">
      <label class="form-label" for="wsm-valid-until">${t('waste.validUntilLabel')}</label>
      <yuvomi-datepicker id="wsm-valid-until" name="valid_until" type="date" value="${schedule?.valid_until ?? ''}"></yuvomi-datepicker>
    </div>
    ${/* "AKTIV" NUR BEIM BEARBEITEN (R24, G2-Entsorgung-P2-1): ein neuer Termin
          ist aktiv - der Schalter beim Anlegen fragte nach etwas, das niemand
          anders will. Pausieren ist eine Frage an einen bestehenden Termin. */ ''}
    ${isEdit ? html`<div class="form-group">
      ${foreign(formSwitchRowHtml({ label: t('waste.activeLabel'), checked: schedule?.active !== 0, attrs: { id: 'wsm-active' } }))}
    </div>` : ''}
    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? html`<button type="button" class="btn btn--danger-outline" id="wsm-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : ''}
      <div class="modal-panel__footer-group">
        <button type="button" class="btn btn--secondary" id="wsm-cancel">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="wsm-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;

  openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('waste.editSchedule') : t('waste.newSchedule'),
    initialFocus: dialogInitialFocus(isEdit),
    mount: dialogBody(content),
    size: 'sm',
    onSave(panel: HTMLElement) {
      panel.querySelector('#wsm-cancel')!.addEventListener('click', () => closeModal());

      wireWeekdayPicker(panel);
      wireIntervalStepper(panel);
      if (!isEdit) {
        let ownWeekdays = false;
        panel.querySelector('.waste-weekday-picker')?.addEventListener('click', (event) => {
          if ((event.target as HTMLElement).closest?.('[data-weekday]')) ownWeekdays = true;
        });
        panel.querySelector('#wsm-anchor')?.addEventListener('change', (event) => {
          if (ownWeekdays || panel.querySelector<HTMLSelectElement>('#wsm-kind')?.value !== 'weekly') return;
          const code = weekdayCodeOf((event.target as HTMLInputElement).value);
          if (code) setWeekdayPickerValue(panel, [code]);
        });
      }
      const kindSelect = panel.querySelector<HTMLSelectElement>('#wsm-kind')!;
      const weeklyFields = panel.querySelector<HTMLElement>('#wsm-weekly-fields')!;
      const monthlyFields = panel.querySelector<HTMLElement>('#wsm-monthly-fields')!;
      const ordinalFields = panel.querySelector<HTMLElement>('#wsm-ordinal-fields')!;
      const ordinalPositionSelect = panel.querySelector<HTMLSelectElement>('#wsm-ordinal-position')!;
      const ordinalWeekdaySelect = panel.querySelector<HTMLSelectElement>('#wsm-ordinal-weekday')!;
      const anchorInput = panel.querySelector<HTMLInputElement>('#wsm-anchor')!;
      panel.querySelector('#wsm-type')?.addEventListener('change', (e) => (e.target as HTMLElement).removeAttribute('aria-invalid'));

      // Der Anker wird bei jeder Ordinal-/Wochentags-Aenderung neu berechnet
      // (naechstes passendes Datum ab heute, wie jeder andere "ab jetzt"-
      // Default) - die Rechnung selbst lebt in nearestOrdinalAnchorDateKey()
      // auf Modulebene, wo der Test sie unter einer fremden Zone binden kann.
      function refreshOrdinalAnchor() {
        if (kindSelect.value !== 'monthly_ordinal_weekday') return;
        anchorInput.value = nearestOrdinalAnchorDateKey(Number(ordinalPositionSelect.value), ordinalWeekdaySelect.value);
      }
      ordinalPositionSelect.addEventListener('change', refreshOrdinalAnchor);
      ordinalWeekdaySelect.addEventListener('change', refreshOrdinalAnchor);

      kindSelect.addEventListener('change', () => {
        weeklyFields.hidden = kindSelect.value !== 'weekly';
        monthlyFields.hidden = kindSelect.value !== 'monthly_fixed_day';
        ordinalFields.hidden = kindSelect.value !== 'monthly_ordinal_weekday';
        // "Alle [2] Wochen" / "Alle [2] Monate" - der Satz folgt der Wiederholung, das Feld behaelt den Wert.
        setIntervalSentenceKey(panel.querySelector<HTMLElement>('.wsm-interval-sentence')!, kindSelect.value === 'weekly' ? 'common.everyNWeeks' : 'common.everyNMonths');
        if (kindSelect.value === 'monthly_ordinal_weekday') refreshOrdinalAnchor();
      });

      panel.querySelector('#wsm-delete')?.addEventListener('click', async () => {
        const modalContext = captureModalContext();
        const ok = await confirmOverModal(t('waste.scheduleDeleteConfirm'), { danger: true, confirmLabel: t('common.delete'), detail: t('waste.scheduleDeleteConfirmDetail') });
        if (!ok) return;
        try {
          await deleteOrAlreadyGone(`/waste/schedules/${schedule!.id}`, 'waste_schedule_not_found');
          closeModal({ force: true, context: modalContext });
          await reloadAndRender();
          refocusAfterRender();
          showToast(t('waste.scheduleDeletedNamed', { name: typeById(schedule!.type_id)?.name ?? type?.name ?? '' }), 'success');
        } catch (err) {
          reportError(err);
        }
      });

      panel.querySelector('#wsm-save')!.addEventListener('click', async () => {
        const kindValue = kindSelect.value;
        const anchor = anchorInput.value;
        const validUntil = panel.querySelector<HTMLInputElement>('#wsm-valid-until')!.value || null;
        const interval = Number(panel.querySelector<HTMLInputElement>('#wsm-interval')!.value) || 1;
        const active = panel.querySelector<HTMLInputElement>('#wsm-active')?.checked ?? true;

        const typeSelect = panel.querySelector<HTMLSelectElement>('#wsm-type');
        if (typeSelect && !typeSelect.value) { typeSelect.focus(); return; }
        if (reportFieldErrors([!anchor && [anchorInput, t('waste.errorScheduleAnchorRequired')]])) return;
        const typeId = typeSelect ? Number(typeSelect.value) : type!.id;
        const body: Record<string, unknown> & { type_id: number; weekdays?: string | string[]; month_day?: number } = { type_id: typeId, recurrence_kind: kindValue, anchor_date: anchor, interval, valid_until: validUntil, active };
        if (kindValue === 'weekly') {
          body.weekdays = weekdayPickerValue(panel);
          if (!(body.weekdays as string[]).length) return reportWeekdaysMissing(panel);
        } else if (kindValue === 'monthly_ordinal_weekday') {
          body.month_day = Number(ordinalPositionSelect.value);
          body.weekdays = ordinalWeekdaySelect.value;
        } else {
          const lastDay = panel.querySelector<HTMLInputElement>('#wsm-last-day')!.checked;
          body.month_day = lastDay ? -1 : Number(panel.querySelector<HTMLInputElement>('#wsm-month-day')!.value);
        }

        const stopLoading = btnLoading(panel.querySelector<HTMLButtonElement>('#wsm-save')!);
        const modalContext = captureModalContext();
        try {
          if (isEdit) await api.put(`/waste/schedules/${schedule!.id}`, body);
          else await api.post('/waste/schedules', body);
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          showToast(scheduleSavedSentence(typeById(body.type_id)?.name), 'success');
        } catch (err) {
          stopLoading();
          if (await keepDialogForMissingType(err, typeSelect)) return;
          // Dieselbe Absage vom Server (z. B. eine aeltere Seite): ans Feld.
          if ((err as ApiErrorLike)?.data?.reason === 'waste_schedule_weekdays_required' && kindValue === 'weekly') {
            reportWeekdaysMissing(panel);
            return;
          }
          reportError(err);
        }
      });
    },
  });
}
