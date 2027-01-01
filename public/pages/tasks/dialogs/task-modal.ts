/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html } from 'lit-html';
import { api } from '/api.js';
import { bindRRuleEvents, getRRuleValues } from '/rrule-ui.ts';
import { openModal as openSharedModal, closeModal, dialogInitialFocus } from '/components/modal/index.ts';
import { wireBlurValidation } from '/components/form-feedback.ts';
import { t, formatDateInput, formatTimeInput } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { wireMarkdownToolbar } from '/utils/markdown-toolbar.ts';
import { getSelectedUserIds, bindUserMultiSelect } from '/components/user-multi-select.ts';
import { bindDocumentAttachField } from '/components/document-attach.ts';
import { normalizeTagList } from '/utils/task-fields.ts';
import { deleteTaskWithUndo } from '/components/task-detail/writes.ts';
import { taskState, state } from '../state.ts';
import type { Task, TaskUser } from '../types.ts';
import { readOnly } from '../access.ts';
import { loadTasks } from '../data.ts';
import { revealCreatedTask } from '../row-motion.ts';
import { openTemplatePicker } from './templates.ts';
import { wireSyncTarget } from './sync-target.ts';
import { renderTagChips, wireTagEditor } from './tag-editor.ts';
import { wireVisibilityWarning, wireCountdownGate, syncReminderAfterDue, wireReminderAfterDue, limitReminderLeads } from './reminder.ts';
import { wireDueClear, wireReminderArrival } from './due-clear.ts';
import { wireRotationGate, wireRotationOrder } from './rotation.ts';
import { renderModalContent } from './task-form.ts';
import { handleFormSubmit } from './task-save.ts';
import { wireQuickAddProposal } from '/utils/quick-add/ui.ts';

export function openTaskModal({ task = null, users = [], reminder = null, onChanged }: { task?: Task | null; users?: TaskUser[]; reminder?: any; onChanged?: () => unknown } = {}, container: HTMLElement | null) {
  // Der letzte Riegel vor dem Formular - hinter FAB, Kopfknopf und
  // Leerzustands-CTA, die alle hierher fuehren.
  if (readOnly()) return;
  const isEdit = !!task;
  // Working-Set VOR dem Rendern setzen: renderTagChips liest ihn direkt danach.
  taskState.modalTags = normalizeTagList(task?.tags);
  openSharedModal({
    title: isEdit ? t('tasks.editTask') : t('tasks.newTask'),
    // Erst die Buehne, dann das Formular (modal.js `staged`, Critique R21 a6):
    // das Markup entsteht erst im zweiten Schritt.
    mount(body: HTMLElement) { draw(body, renderModalContent({ task, users, reminder })); },
    staged: !isEdit,
    size: 'lg',
    // Eine neue Aufgabe startet weiterhin mit dem Fokus im Titelfeld - hier ist
    // Tippen die Absicht. Beim Bearbeiten dieselbe Regel wie jeder Dialog
    // (DESIGN.md D4, `dialogInitialFocus`): am Zeiger ins erste Feld, am
    // Finger keine Tastatur ueber dem Formular, das man erst lesen will.
    initialFocus: dialogInitialFocus(isEdit),
    // `onChanged` nur ueber einer fremden Seite (openNewTask): ohne ihn gilt
    // der Default von wireTaskForm, die Liste dieser Seite.
    onSave(panel) {
      wireTaskForm(panel, { task, container, onChanged });
      panel.querySelector('[data-action="from-template"]')?.addEventListener('click', async () => {
        // Something typed already is asked about before the picker takes over.
        if (!await closeModal()) return;
        openTemplatePicker({
          onCreated: async (taskId) => {
            await (onChanged ? onChanged() : loadTasks(container));
            revealCreatedTask(container, taskId);
          },
        });
      });
    },
  });
}

/**
 * Verdrahtet das Aufgaben-Formular. Eigene Funktion, weil das Formular an zwei
 * Orten entsteht: als eigenes Modal (neue Aufgabe) und als zweites Pane der
 * Detailansicht, das erst beim Wechsel gemountet wird.
 */
/**
 * Die Dokument-Sichtbarkeit, die zur Sichtbarkeit der Aufgabe passt.
 *
 * Die beiden Vokabulare sind nicht dasselbe: eine Aufgabe kennt
 * `all|assignees|private`, ein Dokument `family|restricted|private`. Uebersetzt
 * wird auf die jeweils engere Entsprechung - eine offene Aufgabe teilt ihren
 * Anhang mit dem Haushalt, eine private behaelt ihn, und „nur Beteiligte" wird
 * zur ausdruecklichen Freigabeliste.
 */
function taskDocumentVisibility(panel: HTMLElement) {
  const value = panel.querySelector<HTMLSelectElement>('#task-visibility')?.value || 'all';
  if (value === 'private') return 'private';
  if (value === 'assignees') return 'restricted';
  return 'family';
}

/**
 * The routine switch (#1713) belongs to a repetition: it shows only with one,
 * and while it is on, "count from completion" is the server's call.
 */
function wireRoutineSwitch(panel: HTMLElement) {
  const row = panel.querySelector<HTMLElement>('#task-routine-row');
  const toggle = panel.querySelector<HTMLInputElement>('#task-routine');
  const freq = panel.querySelector<HTMLSelectElement>('#task-rrule-freq');
  const areaRow = panel.querySelector<HTMLElement>('#task-area-row');
  const areaSelect = panel.querySelector<HTMLSelectElement>('#task-area');
  if (areaSelect) refreshAreaOptions(areaSelect);
  if (!row || !toggle || !freq) return;
  const sync = () => {
    row.hidden = !freq.value;
    if (areaRow) areaRow.hidden = row.hidden || !toggle.checked;
    const anchor = panel.querySelector<HTMLElement>('#task-rrule-fields .rrule-anchor');
    if (anchor) anchor.hidden = !row.hidden && toggle.checked;
    limitReminderLeads(panel, !row.hidden && toggle.checked ? getRRuleValues(document as any, 'task').recurrence_rule : null);
  };
  freq.addEventListener('change', sync);
  // Interval and weekdays decide which leads can still ring.
  for (const event of ['input', 'click']) panel.querySelector('#task-rrule-details')?.addEventListener(event, sync);
  toggle.addEventListener('change', sync);
  sync();
}

/**
 * The areas as they are now: another member may have changed the list, and a
 * dialog opened from the dashboard or calendar never had it. The save sends the
 * field only after the person changed it, so a list that did not load changes nothing.
 */
function refreshAreaOptions(select: HTMLSelectElement) {
  select.addEventListener('change', () => { select.dataset.changed = '1'; });
  api.get('/tasks/routine-areas').then((res: any) => {
    state.routineAreas = res?.data ?? [];
    if (!select.isConnected) return;
    const wanted = select.dataset.changed ? select.value : select.dataset.selected ?? '';
    draw(select, html`
      <option value="" ?selected=${wanted === ''}>${t('tasks.routineAreaNone')}</option>
      ${state.routineAreas.map((area) =>
        html`<option value="${area.id}" ?selected=${wanted === String(area.id)}>${area.name}</option>`)}`);
  }).catch(() => {});
}

/**
 * @param {HTMLElement} panel
 * @param {{task?: object|null, container?: HTMLElement|null,
 *          onChanged?: () => (void|Promise<void>)}} opts
 *        `onChanged` frischt auf, was nach dem Speichern anders aussieht.
 *        Voreingestellt ist die Liste dieser Seite; wer das Formular von
 *        aussen mountet (#918, openTaskById), setzt seine eigene Ansicht ein -
 *        die Uebersicht haelt keine Aufgabenliste, die sich neu zeichnen liesse.
 */
export function wireTaskForm(panel: HTMLElement, { task = null, container = null, onChanged = () => loadTasks(container) }: { task?: Task | null; container?: HTMLElement | null; onChanged?: () => unknown }) {
  panel.querySelector('.modal-panel__body')?.classList.add('modal-panel__body--tasks-fit');
  // RRULE-Events binden
  bindRRuleEvents(document as any, 'task');
  bindUserMultiSelect(panel, 'task_assigned');
  // Der Pool ist dieselbe Personenauswahl wie die Zustaendigen; seine Kaestchen
  // brauchen keine Bindung - ohne „Niemand"-Chip tut die Checkbox genau das, was
  // sie zeigt. Die Leere ist hier kein Zustand, sondern der Fehler, den die
  // Absende-Pruefung nennt.
  wireRotationGate(panel);
  wireVisibilityWarning(panel, '#task-visibility', 'task_assigned', '#task-visibility-warning', '#task-visibility-private-warning',
    task?.created_by ?? state.currentUserId, 'task_rotation');
  wireRotationOrder(panel);
  wireCountdownGate(panel);
  wireDueClear(panel);
  wireRoutineSwitch(panel);

  // Tag-Editor (#586)
  renderTagChips(panel);
  wireTagEditor(panel);

  // Formatierungsleiste ueber der Notiz (#731). Die Leseansicht rendert sie
  // seit v2.7.0 als Markdown, geschrieben werden musste sie aber von Hand -
  // dieselbe Leiste, die die Notizen seit jeher haben, dieselbe Datei.
  const description = panel.querySelector<HTMLTextAreaElement>('#task-description');
  if (description) wireMarkdownToolbar(panel, description);

  // Verknüpfte Dokumente: hochladen oder ein abgelegtes wählen (#503, #733).
  // Die Vorbelegung steckt bereits im Markup (task.documents aus GET /tasks/:id),
  // hier wird nur noch verdrahtet.
  taskState.taskDocuments = bindDocumentAttachField(panel, {
    category: 'other',
    folderKey: 'tasks',
    folderName: t('documents.tasksFolder'),
    // Die Datei erbt die Sichtbarkeit ihrer Aufgabe. Ohne das laege der Beleg
    // einer PRIVATEN Aufgabe als familiensichtbares Dokument im Dokumente-Modul:
    // die Aufgabe waere verborgen, der Zettel darin fuer alle lesbar. Bei
    // „nur Beteiligte" traegt das Dokument dieselbe Liste - `restricted` mit den
    // zugewiesenen Personen. Ausgewertet wird erst beim Hochladen, weil das
    // Sichtbarkeitsfeld bis dahin noch umgestellt werden kann.
    //
    // Eine MOMENTAUFNAHME, kein Dauerabgleich: wechselt die Aufgabe spaeter ihre
    // Sichtbarkeit oder ihre Zuweisungen, bleibt die Freigabe des Dokuments
    // stehen. Sie nachzuziehen hiesse, in Dokumente hineinzuschreiben, wo die
    // Datei danach lebt und wo sie jemand bewusst anders freigegeben haben kann
    // - eine Aufgabenzuweisung darf keine fremde Freigabe ueberschreiben.
    visibility: () => taskDocumentVisibility(panel),
    // Wer die Aufgabe sieht, sieht ihren Anhang: bei „nur Beteiligte" sind das
    // die Zugewiesenen UND die Person, die die Aufgabe angelegt hat. Ohne sie
    // laedt eine zugewiesene Person eine Datei hoch, und der Ersteller - der die
    // Aufgabe oeffnen darf - findet dort eine Zeile weniger als vorhanden ist.
    allowedMemberIds: () => {
      const ids = getSelectedUserIds(panel, 'task_assigned').map(Number);
      const creator = Number(task?.created_by ?? state.currentUserId);
      if (Number.isInteger(creator) && !ids.includes(creator)) ids.push(creator);
      return ids;
    },
  });

  // Sync-Ziel nachladen (#695). Ohne await: die Liste kommt aus dem Netz, und
  // bis sie da ist, steht "nur lokal" - das ist der richtige Zwischenzustand.
  wireSyncTarget(panel, task);

  // Blur-Validierung für required-Felder aktivieren
  wireBlurValidation(panel);

  // Reminder-Toggle: Felder ein-/ausblenden
  const toggle = panel.querySelector<HTMLInputElement>('#reminder-toggle');
  const fields = panel.querySelector<HTMLElement>('#reminder-fields');
  const offset = panel.querySelector<HTMLSelectElement>('#reminder-offset');
  const customFields = panel.querySelector<HTMLElement>('#reminder-custom-fields');
  // `fields?.` statt `fields.`: die beiden Suchen sind unabhaengig, und seit
  // der Abschnitt ganz fehlen kann (renderReminderSection gibt '' zurueck),
  // haengt die Sicherheit dieser Zeile sonst allein daran, dass `toggle` im
  // SELBEN Fall null ist und der Listener nie haengt. Das ist wahr, aber keine
  // Zusicherung, die diese Stelle selbst traegt.
  toggle?.addEventListener('change', () => {
    if (fields) fields.style.display = toggle!.checked ? '' : 'none';
  });
  offset?.addEventListener('change', () => {
    if (customFields) customFields.style.display = offset!.value === 'offset_custom' ? '' : 'none';
    syncReminderAfterDue(panel);
  });
  wireReminderAfterDue(panel);
  wireReminderArrival(panel);
  const quickAdd = !task
    ? wireQuickAddProposal({
        titleInput: panel.querySelector<HTMLInputElement>('#task-title'),
        proposalEl: panel.querySelector<HTMLElement>('#task-quick-add-proposal'),
        focusAfterApply: panel.querySelector<HTMLElement>('#task-submit-btn'),
        fields: ['#task-due-date', '#task-due-time'].map((sel) => panel.querySelector<HTMLElement>(sel)),
        applyResult(result) {
          const titleInput = panel.querySelector<HTMLInputElement>('#task-title');
          if (titleInput) titleInput.value = result.title;
          if (result.date) {
            const dueDate = panel.querySelector<HTMLElement & { value: string }>('#task-due-date');
            if (dueDate) {
              dueDate.value = formatDateInput(result.date);
              dueDate.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }
          if (result.time) {
            const dueTime = panel.querySelector<HTMLElement & { value: string }>('#task-due-time');
            if (dueTime) {
              dueTime.value = formatTimeInput(result.time);
              dueTime.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }
        },
      })
    : null;

  // Form-Events
  panel.querySelector('#task-form')
    ?.addEventListener('submit', (e: Event) => {
      if (quickAdd?.tryApplyOnSubmit()) {
        e.preventDefault();
        return;
      }
      return handleFormSubmit(e, { container, onChanged });
    });

  panel.querySelector('[data-action="delete-task"]')
    ?.addEventListener('click', (e: Event) => deleteTaskWithUndo((e.currentTarget as HTMLElement).dataset.id!, {
      container, onChanged,
    } as Parameters<typeof deleteTaskWithUndo>[1]));
}
