/**
 * Module: date picker - the time columns of the popover (phase 4, R3)
 * Purpose: hour and minute side by side (in the 12h format with AM/PM), instead of ONE list of
 *          all times in a 15-minute grid (96 rows, 18:05 did not exist). Tapping sets, the
 *          position in the column does not: a wheel that reads the value in the middle changed
 *          while scrolling past and would need `scrollend` (Safari only from 26.2). The hour
 *          leaves the sheet open, the minute closes it. Minutes in the `step` grid (default 5);
 *          a typed minute off the grid (18:07) stands marked as a row of its own. Column names
 *          from Intl, like weekdays and months: no locale keys.
 * Dependencies: /i18n.js (locale, time format), /shared/timezone.ts, /utils/lit-draw.ts,
 *          ./dates.ts, ./time-columns.ts, ./templates.ts.
 */
import { getLocale, getTimeFormat } from '/i18n.js';
import { nowFields } from '/shared/timezone.ts';
import { draw } from '/utils/lit-draw.ts';
import { pad2 } from './dates.ts';
import { timeColumns, pickTime } from './time-columns.ts';
import { timeTemplate, optionsTemplate, type TimeOption } from './templates.ts';

/** What the columns read from and hand back to the field they were opened for. */
export interface TimeContext {
  /** The field's canonical ISO time, read on every sync. */
  iso: () => string;
  /** The minute grid (the `step` attribute, default 5). */
  step: () => number;
  /** Set the field (emits input + change). */
  set: (iso: string) => void;
  /** A finished choice (the minute): close the sheet. */
  done: () => void;
  /** Only on a sheet a finger opened. */
  onTypeIn: (() => void) | null;
}

export function drawTime(el: HTMLElement, ctx: TimeContext) {
  const locale = getLocale();
  // Intl gives the form for a sentence ("hour", "heure"); as a column head with a capital
  // like formatMonthYear().
  const fieldName = (field: 'hour' | 'minute' | 'dayPeriod', fallback: string) => {
    let name = fallback;
    try { name = new Intl.DisplayNames(locale, { type: 'dateTimeField' }).of(field) || fallback; }
    catch { /* older browser: fall back */ }
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  };
  const parts = timeColumns('', { use12h: getTimeFormat() === '12h' }).parts;
  const names: Record<string, string> = { hour: fieldName('hour', 'h'), minute: fieldName('minute', 'min'), period: fieldName('dayPeriod', 'AM/PM') };
  draw(el, timeTemplate({
    columns: parts.map((part) => ({ part, name: names[part] })),
    onPick: (part, value) => pickPart(el, ctx, part, value),
    onListKey: (e, list) => listKeys(e, list),
    onTypeIn: ctx.onTypeIn,
  }), 'replace', { icons: false });
  syncTime(el, ctx);
}

// Options and marks from the field's value - on open and after every key in the field:
// whoever types "18" sees the hour column on 18. Only the rows are replaced; the lists and
// their listeners stay.
export function syncTime(el: HTMLElement, ctx: TimeContext) {
  const use12h = getTimeFormat() === '12h';
  // The running hour IN THE HOUSEHOLD (display zone), not the device's clock.
  const { values, selected: sel, focus } = timeColumns(ctx.iso(), {
    use12h, step: ctx.step(), nowHour: nowFields()?.hour ?? 0,
  });
  const label = (part: string, v: number) => (part === 'period' ? (v ? 'PM' : 'AM')
    : part === 'hour' && use12h ? String(v) : pad2(v));
  el.querySelectorAll<HTMLElement>('.ydp-time__list').forEach((list) => {
    const part = list.dataset.part || '';
    const hadFocus = list.contains(document.activeElement);
    // The focus row (the mark, without a value the running hour) carries the tab stop; with
    // no such row, the first one. Without a value nothing is selected.
    const hasFocusRow = values[part].includes(focus[part]);
    const options: TimeOption[] = values[part].map((v, i) => ({
      value: v,
      label: label(part, v),
      selected: v === sel[part],
      tabStop: hasFocusRow ? v === focus[part] : i === 0,
    }));
    draw(list, optionsTemplate(options), 'replace', { icons: false });
    // The tab-stop row stands in the middle of its column, without moving the page
    // (scrollIntoView rolled the dialog underneath as well).
    const target = list.querySelector<HTMLElement>('[tabindex="0"]');
    if (hadFocus) target?.focus({ preventScroll: true });
    if (target) list.scrollTop = target.offsetTop - (list.clientHeight - target.offsetHeight) / 2;
  });
}

function pickPart(el: HTMLElement, ctx: TimeContext, part: string, value: number) {
  const iso = pickTime(ctx.iso(), part, value, {
    use12h: getTimeFormat() === '12h', nowHour: nowFields()?.hour ?? 0,
  });
  ctx.set(iso);
  if (part === 'minute') { ctx.done(); return; }
  syncTime(el, ctx);
}

function listKeys(e: KeyboardEvent, list: HTMLElement) {
  const cur = document.activeElement as HTMLElement | null;
  if (!cur?.classList.contains('ydp-time__opt')) return;
  let next: Element | null = null;
  if (e.key === 'ArrowDown') next = cur.nextElementSibling;
  else if (e.key === 'ArrowUp') next = cur.previousElementSibling;
  else if (e.key === 'Home') next = list.firstElementChild;
  else if (e.key === 'End') next = list.lastElementChild;
  const target = next as HTMLElement | null;
  if (target) {
    e.preventDefault();
    cur.tabIndex = -1;
    target.tabIndex = 0;
    target.focus();
    target.scrollIntoView({ block: 'nearest' });
  }
}
