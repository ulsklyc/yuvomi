/**
 * Module: the tap link of a task or series in the read view (#1712, lit-html)
 * Purpose: the stable link for an NFC tag or QR code, fetched on demand: most people open a
 *          task to tick it off, not to write a tag. Whoever sees the task may read it, the
 *          link opens only what that person may see anyway.
 * Dependencies: /api.js, /utils/lit-draw.ts, /utils/toast-show.ts
 */
import { html } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, imageSource } from '/utils/lit-draw.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import type { DetailTask } from './types.ts';

type TapLink = { url: string; qr: string };

/** Without https there is no `navigator.clipboard`: the marked field is left for copying by hand. */
async function copyLink(box: Element, url: string) {
  try {
    await navigator.clipboard.writeText(url);
    showToast(t('tasks.tapLinkCopied'), 'success');
  } catch {
    const field = box.querySelector<HTMLInputElement>('.detail-tap-link__url');
    field?.focus();
    field?.select();
  }
}

const linkView = (box: Element, link: TapLink) => html`
  <input type="text" readonly data-dirty-ignore class="form-input detail-tap-link__url" .value=${link.url} aria-label="${t('tasks.tapLinkLabel')}"
         @focus=${(e: Event) => (e.currentTarget as HTMLInputElement).select()}>
  <button type="button" class="btn btn--secondary" @click=${() => copyLink(box, link.url)}>${t('tasks.tapLinkCopy')}</button>
  <img class="detail-tap-link__qr" ${imageSource(link.qr)} alt="${t('tasks.tapLinkQrAlt')}" width="200" height="200">
  <p class="detail-tap-link__hint">${t('tasks.tapLinkHint')}</p>`;

export function tapLinkNode(task: Pick<DetailTask, 'id'>) {
  const load = async (e: Event) => {
    const show = e.currentTarget as HTMLButtonElement;
    show.disabled = true;
    try {
      const { data } = await api.get(`/tasks/${task.id}/tap-link?origin=${encodeURIComponent(location.origin)}`) as { data: TapLink };
      draw(box, linkView(box, data));
      box.querySelector<HTMLInputElement>('.detail-tap-link__url')?.focus();
    } catch (err) {
      show.disabled = false;
      showToast(errorSentence(err), 'danger');
    }
  };
  const [box] = elementsOf(html`<div class="detail-tap-link"><button type="button" class="btn btn--secondary detail-tap-link__show" @click=${load}>${t('tasks.tapLinkShow')}</button></div>`);
  return box;
}
