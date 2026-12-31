/**
 * The page frame: the head with its search and tools menu, the filter row, the list with the
 * detail column and the FAB, and their listeners.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { pageToolsMenuHtml, pageToolsActionEl } from '/utils/popover-menu.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { splitViewDetailHtml } from '/utils/master-detail.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { inventoryState, state } from './state.ts';
import { readOnly } from './common.ts';
import { INVENTORY_PATH, syncCategoryFromAddress, scrollListToTop, mdAddress } from './filters.ts';
import { renderListBody, syncDetailTop, renderList, selectCategory } from './views/list.ts';
import { openItemModal } from './dialogs/item-form.ts';
import { openLocationManager, openCategoryManager } from './dialogs/managers.ts';

/**
 * Das Werkzeugmenue im Kopf. Beide Eintraege sind Verwaltung (Orte,
 * Kategorien) und schreiben - bei `read` faellt das Menue ganz weg, der
 * Aufrufer versteckt den Ausloeser (Regel 7 in utils/module-access.ts).
 */
export function inventoryTools(): Markup {
  if (readOnly()) return nothing;
  return html`
    <div class="page-toolbar__actions">
      ${foreign(pageToolsMenuHtml({
        id: 'inventory-tools-menu',
        label: t('common.moreActions'),
        items: [
          { action: 'manage-locations', label: t('inventory.manageLocations'), icon: 'map-pin' },
          { action: 'manage-categories', label: t('inventory.manageCategories'), icon: 'tags' },
        ],
      }))}
    </div>`;
}

/** The nodes of the page frame that render() and the wiring reach. */
export interface InventoryFrame {
  page: HTMLElement;
  toolbar: HTMLElement;
  filters: HTMLElement;
  list: HTMLElement;
  split: HTMLElement;
  fab: HTMLButtonElement;
}

/** The page frame: head with search and tools, filter row, list with the detail column, FAB. */
export function buildInventoryFrame(): InventoryFrame {
  const page = document.createElement('div');
  // Breitenregel (DESIGN.md, 2026-09-26): Inventar gehoert zu Liste + Detail,
  // weil es eine Leseansicht hat (openDetailView). Unter der Schwelle steht es
  // auf dem Lesemass (`reading` bleibt die Modusrolle), ab der Schwelle stehen
  // Liste und Detailspalte nebeneinander (utils/master-detail.ts). Das
  // fruehere 960er-Mass (`data`) ist abgeschafft. Die Zeilentraeger lesen das
  // Mass der Seite (Guard in test-frontend-audit.js); ohne die Rolle enden Kopf
  // und Bedienzeilen neben ihrem eigenen Koerper.
  page.className = 'inventory-page app-page app-page--reading app-page--list-detail';
  page.dataset.composition = 'reading';

  // Sichtbarer Seitentitel statt sr-only: nur ein echtes .page-toolbar__title
  // loest das Absender-Siegel der Shell aus (shell/router/fab-dock.ts#wireToolbar,
  // headSealIcon), das jedes andere Modul schon automatisch zeigt - Icon +
  // Name, direkt vor dem Titel, aus derselben Quelle wie der Sidebar-Eintrag.
  const toolbar = document.createElement('div');
  // Werkzeuge in der Titelzeile (DESIGN.md, Kopfregel mobil 1a; Critique R17):
  // Such-Icon und Werkzeugmenue sind zwei Icon-Knoepfe und keine eigene Zeile
  // wert - mobil stand der Kopf dreizeilig (114px, in einer Kategorie 154px)
  // neben Dokumente und Gesundheit mit 65px.
  toolbar.className = 'page-toolbar page-toolbar--narrow page-toolbar--wrap page-toolbar--title-tools inventory-toolbar';
  // Kopfregel mobil (DESIGN.md, 2026-09-26): Lagerorte und Kategorien sind
  // Verwaltung, nicht Ansicht - sie stehen im EINEN Werkzeugmenue mit Icon UND
  // Text statt als zwei unbeschriftete Icons in einer eigenen Kopfzeile. Die
  // Suche ist selbst der Slot (`page-toolbar__center`), nicht in einen Wrapper
  // geschachtelt: so greift ihre Icon-Form mobil wie in den Dokumenten (A6 P1-1).
  draw(toolbar, html`
    ${foreign(renderPageSearch({
      id: 'inventory-search',
      label: t('inventory.searchPlaceholder'),
      placeholder: t('inventory.searchPlaceholder'),
      value: state.query,
      clearLabel: t('common.searchClear'),
      className: 'inventory-search page-toolbar__center',
    }))}
    ${inventoryTools()}`, 'beforeend');
  draw(toolbar, html`<h1 class="page-toolbar__title">${t('nav.inventory')}</h1>`, 'afterbegin');

  const filters = document.createElement('div');
  filters.className = 'inventory-filters';
  filters.id = 'inventory-filters';
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', t('inventory.filterGroupLabel'));
  // Die Reihe haelt ihren Platz, bis die Daten da sind (R23 S11, wie die
  // Kontakte): versteckt geladen erschien sie mit den Chips und schob Liste
  // und Detail um ihre Hoehe nach unten (1440x900, 4x CPU: Layout-Shift
  // 0,035). Ob es Chips gibt, entscheidet erst updateFilterChips().
  filters.dataset.pending = '';

  const list = document.createElement('div');
  list.className = 'inventory-list split-view__list';
  list.id = 'inventory-list';
  draw(list, html`${foreign(renderSkeletonList({ rows: 4, lines: 2 }))}`, 'beforeend');

  // Liste + Detail: die Liste bleibt, wie sie war, und bekommt rechts die
  // Detailspalte. Unter der Schwelle ist die Spalte `display: none` und die
  // Huelle ein unsichtbarer Block (layout.css, `.split-view`).
  const split = document.createElement('div');
  split.className = 'split-view';
  split.append(list);
  draw(split, html`${foreign(splitViewDetailHtml({
    id: 'inventory',
    label: t('inventory.detailPaneLabel'),
    empty: { icon: 'package', title: t('inventory.pickOne'), hint: t('inventory.pickOneHint') },
  }))}`, 'beforeend');

  const fab = document.createElement('button');
  fab.className = 'page-fab';
  fab.type = 'button';
  fab.setAttribute('aria-label', t('inventory.addItem'));
  // Am Zeigergeraet dockt der FAB als beschrifteter Knopf in den Modulkopf; ohne
  // dockLabel bleibt er dort still leer (Guard in test-control-cascade-pages.js). Das
  // Substantiv kommt aus dem gemeinsamen newLabel-Register, damit alle Module
  // ihre primaere Aktion gleich benennen. Regel aus v2.8.0, also nach der Basis
  // dieses Zweigs.
  fab.dataset.dockLabel = t('newLabel.inventory');
  draw(fab, html`<i data-lucide="plus" aria-hidden="true"></i>`, 'beforeend');


  return { page, toolbar, filters, list, split, fab };
}

/** The listeners of the frame: history, tools, search, filter chips, FAB, the sticky detail column. */
export function wireInventoryFrame({ page, toolbar, filters, split, fab }: InventoryFrame, signal: AbortSignal | undefined) {
  // Zurueck/Vor ueber Eintraege mit verschiedenem Chip (eine Auswahl legt
  // ihren Eintrag samt `?category=` an). Der Router fragt danach den Baustein
  // (`handleMasterDetailPopstate`), der dank `mdAddress` jeden Filterstand als
  // dieselbe Seite erkennt und nur die Auswahl aus `?open=` nachzieht.
  //
  // DIE REIHENFOLGE ZWISCHEN DIESEM HOERER UND DEM BAUSTEIN IST NICHT FEST:
  // der Router fragt den Baustein in einem `.then`, und der Browser leert die
  // Microtasks nach JEDEM Hoerer - gemessen lief der Baustein ZUERST, noch auf
  // der alten Liste. Deshalb zieht die Seite die Auswahl nach dem Neuaufbau
  // selbst aus der Adresse nach - dasselbe Ziel, in welcher Reihenfolge auch
  // immer.
  window.addEventListener('popstate', () => {
    if (location.pathname !== INVENTORY_PATH || !state.items.length) return;
    if (!syncCategoryFromAddress()) return;
    renderListBody();
    syncDetailTop(page, split.querySelector<HTMLElement>('.split-view__detail'));
    scrollListToTop();
    if (!inventoryState._md?.isSplit()) return;
    const open = mdAddress.read(location);
    if (open) inventoryState._md.select(open, { history: 'none' });
    else inventoryState._md.clear({ history: 'none' });
  }, { signal });
  toolbar.addEventListener('click', (e) => {
    const item = pageToolsActionEl(e.target) as HTMLButtonElement | null;
    if (!item || item.disabled || readOnly()) return;
    if (item.dataset.action === 'manage-locations') openLocationManager();
    else if (item.dataset.action === 'manage-categories') openCategoryManager();
  });

  inventoryState._search = wirePageSearch(toolbar, {
    id: 'inventory-search',
    onQuery: (value: string) => { state.query = value.trim(); renderList(); },
  });

  filters.addEventListener('click', (e) => {
    const chip = (e.target as Element).closest<HTMLElement>('[data-category]');
    if (!chip) return;
    selectCategory(chip.dataset.category || null);
  });
  wireScrollFade(filters);

  fab.addEventListener('click', () => openItemModal('create'));

  // Die Detailspalte klebt unter dem Kopf, waehrend die Liste mit der Seite
  // scrollt (inventory.css). Inventar hat keinen eigenen Scrollport - der Kopf
  // klebt in #main-content -, also braucht die Spalte seine Hoehe als Versatz.
  // Gemessen statt als Token, weil der Kopf in langen Locales umbricht.
  const syncHeadBlock = () => {
    page.style.setProperty('--inventory-head-block', `${toolbar.offsetHeight}px`);
    syncDetailTop(page, split.querySelector<HTMLElement>('.split-view__detail'));
  };
  syncHeadBlock();
  // Beim Scrollen wandert die Oberkante der Spalte vom Ruhe- zum Klebestand
  // (syncDetailTop); ein Messwert je Frame reicht.
  let detailTopFrame = 0;
  document.getElementById('main-content')?.addEventListener('scroll', () => {
    if (detailTopFrame) return;
    detailTopFrame = requestAnimationFrame(() => {
      detailTopFrame = 0;
      syncDetailTop(page, split.querySelector<HTMLElement>('.split-view__detail'));
    });
  }, { passive: true, signal });
  if (typeof ResizeObserver === 'function') {
    const headRo = new ResizeObserver(syncHeadBlock);
    headRo.observe(toolbar);
    signal?.addEventListener('abort', () => headRo.disconnect(), { once: true });
  }
}
