// The state Tag, Woche and Monat share: the shown date, the people filter, the entries of the shown range and the
// choices kept per account. One date for all three: the week and the month are those that contain it.
import type { ScheduleEntry, SchedulePerson } from './types.ts';
import { api } from '/api.js';
import { accountKey } from '/utils/account-storage.ts';
import { todayKey, addLocalDays, weekStartIndex, startOfLocalWeekKey } from '/shared/date.ts';
import { nowFields } from '/shared/timezone.ts';
import { gridDays } from './month-editor-state.ts';
import { indexEntries, type DayIndex } from './model.ts';
import { currentUserId, members, state } from './shared.ts';

export type ViewId = 'day' | 'week' | 'month';
export type DayMode = 'list' | 'timeline';
/** null = never chosen (Tag and Woche show everyone, Monat me), 'all' = chosen, else the chosen ids. */
export type PeopleFilter = null | 'all' | number[];

export const VIEW_IDS: readonly ViewId[] = ['day', 'week', 'month'];
export const isViewId = (value: unknown): value is ViewId => VIEW_IDS.includes(value as ViewId);

export const ui: {
  date: string;
  view: ViewId;
  dayMode: DayMode;
  filter: PeopleFilter;
  from: string;
  to: string;
  entries: ScheduleEntry[];
  index: DayIndex;
  holidays: any[];
  loading: boolean;
  error: unknown;
  requestId: number;
} = { date: todayKey(), view: 'day', dayMode: 'list', filter: null, from: '', to: '', entries: [], index: new Map(), holidays: [], loading: false, error: null, requestId: 0 };

const VIEW_KEY = 'yuvomi:schedule:view';
const DAY_MODE_KEY = 'yuvomi:schedule:day:mode';
// The people filter keeps the key the household overview stored its selection under, so that choice carries over.
const PEOPLE_KEY = 'yuvomi:schedule:overview:people';

function read(base: string): string | null {
  const key = accountKey(base, currentUserId);
  if (!key) return null;
  try { return localStorage.getItem(key); } catch { return null; }
}

function write(base: string, value: string | null) {
  const key = accountKey(base, currentUserId);
  if (!key) return;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* locked or full: the choice starts anew */ }
}

/** The view the bare address /schedule opens: the last one, else the day. */
export function savedView(): ViewId {
  const view = read(VIEW_KEY);
  return isViewId(view) ? view : 'day';
}

export function savedDayMode(): DayMode {
  return read(DAY_MODE_KEY) === 'timeline' ? 'timeline' : 'list';
}

export function savedFilter(): PeopleFilter {
  const raw = read(PEOPLE_KEY);
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw);
    if (value === 'all') return 'all';
    return Array.isArray(value) && value.length ? value.map(Number) : null;
  } catch { return null; }
}

export function rememberView(view: ViewId) { ui.view = view; write(VIEW_KEY, view); }
export function rememberDayMode(mode: DayMode) { ui.dayMode = mode; write(DAY_MODE_KEY, mode); }
export function rememberFilter(filter: PeopleFilter) {
  ui.filter = filter;
  write(PEOPLE_KEY, filter === null ? null : JSON.stringify(filter));
}

/** The people the views offer: the household members, without any the list of users. */
export const people = (): SchedulePerson[] => (members.length ? members : state.users);

/**
 * The ids a view shows, in household order. A stored choice of people who are gone falls back to everyone;
 * Monat without a choice starts with me.
 */
export function shownIds(view: ViewId = ui.view, filter: PeopleFilter = ui.filter): number[] {
  const all = people().map((person) => Number(person.id));
  if (Array.isArray(filter)) {
    const chosen = all.filter((id) => filter.includes(id));
    return chosen.length ? chosen : all;
  }
  if (filter === null && view === 'month' && currentUserId !== null && all.includes(Number(currentUserId))) return [Number(currentUserId)];
  return all;
}

/** A tap on a person: only this person; on the only person shown: everyone again. */
export function toggledFilter(id: number, shown: number[]): PeopleFilter {
  return shown.length === 1 && shown[0] === id ? 'all' : [id];
}

export const weekStart = () => weekStartIndex(state.weekStartPref);
export const weekDaysOf = (dateKey = ui.date) => {
  const from = startOfLocalWeekKey(dateKey, weekStart());
  return Array.from({ length: 7 }, (_, i) => addLocalDays(from, i));
};
export const monthGridOf = (dateKey = ui.date) => gridDays(dateKey.slice(0, 7), weekStart());

/** How many days Tag lists below the shown one. */
export const FOLLOWING_DAYS = 3;

/** The range a view needs, one day earlier for what reaches in from the night before. */
export function rangeOf(view: ViewId, date: string): { from: string; to: string } {
  if (view === 'month') {
    const days = monthGridOf(date);
    return { from: addLocalDays(days[0], -1), to: days[days.length - 1] };
  }
  const week = weekDaysOf(date);
  const last = view === 'day' && addLocalDays(date, FOLLOWING_DAYS) > week[6] ? addLocalDays(date, FOLLOWING_DAYS) : week[6];
  return { from: addLocalDays(week[0], -1), to: last };
}

export const nowMinutes = () => { const now = nowFields(); return now.hour * 60 + now.minute; };

/** Loads the entries of the shown range; a later call wins over an earlier one still under way. */
export async function loadRange(): Promise<boolean> {
  const id = ++ui.requestId;
  const { from, to } = rangeOf(ui.view, ui.date);
  try {
    const [entries, holidays] = await Promise.all([
      api.get(`/schedule/entries?from=${from}&to=${to}`),
      api.get(`/calendar/holidays?from=${from}&to=${to}`).catch(() => ({ data: [] })),
    ]);
    // The person may have moved back to a range that was already there: a late answer must not replace it.
    const needed = rangeOf(ui.view, ui.date);
    if (id !== ui.requestId || needed.from < from || needed.to > to) return false;
    ui.entries = entries.data?.entries ?? [];
    ui.index = indexEntries(ui.entries);
    ui.holidays = holidays.data ?? [];
    ui.from = from;
    ui.to = to;
    ui.error = null;
  } catch (error) {
    if (id !== ui.requestId) return false;
    ui.error = error;
  }
  ui.loading = false;
  return true;
}

/** Is everything the view draws already loaded? */
export function covers(view: ViewId, date: string) {
  const { from, to } = rangeOf(view, date);
  return Boolean(ui.from) && ui.from <= from && ui.to >= to;
}

export function resetUi() {
  Object.assign(ui, { date: todayKey(), view: savedView(), dayMode: savedDayMode(), filter: savedFilter(), from: '', to: '', entries: [], index: new Map(), holidays: [], loading: false, error: null });
}
