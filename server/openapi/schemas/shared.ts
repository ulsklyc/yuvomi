/**
 * Module: OpenAPI component schemas - used by more than one module (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { NOTE_CATEGORY_NAME_MAX_LENGTH } from '../../../public/shared/note-category-name.ts';
import { FAMILY_ROLES } from '../../services/auth-fields.js';
import {
  calendarOccurrenceProperties, calendarProviderTargetProperties, utcStamp, flag, SYNC_BOOKKEEPING, taskVisibility, avatarField,
  HAS_REMINDER_FIELD,
} from './helpers.ts';

export const sharedSchemas = {
  ApiError: {
    type: 'object',
    properties: {
      error: { type: 'string' },
      code: { type: 'integer' },
      reason: { type: 'string' },
      params: {
        type: 'object',
        additionalProperties: { type: 'integer' },
        description: 'Only next to a `reason` whose cause carries a number (waste import and URL sources): the limit or status itself, e.g. `{ "limit_mb": 5 }`, so a client can put it into its own sentence instead of parsing `error`.',
      },
      storage_code: { $ref: '#/components/schemas/DocumentStorageErrorCode' },
      fields: {
        type: 'array',
        description: 'Only on a refusal against the schema of the operation: what the request got wrong, at most ten entries. The `reason` beside it is the first entry\'s own `reason`, or `"validation"` when that entry has none. Never carries a value of the request.',
        items: {
          type: 'object',
          required: ['path', 'rule'],
          properties: {
            path: { type: 'string', description: 'Place and pointer, e.g. `body/title`, `query/limit`, `path/id`; for a missing property its name is appended. Cut to 120 characters.' },
            rule: { type: 'string', description: 'The JSON Schema keyword that failed, e.g. `type`, `required`, `maxLength`, `enum`, `format`.' },
            reason: { type: 'string', description: 'The documented `reason` of the operation for this rule, when its schema names one (annotation `x-reason`); absent otherwise.' },
          },
        },
      },
    },
  },
  NoteCategory: {
    type: 'object',
    required: ['id', 'name', 'scope', 'sort_order'],
    properties: {
      id: { type: 'integer' },
      name: { type: 'string', minLength: 1, maxLength: NOTE_CATEGORY_NAME_MAX_LENGTH },
      scope: { type: 'string', enum: ['personal', 'household'] },
      owner_user_id: { type: ['integer', 'null'] },
      sort_order: { type: 'integer' },
    },
  },
  Note: {
    type: 'object',
    required: ['id', 'content', 'pinned', 'categories'],
    properties: {
      id: { type: 'integer' },
      title: { type: ['string', 'null'] },
      content: { type: 'string' },
      color: { type: 'string' },
      pinned: { type: 'integer', enum: [0, 1] },
      visibility: { type: 'string', enum: ['all', 'private'] },
      locked: { type: 'integer', enum: [0, 1] },
      created_by: { type: ['integer', 'null'] },
      creator_name: { type: ['string', 'null'] },
      categories: { type: 'array', items: { $ref: '#/components/schemas/NoteCategory' } },
    },
  },
  DocumentStorageErrorCode: {
    type: 'string',
    description: 'Stable machine-readable code for document-storage failures.',
    enum: [
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'DOCUMENT_STORAGE_NOT_CONFIGURED',
      'DOCUMENT_STORAGE_UPLOAD_FAILED',
      'DOCUMENT_STORAGE_READ_FAILED',
      'DOCUMENT_STORAGE_DELETE_FAILED',
      'DOCUMENT_STORAGE_CLEANUP_FAILED',
      'DOCUMENT_STORAGE_TOO_LARGE',
      'DOCUMENT_STORAGE_CONNECTION_TEST_FAILED',
      'DOCUMENT_STORAGE_CONFIG_PROTECTED',
      'DOCUMENT_STORAGE_CONFIG_CHANGED',
    ],
  },
  // ZWEI SCHEMATA, weil Anfrage und Antwort nicht dieselbe Menge sind
  // (#1364): eine Anfrage mit `Z` oder Offset wird in die Haushaltszone
  // umgerechnet und kommt als Wanduhrzeit zurueck, ein aus einem
  // Fremdkalender synchronisierter Termin behaelt dagegen seinen Instant
  // samt Offset. Ein gemeinsames Schema hat beides als "normalized"
  // beschrieben und damit das Abschneiden wie eine Umrechnung aussehen
  // lassen.
  CalendarDateOrDateTime: {
    description: 'A calendar date or date-time as stored and returned. Events created or edited through the API or the app carry household wall-clock time; events that came in through calendar sync (CalDAV, Google, Outlook, ICS) keep the instant they arrived with, including its Z or numeric offset.',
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
        description: 'Yuvomi local wall-clock value in the household time zone, without offset.',
      },
      {
        type: 'string',
        pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})$',
        description: 'Instant with Z or a numeric offset, as stored for a synchronized event. Returned unchanged.',
      },
    ],
  },
  AssignedPerson: {
    type: 'object',
    description: 'A person assigned to a task or an event.',
    required: ['id', 'display_name', 'color', 'avatar_data'],
    properties: {
      id: { type: 'integer' },
      display_name: { type: 'string' },
      color: { type: 'string', description: 'Avatar colour as #RRGGBB.' },
      avatar_data: avatarField('Picture of the person.'),
    },
  },
  CalendarEvent: {
    type: 'object',
    description: 'Calendar event. New attachments use document URLs; attachment_data remains available for legacy stored blobs.',
    properties: {
      id: { type: 'integer' },
      title: { type: 'string' },
      description: { type: ['string', 'null'] },
      start_datetime: { $ref: '#/components/schemas/CalendarDateOrDateTime' },
      // Die drei Formen von CalendarDateOrDateTime als ein Muster: `null` als
      // Zweig liesse ein Generator samt Feld fallen (test:openapi-client-contract).
      // `format: date` passt zu zwei der drei Formen nicht und entfaellt, ein
      // unmoeglicher Tag wie der 30.02. faellt hier also nicht auf.
      end_datetime: {
        type: ['string', 'null'],
        pattern: '^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?$',
        description: 'Inclusive last day for an all-day event, the end for a timed one, in the forms of `CalendarDateOrDateTime`. Null without an end.',
      },
      all_day: flag('1 for an all-day event, in the form 0 or 1. Start and end are then normally `YYYY-MM-DD`.'),
      tzid: { type: ['string', 'null'], description: 'IANA zone an imported or synchronized event was written in; its start and end then usually are instants with `Z`. Null for an event carrying household wall-clock time.' },
      location: { type: ['string', 'null'], description: 'May run over several lines for a place chosen through a map search.' },
      icon: { type: 'string', description: 'Icon name of the event editor.' },
      recurrence_rule: { type: ['string', 'null'], description: 'RRULE of the series, null for a single event. On an expanded occurrence the rule of its series. A synchronized series may carry more than the vocabulary the API accepts.' },
      visibility: taskVisibility,
      countdown: flag('1 when the event shows as a countdown.'),
      is_marker: flag('1 when the event displays as a thin marker band.'),
      assigned_to: { type: ['integer', 'null'], description: 'The primary assignee.' },
      assigned_name: { type: ['string', 'null'], description: 'Name of `assigned_to`.' },
      assigned_color: { type: ['string', 'null'], description: 'Colour of `assigned_to`.' },
      assigned_users: { type: 'array', items: { $ref: '#/components/schemas/AssignedPerson' } },
      created_by: { type: 'integer' },
      creator_name: { type: ['string', 'null'], description: 'Name of `created_by`. Not part of `GET /calendar/upcoming`.' },
      created_at: utcStamp('UTC instant with `Z`, to the second.'),
      updated_at: utcStamp('UTC instant with `Z`, to the second.'),
      external_source: {
        type: 'string',
        enum: ['local', 'google', 'apple', 'ics', 'caldav'],
        description: 'Where the event lives. `local` also for one sent to a provider that has not come back from the sync yet, and for an imported one.',
      },
      external_calendar_id: { type: ['string', 'null'] },
      external_object_url: { type: ['string', 'null'], description: 'Address of the event in its CalDAV or iCloud calendar. Null unless the caller may write the calendar.' },
      provider_status: {
        type: ['string', 'null'],
        description: 'The event status an ICS subscription, CalDAV or iCloud reports: `TENTATIVE`, `CONFIRMED` or `CANCELLED`, null when the provider sends none and for every other event. A `CANCELLED` event stays in the calendar answers but reminds no one and is left out of `GET /calendar/upcoming`, the dashboard and the countdowns.',
      },
      subscription_id: { type: ['integer', 'null'], description: 'The ICS subscription the event came from.' },
      subscription_shared: {
        type: ['integer', 'null'],
        minimum: 0,
        maximum: 1,
        description: '1 when that subscription is shared with the household, 0 when only its owner sees its events - `visibility` does not say so, it is `all` either way. Null for an event of no subscription. Not part of `GET /calendar/upcoming` and `GET /dashboard`.',
      },
      calendar_ref_id: { type: ['integer', 'null'], description: 'The synced calendar the event came from.' },
      caldav_account_id: { type: ['integer', 'null'] },
      cal_name: { type: ['string', 'null'], description: 'Name of the synced calendar or ICS subscription.' },
      source_calendar_ref_id: { type: ['integer', 'null'], description: 'The synced calendar, also for an event still waiting for its upload.' },
      source_calendar_name: { type: ['string', 'null'] },
      source_calendar_color: { type: ['string', 'null'] },
      ...calendarProviderTargetProperties,
      target_google_calendar_id: { ...calendarProviderTargetProperties.target_google_calendar_id, description: 'The Google calendar the event is sent to. Null unless the caller may write the calendar.' },
      target_outlook_calendar_id: { ...calendarProviderTargetProperties.target_outlook_calendar_id, description: 'The Outlook calendar the event is sent to. Null unless the caller may write the calendar.' },
      target_caldav_calendar_url: { ...calendarProviderTargetProperties.target_caldav_calendar_url, description: 'Address of the CalDAV calendar the event is sent to. Null unless the caller may write the calendar.' },
      user_modified: flag('1 once a synced event was edited in Yuvomi.'),
      color_modified: flag(SYNC_BOOKKEEPING),
      series_authored: flag(SYNC_BOOKKEEPING),
      outbound_dirty: flag(SYNC_BOOKKEEPING),
      outbound_attempts: { type: 'integer', minimum: 0, description: SYNC_BOOKKEEPING },
      outbound_move_to: { type: ['string', 'null'], description: `${SYNC_BOOKKEEPING} Null unless the caller may write the calendar.` },
      housekeeping_visit_id: { type: ['integer', 'null'], description: 'The housekeeping visit behind the event. `GET /calendar/{id}` fills it, the other answers carry null.' },
      foreign_series_occurrence: { type: 'boolean', description: 'Only in `GET /calendar/{id}`, and only as true: the event is a changed occurrence of a series in a synced CalDAV or iCloud calendar. The provider keeps both in one object, so `DELETE /calendar/{id}` answers 409 with reason `calendar_foreign_series_occurrence`.' },
      foreign_series_id: { type: ['integer', 'null'], description: 'Only next to `foreign_series_occurrence`: the event id of the series, which can be deleted as a whole. Null when the caller may not see or change it, or when only occurrences of the series are known.' },
      birthday_name: { type: 'string', description: 'Only on an event generated from the birthdays module.' },
      named_in_birthday: { type: 'boolean', description: 'Only on a generated event, and only as true: the caller is assigned because the birthday of someone else names them, which gives no right to change the event.' },
      birthday_person_ids: { type: 'array', items: { type: 'integer' }, description: 'Only on a changed occurrence of a synced birthday that a sync imported: the people the birthday names, for a person filter. They are not assigned to the occurrence and get no right to change it. Empty when the birthday names nobody.' },
      birthday_date: { type: ['string', 'null'], format: 'date', description: 'Only on a generated event. Null when the year of birth is unknown.' },
      birthday_event_kind: { type: 'string', enum: ['birthday', 'name_day', 'anniversary', 'memorial', 'other'], description: 'Only on a generated event.' },
      name_day: { type: ['string', 'null'], pattern: '^\\d{2}-\\d{2}$', description: '`MM-DD`, only on a generated event.' },
      is_recurring_instance: flag('Present on a row expanded from a series: 0 on the first slot of the series, 1 on every later one.'),
      is_series_start: flag('Present on a row expanded from a series: 1 for its first occurrence.'),
      color: {
        type: ['string', 'null'],
        description: 'The event\'s own colour as #RRGGBB, or null when it has none. Null is the normal state for an event nobody picked a colour for: it then borrows the colour of the first assigned member, and failing that cal_color. On PUT the field distinguishes two cases - omit it to leave the colour untouched, send null to deliberately clear it.',
      },
      cal_color: {
        type: ['string', 'null'],
        description: 'Inherited colour of the source calendar or ICS subscription, read-only. Applies to every event of that source and therefore says nothing about this one; it is the fallback below color and the assignee.',
      },
      local_calendar_id: {
        type: ['integer', 'null'],
        description: 'Resolved local calendar for an authored event; null for generated or externally synchronized events and events with a Google/CalDAV target. Omit on create to resolve to the default without storing it. Membership applies to a whole series, never a single occurrence.',
      },
      local_calendar_name: {
        type: ['string', 'null'],
        description: 'Display name of the local Yuvomi calendar, read-only.',
      },
      local_calendar_color: {
        type: ['string', 'null'],
        description: 'Colour of the local Yuvomi calendar, read-only. Used after event, assignee, and external source colours.',
      },
      attachment_name: { type: ['string', 'null'], description: 'Null when the event has no attachment or the caller may not read its document (see attachment_document_id).' },
      attachment_mime: { type: ['string', 'null'], description: 'Null when the event has no attachment or the caller may not read its document (see attachment_document_id).' },
      attachment_size: { type: ['integer', 'null'], description: 'Null when the event has no attachment or the caller may not read its document (see attachment_document_id).' },
      attachment_document_id: {
        type: ['integer', 'null'],
        description: 'The attachment\'s document in the Documents module. Null unless the caller may read that document: access to the Documents module (for API tokens a `documents:read` scope) and the document\'s own visibility. Without it the event carries no attachment at all - id, URLs, name, MIME type and size are null.',
      },
      attachment_locked: {
        type: ['boolean', 'null'],
        description: 'True when the event has an attachment whose document the caller may not see (for example a private document of another member); it names nothing about that document, and such an attachment cannot be replaced or removed by this caller. False otherwise. Null without read access to the Documents module (for API tokens a `documents:read` scope).',
      },
      attachment_preview_url: { type: ['string', 'null'], description: 'Null whenever attachment_document_id is null.' },
      attachment_download_url: { type: ['string', 'null'], description: 'Null whenever attachment_document_id is null.' },
      attachment_data: {
        type: ['string', 'null'],
        description: 'Legacy attachment data URL. Null for attachments linked through attachment_document_id.',
      },
      icloud_removal_pending: { type: 'boolean', description: 'Only present, and then `true`, while an event of the single iCloud connection waits for iCloud to delete it there (`remove_from_icloud`). Changes no longer go to iCloud.' },
      icloud_removal_refused: { type: 'boolean', description: 'Only present, and then `true`, after iCloud refused to delete the event and nothing is tried any more. It is still in iCloud, and changes do not go there until `remove_from_icloud` is sent again (`true`: try again, `false`: give the removal up) or everyone may see the event.' },
      has_reminder: {
        ...HAS_REMINDER_FIELD,
        description: `${HAS_REMINDER_FIELD.description} Asked at \`reminder_owner_id\`. A reminder on a series is one row that notifies once, so it is true only at the occurrence the reminder belongs to: the first one that starts at or after it. Present in the answers that know the caller.`,
      },
      ...calendarOccurrenceProperties,
    },
    required: [
      'id',
      'title',
      'start_datetime',
      'end_datetime',
      'all_day',
      'attachment_document_id',
      'attachment_preview_url',
      'attachment_download_url',
      'attachment_data',
    ],
  },
  User: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      username: { type: 'string' },
      display_name: { type: 'string' },
      avatar_color: { type: 'string' },
      avatar_data: { type: ['string', 'null'], description: 'PNG, JPEG, or WebP data URL.' },
      role: { type: 'string', enum: ['admin', 'member'] },
      family_role: { type: 'string', enum: [...FAMILY_ROLES] },
      access_scope: {
        type: 'string',
        description: 'What kind of account this is, for example `family`, `split_guest` or `display`.',
      },
      created_at: { type: 'string', format: 'date-time' },
      deactivated_at: {
        type: ['string', 'null'],
        format: 'date-time',
        description: 'Since when the account is deactivated, null for an active one.',
      },
      changelog_seen: {
        type: 'object',
        description: 'What the account last looked at in the changelog. Null means it never looked, which is another state than having seen everything.',
        properties: {
          version: { type: ['string', 'null'], description: 'The installed version at that moment.' },
          latest: { type: ['string', 'null'], description: 'The last published version known at that moment.' },
        },
        required: ['version', 'latest'],
      },
      phone: { type: ['string', 'null'] },
      email: { type: ['string', 'null'] },
      birth_date: { type: ['string', 'null'], format: 'date' },
      birth_year_unknown: { type: 'boolean', description: 'Only day and month of `birth_date` are known (#2095); the server then stores the placeholder year 2000 whatever year is sent. Without it, the stored flag only goes when a different date arrives.' },
      onboarding_pending: {
        type: 'boolean',
        description: 'Whether this account still needs the onboarding walkthrough. Derived from '
          + 'the account, not from the browser, so a new device does not repeat it. '
          + 'POST /auth/onboarding-seen clears it.',
      },
      sso_only: {
        type: 'boolean',
        description: 'Only present on GET /auth/users for administrators, and on GET /auth/me about '
          + 'the own account: the account carries no password and can only be entered through SSO.',
      },
      homeassistant_user_id: {
        type: ['string', 'null'],
        description: 'Only present for administrators (GET /auth/users and the create/update responses), and only '
          + 'set while sign-in with Home Assistant is active: the Home Assistant user this account is bound to.',
      },
      sort_order: {
        type: ['integer', 'null'],
        description: 'Position in the household member order, or null: for a member that has not been '
          + 'placed, and for every account that is no household member (staff, guest, deactivated).',
      },
      is_household_member: {
        type: 'boolean',
        description: 'Whether the account is a household member - the accounts GET /family/members '
          + 'lists and the only ones the member order takes.',
      },
    },
    required: ['id', 'username', 'display_name', 'avatar_color', 'role', 'family_role'],
  },
  OkResponse: {
    type: 'object',
    description: 'The answer of a write that has nothing else to say.',
    properties: { ok: { type: 'boolean', enum: [true] } },
    required: ['ok'],
  },
  AvailabilityStatus: {
    type: 'object',
    required: ['user_id', 'state', 'expires_at', 'updated_at'],
    properties: {
      user_id: { type: 'integer' },
      state: { type: 'string', enum: ['available', 'busy', 'do_not_disturb', 'away'] },
      note: { type: ['string', 'null'], maxLength: 200 },
      expires_at: { type: 'string', format: 'date-time', description: 'ISO-8601 UTC timestamp' },
      updated_at: { type: 'string', format: 'date-time', description: 'ISO-8601 UTC timestamp' },
    },
  },
};
