/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { getRRuleValues } from '/rrule-ui.ts';
import { closeModal, whenModalClosed, promptModal, captureModalContext } from '/components/modal/index.ts';
import { validateAll, btnError, reportFieldError } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { whenHistorySettled } from '/utils/overlay-history.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t, parseDateInput, isDateInputValid, parseTimeInput } from '/i18n.js';
import { refresh as refreshReminders } from '/reminders.ts';
import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { normalizeTagList, seriesDoneText } from '/utils/task-fields.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, isAlreadyDeleted, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { taskState } from '../state.ts';
import { readOnly, reminderAccess } from '../access.ts';
import { reloadIfTaskGone } from '../common.ts';
import { loadTasks, refreshTags } from '../data.ts';
import { revealCreatedTask } from '../row-motion.ts';
import { reminderRemindAtFromForm } from './reminder.ts';
import { remindAtForSavedDue } from '/utils/reminder-offset.ts';

// --------------------------------------------------------
// Formular-Handler
// --------------------------------------------------------

export async function handleFormSubmit(e: Event, { container = null, onChanged = () => loadTasks(container) }: { container?: HTMLElement | null; onChanged?: () => unknown } = {}) {
  e.preventDefault();
  // Das Formular steht bei `tasks: read` gar nicht erst offen (openTaskModal
  // riegelt ab, die Leseansicht bekommt keinen Mounter). Der Riegel hier faengt
  // den Rest: ein Dialog, der noch offen war, als die Rechte sich aenderten.
  if (readOnly()) return;
  const form      = e.target as any;
  const errorEl   = document.getElementById('task-form-error') as HTMLElement;
  // The form always renders its submit button; the save paths below use it unguarded.
  const submitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('task-submit-btn')) as HTMLButtonElement;
  const taskId    = (document.getElementById('task-id') as HTMLInputElement).value;

  // Alle required-Felder sofort validieren (auch unberührte)
  if (!validateAll(form)) return;

  errorEl.hidden = true;
  submitBtn.disabled = true;
  submitBtn.textContent = t('common.saving');
  const dialog = captureModalContext();

  const originalLabel = taskId ? t('common.save') : t('common.add');

  const startDateRaw = form.start_date?.value || '';
  const startDate = parseDateInput(startDateRaw);
  const dueDateRaw = form.due_date?.value || '';
  const dueDate = parseDateInput(dueDateRaw);
  const rrule = getRRuleValues(document as any, 'task');
  const reminderToggle = form.querySelector('#reminder-toggle');
  // MELDUNGEN ZUR FAELLIGKEIT STEHEN AM FELD (reportFieldError: Text darunter,
  // Fokus und Scroll dorthin). Unten im Dialog lagen sie unter der Falz - wer
  // speicherte, sah keinen Fehler, nur einen Knopf, der nichts tat.
  const failAt = (field: Element, msg: string) => {
    submitBtn.disabled = false;
    submitBtn.textContent = originalLabel;
    reportFieldError(field, msg);
  };
  const dueDateField = form.querySelector('#task-due-date');
  if (!(startDateRaw && !isDateInputValid(startDateRaw)) && !isDateInputValid(dueDateRaw) && dueDateField) {
    failAt(dueDateField, t('calendar.invalidDate'));
    return;
  }
  if ((startDateRaw && !isDateInputValid(startDateRaw)) || !isDateInputValid(dueDateRaw) || !rrule.valid_until) {
    errorEl.textContent = t('calendar.invalidDate');
    errorEl.hidden = false;
    errorEl?.scrollIntoView?.({ block: 'nearest' });
    submitBtn.disabled = false;
    submitBtn.textContent = originalLabel;
    return;
  }
  // Ein noch nicht übernommener Tag im Eingabefeld zählt mit — wer tippt und
  // direkt speichert, hat ihn gemeint.
  const pendingTag = form.querySelector('#task-tag-input')?.value ?? '';
  const tags = normalizeTagList([...taskState.modalTags, ...pendingTag.split(',')]);

  const body: Record<string, any> = {
    title:           form.title.value.trim(),
    description:     form.description.value.trim() || null,
    priority:        form.priority.value,
    category:        form.category.value,
    tags,
    start_date:      startDate || null,
    due_date:        dueDate || null,
    assigned_to:     getSelectedUserIds(form, 'task_assigned'),
    visibility:      form.querySelector('#task-visibility')?.value || 'all',
    is_recurring:    rrule.is_recurring ? 1 : 0,
    recurrence_rule: rrule.recurrence_rule,
    recurrence_from_completion: rrule.recurrence_from_completion ? 1 : 0,
    countdown:       form.querySelector('#task-countdown')?.checked ? 1 : 0,
    locked:          form.querySelector('#task-locked')?.checked ? 1 : 0,
    points:          Math.max(0, Math.trunc(Number(form.points?.value)) || 0),
  };
  // Das Feld fehlt bei Unteraufgaben und bei bereits gespiegelten Aufgaben - in
  // beiden Fällen soll gar kein Ziel mitgeschickt werden, sonst nähme der Server
  // das Fehlen als "auf lokal zurücksetzen" (#695).
  // Without the switch (subtask, CalDAV task) the stored choice is left alone.
  const routineToggle = form.querySelector('#task-routine');
  if (routineToggle) body.is_routine = routineToggle.checked && rrule.is_recurring ? 1 : 0;
  const syncTargetField = form.querySelector('#task-sync-target');
  if (syncTargetField) body.sync_target = syncTargetField.value;
  const dueTimeRaw = form.due_time?.value || '';
  const dueTime = parseTimeInput(dueTimeRaw);
  const resetSubmit = (msg: string) => {
    errorEl.textContent = msg;
    errorEl.hidden = false;
    // Die Zeile steht am Ende des Dialogs; ohne den Sprung blieb sie unter der
    // Falz, und das Speichern sah aus, als haette es nichts getan.
    errorEl?.scrollIntoView?.({ block: 'nearest' });
    submitBtn.disabled = false;
    submitBtn.textContent = originalLabel;
  };
  const dueTimeField = form.querySelector('#task-due-time');
  if (dueTimeRaw && !dueTime) {
    if (dueTimeField) failAt(dueTimeField, t('calendar.invalidDate'));
    else resetSubmit(t('calendar.invalidDate'));
    return;
  }
  body.due_time = dueTime || null;
  if (form.status) body.status = form.status.value;

  /* ROTATION - dieselbe Regel wie auf dem Server (parseRotationInput in
   * server/routes/tasks.js), vor dem Absenden: ein Modus ohne wiederkehrende
   * Aufgabe und ein Modus mit einem Pool unter zwei Koepfen sind dort 400.
   * Der Dialog kennt beide Bedingungen und nennt sie am Feld, das der Nutzer
   * bedienen kann, statt die Aufgabe gegen die Absage zu schicken und auf
   * Englisch zu beantworten (dieselbe Lehre wie beim Faelligkeitsdatum der
   * Erinnerung).
   *
   * OHNE KNOTEN sendet dieses Formular nichts: dort, wo der Abschnitt nie
  * stand (Ein-Personen-Haushalt), bleibt der gespeicherte Stand unangetastet - 
   * das Fehlen ist keine Abwahl. */
  const rotationModeEl = form.querySelector('#task-rotation-mode');
  if (rotationModeEl) {
    const rotationMode = rotationModeEl.value || null;
    if (rotationMode && !rrule.is_recurring) { resetSubmit(t('tasks.rotationNeedsRecurring')); return; }
    body.rotation_mode = rotationMode;
    if (rotationMode) {
      const rotationPool = getSelectedUserIds(form, 'task_rotation');
      if (rotationPool.length < 2) { resetSubmit(t('tasks.rotationNeedsPool')); return; }
      body.rotation_pool = rotationPool;
    }
  }

  // Erinnerungs-Vorbedingungen VOR dem Speichern prüfen — verhindert den
  // widersprüchlichen Zustand "Aufgabe gespeichert (Erfolgs-Toast) + roter
  // Fehler", wenn Reminder ohne Fälligkeit/Offset gesetzt wird (Critique P2).
  //
  // OHNE SCHREIBRECHT AUF DEN KALENDER FAELLT DIESER TEIL GANZ WEG (siehe
  // reminderAccess). Der Abschnitt steht dann gesperrt im Dialog, und was
  // darin steht, ist der GESPEICHERTE Stand - ihn erneut zu schicken hiesse,
  // einen unveraenderten Wert gegen einen 403 zu senden. Der Riegel sitzt VOR
  // der Vorbedingungspruefung, nicht erst vor dem Schreiben: sonst blockierte
  // ein geleertes Faelligkeitsdatum das Speichern mit einer Meldung ueber ein
  // Feld, das dieser Nutzer gar nicht bedienen kann.
  const canWriteReminder = reminderAccess() === 'write';
  // The reminder of the default setting left as it is: nothing to write, the
  // server keeps it (#1036).
  const keepsDefault = !!reminderToggle?.checked
    && form.querySelector('#reminder-offset')?.value === 'offset_default';
  const wantsReminder = canWriteReminder && !!reminderToggle?.checked && !keepsDefault;
  // DIE EINE VORBEDINGUNG, DIE AUCH OHNE SCHREIBRECHT GILT: eine Erinnerung
  // braucht ein Faelligkeitsdatum. Die Regel ist nicht neu - mit Schreibrecht
  // verweigert die Zeile darunter genau diese Kombination -, aber der Riegel
  // oben machte sie fuer `calendar: read` brechbar: das Datum gehoert dem
  // Aufgaben-Modul, ist also bedienbar, und wer es leerraeumt, liess bis
  // Review-Runde 2 eine Erinnerung an einer Aufgabe OHNE Faelligkeit zurueck
  // (`server/routes/tasks.js` fasst die Tabelle nicht an). Nachgemessen: die
  // Aufgabe ging mit `due_date: null` durch, ohne Meldung.
  //
  // Der harte Block von vorher kommt damit NICHT zurueck. Er nannte den
  // Erinnerungs-Schalter, den dieser Nutzer nicht bedienen kann; diese Meldung
  // nennt das Faelligkeitsdatum, das er bedienen kann, und sagt dazu, warum es
  // gebraucht wird. Ein Datums-WECHSEL bleibt erlaubt - er bricht die Regel
  // nicht, sondern verschiebt nur den angezeigten Vorlauf. Der eigene Faden,
  // auf den diese Zeile verwies, ist inzwischen eingeloest: ein negativer
  // Versatz heisst jetzt `offset_after_due` und wird benannt statt verschwiegen
  // (siehe renderReminderSection). Fuer diesen Nutzer aendert das nichts - der
  // Abschnitt ist gesperrt, und gesperrt bleibt er auch beim Datumswechsel.
  //
  // GEMESSEN WIRD DER UEBERGANG, NICHT DER ZUSTAND (Review-Runde 3). Eine
  // Aufgabe kann schon OHNE Faelligkeit ankommen, waehrend eine gesperrte
  // Erinnerung an ihr haengt, und daran ist dieser Nutzer dann unschuldig:
  // Erinnerungen sind pro `created_by` gefuehrt (`server/routes/reminders.js`
  // filtert GET, Upsert und DELETE danach), niemand erzwingt die Regel
  // tabellenuebergreifend, also raeumt ein ZWEITES Mitglied das Datum weg und
  // loescht dabei nur seine eigene - nicht vorhandene - Zeile. Ein Riegel auf
  // den Endzustand haette den Erstbesitzer danach aus der Aufgabe ausgesperrt,
  // bei JEDER Aenderung, auch einer Titelkorrektur, und ohne Ausweg: den
  // Schalter, der die Meldung verursacht, kann er nicht bedienen.
  const lockedReminderPresent = !canWriteReminder && !!reminderToggle?.checked;
  const dueDateWhenOpened = form.querySelector('.reminder-section[data-locked-due]')?.dataset.lockedDue || '';
  if (lockedReminderPresent && dueDateWhenOpened && !dueDate) {
    if (dueDateField) failAt(dueDateField, t('tasks.reminderLockedNeedsDueDate'));
    else resetSubmit(t('tasks.reminderLockedNeedsDueDate'));
    return;
  }
  let remindAt: string | null = null;
  if (wantsReminder) {
    if (!dueDate) {
      if (dueDateField) failAt(dueDateField, t('tasks.reminderNeedsDueDate'));
      else resetSubmit(t('tasks.reminderNeedsDueDate'));
      return;
    }
    const offsetField = form.querySelector('#reminder-offset');
    const offsetPreset = offsetField?.value || 'offset_none';
    // ES FEHLT DER VORLAUF, NICHT DAS DATUM (#2705, Frage 5). Schalter an,
    // Auswahl auf „Keine": die Meldung nannte hier bis jetzt das
    // Faelligkeitsdatum, das in diesem Fall gesetzt ist. Sie nennt jetzt, was
    // fehlt, und steht an der Auswahl, die es aufloest (reportFieldError:
    // Text darunter, Fokus und Scroll dorthin) - unten im Dialog laege sie
    // unter der Falz.
    if (offsetPreset === 'offset_none') {
      if (offsetField) failAt(offsetField, t('tasks.reminderNeedsOffset'));
      else resetSubmit(t('tasks.reminderNeedsOffset'));
      return;
    }
    remindAt = reminderRemindAtFromForm(form, { dueDate, dueTime: body.due_time });
    if (!remindAt) { resetSubmit(t('common.invalidInput')); return; }
  }

  // Wartende Uploads VOR dem Speichern der Aufgabe (#733): scheitert der
  // Upload, soll die Aufgabe nicht mit dem Gefühl gespeichert sein, der Beleg
  // hänge dran. Dasselbe Vorgehen wie bei den Belegen im Budget.
  // null heißt „kein Feld im Formular" und ist NICHT dasselbe wie „keine
  // Dokumente": ein PUT mit leerer Liste löscht als Replace-Set alles, was an
  // der Aufgabe hängt.
  let documentIds = null;
  try {
    documentIds = taskState.taskDocuments ? await taskState.taskDocuments.commit() : null;
  } catch (err) {
    // Der Upload eines Belegs: der Satz der App, nie der des Servers oder
    // des Browsers (#1909).
    resetSubmit(errorSentence(err));
    btnError(submitBtn);
    return;
  }

  try {
    let savedTaskId = taskId;
    let savedDue = dueDate;
    if (taskId) {
      // Das Status-Feld hakt genauso ab wie die Checkbox, und der Server legt
      // dabei genauso die Folgeinstanz an (#1620). Ohne den Hinweis schloss das
      // Formular mit „gespeichert" ueber einer offenen Zeile, die aussieht wie
      // die eben erledigte. Derselbe Helfer wie auf jedem anderen Abhak-Weg,
      // und wie in der Detailansicht haengt der Hinweis am Erledigen selbst:
      // PUT liefert `next_due_date` nur beim Uebergang nach „erledigt".
      const response = await api.put(`/tasks/${taskId}`, body);
      savedDue = response?.data?.due_date || dueDate;
      const seriesText = body.status === 'done' ? seriesDoneText(response, { title: body.title }) : null;
      // Mit dem Datum gehen ALLE Erinnerungen der Aufgabe (#2705, Trigger aus
      // Migration 292) - auch die anderer Mitglieder, die dieser Dialog nie
      // gezeigt hat. Das sagt die Quittung, statt sie still verschwinden zu lassen.
      const othersGone = Number(response?.data?.reminders_removed_others) > 0;
      showToast(seriesText ?? t(othersGone ? 'tasks.savedOthersRemindersRemoved' : 'tasks.savedToast'), 'success');
    } else {
      const res = await api.post('/tasks', body);
      savedTaskId = res.data?.id;
      savedDue = res.data?.due_date || dueDate;
      showToast(t('tasks.createdToast'), 'success');
    }

    // Erinnerung speichern oder löschen (Vorbedingungen bereits oben geprüft).
    // `canWriteReminder` gilt auch für den Löschzweig: das stumme catch dort
    // fängt einen 403 zwar weg, aber der Aufruf wäre eine Löschanfrage für eine
    // Erinnerung, die dieser Nutzer nicht anfassen darf - und an einer
    // unveränderten Aufgabe hat er sie auch nicht abgewählt.
    if (savedTaskId) {
      if (canWriteReminder) {
        if (remindAt) {
          if (savedDue !== dueDate) remindAt = remindAtForSavedDue(remindAt, body.due_time, dueDate, savedDue);
          // A number, as the API schema names it: on an edit the id comes from
          // the form field as text (#2810).
          await api.post('/reminders', { entity_type: 'task', entity_id: Number(savedTaskId), remind_at: remindAt });
          refreshReminders();
        } else if (keepsDefault) {
          refreshReminders();
        } else if (reminderToggle?.defaultChecked !== false) {
          // Only what the dialog showed is removed. A delete on a task that had
          // none would take away the default reminder the server has meanwhile
          // made for it, and count as the person's removal.
          try {
            await api.delete(`/reminders?entity_type=task&entity_id=${savedTaskId}`);
            refreshReminders();
          } catch { /* kein Reminder vorhanden - ignorieren */ }
        }
      }

      // Dokument-Verknüpfungen als Replace-Set übernehmen (#503).
      //
      // Der Fehler wird nicht mehr verschluckt: seit hier hochgeladen werden
      // kann (#733), liegt bei einem Fehlschlag eine frische Datei unverknüpft
      // im Dokumente-Modul, während die Aufgabe sich als gespeichert meldet -
      // der Nutzer glaubt, der Zettel hänge dran. Die Aufgabe IST gespeichert,
      // deshalb bleibt das kein Abbruch, sondern eine Meldung, die den einen
      // Teil benennt, der nicht geklappt hat.
      if (documentIds) {
        try {
          await api.put(`/tasks/${savedTaskId}/documents`, { document_ids: documentIds });
        } catch (err) {
          console.error('[Tasks] document link error:', err);
          // Das Formular bleibt STEHEN: die Aufgabe ist gespeichert, aber die
          // Datei haengt nicht an ihr, und ein zuklappendes Modal mit gruenem
          // Haken behauptete das Gegenteil. So bleibt der Weg zum zweiten
          // Versuch offen - die Chips sind noch da, ein erneutes Speichern
          // schickt dieselbe Liste.
          resetSubmit(t('tasks.documentsLinkFailed'));
          btnError(submitBtn);
          await reloadAfterSave(() => refreshTags());
          await onChanged();
          return;
        }
      }
    }

    // DER DIALOG SCHLIESST SOFORT (Critique R18, Bewegung). Hier stand ein
    // gruener Haken im Knopf und 700ms spaeter das Schliessen: gemessen begann
    // der Ausgang 739-750ms nach dem Klick, die neue Zeile war nach 887-901ms
    // zu sehen (Notizen: 25ms). Die Quittung ist die Zeile, die aufzieht, dazu
    // der Toast oben - ein Knopf, hinter dem beides wartet, haelt nur auf.
    // `btnSuccess` bleibt der Baustein fuer Formulare, die offen bleiben.
    // Nur dieser Dialog, nicht einer, der waehrend der Anfrage aufgegangen
    // ist (#1997).
    closeModal({ force: true, context: dialog });
    // Erst die Tag-Liste, dann neu zeichnen: ein gerade vergebener Tag soll
    // sofort in Filterleiste und Vorschlägen stehen (#586).
    //
    // EIGENER catch: der Dialog ist zu. Der aeussere schreibt an Knopf und
    // Fehlerzeile des Formulars - die gibt es hier nicht mehr, und oben steht
    // schon der gruene Toast. Scheitert das Neuladen, ist die Aufgabe trotzdem
    // gespeichert; die Liste ist nur alt, und das muss man auf der Seite lesen.
    try {
      await refreshTags();
      await onChanged();
      // Der Dialog ist jetzt VOR dem Neuzeichnen zu: sein Fokus-Rueckweg (der
      // Stift der bearbeiteten Zeile) wird mit der Liste ersetzt. Im selben
      // Block wie das Neuzeichnen: ohne neue Liste steht das alte Ziel noch.
      refocusAfterRender();
    } catch (err) {
      console.error('[Tasks] reload after save failed:', err);
      // Ein Ladefehler: sein Satz (Netz, Bremse, Server), nie der Text des
      // Servers (#1909).
      showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
      return;
    }
    // Angelegt, nicht bearbeitet: die neue Zeile zeigen (siehe revealCreatedTask).
    // ERST WENN DER DIALOG WEG IST und die History wieder der Seite gehoert:
    // er gibt beim Schliessen seinen Marker per `history.back()` zurueck. Eine Auswahl davor schriebe `?open=` auf den
    // Marker-Eintrag, und das `back()` truege die alte Adresse wieder herein
    // (gemessen: rechts die neue Aufgabe, in der Adresse die alte). Und die
    // Zeile zieht so ein, wenn man sie sieht, nicht hinter dem Dialog.
    if (!taskId && savedTaskId) {
      whenModalClosed()
        .then(() => whenHistorySettled())
        .then(() => {
          // Kann die Gruppe aufklappen und dabei die Liste noch einmal zeichnen.
          revealCreatedTask(container, savedTaskId);
          refocusAfterRender();
        });
    }
  } catch (err) {
    // Die Aufgabe gibt es nicht mehr (#1909): nichts mehr zu speichern - das
    // Formular geht zu, solange es das offene ist, und die Liste kommt frisch.
    if (taskId && isAlreadyDeleted(err, 'tasks_task_not_found')) {
      showToast(errorSentence(err), 'danger');
      closeModal({ force: true, context: dialog });
      await Promise.resolve(onChanged()).catch(() => {});
      refocusAfterRender();
      return;
    }
    resetSubmit(errorSentence(err));
    btnError(submitBtn);
  }
}

// Ein Teilschritt ist eine gewöhnliche Aufgabe mit parent_task_id, also tragen
// Umbenennen und Löschen die vorhandenen Task-Routen (#748). Bis dahin war der
// einzige Weg zu einem Tippfehler: abhaken und neu tippen.
export async function handleRenameSubtask(id: number | string, currentTitle: string, container: HTMLElement) {
  const title = await promptModal(t('tasks.subtaskRenamePrompt'), currentTitle);
  // Abbruch (null) und "unverändert" gehen beide ohne Request weiter; ein
  // leergeräumtes Feld ist kein gültiger Titel, das meldet promptModal selbst
  // am Feld und bleibt offen (#1607).
  if (!title || title.trim() === currentTitle) return;
  try {
    await api.put(`/tasks/${id}`, { title: title.trim() });
    await reloadAfterSave(() => loadTasks(container));
    refocusAfterRender();
  } catch (err) {
    showToast(errorSentence(err), 'danger');
    await reloadIfTaskGone(err, container);
  }
}

export function handleDeleteSubtask(id: number | string, title: string, container: HTMLElement) {
  // LOESCHEN MIT RUECKWEG STATT RUECKFRAGE (R23 D6, Rest aus S5). Eine
  // Teilaufgabe ist kein Behaelter - nichts haengt an ihr, also keine Kaskade,
  // die eine Rueckfrage rechtfertigte. Wie die Aufgabe selbst: sofort weg,
  // fuenf Sekunden "Rueckgaengig", erst dann der Server. Ausgeblendet wird
  // jede Darstellung der Zeile (Liste und Detailspalte).
  const els = [...container.querySelectorAll<HTMLElement>(`[data-subtask-id="${CSS.escape(String(id))}"]`)];
  // Der Fokus stand auf dem Menue der Zeile, die gleich abtritt: er geht an
  // den Fortschritts-Umschalter der Elternaufgabe, nicht ins Leere.
  const parentToggle = els[0]?.closest('[data-task-id]')?.querySelector<HTMLElement>('[data-action="toggle-subtasks"]');
  for (const el of els) el.hidden = true;
  if (els.some((el) => el.contains(document.activeElement)) || document.activeElement === document.body) parentToggle?.focus();
  scheduleUndoableDelete({
    message: t('common.deletedNamed', { name: title }),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/tasks/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): jemand anderes war schneller.
        if (!isAlreadyDeleted(err, 'tasks_task_not_found')) throw err;
      }
      if (keepalive) return;
      await loadTasks(container);
    },
    restore: (err) => {
      for (const el of els) el.hidden = false;
      if (err) showToast(errorSentence(err), 'danger');
    },
  });
}
