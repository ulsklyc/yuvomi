/**
 * Module: OpenAPI component schemas - birthdays (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';

// Die Erinnerungsfelder spiegeln `validateReminder()` in
// server/routes/birthdays.js; die Obergrenze ist 999 Wochen in Minuten.
const BIRTHDAY_REMINDER_MAX_MINUTES = 999 * 10080;

// WEIT mit Absicht (#2810): ein Wert, der genau dem gespeicherten entspricht,
// geht unveraendert durch, auch ausserhalb der Regeln - das kann nur der
// Handler pruefen, er kennt den Bestand. Das Frontend schickt Text.
const reminderValue = { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] };

const birthdayInputProperties = {
  name: { type: 'string', minLength: 1, maxLength: MAX_TITLE },
  kind: {
    type: 'string',
    enum: ['birthday', 'anniversary', 'memorial', 'other'],
    description: 'Type of yearly day (#3789). Defaults to `birthday`. Non-birthday kinds count years when the year is known, send no congratulations, do not accept `name_day`, and may share a contact with a birthday or other yearly days.',
  },
  // Kein `format: date`: mit `year_unknown` ersetzt der Handler das Jahr, bevor
  // er den Kalender prueft (ein 29.02. eines Gemeinjahres ist dann gueltig).
  birth_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'The birth date `YYYY-MM-DD`. With `year_unknown` its year is a placeholder: the server stores 2000 (a leap year, so 29 February stays valid) whatever year is sent.' },
  year_unknown: {
    description: 'The year of birth is unknown (#2095): only day and month of `birth_date` count, and `next_age` is null. Responses carry it as 0 or 1; null counts as false. Omitted on update, the stored value stays; turning it off needs a `birth_date` with its real year in the same request.',
    oneOf: [
      { type: 'boolean' },
      { type: 'integer', enum: [0, 1] },
      { type: 'null' },
    ],
  },
  name_day: { type: ['string', 'null'], pattern: '^\\s*(\\d{2}-\\d{2}\\s*)?$', description: 'Month and day (`MM-DD`), or null or "" to clear it.' },
  is_lunar: {
    oneOf: [
      { type: 'boolean' },
      { type: 'integer', enum: [0, 1] },
    ],
    description: 'Stores the birthday as a recurring Chinese lunar (农历) month/day instead of a Gregorian date (#2759). Only valid for `kind: "birthday"`. When true, `lunar_month` and `lunar_day` are required (optionally `lunar_leap`); `birth_date` and `year_unknown` are then derived and ignored from the request - a lunar birthday carries no birth year. Omitted on update, the stored lunar state stays; sent together with `lunar_month`/`lunar_day`/`lunar_leap` like the reminder fields.',
  },
  lunar_month: { type: 'integer', minimum: 1, maximum: 12, description: 'Lunar month (1-12), required when `is_lunar` is true.' },
  lunar_day: { type: 'integer', minimum: 1, maximum: 30, description: 'Lunar day (1-30), required when `is_lunar` is true. A day that does not exist in a given year\'s occurrence of the month falls back to that month\'s last day.' },
  lunar_leap: {
    oneOf: [
      { type: 'boolean' },
      { type: 'integer', enum: [0, 1] },
    ],
    description: 'The lunar month is its leap month (闰月). In a year without that leap month, the preceding regular month of the same number is used instead.',
  },
  notes: { type: ['string', 'null'], maxLength: MAX_TEXT },
  photo_data: { type: ['string', 'null'], description: 'A base64 image data URL (png, jpeg, webp, gif), or null to remove it.' },
  reminder_offset: {
    ...reminderValue,
    description: `Lead time before 12:00 on the birthday in the household time zone. Whole minutes from 0 to ${BIRTHDAY_REMINDER_MAX_MINUTES} as a number or digit string (\`"1440"\` = one day before), \`"custom"\` to use \`reminder_custom_amount\` and \`reminder_custom_unit\`, \`""\` for no reminder and no calendar event, or null for the day itself. On update, a value equal to the one already stored is accepted unchanged even if it lies outside these rules, so older records stay editable; the route checks the rules and answers 400.`,
  },
  reminder_custom_amount: {
    ...reminderValue,
    description: 'Amount for a custom lead time, a whole number 1-999 as a number or digit string. Empty or null means unset (counted as 1). The stored value is accepted unchanged on update.',
  },
  reminder_custom_unit: {
    type: ['string', 'null'],
    description: 'Unit for a custom lead time: `minutes`, `hours`, `days` or `weeks`. Empty or null means unset (counted as days). The stored value is accepted unchanged on update.',
  },
  contact_id: {
    anyOf: [
      { type: 'integer', minimum: 1 },
      { type: 'null' },
      { type: 'string', maxLength: 0 },
    ],
    description: 'Links the birthday to a contact of the household (Critique R22, D7), or null (or "") to unlink it. Linking needs read access to the `contacts` module as well (for API tokens `contacts:read`), otherwise 403. A contact can carry one `birthday` (a second one is refused with 409), while non-birthday kinds may share a contact. Birthdays of household members cannot be linked or change kind. Linking does not copy or follow the contact\'s date. Omitted on update, the link stays; the value already stored is accepted unchanged.',
  },
  person_ids: {
    anyOf: [
      { type: 'array', maxItems: 500, items: { type: 'integer', minimum: 1 } },
      { type: 'null' },
    ],
    description: 'Household member user IDs this birthday matters to (#2233). Filter, not visibility: every birthday stays visible to everyone, and an empty list means everyone. Also mirrored to the synced calendar event assignees (being named gives no right to change that event; saving it in the calendar passes its creator\'s reminder on to its assignees). Omitted on update, the stored selection stays; null or [] clears it. Already stored non-members stay valid.',
  },
};

const birthdayUpdateProperties = {
  ...birthdayInputProperties,
  // null leaves name and date as they are; "" leaves the date as well.
  name: { type: ['string', 'null'], minLength: 1, maxLength: MAX_TITLE },
  birth_date: { ...birthdayInputProperties.birth_date, type: ['string', 'null'], pattern: '^(\\d{4}-\\d{2}-\\d{2})?$' },
};

// `birth_date` is required unless `is_lunar` is true (#2759): a lunar birthday's
// date comes from `lunar_month`/`lunar_day` instead, and carries no birth year.
// Ajv's strict mode wants every name in a `required` backed by a `properties`
// declaration in that same sub-schema, so each branch repeats the ones it needs.
const lunarIsOn = { properties: { is_lunar: { enum: [true, 1] } }, required: ['is_lunar'] };
const lunarRequiresMonthDay = {
  if: lunarIsOn,
  then: {
    properties: { lunar_month: birthdayInputProperties.lunar_month, lunar_day: birthdayInputProperties.lunar_day },
    required: ['lunar_month', 'lunar_day'],
  },
};

export const birthdaysSchemas = {
  BirthdayCreateInput: {
    type: 'object',
    required: ['name'],
    anyOf: [
      { properties: { birth_date: birthdayInputProperties.birth_date }, required: ['birth_date'] },
      lunarIsOn,
    ],
    ...lunarRequiresMonthDay,
    properties: birthdayInputProperties,
  },
  BirthdayUpdateInput: {
    type: 'object',
    ...lunarRequiresMonthDay,
    properties: birthdayUpdateProperties,
  },
  BirthdayImportInput: {
    type: 'object',
    required: ['contact_ids'],
    properties: {
      contact_ids: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'integer' }, description: 'The contacts to import, at most 500 per request.' },
    },
  },
};
