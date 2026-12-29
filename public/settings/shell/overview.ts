/**
 * The overview on the settings root: one group per domain with a row per leaf, and its filter.
 */
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { searchEmptyEl } from '/utils/empty-state.ts';
import {
  searchSettings,
  orderSettingsHits,
  settingsOptionUrl,
  settingsSectionUrl,
  settingsSheetsForDomain,
  settingsLeafLabel,
  settingsLeafDescription,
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

/**
 * ONE GROUPED LIST OF ALL SHEETS - the root of the settings BELOW the split threshold (mobile header
 * rule, 2026-09-26; Critique A7 P1). Above it the same list is the sidebar, and a sheet stands on the
 * right (S3).
 *
 * THE AREA LEVEL NO LONGER EXISTS. A deep link `?view=domain&domain=x` (breadcrumb, way back from a
 * sheet, old bookmarks) lands on the same list, scrolled to the section - on the desktop on the first
 * sheet of the area.
 */
function overviewRow(entry: SettingsLeaf, user: SettingsUser | null | undefined): Markup {
  return html`<a class="settings-overview__row" href=${safeUrl(entry.path)} data-leaf-id="${entry.id}" @click=${goTo(entry.path)}
    >${createLeafMark(entry, 'settings-overview__row-mark')
    }<span class="settings-overview__row-copy"
      ><span class="settings-overview__row-title">${settingsLeafLabel(entry, t)}</span
      ><span class="settings-overview__row-description">${settingsLeafDescription(entry, t, user)}</span
    ></span
    ><i class="settings-overview__row-chevron" data-lucide="chevron-right" aria-hidden="true"></i
  ></a>`;
}

/** Id of an area's section - the jump target of the deep links. */
function overviewSectionId(domainId: string): string {
  return `settings-domain-${domainId}`;
}

/**
 * The section of an area. Its heading has no glyph (R24): the group speaks as in the column and the
 * sidebar, its sheets carry the mark.
 */
function overviewSection(domain: SettingsDomain, user: SettingsUser | null | undefined): Markup | null {
  const leaves = settingsSheetsForDomain(domain.id, user);
  if (!leaves.length) return null;
  const id = overviewSectionId(domain.id);
  return html`<section class="settings-overview__section" id="${id}" data-domain-id="${domain.id}" aria-labelledby="${id}-heading"
    ><h2 class="settings-overview__heading" id="${id}-heading">${t(domain.labelKey)}</h2
    ><div class="settings-overview__list">${leaves.map((entry) => overviewRow(entry, user))}</div
  ></section>`;
}

/**
 * Draws the root. `status` is the hit count of the header search (live region), empty and hidden while
 * nothing is searched. The last section takes the hits on earlier sheets (today sections) and SINGLE
 * options: filled only while searching, the row names the hit and below it its sheet, and the jump lands
 * on the spot.
 */
export function renderOverview(content: HTMLElement, domains: readonly SettingsDomain[], user: SettingsUser | null | undefined): HTMLElement {
  const [overview] = elementsOf(html`<section class="settings-overview" aria-label="${t('settings.navigationLabel')}"
    ><p class="settings-overview__status" role="status" hidden></p
    >${domains.map((domain) => overviewSection(domain, user))
    }<section class="settings-overview__section settings-overview__section--options" aria-labelledby="settings-overview-options-heading" hidden
      ><h2 class="settings-overview__heading" id="settings-overview-options-heading">${t('settings.searchOptionsHeading')}</h2
      ><div class="settings-overview__list"></div
    ></section
  ></section>`);

  overviewUsers.set(overview, user);
  const warmRow = (event: Event) => {
    if (event instanceof PointerEvent && event.button > 0) return;
    const row = (event.target as Element | null)?.closest?.<HTMLElement>('.settings-overview__row');
    if (row?.dataset.leafId) warmSettingsLeaf(row.dataset.leafId, user);
  };
  overview.addEventListener('pointerdown', warmRow, { passive: true });
  overview.addEventListener('focusin', warmRow);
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
function optionRow({ leaf, href, label }: OptionRowOptions): Markup {
  return html`<a class="settings-overview__row settings-overview__row--option" href=${safeUrl(href)} data-leaf-id="${leaf.id}" @click=${goTo(href)}
    >${createLeafMark(leaf, 'settings-overview__row-mark')
    }<span class="settings-overview__row-copy"
      ><span class="settings-overview__row-title">${label}</span
      ><span class="settings-overview__row-context">${settingsLeafLabel(leaf, t)}</span
    ></span
    ><i class="settings-overview__row-chevron" data-lucide="chevron-right" aria-hidden="true"></i
  ></a>`;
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
    draw(list, html`${extra.map(optionRow)}`);
    optionsSection.hidden = extra.length === 0;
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
    [empty] = elementsOf(html`<div class="settings-overview__empty" hidden></div>`) as HTMLDivElement[];
    overview.appendChild(empty);
  }
  return empty;
}

/**
 * Scrolls the root to the section of an area (deep link).
 *
 * AFTER THE ROUTER, NOT IN THE RENDER: after a soft navigation the router resets the scroll port only
 * AFTER `update()` (utils/router-navigate.ts, soft update) - a jump in the render would be undone at once.
 */
export function revealOverviewSection(content: HTMLElement, domainId: string | null | undefined): void {
  if (!domainId) return;
  setTimeout(() => {
    const section = content.querySelector(`#${overviewSectionId(domainId)}`);
    if (section?.isConnected) section.scrollIntoView({ block: 'start' });
  }, 0);
}
