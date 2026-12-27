/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { t, getLocale } from '/i18n.js';
import { todayKey, parseLocalDateKey } from '/shared/date.ts';
import { FALLBACK_CATEGORY } from '/utils/task-fields.ts';
import { state, COLLAPSED_GROUPS_KEY, COLLAPSED_KANBAN_KEY } from './state.ts';
import { catLabel, catSortIndex } from './common.ts';
import type { Task, TaskCategory } from './types.ts';

/**
 * Gruppiert die Aufgaben und gibt je Gruppe `{ id, label, tasks }`.
 *
 * Die `id` ist bewusst NICHT das angezeigte Label: eingeklappte Gruppen werden
 * gespeichert (#812), und ein uebersetzter Name als Schluessel haette den
 * Zustand bei jedem Sprachwechsel verloren - „Heute" und „Today" waeren zwei
 * verschiedene Gruppen. Die Kategorie bringt ihren stabilen Schluessel schon
 * mit, die Faelligkeits-Gruppen bekommen hier feste Namen.
 */
/** Eine Gruppe der Aufgabenliste: stabiler Schluessel, Label und ihre Aufgaben. */
export interface TaskGroup {
  id: string;
  label: string;
  tasks: Task[];
}

/** Schluessel einer Gruppe im Speicher: Modus und Id zusammen. */
export function groupKey(mode: string, id: string | number) {
  return `${mode}:${id}`;
}

export function isGroupCollapsed(mode: string, id: string | number) {
  return state.collapsedGroups.has(groupKey(mode, id));
}

/**
 * Klappt eine Gruppe um und merkt sich das (#812).
 *
 * Gespeichert wird nur, was EINGEKLAPPT ist: eine neue Gruppe - eine frisch
 * angelegte Kategorie, „Ueberfaellig" beim ersten ueberfaelligen Eintrag -
 * erscheint damit offen. Die Umkehrung haette sie versteckt, obwohl niemand sie
 * je zugeklappt hat.
 */
export function toggleGroup(mode: string, id: string | number) {
  const key = groupKey(mode, id);
  if (state.collapsedGroups.has(key)) state.collapsedGroups.delete(key);
  else state.collapsedGroups.add(key);
  try {
    localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...state.collapsedGroups]));
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

export function loadCollapsedGroups() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) ?? '[]');
    state.collapsedGroups = new Set(Array.isArray(raw) ? raw.filter((k) => typeof k === 'string') : []);
  } catch {
    state.collapsedGroups = new Set();
  }
}

/**
 * Dasselbe fuer die Spalten des Bretts (#1250).
 *
 * WARUM DAS BRETT DAS BRAUCHT, und zwar mehr als die Liste: "Erledigt" und
 * "Abgelegt" wachsen monoton. Die Liste laedt nur Offenes, das Brett haengt
 * seinen Statusfilter bewusst NICHT an die Abfrage (siehe `taskQuery`) und
 * holt zusaetzlich das ganze Archiv - es zeigt also jede Aufgabe, die der
 * Haushalt je hatte, und nichts altert aus. Ein Fenster auf der Serverseite
 * scheidet aus (docs/SCOPE.md: "lists are not paginated"), also klappt man zu.
 *
 * Gespeichert wird wie bei den Gruppen nur das EINGEKLAPPTE - eine Spalte, die
 * jemand nie zugeklappt hat, steht offen da.
 */
export function isKanbanColCollapsed(status: string) {
  return state.collapsedKanbanCols.has(status);
}

export function toggleKanbanCol(status: string) {
  if (state.collapsedKanbanCols.has(status)) state.collapsedKanbanCols.delete(status);
  else state.collapsedKanbanCols.add(status);
  try {
    localStorage.setItem(COLLAPSED_KANBAN_KEY, JSON.stringify([...state.collapsedKanbanCols]));
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

export function loadCollapsedKanbanCols() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KANBAN_KEY) ?? '[]');
    state.collapsedKanbanCols = new Set(Array.isArray(raw) ? raw.filter((k) => typeof k === 'string') : []);
  } catch {
    state.collapsedKanbanCols = new Set();
  }
}

export function groupBy(tasks: Task[], mode: string, categories: TaskCategory[] = state.categories): TaskGroup[] {
  const groups: Record<string, Task[]> = {};

  if (mode === 'category') {
    for (const t of tasks) {
      const key = t.category || FALLBACK_CATEGORY;
      (groups[key] = groups[key] || []).push(t);
    }
    return Object.entries(groups)
      // Unbekannte Keys landen alle auf demselben Index - erst dahinter darf
      // das Alphabet entscheiden, und dann über das Label in der aktiven
      // Sprache statt über den Schlüssel.
      .sort(([a], [b]) => catSortIndex(a, categories) - catSortIndex(b, categories)
        || catLabel(a, categories).localeCompare(catLabel(b, categories), getLocale()))
      .map(([key, list]) => ({ id: key, label: catLabel(key, categories), tasks: list }));
  }

  // mode === 'due'
  const groupOverdue  = t('tasks.groupOverdue');
  const groupToday    = t('tasks.groupToday');
  const groupThisWeek = t('tasks.groupThisWeek');
  const groupNextWeek = t('tasks.groupNextWeek');
  const groupLater    = t('tasks.groupLater');
  const groupNoDate   = t('tasks.groupNoDate');

  for (const task of tasks) {
    let key: string;
    if (!task.due_date)                  key = groupNoDate;
    else {
      // Beide Seiten als KALENDERTAG rechnen, nicht als Instant.
      //
      // `new Date('2026-08-24')` ist UTC-Mitternacht, `setHours(0,0,0,0)` die
      // lokale - die Differenz trug damit den Zonen-Offset mit. Ab +12 Stunden
      // rundete sie auf einen ganzen Tag auf, und eine heute faellige Aufgabe
      // stand in Neuseeland unter „Diese Woche" statt unter „Heute" (in
      // Kiritimati ebenso). Der Kalendertag kommt jetzt aus `todayKey()` und
      // folgt damit derselben Zone wie der Rest der App (#829).
      const diff = Math.round(
        ((parseLocalDateKey(task.due_date) as any) - (parseLocalDateKey(todayKey()) as any)) / 86400000,
      );
      // A routine is never overdue (#1713): a waiting one stands under today.
      if (diff < 0)       key = task.is_routine ? groupToday : groupOverdue;
      else if (diff === 0) key = groupToday;
      else if (diff <= 3)  key = groupThisWeek;
      else if (diff <= 7)  key = groupNextWeek;
      else                 key = groupLater;
    }
    (groups[key] = groups[key] || []).push(task);
  }

  const order = [
    ['overdue',  groupOverdue],
    ['today',    groupToday],
    ['thisWeek', groupThisWeek],
    ['nextWeek', groupNextWeek],
    ['later',    groupLater],
    ['noDate',   groupNoDate],
  ];
  return order
    .filter(([, label]) => groups[label])
    .map(([id, label]) => ({ id, label, tasks: groups[label] }));
}
