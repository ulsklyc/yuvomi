/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { showToast } from '/utils/toast-show.ts';
import {
  openModal as openSharedModal,
  closeModal,
  captureModalContext,
} from '/components/modal/index.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { docState, state, persistExpandedFolders } from '../state.ts';
import { readOnly } from '../access.ts';
import { stillShown, errorText, isSelectedFolderGone } from '../common.ts';
import { loadFolders, loadDocuments } from '../data.ts';
import { offerCurrentFolders } from '../errors.ts';
import { applyFilters } from '../filters.ts';
import { visibleAllFolderRows, folderOptionLabel } from '../views/facets.ts';
import { renderAll } from '../views/frame.ts';

/**
 * Neuer Ordner, auf Wunsch unter einem bestimmten.
 *
 * `parentId` kommt aus dem Menue "Unterordner anlegen"; ohne Angabe steht die
 * Auswahl auf dem gerade geoeffneten Ordner. DAS IST DER HAEUFIGE FALL und
 * nicht die Wurzel: wer in "Wohnung" steht und einen Ordner anlegt, meint fast
 * immer einen darin. Die Auswahl bleibt sichtbar, damit die Voreinstellung
 * eine Ansage ist und keine Ueberraschung.
 */
export function openFolderModal({ parentId = null }: { parentId?: number | null } = {}) {
  if (readOnly()) return;
  const preselected = parentId ?? (Number.isInteger(Number(state.folderId)) && Number(state.folderId) > 0
    ? Number(state.folderId)
    : null);
  const options = visibleAllFolderRows()
    .map((row) => html`<option value="${row.folder.id}" ?selected=${row.folder.id === preselected}>${folderOptionLabel(row)}</option>`);

  openSharedModal({
    title: t('documents.newFolderTitle'),
    size: 'sm',
    mount(body: HTMLElement) {
      draw(body, html`
      <form id="document-folder-form" class="document-form" novalidate>
        <div class="form-group">
          <label class="label" for="document-folder-name">${t('documents.folderNameLabel')}${foreign(REQUIRED_MARK)}</label>
          <input class="input" id="document-folder-name" required maxlength="200" autocomplete="off">
        </div>
        <div class="form-group">
          <label class="label" for="document-folder-parent">${t('documents.folderParentLabel')}</label>
          <select class="input" id="document-folder-parent">
            <option value="" ?selected=${preselected === null}>${t('documents.folderRootLevel')}</option>
            ${options}
          </select>
        </div>
        <div id="document-folder-error" class="form-error" role="alert" hidden></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.add')}</button>
        </div>
      </form>
    `);
    },
    onSave(panel) {
      panel.querySelector('#document-folder-form')?.addEventListener('submit', async (event: Event) => {
        event.preventDefault();
        // KEINE BROWSER-BLASEN (Critique R21): `novalidate`, die Regeln des Markups melden sich am Feld (constraintErrors, components/form-feedback.ts).
        if (reportFieldErrors(constraintErrors(event.currentTarget as HTMLFormElement | null))) return;
        const error = panel.querySelector('#document-folder-error');
        const input = panel.querySelector('#document-folder-name');
        const parentSelect = panel.querySelector('#document-folder-parent');
        const parent = parentSelect.value ? Number(parentSelect.value) : null;
        error.hidden = true;
        const owner = docState._container;
        // Der Dialog dieser Handlung, vor der Anfrage gemerkt (#1997).
        const modalContext = captureModalContext();
        try {
          const res = await api.post('/documents/folders', { name: input.value.trim(), parent_id: parent });
          // Der Elternteil wird aufgeklappt - ein neuer Ordner, den man nicht
          // sieht, sieht aus wie einer, der nicht angelegt wurde.
          if (parent !== null) {
            state.expanded.add(parent);
            persistExpandedFolders();
          }
          showToast(t('documents.folderCreatedToast'), 'success');
          // Den neuen Ordner waehlt nur die Seite, die ihn angelegt hat: nach
          // "verlassen und zurueck" gehoert die Auswahl der neuen Seite (#2005).
          if (stillShown(owner)) state.folderId = String(res.data?.id || '');
          await reloadAfterSave(() => loadFolders());
          await reloadAfterSave(() => loadDocuments());
          // Nur diesen Dialog, nie einen inzwischen geoeffneten anderen (#1997).
          closeModal({ force: true, context: modalContext });
          if (!stillShown(owner)) return;
          applyFilters();
          renderAll();
        } catch (err) {
          error.textContent = errorText(err);
          error.hidden = false;
          if (isSelectedFolderGone(err)) {
            // Dieselbe Reihenfolge wie beim Oeffnen: der Baum, eingerueckt.
            await offerCurrentFolders(parentSelect, 'documents.folderRootLevel',
              (goneId) => html`${visibleAllFolderRows().filter((row) => String(row.folder.id) !== goneId)
                .map((row) => html`<option value="${row.folder.id}">${folderOptionLabel(row)}</option>`)}`, owner);
          }
        }
      });
    },
  });
}
