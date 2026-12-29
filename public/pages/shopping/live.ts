/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { startLiveFeed } from '/utils/live-feed.ts';
import { createPageController } from '/utils/page-lifecycle.ts';
import { shopState, state } from './state.ts';
import { clearItems } from './sync.ts';
import { renderTabs } from './views/tabs.ts';
import { updateCheckedActions } from './bulk.ts';
import { renderListContent } from './views/list.ts';
import { placeOrHold, refreshItemMeta, updateItemRow, updateItemsList } from './views/placement.ts';
import { renderShoppingSummary } from './views/summary.ts';
import { loadLists, loadItems, loadStores, switchList } from './data.ts';
import type { ShoppingItem } from './types.ts';

// --------------------------------------------------------
// Live-Aktualisierung
// --------------------------------------------------------

/**
 * Takt der Laufnummern-Abfrage (GET /shopping/versions), solange der Tab
 * sichtbar ist. Zehn Sekunden sind der Tausch zwischen "es hat sich
 * aktualisiert" neben jemandem im Laden und einem Server, der von jedem
 * offenen Zettel eine kleine Anfrage je Takt bekommt - und einem Haushalt
 * hinter EINER Adresse, der sich den Limiter (300/min) teilt.
 */
const LIVE_POLL_MS = 10_000;

/**
 * Die Quittung eines eigenen Schreibvorgangs an den Feed reichen.
 *
 * Die Artikel-Routen antworten mit `list_change: { list_id, before, after }`.
 * Ist `before` der Stand, den der Feed zuletzt gesehen hat, ist alles bis
 * `after` das eigene Werk, und die naechste Abfrage laedt die Liste nicht
 * umsonst nach - das waeren sonst zwei Anfragen je Tab und Haken, auch fuer
 * den Tab, der den Haken gesetzt hat.
 *
 * Not for a write that moved the estimate of another row (`estimates_moved`,
 * #3280): the page does not have that value, so it polls and reloads.
 */
export function acknowledgeOwnChange(response: any) {
  const change = response?.list_change;
  const feed = shopState._liveFeed;
  // Twice: a poll already under way may have been answered before the write.
  if (change?.estimates_moved) feed?.poll().then(() => feed.poll());
  else feed?.acknowledge(change);
}

/**
 * Was ein frischer Stand an der Zeilen-Ansicht aendert.
 *
 * Zwei Faelle, und sie sind mit Absicht verschieden gross. Hat sich nur der
 * Abgehakt-Zustand bewegt - der haeufige Fall, zwei Leute im selben Laden -,
 * wird die Zeile umgefaerbt und als Knoten umgestellt, wie beim eigenen
 * Antippen: kein Neuaufbau, keine Einblend-Animation, die Scroll-Position
 * bleibt (#276). Abgehaktes zieht in den Abschnitt am Listenende (#1816) -
 * sofort, solange hier niemand tippt, sonst mit der laufenden Pause
 * (`placeOrHold`), nicht unter dem Finger weg. Ist ein Artikel dazugekommen, verschwunden,
 * umbenannt oder umsortiert, wird die Liste neu gebaut; das ist der Fall, den
 * die Animation meint. Umsortiert heisst: sein `sort_order` hat sich bewegt -
 * die Reihenfolge der ANTWORT allein nicht, denn die aendert sich schon mit
 * einem Haken (Abgehaktes sortiert der Server ans Ende), und ein Haken darf
 * keinen Neuaufbau kosten. Das Ziehen eines anderen bewegt `sort_order`; das
 * Abhaken laesst es stehen.
 *
 * Verglichen wird der SERVERSTAND vor und nach dem Laden, nicht das DOM: die
 * Seite haelt beides ohnehin deckungsgleich, und `updateItemRow` zeichnet die
 * Ueberlagerung mit der eigenen Absicht selbst (`checkedOf`).
 *
 * `repriced` (#3280): rows without a price of their own whose estimate moved.
 * Only their second line is redrawn.
 */
export function liveRefreshPlan(previous: ShoppingItem[], fresh: ShoppingItem[]) {
  const shape = (i: ShoppingItem) => JSON.stringify([
    i.id, i.category, i.name, i.quantity ?? '', i.notes ? 1 : 0, i.url ? 1 : 0,
    i.price_cents ?? '', i.store_id ?? '', i.planned_store_id ?? '', i.tags ?? [], i.sort_order ?? '',
  ]);
  const before = previous.map(shape).sort();
  const after  = fresh.map(shape).sort();
  if (before.length !== after.length || before.some((s, idx) => s !== after[idx])) {
    return { rebuild: true, changed: [], repriced: [] };
  }
  const old = new Map(previous.map((i) => [i.id, i]));
  return {
    rebuild: false,
    changed: fresh.filter((i) => old.get(i.id)?.is_checked !== i.is_checked),
    repriced: fresh.filter((i) => i.price_cents == null
      && (old.get(i.id)?.estimated_price_cents ?? null) !== (i.estimated_price_cents ?? null)),
  };
}

/** Hat sich der Plan eines Artikels bewegt? Einen unbekannten Laden holt schon `loadItems`. */
function planMoved(previous: ShoppingItem[], fresh: ShoppingItem[]) {
  const planBefore = new Map(previous.map((i) => [i.id, i.planned_store_id ?? null]));
  return fresh.some((i) => planBefore.has(i.id) && planBefore.get(i.id) !== (i.planned_store_id ?? null));
}

/**
 * Eine Liste nachladen, weil der Feed sie gemeldet hat.
 *
 * Still bei Fehlern, wie der stille Refresh des Dashboards: der Zettel zeigt
 * weiter den letzten bekannten Stand, und die naechste Meldung versucht es
 * wieder. Nur die AKTIVE Liste laedt ihre Artikel; fuer jede andere reicht die
 * Listenzeile mit ihrem Zaehler, und `switchList` laedt ohnehin frisch.
 *
 * Die eigene Bearbeitung ueberlebt das Nachladen: `loadItems` traegt nur den
 * Serverstand ein, die Absicht liegt daneben und faellt erst, wenn die Antwort
 * sie traegt (`settleIntents`). Deshalb darf der Feed auch die eigene
 * Aenderung melden - die Antwort darauf ist genau die, die die Absicht erfuellt.
 */
export async function refreshFromFeed(container: HTMLElement, listId: number | null, signal: Pick<AbortSignal, 'aborted'>) {
  if (state.listsError) return;
  // Ohne aktive Liste (Leerzustand) gibt es keine Artikel nachzuladen - das
  // Nachladen nach "gibt es nicht mehr" kommt auch von dort.
  const active        = listId != null && listId === state.activeListId;
  const previous      = state.items;
  const previousLists = state.lists;
  const previousStores = state.stores;
  // BEIDE Antworten abwarten, nicht nur bis zur ersten Ablehnung. `loadLists`
  // faengt selbst und vermerkt in `state.listsError`; brach `Promise.all` mit
  // dem Scheitern von `loadItems` ab, waehrend `loadLists` noch unterwegs war,
  // stand der Merker beim Lesen unten noch auf null und wurde DANACH gesetzt -
  // und blieb: die Wache oben wies ab da jede Meldung ab, ohne Fehlerbild,
  // mit leeren Reitern, bis zum naechsten Seitenaufbau.
  const [, items] = await Promise.allSettled([loadLists(), active ? loadItems(listId) : null]);
  const itemsFailed = items.status === 'rejected';
  if (itemsFailed) console.warn('[Shopping] Live-Aktualisierung fehlgeschlagen:', items.reason);
  // loadLists() faengt selbst und vermerkt den Fehler fuer den Seitenaufbau,
  // wo er ein Fehlerbild mit Wiederholung ergibt. Fuer eine STILLE
  // Auffrischung ist derselbe Vermerk das Gegenteil von still: leere Reiter
  // und ein Merker, der jede weitere Meldung abwiese. Also zurueck auf den
  // letzten Stand, und die naechste Meldung versucht es wieder.
  const listsFailed = Boolean(state.listsError);
  if (listsFailed) {
    state.listsError = null;
    state.lists = previousLists;
  }
  // Ein Laden, den ein anderes Geraet geloescht hat (#2825), nimmt seinen Plan
  // mit. Hat `loadItems` die Laeden eben schon geholt, ist das erledigt.
  if (active && !itemsFailed && state.stores === previousStores && planMoved(previous, state.items)) await loadStores({ keepOnError: true });
  if (signal.aborted) return;
  // Was `loadItems` in `state.items` eingetragen hat, kommt auf den Schirm -
  // auch wenn die Listenzeile daneben gescheitert ist. Kehrte die Auffrischung
  // hier um, hielte die Seite einen Stand, den sie nie gezeichnet hat; die
  // naechste Meldung vergleicht Serverstand mit Serverstand (`liveRefreshPlan`),
  // faende nichts Neues, und die Zeile erschiene nie.
  //
  // Die aktive Liste ist weg - jemand anderes hat sie geloescht. Der Zettel
  // wechselt auf die erste verbliebene oder zeigt den Leerzustand, statt eine
  // Liste zu zeigen, die es nicht mehr gibt. Das kann nur eine frische
  // Listenantwort sagen, nicht der zurueckgeholte Stand.
  if (!listsFailed && state.activeListId != null && !state.lists.some((l) => l.id === state.activeListId)) {
    if (state.lists.length) {
      await switchList(state.lists[0].id, container);
      return;
    }
    state.activeListId = null;
    state.activeList = null;
    clearItems();
    renderTabs(container);
    renderListContent(container);
    return;
  }
  renderTabs(container);
  // Inzwischen umgeschaltet: switchList zeichnet die neue Liste selbst.
  if (!active || state.activeListId !== listId) return;
  // Gescheitert heisst: `state.items` ist unangetastet, es gibt nichts zu zeichnen.
  if (itemsFailed) return;
  if (state.itemsError) {
    // Der Fehlerzustand von vorhin ist ueberholt - die Antwort ist da.
    state.itemsError = null;
    updateItemsList(container);
    return;
  }
  const plan = liveRefreshPlan(previous, state.items);
  // Frische Laeden aendern Label, Chip und Gruppe, auch wenn sich kein Artikel bewegt hat.
  if (plan.rebuild || state.stores !== previousStores) {
    updateItemsList(container);
    return;
  }
  for (const item of plan.changed) {
    updateItemRow(container, item);
    // Fremdes Abhaken zieht die Zeile sofort um - solange hier niemand
    // tippt. Laeuft eine eigene Pause, wartet es mit ihr: eine Zeile, die
    // jemand anderes bewegt, verschiebt die Liste genauso unter dem Finger.
    placeOrHold(container, item.id);
  }
  if (plan.changed.length) updateCheckedActions(container);
  for (const item of plan.repriced) refreshItemMeta(container, item);
  if (plan.repriced.length) renderShoppingSummary(container);
}

/**
 * Die Live-Aktualisierung eines Seitenaufbaus verdrahten. Alles haengt am
 * Signal DIESES Aufbaus (#976-Muster): der naechste Aufbau bricht den vorigen
 * ab, und das Router-Signal reisst beide beim Verlassen der Seite mit.
 *
 * Der Feed fragt die Laufnummern im Takt ab, solange der Tab sichtbar ist,
 * und sofort, wenn er sichtbar wird oder den Fokus bekommt - das ist der
 * Moment, in dem jemand aufs Telefon schaut und den aktuellen Stand erwartet.
 *
 * Meldungen laufen durch EINE Warteschlange: zwei Listen in einer Antwort
 * ergeben ein Nachladen nach dem anderen, nicht zwei, die sich ueberholen.
 */
export function wireLiveUpdates(container: HTMLElement, routeSignal: AbortSignal | null) {
  shopState._liveController?.abort();
  const controller = createPageController(routeSignal);
  shopState._liveController = controller;
  const { signal } = controller;
  if (signal.aborted) return;

  const queue = new Set<number>();
  let draining = false;
  const drain = async () => {
    if (draining) return;
    draining = true;
    try {
      while (queue.size && !signal.aborted) {
        const [listId] = queue;
        queue.delete(listId);
        await refreshFromFeed(container, listId, signal);
      }
    } finally {
      draining = false;
    }
  };
  const request = (listId: number) => {
    if (signal.aborted || listId == null) return;
    queue.add(listId);
    drain();
  };

  const feed = startLiveFeed({
    fetchVersions: async () => (await api.get('/shopping/versions')).data ?? [],
    onChange: request,
    signal,
    intervalMs: LIVE_POLL_MS,
  });
  shopState._liveFeed = feed;
  signal.addEventListener('abort', () => { if (shopState._liveFeed === feed) shopState._liveFeed = null; });

  // Die erste Abfrage setzt die Marken; sie laeuft neben dem Laden der Seite.
  feed.poll();
  const wake = () => { if (!document.hidden) feed.poll(); };
  document.addEventListener('visibilitychange', wake, { signal });
  window.addEventListener('focus', wake, { signal });
}
