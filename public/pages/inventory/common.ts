/**
 * Write rights, labels, select options, constants and small helpers that more than one part uses.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { t, getLocale, getNumberFormat } from '/i18n.js';
import { html } from 'lit-html';
import { repeat } from 'lit-html/directives/repeat.js';
import { todayKey } from '/shared/date.js';
import { mayWritePath } from '/utils/module-access.js';
import { canChangeRecord } from '/permissions.js';
import { inventoryState, state } from './state.ts';
import type { Markup } from '/utils/lit-draw.ts';
import type { InventoryCategory, InventoryItem } from './types.ts';

/**
 * Darf dieses Konto ins Inventar schreiben? Regel 1 in utils/module-access.js.
 * Als Funktion, damit jedes Neuzeichnen neu fragt (ein Rechtewechsel kommt
 * ohne Reload an).
 *
 * WAS BEI `read` BLEIBT: Suche, Kennzahlen, Fristen-Filter, Kategorien, die
 * Zeile mit Status und Frist als ZEICHEN - und der Tipp auf sie, der die
 * Detailansicht oeffnet. Die war schon immer eine Leseansicht (Regel 9); bei
 * `read` nennt sie zusaetzlich, was sonst nur das Formular zeigte: den
 * Erinnerungs-Vorlauf und das Monats-Intervall einer Frist.
 * WAS GEHT: Anlegen (FAB, Leerzustand samt Einladungstext), „Bearbeiten" und
 * „Loeschen" der Detailansicht, „Erledigt" an einer faelligen Frist und die
 * Verwaltung von Orten und Kategorien (Regel 7). Belege lesen und oeffnen
 * folgt weiter dem Dokumente-Recht (attachmentDetailEntries), verknuepfte
 * Buchungen dem Budget-Recht (showsBookings).
 *
 * KEIN WANDTABLETT: ein Display fuehrt `inventory` nicht in seiner Scope-Liste
 * (server/display-scopes.js) und erreicht diese Seite nicht; ein
 * `actingAsDisplay()` davor braucht es hier nicht.
 */
export function readOnly() {
  return !mayWritePath('/inventory');
}


/**
 * Darf ich DIESEN Gegenstand aendern? Ohne `inventory_edit_others` nur, was ich
 * angelegt habe: ein fremder steht als vollstaendige Leseansicht da, ohne
 * Bearbeiten, Loeschen und "Erledigt" (der Server antwortet sonst 403
 * `not_owner`).
 */
export function mayChangeItem(item: InventoryItem | null | undefined) {
  if (readOnly() || !item) return false;
  return canChangeRecord('inventory', item.created_by != null && Number(item.created_by) === Number(inventoryState._userId));
}

/** Client-Spiegel von items.js#categoryTracksOdometer - dieselbe Flagge (state.categories),
 *  kein hartcodierter 'vehicles'-Vergleich mehr (Review #1257). */
export function categoryTracksOdometer(categoryKey: string) {
  return state.categories.find((c) => c.key === categoryKey)?.tracks_odometer === 1;
}

export function statusLabel(status: string) {
  return t(`inventory.status${status.charAt(0).toUpperCase()}${status.slice(1)}`);
}

// Label einer Kategorie aufloesen: Seed-Kategorien tragen label_key (i18n),
// benutzerdefinierte tragen name - gleiches Muster wie tasks.js#catLabel.
export function categoryLabel(category: Pick<InventoryCategory, 'key' | 'name' | 'label_key'> | null | undefined) {
  if (!category) return '';
  return category.label_key ? t(category.label_key) : (category.name || category.key);
}

// Gleiche Aufloesung fuer die vom Server denormalisierten category_name/
// category_label_key-Felder eines Items (JOIN in server/routes/inventory/items.js).
export function itemCategoryLabel(item: InventoryItem) {
  return item.category_label_key ? t(item.category_label_key) : (item.category_name || item.category);
}

// Kategorie-Auswahl des Gegenstands-Formulars. Eigene Funktion, damit der Guard
// sie mit einer Seed-Kategorie (name = NULL) fuettern kann: genau die stand
// zuvor unbeschriftet in der Liste, weil hier c.name statt categoryLabel() las
// (#783).
export function categoryOptions(categories: InventoryCategory[]): Markup {
  return html`${repeat(categories, (c) => c.key, (c) => html`<option value=${c.key}>${categoryLabel(c)}</option>`)}`;
}
/** Die Optionen der Ortsauswahl: ohne Ort, dann jeder Ort mit seinen Unterorten. */
export function locationOptions(): Markup {
  const options: Markup[] = [html`<option value="">${t('inventory.unlocated')}</option>`];
  for (const root of state.locations) {
    options.push(html`<option value=${root.id}>${root.name}</option>`);
    for (const child of root.subcategories ?? []) {
      options.push(html`<option value=${child.id}>${root.name} · ${child.name}</option>`);
    }
  }
  return html`${options}`;
}


/** Uebersetzte Einheit statt des rohen DB-Codes ('km'/'mi') - jede Stelle, die
 *  eine Kilometerstand-Zahl anzeigt, muss hierueber gehen (Review #1257: eine
 *  Stelle blieb roh und zeigte "1400 km" auf Russisch statt "1400 км"). */
export function odometerUnitLabel(unit: string | null | undefined) {
  return t(`inventory.odometerUnit${unit === 'mi' ? 'Mi' : 'Km'}`);
}

/** Tausendertrennzeichen der Locale statt einer rohen Ziffernfolge - dasselbe
 *  Muster wie budget.js/dashboard.js/housekeeping.js (Review #1257). */
export function formatOdometer(value: number) {
  return getNumberFormat().format(value);
}

export const CONDITIONS = ['new', 'good', 'fair', 'poor'];
export const STATUSES = ['active', 'sold', 'disposed', 'lost'];

// Muss mit server/routes/inventory/entry-links.js#ROLES uebereinstimmen.
export const ROLES = ['purchase', 'refund', 'instalment', 'maintenance', 'accessory'];

// Muss mit server/routes/inventory/item-dates.js#MAX_TRACKED_DATES_PER_ITEM uebereinstimmen.
export const MAX_TRACKED_DATES_PER_ITEM = 10;

export function roleLabel(role: string) {
  return t(`inventory.role${role.charAt(0).toUpperCase()}${role.slice(1)}`);
}

// Lokale Kopien der gleichnamigen (nicht exportierten) Helfer aus
// public/pages/budget.js - keine gemeinsame Datei, da nur diese beiden
// Module Monatsnavigation brauchen und ein Export-Refactor von budget.js
// ausserhalb dieses Plans liegt.
function getMonthName(monthIndex: number) {
  const monthDate = new Date(2000, monthIndex, 1);
  return new Intl.DateTimeFormat(getLocale(), { month: 'long' }).format(monthDate);
}

export function formatMonthLabel(ym: string) {
  const [y, m] = ym.split('-');
  return `${getMonthName(parseInt(m, 10) - 1)} ${y}`;
}

export function addMonths(ym: string, n: number) {
  const [y, m] = ym.split('-').map(Number);
  const shifted = new Date(y, m - 1 + n, 1);
  return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}`;
}

// Der laufende Monat der ANZEIGEZONE, nicht der des Browsers - dasselbe wie in
// budget.js (#829, Nachlese #851).
export function currentMonthStr() {
  return todayKey().slice(0, 7);
}

// Gleiche Liste wie public/pages/documents.js#CATEGORIES - dort hardcodiert
// statt aus GET /documents/meta/options geladen, hier aus Konsistenz genauso.
export const DOCUMENT_CATEGORIES = ['medical', 'school', 'identity', 'insurance', 'finance', 'home', 'vehicle', 'legal', 'travel', 'pets', 'warranty', 'taxes', 'work', 'other'];

/**
 * Die Waehrung eines Kaufpreises: die gespeicherte des Gegenstands, sonst die
 * des Haushalts (so legt der Server ihn auch an).
 */
export function itemCurrency(item: InventoryItem | null | undefined) {
  return item?.currency || inventoryState._householdCurrency || 'EUR';
}
