/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { openModal as openSharedModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { budgetCategoryLabel } from '/utils/category-labels.ts';
import '/components/category-manager/index.ts';
import { budgetHooks } from '../state.ts';
import { readOnly } from '../read-only.ts';
import { loadBudgetMeta } from '../data.ts';

// --------------------------------------------------------
// Modal
// --------------------------------------------------------

export function openCategoryManager() {
  if (readOnly()) return;
  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager/index.ts).
  const onChanged = async () => {
    await loadBudgetMeta();
    // `renderBody()` baut `#budget-body` neu auf - und darin liegt der Knopf,
    // der diesen Manager geoeffnet hat. Das Nachziehen macht die geteilte
    // Schicht: `refocusAfterRender()` findet ihn ueber seine id wieder. Der
    // frueher hier stehende `hadFocus`-Griff ist damit weg - eine Regel an
    // einer Stelle statt einer Kopie je Seite.
    budgetHooks.renderBody!();
    refocusAfterRender();
  };
  const body = html`<yuvomi-category-manager></yuvomi-category-manager>`;
  openSharedModal({
    title: t('budget.manageCategories'),
    mount: (el: HTMLElement) => draw(el, body),
    size: 'lg',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/budget/categories',
        groups: [
          { key: 'expense', labelKey: 'budget.expenses', addLabelKey: 'budget.addCategory', subcategories: true },
          { key: 'income',  labelKey: 'budget.income',   addLabelKey: 'budget.addCategory', subcategories: true },
        ],
        supportsSubcategories: true,
        // Die Route uebersetzt die eingebauten Kategorien selbst und braucht
        // dafuer die Sprache dieser Oberflaeche (#1859).
        localizedLabels: true,
        labelResolver: (item: { label?: string | null; key: string; name?: string }) => item.label ?? budgetCategoryLabel(item.key, item.name, t),
        titleKey: 'budget.manageCategories',
        hintKey: 'category.manageHint',
        // Einziger Aufrufer mit Unterkategorien, und der Server weist benutzte
        // Kategorien mit 409 ab.
        deleteDetailKey: 'budget.categoryDeleteConfirmDetail',
        subDeleteDetailKey: 'budget.subcategoryDeleteConfirmDetail',
        // Eine Kategorie, die jemand anderes schon geloescht hat, ist ein
        // Erfolg (#1909); eine verschwundene Unterkategorie meldet ihr Satz.
        alreadyDeletedReason: 'budget_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}
