/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { vibrate } from '/utils/tactile.ts';
import { t } from '/i18n.js';
import { makeSortable } from '/utils/sortable.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { taskState, state } from './state.ts';
import { reloadIfTaskGone, canReorderTasks } from './common.ts';
import { loadTasks } from './data.ts';
import { taskResetButton } from './views/card.ts';
import { draw } from '/utils/lit-draw.ts';
import type { SortableOptions, Task, TaskOrderRun } from './types.ts';


export function destroyTaskSortables() {
  taskState.taskSortables.forEach((inst) => { try { inst.destroy(); } catch { /* schon abgeraeumt */ } });
  taskState.taskSortables = [];
}

/** Zeilen einer Gruppe in DOM-Reihenfolge. */
function taskRows(rowsEl: HTMLElement): HTMLElement[] {
  return Array.from(rowsEl.querySelectorAll<HTMLElement>(':scope > .swipe-row'));
}

/**
 * Position und Gesamtzahl in die Griff-Beschriftungen. Nach jedem Zug erneut:
 * bei der Tastaturbedienung ist der Griff das fokussierte Element, und seine
 * Beschriftung die einzige Rueckmeldung darueber, wo die Aufgabe jetzt steht.
 */
export function refreshTaskHandleLabels(rowsEl: HTMLElement | null) {
  if (!rowsEl) return;
  const rows = taskRows(rowsEl);
  rows.forEach((row, idx) => {
    const handle = row.querySelector('.list-row__drag');
    const name = row.querySelector('.task-card__title')?.textContent?.trim() ?? '';
    handle?.setAttribute('aria-label', `${t('shopping.reorderHandle', { name })}, ${
      t('shopping.reorderPosition', { index: idx + 1, total: rows.length })}`);
  });
}

function announceTaskMove(container: HTMLElement, row: HTMLElement) {
  const el = container?.querySelector('#tasks-reorder-announce');
  if (!el || !row) return;
  const rows = taskRows(row.parentElement!);
  const idx = rows.indexOf(row);
  if (idx === -1) return;
  el.textContent = t('category.reorderAnnounce', {
    name: row.querySelector('.task-card__title')?.textContent?.trim() ?? '',
    position: idx + 1,
    total: rows.length,
  });
}

/** Lebende Gruppe mit dieser ID im aktuellen #task-list des Containers. */
function findTaskGroup(container: HTMLElement, key: string): HTMLElement | null {
  const listEl = container.querySelector<HTMLElement>('#task-list');
  if (!listEl) return null;
  return [...listEl.querySelectorAll<HTMLElement>('.task-group')]
    .find((group) => group.dataset.groupId === key) ?? null;
}

/** The IDs of a group in the order it shows. */
const shownOrder = (rowsEl: HTMLElement) => taskRows(rowsEl).map((row) => Number(row.dataset.swipeId));

/**
 * Ranks for the order just made, before the server answers (#3930): whatever redraws the list
 * meanwhile draws it from the state, and the next move would send the old order back. Dealt out as
 * the server does it (server/routes/tasks/reorder.ts); its answer replaces them.
 */
function rankAsShown(rowsEl: HTMLElement, saved: TaskOrderRun['saved']) {
  const byId = new Map(state.tasks.map((task) => [task.id, task]));
  const moved = shownOrder(rowsEl).flatMap((id) => byId.get(id) ?? []);
  const held = (list: Task[]) => list.flatMap((task) => task.sort_order ?? []);
  const ranks = [...new Set(held(moved))].sort((a, b) => a - b);
  let next = held(state.tasks).reduce((max, rank) => Math.max(max, rank), 0);
  while (ranks.length < moved.length) ranks.push(next += 1);
  moved.forEach((task, idx) => {
    if (!saved.has(task.id)) saved.set(task.id, task.sort_order ?? null);
    task.sort_order = ranks[idx];
  });
}

/** The state back to the ranks the server knows. */
function rankAsSaved(saved: TaskOrderRun['saved']) {
  for (const task of state.tasks) {
    const rank = saved.get(task.id);
    if (rank !== undefined) task.sort_order = rank;
  }
}

/** Liest die Reihenfolge JETZT aus dem DOM und schickt sie. @returns {Promise<boolean>} */
async function sendTaskOrder(run: TaskOrderRun, key: string): Promise<boolean> {
  const { groupEl, container } = run;
  const rowsEl = groupEl.querySelector<HTMLElement>('.row-carrier');
  if (!rowsEl) return true;
  const order = shownOrder(rowsEl);
  if (!order.length) return true;
  try {
    const res = await api.patch('/tasks/reorder', { order });
    // Nur den State nachziehen, nicht neu zeichnen: das DOM steht schon richtig,
    // und ein Neuzeichnen nahm dem Griff mitten in einer Tastaturbedienung den
    // Fokus.
    //
    // DIE RAENGE KOMMEN AUS DER ANTWORT, nicht aus der Position. Der Server
    // verteilt die Raenge der genannten Aufgaben neu und vergibt kein 1..n; ein
    // selbst gerechnetes `idx + 1` widerspricht ihm, sobald die Gruppe nur eine
    // Teilmenge zeigt (Suche, "heute faellig"): beide Filter wirken im Client und
    // zeichnen aus dem State neu - die Reihenfolge nach dem Loeschen des Filters
    // stimmte dann nicht mit dem Server ueberein, und der naechste Zug machte
    // sie dauerhaft.
    for (const { id, sort_order: rank } of res?.data ?? []) run.saved.set(id, rank);
    // A move made meanwhile is newer than this answer; its own follows.
    if (!run.again) rankAsSaved(run.saved);
    // Der Knopf zum Zuruecksetzen erscheint mit dem ERSTEN Zug, nicht erst beim
    // naechsten Neuzeichnen: ohne ihn wuesste man nach einem versehentlichen
    // Zug nicht, dass es einen Weg zurueck gibt. Auf der lebenden Gruppe suchen,
    // falls die Liste waehrend der Anfrage neu gezeichnet wurde - und nur, wenn sie
    // noch nach Kategorie steht: nach Faelligkeit traegt eine fremde Gruppe dieselbe ID.
    const liveGroup = canReorderTasks(state.groupMode) ? findTaskGroup(container, key) : null;
    const title = liveGroup?.querySelector('.list-group__title');
    if (title && !title.querySelector('[data-group-reset]')) {
      const label = liveGroup!.querySelector('.list-group__toggle span')?.textContent?.trim() ?? '';
      draw(title, taskResetButton(key, label), 'beforeend');
    }
    return true;
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    return false;
  }
}

/**
 * Sichert die Reihenfolge einer Gruppe. Ein Lauf je Gruppe zur Zeit: zwei Zuege
 * kurz hintereinander duerfen sich nicht ueberholen, sonst gewaenne der aeltere
 * Request. Weitere Zuege waehrend eines Laufs werden zu EINER Nachfolge
 * zusammengefasst - die liest die Gruppe, in der zuletzt gezogen wurde.
 */
function persistTaskOrder(groupEl: HTMLElement | null, container: HTMLElement, movedRow: HTMLElement) {
  const key = groupEl?.dataset.groupId;
  if (!groupEl || key === undefined) return;

  taskState.orderEpoch += 1;
  refreshTaskHandleLabels(groupEl.querySelector<HTMLElement>('.row-carrier'));
  announceTaskMove(container, movedRow);

  const running = taskState.orderRuns.get(key);
  if (running) {
    running.groupEl = groupEl;
    running.container = container;
    running.again = true;
    rankAsShown(movedRow.parentElement!, running.saved);
    return;
  }

  const run: TaskOrderRun = { again: false, groupEl, container, saved: new Map(), done: null };
  rankAsShown(movedRow.parentElement!, run.saved);
  taskState.orderRuns.set(key, run);
  run.done = (async () => {
    let ok = true;
    try {
      do {
        run.again = false;
        // Die Gruppe des juengsten Zugs, nicht die, die jetzt auf der Seite steht: die kann
        // inzwischen aus dem Bestand gezeichnet sein, der den Zug noch nicht kennt.
        ok = await sendTaskOrder(run, key);
      } while (run.again && ok);
    } finally {
      taskState.orderRuns.delete(key);
    }
    // Das DOM zeigt eine Reihenfolge, die der Server nicht kennt. Erst nach dem
    // eigenen Lauf: das Laden wartet auf Zuege, die noch gesichert werden.
    if (!ok) {
      rankAsSaved(run.saved);
      await loadTasks(run.container);
    }
  })();
}

/** Verschiebt eine Zeile um einen Platz (Tastaturpfad) und haelt den Fokus am Griff. */
export function moveTaskRow(row: HTMLElement, delta: number, container: HTMLElement) {
  const rowsEl = row.parentElement!;
  const rows = taskRows(rowsEl);
  const idx = rows.indexOf(row);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= rows.length) return;

  if (delta < 0) rowsEl.insertBefore(row, rows[target]);
  else rowsEl.insertBefore(row, rows[target].nextSibling);

  vibrate(15);
  row.querySelector<HTMLElement>('.list-row__drag')?.focus();
  persistTaskOrder(rowsEl.closest<HTMLElement>('.task-group'), container, row);
}

/**
 * Zurueck zur automatischen Reihenfolge: loescht die Raenge der Aufgaben, die
 * diese Gruppe gerade zeigt, und laedt neu. Die Gruppe sortiert sich danach
 * wieder nach Faelligkeit und Prioritaet. Der Fokus geht auf den Gruppenkopf,
 * weil der Knopf mit dem Neuzeichnen verschwindet.
 */
export async function resetTaskOrder(groupEl: HTMLElement | null, container: HTMLElement) {
  const rowsEl = groupEl?.querySelector<HTMLElement>('.row-carrier');
  const key = groupEl?.dataset.groupId;
  if (!rowsEl || key === undefined) return;
  const ids = taskRows(rowsEl).map((row) => Number(row.dataset.swipeId));
  if (!ids.length) return;
  const label = groupEl!.querySelector('.list-group__toggle span')?.textContent?.trim() ?? '';
  try {
    // Ein Zug derselben Gruppe, der noch gesichert wird, wuerde das Zuruecksetzen
    // ueberholen, und die Raenge waeren wieder da. Erst abwarten.
    await taskState.orderRuns.get(key)?.done;
    await api.post('/tasks/reorder/reset', { ids });
    await reloadAfterSave(() => loadTasks(container));
    const el = container.querySelector('#tasks-reorder-announce');
    if (el) el.textContent = t('tasks.resetOrderDone', { group: label });
    const toggles = [...container.querySelectorAll<HTMLElement>('[data-group-toggle]')];
    toggles.find((b) => b.dataset.groupToggle === key)?.focus();
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    await reloadIfTaskGone(err, container);
  }
}

/**
 * Je Kategorie-Gruppe eine eigene Instanz und kein `group`-Verbund: ein Zug in
 * eine andere Gruppe waere ein Kategoriewechsel, keine Umsortierung - dafuer
 * gibt es den Bearbeiten-Dialog.
 */
export function wireTaskReorder(container: HTMLElement) {
  destroyTaskSortables();
  const listEl = container.querySelector<HTMLElement>('#task-list');
  if (!listEl || !canReorderTasks(state.groupMode)) return;

  listEl.querySelectorAll<HTMLElement>('.task-group').forEach((groupEl) => {
    const rowsEl = groupEl.querySelector<HTMLElement>('.row-carrier');
    if (!rowsEl) return;
    refreshTaskHandleLabels(rowsEl);
    makeSortable(rowsEl, {
      handle: '.list-row__drag',
      draggable: '.swipe-row',
      onEnd: (evt: any) => persistTaskOrder(groupEl, container, evt?.item),
    } as SortableOptions).then((inst) => { if (inst) taskState.taskSortables.push(inst); })
      .catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });
  });

  // Einmal pro #task-list-Element: renderTaskList() tauscht nur dessen Inhalt
  // aus, ein Listener je Aufruf stapelte sich mit jedem Neuzeichnen.
  if (listEl.dataset.reorderWired) return;
  listEl.dataset.reorderWired = '1';
  listEl.addEventListener('click', (e) => {
    const reset = (e.target as HTMLElement).closest?.('[data-group-reset]');
    if (reset) resetTaskOrder(reset.closest<HTMLElement>('.task-group'), container);
  });
  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = (e.target as HTMLElement).closest?.('.list-row__drag');
    if (!handle) return;
    e.preventDefault();
    moveTaskRow(handle.closest<HTMLElement>('.swipe-row')!, e.key === 'ArrowUp' ? -1 : 1, container);
  });
}
