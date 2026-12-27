/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { state, applyLatestMonth, budgetMod, budgetHooks } from './state.ts';
import { addMonths } from './format.ts';
import { showBudgetError } from './refusals.ts';
import type { BudgetAccount, BudgetEntry, BudgetLoans, BudgetSummary } from './types.ts';
import { showToast } from '/utils/toast-show.ts';
import { budgetStartDayOf } from '/shared/budget-period.ts';

type MonthFlight = { month: string };

type MonthResult = { err?: any; entries: BudgetEntry[]; summary: BudgetSummary; prevSummary: BudgetSummary | null; loans: BudgetLoans; accounts: AccountsAnswer | null };

type AccountsAnswer = {
  accounts?: BudgetAccount[];
  net_worth?: number;
  net_worth_approx?: boolean;
  net_worth_rates_at?: string | null;
  net_worth_by_currency?: typeof state.netWorthInfo.byCurrency;
};

// --------------------------------------------------------
// API
// --------------------------------------------------------

/** Der Monat, zu dem die Seite unterwegs ist - sonst der, den sie zeigt. */
export function requestedMonth(): string {
  return (budgetMod._monthInFlight as unknown as MonthFlight | null)?.month ?? state.month;
}

/**
 * Neuladen nach einem Schreiben, einem Filter- oder Scope-Wechsel. Laeuft
 * gerade ein Schritt zu einem anderen Monat, laedt es DIESEN: mit dem noch
 * gezeigten Monat ueberholte das Neuladen den Schritt und naehme ihn zurueck.
 */
export function reloadMonth() {
  return loadMonth(requestedMonth());
}

/**
 * Laedt einen Monat und macht ihn zum gezeigten.
 * @returns {Promise<boolean>} false, wenn eine juengere Ladung diese ueberholt
 *   hat - dann ist nichts geschrieben, und der Aufrufer blendet nichts ein.
 */
export async function loadMonth(month: string): Promise<boolean> {
  const flight: MonthFlight = { month };
  budgetMod._monthInFlight = flight as unknown as string;
  const prevMonth = addMonths(month, -1);
  // Konto-Drilldown: Transaktionsliste optional auf ein Konto filtern.
  const accountQuery = state.accountFilterId ? `&account_id=${state.accountFilterId}` : '';
  // Ansichts-Scope (#476/#505): nur im personal-Modus relevant; sonst ignoriert der Server ihn.
  const scopeQuery = state.budgetMode === 'personal' ? `&scope=${state.scope}` : '';
  // With an account in another currency the page converts its own sums with the rates of the
  // accounts, and the server its totals with the rates of now (#3819): both come from one load.
  const rated = state.accounts.some((account) => account.household_rate !== undefined);
  // Der Fehler ist ein ERGEBNIS, kein Wurf: auch er darf nur stehen bleiben,
  // wenn seine Ladung noch die juengste ist.
  const request = async () => {
    try {
      const [entriesRes, summaryRes, prevSummaryRes, loansRes, accounts] = await Promise.all([
        api.get(`/budget?month=${month}${accountQuery}${scopeQuery}`),
        // Die Bilanz folgt dem Kontofilter wie die Liste (Re-Critique
        // 2026-10-17): sonst stand neben dem Kontoauszug der Saldo des Haushalts.
        api.get(`/budget/summary?month=${month}${accountQuery}${scopeQuery}`),
        api.get(`/budget/summary?month=${prevMonth}${accountQuery}${scopeQuery}`),
        api.get('/budget/loans'),
        // Without an answer the accounts stay as they are; the month does not fail over it.
        rated ? readAccounts().catch(() => null) : null,
      ]);
      return {
        entries: entriesRes.data, summary: summaryRes.data,
        prevSummary: prevSummaryRes.data, loans: loansRes.data, accounts,
      };
    } catch (err) {
      return { err };
    }
  };
  try {
    return await applyLatestMonth(request as () => Promise<MonthResult>, async (result: MonthResult) => {
      // Ohne Yield zwischen den Feldern: Liste und Summen stammen aus EINER Ladung.
      if (result.err) {
        console.error('[Budget] loadMonth Fehler:', result.err);
        // Der Toast allein war die falsche Antwort: er verging, und darunter blieb
        // „Keine Eintraege diesen Monat" mit „Eintrag erstellen" stehen - ein
        // Serverfehler sah damit aus wie ein leerer Monat, und die Summen zeigten
        // 0. Dieselbe Verwechslung, die Einkauf und Essensplan 2026-07-30 hatten
        // (Critique P0). `renderBody` prueft das Feld jetzt VOR dem Leer-Zweig.
        state.loadError   = result.err;
        state.month       = month;
        state.entries     = [];
        state.summary     = { income: 0, expenses: 0, balance: 0, byCategory: [] };
        state.prevSummary = null;
        state.loans       = { loans: [], summary: { active_count: 0, remaining_amount: 0, remaining_installments: 0 } };
        return;
      }
      state.loadError   = null;
      state.month       = month;
      state.entries     = result.entries;
      state.summary     = result.summary;
      // The days the figures cover are the server's word (#2063): the start day may
      // have changed since the page was opened, or never have been read.
      state.budgetMonthStart = budgetStartDayOf(result.summary?.period) ?? state.budgetMonthStart;
      state.prevSummary = result.prevSummary;
      state.loans       = result.loans;
      if (result.accounts) applyAccounts(result.accounts);
      // Nach jedem Schreiben laedt der Monat neu - die Treffer der Suche mit,
      // sonst stuende eine geloeschte Buchung weiter in der Trefferliste.
      if (state.ledgerQuery) await loadLedgerSearch(state.ledgerQuery);
    });
  } finally {
    if ((budgetMod._monthInFlight as unknown as MonthFlight | null) === flight) budgetMod._monthInFlight = null;
  }
}

/* DIE SUCHE IM HAUPTBUCH (Re-Critique 2026-09-27, C6). "Wann war die letzte
 * Zahnarztrechnung?" hiess Monate blaettern. Der Server sucht ueber alle
 * Monate (GET /budget?q=), gefaltet wie die globale Suche; Konto-Drilldown und
 * Mein/Haushalt gelten weiter. Die Antwort setzt nur die Liste, nicht die
 * Seite - das Feld behaelt den Fokus. */
export async function loadLedgerSearch(query: string): Promise<boolean> {
  const seq = ++budgetMod._ledgerSeq;
  const accountQuery = state.accountFilterId ? `&account_id=${state.accountFilterId}` : '';
  const scopeQuery = state.budgetMode === 'personal' ? `&scope=${state.scope}` : '';
  try {
    const res = await api.get(`/budget?q=${encodeURIComponent(query)}${accountQuery}${scopeQuery}`);
    if (seq !== budgetMod._ledgerSeq) return false;
    state.ledgerResults = res.data ?? [];
    state.ledgerTruncated = !!res.meta?.truncated;
    state.ledgerError = null;
  } catch (err) {
    if (seq !== budgetMod._ledgerSeq) return false;
    console.error('[Budget] Suche im Hauptbuch:', err);
    state.ledgerResults = [];
    state.ledgerTruncated = false;
    state.ledgerError = err;
  }
  return true;
}

export function findEntry(id: number | string): BudgetEntry | undefined {
  return state.entries.find((e) => e.id === id) ?? state.ledgerResults?.find((e) => e.id === id);
}

/** Konten in der Ruecknahmefrist: lokal weg, am Server noch da (R23, D6). */
const pendingAccountDeletes = new Set();

/** Ein Konto ohne Buchungen loeschen - mit Rueckgaengig statt Rueckfrage (R23, D6). */
export function deleteEmptyAccountWithUndo(account: BudgetAccount): void {
  const id = account.id;
  pendingAccountDeletes.add(id);
  state.accounts = state.accounts.filter((entry) => entry.id !== id);
  budgetHooks.renderBody!();
  scheduleUndoableDelete({
    commit: async ({ keepalive }: { keepalive?: boolean } = {}) => {
      await api.delete(`/budget/accounts/${id}`, { keepalive });
      pendingAccountDeletes.delete(id);
      await loadAccounts();
      budgetHooks.renderBody!();
    },
    restore: async (err) => {
      pendingAccountDeletes.delete(id);
      if (err) showBudgetError(err);
      await loadAccounts();
      budgetHooks.renderBody!();
    },
    message: t('common.deletedNamed', { name: account.name }),
  });
}

async function readAccounts(): Promise<AccountsAnswer | undefined> {
  // Immer inkl. archivierter Konten laden: für die Namensauflösung in der
  // Transaktionsliste (ein Eintrag kann einem archivierten Konto gehören) und
  // den optionalen „Archivierte anzeigen"-Modus. net_worth ignoriert archivierte
  // serverseitig; die Kachel-Liste filtert clientseitig.
  return (await api.get('/budget/accounts?include_archived=1')).data;
}

function applyAccounts(data: AccountsAnswer | undefined): void {
  state.accounts = (data?.accounts ?? []).filter((entry: BudgetAccount) => !pendingAccountDeletes.has(entry.id));
  state.netWorth = data?.net_worth ?? (data?.net_worth_by_currency ? null : 0);
  state.netWorthInfo = {
    approx: Boolean(data?.net_worth_approx),
    ratesAt: data?.net_worth_rates_at ?? null,
    byCurrency: data?.net_worth_by_currency ?? [],
  };
}

/**
 * Loads the accounts. If a rate has moved since, the totals of the month are read again: the
 * page adds up its own sums with these rates (#3819).
 * @returns true if the month came along - the figures behind the other tabs are then new.
 */
export async function loadAccounts(): Promise<boolean> {
  const rates = new Map(state.accounts.map((account) => [account.id, account.household_rate]));
  try {
    applyAccounts(await readAccounts());
  } catch (err) {
    console.error('[Budget] loadAccounts Fehler:', err);
    return false;
  }
  if (!state.accounts.some((account) => rates.has(account.id) && rates.get(account.id) !== account.household_rate)) return false;
  await reloadMonth();
  return true;
}

export async function loadBudgetMeta() {
  try {
    const res = await api.get('/budget/meta');
    state.meta = {
      expenseCategories: res.data?.expenseCategories ?? [],
      incomeCategories: res.data?.incomeCategories ?? [],
      subcategories: res.data?.subcategories ?? {},
    };
  } catch (err) {
    console.error('[Budget] meta Fehler:', err);
    state.meta = { expenseCategories: [], incomeCategories: [], subcategories: {} };
    // Gemeldet wird erst, wenn klar ist, ob die Seite ohnehin ihren
    // Fehlerzustand zeigt (reportMetaError) - dann waere der Toast derselbe
    // Fehler ein zweites Mal (Critique R19: zwei Meldungen bei einem 429).
    state.metaError = err;
    return;
  }
  state.metaError = null;
}

/**
 * Die Kategorien fehlen, die Seite steht aber: dann und nur dann ein Toast.
 * Zeigt die Seite ihren Ladefehler, sagt der schon alles - und sein
 * "Erneut versuchen" holt die Kategorien mit (renderBody, Zweig loadError).
 */
export function reportMetaError() {
  if (state.metaError && !state.loadError) showToast(t('budget.metaLoadError'), 'danger');
}
