/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { t } from '/i18n.js';
import { html } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { priceReadText, itemPriceCents } from '../prices.ts';
import { filterItemsByShop } from '../model.ts';

/**
 * Ein geschaetzter Betrag (#1003): sichtbar "~ 3,00 €", gesprochen
 * "ungefaehr 3,00 €". Ein `aria-label` an einem rollenlosen `<span>` ist nach
 * ARIA 1.2 verboten und wird von Screenreadern uebergangen - sie laesen
 * "Tilde 3,00 €". Darum stehen Anzeige und Wortlaut getrennt.
 * @param {string} formatted
 */
export function estimatedPrice(formatted: string): Markup {
  return html`<span aria-hidden="true">${t('shopping.estimatedPrice', { price: formatted })}</span><span class="sr-only">${t('shopping.estimatedPriceAria', { price: formatted })}</span>`;
}

/**
 * Die Huelle der Summenzeile (#1003): drei benannte Werte, ausgeblendet, bis
 * `renderShoppingSummary()` sie fuellt. Jeder Wert hat eine sichtbare und eine
 * gesprochene Fassung (siehe `estimatedPrice`). Zwischen den Paaren steht kein
 * Trennzeichen: nach einem Umbruch haengt es am Zeilenrand (#3277).
 */
export function renderShoppingSummaryShell(): Markup {
  /** @param {string} key @param {string} part */
  const item = (key: string, part: string) => html`
      <span class="shopping-price-summary__item">
        <span class="shopping-price-summary__label">${t(key)}</span>
        <span class="shopping-price-summary__value" data-summary="${part}"><span class="shopping-price-summary__shown" aria-hidden="true"></span><span class="sr-only"></span></span>
      </span>`;
  return html`
    <div class="shopping-price-summary" id="shopping-price-summary" hidden>${item('shopping.summaryRemaining', 'pending')}${item('shopping.summaryPurchased', 'purchased')}${item('shopping.summaryTotal', 'total')}
    </div>`;
}

/**
 * Schreibt einen Summenwert: mit "~", sobald eine Schaetzung darin steckt.
 * @param {Element|null} el
 * @param {number} cents
 * @param {boolean} estimated
 */
function setSummaryValue(el: Element|null, cents: number, estimated: boolean) {
  if (!el) return;
  const formatted = priceReadText(cents);
  const shown = el.querySelector<HTMLElement>('.shopping-price-summary__shown');
  const spoken = el.querySelector<HTMLElement>('.sr-only');
  if (shown) shown.textContent = estimated ? t('shopping.estimatedPrice', { price: formatted }) : formatted;
  if (spoken) spoken.textContent = estimated ? t('shopping.estimatedPriceAria', { price: formatted }) : formatted;
}

/**
 * Summenzeile fuer die Einkaufsliste (#1003): Ausstehend, Gekauft und Gesamt.
 * Bleibt ausgeblendet (hidden), solange kein Artikel einen Preis oder
 * Schaetzpreis hat, um die Oberflaeche sauber zu halten. Abgehakte Artikel
 * zaehlen mit ihrem Schaetzpreis in "Im Einkaufswagen": der Wagen ist, was an
 * der Kasse ansteht, und die Summe sprang sonst beim Abhaken nach unten.
 * @param {Element} container
 */
export function renderShoppingSummary(container: Element) {
  const root = /** @type {HTMLElement|null} */ (container.querySelector<HTMLElement>('#shopping-price-summary'));
  if (!root) return;
  let pending = 0;
  let purchased = 0;
  let pendingEstimated = false;
  let purchasedEstimated = false;
  let anyPriced = false;
  /** @type {ShoppingPriceItem[]} */
  const items = filterItemsByShop(state.items, state.shopFilter);
  for (const item of items) {
    const price = itemPriceCents(item);
    if (price == null) continue;
    anyPriced = true;
    const estimated = item.price_cents == null && item.estimated_price_cents != null;
    if (checkedOf(item)) {
      purchased += price;
      purchasedEstimated ||= estimated;
    } else {
      pending += price;
      pendingEstimated ||= estimated;
    }
  }
  // Haengt an "ein Artikel hat einen Preis", nicht an einer Summe ungleich 0:
  // eine Liste nur aus Gratis-Artikeln hat bekannte Preise (#3295).
  if (!anyPriced) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  setSummaryValue(root.querySelector<HTMLElement>('[data-summary="pending"]'), pending, pendingEstimated);
  setSummaryValue(root.querySelector<HTMLElement>('[data-summary="purchased"]'), purchased, purchasedEstimated);
  setSummaryValue(root.querySelector<HTMLElement>('[data-summary="total"]'), pending + purchased, pendingEstimated || purchasedEstimated);
}
