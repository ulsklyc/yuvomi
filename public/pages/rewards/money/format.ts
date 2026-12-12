/**
 * Pocket money (#1734) without the DOM: currency, amounts, plan lines and ledger rows of an account.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { html } from 'lit-html';
import { REQUIRED_MARK } from '/utils/html.js';
import { fieldDefault, foreign, type Markup } from '/utils/lit-draw.ts';
import { formatMoney, amountPlaceholder, amountInputProblem, amountToInput, currencyFractionDigits, toAmountDecimalString } from '/utils/money.js';
import { amountProblemText } from '/utils/amount-field.js';
import { state } from '../state.ts';
import type { MoneyAccount, MoneyCandidate, MoneyLedgerRow, MoneyPlan, MoneyUnit, Redemption } from '../types.ts';

export function isMoneyRequest(row: Pick<Redemption, 'kind'> | null | undefined) {
  return !!row && row.kind != null && row.kind !== 'reward';
}

/*
 * JEDES GELDOBJEKT NENNT SEINE WAEHRUNG SELBST (#1734). Ein Konto rechnet in
 * der Waehrung, in der es eroeffnet wurde - nicht in der, die der Haushalt
 * heute fuehrt. Konto, Plan, Anfrage und Buchung kommen deshalb mit `currency`
 * und `minor_unit` vom Server, und jeder Helfer darunter nimmt das Objekt als
 * `ctx`. Ohne `ctx` (ein Konto, das es noch nicht gibt) gilt die Waehrung des
 * Haushalts aus `state.money` - darin wird ein neues eroeffnet.
 */
function moneyCtx(ctx: MoneyUnit | null | undefined) {
  return ctx?.currency ? ctx : state.money;
}

function moneyCurrencyCode(ctx: MoneyUnit | null | undefined) {
  return moneyCtx(ctx)?.currency || 'EUR';
}

/*
 * DIE NACHKOMMASTELLEN KOMMEN VOM SERVER, NIE AUS `Intl` (Review zu #1745).
 *
 * Der Server speichert Geld in den Stellen nach ISO 4217 und sagt sie in
 * `minor_unit` an. `Intl` (und damit `currencyFractionDigits()` und
 * `centsToAmountInput()`) liefert die ANZEIGE-Konvention des CLDR, und die
 * weicht ab: COP, HUF, IDR, IRR und PYG zeigt der CLDR ohne Nachkommastellen,
 * ISO gibt ihnen zwei. Die Vorbelegung des Plan-Dialogs rechnete mit `Intl` -
 * ein Plan ueber 5000 Ft (gespeichert 500000) stand als "500000" im Feld, und
 * jedes Speichern, auch nur zum Pausieren, verhundertfachte das Taschengeld.
 * Jede Rechnung zwischen kleinsten Einheiten und einem Feld geht deshalb durch
 * `moneyDigits()`; `Intl` waehlt nur noch Trenner und Ziffern.
 */
function moneyDigits(ctx: MoneyUnit | null | undefined) {
  const unit = moneyCtx(ctx)?.minor_unit;
  return Number.isInteger(unit) ? unit! : currencyFractionDigits(moneyCurrencyCode(ctx));
}

/** Kleinste Einheiten als Betrag in der Waehrung des Geldobjekts `ctx` ("77,31 EUR"). */
export function fmtMoney(minor: number | null | undefined, ctx: MoneyUnit | null | undefined) {
  return formatMoney(Number(minor || 0) / 10 ** moneyDigits(ctx), moneyCurrencyCode(ctx));
}

/**
 * Kleinste Einheiten als Punkt-Dezimaltext ("500000" bei zwei Stellen ->
 * "5000.00"), ueber den Text gerechnet und nicht ueber eine Division.
 */
function minorToDecimal(minor: number, ctx: MoneyUnit | null | undefined) {
  const digits = moneyDigits(ctx);
  const text = String(Math.abs(Math.trunc(Number(minor) || 0))).padStart(digits + 1, '0');
  return digits ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text;
}

/**
 * Kleinste Einheiten als Wert fuer das Betragsfeld, in der Schreibweise der
 * Region. Glatte Betraege einer Waehrung, die die Region ohne Nachkommastellen
 * schreibt, stehen ohne da ("5000" Ft, nicht "5000,00"); alles andere behaelt
 * seine Stellen, damit kein Betrag beim Oeffnen ein anderer wird.
 */
export function minorToAmountInput(minor: number, ctx: MoneyUnit | null | undefined) {
  const currency = moneyCurrencyCode(ctx);
  let decimal = minorToDecimal(minor, ctx);
  if (currencyFractionDigits(currency) === 0 && /\.0+$/.test(decimal)) decimal = decimal.replace(/\.0+$/, '');
  return amountToInput(decimal, currency);
}

export function moneyAccounts(): MoneyAccount[] {
  return state.money?.accounts || [];
}

export function moneyAccount(userId: number): MoneyAccount | null {
  return moneyAccounts().find((a) => a.id === userId) || null;
}

/** Der Plan in einem Satz - oder dass es keinen gibt. */
export function moneyPlanLine(plan: MoneyPlan | null | undefined) {
  if (!plan) return t('rewards.money.noPlan');
  const amount = fmtMoney(plan.amount_minor, plan);
  const rhythm = t(plan.frequency === 'weekly' ? 'rewards.money.planWeekly' : 'rewards.money.planMonthly', { amount });
  if (plan.paused) return `${rhythm} · ${t('rewards.money.planPaused')}`;
  return `${rhythm} · ${t('rewards.money.nextCredit', { date: dateText(plan.next_run_date) })}`;
}

/* TASCHENGELD IST FUER DIE KINDER (Critique R24, G2-Belohnungen-P3-3).
 * "Taschengeld einrichten" bot Alex und Linda - die Eltern - als Konto an.
 * Der Server kennt jedes Haushaltsmitglied als Kandidaten; der Dialog laesst
 * die Elternrollen weg. Ohne gesetzte Rolle (`other`, der Standard) bleibt
 * man waehlbar - sonst sperrte ein Haushalt ohne Rollen sich selbst aus. */
const PARENT_ROLES = new Set(['dad', 'mom', 'parent', 'grandparent']);

export function moneyCandidates(): MoneyCandidate[] {
  return (state.money?.candidates || []).filter((m) => !PARENT_ROLES.has(m.family_role));
}

/** Der Satz zu einem Grund aus amountInputProblem() - dieselben Texte wie in den geteilten Ausgaben. */
/**
 * Warum der Text im Betragsfeld nicht gesendet werden kann - oder `null`.
 * Gruppierung, Schreibweise und Vorzeichen prueft `amountInputProblem()`; wie
 * viele Nachkommastellen erlaubt sind, sagt der Server (`moneyDigits()`).
 */
export function moneyAmountProblem(text: string, ctx: MoneyUnit | null | undefined): string | null {
  const problem = amountInputProblem(text, moneyCurrencyCode(ctx), { required: true, decimalComma: true });
  if (problem && problem !== 'precision') return problem;
  const fraction = toAmountDecimalString(text).split('.')[1] || '';
  return fraction.length > moneyDigits(ctx) ? 'precision' : null;
}

/**
 * Liest das Betragsfeld. Gibt den Dezimaltext zurueck, den der Server
 * erwartet ("12.50"), oder `null` - dann steht der Grund schon im Fehlerfeld.
 */
export function readMoneyAmount(input: HTMLInputElement, errEl: HTMLElement, ctx: MoneyUnit | null | undefined) {
  const problem = moneyAmountProblem(input.value, ctx);
  if (problem) {
    // Der EINE Satzbaustein (utils/amount-field.js, D1); die Stellen des
    // kleinsten Schritts nach dem SERVER, nicht nach `Intl`.
    errEl.textContent = amountProblemText(problem, moneyCurrencyCode(ctx), { digits: moneyDigits(ctx) });
    errEl.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    return null;
  }
  input.removeAttribute('aria-invalid');
  return toAmountDecimalString(input.value);
}

export function moneyAmountField(id: string, value = '', ctx: MoneyUnit | undefined = undefined): Markup {
  return html`
        <div class="form-group">
          <label class="label" for="${id}">${t('rewards.money.amount')} (${moneyCurrencyCode(ctx)})${foreign(REQUIRED_MARK)}</label>
          <input class="input" id="${id}" inputmode="decimal" autocomplete="off" required
                 ${fieldDefault(value)} placeholder="${amountPlaceholder(moneyCurrencyCode(ctx))}">
        </div>`;
}

/** Der Betrag eines Dezimaltexts in kleinsten Einheiten - nur fuer den Vergleich mit dem Guthaben. */
export function decimalToMinor(decimal: string, ctx: MoneyUnit | null | undefined) {
  return Math.round(Number(decimal) * 10 ** moneyDigits(ctx));
}

const MONEY_LEDGER_ICON: Record<MoneyRowKind, string> = {
  allowance: 'calendar-clock', deposit: 'arrow-down-to-line', withdrawal: 'arrow-up-from-line',
  credit: 'banknote', debit: 'sliders-horizontal',
};

type MoneyRowKind = 'allowance' | 'deposit' | 'withdrawal' | 'credit' | 'debit';

/** Was eine Geldbuchung war - aus ihren Feldern gelesen, nicht aus einem Freitext. */
export function moneyRowKind(row: MoneyLedgerRow): MoneyRowKind {
  if (row.allowance_date) return 'allowance';
  if (row.request_kind === 'deposit') return 'deposit';
  if (row.request_kind === 'withdrawal' || row.type === 'redeem') return 'withdrawal';
  return row.delta >= 0 ? 'credit' : 'debit';
}

function moneyRowLabel(kind: MoneyRowKind) {
  if (kind === 'allowance') return t('rewards.money.title');
  if (kind === 'deposit') return t('rewards.money.ledgerDeposit');
  if (kind === 'withdrawal') return t('rewards.money.ledgerWithdrawal');
  return t(kind === 'credit' ? 'rewards.money.ledgerCredit' : 'rewards.money.ledgerDebit');
}

export function moneyLedgerRowHtml(row: MoneyLedgerRow): Markup {
  const kind = moneyRowKind(row);
  const positive = row.delta > 0;
  // Eine Gutschrift nach Plan nennt den Termin, fuer den sie gilt - nachgebucht
  // traegt sie sonst nur den Tag, an dem der Server wieder lief.
  const when = dateText(kind === 'allowance' ? row.allowance_date : row.created_at);
  return html`<li class="list-row rw-ledger-row rw-ledger-row--compact">
      <span class="rw-ledger-row__icon rw-ledger-row__icon--${positive ? 'bonus' : 'redeem'}"><i data-lucide="${MONEY_LEDGER_ICON[kind]}" aria-hidden="true"></i></span>
      <div class="list-row__main">
        <p class="list-row__name rw-ledger-row__reason">${moneyRowLabel(kind)}</p>
        <p class="list-row__meta rw-ledger-row__meta">${when}${row.reason ? ` · ${row.reason}` : ''}</p>
      </div>
      <span class="rw-delta ${positive ? 'rw-delta--pos' : 'rw-delta--neg'}">${positive ? '+' : '−'}${fmtMoney(Math.abs(row.delta), row)}</span>
    </li>`;
}
