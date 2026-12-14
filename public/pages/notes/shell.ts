/**
 * The frame of the notes page: head with search and tools menu, the scroll port with filter row
 * and grid, the add button, and the wiring of all of them.
 * Part of the notes page; the entry and the order of the parts: notes/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import { wireScrollFade } from '/utils/ux.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { pageToolsMenuHtml, pageToolsActionEl, installPopoverMenus } from '/utils/popover-menu.js';
import { findPageFab } from '/utils/fab.js';
import { state } from './state.ts';
import { readOnly, mayChange, noteById } from './common.ts';
import { toggleCheck } from './checklist.ts';
import { renderGrid } from './views/grid.ts';
import { togglePin, deleteNote } from './actions.ts';
import { openNoteModal } from './dialogs/note-editor.ts';
import { openNoteCategoryManager } from './dialogs/category-manager.ts';

/**
 * Der Rahmen der Seite, bevor die Daten da sind.
 *
 * Modus `full`, nicht `reading`: das Masonry-Raster reflowt nach seinem
 * EIGENEN Platz (bis vier Spalten ab 1200px Container, notes.css) und ist
 * die Seite. Ein Lesemass wuerde entweder den Kopf bei 720px enden lassen,
 * waehrend das Raster daneben weiterlaeuft, oder das Raster auf zwei bis drei
 * Spalten stutzen. Kopf und Koerper enden deshalb beide an der Nutzbreite.
 *
 * KATEGORIEN VERWALTEN STEHT IM WERKZEUGMENUE (Kopfregel mobil, 2026-09-26):
 * am Desktop war es ein 131px-Textknopf neben der Suche, mobil ein loses Icon
 * - Verwaltung, die im Kopf so laut stand wie die Suche (A8). Der Traeger
 * behaelt die Klasse `notes-manage-categories`: an ihr blendet die Shell den
 * Verwaltungsweg bei Nur-lesen aus (layout.css), auch wenn sich das Recht
 * ohne Neuladen aendert.
 *
 * DER AKTIONS-SLOT DES KANONKOPFS (Re-Critique 2026-09-27, D3): in ihn dockt
 * die Shell am Zeigergeraet den FAB mit seinem Nomen an (dockFabIntoToolbar) -
 * ohne Slot schwebte er weiter. Er steht auch bei Nur-lesen, dann leer; unter
 * 1024px blendet die Shell einen leeren Slot aus.
 */
function pageMarkup() {
  return html`
    <div class="notes-page app-page app-page--full app-page--fold-head" data-composition="full">
      <div class="page-toolbar page-toolbar--title-tools page-toolbar--fold-search notes-toolbar">
        <h1 class="page-toolbar__title">${t('notes.title')}</h1>
        ${foreign(renderPageSearch({ id: 'notes-search', label: t('notes.searchPlaceholder'), placeholder: t('notes.searchPlaceholder'), value: state.filterQuery, clearLabel: t('common.searchClear'), className: 'notes-toolbar__search page-toolbar__center' }))}
        <div class="page-toolbar__actions">
          ${readOnly() ? nothing : html`
          <div class="notes-manage-categories notes-toolbar__tools">
            ${foreign(pageToolsMenuHtml({ id: 'notes-tools-menu', label: t('common.moreActions'), foldSearch: { input: 'notes-search', label: t('notes.searchPlaceholder') }, items: [
              { action: 'manage-categories', label: t('category.manageTitle'), icon: 'tags' },
            ] }))}
          </div>`}
        </div>
      </div>
      <div class="notes-scroll page-scrollport" data-scroll-port="notes">
        <!-- DIE CHIPREIHE IST DAS ERSTE KIND DES PORTS (Kopfregel mobil,
             2026-09-26). Zwischen Kopf und Port kostete sie dauerhaft 65px
             (Port ab y=179 statt 114), die auch der Kopf-Kollaps nicht
             zurueckholte (A8); hier scrollt sie mit dem Raster weg. -->
        <!-- DIE REIHE HAELT IHREN PLATZ, BIS DIE DATEN DA SIND (R20, Re-Critique
             2026-10-17 a2 P2-3: CLS 0,067). Sie stand verborgen und erschien
             nach dem Laden - das Raster sprang um ihre Hoehe nach unten. In
             einem Haushalt mit zwei Personen steht sie fast immer; ohne
             Auswahl faellt sie nach dem Laden weg (renderFilters). -->
        <div class="notes-filters page-chip-row" id="notes-filters" aria-hidden="true" data-pending>
          <span class="skeleton notes-filters__skeleton"></span><span class="skeleton notes-filters__skeleton"></span><span class="skeleton notes-filters__skeleton"></span>
        </div>
        <div id="notes-grid" class="notes-grid" aria-busy="true">${foreign(renderSkeletonList({ rows: 5, lines: 3 }))}</div>
      </div>
      <button class="page-fab" id="fab-new-note" aria-label="${t('notes.addNoteLabel')}" data-dock-label="${t('newLabel.notes')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>
    </div>
  `;
}

/** Draws the frame into the page container, before the data is there. */
export function renderPage(container: HTMLElement) {
  draw(container, pageMarkup());
  if (window.lucide) window.lucide.createIcons({ el: container });
}

/**
 * Ein Klick im Raster: anpinnen, loeschen, abhaken oder die Karte oeffnen.
 */
export async function onGridClick(e: Event) {
  const target = e.target as Element;
  // EIN RIEGEL FUER ALLE SCHREIB-ZWEIGE dieses Handlers (anpinnen, loeschen,
  // abhaken). Das Markup oben nimmt die Affordanz, das hier nimmt auch dem
  // uebrig gebliebenen Knoten die Wirkung. Eine Positivliste braucht dieser
  // Handler nicht: sein einziger lesender Zweig ist die Karte selbst, und die
  // steht unter dem Riegel.
  const schreibweg = target.closest('[data-action="pin"], [data-action="delete"], .note-md-box[data-md-line]');
  if (schreibweg && readOnly()) { e.stopPropagation(); return; }
  const notenweg = target.closest<HTMLElement>('[data-action="pin"], [data-action="delete"]');
  if (notenweg && !mayChange(noteById(notenweg.dataset.id))) { e.stopPropagation(); return; }

  const pinBtn = target.closest<HTMLElement>('[data-action="pin"]');
  if (pinBtn) { e.stopPropagation(); await togglePin(parseInt(pinBtn.dataset.id ?? '', 10)); return; }

  const delBtn = target.closest<HTMLElement>('[data-action="delete"]');
  if (delBtn) { e.stopPropagation(); await deleteNote(parseInt(delBtn.dataset.id ?? '', 10)); return; }

  // Ein Haken auf der Karte darf die Notiz nicht oeffnen (#704) - sonst
  // schluege der Zettel bei jedem Abhaken auf, und genau die drei Schritte
  // sollten ja wegfallen.
  const box = target.closest<HTMLElement>('.note-md-box[data-md-line]');
  if (box) {
    e.stopPropagation();
    const owner = box.closest<HTMLElement>('.note-card[data-id]');
    if (owner) await toggleCheck(parseInt(owner.dataset.id ?? '', 10), box);
    return;
  }

  // Der Mehr-Knopf und sein Menue haengen im DOM der Karte: ein Tipp auf
  // Ausloeser oder Menuepolster oeffnet nicht die Notiz.
  if (target.closest('.popover-menu, .popover-menu__trigger')) return;

  // [data-action="open"] fällt bewusst durch auf den Karten-Zweig darunter —
  // der Button liegt in der Karte, ein Treffer reicht.
  const card = target.closest<HTMLElement>('.note-card[data-id]');
  if (card) {
    const note = state.notes.find((n) => n.id === parseInt(card.dataset.id ?? '', 10));
    if (note) openNoteModal({ mode: 'edit', note });
  }
}

/** Wires head, filter row, add button and search after the first draw with data. */
export function bindEvents(container: HTMLElement, signal?: AbortSignal) {
  const filterFade = wireScrollFade(container.querySelector('#notes-filters'));
  signal?.addEventListener('abort', () => filterFade.destroy(), { once: true });

  // Der Anlegeweg ist per CSS ausgeblendet (html[data-module-readonly]),
  // der Handler bleibt trotzdem gesperrt: ausgeblendet ist nicht dasselbe wie
  // unerreichbar (derselbe Satz wie am FAB in waste.js).
  const addHandler = () => { if (!readOnly()) openNoteModal({ mode: 'create' }); };
  // Das Werkzeugmenue: Positionierung, Light-Dismiss und Pfeiltasten aus der
  // geteilten Popover-Mechanik, der Klick ueber `data-action` am Kopf.
  installPopoverMenus(container);
  container.querySelector('.notes-toolbar')?.addEventListener('click', (e) => {
    if (pageToolsActionEl(e.target, 'manage-categories') && !readOnly()) {
      // Der Fokus steht auf einem Eintrag, den das Menue gerade versteckt hat;
      // der Dialog gaebe ihn beim Schliessen dorthin zurueck und er fiele aufs
      // Dokument. Also vorher auf den Knopf, der das Menue geoeffnet hat.
      container.querySelector<HTMLElement>('.notes-toolbar .page-tools-btn')?.focus();
      openNoteCategoryManager();
    }
  });
  findPageFab('fab-new-note')!.addEventListener('click', addHandler);

  state._search = wirePageSearch(container, {
    id: 'notes-search',
    delay: 0,
    onQuery: (value) => {
      state.filterQuery = value;
      renderGrid();
    },
  });
}
