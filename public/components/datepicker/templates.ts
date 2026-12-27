/**
 * Module: date picker - the markup of the fields and the popover (phase 4, R3)
 * Purpose: lit-html templates of `<yuvomi-datepicker>`: the typed field with its hidden native
 *          input and its trigger, the month grid and the time columns of the popover. Events
 *          are bound here; the element (index.ts) owns the state and draws again on a change.
 * Dependencies: lit-html, /i18n.js.
 */
import { html, nothing, type TemplateResult } from 'lit-html';
import { t } from '/i18n.js';
import type { CalendarDay } from './dates.ts';

/**
 * Small Lucide-like inline icons: the popover lives in the top layer outside the page, and
 * inline SVG is sturdier there than `data-lucide` plus createIcons.
 */
const ICON = {
  calendar: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>`,
  clock: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
  prev: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>`,
  next: html`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>`,
};

export type SubKind = 'date' | 'time';

export interface FieldOptions {
  kind: SubKind;
  placeholder: string;
  /** Accessible name of the inner field; the host carries the id but is not labelable. */
  label: string;
  /** Passed on to the inner field (an error or hint region). */
  describedBy: string | null;
}

/** One typed field with its hidden native input and the trigger of the popover. */
function fieldTemplate({ kind, placeholder, label, describedBy }: FieldOptions) {
  const isDate = kind === 'date';
  return html`
    <div class="ydp__sub ydp__sub--${kind}">
      <input type="text" class="form-input ydp__input" autocomplete="off"
             inputmode="text" placeholder="${placeholder}"
             aria-invalid="false" aria-label="${label || nothing}" aria-describedby="${describedBy || nothing}">
      <input type="${isDate ? 'date' : 'time'}" class="ydp__native" tabindex="-1" aria-hidden="true">
      <button type="button" class="ydp__trigger" aria-haspopup="dialog"
              aria-expanded="false" aria-label="${isDate ? t('datepicker.openCalendar') : t('datepicker.openTimePicker')}">${isDate ? ICON.calendar : ICON.clock}</button>
    </div>`;
}

export function fieldsTemplate(fields: FieldOptions[]) {
  return html`<div class="ydp__fields">${fields.map(fieldTemplate)}</div>`;
}

/** "Type in", only in a popover opened by a finger: there it is the way to the keyboard (#2671). */
function typeInButton(onTypeIn: () => void) {
  return html`<button type="button" class="ydp-textbtn ydp-textbtn--type ydp-type" @click=${onTypeIn}>${t('datepicker.typeIn')}</button>`;
}


export interface CalendarView {
  rtl: boolean;
  weekdays: string[];
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onClear: () => void;
  onGridKey: (e: KeyboardEvent) => void;
  /** Set when a finger opened the popover. */
  onTypeIn: (() => void) | null;
}

/** One day of the grid; the arrow keys move the tab stop by hand afterwards (calendar-panel.ts, gridKeys). */
function dayButton(day: CalendarDay, onPick: (iso: string) => void) {
  const cls = `ydp-cal__day${day.outside ? ' is-outside' : ''}${day.today ? ' is-today' : ''}`;
  return html`<button type="button" class="${cls}" data-iso="${day.iso}" role="gridcell"
    tabindex="${day.tabStop ? '0' : '-1'}" aria-selected="${day.selected ? 'true' : nothing}"
    ?disabled=${day.disabled} @click=${() => onPick(day.iso)}>${String(day.day)}</button>`;
}

/** The 42 days of one month: drawn into `.ydp-cal__days`, which outlives every month change. */
export function daysTemplate(days: CalendarDay[], onPick: (iso: string) => void): TemplateResult {
  return html`${days.map((day) => dayButton(day, onPick))}`;
}

/**
 * The frame of the calendar. Label and day grid stay empty: they are filled per month
 * (calendar-panel.ts, paint), and the grid element itself stays, so the month swap animates the
 * element the focus is in (utils/content-swap.ts).
 */
export function calendarTemplate(view: CalendarView): TemplateResult {
  return html`
    <div class="ydp-cal">
      <div class="ydp-cal__head">
        <button type="button" class="ydp-navbtn ydp-nav-prev" aria-label="${t('datepicker.previousMonth')}" @click=${view.onPrev}>${view.rtl ? ICON.next : ICON.prev}</button>
        <span class="ydp-cal__label" aria-live="polite"></span>
        <button type="button" class="ydp-navbtn ydp-nav-next" aria-label="${t('datepicker.nextMonth')}" @click=${view.onNext}>${view.rtl ? ICON.prev : ICON.next}</button>
      </div>
      <div class="ydp-cal__grid ydp-cal__weekdays" aria-hidden="true">${view.weekdays.map((w) => html`<span class="ydp-cal__wd">${w}</span>`)}</div>
      <div class="ydp-cal__grid ydp-cal__days" role="grid" @keydown=${view.onGridKey}></div>
      <div class="ydp-cal__foot">
        <button type="button" class="ydp-textbtn ydp-textbtn--today ydp-today" @click=${view.onToday}>${t('datepicker.today')}</button>
        <button type="button" class="ydp-textbtn ydp-textbtn--clear ydp-clear" @click=${view.onClear}>${t('datepicker.clear')}</button>
        ${view.onTypeIn ? typeInButton(view.onTypeIn) : nothing}
      </div>
    </div>`;
}

export interface TimeOption { value: number; label: string; selected: boolean; tabStop: boolean }
interface TimeColumn { part: string; name: string }

export interface TimeView {
  columns: TimeColumn[];
  onPick: (part: string, value: number) => void;
  onListKey: (e: KeyboardEvent, list: HTMLElement) => void;
  onTypeIn: (() => void) | null;
}

function timeColumn(col: TimeColumn, view: TimeView) {
  const onClick = (e: Event) => {
    const opt = (e.target as Element).closest<HTMLElement>('.ydp-time__opt');
    if (opt) view.onPick(col.part, Number(opt.dataset.value));
  };
  return html`
    <div class="ydp-time__col">
      <span class="ydp-time__head" aria-hidden="true">${col.name}</span>
      <div class="ydp-time__list" role="listbox" data-part="${col.part}" aria-label="${col.name}"
           @click=${onClick} @keydown=${(e: KeyboardEvent) => view.onListKey(e, e.currentTarget as HTMLElement)}></div>
    </div>`;
}

/** The frame of the time columns; the rows are drawn per value into each list (optionsTemplate). */
export function timeTemplate(view: TimeView): TemplateResult {
  return html`<div class="ydp-time">${view.columns.map((col) => timeColumn(col, view))}</div>${view.onTypeIn ? html`<div class="ydp-time__foot">${typeInButton(view.onTypeIn)}</div>` : nothing}`;
}

/** The rows of one time column. */
export function optionsTemplate(options: TimeOption[]): TemplateResult {
  return html`${options.map((opt) => html`<button type="button" class="ydp-time__opt" role="option" data-value="${String(opt.value)}" tabindex="${opt.tabStop ? '0' : '-1'}" aria-selected="${opt.selected ? 'true' : nothing}">${opt.label}</button>`)}`;
}
