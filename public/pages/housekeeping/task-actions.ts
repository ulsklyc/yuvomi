/**
 * Creating, completing, undoing and deleting a task.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { vibrate, acknowledgeCheck } from '/utils/tactile.ts';
import { scheduleUndoableDelete, offerUndo } from '/utils/undo-delete.ts';
import { collapseRow } from '/utils/list-motion.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { state, housekeepingHooks, housekeepingState } from './state.ts';
import { TASK_ROW } from './common.ts';
import { readOnly } from './access.ts';
import { loadData, reportWriteError, deleteUnlessGone } from './data.ts';
import type { HousekeepingTask } from './types.ts';

/**
 * Legt eine Aufgabe an. Gibt zurueck, ob es geklappt hat - der Anlegedialog
 * schliesst nur dann; scheitert es, bleibt er mit der Eingabe stehen.
 */
export async function createTask(payload: Record<string, unknown>, content: HTMLElement | null | undefined) {
  if (readOnly()) return false;
  try {
    await api.post('/housekeeping/decay-tasks', payload);
    showToast(t('housekeeping.taskCreatedToast'), 'success');
    await reloadAfterSave(() => loadData());
    if (content?.isConnected && state.tab === 'tasks') housekeepingHooks.renderTasks(content);
    return true;
  } catch (err) {
    await reportWriteError(err);
    return false;
  }
}

/**
 * Erledigen mit Rueckweg: der Toast traegt „Rueckgaengig", und das stellt den
 * Zeitpunkt der VORHERIGEN Erledigung wieder her (`last_completed` zurueck auf
 * den alten Wert, bei einer nie erledigten Aufgabe auf leer). Der Server nimmt
 * beide gespeicherten Formen unveraendert an (Instant mit `Z` bleibt Instant,
 * zonenlose Wanduhrzeit bleibt Wanduhrzeit, api/formats.ts `to: 'instant'`).
 */
export async function completeTask(task: HousekeepingTask, content: HTMLElement | null | undefined, button: HTMLElement | null = null) {
  if (readOnly()) return;
  if (button?.getAttribute('aria-busy') === 'true') return;
  const previous = task.last_completed ?? null;
  // DIESELBE RUECKMELDUNG WIE DAS ABHAKEN EINER AUFGABE (Critique 2026-09-26,
  // A3 P1-4): Haptik und Quittung im Moment des Tipps, nicht erst nach dem
  // Roundtrip - vorher quittierte nur der Toast, ohne Bewegung und ohne
  // Haptik. Der Ring fuellt sich fuer diesen Moment (`--done`); das
  // Neuzeichnen danach setzt ihn zurueck, denn der Kreis ist kein Zustand
  // (taskRowHtml()). Wie in tasks.js laeuft die Quittung NEBEN dem Roundtrip,
  // und erst danach wird neu gezeichnet - sonst ersetzte das Neuzeichnen den
  // Knopf, bevor sie einen Frame bekam (acknowledgeCheck()).
  vibrate(15);
  button?.classList.add('housekeeping-task__check--done');
  button?.setAttribute('aria-busy', 'true');
  const settled = acknowledgeCheck(button, { checked: true });
  // Die Quittung steht mit dem Tipp und nennt die Arbeit (Critique R24,
  // G0-Shell-P1-2 und G2-Quer-P2-2): vorher "Aufgabe erledigt." nach dem
  // Roundtrip. "Rueckgaengig" wartet auf das Erledigen (offerUndo `pending`).
  const pending = api.post(`/housekeeping/decay-tasks/${task.id}/complete`, {});
  offerUndo({
    message: t('housekeeping.taskDoneNamed', { name: task.name }),
    pending,
    undo: () => undoCompleteTask(task.id, previous, content),
  });
  try {
    await pending;
    await settled;
    await reloadAfterSave(() => loadData());
    if (content?.isConnected && state.tab === 'tasks') housekeepingHooks.renderTasks(content);
  } catch (err) {
    button?.classList.remove('housekeeping-task__check--done');
    button?.removeAttribute('aria-busy');
    await reportWriteError(err);
  }
}

async function undoCompleteTask(taskId: number, previous: string | null, content: HTMLElement | null | undefined) {
  if (readOnly()) return;
  try {
    await api.patch(`/housekeeping/decay-tasks/${taskId}`, { last_completed: previous });
    showToast(t('housekeeping.taskUndoneToast'), 'success');
    await reloadAfterSave(() => loadData());
    if (content?.isConnected && state.tab === 'tasks') housekeepingHooks.renderTasks(content);
  } catch (err) {
    await reportWriteError(err);
  }
}

/**
 * Loeschen mit Rueckweg statt Rueckfrage (DESIGN.md, „Eine Geste, die loescht,
 * hat einen Rueckweg"): die Tat laesst sich in einem Satz zuruecknehmen, also
 * traegt sie der Undo-Toast. Die Rueckfrage davor begruendete sich damit, dass
 * mit der Aufgabe der Zeitpunkt der letzten Erledigung verloren geht - genau
 * den haelt `scheduleUndoableDelete` jetzt fest: der Server loescht erst nach
 * dem Fenster, „Rueckgaengig" stellt die Zeile samt Verlauf wieder her.
 */
/**
 * Fokus nach dem Loeschen aus dem Bearbeiten-Dialog: die Zeile, die an die
 * Stelle der geloeschten gerueckt ist (die letzte, wenn es die letzte war) -
 * und die Zeile selbst, wenn "Rueckgaengig" sie zurueckgeholt hat.
 *
 * `refocusAfterRender()` allein kennt keinen Nachbarn: es sucht DENSELBEN
 * Knopf wieder, findet ihn nach dem Loeschen nicht und setzt die Seitenwurzel.
 * Es bleibt der Rueckfall fuer die leere Liste.
 *
 * Hat der Nutzer inzwischen selbst etwas fokussiert, gilt seine Wahl. Frei ist
 * der Fokus auf <body> (die Zeile ist weg), auf der Seitenwurzel (der
 * Rueckfall der Modal-Schicht) und IM NOCH SCHLIESSENDEN DIALOG: der geht erst
 * mit dem Ende seiner Ausgangsanimation aus dem Dokument, das Neuzeichnen kann
 * ihn ueberholen. `_doClose()` laesst einen Fokus ausserhalb des Dialogs dann
 * stehen, statt ihn auf den verschwundenen Ausloeser zurueckzusetzen.
 */
export function focusTaskRowAfterDelete(content: HTMLElement | null | undefined, taskId: number, index: number) {
  const active = document.activeElement;
  const free = !active || active === document.body || active.id === 'main-content'
    || Boolean(active.closest?.('.modal-overlay--closing'));
  if (!free) return;
  const edits = [...(content?.querySelectorAll?.<HTMLElement>('[data-edit-task]') ?? [])];
  const target = edits.find((el) => el.dataset.editTask === String(taskId))
    ?? edits[Math.min(index, edits.length - 1)];
  if (target) target.focus();
  else refocusAfterRender();
}

/**
 * `afterRepaint` laeuft nach JEDEM Neuzeichnen, das dieses Loeschen ausloest
 * (Liste ohne die Zeile; Liste mit ihr, wenn der Toast sie zurueckholt). Die
 * Liste steht erst neu, wenn die Zeile ausgeklappt ist - wer dem Fokus danach
 * ein Ziel geben will, kann das nicht im selben Atemzug wie den Aufruf tun.
 */
export function deleteTask(task: HousekeepingTask, content: HTMLElement | null | undefined, afterRepaint: (() => void) | null = null) {
  if (readOnly()) return;
  const repaint = () => {
    if (!(content?.isConnected && state.tab === 'tasks')) return;
    housekeepingHooks.renderTasks(content);
    afterRepaint?.();
  };
  housekeepingState.pendingTaskDeletes.add(String(task.id));
  const index = state.tasks.findIndex((it) => String(it.id) === String(task.id));
  state.tasks = state.tasks.filter((it) => String(it.id) !== String(task.id));
  // Die Zeile klappt aus, die Nachbarn ruecken nach - erst dann steht die
  // Liste ohne sie neu. Der Zustand ist schon geaendert: ein Neuzeichnen, das
  // dazwischenkommt, zeigt dasselbe Ergebnis nur ohne die Bewegung.
  const row = [...(content?.querySelectorAll?.<HTMLElement>(TASK_ROW) ?? [])]
    .find((el) => el.dataset?.swipeId === String(task.id)) ?? null;
  collapseRow(row).then(repaint);
  scheduleUndoableDelete({
    message: t('housekeeping.taskDeletedToast'),
    commit: async ({ keepalive }: { keepalive: boolean }) => {
      try {
        await deleteUnlessGone(`/housekeeping/decay-tasks/${task.id}`, 'housekeeping_task_not_found', { keepalive });
      } finally {
        housekeepingState.pendingTaskDeletes.delete(String(task.id));
      }
    },
    restore: (err?: unknown) => {
      housekeepingState.pendingTaskDeletes.delete(String(task.id));
      if (!state.tasks.some((it) => String(it.id) === String(task.id))) {
        const at = index < 0 ? state.tasks.length : Math.min(index, state.tasks.length);
        state.tasks = [...state.tasks.slice(0, at), task, ...state.tasks.slice(at)];
      }
      repaint();
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}
