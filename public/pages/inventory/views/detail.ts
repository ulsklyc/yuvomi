/**
 * The read view of an item (sheet or detail column).
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { openDetailView, closeDetailView } from '/components/detail-view/index.ts';
import { draw } from '/utils/lit-draw.ts';
import { state } from '../state.ts';
import { mayChangeItem } from '../common.ts';
import { loadItems } from '../data.ts';
import { renderList, updateAttentionBadge, removeItem } from './list.ts';
import { renderItemDetail } from './detail-rows.ts';
import { openCompletionSheet } from '../dialogs/completion.ts';
import { buildItemForm, openItemModal } from '../dialogs/item-form.ts';
import type { DetailOptions, InventoryItem, ItemHistory, TrackedDate } from '../types.ts';

/**
 * Antippen zeigt den Gegenstand, bevor es ihn bearbeiten laesst - gleiches
 * Muster wie public/pages/contacts.js#openContactDetail. Kein Anker, damit
 * die Ansicht immer als Sheet erscheint statt als Desktop-Popover: das ist,
 * was "Bearbeiten" das Formular INLINE mounten laesst (Design-Doc §3),
 * anstatt einen zweiten Weg fuer den Popover-Fall zu brauchen.
 *
 * Die Liste liefert bereits das volle Item (Anhaenge, Buchungen, Fristen) -
 * kein Einzelabruf noetig, anders als bei Kontakten. Die Verlaufs-Ansicht ist
 * ein eigener Endpunkt (server/routes/inventory/service-log.js#loadHistory,
 * reine Aggregation, kein Teil des Item-Datensatzes) und wird deshalb separat
 * nachgeladen, bevor die Ansicht aufgeht.
 */
export async function openItemDetail(item: InventoryItem, { pane = null, signal = null }: DetailOptions = {}) {
  let history: ItemHistory | null = null;
  let historyLoadFailed = false;
  try {
    const res = await api.get(`/inventory/items/${item.id}/history`);
    history = res.data;
  } catch (err) {
    console.error('[Inventory] Verlauf konnte nicht geladen werden:', err);
    historyLoadFailed = true;
  }
  // In der Detailspalte kann waehrend des Ladens schon eine andere Zeile
  // gewaehlt sein - dann gehoert die Spalte ihr, nicht diesem Gegenstand.
  if (signal?.aborted) return;

  const ro = !mayChangeItem(item);
  const onDoneTrackedDate = ro ? null : async (trackedDate: TrackedDate) => {
    if (pane) {
      // In der Spalte liegt kein Overlay offen: die Abschluss-Karte geht direkt
      // auf, und ein closeDetailView() schloesse hier ein fremdes Modal. Nach
      // dem Abschluss zeichnet der Baustein die Spalte neu (repaint).
      const completed = await openCompletionSheet(item, trackedDate);
      if (completed) {
        await loadItems();
        renderList({ repaint: true });
        updateAttentionBadge();
      }
      return;
    }
    // Die Detailansicht MUSS zu sein, BEVOR die Abschluss-Karte aufgeht: beide
    // sind openModal()-Overlays, und ein zweiter Overlay ueber einem noch
    // offenen zwingt dessen erzwungenes Schliessen (modal.js#openModal) - das
    // reisst die Verlaufs-/Zurueck-Verwaltung der Detailansicht
    // (overlay-history.js) mit, und die gerade erst geoeffnete Karte faellt
    // im selben Zug wieder zu.
    await closeDetailView({ force: true });
    const completed = await openCompletionSheet(item, trackedDate);
    if (completed) {
      await loadItems();
      renderList({ repaint: true });
      updateAttentionBadge();
    }
    // Ein voller Neu-Öffnen ist einfacher und robuster als ein In-Place-Update
    // der Detailansicht - openDetailView bietet dafür keine Aktualisierungs-API,
    // und das Item hat sich bei einem Abschluss an mehreren Stellen zugleich
    // geändert (Frist, Erinnerung, ggf. Kilometerstand, Verlauf). Ohne
    // Abschluss (abgebrochen) geht dieselbe, unveränderte Ansicht wieder auf.
    const refreshed = (completed && state.items.find((i) => i.id === item.id)) || item;
    // Bewusst nicht awaited: openItemDetail() laedt selbst erst die Historie
    // nach, bevor es die Ansicht oeffnet, und ohne diesen await haengt sich
    // ein erneutes "Erledigt" in der neu geoeffneten Ansicht nicht mehr eine
    // Ebene tiefer in eine wachsende Kette wartender Aufrufe (Review #1257).
    // refocusAfterRender() braucht dieses Warten ohnehin nicht - siehe deren
    // eigener Kommentar in modal.js.
    openItemDetail(refreshed);
    refocusAfterRender();
  };

  openDetailView({
    title: item.name,
    key: `inventory:${item.id}`,
    size: 'md',
    // Schmal Label und Wert in einer Zeile (R19, Critique 2026-10-16): 57px je
    // Feld fuer "Kaufdatum / 12.03.2024" schoben die Garantie unter den Falz.
    rowLayout: 'inline',
    pane: pane ?? undefined,
    sections: renderItemDetail(item, history, onDoneTrackedDate, historyLoadFailed),
    // OHNE SCHREIBRECHT WEDER „LOESCHEN" NOCH „BEARBEITEN": `openDetailView`
    // baut beide nur, wenn der Schluessel steht (detail-view.ts) - weglassen
    // ist die ganze Antwort, die Leseansicht bleibt vollstaendig.
    actions: ro ? [] : [{
      id: 'inventory-detail-delete',
      label: t('common.delete'),
      variant: 'danger-outline',
      icon: 'trash-2',
      align: 'start',
      onClick: async ({ close }: { close: (opts?: { force?: boolean }) => Promise<unknown> }) => {
        await close({ force: true });
        await removeItem(item);
        refocusAfterRender();
      },
    }],
    edit: ro ? undefined : {
      label: t('common.edit'),
      title: t('inventory.editItem'),
      // Bearbeiten steht als Hauptaktion unten (detail-view.ts,
      // withPrimaryEdit); Loeschen bleibt zurueckgenommen am Anfang und fragt
      // weiter nach (removeItem), wie im Kalender (#1460, #1463).
      mount: (panel: HTMLElement, editPane: HTMLElement) => {
        const form = buildItemForm({ mode: 'edit', item });
        draw(editPane, form.view, 'beforeend');
        form.wire(panel);
      },
      // Aus der Detailspalte: das regulaere Formular-Modal (detail-view.ts,
      // openInPane) - dasselbe Formular, das „Neu" oeffnet.
      standalone: () => openItemModal('edit', item),
    },
  });
}
