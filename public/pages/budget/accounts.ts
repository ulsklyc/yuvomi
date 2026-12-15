/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { state } from './state.ts';

// --------------------------------------------------------
// Konten (#495)
// --------------------------------------------------------

// Muss mit ACCOUNT_TYPE_KEYS in server/routes/budget.js übereinstimmen.
export const ACCOUNT_TYPES = ['checking', 'savings', 'cash', 'credit', 'investment', 'other'];
export const ACCOUNT_TYPE_ICONS = {
  checking:   'landmark',
  savings:    'piggy-bank',
  cash:       'wallet',
  credit:     'credit-card',
  investment: 'trending-up',
  other:      'circle-dollar-sign',
};

// Kuratierte Konto-Akzentfarben. Die Werte kommen aus tokens.css
// (--chart-series-*), damit die Palette im Dark Mode mit aufgehellt wird und
// nirgends Hex-Literale im JS stehen. Leerer Wert = Modul-Akzent (Teal).
// nameKey benennt den Farbton für Screenreader — vorher stand dort der Hexcode,
// den die Sprachausgabe als „Raute-Null-F-Sieben..." vorgelesen hat.
export const ACCOUNT_COLORS = [
  { value: 'var(--chart-series-2)', nameKey: 'budget.colorTeal' },
  { value: 'var(--chart-series-4)', nameKey: 'budget.colorBlue' },
  { value: 'var(--chart-series-1)', nameKey: 'budget.colorViolet' },
  { value: 'var(--chart-series-6)', nameKey: 'budget.colorMagenta' },
  { value: 'var(--chart-series-3)', nameKey: 'budget.colorOrange' },
  { value: 'var(--chart-series-7)', nameKey: 'budget.colorGreen' },
  { value: 'var(--chart-series-5)', nameKey: 'budget.colorOcher' },
];

export function accountTypeLabel(type: string) {
  return t(`budget.accountType_${ACCOUNT_TYPES.includes(type) ? type : 'other'}`);
}

// Akzentfarbe eines Kontos für die Kachel; Fallback auf den Modul-Akzent.
export function accountAccent(color: string | null | undefined) {
  return esc(color) || 'var(--module-accent)';
}

export function accountName(id: number | string | null | undefined) {
  if (id == null) return '';
  return state.accounts.find((a) => a.id === id)?.name || '';
}

// Die Waehrung eines Kontos (#2302): jeder Betrag auf ihm steht in ihr - Saldo,
// Startsaldo, Buchungen. Ohne Konto oder ohne eigene gilt die Budget-Waehrung.
export function accountCurrency(id: number | string | null | undefined) {
  if (id == null) return state.currency;
  return (state.accounts ?? []).find((a) => a.id === id)?.currency || state.currency;
}

// DIE WAEHRUNG DER UEBERSICHT (#2302). Auf ein Konto gefiltert stehen Karten,
// Diagramm und Summen in dessen Waehrung - es sind seine Buchungen, und sie
// stehen dort so wie auf dem Kontoauszug. Ungefiltert bleibt die
// Budget-Waehrung; alle Karten wechseln zusammen, nie eine allein.
export function viewCurrency() {
  return state.accountFilterId != null ? accountCurrency(state.accountFilterId) : state.currency;
}
