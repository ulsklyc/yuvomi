/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { openModal as openSharedModal, beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { pantryHooks } from '../state.ts';
import { readOnly } from '../common.ts';
import { loadPantry } from '../data.ts';
import { renderFilters } from '../views/filters.ts';
import type { PantryLocation } from '../types.ts';

// --------------------------------------------------------
// Lagerort-Verwaltung
// --------------------------------------------------------
export async function openLocationManager() {
  // Zweite Linie hinter dem fehlenden Knopf im Kopf (Regel 7).
  if (readOnly()) return;
  // Laedt die Komponente erst, nachdem der Nutzer einen anderen Dialog
  // geoeffnet oder die Seite verlassen hat, geht die Verwaltung nicht mehr auf (#1997).
  const wish = beginModalOpen();
  await import('/components/category-manager/index.ts');
  if (wish.aborted) return;

  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager/index.ts). Ein in onClose
  // ausgewerteter Merker stuende hier auf false, und die Filterleiste boete
  // weiter einen Lagerort an, den es nicht mehr gibt.
  const onChanged = async () => {
    try {
      await loadPantry();
      renderFilters();
      pantryHooks.renderList!();
      refocusAfterRender();
    } catch (err) {
      // NICHT „meldet der Manager selbst": der quittiert nur seine eigene
      // Mutation, und `_notifyChanged()` kommt erst nach deren Erfolg. Was hier
      // ankommt, ist immer ein Fehler DIESER Auffrischung - und der erklaert als
      // einziger, warum die Seite den alten Stand behaelt.
      console.error('[Pantry] Auffrischen nach Ort-Aenderung fehlgeschlagen:', err);
      showToast(errorSentence(err), 'danger');
    }
  };

  openSharedModal({
    title: t('pantry.manageLocations'),
    mount: (body: HTMLElement) => draw(body, html`<yuvomi-category-manager></yuvomi-category-manager>`),
    onSave: (panel: HTMLElement) => {
      const manager = panel.querySelector<HTMLElement & { configure(opts: Record<string, unknown>): void }>('yuvomi-category-manager');
      if (!manager) return;
      manager.addEventListener('category-manager-changed', onChanged);
      // Dieselbe geteilte Komponente wie Einkaufskategorien: die Lagerort-API
      // bietet exakt deren CRUD-Vertrag (GET/POST basePath, PUT/DELETE :id,
      // PATCH /reorder).
      manager.configure({
        basePath: '/pantry/locations',
        iconFallback: 'package',
        labelResolver: (loc: PantryLocation) => locationLabel(loc.name),
        titleKey: 'pantry.manageLocations',
        hintKey: 'pantry.manageLocationsHint',
        addPlaceholderKey: 'pantry.addLocation',
        // Lagerorte, keine Kategorien: der Server loescht auch belegte und
        // laesst die Artikel unzugeordnet zurueck (`orphaned` in der Antwort).
        deleteDetailKey: 'pantry.locationDeleteConfirmDetail',
        groups: [{ key: '', labelKey: '', addLabelKey: 'common.add' }],
        // Schon geloescht ist ein Erfolg (#1909).
        alreadyDeletedReason: 'pantry_location_not_found',
        // The keys are location ids: the order goes out as numbers (#2810).
        numericKeys: true,
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}
