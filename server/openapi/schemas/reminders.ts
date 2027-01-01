/**
 * Module: OpenAPI component schemas - reminders (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { DATETIME_PATTERN } from '../../utils/datetime-pattern.js';
import { ORIGIN_MODULE } from '../../services/reminder-origins.js';
import { MAX_REMINDER_INSTANTS } from '../array-limits.js';

const reminderTime = {
  type: 'string',
  pattern: DATETIME_PATTERN,
  description: '`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, optional `:SS` and fraction, optional `Z` or offset (`+02:00`, `+0200`). Without `Z` or offset it is UTC.',
};

const reminderProperties = {
  id: { type: 'integer' },
  entity_type: { type: 'string', description: 'The origin of the reminder, for example `task` or `event`.' },
  entity_id: { type: 'integer' },
  entity_title: {
    type: ['string', 'null'],
    description: 'Title of the entity, as far as the origin has one.',
  },
  remind_at: {
    type: 'string',
    description: 'As stored, and the form depends on who wrote the row: UTC without a zone suffix for a reminder set through this API, on rows from up to v2.68.0 possibly with an offset, and on derived types also `YYYY-MM-DDTHH:MM` or a UTC value with `Z` and possibly milliseconds. Parse it leniently; `GET /reminders/upcoming` has `fires_at` for scheduling.',
  },
  dismissed: { type: 'integer', enum: [0] },
  pushed_at: { type: ['string', 'null'] },
  assigned_from: {
    type: ['integer', 'null'],
    description: 'Set on a reminder inherited from the person who created the entity.',
  },
  from_default: {
    type: 'integer',
    enum: [0, 1],
    description: '1 on a task reminder kept by the default setting (`tasks_reminder_offset`): it follows the due date and goes with the setting. 0 once set by hand.',
  },
  created_by: { type: 'integer' },
  created_at: { type: 'string', format: 'date-time' },
  cycle_anchor_kind: {
    type: ['string', 'null'],
    description: 'On `cycle_period`: whether this is the caller\'s own cycle or one passed on to a partner.',
  },
  cycle_owner_name: { type: 'string', description: 'Only on a `partner_period` row.' },
  prevention_subject_name: { type: 'string', description: 'Only on an inherited `health_prevention_due` row.' },
  note: { type: ['string', 'null'], description: 'Only set on `meal` reminders: the short note shown with it.' },
  move_notice: { $ref: '#/components/schemas/ReminderMoveNotice', description: 'Only on `shopping_move_returned`.' },
  target_url: { type: 'string', description: 'On `shopping_move_returned` (while the list still exists) and on `meal` (`/meals?open=<id>&date=<day of the meal>`).' },
};

export const remindersSchemas = {
  ReminderCreateInput: {
    type: 'object',
    required: ['entity_type', 'entity_id', 'remind_at'],
    properties: {
      entity_type: {
        type: 'string',
        enum: Object.keys(ORIGIN_MODULE),
        description: 'The origin of the entity. Only `task`, `event`, `subscription`, `inventory_item`, `inventory_tracked_date` and `meal` can be set by hand; the others are rebuilt by their module and answer 400 with a sentence that says so.',
      },
      entity_id: {
        // Digit text too: service workers of older app versions send the id as text.
        anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^[0-9]+$' }],
        description: 'The id of the entity, a positive whole number, as a number or as digit text.',
      },
      remind_at: reminderTime,
      note: {
        type: ['string', 'null'],
        maxLength: 200,
        description: 'Optional short note on a `meal` reminder (for example "thaw the beef"); ignored for every other type. Trimmed; empty or `null` means none.',
      },
    },
  },
  ReminderSetInput: {
    type: 'object',
    required: ['remind_ats'],
    properties: {
      remind_ats: {
        type: 'array',
        maxItems: MAX_REMINDER_INSTANTS,
        items: reminderTime,
        description: 'The complete new set; an empty list removes every reminder of the entity. At most 5 different instants after conversion to UTC, repeated entries count once.',
      },
      already_sent: {
        type: 'array',
        maxItems: MAX_REMINDER_INSTANTS,
        items: reminderTime,
        description: 'Optional. Instants from `remind_ats` that had already gone off: the rows written for them are marked as delivered, so a restored past reminder does not notify a second time. Instants that are not in `remind_ats` are ignored; it only ever silences the caller\'s own rows.',
      },
    },
  },
  ReminderMoveNotice: {
    type: 'object',
    description: 'A move of a shopping item that was taken back. The names are a snapshot of the moment.',
    properties: {
      item_name: { type: 'string' },
      back_list_id: { type: ['integer', 'null'], description: 'Null once the list is gone.' },
      back_list_name: { type: 'string' },
      target_list_name: { type: 'string' },
      reason: { type: 'string', enum: ['refused', 'waited'] },
    },
    required: ['item_name', 'back_list_id', 'back_list_name', 'target_list_name', 'reason'],
  },
  PendingReminder: {
    type: 'object',
    properties: reminderProperties,
    required: ['id', 'entity_type', 'entity_id', 'remind_at', 'created_by'],
  },
  PendingReminderList: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/PendingReminder' } },
    },
    required: ['data'],
  },
  ReminderDismissResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: { id: { type: 'integer' } },
        required: ['id'],
      },
    },
    required: ['data'],
  },
  UpcomingReminder: {
    type: 'object',
    properties: {
      ...reminderProperties,
      fires_at: {
        type: 'string',
        format: 'date-time',
        description: 'The moment the reminder fires, in UTC with `Z`, whole seconds.',
      },
    },
    required: ['id', 'entity_type', 'entity_id', 'remind_at', 'fires_at', 'created_by'],
  },
  UpcomingReminderList: {
    type: 'object',
    properties: {
      data: { type: 'array', maxItems: 200, items: { $ref: '#/components/schemas/UpcomingReminder' } },
    },
    required: ['data'],
  },
};
