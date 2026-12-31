/**
 * The quiet refresh behind a list drawn from the last visit.
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { renderKeepingFocus } from '/components/dialog-focus.ts';
import { loadErrorSentence } from '/utils/friendly-error.ts';
import { draw } from '/utils/lit-draw.ts';
import { invalidateResource } from '/utils/resource-store.ts';
import { state } from './state.ts';
import { contactById } from './common.ts';
import { applyContacts, fetchContacts } from './data.ts';
import { renderCategoryFilters } from './views/filters.ts';
import { renderList } from './views/list.ts';
import { updateSelectUI } from './select-mode.ts';

export async function refreshContacts(container: HTMLElement, signal?: AbortSignal): Promise<void> {
  const left = () => signal?.aborted || state._container !== container;
  const openId = () => new URLSearchParams(location.search).get('open');
  try {
    const answers = await fetchContacts();
    if (left()) return;
    const shownDetail = JSON.stringify(contactById(openId()));
    if (!applyContacts(answers)) return;
    redraw(left, shownDetail !== JSON.stringify(contactById(openId())));
  } catch (err) {
    if (left()) return;
    // No longer allowed, signed out, or another account: the last state goes.
    const status = (err as { status?: number }).status;
    const gone = status === 401 || status === 403 || (err as Error).name === 'AbortError';
    if (gone) dropShownContacts();
    const said = gone ? loadErrorSentence(err) : undefined;
    showNotice(said ?? t('contacts.refreshFailed'), () => {
      container.querySelector('.contacts-notice')?.remove();
      void refreshContacts(container, signal);
    });
  }
}

/** Draws the refreshed list; an open row menu is left alone until it closes. */
function redraw(left: () => boolean | undefined, repaintDetail: boolean): void {
  if (left()) return;
  const trigger = state._container!.querySelector('#contacts-rows [popovertarget][aria-expanded="true"]');
  const menu = trigger && state._container!.querySelector(`#${trigger.getAttribute('popovertarget')}`);
  if (menu) {
    menu.addEventListener('toggle', () => setTimeout(() => redraw(left, repaintDetail)), { once: true });
    return;
  }
  for (const id of state.selected) {
    if (!state.contacts.some((c) => c.id === id)) state.selected.delete(id);
  }
  renderKeepingFocus(() => {
    renderList();
    if (repaintDetail) state._md?.refresh({ repaint: true });
  });
  updateSelectUI();
}

function dropShownContacts(): void {
  invalidateResource('/contacts');
  state.contacts = [];
  state.categories = [];
  state.activeCategory = null;
  state.selected.clear();
  renderCategoryFilters();
  state._container!.querySelector('#contacts-rows')?.replaceChildren();
  state._md?.refresh();
}

/** Above list and detail, outside both scroll ports: the old state is not passed off as current. */
function showNotice(message: string, retry: () => void): void {
  const split = state._container!.querySelector<HTMLElement>('.contacts-split');
  if (!split) return;
  state._container!.querySelector('.contacts-notice')?.remove();
  draw(split, html`
    <div class="page-notice contacts-notice" role="alert">
      <span>${message}</span>
      <button type="button" class="btn btn--secondary btn--sm">${t('common.retry')}</button>
    </div>`, 'beforebegin');
  state._container!.querySelector('.contacts-notice button')?.addEventListener('click', retry);
}
