// Holiday or sick: a person, an all-day shift type or free, the first and the last day in a small calendar. It says
// how many planned entries it replaces and writes the whole range in one request (PUT /schedule/overrides/bulk).
import type { ScheduleEntry, ShiftType } from './types.ts';
import { showToast } from '/utils/toast-show.ts';
import { api } from '/api.js';
import { t, formatMonthYear } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText, dateRangeText, dayNumberText } from '/utils/date-format.ts';
import { addLocalDays, parseLocalDateKey, todayKey, weekdayOrder } from '/shared/date.ts';
import { captureModalContext, closeModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { shiftMonth, MAX_BULK_DAYS } from './month-editor-state.ts';
import { canWrite, hasClockTimes, renderSchedulePage, requestReload, scheduleErrorMessage, state, userName, weekdayShortByIndex } from './shared.ts';
import { showPanel, type Panel, type PanelControl } from './panel.ts';
import { changeRange, freshOverrides, overrideOn } from './day-sheet.ts';
import { indexEntries, personDay } from './model.ts';
import { colorStyle, disc, daySummary, dayText } from './parts.ts';
import { people, monthGridOf, weekStart, ui } from './view-state.ts';

export interface AbsenceDraft {
  userId: number;
  /** The all-day shift type, null for "free", undefined until one is chosen (nothing a hurried tap could save). */
  typeId: number | null | undefined;
  month: string;
  from: string | null;
  to: string | null;
  note: string;
  entries: ScheduleEntry[];
  /** The entries of what is shown now are still under way (or failed): nothing is saved from old ones. */
  loading?: boolean;
  /** The number of the latest load; an older answer is ignored. */
  request?: number;
}

/** The kinds offered: the shift types without clock times (vacation, sick, ...), then "free". */
const absenceTypes = (types: ShiftType[] = state.types) => types.filter((type) => !hasClockTimes(type));

export function rangeDates(from: string, to: string): string[] {
  const dates = [];
  for (let day = from; day <= to && dates.length <= MAX_BULK_DAYS; day = addLocalDays(day, 1)) dates.push(day);
  return dates;
}

/** A tap on a day: the first one starts a range, the second ends it (either order), a third starts anew. */
export function pickDay(draft: Pick<AbsenceDraft, 'from' | 'to'>, dateKey: string) {
  if (!draft.from || draft.to) return { from: dateKey, to: null };
  return dateKey < draft.from ? { from: dateKey, to: draft.from } : { from: draft.from, to: dateKey };
}

const dayOf = (draft: AbsenceDraft, dateKey: string) => personDay(indexEntries(draft.entries), dateKey, draft.userId);

/** The days of the range that already carry a planned entry. */
const replacedCount = (draft: AbsenceDraft, dates: string[]) => dates.filter((dateKey) => dayOf(draft, dateKey).main.length > 0).length;

/**
 * The days that lose something entered: field values another shift type has no place for. With a note the range is
 * written by the fill route, which sets this note and no field values on every day.
 */
const lossCount = (userId: number, dates: string[], typeId: number | null, note = '') => dates.filter((dateKey) => {
  const row = overrideOn(userId, dateKey);
  if (!row) return false;
  const values = Object.keys(row.field_values ?? {}).length > 0;
  if (note) return values || Boolean(row.note && row.note !== note);
  return values && (row.shift_type_id ?? null) !== typeId;
}).length;

const kindName = (typeId: number | null | undefined) => (typeId === undefined ? ''
  : typeId === null ? t('schedule.day.freeShort') : state.types.find((type) => Number(type.id) === typeId)?.name ?? '');

async function fetchEntries(draft: AbsenceDraft): Promise<ScheduleEntry[]> {
  const grid = monthGridOf(`${draft.month}-01`);
  // The shown month and the whole chosen range, which may reach beyond it.
  const from = [grid[0], draft.from ?? grid[0]].sort()[0];
  const to = [grid[grid.length - 1], draft.to ?? draft.from ?? grid[0]].sort()[1];
  const result = await api.get(`/schedule/entries?from=${from}&to=${to}&user_id=${draft.userId}`);
  return result.data?.entries ?? [];
}

/**
 * Takes over what was tapped at once, then loads its entries. Taps do not wait for each other, and a late answer
 * never brings an earlier choice back.
 */
async function reload(draft: AbsenceDraft, patch: Partial<AbsenceDraft>, control: PanelControl) {
  if (patch.userId !== undefined && patch.userId !== draft.userId) draft.entries = [];
  Object.assign(draft, patch, { loading: true });
  const request = (draft.request ?? 0) + 1;
  draft.request = request;
  control.refresh();
  let entries: ScheduleEntry[];
  try { entries = await fetchEntries(draft); } catch (error) {
    if (draft.request === request) showToast(scheduleErrorMessage(error), 'danger');
    return;
  }
  if (draft.request !== request) return;
  Object.assign(draft, { entries, loading: false });
  control.refresh();
}

function absenceHtml(draft: AbsenceDraft) {
  const writable = people().filter((person) => canWrite(person.id));
  const chip = (attrs: string, active: boolean, label: string, lead = '') => `<button type="button" class="filter-chip${active ? ' filter-chip--active' : ''}" ${attrs} aria-pressed="${active}">${lead}${esc(label)}</button>`;
  const who = writable.length > 1 ? `<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.owner'))}">${writable.map((person) => chip(`data-panel="person" data-user="${person.id}"`, Number(person.id) === draft.userId, person.display_name, disc(person.id, 20))).join('')}</div>` : '';
  const kinds = [...absenceTypes().map((type) => chip(`data-panel="kind" data-type-id="${type.id}"`, Number(type.id) === draft.typeId, type.name)), chip('data-panel="kind" data-type-id=""', draft.typeId === null, t('schedule.day.freeShort'))].join('');
  const [year, month] = draft.month.split('-').map(Number);
  const head = weekdayOrder(weekStart()).map((index) => `<span class="sv-pick__weekday" aria-hidden="true">${esc(weekdayShortByIndex(index))}</span>`).join('');
  const days = monthGridOf(`${draft.month}-01`).map((dateKey) => {
    const day = dayOf(draft, dateKey);
    const type = daySummary(day).type;
    const inRange = !!draft.from && dateKey >= draft.from && dateKey <= (draft.to ?? draft.from);
    return `<button type="button" class="sv-pick__day${dateKey.slice(0, 7) === draft.month ? '' : ' is-outside'}${inRange ? ' is-picked' : ''}${dateKey === todayKey() ? ' is-today' : ''}" data-panel="day" data-date="${dateKey}" aria-pressed="${inRange}" aria-label="${esc(`${dateText(dateKey, { weekday: true })}: ${dayText(day)}`)}">`
      + `<span aria-hidden="true">${esc(dayNumberText(parseLocalDateKey(dateKey).getDate()))}</span>${type ? `<span class="sv-mark"${colorStyle(type)} aria-hidden="true"></span>` : '<span class="sv-mark sv-mark--none" aria-hidden="true"></span>'}</button>`;
  }).join('');
  const last = draft.to ?? draft.from;
  const dates = draft.from ? rangeDates(draft.from, last!) : [];
  const tooLong = dates.length > MAX_BULK_DAYS;
  const replaced = replacedCount(draft, dates);
  const summary = !draft.from ? t('schedule.views.pickDays')
    : draft.loading ? t('common.loading')
    : tooLong ? t('schedule.views.rangeTooLong', { count: MAX_BULK_DAYS })
      : `${draft.from === last ? dateText(draft.from, { weekday: true }) : dateRangeText(draft.from, last!)} \u00b7 ${t('schedule.views.daysCount', { count: dates.length })} \u00b7 ${replaced ? t('schedule.views.replaces', { count: replaced }) : t('schedule.views.replacesNone')}`;
  return `<div class="sv-absence">${who}<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.shiftType'))}">${kinds}</div>`
    + `<div class="day-sheet__date"><button type="button" class="btn btn--icon btn--ghost" data-panel="month-prev" aria-label="${esc(t('calendar.prevMonth'))}"><i data-lucide="chevron-left" class="sv-flip" aria-hidden="true"></i></button>`
    + `<span aria-live="polite">${esc(formatMonthYear(year, month))}</span>`
    + `<button type="button" class="btn btn--icon btn--ghost" data-panel="month-next" aria-label="${esc(t('calendar.nextMonth'))}"><i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button></div>`
    + `<div class="sv-pick">${head}${days}</div>`
    + `<label class="day-sheet__field"><span class="day-sheet__label">${esc(t('schedule.note'))}</span>`
    + `<input class="form-input" name="absence_note" maxlength="5000" autocomplete="off" value="${esc(draft.note)}"></label>`
    + `<p class="sv-absence__summary" role="status">${esc(summary)}</p>`
    + `<button type="button" class="btn btn--primary" data-panel="submit"${draft.from && !tooLong && !draft.loading && draft.typeId !== undefined ? '' : ' disabled'}>`
    + `${esc(draft.typeId === undefined ? t('schedule.views.chooseKind') : t('schedule.views.enterAs', { type: kindName(draft.typeId) }))}</button></div>`;
}

let writing = false;

async function submit(draft: AbsenceDraft, control: PanelControl) {
  const { userId, typeId, from, loading } = draft;
  if (writing || loading || !from || typeId === undefined || !canWrite(userId)) return;
  const dates = rangeDates(from, draft.to ?? from);
  if (dates.length > MAX_BULK_DAYS) return;
  const note = draft.note.trim();
  writing = true;
  const context = captureModalContext();
  try {
    await freshOverrides(userId, dates);
    const lost = lossCount(userId, dates, typeId, note);
    if (lost && !(await control.confirm(t('schedule.editor.loseDetails', { count: lost }), { confirmLabel: t('schedule.save') }))) return;
    const range = dates.length === 1 ? dateText(dates[0]) : dateRangeText(dates[0], dates[dates.length - 1]);
    await changeRange({
      userId,
      dates,
      typeId,
      note,
      message: t('schedule.views.absenceSaved', { name: userName(userId), type: kindName(typeId), range }),
      refresh: async () => {
        if (control.inSheet) void closeModal({ force: true, context });
        else control.close();
        await requestReload();
        renderSchedulePage();
        refocusAfterRender();
      },
    });
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
  } finally {
    writing = false;
  }
}

export function absencePanel(draft: AbsenceDraft): Panel {
  return {
    title: t('schedule.views.absenceTitle'),
    body: () => absenceHtml(draft),
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      if (writing) return;
      if (action === 'submit') await submit(draft, control);
      else if (action === 'kind') { draft.typeId = button.dataset.typeId ? Number(button.dataset.typeId) : null; control.refresh(); }
      else if (action === 'person') await reload(draft, { userId: Number(button.dataset.user) }, control);
      else if (action === 'month-prev' || action === 'month-next') await reload(draft, { month: shiftMonth(draft.month, action === 'month-prev' ? -1 : 1) }, control);
      else if (action === 'day') await reload(draft, pickDay(draft, button.dataset.date!), control);
    },
    onChange: (event) => { if (event.target?.name === 'absence_note') draft.note = event.target.value; },
  };
}

/** `from` preselects a first day (opened from a day); without it the calendar shows the month the page shows. */
export async function openAbsence({ userId, from = null }: { userId: number; from?: string | null }) {
  const writable = people().filter((person) => canWrite(person.id));
  const chosen = writable.find((person) => Number(person.id) === Number(userId)) ?? writable[0];
  if (!chosen) return;
  const draft: AbsenceDraft = { userId: Number(chosen.id), typeId: undefined, month: (from ?? ui.date).slice(0, 7), from, to: null, note: '', entries: [] };
  try { draft.entries = await fetchEntries(draft); } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); return; }
  showPanel(absencePanel(draft));
}
