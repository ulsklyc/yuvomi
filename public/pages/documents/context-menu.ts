/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { draw, type Markup } from '/utils/lit-draw.ts';
import { docState } from './state.ts';

// --------------------------------------------------------
// Kontext-Popover (Ordner- & Dokument-Aktionen)
// Native Popover-API wie in den Kontakten: das Panel rendert im Top-Layer
// (kein Clipping durch die Chip-Leiste/Sidebar) und bringt Light-Dismiss,
// Escape und Fokus-Rückgabe mit. Nur Position und Pfeiltasten-Navigation
// bleiben eigener Code.
// --------------------------------------------------------

export function closeContextMenu(): void {
  if (!docState._contextMenu) return;
  const { el } = docState._contextMenu;
  try { el.hidePopover(); } catch { /* war schon zu */ }
}

// `items` liefert die <button role="menuitem" data-menu-action="…">-Einträge,
// `onAction(action)` wird nach dem Schließen mit dem gewählten Wert aufgerufen.
export function openContextMenu(anchorBtn: HTMLElement, items: Markup, onAction: (action: string) => void): void {
  closeContextMenu();
  const menu = document.createElement('div');
  // Ohne Popover-API ist das Menue nicht verfuegbar (#2107, docs/installation.md):
  // `showPopover()` wuerfe, nachdem das Panel schon im Body haengt, und jeder
  // weitere Klick haengte ein unsichtbares dazu.
  if (typeof menu.showPopover !== 'function') return;
  menu.className = 'documents-context-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('popover', 'auto');
  draw(menu, items);
  document.body.appendChild(menu);
  if (window.lucide) lucide.createIcons({ el: menu });

  const menuItems = () => Array.from(menu.querySelectorAll<HTMLElement>('[data-menu-action]'));

  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const list = menuItems();
    if (!list.length) return;
    const current = list.indexOf(document.activeElement as HTMLElement);
    let next: number;
    if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = list.length - 1;
    else if (e.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % list.length;
    else next = current <= 0 ? list.length - 1 : current - 1;
    list[next].focus();
  });

  menu.addEventListener('click', (e) => {
    const item = (e.target as Element).closest<HTMLElement>('[data-menu-action]');
    if (!item) return;
    const action = item.dataset.menuAction;
    closeContextMenu();
    onAction(action!);
  });

  // Aufräumen zentral am Schließen — egal ob per Auswahl, Escape, Klick
  // daneben oder Scroll. Der Fokus geht an den Auslöser zurück.
  // Der toggle-Event feuert ASYNCHRON: Öffnet ein zweiter Kebab sein Menü,
  // bevor das Schließ-Event des ersten verarbeitet ist, zeigt _contextMenu
  // bereits auf das neue Menü. Der verspätete Handler des alten darf dann
  // weder die Registrierung nullen noch die geteilten window-Listener oder
  // den Fokus anfassen — sonst wird das neue Menü unschließbar (Geister-
  // Popover, Audit A2-13).
  menu.addEventListener('toggle', (e: ToggleEvent) => {
    if (e.newState === 'open') return;
    anchorBtn.setAttribute('aria-expanded', 'false');
    if (docState._contextMenu?.el === menu) {
      window.removeEventListener('resize', closeContextMenu, true);
      window.removeEventListener('scroll', closeContextMenu, true);
      docState._contextMenu = null;
      if (anchorBtn.isConnected) anchorBtn.focus();
    }
    menu.remove();
  });

  menu.showPopover();
  positionContextMenu(menu, anchorBtn);
  anchorBtn.setAttribute('aria-expanded', 'true');
  docState._contextMenu = { el: menu, anchorBtn };
  window.addEventListener('resize', closeContextMenu, true);
  window.addEventListener('scroll', closeContextMenu, true);
  menuItems()[0]?.focus();
}

// Rechtsbündig unter dem Auslöser, mit Kipp-Logik nach oben und Rand-Klemmung,
// damit das Panel am Viewport-Rand nicht abgeschnitten wird.
function positionContextMenu(menu: HTMLElement, anchorBtn: HTMLElement): void {
  const r = anchorBtn.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let left = Math.max(8, r.right - mw);
  left = Math.min(left, window.innerWidth - mw - 8);
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}
