/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { ingredientMatchKey } from '/shared/ingredient-match-key.ts';
import { openModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { mayImportMealPlan, announceTransfer, nothingTransferredMessage, transferMessage } from '/utils/kitchen-transfer.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { showToast } from '/utils/toast-show.ts';
import { shopHooks, state } from '../state.ts';
import { renderTabs } from '../views/tabs.ts';
import { renderListContent } from '../views/list.ts';
import { loadLists, loadItems } from '../data.ts';
import { reportError } from '../errors.ts';

type PreviewItem = { name: string; quantity: string | null; outcome: 'added' | 'updated' | 'skipped'; usual?: boolean };

export function openMealPlanImport(container: HTMLElement) {
  if (!state.activeListId) return;
  // Zweite Linie hinter dem Menue (Regel 2 in utils/module-access.ts).
  if (!mayImportMealPlan(state.activeListId!)) return;
  const today = todayKey();
  const defaultTo = addLocalDays(today, 6);

  const view = html`
      <form id="shopping-import-meals-form" class="shopping-import-meals-form" novalidate autocomplete="off">
        <div class="form-group">
          <label class="form-label" for="shopping-import-from">${t('calendar.fromLabel')}</label>
          <yuvomi-datepicker type="date" id="shopping-import-from" value="${today}"></yuvomi-datepicker>
        </div>
        <div class="form-group">
          <label class="form-label" for="shopping-import-to">${t('calendar.toLabel')}</label>
          <yuvomi-datepicker type="date" id="shopping-import-to" value="${defaultTo}"></yuvomi-datepicker>
        </div>
        <p class="form-hint" id="shopping-import-preview" role="status" aria-live="polite"></p>
        <div id="shopping-import-items"></div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="shopping-import-cancel">${t('common.cancel')}</button>
          <!-- IMMER BEDIENBAR (R24, Dialogregel „primary-disabled"): bis R24 startete
               der Knopf gesperrt und wartete auf die Vorschau (Critique 2026-07-30,
               P2). Die Vorschau darueber sagt schon, was passiert; steht im Zeitraum
               nichts, sagt das Absenden es an derselben Zeile, statt dass ein
               grauer Knopf schweigt. -->
          <button type="submit" class="btn btn--primary" id="shopping-import-submit">${t('common.apply')}</button>
        </div>
      </form>`;

  openModal({
    title: t('shopping.importMealsTitle'),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, view),
    onSave: (panel) => {
      const form = panel.querySelector('#shopping-import-meals-form');
      const cancelBtn = panel.querySelector('#shopping-import-cancel');
      cancelBtn?.addEventListener('click', () => closeModal());

      // Vorschau vor dem Import (Audit A1-22): dieselbe Route rechnet mit
      // preview:true nur, statt zu schreiben - der Dialog sagt, was passiert.
      const previewEl = panel.querySelector('#shopping-import-preview');
      // Je Name, nicht je Zeile, und mit dem Schluessel, nach dem der Server
      // weglaesst: was hier abgewaehlt oder fuer uebliche Zutaten wieder
      // aktiviert ist, bleibt es auch, wenn der Zeitraum sich aendert (#3792).
      const leftOut = new Map<string, string>();
      const included = new Map<string, string>();
      let previewRun = 0;
      let listDrawn = false;
      let noneChosen = false;
      function drawItems(items: PreviewItem[]) {
        // Was schon auf der Liste steht und sich nicht aendert, ist keine Wahl.
        const choices = items.filter((item) => item.outcome !== 'skipped');
        if (!choices.length && !listDrawn) return;
        listDrawn = true;
        draw(panel.querySelector('#shopping-import-items')!, choices.length ? html`
          <p class="form-hint" id="shopping-import-items-hint">${t('shopping.importMealsChoose')}</p>
          <ul class="shopping-import-items" aria-labelledby="shopping-import-items-hint">${choices.map((item) => {
            const key = ingredientMatchKey(item.name);
            const checked = item.usual ? included.has(key) : !leftOut.has(key);
            return html`
            <li><label class="shopping-import-row">
              <input type="checkbox" .checked=${live(checked)} @change=${(event: Event) => {
                const on = (event.currentTarget as HTMLInputElement).checked;
                // One answer per name: another member may have marked it since the last preview.
                leftOut.delete(key);
                included.delete(key);
                if (item.usual && on) included.set(key, item.name);
                if (!item.usual && !on) leftOut.set(key, item.name);
                return updatePreview();
              }}>
              <span class="shopping-import-items__name">${item.name}${item.usual ? html` <span class="shopping-import-items__usual">${t('shopping.usuallyAtHome')}</span>` : nothing}</span>
              ${item.quantity ? html`<span class="shopping-import-items__quantity">${item.quantity}</span>` : nothing}
            </label></li>`;
          })}</ul>` : nothing);
      }
      const selection = () => ({
        ...(leftOut.size ? { exclude: [...leftOut.values()] } : {}),
        ...(included.size ? { include: [...included.values()] } : {}),
      });
      async function updatePreview() {
        const from = panel.querySelector('#shopping-import-from')?.value || '';
        const to = panel.querySelector('#shopping-import-to')?.value || '';
        if (!from || !to || !previewEl) return;
        // Die Rechte koennen sich aendern, waehrend der Dialog offen steht; die
        // Vorschau verlangt serverseitig dieselben zwei wie der Import (#1290).
        if (!mayImportMealPlan(state.activeListId!)) return;
        // Die letzte Frage gilt, nicht die letzte Antwort.
        previewRun += 1;
        const run = previewRun;
        try {
          const data = await api.post(`/shopping/${state.activeListId}/import-meal-plan`, { from, to, preview: true, ...selection() });
          if (run !== previewRun) return;
          const items: PreviewItem[] = data.data?.items ?? [];
          drawItems(items);
          const transferred = Number(data.data?.transferred) || 0;
          const added = Number(data.data?.added) || 0;
          const updated = Number(data.data?.updated) || 0;
          const skipped = Number(data.data?.skipped) || 0;
          const usual = Number(data.data?.usual_skipped) || 0;
          const meals = Number(data.data?.meals) || 0;
          // Zwei Zahlachsen, eine Pluralmechanik: t() dekliniert nur über
          // `count`. Die Mahlzeiten-Angabe kommt deshalb als eigener, selbst
          // pluralisierter Teilstring herein (Audit A2-21: "aus 1 Mahlzeiten").
          //
          // Gezaehlt wird, was NEU auf die Liste kommt (R23, D2) - vorher die
          // Zahl der Quellzutaten, die zusammengefasste und schon vorhandene
          // mitzaehlte. Was schon darauf steht, sagt ein zweiter Satz.
          const parts = [];
          if (added) {
            parts.push(t('shopping.importMealsPreview', {
              count: added,
              mealsText: t('shopping.importMealsPreviewMeals', { count: meals }),
            }));
          }
          if (updated) parts.push(t('shopping.importMealsPreviewUpdated', { number: updated }));
          if (skipped) parts.push(t(added || updated ? 'shopping.importMealsPreviewSkipped' : 'kitchen.transferAllPresent', { count: skipped }));
          noneChosen = !added && !updated && items.some((item) => item.outcome !== 'skipped');
          if (noneChosen) previewEl.textContent = t('shopping.importMealsNoneChosen');
          else if (transferred) previewEl.textContent = parts.join(' ');
          else previewEl.textContent = usual ? nothingTransferredMessage({ usual }) : t('shopping.importMealsEmpty');
        } catch (err) {
          if (run !== previewRun) return;
          noneChosen = false;
          // Ein Zeitraum mit mehr Zutaten, als ein Rueckgaengig fasst (#2810,
          // Folge 5b): die Vorschau sagt es, bevor der Import es ablehnt.
          previewEl.textContent = /** @type {any} */ ((err as any))?.data?.reason === 'kitchen_transfer_too_large' ? errorSentence(err) : '';
        }
      }
      updatePreview();
      panel.querySelector('#shopping-import-from')?.addEventListener('change', updatePreview);
      panel.querySelector('#shopping-import-to')?.addEventListener('change', updatePreview);
      form?.addEventListener('submit', async (e: Event) => {
        e.preventDefault();
        const from = panel.querySelector('#shopping-import-from')?.value || '';
        const to = panel.querySelector('#shopping-import-to')?.value || '';
        if (!from || !to) return;
        if (!mayImportMealPlan(state.activeListId!)) return;
        // Die Zeile darueber sagt es schon.
        if (noneChosen) return;
        const modalContext = captureModalContext();
        try {
          const listId = state.activeListId;
          const data = await api.post(`/shopping/${listId}/import-meal-plan`, { from, to, ...selection() });
          const usual = Number(data.data?.usual_skipped) || 0;
          const skipped = Number(data.data?.skipped) || 0;
          if (!data.data?.transferred) {
            // Die Antwort steht dort, wo die Vorschau sie schon sagte.
            if (previewEl) previewEl.textContent = usual ? nothingTransferredMessage({ usual }) : t('shopping.importMealsEmpty');
            return;
          }
          if (!data.data.added && !data.data.updated) {
            closeModal({ force: true, context: modalContext });
            showToast(nothingTransferredMessage({ skipped, usual }), 'info');
            return;
          }
          await reloadAfterSave(() => Promise.all([loadLists(), loadItems(state.activeListId)]));
          renderTabs(container);
          renderListContent(container);
          shopHooks.wireListContentEvents!(container);
          // force: siehe openItemDetails - ein geänderter Zeitraum ist nach dem
          // Import nichts, was noch zu verwerfen wäre.
          closeModal({ force: true, context: modalContext });
          // Derselbe Satz und dasselbe Rueckgaengig wie an Karte und Rezept
          // (R23, D2). Bis dahin stand hier ein Toast ohne Ruecknahme, der die
          // Quellzutaten zaehlte und den Listennamen als leeren Platzhalter
          // trug ("3 Zutaten auf  übernommen.").
          const listName = state.lists.find((l) => l.id === listId)?.name ?? '';
          announceTransfer({
            message: transferMessage('meals.transferSuccess', {
              added: Number(data.data.added) || 0, updated: Number(data.data.updated) || 0, skipped, usual, list: listName,
            }),
            addedIds: data.data.added_ids ?? [],
            ingredientIds: data.data.ingredient_ids ?? [],
            updatedItems: data.data.updated_items ?? [],
            reopenedItems: data.data.reopened_items ?? [],
            onUndone: async () => {
              if (state.activeListId !== listId) return;
              await Promise.all([loadLists(), loadItems(listId)]);
              renderTabs(container);
              renderListContent(container);
              shopHooks.wireListContentEvents!(container);
            },
          });
        } catch (err) {
          reportError(err, container);
        }
      });
    },
  });
}
