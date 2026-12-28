/**
 * Module: copy text to the clipboard
 * Purpose: one way to copy with a confirmation, also where `navigator.clipboard`
 *          is missing (plain HTTP on a home network) or refuses.
 */

import { html } from 'lit-html';
import { askOverModal, openModal, promptModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { overlayHost } from '/utils/overlay-host.ts';
import { showToast } from '/utils/toast-show.ts';

function manualCopyModal(label: string, value: string): Promise<void> {
  const text = value.replace(/\r\n?/g, '\n');
  const rows = Math.min(Math.max(text.split('\n').length, 2), 8);
  const markup = html`
    <div class="form-field">
      <label class="sr-only" for="manual-copy-input">${label}</label>
      <textarea class="form-input" id="manual-copy-input" readonly rows="${rows}" spellcheck="false" .value=${text}></textarea>
    </div>
    <div class="modal-panel__footer modal-panel__footer--plain">
      <button type="button" class="btn btn--primary" data-action="close-modal">${t('common.close')}</button>
    </div>`;
  return new Promise((resolve) => {
    openModal({
      pointerDeadTime: true,
      dirtyGuard: false,
      title: label,
      size: 'sm',
      initialFocus: '#manual-copy-input',
      mount: (body: HTMLElement) => draw(body, markup),
      onClose: () => resolve(),
      onSave(panel: HTMLElement) {
        const field = panel.querySelector<HTMLTextAreaElement>('#manual-copy-input');
        setTimeout(() => {
          if (!field?.isConnected) return;
          field.focus();
          field.select();
        }, 50);
      },
    });
  });
}

/**
 * Copies `value` and confirms with `toastKey`. Where neither the clipboard nor
 * the selection copy works, a dialog labelled `manualLabelKey` shows the value.
 * Multi-line values use a read-only textarea so line breaks are preserved.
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
  } else if (/[\r\n]/.test(value)) {
    await askOverModal(() => manualCopyModal(t(manualLabelKey), value));
  } else {
    await askOverModal(() => promptModal(t(manualLabelKey), value));
  }
}
