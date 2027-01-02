/**
 * Module: module order and navigation groups (phase 4, R1)
 * Purpose: The built-in module list, the navigation sections and the ordering rules for the
 *          sidebar, the tab bar and the settings sheets. Moved out of settings because the router
 *          builds the sidebar and tab bar order from it; it sits next to public/shell/modules.ts.
 *          Used by shell/router/, the settings sheets and settings/registry.ts.
 * Dependencies: none.
 */
export const KITCHEN_CHILD_IDS: readonly string[] = Object.freeze(['meals', 'recipes', 'shopping', 'pantry']);

/** A built-in module row: its id, the locale key of its label, and whether it is locked. */
export interface BuiltInModule {
  id: string;
  labelKey: string;
  locked?: boolean;
}

// Built-in modules in canonical domain order. Overview and Settings are locked:
// not sortable, not switchable off, not hideable - whoever removes them hides the
// way back.
//
// They live HERE and not in one of the two sheets, since the household switch was
// moved out of the navigation into `modules-active` (#673): two sheets show the
// same module list with different controls, and a second list would be the next
// one to drift. Only `labelKey`, no `t()` - this file stays importable without DOM
// and i18n, because tests load it directly.
//
// AND NO `icon`, for the same reason as the comment above (2026-08-17): which
// character a module shows is in `MODULE_ICON` (nav-icons.js). It had been here a
// second time - it still matched, but "still" is exactly the situation the pushpin
// in the widget header came from. The two sheets that read this list run in the
// browser and fetch it there; otherwise this file would have only the choice
// between a copy and an import, which costs its test-loadability.
export const BUILT_IN_MODULES: readonly BuiltInModule[] = Object.freeze([
  { id: 'dashboard', labelKey: 'nav.dashboard', locked: true },
  { id: 'calendar', labelKey: 'nav.calendar' },
  { id: 'tasks', labelKey: 'nav.tasks' },
  { id: 'rewards', labelKey: 'nav.rewards' },
  { id: 'notes', labelKey: 'nav.notes' },
  { id: 'schedule', labelKey: 'nav.schedule' },
  { id: 'contacts', labelKey: 'nav.contacts' },
  { id: 'birthdays', labelKey: 'nav.birthdays' },
  { id: 'budget', labelKey: 'nav.budget' },
  { id: 'documents', labelKey: 'nav.documents' },
  { id: 'inventory', labelKey: 'nav.inventory' },
  { id: 'housekeeping', labelKey: 'nav.housekeeping' },
  { id: 'waste', labelKey: 'nav.waste' },
  { id: 'health', labelKey: 'nav.health' },
  { id: 'settings', labelKey: 'nav.settings', locked: true },
]);

export const KITCHEN_CHILD_LABEL_KEYS: Readonly<Record<string, string>> = Object.freeze({
  meals: 'nav.meals',
  recipes: 'nav.recipes',
  shopping: 'nav.shopping',
  pantry: 'nav.pantry',
});

export const DEFAULT_MOBILE_NAV_ORDER: readonly string[] = Object.freeze(['calendar', 'tasks', 'kitchen']);
export const NAV_SECTION = Object.freeze({
  overview: 0,
  plan: 1,
  household: 2,
  people: 3,
  finance: 4,
  customModules: 5,
  // Kein eigener Platz in der Seitenleiste oder ihrer Sortier-Liste (#2919):
  // NAV_SECTIONS unten nennt es absichtlich nicht. Ein Kandidat mit dieser
  // Sektion existiert nur fuer die drei mobilen Plaetze (mobileCandidates prueft
  // kein `section`), nie fuer `sectionRows`/`desktopGroup`.
  mobileOnly: 6,
});

// The navigation groups in display order, with their labels. BOTH module sheets
// read this too (audit 2026-08-16): it had been duplicated briefly, and a new group
// would have had to be added in two files - the same drift the guard for the
// kitchen children already covers.
export const NAV_SECTION_LABEL_KEYS: Readonly<Record<number, string>> = Object.freeze({
  [NAV_SECTION.overview]: 'nav.sectionOverview',
  [NAV_SECTION.plan]: 'nav.sectionPlan',
  [NAV_SECTION.household]: 'nav.sectionHousehold',
  [NAV_SECTION.people]: 'nav.sectionPeople',
  [NAV_SECTION.finance]: 'nav.sectionFinance',
  [NAV_SECTION.customModules]: 'nav.sectionCustomModules',
});

export const NAV_SECTIONS: readonly number[] = Object.freeze([
  NAV_SECTION.overview,
  NAV_SECTION.plan,
  NAV_SECTION.household,
  NAV_SECTION.people,
  NAV_SECTION.finance,
  NAV_SECTION.customModules,
]);

/** The fields of a navigation item that the section counts read. */
export interface NavSectionItem {
  section?: number | null;
  kitchenGroup?: boolean;
}

/**
 * How many ENTRIES each section has in a navigation list. The four kitchen
 * children are ONE entry in the bar (the kitchen group), so they count together once.
 *
 * @param items
 * @returns Entry count per section
 */
export function navSectionEntryCounts(items: readonly NavSectionItem[] = []): Map<number, number> {
  const counts = new Map<number, number>();
  let kitchenCounted = false;
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.section == null) continue;
    if (item.kitchenGroup) {
      if (kitchenCounted) continue;
      kitchenCounted = true;
    }
    counts.set(item.section, (counts.get(item.section) ?? 0) + 1);
  }
  return counts;
}

/**
 * The name of a section in the navigation - or `null` if it gets no heading.
 *
 * A SECTION WITH ONLY ONE ENTRY HAS NO NAME (R19, Ulas 2026-10-16). "Finanzen"
 * (Finances) stood as a heading over exactly one destination, Budget: a heading
 * that structures nothing, only costs height and names the entry twice. The entry
 * then attaches without a heading (sidebar and the more-sheet read the same rule).
 * The overview never has a heading - it is the root. The settings sheets that list
 * ALL modules, including switched-off ones, are not navigation and keep using
 * NAV_SECTION_LABEL_KEYS directly.
 *
 * THE MORE SHEET READS THE SAME RULE (R23, D13), counted on its own list. R22 (D14)
 * had named every section there (`standalone`); the heading "Finanzen" above Budget
 * pushed the row there below the fold. The separation from the entry before is
 * carried by the group spacing.
 *
 * @param section
 * @param entryCount  Entries of the section in the SAME list
 * @returns Locale key, or null
 */
export function navSectionLabelKey(section: number, entryCount: number | undefined): string | null {
  if (section === NAV_SECTION.overview) return null;
  // `undefined >= 2` is false, so a section without a count gets no heading either.
  if (!((entryCount as number) >= 2)) return null;
  return NAV_SECTION_LABEL_KEYS[section] ?? null;
}

// Accent of a third-party row when the module brings none of its own.
export const DEFAULT_MODULE_ACCENT = 'var(--color-accent)';

const KITCHEN_CHILD_ID_SET: ReadonlySet<unknown> = new Set(KITCHEN_CHILD_IDS);
// PLANNING = what the family intends and works through (R19, Ulas 2026-10-16):
// calendar, tasks, rewards, notes, shift plan. The rewards are the counterpart of
// the tasks (points for completed work) and stood under Household, between
// inventory and nothing (i.e. last); the shift plan stood BEFORE the tasks,
// although it is the rarest destination in the group. The order INSIDE the group
// is that of BUILT_IN_MODULES respectively the router list; a user's own
// `module_order` remains untouched by it.
const PLAN_MODULE_IDS: ReadonlySet<unknown> = new Set(['calendar', 'tasks', 'rewards', 'notes', 'schedule']);
// Formerly one "Zuhause" (Home) catch-all (8 modules) - split into semantic groups
// of at most 5, so that the sidebar section carries a meaning instead of "not
// Plan/Übersicht" (not Plan/Overview).
const HOUSEHOLD_MODULE_IDS: ReadonlySet<unknown> = new Set(['kitchen', 'meals', 'recipes', 'shopping', 'housekeeping', 'waste', 'documents', 'inventory']);
const PEOPLE_MODULE_IDS: ReadonlySet<unknown> = new Set(['contacts', 'birthdays', 'health']);
const FINANCE_MODULE_IDS: ReadonlySet<unknown> = new Set(['budget']);
const MOBILE_NAV_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

function isMobileNavId(id: unknown): boolean {
  return (
    typeof id === 'string'
    && MOBILE_NAV_ID_RE.test(id)
    && id !== 'dashboard'
    && id !== 'settings'
  );
}

export function normalizeModuleOrder(order: readonly string[] = []): string[] {
  const normalized: string[] = [];
  const seen = new Set<string>();
  let hasKitchen = false;

  for (const id of Array.isArray(order) ? order : []) {
    if (id === 'kitchen' || KITCHEN_CHILD_ID_SET.has(id)) {
      if (!hasKitchen) {
        normalized.push('kitchen');
        hasKitchen = true;
      }
      continue;
    }

    if (!seen.has(id)) {
      normalized.push(id);
      seen.add(id);
    }
  }

  return normalized;
}

export function expandModuleOrder(order: readonly string[] = []): string[] {
  return normalizeModuleOrder(order).flatMap((id) => (
    id === 'kitchen' ? KITCHEN_CHILD_IDS : [id]
  ));
}

export function moduleSection(id: unknown): number {
  if (id === 'dashboard') return NAV_SECTION.overview;
  if (PLAN_MODULE_IDS.has(id)) return NAV_SECTION.plan;
  if (HOUSEHOLD_MODULE_IDS.has(id)) return NAV_SECTION.household;
  if (PEOPLE_MODULE_IDS.has(id)) return NAV_SECTION.people;
  if (FINANCE_MODULE_IDS.has(id)) return NAV_SECTION.finance;
  if (typeof id === 'string' && id.startsWith('third-party-')) return NAV_SECTION.customModules;
  return NAV_SECTION.household;
}

/** The fields a navigation item is ordered by; an item may carry any other fields too. */
export interface NavigationItemKeys {
  orderId?: string;
  module?: string;
  id?: string;
}

export function sortNavigationItems<T extends NavigationItemKeys>(items: readonly T[] = [], order: readonly string[] = []): T[] {
  const orderIndex = new Map<string | undefined, number>(
    normalizeModuleOrder(order).map((id, index): [string, number] => [id, index]),
  );

  return (Array.isArray(items) ? items : [])
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const leftId = left.item?.orderId || left.item?.module || left.item?.id;
      const rightId = right.item?.orderId || right.item?.module || right.item?.id;

      if (leftId === 'dashboard') return rightId === 'dashboard' ? left.index - right.index : -1;
      if (rightId === 'dashboard') return 1;
      if (leftId === 'settings') return rightId === 'settings' ? left.index - right.index : 1;
      if (rightId === 'settings') return -1;

      const sectionDelta = moduleSection(leftId) - moduleSection(rightId);
      if (sectionDelta !== 0) return sectionDelta;

      const leftOrderId = KITCHEN_CHILD_ID_SET.has(leftId) ? 'kitchen' : leftId;
      const rightOrderId = KITCHEN_CHILD_ID_SET.has(rightId) ? 'kitchen' : rightId;
      const leftRank = orderIndex.get(leftOrderId) ?? Number.MAX_SAFE_INTEGER;
      const rightRank = orderIndex.get(rightOrderId) ?? Number.MAX_SAFE_INTEGER;
      return leftRank - rightRank || left.index - right.index;
    })
    .map(({ item }) => item);
}

export function normalizeMobileNavOrder(order: readonly string[] = []): string[] {
  return normalizeModuleOrder(order)
    .filter(isMobileNavId)
    .slice(0, 3);
}

export function resolveMobileNavOrder(order: readonly string[] = [], availableIds: readonly string[] = []): string[] {
  const available = normalizeModuleOrder(availableIds).filter(isMobileNavId);
  const availableSet = new Set(available);
  const resolved: string[] = [];

  for (const id of [
    ...normalizeMobileNavOrder(order),
    ...DEFAULT_MOBILE_NAV_ORDER,
    ...available,
  ]) {
    if (availableSet.has(id) && !resolved.includes(id)) {
      resolved.push(id);
    }
    if (resolved.length === 3) break;
  }

  return resolved;
}

/** The kitchen group in the built-in module list, with its four children. */
export interface KitchenGroup {
  id: 'kitchen';
  children: { id: string; enabled: boolean }[];
  enabledChildren: number;
  enabled: boolean;
}

export function groupBuiltInModules<T extends { id?: string } = any>(
  disabledModules: readonly string[] = [],
  definitions: readonly T[] = [],
): Array<T | KitchenGroup> {
  const disabled = new Set(Array.isArray(disabledModules) ? disabledModules : []);
  const children = KITCHEN_CHILD_IDS.map((id) => ({
    id,
    enabled: !disabled.has(id),
  }));
  const enabledChildren = children.filter((child) => child.enabled).length;
  const kitchen: KitchenGroup = {
    id: 'kitchen',
    children,
    enabledChildren,
    enabled: enabledChildren > 0,
  };
  const grouped: Array<T | KitchenGroup> = [];
  let kitchenInserted = false;

  for (const definition of Array.isArray(definitions) ? definitions : []) {
    if (definition?.id === 'kitchen' || KITCHEN_CHILD_ID_SET.has(definition?.id)) {
      if (!kitchenInserted) {
        grouped.push(kitchen);
        kitchenInserted = true;
      }
      continue;
    }

    grouped.push(definition);
  }

  if (!kitchenInserted) {
    grouped.push(kitchen);
  }

  return grouped;
}
