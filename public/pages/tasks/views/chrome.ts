/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { findPageFab } from '/utils/fab.ts';
import { pageToolsActionEl, syncPopoverMenuItem } from '/utils/popover-menu.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { taskState, taskHooks, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { canReorderTasks, isKanbanMode } from '../common.ts';
import { fetchTasks } from '../data.ts';
import { syncSplitHeight } from '../pane-sync.ts';
import { loadHistory } from './history.ts';
import { renderFilters, syncFilterMenu, syncDueTodayChip, openTaskFilters } from './filters.ts';
import { openTagManager, openTaskCategoryManager } from '../dialogs/tags.ts';
import { openTaskModal } from '../dialogs/task-modal.ts';
import { updateBulkActionsBar, runBulkAction, toggleBulkSelect } from '../bulk.ts';

// --------------------------------------------------------
// Event-Verdrahtung
// --------------------------------------------------------


/**
 * Alles am Seitenkopf, was von der gewaehlten Ansicht abhaengt - an EINER
 * Stelle.
 *
 * Vorher stand dieselbe Bedingung zweimal da: einmal als Interpolation im
 * Anfangs-Markup, einmal im Klick-Handler des Umschalters. Mit zwei Ansichten
 * ging das gerade noch gut; mit der dritten waeren es zwei Listen gewesen, die
 * auseinanderlaufen koennen, und eine davon haette den Verlauf vergessen.
 *
 * Sichtbarkeit ueber [hidden] statt style.display: ein Zustand, den auch
 * assistive Technik als „nicht vorhanden" liest.
 */
function syncViewToggle(container: HTMLElement) {
  container.querySelectorAll<HTMLElement>('#view-toggle [data-view]').forEach((b) => {
    const on = b.dataset.view === state.viewMode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

export function syncViewChrome(container: HTMLElement) {
  const mode = state.viewMode;
  const isList = mode === 'list';
  const isHistory = mode === 'history';

  syncViewToggle(container);

  // EIN KOPF, EINE BREITE (#1012, nach der Kalender-Entscheidung vom
  // 2026-08-27): der Kopf steht ueber drei Koerpern und haelt die Kante des
  // breitesten, des Kanban-Boards. Bis dahin toggelte der Kopf seinen
  // Lesemass-Modifier mit der Ansicht (Critique 2026-08-13) und sprang beim
  // Wechsel - genau das, was @Kyrodan gemeldet hat. Das Lesemass haengt jetzt
  // wie im Kalender an der SEITE: die Wurzel ist `app-page--full` (kein Mass),
  // Liste und Verlauf holen sich die Lesebahn per `is-reading-measure` zurueck,
  // ihre Zeilen kappen sich selbst daran (layout.css, Lesemass-Liste), das
  // Board bleibt ungekappt. Das gilt auch fuer die Kopfregel mobil
  // (2026-09-26): der Kopf wird NICHT --narrow, obwohl die Liste bei 720px
  // endet - ein Kopf, der mit der Ansicht die Breite wechselt, ist genau der
  // Sprung aus #1012 (DECISIONS.md §3).
  // Die Gegenrichtung - Seite auf Lesemass, Kopf freigeben - gibt es nicht:
  // PAGE-016 verlangt, dass ein Mass, das etwas kappt, im Kopf sichtbar ist.
  container.querySelector('.tasks-page')?.classList.toggle('is-reading-measure', !isKanbanMode());
  // LISTE + DETAIL IN LISTE UND VERLAUF (#1550, Entscheidung 2026-09-29). Ab
  // der Schwelle steht neben einem Verlaufseintrag seine Aufgabe, so wie neben
  // einer Zeile der Liste - damit enden Liste, Brett und Verlauf an derselben
  // Aussenkante. Unter der Schwelle behaelt der Verlauf wie die Liste die
  // Lesebahn (`is-reading-measure` oben). Bis dahin endete er bei 1440 436px
  // vor dem Kopf: die leere rechte Haelfte, die die Breitenregel nicht mehr
  // zulaesst. Das Brett bleibt Flaeche; ohne die Klasse ist die Wurzel dort
  // auch kein Container: die Detailspalte bleibt verborgen, und nichts im
  // Brett bezieht sich auf einen neuen Containing Block (Drag-Ghosts,
  // fixierte Ebenen). Die Auswahl raeumt setViewMode bei jedem Wechsel ab.
  container.querySelector('.tasks-page')?.classList.toggle('app-page--list-detail', !isKanbanMode());
  syncSplitHeight(container);

  // Suche, Filter und Sammelauswahl fragen alle nach AUFGABEN. Der Verlauf
  // zeigt Vorgaenge - ein Statusfilter darueber waere eine Auswahl, die nichts
  // veraendern kann. Die Gruppierung steht im Filterblatt und fragt dort beim
  // Oeffnen selbst nach der Ansicht.
  //
  // DER KOPF BEHAELT SEINE FORM (R23, D13; Critique G2 "Verlauf verschiebt
  // Kopf"). Der Filterknopf verschwand im Verlauf mit `hidden`, und Segment,
  // Menue und Primaerknopf rueckten um seine 48px nach rechts - der Kopf
  // sprang bei jedem Wechsel. Er bleibt jetzt stehen. Die Suche steht links
  // vor dem Segment, ihr Weggang verschiebt nichts, was rechts steht.
  //
  // SEIN PLATZ BLEIBT, DER KNOPF GEHT (Critique R24, G2-Aufgaben-P3-3). Seit
  // R23 stand er im Verlauf ausgegraut da - ein Werkzeug, das sichtbar nichts
  // tut und nicht sagt, warum. Jetzt haelt er nur seinen Platz
  // (`.is-vacant` = `visibility: hidden`, tasks.css): nichts rueckt, und es
  // gibt weder ein totes Ziel fuer den Finger noch eines fuer die Tastatur
  // oder den Screenreader (`visibility` nimmt ihn aus beiden).
  const search = container.querySelector<HTMLElement>('.tasks-toolbar__search');
  if (search) search.hidden = isHistory;
  const filterBtn = container.querySelector<HTMLButtonElement>('#tasks-filter-btn');
  if (filterBtn) {
    filterBtn.hidden = false;
    filterBtn.disabled = false;
    filterBtn.classList.toggle('is-vacant', isHistory);
  }
  syncFilterMenu(container);
  syncDueTodayChip(container);
  if (!isList) {
    state.bulkSelectMode = false;
    state.selectedTaskIds.clear();
  }
  // Das Menue wird nicht neu gebaut (Fokus, offener Zustand): Haken und
  // Sperre der beiden Eintraege, die an der Ansicht haengen, zieht es nach.
  const menu = container.querySelector('#tasks-tools-menu');
  syncPopoverMenuItem(menu, 'view-history', isHistory);
  syncPopoverMenuItem(menu, 'view-routines', mode === 'routines');
  syncPopoverMenuItem(menu, 'view-list', mode === 'list');
  syncPopoverMenuItem(menu, 'view-kanban', mode === 'kanban');
  syncPopoverMenuItem(menu, 'bulk-select', state.bulkSelectMode);
  const bulkItem = menu?.querySelector<HTMLButtonElement>('.popover-menu__item[data-action="bulk-select"]');
  if (bulkItem) bulkItem.disabled = !isList;
  syncSortMode(container);
  // Die Auswahl zu LEEREN raeumt die Pille nicht weg: sie steht, bis
  // updateBulkActionsBar sie abraeumt. Ohne diesen Aufruf blieb
  // „Erledigt / Archivieren / Loeschen" ueber dem Verlauf stehen - mit leerer
  // Auswahl, also Kapseln ohne Gegenstand.
  updateBulkActionsBar(container);
}

/**
 * SORTIERMODUS AM FINGER (R23, D13). Ohne schwebenden Zeiger stehen die Griffe
 * der Handordnung nur, solange die Seitenwurzel `.is-sorting` traegt
 * (list-row.css) - Mehr-Knopf und Griff lagen sonst nebeneinander an der
 * Daumenkante. Der Eintrag im Werkzeugmenue schaltet um und traegt den Haken;
 * wo es keine Handordnung gibt (anderes Gruppieren, Brett, Verlauf, Auswahl,
 * ohne Recht), ist er abgeschaltet und der Modus aus.
 */
function setSortMode(container: HTMLElement, on: boolean) {
  const page = container.querySelector('.tasks-page');
  const allowed = canReorderTasks(state.groupMode);
  page?.classList.toggle('is-sorting', Boolean(on && allowed));
  syncSortMode(container);
}

export function syncSortMode(container: HTMLElement) {
  const page = container.querySelector('.tasks-page');
  const allowed = canReorderTasks(state.groupMode);
  if (!allowed) page?.classList.remove('is-sorting');
  const menu = container.querySelector('#tasks-tools-menu');
  syncPopoverMenuItem(menu, 'sort-mode', Boolean(page?.classList.contains('is-sorting')));
  const item = menu?.querySelector<HTMLButtonElement>('.popover-menu__item[data-action="sort-mode"]');
  if (item) item.disabled = !allowed;
}

export function wireViewToggle(container: HTMLElement) {
  const toggle = container.querySelector<HTMLElement>('#view-toggle');
  if (!toggle) return;
  syncViewChrome(container);
  toggle.querySelectorAll<HTMLElement>('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setViewMode(container, btn.dataset.view!));
  });
  // Die Kapsel gleitet zwischen Liste, Kanban und Verlauf
  // (utils/segment-indicator.ts, D8) und folgt `aria-pressed` aus
  // syncViewChrome selbst.
  attachSegmentIndicator(toggle);
}

/**
 * Ansicht wechseln - aus dem Segment (Liste/Kanban/Verlauf) und aus dem
 * Menue (mobil), ueber EINEN Weg, damit Merker, Kopf und Abfrage nie auseinander-
 * laufen.
 */
export function setViewMode(container: HTMLElement, mode: string) {
  if (mode === state.viewMode) return;
  state.viewMode = mode;
  localStorage.setItem('yuvomi-tasks-view', state.viewMode);
  // DIE AUSWAHL GEHOERT ZU DEN ZEILEN DER ANSICHT, DIE GEHT. Liste und Verlauf
  // teilen sich EINE Spalte (#1550), aber nicht ihre Zeilen: eine Aufgabe aus
  // der Liste stuende rechts neben einem Verlauf ohne ihre Zeile. Ein Wechsel
  // ist ein neuer Zusammenhang wie ein Ordnerwechsel in Mail - die neue
  // Ansicht waehlt ihre erste Zeile vor, sobald sie steht (`repick`), das
  // Brett gar keine (dort steht keine Spalte). Ersetzt, nicht gestapelt: der
  // Wechsel selbst schreibt keinen Zurueck-Schritt.
  taskState.taskMd?.clear({ history: 'replace', repick: true });
  // The chip row stands above the body and changes with it (syncViewChrome), not before it.
  renderFilters(container, { chip: false });
  // Das Segment antwortet sofort (die Kapsel gleitet), der Koerper erst, wenn
  // die neue Ansicht steht.
  syncViewToggle(container);

  // KEIN ZWISCHENBILD (R23, D13; Critique G2: 13-76 ms blasse Liste, Shift
  // 0,61). Bis hier dimmte der Wechsel die alte Ansicht auf 0,4 und stellte
  // Kopfmass und Spaltenform (`is-reading-measure`, Liste + Detail) sofort um -
  // die alte Liste stand ein paar Frames blass in der Breite des Bretts. Jetzt
  // bleibt die alte Ansicht unveraendert stehen, bis die neue geladen ist; dann
  // tauschen Kopf und Koerper im selben Task, also im selben Bild (R22-D1: ein
  // Schnitt, kein Sprung). Ein zweiter Wechsel waehrend des Ladens gewinnt:
  // der erste zeichnet dann nichts mehr.
  const seq = ++taskState.viewSwitchSeq;
  const current = () => seq === taskState.viewSwitchSeq && state.viewMode === mode;
  const swap = () => {
    if (!current()) return false;
    syncViewChrome(container);
    return true;
  };
  // Der Verlauf holt Vorgaenge, die beiden anderen Ansichten Aufgaben - zwei
  // Abfragen, und der Umschalter darf nicht die falsche fahren. Ein
  // gemeinsames loadTasks() haette den Verlauf mit einer Aufgabenliste
  // befuellt, die er gar nicht anzeigt.
  if (mode === 'history') {
    loadHistory(container, { beforeRender: swap });
    return;
  }
  // Task-Menge neu laden: der Kanban lädt alle Stati (kein status-Param),
  // die Liste wendet den Statusfilter wieder an (Audit A1-07/P3). Fällt bei
  // Netzfehler auf ein reines Re-Render der vorhandenen Aufgaben zurück.
  fetchTasks().catch(() => {}).then(() => {
    if (!swap()) return;
    taskHooks.renderTaskList!(container);
    updateBulkActionsBar(container);
  });
}

/**
 * Das Werkzeugmenue und der Filterknopf im Kopf. Die Menue-Eintraege tragen
 * `data-action`; ein Listener am Kopf reicht (das Panel liegt im Top-Layer,
 * haengt im DOM aber im Kopf - ein Klick darin steigt dorthin auf).
 */
export function wireToolbar(container: HTMLElement) {
  const toolbar = container.querySelector('.tasks-toolbar');
  if (!toolbar) return;
  toolbar.addEventListener('click', (e) => {
    if ((e.target as Element).closest('#tasks-filter-btn')) {
      openTaskFilters(container);
      return;
    }
    const item = pageToolsActionEl(e.target) as HTMLButtonElement | null;
    if (!item || item.disabled) return;
    // Der Fokus steht auf einem Eintrag, den das Menue gerade versteckt hat.
    // Ein Dialog (Kategorien, Tags) gaebe ihn beim Schliessen dorthin zurueck,
    // und er fiele aufs Dokument - also vorher auf den Menueknopf.
    toolbar.querySelector<HTMLElement>('.page-tools-btn')?.focus();
    switch (item.dataset.action) {
      case 'view-history':
        setViewMode(container, 'history');
        break;
      case 'view-routines':
        setViewMode(container, 'routines');
        break;
      case 'view-list':
        setViewMode(container, 'list');
        break;
      case 'view-kanban':
        setViewMode(container, 'kanban');
        break;
      case 'bulk-select':
        toggleBulkSelect(container);
        break;
      case 'sort-mode':
        setSortMode(container, !container.querySelector('.tasks-page')?.classList.contains('is-sorting'));
        break;
      case 'bulk-archive':
        runBulkAction('archive', container);
        break;
      case 'bulk-tag-add':
        runBulkAction('tag-add', container);
        break;
      case 'bulk-tag-remove':
        runBulkAction('tag-remove', container);
        break;
      case 'open-filters':
        openTaskFilters(container);
        break;
      case 'manage-categories':
        if (!readOnly()) openTaskCategoryManager(container);
        break;
      case 'manage-tags':
        if (!readOnly()) openTagManager(container);
        break;
      default:
    }
  });
  // Die Zahl am "..." steht von Anfang an, und eine Drehung ueber die Schwelle
  // zieht ihren Namen nach (#2425).
  syncFilterMenu(container);
  if (typeof ResizeObserver === 'function') {
    const resize = new ResizeObserver(() => syncFilterMenu(container));
    resize.observe(toolbar);
    taskState.pageSignal?.addEventListener('abort', () => resize.disconnect(), { once: true });
  }
}

export function wireNewTaskBtn(container: HTMLElement) {
  const handler = () => {
    // Der FAB liegt in der Shell-Layer (am Zeigergeraet im Kopf angedockt) und
    // wird ueber html[data-module-readonly] per CSS ausgeblendet (layout.css).
    // Der Riegel bleibt trotzdem: eine CSS-Regel ist keine Sperre.
    if (readOnly()) return;
    openTaskModal({ users: state.users }, container);
  };
  findPageFab('fab-new-task')?.addEventListener('click', handler);
}
