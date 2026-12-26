/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { openModal as openSharedModal, closeModal as closeSharedModal, reportFieldError, reportFieldErrors, constraintErrors, whenModalClosed, beginModalOpen, type DialogHandle } from '/components/modal.js';
import { formRowsHtml, formRowHtml, formCompositeHtml } from '/utils/form-row.ts';
import { showToast, feedbackScope } from '/utils/toast-show.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { parseAmountInput } from '/utils/money.ts';
// The rule of a dose (#2069): a key per action, kept when the outcome is open.
import { randomIdempotencyKey, doseOutcomeUnknown as outcomeUnknown } from '/utils/health-meds.ts';
import { MAX_PANTRY_QUANTITY, normalizePantryQuantity } from '/shared/pantry-units.ts';
import { quantityOf, withIntent, formatQuantity, quantityText } from '../format.ts';
import { readOnly, stateItem } from '../common.ts';
import { applyServerQuantity, reloadList, stockOutcomeOpen, markStockUnknown, writeErrorSentence, stepsHeard, queueBooking } from '../stock.ts';
import { writeTimedOut } from '../write-queue.ts';
import type { PantryItem } from '../types.ts';

// --------------------------------------------------------
// Take an amount (#1891)
// --------------------------------------------------------

/*
 * "TAKE AN AMOUNT" STANDS IN THE ITEM DIALOG, UNDER THE QUANTITY: 30 g of
 * butter for a roux, from a batch of 250 g, typed instead of worked out. The
 * dialog is where an exact amount went before (the new quantity, the sum done
 * in the head), so the action sits where the question is asked, and the row
 * keeps its three targets: cart, minus, plus. A more button there would be a
 * fourth (the named exception of D10 in DESIGN.md), and the fixed steps stay
 * the fast path for "one more, one less". A product row with several batches
 * has no dialog and no take: an amount comes from one batch, and which one is
 * a question for #1448.
 *
 * The server subtracts (`POST /pantry/:id/take`), so two people taking from
 * the same batch both count. More than there is sets the batch to 0, and the
 * toast says so; its undo puts back what was really taken (R23, D6: a status
 * action asks nothing first and offers the way back).
 */

/**
 * From the item dialog to the take dialog. The item dialog closes first, with
 * the question its X asks when something in it was changed; the take dialog
 * opens once the focus is back on the row, so that closing it returns there.
 *
 * The wait is the closing animation (up to 400 ms on a phone), and in it the
 * user can open another item or leave the page (#3307). The take dialog is a
 * wish of this tap, like a dialog that opens after an answer (#1997,
 * beginModalOpen): it falls when another dialog takes the slot, the page goes
 * or a newer wish comes, and then nothing opens. Before, it opened over the
 * newer dialog, and openModal() closed that one.
 */
export async function switchToTake(item: PantryItem) {
  if (readOnly()) return;
  const closed = await closeSharedModal();
  if (closed === false) return;
  const wish = beginModalOpen();
  // Not a redraw of the page: the row and its focus stay as they are.
  whenModalClosed().then(() => {
    if (!wish.aborted) openTakeModal(item);
  });
}

/**
 * The unit after the amount field, inflected with the number typed ("2 cans").
 * @param {string} unit
 * @param {number} value
 * @returns {string}
 */
function takeUnitText(unit: string, value: number) {
  const key = `pantry.units.${unit}`;
  const label = t(key, { count: Number.isFinite(value) ? value : 0 });
  return label === key ? String(unit ?? '') : label;
}

/**
 * The take dialog: one amount in the unit of the batch.
 */
export function openTakeModal(item: PantryItem) {
  if (readOnly()) return;
  const current: PantryItem = withIntent(stateItem(item.id) ?? item);
  // One Idempotency-Key per dialog (#2069, the rule of a dose): a second tap
  // after an answer that never came sends the same key, and the server answers
  // with the first take instead of taking a second time.
  // `openKey`: the key of the last try whose outcome stayed open, so that the
  // answer to its retry is known to be maybe a replay (submitTake).
  const attempt: { key: string; amount: number | null; openKey: string | null } = { key: randomIdempotencyKey(), amount: null, openKey: null };
  /**
   * This dialog's own handle from openModal() (#3059): the answer closes this
   * dialog and no other, the successor of captureModalContext(). Set before the
   * first submit can come, which needs the dialog on screen.
   * @type {DialogHandle | null}
   */
  let handle: DialogHandle | null = null;
  const dialog = {
    title: t('pantry.takeTitle', { name: current.name }),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, html`
      <form id="pantry-take-form" novalidate>
        ${foreign(formRowsHtml([formRowHtml({
          label: t('pantry.takeLabel'),
          labelFor: 'pantry-take-amount',
          description: t('pantry.takeInStock', { quantity: quantityText(current) }),
          descriptionId: 'pantry-take-stock',
          field: true,
          control: formCompositeHtml({
            parts: [{
              id: 'pantry-take-amount',
              label: t('pantry.takeLabel'),
              suffix: takeUnitText(current.unit, NaN),
              // TEXT, NOT type="number" (DESIGN.md, Betragsfeld): a number
              // field reads the BROWSER's separator, so "0,5" in a German
              // household on an English browser became 5. parseAmountInput()
              // reads the household region and a device's decimal comma.
              attrs: {
                type: 'text', inputmode: 'decimal', autocomplete: 'off', spellcheck: 'false',
                required: true, 'aria-describedby': 'pantry-take-stock pantry-take-more',
              },
            }],
          }),
        })]))}
        <p class="form-hint form-hint--warning" id="pantry-take-more" role="status" hidden></p>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="pantry-take-submit">${t('pantry.takeSubmit')}</button>
        </div>
      </form>`),
    /** @param {HTMLElement} panel */
    onSave(panel: HTMLElement) {
      const input = panel.querySelector<HTMLInputElement>('#pantry-take-amount');
      const suffix = panel.querySelector('#pantry-take-amount-suffix');
      const more = panel.querySelector<HTMLElement>('#pantry-take-more');
      // More than is in stock is allowed (the batch goes to 0), but said
      // before the tap: a warning, not a refusal (DESIGN.md, "Nachfragen ohne
      // Sperre").
      input?.addEventListener('input', () => {
        const value = takeAmountOf(input) ?? NaN;
        if (suffix) suffix.textContent = takeUnitText(current.unit, value);
        const over = Number.isFinite(value) && value > quantityOf(current);
        if (more) {
          more.hidden = !over;
          more.textContent = over ? t('pantry.takeMoreThanStock') : '';
        }
      });
      panel.querySelector('#pantry-take-form')?.addEventListener('submit', (e: Event) => {
        e.preventDefault();
        submitTake(panel, current, attempt, handle);
      });
    },
  };
  handle = openSharedModal(dialog);
}

/**
 * The amount in the take field: a number, `null` when empty, NaN when it is
 * not a number in the household's writing (a grouped "1.000" under de too).
 * @param {HTMLInputElement | null} input
 * @returns {number | null}
 */
function takeAmountOf(input: HTMLInputElement | null) {
  return parseAmountInput(input?.value ?? '');
}

/**
 * Sends the amount; the server subtracts.
 * @param {HTMLElement} panel
 * @param {{ key: string, amount: number | null, openKey?: string | null }} [attempt] the dialog's key (openTakeModal)
 * @param {DialogHandle | null} [dialog] the take dialog's handle (openTakeModal)
 */
export async function submitTake(panel: HTMLElement, item: PantryItem, attempt: { key: string; amount: number | null; openKey?: string | null } = { key: randomIdempotencyKey(), amount: null }, dialog: DialogHandle | null = null) {
  // A dialog overtaken by a change of rights: the POST would end in a 403.
  if (readOnly()) return;
  const form = panel.querySelector<HTMLFormElement>('#pantry-take-form');
  const input = panel.querySelector<HTMLInputElement>('#pantry-take-amount');
  const submit = panel.querySelector<HTMLButtonElement>('#pantry-take-submit');
  if (reportFieldErrors(constraintErrors(form))) return;
  const value = takeAmountOf(input);
  const problem = value === null ? t('common.required')
    : Number.isNaN(value) ? t('common.fieldNumber')
      : normalizePantryQuantity(value, { fallback: 0 }) <= 0 ? t('common.fieldMin', { min: formatQuantity(0.01) })
        : value > MAX_PANTRY_QUANTITY ? t('common.fieldMax', { max: formatQuantity(MAX_PANTRY_QUANTITY) })
          : null;
  if (problem) {
    reportFieldError(input, problem);
    return;
  }
  const amount = normalizePantryQuantity(value, { fallback: 0 });
  // The same key only for the same request: another amount is another take.
  if (attempt.amount !== null && attempt.amount !== amount) attempt.key = randomIdempotencyKey();
  attempt.amount = amount;

  if (submit) submit.disabled = true;
  // Close only this dialog, not one opened while the request ran (#1997: the
  // handle closes its own dialog), and no receipt in the next module (R24).
  const scope = feedbackScope();
  // ONE MESSAGE STANDS AT A TIME (showToast ends the one before), so the
  // message of the take or the undo also says that the step waiting behind it
  // fell (#3417, #3722), and then stands longer.
  const dropped = t('pantry.stepDropped', { name: item.name });
  const failed = (err: unknown, fell: boolean) => {
    if (!fell) showToast(writeErrorSentence(err), 'danger');
    else showToast(`${writeErrorSentence(err)} ${dropped}`, 'danger', 10_000);
    if (fell) stepsHeard(item.id);
  };
  // Whether the waiting step fell: someone else booked too, or the outcome stayed open.
  let stepFell = false;
  try {
    // In the batch's queue (#3307): after a step's PATCH already on its way,
    // and with the state updated before the next write of the batch starts.
    // The retry of a try whose outcome stayed open, with its key: if the first
    // try was booked, the server answers with ITS receipt (Idempotent-Replayed),
    // a snapshot from before every write since, and what the waiting step was
    // counted from is unknown again. `taken` in it still holds; the quantity
    // is read from the server instead (#3307).
    const mayBeReplay = attempt.openKey === attempt.key;
    const res = await queueBooking(item.id, { kind: 'take', amount }, async (signal) => {
      try {
        const answer = await api.post(`/pantry/${item.id}/take`, { amount }, { headers: { 'Idempotency-Key': attempt.key }, signal });
        if (signal.aborted) return answer;
        // A 200 whose body broke off on the way comes out of apiFetch() as
        // `null` (#3307): the take may be booked, and nothing was read. An open
        // outcome (status 0) like the recipe's take (#3288): the dialog stays,
        // and the next tap sends the same key.
        if (!answer?.data) throw Object.assign(new Error('The take answered without a readable receipt.'), { status: 0 });
        if (mayBeReplay) {
          stepFell = markStockUnknown(item.id);
        } else {
          stepFell = applyServerQuantity(item.id, answer.data, { kind: 'take', amount: normalizePantryQuantity(answer.taken, { fallback: 0 }) });
        }
        return answer;
      } catch (err) {
        // Booked or not, nobody knows: the waiting step falls, and the next
        // one counts from what the server holds (markStockUnknown). An abort
        // by the queue's timeout is reported where the queue's error arrives.
        if (!signal.aborted && stockOutcomeOpen(err)) stepFell = markStockUnknown(item.id);
        throw err;
      }
    });
    dialog?.close({ force: true });
    const taken = normalizePantryQuantity(res.taken, { fallback: 0 });
    const what = quantityText({ quantity: taken, unit: item.unit });
    // A second message would take the undo away, or be taken away by it. With
    // the page left meanwhile the receipt does not appear; that the step fell
    // still does.
    const receipt = (text: string) => (stepFell ? `${text} ${dropped}` : text);
    if (!(taken > 0)) {
      showToast(receipt(t('pantry.takenNothing', { name: item.name })), stepFell ? 'warning' : 'default', undefined, null, { scope });
      if (stepFell) stepsHeard(item.id);
      return;
    }
    let undoFell = false;
    const { shown } = offerUndo({
      scope,
      ...(stepFell ? { duration: 10_000 } : {}),
      // Used up is what the batch says afterwards, also when exactly all of it was taken.
      message: receipt(Number(res.data?.quantity) <= 0
        ? t('pantry.takenAll', { name: item.name, quantity: what })
        : t('pantry.taken', { name: item.name, quantity: what })),
      // Behind a step's write pressed before it, and before one pressed while
      // it runs (#3307): the undo adds on the server, so it composes with both.
      undo: () => queueBooking(item.id, { kind: 'undo', amount: taken }, async (signal) => {
        try {
          const back = await api.post(`/pantry/${item.id}/take/undo`, { amount: taken }, { signal });
          if (signal.aborted) return;
          if (!back?.data) throw Object.assign(new Error('The undo answered without a readable receipt.'), { status: 0 });
          if (applyServerQuantity(item.id, back.data, { kind: 'undo', amount: taken })) {
            showToast(dropped, 'warning');
            stepsHeard(item.id);
          }
        } catch (err) {
          // Put back or not, nobody knows (the undo carries no key to ask
          // again with): the step falls, and the list asks the server.
          if (!signal.aborted && stockOutcomeOpen(err)) undoFell = markStockUnknown(item.id);
          throw err;
        }
      }).catch((err) => {
        // Given up by the queue (#3339/2): an open outcome like a lost answer.
        if (writeTimedOut(err)) undoFell = markStockUnknown(item.id);
        throw err;
      }),
      onError: (err: unknown) => failed(err, undoFell),
    });
    if (stepFell && !shown) showToast(dropped, 'warning');
    if (stepFell) stepsHeard(item.id);
  } catch (err) {
    if (submit) submit.disabled = false;
    // Given up by the queue (#3339/2): booked or not, nobody knows.
    if (writeTimedOut(err)) stepFell = markStockUnknown(item.id);
    // An answer that never came (network, 5xx, still running): the take may
    // have been booked, so a second tap keeps the key. Any other refusal
    // booked nothing, and a new tap is a new take. A 429 keeps the key but
    // books nothing either: its retry is no possible replay (#3339/12).
    if (!outcomeUnknown(err as { status?: number })) attempt.key = randomIdempotencyKey();
    else if (stockOutcomeOpen(err)) attempt.openKey = attempt.key;
    failed(err, stepFell);
    // The batch is gone (deleted elsewhere): the list shows what is there.
    if ((err as { status?: number })?.status === 404) {
      dialog?.close({ force: true });
      reloadList();
    }
  }
}
