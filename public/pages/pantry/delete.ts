/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { collapseOut, expandIn } from '/utils/collapse.ts';
import { pantryMod, pantryHooks, state, pendingDeletes, pendingProductDeletes } from './state.ts';
import { readOnly } from './common.ts';
import { loadPantry } from './data.ts';
import { renderFilters } from './views/filters.ts';
import { hasFilter, productKeyOf, shownBatches } from './products.ts';
import { refreshProductTotals } from './views/product.ts';
import type { PantryItem, PantryProduct } from './types.ts';

export async function removeItem(item: PantryItem): Promise<void> {
  // VOR dem Ausklappen: sonst verschwaende die Zeile, das DELETE endete im
  // 403, und sie kaeme mit Fehlermeldung zurueck.
  if (readOnly() || pendingDeletes.has(item.id)) return;
  // Die Buehne (`li.swipe-row`), nicht nur die Zeile darin: sonst bliebe ein
  // leeres Listenelement samt Trennlinie stehen.
  const inner = pantryMod._container?.querySelector<HTMLElement>(`.pantry-row[data-id="${item.id}"]`);
  const rowEl_ = inner?.closest<HTMLElement>('.swipe-row') ?? inner;
  // Die Zeile klappt aus, die Nachbarn ruecken nach (vorher `display: none`:
  // sie war weg, der Rest sprang). `display: none` folgt erst DANACH und bleibt
  // das Netz fuer alles, was nicht animiert (reduzierte Bewegung, kein
  // `animate`): der Zustand "weg" haengt an keiner Animation.
  let restored = false;
  pendingDeletes.add(item.id);
  refreshProductTotals(item, { speak: false });
  const collapsed = rowEl_ ? collapseOut(rowEl_) : Promise.resolve();
  collapsed.then(() => {
    if (restored || !pendingDeletes.has(item.id)) return;
    if (rowEl_) rowEl_.style.display = 'none';
    renderFilters();
    if (hasFilter() || state.query || !shownBatches().some((batch) => productKeyOf(batch) === productKeyOf(item))) {
      pantryHooks.renderList!();
    }
  });

  scheduleUndoableDelete({
    message: t('pantry.deleted'),
    commit: async ({ keepalive }: { keepalive: boolean }) => {
      await api.delete(`/pantry/${item.id}`, { keepalive });
      if (keepalive) return;
      state.items = state.items.filter((i) => i.id !== item.id);
      pendingDeletes.delete(item.id);
      renderFilters();
      pantryHooks.renderList!();
    },
    restore: (err?: Error) => {
      restored = true;
      pendingDeletes.delete(item.id);
      refreshProductTotals(item, { speak: false });
      if (rowEl_?.isConnected) {
        rowEl_.style.display = '';
        // collapseOut haelt die Hoehe 0 (fill: forwards) - verwerfen, dann aufziehen.
        rowEl_.getAnimations?.().forEach((anim) => anim.cancel());
        rowEl_.style.overflow = '';
        expandIn(rowEl_);
      } else {
        pantryHooks.renderList!();
      }
      renderFilters();
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}

/**
 * Deletes a product without batches (#1448, brought forward from step 5), with
 * the undo window of a batch: the row folds away at once, undo brings it back,
 * and only the commit calls the server. The server refuses a product that has
 * batches again (409, `pantry_product_has_batches`, say someone booked one in
 * meanwhile): then the row comes back, the toast says why, and the page reloads
 * to show the new batch.
 */
export function removeProduct(product: PantryProduct): void {
  if (readOnly() || pendingProductDeletes.has(product.id)) return;
  const stage = pantryMod._container?.querySelector<HTMLElement>(`.pantry-product[data-product-key="p${product.id}"]`);
  let restored = false;
  pendingProductDeletes.add(product.id);
  const collapsed = stage ? collapseOut(stage) : Promise.resolve();
  collapsed.then(() => {
    if (restored || !pendingProductDeletes.has(product.id)) return;
    if (stage) stage.style.display = 'none';
    renderFilters();
    pantryHooks.renderList!();
  });

  // The product takes the household's recipe links with it (#1448, part 4:
  // ON DELETE CASCADE on pantry_product_matches): the toast names them, so the
  // undo is offered for what really goes, not only for the empty row.
  const links = Number(product.match_count) || 0;
  scheduleUndoableDelete({
    message: links > 0
      ? t('pantry.productDeletedWithLinks', { name: product.name, count: links })
      : t('pantry.deleted'),
    commit: async ({ keepalive }: { keepalive: boolean }) => {
      await api.delete(`/pantry/products/${product.id}`, { keepalive });
      if (keepalive) return;
      state.products = state.products.filter((p) => p.id !== product.id);
      pendingProductDeletes.delete(product.id);
      renderFilters();
      pantryHooks.renderList!();
    },
    restore: (err?: Error) => {
      restored = true;
      pendingProductDeletes.delete(product.id);
      if (stage?.isConnected) {
        stage.style.display = '';
        stage.getAnimations?.().forEach((anim) => anim.cancel());
        stage.style.overflow = '';
        expandIn(stage);
      } else {
        // Redrawn in the window (search, chip): the row is drawn anew.
        pantryHooks.renderList!();
      }
      renderFilters();
      if (!err) return;
      // The sentence of the app, not the server's (#1909, CASE_MESSAGES).
      showToast(errorSentence(err, 'common.unknownError'), 'danger');
      if ((err as Error & { data?: { reason?: string } }).data?.reason === 'pantry_product_has_batches') {
        loadPantry().then(() => { renderFilters(); pantryHooks.renderList!(); }).catch(() => {});
      }
    },
  });
}
