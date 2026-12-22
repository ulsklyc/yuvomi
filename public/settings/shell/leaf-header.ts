/**
 * The head of a settings leaf: the toolbar, the breadcrumb, the leaf header and the module status.
 */
import { t } from '/i18n.js';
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
import {
  createIcon,
  createLeafMark,
  hydrateIcons,
  createLink,
} from './common.ts';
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
    const back = createLink(settingsOverviewUrl(domain.id), 'settings-toolbar__back');
    back.setAttribute('aria-label', t('settings.backToSettings'));
    const label = document.createElement('span');
    label.className = 'settings-toolbar__back-label';
    label.textContent = t('settings.title');
    back.append(createIcon('chevron-left', 'settings-toolbar__back-icon'), label);
    // THE MODULE HEADER AS EVERYWHERE ELSE (D8, Critique 2026-10-16). On the desktop there was no header
    // above a sheet - the settings were the only module without a seal and title line, and their sheet
    // started 12px higher than every other module. From 1024px the header now carries the module name
    // (settings-shell.css hides either the way back OR the title, depending on width). No <h1>: on a sheet the
    // sheet title is the one main heading (test:typography); the name here is the shell's location
    // marker, as in every module.
    const moduleTitle = document.createElement('p');
    moduleTitle.className = 'page-toolbar__title settings-toolbar__module-title';
    const moduleName = document.createElement('span');
    moduleName.className = 'settings-toolbar__module-name';
    moduleName.textContent = t('settings.title');
    // THE BAR CARRIES THE LARGE TITLE (R24, E4, Ulas 2026-10-28). On mobile "< Settings" stood alone in
    // a 65px row, below it gear, large title and description - the first card at y180, the rights only
    // reachable at y750. Now ONE row as in the health area: way back, the mark of the SHEET (not the
    // gear) and its name in the large title; the header is single-line (header rule 1a) and stands the
    // same in every scroll state. The name here is picture, the heading stays the sheet's <h1> (mobile
    // in the tree, settings-shell.css) - hence aria-hidden.
    const leafName = document.createElement('span');
    leafName.className = 'settings-toolbar__leaf-name';
    leafName.setAttribute('aria-hidden', 'true');
    const leafLabel = document.createElement('span');
    leafLabel.className = 'settings-toolbar__leaf-label';
    leafLabel.textContent = settingsLeafLabel(activeLeaf, t);
    leafName.append(createLeafMark(activeLeaf, 'settings-toolbar__leaf-seal'), leafLabel);
    moduleTitle.append(moduleName, leafName);
    toolbar.dataset.mode = 'leaf';
    toolbar.classList.add('page-toolbar--title-tools');
    toolbar.replaceChildren(back, moduleTitle);
    hydrateIcons(toolbar);
    return;
  }

  if (toolbar.dataset.mode === 'root') {
    filterOverview(content, toolbar.querySelector<HTMLInputElement>('#settings-search')?.value);
    return;
  }

  const title = document.createElement('h1');
  title.className = 'page-toolbar__title';
  title.textContent = t('settings.title');
  toolbar.dataset.mode = 'root';
  // The root carries only the search icon: on mobile it sits at the end of the title row instead of on
  // its own row (mobile header rule 1a, layout.css).
  toolbar.classList.add('page-toolbar--title-tools');
  toolbar.replaceChildren(title);
  toolbar.insertAdjacentHTML('beforeend', renderPageSearch({
    id: 'settings-search',
    label: t('settings.searchLabel'),
    clearLabel: t('common.searchClear'),
    className: 'settings-toolbar__search page-toolbar__center',
  }));
  wirePageSearch(toolbar, {
    id: 'settings-search',
    delay: 0,
    onQuery: (value) => filterOverview(content, value),
  });
  hydrateIcons(toolbar);
}

export function createBreadcrumb(domain: SettingsDomain, leaf: SettingsLeaf): HTMLElement {
  const breadcrumb = document.createElement('nav');
  breadcrumb.className = 'settings-breadcrumb';
  breadcrumb.setAttribute('aria-label', t('settings.breadcrumbLabel'));

  const list = document.createElement('ol');
  list.className = 'settings-breadcrumb__list';

  const settingsItem = document.createElement('li');
  settingsItem.className = 'settings-breadcrumb__item';
  const settingsLink = createLink(settingsOverviewUrl(), 'settings-breadcrumb__link');
  settingsLink.textContent = t('settings.title');
  settingsItem.appendChild(settingsLink);

  const domainItem = document.createElement('li');
  domainItem.className = 'settings-breadcrumb__item';
  const domainLink = createLink(
    settingsOverviewUrl(domain.id),
    'settings-breadcrumb__link',
  );
  domainLink.textContent = t(domain.labelKey);
  domainItem.appendChild(domainLink);

  const currentItem = document.createElement('li');
  currentItem.className = 'settings-breadcrumb__item settings-breadcrumb__item--current';
  currentItem.textContent = settingsLeafLabel(leaf, t);
  currentItem.setAttribute('aria-current', 'page');

  for (const item of [settingsItem, domainItem, currentItem]) {
    if (list.childElementCount) {
      const separator = document.createElement('li');
      separator.className = 'settings-breadcrumb__separator';
      separator.textContent = '/';
      separator.setAttribute('aria-hidden', 'true');
      list.appendChild(separator);
    }
    list.appendChild(item);
  }

  breadcrumb.appendChild(list);
  return breadcrumb;
}

export function createLeafHeader(leaf: SettingsLeaf, user: SettingsUser | null | undefined): HTMLElement {
  const header = document.createElement('header');
  header.className = 'settings-leaf-header';

  const heading = document.createElement('h1');
  heading.className = 'settings-leaf-header__title';
  // THE SEAL SITS AT THE TITLE, NOT AT THE WAY BACK (R22, D13; Critique a5). On mobile the gear stood
  // in the header next to "< Settings" - there the header hides the module name, and the seal hung on
  // a word that was no longer there. As in the health area ("< Health", below it seal + large title)
  // the sheet title now carries it; settings-shell.css shows it only where the header does not carry it
  // (below 1024px). The header role (`module-seal--head`) is built only by the shell; this seal names
  // its origin (settings-shell.css) and has the large-title rank. Decoration: the title beside it and the
  // way back already name the module.
  const seal = document.createElement('span');
  seal.className = 'module-seal settings-leaf-header__seal';
  seal.setAttribute('aria-hidden', 'true');
  seal.insertAdjacentHTML('beforeend', moduleIconHTML(MODULE_ICON.settings));
  heading.append(seal, settingsLeafLabel(leaf, t));

  header.appendChild(heading);
  // Extension sheets without a manifest description get no empty paragraph.
  const text = settingsLeafDescription(leaf, t, user);
  if (text) {
    const description = document.createElement('p');
    description.className = 'settings-leaf-header__description';
    description.textContent = text;
    header.appendChild(description);
  }
  return header;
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
export function createModuleStatus(leaf: SettingsLeaf, user: SettingsUser | null | undefined): HTMLElement | null {
  if (!leaf.module || leaf.module === 'dashboard' || leaf.extensionModule) return null;
  // A second sheet of the same module (R23 D14, Calendar sync) does not name the state again - and not
  // with its own name.
  if (leaf.moduleStatus === false) return null;
  const enabled = moduleEnabled(leaf.module);
  const row = document.createElement('div');
  row.className = `settings-sheet-status settings-sheet-status--${enabled ? 'on' : 'off'}`;

  const state = document.createElement('p');
  state.className = 'settings-sheet-status__state';
  state.append(
    createIcon(enabled ? 'circle-check' : 'circle-off', 'settings-sheet-status__icon'),
    document.createTextNode(t(enabled ? 'settings.moduleStatusOn' : 'settings.moduleStatusOff', { module: settingsLeafLabel(leaf, t) })),
  );
  row.appendChild(state);

  if (user?.role === 'admin') {
    const link = createLink(ACTIVE_MODULES_PATH, 'settings-sheet-status__link');
    link.append(
      document.createTextNode(t('settings.pageActiveModules')),
      createIcon('chevron-right', 'settings-sheet-status__link-icon'),
    );
    row.appendChild(link);
  }
  return row;
}
