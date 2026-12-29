/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { DOCUMENT_SORTS, defaultSortDirection } from '/utils/document-facets.ts';
import type { DocumentsHooks, DocumentsPageState, DocumentsPageVars, SortDirection } from './types.ts';

// Sortierschlüssel der Liste (utils/document-facets.ts). `updated` spiegelt
// die Server-Reihenfolge (ORDER BY updated_at DESC) und bleibt daher der Default.
export const SORTS = DOCUMENT_SORTS;

function readStoredSort(): string {
  const sort = localStorage.getItem('yuvomi-documents-sort') as string;
  return SORTS.includes(sort) ? sort : 'updated';
}

/* Die Richtung ist umkehrbar (Critique 2026-09-25, P2) und wird mit dem
 * Schluessel gemerkt. Fehlt sie oder ist sie kaputt, gilt die natuerliche
 * Richtung des Schluessels - nie eine Richtung, die zu einem ANDEREN gehoerte. */
function readStoredSortDirection(sort: string): SortDirection {
  const direction = localStorage.getItem('yuvomi-documents-sort-dir');
  return direction === 'asc' || direction === 'desc' ? direction : defaultSortDirection(sort);
}

export const state: DocumentsPageState = {
  isAdmin: false,
  allDocuments: [],
  documents: [],
  // Treffer der leeren Suche in der ANDEREN Ansicht: { status, query, count }
  // (probeOtherStatusSearch). Gilt nur fuer genau diesen Status und Begriff.
  otherStatusHits: null,
  folders: [],
  members: [],
  // Wer hier sitzt - fuer die Besitzregel (mayManage). Aus dem Router-Kontext.
  currentUserId: null,
  dmsAccounts: [],
  activeUploadBackend: 'local',
  // DIE LISTE IST DER DEFAULT, AUCH AM DESKTOP (R22, D11). Mobil seit der
  // Critique 2026-08-27 (P2: die Grid-Karte kostete bei 375px ~260px je
  // Dokument). Am Desktop zeigte das Raster bei 1280px rund fuenf Dokumente
  // mit 190px-Vorschauen leerer A4-Blaetter (Critique a4) - die Liste traegt
  // Typ-Zeichen, Datum und Groesse in einer Zeile. Das Raster bleibt waehlbar,
  // und die gespeicherte Wahl gewinnt auf jedem Geraet.
  view: localStorage.getItem('yuvomi-documents-view') || 'list',
  sort: readStoredSort(),
  sortDirection: readStoredSortDirection(readStoredSort()),
  status: 'active',
  category: '',
  // Erledigt ODER laeuft bald ab (dateStatus() != 'valid') - dieselbe Facette
  // wie Kategorie/Ordner, rein clientseitig ueber state.allDocuments, kein
  // eigener Roundtrip.
  expiringSoon: false,
  // Die Person, nach der gefiltert wird (#1705): eine id oder ''.
  personId: '',
  folderId: '',
  // `query` ist die Vergleichsform (normalizeDocumentQuery), `queryText` die
  // Eingabe, wie sie getippt wurde - die Leermeldung zitiert die Eingabe.
  query: '',
  queryText: '',
  selectMode: false,
  selected: new Set(),
  /* Welche Ordner aufgeklappt sind (#785).
   *
   * IM BROWSER GEMERKT UND NICHT AM SERVER: der aufgeklappte Zustand ist eine
   * Eigenschaft dieses Fensters, nicht des Haushalts - zwei Personen sollen
   * nicht gegenseitig ihre Zweige zuklappen. Er ueberlebt den Modulwechsel
   * (localStorage), weil das Zuklappen sonst bei jedem Zurueckkommen von vorn
   * begaenne. */
  expanded: new Set(readExpandedFolders()),
};

/**
 * Die zuletzt aufgeklappten Ordner, gegen kaputten Speicher abgesichert.
 * Ein defekter Eintrag ist kein Grund, das Modul nicht zu zeigen - er ist ein
 * Grund, mit zugeklapptem Baum anzufangen.
 */
function readExpandedFolders() {
  try {
    const raw = JSON.parse(localStorage.getItem('yuvomi-documents-expanded') || '[]');
    return Array.isArray(raw) ? raw.map(Number).filter(Number.isInteger) : [];
  } catch {
    return [];
  }
}

export function persistExpandedFolders() {
  try {
    localStorage.setItem('yuvomi-documents-expanded', JSON.stringify([...state.expanded]));
  } catch {
    // Voller oder gesperrter Speicher (privates Fenster): der Baum funktioniert
    // weiter, er erinnert sich nur bis zum naechsten Laden.
  }
}

export const docState: DocumentsPageVars = {
  _paperlessFolders: null,

  // The page container the router hands to render().
  _container: null,

  // Der Container, dessen erster Aufbau fertig ist (applyFolderDeleteResult, #2005).
  _built: null,

  _search: null,

  _statusTablist: null,

  // Seitenleben (utils/page-lifecycle.ts): faellt mit dem Router-Signal, wenn die
  // Route wechselt. Daran haengen die Vorschaubilder - ihr Speicher, ihre Abrufe
  // und der pdf.js-Worker enden mit der Seite, nicht irgendwann.
  _pageController: null,

  _thumbs: null,

  _thumbObserver: null,

  /* DIE ANDERE ANSICHT FUER EINE LEERE SUCHE (Re-Critique 2026-09-25). Findet die
   * Suche in "Aktiv" nichts, kann das Gesuchte im Archiv liegen - und umgekehrt.
   * Die Probe fragt die andere Ansicht einmal je Suchbegriff und Status ab und
   * zaehlt nur ueber den Suchbegriff (Kategorie und Ordner gelten drueben nicht
   * automatisch). Der Weg erscheint nur mit Treffern: ein Knopf in den naechsten
   * Leerzustand waere schlechter als keiner. Veraltete Antworten fallen weg. */
  otherStatusProbe: 0,

  _contextMenu: null,
};

/**
 * Sets the store of the tile previews: the page puts its own in when it draws,
 * a test puts in one of its own. Returns the way back to the one before.
 */
export function setDocumentThumbs(thumbs: DocumentsPageVars['_thumbs']): () => void {
  const before = docState._thumbs;
  docState._thumbs = thumbs;
  return () => { docState._thumbs = before; };
}

// Calls from a lower part up to a higher one; index.ts installs them.
export const docHooks: DocumentsHooks = {
  archiveSelected: null,
  clearSearch: null,
  enterSelectMode: null,
  moveSelected: null,
  openDmsLinkModal: null,
  openDocumentModal: null,
  openFolderModal: null,
  renderViewerFallback: null,
  resetFilters: null,
  syncToolsMenu: null,
  toggleSelectAll: null,
  updateSelectUI: null,
};
