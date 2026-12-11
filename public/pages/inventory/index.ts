/**
 * Page: Inventory
 * Purpose: record what the household owns - location, category, purchase price, deadlines.
 *          Locations (two levels) and categories are managed through the same category manager
 *          component that budget uses for its categories and subcategories.
 *
 * Entry of the inventory page: render() and __test. The parts are ordered from the bottom up (a
 * part imports only parts before it): state, common, data, filters, the views of the list and of
 * the history, the dialogs, the read view, the managers, the shell, the deep link, the test hooks,
 * this entry. The list calls the read view and the item form through `inventoryHooks`
 * (state.ts), which this entry installs.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { loadErrorSentence } from '/utils/friendly-error.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { pageToolsActionEl, installPopoverMenus } from '/utils/popover-menu.js';
import { mountMasterDetail, splitViewDetailHtml } from '/utils/master-detail.js';
import { wireScrollFade } from '/utils/ux.js';
import { inventoryState, inventoryHooks, state } from './state.ts';
import { readOnly, mayChangeItem } from './common.ts';
import { loadLocations, loadCategories, loadItems } from './data.ts';
import { INVENTORY_PATH, syncCategoryFromAddress, scrollListToTop, mdAddress, isShownCategory, categoryFromAddress, writeFilterAddress } from './filters.ts';
import { renderListBody, syncDetailTop, renderList, selectCategory, updateAttentionBadge } from './views/list.ts';
import { openItemModal } from './dialogs/item-form.ts';
import { openItemDetail } from './views/detail.ts';
import { openLocationManager, openCategoryManager } from './dialogs/managers.ts';
import { inventoryToolsHtml } from './shell.ts';
import { revealDeepLinkedItem, openItemNarrow, onInventoryModeChange } from './deep-link.ts';

inventoryHooks.openItemDetail = openItemDetail;
inventoryHooks.openItemModal = openItemModal;

export { __test } from './test-hooks.ts';

export async function render(container, { signal, user } = {}) {
  inventoryState._container = container;
  inventoryState._userId = user?.id ?? null;
  inventoryState._md = null;

  const page = document.createElement('div');
  // Breitenregel (DESIGN.md, 2026-09-26): Inventar gehoert zu Liste + Detail,
  // weil es eine Leseansicht hat (openDetailView). Unter der Schwelle steht es
  // auf dem Lesemass (`reading` bleibt die Modusrolle), ab der Schwelle stehen
  // Liste und Detailspalte nebeneinander (utils/master-detail.js). Das
  // fruehere 960er-Mass (`data`) ist abgeschafft. Die Zeilentraeger lesen das
  // Mass der Seite (Guard in test-frontend-audit.js); ohne die Rolle enden Kopf
  // und Bedienzeilen neben ihrem eigenen Koerper.
  page.className = 'inventory-page app-page app-page--reading app-page--list-detail';
  page.dataset.composition = 'reading';

  // Sichtbarer Seitentitel statt sr-only: nur ein echtes .page-toolbar__title
  // loest das Absender-Siegel der Shell aus (router.js#wireToolbar,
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
  toolbar.insertAdjacentHTML('beforeend', `
    ${renderPageSearch({
      id: 'inventory-search',
      label: t('inventory.searchPlaceholder'),
      placeholder: t('inventory.searchPlaceholder'),
      value: state.query,
      clearLabel: t('common.searchClear'),
      className: 'inventory-search page-toolbar__center',
    })}
    ${inventoryToolsHtml()}`);
  toolbar.insertAdjacentHTML('afterbegin', `<h1 class="page-toolbar__title">${esc(t('nav.inventory'))}</h1>`);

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
  list.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 4, lines: 2 }));

  // Liste + Detail: die Liste bleibt, wie sie war, und bekommt rechts die
  // Detailspalte. Unter der Schwelle ist die Spalte `display: none` und die
  // Huelle ein unsichtbarer Block (layout.css, `.split-view`).
  const split = document.createElement('div');
  split.className = 'split-view';
  split.append(list);
  split.insertAdjacentHTML('beforeend', splitViewDetailHtml({
    id: 'inventory',
    label: t('inventory.detailPaneLabel'),
    empty: { icon: 'package', title: t('inventory.pickOne'), hint: t('inventory.pickOneHint') },
  }));

  const fab = document.createElement('button');
  fab.className = 'page-fab';
  fab.type = 'button';
  fab.setAttribute('aria-label', t('inventory.addItem'));
  // Am Zeigergeraet dockt der FAB als beschrifteter Knopf in den Modulkopf; ohne
  // dockLabel bleibt er dort still leer (Guard in test-frontend-audit.js). Das
  // Substantiv kommt aus dem gemeinsamen newLabel-Register, damit alle Module
  // ihre primaere Aktion gleich benennen. Regel aus v2.8.0, also nach der Basis
  // dieses Zweigs.
  fab.dataset.dockLabel = t('newLabel.inventory');
  fab.insertAdjacentHTML('beforeend', '<i data-lucide="plus" aria-hidden="true"></i>');

  page.append(toolbar, filters, split, fab);
  container.replaceChildren(page);

  if (window.lucide) window.lucide.createIcons({ el: container });

  installPopoverMenus(container);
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
    syncDetailTop(page, split.querySelector('.split-view__detail'));
    scrollListToTop();
    if (!inventoryState._md?.isSplit()) return;
    const open = mdAddress.read(location);
    if (open) inventoryState._md.select(open, { history: 'none' });
    else inventoryState._md.clear({ history: 'none' });
  }, { signal });
  toolbar.addEventListener('click', (e) => {
    const item = pageToolsActionEl(e.target);
    if (!item || item.disabled || readOnly()) return;
    if (item.dataset.action === 'manage-locations') openLocationManager();
    else if (item.dataset.action === 'manage-categories') openCategoryManager();
  });

  inventoryState._search = wirePageSearch(toolbar, {
    id: 'inventory-search',
    onQuery: (value) => { state.query = value.trim(); renderList(); },
  });

  filters.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-category]');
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
    syncDetailTop(page, split.querySelector('.split-view__detail'));
  };
  syncHeadBlock();
  // Beim Scrollen wandert die Oberkante der Spalte vom Ruhe- zum Klebestand
  // (syncDetailTop); ein Messwert je Frame reicht.
  let detailTopFrame = 0;
  document.getElementById('main-content')?.addEventListener('scroll', () => {
    if (detailTopFrame) return;
    detailTopFrame = requestAnimationFrame(() => {
      detailTopFrame = 0;
      syncDetailTop(page, split.querySelector('.split-view__detail'));
    });
  }, { passive: true, signal });
  if (typeof ResizeObserver === 'function') {
    const headRo = new ResizeObserver(syncHeadBlock);
    headRo.observe(toolbar);
    signal?.addEventListener('abort', () => headRo.disconnect(), { once: true });
  }

  try {
    await Promise.all([
      loadLocations(),
      loadCategories(),
      loadItems(),
      api.get('/preferences').then((res) => { inventoryState._householdCurrency = res.data?.currency ?? 'EUR'; }).catch(() => {}),
    ]);
    if (signal?.aborted) return;
    // Der Chip steht in der Adresse, nicht im Modulzustand vom letzten Besuch.
    if (isShownCategory(categoryFromAddress())) {
      state.activeCategory = categoryFromAddress();
    } else {
      if (categoryFromAddress()) writeFilterAddress({ category: null, open: new URLSearchParams(location.search).get('open') });
      state.activeCategory = null;
    }
    revealDeepLinkedItem(split);
    renderList();
    inventoryState._md = mountMasterDetail({
      root: split,
      signal,
      address: mdAddress,
      // `?open=` AUCH AM TELEFON (R22, aus S1): die globale Suche fuehrt mit
      // `/inventory?open=<id>` hierher, und unter der Schwelle stand dann nur
      // die Liste - der Treffer blieb zu. Wie in den Kontakten oeffnet der
      // Link jetzt das Leseblatt (openItemNarrow); Schliessen nimmt den
      // Parameter wieder aus der Adresse (Baustein, narrow 'sheet').
      deepLinkNarrow: true,
      renderDetail: (id, body, ctx) => {
        const item = state.items.find((i) => String(i.id) === id);
        if (!item) return false;
        return openItemDetail(item, { pane: body, signal: ctx.signal });
      },
      openNarrow: openItemNarrow,
      onEnter: (id) => {
        const item = state.items.find((i) => String(i.id) === id);
        if (item && mayChangeItem(item)) openItemModal('edit', item);
      },
      onModeChange: onInventoryModeChange,
    });
    signal?.addEventListener('abort', () => { inventoryState._md = null; }, { once: true });
    updateAttentionBadge();
  } catch (err) {
    window.yuvomi?.showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    list.replaceChildren();
  }
}
