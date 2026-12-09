/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { stagger } from '/utils/ux.js';
import { redrawList } from '/utils/list-motion.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { mountEmptyState, mountSearchEmpty } from '/utils/empty-state.js';
import { repairRovingStops, wireRovingToolbars } from '/utils/roving-toolbar.js';
import { matchesDocumentQuery } from '/utils/document-facets.js';
import { docState, docHooks, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { closeContextMenu } from '../context-menu.ts';
import { renderListItem, renderGridCard, wireThumbnails, wireLocalThumbs } from './card.ts';
import type { FamilyDocument } from '../types.ts';

export function filteredDocuments(): FamilyDocument[] {
  if (!state.query) return state.documents;
  return state.documents.filter((doc) => matchesDocumentQuery(doc, state.query));
}

/**
 * Die Klassen des Listen-Trägers. EINE Stelle statt drei: dieselbe Klassenliste
 * stand an drei Orten, und zwei Aufzählungen derselben Arbeit verlieren eine
 * davon einen Schritt (die Auswahl-Klasse fehlte im Ladezustand bereits).
 *
 * Die LISTENANSICHT ist eine Zeilenliste und trägt deren Trägergrammatik
 * (`.row-carrier`, list-row.css): eine randlose Karte, Zeilen darin flächenlos,
 * getrennt über den `+`-Kombinator. Die RASTERANSICHT bleibt ein Raster aus
 * Objekten mit eigenem Medium - die benannte Ausnahme der Zeilenlisten-Regel.
 */
export function listClasses(): string {
  return [
    'documents-list',
    'documents-local-only',
    `documents-list--${state.view}`,
    state.view === 'list' ? 'row-carrier' : '',
    state.selectMode ? 'documents-list--selecting' : '',
  ].filter(Boolean).join(' ');
}

// Ladezustand beim Netzwerk-gebundenen Filterwechsel (Status/Kategorie):
// dieselbe Skeleton-Sprache wie beim Erstaufbau, statt die veraltete Liste
// stumm stehen zu lassen. `aria-busy` schaltet die Grid/Flex-Ansicht via CSS
// auf full-width-Block. renderDocuments() räumt beides wieder ab.
export function showDocumentsLoading(): void {
  const list = docState._container?.querySelector<HTMLElement>('#documents-list');
  if (!list) return;
  list.className = listClasses();
  list.setAttribute('aria-busy', 'true');
  list.replaceChildren();
  list.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 6, lines: 2 }));
}

function hasActiveFilter(): boolean {
  return Boolean(state.category) || Boolean(state.folderId) || state.expiringSoon || Boolean(state.personId);
}

// Vier unterscheidbare Leerzustände statt einem. Der alte Einheitszustand
// behauptete „Noch keine Dokumente", während der Ordner-Browser daneben 6 zählte,
// und bot mit „Hochladen" die falsche Reparatur an. Jeder Zustand nennt jetzt die
// tatsächliche Ursache und die Aktion, die sie auflöst.
function otherStatus(): string {
  return state.status === 'active' ? 'archived' : 'active';
}

function otherStatusHits(): number {
  const hits = state.otherStatusHits;
  return hits && hits.status === state.status && hits.query === state.query ? hits.count : 0;
}

async function probeOtherStatusSearch(): Promise<void> {
  const { query, status } = state;
  const hits = state.otherStatusHits;
  if (hits && hits.status === status && hits.query === query) return;
  const token = ++docState.otherStatusProbe;
  let docs: FamilyDocument[];
  try {
    docs = (await api.get(`/documents?status=${encodeURIComponent(otherStatus())}`)).data || [];
  } catch (err) {
    if ((err as Error | null)?.name !== 'ApiError') throw err;
    return;
  }
  if (token !== docState.otherStatusProbe || state.query !== query || state.status !== status) return;
  state.otherStatusHits = { status, query, count: docs.filter((doc) => matchesDocumentQuery(doc, query)).length };
  if (state.otherStatusHits.count && !filteredDocuments().length) renderDocuments();
}

export function emptyStateFor() {
  // Die leere SUCHE baut der geteilte Leerzustand (searchEmptyOptions, R19):
  // Titel „Keine Treffer", Begriff als Chip, „Suche zuruecksetzen". Hier
  // stehen nur die Wege, die es nur in den Dokumenten gibt.
  if (state.query) {
    return {
      search: true,
      actions: [
        ...(otherStatusHits() > 0
          ? [{
            id: 'documents-empty-other-status',
            label: t(state.status === 'active' ? 'documents.searchArchivedAction' : 'documents.searchActiveAction'),
            icon: state.status === 'active' ? 'archive' : 'corner-up-left',
            variant: 'secondary',
          }]
          : []),
        ...(hasActiveFilter()
          ? [{ id: 'documents-empty-reset', label: t('documents.resetFiltersAction'), icon: 'filter-x', variant: 'secondary' }]
          : []),
      ],
    };
  }
  // EIN LEERER ORDNER IST KEIN FILTER OHNE TREFFER (R23 S10, Critique G4 P2).
  // Wer einen frisch angelegten Ordner oeffnet, sah „Keine Dokumente in dieser
  // Auswahl" mit „Filter zuruecksetzen" als Primaerknopf - als haette er etwas
  // falsch eingestellt. Ein Ordner allein (ohne Kategorie, ohne „Laeuft bald
  // ab") ist ein Ort: er ist leer, und der Weg ist das Hochladen hierher
  // (openDocumentModal waehlt den offenen Ordner vor). Sekundaer, denn der
  // FAB daneben ist die Primaeraktion (Komponenten-Kanon D5).
  const folderOnly = Number(state.folderId) > 0 && !state.category && !state.expiringSoon && !state.personId;
  if (folderOnly) {
    const folder = state.folders.find((f) => Number(f.id) === Number(state.folderId));
    return {
      variant: 'empty',
      icon: 'folder-open',
      title: folder ? t('documents.emptyFolderTitle', { name: folder.name }) : t('documents.emptyFilterTitle'),
      actions: readOnly() ? [] : [{ id: 'documents-empty-upload', label: t('documents.emptyPrimary'), icon: 'upload', variant: 'secondary' }],
    };
  }
  if (hasActiveFilter()) {
    return {
      variant: 'no-results',
      icon: 'filter-x',
      title: t('documents.emptyFilterTitle'),
      description: t('documents.emptyFilterDescription'),
      actions: [
        { id: 'documents-empty-reset', label: t('documents.resetFiltersAction'), icon: 'filter-x', variant: 'secondary' },
        ...(readOnly() ? [] : [{ id: 'documents-empty-upload', label: t('documents.emptyPrimary'), icon: 'upload', variant: 'secondary' }]),
      ],
    };
  }
  if (state.status === 'archived') {
    return {
      variant: 'empty',
      icon: 'archive',
      title: t('documents.emptyArchivedTitle'),
      description: t('documents.emptyArchivedDescription'),
      actions: [
        { id: 'documents-empty-active', label: t('documents.showActiveAction'), icon: 'corner-up-left', variant: 'secondary' },
      ],
    };
  }
  // Bei `read` nur die Auskunft: die Beschreibung („Lade Familiendokumente
  // hoch ...") laedt zu der Handlung ein, die die Knoepfe darunter meinen, und
  // faellt mit ihnen weg (Regel 9 in utils/module-access.js).
  if (readOnly()) {
    return { variant: 'empty', icon: 'folder-open', title: t('documents.emptyTitle'), actions: [] };
  }
  return {
    variant: 'empty',
    icon: 'folder-open',
    title: t('documents.emptyTitle'),
    description: t('documents.emptyDescription'),
    // Beide sekundaer: der FAB ist der Primaerweg (Kanon D5, R23 D14-Guard).
    actions: [
      { id: 'documents-empty-upload', label: t('documents.emptyPrimary'), icon: 'upload', variant: 'secondary' },
      { id: 'documents-empty-folder', label: t('documents.emptySecondary'), icon: 'folder-plus', variant: 'secondary' },
    ],
  };
}

function renderEmptyState(list: HTMLElement): void {
  const empty = emptyStateFor();
  const actions = empty.actions.map((action) => ({
    label: action.label,
    icon: action.icon,
    tone: action.variant,
    attrs: { id: action.id },
  }));
  // Suche und Filter sind Reaktionen auf eine Eingabe und werden als
  // `no-results` angesagt; „noch nichts hochgeladen" ist gewoehnlicher
  // Seiteninhalt. Der Unterschied stand bisher nur im Text.
  if (empty.search) {
    mountSearchEmpty(list, {
      query: state.queryText,
      resetAttrs: { id: 'documents-empty-clear-search' },
      actions,
      className: 'documents-empty-state',
    });
  } else {
    mountEmptyState(list, {
      variant: empty.variant,
      className: 'documents-empty-state',
      icon: empty.icon,
      title: empty.title,
      description: empty.description,
      actions,
    });
  }
  list.querySelector('#documents-empty-upload')?.addEventListener('click', () => docHooks.openDocumentModal!());
  list.querySelector('#documents-empty-folder')?.addEventListener('click', () => docHooks.openFolderModal!());
  list.querySelector('#documents-empty-clear-search')?.addEventListener('click', () => docHooks.clearSearch!());
  list.querySelector('#documents-empty-reset')?.addEventListener('click', () => docHooks.resetFilters!());
  list.querySelector('#documents-empty-active')?.addEventListener('click', () => docState._statusTablist?.setActive('active', { focus: true }));
  list.querySelector('#documents-empty-other-status')?.addEventListener('click', () => docState._statusTablist?.setActive(otherStatus(), { focus: true }));
  if (state.query) probeOtherStatusSearch();
}

const DOCUMENT_ITEM = ':is(.document-card, .document-row)[data-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (hochgeladen, archiviert,
 * geloescht, per "Rueckgaengig" zurueckgeholt): das neue Dokument zieht auf,
 * und was dadurch die Stelle wechselt, gleitet (utils/list-motion.js). Filter,
 * Suche, Ordner- und Ansichtswechsel zeichnen ohne Bewegung neu - dort
 * wechselt die Frage, nicht die Liste. */
export function renderDocuments({ motion = false }: { motion?: boolean } = {}): void {
  const list = docState._container!.querySelector<HTMLElement>('#documents-list');
  if (motion && list) {
    redrawList(list, drawDocuments, { selector: DOCUMENT_ITEM, keyAttr: 'data-id' });
    return;
  }
  drawDocuments();
  if (list) stagger(list.querySelectorAll('.document-card, .document-row'), { host: list });
}

function drawDocuments(): void {
  // Jeder Rerender (Moduswechsel, Filter, Löschen) ersetzt die Karten samt
  // Menü-Anker. Ein offenes Kontextmenü hinge sonst als Geister-Popover im
  // Top-Layer, weil weder Scroll- noch Resize-Listener feuern.
  closeContextMenu();
  const list = docState._container!.querySelector<HTMLElement>('#documents-list');
  if (!list) return;
  list.removeAttribute('aria-busy');
  const docs = filteredDocuments();
  list.className = listClasses();
  // Der Einstieg in die Auswahl haengt an den geladenen Dokumenten (mayManage).
  docHooks.syncToolsMenu!();
  if (!docs.length) {
    renderEmptyState(list);
    return;
  }
  list.replaceChildren();
  list.insertAdjacentHTML('beforeend', docs.map((doc) => state.view === 'list' ? renderListItem(doc) : renderGridCard(doc)).join(''));
  if (window.lucide) lucide.createIcons({ el: list });
  wireRovingToolbars(list);
  repairRovingStops(list);
  wireThumbnails(list);
  wireLocalThumbs(list);
}
