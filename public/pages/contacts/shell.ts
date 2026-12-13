/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { wireScrollFade } from '/utils/ux.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { pageToolsMenuHtml, pageToolsActionEl, installPopoverMenus } from '/utils/popover-menu.js';
import { splitViewDetailHtml } from '/utils/master-detail.js';
import { findPageFab } from '/utils/fab.js';
import { openFilterSheet, filterChipHtml } from '/utils/filter-sheet.js';
import { state } from './state.ts';
import { catLabel, contactById, readOnly } from './common.ts';
import { filterCategoryKeys, wireWheelToRow } from './views/filters.ts';
import { renderList, runContactMenuAction } from './views/list.ts';
import { deleteContact } from './delete.ts';
import { enterSelectMode, exitSelectMode, toggleContactSelection } from './select-mode.ts';
import { openContactModal } from './dialogs/contact-form.ts';
import { openContactById } from './views/detail.ts';
import { openContactCategoryManager } from './dialogs/category-manager.ts';
import { onImportFile } from './dialogs/import.ts';

/**
 * Die Kopf-Aktionen der Seite - als eigene Funktion, damit sich messen laesst,
 * WAS bei `contacts: read` uebrig bleibt.
 *
 * DREI VON VIER SCHREIBEN NUR, UND KEINE DAVON HING AN EINER CSS-REGEL. Der
 * Kategorie-Verwalter legt an und loescht, der Auswahlmodus hat als einzige
 * Aktion „Loeschen" (seine Pille zeigt sonst nur „Alle auswaehlen"), und der
 * Import legt Kontakte an. Die Primaeraktion steht hier NICHT: sie ist der FAB
 * (#fab-new-contact), den die Shell am Zeigergeraet in diesen Slot dockt
 * (Re-Critique 2026-09-27, D3), und `html[data-module-readonly]` blendet ihn
 * aus (layout.css).
 *
 * DIE DREI STEHEN IM EINEN WERKZEUGMENUE (Kopfregel mobil, DESIGN.md,
 * 2026-09-26). Als Kategorien-Icon, „Auswaehlen" (130px) und „Import" (103px)
 * fuellten sie mobil eine eigene Kopfzeile (A5 P2-4); im Menue tragen sie Icon
 * UND Text. Bei `contacts: read` bliebe das Menue leer - dann gibt es gar
 * keinen Knopf, nicht einen, der ins Leere oeffnet.
 *
 * Der AUSSTIEG aus dem Auswahlmodus bleibt sichtbar: „Abbrechen" steht,
 * solange ausgewaehlt wird, im Kopf (wie in den Dokumenten und in Apples
 * Fotos) - ein Modus, den man nur ueber ein Menue verlassen kann, waere eine
 * Falle. Die Datei-Auswahl des Imports bleibt ein verstecktes `<input>`; der
 * Menue-Eintrag loest es aus.
 */
export function toolbarActionsHtml() {
  return `${readOnly() ? '' : `
          <button type="button" class="btn btn--secondary" id="contacts-select-cancel" hidden>${esc(t('common.cancel'))}</button>
          ${pageToolsMenuHtml({
            id: 'contacts-tools-menu',
            label: t('common.moreActions'),
            items: [
              { action: 'select-mode', label: t('contacts.selectButton'), icon: 'list-checks' },
              { action: 'import-vcard', label: t('contacts.importTooltip'), icon: 'upload' },
              { separator: true },
              { action: 'manage-categories', label: t('contacts.manageCategories'), icon: 'tags' },
            ],
          })}
          <input type="file" id="contacts-import-input" accept=".vcf,text/vcard" hidden>`}`;
}

/**
 * EIN BENANNTES ZIEL SCHLAEGT EINEN ALTEN FILTER - dieselbe Regel wie in den
 * Rezepten (#936). `state` ueberlebt den Seitenwechsel: wer vorhin nach
 * "Weber" gesucht oder auf "Aerzte" gefiltert hat und jetzt aus der globalen
 * Suche per `?open=<id>` kommt, saehe links eine Liste ohne den Kontakt
 * (oder "keine Treffer") und rechts dessen Detail ohne Zeile - und der
 * naechste Listenaufbau raeumte die Auswahl samt Adresse ab. Der alte Filter
 * ist kein Zusammenhang, den jemand fuer diesen Sprung gewaehlt hat.
 *
 * Bedingungslos und VOR dem Bau des Suchfelds, wie in den Rezepten: ob der
 * Kontakt den Filter besteht, steht erst nach dem Laden fest, und bis dahin
 * zeigte das Feld einen Begriff, nach dem die Liste gleich nicht mehr
 * filtert. Die Adresse selbst loest weiter nur der Baustein ein.
 */
export function dropFiltersForDeepLink() {
  if (!new URLSearchParams(location.search).has('open')) return;
  state.searchQuery = '';
  state.activeCategory = null;
}

export function openContactCategoryFilter() {
  const keys = filterCategoryKeys();
  const active = state.activeCategory || '';
  const chips = [
    filterChipHtml({ filter: 'contacts-category', value: '', label: t('contacts.filterAll'), active: !active }),
    ...state.categories.filter((c) => keys.includes(c.key))
      .map((c) => filterChipHtml({ filter: 'contacts-category', value: c.key, label: catLabel(c.key), active: c.key === active })),
  ].join('');
  const panel = openFilterSheet({
    groups: [{ heading: t('contacts.categoryLabel'), html: `<div class="filter-panel__chips" role="group" aria-label="${esc(t('contacts.categoryLabel'))}">${chips}</div>` }],
    anchor: () => state._container?.querySelector('#contacts-category-filter'),
    onReset: () => { state.activeCategory = null; renderList(); },
  });
  panel?.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip[data-filter="contacts-category"]');
    if (!chip) return;
    panel.querySelectorAll('.filter-chip[data-filter="contacts-category"]').forEach((el) => {
      const on = el === chip;
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    state.activeCategory = chip.dataset.value || null;
    renderList();
  });
}

export function renderPage(container) {
  container.replaceChildren();
  // LISTE + DETAIL (Breitenregel, DESIGN.md): die Seite bleibt im Lesemass,
  // bis die Modulflaeche die Schwelle erreicht; dann steht rechts der Kontakt.
  // Der bisherige Scrollport ist die linke Spalte und behaelt seine Klassen -
  // `.split-view` nimmt seinen Platz in der Flex-Spalte ein, damit beide
  // Spalten fuer sich scrollen.
  container.insertAdjacentHTML('beforeend', `
    <div class="contacts-page app-page app-page--reading app-page--list-detail page-measure--narrow" data-composition="reading">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--narrow page-toolbar--title-tools contacts-toolbar">
        <h1 class="page-toolbar__title">${t('contacts.title')}</h1>
        ${renderPageSearch({ id: 'contacts-search', label: t('contacts.searchPlaceholder'), placeholder: t('contacts.searchPlaceholder'), value: state.searchQuery, clearLabel: t('common.searchClear'), className: 'contacts-toolbar__search page-toolbar__center' })}
        <div class="page-toolbar__actions">${toolbarActionsHtml()}</div>
      </div>
      <div id="contacts-status" class="sr-only" role="status" aria-live="polite"></div>
      <div class="split-view contacts-split">
        <div id="contacts-list" class="contacts-list page-scrollport split-view__list" data-scroll-port="contacts" aria-busy="true">
          <div class="contacts-filters page-chip-row" id="contacts-filters" role="group" aria-label="${t('contacts.categoryLabel')}" data-pending></div>
          <div id="contacts-rows" class="contacts-rows">${renderSkeletonList({ rows: 6, lines: 2 })}</div>
        </div>
        ${splitViewDetailHtml({
          id: 'contacts',
          label: t('contacts.detailPaneLabel'),
          empty: { icon: 'contact-round', title: t('contacts.pickOne'), hint: t('contacts.pickOneHint') },
        })}
      </div>
      <button class="page-fab" id="fab-new-contact" aria-label="${t('contacts.newContactLabel')}" data-dock-label="${t('newLabel.contacts')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>
    </div>
  `);

  if (window.lucide) lucide.createIcons({ el: container });
}

export function bindListEvents() {
  // Listen-Interaktionen EINMALIG delegieren (der #contacts-list-Container bleibt
  // über alle renderList()-Aufrufe hinweg bestehen; nur seine Kinder werden ersetzt).
  const listEl = state._container.querySelector('#contacts-list');
  listEl.addEventListener('click', async (e) => {
    // EIN RIEGEL VOR DEN SCHREIB-ZWEIGEN. Das Markup nimmt die Affordanz, das
    // hier nimmt auch dem uebrig gebliebenen Knoten die Wirkung - ein Menue aus
    // einem aelteren Render findet denselben Riegel.
    if (readOnly() && e.target.closest('[data-action="delete"], [data-action="empty-cta"]')) return;

    const menuItem = e.target.closest('.popover-menu__item[data-action^="contact-"]');
    if (menuItem) { runContactMenuAction(menuItem.dataset.action, contactById(menuItem.dataset.id)); return; }

    const del = e.target.closest('[data-action="delete"]');
    if (del) { await deleteContact(parseInt(del.dataset.id, 10)); return; }
    if (e.target.closest('[data-action="empty-cta"]')) {
      document.querySelector('.page-fab')?.click();
      return;
    }
    if (e.target.closest('[data-action="reset-filters"]')) {
      state._search?.clear();
      state.searchQuery    = '';
      state.activeCategory = null;
      state._container.querySelectorAll('.contact-filter-chip').forEach((chip) => {
        const on = chip.dataset.cat === '';
        chip.classList.toggle('filter-chip--active', on);
        chip.classList.toggle('contact-filter-chip--active', on);
        chip.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderList();
      return;
    }
    // Ein Weg fuer beide Formen: in der Spalte waehlt der Klick aus, darunter
    // oeffnet er die Leseansicht (openNarrow unten).
    const open = e.target.closest('[data-open]');
    if (open) {
      if (state._md) state._md.open(open.dataset.open, open);
      else openContactById(open.dataset.open);
    }
  });
  // Positionierung, aria-expanded, Fokus und Pfeiltasten der Zeilenmenues
  // kommen aus installPopoverMenus(_container) weiter unten (Kanon-Baustein).

  // Auswahl-Modus: ein Tipp auf die Zeile waehlt oder waehlt ab - immer ueber
  // ihren Kreis, damit Zeile und Knopf nicht zweimal umschalten.
  listEl.addEventListener('click', (e) => {
    const row = e.target.closest('.contact-item--select');
    if (row) toggleContactSelection(row.querySelector('[data-select]'));
  });
}

export function bindChrome(container) {
  // Werkzeugmenue: die Eintraege laufen ueber data-action (popover-menu.js
  // schliesst das Panel in der Capture-Phase, bevor ein Dialog aufgeht).
  installPopoverMenus(state._container);
  const toolbar = state._container.querySelector('.contacts-toolbar');
  toolbar.addEventListener('click', (e) => {
    const item = pageToolsActionEl(e.target);
    if (!item || item.disabled || readOnly()) return;
    const action = item.dataset.action;
    if (action === 'manage-categories') openContactCategoryManager();
    else if (action === 'select-mode') enterSelectMode();
    // Der Klick auf den Eintrag ist die Nutzergeste, die der Datei-Dialog braucht.
    else if (action === 'import-vcard') state._container.querySelector('#contacts-import-input')?.click();
  });

  // Suche
  state._search = wirePageSearch(state._container, {
    id: 'contacts-search',
    onQuery: (value) => {
      state.searchQuery = value.trim();
      renderList();
    },
  });

  // Kategorie-Filter: Rand-Fade-Affordanz für die scrollende Chipzeile
  // (geteilte has-fade-*-Konvention, Audit F-06 — Scrollbalken ist versteckt).
  wireScrollFade(state._container.querySelector('#contacts-filters'));
  wireWheelToRow(state._container.querySelector('#contacts-filters'));
  state._container.querySelector('#contacts-filters').addEventListener('click', (e) => {
    if (e.target.closest('#contacts-category-filter')) { openContactCategoryFilter(); return; }
    const chip = e.target.closest('[data-cat]');
    if (!chip) return;
    state._container.querySelectorAll('.contact-filter-chip').forEach((c) => {
      const on = c === chip;
      c.classList.toggle('filter-chip--active', on);
      c.classList.toggle('contact-filter-chip--active', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    state.activeCategory = chip.dataset.cat || null;
    renderList();
  });

  // Neu
  // Den Anlegeweg blendet CSS aus (html[data-module-readonly]); der Handler
  // bleibt trotzdem gesperrt - ausgeblendet ist nicht unerreichbar.
  const addHandler = () => { if (!readOnly()) openContactModal({ mode: 'create' }); };
  findPageFab('fab-new-contact').addEventListener('click', addHandler);

  // Auswahl-Modus (opt-in): Einstieg im Werkzeugmenue, Ausstieg per
  // „Abbrechen" im Kopf oder Escape; die Aktionen stehen in der Pille.
  state._container.querySelector('#contacts-select-cancel')?.addEventListener('click', () => exitSelectMode());

  // vCard-Import: parsen, dann eine Auswahl-Vorstufe zeigen (nichts wird
  // ungefragt angelegt). Die eigentliche Anlage passiert in openImportSelectionModal.
  state._container.querySelector('#contacts-import-input')?.addEventListener('change', onImportFile);

  // Tastatur-Shortcuts (Power-User): „/" fokussiert die Suche, Escape verlaesst
  // die Auswahl. „n" legt NICHT hier an: das tut der Kurzbefehl der Shell ueber
  // den FAB (triggerPageFab, router.js), der Nur-lesen schon abfaengt - ein
  // zweiter Handler hier oeffnete den Dialog ein zweites Mal.
  // document-Level, weil sie auch ohne Fokus in der Liste greifen sollen. Der
  // Router bietet keinen Page-Teardown — daher meldet sich der Listener selbst ab,
  // sobald sein Seiten-Container (Closure) aus dem DOM entfernt wurde.
  const pageRoot = container;
  const onKey = (e) => {
    if (!pageRoot.isConnected) { document.removeEventListener('keydown', onKey); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.getElementById('shared-modal-overlay')) return; // Modal offen
    if (state.selectMode && e.key === 'Escape') { exitSelectMode(); return; }
    const el = e.target;
    const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
      || el.tagName === 'SELECT' || el.isContentEditable);
    if (typing) return;
    if (e.key === '/') {
      e.preventDefault();
      pageRoot.querySelector('#contacts-search')?.focus();
    }
  };
  document.addEventListener('keydown', onKey);
}
