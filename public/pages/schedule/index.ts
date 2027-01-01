// The shift plan page: the shell of Tag | Woche | Monat (header row, people filter, right-hand column, "+") and of
// the two pages behind its menu (statistics, shift types and rotations), each with a way back.
import type { ScheduleView, ScheduleOverride, ScheduleExtra, SchedulePattern, SchedulePerson, UiEvent } from './types.ts';
import { navigate } from '/shell/navigation.ts';
import { showToast } from '/utils/toast-show.ts';
import { api } from '/api.js';
import { t, setWeekStart, formatMonthYear, formatDayMonth } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { wirePeriodArrowKeys, swapPeriod } from '/utils/period-stepper.ts';
import { swapContent } from '/utils/content-swap.ts';
import { todayKey, addLocalDays, monthPeriodKeys, startOfLocalWeekKey, toLocalDateKey, parseLocalDateKey } from '/shared/date.ts';
import { createPageFab, setPageFabAction } from '/utils/fab.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { installPopoverMenus, popoverMenuHtml } from '/utils/popover-menu.ts';
import { openFilterSheet, filterChipsHtml } from '/utils/filter-sheet.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { isGone } from '/utils/friendly-error.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { scheduleViewFromPath, scheduleRouteForView } from '/utils/schedule-tabs.ts';
import {
  registerScheduleHost, activeView, canWrite, emptyPatternState, emptyPlanningNeedsTypesState, formField, members,
  planningNeedsShiftTypes, readOnly, root, scheduleErrorMessage, setActiveView, setCanManageOthers, setCurrentUserId,
  setMembers, setRoot, setState, state, toggleFold, userName, userOptions,
} from './shared.ts';
import { view as statisticsView } from './statistics.ts';
import { view as setupView } from './setup.ts';
import { view as plansView, openTemplates } from './plans.ts';
import { view as planView } from './plan-editor.ts';
import { view as subjectsView } from './subjects.ts';
import { openTypeDialog, testApi as typeDialogTestApi } from './type-dialog.ts';
import { testApi as rotationTestApi } from './rotation.ts';
import { openRotationEditor, saveRotation } from './rotation-editor.ts';
import {
  openCustomFieldModal, openExtraCreate, openExtraGroupEditModal, reminderOffsetField, reportMissingShiftTypes,
  reportReversedRange, saveCreatedSchedule, saveCustomField, wireRangeFollow,
} from './entry-forms.ts';
import { openAddDialog } from './add-dialog.ts';
import { openDaySheet, revertDays } from './day-sheet.ts';
import { openAbsence } from './absence.ts';
import { startFill, dropFill, isFilling, mountFill, fillHeadHtml, fillBarHtml, fillGridHtml, fillContext, cancelFill } from './fill.ts';
import { panelHost, railPanel, dropRailPanel, railHtml, mountRail, railInUse, patchAround, twinOf, mayDropPanel, panelHasInput, focusKey as controlKey } from './panel.ts';
import {
  ui, isViewId, resetUi, loadRange, covers, shownIds, people, toggledFilter, rememberView, rememberDayMode,
  rememberFilter, savedView, weekDaysOf, weekStart, type ViewId,
} from './view-state.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { fitWords, markMore, personName, disc, dayTitle, shortDate } from './parts.ts';
import { renderDay, freeHtml, dayCardHtml, dayHeading } from './view-day.ts';
import { renderWeek } from './view-week.ts';
import { renderMonth, monthDayHtml } from './view-month.ts';
import { isoWeek } from './model.ts';

// The pages behind the menu (descriptors in their files).
const PAGES: Record<string, ScheduleView> = { statistics: statisticsView, setup: setupView, plans: plansView, plan: planView, subjects: subjectsView };
// Where "back" leads from a page that belongs to another one; else to the last of Tag, Woche, Monat.
const BACK: Record<string, string> = { subjects: 'plans' };

// Without a shift type every view but the shift types and the plans (which need none) shows the empty state.
const NO_TYPES_NEEDED = new Set(['setup', 'plans', 'plan', 'subjects']);
const needsShiftTypes = (view: string) => planningNeedsShiftTypes() && !NO_TYPES_NEEDED.has(view);

registerScheduleHost({
  renderPage,
  activateView,
  reloadAfterWrite,
  reloadDays,
  dialogs: {
    create: openCreateEntry,
    day: openDaySheet,
    absence: openAbsence,
    fill: openFill,
    'pattern-edit': (pattern: SchedulePattern, options = {}) => openRotationEditor({ pattern, ...options }),
    'extra-edit': openExtraGroupEditModal,
    'shift-type-edit': openTypeDialog,
    'custom-field': openCustomFieldModal,
    'plan-new': openTemplates,
  },
});

// A page whose content is at least this wide has the right-hand column; the week needs more for it to stay open.
const WIDE_MIN = 720;
const WEEK_RAIL_MIN = 1000;
// From this many people on, one button opens the list instead of an avatar each.
const AVATARS_MAX = 4;

const contentWidth = () => root?.querySelector<HTMLElement>('.schedule-body')?.clientWidth || (typeof window === 'undefined' ? 0 : window.innerWidth) || 0;
const isWide = () => contentWidth() >= WIDE_MIN;

const hasRail = () => isViewId(activeView) || Boolean(PAGES[activeView]?.rail);
panelHost.isWide = () => hasRail() && isWide() && !isFilling();
panelHost.render = () => renderPage();

let scheduleFab: HTMLButtonElement | null = null;
// The last load failed: update() then draws the whole page anew.
let loadFailed = false;
// Which view was drawn last (a new one starts at the top and without an open panel).
let renderedView: string | null = null;
let renderedWide: boolean | null = null;
let widthObserver: ResizeObserver | null = null;
// The last of Tag, Woche, Monat: where the way back from a menu page leads.
let lastView: ViewId = 'day';

async function reportScheduleError(error: unknown) {
  showToast(scheduleErrorMessage(error), 'danger');
  if (!isGone(error)) return;
  try { await reloadAfterWrite(); renderPage(); } catch { /* the toast above names the error */ }
}

// The number of the latest load: an older answer arriving later must not overwrite the state.
let loadSeq = 0;

async function load() {
  const seq = ++loadSeq;
  const day = todayKey();
  const [users, types, customFields, patternResult, overrides, extras, entries, preferences, householdPrefs, householdMembers, plans] = await Promise.all([
    api.get('/auth/users'),
    api.get('/schedule/shift-types'),
    api.get('/schedule/custom-fields'),
    api.get('/schedule/patterns'),
    api.get('/schedule/overrides'),
    api.get('/schedule/extras'),
    api.get(`/schedule/entries?from=${day}&to=${day}`),
    api.get('/schedule/preferences'),
    api.get('/preferences').catch(() => ({ data: {} })),
    // Already filtered (householdMemberSql()): helpers and guests get no column of their own.
    api.get('/schedule/household-members').catch(() => ({ data: [] })),
    api.get('/schedule/plans').catch(() => ({ data: [] })),
  ]);
  const patterns = patternResult.data ?? [];
  const days = await Promise.all(patterns.map((pattern: SchedulePattern) => api.get(`/schedule/patterns/${pattern.id}/days`)));
  if (seq !== loadSeq) return;
  setState({
    users: users.data ?? [],
    types: types.data ?? [],
    customFields: customFields.data ?? [],
    patterns: patterns.map((pattern: SchedulePattern, index: number) => ({ ...pattern, days: days[index].data ?? [] })),
    overrides: overrides.data ?? [],
    extras: extras.data ?? [],
    entries: entries.data?.entries ?? [],
    warnings: entries.data?.warnings ?? [],
    reminderOffsetMinutes: preferences.data?.reminderOffsetMinutes ?? null,
    weeklyHours: preferences.data?.weeklyHours ?? null,
    overtimeEnabled: preferences.data?.overtimeEnabled !== false,
    hiddenTemplates: Array.isArray(householdPrefs.data?.schedule_hidden_templates) ? householdPrefs.data.schedule_hidden_templates : [],
    weekStartPref: householdPrefs.data?.week_start ?? null,
    planCount: (plans.data ?? []).length,
  });
  // The fresh value for the date picker too, which reads it from i18n.js (#2533).
  if (state.weekStartPref) setWeekStart(state.weekStartPref);
  setMembers(householdMembers.data ?? []);
}

/** Loads the range of the open view and draws; keeps what is on screen until the answer is there. */
async function showRange({ step = null, reload = false, blend = 0 }: { step?: number | null; reload?: boolean; blend?: number } = {}) {
  if (!isViewId(activeView)) return;
  ui.view = activeView;
  if (needsShiftTypes(activeView)) { renderPage(); return; }
  // A skeleton only for the first load; afterwards the old content stays until the new one is there.
  if (reload || !covers(ui.view, ui.date) || ui.error) {
    if (!ui.from) { ui.loading = true; renderPage(); }
    if (!(await loadRange())) return;
  }
  if (step) swapPeriod(root?.querySelector<HTMLElement>('.sv-main'), step, renderPage);
  else if (blend) swapContent(root?.querySelector<HTMLElement>('.schedule-body'), renderPage, { direction: blend });
  else renderPage();
}

const VIEW_ORDER = ['day', 'week', 'month', 'statistics', 'setup', 'plans', 'subjects', 'plan'];

/** A link from the dashboard, the calendar or a reminder shows a view without making it the remembered one (#3600). */
const isTodayLink = (path: string) => /[?&]visit=1\b/.test(path);

async function activateView(view: string, { visit = false }: { visit?: boolean; step?: number | null } = {}) {
  const changed = view !== activeView;
  // The view fades in from the side it stands on in the switch.
  const blend = changed && renderedView !== null ? Math.sign(VIEW_ORDER.indexOf(view) - VIEW_ORDER.indexOf(activeView)) : 0;
  setActiveView(view);
  if (isViewId(view)) {
    lastView = view;
    if (visit) ui.view = view;
    else rememberView(view);
    if (changed) dropRailPanel();
    await showRange({ reload: changed, blend });
    return;
  }
  dropRailPanel();
  dropFill();
  const page = PAGES[view];
  const bodyEl = () => root?.querySelector<HTMLElement>('.schedule-body') ?? null;
  const paint = () => { if (blend) swapContent(bodyEl(), renderPage, { direction: blend }); else renderPage(); };
  if (needsShiftTypes(view) || !page?.activate) { paint(); return; }
  await page.activate({ step: null, paint, bodyEl });
}

async function reloadAfterWrite() {
  await load();
  if (isViewId(activeView)) await loadRange();
  else await PAGES[activeView]?.reload?.();
}

/** After days were written: a view of days needs its own range only, not the whole page's data. */
async function reloadDays() {
  if (!isViewId(activeView)) return reloadAfterWrite();
  await loadRange();
  if (ui.error) throw ui.error;
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

const icon = (name: string, className = '') => `<i data-lucide="${name}"${className ? ` class="${className}"` : ''} aria-hidden="true"></i>`;

const PAGE_TITLES: Record<string, string> = { statistics: 'schedule.tabs.statistics', setup: 'schedule.shiftTypes', plans: 'schedule.plans.title', subjects: 'schedule.plans.subjectsRooms' };
const pageTitle = (view: string) => t(PAGE_TITLES[view]);

/** The one person shown, else null. */
const onlyShown = () => { const ids = shownIds(ui.view); return ids.length === 1 ? ids[0] : null; };

function periodText() {
  if (ui.view === 'week') {
    const days = weekDaysOf(ui.date);
    // Day and month only, so the title stays one line; a week of another year names the year below.
    const year = days[3].slice(0, 4);
    const week = t('schedule.views.weekNumber', { week: isoWeek(addLocalDays(days[0], 3)) });
    return { title: `${formatDayMonth(days[0])}\u00a0\u2013 ${formatDayMonth(days[6])}`, sub: year === todayKey().slice(0, 4) ? week : `${week} \u00b7 ${year}`, current: days.includes(todayKey()) };
  }
  if (ui.view === 'month') {
    const [year, month] = ui.date.split('-').map(Number);
    const only = onlyShown();
    return { title: formatMonthYear(year, month), sub: only === null ? t('schedule.views.everyone') : personName(only), current: ui.date.slice(0, 7) === todayKey().slice(0, 7) };
  }
  return { title: dayTitle(ui.date), sub: shortDate(ui.date), current: ui.date === todayKey() };
}

const stepLabels = () => ({
  day: [t('schedule.views.prevDay'), t('schedule.views.nextDay')],
  week: [t('calendar.prevWeek'), t('calendar.nextWeek')],
  month: [t('calendar.prevMonth'), t('calendar.nextMonth')],
})[ui.view];

function periodHtml() {
  const { title, sub, current } = periodText();
  const [prev, next] = stepLabels();
  const step = (dir: string, label: string) => `<button type="button" class="btn btn--icon period-stepper__${dir === 'prev' ? 'prev' : 'next'}" data-action="sv-step" data-direction="${dir}" aria-label="${esc(label)}">${icon(`chevron-${dir === 'prev' ? 'left' : 'right'}`, 'sv-flip')}</button>`;
  return `<div class="sv-period period-stepper">${step('prev', prev)}`
    + `<button type="button" class="sv-period__title${current ? '' : ' is-away'}" data-action="sv-today"${current ? '' : ` aria-description="${esc(t('schedule.views.backToToday'))}"`}>`
    + `<span class="sv-period__main" aria-live="polite">${esc(title)}</span>`
    + `<span class="sv-period__sub">${esc(sub)}${current ? '' : ` \u00b7 <span class="sv-period__today">${esc(t('calendar.today'))}</span>`}</span></button>`
    + `${step('next', next)}</div>`;
}

function peopleHtml() {
  const all = people();
  if (all.length < 2) return '';
  const shown = shownIds(ui.view);
  if (all.length > AVATARS_MAX) {
    const faces = all.filter((person) => shown.includes(Number(person.id)));
    const names = shown.length === all.length ? t('schedule.views.everyone') : faces.map((person) => person.display_name).join(', ');
    return `<button type="button" class="sv-people sv-people--stack" data-action="sv-people" aria-haspopup="dialog" aria-label="${esc(`${t('schedule.views.people')}: ${names}`)}">`
      // Everyone is one word; a selection keeps the faces.
      + (shown.length === all.length ? `<span class="sv-people__all">${esc(names)}</span>` : renderAvatarStack(faces.map((person) => ({ ...person, color: person.avatar_color })), { size: 24, maxVisible: 2 }))
      + icon('chevron-down') + '</button>';
  }
  return `<div class="sv-people" role="group" aria-label="${esc(t('schedule.views.people'))}">${all.map((person) => {
    const id = Number(person.id);
    const on = shown.includes(id);
    const only = on && shown.length === 1;
    return `<button type="button" class="sv-people__one${on ? '' : ' is-off'}${only ? ' is-only' : ''}" data-action="sv-person" data-id="${id}" aria-pressed="${only}" aria-label="${esc(t(only ? 'schedule.views.showAll' : 'schedule.views.onlyPerson', { name: person.display_name }))}" title="${esc(person.display_name)}">${disc(id, 32)}</button>`;
  }).join('')}</div>`;
}

/** The dates a person's week has entries of its own for (what "back to the rotation" would remove). */
function weekOverrides() {
  if (ui.view !== 'week') return [];
  const only = onlyShown();
  if (only === null || !canWrite(only)) return [];
  const days = weekDaysOf(ui.date);
  return state.overrides.filter((row) => Number(row.user_id) === only && days.includes(row.date_key));
}

function menuHtml() {
  const write = !readOnly() && !needsShiftTypes(activeView);
  return popoverMenuHtml({
    id: 'schedule-menu',
    label: t('schedule.views.menu'),
    triggerClass: 'btn btn--ghost btn--icon sv-menu',
    items: [
      ...(write ? [{ action: 'sv-fill', icon: 'calendar-range', label: t('schedule.mine.fillMonth') }] : []),
      ...(write && weekOverrides().length ? [{ action: 'sv-revert-week', icon: 'undo-2', label: t('schedule.views.revertWeek') }] : []),
      { action: 'sv-plans', icon: 'repeat', label: t('schedule.plans.title') },
      { action: 'sv-types', icon: 'shapes', label: t('schedule.shiftTypes') },
      { action: 'sv-statistics', icon: 'chart-column', label: t('schedule.tabs.statistics') },
    ],
  });
}

function segmentHtml() {
  const item = (view: ViewId, label: string) => `<button type="button" class="segmented__item${activeView === view ? ' is-active' : ''}" data-action="sv-view" data-view="${view}" aria-pressed="${activeView === view}">${esc(label)}</button>`;
  return `<div class="segmented sv-views" role="group" aria-label="${esc(t('schedule.views.viewsLabel'))}">`
    + item('day', t('schedule.views.day')) + item('week', t('schedule.views.week')) + item('month', t('schedule.views.month')) + '</div>';
}

/** The header element stays (the "+" docks into its actions); only its content is drawn anew. */
const headShell = () => `<header class="page-toolbar sv-head">
    <h1 class="page-toolbar__title">${esc(t('schedule.title'))}</h1>
    <div class="sv-head__content"></div>
    <div class="page-toolbar__actions"></div>
  </header>`;

function headHtml(view: string) {
  if (isViewId(view) && isFilling()) return fillHeadHtml();
  if (!isViewId(view)) {
    const own = PAGES[view]?.headHtml?.();
    if (own) return `${own}<div class="schedule-nav"></div>`;
    return `<div class="sv-head__page"><button type="button" class="btn btn--ghost sv-back" data-action="sv-back">${icon('chevron-left', 'sv-flip')}${esc(t('common.back'))}</button>`
      + `<h2 class="sv-head__heading">${esc(pageTitle(view))}</h2></div><div class="schedule-nav"></div>`;
  }
  const empty = needsShiftTypes(view) || loadFailed;
  return `<div class="sv-head__views">${segmentHtml()}</div>`
    + `<div class="sv-head__period">${empty ? '' : periodHtml()}</div>`
    + `<div class="sv-head__people">${empty ? '' : peopleHtml()}</div>`
    + `<div class="sv-head__menu">${menuHtml()}</div>`;
}

function drawHead(view: string) {
  const content = root.querySelector<HTMLElement>('.sv-head__content');
  if (!content) return;
  content.replaceChildren();
  content.insertAdjacentHTML('beforeend', headHtml(view));
  const head = root.querySelector<HTMLElement>('.sv-head')!;
  head.classList.toggle('sv-head--page', !isViewId(view));
  head.classList.toggle('sv-head--fill', isFilling());
  window.lucide?.createIcons({ el: head });
  const segment = head.querySelector<HTMLElement>('.sv-views');
  if (segment) attachSegmentIndicator(segment, { key: 'schedule-views' });
}

// ---------------------------------------------------------------------------
// Body
// ---------------------------------------------------------------------------

/** What the right-hand column shows while no editor is open: the chosen day. */
function railFallback() {
  if (ui.view === 'month') return `${freeHtml()}${monthDayHtml()}`;
  return `${dayHeading(ui.date)}${freeHtml()}${dayCardHtml(ui.date, shownIds(ui.view))}`
    + `<p class="sv-rail__hint">${esc(t('schedule.views.clickPerson'))}</p>`;
}

const loadingHtml = () => `<div role="status"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows: 4, lines: 2 })}</div>`;

function viewHtml() {
  const wide = isWide();
  if (needsShiftTypes(activeView)) {
    // Lessons and fixed times need no shift type: the way to them stands under the first action.
    const plans = readOnly() ? '' : `<button type="button" class="btn btn--ghost sp-orplan" data-action="sv-plans">${esc(t('schedule.plans.orPlan'))}</button>`;
    return { main: `<section class="schedule-library schedule-library--empty">${emptyPlanningNeedsTypesState()}${plans}</section>`, rail: '' };
  }
  if (isFilling()) {
    return wide ? { main: fillGridHtml(), rail: fillBarHtml() } : { main: fillGridHtml() + fillBarHtml(), rail: '' };
  }
  if (ui.loading || ui.error) return { main: ui.error ? '' : loadingHtml(), rail: '' };
  const main = ui.view === 'day' ? renderDay(wide) : ui.view === 'week' ? renderWeek(wide) : renderMonth(wide);
  const column = wide && (ui.view !== 'week' || railPanel || contentWidth() >= WEEK_RAIL_MIN);
  return { main, rail: column ? railHtml(railFallback()) : '' };
}

const warningsHtml = () => (state.warnings.length
  ? '<div class="schedule-warnings" role="status">' + state.warnings.map((warning) => '<p>' + esc(t('schedule.overlapWarning', { date: dateText(warning.date_key), user: userName(warning.user_id) })) + '</p>').join('') + '</div>'
  : '');

function renderShell() {
  root.replaceChildren();
  root.insertAdjacentHTML('beforeend', `<div class="schedule-page app-page app-page--full" data-composition="full">
    ${headShell()}
    <div class="schedule-today-slot"></div>
    <div class="schedule-body" id="schedule-body"></div>
  </div>`);
  wirePeriodArrowKeys(root.querySelector<HTMLElement>('.sv-head'));
  root.addEventListener('submit', (event: UiEvent) => PAGES[activeView]?.onSubmit?.(event));
  installPopoverMenus(root);
  root.addEventListener('click', (event: UiEvent) => {
    const actionButton = event.target.closest('[data-action]');
    if (actionButton) void action(actionButton);
  });
  root.addEventListener('change', (event: UiEvent) => PAGES[activeView]?.onChange?.(event));
  root.addEventListener('input', (event: UiEvent) => PAGES[activeView]?.onInput?.(event));
  root.addEventListener('keydown', (event: UiEvent) => {
    if (event.key === 'Escape' && railPanel && !isFilling()) { event.preventDefault(); closeRail(); return; }
    if (onGridKey(event)) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target.closest('[role="button"][data-action]');
    if (!target || target !== event.target) return;
    event.preventDefault();
    void action(target);
  });
}

const linkedDate = () => new URLSearchParams(window.location?.search ?? '').get('date');

/** A linked day leaves the address once another one is shown: a reload stays where the person paged to. */
function dropLinkedDate() {
  const linked = linkedDate();
  if (linked === null || linked === ui.date || !/^\/schedule(?:\/|$)/.test(window.location.pathname)) return;
  const query = new URLSearchParams(window.location.search);
  query.delete('date');
  const path = window.location.pathname + (query.size ? `?${query}` : '');
  history.replaceState({ path }, '', path);
}

function renderPage() {
  const body = root?.querySelector<HTMLElement>('.schedule-body');
  if (!body) return;
  const sameView = renderedView === activeView;
  renderedView = activeView;
  dropLinkedDate();
  const oldPort = body.querySelector<HTMLElement>('.page-scrollport');
  const keep = sameView && oldPort ? { top: oldPort.scrollTop, rail: body.querySelector<HTMLElement>('.sv-rail')?.scrollTop ?? 0, across: body.querySelector<HTMLElement>('.sv-weekwrap')?.scrollLeft ?? 0 } : null;
  // The control that had the focus gets it again after the redraw.
  const focused = document.activeElement && root.contains?.(document.activeElement) ? document.activeElement as HTMLElement : null;
  const focusKey = sameView && focused?.dataset?.action
    ? `[data-action="${focused.dataset.action}"]${['date', 'user', 'direction', 'id', 'view', 'mode'].filter((key) => focused.dataset[key] !== undefined).map((key) => `[data-${key}="${focused.dataset[key]}"]`).join('')}` : '';
  const rail = body.querySelector<HTMLElement>('.sv-rail');
  const railFocus = sameView && rail && typeof CSS !== 'undefined' ? controlKey(rail) : '';
  drawHead(activeView);
  // Somebody types in the right-hand column: the page is drawn around that box, which stays where it is.
  const inUse = sameView && isViewId(activeView) && isWide() ? railInUse(body) : null;
  const into = inUse ? document.createElement('div') : body;
  into.replaceChildren();
  renderedWide = isWide();
  if (isViewId(activeView)) {
    ui.view = activeView;
    const { main, rail } = viewHtml();
    into.insertAdjacentHTML('beforeend', `<div class="sv-root sv-root--${activeView}${rail ? ' has-rail' : ''}${isFilling() ? ' is-filling' : ''}">`
      + `<div class="schedule-content page-scrollport sv-main" data-scroll-port="schedule">${main}</div>`
      + (rail ? `<aside class="sv-rail">${rail}</aside>` : '') + '</div>');
    const twin = inUse ? twinOf(into, inUse) : null;
    if (inUse && !patchAround(body, into, inUse, twin)) body.replaceChildren(...into.childNodes);
    if (ui.error && !needsShiftTypes(activeView)) {
      mountLoadError(body.querySelector<HTMLElement>('.sv-main'), { title: t('common.errorOccurred'), error: ui.error, retryLabel: t('common.retry'), onRetry: () => { void showRange(); } });
    }
  } else {
    const page = PAGES[activeView];
    const panel = needsShiftTypes(activeView) ? `<section class="schedule-library schedule-library--empty">${emptyPlanningNeedsTypesState()}</section>` : page.render();
    const content = `<div class="schedule-content page-scrollport" data-scroll-port="schedule">${panel}</div>`;
    const rail = page.rail && railPanel && isWide() ? railHtml('') : '';
    body.insertAdjacentHTML('beforeend', rail ? `<div class="sv-root sv-root--page has-rail">${content.replace('schedule-content ', 'schedule-content sv-main ')}<aside class="sv-rail">${rail}</aside></div>` : content);
    if (!needsShiftTypes(activeView)) page.renderNav?.();
  }
  const slot = root.querySelector<HTMLElement>('.schedule-today-slot');
  if (slot) { slot.replaceChildren(); slot.insertAdjacentHTML('beforeend', warningsHtml()); }
  updateScheduleFab();
  window.lucide?.createIcons({ el: body });
  const port = body.querySelector<HTMLElement>('.page-scrollport');
  if (port && keep) port.scrollTop = keep.top;
  if (keep) {
    const rail = body.querySelector<HTMLElement>('.sv-rail');
    const across = body.querySelector<HTMLElement>('.sv-weekwrap');
    if (rail) rail.scrollTop = keep.rail;
    if (across) across.scrollLeft = keep.across;
  }
  if (isViewId(activeView)) {
    fitWords(root);
    markMore(root);
    if (isFilling()) {
      mountFill(root);
      const fillMode = root.querySelector<HTMLElement>('.sv-fill__mode');
      if (fillMode) attachSegmentIndicator(fillMode, { key: 'schedule-fill-mode' });
    }
    mountRail(root);
    markEdited(root);
    const mode = body.querySelector<HTMLElement>('.sv-mode');
    if (mode) attachSegmentIndicator(mode, { key: 'schedule-day-mode' });
  } else if (!needsShiftTypes(activeView)) {
    PAGES[activeView].afterRender?.(body);
    mountRail(root);
  }
  revealNow(body);
  // The column is drawn anew with the page: the keyboard stays on the control it was on.
  if (railFocus) root.querySelector<HTMLElement>(`.sv-rail ${railFocus}`)?.focus({ preventScroll: true });
  if (focusKey) root.querySelector<HTMLElement>(focusKey)?.focus({ preventScroll: true });
}

/** The week cell whose day stands in the right-hand column: marked, and scrolled back into sight. */
function markEdited(host: HTMLElement) {
  const at = railPanel?.target?.();
  if (!at) return;
  const cell = host.querySelector<HTMLElement>(`.sv-week .sv-cell[data-user="${at.userId}"][data-date="${at.dateKey}"]`);
  cell?.classList.add('is-edited');
  cell?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

/** Escape closes the right-hand column and goes back to the cell it was opened from. */
async function closeRail() {
  if (panelHasInput() && !(await mayDropPanel())) return;
  const at = railPanel?.target?.();
  const back = railPanel?.returnFocus?.();
  dropRailPanel();
  renderPage();
  if (back) { root?.querySelector<HTMLElement>(back)?.focus(); return; }
  // One person's own control for that day, else the day's cell in the month.
  if (at) (root?.querySelector<HTMLElement>(`[data-action][data-date="${at.dateKey}"][data-user="${at.userId}"]`) ?? root?.querySelector<HTMLElement>(`[data-grid] [data-date="${at.dateKey}"]`))?.focus();
}

let nowShown = false;

/** A timeline that opens scrolls down to the current time; later draws leave the scroll where the person put it. */
function revealNow(body: HTMLElement) {
  const line = body.querySelector<HTMLElement>('.sv-timeline .sv-nowline');
  if (!line) { nowShown = false; return; }
  if (nowShown) return;
  nowShown = true;
  const port = body.querySelector<HTMLElement>('.page-scrollport');
  if (!port?.getBoundingClientRect || !line.getBoundingClientRect) return;
  const below = line.getBoundingClientRect().top - port.getBoundingClientRect().top - port.clientHeight * 0.6;
  if (below > 0) port.scrollTop += below;
}

// The column appears and goes with the width; words are measured again.
function watchWidth() {
  widthObserver?.disconnect();
  if (typeof ResizeObserver === 'undefined') return;
  const body = root.querySelector<HTMLElement>('.schedule-body');
  if (!body) return;
  let width = body.clientWidth;
  widthObserver = new ResizeObserver(() => {
    if (!hasRail() || body.clientWidth === width) return;
    width = body.clientWidth;
    if (isWide() !== renderedWide) { if (!isWide()) dropRailPanel(); renderPage(); }
    else fitWords(root);
  });
  widthObserver.observe(body);
}

// ---------------------------------------------------------------------------
// The action button
// ---------------------------------------------------------------------------

/** What the "+" adds: without a shift type that type; on the views an entry; on the shift types a type. */
function scheduleFabIntent(view = activeView) {
  if (needsShiftTypes(view)) return { view: 'setup' };
  if (isViewId(view)) return { view: 'entry' };
  return { view: PAGES[view]?.fabIntent() ?? null };
}

const FAB_LABELS: Record<string, string> = { plans: 'newLabel.schedulePlan', subjects: 'newLabel.scheduleSubject' };

function updateScheduleFab() {
  if (!scheduleFab) return;
  const intent = scheduleFabIntent(activeView).view;
  setPageFabAction(scheduleFab, {
    label: intent === 'setup' ? t('schedule.createShiftType') : t('schedule.addEntry'),
    dockLabel: intent === 'setup' ? t('newLabel.scheduleShiftType') : t('newLabel.scheduleEntry'),
    // The plan pages name what their "+" makes.
    ...(intent && FAB_LABELS[intent] ? { label: t(FAB_LABELS[intent]), dockLabel: t(FAB_LABELS[intent]) } : {}),
    hidden: readOnly() || intent === null || isFilling(),
    onClick: () => openCreateEntry(scheduleFabIntent(activeView).view ?? 'entry'),
  });
}

/** `openDialog('create', view, options)`: a shift type, a rotation, a further shift, or "what do you want to enter?". */
function openCreateEntry(view: string, options: { mode?: string; userId?: number | null; dateKey?: string | null } = {}) {
  if (readOnly()) return;
  if (options.mode === 'pattern') return openRotationEditor({ userId: options.userId ?? null });
  if (options.mode === 'add') return openExtraCreate({ userId: options.userId, dateKey: options.dateKey });
  if (view === 'setup') return openTypeDialog();
  if (view === 'plans') return openTemplates();
  if (view === 'subjects') return void subjectsView.actions['subject-new'](null as unknown as HTMLElement);
  return openAddDialog({ userId: onlyShown(), dateKey: ui.date });
}

/** Filling a month happens in place in Monat. */
async function openFill({ userId = null, month = null }: { userId?: number | null; month?: string | null } = {}) {
  const startMonth = month ?? ui.date.slice(0, 7);
  const person = userId ?? onlyShown() ?? null;
  dropRailPanel();
  if (ui.date.slice(0, 7) !== startMonth) ui.date = startMonth === todayKey().slice(0, 7) ? todayKey() : `${startMonth}-01`;
  // To Monat FIRST: the leave guard of a running fill would end it on this very navigation.
  if (activeView !== 'month') await navigate(scheduleRouteForView('month'));
  if (!(await startFill({ userId: person, month: startMonth }))) return;
  await showRange();
  root?.querySelector<HTMLElement>('[data-brush][aria-pressed="true"]')?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** The same day in the neighbouring month; a 31st becomes the last day of a shorter one. */
function sameDayInMonth(dateKey: string, delta: number) {
  const [year, month] = dateKey.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + delta, 1));
  const key = `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}`;
  const last = Number(monthPeriodKeys(key).to.slice(8, 10));
  return `${key}-${String(Math.min(Number(dateKey.slice(8, 10)), last)).padStart(2, '0')}`;
}

async function showDate(dateKey: string, step: number | null = null) {
  if (!(await mayDropPanel())) return;
  ui.date = dateKey;
  // An open editor belongs to the day it was opened for.
  dropRailPanel();
  await showRange({ step });
}

function openPeople() {
  const all = people();
  const shown = shownIds(ui.view);
  const items = [
    { value: 'all', label: t('schedule.views.allPeople', { count: all.length }), active: shown.length === all.length, swatchColor: null, swatchLabel: '' },
    ...all.map((person) => ({ value: String(person.id), label: String(person.display_name ?? ''), active: shown.length === 1 && shown[0] === Number(person.id), swatchColor: person.avatar_color ?? null, swatchLabel: String(person.display_name ?? '').slice(0, 1) })),
  ];
  const panel = openFilterSheet({
    title: t('schedule.views.people'),
    groups: [{ heading: '', html: filterChipsHtml('sv-person', t('schedule.views.people'), items) }],
    resetLabel: null,
    anchor: () => root?.querySelector<HTMLElement>('[data-action="sv-people"]') ?? null,
  });
  panel?.addEventListener('click', (event: UiEvent) => {
    const chip = event.target.closest?.('[data-filter="sv-person"]');
    if (!chip) return;
    rememberFilter(chip.dataset.value === 'all' ? 'all' : [Number(chip.dataset.value)]);
    const now = shownIds(ui.view);
    panel.querySelectorAll<HTMLElement>('[data-filter="sv-person"]').forEach((el) => {
      const on = el.dataset.value === 'all' ? now.length === all.length : now.length === 1 && now[0] === Number(el.dataset.value);
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    renderPage();
  });
}

async function goTo(view: string, search = '') {
  await navigate(scheduleRouteForView(view) + search);
}

const VIEW_ACTIONS: Record<string, (button: HTMLElement) => unknown> = {
  'sv-view': (button) => goTo(button.dataset.view!),
  'sv-back': () => goTo(BACK[activeView] ?? lastView),
  'sv-plans': () => goTo('plans'),
  'sv-statistics': () => goTo('statistics'),
  'sv-types': () => goTo('setup'),
  'sv-fold': (button) => toggleFold(button.dataset.fold!),
  'go-to-shift-types': () => goTo('setup'),
  'sv-step': (button) => {
    const delta = button.dataset.direction === 'prev' ? -1 : 1;
    const next = ui.view === 'month' ? sameDayInMonth(ui.date, delta) : addLocalDays(ui.date, delta * (ui.view === 'week' ? 7 : 1));
    return showDate(next, delta);
  },
  'sv-today': () => { if (ui.date !== todayKey()) return showDate(todayKey(), todayKey() < ui.date ? -1 : 1); },
  'sv-date': (button) => showDate(button.dataset.date!),
  // The head of a day in the week leads into that day.
  'sv-day-head': async (button) => { ui.date = button.dataset.date!; await goTo('day'); },
  'sv-month-day': (button) => showDate(button.dataset.date!),
  'sv-mode': (button) => { rememberDayMode(button.dataset.mode === 'timeline' ? 'timeline' : 'list'); renderPage(); },
  'sv-person': (button) => { rememberFilter(toggledFilter(Number(button.dataset.id), shownIds(ui.view))); renderPage(); },
  'sv-people': () => openPeople(),
  'sv-open': (button) => openDaySheet({ userId: Number(button.dataset.user), dateKey: button.dataset.date!, lesson: button.dataset.lesson ? Number(button.dataset.lesson) : null }),
  'sv-rail-close': () => { dropRailPanel(); renderPage(); },
  'sv-fill': () => openFill(),
  'sv-revert-week': async () => {
    const rows = weekOverrides();
    if (!rows.length) return;
    await revertDays({ userId: rows[0].user_id, rows, confirm: true, detail: t('schedule.mine.revertWeekDetail', { count: rows.length }) });
  },
};

// Every data-action of this page that does not write. A positive list, so a writing action added later is locked
// for read-only members by default.
const READ_SAFE_ACTIONS = new Set<string>([
  ...Object.keys(VIEW_ACTIONS).filter((name) => name !== 'sv-fill' && name !== 'sv-revert-week'),
  ...Object.values(PAGES).flatMap((page) => page.readSafeActions),
]);

async function action(button: HTMLElement) {
  const name = button.dataset.action ?? '';
  if (readOnly() && !READ_SAFE_ACTIONS.has(name)) return;
  try {
    if (VIEW_ACTIONS[name]) { await VIEW_ACTIONS[name](button); return; }
    const pageAction = PAGES[activeView]?.actions[name] ?? PAGES.setup.actions[name] ?? PAGES.statistics.actions[name];
    if (pageAction) {
      // `{ reload: true, asked }`: a deletion is through - load, draw, say.
      const result = await pageAction(button);
      if (!result?.reload) return;
      await reloadAfterSave(() => reloadAfterWrite());
      renderPage();
      if (result.asked) refocusAfterRender();
      showToast(t('schedule.deleted'), 'success');
      return;
    }
    if (name === 'open-create') openCreateEntry('entry', { mode: button.dataset.mode || 'pattern' });
  } catch (error) {
    await reportScheduleError(error);
  }
}

// Arrow keys move through the cells of the week table and the month grid; past the edge of a month the
// neighbouring one is shown.
function onGridKey(event: UiEvent) {
  const cell = event.target.closest?.('[data-grid] [data-action]');
  if (!cell || isFilling() || event.altKey || event.ctrlKey || event.metaKey) return false;
  const rtl = document.documentElement?.dir === 'rtl' ? -1 : 1;
  const table = cell.closest('table');
  if (table) {
    const moves: Record<string, [number, number]> = { ArrowLeft: [0, -rtl], ArrowRight: [0, rtl], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    const move = moves[event.key!];
    if (!move) return false;
    event.preventDefault();
    const next = table.querySelector(`[data-row="${Number(cell.dataset.row) + move[0]}"][data-col="${Number(cell.dataset.col) + move[1]}"]`) as HTMLElement | null;
    if (next) { cell.tabIndex = -1; next.tabIndex = 0; next.focus(); }
    return true;
  }
  const date = cell.dataset.date;
  // Enter on a day of the month goes on into its list.
  if (event.key === 'Enter' && !isImeComposing(event as unknown as KeyboardEvent)) {
    event.preventDefault();
    void showDate(date).then(() => root?.querySelector<HTMLElement>('.sv-following [data-action]')?.focus());
    return true;
  }
  const steps: Record<string, number> = { ArrowLeft: -rtl, ArrowRight: rtl, ArrowUp: -7, ArrowDown: 7 };
  let target: string | null = null;
  if (steps[event.key!] !== undefined) target = addLocalDays(date, steps[event.key!]);
  else if (event.key === 'Home' || event.key === 'End') target = addLocalDays(startOfLocalWeekKey(date, weekStart()), event.key === 'Home' ? 0 : 6);
  else if (event.key === 'PageUp' || event.key === 'PageDown') target = sameDayInMonth(date, event.key === 'PageUp' ? -1 : 1);
  if (!target) return false;
  event.preventDefault();
  void showDate(target).then(() => root?.querySelector<HTMLElement>(`[data-grid] [data-date="${target}"]`)?.focus());
  return true;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** The bare root and the old addresses show their view afterwards: replaceState, no further history entry. */
function normaliseUrl(view: string) {
  // Only an address of the shift plan is ours to write (#3563).
  if (!/^\/schedule(?:\/|$)/.test(window.location?.pathname ?? '')) return;
  const resolved = scheduleRouteForView(view);
  if (window.location && window.location.pathname !== resolved) history.replaceState({ path: resolved }, '', resolved);
}

export async function render(container: HTMLElement, { user, signal }: { user?: { id?: number | null; role?: string } | null; signal?: AbortSignal } = {}) {
  setRoot(container);
  setCurrentUserId(user?.id ?? null);
  setCanManageOthers(user?.role === 'admin');
  dropFill();
  dropRailPanel();
  resetUi();
  lastView = ui.view;
  renderedView = null;
  // Leaving the page closes the right-hand column as closing it by hand does: typed text is saved, not lost.
  signal?.addEventListener('abort', dropRailPanel, { once: true });
  const requested = () => scheduleViewFromPath(window.location?.pathname ?? '') ?? savedView();
  // A load error is a state of the page: it stands under the header with "retry", not on the router's error screen.
  loadFailed = false;
  try {
    await load();
  } catch (error) {
    // Left while it waited (#3586).
    if (root !== container || signal?.aborted) return;
    loadFailed = true;
    const shown = requested();
    setActiveView(shown);
    // The address stays as it was asked for: a page that could not load writes none.
    renderShell();
    drawHead(shown);
    mountLoadError(container.querySelector<HTMLElement>('.schedule-body'), {
      title: t('common.errorOccurred'),
      error,
      retryLabel: t('common.retry'),
      onRetry: () => render(container, { user, signal }),
    });
    return;
  }
  // Left while it waited: `location` already names the next page.
  if (signal?.aborted) return;
  const view = requested();
  // `/schedule/statistics` and its choices survive a client route: start from fresh ones.
  for (const page of Object.values(PAGES)) page.reset?.();
  setActiveView(view);
  if (isViewId(view)) { ui.view = view; lastView = view; }
  // A link may name its day (the calendar's school day).
  const linked = linkedDate();
  // Only a day that exists, in years the range requests can take.
  if (view === 'day' && /^(19|2\d)\d{2}-\d{2}-\d{2}$/.test(linked ?? '') && toLocalDateKey(parseLocalDateKey(linked!)) === linked) ui.date = linked!;
  renderShell();
  scheduleFab = createPageFab({ id: 'schedule-fab', dockLabel: t('newLabel.scheduleEntry') });
  root.querySelector<HTMLElement>('.schedule-page')?.appendChild(scheduleFab);
  // The FAB stands there while the view loads, and its icon is a placeholder (#3413).
  window.lucide?.createIcons({ el: scheduleFab });
  // The address stands BEFORE loading: who leaves meanwhile must not rewrite the next page's entry.
  const visit = isTodayLink(`${window.location?.pathname ?? ''}${window.location?.search ?? ''}`);
  normaliseUrl(view);
  await activateView(view, { visit });
  if (root !== container || !container.isConnected) return;
  watchWidth();
  window.lucide?.createIcons({ el: root });
}

/** Soft navigation between the schedule's addresses (called by the router when the module is drawn). */
export async function update({ path }: { path?: string } = {}) {
  if (!root?.isConnected || loadFailed) return false;
  const next = scheduleViewFromPath(path || window.location.pathname) ?? activeView;
  const visit = isTodayLink(`${path || window.location.pathname}${window.location?.search ?? ''}`);
  normaliseUrl(next);
  if (next !== activeView) {
    // A sheet of the page that is left does not travel along.
    dropRailPanel();
    if (next !== 'month') dropFill();
    await activateView(next, { visit });
    return 'own-scroll';
  }
  return true;
}

// Test hooks: the state a page visit survives, back to "module freshly loaded" (test/schedule-harness.js).
const freshState = structuredClone(state);
function resetForTest() {
  setState(structuredClone(freshState));
  setMembers([]);
  setActiveView('day');
  dropFill();
  dropRailPanel();
  resetUi();
  lastView = 'day';
  renderedView = null;
  loadFailed = false;
  nowShown = false;
}

/** For tests only: the state the owner choices read. */
function setOwnerContext({ users = [], people: persons = [], patterns = [], overrides = [], extras = [], me = null, mayManageOthers = false }: { users?: SchedulePerson[]; people?: SchedulePerson[]; patterns?: SchedulePattern[]; overrides?: ScheduleOverride[]; extras?: ScheduleExtra[]; me?: number | null; mayManageOthers?: boolean } = {}) {
  setState({ ...state, users, patterns, overrides, extras });
  setMembers(persons);
  setCurrentUserId(me);
  setCanManageOthers(mayManageOthers);
}

export const __test = {
  resetForTest,
  ...Object.assign({}, ...Object.values(PAGES).map((page) => page.testApi)),
  ...typeDialogTestApi,
  ...rotationTestApi,
  action, reportMissingShiftTypes, scheduleFabIntent, formField, reminderOffsetField, emptyPatternState,
  scheduleState: () => state, userOptions, setOwnerContext, wireRangeFollow, reportReversedRange, saveCreatedSchedule, saveCustomField, savePatternEdit: saveRotation,
  setActiveViewForTest: setActiveView, setRootForTest: (element: HTMLElement) => { setRoot(element); }, scheduleErrorMessage, VIEWS: PAGES,
  ui, members: () => members, cancelFill, fillContext, isFilling,
};
