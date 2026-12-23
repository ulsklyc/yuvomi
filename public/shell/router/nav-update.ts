import { navMinimizer } from './viewport.ts';
import { topLevelSection, updateBranding } from './branding.ts';
import { currentKitchenDestination, secondaryMobileItems } from './nav-items.ts';
import { isKitchenRoute } from '/utils/kitchen-tabs.ts';
import { t } from '/i18n.js';
import { kitchenNavAriaLabel, setMoreButtonState, sidebarNavItems, moreNavButtonEl, buildBottomNavItems } from './nav-elements.ts';
import { positionSidebarIndicator, positionTabIndicator } from './nav-indicator.ts';
import { navBadgeRoutes, setNavBadge, applyNavBadges } from '/utils/nav-badges.ts';
import { syncSidebarAccount, syncSidebarTools, buildMoreSheetBody } from './ports.ts';
import { placeSidebarNavItems } from '/utils/sidebar-pinned.ts';
import { routerState } from './state.ts';
import type { ShellUser } from './state.ts';
import { applyUpdateBadge } from './changelog.ts';
import { navigate } from '/shell/navigation.ts';
import { noteZoneDecision } from '/utils/household-zone-hint.ts';

export function updateNav(rawPath: string | null, opts?: { instant?: boolean }) {
  // Ein neuer Ort beginnt oben - mit ausgefahrener Kapsel (R19).
  navMinimizer?.expand();
  // EINE SEKTION JE ZIEL, an jedem Aufruf (Critique R19). Die Navigation
  // reicht `topLevelSection()` schon herein, der Neuaufbau der Leiste
  // (rebuildNavigation, nach Sprache, Modulen oder dem Nachladen der
  // Erweiterungen beim Kaltstart) aber den rohen Pfad: auf
  // /settings/personal/notifications fand "Mehr" dann kein Ziel und stand
  // ohne Aktivzustand da. Idempotent - ein schon gekuerzter Pfad bleibt.
  const path = topLevelSection(rawPath);
  const kitchenDestination = currentKitchenDestination();
  document.querySelectorAll<HTMLElement>('[data-route]').forEach((el) => {
    if (el.dataset.navId === 'kitchen' && kitchenDestination) {
      el.dataset.route = kitchenDestination.path;
      if (el.tagName === 'A') (el as HTMLAnchorElement).href = kitchenDestination.path;
    }
    el.removeAttribute('aria-current');
    const isActiveKitchenDestination = el.dataset.navId === 'kitchen' && isKitchenRoute(path);
    if (el.dataset.route === path || isActiveKitchenDestination) {
      el.setAttribute('aria-current', 'page');
    }
  });

  const kitchenNavBtn = document.querySelector('#kitchen-btn');
  if (kitchenNavBtn) {
    const isKitchen = isKitchenRoute(path);
    kitchenNavBtn.classList.toggle('nav-item--active', isKitchen);
    // Der Akzent ist konstant (--module-kitchen, in kitchenNavButtonEl gesetzt)
    // und wird hier nicht mehr je aktivem Sub-Tab nachgezogen.
    if (isKitchen) {
      kitchenNavBtn.setAttribute('aria-current', 'page');
    } else {
      kitchenNavBtn.removeAttribute('aria-current');
    }

    const kitchenBtnLabel = kitchenNavBtn.querySelector('.nav-item__label');
    if (kitchenBtnLabel) kitchenBtnLabel.textContent = t('nav.kitchen');
    kitchenNavBtn.setAttribute('aria-label', kitchenNavAriaLabel(path));
    kitchenNavBtn.setAttribute('title', t('nav.kitchen'));
  }

  const sidebarKitchenNav = document.querySelector('#sidebar-kitchen-nav');
  if (sidebarKitchenNav) {
    const isKitchen = isKitchenRoute(path);
    if (isKitchen) {
      sidebarKitchenNav.setAttribute('aria-current', 'page');
    } else {
      sidebarKitchenNav.removeAttribute('aria-current');
    }
    sidebarKitchenNav.setAttribute('aria-label', kitchenNavAriaLabel(path));
    sidebarKitchenNav.setAttribute('title', t('nav.kitchen'));
  }

  const moreBtn = document.querySelector<HTMLElement>('#more-btn');
  if (moreBtn) {
    const activeSecondary = secondaryMobileItems().find((item) => (
      item.navId === 'kitchen' ? isKitchenRoute(path) : item.path === path
    ));
    setMoreButtonState(moreBtn, activeSecondary);
  }

  // NUR, WAS NOCH NICHT GEZEICHNET IST (Critique R22-F, F2.1). Der Lauf ueber
  // `#app` nahm jedes schon gezeichnete `<svg data-lucide>` noch einmal
  // (lucide-scope.js waehlt `[data-lucide]`) - im Seitentausch also auch das
  // ganze Skelett der neuen Seite, Zeichen fuer Zeichen geklont. Gezeichnet
  // werden muessen nur die Platzhalter `<i>`, die die Navigation neu setzt.
  if (window.lucide) {
    const navRoot = document.getElementById('app');
    if (navRoot) {
      for (const node of navRoot.querySelectorAll('i[data-lucide]')) window.lucide.createIcons({ el: node });
    } else {
      window.lucide.createIcons();
    }
  }

  // IM TAUSCH SPRINGT DIE PILLE (Critique R22, D1): dort ruft der Seitenwechsel
  // updateNav auf, und der neue Inhalt steht im naechsten gezeichneten Frame.
  // Ein rAF liefe erst in diesem Frame und die Pille glitte danach noch; sie
  // gehoert aber an ihr Ziel, wenn der Inhalt da ist - nicht vorher, nicht danach.
  if (opts?.instant) {
    positionSidebarIndicator(true);
    positionTabIndicator(true);
    return;
  }
  requestAnimationFrame(() => {
    positionSidebarIndicator();
    positionTabIndicator();
  });
}

// Session abgelaufen: der Listener steht in utils/router-navigate.ts
// (createNavigate), der forgetSessionState() oben ruft und entscheidet, ob es
// zur Anmeldung geht (#1945).

// Navigation komplett neu rendern (z.B. nach Sprach- oder Modul-Toggle-Änderung).
// Behält Bottom-Bar-Buttons (Kitchen, More) und More-Sheet-Handle/Suche bei.
/**
 * Ein Ziel ist aus der Navigation verschwunden (Modul abgeschaltet oder
 * ausgeblendet): seine Zahl geht mit.
 *
 * Sonst lebt sie beim Wiedereinschalten wieder auf - und fuer das Inventar
 * heilt sich das nicht von selbst, weil `/dashboard` fuer dieses Modul keinen
 * Zaehler liefert: der alte Stand stuende dort, bis jemand die Seite besucht.
 */
function dropBadgesForRemovedRoutes() {
  for (const route of navBadgeRoutes()) {
    if (!document.querySelector(`.nav-sidebar [data-route="${route}"], .nav-bottom [data-route="${route}"]`)) {
      setNavBadge(route, 0);
    }
  }
}

export function rebuildNavigation({ updateLabels = true }: { updateLabels?: boolean } = {}) {
  const skipLink     = document.querySelector('.sr-only[href="#main-content"]');
  const navSidebar   = document.querySelector('.nav-sidebar');
  const navSidebarItems = document.querySelector<HTMLElement>('.nav-sidebar__items');
  const navBottom    = document.querySelector('.nav-bottom');
  const bottomItems  = document.querySelector('.nav-bottom__items');
  const moreSheet    = document.querySelector('#more-sheet');
  const moreBtnLabel = document.querySelector('#more-btn .nav-item__label');

  if (updateLabels) {
    if (skipLink)     skipLink.textContent = t('common.skipToContent');
    if (navSidebar)   navSidebar.setAttribute('aria-label', t('nav.main'));
    if (navBottom)    navBottom.setAttribute('aria-label', t('nav.navigation'));
    if (moreBtnLabel) moreBtnLabel.textContent = t('nav.more');
    syncSidebarAccount();
    syncSidebarTools();
  }

  if (navSidebarItems) {
    // replaceChildren recria toda a árvore da navegação (por exemplo, após
    // replaceChildren baut die Navigation komplett neu (Routenwechsel, Sprache,
    // Modulliste) und der Browser setzt die Scroll-Position dabei auf 0 zurück.
    // Ohne Sicherung sprang die Liste bei jedem Rebuild an den Anfang und das
    // Auto-Scroll unten riss sie sofort wieder zum aktiven Item — sichtbar als
    // Springen zwischen erstem und letztem Eintrag.
    const previousScrollTop = navSidebarItems.scrollTop;
    // Liste in den Scroller, Einstellungen dahinter - ueber denselben Helfer
    // wie der Erstaufbau. Hier lag der gepinnte Eintrag einmal mit im
    // Scroller, waehrend der alte daneben stehen blieb: „Einstellungen"
    // zweimal nach jedem Modul-Schalter (#2324).
    placeSidebarNavItems(navSidebarItems as Parameters<typeof placeSidebarNavItems<HTMLElement>>[0], sidebarNavItems());
    // Die Spalte, nicht nur der Scroller: der gepinnte Eintrag steht daneben.
    if (window.lucide) window.lucide.createIcons({ el: navSidebar ?? navSidebarItems });
    requestAnimationFrame(() => {
      navSidebarItems.scrollTop = Math.min(
        previousScrollTop,
        Math.max(0, navSidebarItems.scrollHeight - navSidebarItems.clientHeight),
      );
      positionSidebarIndicator();
    });
  }
  if (bottomItems) {
    const moreBtn = bottomItems.querySelector<HTMLButtonElement>('#more-btn') ?? moreNavButtonEl();
    bottomItems.replaceChildren(...buildBottomNavItems(moreBtn));
    requestAnimationFrame(() => positionTabIndicator());
  }
  if (moreSheet) {
    const handle = moreSheet.querySelector('.more-sheet__handle')!;
    const searchBar = moreSheet.querySelector('#more-sheet-search');
    if (searchBar) {
      const placeholder = searchBar.querySelector('.more-sheet__search-placeholder');
      if (placeholder) placeholder.textContent = t('search.placeholder');
      searchBar.setAttribute('aria-label', t('search.placeholder'));
    }
    // Handle + Suchleiste bewahren (Event-Wiring); Body über die geteilte
    // Funktion neu bauen — identisch zu renderAppShell().
    moreSheet.replaceChildren(handle, ...(searchBar ? [searchBar] : []), ...buildMoreSheetBody());
    if (window.lucide) window.lucide.createIcons({ el: moreSheet });
  }

  // Kein Verdrahten hier: die Klicks haengen an den Containern (wireNavLinks in
  // renderAppShell), die der Neuaufbau stehen laesst.
  updateNav(routerState.currentPath);
  updateBranding(routerState.currentPath || '/');
  // Die Einstiege zum Änderungsverlauf sind gerade neu entstanden - ein noch
  // offener Hinweis muss ihnen folgen, sonst fällt er beim Sprachwechsel weg.
  applyUpdateBadge();
  // Aus demselben Grund die Zahlen an den Nav-Zielen: `replaceChildren()` oben
  // hat sie mit weggeworfen, und bis #868 kamen sie erst wieder, wenn das
  // zugehoerige Modul erneut rendert - nach einem Sprachwechsel also womoeglich
  // nie.
  applyNavBadges();
  // Und was gerade aus der Navigation gefallen ist, verliert seine Zahl.
  dropBadgesForRemovedRoutes();
}

// Profil geaendert (Name, Farbe, Bild): die Kontozeile der Seitenleiste zieht
// nach, ohne Neuaufbau der Shell. personal-account.ts meldet den neuen Stand.
window.addEventListener('yuvomi:profile-changed', (e) => {
  const { detail } = e as CustomEvent<Partial<ShellUser> | undefined>;
  if (routerState.currentUser && detail && typeof detail === 'object') {
    routerState.currentUser = { ...routerState.currentUser, ...detail };
  }
  syncSidebarAccount();
});

// Sprache geändert: Navigation und aktuelle Seite gemeinsam neu rendern.
window.addEventListener('locale-changed', () => {
  rebuildNavigation();
  refreshCurrentRoute();
});

window.addEventListener('app-name-changed', () => {
  updateBranding(routerState.currentPath || '/');
});

export function refreshCurrentRoute() {
  if (!routerState.currentPath) return;
  setTimeout(() => {
    if (!routerState.currentPath) return;
    navigate(routerState.currentPath, false);
  }, 0);
}

window.addEventListener('date-format-changed', refreshCurrentRoute);
// Die Anzeigezone wirkt auf jede Uhrzeit auf dem Schirm - dasselbe Neuzeichnen
// wie beim Datums-/Zeitformat (#829 Teil 3).
window.addEventListener('timezone-changed', refreshCurrentRoute);
// Und der Zonen-Hinweis der Uebersicht erfaehrt hier, dass entschieden ist
// (#1607): das Auswahlfeld der Einstellungen schreibt an ihm vorbei. Das
// Neuzeichnen oben laeuft per setTimeout, liest also schon den neuen Stand.
window.addEventListener('timezone-changed', (event) => noteZoneDecision((event as CustomEvent<{ timezone?: string }>).detail?.timezone));
window.addEventListener('time-format-changed', refreshCurrentRoute);

window.addEventListener('resize', () => {
  positionSidebarIndicator();
  positionTabIndicator();
}, { passive: true });
