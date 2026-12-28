/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { showToast } from '/utils/toast-show.ts';
import {
  openModal as openSharedModal,
  closeModal,
  selectModal,
  promptModal,
  confirmModal,
  beginModalOpen,
} from '/components/modal/index.ts';
import { refocusAfterRender, renderKeepingFocus } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { handleFolderDeleteFailure, scheduleFolderDeleteWithUndo } from '/utils/document-folder-delete.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { docState, state, persistExpandedFolders } from './state.ts';
import { readOnly } from './access.ts';
import { stillShown } from './common.ts';
import { openContextMenu } from './context-menu.ts';
import { loadFolders, loadDocuments } from './data.ts';
import { openFolderModal } from './dialogs/folder.ts';
import { reportError } from './errors.ts';
import { folderSubtree, applyFilters } from './filters.ts';
import { visibleAllFolderRows, folderOptionLabel } from './views/facets.ts';
import { renderAll } from './views/frame.ts';
import type { DocumentFolder } from './types.ts';

/** How a folder with documents goes (the folder-delete choice dialog). */
type FolderDeleteChoice = 'unfile' | 'delete';

/** GET /documents/folders/:id/delete-impact (server/routes/documents/folders.ts). */
interface FolderDeleteImpact {
  id: number;
  removed_folders: number;
  documents: number;
  can_delete_documents: boolean;
  linked_records?: Record<string, number | null>;
  snapshot: string;
}

/** A document the folder deletion could not remove. */
interface FolderDeleteFailure {
  id: number;
  name: string;
  failure_stage: 'storage' | 'database' | 'concurrency' | string;
  storage_code?: string;
  error_code?: string;
}

/** DELETE /documents/folders/:id (200, or 207 when the folder stays). */
interface FolderDeleteResult {
  id: number;
  removed_folders: number;
  unfiled_documents?: number;
  deleted_documents: number;
  failed_documents?: FolderDeleteFailure[];
  contents_changed?: boolean;
  folder_deleted: boolean;
}

export function openFolderMenu(folder: DocumentFolder, anchorBtn: HTMLElement) {
  // Alle vier Eintraege schreiben (Unterordner, Umbenennen, Verschieben,
  // Loeschen) - bei `read` gibt es das Menue nicht.
  if (readOnly()) return;
  openContextMenu(anchorBtn, html`
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="subfolder">
      <i data-lucide="folder-plus" aria-hidden="true"></i><span>${t('documents.newSubfolder')}</span>
    </button>
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="rename">
      <i data-lucide="pencil" aria-hidden="true"></i><span>${t('documents.renameFolder')}</span>
    </button>
    <button class="documents-context-menu__item" type="button" role="menuitem" data-menu-action="move">
      <i data-lucide="folder-input" aria-hidden="true"></i><span>${t('documents.moveFolder')}</span>
    </button>
    <div class="popover-menu__separator" role="separator"></div>
    <button class="documents-context-menu__item documents-context-menu__item--danger" type="button" role="menuitem" data-menu-action="delete">
      <i data-lucide="trash-2" aria-hidden="true"></i><span>${t('documents.deleteFolder')}</span>
    </button>
  `, async (action: string) => {
    if (action === 'subfolder') openFolderModal({ parentId: folder.id });
    else if (action === 'rename') await renameFolder(folder);
    else if (action === 'move') await moveFolder(folder);
    else if (action === 'delete') await deleteFolder(folder);
  });
}

/**
 * Ein Ordner zieht um.
 *
 * DIE AUSWAHL ZEIGT NICHT ALLE ORDNER, sondern nur die moeglichen: der Ordner
 * selbst und sein ganzer Teilbaum fehlen, weil ein Ordner nicht in sich selbst
 * ziehen kann. Der Server weist das ohnehin ab - eine Auswahl, die eine Absage
 * anbietet, ist trotzdem eine schlechte Auswahl.
 */
export async function moveFolder(folder: DocumentFolder) {
  if (readOnly()) return;
  const forbidden = folderSubtree(folder.id);
  const options = [
    { value: '', label: t('documents.folderRootLevel') },
    ...visibleAllFolderRows()
      .filter((row) => !forbidden.has(row.folder.id))
      .map((row) => ({ value: String(row.folder.id), label: folderOptionLabel(row) })),
  ];

  const chosen = await selectModal(t('documents.moveFolderTo', { name: folder.name }), options);
  if (chosen === null) return;
  const owner = /** @type {HTMLElement | null} */ (docState._container);
  try {
    await api.put(`/documents/folders/${folder.id}`, { parent_id: chosen === '' ? null : Number(chosen) });
    showToast(t('documents.folderMovedToast'), 'success');
    // Der neue Elternteil wird aufgeklappt, sonst verschwindet der Ordner
    // scheinbar - er sitzt dann in einem zugeklappten Zweig.
    if (chosen !== '') state.expanded.add(Number(chosen));
    persistExpandedFolders();
    await reloadAfterSave(() => Promise.all([loadFolders(), loadDocuments()]));
    if (!stillShown(owner)) return;
    renderAll();
    refocusAfterRender();
  } catch (err) {
    reportError(err, { owner });
  }
}

export async function renameFolder(folder: DocumentFolder) {
  if (readOnly()) return;
  const newName = await promptModal(t('documents.renameFolder'), folder.name);
  if (!newName || newName === folder.name) return;
  const owner = /** @type {HTMLElement | null} */ (docState._container);
  try {
    await api.put(`/documents/folders/${folder.id}`, { name: newName });
    showToast(t('documents.folderRenamedToast'), 'success');
    // Dokumente mitladen: `folder_name` steckt im Server-Join und stünde sonst
    // auf den Karten weiter mit dem alten Namen.
    await reloadAfterSave(() => Promise.all([loadFolders(), loadDocuments()]));
    if (!stillShown(owner)) return;
    renderAll();
    refocusAfterRender();
  } catch (err) {
    reportError(err, { owner });
  }
}

function folderDeleteChoice(folder: DocumentFolder, impact: FolderDeleteImpact): Promise<FolderDeleteChoice | null> {
  const descendants = Math.max(0, Number(impact.removed_folders) - 1);
  const documents = Math.max(0, Number(impact.documents));
  const linkedRecordLabels = [
    ['calendar', t('nav.calendar')],
    ['housekeeping', t('nav.housekeeping')],
    ['split_expenses', t('splitExpenses.title')],
    ['tasks', t('nav.tasks')],
    ['budget', t('nav.budget')],
    ['inventory', t('nav.inventory')],
  ];
  const linkedRecords = linkedRecordLabels
    .map(([key, label]) => ({ label, count: Math.max(0, Number(impact.linked_records?.[key] || 0)) }))
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${label}: ${count}`)
    .join(' · ');
  return new Promise((resolve) => {
    let resolved = false;
    const finish = (value: FolderDeleteChoice | null) => {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    };

    openSharedModal({
      title: t('documents.deleteFolderConfirm', { name: folder.name }),
      size: 'sm',
      mount(body: HTMLElement) {
        draw(body, html`
        <p class="modal-confirm__detail">${t('documents.deleteFolderImpact', {
          documents,
          folders: descendants,
        })}</p>
        ${linkedRecords ? html`
          <p class="modal-confirm__detail">
            ${t('documents.deleteFolderLinkedRecords')}<br>${linkedRecords}
          </p>` : nothing}
        ${impact.can_delete_documents ? nothing : html`
          <p class="modal-confirm__detail" id="documents-folder-delete-unavailable">
            ${t('documents.deleteFolderDocumentsUnavailable')}
          </p>`}
        <div class="modal-actions modal-actions--stack">
          <button type="button" class="btn btn--primary" id="documents-folder-delete-unfile">
            ${t('documents.deleteFolderKeepDocuments', { count: documents })}
          </button>
          <button type="button" class="btn btn--danger" id="documents-folder-delete-documents"
                  ?disabled=${!impact.can_delete_documents}
                  aria-describedby=${impact.can_delete_documents ? nothing : 'documents-folder-delete-unavailable'}>
            ${t('documents.deleteFolderWithDocuments', { count: documents })}
          </button>
          <button type="button" class="btn btn--secondary" id="documents-folder-delete-cancel">${t('common.cancel')}</button>
        </div>`);
      },
      onClose: () => finish(null),
      onSave(panel) {
        panel.querySelector('#documents-folder-delete-unfile')?.addEventListener('click', () => finish('unfile'));
        panel.querySelector('#documents-folder-delete-documents')?.addEventListener('click', () => finish('delete'));
        panel.querySelector('#documents-folder-delete-cancel')?.addEventListener('click', () => finish(null));
      },
    });
  });
}

export async function deleteFolder(folder: DocumentFolder) {
  if (readOnly()) return;
  const owner = docState._container;
  // Die Frage entsteht erst aus der Vorschau (#2134): wer inzwischen einen
  // Dialog geoeffnet oder die Seite verlassen hat, bekommt sie nicht daruebergelegt.
  const wish = beginModalOpen();
  let impact: FolderDeleteImpact;
  try {
    const response = await api.get(`/documents/folders/${folder.id}/delete-impact`);
    impact = response.data;
  } catch (err) {
    reportError(err, { owner });
    return;
  }
  if (wish.aborted) return;

  let choice: FolderDeleteChoice | null;
  if (impact.documents > 0 || !impact.can_delete_documents) {
    choice = await folderDeleteChoice(folder, impact);
  } else {
    const descendants = Math.max(0, Number(impact.removed_folders) - 1);
    const confirmed = await confirmModal(
      t('documents.deleteFolderConfirm', { name: folder.name }),
      {
        danger: true,
        confirmLabel: t('documents.deleteFolder'),
        detail: t('documents.deleteFolderImpact', { folders: descendants, documents: 0 }),
      },
    );
    choice = confirmed ? 'unfile' : null;
  }
  if (!choice) return;

  const selectedSubtree = folderSubtree(folder.id);
  if (choice === 'delete') {
    scheduleFolderDeleteWithUndo({
      state,
      folderIds: selectedSubtree,
      message: t('documents.folderDeletedWithDocumentsToast', { count: impact.documents }),
      schedule: scheduleUndoableDelete,
      requestDelete: ({ keepalive }: { keepalive: boolean }) => (
        commitFolderDeletion(folder, impact, choice, { keepalive })
      ),
      isViewActive: () => stillShown(owner),
      applyResult: (result: FolderDeleteResult) => (
        applyFolderDeleteResult(result, choice, selectedSubtree, { owner, showSuccess: false })
      ),
      handleError: (err: unknown) => handleFolderDeleteError(err, folder, { delayed: true, owner }),
      // The server deletion has already succeeded at this point. A failed
      // refresh must not restore records that no longer exist server-side.
      handleApplyError: (err: unknown) => {
        reportError(err, { owner });
      },
      render: () => {
        persistExpandedFolders();
        applyFilters();
        renderAll();
      },
    });
    return;
  }

  try {
    const result = await commitFolderDeletion(folder, impact, choice);
    if (await applyFolderDeleteResult(result, choice, selectedSubtree, { owner })) refocusAfterRender();
  } catch (err) {
    await handleFolderDeleteError(err, folder, { owner });
  }
}

async function commitFolderDeletion(folder: DocumentFolder, impact: FolderDeleteImpact, choice: FolderDeleteChoice, { keepalive = false }: { keepalive?: boolean } = {}): Promise<FolderDeleteResult> {
  const expectedSnapshot = choice === 'delete'
    ? `&expected_snapshot=${encodeURIComponent(impact.snapshot)}`
    : '';
  const response = await api.delete(
    `/documents/folders/${folder.id}?documents=${choice}`
    + `&expected_documents=${impact.documents}&expected_folders=${impact.removed_folders}`
    + expectedSnapshot,
    { keepalive },
  );
  return response.data;
}

async function applyFolderDeleteResult(
  result: FolderDeleteResult,
  choice: FolderDeleteChoice,
  selectedSubtree: Set<number>,
  { owner = null, showSuccess = true }: { owner?: HTMLElement | null; showSuccess?: boolean } = {},
): Promise<boolean> {
  const hasNonConcurrencyFailure = result.failed_documents
    ?.some((failure) => failure.failure_stage !== 'concurrency');
  if (result.folder_deleted === false && result.contents_changed && hasNonConcurrencyFailure) {
    showToast(t('documents.folderDeleteContentsChangedWithFailuresToast'), 'warning');
  } else if (result.folder_deleted === false && result.contents_changed) {
    showToast(t('documents.folderDeleteContentsChangedToast', {
      deleted: result.deleted_documents,
    }), 'warning');
  } else if (result.folder_deleted === false) {
    showToast(t('documents.folderDeletePartialToast', {
      deleted: result.deleted_documents,
      failed: result.failed_documents?.length || 0,
    }), 'warning');
  } else if (showSuccess && choice === 'delete') {
    showToast(t('documents.folderDeletedWithDocumentsToast', { count: result.deleted_documents }), 'default');
  } else if (showSuccess) {
    showToast(t('documents.folderDeletedToast'), 'default');
  }
  if (result.folder_deleted !== false && selectedSubtree.has(Number(state.folderId))) state.folderId = '';
  const applied = await Promise.all([loadFolders(), loadDocuments()]);
  if (stillShown(owner)) {
    renderAll();
    return true;
  }
  // VERLASSEN UND ZURUECK (#2005). Der Stand ist modulweit: ohne den Ordner
  // ist er jetzt auch der der neu betretenen Seite, und die soll den
  // geloeschten Ordner nicht weiter zeigen. Gezeichnet wird nur,
  //  - wenn beide Antworten angenommen wurden - hat die neue Seite inzwischen
  //    selbst neuer geladen (Status-Reiter), zeichnet sie das selbst;
  //  - wenn ihr erster Aufbau fertig ist - vorher zeichnet der aus demselben Stand;
  //  - mit ihrem Fokus: die Zeile, der Chip, auf dem sie steht, bleibt es.
  // Die Rueckgabe sagt dem Aufrufer, dass der Fokus nicht ihm gehoert.
  if (applied.every(Boolean) && docState._built === docState._container && stillShown(docState._container)) {
    renderKeepingFocus(() => renderAll());
  }
  return false;
}

type FolderDeleteErrorOptions = { delayed?: boolean; owner?: HTMLElement | null };

async function handleFolderDeleteError(err: unknown, folder: DocumentFolder, { delayed = false, owner = null }: FolderDeleteErrorOptions = {}) {
  await handleFolderDeleteFailure({
    err,
    delayed,
    translate: t,
    showToast,
    refreshImpact: () => deleteFolder(folder),
    reportOther: (error: unknown) => reportError(error, { owner }),
  });
}
