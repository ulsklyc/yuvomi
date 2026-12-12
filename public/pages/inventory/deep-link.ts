/**
 * Deep links (`?open=`) and the change between sheet and detail column.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { state, inventoryState } from './state.ts';
import { writeFilterAddress } from './filters.ts';
import { renderList } from './views/list.ts';
import { openItemDetail } from './views/detail.ts';

/**
 * Deep-Link `?open=` in der Spaltenform: die Zeile des Gegenstands muss in der
 * Liste stehen, sonst waere die Auswahl ohne Markierung und fiele beim
 * naechsten Neuaufbau weg (master-detail.js#refresh). Unter der Schwelle loest
 * niemand den Link ein (kein Blatt, das beim Laden aufspringt), und der Filter
 * bleibt, wie die Adresse ihn nennt.
 */
export function revealDeepLinkedItem(split: Element) {
  const id = new URLSearchParams(location.search).get('open');
  if (!id) return;
  const detail = split.querySelector('.split-view__detail');
  if (!detail || getComputedStyle(detail).display === 'none') return;
  revealItem(id);
}

/**
 * Dafuer sorgen, dass die Zeile eines Gegenstands in der Liste steht. Suche
 * und Fristen-Filter fallen weg - beide ueberleben den Seitenwechsel im
 * Modulzustand, und stuende ein alter davon noch, fehlte die Zeile, und rechts
 * stuende ein Detail, das der naechste Listenaufbau samt Adresse abraeumt. Der
 * Chip bleibt, wenn der Gegenstand in seiner Kategorie liegt (eine
 * Kategorie-Adresse waehlt ihn vor); nennt die Adresse eine ANDERE Kategorie,
 * gewinnt der Gegenstand und es gilt „Alle".
 * @returns {boolean} ob es den Gegenstand gibt
 */
function revealItem(id: string | number) {
  const item = state.items.find((i) => String(i.id) === String(id));
  if (!item) return false;
  state.query = '';
  state.filterAttention = false;
  inventoryState._search?.clear();
  if (state.activeCategory != null && state.activeCategory !== item.category) {
    state.activeCategory = null;
    // Ersetzt: ein Deep-Link oder ein breiter gezogenes Fenster ist kein
    // Schritt fuer die Zurueck-Taste.
    writeFilterAddress({ category: null, open: id });
  }
  return true;
}

/**
 * Unter der Schwelle: das Blatt eines Gegenstands (utils/master-detail.js,
 * `openNarrow`). openItemDetail() laedt erst den Verlauf - das Signal des
 * Bausteins bricht ab, wenn in der Zeit Zurueck gedrueckt, das Fenster breit
 * oder die Seite verlassen wurde; dann geht kein altes Blatt mehr auf.
 */
export function openItemNarrow(id: string | number, _trigger?: unknown, { signal }: { signal?: AbortSignal } = {}) {
  const item = state.items.find((i) => String(i.id) === String(id));
  if (item) return openItemDetail(item, { signal });
  return undefined;
}

/**
 * Die Darstellung hat gewechselt (utils/master-detail.js, `onModeChange`).
 *
 * Ein `?open=` vom Telefon oeffnet nichts (kein Blatt beim Laden), der
 * Baustein merkt sich die ID. Wird das Fenster breiter, zeichnet er das
 * Detail - vorher muss links die Zeile stehen, wie beim Deep-Link in der
 * Spaltenform (eine Suche vom Telefon kann sie verbergen).
 */
export function onInventoryModeChange({ split, selectedId }: { split?: boolean; selectedId?: string | number | null }) {
  if (!split || selectedId == null) return;
  const list = inventoryState._container?.querySelector('#inventory-list');
  if (list?.querySelector(`[data-md-id="${CSS.escape(String(selectedId))}"]`)) return;
  if (revealItem(selectedId)) renderList();
}
