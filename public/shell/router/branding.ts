import { isKitchenRoute } from '/utils/kitchen-tabs.ts';
import { allRoutes, ROUTES } from './routes.ts';
import { t } from '/i18n.js';
import { shellState, routerState } from './state.ts';
import { moduleDisplayLabel } from '/utils/extension-i18n.ts';

// Domänen-Gruppierung der Haupt-Navigation: Sektionen und ihre Namen stehen
// in shell/module-order.ts (NAV_SECTION, navSectionLabelKey). Hier stand
// eine Abschrift der Namen-Tabelle - die dritte Stelle neben den beiden
// Modul-Blaettern, und die erste, die eine neue Regel (kein Kopf ueber nur
// einem Eintrag, R19) nicht mitbekommen haette.

const DEFAULT_APP_NAME = 'Yuvomi';
const APP_NAME_STORAGE_KEY = 'yuvomi-app-name';
const APP_VERSION_STORAGE_KEY = 'yuvomi-app-version';

// Reduziert einen (Sub-)Pfad auf seine Top-Level-Sektion. /settings/* Blätter
// teilen sich dadurch eine Sektion: ein Wechsel zwischen zwei Settings-Blättern
// gilt als gleiche Sektion (dasselbe aktive Nav-Ziel).
export function topLevelSection(path: string | null | undefined): string {
  if (typeof path === 'string' && path.startsWith('/settings')) return '/settings';
  // /health/* Sub-Tabs teilen sich eine Sektion (Soft-Nav zwischen Tabs, ein
  // aktives Nav-Ziel) - analog zu den Settings-Blättern.
  if (typeof path === 'string' && path.startsWith('/health')) return '/health';
  // /schedule/* Sub-Tabs ebenso (S-10) — derselbe Grund wie bei /health.
  // Exaktes '/schedule' ODER '/schedule/...' (Review zu #1099): ein blosses
  // startsWith('/schedule') traefe auch einen hypothetischen kuenftigen Pfad
  // wie '/schedules...', der zu keinem echten Schedule-Tab gehoert.
  if (typeof path === 'string' && (path === '/schedule' || path.startsWith('/schedule/'))) return '/schedule';
  // Der Verlauf der Belohnungen (R24 S8-F1) markiert "Belohnungen".
  if (path === '/rewards/history') return '/rewards';
  return path ?? '/';
}

/** Das Modul einer Adresse fuer die Toast-Regel (D18): die Kueche zaehlt als eines. */
export function moduleSectionOf(path: string | null | undefined) {
  if (!path) return null;
  return isKitchenRoute(path) ? '/kitchen' : topLevelSection(path);
}

export function getAppName() {
  return localStorage.getItem(APP_NAME_STORAGE_KEY) || DEFAULT_APP_NAME;
}

export function getAppVersion() {
  return localStorage.getItem(APP_VERSION_STORAGE_KEY) || '';
}

export function setAppName(name: unknown) {
  const next = String(name || '').trim();
  if (next) {
    localStorage.setItem(APP_NAME_STORAGE_KEY, next);
  } else {
    localStorage.removeItem(APP_NAME_STORAGE_KEY);
  }
}

export function setAppVersion(version: unknown) {
  const next = String(version || '').trim();
  if (next) {
    localStorage.setItem(APP_VERSION_STORAGE_KEY, next);
  } else {
    localStorage.removeItem(APP_VERSION_STORAGE_KEY);
  }
}

/**
 * Dokumenttitel einer Route - die einzige Ansage, die ein Screenreader beim
 * Seitenwechsel in einer SPA bekommt (WCAG 2.4.2, Level A). Zugleich Tab-Text,
 * Verlaufseintrag und Lesezeichen.
 *
 * Die Titel kommen aus den Routen selbst (ROUTES plus die zur Laufzeit
 * erzeugten), nicht aus einer zweiten Liste daneben - siehe die Begründung am
 * Kopf der Routentabelle.
 */
function routeTitle(path: string) {
  const titleKey = allRoutes().find((route) => route.path === path)?.titleKey;
  if (titleKey) return t(titleKey);

  // Dritt-Module bringen ihren Titel im eigenen Manifest mit; sie stehen nicht
  // in ROUTES, sondern kommen zur Laufzeit dazu.
  const thirdParty = shellState._thirdPartyModules.find((module) => module.route?.path === path);
  if (thirdParty) return moduleDisplayLabel(thirdParty);

  // Unbekannter Pfad oder eine der beiden erklärt titellosen Routen
  // (/login, /setup): der App-Name ist dort der Titel.
  return getAppName();
}

export function updateBranding(path = routerState.currentPath) {
  const appName = getAppName();
  const sidebarLogoName = document.querySelector('.nav-sidebar__brand-name');
  if (sidebarLogoName) sidebarLogoName.textContent = appName;

  const loginTitle = document.querySelector('.auth-hero__title');
  if ((path === '/login' || path === '/setup') && loginTitle) loginTitle.textContent = appName;

  // Eine Route mit `titleKey: null` erklärt, dass der App-Name IHR Titel ist
  // (Anmelden, Ersteinrichtung - dort steht noch keine Seite, auf die er sich
  // beziehen könnte). Alles andere bekommt „Seite · App". Die Bedingung liest
  // die Routentabelle, statt zwei Pfade ein zweites Mal aufzuzählen: sonst
  // steht die Entscheidung an zwei Stellen und driftet an einer davon.
  const declaresOwnTitle = ROUTES.find((route) => route.path === path)?.titleKey === null;
  document.title = declaresOwnTitle
    ? appName
    : `${routeTitle(path || '/')} · ${appName}`;

  document.querySelectorAll('meta[name="apple-mobile-web-app-title"]').forEach((meta) => {
    meta.setAttribute('content', appName);
  });
}
