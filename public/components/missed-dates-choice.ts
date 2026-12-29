/**
 * The question about missed dates: continue with the next date, or book the
 * missed ones. Asked by the recurring split expenses (#1647, #1748) and by a
 * subscription that is to renew automatically (#1233), so the same decision
 * looks the same.
 */

import { openModal, closeModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';

/** 'skip' and 'book' are the server's words (`missed`); null when cancelled. */
export type MissedAnswer = 'skip' | 'book' | null;

/**
 * A sentence, "start from the next date" as the main button (nothing is booked
 * for the past), "book from the old date", and Cancel. Without `skipLabel` there is no next
 * date to start from, and booking is the only choice besides Cancel. Escape, X, the overlay and
 * Cancel answer null.
 */
export function missedDatesChoice({ title, detail, skipLabel, bookLabel }: { title: string, detail: string, skipLabel: string | null, bookLabel: string }): Promise<MissedAnswer> {
  // The classes and ids are those of the first caller (split-expenses.css).
  const choices = skipLabel
    ? html`<button type="button" class="btn btn--primary" data-resume="skip">${skipLabel}</button>
        <button type="button" class="btn btn--secondary" data-resume="book">${bookLabel}</button>`
    : html`<button type="button" class="btn btn--primary" data-resume="book">${bookLabel}</button>`;
  const markup = html`
    <p class="modal-confirm__detail" id="split-resume-detail">${detail}</p>
    <div class="modal-actions modal-actions--stack">
      <div class="modal-actions modal-actions--stack split-resume-choices" role="group" aria-labelledby="split-resume-detail">
        ${choices}
      </div>
      <button type="button" class="btn btn--secondary" id="split-resume-cancel">${t('common.cancel')}</button>
    </div>`;
  return new Promise((resolve) => {
    let resolved = false;
    const finish = (value: MissedAnswer) => {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    };
    openModal({
      pointerDeadTime: true,
      title,
      size: 'sm',
      mount: (body: HTMLElement) => draw(body, markup),
      onClose: () => finish(null),
      onSave(panel: HTMLElement) {
        for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-resume]')) {
          button.addEventListener('click', () => finish(button.dataset.resume as MissedAnswer));
        }
        panel.querySelector('#split-resume-cancel')?.addEventListener('click', () => finish(null));
      },
    });
  });
}
