/**
 * The ICS import assistant: preview, diagnostics, label mapping, commit.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { btnLoading } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence, isGone } from '/utils/friendly-error.ts';
import { maxUploadBytes, maxUploadMb } from '/utils/upload-limit.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { isSelectedTypeGone, reportError } from '../data.ts';
import { reloadAndRender } from '../page-mode.ts';
import { labelTypeChipsHtml, labelTypeSelection, syncLabelRow, toggleLabelTypeChip } from '../dialogs/label-types.ts';
import type { ImportDiagnostic, ImportLabel, ImportPreview, LabelRowChoice, MappingDecision, WasteSource } from '../types.ts';
import { dialogBody } from '../common.ts';

// -------------------------------------------------------------------------
// ICS import wizard and source management (#1063 Phase 3)
// -------------------------------------------------------------------------

/**
 * Pure: a sensible starting selection for a label - remembered beats suggested
 * beats "create a new type". A label can name several bins (#2273), so the
 * selection is a set of types plus, at most, one new type; nothing selected
 * means the label is ignored.
 * @returns {{ typeIds: number[], createNew: boolean }}
 */
export function defaultLabelSelection(label: ImportLabel) {
  if (label.remembered_ignored) return { typeIds: [], createNew: false };
  if (label.remembered_type_ids?.length) return { typeIds: [...label.remembered_type_ids], createNew: false };
  if (label.suggested_type_id) return { typeIds: [label.suggested_type_id], createNew: false };
  return { typeIds: [], createNew: true };
}

/** Pure: blocking diagnostics not yet covered by an explicit skip. */
export function unresolvedBlockingDiagnostics(diagnostics: ImportDiagnostic[], skippedEventKeys: string[]) {
  const skipSet = new Set(skippedEventKeys);
  return diagnostics.filter((d) => d.severity === 'blocking' && !skipSet.has(d.event_key));
}

/**
 * Pure: builds the commit body's `mappings` array from each label row's
 * selection (`{ typeIds, createNew, newTypeName }`). No type and no new type
 * is "ignored"; otherwise every chosen type and the new one together (#2273).
 * Returns `{ error, label }` instead of throwing, so the DOM-facing caller can
 * show a field-level message.
 */
export function buildMappingDecisions(rows: LabelRowChoice[]) {
  const mappings: MappingDecision[] = [];
  for (const row of rows) {
    const typeIds = [...new Set(row.typeIds ?? [])];
    if (!typeIds.length && !row.createNew) {
      mappings.push({ normalized_label: row.normalized_label, ignored: true });
      continue;
    }
    const decision: MappingDecision = { normalized_label: row.normalized_label };
    if (typeIds.length) decision.type_ids = typeIds;
    if (row.createNew) {
      const name = (row.newTypeName || '').trim();
      if (!name) return { error: 'missing_new_type_name', label: row.normalized_label };
      decision.new_type = { name };
    }
    mappings.push(decision);
  }
  return { mappings };
}

// Maps server/services/waste-import.js's `diag.code` onto a translated
// sentence, mirroring MAPPING_PROFILE_STATUS_LABEL_KEYS just above it in this
// file (same shape - a fixed vocabulary of server-computed codes, one i18n
// key each). Previously the English `diag.message` from the server printed
// verbatim next to a translated `waste.importSkipEventLabel` - the two
// sentences of the same row spoke different languages in 23 of 24 locales.
const IMPORT_DIAGNOSTIC_LABEL_KEYS = {
  unsupported_rdate: 'waste.importDiagnosticUnsupportedRdate',
  unbounded_recurrence: 'waste.importDiagnosticUnboundedRecurrence',
  skipped_unparsable: 'waste.importDiagnosticSkippedUnparsable',
  cancelled_excluded: 'waste.importDiagnosticCancelledExcluded',
  missing_uid_fallback: 'waste.importDiagnosticMissingUidFallback',
  duplicate_instance: 'waste.importDiagnosticDuplicateInstance',
};

/** A code this client doesn't (yet) know gets the app's general sentence - never a blank row, and never the server's English `message` (#1909). */
function importDiagnosticText(diag: ImportDiagnostic) {
  const key = Object.hasOwn(IMPORT_DIAGNOSTIC_LABEL_KEYS, diag.code) ? IMPORT_DIAGNOSTIC_LABEL_KEYS[diag.code as keyof typeof IMPORT_DIAGNOSTIC_LABEL_KEYS] : null;
  if (!key) return t('waste.importDiagnosticOther');
  return t(key, { name: diag.name ?? '', count: diag.count ?? 0 });
}

function importDiagnosticRowHtml(diag: ImportDiagnostic): Markup {
  if (diag.severity === 'blocking') {
    return html`
      <label class="waste-import-diagnostic waste-import-diagnostic--blocking">
        <input type="checkbox" data-role="skip-event" ${fieldDefault(String(diag.event_key ?? ''))}>
        <span>${importDiagnosticText(diag)} ${t('waste.importSkipEventLabel')}</span>
      </label>`;
  }
  return html`<p class="waste-import-diagnostic waste-import-diagnostic--info">${importDiagnosticText(diag)}</p>`;
}

export function importLabelRowHtml(label: ImportLabel, index: number): Markup {
  const { typeIds, createNew } = defaultLabelSelection(label);
  const labelId = `wiz-label-${index}`;
  return html`
    <div class="waste-import-label-row" data-label="${label.normalized_label}">
      <span class="waste-import-label-row__name" id="${labelId}">${label.original_label} <span class="waste-import-label-row__count">(${label.count})</span></span>
      ${labelTypeChipsHtml({ labelId, typeIds, createNew })}
      <input type="text" class="form-input waste-import-new-type-name" data-role="label-new-type-name"
        aria-label="${t('waste.typeNameLabel')}"
        placeholder="${t('waste.typeNameLabel')}" ${fieldDefault(label.original_label)} ?hidden=${!(createNew)}>
    </div>`;
}

function importPreviewStepHtml(preview: ImportPreview): Markup {
  return html`
    <p class="waste-import-summary">${t('waste.importSummary', { events: preview.counts.events, candidates: preview.counts.candidates })}</p>
    ${preview.diagnostics.length ? html`<div class="waste-import-diagnostics">${preview.diagnostics.map(importDiagnosticRowHtml)}</div>` : ''}
    ${preview.labels.length
    ? html`<p class="waste-import-labels-hint">${t('waste.importLabelsHint')}</p>
      <div class="waste-import-labels">${preview.labels.map(importLabelRowHtml)}</div>`
    : html`<p>${t('waste.importNoLabels')}</p>`}`;
}

/**
 * The sentence an assistant shows inside its own dialog (#1909): the app's
 * sentence for the case the server names by `reason` - a limit with its number,
 * a calendar that changed since the preview, a failed fetch by its class - and
 * the general one for everything else. Never the server's text.
 */
export function importErrorText(err: unknown) {
  return errorSentence(err, 'common.unknownError');
}

/**
 * The import commit failed only because a label was mapped to a type somebody
 * deleted in the meantime: the assistant stays, every decision stays, and the
 * chips are rebuilt from the fresh types. A row that loses its last type to
 * the deletion falls back to "create a new type" - the same default the
 * assistant gives a label it knows no type for - and its first chip gets the
 * focus.
 */
async function refreshImportTypeChoices(panel: HTMLElement) {
  await reloadAndRender({ warn: false });
  let first: HTMLElement | null = null;
  for (const row of panel.querySelectorAll<HTMLElement>('.waste-import-label-row')) {
    const { typeIds, createNew } = labelTypeSelection(row);
    const kept = typeIds.filter((id) => state.types.some((t2) => t2.id === id));
    const lostAll = typeIds.length > 0 && kept.length === 0;
    const group = row.querySelector('[data-role="label-types"]')!;
    const labelId = group.getAttribute('aria-labelledby')!;
    group.nextElementSibling?.remove();
    draw(group, labelTypeChipsHtml({ labelId, typeIds: kept, createNew: createNew || lostAll }), 'afterend');
    group.remove();
    syncLabelRow(row);
    if (kept.length < typeIds.length && !first) first = row.querySelector<HTMLElement>('[data-role="label-types"] .filter-chip');
  }
  if (window.lucide) window.lucide.createIcons({ el: panel });
  first?.focus();
}

export function openImportWizard(source: WasteSource | null = null) {
  const isReimport = !!source;
  // A URL source has no file to pick - the server re-fetches its own stored
  // URL (routes/waste/sources.js#icsTextForReimport), so step 1 skips the
  // file input entirely and step 2 is reached directly from a single fetch.
  const isUrlSource = isReimport && source.kind === 'url';
  let previewData: (ImportPreview & { icsText: string | null }) | null = null;

  const content = html`
    <div id="wiz-step1">
      ${isReimport ? '' : html`
      <div class="form-group">
        <label class="form-label" for="wiz-name">${t('waste.importNameLabel')}</label>
        <input type="text" class="form-input" id="wiz-name" maxlength="150" placeholder="${t('waste.importNamePlaceholder')}">
      </div>`}
      ${isUrlSource ? '' : html`
      <div class="form-group">
        <label class="form-label" for="wiz-file">${t('waste.importFileLabel')}</label>
        <input type="file" class="form-input" id="wiz-file" accept=".ics,text/calendar">
      </div>`}
    </div>
    <div id="wiz-step2" hidden></div>
    <div class="form-error" id="wiz-error" role="alert" hidden></div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <div></div>
      <div class="modal-panel__footer-group">
        <button class="btn btn--secondary" id="wiz-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="wiz-preview">${t('waste.importPreviewAction')}</button>
        <button class="btn btn--primary" id="wiz-commit" hidden>${t('waste.importCommitAction')}</button>
      </div>
    </div>`;

  openModal({
    title: isReimport ? t('waste.reimportModalTitle', { name: source.name }) : t('waste.importModalTitle'),
    mount: dialogBody(content),
    size: 'md',
    onSave(panel: HTMLElement) {
      const errorEl = panel.querySelector<HTMLElement>('#wiz-error')!;
      const showError = (msg: string) => { errorEl.textContent = msg; errorEl.hidden = false; };

      panel.querySelector('#wiz-cancel')!.addEventListener('click', () => closeModal());

      panel.addEventListener('click', (e) => { toggleLabelTypeChip(e, '.waste-import-label-row'); });

      panel.querySelector('#wiz-preview')!.addEventListener('click', async () => {
        errorEl.hidden = true;
        let icsText: string | null = null;
        if (!isUrlSource) {
          const file = panel.querySelector<HTMLInputElement>('#wiz-file')!.files?.[0];
          if (!file) { showError(t('waste.importNoFileError')); return; }
          // Die Grenze kennt die Seite vom Server (/version). Ohne diese Probe
          // scheitert eine deutlich zu grosse Datei schon am Rumpf der Anfrage
          // (413), bevor die Route ihren Grund nennen kann.
          if (file.size > maxUploadBytes()) { showError(t('waste.errorImportTooLarge', { limit_mb: maxUploadMb() })); return; }
          try { icsText = await file.text(); } catch { showError(t('waste.importReadError')); return; }
        }

        const modalContext = captureModalContext();
        try {
          const endpoint = isReimport ? `/waste/sources/${source.id}/reimport/preview` : '/waste/import/preview';
          const res = await api.post(endpoint, isUrlSource ? {} : { ics: icsText });
          if (res.data.unchanged) {
            closeModal({ force: true, context: modalContext });
            showToast(t('waste.sourceUnchangedToast'), 'default');
            return;
          }
          previewData = { ...res.data, icsText };
          const step2 = panel.querySelector<HTMLElement>('#wiz-step2')!;
          draw(step2, importPreviewStepHtml(previewData!));
          step2.hidden = false;
          panel.querySelectorAll<HTMLInputElement>('#wiz-step1 input').forEach((el) => { el.disabled = true; });
          panel.querySelector<HTMLElement>('#wiz-preview')!.hidden = true;
          panel.querySelector<HTMLElement>('#wiz-commit')!.hidden = false;
          if (window.lucide) window.lucide.createIcons({ el: step2 });
        } catch (err) {
          // Die Quelle selbst ist weg: der Assistent hat nichts mehr zu tun.
          if (isGone(err)) { reportError(err); return; }
          showError(importErrorText(err));
        }
      });

      panel.querySelector('#wiz-commit')!.addEventListener('click', async () => {
        if (!previewData) return;
        errorEl.hidden = true;

        const skipEventKeys = [...panel.querySelectorAll<HTMLInputElement>('[data-role="skip-event"]:checked')].map((cb) => cb.value);
        const unresolved = unresolvedBlockingDiagnostics(previewData.diagnostics, skipEventKeys);
        if (unresolved.length) { showError(t('waste.importUnresolvedBlockingError')); return; }

        const rows = [...panel.querySelectorAll<HTMLElement>('.waste-import-label-row')].map((row) => ({
          normalized_label: row.dataset.label!,
          ...labelTypeSelection(row),
          newTypeName: row.querySelector<HTMLSelectElement>('[data-role="label-new-type-name"]')!.value,
        }));
        const built = buildMappingDecisions(rows);
        if (built.error) { showError(t('waste.importNewTypeNameRequiredError')); return; }

        const body: Record<string, unknown> = {
          mappings: built.mappings,
          skip_event_keys: skipEventKeys, preview_digest: previewData.digest,
        };
        if (!isUrlSource) body.ics = previewData.icsText;
        if (isReimport) body.expected_version = previewData.expected_version;
        else body.name = panel.querySelector<HTMLInputElement>('#wiz-name')?.value.trim() || t('waste.importDefaultSourceName');

        const stopLoading = btnLoading(panel.querySelector<HTMLButtonElement>('#wiz-commit')!);
        const modalContext = captureModalContext();
        try {
          const endpoint = isReimport ? `/waste/sources/${source.id}/reimport/commit` : '/waste/import/commit';
          const res = await api.post(endpoint, body);
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          const { added, changed, removed } = res.data.diff;
          showToast(t('waste.importCommittedToast', { added, changed, removed }), 'success');
        } catch (err) {
          stopLoading();
          if (isSelectedTypeGone(err)) {
            showError(importErrorText(err));
            await refreshImportTypeChoices(panel);
            return;
          }
          if (isGone(err)) { reportError(err); return; }
          showError(importErrorText(err));
        }
      });
    },
  });
}
