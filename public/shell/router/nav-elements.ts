import { NAV_SECTION, navSectionEntryCounts, navSectionLabelKey } from '/shell/module-order.ts';
import { navItems } from './ports.ts';
import { t } from '/i18n.js';
import { moduleAccentVar } from '/utils/module-accent.ts';
import { moduleIconEl, MODULE_ICON, NAV_ICONS } from '/nav-icons.ts';
import { currentKitchenDestination, mobileFavoriteItems } from './nav-items.ts';
import type { NavItem } from './state.ts';

/** What one entry needs to be drawn. */
type NavEntry = Pick<NavItem, 'path' | 'navHref' | 'label' | 'icon' | 'module' | 'accent' | 'navId'>;
import { followNavLink } from '/shell/nav-links.ts';
import { navLinkActions } from './scroll-ports.ts';
import { getLastKitchenRoute, isKitchenRoute } from '/utils/kitchen-tabs.ts';
import { routerState } from './state.ts';
import { _moduleCounts, moreBadgeEl } from './nav-counts.ts';
import { withUpdateHint, pendingUpdateVersion } from './changelog.ts';

export function sidebarNavItems() {
  const elements: HTMLElement[] = [];
  // Zwei entkoppelte Elemente hinter den Nav-Items (z-index: 0):
  // 1. Die persistente Aktiv-Pille bleibt am aktiven Item verankert — sie wandert
  //    NICHT beim Hover, damit „Du bist hier" beim Erkunden erhalten bleibt.
  // 2. Die zarte Hover-Vorschau folgt Hover/Fokus (leiser, ohne Glas-Blur) und
  //    ist die einzige, die sich beim Zeigen bewegt.
  const indicator = document.createElement('div');
  indicator.className = 'nav-sidebar__indicator';
  indicator.setAttribute('aria-hidden', 'true');
  // Unsichtbar bis zur ersten Platzierung (placeNavIndicator), sonst steht er
  // einen Frame lang auf dem ersten Eintrag.
  indicator.style.opacity = '0';
  elements.push(indicator);

  const hover = document.createElement('div');
  hover.className = 'nav-sidebar__hover';
  hover.setAttribute('aria-hidden', 'true');
  elements.push(hover);

  let kitchenAdded = false;
  let currentSection: number | null = null;
  let currentGroup: HTMLElement | null = null;

  // Die Übersicht (Dashboard) ist die App-Wurzel und sitzt als einzelnes Item
  // ganz oben — ohne „Übersicht"-Sektionsheader über einem „Übersicht"-Item
  // (Stutter). Sie rendert als direktes Kind, ohne Gruppe/Label.
  const HEADERLESS_SECTIONS = new Set<number>([NAV_SECTION.overview]);

  // Jede sichtbare Sektion wird ein role="group" mit aria-labelledby auf ihr Label
  // — so ist die visuelle Gruppierung für Screenreader hörbar (statt verwaister
  // Label-Divs zwischen Links). Items landen im aktuellen Gruppen-Container.
  // Eine Sektion mit nur EINEM Eintrag bekommt keinen Kopf und keine Gruppe
  // (navSectionLabelKey, R19): ihr Eintrag steht direkt in der Liste, mit der
  // Luft einer Gruppe davor (`.nav-item--headerless`, layout.css).
  const items = navItems();
  const entryCounts = navSectionEntryCounts(items.filter((item) => item.module !== 'settings'));
  let headerless = false;
  const startSection = (section: number) => {
    if (section === currentSection) return;
    currentSection = section;
    headerless = false;
    if (HEADERLESS_SECTIONS.has(section)) { currentGroup = null; return; }
    const labelKey = navSectionLabelKey(section, entryCounts.get(section));
    if (!labelKey) { currentGroup = null; headerless = true; return; }
    const labelId = `nav-section-${section}`;
    const label = document.createElement('div');
    label.className = 'nav-section-label';
    label.id = labelId;
    label.textContent = t(labelKey);
    const group = document.createElement('div');
    group.className = 'nav-sidebar__group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', labelId);
    group.appendChild(label);
    elements.push(group);
    currentGroup = group;
  };

  const appendNavEl = (el: HTMLElement) => {
    if (!currentGroup && headerless) el.classList.add('nav-item--headerless');
    if (currentGroup) currentGroup.appendChild(el);
    else elements.push(el);
  };

  items.forEach((item) => {
    // Settings ist gepinnt und gehört zu keiner sichtbaren Sektionsgruppe —
    // der Aufrufer hebt es aus der Liste heraus und hängt es als Geschwister
    // an die Sidebar-Spalte (siehe dort, und layout.css zum entfallenen Rand).
    if (item.module !== 'settings') startSection(item.section!);

    if (item.kitchenGroup) {
      if (!kitchenAdded) {
        appendNavEl(sidebarKitchenEl());
        kitchenAdded = true;
      }
      return;
    }
    const el = navItemEl(item);
    if (item.module === 'settings') {
      // Ans Sidebar-Ende pinnen — über eine explizite Klasse statt
      // ":last-child a". Der Aufrufer erkennt sie und hängt den Eintrag
      // ausserhalb des Scrollers ein.
      el.classList.add('nav-item--pinned-end');
      // DIESELBE PILLE AUCH HIER (Critique 2026-10-16, R18/D6). Der Eintrag
      // liegt ausserhalb des Scrollers, die Pille der Liste erreicht ihn also
      // nie - er trug deshalb noch den alten 3px-Streifen und eine statische
      // Toenung. Jetzt bringt er eine eigene Pille mit (dieselbe Klasse, also
      // dasselbe Material), und positionSidebarIndicator() laesst sie von der
      // Stelle der Listenpille hergleiten.
      const pill = document.createElement('span');
      pill.className = 'nav-sidebar__indicator nav-sidebar__indicator--pinned';
      pill.setAttribute('aria-hidden', 'true');
      pill.style.opacity = '0';
      el.prepend(pill);
      elements.push(el);
      return;
    }
    appendNavEl(el);
  });
  return elements;
}

/* Der Auflöser Modul → Ton steht in `/utils/module-accent.ts`. Er war bis
 * 2026-08-18 hier privat, und deshalb hatte die Modul-Liste der Einstellungen
 * keinen - Begründung dort. Die Aussage bleibt dieselbe: die Küche ist im
 * ROUTING vier Module (vier Einträge in ROUTES mit vier eigenen
 * `module:`-Werten), in NAVIGATION, AKZENT und STATUSBAR aber eines; ein
 * Farbwechsel beim Tabwechsel sendete dieselbe Botschaft wie ein Modulwechsel
 * (Critique 2026-07-29). */

export function navItemEl({ path, navHref, label, icon, module: mod, accent, navId }: NavEntry) {
  const a = document.createElement('a');
  a.href = navHref ?? path;
  a.dataset.route = path;
  a.dataset.navId = navId ?? mod;
  if (navHref) a.dataset.navHref = navHref;
  a.className = 'nav-item';
  a.setAttribute('aria-label', label);
  a.setAttribute('title', label);
  if (accent) a.style.setProperty('--item-module-accent', accent);
  else if (mod) a.style.setProperty('--item-module-accent', moduleAccentVar(mod));
  const iconWrap = document.createElement('div');
  iconWrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  well.appendChild(moduleIconEl(icon!, 'nav-item__icon'));
  iconWrap.appendChild(well);
  const span = document.createElement('span');
  span.className = 'nav-item__label';
  span.textContent = label;
  a.appendChild(iconWrap);
  a.appendChild(span);
  return a;
}

function kitchenNavButtonEl() {
  const kitchenBtn = document.createElement('button');
  kitchenBtn.className = 'nav-item nav-item--kitchen';
  kitchenBtn.id = 'kitchen-btn';
  kitchenBtn.type = 'button';
  kitchenBtn.dataset.navId = 'kitchen';
  // Konstant: EIN Eintrag, EIN Akzent. Vorher folgte er dem aktiven Sub-Tab und
  // wechselte orange → teal → pink → oliv, obwohl der Nutzer das Modul nicht
  // verlassen hat (Critique 2026-07-29).
  kitchenBtn.style.setProperty('--item-module-accent', 'var(--module-kitchen)');
  kitchenBtn.setAttribute('aria-label', t('nav.kitchen'));
  kitchenBtn.setAttribute('title', t('nav.kitchen'));

  const iconWrap = document.createElement('div');
  iconWrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  well.appendChild(moduleIconEl(MODULE_ICON.kitchen!, 'nav-item__icon'));
  iconWrap.appendChild(well);

  const label = document.createElement('span');
  label.className = 'nav-item__label';
  label.textContent = t('nav.kitchen');
  kitchenBtn.append(iconWrap, label);
  kitchenBtn.addEventListener('click', () => {
    const destination = currentKitchenDestination();
    if (destination) followNavLink(destination.path, navLinkActions);
  });
  return kitchenBtn;
}

export function moreNavButtonEl() {
  const moreBtn = document.createElement('button');
  moreBtn.className = 'nav-item nav-item--more';
  moreBtn.id = 'more-btn';
  moreBtn.type = 'button';
  // KEIN --item-module-accent: „Mehr" ist kein Modul, sondern ein Ueberlauf.
  // Hier stand `var(--color-accent)`, gesetzt fuer den Fokusring, den die
  // Eine-Stimme-Regel seither aus der Leiste genommen hat - eine Zeile, die
  // ihren Grund ueberlebt hat. Seit die Zeichen der Leiste ihren Modulton
  // tragen (2026-08-17) waere sie sichtbar falsch: der Ueberlauf saehe aus wie
  // der aktive Tab. Ohne Angabe bleibt er tertiaer, wie die Regel es vorsieht.
  moreBtn.setAttribute('aria-label', t('nav.more'));
  moreBtn.setAttribute('title', t('nav.more'));
  // Öffnet das „Mehr"-Sheet (role=dialog): aria-haspopup kündigt das Popup an,
  // aria-expanded/-controls spiegeln den Offen-Zustand (Audit P3, Sam-Persona).
  moreBtn.setAttribute('aria-haspopup', 'dialog');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.setAttribute('aria-controls', 'more-sheet');

  const iconWrap = document.createElement('div');
  iconWrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  well.appendChild(moduleIconEl('more-horizontal', 'nav-item__icon'));
  iconWrap.appendChild(well);

  const label = document.createElement('span');
  label.className = 'nav-item__label';
  label.textContent = t('nav.more');
  moreBtn.append(iconWrap, label);
  return moreBtn;
}

function mobileDestinationEl(item: NavItem) {
  return item.navId === 'kitchen' ? kitchenNavButtonEl() : navItemEl(item);
}

export function buildBottomNavItems(moreBtn = moreNavButtonEl()) {
  const dashboard = navItems().find((item) => item.module === 'dashboard');
  return [
    ...(dashboard ? [navItemEl({ ...dashboard, navId: 'dashboard' })] : []),
    ...mobileFavoriteItems().map(mobileDestinationEl),
    moreBtn,
  ];
}

export function replaceLucideIcon(container: Element, selector: string, iconName: string) {
  const current = container.querySelector(selector);
  if (!current) return;
  const next = document.createElement('i');
  next.dataset.lucide = iconName;
  const classes = (current.getAttribute('class') || '')
    .split(/\s+/)
    .filter((className) => className && className !== 'lucide' && !className.startsWith('lucide-'));
  next.className = classes.join(' ') || 'nav-item__icon';
  next.setAttribute('aria-hidden', 'true');
  current.replaceWith(next);
  if (window.lucide) window.lucide.createIcons({ el: container });
}

/**
 * Ersetzt ein Nav-Icon (Custom SVG bevorzugt, Lucide als Fallback).
 * Funktioniert sowohl mit <svg>- als auch <i data-lucide>-Elementen.
 */
function replaceNavIcon(container: Element, selector: string, lucideIconName: string) {
  const current = container.querySelector(selector);
  if (!current) return;
  const iconFactory = NAV_ICONS[lucideIconName];
  if (iconFactory) {
    const classes = (current.getAttribute('class') || '')
      .split(/\s+/)
      .filter((cls) => cls && cls !== 'lucide' && !cls.startsWith('lucide-'));
    const svg = iconFactory();
    svg.className.baseVal = classes.join(' ') || 'nav-item__icon';
    current.replaceWith(svg);
  } else {
    replaceLucideIcon(container, selector, lucideIconName);
  }
}

function sidebarKitchenEl() {
  const item = {
    path: getLastKitchenRoute(),
    label: t('nav.kitchen'),
    icon: MODULE_ICON.kitchen,
    module: navItems().find((n) => n.path === getLastKitchenRoute())?.module || 'meals',
    navId: 'kitchen',
  };
  const a = navItemEl(item);
  a.id = 'sidebar-kitchen-nav';
  a.setAttribute('aria-label', kitchenNavAriaLabel(routerState.currentPath));
  a.setAttribute('title', t('nav.kitchen'));
  return a;
}

export function moreItemEl({ path, navHref, label, icon, module: mod, accent, navId }: NavEntry) {
  const a = document.createElement('a');
  a.href = navHref ?? path;
  a.dataset.route = path;
  a.dataset.navId = navId ?? mod;
  if (navHref) a.dataset.navHref = navHref;
  a.className = 'more-item';
  if (accent) a.style.setProperty('--item-module-accent', accent);
  else if (mod) a.style.setProperty('--item-module-accent', moduleAccentVar(mod));
  const well = document.createElement('div');
  // Die Mulde der Seitenleiste (R23, D9), kein Siegel: eine Liste nennt das
  // Ziel, der Vollton gehoert den Absendern. Form und Ton stehen in layout.css.
  well.className = 'more-item__icon-well';
  well.appendChild(moduleIconEl(icon!, 'more-item__icon'));
  const span = document.createElement('span');
  span.className = 'more-item__label';
  span.textContent = label;
  a.appendChild(well);
  a.appendChild(span);

  // Der Zaehlstand kommt spaeter (siehe paintMoreSheetBadges) und nur, wenn es
  // einen gibt. Die Zeile bleibt ohne ihn vollstaendig - ein Badge ist eine
  // Zugabe, kein Bestandteil. Er steht VOR dem Pfeil, wie in iOS.
  const count = _moduleCounts[navId ?? mod] ?? 0;
  if (count > 0) {
    a.appendChild(moreBadgeEl(count));
    a.setAttribute('aria-label', `${label}, ${t('nav.moreBadge', { count })}`);
  }
  const chevron = document.createElement('i');
  chevron.dataset.lucide = 'chevron-right';
  chevron.className = 'more-item__chevron';
  chevron.setAttribute('aria-hidden', 'true');
  a.appendChild(chevron);
  return a;
}

function kitchenSectionLabel(path: string | null) {
  const kitchenItems = navItems().filter((i) => i.kitchenGroup);
  const targetRoute = isKitchenRoute(path) ? path : getLastKitchenRoute();
  return kitchenItems.find((i) => i.path === targetRoute)?.label ?? t('nav.meals');
}

export function kitchenNavAriaLabel(path: string | null) {
  if (isKitchenRoute(path)) {
    return t('nav.kitchenActiveLabel', { section: kitchenSectionLabel(path) });
  }
  // Inaktiv das Ziel offenlegen: der Küche-Tab führt zur zuletzt besuchten
  // Sektion (Meals/Recipes/Shopping). Ohne diese Ansage ist für Screenreader-
  // und Tastatur-Nutzer nicht vorhersagbar, wohin der Tab navigiert.
  return t('nav.kitchenGoLabel', { section: kitchenSectionLabel(path) });
}

/**
 * Aktiven Nav-Link hervorheben und More-Button als aktiv markieren
 * wenn die aktive Route im More-Sheet liegt.
 */
export function setMoreButtonState(moreBtn: HTMLElement, activeSecondary: NavItem | undefined) {
  const inMoreSheet = !!activeSecondary;
  const moreLabel = activeSecondary
    ? t('nav.moreActiveLabel', { section: activeSecondary.label })
    : t('nav.more');

  moreBtn.classList.toggle('nav-item--active', inMoreSheet);
  if (inMoreSheet) {
    moreBtn.setAttribute('aria-current', 'page');
    if (activeSecondary.accent) {
      moreBtn.style.setProperty('--item-module-accent', activeSecondary.accent);
    } else if (activeSecondary.module) {
      moreBtn.style.setProperty('--item-module-accent', moduleAccentVar(activeSecondary.module));
    }
  } else {
    moreBtn.removeAttribute('aria-current');
    // In Ruhe OHNE Modulton: die Angabe faellt weg, und das Zeichen steht
    // tertiaer wie nach `moreNavButtonEl()` (Begruendung dort). Hier stand
    // `var(--color-accent)` - nach jeder Navigation sah der Ueberlauf damit
    // aus wie der aktive Tab, obwohl der Aufbau es richtig machte.
    moreBtn.style.removeProperty('--item-module-accent');
  }

  // Der Änderungsverlauf liegt auf Mobil im „Mehr"-Sheet: steht ein Update an,
  // muss der Name des Buttons das sagen - der Punkt daneben ist aria-hidden.
  moreBtn.setAttribute('aria-label', withUpdateHint(moreLabel, pendingUpdateVersion()));
  moreBtn.setAttribute('title', t('nav.more'));

  const moreBtnLabel = moreBtn.querySelector('.nav-item__label');
  if (moreBtnLabel) moreBtnLabel.textContent = t('nav.more');
  replaceNavIcon(moreBtn, '.nav-item__icon', 'more-horizontal');
}
