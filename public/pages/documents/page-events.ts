/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { wireScrollFade } from '/utils/scroll-fade.ts';
import { wirePageSearch } from '/utils/page-search.ts';
import { findPageFab } from '/utils/fab.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { normalizeDocumentQuery } from '/utils/document-facets.ts';
import { docState, state, persistExpandedFolders } from './state.ts';
import { stillShown } from './common.ts';
import { loadDocuments } from './data.ts';
import { openDocumentModal } from './dialogs/document.ts';
import { openFolderModal } from './dialogs/folder.ts';
import { handleDocumentAction } from './document-actions.ts';
import { applyFilters } from './filters.ts';
import { openFolderMenu } from './folder-actions.ts';
import { exitSelectMode } from './select-mode.ts';
import {
  renderPersonChip,
  renderCategoryChips,
  renderExpiringChip,
  renderFolderBrowser,
  renderCategoryBrowser,
} from './views/facets.ts';
import { skipToDocuments, renderAll } from './views/frame.ts';
import { renderDocuments, showDocumentsLoading } from './views/list.ts';
import { bindToolsMenu, syncToolsMenu } from './views/tools-menu.ts';

/**
 * Zaehler an Kategorien, Ablauf-Chip und Ordnern - sie haengen alle an der
 * Suche. Dazu die Kategorie-Gruppe der Auswahl unter 768px: sie zaehlt wie die
 * Chips, und ohne sie blieben ihre Zahlen beim Suchen stehen (Codex zu #2142).
 */
function renderFacets() {
  renderPersonChip();
  renderCategoryChips();
  renderExpiringChip();
  renderFolderBrowser();
  renderCategoryBrowser();
}

export function bindPageEvents() {
  docState._container!.querySelector('[data-documents-skip]')?.addEventListener('click', skipToDocuments);
  docState._container!.querySelector('#documents-folder-add')?.addEventListener('click', () => openFolderModal());
  findPageFab('fab-new-document')?.addEventListener('click', () => openDocumentModal());
  bindToolsMenu();

  docState._search = wirePageSearch(docState._container!, {
    id: 'documents-search',
    onQuery: (value) => {
      state.query = normalizeDocumentQuery(value);
      state.queryText = String(value ?? '').trim();
      renderFacets();
      renderDocuments();
    },
  });
  docState._statusTablist = wireTablist(docState._container!.querySelector('#documents-status'), {
    activeId: state.status,
    activeClass: 'is-active',
    mode: 'select',
    onChange: (id) => selectStatus(id),
  });
  // EINE Auswahl-Bewegung (Re-Critique 2026-09-27, D8): Status-Segment und
  // Ansichts-Umschalter tragen die geteilte gleitende Kapsel; sie folgt
  // wireTablist bzw. dem aria-pressed-Wechsel unten von selbst.
  const statusBar = docState._container!.querySelector<HTMLElement>('#documents-status');
  if (statusBar) attachSegmentIndicator(statusBar);
  const viewToggle = docState._container!.querySelector<HTMLElement>('.documents-view-toggle');
  if (viewToggle) attachSegmentIndicator(viewToggle);
  // Kategorie ist eine reine Client-Facette: kein Netzwerk-Roundtrip, keine
  // Skeleton-Zwischenstufe — der Filter greift im selben Frame.
  docState._container!.querySelector('#documents-category')?.addEventListener('click', (e) => {
    const chip = (e.target as Element).closest<HTMLElement>('[data-category]');
    if (!chip || chip.dataset.category === state.category) return;
    state.category = chip.dataset.category!;
    applyFilters();
    renderAll();
  });
  // Ein-/Ausschalten wie der Kategorie-Filter: reine Client-Facette.
  docState._container!.querySelector('#documents-expiring-filter')?.addEventListener('click', (e) => {
    if (!(e.target as Element).closest('[data-expiring-toggle]')) return;
    state.expiringSoon = !state.expiringSoon;
    applyFilters();
    renderAll();
  });
  docState._container!.querySelector('#documents-person-filter')?.addEventListener('click', (e) => {
    const item = (e.target as Element).closest<HTMLElement>('[data-person-choice]');
    if (!item) return;
    state.personId = Number(item.dataset.personChoice) || '';
    applyFilters();
    renderAll();
    // Der Ausloeser wurde neu gezeichnet; das Menue gaebe den Fokus sonst an nichts zurueck.
    docState._container!.querySelector<HTMLElement>('#documents-person-filter .filter-chip')?.focus();
  });
  // Rand-Fade der Chip-Spur: geteiltes Utility (Audit F-06), deckt auch Resize
  // und Re-Render ab.
  //
  // EIN SCROLLER AUF JEDER BREITE (Critique 2026-09-25). Bis dahin wechselte er
  // mit dem Breakpoint: am Desktop scrollte die Kategorie-Reihe, mobil die ganze
  // Bedienzeile samt Sortierung und Auswahl - 1267px Inhalt auf 375px, die
  // Werkzeuge am Ende ausserhalb des Bilds. Seit die Werkzeuge im Kopf-Menue
  // stehen, scrollt ueberall nur die Spur aus Kategorie- und Ablauf-Chips;
  // das Segment davor bleibt stehen.
  wireScrollFade(docState._container!.querySelector<HTMLElement>('.documents-filters__chips'));
  /* DIESE SEITE BEKOMMT DAS LESEMASS NICHT, und das ist eine Entscheidung.
   *
   * Sie ist als einzige ZWEISPALTIG: der Ordner-Browser steht links, die
   * Dokumentliste beginnt erst bei x=508. Gemessen sind Liste und Bedienzeile
   * beide 720px breit - aber an verschiedenen Startpunkten, und eine
   * Bedienzeile, die an der Content-Kante beginnt, kann mit einer Liste, die
   * 256px weiter rechts beginnt, keine rechte Kante teilen. Die Regel „Kopf
   * fluchtet mit Körper" setzt einspaltig voraus.
   *
   * Hier fluchtet der Kopf stattdessen mit der CONTENT-SPALTE, also mit dem
   * Ordner-Browser plus Liste zusammen - das ist der Körper dieser Seite.
   * (Critique 2026-08-13, zweite Runde.) */
  docState._container!.querySelector('.documents-view-toggle')?.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLElement>('[data-view]');
    if (!btn) return;
    state.view = btn.dataset.view!;
    localStorage.setItem('yuvomi-documents-view', state.view);
    docState._container!.querySelectorAll('.documents-view-toggle__btn').forEach((el) => {
      const active = el === btn;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-pressed', String(active));
    });
    syncToolsMenu();
    renderDocuments();
  });
  docState._container!.querySelector('#documents-list')?.addEventListener('click', handleDocumentAction);
  /* Der Pfad benutzt dasselbe `data-folder-select` wie die Seitenleiste, aber
   * er haengt an einem anderen Traeger - ein Listener genuegt nicht. Die
   * Auswahl selbst laeuft ueber `selectFolder()`, damit beide Wege dieselben
   * Folgeschritte gehen (Aufklappen, Filtern, Zeichnen). */
  docState._container!.querySelector('#documents-breadcrumb')?.addEventListener('click', (e) => {
    const crumb = (e.target as Element).closest<HTMLElement>('[data-folder-select]');
    if (crumb) selectFolder(crumb.dataset.folderSelect!);
  });
  const folderBrowser = docState._container!.querySelector('#documents-folder-browser');
  /* AUFKLAPPEN STATT WISCHEN (≤1023px).
   *
   * Hier stand `wireScrollFade(folderBrowser)`, weil die Liste unterhalb Tablet
   * eine seitlich scrollende Chip-Leiste war. Gemessen bei 390px: clientWidth
   * 356 gegen scrollWidth 1488 - zwei von neun Ordnern sichtbar, bei 320px
   * einer - und das direkt unter der Filterreihe, die schon seitlich scrollt.
   * Zwei verschiedene Dinge mit derselben Geste uebereinander (Critique
   * 2026-08-13, P1).
   *
   * Statt eines Popovers (der Vorschlag der Critique) klappt die Auswahl an
   * Ort und Stelle auf: dieselbe Information, dieselben neun Zeilen, aber ohne
   * den Kontextwechsel eines Overlays fuer eine Handlung, die man beim
   * Durchsehen mehrmals macht. Zugeklappt kostet sie EINE Zeile, die zugleich
   * sagt, in welchem Ordner man steht - weniger Chrome als der Streifen vorher.
   * Am Desktop gibt es keinen Auslöser und die Liste steht immer offen. */
  const folderToggle = docState._container!.querySelector('#documents-folder-toggle');
  const folderAside = docState._container!.querySelector('.documents-folder-browser');
  const setFolderListOpen = (open: boolean) => {
    folderAside?.classList.toggle('documents-folder-browser--open', open);
    folderToggle?.setAttribute('aria-expanded', String(open));
  };
  folderToggle?.addEventListener('click', () => {
    setFolderListOpen(folderToggle.getAttribute('aria-expanded') !== 'true');
  });
  // Die Kategorie-Gruppe der Auswahl (unter 768px): derselbe Filter wie der
  // Chip, danach zu wie nach der Wahl eines Ordners.
  docState._container!.querySelector('#documents-category-browser')?.addEventListener('click', (e) => {
    const row = (e.target as Element).closest<HTMLElement>('[data-category]');
    if (!row) return;
    if (row.dataset.category !== state.category) {
      state.category = row.dataset.category!;
      applyFilters();
      renderAll();
    }
    setFolderListOpen(false);
  });
  folderBrowser?.addEventListener('click', (e) => {
    const menuBtn = (e.target as Element).closest<HTMLElement>('[data-folder-menu]');
    if (menuBtn) {
      const folder = state.folders.find((f) => String(f.id) === menuBtn.dataset.folderMenu);
      if (folder) openFolderMenu(folder, menuBtn);
      return;
    }
    /* Aufklappen wechselt die Ansicht rechts NICHT (#785). Es beantwortet nur
     * "was liegt darunter" - und nur die Seitenleiste wird neu gezeichnet,
     * nicht die Dokumentliste, die sich nicht geaendert hat. */
    const toggleBtn = (e.target as Element).closest<HTMLElement>('[data-folder-toggle]');
    if (toggleBtn) {
      const id = Number(toggleBtn.dataset.folderToggle);
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      persistExpandedFolders();
      renderFolderBrowser();
      return;
    }
    const btn = (e.target as Element).closest<HTMLElement>('[data-folder-select]');
    if (!btn) return;
    selectFolder(btn.dataset.folderSelect!);
    // Die Wahl beantwortet die Frage, die das Aufklappen gestellt hat: zu.
    // Am Desktop ist der Auslöser ausgeblendet und die Klasse wirkungslos.
    setFolderListOpen(false);
  });
}

/**
 * Einen Ordner waehlen - der eine Weg fuer Seitenleiste und Pfad.
 *
 * @param {string} id  Ordner-id als Zeichenkette, `''` = alle, `'__none'` = ohne Ordner
 */
function selectFolder(id: string) {
  docState._paperlessFolders?.close();
  state.folderId = id;
  /* Wer einen Ordner mit Kindern waehlt, klappt ihn auf: die Ansicht zeigt ab
   * jetzt auch dessen Unterordner, und ein zugeklappter Zweig verschwiege,
   * woher die Dokumente kommen. */
  const chosen = Number(id);
  if (Number.isInteger(chosen) && chosen > 0 && state.folders.some((f) => f.parent_id === chosen)) {
    state.expanded.add(chosen);
    persistExpandedFolders();
  }
  applyFilters();
  renderAll();
}

/**
 * Status wechseln. Das Segment zeichnet sich selbst (wireTablist); wer den
 * Status von anderswo aendert (Leerzustand "Aktive zeigen"), geht ueber
 * `_statusTablist.setActive`, damit Segment und Liste nie auseinanderlaufen.
 */
async function selectStatus(status: string) {
  if (state.status === status) return;
  state.status = status;
  exitSelectMode();
  showDocumentsLoading();
  const owner = docState._container;
  await loadDocuments();
  if (!stillShown(owner)) return;
  renderAll();
}

// Über den page-search-Handle leeren, damit auch der Lösch-Knopf im Feld
// mitgeht; danach Fokus zurück ins Suchfeld (der auslösende Button verschwindet).
// `clear()` setzt nur das Feld zurück und ruft KEIN onQuery — das Neuzeichnen
// muss hier explizit passieren, sonst bliebe die leere Liste stehen.
export function clearSearch() {
  state.query = '';
  state.queryText = '';
  docState._search?.clear();
  renderFacets();
  renderDocuments();
  docState._search?.input.focus();
}

export function resetFilters() {
  docState._paperlessFolders?.close();
  state.category = '';
  state.folderId = '';
  state.expiringSoon = false;
  state.personId = '';
  applyFilters();
  renderAll();
}
