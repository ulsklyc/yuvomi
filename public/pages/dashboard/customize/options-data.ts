import { api } from '/api.js';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { WIDGET_SIZE_OPTIONS } from '/utils/dashboard-widgets.js';

/** Eine waehlbare Kategorie: Aufgaben-Kategorie (`key`) oder Notiz-Kategorie (`id`). */
export interface CategoryChoice {
  key?: string;
  id?: number;
  name?: string;
  label_key?: string | null;
  scope?: string;
}

/** Eine Einkaufsliste im Optionen-Dialog. */
export interface ShoppingListChoice {
  id: number;
  name: string;
}

/** Ein waehlbarer Kalender (eigener, synchronisierter oder Abo). */
export interface CalendarChoice {
  key: string;
  name: string;
}

/** Ein Abfalltyp im Optionen-Dialog. */
export interface WasteTypeChoice {
  id: number;
  name: string;
}

export function widgetSizeClass(size: string) {
  return WIDGET_SIZE_OPTIONS.includes(size) ? `widget-size--${size}` : 'widget-size--1x1';
}

export function renderSizeMiniGrid(size: string) {
  // `data-size`: woran syncCustomizeControls erkennt, ob die Form noch stimmt.
  return html`<span class="widget-size-mini" aria-hidden="true" data-size=${size}>${renderSizeMiniGridCells(size)}</span>`;
}

export function renderSizeMiniGridCells(size: string) {
  // 2x2-Basisraster statt 4x4: die vier Presets unterscheiden sich nur in
  // Breite/Höhe 1 vs. 2 - auf 16 winzigen Zellen war das kaum ablesbar und
  // die Buttons wirkten identisch (Audit A1-17).
  const [cols, rows] = size.split('x').map(Number);
  const cells = Array.from({ length: 4 }, (_, i) => {
    const col = (i % 2) + 1;
    const row = Math.floor(i / 2) + 1;
    return html`<span class=${col <= Math.min(cols, 2) && row <= Math.min(rows, 2) ? 'is-active' : ''}></span>`;
  });
  return html`${cells}`;
}

/* WIDGET-OPTIONEN (#814) - was ein Widget zeigt, nicht nur ob und wie gross.
 *
 * DIE OPTIONEN GEHOEREN DEM FRONTEND, wie die Widget-Ids seit jeher: der Server
 * speichert `options` als Form und weiss nicht, was drinsteht (preferences.js,
 * `normalizeWidgetOptions`). Eine serverseitige Registry „welches Widget kennt
 * welche Option" waere der billige Anfang und danach der Preis jedes weiteren
 * Widgets. Was der Browser daraus macht, sind Query-Parameter, die die Route
 * ohnehin versteht - kein zweiter Filterweg.
 *
 * WARUM EIN EIGENER DIALOG statt eines weiteren Steuerelements in der Leiste:
 * die Kachelleiste traegt Griff, Reihenfolge, vier Groessen und Ausblenden; eine
 * Kategorienauswahl daneben kippt sie auf 1x1-Kacheln ins Ueberlaufen (die
 * Lehre aus dem alten Groessen-Select, Critique P1). Der Knopf oeffnet, was
 * Platz braucht.
 */

/* Das Etikett einer Kategorie - dieselbe Regel wie im Aufgabenmodul
 * (`catLabel` in pages/tasks.js): die mitgelieferten Kategorien tragen einen
 * i18n-Schluessel, die selbst angelegten ihren Namen. Wer hier `key` anzeigt,
 * stellt „household" neben „Einkaufen" in dieselbe Liste. */
export function taskCategoryLabel(category: CategoryChoice | null | undefined) {
  if (!category) return '';
  return category.label_key ? t(category.label_key) : (category.name || category.key);
}

/** Kategorien der Aufgaben - nur wenn der Dialog sie braucht, und nur einmal. */
let taskCategoriesCache: CategoryChoice[] | null = null;
export async function loadTaskCategories(): Promise<CategoryChoice[]> {
  if (taskCategoriesCache) return taskCategoriesCache;
  try {
    const res = await api.get('/tasks/categories');
    taskCategoriesCache = Array.isArray(res?.data) ? res.data : [];
  } catch {
    taskCategoriesCache = [];
  }
  return taskCategoriesCache as CategoryChoice[];
}

/** Waste-Typen fuer den Optionen-Dialog - nur wenn er sie braucht, und nur einmal. Wie loadTaskCategories(). */
let wasteTypesCache: WasteTypeChoice[] | null = null;
export async function loadWasteTypes(): Promise<WasteTypeChoice[]> {
  if (wasteTypesCache) return wasteTypesCache;
  try {
    const res = await api.get('/waste/types');
    wasteTypesCache = Array.isArray(res?.data) ? res.data : [];
  } catch {
    wasteTypesCache = [];
  }
  return wasteTypesCache as WasteTypeChoice[];
}

/**
 * Die Einkaufslisten fuer den Optionen-Dialog (#1818). Bewusst OHNE Cache und
 * mit `null` im Fehlerfall, wie bei den Notiz-Kategorien: eine eben angelegte
 * Liste muss waehlbar sein, und ein Dialog ohne Katalog darf eine bestehende
 * Auswahl nicht als "nichts gewaehlt" speichern.
 */
export async function loadShoppingLists(getLists = (path: string) => api.get(path)): Promise<ShoppingListChoice[] | null> {
  try {
    const res = await getLists('/shopping');
    return Array.isArray(res?.data) ? res.data : null;
  } catch {
    return null;
  }
}

/**
 * Die waehlbaren Kalender fuer den Optionen-Dialog der Kalender-Kachel (#2062):
 * eigene, synchronisierte und Abos, unter dem Schluessel des Kalendermoduls.
 * Sie stehen als `sources` neben den eigenen Kalendern von
 * `/calendar/calendars`. Ohne Cache und mit `null` im Fehlerfall, wie die
 * Einkaufslisten: ein Dialog ohne Katalog darf eine bestehende Auswahl nicht
 * als "nichts gewaehlt" speichern.
 */
export async function loadCalendarSources(getSources = (path: string) => api.get(path)): Promise<CalendarChoice[] | null> {
  try {
    const res = await getSources('/calendar/calendars');
    return Array.isArray(res?.sources) ? res.sources : null;
  } catch {
    return null;
  }
}

export async function loadNoteCategories(getCategories = (path: string) => api.get(path)): Promise<CategoryChoice[] | null> {
  try {
    const res = await getCategories('/notes/categories');
    return Array.isArray(res?.data) ? res.data : null;
  } catch {
    return null;
  }
}
