/**
 * Module: category manager - the help button beside a scope choice (phase 4, R3)
 * Purpose: open and close the explanation at `.category-scope-help` by pointer, focus and tap.
 * Dependencies: /utils/component-style.ts.
 */
import { holdUntilStyled } from '/utils/component-style.ts';

/** Shared by the manager and the Notes editor; listeners belong to their root. */
export function wireCategoryScopeHelp(root: HTMLElement): () => void {
  const button = root.querySelector<HTMLElement>('.category-scope-help');
  if (!button) return () => {};
  // Der Notizen-Editor rendert den Knopf selbst; ohne dieses Blatt stuende
  // sein Tooltip als offener Fliesstext neben dem Bereichsfeld.
  holdUntilStyled(button, '/styles/category-manager.css');
  const controller = new AbortController();
  const { signal } = controller;
  let pinned = false;
  const setOpen = (open: boolean) => button.setAttribute('aria-expanded', String(open));
  setOpen(false);
  button.addEventListener('mouseenter', () => setOpen(true), { signal });
  button.addEventListener('focus', () => setOpen(true), { signal });
  button.addEventListener('mouseleave', () => {
    if (!pinned && document.activeElement !== button) setOpen(false);
  }, { signal });
  button.addEventListener('blur', () => { pinned = false; setOpen(false); }, { signal });
  button.addEventListener('click', () => { pinned = !pinned; setOpen(pinned); }, { signal });
  button.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  }, { signal });
  // Hover does not move focus: Escape can originate in a different form field.
  root.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && button.getAttribute('aria-expanded') === 'true') {
      event.stopPropagation();
      pinned = false;
      setOpen(false);
    }
  }, { signal, capture: true });
  return () => controller.abort();
}
