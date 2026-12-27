/**
 * What a new event starts with from its own calendar: people and visibility (#3793).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 *
 * The form only: a new event that is not a copy. The API applies none of it.
 */

import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { othersCanRead } from '/utils/household.ts';
import { state } from './state.ts';
import type { CalendarLocalCalendar } from './state.ts';
import { defaultLocalCalendar, syncLocalCalendarUploadHint } from './sync-targets.ts';

/** While one other account can read the calendar, the form offers a visibility. */
export const visibilityOffered = () => state.users.length > 1 || othersCanRead('calendar');

/**
 * What the form presets in `calendar`. `assign` is a person the caller named (a
 * column of the People view): that choice is made, the calendar adds none.
 * A calendar without default people leaves "assign to myself" in force, and a
 * stored person who is no member any more is left out: saving would be refused.
 */
export function newEventDefaults(calendar: CalendarLocalCalendar | null, assign?: number[]) {
  const members = new Set(state.users.map((user) => Number(user.id)));
  const theirs = (calendar?.default_assignee_user_ids ?? []).filter((id) => members.has(Number(id)));
  const own = state.defaultAssignMe && state.currentUserId != null ? [state.currentUserId] : [];
  return {
    people: assign ?? (theirs.length ? theirs : own),
    peopleFromCalendar: !assign && theirs.length > 0,
    // A hidden field must not restrict an event nobody could open up again.
    visibility: (visibilityOffered() && calendar?.default_visibility) || 'all',
  };
}

/** The own calendar the form would save into, or none for a synced target. */
function chosenCalendar(panel: HTMLElement) {
  const target = panel.querySelector<HTMLSelectElement>('#event-sync-target')?.value ?? '';
  if (/^(google|caldav):/.test(target)) return null;
  const id = Number(panel.querySelector<HTMLSelectElement>('#event-local-calendar')?.value);
  return state.localCalendars.find((calendar) => Number(calendar.id) === id) ?? defaultLocalCalendar();
}

/**
 * Keeps people and visibility of a new event on the chosen calendar until the
 * person sets them: each of the two stays from then on.
 */
export function wireCalendarDefaults(panel: HTMLElement, { assign, syncWarning }: { assign?: number[]; syncWarning?: () => void }) {
  let peopleSet = assign !== undefined;
  let visibilitySet = false;
  let peopleFromCalendar = false;
  const select = panel.querySelector<HTMLSelectElement>('#modal-visibility');
  const apply = () => {
    const defaults = newEventDefaults(chosenCalendar(panel), assign);
    peopleFromCalendar = !peopleSet && defaults.peopleFromCalendar;
    if (!peopleSet) {
      const chosen = new Set(defaults.people.map(Number));
      for (const box of panel.querySelectorAll<HTMLInputElement>('[data-ms-input="cal_assigned"]')) {
        box.checked = chosen.has(Number(box.value));
      }
    }
    if (!visibilitySet && select) {
      select.value = defaults.visibility;
      if (defaults.visibility !== 'all') select.closest('details')?.setAttribute('open', '');
    }
    syncWarning?.();
    syncLocalCalendarUploadHint(panel);
  };
  panel.querySelector('.user-ms[data-ms-name="cal_assigned"]')?.addEventListener('change', () => { peopleSet = true; peopleFromCalendar = false; });
  select?.addEventListener('change', () => { visibilitySet = true; });
  panel.querySelector('#event-local-calendar')?.addEventListener('change', apply);
  apply();
  return {
    apply,
    /** The people the sync target follows (#1060): the calendar's own do not move the event away. */
    peopleForTarget: () => (peopleFromCalendar ? [] : getSelectedUserIds(panel, 'cal_assigned')),
  };
}
