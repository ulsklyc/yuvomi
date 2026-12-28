/**
 * Module: the answer of a confirmation (phase 4, R3)
 * Purpose: Wires both buttons; an onConfirm runs before the dialog closes and keeps it open when it fails.
 * Dependencies: utils/friendly-error.ts.
 */
import type { ConfirmOptions } from './types.ts';
import { errorSentence } from '/utils/friendly-error.ts';

// Optional onConfirm completes the action before the confirmation is dismissed.
export function wireConfirmation(panel: Element, finish: (value: boolean) => void, onConfirm: ConfirmOptions['onConfirm']): void {
  const ok = panel.querySelector<HTMLButtonElement>('#confirm-modal-ok');
  const cancel = panel.querySelector<HTMLButtonElement>('#confirm-modal-cancel');
  const error = panel.querySelector<HTMLElement>('#confirm-modal-error');
  let pending = false;
  ok?.addEventListener('click', async () => {
    if (pending) return;
    if (!onConfirm) return finish(true);
    pending = true;
    ok.disabled = true;
    if (cancel) cancel.disabled = true;
    panel.setAttribute('aria-busy', 'true');
    if (error) error.hidden = true;
    try {
      await onConfirm();
      finish(true);
    } catch (err) {
      if (error) {
        // Der Satz der App, nie der des Servers oder des Browsers (#1909).
        error.textContent = errorSentence(err);
        error.hidden = false;
      }
    } finally {
      pending = false;
      ok.disabled = false;
      if (cancel) cancel.disabled = false;
      panel.removeAttribute('aria-busy');
    }
  });
  cancel?.addEventListener('click', () => { if (!pending) finish(false); });
}
