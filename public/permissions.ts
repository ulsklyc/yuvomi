/**
 * Modul: Zugriffsrechte (Client-Store)
 * Zweck: Hält die vom Server aufgelösten Modul-/Widget-Rechte des angemeldeten
 *        Nutzers (aus /auth/me bzw. /auth/login) und stellt Helfer bereit, mit
 *        denen Router-Nav, Routen-Guard und Dashboard gesperrte Elemente
 *        ausblenden. Die VERBINDLICHE Durchsetzung bleibt serverseitig — dies ist
 *        reine UX (nichts anzeigen, was ohnehin 403 liefern würde). Siehe #467.
 *
 * Fail-open by design: Ohne geladene Rechte gilt Vollzugriff (leere Maps →
 * Standard 'write'/'allow'), passend zum serverseitigen Sparse-Modell. Der Server
 * bleibt das Gate, daher ist das clientseitige Default-Offen unkritisch.
 * Extension-Keys (`ext:{id}`) nutzen dieselben Maps und denselben Default: ein
 * noch nicht geladener Katalog sperrt nichts, das der Server nicht ohnehin
 * durchlässt.
 */

// Navigations-/Widget-Modul → Permissions-Modulschlüssel. Muss zu
// server/permissions.js (PERMISSION_MODULES.navIds) passen. Nicht gelistete
// Nav-Module (dashboard, settings) sind nie gesperrt. third-party-{id} ist
// gated nur wenn das Modul permissionModuleKey deklariert hat und
// setExtensionNavMap die Karte injiziert hat — sonst fail-open wie zuvor.
const NAV_TO_MODULE: Readonly<Record<string, string>> = Object.freeze({
  calendar: 'calendar',
  schedule: 'schedule',
  birthdays: 'calendar',
  tasks: 'tasks',
  notes: 'notes',
  contacts: 'contacts',
  meals: 'meals',
  recipes: 'meals',
  shopping: 'shopping',
  pantry: 'pantry',
  budget: 'budget',
  inventory: 'inventory',
  documents: 'documents',
  housekeeping: 'housekeeping',
  waste: 'waste',
  rewards: 'rewards',
  health: 'health',
});

/** Effektiver Zugriff auf ein Modul, wie ihn der Server aufloest (server/permissions.js). */
type ModuleAccess = 'none' | 'read' | 'write';

interface PermissionStore {
  admin: boolean;
  modules: Record<string, ModuleAccess>;
  widgets: Record<string, string>;
  capabilities: Record<string, string>;
}

/** Die Rechte, wie /auth/me und /auth/login sie schicken: auf der Leitung nur Zeichenketten. */
export interface PermissionPayload {
  admin?: boolean;
  modules?: Record<string, string> | null;
  widgets?: Record<string, string> | null;
  capabilities?: Record<string, string> | null;
}

/** Was setExtensionNavMap aus dem Laufzeitkatalog liest. */
interface ExtensionModule {
  id?: string | number;
  capabilities?: { permissionModuleKey?: string | null } | null;
}

/** third-party-{id} → ext:{id} */
let _extensionNavMap: Readonly<Record<string, string>> = Object.freeze({});

/** Übernimmt die Nav-Zuordnung aus enabled extension modules (runtime catalog). */
export function setExtensionNavMap(modules: readonly (ExtensionModule | null | undefined)[] | null | undefined) {
  const map: Record<string, string> = {};
  for (const mod of Array.isArray(modules) ? modules : []) {
    if (mod?.capabilities?.permissionModuleKey) {
      map[`third-party-${mod.id}`] = mod.capabilities.permissionModuleKey;
    }
  }
  _extensionNavMap = Object.freeze(map);
}

function navPermissionKey(navModule: string) {
  return NAV_TO_MODULE[navModule] || _extensionNavMap[navModule] || null;
}

let _perms: PermissionStore = { admin: false, modules: {}, widgets: {}, capabilities: {} };

/** Übernimmt die Rechte-Payload aus einer Auth-Antwort (/me, /login). */
export function setPermissions(payload: PermissionPayload | null | undefined) {
  if (payload && typeof payload === 'object') {
    _perms = {
      admin: payload.admin === true,
      modules: payload.modules && typeof payload.modules === 'object' ? payload.modules as Record<string, ModuleAccess> : {},
      widgets: payload.widgets && typeof payload.widgets === 'object' ? payload.widgets : {},
      capabilities: payload.capabilities && typeof payload.capabilities === 'object' ? payload.capabilities : {},
    };
  }
}

/** Setzt den Store zurück (Logout). */
export function clearPermissions() {
  _perms = { admin: false, modules: {}, widgets: {}, capabilities: {} };
}

export function getPermissions() {
  return _perms;
}

export function isPermAdmin() {
  return _perms.admin === true;
}

/** Effektiver Zugriff auf ein Permissions-Modul: 'none' | 'read' | 'write'. */
export function moduleAccess(moduleKey: string): ModuleAccess {
  if (_perms.admin) return 'write';
  return _perms.modules?.[moduleKey] ?? 'write';
}

/** Darf ein Navigations-Modul (nav id) überhaupt geöffnet werden? */
export function canAccessNavModule(navModule: string) {
  if (_perms.admin) return true;
  const key = navPermissionKey(navModule);
  if (!key) return true;
  return (_perms.modules?.[key] ?? 'write') !== 'none';
}

/** Effektiver Zugriff für ein Navigations-Modul (write, wenn nicht gated). */
export function navModuleAccess(navModule: string): ModuleAccess {
  const key = navPermissionKey(navModule);
  if (!key) return 'write';
  return moduleAccess(key);
}

/** Ist ein Nav-Modul nur lesend? (steuert z. B. FAB/Anlege-Aktionen) */
export function isNavModuleReadOnly(navModule: string) {
  return navModuleAccess(navModule) === 'read';
}

/** Darf ein Dashboard-Widget angezeigt werden? */
export function canSeeWidget(widgetId: string) {
  if (_perms.admin) return true;
  return (_perms.widgets?.[widgetId] ?? 'allow') !== 'none';
}

/** Fasting is an explicit Health capability, not an implicit module grant. */
export function canUseFasting() {
  if (_perms.admin) return true;
  return _perms.capabilities?.health_use_fasting === 'allow';
}

/**
 * Loehne, Zahlungen und Betraege der Haushaltshilfe (R20). Neue Kinderkonten
 * starten ohne; der Server laesst die Felder dann schon weg - das hier ist die
 * ehrliche Oberflaeche dazu (keine leeren Euro-Zeilen, kein Zahlungsdiagramm).
 */
export function canSeeHousekeepingAmounts() {
  if (_perms.admin) return true;
  return (_perms.capabilities?.housekeeping_view_amounts ?? 'allow') !== 'none';
}

// FREMDES NUR LESEN (R23, D5). Modul -> Capability, die das Aendern fremder
// Eintraege erlaubt. Muss zu server/permissions.js passen (PERMISSION_CAPABILITIES);
// der Server setzt es durch (403 `not_owner`), das hier blendet nur aus, was
// er ohnehin abweisen wuerde - keine toten Knoepfe.
const EDIT_OTHERS_CAPABILITY: Readonly<Record<string, string>> = Object.freeze({
  calendar: 'calendar_edit_others',
  notes: 'notes_edit_others',
  inventory: 'inventory_edit_others',
});

/** Darf dieses Konto Eintraege ANDERER in diesem Modul aendern? Standard ja. */
export function canEditOthers(moduleKey: string) {
  if (_perms.admin) return true;
  const key = EDIT_OTHERS_CAPABILITY[moduleKey];
  if (!key) return true;
  return (_perms.capabilities?.[key] ?? 'allow') !== 'none';
}

/**
 * Darf dieses Konto DIESEN Eintrag aendern? Modulrecht `write` UND (eigen ODER
 * Fremdes erlaubt). `own` sagt die Seite - im Kalender zaehlt auch "mir
 * zugewiesen", wie am Server.
 */
export function canChangeRecord(moduleKey: string, own: boolean) {
  if (moduleAccess(moduleKey) !== 'write') return false;
  return own === true || canEditOthers(moduleKey);
}

/** Kaufpreise im Inventar (R23). Ohne Recht fehlen sie schon in der Antwort. */
export function canSeeInventoryPrices() {
  if (_perms.admin) return true;
  return (_perms.capabilities?.inventory_view_prices ?? 'allow') !== 'none';
}

/** Handordnung der Aufgaben (R23, D15): gehoert dem Haushalt. */
export function canReorderTasks() {
  if (_perms.admin) return true;
  if (moduleAccess('tasks') !== 'write') return false;
  return (_perms.capabilities?.tasks_reorder_family ?? 'allow') !== 'none';
}
