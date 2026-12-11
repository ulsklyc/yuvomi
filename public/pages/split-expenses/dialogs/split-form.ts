/**
 * The split fields shared by the expense and the recurring dialog: participants,
 * values, checks while typing and the payload.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { reportFieldError, reportFieldErrors } from '/components/modal.js';
import { t, getNumberFormat } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.js';
import { html } from 'lit-html';
import { fieldDefault, foreign, lazyImage } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { formatMoney, amountPlaceholder, toAmountDecimalString, amountInputProblem } from '/utils/money.js';
import { amountProblemText } from '/utils/amount-field.js';
import { exactShareBasis } from '/utils/split-conversion.js';
import { initials } from '/utils/initials.js';
import { safeHexColor, getReadableTextColor } from '/utils/color.js';
import { state } from '../state.ts';
import type { SplitMember, SplitExpense, SplitPayloadEntry } from '../types.ts';

/** A person a chip shows: a member, a candidate or a user. */
export interface ChipPerson {
  id?: number | null;
  user_id?: number | null;
  display_name?: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
}

export function memberOptions(selectedId: string | number | null | undefined = '', source: SplitMember[] = state.groupMembers.length ? state.groupMembers : state.members): Markup {
  return html`${source.map((member) => {
    const id = member.id ?? member.user_id;
    return html`<option value="${id}" ?selected=${String(id) === String(selectedId)}>${member.display_name}</option>`;
  })}`;
}

/**
 * DIE BETEILIGTEN ALS PERSONEN-CHIPS (Critique R24 G4-Budget-P1-1, Sam).
 * Hier standen native 13px-Kaestchen in einem rohen `<fieldset>` - waehrend
 * Budget, Kalender und Mahlzeiten Personen mit Scheibe und Namen waehlen
 * (renderUserMultiSelect). Jetzt dieselbe Form (`.user-ms__option`: Scheibe,
 * Vorname, eine Trefferflaeche je Person, Haken im Chip); daneben steht je
 * Person der Wert der Aufteilung, solange die Art einen braucht. Gleich
 * verteilt bleiben die Chips eine umbrechende Reihe wie im Baustein.
 * Die Kaestchen behalten `name="participants"` - Pruefung und Senden lesen sie.
 */
export function participantChip(member: ChipPerson, checked: boolean | undefined, name = 'participants', value: string | number | null | undefined = member.id ?? member.user_id, disabled = false): Markup {
  // Die Farbe ist ein geprueftes Hex (safeHexColor), kein freier Text im style.
  const color = safeHexColor(member.avatar_color);
  const inner = member.avatar_data ? lazyImage(member.avatar_data) : initials(member.display_name);
  return html`<label class="user-ms__option">
        <input type="checkbox" class="user-ms__checkbox" name="${name}" ${fieldDefault(String(value))} data-ms-input="${name}" ?checked=${Boolean(checked)} ?disabled=${disabled}>
        <span class="user-ms__avatar" style="background-color:${color};color:${getReadableTextColor(color)}">${inner}</span>
        <span class="user-ms__name">${member.display_name ?? ''}</span>
      </label>`;
}

export function groupMemberCheckboxes(selectedIds: Array<number | string> | null = null, splitValues: Record<string, string> = {}): Markup {
  const members = state.groupMembers.length ? state.groupMembers : state.members;
  const selectedSet = selectedIds ? new Set(selectedIds.map(Number)) : null;
  const rows = members.map((member) => {
    const id = member.id ?? member.user_id;
    const checked = selectedSet ? selectedSet.has(Number(id)) : true;
    const value = splitValues[String(id)] ?? '';
    return html`
    <div class="split-participant-row" data-participant-row="${id}">
      ${participantChip(member, checked)}
      <input class="form-input split-split-value" name="split_value_${id}" inputmode="decimal" aria-label="${member.display_name} ${t('splitExpenses.splitValue')}" placeholder="" ${fieldDefault(value)}>
    </div>
  `;
  });
  return html`
    <div class="form-field split-participants user-ms" data-ms-name="participants" role="group" aria-labelledby="split-participants-label">
      <span class="form-label" id="split-participants-label">${t('splitExpenses.participants')}${foreign(REQUIRED_MARK)}</span>
      <div class="user-ms__options split-participant-list">${rows}</div>
    </div>`;
}

/**
 * Die gespeicherte Ausgabe hinter einem offenen Bearbeiten-Dialog (#2810).
 * Die Serie und eine neue Ausgabe stehen hier nicht: fuer sie gilt immer die
 * Eingabe.
 */
export const editedExpenses = new WeakMap<object, SplitExpense>();

/**
 * Wogegen die exakten Anteile dieses Formulars aufgehen muessen: bei
 * behaltener Umrechnung `converted_amount` in `converted_currency` wie beim
 * Server, sonst der eingegebene Betrag (exactShareBasis, dieselbe Bedingung
 * wie der Payload). Der Betrag kommt als Text des Servers, nichts wird hier
 * zurueckgerechnet.
 */
export function shareBasis(panel: HTMLElement, currency: string) {
  const amount = decimalString(panel.querySelector<HTMLInputElement>('[name="amount"]')?.value ?? '');
  return exactShareBasis(editedExpenses.get(panel) ?? null, amount, currency);
}

function updateSplitInputs(panel: HTMLElement) {
  const method = panel.querySelector<HTMLSelectElement>('[name="split_method"]')?.value || 'equal';
  // Der Betrag und die Teilbeträge stehen in der gewählten Währung; Prozente
  // und Anteile sind reine Zahlen und behalten ihren festen Platzhalter.
  const currency = panel.querySelector<HTMLSelectElement>('[name="currency"]')?.value || state.meta?.default_currency || 'EUR';
  const zero = amountPlaceholder(currency);
  // Exakte Anteile einer behaltenen Umrechnung stehen in deren Waehrung und mit
  // den Stellen, die der Server dafuer fuehrt (#2810).
  const basis = shareBasis(panel, currency);
  const shareZero = amountPlaceholder(basis.currency, { digits: basis.digits });
  const amountInput = panel.querySelector<HTMLInputElement>('[name="amount"]');
  if (amountInput) amountInput.placeholder = zero;
  panel.querySelectorAll<HTMLInputElement>('.split-split-value').forEach((input) => {
    input.hidden = method === 'equal';
    input.required = method !== 'equal';
    if (method === 'percentage') input.placeholder = '30';
    else if (method === 'exact') input.placeholder = shareZero;
    else if (method === 'shares') input.placeholder = '1';
    else input.placeholder = '';
  });
  validateSplitForm(panel);
}

/**
 * Ein Geldbetrag aus dem Formular in der Schreibweise, die der Server erwartet.
 *
 * parseMoneyToMinor() in server/services/split-expenses.js nimmt ausschliesslich
 * /^-?\d+(\.\d+)?$/ entgegen, die Eingabe folgt dagegen der Region - bis in die
 * Ziffern hinein. Ohne diese Umschrift kommt "12,50" oder "۱۲٫۵۰" unverändert
 * am Server an, und das Anlegen scheitert dort mit einem Fehler, der auf kein
 * Feld zeigt. Die Umschrift selbst steht in utils/money.js, der einen Quelle
 * für Geldformate.
 */
export const decimalString = toAmountDecimalString;


/**
 * Weist einen Betrag zurück, den der Server nicht annähme, und nennt den Grund
 * am Feld. Die Felder hier sind Textfelder, es gibt also kein `step`, das der
 * Browser prüfen könnte - und der Platzhalter zeigt bei HUF, IDR oder IRR
 * bereits ganze Einheiten an.
 *
 * Ohne diese Prüfung landet die Ablehnung beim Server (parseMoneyToMinor wirft),
 * und die Meldung erscheint englisch und ortlos statt am Feld, das sie meint.
 *
 * Gelesen wird der TEXT des Feldes, nicht eine Zahl daraus: "10.000" ist unter
 * ko-KR die Zahl 10 und passte so ins Raster von KRW, gesendet wurde aber der
 * Text mit seinen drei Stellen (#1607).
 *
 * `required` setzt jeder Speicherweg: ein leeres Feld zählt dann wie eine 0.
 * Die Genau-Beträge einer Aufteilung haben kein Pflichtfeld des Browsers, und
 * wo es eines gibt, nimmt es ein Feld aus Leerzeichen an - beides ginge als
 * leerer Text an den Server.
 *
 * `original` und `originalCurrency` tragen den Bestandsschutz (siehe
 * amountInputProblem): er endet, sobald die Währung gewechselt wurde.
 *
 * `digits`: die Stellen, die der Server fuer diesen Betrag fuehrt, wenn sie
 * nicht die der Waehrung sind (exactShareBasis) - sonst null.
 *
 * @returns {boolean} true, wenn abgewiesen wurde (der Aufrufer bricht dann ab)
 */
export function rejectSplitAmount(input: HTMLInputElement | null, currency: string, { original = null, originalCurrency = null, required = false, digits = null }: { original?: unknown, originalCurrency?: string | null, required?: boolean, digits?: number | null } = {}): boolean {
  if (input == null) return false;
  const problem = amountInputProblem(input.value, currency, { original, originalCurrency, required, decimalComma: true, digits });
  if (!problem) return false;
  reportFieldError(input, amountProblemText(problem, currency, { digits: digits ?? undefined }));
  return true;
}

/**
 * Der Grund unter dem Betrag der Ausgabe, solange die Eingabe das Speichern
 * sperrt (#1607): 0, negativ, gruppiert oder keine Zahl. Vorher ging nur der
 * Speichern-Knopf aus.
 *
 * `reveal` kommt vom Verlassen des Feldes. Beim Tippen bleibt ein noch nicht
 * gezeigter Grund still - "0" ist der Anfang von "0,50" und "12," der von
 * "12,50". Steht er einmal da, folgt er der Eingabe und geht mit dem Fehler.
 *
 * Zu viele Nachkommastellen stehen NICHT hier: die meldet der Speicherweg am
 * Feld, weil er den Bestandswert kennt (rejectSplitAmount).
 *
 * @returns {boolean} true, wenn der Betrag das Speichern sperrt
 */
function syncAmountReason(panel: HTMLElement, currency: string, { reveal = false } = {}): boolean {
  const input = panel.querySelector<HTMLInputElement>('[name="amount"]');
  const problem = amountInputProblem(input?.value, currency, { decimalComma: true });
  const blocking = Boolean(problem) && problem !== 'precision';
  const reason = panel.querySelector<HTMLElement>('#split-amount-reason');
  if (!input || !reason) return blocking;
  if (!blocking) {
    if (!reason.hidden) input.setAttribute('aria-invalid', 'false');
    reason.hidden = true;
    reason.textContent = '';
  } else if (reveal || !reason.hidden) {
    reason.textContent = amountProblemText(problem!, currency);
    reason.hidden = false;
    input.setAttribute('aria-invalid', 'true');
  }
  return blocking;
}

export function numberValue(value: string | null | undefined): number {
  const normalized = decimalString(value);
  if (!normalized) return NaN;
  return Number(normalized);
}

/** Eine laufende Prozentsumme im Zahlformat der Region: "33,5 %", "100%". */
export function percentTotal(total: number): string {
  return getNumberFormat({ style: 'percent', maximumFractionDigits: 2 }).format(total / 100);
}

export function validateSplitForm(panel: HTMLElement, { reveal = false } = {}): boolean {
  const method = panel.querySelector<HTMLSelectElement>('[name="split_method"]')?.value || 'equal';
  const currency = panel.querySelector<HTMLSelectElement>('[name="currency"]')?.value || state.meta?.default_currency || 'EUR';
  const amount = numberValue(panel.querySelector<HTMLInputElement>('[name="amount"]')?.value);
  const amountBlocked = syncAmountReason(panel, currency, { reveal });
  const selected = [...panel.querySelectorAll<HTMLInputElement>('input[name="participants"]:checked')];
  let valid = selected.length > 0 && Number.isFinite(amount) && amount > 0 && !amountBlocked;
  let message = t(`splitExpenses.splitHint.${method}`);
  if (valid && method === 'percentage') {
    const total = selected.reduce((sum, input) => sum + (numberValue(panel.querySelector<HTMLInputElement>(`[name="split_value_${input.value}"]`)?.value) || 0), 0);
    valid = Math.abs(total - 100) < 0.01;
    message = `${message} ${t('splitExpenses.splitCurrentTotal', { total: percentTotal(total) })}`;
  } else if (valid && method === 'exact') {
    // Gegen dieselbe Summe wie der Server (#2810): bei behaltener Umrechnung
    // den umgerechneten Betrag in seiner Waehrung, sonst die Eingabe.
    const basis = shareBasis(panel, currency);
    const total = selected.reduce((sum, input) => sum + (numberValue(panel.querySelector<HTMLInputElement>(`[name="split_value_${input.value}"]`)?.value) || 0), 0);
    valid = Math.abs(total - Number(basis.amount)) < 0.01;
    const converted = basis.from
      ? ` ${t('splitExpenses.exactSharesConverted', { currency: basis.currency, amount: formatMoney(Number(basis.from.amount), basis.from.currency) })}`
      : '';
    // Die Summe mit den Stellen, die der Server fuer die Anteile fuehrt (#2810):
    // "3.581,47 HUF", nicht die CLDR-Anzeige "3.581 HUF".
    message = `${message}${converted} ${t('splitExpenses.splitCurrentTotal', { total: formatMoney(total, basis.currency, { digits: basis.digits }) })}`;
  } else if (valid && method === 'shares') {
    valid = selected.every((input) => {
      const value = numberValue(panel.querySelector<HTMLInputElement>(`[name="split_value_${input.value}"]`)?.value);
      return Number.isInteger(value) && value > 0;
    });
  }
  const hint = panel.querySelector('#split-method-hint');
  if (hint) hint.textContent = message;
  // DER PRIMAERKNOPF BLEIBT BEDIENBAR (Critique R24 G4-Budget-P1-1, D4): bis
  // R24 war "Hinzufuegen" gesperrt, bis die Aufteilung aufging - ohne zu sagen,
  // was fehlte. Jetzt sagt der Hinweis es laufend, und das Absenden nennt den
  // Grund am Feld (reportSplitProblem).
  return valid;
}

/**
 * Was das Absenden einer Ausgabe oder Serie aufhaelt, am Feld, das es behebt:
 * niemand beteiligt (an der ersten Person), eine Aufteilung, die nicht aufgeht
 * (am ersten Wert, mit demselben Satz wie der Hinweis darunter).
 *
 * @returns {boolean} true, wenn gemeldet wurde (der Aufrufer bricht ab)
 */
export function reportSplitProblem(panel: HTMLElement): boolean {
  if (validateSplitForm(panel, { reveal: true })) return false;
  const selected = [...panel.querySelectorAll<HTMLInputElement>('input[name="participants"]:checked')];
  if (!selected.length) {
    return reportFieldErrors([[panel.querySelector('input[name="participants"]'), t('splitExpenses.participantsRequired')]]);
  }
  // Ein Betrag, der das Absenden aufhaelt, nennt seinen Grund schon unter
  // dem Feld (syncAmountReason, eben mit `reveal` gezeigt): der Fokus geht
  // dorthin, ein zweiter Satz am selben Feld waere eine Dublette.
  const amount = panel.querySelector<HTMLInputElement>('[name="amount"]');
  const currency = panel.querySelector<HTMLSelectElement>('[name="currency"]')?.value || state.meta?.default_currency || 'EUR';
  const amountProblem = amountInputProblem(amount?.value, currency);
  if (amountProblem && amountProblem !== 'precision') {
    amount!.focus?.();
    return true;
  }
  const field = selected
    .map((input) => panel.querySelector<HTMLInputElement>(`[name="split_value_${input.value}"]`))
    .find((el) => el && !el.hidden);
  const message = panel.querySelector('#split-method-hint')?.textContent || '';
  return reportFieldErrors([[field ?? selected[0], message]]);
}

export function collectSplitPayload(form: HTMLElement): { participants: number[], splits: SplitPayloadEntry[] } {
  const method = form.querySelector<HTMLSelectElement>('[name="split_method"]')?.value || 'equal';
  const participants = [...form.querySelectorAll<HTMLInputElement>('input[name="participants"]:checked')].map((input) => Number(input.value));
  if (method === 'equal') return { participants, splits: [] };
  const splits = participants.map((userId) => {
    const value = decimalString(form.querySelector<HTMLInputElement>(`[name="split_value_${userId}"]`)?.value ?? '');
    if (method === 'percentage') return { user_id: userId, percentage: value };
    if (method === 'exact') return { user_id: userId, amount: value };
    return { user_id: userId, shares: Number(value) };
  });
  return { participants, splits };
}

/**
 * Die Verdrahtung der Felder, die Ausgabe und Serie teilen: Aufteilungsart,
 * Waehrung, Betrag und die Beteiligten mit ihrem Wert. EINE Fassung fuer beide
 * Dialoge (#1647) - die Serie bekommt dieselbe Pruefung beim Tippen wie die
 * Ausgabe, statt einer Abschrift, die ihr nachlaeuft.
 */
export function wireSplitFields(panel: HTMLElement, formSelector: string): void {
  panel.querySelector('[name="split_method"]')?.addEventListener('change', () => updateSplitInputs(panel));
  panel.querySelector('[name="currency"]')?.addEventListener('change', () => updateSplitInputs(panel));
  panel.querySelector(formSelector)?.addEventListener('input', () => validateSplitForm(panel));
  // Ein geaenderter Betrag kann die behaltene Umrechnung beenden (#2810): die
  // Platzhalter der exakten Anteile wechseln dann beim Tippen die Waehrung.
  panel.querySelector('[name="amount"]')?.addEventListener('input', () => updateSplitInputs(panel));
  // Der Grund fuer einen gesperrten Betrag erscheint beim Verlassen des
  // Feldes, nicht bei jedem Tastendruck (syncAmountReason).
  panel.querySelector('[name="amount"]')?.addEventListener('change', () => validateSplitForm(panel, { reveal: true }));
  panel.querySelectorAll<HTMLInputElement>('input[name="participants"]').forEach((input) => {
    const row = input.closest('.split-participant-row');
    const valueInput = row?.querySelector<HTMLInputElement>('.split-split-value');
    if (valueInput) valueInput.disabled = !input.checked;
    input.addEventListener('change', () => {
      if (valueInput) valueInput.disabled = !input.checked;
      validateSplitForm(panel);
    });
  });
  updateSplitInputs(panel);
}

/**
 * Die Betraege eines Formulars vor dem Senden: der Betrag selbst und, bei
 * "exakt", jeder Anteil. Die Genau-Betraege sind Geld in derselben Waehrung.
 * Jeder Anteil eines angehakten Mitglieds muss groesser als 0 sein, auch wenn
 * die Summe stimmt ("-5 und 15"): der Server lehnt 0 und negative Anteile ab
 * (parseMoneyToMinor), und die Antwort kaeme englisch und ortlos zurueck. Wer
 * nichts traegt, wird abgehakt.
 *
 * `shareBasis`: Waehrung und Stellen der Anteile, wenn sie nicht die des
 * Betrags sind (behaltene Umrechnung beim Bearbeiten, #2810; exactShareBasis).
 *
 * @returns {boolean} true, wenn abgewiesen wurde (der Aufrufer bricht dann ab)
 */
export function rejectSplitAmounts(form: HTMLElement, currency: string, { original = null, originalCurrency = null, shareBasis = null }: { original?: unknown, originalCurrency?: string | null, shareBasis?: { currency: string, digits: number | null } | null } = {}): boolean {
  if (rejectSplitAmount(form.querySelector<HTMLInputElement>('[name="amount"]'), currency, { original, originalCurrency, required: true })) return true;
  if (form.querySelector<HTMLSelectElement>('[name="split_method"]')?.value !== 'exact') return false;
  for (const field of form.querySelectorAll<HTMLInputElement>('.split-split-value')) {
    if (field.hidden || field.disabled) continue;
    if (rejectSplitAmount(field, shareBasis?.currency ?? currency, { required: true, digits: shareBasis?.digits ?? null })) return true;
  }
  return false;
}

/**
 * Das Aufklappelement "Weitere Angaben" als lit-html-Template: dasselbe Markup
 * wie `advancedSection()` (components/modal.js), dessen Inhalt ein String sein
 * muss. modal.js bleibt ohne lit-html (es liegt im Kern-Bundle); die Gleichheit
 * der beiden haelt test:split-recurring-ui fest. Zwilling von
 * `advancedSectionTemplate` der Gesundheit (health/ui-parts.ts).
 */
export function advancedSectionTemplate(inner: unknown, { label, open = false, hint = '' }: { label?: string; open?: boolean; hint?: string } = {}): Markup {
  const text = label ?? t('modal.moreDetails');
  const labelPart = hint
    ? html`<span class="form-advanced__label"><span>${text}</span><span class="form-advanced__hint">${hint}</span></span>`
    : html`<span>${text}</span>`;
  return html`
    <details class="form-advanced" ?open=${open}>
      <summary class="form-advanced__summary">
        ${labelPart}
        <i data-lucide="chevron-down" class="form-advanced__chevron" aria-hidden="true"></i>
      </summary>
      <div class="form-advanced__body">
        ${inner}
      </div>
    </details>`;
}
