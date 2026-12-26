/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html } from 'lit-html';
import { flushRowFill } from '/utils/row-fill.ts';
import { draw } from '/utils/lit-draw.ts';
import { t } from '/i18n.js';
import { mountMasterDetail, releaseAddressOnClose } from '/utils/master-detail.ts';
import { normalizeTagList } from '/utils/task-fields.ts';
import { showToast } from '/utils/toast-show.ts';
import { openTaskDetail } from '/components/task-detail/index.ts';
import { taskState, state } from './state.ts';
import { canEditTaskDefinition, readOnly } from './access.ts';
import { loadTasks, loadTaskForEdit, loadReminderForTask } from './data.ts';
import { TASK_DETAIL_PARAM, mdRowIds, visibleMdIds, taskSig, moveSelectionOn, syncSplitHeight } from './pane-sync.ts';
import { renderModalContent } from './dialogs/task-form.ts';
import { openTaskModal, wireTaskForm } from './dialogs/task-modal.ts';
import { updateBulkActionsBar } from './bulk.ts';
import type { Task } from './types.ts';

/**
 * Die geteilte Leseansicht mit dem Kontext DIESER Seite.
 *
 * Das Bearbeiten-Formular wird hier eingehaengt und nicht in der Komponente:
 * es gehoert dem Aufgabenmodul. Die Ansicht selbst kommt ohne aus (#918) - wer
 * sie ohne Mounter oeffnet, bekommt eine ohne Bearbeiten-Knopf statt einen,
 * der ins Leere fuehrt.
 */
export function openTaskView(task: Task, reminder: object | object[] | null, container: HTMLElement, { pane = null }: { pane?: HTMLElement | null } = {}) {
  const composeSubtask = taskState.composeSubtaskFor != null && taskState.composeSubtaskFor as any === String(task.id);
  taskState.composeSubtaskFor = null;
  openTaskDetail({
    task,
    composeSubtask,
    reminder,
    users: state.users as any,
    currentUserId: state.currentUserId,
    isAdmin: state.isAdmin,
    categories: state.categories,
    showCreator: state.showCreator,
    container,
    // In der Spalte zeigt die Ansicht ihre eigene Aenderung (Teilaufgabe,
    // Kommentar) schon selbst - die Liste zieht nach, ohne das Detail neu zu
    // malen und dabei den Fokus aus dem Knopf zu reissen, der ihn gerade hat.
    onChanged: pane ? () => loadTasks(container, { paneQuiet: true }) : () => loadTasks(container),
    pane,
    onClose: pane ? () => onPaneActionClosed(container) : undefined,
    // Bestaetigt geschrieben, Nachladen gescheitert: die Spalte neu zeichnen -
    // frisch vom Server oder als Fehlerzustand mit „Erneut versuchen".
    onStale: pane ? () => taskState.taskMd?.refresh({ repaint: true }) : undefined,
    // Ohne Mounter baut die geteilte Ansicht keinen Bearbeiten-Knopf (#918) -
    // besser als einer, der ins Leere fuehrt. openTaskDetail zieht denselben
    // Schluss ohnehin noch einmal ueber canEditTaskDefinition(); der Verzicht
    // hier spart den Umweg und sagt es an der Stelle, an der das Formular
    // eingehaengt wuerde.
    edit: readOnly() ? null : {
      mount: (panel, pane) => {
        // Working-Set VOR dem Rendern setzen: renderTagChips in wireTaskForm
        // liest ihn direkt danach.
        taskState.modalTags = normalizeTagList(task.tags);
        draw(pane, renderModalContent({ task, users: state.users, reminder }), 'beforeend');
        wireTaskForm(panel, { task, container });
      },
      // Aus der Detailspalte: das regulaere Formular-Modal, mit Fusszeile,
      // Verwerfen-Frage und Fokusfuehrung (detail-view/column.ts, openInPane).
      standalone: pane ? () => openTaskModal({ task, users: state.users as any, reminder }, container) : undefined,
    },
  });
}

/**
 * Eine Aktion im Detail hat die Ansicht abgemeldet (detail-view/column.ts ruft
 * `onClose` aus `close()`). Status und Ablage laden danach die Liste nach -
 * dort entscheidet syncPaneAfterRender. Das Loeschen blendet die Zeile sofort
 * aus und laedt erst nach dem Rueckgaengig-Fenster; die Auswahl rueckt deshalb
 * gleich weiter, statt fuenf Sekunden eine geloeschte Aufgabe zu zeigen.
 */
export function onPaneActionClosed(container: HTMLElement) {
  taskState.paneRepaintDue = true;
  setTimeout(() => {
    const listEl = container.querySelector<HTMLElement>('#task-list');
    const selected = taskState.taskMd?.selectedId();
    if (!listEl || selected == null || !taskState.taskMd!.isSplit()) return;
    if (visibleMdIds(listEl).has(selected)) return;
    if (!listEl.querySelector(`[data-md-id="${CSS.escape(selected)}"]`)) return;
    moveSelectionOn(listEl, mdRowIds(listEl), selected);
  }, 0);
}

/**
 * Das Sheet bzw. Popover einer Aufgabe - der Weg unter der Schwelle.
 *
 * Erst zwei Anfragen, dann das Blatt. `signal` kommt vom Baustein (openNarrow)
 * und bricht ab, wenn in der Zwischenzeit Zurueck gedrueckt, das Fenster breit
 * (Detail in der Spalte) oder die Seite verlassen wurde - dann gilt das
 * Ergebnis nicht mehr, und ein Blatt legte sich ueber die neue Lage.
 */
export async function openTaskSheet(id: number | string, container: HTMLElement, signal: AbortSignal | null = null) {
  try {
    const [task, reminder] = await Promise.all([
      loadTaskForEdit(id),
      loadReminderForTask(id),
    ]);
    if (signal?.aborted) return;
    openTaskView(task, reminder, container);
  } catch {
    if (!signal?.aborted) showToast(t('tasks.loadError'), 'danger');
  }
}

/**
 * Direkt das Bearbeiten-Formular einer Aufgabe oeffnen (Zeilenmenue "Bearbeiten", #3736).
 *
 * Prueft nach dem Laden erneut `canEditTaskDefinition(task)`: wurde die Aufgabe
 * zwischen dem Zeichnen der Liste und dem Klick gesperrt, oeffnet die
 * Leseansicht statt eines Formulars, dessen Speichern scheitern wuerde.
 */
export async function openTaskEdit(id: number | string, container: HTMLElement) {
  if (readOnly()) return;
  try {
    const [task, reminder] = await Promise.all([
      loadTaskForEdit(id),
      loadReminderForTask(id),
    ]);
    if (!task) {
      showToast(t('tasks.loadError'), 'danger');
      return;
    }
    if (!canEditTaskDefinition(task)) {
      openTaskView(task, reminder, container);
      return;
    }
    openTaskModal({ task, users: state.users as any, reminder }, container);
  } catch {
    showToast(t('tasks.loadError'), 'danger');
  }
}

/**
 * Das Detail einer Aufgabe in die Spalte zeichnen.
 *
 * Geladen wird die volle Aufgabe wie fuer das Sheet: die Listenzeile traegt
 * weder Beschreibung noch Dokumente. Dauert es, weicht der alte Inhalt einem
 * Skelett - sonst stuende die vorige Aufgabe neben der neuen Auswahl.
 */
export async function renderTaskPane(id: number | string, body: HTMLElement, signal: AbortSignal, container: HTMLElement) {
  const slow = setTimeout(() => {
    if (signal.aborted) return;
    draw(body, html`
      <div class="tasks-pane-skeleton" aria-hidden="true">
        <div class="skeleton skeleton-line skeleton-line--medium"></div>
        <div class="skeleton skeleton-line skeleton-line--full"></div>
        <div class="skeleton skeleton-line skeleton-line--short"></div>
      </div>`);
  }, 150);
  let task = null;
  let reminder = null;
  try {
    [task, reminder] = await Promise.all([loadTaskForEdit(id), loadReminderForTask(id)]);
  } catch (err: any) {
    clearTimeout(slow);
    if (signal.aborted) return undefined;
    // Weg oder nicht (mehr) sichtbar: `false`, der Baustein faellt still in
    // den Leerzustand und nimmt `?open=` weg. Alles andere (Netz, 500) ist
    // voruebergehend: werfen - die Auswahl bleibt, und die Spalte zeigt den
    // Fehler mit „Erneut versuchen" (Vertrag in utils/master-detail.ts).
    if (err?.status === 404 || err?.status === 403) return false;
    throw err;
  }
  clearTimeout(slow);
  if (signal.aborted) return undefined;
  if (!task) return false;
  taskState.paneTaskSig = taskSig(id);
  openTaskView(task, reminder, container, { pane: body });
  return undefined;
}

export function mountTaskSplit(container: HTMLElement, signal?: AbortSignal | null) {
  const root = container.querySelector<HTMLElement>('.tasks-split');
  const page = container.querySelector('.tasks-page');
  if (!root || !page || signal?.aborted) return;

  // Ein Deep-Link auf eine Aufgabe, die in dieser Liste nicht steht (erledigt,
  // abgelegt, weggefiltert - die globale Suche findet alle): keine Auswahl
  // ohne Zeile, sondern das Sheet wie bisher. Der Link BLEIBT in der Adresse,
  // solange das Blatt offen ist (Kopieren, Neuladen, Vor - Codex an #1477;
  // beim Schliessen geht er, R22 D2); der Baustein laesst nur diese
  // Anfangsauswahl liegen, statt sie ohne Zeile zu beanspruchen.
  const initial = new URLSearchParams(location.search).get(TASK_DETAIL_PARAM);
  // Die verlinkte Zeile muss stehen, auch wenn sie im ersten Aufbau erst
  // spaeter gekommen waere (utils/row-fill.ts).
  if (initial) flushRowFill(container.querySelector('#task-list'));
  const sheetFor = initial && !root.querySelector(`[data-md-id="${CSS.escape(initial)}"]`) ? initial : null;

  taskState.taskMd = mountMasterDetail({
    root,
    param: TASK_DETAIL_PARAM,
    signal,
    deepLinkNarrow: true,
    claimInitial: sheetFor == null,
    // Die Spalte steht erst ab 65rem Seitenbreite (layout.css, module-surface);
    // darunter fragt der Baustein die Box nicht ab - das erzwang mobil im
    // Frame des Wechsels ein Layout der ganzen Liste (4x CPU: 13-18 ms).
    splitMedia: '(min-width: 65rem)',
    renderDetail: (id, body, ctx) => renderTaskPane(id, body, ctx.signal, container),
    openNarrow: (id, _trigger, { signal }) => openTaskSheet(id, container, signal),
    // Enter auf der gewaehlten Zeile: Bearbeiten, wie der Knopf im Kopf der
    // Spalte - ohne Schreibrecht steht dort keiner, dann fuehrt Enter ins
    // Detail.
    onEnter: () => {
      const edit = root.querySelector<HTMLElement>('#detail-pane-edit');
      if (edit) edit.click();
      else root.querySelector<HTMLElement>('.split-view__detail')?.focus();
    },
  });
  const handle = taskState.taskMd;
  // Eine laufende Auswahl zieht in die neue Spalte um (Neuaufbau der Liste).
  if (state.bulkSelectMode) updateBulkActionsBar(container);
  signal?.addEventListener('abort', () => {
    if (taskState.taskMd === handle) taskState.taskMd = null;
    taskState.paneTaskSig = null;
    taskState.paneRepaintDue = false;
  }, { once: true });

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncSplitHeight(container));
    ro.observe(page);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
  syncSplitHeight(container);
  // Ein Deep-Link weiter unten in der Liste: die gewaehlte Zeile ins Bild,
  // sonst steht rechts ein Detail, dessen Zeile niemand sieht.
  const chosen = taskState.taskMd.isSplit() && taskState.taskMd.selectedId() != null
    ? root.querySelector(`[data-md-id="${CSS.escape(taskState.taskMd.selectedId() as string)}"]`)
    : null;
  chosen?.scrollIntoView?.({ block: 'nearest' });
  // Mit dem Signal der Seite: verlaesst der Nutzer sie waehrend der Anfragen,
  // geht kein Blatt ueber der Zielseite auf.
  if (sheetFor) {
    openTaskSheet(sheetFor, container, signal);
    // Das Blatt schliesst - `?open=` geht mit ihm (R22, D2).
    releaseAddressOnClose(TASK_DETAIL_PARAM, sheetFor, { signal });
  }
}
