/**
 * The page frame: the tools menu of the head.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t } from '/i18n.js';
import { pageToolsMenuHtml } from '/utils/popover-menu.js';
import { readOnly } from './common.ts';

/**
 * Das Werkzeugmenue im Kopf. Beide Eintraege sind Verwaltung (Orte,
 * Kategorien) und schreiben - bei `read` faellt das Menue ganz weg, der
 * Aufrufer versteckt den Ausloeser (Regel 7 in utils/module-access.js).
 */
export function inventoryToolsHtml() {
  if (readOnly()) return '';
  return `
    <div class="page-toolbar__actions">
      ${pageToolsMenuHtml({
        id: 'inventory-tools-menu',
        label: t('common.moreActions'),
        items: [
          { action: 'manage-locations', label: t('inventory.manageLocations'), icon: 'map-pin' },
          { action: 'manage-categories', label: t('inventory.manageCategories'), icon: 'tags' },
        ],
      })}
    </div>`;
}
