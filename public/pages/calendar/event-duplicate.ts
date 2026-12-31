/**
 * Duplicating an event (#1632): the event form in create mode, pre-filled.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { locationToCopy } from '/utils/maps.ts';
import { fromUnsharedSubscription } from '/shared/sync-target.ts';
import { localDate } from './dates.ts';
import { openEventModal } from './event-form.ts';
import type { CalendarEventDetail } from './event-form.ts';
import { remindersForCopy } from './reminders.ts';
import type { CalendarReminder, ReminderEvent } from './reminders.ts';
import { state } from './state.ts';

/**
 * The pre-filled event of the form. An allow list: what is not named here is
 * not copied - no id, no repeat rule, no countdown, no attachment, no external
 * ids. The marker is copied: it is how the event is drawn, like colour and
 * icon. The calendar fields are read to preselect the sync target only; the
 * request is built from the form.
 */
function copyOfEvent(event: CalendarEventDetail): CalendarEventDetail {
  const members = new Set(state.users.map((user) => Number(user.id)));
  const assigned = event.assigned_users ?? [];
  return {
    title: event.plain_title ?? event.title,
    description: event.description,
    start_datetime: event.start_datetime,
    end_datetime: event.end_datetime ?? (event.all_day ? event.start_datetime : null),
    all_day: event.all_day,
    // The single-line input drops newlines; locationToCopy keeps meeting links
    // intact while plain addresses still fold through fmtLocation.
    location: locationToCopy(event.location).replace(/[^\S\r\n]*[\r\n]\s*/g, ' '),
    color: event.color,
    icon: event.icon,
    is_marker: event.is_marker,
    // What hides an event of an unshared subscription is the subscription, and
    // the copy has none: its `all` would show it to the whole household.
    visibility: fromUnsharedSubscription(event) ? 'private' : event.visibility,
    // Only household members can be put on a new event (#1207).
    assigned_users: assigned.filter((user) => members.has(Number(user.id))),
    local_calendar_id: (event.external_source ?? 'local') === 'local' ? event.local_calendar_id : undefined,
    created_by: state.currentUserId,
    external_source: event.external_source,
    subscription_shared: event.subscription_shared,
    source_calendar_ref_id: event.source_calendar_ref_id,
    caldav_account_id: event.caldav_account_id,
    target_google_calendar_id: event.target_google_calendar_id,
    target_caldav_account_id: event.target_caldav_account_id,
    target_caldav_calendar_url: event.target_caldav_calendar_url,
    target_outlook_account_id: event.target_outlook_account_id,
    target_outlook_calendar_id: event.target_outlook_calendar_id,
    // No id and no attachment fields: the form reads none for a new event.
  } as unknown as CalendarEventDetail;
}

/** Opens the form for a copy of `event`; nothing is created before Save. */
export function openDuplicateEvent(event: CalendarEventDetail & ReminderEvent, reminders: CalendarReminder[]) {
  const copy = copyOfEvent(event);
  openEventModal({ mode: 'create', date: localDate(copy.start_datetime), event: copy, reminder: remindersForCopy(event, reminders, copy.start_datetime) });
}
