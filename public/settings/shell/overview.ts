/**
 * The overview on the settings root: one group per domain with a row per leaf, and its filter.
 */
import { t } from '/i18n.js';
import { searchEmptyEl } from '/utils/empty-state.ts';
import {
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsSectionUrl,
  settingsSheetsForDomain,
  settingsLeafLabel,
  settingsLeafDescription,
  type SettingsDomain,
  type SettingsLeaf,
  type SettingsUser,
} from '../registry.ts';
import {
  createIcon,
  createLeafMark,
  hydrateIcons,
  createLink,
  resetSearchField,
} from './common.ts';

/**
 * ONE GROUPED LIST OF ALL SHEETS - the root of the settings BELOW the split threshold (mobile header
 * rule, 2026-09-26; Critique A7 P1). Above it the same list is the sidebar, and a sheet stands on the
 * right (S3).
 *
 * THE AREA LEVEL NO LONGER EXISTS. A deep link `?view=domain&domain=x` (breadcrumb, way back from a
 * sheet, old bookmarks) lands on the same list, scrolled to the section - on the desktop on the first
 * sheet of the area.
 */
function createOverviewRow(entry: SettingsLeaf, user: SettingsUser | null | undefined): HTMLAnchorElement {
  const link = createLink(entry.path, 'settings-overview__row');
  link.dataset.leafId = entry.id;
  link.appendChild(createLeafMark(entry, 'settings-overview__row-mark'));

  const copy = document.createElement('span');
  copy.className = 'settings-overview__row-copy';

  const label = document.createElement('span');
  label.className = 'settings-overview__row-title';
  label.textContent = settingsLeafLabel(entry, t);

  const description = document.createElement('span');
  description.className = 'settings-overview__row-description';
  description.textContent = settingsLeafDescription(entry, t, user);

  copy.append(label, description);
  link.append(
    copy,
    createIcon('chevron-right', 'settings-overview__row-chevron'),
  );
  return link;
}

/** Id of an area's section - the jump target of the deep links. */
function overviewSectionId(domainId: string): string {
  return `settings-domain-${domainId}`;
}

export function renderOverview(content: HTMLElement, domains: readonly SettingsDomain[], user: SettingsUser | null | undefined): HTMLElement {
  const overview = document.createElement('section');
  overview.className = 'settings-overview';
  overview.setAttribute('aria-label', t('settings.navigationLabel'));

  // Hit count of the header search (live region). Empty and hidden while
  // nothing is searched.
  const status = document.createElement('p');
  status.className = 'settings-overview__status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  overview.appendChild(status);

  for (const domain of domains) {
    const leaves = settingsSheetsForDomain(domain.id, user);
    if (!leaves.length) continue;

    const domainLabel = t(domain.labelKey);
    const section = document.createElement('section');
    section.className = 'settings-overview__section';
    section.id = overviewSectionId(domain.id);
    section.dataset.domainId = domain.id;

    const heading = document.createElement('h2');
    heading.className = 'settings-overview__heading';
    heading.id = `${section.id}-heading`;
    // Without a glyph (R24): the group speaks as in the column and the sidebar,
    // its sheets carry the mark.
    heading.textContent = domainLabel;
    section.setAttribute('aria-labelledby', heading.id);

    const list = document.createElement('div');
    list.className = 'settings-overview__list';
    for (const entry of leaves) list.appendChild(createOverviewRow(entry, user));

    section.append(heading, list);
    overview.appendChild(section);
  }

  // Hits on earlier sheets (today sections) and SINGLE options. Its own section below the sheets,
  // filled only while searching: the row names the hit and below it its sheet; the jump lands on the spot.
  const optionsSection = document.createElement('section');
  optionsSection.className = 'settings-overview__section settings-overview__section--options';
  optionsSection.hidden = true;
  const optionsHeading = document.createElement('h2');
  optionsHeading.className = 'settings-overview__heading';
  optionsHeading.id = 'settings-overview-options-heading';
  optionsHeading.textContent = t('settings.searchOptionsHeading');
  optionsSection.setAttribute('aria-labelledby', optionsHeading.id);
  const optionsList = document.createElement('div');
  optionsList.className = 'settings-overview__list';
  optionsSection.append(optionsHeading, optionsList);
  overview.appendChild(optionsSection);

  overviewUsers.set(overview, user);
  content.replaceChildren(overview);
  return overview;
}

/** User of the rendered root - the search filters by their rights. */
const overviewUsers = new WeakMap<HTMLElement, SettingsUser | null | undefined>();

interface OptionRowOptions {
  leaf: SettingsLeaf;
  href: string;
  label: string;
}

/** Hit on a section or an option: the label, below it its sheet. */
function createOptionRow({ leaf, href, label }: OptionRowOptions): HTMLAnchorElement {
  const link = createLink(href, 'settings-overview__row settings-overview__row--option');
  link.dataset.leafId = leaf.id;
  link.appendChild(createLeafMark(leaf, 'settings-overview__row-mark'));
  const copy = document.createElement('span');
  copy.className = 'settings-overview__row-copy';
  const title = document.createElement('span');
  title.className = 'settings-overview__row-title';
  title.textContent = label;
  const context = document.createElement('span');
  context.className = 'settings-overview__row-context';
  context.textContent = settingsLeafLabel(leaf, t);
  copy.append(title, context);
  link.append(copy, createIcon('chevron-right', 'settings-overview__row-chevron'));
  return link;
}

/**
 * Filters the list of the root by the header search. A section without hits drops out too, so no
 * empty headings remain; the count goes into the live region, an empty result is named by the shared
 * empty state. Searching uses the same function as in the sidebar (searchSettings).
 */
export function filterOverview(content: HTMLElement, value: string | null | undefined): void {
  const overview = content.querySelector<HTMLElement>('.settings-overview');
  if (!overview) return;
  const query = String(value ?? '').trim();
  const hits = searchSettings(query, { user: overviewUsers.get(overview), translate: t });
  const leafIds = new Set<string | undefined>(hits.leaves.map((leaf) => leaf.id));
  const status = overview.querySelector<HTMLElement>('.settings-overview__status');
  for (const section of overview.querySelectorAll<HTMLElement>('.settings-overview__section:not(.settings-overview__section--options)')) {
    let visible = 0;
    for (const row of section.querySelectorAll<HTMLElement>('.settings-overview__row')) {
      const match = !query || leafIds.has(row.dataset.leafId);
      row.hidden = !match;
      if (match) visible += 1;
    }
    section.hidden = visible === 0;
  }

  const optionsSection = overview.querySelector<HTMLElement>('.settings-overview__section--options');
  const ordered = orderSettingsHits(hits, query, t);
  const extra = ordered
    .filter((hit) => hit.kind !== 'leaf')
    .map(({ kind, leaf, section, key, label }) => ({
      leaf,
      label,
      href: kind === 'section' ? settingsSectionUrl(leaf, section!.id) : settingsOptionUrl(leaf, key),
    }));
  if (optionsSection) {
    const list = optionsSection.querySelector<HTMLElement>('.settings-overview__list')!;
    list.replaceChildren(...extra.map(createOptionRow));
    optionsSection.hidden = extra.length === 0;
    hydrateIcons(list);
    // If an option is named like the query and no sheet is (rank, R24), its section stands BEFORE the
    // sheets: "passwort" shows "Passwort aendern" first, not Konto and E-Mail (SMTP), which only matched
    // in their description.
    const firstLeaf = ordered.findIndex((hit) => hit.kind === 'leaf');
    const firstOther = ordered.findIndex((hit) => hit.kind !== 'leaf');
    const optionsFirst = firstOther >= 0 && (firstLeaf < 0 || firstOther < firstLeaf);
    const empty = emptyOf(overview);
    if (optionsFirst) {
      if (status) status.after(optionsSection);
      else overview.prepend(optionsSection);
    } else if (optionsSection.nextElementSibling !== empty) {
      overview.insertBefore(optionsSection, empty);
    }
  }

  if (!status) return;
  const count = hits.leaves.length + extra.length;
  // NO HITS, THE APP'S EMPTY STATE (R24, G6-Einst-P3-5) - as in the sidebar; the count line stays
  // silent, the empty state is the announcement.
  status.hidden = !query || count === 0;
  status.textContent = query && count ? t('settings.searchResults', { count }) : '';
  const empty = emptyOf(overview);
  empty.hidden = !query || count > 0;
  empty.replaceChildren(...(query && !count ? [searchEmptyEl({
    query,
    onReset: () => resetSearchField(document.getElementById('settings-search') as HTMLInputElement | null),
  })] : []));
  if (query && !count) hydrateIcons(empty);
}

/** The place of the empty state at the end of the root (creates it the first time). */
function emptyOf(overview: HTMLElement): HTMLDivElement {
  let empty = overview.querySelector<HTMLDivElement>(':scope > .settings-overview__empty');
  if (!empty) {
    empty = document.createElement('div');
    empty.className = 'settings-overview__empty';
    empty.hidden = true;
    overview.appendChild(empty);
  }
  return empty;
}

/**
 * Scrolls the root to the section of an area (deep link).
 *
 * AFTER THE ROUTER, NOT IN THE RENDER: after a soft navigation the router resets the scroll port only
 * AFTER `update()` (router.js, soft update) - a jump in the render would be undone at once.
 */
export function revealOverviewSection(content: HTMLElement, domainId: string | null | undefined): void {
  if (!domainId) return;
  setTimeout(() => {
    const section = content.querySelector(`#${overviewSectionId(domainId)}`);
    if (section?.isConnected) section.scrollIntoView({ block: 'start' });
  }, 0);
}
