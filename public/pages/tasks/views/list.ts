/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { beginRowFill, drawRowIcons } from '/utils/row-fill.ts';
import { stagger, drawIconsInSightOrder } from '/utils/stagger.ts';
import { maybeShowSwipeHint } from '/utils/swipe-row.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, elementsOf, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { emptyStateHTML, mountLoadError, searchEmptyHTML } from '/utils/empty-state.ts';
import { taskState, taskHooks, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { taskSortNow, sortTasks, sortTasksManual, canReorderTasks } from '../common.ts';
import { isGroupCollapsed, groupBy } from '../groups.ts';
import { filteredTasks } from '../data.ts';
import { renderSwipeRow, renderTaskCard, taskResetButton, wireTaskSearchReset } from './card.ts';
import { mdRowIds, syncPaneAfterRender } from '../pane-sync.ts';
import { renderKanban } from './kanban.ts';
import { renderRoutineGroups } from './routines.ts';
import { loadHistory } from './history.ts';
import { wireTaskReorder, refreshTaskHandleLabels } from '../reorder.ts';
import { updateBulkActionsBar } from '../bulk.ts';
import { syncSortMode } from './chrome.ts';
import { wireSwipeGestures } from '../list-events.ts';
import type { Task } from '../types.ts';

/**
 * @param {object[]} tasks
 * @param {string} groupMode
 * @param {(items: object[], render: (task: object) => Markup) => Markup | Markup[]} [rowsMarkup]
 *   baut die Zeilen einer Gruppe - der erste Aufbau setzt dort Platzhalter
 *   (utils/row-fill.ts, Critique R22-F F2.1)
 */
export function renderTaskGroups(tasks: Task[], groupMode: string, rowsMarkup: RowsMarkup = (items, render) => items.map(render)): Markup {
  if (!tasks.length) {
    // Leere Suche ≠ leeres Modul: bei aktiver Suche wäre „Noch keine Aufgaben"
    // schlicht falsch und der Anlegen-CTA die falsche Antwort (Notizen-Muster).
    const isFiltered = state.searchQuery.trim().length > 0;
    // Der Suchbegriff geht ROH in den Renderer: der escapt selbst. Vorher stand
    // hier ein `esc()` vor der Uebergabe, weil das Ergebnis in ein
    // Template-Literal floss - ueber den Renderer waere daraus eine zweite
    // Maskierung geworden und „a&b" haette als „a&amp;b" auf dem Schirm gestanden.
    // EIN Leerzustand fuer jede leere Suche (searchEmptyHTML, R19): hier stand
    // "Keine Treffer" OHNE Ausweg, im Brett daneben "Suche leeren".
    return html`${foreign(isFiltered
      ? searchEmptyHTML({ query: state.searchQuery, resetAttrs: { 'data-tasks-reset-search': '' } })
      : emptyStateHTML({
        icon: 'circle-check-big',
        title: t('tasks.emptyTitle'),
        description: t('tasks.emptyDescription'),
        hint: t('emptyHint.tasks'),
        // Der CTA klickt den FAB, und den gibt es bei `tasks: read` nicht mehr.
        // Ohne diese Zeile blieb er als einziger Knopf einer leeren Seite
        // stehen und tat beim Antippen nichts.
        action: readOnly() ? undefined : { tone: 'secondary', label: t('tasks.emptyAction'), icon: 'plus', attrs: { id: 'empty-cta-tasks' } },
      }))}`;
  }

  const now = taskSortNow();
  const groups = groupBy(tasks, groupMode);
  const reorderable = canReorderTasks(groupMode);
  const compare = groupMode === 'category' ? sortTasksManual : sortTasks;
  return html`${groups.map(({ id, label, tasks: groupTasks }) => {
    const sorted = [...groupTasks].sort((a, b) => compare(a, b, now));
    const collapsed = isGroupCollapsed(groupMode, id);
    return html`
    <div class="task-group list-group" data-group-id="${id}">
      <!-- Gruppenkopf als echte Ueberschrift (Critique 2026-08-10): /tasks
           hatte genau EIN h-Element im ganzen Dokument, und wer per H-Taste
           navigiert, kam damit auf den Seitentitel und nicht weiter. Der
           Seitentitel ist h1, die Gruppe darunter also h2.

           Die FORM kommt seit der Zusammenfuehrung aus der geteilten
           Gruppen-Grammatik (styles/list-row.css), wie im Einkauf und im
           Vorrat: Label und Zaehlstand stehen NEBENEINANDER. Vorher trug der
           Kopf ein eigenes space-between und schob die Zahl an die rechte
           Traegerkante - auf 1280px stand sie damit 640px vom Gruppennamen
           entfernt und las sich als unverbundener Wert. Genau diesen Befund
           hatte der Einkauf am 2026-07-30 schon einmal. -->
      <h2 class="list-group__title">
        <!-- Der Kopf ist ein Knopf, keine anklickbare Ueberschrift (#812): nur
             so kennt ihn die Tastatur, und nur so kann aria-expanded den
             Zustand ueberhaupt melden. -->
        <button type="button" class="list-group__toggle" data-group-toggle="${id}"
                aria-expanded="${collapsed ? 'false' : 'true'}">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${collapsed ? ' list-group__chevron--collapsed' : ''}"></i>
          <span>${label}</span>
        </button>
        <span class="list-group__count">${groupTasks.length}</span>
        ${reorderable && groupTasks.some((x) => x.sort_order != null) ? taskResetButton(id, label) : nothing}
      </h2>
      ${collapsed ? nothing : html`<div class="row-carrier">
        ${rowsMarkup(sorted, (t: Task) => renderSwipeRow(t, renderTaskCard(t, {
          selecting: state.bulkSelectMode,
          selected: state.bulkSelectMode && state.selectedTaskIds.has(t.id),
          expandedSubtasks: state.subtasksExpandedByDefault,
          showCategory: groupMode !== 'category',
          reorderable,
        })))}
      </div>`}
    </div>`;
  })}`;
}

/** Builds the rows of one group from its tasks and the renderer of one row. */
export type RowsMarkup = (items: Task[], render: (task: Task) => Markup) => Markup | Markup[];

/**
 * The rows of the first build through row-fill: placeholders in their height
 * (markup strings of utils/row-fill.ts, entering as foreign markup), each
 * filled later with the nodes of its drawn row. Every later build draws whole.
 */
function filledRows(fill: ReturnType<typeof beginRowFill>, doc: Document): RowsMarkup {
  // Die Zeichen bleiben Platzhalter: drawRowIcons zeichnet sie je Happen.
  return (items, render) => (fill.lazy
    ? html`${foreign(fill.rows(items, (task: Task) => elementsOf(render(task), doc, { icons: false })))}`
    : items.map(render));
}

// --------------------------------------------------------
// Partielle DOM-Updates
// --------------------------------------------------------

/** So viele Zeilen bekommen ihre Zeichen sofort - mehr stehen auf keinem Bildschirm. */
const ICON_ROWS_NOW = 30;

/**
 * DIE ZEICHEN DER LISTE KOMMEN IN SICHT-REIHENFOLGE (R20, Re-Critique
 * 2026-10-17 a6 P2). Jede Zeile traegt mehrere Lucide-Platzhalter; bei 200
 * Aufgaben ersetzte `createIcons` rund tausend davon im Frame des Wechsels
 * (210 ms bei 4x CPU). Die ersten ICON_ROWS_NOW Zeilen - der Bildschirm und
 * mehr - bekommen ihre Zeichen sofort, der Rest danach in Happen je Task.
 * Seit R22 (D22) je ZEILE statt je Gruppe und als geteilter Baustein
 * (`drawIconsInSightOrder`, utils/stagger.ts): eine Gruppe mit 120 Aufgaben war
 * sonst ein einziger Happen im Frame des Wechsels.
 */
function drawTaskIcons(listEl: HTMLElement) {
  drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: ICON_ROWS_NOW } as Parameters<typeof drawIconsInSightOrder>[1]);
}

export function renderTaskList(container: HTMLElement, { paneQuiet = false, quietDraw = null }: { paneQuiet?: boolean; quietDraw?: ((draw: () => void) => void) | null } = {}) {
  // Der Modus steht an der Seitenwurzel (`.is-selecting`, wie in den
  // Kontakten): die Shell nimmt daran Kapsel und FAB weg (layout.css,
  // "Auswahlmodus"), die Zeilen ihren Wisch-Pfeil.
  container.querySelector('.tasks-page')?.classList.toggle('is-selecting', state.bulkSelectMode);
  // Gruppieren und Auswahl entscheiden, ob es eine Handordnung gibt.
  syncSortMode(container);
  // VOR dem Ladefehler der Aufgaben: der Verlauf hat seinen eigenen Bestand und
  // seinen eigenen Fehler. Ein gescheitertes `/tasks` sagt nichts darüber, ob
  // die Vorgänge zu haben sind - stünde die Weiche danach, zeigte der Verlauf
  // den Fehler einer Abfrage, die er gar nicht braucht.
  if (state.viewMode === 'history') {
    // NEU LADEN, nicht den zwischengespeicherten Bestand neu malen. Jeder
    // schreibende Weg endet auf `loadTasks() -> renderTaskList()`, und genau
    // dort aendert sich der Verlauf mit: ein wieder geoeffneter Haken loescht
    // seinen Eintrag serverseitig. Ohne das Nachladen blieb die zurueckgenommene
    // Erledigung stehen, bis jemand die Ansicht verliess.
    // Das Versprechen geht zurueck: render() wartet beim Einstieg darauf, bevor
    // es Liste + Detail einhaengt (der Deep-Link braucht die Zeilen).
    return loadHistory(container, { afterWrite: true, quiet: paneQuiet, quietDraw });
  }
  // VOR der Kanban-Weiche: nach einem Ladefehler ist `state.tasks` ebenfalls
  // leer, und beide Ansichten haengen an demselben `#task-list`. Nur die
  // Reihenfolge trennt hier „nichts angelegt" von „nicht geladen".
  if (state.loadError) {
    const listEl = container.querySelector<HTMLElement>('#task-list');
    if (listEl) {
      mountLoadError(listEl, {
        title: t('tasks.listLoadError'),
        description: t('common.loadErrorDescription'),
        error: state.loadError,
        retryLabel: t('common.retry'),
        onRetry: () => taskHooks.render!(container, { user: state.user, signal: taskState.pageSignal }),
      });
    }
    return;
  }
  if (state.viewMode === 'kanban') {
    renderKanban(container);
    return;
  }
  const listEl = container.querySelector<HTMLElement>('#task-list');
  if (!listEl) return;
  // Die Reihenfolge VOR dem Neuzeichnen: verlaesst die ausgewaehlte Zeile die
  // Ansicht, rueckt die Auswahl auf ihre Nachbarin (syncPaneAfterRender).
  const orderBefore = mdRowIds(listEl);
  // DER ERSTE AUFBAU ZEICHNET NUR, WAS IM BILD STEHT (Critique R22-F, F2.1):
  // jede andere Zeile steht als Platzhalter in ihrer Hoehe und kommt in
  // Happen nach (utils/row-fill.ts). Mobil 4x CPU, 261 Aufgaben: der Frame des
  // Wechsels hielt das alte Bild 276 ms. Jeder spaetere Aufbau zeichnet ganz.
  const fill = beginRowFill(listEl, { group: '.task-group' });
  // `icons: false`: die Zeichen kommen in Sicht-Reihenfolge (drawTaskIcons,
  // R20) - draw() wuerde sie alle im Frame des Wechsels materialisieren.
  draw(listEl, state.viewMode === 'routines'
    ? renderRoutineGroups(filteredTasks(), filledRows(fill, listEl.ownerDocument))
    : renderTaskGroups(filteredTasks(), state.groupMode, filledRows(fill, listEl.ownerDocument)), 'replace', { icons: false });
  // Nachgekommene Zeilen bekommen Zeichen und Wischgeste wie die ersten
  // (die Verdrahtung uebergeht Zeilen, die sie schon haben).
  fill.start({ onRows: (rows) => {
    drawRowIcons(rows);
    wireSwipeGestures(container);
    // #3279: a row filled in later misses its "Position N of M" (it did not
    // exist yet when wireTaskReorder() set the first labels). Its carrier is
    // the only group whose count changed, so it alone needs a fresh label.
    const carriers = new Set(rows.map((row) => row.closest<HTMLElement>('.row-carrier')).filter((el): el is HTMLElement => el !== null));
    carriers.forEach(refreshTaskHandleLabels);
  } });
  drawTaskIcons(listEl);
  // The switch of the routines tab is drawn anew with the list; the key lets the capsule glide on.
  attachSegmentIndicator(listEl.querySelector('.routines-bar .segmented'), { key: 'tasks-routine-view' });
  syncPaneAfterRender(listEl, orderBefore, { quiet: paneQuiet });
  stagger(listEl.querySelectorAll('.swipe-row, .kanban-card'), { host: listEl });
  updateBulkActionsBar(container);
  wireSwipeGestures(container);
  wireTaskReorder(container);
  // Kein Hinweis auf eine Geste, die der Auswahlmodus gerade abschaltet.
  if (!state.bulkSelectMode) maybeShowSwipeHint(container);
  wireTaskSearchReset(container, listEl);
  listEl.querySelector('#empty-cta-tasks')?.addEventListener('click', () => {
    document.querySelector<HTMLElement>('.page-fab')?.click();
  });
}
