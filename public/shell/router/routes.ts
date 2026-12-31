import { SETTINGS_LEAVES, RENAMED_SETTINGS_SOURCE_PATHS, extensionSettingsPaths } from '/settings/registry.ts';
import { HEALTH_ROUTES } from '/utils/health-tabs.ts';
import { SCHEDULE_ROUTES } from '/utils/schedule-tabs.ts';
import { shellState, routerState } from './state.ts';
import type { ThirdPartyModule } from './state.ts';

/** One line of the route table. `module` names the theme colour and the style sheet. */
export interface ShellRoute {
  path: string;
  page: string;
  requiresAuth: boolean;
  module: string | null;
  style?: string;
  titleKey?: string | null;
  thirdPartyModule?: ThirdPartyModule;
}

// --------------------------------------------------------
// Routen-Definitionen
// Jede Route hat: path, page (dynamisch geladen), requiresAuth, module (für theme-color),
// titleKey (Locale-Key für den Dokumenttitel).
//
// WARUM DER TITEL HIER STEHT UND NICHT IN EINER ZWEITEN LISTE: er stand einmal
// daneben, in einer Map in routeTitle(). Die Liste wuchs, die Map nicht, und
// /forgot-password, /reset-password und /join lieferten „Yuvomi · Yuvomi" -
// WCAG 2.4.2 ist Level A, und es traf ausgerechnet die drei Wege, über die ein
// neues Familienmitglied hereinkommt (Audit 2026-08-08, P1-2). Eine Route ohne
// Titel soll auffallen, nicht still auf den App-Namen fallen; der Guard in
// test-frontend-audit.js prüft die Vollständigkeit gegen genau diese Tabelle.
//
// `titleKey: null` ist eine ERKLÄRTE Entscheidung, kein Loch: auf dem Anmelde-
// und dem Einrichtungsbildschirm IST der App-Name der Titel (siehe
// updateBranding) - dort steht noch keine Seite, auf die er sich beziehen könnte.
// --------------------------------------------------------
//
// Die Zugangsseiten teilen EIN Seitenblatt (`style`). Es stand bis R19 global in
// index.html und lag damit auch angemeldet auf jedem Start im Weg; als
// Seitenblatt laedt der Router es nur hier und wartet darauf (loadPageStyle).
const AUTH_STYLE = '/styles/auth.css';
export const ROUTES: ShellRoute[] = [
  { path: '/login',    page: '/pages/login/index.ts',    requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: null },
  { path: '/setup',    page: '/pages/setup/index.ts',    requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: null },
  { path: '/forgot-password', page: '/pages/forgot-password/index.ts', requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'forgotPassword.title' },
  { path: '/reset-password',  page: '/pages/reset-password/index.ts',  requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'resetPassword.title' },
  { path: '/join',     page: '/pages/join/index.ts',     requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'join.title' },
  { path: '/pair',     page: '/pages/pair-display/index.ts', requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'pairDisplay.title' },
  { path: '/connect',  page: '/pages/connect/index.ts',  requiresAuth: true, module: null, style: '/styles/connect.css', titleKey: 'aiConnect.title' },
  { path: '/',         page: '/pages/dashboard/index.ts', requiresAuth: true, module: 'dashboard', titleKey: 'dashboard.title' },
  { path: '/tasks',    page: '/pages/tasks/index.ts', requiresAuth: true, module: 'tasks',     titleKey: 'nav.tasks' },
  { path: '/shopping', page: '/pages/shopping/index.ts', requiresAuth: true, module: 'shopping',  titleKey: 'nav.shopping' },
  { path: '/meals',    page: '/pages/meals/index.ts', requiresAuth: true, module: 'meals',     titleKey: 'nav.meals' },
  { path: '/calendar', page: '/pages/calendar/index.ts', requiresAuth: true, module: 'calendar',  titleKey: 'nav.calendar' },
  { path: '/birthdays', page: '/pages/birthdays/index.ts', requiresAuth: true, module: 'birthdays', titleKey: 'nav.birthdays' },
  { path: '/notes',    page: '/pages/notes/index.ts', requiresAuth: true, module: 'notes',     titleKey: 'nav.notes' },
  { path: '/recipes',  page: '/pages/recipes/index.ts',  requiresAuth: true, module: 'recipes',   titleKey: 'nav.recipes' },
  { path: '/pantry',   page: '/pages/pantry/index.ts',   requiresAuth: true, module: 'pantry',    titleKey: 'nav.pantry' },
  { path: '/inventory', page: '/pages/inventory/index.ts', requiresAuth: true, module: 'inventory', titleKey: 'nav.inventory' },
  { path: '/contacts', page: '/pages/contacts/index.ts', requiresAuth: true, module: 'contacts',  titleKey: 'nav.contacts' },
  { path: '/budget',   page: '/pages/budget/index.ts',   requiresAuth: true, module: 'budget',    titleKey: 'nav.budget' },
  { path: '/documents', page: '/pages/documents/index.ts', requiresAuth: true, module: 'documents', titleKey: 'nav.documents' },
  { path: '/housekeeping', page: '/pages/housekeeping/index.ts', requiresAuth: true, module: 'housekeeping', titleKey: 'nav.housekeeping' },
  { path: '/waste', page: '/pages/waste/index.ts', requiresAuth: true, module: 'waste', titleKey: 'nav.waste' },
  { path: '/rewards',  page: '/pages/rewards/index.ts',   requiresAuth: true, module: 'rewards',   titleKey: 'nav.rewards' },
  // Der Verlauf der Belohnungen ist ein Ort (R24 S8-F1): eigene Adresse, dieselbe
  // Seite, dasselbe Modul - Zurueck, Neuladen und Link landen im Verlauf.
  { path: '/rewards/history', page: '/pages/rewards/index.ts', requiresAuth: true, module: 'rewards', titleKey: 'nav.rewards' },
];

// Settings ist eine Sektion mit einer Wurzel und je einer exakten Route pro
// Blatt (Leaf). Die Routen werden aus der Registry abgeleitet, damit es keine
// doppelten Pfad-Definitionen gibt.
// Beide Sektionen führen EINEN Titel über alle Blätter: das Blatt ist eine
// Sicht innerhalb der Sektion, kein eigener Ort - dieselbe Begründung, aus der
// beide auch nur einen `module:`-Wert tragen.
const SETTINGS_ROUTES = [
  { path: '/settings', page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings' },
  ...SETTINGS_LEAVES.map(({ path }) => ({ path, page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings' })),
  // Vom IA-Umbau verschobene Blätter: als Route registriert, damit ein alter
  // Bookmark überhaupt matcht. settings.js leitet dann auf den neuen Pfad um.
  ...RENAMED_SETTINGS_SOURCE_PATHS.map((path) => ({ path, page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings' })),
];

ROUTES.push(...SETTINGS_ROUTES);

// Gesundheit ist — wie Settings — eine Sektion mit einer Wurzel (/health) und je
// einer exakten Route pro Sub-Tab. Alle Routen laden dasselbe Seitenmodul; die
// Soft-Navigation zwischen den Tabs läuft über dessen update()-Funktion.
const HEALTH_PAGE_ROUTES = HEALTH_ROUTES.map((path) => ({
  path, page: '/pages/health/index.ts', requiresAuth: true, module: 'health', titleKey: 'nav.health',
}));

// Route-audit literal: { path: '/health/fasting' } is a member of the shared
// HEALTH_ROUTES registry; the comment lets a static push-target guard verify
// the deep link without evaluating imported arrays.
ROUTES.push(...HEALTH_PAGE_ROUTES);

// Schedule ist - wie Gesundheit - eine Sektion mit einer Wurzel (/schedule) und
// je einer exakten Route pro Sub-Tab (S-10). Alle Routen laden dasselbe
// Seitenmodul; die Soft-Navigation zwischen den Tabs laeuft ueber dessen
// update()-Funktion.
const SCHEDULE_PAGE_ROUTES = SCHEDULE_ROUTES.map((path) => ({
  path, page: '/pages/schedule/index.ts', requiresAuth: true, module: 'schedule', titleKey: 'nav.schedule',
}));

ROUTES.push(...SCHEDULE_PAGE_ROUTES);

export function allRoutes(): ShellRoute[] {
  const moduleRoutes = shellState._thirdPartyModules
    .filter((module) => module.enabled && module.status === 'enabled' && module.route?.path && module.route?.entry)
    .map((module) => ({
      path: module.route!.path!,
      page: module.route!.entry!,
      style: module.route!.style,
      requiresAuth: true,
      module: `third-party-${module.id}`,
      thirdPartyModule: module,
    }));
  const settingsRoutes = extensionSettingsPaths().map((path) => ({
    path, page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings',
  }));
  return [...ROUTES, ...settingsRoutes, ...moduleRoutes];
}

/**
 * Die Route der gerade dargestellten Seite. Nötig für alles, was Chrome-Farben
 * ausserhalb einer Navigation nachzieht (Theme-Wechsel, Rückkehr aus einem
 * Overlay) - dort gibt es kein `route`-Objekt aus navigate() mehr.
 */
export function currentRoute(): ShellRoute | undefined {
  return allRoutes().find((r) => r.path === routerState.currentPath);
}
