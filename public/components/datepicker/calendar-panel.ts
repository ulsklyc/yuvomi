/**
 * Module: date picker - the calendar sheet of the popover (phase 4, R3)
 * Purpose: the month the sheet shows, its grid and its keys. The element (index.ts) opens the
 *          sheet per field and hands over what the sheet may not own itself: the field's
 *          value, its bounds, choosing a day and placing the popover again.
 * Dependencies: /i18n.js (locale, week start), /shared/date.ts, /utils/content-swap.ts,
 *          /utils/lit-draw.ts, ./dates.ts, ./templates.ts.
 */
import { getLocale, getWeekStart } from '/i18n.js';
import { todayKey, weekStartIndex } from '/shared/date.ts';
import { swapContent } from '/utils/content-swap.ts';
import { draw } from '/utils/lit-draw.ts';
import { isoOf, parseIso, monthLabel, weekdayLabels, monthDays } from './dates.ts';
import { calendarTemplate, daysTemplate } from './templates.ts';

/** What the sheet reads from and hands back to the field it was opened for. */
export interface CalendarContext {
  /** The field's canonical ISO day, read on every paint. */
  iso: () => string;
  min: () => string | null;
  max: () => string | null;
  rtl: boolean;
  /** A finished choice (day, Today, Clear): set the field, close the sheet. */
  pick: (iso: string) => void;
  /** Only on a sheet a finger opened. */
  onTypeIn: (() => void) | null;
  /** The popover changed its height: place it at the trigger again. */
  reposition: () => void;
}

// The day the grid marks as "today" follows the DISPLAY ZONE. The browser's wall clock is no
// good for that: on a device in another zone the ring would stand one day off - on exactly
// the day someone looks because they want to know which day it is (#829, follow-up #851). The
// rest of the grid stays browser wall clock: plain calendar fields without a time, and
// `parseLocalDateKey`/`isoOf` form a pair there.
function todayIso() {
  return todayKey();
}

export class CalendarPanel {
  /** The month the calendar shows. */
  year = 0;
  month = 0;
  /** Read once per open: head and grid share the same value. */
  weekStart = 1;
  weekdays: string[] = [];
  el: HTMLElement | null = null;
  ctx: CalendarContext | null = null;

  open(el: HTMLElement, ctx: CalendarContext) {
    this.el = el;
    this.ctx = ctx;
    const base = parseIso(ctx.iso()) || parseIso(todayIso())!;
    this.year = base.y;
    this.month = base.m;
    // Read per open: head and grid share the same value, also if the week start was changed
    // in between.
    this.weekStart = weekStartIndex(getWeekStart());
    this.weekdays = weekdayLabels(getLocale(), this.weekStart);
    draw(el, calendarTemplate({
      rtl: ctx.rtl,
      weekdays: this.weekdays,
      onPrev: () => this.shift(-1),
      onNext: () => this.shift(1),
      onToday: () => ctx.pick(todayIso()),
      onClear: () => ctx.pick(''),
      // ONCE per popover, not per month: the grid survives every paint() (only its days are
      // replaced). Bound there, every month change collected one more listener - after two
      // changes an arrow jumped three days, page down three months.
      onGridKey: (e) => this.gridKeys(e),
      onTypeIn: ctx.onTypeIn,
    }), 'replace', { icons: false });
    this.paint();
  }

  /** Mirror what is typed into the open sheet: the calendar jumps to the month of the day. */
  follow() {
    const p = parseIso(this.ctx?.iso());
    if (p && (p.y !== this.year || p.m !== this.month)) {
      this.year = p.y;
      this.month = p.m;
    }
    this.paint();
  }

  /** Label and days of the shown month; the grid element itself stays. */
  paint() {
    const { el, ctx } = this;
    if (!el || !ctx) return;
    const label = el.querySelector('.ydp-cal__label');
    if (label) label.textContent = monthLabel(getLocale(), this.year, this.month);
    const grid = el.querySelector('.ydp-cal__days');
    if (!grid) return;
    const days = monthDays({
      year: this.year, month: this.month, weekStart: this.weekStart ?? 1,
      selected: ctx.iso(), today: todayIso(), min: ctx.min(), max: ctx.max(),
    });
    draw(grid, daysTemplate(days, (iso) => ctx.pick(iso)), 'replace', { icons: false });
  }

  shift(delta: number) {
    let m = this.month + delta;
    let y = this.year;
    if (m < 0) { m = 11; y -= 1; }
    if (m > 11) { m = 0; y += 1; }
    this.month = m;
    this.year = y;
    this.swap(delta);
    this.ctx?.reposition();
  }

  /* THE MONTH CHANGES AS IN THE CALENDAR AND THE BUDGET (R17, motion): the day grid comes in
   * from the side one pages to (utils/content-swap.ts, mirrored in RTL). Swapped
   * synchronously and first - the focus the caller sets afterwards already hits the new
   * days. Head and weekdays stand; only `.ydp-cal__days` moves. */
  swap(direction: number) {
    swapContent(this.el?.querySelector('.ydp-cal__days'), () => this.paint(), { direction });
  }

  gridKeys(e: KeyboardEvent) {
    const grid = e.currentTarget as HTMLElement;
    const cur = document.activeElement as HTMLElement | null;
    if (!cur?.dataset?.iso) return;
    const step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key];
    if (step != null) {
      e.preventDefault();
      const p = parseIso(cur.dataset.iso)!;
      const d = new Date(p.y, p.m, p.d + step);
      const iso = isoOf(d.getFullYear(), d.getMonth(), d.getDate());
      if (d.getFullYear() !== this.year || d.getMonth() !== this.month) {
        this.year = d.getFullYear();
        this.month = d.getMonth();
        this.swap(Math.sign(step));
        this.ctx?.reposition();
      }
      const target = grid.querySelector<HTMLButtonElement>(`[data-iso="${iso}"]`);
      if (target && !target.disabled) {
        grid.querySelectorAll<HTMLElement>('[tabindex="0"]').forEach((b) => { b.tabIndex = -1; });
        target.tabIndex = 0;
        target.focus();
      }
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      this.shift(e.key === 'PageUp' ? -1 : 1);
      grid.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    }
  }
}
