/**
 * Module: what the lists write as well (phase 4, R3)
 * Purpose: tick a step, put a task away, remove it with a way back, add a step. The task pages
 *          call these without opening the read view.
 * Dependencies: /api.js, /components/modal/index.ts, /utils/undo-delete.ts, /utils/friendly-error.ts
 */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { closeModal } from '/components/modal/index.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { refresh as refreshReminders } from '/reminders.ts';
import type { Id, OnChanged, TaskStep } from './types.ts';

export async function toggleSubtaskStatus(id: Id, currentStatus: string | undefined) {
  const next = currentStatus === 'done' ? 'open' : 'done';
  await api.patch(`/tasks/${id}/status`, { status: next });
}

/** Ablegen bzw. zurückholen (#688) - der Status bleibt dabei, wie er war. */
export async function setTaskArchived(id: Id, archived: boolean) {
  await api.patch(`/tasks/${id}/archive`, { archived });
}

/**
 * Jede Darstellung DIESER Aufgabe in der übergebenen Umgebung.
 *
 * Zwei Gründe, warum das kein `querySelector` mit einem Selektor ist:
 *
 * 1. DIE ÜBERSICHT NENNT IHR OBJEKT ANDERS. Eine Cockpit-Zeile kann jedes Modul
 *    meinen und trägt deshalb `data-object-kind` + `data-object-id` statt
 *    `data-task-id`. Ein Selektor, der nur den zweiten Namen kennt, findet dort
 *    nichts - und der Rückgängig-Streifen sagte fünf Sekunden lang "gelöscht",
 *    während die Zeile stehen blieb und sich anklicken ließ.
 * 2. EINE AUFGABE KANN MEHRFACH DASTEHEN. Auf der Übersicht zugleich im Cockpit
 *    und im Dringend-Widget. `querySelector` nähme die erste und ließe die
 *    andere stehen.
 *
 * Nur die äußersten Treffer: die Aufgabenkarte trägt ihre Id, und die
 * Mehrfachauswahl-Box darin ein zweites Mal.
 */
function taskRowsIn(container: HTMLElement | null, id: Id): HTMLElement[] {
  if (!container) return [];
  const hits = [...container.querySelectorAll<HTMLElement>(
    `[data-task-id="${id}"], [data-object-kind="task"][data-object-id="${id}"]`,
  )];
  return hits.filter((el) => !hits.some((other) => other !== el && other.contains(el)));
}

/**
 * Eine Aufgabe löschen, mit Rückgängig-Streifen statt Rückfrage.
 *
 * `container` ist optional und dient allein dem optimistischen Ausblenden: Wer
 * die Zeile im DOM hat - die Liste, das Widget, der Kalendertag -, sieht sie
 * sofort gehen. Wer nicht, sieht sie mit `onChanged` verschwinden.
 */
export async function deleteTaskWithUndo(id: Id, { container = null, onChanged = () => {} }: { container?: HTMLElement | null; onChanged?: OnChanged } = {}) {
  closeModal({ force: true });
  const rows = taskRowsIn(container, id);
  for (const el of rows) el.style.display = 'none';

  scheduleUndoableDelete({
    message: t('tasks.deletedToast'),
    commit: async ({ keepalive }: { keepalive: boolean }) => {
      // Die Erinnerungen der Aufgabe raeumt der Server mit ab (Migration v217,
      // AFTER-DELETE-Trigger auf `tasks`). Hier stand dafuer ein zweiter Aufruf
      // mit stummem `catch` - er ging beim Zuklappen des Tabs verloren, lief bei
      // `tasks: write` + `calendar: read` in ein verschlucktes 403, und selbst
      // wenn er ankam, loeschte er nur die EIGENEN Zeilen: die Erinnerung, die
      // sich jemand anderes auf dieselbe Aufgabe gesetzt hatte, blieb stehen.
      try {
        await api.delete(`/tasks/${id}`, { keepalive });
      } catch (err) {
        // Schon geloescht (oder privat gestellt) ist, was gewollt war (#1909):
        // kein Fehler, die Zeile kommt nicht zurueck.
        if (!isAlreadyDeleted(err, 'tasks_task_not_found')) throw err;
      }
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      refreshReminders();
      await onChanged();
    },
    restore: (err: unknown) => {
      for (const el of rows) el.style.display = '';
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}

/**
 * Teilaufgabe anlegen - der eine Schreibweg für die Eingabezeile der
 * Leseansicht (`subtaskComposer`).
 *
 * Gibt die angelegte Teilaufgabe zurück (oder null bei leerem Titel und
 * Fehler): die Leseansicht hängt sie sich damit selbst an, statt sich zum
 * Nachladen schließen zu müssen (#925). Bis zur Re-Critique 2026-09-28 fragte
 * diese Funktion den Titel selbst per `promptModal` ab - ein Dialog je
 * Teilschritt, fünf Punkte kosteten fünfzehn Gesten (A3 P1-1).
 */
export async function addSubtask(parentId: Id, title: string | null | undefined, { onChanged = () => {} }: { onChanged?: OnChanged } = {}): Promise<TaskStep | null> {
  const clean = String(title ?? '').trim();
  if (!clean) return null;
  try {
    const res = await api.post('/tasks', { title: clean, parent_task_id: parentId });
    // Wie beim Abhaken daneben: die Umgebung trägt den Fortschrittsbalken der
    // Elternkarte, aber sie muss nichts davon zeigen.
    await onChanged();
    return res.data ?? null;
  } catch (err) {
    // Der Satz der App, nie der des Servers (#1909). Ist die Aufgabe selbst
    // inzwischen weg, kommt die Umgebung frisch - sie zeigt sie dann nicht mehr.
    showToast(errorSentence(err), 'danger');
    if (isAlreadyDeleted(err, 'tasks_parent_not_found')) await Promise.resolve(onChanged()).catch(() => {});
    return null;
  }
}
