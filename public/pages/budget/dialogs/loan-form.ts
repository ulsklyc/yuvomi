/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { fieldDefault, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { REQUIRED_MARK } from '/utils/html.ts';
import { todayKey } from '/shared/date.ts';
import { budgetPeriod } from '/shared/budget-period.ts';
import { parseAmountInput } from '/utils/money.ts';
import { amountFieldHtml, setAmountUnit } from '/utils/amount-field.ts';
import { appendCurrencyOptions } from '/components/currency-select.ts';
import { state } from '../state.ts';
import { isBorrowedLoan, formatAmount, monthOfDay } from '../format.ts';
import { refusalText, LOAN_REFUSALS } from '../refusals.ts';
import type { BudgetLoan } from '../types.ts';

interface LoanPreviewBody {
  interest_mode: string;
  principal: number | null;
  fixed_rate: number;
  initial_repayment_rate: number;
  fixed_period_months?: number;
  followup_rate?: number;
}

function loanCurrencyFields(loan: BudgetLoan | null): Markup {
  const currency = loan?.currency || state.currency;
  const isForeign = currency !== state.currency;
  const rate = Number(loan?.exchange_rate ?? 1);
  return html`
    <div class="form-grid-2">
      <div class="form-group">
        <label class="form-label" for="lm-currency">${t('budget.loanCurrencyLabel')}</label>
        <select class="form-input" id="lm-currency" data-selected="${currency}"></select>
      </div>
      <div class="form-group" id="lm-rate-group" ?hidden=${!isForeign}>
        <label class="form-label" for="lm-exchange-rate">${t('budget.loanExchangeRateLabel')}</label>
        <input type="number" class="form-input" id="lm-exchange-rate" step="0.000001" min="0.000001"
               inputmode="decimal" ${fieldDefault(isForeign ? String(rate) : '')}>
      </div>
    </div>
    <p class="form-hint budget-loan-hint" id="lm-rate-hint" ?hidden=${!isForeign}></p>`;
}

// Füllt die Währungsliste und hält den Kurs-Hinweis aktuell. Der Hinweis nennt
// die Richtung ausdrücklich (1 Fremdwährung = x Budget-Währung), weil ein Kurs
// ohne Richtung die häufigste Fehlerquelle bei der Eingabe ist.
function wireLoanCurrencyFields(panel: HTMLElement): void {
  const select = panel.querySelector('#lm-currency') as HTMLSelectElement | null;
  if (!select) return;
  appendCurrencyOptions(select, select.dataset.selected || state.currency);

  const rateGroup = panel.querySelector('#lm-rate-group') as HTMLElement;
  const rateInput = panel.querySelector('#lm-exchange-rate') as HTMLInputElement;
  const hint = panel.querySelector('#lm-rate-hint') as HTMLElement;

  const update = ({ currencyChanged = false }: { currencyChanged?: boolean } = {}) => {
    // Kreditsumme und Darlehensbetrag stehen in der gewählten Währung, nicht in
    // der Budget-Währung: ohne das Nachziehen zeigte ein auf JPY gestelltes
    // Darlehen weiter "0,00" und liesse Hundertstel Yen zu.
    setAmountUnit(panel.querySelector('#lm-amount'), select.value);
    setAmountUnit(panel.querySelector('#lm-principal'), select.value);

    const foreign = select.value !== state.currency;
    rateGroup.hidden = !foreign;
    hint.hidden = !foreign;
    if (!foreign) return;
    // Nach einem Währungswechsel ist der bisherige Kurs garantiert falsch. Das
    // Feld wird geleert, damit die Validierung eine bewusste Eingabe erzwingt,
    // statt still den Kurs der vorherigen Währung zu übernehmen.
    if (currencyChanged) rateInput.value = '';
    hint.textContent = t('budget.loanExchangeRateHint', {
      currency: select.value,
      base: state.currency,
    });
  };

  select.addEventListener('change', () => update({ currencyChanged: true }));
  update();
}

// Kopffelder des Darlehens (Richtung, Gegenüber, Titel, Konto). Beide Dialoge -
// der Loan-Tab im Eintrags-Dialog und der eigene Darlehens-Dialog - teilen sich
// diesen Baustein: die Richtung (#638) doppelt zu pflegen hieße, dass ein über
// den einen Weg angelegter Kredit stumm wieder als Einnahme gebucht wird.
function loanIdentityFields(loan: BudgetLoan | null): Markup {
  // A new loan starts as borrowed: rate, first repayment and fixed interest are
  // the words of a bank loan (#1689). What the API and older rows mean without a
  // direction stays "lent".
  const borrowed = loan ? isBorrowedLoan(loan) : true;
  return html`
    <div class="form-grid-2">
    <div class="form-group">
      <label class="form-label" for="lm-direction">${t('budget.loanDirectionLabel')}</label>
      <select class="form-input" id="lm-direction">
        <option value="lent" ?selected=${!borrowed}>${t('budget.loanDirectionLent')}</option>
        <option value="borrowed" ?selected=${borrowed}>${t('budget.loanDirectionBorrowed')}</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label" for="lm-borrower"><span id="lm-borrower-label">${
        t(borrowed ? 'budget.loanLenderLabel' : 'budget.loanBorrowerLabel')
      }</span>${foreign(REQUIRED_MARK)}</label>
      <input type="text" class="form-input" id="lm-borrower" maxlength="100"
             placeholder="${t(borrowed ? 'budget.loanLenderPlaceholder' : 'budget.loanBorrowerPlaceholder')}"
             ${fieldDefault(loan?.borrower ?? '')} required>
    </div>
    </div>`;
}

/** Titel des Darlehens - selten gesetzt, er steht hinter "Weitere Angaben" (R24). */
function loanTitleField(loan: BudgetLoan | null): Markup {
  return html`
    <div class="form-group">
      <label class="form-label" for="lm-title">${t('budget.loanTitleLabel')}</label>
      <input type="text" class="form-input" id="lm-title" maxlength="200"
             placeholder="${t('budget.loanTitlePlaceholder')}" ${fieldDefault(loan?.title ?? '')}>
    </div>`;
}

// Konto für die Raten (#638): Bis dahin hatte der Raten-Eintrag nie eine
// Kontozuordnung. Der Block entfällt komplett, solange kein Konto angelegt ist -
// genau wie im Eintrags-Dialog.
function loanAccountField(loan: BudgetLoan | null): Markup {
  if (!(state.accounts?.length)) return nothing;
  const opts = html`<option value="">${t('budget.noAccount')}</option>${state.accounts.map((a) =>
    html`<option value="${a.id}" ?selected=${loan?.account_id === a.id}>${a.name}</option>`
  )}`;
  return html`
    <div class="form-group">
      <label class="form-label" for="lm-account">${t('budget.loanAccountLabel')}</label>
      <select class="form-input" id="lm-account">${opts}</select>
    </div>`;
}

// Richtung (#638): benennt das Personenfeld live um. Bei einem aufgenommenen
// Kredit ist das Gegenüber der Kreditgeber, nicht der Kreditnehmer - stünde dort
// weiter „Person", wäre nicht erkennbar, wessen Name gemeint ist.
function wireLoanDirectionField(panel: HTMLElement): void {
  const dirSel = panel.querySelector('#lm-direction') as HTMLSelectElement | null;
  if (!dirSel) return;
  const label = panel.querySelector('#lm-borrower-label') as HTMLElement | null;
  const input = panel.querySelector('#lm-borrower') as HTMLInputElement | null;
  dirSel.addEventListener('change', () => {
    const borrowed = dirSel.value === 'borrowed';
    if (label) label.textContent = t(borrowed ? 'budget.loanLenderLabel' : 'budget.loanBorrowerLabel');
    if (input) input.placeholder = t(borrowed ? 'budget.loanLenderPlaceholder' : 'budget.loanBorrowerPlaceholder');
  });
}

// Zins-Darlehen (#569): Feldblock für den Darlehens-Dialog. Bei interest_mode
// != 'none' werden Betrag/Ratenanzahl ausgeblendet (der Server leitet sie aus
// Kreditsumme + Sollzins + Anfangstilgung ab) und stattdessen die Zinsfelder
// gezeigt. Wird von beiden Dialogen (Neuanlage via + und Bearbeiten) genutzt.
function loanInterestFields(loan: BudgetLoan | null): Markup {
  const it = loan?.interest ?? null;
  const mode = it?.mode ?? 'none';
  // Die Kreditsumme ist ein Geldbetrag in der Darlehenswährung, nicht in der
  // Budget-Währung; wireLoanCurrencyFields zieht sie bei einem Wechsel nach.
  const currency = loan?.currency || state.currency;
  const v = (x: unknown) => (x != null ? String(x) : '');
  const opt = (val: string, key: string) => html`<option value="${val}" ?selected=${mode === val}>${t(key)}</option>`;
  return html`
    <div class="form-group">
      <label class="form-label" for="lm-interest-mode">${t('budget.loanInterestModeLabel')}</label>
      <select class="form-input" id="lm-interest-mode">
        ${opt('none', 'budget.loanInterestNone')}
        ${opt('fixed', 'budget.loanInterestFixed')}
        ${opt('variable', 'budget.loanInterestVariable')}
        ${opt('fixed_then_variable', 'budget.loanInterestFixedThenVariable')}
      </select>
    </div>
    <div id="lm-interest-fields" ?hidden=${mode === 'none'}>
      <div class="form-group">
        <label class="form-label" for="lm-principal">${t('budget.loanPrincipalLabel')}${foreign(REQUIRED_MARK)}</label>
        ${foreign(amountFieldHtml({ id: 'lm-principal', currency, value: it?.principal ?? '' }))}
      </div>
      <div class="form-grid-2">
        <div class="form-group">
          <label class="form-label" for="lm-fixed-rate" id="lm-fixed-rate-label">${
            t(mode === 'variable' ? 'budget.loanVariableRateLabel' : 'budget.loanFixedRateLabel')
          }</label>
          <input type="number" class="form-input" id="lm-fixed-rate" step="0.01" min="0" max="100"
                 inputmode="decimal" ${fieldDefault(v(it?.fixed_rate))}>
        </div>
        <div class="form-group">
          <label class="form-label" for="lm-initial-repayment">${t('budget.loanInitialRepaymentLabel')}</label>
          <input type="number" class="form-input" id="lm-initial-repayment" step="0.01" min="0.01" max="100"
                 inputmode="decimal" ${fieldDefault(v(it?.initial_repayment_rate))}>
        </div>
      </div>
      <div id="lm-variable-fields" class="form-grid-2" ?hidden=${mode !== 'fixed_then_variable'}>
        <div class="form-group">
          <label class="form-label" for="lm-fixed-period">${t('budget.loanFixedPeriodLabel')}</label>
          <input type="number" class="form-input" id="lm-fixed-period" step="1" min="1" max="600"
                 inputmode="numeric" ${fieldDefault(v(it?.fixed_period_months))}>
        </div>
        <div class="form-group">
          <label class="form-label" for="lm-followup-rate">${t('budget.loanFollowupRateLabel')}</label>
          <input type="number" class="form-input" id="lm-followup-rate" step="0.01" min="0" max="100"
                 inputmode="decimal" ${fieldDefault(v(it?.followup_rate))}>
        </div>
      </div>
      <p class="form-hint budget-loan-hint" id="lm-variable-hint" ?hidden=${mode !== 'variable'}>${
        t('budget.loanVariableHint')
      }</p>
      <p class="form-hint budget-loan-hint" id="lm-interest-preview" aria-live="polite"></p>
    </div>`;
}

// Verdrahtet den Zinsmodus-Umschalter: blendet Betrag/Ratenanzahl vs. Zinsfelder
// ein/aus und holt die Live-Vorschau (Monatsrate/Laufzeit/Gesamtzins) vom Server
// (einzige Quelle der Zins-Mathematik). No-op, wenn der Block fehlt.
//
// `onTerm` bekommt die vom Server abgeleitete Laufzeit in Monaten, sobald die
// Vorschau sie kennt, und `null`, solange sie unbekannt ist (kein Zins, Angaben
// unvollständig oder ungültig, Antwort noch unterwegs). Daran deckelt der
// Vorschlag der gezahlten Raten (#1648) - dieselbe Zahl, die POST /loans als
// installment_count speichert, ohne eine zweite Zinsformel im Client.
function wireLoanInterestFields(
  panel: HTMLElement,
  { onTerm = () => {} }: { onTerm?: (months: number | null) => void } = {},
): void {
  const modeSel = panel.querySelector('#lm-interest-mode') as HTMLSelectElement | null;
  if (!modeSel) return;
  const interestFields = panel.querySelector('#lm-interest-fields') as HTMLElement;
  const variableFields = panel.querySelector('#lm-variable-fields') as HTMLElement;
  const manualFields = panel.querySelector('#lm-manual-fields') as HTMLElement | null;
  const preview = panel.querySelector('#lm-interest-preview') as HTMLElement;
  const rateLabel = panel.querySelector('#lm-fixed-rate-label') as HTMLElement | null;
  const variableHint = panel.querySelector('#lm-variable-hint') as HTMLElement | null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Zählt die Anfragen: eine Antwort, die von einer späteren Eingabe überholt
  // wurde, darf weder Text noch Laufzeit setzen - sonst deckelte der Vorschlag
  // an der Laufzeit der VORIGEN Angaben.
  let request = 0;

  const requestPreview = () => {
    const mode = modeSel.value;
    const seq = ++request;
    clearTimeout(timer!);
    // Jede Änderung macht die bekannte Laufzeit ungültig, bis die neue da ist.
    onTerm(null);
    if (mode === 'none') { preview.textContent = ''; return; }
    const body: LoanPreviewBody = {
      interest_mode: mode,
      principal: parseAmountInput((panel.querySelector('#lm-principal') as HTMLInputElement).value),
      fixed_rate: parseFloat((panel.querySelector('#lm-fixed-rate') as HTMLInputElement).value),
      initial_repayment_rate: parseFloat((panel.querySelector('#lm-initial-repayment') as HTMLInputElement).value),
    };
    if (mode === 'fixed_then_variable') {
      body.fixed_period_months = parseInt((panel.querySelector('#lm-fixed-period') as HTMLInputElement).value, 10);
      body.followup_rate = parseFloat((panel.querySelector('#lm-followup-rate') as HTMLInputElement).value);
    }
    const incomplete = !(body.principal! > 0) || !(body.fixed_rate >= 0) || !(body.initial_repayment_rate > 0)
      || (mode === 'fixed_then_variable' && !(body.fixed_period_months! > 0 && body.followup_rate! >= 0));
    if (incomplete) { preview.textContent = ''; return; }
    timer = setTimeout(async () => {
      try {
        const { data } = await api.post('/budget/loans/preview', body);
        if (seq !== request) return;
        if (!data?.ok) {
          // Zwei Faelle, zwei Saetze (#1668): die Rate deckt die Zinsen nicht,
          // oder das Darlehen liefe laenger, als gerechnet wird.
          preview.textContent = refusalText((LOAN_REFUSALS.get(data?.reason) ?? [null, 'budget.loanPreviewInvalid']) as any, data?.max);
          return;
        }
        onTerm(Number.isInteger(data.total_months) && data.total_months >= 1 ? data.total_months : null);
        // Die Vorschau rechnet in der im Dialog gewählten Darlehenswährung (#582) -
        // die Kreditsumme darüber wird ja ebenfalls in dieser Währung eingegeben.
        const currency = panel.querySelector<HTMLSelectElement>('#lm-currency')?.value || state.currency;
        preview.textContent = t('budget.loanPreviewSummary', {
          rate: formatAmount(data.monthly_payment, currency),
          term: t('budget.loanTermYearsMonths', { years: Math.floor(data.total_months / 12), months: data.total_months % 12 }),
          interest: formatAmount(data.total_interest, currency),
        });
      } catch { if (seq === request) preview.textContent = ''; }
    }, 300);
  };

  const update = () => {
    const interest = modeSel.value !== 'none';
    // Rein variabler Zins (#569-Nachtrag): gleiche Felder wie beim festen Zins,
    // aber ohne Zinsbindung - deshalb nur Beschriftung und Hinweis wechseln.
    const isVariable = modeSel.value === 'variable';
    interestFields.hidden = !interest;
    variableFields.hidden = modeSel.value !== 'fixed_then_variable';
    if (rateLabel) {
      rateLabel.textContent = t(isVariable ? 'budget.loanVariableRateLabel' : 'budget.loanFixedRateLabel');
    }
    if (variableHint) variableHint.hidden = !isVariable;
    if (manualFields) manualFields.hidden = interest;
    requestPreview();
  };

  modeSel.addEventListener('change', update);
  ['lm-principal', 'lm-fixed-rate', 'lm-initial-repayment', 'lm-fixed-period', 'lm-followup-rate']
    .forEach((id) => panel.querySelector('#' + id)?.addEventListener('input', requestPreview));
  update();
}

/**
 * The first month a new loan opens on, `day` being the entry's default day. A
 * loan without a due day counts budget months, one with a due day calendar
 * months (#2063): the running one, or away from the running budget month the one
 * whose due date lies in the month shown.
 */
export function defaultLoanStart(day: string, dueDay: number | null = null): string {
  const shown = monthOfDay(day);
  if (dueDay === null) return shown;
  const today = todayKey();
  if (shown === monthOfDay(today)) return today.slice(0, 7);
  const { from, end } = budgetPeriod(shown, state.budgetMonthStart);
  return (dueDay >= state.budgetMonthStart ? from : end).slice(0, 7);
}

/** The due day as typed; null while there is none (the save checks the field). */
function typedDueDay(panel: HTMLElement): number | null {
  const day = Number(panel.querySelector<HTMLInputElement>('#lm-due-day')?.value || NaN);
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : null;
}

/** Keeps the default first month in step with the due day until the user sets one. */
function wireLoanStartField(panel: HTMLElement, day: string): void {
  const start = panel.querySelector<HTMLInputElement>('#lm-start');
  let touched = false;
  for (const type of ['input', 'change']) start?.addEventListener(type, () => { touched = true; });
  panel.querySelector('#lm-due-day')?.addEventListener('input', () => {
    if (start && !touched) start.value = defaultLoanStart(day, typedDueDay(panel));
  });
}

/**
 * Schlägt die bereits gezahlten Raten aus dem Startmonat vor (#813).
 *
 * Vorschlag, keine Ableitung: sobald der Nutzer die Zahl einmal selbst anfasst,
 * hält der Vorschlag still. Ein tilgungsfreier Start oder eine Stundung machen
 * die errechnete Zahl falsch, und eine still gesetzte falsche Zahl legt echte
 * Zahlungen an - die Entscheidung muss beim Nutzer bleiben.
 *
 * Die Differenz wird auf den Monats-Strings gerechnet, nicht über Date-Objekte:
 * ein "YYYY-MM" ist kein Zeitpunkt, und der Umweg über Date kippt westlich von
 * UTC auf den Vormonat.
 *
 * Gezählt wird wie am Server (loanSummaryRow): ohne Fälligkeitstag in
 * Budgetmonaten, mit einem in Kalendermonaten (#2063).
 *
 * "Heute" holt sich die Funktion selbst (#1648): sie las `todayMonth` aus dem
 * Geltungsbereich eines Aufrufers, den es dort nie gab, und wurde zugleich nur
 * an dem Dialog verdrahtet, der das Feld nicht hatte - der Vorschlag lief also
 * nie, und sein ReferenceError auch nicht.
 *
 * DER VORSCHLAG LÄUFT NIE IN EIN 400. POST /loans lehnt mehr gezahlte Raten ab,
 * als das Darlehen hat, und eine Zahl, die das Formular selbst gesetzt hat, darf
 * kein sonst gültiges Darlehen abweisen lassen. Ohne Zins steht die Ratenanzahl
 * im Formular. Mit Zins leitet sie der Server ab; die Vorschau liefert genau
 * diese Laufzeit (`setTerm`, aus wireLoanInterestFields). Solange sie unbekannt
 * ist, schlägt das Feld 0 vor statt einer ungeprüften Zahl.
 *
 * @returns {{ setTerm: (months: number|null) => void }}
 */
function wireLoanPaidInstallmentsField(panel: HTMLElement): { setTerm: (months: number | null) => void } {
  const paid = panel.querySelector('#lm-paid') as HTMLInputElement | null;
  // Bearbeiten-Modus: das Feld gibt es dort bewusst nicht.
  if (!paid) return { setTerm() {} };
  const start = panel.querySelector('#lm-start') as HTMLInputElement;
  const installments = panel.querySelector('#lm-installments') as HTMLInputElement | null;
  const modeSel = panel.querySelector('#lm-interest-mode') as HTMLSelectElement | null;
  let touched = false;
  let derivedTerm: number | null = null;
  paid.addEventListener('input', () => { touched = true; });

  const suggest = () => {
    if (touched) return;
    const m = /^(\d{4})-(\d{2})$/.exec(start.value || '');
    if (!m) return;
    const today = todayKey();
    const now = (typedDueDay(panel) === null ? monthOfDay(today) : today.slice(0, 7)).split('-');
    let months = Math.max(0, (Number(now[0]) - Number(m[1])) * 12 + (Number(now[1]) - Number(m[2])));
    if ((modeSel?.value ?? 'none') === 'none') {
      const count = parseInt(installments?.value as string, 10);
      if (Number.isInteger(count) && count >= 1) months = Math.min(months, count);
    } else {
      months = derivedTerm === null ? 0 : Math.min(months, derivedTerm);
    }
    paid.value = String(months);
  };
  start.addEventListener('change', suggest);
  panel.querySelector('#lm-due-day')?.addEventListener('input', suggest);
  installments?.addEventListener('input', suggest);
  modeSel?.addEventListener('change', suggest);
  suggest();
  return {
    setTerm(months: number | null) {
      derivedTerm = months;
      suggest();
    },
  };
}

/**
 * DIE Feldliste eines Darlehens (#1648). Beide Einstiege - der Typ "Kredit" im
 * Eintrags-Dialog der Übersicht und der eigene Dialog im Darlehen-Tab - bauen
 * ihr Formular aus dieser einen Funktion und verdrahten es über
 * wireLoanFormFields(). Bis dahin stand die Liste zweimal im Quelltext: "Bereits
 * gezahlte Raten" (#813) kam nur in die eine, der Vorschlag dazu wurde nur an
 * der anderen verdrahtet, und so fehlte dem einen Weg das Feld und dem anderen
 * der Vorschlag. Ein neues Darlehensfeld gehört hierher und nirgends sonst.
 *
 * Richtung (#638) steht ganz oben: sie entscheidet, ob die Rate als Einnahme oder
 * als Ausgabe gebucht wird, und benennt das Feld darunter um (Person vs. Kreditgeber).
 *
 * @param {object|null} loan        Bestehendes Darlehen (Bearbeiten) oder null (Neuanlage).
 * @param {object} opts
 * @param {string} opts.startMonth  Vorbelegung "YYYY-MM" des ersten Fälligkeitsmonats
 *                                  bei der Neuanlage; der Aufrufer kennt seinen Kontext
 *                                  (angezeigter Monat der Übersicht bzw. heute).
 */
export function loanFormFields(loan: BudgetLoan | null, { startMonth }: { startMonth: string }): TemplateResult {
  const isEdit = Boolean(loan);
  const loanCurrency = loan?.currency || state.currency;
  /* DAS DARLEHEN IM GELDGERUEST (Critique R24 G4-Budget-P1-1): zwoelf Felder
   * standen offen untereinander, 850px. Jetzt zuerst, was das Darlehen
   * ausmacht - Richtung und Gegenueber, Zinsart, Betrag (Zeichen der Waehrung
   * im Feld) und Raten, Start und Faelligkeit -, dahinter "Weitere Angaben"
   * mit Titel, Konto, Waehrung und Notizen. Offen, sobald eines davon einen
   * Wert traegt (auch eine fremde Waehrung). */
  const isForeign = loanCurrency !== state.currency;
  const more = Boolean(loan?.title || loan?.notes || loan?.account_id) || isForeign;
  return html`
    ${loanIdentityFields(loan)}
    <div class="form-grid-2" id="lm-manual-fields">
      <div class="form-group">
        <label class="form-label" for="lm-amount">${t('budget.loanAmountLabel')}${foreign(REQUIRED_MARK)}</label>
        ${foreign(amountFieldHtml({ id: 'lm-amount', currency: loanCurrency, value: loan ? loan.total_amount : '' }))}
      </div>
      <div class="form-group">
        <label class="form-label" for="lm-installments">${t('budget.loanInstallmentsLabel')}${foreign(REQUIRED_MARK)}</label>
        <input type="number" class="form-input" id="lm-installments" step="1" min="1" max="360"
               inputmode="numeric" ${fieldDefault(loan?.installment_count != null ? String(loan.installment_count) : '')} required>
      </div>
    </div>
    ${loanInterestFields(loan)}
    <div class="form-grid-2">
    <div class="form-group">
      <label class="form-label" for="lm-start">${t('budget.loanStartMonthLabel')}${foreign(REQUIRED_MARK)}</label>
      <input type="month" class="form-input" id="lm-start" ${fieldDefault(loan?.start_month ?? startMonth)} required>
    </div>
    ${/* Faelligkeitstag (#1631): optional. Leer = kein Tag, die Rate wird wie
        * bisher auf den Tag des Abhakens gebucht. */ nothing}
    <div class="form-group">
      <label class="form-label" for="lm-due-day">${t('budget.loanDueDayLabel')}</label>
      <input type="number" class="form-input" id="lm-due-day" step="1" min="1" max="31"
             inputmode="numeric" ${fieldDefault(loan?.due_day ?? '')} aria-describedby="lm-due-day-hint">
      <p class="form-hint budget-loan-hint" id="lm-due-day-hint">${t('budget.loanDueDayHint')}</p>
    </div>
    </div>
    ${isEdit ? nothing : html`
    <div class="form-group">
      <label class="form-label" for="lm-paid">${t('budget.loanPaidInstallmentsLabel')}</label>
      <input type="number" class="form-input" id="lm-paid" step="1" min="0"
             inputmode="numeric" ${fieldDefault('0')}>
      <p class="form-hint budget-loan-hint">${t('budget.loanPaidInstallmentsHint')}</p>
    </div>`}
    ${advancedSectionMarkup(html`
    ${loanTitleField(loan)}
    ${loanAccountField(loan)}
    ${loanCurrencyFields(loan)}
    <div class="form-group">
      <label class="form-label" for="lm-notes">${t('budget.loanNotesLabel')}</label>
      <textarea class="form-input" id="lm-notes" rows="3" maxlength="1000" .defaultValue=${loan?.notes ?? ''}></textarea>
    </div>`, { hint: t('budget.loanMoreDetailsHint'), open: more })}`;
}

/**
 * Verhalten zu loanFormFields() - ebenfalls die eine Stelle für beide Dialoge.
 * `newOn` is the default day of a new loan; an existing one keeps its first month.
 */
export function wireLoanFormFields(panel: HTMLElement, { newOn = null }: { newOn?: string | null } = {}): void {
  // Before the paid installments: their suggestion reads the first month.
  if (newOn) wireLoanStartField(panel, newOn);
  wireLoanDirectionField(panel);
  wireLoanCurrencyFields(panel);
  // Erst das Feld der gezahlten Raten, dann die Zinsfelder: die Vorschau meldet
  // ihre Laufzeit schon beim ersten Durchlauf.
  const paid = wireLoanPaidInstallmentsField(panel);
  wireLoanInterestFields(panel, { onTerm: paid.setTerm });
}
