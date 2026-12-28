/**
 * Module: state of the router (phase 4, R4)
 * Purpose: What more than one part of the router reads and writes. `routerState` is what navigate()
 *          shares with the router (utils/router-navigate.ts); `shellState` holds the module variables
 *          that a part other than their own assigns - an importer cannot assign an exported `let`.
 * Dependencies: none of the other parts. Every part may import this file.
 */
import { auth } from '/api.js';
import { createStartHandoff } from '/utils/start-handoff.ts';
import type { ModuleApp } from '/shell/module-app.ts';

/** The signed-in account, as `/auth/me` answers; only the fields the router reads. */
export type ShellUser = {
  id: number;
  role?: string;
  access_scope: string;
  username?: string;
  display_name?: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
  /** What this account last saw of the changelog (#496). */
  changelog_seen?: { version: string | null; latest: string | null } | null;
  sso_only?: boolean;
};

/** What a page module may export; `render` is the one every page has. */
export interface PageModule {
  render: (container: HTMLElement, context: PageContext) => unknown;
  update?: (context: { user: object | null; path: string; query: URLSearchParams; signal: AbortSignal }) => boolean | string | void | Promise<boolean | string | void>;
}

export interface PageContext {
  user: ShellUser | null;
  /** Extension modules only: what their manifest declares. */
  page?: ThirdPartyModule['page'];
  /** Extension modules only: navigation and toasts (shell/module-app.ts). */
  app?: ModuleApp;
  signal: AbortSignal;
}

/** A third-party module as `/modules` lists it. */
export interface ThirdPartyModule {
  id: string;
  name?: string;
  version?: string;
  enabled?: boolean;
  status?: string;
  accent?: string;
  /** The declared page mode, normalized by the server (services/modules.js). */
  page?: { composition?: string; width?: string | number };
  route?: { path?: string; entry?: string; style?: string };
  menu?: { labelKey?: string; label?: string | null; icon?: string; order?: number; show?: boolean };
  icon?: string;
}

/** One destination of the navigation: sidebar, bottom bar, more sheet and the catalogue read it. */
export interface NavItem {
  path: string;
  /** The address of the link where it differs from the route (settings: the overview). */
  navHref?: string;
  label: string;
  icon?: string;
  module: string;
  section?: number;
  kitchenGroup?: boolean;
  accent?: string;
  order?: number;
  orderId?: string;
  /** The entry it stands under: `kitchen` stands for four modules. */
  navId?: string;
}

interface RouterState {
  currentUser: ShellUser | null;
  currentPath: string | null;
  isNavigating: boolean;
  _renderedModule: PageModule | null;
  _renderedModuleName: string | null;
  _preferencesLoaded: boolean;
  _disabledModules: Set<string>;
  _pendingLoginRedirect: boolean;
  _setupRequired: boolean;
}

// --------------------------------------------------------
// Globaler App-State
// --------------------------------------------------------
// Der Zustand, den navigate() liest UND schreibt (utils/router-navigate.ts,
// #1657). EIN Objekt, das der Router und createNavigate() teilen: es gibt keine
// zweite Fassung dieser Felder, auch hier laeuft jeder Zugriff ueber
// `routerState.<name>`. Die Namen sind NAVIGATE_STATE im Modul.
export const routerState: RouterState = {
  currentUser: null,
  currentPath: null,
  isNavigating: false,
  // Zuletzt erfolgreich gerendertes Seiten-Modul. Erlaubt Soft-Navigation
  // innerhalb desselben Moduls (z. B. Settings-Blatt → Blatt): Statt das Modul
  // komplett neu zu rendern (Teardown + Slide-Transition), tauscht das Modul über
  // seine optionale update()-Funktion nur den betroffenen Detailbereich aus.
  _renderedModule: null,
  _renderedModuleName: null,
  _preferencesLoaded: false,
  _disabledModules: new Set(),
  // Gesetzt wenn auth:expired waehrend einer laufenden Navigation feuert.
  // Die Weiterleitung zu /login wird nach Abschluss der Navigation nachgeholt.
  _pendingLoginRedirect: false,
  // First-Run: true wenn noch kein Account existiert (aus /version beim Boot).
  _setupRequired: false,
};

// Was der Start schon angefragt hat, reicht er weiter (utils/start-handoff.ts):
// `/auth/me` an den Auth-Guard, `/version` an syncPreferencesOnce(), das
// laufende `/preferences` an die Seite, die gleich zeichnet.
export const startHandoff = createStartHandoff({
  auth,
  dispatchExpired: () => window.dispatchEvent(new CustomEvent('auth:expired')),
});

export const FAB_SEEN_KEY = (module: string) => `yuvomi:fabSeen:${module}`;
export const FAB_SEEN_MAX = 5;
export const SIDEBAR_COLLAPSED_KEY = 'yuvomi.sidebar.collapsed';

/** localStorage, oder null, wo schon der Zugriff wirft (Safari privat, Policy). */
export function safeLocalStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

interface ShellState {
  _pendingPortTargets: Record<string, number> | null;
  _sheetClosingSince: number;
  shellStale: boolean;
  _navBuiltForUserId: number | null;
  _hiddenModules: Set<string>;
  _thirdPartyModules: ThirdPartyModule[];
  _moduleOrder: string[];
  _mobileNavOrder: string[];
  _openSearch: (() => void) | null;
  _tabGeomEpoch: number;
}

export const shellState: ShellState = {
  // Port positions from the scroll target in navigate() to renderPage() (scroll-ports.ts).
  _pendingPortTargets: null,
  /**
   * Wann das Mehr-Blatt zuletzt zu fahren begann. NUR DANN gibt es eine
   * Ausfahrt zu beenden (Critique R22-F, F2.1): `getAnimations()` holt den Stil
   * des ganzen Dokuments nach, und das kostete bei JEDEM Seitenwechsel 16-20 ms
   * im Frame des Tauschs (4x CPU) - auch ueber die Tab-Leiste, wo kein Blatt
   * offen war. Die Ausfahrt dauert `--sheet-out`; die Frist laesst Luft.
   */
  _sheetClosingSince: -Infinity,
  // --------------------------------------------------------
  // Veraltete Shell nach SW-Update (#616)
  //
  // Der Browser führt pro Dokument genau eine Modul-Map. Ist ein geteiltes Modul
  // (z. B. /utils/empty-state.ts) einmal geladen, wird jeder spätere Import
  // dagegen gebunden - auch der eines Seitenmoduls, das der neue Service Worker
  // frisch vom Netz geholt hat. Nach einem Update im laufenden Tab trifft dann
  // neues Seitenmodul auf alte Abhängigkeit, und ein in der neuen Version
  // hinzugekommener Export fliegt als SyntaxError auf. Die Modul-Map lässt sich
  // nicht leeren; nur ein Reload des Dokuments verwirft sie.
  //
  // Sobald ein Update angekündigt ist, wird deshalb kein Seitenmodul mehr
  // nachgeladen: importPage() löst die Navigation stattdessen in einen Reload
  // auf. Das Promise bleibt bewusst offen, damit renderPage() nicht mit einem
  // Fehlerbildschirm weiterläuft, den der Reload eine Sekunde später wegwirft.
  // --------------------------------------------------------
  shellStale: false,
  // Für welchen Nutzer wurde die Nav zuletzt gebaut? Bei Nutzerwechsel (Logout →
  // Login als anderes Konto im selben Tab) bleibt die alte Shell im DOM; die Nav
  // muss dann mit den Rechten des neuen Nutzers neu gefiltert werden (#467).
  _navBuiltForUserId: null,
  // Persoenlich ausgeblendete Module (#673). Bewusst eine ZWEITE Menge neben
  // `_disabledModules` und nicht mit ihr vereinigt: die haushaltweite Abschaltung
  // wirkt auch im Routen-Guard weiter unten, diese hier NUR in der Navigation.
  // Ein ausgeblendetes Modul bleibt erreichbar - ueber einen Deep-Link aus einer
  // Benachrichtigung, ein Dashboard-Widget oder die Suche. Wer entziehen will,
  // nimmt die Rechte (#467); wer aufraeumen will, blendet aus.
  _hiddenModules: new Set(),
  _thirdPartyModules: [],
  _moduleOrder: [],
  _mobileNavOrder: [],
  // Von initSearch gesetzt: öffnet das globale Such-Overlay (Sidebar-Item + `/`).
  _openSearch: null,
  // Counts size changes of the tab capsule; nav-indicator.ts measures again when it moved.
  _tabGeomEpoch: 0,
};
