/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { t } from '/i18n.js';
import { formatSignedAmount } from '/utils/money.ts';
import { state } from './state.ts';
import type { BudgetAccount, BudgetEntry } from './types.ts';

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

/**
 * Accounts grouped by type (#3320): groups in ACCOUNT_TYPES order, empty
 * groups left out, unknown types under "other". The order inside a group is
 * the order the accounts arrive in (the server's sort_order); the input is
 * not changed.
 */
export function groupAccountsByType(accounts: BudgetAccount[]): Array<{ type: string; accounts: BudgetAccount[] }> {
  const groups = new Map<string, BudgetAccount[]>(ACCOUNT_TYPES.map((type) => [type, []]));
  for (const account of accounts) {
    const type = ACCOUNT_TYPES.includes(account.type) ? account.type : 'other';
    groups.get(type)!.push(account);
  }
  return ACCOUNT_TYPES
    .map((type) => ({ type, accounts: groups.get(type)! }))
    .filter((group) => group.accounts.length > 0);
}

// Akzentfarbe eines Kontos für die Kachel; Fallback auf den Modul-Akzent.
export function accountAccent(color: string | null | undefined) {
  return color || 'var(--module-accent)';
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

/* EINE SUMME UEBER MEHRERE KONTEN STEHT IN DER BUDGET-WAEHRUNG (#3785). Der Server
 * rechnet seine Summen um (server/services/budget-household-amount.ts); was die Seite
 * selbst addiert - Tage, Unterkategorien, Filterzeile -, rechnet sie hier mit demselben
 * Kurs um (`household_rate` in GET /budget/accounts). Ohne Kurs: null, der Betrag
 * gehoert in keine Summe der Budget-Waehrung. */
export function summableAmount(entry: BudgetEntry): number | null {
  const amount = Number(entry.amount) || 0;
  if (state.accountFilterId != null || entry.account_id == null) return amount;
  const account = (state.accounts ?? []).find((a) => a.id === entry.account_id);
  if (!account || account.household_rate === undefined) return amount;
  return account.household_rate === null ? null : amount * account.household_rate;
}

/** False while the accounts did not load: the currency of the amount is then unknown. */
export function accountKnown(entry: BudgetEntry): boolean {
  return state.accountFilterId != null || entry.account_id == null
    || (state.accounts ?? []).some((a) => a.id === entry.account_id);
}

/** The entries added up as text; amounts without a rate follow in their own currency. */
export function sumText(entries: BudgetEntry[], role: 'total' | 'flow' | 'balance'): string {
  let total = 0;
  let counted = 0;
  const missing = new Map<string, number>();
  for (const entry of entries) {
    const amount = summableAmount(entry);
    if (amount !== null) { total += amount; counted += 1; continue; }
    const currency = accountCurrency(entry.account_id);
    missing.set(currency, (missing.get(currency) ?? 0) + (Number(entry.amount) || 0));
  }
  const text = (amount: number, currency: string) => formatSignedAmount(amount, { role, currency }).text;
  const parts = [...missing].map(([currency, amount]) => text(amount, currency));
  if (counted || !parts.length) parts.unshift(text(total, viewCurrency()));
  return parts.join(' · ');
}
