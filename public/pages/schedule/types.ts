/**
 * Types of the schedule page: the rows the schedule API answers with and the page state.
 * Rows follow the answers of server/routes/schedule.js and schedule-extras.js (tables in
 * server/migrations/baseline.sql, entries from server/services/schedule.js#scheduleData);
 * the fields the page reads are named, the rest stays open.
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import type { action } from './actions.ts';
import type { makeSortable } from '/utils/sortable.ts';

/** The options of `makeSortable`: the JSDoc there hangs on the parameter `opts`, not on the pattern (as tasks/types.ts). */
export type SortableOptions = Parameters<typeof makeSortable>[1] & {
  handle?: string;
  onEnd?: (evt: any) => unknown;
};

/** A household member as GET /auth/users and GET /schedule/household-members answer. */
export interface SchedulePerson {
  id: number;
  display_name: string;
  avatar_color?: string | null;
  avatar_data?: string | null;
  [key: string]: any;
}

/** A custom field attached to a shift type (GET /schedule/shift-types, `fields`). */
export interface ShiftTypeField {
  id: number;
  name: string;
  position?: number;
  show_in_overlay?: number | boolean;
  [key: string]: any;
}

/** A shift type (GET /schedule/shift-types). */
export interface ShiftType {
  id: number;
  name: string;
  short_code?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  color?: string | null;
  icon?: string | null;
  created_by?: number | null;
  fields?: ShiftTypeField[];
  [key: string]: any;
}

/** A household-wide custom field (GET /schedule/custom-fields). */
export interface CustomField {
  id: number;
  name: string;
  created_by?: number | null;
  [key: string]: any;
}

/** One day of a pattern cycle (GET /schedule/patterns/:id/days). */
export interface PatternDay {
  id?: number;
  position: number;
  shift_type_id: number | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** A rotation pattern (GET /schedule/patterns), with its days as load() joins them. */
export interface SchedulePattern {
  id: number;
  user_id: number;
  name: string;
  anchor_date: string;
  cycle_length: number;
  valid_from?: string | null;
  valid_until?: string | null;
  is_active?: number | boolean;
  days?: PatternDay[];
  [key: string]: any;
}

/** One entry of a per-day override (GET /schedule/overrides, `entries`). */
export interface ScheduleOverrideEntry {
  id?: number;
  override_id?: number;
  position?: number;
  shift_type_id: number;
  start_time?: string | null;
  end_time?: string | null;
}

/** A one-day replacement (GET /schedule/overrides). */
export interface ScheduleOverride {
  id: number;
  user_id: number;
  date_key: string;
  shift_type_id: number | null;
  entries?: ScheduleOverrideEntry[];
  note?: string | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** An extra shift next to the plan (GET /schedule/extras). */
export interface ScheduleExtra {
  id: number;
  user_id: number;
  date_key: string;
  shift_type_id: number;
  note?: string | null;
  reminder_offset_minutes?: number | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** A resolved entry of a day (GET /schedule/entries, `entries`). */
export interface ScheduleEntry {
  date_key: string;
  user_id: number;
  source: 'pattern' | 'override' | 'extra' | string;
  shift_type?: ShiftType | null;
  shift_type_id?: number | null;
  pattern_id?: number | null;
  pattern_day_id?: number | null;
  override_id?: number | null;
  override_entry_id?: number | null;
  extra_id?: number | null;
  note?: string | null;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** The data of the page as load() sets it. */
interface SchedulePageState {
  users: SchedulePerson[];
  types: ShiftType[];
  customFields: CustomField[];
  patterns: SchedulePattern[];
  overrides: ScheduleOverride[];
  extras: ScheduleExtra[];
  entries: ScheduleEntry[];
  warnings: any[];
  reminderOffsetMinutes: number | null;
  weeklyHours: number | null;
  overtimeEnabled: boolean;
  hiddenTemplates: string[];
  weekStartPref?: string | null;
}

/** The statistics tab: owner, range and the entries it last fetched. */
interface ScheduleStatistics {
  userId: number | null;
  range: string;
  monthFrom: string;
  monthTo: string;
  from: string;
  to: string;
  entries: ScheduleEntry[];
  bounds: { from: string; to: string } | null;
  loading: boolean;
  error: any;
}

/** The comparison tab: who is shown, which week, and what it fetched. */
export interface ScheduleOverview {
  people: SchedulePerson[];
  selectedIds: number[];
  weekCursor: string;
  viewMode: 'week' | 'day' | string;
  entries: ScheduleEntry[];
  holidays: any[];
  loading: boolean;
  error: any;
}

/** The former module lets of schedule.js (state.ts `scheduleMod`). */
export interface ScheduleModuleState {
  root: HTMLElement | undefined;
  scheduleFab: HTMLElement | null;
  scheduleTablist: { sync(view: string): void; [key: string]: any } | null;
  currentUserId: number | null;
  canManageOthers: boolean;
  activeView: string;
  loadFailed: boolean;
  initialViewDecided: boolean;
  state: SchedulePageState;
  statistics: ScheduleStatistics;
  statisticsRequestId: number;
  overviewRequestId: number;
  overview: ScheduleOverview;
  pendingTabDirection: number | null;
  overviewAlignPending: boolean;
  renderedView: string | null;
  formFieldSeq: number;
}

/** The calls from a lower part up into a higher one (state.ts `scheduleHooks`, set by index.ts). */
export interface ScheduleHooks {
  /** index.ts renderPage(): draws the active tab again. */
  renderPage: (() => void) | null;
  /** index.ts reloadAfterWrite(): loads the page data and the comparison week again. */
  reloadAfterWrite: (() => Promise<void>) | null;
  action: typeof action | null;
}
