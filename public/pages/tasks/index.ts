/**
 * Entry of the tasks page (list view with filters, grouping, board, history, the task dialog
 * and subtasks): render(), openNewTask() and openTaskById(), the only module the router and the
 * other pages load. The parts beside it are layered from the bottom up, and a part imports only
 * parts of a lower layer: state.ts (module state: `state`, `taskState` and `taskHooks`), the
 * shared helpers (access, common, groups, filters-store, data), the row (views/card.ts), the
 * split-view sync (pane-sync), row motion and the status toggle, the board, the history and the
 * filters (views/), the dialogs (dialogs/), reorder, bulk selection, the toolbar
 * (views/chrome.ts), the detail sheet (master-detail), the list wiring (list-events), the list
 * (views/list.ts) and this entry. A lower part that has to call up into a higher one goes
 * through `taskHooks`, which this entry installs, so no runtime import runs upwards.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import '/components/category-manager.js';
import '/components/tag-manager.js';
import { installPopoverMenus, pageToolsMenuHtml } from '/utils/popover-menu.js';
import { filterButtonHtml } from '/utils/filter-sheet.js';
import { splitViewDetailHtml } from '/utils/master-detail.js';
import { normalizeTagList } from '/utils/task-fields.js';
import { openTaskDetail } from '/components/task-detail.js';
import { taskState, taskHooks, state, SHOW_FUTURE_KEY } from './state.ts';
import { readOnly, actingAsDisplay } from './access.ts';
import { loadCollapsedGroups, loadCollapsedKanbanCols } from './groups.ts';
import { applyDueTodayFromAddress, restoreGroupMode, restoreAssignedToMe } from './filters-store.ts';
import { taskQuery, loadTasks, loadTaskForEdit, loadReminderForTask } from './data.ts';
import { wireTagBadgeFilter } from './views/card.ts';
import { syncSplitHeight } from './pane-sync.ts';
import { destroyKanbanSortables, kanbanColsShown } from './views/kanban.ts';
import { activeFilterCount, toolsMenuItems, renderFilters } from './views/filters.ts';
import { renderModalContent } from './dialogs/task-form.ts';
import { openTaskModal, wireTaskForm } from './dialogs/task-modal.ts';
import { destroyTaskSortables } from './reorder.ts';
import { updateBulkActionsBar, wireBulkEscape, archiveTaskIds } from './bulk.ts';
import { wireViewToggle, wireToolbar, wireNewTaskBtn } from './views/chrome.ts';
import { openTaskView, openTaskSheet, mountTaskSplit } from './master-detail.ts';
import { wireTaskList } from './list-events.ts';
import { renderTaskList } from './views/list.ts';

export { __test } from './test-hooks.ts';

/**
 * Das Blatt dieses Moduls sicherstellen, wenn es von aussen geoeffnet wird.
 *
 * DER ROUTER HAELT GENAU EIN SEITEN-BLATT (loadPageStyle in router.js). Auf der
 * Uebersicht ist das dashboard.css, im Kalender calendar.css - tasks.css ist
 * dort nicht geladen. Die Leseansicht einer Aufgabe UND das Bearbeiten-Formular
 * holen ihr Aussehen aber von dort: Kommentare, Dokument-Chips,
 * Bildvorschauen, Etiketten, Prioritaets-Abzeichen, der Serienverlauf, und im
 * Formular die Tag-Zeile und die Feldhinweise. Ohne dieses Blatt erscheint das
 * alles fast ungestaltet - gemessen kam ein Etikett mit `border-radius: 0`
 * heraus und die Autorenzeile eines Kommentars mit Gewicht 400.
 *
 * EIN Blatt statt zweier Haelften, und das ist die eigentliche Entscheidung:
 * Die Regeln zwischen einem geteilten und einem Seiten-Blatt aufzuteilen hiesse,
 * bei jeder neuen Regel richtig einzusortieren - eine Sortierarbeit, die still
 * schiefgeht und zweimal schiefgegangen ist (`.priority-badge` blieb zurueck,
 * die Formularregeln alle). Wer das Modul von aussen oeffnet, bekommt sein
 * Blatt; das ist eine Regel statt einer Liste.
 *
 * GEWARTET WIRD DARAUF, sonst zeigt die Ansicht ihren Inhalt einmal roh.
 * Dasselbe Muster wie `loadReminderStyles` im Router, nur mit dem `onload`
 * davor. Der Fehlerfall loest ebenfalls auf: ein fehlendes Blatt ist ein
 * Schoenheitsfehler, kein Grund, die Aufgabe nicht zu zeigen.
 */
function ensureTaskStyles() {
  const href = '/styles/tasks.css';
  // Auch das Seiten-Blatt des Routers zaehlt: steht man auf /tasks, ist es da.
  if ([...document.styleSheets].some((sheet) => (sheet.href ?? '').endsWith(href))) return Promise.resolve();
  const vorhanden = document.querySelector<HTMLElement>(`link[data-task-styles][href="${href}"]`);
  if (vorhanden) return vorhanden.dataset.ready === '1'
    ? Promise.resolve()
    : new Promise((resolve) => vorhanden.addEventListener('load', resolve, { once: true }));

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.taskStyles = '';
  const ready = new Promise<void>((resolve) => {
    link.onload = () => { link.dataset.ready = '1'; resolve(); };
    link.onerror = () => { link.dataset.ready = '1'; resolve(); };
  });
  document.head.appendChild(link);
  return ready;
}

/**
 * Was Ansicht und Formular brauchen, wenn diese Seite nie stand (#918):
 * Mitglieder, Kategorien und Tags einmal holen, dazu den angemeldeten
 * Menschen. Ohne sie blieben @-Erwaehnungen unaufgeloest, die Kategoriezeile
 * zeigte ihren internen Schluessel und das Formular haette keine Auswahl
 * anzubieten. Geteilt von openTaskById und openNewTask.
 *
 * `meta` kommt OHNE `data`-Huelle: /tasks/meta/options antwortet mit den
 * Feldern direkt (server/routes/tasks.js), anders als die uebrigen Routen
 * dieses Moduls. Ein `meta.data?.users` daneben laese still `undefined`.
 */
async function ensureAwayMeta(user: any) {
  if (!state.users.length || !state.categories.length) {
    try {
      const { data: meta = {}, fromCache } = await api.getWithSource('/tasks/meta/options');
      const alleStale = fromCache === true;
      state.metaStale = { users: alleStale, categories: alleStale, tags: alleStale };
      state.users         = meta.users      ?? state.users;
      state.categories    = meta.categories ?? state.categories;
      state.allTags       = meta.tags       ?? state.allTags;
      state.defaultPoints = Number(meta.default_points) || state.defaultPoints;
    } catch { /* Ansicht steht auch ohne - nur weniger aufgeloest, siehe die Aufrufer. */ }
  }
  // Ersteller-Einstellung IMMER frisch (Codex-Review zu #2451): dieser Pfad
  // laeuft nie durch `render()`, also blieb `state.showCreator` sonst bei
  // ihrem Anfangswert `false`, oder bei einem veralteten Stand nach dem
  // Umschalten der Einstellung, bis die Aufgabenseite selbst besucht wurde.
  try {
    const { data: prefs } = await api.get('/preferences');
    state.showCreator = prefs?.tasks_show_creator === true;
  } catch { /* alter Stand bleibt - besser das als gar keiner. */ }
  if (user) {
    state.currentUserId = user.id ?? null;
    state.isAdmin       = user.role === 'admin';
  }
}

/**
 * Die persoenlichen Vorgaben fuer eine NEUE Aufgabe (#695, #2125) aus den
 * Praeferenzen in den Zustand: Ziel, Sichtbarkeit, Sperre. EINE Stelle fuer
 * beide Wege - die Aufgabenseite (render) und "+ Neu > Aufgabe" vom Dashboard
 * (openNewTask). Mit #2130 las nur die Seite Sichtbarkeit und Sperre, und das
 * Formular vom Dashboard stand auf "alle"/offen, solange die Seite nicht da war.
 * @param {object|null|undefined} prefs  der Rumpf von `/preferences`
 */
function applyNewTaskDefaults(prefs: any) {
  state.defaultSyncTarget = prefs?.tasks_default_target || '';
  state.defaultVisibility = prefs?.tasks_default_visibility || 'all';
  state.defaultLocked = prefs?.tasks_default_locked === true;
}

/**
 * EINE NEUE AUFGABE ANLEGEN, OHNE AUF DIESER SEITE ZU STEHEN (DW, Ulas U2).
 * "+ Neu > Aufgabe" auf der Uebersicht wechselte hierher und klickte den FAB:
 * die Uebersicht war weg, und nach dem Speichern stand man in der Liste statt
 * dort, wo man angefangen hatte. Jetzt geht dasselbe Formular ueber der
 * aufrufenden Seite auf (wie openTaskById fuers Lesen), und nach dem Speichern
 * frischt `onChanged` genau diese Seite auf.
 *
 * Kein `container`: die aufrufende Seite haelt keine Aufgabenliste, in die
 * revealCreatedTask die neue Zeile einziehen liesse - mit der Uebersicht als
 * Container suchte es dort eine Zeile und zeichnete womoeglich die Liste
 * hinein.
 *
 * OHNE KATEGORIEN KEIN FORMULAR (wie in openTaskById): die Auswahl kaeme leer,
 * und das Speichern liefe in einen Fehler. Dann wirft der Aufruf, und der
 * Aufrufer nimmt den Weg ins Modul.
 * @param {{user?: object|null, onChanged?: () => (void|Promise<void>), signal?: AbortSignal|null}} [opts]
 *        `signal` ist das der aufrufenden Seite: geht sie, bevor das Formular
 *        bereit ist, geht es nicht mehr auf.
 */
export async function openNewTask({ user = null, onChanged = () => {}, signal = null }: { user?: any; onChanged?: () => unknown; signal?: AbortSignal | null } = {}) {
  if (readOnly() || signal?.aborted) return;
  // DAS STANDARDZIEL KOMMT MIT (Review p11, B7). Bis U2 lief "+ Neu > Aufgabe"
  // ueber die Aufgabenseite, deren render() die Praeferenzen las; ohne sie
  // stand das Formular auf "Nur lokal", und die Aufgabe kam nie in der
  // eingestellten CalDAV-Liste an. Scheitert die Anfrage, bleibt der Stand.
  const [,, prefs] = await Promise.all([
    ensureTaskStyles(),
    ensureAwayMeta(user),
    api.get('/preferences').catch(() => null),
  ]);
  // DIE SEITE DARUNTER IST GEGANGEN, waehrend geladen wurde (Review p11): das
  // Formular ginge sonst ueber der neuen Seite auf, mit `onChanged` der alten.
  if (signal?.aborted) return;
  if (prefs) applyNewTaskDefaults(prefs.data);
  if (!state.categories.length) throw new Error(t('tasks.loadError'));
  openTaskModal({ users: state.users, onChanged }, null);
}

/**
 * Eine Aufgabe oeffnen, ohne auf dieser Seite zu stehen (#918).
 *
 * Der Einstieg fuer die Uebersicht, die vier Kalenderansichten, das
 * Dringend-Widget und das Cockpit. Sie zeigen alle dieselbe Aufgabe an und
 * hatten bis dahin nur zwei Moeglichkeiten: ein eigenes, kleineres Kaertchen
 * bauen oder den Nutzer hierher schicken. Beide waren im Einsatz.
 *
 * Geladen wird hier, nicht beim Aufrufer: was eine Aufgabe zum Anzeigen
 * braucht - die vollstaendige Zeile, ihre Erinnerung, die Mitglieder und die
 * Kategorien des Haushalts - weiss dieses Modul, und ein Widget, das sich das
 * selbst zusammensucht, waere die naechste Fassung, die auseinanderlaeuft.
 *
 * `state` wird dabei nur gefuellt, soweit die Ansicht es liest; die Liste
 * dieser Seite bleibt unberuehrt, weil sie in diesem Fall gar nicht steht.
 *
 * @param {number|string} taskId
 * @param {{user?: object|null, container?: HTMLElement|null,
 *          onChanged?: () => (void|Promise<void>)}} opts
 *        `user` ist der angemeldete Mensch, so wie der Router ihn der
 *        aufrufenden Seite gibt. Er steht im Aufruf und wird NICHT aus einem
 *        Global geraten: an ihm haengt, wem seine eigenen Kommentare gehoeren
 *        und wer eine gesperrte Aufgabe umschreiben darf (#830). Fehlt er,
 *        bietet die Ansicht weniger an, als erlaubt waere - still und falsch.
 *        `container` ist die Umgebung, aus der geoeffnet wurde - sie liefert
 *        die Zeile fuers optimistische Ausblenden beim Loeschen. `onChanged`
 *        frischt genau diese Umgebung auf.
 */
export async function openTaskById(taskId: number | string, { user = null, container = null, onChanged = () => {} }: { user?: any; container?: HTMLElement | null; onChanged?: () => void | Promise<void> } = {}) {
  const [task, reminder] = await Promise.all([
    loadTaskForEdit(taskId),
    loadReminderForTask(taskId),
    ensureTaskStyles(),
  ]);
  if (!task) throw new Error(t('tasks.loadError'));
  await ensureAwayMeta(user);

  // OHNE KATEGORIEN KEIN FORMULAR. Die Auswahl wird aus `state.categories`
  // gebaut; blieb der Aufruf oben ohne Antwort, stuende dort ein leeres
  // Auswahlfeld, und ein Speichern schickte eine leere Kategorie, die der
  // Server ablehnt - nachdem wartende Datei-Uploads bereits durch sind. Die
  // Leseansicht bleibt, der Bearbeiten-Knopf faellt weg: kein Knopf ist
  // ehrlicher als einer, der in einen Fehler laeuft (dieselbe Regel wie beim
  // fehlenden Mounter).
  const canOfferEdit = state.categories.length > 0;

  openTaskDetail({
    task,
    reminder,
    users: state.users,
    currentUserId: state.currentUserId,
    isAdmin: state.isAdmin,
    categories: state.categories,
    showCreator: state.showCreator,
    container,
    onChanged,
    edit: !canOfferEdit ? null : {
      mount: (panel, pane) => {
        taskState.modalTags = normalizeTagList(task.tags);
        pane.insertAdjacentHTML('beforeend', renderModalContent({ task, users: state.users, reminder }));
        // `container` reist MIT, obwohl es hier die Uebersicht ist und keine
        // Aufgabenliste haelt: sein zweiter Zweck ist das Ausblenden der Zeile
        // beim Loeschen. Ohne ihn haette derselbe Loeschbefehl zwei Verhalten -
        // ueber den Knopf der Leseansicht ginge die Zeile sofort, ueber den im
        // Formular bliebe sie den ganzen Rueckgaengig-Streifen lang stehen.
        // Nachgeladen wird trotzdem nichts Fremdes: `onChanged` ist gesetzt und
        // verdraengt den `loadTasks`-Default.
        wireTaskForm(panel, { task, container, onChanged });
      },
    },
  });
}

export async function render(container: HTMLElement, { user, signal }: { user?: any; signal?: AbortSignal | null } = {}) {
  // Ein Wiederholen, das erst nach dem Wegnavigieren ankommt, baut nichts mehr:
  // es raeumte sonst unten die Instanz ab, die eine NEUE Aufgaben-Seite schon
  // eingehaengt hat.
  if (signal?.aborted) return;
  taskState.pageSignal = signal ?? null;
  // Jeder Besuch beginnt mit gedeckelten Spalten (KANBAN_COL_CAP).
  kanbanColsShown.clear();
  // Beim Verlassen gehen die Zieh-Instanzen mit (R20): sie hingen in einer
  // Modulvariablen und hielten ueber ihre Rueckrufe die ganze alte Liste fest.
  signal?.addEventListener('abort', () => { destroyTaskSortables(); destroyKanbanSortables(); }, { once: true });
  // Ein Neuaufbau (auch der Wiederholen-Weg des Ladefehlers) haengt die
  // Detailspalte frisch ein; die alte Instanz gehoert zur alten Wurzel.
  taskState.taskMd?.destroy();
  taskState.taskMd = null;
  taskState.paneTaskSig = null;
  taskState.paneRepaintDue = false;
  state.user = user ?? null;
  state.currentUserId = user?.id ?? null;
  // Die Auswahl gehoert zum Besuch, nicht zum Modul: die Shell raeumt die
  // Pille beim Seitenwechsel ab (router.js), also faengt auch der Modus neu an.
  state.bulkSelectMode = false;
  state.selectedTaskIds.clear();
  loadCollapsedGroups();
  loadCollapsedKanbanCols();
  // Die Rolle entscheidet nur darüber, ob ein fremder Kommentar entfernt werden
  // darf (#734) - der Server prüft dieselbe Bedingung noch einmal.
  state.isAdmin = user?.role === 'admin';

  restoreAssignedToMe();
  restoreGroupMode();

  // View-Mode: URL-Parameter > localStorage > Default 'list'
  const urlView = new URLSearchParams(window.location.search).get('view');
  const savedView = localStorage.getItem('yuvomi-tasks-view');
  const KNOWN_VIEWS = ['list', 'kanban', 'history'];
  state.viewMode = KNOWN_VIEWS.includes(urlView!) ? urlView!
    : KNOWN_VIEWS.includes(savedView!) ? savedView!
    : 'list';

  // showFuture aus localStorage wiederherstellen
  try { state.showFuture = localStorage.getItem(SHOW_FUTURE_KEY) === '1'; } catch {}
  // „Bis heute faellig" kommt nur aus der Adresse (siehe state.dueToday).
  applyDueTodayFromAddress(window.location.search);

  const isKanban = state.viewMode === 'kanban';
  // Was nur die Aufgabenliste betrifft, blendet `syncViewChrome` gleich nach
  // dem Einhängen aus - hier steht bewusst keine zweite Fassung derselben
  // Bedingung. `isHistory` traegt nur den Anfangszustand des Umschalters.
  const isHistory = state.viewMode === 'history';

  // Initiales Skeleton (all values are from i18n keys or hardcoded constants, no user data)
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', pageSkeletonHtml({ isKanban, isHistory }));

  if (window.lucide) window.lucide.createIcons({ el: container });
  // Schon das Skelett steht in der Spaltenform, nicht erst die Liste.
  syncSplitHeight(container);

  // Daten laden (Filter-State aus vorheriger Session berücksichtigen)
  try {
    const [tasksData, metaData, preferencesData, displayPeople] = await Promise.all([
      api.get(`/tasks${taskQuery()}`),
      api.getWithSource('/tasks/meta/options'),
      // Reine Anzeigepräferenz: ein Fehler hier darf die Aufgabenliste nicht
      // mit in den Ladefehler ziehen, deshalb eigener Fallback.
      api.get('/preferences').catch(() => ({ data: {} })),
      // WER AN DIESEM TABLETT ABHAKEN DARF (#1209) - und warum nicht die Liste
      // aus `/tasks/meta/options`, die daneben schon geladen wird: die traegt
      // jedes Haushaltsmitglied, auch eines ohne Schreibrecht auf Aufgaben.
      // Der Picker bekaeme damit Namen, deren Wahl der Server mit 403
      // beantwortet, und an einer Kuechenwand sieht das aus wie ein kaputtes
      // Geraet. `/displays/people` beantwortet dieselbe Frage MIT der
      // Rechtelage, aus derselben Aufloesung wie die Absage.
      //
      // Der Fallback ist eine LEERE Liste und kein Rueckfall auf `meta.users`:
      // ohne Antwort weiss diese Seite nicht, wer abhaken darf, und eine
      // geratene Liste waere die zweite Wahrheit. Ohne Liste zeichnet sich kein
      // Picker - das ist die richtige Richtung fuer einen Irrtum.
      actingAsDisplay() ? api.get('/displays/people').catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
    ]);
    state.loadError = null;
    // `metaData` traegt jetzt `{ data, fromCache }` - der Rumpf steht in `.data`.
    const meta = metaData.data ?? {};
    // `/tasks/meta/options` bringt als einziger Pfad alle drei.
    const alleStale = metaData.fromCache === true;
    state.metaStale = { users: alleStale, categories: alleStale, tags: alleStale };
    state.tasks = tasksData.data ?? [];
    state.users = meta.users ?? [];
    state.displayPeople = (displayPeople.data ?? []).filter((p: any) => p.can_tick_off);
    state.categories = meta.categories ?? [];
    state.allTags = meta.tags ?? [];
    state.defaultPoints = Number(meta.default_points) || 0;
    state.subtasksExpandedByDefault = preferencesData.data?.tasks_subtasks_expanded === true;
    state.showCreator = preferencesData.data?.tasks_show_creator === true;
    applyNewTaskDefaults(preferencesData.data);
  } catch (err) {
    console.error('[Tasks] Ladefehler:', err);
    // Der Toast allein war die falsche Antwort: er verging, und darunter blieb
    // „Keine Aufgaben - alles erledigt?" mit „Aufgabe erstellen" stehen. Bei
    // einem Serverfehler behauptet das nicht nur Datenverlust, es behauptet
    // Erledigung - und bietet als einzigen Ausweg eine schreibende Handlung.
    // Dieselbe Verwechslung, die Einkauf und Essensplan 2026-07-30 hatten
    // (Critique P0); `renderTaskList` prueft das Feld jetzt VOR dem Leer-Zweig.
    state.loadError = err;
    state.tasks = [];
    state.users = [];
    state.displayPeople = [];
    state.categories = [];
    state.allTags = [];
    state.metaStale = { users: false, categories: false, tags: false };
    state.defaultPoints = 0;
    state.subtasksExpandedByDefault = false;
    state.showCreator = false;
    applyNewTaskDefaults(null);
  }

  // UI verdrahten
  installPopoverMenus(container);
  wireViewToggle(container);
  wireToolbar(container);
  wireNewTaskBtn(container);
  wireTaskList(container);
  wireBulkEscape(container);
  wireTagBadgeFilter(container);
  renderFilters(container);
  // Im Verlauf holt renderTaskList den Bestand selbst nach - er steckt nicht in
  // `/tasks`, und sein Ladefehler ist ein eigener.
  const firstPaint = renderTaskList(container);

  wirePageSearch(container, {
    id: 'tasks-search',
    onQuery: (value) => {
      state.searchQuery = value;
      renderTaskList(container);
    },
  });

  // Liste + Detail einhaengen - erst jetzt, weil die Zeilen stehen muessen:
  // der Deep-Link `?open=<id>` waehlt ab der Schwelle seine Zeile aus und
  // oeffnet darunter (und im Brett) die Detailansicht wie bisher. Der Verlauf
  // zeichnet seine Zeilen erst nach einer eigenen Anfrage (#1550): ohne das
  // Warten fehlte die Zeile beim Einhaengen, und ein `?open=` auf einen
  // Eintrag ginge als Blatt ueber der Spalte auf statt ihn auszuwaehlen.
  // `loadHistory` faengt seinen Fehler selbst ab und wirft nie.
  if (state.viewMode === 'history') await firstPaint;
  mountTaskSplit(container, signal);
}

/** Das Skelett der Seite vor dem ersten Laden (render): Kopf, Liste mit Platzhaltern, Detailspalte, FAB. */
function pageSkeletonHtml({ isKanban, isHistory }: { isKanban: boolean; isHistory: boolean }) {
  return `
    <div class="tasks-page app-page app-page--full${state.viewMode !== 'kanban' ? ' app-page--list-detail' : ''}" data-composition="full">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--title-tools tasks-toolbar">
        <h1 class="page-toolbar__title">${t('tasks.title')}</h1>
        ${renderPageSearch({
          id: 'tasks-search',
          label: t('tasks.searchPlaceholder'),
          placeholder: t('tasks.searchPlaceholder'),
          value: state.searchQuery,
          clearLabel: t('common.searchClear'),
          className: 'tasks-toolbar__search page-toolbar__center',
        })}
        <div class="page-toolbar__actions">
          <!-- KOPFREGEL MOBIL (2026-09-26): unter dem Large Title EINE Zeile -
               Such-Icon, Ansicht, „Filter (n)" und EIN Werkzeugmenue, wie in
               den Dokumenten. Vorher standen hier sechs lose Knoepfe (Liste,
               Kanban, Verlauf, Mehrfachauswahl, Kategorien, Tags), die Suche
               fiel dadurch allein in eine dritte Zeile, und darunter kam noch
               eine Chipzeile: Kopf 176px, erste Aufgabe bei y=287 (A3 P1-2).
               Die Chipzeile ist ins Filterblatt gewandert - "Offen", "Mir
               zugewiesen", "Geplante" und die Gruppierung stehen dort
               beschriftet, die ZAHL am Knopf sagt, dass etwas gesetzt ist
               (Kalender-Muster). Der Verlauf ist seit R19 die dritte Wahl im
               Segment: als Menue-Schalter hatte er keinen aktiven Ort. -->
          ${/* DIE ANSICHTSWAHL IST DAS KANON-SEGMENT (D1, Critique 2026-10-16):
                `.segmented` in der Icon-Variante mit gleitender Kapsel statt des
                eigenen `.group-toggle`. Unter 768px steht sie als Einfachauswahl
                im Werkzeugmenue (wie in den Dokumenten): Lupe, Filter und Menue
                passen dann neben den Large Title, und die zweite Kopfzeile
                entfaellt (Kopfregel mobil 1a). Unter 390px passen nur noch
                zwei Knoepfe, der Filter steht dort ebenfalls im Menue (#2425). */ ''}
          <div class="segmented segmented--icons tasks-view-toggle" id="view-toggle" role="group" aria-label="${t('tasks.viewToggleLabel')}">
            <button type="button" class="segmented__item${isKanban || isHistory ? '' : ' is-active'}" data-view="list"
                    title="${t('tasks.listView')}" aria-label="${t('tasks.listView')}" aria-pressed="${!isKanban && !isHistory}">
              <i data-lucide="list" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.listView')}</span>
            </button>
            <button type="button" class="segmented__item${isKanban ? ' is-active' : ''}" data-view="kanban"
                    title="${t('tasks.kanbanView')}" aria-label="${t('tasks.kanbanView')}" aria-pressed="${isKanban}">
              <i data-lucide="columns" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.kanbanView')}</span>
            </button>
            <button type="button" class="segmented__item${isHistory ? ' is-active' : ''}" data-view="history"
                    title="${t('tasks.historyView')}" aria-label="${t('tasks.historyView')}" aria-pressed="${isHistory}">
              <i data-lucide="history" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.historyView')}</span>
            </button>
          </div>
          ${/* D2: der Ausloeser ist ein Kopf-Icon-Knopf, die Zahl aktiver Filter
                steht als Badge daran - kein Wort "Filter" mehr, das mobil die
                Titelzeile sprengte. */ ''}
          ${filterButtonHtml({ id: 'tasks-filter-btn', count: activeFilterCount(), className: 'tasks-toolbar__filter' })}
          ${/* Alles, was die Seite VERWALTET statt zeigt, steht beschriftet
                im Menue (documents-tools-btn). Die schreibenden Eintraege
                fehlen bei Nur-lesen (#467), der Verlauf bleibt: er zeigt nur. */ ''}
          ${pageToolsMenuHtml({ id: 'tasks-tools-menu', label: t('common.moreActions'), items: toolsMenuItems() })}
          ${/* DIE PRIMAERAKTION IST DER FAB (#fab-new-task, unten): die Shell
                dockt ihn am Zeigergeraet mit seinem Nomen hier an
                (dockFabIntoToolbar), wie in jedem Modul. Ein eigener Kopfknopf
                war die zweite Bauart derselben Handlung (Re-Critique
                2026-09-27, D3). */ ''}
        </div>
      </div>

      <div class="tasks-body">
        ${/* DIE SAMMELAKTIONEN STEHEN IN DER PILLE DER SHELL
              (utils/bulk-pill.js, updateBulkActionsBar), wie in Einkauf,
              Kontakten und Vorrat - nicht mehr als eigene Leiste ueber der
              Liste (Re-Critique 2026-09-27, D5). */ ''}
        <div class="sr-only" role="status" aria-live="polite" id="tasks-reorder-announce"></div>
        <div class="split-view tasks-split">
        <div id="task-list" class="split-view__list" data-scroll-port="tasks">
          ${[1,2,3].map(() => `
            <div class="widget-skeleton" style="margin-bottom:var(--space-2)">
              <div class="skeleton skeleton-line skeleton-line--medium" style="height:18px;margin-bottom:var(--space-3)"></div>
              <div class="skeleton skeleton-line skeleton-line--full" style="height:14px;margin-bottom:var(--space-2)"></div>
              <div class="skeleton skeleton-line skeleton-line--short" style="height:12px"></div>
            </div>`).join('')}
        </div>
        ${splitViewDetailHtml({
          id: 'tasks',
          label: t('tasks.detailPaneLabel'),
          empty: { icon: 'list-checks', title: t('tasks.pickOne'), hint: t('tasks.pickOneHint') },
        })}
        </div>
        ${readOnly() ? '' : `
        <button class="page-fab" id="fab-new-task" aria-label="${t('tasks.newTask')}" data-dock-label="${t('newLabel.tasks')}">
          <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
        </button>`}
      </div>
    </div>
  `;
}

// The calls from a lower part up into a higher one (state.ts, taskHooks).
taskHooks.archiveTaskIds = archiveTaskIds;
taskHooks.loadTasks = loadTasks;
taskHooks.openTaskSheet = openTaskSheet;
taskHooks.openTaskView = openTaskView;
taskHooks.render = render;
taskHooks.renderFilters = renderFilters;
taskHooks.renderTaskList = renderTaskList;
taskHooks.updateBulkActionsBar = updateBulkActionsBar;
