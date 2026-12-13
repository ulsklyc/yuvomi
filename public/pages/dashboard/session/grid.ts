/** The grid hint and the row fill of the overview grid. */
import type { OverviewSession } from './types.ts';
import { applyRowFill, gridColumnCount, gridHoleSuggestion, rememberGridHint, renderGridHint, updateWidgetConfig, watchHeadSize, watchTileSizes } from '../tile-grid.ts';
import { fitMetricLeads } from '/utils/metric-card.js';
import { playGridShift, restoreFocusAfterRebuild } from '../rebuild.ts';
import { draw, elementsOf } from '../markup.ts';

export function installGrid(ses: OverviewSession): void {

  ses.wireRowFill = function wireRowFill() {
    ses.rowFillObserver?.disconnect();
    ses.rowFillObserver = null;
    ses.tileSizeObserver?.disconnect();
    ses.tileSizeObserver = null;
    ses.headSizeObserver?.disconnect();
    ses.headSizeObserver = null;
    const grid = ses.container.querySelector<HTMLElement>('#dashboard-widget-grid');
    if (!grid) return;
    if (!ses.isCustomizing) {
      rememberGridHint(ses.drawnTiles, ses.widgetConfig);
      ses.tileSizeObserver = watchTileSizes(grid);
      ses.headSizeObserver = watchHeadSize(ses.container.querySelector('#dashboard-shell'));
    }
    applyRowFill(grid, { editing: ses.isCustomizing });
    // Nach der Packung stehen die Breiten fest: eine Kennzahlkachel, deren Wert
    // auch auf der Stufe ihrer Reihe nicht passt, tritt eine Stufe zurueck
    // (DW-P2-7). Der ResizeObserver darin misst bei jeder Breitenaenderung neu.
    fitMetricLeads(grid);
    if (typeof ResizeObserver !== 'function') return;
    let shape = `${gridColumnCount(grid)}:${grid.childElementCount}`;
    ses.rowFillObserver = new ResizeObserver(() => {
      const next = `${gridColumnCount(grid)}:${grid.childElementCount}`;
      if (next === shape) return;
      shape = next;
      applyRowFill(grid, { editing: ses.isCustomizing });
    });
    ses.rowFillObserver.observe(grid);
  };

  /* DER LUECKENHINWEIS IN ZWEI SCHRITTEN (DW-P2-1): erst lesen, ob sich der
   * Vorschlag aendert (planGridHint - liest nur, was das Gleiten ohnehin
   * auslegen liess), dann schreiben (applyGridHint). Eine Geste schreibt ihn
   * erst nach dem naechsten Bild: ein neuer oder anderer Hinweis veraendert
   * die Hoehe ueber dem Raster, und im selben Task kostete das eine zweite
   * Auslegung der ganzen Flaeche (gemessen 4x CPU ~20 ms je Geste). Das
   * Raster gleitet dann an seine neue Oberkante (playGridShift). */
  ses.planGridHint = function planGridHint(grid) {
    const suggestion = gridHoleSuggestion(grid);
    const apply = ses.container.querySelector<HTMLElement>('.dashboard-grid-hint [data-grid-hint-apply]');
    if (!suggestion) return apply ? { suggestion: null } : null;
    if (apply?.dataset.widgetId === suggestion.id && apply.dataset.size === suggestion.size) return null;
    return { suggestion };
  };

  ses.applyGridHint = function applyGridHint(grid, plan) {
    if (!plan) return;
    const { suggestion } = plan;
    const shown = ses.container.querySelector('.dashboard-grid-hint');
    if (!suggestion) {
      shown?.remove();
      return;
    }
    const apply = shown?.querySelector<HTMLElement>('[data-grid-hint-apply]');
    if (apply) {
      // Ein anderer Vorschlag wechselt nur seine Worte im selben Knoten.
      const [next] = elementsOf(renderGridHint(suggestion));
      const text = shown!.querySelector('.dashboard-grid-hint__text');
      if (text) text.textContent = next.querySelector('.dashboard-grid-hint__text')?.textContent ?? '';
      apply.dataset.widgetId = suggestion.id;
      apply.dataset.size = suggestion.size;
      return;
    }
    // VOR dem Raster, nicht dahinter: das Loch steht oft oben, und ein Hinweis
    // unter zwanzig Kacheln waere einer, den man erst nach dem Scrollen findet.
    draw(grid, renderGridHint(suggestion), 'beforebegin');
    ses.container.querySelector('.dashboard-grid-hint [data-grid-hint-apply]')?.addEventListener('click', (event) => {
      // Der Vorschlag steht am Knopf: er wechselt mit den Gesten (oben).
      const { widgetId: id, size } = (event.currentTarget as HTMLElement & { dataset: { widgetId: string; size: string } }).dataset;
      ses.widgetConfig = updateWidgetConfig(ses.widgetConfig, id, { size });
      ses.patchCustomize();
      // Der Hinweis geht nach dem naechsten Bild; der Fokus geht schon jetzt
      // zur Groesse, die er gesetzt hat.
      const tile = `.widget-wrapper[data-widget-id="${CSS.escape(id)}"]`;
      restoreFocusAfterRebuild(ses.container, [`${tile} [data-widget-size-preset="${CSS.escape(size)}"]`, `${tile} [data-widget-hide]`]);
    });
  };

  ses.syncGridHint = function syncGridHint(grid) {
    ses.applyGridHint(grid, ses.planGridHint(grid));
  };
  ses.applyGridHintAfterPaint = function applyGridHintAfterPaint(grid, plan) {
    const token = ++ses.pendingHint;
    if (!plan) return;
    requestAnimationFrame(() => setTimeout(() => {
      if (token !== ses.pendingHint || ses.signal.aborted || !ses.isCustomizing || !grid.isConnected) return;
      const shell = ses.container.querySelector('#dashboard-shell');
      const top = grid.getBoundingClientRect().top;
      // Der Vorschlag kann inzwischen ein anderer sein (Spalten, Fenster).
      ses.applyGridHint(grid, ses.planGridHint(grid));
      if (shell) playGridShift(shell, top);
    }, 0));
  };
}
