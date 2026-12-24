/**
 * Module: OpenAPI schema helpers (strand 4S, S2)
 * Purpose: the shared building blocks of the component schemas - field
 *          shapes and property sets that schemas of more than one module
 *          use. Moved unchanged from server/openapi/schemas.js.
 */
import { MAX_MEMBER_IDS } from '../array-limits.js';
import { EVENT_VISIBILITY, MAX_REMINDER_OFFSETS } from '../../services/calendar-fields.js';
import {
  ROTATION_MODES, TASK_MAX_POINTS, TASK_PRIORITIES, TASK_REAL_STATUSES, TASK_VISIBILITY,
} from '../../services/task-fields.js';

// THE REQUEST SCHEMAS OF NOTES, BIRTHDAYS AND QUICK LINKS ARE CHECKED (#2810):
// validateRequest() runs them before every handler of these three modules, so
// they describe what the routes really accept - the tolerance the routes lived
// with is in the schema (null and "" as "no value", the visibility aliases),
// garbage is not (a number in a text field, an id written as text). Lengths
// count the raw value, the handlers count after trim; both apply.

/** A hex colour, or null / "" for "no colour" (the handlers read both as unset). */
export const optionalHexColor = { type: ['string', 'null'], pattern: '^(#[0-9A-Fa-f]{6})?$' };

/** `has_reminder` of a task or calendar entry: the bell in the lists (#2687). */
export const HAS_REMINDER_FIELD = {
  type: 'boolean',
  description: 'True when a reminder of the caller will notify for this entry: one that is not dismissed, from the rows `GET /reminders` and `GET /reminders/all` return for it. Reminders belong to one person, so two members can get different values for the same entry.',
};

export const calendarOccurrenceProperties = {
  series_id: { type: 'integer', minimum: 1 },
  recurrence_id: {
    type: 'string',
    pattern: '^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}:\\d{2}Z?)?$',
    description: 'The original occurrence, as RFC 5545 RECURRENCE-ID (#2034): `YYYY-MM-DD` for an all-day series, `YYYY-MM-DDTHH:MM:SSZ` (the original start in UTC) for a series with a time zone, `YYYY-MM-DDTHH:MM:SS` (floating wall time) for a local series without one. Up to v2.78.0 a timed occurrence was named by a `YYYY-MM-DD` day; linked occurrences stored before the change may still carry that form.',
  },
  is_occurrence_override: { type: 'boolean' },
  is_local_recurring_series: { type: 'boolean' },
  can_override_occurrence: { type: 'boolean' },
  can_detach_occurrence: { type: 'boolean', description: 'Legacy occurrence scopes for locally owned series that cannot use linked overrides, including outbound-synced and generated series.' },
  assignment_owner_id: { type: 'integer', minimum: 1 },
  attachment_owner_id: { type: 'integer', minimum: 1 },
  reminder_owner_id: { type: 'integer', minimum: 1 },
  reminder_anchor_start: { $ref: '#/components/schemas/CalendarDateOrDateTime' },
};

export const calendarOccurrenceMutationProperties = {
  title: { type: 'string', maxLength: 200 },
  description: { type: ['string', 'null'], maxLength: 5000 },
  start_datetime: { $ref: '#/components/schemas/CalendarDateOrDateTimeInput' },
  end_datetime: {
    oneOf: [
      { $ref: '#/components/schemas/CalendarDateOrDateTimeInput' },
      { type: 'null' },
    ],
  },
  all_day: { type: 'boolean' },
  location: { type: ['string', 'null'], maxLength: 200 },
  color: { type: ['string', 'null'], pattern: '^#[0-9A-Fa-f]{6}$' },
  icon: { type: 'string' },
  assigned_to: {
    oneOf: [
      { type: 'integer', minimum: 1 },
      {
        type: 'array',
        maxItems: MAX_MEMBER_IDS,
        uniqueItems: true,
        items: { type: 'integer', minimum: 1 },
      },
      { type: 'null' },
    ],
  },
  visibility: { type: 'string', enum: [...EVENT_VISIBILITY] },
  countdown: { type: 'boolean' },
  attachment_name: { type: ['string', 'null'] },
  attachment_data: {
    type: ['string', 'null'],
    description: 'A base64 data URL for a replacement attachment, or null to remove it. PNG, JPEG, WebP, GIF, PDF, plain text, Word and Excel files up to the upload limit; the bytes have to match the type. Any other value answers 400 with the sentence of its case and nothing is written.',
  },
  remove_attachment: { type: 'boolean' },
  document_folder_name: { type: 'string' },
  document_name: { type: 'string' },
  document_description: { type: ['string', 'null'] },
  reminder_offsets: {
    type: 'array',
    maxItems: MAX_REMINDER_OFFSETS,
    uniqueItems: true,
    items: { type: 'integer', minimum: 0 },
  },
};

export const calendarProviderTargetProperties = {
  target_google_calendar_id: { type: ['string', 'null'], maxLength: 2048 },
  target_caldav_account_id: { type: ['integer', 'null'], minimum: 1 },
  target_caldav_calendar_url: { type: ['string', 'null'], maxLength: 2048 },
  target_outlook_account_id: { type: ['integer', 'null'], minimum: 1 },
  target_outlook_calendar_id: { type: ['string', 'null'], maxLength: 2048 },
};

export const isoDay = (description: string) => ({ type: ['string', 'null'], format: 'date', description });
export const utcStamp = (description: string) => ({ type: 'string', format: 'date-time', description });
export const flag = (description: string) => ({ type: 'integer', enum: [0, 1], description });
export const SYNC_BOOKKEEPING = 'Bookkeeping of the sync; says nothing a client acts on.';

// The value lists of a task come from server/services/task-fields.js, which
// the task routes read too (#2810, group 11a).
export const taskPriority = { type: 'string', enum: [...TASK_PRIORITIES] };
export const taskVisibility = { type: 'string', enum: [...TASK_VISIBILITY] };

export const avatarField = (description: string) => ({
  type: ['string', 'null'],
  description: `${description} A cookie session gets a path (\`/api/v1/people/{id}/avatar?v=...\`), an API token or a device credential a data URL. Null without a picture.`,
});

// Eine Aufgabe, wie sie die Routen liefern: `t.*`, die Namen der Person und die
// Tags (server/routes/tasks/crud.ts). Flach und nicht ueber `allOf`, damit ein
// erzeugtes Modell keine verschachtelten Teile bekommt.
export const taskProperties = {
  id: { type: 'integer' },
  title: { type: 'string' },
  description: { type: ['string', 'null'], description: 'Free text. Lines in the form `- [ ]` and `- [x]` are a checklist, see `PATCH /tasks/{id}/check`.' },
  category: { type: 'string', description: 'Key of a task category, see `GET /tasks/meta/options`. Categories are managed per household, so this is not a fixed list.' },
  priority: taskPriority,
  status: {
    type: 'string',
    enum: [...TASK_REAL_STATUSES],
    description: 'The state of the task. `archived` is not a status here: filing away is the separate axis `archived_at`.',
  },
  start_date: isoDay('`YYYY-MM-DD`, a plain calendar day without a time zone.'),
  due_date: isoDay('`YYYY-MM-DD`, a plain calendar day without a time zone.'),
  due_time: { type: ['string', 'null'], pattern: '^\\d{2}:\\d{2}$', description: '`HH:MM`, wall-clock time of the household.' },
  assigned_to: { type: ['integer', 'null'], description: 'The primary assignee, the first of `assigned_users`.' },
  created_by: { type: 'integer' },
  parent_task_id: { type: ['integer', 'null'], description: 'Set on a subtask. There are at most two levels.' },
  is_recurring: flag('1 when the task repeats, in the form 0 or 1.'),
  recurrence_rule: { type: ['string', 'null'], description: 'RRULE of the series. A task synced over CalDAV may carry more than the vocabulary the API accepts.' },
  recurrence_from_completion: flag('1 when the next occurrence counts from the day of completion instead of the due date.'),
  recurrence_origin_id: { type: ['integer', 'null'], description: 'The task this one followed in its series.' },
  recurrence_series_id: { type: ['integer', 'null'] },
  points: { type: 'integer', minimum: 0, maximum: TASK_MAX_POINTS },
  visibility: taskVisibility,
  countdown: flag('1 when the task shows as a countdown.'),
  is_routine: flag('1 when the task is a routine (#1713).'),
  last_completion: {
    type: ['object', 'null'],
    description: 'On a routine in `GET /tasks` and `GET /tasks/{id}`: the newest completion of its series the caller may see, or null. Absent on other tasks.',
    properties: {
      completed_at: { type: 'string', format: 'date-time' },
      person_name: { type: ['string', 'null'] },
      source: { type: ['string', 'null'] },
    },
  },
  locked: flag('1 when the definition of the task is closed to everyone but its creator and administrators (#830).'),
  sort_order: { type: ['integer', 'null'], description: 'Rank in the hand order of the category, null without a rank.' },
  archived_at: { type: ['string', 'null'], format: 'date-time', description: 'UTC instant with `Z`, null while the task is not filed away.' },
  created_at: utcStamp('UTC instant with `Z`, to the second.'),
  updated_at: utcStamp('UTC instant with `Z`, to the second.'),
  external_source: { type: 'string', enum: ['local', 'caldav'], description: '`caldav` for a task that lives on a CalDAV reminder list.' },
  external_uid: { type: ['string', 'null'] },
  external_account_id: { type: ['integer', 'null'] },
  external_object_url: { type: ['string', 'null'] },
  external_rrule: { type: ['string', 'null'], description: 'RRULE of a series another app owns (iOS Reminders, Tasks.org), as that app wrote it; null otherwise. A rule Yuvomi can follow also arrives as `is_recurring`/`recurrence_rule`, and ticking the task off then moves the series on in that app. Otherwise ticking it off answers 409 `task_foreign_series` (#2506, #2515).' },
  target_caldav_account_id: { type: ['integer', 'null'], description: 'The reminder list a local task is sent to.' },
  target_caldav_list_url: { type: ['string', 'null'] },
  outbound_dirty: flag(SYNC_BOOKKEEPING),
  outbound_attempts: { type: 'integer', minimum: 0, description: SYNC_BOOKKEEPING },
  seen_on_server: flag(SYNC_BOOKKEEPING),
  assigned_name: { type: ['string', 'null'], description: 'Name of `assigned_to`.' },
  assigned_color: { type: ['string', 'null'], description: 'Colour of `assigned_to`.' },
  assigned_avatar: avatarField('Picture of `assigned_to`.'),
  assigned_users: { type: 'array', items: { $ref: '#/components/schemas/AssignedPerson' } },
  created_by_name: { type: ['string', 'null'], description: 'Display name of `created_by`.' },
  created_by_color: { type: ['string', 'null'], description: 'Avatar colour of `created_by`.' },
  created_by_avatar: avatarField('Picture of `created_by`.'),
  tags: { type: 'array', items: { type: 'string' }, description: 'Free-form labels, distinct from the single `category`.' },
  rotation_mode: { type: ['string', 'null'], enum: [...ROTATION_MODES, null], description: 'Rotation of a recurring series (#1763): `round_robin` hands every follow-up instance to the next member of `rotation_pool` in a fixed order, null without rotation.' },
  rotation_last_user: { type: ['integer', 'null'], description: 'Informational: the member the pointer names. The order reads `rotation_last_position`, never this field.' },
  rotation_last_position: { type: ['integer', 'null'], minimum: 0, description: 'The pointer: the pool position that received the last occurrence, null before the first hand-over.' },
  rotation_pool: { type: ['array', 'null'], items: { type: 'integer' }, description: 'Member ids in delivery order, deactivated members included, null when the task does not rotate.' },
  rotation_next_user: { type: ['integer', 'null'], description: 'The member the next occurrence goes to, by the same rule that hands it out; null when rotation is off or no member can take it.' },
};

export const taskRequired = [
  'id', 'title', 'description', 'category', 'priority', 'status', 'start_date', 'due_date', 'due_time',
  'assigned_to', 'created_by', 'parent_task_id', 'is_recurring', 'recurrence_rule', 'points', 'visibility',
  'countdown', 'locked', 'archived_at', 'created_at', 'updated_at', 'external_source',
  'rotation_mode', 'rotation_last_user', 'rotation_last_position',
  'assigned_name', 'assigned_color', 'assigned_avatar', 'assigned_users', 'tags',
  // created_by_name/_color/_avatar (2.100.0, #2451) stay optional although the server always
  // sends them: an app built against this spec still talks to older servers (DECISIONS.md).
];
