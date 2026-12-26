/**
 * DER GEPINNTE EINTRAG DER SEITENLEISTE - EINMAL, AUCH NACH DEM NEUAUFBAU (#2324).
 *
 * Die Einstellungen stehen nicht im Scroller `.nav-sidebar__items`, sondern als
 * Geschwister dahinter in der Sidebar-Spalte (Critique 2026-08-10, shell/router/app-shell.ts
 * `renderAppShell`): was nicht im Scroller liegt, scrollt nicht weg.
 *
 * `renderAppShell()` hob den Eintrag deshalb aus der Liste heraus.
 * `rebuildNavigation()` (Modul-Schalter, Sprache, Kontowechsel) tat es nicht:
 * es legte ALLE Elemente in den Scroller, auch den gepinnten - und der alte
 * Geschwister-Eintrag blieb stehen. Gemeldet als „Einstellungen erscheint
 * doppelt", sobald jemand ein Modul an- oder abschaltet.
 *
 * Beide Wege laufen jetzt hier durch. Die Funktion ist idempotent: wie oft
 * sie auch laeuft, danach steht jeder gepinnte Eintrag genau einmal hinter dem
 * Scroller, und der Scroller haelt nur die Liste.
 */

type PinnableElement = {
  classList?: { contains(token: string): boolean } | null;
};
type NavItem = PinnableElement & { remove(): void };
type NavScroller<T extends NavItem> = T & {
  parentElement: { children: Iterable<NavItem> } | null;
  replaceChildren(...nodes: T[]): void;
  after(...nodes: T[]): void;
};

export const PINNED_CLASS = 'nav-item--pinned-end';

function isPinned(el: PinnableElement | null | undefined): boolean {
  return Boolean(el?.classList?.contains(PINNED_CLASS));
}

/**
 * Teilt die gebauten Nav-Elemente in Liste und gepinnte Eintraege.
 * @param elements
 * @returns
 */
export function splitPinnedNavItems<T extends PinnableElement>(elements: T[]): { listed: T[]; pinned: T[] } {
  const listed: T[] = [];
  const pinned: T[] = [];
  for (const el of elements) (isPinned(el) ? pinned : listed).push(el);
  return { listed, pinned };
}

/**
 * Setzt die Liste in den Scroller und die gepinnten Eintraege direkt dahinter;
 * gepinnte Eintraege eines frueheren Aufbaus in der Spalte fallen weg.
 *
 * @param scroller  `.nav-sidebar__items`
 * @param elements  Ergebnis von `sidebarNavItems()`
 */
export function placeSidebarNavItems<T extends NavItem>(scroller: NavScroller<T>, elements: T[]): void {
  const { listed, pinned } = splitPinnedNavItems(elements);
  scroller.replaceChildren(...listed);
  const column = scroller.parentElement;
  if (!column) return;
  for (const stale of [...column.children]) {
    if (stale !== scroller && isPinned(stale)) stale.remove();
  }
  scroller.after(...pinned);
}
