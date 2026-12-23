/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { vibrate } from '/utils/tactile.ts';
import { wireSwipeRows } from '/utils/swipe-row.ts';
import { t } from '/i18n.js';
import { makeSortable } from '/utils/sortable.ts';
import { shopState, shopHooks, state } from '../state.ts';
import { categoryOf, byRank, filterItemsByShop } from '../model.ts';
import { checkedOf } from '../sync.ts';

// --------------------------------------------------------
// Swipe-Affordance Hint (Long Loop)
// Zeigt den Nudge-Hinweis maximal 3x (gespeichert in localStorage).
// --------------------------------------------------------

// --------------------------------------------------------
// Handsortierung innerhalb einer Kategorie (#678)
// --------------------------------------------------------


export function destroyItemSortables() {
  shopState.itemSortables.forEach((inst) => { try { inst.destroy(); } catch { /* schon abgeräumt */ } });
  shopState.itemSortables = [];
}

/** Ziehbare (= nicht abgehakte) Zeilen einer Gruppe in DOM-Reihenfolge. */
function movableRows(rowsEl: HTMLElement) {
  return Array.from(rowsEl.querySelectorAll<HTMLElement>(':scope > .swipe-row:not([data-swipe-checked="1"])'));
}

/**
 * Schreibt Position und Gesamtzahl in die Griff-Beschriftungen einer Gruppe.
 *
 * Nach jedem Zug erneut: der Griff ist bei der Tastaturbedienung das fokussierte
 * Element, und seine Beschriftung ist die einzige Rückmeldung darüber, wo der
 * Artikel jetzt steht. Ein statisches „Reihenfolge ändern" ließe Screenreader-
 * Nutzer nach dem Tastendruck ohne Bestätigung zurück.
 */
export function refreshHandleLabels(rowsEl: HTMLElement | null) {
  if (!rowsEl) return;
  if (rowsEl.closest?.('.list-group')?.classList?.contains('item-shop-group')) {
    rowsEl.querySelectorAll<HTMLElement>('.list-row__drag')
      .forEach((handle) => handle.setAttribute('disabled', ''));
    return;
  }
  const rows = movableRows(rowsEl);
  rows.forEach((row, idx) => {
    const handle = row.querySelector<HTMLElement>('.list-row__drag');
    const name   = row.querySelector<HTMLElement>('.list-row__name')?.textContent?.trim() ?? '';
    if (!handle) return;
    handle.removeAttribute('disabled');
    handle.setAttribute('aria-label', `${t('shopping.reorderHandle', { name })}, ${
      t('shopping.reorderPosition', { index: idx + 1, total: rows.length })}`);
  });
  // Abgehakte Artikel sortieren sich nicht: sie stehen im Abschnitt am
  // Listenende (#1816; bis zum Umzug noch kurz in ihrer Kategorie), ein Zug an
  // ihnen wäre folgenlos. Der Griff bleibt sichtbar, damit die Zeile ihre Form
  // behält.
  //
  // Beide Richtungen in EINER Funktion: das Zurückholen eines Artikels ist so
  // alltäglich wie das Abhaken, und ein nur gesetztes `disabled` hätte den Griff
  // bis zum nächsten Voll-Render tot gelassen.
  rowsEl.querySelectorAll<HTMLElement>(':scope > [data-swipe-checked="1"] .list-row__drag')
    .forEach((handle) => handle.setAttribute('disabled', ''));
}

/**
 * Sagt die neue Position einer bewegten Zeile über die Live-Region an.
 * Nutzt bewusst `category.reorderAnnounce` mit: der Satz ist wortgleich, und
 * eine zweite Fassung derselben Aussage wäre 24 Übersetzungen, die
 * auseinanderlaufen können.
 */
function announceItemMove(container: HTMLElement, row: HTMLElement) {
  const el = container?.querySelector<HTMLElement>('#items-reorder-announce');
  if (!el || !row) return;
  const rows = movableRows(row.parentElement!);
  const idx  = rows.indexOf(row);
  if (idx === -1) return;
  el.textContent = t('category.reorderAnnounce', {
    name:     row.querySelector<HTMLElement>('.list-row__name')?.textContent?.trim() ?? '',
    position: idx + 1,
    total:    rows.length,
  });
}

/** Kategorien mit laufender Sicherung: Name -> { again: boolean }. */
const orderRuns = new Map();
/** Je Kategorie ALLE ihre Artikel beim letzten Zug (#1816). Was davon nicht im
 *  Traeger steht, haengt die Anfrage hinten an - das Abgehakte im Abschnitt am
 *  Listenende, aber auch eine eben zurueckgeholte Zeile, die dort noch auf die
 *  Pause wartet. Deshalb kein Filter auf den Haken: der Rest ist "nicht im
 *  Traeger", nicht "abgehakt". */
const tickedTails = new Map();
/** Je Kategorie die offenen Zeilen, die der Laden-Filter beim letzten Zug
 *  ausblendete (#2825): sie behalten ihren Platz zwischen den sichtbaren. */
const filteredOut = new Map<string, Set<number>>();

/**
 * Die sichtbaren Zeilen ruecken nur unter ihren eigenen Plaetzen: an jedem
 * Platz der bisherigen Reihenfolge steht entweder die naechste aus dem DOM oder
 * die ausgeblendete, die dort schon stand.
 */
function keepHiddenPlaces(dom: number[], all: number[], hidden: Set<number>) {
  const inDom = new Set(dom);
  const queue = [...dom];
  const order: number[] = [];
  for (const id of all) {
    if (inDom.has(id)) order.push(queue.shift()!);
    else if (hidden.has(id)) order.push(id);
  }
  return [...order, ...queue];
}

/**
 * Einen Sicherungslauf ausführen: liest die Reihenfolge JETZT aus dem DOM.
 *
 * `listId` kommt vom Einreihen und nicht aus `state.activeListId`: wechselt der
 * Nutzer die Liste, während eine Nachfolge aussteht, hält `groupEl` noch die
 * abgehängten Zeilen der alten Liste. Deren IDs gegen die inzwischen aktive
 * Liste zu schicken, quittiert die Route zu Recht mit 400 - gemeint war der Zug
 * in der alten Liste, und dorthin gehört er auch gesichert.
 */
async function sendItemOrder(groupEl: HTMLElement, container: HTMLElement, listId: number | null) {
  const rowsEl   = groupEl.querySelector<HTMLElement>('.row-carrier');
  const category = groupEl.dataset.category;
  if (!rowsEl) return true;

  // Alle Artikel der Kategorie, auch die abgehakten: die Route verlangt die
  // vollständige Gruppe, sonst kollidieren die neuen Ränge mit den alten.
  // Die abgehakten stehen seit #1816 nicht mehr in diesem Träger, sondern im
  // Abschnitt am Listenende - sie kommen aus dem Bestand dazu und hinten an,
  // wo der Server sie ohnehin einordnet (is_checked vor sort_order).
  const dom = Array.from(rowsEl.querySelectorAll<HTMLElement>(':scope > .swipe-row'))
    .map((row) => Number(row.dataset.swipeId));
  if (!dom.length) return true;
  const all: number[] = tickedTails.get(category) ?? [];
  const order = keepHiddenPlaces(dom, all, filteredOut.get(category!) ?? new Set());
  const placed = new Set(order);
  for (const id of all) if (!placed.has(id)) order.push(id);

  try {
    const data = await api.patch(`/shopping/${listId}/items/reorder`, { category, order });
    shopHooks.acknowledgeOwnChange!(data);
    // Nur den State nachziehen, nicht neu zeichnen: das DOM steht bereits
    // richtig, und ein Re-Render würde den Fokus vom Griff nehmen - mitten in
    // einer Tastaturbedienung wäre das das Ende der Bedienkette.
    //
    // Und nur, solange dieselbe Liste offen ist: die Antwort trägt die Artikel
    // VON `listId`, ein zwischenzeitlicher Listenwechsel bekäme sonst den
    // Bestand der alten Liste in seinen State geschrieben.
    if (listId === state.activeListId) state.items = data.data ?? state.items;
    return true;
  } catch (err) {
    // Fehler einer Liste, die gar nicht mehr offen ist, nicht dem Nutzer
    // vorlegen und erst recht nicht die sichtbare Liste dafür neu bauen.
    if (listId !== state.activeListId) return false;
    shopHooks.reportError!(err, container);
    shopHooks.updateItemsList!(container);
    return false;
  }
}

/**
 * Neue Reihenfolge einer Gruppe sichern. Geteilter Persistenz-Pfad von Drag und
 * Pfeiltasten - beide haben das DOM vorher schon umgestellt, deshalb baut der
 * Fehlerfall die Liste aus dem unveränderten State neu auf.
 *
 * JE KATEGORIE IMMER NUR EINE LAUFENDE ANFRAGE. Zwei schnell nacheinander
 * gedrückte Pfeiltasten schickten sonst zwei PATCHes parallel los, und es
 * entschied die Ankunftsreihenfolge beim Server statt die Bedienreihenfolge:
 * traf der erste zuletzt ein, schrieb er den Zwischenstand fest, das DOM zeigte
 * aber den zweiten Zug. Der Nutzer sah seine Reihenfolge und bekam beim
 * nächsten Laden eine andere. Bewusst als Warteschlange und nicht als Entprellung:
 * die Sicherung bleibt sofort, nur eben der Reihe nach.
 *
 * Weitere Züge während eines Laufs werden zu EINER Nachfolge zusammengefasst -
 * die liest die dann aktuelle Reihenfolge, also genügt sie für beliebig viele.
 *
 * @param {HTMLElement} [movedRow] - die bewegte Zeile, für die Ansage
 */
export function persistItemOrder(groupEl: HTMLElement, container: HTMLElement, movedRow: HTMLElement) {
  const category = groupEl?.dataset.category;
  if (!groupEl || !category) return;

  refreshHandleLabels(groupEl.querySelector<HTMLElement>('.row-carrier'));
  announceItemMove(container, movedRow);

  // Die Kategorie wird JETZT gelesen, beim Zug, solange der Bestand zu dieser
  // Liste gehoert - der Lauf selbst kann einen Listenwechsel ueberdauern.
  const members = state.items.filter((i) => categoryOf(i) === category).sort(byRank);
  tickedTails.set(category, members.map((i) => i.id));
  const visible = new Set(filterItemsByShop(members));
  filteredOut.set(category, new Set(members.filter((i) => !visible.has(i) && !checkedOf(i)).map((i) => i.id)));

  const running = orderRuns.get(category);
  if (running) { running.again = true; return; }

  const run    = { again: false };
  const listId = state.activeListId;
  orderRuns.set(category, run);
  (async () => {
    try {
      let ok = true;
      do {
        run.again = false;
        ok = await sendItemOrder(groupEl, container, listId);
      } while (run.again && ok);   // nach einem Fehler hat updateItemsList das DOM zurückgesetzt
    } finally {
      orderRuns.delete(category);
    }
  })();
}

/**
 * Verschiebt eine Zeile um einen Platz und hält den Fokus auf ihrem Griff.
 * @param {HTMLElement} row
 * @param {-1|1} delta
 */
function moveItemRow(row: HTMLElement, delta: -1|1, container: HTMLElement) {
  const rowsEl = row.parentElement!;
  const rows   = movableRows(rowsEl);
  const idx    = rows.indexOf(row);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= rows.length) return;

  if (delta < 0) rowsEl.insertBefore(row, rows[target]);
  else           rowsEl.insertBefore(row, rows[target].nextSibling);

  vibrate(15);
  row.querySelector<HTMLElement>('.list-row__drag')?.focus();
  persistItemOrder(rowsEl.closest<HTMLElement>('.list-group')!, container, row);
}

/**
 * Verdrahtet je Kategorie-Gruppe das Ziehen und die Pfeiltasten am Griff.
 *
 * Je Gruppe eine eigene Instanz und kein `group`-Verbund: ein Zug von „Obst"
 * nach „Backwaren" wäre ein Kategoriewechsel, keine Umsortierung - dafür gibt es
 * den Detail-Dialog, und die Ränge gelten ohnehin je Kategorie.
 */
export function wireItemReorder(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#items-list');
  if (!listEl) return;
  destroyItemSortables();

  listEl.querySelectorAll<HTMLElement>('.list-group').forEach((groupEl: HTMLElement) => {
    const rowsEl = groupEl.querySelector<HTMLElement>('.row-carrier');
    if (!rowsEl) return;
    // „Abgehakt" und Laden-Gruppen (#2825) sortieren sich nicht: die Ränge
    // gelten je Liste und Kategorie, keinen neuen Rang je Laden.
    if (groupEl.classList.contains('item-ticked') || groupEl.classList.contains('item-shop-group')) {
      rowsEl.querySelectorAll<HTMLElement>('.list-row__drag')
        .forEach((handle) => handle.setAttribute('disabled', ''));
      return;
    }
    refreshHandleLabels(rowsEl);

    makeSortable(rowsEl, {
      handle: '.list-row__drag',
      draggable: '.swipe-row',
      // Abgehaktes bleibt liegen: es steht am Ende der Kategorie, und ein Zug
      // daran würde beim nächsten Laden zurückspringen.
      filter: '[data-swipe-checked="1"]',
      onEnd: (evt: { item: HTMLElement }) => persistItemOrder(groupEl, container, evt?.item),
    } as any).then((inst) => { if (inst) shopState.itemSortables.push(inst); })
      .catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });
  });

  // Tastaturpfad, delegiert: derselbe Persistenz-Handler wie das Drag-Ende.
  // Einmal pro #items-list-Element - mountItems() tauscht nur dessen Inhalt aus,
  // ein Listener pro Aufruf hätte sich mit jedem Nachladen gestapelt.
  if (listEl.dataset.reorderWired) return;
  listEl.dataset.reorderWired = '1';
  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = (e.target as HTMLElement).closest?.<HTMLButtonElement>('.list-row__drag');
    if (!handle || handle.disabled) return;
    e.preventDefault();
    moveItemRow(handle.closest<HTMLElement>('.swipe-row')!, e.key === 'ArrowUp' ? -1 : 1, container);
  });
}

// --------------------------------------------------------
// Swipe-Gesten
// --------------------------------------------------------

export function wireSwipeGestures(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#items-list');
  if (!listEl) return;

  wireSwipeRows(listEl, {
    card: '.shopping-item',
    ignore: '.list-row__drag',
    // Vor 2.0.0 löschte der Wisch zum Zeilenende hier sofort: eine der zwei
    // Listen, in denen die Seiten wirklich getauscht haben.
    sidesSwapped: true,
    // Beide Seiten führen dieselbe Aktion aus wie der Knopf in der Zeile -
    // über dieselbe Funktion, nicht über eine zweite Schreibweise daneben.
    //
    // Zeilenanfang: abhaken / zurueck - die primäre positive Aktion der Liste
    // (§2). Die Karte fliegt hinaus, die Zeile bleibt - nur ihr Zustand
    // wechselt (Issue #276: kein Re-Render der Liste).
    leading: {
      reveal: '.swipe-reveal--done',
      flyOut: true,
      // Ohne Rueckgabe: die Zeile steht sofort wieder, nicht erst mit der Antwort.
      run: (row) => {
        void shopHooks.toggleShoppingItem!(Number(row.dataset.swipeId), Number(row.dataset.swipeChecked), container);
      },
    },
    // Zeilenende: loeschen, widerrufbar - dieselbe Kante wie bei den
    // Geburtstagen. Die Zeile verlaesst die Liste, also laeuft die Flaeche zur
    // vollen Breite (#1804); "Rueckgaengig" bringt die Zeile zurueck.
    trailing: {
      reveal: '.swipe-reveal--delete',
      flyOut: true,
      run: (row) => shopHooks.deleteItemUndoable!(Number(row.dataset.swipeId), container),
    },
  });
}
