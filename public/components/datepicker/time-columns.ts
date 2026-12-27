/**
 * Module: date picker - the hour | minute (| AM/PM) columns as plain logic (phase 4, R3)
 * Purpose: values and marks of the columns for an ISO time, and the new time after a pick.
 *          No DOM and no lit-html: test/test-datepicker.js runs it directly.
 */
import { pad2 } from './dates.ts';

type TimePart = 'hour' | 'minute' | 'period';

const timeOf = (iso: string | null | undefined) => {
  const m = /^(\d{2}):(\d{2})$/.exec(iso || '');
  return m ? { h: Number(m[1]), m: Number(m[2]) } : null;
};

/**
 * Values and marks of the columns for an ISO value ('HH:MM' or ''). Minutes in the `step`
 * grid; a minute off the grid (18:07) is added. `focus` is the row that carries the keyboard
 * focus: the mark, without a value the running hour (`nowHour`, 0-23) - the column scrolls
 * there, so the focus must stand there too, not on an invisible 00.
 */
export function timeColumns(iso: string, { use12h = false, step = 5, nowHour = 0 }: { use12h?: boolean, step?: number, nowHour?: number } = {}) {
  const cur = timeOf(iso);
  const minutes: number[] = [];
  for (let m = 0; m < 60; m += Math.max(1, step)) minutes.push(m);
  if (cur && !minutes.includes(cur.m)) minutes.push(cur.m);
  minutes.sort((a, b) => a - b);
  const values: Record<string, number[]> = {
    hour: use12h ? [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] : [...Array(24).keys()],
    minute: minutes,
  };
  const selected: Record<string, number | null> = {
    hour: cur ? (use12h ? (cur.h % 12 || 12) : cur.h) : null,
    minute: cur ? cur.m : null,
  };
  if (use12h) {
    values.period = [0, 1];
    selected.period = cur ? (cur.h >= 12 ? 1 : 0) : null;
  }
  const focus: Record<string, number> = {
    hour: selected.hour ?? (use12h ? (nowHour % 12 || 12) : nowHour),
    minute: selected.minute ?? minutes[0],
  };
  if (use12h) focus.period = selected.period ?? (nowHour >= 12 ? 1 : 0);
  return { parts: Object.keys(values) as TimePart[], values, selected, focus };
}

/**
 * New ISO value after a tap into a column. Without a value the running hour (`nowHour`)
 * and minute 00 are the start.
 */
export function pickTime(iso: string, part: string, value: number, { use12h = false, nowHour = 0 }: { use12h?: boolean, nowHour?: number } = {}) {
  let { h, m } = timeOf(iso) || { h: nowHour, m: 0 };
  if (part === 'hour') h = use12h ? (value % 12) + (h >= 12 ? 12 : 0) : value;
  else if (part === 'minute') m = value;
  else h = (h % 12) + (value ? 12 : 0);
  return `${pad2(h)}:${pad2(m)}`;
}
