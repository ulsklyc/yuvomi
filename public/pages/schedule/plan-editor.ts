// The editor of one plan, a page of its own: the lesson grid (timetable) or the list of appointments (own times),
// with their sheets. Everything is a draft until "Done"; leaving with changes asks.
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import type { ScheduleView, UiEvent, ViewActivation } from './types.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { showToast } from '/utils/toast-show.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { setLeaveGuard } from '/utils/leave-guard.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { navigate } from '/shell/navigation.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { confirmModal } from '/components/modal/index.ts';
import { safeHexColor, USER_COLOR_DEFAULT } from '/utils/color.ts';
import { categoryName } from '/utils/schedule-plan.ts';
import { scheduleRouteForView } from '/utils/schedule-tabs.ts';
import {
  canWrite, currentUserId, readOnly, renderSchedulePage, requestReload, scheduleErrorMessage, userName, weekdayLongByIndex, weekdayShortByIndex,
} from './shared.ts';
import { showPanel, dropRailPanel, mayDropPanel, panelHasInput, panelHost, type Panel, type PanelControl } from './panel.ts';
import { draftFor, draftKey, dropDraft, storeDraft, type PlanDraft } from './plan-drafts.ts';
import { isoWeek } from './model.ts';
import {
  appointments, blankItem, cellItem, copyWeekA, fromChoices, gridWeekdays, isChanged, itemsBeyondWeeks, 
  lessonsBeyondPeriods, mondayOf, needsFrom, nextPeriod, periodsFrom, setAppointment, setCell, setCellRoom, setPeriods,
  setWeeks, shiftWeeks, weekIndexOf, scheduleChanged, seriesOf, weekLetter, MAX_BLOCKS, MAX_PERIODS, MAX_WEEKS, PERIOD_PRESETS,
  type Appointment, type AppointmentDraft, type Block, type Period, type Plan,
} from './plan-model.ts';
import {
  conflictOf, conflictSeries, createPlan, loadPlanData, mergeAndSave, planData, reasonOf, removePlan, subjectById, subjectsOf, updatePlan,
  copySubjects, plansOf, type Saved,
} from './plan-store.ts';
import { subjectFormPanel, subjectListPanel } from './subjects.ts';
import { offerToClear } from './plan-hidden.ts';
import { carryChanges, planChanges, type PlanChange } from './plan-merge.ts';
import { fitWords } from './parts.ts';
import { choosePlanPerson, repeatText } from './plan-people.ts';

interface Session {
  /** The stored plan the draft started from; for a new one the template. */
  before: Plan;
  plan: Plan;
  isNew: boolean;
  /** The week of the rotation shown in the grid. */
  week: number;
  saturday: boolean;
  sunday: boolean;
  cell: { weekday: number; period: number } | null;
  saving: boolean;
  /** Where the unsaved draft is kept, and whether it has been. */
  key: string;
  stored: boolean;
  /** The subject whose choice just moved the picker on, and when. */
  moved?: { id: number; at: number };
  /** A create whose answer may not have arrived: its key and what was sent. */
  attempt?: { key: string; plan: Plan };
}

/** A second tap on the same subject this soon after the picker moved on is the double tap, not the next lesson. */
const DOUBLE_TAP_MS = 350;

let session: Session | null = null;
let dropGuard: (() => void) | null = null;

const editorSession = () => session;

/** A copy the editor may change without touching the loaded plan. */
const copyOf = (plan: Plan): Plan => structuredClone(plan);

function startSession(plan: Plan, { isNew = false, today = todayKey() }: { isNew?: boolean; today?: string } = {}): Session {
  // The list shows this person when the editor closes, however it was opened.
  choosePlanPerson(Number(plan.user_id));
  session = {
    before: copyOf(plan), plan: copyOf(plan), isNew,
    week: plan.weeks > 1 ? weekIndexOf(plan, today) : 0,
    saturday: false, sunday: false, cell: null, saving: false,
    key: draftKey(currentUserId, plan), stored: false,
  };
  return session;
}

export function openEditor(plan: Plan, options: { isNew?: boolean } = {}) {
  const draft = options.isNew ? null : draftFor(currentUserId, plan);
  if (draft) { openDraftQuestion(plan, draft); return; }
  startSession(plan, options);
  void navigate(scheduleRouteForView('plan'));
}

/** Takes up a draft that was never saved. A plan changed elsewhere meanwhile asks on saving, as ever. */
export function resumeDraft(draft: PlanDraft) {
  const own = startSession(draft.before, { isNew: draft.isNew });
  Object.assign(own, { plan: copyOf(draft.plan), week: draft.week, saturday: draft.saturday, sunday: draft.sunday, key: draft.key, stored: true, attempt: draft.attempt });
  void navigate(scheduleRouteForView('plan'));
}

function openDraftQuestion(plan: Plan, draft: PlanDraft) {
  showPanel({
    title: t('schedule.plans.draftTitle'),
    body: () => `<div class="sp-sheet"><p>${esc(t('schedule.plans.draftText', { name: draft.plan.name }))}</p>`
      + `<button type="button" class="btn btn--primary" data-panel="resume">${esc(t('schedule.plans.draftResume'))}</button>`
      + `<button type="button" class="btn btn--danger-outline" data-panel="drop">${esc(t('schedule.plans.draftDiscard'))}</button></div>`,
    onClick: (button, control) => {
      const action = button.dataset.panel;
      if (action !== 'resume' && action !== 'drop') return;
      control.close();
      if (action === 'resume') { resumeDraft(draft); return; }
      dropDraft(draft.key);
      openEditor(plan);
    },
  });
}

/** Keeps the draft while it differs from the stored plan; an undone change takes it away again. */
function keep() {
  if (!session || !writable()) return;
  const { key, before, plan, isNew, week, saturday, sunday, attempt } = session;
  if (isDirty() || attempt) { storeDraft({ key, before, plan, isNew, week, saturday, sunday, attempt }); session.stored = true; }
  else if (session.stored) { dropDraft(key); session.stored = false; }
}

/** The draft was saved or thrown away. */
const forgetDraft = () => { if (session?.stored) dropDraft(session.key); };

const isDirty = () => session !== null && isChanged(session.before, session.plan);

const writable = () => session !== null && !readOnly() && canWrite(session.plan.user_id);

function endSession() {
  dropGuard?.();
  dropGuard = null;
  window.removeEventListener?.('beforeunload', beforeUnload);
  session = null;
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (isDirty()) event.preventDefault();
}

function confirmDiscard() {
  return confirmModal(t('modal.unsavedChanges'), { detail: t('schedule.plans.discardDetail'), confirmLabel: t('modal.discardChanges'), danger: true });
}

function guard() {
  dropGuard?.();
  dropGuard = setLeaveGuard(async () => {
    if ((isDirty() || panelHasInput()) && !(await confirmDiscard())) return false;
    forgetDraft();
    endSession();
    return true;
  });
  window.addEventListener?.('beforeunload', beforeUnload);
}

/** Back to the list; the draft is gone. */
async function leave() {
  forgetDraft();
  endSession();
  dropRailPanel();
  await navigate(scheduleRouteForView('plans'));
}

/** Takes a changed draft and draws it. */
function change(plan: Plan) {
  if (!session) return;
  session.plan = plan;
  renderSchedulePage();
}

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

/** ISO weekday (1 = Monday) to the names, which count from Sunday. */
const dayShort = (weekday: number) => weekdayShortByIndex(weekday % 7);
const dayLong = (weekday: number) => weekdayLongByIndex(weekday % 7);

const colorOfSubject = (id: number | null, own?: string | null) => safeHexColor(own ?? subjectById(id)?.color, USER_COLOR_DEFAULT);

const row = (action: string, label: string, value = '', can = true) => `<button type="button" class="sp-row" data-action="${action}"${can ? '' : ' disabled'}><span>${esc(label)}</span>`
  + `<span class="sp-row__end">${esc(value)}<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></span></button>`;

const switchRow = (key: string, label: string, checked: boolean, disabled: boolean) =>
  toggleRowHtml({ label, checked, disabled, control: 'switch', className: 'sp-switch', attrs: { 'data-plan-switch': key } });

function validityText(plan: Plan) {
  if (plan.blocks.length) return t('schedule.plans.blockCount', { count: plan.blocks.length });
  if (!plan.valid_from && !plan.valid_until) return t('schedule.plans.always');
  if (!plan.valid_until) return t('schedule.plans.fromDate', { date: dateText(plan.valid_from!) });
  if (!plan.valid_from) return t('schedule.plans.untilDate', { date: dateText(plan.valid_until) });
  return `${dateText(plan.valid_from)} \u2013 ${dateText(plan.valid_until)}`;
}

/** Says when a pause cannot work: the household has no holidays set up. */
function holidayNoteHtml(plan: Plan, holidays = planData.holidays) {
  const missing = (plan.pause_school_holidays && !holidays.school) || (plan.pause_public_holidays && !holidays.public);
  if (!missing) return '';
  return `<div class="sp-warning" role="status"><p>${esc(t('schedule.plans.holidaysOffHint'))}</p>`
    + `<button type="button" class="btn btn--secondary btn--sm" data-action="plan-holiday-settings">${esc(t('schedule.plans.holidaysLink'))}</button></div>`;
}

function cellHtml(plan: Plan, week: number, weekday: number, period: number, can: boolean, selected: boolean) {
  const item = cellItem(plan, week, weekday, period);
  const subject = item ? subjectById(item.subject_id) : null;
  const name = item ? (item.title ?? subject?.name ?? '') : '';
  const room = item ? (item.room ?? subject?.room ?? '') : '';
  const own = Boolean(item?.room);
  const label = [t('schedule.plans.cellName', { day: dayLong(weekday), period }), item ? name : t('schedule.day.freeShort'), room, own ? t('schedule.plans.ownRoom') : ''].filter(Boolean).join(', ');
  const style = item ? ` style="--shift-color:${esc(colorOfSubject(item.subject_id, item.color))}"` : '';
  const body = item
    ? `<span class="sv-word sp-cell__name" data-long="${esc(name)}" data-short="${esc(subject?.short_name || name)}">${esc(name)}</span><span class="sp-cell__room${own ? ' sp-cell__room--own' : ''}">${esc(room)}</span>`
    : (can ? '<span class="sp-cell__add" aria-hidden="true">+</span>' : '');
  return `<button type="button" class="sp-cell${item ? ' sv-shift' : ' sp-cell--free'}${selected ? ' is-selected' : ''}"${style} data-action="plan-cell" data-day="${weekday}" data-period="${period}" aria-label="${esc(label)}" aria-pressed="${selected}"${can ? '' : ' disabled'}>${body}</button>`;
}

function weekBarHtml(state: Session, can: boolean, today: string) {
  const { plan, week } = state;
  if (plan.weeks < 2) return '';
  const tabs = Array.from({ length: plan.weeks }, (_, index) => {
    const letter = weekLetter(index);
    return `<button type="button" class="segmented__item${index === week ? ' is-active' : ''}" data-action="plan-week" data-week="${index}" aria-pressed="${index === week}" aria-label="${esc(t('schedule.plans.weekN', { letter }))}">${esc(plan.weeks > 3 ? letter : t('schedule.plans.weekN', { letter }))}</button>`;
  }).join('');
  const copy = can && week > 0 && plan.kind === 'timetable' ? `<button type="button" class="btn btn--ghost btn--sm" data-action="plan-copy-week">${esc(t('schedule.plans.copyA'))}</button>` : '';
  const now = `<p class="sp-hint">${esc(t('schedule.plans.thisWeekIs', { week: isoWeek(today), letter: weekLetter(weekIndexOf(plan, today)) }))} `
    + (can ? `<button type="button" class="sp-link" data-action="plan-shift-weeks">${esc(t(plan.weeks === 2 ? 'schedule.plans.swap' : 'schedule.plans.rotate'))}</button>` : '') + '</p>';
  return `<div class="sp-weeks"><div class="segmented" role="group" aria-label="${esc(t('schedule.plans.repeats'))}">${tabs}</div>${copy}</div>${now}`;
}

function gridHtml(state: Session, can: boolean) {
  const { plan, week, cell } = state;
  const days = gridWeekdays(plan, state);
  const head = days.map((day) => `<span class="sp-grid__day" aria-hidden="true">${esc(dayShort(day))}</span>`).join('');
  const rows = plan.periods.map((period) => `<button type="button" class="sp-grid__time" data-action="plan-times"${can ? '' : ' disabled'}><b>${period.number}</b><span>${esc(period.start_time)}</span></button>`
    + days.map((day) => cellHtml(plan, week, day, period.number, can, cell?.weekday === day && cell.period === period.number)).join('')).join('');
  return `<div class="sp-gridwrap"><div class="sp-grid" style="--sp-days:${days.length}"><span></span>${head}${rows}</div></div>`;
}

/** The days an appointment takes place: "Mo, Mi", "Do · Woche B", "15.01., 16.01.". */
function appointmentDays(entry: Appointment) {
  if (entry.dates.length) return entry.dates.map((date) => dateText(date)).join(', ');
  const days = entry.weekdays.map(dayShort).join(', ');
  return entry.week_index === null ? days : `${days} \u00b7 ${t('schedule.plans.weekN', { letter: weekLetter(entry.week_index) })}`;
}

const appointmentName = (entry: Appointment) => entry.title ?? subjectById(entry.subject_id)?.name ?? '';

function listHtml(plan: Plan, can: boolean, week: number) {
  const rows = appointments(plan).map((entry, index) => {
    // With several weeks the tabs show what takes place in the chosen one.
    if (plan.weeks > 1 && !entry.dates.length && entry.week_index !== null && entry.week_index !== week) return '';
    const meta = [entry.label, appointmentDays(entry), entry.room ?? subjectById(entry.subject_id)?.room].filter(Boolean).join(' \u00b7 ');
    return `<button type="button" class="sp-item" data-action="plan-item" data-index="${index}"${can ? '' : ' disabled'}>`
      + `<span class="sp-item__time">${esc(entry.start_time)}<br>${esc(entry.end_time)}</span>`
      + `<span class="sp-item__main"><b>${esc(appointmentName(entry))}</b><span>${esc(meta)}</span></span>`
      + `<span class="sv-dot" style="--shift-color:${esc(colorOfSubject(entry.subject_id, entry.color))}" aria-hidden="true"></span></button>`;
  }).join('');
  return `<div class="sp-rows">${rows || `<p class="sp-hint sp-hint--pad">${esc(t('schedule.plans.noAppointments'))}</p>`}</div>`
    + (can ? `<button type="button" class="btn btn--secondary sp-new" data-action="plan-item" data-index="-1"><i data-lucide="plus" aria-hidden="true"></i>${esc(t('schedule.plans.newAppointment'))}</button>` : '');
}

function editorHtml(today = todayKey()) {
  if (!session) return '';
  const { plan } = session;
  const can = writable();
  const grid = plan.kind === 'timetable';
  const person = `<p class="sp-hint">${esc(t('schedule.plans.forPerson', { name: userName(plan.user_id) }))} \u00b7 ${esc(categoryName(plan.category))}</p>`;
  const name = `<label class="sp-field"><span class="form-label">${esc(t('schedule.name'))}</span><input class="form-input" name="plan-name" maxlength="100" value="${esc(plan.name)}" autocomplete="off"${can ? '' : ' disabled'}></label>`;
  // Above the grid: whoever has weeks A and B should find it before filling one.
  const repeat = '<div class="sp-rows">' + row('plan-repeat', t('schedule.plans.repeats'), repeatText(plan.weeks), can) + '</div>';
  // A club has no school subjects; one that names some keeps the way to them.
  const subjects = plan.category === 'club' && !plan.items.some((item) => item.subject_id != null) ? ''
    : row('plan-subject-list', t('schedule.plans.subjectsRooms'), t('schedule.plans.subjectCount', { count: subjectsOf(plan.user_id).length }), can);
  const settings = '<div class="sp-rows">' + subjects
    + (grid && plan.periods.length ? row('plan-times', t('schedule.plans.lessonTimes'), `${plan.periods[0].start_time}\u2013${plan.periods[plan.periods.length - 1].end_time}`, can) : '')
    + row('plan-validity', t('schedule.plans.validity'), validityText(plan), can)
    + switchRow('pause_school_holidays', t('schedule.plans.pauseSchool'), plan.pause_school_holidays, !can)
    + switchRow('pause_public_holidays', t('schedule.plans.pausePublic'), plan.pause_public_holidays, !can)
    + (grid ? switchRow('saturday', dayLong(6), gridWeekdays(plan, session).includes(6), !can || plan.items.some((item) => item.weekday === 6))
      + switchRow('sunday', dayLong(7), gridWeekdays(plan, session).includes(7), !can || plan.items.some((item) => item.weekday === 7)) : '')
    + switchRow('counts_as_work', t('schedule.plans.countsAsWork'), plan.counts_as_work, !can)
    + switchRow('only_without_others', t('schedule.plans.onlyWithout'), plan.only_without_others, !can)
    + '</div>'
    + (plan.only_without_others ? `<p class="sp-hint">${esc(t('schedule.plans.onlyWithoutHint'))}</p>` : '');
  const remove = can && !session.isNew ? `<button type="button" class="btn btn--danger-outline sp-new" data-action="plan-delete"><i data-lucide="trash-2" aria-hidden="true"></i>${esc(t('schedule.plans.delete'))}</button>` : '';
  // A new plan without lessons may still choose between a lesson grid and own times.
  const kind = can && session.isNew && !plan.items.length
    ? `<div class="segmented sp-kind" role="group" aria-label="${esc(t('schedule.plans.entryKind'))}">${(['timetable', 'times'] as const).map((id) => `<button type="button" class="segmented__item${plan.kind === id ? ' is-active' : ''}" data-action="plan-kind" data-kind="${id}" aria-pressed="${plan.kind === id}">${esc(t(id === 'timetable' ? 'schedule.plans.kindGrid' : 'schedule.plans.kindTimes'))}</button>`).join('')}</div>` : '';
  return `<section class="sp-page sp-editor${session.cell ? ' is-picking' : ''}">${person}${name}${kind}${repeat}${weekBarHtml(session, can, today)}`
    + (grid ? gridHtml(session, can) : listHtml(plan, can, session.week))
    + holidayNoteHtml(plan) + settings + remove + '</section>';
}

// ---------------------------------------------------------------------------
// Sheets
// ---------------------------------------------------------------------------

// The picker that owns the selection. The column closes the old panel while it opens the next one, and only the
// owner's closing may clear the chosen cell.
let cellSheet: object | null = null;

/** Opens the picker of the chosen cell; "next" moves on through the week's lessons. */
function cellPanel(): Panel {
  let typing = false;
  const token = {};
  cellSheet = token;
  const stepFrom = (cell: { weekday: number; period: number }) => {
    const { plan } = session!;
    const days = gridWeekdays(plan, session!);
    const numbers = plan.periods.map((period) => period.number);
    const at = numbers.indexOf(cell.period);
    if (at + 1 < numbers.length) return { weekday: cell.weekday, period: numbers[at + 1] };
    const day = days.indexOf(cell.weekday);
    return day + 1 < days.length ? { weekday: days[day + 1], period: numbers[0] } : null;
  };
  const body = () => {
    if (!session?.cell) return '';
    const { plan, week, cell } = session;
    const item = cellItem(plan, week, cell.weekday, cell.period);
    const subjects = subjectsOf(plan.user_id);
    const subject = item ? subjectById(item.subject_id) : null;
    // Without any subject, making one is the only useful step: the strong button.
    const create = `<button type="button" class="btn ${subjects.length ? 'btn--ghost btn--sm' : 'btn--primary sp-cell-create'}" data-panel="new-subject">${esc(t('schedule.plans.newSubject'))}</button>`;
    const head = `<div class="sp-cellhead"><h3 class="sp-cellhead__title">${esc(t('schedule.plans.cellName', { day: dayLong(cell.weekday), period: cell.period }))}${plan.weeks > 1 ? ` \u00b7 ${esc(t('schedule.plans.weekN', { letter: weekLetter(week) }))}` : ''}</h3>`
      + (subjects.length ? create : '')
      + (stepFrom(cell) ? `<button type="button" class="btn btn--secondary btn--sm" data-panel="next">${esc(t('schedule.plans.next'))}<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button>` : '') + '</div>';
    const tiles = subjects.map((entry) => `<button type="button" class="sp-subject sv-shift" style="--shift-color:${esc(colorOfSubject(entry.id))}" data-panel="subject" data-id="${entry.id}" aria-pressed="${item?.subject_id === entry.id}">${esc(entry.name)}</button>`).join('')
      + `<button type="button" class="sp-subject sp-subject--free" data-panel="subject" data-id="" aria-pressed="${!item}">${esc(t('schedule.day.freeShort'))}</button>`;
    // Nothing to choose yet: another person's subjects are one tap away.
    const others = subjects.length ? [] : [...new Set(planData.subjects.map((entry) => Number(entry.user_id)))].filter((id) => id !== Number(plan.user_id));
    const copy = others.map((id) => `<button type="button" class="btn btn--secondary" data-panel="copy" data-user="${id}">${esc(t('schedule.plans.copyFrom', { name: userName(id) }))}</button>`).join('');
    let rooms = '';
    if (item) {
      const usual = subject?.room ?? '';
      const known = [...new Set([usual, item.room ?? '', ...subjects.map((entry) => entry.room ?? '')])].filter(Boolean).slice(0, 4);
      const chosen = item.room ?? usual;
      rooms = `<h4 class="sp-label">${esc(t('schedule.plans.roomOnly'))}</h4><div class="day-sheet__chips">`
        + known.map((room) => `<button type="button" class="filter-chip${room === chosen ? ' filter-chip--active' : ''}" data-panel="room" data-room="${esc(room)}" aria-pressed="${room === chosen}">${esc(room)}${room === usual ? ` <span class="sp-standard">${esc(t('schedule.plans.standard'))}</span>` : ''}</button>`).join('')
        + (typing
          ? `</div><form class="day-sheet__inline" data-form="room"><input class="form-input" name="room" maxlength="100" aria-label="${esc(t('schedule.plans.otherRoom'))}" value="${esc(item.room ?? '')}"><button type="submit" class="btn btn--secondary">${esc(t('schedule.plans.apply'))}</button></form>`
          : `<button type="button" class="filter-chip" data-panel="other-room">${esc(t('schedule.plans.otherRoom'))}</button></div>`);
    } else rooms = `<p class="sp-hint">${esc(t('schedule.plans.usualRoomHint'))}</p>`;
    return `<div class="sp-sheet sp-sheet--cell">${head}${subjects.length ? '' : create}<div class="sp-subjects">${tiles}</div>${copy}${rooms}</div>`;
  };
  const redraw = (control: PanelControl) => {
    renderSchedulePage();
    if (control.inSheet) control.refresh();
    showCell();
  };
  /** A room typed for this lesson counts from the first letter: leaving the lesson keeps it. */
  const takeRoom = (value: string) => {
    if (!session?.cell) return;
    const { weekday, period } = session.cell;
    const item = cellItem(session.plan, session.week, weekday, period);
    const room = value.trim();
    session.plan = setCellRoom(session.plan, session.week, weekday, period, !room || room === subjectById(item?.subject_id ?? null)?.room ? null : room);
    keep();
  };
  return {
    title: t('schedule.plans.lesson'),
    body,
    returnFocus: () => (session?.cell ? `.sp-cell[data-day="${session.cell.weekday}"][data-period="${session.cell.period}"]` : ''),
    onClose: () => {
      if (cellSheet !== token || !session) return;
      session.cell = null;
      renderSchedulePage();
    },
    onChange: (event: UiEvent) => {
      const input = event.target as HTMLInputElement;
      if (input?.name === 'room' && writable()) takeRoom(input.value);
    },
    onClick: async (button, control) => {
      if (!session?.cell || !writable()) return;
      const { weekday, period } = session.cell;
      const action = button.dataset.panel;
      if (action === 'subject') {
        const id = button.dataset.id ? Number(button.dataset.id) : null;
        if (session.moved && session.moved.id === id && performance.now() - session.moved.at < DOUBLE_TAP_MS) return;
        const wasFree = !cellItem(session.plan, session.week, weekday, period);
        typing = false;
        session.plan = setCell(session.plan, session.week, weekday, period, id);
        // A free lesson that got its subject is done: on to the next one. A change stays, for the room.
        const next = wasFree && id !== null ? stepFrom(session.cell) : null;
        if (next) { session.cell = next; session.moved = { id: id!, at: performance.now() }; }
        redraw(control);
      } else if (action === 'room') {
        const room = button.dataset.room!;
        const item = cellItem(session.plan, session.week, weekday, period);
        session.plan = setCellRoom(session.plan, session.week, weekday, period, room === subjectById(item?.subject_id ?? null)?.room ? null : room);
        redraw(control);
      } else if (action === 'other-room') {
        typing = true;
        control.refresh();
        control.host.querySelector<HTMLInputElement>('[name="room"]')?.focus();
      } else if (action === 'next') {
        const next = stepFrom(session.cell);
        if (!next) return;
        typing = false;
        session.cell = next;
        redraw(control);
      } else if (action === 'copy') {
        (button as HTMLButtonElement).disabled = true;
        try {
          const count = await copySubjects(Number(button.dataset.user), session.plan.user_id);
          showToast(t('schedule.plans.copied', { count }), 'success');
        } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); }
        redraw(control);
      } else if (action === 'new-subject') {
        const cell = session.cell;
        const next = cellItem(session.plan, session.week, weekday, period) ? null : stepFrom(cell);
        cellSheet = null;
        if (!control.inSheet) control.close();
        showPanel(subjectFormPanel(session.plan.user_id, null, {
          done: (subject) => {
            if (!session) return;
            if (subject) session.plan = setCell(session.plan, session.week, cell.weekday, cell.period, subject.id);
            const to = (subject && next) || cell;
            void openCell(to.weekday, to.period);
          },
        }));
      }
    },
    onSubmit: (event: UiEvent, control) => {
      if (!session?.cell || !writable()) return;
      takeRoom((event.target as HTMLFormElement).querySelector<HTMLInputElement>('[name="room"]')?.value ?? '');
      typing = false;
      redraw(control);
    },
  };
}

/** The chosen lesson stays in sight above the sheet, which covers the lower half. */
function showCell() {
  document.querySelector<HTMLElement>('.sp-cell.is-selected')?.scrollIntoView({ block: panelHost.isWide() ? 'nearest' : 'start' });
}

async function openCell(weekday: number, period: number) {
  // Asked only when there is something to lose: else the cell opens with the tap itself.
  if (!session || (panelHasInput() && !(await mayDropPanel())) || !session) return;
  session.cell = { weekday, period };
  showPanel(cellPanel());
  // The column draws the page with it; a sheet leaves the page to mark the lesson itself.
  if (!panelHost.isWide()) renderSchedulePage();
  showCell();
}

const field = (host: HTMLElement, name: string) => (host.querySelector(`[name="${name}"]`) as HTMLInputElement | null)?.value ?? '';
const dateField = (name: string, label: string, value: string) =>
  `<label class="sp-field"><span class="form-label">${esc(label)}</span><yuvomi-datepicker name="${name}" type="date" label="${esc(label)}" value="${esc(value)}"></yuvomi-datepicker></label>`;
const textField = (name: string, label: string, value: string, attrs = '') =>
  `<label class="sp-field"><span class="form-label">${esc(label)}</span><input class="form-input" name="${name}" maxlength="100" value="${esc(value)}" autocomplete="off" ${attrs}></label>`;
const timeField = (name: string, label: string, value: string) =>
  `<label class="sp-field"><span class="form-label">${esc(label)}</span><input class="form-input" type="time" name="${name}" value="${esc(value)}"></label>`;
const submit = (label: string) => `<button type="button" class="btn btn--primary" data-panel="apply">${esc(label)}</button>`;
const problem = (text: string) => (text ? `<p class="sp-warning" role="alert">${esc(text)}</p>` : '');

function openRepeat() {
  let weeks = session!.plan.weeks;
  showPanel({
    title: t('schedule.plans.repeatTitle'),
    hasInput: () => Boolean(session) && weeks !== session!.plan.weeks,
    body: () => {
      const dropped = itemsBeyondWeeks(session!.plan, weeks);
      return '<div class="sp-sheet"><div class="sp-templates">' + Array.from({ length: MAX_WEEKS }, (_, i) => {
        const n = i + 1;
        const letters = Array.from({ length: n }, (__, k) => weekLetter(k)).join(', ');
        return `<button type="button" class="sp-template" data-panel="weeks" data-weeks="${n}" aria-pressed="${n === weeks}"><b>${esc(repeatText(n))}</b><span>${esc(n === 1 ? t('schedule.plans.sameAlways') : t('schedule.plans.weekLetters', { letters }))}</span></button>`;
      }).join('') + `</div><p class="sp-hint">${esc(t('schedule.plans.newWeeksCopy'))}</p>`
        + problem(dropped ? t('schedule.plans.dropsLessons', { count: dropped }) : '') + submit(t('schedule.plans.apply')) + '</div>';
    },
    onClick: (button, control) => {
      if (button.dataset.panel === 'weeks') { weeks = Number(button.dataset.weeks); control.refresh(); return; }
      if (button.dataset.panel !== 'apply' || !session) return;
      const plan = setWeeks(session.plan, weeks);
      session.week = Math.min(session.week, plan.weeks - 1);
      control.close();
      change(plan);
    },
  });
}

function openValidity() {
  const draft = { from: session!.plan.valid_from ?? '', until: session!.plan.valid_until ?? '', blocks: session!.plan.blocks.map((block) => ({ ...block })) as Block[] };
  let error = '';
  const initial = JSON.stringify(draft);
  const read = (host: HTMLElement) => {
    draft.from = field(host, 'from') || (host.querySelector('[name="from"]') as any)?.value || '';
    draft.until = (host.querySelector('[name="until"]') as any)?.value ?? draft.until;
    draft.blocks = draft.blocks.map((_, i) => ({ from: (host.querySelector(`[name="block-from-${i}"]`) as any)?.value ?? '', to: (host.querySelector(`[name="block-to-${i}"]`) as any)?.value ?? '' }));
  };
  showPanel({
    title: t('schedule.plans.validityTitle'),
    hasInput: () => JSON.stringify(draft) !== initial,
    onChange: (_event, control) => read(control.host),
    body: () => {
      const weeks = session!.plan.weeks;
      const blocks = draft.blocks.map((block, i) => `<div class="sp-block">${dateField(`block-from-${i}`, t('schedule.rangeFrom'), block.from)}${dateField(`block-to-${i}`, t('schedule.rangeTo'), block.to)}`
        + `<button type="button" class="btn btn--icon btn--ghost" data-panel="block-remove" data-index="${i}" aria-label="${esc(t('schedule.plans.removeBlock'))}"><i data-lucide="x" aria-hidden="true"></i></button></div>`
        + (weeks > 1 && block.from ? `<p class="sp-hint">${esc(t('schedule.plans.blockStartsIn', { letter: weekLetter(weekIndexOf(session!.plan, block.from)) }))}</p>` : '')).join('');
      return `<div class="sp-sheet"><div class="sp-two">${dateField('from', t('schedule.rangeFrom'), draft.from)}${dateField('until', t('schedule.rangeTo'), draft.until)}</div>`
        + `<h4 class="sp-label">${esc(t('schedule.plans.blocksHint'))}</h4>${blocks}`
        + (draft.blocks.length < MAX_BLOCKS ? `<button type="button" class="btn btn--secondary btn--sm" data-panel="block-add">${esc(t('schedule.plans.addBlock'))}</button>` : '')
        + problem(error) + submit(t('schedule.plans.apply')) + '</div>';
    },
    onClick: (button, control) => {
      const action = button.dataset.panel;
      read(control.host);
      if (action === 'block-add') { draft.blocks.push({ from: '', to: '' }); control.refresh(); return; }
      if (action === 'block-remove') { draft.blocks.splice(Number(button.dataset.index), 1); control.refresh(); return; }
      if (action !== 'apply' || !session) return;
      const blocks = draft.blocks.filter((block) => block.from || block.to);
      if (blocks.some((block) => !block.from || !block.to)) error = t('schedule.plans.blockIncomplete');
      else if ((draft.from && draft.until && draft.from > draft.until) || blocks.some((block) => block.from > block.to)) error = t('schedule.rangeOrderError');
      else {
        control.close();
        change({ ...session.plan, valid_from: draft.from || null, valid_until: draft.until || null, blocks: blocks.sort((a, b) => a.from.localeCompare(b.from)) });
        return;
      }
      control.refresh();
    },
  });
}

function openTimes() {
  let periods: Period[] = session!.plan.periods.map((period) => ({ ...period }));
  let error = '';
  const initial = JSON.stringify(periods);
  const read = (host: HTMLElement) => { periods = periods.map((period, i) => ({ ...period, start_time: field(host, `start-${i}`), end_time: field(host, `end-${i}`) })); };
  showPanel({
    title: t('schedule.plans.lessonTimes'),
    hasInput: () => JSON.stringify(periods) !== initial,
    onChange: (_event, control) => read(control.host),
    body: () => {
      const rows = periods.map((period, i) => `<b>${period.number}</b><input class="form-input" type="time" name="start-${i}" value="${esc(period.start_time)}" aria-label="${esc(t('schedule.plans.periodStart', { number: period.number }))}">`
        + `<input class="form-input" type="time" name="end-${i}" value="${esc(period.end_time)}" aria-label="${esc(t('schedule.plans.periodEnd', { number: period.number }))}">`).join('');
      const dropped = lessonsBeyondPeriods(session!.plan, periods.length);
      return `<div class="sp-sheet"><div class="day-sheet__chips">${(['school', 'university'] as const).map((id) => `<button type="button" class="filter-chip" data-panel="preset" data-preset="${id}">${esc(t(id === 'school' ? 'schedule.plans.presetSchool' : 'schedule.plans.presetUni'))}</button>`).join('')}</div>`
        + `<div class="sp-periods">${rows}</div><div class="sp-two">`
        + `<button type="button" class="btn btn--secondary btn--sm" data-panel="add"${periods.length >= MAX_PERIODS ? ' disabled' : ''}>${esc(t('schedule.plans.addPeriod'))}</button>`
        + `<button type="button" class="btn btn--secondary btn--sm" data-panel="remove"${periods.length <= 1 ? ' disabled' : ''}>${esc(t('schedule.plans.removePeriod'))}</button></div>`
        + problem(error || (dropped ? t('schedule.plans.dropsLessons', { count: dropped }) : '')) + submit(t('schedule.plans.apply')) + '</div>';
    },
    onClick: (button, control) => {
      const action = button.dataset.panel;
      read(control.host);
      error = '';
      if (action === 'preset') periods = periodsFrom(PERIOD_PRESETS[button.dataset.preset as 'school' | 'university']);
      else if (action === 'add') periods.push(nextPeriod(periods));
      else if (action === 'remove') periods.pop();
      else if (action === 'apply' && session) {
        if (periods.every((period) => period.start_time && period.end_time)) {
          control.close();
          change(setPeriods(session.plan, periods));
          return;
        }
        error = t('schedule.plans.timesInvalid');
      }
      control.refresh();
    },
  });
}

/** The sheet of one appointment: its name, on which days, when, where. */
function appointmentPanel(entry: Appointment | null): Panel {
  const plan = session!.plan;
  const draft: AppointmentDraft & { single: boolean; fortnight?: boolean } = entry
    ? { ...entry, weekdays: [...entry.weekdays], dates: [...entry.dates], single: entry.dates.length > 0 }
    : {
      title: null, subject_id: null, label: null, room: null, teacher: null, color: null,
      start_time: '', end_time: '', week_index: null, weekdays: [], dates: [], single: false,
    };
  let error = '';
  const initial = JSON.stringify(draft);
  const read = (host: HTMLElement) => {
    const text = (name: string) => field(host, name).trim() || null;
    draft.title = text('title');
    draft.label = text('label');
    draft.room = text('room');
    draft.start_time = field(host, 'start');
    draft.end_time = field(host, 'end');
    if (host.querySelector('[name="subject"]')) draft.subject_id = field(host, 'subject') ? Number(field(host, 'subject')) : null;
    if (draft.single) draft.dates = draft.dates.map((_, i) => (host.querySelector(`[name="date-${i}"]`) as any)?.value ?? '');
  };
  const chip = (attrs: string, on: boolean, label: string) => `<button type="button" class="filter-chip${on ? ' filter-chip--active' : ''}" ${attrs} aria-pressed="${on}">${esc(label)}</button>`;
  return {
    title: t(entry ? 'schedule.plans.editAppointment' : 'schedule.plans.newAppointment'),
    hasInput: () => JSON.stringify(draft) !== initial,
    onChange: (_event, control) => read(control.host),
    body: () => {
      const weeks = session!.plan.weeks;
      const subjects = subjectsOf(plan.user_id);
      const subject = subjects.length ? `<label class="sp-field"><span class="form-label">${esc(t('schedule.plans.subject'))}</span><select class="form-input" name="subject"><option value="">${esc(t('schedule.plans.noSubject'))}</option>`
        + subjects.map((item) => `<option value="${item.id}"${draft.subject_id === item.id ? ' selected' : ''}>${esc(item.name)}</option>`).join('') + '</select></label>' : '';
      const when = chip('data-panel="when" data-when="every"', !draft.single && !draft.fortnight && draft.week_index === null, t('schedule.plans.everyWeek'))
        + (weeks > 1
          ? Array.from({ length: weeks }, (_, i) => chip(`data-panel="when" data-when="${i}"`, !draft.single && draft.week_index === i, t('schedule.plans.onlyWeek', { letter: weekLetter(i) }))).join('')
          : chip('data-panel="when" data-when="second"', Boolean(draft.fortnight) && !draft.single, t('schedule.plans.everyNWeeks', { count: 2 })))
        + chip('data-panel="when" data-when="single"', draft.single, t('schedule.plans.singleDates'));
      const days = draft.single
        ? draft.dates.map((date, i) => `<div class="sp-block">${dateField(`date-${i}`, t('schedule.plans.day'), date)}<button type="button" class="btn btn--icon btn--ghost" data-panel="date-remove" data-index="${i}" aria-label="${esc(t('schedule.plans.removeDate'))}"><i data-lucide="x" aria-hidden="true"></i></button></div>`).join('')
          + `<button type="button" class="btn btn--secondary btn--sm" data-panel="date-add">${esc(t('schedule.plans.addDate'))}</button>`
        : `<div class="sp-days" role="group" aria-label="${esc(t('schedule.plans.when'))}">${[1, 2, 3, 4, 5, 6, 7].map((day) => `<button type="button" class="filter-chip${draft.weekdays.includes(day) ? ' filter-chip--active' : ''}" data-panel="weekday" data-day="${day}" aria-pressed="${draft.weekdays.includes(day)}" aria-label="${esc(dayLong(day))}">${esc(dayShort(day))}</button>`).join('')}</div>`;
      return '<div class="sp-sheet">'
        + textField('title', t('schedule.name'), draft.title ?? '', `placeholder="${esc(subjectById(draft.subject_id)?.name ?? t('schedule.plans.titlePlaceholder'))}"`)
        + subject
        + `<h4 class="sp-label">${esc(t('schedule.plans.when'))}</h4><div class="day-sheet__chips">${when}</div>${days}`
        + `<div class="sp-two">${timeField('start', t('schedule.startTime'), draft.start_time)}${timeField('end', t('schedule.endTime'), draft.end_time)}</div>`
        + `<div class="sp-two">${textField('room', t('schedule.plans.place'), draft.room ?? '')}${textField('label', t('schedule.plans.entryLabel'), draft.label ?? '', `placeholder="${esc(t('schedule.plans.optional'))}"`)}</div>`
        + problem(error) + submit(t('schedule.plans.apply'))
        + (entry ? `<button type="button" class="btn btn--danger-outline" data-panel="delete">${esc(t('schedule.plans.deleteAppointment'))}</button>` : '') + '</div>';
    },
    onClick: (button, control) => {
      const action = button.dataset.panel;
      read(control.host);
      error = '';
      if (action === 'when') {
        const when = button.dataset.when!;
        draft.single = when === 'single';
        if (draft.single && !draft.dates.length) draft.dates = [todayKey()];
        // "Every 2 weeks" reaches the plan only with "Apply".
        draft.fortnight = when === 'second';
        if (when === 'every' || when === 'second') draft.week_index = null;
        else if (when !== 'single') draft.week_index = Number(when);
      } else if (action === 'weekday') {
        const day = Number(button.dataset.day);
        draft.weekdays = draft.weekdays.includes(day) ? draft.weekdays.filter((other) => other !== day) : [...draft.weekdays, day].sort((a, b) => a - b);
      } else if (action === 'date-add') draft.dates.push('');
      else if (action === 'date-remove') draft.dates.splice(Number(button.dataset.index), 1);
      else if (action === 'delete' && entry && session) {
        control.close();
        change(setAppointment(session.plan, entry.key, null));
        return;
      } else if (action === 'apply' && session) {
        const dates = draft.single ? draft.dates.filter(Boolean) : [];
        if (draft.start_time && draft.start_time === draft.end_time) error = t('schedule.plans.sameTime');
        else if (!(draft.title || draft.subject_id) || !draft.start_time || !draft.end_time || !(draft.single ? dates.length : draft.weekdays.length)) {
          error = t('schedule.plans.appointmentIncomplete');
        } else {
          const { single: _single, fortnight, ...next } = draft;
          control.close();
          const plan = fortnight ? setWeeks(session.plan, 2) : session.plan;
          if (fortnight) next.week_index = session.week = weekIndexOf(plan, todayKey());
          change(setAppointment(plan, entry?.key ?? null, { ...next, dates, weekdays: draft.single ? [] : draft.weekdays }));
          return;
        }
      }
      control.refresh();
    },
  };
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

async function reload() {
  await loadPlanData();
  await requestReload();
  renderSchedulePage();
}

/**
 * After a write: back to the list, which shows it, with the way to undo it. Undoing does not bring back changes of
 * single days, so where some go the offer says it: after a split (from `from` on) and after a deletion.
 */
async function finish(saved: Saved, message: string) {
  await leave();
  const offer = offerUndo({
    message: saved.dropped ? t('schedule.plans.savedDropped', { count: saved.dropped }) : message,
    undo: async () => { await saved.undo(); await reload(); },
    onError: (error) => { showToast(scheduleErrorMessage(error), 'danger'); void reload().catch(() => {}); },
  });
  await reloadAfterSave(reload);
  return offer;
}

const MAX_LISTED = 8;

function valueText(field: string, value: unknown) {
  if (typeof value === 'boolean') return t(value ? 'schedule.plans.on' : 'schedule.plans.switchOff');
  if (field === 'weeks') return repeatText(Number(value));
  if (field === 'category') return categoryName(String(value));
  if (value === null || value === '') return t('schedule.plans.open');
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? dateText(String(value)) : String(value);
}

const FIELD_LABELS: Record<string, string> = {
  name: 'schedule.name', category: 'schedule.plans.kindOfPlan', kind: 'schedule.plans.entryKind', weeks: 'schedule.plans.repeats',
  anchor_date: 'schedule.plans.weekStart', valid_from: 'schedule.rangeFrom', valid_until: 'schedule.rangeTo',
  only_without_others: 'schedule.plans.onlyWithout', pause_school_holidays: 'schedule.plans.pauseSchool',
  pause_public_holidays: 'schedule.plans.pausePublic', counts_as_work: 'schedule.plans.countsAsWork',
  periods: 'schedule.plans.lessonTimes', blocks: 'schedule.plans.validity', active: 'schedule.plans.inUse',
};

/** One change in words: "Name: A -> B", "Mo, lesson 1: Maths, R 101", "removed: ...". */
function changeText(change: PlanChange) {
  if ('field' in change) {
    const label = t(FIELD_LABELS[change.field]);
    return change.field === 'periods' || change.field === 'blocks' || change.field === 'kind'
      ? t('schedule.plans.changed', { what: label })
      : `${label}: ${valueText(change.field, change.before)} \u2192 ${valueText(change.field, change.after)}`;
  }
  const { item } = change;
  const subject = subjectById(item.subject_id);
  const when = item.date ? dateText(item.date) : [
    dayShort(item.weekday!), item.period ? t('schedule.plans.lessonNumber', { number: item.period }) : item.start_time,
    session!.plan.weeks > 1 && item.week_index !== null ? t('schedule.plans.weekN', { letter: weekLetter(item.week_index) }) : '',
  ].filter(Boolean).join(', ');
  const what = [item.title ?? subject?.name, item.room, item.period ? '' : `${item.start_time}\u2013${item.end_time}`].filter(Boolean).join(', ');
  const text = `${when}: ${what}`;
  return change.removed ? t('schedule.plans.removed', { what: text }) : change.was ? text : t('schedule.plans.added', { what: text });
}

function changeListHtml(title: string, changes: PlanChange[]) {
  const rows = changes.slice(0, MAX_LISTED).map((change) => `<li>${esc(changeText(change))}</li>`).join('');
  const more = changes.length > MAX_LISTED ? `<li>${esc(t('schedule.plans.moreChanges', { count: changes.length - MAX_LISTED }))}</li>` : '';
  return changes.length ? `<h4 class="sp-label">${esc(title)}</h4><ul class="sp-changes">${rows}${more}</ul>` : '';
}

/**
 * Someone else saved this plan meanwhile. Says what they and I changed; the draft stays until one of the two
 * buttons that say what happens to it is tapped.
 */
function openConflict(current: Plan, series: Plan[], from: string | null, scoped: { later: Plan[]; scope: Scope } | null = null) {
  const { before, plan } = session!;
  const theirs = planChanges(before, current);
  // They gave the plan a new part from a date on: my changes can only reach the old one.
  const next = current.valid_until !== before.valid_until
    ? series.find((part) => part.id !== current.id && part.valid_from && part.valid_from > (current.valid_from ?? '')) : null;
  showPanel({
    title: t('schedule.plans.conflictTitle'),
    body: () => `<div class="sp-sheet"><p>${esc(t('schedule.plans.conflictText'))}</p>`
      + (next ? `<p class="sp-warning">${esc(t('schedule.plans.conflictSplit', { date: dateText(next.valid_from!) }))}</p>` : '')
      + changeListHtml(t('schedule.plans.theirChanges'), theirs)
      + changeListHtml(t('schedule.plans.myChanges'), planChanges(before, plan))
      + `<p class="sp-hint">${esc(t('schedule.plans.mergeHint'))}</p>`
      + `<button type="button" class="btn btn--primary" data-panel="mine">${esc(t('schedule.plans.keepMine'))}</button>`
      + `<button type="button" class="btn btn--secondary" data-panel="back">${esc(t('schedule.plans.keepEditing'))}</button>`
      + `<button type="button" class="btn btn--danger-outline" data-panel="theirs">${esc(t('schedule.plans.loadTheirs'))}</button></div>`,
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      if (!session || (action !== 'mine' && action !== 'theirs' && action !== 'back')) return;
      control.close();
      if (action === 'back') return;
      if (action === 'theirs') {
        // After their split the lessons from then on live in another part, with other ids: show the one of today.
        const today = todayKey();
        startSession(series.find((part) => (!part.valid_from || part.valid_from <= today) && (!part.valid_until || part.valid_until >= today)) ?? current);
        await reload().catch(() => {});
        return;
      }
      await write(() => (scoped ? saveParts(scoped.later, from, scoped.scope, current) : mergeAndSave(before, current, session!.plan, from)), from, scoped);
    },
  });
}

/** One write at a time; an outdated plan asks, a gone one stays as a new draft. */
async function write(send: () => Promise<Saved>, from: string | null = null, series: { later: Plan[]; scope: Scope } | null = null) {
  if (!session || session.saving) return;
  const own = session;
  own.saving = true;
  renderSchedulePage();
  try {
    const saved = await send();
    if (session !== own) return;
    const message = saved.ended ? t('schedule.plans.savedFrom', { date: dateText(saved.plan.valid_from!) })
      : t(own.isNew ? 'schedule.plans.created' : 'schedule.plans.saved', { name: saved.plan.name });
    const created = own.isNew;
    await finish(saved, message);
    if (created) void offerToClear(saved.plan).catch(() => {});
  } catch (error) {
    own.saving = false;
    renderSchedulePage();
    const current = conflictOf(error);
    if (current) { openConflict(current, conflictSeries(error), from, series); return; }
    if (reasonOf(error) === 'schedule_plan_series_changed') {
      showToast(t('schedule.plans.conflictReloaded'), 'danger');
      await reload().catch(() => {});
      return;
    }
    if (reasonOf(error) === 'schedule_plan_not_found') {
      // Deleted elsewhere: the draft stays and saves as a new plan, under a new key.
      own.attempt = undefined;
      own.isNew = true;
      own.plan = { ...own.plan, id: undefined, revision: undefined, items: own.plan.items.map((item) => ({ ...item, id: undefined })) };
      renderSchedulePage();
    }
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

/** The parts of the series after this one: a plan changed "from a date on" has them. */
const laterParts = (plan: Plan) => seriesOf(plansOf(plan.user_id).filter((part) => (part.series_id ?? part.id) === (plan.series_id ?? plan.id)
  && (part.valid_from ?? '') > (plan.valid_from ?? '')), '').map((series) => [series.current, ...series.later]).flat();

/** Which parts a change goes to: this one and the later ones, this one only, or the later ones only. */
type Scope = 'onward' | 'until' | 'later';

/**
 * Saves the draft into the parts the person meant. A later part that was changed meanwhile takes back what was
 * already written, so the plan is never half changed.
 */
async function saveParts(later: Plan[], from: string | null, scope: Scope, current: Plan | null = null): Promise<Saved> {
  const { before, plan } = session!;
  const done: Saved[] = [];
  const undo = async () => { for (const saved of [...done].reverse()) await saved.undo(); };
  if (scope !== 'later') done.push(current ? await mergeAndSave(before, current, plan, from) : await updatePlan(before, plan, from));
  if (scope !== 'until') {
    for (const part of later) {
      try { done.push(await updatePlan(part, carryChanges(before, plan, part), null)); } catch (error) {
        await undo().catch(() => {});
        throw conflictOf(error) ? { data: { reason: 'schedule_plan_series_changed' } } : error;
      }
    }
  }
  return { plan: done[0].plan, ended: done[0].ended, dropped: done.reduce((sum, saved) => sum + saved.dropped, 0), undo };
}

/** A plan with a later part: says where this change would end and lets the person choose. */
function openScope(later: Plan[], today: string) {
  const { before } = session!;
  const next = later[0].valid_from!;
  const until = before.valid_until ?? addLocalDays(next, -1);
  const choices = needsFrom(before, session!.plan, today) ? fromChoices(before, today) : [];
  const froms: (string | null)[] = choices.length ? choices : [null];
  const option = (scope: Scope, from: string | null, title: string, text: string) =>
    `<button type="button" class="sp-template" data-panel="scope" data-scope="${scope}" data-from="${from ?? ''}"><b>${esc(title)}</b><span>${esc(text)}</span></button>`;
  const since = (from: string | null) => (from ? t('schedule.plans.fromDate', { date: dateText(from) }) : t('schedule.plans.fromAll'));
  showPanel({
    title: t('schedule.plans.fromTitle'),
    body: () => `<div class="sp-sheet"><p class="sp-warning">${esc(t('schedule.plans.scopeHint', { date: dateText(next) }))}</p>`
      + froms.map((from) => option('onward', from, since(from), t('schedule.plans.scopeOnward'))).join('')
      + option('until', froms[0], t('schedule.plans.scopeUntil', { date: dateText(until) }), t('schedule.plans.scopeUntilText', { date: dateText(next) }))
      + option('later', null, t('schedule.plans.scopeLater', { date: dateText(next) }), t('schedule.plans.scopeLaterText', { date: dateText(until) })) + '</div>',
    onClick: async (button, control) => {
      if (button.dataset.panel !== 'scope' || !session) return;
      const from = button.dataset.from || null;
      const scope = button.dataset.scope as Scope;
      control.close();
      await write(() => saveParts(later, from, scope), from, { later, scope });
    },
  });
}

function openFrom(choices: string[]) {
  const [first] = choices;
  const thisWeek = mondayOf(todayKey());
  showPanel({
    title: t('schedule.plans.fromTitle'),
    body: () => `<div class="sp-sheet"><p class="sp-hint">${esc(t('schedule.plans.fromHint'))}</p>`
      + choices.map((monday) => `<button type="button" class="sp-template" data-panel="from" data-from="${monday}"${monday === first ? ' data-first' : ''}><b>${esc(t(monday === thisWeek ? 'schedule.plans.fromThis' : 'schedule.plans.fromNext'))}</b><span>${esc(dateText(monday, { weekday: true }))}</span></button>`).join('')
      + `<button type="button" class="sp-template" data-panel="from" data-from=""><b>${esc(t('schedule.plans.fromAll'))}</b><span>${esc(t('schedule.plans.fromAllText'))}</span></button></div>`,
    onClick: async (button, control) => {
      if (button.dataset.panel !== 'from' || !session) return;
      const from = button.dataset.from || null;
      control.close();
      await write(() => updatePlan(session!.before, session!.plan, from), from);
    },
  });
}

async function save(today = todayKey()) {
  if (!session || session.saving || !writable()) return;
  // A sheet in the column with input that was not applied would go unsaid.
  if ((panelHasInput() && !(await mayDropPanel())) || !session) return;
  const { before, plan, isNew } = session;
  if (!plan.name.trim()) {
    showToast(t('schedule.plans.nameRequired'), 'danger');
    document.querySelector<HTMLInputElement>('[name="plan-name"]')?.focus();
    return;
  }
  if (isNew) { await write(createOnce); return; }
  if (!isChanged(before, plan)) { await leave(); return; }
  const later = laterParts(before);
  if (later.length) {
    if (scheduleChanged(before, plan)) { openScope(later, today); return; }
    // A name or a switch belongs to the whole series; its dates to this part only.
    await write(() => saveParts(later, null, 'onward'));
    return;
  }
  if (needsFrom(before, plan, today)) {
    const choices = fromChoices(before, today);
    if (choices.length) { openFrom(choices); return; }
  }
  await write(() => updatePlan(before, session!.plan, null));
}

// Not crypto.randomUUID: a self-hosted instance on a plain LAN address is no secure context.
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/**
 * Creates the new plan once. When the answer is lost (or the page dies before it), the next try sends the same key
 * with the same body and gets the first answer instead of a second plan; what was changed since goes on top.
 */
async function createOnce(): Promise<Saved> {
  const own = session!;
  const again = own.attempt !== undefined;
  const attempt = own.attempt ??= { key: newKey(), plan: copyOf(own.plan) };
  keep();
  let saved: Saved;
  try {
    saved = await createPlan(attempt.plan, attempt.key);
  } catch (error) {
    // A refused body wrote nothing: the next try is a new one, with what has been put right.
    if ([400, 403, 404, 422].includes((error as { status?: number }).status ?? 0)) own.attempt = undefined;
    throw error;
  }
  if (again) {
    // A repeat answers what was stored back then: the plan may have been deleted since.
    await loadPlanData();
    if (!plansOf(saved.plan.user_id).some((plan) => plan.id === saved.plan.id)) {
      own.attempt = undefined;
      return createOnce();
    }
  }
  if (!isChanged(attempt.plan, own.plan)) return saved;
  const made = (await updatePlan(saved.plan, { ...own.plan, id: saved.plan.id, revision: saved.plan.revision }, null)).plan;
  return { ...saved, plan: made, undo: () => removePlan(made) };
}

/** Makes a deleted plan again, its parts as one series: each later part is split off the one before. */
async function restoreParts(parts: Plan[]) {
  const last = parts[parts.length - 1].valid_until;
  const bare = (part: Plan) => ({ ...part, valid_until: last, items: part.items.map((item) => ({ ...item, id: undefined })) });
  let made = (await createPlan({ ...bare(parts[0]), id: undefined })).plan;
  for (const part of parts.slice(1)) made = (await updatePlan(made, bare(part), part.valid_from)).plan;
}

async function remove() {
  if (!session || session.saving || session.isNew || !writable()) return;
  const own = session;
  const plan = own.before;
  if (!(await confirmModal(t('schedule.plans.deleteTitle', { name: plan.name }), { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.plans.deleteDetail') }))) return;
  if (session !== own || own.saving) return;
  own.saving = true;
  const parts = [plan, ...laterParts(plan)];
  try {
    for (const part of parts) await removePlan(part);
    // Restored as a new plan: the changes of single days do not come back, as the question said.
    await finish({ plan, ended: null, dropped: 0, undo: () => restoreParts(parts) }, t('schedule.plans.deleted'));
    // The list was drawn anew after the question closed: put the focus back.
    refocusAfterRender();
  } catch (error) {
    own.saving = false;
    const current = conflictOf(error);
    if (current) {
      // Nothing typed to lose: show theirs. Else the draft stays and the sheet says what differs.
      if (isDirty()) { openConflict(current, conflictSeries(error), null); return; }
      showToast(t('schedule.plans.conflictReloaded'), 'danger');
      startSession(current);
      await reload().catch(() => {});
      return;
    }
    showToast(scheduleErrorMessage(error), 'danger');
  }
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

async function activate({ paint }: ViewActivation) {
  // Opened by its address, or come back to after saving: there is no draft.
  if (!session) { await navigate(scheduleRouteForView('plans')); return; }
  guard();
  paint();
  if (!planData.loaded) {
    try { await loadPlanData(); } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); }
    renderSchedulePage();
  }
}

function headHtml() {
  if (!session) return '';
  const can = writable();
  return `<div class="sv-head__page sp-head"><button type="button" class="btn btn--secondary" data-action="plan-cancel">${esc(t(can ? 'common.cancel' : 'common.back'))}</button>`
    + `<h2 class="sv-head__heading">${esc(session.plan.name || t('schedule.plans.new'))}</h2>`
    + (can ? `<button type="button" class="btn btn--primary" data-action="plan-done"${session.saving ? ' disabled' : ''}>${esc(t('schedule.views.fillDone'))}</button>` : '<span></span>') + '</div>';
}

/** The name counts while it is typed: leaving with the keyboard open still asks. */
function onInput(event: UiEvent) {
  const target = event.target as HTMLInputElement;
  if (!session || !writable() || target?.name !== 'plan-name') return;
  session.plan = { ...session.plan, name: target.value };
  keep();
  const heading = document.querySelector('.sp-head .sv-head__heading');
  if (heading) heading.textContent = target.value || t('schedule.plans.new');
}

function onChange(event: UiEvent) {
  if (!session || !writable()) return;
  const target = event.target as HTMLInputElement;
  if (target?.name === 'plan-name') { onInput(event); return; }
  const key = target?.dataset?.planSwitch;
  if (!key) return;
  if (key === 'saturday' || key === 'sunday') { session[key] = target.checked; renderSchedulePage(); return; }
  change({ ...session.plan, [key]: target.checked });
}

const actions = {
  'plan-cancel': async () => {
    if (writable() && (isDirty() || panelHasInput()) && !(await confirmDiscard())) return;
    await leave();
  },
  'plan-done': () => save(),
  'plan-delete': () => remove(),
  'plan-week': (button: HTMLElement) => { if (session) { session.week = Number(button.dataset.week); renderSchedulePage(); } },
  'plan-copy-week': () => { if (session) change(copyWeekA(session.plan, session.week)); },
  'plan-shift-weeks': () => { if (session) change(shiftWeeks(session.plan)); },
  'plan-kind': (button: HTMLElement) => {
    if (!session || !writable()) return;
    const kind = button.dataset.kind === 'times' ? 'times' : 'timetable';
    change({ ...session.plan, kind, periods: kind === 'timetable' ? periodsFrom(PERIOD_PRESETS.school) : [], items: [] });
  },
  'plan-cell': (button: HTMLElement) => openCell(Number(button.dataset.day), Number(button.dataset.period)),
  'plan-times': () => openTimes(),
  'plan-subject-list': () => { if (session && writable()) showPanel(subjectListPanel(session.plan.user_id, renderSchedulePage)); },
  'plan-repeat': () => openRepeat(),
  'plan-validity': () => openValidity(),
  'plan-item': (button: HTMLElement) => {
    if (!session) return;
    const entry = appointments(session.plan)[Number(button.dataset.index)] ?? null;
    showPanel(appointmentPanel(entry));
  },
  'plan-holiday-settings': () => navigate('/settings/modules/calendar'),
};

export const view: ScheduleView = {
  id: 'plan',
  render: () => { keep(); return editorHtml(); },
  headHtml,
  rail: true,
  afterRender: (body) => {
    fitWords(body);
    const weeks = body.querySelector<HTMLElement>('.sp-weeks .segmented');
    if (weeks) attachSegmentIndicator(weeks, { key: 'schedule-plan-week' });
    const kind = body.querySelector<HTMLElement>('.sp-kind');
    if (kind) attachSegmentIndicator(kind, { key: 'schedule-plan-kind' });
  },
  activate,
  reload: loadPlanData,
  reset: () => { if (session) endSession(); },
  onChange,
  onInput,
  fabIntent: () => null,
  actions,
  readSafeActions: ['plan-cancel', 'plan-week', 'plan-holiday-settings'],
  testApi: { editorHtml, startSession, editorSession, save, appointmentDays, blankItem },
};
