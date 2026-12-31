/**
 * Module: OpenAPI component schemas - calendar (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { MAX_BACKFILL_MOVES, MAX_MEMBER_IDS, MAX_ORDER_ROWS } from '../array-limits.js';
import {
  CALENDAR_NAME_MAX, EXTERNAL_CALENDAR_SOURCES, ICS_SUBSCRIPTION_NAME_MAX, MAX_REMINDER_OFFSETS,
  REMINDER_LIST_TARGETS, REMINDER_RULE_OFFSETS,
} from '../../services/calendar-fields.js';
import {
  calendarOccurrenceProperties, calendarOccurrenceMutationProperties, calendarProviderTargetProperties,
} from './helpers.ts';

// Was POST und PUT /calendar nehmen: die Felder eines Vorkommens ohne die
// Erinnerungen, die eine eigene Route haben, dazu Regel und Ziele.
const { reminder_offsets: _occurrenceOnly, ...calendarEventMutationProperties } = {
  ...calendarOccurrenceMutationProperties,
  ...calendarProviderTargetProperties,
  assigned_to: {
    description: 'One user id, a list with the primary assignee first, or null for nobody. New assignees have to be household members; an id without an account answers 400 `An assigned person no longer exists.` and nothing is written.',
    ...calendarOccurrenceMutationProperties.assigned_to,
  },
  icon: {
    type: 'string',
    description: 'One of the icon names of the event editor; an unknown name answers 400. Omitted, empty or blank means `calendar` on create and leaves it untouched on update.',
  },
  attachment_name: { type: ['string', 'null'], description: 'File name for a new attachment; falls back to `Attachment`. MIME type and size are read from `attachment_data`.' },
  attachment_data: {
    type: ['string', 'null'],
    description: 'A base64 data URL (`data:<mime>;base64,<bytes>`) for a new attachment. PNG, JPEG, WebP, GIF, PDF, plain text, Word, Excel and OpenDocument (ODT, ODS, ODP) files; the bytes have to match the type, and the file has to be non-empty and within the upload limit. Text that is no base64 data URL answers 400 `attachment_data must be a base64 data URL.`, every other case its own 400 sentence, and nothing is written.',
  },
  recurrence_rule: {
    type: ['string', 'null'],
    maxLength: 300,
    description: 'RRULE without the `RRULE:` prefix: `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, optional `INTERVAL`, `BYDAY`, for MONTHLY also one ordinal `BYDAY` instead (`3SU`, `-1FR`; 1 to 4 or -1) and `BYMONTHDAY=-1`, which limits a `BYDAY` beside it, and either `UNTIL` or `COUNT`. Null or empty ends the repetition. A value equal to the stored rule is accepted unchecked, so an imported series that carries more stays editable.',
  },
};

export const calendarSchemas = {
  CalendarImportInput: {
    type: 'object',
    description: 'Import an ICS document or URL into a household local calendar.',
    properties: {
      ics: { type: 'string', description: 'Raw ICS file text. Required when url is omitted.' },
      // No `format: uri` (#2810): an address that does not parse answers the
      // route's own `calendar_ics_url_invalid`, which the page translates.
      url: { type: 'string', description: 'Shared calendar URL (https:// or webcal://). Required when ics is omitted.' },
      color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$', description: 'Fallback event color for imported events without their own color.' },
      local_calendar_id: { type: 'integer', minimum: 1, description: 'Target local calendar. Omit to use the default calendar.' },
      assignee_user_ids: {
        type: 'array', maxItems: MAX_MEMBER_IDS, uniqueItems: true, items: { type: 'integer', minimum: 1 },
        description: 'People for this run (#1940), household members only; not stored. Every new event of the run is assigned to them (the first one primary). An event the caller already imported with the same UID - in any local calendar - is not created again: the people are added to the ones already on it, nobody is removed and nothing else changes. Omit for the behaviour without people.',
      },
      assignee_user_id: { type: 'integer', minimum: 1, description: 'One person, the short form of `assignee_user_ids`.' },
    },
    oneOf: [{ properties: { ics: { type: 'string' } }, required: ['ics'] }, { properties: { url: { type: 'string' } }, required: ['url'] }],
  },
  LocalCalendarCreateInput: {
    type: 'object', required: ['name'],
    properties: {
      // The length stays the route's check (#2810): an empty or too long
      // name answers `calendar_name_invalid` with `params.limit`.
      name: { type: 'string', description: `Trimmed, 1 to ${CALENDAR_NAME_MAX} characters; otherwise 400 with \`reason: calendar_name_invalid\` and \`params: { limit }\`.` },
      color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$', description: 'Omitted: `#007AFF`.' },
      default_assignee_user_ids: { type: 'array', maxItems: MAX_MEMBER_IDS, items: { type: 'integer', minimum: 1 }, description: 'Household members the app preselects for a new event in this calendar. Omitted: nobody.' },
      default_visibility: { type: 'string', enum: ['all', 'assignees', 'private'], description: 'The visibility the app preselects for a new event in this calendar. Omitted: `all`.' },
    },
  },
  LocalCalendarReorderInput: {
    type: 'object', required: ['order'], properties: {
      order: { type: 'array', maxItems: MAX_ORDER_ROWS, uniqueItems: true, items: { type: 'integer', minimum: 1 } },
    },
  },
  LocalCalendarUpdateInput: {
    type: 'object',
    minProperties: 1,
    properties: {
      name: { type: 'string', description: `Trimmed, 1 to ${CALENDAR_NAME_MAX} characters; otherwise 400 with \`reason: calendar_name_invalid\` and \`params: { limit }\`.` },
      color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' },
      sort_order: { type: 'integer', minimum: 0 },
      default_assignee_user_ids: { type: 'array', maxItems: MAX_MEMBER_IDS, items: { type: 'integer', minimum: 1 }, description: 'Household members the app preselects for a new event in this calendar. Replaces the set; an empty list clears it.' },
      default_visibility: { type: 'string', enum: ['all', 'assignees', 'private'], description: 'The visibility the app preselects for a new event in this calendar.' },
    },
  },
  LocalCalendarDeleteInput: {
    type: 'object',
    additionalProperties: false,
    properties: {
      mode: { type: 'string', enum: ['move', 'delete'], description: 'Omit or `move` to reassign the calendar\'s events; `delete` removes the ones the caller could delete one by one and moves the rest to the default calendar.' },
      target_calendar_id: { type: 'integer', minimum: 1, description: '`move` only. Omit for the default calendar.' },
    },
  },
  IcsSubscriptionCreateInput: {
    type: 'object',
    description: 'A new ICS subscription. Name, address and colour are required; name and address are the route\'s checks, each with its own answer: an empty or too long name carries `calendar_subscription_name_invalid`, an address that does not parse `calendar_ics_url_invalid`, another scheme `calendar_ics_url_scheme`.',
    properties: {
      name: { type: 'string', description: `Trimmed, 1 to ${ICS_SUBSCRIPTION_NAME_MAX} characters.` },
      url: { type: 'string', description: 'https:// or webcal:// (with ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK also http://).' },
      color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' },
      shared: { type: 'boolean', description: 'Visible to the whole household; otherwise only to its creator. Default false.' },
      default_assignee_user_ids: { type: 'array', maxItems: MAX_MEMBER_IDS, items: { type: 'integer', minimum: 1 } },
      default_assignee_user_id: { type: ['integer', 'null'], minimum: 1 },
      reminder_offsets: {
        type: ['array', 'null'],
        maxItems: MAX_REMINDER_OFFSETS,
        items: { type: 'integer', enum: [...REMINDER_RULE_OFFSETS] },
        description: 'Optional lead times in minutes before event start for assigned members (null or [] clears).',
      },
    },
  },
  IcsSubscriptionUpdateInput: {
    type: 'object',
    description: 'Every field is optional: what is left out stays as stored. The default assignees change only when one of the two assignee fields is sent.',
    properties: {
      name: { type: 'string', description: `Trimmed, 1 to ${ICS_SUBSCRIPTION_NAME_MAX} characters; otherwise 400 with \`reason: calendar_subscription_name_invalid\`.` },
      color: { type: 'string', pattern: '^#[0-9A-Fa-f]{6}$' },
      shared: { type: 'boolean' },
      default_assignee_user_ids: { type: 'array', maxItems: MAX_MEMBER_IDS, items: { type: 'integer', minimum: 1 } },
      default_assignee_user_id: { type: ['integer', 'null'], minimum: 1 },
      reminder_offsets: {
        type: ['array', 'null'],
        maxItems: MAX_REMINDER_OFFSETS,
        items: { type: 'integer', enum: [...REMINDER_RULE_OFFSETS] },
        description: 'Optional lead times in minutes before event start for assigned members (null or [] clears).',
      },
    },
  },
  CalendarFeedOptionsInput: {
    type: 'object',
    description: 'At least one of the two switches; the one left out stays as stored.',
    properties: {
      showAssignees: { type: 'boolean', description: 'Name the assignees in the event description of the feed.' },
      includeBirthdays: { type: 'boolean', description: 'Carry the birthday events; true by default.' },
    },
    anyOf: [
      { properties: { showAssignees: { type: 'boolean' } }, required: ['showAssignees'] },
      { properties: { includeBirthdays: { type: 'boolean' } }, required: ['includeBirthdays'] },
    ],
  },
  GoogleCalendarSelectionInput: {
    type: 'object',
    required: ['calendarId', 'enabled'],
    description: 'One calendar of the connected Google account switched on or off; a sync runs right after. An id that is blank after trimming answers 400 from the route.',
    properties: {
      calendarId: { type: 'string', description: 'The `id` from `GET /calendar/google/calendars`.' },
      enabled: { type: 'boolean' },
    },
  },
  GoogleReadonlyInput: {
    type: 'object',
    required: ['readonly'],
    properties: {
      readonly: { type: 'boolean', description: 'true: nothing is written to Google, events are only read.' },
    },
  },
  ExternalCalendarAssigneesInput: {
    type: 'object',
    required: ['source', 'external_id'],
    // One of the two is required (#2810 group 10b c): the route always
    // writes the set, and a body without either emptied it silently.
    // Each branch names its property (Ajv strictRequired); the full
    // schema of both stays under `properties`.
    anyOf: [
      { properties: { default_assignee_user_ids: { type: 'array', maxItems: MAX_MEMBER_IDS } }, required: ['default_assignee_user_ids'] },
      { properties: { default_assignee_user_id: { type: ['integer', 'null'] } }, required: ['default_assignee_user_id'] },
      { properties: { reminder_offsets: { type: ['array', 'null'], maxItems: MAX_REMINDER_OFFSETS } }, required: ['reminder_offsets'] },
    ],
    description: 'The calendar by provider and its id there, plus default assignees and/or reminder rule offsets. Each field is optional as long as at least one of the three is sent; omitting a field leaves it unchanged (#1408). `[]` or `null` clears the respective setting. An `external_id` that is blank after trimming answers 400 from the route; a calendar that is neither synced nor offered by its account answers 404.',
    properties: {
      source: { type: 'string', enum: [...EXTERNAL_CALENDAR_SOURCES] },
      external_id: { type: 'string', description: 'Google calendar id, CalDAV calendar URL or Apple calendar id.' },
      default_assignee_user_ids: { type: 'array', maxItems: MAX_MEMBER_IDS, items: { type: 'integer', minimum: 1 } },
      default_assignee_user_id: { type: ['integer', 'null'], minimum: 1 },
      reminder_offsets: {
        type: ['array', 'null'],
        maxItems: MAX_REMINDER_OFFSETS,
        items: { type: 'integer', enum: [...REMINDER_RULE_OFFSETS] },
        description: 'Lead times in minutes before event start for assigned members (null or [] clears).',
      },
    },
  },
  DefaultAssigneeBackfillInput: {
    type: 'object',
    required: ['expected_count'],
    description: 'The count and token the confirmation was based on, and the picked moves. Each move names its event and both sets of people as the preview listed them (`from_user_ids`, `to_user_ids`) or, the earlier form, one person each (`from_user_id`, `to_user_id`); a move with neither form, an event listed twice or more entries than the preview shows answer 400 from the route.',
    properties: {
      expected_count: { type: 'integer', minimum: 0 },
      expected_token: { type: ['string', 'null'], pattern: '^[0-9a-f]{64}$', description: 'The `token` of the count. Without it only the count is compared.' },
      moves: {
        type: ['array', 'null'],
        maxItems: MAX_BACKFILL_MOVES,
        items: {
          type: 'object',
          required: ['event_id'],
          properties: {
            event_id: { type: 'integer', minimum: 1 },
            from_user_ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer', minimum: 1 } },
            to_user_ids: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'integer', minimum: 1 } },
            from_user_id: { type: 'integer', minimum: 1 },
            to_user_id: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
  },
  AppleConnectInput: {
    type: 'object',
    required: ['url', 'username', 'password'],
    description: 'The iCloud CalDAV access; nothing of it is ever returned. A `url` that does not start with http(s) answers 400 with `reason: apple_url_invalid`; an empty or too long username or password answers 400 from the route.',
    properties: {
      url: { type: 'string', description: 'The CalDAV address, e.g. `https://caldav.icloud.com`.' },
      username: { type: 'string', description: 'The Apple ID, at most 254 characters.' },
      password: { type: 'string', writeOnly: true, description: 'An app-specific password, at most 4096 characters, not trimmed.' },
    },
  },
  CaldavAccountCreateInput: {
    type: 'object',
    required: ['name', 'caldavUrl', 'username', 'password'],
    description: 'A new CalDAV account; the connection is tested before it is saved. An empty field answers 400 from the route.',
    properties: {
      name: { type: 'string' },
      caldavUrl: { type: 'string' },
      username: { type: 'string' },
      password: { type: 'string', writeOnly: true, description: 'At most 4096 characters, not trimmed.' },
    },
  },
  CaldavAccountUpdateInput: {
    type: 'object',
    description: 'Every field is optional; an omitted or empty `password` keeps the stored one (see the operation).',
    properties: {
      name: { type: 'string' },
      caldavUrl: { type: 'string' },
      username: { type: 'string' },
      password: { type: 'string', writeOnly: true, description: 'At most 4096 characters, not trimmed.' },
    },
  },
  CaldavCalendarSelectionInput: {
    type: 'object',
    required: ['calendarUrl', 'enabled'],
    properties: {
      calendarUrl: { type: 'string', description: 'The `calendarUrl` from `GET /calendar/caldav/accounts/{id}/calendars`.' },
      enabled: { type: 'boolean' },
      deleteEvents: { type: 'boolean', description: 'With `enabled: false`, also delete the events already taken over from this calendar. Default false.' },
    },
  },
  CaldavReminderListUpdateInput: {
    type: 'object',
    required: ['listUrl'],
    description: 'The list by its URL and at least one change: `enabled`, `targetModule` or the default assignees (otherwise 400 from the route). What is left out stays as stored.',
    properties: {
      listUrl: { type: 'string', description: 'The `listUrl` from `GET /calendar/caldav/accounts/{id}/reminder-lists`.' },
      enabled: { type: 'boolean' },
      targetModule: { type: 'string', enum: [...REMINDER_LIST_TARGETS] },
      defaultAssigneeUserIds: { type: 'array', maxItems: MAX_MEMBER_IDS, items: { type: 'integer', minimum: 1 } },
      defaultAssigneeUserId: { type: ['integer', 'null'], minimum: 1 },
    },
  },
  OutlookAccountUpdateInput: {
    type: 'object',
    description: 'Every field is optional; what is left out stays as stored. Auto-sync is on once both the calendar and the owner are set.',
    properties: {
      name: { type: 'string' },
      autoSyncCalendarId: { type: ['string', 'null'], description: 'A writable calendar of the account; `null` or `""` switches auto-sync off.' },
      ownerUserId: { type: ['integer', 'null'], minimum: 1, description: 'The household member whose visible events are pushed; `null` clears it.' },
    },
  },
  OutlookCalendarSelectionInput: {
    type: 'object',
    required: ['calendarId', 'enabled'],
    properties: {
      calendarId: { type: 'string', description: 'The `calendarId` from `GET /calendar/outlook/accounts/{id}/calendars`.' },
      enabled: { type: 'boolean' },
    },
  },
  CalendarExceptionInput: {
    type: 'object',
    description: 'The occurrence to exclude: `recurrence_id` as the calendar reads return it, or the former `date` (`YYYY-MM-DD`). Whether the value is an occurrence key is the route\'s check: otherwise 400 with `reason: malformed_recurrence_id`, also when both are missing.',
    properties: {
      recurrence_id: { type: ['string', 'null'] },
      date: { type: ['string', 'null'] },
    },
  },
  CalendarOverrideOrphanConflict: {
    type: 'object',
    required: ['error', 'code', 'conflict', 'orphaned_override_count'],
    properties: {
      error: { type: 'string' },
      code: { type: 'integer', const: 409 },
      conflict: { type: 'string', const: 'calendar_override_orphans' },
      orphaned_override_count: { type: 'integer', minimum: 0 },
    },
  },
  OutlookAutoSyncOverrideConflict: {
    type: 'object',
    required: ['error', 'code', 'conflict', 'linked_override_count'],
    properties: {
      error: { type: 'string' },
      code: { type: 'integer', const: 409 },
      conflict: { type: 'string', const: 'outlook_auto_sync_overrides' },
      reason: { type: 'string', const: 'outlook_auto_sync_overrides' },
      linked_override_count: { type: 'integer', minimum: 1 },
    },
  },
  CalendarDateOrDateTimeInput: {
    description: 'A calendar date or date-time accepted by calendar mutations. What is stored is household wall-clock time: a value without offset is taken as such, a value with Z or a numeric offset is converted into the household time zone.',
    oneOf: [
      {
        type: 'string',
        format: 'date',
        pattern: '^\\d{4}-\\d{2}-\\d{2}$',
        description: 'Date-only value in YYYY-MM-DD form.',
      },
      {
        type: 'string',
        pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?$',
        description: 'Yuvomi local wall-clock value in the household time zone. Seconds and fractional seconds are optional and are dropped; stored as YYYY-MM-DDTHH:MM.',
      },
      {
        type: 'string',
        pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})$',
        description: 'UTC or numeric-offset input. Read as an instant and converted into household wall-clock time, stored as YYYY-MM-DDTHH:MM - 2026-09-21T16:00:00Z in a Europe/Berlin household becomes 2026-09-21T18:00. For an all-day event only the date counts: the value is stored as its YYYY-MM-DD date as sent, so a midnight-UTC start stays on its day west of UTC. In the hour a DST change repeats, two instants map to the same wall-clock time; the stored value cannot tell them apart, so one of the two reads back an hour off.',
      },
    ],
  },
  CalendarEventCreateInput: {
    type: 'object',
    required: ['title', 'start_datetime'],
    properties: {
      ...calendarEventMutationProperties,
      local_calendar_id: {
        type: ['integer', 'null'],
        minimum: 1,
        description: 'A local calendar of the household. Omit or send null for the default calendar. Not together with a sync target (400).',
      },
    },
  },
  CalendarEventUpdateInput: {
    type: 'object',
    description: 'Every field is optional: what is left out stays as stored. Null in `end_datetime`, `description` or `location` clears the field, null in `color` clears the event\'s own colour.',
    properties: {
      ...calendarEventMutationProperties,
      // No `maxLength` here (#2810): a synced series stores its rule as
      // the server sends it, without a limit, and the edit form sends
      // the stored rule back unchanged. The route takes a rule equal to
      // the stored one unchecked (#756) and checks the length of a new one.
      recurrence_rule: {
        type: ['string', 'null'],
        description: 'As on create; a new rule may be at most 300 characters. A value equal to the stored rule is accepted unchecked, whatever its length, so an imported series that carries more stays editable.',
      },
      local_calendar_id: {
        type: 'integer',
        minimum: 1,
        description: 'Moves a local event to another local calendar. Null answers 400, and so does an event that is no local one.',
      },
      remove_attachment: { type: 'boolean', description: 'Unlinks the attachment; the document stays in the library.' },
      remove_from_icloud: { type: 'boolean', description: 'For an event of the single iCloud connection (`external_source` is `apple`) whose visibility is, or becomes with this request, `private` or `assignees`: deletes it in iCloud and keeps it here. The event stays connected (`external_source` is `apple`, `icloud_removal_pending` is `true`) until iCloud has deleted it, then it is a local event. If iCloud keeps refusing, it stays connected with its visibility unchanged, carries `icloud_removal_refused`, and the request may be sent again. `false` gives a refused removal up, so that the event syncs again; it has no effect while the removal still waits. Without the field a refused removal stays as it is. Making it visible to everyone before that withdraws the removal. A series takes its changed occurrences along. Without effect on any other event.' },
      confirmed_orphan_count: { type: 'integer', minimum: 0, description: 'The count from a 409 with `calendar_override_orphans`, see the operation.' },
    },
  },
  LocalCalendarListItem: {
    type: 'object',
    required: ['id', 'name', 'color', 'is_default', 'sort_order', 'feed_token', 'feed_url', 'event_count', 'uploads_to_icloud'],
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      color: { type: 'string', description: 'Colour as #RRGGBB.' },
      is_default: { type: 'boolean' },
      sort_order: { type: 'integer', minimum: 0 },
      feed_token: { type: ['string', 'null'], description: 'Null without an active feed, and always for anyone but an administrator.' },
      feed_url: { type: ['string', 'null'], description: 'Null without an active feed, and always for anyone but an administrator.' },
      default_assignee_user_ids: { type: 'array', items: { type: 'integer' }, description: 'Household members the app preselects for a new event in this calendar, in the order chosen.' },
      default_visibility: { type: 'string', enum: ['all', 'assignees', 'private'], description: 'The visibility the app preselects for a new event in this calendar.' },
      event_count: { type: 'integer', minimum: 0, description: 'Events of this calendar the caller can see.' },
      uploads_to_icloud: { type: 'boolean' },
    },
  },
  EventCommentInput: {
    type: 'object',
    required: ['comment'],
    properties: {
      comment: { type: 'string', description: 'Trimmed; empty or longer than 5000 characters answers 400. `@Name` mentions notify the members named.' },
    },
  },
  CalendarEventResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/CalendarEvent' },
    },
    required: ['data'],
  },
  CalendarOccurrence: {
    allOf: [
      { $ref: '#/components/schemas/CalendarEvent' },
      {
        type: 'object',
        properties: calendarOccurrenceProperties,
        required: [
          'series_id',
          'recurrence_id',
          'is_occurrence_override',
          'is_local_recurring_series',
          'can_override_occurrence',
          'can_detach_occurrence',
          'assignment_owner_id',
          'attachment_owner_id',
          'reminder_owner_id',
          'reminder_anchor_start',
        ],
      },
    ],
  },
  CalendarOccurrenceResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/CalendarOccurrence' },
    },
    required: ['data'],
  },
  CalendarOccurrenceOnlyMutation: {
    type: 'object',
    description: 'Editable fields for one occurrence. Omitted fields inherit their current or series value.',
    properties: calendarOccurrenceMutationProperties,
  },
  CalendarOccurrenceFollowingMutation: {
    type: 'object',
    description: 'Editable fields for a successor series. Omitted fields inherit from the original series.',
    properties: {
      ...calendarOccurrenceMutationProperties,
      ...calendarProviderTargetProperties,
      recurrence_rule: { type: ['string', 'null'], maxLength: 300 },
      local_calendar_id: { type: ['integer', 'null'], minimum: 1, description: 'Moves the successor series to this local calendar. Omit to keep the current one; null moves it to the default calendar. Not together with a sync target (400).' },
      confirmed_orphan_count: { type: 'integer', minimum: 0 },
    },
  },
  CalendarEventsResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'array',
        items: { $ref: '#/components/schemas/CalendarEvent' },
      },
      from: { type: 'string', format: 'date' },
      to: {
        type: 'string',
        description: 'The end of the window. Without `to` it is the 31st of the current month, also in a shorter month, so read it as text and not as a date.',
      },
    },
    required: ['data'],
  },
};
