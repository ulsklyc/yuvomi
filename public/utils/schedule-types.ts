/**
 * Module: the shapes of the schedule API shared beyond the schedule page
 * Purpose: utils/schedule-today.ts and the dashboard tile read the same rows as the page. Types only.
 */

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

/** A resolved entry of a day (GET /schedule/entries, `entries`). */
export interface ScheduleEntry {
  date_key: string;
  user_id: number;
  source: 'pattern' | 'override' | 'extra' | 'plan' | string;
  shift_type?: ShiftType | null;
  shift_type_id?: number | null;
  pattern_id?: number | null;
  pattern_day_id?: number | null;
  override_id?: number | null;
  extra_id?: number | null;
  note?: string | null;
  /** Plan entries (source 'plan'): which lesson of which plan, and what was changed for this date. */
  plan_id?: number;
  plan_item_id?: number;
  plan?: { name: string; category: string; kind: string };
  lesson?: { subject_id: number | null; title: string; label: string | null; room: string | null; teacher: string | null; period: number | null; week_index: number | null };
  cancelled?: boolean;
  change?: Record<string, any> | null;
  original?: Record<string, any> | null;
  counts_as_work?: boolean;
  /** An override or extra with its own times. */
  own_times?: boolean;
  type_times?: { start_time: string | null; end_time: string | null };
  absence?: boolean;
  keep_lessons?: boolean;
  field_values?: Record<string, string>;
  [key: string]: any;
}

/** A row of a person's day (utils/schedule-today.ts dayRows()). */
export interface DayRow {
  entry: ScheduleEntry;
  cont: boolean;
  state: string;
}
