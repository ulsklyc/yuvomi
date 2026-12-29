/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { t, getNumberFormat } from '/i18n.js';
import { pantryQuantityLabel } from '/shared/pantry-units.ts';
import { daysUntil, pantryExpiryPhrase, pantryItemStatus } from '/utils/pantry-status.ts';
import { state, intents } from './state.ts';
import type { PantryItem, PantryBadge, PantryQuantity, PantryStock } from './types.ts';

/** Die Menge, die die Zeile ZEIGT: die Absicht, sonst der Serverstand. */
export function quantityOf(item: PantryItem): number {
  const intent = intents.get(item?.id);
  return intent ? intent.quantity : Number(item?.quantity ?? 0);
}

/**
 * Der Artikel, wie ihn die Zeile zeigt.
 *
 * Als Kopie statt als Einzelwert, weil die Menge in abgeleitete Angaben
 * einfliesst - Badges, Bestandsstatus, Fehlmenge. So bleiben `quantityText`,
 * `pantryItemStatus` und `shortfallText` unveraendert und bekommen einfach den
 * ueberlagerten Artikel.
 */
export function withIntent(item: PantryItem): PantryItem {
  const intent = intents.get(item?.id);
  return intent ? { ...item, quantity: intent.quantity } : item;
}

// --------------------------------------------------------
// Formatierung
// --------------------------------------------------------

/**
 * Menge ohne überflüssige Nachkommastellen: 2 bleibt "2", 2,5 wird lokalisiert.
 * getNumberFormat() formatiert in der Format-Locale der Region - die
 * Zahlenformat-Präferenz ist von der UI-Sprache entkoppelt (#521).
 */
export function formatQuantity(value: number | string): string {
  return getNumberFormat({ maximumFractionDigits: 2 }).format(Number(value) || 0);
}

/**
 * Einheit übersetzen, mit Rückfall auf den Rohwert. Alle Schreibpfade der App
 * normalisieren über normalizePantryUnit() auf die zehn kanonischen Einheiten,
 * ein unbekannter Wert ist also nicht über die Oberfläche erreichbar - wohl
 * aber über einen direkten Datenbankzugriff, einen Fremdimport oder eine
 * künftige Einheit, deren Locale-Key noch fehlt. Ohne diesen Rückfall stünde
 * dann der nackte Schlüssel in der Zeile („1 pantry.units.Stk"), und zwar an
 * der Stelle, an der die Menge steht. Der Rohwert ist immer noch lesbar.
 */
export function unitLabel(unit: string | null | undefined): string {
  const key = `pantry.units.${unit}`;
  const label = t(key);
  return label === key ? String(unit ?? '') : label;
}

/** „6 Dosen", nicht „6 Dose": die Einheit flektiert mit der Menge (W2). */
export function quantityText(item: PantryQuantity): string {
  return pantryQuantityLabel(item.quantity as number | string, item.unit as string, { t, formatNumber: formatQuantity });
}

/**
 * Ablauf-Badge als { text, tone } oder null. Bewusst nur für abgelaufen/bald:
 * ein Badge auf jeder Zeile wäre Ornament und würde genau die Zeilen entwerten,
 * die wirklich Aufmerksamkeit brauchen.
 */
export function expiryBadge(item: PantryItem): PantryBadge | null {
  const { expiry } = pantryItemStatus(item, state.todayKey);
  if (!expiry) return null;

  // Der Satz kommt aus pantryExpiryPhrase(), den auch die Dashboard-Kachel
  // „Läuft bald ab" spricht - dieselbe Charge heisst an beiden Orten gleich.
  const phrase = pantryExpiryPhrase(daysUntil(item.expires_on, state.todayKey));
  return {
    tone: expiry === 'expired' ? 'danger' : 'warning',
    text: phrase.count === undefined ? t(phrase.key) : t(phrase.key, { count: phrase.count }),
  };
}

/**
 * "Bought today / yesterday / N days ago" (#2883), or null without a date. Exact
 * days at any age: the number is the point. A day ahead of the household's today
 * (its zone moved) reads as today.
 */
export function boughtText(item: PantryItem): string | null {
  if (!item.purchased_on) return null;
  const days = -daysUntil(item.purchased_on, state.todayKey);
  if (days <= 0) return t('pantry.boughtToday');
  if (days === 1) return t('pantry.boughtYesterday');
  return t('pantry.boughtDays', { count: days });
}

/**
 * "Out of stock" / "Running low" from a product's stock ({ out, low }, see
 * pantryProductStock). Low and out belong to the product (#1448, step 3): the
 * badge stands on the row that stands for the product, never on a batch row
 * under it.
 */
export function stockBadge(stock: PantryStock | null | undefined): PantryBadge | null {
  if (!stock) return null;
  if (stock.out) return { tone: 'danger', text: t('pantry.badgeOut') };
  if (stock.low) return { tone: 'warning', text: t('pantry.badgeLow') };
  return null;
}
