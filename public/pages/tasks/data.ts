/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { keepPlace } from '/utils/keep-place.ts';
import { taskHooks, taskState, state } from './state.ts';
import { reminderAccess } from './access.ts';
import { isDueByToday, activeCreatorFilter, persistAssignedToMe } from './filters-store.ts';
import type { Task } from './types.ts';

/**
 * Aufgaben nach der Toolbar-Suche gefiltert. Rein clientseitig über Titel und
 * Beschreibung — die Serverfilter (Status/Priorität/Person) laufen weiter über
 * loadTasks(). state.tasks bleibt ungefiltert, damit Zähler wie das
 * Überfällig-Badge die Gesamtlage melden und nicht die Suchtreffer.
 */
export function filteredTasks(): Task[] {
  const q = state.searchQuery.trim().toLowerCase();
  let base = state.dueToday
    ? state.tasks.filter((task) => isDueByToday(task))
    : state.tasks;
  // Routines (#1713) have their own tab. The other views leave them out, except
  // under "due today", where the overview's rows lead and counts them.
  if (state.viewMode === 'routines') {
    base = base.filter((task) => task.is_routine && task.status !== 'done' && !task.archived_at);
  } else if (!state.dueToday) {
    base = base.filter((task) => !task.is_routine);
  }
  const creator = activeCreatorFilter();
  if (creator) {
    base = base.filter((task) => task.created_by === creator);
  }
  if (!q) return base;
  return base.filter((task) =>
    (task.title       || '').toLowerCase().includes(q) ||
    (task.description || '').toLowerCase().includes(q) ||
    (task.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
  );
}

// --------------------------------------------------------
// API-Aktionen
// --------------------------------------------------------

/**
 * Query-String für /tasks aus dem aktuellen Filterzustand.
 *
 * Geteilt zwischen dem ersten Aufbau der Seite und jedem Nachladen: die Liste
 * stand zweimal da und ist beim Hinzukommen des Tag-Filters prompt
 * auseinandergelaufen.
 */
export function taskQuery(): string {
  const params = new URLSearchParams();
  // Kanban-Spalten SIND der Status: den Statusfilter dort nicht an den Server
  // senden, sonst blieben "In Bearbeitung"/"Erledigt" trotz vorhandener Aufgaben
  // leer (Audit A1-07/P3). In der Liste wirkt er normal; state bleibt erhalten,
  // sodass der Filter beim Zurückwechseln wieder greift.
  // append statt set: jeder Wert ist ein eigener Parameter. Bei den Tags, damit
  // ein Tag mit Komma im Namen am Server nicht in zwei zerfällt; bei den übrigen
  // Achsen, weil sie seit #671 mehrere Werte tragen (ODER-verknüpft).
  // The routines tab (#1713) shows every open routine; the status filter is the list's.
  // Done turns stay on the server: there is one more with every turn.
  if (state.viewMode === 'routines') {
    params.set('include_future', '1');
    params.append('status', 'open');
    params.append('status', 'in_progress');
  } else if (state.viewMode !== 'kanban') state.filters.status.forEach((v) => params.append('status', v));
  // Im Kanban ist die Ablage eine Spalte — sie muss also mitkommen, obwohl der
  // Server sie sonst ausblendet (#688).
  else params.set('archived', '1');
  state.filters.priority.forEach((v) => params.append('priority', v));
  state.filters.assigned_to.forEach((v) => params.append('assigned_to', v as string));
  // Der Server kannte die Achse schon (normalizeCategoryFilter, mehrere Werte
  // ODER-verknuepft); nur das Panel hatte sie nie angeboten (D#1017).
  state.filters.category.forEach((v) => params.append('category', v));
  state.filters.tags.forEach((tag) => params.append('tag', tag));
  state.filters.synced_list?.forEach((id) => params.append('synced_list', id));
  if (state.showFuture && state.viewMode !== 'routines') params.set('include_future', '1');
  return params.toString() ? `?${params}` : '';
}

export async function loadTasks(container: HTMLElement | null, renderOpts: { paneQuiet?: boolean } = {}) {
  // Ohne Container steht diese Seite gar nicht - die Aufgabe wurde von der
  // Uebersicht oder aus dem Kalender geoeffnet (#918), und dort frischt der
  // Aufrufer seine eigene Ansicht auf.
  if (!container) return;
  await fetchTasks();
  taskHooks.renderTaskList!(container, renderOpts);
}

/**
 * The list again because another device changed it (#2994): same filters, the
 * place kept. False: nothing was drawn, ask again. An answer out of the offline
 * cache is older than the change, and one that arrives while a new order is being
 * saved, or after one was, is older than that order: the next move would send the old one back.
 */
export async function refreshTaskList(container: HTMLElement, interrupted: () => boolean): Promise<boolean> {
  // Before the rows: the checks below then cover both requests.
  if (state.viewMode === 'routines') await loadRoutineAreas();
  const query = taskQuery();
  const { orderEpoch } = taskState;
  const { data, fromCache } = await api.getWithSource(`/tasks${query}`);
  if (fromCache || interrupted() || taskState.orderRuns.size
    || taskState.orderEpoch !== orderEpoch || query !== taskQuery()) return false;
  state.tasks = data.data ?? [];
  state.loadError = null;
  // The history loads its first 50 again on every redraw: one grown with "load
  // more" would shrink under the reader. It waits for their next step.
  if (state.viewMode === 'history' && state.history.entries.length > 50) return true;
  if (state.viewMode === 'history') {
    // "Load more" is under way: the first 50 would replace what it brings.
    if (state.history.loading) return false;
    // It asks for its own rows first. The place is taken when they are here, not before:
    // whoever scrolled or chose a field meanwhile stays there (#3937).
    const view = taskState.viewSwitchSeq;
    let placed: Promise<void> | null = null;
    const fresh = await taskHooks.renderTaskList!(container, { quietDraw: (draw) => {
      if (view === taskState.viewSwitchSeq && !interrupted()) placed = keepPlace(container, draw);
    } });
    await placed;
    return fresh === true && placed !== null;
  }
  await keepPlace(container, () => taskHooks.renderTaskList!(container));
  return true;
}

/** Wartet, bis keine Gruppe mehr ihre Reihenfolge sichert. */
export async function orderSaved() {
  while (taskState.orderRuns.size) await Promise.allSettled([...taskState.orderRuns.values()].map((run) => run.done));
}

/**
 * Nur der Bestand, ohne Neuzeichnen - fuer Wege, die dazwischen noch eine Bewegung spielen.
 *
 * Nie mit einer Reihenfolge von vor einem Zug (#3930): solange einer gesichert wird, wartet
 * die Abfrage, und beginnt einer waehrend ihr, fragt sie danach noch einmal. Die Antwort nur
 * wegzuwerfen liesse auch das liegen, weswegen geladen wurde: eine neue Aufgabe, einen Haken.
 */
export async function fetchTasks(): Promise<void> {
  for (;;) {
    if (taskState.orderRuns.size) await orderSaved();
    persistAssignedToMe();
    const { orderEpoch } = taskState;
    const data = await api.get(`/tasks${taskQuery()}`);
    if (taskState.orderEpoch !== orderEpoch) continue;
    state.tasks = data.data ?? [];
    return;
  }
}

/**
 * Vergebene Tags nachladen (#586). Nur nach dem Speichern nötig, nicht bei jedem
 * Filterwechsel - die Liste ändert sich ausschließlich durch Bearbeiten.
 * Scheitert der Aufruf, bleibt die alte Liste stehen: veraltete Vorschläge sind
 * harmloser als eine plötzlich verschwundene Filtergruppe.
 */
export async function refreshTags() {
  try {
    const { data, fromCache } = await api.getWithSource('/tasks/tags');
    state.allTags = data.data ?? [];
    // NUR die Tags: ueber Kategorien und Mitglieder sagt dieser Rundlauf
    // nichts, ihr Zustand bleibt, wie er war.
    state.metaStale.tags = fromCache === true;
  } catch {
    // Alte Liste behalten - aber sie ist ab jetzt nicht mehr nachweislich
    // frisch, und `getRecentFilters` darf nicht mehr dagegen beschneiden.
    state.metaStale.tags = true;
  }
}

/**
 * Household routine areas (#2400). Never throws: a failed load keeps the list
 * that is there; without one, routines group under "No area".
 */
export async function loadRoutineAreas() {
  try {
    const { data } = await api.getWithSource('/tasks/routine-areas');
    state.routineAreas = data?.data ?? [];
  } catch {
    // Keep what is there.
  }
}

/**
 * The reminder lists for the filter sheet (#3800). Never throws: without them the
 * page stands, only the filter group is missing.
 */
export async function loadSyncedLists() {
  try {
    const { data, fromCache } = await api.getWithSource('/tasks/synced-lists');
    state.syncedLists = data?.data ?? [];
    state.metaStale.syncedLists = fromCache === true;
  } catch {
    state.syncedLists = [];
    state.metaStale.syncedLists = true;
  }
}

/**
 * Drops the lists from the filter that the sheet cannot show - gone since the last visit,
 * or not loaded: they would narrow the page with no chip to take them back. True: dropped.
 */
export function dropHiddenListFilter(): boolean {
  const chosen = state.filters.synced_list ?? [];
  const shown = chosen.filter((id) => state.syncedLists.some((list) => String(list.id) === id));
  if (shown.length === chosen.length) return false;
  state.filters.synced_list = shown;
  return true;
}

export async function loadTaskForEdit(id: number | string) {
  const data = await api.get(`/tasks/${id}`);
  return data.data;
}

export async function loadReminderForTask(taskId: number | string) {
  // Ohne JEDEN Kalenderzugriff antwortet `/reminders` mit 403, und das catch
  // unten macht daraus dasselbe null - nur eine Anfrage spaeter. Der Dialog
  // zeigt den Abschnitt in diesem Fall ohnehin nicht (siehe
  // renderReminderSection), also wird hier gar nicht erst gefragt.
  // `reminderAccess` steht weiter unten und ist als Funktionsdeklaration
  // gehoistet.
  if (reminderAccess() === 'none') return null;
  try {
    const data = await api.get(`/reminders?entity_type=task&entity_id=${taskId}`);
    return data.data;
  } catch {
    return null;
  }
}
