/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { openPopoverMenu, type PopoverMenuItem } from '/utils/popover-menu.ts';
import { docState } from './state.ts';

/** Eine ID je Seite: es ist nie mehr als ein Zeilen- oder Ordnermenue offen. */
const MENU_ID = 'documents-context-menu';

export function closeContextMenu(): void {
  const menu = docState._contextMenu;
  docState._contextMenu = null;
  if (!menu) return;
  // Das alte Panel blendet noch aus, wenn das naechste schon steht: die ID gehoert dem neuen.
  menu.removeAttribute('id');
  try { menu.hidePopover(); } catch { /* war schon zu */ }
}

/** Das geteilte Menue (utils/popover-menu.ts) an der Zeile eines Dokuments oder Ordners. */
export function openContextMenu(anchorBtn: HTMLElement, items: PopoverMenuItem[], onAction: (action: string) => void): void {
  // Ein zweiter Tipp auf denselben Knopf schliesst, wie bei jedem Menue mit `popovertarget`.
  const again = anchorBtn.getAttribute('aria-expanded') === 'true';
  closeContextMenu();
  if (again) return;
  docState._contextMenu = openPopoverMenu(anchorBtn, { id: MENU_ID, items, onAction });
}
