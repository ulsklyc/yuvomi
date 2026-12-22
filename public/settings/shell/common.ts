/**
 * Small building blocks the settings shell shares: icons, leaf marks, links that navigate in the app, and the search field reset.
 */
import { moduleAccentVar } from '/utils/module-accent.ts';
import { navigate } from '/shell/navigation.ts';
import type { SettingsLeaf } from '../registry.ts';

export function createIcon(name: string, className: string): HTMLElement {
  const icon = document.createElement('i');
  icon.className = className;
  icon.dataset.lucide = name;
  icon.setAttribute('aria-hidden', 'true');
  return icon;
}

/**
 * The mark of a leaf in its brand.
 *
 * WHOEVER NAMES A MODULE CARRIES ITS TONE - the others stay neutral. That is
 * the full-tone rule (DESIGN.md, Colors): "Account", "Appearance" or "Backup"
 * name no module, so they name no colour either.
 *
 * The assignment lives in the `module` field of the registry, not here - otherwise
 * it would be a twelfth list that can drift from the module list.
 *
 * @param entry     Leaf from SETTINGS_LEAVES
 * @param className Class of the mark in its surroundings (geometry)
 * @returns The mark element.
 */
/* ONE SHAPE FOR EVERY MARK (R19, Critique 2026-10-16: "mixed icon styles
 * in the settings list"). Modules stood as filled tiles in full tone, everything
 * else (Account, Household, System) as a pale well with a grey glyph -
 * two shapes in one list. Now every mark is a filled tile, as in the
 * iOS settings; the COLOUR stays the statement of the full-tone rule:
 * a module carries its tone, configuration without a module the grey of the
 * settings (--module-settings). */
export function createLeafMark(entry: SettingsLeaf, className: string): HTMLElement {
  const mark = document.createElement('span');
  mark.className = `${className} vivid-mark`;
  if (entry.extensionModule) mark.style.setProperty('--seal-accent', entry.extensionModule.accent as string);
  else if (entry.module) mark.style.setProperty('--seal-accent', moduleAccentVar(entry.module));
  else mark.style.setProperty('--seal-accent', 'var(--module-settings)');
  mark.setAttribute('aria-hidden', 'true');
  mark.appendChild(createIcon(entry.icon, `${className}-glyph`));
  return mark;
}

export function hydrateIcons(container: HTMLElement): void {
  if (window.lucide) window.lucide.createIcons({ el: container });
}

/**
 * The click of a link inside the settings: a plain one navigates in the app, one with a
 * modifier or another button stays with the browser. In a template as
 * `@click=${goTo(href)}` beside `href=${safeUrl(href)}`.
 */
export function goTo(href: string): (event: MouseEvent) => void {
  return (event) => {
    if (
      event.defaultPrevented
      || event.button !== 0
      || event.metaKey
      || event.ctrlKey
      || event.shiftKey
      || event.altKey
    ) {
      return;
    }
    event.preventDefault();
    // Sidebar, search hits, breadcrumb, status line and the back link
    // end in navigate() - and there the leave guard asks, where the leaf guard
    // registers itself while anything is open (dirty-guard.js). ONE place for all
    // routes, including browser back and the command palette, which never passed
    // these links (R15 A7 P1-1).
    void navigate(href);
  };
}

export function createLink(href: string, className: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = href;
  link.className = className;
  link.addEventListener('click', goTo(href));
  return link;
}

/**
 * "Reset search" in the empty state: clear the field like its own X
 * (`input` lets wirePageSearch hide the clear button and bring the list
 * back) and leave the focus where typing continues.
 * @param input
 */
export function resetSearchField(input: HTMLInputElement | null): void {
  if (!input) return;
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}
