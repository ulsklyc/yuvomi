/**
 * The medication dialog and its schedule editor.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { openModal, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { formRowsHtml } from '/utils/form-row.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { daysMaskToIndices, indicesToDaysMask, WEEKDAY_COUNT } from '/utils/health-meds.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import type { MedicationRow, MedicationScheduleRow } from '../types.ts';
import { fmtNum } from '../format.ts';
import { defaultVisibility, ownerField, readOnly } from '../access.ts';
import { WEEKDAY_KEYS, WEEKDAY_LABEL_KEYS, meds } from '../views/meds-model.ts';
import { overview } from '../views/overview-model.ts';
import { reportError, restoreOrReload } from '../reload.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { commitRowOfContainer, deleteContainer, markPendingDelete, pendingDeletes } from '../undo-delete.ts';
import { redrawKeepingInput } from './keep-input.ts';
import { advancedSectionTemplate } from '../ui-parts.ts';
import { showToast } from '/utils/toast-show.ts';

// --------------------------------------------------------
// Medikament-Modal (Anlegen/Bearbeiten inkl. Einnahmeplan)
// --------------------------------------------------------

/** Die Zeile, wie die Liste sie liefert - `min_interval_hours` fehlt in types.ts. */
type MedDialogRow = MedicationRow & { min_interval_hours?: number | null };
/** Ein Einnahmeplan im Editor: aus dem Entwurf (Id als Text) oder vom Server. */
type SchedRow = { id: string | number; time_of_day: string; days_mask: number | null; dose_qty?: number | null };
/** Ein noch nicht gespeichertes Zeitfenster (das Speichern legt es mit an). */
type ScheduleDraft = { time_of_day: string; days_mask: number | null; dose_qty?: number };

export function openMedModal(med: MedDialogRow | null) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const isEdit = Boolean(med && med.id);
  const val = (v: unknown) => (v == null ? '' : String(v));
  // EIN SCHRITT STATT ZWEIEN (R20, Re-Critique 2026-10-17 a5 P2-8): ein neues
  // Medikament bekam seinen Einnahmeplan erst nach dem Speichern ("Speichere
  // das Medikament, dann ..."), also Dialog zu, Zeile suchen, Dialog wieder
  // auf. Jetzt sammelt der Editor die Zeitfenster eines NEUEN Medikaments als
  // Entwurf, und das Speichern legt sie gleich danach an. Beim Bearbeiten
  // bleibt es wie zuvor: jedes Zeitfenster speichert sofort.
  const draft = isEdit ? null : [];
  // BESTAND UND NOTIZ HINTER "WEITERE EINSTELLUNGEN" (dieselbe Re-Critique):
  // der Dialog mass mobil 1082px, die drei Bestandsfelder standen auch fuer
  // ein Medikament offen, dessen Packung niemand zaehlt. Hat es einen Bestand
  // oder eine Notiz, steht der Aufklapper offen - nichts Gespeichertes
  // verschwindet hinter einem geschlossenen.
  const moreOpen = [med?.stock_qty, med?.stock_unit, med?.refill_threshold, med?.note]
    .some((v) => v != null && String(v).trim() !== '');

  const visibility = med?.visibility || defaultVisibility('meds');

  const dialog = openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.meds.edit') : t('health.meds.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'md',
    mount(body) {
      draw(body, html`
        <form id="med-form" class="form-stack" novalidate>
          <div class="form-field">
            <label class="form-label" for="med-name">${t('health.meds.field.name')}${foreign(REQUIRED_MARK)}</label>
            <input class="form-input" id="med-name" type="text" maxlength="200" required .value=${live(val(med?.name))}>
          </div>
          ${/* Paare teilen sich die Zeile auch im 390er-Blatt (.form-pair,
               layout.css): Dosis/Form und Uhrzeit/Dosis sind kurze Werte. */ nothing}
          <div class="form-pair">
            <div class="form-field">
              <label class="form-label" for="med-dosage">${t('health.meds.field.dosageText')}</label>
              <input class="form-input" id="med-dosage" type="text" maxlength="100" .value=${live(val(med?.dosage_text))}>
            </div>
            <div class="form-field">
              <label class="form-label" for="med-form-field">${t('health.meds.field.form')}</label>
              <input class="form-input" id="med-form-field" type="text" maxlength="30" .value=${live(val(med?.form))}>
            </div>
          </div>
          ${foreign(formRowsHtml([
            toggleRowHtml({ label: t('health.meds.field.active'), control: 'switch', checked: med == null || Boolean(med.active), attrs: { id: 'med-active' } }),
            toggleRowHtml({ label: t('health.meds.field.prn'), control: 'switch', checked: Boolean(med?.prn), attrs: { id: 'med-prn' } }),
          ]))}
          <div class="form-field">
            <label class="form-label" for="med-end-date">${t('health.meds.field.endDate')}</label>
            <yuvomi-datepicker id="med-end-date" type="date" value="${val(med?.end_date)}"></yuvomi-datepicker>
            <p class="form-hint">${t('health.meds.field.endDateHint')}</p>
          </div>
          <!-- Nur fuer Bedarfsmedikamente sichtbar (#700): ein Mindestabstand an
               einem Medikament mit Zeitplan waere eine zweite, widersprechende
               Auskunft darueber, wann die naechste Dosis ansteht. -->
          <div class="modal-grid modal-grid--2" id="med-prn-fields">
            <div class="form-field">
              <label class="form-label" for="med-interval">${t('health.meds.field.minInterval')}</label>
              <!-- Die Grenzen sind die der Route: groesser als 0 (ein Abstand von
                   0 waere ein Countdown, der immer abgelaufen ist) und hoechstens
                   28 Tage. Nicht enger, sonst liesse sich ein ueber die API
                   gesetzter Viertelstundenabstand hier nicht mehr speichern -
                   auch dann nicht, wenn nur der Name geaendert wird. Leer bleiben
                   darf das Feld weiterhin: das ist „kein Abstand hinterlegt". -->
              <input class="form-input" id="med-interval" type="number" inputmode="decimal" step="any" min="0.01" max="672" .value=${live(val(med?.min_interval_hours))}>
              <p class="form-hint">${t('health.meds.field.minIntervalHint')}</p>
            </div>
            <div class="form-field">
              <label class="form-label" for="med-prn-dose">${t('health.meds.field.prnDose')}</label>
              <input class="form-input" id="med-prn-dose" type="number" inputmode="decimal" step="any" min="0" .value=${live(val(med?.prn_dose_qty))}>
              <p class="form-hint">${t('health.meds.field.prnDoseHint')}</p>
            </div>
          </div>

          <div class="health-sched">
            <span class="form-label">${t('health.meds.schedule.title')}</span>
            <div id="med-sched-editor"></div>
          </div>

          <div class="form-field">
            <label class="form-label" for="med-visibility">${t('health.meds.field.visibility')}</label>
            <select class="form-input" id="med-visibility">
              <option value="private" ?selected=${visibility !== 'family'}>${t('health.meds.visibility.private')}</option>
              <option value="family" ?selected=${visibility === 'family'}>${t('health.meds.visibility.family')}</option>
            </select>
          </div>

          ${advancedSectionTemplate(html`
          <div class="modal-grid modal-grid--3">
            <div class="form-field">
              <label class="form-label" for="med-stock">${t('health.meds.field.stockQty')}</label>
              <input class="form-input" id="med-stock" type="number" inputmode="decimal" step="any" min="0" .value=${live(val(med?.stock_qty))}>
            </div>
            <div class="form-field">
              <label class="form-label" for="med-stock-unit">${t('health.meds.field.stockUnit')}</label>
              <input class="form-input" id="med-stock-unit" type="text" maxlength="30" .value=${live(val(med?.stock_unit))}>
            </div>
            <div class="form-field">
              <label class="form-label" for="med-refill">${t('health.meds.field.refillThreshold')}</label>
              <input class="form-input" id="med-refill" type="number" inputmode="decimal" step="any" min="0" .value=${live(val(med?.refill_threshold))}>
            </div>
          </div>
          <div class="form-field">
            <label class="form-label" for="med-note">${t('health.meds.field.note')}</label>
            <textarea class="form-input" id="med-note" rows="2" maxlength="5000" .value=${live(val(med?.note))}></textarea>
          </div>`, {
            open: moreOpen,
            // Was dahinter liegt, nennt die Zeile (R24 D4, Inventar-Muster) - aus den Feldnamen, wie im Zyklus-Tag.
            hint: [t('health.meds.field.stockQty'), t('health.meds.field.refillThreshold'), t('health.meds.field.note')].join(', '),
          })}

          <div class="modal-panel__footer modal-panel__footer--plain">
            ${isEdit ? html`<button type="button" class="btn btn--danger-outline" data-action="med-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
            <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </form>`);
    },
    onSave(panel) {
      renderSchedEditor(panel, med, draft);
      if (window.lucide) window.lucide.createIcons({ el: panel });

      // Die Bedarfsfelder folgen dem Haken - `style.display` und nicht `hidden`,
      // weil `.modal-grid` `display: grid` setzt und die Klassenregel das
      // Attribut schlaegt (dieselbe Falle wie im Protokoll-Modal).
      const prnBox = panel.querySelector('#med-prn-fields');
      const prnFlag = panel.querySelector('#med-prn');
      const syncPrn = () => { prnBox.style.display = prnFlag.checked ? '' : 'none'; };
      prnFlag.addEventListener('change', syncPrn);
      syncPrn();

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="med-delete"]')?.addEventListener('click', () => deleteMed(med));

      panel.querySelector('#med-form').addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        const submitBtn = panel.querySelector('[type="submit"]');
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        // An unreadable date reads as empty from the picker: saving would drop
        // the stored end date without a word (#1942).
        const endField = panel.querySelector('#med-end-date');
        if (!endField?.value && endField?.querySelector?.('input')?.value.trim()) {
          reportFieldError(endField, t('health.meds.endDateInvalid'));
          return;
        }
        const body = collectMedBody(panel);
        if (!body) {
          reportFieldError(panel.querySelector('#med-name'), t('health.meds.nameRequired'));
          return;
        }
        // The stock counts down on the server with every dose. An untouched field
        // still holds the number this page loaded, and must not put it back (#4230).
        if (isEdit && body.stock_qty === (med!.stock_qty ?? null)) delete (body as { stock_qty?: number | null }).stock_qty;
        submitBtn.disabled = true;
        try {
          if (isEdit) await api.patch(`/health/medications/${med!.id}`, body);
          // Medikament und Entwurfsplan in EINEM Request (#2054): der Server
          // schreibt beides in einer Transaktion. Scheitert er, steht nichts
          // - der Dialog bleibt mit allen Eingaben offen, Speichern versucht
          // es noch einmal, Abbrechen hinterlaesst kein Medikament ohne Plan.
          // Vorher kamen die Zeitfenster einzeln nach dem Medikament, und ein
          // Abbrechen nach einem gescheiterten Zeitfenster liess es stehen.
          else await api.post('/health/medications', { ...body, schedules: draft, ...ownerField(meds.personId, meds.meId) });
          dialog.close({ force: true });
          showToast(t('health.meds.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadMedViews!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] med save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.meds.saveError', healthHooks.reloadMedViews);
        }
      });
    },
  });
}

function collectMedBody(panel: HTMLElement) {
  const name = panel.querySelector<HTMLInputElement>('#med-name')?.value.trim();
  if (!name) return null;

  const num = (sel: string) => {
    const raw = panel.querySelector<HTMLInputElement>(sel)?.value;
    return raw !== '' && raw != null ? Number(raw) : null;
  };
  const str = (sel: string) => panel.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)?.value?.trim() || undefined;
  const isPrn = Boolean(panel.querySelector<HTMLInputElement>('#med-prn')?.checked);

  return {
    name,
    dosage_text: str('#med-dosage'),
    form: str('#med-form-field'),
    stock_qty: num('#med-stock'),
    stock_unit: str('#med-stock-unit'),
    refill_threshold: num('#med-refill'),
    note: str('#med-note'),
    visibility: panel.querySelector<HTMLSelectElement>('#med-visibility')?.value || 'private',
    active: panel.querySelector<HTMLInputElement>('#med-active')?.checked ? 1 : 0,
    end_date: panel.querySelector<HTMLInputElement>('#med-end-date')?.value || null,
    prn: isPrn ? 1 : 0,
    // Faellt der Haken, raeumen die beiden Felder mit ab - sie stehen dann zwar
    // noch ausgefuellt hinter `display: none`, beschreiben aber nichts mehr.
    // Ein Medikament mit Zeitplan traege sonst weiter einen Mindestabstand,
    // den keine Ansicht mehr zeigt und kein Formular mehr aendert.
    min_interval_hours: isPrn ? num('#med-interval') : null,
    prn_dose_qty: isPrn ? num('#med-prn-dose') : null,
  };
}

export async function deleteMed(med: MedicationRow | null) {
  if (!med?.id) return;
  if (!(await confirmOverModal(t('health.meds.deleteConfirm'),
    { danger: true, confirmLabel: t('common.delete'), detail: t('health.meds.deleteConfirmDetail') }))) return;
  try {
    await deleteContainer('medSchedules', med.id, `/health/medications/${med.id}`);
    showToast(t('health.meds.deleted'), 'success');
    await healthHooks.reloadMedViews!();
    refocusAfterRender();
  } catch (err) {
    console.error('[Health] med delete error:', err);
    reportError(err, 'health.meds.deleteError', healthHooks.reloadMedViews);
  }
}

/** The editor drawn last: a medication opened again within the undo window has another panel. */
let shownEditor: { panel: HTMLElement; medId: number } | null = null;

/** Draws the open plan editor of a medication again and keeps what stands in its form. */
function redrawShownEditor(med: MedicationRow) {
  if (shownEditor?.medId !== med.id) return;
  const { panel } = shownEditor;
  const host = panel.querySelector('#med-sched-editor');
  if (!host) return;
  const off = [...host.querySelectorAll<HTMLElement>('.health-weekday:not(.is-active)')].map((day) => day.dataset.day);
  redrawKeepingInput(host, ['#sched-time', '#sched-dose'], () => renderSchedEditor(panel, med));
  for (const day of off) host.querySelector<HTMLElement>(`.health-weekday[data-day="${day}"]`)?.click();
}

// Zeichnet den Einnahmeplan-Editor im Modal (Liste + Hinzufügen-Formular) und
// verdrahtet ihn. Für ein noch nicht gespeichertes Medikament arbeitet er auf
// dem Entwurf (`draft`), den das Speichern des Medikaments anlegt (R20).
function renderSchedEditor(panel: HTMLElement, med: MedicationRow | null, draft: ScheduleDraft[] | null = null) {
  const host = panel.querySelector('#med-sched-editor');
  if (!host) return;

  // A closed dialog is already out of the document. Its redraw must not replace
  // the editor of the form that was opened again.
  if (panel.isConnected !== false) shownEditor = med?.id ? { panel, medId: med.id } : null;
  const isDraft = !med?.id;
  // Ein Entwurf hat noch keine id; die Zeile braucht eine zum Loeschen.
  const schedules = isDraft
    ? (draft || []).map((s, i) => ({ ...s, id: `draft-${i}` }))
    : (meds.schedulesByMed[med!.id] || []);
  const list = schedules.length
    ? html`<ul class="health-sched-list">${schedules.map(schedRowMarkup)}</ul>`
    : html`<div class="health-sched-empty">${t('health.meds.schedule.none')}</div>`;

  draw(host, html`
    ${list}
    <div class="health-sched-add">
      <div class="form-pair">
        <div class="form-field">
          <label class="form-label" for="sched-time">${t('health.meds.schedule.time')}</label>
          <yuvomi-datepicker id="sched-time" type="time" value="08:00"></yuvomi-datepicker>
        </div>
        <div class="form-field">
          <label class="form-label" for="sched-dose">${t('health.meds.schedule.dose')}</label>
          <input class="form-input" id="sched-dose" type="number" inputmode="decimal" step="any" min="0" aria-describedby="sched-dose-hint">
        </div>
      </div>
      <p class="form-hint" id="sched-dose-hint">${t('health.meds.schedule.doseHint')}</p>
      <div class="form-field">
        <span class="form-label">${t('health.meds.schedule.days')}</span>
        <div class="health-weekday-toggle" id="sched-days">
          ${WEEKDAY_KEYS.map((k, i) => html`
            <button type="button" class="health-weekday is-active" data-day="${i}" aria-pressed="true">${t(WEEKDAY_LABEL_KEYS[i])}</button>`)}
        </div>
      </div>
      <button type="button" class="btn btn--secondary btn--sm" data-action="sched-add">
        <i data-lucide="plus" aria-hidden="true"></i>${t('health.meds.schedule.add')}
      </button>
    </div>`);
  wireSchedEditor(panel, med, draft);
}

function schedRowMarkup(s: SchedRow) {
  const indices = daysMaskToIndices(s.days_mask);
  const daysLabel = (s.days_mask == null || indices.length === WEEKDAY_COUNT)
    ? t('health.meds.schedule.daily')
    : indices.map((i) => t(WEEKDAY_LABEL_KEYS[i])).join(', ');
  const doseText = s.dose_qty != null ? ` · ${t('health.meds.doseQty', { count: fmtNum(s.dose_qty) })}` : '';
  return html`
    <li class="health-sched-row" data-schedule-id="${s.id}">
      <span class="health-sched-row__time">${s.time_of_day}</span>
      <span class="health-sched-row__days">${daysLabel}${doseText}</span>
      ${foreign(rowMenuHtml({
        id: `med-sched-menu-${s.id}`,
        label: t('common.moreActionsNamed', { name: `${s.time_of_day}, ${daysLabel}` }),
        items: [{ action: 'sched-del', icon: 'trash-2', label: t('common.delete'), danger: true, attrs: { 'data-sched-del': s.id } }],
      }))}
    </li>`;
}

function wireSchedEditor(panel: HTMLElement, med: MedicationRow | null, draft: ScheduleDraft[] | null = null) {
  const host = panel.querySelector('#med-sched-editor')!;
  installPopoverMenus(host as HTMLElement);
  const isDraft = !med?.id;

  host.querySelectorAll('.health-weekday').forEach((btn) =>
    btn.addEventListener('click', () => {
      const on = btn.classList.toggle('is-active');
      btn.setAttribute('aria-pressed', String(on));
    }));

  host.querySelector('[data-action="sched-add"]')?.addEventListener('click', async (e: Event) => {
    const addBtn = e.currentTarget as HTMLButtonElement;
    const time = host.querySelector<HTMLInputElement>('#sched-time')?.value;
    if (!time) {
      reportFieldError(host.querySelector('#sched-time'), t('health.meds.schedule.timeRequired'));
      return;
    }
    const doseRaw = host.querySelector<HTMLInputElement>('#sched-dose')?.value;
    const indices = [...host.querySelectorAll<HTMLElement>('.health-weekday.is-active')].map((b) => Number(b.dataset.day));

    const body: ScheduleDraft = { time_of_day: time, days_mask: indicesToDaysMask(indices) };
    if (doseRaw !== '' && doseRaw != null) body.dose_qty = Number(doseRaw);

    if (isDraft) {
      draft!.push(body);
      renderSchedEditor(panel, med, draft);
      return;
    }
    addBtn.disabled = true;
    try {
      const res = await api.post(`/health/medications/${med!.id}/schedules`, body);
      const created = res.data;
      meds.schedulesByMed[med!.id] = [...(meds.schedulesByMed[med!.id] || []), created];
      if (panel.isConnected === false) {
        if (shownEditor?.medId === med!.id) redrawShownEditor(med!);
      } else renderSchedEditor(panel, med);
    } catch (err) {
      console.error('[Health] schedule add error:', err);
      addBtn.disabled = false;
      reportError(err, 'health.meds.saveError', healthHooks.reloadMedViews);
    }
  });

  host.querySelectorAll<HTMLButtonElement>('[data-sched-del]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (isDraft) {
        // Ein Entwurf liegt nur hier: das Anlegen schreibt Medikament und Plan
        // zusammen oder gar nicht (#2054), am Server steht davon nichts.
        const index = Number(String(btn.dataset.schedDel).replace('draft-', ''));
        draft!.splice(index, 1);
        renderSchedEditor(panel, med, draft);
        return;
      }
      deleteScheduleWithUndo(panel, med!, Number(btn.dataset.schedDel));
    }));
}

function schedulesWithout(medId: number, id: number) {
  meds.schedulesByMed[medId] = (meds.schedulesByMed[medId] || []).filter((s) => s.id !== id);
  if (overview.schedulesByMed[medId]) {
    overview.schedulesByMed[medId] = overview.schedulesByMed[medId].filter((s) => s.id !== id);
  }
}

function putScheduleBack(medId: number, removed: MedicationScheduleRow, idx: number) {
  const list = meds.schedulesByMed[medId] || [];
  if (!list.some((s) => s.id === removed.id)) {
    const next = list.slice();
    next.splice(Math.min(idx, next.length), 0, removed);
    meds.schedulesByMed[medId] = next;
  }
  const overviewList = overview.schedulesByMed[medId];
  if (overviewList && !overviewList.some((s) => s.id === removed.id)) {
    const next = overviewList.slice();
    next.splice(Math.min(idx, next.length), 0, removed);
    overview.schedulesByMed[medId] = next;
  }
}

/**
 * Ein gespeichertes Zeitfenster geht mit Ruecknahme (#3698). Der Entwurf eines
 * noch nicht gespeicherten Medikaments bleibt lokal und braucht das nicht.
 * Die Ruecknahme gilt, solange das Formular offen ist und nachdem es zu ist.
 */
function deleteScheduleWithUndo(panel: HTMLElement, med: MedicationRow, id: number) {
  const list = meds.schedulesByMed[med.id] || [];
  const idx = list.findIndex((s) => s.id === id);
  if (idx === -1) return;
  const removed = list[idx];
  markPendingDelete('medSchedules', id);
  schedulesWithout(med.id, id);
  if (panel.querySelector('#med-sched-editor')) renderSchedEditor(panel, med);
  healthHooks.renderMedsShell?.();
  healthHooks.renderOverviewShell?.();
  scheduleUndoableDelete({
    commit: ({ keepalive }: { keepalive?: boolean } = {}) => commitRowOfContainer('medSchedules', id, med.id,
      `/health/schedules/${id}`, keepalive),
    restore: (err: unknown) => restoreOrReload(err, 'health.meds.saveError', healthHooks.reloadMedViews, () => {
      pendingDeletes.medSchedules.delete(id);
      putScheduleBack(med.id, removed, idx);
      redrawShownEditor(med);
      healthHooks.renderMedsShell?.();
      healthHooks.renderOverviewShell?.();
    }),
    message: t('health.meds.schedule.deleted'),
  });
}
