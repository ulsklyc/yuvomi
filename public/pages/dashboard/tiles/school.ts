// --------------------------------------------------------
// School tile ("Heute in der Schule"): today's lessons of everybody who has some
//
// Reads the slice of the schedule tile (`ensureScheduleSlice`). A lesson is an entry of a lesson plan
// (`isLessonPlan`) or, for a timetable that is still a rotation, a row of a timetable day (`isTimetableDay`).
// The tile stays inside the height of its size (a tall tile on the phone may grow further): every person gets a
// head row and a lesson, then the lines are shared. Where not everybody gets one, everybody gets one line only.
// Where a taller neighbour stretches the tile, the lines that follow fill it (`data-fill-row`, applyRowFill).
// --------------------------------------------------------
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { AVATAR_FALLBACK_COLOR, getReadableTextColor } from '/utils/color.ts';
import { initials } from '/utils/initials.ts';
import { nowFields } from '/shared/timezone.ts';
import { clockText } from '/utils/date-format.ts';
import { clockMinutes, compactSpanText, entryClockState, hasClockTimes, isTimetableDay, rowMeta, rowTitle } from '/utils/schedule-today.ts';
import { changeWords, isCancelled, isLessonPlan, lessonRoom } from '/utils/schedule-plan.ts';
import type { ScheduleEntry } from '/utils/schedule-types.ts';
import { emptySpan, fillMore, isTallSize, LIST_ROWS_TALL, listRowCap, onPhoneStage, tileColumns, tileSpan } from '../tile-grid.ts';
import { widgetEmpty, widgetHeader } from '../tile-parts.ts';
import { lazyImage } from '../markup.ts';
import type { Member } from './family.ts';
import type { ScheduleData } from './schedule.ts';

interface SchoolLesson {
  entry: ScheduleEntry;
  start: string;
  name: string;
  room: string;
  color: string;
  /** What is different today, in words ("fällt aus", "Vertretung"). */
  words: string;
  cancelled: boolean;
  state: 'now' | 'next' | 'past' | 'allday';
}

export interface SchoolPerson {
  userId: number;
  lessons: SchoolLesson[];
  /** Said instead of the lessons: everything cancelled, or what replaces the day ("Krank"). */
  status: string;
}

/** An entry of a type without clock times covers the whole day: sick, vacation. Own times make it a part of the day. */
const isDayAbsence = (entry: ScheduleEntry) => entry.source !== 'plan' && Boolean(entry.shift_type) && !hasClockTimes(entry.shift_type) && !entry.absence;

/** The people of today's tile, in the order of `order`. */
export function schoolPeople(schedule: ScheduleData | null | undefined, order: number[], nowMinutes: number): SchoolPerson[] {
  const entries = schedule?.entries ?? [];
  const replaced = new Set((schedule?.hidden ?? []).filter((day) => isLessonPlan(day)).map((day) => Number(day.user_id)));
  const ids = [...new Set([...entries.map((entry) => Number(entry.user_id)), ...replaced])];
  const place = (id: number) => { const at = order.indexOf(id); return at < 0 ? order.length : at; };
  return ids.sort((a, b) => place(a) - place(b)).flatMap((userId) => {
    const own = entries.filter((entry) => Number(entry.user_id) === userId);
    const rotation = own.filter((entry) => entry.source === 'pattern' && entry.shift_type);
    const timetable = isTimetableDay(rotation.map((entry) => ({ entry, cont: false })));
    const startOf = (entry: ScheduleEntry) => (hasClockTimes(entry.shift_type) ? clockMinutes(entry.shift_type.start_time) : -1);
    const lessons: SchoolLesson[] = [
      ...own.filter((entry) => entry.source === 'plan' && isLessonPlan(entry.plan)),
      ...(timetable ? rotation : []),
    ].sort((a, b) => startOf(a) - startOf(b)).map((entry) => {
      const plan = entry.source === 'plan';
      return {
        entry,
        start: hasClockTimes(entry.shift_type) ? clockText(entry.shift_type.start_time, { suffix: false }) : '',
        name: plan ? (entry.shift_type?.name ?? '') : rowTitle(entry, true),
        room: plan ? lessonRoom(entry) : rowMeta(entry, true),
        color: entry.shift_type?.color ?? '',
        words: changeWords(entry).join(', '),
        cancelled: isCancelled(entry),
        state: entryClockState(entry, { nowMinutes }) as SchoolLesson['state'],
      };
    });
    const away = own.filter((entry) => entry.source !== 'plan' && entry.shift_type);
    if (lessons.length ? own.some(isDayAbsence) : replaced.has(userId)) {
      return [{ userId, lessons: [], status: away.map((entry) => entry.shift_type!.name).join(', ') || t('schedule.views.free') }];
    }
    if (!lessons.length) return [];
    if (lessons.every((lesson) => lesson.cancelled)) return [{ userId, lessons: [], status: t('dashboard.schoolAllCancelled') }];
    return [{ userId, lessons, status: '' }];
  });
}

// Heights in px, measured at 16px root size (module-widgets.css, `.school-tile`): the tile says from them how tall it is.
const HEAD = 32;
const LINE = 24;
const GAP = 4;
const ONE_LINE = 40;
/** On the phone a row that is a whole person is 44px high, a touch target. */
const HEAD_PHONE_STATUS = 44;
const ONE_LINE_PHONE = 48;
const MORE = 27;
const ROW = 54;
/** A tall tile on the phone stands alone in its column: two or three pupils show their whole day. */
const ROWS_TALL_PHONE = 10;

/** Which line comes first: the running lesson, what is cancelled or changed, what is to come, what is over. */
function rank(lesson: SchoolLesson) {
  if (lesson.state === 'past') return lesson.words ? 3 : 4;
  if (lesson.state === 'now' && !lesson.cancelled) return 0;
  return lesson.words ? 1 : 2;
}

/** One line per person, side by side on a wide tile. How many are told does not depend on the taller phone rows. */
function compactLayout(people: SchoolPerson[], budget: number, columns: number): SchoolLayout {
  const line = onPhoneStage() ? ONE_LINE_PHONE : ONE_LINE;
  const fits = Math.floor(budget / ONE_LINE) * columns;
  const count = people.length > fits ? Math.floor((budget - MORE) / ONE_LINE) * columns : people.length;
  return {
    compact: true, columns, more: people.length - count,
    people: people.slice(0, count).map((person) => ({ ...person, shown: [], rest: 0 })),
    px: Math.ceil(count / columns) * line + (people.length > count ? MORE : 0),
    extra: [], steps: [],
  };
}

export interface SchoolLayout {
  compact: boolean;
  columns: number;
  people: (SchoolPerson & { shown: SchoolLesson[]; rest: number })[];
  /** People who do not even fit with their head row. */
  more: number;
  px: number;
  /** The lines that did not fit, in the order they would be handed out, and the height with the first k of them. */
  extra: SchoolLesson[];
  steps: number[];
}

/** What a tile of this size shows of these people. */
export function schoolLayout(people: SchoolPerson[], size: string): SchoolLayout {
  const phone = onPhoneStage();
  // A tall tile keeps its five rows on the phone too, like the calendar list, and may take twice that.
  const rows = isTallSize(size) ? (phone ? ROWS_TALL_PHONE : LIST_ROWS_TALL) : listRowCap(size);
  const budget = rows * ROW;
  const columns = !phone && tileColumns(size) > 1 && people.length > 1 ? 2 : 1;
  if (size === '1x1') return compactLayout(people, budget, columns);
  const chosen = new Set<SchoolLesson>();
  const heightOf = (list: SchoolPerson[]) => {
    const blocks = list.map((person) => (phone && person.status ? HEAD_PHONE_STATUS : HEAD) + person.lessons.reduce((sum, lesson) => sum + (chosen.has(lesson) ? LINE : 0), 0));
    let px = 0;
    for (let i = 0; i < blocks.length; i += columns) px += Math.max(...blocks.slice(i, i + columns)) + (i ? GAP : 0);
    return px + (people.length > list.length ? MORE : 0);
  };
  let count = people.length;
  while (count > 1 && heightOf(people.slice(0, count)) > budget) count -= 1;
  const listed = people.slice(0, count);
  // Of what is over, the latest stays longest.
  const waiting = listed.map((person) => [...person.lessons].sort((a, b) => rank(a) - rank(b)
    || (a.state === 'past' ? person.lessons.indexOf(b) - person.lessons.indexOf(a) : 0)));
  // The order in which lines are handed out, however tall the tile is.
  const order: SchoolLesson[] = [];
  const taken = listed.map(() => 0);
  const take = (at: number) => {
    order.push(waiting[at].shift()!);
    taken[at] += 1;
  };
  const open = () => waiting.map((queue, at) => at).filter((at) => waiting[at].length);
  const urgency = (a: number, b: number) => rank(waiting[a][0]) - rank(waiting[b][0]);
  // A line for everybody before anybody gets a second one.
  for (const at of open().sort((a, b) => urgency(a, b) || a - b)) take(at);
  const first = order.length;
  // Then by urgency; within one, whoever has the fewest lines, then household order.
  while (open().length) take(open().sort((a, b) => urgency(a, b) || taken[a] - taken[b] || a - b)[0]);
  const extra: SchoolLesson[] = [];
  for (const lesson of order) {
    chosen.add(lesson);
    if (heightOf(listed) <= budget) continue;
    chosen.delete(lesson);
    extra.push(lesson);
  }
  if (order.slice(0, first).some((lesson) => !chosen.has(lesson)) || people.slice(count).some((person) => person.lessons.length)) {
    return compactLayout(people, budget, columns);
  }
  const px = heightOf(listed);
  const steps = extra.map((lesson) => {
    chosen.add(lesson);
    return heightOf(listed);
  });
  for (const lesson of extra) chosen.delete(lesson);
  return {
    compact: false, columns, more: people.length - count,
    people: listed.map((person) => {
      const shown = person.lessons.filter((lesson) => chosen.has(lesson));
      return { ...person, shown, rest: person.lessons.length - shown.length };
    }),
    px, extra, steps,
  };
}

/** The one line of a person on the smallest tile. */
function nowLine(person: SchoolPerson) {
  if (person.status) return person.status;
  const open = person.lessons.filter((lesson) => !lesson.cancelled);
  const running = open.find((lesson) => lesson.state === 'now');
  const lesson = running ?? open.find((item) => item.state === 'next' || item.state === 'allday');
  if (!lesson) return t('schedule.today.done');
  const lead = running ? t('schedule.today.now') : lesson.start ? t('schedule.today.from', { time: lesson.start }) : '';
  return [[lead, lesson.name].filter(Boolean).join(' '), lesson.room, lesson.words].filter(Boolean).join(' \u00b7 ');
}

/** `fill`: the line does not fit the size; it stands there as the `fill`-th one a stretched tile takes. */
function lessonLine(lesson: SchoolLesson, fill: number | null = null) {
  const state = lesson.cancelled ? 'cancelled' : lesson.state;
  return html`<span class="school-tile__lesson school-tile__lesson--${state}${lesson.state === 'past' ? ' is-past' : ''}" ?data-fill-row=${fill !== null} data-fill-place=${fill ?? nothing}>
    <span class="school-tile__time">${lesson.start}</span>
    <span class="school-tile__dot" style="--schedule-color:${lesson.color || 'var(--color-border)'}" aria-hidden="true"></span>
    <span class="school-tile__main"><span class="school-tile__name">${state === 'now' ? html`<span class="sr-only">${t('schedule.today.now')} </span>` : nothing}${lesson.name}</span>${lesson.words ? html` <span class="school-tile__word">${lesson.words}</span>` : nothing}</span>
    <span class="school-tile__room">${lesson.cancelled ? '' : lesson.room}</span>
  </span>`;
}

/**
 * The tile. `null`: the slice failed (shared error tile). Nobody with lessons (weekend, holidays, no timetable):
 * one quiet line; the day's data cannot tell a household without any timetable from a free day.
 */
export function renderSchoolWidget(schedule: ScheduleData | null | undefined, users: Member[], size: string, clock = nowFields(), day = '') {
  if (schedule === null) throw new Error('schedule widget slice failed to load');
  const title = t('dashboard.schoolTitle');
  const route = `/schedule/day?visit=1${day ? `&date=${day}` : ''}`;
  const directory = schedule?.people?.length ? schedule.people : users;
  const people = schoolPeople(schedule, directory.map((user) => Number(user.id)), clock.hour * 60 + clock.minute);
  if (!people.length) {
    return html`<div class="widget widget--school" ${emptySpan(size)}>
      ${widgetHeader('school', title, null, route)}
      ${widgetEmpty(t('dashboard.schoolEmpty'))}
    </div>`;
  }
  const layout = schoolLayout(people, size);
  // Nothing is stretched on the phone.
  const fill = onPhoneStage() ? 0 : layout.extra.length;
  // 28: the padding of the card body (cards.css).
  const span = tileSpan((s: string, k = 0) => {
    const at = k ? layout : schoolLayout(people, s);
    return { body: (k ? at.steps[k - 1] : at.px) + 28 };
  }, size, fill);
  const blocks = layout.people.map((person) => {
    const user = directory.find((item) => Number(item.id) === person.userId);
    const accent = user?.avatar_color || AVATAR_FALLBACK_COLOR;
    const avatar = html`<span class="school-tile__avatar" aria-hidden="true" style="background:${accent};color:${getReadableTextColor(accent)}">${user?.avatar_data ? lazyImage(user.avatar_data) : initials(user?.display_name ?? '')}</span>`;
    const name = html`<span class="school-tile__who">${user?.display_name ?? ''}</span>`;
    if (layout.compact) {
      return html`<div class="school-tile__person school-tile__person--line" data-route=${route} role="button" tabindex="0">
        ${avatar}<span class="school-tile__stack">${name}<span class="school-tile__now">${nowLine(person)}</span></span>
      </div>`;
    }
    // What replaces the day stands where the span would.
    const end = person.status
      ? html`<span class="school-tile__status">${person.status}</span>`
      : html`<span class="school-tile__range">${compactSpanText(person.lessons.map((lesson) => lesson.entry))}</span>`;
    // Every line that fits, and those a stretched tile may add, in the order of the day.
    const lines = person.lessons.flatMap((lesson) => {
      if (person.shown.includes(lesson)) return [lessonLine(lesson)];
      const at = layout.extra.indexOf(lesson);
      return at >= 0 && at < fill ? [lessonLine(lesson, at)] : [];
    });
    return html`<div class="school-tile__person${person.status ? ' school-tile__person--status' : ''}" data-fill-scope data-route=${route} role="button" tabindex="0">
      <span class="school-tile__head">${avatar}${name}
        ${person.rest ? html`<span class="school-tile__rest" ${fillMore(fill, person.rest, 'dashboard.schoolMore')}>${t('dashboard.schoolMore', { count: person.rest })}</span>` : nothing}
        ${end}</span>
      ${lines}
    </div>`;
  });
  return html`<div class="widget widget--school" ${span}>
    ${widgetHeader('school', title, null, route)}
    <div class="widget__body school-tile${layout.columns > 1 ? ' school-tile--columns' : ''}">
      ${blocks}
      ${layout.more ? html`<p class="widget-list-more">${t('dashboard.schoolMore', { count: layout.more })}</p>` : nothing}
    </div>
  </div>`;
}
