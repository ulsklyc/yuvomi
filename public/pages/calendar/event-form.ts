/**
 * The event form (create and edit).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { renderRRuleFields, bindRRuleEvents } from '/rrule-ui.ts';
import { openModal as openSharedModal, closeModal, dialogInitialFocus } from '/components/modal/index.ts';
import { wireBlurValidation } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { advancedSection } from '/components/modal/advanced-section.ts';
import { t, getLocale, formatDateInput, parseDateInput, isDateInputValid, formatTimeInput, parseTimeInput } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.ts';
import { shiftEndDateKey } from '/shared/date.ts';
import { requiresWholeSeriesConfirmation, isLocalRecurringSeries } from '/utils/recurrence-scope.ts';
import { colorPickerHtml, wireColorPicker } from '/utils/color-picker.ts';
import { eventIconName, eventIconHtml } from '/utils/event-icon.ts';
import { renderUserMultiSelect, getSelectedUserIds, bindUserMultiSelect } from '/components/user-multi-select.ts';
import { withChosenPeople } from '/utils/people-picker.ts';
import { othersCanRead } from '/utils/household.ts';
// See the note on this import in ./reminders.ts.
import { formSwitchRowHtml, toggleRowHtml } from '/components/toggle-row.ts';
import { assigneeSyncTarget, copiedSyncTarget } from '/shared/sync-target.ts';
import { hasExplicitZone, isValidTimeZone, nowFields, wallInZone } from '/shared/timezone.ts';
import { OPENDOCUMENT_EXTENSIONS, OPENDOCUMENT_TYPES } from '/shared/opendocument.ts';
import { holdDocumentAttachStyle } from '/components/document-attach.ts';
import { pathAccess } from '/utils/module-access.ts';
import { state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { COLOR_INHERIT, EVENT_COLOR_NAMES, mayChangeEvent, pickerColors, readOnly } from './constants.ts';
import { openIconPickerDialog } from './icon-picker.ts';
import { attachmentPreviewHtml, eventIconElement, hasAttachment, localDate, localTime, pad, readDateInput, selectedAttachmentLabel, timeToMinutes } from './dates.ts';
import { addDurationToDateTime } from './time-text.ts';
import { eventTimeBaselines, eventTimesFromForm, eventTimesUntouched, renderCalendarReminderSection, wireReminderRows } from './reminders.ts';
import type { CalendarReminder } from './reminders.ts';
import { applyDefaultSyncTarget, canLeaveIcloud, landsInLocalCalendar, loadSyncTargets, populateLocalCalendarSelect, syncLocalCalendarUploadHint, wireLocalCalendarUploadHint } from './sync-targets.ts';
import { newEventStartValues, wireCalendarPresets } from './calendar-presets.ts';
import { eventFormBaselines, readEventFormState, rememberEventFormField } from './series-scope.ts';
import { saveEvent } from './event-save.ts';
import { requestDeleteEvent } from './event-delete.ts';
import { navigate } from '/shell/navigation.ts';
import { quickAddHintText, wireQuickAddProposal } from '/utils/quick-add/ui.ts';

/** The event fields the form and the detail view read beyond CalendarEvent (state.ts does not list them). */
export interface CalendarEventDetail extends CalendarEvent {
  location?: string | null;
  visibility?: 'all' | 'assignees' | 'private' | null;
  tzid?: string | null;
  countdown?: boolean | 0 | 1;
  is_marker?: boolean | 0 | 1;
  user_modified?: 0 | 1;
  creator_name?: string | null;
  assigned_name?: string | null;
  attachment_size?: number | null;
  attachment_locked?: boolean;
  /** Where the event goes besides `target_google_calendar_id` and the CalDAV account. */
  target_caldav_calendar_url?: string | null;
  target_outlook_account_id?: number | null;
  target_outlook_calendar_id?: string | null;
  /** The CalDAV account a synced event came from. */
  caldav_account_id?: number | null;
}


// --------------------------------------------------------
// Event-Modal (Erstellen / Bearbeiten)
// --------------------------------------------------------

// Zwei Hinweise an der Sichtbarkeit, beide warnen nur und aendern nichts:
// - „Nur Zugewiesene" ohne Person: dann sieht faktisch nur der Ersteller den
//   Termin (#474 Guard).
// - „Nur ich" mit mindestens einer anderen Person als dem Ersteller: die Zugewiesenen sehen den Termin
//   nicht. Die Kombination bleibt erlaubt und die
//   Zuweisung stehen - Bestandsdaten und API-Clients fuehren sie.
export function wireVisibilityWarning(panel: HTMLElement, selectSel: string, msName: string, warnSel: string, privateWarnSel: string, creatorId: number | null = null) {
  const select = panel.querySelector<HTMLSelectElement>(selectSel);
  const warn   = panel.querySelector<HTMLElement>(warnSel);
  if (!select || !warn) return;
  const privateWarn = privateWarnSel ? panel.querySelector<HTMLElement>(privateWarnSel) : null;
  const ms = panel.querySelector(`.user-ms[data-ms-name="${msName}"]`);
  const update = () => {
    const ids = getSelectedUserIds(panel, msName).map(Number);
    warn.hidden = !(select.value === 'assignees' && ids.length === 0);
    // Wer den Eintrag angelegt hat, sieht ihn auch als „Nur ich": gezaehlt
    // werden nur die anderen. Massgeblich ist `created_by` des Eintrags, nicht
    // wer ihn gerade bearbeitet; ein neuer gehoert dem angemeldeten Konto.
    const others = creatorId == null ? ids : ids.filter((id) => id !== Number(creatorId));
    if (privateWarn) privateWarn.hidden = !(select.value === 'private' && others.length > 0);
    // Die Sichtbarkeit steht unter „Weitere Einstellungen". Wer oben die
    // letzte Person abwaehlt oder die erste zuweist, bekommt die Warnung sonst
    // in einem geschlossenen <details> - aufklappen, nie zuklappen (wie die
    // Hinweise der Zielwahl).
    const shown = [warn, privateWarn].find((el) => el && !el.hidden);
    shown?.closest('details')?.setAttribute('open', '');
  };
  select.addEventListener('change', update);
  ms?.addEventListener('click', () => setTimeout(update, 0));
  update();
}

export function openEventModal({ mode, event = null, date = null, reminder = null, time = null, assign }: { mode: 'create' | 'edit'; event?: CalendarEventDetail | null; date?: string | null; reminder?: CalendarReminder[] | null; time?: string | null; assign?: number[] }) {
  // DER LETZTE RIEGEL VOR DEM FORMULAR. Es gibt sieben Wege hierher - Kopfknopf,
  // FAB, Doppelklick oder langer Druck in eine leere Stunde der Wochen- und der
  // Tagesansicht (wireTimeGridCreate), zwei Leerzustands-CTAs und der
  // Bearbeiten-Weg der Detailansicht. Sie alle
  // einzeln zu sperren waere sechs Chancen, eine zu vergessen; der siebte Weg,
  // der morgen dazukommt, findet den Riegel hier ohnehin.
  if (readOnly()) return;
  if (mode === 'edit' && event && !mayChangeEvent(event)) return;
  if (mode === 'edit' && event?.housekeeping_visit_id) {
    navigate(`/housekeeping?editVisit=${event.housekeeping_visit_id}`);
    return;
  }
  const isEdit = mode === 'edit';
  // Create passes no event; the builder reads `event` only behind `isEdit`.
  const content = buildEventModalContent({ mode, event: event as CalendarEventDetail, date, reminder, time, assign });

  openSharedModal({
    title: isEdit ? t('calendar.editEvent') : t('calendar.newEvent'),
    content,
    // Erst die Buehne, dann das Formular (modal.js `staged`, Critique R21 a6).
    staged: !isEdit,
    size: 'md',
    // Ein neuer Termin startet weiterhin mit dem Fokus im Titelfeld: Hier ist
    // Tippen die Absicht, hier ist der Autofokus richtig. Bearbeiten holt am
    // Finger keine Tastatur (D4, R23 D13): der Titel des Blatts nimmt ihn.
    initialFocus: dialogInitialFocus(isEdit),
    onSave(panel) { wireEventForm(panel, { mode, event, reminder, assign }); },
  });
}

/**
 * Verdrahtet das Termin-Formular. Eigene Funktion, weil das Formular an zwei
 * Orten entsteht: als eigenes Modal (neuer Termin, Desktop-Bearbeiten) und als
 * zweites Pane der Detailansicht, das erst beim Wechsel gemountet wird.
 */
/**
 * Hat der Termin im Dialog gerade einen Anhang? Ein gewaehlter Name zaehlt, und
 * bis zur ersten Aenderung der gespeicherte. Danach traegt der Knopf
 * "Entfernen" nichts mehr - in der Stufe `read` blieb er sonst allein stehen.
 */
export function hasCurrentAttachment(attachmentState: { name?: string | null; changed?: boolean } | null | undefined, event: CalendarEventDetail | null | undefined) {
  return Boolean(attachmentState?.name) || (!attachmentState?.changed && hasAttachment(event));
}

/**
 * The attachment field of the form: pick, drop or remove a file. Returns the
 * state the save reads (what is attached now, and whether that changed).
 */
function wireEventAttachment(panel: HTMLElement, event: CalendarEventDetail | null) {
  const attachmentInput = panel.querySelector<HTMLInputElement>('#modal-attachment');
  const selectedAttachment = panel.querySelector<HTMLElement>('#modal-selected-attachment');
  const attachmentPreview = panel.querySelector<HTMLElement>('#modal-attachment-preview');
  const removeAttachment = panel.querySelector<HTMLButtonElement>('#modal-remove-attachment');
  const attachmentState = {
    name: event?.attachment_name || null,
    mime: event?.attachment_mime || null,
    size: event?.attachment_size || null,
    changed: false,
    removed: false,
  };

  // Der Entfernen-Knopf folgt dem Zustand auch ohne Ablage (Stufe `read`): nach
  // dem Entfernen blieb er dort sonst allein stehen, weil die Funktion vor ihm
  // zurueckkehrte.
  const syncSelectedAttachment = () => {
    if (removeAttachment) removeAttachment.hidden = !hasCurrentAttachment(attachmentState, event);
    if (!selectedAttachment) return;
    selectedAttachment.hidden = !attachmentState.name;
    selectedAttachment.textContent = attachmentState.name ? selectedAttachmentLabel(attachmentState.name) : '';
  };

  const syncAttachmentSelection = () => {
    if (!selectedAttachment) return;
    const file = attachmentInput!.files?.[0];
    if (file) {
      attachmentState.name = file.name;
      attachmentState.mime = file.type || 'application/octet-stream';
      attachmentState.size = file.size;
      attachmentState.changed = true;
      attachmentState.removed = false;
      selectedAttachment.hidden = false;
      selectedAttachment.textContent = selectedAttachmentLabel(file.name);
      if (removeAttachment) removeAttachment.hidden = false;
      if (attachmentPreview) {
        attachmentPreview.replaceChildren();
        attachmentPreview.hidden = true;
      }
      return;
    }
    syncSelectedAttachment();
  };

  attachmentInput?.addEventListener('change', syncAttachmentSelection);
  removeAttachment?.addEventListener('click', () => {
    if (attachmentInput) attachmentInput.value = '';
    attachmentState.name = null;
    attachmentState.mime = null;
    attachmentState.size = null;
    attachmentState.changed = true;
    attachmentState.removed = true;
    if (attachmentPreview) {
      attachmentPreview.replaceChildren();
      attachmentPreview.hidden = true;
    }
    syncSelectedAttachment();
  });

  const attachmentDropzone = panel.querySelector<HTMLElement>('#modal-attachment-dropzone');
  holdDocumentAttachStyle(attachmentDropzone);
  if (attachmentDropzone && attachmentInput) {
    ['dragenter', 'dragover'].forEach((eventName) => {
      attachmentDropzone.addEventListener(eventName, (dropEvent: Event) => {
        dropEvent.preventDefault();
        attachmentDropzone.classList.add('document-dropzone--active');
      });
    });
    ['dragleave', 'drop'].forEach((eventName) => {
      attachmentDropzone.addEventListener(eventName, (dropEvent: Event) => {
        dropEvent.preventDefault();
        attachmentDropzone.classList.remove('document-dropzone--active');
      });
    });
    attachmentDropzone.addEventListener('drop', (dropEvent: DragEvent) => {
      const file = dropEvent.dataTransfer?.files?.[0];
      if (!file) return;
      const transfer = new DataTransfer();
      transfer.items.add(file);
      attachmentInput.files = transfer.files;
      syncAttachmentSelection();
    });
  }

  syncSelectedAttachment();
  return attachmentState;
}

/**
 * The clock a series' recurrence rule is counted on, matching `occurrenceClock()` on the server (#3920).
 * Where the save sends the times of the form, the server stores them without an offset: the one the start has
 * now no longer counts, the zone of the series stays. That is so for changed times, and always for a series
 * of our own (`shiftSeriesStart()`).
 */
function ruleZoneOf(event: CalendarEventDetail | null | undefined, changed = false): string | null {
  const rewritten = changed || isLocalRecurringSeries(event);
  if (!event || (event.all_day && !rewritten)) return null;
  if (isValidTimeZone(event.tzid)) return event.tzid;
  const start = rewritten ? '' : String(event.start_datetime ?? '');
  if (!hasExplicitZone(start)) return String(event.tzid ?? '').trim() ? 'UTC' : null;
  const offset = /([+-])(\d{2}):?(\d{2})$/.exec(start);
  if (!offset || (offset[2] === '00' && offset[3] === '00')) return 'UTC';
  const fixed = `${offset[1]}${offset[2]}:${offset[3]}`;
  if (isValidTimeZone(fixed)) return fixed;
  const gmt = `Etc/GMT${offset[1] === '+' ? '-' : '+'}${Number(offset[2])}`;
  return offset[3] === '00' && isValidTimeZone(gmt) ? gmt : null;
}

/** The day of the start for the nth weekday: it counts in the zone of the series, where the time can decide it (#2876). */
function ruleDateOf(panel: HTMLElement, zone: string | null | undefined): string {
  if (panel.querySelector<HTMLInputElement>('#modal-allday')?.checked) return readDateInput(panel, '#modal-allday-start');
  const date = readDateInput(panel, '#modal-start-date');
  const time = parseTimeInput(panel.querySelector<HTMLInputElement>('#modal-start-time')?.value ?? '');
  return date && time ? wallInZone(`${date}T${time}`, zone).slice(0, 10) : date;
}

export function wireEventForm(panel: HTMLElement, { mode, event = null, reminder = null, assign }: { mode: 'create' | 'edit'; event?: CalendarEventDetail | null; reminder?: CalendarReminder[] | null; assign?: number[] }) {
  const isEdit = mode === 'edit';
  // Der Wiederholungsbaustein kennt absichtlich keine Feld-IDs des Kalenders.
  // Der Kalender liefert ihm das aktive Startdatum ausdrücklich: bei einem
  // Zeit-Termin aus dem Zeitbereich, bei „ganztägig" aus dessen eigenem Feld.
  // So bleibt die Monatsletzten-Vorschau korrekt, ohne dass ein geteilter
  // Baustein in fremdem DOM nach einem geratenen Selektor sucht (#975).
  const recurrenceBinding = bindRRuleEvents(panel, 'event', {
    expandsFromStart: true,
    getStartDate: () => readDateInput(
      panel,
      panel.querySelector<HTMLInputElement>('#modal-allday')?.checked ? '#modal-allday-start' : '#modal-start-date',
    ),
    // Asked for the first time while the form is being wired: nothing is touched yet.
    getRuleDate: () => ruleDateOf(panel, ruleZoneOf(isEdit ? event : null, eventTimeBaselines.has(panel) && !eventTimesUntouched(panel))),
  });
  bindUserMultiSelect(panel, 'cal_assigned');
  wireVisibilityWarning(panel, '#modal-visibility', 'cal_assigned', '#modal-visibility-warning', '#modal-visibility-private-warning',
    event?.created_by ?? state.currentUserId);

  // Der Farbwaehler war bis v2.35.0 ausgegraut, sobald jemand zugewiesen war,
  // mit dem Hinweis, die Farbe der Person schlage sie ohnehin. Seit #815 steht
  // die Terminfarbe in resolveEventColor VORN, womit der Hinweis unwahr wurde -
  // die Sperre nahm dem Nutzer eine Wahl ab, um ein Versprechen zu halten, das
  // der Code nicht mehr gab (#856). Sie ist deshalb weg und bleibt weg.
  //
  // Seit #891 ist die Aussage von damals wieder erreichbar, nur als WAHL statt
  // als Sperre: der Erben-Swatch traegt sie, und wer stattdessen eine Farbe
  // waehlt, behaelt sie. Wer der Termin ist, sagt weiterhin der Avatar-Stack.

  // Leerstring = der Erben-Swatch (der Wert im Markup, colorPickerHtml). Ein
  // neuer Termin startet dort, und ein bestehender ohne eigene Farbe steht dort
  // ebenfalls - beides ist seit #891 ein ausdrueckbarer Zustand und nicht mehr
  // der Palettenerste als Notloesung.
  // Farbwahl: Auswahl, ARIA, Pfeiltasten und "Eigene" bringt der Baustein mit.
  wireColorPicker(panel);

  // Ganztägig-Toggle
  const alldayCheck = panel.querySelector<HTMLInputElement>('#modal-allday')!;
  const timeFields  = panel.querySelector<HTMLElement>('#time-fields')!;
  const alldayFields = panel.querySelector<HTMLElement>('#allday-fields')!;
  // The visible dates move along (#3829): each form has its own pair of fields, and the
  // hidden one still holds the dates from before.
  const dateField = (sel: string) => panel.querySelector<HTMLElement & { value: string }>(sel);
  const carryDates = (from: 'allday' | 'timed', to: 'allday' | 'timed') => {
    const pair = { allday: ['#modal-allday-start', '#modal-allday-end'], timed: ['#modal-start-date', '#modal-end-date'] };
    const [start, end] = pair[from].map(dateField);
    const [toStart, toEnd] = pair[to].map(dateField);
    if (!start || !end || !toStart || !toEnd) return;
    if (start.value === toStart.value && end.value === toEnd.value) return;
    if (!start.value || !end.value || !isDateInputValid(start.value) || !isDateInputValid(end.value)) return;
    toStart.value = start.value;
    toStart.dispatchEvent(new Event('change', { bubbles: true }));
    toEnd.value = end.value;
    if (to === 'timed') durationMemory?.datesChanged();
  };
  alldayCheck.addEventListener('change', () => {
    carryDates(alldayCheck.checked ? 'timed' : 'allday', alldayCheck.checked ? 'allday' : 'timed');
    if (alldayCheck.checked) { timeFields.style.display = 'none'; alldayFields.style.display = ''; }
    else                      { timeFields.style.display = '';     alldayFields.style.display = 'none'; }
    recurrenceBinding.refreshStartDate();
  });
  if (event?.all_day) { timeFields.style.display = 'none'; alldayFields.style.display = ''; }

  const iconInput = panel.querySelector<HTMLInputElement>('#modal-icon');
  const iconTrigger = panel.querySelector<HTMLElement>('#modal-icon-trigger');
  const selectIcon = (icon: string) => {
    const nextIcon = eventIconName(icon);
    if (iconInput) iconInput.value = nextIcon;
    if (iconTrigger) {
      iconTrigger.dataset.icon = nextIcon;
      iconTrigger.replaceChildren(eventIconElement(nextIcon, 'event-icon-picker__trigger-icon'));
    }
    if (window.lucide) lucide.createIcons({ el: iconTrigger });
  };

  iconTrigger?.addEventListener('click', () => {
    iconTrigger.setAttribute('aria-expanded', 'true');
    openIconPickerDialog(iconInput?.value || 'calendar', (icon: string) => {
      selectIcon(icon);
      iconTrigger?.setAttribute('aria-expanded', 'false');
      iconTrigger?.focus();
    }, () => {
      iconTrigger?.setAttribute('aria-expanded', 'false');
      iconTrigger?.focus();
    });
  });

  const attachmentState = wireEventAttachment(panel, event);

  // Erinnerungen: Toggle blendet die Zeilenliste ein/aus; „Hinzufügen" und
  // „Entfernen" verwalten mehrere Erinnerungen je Termin (#436). Der Termin
  // reist mit, weil eine Zeile nach dem Beginn gegen dessen Anker neu bewertet
  // wird, sobald jemand den Beginn verschiebt (#1260).
  wireReminderRows(panel, { event });

  // Populate the local calendar destination when several calendars exist.
  populateLocalCalendarSelect(panel.querySelector('#event-local-calendar'), event);
  wireLocalCalendarUploadHint(panel);
  // Personen und Sichtbarkeit aus dem Kalender (#3793), nur beim Anlegen.
  // A copy (#1632) keeps what its original had, so a calendar presets nothing there (#3793).
  const presets = isEdit || event ? null : wireCalendarPresets(panel, { assign });

  // Load unified sync targets (Google + CalDAV)
  const syncTargetSelect = panel.querySelector<HTMLSelectElement>('#event-sync-target');
  if (syncTargetSelect) {
    // Outlook ist der einzige One-way-Push: Aenderungen in Outlook werden beim
    // naechsten Sync ueberschrieben. Der Hinweis gehoert an die Stelle der
    // Zielwahl, nicht nur in die Sync-Einstellungen. Erst nach loadSyncTargets
    // pruefen - die Vorauswahl eines bestehenden Outlook-Ziels setzt das select
    // asynchron.
    const outlookHint = panel.querySelector<HTMLElement>('#event-sync-target-outlook-hint');
    const syncOutlookHint = () => {
      if (outlookHint) outlookHint.hidden = !syncTargetSelect.value.startsWith('outlook:');
      const localSelect = panel.querySelector<HTMLSelectElement>('#event-local-calendar');
      if (localSelect) {
        localSelect.disabled = /^(google|caldav):/.test(syncTargetSelect.value);
        localSelect.closest<HTMLElement>('.form-group')!.hidden = localSelect.disabled;
      }
      // Die iCloud-Zeilen haengen am Ziel (#1927).
      syncLocalCalendarUploadHint(panel);
    };

    // DAS ZIEL FOLGT DER ZUWEISUNG (#1060) - nur beim Anlegen, und nur bis jemand
    // selbst ein Ziel waehlt. Rangfolge: die eigene Wahl im Dialog, dann der
    // Kalender, der die EINE zugewiesene Person als Standard nennt, dann der
    // eigene Standard des Autors (#620). Ein bestehender Termin zieht nie von
    // selbst um: das Verschieben zwischen Kalendern ist ein Vorgang
    // (`outbound_move_to`, #593), keine Feldaenderung.
    const mehrdeutigHint = panel.querySelector<HTMLElement>('#event-sync-target-assignee-hint');
    // Mehrere Zugewiesene waehlen ebenfalls nichts, und der Termin geht an den
    // eigenen Standard. Das geschah still, obwohl der CHANGELOG zu #1060 sagt,
    // der Dialog sage es (#1332). Der Hinweis nennt, was stattdessen gilt.
    const mehrerePersonenHint = panel.querySelector<HTMLElement>('#event-sync-target-several-hint');
    let zielVonHand = false;
    let ziele: Awaited<ReturnType<typeof loadSyncTargets>> | null = null;
    const zielNachZuweisung = () => {
      if (mode !== 'create' || zielVonHand || !ziele) return;
      const { value, ambiguous, severalAssignees } = assigneeSyncTarget(ziele, presets ? presets.peopleForTarget() : getSelectedUserIds(panel, 'cal_assigned'));
      if (mehrdeutigHint) {
        mehrdeutigHint.hidden = !ambiguous;
        // Die Zielwahl steht unter „Weitere Einstellungen", und das ist beim
        // Anlegen zu. Ein Hinweis in einem geschlossenen <details> sagt
        // niemandem etwas - dabei ist er die ganze Antwort darauf, warum hier
        // nicht geraten wird (Review zu #1125). Aufklappen, nie zuklappen: was
        // jemand selbst geoeffnet hat, bleibt offen.
        if (ambiguous) mehrdeutigHint.closest('details')?.setAttribute('open', '');
      }
      const angeboten = Boolean(value) && Array.from(syncTargetSelect.options).some((o) => o.value === value);
      if (angeboten) {
        syncTargetSelect.value = value!;
      } else {
        syncTargetSelect.value = '';
        applyDefaultSyncTarget(syncTargetSelect);
      }
      if (mehrerePersonenHint) {
        mehrerePersonenHint.hidden = !severalAssignees;
        if (severalAssignees) {
          // Erst nach dem Rueckfall lesen: genannt wird das Ziel, das WIRKLICH
          // eingestellt ist - der eigene Standard, oder „Nur lokal speichern",
          // wenn der nicht (mehr) angeboten wird. Der Kalendername kommt vom
          // Anbieter, deshalb textContent.
          const gilt = Array.from(syncTargetSelect.options).find((o) => o.value === syncTargetSelect.value);
          mehrerePersonenHint.textContent = t('calendar.syncTargetNoCalendarForPeople', { target: gilt?.textContent ?? '' });
          mehrerePersonenHint.closest('details')?.setAttribute('open', '');
        }
      }
      syncOutlookHint();
    };
    syncTargetSelect.addEventListener('change', () => {
      // Ein programmatisch gesetzter Wert feuert kein change - das hier ist die Hand.
      zielVonHand = true;
      if (mehrdeutigHint) mehrdeutigHint.hidden = true;
      if (mehrerePersonenHint) mehrerePersonenHint.hidden = true;
      presets?.refresh();
      syncOutlookHint();
    });
    // Einen Tick spaeter lesen: bindUserMultiSelect raeumt "Niemand" im selben change ab.
    panel.querySelector('.user-ms[data-ms-name="cal_assigned"]')
      ?.addEventListener('change', () => setTimeout(zielNachZuweisung, 0));
    // Beim Anlegen ist `event` die Vorlage einer Kopie (#1632): ihr Ziel wird
    // nicht nachgetragen, sondern nur gewaehlt, wenn die Liste es anbietet.
    loadSyncTargets(syncTargetSelect, isEdit ? event : null).then((geladen) => {
      ziele = geladen ?? null;
      if (!isEdit && event && ziele && !zielVonHand) {
        const original = copiedSyncTarget(ziele, event);
        // '' is a choice of its own: "store locally only".
        if (original !== null && Array.from(syncTargetSelect.options).some((o) => o.value === original)) {
          syncTargetSelect.value = original;
          // Wie eine Wahl von Hand: eine neue Zuweisung zieht die Kopie nicht um.
          zielVonHand = true;
        }
      }
      zielNachZuweisung();
      // Wird der eigene Standard nicht (mehr) angeboten, bleibt der Termin doch
      // hier, und die Vorgaben seines Kalenders gelten.
      if (/^(google|caldav):/.test(state.defaultSyncTarget ?? '')) presets?.refresh();
      syncOutlookHint();
      // Das Laden stellt das bestehende Ziel erst jetzt ein (auch ueber eine
      // Wahl hinweg, die schneller war). Das ist der Ausgangsstand, keine
      // Aenderung (#1284).
      rememberEventFormField(panel, syncTargetSelect);
    });
  }

  // Enddatum dem Startdatum nachführen, damit das Verschieben des Starts
  // das Ende nicht davor zurücklässt (Dauer bleibt erhalten).
  const wireDateFollow = (startSel: string, endSel: string) => {
    // Das Feld ist ein <yuvomi-datepicker> mit `value`, kein <input>.
    const startEl = panel.querySelector<HTMLElement & { value: string }>(startSel);
    const endEl   = panel.querySelector<HTMLElement & { value: string }>(endSel);
    if (!startEl || !endEl) return;
    let prevStart = startEl.value;
    startEl.addEventListener('change', () => {
      if (isDateInputValid(startEl.value) && isDateInputValid(endEl.value)) {
        const oldKey = parseDateInput(prevStart);
        const newKey = parseDateInput(startEl.value);
        const endKey = parseDateInput(endEl.value);
        if (oldKey && newKey && endKey) {
          endEl.value = formatDateInput(shiftEndDateKey(oldKey, newKey, endKey));
        }
      }
      prevStart = startEl.value;
    });
  };
  wireDateFollow('#modal-start-date', '#modal-end-date');
  wireDateFollow('#modal-allday-start', '#modal-allday-end');
  // Dynamische Termindauer (#441): das Ende folgt dem Start um die gemerkte
  // Dauer. Ändert der Nutzer das Ende, wird die neue Dauer übernommen und bei
  // der nächsten Start-Änderung angewendet. Nur für Zeit-Termine.
  const durationMemory = wireDurationMemory(panel);
  // After the end has followed: a changed end counts too, see ruleZoneOf().
  for (const id of ['start-date', 'allday-start', 'start-time', 'end-date', 'allday-end', 'end-time']) {
    panel.querySelector(`#modal-${id}`)?.addEventListener('change', recurrenceBinding.refreshStartDate);
  }

  panel.querySelector('#modal-cancel')!.addEventListener('click', closeModal as EventListener);

  panel.querySelector('#modal-delete')?.addEventListener('click', async () => {
    closeModal({ force: true });
    await requestDeleteEvent(event);
    refocusAfterRender();
  });

  const quickAdd = !isEdit
    ? wireQuickAddProposal({
        titleInput: panel.querySelector<HTMLInputElement>('#modal-title'),
        proposalEl: panel.querySelector<HTMLElement>('#modal-quick-add-proposal'),
        focusAfterApply: panel.querySelector<HTMLElement>('#modal-save'),
        fields: ['#modal-allday', '#modal-start-date', '#modal-allday-start', '#modal-start-time',
          '#modal-end-date', '#modal-allday-end', '#modal-end-time'].map((sel) => panel.querySelector<HTMLElement>(sel)),
        applyResult(result) {
          const titleInput = panel.querySelector<HTMLInputElement>('#modal-title');
          if (titleInput) titleInput.value = result.title;
          const setDate = (sel: string, key: string) => {
            const el = panel.querySelector<HTMLElement & { value: string }>(sel);
            if (!el) return;
            el.value = formatDateInput(key);
            el.dispatchEvent(new Event('change', { bubbles: true }));
          };
          if (result.date) {
            setDate('#modal-start-date', result.date);
            setDate('#modal-allday-start', result.date);
          }
          if (result.time) {
            if (alldayCheck.checked) {
              alldayCheck.checked = false;
              alldayCheck.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const startTimeEl = panel.querySelector<HTMLElement & { value: string }>('#modal-start-time');
            if (startTimeEl) {
              startTimeEl.value = formatTimeInput(result.time);
              startTimeEl.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }
        },
      })
    : null;

  panel.querySelector('#modal-save')!.addEventListener('click', () => {
    // A copy brings its date along (#1632): there only Apply sets another one.
    if (!event && quickAdd?.tryApplyOnSubmit()) return;
    return saveEvent(panel, mode, event, reminder, attachmentState);
  });
  // Pflichtfelder melden sich beim Verlassen inline statt erst beim
  // Speichern als ortloser Toast (Critique P1).
  wireBlurValidation(panel);
  if (window.lucide) lucide.createIcons({ el: panel });
  // Der Ausgangsstand, gegen den das Speichern eines Serientermins prueft, ob
  // es ueberhaupt etwas zu fragen gibt (#1284). Als Letztes: alles darueber
  // darf noch Werte setzen, die zum Ausgangsstand gehoeren.
  eventFormBaselines.set(panel, readEventFormState(panel));
  eventTimeBaselines.set(panel, eventTimesFromForm(panel));
}

/**
 * Verdrahtet die dynamische Termindauer (#441) im Event-Modal.
 * - Start-Zeit ändern → Ende = Start + gemerkte Dauer (mit Datums-Übertrag).
 * - Ende-Zeit ändern → gemerkte Dauer = Ende − Start (nur wenn positiv).
 * Wirkt nur auf die Zeit-Felder; „Ganztägig" bleibt unberührt.
 */
function wireDurationMemory(panel: HTMLElement) {
  const startDateEl = panel.querySelector<HTMLElement & { value: string }>('#modal-start-date');
  const startTimeEl = panel.querySelector<HTMLElement & { value: string }>('#modal-start-time');
  const endDateEl   = panel.querySelector<HTMLElement & { value: string }>('#modal-end-date');
  const endTimeEl   = panel.querySelector<HTMLElement & { value: string }>('#modal-end-time');
  if (!startDateEl || !startTimeEl || !endDateEl || !endTimeEl) return null;

  const daysBetween = (fromKey: string, toKey: string) =>
    Math.round((new Date(toKey + 'T00:00:00').getTime() - new Date(fromKey + 'T00:00:00').getTime()) / 86400000);

  const readDuration = () => {
    const sd = parseDateInput(startDateEl.value);
    const st = parseTimeInput(startTimeEl.value);
    const ed = parseDateInput(endDateEl.value);
    const et = parseTimeInput(endTimeEl.value);
    if (!sd || !st || !ed || !et) return null;
    const diff = daysBetween(sd, ed) * 1440 + (timeToMinutes(et) - timeToMinutes(st));
    return diff > 0 ? diff : null;
  };

  // Init: bereits gesetzte Dauer übernehmen, sonst Präferenz-Default.
  let durationMin = readDuration() ?? (state.defaultDuration || 60);

  const followStart = () => {
    const sd = parseDateInput(startDateEl.value);
    const st = parseTimeInput(startTimeEl.value);
    if (!sd || !st) return;
    const next = addDurationToDateTime(sd, st, durationMin);
    endTimeEl.value = formatTimeInput(next.time);
    if (isDateInputValid(endDateEl.value)) endDateEl.value = formatDateInput(next.date);
  };
  startTimeEl.addEventListener('change', followStart);

  endTimeEl.addEventListener('change', () => {
    const dur = readDuration();
    if (dur) durationMin = dur;
  });

  return {
    /** New dates from the all-day form: their span counts, unless the end would lie before the start. */
    datesChanged() {
      const dur = readDuration();
      if (dur) durationMin = dur;
      else followStart();
    },
  };
}

// Neue Termine ohne explizite Uhrzeit starten heute zur nächsten halben
// Stunde: der starre 09:00-Default legte den Start nachmittags in die
// Vergangenheit (Audit A1-18). Andere Tage behalten 09:00 als neutralen
// Start; kippt die Rundung über Mitternacht, ebenfalls.
function defaultNewEventTime(dateStr: string) {
  if (dateStr !== state.today) return '09:00';
  // Auf die naechste halbe Stunde aufrunden - auf den Feldern der Haushaltszone
  // statt auf einem Date, damit der Vorschlag zu der Uhr passt, die daneben im
  // Raster steht. Kippt die Rundung ueber Mitternacht, bleibt es bei 09:00.
  const { hour, minute } = nowFields();
  const rounded = minute <= 30 ? { hour, minute: 30 } : { hour: hour + 1, minute: 0 };
  if (rounded.hour > 23) return '09:00';
  return `${pad(rounded.hour)}:${pad(rounded.minute)}`;
}

/**
 * Das Anhangsfeld im Termin-Dialog. Ein Anhang ist ein Dokument im
 * Dokumente-Modul, das Hochladen also eine ausdrueckliche Uebertragung dorthin
 * (docs/DECISIONS.md, Eintrag 10): die Ablage steht nur, wer dort schreiben darf
 * - der Server verlangt dasselbe (`attachmentUploadRefused()`). Die drei Stufen
 * wie in components/document-attach.ts:
 *   - `write`: Ablage, Vorschau, Entfernen;
 *   - `read`: keine Ablage, ein sichtbarer Anhang bleibt mit Vorschau und
 *     Entfernen (das Loesen legt nichts im Dokumente-Modul an);
 *   - `none`: nichts - der Server nennt den Anhang dann gar nicht (#1358).
 */
function eventAttachmentFieldHtml(event: CalendarEventDetail | null | undefined) {
  const access = pathAccess('/documents');
  if (access === 'none') return '';
  // Ein Anhang, dessen Dokument dieser Betrachter nicht sieht (#1358): der
  // Server sagt nur `attachment_locked`, nichts ueber das Dokument. Stehen
  // bleibt ein klarer Zustand - ohne Ablage und ohne Entfernen, denn beides
  // wuerde der Server abweisen, und ein Ersetzen loeste den Anhang ab.
  if (event?.attachment_locked === true) {
    return `
    <div class="form-group">
      <span class="form-label">${t('calendar.attachmentLabel')}</span>
      <p class="form-hint" id="modal-attachment-locked">${esc(t('documentAttach.lockedPrivate'))}</p>
    </div>`;
  }
  const shown = hasAttachment(event);
  if (access !== 'write') {
    if (!shown) return '';
    return `
    <div class="form-group">
      <span class="form-label">${t('calendar.attachmentLabel')}</span>
      <div class="event-attachment-preview" id="modal-attachment-preview">
        ${attachmentPreviewHtml(event!)}
      </div>
      <button class="btn btn--secondary" id="modal-remove-attachment" type="button">${t('calendar.attachmentRemove')}</button>
    </div>`;
  }
  return `
    <div class="form-group">
      <label class="form-label" for="modal-attachment">${t('calendar.attachmentLabel')}</label>
      <p class="document-storage-target">
        <i data-lucide="${state.documentUploadBackend === 'webdav' ? 'cloud' : state.documentUploadBackend === 'local_folder' ? 'folder' : 'database'}" aria-hidden="true"></i>
        <span>${t('documents.activeUploadTarget', {
          target: state.documentUploadBackend === 'webdav'
            ? t('documents.storageWebdav')
            : state.documentUploadBackend === 'local_folder'
              ? t('documents.storageLocalFolder')
              : t('documents.storageLocal'),
        })}</span>
      </p>
      <label class="document-dropzone" id="modal-attachment-dropzone" for="modal-attachment">
        <input class="sr-only" id="modal-attachment" type="file" accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,text/plain,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,${OPENDOCUMENT_TYPES.join(',')},${OPENDOCUMENT_EXTENSIONS}">
        <span class="document-dropzone__icon">
          <i data-lucide="file-up" aria-hidden="true"></i>
        </span>
        <span class="document-dropzone__title"><span class="u-pointer-only">${t('documents.dropzoneTitle')}</span><span class="u-touch-only">${t('documents.dropzoneTitleTouch')}</span></span>
        <span class="document-dropzone__file" id="modal-selected-attachment" ${event?.attachment_name ? '' : 'hidden'}>
          ${event?.attachment_name ? esc(selectedAttachmentLabel(event.attachment_name)) : ''}
        </span>
      </label>
      <p class="form-hint">${t('calendar.attachmentHint')}</p>
      <div class="event-attachment-preview" id="modal-attachment-preview" ${shown ? '' : 'hidden'}>
        ${shown ? attachmentPreviewHtml(event!) : ''}
      </div>
      <button class="btn btn--secondary" id="modal-remove-attachment" type="button"
              ${shown ? '' : 'hidden'}>${t('calendar.attachmentRemove')}</button>
    </div>`;
}

/**
 * Was hinter „Weitere Einstellungen" im Termin-Dialog liegt, als eine Zeile
 * („Sichtbarkeit, Stichtage, Farbe, Icon, Sync-Ziel und Anhang"). Aus den
 * Beschriftungen der Felder selbst, und nur die, die der Dialog wirklich
 * zeigt: die Sichtbarkeit fehlt, wo niemand sonst den Kalender liest, der
 * Anhang, wo das Dokumente-Modul zu ist.
 */
export function eventAdvancedTopics({ visibilityOffered = true, attachment = true } = {}) {
  const topics = [
    t('calendar.descriptionLabel'),
    visibilityOffered ? t('common.visibility.label') : null,
    t('dashboard.countdownTitle'),
    t('calendar.markerLabel'),
    t('calendar.colorLabel'),
    t('calendar.iconLabel'),
    t('calendar.syncTargetLabel'),
    attachment ? t('calendar.attachmentLabel') : null,
  ].filter(Boolean);
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(topics as string[]);
  } catch {
    return topics.join(', ');
  }
}

/**
 * Was ein Termin aus einem Kalender-Abo ueber sich sagt (#2424, D#2330): seine
 * Quelle ist nur lesbar, und ob er hier geaendert wurde. EINE Regel fuer
 * Leseansicht und Bearbeiten-Dialog; sonst null.
 */
export function icsSourceHint(ev: CalendarEventDetail | null | undefined): string | null {
  if (ev?.external_source !== 'ics') return null;
  return [t('calendar.ics.readOnlySource'), ev.user_modified === 1 ? t('calendar.ics.editedHere') : ''].filter(Boolean).join(' ');
}

export function buildEventModalContent({ mode, event, date, reminder = null, time = null, assign }: { mode: 'create' | 'edit'; event: CalendarEventDetail; date?: string | null; reminder?: CalendarReminder[] | null; time?: string | null; assign?: number[] }) {
  const isEdit = mode === 'edit';
  // Womit die Felder vorbefuellt sind: der bearbeitete Termin, oder beim
  // Anlegen die Vorlage einer Kopie (#1632). Ohne beides ein leeres Formular.
  const from = event as CalendarEventDetail | null;
  const today  = date || state.today;

  const startDate = from ? localDate(from.start_datetime) : today;
  const startTime = from && from.start_datetime.length > 10
    ? localTime(from.start_datetime) : (time ?? defaultNewEventTime(today));
  // Standard-Termindauer aus den Präferenzen: neue Termine erhalten ein Ende,
  // das um die konfigurierte Dauer nach dem Start liegt (#441).
  const durationMin = state.defaultDuration || 60;
  const derivedEnd  = addDurationToDateTime(startDate, startTime, durationMin);
  const endDate   = from?.end_datetime ? localDate(from.end_datetime) : derivedEnd.date;
  const endTime   = from?.end_datetime && from.end_datetime.length > 10
    ? localTime(from.end_datetime)
    : derivedEnd.time;
  const selectedIcon = eventIconName(from ? from.icon : 'calendar');

  // Neue Termine: Wahl > Kalender > eigene Vorgabe (calendar-presets.ts, #3793).
  // Eine Kopie (#1632) bringt Personen und Sichtbarkeit ihres Originals mit; das ist eine Wahl.
  const start = from ? null : newEventStartValues(assign);
  const selectedUserIds = from
    ? (from.assigned_users?.map((u) => u.id) ?? (from.assigned_to ? [from.assigned_to] : []))
    : start!.people;
  const visibility = (from ? from.visibility : start!.visibility) || 'all';

  // WAS OFT GEBRAUCHT WIRD, STEHT OBEN (Critique 2026-09-24, P2). Die
  // Reihenfolge folgt der Haeufigkeit: Titel, Wann, Wer, Wiederholung,
  // Erinnerung, Ort, Beschreibung. Sichtbarkeit, Stichtag, Farbe, Icon,
  // Sync-Ziel und Anhang sind Entscheidungen fuer wenige Termine - sie standen
  // vorher VOR Wiederholung und Erinnerung, und der Dialog war mobil drei
  // Bildschirme lang (1559px bei 523 sichtbar, 23 sichtbare Eingaben).
  //
  // Beim Bearbeiten geht „Weitere Einstellungen" auf, sobald darin etwas steht,
  // das der Termin sonst nirgends zeigt: eine eingeschraenkte Sichtbarkeit,
  // der Stichtag, ein Anhang. Farbe und Icon traegt der Termin im Raster
  // selbst, dafuer muss niemand aufklappen.
  const visibilityOffered = state.users.length > 1 || othersCanRead('calendar');
  const attachmentHtml = eventAttachmentFieldHtml(isEdit ? event : null);
  // Ein neuer Termin oeffnet ihn nur fuer eine Sichtbarkeit, die sein Kalender
  // vorgibt: wer sie nicht gewaehlt hat, muss sie sehen (#3793).
  const advancedFieldsOpen = !from ? visibilityOffered && visibility !== 'all' : (
    Boolean(from.description?.trim())
    || (visibilityOffered && visibility !== 'all')
    || !!from.countdown
    || !!from.is_marker
    || hasAttachment(from)
    || from.attachment_locked === true
  );
  // Der Aufklapper nennt, was hinter ihm liegt - sonst faende den Stichtag
  // nur, wer schon weiss, dass es ihn gibt (#647). Aus denselben Beschriftungen
  // wie die Felder, damit Liste und Inhalt nicht auseinanderlaufen.
  const advancedTopics = eventAdvancedTopics({ visibilityOffered, attachment: Boolean(attachmentHtml) });

  // DIE BESCHREIBUNG STEHT HINTER DEM AUFKLAPPER (R19, Critique 2026-10-16:
  // der Dialog war mobil 1,6 Bildschirme lang). Notizen sind am Termin das
  // Seltenste der sichtbaren Felder - Apple Kalender stellt sie ans Ende. Ein
  // Termin MIT Beschreibung oeffnet den Aufklapper (advancedFieldsOpen).
  const advancedFieldsHtml = `
    <div class="form-group">
      <label class="form-label" for="modal-description">${t('calendar.descriptionLabel')}</label>
      <textarea class="form-input" id="modal-description" rows="2"
                placeholder="${t('calendar.descriptionPlaceholder')}">${esc(from?.description ? from.description : '')}</textarea>
    </div>

    <!-- Verborgen, nicht entfernt: der Speicherpfad liest
         "#modal-visibility?.value || 'all'". Ohne den Knoten machte jedes
         Speichern einen privaten Termin fuer alle sichtbar, sobald die Liste
         hoechstens ein Mitglied hat - ein Haushalt aus einer Person und einer
         Haushaltshilfe genauso. Das Aufgabenformular macht es ebenso.
         Sichtbar bleibt es, solange ein anderes Konto den Kalender lesen kann -
         auch Hauspersonal mit Zugriff: sonst bliebe jeder neue Termin bei
         "alle" und waere fuer genau dieses Konto lesbar. -->
    <div class="form-group"${visibilityOffered ? '' : ' hidden'}>
      <label class="form-label" for="modal-visibility">${t('common.visibility.label')}</label>
      <select class="input" id="modal-visibility" name="visibility">
        <option value="all"       ${visibility === 'all'       ? 'selected' : ''}>${t('common.visibility.all')}</option>
        <option value="assignees" ${visibility === 'assignees' ? 'selected' : ''}>${t('common.visibility.assignees')}</option>
        <option value="private"   ${visibility === 'private'   ? 'selected' : ''}>${t('common.visibility.private')}</option>
      </select>
      <p class="form-hint">${t('common.visibility.hint')}</p>
      <p class="form-hint field-hint--warn" id="modal-visibility-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.assigneesNobodyHint')}</span></p>
      <p class="form-hint field-hint--warn" id="modal-visibility-private-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.privateAssignedHint')}</span></p>
      ${!isEdit || (event.external_source ?? 'local') === 'local'
        ? `<p class="form-hint" id="modal-visibility-icloud-hint" role="status" hidden>${t('calendar.visibilityStaysLocalHint')}</p>` : ''}
    </div>
    ${isEdit && canLeaveIcloud(event) ? `<div class="form-group" id="event-icloud-remove" hidden>
      <!-- Ein Haken, kein Schalter: eine Wahl fuer dieses eine Speichern, kein Zustand des Termins.
           Wartet das Entfernen schon, gibt es nichts mehr zu waehlen. -->
      ${event.icloud_removal_pending ? `<p class="form-hint" id="modal-icloud-remove-pending" role="status">${t('calendar.icloudRemovePendingHint')}</p>` : `${toggleRowHtml({
        label: t('calendar.icloudRemoveToggle'),
        attrs: { id: 'modal-icloud-remove', 'aria-describedby': 'modal-icloud-remove-hint' },
      })}
      <p class="form-hint" id="modal-icloud-remove-hint">${t(event.icloud_removal_refused ? 'calendar.icloudRemoveRefusedHint' : 'calendar.icloudRemoveHint')}</p>`}
    </div>` : ''}

    <!-- #647: der Schalter, den @Kyrodan beschrieben hat - „einen Termin als
         Countdown markieren" statt eines zweiten Systems daneben. Er steht
         seit der Critique 2026-09-24 hier und nicht mehr im Hauptbereich: der
         Aufklapper nennt ihn in seiner Zeile (eventAdvancedTopics), damit er
         trotzdem gefunden wird, ohne dass jeder Termin ihn vor Wiederholung
         und Erinnerung vorgelegt bekommt. -->
    <div class="form-group">
      ${formSwitchRowHtml({
        label: t('calendar.countdownToggle'), checked: Boolean(isEdit && event.countdown),
        hint: t('calendar.countdownHint'), hintId: 'modal-countdown-hint', attrs: { id: 'modal-countdown' },
      })}
    </div>

    <div class="form-group">
      ${formSwitchRowHtml({
        label: t('calendar.markerToggle'), checked: Boolean(isEdit && event.is_marker),
        hint: t('calendar.markerHint'), hintId: 'modal-marker-hint', attrs: { id: 'modal-marker' },
      })}
    </div>

    <div class="form-group">
      <label class="form-label" id="event-color-label">${t('calendar.colorLabel')}</label>
      <!-- DER EINE FARBWAEHLER (R24, E6; utils/color-picker.js): vorn der
           Erben-Swatch - er ist der Standard, ein Termin ohne eigene Farbe
           traegt die der zugewiesenen Person (#891), seine Optik kommt aus
           calendar.css -, dann die Terminpalette mit einer fremden Farbe des
           Termins (pickerColors, #856), dahinter "Eigene". -->
      <div id="event-color-picker">
        ${colorPickerHtml({
          id: 'modal-color',
          value: from?.color || COLOR_INHERIT,
          labelledBy: 'event-color-label',
          options: [
            { value: COLOR_INHERIT, paint: '', label: t('calendar.colorInherit'), title: t('calendar.colorInheritHint'), className: 'color-swatch--inherit' },
            ...pickerColors(from).map((c) => ({ value: c, label: EVENT_COLOR_NAMES()[c] ?? t('calendar.colorCurrent') })),
          ],
        })}
      </div>
    </div>

    <div class="form-group event-icon-picker">
      <label class="form-label" for="modal-icon-trigger">${t('calendar.iconLabel')}</label>
      <input type="hidden" id="modal-icon" value="${selectedIcon}">
      <button type="button"
              class="event-icon-picker__trigger"
              id="modal-icon-trigger"
              data-icon="${selectedIcon}"
              aria-haspopup="true"
              aria-expanded="false"
              aria-label="${t('calendar.iconLabel')}">
        ${eventIconHtml(selectedIcon, 'event-icon-picker__trigger-icon')}
      </button>
    </div>

    <div class="form-group">
      <label class="form-label" for="event-sync-target">${t('calendar.syncTargetLabel')}</label>
      <select class="form-input" id="event-sync-target">
        <option value="">${t('calendar.syncTargetLocal')}</option>
      </select>
      <small class="form-hint">${t('calendar.syncTargetHint')}</small>
      <small class="form-hint" id="event-sync-target-outlook-hint" hidden>${t('settings.outlookPushHint')}</small>
      <small class="form-hint" id="event-sync-target-assignee-hint" hidden>${t('calendar.syncTargetAssigneeAmbiguous')}</small>
      <small class="form-hint" id="event-sync-target-several-hint" hidden></small>
    </div>

    ${attachmentHtml}`;

  // Von und Bis sind je EINE Zeile: Datum und Uhrzeit nebeneinander unter
  // einer Beschriftung. Vorher trug jedes der vier Felder ein eigenes Label
  // (Startdatum, Startzeit, Enddatum, Endzeit), und mobil stand jedes auf
  // einer eigenen Zeile - vier Zeilen fuer zwei Zeitpunkte. Das Datumsfeld
  // heisst wie seine Zeile („Von"), damit der sichtbare Name im zugaenglichen
  // steckt; das Zeitfeld bringt seinen eigenen Namen mit (`label`).
  return `
    <div class="cal-event-form">
    ${isEdit && icsSourceHint(event) ? `<p class="form-hint" id="modal-ics-source">${esc(icsSourceHint(event))}</p>` : ''}
    <div class="form-group">
      <label class="form-label" for="modal-title">${t('calendar.titleLabel')}${REQUIRED_MARK}</label>
      <input type="text" class="form-input" id="modal-title" required
             placeholder="${t('calendar.titlePlaceholder')}" value="${esc(from ? from.plain_title ?? from.title : '')}">
      ${isEdit ? '' : `<p class="form-hint" id="modal-quick-add-hint">${esc(quickAddHintText('event'))}</p>
      <div class="quick-add-proposal" id="modal-quick-add-proposal" role="status" aria-live="polite" hidden></div>`}
    </div>

    ${state.localCalendars.length > 1 && (!isEdit || event.local_calendar_id) ? `<div class="form-group">
      <label class="form-label" for="event-local-calendar">${t('calendar.localCalendarLabel')}</label>
      <select class="form-input" id="event-local-calendar"></select>
      <p class="form-hint" id="event-local-calendar-upload-hint" hidden>${t('calendar.localCalendarUploadsHint')}</p>
    </div>` : ''}

    <div class="form-group">
      ${formSwitchRowHtml({ label: t('calendar.allDayToggle'), checked: Boolean(from?.all_day), attrs: { id: 'modal-allday' } })}
    </div>

    <div class="cal-when" id="time-fields">
      <label class="form-label cal-when__label" for="modal-start-date">${t('calendar.fromLabel')}</label>
      <yuvomi-datepicker type="date" id="modal-start-date" value="${esc(formatDateInput(startDate))}"></yuvomi-datepicker>
      <yuvomi-datepicker type="time" id="modal-start-time" value="${esc(formatTimeInput(startTime))}" label="${esc(t('calendar.startTimeLabel'))}"></yuvomi-datepicker>
      <label class="form-label cal-when__label" for="modal-end-date">${t('calendar.toLabel')}</label>
      <yuvomi-datepicker type="date" id="modal-end-date" value="${esc(formatDateInput(endDate))}"></yuvomi-datepicker>
      <yuvomi-datepicker type="time" id="modal-end-time" value="${esc(formatTimeInput(endTime))}" label="${esc(t('calendar.endTimeLabel'))}"></yuvomi-datepicker>
    </div>

    <div class="cal-when cal-when--dates" id="allday-fields" style="display:none;">
      <label class="form-label cal-when__label" for="modal-allday-start">${t('calendar.fromLabel')}</label>
      <yuvomi-datepicker type="date" id="modal-allday-start" value="${esc(formatDateInput(startDate))}"></yuvomi-datepicker>
      <label class="form-label cal-when__label" for="modal-allday-end">${t('calendar.toLabel')}</label>
      <yuvomi-datepicker type="date" id="modal-allday-end" value="${esc(formatDateInput(endDate))}"></yuvomi-datepicker>
    </div>
    ${state.localCalendars.length === 1 && (!isEdit || landsInLocalCalendar(event))
      ? `<p class="form-hint" id="event-local-calendar-upload-hint" hidden>${t('calendar.localCalendarUploadsHint')}</p>` : ''}

    <div class="form-group">
      ${renderUserMultiSelect(withChosenPeople(state.users, from?.assigned_users ?? []) as { id: number; display_name: string; avatar_color: string }[], selectedUserIds, 'cal_assigned', 'calendar.assignedLabel')}
    </div>

    ${renderRRuleFields('event', isEdit ? event.recurrence_rule : null, {
      allowCount: true,
      allowNthWeekday: true,
      expandsFromStart: true,
      // Kanonischer Datums-Key aus dem Kalenderzustand. Das Widget formatiert
      // ihn nur; es kennt weder die Zeit- noch die Ganztags-Feldnamen.
      startDate,
      ruleDate: isEdit && !event.all_day ? wallInZone(event.start_datetime, ruleZoneOf(event)).slice(0, 10) : startDate,
      // Ein UNTIL mit Uhrzeit endet am Ortstag der Serie, so wie der Server es
      // liest (#1974) - dafuer braucht das Formular ihre Zone und ihren Start.
      seriesZone: isEdit ? event.tzid : null,
      seriesStart: isEdit ? event.start_datetime : null,
    })}

    ${isEdit && requiresWholeSeriesConfirmation(event) ? `
      <p class="form-hint field-hint--warn" id="modal-whole-series-only" role="status">
        <i data-lucide="alert-triangle" aria-hidden="true"></i>
        <span>${t('calendar.wholeSeriesOnlyNotice')}</span>
      </p>` : ''}

    ${renderCalendarReminderSection(reminder, event, from ? [] : state.defaultReminders)}

    <div class="form-group">
      <label class="form-label" for="modal-location">${t('calendar.locationLabel')}</label>
      <input type="text" class="form-input" id="modal-location"
             placeholder="${t('calendar.locationPlaceholder')}" value="${esc(from?.location ? from.location : '')}">
    </div>

    ${advancedSection(advancedFieldsHtml, { open: advancedFieldsOpen, hint: advancedTopics })}
    </div>

    <div class="modal-panel__footer modal-panel__footer--plain">
      ${isEdit ? `<button class="btn btn--danger-outline" id="modal-delete">
        <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
      </button>` : '<div></div>'}
      <div class="modal-panel__footer-group">
        <button type="button" class="btn btn--secondary" id="modal-cancel">${t('common.cancel')}</button>
        <button class="btn btn--primary" id="modal-save">${isEdit ? t('common.save') : t('common.add')}</button>
      </div>
    </div>`;
}
