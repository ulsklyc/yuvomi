/**
 * Module: currency labels and the currency select (phase 4, R1)
 * Purpose: The names and short labels of the selectable currencies (CURRENCY_CODES) in the
 *          interface language, and the options of a currency select built from them. Moved out
 *          of settings/currency.ts: the budget's loan form fills its select from here as well,
 *          so the list is a shared component; only the saving of the household currency stays
 *          in the settings.
 * Dependencies: /i18n.js (getLocale), /shared/currency-codes.ts.
 */
import { getLocale } from '/i18n.js';
import { CURRENCY_CODES } from '/shared/currency-codes.ts';

const displayNamesByLocale = new Map<string, Intl.DisplayNames | null>();

function currencyDisplayNames(locale: string): Intl.DisplayNames | null {
  if (!displayNamesByLocale.has(locale)) {
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames([locale], { type: 'currency' });
    } catch {
      // Currency codes remain usable when DisplayNames is unavailable.
    }
    displayNamesByLocale.set(locale, names);
  }
  return displayNamesByLocale.get(locale) ?? null;
}

/** Full name of a currency ("United Arab Emirates Dirham"), or null. */
export function currencyName(currency: string, locale: string = getLocale()): string | null {
  return currencyDisplayNames(locale)?.of(currency) || null;
}

/**
 * Short label of a currency for a select in a narrow column (#2166): the code
 * plus its narrow symbol from CLDR ("GBP £", "USD $"), or the code alone when
 * the symbol is the code ("AED", "CHF"). The code keeps every option distinct;
 * the full name goes in the hint line next to the select (`currencyName`).
 */
export function currencyShortLabel(currency: string, locale: string = getLocale()): string {
  try {
    const symbol = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((part) => part.type === 'currency')?.value;
    return symbol && symbol !== currency ? `${currency} ${symbol}` : currency;
  } catch {
    return currency;
  }
}

/** Long label "AED - United Arab Emirates Dirham", for full-width selects. */
function currencyLongLabel(currency: string, locale: string = getLocale()): string {
  const name = currencyName(currency, locale);
  return name ? `${currency} - ${name}` : currency;
}

export function appendCurrencyOptions(
  select: HTMLSelectElement,
  selectedCurrency: string | null | undefined,
  label: (currency: string) => string = currencyLongLabel,
): void {
  for (const currency of CURRENCY_CODES) {
    const option = document.createElement('option');
    option.value = currency;
    option.textContent = label(currency);
    option.selected = currency === selectedCurrency;
    select.appendChild(option);
  }
}
