/**
 * The content of a settings leaf: its sections, the skeleton while they load, and their reveal in order.
 */
import { t } from '/i18n.js';
import { moduleApp } from '/shell/module-app.ts';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { renderSkeletonList, placeSkeletonUntilContent } from '/utils/skeleton.ts';
import { createRetryState } from '../components.ts';
import { watchLeafForms } from '../dirty-guard.ts';
import { loadSettingsSection, settingsSheetSections, type SettingsDomain, type SettingsLeaf, type SettingsSection, type SettingsUser } from '../registry.ts';
import { hydrateIcons } from './common.ts';
import { breadcrumb, leafHeader, moduleStatus } from './leaf-header.ts';
import { revealSettingsOption, sheetSectionId, revealSheetSection, sheetJump, wireSheetJump, syncJumpLabels } from './reveal.ts';

// Below this threshold a leaf feels instant; a skeleton would only flash there.
const SKELETON_DELAY_MS = 120;

/**
 * So long the shell waits at most for the sections of a leaf before it returns.
 * The router holds its navigation lock during a soft update until
 * renderSettingsShell resolves: a hanging section (push without a service worker,
 * re-critique 2026-09-28, A7 P1-2) would have taken EVERY further navigation down
 * that path. The leaf still finishes, just in the background.
 */
export const SECTION_WAIT_MS = 4000;

/**
 * Waits for all sections, but at most SECTION_WAIT_MS. `onSettled` runs exactly
 * once, as soon as ALL are in - without a hang therefore still before the return,
 * as before.
 * @param pending
 * @param onSettled
 */
export function awaitSections(pending: Promise<unknown>[], onSettled: () => void): Promise<void> {
  const settled = Promise.allSettled(pending).then(() => onSettled());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, SECTION_WAIT_MS); });
  return Promise.race([settled, cap]).finally(() => clearTimeout(timer));
}

/**
 * Renders ONE section into its carrier. An error stays in the section: if the
 * calendar sync fails, the event defaults above it still stand (before, a sheet
 * was one section and the error took the whole sheet along).
 */
async function renderSheetSection(host: HTMLElement, section: SettingsSection, user: SettingsUser | null | undefined, query: URLSearchParams | undefined): Promise<void> {
  const loadAndRender = async ({ focusRetry = false }: { focusRetry?: boolean } = {}): Promise<void> => {
    // Before the load: the toast belongs to the settings, whatever is open once the module is here.
    const own = section.extension ? { app: moduleApp() } : {};
    try {
      const module = await loadSettingsSection(section);
      if (typeof module.render !== 'function') throw new TypeError('Settings leaf must export render()');
      host.replaceChildren();
      await module.render(host, { user, query, section: section.scope, ...own });
      hydrateIcons(host);
      // Every finished section pulls its jump mark along - also one that only
      // arrives after the leaf's wait has run out.
      syncJumpLabels(host.closest?.<HTMLElement>('.settings-leaf'));
    } catch (error) {
      console.error(`[Settings] Failed to render ${section.id}:`, error);
      const retryState = createRetryState({
        message: t('settings.loadError'),
        onRetry: () => loadAndRender({ focusRetry: true }),
      });
      host.replaceChildren(retryState);
      hydrateIcons(host);
      if (focusRetry) {
        const retryButton = retryState.querySelector<HTMLButtonElement>('.settings-retry-state__button');
        requestAnimationFrame(() => {
          if (retryButton?.isConnected && host.contains(retryButton)) {
            retryButton.focus({ preventScroll: true });
          }
        });
      }
    }
  };
  await loadAndRender();
}

/**
 * ONE SHEET PER MODULE (S1): status line, then the sections "For me", then
 * "For the household". Each section is an earlier sheet with its own loader and
 * renders into its own carrier - the same endpoints, the same keys, only another
 * place. The scope headings stand only on module sheets: in the account everything
 * is mine, in the household everything belongs to the household, and the heading
 * only sawed off room there.
 */
export async function renderLeafContent(
  content: HTMLElement,
  leaf: SettingsLeaf,
  domain: SettingsDomain,
  user: SettingsUser | null | undefined,
  query: URLSearchParams | undefined,
  { onFirstSection }: { onFirstSection?: (ready: Promise<void>) => void } = {},
): Promise<void> {
  // Only pull the focus along if it already lay in the settings (click in the
  // sidebar, breadcrumb, search hit, back/forward). A preselection without a
  // gesture (S3) takes it from nobody.
  const page = content.closest('.settings-page');
  const quiet = !page?.contains(document.activeElement);
  // THE LEAF CHANGE FADES (R14, A7 P3): it used to cut hard, while every other
  // change in the app cross-faded. Only a CHANGE counts - the first build comes
  // with the page fade of the router. The new nodes carry the class, so the
  // animation runs anew on each change (settings-shell.css).
  const swapping = Boolean(content.querySelector(':scope > .settings-leaf'));
  const sections = settingsSheetSections(leaf, user);
  const scopes = ['mine', 'household']
    .map((scope) => ({ scope, inScope: sections.filter((section) => section.scope === scope) }))
    .filter(({ inScope }) => inScope.length);
  // SCOPE HEADINGS ONLY WHERE THERE ARE TWO SCOPES (R19, Critique 2026-10-16:
  // "stacked headings"). A module sheet with only ONE scope still carried them -
  // "For the household" above "Meal plan" above "Visible meals": three heads, of
  // which the top one distinguished nothing. Whether a sheet belongs entirely to
  // the household is already said by the status line above it.
  const scoped = Boolean(leaf.module) && new Set(sections.map((section) => section.scope)).size > 1;
  const headingId = `settings-sheet-title-${leaf.id}`;

  const carriers = (inScope: readonly SettingsSection[]): Markup => html`${inScope.map((section) => html`<div class="settings-sheet-section"
    id="${sheetSectionId(section.id)}" data-section-id="${section.id}" data-part=${section.props?.part || nothing} data-pending></div>`)}`;
  const scopeBlock = (scope: string, inScope: readonly SettingsSection[]): Markup => {
    const titleId = `settings-scope-${leaf.id}-${scope}`;
    return html`<section class="settings-scope settings-scope--${scope}" aria-labelledby="${titleId}" data-pending
      ><h2 class="settings-scope__title" id="${titleId}">${t(scope === 'mine' ? 'settings.scopeMine' : 'settings.scopeHousehold')}</h2
      >${carriers(inScope)}</section>`;
  };

  // The mobile way back is not here, but in the sticky head (renderToolbar): as a
  // text link in the content it scrolled away with the content.
  // The leaf header is rendered centrally from the registry (prio 5/B1): the
  // sections deliver only content now.
  // The leaf change loads modules and then their data. aria-busy applies at once;
  // the skeleton comes only after a short delay, so that a leaf from the module
  // cache does not flash briefly.
  draw(content, html`${breadcrumb(domain, leaf)}${leafHeader(leaf, user, headingId, swapping)
  }<div class="settings-leaf${swapping ? ' settings-sheet-enter' : ''}" aria-busy="true"
    >${moduleStatus(leaf, user)}${sheetJump(leaf, user, headingId)
    }${scopes.map(({ scope, inScope }) => (scoped ? scopeBlock(scope, inScope) : carriers(inScope)))}</div>`);
  const heading = content.querySelector<HTMLElement>('.settings-leaf-header__title')!;
  const leafContainer = content.querySelector<HTMLElement>(':scope > .settings-leaf')!;
  const jump = leafContainer.querySelector<HTMLElement>('.settings-sheet-jump');
  wireSheetJump(leafContainer);

  // The carriers stand in the order the scopes were drawn.
  const drawn = scopes.flatMap(({ inScope }) => inScope);
  const hosts = [...leafContainer.querySelectorAll<HTMLElement>('.settings-sheet-section')]
    .map((host, at): [HTMLElement, SettingsSection] => [host, drawn[at]]);

  // The skeleton clears itself as soon as a section has content - also when the
  // section hangs its content BEHIND the skeleton instead of replacing the carrier
  // (critique R19, placeSkeletonUntilContent).
  const reveal = revealSectionsInOrder(hosts.map(([host]) => host), leafContainer);
  const skeletonTimer = setTimeout(reveal.placeSkeleton, SKELETON_DELAY_MS);

  const finishLeaf = () => {
    clearTimeout(skeletonTimer);
    reveal.all();
    // If the leaf only finished after a change, another one is already standing:
    // then neither focus nor the form guard for a detached leaf.
    if (!leafContainer.isConnected) return;
    leafContainer.removeAttribute('aria-busy');
    levelScopedHeadings(leafContainer);
    syncJumpLabels(leafContainer);
    jump?.classList.remove('settings-sheet-jump--pending');
    watchLeafForms(leafContainer);
    hydrateIcons(content);

    // A search hit ends at the option, a redirect at the section, otherwise the
    // heading of the leaf - unless the leaf was preselected (S3): then the focus
    // stays where it was, as with every preselection without a gesture.
    heading.tabIndex = -1;
    if (revealSettingsOption(leafContainer, query?.get?.('option'))) return;
    if (revealSheetSection(leafContainer, query?.get?.('section'))) return;
    if (quiet) return;
    requestAnimationFrame(() => {
      if (!leafContainer.contains(document.activeElement)) heading.focus({ preventScroll: true });
    });
  };
  // Start the first section immediately so header + first screen render inside the
  // transition callback; on multi-section sheets without a deep-link target, defer
  // later sections until after the first paint (`rAF` -> next task) so their imports
  // and API handlers do not merge into the drill-down frame (#2359).
  // Only the drill-down waits for the first section alone. Every other way in waits for the
  // whole leaf, inside a page change that draws no frame until then, and a hidden tab draws none.
  const deferLater = Boolean(onFirstSection) && document.visibilityState !== 'hidden'
    && !(query?.get?.('section') || query?.get?.('option'));
  const pending = hosts.map(([host, section], index) => {
    const run = () => renderSheetSection(host, section, user, query).finally(() => reveal.done(host));
    if (index === 0 || !deferLater) return run();
    return new Promise<void>((resolve) => {
      const start = () => {
        setTimeout(() => {
          if (!leafContainer.isConnected) {
            resolve();
            return;
          }
          run().then(resolve, resolve);
        }, 0);
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(start);
      else start();
    });
  });
  if (pending.length > 0) onFirstSection?.(pending[0]);
  // Not blocking: a hanging section holds neither the shell nor the router's
  // navigation lock (see SECTION_WAIT_MS).
  await awaitSections(pending, finishLeaf);
  // After the wait the marks stand in any case, if need be with the fallback name
  // of a section that is still loading - and every section stands in the flow, a
  // hanging one with its own skeleton.
  clearTimeout(skeletonTimer);
  reveal.all({ skeletons: true });
  jump?.classList.remove('settings-sheet-jump--pending');
}

/**
 * A SECTION APPEARS WHOLE AND IN THE ORDER OF THE LEAF (Critique R22, D4). The
 * carriers stood empty in the sheet and filled up as their data arrived: every
 * finished section pushed the ones below it away (cold start on mobile: members
 * CLS 0.25, calendar 0.53, health 0.20; desktop calendar 0.13). Now a carrier lies
 * there until its render() is done AND all carriers above it stand, outside the
 * flow (`[data-pending]`, settings-shell.css: absolute, invisible, full width - it
 * measures itself during the build as it does in the flow). Appearing can thus
 * only be what lies under everything visible, and nothing visible moves.
 * A scope block follows its first carrier. The skeleton stands at the edge to the
 * first waiting carrier and is a NEW node at each step - a moved skeleton would
 * itself be a jump.
 *
 * @param hosts carriers in document order
 * @param leafContainer
 */
export function revealSectionsInOrder(hosts: HTMLElement[], leafContainer: HTMLElement) {
  const finished = new Set<HTMLElement>();
  let next = 0;
  let skeleton: Element | null = null;
  let skeletonDue = false;
  const show = (host: HTMLElement) => {
    delete host.dataset.pending;
    const group = host.parentElement;
    if (group && group !== leafContainer) delete group.dataset.pending;
  };
  const frontier = () => {
    skeleton?.remove();
    skeleton = null;
    const host = hosts[next];
    if (!skeletonDue || !host) return;
    const group = host.parentElement;
    const anchor = group && group !== leafContainer && group.dataset.pending !== undefined ? group : host;
    anchor.insertAdjacentHTML('beforebegin', renderSkeletonList({ rows: 2, lines: 3 }));
    skeleton = anchor.previousElementSibling;
  };
  return {
    done(host: HTMLElement) {
      finished.add(host);
      if (hosts[next] !== host) return;
      while (next < hosts.length && finished.has(hosts[next])) show(hosts[next++]);
      frontier();
    },
    placeSkeleton() {
      skeletonDue = true;
      frontier();
    },
    all({ skeletons = false } = {}) {
      skeletonDue = false;
      frontier();
      for (; next < hosts.length; next += 1) {
        const host = hosts[next];
        show(host);
        if (skeletons && !finished.has(host)) placeSkeletonUntilContent(host, renderSkeletonList({ rows: 2, lines: 3 }));
      }
    },
  };
}

/**
 * THE LEVEL FOLLOWS THE DEPTH (R16, step ladder of the settings sheet).
 *
 * The sections of a leaf bring their titles as <h2>/<h3> - right, as long as they
 * stand directly under the leaf. In a leaf WITH scopes ("For me" / "For the
 * household", one <h2> each) they stand one level deeper: in the calendar sheet
 * "Appointments" stood twice as an <h2>, on the same level as the scope that
 * tells them apart. `aria-level` sets the level in the tree without the 65
 * section templates having to know their tag; the size for it lives in
 * typography.css. Sections rebuild after saving - the observer follows.
 */
let scopedHeadingObserver: MutationObserver | null = null;

function levelScopedHeadings(leafContainer: HTMLElement): void {
  scopedHeadingObserver?.disconnect();
  scopedHeadingObserver = null;
  if (!leafContainer?.querySelector?.('.settings-scope')) return;
  const apply = () => {
    for (const el of leafContainer.querySelectorAll('.settings-scope .settings-section__title:not([aria-level])')) {
      el.setAttribute('aria-level', '3');
    }
    for (const el of leafContainer.querySelectorAll('.settings-scope .settings-card__title:not([aria-level])')) {
      el.setAttribute('aria-level', '4');
    }
  };
  apply();
  if (typeof MutationObserver !== 'function') return;
  scopedHeadingObserver = new MutationObserver(apply);
  scopedHeadingObserver.observe(leafContainer, { childList: true, subtree: true });
}
