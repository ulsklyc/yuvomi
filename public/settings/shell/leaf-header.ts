/**
 * The head of a settings leaf: the toolbar, the breadcrumb, the leaf header and the module status.
 */
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { MODULE_ICON, moduleIconHTML } from '/nav-icons.ts';
import { KITCHEN_CHILD_IDS } from '../../shell/module-order.ts';
import { isModuleDisabled } from '/shell/modules.ts';
import {
  settingsOverviewUrl,
  settingsLeafLabel,
  settingsLeafDescription,
  type SettingsDomain,
  type SettingsLeaf,
  type SettingsUser,
} from '../registry.ts';
import { createLeafMark, goTo } from './common.ts';
import { filterOverview } from './overview.ts';

// The one place where a module switches on and off (registry.js, modules-active).
const ACTIVE_MODULES_PATH = '/settings/modules/active';

interface ToolbarOptions {
  activeLeaf?: SettingsLeaf | null;
  domain?: SettingsDomain | null;
}

/**
 * The header of the settings is the shared module header (`.page-toolbar`, wired by the router).
 * It knows two states:
 *
 *   ROOT: title + search (on mobile as a search icon, mobile header rule 4).
 *   LEAF: only the way back - Apple's navigation bar with "< Settings".
 *     From 768px the breadcrumb carries the way back, from the split threshold the sidebar;
 *     there settings-shell.css hides the header on sheets.
 *
 * It is rebuilt only on a state change: a typed search survives the deep-link jump within the root.
 */
export function renderToolbar(toolbar: HTMLElement, content: HTMLElement, { activeLeaf, domain }: ToolbarOptions): void {
  if (activeLeaf && domain) {
    const back = settingsOverviewUrl(domain.id);
    // THE MODULE HEADER AS EVERYWHERE ELSE (D8, Critique 2026-10-16). On the desktop there was no header
    // above a sheet - the settings were the only module without a seal and title line, and their sheet
    // started 12px higher than every other module. From 1024px the header now carries the module name
    // (settings-shell.css hides either the way back OR the title, depending on width). No <h1>: on a sheet the
    // sheet title is the one main heading (test:typography); the name here is the shell's location
    // marker, as in every module.
    //
    // THE BAR CARRIES THE LARGE TITLE (R24, E4, Ulas 2026-10-28). On mobile "< Settings" stood alone in
    // a 65px row, below it gear, large title and description - the first card at y180, the rights only
    // reachable at y750. Now ONE row as in the health area: way back, the mark of the SHEET (not the
    // gear) and its name in the large title; the header is single-line (header rule 1a) and stands the
    // same in every scroll state. The name here is picture, the heading stays the sheet's <h1> (mobile
    // in the tree, settings-shell.css) - hence aria-hidden.
    toolbar.dataset.mode = 'leaf';
    toolbar.classList.add('page-toolbar--title-tools');
    draw(toolbar, html`<a class="settings-toolbar__back" href=${safeUrl(back)} aria-label="${t('settings.backToSettings')}" @click=${goTo(back)}
      ><i class="settings-toolbar__back-icon" data-lucide="chevron-left" aria-hidden="true"></i
      ><span class="settings-toolbar__back-label">${t('settings.title')}</span
    ></a
    ><p class="page-toolbar__title settings-toolbar__module-title"
      ><span class="settings-toolbar__module-name">${t('settings.title')}</span
      ><span class="settings-toolbar__leaf-name" aria-hidden="true"
        >${createLeafMark(activeLeaf, 'settings-toolbar__leaf-seal')
        }<span class="settings-toolbar__leaf-label">${settingsLeafLabel(activeLeaf, t)}</span
      ></span
    ></p>`);
    return;
  }

  if (toolbar.dataset.mode === 'root') {
    filterOverview(content, toolbar.querySelector<HTMLInputElement>('#settings-search')?.value);
    return;
  }

  toolbar.dataset.mode = 'root';
  // The root carries only the search icon: on mobile it sits at the end of the title row instead of on
  // its own row (mobile header rule 1a, layout.css).
  toolbar.classList.add('page-toolbar--title-tools');
  draw(toolbar, html`<h1 class="page-toolbar__title">${t('settings.title')}</h1>${foreign(renderPageSearch({
    id: 'settings-search',
    label: t('settings.searchLabel'),
    clearLabel: t('common.searchClear'),
    className: 'settings-toolbar__search page-toolbar__center',
  }))}`);
  wirePageSearch(toolbar, {
    id: 'settings-search',
    delay: 0,
    onQuery: (value) => filterOverview(content, value),
  });
}

export function breadcrumb(domain: SettingsDomain, leaf: SettingsLeaf): Markup {
  const step = (href: string, name: string): Markup => html`<li class="settings-breadcrumb__item"
    ><a class="settings-breadcrumb__link" href=${safeUrl(href)} @click=${goTo(href)}>${name}</a
  ></li
  ><li class="settings-breadcrumb__separator" aria-hidden="true">/</li>`;
  return html`<nav class="settings-breadcrumb" aria-label="${t('settings.breadcrumbLabel')}"
    ><ol class="settings-breadcrumb__list"
      >${step(settingsOverviewUrl(), t('settings.title'))
      }${step(settingsOverviewUrl(domain.id), t(domain.labelKey))
      }<li class="settings-breadcrumb__item settings-breadcrumb__item--current" aria-current="page">${settingsLeafLabel(leaf, t)}</li
    ></ol
  ></nav>`;
}

/**
 * The head of a sheet. `headingId` names its heading for the jump marks, `entering` lets a change
 * between sheets fade (leaf.ts).
 *
 * THE SEAL SITS AT THE TITLE, NOT AT THE WAY BACK (R22, D13; Critique a5). On mobile the gear stood
 * in the header next to "< Settings" - there the header hides the module name, and the seal hung on
 * a word that was no longer there. As in the health area ("< Health", below it seal + large title)
 * the sheet title now carries it; settings-shell.css shows it only where the header does not carry it
 * (below 1024px). The header role (`module-seal--head`) is built only by the shell; this seal names
 * its origin (settings-shell.css) and has the large-title rank. Decoration: the title beside it and the
 * way back already name the module.
 */
export function leafHeader(leaf: SettingsLeaf, user: SettingsUser | null | undefined, headingId: string, entering: boolean): Markup {
  const text = settingsLeafDescription(leaf, t, user);
  // Extension sheets without a manifest description get no empty paragraph.
  return html`<header class="settings-leaf-header${entering ? ' settings-sheet-enter' : ''}"
    ><h1 class="settings-leaf-header__title" id="${headingId}"
      ><span class="module-seal settings-leaf-header__seal" aria-hidden="true">${foreign(moduleIconHTML(MODULE_ICON.settings))}</span
      >${settingsLeafLabel(leaf, t)}</h1
    >${text ? html`<p class="settings-leaf-header__description">${text}</p>` : nothing
  }</header>`;
}

/**
 * Is the module of the sheet on for the household? The kitchen groups four modules together and is on
 * as long as one of them is (as in Active Modules). The router registers its module state
 * (shell/modules.ts) before the first page.
 */
function moduleEnabled(moduleId: string): boolean {
  const disabled = (id: string) => isModuleDisabled(id);
  if (moduleId === 'kitchen') return KITCHEN_CHILD_IDS.some((id) => !disabled(id));
  return !disabled(moduleId);
}

/**
 * THE STATUS LINE OF A MODULE SHEET (S1). Whether a module is on for the household is decided ONLY by
 * Active Modules - up to R10 the switch for rewards stood a second time in the rewards sheet. Here the
 * state stands as a sign for everyone (read-only rule: the state stays, the action drops out), the way
 * to the switch only for admins who may operate it. Overview and settings are locked (never off) and
 * get no line.
 */
export function moduleStatus(leaf: SettingsLeaf, user: SettingsUser | null | undefined): Markup {
  if (!leaf.module || leaf.module === 'dashboard' || leaf.extensionModule) return nothing;
  // A second sheet of the same module (R23 D14, Calendar sync) does not name the state again - and not
  // with its own name.
  if (leaf.moduleStatus === false) return nothing;
  const enabled = moduleEnabled(leaf.module);
  return html`<div class="settings-sheet-status settings-sheet-status--${enabled ? 'on' : 'off'}"
    ><p class="settings-sheet-status__state"
      ><i class="settings-sheet-status__icon" data-lucide="${enabled ? 'circle-check' : 'circle-off'}" aria-hidden="true"></i
      >${t(enabled ? 'settings.moduleStatusOn' : 'settings.moduleStatusOff', { module: settingsLeafLabel(leaf, t) })}</p
    >${user?.role === 'admin'
      ? html`<a class="settings-sheet-status__link" href=${safeUrl(ACTIVE_MODULES_PATH)} @click=${goTo(ACTIVE_MODULES_PATH)}
        >${t('settings.pageActiveModules')
        }<i class="settings-sheet-status__link-icon" data-lucide="chevron-right" aria-hidden="true"></i
      ></a>`
      : nothing
  }</div>`;
}
