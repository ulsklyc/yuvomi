/**
 * The lab report dialog and its result editor.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { openModal, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { deriveFlag, analyteNames, defaultTrendAnalyte } from '/utils/health-labs.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthHooks } from '../state.ts';
import { fmtNum } from '../format.ts';
import { defaultVisibility, ownerField, readOnly } from '../access.ts';
import type { LabReportRow, LabResultRow } from '../types.ts';
import { flagIndicatorMarkup, labs } from '../views/labs-model.ts';
import { disclaimerMarkup } from '../ui-parts.ts';
import { reportError, restoreOrReload } from '../reload.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { commitRowOfContainer, deleteContainer, markPendingDelete, pendingDeletes } from '../undo-delete.ts';
import { redrawKeepingInput } from './keep-input.ts';
import { showToast } from '/utils/toast-show.ts';
import { renderDocumentAttachField, bindDocumentAttachField } from '/components/document-attach.ts';

// --------------------------------------------------------
// Befund-Modal (Kopf-Felder + Analyt-Editor)
// --------------------------------------------------------

export function openLabModal(report: LabReportRow | null) {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const isEdit = Boolean(report && report.id);
  const val = (v: unknown) => (v == null ? '' : String(v));
  const visibility = report?.visibility || defaultVisibility('labs');
  const dateValue = isEdit
    ? String(report!.report_date).slice(0, 10)
    : todayKey();

  const dialog = openModal({
    staged: !isEdit, // Buehne zuerst, Felder nach dem ersten Bild (modal.js, R21 a6)
    title: isEdit ? t('health.labs.edit') : t('health.labs.add'),
    // Anlegen: erstes Pflichtfeld; Bearbeiten: am Finger der Titel (R24 D4, G5 P2-4).
    initialFocus: dialogInitialFocus(isEdit),
    size: 'md',
    mount(body) {
      draw(body, html`
        <form id="lab-form" class="form-stack" novalidate>
          <div class="modal-grid modal-grid--2">
            <div class="form-field">
              <label class="form-label" for="lab-date">${t('health.labs.field.reportDate')}</label>
              <yuvomi-datepicker id="lab-date" type="date" value="${dateValue}"></yuvomi-datepicker>
            </div>
            <div class="form-field">
              <label class="form-label" for="lab-name">${t('health.labs.field.labName')}</label>
              <input class="form-input" id="lab-name" type="text" maxlength="200" .value=${live(val(report?.lab_name))}>
            </div>
          </div>
          <div class="form-field">
            <label class="form-label" for="lab-visibility">${t('health.labs.field.visibility')}</label>
            <select class="form-input" id="lab-visibility">
              <option value="private" ?selected=${visibility !== 'family'}>${t('health.labs.visibility.private')}</option>
              <option value="family" ?selected=${visibility === 'family'}>${t('health.labs.visibility.family')}</option>
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="lab-note">${t('health.labs.field.note')}</label>
            <textarea class="form-input" id="lab-note" rows="2" maxlength="5000" .value=${live(val(report?.note))}></textarea>
          </div>

          <div class="health-results">
            <span class="form-label">${t('health.labs.results.title')}</span>
            <div id="lab-results-editor"></div>
          </div>

          ${renderDocumentAttachField({ attachments: report?.attachments || [] })}

          ${disclaimerMarkup(true)}
          <div class="modal-panel__footer modal-panel__footer--plain">
            ${isEdit ? html`<button type="button" class="btn btn--danger-outline" data-action="lab-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>` : nothing}
            <button type="button" class="btn btn--secondary" data-action="cancel">${t('common.cancel')}</button>
            <button type="submit" class="btn btn--primary">${isEdit ? t('common.save') : t('common.add')}</button>
          </div>
        </form>`);
    },
    onSave(panel: HTMLElement) {
      renderResultEditor(panel, report);
      const attachments = bindDocumentAttachField(panel, {
        category: 'medical',
        visibility: () => panel.querySelector<HTMLSelectElement>('#lab-visibility')?.value || 'private',
      });
      if (window.lucide) window.lucide.createIcons({ el: panel });

      panel.querySelector('[data-action="cancel"]')?.addEventListener('click', () => dialog.close({ force: true }));
      panel.querySelector('[data-action="lab-delete"]')?.addEventListener('click', () => deleteLabReport(report));

      panel.querySelector<HTMLFormElement>('#lab-form')!.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        const submitBtn = panel.querySelector<HTMLButtonElement>('[type="submit"]')!;
        // KEINE BROWSER-BLASEN (Critique R21, a5): das Formular traegt
        // `novalidate`, die Regeln des Markups (required, min, step, Zahl)
        // melden sich am Feld - in der Stimme der App (constraintErrors).
        if (reportFieldErrors(constraintErrors(e.currentTarget as HTMLFormElement))) return;
        const body = collectLabHead(panel);
        if (!body) {
          reportFieldError(panel.querySelector('#lab-date'), t('health.labs.dateRequired'));
          return;
        }
        submitBtn.disabled = true;
        try {
          if (attachments) (body as Record<string, unknown>).attachment_document_ids = await attachments.commit();
          if (isEdit) {
            await api.patch(`/health/labs/${report!.id}`, body);
          } else {
            const created = await api.post('/health/labs', { ...body, ...ownerField(labs.personId, labs.meId) });
            // Neu angelegten Befund direkt selektieren, damit das Detail nicht
            // beim zuvor gewählten Befund stehen bleibt.
            if (created?.data?.id != null) labs.selectedReportId = created.data.id;
          }
          dialog.close({ force: true });
          showToast(t('health.labs.saved'), 'success');
          await reloadAfterSave(() => healthHooks.reloadLabs!());
          refocusAfterRender();
        } catch (err) {
          console.error('[Health] lab save error:', err);
          submitBtn.disabled = false;
          reportError(err, 'health.labs.saveError', healthHooks.reloadLabs);
        }
      });
    },
  });
}

function collectLabHead(panel: HTMLElement) {
  const reportDate = panel.querySelector<HTMLInputElement>('#lab-date')?.value;
  if (!reportDate) return null;
  const str = (sel: string) => panel.querySelector<HTMLInputElement | HTMLTextAreaElement>(sel)?.value.trim() || undefined;
  return {
    report_date: reportDate,
    lab_name: str('#lab-name'),
    note: str('#lab-note'),
    visibility: panel.querySelector<HTMLSelectElement>('#lab-visibility')?.value || 'private',
  };
}

export async function deleteLabReport(report: LabReportRow | null) {
  if (!report?.id) return;
  if (!(await confirmOverModal(t('health.labs.deleteConfirm'),
    { danger: true, confirmLabel: t('common.delete'), detail: t('health.labs.deleteConfirmDetail') }))) return;
  try {
    await deleteContainer('labResults', report.id, `/health/labs/${report.id}`);
    showToast(t('health.labs.deleted'), 'success');
    if (labs.selectedReportId === report.id) labs.selectedReportId = null;
    await healthHooks.reloadLabs!();
    refocusAfterRender();
  } catch (err) {
    console.error('[Health] lab delete error:', err);
    reportError(err, 'health.labs.deleteError', healthHooks.reloadLabs);
  }
}

/** The fields of the value form and the column each one shows. */
const RESULT_FIELDS = {
  '#res-analyte': 'analyte', '#res-value': 'value_num', '#res-unit': 'unit', '#res-ref-low': 'ref_low', '#res-ref-high': 'ref_high',
} as const;
type ResultField = keyof typeof RESULT_FIELDS;
const RESULT_FIELD_SELECTORS = Object.keys(RESULT_FIELDS) as ResultField[];

/** What a field showed when the form was drawn. */
const drawnValue = (editing: LabResultRow | null, sel: ResultField) => String(editing?.[RESULT_FIELDS[sel]] ?? '');

/** Did somebody change this field since the form was drawn? */
const fieldEdited = (host: Element, editing: LabResultRow | null, sel: ResultField) =>
  (host.querySelector<HTMLInputElement>(sel)?.value ?? '').trim() !== drawnValue(editing, sel).trim();

const fieldTexts = (host: Element) => RESULT_FIELD_SELECTORS.map((sel) => host.querySelector<HTMLInputElement>(sel)?.value.trim() ?? '');

/** What the form says: the report, the row it edits and its fields. */
const draftText = (host: Element, reportId: number, editing: LabResultRow | null) =>
  JSON.stringify([reportId, editing?.id ?? null, ...fieldTexts(host)]);

/**
 * What must not be sent a second time while it is out (#4085). For a new value
 * that is its analyte: a unit typed after the tap belongs to the same value.
 */
const draftKey = (host: Element, reportId: number, editing: LabResultRow | null) =>
  (editing ? draftText(host, reportId, editing) : JSON.stringify([reportId, null, fieldTexts(host)[0]]));

/** The keys of the saves that are still out. */
const draftsOut: Set<string> = new Set();

/**
 * The editor drawn last: a report opened again within the undo window has another
 * panel. `wentOn`: the answer to an add made this form an edit, not the person.
 */
let shownEditor: { panel: HTMLElement; reportId: number; editing: LabResultRow | null; wentOn: boolean } | null = null;

/** The save button of the open form waits while this entry is on its way. */
function syncSaveButton(host: Element, reportId: number, editing: LabResultRow | null) {
  const button = host.querySelector<HTMLButtonElement>('[data-action="res-add"], [data-action="res-save"]');
  if (button) button.disabled = draftsOut.has(draftKey(host, reportId, editing));
}

function syncShownSaveButton() {
  const host = shownEditor?.panel.querySelector('#lab-results-editor');
  if (host) syncSaveButton(host, shownEditor!.reportId, shownEditor!.editing);
}

/**
 * Draws the open editor of a report again and keeps what somebody typed in its
 * form. An untouched field shows the value the row has now, so an older one is
 * not written back (#4085).
 */
function redrawShownEditor(report: LabReportRow) {
  if (shownEditor?.reportId !== report.id) return;
  const { panel, editing, wentOn } = shownEditor;
  const host = panel.querySelector('#lab-results-editor');
  if (!host) return;
  // Without its row the form turns into a new entry: then everything in it stays.
  const rowGone = Boolean(editing) && !report.results?.some((row) => row.id === editing!.id);
  redrawKeepingInput(host, RESULT_FIELD_SELECTORS,
    () => renderResultEditor(panel, report, { editId: editing?.id ?? null, wentOn }),
    (sel) => rowGone || fieldEdited(host, editing, sel as ResultField));
  host.querySelector('#res-value')?.dispatchEvent(new Event('input'));
  syncShownSaveButton();
}

/**
 * The answer to a save. The form that sent it starts afresh. One that holds
 * something else by now - another row, the next value, the report opened again -
 * keeps it (#4085). `addedId`: a new value whose form was changed since the tap
 * goes on as an edit of the stored row, so the change does not add it again.
 * With another analyte it is a new value again (wireResultEditor).
 */
function showSavedResult(report: LabReportRow, sent: { panel: HTMLElement; key: string; text: string }, addedId?: number) {
  if (shownEditor?.reportId !== report.id) return;
  const { panel, reportId, editing } = shownEditor;
  const host = panel.querySelector('#lab-results-editor');
  const own = host && panel === sent.panel;
  if (own && (draftText(host, reportId, editing) === sent.text || draftText(host, reportId, null) === sent.text)) {
    renderResultEditor(panel, report);
  } else if (own && addedId != null && !editing && draftKey(host, reportId, editing) === sent.key) {
    redrawKeepingInput(host, RESULT_FIELD_SELECTORS, () => renderResultEditor(panel, liveLabReport(report), { editId: addedId, wentOn: true }));
    host.querySelector('#res-value')?.dispatchEvent(new Event('input'));
  } else redrawShownEditor(liveLabReport(report));
}

// Zeichnet den Analyt-Editor im Modal (Liste + Hinzufügen-Formular mit Flag-
// Vorschau) und verdrahtet ihn. Für einen noch nicht gespeicherten Befund nur
// ein Hinweis (Analyten über die nested-Endpunkte, wie beim Einnahmeplan).
export function renderResultEditor(panel: HTMLElement, report: LabReportRow | null, { editId = null, wentOn = false }: { editId?: number | null; wentOn?: boolean } = {}) {
  const host = panel.querySelector('#lab-results-editor');
  if (!host) return;
  if (!report || !report.id) {
    draw(host, html`<div class="health-results-hint">${t('health.labs.results.newHint')}</div>`);
    return;
  }

  // A closed dialog is already out of the document. Its redraw must not replace
  // the editor of the form that was opened again.
  const results = Array.isArray(report.results) ? report.results : [];
  const editing = editId != null ? results.find((r) => r.id === editId) || null : null;
  if (panel.isConnected !== false) shownEditor = { panel, reportId: report.id, editing, wentOn };
  const list = results.length
    ? html`<ul class="health-results-list">${results.map((r) => resultEditRowMarkup(r, { editing: r.id === editing?.id }))}</ul>`
    : html`<div class="health-results-empty">${t('health.labs.results.none')}</div>`;

  draw(host, html`
    ${list}
    ${resultFormMarkup(editing)}`);
  wireResultEditor(panel, report, editing, wentOn);
}

/**
 * Das Analyt-Formular unter der Liste - zum Hinzufuegen, oder mit dem Bestand
 * eines Analyten zum Korrigieren (R8 H9). Bis R8 liess sich ein Laborwert nur
 * loeschen; ein Tippfehler im Wert kostete die ganze Zeile samt Referenz.
 */
export function resultFormMarkup(editing: LabResultRow | null = null) {
  // Ohne Bestand bleibt das Feld leer (vorher: kein value-Attribut).
  const val = (v: unknown) => (editing && v !== null && v !== undefined ? String(v) : '');
  const actions = editing
    ? html`<div class="health-results-add__actions">
        <button type="button" class="btn btn--secondary btn--sm" data-action="res-edit-cancel">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary btn--sm" data-action="res-save">
          <i data-lucide="check" aria-hidden="true"></i>${t('health.labs.results.update')}
        </button>
      </div>`
    : html`<button type="button" class="btn btn--secondary btn--sm" data-action="res-add">
        <i data-lucide="plus" aria-hidden="true"></i>${t('health.labs.results.add')}
      </button>`;
  return html`
    <div class="health-results-add" data-editing=${editing ? String(editing.id) : nothing}>
      <div class="modal-grid modal-grid--2">
        <div class="form-field">
          <label class="form-label" for="res-analyte">${t('health.labs.results.analyte')}</label>
          <input class="form-input" id="res-analyte" type="text" maxlength="120" .value=${live(val(editing?.analyte))}>
        </div>
        <div class="form-field">
          <label class="form-label" for="res-value">${t('health.labs.results.value')}</label>
          <input class="form-input" id="res-value" type="number" inputmode="decimal" step="any" .value=${live(val(editing?.value_num))}>
        </div>
      </div>
      <div class="modal-grid modal-grid--3">
        <div class="form-field">
          <label class="form-label" for="res-unit">${t('health.labs.results.unit')}</label>
          <input class="form-input" id="res-unit" type="text" maxlength="30" .value=${live(val(editing?.unit))}>
        </div>
        <div class="form-field">
          <label class="form-label" for="res-ref-low">${t('health.labs.results.refLow')}</label>
          <input class="form-input" id="res-ref-low" type="number" inputmode="decimal" step="any" .value=${live(val(editing?.ref_low))}>
        </div>
        <div class="form-field">
          <label class="form-label" for="res-ref-high">${t('health.labs.results.refHigh')}</label>
          <input class="form-input" id="res-ref-high" type="number" inputmode="decimal" step="any" .value=${live(val(editing?.ref_high))}>
        </div>
      </div>
      <div class="health-results-preview" id="res-flag-preview" aria-live="polite"></div>
      ${actions}
    </div>`;
}

export function resultEditRowMarkup(r: LabResultRow, { editing = false }: { editing?: boolean } = {}) {
  const unit = r.unit ? ` ${r.unit}` : '';
  // DIE ZEILE OEFFNET (R23 S11b): Analyt, Wert und Markierung sind der Knopf,
  // der den Wert ins Formular darueber holt - vorher ein Stift neben dem
  // Papierkorb. Das zweite Ziel ist der Mehr-Knopf mit "Loeschen" (D10).
  return html`
    <li class="list-row health-results-row${editing ? ' is-editing' : ''}" data-result-id="${r.id}" aria-current=${editing ? 'true' : nothing}>
      <button type="button" class="list-row__main list-row__main--interactive health-results-row__open" data-result-edit="${r.id}">
        <span class="health-results-row__analyte">${r.analyte}</span>
        <span class="health-results-row__value">${fmtNum(r.value_num)}${unit}</span>
        <span class="health-results-row__flag">${flagIndicatorMarkup(r.flag)}</span>
      </button>
      ${foreign(rowMenuHtml({
        id: `lab-result-menu-${r.id}`,
        label: t('common.moreActionsNamed', { name: r.analyte }),
        items: [{ action: 'result-del', icon: 'trash-2', label: t('common.delete'), danger: true, attrs: { 'data-result-del': r.id! } }],
      }))}
    </li>`;
}

function wireResultEditor(panel: HTMLElement, report: LabReportRow, drawnFor: LabResultRow | null = null, wentOn = false) {
  const host = panel.querySelector('#lab-results-editor')!;
  installPopoverMenus(host as HTMLElement);

  const preview = host.querySelector('#res-flag-preview');
  const valueEl = host.querySelector<HTMLInputElement>('#res-value');
  const lowEl = host.querySelector<HTMLInputElement>('#res-ref-low');
  const highEl = host.querySelector<HTMLInputElement>('#res-ref-high');

  const updatePreview = () => {
    if (!preview) return;
    const flag = deriveFlag((valueEl?.value)!, (lowEl?.value)!, (highEl?.value)!);
    if (!flag) { preview.replaceChildren(); return; }
    draw(preview, html`<span class="health-results-preview__label">${t('health.labs.results.flagPreview')}</span>${flagIndicatorMarkup(flag)}`);
  };
  [valueEl, lowEl, highEl].forEach((el) => el?.addEventListener('input', updatePreview));

  updatePreview();

  const reportId = report.id!;
  // A form that went on as an edit by itself must not overwrite the stored value
  // with the next one: another analyte is a new value (#4085).
  const analyteEl = host.querySelector<HTMLInputElement>('#res-analyte');
  const editedRow = () => (wentOn && analyteEl?.value.trim() !== drawnFor?.analyte ? null : drawnFor);
  host.querySelector('.health-results-add')?.addEventListener('input', (e) => {
    // An input method is still composing: a redraw would cut it off.
    if (drawnFor && !editedRow() && !(e as InputEvent).isComposing) {
      const caret = analyteEl?.selectionStart ?? null;
      redrawKeepingInput(host, RESULT_FIELD_SELECTORS, () => renderResultEditor(panel, report));
      if (e.target === analyteEl) host.querySelector<HTMLInputElement>('#res-analyte')?.setSelectionRange?.(caret, caret);
      syncShownSaveButton();
      return;
    }
    syncSaveButton(host, reportId, editedRow());
  });

  host.querySelectorAll<HTMLElement>('[data-result-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      renderResultEditor(panel, report, { editId: Number(btn.dataset.resultEdit) });
      panel.querySelector<HTMLElement>('#res-analyte')?.focus();
    }));
  host.querySelector('[data-action="res-edit-cancel"]')?.addEventListener('click', () => {
    renderResultEditor(panel, report);
  });

  host.querySelector('[data-action="res-add"], [data-action="res-save"]')?.addEventListener('click', async (e: Event) => {
    const addBtn = e.currentTarget as HTMLButtonElement;
    const editing = editedRow();
    const analyte = host.querySelector<HTMLInputElement>('#res-analyte')?.value.trim();
    const valueRaw = valueEl?.value;
    if (!analyte) {
      reportFieldError(host.querySelector('#res-analyte'), t('health.labs.results.analyteRequired'));
      return;
    }
    // BEARBEITEN ERFAND EINE PFLICHT (Codex an #1485): `value_num` ist
    // nullable - ein Analyt ohne Zahl (per API oder Import erfasst) liess
    // sich sonst nur korrigieren, wenn man ihm einen Wert ausdachte. Beim
    // Bearbeiten darf das Feld deshalb leer bleiben, null bleibt null; beim
    // Anlegen bleibt der Wert Pflicht. Keine Zahl ist in beiden Faellen falsch,
    // auch die, die ein Zahlenfeld als leer meldet (`badInput`).
    const empty = valueRaw === '' || valueRaw == null;
    const notANumber = valueEl?.validity?.badInput || (!empty && !Number.isFinite(Number(valueRaw)));
    // Ein vorhandener Messwert laesst sich nicht leeren (der Server lehnt es
    // ab); leer bleiben darf nur, was schon leer war.
    const hadValue = editing && editing.value_num !== null && editing.value_num !== undefined;
    if ((empty && (!editing || hadValue)) || notANumber) {
      reportFieldError(valueEl, t('health.labs.results.valueRequired'));
      return;
    }

    const numberOf = (el: HTMLInputElement | null) => (el && el.value !== '' ? Number(el.value) : null);
    const entered = {
      analyte,
      value_num: empty ? null : Number(valueRaw),
      unit: host.querySelector<HTMLInputElement>('#res-unit')?.value.trim() || null,
      ref_low: numberOf(lowEl),
      ref_high: numberOf(highEl),
    };

    const sent = { panel, key: draftKey(host, reportId, editing), text: draftText(host, reportId, editing) };
    if (draftsOut.has(sent.key)) return;
    draftsOut.add(sent.key);
    addBtn.disabled = true;
    let saved = false;
    let addedId: number | undefined;
    beginLabResultSave();
    try {
      if (editing) {
        // Nur was jemand geaendert hat (#4085): ein unberuehrtes Feld kann
        // einen aelteren Stand zeigen. Geleerte Felder gehen als null mit.
        const res = await api.patch(`/health/results/${editing.id}`, Object.fromEntries(
          RESULT_FIELD_SELECTORS.filter((sel) => fieldEdited(host, editing, sel))
            .map((sel) => [RESULT_FIELDS[sel], entered[RESULT_FIELDS[sel]]]),
        ));
        saved = true;
        putLabResult(report, res.data);
      } else {
        const res = await api.post(`/health/labs/${report.id}/results`,
          Object.fromEntries(Object.entries(entered).filter(([, value]) => value !== null)));
        saved = true;
        addedId = res.data.id;
        putLabResult(report, res.data, { added: true });
      }
      draftsOut.delete(sent.key);
      showSavedResult(report, sent, addedId);
      syncLabsAfterResultChange();
    } catch (err) {
      console.error('[Health] lab result add error:', err);
      draftsOut.delete(sent.key);
      addBtn.disabled = false;
      syncShownSaveButton();
      reportError(err, 'health.labs.saveError', healthHooks.reloadLabs);
    }
    await endLabResultSave(saved);
  });

  host.querySelectorAll<HTMLButtonElement>('[data-result-del]').forEach((btn) =>
    btn.addEventListener('click', () => {
      deleteLabResultWithUndo(panel, report, Number(btn.dataset.resultDel));
    }));
}

/** Saves of lab values that are still out, whether two of them were at once, and whether one was kept. */
const labResultSaves = { out: 0, overlapped: false, saved: false };

function beginLabResultSave() {
  if (labResultSaves.out) labResultSaves.overlapped = true;
  labResultSaves.out += 1;
}

/**
 * Two saves of one value can reach the server, and be answered, in either order (#3864).
 * Neither order says here which one it kept, so the last to end loads the list. Holding the
 * second back instead would lose it when the page closes. The load counts as out itself: a
 * save made meanwhile may be missing from it and loads once more.
 */
async function endLabResultSave(saved: boolean) {
  labResultSaves.out -= 1;
  labResultSaves.saved ||= saved;
  while (!labResultSaves.out) {
    const load = labResultSaves.overlapped && labResultSaves.saved;
    labResultSaves.overlapped = false;
    labResultSaves.saved = false;
    if (!load) return;
    labResultSaves.out += 1;
    try {
      await reloadAfterSave(() => healthHooks.refreshLabs!());
      // The form open now can be of another report than the save that ended last.
      const shown = labs.reports.find((row) => row.id === shownEditor?.reportId);
      if (shown) redrawShownEditor(shown);
    } finally {
      labResultSaves.out -= 1;
    }
  }
}

/** Der Befund, den die Seite gerade haelt - nach einem Nachladen ein anderes Objekt. */
function liveLabReport(report: LabReportRow) {
  return labs.reports.find((row) => row.id === report.id) || report;
}

/**
 * Ein gespeicherter Laborwert gehoert in den Befund, den die Seite jetzt haelt;
 * das Formular kann noch den von vor einem Nachladen haben (#3808). Nur ein
 * neuer kommt dazu: fehlt ein bearbeiteter, wurde er inzwischen geloescht.
 */
function putLabResult(report: LabReportRow, saved: LabResultRow, { added = false } = {}) {
  if (saved.id != null && pendingDeletes.labResults.has(saved.id)) {
    savedWhileDeleted.set(saved.id, saved);
    return;
  }
  const target = liveLabReport(report);
  const results = target.results || [];
  target.results = results.some((row) => row.id === saved.id)
    ? results.map((row) => (row.id === saved.id ? saved : row))
    : (added ? [...results, saved] : results);
  report.results = target.results;
}

/** Answers for a value that is waiting to be deleted: undo shows what the server holds (#4095). */
const savedWhileDeleted = new Map<number, LabResultRow>();

function putLabResultBack(report: LabReportRow, removed: LabResultRow, idx: number) {
  const target = liveLabReport(report);
  const results = target.results || [];
  if (removed.id != null && results.some((row) => row.id === removed.id)) return target;
  const next = results.slice();
  next.splice(Math.min(idx, next.length), 0, removed);
  target.results = next;
  if (target !== report) report.results = next;
  return target;
}

/**
 * Ein gespeicherter Laborwert geht wie die anderen Einzelzeilen des Moduls:
 * sofort aus dem Bild, der Server erst nach der Undo-Frist (#3698). Die
 * Ruecknahme gilt, solange das Formular offen ist und nachdem es zu ist.
 */
function deleteLabResultWithUndo(panel: HTMLElement, report: LabReportRow, id: number) {
  const results = report.results || [];
  const idx = results.findIndex((row) => row.id === id);
  if (idx === -1) return;
  const [removed] = results.splice(idx, 1);
  markPendingDelete('labResults', id);
  savedWhileDeleted.delete(id);
  const live = liveLabReport(report);
  if (live !== report) live.results = (live.results || []).filter((row) => row.id !== id);
  if (panel.querySelector('#lab-results-editor')) {
    // What is typed stays, unless it belongs to the row that goes (#4085).
    if (shownEditor?.panel === panel && shownEditor.editing?.id !== id) redrawShownEditor(live);
    else renderResultEditor(panel, live);
  }
  syncLabsAfterResultChange();
  scheduleUndoableDelete({
    commit: ({ keepalive }: { keepalive?: boolean } = {}) => commitRowOfContainer('labResults', id, report.id,
      `/health/results/${id}`, keepalive),
    restore: (err: unknown) => restoreOrReload(err, 'health.labs.saveError', healthHooks.reloadLabs, () => {
      pendingDeletes.labResults.delete(id);
      redrawShownEditor(putLabResultBack(report, savedWhileDeleted.get(id) ?? removed, idx));
      syncLabsAfterResultChange();
    }),
    message: t('health.labs.results.deleted'),
  });
}

// Aktualisiert die komplette Labs-Shell (hinter dem Modal) live nach Analyt-
// Änderung, ohne Netz-Reload — der report ist bereits Teil labs.reports, sein
// results[] wurde in-place mutiert. So bleiben Karten-Anzahl/Auffälligkeits-Badge
// und Detail-Tabelle synchron.
function syncLabsAfterResultChange() {
  const names = analyteNames(labs.reports);
  if (!names.includes(labs.trendAnalyte!)) labs.trendAnalyte = defaultTrendAnalyte(labs.reports);
  healthHooks.renderLabsShell!();
}
