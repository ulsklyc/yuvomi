/**
 * Deleting an event, an occurrence or the rest of a series.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender, renderKeepingFocus } from '/components/dialog-focus.ts';
import { scheduleUndoableDelete } from '/utils/undo-delete.ts';
import { t } from '/i18n.js';
import { calendarOccurrenceDeleteTarget, canEditCalendarOccurrence, isExternalRecurringSeries, isLocalRecurringSeries, requestCalendarOccurrenceDelete } from '/utils/recurrence-scope.ts';
import { refresh as refreshReminders } from '/reminders.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { scheduleCalendarDeleteWithUndo } from '/utils/calendar-delete.ts';
import { calHooks, calState, state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { mayChangeEvent } from './constants.ts';
import { reloadCalendarRangeAfterDelete } from './data.ts';
import { confirmLocalWholeSeriesDelete, deleteUnlessGone, hostedHere, notifyAwayChanged, occurrenceErrorMessage, recurringScopeChoice } from './series-scope.ts';
import type { ApiErrorLike } from './series-scope.ts';
import { showToast } from '/utils/toast-show.ts';

/** An event as the delete paths read it: a series occurrence carries its recurrence id, a birthday its kind. */
type DeletableEvent = CalendarEvent & { recurrence_id?: string | null; birthday_event_kind?: string; external_calendar_id?: string | null };

/** What a delete removes: the event, its series, and which occurrences (`scope`). */
interface CalendarDeleteScope {
  eventId: number;
  /** A changed occurrence of a synced series: a row of its own that goes along (#1711). */
  alsoId?: number;
  seriesId: number | null | undefined;
  scope: 'all' | 'following' | 'this';
  occurrenceDate?: string;
  recurrenceId?: string | null;
}

/** The sheet of an event opened over another page (`calState._away`), as this file calls it. */
interface AwayHandle {
  onChanged: (() => unknown) | null;
  onRemoving: ((scope: CalendarDeleteScope, removed: boolean) => void) | null;
}

/**
 * Wer nach einem Loeschen neu zeichnet. Steht die Kalenderseite, ihre Ansicht
 * (wie bisher). Ueber einer fremden Seite (openEventById) gibt es keine: der
 * erste Aufruf von `render` (optimistisch, sofort) blendet die Zeilen des
 * Termins dort aus (`onRemoving`), jeder spaetere (Rueckgaengig) holt sie
 * zurueck; nach dem Schreiben frischt die Seite sich auf (`onChanged`) - ihre
 * neuen Zeilen kennen den Termin dann nicht mehr.
 * @param {object} deleteScope  dieselbe Angabe wie fuer den Kalenderzustand
 */
function deleteViewHooks(deleteScope: CalendarDeleteScope) {
  const away = calState._away as AwayHandle | null;
  if (hostedHere() || !away) {
    return {
      isViewActive: () => Boolean(calState._container?.isConnected),
      reloadEvents: reloadCalendarRangeAfterDelete,
      keepFocus: renderKeepingFocus,
      refocusAfterUndo: refocusAfterRender,
      render: calHooks.renderView,
    };
  }
  let removed = false;
  return {
    isViewActive: () => !hostedHere(),
    reloadEvents: notifyAwayChanged,
    keepFocus: (renderNow: () => void) => renderNow(),
    refocusAfterUndo: () => {},
    render: () => {
      try { away.onRemoving?.(deleteScope, !removed); } catch { /* die Seite darunter ist weg */ }
      removed = true;
    },
  };
}

/** `tapped`: the row the deletion started from, where it is not a row of `event` itself. */
export async function deleteEvent(event: DeletableEvent, tapped: DeletableEvent = event) {
  const target = event?.series_id
    ? calendarOccurrenceDeleteTarget(event, 'series')
    : { method: 'delete', path: `/calendar/${event.id}` };
  const deleteScope: CalendarDeleteScope = {
    eventId: tapped.id,
    seriesId: event?.series_id ?? event.id,
    scope: 'all',
  };
  scheduleCalendarDeleteWithUndo({
    state,
    deleteScope,
    message: t('calendar.deletedToast'),
    schedule: scheduleUndoableDelete,
    requestDelete: async ({ keepalive }: { keepalive: boolean }) => {
      // Die Erinnerungen des Termins raeumt der Server mit ab (Migration v217,
      // AFTER-DELETE-Trigger auf `calendar_events`). Der zweite Aufruf, der hier
      // stand, konnte das nicht leisten: beim Zuklappen des Tabs ging er
      // verloren, sein stummes `catch` verschluckte ein 403, und er loeschte nur
      // die EIGENEN Zeilen - die per #921 an Zugewiesene verteilten blieben
      // stehen.
      await deleteUnlessGone(() => api.delete(target.path, { keepalive }));
      if (!keepalive) refreshReminders();
    },
    ...deleteViewHooks(deleteScope),
    handleError: (err: unknown) => showToast(
      occurrenceErrorMessage(err as ApiErrorLike) ?? errorSentence(err, 'calendar.deleteError'),
      'danger',
    ),
  });
}

/**
 * Einstiegspunkt für das Löschen (#489/#532). Lokale Serien fragen „nur dieser
 * Termin" / „dieser und folgende" / „ganze Serie"; Einzeltermine werden direkt
 * gelöscht (der Undo-Toast trägt die Rücknahme).
 *
 * Externe Serien können die Auswahl nicht anbieten: Yuvomi kann eine Serie, die
 * einem anderen Kalender gehört, nicht lokal aufteilen - ein ausgenommenes
 * Vorkommen käme beim nächsten Sync zurück. Gelöscht wird deshalb die ganze
 * Serie. Das ist richtig, aber es wortlos zu tun war es nicht: wer im Monat auf
 * einen Termin tippt und löscht, sieht ohne Vorwarnung alle Vorkommen
 * verschwinden (#880). Die Rückfrage benennt die Reichweite, statt sie
 * anzubieten - ein Dialog mit nur einer wählbaren Antwort wäre eine Attrappe.
 */
/**
 * Die Rückfrage für eine Serie, die einem anderen Kalender gehört (#880).
 *
 * Drei Fälle, drei verschiedene Wahrheiten - und eine Zusage, die nicht hält,
 * ist schlimmer als gar keine, denn sie ist der einzige Grund, überhaupt zu
 * fragen:
 *
 * - Ein Geburtstagstermin ist das Abbild seines Geburtstags, nicht sein
 *   Original: `syncBirthdayCalendarEvent` legt ihn beim nächsten Abgleich neu
 *   an und lädt ihn wieder hoch (server/services/birthdays.js).
 * - Ein Termin aus einem ICS-Abo ist doppelt unlöschbar: `OUTBOUND_SOURCES`
 *   kennt kein `ics`, es wird also nichts an der Quelle gelöscht, und der
 *   nächste Aboabruf legt ihn wieder an (kein Tombstone in ics-subscription.js).
 * - Bei Google, CalDAV und Apple greift die Löschung meistens bis zur Quelle
 *   durch - aber eben nur meistens: `acceptsOutbound` verlangt eine schreibende
 *   Verbindung, und ein Google-Konto im Nur-Lesen-Modus oder ein entferntes
 *   CalDAV-Konto hat keine. Der Dialog sagt deshalb NICHT mehr, dass die Serie
 *   auch im Quellkalender fällt; er sagt, was Yuvomi garantieren kann - dass
 *   alle Vorkommen fallen, nicht nur das angetippte. Das ist die Warnung, um
 *   die es hier geht. Alles Weitere wüsste erst der Server, und dafür eine
 *   Auskunft durch die Leseroute zu ziehen, wäre für eine Textnuance ein zu
 *   hoher Preis (heisser Pfad, expandierte Serien).
 *
 * Die drei Aufrufe stehen ausgeschrieben statt über einen zusammengesetzten
 * Schlüssel: `jeder als gefaehrlich markierte Dialog nennt seine Folgen`
 * (test-frontend-audit.js) liest den Schlüssel aus dem Aufruf und wäre an einem
 * `t(`${prefix}Detail`)` erblindet - bei einem Dialog, dessen ganzer Zweck es
 * ist, seine Folgen zu benennen, ist das der falsche Handel.
 *
 * `birthday_name` ist der etablierte Marker; die Leseroute hängt ihn nur an
 * Termine, die zu einem Geburtstag gehören.
 */
function confirmExternalSeriesDelete(event: DeletableEvent) {
  const title = event.title;
  if (event.birthday_name && event.birthday_event_kind === 'name_day') {
    return confirmModal(t('calendar.deleteNameDayEventTitle'), {
      detail:       t('calendar.deleteNameDayEventDetail', { title }),
      confirmLabel: t('calendar.deleteNameDayEventConfirm'),
      danger:       true,
    } as Parameters<typeof confirmModal>[1]);
  }
  if (event.birthday_name && event.birthday_event_kind && event.birthday_event_kind !== 'birthday') {
    return confirmModal(t('calendar.deleteYearlyDayEventTitle'), {
      detail:       t('calendar.deleteYearlyDayEventDetail', { title }),
      confirmLabel: t('calendar.deleteYearlyDayEventConfirm'),
      danger:       true,
    } as Parameters<typeof confirmModal>[1]);
  }
  if (event.birthday_name) {
    return confirmModal(t('calendar.deleteBirthdayEventTitle'), {
      detail:       t('calendar.deleteBirthdayEventDetail', { title }),
      confirmLabel: t('calendar.deleteBirthdayEventConfirm'),
      danger:       true,
    } as Parameters<typeof confirmModal>[1]);
  }
  if (event.subscription_id) {
    return confirmModal(t('calendar.deleteSubscribedSeriesTitle'), {
      detail:       t('calendar.deleteSubscribedSeriesDetail', { title }),
      confirmLabel: t('calendar.deleteSubscribedSeriesConfirm'),
      danger:       true,
    } as Parameters<typeof confirmModal>[1]);
  }
  return confirmModal(t('calendar.deleteExternalSeriesTitle'), {
    detail:       t('calendar.deleteExternalSeriesDetail', { title }),
    confirmLabel: t('calendar.deleteExternalSeriesConfirm'),
    danger:       true,
  } as Parameters<typeof confirmModal>[1]);
}

/**
 * Ein geaendertes Vorkommen einer synchronisierten Serie ist hier ein eigener
 * Termin ohne Regel (`<uid>::<Schluessel>`), beim Anbieter aber ein Teil des
 * Serienobjekts: einzeln loeschen kann der Server es nicht. Ob das zutrifft und
 * ob diese Person die Serie loeschen darf, weiss nur der Server; angeboten wird
 * dann die ganze Serie, mit der Rueckfrage aus #880. Scheitert die Auskunft,
 * geht die Loeschung hinaus, und der Server lehnt sie notfalls ab.
 * @returns true, wenn der Fall hier erledigt ist
 */
async function deleteForeignOccurrence(event: DeletableEvent) {
  if (!String(event.external_calendar_id ?? '').includes('::')) return false;
  const host = calState._container;
  const away = calState._away;
  const stillHere = () => calState._container === host && calState._away === away
    && (away !== null || Boolean(host?.isConnected));
  let series: DeletableEvent | null = null;
  try {
    const { data } = await api.get(`/calendar/${event.id}`);
    if (!data?.foreign_series_occurrence) return !stillHere();
    if (data.foreign_series_id) series = (await api.get(`/calendar/${data.foreign_series_id}`)).data;
  } catch {
    return !stillHere();
  }
  if (!stillHere()) return true;
  // Such a row is named after the day of the occurrence it replaces.
  const day = /::(\d{4}-\d{2}-\d{2})$/.exec(String(event.external_calendar_id))?.[1];
  if (!series) {
    showToast(t('calendar.errorForeignOccurrence'), 'danger');
  } else if (series.can_delete_synced_occurrence && day) {
    await askSyncedScope({ ...event, series_id: series.id, recurrence_id: day }, series);
  } else if (await confirmExternalSeriesDelete(series)) {
    await deleteEvent(series, event);
  }
  return true;
}

/**
 * A series in a CalDAV calendar that takes single deletions (#1711).
 * `series` is what "the whole series" deletes.
 */
async function askSyncedScope(occurrence: DeletableEvent, series: DeletableEvent) {
  const choice = await recurringScopeChoice({ action: 'delete', event: occurrence });
  if (choice === 'series') await deleteEvent(series, occurrence);
  else if (choice === 'following') await deleteThisAndFollowing(occurrence);
  else if (choice === 'this') await deleteSingleOccurrence(occurrence);
}

export async function requestDeleteEvent(event: DeletableEvent | null) {
  // Der Riegel vor jedem Loeschweg: die Fusszeile der Detailansicht ist der
  // sichtbare, die drei Serien-Varianten darunter (ganze Reihe, dieser und
  // folgende, einzelner Termin) haengen alle an dieser einen Weiche.
  if (!mayChangeEvent(event)) return;
  if (isExternalRecurringSeries(event)) {
    if (event!.can_delete_synced_occurrence && event!.recurrence_id) {
      await askSyncedScope(event!, event!);
      return;
    }
    if (await confirmExternalSeriesDelete(event!)) await deleteEvent(event!);
    return;
  }
  if (!isLocalRecurringSeries(event)) {
    if (await deleteForeignOccurrence(event!)) return;
    await deleteEvent(event!);
    return;
  }
  if (!canEditCalendarOccurrence(event)) {
    if (await confirmLocalWholeSeriesDelete(event!)) await deleteEvent(event!);
    return;
  }
  const choice = await recurringScopeChoice({ action: 'delete', event });
  if (choice === 'series') await deleteEvent(event!);
  else if (choice === 'following') await deleteThisAndFollowing(event!);
  else if (choice === 'this') await deleteSingleOccurrence(event!);
  // null → abgebrochen, nichts tun
}

/**
 * Löscht dieses und alle folgenden Vorkommen einer lokalen Serie (#532), indem die
 * RRULE per UNTIL auf den Vortag gekürzt wird. Ist das geöffnete Vorkommen bereits
 * das erste der Serie, verschwindet sie ganz. Optimistisch + Undo.
 */
export async function deleteThisAndFollowing(event: DeletableEvent) {
  const deleteScope: CalendarDeleteScope = {
    eventId: event.id,
    seriesId: event.series_id,
    alsoId: event.id === event.series_id ? undefined : event.id,
    scope: 'following',
    recurrenceId: event.recurrence_id,
  };
  scheduleCalendarDeleteWithUndo({
    state,
    deleteScope,
    message: t('calendar.deletedToast'),
    schedule: scheduleUndoableDelete,
    requestDelete: ({ keepalive }: { keepalive: boolean }) => deleteUnlessGone(() => requestCalendarOccurrenceDelete({
      api, event, scope: 'following', keepalive,
    })),
    ...deleteViewHooks(deleteScope),
    handleError: (err: unknown) => showToast(
      occurrenceErrorMessage(err as ApiErrorLike) ?? errorSentence(err, 'calendar.deleteError'),
      'danger',
    ),
  });
}

/**
 * Nimmt genau ein Vorkommen einer lokalen Serie aus (#489), mit optimistischer
 * Entfernung und Undo-Toast wie beim regulären Löschen.
 */
export async function deleteSingleOccurrence(event: DeletableEvent) {
  const deleteScope: CalendarDeleteScope = {
    eventId: event.id,
    seriesId: event.series_id,
    scope: 'this',
    occurrenceDate: event.start_datetime.slice(0, 10),
  };
  scheduleCalendarDeleteWithUndo({
    state,
    deleteScope,
    message: t('calendar.deletedToast'),
    schedule: scheduleUndoableDelete,
    requestDelete: ({ keepalive }: { keepalive: boolean }) => deleteUnlessGone(() => requestCalendarOccurrenceDelete({
      api, event, scope: 'this', keepalive,
    })),
    ...deleteViewHooks(deleteScope),
    handleError: (err: unknown) => showToast(
      occurrenceErrorMessage(err as ApiErrorLike) ?? errorSentence(err, 'calendar.deleteError'),
      'danger',
    ),
  });
}
