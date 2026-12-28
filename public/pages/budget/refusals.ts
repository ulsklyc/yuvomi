/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { reportFieldError } from '/components/form-feedback.ts';
import { t } from '/i18n.js';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { amountFieldError } from '/utils/amount-field.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Weist einen Betrag zurueck, den der Server nicht annaehme, und nennt den
 * Grund am Feld (D1, utils/amount-field.ts): gruppiert ("1.200" unter de),
 * keine Zahl, nicht positiv oder mehr Stellen, als die Waehrung kennt.
 *
 * `original` ist der gespeicherte Betrag eines bestehenden Eintrags: liegt er
 * schon neben dem Raster und wurde nicht angefasst, bleibt er speicherbar -
 * sonst liesse sich an einem solchen Eintrag nicht einmal der Titel aendern.
 * Ein Waehrungswechsel (`originalCurrency`) hebt den Schutz auf.
 *
 * @returns {boolean} true, wenn abgewiesen wurde (der Aufrufer bricht dann ab)
 */
export function rejectAmount(input: HTMLInputElement | null, currency: string, { original = null, originalCurrency = null }: { original?: number | string | null; originalCurrency?: string | null } = {}): boolean {
  const problem = amountFieldError(input, currency, { required: true, original, originalCurrency });
  if (!problem) return false;
  reportFieldError(...problem);
  return true;
}

const LOAN_SAVE_FAILED = 'budget.loanSaveFailed';

/**
 * Absage von POST/PUT /budget/loans -> Feld und Satz (#1656).
 *
 * Der Server nennt zu jeder 400 des Formulars einen `reason`
 * (server/routes/budget/loans.js). Hier steht, an welches Feld die Absage
 * gehoert und welcher Satz der Oberflaeche sie sagt - bis dahin kam der
 * englische Satz des Servers als Toast, in jeder Sprache. Dieselbe Mechanik wie
 * in category-manager.ts und shopping.js: die Seite liest ihren Grund selbst;
 * REFUSAL_MESSAGES fuehrt nur, was fuer jede Seite dasselbe heisst.
 *
 * Mehrere Felder = das erste, das gerade sichtbar ist (ohne Zins die
 * Ratenanzahl, mit Zins die Tilgung). `null` = kein Feld, der Satz kommt als
 * Toast. Eine Map, damit ein Grund wie `__proto__` nichts findet.
 *
 * Ein dritter Eintrag ist der Satz, der die Grenze nennt (#1668): er gilt,
 * wenn die Absage sie als `max` mitbringt - 360 Raten, 600 Monate Laufzeit
 * oder die Raten, die das Darlehen hat. Die Zahl kommt vom Server, damit sie
 * hier nicht ein zweites Mal steht.
 * test:budget-ui haelt die Liste deckungsgleich mit den Gruenden des Servers.
 */
export const LOAN_REFUSALS = new Map([
  ['loan_title_invalid', ['#lm-title', 'budget.loanTitleInvalid']],
  ['loan_borrower_invalid', ['#lm-borrower', 'budget.loanBorrowerRequired']],
  ['loan_start_month_invalid', ['#lm-start', 'budget.loanStartMonthRequired']],
  ['loan_notes_invalid', ['#lm-notes', 'budget.loanNotesInvalid']],
  ['loan_amount_invalid', ['#lm-amount', 'budget.validAmountRequired']],
  ['loan_installments_invalid', ['#lm-installments', 'budget.loanInstallmentsRequired', 'budget.loanInstallmentsRange']],
  ['loan_principal_invalid', ['#lm-principal', 'budget.loanPrincipalRequired']],
  ['loan_rate_invalid', ['#lm-fixed-rate', 'budget.loanRateRequired']],
  ['loan_repayment_invalid', ['#lm-initial-repayment', 'budget.loanRepaymentRequired']],
  ['loan_fixed_period_invalid', ['#lm-fixed-period', 'budget.loanFixedPeriodRequired']],
  ['loan_followup_rate_invalid', ['#lm-followup-rate', 'budget.loanRateRequired']],
  // Dieselben zwei Saetze, die die Vorschau unter den Zinsfeldern zeigt.
  ['loan_not_amortizing', ['#lm-initial-repayment', 'budget.loanPreviewInvalid']],
  ['loan_term_too_long', ['#lm-initial-repayment', 'budget.loanPreviewInvalid', 'budget.loanTermTooLong']],
  ['loan_currency_invalid', ['#lm-currency', 'budget.loanCurrencyInvalid']],
  ['loan_exchange_rate_invalid', ['#lm-exchange-rate', 'budget.loanExchangeRateRequired']],
  ['loan_account_invalid', ['#lm-account', 'budget.accountNotFound']],
  ['loan_due_day_invalid', ['#lm-due-day', 'budget.loanDueDayInvalid']],
  ['loan_paid_installments_invalid', ['#lm-paid', 'budget.loanPaidInstallmentsInvalid']],
  ['loan_paid_installments_exceed', ['#lm-paid', 'budget.loanPaidInstallmentsTooMany', 'budget.loanPaidInstallmentsMax']],
  ['loan_term_below_paid', ['#lm-installments, #lm-initial-repayment', 'budget.loanTermBelowPaid']],
  // Aus dem Dialog nicht erreichbar (er schickt nur gueltige Werte) - ohne Feld.
  ['loan_direction_invalid', [null, LOAN_SAVE_FAILED]],
  ['loan_interest_mode_invalid', [null, LOAN_SAVE_FAILED]],
  ['loan_interest_fields_required', [null, LOAN_SAVE_FAILED]],
]);

/**
 * Was der Darlehens-Dialog zu einem fehlgeschlagenen Speichern sagt (#1656).
 * Nie der Satz des Servers: eine 400 bekommt den Satz ihres Grundes oder den
 * allgemeinen des Dialogs, alles andere den Satz der App (errorSentence).
 *
 * @param {unknown} err
 * @returns {{ fields: string|null, message: string }}
 */
export function loanSaveError(err: any): { fields: string | null; message: string } {
  return refusalSentence(err, { refusals: LOAN_REFUSALS, statuses: [400], fallback: LOAN_SAVE_FAILED });
}

/**
 * Die Grenze, die eine Absage nennt - nur eine ganze Zahl ab 0 wird zum Satz.
 * @returns {number|null}
 */
function refusalMax(value: any): number | null {
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Der Satz zu einem Eintrag aus LOAN_REFUSALS/BUDGET_REFUSALS: mit Grenze, wo
 * der Eintrag einen Satz dafuer hat und die Grenze bekannt ist.
 */
export function refusalText([, key, keyWithMax]: [string | null, string, string?], max: any): string {
  const limit = refusalMax(max);
  return keyWithMax && limit !== null ? t(keyWithMax, { max: limit }) : t(key);
}

/**
 * Fehler -> Feld und Satz, fuer den Darlehens-Dialog und den Rest der Seite
 * (#1656, #1668). Nie der Satz des Servers: eine Absage (`statuses`) bekommt
 * den Satz ihres Grundes oder `fallback`, alles andere den Satz der App.
 *
 * @param {unknown} err
 * @param {{ refusals: Map<string, Array>, statuses: number[], fallback: string }} options
 * @returns {{ fields: string|null, message: string }}
 */
function refusalSentence(err: any, { refusals, statuses, fallback }: { refusals: Map<string, any>; statuses: number[]; fallback: string }): { fields: string | null; message: string } {
  const status = err?.status;
  if (statuses.includes(status)) {
    const entry = refusals.get(err.data?.reason);
    return entry
      ? { fields: entry[0], message: refusalText(entry, err.data?.max) }
      : { fields: null, message: t(fallback) };
  }
  // Der Satz der App, nie der des Servers (#1909): offline und eine Absage
  // (403) ueber errorSentence, "nicht gefunden", Serverfehler und kein Netz
  // ueber dieselbe Zuordnung wie ein Ladefehler. Jeder andere Status (409 ohne
  // Grund, 429, ein Wurf ohne Antwort) bekommt den Satz dieser Stelle.
  if (status === 0 || status === 403) return { fields: null, message: errorSentence(err, fallback) };
  const known = status === 404 || status >= 500 || !navigator.onLine;
  return { fields: null, message: (known && loadErrorSentence(err)) || t(fallback) };
}

const BUDGET_FAILED = 'common.errorOccurred';
export const BUDGET_SAVE_FAILED = 'budget.saveFailed';

/**
 * Absage der uebrigen Budget-Routen -> Feld und Satz (#1668).
 *
 * Dieselbe Mechanik wie LOAN_REFUSALS, fuer alles ausserhalb des
 * Darlehens-Formulars: Buchung, Serie, Konto, Kategorie, Rate. Bis dahin
 * schrieben 13 Stellen dieser Seite `err.data.error` in einen Toast - den Satz
 * des Servers, englisch oder deutsch, in jeder Sprache.
 *
 * Ein Grund kann in mehreren Dialogen ankommen (der Betrag einer Buchung beim
 * Bearbeiten und beim Verbuchen): die Felder aller Dialoge stehen nebeneinander,
 * gezeigt wird am ersten, das der offene Dialog hat. `null` oder kein Dialog =
 * Toast. Was aus der Oberflaeche nicht erreichbar ist (sie schickt nur gueltige
 * Werte), bekommt den allgemeinen Satz. test:budget-ui haelt die Liste
 * deckungsgleich mit den Gruenden des Servers.
 */
export const BUDGET_REFUSALS = new Map([
  // Buchung und Serie (server/routes/budget/entries.js)
  ['entry_title_invalid', ['#bm-title', 'common.titleRequired']],
  ['entry_amount_invalid', ['#bm-amount, #cb-amount, #bt-amount', 'budget.validAmountRequired']],
  ['entry_amount_exceeds_loan', ['#bm-amount', 'budget.amountExceedsLoanRemaining']],
  ['entry_category_invalid', ['#bm-category', 'budget.categoryRequired']],
  ['entry_subcategory_invalid', ['#bm-subcategory', 'budget.subcategoryRequired']],
  ['entry_date_invalid', ['#bm-date, #cb-date', 'calendar.invalidDate']],
  ['entry_start_date_invalid', ['#bm-date', 'calendar.invalidDate']],
  ['entry_end_date_invalid', ['#bm-end-date', 'calendar.invalidDate']],
  ['entry_account_invalid', ['#bm-account', 'budget.accountNotFound']],
  ['entry_responsible_invalid', [null, 'budget.responsibleNotMember']],
  ['entry_split_invalid', ['#bm-split-group', 'budget.splitFailed']],
  ['entry_split_archived', ['#bm-split-group', 'budget.splitGroupArchived']],
  ['entry_split_not_member', ['#bm-split-group', 'budget.splitNotMember']],
  ['series_start_too_early', ['#bm-date', 'budget.seriesStartTooEarly']],
  ['series_end_before_start', ['#bm-end-date', 'calendar.endBeforeStart']],
  ['entry_recurrence_invalid', ['#bm-interval', BUDGET_SAVE_FAILED]],
  ['entry_interval_count_invalid', ['#bm-interval-count', BUDGET_SAVE_FAILED]],
  ['series_end_refused', [null, BUDGET_SAVE_FAILED]],
  ['entry_not_recurring', [null, BUDGET_FAILED]],
  ['entry_already_booked', [null, BUDGET_FAILED]],
  // Transfers (transfers.js and linked entry guards)
  ['transfer_invalid', [null, BUDGET_SAVE_FAILED]],
  ['transfer_currency_mismatch', ['#bt-to, #bm-account', 'budget.transferCurrencyMismatch']],
  ['transfer_account_archived', ['#bt-from, #bt-to, #bm-account', 'budget.transferAccountArchived']],
  ['transfer_series_required', [null, BUDGET_SAVE_FAILED]],
  // Konto (accounts.js)
  ['account_name_invalid', ['#am-name', 'common.titleRequired']],
  ['account_balance_invalid', ['#am-balance', 'budget.validAmountRequired']],
  ['account_credit_limit_invalid', ['#am-credit-limit', 'budget.validAmountRequired']],
  ['account_credit_bank_invalid', ['#am-credit-bank', BUDGET_SAVE_FAILED]],
  ['account_type_invalid', ['#am-type', BUDGET_SAVE_FAILED]],
  ['account_has_transfers', [null, 'budget.accountHasTransfers']],
  ['account_color_invalid', [null, BUDGET_SAVE_FAILED]],
  ['account_currency_invalid', [null, 'budget.loanCurrencyInvalid']],
  // Kategorie aus dem Buchungsdialog (categories.js) - die Saetze der Verwaltung.
  ['category_name_invalid', [null, 'common.nameRequired']],
  ['subcategory_name_invalid', [null, 'common.nameRequired']],
  ['category_type_invalid', [null, BUDGET_SAVE_FAILED]],
  ['category_exists', [null, 'category.errorExists']],
  ['subcategory_exists', [null, 'category.errorSubExists']],
  // Rate eines Darlehens (loans.js, ausserhalb des Formulars)
  ['loan_settled', [null, 'budget.loanAlreadyPaid']],
  ['loan_installment_paid', [null, 'budget.loanInstallmentAlreadyPaid']],
  ['loan_payment_amount_invalid', [null, 'budget.validAmountRequired']],
  ['loan_payment_amount_exceeds', [null, 'budget.amountExceedsLoanRemaining']],
  ['loan_payment_date_invalid', [null, 'calendar.invalidDate']],
  ['loan_payment_installment_invalid', [null, BUDGET_FAILED]],
  ['loan_payment_rate_unavailable', ['#bm-amount', 'budget.loanPaymentRateUnavailable']],
]);

/**
 * Was die Budget-Seite zu einem fehlgeschlagenen Aufruf sagt (#1668). Ein Grund
 * zaehlt an einer 400 und an einer 409 (Kategorie gibt es schon, Rate schon
 * bezahlt).
 *
 * @param {unknown} err
 * @param {string} [fallback] - Satz fuer eine Absage ohne bekannten Grund
 * @returns {{ fields: string|null, message: string }}
 */
export function budgetError(err: any, fallback = BUDGET_FAILED): { fields: string | null; message: string } {
  return refusalSentence(err, { refusals: BUDGET_REFUSALS, statuses: [400, 409], fallback });
}

/**
 * Das erste der genannten Felder, das der Dialog hat und das sichtbar ist. Ein
 * Feld, das nicht mehr im Dokument haengt (der Dialog ist inzwischen zu), zaehlt
 * nicht - die Meldung daran saehe niemand.
 */
function refusalField(panel: ParentNode | null, fields: string | null): Element | null {
  if (!panel || !fields) return null;
  return [...panel.querySelectorAll(fields)]
    .find((el) => el.isConnected !== false && !el.closest('[hidden]')) ?? null;
}

/**
 * Zeigt den Fehler am Feld des offenen Dialogs, wenn die Absage eines nennt -
 * sonst als Toast.
 *
 * @param {unknown} err
 * @param {{ panel?: Element|null, fallback?: string }} [options]
 */
export function showBudgetError(err: any, { panel = null, fallback = BUDGET_FAILED }: { panel?: ParentNode | null; fallback?: string } = {}) {
  const { fields, message } = budgetError(err, fallback);
  const input = refusalField(panel, fields);
  if (input) reportFieldError(input, message);
  else showToast(message, 'danger');
}

/** Zeigt die Absage am Feld, wenn es eines gibt und es sichtbar ist - sonst als Toast. */
export function showLoanSaveError(panel: ParentNode | null, err: any) {
  const { fields, message } = loanSaveError(err);
  const input = refusalField(panel, fields);
  if (input) reportFieldError(input, message);
  else showToast(message, 'danger');
}
