import { op } from '../helpers.js';
import { EVENT_LIMIT_DEFAULT, EVENT_LIMIT_STEPS } from '../../../public/shared/dashboard-event-limit.ts';
import { TEXTS, TEXT_OR_TEXTS } from '../lenient-query.js';

/* THE QUERY OF THE OVERVIEW IS LENIENT BY PROMISE (#2810, decision 9 of group
 * 10). Every parameter below says what an unknown, empty or repeated value
 * means - all appointments, the personal version, five events, the parameter
 * left out - and stored layouts, wall tablets and older browsers send such
 * values. So `schema` documents what a client should send and `x-accepts`
 * (#3035, server/openapi/lenient-query.js) is what validateRequest() checks:
 * text, or a list of texts for a scalar that may come repeated
 * (`events_limit=5&events_limit=8`). server/services/overview-query.ts reads
 * the values; its cap of 50 per selection is the `maxItems` below. */
const SELECTION_MAX = 50;
/** @param {Record<string, unknown>} items */
const selection = (items) => ({ type: 'array', items, maxItems: SELECTION_MAX });
const POSITIVE_IDS = selection({ type: 'integer', minimum: 1 });

export function dashboardPaths() {
  return {
    '/api/v1/dashboard/versions': {
      get: op({
        summary: 'Change numbers of tasks, calendar and rewards',
        operationId: 'getDashboardVersions',
        tag: 'Dashboard',
        description: 'One `{ area, version }` per area (`calendar`, `rewards`, `tasks`). The number says *that* an area changed, never *what*, and counts '
          + 'only what the calling account sees: '
          + 'database triggers move it on every change to tasks, their assignments, tags, completions and rotation order, to reward '
          + 'bookings, requests, the reward catalogue and who takes part, to events, their assignments and skipped days, and to the name, colour or picture of a member '
          + 'or a member who leaves, whoever writes (app, API, MCP, CalDAV and calendar syncs). '
          + 'A client polls it and reloads its own data when a number goes up. An area the caller may not read is not listed. '
          + 'A successful write may carry the header `X-Live-Receipt` (`area:before:after`, comma separated) with what that '
          + 'request itself moved, so the writer can tell its own change apart.',
        responses: {
          200: {
            description: 'OK',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/LiveVersionsResponse' } } },
          },
          401: { description: 'Unauthorized' },
        },
      }),
    },
    '/api/v1/dashboard': {
      get: op({
        summary: 'Get dashboard data',
        operationId: 'getDashboard',
        tag: 'Dashboard',
        description: 'Aggregated data for every overview tile. Optional query parameters filter tasks, upcoming events and pinned notes before row limits and counts are computed. Task filters apply to every task slice (`urgentTasks`, `openTaskCount`, `overdueTaskCount`, `memberTodayTasks`, `tasksDoneToday`, `wallTasks`); note filters apply to `pinnedNotes`, `pinnedNotesCount` and `notesTotal` alike. Event filters apply to both `upcomingEvents` and `weekEvents` (the events touching the household days from yesterday to a week ahead, in a compact shape for the week strip of the calendar tile). The browser derives these filters from per-widget `options` stored in `dashboard_widgets`. `upcomingEvents` counts only appointments that have not ended toward its five-item cap; already ended ones of today (end before now in the household time zone, never all-day ones) come along outside the cap. `familyEvents` feeds the Family card: per household member the appointments of today (ended ones included) and the next coming ones, merged once; the `events_scope` filter does not apply to it, `events_birthdays` does. `familyStatuses` also feeds the Family card: the active (non-expired) availability status of every household member who set one (#1591), no module gate, plus derived `away` entries (`source: "schedule"`, `note: null`) for members with a full-day Schedule absence (vacation or sick) today when Schedule is enabled and readable. The household answer (`?audience=household`) carries the self-set entries only, without `note`; a paired display never gets a `note`. `wallTasks` feeds wall mode: per household member the tasks of today by title (`open`: not done and due today or earlier; `done`: done and due today, or overdue and ticked off today in the household time zone), at most six titles each next to the uncapped `open_count` and `done_count`. Unlike every other task slice it carries only tasks with visibility `all`, whoever the caller is: a wall tablet is not a person. `wastePickups` lists the collections of today and tomorrow (Waste module), `myShiftsToday` the own shifts of the caller of today (Schedule module); both are empty when the module is denied. `splitBalance` (`{ net, positions }`) lists what the caller has open in shared expenses: net per currency and each open position from the settle-up view of the caller\'s active groups (the same balances as `GET /split-expenses/groups/{id}/balances`), household currency first; it is empty without `budget` read access. A module the household has switched off (`disabled_modules` in `/preferences`) is left out the same way as a denied one: its fields stay in the response with their empty values. `birthdays` is a switch of its own here, so the birthday fields follow it rather than the `calendar` switch, and `upcomingEvents`, `weekEvents` and `familyEvents` carry no birthday events while it is off.',
        params: [
          {
            name: 'notes_category',
            in: 'query',
            required: false,
            description: 'Limit pinned notes to those carrying every selected category (AND). Repeatable positive category IDs, deduplicated and capped at 50. Omitted or empty means all visible pinned notes. Only household categories and the caller\'s own personal categories may match; another user\'s personal category cannot reveal notes.',
            schema: POSITIVE_IDS,
            'x-accepts': TEXTS,
            style: 'form',
            explode: true,
          },
          {
            name: 'tasks_category',
            in: 'query',
            required: false,
            description: 'Limit tasks to these categories. Repeatable; several values combine with OR, at most 50 count. Omitted or empty means every category.',
            schema: selection({ type: 'string' }),
            'x-accepts': TEXTS,
          },
          {
            name: 'audience',
            in: 'query',
            required: false,
            description: '`household` asks for the version for a shared surface (wall mode): an allowlist. The response then carries only the keys a wall draws: `users`, `upcomingEvents`, `birthdays`, `urgentTasks`, `tasksDoneToday`, `wallTasks`, `todayMeals`, `shoppingOpenCount`, `wastePickups`, of `pantryExpiring` the fields `todayItems` and `todayCount`, and of `housekeeping` the fields `present`, `presentSince` and `workerName`. Tasks and appointments in them are those the whole household may see - visibility `all`, appointments from ICS subscriptions only from shared ones - whoever the caller is, creator and assignees included; `events_scope=mine` is ignored. Every other key keeps its place in the same empty form as for a caller without the module - notes, `budget`, `splitBalance`, `quicklinks`, `countdowns`, the counters and week/family slices of tasks and calendar, `housekeeping.unpaidAmount`, and what belongs to the caller alone (`health`, `fasting`, `nutrition`, `myShiftsToday`, `rewards`); `shoppingTile` is absent. A key added to this response later is empty for this audience until it is put on the list. The parameter only narrows the response, so it needs no scope of its own. Anything else means the personal version; for a paired display its task parts (`urgentTasks`, the task counts, `memberTodayTasks`, `tasksDoneToday` and the task countdowns) still hold only tasks with visibility `all` and its event parts (`upcomingEvents`, `weekEvents`, `familyEvents` and the event countdowns) only the appointments of this audience (the wall rule), even one that names the display as an assignee.',
            schema: { type: 'string', enum: ['household'] },
            'x-accepts': TEXT_OR_TEXTS,
          },
          {
            name: 'events_scope',
            in: 'query',
            required: false,
            description: '`mine` limits appointments to those assigned to the calling user - among the assignees, so an unassigned event is not "mine" (same reading as the calendar module). A paired display has no assignments of its own, so for it `mine` reads as all appointments. Anything else means all appointments.',
            schema: { type: 'string', enum: ['all', 'mine'] },
            'x-accepts': TEXT_OR_TEXTS,
          },
          {
            name: 'events_birthdays',
            in: 'query',
            required: false,
            description: '`hide` drops appointments that belong to a birthday entry from `upcomingEvents` and `weekEvents`, so a household that already shows the Birthdays tile does not read them twice. Applied before the cap (`events_limit`), so the freed rows are filled with the next real appointments. Anything else keeps them - birthdays are in by default.',
            schema: { type: 'string', enum: ['show', 'hide'] },
            'x-accepts': TEXT_OR_TEXTS,
          },
          {
            name: 'shopping_list',
            in: 'query',
            required: false,
            description: 'Which lists the shopping tile shows. Repeatable positive list IDs, deduplicated and capped at 50. The selection applies to the tile only: with it the response carries an extra field `shoppingTile` = `{ lists, openCount, listCount }` - the selected lists (at most three, also those without open items, lists with open items first, each with up to six open items), the open items within the selection, and how many selected lists exist. `shoppingLists`, `shoppingOpenCount` and `shoppingOpenLists` are never affected and keep counting across all lists. IDs of lists that do not exist are dropped; when none of the IDs exists, or the value is not an ID, the request answers like one without the parameter and `shoppingTile` is absent. A caller without access to shopping gets the empty shopping payload and no `shoppingTile`.',
            schema: POSITIVE_IDS,
            'x-accepts': TEXTS,
            style: 'form',
            explode: true,
          },
          {
            name: 'events_calendar',
            in: 'query',
            required: false,
            description: 'Which calendars the appointments come from, under the keys of the calendar module: `local:<id>` for an own calendar, `cal:<id>` for a synced one (CalDAV, Google), `sub:<id>` for an ICS subscription - the `key` values of `sources` from `GET /calendar/calendars`, the catalogue the selection is checked against. Repeatable, deduplicated and capped at 50; a value of any other shape is dropped. Applies to `upcomingEvents` and `weekEvents` before the cap (`events_limit`), not to `familyEvents`. Appointments that belong to no calendar (birthdays, housekeeping visits) always pass; birthdays have `events_birthdays`. Keys the caller cannot choose (a deleted calendar, a removed subscription, a disconnected account, another member\'s private subscription) are dropped; when none is left the request answers like one without the parameter, never with an empty list.',
            // The key shape of server/services/calendar-selection.js.
            schema: selection({ type: 'string', pattern: '^(local|cal|sub):[1-9][0-9]{0,14}$' }),
            'x-accepts': TEXTS,
            style: 'form',
            explode: true,
          },
          {
            name: 'events_limit',
            in: 'query',
            required: false,
            // The steps come from the one list route and tile share (#1680).
            description: `How many upcoming appointments \`upcomingEvents\` lists: ${EVENT_LIMIT_STEPS.map((step) => `\`${step}\``).join(', ')}. The value is matched against exactly these; anything else - omitted, empty, repeated, \`7\`, \`500\` - means \`${EVENT_LIMIT_DEFAULT}\`. Appointments of today that have already ended come on top and do not count against it. \`weekEvents\` and \`familyEvents\` are not affected.`,
            schema: { type: 'integer', enum: [...EVENT_LIMIT_STEPS], default: EVENT_LIMIT_DEFAULT },
            'x-accepts': TEXT_OR_TEXTS,
          },
        ],
        // No 400: lenient as the query is, the check refuses no query the
        // URL parser can produce (text or a list of texts per name).
        responses: {
          200: {
            description: 'The data of the overview. Depending on module access it can carry further fields that are not described here.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DashboardResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}
