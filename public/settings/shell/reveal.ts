/**
 * Jumps inside a settings leaf: revealing and marking an option or a section, and the jump menu of a sheet.
 */
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { settingsSheetJumpTargets, type SettingsLeaf, type SettingsUser } from '../registry.ts';

// How long the jumped-to option stays marked, and how long its mark takes to fade out
// (--transition-slow, settings-shell.css).
const OPTION_MARK_MS = 2000;

const OPTION_FADE_MS = 400;

// How long a sheet may take to load the option we are looking for (accounts, channels
// and subscriptions only arrive after a second request).
const OPTION_WAIT_MS = 3000;

const collapseText = (value: unknown): string => String(value ?? '').replace(/\s+/g, ' ').trim();

/** The element that carries the label of an option - or null. */
function findOptionLabel(root: ParentNode, text: string): HTMLElement | null {
  const wanted = collapseText(text);
  if (!wanted) return null;
  const candidates = root.querySelectorAll<HTMLElement>(
    'h2, h3, h4, legend, label, .toggle-row__label, .form-label, .settings-card__title, strong, span, summary, button',
  );
  for (const el of candidates) {
    // Own text counts before the whole: a label with a required asterisk
    // (`Kontoname<span> *</span>`) carries its label only as a text node.
    const own = collapseText([...el.childNodes]
      .filter((node) => node.nodeType === 3)
      .map((node) => node.textContent)
      .join(' '));
    if (own === wanted || collapseText(el.textContent) === wanted) return el;
  }
  return null;
}

function markTarget(target: HTMLElement): void {
  target.classList.add('settings-search-target');
  setTimeout(() => target.classList.add('settings-search-target--fading'), OPTION_MARK_MS);
  setTimeout(() => target.classList.remove('settings-search-target', 'settings-search-target--fading'), OPTION_MARK_MS + OPTION_FADE_MS);
}

/**
 * Shows the option a search hit points to (`?option=<key>`, registry.js
 * `options`): scrolls it into the middle, briefly marks its carrier and puts
 * the focus on its control. For Sam the jump should end where the setting IS,
 * not at the sheet heading.
 *
 * The VISIBLE label (t(key)) is searched in the rendered sheet: no sheet has to
 * keep anchors for this, and test:settings-copy holds that the label appears in
 * its section. If a section loads part of its content later, the search waits up
 * to OPTION_WAIT_MS; if it finds nothing, the sheet heading stays - the jump is
 * then a jump to the sheet, not an error.
 *
 * AFTER THE ROUTER, NOT IN THE RENDER: same reason as in
 * revealOverviewSection - a soft update resets the scrollport only afterwards.
 *
 * @returns true if the option was found immediately
 */
export function revealSettingsOption(leafContainer: HTMLElement, key: string | null | undefined): boolean {
  // FIRST the key, THEN t(): almost every leaf call comes without
  // `?option=`, and t(null) throws in i18n.js (resolveExtensionTranslation) -
  // measured, that broke EVERY leaf without a search hit into the error state.
  if (typeof key !== 'string' || !key) return false;
  const text = t(key);
  if (text === key) return false;

  const reveal = (label: HTMLElement): void => {
    const heading = label.matches('h2, h3, h4, legend, .settings-card__title');
    const target = heading
      ? (label.closest<HTMLElement>('fieldset, .settings-card, .settings-section') ?? label)
      : (label.closest<HTMLElement>('.toggle-row, .form-group, .form-field, .settings-setting-row, fieldset, .settings-card') ?? label);
    setTimeout(() => {
      if (!target.isConnected) return;
      const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      target.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
      const control = heading
        ? null
        : target.querySelector<HTMLElement>('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])');
      // A text field does NOT get the focus: on the phone that opened the keyboard
      // right over the spot the jump is meant to show. Then the label carries the
      // focus; the next Tab step is the field.
      const typing = control?.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="color"]):not([type="range"])');
      const focusTarget = (typing ? null : control) ?? label;
      if (focusTarget === label && label.tabIndex < 0 && !label.hasAttribute('tabindex')) label.tabIndex = -1;
      focusTarget.focus({ preventScroll: true });
      markTarget(target);
    }, 0);
  };

  const found = findOptionLabel(leafContainer, text);
  if (found) {
    reveal(found);
    return true;
  }
  const observer: MutationObserver = new MutationObserver(() => {
    const late = findOptionLabel(leafContainer, text);
    if (!late) return;
    observer.disconnect();
    reveal(late);
  });
  observer.observe(leafContainer, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), OPTION_WAIT_MS);
  return false;
}

/** Id of a section's carrier in the leaf - the jump target of `?section=`. */
export function sheetSectionId(sectionId: string): string {
  return `settings-section-${sectionId}`;
}

/**
 * Jumps to a section (`?section=<id>`): target of the redirects from the
 * addresses before R10 (`/settings/sync/calendar` -> Calendar, section
 * Calendar sync) and of the search hits on earlier sheets. The focus goes to the
 * first heading of the section, so that keyboard and screen reader continue
 * where the eye lands.
 *
 * @returns true if this leaf has the section
 */
export function revealSheetSection(leafContainer: HTMLElement, sectionId: string | null | undefined): boolean {
  if (typeof sectionId !== 'string' || !sectionId) return false;
  const host = leafContainer.querySelector<HTMLElement>(`#${CSS.escape(sheetSectionId(sectionId))}`);
  if (!host) return false;
  setTimeout(() => {
    if (!host.isConnected) return;
    host.scrollIntoView({ block: 'start' });
    const heading = host.querySelector<HTMLElement>('h2, h3, legend') ?? host;
    if (heading.tabIndex < 0 && !heading.hasAttribute('tabindex')) heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    markTarget(host);
  }, 0);
  return true;
}

/**
 * Jump marks at the start of a sheet (Critique 2026-10-05, R16) - or nothing if
 * the sheet is short (`settingsSheetJumpTargets`, registry.js).
 *
 * Real links to `?section=`: middle click and "copy address" lead to the section,
 * and without a script the way would run through the address. The click jumps in
 * the STANDING sheet - the same jump as after a redirect (`revealSheetSection`:
 * section to the edge, focus on its heading) - instead of rebuilding the sheet
 * through the router. The address comes along, so that a reload lands where one
 * stood.
 *
 * The `<nav>` is named like the sheet (`aria-labelledby` on its title): a separate
 * label would be new text for something the title already says.
 *
 * The marks take their names from the headings of the sections, and those only
 * appear after loading: until then (`--pending`) the row keeps its place without
 * briefly showing the fallback name (settings-shell.css).
 */
export function sheetJump(leaf: SettingsLeaf, user: SettingsUser | null | undefined, headingId: string): Markup {
  const targets = settingsSheetJumpTargets(leaf, user);
  if (!targets.length) return nothing;
  const jump = (url: string, sectionId: string) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    event.preventDefault();
    const leafContainer = (event.currentTarget as Element).closest<HTMLElement>('.settings-leaf');
    if (leafContainer) revealSheetSection(leafContainer, sectionId);
    // `path` comes along: Back reads the entry before the address (shell/router/global-events.ts,
    // popstate) and would otherwise arrive at the old section.
    window.history?.replaceState?.({ ...window.history.state, path: url }, '', url);
  };
  // ONE LINK, NOT A CHIP (Critique R21, a5 P3): in the look of the filter chips
  // the marks looked like the selection below them (reminder chips).
  return html`<nav class="settings-sheet-jump settings-sheet-jump--pending" aria-labelledby="${headingId}"
    ><ul class="settings-sheet-jump__list" role="list"
      >${targets.map((target) => html`<li
        ><a class="settings-sheet-jump__link" href=${safeUrl(target.url)} data-jump-section="${target.id}" @click=${jump(target.url, target.id)}
          >${t(target.labelKey as string)}</a
      ></li>`)}</ul
  ></nav>`;
}

/**
 * THE LINE SHOWS THAT IT GOES ON (R22, D13; Critique a5 P3): on mobile it
 * scrolls without a bar - in the health sheet 540px of marks in 366px, and the
 * edge cut the last word off as if the line had ended. The shared fade
 * (wireScrollFade, as with tab bars); from 768px the line wraps and does not
 * run over, there the fade stays off.
 */
export function wireSheetJump(leafContainer: HTMLElement): void {
  const list = leafContainer.querySelector<HTMLElement>('.settings-sheet-jump__list');
  if (list) wireScrollFade(list);
}

/**
 * THE MARK IS CALLED LIKE THE HEADING IT JUMPS TO (R17, E9).
 *
 * Until then it carried the name of the section from the registry - the name of
 * the sheet that section was before R10. In the calendar sheet that meant the top
 * read "Termin-Vorgaben, Kalender-Abos, Feed-Abos, Kalender, Kalender-
 * Synchronisation" and below it "Termine, ICS-Abonnements, Kalender-Feed
 * exportieren, Termine, CalDAV Kalender": two lists for the same thing, and whoever
 * tapped "Kalender-Abos" searched for a word that appeared nowhere. The text read
 * is the first visible section heading in the carrier; the registry name stays
 * only as the fallback for a section without a heading or in the error state. The
 * search and the redirects still lead through the registry - there the old sheet
 * name is the search term.
 */
export function syncJumpLabels(leafContainer: HTMLElement | null | undefined): void {
  const links = leafContainer?.querySelectorAll?.<HTMLAnchorElement>('.settings-sheet-jump__link[data-jump-section]') ?? [];
  for (const link of links) {
    const host = leafContainer!.querySelector<HTMLElement>(`#${CSS.escape(sheetSectionId(link.dataset.jumpSection as string))}`);
    // A section without its own heading (a feed: one switch that carries its name
    // itself) is called like its first row.
    // `.settings-card__title` belongs here too (R19): a section whose first heading
    // is a card title (health: "Vorsorge-Arten") still took its registry sheet name
    // ("Gesundheit") in the mark.
    const heading = host?.querySelector<HTMLElement>('.settings-section__title, .settings-navigation-panel__title, .settings-card__title')
      ?? host?.querySelector<HTMLElement>('.settings-group .toggle-row__label, .settings-group .settings-setting-row__label');
    const text = collapseText(heading?.textContent);
    if (text && link.textContent !== text) link.textContent = text;
  }
}
