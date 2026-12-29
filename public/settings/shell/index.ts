/**
 * The settings shell: navigation, overview and leaf in one page, the split layout and its watchers.
 */
import { html } from 'lit-html';
import { swapRegion } from '/utils/content-swap.ts';
import { elementsOf } from '/utils/lit-draw.ts';
import { onAiAppsVisibleChange } from '../ai-apps-visibility.ts';
import { resetPreferencesCache } from '../preferences-cache.ts';
import { filterSettingsDomains, findSettingsLeaf, firstSettingsSheet, type SettingsLeaf, type SettingsUser } from '../registry.ts';
import { createNavigation, revealActiveNavigationLink, syncNavigationSheets, updateNavigationActiveState } from './navigation.ts';
import { renderOverview, revealOverviewSection } from './overview.ts';
import { renderToolbar } from './leaf-header.ts';
import { SECTION_WAIT_MS, awaitSections, renderLeafContent, revealSectionsInOrder } from './leaf.ts';

/** The options of renderSettingsShell. */
interface SettingsShellOptions {
  user: SettingsUser | null | undefined;
  leaf?: SettingsLeaf | null;
  view?: string | null;
  domainId?: string | null;
  query?: URLSearchParams;
  incremental?: boolean;
}

/** The user and the domain that decide which sheet is preselected. */
interface PreselectScope {
  user: SettingsUser | null | undefined;
  domainId: string | null;
}

/**
 * LIST + DETAIL FROM THE SPLIT THRESHOLD ON (S3). Whether the sidebar is shown is
 * decided by the CSS (settings-shell.css, `@container settings-surface`), not by this
 * file - like the building block (utils/master-detail.ts): `matchMedia` does not
 * know container queries, and a second threshold here would drift away from the
 * one in the stylesheet. What is asked is the computed display of the sidebar.
 */
function isSplit(shell: Element | null | undefined): boolean {
  const navigation = shell?.querySelector<HTMLElement>(':scope > .settings-shell__navigation');
  return Boolean(navigation?.isConnected) && getComputedStyle(navigation as HTMLElement).display !== 'none';
}

let splitObserver: ResizeObserver | null = null;

/**
 * PRESELECT THE FIRST SHEET (S3, L2): on desktop there is no root list next to the
 * sidebar - that WOULD be the same list twice. Without a sheet in the address the
 * right column therefore shows the first sheet (of the area from
 * `?view=domain&domain=x`, otherwise the account). `replaceState`, no new history
 * entry, no focus change; never on mobile - there the list IS the page.
 */
function preselectSheet(container: HTMLElement, { user, domainId }: PreselectScope): boolean {
  const sheet = firstSettingsSheet(user, domainId);
  if (!sheet) return false;
  history.replaceState({ ...(history.state ?? {}), path: sheet.path }, '', sheet.path);
  renderSettingsShell(container, { user, leaf: sheet, incremental: true })
    .catch((error) => console.error('[Settings] Preselect failed:', error));
  return true;
}

/**
 * If the window gets wider while the root list is showing, the list slides into
 * the sidebar - and a sheet belongs on the right. Conversely the sheet stays: on
 * mobile a sheet with a back link is exactly the push navigation.
 */
function watchSplit(container: HTMLElement, page: HTMLElement, { user, domainId }: PreselectScope): void {
  splitObserver?.disconnect();
  splitObserver = null;
  if (typeof ResizeObserver !== 'function') return;
  splitObserver = new ResizeObserver(() => {
    if (!page.isConnected) {
      splitObserver?.disconnect();
      splitObserver = null;
      return;
    }
    if (page.classList.contains('settings-page--leaf')) return;
    if (isSplit(page.querySelector('.settings-shell'))) preselectSheet(container, { user, domainId });
  });
  splitObserver.observe(page);
}

/**
 * THE SIDEBAR STICKS BELOW THE HEAD, NOT UNDER IT (re-critique 2026-10-16). Since
 * the head on desktop carries the module name (D8), it sticks above the scrollport,
 * 69px tall. The sidebar still stuck at `--space-4`: scrolled, its first 53px lay
 * under the head, at rest it reached 69px below the window, and the active link of
 * a module sheet stood at y=929 of 900 - `revealActiveNavigationLink` only kept it
 * visible in the sidebar, not in the window. Measured rather than taken from a
 * token, as in the inventory: the head wraps in long locales and is a different
 * height below 1024px.
 */
let headObserver: ResizeObserver | null = null;

function watchHeadBlock(page: HTMLElement, toolbar: HTMLElement): void {
  headObserver?.disconnect();
  headObserver = null;
  const sync = () => page.style.setProperty('--settings-head-block', `${toolbar.offsetHeight}px`);
  sync();
  if (typeof ResizeObserver !== 'function') return;
  headObserver = new ResizeObserver(() => {
    if (!page.isConnected) {
      headObserver?.disconnect();
      headObserver = null;
      return;
    }
    sync();
  });
  headObserver.observe(toolbar);
}

/**
 * @param container
 * @param options
 */
export async function renderSettingsShell(container: HTMLElement, {
  user,
  leaf = null,
  view = null,
  domainId = null,
  query = new URLSearchParams(),
  incremental = false,
}: SettingsShellOptions): Promise<void> {
  const domains = filterSettingsDomains(user);
  const activeLeaf = leaf?.path ? findSettingsLeaf(leaf.path, user) : null;

  // Incremental: if a shell is already mounted, the page header and the sidebar
  // stay - we only swap the active state and the detail area.
  const existingShell = incremental ? container.querySelector<HTMLElement>('.settings-shell') : null;
  let shell: HTMLElement;
  let content: HTMLElement;

  if (existingShell) {
    shell = existingShell;
    content = shell.querySelector<HTMLElement>('.settings-shell__content')!;
    const navigation = shell.querySelector<HTMLElement>('.settings-shell__navigation');
    // Before the marking: the entry of an unlisted sheet goes once it is left.
    if (navigation) syncNavigationSheets(navigation, user, activeLeaf);
    updateNavigationActiveState(navigation, activeLeaf);
  } else {
    // Fresh shell: the shared preferences cache applies to exactly one settings visit.
    resetPreferencesCache();

    // Header and body are siblings: the header is full-bleed and pads itself via
    // --page-inline-pad (#577), the body carries the same edge. The page is the
    // container the split threshold measures against.
    const navigation = createNavigation(domains, user, activeLeaf);
    const [page] = elementsOf(html`<div class="settings-page"
      ><div class="page-toolbar settings-shell-header"></div
      ><div class="settings-page__body"
        ><div class="settings-shell"
          >${navigation}<div class="settings-shell__content" id="settings-sheet"></div
        ></div
      ></div
    ></div>`);
    const toolbar = page.querySelector<HTMLElement>('.settings-shell-header')!;
    shell = page.querySelector<HTMLElement>('.settings-shell')!;
    content = page.querySelector<HTMLElement>('.settings-shell__content')!;
    container.replaceChildren(page);
    watchHeadBlock(page, toolbar);
    requestAnimationFrame(() => revealActiveNavigationLink(navigation));
    onAiAppsVisibleChange(() => {
      if (navigation.isConnected) syncNavigationSheets(navigation, user, findSettingsLeaf(window.location.pathname, user));
    });
  }

  const page = shell.closest<HTMLElement>('.settings-page');
  const wasLeaf = Boolean(page?.classList.contains('settings-page--leaf'));
  // Mark the level (title hierarchy, header). On drill-down only IN the transition
  // (Critique R21): before, the mark already stood in the old picture.
  const markLeaf = () => page?.classList.toggle('settings-page--leaf', Boolean(activeLeaf));
  // DRILL-DOWN WITH DIRECTION (Critique R18, motion). Without the sidebar the
  // overview is the page and a sheet one level deeper - the change was a hard cut
  // (measured on mobile: 0 animations, the soft-update branch of the router starts
  // no View Transition). Going in, the sheet comes from the side of the page you
  // are going to (+1), going back the overview comes from the other side (-1); the
  // helper mirrors in RTL and under reduced motion keeps only the fade. Next to the
  // sidebar (split) there is no level: there the leaf-change fade from
  // renderLeafContent applies. The first build comes with the page fade of the router.
  const drill = existingShell && !isSplit(shell) && wasLeaf !== Boolean(activeLeaf)
    ? (activeLeaf ? 1 : -1)
    : 0;
  if (!drill) markLeaf();
  const toolbar = page?.querySelector<HTMLElement>(':scope > .page-toolbar');

  const focusDomain = view === 'domain'
    ? domains.find((entry) => entry.id === domainId)
    : null;
  // The root on desktop: first sheet instead of a second list (S3).
  if (!activeLeaf && page && isSplit(shell) && preselectSheet(container, { user, domainId: focusDomain?.id ?? null })) return;

  const leafDomain = activeLeaf
    ? domains.find((entry) => entry.id === activeLeaf.domainId)
    : null;
  if (activeLeaf && !leafDomain) {
    console.error(
      `[Settings] Cannot render ${activeLeaf.id}: domain "${activeLeaf.domainId}" is not available.`,
    );
  }

  if (activeLeaf && leafDomain) {
    // Header first: the way back stands before the sheet has loaded.
    // The motion hangs on the CARRIER and starts before loading: the synchronous
    // part of renderLeafContent places header and sheet in this same tick, so the
    // sheet glides in with its scaffolding, not only after the sections.
    //
    // SINCE R19 WITH THE OLD PICTURE (swapRegion, utils/content-swap.ts): going in,
    // the sheet slides over the overview; going back, it slides out. Before, only
    // the new picture came in 8px from the edge, and the old level was simply gone.
    // The synchronous part runs in the transition, loading afterwards as before.
    //
    // SINCE R21 WITHOUT AN INTERMEDIATE PICTURE: the new picture waits for the sheet
    // (at most FIRST_RENDER_WAIT_MS, swapRegion), and the header fades in place
    // (`fade`). Before, the first frame already showed "< Settings" above the
    // overview, cut to two lines.
    if (drill) {
      let loading: Promise<void> | null = null;
      await swapRegion(content, () => {
        markLeaf();
        if (toolbar) renderToolbar(toolbar, content, { activeLeaf, domain: leafDomain });
        let firstReady: Promise<void> | null = null;
        loading = renderLeafContent(content, activeLeaf, leafDomain, user, query, {
          onFirstSection: (ready) => { firstReady = ready; },
        });
        return firstReady ?? loading;
      }, { direction: drill, fade: toolbar });
      await loading;
      return;
    }
    if (toolbar) renderToolbar(toolbar, content, { activeLeaf, domain: leafDomain });
    await renderLeafContent(content, activeLeaf, leafDomain, user, query);
    return;
  }
  const paintOverview = () => {
    renderOverview(content, domains, user);
    if (toolbar) renderToolbar(toolbar, content, {} as Parameters<typeof renderToolbar>[2]);
  };
  if (drill) {
    await swapRegion(content, () => {
      markLeaf();
      paintOverview();
    }, { direction: drill, fade: toolbar });
  } else paintOverview();
  revealOverviewSection(content, focusDomain?.id);
  if (page) watchSplit(container, page, { user, domainId: focusDomain?.id ?? null });
}

/** Only for tests (test-settings-navigation.js). */
export const __test = { awaitSections, SECTION_WAIT_MS, revealActiveNavigationLink, renderLeafContent, revealSectionsInOrder };
