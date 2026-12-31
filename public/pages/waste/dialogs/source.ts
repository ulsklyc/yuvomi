/**
 * The source dialog: name, mappings, mapping profile export and import, manual refresh.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { dateText, dateRangeText } from '/utils/date-format.ts';
import { openModal, closeModal, captureModalContext, beginModalOpen, confirmOverModal } from '/components/modal/index.ts';
import { btnLoading } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { deleteOrAlreadyGone, isSelectedTypeGone, reportError } from '../data.ts';
import { fetchFailureSentence, lastFailureSentence, sourceHealthBadgeInfo } from '../views/sources.ts';
import { reloadAndRender } from '../page-mode.ts';
import { labelTypeChipsHtml, labelTypeSelection, toggleLabelTypeChip } from '../dialogs/label-types.ts';
import { openImportWizard } from '../dialogs/import-wizard.ts';
import type { MappingProfileEntry, SourceMapping, WasteSource } from '../types.ts';
import { dialogBody } from '../common.ts';

export function sourceMappingRowHtml(mapping: SourceMapping): Markup {
  const labelId = `wsrc-mapping-${mapping.id}`;
  return html`
    <div class="waste-source-mapping-row" data-mapping-id="${mapping.id}">
      <span class="waste-source-mapping-row__label" id="${labelId}">${mapping.original_label}</span>
      ${labelTypeChipsHtml({ labelId, typeIds: mapping.type_ids ?? [] })}
    </div>`;
}

/** Pure: whether a row's chosen types differ from the mapping as the server has it. */
export function mappingTypesChanged(mapping: SourceMapping, typeIds: number[]) {
  const before = [...(mapping.type_ids ?? [])].sort((a, b) => a - b);
  const after = [...typeIds].sort((a, b) => a - b);
  return before.length !== after.length || before.some((id, i) => id !== after[i]);
}

// -------------------------------------------------------------------------
// Mapping profile export/import (#1063 Phase 10)
// -------------------------------------------------------------------------

/** Downloads this source's resolved mappings as a portable {pattern, type_name} JSON file - no municipal/provider catalog ships with the app, so the only thing to export is a household's OWN prior decisions. */
export async function exportMappingProfileFile(source: WasteSource) {
  try {
    const res = await api.get(`/waste/sources/${source.id}/mapping-profile/export`);
    const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `waste-mapping-profile-${source.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'source'}.json`;
    link.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    reportError(err);
  }
}

const MAPPING_PROFILE_STATUS_LABEL_KEYS = {
  applicable: 'waste.mappingProfileStatusApplicable',
  unchanged: 'waste.mappingProfileStatusUnchanged',
  unmatched_pattern: 'waste.mappingProfileStatusUnmatchedPattern',
  unmatched_type: 'waste.mappingProfileStatusUnmatchedType',
  ambiguous_type: 'waste.mappingProfileStatusAmbiguousType',
};

function mappingProfileEntryRowHtml(entry: MappingProfileEntry): Markup {
  return html`
    <div class="waste-mapping-profile-row waste-mapping-profile-row--${entry.status}">
      <span class="waste-mapping-profile-row__pattern">${entry.original_label ?? entry.pattern}</span>
      <i data-lucide="arrow-right" class="icon-sm" aria-hidden="true"></i>
      <span class="waste-mapping-profile-row__type">${entry.type_name}</span>
      <span class="waste-badge waste-badge--${entry.status}">${t(MAPPING_PROFILE_STATUS_LABEL_KEYS[entry.status as keyof typeof MAPPING_PROFILE_STATUS_LABEL_KEYS] ?? entry.status)}</span>
    </div>`;
}

/**
 * File picker -> stateless preview -> reviewed commit, mirroring the ICS
 * import wizard's own preview/commit shape (openImportWizard) but much
 * smaller: no per-label decisions to make here, only a read-only preview of
 * what a resolved profile entry WOULD do, since previewMappingProfileImport
 * already resolves everything it can (server/services/waste-store.js).
 */
export function openMappingProfileImportModal(source: WasteSource) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    // Kommt die Vorschau erst, nachdem der Nutzer einen anderen Dialog
    // geoeffnet oder die Seite verlassen hat, geht sie nicht mehr auf (#1997).
    const wish = beginModalOpen();
    let profile;
    try {
      profile = JSON.parse(await file.text());
    } catch {
      showToast(t('waste.mappingProfileInvalidFile'), 'danger');
      return;
    }

    let preview;
    try {
      preview = (await api.post(`/waste/sources/${source.id}/mapping-profile/import/preview`, { profile })).data;
    } catch (err) {
      reportError(err);
      return;
    }
    if (wish.aborted) return;

    const content = html`
      <p>${t('waste.mappingProfileApplicableCount', { count: preview.applicable_count })}</p>
      <div id="wmp-entries">${preview.entries.map(mappingProfileEntryRowHtml)}</div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <div></div>
        <div class="modal-panel__footer-group">
          <button class="btn btn--secondary" id="wmp-cancel">${t('common.cancel')}</button>
          <button class="btn btn--primary" id="wmp-apply" ?disabled=${!(preview.applicable_count)}>${t('waste.mappingProfileApplyAction')}</button>
        </div>
      </div>`;

    openModal({
      title: t('waste.mappingProfileImportModalTitle'),
      mount: dialogBody(content),
      size: 'md',
      onSave(panel: HTMLElement) {
        if (window.lucide) window.lucide.createIcons({ el: panel });
        panel.querySelector('#wmp-cancel')!.addEventListener('click', () => closeModal());
        panel.querySelector('#wmp-apply')?.addEventListener('click', async () => {
          const btn = panel.querySelector<HTMLButtonElement>('#wmp-apply')!;
          const stopLoading = btnLoading(btn);
          const modalContext = captureModalContext();
          try {
            await api.post(`/waste/sources/${source.id}/mapping-profile/import/commit`, {
              profile, profile_digest: preview.profile_digest,
            });
            closeModal({ force: true, context: modalContext });
            await reloadAfterSave(() => loadSourceAndOpen(source.id));
            refocusAfterRender();
            showToast(t('waste.mappingProfileAppliedToast'), 'success');
          } catch (err) {
            stopLoading();
            reportError(err);
          }
        });
      },
    });
  });
  input.click();
}

export function openSourceModal(source: WasteSource) {
  const badge = sourceHealthBadgeInfo(source);
  const isUrl = source.kind === 'url';
  // reimportAction re-opens the file-picker wizard - meaningless for a URL
  // source. needs_mapping there means "review", otherwise "refresh now"
  // (both drive the same manual-refresh path as the source row's own action).
  const primaryActionKey = isUrl
    ? (source.needs_mapping ? 'waste.reviewMappingAction' : 'waste.refreshNowAction')
    : 'waste.reimportAction';
  const content = html`
    <div class="form-group">
      <label class="form-label" for="wsrc-name">${t('waste.sourceNameLabel')}</label>
      <input type="text" class="form-input" id="wsrc-name" maxlength="150" ${fieldDefault(source.name)}>
    </div>
    <div class="waste-source-detail__meta">
      ${isUrl && source.url ? html`<p>${t('waste.sourceUrlLabel')}: ${source.url}</p>` : ''}
      ${source.coverage_start ? html`<p>${t('waste.sourceCoverageLabel')}: ${dateRangeText(source.coverage_start, source.coverage_end)}</p>` : ''}
      ${source.last_success_at ? html`<p>${t('waste.sourceLastImportedLabel')}: ${dateText(source.last_success_at)}</p>` : ''}
      ${source.last_error ? html`<p class="waste-source-detail__error">${lastFailureSentence(source)}</p>` : ''}
      ${badge ? html`<span class="waste-badge waste-badge--${badge.code}">${t(badge.labelKey)}</span>` : ''}
    </div>
    <h3 class="waste-section-title u-section-title u-compact">
      ${t('waste.sourceMappingsTitle')}
      <span class="waste-section-title__actions">
        <button type="button" class="btn btn--secondary btn--sm" id="wsrc-mapping-profile-export">${t('waste.mappingProfileExportAction')}</button>
        <button type="button" class="btn btn--secondary btn--sm" id="wsrc-mapping-profile-import">${t('waste.mappingProfileImportAction')}</button>
      </span>
    </h3>
    <div id="wsrc-mappings">${source.mappings.map(sourceMappingRowHtml)}</div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button type="button" class="btn btn--danger-outline" id="wsrc-delete"><i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}</button>
      <div class="modal-panel__footer-group">
        <button type="button" class="btn btn--secondary" id="wsrc-reimport">${t(primaryActionKey)}</button>
        <button type="button" class="btn btn--secondary" id="wsrc-cancel">${t('common.cancel')}</button>
        <button type="button" class="btn btn--primary" id="wsrc-save">${t('common.save')}</button>
      </div>
    </div>`;

  openModal({
    title: source.name,
    mount: dialogBody(content),
    size: 'md',
    onSave(panel: HTMLElement) {
      panel.querySelector('#wsrc-cancel')!.addEventListener('click', () => closeModal());
      panel.addEventListener('click', (e) => { toggleLabelTypeChip(e, '.waste-source-mapping-row'); });

      panel.querySelector('#wsrc-mapping-profile-export')!.addEventListener('click', () => exportMappingProfileFile(source));
      panel.querySelector('#wsrc-mapping-profile-import')!.addEventListener('click', () => openMappingProfileImportModal(source));

      panel.querySelector('#wsrc-reimport')!.addEventListener('click', () => {
        closeModal({ force: true });
        if (isUrl && !source.needs_mapping) triggerManualRefresh(source.id);
        else openImportWizard(source);
      });

      panel.querySelector('#wsrc-delete')!.addEventListener('click', async () => {
        const modalContext = captureModalContext();
        const ok = await confirmOverModal(t('waste.sourceDeleteConfirm'), { danger: true, confirmLabel: t('common.delete'), detail: t('waste.sourceDeleteConfirmDetail') });
        if (!ok) return;
        try {
          await deleteOrAlreadyGone(`/waste/sources/${source.id}`, 'waste_source_not_found');
          closeModal({ force: true, context: modalContext });
          await reloadAndRender();
          refocusAfterRender();
          showToast(t('waste.sourceDeletedToast'), 'success');
        } catch (err) {
          reportError(err);
        }
      });

      panel.querySelector('#wsrc-save')!.addEventListener('click', async () => {
        const name = panel.querySelector<HTMLInputElement>('#wsrc-name')!.value.trim();
        let failedMappingId = null;
        const modalContext = captureModalContext();
        try {
          if (name && name !== source.name) await api.put(`/waste/sources/${source.id}`, { name });
          for (const row of panel.querySelectorAll<HTMLElement>('.waste-source-mapping-row')) {
            const mappingId = Number(row.dataset.mappingId);
            failedMappingId = mappingId;
            const mapping = source.mappings.find((m) => m.id === mappingId)!;
            const { typeIds } = labelTypeSelection(row);
            if (!mappingTypesChanged(mapping, typeIds)) continue;
            await api.put(`/waste/sources/${source.id}/mappings/${mappingId}`, typeIds.length ? { type_ids: typeIds } : { ignored: true });
          }
          closeModal({ force: true, context: modalContext });
          await reloadAfterSave(() => reloadAndRender());
          refocusAfterRender();
          showToast(t('waste.sourceSavedToast'), 'success');
        } catch (err) {
          if (failedMappingId !== null && await keepSourceDialogForMissingType(err, panel, source, failedMappingId)) return;
          reportError(err);
        }
      });
    },
  });
}

/**
 * Wie `keepDialogForMissingType`, fuer die Zuordnungen einer Quelle: eine Zeile
 * zeigt auf eine Abfallart, die inzwischen geloescht wurde. Der Dialog bleibt,
 * der Name im Feld bleibt. Die Zeilen werden aus der frisch gelesenen Quelle neu
 * gebaut - was vor der gescheiterten Zeile schon gespeichert wurde, steht damit
 * als gespeichert da, und die gescheiterte zeigt wieder ihren Stand am Server
 * statt still auf "nicht uebernommen" zu fallen. Die Gruppe ihrer Abfallarten
 * ist als ungueltig markiert, der Fokus steht auf ihrem ersten Chip.
 *
 * @returns {Promise<boolean>} true: behandelt
 */
async function keepSourceDialogForMissingType(err: unknown, panel: HTMLElement, source: WasteSource, mappingId: number) {
  if (!isSelectedTypeGone(err)) return false;
  showToast(errorSentence(err), 'danger');
  await reloadAndRender({ warn: false });
  let fresh;
  try {
    fresh = (await api.get(`/waste/sources/${source.id}`)).data;
  } catch (reloadErr) {
    // Auch die Quelle ist weg (oder nicht lesbar): dann der gewohnte Weg.
    reportError(reloadErr);
    return true;
  }
  // Der Dialog vergleicht beim naechsten Speichern gegen diesen Stand.
  source.name = fresh.name;
  source.mappings = fresh.mappings;
  const host = panel.querySelector<HTMLElement>('#wsrc-mappings')!;
  draw(host, html`${fresh.mappings.map(sourceMappingRowHtml)}`);
  host.querySelector(`[data-mapping-id="${mappingId}"] [data-role="label-types"]`)?.setAttribute('aria-invalid', 'true');
  host.querySelector<HTMLElement>(`[data-mapping-id="${mappingId}"] [data-role="label-types"] .filter-chip`)?.focus();
  return true;
}

export async function loadSourceAndOpen(id: number) {
  try {
    const res = await api.get(`/waste/sources/${id}`);
    openSourceModal(res.data);
  } catch (err) {
    reportError(err);
  }
}

/**
 * Triggers a manual, on-demand refresh of a URL source (row action and the
 * source-modal's own primary button both call this). One request, then a
 * toast matching whichever of the four outcomes server/services/waste-url-
 * source.js#refreshUrlSource produced - reusing the existing import-commit
 * toast copy for `committed` rather than adding a parallel one.
 */
export async function triggerManualRefresh(id: number) {
  try {
    const res = await api.post(`/waste/sources/${id}/refresh`, {});
    await reloadAfterSave(() => reloadAndRender());
    if (res.data.outcome === 'committed') {
      const { added, changed, removed } = res.data.diff;
      showToast(t('waste.importCommittedToast', { added, changed, removed }), 'success');
    } else if (res.data.outcome === 'needs_mapping') {
      showToast(t('waste.sourceNeedsMappingToast'), 'default');
    } else if (res.data.outcome === 'error') {
      showToast(fetchFailureSentence(res.data), 'danger');
    } else {
      showToast(t('waste.sourceUnchangedToast'), 'default');
    }
  } catch (err) {
    reportError(err);
  }
}
