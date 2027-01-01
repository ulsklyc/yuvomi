import { routerState, SIDEBAR_COLLAPSED_KEY, shellState } from './state.ts';
import { t } from '/i18n.js';
import { brandMarkSvg } from '/utils/brand-mark.ts';
import { getAppName, updateBranding } from './branding.ts';
import { glideSidebar } from '/utils/sidebar-glide.ts';
import { applySidebarCollapsed } from './nav-items.ts';
import { replaceLucideIcon, sidebarNavItems, navItemEl, buildBottomNavItems } from './nav-elements.ts';
import { splitPinnedNavItems } from '/utils/sidebar-pinned.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { wireFabDockingBoundary } from './fab-dock.ts';
import { positionSidebarIndicator } from './nav-indicator.ts';
import { searchShortcutLabel, isApplePlatform, initKeyboardShortcuts } from './shortcuts.ts';
import { sidebarAccountEl } from './sidebar-account.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { navItems, buildMoreSheetBody, initSearch } from './ports.ts';
import { setOverlayInteractive } from './focus.ts';
import { TOAST_SURFACES } from '/utils/toast-surface.ts';
import { BULK_PILL_LAYER } from '/utils/bulk-pill.ts';
import { watchToastPlacement } from '/utils/toast-placement.ts';
import { observeNavCapsule } from './viewport.ts';
import { wireNavLinks } from '/shell/nav-links.ts';
import { navLinkActions } from './scroll-ports.ts';
import { prefetchRoute, warmPrimaryRoutes } from './page-loader.ts';
import { prefetchPathOf } from '/utils/router-navigate.ts';
import { initMoreSheet } from './more-sheet.ts';
import { initOfflineBanner } from './offline.ts';

/** Baut den Beobachter der Toast-Lage ab (#1160); je Shell-Aufbau einer. */
let _stopToastPlacement: (() => void) | null = null;

/** The logo row of the sidebar: brand mark, name and the two tools. */
function sidebarLogoEl(isDisplayShell: boolean) {
  const sidebarLogo = document.createElement('div');
  sidebarLogo.className = 'nav-sidebar__logo';

  // Die Bildmarke kommt aus EINER Quelle (utils/brand-mark.ts) - dieselbe wie
  // auf den Zugangsseiten, in beiden Themes dieselbe.
  const logomark = document.createElement('div');
  logomark.className = 'nav-sidebar__logomark';
  logomark.setAttribute('aria-hidden', 'true');
  logomark.insertAdjacentHTML('beforeend', brandMarkSvg());
  sidebarLogo.appendChild(logomark);

  const sidebarBrandText = document.createElement('div');
  sidebarBrandText.className = 'nav-sidebar__brand-text';
  const sidebarLogoSpan = document.createElement('span');
  sidebarLogoSpan.className = 'nav-sidebar__brand-name';
  sidebarLogoSpan.textContent = getAppName();
  // KEINE VERSION UNTER DER WORTMARKE (R14, A1 P3-7): sie stand dauerhaft da
  // und sagte in jeder Sitzung dasselbe. Wer sie sucht, findet sie in den
  // Neuigkeiten (aktuelle Version) und im Blatt System.
  sidebarBrandText.append(sidebarLogoSpan);
  sidebarLogo.appendChild(sidebarBrandText);

  // DIE LOGO-ZEILE TRAEGT SUCHE UND EINKLAPPEN (Critique 2026-09-26, P1-2).
  //
  // Beide standen in eigenen 40px-Zeilen unter dem Logo, und zusammen mit
  // dem Fuss (Hilfe, Aenderungen, Abmelden: 104px) blieben auf 1440x900 580px
  // fuer 750px Module - Geburtstage, Gesundheit und Budget lagen unter der
  // Falz, auf 1280x800 rund 270px. Apples Mac-Seitenleiste stellt dieselben
  // zwei Werkzeuge als Icons neben den Titel; die Suche nennt ihr Kuerzel im
  // Namen (⌘K / Ctrl+K, dazu weiter `/`).
  //
  // Kein data-route an beiden: Delegation und Aktiv-Pille ignorieren sie.
  const sidebarLogoActions = document.createElement('div');
  sidebarLogoActions.className = 'nav-sidebar__logo-actions';
  // Die Suche greift ueber alle Module und ist fuer ein Wandtablett nicht
  // freigegeben (`search` steht nicht in DISPLAY_SCOPES) - sie antwortete dort
  // mit 403. Ein Knopf, der nur scheitern kann, gehoert nicht an die Wand.
  if (!isDisplayShell) {
    const sidebarSearch = document.createElement('button');
    sidebarSearch.type = 'button';
    sidebarSearch.className = 'nav-sidebar__tool nav-sidebar__search';
    const searchLabel = `${t('nav.search')} (${searchShortcutLabel()})`;
    sidebarSearch.setAttribute('aria-label', searchLabel);
    sidebarSearch.setAttribute('title', searchLabel);
    sidebarSearch.setAttribute('aria-keyshortcuts', `${isApplePlatform() ? 'Meta' : 'Control'}+K /`);
    const searchIcon = document.createElement('i');
    searchIcon.dataset.lucide = 'search';
    searchIcon.setAttribute('aria-hidden', 'true');
    sidebarSearch.appendChild(searchIcon);
    sidebarSearch.addEventListener('click', () => shellState._openSearch?.());
    sidebarLogoActions.appendChild(sidebarSearch);
  }
  const sidebarToggle = sidebarToggleEl();
  sidebarToggle.classList.add('nav-sidebar__tool');
  sidebarLogoActions.appendChild(sidebarToggle);
  sidebarLogo.appendChild(sidebarLogoActions);
  return sidebarLogo;
}

/** Collapses and expands the sidebar; the choice stays on this device. */
function sidebarToggleEl() {
  const sidebarToggle = document.createElement('button');
  sidebarToggle.type = 'button';
  sidebarToggle.className = 'nav-sidebar__toggle';
  const _sidebarInitCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  sidebarToggle.setAttribute('aria-label', _sidebarInitCollapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse'));
  sidebarToggle.setAttribute('title', _sidebarInitCollapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse'));
  const _toggleIcon = document.createElement('i');
  _toggleIcon.dataset.lucide = _sidebarInitCollapsed ? 'panel-left-open' : 'panel-left-close';
  _toggleIcon.setAttribute('aria-hidden', 'true');
  sidebarToggle.appendChild(_toggleIcon);
  sidebarToggle.addEventListener('click', (event) => {
    const nowCollapsed = !document.documentElement.classList.contains('sidebar-collapsed');
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, nowCollapsed ? '1' : '0');
    // Ein Layout, die Kanten gleiten per View Transition (utils/sidebar-glide.ts).
    // Zeigersperre und Blur gehoeren in denselben Wechsel: ohne sie hielten
    // Hover-Ausklappen und `:focus-within` die Tafel im neuen Bild breit.
    glideSidebar(() => {
      applySidebarCollapsed(nowCollapsed);
      if (event.detail > 0) {
        document.documentElement.classList.toggle('sidebar-collapse-pointer-lock', nowCollapsed);
      }
      // Pointer clicks leave the toggle focused, which immediately re-expands the
      // collapsed rail via .nav-sidebar:focus-within. Blur only for pointer-driven
      // activation so keyboard users keep the expected focus behavior.
      if (nowCollapsed && event.detail > 0) sidebarToggle.blur();
    });
    const lbl = nowCollapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse');
    sidebarToggle.setAttribute('aria-label', lbl);
    sidebarToggle.setAttribute('title', lbl);
    replaceLucideIcon(sidebarToggle, 'i[data-lucide]', nowCollapsed ? 'panel-left-open' : 'panel-left-close');
  });
  return sidebarToggle;
}

/** The hover preview behind the entries of the sidebar. */
function wireHoverPreview(sidebarItems: HTMLElement) {
  // Zarte Hover-Vorschau — bewegt das separate `__hover`-Element (NICHT die
  // Aktiv-Pille) für Maus (hover) UND Tastatur (focus). Auf dem aktiven Item
  // wird nichts gezeigt: die Aktiv-Pille steht dort bereits.
  const previewHover = (item: Element) => {
    const hov = sidebarItems.querySelector<HTMLElement>('.nav-sidebar__hover');
    if (!hov) return;
    if (item.getAttribute('aria-current') === 'page') { hov.style.opacity = '0'; return; }
    const cr = sidebarItems.getBoundingClientRect();
    const ir = item.getBoundingClientRect();
    // Vorschau (44px) vertikal im Item zentrieren — aus realen Höhen, token-unabhängig
    const centerOffset = (ir.height - hov.getBoundingClientRect().height) / 2;
    hov.style.transform = `translateY(${ir.top - cr.top + sidebarItems.scrollTop + centerOffset}px)`;
    hov.style.opacity = '1';
  };
  const hideHover = () => {
    const hov = sidebarItems.querySelector<HTMLElement>('.nav-sidebar__hover');
    if (hov) hov.style.opacity = '0';
  };
  sidebarItems.addEventListener('mouseover', (ev) => {
    const item = (ev.target as Element).closest('.nav-item');
    if (item) previewHover(item);
  });
  sidebarItems.addEventListener('mouseleave', hideHover);
  // Tastatur-Fokus treibt dieselbe Vorschau; verlässt der Fokus die Liste, wird
  // sie ausgeblendet. Die Aktiv-Pille bleibt die ganze Zeit am aktiven Item.
  sidebarItems.addEventListener('focusin', (ev) => {
    const item = (ev.target as Element).closest('.nav-item');
    if (item) previewHover(item);
  });
  sidebarItems.addEventListener('focusout', (ev) => {
    if (!sidebarItems.contains(ev.relatedTarget as Node | null)) hideHover();
  });
}

/** The sidebar: logo row, modules, the pinned entry and the account row. */
function sidebarEl(isDisplayShell: boolean) {
  const sidebar = document.createElement('nav');
  sidebar.className = 'nav-sidebar';
  sidebar.setAttribute('aria-label', t('nav.main'));

  const sidebarItems = document.createElement('div');
  sidebarItems.className = 'nav-sidebar__items nav-sidebar__items--liquid';
  // Kein role="list": die Kinder sind Sektions-Gruppen (role="group") + das
  // gepinnte Settings-Item, keine listitems. Die <nav>-Hülle trägt die
  // Navigations-Semantik, die Gruppen die Sektions-Struktur.
  // DER GEPINNTE EINTRAG STEHT AUSSERHALB DES SCROLLERS (Critique 2026-08-10).
  //
  // Die Absicht gab es schon: `nav-item--pinned-end` plus `margin-top: auto`.
  // Nur braucht ein Auto-Rand FREIEN RAUM - er wirkt also genau dann nicht,
  // wenn er gebraucht wird. Gemessen auf 1280x720: scrollHeight 666 in
  // clientHeight 448, und die Einstellungen lagen 218px unter der Falz,
  // zusammen mit dem Budget - beides Module, die PRODUCT.md ausdruecklich als
  // Desktop-Sitzung nennt. Eine Regel, die nur im unkritischen Fall greift, ist
  // dieselbe stille Zusicherung wie eine Fade-Maske, die zeigt, dass es
  // weitergeht, ohne dass man hinkaeme.
  //
  // Als Geschwister der Liste sitzt er immer am Fuss, ohne Auto-Rand: die
  // Sidebar ist eine Flex-Spalte, und was nicht im Scroller liegt, scrollt
  // nicht weg. Strukturell ist das ohnehin der richtige Ort - die Einstellungen
  // sind Systemebene, kein Modul unter Modulen.
  // Dieselbe Teilung wie im Neuaufbau (utils/sidebar-pinned.ts, #2324).
  const { listed: listedSidebarItems, pinned: pinnedSidebarItems } = splitPinnedNavItems(sidebarNavItems());
  sidebarItems.append(...listedSidebarItems);

  // Scroll-Affordanz (Audit F-01): weiche Fade-Anrisse oben/unten, sobald die
  // Liste überläuft — der Scrollbalken ist bewusst versteckt, ohne Anriss waren
  // Einträge unterhalb der Falte (Budget/Gesundheit/Einstellungen) unsichtbar.
  wireScrollFade(sidebarItems, { axis: 'y' });

  wireHoverPreview(sidebarItems);

  const syncSidebarIndicator = () => {
    requestAnimationFrame(() => positionSidebarIndicator());
  };
  // Seit dem Nav-Polish 2026-10-15 stehen die Zeilen eingeklappt und
  // ausgeklappt auf derselben Hoehe (Sektionslabels behalten ihre Zeile).
  // Das Nachziehen der Aktiv-Pille bleibt als Sicherung, falls sich die
  // Zeilen beim Auf- und Zuklappen doch einmal verschieben.
  sidebar.addEventListener('mouseenter', syncSidebarIndicator);
  sidebar.addEventListener('mouseleave', syncSidebarIndicator);
  sidebar.addEventListener('focusin', syncSidebarIndicator);
  sidebar.addEventListener('focusout', syncSidebarIndicator);
  sidebar.addEventListener('mouseleave', () => {
    document.documentElement.classList.remove('sidebar-collapse-pointer-lock');
  });

  sidebar.appendChild(sidebarLogoEl(isDisplayShell));
  sidebar.appendChild(sidebarItems);

  // Der gepinnte Eintrag steht zwischen Liste und Fuss-Aktionen: er IST eine
  // Route (data-route, Aktiv-Pille) und gehoert damit nicht zu den Aktionen
  // darunter, aber auch nicht mehr in den Scroller darueber.
  pinnedSidebarItems.forEach((el) => sidebar.appendChild(el));

  // HILFE, AENDERUNGEN UND ABMELDEN STEHEN HINTER DEM AVATAR (Critique
  // 2026-09-26, P1-2). Als Fussleiste kosteten sie 104px Hoehe fuer drei
  // Handgriffe, die man selten braucht - genau die Hoehe, die den Modulen auf
  // Laptop-Hoehen fehlte. Das Konto-Menue ist das geteilte popover-menu (Rollen,
  // Pfeiltasten, Esc und Fokusrueckgabe wie im Werkzeugmenue der Dokumente);
  // die Zeile selbst nennt, WER angemeldet ist, was die Leiste vorher nirgends
  // sagte.
  sidebar.appendChild(sidebarAccountEl({ isDisplayShell }));
  installPopoverMenus(sidebar);

  if (window.lucide) window.lucide.createIcons({ el: sidebar });
  return sidebar;
}

/** The backdrop and the more sheet of the bottom bar. */
function moreSheetEls() {
  const backdrop = document.createElement('div');
  backdrop.className = 'more-backdrop';
  backdrop.id = 'more-backdrop';
  backdrop.setAttribute('aria-hidden', 'true');

  const moreSheet = document.createElement('div');
  moreSheet.className = 'more-sheet';
  moreSheet.id = 'more-sheet';
  moreSheet.setAttribute('role', 'dialog');
  moreSheet.setAttribute('aria-modal', 'true');
  moreSheet.setAttribute('aria-label', t('nav.more'));
  // Der Toast-Stapel weicht dem offenen Blatt ganz (utils/toast-placement.ts,
  // YIELD_SELECTOR): er landete sonst auf Griff und Suche.
  moreSheet.dataset.toastYield = '';
  setOverlayInteractive(moreSheet, false);
  const dragHandle = document.createElement('div');
  dragHandle.className = 'more-sheet__handle';
  dragHandle.setAttribute('aria-hidden', 'true');
  moreSheet.insertAdjacentElement('afterbegin', dragHandle);

  const moreSearchBar = document.createElement('button');
  moreSearchBar.type = 'button';
  moreSearchBar.className = 'more-sheet__search';
  moreSearchBar.id = 'more-sheet-search';
  moreSearchBar.setAttribute('aria-label', t('search.placeholder'));
  const moreSearchIcon = document.createElement('i');
  moreSearchIcon.dataset.lucide = 'search';
  moreSearchIcon.className = 'more-sheet__search-icon';
  moreSearchIcon.setAttribute('aria-hidden', 'true');
  const moreSearchPlaceholder = document.createElement('span');
  moreSearchPlaceholder.className = 'more-sheet__search-placeholder';
  moreSearchPlaceholder.textContent = t('search.placeholder');
  moreSearchBar.appendChild(moreSearchIcon);
  moreSearchBar.appendChild(moreSearchPlaceholder);
  moreSheet.appendChild(moreSearchBar);

  // Hinweis + App-Launcher-Grid + System-Cluster. Geteilte Logik mit
  // rebuildNavigation() (Sprachwechsel / Modul-Toggle) — sonst driften die
  // zwei Render-Pfade auseinander.
  moreSheet.append(...buildMoreSheetBody());
  return { backdrop, moreSheet };
}

/** The search palette; initSearch() wires it. */
function searchOverlayEl() {
  const searchOverlay = document.createElement('div');
  searchOverlay.className = 'search-overlay';
  searchOverlay.id = 'search-overlay';
  searchOverlay.setAttribute('role', 'dialog');
  searchOverlay.setAttribute('aria-modal', 'true');
  searchOverlay.setAttribute('aria-label', t('search.title'));
  setOverlayInteractive(searchOverlay, false);
  const searchHeader = document.createElement('div');
  searchHeader.className = 'search-overlay__header';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'search-overlay__input';
  searchInput.id = 'search-input';
  searchInput.placeholder = t('search.placeholder');
  searchInput.setAttribute('aria-label', t('search.title'));
  const searchClose = document.createElement('button');
  searchClose.className = 'search-overlay__close';
  searchClose.id = 'search-close';
  searchClose.type = 'button';
  searchClose.setAttribute('aria-label', t('common.close'));
  const closeIcon = document.createElement('i');
  closeIcon.dataset.lucide = 'x';
  closeIcon.className = 'search-overlay__close-icon';
  closeIcon.setAttribute('aria-hidden', 'true');
  searchClose.appendChild(closeIcon);
  searchHeader.appendChild(searchInput);
  const searchResults = document.createElement('div');
  searchResults.className = 'search-overlay__results';
  searchResults.id = 'search-results';
  // Panel-Wrapper: auf Mobile transparent + bildschirmfüllend (Sheet bleibt
  // unverändert), am Desktop die zentrierte Command-Palette (~640px, Glas-Karte
  // über geblurtem Scrim). Das Overlay selbst ist nur noch die Scrim-Ebene.
  const searchPanel = document.createElement('div');
  searchPanel.className = 'search-overlay__panel';
  searchPanel.appendChild(searchHeader);
  searchPanel.appendChild(searchResults);
  // TASTENHINWEISE (Critique R21, Persona Alex): die Palette ist eine Combobox
  // (Pfeile markieren, Enter oeffnet, Esc schliesst), aber nichts sagte es -
  // wer sie mit ⌘K oeffnet, kennt den Weg, wer sie anklickt, nicht. Eine
  // ruhige Fusszeile in der Tastenform der Kuerzel-Hilfe (`.shortcut-kbd`).
  // Nur fuer die Augen (`aria-hidden`): Screenreader hoeren die Bedienung
  // schon aus der Combobox-Rolle. Ohne feinen Zeiger blendet layout.css sie aus.
  const searchHints = document.createElement('div');
  searchHints.className = 'search-overlay__hints';
  searchHints.setAttribute('aria-hidden', 'true');
  const searchKeys: [string[], string][] = [[['\u2191', '\u2193'], t('search.hintMove')], [['\u21b5'], t('search.hintOpen')], [['Esc'], t('common.close')]];
  for (const [keys, label] of searchKeys) {
    const hint = document.createElement('span');
    hint.className = 'search-overlay__hint';
    for (const key of keys) {
      const kbd = document.createElement('kbd');
      kbd.className = 'shortcut-kbd';
      kbd.textContent = key;
      hint.appendChild(kbd);
    }
    hint.append(label);
    searchHints.appendChild(hint);
  }
  searchPanel.appendChild(searchHints);
  // Sr-only Live-Region: sagt „Suche läuft…" und die Trefferzahl an, damit der
  // debounced Fetch für Screenreader nicht als Stille verpufft (Critique P1).
  // Die sichtbaren Skeletons tragen aria-hidden; die Semantik lebt hier.
  const searchStatus = document.createElement('p');
  searchStatus.className = 'sr-only';
  searchStatus.id = 'search-status';
  searchStatus.setAttribute('role', 'status');
  searchStatus.setAttribute('aria-live', 'polite');
  searchPanel.appendChild(searchStatus);
  // Schließen NACH den Treffern im DOM (visuell absolut oben rechts). Die
  // Treffer selbst stehen nicht mehr in der Tab-Folge: das Feld ist eine
  // Combobox, Pfeile markieren und Enter oeffnet (utils/palette-combobox.ts);
  // Tab fuehrt vom Feld zum Schliessen, Esc bleibt der schnelle Ausstieg.
  searchPanel.appendChild(searchClose);
  searchOverlay.appendChild(searchPanel);
  return searchOverlay;
}

/** The zone above the bottom bar: the bulk pill and both toast stacks. */
function bottomStackEl() {
  // Die Namen kommen aus utils/toast-surface.ts - derselbe Ort, an dem sie
  // gesucht werden. Die Begründung steht dort.
  const toastContainerPolite = document.createElement('div');
  toastContainerPolite.className = 'toast-container';
  toastContainerPolite.id = TOAST_SURFACES.polite;
  toastContainerPolite.setAttribute('aria-live', 'polite');

  const toastContainerAssertive = document.createElement('div');
  toastContainerAssertive.className = 'toast-container';
  toastContainerAssertive.id = TOAST_SURFACES.assertive;
  toastContainerAssertive.setAttribute('aria-live', 'assertive');

  // Wohnort der Sammelaktions-Pille (utils/bulk-pill.ts). Sie steht ZUERST im
  // Stapel und damit über den Toasts: die Spalte ist unten verankert, also
  // bleibt der Toast an seinem Platz und die Pille weicht ihm nach oben aus.
  // Der mit der Frist bewegt sich nicht.
  const bulkPillLayerEl = document.createElement('div');
  bulkPillLayerEl.className = 'bulk-pill-layer';
  bulkPillLayerEl.id = BULK_PILL_LAYER;

  // DIE UNTERE SHELL-ZONE IST EIN STAPEL, KEIN ÜBEREINANDER. Beide
  // Toast-Container standen bis hierher einzeln auf demselben `bottom` und
  // hätten sich gegenseitig verdeckt, sobald eine höfliche und eine bestimmte
  // Meldung zusammentrafen; die Pille wäre die dritte auf derselben Stelle
  // gewesen. Als Kinder einer Spalte stapeln sie sich stattdessen.
  const bottomStack = document.createElement('div');
  bottomStack.className = 'shell-bottom-stack';
  bottomStack.append(bulkPillLayerEl, toastContainerPolite, toastContainerAssertive);
  return bottomStack;
}

/**
 * App-Shell mit Navigation einmalig aufbauen (nach erstem Login).
 */
export function renderAppShell(container: HTMLElement) {
  // Somebody is signed in: what was said for the sign-in page is done with.
  window.dispatchEvent(new CustomEvent('yuvomi:session-start'));
  // Gast und Display teilen sich die schmale Navigation: beide sind
  // Nicht-Mitglieder mit einer festen, kleinen Erlaubnis, und beide haben
  // nichts von Mehr-Menue, Suchleiste und System-Reihe. Was sie
  // UNTERSCHEIDET, steht in navItems() - die Liste, nicht das Geruest.
  const isGuest = routerState.currentUser?.access_scope === 'split_guest';
  const isDisplayShell = routerState.currentUser?.access_scope === 'display';
  const isMinimalNav = isGuest || isDisplayShell;
  const skipLink = document.createElement('a');
  skipLink.href = '#main-content';
  skipLink.className = 'sr-only';
  skipLink.textContent = t('common.skipToContent');

  const sidebar = sidebarEl(isDisplayShell);

  // Einmal je Shell: das Andocken des FABs nimmt einen Wechsel der
  // 1024px-Grenze auch ohne Navigation zur Kenntnis (Rotation).
  wireFabDockingBoundary();

  const main = document.createElement('main');
  main.className = 'app-content';
  main.id = 'main-content';
  main.tabIndex = -1;

  // Wohnort des Page-FAB, außerhalb des Scrollports (#634). Der Knopf gehört
  // inhaltlich zur Seite, aber nicht in den scrollenden Container - Begründung
  // an `.fab-layer` in layout.css und an adoptPageFab().
  const fabLayer = document.createElement('div');
  fabLayer.className = 'fab-layer';
  fabLayer.id = 'fab-layer';

  const bottomNav = document.createElement('nav');
  bottomNav.className = 'nav-bottom';
  bottomNav.setAttribute('aria-label', t('nav.navigation'));
  const bottomItems = document.createElement('div');
  bottomItems.className = 'nav-bottom__items';
  if (isMinimalNav) {
    navItems().forEach((item) => bottomItems.appendChild(navItemEl(item)));
  }

  let sheet: ReturnType<typeof moreSheetEls> | null = null;

  if (!isMinimalNav) {
    bottomItems.replaceChildren(...buildBottomNavItems());
    sheet = moreSheetEls();
  }

  bottomNav.appendChild(bottomItems);

  // Gleitender Tab-Indikator — Geschwister von bottomItems, überlebt replaceChildren auf items
  if (!isMinimalNav) {
    const tabIndicator = document.createElement('div');
    tabIndicator.className = 'nav-bottom__indicator';
    tabIndicator.setAttribute('aria-hidden', 'true');
    tabIndicator.style.opacity = '0';
    bottomNav.appendChild(tabIndicator);
  }

  const searchOverlay = searchOverlayEl();
  const bottomStack = bottomStackEl();

  const routeAnnouncer = document.createElement('div');
  routeAnnouncer.id = 'route-announcer';
  routeAnnouncer.className = 'sr-only';
  routeAnnouncer.setAttribute('aria-live', 'polite');
  routeAnnouncer.setAttribute('aria-atomic', 'true');

  // `bottomStack` steht VOR der Nav und nicht am Ende der Shell (Critique
  // 2026-08-13). Die Pille darin ist eine Bedienung für die Liste, die gerade
  // darüber steht - in der Tabfolge lag sie aber hinter der Liste, hinter dem
  // FAB, hinter der Nav und hinter dem unsichtbaren Suchfeld: gemessen Station
  // 47 von 49 auf /contacts. Wer eine Zeile abhakt und die Aktion mit der
  // Tastatur erreichen will, tabbte durch die ganze Seite. Jetzt ist es 27.
  //
  // NICHT weiter nach vorn, obwohl die Pille inhaltlich zur Liste gehört: die
  // FAB-Schicht muss laut #634 unmittelbar zwischen Scrollport und Nav hängen,
  // und ein Guard prüft genau diese Nachbarschaft. Zwischen FAB und Nav ist der
  // erste Platz, der beide Zusagen hält.
  //
  // Sichtbar ändert das nichts: der Stapel ist `position: fixed` und trägt
  // `--z-toast`, seine Lage kommt aus der Regel, nicht aus der Reihenfolge.
  const shellNodes: HTMLElement[] = [skipLink, sidebar, main, fabLayer, bottomStack, bottomNav];
  if (sheet) shellNodes.push(sheet.backdrop, sheet.moreSheet);
  shellNodes.push(searchOverlay, routeAnnouncer);
  container.replaceChildren(...shellNodes);
  // Der Stapel weicht den Knoepfen offener Dialoge aus (#1160, Begruendung in
  // utils/toast-placement.ts). Ein neuer Shell-Aufbau baut einen neuen Stapel,
  // also geht der Beobachter des alten mit.
  _stopToastPlacement?.();
  _stopToastPlacement = watchToastPlacement(bottomStack);
  // Die Kapsel ist ein NEUER Knoten; der Beobachter des Tab-Indikators haengt
  // sonst am verworfenen (siehe observeNavCapsule weiter unten).
  observeNavCapsule();
  applySidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1');
  updateBranding(routerState.currentPath || '/');

  // Klicks auf alle Nav-Links, auch auf die, die rebuildNavigation() spaeter
  // baut (Begruendung in shell/nav-links.ts).
  wireNavLinks([sidebar, bottomNav, sheet?.moreSheet], navLinkActions);

  // Prefetch auf Absicht: Hover (Desktop) und Pointer-Press (feuert vor dem
  // Klick, deckt Touch ab) wärmen Modul + CSS des Ziels vor. Delegation über
  // bubblende Events (mouseover/pointerdown) — pointerenter würde nicht bubbeln.
  const prefetchFromEvent = (e: Event) => {
    const el = (e.target as Element).closest?.<HTMLElement>('[data-route]');
    // Die Query faellt fuer BEIDE Quellen weg (#1821): eine Inhaltszeile
    // traegt ihr Ziel samt Query in `data-route` (`/shopping?list=7`,
    // `/calendar?open=..`), und `prefetchRoute` findet Routen nur am Pfad.
    if (el) prefetchRoute(prefetchPathOf(el.dataset));
  };
  container.addEventListener('mouseover', prefetchFromEvent);
  container.addEventListener('pointerdown', prefetchFromEvent);

  const openSearch = initSearch(container);
  shellState._openSearch = openSearch;
  initMoreSheet(container, openSearch);
  initOfflineBanner();
  initKeyboardShortcuts();

  // Hauptnavigation im Leerlauf vorwärmen — die erste Modulnavigation soll
  // ohne Kaltstart-Wasserfall auskommen.
  warmPrimaryRoutes();
}
