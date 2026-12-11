/**
 * The read-only latch, money and the labels of categories and payment methods.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { t } from '/i18n.js';
import { formatMoney } from '/utils/money.js';
import { isNavModuleReadOnly } from '/permissions.js';
import { fitMetricLeads } from '/utils/metric-card.js';
import { directive } from 'lit-html/directive.js';
import { ElementAttributes, draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from './state.ts';
import type { Subscription } from './types.ts';

export const SUBSCRIPTION_COLOR_DEFAULT = '#0F766E';

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P7)
// --------------------------------------------------------

/**
 * Darf dieser Nutzer Abos pflegen? Die Abos sind ein Budget-Reiter und liegen
 * unter `/budget/subscriptions`, also fragt die Seite dasselbe Modul wie
 * budget.js. Ohne diese Frage trug sie bei `budget: read` jeden Schreibweg:
 * anlegen, bearbeiten, verlaengern, loeschen (Knopf UND Wischgeste),
 * Kategorien und Zahlungsarten, Monatsbudget und Basiswaehrung.
 */
export function readOnly() {
  return isNavModuleReadOnly('budget');
}

// Jede `data-action` dieser Seite, die NICHT schreibt: nur `view`, der Weg in
// die Leseansicht eines Abos. Eine Positivliste - eine morgen ergaenzte Aktion
// ist damit standardmaessig gesperrt statt standardmaessig offen.
export const READ_SAFE_ACTIONS = new Set(['view']);

/** Draws `markup` in place of the children (fresh nodes, utils/lit-draw.ts). */
export function setHtml(element: Element, markup: Markup) {
  draw(element, markup);
  // Leitzahl in fester Stufe, kleiner nur bei Ueberlauf (R23, D12).
  fitMetricLeads(element);
}

class ImageSource extends ElementAttributes {
  protected attributes([url]: unknown[]) {
    return { src: String(url) };
  }
}

/**
 * The `src` of a logo (`<img ${imageSource(url)} alt="">`): the logo is stored as a `data:image/`
 * URL (the server refuses anything else, routes/subscriptions.js), which `safeUrl()` refuses for a
 * URL binding (LIT-URL); for an image it is no script. `lazyImage()` would add `loading="lazy"`,
 * which the markup strings never wrote.
 */
export const imageSource = directive(ImageSource);

/** The body of a dialog drawn by lit-html (`openModal({ mount })`). */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}

// Format aus utils/money.js - EINE Quelle für das ganze Budget-Modul. Vorher
// hatte jede der drei Page-Dateien einen eigenen Formatierer, sodass dieselbe
// Zahl in zwei Untertabs verschieden geschrieben sein konnte (Critique P0).
// Abo-Beträge tragen die Rolle `plain`: Rechnungsbeträge ohne Kontorichtung,
// also kein Vorzeichen und keine Ampelfarbe.
export function money(amount: number | null | undefined, currency: string = state.summary?.base_currency || state.settings.base_currency) {
  return formatMoney(amount, currency);
}

// EINE ZEILE SAGT SELBST, WIE SIE HEISST. Vorher stand hier eine Karte von
// englischen Vorgabe-NAMEN auf i18n-Schluessel, und daneben - fuer die
// Zahlungsarten - gar nichts: dieselbe Liste stand halb uebersetzt da (#950).
// Eine Namenskarte kann auch nicht wissen, ob 'Other' die Vorgabe oder eine
// selbst angelegte Zeile desselben Namens meint. Seit Migration 170 tragen
// beide Tabellen `label_key`, wie task_categories, contact_categories und
// inventory_categories es laengst tun; Umbenennen loescht ihn, dann gilt der
// eigene Name. Der Rueckfall ist das leere Fach, nicht ein englisches Wort.
/** Was eine Bezeichnung braucht: ein Eintrag aus /meta oder die Namens- und Schluesselfelder eines Abos. */
interface LabelSource {
  name?: string | null;
  label_key?: string | null;
}

function metaLabel(item: LabelSource | null | undefined, emptyKey: string) {
  if (item?.label_key) return t(item.label_key);
  return item?.name || t(emptyKey);
}

export function categoryLabel(category: LabelSource | null | undefined) {
  return metaLabel(category, 'subscriptions.uncategorized');
}

export function paymentMethodLabel(method: LabelSource | null | undefined) {
  return metaLabel(method, 'subscriptions.unspecified');
}

// Ein Abo traegt Kategorie und Zahlungsart denormalisiert (JOIN in
// routes/subscriptions.js), also als zwei lose Felder statt als Zeile. Diese
// beiden setzen sie wieder zusammen, damit dieselbe Regel greift wie ueberall
// sonst - genau so macht es inventory.js mit `itemCategoryLabel`. Ohne sie
// laesst sich ein Aufrufer leicht mit dem nackten `*_name` abspeisen, und
// genau daran hing #950.
export function rowCategoryLabel(row: Subscription | null | undefined) {
  return categoryLabel({ name: row?.category_name, label_key: row?.category_label_key });
}

export function rowPaymentMethodLabel(row: Subscription | null | undefined) {
  return paymentMethodLabel({ name: row?.payment_method_name, label_key: row?.payment_method_label_key });
}
