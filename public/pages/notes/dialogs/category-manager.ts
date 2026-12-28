/**
 * Managing the note categories (`<yuvomi-category-manager>`), opened from the tools menu.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { openModal as openSharedModal } from '/components/modal/index.ts';
// Der Kategorie-Verwalter (`<yuvomi-category-manager>`, unten) registriert
// sich beim Import.
import '/components/category-manager/index.ts';
import { pruneMissingNoteCategoryIds, removeNoteCategoryFromState } from '/utils/note-category-filter.ts';
import { NOTE_CATEGORY_NAME_MAX_LENGTH } from '/shared/note-category-name.ts';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { readOnly } from '../common.ts';
import { renderNotesAndFilters } from '../views/grid.ts';

/** What a change of the manager reports (`_notifyChanged`): `{ action: 'delete', key }` or `{}`. */
interface CategoryChange {
  action?: string;
  key?: unknown;
}

/** The manager element as this page uses it (components/category-manager/index.ts). */
type CategoryManagerElement = HTMLElement & {
  configure(options: object): void;
  addEventListener(type: 'category-manager-changed', listener: (e: CustomEvent<CategoryChange>) => void): void;
};

export function openNoteCategoryManager() {
  // Der AUFRUFER haelt die Sperre, nicht die Komponente (Regel 7 im Kopf von
  // utils/module-access.ts): `basePath: '/notes/categories'` gehoert dem Modul
  // dieser Seite, die Frage ist also dieselbe, die sie fuer ihre anderen
  // Knoepfe stellt.
  if (readOnly()) return;
  const refresh = async (change: CategoryChange = {}) => {
    if (change.action === 'delete') {
      removeNoteCategoryFromState(state, change.key);
      renderNotesAndFilters();
    }
    try {
      const [categoriesRes, notesRes] = await Promise.all([api.get('/notes/categories'), api.get('/notes')]);
      state.categories = categoriesRes.data || [];
      state.canManageHousehold = !!categoriesRes.meta?.can_manage_household;
      state.notes = notesRes.data;
      state.filterCategoryIds = pruneMissingNoteCategoryIds(state.filterCategoryIds, state.categories);
      renderNotesAndFilters();
    } catch (err) {
      // Die Mutation selbst war erfolgreich; dank des optimistischen Updates
      // bleiben gelöschte Badges weg. Der Nutzer muss aber wissen, dass die
      // anschließende Server-Reconciliation nicht gelungen ist.
      console.error('[Notes] Kategorien-Auffrischung fehlgeschlagen:', err);
      showToast(t('notes.loadError'), 'danger');
    }
  };
  const groups = [{ key: 'personal', labelKey: 'noteCategories.personal', addLabelKey: 'common.add' }];
  if (state.canManageHousehold) {
    groups.push({ key: 'household', labelKey: 'noteCategories.household', addLabelKey: 'common.add' });
  }
  openSharedModal({
    title: t('category.manageTitle'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel: HTMLElement) => {
      const manager = panel.querySelector('yuvomi-category-manager') as CategoryManagerElement | null;
      // Der Loeschdialog schliesst den Manager VOR dem anschliessenden DELETE,
      // das Element haengt dann nicht mehr im Dokument. Der Listener am Element
      // selbst ueberlebt das - solange sich niemand abmeldet, und genau darauf
      // besteht der Wachhund in test-frontend-audit.js. Aufgeraeumt wird nichts:
      // das Element entsteht je Oeffnen neu und geht mit dem Overlay.
      manager!.addEventListener('category-manager-changed', (e) => refresh(e.detail));
      manager!.configure({
        basePath: '/notes/categories',
        groups,
        groupField: 'scope',
        labelResolver: (item: { name: string }) => item.name,
        titleKey: 'category.manageTitle',
        hintKey: state.canManageHousehold
          ? 'category.manageHint'
          : 'noteCategories.personalManagementHint',
        deleteDetailKey: 'noteCategories.deleteDetail',
        unifiedAdd: true,
        addMaxLength: NOTE_CATEGORY_NAME_MAX_LENGTH,
        rowIconResolver: (item: { scope: string }) => item.scope === 'personal' ? 'user' : 'home',
        addScopeLabelKey: 'noteCategories.scopeLabel',
        addScopeHelpKey: 'noteCategories.scopeHelp',
        // Schon geloescht ist ein Erfolg (#1909).
        alreadyDeletedReason: 'notes_category_not_found',
      });
    },
  });
}
