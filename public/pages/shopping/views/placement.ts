/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { flushRowFill } from '/utils/row-fill.ts';
import { stagger, drawIconsInSightOrder } from '/utils/stagger.ts';
import { collapseOut, expandIn } from '/utils/collapse.ts';
import { durationToken } from '/utils/motion-tokens.ts';
import { maybeShowSwipeHint } from '/utils/swipe-row.ts';
import { flipSnapshot, flipPlay } from '/utils/flip.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { shopState, state } from '../state.ts';
import { checkedOf, heldRows } from '../sync.ts';
import { placementOf } from '../model.ts';
import { readOnly, shown } from '../access.ts';
import { renderShoppingSummary } from './summary.ts';
import { renderItemMeta, renderItemTags, renderPlannedStoreLabel, itemStateLabel, renderItemDetailsMeta, doneRevealContent } from './item-row.ts';
import { deferredReveal } from '/utils/swipe-reveal.ts';
import { destroyItemSortables, refreshHandleLabels, wireItemReorder, wireSwipeGestures } from './reorder.ts';
import { updateCheckedActions } from '../bulk.ts';
import { toggleCategoryCollapse, toggleShopGroupCollapse, toggleTickedSection, renderShopControlsSlot, mountItems, applyLaneFreeze } from './list.ts';
import type { ShoppingItem } from '../types.ts';

// --------------------------------------------------------
// DOM-Updates (ohne komplettes Re-Render)
// --------------------------------------------------------

/**
 * DIE PAUSE (#1816, Entscheidung 2026-10-08): abgehakte Zeilen ziehen erst um,
 * wenn man INNEHAELT - alle zusammen, nicht jede fuer sich.
 *
 * Mit einer Frist je Zeile (so stand es zuerst, 600 ms) verschob jede Zeile die
 * Liste, waehrend der Finger schon zur naechsten unterwegs war: gemessen lag
 * 750 ms nach dem ersten Haken die dritte Zeile dort, wo der Haken der zweiten
 * gewesen war. Das ist der Sprung, den #276 abgeschafft hatte. Jetzt gibt es
 * EINE Uhr: jeder eigene Haken (setzen wie zuruecknehmen) stellt sie fuer alle
 * wartenden Zeilen neu, und erst wenn sie ablaeuft, ziehen sie gemeinsam um.
 *
 * DIE DAUER ist das Dreifache des laengsten Bewegungsschritts
 * (`--duration-2xl`, 400 ms -> 1,2 s). Eine eigene Zeit gibt die Skala nicht
 * her, und sie muss LAENGER sein als der Abstand zweier Haken beim Abarbeiten
 * einer Liste, sonst ist sie keine Pause: 600 ms waren kuerzer als der Weg
 * des Fingers zur naechsten Zeile, 1,2 s sind es nicht mehr, und die Liste
 * wird trotzdem noch im selben Atemzug kuerzer. Eine Zeit und keine
 * Animation: sie gilt auch unter reduzierter Bewegung - dort entfaellt nur das
 * Gleiten danach.
 */
const SETTLE_PAUSE_STEPS = 3;
export function settlePauseMs() {
  return shopState.SETTLE_PAUSE_MS_OVERRIDE ?? SETTLE_PAUSE_STEPS * durationToken('--duration-2xl', 400);
}

/** Eine Zeile wartet auf die Pause, und die Uhr beginnt fuer alle neu. */
export function holdPlacement(container: HTMLElement, id: number, shownTicked: boolean) {
  if (!heldRows.has(id)) heldRows.set(id, shownTicked);
  clearTimeout(shopState.settleTimer);
  shopState.settleContainer = container;
  shopState.settleTimer = setTimeout(flushPlacements, settlePauseMs());
}

/**
 * Ein Umzug, den nicht der eigene Finger ausgeloest hat (Live-Auffrischung,
 * abgelehnter Schreibvorgang): sofort, solange hier niemand tippt - sonst
 * reiht er sich in die laufende Pause ein, OHNE sie zu verlaengern.
 */
export function placeOrHold(container: HTMLElement, id: number) {
  if (shopState.settleTimer == null) { settleItemPlacements(container, [id]); return; }
  if (heldRows.has(id)) return;
  const row = container?.querySelector?.<HTMLElement>('#items-list')?.querySelector?.<HTMLElement>(`.swipe-row[data-swipe-id="${id}"]`);
  if (row) heldRows.set(id, Boolean(row.closest<HTMLElement>('.item-ticked')));
}

/** Die Pause ist um: alles, was gewartet hat, zieht zusammen um. */
function flushPlacements() {
  const container = shopState.settleContainer;
  const ids = [...heldRows.keys()];
  resetPlacementHold();
  // Die Seite kann in der Wartezeit verlassen worden sein.
  if (!container || container.isConnected === false) return;
  settleItemPlacements(container, ids);
}

/** Die Pause verwerfen - beim Listenwechsel und beim Seitenaufbau. */
export function resetPlacementHold() {
  clearTimeout(shopState.settleTimer);
  shopState.settleTimer = null;
  shopState.settleContainer = null;
  heldRows.clear();
}

/** Zaehlstaende und Sichtbarkeit der Gruppen nach einem Umzug fortschreiben. */
function syncGroupChrome(listEl: HTMLElement) {
  listEl.querySelectorAll<HTMLElement>('.list-group').forEach((groupEl: HTMLElement) => {
    const count = groupEl.querySelectorAll<HTMLElement>('.row-carrier > .swipe-row').length;
    const countEl = groupEl.querySelector<HTMLElement>('.list-group__count');
    if (countEl) countEl.textContent = String(count);
    groupEl.hidden = count === 0;
  });
  // Der Spaltenumbruch folgt einer geleerten Kategorie auf die naechste.
  applyLaneFreeze(listEl.querySelector<HTMLElement>('.items-lanes'));
}

/**
 * DIE ZAEHLER, WIE SIE NACH DEM UMZUG STEHEN (Critique R21, D3). Sie zogen erst
 * mit `syncGroupChrome` nach dem Austritt nach - gemessen ~1,7s nach dem Haken,
 * 400ms nachdem die Zeile zu gehen begann. Jetzt nehmen sie den Stand im
 * selben Frame an, in dem die Zeilen ausblenden: was bleibt, plus was
 * ankommt. Nur die Zahl - ob eine Gruppe verschwindet, entscheidet weiter
 * `syncGroupChrome` nach dem Umzug.
 */
function previewGroupCounts(listEl: HTMLElement, moves: { row: HTMLElement; to: HTMLElement | null }[]) {
  const leaving = new Set(moves.map((m) => m.row));
  listEl.querySelectorAll<HTMLElement>('.list-group').forEach((groupEl: HTMLElement) => {
    const countEl = groupEl.querySelector<HTMLElement>('.list-group__count');
    if (!countEl) return;
    const stay = Array.from(groupEl.querySelectorAll<HTMLElement>('.row-carrier > .swipe-row')).filter((r) => !leaving.has(r)).length;
    const arrive = moves.filter((m) => groupEl.contains(m.to)).length;
    const text = String(stay + arrive);
    if (countEl.textContent !== text) countEl.textContent = text;
  });
}

/**
 * Wer den Fokus bekommt, wenn die Zeile mit dem Fokus umzieht: die naechste
 * Zeile derselben ZONE, sonst die vorige. Die Zone der offenen Artikel ist die
 * ganze Liste in Lesereihenfolge, ueber Kategoriegrenzen hinweg - wer die
 * letzte Zeile von „Obst" abhakt, hakt bei „Milch" weiter und landet nicht am
 * Listenende. Die Zone des Abschnitts „Abgehakt" sind seine Zeilen. Zeilen, die
 * im selben Zug mit umziehen, zaehlen nicht.
 */
function focusSuccessor(listEl: HTMLElement, row: HTMLElement, moving: Set<Element>) {
  const zone = row.closest<HTMLElement>('.item-ticked')
    ? Array.from(row.parentElement!.querySelectorAll<HTMLElement>(':scope > .swipe-row'))
    : Array.from(listEl.querySelectorAll<HTMLElement>('.item-category:not([hidden]) > .row-carrier:not([hidden]) > .swipe-row, .item-shop-group:not([hidden]) > .row-carrier:not([hidden]) > .swipe-row'));
  const idx = zone.indexOf(row);
  const stays = (r: HTMLElement) => !moving.has(r);
  const next = zone.slice(idx + 1).find(stays) ?? zone.slice(0, Math.max(idx, 0)).reverse().find(stays);
  return next?.querySelector<HTMLElement>('button.item-check') ?? null;
}

/**
 * Der Rueckfall, wenn die Zone leer ist: der Haken der umgezogenen Zeile
 * selbst, dort wo sie jetzt steht; ist ihr Traeger zugeklappt, der Kopf ihrer
 * Gruppe. Der Fokus faellt nie auf `body` - ein verschobener Knoten verliert
 * ihn, und ein Kopf, der mit der letzten Zeile verschwindet, ist kein Ziel.
 */
function focusFallback(row: HTMLElement) {
  const own = row.querySelector<HTMLElement>('button.item-check');
  if (shown(own)) return own;
  const head = row.closest<HTMLElement>('.list-group')?.querySelector<HTMLElement>('.list-group__toggle');
  return shown(head) ? head : null;
}

/**
 * Stellt Zeilen dorthin, wo ihr Haken sie zeigt (#1816): abgehakt in den
 * Abschnitt am Listenende, offen in ihre Kategorie.
 *
 * EIN ABGLEICH, KEINE BEWEGUNG "VON A NACH B": gefragt wird nur, wo eine Zeile
 * hingehoert, und steht sie dort schon, passiert nichts. Deshalb darf jeder
 * rufen, der einen Haken geaendert hat - die abgelaufene Pause, eine
 * Live-Auffrischung, das Zuruecksetzen nach einem Fehler -, in beliebiger
 * Reihenfolge und beliebig oft.
 *
 * DIE ZEILE WANDERT ALS KNOTEN. Ein Neuaufbau der Liste verwuerfe die
 * Sortable-Instanzen und die Wisch-Verdrahtung, liesse alle Zeilen neu
 * einblenden und naehme der Tastatur ihren Platz - bei der haeufigsten Geste
 * der Seite. Fehlt das Ziel (die Liste wurde anders gebaut als erwartet),
 * bleibt der Neuaufbau als Rueckfall.
 *
 * ALLE ZUSAMMEN: die Zeilen klappen gleichzeitig zu und ziehen in EINEM
 * Schritt um - die Liste rueckt einmal zusammen, nicht je Zeile.
 *
 * DER FOKUS BLEIBT IN DER LISTE, siehe `focusSuccessor` und `focusFallback`.
 */
export function settleItemPlacements(container: HTMLElement, ids: number[], { animate = true } = {}) {
  const listEl = container?.querySelector?.<HTMLElement>('#items-list');
  if (!listEl?.querySelector) return;
  const locate = (id: number) => {
    const row  = listEl.querySelector<HTMLElement>(`.swipe-row[data-swipe-id="${id}"]`);
    const plan = placementOf(state.items, id);
    if (!row || !plan) return null;
    const groupEl = plan.ticked
      ? listEl.querySelector<HTMLElement>('.item-ticked')
      : plan.shopKey != null
        ? Array.from(listEl.querySelectorAll<HTMLElement>('.item-shop-group')).find((g) => g.dataset.shopGroup === plan.shopKey)
        : Array.from(listEl.querySelectorAll<HTMLElement>('.item-category')).find((g) => g.dataset.category === plan.category);
    return { row, plan, to: groupEl?.querySelector<HTMLElement>('.row-carrier') ?? null };
  };
  const due = () => ids.map(locate).filter((m) => m && m.to !== m.row.parentElement) as NonNullable<ReturnType<typeof locate>>[];

  const first = due();
  if (!first.length) return;
  if (first.some((m) => !m.to)) { updateItemsList(container); return; }
  const leaving = first.map((m) => m.row);

  const move = () => {
    for (const row of leaving) {
      row.getAnimations?.().forEach((anim) => anim.cancel());
      row.style.overflow = '';
    }
    // Neu gefragt: waehrend des Zusammenklappens kann ein Haken zurueckgenommen
    // oder die Liste neu gebaut worden sein.
    const moves = due();
    if (!moves.length) return;
    if (moves.some((m) => !m.to)) { updateItemsList(container); return; }

    const moving  = new Set(moves.map((m) => m.row));
    const focused = moves.find((m) => m.row.contains(document.activeElement))?.row ?? null;
    // VOR dem Umzug gelesen: danach steht die Zeile in einer anderen Zone.
    const successor = focused ? focusSuccessor(listEl, focused, moving) : null;

    const carriers = new Set<HTMLElement | null>();
    for (const { row, plan, to } of moves) {
      carriers.add(row.parentElement).add(to);
      const before = plan.following
        .map((nextId: number) => to!.querySelector<HTMLElement>(`:scope > .swipe-row[data-swipe-id="${nextId}"]`))
        .find(Boolean) ?? null;
      to!.insertBefore(row, before);
    }

    syncGroupChrome(listEl);
    carriers.forEach((carrier) => refreshHandleLabels(carrier));

    if (focused) (shown(successor) ? successor : focusFallback(focused))?.focus({ preventScroll: true });
    if (animate) for (const { row, to } of moves) if (!to!.hidden) expandIn(row);
  };

  // Aus einem zugeklappten Traeger gibt es nichts zusammenzuklappen.
  const closingRows = animate ? leaving.filter((row: HTMLElement) => !row.parentElement!.hidden) : [];
  // Die Zaehler wechseln im Moment des Austritts, nicht nach ihm (D3).
  if (closingRows.length) previewGroupCounts(listEl, first);
  const closing = closingRows.map((row: HTMLElement) => collapseOut(row));
  if (closing.length) Promise.all(closing).then(move);
  else move();
}

/**
 * Aktualisiert nur die DOM-Zeile eines einzelnen Artikels (Checked-Status),
 * ohne die gesamte Liste neu aufzubauen - so bleibt die Scroll-Position des
 * Listen-Containers erhalten (Issue #276). Wohin die Zeile danach gehoert,
 * entscheidet `settleItemPlacements`.
 */
export function updateItemRow(container: HTMLElement, item: ShoppingItem) {
  const row = container.querySelector<HTMLElement>(`.swipe-row[data-swipe-id="${item.id}"]`);
  if (!row) return;
  const isDone = Boolean(checkedOf(item));

  row.dataset.swipeChecked = String(checkedOf(item));
  renderShoppingSummary(container);

  row.querySelector<HTMLElement>('.shopping-item')?.classList.toggle('shopping-item--checked', isDone);

  const checkBtn = row.querySelector<HTMLElement>('.item-check');
  if (checkBtn) {
    checkBtn.classList.toggle('item-check--checked', isDone);
    // Das Zeichen bei `read` nennt den ZUSTAND; eine Live-Auffrischung (jemand
    // anderes hakt ab) laeuft ueber genau diese Stelle und darf ihm nicht die
    // Handlungs-Beschriftung des Knopfs anhaengen.
    if (checkBtn.classList.contains('item-check--static')) {
      checkBtn.setAttribute('aria-label', itemStateLabel(item));
    } else {
      checkBtn.dataset.checked = String(checkedOf(item));
      checkBtn.setAttribute('aria-label', isDone
        ? t('shopping.markUndoneLabel', { name: item.name })
        : t('shopping.markDoneLabel', { name: item.name }));
    }
  }

  // Der Sortiergriff hängt am Erledigt-Zustand (#678): abgehaktes sortiert sich
  // nicht, und die Positionsangaben der Gruppe verschieben sich mit.
  refreshHandleLabels(row.closest<HTMLElement>('.row-carrier'));

  // Swipe-Affordance (links) spiegelt den neuen Status
  const reveal = row.querySelector<HTMLElement>('.swipe-reveal--done');
  // Bleibt aufgeschoben, wie die Zeile sie gebaut hat (`deferredReveal`):
  // erst die naechste Geste haengt sie ein.
  if (reveal) draw(reveal, html`${deferredReveal(doneRevealContent(isDone))}`);
}

/**
 * Aktualisiert Name, Menge und die Detail-Indikatoren (Link/Notiz) einer Zeile,
 * ohne das .shopping-item-Element zu ersetzen — so bleiben die
 * Swipe-Gesten-Closures (die die Karte einmalig referenzieren) intakt.
 *
 * Deckte vorher nur die Indikatoren ab: Name und Menge waren im Dialog gar nicht
 * änderbar (Critique 2026-07-30, P2). Seit sie es sind, muss die Zeile beide
 * mitziehen - und die Menge kann von „vorhanden" auf „leer" wechseln, also muss
 * das Meta-Element auch verschwinden können.
 */
export function refreshItemName(container: HTMLElement, item: ShoppingItem) {
  const card = container.querySelector<HTMLElement>(`.shopping-item[data-item-id="${item.id}"]`);
  const nameEl = card?.querySelector<HTMLElement>('.list-row__name');
  if (!nameEl) return;

  const meta = renderItemMeta(item);
  draw(nameEl, html`${item.name}${meta}`);
  refreshItemMeta(container, item);
}

/** The second line of a row alone: quantity, price and tags. */
export function refreshItemMeta(container: HTMLElement, item: ShoppingItem) {
  const card = container.querySelector<HTMLElement>(`.shopping-item[data-item-id="${item.id}"]`);
  if (!card) return;

  /* Die Metazeile trägt seit dem Zeilenschnitt ZWEI Dinge, Menge und Etiketten.
   * `metaEl.textContent = …` hätte die Etiketten dabei mitgelöscht - deshalb
   * greift die Menge ihren eigenen Knoten. Die Zeile selbst verschwindet nur,
   * wenn beides fehlt. */
  const main = card.querySelector<HTMLElement>('.list-row__main');
  const metaEl = main?.querySelector<HTMLElement>('.list-row__meta');
  const detailsMeta = renderItemDetailsMeta(item);
  const plannedLabel = renderPlannedStoreLabel(item);
  const tags = renderItemTags(item.tags);

  if (detailsMeta !== nothing || plannedLabel !== nothing || tags !== nothing) {
    if (!metaEl) {
      if (main) draw(main, html`<div class="list-row__meta">${detailsMeta}${plannedLabel}${tags}</div>`, 'beforeend');
    } else {
      draw(metaEl, html`${detailsMeta}${plannedLabel}${tags}`);
    }
  } else {
    metaEl?.remove();
  }
}

/**
 * Eine Zeile in einem zugeklappten Traeger (Kategorie oder „Abgehakt", #1816)
 * hat keine Lage: gemessen wird sie bei 0/0, und kaeme sie im Neubau ins Bild,
 * glitte sie aus der Fensterecke herein. Ohne Vorher-Lage erscheint sie wie
 * eine neue Zeile.
 */
function dropHiddenRows(listEl: HTMLElement, before: any) {
  for (const row of listEl.querySelectorAll?.<HTMLElement>('.row-carrier[hidden] > .swipe-row[data-swipe-id]') ?? []) {
    before.delete(row.dataset.swipeId);
  }
}

/** So viele Zeilen bekommen ihre Zeichen sofort - mehr stehen auf keinem Bildschirm. */
export const ICON_ROWS_NOW = 30;

/**
 * DIE ZEICHEN DER LISTE KOMMEN IN SICHT-REIHENFOLGE (Critique R22, D22; der
 * Baustein ist `drawIconsInSightOrder` in utils/stagger.ts, wie bei den Aufgaben).
 * Jede Zeile traegt Haken, Mehr-Knopf und Griff als Lucide-Platzhalter; bei
 * 259 Artikeln ersetzte `createIcons` rund 800 davon im Frame des Wechsels
 * (100 ms bei 4x CPU am Laptop).
 */
export function drawItemIcons(listEl: HTMLElement) {
  drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: ICON_ROWS_NOW });
}

export function updateItemsList(container: HTMLElement) {
  renderShopControlsSlot(container);
  const listEl = container.querySelector<HTMLElement>('#items-list');
  if (listEl) {
    // FLIP (Re-Critique 2026-09-28, A4 P2-8): ein abgehakter Artikel sprang
    // beim Neubau ans Gruppenende. Die Lage wird VOR dem Neubau gemessen und
    // jede bewegte Zeile gleitet danach von dort an ihre neue Stelle
    // (utils/flip.ts; reduzierte Bewegung springt wie bisher).
    const before = flipSnapshot(listEl, '.swipe-row[data-swipe-id]', 'data-swipe-id');
    dropHiddenRows(listEl, before);
    // mountItems() verdrahtet den CTA des Leerzustands selbst; der frühere
    // nachgelagerte #empty-cta-shopping-Listener entfällt damit.
    mountItems(listEl, container);
    flipPlay(listEl, '.swipe-row[data-swipe-id]', 'data-swipe-id', before);
    drawItemIcons(listEl);
    stagger(listEl.querySelectorAll<HTMLElement>('.shopping-item'), { host: listEl });
    // Regel 3 in utils/module-access.ts: Wischen und Ziehen haben kein Markup,
    // das man wegnehmen koennte - bei `read` bleibt die VERDRAHTUNG aus. Ein
    // Riegel im Ende-Handler kaeme zu spaet, die Zeile waere schon weggewischt.
    // Der Wisch-Hinweis zeigte eine Geste, die es dann nicht gibt.
    if (readOnly()) {
      destroyItemSortables();
    } else {
      wireSwipeGestures(container);
      wireItemReorder(container);
      maybeShowSwipeHint(container);
    }
  }
  updateCheckedActions(container);
  renderShoppingSummary(container);
}

/**
 * Fuehrt einen Suchtreffer (`?highlight=<id>`) ins Bild.
 *
 * Ueber die Zeile, nicht ueber den Abhak-Knopf: bei `read` steht dort ein
 * Zeichen ohne `data-action`, und ein Suchtreffer muss trotzdem ankommen.
 *
 * Steht der Treffer in einem zugeklappten Traeger, bleibt er bei [hidden]
 * unsichtbar, obwohl der Selektor ihn findet - ein globaler Suchtreffer darf
 * nie hinter persistiertem Zustand verschwinden. Der Traeger ist eine
 * Kategorie ODER der Abschnitt "Abgehakt" (#1816): ein abgehakter Treffer
 * steht dort, und der ist im Grundzustand zu.
 *
 * DAS AUFKLAPPEN WIRD HIER NICHT ABGEWARTET, SONDERN BEENDET. Es laeuft als
 * Bewegung von Hoehe 0 an, und `scrollIntoView` rechnet sein Ziel im selben
 * Augenblick aus: die Zeile lag dann am Ende des noch geschlossenen Inhalts,
 * das Rollen endete dort, und der Traeger wuchs danach nach unten aus dem
 * Bild - gemessen bei 390 px: der Treffer lag hinter der Navigationsleiste.
 * Beim Ankommen ueber einen Link sieht dem Aufklappen ohnehin niemand zu.
 */
export function revealHighlightedItem(container: HTMLElement, id: number) {
  // Die angesteuerte Zeile muss stehen, auch wenn sie im ersten Aufbau erst
  // spaeter gekommen waere (utils/row-fill.ts).
  flushRowFill(container.querySelector?.<HTMLElement>('#items-list') ?? null);
  const find = () => container.querySelector<HTMLElement>(`.shopping-item[data-item-id="${id}"]`);
  let el = find();
  // Ein Treffer hinter dem Laden-Filter (#2825): fuer diesen Besuch alles zeigen.
  if (!el && state.shopFilter !== 'all' && state.items.some((i) => i.id === id)) {
    state.shopFilter = 'all';
    updateItemsList(container);
    flushRowFill(container.querySelector?.<HTMLElement>('#items-list') ?? null);
    el = find();
  }
  if (!el) return;
  const rowsEl = el.closest<HTMLElement>('.row-carrier');
  if (rowsEl?.hidden) {
    const group = rowsEl.closest<HTMLElement>('.list-group');
    const toggleBtn = group?.querySelector<HTMLElement>('[data-category-toggle]');
    const shopBtn = group?.querySelector<HTMLElement>('[data-shop-toggle]');
    const tickedBtn = group?.querySelector<HTMLElement>('[data-ticked-toggle]');
    if (toggleBtn) toggleCategoryCollapse(toggleBtn);
    else if (shopBtn) toggleShopGroupCollapse(shopBtn);
    else if (tickedBtn) toggleTickedSection(tickedBtn);
    rowsEl.getAnimations?.().forEach((anim) => anim.finish());
  }
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
