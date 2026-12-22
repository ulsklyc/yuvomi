/**
 * The navigation column of the settings shell: the list of leaves, its search, the index of domains and the skip link to the sheet.
 */
import { t } from '/i18n.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { searchEmptyEl } from '/utils/empty-state.ts';
import {
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsSectionUrl,
  settingsSheetsForDomain,
  settingsLeafLabel,
  type SettingsDomain,
  type SettingsLeaf,
  type SettingsUser,
} from '../registry.ts';
import {
  createLeafMark,
  hydrateIcons,
  createLink,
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

function createNavigationLink(entry: SettingsLeaf, activeLeaf: SettingsLeaf | null | undefined): HTMLAnchorElement {
  const link = createLink(entry.path, 'settings-shell__navigation-link');
  link.dataset.leafId = entry.id;
  link.append(
    createLeafMark(entry, 'settings-shell__navigation-link-icon'),
    document.createTextNode(settingsLeafLabel(entry, t)),
  );
  if (entry.id === activeLeaf?.id) {
    link.classList.add('settings-shell__navigation-link--active');
    link.setAttribute('aria-current', 'page');
  }
  return link;
}

/**
 * A hit of the sidebar search: the mark of the sheet, its name and, below it,
 * the place. For a sheet the place is its area; for a section or an option it is
 * their sheet - without the groups, the hit would lack WHERE it lies.
 */
function createNavigationResult({ entry, href, label, context, activeLeaf, exact = true }: NavigationResultOptions): HTMLLIElement {
  const item = document.createElement('li');
  const link = createLink(href, 'settings-shell__navigation-link settings-shell__navigation-result');
  link.dataset.leafId = entry.id;
  if (exact && entry.id === activeLeaf?.id) {
    link.classList.add('settings-shell__navigation-link--active');
    link.setAttribute('aria-current', 'page');
  }
  const text = document.createElement('span');
  text.className = 'settings-shell__navigation-result-text';
  const name = document.createElement('span');
  name.textContent = label;
  const hint = document.createElement('span');
  hint.className = 'settings-shell__navigation-result-domain';
  hint.textContent = context;
  text.append(name, hint);
  link.append(createLeafMark(entry, 'settings-shell__navigation-link-icon'), text);
  item.appendChild(link);
  return item;
}

/**
 * Search field of the sidebar - AT THE LIST EDGE (S3): on the desktop the sidebar is the list of the
 * list-plus-detail layout, and its search filters exactly this list. Since 2026-09-26 it also finds the
 * SINGLE option (registry.js `options`, searchSettings), and since R10 the earlier sheets that are
 * sections today ("Feed-Abos"). The same search as in the root, in a different arrangement; the
 * shell's shared search field (renderPageSearch).
 */
function createNavigationSearch(navigation: HTMLElement, domains: readonly SettingsDomain[], user: SettingsUser | null | undefined, activeLeaf: SettingsLeaf | null | undefined): void {
  const domainLabels = new Map(domains.map((domain): [string, string] => [domain.id, t(domain.labelKey)]));

  navigation.insertAdjacentHTML('afterbegin', renderPageSearch({
    id: 'settings-navigation-search',
    label: t('settings.searchLabel'),
    placeholder: t('search.placeholder'),
    clearLabel: t('common.searchClear'),
    className: 'settings-shell__navigation-search',
  }));
  const field = navigation.firstElementChild!;

  const results = document.createElement('ul');
  results.className = 'settings-shell__navigation-list settings-shell__navigation-results';
  results.hidden = true;

  const status = document.createElement('p');
  status.className = 'settings-shell__navigation-status';
  status.setAttribute('role', 'status');
  status.hidden = true;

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
    results.replaceChildren(...orderSettingsHits(hits, query, t).map((hit) => createNavigationResult(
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
    )));
    hydrateIcons(results);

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

  const empty = document.createElement('div');
  empty.className = 'settings-shell__navigation-empty';
  empty.hidden = true;

  field.after(status, results, empty);
  wirePageSearch(navigation, { id: 'settings-navigation-search', delay: 0, onQuery: applyFilter });
}

/**
 * THE LIST OF THE LIST-PLUS-DETAIL LAYOUT (S3): all sheets, grouped by area, without an accordion.
 * Up to R10 the sidebar was an accordion with exactly one open area - with three areas and 26 sheets
 * the whole list is shorter than the search for the right disclosure (Apple's System Settings show
 * them open the same way).
 */
export function createNavigation(domains: readonly SettingsDomain[], user: SettingsUser | null | undefined, activeLeaf: SettingsLeaf | null | undefined): HTMLElement {
  const navigation = document.createElement('nav');
  navigation.className = 'settings-shell__navigation';
  navigation.setAttribute('aria-label', t('settings.navigationLabel'));

  for (const domain of domains) {
    const group = document.createElement('section');
    group.className = 'settings-shell__navigation-group';
    group.dataset.domainId = domain.id;
    if (domain.id === activeLeaf?.domainId) {
      group.classList.add('settings-shell__navigation-group--active');
    }

    const heading = document.createElement('h2');
    heading.className = 'settings-shell__navigation-heading';
    heading.id = `settings-navigation-${domain.id}`;
    heading.textContent = t(domain.labelKey);
    group.setAttribute('aria-labelledby', heading.id);

    const list = document.createElement('ul');
    list.className = 'settings-shell__navigation-list';
    for (const entry of settingsSheetsForDomain(domain.id, user)) {
      const item = document.createElement('li');
      item.appendChild(createNavigationLink(entry, activeLeaf));
      list.appendChild(item);
    }

    group.append(heading, list);
    navigation.appendChild(group);
  }

  createNavigationSearch(navigation, domains, user, activeLeaf);
  navigation.prepend(createSheetSkipLink());
  navigation.appendChild(createNavigationIndex(navigation, domains));
  return navigation;
}

/**
 * THE AREAS AS A WAY, WHEN THE LIST OVERFLOWS (R22, D13; Critique a5). 29 entries in three groups:
 * at 1280x800 "Module" stood below the fold, and the sidebar scrolls on its own without a visible bar -
 * it looked complete. No rebuild of the list: at the bottom edge sticks a row with the three group
 * names, a tap scrolls the sidebar to the group, the group at the top is marked. Only while the list
 * overflows and nothing is being searched (settings-shell.css, `--overflowing`).
 */
function createNavigationIndex(navigation: HTMLElement, domains: readonly SettingsDomain[]): HTMLDivElement {
  const index = document.createElement('div');
  index.className = 'settings-shell__navigation-index';
  index.setAttribute('role', 'group');
  index.setAttribute('aria-label', t('search.goTo'));
  const buttons = domains.map((domain) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'settings-shell__navigation-index-item';
    button.dataset.domainId = domain.id;
    button.textContent = t(domain.labelKey);
    button.addEventListener('click', () => {
      const group = navigation.querySelector(`.settings-shell__navigation-group[data-domain-id="${domain.id}"]`);
      if (!group) return;
      const search = navigation.querySelector('.settings-shell__navigation-search');
      const covered = search ? search.getBoundingClientRect().bottom - navigation.getBoundingClientRect().top : 0;
      navigation.scrollTop += group.getBoundingClientRect().top - navigation.getBoundingClientRect().top - Math.max(0, covered);
    });
    return button;
  });
  index.append(...buttons);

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
  return index;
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
function createSheetSkipLink(): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'sr-only settings-shell__skip';
  link.href = '#settings-sheet';
  link.textContent = t('settings.skipToSheet');
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const content = link.closest('.settings-shell')?.querySelector<HTMLElement>('.settings-shell__content');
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
  });
  return link;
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
  // At the bottom the area row sticks (createNavigationIndex) while the list overflows: what it covers counts like the search above.
  const index = navigation.querySelector('.settings-shell__navigation-index');
  const indexBox = index && index.getClientRects().length ? index.getBoundingClientRect() : null;
  const bottom = indexBox ? Math.min(view.bottom, indexBox.top) : view.bottom;
  if (box.top < top) navigation.scrollTop -= (top - box.top) / scale;
  else if (box.bottom > bottom) navigation.scrollTop += (box.bottom - bottom) / scale;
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
