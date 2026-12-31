/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import '/components/category-manager/index.ts';
import { api } from '/api.js';
import { openModal as openSharedModal } from '/components/modal/index.ts';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { t } from '/i18n.js';
import { showToast } from '/utils/toast-show.ts';
import { state } from '../state.ts';
import { fetchFreshContactCategories } from '../data.ts';
import { renderCategoryFilters } from '../views/filters.ts';
import { renderList } from '../views/list.ts';

export function openContactCategoryManager() {
  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager/index.ts).
  const onChanged = async () => {
    try {
      state.categories = await fetchFreshContactCategories();
      // Der aktive Filter kann auf die eben geloeschte Kategorie zeigen -
      // loeschbar ist genau die UNBENUTZTE, also gerade die, nach der jemand
      // gefiltert haben kann. `renderCategoryFilters` faende dann keinen Chip
      // zum Hervorheben (auch „Alle" nicht, denn `activeCategory` ist gesetzt),
      // waehrend `filterContacts` weiter jeden Kontakt wegfiltert: eine leere
      // Seite, der man nicht ansieht, warum sie leer ist.
      if (state.activeCategory && !state.categories.some((c) => c.key === state.activeCategory)) {
        state.activeCategory = null;
      }
      renderCategoryFilters();
      renderList();
      // The contact shown in the pane carries its category's icon too (#1991).
      state._md?.refresh({ repaint: true });
    } catch (err) {
      // NICHT „meldet der Manager selbst": der quittiert nur seine eigene
      // Mutation, und `_notifyChanged()` kommt erst nach deren Erfolg. Was hier
      // ankommt, ist immer ein Fehler DIESER Auffrischung - und der erklaert als
      // einziger, warum die Seite den alten Stand behaelt.
      console.error('[Contacts] Auffrischen nach Kategorie-Aenderung fehlgeschlagen:', err);
      // Ein Ladefehler: sein Satz, nie der Text des Servers (#1909).
      showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };
  openSharedModal({
    title: t('contacts.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel: HTMLElement) => {
      const manager = panel.querySelector('yuvomi-category-manager') as HTMLElement & { configure(opts: object): void };
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/contacts/categories',
        iconFallback: 'tag',
        groups: [{ key: '', addLabelKey: 'contacts.addCategory' }],
        labelResolver: (item: { label_key?: string; name?: string; key: string }) => (item.label_key ? t(item.label_key) : (item.name || item.key)),
        titleKey: 'contacts.manageCategories',
        hintKey: 'category.manageHint',
        deleteDetailKey: 'category.deleteConfirmDetail',
        colors: state.categoryColors,
        // Schon geloescht ist ein Erfolg (#1909).
        alreadyDeletedReason: 'contacts_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}
