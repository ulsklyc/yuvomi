/**
 * Entry of the documents page (Family Documents: grid/list document management with local
 * uploads, DMS links and member visibility): render(), the only module the router loads.
 * The parts beside it are layered from the bottom up, and a part imports only parts of a
 * lower layer: state.ts (module state: `state`, `docState` and `docHooks`), the shared
 * helpers (common, access, filters, data, context-menu), the views (views/), errors.ts, the
 * dialogs (dialogs/), the actions (document-actions, folder-actions, select-mode), the page
 * events and this entry. A lower part that has to call up into a higher one goes through
 * `docHooks`, which this entry installs, so no runtime import runs upwards.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { renderPageSearch } from '/utils/page-search.ts';
import { findPageFab } from '/utils/fab.ts';
import { createPageController } from '/utils/page-lifecycle.ts';
import { browserThumbRenderers, createDocumentThumbs } from '/utils/document-thumbs.ts';
import { mountPaperlessFolders } from '/components/paperless-folders.ts';
import { docState, docHooks, setDocumentThumbs, state } from './state.ts';
import { readOnly } from './access.ts';
import { stillShown } from './common.ts';
import { closeContextMenu } from './context-menu.ts';
import { loadMembers, loadFolders, loadMetaOptions, loadDocuments } from './data.ts';
import { openDmsLinkModal } from './dialogs/dms-link.ts';
import { openDocumentModal } from './dialogs/document.ts';
import { openFolderModal } from './dialogs/folder.ts';
import { openDocumentViewer, renderViewerFallback } from './dialogs/viewer.ts';
import { bindPageEvents, clearSearch, resetFilters } from './page-events.ts';
import {
  exitSelectMode,
  enterSelectMode,
  toggleSelectAll,
  archiveSelected,
  updateSelectUI,
  moveSelected,
} from './select-mode.ts';
import {
  renderCategoryChips,
  renderExpiringChip,
  renderPersonChip,
  renderFolderBrowser,
  renderCategoryBrowser,
} from './views/facets.ts';
import { renderDmsHeaderBtn } from './views/frame.ts';
import { listClasses, renderDocuments } from './views/list.ts';
import { documentsToolsMenuMarkup, syncToolsMenu } from './views/tools-menu.ts';

export { __test } from './test-hooks.ts';

/** The part of the router context this page reads. */
interface DocumentsRouteContext {
  user?: { id: number } | null;
  signal?: AbortSignal;
}

export async function render(container: HTMLElement, context: DocumentsRouteContext = {}) {
  docState._container = container;
  docState._paperlessFolders = null;
  state.currentUserId = context.user?.id ?? null;
  docState._pageController?.abort();
  docState._pageController = createPageController(context.signal);
  setDocumentThumbs(createDocumentThumbs({ signal: docState._pageController.signal, renderers: browserThumbRenderers() }));
  docState._pageController.signal.addEventListener('abort', () => {
    docState._thumbObserver?.disconnect();
    docState._thumbObserver = null;
    // Das Menue haengt im Body: nach "Zurueck" stuende es sonst ueber der naechsten Seite.
    closeContextMenu();
  }, { once: true });
  // Der Modulzustand ueberlebt den Seitenwechsel, also auch das gewaehlte Archiv.
  // Vor dem ersten Zeichnen, damit das Segment zeigt, was geladen wird.
  if (linkedDocumentId() && state.status !== 'active') {
    state.status = 'active';
    state.selectMode = false;
    state.selected.clear();
  }
  draw(container, html`
    <div class="documents-page app-page app-page--full app-page--fold-head" data-composition="full">
      ${/* SPRUNGMARKE (Re-Critique 2026-09-25, Sam): 33 Tab-Stopps bis zum
           ersten Dokument, 16 davon in der Ordnerliste. Dasselbe Muster wie
           "Zum Inhalt springen" der Shell (shell/router/app-shell.ts): `.sr-only`, sichtbar
           nur bei Tastaturfokus (layout.css, .sr-only:focus-visible). */ nothing}
      <a class="sr-only documents-skip" href="#documents-list" data-documents-skip>${t('documents.skipToDocuments')}</a>
      <div class="page-toolbar page-toolbar--wrap page-toolbar--title-tools page-toolbar--fold-search documents-toolbar">
        <h1 class="page-toolbar__title">${t('documents.title')}</h1>
        ${foreign(renderPageSearch({ id: 'documents-search', label: t('documents.searchPlaceholder'), placeholder: t('documents.searchPlaceholder'), value: state.query, clearLabel: t('common.searchClear'), className: 'documents-local-only documents-toolbar__search page-toolbar__center' }))}
        <div class="page-toolbar__actions">
          <button class="documents-local-only btn btn--secondary documents-dms-link-btn" id="documents-dms-link-btn" type="button"
                  title="${t('documents.linkFromDms')}" aria-label="${t('documents.linkFromDms')}" hidden>
            <i data-lucide="link" class="icon-md" aria-hidden="true"></i>
            <span class="documents-dms-link-btn__label">${t('documents.linkFromDms')}</span>
          </button>
          ${/* DIE ANSICHTSWAHL IST DAS KANON-SEGMENT (D1, Critique 2026-10-16):
                `.segmented` in der Icon-Variante statt einer runden Eigen-Pille
                - dieselbe Form wie Aufgaben und Kalender. */ nothing}
          <div class="documents-local-only segmented segmented--icons documents-view-toggle" role="group" aria-label="${t('documents.viewToggle')}">
            <button type="button" class="segmented__item documents-view-toggle__btn${state.view === 'grid' ? ' is-active' : ''}" data-view="grid" aria-label="${t('documents.gridView')}" title="${t('documents.gridView')}" aria-pressed="${state.view === 'grid'}">
              <i data-lucide="layout-grid" class="icon-md" aria-hidden="true"></i>
            </button>
            <button type="button" class="segmented__item documents-view-toggle__btn${state.view === 'list' ? ' is-active' : ''}" data-view="list" aria-label="${t('documents.listView')}" title="${t('documents.listView')}" aria-pressed="${state.view === 'list'}">
              <i data-lucide="list" class="icon-md" aria-hidden="true"></i>
            </button>
          </div>
          ${documentsToolsMenuMarkup()}
        </div>
      </div>
      ${/* ZWEI FILTERSPRACHEN WAREN EINE ZU VIEL (Critique 2026-09-25, P1/P2).
           Aktiv/Archiviert sah aus wie ein Chip und verhielt sich wie ein
           Segment - genau eins ist immer gewaehlt. Jetzt IST es das Segment
           der Shell; die Chips daneben sind nur noch Facetten, die man an-
           und abwaehlt. Sortierung und Auswahl stehen im Kopf-Menue: mobil
           lagen sie bei x=1020 und x=1203 auf einer 375px-Zeile. Was hier
           seitlich scrollt, ist allein die Chip-Spur. */ nothing}
      <div class="documents-filters">
        <div class="documents-local-only segmented documents-status" id="documents-status" role="radiogroup" aria-label="${t('documents.statusLabel')}">
          ${[['active', 'documents.statusActive'], ['archived', 'documents.statusArchived']].map(([id, key]) => {
            const on = state.status === id;
            return html`<button type="button" class="segmented__item${on ? ' is-active' : ''}"
                    role="radio" data-tab-id="${id}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">${t(key)}</button>`;
          })}
        </div>
        ${/* FRISTEN VORN (Re-Critique 2026-09-25, P1). Am Ende der Spur lag
             der Ablauf-Chip bei 1280px ~400px hinter der sichtbaren Kante und
             bei 375px ganz ausserhalb - der dringlichste Filter war der am
             schwersten erreichbare. Er steht nur, wenn er etwas findet, und
             eine Haarlinie trennt ihn von der Kategoriegruppe. */ nothing}
        <div class="documents-filters__chips">
          ${/* DER ORDNER IST DER ERSTE CHIP (Critique 2026-10-16, P2 mobil).
               Unter 1024px stand der Auslöser der Ordnerauswahl als eigene
               48px-Zeile zwischen Filterzeile und Liste - erstes Dokument bei
               y=216. Jetzt fuehrt er die Chip-Spur an: dieselbe Kapsel wie die
               Facetten, mit Pfeil, weil er aufklappt statt umzuschalten. Die
               Liste klappt weiter an ihrem Ort auf (aria-controls). KEIN
               `aria-label` - Begruendung am alten Ort, siehe unten. Am Desktop
               ist er ausgeblendet; dort steht die Ordnerspalte. */ nothing}
          <button class="filter-chip filter-chip--sm documents-folder-chip" id="documents-folder-toggle" type="button"
                  aria-expanded="false" aria-controls="documents-folder-browser documents-category-browser">
            <i data-lucide="folders" class="icon-md documents-folder-chip__icon" aria-hidden="true"></i>
            <span class="documents-folder-browser__toggle-label">${t('documents.allDocuments')}</span>
            <span class="documents-folder-chip__facet" id="documents-folder-chip-facet"></span>
            <i data-lucide="chevron-down" aria-hidden="true" class="icon-sm documents-folder-browser__chevron"></i>
          </button>
          <div class="documents-local-only documents-filter-chips documents-filter-chips--person" id="documents-person-filter"></div>
          <div class="documents-local-only documents-filter-chips documents-filter-chips--deadlines" id="documents-expiring-filter" role="group" aria-label="${t('documents.expiringFilterGroupLabel')}"></div>
          <div class="documents-local-only documents-filter-chips" id="documents-category" role="group" aria-label="${t('documents.categoryFilterLabel')}"></div>
        </div>
      </div>
      <div class="documents-browser-layout">
        <aside class="documents-folder-browser" aria-label="${t('documents.folderFilterLabel')}">
          <div class="documents-folder-browser__head">
            <h2 class="documents-folder-browser__title" id="documents-folder-browser-title">${t('documents.folderBrowserTitle')}</h2>
            ${/* Der Auslöser der Auswahl (unter 1024px) steht seit der Critique
                2026-10-16 als erster Chip in der Filterzeile (`#documents-folder-toggle`).
                KEIN `aria-label` dort. Es trug "Ordner durchsuchen", waehrend der
                Knopf sichtbar den AKTUELLEN Ordner zeigt: der sichtbare Text stand
                damit nicht im zugaenglichen Namen (WCAG 2.5.3 - Sprachsteuerung
                kann den Knopf nicht ansprechen), und der gewaehlte Ordner, unter
                1024px die einzige Zustandsangabe der Auswahl, wurde nie angesagt.
                Den Bereich benennt bereits das `aria-label` am <aside> ("Ordner
                (Ablageort)", seit 2026-09-25 mit der Rolle der Achse); das Label
                doppelte es und verdeckte den Namen
                (PR-Review #754). Die Beschriftung startet mit dem Standardordner,
                damit der Knopf nie namenlos ist - `renderFolderBrowser` schreibt
                sie danach bei jedem Rendern fort. */ nothing}
            ${readOnly() ? nothing : html`
            <button class="documents-local-only documents-folder-browser__add" id="documents-folder-add" type="button" aria-label="${t('documents.addFolderButton')}" title="${t('documents.addFolderButton')}">
              <i data-lucide="folder-plus" aria-hidden="true"></i>
            </button>`}
          </div>
          <ul class="documents-folder-browser__list row-carrier" id="documents-folder-browser"></ul>
          <section id="paperless-folder-nav" hidden></section>
          ${/* WO UND WAS IN EINER AUSWAHL (R21 S9b, Critique a4/D7). Am Telefon
               standen drei Filterachsen in einer Zeile - Status, Ordner und
               die Kategorie-Chips -, und von den sechs Kategorien war bei 390px
               keine ganz im Bild (die Spur lief 775px ueber). Unter 768px
               stehen die Kategorien deshalb als zweite Gruppe in der Auswahl,
               die der Ordner-Chip aufklappt, wie Orte und Tags in einer
               Dateien-App; die Chips weichen dort. Beide Ordnungen bleiben
               (D7), nur die Zeile ordnet sich. Ab 768px steht alles wie
               vorher (documents.css). */ nothing}
          <h2 class="documents-local-only documents-folder-browser__title documents-category-browser__title" id="documents-category-browser-title">${t('documents.categoryLabel')}</h2>
          <ul class="documents-local-only documents-folder-browser__list documents-category-browser row-carrier" id="documents-category-browser" aria-labelledby="documents-category-browser-title"></ul>
        </aside>
        <div class="documents-browser-main">
          ${/* Der Pfad, in dem man steht (#785). Er steht ueber der Liste und
               nicht in der Seitenleiste: dort ist die Einrueckung schon die
               Auskunft ueber die Lage, hier beantwortet er die Frage, zu
               welchem Ordner die Dokumente daneben gehoeren - unterhalb Tablet
               ist die Leiste ohnehin zugeklappt. Leer, solange kein Ordner
               gewaehlt ist: ein Pfad auf "alle Dokumente" waere eine Zeile
               ohne Aussage. */ nothing}
          <nav class="documents-local-only documents-breadcrumb" id="documents-breadcrumb" aria-label="${t('documents.folderPathLabel')}" hidden></nav>
          <div id="documents-list" class="${listClasses()}" aria-busy="true">${foreign(renderSkeletonList({ rows: 6, lines: 2 }))}</div>
          <section id="paperless-folder-content" class="paperless-folder" hidden></section>
        </div>
      </div>
      ${/* "+" WIE JEDER ANLEGEN-KNOPF (R22, D11): der Pfeil nach oben war der
           einzige FAB ohne Plus - das Nomen "Dokument" sagt, was entsteht;
           das Hochladen sagt der Dialog. */ nothing}
      <button class="page-fab" id="fab-new-document" aria-label="${t('documents.addButton')}" data-dock-label="${t('newLabel.documents')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>
    </div>
  `);

  if (window.lucide) lucide.createIcons({ el: docState._container });

  await Promise.all([loadMembers(), loadFolders(), loadMetaOptions()]);
  await loadDocuments();
  // Waehrend des ersten Ladens verlassen (oder schon neu betreten): die
  // Antwort zeichnet nicht in eine Seite, die sie nicht mehr ist.
  if (!stillShown(container)) return;
  docState._built = container;
  renderDmsHeaderBtn();
  bindPageEvents();
  renderCategoryChips();
  renderExpiringChip();
  renderPersonChip();
  renderFolderBrowser();
  renderCategoryBrowser();
  renderDocuments();
  openLinkedDocument();
  const paperlessFolders = await mountPaperlessFolders({
    sidebar: container.querySelector<HTMLElement>('#paperless-folder-nav')!,
    content: container.querySelector<HTMLElement>('#paperless-folder-content')!,
    accounts: state.dmsAccounts.filter((/** @type {{provider: string}} */ a) => a.provider === 'paperless'),
    canManage: state.isAdmin && !readOnly(),
    members: state.members,
    userId: state.currentUserId,
    signal: docState._pageController.signal,
    onActiveChange(active, folder) {
      if (!stillShown(container)) return;
      container.querySelector('.documents-page')?.classList.toggle('documents--paperless-view', active);
      const fab = findPageFab('fab-new-document');
      if (fab) fab.hidden = active || readOnly();
      if (active) {
        exitSelectMode();
        closeContextMenu();
        container.querySelectorAll('#documents-folder-browser [aria-current]').forEach((el) => el.setAttribute('aria-current', 'false'));
        container.querySelectorAll('#documents-folder-browser .documents-folder-item--active').forEach((el) => el.classList.remove('documents-folder-item--active'));
        const label = container.querySelector('.documents-folder-browser__toggle-label');
        if (label) label.textContent = folder?.name || '';
        container.querySelector('.documents-folder-browser')?.classList.remove('documents-folder-browser--open');
        container.querySelector('#documents-folder-toggle')?.setAttribute('aria-expanded', 'false');
      } else {
        renderFolderBrowser();
        renderCategoryBrowser();
      }
    },
  });
  if (stillShown(container)) docState._paperlessFolders = paperlessFolders;
}

/**
 * Deep-Link `?open=<id>`: die Zeile eines Dokuments in der Kachel Stichtage
 * nennt ein Objekt, also trifft sie dieses Objekt und nicht das Modul (#1705,
 * dieselbe Regel wie bei Terminen und Aufgaben dort). In der Kachel steht nur
 * der aktive Bestand, und `render()` laedt fuer so einen Link genau den. Ein
 * Dokument, das es nicht (mehr) gibt oder das fremd ist, oeffnet still nichts:
 * die Seite steht ohnehin da.
 */
function openLinkedDocument() {
  const id = linkedDocumentId();
  if (!id) return;
  const doc = state.allDocuments.find((entry) => entry.id === id);
  if (doc) openDocumentViewer(doc);
}

function linkedDocumentId(): number | null {
  return Number(new URLSearchParams(globalThis.location?.search ?? '').get('open')) || null;
}

// The hooks of state.ts (docHooks): lower parts call up through them.
docHooks.archiveSelected = archiveSelected;
docHooks.clearSearch = clearSearch;
docHooks.enterSelectMode = enterSelectMode;
docHooks.moveSelected = moveSelected;
docHooks.openDmsLinkModal = openDmsLinkModal;
docHooks.openDocumentModal = openDocumentModal;
docHooks.openFolderModal = openFolderModal;
docHooks.renderViewerFallback = renderViewerFallback;
docHooks.resetFilters = resetFilters;
docHooks.syncToolsMenu = syncToolsMenu;
docHooks.toggleSelectAll = toggleSelectAll;
docHooks.updateSelectUI = updateSelectUI;
