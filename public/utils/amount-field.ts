/**
 * DAS BETRAGSFELD - EIN Baustein fuer jede Geldeingabe der App (Critique R23, D1).
 *
 * Bis R23 gab es zwei Dialekte. Die geteilten Ausgaben, Belohnungen und der
 * Einkauf nahmen Text und lasen ihn mit `toDecimalString`; Budget, Abos,
 * Darlehen, Umbuchung, Inventar und Haushaltshilfe nahmen `type="number"`. Das
 * zweite ist bei Geld gefaehrlich: Chrome liest "1.200" unter de als 1,2 und
 * speichert still einen Tausendstel des Gemeinten, "1.234,56" lehnt es ab - mit
 * einer Meldung "0.01", die dem Platzhalter "0,00" widerspricht. Ein Zahlenfeld
 * zeigt ausserdem, was der BROWSER fuer die Region haelt, nicht was die App
 * eingestellt hat.
 *
 * Der Baustein besteht aus drei Teilen, die zusammengehoeren:
 * - `amountInputAttrs()` ins Markup: Textfeld mit `inputmode="decimal"`,
 *   Platzhalter und Bestandswert in der Schreibweise der Region.
 * - `amountFieldError()` beim Speichern: der benannte Grund (gruppiert, keine
 *   Zahl, nicht positiv, zu viele Stellen) als Eintrag fuer `reportFieldErrors`.
 * - `parseAmountInput()` (utils/money.ts) fuer den Wert, der gesendet wird.
 *
 * Ein `type="number"` an einem Geldfeld haelt `test:budget-ui` auf.
 */
import { t, getNumberFormat } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { amountPlaceholder, amountToInput, amountExample, amountInputProblem, smallestUnitLabel, currencySymbol } from '/utils/money.ts';

/**
 * Die Attribute eines Betragsfeldes, ohne `id`, `class` und `required` - die
 * setzt der Aufrufer wie bei jedem anderen Feld.
 *
 * @param currency ISO-Code
 * @param value Bestandswert (Zahl oder Punkt-Dezimaltext)
 */
export function amountInputAttrs(currency: string, value: number | string | null = ''): string {
  return ` type="text" inputmode="decimal" autocomplete="off" spellcheck="false"`
    + ` placeholder="${esc(amountPlaceholder(currency))}" value="${esc(amountToInput(value ?? '', currency))}"`;
}

/**
 * DAS FELD MIT SEINER WAEHRUNG (R22 D9, Critique R24 G4-Budget-P1-1): Betrag
 * gross mit Ziffern gleicher Breite, die Waehrung als Suffix IM Feld. Bis R24
 * hatte nur die Buchung diese Form; Umbuchung, Ausgabe, Darlehen und Abo
 * fuehrten die Waehrung als eigenes Feld daneben (Select "EUR", Such-Combobox)
 * oder gar nicht. Jetzt EIN Markup fuer jedes Geldgeruest.
 *
 * Ohne `currencies` ist das Suffix das Zeichen der Waehrung (`€`), ohne
 * Zeiger. Mit `currencies` ist es die WAHL der Waehrung - ein `<select>` mit den
 * Codes am selben Ort (`.budget-amount-field__unit--choice`); der Dialog zieht
 * beim Wechsel `setAmountCurrency` nach wie bisher am eigenen Feld.
 *
 * @param opts
 * @param opts.id          id des Textfelds
 * @param opts.currency    ISO-Code
 * @param opts.value
 * @param opts.name      name des Textfelds (Formulare mit FormData)
 * @param opts.required
 * @param opts.currencies  Codes der Wahl, oder null
 * @param opts.currencyName  name der Wahl
 * @param opts.currencyId  id der Wahl
 * @param opts.describedBy  weitere ids fuer aria-describedby
 */
export function amountFieldHtml({
  id, currency, value = '', name = '', required = true,
  currencies = null, currencyName = 'currency', currencyId = '', describedBy = '',
}: {
  id: string;
  currency: string;
  value?: number | string | null;
  name?: string;
  required?: boolean;
  currencies?: string[] | null;
  currencyName?: string;
  currencyId?: string;
  describedBy?: string;
}): string {
  const choice = Array.isArray(currencies) && currencies.length > 0;
  const unitId = choice ? (currencyId || `${id}-currency`) : `${id}-unit`;
  const list = (choice && !(currencies as string[]).includes(currency) ? [currency, ...(currencies as string[])] : currencies) as string[];
  const unit = choice
    ? `<select class="budget-amount-field__unit budget-amount-field__unit--choice" id="${esc(unitId)}" name="${esc(currencyName)}"
        aria-label="${esc(t('splitExpenses.currency'))}">${list.map((code) =>
        `<option value="${esc(code)}"${code === currency ? ' selected' : ''}>${esc(code)}</option>`).join('')}</select>`
    : `<span class="budget-amount-field__unit" id="${esc(unitId)}">${esc(currencySymbol(currency))}</span>`;
  const described = [choice ? '' : unitId, describedBy].filter(Boolean).join(' ');
  return `<div class="budget-amount-field${choice ? ' budget-amount-field--choice' : ''}">
        <input class="form-input budget-amount-input" id="${esc(id)}"${name ? ` name="${esc(name)}"` : ''}${amountInputAttrs(currency, value)}
               ${described ? `aria-describedby="${esc(described)}"` : ''}${required ? ' required' : ''}>
        ${unit}
      </div>`;
}

/**
 * Das Zeichen im Suffix eines Feldes ohne Wahl auf eine andere Waehrung
 * stellen (Konto gewechselt). Ein Feld MIT Wahl zeigt den Code selbst.
 */
export function setAmountUnit(input: Element | null, currency: string) {
  const unit = input?.parentElement?.querySelector('span.budget-amount-field__unit');
  if (unit) unit.textContent = currencySymbol(currency);
  setAmountCurrency(input, currency);
}

/**
 * Ein Betragsfeld auf eine andere Waehrung umstellen (Waehrungsauswahl im
 * selben Dialog). Nur der Platzhalter folgt; den Wert prueft das Speichern.
 */
export function setAmountCurrency(input: Element | null, currency: string) {
  if (input) (input as HTMLInputElement).placeholder = amountPlaceholder(currency);
}

/**
 * Der Satz zu einem Grund aus `amountInputProblem()`.
 * @param problem
 * @param currency
 * @param options  `digits`: die Stellen, die der SERVER
 *   fuer diesen Betrag fuehrt (Belohnungen-Geld) - sonst die der Waehrung.
 */
export function amountProblemText(problem: string, currency: string, { digits = null }: { digits?: number | null } = {}): string {
  if (problem === 'grouped') return t('common.amountGrouped', { example: amountExample(currency) });
  if (problem === 'invalid') return t('common.amountInvalid', { example: amountExample(currency) });
  if (problem === 'notPositive') return t('common.amountNotPositive');
  const step = Number.isInteger(digits) && (digits as number) >= 0
    ? getNumberFormat({ minimumFractionDigits: digits as number, maximumFractionDigits: digits as number }).format(1 / 10 ** (digits as number))
    : smallestUnitLabel(currency);
  return t('common.amountPrecisionRequired', { currency, step });
}

/**
 * Was am Betragsfeld zu melden ist - als `[feld, text]` fuer `reportFieldErrors`
 * oder `false`.
 *
 * @param input
 * @param currency
 * @param options
 *   `original`: der Bestandswert - ein unangetasteter Wert neben dem Raster
 *   bleibt speicherbar (siehe `amountInputProblem`).
 *   `precision: false`: die Stellen nicht pruefen - fuer ein Formular, dessen
 *   Waehrung noch fehlt (das Waehrungsfeld meldet dann selbst).
 */
export function amountFieldError(input: Element | null, currency: string, { precision = true, ...options }: {
  required?: boolean;
  sign?: 'positive' | 'nonNegative' | 'any';
  original?: number | string | null;
  originalCurrency?: string | null;
  precision?: boolean;
} = {}): [Element, string] | false {
  if (!input) return false;
  const problem = amountInputProblem((input as HTMLInputElement).value, currency, { ...options, decimalComma: true });
  if (!problem || (problem === 'precision' && !precision)) return false;
  return [input, amountProblemText(problem, currency)];
}
