/**
 * Module: the MCP tools for everyday changes (#4173)
 * Purpose: `update_task`, `complete_task`, `check_shopping_item`,
 *          `update_event`, `list_meals`, `plan_meal` and `search`. Each goes
 *          through its own REST route over the authenticated loopback of
 *          tools.js, so guards, sync and the derived rows of the meal plan
 *          stay in the route.
 *
 * Three rules hold for every tool here:
 *   - An id is checked before a path is built from it.
 *   - A change says what it changes: a field left out stays, `null` clears it
 *     (`changedFields`), and what cannot be cleared is refused by name.
 *   - An answer is picked from a fixed list, never the route's answer. Task and
 *     event descriptions, notes, search excerpts and attachments stay out.
 *
 * Dependencies: what tools.js hands in (`ToolDeps`); importing it from here
 * would be a cycle. Erasable TS syntax only.
 */

import * as v from '../api/formats.ts';
import type { Database } from '../authorize/index.ts';
import { visibleWhere } from '../authorize/index.ts';
import { isAiScopeModule } from '../scopes.js';
import { isOccurrenceKey, occurrenceClock } from '../services/calendar-events.js';
import {
  baseOccurrenceFor, CalendarOccurrenceError, linkedOccurrenceChild, resolveOccurrence,
} from '../services/calendar-occurrence-overrides.js';
import { comparableEventTime } from '../services/event-interval.ts';
import { ownEventReminderMarks } from '../services/reminder-flags.js';
import { TASK_PRIORITIES } from '../services/task-fields.js';
import { VALID_MEAL_TYPES } from '../settings/values.ts';
import { householdTimeZone, hasExplicitZone, shiftDateKey } from '../utils/timezone.js';

type Args = Record<string, any>;
type Row = Record<string, any>;
type ToolContext = { db: Database, actor: { userId: number | null }, requestHeaders?: object };
type Hints = { readOnlyHint: boolean, destructiveHint: boolean, idempotentHint: boolean, openWorldHint: boolean };

/** What tools.js shares with this file: its loopback, its error class and its helpers. */
export type ToolDeps = {
  internalApiRequest: (ctx: ToolContext, method: string, path: string, options?: object) => Promise<any>,
  ToolError: new (message: string) => Error,
  pickFields: (row: any, fields: readonly string[]) => Row,
  passedFields: (fields: Args) => Args,
  asText: (value: any) => any,
  idempotencyHeader: (args: Args) => object | undefined,
  IDEMPOTENCY_KEY_SCHEMA: object,
  READS: Hints,
  ADDS: Hints,
  TASK_FIELDS: readonly string[],
  ITEM_FIELDS: readonly string[],
  EVENT_FIELDS: readonly string[],
  /** May `search` show hits of this module to this caller? Narrows a connected AI app only (#4197). */
  mayFind: (actor: any, module: string) => boolean,
};

/** One entry of the registry in tools.js. */
type EverydayTool = {
  name: string,
  title: string,
  annotations: Hints,
  description: string,
  scope: { module: string, access: 'read' | 'write' },
  inputSchema: { type: string, properties: Record<string, any>, required?: string[] },
  // `any`: callTool() of tools.js types its context more loosely than the handlers need it.
  handler: (ctx: any, args: Args) => Promise<any>,
};

const COMPLETED_TASK_FIELDS = ['id', 'status', 'next_due_date'] as const;
const MEAL_FIELDS = ['id', 'date', 'meal_type', 'title', 'start_time', 'duration_minutes', 'cook_name', 'recipe_id'] as const;

/**
 * THE RESULT TYPES `search` ANSWERS WITH: the module each belongs to, and the
 * fields of one hit. A type whose module a connected AI app cannot be given
 * (`isAiScopeModule`) is not in the answer at all, not even as an empty list.
 * `excerpt` is on no list: it is a piece of the description or of the notes.
 */
export const SEARCH_BUCKETS: Readonly<Record<string, { module: string, fields: readonly string[] }>> = Object.freeze({
  tasks: { module: 'tasks', fields: ['id', 'title', 'status', 'priority', 'due_date', 'archived_at'] },
  events: { module: 'calendar', fields: ['id', 'title', 'start_datetime', 'all_day'] },
  items: { module: 'shopping', fields: ['id', 'title', 'list_id'] },
  recipes: { module: 'meals', fields: ['id', 'title'] },
  birthdays: { module: 'calendar', fields: ['id', 'title', 'birth_date', 'year_unknown', 'kind'] },
});

/**
 * What `null` turns into, per field a change tool can clear. A field of the tool
 * that is not named here cannot be cleared.
 */
const TASK_CLEARED: Args = { description: null, due_date: null, due_time: null, tags: [], priority: 'none' };
const EVENT_CLEARED: Args = { end_datetime: null, location: null, description: null };

/**
 * The event as this member sees it, or undefined. The same two rules as the
 * route (`loadVisibleEvent`): an event somebody may not see is not known here
 * either, and the route answers for it.
 */
function visibleEvent(db: Database, id: number, userId: number | null): Row | undefined {
  return db.prepare(`
    SELECT e.id, e.start_datetime, e.end_datetime, e.all_day, e.tzid,
           e.recurrence_rule, e.recurrence_parent_id, e.recurrence_id
    FROM calendar_events e
    WHERE e.id = @id
      AND ${visibleWhere('ics_subscriptions', 'e', '@me')}
      AND ${visibleWhere('events', 'e', '@me')}
  `).get({ id, me: userId }) as Row | undefined;
}

/** The id of the series an event row belongs to: its own for a series, the parent's for a moved occurrence. */
function seriesIdOf(row: Row | undefined): number | null {
  if (!row) return null;
  if (row.recurrence_parent_id != null) return Number(row.recurrence_parent_id);
  return row.recurrence_rule ? Number(row.id) : null;
}

/**
 * The caller's reminders of one record, as text to compare. The routes move
 * `remind_at` along with a task or an event (#4184), but a reminder of a series
 * stays where it is when only its occurrence moves, and so does a stray one of
 * a task that gets its first due date. So it is measured, not assumed. Empty means there is none. Dismissed ones count as gone, as in the app.
 */
function ownReminders(db: Database, type: 'task' | 'event', id: number, userId: number | null): string {
  const rows = db.prepare(`
    SELECT id, remind_at FROM reminders
    WHERE entity_type = ? AND entity_id = ? AND created_by = ? AND dismissed = 0
    ORDER BY id
  `).all(type, id, userId) as Row[];
  return rows.map((row) => `${row.id} ${row.remind_at}`).join();
}

/** Said only when it is true: the time changed, and the reminder of the caller still fires at the old one. */
const remindersNote = (moved: boolean, before: string, now: string): Row => (
  moved && before !== '' && before === now ? { reminders_unchanged: true } : {});

const taskDue = (row: Row | undefined): string => `${row?.due_date ?? ''} ${row?.due_time ?? ''}`;

// Overwrites what was there, so a client should ask. The same call twice ends
// in the same state. The change may sync to a connected account.
const CHANGES: Hints = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };
// Ticking off loses nothing. Twice is once, also for a repeating task: the
// route creates the next one only on the step into `done`.
const TICKS: Hints = { ...CHANGES, destructiveHint: false };

type InputChecks = ReturnType<typeof inputChecks>;

/** The two checks every tool here starts with. */
function inputChecks(ToolError: ToolDeps['ToolError']) {
  /** A positive integer, also as digits: some clients send every argument as text (#599). */
  function requiredId(args: Args, name: string): number {
    const raw = args[name];
    const id = typeof raw === 'string' && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : raw;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
      throw new ToolError(`${name} must be a positive integer.`);
    }
    return id;
  }

  /**
   * The request body of a change: what the caller passed, `null` as the cleared
   * value. Unlike `passedFields`, which drops `null` for the creating tools.
   * `''` is refused, because it could mean either.
   */
  function changedFields(fields: Args, cleared: Args): Args {
    const body: Args = {};
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (value === null && !Object.hasOwn(cleared, key)) {
        throw new ToolError(`${key} cannot be cleared. Leave it out to keep it as it is.`);
      }
      if (typeof value === 'string' && value.trim() === '') {
        throw new ToolError(Object.hasOwn(cleared, key)
          ? `${key} is empty. Send null to clear it, or leave it out to keep it as it is.`
          : `${key} must not be empty. Leave it out to keep it as it is.`);
      }
      body[key] = value === null ? cleared[key] : value;
    }
    if (Object.keys(body).length === 0) {
      throw new ToolError(`Nothing to change. Pass at least one of: ${Object.keys(fields).join(', ')}.`);
    }
    return body;
  }

  return { requiredId, changedFields };
}

function taskAndShoppingTools(deps: ToolDeps, { requiredId, changedFields }: InputChecks): EverydayTool[] {
  const { internalApiRequest, ToolError, pickFields, asText, TASK_FIELDS, ITEM_FIELDS } = deps;

  async function updateTask(ctx: ToolContext, args: Args) {
    const id = requiredId(args, 'task_id');
    const payload = changedFields({
      title: asText(args.title),
      description: asText(args.description),
      category: args.category,
      priority: args.priority,
      due_date: args.due_date,
      due_time: args.due_time,
      tags: args.tags,
    }, TASK_CLEARED);
    const { db, actor: { userId } } = ctx;
    const dueBefore = taskDue(db.prepare('SELECT due_date, due_time FROM tasks WHERE id = ?').get(id) as Row | undefined);
    const remindersBefore = ownReminders(db, 'task', id, userId);
    const data = await internalApiRequest(ctx, 'PUT', `/api/v1/tasks/${id}`, { payload });
    return {
      ...pickFields(data?.data, TASK_FIELDS),
      ...remindersNote(taskDue(data?.data) !== dueBefore, remindersBefore, ownReminders(db, 'task', id, userId)),
    };
  }

  async function completeTask(ctx: ToolContext, args: Args) {
    const id = requiredId(args, 'task_id');
    const data = await internalApiRequest(ctx, 'PATCH', `/api/v1/tasks/${id}/status`, { payload: { status: 'done' } });
    return pickFields(data?.data, COMPLETED_TASK_FIELDS);
  }

  async function checkShoppingItem(ctx: ToolContext, args: Args) {
    const id = requiredId(args, 'item_id');
    const checked = args.checked ?? true;
    // The route reads truthiness, so the text "false" would tick the item off.
    if (typeof checked !== 'boolean') throw new ToolError('checked must be true or false.');
    const data = await internalApiRequest(ctx, 'PATCH', `/api/v1/shopping/items/${id}`, { payload: { is_checked: checked } });
    return pickFields(data?.data, ITEM_FIELDS);
  }

  return [
    {
      name: 'update_task',
      title: 'Update task',
      annotations: CHANGES,
      description: 'Change fields of an existing task. A field left out stays as it is, null clears it. Clearing the due date also removes the reminders of the task, those of other members included. Moving the due date or time moves the reminders of the task by the same distance. If reminders_unchanged true is in the answer, the reminder of the user still fires at the old time, so tell them. Use complete_task to tick it off.',
      scope: { module: 'tasks', access: 'write' },
      inputSchema: {
        type: 'object',
        properties: {
          task_id:     { type: 'integer', description: 'Id of the task, as returned by list_tasks (required).' },
          title:       { type: 'string', description: 'New title. Cannot be cleared.' },
          description: { type: ['string', 'null'], description: 'New description, replaces the whole text. null clears it. The description is not part of any answer, so do not replace one you have not been given.' },
          category:    { type: 'string', description: 'New category key, one of the household\'s own task categories. Cannot be cleared.' },
          priority:    { type: ['string', 'null'], enum: [...TASK_PRIORITIES, null], description: 'New priority. null means none.' },
          due_date:    { type: ['string', 'null'], description: 'New due date, format YYYY-MM-DD. null clears it.' },
          due_time:    { type: ['string', 'null'], description: 'New due time, format HH:MM. null clears it.' },
          tags:        { type: ['array', 'null'], items: { type: 'string' }, description: 'The complete new list of tags, it replaces the old one. null removes all tags.' },
        },
        required: ['task_id'],
      },
      handler: updateTask,
    },
    {
      name: 'complete_task',
      title: 'Complete task',
      annotations: TICKS,
      description: 'Tick a task off as done. For a repeating task this creates the next one; next_due_date says when it is due. next_due_date null does not mean that there is no next task: a repeated call answers it too, although the next task exists.',
      scope: { module: 'tasks', access: 'write' },
      inputSchema: {
        type: 'object',
        properties: {
          task_id: { type: 'integer', description: 'Id of the task, as returned by list_tasks (required).' },
        },
        required: ['task_id'],
      },
      handler: completeTask,
    },
    {
      name: 'check_shopping_item',
      title: 'Check shopping item',
      annotations: TICKS,
      description: 'Tick an item off on its shopping list, or put it back.',
      scope: { module: 'shopping', access: 'write' },
      inputSchema: {
        type: 'object',
        properties: {
          item_id: { type: 'integer', description: 'Id of the item, as returned by list_shopping_items (required).' },
          checked: { type: 'boolean', description: 'true (default) ticks the item off, false puts it back.' },
        },
        required: ['item_id'],
      },
      handler: checkShoppingItem,
    },
  ];
}

/**
 * A SERIES KEEPS ITS DAYS HERE. For the whole series the route takes start and
 * end as those of the FIRST occurrence. A model has the date of a later one at
 * hand, and sending that would silently cut off everything before it. So only
 * the time of day may change. An unreadable value is left to the route.
 */
function assertSeriesDaysKept(ToolError: ToolDeps['ToolError'], db: Database, series: Row, body: Args) {
  const zone = householdTimeZone(db);
  const allDay = body.all_day ?? Boolean(series.all_day);
  // Of the row as it is, not as it will be: an all-day row is shown on the day it is written with.
  const storedDay = (value: string): string => comparableEventTime(value, Boolean(series.all_day), zone)!.slice(0, 10);
  const sentDay = (field: string): string | null => (body[field] == null ? null
    : v.datetime(body[field], field, true, { to: 'wall', zone, allDay }).value?.slice(0, 10) ?? null);

  const firstDay = storedDay(String(series.start_datetime));
  const start = sentDay('start_datetime');
  if (start && start !== firstDay) {
    throw new ToolError(`For the whole series start_datetime is the start of its first occurrence, on ${firstDay}. Only the time of day can change here: send ${firstDay} with the new time, or change one occurrence.`);
  }
  // One day more, so that an event can be made to end after midnight.
  const nextDay = shiftDateKey(firstDay, 1);
  const storedEnd = series.end_datetime ? storedDay(String(series.end_datetime)) : firstDay;
  const lastDay = storedEnd > nextDay ? storedEnd : nextDay;
  const end = sentDay('end_datetime');
  if (end && (end < firstDay || end > lastDay)) {
    throw new ToolError(`For the whole series end_datetime is the end of its first occurrence, which starts on ${firstDay}. Send a day from ${firstDay} to ${lastDay}, or change one occurrence.`);
  }
}

/** Does this change write the start of the event, by the caller or by `withUntouchedTimes`? */
const writesTimes = (body: Args, now: Row): boolean => Boolean(body.start_datetime || body.end_datetime)
  || (body.all_day !== undefined && body.all_day !== Boolean(now.all_day));

/**
 * A SERIES WHOSE STORED DAY IS NOT THE DAY THE HOUSEHOLD SEES. Stored Friday
 * 00:30Z, seen Thursday 19:30 in New York: its rule counts from Friday. Written
 * as Thursday's wall time, "every Friday" really is on Friday, and what hangs on
 * an occurrence lands on its neighbour. Only a plain daily or weekly rule with
 * nothing hanging on it can take the step.
 */
function assertRuleKeepsItsDays(ToolError: ToolDeps['ToolError'], db: Database, series: Row, body: Args) {
  const zone = householdTimeZone(db);
  const allDay = body.all_day ?? Boolean(series.all_day);
  if (!writesTimes(body, series) || !hasExplicitZone(series.start_datetime)) return;
  // A timed series with a zone of its own is still counted in that zone afterwards.
  if (series.tzid && !series.all_day && !allDay) return;
  const seen = comparableEventTime(series.start_datetime, Boolean(series.all_day), zone)!.slice(0, 10);
  // `zone as any`, here and below: the JS default `null` narrows the parameter to null.
  if (occurrenceClock(series, zone as any).seriesStart === seen) return;
  const plain = /^(RRULE:)?FREQ=(DAILY|WEEKLY)(;(INTERVAL|COUNT)=\d+)*$/i.test(String(series.recurrence_rule).trim());
  const changedOccurrence = db.prepare(`
    SELECT 1 FROM calendar_event_exceptions WHERE event_id = @id
    UNION ALL SELECT 1 FROM calendar_events WHERE recurrence_parent_id = @id LIMIT 1
  `).get({ id: series.id });
  if (plain && !changedOccurrence) return;
  throw new ToolError('Nothing was changed: the times of this whole series cannot be changed here, its occurrences would move to another day. Tell the user. Title, location and description, and a single occurrence, can still be changed.');
}

/** One occurrence as it is now, moved or not. Undefined where the route refuses the key; it says why. */
function occurrenceNow(db: Database, master: Row, recurrenceId: string): Row | undefined {
  const zone = householdTimeZone(db);
  try {
    const child = linkedOccurrenceChild(db, master, recurrenceId, zone);
    return child ? resolveOccurrence(db, child) : baseOccurrenceFor(master, recurrenceId, zone as any, { ambiguous: 'reject' });
  } catch (err) {
    if (err instanceof CalendarOccurrenceError) return undefined;
    throw err;
  }
}

/**
 * START AND END GO TOGETHER WHERE THE STORED ONE CARRIES A ZONE. The routes
 * store what is sent as household wall time without a zone and leave the other
 * as it is. For a synced event or an old series that is an instant (`Z`), and a
 * series with one of each is read by two clocks: the length then depends on the
 * zone of the server. So the untouched one is sent along, as the household sees
 * it. The same for a change of `all_day`, which otherwise keeps the UTC day.
 */
function withUntouchedTimes(body: Args, now: Row, zone: string): Args {
  if (!writesTimes(body, now)) return body;
  const times: Args = {};
  for (const field of ['start_datetime', 'end_datetime']) {
    if (body[field] !== undefined || !hasExplicitZone(now[field])) continue;
    const seen = comparableEventTime(now[field], Boolean(now.all_day), zone);
    times[field] = body.all_day ? seen?.slice(0, 10) : seen;
  }
  return { ...body, ...times };
}

type EventTarget = {
  path: string,
  /** The marker of a series for the answer. */
  series: Row,
  /** The event, series or occurrence before the change; missing where the route will refuse. */
  now?: Row,
  /** The row its reminders hang on; missing where the caller has none for it. */
  reminderOwner?: number,
};

/** Which route an event change goes to, decided from the stored row and never from what the caller believes. */
function eventTarget(ToolError: ToolDeps['ToolError'], ctx: ToolContext, args: Args, id: number, body: Args): EventTarget {
  const row = visibleEvent(ctx.db, id, ctx.actor.userId);
  const applyTo = args.apply_to ?? null;
  if (applyTo !== null && applyTo !== 'occurrence' && applyTo !== 'series') {
    throw new ToolError('apply_to must be "occurrence" or "series".');
  }
  const recurrenceId = args.recurrence_id ?? null;
  if (recurrenceId !== null && !isOccurrenceKey(recurrenceId)) {
    throw new ToolError('recurrence_id must be the value list_upcoming_events returns for the occurrence.');
  }
  // Not there or not to be seen: the route says so, in its own words.
  if (!row) return { path: `/api/v1/calendar/${id}`, series: {} };

  const seriesId = seriesIdOf(row);
  if (seriesId === null) {
    if (applyTo !== null || recurrenceId !== null) {
      throw new ToolError('This event is not part of a series. Leave out apply_to and recurrence_id.');
    }
    return { path: `/api/v1/calendar/${id}`, series: {}, now: row, reminderOwner: id };
  }
  if (applyTo === null) {
    throw new ToolError('This event belongs to a series, nothing was changed. Ask which one is meant, then pass apply_to: "occurrence" with the recurrence_id of that occurrence (from list_upcoming_events), or "series" for all of them.');
  }
  const master = visibleEvent(ctx.db, seriesId, ctx.actor.userId);
  if (applyTo === 'series') {
    if (recurrenceId !== null) {
      throw new ToolError('recurrence_id names one occurrence, apply_to "series" means all of them. Pass only one of the two.');
    }
    if (master) {
      assertSeriesDaysKept(ToolError, ctx.db, master, body);
      assertRuleKeepsItsDays(ToolError, ctx.db, master, body);
    }
    return {
      path: `/api/v1/calendar/${seriesId}`, series: { is_recurring: true, series_id: seriesId }, now: master, reminderOwner: seriesId,
    };
  }
  // A moved occurrence is a row of its own and knows which one it is.
  const own = row.recurrence_parent_id != null ? row.recurrence_id : null;
  if (own !== null && recurrenceId !== null && recurrenceId !== own) {
    throw new ToolError(`Event ${id} is the occurrence ${own} of its series, not ${recurrenceId}.`);
  }
  const occurrence = recurrenceId ?? own;
  if (occurrence === null) {
    throw new ToolError('recurrence_id is required for one occurrence. list_upcoming_events returns it.');
  }
  const now = master && occurrenceNow(ctx.db, master, occurrence);
  // A reminder of the series belongs to one of its occurrences only, as a rule the first.
  const reminderOwner = Number(now?.reminder_owner_id ?? seriesId);
  const reminded = ownEventReminderMarks(ctx.db, [reminderOwner], ctx.actor.userId).has(reminderOwner, occurrence);
  return {
    path: `/api/v1/calendar/${seriesId}/occurrences/${encodeURIComponent(occurrence)}`,
    series: { is_recurring: true, series_id: seriesId, recurrence_id: occurrence },
    now,
    reminderOwner: reminded ? reminderOwner : undefined,
  };
}

function eventTools(deps: ToolDeps, { requiredId, changedFields }: InputChecks): EverydayTool[] {
  const { internalApiRequest, ToolError, pickFields, asText, EVENT_FIELDS } = deps;

  async function updateEvent(ctx: ToolContext, args: Args) {
    const id = requiredId(args, 'event_id');
    const payload = changedFields({
      title: asText(args.title),
      start_datetime: args.start_datetime,
      end_datetime: args.end_datetime,
      all_day: args.all_day,
      location: asText(args.location),
      description: asText(args.description),
    }, EVENT_CLEARED);
    // As in create_event: the text "false" must not make an appointment last all day.
    if (payload.all_day !== undefined && typeof payload.all_day !== 'boolean') {
      throw new ToolError('all_day must be true or false.');
    }
    const { path, series, now, reminderOwner } = eventTarget(ToolError, ctx, args, id, payload);
    const { db, actor: { userId } } = ctx;
    const zone = householdTimeZone(db);
    const reminders = () => (reminderOwner === undefined ? '' : ownReminders(db, 'event', reminderOwner, userId));
    const remindersBefore = reminders();
    const data = await internalApiRequest(ctx, 'PUT', path, { payload: now ? withUntouchedTimes(payload, now, zone) : payload });
    const start = (event: Row | undefined) => comparableEventTime(event?.start_datetime, Boolean(event?.all_day), zone);
    return {
      ...pickFields(data?.data, EVENT_FIELDS),
      ...series,
      ...remindersNote(start(now) !== start(data?.data), remindersBefore, reminders()),
    };
  }

  return [
    {
      name: 'update_event',
      title: 'Update calendar event',
      annotations: CHANGES,
      description: 'Change fields of an existing calendar event. A field left out stays as it is, null clears it. To move an event, send start and end together: the end does not follow the start. An event of a series (is_recurring in list_upcoming_events) needs apply_to; if it is not clear whether one occurrence or the whole series is meant, ask first. A synced series may refuse the change of a single occurrence: then tell the user, and never fall back to "series". An event of a subscribed calendar no longer receives updates from its feed once it is changed here. Moving an event or a whole series moves its reminders by the same distance. A reminder of the series stays behind when only one occurrence is moved: reminders_unchanged true in the answer means that the reminder of the user still fires at the old time, so tell them.',
      scope: { module: 'calendar', access: 'write' },
      inputSchema: {
        type: 'object',
        properties: {
          event_id:       { type: 'integer', description: 'Id of the event, as returned by list_upcoming_events (required).' },
          apply_to:       { type: 'string', enum: ['occurrence', 'series'], description: 'Required for an event of a series, not allowed for any other: "occurrence" changes only the one named by recurrence_id, "series" changes all of them.' },
          recurrence_id:  { type: 'string', description: 'Which occurrence of the series, exactly as list_upcoming_events returned it. Goes with apply_to "occurrence".' },
          title:          { type: 'string', description: 'New title. Cannot be cleared.' },
          start_datetime: { type: 'string', description: 'New start, format YYYY-MM-DD or YYYY-MM-DDTHH:MM in household wall-clock time. Cannot be cleared. With apply_to "series" this is the start of the first occurrence, and only its time of day can change.' },
          end_datetime:   { type: ['string', 'null'], description: 'New end, same format as start. null clears it.' },
          all_day:        { type: 'boolean', description: 'Whether the event lasts all day.' },
          location:       { type: ['string', 'null'], description: 'New location. null clears it.' },
          description:    { type: ['string', 'null'], description: 'New description, replaces the whole text. null clears it. The description is not part of any answer, so do not replace one you have not been given.' },
        },
        required: ['event_id'],
      },
      handler: updateEvent,
    },
  ];
}

function mealTools(deps: ToolDeps): EverydayTool[] {
  const {
    internalApiRequest, ToolError, pickFields, passedFields, asText, idempotencyHeader,
    IDEMPOTENCY_KEY_SCHEMA, READS, ADDS,
  } = deps;

  async function listMeals(ctx: ToolContext, args: Args) {
    const data = await internalApiRequest(ctx, 'GET', '/api/v1/meals', { query: passedFields({ week: args.week }) });
    const meals: any[] = Array.isArray(data?.data) ? data.data : [];
    return {
      week_start: data?.weekStart ?? null,
      week_end: data?.weekEnd ?? null,
      meals: meals.map((meal) => pickFields(meal, MEAL_FIELDS)),
    };
  }

  async function planMeal(ctx: ToolContext, args: Args) {
    // Said here for the reason given in createTask() of tools.js.
    for (const field of ['date', 'meal_type', 'title']) {
      if (args[field] == null || args[field] === '') throw new ToolError(`${field} is required.`);
    }
    const data = await internalApiRequest(ctx, 'POST', '/api/v1/meals', {
      payload: passedFields({
        date: args.date, meal_type: args.meal_type, title: asText(args.title), notes: asText(args.notes),
      }),
      headers: idempotencyHeader(args),
    });
    return pickFields(data?.data, MEAL_FIELDS);
  }

  return [
    {
      name: 'list_meals',
      title: 'List planned meals',
      annotations: READS,
      description: 'List the planned meals of one week, from the household\'s first day of the week. week_start and week_end say which days that is.',
      scope: { module: 'meals', access: 'read' },
      inputSchema: {
        type: 'object',
        properties: {
          week: { type: 'string', description: 'Any day of the week to list, format YYYY-MM-DD. Left out, the current week.' },
        },
      },
      handler: listMeals,
    },
    {
      name: 'plan_meal',
      title: 'Plan meal',
      annotations: ADDS,
      description: 'Add a meal to the meal plan. It is added next to what is already planned for that slot.',
      scope: { module: 'meals', access: 'write' },
      inputSchema: {
        type: 'object',
        properties: {
          date:      { type: 'string', description: 'Day of the meal, format YYYY-MM-DD (required).' },
          meal_type: { type: 'string', enum: VALID_MEAL_TYPES, description: 'Which meal of the day (required).' },
          title:     { type: 'string', description: 'What is being cooked (required).' },
          notes:     { type: 'string', description: 'Optional notes.' },
          idempotency_key: IDEMPOTENCY_KEY_SCHEMA,
        },
        required: ['date', 'meal_type', 'title'],
      },
      handler: planMeal,
    },
  ];
}

function searchTools(deps: ToolDeps): EverydayTool[] {
  const { internalApiRequest, ToolError, pickFields, asText, READS, mayFind } = deps;

  /** An event hit that belongs to a series says so, in the words of list_upcoming_events. */
  function eventHit(ctx: ToolContext, hit: Row, fields: readonly string[]): Row {
    const seriesId = seriesIdOf(visibleEvent(ctx.db, Number(hit?.id), ctx.actor.userId));
    return {
      ...pickFields(hit, fields),
      ...(seriesId === null ? {} : { is_recurring: true, series_id: seriesId }),
      ...(seriesId !== null && hit.recurrence_id ? { recurrence_id: hit.recurrence_id } : {}),
    };
  }

  async function search(ctx: ToolContext, args: Args) {
    const query = asText(args.query);
    // The route answers empty lists here, which reads like "there is none".
    if (typeof query !== 'string' || query.trim().length < 2) {
      throw new ToolError('query must be a text of at least 2 characters.');
    }
    const data = await internalApiRequest(ctx, 'GET', '/api/v1/search', { query: { q: query } });
    const answer: Record<string, Row[]> = {};
    for (const [bucket, { module, fields }] of Object.entries(SEARCH_BUCKETS)) {
      if (!isAiScopeModule(module) || !mayFind(ctx.actor, module)) continue;
      const hits: Row[] = Array.isArray(data?.[bucket]) ? data[bucket] : [];
      answer[bucket] = hits.map((hit) => (bucket === 'events' ? eventHit(ctx, hit, fields) : pickFields(hit, fields)));
    }
    return answer;
  }

  return [
    {
      name: 'search',
      title: 'Search',
      annotations: READS,
      description: 'Search tasks, calendar events, shopping items, recipes and birthdays, at most 5 hits each. Every word has to match. An event of a series is shown at its next occurrence.',
      scope: { module: 'search', access: 'read' },
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The text to look for, at least 2 characters (required).' },
        },
        required: ['query'],
      },
      handler: search,
    },
  ];
}

/** The registry entries of this file, in the order `tools/list` shows them. */
export function createEverydayTools(deps: ToolDeps): EverydayTool[] {
  const checks = inputChecks(deps.ToolError);
  return [
    ...taskAndShoppingTools(deps, checks), ...eventTools(deps, checks), ...mealTools(deps), ...searchTools(deps),
  ];
}
