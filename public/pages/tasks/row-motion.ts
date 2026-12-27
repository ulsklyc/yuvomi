/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { collapseOut, expandIn } from '/utils/collapse.ts';
import { taskState, taskHooks, state } from './state.ts';
import { taskSortNow, sortTasks, sortTasksManual, canReorderTasks } from './common.ts';
import { isGroupCollapsed, toggleGroup, groupBy } from './groups.ts';
import { filteredTasks, fetchTasks } from './data.ts';
import { mdRowIds, syncPaneAfterRender } from './pane-sync.ts';

/*
 * AUSTRITT BEIM ABHAKEN (Critique 2026-09-26, A3 P1-4).
 *
 * Vorher: die abgehakte Zeile verschwand ohne Uebergang, und weil jedes
 * Neuzeichnen stagger() rief, fuhr der ganze Rest von 8px unten neu ein. Jetzt
 * bleibt die Zeile einen Moment im Erledigt-Zustand stehen - man SIEHT, was man
 * getan hat -, dann klappt ihre Hoehe weg und die Nachbarn ruecken nach. Erst
 * danach zeichnet die Liste neu, und die ist dann schon so hoch wie das Bild.
 *
 * NUR WENN DIE ZEILE DIE ANSICHT WIRKLICH VERLAESST. Ob sie das tut, weiss erst
 * der neue Bestand (Statusfilter, Suche): die Frage geht an `filteredTasks()`
 * NACH dem Laden. Bleibt sie stehen - „Erledigt" im Filter, Liste ohne
 * Statusfilter -, wird nur neu gezeichnet. Ist sie die letzte ihrer Gruppe,
 * geht die ganze Gruppe mit, sonst stuende ein leerer Kopf bis zum Neuzeichnen.
 *
 * Der umgekehrte Weg („Rueckgaengig" im Toast) zieht eine zurueckgekehrte Zeile
 * auf, statt sie hineinspringen zu lassen.
 */
export const EXIT_HOLD_MS = 450;

function taskRowEl(container: HTMLElement, taskId: number | string) {
  return [...(container.querySelectorAll?.<HTMLElement>('#task-list .swipe-row') ?? [])]
    .find((row) => row.dataset.swipeId === String(taskId)) ?? null;
}

export async function reloadWithRowMotion(container: HTMLElement | null, taskId: number | string, { holdUntil = 0 }: { holdUntil?: number } = {}) {
  if (!container) return;
  const orderEpoch = taskState.orderEpoch;
  if (!(await fetchTasks())) return;
  const row = state.viewMode === 'list' ? taskRowEl(container, taskId) : null;
  const staysInView = filteredTasks().some((task) => String(task.id) === String(taskId));
  if (row && row.isConnected && !staysInView) {
    const wait = holdUntil - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    if (taskState.orderEpoch !== orderEpoch) return;
    const group = row.closest('.task-group');
    const lastInGroup = group && group.querySelectorAll('.swipe-row').length === 1;
    const target = lastInGroup ? group : row;
    previewGroupCounts(container);
    await collapseOut(target);
    if (taskState.orderEpoch !== orderEpoch) {
      target.remove();
      return;
    }
    if (patchRowRemoval(container, taskId)) return;
  }
  if (taskState.orderEpoch !== orderEpoch) return;
  taskHooks.renderTaskList!(container);
  if (!row && staysInView && state.viewMode === 'list') expandIn(taskRowEl(container, taskId));
}

/**
 * DER ZAEHLER WECHSELT MIT DER ZEILE (Critique R21, D3). Er zog erst nach dem
 * Austritt nach (patchRowRemoval) - gemessen ~900ms nach dem Haken, 400ms
 * nachdem die Zeile zu gehen begann. Der neue Bestand steht schon vor dem
 * Austritt fest (reloadWithRowMotion laedt vorher); die Zaehler nehmen ihn im
 * selben Frame an, in dem die Zeile ausblendet. Eine Gruppe, die mit ihrer
 * letzten Zeile geht, behaelt ihre Zahl, bis sie weg ist.
 */
function previewGroupCounts(container: HTMLElement) {
  const listEl = container?.querySelector?.<HTMLElement>('#task-list');
  if (!listEl || state.viewMode !== 'list') return;
  const counts = new Map(groupBy(filteredTasks(), state.groupMode).map((g) => [String(g.id), g.tasks.length]));
  for (const el of listEl.querySelectorAll<HTMLElement>(':scope > .task-group')) {
    const n = counts.get(el.dataset.groupId as string);
    const count = el.querySelector(':scope > .list-group__title > .list-group__count');
    if (n == null || !count || count.textContent === String(n)) continue;
    count.textContent = String(n);
  }
}

/**
 * EINE ZEILE GEHT, DIE LISTE BLEIBT (R20, Re-Critique 2026-10-17 a6 P2). Nach
 * dem Abhaken zeichnete die Liste alle Zeilen neu - bei 200 Aufgaben ein
 * Frame von 497 ms (4x CPU), plus die Toast-Messung auf frischem Layout.
 * Ist nach dem Neuladen alles andere unveraendert (dieselben Gruppen in
 * derselben Folge, in jeder Gruppe dieselben Zeilen in derselben Folge,
 * dieselben Ruecksetz-Knoepfe), faellt nur die Zeile - bzw. ihre letzte
 * Gruppe - aus dem Baum, und die Zaehler ziehen nach. Sonst (Sortierung
 * geaendert, Gruppe gewechselt, eine Serie bringt ihre naechste Instanz)
 * zeichnet die Liste wie bisher neu.
 * @returns {boolean} ob gepatcht wurde
 */
export function patchRowRemoval(container: HTMLElement, taskId: number | string) {
  const listEl = container?.querySelector?.<HTMLElement>('#task-list');
  const row = taskRowEl(container, taskId);
  if (!listEl || !row || state.viewMode !== 'list' || state.loadError) return false;
  const id = String(taskId);
  const rowGroup = row.closest('.task-group');
  const goneGroup = rowGroup && [...rowGroup.querySelectorAll('.swipe-row')].every((r) => r === row || r.contains(row) || row.contains(r));
  const domGroups = [...listEl.querySelectorAll<HTMLElement>(':scope > .task-group')].filter((g) => !(goneGroup && g === rowGroup));
  const groups = groupBy(filteredTasks(), state.groupMode);
  if (!groups.length || domGroups.length !== groups.length) return false;
  const now = taskSortNow();
  const compare = state.groupMode === 'category' ? sortTasksManual : sortTasks;
  const reorderable = canReorderTasks(state.groupMode);
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    const el = domGroups[i];
    if (el.dataset.groupId !== String(g.id)) return false;
    const expected = isGroupCollapsed(state.groupMode, g.id)
      ? []
      : [...g.tasks].sort((a, b) => compare(a, b, now)).map((task) => String(task.id));
    const shown = [...el.querySelectorAll<HTMLElement>('.swipe-row')].map((r) => r.dataset.swipeId).filter((x) => x !== id);
    if (shown.join(',') !== expected.join(',')) return false;
    const wantsReset = reorderable && g.tasks.some((task: any) => task.sort_order != null);
    if (Boolean(el.querySelector('[data-group-reset]')) !== wantsReset) return false;
  }
  const orderBefore = mdRowIds(listEl);
  (goneGroup ? rowGroup! : row).remove();
  domGroups.forEach((el, i) => {
    const count = el.querySelector(':scope > .list-group__title > .list-group__count');
    if (count) count.textContent = String(groups[i].tasks.length);
  });
  syncPaneAfterRender(listEl, orderBefore);
  taskHooks.updateBulkActionsBar!(container);
  return true;
}

/**
 * DIE NEUE AUFGABE KOMMT AN (Critique R17). Nach dem Anlegen zeichnete die
 * Liste hart neu: die Zeile stand irgendwo zwischen den anderen - bei einer
 * langen Liste unter dem Falz, in einer zugeklappten Gruppe gar nicht - und
 * rechts blieb die vorher gewaehlte Aufgabe stehen. Man sah einen Toast und
 * suchte. Jetzt: die Gruppe der neuen Aufgabe geht auf, ihre Zeile zieht mit
 * der Listenbewegung ein (`expandIn`, wie nach einem Statuswechsel), rollt ins
 * Bild und ist in der Spaltenform ausgewaehlt - die Detailspalte zeigt, was
 * man gerade angelegt hat.
 *
 * Nichts davon, wenn die Aufgabe die Ansicht nicht erreicht (ein Filter
 * schliesst sie aus, das Brett statt der Liste, eine fremde Seite ohne
 * Container): dann bleibt es beim Toast.
 *
 * @returns {boolean} ob die Zeile in der Liste steht
 */
export function revealCreatedTask(container: HTMLElement | null, taskId: number | string | null) {
  if (!container || taskId == null || state.viewMode !== 'list') return false;
  const task = filteredTasks().find((entry) => String(entry.id) === String(taskId));
  if (!task) return false;
  let row = taskRowEl(container, taskId);
  if (!row) {
    // Die Gruppe ist eingeklappt: die Aufgabe, die man eben angelegt hat, ist
    // ein Grund, sie zu oeffnen (und der Zustand bleibt, wie beim Tipp auf den Kopf).
    const group = groupBy([task], state.groupMode)[0];
    if (!group || !isGroupCollapsed(state.groupMode, group.id)) return false;
    toggleGroup(state.groupMode, group.id);
    taskHooks.renderTaskList!(container);
    row = taskRowEl(container, taskId);
    if (!row) return false;
  }
  // ERST ins Bild, dann einziehen: die Zeile hat jetzt ihre volle Hoehe. Nach
  // dem Start von expandIn ist sie 0px hoch, und `nearest` holte nur ihre
  // Oberkante an den Rand - der Rest zoege unter dem Falz auf.
  row.scrollIntoView?.({ block: 'nearest' });
  expandIn(row);
  // Wie ein Klick auf die Zeile: ein Eintrag in der History, Zurueck fuehrt
  // zur vorher gewaehlten Aufgabe.
  if (taskState.taskMd?.isSplit()) taskState.taskMd.select(String(taskId), { history: 'push' });
  return true;
}
