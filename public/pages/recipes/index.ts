/**
 * Modul: Rezepte (Recipes)
 * Zweck: Gespeicherte Rezepte verwalten und in den Essensplan uebernehmen
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { elementsOf, foreign } from '/utils/lit-draw.ts';
import { renderKitchenTabsBar, mountKitchenSearchTrailing } from '/utils/kitchen-tabs.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.ts';
import { ensureMealTypeNames } from '/utils/meal-types.ts';
import { releaseAddressOnClose, splitViewDetailHtml } from '/utils/master-detail.ts';
import { state, recipesMod, recipesHooks } from './state.ts';
import { openRecipeSheet, mountRecipeDetail } from './views/master-detail.ts';
import { loadRecipes, loadCategories, loadShoppingLists, loadPlannedRecipes } from './data.ts';
import { renderSourceFilter } from './views/source-filter.ts';
import { renderRecipeList, fabEl } from './views/list.ts';
import { openRecipeModal } from './dialogs/recipe-form.ts';
import { onSplitClick } from './actions.ts';
import { openRecipeImport } from './dialogs/import.ts';
import { readOnly } from './access.ts';

/**
 * Oeffnet das per ?open=<id> benannte Rezept, wenn es in der geladenen Liste steht.
 *
 * Lesen statt Bearbeiten: wer aus dem Essensplan kommt, will kochen, nicht
 * aendern - dieselbe Entscheidung wie beim Antippen einer Zeile. Unter der
 * Schwelle oeffnet das Rezept seit R19 als Leseblatt (wie Kontakte, Inventar,
 * Aufgaben), nicht mehr als Aufklapper in der Liste.
 *
 * Ein Rezept ohne Detailinhalt (keine Zutaten, keine Notiz, keine Quelle) hat
 * kein Leseblatt. Dann bleibt das Scrollen als das, was zu holen ist: die
 * Zeile zeigen, statt still nichts zu tun.
 */
export function openRecipeFromQuery() {
  const raw = new URLSearchParams(window.location.search).get('open');
  const id = Number.parseInt(raw ?? '', 10);
  if (!Number.isInteger(id)) return;

  const row = recipesMod._container?.querySelector(`.recipe-row-item[data-id="${id}"]`);
  if (!row) return;
  row.scrollIntoView({ block: 'nearest' });

  // In der Detailspalte hat der Baustein das Rezept beim Einhaengen schon
  // ausgewaehlt - er liest denselben Parameter (`param: 'open'` in
  // mountRecipeDetail).
  if (recipesMod._md?.isSplit()) return;

  const recipe = state.recipes.find((r) => r.id === id);
  if (recipe && row.querySelector('[data-action="open-detail"]')) {
    openRecipeSheet(recipe);
    // Das Leseblatt schliesst - `?open=` geht mit ihm (R22, D2). Die wartende
    // Zuordnung beendet das Blatt selbst (openRecipeSheet, onClose).
    releaseAddressOnClose('open', raw!);
  }
}

export async function render(container: HTMLElement, { signal }: { signal?: AbortSignal | null } = {}) {
  recipesMod._container = container;
  recipesMod._md = null;
  recipesMod._paneId = null;

  // `state` ueberlebt den Seitenwechsel. Wer zuletzt nach "Suppe" gesucht oder
  // auf Mealie gefiltert hat, kaeme sonst per Deep-Link auf eine Liste zurueck,
  // in der das verlangte Rezept gar nicht steht - und der Sprung endete
  // wortlos im Nichts. Ein benanntes Ziel schlaegt einen alten Filter, also
  // faellt der weg, und zwar VOR dem Bau des Suchfelds, damit die Zeile darueber
  // nicht einen Begriff zeigt, nach dem die Liste nicht mehr filtert (#936).
  if (new URLSearchParams(window.location.search).has('open')) {
    state.query = '';
    state.sourceFilter = 'all';
    state.cookableOnly = false;
  }

  // `app-page--list-detail`: Regime „Liste + Detail" der Breitenregel
  // (DESIGN.md). Unter der Schwelle bleibt es Lesemass, ab 65rem Modulflaeche
  // steht rechts das ausgewaehlte Rezept (utils/master-detail.ts).
  //
  // sr-only Titel: die geteilte Kitchen-Tabs-Leiste labelt das Modul bereits
  // sichtbar — konsistent mit Mahlzeiten/Einkauf. Der FAB ist die einzige
  // Create-Affordanz (kein redundanter sichtbarer Kopf-Titel mehr).
  //
  // Suchfeld über der Liste: Rezepte waren als einziges Kitchen-Modul nicht
  // durchsuchbar (Audit A1-21).
  // Kanonischer Kopf in der Gruppen-Variante: --in-group gibt Akzentstreifen und
  // oberste Sticky-Position an die .kitchen-tabs-bar darüber ab, die beides schon
  // trägt. Genau der Doppelstreifen aus Issue #577 war der Grund, warum diese
  // Zeile vorher als eigene .recipes-toolbar gebaut war - mit dem Ergebnis, dass
  // alle vier Küchen-Tabs eine andere Kopf-Grammatik hatten (Critique
  // 2026-07-29). Die Variante löst den Konflikt, ohne den Kopf zu meiden.
  // Kein --narrow (Re-Critique 2026-09-27, D3): der Kuechenkopf gehoert der
  // Kuechen-Leiste und endet an ihrer Kante wie in den drei Geschwister-Tabs -
  // sonst sprang die angedockte Primaeraktion beim Tabwechsel zwischen
  // Lesemass (x 865) und Leistenkante (x 1288). Test: test-kitchen-cascade.js (D3).
  //
  // Geteilter Baustein (utils/page-search.ts) statt eines eigenen Inputs. Er
  // bringt Lupe, Leeren-Knopf, `<label for>` und die mobilen Eingabe-Attribute
  // mit; der Nachbau hatte keines davon und ließ den Placeholder die
  // Beschriftung tragen, die beim ersten Zeichen verschwindet.
  // Die Suche IST der Center-Slot (Re-Critique 2026-09-27, D4): Breite und
  // Stelle traegt page-search.css, wie in Dokumenten - kein Wrapper, keine
  // Modulbreite. Label und Placeholder aus demselben Key, wie im Vorrat und in
  // den drei Referenzmodulen: „Rezepte durchsuchen" benennt das Feld
  // vollständig. Feld statt Lupe auch mobil (R19): die Zeile traegt nur die Suche.
  const search = renderPageSearch({
    id: 'recipes-search',
    label: t('recipes.searchPlaceholder'),
    placeholder: t('recipes.searchPlaceholder'),
    value: state.query,
    clearLabel: t('common.searchClear'),
    className: 'recipes-search page-toolbar__center page-search--field',
  });

  // Trigger im __actions-Slot statt einer eigenen Pillen-Zeile darunter -
  // dieselbe Behandlung wie „Lagerorte verwalten" im Vorrat (btn--icon im
  // Kopf, kein zusätzliches Kopf-Element). Die frühere Chip-Reihe brauchte auf
  // schmalen Bildschirmen eine ganze eigene Zeile, nur für drei Optionen, von
  // denen fast immer "Alle" aktiv ist. Nur sichtbar, sobald mindestens ein
  // gespiegeltes Rezept existiert (renderSourceFilter füllt/versteckt sie nach
  // dem Laden).
  //
  // SLOT UND FILTER SIND ZWEI KNOTEN. In `.page-toolbar__actions` dockt der
  // Router auf dem Desktop den FAB an (dockFabIntoToolbar in shell/router/fab-dock.ts). Solange
  // der Slot selbst der Filter war, stand der „Neues Rezept"-Knopf ohne
  // gespiegelte Rezepte in einem `hidden`-Container, und mit ihnen warf
  // renderSourceFilter() ihn per replaceChildren() aus dem DOM. Der Slot wird
  // deshalb nie ausgeblendet und nie geleert; der Filter hat seinen eigenen
  // Container darin (test:hidden-cascade haelt beides).
  //
  // Die Liste: Lade-Skeleton bis loadRecipes() aufgelöst ist (Router blendet
  // den Wrapper bereits vor dem Daten-await ein). Kein wireScrollFade mehr: die
  // Liste kachelt nicht länger mit 320px-Mindestbreite, sondern ist eine
  // Zeilenliste in der 720er-Lesespalte. Der frühere 32px-Überlauf bei 320px
  // war eine Eigenschaft des Rasters und ist mit ihm weg.
  //
  // Liste + Detail: der Scrollport wird `.split-view__list` und steht mit der
  // Detailspalte in einer Huelle an seinem bisherigen Platz. Unter der
  // Schwelle ist die Spalte `display: none` und die Huelle eine Flex-Spalte -
  // die Liste steht wie vorher. Der Kuechenkopf (kitchen-tabs) sitzt ausserhalb
  // der Seitenwurzel und laeuft damit ueber beide Spalten.
  //
  // Der FAB entsteht per DOM-API (fabEl, der Router dockt ihn um) und steht hier
  // als Knoten; seine Icons zeichnet elementsOf() mit.
  const fab = fabEl();
  const [page] = elementsOf(html`<div class="recipes-page app-page app-page--reading app-page--list-detail page-measure--narrow" data-composition="reading">
    <h1 class="sr-only">${t('nav.recipes')}</h1>
    <div class="page-toolbar page-toolbar--in-group">${foreign(search)}<div class="page-toolbar__actions"><div class="recipes-source-filter" id="recipes-source-filter" hidden></div>${readOnly() ? nothing : html`<button type="button" class="btn btn--ghost btn--icon" id="recipes-import"
      aria-label="${t('recipes.csv.action')}" title="${t('recipes.csv.action')}" @click=${openRecipeImport}><i data-lucide="file-up" class="icon-md" aria-hidden="true"></i></button>`}</div></div>
    <div class="recipes-cookable-filters filter-chips" id="recipes-cookable-filters" hidden></div>
    <div class="split-view"><div class="list-scroller page-scrollport recipes-list split-view__list" data-scroll-port="recipes" id="recipes-list" aria-busy="true">${foreign(renderSkeletonList({ rows: 5, lines: 2 }))}</div>${foreign(splitViewDetailHtml({
      id: 'recipes',
      label: t('recipes.detailPaneLabel'),
      empty: { icon: 'book-text', title: t('recipes.pickOne'), hint: t('recipes.pickOneHint') },
    }))}</div>${fab ?? nothing}</div>`, container.ownerDocument);
  const toolbar = page.querySelector<HTMLElement>('.page-toolbar')!;
  const split = page.querySelector<HTMLElement>('.split-view')!;
  const list = page.querySelector<HTMLElement>('#recipes-list')!;
  container.replaceChildren(page);
  renderKitchenTabsBar(container, '/recipes');

  mountKitchenSearchTrailing({
    toolbar, container,
    searchId: 'recipes-search',
    ariaLabel: t('recipes.searchPlaceholder'),
    btnClass: 'recipes-search-toggle',
  });

  // Positionierung und Schliessen der Zeilen-Ueberlaufmenues. Idempotent, haengt an
  // der stabilen Seitenwurzel - die Liste darin wird bei jedem Filter neu gebaut.
  installPopoverMenus(page);

  // Die Kuechen-Leiste und der Such-Knopf daneben entstehen per DOM-API
  // (renderKitchenTabsBar, mountKitchenSearchTrailing): ihre Icons zeichnet
  // dieser Aufruf, die der Seite brachte elementsOf() schon mit.
  if (window.lucide) window.lucide.createIcons({ el: container });

  await Promise.all([loadRecipes(), loadCategories(), loadShoppingLists(), loadPlannedRecipes(), ensureMealTypeNames()]);
  // Ein Seitenwechsel waehrend des Ladens: die Seite ist schon abgebaut, ein
  // Einhaengen jetzt schriebe in eine fremde Adresse.
  if (signal?.aborted || !page.isConnected) return;
  renderSourceFilter();
  // VOR dem ersten Listenbau: der Baustein loest `?open=` beim Einhaengen ein
  // und braucht dafuer die geladenen Rezepte, nicht die Zeilen -
  // renderRecipeList() setzt danach die Markierung (refresh).
  recipesMod._md = mountRecipeDetail(split, signal);
  renderRecipeList();

  // Deep-Link: ?open=<id> klappt das Rezept auf und scrollt es ins Bild.
  // Dieselbe Schreibweise wie in Kontakten und auf der Startseite, damit nicht
  // jedes Modul seinen eigenen Parameter erfindet.
  //
  // Gebraucht wird er von den Essenskarten (#936): ein Essen liess sich mit
  // einem Rezept verknuepfen, aber die Verknuepfung hatte keinen Ausgang - der
  // Aktionsknopf gab es nur fuer eine externe `recipe_url`, nicht fuer ein
  // Rezept aus dem eigenen Haus.
  openRecipeFromQuery();

  // Bei `read` gibt es keinen FAB (fabEl). Der Riegel selbst sitzt in
  // openRecipeModal() - dort muenden alle Anlege- und Bearbeitungswege.
  fab?.addEventListener('click', () => openRecipeModal('create'));

  // Handle im Modul halten: der Zurücksetzen-Pfad des Suchtreffer-Leerzustands
  // braucht `clear()`, nicht nur `input.value = ''` - sonst bliebe der
  // Leeren-Knopf über einem leeren Feld stehen.
  recipesMod._search = wirePageSearch(toolbar, {
    id: 'recipes-search',
    onQuery: (value) => {
      state.query = value.trim();
      renderRecipeList();
    },
  });

  page.querySelector<HTMLElement>('#recipes-cookable-filters')?.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement | null)?.closest('[data-cookable-filter]')) return;
    state.cookableOnly = !state.cookableOnly;
    renderRecipeList();
  });

  // An der Huelle, nicht an der Liste: die Kreislauf-Ausgaenge und die
  // Vorrats-Zuordnung stehen in der Spalten-Darstellung in der Detailspalte,
  // mit denselben `data-action`-Knoepfen wie im Aufklapper.
  split.addEventListener('click', (e) => onSplitClick(e, list));

  // Kein eigener keydown-Handler mehr: das Aufklappen sitzt auf einem echten
  // <button>, der Enter und Space von sich aus verarbeitet. Der frühere Handler
  // gehörte zur Karte, die role="button" trug und damit ein Bedienelement mit
  // Bedienelementen darin war.
}

recipesHooks.onSplitClick = onSplitClick;
recipesHooks.openRecipeFromQuery = openRecipeFromQuery;
recipesHooks.openRecipeImport = openRecipeImport;

export { __test } from './test-hooks.ts';
