/**
 * Module: the links of the shell's navigation (sidebar, tab bar, more sheet)
 * Purpose: one place says what a press on a navigation entry does: the entry of the open page
 *          leads back to its top, every other one navigates. The listener sits on the containers,
 *          not on the entries. The router rebuilds the entries whenever language, order or hidden
 *          modules change; the containers stay, so a rebuilt entry works like a first one and
 *          nothing has to be bound again.
 * Dependencies: none.
 *
 * WHY NOT ONE LOOP OVER `[data-route]` AFTER EACH REBUILD. That is what stood here twice. The loop
 * after a rebuild lacked the question "is this page already open?" and loaded it again, and it
 * ran over the whole document: rows of the page (a task or an event of the overview) carry
 * `data-route` too, with a handler of their own. Each rebuild gave them one more, and a press that
 * should open the task over the overview left the page as well.
 */

export interface NavLinkActions {
  /** Is this the address already open? */
  isOpen: (target: string) => boolean;
  /** Leads the open page back to its top. */
  toTop: () => void;
  navigate: (target: string) => unknown;
}

/** What a press on the navigation entry for `target` does. */
export function followNavLink(target: string, { isOpen, toTop, navigate }: NavLinkActions): void {
  if (isOpen(target)) toTop();
  else navigate(target);
}

/** Answers presses on every `[data-route]` inside the containers, also on entries built later. */
export function wireNavLinks(containers: readonly (HTMLElement | null | undefined)[], actions: NavLinkActions): void {
  for (const container of containers) {
    container?.addEventListener('click', (e) => {
      const link = (e.target as Element | null)?.closest<HTMLElement>('[data-route]');
      if (!link || !container.contains(link)) return;
      e.preventDefault();
      followNavLink(link.dataset.navHref ?? link.dataset.route ?? '', actions);
    });
  }
}
