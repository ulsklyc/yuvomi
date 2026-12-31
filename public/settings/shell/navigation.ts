/**
 * The navigation column of the settings shell: the list of leaves, its search, the index of domains and the skip link to the sheet.
 */
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, elementsOf, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { searchEmptyEl } from '/utils/empty-state.ts';
import {
  SETTINGS_LEAVES,
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsSectionUrl,
  settingsSheetsForDomain,
  settingsLeafLabel,
  warmSettingsLeaf,
  type SettingsDomain,
  type SettingsLeaf,
  type SettingsUser,
} from '../registry.ts';
import {
  createLeafMark,
  goTo,
  hydrateIcons,
  resetSearchField,
} from './common.ts';

interface NavigationResultOptions {
  entry: SettingsLeaf;
  href: string;
  label: string;
  context: string;
  activeLeaf: SettingsLeaf | null | undefined;
  exact?: boolean;
}

function navigationLink(entry: SettingsLeaf, activeLeaf: SettingsLeaf | null | undefined): Markup {
  const active = entry.id === activeLeaf?.id;
  return html`<a class="settings-shell__navigation-link${active ? ' settings-shell__navigation-link--active' : ''}"
    href=${safeUrl(entry.path)} data-leaf-id="${entry.id}" aria-current=${active ? 'page' : nothing} @click=${goTo(entry.path)}
    >${createLeafMark(entry, 'settings-shell__navigation-link-icon')}${settingsLeafLabel(entry, t)}</a>`;
}

/**
 * A hit of the sidebar search: the mark of the sheet, its name and, below it,
 * the place. For a sheet the place is its area; for a section or an option it is
 * their sheet - without the groups, the hit would lack WHERE it lies.
 */
function navigationResult({ entry, href, label, context, activeLeaf, exact = true }: NavigationResultOptions): Markup {
  const active = exact && entry.id === activeLeaf?.id;
  return html`<li
    ><a class="settings-shell__navigation-link settings-shell__navigation-result${active ? ' settings-shell__navigation-link--active' : ''}"
      href=${safeUrl(href)} data-leaf-id="${entry.id}" aria-current=${active ? 'page' : nothing} @click=${goTo(href)}
      >${createLeafMark(entry, 'settings-shell__navigation-link-icon')
      }<span class="settings-shell__navigation-result-text"
        ><span>${label}</span
        ><span class="settings-shell__navigation-result-domain">${context}</span
      ></span
    ></a
  ></li>`;
}

/**
 * Search field of the sidebar - AT THE LIST EDGE (S3): on the desktop the sidebar is the list of the
 * list-plus-detail layout, and its search filters exactly this list. Since 2026-09-26 it also finds the
 * SINGLE option (registry.js `options`, searchSettings), and since R10 the earlier sheets that are
 * sections today ("Feed-Abos"). The same search as in the root, in a different arrangement; the
 * shell's shared search field (renderPageSearch).
 */
function navigationSearch(): Markup {
  return html`${foreign(renderPageSearch({
    id: 'settings-navigation-search',
    label: t('settings.searchLabel'),
    placeholder: t('search.placeholder'),
    clearLabel: t('common.searchClear'),
    className: 'settings-shell__navigation-search',
  }))}<p class="settings-shell__navigation-status" role="status" hidden></p
  ><ul class="settings-shell__navigation-list settings-shell__navigation-results" hidden></ul
  ><div class="settings-shell__navigation-empty" hidden></div>`;
}

/** Wires what navigationSearch() drew: the groups step aside while a query stands. */
function wireNavigationSearch(navigation: HTMLElement, domains: readonly SettingsDomain[], user: SettingsUser | null | undefined, activeLeaf: SettingsLeaf | null | undefined): void {
  const domainLabels = new Map(domains.map((domain): [string, string] => [domain.id, t(domain.labelKey)]));
  const results = navigation.querySelector<HTMLElement>('.settings-shell__navigation-results')!;
  const status = navigation.querySelector<HTMLElement>('.settings-shell__navigation-status')!;
  const empty = navigation.querySelector<HTMLElement>('.settings-shell__navigation-empty')!;
  const groups = () => navigation.querySelectorAll<HTMLElement>('.settings-shell__navigation-group');

  const applyFilter = (value: string | null | undefined) => {
    const query = String(value ?? '').trim();
    const searching = query.length > 0;

    for (const group of groups()) group.hidden = searching;
    results.hidden = !searching;
    status.hidden = !searching;

    if (!searching) {
      results.replaceChildren();
      empty.replaceChildren();
      empty.hidden = true;
      status.textContent = '';
      return;
    }

    const hits = searchSettings(query, { user, translate: t });
    // Whatever is named like the query comes first (orderSettingsHits, R24).
    draw(results, html`${orderSettingsHits(hits, query, t).map((hit) => navigationResult(
      hit.kind === 'leaf'
        ? { entry: hit.leaf, href: hit.leaf.path, label: hit.label, context: domainLabels.get(hit.leaf.domainId) ?? '', activeLeaf }
        : {
          entry: hit.leaf,
          href: hit.kind === 'section' ? settingsSectionUrl(hit.leaf, hit.section!.id) : settingsOptionUrl(hit.leaf, hit.key),
          label: hit.label,
          context: settingsLeafLabel(hit.leaf, t),
          activeLeaf,
          exact: false,
        },
    ))}`);

    const count = hits.leaves.length + hits.sections.length + hits.options.length;
    // NO HITS, THE APP'S EMPTY STATE (Critique R24, G6-Einst-P3-5): here stood the bare sentence
    // "No results found." - every other search names the term and offers "Reset search"
    // (searchEmptyEl). It is itself the live region (`role="status"`), the count line stays silent.
    status.textContent = count ? t('settings.searchResults', { count }) : '';
    status.hidden = !count;
    empty.hidden = Boolean(count);
    empty.replaceChildren(...(count ? [] : [searchEmptyEl({
      query,
      className: 'settings-shell__navigation-empty-state',
      onReset: () => resetSearchField(navigation.querySelector<HTMLInputElement>('#settings-navigation-search')),
    })]));
    if (!count) hydrateIcons(empty);
  };

  wirePageSearch(navigation, { id: 'settings-navigation-search', delay: 0, onQuery: applyFilter });
}

/**
 * THE LIST OF THE LIST-PLUS-DETAIL LAYOUT (S3): all sheets, grouped by area, without an accordion.
 * Up to R10 the sidebar was an accordion with exactly one open area - with three areas and 26 sheets
 * the whole list is shorter than the search for the right disclosure (Apple's System Settings show
 * them open the same way).
 */
export function createNavigation(domains: readonly SettingsDomain[], user: SettingsUser | null | undefined, activeLeaf: SettingsLeaf | null | undefined): HTMLElement {
  const group = (domain: SettingsDomain): Markup => html`<section
    class="settings-shell__navigation-group${domain.id === activeLeaf?.domainId ? ' settings-shell__navigation-group--active' : ''}"
    data-domain-id="${domain.id}" aria-labelledby="settings-navigation-${domain.id}"
    ><h2 class="settings-shell__navigation-heading" id="settings-navigation-${domain.id}">${t(domain.labelKey)}</h2
    ><ul class="settings-shell__navigation-list"
      >${settingsSheetsForDomain(domain.id, user).map((entry) => html`<li>${navigationLink(entry, activeLeaf)}</li>`)}</ul
  ></section>`;

  const [navigation] = elementsOf(html`<nav class="settings-shell__navigation" aria-label="${t('settings.navigationLabel')}"
    >${sheetSkipLink()}${navigationSearch()}${domains.map(group)}${navigationIndex(domains)}</nav>`);
  wireNavigationSearch(navigation, domains, user, activeLeaf);
  wireNavigationIndex(navigation);
  const warmLink = (event: Event) => {
    if (event instanceof PointerEvent && event.button > 0) return;
    const link = (event.target as Element | null)?.closest?.<HTMLElement>('.settings-shell__navigation-link');
    if (link?.dataset.leafId) warmSettingsLeaf(link.dataset.leafId, user);
  };
  navigation.addEventListener('pointerdown', warmLink, { passive: true });
  navigation.addEventListener('focusin', warmLink);
  return navigation;
}

/**
 * THE AREAS AS A WAY, WHEN THE LIST OVERFLOWS (R22, D13; Critique a5). 29 entries in three groups:
 * at 1280x800 "Module" stood below the fold, and the sidebar scrolls on its own without a visible bar -
 * it looked complete. No rebuild of the list: at the bottom edge sticks a row with the three group
 * names, a tap scrolls the sidebar to the group, the group at the top is marked. Only while the list
 * overflows and nothing is being searched (settings-shell.css, `--overflowing`).
 */
function navigationIndex(domains: readonly SettingsDomain[]): Markup {
  const show = (domainId: string) => (event: MouseEvent) => {
    const navigation = (event.currentTarget as Element).closest<HTMLElement>('.settings-shell__navigation');
    const group = navigation?.querySelector(`.settings-shell__navigation-group[data-domain-id="${domainId}"]`);
    if (!navigation || !group) return;
    const search = navigation.querySelector('.settings-shell__navigation-search');
    const covered = search ? search.getBoundingClientRect().bottom - navigation.getBoundingClientRect().top : 0;
    navigation.scrollTop += group.getBoundingClientRect().top - navigation.getBoundingClientRect().top - Math.max(0, covered);
  };
  return html`<div class="settings-shell__navigation-index" role="group" aria-label="${t('search.goTo')}">${domains.map((domain) => html`<button
    type="button" class="settings-shell__navigation-index-item" data-domain-id="${domain.id}" @click=${show(domain.id)}>${t(domain.labelKey)}</button>`)}</div>`;
}

/** Keeps the row of areas in step with the sidebar: shown while it overflows, the area in view marked. */
function wireNavigationIndex(navigation: HTMLElement): void {
  const buttons = navigation.querySelectorAll<HTMLElement>('.settings-shell__navigation-index-item');

  // Which group is at the top? The last one whose heading has reached the search edge.
  const markCurrent = () => {
    const search = navigation.querySelector('.settings-shell__navigation-search');
    const edge = (search ?? navigation).getBoundingClientRect().bottom + 1;
    let current = null;
    // MARKED IS WHAT ONE SEES (R23 S10, Critique G6 P3 "index row marked wrongly"). The group whose
    // heading had reached the search edge was counted: with the sheet "Calendar sync" open, Household
    // and Modules were in view, while "Account" was marked, with half a row of it poking in from above.
    // Now: before the first scroll of its own the group of the open sheet (the sidebar has turned to
    // it), afterwards the group above the top third of the visible part, the first at the very top and
    // the last at the end of the list - whose heading never reaches the edge.
    const active = !userScrolled && navigation.querySelector('.settings-shell__navigation-link--active');
    const own = (active as Element | null)?.closest?.<HTMLElement>('.settings-shell__navigation-group')?.dataset.domainId;
    const bottom = navigation.getBoundingClientRect().bottom;
    const line = edge + (bottom - edge) / 3;
    const atEnd = navigation.scrollTop > 0
      && navigation.scrollTop + navigation.clientHeight >= navigation.scrollHeight - 2;
    for (const group of navigation.querySelectorAll<HTMLElement>('.settings-shell__navigation-group')) {
      const top = group.getBoundingClientRect().top;
      if (top <= line || !current || (atEnd && top < bottom)) current = group.dataset.domainId;
    }
    if (navigation.scrollTop <= 0) current = navigation.querySelector<HTMLElement>('.settings-shell__navigation-group')?.dataset.domainId ?? current;
    if (own) current = own;
    for (const button of buttons) button.classList.toggle('is-current', button.dataset.domainId === current);
  };
  const syncOverflow = () => {
    if (!navigation.isConnected) return;
    const was = navigation.classList.contains('settings-shell__navigation--overflowing');
    const now = navigation.scrollHeight > navigation.clientHeight + 2;
    navigation.classList.toggle('settings-shell__navigation--overflowing', now);
    // When the row appears, it covers one row at the bottom: the active entry
    // stays visible.
    if (now && !was) revealActiveNavigationLink(navigation);
    markCurrent();
  };
  // Only a gesture in the sidebar releases the marking from the open sheet.
  let userScrolled = false;
  const byUser = () => { userScrolled = true; };
  for (const type of ['wheel', 'touchmove', 'keydown', 'pointerdown']) navigation.addEventListener(type, byUser, { passive: true });
  navigation.addEventListener('scroll', markCurrent, { passive: true });
  if (typeof ResizeObserver === 'function') new ResizeObserver(syncOverflow).observe(navigation);
  requestAnimationFrame(syncOverflow);
}

/**
 * THE SKIP MARK TO THE SHEET (R20, Re-Critique 2026-10-17 A5, Sam). On the desktop, 30 tab stops stood
 * before the first field of a sheet: the search and all entries of the sidebar. The same pattern as
 * "Skip to content" of the shell and "To the documents": `.sr-only`, visible only on keyboard focus
 * (layout.css, `.sr-only:focus-visible`), as the FIRST stop of the sidebar. No roving: the entries are
 * links in a navigation, and a list that only works with arrows takes the link list away from the
 * screen reader.
 *
 * The target is the first control of the sheet, otherwise the sheet itself. Without a sheet (overview)
 * and without a sidebar beside it (narrow, drill-down), settings-shell.css hides the mark - there is nothing
 * to skip there. Without a hash: the jump is a focus change, not a place to go back to.
 */
function sheetSkipLink(): Markup {
  const skip = (event: MouseEvent) => {
    event.preventDefault();
    const content = (event.currentTarget as Element).closest('.settings-shell')?.querySelector<HTMLElement>('.settings-shell__content');
    if (!content) return;
    // The list mixes element kinds; `disabled` exists only on form controls.
    const first = [...content.querySelectorAll<HTMLElement & { disabled?: boolean }>(SKIP_TARGET)]
      .find((el) => !el.disabled && el.getClientRects().length > 0 && !el.closest('[inert], [hidden]'));
    if (first) {
      first.focus();
      return;
    }
    content.setAttribute('tabindex', '-1');
    content.focus();
  };
  return html`<a class="sr-only settings-shell__skip" href="#settings-sheet" @click=${skip}>${t('settings.skipToSheet')}</a>`;
}

const SKIP_TARGET = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * The sidebar scrolls on its own (settings-shell.css): the active sheet must be visible in it, otherwise a
 * deep link to "Health" showed the sheet on the right and only Account and Household on the left.
 * Only the sidebar scrolls, never the page - `scrollIntoView` would drag the whole port along.
 *
 * VISIBLE MEANS BELOW THE SEARCH (#1509). The search sticks to the top edge of the sidebar
 * (settings-shell.css) and there covers its own height. The earlier version reckoned with the top edge of
 * the sidebar as if nothing lay there: after a jump to a sheet ABOVE the visible part (back, palette,
 * deep link) the active link stood at 32-72 under a search at 32-100 - covered by 40px each time.
 * Measuring therefore happens on the rectangles as they stand: what the search currently covers is
 * its bottom edge minus the top edge of the sidebar. A search that does not stick covers nothing.
 */
export function revealActiveNavigationLink(navigation: HTMLElement): void {
  const link = navigation?.querySelector('.settings-shell__navigation-link--active');
  if (!link || navigation.scrollHeight <= navigation.clientHeight) return;
  const view = navigation.getBoundingClientRect();
  const box = link.getBoundingClientRect();
  const search = navigation.querySelector('.settings-shell__navigation-search');
  const sticks = search && globalThis.getComputedStyle?.(search)?.position === 'sticky';
  const covered = sticks ? Math.max(0, search.getBoundingClientRect().bottom - view.top) : 0;
  // Rectangles are in screen pixels, scrollTop in layout pixels: during a scaling entry animation the two differ.
  const scale = (view.height > 0 && navigation.offsetHeight > 0) ? view.height / navigation.offsetHeight : 1;
  const top = view.top + covered;
  // At the bottom the area row sticks (navigationIndex) while the list overflows: what it covers counts like the search above.
  const index = navigation.querySelector('.settings-shell__navigation-index');
  const indexBox = index && index.getClientRects().length ? index.getBoundingClientRect() : null;
  const bottom = indexBox ? Math.min(view.bottom, indexBox.top) : view.bottom;
  if (box.top < top) navigation.scrollTop -= (top - box.top) / scale;
  else if (box.bottom > bottom) navigation.scrollTop += (box.bottom - bottom) / scale;
}

/**
 * The entries that come and go while the sidebar stands (`listed`, "AI apps" after the household
 * switch, #4201). The entry of the open sheet stays until another one is opened.
 */
export function syncNavigationSheets(navigation: HTMLElement, user: SettingsUser | null | undefined, activeLeaf: SettingsLeaf | null | undefined): void {
  for (const sheet of SETTINGS_LEAVES.filter((leaf) => leaf.listed)) {
    const list = navigation.querySelector(`.settings-shell__navigation-group[data-domain-id="${sheet.domainId}"] .settings-shell__navigation-list`);
    if (!list) continue;
    const itemOf = (id: string | undefined) => list.querySelector(`[data-leaf-id="${id}"]`)?.closest('li') ?? null;
    const sheets = settingsSheetsForDomain(sheet.domainId, user);
    const at = sheets.findIndex((entry) => entry.id === sheet.id);
    const item = itemOf(sheet.id);
    if (at < 0) {
      if (sheet.id !== activeLeaf?.id) item?.remove();
    } else if (!item) {
      const [added] = elementsOf(html`<li>${navigationLink(sheet, activeLeaf)}</li>`);
      const before = itemOf(sheets[at - 1]?.id);
      if (before) before.after(added); else list.prepend(added);
    }
  }
}

// Updates only the active state of the existing navigation, without rebuilding the links
// (and their icons) - the basis for soft navigation between settings sheets.
export function updateNavigationActiveState(navigation: HTMLElement | null | undefined, activeLeaf: SettingsLeaf | null | undefined): void {
  if (!navigation) return;
  const activeDomainId = activeLeaf?.domainId ?? null;

  for (const group of navigation.querySelectorAll<HTMLElement>('.settings-shell__navigation-group')) {
    group.classList.toggle('settings-shell__navigation-group--active', group.dataset.domainId === activeDomainId);
  }

  for (const link of navigation.querySelectorAll<HTMLElement>('.settings-shell__navigation-link')) {
    const isActive = link.dataset.leafId === activeLeaf?.id && !link.classList.contains('settings-shell__navigation-result');
    link.classList.toggle('settings-shell__navigation-link--active', isActive);
    if (isActive) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
  revealActiveNavigationLink(navigation);
}
