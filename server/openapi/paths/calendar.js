import { op, jsonBody, idParam, stringPathParam, withCaseReasons, withValidationRefusal } from '../helpers.js';
import { VALID_SOURCES } from '../../services/calendar-fields.js';
import { TEXT, accepting } from '../lenient-query.js';

const apiError = (description) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
});

// The answers of an operation validateRequest() checks (#2810): its own ones,
// the 400 of the check, 401 and 500.
const BAD_REQUEST = { $ref: '#/components/responses/BadRequest' };
const FORBIDDEN = { $ref: '#/components/responses/Forbidden' };
/** @param {Record<string | number, unknown>} own */
const answers = (own) => ({
  ...own,
  400: own[400] ?? BAD_REQUEST,
  401: { $ref: '#/components/responses/Unauthorized' },
  500: { $ref: '#/components/responses/InternalServerError' },
});
const OK = { 200: { description: 'Successful response' } };
const SUBSCRIPTION_NOT_FOUND = apiError('Subscription not found (reason `calendar_subscription_not_found`).');
const SUBSCRIPTION_NOT_YOURS = apiError('The subscription belongs to another member: only its creator or an admin may change it.');
const CALENDAR_NOT_FOUND = apiError('Local calendar not found (reason `calendar_calendar_not_found`).');
const EVENT_NOT_FOUND = apiError('Calendar event not found (reason `calendar_event_not_found`).');
const COMMENT_NOT_FOUND = apiError('The event or the comment does not exist or is not visible to the caller.');
const NOT_THE_AUTHOR = apiError('The caller did not write the comment (deleting it is also open to an administrator), or may only read the calendar.');

// The provider routes (#2810, group 10b). An operation without path, query or
// body keeps its answers without the 400 of the check.
/** @param {Record<string | number, unknown>} own */
const plain = (own) => ({
  ...own,
  401: { $ref: '#/components/responses/Unauthorized' },
  500: { $ref: '#/components/responses/InternalServerError' },
});
const REDIRECT_TO_PROVIDER = { 302: { description: 'Redirect to the sign-in page of the provider.' } };
const CALLBACK_REDIRECT = { 302: { description: 'Redirect back to the settings: `/settings?sync_ok=<provider>`, or `/settings?sync_error=<provider>` when the provider reports an error, the state does not match or the exchange fails.' } };
const NO_AUTHORIZATION_CODE = apiError('Neither `error` nor `code` in the query: `No authorization code received.`');
const RESTORING = apiError('A backup is being restored; retry afterwards.');
const REMOTE_REFUSED = apiError('The foreign server refused the request or could not be reached; the class in `reason` and `detail`.');
const CALDAV_ACCOUNT_NOT_FOUND = apiError('CalDAV account not found (reason `caldav_account_not_found`).');
const CALDAV_ACCOUNT_OR_CALENDAR_NOT_FOUND = apiError('CalDAV account or calendar not found (reason `caldav_account_not_found` or `caldav_calendar_not_found`).');
const CALDAV_ACCOUNT_OR_REMINDER_LIST_NOT_FOUND = apiError('CalDAV account or reminder list not found (reason `caldav_account_not_found` or `caldav_reminder_list_not_found`).');
const OUTLOOK_ACCOUNT_NOT_FOUND = apiError('Outlook account not found (reason `outlook_account_not_found`).');
const OUTLOOK_ACCOUNT_OR_CALENDAR_NOT_FOUND = apiError('Outlook account or calendar not found (reason `outlook_account_not_found` or `outlook_calendar_not_found`).');
const PROVIDER_CONFLICT = apiError('The sign-in expired or the provider is not connected; the case in `reason`.');
const OUTLOOK_NOT_SET_UP = apiError('Outlook is not configured on this server (reason `outlook_not_configured`).');
// The OAuth callbacks declare no query (decision 12): the provider sends what
// it wants (`code`, `state`, `error`, `scope`, ...), and a 400 of the check
// would put a JSON page where the browser expects the way back.
const CALLBACK_QUERY = ' Query: `code`, `state` and `error` as the provider sends them; they are read by the route and not declared, so the check never refuses the way back.';

/**
 * A query switch the route reads as `'true'`; `'false'` is the other value
 * the settings page sends (#2810: anything else is a 400).
 * @param {string} name
 * @param {string} description
 */
const switchParam = (name, description) => ({
  name, in: 'query', required: false, schema: { type: 'string', enum: ['true', 'false'] }, description,
});
const DELETE_EVENTS_PARAM = switchParam('deleteEvents', '`true` also deletes the events already taken over; `false` (the default) keeps them.');
const REFRESH_PARAM = switchParam('refresh', '`true` reads the list from the server again and stores it; `false` (the default) answers from the database.');

/**
 * A day as `YYYY-MM-DD`, checked as a calendar day (`2026-02-30` is a 400).
 * @param {string} name
 * @param {string} description
 * @param {boolean} [required]
 */
const dayParam = (name, description, required = false) => ({
  name, in: 'query', required, schema: { type: 'string', format: 'date' }, description,
});

/**
 * Das Vorkommen im Pfad (#2034): Format A, die alte Tagesform wird weiter
 * angenommen. Eine Beschreibung fuer alle vier Routen.
 */
const RECURRENCE_ID_PARAM = 'Original occurrence, as the calendar reads return it in `recurrence_id`: '
  + '`YYYY-MM-DD` (all-day), `YYYY-MM-DDTHH:MM:SSZ` (original start in UTC) or `YYYY-MM-DDTHH:MM:SS` '
  + '(floating wall time), URL-encoded. The former date-only form `YYYY-MM-DD` is still accepted for a timed '
  + 'series with its earlier meaning; when it matches two occurrences (the night of a clock change) the answer '
  + 'is 409 with reason `ambiguous_recurrence_id`.';
const AMBIGUOUS_RECURRENCE_ID = apiError('A date-only recurrence_id matches two occurrences (reason `ambiguous_recurrence_id`); send the exact recurrence_id');
// #2946: an attachment uploaded while the document storage settings changed.
const STORAGE_CHANGED_TEXT = 'the document storage settings changed while an attachment was uploaded (`storage_code` `DOCUMENT_STORAGE_CONFIG_CHANGED`); nothing is saved, the uploaded file is removed again and the request may be sent again';
// #2956: linked replacements need their own attachment copies, and the series
// kept changing while they were uploaded.
const SERIES_CHANGED_TEXT = 'the series changed several times while the attachment copies for its linked replacements were uploaded (reason `calendar_series_changed`); nothing is saved, the copies are removed again and the request may be sent again';
const ICLOUD_REMOVAL_REASONS = '`calendar_icloud_removal_needs_visibility` (400, `remove_from_icloud` for an event everyone sees), '
  + '`calendar_icloud_part_of_series` (409, the event is one changed occurrence and shares its iCloud entry with its series), '
  + '`calendar_icloud_not_connected` (409, no iCloud connection is set up, or the entry there is not known)';
const SERIES_CHANGED_REASON = '`calendar_series_changed` (409, the series changed several times while attachment copies were uploaded; nothing is saved, the request may be sent again)';
// #2956: the series is looked up again after an attachment upload.
const SERIES_NOT_FOUND_AFTER_UPLOAD = apiError('Calendar series not found (reason `calendar_series_not_found`), also when it was deleted or made invisible to the caller while an attachment was uploaded; nothing is saved and the uploaded file is removed again');

/**
 * Gilt fuer POST und PUT gleich (#1364), deshalb einmal: ein Offset wird
 * umgerechnet statt abgeschnitten, und PUT speichert den geprueften Wert.
 */
/**
 * Ein Anhang ist ein Dokument im Dokumente-Modul (#1358, DECISIONS.md Eintrag 10).
 */
const ATTACHMENT_RIGHTS = ' A new attachment creates a document in the Documents module and therefore needs write access '
  + 'there (member right, for API tokens a `documents:write` scope); without it any non-empty `attachment_data` is refused with 403 '
  + 'before the event is looked up. Replacing or removing an attachment needs read access to the Documents module and sight of the '
  + 'stored document; otherwise the same 403, and the attachment stays. The 403 bodies carry `reason` `ATTACHMENT_UPLOAD_REFUSED` or '
  + '`ATTACHMENT_CHANGE_REFUSED`. Saving an event carries its visibility and assignees over to the attachment\'s document only when the save changes who sees the event (its visibility, or the assignees of an event for assignees); a save of the title, time or other fields leaves the document\'s visibility and shares alone. It opens the '
  + 'document further only for a caller with write access to documents who can see it and may manage it (its creator - for an attachment the event creator - or an admin); otherwise the document keeps the visibility and shares its owner set, so the save neither opens nor narrows it and removes no share. A new attachment uploaded in the same save to an event the caller did not create is only narrowed to the event, never opened further. The default-assignee sync of connected calendars never changes document rights, with one exception: when the event is visible to its assignees and the document is already shared with selected members, the new assignee is added to those shares. Otherwise nothing changes - no document becomes visible to the family, none is opened, narrowed or made private, and no share is removed. A copy made on split or detach belongs to the owner of its source document. A split or a '
  + 'detach copies the attachment for the new series or event only for such a caller; otherwise the new one has no attachment and '
  + 'the original stays on the original series.';

// Ein Serienende vor dem Start (#1607). Steht an POST und PUT, weil beide es
// abweisen - und PUT nur dann, wenn die Anfrage die Serie anfasst.
// Both answered 500 until #2810: the foreign key of `event_assignments` and
// the throw of parseAttachment(). The sentences are ATTACHMENT_REFUSALS in
// server/routes/calendar/helpers.js. Stands at all four writes of an event.
const UNREADABLE_INPUT = ' An assignee id without an account is rejected with 400 (`An assigned person no longer exists.`). '
  + 'So is an `attachment_data` the route cannot take, with one sentence per case: text that is no base64 data URL '
  + '(`attachment_data must be a base64 data URL.`), a type off the list (`attachment_data: this file type is not allowed.`), '
  + 'no bytes (`attachment_data: the file is empty.`), more than the upload limit (`attachment_data: the file may be at most 5 MB.`, '
  + 'the number follows `MAX_UPLOAD_MB`) and bytes that do not match the type '
  + '(`attachment_data: the content does not match the declared file type.`). Nothing is written or uploaded.';
const END_BEFORE_START_INPUT = ' An `end_datetime` before `start_datetime` is rejected with 400 '
  + '(`end_datetime: the end cannot be before the start.`, `reason: calendar_end_before_start`) for both timed and all-day events; '
  + 'values with `Z` or an offset are compared as household wall time, which is what gets stored: in the hour a clock change repeats, an end that is later in time '
  + 'but earlier on the clock is rejected too. For all-day events only the date counts. '
  + 'An omitted or null end and an end equal to the start are accepted. PUT checks the resulting pair only when '
  + 'the request changes the start, the end or `all_day`, so an event already stored that way stays editable.';
const SERIES_END_INPUT = ' A `recurrence_rule` whose `UNTIL` day lies before the start day is rejected with 400 '
  + '(`recurrence_rule: the series ends before the start date.`, `reason: calendar_series_ends_before_start`); an `UNTIL` on the start day is a series with one '
  + 'occurrence and is accepted. PUT checks this only when the request changes the rule or the start day, so an '
  + 'imported series that already carries such a rule stays editable; the start day is compared as the household calendar '
  + 'day, so sending the wall-clock form of a stored instant is not a change. For an event with a time zone of its own, whose '
  + 'stored UTC day differs from its local day, only a changed rule is checked, and only an `UNTIL` before both days is '
  + 'rejected. ICS import and calendar sync do not reject it.';

const DATETIME_INPUT = ' `start_datetime` and `end_datetime` take the forms of `CalendarDateOrDateTimeInput`: '
  + 'a value without offset is household wall-clock time, a value with `Z` or a numeric offset is read as an '
  + 'instant and converted into the household time zone (`2026-09-21T16:00:00Z` in a Europe/Berlin household is '
  + 'stored as `2026-09-21T18:00`). For an all-day event only the date of such a value counts. Up to v2.68.0 '
  + 'the offset was dropped and its digits kept as wall-clock time.';

// Mehrere Standard-Personen (#1897): dieselbe Eingabe fuer Abo-POST und -PATCH.
const DEFAULT_ASSIGNEES_INPUT = 'Optional `default_assignee_user_ids`: household members every event newly imported from the '
  + 'subscription is assigned to (#1897), the first one primary; or the earlier form `default_assignee_user_id` with one person '
  + 'or null. The answer carries both, the single field holding the first person.';

/** Filter von `GET /calendar` (routes/calendar/read.js). */
const EVENT_LIST_PARAMS = [
  dayParam('from', '`YYYY-MM-DD`, first day of the range. Defaults to the first day of the current month in the household.'),
  dayParam('to', '`YYYY-MM-DD`, last day of the range. Defaults to the last day of the current month in the household.'),
  { name: 'assigned_to', in: 'query', required: false, schema: { type: 'integer', minimum: 1 }, description: 'Only events this member is assigned to.' },
  // The enum is documentation only (#3035): the description promises that
  // another value is ignored, so validateRequest() checks `x-accepts`.
  accepting({ name: 'source', in: 'query', required: false, schema: { type: 'string', enum: [...VALID_SOURCES] }, description: `Only events with this \`external_source\`: ${VALID_SOURCES.map((s) => `\`${s}\``).join(', ')}. Any other value is ignored, \`caldav\` included.` }, TEXT),
];

const EVENT_LIST_SHAPE = ' A series comes as one row per occurrence in the range, all with the `id` of the series; `series_id` and `recurrence_id` tell them apart.';

/** `/api/v1/calendar` to `/api/v1/calendar/holidays`. */
function calendarEventListPaths() {
  return {
    '/api/v1/calendar': {
      get: op({
        summary: 'List calendar events',
        operationId: 'listCalendarEvents',
        tag: 'Calendar',
        params: EVENT_LIST_PARAMS,
        description: 'Events generated from the birthdays module carry `birthday_name` and `birthday_date` (null for a birthday whose year is unknown, `year_unknown` on the birthday). Their `title` is stored in the household data language (see `language` in `/preferences`), so API consumers, the ICS feed and calendar sync all read the same wording; clients that display in a different language can re-render the title from `birthday_name`. While the household has the birthdays module switched off (`disabled_modules` in `/preferences`), these events are left out of this list, of `/calendar/upcoming`, of `/calendar/search` and of the ICS feed; a single one stays reachable by id, and the birthdays routes keep answering. A paired display reads this list, `/calendar/upcoming`, `/calendar/search`, a single event and the event count of `/calendar/calendars` under the wall rule: only events with visibility `all`, from ICS subscriptions only shared ones, even one that names the display as an assignee; a hidden event by id answers the same 404 as an unknown one.' + EVENT_LIST_SHAPE,
        responses: {
          200: {
            description: 'Calendar events',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarEventsResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Create calendar event',
        operationId: 'createCalendarEvent',
        tag: 'Calendar',
        stateChanging: true,
        description: 'Supports optional document-storage attachments via `attachment_name`, `attachment_mime`, `attachment_size`, and `attachment_data` (base64 data URL). New attachments are linked through `attachment_document_id`; legacy events may still return `attachment_data`. Set `target_caldav_account_id` and `target_caldav_calendar_url` to push the event to a CalDAV calendar (omit or null for a local-only event).' + ATTACHMENT_RIGHTS + DATETIME_INPUT + END_BEFORE_START_INPUT + SERIES_END_INPUT + UNREADABLE_INPUT,
        requestBody: jsonBody('#/components/schemas/CalendarEventCreateInput'),
        responses: {
          201: {
            description: 'Calendar event created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarEventResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: apiError('A new attachment without write access to the Documents module.'),
          409: apiError(`The ${STORAGE_CHANGED_TEXT}`),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/calendar/upcoming': {
      get: op({
        summary: 'List upcoming events',
        operationId: 'listUpcomingCalendarEvents',
        tag: 'Calendar',
        description: 'The next events from now on, looking 90 days ahead, oldest first.' + EVENT_LIST_SHAPE + ' Without `from` and `to`, unlike `GET /calendar`, and without `creator_name`.',
        // The `maximum` is documentation only (#3035): a larger value is cut
        // to 20 (server/routes/calendar/read.js), as the description promises,
        // not refused.
        params: [accepting(
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 20, default: 5 }, description: 'How many events, 5 by default. At most 20; a larger value is cut to 20 without an error.' },
          { type: 'integer', minimum: 1, default: 5 },
        )],
        responses: answers({
          200: {
            description: 'Upcoming calendar events',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarEventsResponse' } } },
          },
        }),
      }),
    },
    '/api/v1/calendar/search': {
      get: withValidationRefusal(op({
        summary: 'Search events by title, location, or notes',
        tag: 'Calendar',
        description: 'Diacritic-insensitive full-text search across all family-visible calendar events. Returns `{ data: Event[], total }` sorted chronologically, at most 100; recurring matches resolve to their next occurrence. Backs the calendar toolbar search (#471).',
        params: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' }, description: 'The search words. Fewer than two characters, or nothing to search for, answers an empty list (`{ data: [], total: 0 }`), not an error.' }],
      })),
    },
    '/api/v1/calendar/holidays': {
      get: withValidationRefusal(op({
        summary: 'List public & school holidays in a date range',
        tag: 'Calendar',
        description: 'Reads cached OpenHolidays entries that overlap `from`/`to`. Returns `{ data: [{ id, type (`public`|`school`), start_date, end_date, name, color, regions? }] }`. `regions` (short codes such as `DE-BY`, `AT`, or a group code when two groups share a subdivision) is included only when more than one holiday region is configured; the same holiday on the same days in several regions is one entry that names them all. Empty when no holiday country is configured, and when `from` lies after `to`.',
        params: [
          dayParam('from', 'First day, `YYYY-MM-DD`.', true),
          dayParam('to', 'Last day, `YYYY-MM-DD`.', true),
        ],
      })),
    },
  };
}

/** `/api/v1/calendar/google/auth` to `/api/v1/calendar/subscriptions/{id}/sync`. */
function calendarConnectedSourcePaths() {
  return {
    '/api/v1/calendar/google/auth': { get: op({ summary: 'Start Google Calendar OAuth', tag: 'Calendar', admin: true, responses: plain({ ...REDIRECT_TO_PROVIDER, 503: apiError('Google Calendar is not configured, a backup is being restored, or the sign-in could not be started.') }) }) },
    '/api/v1/calendar/google/callback': { get: op({ summary: 'Google Calendar OAuth callback', tag: 'Calendar', description: 'Where Google sends the browser back after the consent screen.' + CALLBACK_QUERY, responses: plain({ ...CALLBACK_REDIRECT, 400: NO_AUTHORIZATION_CODE, 503: RESTORING }) }) },
    '/api/v1/calendar/google/sync': { post: op({ summary: 'Run Google Calendar sync', tag: 'Calendar', admin: true, stateChanging: true, description: 'When Google no longer accepts the stored sign-in (`invalid_grant`), the answer is `409` with reason `google_reauth_required`, and syncing pauses until the account is connected again (#2019).', responses: plain({ ...OK, 409: PROVIDER_CONFLICT, 502: REMOTE_REFUSED }) }) },
    '/api/v1/calendar/google/status': { get: op({ summary: 'Get Google Calendar status', tag: 'Calendar' }) },
    '/api/v1/calendar/google/calendars': {
      get: op({ summary: 'List available Google calendars', tag: 'Calendar', admin: true, description: 'Calendars of the connected Google account. When Google no longer accepts the stored sign-in (`invalid_grant`), the answer is `409` with reason `google_reauth_required` instead of a list, and nothing is sent to Google until the account is connected again (#2019).', responses: plain({ ...OK, 409: PROVIDER_CONFLICT, 502: REMOTE_REFUSED, 503: RESTORING }) }),
      patch: op({ summary: 'Enable/disable a Google calendar to sync', tag: 'Calendar', admin: true, stateChanging: true, requestBody: jsonBody('#/components/schemas/GoogleCalendarSelectionInput'), description: 'Response: { ok: true, lastSync }.', responses: answers({ ...OK, 409: PROVIDER_CONFLICT, 502: REMOTE_REFUSED }) }),
    },
    '/api/v1/calendar/google/disconnect': { delete: op({ summary: 'Disconnect Google Calendar', tag: 'Calendar', admin: true, stateChanging: true, params: [DELETE_EVENTS_PARAM], description: 'Response: { ok: true, removed } - the number of mirrored events deleted with `deleteEvents=true`.', responses: answers(OK) }) },
    '/api/v1/calendar/google/mirrored-events': { delete: op({ summary: 'Delete locally mirrored Google events', tag: 'Calendar', admin: true, stateChanging: true }) },
    '/api/v1/calendar/google/readonly': { put: op({ summary: 'Set Google Calendar read-only mode', tag: 'Calendar', admin: true, stateChanging: true, requestBody: jsonBody('#/components/schemas/GoogleReadonlyInput'), description: 'Response: { data: { readonly } }.', responses: answers(OK) }) },
    '/api/v1/calendar/apple/status': { get: op({ summary: 'Get Apple Calendar status', tag: 'Calendar' }) },
    '/api/v1/calendar/apple/sync': { post: op({ summary: 'Run Apple Calendar sync', tag: 'Calendar', admin: true, stateChanging: true, responses: plain({ ...OK, 409: apiError('No Apple calendar is connected (reason `apple_not_configured`).'), 502: REMOTE_REFUSED }) }) },
    '/api/v1/calendar/apple/connect': { post: op({ summary: 'Connect Apple Calendar', tag: 'Calendar', admin: true, stateChanging: true, requestBody: jsonBody('#/components/schemas/AppleConnectInput'), description: 'Response: { ok: true, calendarCount }. The access is saved, tested, and removed again when the test fails.', responses: answers({ ...OK, 502: REMOTE_REFUSED }) }) },
    '/api/v1/calendar/apple/disconnect': { delete: op({ summary: 'Disconnect Apple Calendar', tag: 'Calendar', admin: true, stateChanging: true, params: [DELETE_EVENTS_PARAM], description: 'Answers 204 without a body (promised since v2.7.1); the number of deleted events comes from `DELETE /calendar/apple/mirrored-events`.', responses: answers({ 204: { description: 'Apple Calendar disconnected' } }) }) },
    '/api/v1/calendar/apple/mirrored-events': { delete: op({ summary: 'Delete locally mirrored Apple events', tag: 'Calendar', admin: true, stateChanging: true }) },
    '/api/v1/calendar/subscriptions': {
      get: op({ summary: 'List ICS subscriptions', tag: 'Calendar', description: 'Your own subscriptions and the shared ones. `url` is included only for who manages the subscription: its owner and, for a shared one, the administrators. A request with scopes never gets it.' }),
      post: op({ summary: 'Create ICS subscription', tag: 'Calendar', stateChanging: true, requestBody: jsonBody('#/components/schemas/IcsSubscriptionCreateInput'), responses: answers({ 201: { description: 'Subscription created' } }), description: DEFAULT_ASSIGNEES_INPUT + ' The subscription is created even when its first fetch fails: the answer is still `201`, with `syncError` (the error text for a named case, otherwise a fixed sentence), `syncReason` (the case, for example `calendar_ics_http_status`, or `null` when the app cannot name it) and, where a number matters, `syncParams` (#2566).' }),
    },
    '/api/v1/calendar/subscriptions/{id}': {
      patch: op({
        summary: 'Update ICS subscription', tag: 'Calendar', params: [idParam()], stateChanging: true,
        requestBody: jsonBody('#/components/schemas/IcsSubscriptionUpdateInput'), description: DEFAULT_ASSIGNEES_INPUT,
        responses: answers({ ...OK, 403: SUBSCRIPTION_NOT_YOURS, 404: SUBSCRIPTION_NOT_FOUND }),
      }),
      delete: op({
        summary: 'Delete ICS subscription', tag: 'Calendar', params: [idParam()], stateChanging: true,
        responses: answers({ 204: { description: 'Subscription deleted' }, 403: SUBSCRIPTION_NOT_YOURS, 404: SUBSCRIPTION_NOT_FOUND }),
      }),
    },
    '/api/v1/calendar/subscriptions/{id}/sync': {
      post: op({ summary: 'Sync ICS subscription', tag: 'Calendar', params: [idParam()], stateChanging: true, responses: answers({ ...OK, 403: SUBSCRIPTION_NOT_YOURS, 404: SUBSCRIPTION_NOT_FOUND }), description: 'A feed that does not deliver answers `400` with its `reason` (`calendar_ics_http_status`, `calendar_ics_too_large`, `calendar_ics_private_address`, ...) instead of `200` (#2566). Scheduled runs keep skipping such a feed silently.' }),
    },
  };
}

/** `/api/v1/calendar/import` to `/api/v1/calendar/feed/regenerate`. */
function calendarImportAndFeedPaths() {
  return {
    '/api/v1/calendar/import': {
      post: op({
        summary: 'Import events from an ICS file or shared calendar feed as editable local events',
        tag: 'Calendar',
        stateChanging: true,
        description: 'Response: { data: { imported, skipped, assigned, total } }. `assigned` (#1940) counts events that already existed and got at least one of the chosen people added; they are also counted in `skipped`.',
        requestBody: jsonBody('#/components/schemas/CalendarImportInput'),
        responses: answers({
          201: { description: 'Imported' },
          502: apiError('The feed could not be fetched; the class of the failure in `reason` and `detail`.'),
        }),
      }),
    },
    '/api/v1/calendar/feed': {
      get: op({ summary: 'Get personal ICS export feed status', tag: 'Calendar' }),
      put: withValidationRefusal(op({ summary: 'Set personal ICS export feed options (showAssignees, includeBirthdays)', tag: 'Calendar', stateChanging: true, requestBody: jsonBody('#/components/schemas/CalendarFeedOptionsInput', 'At least one boolean: showAssignees or includeBirthdays. Birthday inclusion defaults to true and affects only this member’s calendar feed.') })),
      delete: op({ summary: 'Disable personal ICS export feed', tag: 'Calendar', stateChanging: true }),
    },
    '/api/v1/calendar/feed/regenerate': {
      post: op({ summary: 'Regenerate personal ICS export feed token', tag: 'Calendar', stateChanging: true }),
    },
  };
}

/** `/api/v1/calendar/calendars` to `/api/v1/calendar/sync-targets`. */
function calendarLocalCalendarPaths() {
  return {
    '/api/v1/calendar/calendars': {
      get: op({
        summary: 'List local calendars',
        operationId: 'listLocalCalendars',
        tag: 'Calendar',
        description: 'Feed URLs and tokens are included only for administrators. `uploads_to_icloud` is true on the default calendar while the legacy Apple Calendar connection is configured: its events upload to iCloud, events in other local calendars stay local. Beside `data` (the local calendars) the answer carries `sources`: every calendar the caller can pick for the calendar tile of the overview, under the keys `GET /dashboard` takes as `events_calendar` - own calendars first in their managed order, then synced calendars that hold an appointment the caller may see and the ICS subscriptions the caller sees (shared or own), sorted by name.',
        responses: {
          200: {
            description: 'Local calendars and the catalogue of selectable calendars',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'sources'],
                  properties: {
                    data: { type: 'array', items: { $ref: '#/components/schemas/LocalCalendarListItem' } },
                    sources: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['key', 'name', 'color'],
                        properties: {
                          key: { type: 'string', pattern: '^(local|cal|sub):[1-9][0-9]{0,14}$', description: '`local:<id>`, `cal:<id>` or `sub:<id>`' },
                          name: { type: 'string' },
                          color: { type: ['string', 'null'] },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Create local calendar',
        tag: 'Calendar',
        description: 'Requires write access to the calendar module. An empty name or one longer than 80 characters returns 400 with `reason: calendar_name_invalid` and `params: { limit }`. `default_assignee_user_ids` and `default_visibility` are what the event form of the app starts with in this calendar; `POST /calendar` applies neither on its own. A person without an account or outside the household returns 400 with `reason: calendar_assignee_unknown` or `calendar_assignee_not_member`.',
        stateChanging: true,
        responses: {
          201: { description: 'Local calendar created' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
        requestBody: jsonBody('#/components/schemas/LocalCalendarCreateInput'),
      }),
    },
    '/api/v1/calendar/calendars/reorder': {
      patch: op({
        summary: 'Reorder local calendars',
        tag: 'Calendar',
        description: 'Requires calendar write access. Supply every current calendar ID exactly once in `order`; all sort_order values are updated atomically to consecutive values starting at zero. An incomplete, duplicate or stale list returns 400 without changes; a list of distinct IDs that no longer matches the current calendars carries `reason: calendar_order_changed`.',
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/LocalCalendarReorderInput'),
        responses: answers({ ...OK, 403: FORBIDDEN }),
      }),
    },
    '/api/v1/calendar/calendars/{id}': {
      put: op({
        summary: 'Update local calendar',
        tag: 'Calendar',
        description: 'Requires write access to the calendar module. An empty name or one longer than 80 characters returns 400 with `reason: calendar_name_invalid` and `params: { limit }`; an unknown calendar returns 404 with `reason: calendar_calendar_not_found`. `default_assignee_user_ids` and `default_visibility` are what the event form of the app starts with in this calendar; `POST /calendar` applies neither on its own. A person without an account or outside the household returns 400 with `reason: calendar_assignee_unknown` or `calendar_assignee_not_member`. A change leaves existing events as they are.',
        params: [idParam()],
        stateChanging: true,
        responses: {
          200: { description: 'Local calendar updated' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: apiError('Local calendar not found.'),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
        requestBody: jsonBody('#/components/schemas/LocalCalendarUpdateInput'),
      }),
      delete: op({
        summary: 'Delete local calendar, moving or deleting its events',
        tag: 'Calendar',
        description: 'Requires calendar write access. An active feed link also requires admin access: otherwise 403 with `reason: calendar_feed_admin_only`. An unknown calendar returns 404 with `reason: calendar_calendar_not_found`. With no body, or `mode: "move"`, the calendar\'s events move to `target_calendar_id` (the default calendar when omitted); `mode: "delete"` removes the events the caller could delete one by one (visible to them, and their own unless they hold `calendar_edit_others`; an occurrence override follows its series); every other event moves to the default calendar. `target_calendar_id` equal to the calendar being deleted, or naming a calendar that does not exist, returns 400 with `reason: calendar_move_target_same` or `calendar_selected_calendar_not_found`.',
        params: [idParam()],
        stateChanging: true,
        responses: {
          204: { description: 'Local calendar deleted' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: apiError('Local calendar not found.'),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
        requestBody: {
          required: false,
          description: 'Optional - omit for the previous behaviour (move to the default calendar).',
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/LocalCalendarDeleteInput' },
            },
          },
        },
      }),
    },
    '/api/v1/calendar/calendars/{id}/feed/regenerate': {
      post: op({ summary: 'Regenerate local-calendar ICS export token', tag: 'Calendar', admin: true, params: [idParam()], stateChanging: true, responses: answers({ ...OK, 404: CALENDAR_NOT_FOUND }) }),
    },
    '/api/v1/calendar/calendars/{id}/feed': {
      delete: op({ summary: 'Disable local-calendar ICS export', tag: 'Calendar', admin: true, params: [idParam()], stateChanging: true, responses: answers({ ...OK, 404: CALENDAR_NOT_FOUND }) }),
    },
    '/api/v1/calendar/sync-targets': {
      get: op({
        summary: 'List selectable sync targets for the event editor',
        tag: 'Calendar',
        description: 'Available to every authenticated user (#618). Returns `{ data: { google: [{ id, summary, defaultAssigneeUserIds, defaultAssigneeUserId, calendarRefId, reminderOffsets }], caldav: [{ accountId, accountName, calendarUrl, calendarName, defaultAssigneeUserIds, defaultAssigneeUserId, calendarRefId, reminderOffsets }], outlook: [{ accountId, accountName, calendarId, calendarName }] } }`, pre-filtered to enabled and writable calendars (#1840: for CalDAV a calendar whose `current-user-privilege-set` grants neither `all`, `write` nor `bind` is left out; a server that does not report privileges counts as writable). POST/PUT /calendar refuse such a calendar as a new `target_caldav_calendar_url` with 400; an event whose stored target became read-only later can still be edited with that target unchanged, and waits locally. `defaultAssigneeUserIds` are the default assignees set on that calendar (#459, #1897), in the order chosen; the event editor reads them backwards to pick the calendar whose people are exactly the people a new event is assigned to (#1060). `defaultAssigneeUserId` carries the person only when there is exactly one, otherwise null. `calendarRefId` is the id an event synced from that calendar carries as `source_calendar_ref_id`, or null while nothing was synced from it (#1632). `reminderOffsets` carries the calendar reminder rule lead times in minutes (#1408). Carries no credentials, server URLs, or usernames - account management stays admin-only. A provider that cannot be reached yields an empty list instead of failing the request.',
      }),
    },
  };
}

/** How the last run of a CalDAV direction ended for an account (#3530). */
const caldavOutcome = (/** @type {string} */ what) => `Each account carries how its last ${what} run ended: \`lastErrorReason\` (null after a clean run, else \`remote_auth_failed\`, \`remote_http_status\`, \`remote_unreachable\`, \`remote_redirect_refused\`, \`remote_failed\`, \`caldav_sync_calendar_unreadable\`, \`caldav_sync_nothing_listed\` or \`caldav_sync_failed\`), \`lastErrorParams\` (\`{ status }\` for \`remote_http_status\`) and \`lastErrorAt\`. The calendar and the reminder run keep theirs apart.`;
const OUTCOME_HIDDEN = 'A request without administrative access to integrations (a paired display, a scoped token) gets the accounts without these three.';
const CALDAV_RUN = 'Answers 200 even when an account failed: `data.failedAccounts` lists `{ id, name, reason, params? }`, empty when all went through (#3530).';

/** `/api/v1/calendar/caldav/accounts` to `/api/v1/calendar/caldav/reminders/status`. */
function calendarCaldavPaths() {
  return {
    '/api/v1/calendar/caldav/accounts': {
      get: op({ summary: 'List CalDAV accounts', tag: 'Calendar', admin: true, description: caldavOutcome('calendar') }),
      post: op({ summary: 'Create CalDAV account', tag: 'Calendar', admin: true, stateChanging: true, requestBody: jsonBody('#/components/schemas/CaldavAccountCreateInput'), description: 'Response: { data: { accountId, calendars } }.', responses: answers({ ...OK, 409: apiError('An account with this URL and username is already connected (reason `caldav_account_exists`).'), 502: REMOTE_REFUSED }) }),
    },
    '/api/v1/calendar/caldav/accounts/{id}': {
      put: op({
        summary: 'Update CalDAV account',
        tag: 'Calendar',
        admin: true,
        description: 'An omitted or empty `password` keeps the stored one, but only while the server (scheme, host and port) and the `username` stay the same. A different server or username without a new password is refused with 400 and `errorCode: password_required` before any connection is made, and nothing is saved. A different path on the same server needs no password.',
        params: [idParam()],
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/CaldavAccountUpdateInput'),
        responses: answers({ ...OK, 404: CALDAV_ACCOUNT_NOT_FOUND, 409: apiError('Another account already has this URL and username (reason `caldav_account_exists`), or the account changed while its connection was tested (reason `caldav_account_changed`).'), 502: REMOTE_REFUSED }),
      }),
      delete: op({ summary: 'Delete CalDAV account', tag: 'Calendar', admin: true, params: [idParam(), DELETE_EVENTS_PARAM], stateChanging: true, responses: answers({ ...OK, 404: CALDAV_ACCOUNT_NOT_FOUND }) }),
    },
    '/api/v1/calendar/caldav/accounts/{id}/calendars': {
      get: op({
        summary: 'List calendars for a CalDAV account',
        tag: 'Calendar',
        admin: true,
        description: 'Each calendar carries `writable` (#1840): true when it takes new events, false when it is shared read-only, null when the server does not say (treated as writable). The value is read from `current-user-privilege-set` on every listing and sync run. A read-only calendar can still be enabled for reading; it is not offered as a target, and nothing is uploaded to it. `waitingUploads` counts the local events that name the calendar as their target and have not been uploaded yet - for a read-only calendar these never arrive until they get another calendar. With `?refresh=true` the answer comes from the server and carries `writable` but no `waitingUploads`.',
        params: [idParam(), REFRESH_PARAM],
        responses: answers({ ...OK, 404: CALDAV_ACCOUNT_NOT_FOUND, 502: REMOTE_REFUSED, 503: RESTORING }),
      }),
      patch: op({ summary: 'Enable or disable a CalDAV calendar', tag: 'Calendar', admin: true, params: [idParam()], stateChanging: true, requestBody: jsonBody('#/components/schemas/CaldavCalendarSelectionInput'), description: 'Response: { data: { success, removed } }.', responses: answers({ ...OK, 404: CALDAV_ACCOUNT_OR_CALENDAR_NOT_FOUND }) }),
    },
    '/api/v1/calendar/caldav/sync': {
      post: op({ summary: 'Run CalDAV event sync', tag: 'Calendar', admin: true, stateChanging: true, description: CALDAV_RUN }),
    },
    '/api/v1/calendar/caldav/status': {
      get: op({ summary: 'Get CalDAV event sync status', tag: 'Calendar', description: `${caldavOutcome('calendar')} ${OUTCOME_HIDDEN}` }),
    },
    '/api/v1/calendar/caldav/accounts/{id}/reminder-lists': {
      get: op({
        summary: 'List reminder lists for a CalDAV account',
        tag: 'Calendar',
        admin: true,
        description: 'Each list carries `writable` (#1840, same meaning as on the calendars of the account) and, when read from the database, `waitingUploads`: for a list mapped to tasks the local tasks that name it as their target, for a list mapped to shopping the local items of its shopping list. A read-only list is still read, is not offered in `GET /tasks/sync-targets`, and nothing is uploaded to it.',
        params: [idParam(), REFRESH_PARAM],
        responses: answers({ ...OK, 404: CALDAV_ACCOUNT_NOT_FOUND, 502: REMOTE_REFUSED, 503: RESTORING }),
      }),
      patch: op({ summary: 'Enable/disable a CalDAV reminder list, set its target module and default assignees', tag: 'Calendar', admin: true, params: [idParam()], stateChanging: true, requestBody: jsonBody('#/components/schemas/CaldavReminderListUpdateInput'), responses: answers({ ...OK, 404: CALDAV_ACCOUNT_OR_REMINDER_LIST_NOT_FOUND }), description: 'Body: { listUrl, enabled?, targetModule?, defaultAssigneeUserIds? }. `defaultAssigneeUserIds` (#1221): household members a task gets when the sync first imports it from this list (the first one primary); an existing task keeps its assignment, including an empty one, and nothing goes back to the server. Only for a list mapped to tasks. `GET` returns them per list as `defaultAssigneeUserIds`. Changing `targetModule` keeps the entries the list had in the old module, but they no longer sync, and their waiting changes and deletions are dropped; `data.released` counts them (#3111).' }),
    },
    '/api/v1/calendar/caldav/reminders/sync': {
      post: op({ summary: 'Run CalDAV reminders sync', tag: 'Calendar', admin: true, stateChanging: true, description: CALDAV_RUN }),
    },
    '/api/v1/calendar/caldav/reminders/status': {
      get: op({ summary: 'Get CalDAV reminders sync status', tag: 'Calendar', description: `${caldavOutcome('reminder')} ${OUTCOME_HIDDEN}` }),
    },
  };
}

/** `/api/v1/calendar/outlook/auth` to `/api/v1/calendar/outlook/status`. */
function calendarOutlookPaths() {
  return {
    '/api/v1/calendar/outlook/auth': { get: op({ summary: 'Start Outlook (Microsoft) OAuth', tag: 'Calendar', admin: true, responses: plain({ ...REDIRECT_TO_PROVIDER, 503: apiError('Outlook is not configured (reason `outlook_not_configured`), a backup is being restored, or the sign-in could not be started.') }) }) },
    '/api/v1/calendar/outlook/callback': { get: op({ summary: 'Outlook OAuth callback', tag: 'Calendar', description: 'Where Microsoft sends the browser back after the consent screen.' + CALLBACK_QUERY, responses: plain({ ...CALLBACK_REDIRECT, 400: NO_AUTHORIZATION_CODE, 503: RESTORING }) }) },
    '/api/v1/calendar/outlook/accounts': {
      get: op({ summary: 'List connected Outlook accounts', tag: 'Calendar', admin: true, responses: plain({ ...OK, 503: OUTLOOK_NOT_SET_UP }) }),
    },
    '/api/v1/calendar/outlook/accounts/{id}': {
      put: op({
        summary: 'Update Outlook account (name, auto-sync calendar, owner)',
        tag: 'Calendar',
        admin: true,
        params: [idParam()],
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/OutlookAccountUpdateInput'),
        responses: answers({
          200: { description: 'Outlook account updated' },
          404: OUTLOOK_ACCOUNT_OR_CALENDAR_NOT_FOUND,
          409: {
            description: 'Auto-sync activation conflicts with recurring series that have linked occurrence overrides',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OutlookAutoSyncOverrideConflict' } } },
          },
        }),
      }),
      delete: op({ summary: 'Disconnect and delete Outlook account', tag: 'Calendar', admin: true, params: [idParam()], stateChanging: true, responses: answers({ ...OK, 404: OUTLOOK_ACCOUNT_NOT_FOUND }) }),
    },
    '/api/v1/calendar/outlook/accounts/{id}/calendars': {
      get: op({ summary: 'List calendars for an Outlook account', tag: 'Calendar', admin: true, params: [idParam(), REFRESH_PARAM], responses: answers({ ...OK, 404: OUTLOOK_ACCOUNT_NOT_FOUND, 409: PROVIDER_CONFLICT, 502: REMOTE_REFUSED, 503: apiError('Outlook is not configured (reason `outlook_not_configured`, also before the account is looked up), or a backup is being restored.') }) }),
      patch: op({ summary: 'Enable or disable an Outlook calendar as push target', tag: 'Calendar', admin: true, params: [idParam()], stateChanging: true, requestBody: jsonBody('#/components/schemas/OutlookCalendarSelectionInput'), responses: answers({ ...OK, 404: OUTLOOK_ACCOUNT_OR_CALENDAR_NOT_FOUND, 409: apiError('Series with linked exceptions cannot sync to Outlook (reason `outlook_auto_sync_overrides`).') }) }),
    },
    '/api/v1/calendar/outlook/sync': {
      post: op({ summary: 'Run Outlook one-way push', tag: 'Calendar', admin: true, stateChanging: true, responses: plain({ ...OK, 409: PROVIDER_CONFLICT, 502: REMOTE_REFUSED, 503: OUTLOOK_NOT_SET_UP }) }),
    },
    '/api/v1/calendar/outlook/status': {
      get: op({ summary: 'Get Outlook push status', tag: 'Calendar' }),
    },
  };
}

/** `/api/v1/calendar/{seriesId}/occurrences/{recurrenceId}` to `/api/v1/calendar/{id}/exceptions`. */
function calendarEventPaths() {
  return {
    '/api/v1/calendar/{seriesId}/occurrences/{recurrenceId}': {
      put: op({
        summary: 'Update one recurring calendar occurrence',
        tag: 'Calendar',
        params: [
          idParam('seriesId', 'Recurring series ID'),
          stringPathParam('recurrenceId', RECURRENCE_ID_PARAM),
        ],
        stateChanging: true,
        description: 'Creates or updates a linked replacement for one original slot of an eligible local-only series. Scalar fields, assignments, attachments, and `reminder_offsets` are compared with the expanded series defaults. Saving no actual difference restores the normal series occurrence only when a linked replacement existed for that slot; a slot excluded by a deletion or detached replacement remains excluded. `local_calendar_id` is refused here (400): calendar membership applies to the whole series.' + ATTACHMENT_RIGHTS + UNREADABLE_INPUT,
        requestBody: jsonBody('#/components/schemas/CalendarOccurrenceOnlyMutation'),
        responses: {
          200: {
            description: 'Resolved calendar occurrence',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarOccurrenceResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: SERIES_NOT_FOUND_AFTER_UPLOAD,
          409: apiError(`A date-only recurrence_id matches two occurrences (reason \`ambiguous_recurrence_id\`; send the exact recurrence_id), or ${STORAGE_CHANGED_TEXT}`),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      delete: op({
        summary: 'Delete one recurring calendar occurrence',
        tag: 'Calendar',
        params: [
          idParam('seriesId', 'Recurring series ID'),
          stringPathParam('recurrenceId', RECURRENCE_ID_PARAM),
        ],
        stateChanging: true,
        description: 'Deletes a linked replacement when present and keeps an EXDATE on the master so the original slot remains suppressed.',
        responses: {
          204: { description: 'Occurrence deleted' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: apiError('Calendar series not found'),
          409: AMBIGUOUS_RECURRENCE_ID,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/calendar/{seriesId}/occurrences/{recurrenceId}/following': {
      put: op({
        summary: 'Split a recurring calendar series',
        tag: 'Calendar',
        params: [
          idParam('seriesId', 'Recurring series ID'),
          stringPathParam('recurrenceId', RECURRENCE_ID_PARAM),
        ],
        stateChanging: true,
        description: 'Truncates the original series before the selected original slot, creates a successor series, transfers every later exclusion except the selected slot, and reparents later linked replacements atomically.' + ATTACHMENT_RIGHTS + UNREADABLE_INPUT,
        requestBody: jsonBody('#/components/schemas/CalendarOccurrenceFollowingMutation'),
        responses: {
          200: {
            description: 'First occurrence updated as the whole series',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarOccurrenceResponse' } } },
          },
          201: {
            description: 'Successor calendar series created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarOccurrenceResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: SERIES_NOT_FOUND_AFTER_UPLOAD,
          409: {
            description: `Linked occurrence replacements require exact-count orphan confirmation, or a date-only recurrence_id matches two occurrences (reason \`ambiguous_recurrence_id\`), or ${STORAGE_CHANGED_TEXT}, or ${SERIES_CHANGED_TEXT}`,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarOverrideOrphanConflict' } } },
          },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      delete: op({
        summary: 'Delete this and following recurring occurrences',
        tag: 'Calendar',
        params: [
          idParam('seriesId', 'Recurring series ID'),
          stringPathParam('recurrenceId', RECURRENCE_ID_PARAM),
        ],
        stateChanging: true,
        description: 'Truncates immediately before the selected original slot, removes later linked replacements, and preserves later exclusions. Selecting the first slot deletes the whole series.',
        responses: {
          204: { description: 'Selected and following occurrences deleted' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: apiError('Calendar series not found'),
          409: AMBIGUOUS_RECURRENCE_ID,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/calendar/{id}/comments': {
      get: op({ summary: 'List comments on a calendar event', tag: 'Calendar', params: [idParam()], responses: answers({ ...OK, 404: EVENT_NOT_FOUND }), description: 'Oldest first. Anyone who may see the event may read its comments. The comments of a recurring event belong to the whole series; only those stored on a row the caller sees are listed. A paired display reads under the wall rule.' }),
      post: op({ summary: 'Comment on a calendar event', tag: 'Calendar', params: [idParam()], stateChanging: true, requestBody: jsonBody('#/components/schemas/EventCommentInput'), responses: answers({ 201: { description: 'Comment created' }, 403: FORBIDDEN, 404: EVENT_NOT_FOUND }), description: 'Body: { comment }. `@Name` mentions are read from the text and push-notify the mentioned members that may see the event. Nothing is written to a synced calendar.' }),
    },
    '/api/v1/calendar/{id}/comments/{commentId}': {
      patch: op({ summary: 'Edit an event comment', tag: 'Calendar', params: [idParam(), idParam('commentId', 'Comment ID')], stateChanging: true, requestBody: jsonBody('#/components/schemas/EventCommentInput'), responses: answers({ ...OK, 403: NOT_THE_AUTHOR, 404: COMMENT_NOT_FOUND }), description: 'Body: { comment }. The author only; sets updated_at.' }),
      delete: op({ summary: 'Delete an event comment', tag: 'Calendar', params: [idParam(), idParam('commentId', 'Comment ID')], stateChanging: true, responses: answers({ ...OK, 403: NOT_THE_AUTHOR, 404: COMMENT_NOT_FOUND }), description: 'The author, or an admin moderating.' }),
    },
    '/api/v1/calendar/{id}': {
      get: op({
        summary: 'Get calendar event',
        operationId: 'getCalendarEvent',
        tag: 'Calendar',
        params: [idParam()],
        responses: {
          200: {
            description: 'Calendar event',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarEventResponse' } } },
          },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'Calendar event not found' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      put: op({
        summary: 'Update calendar event',
        operationId: 'updateCalendarEvent',
        tag: 'Calendar',
        params: [idParam()],
        stateChanging: true,
        description: 'Supports document-storage attachments. Omit attachment fields to preserve the current attachment, send new `attachment_data` to create and link a document, or set `remove_attachment` to true to unlink it without deleting the library document. Legacy events may still return `attachment_data`. A recurrence-rule or anchor change that would orphan linked replacements returns 409 with `calendar_override_orphans` and the exact `orphaned_override_count`; retry with the same value in `confirmed_orphan_count` to preserve those replacements as standalone events. The same confirmation is required before assigning an outbound target to a series with linked replacements. Changing a mirrored field (title, description, location, color, all-day, start/end, recurrence) of an event synced to Google pushes the change there, and switching `target_google_calendar_id` moves it to the other Google calendar. The remote call runs after the response and is retried by the next sync run if it fails. PUT stores the validated start and end, exactly as POST does; up to v2.68.0 it wrote the raw request value. `start_datetime` may be omitted to keep it, but an empty or null start is rejected with 400; an empty or null `end_datetime` clears the end.' + ATTACHMENT_RIGHTS + DATETIME_INPUT + END_BEFORE_START_INPUT + SERIES_END_INPUT + UNREADABLE_INPUT,
        requestBody: jsonBody('#/components/schemas/CalendarEventUpdateInput'),
        responses: {
          200: {
            description: 'Calendar event updated',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarEventResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: apiError('A new attachment without write access to the Documents module, or a change to an attachment whose document the caller cannot read.'),
          404: { description: 'Calendar event not found' },
          409: {
            description: `Linked occurrence replacements require exact-count orphan confirmation, or ${STORAGE_CHANGED_TEXT}, or ${SERIES_CHANGED_TEXT}, or \`remove_from_icloud\` cannot be carried out`,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/CalendarOverrideOrphanConflict' } } },
          },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      delete: op({
        summary: 'Delete calendar event',
        operationId: 'deleteCalendarEvent',
        tag: 'Calendar',
        params: [idParam()],
        stateChanging: true,
        description: 'An event mirrored to Google Calendar is deleted there as well. The remote call runs after the response; if it fails, the next sync run retries it. The same holds for CalDAV and iCloud, where a series and its changed occurrences are one object: deleting the series removes them all, and a changed occurrence cannot be deleted on its own (409).',
        responses: {
          204: { description: 'Calendar event deleted' },
          400: apiError('A linked occurrence of a series; it goes through the occurrence routes (reason `calendar_occurrence_route_required`), or a path id that is not plain digits (reason `validation`).'),
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: apiError('Calendar event not found'),
          409: apiError('A changed occurrence of a series in a synced CalDAV or iCloud calendar (reason `calendar_foreign_series_occurrence`). Nothing was deleted; `foreign_series_id` of `GET /calendar/{id}` names the series.'),
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/calendar/{id}/reset': {
      post: op({ summary: 'Reset external calendar event to source state', tag: 'Calendar', params: [idParam()], stateChanging: true, responses: answers({ ...OK, 403: apiError('Only its creator, the owner of its subscription or an admin may reset the event.'), 404: EVENT_NOT_FOUND }), description: 'Response: { data: { reset: true, restored } }. `restored` is true when the event was put back from the feed values kept at the last sync (offline, at once). It is false for an event synced before those values were kept: the edit mark is cleared, and the original text comes with the next sync (D#2330).' }),
    },
    '/api/v1/calendar/{id}/exceptions': {
      post: op({ summary: 'Exclude a single occurrence of a recurring event (EXDATE)', tag: 'Calendar', params: [idParam()], stateChanging: true, requestBody: jsonBody('#/components/schemas/CalendarExceptionInput'), responses: answers({ 201: { description: 'Occurrence excluded' }, 403: FORBIDDEN, 404: EVENT_NOT_FOUND, 409: AMBIGUOUS_RECURRENCE_ID }), description: 'Body: { recurrence_id } - the occurrence as the calendar reads return it (see the `recurrenceId` path parameter of the occurrence routes for the three forms). The former body { date: `YYYY-MM-DD` } is still accepted with its earlier meaning. The exact key of the matched occurrence is stored and returned as `exception_date` and `recurrence_id`. A key that names no occurrence of the series answers 400 with reason `invalid_recurrence_id`; a date that matches two occurrences (the night of a clock change) answers 409 with reason `ambiguous_recurrence_id`. Up to v2.78.0 any well-formed date was stored unchecked.' }),
    },
  };
}

/** `/api/v1/calendar/external-calendars` to `/api/v1/calendar/external-calendars/default-assignee-backfill`. */
function calendarExternalCalendarPaths() {
  return {
    '/api/v1/calendar/external-calendars': {
      patch: op({ summary: 'Set default assignees or reminder rule of an external calendar', tag: 'Calendar', admin: true, stateChanging: true, requestBody: jsonBody('#/components/schemas/ExternalCalendarAssigneesInput'), responses: answers({ ...OK, 404: apiError('The calendar is neither synced nor offered by its account: `This calendar has not been synced yet.`') }), description: 'Body: { source, external_id, default_assignee_user_ids?, default_assignee_user_id?, reminder_offsets? }. At least one of the three optional fields is required; omitting a field preserves its stored value (#1408). `[]` or `null` clears the respective setting. Response: { data: { source, external_id, default_assignee_user_ids, default_assignee_user_id, reminder_offsets } }, the single assignee field carrying the first person. Events arriving from that calendar are assigned to these members (#1897), the first one primary. `reminder_offsets` sets the per-calendar reminder rule for assigned members (#1408). An event moved to another calendar of the same account follows to that calendar\'s people while its assignment is still exactly the people of the calendar it came from. Without it the first batch of a newly enabled calendar came in unassigned and had to be filled in by hand (#730). The sync only refreshes name and colour on conflict, so settings stored here stay.' }),
    },
    '/api/v1/calendar/rule-reminder-calendars': {
      get: op({ summary: 'List synced calendars with active reminder rules', tag: 'Calendar', responses: answers(OK), description: 'Available to any authenticated member with calendar read access (#1408). Returns `{ data: [{ key, source, name, color, reminderOffsets }] }` for external calendars and visible ICS subscriptions (`shared = 1` or owned by the caller) that carry a non-empty `reminder_offsets` rule, so Settings -> Personal -> Notifications can offer per-calendar mute toggles without exposing credentials or URLs.' }),
    },
    '/api/v1/calendar/external-calendars/default-assignee-backfill': {
      get: op({ summary: 'Count imported events a default-assignee backfill would fill', tag: 'Calendar', admin: true, params: [{ name: 'moved_after', in: 'query', required: false, schema: { type: 'string' }, description: 'The `moved_next` of the previous page. A value that is no such cursor answers 400 from the route.' }], responses: answers(OK), description: 'Query: `moved_after` (optional) - the `moved_next` of the previous page. Response: { data: { count, token, moved, moved_total, moved_offset, moved_next } }. `count` counts already imported events from calendars of every account that carry a default assignee and are not assigned to anyone yet (#1154). `token` fingerprints exactly that set - which events, and which person each would get - and is meant to be sent back as `expected_token` (#1171). `moved` lists, one entry per event, events whose assignees are still exactly the untouched default assignees of another calendar of the same account (same provider; for CalDAV the same account), in a calendar with different default assignees, never edited in Yuvomi and not pushed out (#1307): { event_id, title, start_datetime, all_day, calendar_name, from_user_ids, from_names, to_user_ids, to_names, from_user_id, from_name, to_user_id, to_name } - the single fields carry the first person and all names joined (#1897). Only events the requesting admin may see under the calendar visibility rule are listed, counted or changed (no admin bypass, as everywhere in the calendar); `count` and `token` only count and name no event, as before. The list comes in pages of at most 5000 entries, oldest start first: `moved_total` counts all, `moved_offset` those before this page, and `moved_next` is the cursor for the next page (null on the last), so a page left entirely unticked does not hide the ones after it. Such an event may have been moved between calendars before the move started carrying the assignment along, or it may sit in a calendar whose default assignee was changed later; the data cannot tell the two apart, so these events are not part of `count` and change only when picked one by one.' }),
      post: op({ summary: 'Apply default assignees to already imported events', tag: 'Calendar', admin: true, stateChanging: true, requestBody: jsonBody('#/components/schemas/DefaultAssigneeBackfillInput'), responses: answers({ ...OK, 409: apiError('The candidates changed since they were counted; `data` carries the new count, token and first page.') }), description: 'Body: { expected_count, expected_token?, moves? } - the count and the token the confirmation was based on; when the candidate set changed since, the call answers 409 with { data: { count, token, moved, moved_total, moved_offset, moved_next } } (the first page) and changes nothing. With `expected_token` a change of the same size is caught as well (an event assigned by hand while a new import takes its place, or a calendar switched to another person); without it only the count is compared (#1171). `moves` is the list of `moved` entries the admin picked, each as { event_id, from_user_ids, to_user_ids } exactly as listed (the earlier form { event_id, from_user_id, to_user_id } still works for one person), each event at most once and at most 5000 entries, as many as the preview lists; a longer list answers 400 with a message naming the limit (#1307); each entry is checked on its own against the same rule and visibility as the preview, without loading the list and without needing a page, and an entry that does not match that way also answers 409. Without `moves` no existing assignment is changed. Only the confirmed candidate list and the picked moves are processed, each event re-checked when written, so `assigned` can be lower than expected if events changed in the meantime. Response: { data: { assigned } }. Runs in batches so a long history does not block other requests; inherited reminders whose time has passed are marked dismissed. A default assignee only reaches events imported after it was set. This one-off action assigns it to the events already imported from that calendar, across all accounts, but only where an event is not assigned to anyone yet: an assignment made by hand is left alone (#1154). It cannot tell a never-assigned event from one whose assignment was removed by hand. ICS subscriptions are not included.' }),
    },
  };
}

export function calendarPaths() {
  return withCaseReasons('calendar', CASE_REASONS, {
    ...calendarEventListPaths(),
    ...calendarConnectedSourcePaths(),
    ...calendarImportAndFeedPaths(),
    ...calendarLocalCalendarPaths(),
    ...calendarCaldavPaths(),
    ...calendarOutlookPaths(),
    ...calendarEventPaths(),
    ...calendarExternalCalendarPaths(),
  });
}

// #1909: die Faelle, die ein Nutzer erreicht, tragen einen `reason` neben dem
// `error` - je Operation der Satz, der sie nennt.
const NOT_OWNER = '`not_owner` (403, without the module\'s `*_edit_others` capability only events you created or are assigned to can be changed or deleted - R23)';
const EVENT_GONE = '`calendar_event_not_found` (404, the event does not exist or is not visible to the caller)';
const SERIES_GONE = '`calendar_series_not_found` (404, the series does not exist or is not visible to the caller)';
const SELECTED_CALENDAR_GONE = '`calendar_selected_calendar_not_found` (400, the `local_calendar_id` names a local calendar that no longer exists)';
const EVENT_END_CASE = '`calendar_end_before_start` (400, `end_datetime` lies before `start_datetime`)';
const SERIES_CASES = '`calendar_series_no_occurrence` (400, the `recurrence_rule` has no occurrence on or after the start date), '
  + '`calendar_series_ends_before_start` (400, its `UNTIL` lies before the start day)';
// Die Verwaltung der eigenen Kalender und die Liste der Sync-Ziele brauchen
// Schreibzugriff auf den Kalender (#2267) - ein Leser bekommt sie nicht.
const CALENDAR_WRITE_REQUIRED = '`cross_module_access` (403, the caller has no write access to the calendar module - for API tokens a `calendar:write` scope)';
// Personen einer Quelle (#1897, #1221, #1940): dieselbe Pruefung fuer alle fuenf Routen.
const ASSIGNEE_REASONS = '`calendar_assignee_invalid` (400, not a list of user ids), `calendar_assignee_unknown` (400, a user id names no account), `calendar_assignee_not_member` (400, a person who is not a household member; people already stored on the source stay valid)';

const SUBSCRIPTION_GONE = '`calendar_subscription_not_found` (404)';
const OUTLOOK_NOT_CONFIGURED = '`outlook_not_configured` (503, MS_CLIENT_ID, MS_CLIENT_SECRET or MS_REDIRECT_URI is not set)';
const OUTLOOK_REAUTH = '`outlook_reauth_required` (409, Microsoft no longer accepts the stored sign-in)';
const GOOGLE_NOT_CONNECTED = '`google_not_configured` (409, Google Calendar is not set up or not connected)';
const OUTLOOK_OVERRIDES = '`outlook_auto_sync_overrides` (409, series with linked exceptions cannot sync to Outlook)';
// An account in the path that does not exist (#2810, decision 11): looked up
// before the service, which answered 500 or a 502 `remote_failed` for it.
const CALDAV_ACCOUNT_GONE = '`caldav_account_not_found` (404, no CalDAV account with this id)';
const OUTLOOK_ACCOUNT_GONE = '`outlook_account_not_found` (404, no Outlook account with this id)';

// Kalender-Sync und Kalender-Abos (#1909): was die Seiten beim Verbinden und
// Abonnieren selbst sagen. Jede andere Absage beim Verbinden ist die Antwort des
// fremden Servers und kommt ohne `reason`, ihr Text in `error`.
const ICS_URL = '`calendar_ics_url_invalid` (400, `url` is not an address), '
  + '`calendar_ics_url_scheme` (400, only https:// and webcal:// - with ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK also http://)';
const ICS_FETCH = '`calendar_ics_private_address` (400, the address resolves to a private network), '
  + '`calendar_ics_http_status` (400, the feed answered with a status that is not a success; `params.status`), '
  + '`calendar_ics_too_large` (400, the feed is larger than the limit; `params.limit_mb`), '
  + '`calendar_ics_too_many_events` (400, the calendar has more events or repetitions than one run takes; nothing is changed)';
const ICS_NAME = '`calendar_subscription_name_invalid` (400, `name` is empty or longer than 100 characters)';

// A refusal of the foreign server comes as its class, never its text (Phase 0
// section H, remoteFailure in server/utils/http.js).
const REMOTE_FAILURE = 'a refusal of the server answers 502 with `remote_auth_failed` (HTTP 401/403), '
  + '`remote_http_status` (another HTTP status, `params.status`), `remote_unreachable` (network, TLS or timeout), '
  + '`remote_redirect_refused` (entered with https, the server leads to http on another host) '
  + 'or `remote_failed`, the class in `detail` (`HTTP 401`, `ECONNREFUSED`, `timeout`, `redirect`), never the server\'s text';

const CASE_REASONS = {
  '/api/v1/calendar/caldav/accounts': {
    post: '`caldav_account_exists` (409, an account with this URL and username is already connected), '
      + `\`caldav_no_calendars\` (400, the server answered, but the account has no calendars); ${REMOTE_FAILURE}`,
  },
  '/api/v1/calendar/apple/connect': {
    post: '`apple_url_invalid` (400, `url` does not start with http(s)), '
      + `\`apple_no_calendars\` (400, connected, but the account has no calendars); ${REMOTE_FAILURE}`,
  },
  '/api/v1/calendar/apple/sync': {
    post: `\`apple_not_configured\` (409, no Apple calendar is connected); ${REMOTE_FAILURE}`,
  },
  '/api/v1/calendar/calendars': { post: CALENDAR_WRITE_REQUIRED },
  '/api/v1/calendar/calendars/reorder': { patch: CALENDAR_WRITE_REQUIRED },
  '/api/v1/calendar/calendars/{id}': { put: CALENDAR_WRITE_REQUIRED, delete: CALENDAR_WRITE_REQUIRED },
  '/api/v1/calendar/sync-targets': { get: CALENDAR_WRITE_REQUIRED },
  '/api/v1/calendar/external-calendars': { patch: ASSIGNEE_REASONS },
  '/api/v1/calendar/subscriptions': { post: `${ASSIGNEE_REASONS}, ${ICS_NAME}, ${ICS_URL}, ${ICS_FETCH}` },
  '/api/v1/calendar/subscriptions/{id}': {
    patch: `${ASSIGNEE_REASONS}, ${SUBSCRIPTION_GONE}, ${ICS_NAME}`,
    delete: SUBSCRIPTION_GONE,
  },
  '/api/v1/calendar/subscriptions/{id}/sync': { post: SUBSCRIPTION_GONE },
  '/api/v1/calendar/outlook/accounts/{id}': {
    put: `${OUTLOOK_ACCOUNT_GONE}, ${OUTLOOK_OVERRIDES}, `
      + '`outlook_account_name_invalid` (400, `name` is empty after trimming), '
      + '`outlook_calendar_not_found` (404, `autoSyncCalendarId` names no calendar of this account), '
      + '`outlook_calendar_read_only` (400, `autoSyncCalendarId` names a read-only calendar), '
      + '`calendar_assignee_unknown` (400, `ownerUserId` names no user account), '
      + '`calendar_assignee_not_member` (400, the owner is not a household member), '
      + '`outlook_no_fields_to_update` (400, no field was supplied to change)',
    delete: OUTLOOK_ACCOUNT_GONE,
  },
  '/api/v1/calendar/outlook/accounts/{id}/calendars': {
    patch: `${OUTLOOK_ACCOUNT_GONE}, \`outlook_calendar_not_found\` (404, no calendar with this id belongs to this account), ${OUTLOOK_OVERRIDES}`,
    get: `${OUTLOOK_NOT_CONFIGURED}, ${OUTLOOK_ACCOUNT_GONE}, ${OUTLOOK_REAUTH}; ${REMOTE_FAILURE}`,
  },
  '/api/v1/calendar/caldav/accounts/{id}': {
    put: `${CALDAV_ACCOUNT_GONE}, `
      + '`caldav_no_fields_to_update` (400, no field was supplied to change), '
      + '`caldav_no_calendars` (400, the server answered, but the account has no calendars), '
      + `\`caldav_account_exists\` (409, another account already has this URL and username), \`caldav_account_changed\` (409, the account changed during each of three connection tests; nothing is saved, the request may be sent again); ${REMOTE_FAILURE}`,
    delete: CALDAV_ACCOUNT_GONE,
  },
  '/api/v1/calendar/caldav/accounts/{id}/calendars': {
    get: `${CALDAV_ACCOUNT_GONE}, \`caldav_no_calendars\` (400, the server answered, but the account has no calendars); ${REMOTE_FAILURE}`,
    patch: `${CALDAV_ACCOUNT_GONE}, \`caldav_calendar_not_found\` (404, no calendar with this URL belongs to this account)`,
  },
  '/api/v1/calendar/outlook/auth': { get: OUTLOOK_NOT_CONFIGURED },
  '/api/v1/calendar/outlook/accounts': { get: OUTLOOK_NOT_CONFIGURED },
  '/api/v1/calendar/outlook/sync': { post: `${OUTLOOK_NOT_CONFIGURED}, ${OUTLOOK_REAUTH}; ${REMOTE_FAILURE}` },
  '/api/v1/calendar/google/sync': { post: `${GOOGLE_NOT_CONNECTED}; ${REMOTE_FAILURE}` },
  '/api/v1/calendar/google/calendars': {
    get: `${GOOGLE_NOT_CONNECTED}; ${REMOTE_FAILURE}`,
    patch: `${GOOGLE_NOT_CONNECTED}; ${REMOTE_FAILURE}`,
  },
  '/api/v1/calendar/import': { post: `${ASSIGNEE_REASONS}, ${SELECTED_CALENDAR_GONE}, ${ICS_URL}, ${ICS_FETCH}; a feed that cannot be fetched otherwise: ${REMOTE_FAILURE}` },
  '/api/v1/calendar/caldav/accounts/{id}/reminder-lists': {
    get: `${CALDAV_ACCOUNT_GONE}; ${REMOTE_FAILURE}`,
    patch: `${ASSIGNEE_REASONS}, \`reminder_list_assignee_not_tasks\` (400, default assignees for a list mapped to shopping), ${CALDAV_ACCOUNT_GONE}, \`caldav_reminder_list_not_found\` (404, no reminder list with this URL belongs to this account)`,
  },
  '/api/v1/calendar': { post: `${SELECTED_CALENDAR_GONE}, ${EVENT_END_CASE}, ${SERIES_CASES}` },
  '/api/v1/calendar/{id}/comments': { get: EVENT_GONE, post: EVENT_GONE },
  '/api/v1/calendar/{id}/comments/{commentId}': {
    patch: `${EVENT_GONE}, \`calendar_comment_not_found\` (404, the comment is not there - deleted in the meantime)`,
    delete: `${EVENT_GONE}, \`calendar_comment_not_found\` (404, the comment is not there - deleted in the meantime)`,
  },
  '/api/v1/calendar/{id}': {
    get: EVENT_GONE,
    put: `${NOT_OWNER}, ${EVENT_GONE}, ${SELECTED_CALENDAR_GONE}, ${EVENT_END_CASE}, ${SERIES_CASES}, ${SERIES_CHANGED_REASON}, ${ICLOUD_REMOVAL_REASONS}`,
    delete: `${NOT_OWNER}, ${EVENT_GONE}, \`calendar_foreign_series_occurrence\` (409, a changed occurrence of a series in a synced calendar)`,
  },
  '/api/v1/calendar/{seriesId}/occurrences/{recurrenceId}': {
    put: `${NOT_OWNER}, ${SERIES_GONE}`,
    delete: `${NOT_OWNER}, ${SERIES_GONE}`,
  },
  '/api/v1/calendar/{seriesId}/occurrences/{recurrenceId}/following': {
    put: `${NOT_OWNER}, ${SERIES_GONE}, ${SELECTED_CALENDAR_GONE}, `
      + '`empty_successor_series` (400, the successor series has no occurrence on or after its start date), '
      + SERIES_CHANGED_REASON,
    delete: `${NOT_OWNER}, ${SERIES_GONE}`,
  },
  '/api/v1/calendar/{id}/reset': { post: EVENT_GONE },
  '/api/v1/calendar/{id}/exceptions': {
    post: `${NOT_OWNER}, ${EVENT_GONE}, `
      + '`malformed_recurrence_id` (400, `recurrence_id` or `date` is not an occurrence key), '
      + '`invalid_recurrence_id` (400, the key names no occurrence of this series), '
      + '`ambiguous_recurrence_id` (409, a date-only key matches two occurrences)',
  },
};
