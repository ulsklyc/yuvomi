/**
 * The payments that were due before a subscription was entered (#1056): the
 * person chooses a range and a price, checks one row per date, then books.
 * Part of the subscriptions page; the entry and the order of the parts: subscriptions/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { beginModalOpen, captureModalContext, closeModal, openModal } from '/components/modal/index.ts';
import { reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { isDateInputValid, parseDateInput, t } from '/i18n.js';
import { todayKey } from '/shared/date.ts';
import { addCycle } from '/shared/interval-date.ts';
import { dateText } from '/utils/date-format.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import { amountFieldError, amountFieldHtml } from '/utils/amount-field.ts';
import { amountToInput, parseAmountInput } from '/utils/money.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { pageOwner } from '../state.ts';
import { dialogBody, money, readOnly } from '../common.ts';
import { reload } from '../data.ts';
import { errorText, reportError } from '../errors.ts';
import type { ApiErrorLike, Subscription } from '../types.ts';

type Choice = 'paid' | 'pending' | 'skip';
type Row = { date: string; status: 'new' | 'existing' | 'similar' | 'counted'; counted?: boolean };
type Preview = {
  account_id: number | null;
  rows: Row[];
  amount: number;
  currency: string;
  booking_currency: string;
  account_archived: boolean;
  remaining: number | null;
  completed: boolean;
  next_payment_date: string;
};
type Range = { from: string; to: string; amount: number; currency: string };

const dayBefore = (day: string) => addCycle(day, 'daily', -1);

/** The last day a payment can be added for: before today and before the next payment. */
function latestDay(subscription: Subscription) {
  const today = todayKey();
  return dayBefore(subscription.next_payment_date < today ? subscription.next_payment_date : today);
}

/** How many of the payments left the choices use up: one counted before (#3788) uses none. */
const usedUp = (preview: Preview, choices: Map<string, Choice>) =>
  preview.rows.filter((row) => !row.counted && (choices.get(row.date) ?? 'skip') !== 'skip').length;

/** What each row starts with: paid, but nothing beyond the end of the subscription. */
function defaultChoices(preview: Preview): Map<string, Choice> {
  let left = preview.remaining ?? Infinity;
  return new Map(preview.rows.filter((row) => row.status !== 'existing').map((row) => {
    if (row.status !== 'new' || left < 1) return [row.date, 'skip'];
    left -= 1;
    return [row.date, 'paid'];
  }));
}

function rowMarkup(row: Row, preview: Preview, choices: Map<string, Choice>, onChoose: (date: string, choice: Choice) => void) {
  const date = dateText(row.date, { year: true });
  return html`
    <li class="subscription-history__row">
      <span class="subscription-history__date">${date}</span>
      <span class="subscription-history__amount">${/* A recorded one may have had another price. */ row.status === 'existing' ? nothing : money(preview.amount, preview.booking_currency)}</span>
      ${row.status === 'existing'
        ? html`<span class="form-hint">${t('subscriptions.historyExisting')}</span>`
        : html`<select class="form-input subscription-history__status" aria-label="${t('subscriptions.historyStatusLabel', { date })}"
            @change=${(event: Event) => onChoose(row.date, (event.target as HTMLSelectElement).value as Choice)}>
            ${(['paid', 'pending', 'skip'] as const).map((value) => html`
              <option value="${value}" ?selected=${choices.get(row.date) === value}>${t(`subscriptions.historyChoice_${value}`)}</option>`)}
          </select>`}
      ${row.status === 'similar' || row.status === 'counted' ? html`<span class="form-hint subscription-history__similar">${t(row.status === 'counted' ? 'subscriptions.historyCounted' : 'subscriptions.historySimilar')}</span>` : nothing}
    </li>`;
}

export function resultMarkup(preview: Preview, choices: Map<string, Choice>, onChoose: (date: string, choice: Choice) => void) {
  if (!preview.rows.length) {
    return html`<p class="form-hint">${t('subscriptions.historyEmpty', { date: dateText(preview.next_payment_date, { year: true }) })}</p>`;
  }
  const { remaining } = preview;
  return html`
    ${preview.currency !== preview.booking_currency
      ? html`<p class="form-hint">${t('subscriptions.historyConverted', { from: preview.currency, to: preview.booking_currency })}</p>` : nothing}
    ${preview.account_archived ? html`<p class="form-hint">${t('subscriptions.historyArchived')}</p>` : nothing}
    ${preview.account_id === null ? nothing : html`<p class="form-hint">${t('subscriptions.historyBalance')}</p>`}
    ${remaining === null ? nothing : html`<p class="form-hint">${t('subscriptions.historyRemaining', { count: remaining })}</p>`}
    <ul class="subscription-history__list">${preview.rows.map((row) => rowMarkup(row, preview, choices, onChoose))}</ul>
    ${remaining !== null && remaining > 0 && usedUp(preview, choices) === remaining && !preview.completed
      ? html`<p class="form-hint">${t('subscriptions.historyCompletes', { date: dateText(preview.next_payment_date, { year: true }) })}</p>` : nothing}`;
}

const formMarkup = (subscription: Subscription, latest: string, from: string, to: string) => html`
  <form id="subscription-history-form" class="subscription-history" novalidate>
    <p class="subscription-history__intro">${t('subscriptions.historyIntro', { name: subscription.name })}</p>
    <div class="form-grid-2">
      <div class="form-group">
        <label class="form-label" for="subscription-history-from">${t('subscriptions.historyFrom')}</label>
        <yuvomi-datepicker id="subscription-history-from" type="date" min="1900-01-01" max="${latest}" value="${from}"></yuvomi-datepicker>
      </div>
      <div class="form-group">
        <label class="form-label" for="subscription-history-to">${t('subscriptions.historyTo')}</label>
        <yuvomi-datepicker id="subscription-history-to" type="date" min="1900-01-01" max="${latest}" value="${to}"></yuvomi-datepicker>
      </div>
    </div>
    <div class="form-group">
      <label class="form-label" for="subscription-history-price">${t('subscriptions.historyPrice', { currency: subscription.currency })}</label>
      ${foreign(amountFieldHtml({ id: 'subscription-history-price', currency: subscription.currency, value: subscription.amount, describedBy: 'subscription-history-price-hint' }))}
      <p class="form-hint" id="subscription-history-price-hint">${t('subscriptions.historyPriceHint')}</p>
    </div>
    <div id="subscription-history-result"></div>
    <p class="sr-only" role="status" id="subscription-history-status"></p>
    <div class="modal-panel__footer subscriptions-modal-footer">
      <button class="btn btn--secondary" type="button" id="subscription-history-close">${t('common.cancel')}</button>
      <button class="btn btn--secondary" type="submit">${t('subscriptions.historyShow')}</button>
      <button class="btn btn--primary" type="button" id="subscription-history-add" hidden></button>
    </div>
  </form>`;

function wireHistoryForm(panel: HTMLElement, subscription: Subscription) {
  const dialog = captureModalContext();
  const owner = pageOwner();
  const url = `/budget/subscriptions/${subscription.id}/history`;
  const field = <T extends Element = HTMLInputElement>(name: string) => panel.querySelector<T & HTMLElement & { value: string }>(`#subscription-history-${name}`)!;
  const result = panel.querySelector<HTMLElement>('#subscription-history-result')!;
  // The footer may have moved out of the form (modal/footer.ts), so: by id in the panel.
  const addButton = panel.querySelector<HTMLButtonElement>('#subscription-history-add')!;
  const latest = latestDay(subscription);
  let shown: { preview: Preview; range: Range; choices: Map<string, Choice> } | null = null;
  // An answer to an earlier range never draws over a later one.
  let ticket = 0;
  let busy = false;

  const paint = () => {
    const count = shown ? [...shown.choices.values()].filter((choice) => choice !== 'skip').length : 0;
    const tooMany = shown?.preview.remaining != null && usedUp(shown.preview, shown.choices) > shown.preview.remaining;
    draw(result, shown ? resultMarkup(shown.preview, shown.choices, (date, choice) => { shown!.choices.set(date, choice); paint(); }) : html``);
    addButton.hidden = !shown?.choices.size;
    addButton.disabled = busy || !count || tooMany;
    addButton.textContent = t('subscriptions.historyAdd', { count });
    field<HTMLElement>('status').textContent = !shown ? ''
      : tooMany ? t('subscriptions.errorHistoryTooMany') : addButton.hidden ? '' : addButton.textContent;
  };
  const clear = () => { ticket += 1; shown = null; paint(); };

  /** The price stood in a currency the subscription no longer has: the same range again, with its price of now. */
  async function startAgain({ from, to }: Range) {
    const { data } = await api.get('/budget/subscriptions');
    if (!dialog.isOpen()) return;
    const now = (data.subscriptions as Subscription[]).find((entry) => entry.id === subscription.id);
    // Any other dialog and leaving the page abort it.
    const opening = beginModalOpen();
    await closeModal({ force: true, context: dialog });
    // Nothing was saved, so a failing reload says nothing of its own.
    if (await reload(undefined, { owner, quiet: true })) refocusAfterRender();
    if (now && !opening.aborted) openEarlierPaymentsDialog(now, { from, to });
  }

  /** `told`: the message that something changed already stands there. */
  async function show(told = false) {
    const fields: [Element, string][] = [];
    for (const input of [field('from'), field('to')]) {
      if (!isDateInputValid(input.value) || !input.value || parseDateInput(input.value) > latest) {
        fields.push([input, t('subscriptions.historyDateInvalid', { date: dateText(latest, { year: true }) })]);
      }
    }
    const price = field('price');
    const problem = amountFieldError(price, subscription.currency, {
      sign: 'nonNegative', original: subscription.amount, originalCurrency: subscription.currency, precision: true,
    } as Parameters<typeof amountFieldError>[2]);
    if (problem) fields.push(problem as [Element, string]);
    else if (!price.value.trim()) fields.push([price, t('subscriptions.historyPriceMissing')]);
    if (reportFieldErrors(fields)) return;
    const range = { from: parseDateInput(field('from').value), to: parseDateInput(field('to').value), amount: parseAmountInput(price.value)!, currency: subscription.currency };
    clear();
    const mine = ticket;
    try {
      const { data } = await api.post(`${url}/preview`, range);
      if (mine !== ticket || !dialog.isOpen()) return;
      shown = { preview: data, range, choices: defaultChoices(data) };
      paint();
    } catch (err) {
      if (mine !== ticket || !dialog.isOpen()) return;
      if ((err as ApiErrorLike)?.data?.reason !== 'subscriptions_history_changed') { await reportError(err, { owner, dialog }); return; }
      if (!told) showToast(errorText(err), 'danger');
      try { await startAgain(range); } catch (loadError) { await reportError(loadError, { owner, dialog }); }
    }
  }

  async function add() {
    if (!shown || busy || readOnly()) return;
    const { preview, range, choices } = shown;
    const mine = ticket;
    busy = true;
    addButton.disabled = true;
    try {
      const { data } = await api.post(url, {
        ...range, booking_currency: preview.booking_currency, account_id: preview.account_id,
        // With what the preview showed: the server asks again when that is no longer so.
        rows: preview.rows.filter((row) => row.status !== 'existing')
          .map((row) => ({ date: row.date, status: choices.get(row.date), shown: row.status, counted: row.counted === true })),
      });
      showToast(t('subscriptions.historyAdded', { count: data.created }), 'success');
      const open = dialog.isOpen();
      // A later period with another price starts where this one ended.
      const next = addCycle(range.to, 'daily', 1);
      // Somebody already typing the next range keeps what they typed.
      if (open && mine !== ticket) paint();
      else if (open && next <= latest && data.subscription.status !== 'completed') {
        clear();
        field('from').value = next;
        field('to').value = latest;
        field('price').value = amountToInput(subscription.amount, subscription.currency);
        field('from').focus();
      } else if (open) await closeModal({ force: true, context: dialog });
      if (await reloadAfterSave(() => reload(undefined, { motion: true, owner }))) refocusAfterRender();
    } catch (err) {
      if ((err as ApiErrorLike)?.data?.reason === 'subscriptions_history_changed' && dialog.isOpen()) {
        showToast(errorText(err), 'danger');
        busy = false;
        await show(true);
        return;
      }
      await reportError(err, { owner, dialog });
    } finally {
      busy = false;
      if (dialog.isOpen()) paint();
    }
  }

  const form = panel.querySelector<HTMLFormElement>('#subscription-history-form')!;
  form.addEventListener('submit', (event) => { event.preventDefault(); void show(); });
  form.addEventListener('input', (event) => {
    if ((event.target as Element).closest('#subscription-history-result')) return;
    if (shown) clear(); else ticket += 1;
  });
  addButton.addEventListener('click', () => { void add(); });
  panel.querySelector('#subscription-history-close')!.addEventListener('click', () => { void closeModal(); });
}

export function openEarlierPaymentsDialog(subscription: Subscription, range?: { from: string; to: string }) {
  if (readOnly()) return;
  const latest = latestDay(subscription);
  openModal({
    title: t('subscriptions.historyTitle'),
    size: 'md',
    mount: dialogBody(formMarkup(subscription, latest, range?.from ?? '', range?.to ?? latest)),
    onSave(panel: HTMLElement) {
      wireHistoryForm(panel, subscription);
    },
  });
}
