/**
 * The location and category managers.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { openModal as openSharedModal, beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { readOnly, categoryLabel } from '../common.ts';
import { loadLocations, loadItems, loadCategories } from '../data.ts';
import { renderList, updateAttentionBadge } from '../views/list.ts';

/** The `<yuvomi-category-manager>` element as these dialogs use it (components/category-manager/index.ts). */
interface CategoryManagerElement extends HTMLElement {
  configure(options: Record<string, unknown>): void;
}

// --------------------------------------------------------
// Ort-Verwaltung (zwei Ebenen ueber dieselbe Komponente wie Budget-Kategorien)
// --------------------------------------------------------
export async function openLocationManager() {
  if (readOnly()) return;
  // Laedt die Komponente erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht die Verwaltung nicht mehr auf (#1997).
  const wish = beginModalOpen();
  await import('/components/category-manager/index.ts');
  if (wish.aborted) return;

  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager/index.ts). Ein in onClose
  // ausgewerteter Merker stuende hier auf false - und genau das Loeschen ist
  // der Fall, der die Liste veralten laesst.
  const onChanged = async () => {
    try {
      await loadLocations();
      // Loeschen einer Location NULLt location_id betroffener Items
      // server-seitig - die Liste muss neu geladen werden, sonst zeigt sie
      // veraltete location_path-Werte bis zum naechsten vollen Reload.
      await loadItems();
      renderList({ repaint: true });
      updateAttentionBadge();
      refocusAfterRender();
    } catch (err) {
      // NICHT „meldet der Manager selbst": der meldet nur seine eigene
      // Mutation, und die ist hier schon durch - `_notifyChanged()` kommt erst
      // nach ihrem Erfolg. Was hier ankommt, ist ein Fehler DIESER
      // Auffrischung, und ohne Meldung zeigte die Seite den alten Stand
      // weiter, obwohl der Server die Gegenstaende bereits umgehaengt hat.
      console.error('[Inventory] Auffrischen nach Ort-Aenderung fehlgeschlagen:', err);
      // Ein Ladefehler: sein Satz (Netz, Bremse, Server), nie der Text des
      // Servers (#1909).
      showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };

  openSharedModal({
    title: t('inventory.manageLocations'),
    size: 'lg',
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    onSave: (panel: HTMLElement) => {
      const manager = panel.querySelector('yuvomi-category-manager') as CategoryManagerElement;
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/inventory/locations',
        groups: [{ key: '', labelKey: '', addLabelKey: 'inventory.addLocation', subcategories: true }],
        supportsSubcategories: true,
        titleKey: 'inventory.manageLocations',
        hintKey: 'inventory.manageLocationsHint',
        addPlaceholderKey: 'inventory.addLocation',
        deleteDetailKey: 'inventory.locationDeleteConfirmDetail',
        subDeleteDetailKey: 'inventory.locationDeleteConfirmDetail',
        // Die Orte nennen ihre Faelle (#1909): den Namen gibt es schon, den Ort
        // gibt es nicht mehr. Alles andere sagt den allgemeinen Satz, nie den
        // des Servers; ein Loeschen, dem jemand zuvorkam, ist ein Erfolg.
        errorFallbackKey: 'common.errorGeneric',
        alreadyDeletedReason: 'inventory_location_not_found',
        // Die Schluessel sind Orts-IDs: die Reihenfolge (auch die der
        // Unterorte) geht als Zahlen raus (#2810).
        numericKeys: true,
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}

// --------------------------------------------------------
// Kategorie-Verwaltung (flach, keine Unterebene)
// --------------------------------------------------------
export async function openCategoryManager() {
  if (readOnly()) return;
  // Laedt die Komponente erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht die Verwaltung nicht mehr auf (#1997).
  const wish = beginModalOpen();
  await import('/components/category-manager/index.ts');
  if (wish.aborted) return;

  // Wie bei den Orten: das Ereignis traegt die Auffrischung, nicht das
  // Schliessen (siehe `_notifyChanged` in components/category-manager/index.ts).
  const onChanged = async () => {
    try {
      await loadCategories();
      // Loeschen einer Kategorie weist betroffene Items server-seitig
      // 'other' zu - die Liste muss neu geladen werden, sonst zeigt sie
      // veraltete category_name-Werte bis zum naechsten vollen Reload.
      await loadItems();
      renderList({ repaint: true });
      updateAttentionBadge();
      refocusAfterRender();
    } catch (err) {
      // Wie beim Ort-Manager: hier landet nur ein Fehler der Auffrischung,
      // nie einer der Mutation - die hat der Manager schon quittiert.
      console.error('[Inventory] Auffrischen nach Kategorie-Aenderung fehlgeschlagen:', err);
      showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };

  openSharedModal({
    title: t('inventory.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    onSave: (panel: HTMLElement) => {
      const manager = panel.querySelector('yuvomi-category-manager') as CategoryManagerElement;
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/inventory/categories',
        iconFallback: 'package',
        groups: [{ key: '', labelKey: '', addLabelKey: 'inventory.addCategory' }],
        labelResolver: categoryLabel,
        titleKey: 'inventory.manageCategories',
        hintKey: 'inventory.manageCategoriesHint',
        addPlaceholderKey: 'inventory.addCategory',
        deleteDetailKey: 'inventory.categoryDeleteConfirmDetail',
        // Wie bei den Orten (#1909): `category_exists` sagt der Verwalter
        // selbst, die verschwundene Kategorie ihr eigener Satz.
        errorFallbackKey: 'common.errorGeneric',
        alreadyDeletedReason: 'inventory_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}

