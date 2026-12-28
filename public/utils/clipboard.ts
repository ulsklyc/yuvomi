/**
 * Module: copy text to the clipboard
 * Purpose: one way to copy with a confirmation, also where `navigator.clipboard`
 *          is missing (plain HTTP on a home network) or refuses.
 */

import { askOverModal, promptModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { overlayHost } from '/utils/overlay-host.ts';
import { showToast } from '/utils/toast-show.ts';

/**
 * Copies `value` and confirms with `toastKey`. Where neither the clipboard nor
 * the selection copy works, a dialog labelled `manualLabelKey` shows the value.
 */
export async function copyText(value: string, toastKey: string, manualLabelKey: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      showToast(t(toastKey), 'success');
      return;
    } catch { /* Try selection-based copying below. */ }
  }
  const input = document.createElement('textarea');
  input.value = value;
  input.readOnly = true;
  input.style.position = 'fixed';
  input.style.opacity = '0';
  // Inside the open dialog, otherwise the field cannot take focus (D7).
  overlayHost().appendChild(input);
  const previousFocus = document.activeElement as HTMLElement | null;
  let copied = false;
  try {
    input.focus();
    input.select();
    try { copied = Boolean(document.execCommand?.('copy')); } catch { /* Show the value below. */ }
  } finally {
    input.remove();
    previousFocus?.focus();
  }
  if (copied) {
    showToast(t(toastKey), 'success');
  } else {
    await askOverModal(() => promptModal(t(manualLabelKey), value));
  }
}
