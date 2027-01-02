/**
 * Part of the navigation sheet (modules-navigation.ts): its rows as data.
 * Purpose: which rows the sheet has, in which order, which are hidden, what is saved of them.
 *          Pure functions, no DOM: the view (view.ts) draws from these rows, nothing is read back.
 */
import { t } from '/i18n.js';
import type { Preferences } from '/settings/preferences-cache.ts';
import { thirdPartyStatusLabel } from '/settings/components.ts';
import {
  BUILT_IN_MODULES,
  KITCHEN_CHILD_IDS,
  KITCHEN_CHILD_LABEL_KEYS,
  NAV_SECTION,
  NAV_SECTIONS,
  expandModuleOrder,
  moduleSection,
  normalizeMobileNavOrder,
  normalizeModuleOrder,
  resolveMobileNavOrder,
  sortNavigationItems,
} from '/shell/module-order.ts';
import { MODULE_ICON } from '/nav-icons.ts';
import { moduleDisplayLabel } from '/utils/extension-i18n.ts';
import { canAccessNavModule } from '/permissions.ts';

export type KitchenChild = { id: string; label?: string; icon: string; enabled?: boolean; hidden?: boolean };

export type NavigationRow = {
  type: string;
  id: string;
  orderId: string;
  section: number;
  label: string;
  icon: string;
  enabled?: boolean;
  hidden?: boolean;
  locked?: boolean;
  sortable?: boolean;
  menuHidden?: boolean;
  children?: KitchenChild[];
  enabledChildren?: number;
  status?: string;
  error?: string;
  toggleDisabled?: boolean;
  hasError?: boolean;
  accent?: string;
};

export type ThirdPartyModule = {
  id: string;
  name?: string;
  enabled?: boolean;
  status?: string;
  icon?: string;
  accent?: string;
  error?: string;
  menu?: { icon?: string; show?: boolean; labelKey?: string; label?: string } | null;
};

// Baut die geordnete Liste der Navigations-Rows: gesperrte, gewöhnliche, Kitchen
// (als ein expandierbarer Eintrag) und Drittanbieter-Module — sortiert nach der
// normalisierten Modul-Reihenfolge der Preferences.
export function buildRows(preferences: Preferences, thirdPartyModules: ThirdPartyModule[]): NavigationRow[] {
  const disabled = new Set(Array.isArray(preferences.disabled_modules) ? preferences.disabled_modules : []);
  // Zwei Mengen, zwei Fragen (#673): `disabled` = gibt es im Haushalt nicht,
  // `hidden` = will ich nicht in meiner Navigation sehen. Siehe parseHiddenModules
  // in server/routes/preferences.js.
  const hidden = new Set(Array.isArray(preferences.hidden_modules) ? preferences.hidden_modules : []);
  const kitchenChildren = KITCHEN_CHILD_IDS.map((id) => ({
    id,
    label: t(KITCHEN_CHILD_LABEL_KEYS[id]),
    icon: MODULE_ICON[id as keyof typeof MODULE_ICON],
    enabled: !disabled.has(id),
    hidden: hidden.has(id),
  }));

  const rows: NavigationRow[] = [];
  let kitchenInserted = false;

  for (const module of BUILT_IN_MODULES) {
    if (KITCHEN_CHILD_IDS.includes(module.id)) continue;
    rows.push({
      type: 'built-in',
      id: module.id,
      orderId: module.id,
      section: moduleSection(module.id),
      label: t(module.labelKey),
      icon: MODULE_ICON[module.id as keyof typeof MODULE_ICON],
      enabled: module.locked || !disabled.has(module.id),
      hidden: hidden.has(module.id),
      locked: module.locked === true,
      sortable: module.locked !== true,
    });
  }

  const kitchenEnabledChildren = kitchenChildren.filter((child) => child.enabled).length;
  const kitchenRow: NavigationRow = {
    type: 'kitchen',
    id: 'kitchen',
    orderId: 'kitchen',
    section: NAV_SECTION.household,
    label: t('nav.kitchen'),
    icon: MODULE_ICON.kitchen,
    children: kitchenChildren,
    enabledChildren: kitchenEnabledChildren,
    enabled: kitchenEnabledChildren > 0,
    // Die Kueche ist EIN Eintrag in der mobilen Navigation, aber vier in der
    // Seitenleiste. Ihr Ausblenden-Knopf steht deshalb fuer die Gruppe: er gilt
    // als gedrueckt, wenn kein aktives Kind mehr sichtbar ist, und die einzelnen
    // Kinder bleiben im aufgeklappten Feld getrennt schaltbar.
    hidden: kitchenGroupHidden(kitchenChildren),
    locked: false,
    sortable: true,
  };

  // Einkauf bekommt NEBEN der Kueche einen eigenen Kandidaten fuer die drei
  // mobilen Plaetze (#2919) - `section: mobileOnly` haelt ihn aus der
  // Seitenleisten-Sortierung heraus (sectionRows/desktopGroup lesen nur
  // NAV_SECTIONS), `mobileCandidates` fragt dagegen kein `section` ab. Das
  // eigene `id: 'shopping'` laesst `setHidden()` ihn zusammen mit dem
  // Kuechen-Kind ausblenden, ohne eigenen Schalter; `type: 'mobile-only'` haelt
  // ihn aus `hideable()` (sonst zaehlte er in `hidden_modules` doppelt).
  const shoppingDirectRow: NavigationRow = {
    type: 'mobile-only',
    id: 'shopping',
    orderId: 'shopping-direct',
    section: NAV_SECTION.mobileOnly,
    label: t('nav.shopping'),
    icon: MODULE_ICON.shopping,
    enabled: !disabled.has('shopping'),
    hidden: hidden.has('shopping'),
    locked: false,
    sortable: true,
  };

  // A custom module the person may not open gets no row (#3860).
  const thirdPartyRows = thirdPartyModules
    .filter((module) => canAccessNavModule(`third-party-${module.id}`))
    .map((module): NavigationRow => {
      const menuHidden = module.menu?.show === false;
      return {
        type: 'third-party',
        id: module.id,
        orderId: `third-party-${module.id}`,
        section: NAV_SECTION.customModules,
        label: moduleDisplayLabel(module),
        icon: module.menu?.icon || module.icon || 'box',
        enabled: module.enabled && module.status === 'enabled',
        status: menuHidden ? t('settings.modulesMenuDisabled') : thirdPartyStatusLabel(module),
        error: module.error,
        toggleDisabled: module.status === 'error',
        hasError: module.status === 'error',
        menuHidden,
        sortable: !menuHidden,
        accent: module.accent,
        locked: false,
      };
    });

  // Kitchen an erster Definitionsposition einfügen (vor das erste Haushalts-Modul),
  // damit es konsistent mit der globalen Navigation erscheint.
  const ordered: NavigationRow[] = [];
  for (const row of rows) {
    if (!kitchenInserted && ['housekeeping', 'documents', 'rewards', 'contacts', 'birthdays', 'health', 'budget'].includes(row.id)) {
      ordered.push(kitchenRow, shoppingDirectRow);
      kitchenInserted = true;
    }
    ordered.push(row);
  }
  if (!kitchenInserted) ordered.push(kitchenRow, shoppingDirectRow);
  ordered.push(...thirdPartyRows);

  // Die gespeicherte Reihenfolge gilt nur innerhalb der drei Navigationsgruppen.
  // Dashboard und Settings bleiben an ihren festen Positionen.
  const normalizedOrder = normalizeModuleOrder(preferences.module_order || []);
  return sortNavigationItems(ordered, normalizedOrder);
}

/**
 * Gilt die Kueche als ausgeblendet? Die Gruppe ist kein eigener Zustand, sondern
 * eine Aussage ueber ihre Kinder: ausgeblendet, wenn kein sichtbares mehr uebrig
 * ist. Die eine Regel, beim Aufbau und nach jedem Umlegen gelesen (#790).
 */
export function kitchenGroupHidden(children: Array<Pick<KitchenChild, 'enabled' | 'hidden'>> = []) {
  const relevant = children.filter((child) => child.enabled);
  if (!relevant.length) return false;
  return relevant.every((child) => child.hidden);
}

/** Was ich in einer Zeile ausblenden kann: das Modul selbst, bei der Kueche ihre Kinder, bei gesperrten und fremden nichts. */
const hideable = (row: NavigationRow) => row.children ?? (row.type === 'built-in' && !row.locked ? [row] : []);

/** Legt ein Modul fuer mich um; die Kueche nimmt ihre aktiven Kinder mit, vier einzelne sind die Gruppe. */
export function setHidden(rows: NavigationRow[], id: string, hidden: boolean) {
  for (const row of rows) {
    if (row.id === id) row.hidden = hidden;
    if (!row.children) continue;
    for (const child of row.children) {
      if (child.id === id || (id === row.id && child.enabled)) child.hidden = hidden;
    }
    row.hidden = kitchenGroupHidden(row.children);
  }
}

/** Stellt meine Ausblendungen auf genau diese Ids (hiddenModuleIds), nach einem Speichern, das scheiterte. */
export function restoreHidden(rows: NavigationRow[], ids: string[]) {
  for (const row of rows) {
    for (const entry of hideable(row)) entry.hidden = ids.includes(entry.id);
    if (row.children) row.hidden = kitchenGroupHidden(row.children);
  }
}

/** Die Zeilen einer Gruppe in ihrer Reihenfolge. */
export const sectionRows = (rows: NavigationRow[], section: number) => rows.filter((row) => row.section === section);

/**
 * Die Zeilen mit einer an neuem Platz; `from` und `to` zaehlen unter den Zeilen der Gruppe. Ein Zug
 * ueber die Gruppengrenze gibt es nicht: die Reihenfolge gilt nur innerhalb der Gruppe.
 */
export function moveRow(rows: NavigationRow[], section: number, from: number, to: number): NavigationRow[] {
  const group = sectionRows(rows, section);
  if (!group[from] || !group[to]) return rows;
  group.splice(to, 0, ...group.splice(from, 1));
  // An ihren Stellen in der Liste: die anderen Gruppen und die Auswahl der drei Plaetze bleiben, wie sie sind.
  return rows.map((row) => (row.section === section ? group.shift()! : row));
}

/** Ein Schritt nach oben (-1) oder unten (1), an gesperrten Zeilen vorbei; am Rand bleibt alles, wie es ist. */
export function stepRow(rows: NavigationRow[], orderId: string, delta: number): NavigationRow[] {
  const row = rows.find((entry) => entry.orderId === orderId);
  if (!row?.sortable) return rows;
  const group = sectionRows(rows, row.section);
  const sortable = group.filter((entry) => entry.sortable);
  const target = sortable[sortable.indexOf(row) + delta];
  return target ? moveRow(rows, row.section, group.indexOf(row), group.indexOf(target)) : rows;
}

/** Die Ids, wie das Blatt sie zeigt: Gruppe fuer Gruppe, die Kueche als EIN Eintrag. */
export function shownOrder(rows: NavigationRow[]) {
  return NAV_SECTIONS.flatMap((section) => sectionRows(rows, section).filter((row) => row.sortable).map((row) => row.orderId));
}

/**
 * Was ich ausgeblendet habe (#673). Die Kueche zaehlt mit ihren Kindern, nie als Gruppe: sie gilt
 * auch dann als ausgeblendet, wenn ein Kind nur haushaltweit aus ist, und das darf nicht als meine
 * Wahl gespeichert werden (#790).
 */
export function hiddenModuleIds(rows: NavigationRow[]) {
  return rows.flatMap<KitchenChild | NavigationRow>(hideable)
    .filter((entry) => entry.hidden)
    .map((entry) => entry.id);
}

/** Was in der unteren Leiste stehen kann. Was ich ausblende, wird mir auch dort nicht angeboten (#673). */
export function mobileCandidates(rows: NavigationRow[]) {
  return rows.filter((row) => row.enabled && !row.hidden && !row.locked && row.sortable && !row.menuHidden);
}

/** Meine drei Plaetze, aufgeloest gegen das, was noch zur Wahl steht. */
export const mobilePlaces = (order: string[] | undefined, rows: NavigationRow[]) => (
  resolveMobileNavOrder(order, mobileCandidates(rows).map((row) => row.orderId))
);

/**
 * The bar with a choice that still waits to be saved. A module that already stands on another place
 * gives that one the module it takes over from, so none is named twice (#4032).
 */
export function withChoice(bar: string[], { index, orderId }: { index: number; orderId: string }): string[] {
  return bar.map((id, slot) => (slot === index ? orderId : id === orderId ? bar[index] : id));
}

/**
 * What is stored when `orderId` was chosen and the bar shows `shown` (#3860). The bar leaves out a
 * favourite that is off or faulty right now and fills up from the defaults, so its places are not
 * the stored ones. The bar up to the chosen place is kept as shown, with every later favourite; an
 * unavailable one keeps its position while there is room, the earliest gives way first. One the
 * person hid is not unavailable: hiding gives its place away (#790).
 */
export function placesAfterChoice(stored: string[], rows: NavigationRow[], shown: string[], orderId: string): string[] {
  const available = new Set(mobileCandidates(rows).map((row) => row.orderId));
  const hidden = new Set(rows.filter((row) => row.hidden).map((row) => row.orderId));
  const parked = stored.filter((id) => !available.has(id) && !hidden.has(id));
  if (!parked.length) return shown;
  const index = shown.indexOf(orderId);
  const places = shown.filter((id, slot) => slot <= index || stored.includes(id));
  const room = Math.max(0, 3 - places.length);
  for (const id of room ? parked.slice(-room) : []) {
    const before = stored.slice(0, stored.indexOf(id)).filter((other) => available.has(other) || places.includes(other));
    places.splice(before.length, 0, id);
  }
  return places;
}

/**
 * Save-Payload dieses Blatts: ausschliesslich Persönliches.
 *
 * Bis zur Critique vom 2026-08-16 gab es hier zwei Payloads - eine für
 * Mitglieder (nur Reihenfolge) und eine für Admins (Reihenfolge PLUS
 * `disabled_modules`), weil der haushaltweite Schalter auf demselben Blatt
 * stand. Beides ist weg: der Schalter wohnt auf `modules-active`, und damit
 * schickt dieses Blatt für JEDE Rolle denselben Satz Schlüssel. Eine Payload,
 * die nicht mehr wissen muss, wer sie absendet, kann auch nicht mehr die
 * falsche sein.
 *
 * Verwaiste IDs sind unkritisch: normalizeModuleOrder filtert nicht gegen die
 * aktivierten Module, aber buildRows sortiert nur - eine ID ohne passende Zeile
 * bleibt wirkungslos.
 */
export function buildOrderPayload(visibleGlobalOrder: string[], savedOrder: string[] = []) {
  const order = expandModuleOrder(visibleGlobalOrder);
  const saved = expandModuleOrder(savedOrder);
  // Was das Blatt nie gezeigt hat, darf es weder loeschen noch verschieben: ein
  // Mitglied bekommt nur die eingeschalteten Drittanbieter-Module, ein
  // ausgeschaltetes steht nicht in seiner Liste (Codex-Review zu PR #790). Es
  // bleibt hinter dem Eintrag seiner Sektion, hinter dem es gespeichert ist,
  // sonst vor dem naechsten; steht keiner da, kommt es ans Ende (#3781).
  saved.forEach((id, index) => {
    if (order.includes(id)) return;
    const neighbour = (other: string) => moduleSection(other) === moduleSection(id) && order.includes(other);
    const before = saved.slice(0, index).reverse().find(neighbour);
    const after = saved.slice(index + 1).find(neighbour);
    const at = before ? order.indexOf(before) + 1 : after ? order.indexOf(after) : order.length;
    order.splice(at, 0, id);
  });
  return {
    module_order: order,
  };
}

export function buildMobileNavigationPayload(order: string[]) {
  return {
    mobile_nav_order: normalizeMobileNavOrder(order),
  };
}
