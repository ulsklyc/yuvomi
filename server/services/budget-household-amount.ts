/**
 * Module: budget - totals across accounts in the household currency (#3785)
 * Purpose: an entry is in the currency of its account (#2302), so a total over several
 *          accounts cannot add the stored amounts. This file gives the reads the SQL
 *          expression of the converted amount and the note that goes with the answer.
 *
 * THE RATE is the cached one of today, as for the net worth; the figures are marked as
 * converted. Without a rate the amount counts zero and is NAMED in `unconverted`: a total
 * that leaves something out says so. Reads no network, only the rate cache.
 *
 * A household whose accounts all use the household currency gets the plain column and no
 * note, so its queries and answers are the ones from before.
 *
 * The reads stay off the network: `refreshAccountRates()` fills the cache for them, on a
 * save of an account and with the hourly run of server/index.js.
 *
 * Dependencies: server/services/subscription-rates.js (rate cache). Erasable TS syntax only.
 */

import type { Database } from '../authorize/index.ts';
import { cachedRateInfo, getRates } from './subscription-rates.js';
import type { TxDatabase } from '../db/tx.ts';
import { CURRENCY_CODES } from '../../public/shared/currency-codes.ts';

type UnconvertedAmount = { currency: string; income: number; expenses: number; transfers: number };

/** The note of an answer that holds amounts of accounts in another currency. */
export type HouseholdConversion = {
  /** Something was converted with a cached rate. */
  approx: boolean;
  /** When the oldest rate used was fetched. */
  rates_at: string | null;
  /** What is in no figure, in its own currency: no rate is known. */
  unconverted: UnconvertedAmount[];
};

type ForeignAccount = { id: number; currency: string; rate: number | null; fetchedAt: string | null };
type ForeignSum = UnconvertedAmount;

export type HouseholdAmounts = {
  /** The amount column in the household currency; `alias` is the one of `budget_entries`. */
  expr: (alias?: string) => string;
  /**
   * The note for the entries `where` selects, null when none is in another currency.
   * `where` names the columns of `budget_entries` without an alias or with that name.
   */
  conversion: (where: string, params: readonly unknown[]) => HouseholdConversion | null;
  /** The same for amounts that are not rows of `budget_entries`, with their converted sum. */
  convertRows: (rows: readonly { account_id: number | null; amount: number }[]) => { expenses: number; conversion: HouseholdConversion | null };
};

export function householdCurrency(db: Database): string {
  const row = db.prepare("SELECT value FROM sync_config WHERE key = 'currency'").get() as { value: string } | undefined;
  return row?.value || 'EUR';
}

function foreignAccounts(db: Database): ForeignAccount[] {
  const base = householdCurrency(db);
  const rows = db.prepare('SELECT id, currency FROM budget_accounts WHERE currency IS NOT NULL AND currency <> ?')
    .all(base) as { id: number; currency: string }[];
  return rows.map((row) => {
    const info = cachedRateInfo(db, row.currency, base);
    return { ...row, rate: info?.rate ?? null, fetchedAt: info?.fetchedAt ?? null };
  });
}

/** Cents, so a converted sum does not carry the tail of its rate. */
const cents = (value: number): number => Math.round(value * 100) / 100;

function noteFor(accounts: readonly ForeignAccount[], sums: readonly ForeignSum[]): HouseholdConversion | null {
  if (!sums.length) return null;
  const rated = accounts.filter((account) => account.rate != null && sums.some((sum) => sum.currency === account.currency));
  const dates = rated.map((account) => account.fetchedAt).filter((at): at is string => Boolean(at)).sort();
  return {
    approx: rated.length > 0,
    rates_at: dates[0] ?? null,
    unconverted: sums.filter((sum) => !rated.some((account) => account.currency === sum.currency)),
  };
}

/** What a read over `budget_entries` needs to total several accounts. Read once per answer. */
export function householdAmounts(db: Database): HouseholdAmounts {
  const accounts = foreignAccounts(db);
  if (!accounts.length) {
    return {
      expr: (alias) => (alias ? `${alias}.amount` : 'amount'),
      conversion: () => null,
      convertRows: (rows) => ({ expenses: cents(rows.reduce((sum, row) => sum + row.amount, 0)), conversion: null }),
    };
  }
  const byId = new Map(accounts.map((account) => [account.id, account]));
  // Ids and rates are numbers this file read itself, never input: as literals they leave
  // the order of the binds in the queries alone.
  const cases = (alias: string) => accounts
    .map(({ id, rate }) => `WHEN ${Number(id)} THEN ${rate == null ? '0' : `${alias}amount * ${Number(rate)}`}`).join(' ');
  return {
    expr: (alias) => {
      const prefix = alias ? `${alias}.` : '';
      return `(CASE ${prefix}account_id ${cases(prefix)} ELSE ${prefix}amount END)`;
    },
    conversion: (where, params) => noteFor(accounts, db.prepare(`
      SELECT (SELECT currency FROM budget_accounts a WHERE a.id = budget_entries.account_id) AS currency,
             COALESCE(SUM(CASE WHEN transfer_entry_id IS NULL AND amount > 0 THEN amount END), 0) AS income,
             COALESCE(SUM(CASE WHEN transfer_entry_id IS NULL AND amount < 0 THEN amount END), 0) AS expenses,
             COALESCE(SUM(CASE WHEN transfer_entry_id IS NOT NULL AND amount < 0 THEN -amount END), 0) AS transfers
      FROM budget_entries
      WHERE ${where} AND account_id IN (${accounts.map(({ id }) => Number(id)).join(', ')})
      GROUP BY 1 ORDER BY 1
    `).all(...params) as ForeignSum[]),
    convertRows: (rows) => {
      const sums = new Map<string, ForeignSum>();
      let expenses = 0;
      for (const { account_id: accountId, amount } of rows) {
        const account = accountId == null ? undefined : byId.get(accountId);
        if (!account) { expenses += amount; continue; }
        expenses += account.rate == null ? 0 : amount * account.rate;
        const sum = sums.get(account.currency) ?? { currency: account.currency, income: 0, expenses: 0, transfers: 0 };
        sum.expenses += amount;
        sums.set(account.currency, sum);
      }
      return { expenses: cents(expenses), conversion: noteFor(accounts, [...sums.values()]) };
    },
  };
}

const RATE_TTL_MS = 12 * 60 * 60 * 1000;
/** When the service last answered for a currency, so one it does not know is not asked hourly. */
const askedAt = new Map<string, number>();

/**
 * Asks the rate service for the account currencies whose cached rate is missing or older
 * than half a day. Without a key nothing is sent. No rate otherwise ever arrives for a
 * currency that no subscription uses. A stored code from before #2302 that is no currency
 * stays out of the request, which the service would refuse as a whole.
 */
export async function refreshAccountRates(db: Database & TxDatabase): Promise<void> {
  const base = householdCurrency(db);
  const now = Date.now();
  const due = [...new Set(foreignAccounts(db)
    .filter(({ currency, fetchedAt }) => CURRENCY_CODES.includes(currency) && (!fetchedAt || now - Date.parse(fetchedAt) >= RATE_TTL_MS))
    .map(({ currency }) => currency))];
  // One request carries all that are due; none is sent while each was answered lately.
  if (due.every((currency) => now - (askedAt.get(`${base}:${currency}`) ?? 0) < RATE_TTL_MS)) return;
  const answer = await getRates(db, base, due, { refresh: true });
  if (answer.source !== 'fixer') return;
  for (const currency of due) askedAt.set(`${base}:${currency}`, now);
}

/** One note out of two: what is booked and what a projection adds. */
export function mergeConversions(a: HouseholdConversion | null, b: HouseholdConversion | null): HouseholdConversion | null {
  if (!a || !b) return a ?? b;
  const sums = new Map(a.unconverted.map((sum) => [sum.currency, { ...sum }]));
  for (const sum of b.unconverted) {
    const own = sums.get(sum.currency);
    if (!own) { sums.set(sum.currency, { ...sum }); continue; }
    own.income += sum.income;
    own.expenses += sum.expenses;
    own.transfers += sum.transfers;
  }
  const dates = [a.rates_at, b.rates_at].filter((at): at is string => Boolean(at)).sort();
  return { approx: a.approx || b.approx, rates_at: dates[0] ?? null, unconverted: [...sums.values()] };
}

/** The rate of one account currency into the household currency, null when none is cached. */
export function householdRate(db: Database, currency: string): number | null {
  return cachedRateInfo(db, currency, householdCurrency(db))?.rate ?? null;
}

/** A row of converted sums, rounded to cents. */
export function roundRow<T extends Record<string, unknown>>(row: T, keys: readonly string[]): T {
  const rounded: Record<string, unknown> = { ...row };
  for (const key of keys) if (typeof rounded[key] === 'number') rounded[key] = cents(rounded[key]);
  return rounded as T;
}
