/**
 * What a new event starts with: the people and the visibility (#3793).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 *
 * The order is choice > calendar > person: what somebody chose in the form, then
 * what the calendar of the event presets, then "assign new events to me" (#498).
 * An existing event never takes a preset.
 */

import { getSelectedUserIds } from '/components/user-multi-select.ts';
import { state } from './state.ts';
import type { CalendarLocalCalendar } from './state.ts';
import { defaultLocalCalendar } from './sync-targets.ts';

export type EventVisibility = 'all' | 'assignees' | 'private';

/** A Google or CalDAV target takes the event out of the local calendars. */
const leavesLocalCalendar = (target: string | null | undefined) => /^(google|caldav):/.test(target ?? '');

/** The people a calendar presets, as far as they still belong to the household. */
function presetPeople(calendar: CalendarLocalCalendar | null) {
  const members = new Set(state.users.map((user) => Number(user.id)));
  return (calendar?.default_assignee_user_ids ?? []).map(Number).filter((id) => members.has(id));
}

function startValues(calendar: CalendarLocalCalendar | null): { people: number[]; visibility: EventVisibility } {
  const people = presetPeople(calendar);
  const own = state.defaultAssignMe && state.currentUserId != null ? [state.currentUserId] : [];
  return { people: people.length ? people : own, visibility: calendar?.default_visibility ?? 'all' };
}

/** The values the form opens with: in the default calendar, or at the author's own sync target. */
export function newEventStartValues(assign: number[] | undefined) {
  const start = startValues(leavesLocalCalendar(state.defaultSyncTarget) ? null : defaultLocalCalendar());
  // A cell of the People view names the person itself (#1062): that is a choice.
  return { ...start, people: assign ?? start.people };
}

/**
 * Keeps the untouched fields of a NEW event in step with its calendar.
 *
 * `refresh()` is for the moments the form itself settles where the event goes
 * (the sync targets have loaded, somebody picked another target). While the
 * event leaves for Google or CalDAV it changes nothing: a target must never
 * widen who sees the event.
 */
export function wireCalendarPresets(panel: HTMLElement, { assign }: { assign?: number[] } = {}) {
  const calendarSelect = panel.querySelector<HTMLSelectElement>('#event-local-calendar');
  const visibilitySelect = panel.querySelector<HTMLSelectElement>('#modal-visibility');
  const people = panel.querySelector<HTMLElement>('.user-ms[data-ms-name="cal_assigned"]');
  let peopleChosen = assign !== undefined;
  let visibilityChosen = false;
  let applying = false;

  const calendar = () => {
    if (leavesLocalCalendar(panel.querySelector<HTMLSelectElement>('#event-sync-target')?.value)) return null;
    if (!calendarSelect) return defaultLocalCalendar();
    return state.localCalendars.find((item) => Number(item.id) === Number(calendarSelect.value)) ?? null;
  };

  const refresh = () => {
    const current = calendar();
    if (!current) return;
    const start = startValues(current);
    if (!peopleChosen && people) {
      const wanted = new Set(start.people);
      for (const box of people.querySelectorAll<HTMLInputElement>('.user-ms__checkbox')) box.checked = wanted.has(Number(box.value));
    }
    if (!visibilitySelect) return;
    if (!visibilityChosen) visibilitySelect.value = start.visibility;
    // Under "More settings", which is closed for a new event: open it, never close it.
    if (visibilitySelect.value !== 'all') visibilitySelect.closest('details')?.setAttribute('open', '');
    // The warnings and the iCloud lines under the visibility read both fields.
    applying = true;
    visibilitySelect.dispatchEvent(new Event('change', { bubbles: true }));
    applying = false;
  };

  people?.addEventListener('change', () => { peopleChosen = true; });
  visibilitySelect?.addEventListener('change', () => { if (!applying) visibilityChosen = true; });
  calendarSelect?.addEventListener('change', refresh);

  return {
    refresh,
    /**
     * The people the assignment may pick a sync target for (#1060): nobody while
     * the calendar carries presets - it was made for its people, so they must
     * not pull the event out of it.
     */
    peopleForTarget() {
      const current = calendar();
      const presets = current && (presetPeople(current).length > 0 || (current.default_visibility ?? 'all') !== 'all');
      return presets ? [] : getSelectedUserIds(panel, 'cal_assigned');
    },
  };
}
