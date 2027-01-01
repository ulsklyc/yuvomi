/**
 * Module state of the overview that more than one part writes: the memo of the last full
 * load, the member the page draws for, and the focus intent of the wall.
 *
 * The shapes of the `/dashboard` payload that the today parts read are declared here too:
 * this file has no runtime imports, so every part can import these types without a runtime cycle.
 */
import type { SessionData } from './session/types.ts';
import type { WeatherData } from './weather.ts';
import type { WeatherPrefs } from './widgets.ts';

/** The meal slots of the household (keys of the built-in slots). */
export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

/** A member as the payload's `users` list carries it: name, colours and avatar. */
export interface OverviewMember {
  id: number;
  display_name: string;
  color: string | null;
  avatar_color?: string | null;
  avatar_data?: string | null;
  family_role?: string | null;
}

/** A calendar entry as the payload carries it (`upcomingEvents`, `familyEvents`). */
export interface OverviewEvent {
  id: number | string;
  title: string;
  start_datetime: string;
  end_datetime?: string | null;
  all_day?: boolean | number | null;
  assigned_users?: OverviewMember[] | null;
  /** On an imported occurrence of a birthday (#4030): whom it names, without assigning them. */
  birthday_person_ids?: number[];
  source_calendar_name?: string | null;
  cal_name?: string | null;
  icon?: string | null;
}

/** The priorities a task can carry (server: TASK_PRIORITIES; `none` is the default). */
type TaskPriority = 'urgent' | 'high' | 'medium' | 'low' | 'none';

/** A task as the payload carries it (`tasks`, `urgentTasks`). */
export interface OverviewTask {
  id: number | string;
  title: string;
  priority: TaskPriority;
  status?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  is_routine?: number | boolean | null;
  assigned_users?: OverviewMember[] | null;
}

/** A planned meal as the payload carries it (`todayMeals`). */
export interface OverviewMeal {
  id?: number | string | null;
  meal_type: MealType;
  /** Own start time `HH:MM` and duration (#2676); `null`: the default of the meal type. */
  start_time?: string | null;
  duration_minutes?: number | null;
  title: string;
  cook_user_id?: number | null;
  cook_name?: string | null;
  cook_color?: string | null;
}

/** The shift type of a shift; its clock times are wall-clock 'HH:MM' strings. */
export interface OverviewShiftType {
  id?: number | string | null;
  name?: string | null;
  short_code?: string | null;
  start_time?: string | null;
  end_time?: string | null;
}

/** A shift of the viewer today (`myShiftsToday`). */
export interface OverviewShift {
  shift_type?: OverviewShiftType | null;
  crosses_midnight?: boolean;
  /** The plan of a lesson: a day of lessons of one plan is one row. */
  plan?: { id?: number; category?: string; kind?: string; name?: string } | null;
}

/** The payload of `/dashboard` as far as the overview's today parts read it. */
export interface OverviewData {
  users?: OverviewMember[];
  upcomingEvents?: OverviewEvent[];
  familyEvents?: OverviewEvent[];
  events?: OverviewEvent[];
  tasks?: OverviewTask[];
  urgentTasks?: OverviewTask[];
  todayMeals?: OverviewMeal[];
  meals?: OverviewMeal[] | null;
  myShiftsToday?: OverviewShift[];
  shopping?: { items?: { is_checked?: boolean }[] } | null;
  shoppingLists?: { id: number; name?: string; open_count?: number; openCount?: number; items?: { name?: string; is_checked?: boolean }[] }[];
  shoppingOpenCount?: number | null;
  tasksDoneToday?: number | string | null;
}

/** The overview's memo of its last full load (overview-memo.ts). */
export interface OverviewMemo {
  key: string;
  at: Date;
  day: string;
  lastLoadedAt: Date | null;
  data: SessionData;
  weatherRes: { data: WeatherData | null };
  prefs: WeatherPrefs | null;
}

export const overviewState: {
  overviewMemo: OverviewMemo | null;
  viewer: OverviewMember | null;
  wallFocusIntent: 'enter' | 'leave' | null;
  /** The controller of the build that drew last; the next build aborts it (was `_fabController`). */
  fabController: AbortController | null;
} = { overviewMemo: null, viewer: null, wallFocusIntent: null, fabController: null };
