/**
 * Modul: Vorrat (Pantry)
 * Zweck: Bestand, Lagerort und Mindesthaltbarkeit der Vorräte verwalten (#596)
 * Abhängigkeiten: /api.js
 *
 * Die vierte Seite des Küchen-Kreislaufs: Mahlzeiten planen, Rezepte kochen,
 * Einkauf besorgen - und hier steht, was tatsächlich im Haus ist.
 */

import { t } from '/i18n.js';
import { renderKitchenTabsBar, mountKitchenSearchTrailing } from '/utils/kitchen-tabs.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { pageToolsMenuHtml, installPopoverMenus } from '/utils/popover-menu.js';
import { mountLoadError } from '/utils/empty-state.js';
import { todayKey } from '/shared/date.js';
import { pantryFilterFromSearch } from '/utils/pantry-status.js';
import { pantryMod, pantryHooks, state, expandedProducts } from './state.ts';
import { readOnly } from './common.ts';
import { loadPantry } from './data.ts';
import { replayParkedSteps } from './stock.ts';
import { renderFilters } from './views/filters.ts';
import { openItemModal } from './dialogs/item.ts';
import { openLocationManager } from './dialogs/locations.ts';
import { onListClick } from './events.ts';
import { renderList } from './views/list.ts';

// --------------------------------------------------------
// Render
// --------------------------------------------------------
export async function render(container: HTMLElement, { user }: { user?: { id?: unknown } | null } = {}) {
  pantryMod._container = container;
  // The owner of a step parked on a pagehide (outbox.ts): another user on
  // this device does not get it. A retry after a load error keeps it.
  if (user !== undefined) pantryMod._userId = Number.isInteger(user?.id) ? Number(user!.id) : null;
  state.todayKey = todayKey();
  // Frische Seite: die Chip-Leiste darf beim ersten Zeichnen wieder scrollen.
  pantryMod._scrolledFilter = null;
  expandedProducts.clear();
  // Deep-Link der Dashboard-Kachel „Läuft bald ab" (`?filter=expired|soon`).
  // Trifft der Chip gerade nichts, setzt die Chip-Leiste ohnehin auf „Alle"
  // zurück - ein veralteter Link endet nie in einer leeren Liste.
  const linkedFilter = pantryFilterFromSearch(window.location.search);
  if (linkedFilter) state.filter = linkedFilter;

  const page = document.createElement('div');
  page.className = 'pantry-page app-page app-page--reading page-measure--narrow';
  page.dataset.composition = 'reading';

  // sr-only: die Küchen-Tab-Leiste benennt das Modul bereits sichtbar -
  // dieselbe Kopf-Grammatik wie Mahlzeiten/Rezepte/Einkauf.
  const title = document.createElement('h1');
  title.className = 'sr-only';
  title.textContent = t('nav.pantry');

  // Eine geteilte Live-Region für die ganze Seite statt einer je Zeile.
  const live = document.createElement('div');
  live.id = 'pantry-live';
  live.className = 'sr-only';
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');

  // Kanonischer Kopf, Gruppen-Variante (siehe .page-toolbar--in-group in
  // layout.css): Suche im __center-Slot, Lagerort-Verwaltung im __actions-Slot -
  // dieselbe Slot-Ordnung wie in den drei Geschwister-Tabs.
  const toolbar = document.createElement('div');
  // Kein --narrow (Re-Critique 2026-09-27, D3): der Kuechenkopf gehoert der
  // Kuechen-Leiste und endet an ihrer Kante wie in den drei Geschwister-Tabs -
  // sonst sprang die angedockte Primaeraktion beim Tabwechsel zwischen
  // Lesemass (x 865) und Leistenkante (x 1288). Test: test-meals.js (D3).
  toolbar.className = 'page-toolbar page-toolbar--in-group';
  // Die Suche IST der Center-Slot (Re-Critique 2026-09-27, D4): Breite und
  // Stelle traegt page-search.css, wie in Dokumenten - kein Wrapper.
  toolbar.insertAdjacentHTML('beforeend', `
    ${renderPageSearch({
      id: 'pantry-search',
      // Label und Placeholder aus demselben Key: „Vorrat durchsuchen" benennt
      // das Feld vollständig, wie in notes/contacts/documents. Ein eigener
      // Label-Key wäre ein Schlüssel über 23 Locales ohne zusätzliche Aussage.
      label: t('pantry.searchPlaceholder'),
      placeholder: t('pantry.searchPlaceholder'),
      value: state.query,
      clearLabel: t('common.searchClear'),
      // FELD STATT LUPE AUCH MOBIL (R20, Re-Critique 2026-10-17 a2 P2-4):
      // die Zeile unter der Kuechen-Leiste trug nur Lupe und Ortsnadel, 65px
      // fuer zwei Icons. Wie bei den Rezepten (R19) fuellt das Feld die Zeile,
      // die Lagerorte bleiben daneben.
      className: 'pantry-search page-toolbar__center page-search--field',
    })}
    ${readOnly() ? '' : `<div class="page-toolbar__actions">
      ${pageToolsMenuHtml({
        id: 'pantry-tools-menu',
        label: t('common.moreActions'),
        // KUECHENKOPF (Kopfregel mobil, 2026-09-26): die Verwaltung steht im
        // EINEN Werkzeugmenue. Mit einem einzigen Eintrag wird daraus der
        // direkte Knopf (pageToolsMenuHtml, R16): "Lagerorte verwalten" mit
        // map-pin wie im Inventar - "archive" war dasselbe Zeichen wie der
        // Vorrat-Tab darueber (A4, P3). Kommt ein zweiter Eintrag dazu, ist es
        // von selbst wieder das Menue.
        // Regel 7 in utils/module-access.js: der AUFRUFER nimmt den Ausloeser
        // weg. Bei `pantry: read` endete jede Handlung im Verwalter (anlegen,
        // umbenennen, sortieren, loeschen) im 403.
        items: [{ action: 'manage-locations', label: t('pantry.manageLocations'), icon: 'map-pin' }],
      })}
    </div>`}`);

  // DIE CHIPREIHE STEHT IM SCROLLPORT (Kopfregel mobil, Regel 3): als erstes
  // Kind von #pantry-list scrollt sie mit der Liste weg, statt dauerhaft 60px
  // ueber dem Port zu belegen (A8: fix bis y181). renderList() ersetzt nur,
  // was HINTER ihr steht.
  const filters = document.createElement('div');
  filters.className = 'page-chip-row pantry-filters';
  filters.id = 'pantry-filters';
  filters.setAttribute('role', 'group');
  filters.setAttribute('aria-label', t('common.filters'));
  filters.hidden = true;

  // Hier stand der Slot für die Sammelaktions-Leiste. Sie ist seit Etappe 5
  // eine Pille in der unteren Shell-Zone (utils/bulk-pill.js) und braucht in
  // dieser Seite gar keinen Platz mehr - weder im Scroller, wo sie bis
  // 2026-07-30 wegscrollte, noch darüber, wo sie eine Zeile kostete.

  const list = document.createElement('div');
  list.className = 'list-scroller page-scrollport pantry-list';
  list.dataset.scrollPort = 'pantry';
  list.id = 'pantry-list';
  list.setAttribute('aria-busy', 'true');
  list.append(filters);
  list.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 6, lines: 2 }));

  const fab = document.createElement('button');
  fab.className = 'page-fab';
  fab.type = 'button';
  fab.id = 'fab-new-pantry-item';
  fab.setAttribute('aria-label', t('pantry.addItem'));
  fab.dataset.dockLabel = t('newLabel.pantry');
  fab.insertAdjacentHTML('beforeend', '<i data-lucide="plus" aria-hidden="true"></i>');

  // KEINE SEITENSPALTE (R24, E2). Hier stand ab 60rem das Nebenpanel „Im
  // Blick" mit dem, was bald ablaeuft - dieselben Artikel wie der Chip
  // „Laeuft bald ab" mit seinem Zaehler und wie das Etikett an der Zeile, also
  // dreimal dieselbe Aussage (Critique 2026-10-26, G3-Vorrat-P2-1). Die
  // Chipreihe mit ihren Zaehlern IST die Kennzahl der Flaeche; die Liste steht
  // auf dem Lesemass wie in jeder Breite.
  const body = document.createElement('div');
  body.className = 'pantry-body';
  body.append(list);

  page.append(title, live, toolbar, body, fab);
  container.replaceChildren(page);
  renderKitchenTabsBar(container, '/pantry');

  mountKitchenSearchTrailing({
    toolbar, container,
    searchId: 'pantry-search',
    ariaLabel: t('pantry.searchPlaceholder'),
    btnClass: 'pantry-search-toggle',
  });

  if (window.lucide) window.lucide.createIcons({ el: container });

  // Geteilter Baustein statt eigenem Input (utils/page-search.js): Lupe,
  // Leeren-Knopf, `<label for>` und die mobilen Eingabe-Attribute liegen dort
  // einmal. Der Vorrat baute sie privat nach und hatte keines davon; die
  // Beschriftung trug der Placeholder, der beim Tippen verschwindet.
  // Die Debounce (Default 200ms) ist hier der eigentliche Gewinn: renderList()
  // zeichnet die gesamte Liste neu, vorher bei jedem Tastendruck.
  // Handle im Modul halten: der Zurücksetzen-Pfad des Treffer-Leerzustands
  // braucht `clear()`, nicht nur `input.value = ''`.
  pantryMod._search = wirePageSearch(toolbar, {
    id: 'pantry-search',
    onQuery: (value: string) => {
      state.query = value.trim();
      renderList();
    },
  });

  installPopoverMenus(toolbar);
  toolbar.querySelector('[data-action="manage-locations"]')?.addEventListener('click', openLocationManager);
  fab.addEventListener('click', () => openItemModal('create'));

  filters.addEventListener('click', (e) => {
    const chip = (e.target as Element).closest<HTMLElement>('[data-filter]');
    if (!chip) return;
    state.filter = chip.dataset.filter!;
    renderFilters();
    renderList();
  });

  list.addEventListener('click', onListClick);
  // The row menu of a product without batches (its delete) is a popover menu.
  installPopoverMenus(list);

  try {
    await loadPantry();
  } catch (err) {
    renderLoadError(list, err);
    return;
  }

  renderFilters();
  renderList();
  // A step the last page could not send before it ended (#3339/3).
  if (!readOnly()) replayParkedSteps();
}

/**
 * Der Vorrat war der einzige Tab mit einem echten Fehlerzustand - und zeigte
 * als Erklärung `[object Object]`, weil die Beschreibung den rohen Servertext
 * durchreichte (Critique P0, 2026-07-30). `mountLoadError()` nimmt jetzt das
 * Fehlerobjekt selbst entgegen und liest daraus nur den Statuscode.
 */
function renderLoadError(list: HTMLElement, err: unknown) {
  list.removeAttribute('aria-busy');
  mountLoadError(list, {
    title: t('pantry.loadErrorTitle'),
    description: t('common.loadErrorDescription'),
    error: err,
    retryLabel: t('common.retry'),
    onRetry: () => render(pantryMod._container!),
  });
}

// The calls from a lower part up into a higher one (state.ts, pantryHooks).
pantryHooks.renderList = renderList;

export { __test } from './test-hooks.ts';
