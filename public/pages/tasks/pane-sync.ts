/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { taskState, state } from './state.ts';
import { isKanbanMode } from './common.ts';
import { filteredTasks } from './data.ts';

export const TASK_DETAIL_PARAM = 'open';

/** Alle Zeilen-IDs in Dokumentreihenfolge (auch verborgene). */
export function mdRowIds(listEl: HTMLElement): string[] {
  return [...listEl.querySelectorAll<HTMLElement>('[data-md-id]')].map((row) => row.dataset.mdId!);
}

/** Die IDs der Zeilen, die gerade zu sehen sind. */
export function visibleMdIds(listEl: HTMLElement): Set<string> {
  return new Set([...listEl.querySelectorAll<HTMLElement>('[data-md-id]')]
    .filter((row) => !row.hidden && row.getClientRects().length > 0)
    .map((row) => row.dataset.mdId!));
}

/**
 * Die Nachbarin einer Zeile, die gegangen ist: zuerst die naechste darunter,
 * dann die darueber - wie Mail nach dem Loeschen einer Nachricht. `null`, wenn
 * keine mehr steht (dann Leerzustand).
 */
export function neighborMdId(order: string[], goneId: string | number, visible: Set<string>): string | null {
  const index = order.indexOf(String(goneId));
  if (index < 0) return null;
  for (let i = index + 1; i < order.length; i += 1) if (visible.has(order[i])) return order[i];
  for (let i = index - 1; i >= 0; i -= 1) if (visible.has(order[i])) return order[i];
  return null;
}

/** Fingerabdruck einer Aufgabe aus der Liste - aendert er sich, ist das Detail alt. */
export function taskSig(id: string | number): string | null {
  const task = state.tasks.find((x) => String(x.id) === String(id));
  return task ? JSON.stringify(task) : null;
}

/**
 * Nach jedem Neuzeichnen der Liste: Auswahl halten, nachziehen oder weiterruecken.
 *
 * - Die Zeile steht noch: Auswahl bleibt (Abhaken, Filter, Suche). Hat sich
 *   die Aufgabe geaendert (Status aus der Liste, gespeichertes Formular),
 *   malt das Detail neu - ausser die Aenderung kam aus dem Detail selbst.
 * - Die Aufgabe ist noch da, nur nicht gezeichnet (Gruppe eingeklappt): die
 *   Auswahl bleibt stehen, bis die Zeile zurueckkommt.
 * - Sie hat die Ansicht verlassen (abgehakt unter „Offen", abgelegt,
 *   geloescht, weggefiltert): die Auswahl rueckt auf die Nachbarin, sonst
 *   Leerzustand. Die Adresse wird ersetzt, nicht gestapelt - das Weiterruecken
 *   ist keine Navigation, die ein Zurueck verdiente.
 */
export function syncPaneAfterRender(listEl: HTMLElement, orderBefore: string[], { quiet = false }: { quiet?: boolean } = {}) {
  if (!taskState.taskMd) return;
  const selected = taskState.taskMd.selectedId();
  if (selected == null) { taskState.taskMd.refresh(); return; }
  const row = listEl.querySelector(`[data-md-id="${CSS.escape(selected)}"]`);
  if (row) {
    const sig = taskSig(selected);
    const repaint = taskState.paneRepaintDue || (!quiet && taskState.paneTaskSig != null && sig !== taskState.paneTaskSig);
    taskState.paneRepaintDue = false;
    taskState.paneTaskSig = sig;
    taskState.taskMd.refresh({ repaint });
    return;
  }
  if (filteredTasks().some((task) => String(task.id) === selected)) return;
  moveSelectionOn(listEl, orderBefore, selected);
}

/**
 * Dasselbe fuer den Verlauf (#1550) - nach jedem Neuzeichnen seiner Eintraege.
 *
 * Der Verlauf hat keinen eigenen Bestand an Aufgaben, an dem sich ein
 * Fingerabdruck messen liesse (`taskSig` liest `state.tasks`, und dort steht
 * eine erledigte Aufgabe unter dem Statusfilter gar nicht). Die Frage ist
 * deshalb, WARUM neu gezeichnet wurde:
 *
 * - Nach einem Schreibvorgang (`afterWrite`, renderTaskList): die Zeile steht
 *   noch, dann malt das Detail neu - ausser die Aenderung kam aus ihm selbst
 *   (`quiet`). Ist sie weg (Haken zurueckgenommen, geloescht), rueckt die
 *   Auswahl auf die Nachbarin wie in der Liste.
 * - Sonst (Person gewechselt, Erneut versuchen, „Mehr anzeigen"): ein neuer
 *   Zusammenhang oder nur mehr Zeilen. Das entscheidet der Baustein selbst
 *   (refresh): bleibt die Zeile, bleibt die Auswahl; fiel eine gezeigte weg,
 *   steht die erste rechts.
 */
export function syncHistoryPane(listEl: HTMLElement, orderBefore: string[], { afterWrite = false, quiet = false }: { afterWrite?: boolean; quiet?: boolean } = {}) {
  if (!taskState.taskMd) return;
  const selected = taskState.taskMd.selectedId();
  if (selected == null) { taskState.taskMd.refresh(); return; }
  if (listEl.querySelector(`[data-md-id="${CSS.escape(selected)}"]`)) {
    const repaint = taskState.paneRepaintDue || (afterWrite && !quiet);
    taskState.paneRepaintDue = false;
    taskState.taskMd.refresh({ repaint });
    return;
  }
  if (afterWrite) moveSelectionOn(listEl, orderBefore, selected);
  else taskState.taskMd.refresh();
}

/** Die ausgewaehlte Zeile ist weg: auf die Nachbarin oder in den Leerzustand. */
export function moveSelectionOn(listEl: HTMLElement, order: string[], goneId: string | number) {
  taskState.paneRepaintDue = false;
  const next = taskState.taskMd!.isSplit() ? neighborMdId(order, goneId, visibleMdIds(listEl)) : null;
  // Stand der Fokus auf der gegangenen Zeile, faellt er mit ihr auf <body>.
  // Dann geht er mit der Auswahl - Tastaturbedienung verliert sonst ihren Ort.
  const focusLost = !document.activeElement || document.activeElement === document.body;
  if (next) taskState.taskMd!.select(next, { history: 'replace', focus: focusLost ? 'row' : false });
  else taskState.taskMd!.clear({ history: 'replace' });
}

/**
 * Die Hoehenkette der Spaltenform. Beide Spalten scrollen fuer sich - dafuer
 * braucht `.split-view` eine feste Hoehe, und die bekommt sie nur, wenn die
 * Seite die Hauptspalte fuellt statt mit ihrem Inhalt zu wachsen. Eine
 * Container-Abfrage kann ihren eigenen Container nicht gestalten, also setzt
 * diese Funktion die Klasse - gefragt wird dabei das CSS (steht die
 * Detailspalte?), nicht eine zweite Schwelle.
 */
export function syncSplitHeight(container: HTMLElement) {
  const page = container.querySelector('.tasks-page');
  const detail = page?.querySelector('.split-view__detail');
  if (!page || !detail) return;
  // Unter 65rem Fensterbreite gibt es die Spalte sicher nicht (die Seite ist
  // nie breiter als das Fenster) - ohne die Abfrage loeste getComputedStyle
  // die Container-Abfrage auf und erzwang mobil zweimal je Wechsel ein Layout
  // (4x CPU: 13 ms, Critique R22-F F2.1).
  const wide = typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 65rem)').matches;
  // DAS BRETT BLEIBT IN DER KETTE (R24 S13, Critique G2-Aufgaben-P2-1). Ohne
  // `app-page--list-detail` hat das Brett keine Detailspalte, die man fragen
  // koennte; es gab die Kette deshalb ab, das Scrollen wanderte von der Liste
  // an `.app-content`, und Liste -> Kanban meldete bei 1440 einen Shift von
  // 0,0538 an `#task-list` (Chrome rechnete die alte Lage im Raum des alten
  // Scrollports). Jetzt fragt das Brett dieselbe Schwelle wie die Spalte -
  // 65rem Modulflaeche, `--layout-split-threshold` - an der Seitenbreite:
  // traegt die Flaeche Liste + Detail, scrollt im Brett die Liste selbst, nur
  // breiter, und der Wechsel ist ein Schnitt ohne Shift (D13).
  const split = wide && (isKanbanMode()
    ? page.clientWidth >= 65 * parseFloat(getComputedStyle(document.documentElement).fontSize)
    : getComputedStyle(detail).display !== 'none');
  page.classList.toggle('tasks-page--split', split);
  // In der Spaltenform scrollt die Liste selbst, nicht mehr `.app-content` -
  // sie traegt dann die Rolle, damit der Nachlauf der Shell-Flaechen (FAB,
  // Banner, Pille) an IHREM Ende reitet (layout.css, „Der Nachlauf gehoert an
  // das, was wirklich scrollt"). Darunter faellt die Rolle weg, und die Seite
  // scrollt wie bisher als Ganzes.
  page.querySelector('#task-list')?.classList.toggle('page-scrollport', split);
}
