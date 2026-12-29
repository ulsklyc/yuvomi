/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { beginRowFill, drawRowIcons, afterNextPaint } from '/utils/row-fill.ts';
import { collapseOut, expandIn } from '/utils/collapse.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, elementsOf, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.ts';
import { mountEmptyState, mountLoadError } from '/utils/empty-state.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { shopState, shopHooks, state } from '../state.ts';
import { listSections, listShopSections, filterItemsByShop, plannedStoreIdOf } from '../model.ts';
import { saveTickedOpen, categoryStorageKey, saveCollapsedCategories, pruneCollapsedCategories } from '../storage.ts';
import { readOnly, pantryTransferOffered } from '../access.ts';
import { renderShoppingSummaryShell } from './summary.ts';
import { renderItem } from './item-row.ts';
import { wireSwipeGestures } from './reorder.ts';
import { wireAutocomplete, syncQuickAddDisclosure, wireQuickAdd } from './quick-add.ts';
import type { ShoppingItem } from '../types.ts';

/** Klappt eine Kategorie in-place um (kein Listen-Rerender, siehe renderItems). */
export function toggleCategoryCollapse(button: HTMLElement) {
  const key = button.dataset.categoryToggle!;
  const nowCollapsed = !state.collapsedCategories.has(key);

  if (nowCollapsed) state.collapsedCategories.add(key);
  else state.collapsedCategories.delete(key);

  foldGroup(button, nowCollapsed, () => state.collapsedCategories.has(key));

  saveCollapsedCategories(state.currentUserId, state.activeListId, state.collapsedCategories);
}

/** Klappt eine Laden-Gruppe in der Ansicht „Nach Laden" in-place um (#2825). */
export function toggleShopGroupCollapse(button: HTMLElement) {
  const key = button.dataset.shopToggle!;
  const nowCollapsed = !state.collapsedShops.has(key);

  if (nowCollapsed) state.collapsedShops.add(key);
  else state.collapsedShops.delete(key);

  foldGroup(button, nowCollapsed, () => state.collapsedShops.has(key));
}

/** Filter nach geplantem Laden und Umschalter „Nach Gang" / „Nach Laden" (#2825). */
export function renderShopControls(): Markup {
  const activeFilter = state.shopFilter;
  const mode = state.groupMode;
  // Die Leiste kostet eine Zeile Hoehe und steht deshalb erst, wo diese Liste
  // plant - Laeden, die nur "gekauft bei" kennen, zaehlen nicht.
  const planned = new Set(state.items.map(plannedStoreIdOf).filter((id) => id != null));
  if (!planned.size && activeFilter === 'all' && mode === 'aisle') return nothing;
  return html`
    <div class="shopping-controls" id="shopping-controls">
      <div class="page-chip-row shopping-shop-filter" role="group" aria-label="${t('shopping.shopFilterLabel')}">
        <button type="button" class="filter-chip filter-chip--sm${activeFilter === 'all' ? ' filter-chip--active' : ''}"
                data-shop-filter="all" aria-pressed="${activeFilter === 'all' ? 'true' : 'false'}">${t('shopping.shopFilterAll')}</button>
        ${state.stores.filter((st) => planned.has(st.id) || st.id === activeFilter).map((st) => {
          const active = activeFilter === st.id;
          return html`<button type="button" class="filter-chip filter-chip--sm${active ? ' filter-chip--active' : ''}"
                  data-shop-filter="${st.id}" aria-pressed="${active ? 'true' : 'false'}">${st.name}</button>`;
        })}
        <button type="button" class="filter-chip filter-chip--sm${activeFilter === 'none' ? ' filter-chip--active' : ''}"
                data-shop-filter="none" aria-pressed="${activeFilter === 'none' ? 'true' : 'false'}">${t('shopping.shopFilterNone')}</button>
      </div>
      <div class="segmented shopping-group-toggle" role="group" aria-label="${t('shopping.groupByLabel')}">
        <button type="button" class="segmented__item${mode === 'aisle' ? ' is-active' : ''}"
                data-group-mode="aisle" aria-pressed="${mode === 'aisle' ? 'true' : 'false'}">${t('shopping.groupByAisle')}</button>
        <button type="button" class="segmented__item${mode === 'shop' ? ' is-active' : ''}"
                data-group-mode="shop" aria-pressed="${mode === 'shop' ? 'true' : 'false'}">${t('shopping.groupByShop')}</button>
      </div>
    </div>`;
}

/** Zeichnet die Filter- und Gruppierungsleiste neu, ohne Quick-Add zu beruehren (#2825). */
export function renderShopControlsSlot(container: HTMLElement | null | undefined) {
  const slot = container?.querySelector?.<HTMLElement>('#shopping-controls-slot');
  if (!slot) return;
  draw(slot, renderShopControls());
  // Die gleitende Kapsel aller Segmentleisten (idempotent je Leiste).
  const toggle = slot.querySelector<HTMLElement>('.shopping-group-toggle');
  if (toggle) attachSegmentIndicator(toggle);
}

/**
 * Die Bewegung eines Gruppenkopfs, geteilt von Kategorie und „Abgehakt".
 * `stillCollapsed` fragt den ZUSTAND im Moment, in dem das Einklappen endet.
 */
function foldGroup(button: HTMLElement, nowCollapsed: boolean, stillCollapsed: () => boolean) {
  const rowsEl = button.closest<HTMLElement>('.list-group')?.querySelector<HTMLElement>('.row-carrier');
  const chevron = button.querySelector<HTMLElement>('.list-group__chevron');
  button.setAttribute('aria-expanded', String(!nowCollapsed));
  chevron?.classList.toggle('list-group__chevron--collapsed', nowCollapsed);
  // Die Zeilen klappen, statt zu springen (Critique 2026-09-26, A3 P1-4), wie
  // in den Aufgaben. `hidden` faellt erst NACH dem Einklappen - vorher gaebe es
  // nichts mehr zu bewegen. Ein Gegenklick waehrend der Bewegung bricht sie ab
  // und zieht von der aktuellen Stelle wieder auf; das spaete `then` sieht am
  // Zustand, dass es nicht mehr gemeint ist.
  if (!rowsEl) return;
  rowsEl.getAnimations?.().forEach((anim) => anim.cancel());
  rowsEl.style.overflow = '';
  if (nowCollapsed) {
    collapseOut(rowsEl).then(() => {
      if (!stillCollapsed()) return;
      rowsEl.hidden = true;
      rowsEl.getAnimations?.().forEach((anim) => anim.cancel());
      rowsEl.style.overflow = '';
    });
  } else {
    rowsEl.hidden = false;
    expandIn(rowsEl);
  }
}

/** Klappt den Abschnitt „Abgehakt" um - an Ort und Stelle, wie eine Kategorie. */
export function toggleTickedSection(button: HTMLElement) {
  state.tickedOpen = !state.tickedOpen;
  foldGroup(button, !state.tickedOpen, () => !state.tickedOpen);
  saveTickedOpen(state.currentUserId, state.activeListId, state.tickedOpen);
}

export function renderListContent(container: HTMLElement) {
  const content = container.querySelector<HTMLElement>('#list-content');
  if (!content) return;
  content.removeAttribute('aria-busy');

  // Listen nicht ladbar: Fehlerzustand statt Leerzustand. Muss VOR der
  // `!state.activeList`-Prüfung stehen - ohne geladene Listen ist auch keine
  // aktiv, und der Leerzustand darunter hätte „Keine Listen" behauptet und mit
  // „Neue Liste erstellen" ausgerechnet eine schreibende Handlung als einzigen
  // Ausweg angeboten (Critique P0, 2026-07-30).
  if (state.listsError) {
    mountLoadError(content, {
      title: t('shopping.listsLoadError'),
      description: t('common.loadErrorDescription'),
      error: state.listsError,
      retryLabel: t('common.retry'),
      // Das Router-Signal reist mit: ein Aufbau aus dem Retry-Knopf gehoert
      // zur selben Route und muss mit ihr fallen (#976).
      onRetry: () => shopHooks.render!(container, { user: { id: state.currentUserId }, signal: shopState._routeSignal }),
    });
    return;
  }

  if (!state.activeList) {
    // Ohne aktive Liste gibt es nichts zu benennen: renderTabs lässt die
    // Aktionszone der Leiste dann weg, statt vier tote Menü-Einträge zu zeigen.
    // Geteilter Renderer (utils/empty-state.ts), damit dieser Zustand dieselbe
    // Reihenfolge und Rolle trägt wie die drei Geschwister-Tabs.
    // Bei `read` bleibt nur der Titel: Beschreibung und Hinweis laden zum
    // Anlegen und Fuellen ein, und der Knopf, den sie meinen, entfaellt
    // (Regel 9 in utils/module-access.ts).
    const ro = readOnly();
    mountEmptyState(content, {
      icon: 'shopping-cart',
      title: t('shopping.noLists'),
      description: ro ? undefined : t('shopping.noListsDescription'),
      // Nennt die EINGEHENDE Station des Kreislaufs (der Essensplan füllt die
      // Liste) - wie der Vorrat, dessen Hinweis auf den Einkauf zeigt. Dieser
      // Zustand war der einzige der vier ohne Hinweis (Critique 2026-07-29).
      hint: ro ? undefined : t('shopping.noListsHint'),
      action: ro ? null : {
        tone: 'secondary',
        label: t('shopping.newListButton'),
        icon: 'plus',
        onClick: () => container.querySelector<HTMLElement>('[data-action="new-list"]')?.click(),
      },
    });
    return;
  }

  draw(content, html`
    ${readOnly() ? nothing : html`<!-- Quick-Add -->
    <div class="quick-add">
      <form class="quick-add__form" id="quick-add-form" novalidate autocomplete="off">
        <div class="quick-add__input-wrap">
          <input class="quick-add__input" type="text" id="item-name-input"
                 placeholder="${t('shopping.itemNamePlaceholder')}" aria-label="${t('shopping.itemNameLabel')}" autocomplete="off">
          <div class="autocomplete-dropdown" id="autocomplete-dropdown" hidden></div>
        </div>
        <input class="quick-add__qty" type="text" id="item-qty-input"
               placeholder="${t('shopping.itemQtyPlaceholder')}" aria-label="${t('shopping.itemQtyLabel')}" autocomplete="off">
        <select class="quick-add__cat" id="item-cat-select" aria-label="${t('shopping.categoryLabel')}">
          ${state.categories.map((c) => html`<option value="${c.name}" ?selected=${c.name === DEFAULT_CATEGORY_NAME}>${categoryLabel(c.name)}</option>`)}
        </select>
        <!-- EIN WORT STATT EINES ZEICHENS (R24, Critique G3-Einkauf-P3-1): hier
             stand eine nackte Return-Glyphe (Re-Critique 2026-09-28, A4 P2-4:
             kein zweites "+" neben der Kopf-Pille). Ein Pfeil ohne Wort sagt
             nur dem etwas, der Enter schon kennt; der ruhige Knopf mit
             „Hinzufuegen" sagt es jedem und bleibt dabei sekundaer. -->
        <button class="btn btn--secondary btn--sm quick-add__btn" type="submit">${t('common.add')}</button>
      </form>
    </div>`}

    <!-- Die Sammelaktions-Leiste stand hier als statischer Block über der
         Liste. Seit Etappe 5 ist sie eine Pille in der unteren Shell-Zone
         (utils/bulk-pill.js) - der Grund steht dort und an .list-bulkbar in
         layout.css: 103px Listenfläche für einen einzigen abgehakten Artikel.
         Die alte Begründung („Geschwister der Liste, nicht Kind: mountItems()
         leert #items-list") ist damit erledigt statt umgezogen - was gar nicht
         mehr in dieser Seite hängt, kann von ihrem Rendern nicht getroffen
         werden. -->

    <div id="shopping-controls-slot"></div>

    <!-- Artikel-Liste; Inhalt via mountItems(), damit der Leerzustand über den
         geteilten Renderer läuft statt als HTML-String hier drin. -->
    <div class="list-scroller page-scrollport items-list" data-scroll-port="shopping" id="items-list"></div>

    <!-- Ansage für Umsortierungen (#678), wie im Kategorie-Manager: das
         aria-label des Griffs allein ist zu leise - ob ein Screenreader die
         Label-Änderung am fokussierten Element vorliest, ist von Programm zu
         Programm verschieden. Eine Live-Region ist die verlässliche Zusage. -->
    <div class="sr-only" role="status" aria-live="polite" id="items-reorder-announce"></div>
  `);

  // Der Listenteil kommt aus updateItemsList - mountItems, Stagger,
  // Wischgesten, Sortierung und die Sammelaktions-Leiste, die erst dann
  // feststeht, wenn die abgehakten Artikel im DOM stehen.
  //
  // NICHT ein zweites Mal aufgezählt: die Aufzählung stand hier neben der in
  // updateItemsList und hatte genau einen Schritt verloren. `wireSwipeGestures`
  // lief nur im Nachlade-Pfad, also erst, wenn die Liste ein ZWEITES Mal gebaut
  // wurde - beim ersten Öffnen der Seite antwortete keine Zeile auf die Geste.
  // Der Aufruf stand seit dem Tag falsch, an dem die Geste eingeführt wurde.
  shopHooks.updateItemsList!(container);

  // Für den ganzen Inhalt, nicht nur die Liste: Quick-Add und Kopfzeile tragen
  // eigene Icons. Die Zeilen zeichnet updateItemsList in Sicht-Reihenfolge
  // (`drawItemIcons`) - ein Lauf ueber den ganzen Inhalt holte die
  // aufgeschobenen sofort nach.
  if (window.lucide) {
    for (const el of content.children) if (el.id !== 'items-list') window.lucide.createIcons({ el });
  }
  wireAutocomplete(container);
  wireQuickAdd(container);
  syncQuickAddDisclosure(container, false);
}

/**
 * Füllt den Artikel-Container: entweder Kategorie-Gruppen oder den
 * Leerzustand über den geteilten Renderer.
 *
 * Der Leerzustand lag vorher als HTML-String in `renderItems()` und trug als
 * einziger im Modul ein handgezeichnetes Inline-SVG statt eines Lucide-Icons -
 * dieselbe Warenkorb-Form, nur mit eigener Strichstärke (Critique 2026-07-29).
 */
export function mountItems(listEl: HTMLElement, container: HTMLElement) {
  if (!listEl) return;

  // Artikel nicht ladbar: eigener Fehler mit eigener Wiederholung. Die Liste
  // existiert und ist im Kopf benannt - nur ihr Inhalt fehlt, also lädt der
  // Retry auch nur diese eine Liste nach.
  if (state.itemsError) {
    mountLoadError(listEl, {
      title: t('shopping.itemsLoadError'),
      description: t('common.loadErrorDescription'),
      error: state.itemsError,
      retryLabel: t('common.retry'),
      onRetry: container
        ? () => shopHooks.switchList!(state.activeListId!, container)
        : undefined!,
    });
    return;
  }

  if (!state.items.length) {
    // Bei `read` nur der Zustand: Beschreibung („Der Name genuegt ...") und
    // Hinweis (abgehakte Artikel in den Vorrat) meinen beide eine Handlung.
    // Der Hinweis nennt die Kapsel „In den Vorrat" und steht deshalb nur, wo
    // sie auch steht (#1607) - dieselbe Frage wie in updateCheckedActions().
    const ro = readOnly();
    mountEmptyState(listEl, {
      icon: 'shopping-cart',
      title: t('shopping.emptyList'),
      description: ro ? undefined : t('shopping.emptyListDescription'),
      hint: ro || !pantryTransferOffered() ? undefined : t('emptyHint.shopping'),
      // KEIN KNOPF (R23 D14, Critique G3 P2): er klickte nur den FAB, und
      // ueber der leeren Liste steht die Schnelleingabe - zwei Wege genuegen.
    });
    return;
  }

  const visibleItems = filterItemsByShop(state.items, state.shopFilter);
  if (!visibleItems.length) {
    mountEmptyState(listEl, {
      icon: 'store',
      title: t('shopping.noItemsForShop'),
      action: {
        tone: 'secondary',
        label: t('shopping.showAllShops'),
        onClick: () => {
          const resetBtn = container?.querySelector?.<HTMLElement>('[data-shop-filter="all"]');
          resetBtn?.click();
        },
      },
    });
    return;
  }

  // DER ERSTE AUFBAU ZEICHNET NUR, WAS IM BILD STEHT (Critique R22-F, F2.1):
  // jede andere Zeile steht als Platzhalter in ihrer Hoehe (48px, die
  // Spalten verteilen also schon richtig) und kommt in Happen nach
  // (utils/row-fill.ts). Jeder spaetere Aufbau zeichnet ganz.
  const fill = beginRowFill(listEl, { group: '.list-group' });
  // EINE HUELLE UM DIE GRUPPEN (R11 H5): sie ist die Flaeche, die am Desktop
  // in zwei Spalten packt (shopping.css, `.items-lanes`). Der Scroller selbst
  // kann das nicht - mit begrenzter Hoehe liefe Multicol seitlich ueber.
  // Mobil ist sie `display: contents` und aendert nichts.
  // `icons: false`: die Zeichen kommen in Sicht-Reihenfolge (drawItemIcons in
  // updateItemsList, R22 D22) - draw() wuerde sie alle im Frame des Wechsels
  // materialisieren.
  draw(listEl, html`<div class="items-lanes">${renderItems(filledRows(fill, listEl.ownerDocument))}</div>${renderShoppingSummaryShell()}`, 'replace', { icons: false });
  // DIE SPALTEN SCHIEBEN AUF, WAS NICHT IN SICHT IST - erst nachdem jede
  // Kategorie einmal ganz gelegt ist und sich ihre Hoehe gemerkt hat
  // (shopping.css, `.items-lanes.is-sized`; Critique R22-F F2.2).
  const lanes = listEl.querySelector<HTMLElement>('.items-lanes');
  applyLaneFreeze(lanes);
  afterNextPaint().then(() => {
    if (!lanes?.isConnected) return;
    lanes.classList.add('is-sized');
    freezeLanes(lanes);
  });
  // Nachgekommene Zeilen bekommen Zeichen und Wischgeste wie die ersten.
  fill.start({
    onRows: (rows) => {
      drawRowIcons(rows);
      if (container && !readOnly()) wireSwipeGestures(container);
    },
  });
}

/** Schluessel einer Gruppe fuer den Spaltenumbruch: Kategorie, Laden oder „Abgehakt". */
function laneKey(groupEl: HTMLElement) {
  if (groupEl.classList.contains('item-ticked')) return '\u0000ticked';
  if (groupEl.classList.contains('item-shop-group')) return `\u0001shop:${groupEl.dataset.shopGroup ?? ''}`;
  return groupEl.dataset.category ?? '';
}

function laneGroups(lanes: HTMLElement) {
  return Array.from<HTMLElement>((lanes?.children ?? []) as HTMLCollectionOf<HTMLElement>).filter((el) => el.classList?.contains('list-group'));
}

/** Setzt den gemerkten Umbruch auf die Gruppe mit diesem Schluessel (oder die naechste sichtbare). */
export function applyLaneFreeze(lanes: HTMLElement | null) {
  if (!lanes || shopState.laneBreak.listId !== state.activeListId || shopState.laneBreak.key == null) return;
  const groups = laneGroups(lanes);
  let target = groups.find((g) => laneKey(g) === shopState.laneBreak.key) ?? null;
  if (target?.hidden) target = groups.slice(groups.indexOf(target) + 1).find((g) => !g.hidden) ?? null;
  for (const g of groups) g.toggleAttribute('data-lane-break', g === target);
  lanes.classList.toggle('is-frozen', Boolean(target));
}

/** Liest nach dem ersten Bild, wo die zweite Spalte beginnt - nur einmal je Liste. */
function freezeLanes(lanes: HTMLElement) {
  if (shopState.laneBreak.listId === state.activeListId && shopState.laneBreak.key != null) return;
  if (getComputedStyle(lanes).columnCount !== '2') return;
  const box = lanes.getBoundingClientRect();
  const mid = box.left + box.width / 2;
  const rtl = getComputedStyle(lanes).direction === 'rtl';
  const first = laneGroups(lanes).find((g) => {
    if (g.hidden) return false;
    const b = g.getBoundingClientRect();
    return rtl ? b.right <= mid : b.left >= mid;
  });
  if (!first) return;
  shopState.laneBreak = { listId: state.activeListId, key: laneKey(first) };
  applyLaneFreeze(lanes);
}

/** Builds the rows of one group from its items and the renderer of one row. */
type RowsMarkup = (items: ShoppingItem[], render: (item: ShoppingItem) => Markup) => Markup | Markup[];

/**
 * The rows of the first build through row-fill: placeholders in their height
 * (markup strings of utils/row-fill.ts, entering as foreign markup), each
 * filled later with the nodes of its drawn row. Every later build draws whole.
 */
function filledRows(fill: ReturnType<typeof beginRowFill>, doc: Document): RowsMarkup {
  // Die Zeichen bleiben Platzhalter: drawRowIcons zeichnet sie je Happen.
  return (items, render) => (fill.lazy
    ? html`${foreign(fill.rows(items, (item: ShoppingItem) => elementsOf(render(item), doc, { icons: false })))}`
    : items.map(render));
}

/**
 * @param {RowsMarkup} [rows]
 *   baut die Zeilen einer Kategorie - der erste Aufbau setzt dort Platzhalter
 *   (utils/row-fill.ts)
 */
export function renderItems(rows: RowsMarkup = (items, render) => items.map(render)): Markup {
  const visibleItems = filterItemsByShop(state.items, state.shopFilter);
  if (state.groupMode === 'shop') {
    const { groups, ticked } = listShopSections(visibleItems);
    return html`${groups.map(([key, label, items], idx) => {
      const collapsed = state.collapsedShops.has(key);
      const rowsId = `shopping-shop-rows-${idx}`;
      return html`
    <div class="list-group item-shop-group" data-shop-group="${key}" ?hidden=${!items.length}>
      <h2 class="list-group__title">
        <button type="button" class="list-group__toggle" data-shop-toggle="${key}"
                aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="${rowsId}">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${collapsed ? ' list-group__chevron--collapsed' : ''}"></i>
          <span>${label}</span>
        </button>
        <span class="list-group__count">${items.length}</span>
      </h2>
      <div class="row-carrier" id="${rowsId}" ?hidden=${collapsed}>
        ${rows(items, renderItem)}
      </div>
    </div>`;
    })}${renderTickedSection(ticked)}`;
  }

  const { groups, ticked } = listSections(visibleItems);
  if (state.shopFilter === 'all') pruneCollapsedCategories(groups);
  // Geteilte Gruppen-Grammatik (styles/list-row.css): .list-group ordnet,
  // .row-carrier trägt die Fläche und die Trennlinien. Die Zeilen selbst
  // sind flächenlos - vorher war Einkaufen eine Trennlinien-Liste und der Vorrat
  // eine Kartenliste, dieselbe Sache in zwei Paradigmen (Critique 2026-07-30).
  //
  // Gruppenkopf als echter Knopf im h2 (#1039, Muster aus tasks.js/#812): nur
  // ein <button> kennt die Tastatur und traegt aria-expanded ueberhaupt. Die
  // Zeilen (.row-carrier) bleiben bei [hidden] im DOM - ein Rerender wuerde
  // Sortable-Instanzen und Swipe-Closures verwerfen, nur um eine Gruppe
  // zuzuklappen.
  return html`${groups.map(([cat, items], idx) => {
    const key = categoryStorageKey(cat);
    const collapsed = state.collapsedCategories.has(key);
    const rowsId = `shopping-category-rows-${idx}`;
    return html`
    <div class="list-group item-category" data-category="${cat}" ?hidden=${!items.length}>
      <h2 class="list-group__title">
        <button type="button" class="list-group__toggle" data-category-toggle="${key}"
                aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="${rowsId}">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${collapsed ? ' list-group__chevron--collapsed' : ''}"></i>
          <span>${categoryLabel(cat)}</span>
        </button>
        <span class="list-group__count">${items.length}</span>
      </h2>
      <div class="row-carrier" id="${rowsId}" ?hidden=${collapsed}>
        ${rows(items, renderItem)}
      </div>
    </div>`;
  })}${renderTickedSection(ticked)}`;
}

/**
 * Der Abschnitt „Abgehakt" (#1816): EINE Gruppe am Listenende, von Haus aus
 * zu. Dieselbe Grammatik wie ein Kategoriekopf - Knopf im h2, Winkel, Wort,
 * Zaehlstand -, damit er sich bedient wie die Gruppen darueber.
 *
 * DER ZAEHLSTAND GEHOERT ZUM NAMEN DES KNOPFS (`aria-labelledby` auf Wort und
 * Zahl): zugeklappt ist die Zahl alles, was der Abschnitt ueber seinen Inhalt
 * sagt. Sie steht als eigener Knoten da, weil `syncGroupChrome` sie beim
 * Wandern einer Zeile fortschreibt.
 *
 * Steht auch leer im DOM (`hidden`): der erste abgehakte Artikel braucht
 * seinen Traeger, ohne dass die Liste neu gebaut wird.
 */
function renderTickedSection(ticked: ShoppingItem[]): Markup {
  const open = state.tickedOpen;
  return html`
    <div class="list-group item-ticked" ?hidden=${!ticked.length}>
      <h2 class="list-group__title">
        <button type="button" class="list-group__toggle" data-ticked-toggle
                aria-expanded="${open ? 'true' : 'false'}" aria-controls="shopping-ticked-rows"
                aria-labelledby="shopping-ticked-label shopping-ticked-count">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${open ? '' : ' list-group__chevron--collapsed'}"></i>
          <span id="shopping-ticked-label">${t('shopping.tickedSection')}</span>
        </button>
        <span class="list-group__count" id="shopping-ticked-count">${ticked.length}</span>
      </h2>
      <div class="row-carrier" id="shopping-ticked-rows" ?hidden=${!open}>
        ${ticked.map(renderItem)}
      </div>
    </div>`;
}
