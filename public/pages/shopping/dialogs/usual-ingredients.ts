/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { openModal, closeModal } from '/components/modal/index.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import { readOnly } from '../access.ts';
import { reportError } from '../errors.ts';

type UsualIngredient = {
  id: number;
  ingredient_key: string;
  name: string;
};

/**
 * Manage household-wide ingredient names marked as usually at home (#3792).
 * Kept as a dedicated small dialog rather than category-manager because these
 * entries are an unordered set of names without rename or reorder actions.
 */
export function openUsualIngredientsManager(container: HTMLElement) {
  if (readOnly()) return;

  let entries: UsualIngredient[] = [];
  // Until the list is there nothing is said about it: "none marked yet" would be wrong after a failed load.
  let loaded = false;
  let busy = false;

  const view = html`
    <div class="shopping-usual">
      <p class="form-hint">${t('shopping.usualIngredientsHint')}</p>
      <form id="shopping-usual-form" class="shopping-usual-form" novalidate autocomplete="off">
        <input
          type="text"
          id="shopping-usual-input"
          class="form-input"
          maxlength="100"
          aria-label="${t('shopping.usualIngredientsTitle')}"
          placeholder="${t('shopping.usualIngredientsPlaceholder')}"
        >
        <button type="submit" class="btn btn--secondary" id="shopping-usual-add">${t('common.add')}</button>
      </form>
      <div id="shopping-usual-list" role="region" aria-live="polite" aria-label="${t('shopping.usualIngredientsTitle')}"></div>
      <div class="modal-panel__footer modal-panel__footer--plain">
        <button type="button" class="btn btn--secondary" id="shopping-usual-close">${t('common.close')}</button>
      </div>
    </div>`;

  openModal({
    title: t('shopping.usualIngredientsTitle'),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, view),
    onSave: (panel, lifecycle) => {
      const signal = lifecycle?.signal;
      const form = panel.querySelector('#shopping-usual-form') as HTMLFormElement | null;
      const input = panel.querySelector('#shopping-usual-input') as HTMLInputElement | null;
      const addBtn = panel.querySelector('#shopping-usual-add') as HTMLButtonElement | null;
      const listEl = panel.querySelector('#shopping-usual-list') as HTMLElement | null;
      const closeBtn = panel.querySelector('#shopping-usual-close') as HTMLButtonElement | null;

      closeBtn?.addEventListener('click', () => closeModal());

      const sortEntries = () => {
        entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id);
      };

      const renderList = () => {
        if (!listEl || signal?.aborted) return;
        if (!loaded) {
          draw(listEl, nothing);
          return;
        }
        if (!entries.length) {
          draw(listEl, html`<p class="form-hint shopping-usual__empty">${t('shopping.usualIngredientsEmpty')}</p>`);
          return;
        }
        draw(listEl, html`
          <ul class="shopping-usual-list">
            ${entries.map((entry) => html`
              <li class="shopping-usual-row">
                <span class="shopping-usual-row__name">${entry.name}</span>
                <button
                  type="button"
                  class="btn btn--icon row-action"
                  data-remove-usual="${entry.id}"
                  aria-label="${t('shopping.usualIngredientsRemoveNamed', { name: entry.name })}"
                >
                  <i data-lucide="x" class="icon-md" aria-hidden="true"></i>
                </button>
              </li>
            `)}
          </ul>
        `);
      };

      // Only the last question counts: a slow first answer does not know a name added since.
      let loadRun = 0;
      const load = async () => {
        loadRun += 1;
        const run = loadRun;
        const res = await api.get('/shopping/usual-ingredients');
        if (signal?.aborted || run !== loadRun) return;
        entries = Array.isArray(res?.data) ? res.data : [];
        sortEntries();
        loaded = true;
        renderList();
      };

      form?.addEventListener('submit', async (event: Event) => {
        event.preventDefault();
        if (!input || busy || signal?.aborted) return;
        const name = input.value.trim();
        if (!ingredientMatchKey(name)) return;
        busy = true;
        if (addBtn) addBtn.disabled = true;
        try {
          const res = await api.post('/shopping/usual-ingredients', { name });
          if (signal?.aborted) return;
          const row: UsualIngredient | undefined = res?.data;
          input.value = '';
          // The list did not load, or its answer is still on the way without this name.
          if (!loaded) await reloadAfterSave(load);
          if (signal?.aborted) return;
          if (loaded && row && !entries.some((e) => e.id === row.id)) {
            entries.push(row);
            sortEntries();
          }
          renderList();
          input.focus();
        } catch (err) {
          if (!signal?.aborted) reportError(err, container);
        } finally {
          busy = false;
          if (addBtn && !signal?.aborted) addBtn.disabled = false;
        }
      });

      /** The row is gone: on to the next remove button; the text field only when no name is left. */
      const removed = (id: number) => {
        const at = entries.findIndex((e) => e.id === id);
        entries = entries.filter((e) => e.id !== id);
        // Whoever is typing the next name by the time the answer comes stays there.
        const typing = document.activeElement === input;
        renderList();
        if (typing) return;
        const next = entries[Math.min(at, entries.length - 1)];
        const button = next && listEl?.querySelector<HTMLButtonElement>(`[data-remove-usual="${next.id}"]`);
        (button || input)?.focus();
      };

      listEl?.addEventListener('click', async (event: Event) => {
        const btn = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-remove-usual]');
        if (!btn || signal?.aborted) return;
        const id = Number(btn.dataset.removeUsual);
        if (!id) return;
        btn.disabled = true;
        try {
          await api.delete(`/shopping/usual-ingredients/${id}`);
          if (signal?.aborted) return;
          removed(id);
        } catch (err) {
          if (signal?.aborted) return;
          if (isAlreadyDeleted(err, 'shopping_usual_ingredient_not_found')) {
            removed(id);
            return;
          }
          btn.disabled = false;
          reportError(err, container);
        }
      });

      load().catch((err) => { if (!signal?.aborted && !loaded) showToast(errorSentence(err, 'common.errorGeneric'), 'danger'); });
    },
  });
}
