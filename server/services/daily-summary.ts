/**
 * Module: the personal daily summary (#3798)
 * Purpose: once a day, at the time a member chose, one message with what is on
 *          today: the events and the tasks due today that are theirs or nobody's.
 *          Off by default.
 *
 * WHAT GOES IN is decided per recipient: a module counts only if it is on for the
 * household and not denied to the member (`receive`, as for every delivery), and the
 * rows come through the same readers and row rules as the app itself. Nothing from
 * Health, decided for #3798. A day with nothing in it stays silent.
 *
 * WHERE IT GOES: Web Push and the member's OWN channels. Never a channel the
 * household shares - the message is one person's day.
 *
 * ONCE A DAY, ALSO AFTER A RESTART. `last_day` is written before the first `await`.
 * A crash in between costs that day's summary; a second one is never sent. If every
 * delivery failed, the day is given back and tried again, MAX_ATTEMPTS times in all.
 *
 * WHILE A DELIVERY HANGS somebody may be removed, switch the summary off or lose a
 * channel. So both are read again before every push and before every channel.
 *
 * Dependencies: server/authorize/index.ts, the readers of calendar and tasks,
 * push.js, channel-delivery.js, utils/i18n.js, utils/timezone.js.
 */
import type { Database } from '../authorize/index.ts';
import { actorForUser, authorize, personReader } from '../authorize/index.ts';
import { createLogger } from '../logger.js';
import { resolveHouseholdLocale, translate } from '../utils/i18n.js';
import {
  householdTimeZone, localToUTC, shiftDateKey, storedToInstantMs, utcToWall,
} from '../utils/timezone.js';
import { activeAccountSql } from './account-state.js';
import { peopleOfImportedBirthdays } from './birthday-people.ts';
import { getUpcomingEvents } from './calendar-event-reader.js';
import { defaultProviders, sendToChannel } from './channel-delivery.js';
import { householdDisabledModules } from './household-modules.js';
import { createNotificationChannelStore } from './notification-channels.js';
import { pushService as defaultPushService } from './push.js';
import { tasksDueTodayFor } from './tasks-slices.ts';

const log = createLogger('DailySummary');

const DEFAULT_SEND_TIME = '07:00';
/** After an outage a summary is still worth sending for so long; then the day is skipped. */
const CATCH_UP_MINUTES = 180;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5 * 60_000;
/** So many events and so many tasks are named; the rest is a number. */
const MAX_NAMED = 6;
const MAX_TITLE = 80;

export type DailySummarySetting = { enabled: boolean; time: string; locale: string | null };
type Row = {
  user_id: number; enabled: number; send_time: string; locale: string | null;
  last_day: string | null; day_skipped: number; attempts: number; retry_at: string | null;
};
type Channel = { id: number; provider: string; scope?: string };
type Payload = { title: string; body: string; url: string; tag: string; priority: string };
type PushSend = (db: unknown, userId: number, payload: Payload) => Promise<number>;
type Outlets = {
  pushService?: { sendPushToUser: PushSend };
  channelStore?: { listEnabledChannelsForUser(userId: number): Channel[] };
  providers?: Record<string, { send: Function }>;
  now?: Date;
  fetchImpl?: Function;
};

const minutes = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Day and time of `now` on the household's clock. */
function householdClock(db: Database, now: Date): { day: string; time: string; zone: string } {
  const zone = householdTimeZone(db);
  const iso = now.toISOString();
  const wall = utcToWall(iso, zone);
  return { day: wall?.date ?? iso.slice(0, 10), time: (wall?.time ?? iso.slice(11)).slice(0, 5), zone };
}

const settingRow = (db: Database, userId: number): Row | undefined => (
  db.prepare('SELECT * FROM daily_summary_settings WHERE user_id = ?').get(userId) as Row | undefined);

/** The member's own setting; without a row it is off. */
export function dailySummarySetting(db: Database, userId: number): DailySummarySetting {
  const row = settingRow(db, userId);
  return { enabled: row?.enabled === 1, time: row?.send_time ?? DEFAULT_SEND_TIME, locale: row?.locale ?? null };
}

/**
 * Stores what the member changed; the rest stays. A language alone never creates a
 * row: every device reports a new language, also of somebody without a summary.
 * Switching on, or a new time, that has already passed today starts tomorrow - nobody
 * expects a message in the moment they save. A day that was served stays served; one
 * that was only skipped this way opens again for a time still ahead, because the form
 * shows the time after the switch.
 */
export function saveDailySummarySetting(
  db: Database, userId: number, change: Partial<DailySummarySetting>, now: Date = new Date(),
): DailySummarySetting {
  const before = settingRow(db, userId);
  if (!before && change.enabled === undefined && change.time === undefined) return dailySummarySetting(db, userId);
  const current = dailySummarySetting(db, userId);
  const next = { ...current, ...change };
  const clock = householdClock(db, now);
  const rescheduled = next.enabled && (!current.enabled || next.time !== current.time);
  const served = before?.last_day === clock.day && !before.day_skipped;
  let [lastDay, skipped] = [before?.last_day ?? null, before?.day_skipped ?? 0];
  if (rescheduled && !served) [lastDay, skipped] = next.time < clock.time ? [clock.day, 1] : [null, 0];
  db.prepare(`
    INSERT INTO daily_summary_settings (user_id, enabled, send_time, locale, last_day, day_skipped) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled, send_time = excluded.send_time,
      locale = excluded.locale, last_day = excluded.last_day, day_skipped = excluded.day_skipped,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(userId, next.enabled ? 1 : 0, next.time, next.locale, lastDay, skipped);
  return next;
}

const cut = (title: unknown): string => {
  const chars = [...String(title ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 3).join('')}...` : chars.join('');
};

/** 'HH:MM' in the time format of the household. */
function clockText(time: string, twelveHours: boolean): string {
  if (!twelveHours) return time;
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}:${time.slice(3, 5)} ${hour >= 12 ? 'PM' : 'AM'}`;
}

/** The events of today that are not over yet and are the member's or nobody's. */
function eventLines(db: Database, userId: number, now: Date, day: string, zone: string): string[] {
  const twelveHours = (db.prepare("SELECT value FROM sync_config WHERE key = 'time_format'").get() as { value?: string } | undefined)?.value === '12h';
  const startOf = (key: string): number => new Date(localToUTC(`${key}T00:00:00`, zone)).getTime();
  const [from, to] = [startOf(day), startOf(shiftDateKey(day, 1))];
  // windowDays 1, clamped below: west of UTC an evening event of today is stored under tomorrow.
  // No limit: it would count what the loop below leaves out, and the window ends it anyway.
  const events = getUpcomingEvents(db, {
    userId, reader: personReader(userId), now, fromToday: true, windowDays: 1, limit: Infinity,
  } as unknown as Parameters<typeof getUpcomingEvents>[1]) as unknown as {
    id: number; title: string; start_datetime: string; end_datetime: string | null; all_day: number; assigned_users_json?: string | null;
  }[];
  const birthdayPeople = peopleOfImportedBirthdays(db);
  const allDay: string[] = [];
  const timed: string[] = [];
  for (const event of events) {
    const assigned = event.assigned_users_json ? JSON.parse(event.assigned_users_json) as { id: number }[] : [];
    const people = [...assigned.map(({ id }) => Number(id)), ...(birthdayPeople.get(Number(event.id)) ?? [])];
    if (people.length && !people.includes(userId)) continue;
    const wholeDay = Boolean(event.all_day);
    const start = storedToInstantMs(wholeDay ? event.start_datetime.slice(0, 10) : event.start_datetime, zone);
    if (start === null || start >= to) continue;
    const end = wholeDay ? null : storedToInstantMs(event.end_datetime || event.start_datetime, zone);
    if (end !== null && end <= now.getTime()) continue;
    const time = wholeDay || start < from ? null : utcToWall(new Date(start).toISOString(), zone)?.time.slice(0, 5);
    if (time) timed.push(`${clockText(time, twelveHours)} ${cut(event.title)}`);
    else allDay.push(cut(event.title));
  }
  return [...allDay, ...timed];
}

const named = (all: string[]): string[] => (all.length > MAX_NAMED ? [...all.slice(0, MAX_NAMED), `+${all.length - MAX_NAMED}`] : all);

/** The message for one member, or null on a day with nothing in it. Synchronous. */
function summaryFor(db: Database, row: Row, now: Date, day: string, zone: string): Payload | null {
  const actor = actorForUser(db, row.user_id);
  const off = householdDisabledModules(db);
  const mayHear = (module: string): boolean => !off.has(module)
    && authorize(actor, 'receive', { module } as Parameters<typeof authorize>[2]).allowed;
  const locale = row.locale ?? resolveHouseholdLocale(db);
  const lines = mayHear('calendar') ? named(eventLines(db, row.user_id, now, day, zone)) : [];
  const tasks = mayHear('tasks') ? tasksDueTodayFor(db, personReader(row.user_id), day).map(({ title }) => cut(title)) : [];
  if (tasks.length) lines.push(`${translate(locale, 'nav.tasks')}: ${named(tasks).join(', ')}`);
  if (!lines.length) return null;
  return {
    title: translate(locale, 'settings.dailySummaryTitle'),
    body: lines.join('\n'),
    url: '/',
    tag: `daily-summary-${day}`,
    priority: 'default',
  };
}

/** Still a member, still switched on. */
const stillWanted = (db: Database, userId: number): boolean => Boolean(db.prepare(`
  SELECT 1 FROM daily_summary_settings s JOIN users u ON u.id = s.user_id
  WHERE s.user_id = ? AND s.enabled = 1 AND ${activeAccountSql('u')}
`).get(userId));

/** Sends to every outlet of the member; true if one took it or there is none. */
async function deliver(
  db: Database, userId: number, payload: Payload, ownChannels: () => Channel[],
  { pushService, providers, fetchImpl }: Required<Pick<Outlets, 'pushService' | 'providers'>> & Pick<Outlets, 'fetchImpl'>,
): Promise<boolean> {
  let sent = 0;
  let failed = 0;
  try {
    sent += await pushService.sendPushToUser(db, userId, payload);
    // The service logs a refused push and answers with a count; a device that is still there was not reached.
    if (!sent && db.prepare('SELECT 1 FROM push_subscriptions WHERE user_id = ? LIMIT 1').get(userId)) failed += 1;
  } catch (err) {
    failed += 1;
    log.error('Web Push failed for a daily summary:', (err as Error)?.message || err);
  }
  let ids: number[] = [];
  try {
    ids = ownChannels().map(({ id }) => id);
  } catch (err) {
    failed += 1;
    log.error('The channels for a daily summary could not be read:', (err as Error)?.message || err);
  }
  for (const id of ids) {
    try {
      const channel = stillWanted(db, userId) && ownChannels().find((current) => current.id === id);
      if (!channel || !providers[channel.provider]) continue;
      await sendToChannel({ db, channel, payload, fetchImpl, providers } as unknown as Parameters<typeof sendToChannel>[0]);
      sent += 1;
    } catch (err) {
      failed += 1;
      log.error('Channel delivery failed for a daily summary:', (err as Error)?.message || err);
    }
  }
  return sent > 0 || failed === 0;
}

/**
 * One run: every member whose time has come and whose day is still open.
 * @param db the connection of the run, read once at its entry
 */
export async function processDailySummaries(db: Database, {
  pushService = defaultPushService as unknown as NonNullable<Outlets['pushService']>,
  channelStore,
  providers = defaultProviders as unknown as NonNullable<Outlets['providers']>,
  now = new Date(),
  fetchImpl,
}: Outlets = {}): Promise<{ sent: number }> {
  const { day, time, zone } = householdClock(db, now);
  const nowIso = now.toISOString();
  const due = (db.prepare(`
    SELECT s.* FROM daily_summary_settings s
    JOIN users u ON u.id = s.user_id
    WHERE s.enabled = 1 AND ${activeAccountSql('u')}
      AND s.send_time <= ? AND (s.last_day IS NULL OR s.last_day < ?)
      AND (s.retry_at IS NULL OR s.retry_at <= ?)
    ORDER BY s.user_id
  `).all(time, day, nowIso) as Row[]).filter((row) => minutes(time) - minutes(row.send_time) <= CATCH_UP_MINUTES);
  if (!due.length) return { sent: 0 };

  // Claimed and written for everybody before the first `await`: a second run meets closed days,
  // and no permission changes between the question and the text.
  const store = channelStore ?? createNotificationChannelStore({ db } as Parameters<typeof createNotificationChannelStore>[0]) as unknown as NonNullable<Outlets['channelStore']>;
  const claim = db.prepare('UPDATE daily_summary_settings SET last_day = ?, day_skipped = 0 WHERE user_id = ?');
  const messages: { row: Row; payload: Payload }[] = [];
  for (const row of due) {
    claim.run(day, row.user_id);
    try {
      const payload = summaryFor(db, row, now, day, zone);
      if (payload) messages.push({ row, payload });
    } catch (err) {
      log.error('A daily summary could not be put together:', (err as Error)?.message || err);
    }
  }

  let sent = 0;
  for (const { row, payload } of messages) {
    if (!stillWanted(db, row.user_id)) continue;
    const ownChannels = () => store.listEnabledChannelsForUser(row.user_id).filter((channel) => channel.scope === 'user');
    const done = await deliver(db, row.user_id, payload, ownChannels, { pushService, providers, fetchImpl });
    // Attempts of an earlier day do not count towards this one.
    const attempts = (row.retry_at?.slice(0, 10) === nowIso.slice(0, 10) ? row.attempts : 0) + 1;
    if (done || attempts >= MAX_ATTEMPTS) {
      db.prepare('UPDATE daily_summary_settings SET attempts = 0, retry_at = NULL WHERE user_id = ?').run(row.user_id);
    } else {
      db.prepare('UPDATE daily_summary_settings SET last_day = ?, attempts = ?, retry_at = ? WHERE user_id = ? AND last_day = ?')
        .run(row.last_day, attempts, new Date(now.getTime() + RETRY_DELAY_MS).toISOString(), row.user_id, day);
    }
    if (done) sent += 1;
  }
  return { sent };
}
