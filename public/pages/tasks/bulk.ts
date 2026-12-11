/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { vibrate, scheduleUndoableDelete } from '/utils/ux.js';
import { t } from '/i18n.js';
import { refresh as refreshReminders } from '/reminders.js';
import { syncPopoverMenuItem } from '/utils/popover-menu.js';
import { setSelectionBulk } from '/utils/master-detail.js';
import { isArchived } from '/utils/task-fields.js';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.js';
import { taskState, taskHooks, state } from './state.ts';
import { readOnly } from './access.ts';
import { reloadIfTaskGone } from './common.ts';
import { loadTasks } from './data.ts';
import { mdRowIds, moveSelectionOn } from './pane-sync.ts';
import { syncBulkMenu } from './views/filters.ts';
import { openBulkTagDialog } from './dialogs/tags.ts';

/**
 * Die Sammelaktionen der Mehrfachauswahl - in der Pille der Shell
 * (utils/bulk-pill.js), wie Einkauf, Kontakte und Vorrat (Re-Critique
 * 2026-09-27, D5). Vorher stand hier eine eigene Leiste ueber der Liste mit
 * sechs `.btn`-Knoepfen und einem gefuellten roten „Loeschen", ohne Weg
 * zurueck ausser ueber das Menue.
 *
 * DIE PILLE IST EINZEILIG, und ihre Kapseln schrumpfen nie - also traegt sie
 * drei: den Status, Loeschen und „Fertig", den sichtbaren Ausstieg. Der Status
 * ist EINE Kapsel, die dem Bestand folgt: sind alle gewaehlten Aufgaben
 * erledigt, heisst sie „Offen", sonst „Erledigt". Ablegen und die beiden
 * Tag-Aktionen stehen waehrend der Auswahl beschriftet im Werkzeugmenue
 * (syncBulkMenu). Gemessen bei 390px (2026-09-27): mit „Archivieren" als
 * vierter Kapsel blieben dem Subjekt auf Deutsch 30 von 86px („3 …"), und
 * Ungarisch („Befejezettként jelölés") liefe ueber die Pille hinaus.
 *
 * Loeschen fragt in der Pille (`confirm`) und bleibt danach fuenf Sekunden
 * rueckgaengig zu machen (handleBulkDelete) - die Frage schuetzt vor dem
 * Fehltipp neben „Fertig", das Rueckgaengig vor dem Irrtum.
 */
export function updateBulkActionsBar(container: HTMLElement) {
  // Ein spaet ankommender Neuaufbau einer verlassenen Seite darf die Pille
  // eines anderen Moduls nicht abraeumen.
  if (container && container.isConnected === false) return;
  syncBulkMenu(container);
  // EIN WEG FUER DIE AUSWAHL (R19): in der Spalte „N ausgewaehlt" (Muster
  // Mail), im Brett und unter der Schwelle die Pille - setSelectionBulk.
  if (!state.bulkSelectMode || readOnly()) { setSelectionBulk(taskState.taskMd, null); return; }
  const n = state.selectedTaskIds.size;
  const actions = [];
  if (n > 0) {
    const chosen = state.tasks.filter((task) => state.selectedTaskIds.has(task.id));
    const allDone = chosen.length > 0 && chosen.every((task) => task.status === 'done');
    actions.push(
      {
        label: t(allDone ? 'tasks.bulkMarkOpen' : 'tasks.bulkMarkDone'),
        onClick: () => runBulkAction(allDone ? 'mark-open' : 'mark-done', container),
      },
      // ABLEGEN AUCH FUER OFFENE AUFGABEN, SICHTBAR (R20, Re-Critique
      // 2026-10-17, Alex): in der Spalte stand nur „Erledigt" - wer offene
      // Aufgaben ablegen wollte, musste den Eintrag im Werkzeugmenue kennen.
      // In der Spalte ist Platz; in der Pille bleibt es beim Menue (siehe
      // oben, Ungarisch bei 390px), daher `paneOnly`.
      ...(chosen.some((task) => !isArchived(task)) ? [{
        label: t('tasks.bulkArchive'),
        paneOnly: true,
        onClick: () => runBulkAction('archive', container),
      }] : []),
      {
        label: t('tasks.bulkDelete'),
        // Der Name ist eine Aussage, die Frage gehoert dem Bestaetigungsschritt (#1723).
        ariaLabel: t('tasks.bulkDeleteLabel', { count: n }),
        count: n,
        danger: true,
        confirm: { question: t('tasks.bulkDeleteAsk', { count: n }) },
        onClick: () => runBulkAction('delete', container),
      },
    );
  }
  actions.push({ label: t('tasks.bulkFinish'), onClick: () => exitBulkSelect(container) });
  setSelectionBulk(taskState.taskMd, { label: t('tasks.bulkSelectedCount', { count: n }), actions });
}

/** Eine Sammelaktion auf die aktuelle Auswahl. */
export async function runBulkAction(action: string, container: HTMLElement) {
  if (readOnly()) return;
  const taskIds = [...state.selectedTaskIds];
  if (taskIds.length === 0) return;

  // Löschen läuft über dasselbe Optimistic-Undo-Muster wie der Einzel-Delete.
  if (action === 'delete') {
    handleBulkDelete(taskIds, container);
    return;
  }

  if (action === 'tag-add' || action === 'tag-remove') {
    openBulkTagDialog(taskIds, action === 'tag-add' ? 'add' : 'remove', container);
    return;
  }

  if (action === 'archive') {
    state.selectedTaskIds.clear();
    updateBulkActionsBar(container);
    await archiveTaskIds(taskIds, container);
    return;
  }

  const scope = window.yuvomi?.feedbackScope?.() ?? null;
  try {
    if (action === 'mark-done' || action === 'mark-open') {
      const status = action === 'mark-done' ? 'done' : 'open';
      await Promise.all(taskIds.map(id => api.patch(`/tasks/${id}/status`, { status })));
      window.yuvomi.showToast(t('tasks.bulkStatusChanged'), 'success', 3000, null, { scope });
    }

    state.selectedTaskIds.clear();
    updateBulkActionsBar(container);
    await loadTasks(container);
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
    await reloadIfTaskGone(err, container);
  }
}

/**
 * Mehrfachauswahl an/aus - ein Schalter im Werkzeugmenue (menuitemcheckbox).
 * Den Zustand traegt der Haken im Menue; sichtbar ist er ausserdem an den
 * Auswahlkreisen jeder Zeile und an der Pille.
 */
export function toggleBulkSelect(container: HTMLElement) {
  if (state.bulkSelectMode) { exitBulkSelect(container); return; }
  // Die Mehrfachauswahl existiert nur fuer die Sammelaktionen, und die
  // schreiben alle. Ohne sie waere sie eine Auswahl ohne Verb.
  if (readOnly() || state.viewMode !== 'list') return;
  state.bulkSelectMode = true;
  state.selectedTaskIds.clear();
  syncPopoverMenuItem(container.querySelector('#tasks-tools-menu'), 'bulk-select', true);
  taskHooks.renderTaskList!(container);
}

/**
 * Der Ausstieg - aus „Fertig" in der Pille, dem Menue-Haken oder Escape.
 * Stand der Fokus in der Pille, die gleich verschwindet, geht er an den
 * Menueknopf, ueber den man hineingekommen ist - sonst fiele er auf <body>.
 */
function exitBulkSelect(container: HTMLElement) {
  if (!state.bulkSelectMode) return;
  const pillHadFocus = !!document.activeElement?.closest?.('.list-bulkbar');
  state.bulkSelectMode = false;
  state.selectedTaskIds.clear();
  syncPopoverMenuItem(container.querySelector('#tasks-tools-menu'), 'bulk-select', false);
  taskHooks.renderTaskList!(container);
  if (pillHadFocus) container.querySelector<HTMLElement>('.tasks-toolbar .page-tools-btn')?.focus();
}

/** Escape beendet die Auswahl - ein Modus, den nur das Menue verlaesst, waere eine Falle. */
export function wireBulkEscape(container: HTMLElement) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !state.bulkSelectMode || e.defaultPrevented) return;
    if (!container.isConnected) { document.removeEventListener('keydown', onKey); return; }
    // Ein offener Dialog oder ein offenes Menue schliesst zuerst selbst.
    if (document.querySelector('.modal-overlay')) return;
    try { if (document.querySelector(':popover-open')) return; } catch { /* alter Browser */ }
    exitBulkSelect(container);
  };
  document.addEventListener('keydown', onKey, taskState.pageSignal ? { signal: taskState.pageSignal } : undefined);
}

/** Ein Tipp auf den Auswahlkreis: in die Auswahl oder heraus. */
export function toggleTaskSelection(btn: HTMLElement, container: HTMLElement) {
  const taskId = Number(btn.dataset.id);
  if (!Number.isInteger(taskId)) return;
  const on = !state.selectedTaskIds.has(taskId);
  if (on) state.selectedTaskIds.add(taskId);
  else state.selectedTaskIds.delete(taskId);
  btn.classList.toggle('select-circle--on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.closest('.task-card')?.classList.toggle('task-card--selected', on);
  vibrate(10);
  updateBulkActionsBar(container);
}

// Server-Obergrenze von POST /tasks/archive (MAX_BULK_TASKS in
// server/routes/tasks.js). Mehr als das schickt der Client in Teilen.
const ARCHIVE_BATCH = 500;

/**
 * Mehrere Aufgaben ablegen - ein Aufruf je 500 IDs statt einer je Aufgabe
 * (#1250). Die Mehrfachauswahl lief vorher als Promise.all ueber
 * PATCH /:id/archive: bei einer gesperrten Aufgabe oder dem Ratenlimit brach
 * sie mit einer Fehlermeldung ab und lud NICHT neu, obwohl der Rest schon
 * abgelegt war - die Liste zeigte dann Aufgaben, die es dort nicht mehr gab.
 *
 * Geschickt werden die IDs, die die Ansicht zeigt, nie "alles Erledigte": was
 * jemand anderes erledigt, nachdem die Liste gezeichnet war, bleibt liegen.
 * Gesperrte Aufgaben ueberspringt der Server und zaehlt sie; der Toast sagt
 * das, statt eine stille Teilausfuehrung als Erfolg zu melden. Neu geladen
 * wird in jedem Fall, auch nach einem Fehler.
 */
export async function archiveTaskIds(taskIds: number[], container: HTMLElement) {
  let skipped = 0;
  const scope = window.yuvomi?.feedbackScope?.() ?? null;
  try {
    for (let i = 0; i < taskIds.length; i += ARCHIVE_BATCH) {
      const res = await api.post('/tasks/archive', { ids: taskIds.slice(i, i + ARCHIVE_BATCH) });
      skipped += res?.data?.skipped ?? 0;
    }
    window.yuvomi.showToast(
      skipped
        ? `${t('tasks.bulkArchived')} ${t('tasks.tagsSkippedLocked', { count: skipped })}`
        : t('tasks.bulkArchived'),
      'success', 3000, null, { scope });
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
  }
  // Wie beim Ansichtswechsel: scheitert das Nachladen am Netz, wird wenigstens
  // der vorhandene Bestand neu gezeichnet.
  await loadTasks(container).catch(() => taskHooks.renderTaskList!(container));
}

// Bulk-Delete mit Optimistic-Update + Undo-Toast — spiegelt handleDeleteTask
// für mehrere Aufgaben: Karten sofort ausblenden, 5s Undo-Fenster, dann erst
// die API-Aufrufe. Ersetzt den nativen window.confirm-Dialog (Critique P1).
export function handleBulkDelete(taskIds: Array<number | string>, container: HTMLElement) {
  const els: HTMLElement[] = taskIds
    .map((id) => container.querySelector<HTMLElement>(`[data-task-id="${id}"]`))
    .filter(Boolean) as HTMLElement[];
  const prevDisplay = new Map();
  els.forEach(el => { prevDisplay.set(el, el.style.display); el.style.display = 'none'; });

  state.selectedTaskIds.clear();
  updateBulkActionsBar(container);

  // DIE SPALTE FOLGT SOFORT, nicht erst nach dem Rueckgaengig-Fenster. Stand
  // die angezeigte Aufgabe in der Loeschung, blieben ihre Aktionen (Bearbeiten,
  // Status, Ablage, Loeschen) sonst fuenf Sekunden bedienbar neben einer Liste,
  // in der sie schon fehlt. Dieselbe Regel wie beim Austritt einer einzelnen
  // Zeile: weiter auf die Nachbarin, sonst Leerzustand.
  const listEl = container.querySelector<HTMLElement>('#task-list');
  const shown = taskState.taskMd?.selectedId() ?? null;
  const shownGoes = shown != null && listEl && taskIds.some((id) => String(id) === String(shown));
  if (shownGoes) moveSelectionOn(listEl!, mdRowIds(listEl!), shown!);
  const movedTo = shownGoes ? (taskState.taskMd?.selectedId() ?? null) : null;

  const restore = () => {
    els.forEach(el => { el.style.display = prevDisplay.get(el) ?? ''; });
    // Rueckgaengig: die Aufgabe kommt auch rechts zurueck - ausser der Nutzer
    // hat in der Zwischenzeit selbst etwas anderes gewaehlt.
    if (shownGoes && taskState.taskMd && taskState.taskMd.selectedId() === movedTo && taskState.taskMd.isSplit()) {
      taskState.taskMd.select(shown, { history: 'replace' });
    }
  };

  scheduleUndoableDelete({
    message: t('tasks.bulkDeleted'),
    commit: async ({ keepalive }) => {
      // Erinnerungen gehen mit der Aufgabe - serverseitig, siehe
      // deleteTaskWithUndo() in components/task-detail.js.
      // Je Aufgabe: schon geloescht ist ein Erfolg (#1909).
      await Promise.all(taskIds.map(async (id) => {
        try {
          await api.delete(`/tasks/${id}`, { keepalive });
        } catch (err) {
          if (!isAlreadyDeleted(err, 'tasks_task_not_found')) throw err;
        }
      }));
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      refreshReminders();
      await loadTasks(container);
    },
    restore: (err) => {
      restore();
      if (err) window.yuvomi.showToast(errorSentence(err), 'danger');
    },
  });
}
