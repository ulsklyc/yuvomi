// An undo that did not arrive stays offered in a message until it has, or until it is closed on purpose. It takes the
// place of nothing that is open (on a phone it waits behind a form) and outlives the page it came from.
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { showToast } from '/utils/toast-show.ts';
import { toastSurface } from '/utils/toast-surface.ts';
import { confirmOverModal } from '/components/modal/index.ts';
import { scheduleErrorMessage, userName } from './shared.ts';

/** `rest` finishes the undo: it reads first, writes only what still needs it and throws while it has not arrived. */
export function keepOffer({ userId, dates, rest }: { userId: number; dates: string[]; rest: () => Promise<unknown> }) {
  const container = toastSurface('assertive');
  if (!container) return false;
  const toast = document.createElement('div');
  toast.className = 'toast toast--danger toast--sentence sp-retry';
  // Persistent: it steps aside for a dialog.
  toast.dataset.toastPersistent = '';
  const sorted = [...dates].sort();
  // Whose days and which: two of these messages must be told apart.
  const whose = `${userName(userId)} \u00b7 ${[...new Set([sorted[0], sorted[sorted.length - 1]])].map((date) => dateText(date)).join(' \u2013 ')}`;
  toast.insertAdjacentHTML('beforeend', `<span><strong>${esc(whose)}</strong><br>${esc(t('schedule.plans.undoFailedText'))}</span>`
    + `<button type="button" class="toast__undo" data-retry>${esc(t('common.retry'))}</button>`
    + `<button type="button" class="btn btn--icon btn--ghost" data-drop aria-label="${esc(t('common.close'))}"><i data-lucide="x" aria-hidden="true"></i></button>`);
  // Signing out or an ended session takes the shell and this message with it: say so where it can still be read.
  const lost = () => { toast.remove(); sayLost(); };
  window.addEventListener('yuvomi:session-end', lost, { once: true });
  const done = () => { window.removeEventListener('yuvomi:session-end', lost); toast.remove(); };
  let busy = false;
  const press = async (drop: boolean) => {
    if (busy) return;
    busy = true;
    try {
      if (drop) {
        if (await confirmOverModal(t('schedule.plans.undoDropTitle'), { danger: true, confirmLabel: t('schedule.plans.undoDropConfirm'), detail: `${whose}. ${t('schedule.plans.undoDropDetail')}` })) done();
        return;
      }
      await rest();
      done();
    } catch (failure) { showToast(scheduleErrorMessage(failure), 'danger'); } finally { busy = false; }
  };
  toast.querySelector('[data-retry]')!.addEventListener('click', () => void press(false));
  toast.querySelector('[data-drop]')!.addEventListener('click', () => void press(true));
  container.appendChild(toast);
  window.lucide?.createIcons({ el: toast });
  return true;
}

/** On the sign-in page: no name and no dates, the next person at this screen may be another one. */
function sayLost() {
  if (document.querySelector('.sp-lost')) return;
  const note = document.createElement('div');
  note.className = 'toast toast--danger toast--sentence sp-retry sp-lost';
  note.setAttribute('role', 'alert');
  note.insertAdjacentHTML('beforeend', `<span>${esc(t('schedule.plans.undoLost'))}</span>`
    + `<button type="button" class="btn btn--icon btn--ghost" aria-label="${esc(t('common.close'))}"><i data-lucide="x" aria-hidden="true"></i></button>`);
  // It has been read on the sign-in page: whoever signs in does not take it along.
  const gone = () => { window.removeEventListener('yuvomi:session-start', gone); note.remove(); };
  window.addEventListener('yuvomi:session-start', gone);
  note.querySelector('button')!.addEventListener('click', gone);
  document.body.appendChild(note);
  window.lucide?.createIcons({ el: note });
}
