/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { canReorderTasks as mayReorderHousehold } from '/permissions.ts';
import { zonedDateKey, zonedTimeKey } from '/shared/timezone.ts';
import { PRIO_ORDER, catLabel as catLabelOf, catSortIndex as catSortIndexOf } from '/utils/task-fields.ts';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import { taskHooks, state } from './state.ts';
import { readOnly, actingAsDisplay } from './access.ts';
import type { Task, TaskCategory } from './types.ts';

/**
 * "GIBT ES NICHT MEHR" (#1909): ein anderes Haushaltsmitglied hat die Aufgabe
 * geloescht oder privat gestellt. Die 404 heisst fuer diese Person in beiden
 * Faellen: weg. Der Toast sagt das in der Sprache der App, und die Liste kommt
 * frisch, damit die Zeile nicht stehen bleibt - nur bei genau diesem Grund,
 * nie bei einer blanken 404. Gibt true zurueck, wenn nachgeladen wurde.
 */
export async function reloadIfTaskGone(err: unknown, container: HTMLElement | null) {
  if (!isAlreadyDeleted(err, 'tasks_task_not_found') || !container) return false;
  await taskHooks.loadTasks!(container).catch(() => {});
  return true;
}

export function catLabel(key: string, categories: TaskCategory[] = state.categories) {
  return catLabelOf(key, categories);
}

export function catSortIndex(key: string, categories: TaskCategory[] = state.categories) {
  return catSortIndexOf(key, categories);
}

/* Effektive Faelligkeit als Wanduhr-Stempel des Haushalts ('YYYY-MM-DDTHH:MM'),
 * ohne due_time das Tagesende ('T23:59:59').
 *
 * `due_date`/`due_time` sind zonenlose Wanduhrzeit - dieselbe Regel wie in
 * `formatDueDate` (utils/task-fields.ts). Hier stand ein Umweg ueber
 * `new Date(`${due_date}T${due_time}`)`, und der las die Ziffern in der Zone des
 * GERAETS: in dessen Zeitumstellungs-Luecke rueckte eine Uhrzeit um eine Stunde
 * vor und ueberholte eine spaetere Aufgabe desselben Tages, und "jetzt" war die
 * Uhr des Geraets statt die des Haushalts. Als Stempel derselben Zone sind beide
 * Seiten als Text vergleichbar. */
function effectiveDue(task: Task): string | null {
  if (!task.due_date) return null;
  const day = String(task.due_date).slice(0, 10);
  // Ohne Uhrzeit das Tagesende 23:59:59: als Text hinter einem ausdruecklichen
  // 23:59, sonst fiele der Vergleich bei Gleichstand auf die Prioritaet.
  const time = task.due_time ? String(task.due_time).slice(0, 5) : '23:59:59';
  return `${day}T${time}`;
}

/** Jetzt als Wanduhr-Stempel des Haushalts - einmal je Sortierlauf, nicht je Vergleich. */
export function taskSortNow(now: Date = new Date()) {
  return `${zonedDateKey(now)}T${zonedTimeKey(now)}`;
}

// Einheitliche Sortierung: überfällig zuerst → Datum/Zeit ASC → Prio als Tiebreaker
export function sortTasks(a: Task, b: Task, nowStamp: string): number {
  const aDue = effectiveDue(a);
  const bDue = effectiveDue(b);
  // A routine is never overdue (#1713).
  const aOver = aDue && aDue < nowStamp && !a.is_routine ? 1 : 0;
  const bOver = bDue && bDue < nowStamp && !b.is_routine ? 1 : 0;
  if (bOver !== aOver) return bOver - aOver;
  if (!aDue && !bDue) return ((PRIO_ORDER as Record<string, number>)[a.priority as string] ?? 4) - ((PRIO_ORDER as Record<string, number>)[b.priority as string] ?? 4);
  if (!aDue) return 1;
  if (!bDue) return -1;
  if (aDue !== bDue) return aDue < bDue ? -1 : 1;
  return ((PRIO_ORDER as Record<string, number>)[a.priority as string] ?? 4) - ((PRIO_ORDER as Record<string, number>)[b.priority as string] ?? 4);
}

/**
 * Reihenfolge innerhalb einer Kategorie: von Hand eingeordnete Aufgaben
 * (sort_order gesetzt) zuerst nach ihrem Rang, danach der Rest in der
 * bisherigen Ordnung. Eine neue Aufgabe steht damit am Ende ihrer Kategorie,
 * statt sich vor eine bestehende Handordnung zu schieben.
 */
export function sortTasksManual(a: Task, b: Task, now: string) {
  const aRank = a.sort_order ?? null;
  const bRank = b.sort_order ?? null;
  if (aRank !== null && bRank !== null && aRank !== bRank) return aRank - bRank;
  if ((aRank === null) !== (bRank === null)) return aRank === null ? 1 : -1;
  return sortTasks(a, b, now);
}

/**
 * Ob die Liste Griffe zum Umsortieren zeigt. Nur beim Gruppieren nach
 * Kategorie: dort steht der Rang je Kategorie, und nur dort sagt die Position
 * in der Gruppe etwas aus. Nicht im Auswahlmodus (die Zeile ist dann
 * Auswahlflaeche), nicht bei `tasks: read` und nicht am Wandtablett.
 */
export function canReorderTasks(groupMode: string) {
  // Die Handordnung gehoert dem Haushalt (R23, D15): ohne
  // `tasks_reorder_family` liest man sie, Griffe und "Zuruecksetzen" fehlen.
  return groupMode === 'category' && state.viewMode === 'list'
    && !state.bulkSelectMode && !readOnly() && !actingAsDisplay() && mayReorderHousehold();
}

/** Nimmt die Ansicht die volle Content-Spalte ein? */
export function isKanbanMode() {
  return state.viewMode === 'kanban';
}
