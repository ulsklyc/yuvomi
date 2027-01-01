import { op, idParam, idempotencyHeaderParam, withCaseReasons, withValidationRefusal } from '../helpers.js';
import { MAX_TITLE } from '../../api/formats.ts';
import { COLOR_PATTERN, DATE_PATTERN, OPTIONAL_DATE_PATTERN, TIME_PATTERN } from '../../utils/datetime-pattern.js';
import {
  MAX_BULK_OVERRIDE_DAYS, MAX_CUSTOM_FIELD_NAME, MAX_CYCLE_LENGTH, MAX_FIELD_VALUE_LENGTH, MAX_ICON_NAME_LENGTH, MAX_PATTERN_DAY_ROWS,
  MAX_REMINDER_OFFSET_MINUTES, MAX_SCHEDULE_NOTE, MAX_SHORT_CODE, MAX_WEEKLY_HOURS, MIN_CYCLE_LENGTH, MIN_WEEKLY_HOURS,
  MAX_DAY_CHANGES, MAX_DAY_EXTRAS, MAX_PLANS_PER_PERSON, MAX_PLAN_BLOCKS, MAX_PLAN_ITEMS, MAX_PLAN_PERIODS, MAX_PLAN_TEXT, MAX_PLAN_WEEKS, PLAN_CATEGORIES,
} from '../../services/schedule-fields.js';
import { MAX_SHIFT_FIELDS } from '../array-limits.js';

/**
 * Schichtplan (#786).
 *
 * `/entries` ist die einzige Route, die rechnet statt zu speichern: sie loest
 * Muster und Ausnahmen zum Lesezeitpunkt auf und legt nichts in
 * `calendar_events` ab. Der Zeitraum ist begrenzt - ohne Grenze baut ein Aufruf
 * einen Eintrag je Tag und Mitglied.
 *
 * Seit #2810 traegt jede Operation mit Rumpf ein Anfrage-Schema, das
 * validateRequest() vor dem Handler prueft. Unbekannte Felder bleiben
 * erlaubt: die App schickt Formularreste wie `mode` und `shift_preset` mit.
 */

/**
 * The answers of an operation with its real success status (#2810).
 * @param {number} status
 * @param {string} description
 * @param {Record<string, unknown>} [extra]
 */
const answers = (status, description, extra = {}) => ({
  [status]: { description },
  400: { $ref: '#/components/responses/BadRequest' },
  401: { $ref: '#/components/responses/Unauthorized' },
  500: { $ref: '#/components/responses/InternalServerError' },
  ...extra,
});
const FORBIDDEN = { 403: { $ref: '#/components/responses/Forbidden' } };
/** @param {string} what */
const notFound = (what) => ({ 404: { description: `${what} not found` } });

/**
 * A JSON body. `required: false` for a partial update whose fields are all
 * optional: a request without a body reaches the handler as before.
 * @param {Record<string, unknown>} schema
 * @param {boolean} [required]
 */
const body = (schema, required = true) => ({
  required,
  description: 'JSON request body',
  content: { 'application/json': { schema: { type: 'object', ...schema } } },
});

/** @param {string} name @param {string} what */
const pathId = (name, what) => idParam(name, `${what}, plain decimal digits.`);
const dayKeyParam = {
  name: 'dateKey',
  in: 'path',
  required: true,
  description: 'The day `YYYY-MM-DD`; a day that does not exist is refused by the route.',
  schema: { type: 'string', pattern: DATE_PATTERN },
};

// Ziffern-Text ist eine Altform (#2810): `id()` las die Ids per parseInt.
// Die App schickt Zahlen.
const LEGACY_NOTE = 'Digit text is accepted as a legacy form.';

/**
 * A record id in the body: a whole number, digit text as the legacy form.
 * `0` and below stay the route's own 400.
 * @param {string} description
 * @param {{ nullable?: boolean }} [options]
 */
const bodyId = (description, { nullable = false } = {}) => ({
  anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^[0-9]+$' }, ...(nullable ? [{ type: 'null' }] : [])],
  description: `${description} ${LEGACY_NOTE}`,
});

/**
 * A text of at most `max` characters as sent; the route trims and counts again.
 * @param {number} max
 * @param {boolean} nullable
 * @param {string} description
 */
const text = (max, nullable, description) => ({
  type: nullable ? ['string', 'null'] : 'string',
  maxLength: max,
  description: `${description} At most ${max} characters as sent.`,
});

/** @param {string} pattern */
const optionalPattern = (pattern) => `^(?:${pattern.slice(1, -1)})?$`;
/** @param {string} description */
const day = (description) => ({ type: 'string', pattern: DATE_PATTERN, description: `${description} \`YYYY-MM-DD\`; a day that does not exist is refused by the route.` });
/** @param {string} description */
const optionalDay = (description) => ({ type: ['string', 'null'], pattern: OPTIONAL_DATE_PATTERN, description: `${description} \`YYYY-MM-DD\`; \`null\` or \`""\` means none.` });
/** @param {string} description */
const time = (description) => ({ type: ['string', 'null'], pattern: optionalPattern(TIME_PATTERN), description: `${description} \`HH:MM\`; \`null\` or \`""\` means none. Start and end come together.` });

const fieldValues = {
  type: ['object', 'null'],
  propertyNames: { pattern: '^[0-9]+$' },
  additionalProperties: { type: ['string', 'null'], maxLength: MAX_FIELD_VALUE_LENGTH },
  description: `Values of the custom fields attached to the shift type, keyed by the custom field id (digit text). A value is text of at most ${MAX_FIELD_VALUE_LENGTH} characters as sent; \`null\` or empty means not set.`,
};
const detachedFieldValues = {
  ...fieldValues,
  description: 'Stored values of fields that are not attached to the shift type, as GET /schedule/overrides, GET /schedule/extras and `previous` of PUT /schedule/days answer them (only when there are any). They are not part of the entry; send them along when the entry is written anew with the same shift type.',
};
const noteField = text(MAX_SCHEDULE_NOTE, true, 'A note; `null` or `""` means none.');
const userIdField = bodyId('The household member, a whole number; `null` or left out is the caller. A member may only name themselves (else 403 before any other check).', { nullable: true });
const optionalShiftTypeId = bodyId('The shift type, a whole number; `null` or left out is a free day.', { nullable: true });
const requiredShiftTypeId = {
  ...bodyId('The shift type, a whole number.'),
  'x-reason': { required: 'schedule_shift_type_required' },
};
const reminderOffset = {
  type: ['integer', 'null'],
  minimum: 0,
  maximum: MAX_REMINDER_OFFSET_MINUTES,
  description: `Minutes before the start to remind, 0-${MAX_REMINDER_OFFSET_MINUTES}; \`null\` or left out is no own reminder.`,
};

const shiftTypeFields = {
  name: text(MAX_TITLE, false, 'The name; empty after trimming spaces is refused.'),
  short_code: text(MAX_SHORT_CODE, true, 'A short code; `null` or `""` means none.'),
  start_time: time('Start time'),
  end_time: time('End time'),
  color: { type: ['string', 'null'], pattern: optionalPattern(COLOR_PATTERN), description: 'A HEX color `#RRGGBB`; `null` or `""` is the default (new) or keeps the stored one (update).' },
  icon: text(MAX_ICON_NAME_LENGTH, true, 'A Lucide icon name of lowercase letters, digits and hyphens (checked by the route); `null` or `""` means none.'),
};

const patternFields = {
  name: text(MAX_TITLE, false, 'The name; empty after trimming spaces is refused.'),
  anchor_date: day('The first day of the cycle'),
  cycle_length: {
    type: 'integer',
    minimum: MIN_CYCLE_LENGTH,
    maximum: MAX_CYCLE_LENGTH,
    description: `Days of one cycle, ${MIN_CYCLE_LENGTH}-${MAX_CYCLE_LENGTH}.`,
  },
  valid_from: optionalDay('First day the pattern applies'),
  valid_until: optionalDay('Last day the pattern applies'),
  is_active: { type: 'boolean', description: 'A boolean, not text or a number.' },
};

// Own times of an override or extra. Left out = kept (while the shift type stays), null = removed.
const ownTime = (/** @type {string} */ description) => ({
  type: ['string', 'null'], pattern: optionalPattern(TIME_PATTERN),
  description: `${description} \`HH:MM\`, only together with the other one; \`null\` or \`""\` removes both, left out keeps them.`,
});
const ownTimeFields = { start_time: ownTime('Own start of this day.'), end_time: ownTime('Own end of this day.') };
const keepLessons = { type: 'boolean', description: 'The override replaces the rotation only; the lessons of plans stay. Left out: kept as stored, true when the override gets own times for the first time.' };

// PUT /days writes the override whole: what `main` leaves out is removed.
const mainTime = (/** @type {string} */ description) => ({
  ...ownTime(description),
  description: `${description} \`HH:MM\`, only together with the other one; left out, \`null\` or \`""\` removes the own times and the shift type's apply.`,
});
const mainProperties = {
  shift_type_id: bodyId('The shift type; `null` is an explicit day off.', { nullable: true }),
  note: text(MAX_SCHEDULE_NOTE, true, 'A note; left out, `null` or `""` removes the stored one.'),
  field_values: { ...fieldValues, description: `${fieldValues.description} Left out, the stored values stay while the shift type does, else they are removed.` },
  start_time: mainTime('Own start of this day.'),
  end_time: mainTime('Own end of this day.'),
  keep_lessons: { type: 'boolean', description: 'The override replaces the rotation only; the lessons of plans stay. Left out: true when the body gives own times, else false.' },
  detached_field_values: detachedFieldValues,
};

const overrideFields = {
  user_id: userIdField,
  shift_type_id: optionalShiftTypeId,
  note: noteField,
  field_values: fieldValues,
  ...ownTimeFields,
  keep_lessons: keepLessons,
};

const extraFields = {
  user_id: userIdField,
  shift_type_id: requiredShiftTypeId,
  note: noteField,
  reminder_offset_minutes: reminderOffset,
  field_values: fieldValues,
  ...ownTimeFields,
};

/**
 * @param {string} name
 * @param {boolean} required
 */
const queryDay = (name, required) => (required
  // `format: date` is the day the route takes; the check reads the pattern
  // alone, and a day that does not exist keeps the route's own refusal
  // (#3035). An optional day may be empty, which no format names.
  ? { name, in: 'query', required, description: 'The day `YYYY-MM-DD`.', schema: { type: 'string', format: 'date' }, 'x-accepts': { type: 'string', pattern: DATE_PATTERN } }
  : { name, in: 'query', required, description: 'The day `YYYY-MM-DD`; left out or empty means unbounded.', schema: { type: 'string', pattern: OPTIONAL_DATE_PATTERN } });
/** @param {string} description */
const queryUserId = (description) => ({
  name: 'user_id', in: 'query', required: false, description: `${description} Plain decimal digits; given twice is refused.`, schema: { type: 'integer' },
});

const ORDER_NOTE = ' A request outside the schema answers 400 before anything is looked up, so it comes before the 404 and 403 of the route.';
const OWNER_NOTE = ' A member who names another member in `user_id` gets 403 before the request is checked any further; an admin may name anyone.';

/** Entries, shift types, their fields and the custom fields. */
function shiftTypePaths() {
  return {
    '/api/v1/schedule/entries': {
      get: op({
        summary: 'Resolve schedule entries for a date range',
        description: 'Computed at read time from rotations, overrides, extra shifts and timetable plans; nothing is written to the calendar. The range is capped at 731 days.',
        tag: 'Schedule',
        params: [queryDay('from', true), queryDay('to', true), queryUserId('Limit to one household member; an unknown one answers 404.'),
          { name: 'hidden_days', in: 'query', required: false, description: 'Also answer `hidden_days`: per plan (`user_id`, `plan_id`, `date_key`, the plan\'s `category` and `kind`) the days on which only a day override keeps the plan from having an entry.', schema: { type: 'string', enum: ['1'] } }],
        responses: answers(200, 'Entries', notFound('User')),
      }),
    },
    '/api/v1/schedule/shift-types': {
      get: op({ summary: 'List shift types', tag: 'Schedule' }),
      post: op({
        summary: 'Create a shift type',
        description: 'Any member may add one.',
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({ required: ['name'], properties: shiftTypeFields }),
        responses: answers(201, 'Shift type created'),
      }),
    },
    '/api/v1/schedule/shift-types/{id}': {
      put: op({
        summary: 'Update a shift type',
        description: `Only its creator or an administrator. A partial update: a field left out stays as it is.${ORDER_NOTE}`,
        tag: 'Schedule',
        params: [pathId('id', 'Shift type ID')],
        stateChanging: true,
        requestBody: body({ properties: shiftTypeFields }, false),
        responses: answers(200, 'Shift type updated', { ...FORBIDDEN, ...notFound('Shift type') }),
      }),
      delete: op({
        summary: 'Delete a shift type',
        description: 'Only its creator or an administrator. Answers 409 while a pattern or override still references it.',
        tag: 'Schedule',
        params: [pathId('id', 'Shift type ID')],
        stateChanging: true,
        responses: answers(204, 'Shift type deleted', { ...FORBIDDEN, ...notFound('Shift type'), 409: { description: 'The shift type is still in use' } }),
      }),
    },
    '/api/v1/schedule/shift-types/{id}/fields': {
      put: op({
        summary: 'Replace which custom fields are attached to a shift type',
        description: `Deletes and re-inserts the whole attachment set in one transaction, same shape as PUT /patterns/{id}/days. Rejects a custom_field_id that does not exist or repeats within the payload.${ORDER_NOTE}`,
        tag: 'Schedule',
        params: [pathId('id', 'Shift type ID')],
        stateChanging: true,
        requestBody: body({
          required: ['fields'],
          properties: {
            fields: {
              type: 'array',
              maxItems: MAX_SHIFT_FIELDS,
              items: {
                type: 'object',
                required: ['custom_field_id', 'position'],
                properties: {
                  custom_field_id: bodyId('The custom field, a whole number.'),
                  position: { type: 'integer', minimum: 0, description: 'The order, a whole number from 0; may repeat.' },
                  show_in_overlay: { type: 'boolean', description: 'Show the value in the overlay; left out is false.' },
                },
              },
            },
          },
        }),
        responses: answers(200, 'Fields replaced', { ...FORBIDDEN, ...notFound('Shift type') }),
      }),
    },
    '/api/v1/schedule/household-members': {
      get: op({
        summary: 'List people selectable for the Overview tab',
        description: 'Real household members only - filtered through the strict household member predicate, so housekeeping staff and split-expense guests never appear.',
        tag: 'Schedule',
      }),
    },
    '/api/v1/schedule/custom-fields': {
      get: op({ summary: 'List custom fields', description: 'Household-wide definitions, defined once and attachable to any number of shift types.', tag: 'Schedule' }),
      post: op({
        summary: 'Create a custom field',
        description: 'Any member may add one.',
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({ required: ['name'], properties: { name: text(MAX_CUSTOM_FIELD_NAME, false, 'The name; empty after trimming spaces is refused.') } }),
        responses: answers(201, 'Custom field created'),
      }),
    },
    '/api/v1/schedule/custom-fields/{id}': {
      put: op({
        summary: 'Rename a custom field',
        description: `Only its creator or an administrator. \`name\` left out keeps it.${ORDER_NOTE}`,
        tag: 'Schedule',
        params: [pathId('id', 'Custom field ID')],
        stateChanging: true,
        requestBody: body({ properties: { name: text(MAX_CUSTOM_FIELD_NAME, false, 'The name; `null` or empty after trimming spaces is refused.') } }, false),
        responses: answers(200, 'Custom field renamed', { ...FORBIDDEN, ...notFound('Custom field') }),
      }),
      delete: op({
        summary: 'Delete a custom field',
        description: 'Only its creator or an administrator. Cascades: also removes its shift-type attachments and any values already recorded against it.',
        tag: 'Schedule',
        params: [pathId('id', 'Custom field ID')],
        stateChanging: true,
        responses: answers(204, 'Custom field deleted', { ...FORBIDDEN, ...notFound('Custom field') }),
      }),
    },
  };
}

/** Cycle patterns and their days. */
function patternPaths() {
  return {
    '/api/v1/schedule/patterns': {
      get: op({
        summary: 'List cycle patterns',
        tag: 'Schedule',
        params: [queryUserId('Only the patterns of this household member; an unknown one answers 404.')],
        responses: answers(200, 'Patterns', notFound('User')),
      }),
      post: op({
        summary: 'Create a cycle pattern',
        description: OWNER_NOTE.trim(),
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({ required: ['name', 'anchor_date', 'cycle_length'], properties: { user_id: userIdField, ...patternFields } }),
        responses: answers(201, 'Pattern created', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/patterns/{id}': {
      put: op({
        summary: 'Update a cycle pattern',
        description: `Only the owner or an administrator. A partial update: a field left out stays as it is; \`user_id\` is ignored.${ORDER_NOTE}`,
        tag: 'Schedule',
        params: [pathId('id', 'Pattern ID')],
        stateChanging: true,
        requestBody: body({ properties: { user_id: { description: 'Ignored: a pattern keeps its owner.' }, ...patternFields } }, false),
        responses: answers(200, 'Pattern updated', { ...FORBIDDEN, ...notFound('Pattern') }),
      }),
      delete: op({
        summary: 'Delete a cycle pattern',
        description: 'Its cycle days go with it.',
        tag: 'Schedule',
        params: [pathId('id', 'Pattern ID')],
        stateChanging: true,
        responses: answers(204, 'Pattern deleted', { ...FORBIDDEN, ...notFound('Pattern') }),
      }),
    },
    '/api/v1/schedule/patterns/{id}/days': {
      get: op({ summary: 'List the cycle days of a pattern', tag: 'Schedule', params: [pathId('id', 'Pattern ID')], responses: answers(200, 'Cycle days', notFound('Pattern')) }),
      put: op({
        summary: 'Replace all cycle days of a pattern',
        description: `Deletes and re-inserts every day of the cycle in one transaction. A position may repeat - a cycle day can carry several classes at different times (a timetable), each its own shift type; an omitted position is a free day. The days array is capped at ${MAX_PATTERN_DAY_ROWS} rows; a position must lie below the cycle length.${ORDER_NOTE}`,
        tag: 'Schedule',
        params: [pathId('id', 'Pattern ID')],
        stateChanging: true,
        requestBody: body({
          required: ['days'],
          properties: {
            days: {
              type: 'array',
              maxItems: MAX_PATTERN_DAY_ROWS,
              items: {
                type: 'object',
                required: ['position'],
                properties: {
                  position: { type: 'integer', minimum: 0, description: 'The cycle day, a whole number from 0, below the cycle length.' },
                  shift_type_id: optionalShiftTypeId,
                  field_values: fieldValues,
                },
              },
            },
          },
        }),
        responses: answers(200, 'Cycle days replaced', { ...FORBIDDEN, ...notFound('Pattern') }),
      }),
    },
  };
}

/** Overrides, extra shifts, the feed and the own preferences. */
function dayPaths() {
  return {
    '/api/v1/schedule/overrides': {
      get: op({
        summary: 'List per-day overrides',
        tag: 'Schedule',
        params: [queryUserId('Only the overrides of this household member; an unknown one answers 404.'), queryDay('from', false), queryDay('to', false)],
        responses: answers(200, 'Overrides', notFound('User')),
      }),
      delete: op({
        summary: 'Remove overrides across a date range',
        description: `The counterpart to /overrides/fill - a single indexed delete, so it carries the read-side range cap (731 days) rather than the smaller one on fill. A range whose \`from\` lies after \`to\` is refused with 400 and reason \`range_reversed\`.${OWNER_NOTE}`,
        tag: 'Schedule',
        params: [queryUserId('Household member; defaults to the caller.'), queryDay('from', true), queryDay('to', true)],
        stateChanging: true,
        responses: answers(200, 'Overrides removed', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/overrides/fill': {
      post: op({
        summary: 'Fill a date range of overrides in one call',
        description: `Upserts the same shift type (or NULL for a free day) across an inclusive range - e.g. marking a vacation - instead of one PUT per day. It writes whole days: own times and \`keep_lessons\` of the days it writes are removed. Writes real rows, so it is capped separately from /entries at 100 days. A range whose \`from\` lies after \`to\` is refused with 400 and reason \`range_reversed\`.${OWNER_NOTE}`,
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({ required: ['from', 'to'], properties: { from: day('The first day'), to: day('The last day, inclusive,'), ...overrideFields } }),
        responses: answers(200, 'Overrides written', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/overrides/bulk': {
      put: op({
        summary: 'Write and clear many per-day overrides in one call',
        description: `For the month editor: \`days\` upserts one override per date (\`shift_type_id: null\` is an explicit day off), \`clear\` removes the override of a date (a date without one is skipped). One transaction, so a refused body writes nothing, and one reminder resync afterwards. Own times and \`keep_lessons\` of a day are kept or set like on PUT /overrides/{dateKey}. A day's \`note\` and \`field_values\`, when sent, replace the stored ones. Left out, an existing note stays, and its custom field values stay while the shift type is unchanged and are cleared when it changes. Values of fields that are not attached to the shift type stay while the shift type does; another shift type removes them with the rest. \`days\` and \`clear\` together name at most ${MAX_BULK_OVERRIDE_DAYS} dates and no date may appear twice (400, reasons \`schedule_bulk_too_many_days\`, \`schedule_bulk_duplicate_day\`). Answers \`written\` (the days upserted) and \`cleared\` (the overrides actually removed).${OWNER_NOTE}`,
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({
          required: ['days', 'clear'],
          properties: {
            user_id: userIdField,
            days: {
              type: 'array',
              maxItems: MAX_BULK_OVERRIDE_DAYS,
              'x-reason': { maxItems: 'schedule_bulk_too_many_days' },
              description: 'The days to upsert; `[]` for none.',
              items: {
                type: 'object',
                required: ['date_key', 'shift_type_id'],
                properties: { date_key: day('The day'), shift_type_id: bodyId('The shift type, a whole number; `null` is an explicit day off.', { nullable: true }), ...ownTimeFields, keep_lessons: keepLessons, note: overrideFields.note, field_values: fieldValues, detached_field_values: detachedFieldValues },
              },
            },
            clear: {
              type: 'array',
              maxItems: MAX_BULK_OVERRIDE_DAYS,
              'x-reason': { maxItems: 'schedule_bulk_too_many_days' },
              description: 'The days whose override is removed; `[]` for none.',
              items: day('The day'),
            },
          },
        }),
        responses: answers(200, 'Overrides written and cleared', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/overrides/{dateKey}': {
      put: op({
        summary: 'Set a per-day override',
        description: `The body is the whole override: \`shift_type_id\`, \`note\` and \`field_values\` are all required (#2810); up to v2.93 a missing shift type made the day free, a missing note wiped the stored one and missing field values were kept. A NULL shift type is an explicit day off, which is why deleting the override is the only way back to the pattern. \`field_values\` replaces the stored values, \`{}\` or \`null\` clears them. \`start_time\`, \`end_time\` and \`keep_lessons\` are optional and kept when left out, as long as the shift type stays.${OWNER_NOTE}`,
        tag: 'Schedule',
        params: [dayKeyParam],
        stateChanging: true,
        requestBody: body({ required: ['shift_type_id', 'note', 'field_values'], properties: overrideFields }),
        responses: answers(200, 'Override set', FORBIDDEN),
      }),
      delete: op({
        summary: 'Remove a per-day override',
        description: OWNER_NOTE.trim(),
        tag: 'Schedule',
        params: [dayKeyParam, queryUserId('Household member; defaults to the caller.')],
        stateChanging: true,
        responses: answers(204, 'Override removed', { ...FORBIDDEN, ...notFound('Override') }),
      }),
    },
    '/api/v1/schedule/extras': {
      get: op({
        summary: 'List extra shifts (additive to the primary pattern/override slot)',
        tag: 'Schedule',
        params: [queryUserId('Only the extra shifts of this household member; an unknown one answers 404.'), queryDay('from', false), queryDay('to', false)],
        responses: answers(200, 'Extra shifts', notFound('User')),
      }),
      post: op({
        summary: 'Add an extra shift on a day',
        description: `Additive to whatever the primary slot resolves for that day - never an upsert, so multiple extras (even sharing a shift type) may exist on the same date. Addressed by its own id, not by (user_id, date_key) like overrides.${OWNER_NOTE}`,
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({ required: ['date_key', 'shift_type_id'], properties: { date_key: day('The day'), ...extraFields, detached_field_values: detachedFieldValues } }),
        responses: answers(201, 'Extra shift added', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/extras/fill': {
      post: op({
        summary: 'Add the same extra shift across a date range in one call',
        description: `An insert loop, not an upsert - every day in range gets its own new row. Writes real rows, capped at 100 days like /overrides/fill. A range whose \`from\` lies after \`to\` is refused with 400 and reason \`range_reversed\`.${OWNER_NOTE}`,
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({ required: ['from', 'to', 'shift_type_id'], properties: { from: day('The first day'), to: day('The last day, inclusive,'), ...extraFields, detached_field_values: detachedFieldValues } }),
        responses: answers(200, 'Extra shifts added', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/extras/{id}': {
      put: op({
        summary: 'Update an extra shift',
        description: `Any field left out of the body keeps its previous value. user_id may never be reassigned (it is ignored).${ORDER_NOTE}`,
        tag: 'Schedule',
        params: [pathId('id', 'Extra shift ID')],
        stateChanging: true,
        requestBody: body({
          properties: {
            user_id: { description: 'Ignored: an extra shift keeps its owner.' },
            date_key: day('The day'),
            shift_type_id: bodyId('The shift type, a whole number.'),
            note: noteField,
            reminder_offset_minutes: reminderOffset,
            field_values: fieldValues,
            ...ownTimeFields,
          },
        }, false),
        responses: answers(200, 'Extra shift updated', { ...FORBIDDEN, ...notFound('Extra shift') }),
      }),
      delete: op({
        summary: 'Remove an extra shift',
        tag: 'Schedule',
        params: [pathId('id', 'Extra shift ID')],
        stateChanging: true,
        responses: answers(204, 'Extra shift removed', { ...FORBIDDEN, ...notFound('Extra shift') }),
      }),
    },
    '/api/v1/schedule/feed': {
      get: op({ summary: 'Get own schedule ICS feed status', tag: 'Schedule' }),
      delete: op({ summary: 'Disable own schedule ICS feed', description: 'A body is ignored.', tag: 'Schedule', stateChanging: true }),
    },
    '/api/v1/schedule/feed/regenerate': {
      post: op({ summary: 'Regenerate own schedule ICS feed token', description: 'A body is ignored.', tag: 'Schedule', stateChanging: true }),
    },
    '/api/v1/schedule/preferences': {
      get: op({ summary: 'Get own shift-start reminder offset and weekly-hours target', tag: 'Schedule' }),
      put: withValidationRefusal(op({
        summary: 'Set own shift-start reminder offset, weekly-hours target and overtime tracking',
        description: 'Each field may be omitted to leave it unchanged; `reminderOffsetMinutes` and `weeklyHours` may be set to null to reset them to their default (reminder off, 40h/week). `overtimeEnabled` is a boolean. A change to reminderOffsetMinutes triggers an immediate resync so it takes effect without waiting for the next periodic pass.',
        tag: 'Schedule',
        stateChanging: true,
        requestBody: body({
          properties: {
            reminderOffsetMinutes: { ...reminderOffset, description: `Minutes before a shift starts, 0-${MAX_REMINDER_OFFSET_MINUTES}; \`null\` switches the reminder off.` },
            weeklyHours: { type: ['integer', 'null'], minimum: MIN_WEEKLY_HOURS, maximum: MAX_WEEKLY_HOURS, description: `The weekly target, ${MIN_WEEKLY_HOURS}-${MAX_WEEKLY_HOURS} hours; \`null\` is 40.` },
            overtimeEnabled: { type: 'boolean' },
          },
        }, false),
      })),
    },
  };
}

export function schedulePaths() {
  return withCaseReasons('schedule', CASE_REASONS, { ...shiftTypePaths(), ...patternPaths(), ...dayPaths(), ...planPaths() });
}

// Plans, subjects, day changes, the conversion (routes/schedule-plans.ts) and one day (routes/schedule-days.ts).

const hexColor = { type: ['string', 'null'], pattern: optionalPattern(COLOR_PATTERN), description: 'A HEX color `#RRGGBB`; `null` or `""` means none.' };
const clockTime = { type: 'string', pattern: TIME_PATTERN, description: '`HH:MM`.' };
/** @param {string} description @param {Record<string, unknown>} [rest] */
const nullableInt = (description, rest = {}) => ({ type: ['integer', 'null'], ...rest, description });
const planText = (/** @type {string} */ description) => text(MAX_PLAN_TEXT, true, description);
const plainUserId = nullableInt('The household member; `null` or left out is the caller. A member may only name themselves (else 403 before any other check).');

const subjectProperties = {
  name: text(MAX_PLAN_TEXT, false, 'The name, unique per person regardless of case.'),
  short_name: text(MAX_SHORT_CODE, true, 'A short name.'),
  room: planText('The usual room.'),
  teacher: planText('The teacher.'),
  color: hexColor,
};

const planItem = {
  type: 'object',
  properties: {
    id: { type: 'integer', description: 'A stored item of this plan (update only); left out for a new one.' },
    week_index: nullableInt('Week of the rotation, 0 = A; `null` is every week.', { minimum: 0, maximum: MAX_PLAN_WEEKS - 1 }),
    weekday: nullableInt('ISO weekday, 1 = Monday. Either this or `date`.', { minimum: 1, maximum: 7 }),
    date: optionalDay('A single day. Either this or `weekday`.'),
    period: nullableInt('Number of a period of the plan. Either this or `start_time` and `end_time`.', { minimum: 1 }),
    start_time: time('Own start time'),
    end_time: time('Own end time'),
    subject_id: nullableInt('A subject of the same person.'),
    title: planText('The name shown instead of the subject; an item needs a subject or a title.'),
    label: planText('Kind of lesson, e.g. lecture or exercise.'),
    room: planText('`null` is the subject\'s usual room.'),
    teacher: planText('`null` is the subject\'s teacher.'),
    color: hexColor,
  },
};

const planRevision = { type: 'integer', minimum: 1, description: 'The `revision` the plan was read with.' };

const planProperties = {
  name: text(MAX_TITLE, false, 'The name; empty after trimming spaces is refused.'),
  category: { type: 'string', enum: [...PLAN_CATEGORIES] },
  kind: { type: 'string', enum: ['timetable', 'times'], description: '`times` items carry their own times, no periods.' },
  weeks: { type: 'integer', minimum: 1, maximum: MAX_PLAN_WEEKS, description: 'Weeks in the rotation.' },
  anchor_date: optionalDay('A day of week A; stored as its Monday'),
  valid_from: optionalDay('First day the plan applies'),
  valid_until: optionalDay('Last day the plan applies'),
  active: { type: 'boolean' },
  only_without_others: { type: 'boolean', description: 'Applies only on days without a rotation shift and without a lesson of another plan.' },
  pause_school_holidays: { type: 'boolean', description: 'Pauses in the school holidays of the household\'s region while those are switched on.' },
  pause_public_holidays: { type: 'boolean', description: 'Pauses on the public holidays of the household\'s region while those are switched on.' },
  counts_as_work: { type: 'boolean', description: 'Default: true for work, vocational and self_employed.' },
  periods: {
    type: 'array',
    maxItems: MAX_PLAN_PERIODS,
    description: 'Lesson times. Sent, it replaces the whole set.',
    items: { type: 'object', required: ['number', 'start_time', 'end_time'], properties: { number: { type: 'integer', minimum: 1, maximum: 99 }, start_time: clockTime, end_time: clockTime } },
  },
  blocks: {
    type: 'array',
    maxItems: MAX_PLAN_BLOCKS,
    description: 'Date ranges, both ends included. With any, the plan applies only inside them. Sent, it replaces the whole set.',
    items: { type: 'object', required: ['from', 'to'], properties: { from: day('The first day'), to: day('The last day') } },
  },
  items: {
    type: 'array',
    maxItems: MAX_PLAN_ITEMS,
    description: 'Lessons. Sent, it is the whole new set: a stored item named by `id` is updated and keeps its day changes, one not named is deleted with them.',
    items: planItem,
  },
};

const changeItem = {
  type: 'object',
  required: ['item_id', 'date_key'],
  properties: {
    item_id: { type: 'integer' },
    date_key: day('The day'),
    cancelled: { type: 'boolean', description: 'The lesson does not take place. The other fields are stored and not shown until it takes place again; send them along to keep them.' },
    subject_id: nullableInt('Substituted subject, of the same person.'),
    title: planText('Substituted title.'),
    room: planText('Other room.'),
    teacher: planText('Other teacher.'),
    start_time: time('Other start time'),
    end_time: time('Other end time'),
    note: noteField,
  },
};

const dayExtraFields = {
  detached_field_values: detachedFieldValues,
  shift_type_id: bodyId('The shift type, a whole number.'),
  note: noteField,
  reminder_offset_minutes: reminderOffset,
  field_values: fieldValues,
  ...ownTimeFields,
};

/** PUT /days adds rows, so it takes the header the POSTs take (server/openapi.js). */
function withIdempotencyHeader(/** @type {any} */ operation) {
  return {
    ...operation,
    parameters: [...(operation.parameters ?? []), idempotencyHeaderParam()],
    responses: { ...operation.responses, 409: { description: 'Idempotency-Key conflict: reused for a different request, or the first attempt is still running' } },
  };
}

function planPaths() {
  const write = { tag: 'Schedule', stateChanging: true };
  return {
    '/api/v1/schedule/subjects': {
      get: op({ summary: 'List subjects', tag: 'Schedule', params: [queryUserId('Only the subjects of this household member.')], responses: answers(200, 'Subjects', notFound('User')) }),
      post: op({
        ...write,
        summary: 'Create a subject for a person',
        description: OWNER_NOTE.trim(),
        requestBody: body({ required: ['name'], properties: { user_id: plainUserId, ...subjectProperties } }),
        responses: answers(201, 'Subject created', { ...FORBIDDEN, 409: { description: 'The person already has a subject with this name' } }),
      }),
    },
    '/api/v1/schedule/subjects/{id}': {
      put: op({
        ...write,
        summary: 'Update a subject',
        description: `A partial update. Own subjects, an administrator any.${ORDER_NOTE}`,
        params: [pathId('id', 'Subject ID')],
        requestBody: body({ properties: subjectProperties }, false),
        responses: answers(200, 'Subject updated', { ...FORBIDDEN, ...notFound('Subject'), 409: { description: 'The person already has a subject with this name' } }),
      }),
      delete: op({
        ...write,
        summary: 'Delete a subject',
        description: 'Lessons and day changes that used it keep its name as title, and the room, teacher and colour they showed. With `only_unused=1` a subject that a lesson or a day change uses is left alone (409).',
        params: [pathId('id', 'Subject ID'), { name: 'only_unused', in: 'query', required: false, description: 'Delete only while nothing uses the subject.', schema: { type: 'string', enum: ['1'] } }],
        responses: answers(204, 'Subject deleted', { ...FORBIDDEN, ...notFound('Subject'), 409: { description: 'In use, with `only_unused=1`' } }),
      }),
    },
    '/api/v1/schedule/plans': {
      get: op({ summary: 'List plans with their periods, blocks and items', tag: 'Schedule', params: [queryUserId('Only the plans of this household member.')], responses: answers(200, 'Plans', notFound('User')) }),
      post: op({
        ...write,
        summary: 'Create a plan',
        description: `A lesson grid or a plan of own times, resolved at read time by GET /schedule/entries (\`source: "plan"\`). At most ${MAX_PLANS_PER_PERSON} plans per person. A plan lesson gets no start reminder.${OWNER_NOTE}`,
        requestBody: body({ required: ['name', 'category'], properties: { user_id: plainUserId, ...planProperties } }),
        responses: answers(201, 'Plan created', FORBIDDEN),
      }),
    },
    '/api/v1/schedule/plans/{id}': {
      get: op({ summary: 'Get one plan', tag: 'Schedule', params: [pathId('id', 'Plan ID')], responses: answers(200, 'Plan', notFound('Plan')) }),
      put: op({
        ...write,
        summary: 'Update a plan, for all weeks or from a Monday on',
        description: `A partial update that names the \`revision\` it read; an outdated one writes nothing and answers 409 \`schedule_plan_changed\` with \`data.plan\` and \`data.series\`. Parts of a series may not overlap. Answers \`dropped_day_changes\`. With \`effective_from\` (a Monday after \`valid_from\`) the plan ends the day before and a copy with the changes starts then, with new plan and item ids and the same \`series_id\`; item ids in the request are the old ones, and day changes from that day on move along. Answers \`data\` (the plan now in force) and \`ended_plan\` (or null).${ORDER_NOTE}`,
        params: [pathId('id', 'Plan ID')],
        requestBody: body({ required: ['revision'], properties: { revision: planRevision, ...planProperties, effective_from: optionalDay('The Monday the change starts') } }),
        responses: answers(200, 'Plan updated', { ...FORBIDDEN, ...notFound('Plan'), 409: { description: 'The plan was changed in the meantime' } }),
      }),
      delete: op({
        ...write,
        summary: 'Delete a plan with its items and day changes',
        params: [pathId('id', 'Plan ID'), { in: 'query', name: 'revision', required: true, schema: { type: 'integer', minimum: 1 }, description: 'The revision that was read.' }],
        responses: answers(204, 'Plan deleted', { ...FORBIDDEN, ...notFound('Plan'), 409: { description: 'The plan was changed in the meantime' } }),
      }),
    },
    '/api/v1/schedule/day-changes': {
      put: op({
        ...write,
        summary: 'Cancel, substitute or annotate single lessons',
        description: `One transaction. Each entry of \`changes\` is the whole change of one item on one day; \`clear\` removes changes. Together at most ${MAX_DAY_CHANGES}, no lesson and day twice. Answers \`written\`, \`cleared\` and \`previous\` (what each touched lesson had, for undo).`,
        requestBody: body({
          properties: {
            changes: { type: 'array', maxItems: MAX_DAY_CHANGES, items: changeItem },
            clear: { type: 'array', maxItems: MAX_DAY_CHANGES, items: { type: 'object', required: ['item_id', 'date_key'], properties: { item_id: { type: 'integer' }, date_key: day('The day') } } },
          },
        }),
        responses: answers(200, 'Changes written and cleared', { ...FORBIDDEN, ...notFound('Plan item') }),
      }),
    },
    '/api/v1/schedule/patterns/{id}/convert': {
      post: op({
        ...write,
        summary: 'Turn a rotation used as a timetable into a plan',
        description: `Lesson times become periods, the chosen custom fields subject, room and teacher; the rotation is switched off, not deleted. \`dry_run\` only answers the preview. A field id left out takes the default (subject: the first field shown in the calendar), \`null\` takes none.${ORDER_NOTE}`,
        params: [pathId('id', 'Pattern ID')],
        requestBody: body({
          properties: {
            dry_run: { type: 'boolean' },
            name: text(MAX_TITLE, true, 'Name of the plan; default the rotation\'s.'),
            category: { type: 'string', enum: [...PLAN_CATEGORIES] },
            subject_field_id: nullableInt('Custom field holding the subject.'),
            room_field_id: nullableInt('Custom field holding the room.'),
            teacher_field_id: nullableInt('Custom field holding the teacher.'),
            pause_school_holidays: { type: 'boolean', description: 'The plan rests in the school holidays; default false.' },
          },
        }, false),
        responses: { ...answers(201, 'Plan created', { ...FORBIDDEN, ...notFound('Pattern'), 409: { description: 'The rotation already has a plan' } }), 200: { description: 'Preview (`dry_run`)' } },
      }),
    },
    '/api/v1/schedule/days/{dateKey}': {
      put: withIdempotencyHeader(op({
        ...write,
        summary: 'Write the override and extra shifts of one day at once',
        description: `One transaction and one reminder resync. \`main\` is the whole override (\`main\` itself left out = untouched, \`null\` = removed). Inside it, left out means removed: \`note\`, and \`start_time\`/\`end_time\` (the shift type's times apply); \`keep_lessons\` left out = true when times are given, else false; \`field_values\` left out stay while the shift type does; \`extras\` adds, changes and removes extra shifts of that person and day. Answers \`entries\` (the day as in GET /schedule/entries) and \`previous\`, a body for this same endpoint that undoes the write. Accepts an \`Idempotency-Key\`.${OWNER_NOTE}`,
        params: [dayKeyParam],
        requestBody: body({
          properties: {
            user_id: userIdField,
            main: {
              type: ['object', 'null'],
              required: ['shift_type_id'],
              properties: mainProperties,
            },
            extras: {
              type: 'object',
              properties: {
                add: { type: 'array', maxItems: MAX_DAY_EXTRAS, items: { type: 'object', required: ['shift_type_id'], properties: dayExtraFields } },
                update: { type: 'array', maxItems: MAX_DAY_EXTRAS, items: { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, ...dayExtraFields } } },
                remove: { type: 'array', maxItems: MAX_DAY_EXTRAS, items: { type: 'integer' } },
              },
            },
          },
        }),
        responses: answers(200, 'Day written', { ...FORBIDDEN, ...notFound('Extra shift') }),
      })),
    },
  };
}

// #1909: die Faelle, die ein Nutzer erreicht, tragen einen `reason` neben dem
// englischen `error` - je Operation der Satz, der sie nennt.
const TYPE_GONE = '`schedule_shift_type_not_found` (404, the shift type was deleted)';
const FIELD_GONE = '`schedule_custom_field_not_found` (404, the custom field was deleted)';
const PATTERN_GONE = '`schedule_pattern_not_found` (404, the pattern was deleted)';
const EXTRA_GONE = '`schedule_extra_shift_not_found` (404, the extra shift was deleted)';
const SELECTED_TYPE_GONE = '`schedule_selected_shift_type_not_found` (400, the chosen `shift_type_id` was deleted)';
const TYPE_REQUIRED = '`schedule_shift_type_required` (400, `shift_type_id` is missing or not a positive number)';
const CASE_REASONS = {
  '/api/v1/schedule/shift-types/{id}': {
    put: TYPE_GONE,
    delete: `${TYPE_GONE}, \`schedule_shift_type_in_use\` (409, a pattern, override or extra shift still uses it)`,
  },
  '/api/v1/schedule/shift-types/{id}/fields': {
    put: `${TYPE_GONE}, \`schedule_selected_custom_field_not_found\` (400, a chosen \`custom_field_id\` was deleted)`,
  },
  '/api/v1/schedule/custom-fields/{id}': { put: FIELD_GONE, delete: FIELD_GONE },
  '/api/v1/schedule/patterns/{id}': {
    put: `${PATTERN_GONE}, \`schedule_cycle_length_conflict\` (400, the new \`cycle_length\` would cut off cycle days that are set)`,
    delete: PATTERN_GONE,
  },
  '/api/v1/schedule/patterns/{id}/days': { get: PATTERN_GONE, put: `${PATTERN_GONE}, ${SELECTED_TYPE_GONE}` },
  '/api/v1/schedule/overrides/fill': { post: SELECTED_TYPE_GONE },
  '/api/v1/schedule/overrides/bulk': { put: `${SELECTED_TYPE_GONE}, \`schedule_bulk_too_many_days\` (400, more than ${MAX_BULK_OVERRIDE_DAYS} dates in \`days\` and \`clear\` together), \`schedule_bulk_duplicate_day\` (400, a date named twice), \`schedule_times_need_shift\` (400, own times on a free day)` },
  '/api/v1/schedule/overrides/{dateKey}': {
    put: `${SELECTED_TYPE_GONE}, \`schedule_times_need_shift\` (400, own times on a free day)`,
    delete: '`schedule_override_not_found` (404, there is no override on that day)',
  },
  '/api/v1/schedule/extras': { post: `${SELECTED_TYPE_GONE}, ${TYPE_REQUIRED}` },
  '/api/v1/schedule/extras/fill': { post: `${SELECTED_TYPE_GONE}, ${TYPE_REQUIRED}` },
  '/api/v1/schedule/extras/{id}': { put: `${EXTRA_GONE}, ${SELECTED_TYPE_GONE}, ${TYPE_REQUIRED}`, delete: EXTRA_GONE },
  '/api/v1/schedule/subjects': { post: '`schedule_subject_name_taken` (409)' },
  '/api/v1/schedule/subjects/{id}': { put: '`schedule_subject_not_found` (404), `schedule_subject_name_taken` (409)', delete: '`schedule_subject_not_found` (404), `schedule_subject_in_use` (409, with `only_unused`)' },
  '/api/v1/schedule/plans': {
    post: '`schedule_plan_invalid_item`, `schedule_plan_period_missing`, `schedule_plan_period_duplicate`, `schedule_subject_not_found`, `schedule_plan_item_not_found`, `schedule_plan_limit`, `schedule_plan_date_outside`, `range_reversed` (all 400)',
  },
  '/api/v1/schedule/plans/{id}': {
    get: '`schedule_plan_not_found` (404)',
    put: '`schedule_plan_not_found` (404); 400: `schedule_plan_invalid_item`, `schedule_plan_period_missing`, `schedule_plan_period_duplicate`, `schedule_plan_item_not_found`, `schedule_subject_not_found`, `schedule_plan_limit`, `schedule_effective_from_not_monday`, `schedule_effective_from_outside`, `schedule_plan_date_outside`, `schedule_plan_date_before_effective`, `schedule_plan_series_overlap`, `range_reversed`; `schedule_plan_changed` (409)',
    delete: '`schedule_plan_not_found` (404), `schedule_plan_changed` (409)',
  },
  '/api/v1/schedule/day-changes': {
    put: '`schedule_plan_item_not_found` (404); 400: `schedule_change_empty`, `schedule_change_duplicate`, `schedule_change_no_occurrence`, `schedule_subject_not_found`',
  },
  '/api/v1/schedule/patterns/{id}/convert': {
    post: `${PATTERN_GONE}; 400: \`schedule_convert_cycle_length\`, \`schedule_convert_nothing\`, \`schedule_convert_inactive\`, \`schedule_selected_custom_field_not_found\`, \`schedule_plan_limit\`, \`schedule_convert_too_large\`; \`schedule_convert_done\` (409)`,
  },
  '/api/v1/schedule/days/{dateKey}': { put: `${EXTRA_GONE}, ${SELECTED_TYPE_GONE}, \`schedule_times_need_shift\` (400, a free day), \`schedule_day_duplicate\` (400, an extra shift named twice)` },
};
