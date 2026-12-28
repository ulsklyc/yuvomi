/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { selectModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { setBulkPill, clearBulkPill } from '/utils/bulk-pill.ts';
import { docState, state } from './state.ts';
import { readOnly, mayManage } from './access.ts';
import { stillShown } from './common.ts';
import { loadDocuments } from './data.ts';
import { deleteDocuments } from './document-actions.ts';
import { reportError } from './errors.ts';
import { renderAll } from './views/frame.ts';
import { renderDocuments, filteredDocuments } from './views/list.ts';
import { syncToolsMenu } from './views/tools-menu.ts';
import { showToast } from '/utils/toast-show.ts';

// --------------------------------------------------------
// Auswahl-Modus (opt-in Bulk) — folgt der Kontakte-Grammatik
// --------------------------------------------------------

export function enterSelectMode() {
  if (readOnly()) return;
  state.selectMode = true;
  state.selected.clear();
  syncToolsMenu();
  renderDocuments();
  updateSelectUI();
}

export function exitSelectMode() {
  if (!state.selectMode) return;
  state.selectMode = false;
  state.selected.clear();
  syncToolsMenu();
  // Der Fokus stand in der Pille, die gleich verschwindet: zurueck an den
  // Menue-Knopf, ueber den man hineingekommen ist - sonst faellt er auf <body>.
  const refocus = Boolean(document.activeElement?.closest?.('.list-bulkbar'));
  clearBulkPill();
  renderDocuments();
  if (refocus) docState._container!.querySelector<HTMLElement>('.documents-tools-btn')?.focus();
}

/**
 * Die Sammelaktionen der Auswahl - in der Pille der Shell (utils/bulk-pill.ts)
 * wie Aufgaben, Kontakte, Einkauf und Vorrat (Re-Critique 2026-09-27, R11 H4).
 * Vorher stand hier eine eigene Leiste ueber der Liste: vier `.btn`-Knoepfe
 * und ein gefuelltes rotes „Loeschen" auf einer getoenten Flaeche, die mobil
 * auf zwei Zeilen umbrach und die Liste nach unten schob.
 *
 * DIE PILLE IST EINZEILIG, also traegt sie drei Kapseln wie in den Aufgaben:
 * Verschieben, Loeschen und „Fertig" als sichtbaren Ausstieg. „Alle auswaehlen"
 * und Archivieren stehen waehrend der Auswahl im Werkzeugmenue (syncToolsMenu).
 * Loeschen fragt in der Pille und bleibt danach fuenf Sekunden rueckgaengig zu
 * machen (deleteDocuments). Die Rueckfrage sagt dazu, dass es keinen Papierkorb
 * gibt (`confirm.detail`) - der Satz stand in der alten Leiste und fiel beim
 * Umzug in die Pille zuerst weg.
 */
export function updateSelectUI() {
  syncToolsMenu();
  if (!state.selectMode || docState._container?.isConnected === false) { clearBulkPill(); return; }
  const n = state.selected.size;
  const actions = [];
  if (n > 0) {
    actions.push(
      {
        label: t('documents.moveAction'),
        onClick: () => moveSelected(),
      },
      {
        label: t('common.delete'),
        ariaLabel: t('documents.bulkDeleteConfirm', { count: n }),
        count: n,
        danger: true,
        confirm: { question: t('documents.bulkDeleteConfirm', { count: n }), detail: t('documents.bulkDeleteConfirmDetail') },
        onClick: () => deleteSelected(),
      },
    );
  }
  actions.push({ label: t('documents.selectDone'), onClick: () => exitSelectMode() });
  setBulkPill({ label: t('documents.selectCount', { count: n }), actions });
}

export function selectedDocuments() {
  return state.allDocuments.filter((doc) => state.selected.has(doc.id) && mayManage(doc));
}

export function toggleSelectAll() {
  const visible = filteredDocuments().filter(mayManage);
  const allOn = visible.length > 0 && visible.every((doc) => state.selected.has(doc.id));
  visible.forEach((doc) => (allOn ? state.selected.delete(doc.id) : state.selected.add(doc.id)));
  renderDocuments();
  updateSelectUI();
}

export async function archiveSelected() {
  const docs = selectedDocuments();
  if (!docs.length) return;
  // Die aktive Status-Ansicht bestimmt die Richtung: im Archiv wiederherstellen,
  // sonst archivieren. Kein gemischter Zustand möglich, da beides nie zugleich sichtbar ist.
  const archived = state.status === 'archived';
  exitSelectMode();
  const owner = /** @type {HTMLElement | null} */ (docState._container);
  try {
    await Promise.all(docs.map((doc) => api.patch(`/documents/${doc.id}/archive`, { archived: !archived })));
    showToast(
      archived
        ? t('documents.bulkRestoredToast', { count: docs.length })
        : t('documents.bulkArchivedToast', { count: docs.length }),
      'success',
    );
    await loadDocuments();
    if (!stillShown(owner)) return;
    renderAll();
  } catch (err) {
    reportError(err, { owner });
  }
}

export async function moveSelected() {
  const docs = selectedDocuments();
  if (!docs.length) return;
  const target = await selectModal(t('documents.moveToFolder'), [
    { value: '', label: t('documents.noFolder') },
    ...state.folders.map((folder) => ({ value: String(folder.id), label: folder.name })),
  ]);
  if (target === null) return;
  exitSelectMode();
  const owner = /** @type {HTMLElement | null} */ (docState._container);
  try {
    await Promise.all(docs.map((doc) => api.put(`/documents/${doc.id}`, {
      name: doc.name,
      description: doc.description || null,
      category: doc.category,
      // Als Zahl (#2810): der Wert des Auswahl-Modals ist Text.
      folder_id: target ? Number(target) : null,
      visibility: doc.visibility,
      status: doc.status,
      allowed_member_ids: doc.allowed_member_ids || [],
    })));
    showToast(t('documents.bulkMovedToast', { count: docs.length }), 'success');
    await loadDocuments();
    if (!stillShown(owner)) return;
    renderAll();
    refocusAfterRender();
  } catch (err) {
    reportError(err, { owner });
  }
}

/** Die Rueckfrage stellt die Pille (updateSelectUI); hier nur noch die Tat. */
function deleteSelected() {
  const docs = selectedDocuments();
  if (!docs.length) return;
  exitSelectMode();
  deleteDocuments(docs);
}
