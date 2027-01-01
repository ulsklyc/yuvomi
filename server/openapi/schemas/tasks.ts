/**
 * Module: OpenAPI component schemas - tasks (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { TIME_PATTERN } from '../../utils/datetime-pattern.js';
import { MAX_ATTACHMENTS, MAX_ORDER_ROWS, MAX_RAW_ENTRIES } from '../array-limits.js';
import {
  MAX_BULK_TASKS, MAX_ROTATION_POOL, ROTATION_MODES, TASK_MAX_POINTS, TASK_PRIORITIES, TASK_STATUSES,
} from '../../services/task-fields.js';
import {
  calendarOccurrenceMutationProperties, isoDay, utcStamp, taskPriority, taskVisibility, taskProperties, taskRequired,
  HAS_REMINDER_FIELD,
} from './helpers.ts';

const DOCUMENT_COUNT_FIELD = {
  type: ['integer', 'null'],
  minimum: 0,
  description: 'Linked documents the caller may see. Null without access to the Documents module: not told, which is not the same as 0.',
};

/**
 * A switch of a task as the handlers read it (#2810, group 11a): `true`/`false`
 * or `1`/`0` - the task form sends the numbers. Anything else (`null`,
 * `"false"`, `5`) answers 400; a stored task reads back with 0 or 1.
 * @param {string} description
 */
const taskFlag = (description: string) => ({
  anyOf: [{ type: 'boolean' }, { type: 'integer', enum: [0, 1] }],
  description: `${description} \`true\`/\`false\` or \`1\`/\`0\` (the app sends the numbers).`,
});

const taskInputProperties = {
  title: { type: 'string', minLength: 1, maxLength: 200 },
  description: { type: ['string', 'null'], maxLength: 5000, description: 'Stored without leading and trailing whitespace; an empty or whitespace-only value is stored as `null`.' },
  category: { type: 'string', description: 'Key of a category of the household, see `GET /tasks/meta/options`; anything else answers 400. An empty string counts as not given. Defaults to `misc` on create.' },
  priority: { type: 'string', enum: [...TASK_PRIORITIES, ''], description: 'An empty string counts as not given. Defaults to `none` on create.' },
  start_date: isoDay('`YYYY-MM-DD`; has to be a real calendar day. Null for none; an empty string answers 400.'),
  due_date: isoDay('`YYYY-MM-DD`; has to be a real calendar day. Null for none; an empty string answers 400.'),
  due_time: { type: ['string', 'null'], pattern: TIME_PATTERN, description: '`HH:MM` wall-clock time of the household. Null for none; an empty string answers 400.' },
  assigned_to: {
    description: 'One user id, a list with the primary assignee first, or null for nobody. New assignees have to be household members, and an id without an account is refused the same way (400).',
    ...calendarOccurrenceMutationProperties.assigned_to,
  },
  tags: {
    description: 'A list, or one string with the tags separated by commas. At most 32 tags of 64 characters; more is cut off without an error, and tags differing only in case collapse. Omitted on update, the tags stay; an empty list removes them.',
    oneOf: [
      { type: 'array', maxItems: MAX_RAW_ENTRIES, items: { type: 'string' } },
      { type: 'string' },
      { type: 'null' },
    ],
  },
  is_recurring: taskFlag('Whether the task repeats.'),
  recurrence_rule: {
    type: ['string', 'null'],
    maxLength: 300,
    description: 'RRULE without the `RRULE:` prefix: `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, optional `INTERVAL`, `BYDAY`, for MONTHLY also one ordinal `BYDAY` instead (`3SU`, `-1FR`; 1 to 4 or -1) and `BYMONTHDAY=-1`, which limits a `BYDAY` beside it, and either `UNTIL` or `COUNT`. A value equal to the stored rule is accepted unchecked on update.',
  },
  recurrence_from_completion: taskFlag('Whether the next occurrence counts from the day of completion.'),
  is_routine: taskFlag('Whether the task is a routine (#1713): it needs `is_recurring` and a `recurrence_rule` (400 otherwise), is never a subtask, is not sent to a CalDAV list, never counts down and never counts as overdue. A rule that comes round at least once a week moves a missed turn on to the next one; a longer one stays put until done and counts from that day. While it is a routine, the interval decides where the next turn counts from, and `recurrence_from_completion` and `countdown` are stored but not applied. The server fills a missing `due_date` with today, saves a passed one as the turn it stands on now (`start_date` moves with it, so read both from the answer) and ignores `sync_target`. Omitted on update, it stays; removing the repetition ends it.'),
  area_id: { type: ['integer', 'null'], minimum: 1, description: 'Id of a household routine area (`GET /tasks/routine-areas`), or null for none. Independent of `category`. An id no area has answers 400 `routine_area_unknown`. Omitted on update, it stays. Kept on a task that is not a routine, where nothing shows it.' },
  points: {
    type: ['number', 'null'],
    description: `Cut to a whole number from 0 to ${TASK_MAX_POINTS} rather than refused; null is 0. A text, a boolean or an empty string answers 400. Omitted on create, a top-level task takes the default of the household (\`default_points\`), a subtask 0.`,
  },
  visibility: { ...taskVisibility, description: 'Who sees the task. Any other value answers 400.' },
  countdown: taskFlag('Whether the task shows as a countdown.'),
  locked: taskFlag('Whether the definition is closed to everyone but the creator and administrators (#830).'),
  rotation_mode: { type: ['string', 'null'], enum: [...ROTATION_MODES, null], description: 'Requires a recurring task and a pool of at least 2 household members (400 otherwise). Null clears mode, pool and pointer. Omitted on update, the rotation stays.' },
  rotation_pool: { type: 'array', maxItems: MAX_ROTATION_POOL, items: { type: 'integer', minimum: 1 }, description: 'Member ids, the list order is the delivery order. On update it is merged with the stored pool: a deactivated member left out keeps its place.' },
  sync_target: {
    type: ['string', 'null'],
    description: '`caldav:<accountId>|<listUrl>` from `GET /tasks/sync-targets`, or null or empty for local only. Ignored on a subtask, and on update once the task is on the server.',
  },
};

/** A list of task ids in a bulk request: at least one, at most MAX_BULK_TASKS. @param {string} description */
const bulkTaskIds = (description: string) => ({
  type: 'array',
  minItems: 1,
  maxItems: MAX_BULK_TASKS,
  items: { type: 'integer', minimum: 1 },
  description,
});

/** Tags to add or remove in one go: a list, or one string with the tags separated by commas. */
const tagChange = {
  oneOf: [
    { type: 'array', maxItems: MAX_RAW_ENTRIES, items: { type: 'string' } },
    { type: 'string' },
    { type: 'null' },
  ],
};

// Only the two reads attach it (attachLastCompletion, routes/tasks/crud.ts).
const lastCompletionField = {
  type: ['object', 'null'],
  description: 'On a routine: the newest completion of its series the caller may see, or null. Absent on other tasks, and in the list on a turn that is done or archived.',
  properties: {
    completed_at: { type: 'string', format: 'date-time' },
    person_name: { type: ['string', 'null'] },
    source: { type: ['string', 'null'] },
  },
};

const syncedListProperties = {
  id: { type: 'integer', description: 'Value of the filter `synced_list` of `GET /tasks`.' },
  name: { type: 'string' },
  account_name: { type: ['string', 'null'], description: 'Name of the account, only where another list the caller sees has the same name.' },
};
// Only the two reads attach it (attachSyncedLists, services/task-synced-list.ts). Written
// out, not a `oneOf` with null: the generator of the iOS app drops that.
const syncedListField = {
  type: ['object', 'null'],
  description: 'The CalDAV reminder list a synced task comes from. Null on a task that comes from none, is not uploaded yet, or whose list was removed. Always sent; optional for clients of older servers (DECISIONS 18).',
  required: ['id', 'name', 'account_name'],
  properties: syncedListProperties,
};

export const tasksSchemas = {
  TaskSyncedList: {
    type: 'object',
    description: 'A CalDAV reminder list the caller sees at least one task from.',
    required: ['id', 'name', 'account_name'],
    properties: syncedListProperties,
  },
  TaskSyncedListsResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/TaskSyncedList' } } },
  },
  Task: {
    type: 'object',
    description: 'A task as `POST /tasks` returns it, and each entry of `subtasks` in the single-task answers.',
    required: taskRequired,
    properties: taskProperties,
  },
  TaskSubtaskSummary: {
    type: 'object',
    description: 'The short form of a subtask in the list.',
    required: ['id', 'title', 'status'],
    properties: {
      id: { type: 'integer' },
      title: { type: 'string' },
      status: taskProperties.status,
    },
  },
  TaskListItem: {
    type: 'object',
    description: 'A top-level task in `GET /tasks`. Subtasks the caller may not see count nowhere.',
    required: [...taskRequired, 'subtask_total', 'subtask_done', 'subtasks', 'document_count'],
    properties: {
      ...taskProperties,
      last_completion: lastCompletionField,
      synced_list: syncedListField,
      subtask_total: { type: 'integer', minimum: 0 },
      subtask_done: { type: 'integer', minimum: 0 },
      subtasks: { type: 'array', items: { $ref: '#/components/schemas/TaskSubtaskSummary' } },
      document_count: DOCUMENT_COUNT_FIELD,
      has_reminder: {
        ...HAS_REMINDER_FIELD,
        description: `${HAS_REMINDER_FIELD.description} False on a done or archived task: it is not meant to remind, and reopening it brings the value back.`,
      },
    },
  },
  TaskLinkedDocument: {
    type: 'object',
    description: 'A document linked to a task that the caller may see.',
    required: ['id', 'name', 'category', 'original_name', 'mime_type', 'file_size', 'storage_backend', 'linked_at'],
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      category: { type: 'string' },
      original_name: { type: 'string' },
      mime_type: { type: 'string' },
      file_size: { type: 'integer', minimum: 0 },
      storage_backend: { type: 'string' },
      linked_at: utcStamp('UTC instant with `Z`, to the second.'),
    },
  },
  TaskDetail: {
    type: 'object',
    description: 'A top-level task in `GET /tasks/{id}`, with full subtasks and its documents.',
    required: [...taskRequired, 'subtasks', 'document_count', 'documents'],
    properties: {
      ...taskProperties,
      last_completion: lastCompletionField,
      synced_list: syncedListField,
      subtasks: { type: 'array', items: { $ref: '#/components/schemas/Task' } },
      document_count: DOCUMENT_COUNT_FIELD,
      documents: {
        type: ['array', 'null'],
        items: { $ref: '#/components/schemas/TaskLinkedDocument' },
        description: 'Null without access to the Documents module: not told, which is not the same as an empty list.',
      },
    },
  },
  TaskUpdated: {
    type: 'object',
    description: 'A task after `PUT /tasks/{id}`. Documents are not part of this answer.',
    required: [...taskRequired, 'subtasks', 'next_due_date'],
    properties: {
      ...taskProperties,
      subtasks: { type: 'array', items: { $ref: '#/components/schemas/Task' } },
      next_due_date: isoDay('`YYYY-MM-DD` of the next occurrence the caller can see when this call moved a recurring task into `done`, null in every other case.'),
      reminders_removed_others: {
        type: 'integer',
        minimum: 0,
        description: 'How many visible (not dismissed) reminders of other members went with the due date when this call cleared it (the server removes every reminder of a task whose `due_date` becomes null). 0 in every other case. Always sent; optional for clients of older servers (DECISIONS 18).',
      },
      reminders_removed_own: {
        type: 'array',
        description: 'The caller\'s own (not dismissed) reminders that went with the due date when this call cleared it, oldest first; `sent` says whether it had already gone off. Always sent; optional for clients of older servers (DECISIONS 18). Pass them back to `PUT /reminders` (`remind_ats`, `already_sent`) to undo. Empty in every other case.',
        items: {
          type: 'object',
          required: ['remind_at', 'sent'],
          properties: {
            remind_at: { type: 'string', description: 'As stored: UTC; rows from up to v2.68.0 may carry an offset. `PUT /reminders` accepts either.' },
            sent: { type: 'boolean' },
          },
        },
      },
    },
  },
  TaskResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/Task' } },
  },
  TaskListResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/TaskListItem' } } },
  },
  TaskDetailResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/TaskDetail' } },
  },
  TaskUpdatedResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/TaskUpdated' } },
  },
  TaskStatusResponse: {
    type: 'object',
    required: ['data'],
    properties: {
      data: {
        type: 'object',
        required: ['id', 'status', 'archived_at'],
        properties: {
          id: { type: 'integer' },
          status: taskProperties.status,
          archived_at: taskProperties.archived_at,
          next_due_date: isoDay('`YYYY-MM-DD`. Left out after sending `archived`.'),
        },
      },
    },
  },
  TaskCheckResponse: {
    type: 'object',
    required: ['data'],
    properties: {
      data: {
        type: 'object',
        required: ['id', 'description'],
        properties: {
          id: { type: 'integer' },
          description: { type: 'string', description: 'The whole description after the change.' },
        },
      },
    },
  },
  TaskCategory: {
    type: 'object',
    description: 'A task category. A built-in one has `label_key` and no `name`; one the household created or renamed has `name` and no `label_key`.',
    required: ['key', 'name', 'label_key', 'sort_order'],
    properties: {
      key: { type: 'string' },
      name: { type: ['string', 'null'] },
      label_key: { type: ['string', 'null'], description: 'Translation key of a built-in category.' },
      sort_order: { type: 'integer' },
    },
  },
  TaskOptionsResponse: {
    type: 'object',
    description: 'The values of the task editor and its filters. Unlike the other task answers this one has no `data` wrapper.',
    required: ['users', 'priorities', 'statuses', 'categories', 'tags', 'default_points'],
    properties: {
      users: {
        type: 'array',
        description: 'Household members, in their order.',
        items: {
          type: 'object',
          required: ['id', 'display_name', 'avatar_color', 'sort_order'],
          properties: {
            id: { type: 'integer' },
            display_name: { type: 'string' },
            avatar_color: { type: 'string' },
            sort_order: { type: ['integer', 'null'], description: 'Position among the household members, null for an unplaced member.' },
          },
        },
      },
      priorities: { type: 'array', items: taskPriority },
      statuses: {
        type: 'array',
        description: 'What the `status` filter and input take. `archived` stands for the archive here; a task never reads back with it.',
        items: { type: 'string', enum: [...TASK_STATUSES] },
      },
      categories: { type: 'array', items: { $ref: '#/components/schemas/TaskCategory' } },
      tags: {
        type: 'array',
        description: 'Tags on tasks the caller can see, most used first.',
        items: {
          type: 'object',
          required: ['tag', 'count'],
          properties: {
            tag: { type: 'string' },
            count: { type: 'integer', minimum: 1 },
          },
        },
      },
      default_points: { type: 'integer', minimum: 0, maximum: TASK_MAX_POINTS, description: 'Points a new top-level task takes when the request names none. 0 means no default.' },
    },
  },
  TaskCreateInput: {
    type: 'object',
    required: ['title'],
    properties: {
      ...taskInputProperties,
      status: {
        type: ['string', 'null'],
        enum: [...TASK_STATUSES, null],
        description: 'Defaults to `open`. `archived` and null fall back to `open`, see the operation; an empty string answers 400.',
      },
      parent_task_id: { type: ['integer', 'null'], minimum: 1, description: 'Creates a subtask. Its parent must be a top-level task the caller can see.' },
    },
  },
  TaskUpdateInput: {
    type: 'object',
    description: 'Every field is optional: what is left out stays as stored.',
    properties: {
      ...taskInputProperties,
      status: {
        type: 'string',
        enum: [...TASK_STATUSES],
        description: '`archived` files the task away and leaves the status as it is. Null or an empty string answers 400.',
      },
    },
  },
  TaskStatusInput: {
    type: 'object',
    required: ['status'],
    properties: {
      status: { type: 'string', enum: [...TASK_STATUSES] },
      done_by_user_id: {
        type: ['integer', 'null'],
        minimum: 1,
        description: 'Who did the task, see the operation. Read only on the transition into `done`.',
      },
    },
  },
  TaskCheckInput: {
    type: 'object',
    required: ['line', 'checked'],
    properties: {
      line: { type: 'integer', minimum: 0, description: 'Line of the description, counted from 0.' },
      checked: { type: 'boolean' },
      expect: { type: ['string', 'null'], description: 'The line as the caller saw it, including `- [ ]`. A different line answers 409 with reason `stale`.' },
    },
  },
  // The bodies of the other task routes (#2810, group 11a). Fields the
  // schema does not name stay ignored, as before.
  TaskTagsApplyInput: {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: bulkTaskIds('The tasks to change. Ids the caller cannot see are skipped silently, locked ones are skipped and counted.'),
      add: tagChange,
      remove: tagChange,
    },
  },
  TaskArchiveManyInput: {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: bulkTaskIds('The tasks to archive. An id may repeat; it counts once.'),
    },
  },
  TaskTagRenameInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', description: 'The new tag, one tag even with a comma in it. Empty after trimming answers 400.' },
    },
  },
  TaskTemplateCreateInput: {
    type: 'object',
    required: ['task_id', 'name'],
    properties: {
      task_id: { type: 'integer', minimum: 1, description: 'A top-level task the caller can see.' },
      name: { type: 'string', description: 'Trimmed; empty or longer than 200 characters answers 400.' },
    },
  },
  TaskTemplateRenameInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', description: 'Trimmed; empty or longer than 200 characters answers 400.' },
    },
  },
  TaskTemplateUseInput: {
    type: 'object',
    properties: {
      visibility: { type: 'string', enum: ['all', 'assignees', 'private'], description: 'Of the new task; ignored for a private template.' },
      locked: { type: 'boolean' },
      sync_target: { type: ['string', 'null'], description: '`caldav:<accountId>|<listUrl>` from `GET /tasks/sync-targets`, checked as in `POST /tasks`; only the task takes it, not its sub-steps. Null, empty or omitted: local only.' },
    },
  },
  TaskCategoryNameInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', description: 'Trimmed; empty or longer than 100 characters answers 400, a name in use (ignoring case) 409 `category_exists`.' },
    },
  },
  TaskCategoryReorderInput: {
    type: 'object',
    required: ['order'],
    properties: {
      order: {
        type: 'array',
        maxItems: MAX_ORDER_ROWS,
        items: { type: 'string' },
        description: 'Category keys in the wanted order. An unknown key changes nothing; an empty list leaves the order as it is.',
      },
    },
  },
  TaskReorderInput: {
    type: 'object',
    required: ['order'],
    properties: {
      order: { ...bulkTaskIds('Task ids in the wanted order, each once.'), uniqueItems: true },
    },
  },
  TaskReorderResetInput: {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: { ...bulkTaskIds('The tasks whose rank is cleared, each once.'), uniqueItems: true },
    },
  },
  TaskArchiveInput: {
    type: 'object',
    description: 'Without a body, or without `archived`, the task is archived.',
    properties: {
      archived: { type: 'boolean', description: '`false` brings the task back, `true` (the default) archives it.' },
    },
  },
  TaskDocumentsInput: {
    type: 'object',
    // Required (#2810 group 11a c): the route always replaces the
    // visible links, and a body without the field emptied them silently.
    required: ['document_ids'],
    properties: {
      document_ids: {
        type: 'array',
        maxItems: MAX_ATTACHMENTS,
        items: { type: 'integer', minimum: 1 },
        description: 'The documents to link, replacing the visible links. Required; an empty list removes them. Ids the caller cannot see are left out.',
      },
    },
  },
  TaskCommentInput: {
    type: 'object',
    required: ['comment'],
    properties: {
      comment: { type: 'string', description: 'Trimmed; empty or longer than 5000 characters answers 400. `@Name` mentions notify the members named.' },
    },
  },
  TaskPointsRebaseInput: {
    type: 'object',
    required: ['from', 'to'],
    properties: {
      from: { type: 'integer', minimum: 1, maximum: TASK_MAX_POINTS, description: 'The previous default. 0 would take every task without points.' },
      to: { type: 'integer', minimum: 0, maximum: TASK_MAX_POINTS, description: 'The new default.' },
    },
  },
  RoutineArea: {
    type: 'object',
    properties: {
      id: { type: 'integer', minimum: 1 },
      name: { type: 'string' },
      sort_order: { type: 'integer' },
      created_at: { type: 'string' },
    },
  },
  RoutineAreaNameInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', description: 'Trimmed, runs of spaces become one; empty or longer than 100 characters answers 400, a name in use (ignoring case) 409 `routine_area_exists`.' },
    },
  },
  RoutineAreaReorderInput: {
    type: 'object',
    required: ['order'],
    properties: {
      order: {
        type: 'array',
        maxItems: MAX_ORDER_ROWS,
        items: { type: 'integer', minimum: 1 },
        description: 'Routine area ids in the wanted order. Unknown ids change nothing; an empty list leaves the order as it is.',
      },
    },
  },
  RoutineAreaResponse: {
    type: 'object',
    required: ['data'],
    properties: {
      data: { $ref: '#/components/schemas/RoutineArea' },
    },
  },
  RoutineAreaListResponse: {
    type: 'object',
    required: ['data'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/RoutineArea' } },
    },
  },
};
