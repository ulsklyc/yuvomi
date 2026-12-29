/**
 * Saving an event from the form.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { getRRuleValues } from '/rrule-ui.ts';
import { closeModal, askOverModal, captureModalContext } from '/components/modal/index.ts';
import { reportFieldError, reportFieldErrors } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t, isDateInputValid, parseTimeInput } from '/i18n.js';
import { isEndBeforeStart } from '/shared/date.ts';
import { calendarOccurrenceMutationTarget, canOverrideCalendarOccurrence, canEditCalendarOccurrence, followingMeansWholeSeries, isLocalRecurringSeries, requestCalendarOccurrenceMutation, requiresWholeSeriesConfirmation, shiftSeriesEnd, shiftSeriesStart } from '/utils/recurrence-scope.ts';
import { eventIconName } from '/utils/event-icon.ts';
import { refresh as refreshReminders } from '/reminders.ts';
import { naiveUtc } from '/utils/reminder-offset.ts';
import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { maxUploadBytes, maxUploadMb } from '/utils/upload-limit.ts';
import { isGone } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { calHooks, state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { colorToSave, mayChangeEvent, readOnly } from './constants.ts';
import { readFileAsDataUrl } from './dates.ts';
import { includesSeries, loadLocalCalendars, reloadCalendarEventsOnly } from './data.ts';
import { eventEndFromForm, eventStartFromForm, eventTimeBaselines, eventTimesUntouched, keepsStoredInstant, occurrenceReminderOffsets, reminderList, reminderRowFromReminder, reminderRowsFromForm, reminderRowsUnchanged, reminderTimesFromRows } from './reminders.ts';
import type { CalendarReminder, ReminderEvent } from './reminders.ts';
import { givesIcloudRemovalUp, populateLocalCalendarSelect, storedSyncTarget, syncLocalCalendarUploadHint, wantsIcloudRemoval } from './sync-targets.ts';
import { calendarSaveErrorMessage, confirmCalendarOverrideOrphans, confirmLocalWholeSeriesEdit, eventFormChanged, eventGone, hostedHere, notifyAwayChanged, recurringScopeChoice, reloadEventsAfterGone, seriesEndConflict } from './series-scope.ts';
import type { ApiErrorLike, AttachmentState, RecurringScope } from './series-scope.ts';
import { showToast } from '/utils/toast-show.ts';

/** The save button back to its label, for another try. */
function releaseSaveButton(saveBtn: HTMLButtonElement, mode: 'create' | 'edit') {
  saveBtn.disabled    = false;
  saveBtn.textContent = mode === 'edit' ? t('common.save') : t('common.add');
}

/**
 * The reminders of an edit that left the times alone: they keep the series
 * start they hang on (#1958), or null when the event has no such anchor.
 */
function untouchedReminderAnchor(event: ReminderEvent, existingReminder: CalendarReminder | CalendarReminder[] | null) {
  if (!event.reminder_anchor_start) return null;
  return {
    anchorStart: event.reminder_anchor_start,
    storedAts: reminderList(existingReminder).map((reminder) => naiveUtc(reminder.remind_at)),
  };
}

/** After the reload that follows a write that changes how a series expands (#532). */
function keepSeriesWithoutFreshReload(createdSeries: CalendarEvent | null, reload: unknown) {
  // Scheitert das Neuladen oder kommt es aus dem Cache, kennt der Zustand
  // die neue Serie nicht. Dann steht sie wie vor dem Neuladen als
  // Stammzeile an ihrem Beginn - lieber dort als gar nicht, bis die
  // naechste Navigation die Vorkommen holt.
  if (createdSeries && !(reload as { fresh: boolean }).fresh && !includesSeries(state.events, createdSeries.id)) {
    state.events.push(createdSeries);
  }
}

/** The attachment the form picked, as the request carries it. */
async function readAttachmentPayload(file: File) {
  return {
    name: file.name,
    mime: file.type || 'application/octet-stream',
    size: file.size,
    data: await readFileAsDataUrl(file),
  };
}

/**
 * The value of the sync target picker (`google:<id>`, `caldav:<account>|<url>`,
 * `outlook:<account>|<id>`, or empty for local only) as the five request fields.
 */
function syncTargetFields(syncTargetValue: string) {
  let target_google_calendar_id: string | null = null;
  let target_caldav_account_id: number | null = null;
  let target_caldav_calendar_url: string | null = null;
  let target_outlook_account_id: number | null = null;
  let target_outlook_calendar_id: string | null = null;

  if (syncTargetValue.startsWith('google:')) {
    target_google_calendar_id = syncTargetValue.slice('google:'.length);
  } else if (syncTargetValue.startsWith('caldav:')) {
    const [accountId, calendarUrl] = syncTargetValue.slice('caldav:'.length).split('|');
    if (accountId && calendarUrl) {
      target_caldav_account_id = parseInt(accountId, 10);
      target_caldav_calendar_url = calendarUrl;
    }
  } else if (syncTargetValue.startsWith('outlook:')) {
    const [accountId, calendarId] = syncTargetValue.slice('outlook:'.length).split('|');
    if (accountId && calendarId) {
      target_outlook_account_id = parseInt(accountId, 10);
      target_outlook_calendar_id = calendarId;
    }
  }
  return { target_google_calendar_id, target_caldav_account_id, target_caldav_calendar_url, target_outlook_account_id, target_outlook_calendar_id };
}

/** The attachment fields of the request: a new file, its removal, or none. */
function attachmentFields(title: string, attachmentPayload: Awaited<ReturnType<typeof readAttachmentPayload>> | null, attachmentState: AttachmentState | null): Record<string, unknown> {
  if (attachmentPayload) {
    return {
      attachment_name: attachmentPayload.name,
      attachment_mime: attachmentPayload.mime,
      attachment_size: attachmentPayload.size,
      attachment_data: attachmentPayload.data,
      document_folder_name: t('documents.calendarItemsFolder'),
      document_name: t('calendar.attachmentDocumentName', { title, name: attachmentPayload.name }),
      document_description: t('calendar.attachmentDocumentDescription', { title }),
    };
  }
  if (attachmentState?.changed && attachmentState.removed) return { remove_attachment: true };
  return {};
}

/** Replaces the event's reminders with these times; none deletes them. */
async function writeEventReminders(savedEventId: number | string, remindAts: string[]) {
  if (remindAts.length) {
    await api.put(`/reminders?entity_type=event&entity_id=${savedEventId}`, { remind_ats: remindAts });
  } else {
    await api.delete(`/reminders?entity_type=event&entity_id=${savedEventId}`).catch(() => {});
  }
}

/**
 * Writes the reminders and keeps the bell of the lists (`has_reminder`) true to
 * them. The bell came with the event from the server, the reminders are only
 * written now. A single event knows what was just saved. At which occurrence of
 * a series the bell stands, the server decides: true when the calendar must
 * reload for that, which it must as soon as reminders are or were involved.
 */
async function saveEventReminders(savedEventId: number | string, remindAts: string[], existingReminder: CalendarReminder | CalendarReminder[] | null): Promise<boolean> {
  await writeEventReminders(savedEventId, remindAts);
  const inState = state.events.filter((e) => e.id === savedEventId);
  if (inState.length === 1 && !inState[0].recurrence_rule && !inState[0].is_recurring_instance) {
    inState[0].has_reminder = remindAts.length > 0;
    return false;
  }
  return remindAts.length > 0 || reminderList(existingReminder).length > 0;
}

/**
 * A save that failed: the message, the button back, and for a vanished event
 * or calendar the state the calendar shows now.
 */
async function handleSaveError(err: ApiErrorLike, { overlay, mode, event, saveBtn, dialog }: { overlay: HTMLElement; mode: 'create' | 'edit'; event: ReminderEvent | null; saveBtn: HTMLButtonElement; dialog: ReturnType<typeof captureModalContext> }) {
  // Server-Validierungsmeldung bevorzugen, sonst lokalisierter Fallback; der
  // rohe err.message-Text (Netzwerk/JS) wird nie gezeigt. Das Modal bleibt offen
  // und der Button reaktiviert - die Eingaben des Nutzers bleiben erhalten.
  showToast(calendarSaveErrorMessage(err), 'danger');
  releaseSaveButton(saveBtn, mode);
  if (eventGone(err)) {
    // Den Termin gibt es nicht mehr: nichts mehr zu speichern, der Dialog
    // schliesst, und der Kalender zeigt den aktuellen Stand (#1909).
    closeModal({ force: true, context: dialog });
    if (await reloadEventsAfterGone()) {
      calHooks.renderView!();
      refocusAfterRender();
    }
  } else if (isGone(err) && err.data!.reason === 'calendar_selected_calendar_not_found') {
    // Der gewaehlte Kalender wurde inzwischen geloescht: der Dialog bleibt
    // mit allen Eingaben offen und bietet die aktuellen Kalender an.
    await loadLocalCalendars();
    populateLocalCalendarSelect(overlay.querySelector<HTMLSelectElement>('#event-local-calendar'), event);
    syncLocalCalendarUploadHint(overlay);
  }
}

/**
 * Aus iCloud entfernt, geht der Termin nur zu einem Ziel, das jemand in diesem
 * Dialog gewaehlt hat. Ein frueher gespeichertes ruhte bisher an ihm.
 */
function syncFieldsToSend(overlay: HTMLElement, event: ReminderEvent | null, targets: ReturnType<typeof syncTargetFields>) {
  if (givesIcloudRemovalUp(overlay, event)) return { remove_from_icloud: false, ...targets };
  if (!wantsIcloudRemoval(overlay)) return targets;
  const chosen = overlay.querySelector<HTMLSelectElement>('#event-sync-target')?.value || '';
  return { remove_from_icloud: true, ...(chosen === storedSyncTarget(event) ? {} : targets) };
}

export async function saveEvent(overlay: HTMLElement, mode: 'create' | 'edit', event: ReminderEvent | null, existingReminder: CalendarReminder | CalendarReminder[] | null = null, attachmentState: AttachmentState | null = null) {
  // Dasselbe wie in handleFormSubmit der Aufgabenseite: das Formular steht bei
  // `calendar: read` nicht offen, aber ein Dialog kann es gewesen sein, als die
  // Rechte wechselten.
  if (readOnly()) return;
  if (mode === 'edit' && event && !mayChangeEvent(event)) return;
  // Geschlossen wird nur DIESER Dialog: kommt die Antwort erst, nachdem der
  // Nutzer ihn zugemacht und einen anderen geoeffnet hat, bleibt der andere
  // samt seinen Eingaben offen (#1997). Festgehalten vor jedem await - eine
  // Rueckfrage ueber dem Formular gibt denselben Dialog zurueck.
  const dialog = captureModalContext();
  const eventId = event?.id;
  const saveBtn = overlay.querySelector<HTMLButtonElement>('#modal-save')!;
  const title   = overlay.querySelector<HTMLInputElement>('#modal-title')!.value.trim();

  // Alle Feldfehler auf einmal, Fokus aufs erste im Bild (Critique R19). Bis
  // hierher brach die Pruefung beim ersten ab - ein fehlender Titel verdeckte
  // eine ungueltige Zeit bis zum naechsten Klick. Was aufeinander aufbaut
  // (Ende vor Beginn braucht gueltige Daten), wird erst gefragt, wenn die
  // Grundlage steht.
  const fieldErrors: Array<[Element | null | undefined, string]> = [];
  if (!title) {
    // Fehler am Ort des Geschehens statt als Toast unten links (Critique P1):
    // Meldung unterm Feld, Fehler-Rahmen, Fokus + Scroll aufs Feld.
    fieldErrors.push([overlay.querySelector('#modal-title'), t('calendar.titleRequired')]);
  }

  const allday  = overlay.querySelector<HTMLInputElement>('#modal-allday')!.checked;
  const color   = colorToSave(overlay.querySelector<HTMLElement>('.color-swatch--active')?.dataset.color, event);
  const icon    = eventIconName(overlay.querySelector<HTMLInputElement>('#modal-icon')?.value);
  const location    = overlay.querySelector<HTMLInputElement>('#modal-location')!.value.trim() || null;
  const assigned_to = getSelectedUserIds(overlay, 'cal_assigned');
  const description = overlay.querySelector<HTMLTextAreaElement>('#modal-description')!.value.trim() || null;

  let start_datetime, end_datetime;
  let timeInvalid = false;

  if (allday) {
    start_datetime = eventStartFromForm(overlay);
    end_datetime   = eventEndFromForm(overlay);
  } else {
    const stRaw = overlay.querySelector<HTMLInputElement>('#modal-start-time')!.value;
    const st = parseTimeInput(stRaw);
    const etRaw = overlay.querySelector<HTMLInputElement>('#modal-end-time')!.value;
    const et = parseTimeInput(etRaw);
    if (stRaw && !st) fieldErrors.push([overlay.querySelector('#modal-start-time'), t('calendar.invalidDate')]);
    if (etRaw && !et) fieldErrors.push([overlay.querySelector('#modal-end-time'), t('calendar.invalidDate')]);
    timeInvalid = Boolean((stRaw && !st) || (etRaw && !et));
    // Dieselbe Zusammensetzung, mit der die Erinnerungszeilen den Beginn im
    // Dialog verfolgen - zwei Schreibweisen koennten auseinanderlaufen.
    start_datetime = eventStartFromForm(overlay);
    end_datetime   = eventEndFromForm(overlay);
  }

  const visibleDateFields = allday
    ? ['#modal-allday-start', '#modal-allday-end']
    : ['#modal-start-date', '#modal-end-date'];
  const invalidDateFields = visibleDateFields.filter((selector) => !isDateInputValid(overlay.querySelector<HTMLInputElement>(selector)?.value));
  for (const selector of invalidDateFields) fieldErrors.push([overlay.querySelector(selector), t('calendar.invalidDate')]);
  // The start the user sees decides, not the composed value: all-day falls back to
  // the hidden timed field, and an empty date with a time still reads `T09:00` (#3714).
  const startMissing = !overlay.querySelector<HTMLInputElement>(visibleDateFields[0])?.value?.trim();
  if (startMissing) fieldErrors.push([overlay.querySelector(visibleDateFields[0]), t('calendar.invalidDate')]);
  const datesValid = Boolean(start_datetime) && !startMissing && !invalidDateFields.length && !timeInvalid;
  if (datesValid && isEndBeforeStart(start_datetime, end_datetime)) {
    // Der Fehler klebt am Feld, das ihn verursacht: liegt schon das Enddatum
    // vor dem Startdatum, am Datums-Feld; sonst (gleicher Tag, Zeit davor)
    // an der Endzeit.
    const endsOnEarlierDay = String(end_datetime).slice(0, 10) < String(start_datetime).slice(0, 10);
    const endField = (allday ? overlay.querySelector('#modal-allday-end') : null)
      ?? (endsOnEarlierDay ? overlay.querySelector('#modal-end-date') : null)
      ?? (overlay.querySelector<HTMLInputElement>('#modal-end-time')?.value ? overlay.querySelector('#modal-end-time') : null)
      ?? overlay.querySelector('#modal-end-date');
    fieldErrors.push([endField, t('calendar.endBeforeStart')]);
  }

  // EIN SERIENENDE VOR DEM START (#1607). Geprueft wurde am Ende-Feld bisher
  // nur, ob das Datum gueltig ist - "taeglich, bis 30.09." an einem 2. Oktober
  // ging durch, der Server speicherte es, und die Serie fand nie statt.
  // Gefragt wird nur, wenn dieses Speichern Regel oder Starttag aendert: eine
  // eingelesene Serie, die schon so dasteht, bleibt bearbeitbar (der Server
  // zieht dieselbe Grenze, `serieBeruehrt` in routes/calendar/crud/events.ts).
  if (datesValid && seriesEndConflict(mode, event, getRRuleValues(overlay, 'event').recurrence_rule, start_datetime)) {
    fieldErrors.push([overlay.querySelector('#event-rrule-until'), t('calendar.recurrenceEndBeforeStart')]);
  }
  if (reportFieldErrors(fieldErrors)) return;

  // Ein Anhang ueber der Grenze ist kein Fehlschlag des Speicherns, sondern
  // eine Eingabe, die nicht durchgeht: Satz und Abbruch VOR jeder Rueckfrage
  // und Anfrage. Im try geworfen, ueberschrieb ihn das allgemeine catch.
  const attachmentFile = overlay.querySelector<HTMLInputElement>('#modal-attachment')?.files?.[0];
  if (attachmentFile && attachmentFile.size > maxUploadBytes()) {
    showToast(t('calendar.attachmentTooLarge', { size: maxUploadMb() }), 'danger');
    return;
  }

  if (mode === 'edit'
      && requiresWholeSeriesConfirmation(event)
      && !await confirmLocalWholeSeriesEdit(event!)) return;

  // WOFUER DIE AENDERUNG GILT, FRAGT ERST DAS SPEICHERN (#1284). Bis dahin
  // stand „Gilt für" als Auswahl unter den Wiederholungsfeldern, vorbelegt mit
  // „Nur diesen Termin". Wer oben eine Person anhakte und speicherte, sah sie
  // nicht - und die Person hing an genau einem Termin, alle anderen blieben
  // ohne. Jetzt kommt die Frage im Moment des Speicherns, als drei Knoepfe ohne
  // Vorauswahl; Abbrechen fuehrt zurueck ins Formular, ohne etwas zu senden.
  // Keine Frage, wo es keine gibt: ohne Aenderung schliesst das Speichern nur.
  // Einzeltermine und Serien aus anderen Kalendern kommen hier nie an - sie
  // speichern wie bisher die ganze Reihe.
  let occurrenceScope: RecurringScope = 'series';
  if (mode === 'edit' && isLocalRecurringSeries(event) && canEditCalendarOccurrence(event)) {
    if (!eventFormChanged(overlay, attachmentState)) {
      closeModal({ force: true, context: dialog });
      return;
    }
    const localSelect = overlay.querySelector<HTMLSelectElement>('#event-local-calendar');
    const calendarChanged = localSelect && !localSelect.disabled
      && Number(localSelect.value) !== Number(event!.local_calendar_id);
    const choice = await askOverModal(() => recurringScopeChoice({ action: 'save', event, allowOccurrence: !calendarChanged }));
    if (!choice) return;
    occurrenceScope = choice;
  }

  saveBtn.disabled    = true;
  saveBtn.textContent = '…';

  try {
    const rrule = getRRuleValues(overlay, 'event');
    if (!rrule.valid_until) {
      reportFieldError(overlay.querySelector('#event-rrule-until'), t('calendar.invalidDate'));
      releaseSaveButton(saveBtn, mode);
      return;
    }
    const attachmentPayload = attachmentFile ? await readAttachmentPayload(attachmentFile) : null;
    // Extract sync target (unified Google + CalDAV + Outlook picker)
    const targets = syncTargetFields(overlay.querySelector<HTMLSelectElement>('#event-sync-target')?.value || '');

    const body: Record<string, unknown> = {
      title, description, start_datetime, end_datetime,
      all_day: !!allday,
      location, color, icon, assigned_to,
      local_calendar_id: (targets.target_google_calendar_id || targets.target_caldav_account_id) ? undefined
        : Number(overlay.querySelector<HTMLSelectElement>('#event-local-calendar')?.value) || undefined,
      visibility: overlay.querySelector<HTMLSelectElement>('#modal-visibility')?.value || 'all',
      countdown: !!overlay.querySelector<HTMLInputElement>('#modal-countdown')?.checked,
      is_marker: !!overlay.querySelector<HTMLInputElement>('#modal-marker')?.checked,
      recurrence_rule: rrule.recurrence_rule,
      ...syncFieldsToSend(overlay, event, targets),
      ...attachmentFields(title, attachmentPayload, attachmentState),
    };

    // Die Zeilen, nicht schon die Vorlaeufe: eine Zeile nach dem Beginn hat
    // keinen Vorlauf, sondern einen gespeicherten Zeitpunkt (#1260). Was
    // daraus wird, haengt am Schreibweg weiter unten.
    const reminderForm = reminderRowsFromForm(overlay);
    let savedEventId = eventId;
    let remindersHandledAtomically = false;
    // Start, an dem die Erinnerungs-Offsets ausgerichtet werden. Für „ganze Serie"
    // wird das auf den (evtl. verschobenen) Master-Start umgestellt (#532).
    let reminderBaseStart = start_datetime;
    let untouchedReminders: { anchorStart: string; storedAts: Array<string | null> } | null = null;
    // Serien-Scopes ändern die Expansion (Split/EXDATE): danach den sichtbaren
    // Bereich neu laden, damit der Server korrekt expandiert (#532).
    let reloadAfter = false;
    let createdSeries: CalendarEvent | null = null;

    if (mode === 'create') {
      const res = await api.post('/calendar', body);
      // Eine neue Serie ist erst nach der Expansion des Servers darstellbar:
      // die Antwort ist die Stammzeile, und ihr Beginn muss kein Vorkommen sein
      // (Beginn 15., BYMONTHDAY=-1 -> erstes Vorkommen am Monatsletzten). Sie
      // anzuhaengen zeigte einen Chip auf einem Tag ohne Termin und keines der
      // echten Vorkommen, bis zur naechsten Navigation.
      if (body.recurrence_rule) {
        reloadAfter = true;
        createdSeries = res.data;
      } else {
        state.events.push(res.data);
      }
      savedEventId = res.data?.id;
    } else {
      const localRecurring = isLocalRecurringSeries(event);
      const canOverrideOccurrence = canOverrideCalendarOccurrence(event);
      let scope = occurrenceScope;
      if (scope === 'this') delete body.local_calendar_id;
      if (!canOverrideOccurrence && scope === 'following' && followingMeansWholeSeries(event)) scope = 'series';
      if (localRecurring && canEditCalendarOccurrence(event) && (scope === 'this' || scope === 'following')) {
        const target = calendarOccurrenceMutationTarget(event, scope);
        // DIESE ENDPUNKTE KENNEN NUR VORLAEUFE (#1260). Eine Zeile nach dem
        // Beginn hat keinen, und der Server nimmt keinen negativen an. Steht der
        // Abschnitt noch so da, wie er aufging, schickt das Speichern gar keine
        // Vorlaeufe mit (null): der Server laesst die Erinnerungen dann, wie
        // sie sind - eine geerbte bleibt beim Serienbeginn, eine eigene zieht
        // mit dem Vorkommen mit wie seit #975. Hat jemand daneben etwas
        // geaendert, liesse sich das nur speichern, indem die Zeile nach dem
        // Beginn verschoben oder verworfen wird; das entscheidet niemand fuer
        // ihn. Er bekommt die Meldung an der Zeile. Die Frage nach der
        // Reichweite ist dann schon beantwortet und zu (#1284), das Formular
        // steht wieder offen - die Meldung trifft also die Zeile, nicht den
        // Dialog darueber.
        const reminderOffsets = occurrenceReminderOffsets(reminderForm.rows, reminderForm.enabled);
        if (reminderOffsets === null && canOverrideOccurrence && target.carriesReminderOffsets
            && !reminderRowsUnchanged(reminderForm, reminderList(existingReminder)
              .map((rem) => reminderRowFromReminder(event, rem)))) {
          const blocked = reminderForm.rows.find(keepsStoredInstant);
          reportFieldError(blocked?.select, t('reminders.afterStartNeedsLeadTime'));
          releaseSaveButton(saveBtn, mode);
          return;
        }
        const res = await requestCalendarOccurrenceMutation({
          api,
          event,
          scope,
          body,
          reminderOffsets,
          confirmCount: confirmCalendarOverrideOrphans,
        });
        if (!res) {
          releaseSaveButton(saveBtn, mode);
          return;
        }
        savedEventId = res.data?.id;
        remindersHandledAtomically = canOverrideOccurrence && target.carriesReminderOffsets;
        reloadAfter = true;
      } else {
        let seriesBody = body;
        let savePath = `/calendar/${eventId}`;
        if (localRecurring) {
          const target = calendarOccurrenceMutationTarget(event, 'series');
          const master  = (await api.get(target.path)).data;
          const allDay  = !!body.all_day;
          const newStart = shiftSeriesStart(master.start_datetime, event!.start_datetime, start_datetime, allDay, rrule.recurrence_rule, master.recurrence_rule, master.tzid);
          const newEnd   = shiftSeriesEnd(newStart, eventTimeBaselines.get(overlay), { allDay, start: start_datetime, end: end_datetime }, master);
          seriesBody = { ...body, start_datetime: newStart, end_datetime: newEnd };
          savePath = target.path;
          reminderBaseStart = newStart;
          reloadAfter = true;
        } else if (eventTimesUntouched(overlay)) {
          // EINE ZEIT, DIE NIEMAND ANGEFASST HAT, GEHT NICHT MIT (#1958). Das
          // Formular zeigt einen Instant (`14:00:00Z`) in der Anzeigezone und
          // schickt ihn als nackte Ziffern zurueck; die Route deutet die in der
          // Haushaltszone. Ohne gesetzte Haushaltszone ist die Anzeigezone die
          // des Browsers, die Haushaltszone die des Servers - und ein reiner
          // Titel-Edit verschob den Termin um ihren Abstand. Fehlen Beginn und
          // Ende, behaelt die Route die gespeicherten Werte (COALESCE). Beide
          // fallen nur ZUSAMMEN weg: wer eines anfasst, schickt beide, damit
          // eine Zeile nie zwei Speicherformen traegt.
          seriesBody = { ...body };
          delete seriesBody.start_datetime;
          delete seriesBody.end_datetime;
          // Damit bleibt auch der Serienbeginn, wie er ist: eine unveraenderte
          // Erinnerung darf nicht auf das geoeffnete Vorkommen rutschen.
          untouchedReminders = untouchedReminderAnchor(event!, existingReminder);
        }
        const res = localRecurring
          ? await requestCalendarOccurrenceMutation({
              api,
              event,
              scope: 'series',
              body: seriesBody,
              confirmCount: confirmCalendarOverrideOrphans,
            })
          : await api.put(savePath, seriesBody);
        if (!res) {
          releaseSaveButton(saveBtn, mode);
          return;
        }
        savedEventId = res.data?.id;
        const idx = state.events.findIndex((e) => e.id === eventId);
        if (idx !== -1) state.events[idx] = res.data;
        // Verlaesst eine Serie iCloud, aendern sich ihre Vorkommen mit, auch wenn sie nun doch bleibt.
        if (body.remove_from_icloud || event?.icloud_removal_pending || event?.icloud_removal_refused) reloadAfter = true;
      }
    }

    // Einzeltermine und ganze Serien behalten ihren etablierten Reminder-Pfad.
    // Occurrence- und Split-Endpunkte schreiben die Offsets in derselben
    // Transaktion wie Ersatzzeile, EXDATE und Reparenting.
    if (savedEventId && !remindersHandledAtomically) {
      if (await saveEventReminders(savedEventId, reminderTimesFromRows(reminderForm.rows, reminderBaseStart, reminderForm.enabled, untouchedReminders), existingReminder)) reloadAfter = true;
    }
    if (savedEventId) refreshReminders();

    // Ueber einer fremden Seite (openEventById) gibt es keine Ansicht, die
    // neu zu laden waere: die Seite darunter frischt sich selbst auf.
    const hosted = hostedHere();
    if (reloadAfter && hosted) keepSeriesWithoutFreshReload(createdSeries, await reloadAfterSave(() => reloadCalendarEventsOnly()));

    // Angehaengt oder an alter Stelle ersetzt steht der Termin sonst am Ende
    // seines Tages: die Tageslisten folgen der Reihenfolge von state.events,
    // die nur der Server sortiert hatte (ORDER BY start_datetime und danach
    // localeCompare in expandAndResolveEventRows). Gleicher Schluessel wie dort.
    state.events.sort((a, b) => String(a.start_datetime).localeCompare(String(b.start_datetime)));

    closeModal({ force: true, context: dialog });
    if (hosted) calHooks.renderView!({ endSearch: true });
    else await notifyAwayChanged();
    showToast(mode === 'create' ? t('calendar.createdToast') : t('calendar.savedToast'), 'success');
  } catch (err) {
    await handleSaveError(err as ApiErrorLike, { overlay, mode, event, saveBtn, dialog });
  }
}
