/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { docState, state } from './state.ts';
import { readOnly, mayManage } from './access.ts';
import { loadMembers, loadMetaOptions, loadDocuments } from './data.ts';
import { linkDmsDocument } from './dialogs/dms-link.ts';
import { memberOptions, documentVisibilityFieldMarkup } from './dialogs/document-fields.ts';
import { saveDocument } from './dialogs/document-save.ts';
import { openDocumentModal } from './dialogs/document.ts';
import { folderUploadFailureText } from './dialogs/folder-upload.ts';
import { openFolderModal } from './dialogs/folder.ts';
import { openDocumentViewer, viewerDetailsMarkup } from './dialogs/viewer.ts';
import {
  toggleDocumentSelection,
  READ_SAFE_ACTIONS,
  runDocumentAction,
  deleteDocuments,
  openDocumentMenu,
} from './document-actions.ts';
import { openFolderMenu, renameFolder, moveFolder, deleteFolder } from './folder-actions.ts';
import { enterSelectMode, toggleSelectAll, archiveSelected, moveSelected, selectedDocuments } from './select-mode.ts';
import { renderSelectBox, renderActions, renderGridCard, renderListItem } from './views/card.ts';
import { categoryCounts, folderCounts, presentCategories } from './views/facets.ts';
import { emptyStateFor } from './views/list.ts';
import { documentsToolsMenuMarkup } from './views/tools-menu.ts';

export const __test = {
  memberOptions, loadMembers, documentVisibilityFieldMarkup, openDocumentViewer,
  // R8 H14: der Auswahlkreis als Programm (Markup und Tipp).
  state, renderSelectBox, toggleDocumentSelection,
  categoryCounts, folderCounts, presentCategories,
  setContainerForTest(container: HTMLElement | null, { built = false }: { built?: boolean } = {}) {
    docState._container = container;
    if (built) docState._built = container;
  },
  loadMetaOptions, loadDocuments,
  // #1265: Nur-lesen und Besitzregel. Die Suite faehrt Markup und Handler.
  readOnly, mayManage, READ_SAFE_ACTIONS,
  renderActions, renderGridCard, renderListItem, emptyStateFor,
  documentsToolsMenuMarkup, runDocumentAction, deleteDocuments,
  openDocumentModal, openFolderModal, openFolderMenu, openDocumentMenu,
  renameFolder, moveFolder, deleteFolder, enterSelectMode, toggleSelectAll,
  archiveSelected, moveSelected, selectedDocuments, viewerDetailsMarkup, saveDocument,
  // #1909: die Fehlerwege der Seite (test:documents-errors).
  linkDmsDocument, folderUploadFailureText,
};
