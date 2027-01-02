import { routerState, shellState } from './state.ts';
import type { NavItem } from './state.ts';
import { t } from '/i18n.js';
import { MODULE_ICON } from '/nav-icons.ts';
import { NAV_SECTION, sortNavigationItems, resolveMobileNavOrder } from '/shell/module-order.ts';
import { moduleDisplayLabel } from '/utils/extension-i18n.ts';
import { canAccessNavModule } from '/permissions.ts';
import { getLastKitchenRoute } from '/utils/kitchen-tabs.ts';
import { resetModuleCounts } from './nav-counts.ts';
import { rebuildNavigation, syncThirdPartyModules } from './ports.ts';
import { api } from '/api.js';
import { setExtensionSettingsModules } from '/settings/registry.ts';

// --------------------------------------------------------
// Router
// --------------------------------------------------------

const MOBILE_FAVORITE_COUNT = 3;

export function navItems({ catalog = false }: { catalog?: boolean } = {}): NavItem[] {
  if (routerState.currentUser?.access_scope === 'split_guest') {
    return [
      { path: '/budget', label: t('splitExpenses.tabLabel'), icon: MODULE_ICON['split-expenses'], module: 'budget' },
    ];
  }
  // EIN WANDTABLETT ZEIGT NUR, WAS ES AUCH OEFFNEN KANN (#1208). Seine
  // Berechtigung ist eine feste Scope-Liste, und alles ausserhalb davon
  // beantwortet der Server mit 403 - eine Leiste, die trotzdem Dokumente,
  // Einstellungen und Abmelden anboete, versprach an der Kuechenwand lauter
  // Tueren, die nicht aufgehen. Dieselbe Weiche wie beim Ausgaben-Gast darueber,
  // nur mit vier Eintraegen statt einem; die Liste spiegelt DISPLAY_SCOPES in
  // server/services/display-accounts.js.
  if (routerState.currentUser?.access_scope === 'display') {
    return [
      { path: '/',         label: t('nav.dashboard'), icon: MODULE_ICON.dashboard, module: 'dashboard' },
      { path: '/calendar', label: t('nav.calendar'),  icon: MODULE_ICON.calendar,  module: 'calendar' },
      { path: '/tasks',    label: t('nav.tasks'),     icon: MODULE_ICON.tasks,     module: 'tasks' },
      { path: '/rewards',  label: t('nav.rewards'),   icon: MODULE_ICON.rewards,   module: 'rewards' },
      // DIE HAUSHALTWEITE ABSCHALTUNG GILT AUCH HIER. Was ein Display DARF,
      // steht fest - was es GIBT, entscheidet der Haushalt, und `navigate()`
      // weist ein abgeschaltetes Modul ohnehin ab. Ohne diesen Filter stuende
      // ein abgeschalteter Kalender in der Leiste des Tabletts und schickte
      // beim Antippen zurueck auf die Uebersicht. Der gewoehnliche Zweig unten
      // filtert dieselbe Menge; das Dashboard bleibt immer, es ist die
      // Startseite und laesst sich nicht abschalten.
    ].filter((item) => item.module === 'dashboard' || !routerState._disabledModules.has(item.module));
  }
  /* DAS ZEICHEN STEHT NICHT HIER, SONDERN IN MODULE_ICON (nav-icons.js).
   *
   * Es stand hier, und daneben ein zweites Mal im Dashboard (`widgetIcon`) und
   * ein drittes Mal in der Kachelreihe - drei Tabellen fuer eine Zuordnung, und
   * sie sind auseinandergelaufen: Notizen fuehrte in der Leiste einen Zettel
   * und im Widget-Kopf eine Stecknadel, Haushaltshilfe hier einen Pinsel und
   * auf der Kachel Funkeln. Die Liste unten sagt jetzt, WAS es gibt und wo es
   * steht; WIE es aussieht, sagt eine Stelle. */
  const withIcon = (item: NavItem): NavItem => ({ ...item, icon: MODULE_ICON[item.module] });
  const baseItems = [
    // Overview
    { path: '/',          label: t('nav.dashboard'), module: 'dashboard', section: NAV_SECTION.overview },
    // Plan
    { path: '/calendar',  label: t('nav.calendar'),  module: 'calendar',  section: NAV_SECTION.plan },
    { path: '/tasks',     label: t('nav.tasks'),     module: 'tasks',     section: NAV_SECTION.plan },
    { path: '/rewards',   label: t('nav.rewards'),   module: 'rewards',   section: NAV_SECTION.plan },
    { path: '/notes',     label: t('nav.notes'),     module: 'notes',     section: NAV_SECTION.plan },
    { path: '/schedule',  label: t('nav.schedule'),  module: 'schedule',  section: NAV_SECTION.plan },
    // Haushalt — Kitchen-Gruppe zuerst, dann die übrigen Haushalts-Module
    { path: '/meals',     label: t('nav.meals'),     module: 'meals',    section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/recipes',   label: t('nav.recipes'),   module: 'recipes',  section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/shopping',  label: t('nav.shopping'),  module: 'shopping', section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/pantry',    label: t('nav.pantry'),    module: 'pantry',   section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/housekeeping', label: t('nav.housekeeping'), module: 'housekeeping', section: NAV_SECTION.household },
    { path: '/waste',     label: t('nav.waste'),     module: 'waste',    section: NAV_SECTION.household },
    { path: '/documents', label: t('nav.documents'), module: 'documents',   section: NAV_SECTION.household },
    { path: '/inventory', label: t('nav.inventory'), module: 'inventory',   section: NAV_SECTION.household },
    // Menschen
    { path: '/contacts',  label: t('nav.contacts'),  module: 'contacts',    section: NAV_SECTION.people },
    { path: '/birthdays', label: t('nav.birthdays'), module: 'birthdays',   section: NAV_SECTION.people },
    { path: '/health',    label: t('nav.health'),    module: 'health',      section: NAV_SECTION.people },
    // Finanzen - ein einziger Eintrag, deshalb ohne Kopf (navSectionLabelKey)
    { path: '/budget',    label: t('nav.budget'),    module: 'budget',      section: NAV_SECTION.finance },
    // Settings ist am Ende gepinnt (siehe unten).
    { path: '/settings',  navHref: '/settings?view=domains', label: t('nav.settings'),  module: 'settings',    section: NAV_SECTION.household },
  ].map(withIcon);
  const thirdPartyItems = shellState._thirdPartyModules
    .filter((module) => module.enabled && module.status === 'enabled' && module.menu?.show && module.route?.path)
    .map((module) => ({
      path: module.route!.path!,
      label: moduleDisplayLabel(module),
      icon: module.menu!.icon || module.icon || 'box',
      module: `third-party-${module.id}`,
      accent: module.accent,
      order: module.menu!.order ?? 1000,
      orderId: `third-party-${module.id}`,
      section: NAV_SECTION.customModules,
    }))
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  const settings = baseItems.find((item) => item.module === 'settings');
  /* DER KATALOG IST NICHT DIE NAVIGATION.
   *
   * `navItems()` ist eine Liste von Zielen, die jemand ANKLICKEN kann - also
   * gefiltert. Zwei Stellen lasen daraus aber Metadaten: der Routen-Ansager
   * holt sich das Label und `headSealIcon()` das Symbol. Solange nur
   * abgeschaltete oder gesperrte Module fehlten, fiel das nicht auf; die
   * gehoeren wirklich nirgends hin. Seit #673 kann ein Modul aber sichtbar
   * ERREICHBAR und trotzdem aus der Navigation genommen sein - genau der Fall,
   * fuer den die Trennung gebaut ist. Wer ihn per Deep-Link oeffnete, bekam
   * "/calendar" angesagt statt "Kalender" und einen Kopf ohne Siegel
   * (Codex-Review zu PR #790). */
  const all = [...baseItems, ...thirdPartyItems];
  if (catalog) return all;
  const sortable = [
    ...baseItems.filter((item) =>
      item.module !== 'settings'
      && !routerState._disabledModules.has(item.module)
      && !shellState._hiddenModules.has(item.module)
      && canAccessNavModule(item.module)),
    // A custom module is access-gated the same way as a built-in one (#3860):
    // left out here, not merely unclickable, the way a budget-gated member
    // never sees /budget above.
    ...thirdPartyItems.filter((item) => canAccessNavModule(item.module)),
  ];
  const ordered = sortNavigationItems(sortable, shellState._moduleOrder);
  return settings ? [...ordered, settings] : ordered;
}

/** Alle Module mit ihren Metadaten - ungefiltert. Fuer Label und Symbol. */
export function navCatalog() {
  return navItems({ catalog: true });
}

export function currentKitchenDestination() {
  const kitchenItems = navItems().filter((item) => item.kitchenGroup);
  return kitchenItems.find((item) => item.path === getLastKitchenRoute()) ?? kitchenItems[0] ?? null;
}

type MobileNavItem = NavItem & { navId: string };

function mobileNavigationCandidates() {
  const candidates: MobileNavItem[] = [];
  let kitchenAdded = false;

  for (const item of navItems()) {
    if (item.module === 'dashboard' || item.module === 'settings') continue;
    if (item.kitchenGroup) {
      if (!kitchenAdded) {
        const kitchen = currentKitchenDestination();
        if (kitchen) {
          candidates.push({
            ...kitchen,
            label: t('nav.kitchen'),
            icon: MODULE_ICON.kitchen,
            navId: 'kitchen',
          });
        }
        kitchenAdded = true;
      }
      // Einkauf bekommt NEBEN der Kuechen-Gruppe einen eigenen Platz (#2919): die
      // Kinder-IDs ('shopping' eingeschlossen) zaehlen in module-order.ts
      // (KITCHEN_CHILD_ID_SET) als Aliase der Kueche, deshalb braucht dieser
      // zusaetzliche Kandidat eine eigene navId - sonst normalisierte ein
      // gespeicherter Platz ihn sofort zurueck zu 'kitchen'.
      if (item.module === 'shopping') {
        candidates.push({ ...item, navId: 'shopping-direct' });
      }
      continue;
    }
    candidates.push({ ...item, navId: item.module });
  }

  return candidates;
}

export function mobileFavoriteItems() {
  const candidates = mobileNavigationCandidates();
  const byId = new Map(candidates.map((item) => [item.navId, item]));
  const selectedIds = resolveMobileNavOrder(shellState._mobileNavOrder, [...byId.keys()])
    .slice(0, MOBILE_FAVORITE_COUNT);
  return selectedIds.map((id) => byId.get(id)).filter((item) => item !== undefined);
}

export function secondaryMobileItems() {
  const favoriteIds = new Set(mobileFavoriteItems().map((item) => item.navId));
  const settings = navItems().find((item) => item.module === 'settings');
  return [
    ...mobileNavigationCandidates().filter((item) => !favoriteIds.has(item.navId)),
    ...(settings ? [{ ...settings, navId: settings.module }] : []),
  ];
}

export function isModuleDisabled(moduleName: string) {
  return routerState._disabledModules.has(moduleName);
}

export function applySidebarCollapsed(collapsed: boolean) {
  document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
  if (!collapsed) {
    document.documentElement.classList.remove('sidebar-collapse-pointer-lock');
  }
}

export function setHiddenModules(modules: unknown) {
  shellState._hiddenModules = new Set(Array.isArray(modules) ? modules : []);
  // Zaehlstaende und Neuaufbau aus demselben Grund wie beim Haushalts-Schalter
  // darunter: die Kuechenkachel fasst vier Module zusammen, und ob ihr
  // Einkaufszaehler gilt, entscheidet `navItems()`.
  resetModuleCounts();
  rebuildNavigation();
}

export function setDisabledModules(modules: unknown) {
  routerState._disabledModules = new Set(Array.isArray(modules) ? modules : []);
  /* Die Zaehlstaende haengen an der Modulliste, nicht nur an der Sitzung: die
   * Kuechenkachel fasst vier Module zusammen, und ob ihr Einkaufszaehler gilt,
   * entscheidet `navItems()`. Schaltet eine Adminin den Einkauf ab, waere die
   * gecachte Zahl bis zu 60s lang noch die alte (Codex-Review zu PR #754,
   * Folgebefund des Cache-Fixes). */
  resetModuleCounts();
  rebuildNavigation();
}

export function setModuleOrder(order: unknown) {
  shellState._moduleOrder = Array.isArray(order) ? order : [];
  rebuildNavigation();
}

export function setMobileNavOrder(order: unknown) {
  shellState._mobileNavOrder = Array.isArray(order) ? order : [];
  rebuildNavigation();
}

export async function refreshThirdPartyModules() {
  // Nach Installation oder Update: Sprachdateien koennen sich bei gleicher
  // Version geaendert haben, deshalb ohne Fingerabdruck-Vergleich neu laden.
  await syncThirdPartyModules({ forceLocales: true });
  rebuildNavigation();
}

export async function disableFailedThirdPartyModule(moduleId: string | null | undefined) {
  if (!moduleId) return;
  try {
    await api.patch(`/modules/${encodeURIComponent(moduleId)}`, { enabled: false });
    // Only remove locally if admin successfully disabled it
    shellState._thirdPartyModules = shellState._thirdPartyModules.filter((module) => module.id !== moduleId);
    setExtensionSettingsModules(shellState._thirdPartyModules);
    rebuildNavigation();
  } catch (err) {
    // Non-admins cannot disable modules; keep module visible
    // For actual failures (not 403), still remove from local state to avoid broken UI
    if ((err as { status?: number } | null)?.status !== 403) {
      shellState._thirdPartyModules = shellState._thirdPartyModules.filter((module) => module.id !== moduleId);
      setExtensionSettingsModules(shellState._thirdPartyModules);
      rebuildNavigation();
    }
  }
}
