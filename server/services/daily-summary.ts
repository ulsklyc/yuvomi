/**
 * Module: the personal daily summary (#3798)
 * Purpose: each member's setting, the once-a-day entry of it into the reminder
 *          delivery, and its text. It sends nothing itself: a due summary is a
 *          `daily_summary` row in `reminders`, and services/notifications.js
 *          delivers it like every other one (Web Push and the member's own
 *          channels, never a household channel; retries, claims, state).
 *          What it lists is read with the same rules the app reads with.
 *          Health entries are not read at all: a push shows on a lock screen.
 * Dependencies: server/authorize/, the calendar, tasks and meals readers,
 *          utils/i18n.js, utils/timezone.js
 */
import { withTx } from '../db/tx.ts';
import type { TxDatabase } from '../db/tx.ts';
import type { Database as ReadDatabase } from '../authorize/index.ts';
import { actorForUser, authorize, personReader } from '../authorize/index.ts';
import { activeAccountSql } from './account-state.js';
import { householdDisabledModules } from './household-modules.js';
import { getEventsOverlappingDays } from './calendar-event-reader.js';
import { mealsOverviewSlice } from './meals-slices.ts';
import { tasksForDay } from './tasks-slices.ts';
import { resolveHouseholdLocale, translate, isSupportedLocale } from '../utils/i18n.js';
import { householdTimeZone, localToUTCOccurrence, shiftDateKey, utcToWall } from '../utils/timezone.js';

const DEFAULT_SUMMARY_TIME = '07:00';
/** A server that was down at the chosen time still sends this long after it. */
const CATCH_UP_MS = 3 * 60 * 60 * 1000;
/** Across midnight only the scheduler's own jitter is made up: the day is over. */
const MIDNIGHT_GRACE_MS = 5 * 60 * 1000;
const ITEMS_PER_SECTION = 5;
const ITEM_LENGTH = 80;

type Database = ReadDatabase & TxDatabase;

export type DailySummarySettings = {
  enabled: boolean;
  time: string;
  includeOverdue: boolean;
  includeMeals: boolean;
  locale: string | null;
};

type SettingsRow = {
  user_id: number;
  enabled: number;
  send_time: string;
  include_overdue: number;
  include_meals: number;
  locale: string | null;
  active_since: string;
  last_day: string | null;
};

const DEFAULTS: Readonly<DailySummarySettings> = Object.freeze({
  enabled: false, time: DEFAULT_SUMMARY_TIME, includeOverdue: false, includeMeals: false, locale: null,
});

/** A member has a summary; a guest of split expenses and a wall display do not. */
export function mayHaveDailySummary(database: Database, userId: number): boolean {
  const actor = actorForUser(database, userId);
  return actor !== null && !actor.unresolved && actor.kind !== 'guest' && actor.kind !== 'display';
}

function readRow(database: Database, userId: number): SettingsRow | undefined {
  return database.prepare('SELECT * FROM daily_summary_settings WHERE user_id = ?').get(userId) as SettingsRow | undefined;
}

export function readDailySummarySettings(database: Database, userId: number): DailySummarySettings {
  const row = readRow(database, userId);
  if (!row) return { ...DEFAULTS };
  return {
    enabled: row.enabled === 1,
    time: row.send_time,
    includeOverdue: row.include_overdue === 1,
    includeMeals: row.include_meals === 1,
    locale: row.locale,
  };
}

/**
 * Changes only the fields of `patch`. A new time or a switch-on counts from now:
 * a time that has already passed today starts tomorrow. `last_day` stays, so no
 * change brings a second summary on a day that had one. A summary that is still
 * waiting for a retry goes away with a switch-off.
 */
export function saveDailySummarySettings(
  database: Database,
  userId: number,
  patch: Partial<DailySummarySettings>,
  now: Date = new Date(),
): DailySummarySettings {
  return withTx(database, () => {
    const current = readDailySummarySettings(database, userId);
    const next: DailySummarySettings = {
      enabled: patch.enabled ?? current.enabled,
      time: patch.time ?? current.time,
      includeOverdue: patch.includeOverdue ?? current.includeOverdue,
      includeMeals: patch.includeMeals ?? current.includeMeals,
      locale: patch.locale ?? current.locale,
    };
    if (!isSupportedLocale(next.locale)) next.locale = current.locale;
    const restarts = next.time !== current.time || (next.enabled && !current.enabled);
    const since = restarts ? now.toISOString() : (readRow(database, userId)?.active_since ?? now.toISOString());
    database.prepare(`
      INSERT INTO daily_summary_settings
        (user_id, enabled, send_time, include_overdue, include_meals, locale, active_since)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        enabled = excluded.enabled, send_time = excluded.send_time,
        include_overdue = excluded.include_overdue, include_meals = excluded.include_meals,
        locale = excluded.locale, active_since = excluded.active_since
    `).run(userId, next.enabled ? 1 : 0, next.time, next.includeOverdue ? 1 : 0, next.includeMeals ? 1 : 0, next.locale, since);
    if (!next.enabled) {
      database.prepare("DELETE FROM reminders WHERE entity_type = 'daily_summary' AND created_by = ?").run(userId);
    }
    return next;
  });
}

/**
 * Puts today's summary of every member whose time has come into `reminders`,
 * once per household day: the day is taken and the row written in one
 * transaction, so a restart or a second run finds it taken. Rows past the
 * catch-up limit go away, delivered or not.
 */
export function queueDueDailySummaries(database: Database, now: Date = new Date()): void {
  database.prepare("DELETE FROM reminders WHERE entity_type = 'daily_summary' AND remind_at < ?")
    .run(stamp(now.getTime() - CATCH_UP_MS));

  const zone = householdTimeZone(database);
  const today = utcToWall(now.toISOString(), zone)?.date;
  if (!today) return;
  const rows = database.prepare(`
    SELECT s.user_id, s.send_time, s.active_since
    FROM daily_summary_settings s JOIN users u ON u.id = s.user_id
    WHERE s.enabled = 1 AND ${activeAccountSql('u')}
  `).all() as Pick<SettingsRow, 'user_id' | 'send_time' | 'active_since'>[];
  const take = database.prepare(`
    UPDATE daily_summary_settings SET last_day = ?
    WHERE user_id = ? AND enabled = 1 AND (last_day IS NULL OR last_day < ?)
  `);
  const insert = database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('daily_summary', ?, ?, ?)
  `);

  for (const row of rows) {
    const candidates: [string, number][] = [
      [today, CATCH_UP_MS], [String(shiftDateKey(today, -1)), MIDNIGHT_GRACE_MS],
    ];
    for (const [day, limit] of candidates) {
      // A time the clocks skip moves past the gap, a doubled one is its first.
      const at = Date.parse(localToUTCOccurrence(`${day}T${row.send_time}:00`, zone));
      const late = now.getTime() - at;
      if (!(late >= 0 && late <= limit) || at < Date.parse(row.active_since)) continue;
      if (!mayHaveDailySummary(database, row.user_id)) break;
      withTx(database, () => {
        if (take.run(day, row.user_id, day).changes) insert.run(row.user_id, stamp(at), row.user_id);
      });
      break;
    }
  }
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** One line of the message: no control characters or line breaks, bounded length. */
function oneLine(text: unknown): string {
  const chars = Array.from(String(text ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim());
  return chars.length > ITEM_LENGTH ? `${chars.slice(0, ITEM_LENGTH - 1).join('')}…` : chars.join('');
}

/** "and N more" in the plural form of the language. */
function moreLine(locale: string, count: number): string {
  let category: string = 'other';
  try { category = new Intl.PluralRules(locale).select(count); } catch { /* `other` */ }
  const key = `dailySummary.more_${category}`;
  const text = translate(locale, key, { count });
  return text === key ? translate(locale, 'dailySummary.more', { count }) : text;
}

function section(locale: string, heading: string, lines: string[]): string | null {
  if (!lines.length) return null;
  const shown = lines.slice(0, ITEMS_PER_SECTION);
  if (lines.length > shown.length) shown.push(moreLine(locale, lines.length - shown.length));
  return [heading, ...shown].join('\n');
}

function clockText(time: string, timeFormat: string | undefined): string {
  if (timeFormat !== '12h') return time;
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** The start time of an event on `day`; none for one that began before it. */
function eventLine(
  event: Record<string, unknown>,
  day: string,
  zone: string,
  timeFormat: string | undefined,
  locale: string,
): string {
  const title = oneLine(event.title);
  const start = String(event.start_datetime);
  if (event.all_day || !start.includes('T')) return `${translate(locale, 'calendar.allDay')}: ${title}`;
  const wall = /(?:Z|[+-]\d{2}:?\d{2})$/.test(start)
    ? utcToWall(start, zone)
    : { date: start.slice(0, 10), time: start.slice(11) };
  if (!wall || wall.date !== day) return title;
  return `${clockText(wall.time.slice(0, 5), timeFormat)} ${title}`;
}

function mealTypeNames(locale: string): Record<string, string> {
  return {
    breakfast: translate(locale, 'meals.typeBreakfast'),
    lunch: translate(locale, 'meals.typeLunch'),
    dinner: translate(locale, 'meals.typeDinner'),
    snack: translate(locale, 'meals.typeSnack'),
  };
}

/**
 * The message of a queued summary, read as its recipient reads the app at this
 * moment. `null` means nothing to send: switched off, no member account, or
 * nothing on that day.
 */
export function dailySummaryPayload(
  database: Database,
  reminder: Readonly<{ created_by: number; remind_at: string }>,
  now: Date,
) {
  const userId = reminder.created_by;
  const settings = readDailySummarySettings(database, userId);
  if (!settings.enabled || !mayHaveDailySummary(database, userId)) return null;

  const zone = householdTimeZone(database);
  const day = utcToWall(reminder.remind_at, zone)?.date;
  if (!day) return null;
  const locale = settings.locale ?? resolveHouseholdLocale(database);
  const actor = actorForUser(database, userId)!;
  const off = householdDisabledModules(database);
  const reads = (module: string) => !off.has(module) && authorize(actor, 'receive', { module }).allowed;
  const timeFormat = (database.prepare("SELECT value FROM sync_config WHERE key = 'time_format'").get() as
    { value: string } | undefined)?.value;

  // The reader infers its option types from its defaults (`userId = null`).
  const readEvents = getEventsOverlappingDays as unknown as
    (db: Database, options: Readonly<Record<string, unknown>>) => Record<string, unknown>[];
  const events = reads('calendar')
    ? readEvents(database, { userId, fromKey: day, days: 1 })
      .map((event) => eventLine(event, day, zone, timeFormat, locale))
    : [];
  const tasks = reads('tasks')
    ? tasksForDay(database, personReader(userId), day, { overdue: settings.includeOverdue })
    : { due: [], overdue: [] };
  const mealTypes = mealTypeNames(locale);
  const meals = settings.includeMeals && reads('meals')
    ? mealsOverviewSlice(database, personReader(userId), { today: day, zone, now }).todayMeals
      .map((meal) => `${mealTypes[String(meal.meal_type)]}: ${oneLine(meal.title)}`)
    : [];

  const body = [
    section(locale, translate(locale, 'dailySummary.events'), events),
    section(locale, translate(locale, 'dailySummary.tasksDue'), tasks.due.map((task) => oneLine(task.title))),
    section(locale, translate(locale, 'dailySummary.overdue'), tasks.overdue.map((task) => oneLine(task.title))),
    section(locale, translate(locale, 'dailySummary.meals'), meals),
  ].filter(Boolean).join('\n\n');
  if (!body) return null;

  const title = translate(locale, 'dailySummary.title');
  return {
    title,
    body,
    // A mail names the body in its subject otherwise (providers/email.js).
    subject: title,
    url: '/',
    tag: `daily-summary-${day}`,
    renotify: true,
    priority: 'default',
  };
}
