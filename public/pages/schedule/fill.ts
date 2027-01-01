// Filling a month, in place in Monat (issue #3124): pick a shift on the brush bar and tap days (mouse: drag over
// several), or "one after the other": each tap on a shift fills the next day. Saved once a person with
// PUT /schedule/overrides/bulk; until then everything is marked unsaved, can be undone step by step and leaving
// asks first. State and saving: month-editor-state.ts (DOM-free, tested).
import { showToast } from '/utils/toast-show.ts';
import type { MonthEditorSession, SchedulePerson, ShiftType, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, formatMonthYear } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { confirmModal, beginModalOpen, openModal, closeModal } from '/components/modal/index.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { isApplePlatform } from '/shell/router/shortcuts.ts';
import { todayKey, addLocalDays, weekStartIndex, weekdayOrder, isWeekendKey } from '/shared/date.ts';
import { dateText, dayNumberText } from '/utils/date-format.ts';
import { setLeaveGuard } from '/utils/leave-guard.ts';
import { withBusy } from '/utils/tactile.ts';
import { state as pageState, canWrite, readOnly, tally, formatHours, scheduleErrorMessage, requestReload, renderSchedulePage, shiftTypeGroups, retiredTypeIds, weekdayShortByIndex, members, currentUserId } from './shared.ts';
import { freshOverrides, offerDaysUndo, quickTypes } from './day-sheet.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import {
  FREE, CLEAR, typeValue, typeIdOf, monthOf, monthStart, shiftMonth, gridDays, nextDayInMonth,
  buildBaseline, createEditorState, setBaseline, viewOf, beginStroke, endStroke, applyValue, undoStroke,
  pendingCount, pendingByUser, valueCounts, monthEntries, detailLoss, lessonDays, savePending, valueForKey,
} from './month-editor-state.ts';
import { rotationTypeIdsOn } from './rotation.ts';
import { breakable, colorStyle, disc, wordHtml, fitWords } from './parts.ts';

type CellView = ReturnType<typeof viewOf>;
const EDITOR_NS = 'schedule.editor.';
const te = (key: string, params?: Record<string, unknown>) => t(EDITOR_NS + key, params);

let ed: MonthEditorSession | null = null;
let root: HTMLElement | null = null;
let dropGuard: (() => void) | null = null;
let wiring: AbortController | null = null;

export const isFilling = () => ed !== null;

const cellEl = (dateKey: string) => root?.querySelector<HTMLElement>(`.sv-fill [data-date="${dateKey}"]`) ?? null;
const isRtl = () => document.documentElement?.dir === 'rtl';

function replaceHtml(el: HTMLElement, html: string) {
  el.replaceChildren();
  el.insertAdjacentHTML('beforeend', html);
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

// The base state is loaded ONCE a person and month: a rotation changed elsewhere while filling keeps the old state
// here (a stroke that equals it falls away as nothing to do).
async function ensureBaseline(userId: number, month: string) {
  const session = ed!;
  const key = `${userId}|${month}`;
  if (session.loaded.has(key)) return;
  const days = gridDays(month, session.weekStart);
  const range = `from=${days[0]}&to=${days[days.length - 1]}&user_id=${userId}`;
  // The entries do not show values of fields taken off a shift type; the stored days name them.
  const [response, stored] = await Promise.all([api.get(`/schedule/entries?${range}`), api.get(`/schedule/overrides?${range}`)]);
  if (ed !== session) return;
  const detached = ((stored?.data ?? []) as { date_key: string; detached_field_values?: object }[]).filter((row) => row.detached_field_values).map((row) => row.date_key);
  setBaseline(session.st, userId, buildBaseline(response?.data?.entries ?? [], days, new Set(detached)));
  session.loaded.add(key);
}

// ---------------------------------------------------------------------------
// Markup
// ---------------------------------------------------------------------------

function whatText(view: CellView) {
  if (view.source === 'cleared') return te('backToPlan');
  if (view.value === FREE) return t('schedule.freeDay');
  if (view.value) return ed!.typeById.get(typeIdOf(view.value))?.name ?? '';
  return te('cellEmpty');
}

function cellLabel(dateKey: string, view: CellView) {
  let text = whatText(view);
  if (view.source === 'pattern') text = te('cellFromPlan', { what: text });
  if (view.lessons) text = `${text}, ${t('schedule.plans.lessonsOnDay', { count: view.lessons })}`;
  if (view.hasNote || view.hasFields) text = te('cellWithNote', { what: text });
  if (view.pending) text = te('cellPending', { what: text });
  return `${dateText(dateKey, { weekday: true, year: true })}: ${text}`;
}

const typeOfValue = (value: string | undefined) => (value && value !== FREE ? ed!.typeById.get(typeIdOf(value)) ?? null : null);

function cellBody(view: CellView) {
  if (view.source === 'cleared') return `<span class="sv-month__cont" title="${esc(te('backToPlan'))}"><i data-lucide="rotate-ccw" aria-hidden="true"></i></span>`;
  const values: string[] = view.rowValues;
  const type = typeOfValue(values[0]);
  const word = type ? wordHtml(breakable(type.name), type.short_code, 'sv-month__word') : values[0] === FREE ? wordHtml(t('schedule.day.freeShort'), '', 'sv-month__word') : '';
  return word + (values.length > 1 ? `<span class="sv-month__more">+${values.length - 1}</span>` : '');
}

function cellClasses(dateKey: string, view: CellView) {
  const classes = ['sv-month__day'];
  if (monthOf(dateKey) !== ed!.month) classes.push('is-outside');
  else {
    if (isWeekendKey(dateKey)) classes.push('is-weekend');
    if (typeOfValue(view.rowValues[0])) classes.push('sv-shift', ...(view.source === 'pattern' ? ['sv-shift--plan'] : []));
  }
  if (dateKey === todayKey()) classes.push('is-today');
  if (view.pending) classes.push('is-pending');
  if (ed!.mode === 'sequence' && dateKey === ed!.cursor && !ed!.sequenceDone) classes.push('is-next');
  return classes.join(' ');
}

const styleOf = (view: CellView) => {
  const type = typeOfValue(view.rowValues[0]);
  return type ? colorStyle(type) : '';
};

// A day outside the month is orientation only: no brush, no shift.
function cellHtml(dateKey: string) {
  const view = viewOf(ed!.st, ed!.userId, dateKey);
  const outside = monthOf(dateKey) !== ed!.month;
  return `<button type="button" role="gridcell" class="${cellClasses(dateKey, view)}"${outside ? ' aria-disabled="true"' : styleOf(view)} data-date="${dateKey}"`
    + ` tabindex="${dateKey === ed!.cursor ? '0' : '-1'}" aria-label="${esc(outside ? dateText(dateKey, { weekday: true, year: true }) : cellLabel(dateKey, view))}">`
    + `<span class="sv-month__num" aria-hidden="true">${esc(dayNumberText(Number(dateKey.slice(8))))}</span>`
    + (!outside && (view.hasNote || view.hasFields) ? `<i data-lucide="sticky-note" class="sv-fill__note" title="${esc(te('hasNote'))}" aria-hidden="true"></i>` : '')
    + (!outside && view.lessons ? '<i data-lucide="graduation-cap" class="sv-fill__lessons" aria-hidden="true"></i>' : '')
    + (!outside && view.extras ? `<span class="sv-fill__extra" title="${esc(te('extraShift'))}">+${view.extras}</span>` : '')
    + `<span class="sv-month__body" aria-hidden="true">${outside ? '' : cellBody(view)}</span></button>`;
}

function gridHtml() {
  const days = gridDays(ed!.month, ed!.weekStart);
  const head = weekdayOrder(ed!.weekStart).map((index) => `<span role="columnheader" class="sv-month__weekday">${esc(weekdayShortByIndex(index))}</span>`).join('');
  let html = `<div class="sv-month__week sv-month__week--head" role="row">${head}</div>`;
  for (let index = 0; index < days.length; index += 7) {
    html += `<div class="sv-month__week" role="row">${days.slice(index, index + 7).map(cellHtml).join('')}</div>`;
  }
  return html;
}

const monthLabel = () => {
  const [year, month] = ed!.month.split('-').map(Number);
  return formatMonthYear(year, month);
};

export function fillHeadHtml() {
  const [year, month] = ed!.month.split('-').map(Number);
  return `<div class="sv-fill__head">
    <button type="button" class="btn btn--secondary" data-fill="cancel">${esc(t('common.cancel'))}</button>
    <div class="sv-fill__title">
      <button type="button" class="btn btn--icon btn--ghost" data-fill="prev" aria-label="${esc(t('calendar.prevMonth'))}"><i data-lucide="chevron-left" class="sv-flip" aria-hidden="true"></i></button>
      <div><h2>${esc(t('schedule.views.fillTitle', { month: formatMonthYear(year, month) }))}</h2><p data-summary></p></div>
      <button type="button" class="btn btn--icon btn--ghost" data-fill="next" aria-label="${esc(t('calendar.nextMonth'))}"><i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button>
    </div>
    <button type="button" class="btn btn--primary" data-fill="save">${esc(t('schedule.views.fillDone'))}</button>
  </div>`;
}

function brushHtml(value: string, { name, short = '', type = null, icon = '', key = '' }: { name: string; short?: string | null; type?: ShiftType | null; icon?: string; key?: string }) {
  return `<button type="button" class="sv-brush${type ? ' sv-shift' : ''}"${type ? colorStyle(type) : ''} data-brush="${esc(value)}" aria-pressed="false">`
    + (icon ? `<i data-lucide="${icon}" aria-hidden="true"></i>` : '')
    + wordHtml(name, short, 'sv-brush__name')
    + (key ? `<kbd class="sv-brush__key" aria-hidden="true">${esc(key)}</kbd>` : '')
    + '<span class="sv-brush__count" data-count hidden aria-hidden="true"></span><span class="sr-only" data-count-sr></span></button>';
}

/** The brush bar: at the bottom on a phone, in the right-hand column on a wide page. */
export function fillBarHtml() {
  const session = ed!;
  // "Free" and "clear" first, then what this person uses; the number keys keep the order of the shift types.
  const own = quickTypes(session.userId).map((type) => Number(type.id));
  const retired = retiredTypeIds();
  const ordered = [...session.types].sort((a, b) => Number(own.includes(Number(b.id))) - Number(own.includes(Number(a.id))));
  const typeBrushes = ordered.map((type: ShiftType) => {
    const index = session.types.indexOf(type);
    const html = brushHtml(typeValue(type.id), { name: type.name, short: type.short_code, type, key: index < 9 ? String(index + 1) : '' });
    const extra = retired.has(Number(type.id)) ? ' sv-brush--retired' : '';
    return own.includes(Number(type.id)) ? html : html.replace('class="sv-brush', 'class="sv-brush sv-brush--more' + extra);
  }).join('');
  const more = ordered.some((type) => !own.includes(Number(type.id)))
    ? `<button type="button" class="sv-brush sv-brush--all${retired.size ? ' has-retired' : ''}" data-all-brushes aria-expanded="${session.allBrushes}">${wordHtml(t('schedule.views.moreTypes'), '', 'sv-brush__name')}</button>` : '';
  const brushes = brushHtml(FREE, { name: t('schedule.day.freeShort'), key: '0' })
    + brushHtml(CLEAR, { name: te('brushClear'), icon: 'eraser' })
    + typeBrushes + more;
  const chips = session.people.length > 1 ? `<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.owner'))}">${session.people.map((person: SchedulePerson) => `<button type="button" class="filter-chip" data-fill-person="${person.id}" aria-pressed="false">${disc(person.id, 20)}${esc(person.display_name)}</button>`).join('')}</div>` : '';
  const mode = (id: string, label: string) => `<button type="button" class="segmented__item" data-mode="${id}" aria-pressed="false">${esc(label)}</button>`;
  return `<div class="sv-fill__bar" data-palette>
    ${chips}
    <div class="segmented sv-fill__mode" role="group" aria-label="${esc(te('modeLabel'))}">${mode('paint', te('modePaint'))}${mode('sequence', te('modeSequence'))}</div>
    <div class="sv-fill__guide"><p data-hint aria-live="polite"></p><button type="button" class="btn btn--ghost btn--sm" data-undo><i data-lucide="undo-2" aria-hidden="true"></i>${esc(t('common.undo'))}</button></div>
    <div class="sv-fill__brushes${session.allBrushes ? ' is-all' : ''}" role="group" aria-label="${esc(te('brushLabel'))}">${brushes}</div>
    <p class="sv-fill__keys">${esc(te('keysHint', { undoKey: isApplePlatform() ? '\u2318Z' : 'Ctrl+Z' }))}</p>
  </div>`;
}

export const fillGridHtml = () => `<div class="sv-month sv-month--single sv-fill" role="grid" aria-label="${esc(monthLabel())}" data-grid>${gridHtml()}</div>`;

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

function updateCell(dateKey: string) {
  const cell = cellEl(dateKey);
  if (!cell || monthOf(dateKey) !== ed!.month) return;
  const view = viewOf(ed!.st, ed!.userId, dateKey);
  cell.className = cellClasses(dateKey, view);
  cell.style.cssText = typeOfValue(view.rowValues[0]) ? `--shift-color:${colorStyle(typeOfValue(view.rowValues[0])).split('--shift-color:')[1].replace(/"$/, '')}` : '';
  cell.setAttribute('aria-label', cellLabel(dateKey, view));
  cell.tabIndex = dateKey === ed!.cursor ? 0 : -1;
  const body = cell.querySelector<HTMLElement>('.sv-month__body')!;
  replaceHtml(body, cellBody(view));
  window.lucide?.createIcons({ el: body });
  fitWords(body);
}

function hintText() {
  if (ed!.mode === 'paint') {
    const name = ed!.brush === FREE ? t('schedule.day.freeShort') : ed!.brush === CLEAR ? te('brushClear') : ed!.typeById.get(typeIdOf(ed!.brush))?.name ?? '';
    return t('schedule.views.fillPaintHint', { name });
  }
  return ed!.sequenceDone ? te('hintSequenceDone') : te('hintSequence', { date: dateText(ed!.cursor, { weekday: true }) });
}

const nameOf = (userId: number) => ed!.people.find((person: SchedulePerson) => Number(person.id) === Number(userId))?.display_name ?? String(userId);

/** Who, how many shifts and hours this month, and how much is unsaved. */
function summaryText() {
  const totals = tally(monthEntries(ed!.st, ed!.userId, ed!.month, ed!.typeById));
  const count = pendingCount(ed!.st);
  return [nameOf(ed!.userId), te('total', { shifts: totals.shifts, hours: formatHours(totals.minutes) }), count ? te('changesCount', { count }) : ''].filter(Boolean).join(' \u00b7 ');
}

/** Everything but the grid, without a redraw so the focus stays. */
function refreshChrome() {
  const session = ed;
  if (!root || !session) return;
  const counts = valueCounts(session.st, session.userId, session.month);
  for (const brush of root.querySelectorAll<HTMLElement>('[data-brush]')) {
    brush.setAttribute('aria-pressed', String(session.mode === 'paint' && session.brush === brush.dataset.brush));
    const badge = brush.querySelector<HTMLElement>('[data-count]')!;
    const n = counts.get(brush.dataset.brush) ?? 0;
    badge.hidden = !n;
    badge.textContent = n ? String(n) : '';
    brush.querySelector<HTMLElement>('[data-count-sr]')!.textContent = n ? ` ${te('countLabel', { count: n })}` : '';
  }
  for (const button of root.querySelectorAll<HTMLElement>('[data-mode]')) {
    const active = button.dataset.mode === session.mode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  for (const chip of root.querySelectorAll<HTMLElement>('[data-fill-person]')) {
    const active = Number(chip.dataset.fillPerson) === session.userId;
    chip.classList.toggle('filter-chip--active', active);
    chip.setAttribute('aria-pressed', String(active));
  }
  // While saving, the grid and the buttons are locked: a stroke now would be lost.
  root.querySelector<HTMLElement>('[data-grid]')?.toggleAttribute('inert', Boolean(session.saving));
  const hint = root.querySelector<HTMLElement>('[data-hint]');
  if (hint) hint.textContent = hintText();
  const summary = root.querySelector<HTMLElement>('[data-summary]');
  if (summary) summary.textContent = summaryText();
  const undoButton = root.querySelector<HTMLButtonElement>('[data-undo]');
  if (undoButton) undoButton.disabled = !session.st.history.length || session.saving;
  const save = root.querySelector<HTMLButtonElement>('[data-fill="save"]');
  if (save) {
    save.textContent = session.saving ? t('common.saving') : t('schedule.views.fillDone');
    save.setAttribute('aria-busy', String(session.saving));
  }
}

// ---------------------------------------------------------------------------
// Entering
// ---------------------------------------------------------------------------

function commitStroke() {
  endStroke(ed!.st);
  ed!.dragging = false;
  refreshChrome();
}

function paint(dateKey: string, value: any) {
  if (ed!.saving || monthOf(dateKey) !== ed!.month) return false;
  if (!applyValue(ed!.st, ed!.userId, dateKey, value)) return false;
  updateCell(dateKey);
  return true;
}

function paintOne(dateKey: string, value: any) {
  beginStroke(ed!.st);
  paint(dateKey, value);
  commitStroke();
}

function moveCursor(dateKey: string, { focus = true } = {}) {
  if (monthOf(dateKey) !== ed!.month) return;
  const previous = ed!.cursor;
  ed!.cursor = dateKey;
  ed!.sequenceDone = false;
  updateCell(previous);
  updateCell(dateKey);
  if (focus) cellEl(dateKey)?.focus();
  if (ed!.mode === 'sequence') refreshChrome();
}

/** One after the other: the brush bar is the input - fill the cursor day, move to the next. */
function fillCursor(value: any, { focus = false } = {}) {
  if (ed!.sequenceDone) return;
  const filled = ed!.cursor;
  paintOne(filled, value);
  const next = nextDayInMonth(filled, ed!.month);
  if (next) moveCursor(next, { focus });
  else if (ed!.mode === 'sequence') { ed!.sequenceDone = true; updateCell(filled); refreshChrome(); }
}

function undo() {
  if (ed!.saving) return;
  const touched = undoStroke(ed!.st);
  if (!touched) return;
  const first = touched[0];
  // A stroke of a person or month that is not on screen: go there, else nothing visible changes.
  if (Number(first.userId) !== ed!.userId || monthOf(first.dateKey) !== ed!.month) {
    void switchView({ userId: Number(first.userId), month: monthOf(first.dateKey), cursor: first.dateKey });
    return;
  }
  for (const { dateKey } of touched) updateCell(dateKey);
  refreshChrome();
}

function setMode(mode: string) {
  ed!.mode = mode;
  ed!.sequenceDone = false;
  updateCell(ed!.cursor);
  refreshChrome();
}

async function switchView({ userId = ed!.userId, month = ed!.month, cursor }: { userId?: number; month?: string; cursor?: string }) {
  const session = ed!;
  try {
    await ensureBaseline(userId, month);
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
    return;
  }
  if (ed !== session) return;
  session.userId = userId;
  session.month = month;
  session.cursor = cursor ?? (monthOf(todayKey()) === month ? todayKey() : monthStart(month));
  session.sequenceDone = false;
  renderSchedulePage();
}

// ---------------------------------------------------------------------------
// Leaving and saving
// ---------------------------------------------------------------------------

const askDiscard = () => confirmModal(t('modal.unsavedChanges'), { detail: t('schedule.views.fillDiscardDetail'), confirmLabel: t('modal.discardChanges'), danger: true });

const beforeUnload = (event: BeforeUnloadEvent) => {
  if (ed && pendingCount(ed.st)) event.preventDefault();
};

/** Ends filling without saving and without asking. */
export function dropFill() {
  ed = null;
  wiring?.abort();
  dropGuard?.();
  dropGuard = null;
  window.removeEventListener?.('beforeunload', beforeUnload);
}

/** Done and Cancel are gone with the fill: the focus moves to the period title instead of the document. */
function focusHeader() {
  if (typeof document === 'undefined' || document.activeElement !== document.body) return;
  document.querySelector<HTMLElement>('.sv-head [data-action="sv-today"]')?.focus();
}

export async function cancelFill() {
  if (!ed || ed.saving) return false;
  // Written out here: the focus guard reads which dialog this function closes.
  if (pendingCount(ed.st) && !(await confirmModal(t('modal.unsavedChanges'), { detail: t('schedule.views.fillDiscardDetail'), confirmLabel: t('modal.discardChanges'), danger: true }))) return false;
  dropFill();
  renderSchedulePage();
  refocusAfterRender();
  focusHeader();
  return true;
}

/** What the unsaved days hold NOW: another device may have written since filling began. */
async function reloadPending() {
  const session = ed!;
  for (const [userId, map] of session.st.pending) {
    for (const month of new Set([...map.keys()].map(monthOf))) {
      session.loaded.delete(`${userId}|${month}`);
      await ensureBaseline(userId, month);
    }
  }
}

/** The overrides of the unsaved days as they are, for undo: restore these, clear the other days. */
async function beforeSave() {
  const parts = [];
  for (const [userId, map] of ed!.st.pending) {
    if (!map.size) continue;
    const dates = [...map.keys()].sort();
    const previous = await freshOverrides(userId, dates);
    parts.push({ userId, previous, clear: dates.filter((date) => !previous.some((row: { date_key: string }) => row.date_key === date)) });
  }
  return parts;
}

/** "Keep the lessons" or "replace them"; closing the question writes nothing. */
function askLessons(count: number): Promise<'keep' | 'replace' | null> {
  return new Promise((resolve) => {
    openModal({
      title: t('schedule.plans.lessonsTitle'),
      size: 'sm',
      dirtyGuard: false,
      pointerDeadTime: true,
      content: `<div class="sp-sheet"><p>${esc(t('schedule.plans.lessonsQuestion', { count }))}</p>`
        + `<button type="button" class="btn btn--primary" data-lessons="keep">${esc(t('schedule.plans.lessonsKeep'))}</button>`
        + `<button type="button" class="btn btn--danger-outline" data-lessons="replace">${esc(t('schedule.plans.lessonsReplace'))}</button>`
        + `<button type="button" class="btn btn--secondary" data-lessons="">${esc(t('common.cancel'))}</button></div>`,
      // Closed by X, Escape or back: no answer. A button has answered before the sheet closes.
      onClose: () => resolve(null),
      onSave: (overlay: HTMLElement) => {
        overlay.addEventListener('click', (event: UiEvent) => {
          const button = event.target.closest?.('[data-lessons]');
          if (!button) return;
          resolve((button.dataset.lessons || null) as 'keep' | 'replace' | null);
          void closeModal({ force: true });
        });
      },
    });
  });
}

async function saveFill() {
  const session = ed;
  if (!session || session.saving) return;
  if (!pendingCount(session.st)) { dropFill(); renderSchedulePage(); focusHeader(); return; }
  session.saving = true;
  refreshChrome();
  // The question comes after a read: it must not open over something opened meanwhile.
  const wish = beginModalOpen();
  try {
    await reloadPending();
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
    session.saving = false;
    refreshChrome();
    return;
  }
  if (ed !== session) return;
  if (wish.aborted) { session.saving = false; refreshChrome(); return; }
  // What saving costs unseen is said first: clearing deletes note and field values, another shift type the values.
  const lost = detailLoss(session.st);
  if (lost.length && !(await confirmModal(te('loseDetails', { count: lost.length }), { confirmLabel: t('common.save') }))) {
    session.saving = false;
    refreshChrome();
    return;
  }
  if (ed !== session) return;
  // Lessons of a plan on a day that gets a shift: kept beside it, or replaced by it. Nothing goes unasked.
  const hit = lessonDays(session.st);
  let keep = false;
  if (hit.length) {
    const choice = await askLessons(hit.length);
    if (choice === null) { session.saving = false; refreshChrome(); return; }
    keep = choice === 'keep';
  }
  if (ed !== session) return;
  try {
    const before = await beforeSave();
    const count = await savePending(session.st, api.put, keep);
    offerDaysUndo(te('saved', { count }), before, async () => { await requestReload(); renderSchedulePage(); });
    await reloadAfterSave(() => requestReload());
    if (ed === session) dropFill();
    renderSchedulePage();
    refocusAfterRender();
    focusHeader();
  } catch (error) {
    const savedIds: number[] = (error as { savedUserIds?: number[] }).savedUserIds ?? [];
    // The app holds ONE toast: reload first, then one sentence - who is saved, who is open, the error.
    const reloaded = savedIds.length ? await reloadAfterSave(async () => { await requestReload(); return true; }) : true;
    let message = scheduleErrorMessage(error);
    if (savedIds.length && ed === session) {
      const open = pendingByUser(session.st).map(({ userId }) => nameOf(userId));
      message = `${te('savedPartial', { saved: savedIds.map(nameOf).join(', '), open: open.join(', ') })} ${message}`;
    }
    if (!reloaded) message = `${message} ${t('common.savedReloadFailed')}`;
    showToast(message, 'danger');
    if (ed !== session) return;
    for (const userId of savedIds) for (const key of [...session.loaded]) if (key.startsWith(`${userId}|`)) session.loaded.delete(key);
    try { await ensureBaseline(session.userId, session.month); } catch { /* the error above is said */ }
    if (ed !== session) return;
    session.saving = false;
    renderSchedulePage();
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

function onClick(event: UiEvent) {
  if (!ed) return;
  const fill = event.target.closest('[data-fill]');
  if (fill) {
    const action = fill.dataset.fill;
    if (action === 'cancel') void cancelFill();
    else if (action === 'save') void withBusy(fill as HTMLButtonElement, saveFill);
    else if (!ed.saving) void switchView({ month: shiftMonth(ed.month, action === 'prev' ? -1 : 1) });
    return;
  }
  const person = event.target.closest('[data-fill-person]');
  if (person) { if (!ed.saving) void switchView({ userId: Number(person.dataset.fillPerson) }); return; }
  const mode = event.target.closest('[data-mode]');
  if (mode) { setMode(mode.dataset.mode); return; }
  const brush = event.target.closest('[data-brush]');
  if (brush) {
    if (ed.mode === 'sequence') fillCursor(brush.dataset.brush);
    else { ed.brush = brush.dataset.brush; refreshChrome(); }
    return;
  }
  if (event.target.closest('[data-undo]')) { undo(); return; }
  const all = event.target.closest('[data-all-brushes]');
  if (all) {
    ed.allBrushes = !ed.allBrushes;
    all.setAttribute('aria-expanded', String(ed.allBrushes));
    all.parentElement?.classList.toggle('is-all', ed.allBrushes);
    fitWords(all.parentElement);
    return;
  }
  const cell = event.target.closest('.sv-fill [data-date]');
  if (!cell || cell.matches('.is-outside')) return;
  // A click from the keyboard (detail 0) has no drag behind it.
  if (ed.suppressClick && event.detail !== 0) { ed.suppressClick = false; return; }
  ed.suppressClick = false;
  const dateKey = cell.dataset.date;
  if (ed.mode === 'sequence') moveCursor(dateKey, { focus: false });
  else { moveCursor(dateKey, { focus: false }); paintOne(dateKey, ed.brush); }
}

// Mouse and pen: dragging over days paints a run. Touch stays with tapping - dragging fought with scrolling.
function onPointerDown(event: UiEvent) {
  if (!ed) return;
  ed.suppressClick = false;
  if (ed.mode !== 'paint' || event.pointerType === 'touch' || event.button !== 0) return;
  const cell = event.target.closest('.sv-fill [data-date]');
  if (!cell || cell.matches('.is-outside')) return;
  event.preventDefault();
  ed.dragging = true;
  ed.suppressClick = true;
  beginStroke(ed.st);
  paint(cell.dataset.date!, ed.brush);
  moveCursor(cell.dataset.date, { focus: false });
}

function onPointerMove(event: UiEvent) {
  if (!ed?.dragging) return;
  const cell = document.elementFromPoint(event.clientX!, event.clientY!)?.closest?.<HTMLElement>('.sv-fill [data-date]');
  if (cell && !cell.matches('.is-outside')) paint(cell.dataset.date!, ed.brush);
}

function onKeyDown(event: UiEvent) {
  if (!ed) return;
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key?.toLowerCase() === 'z') {
    event.preventDefault();
    undo();
    return;
  }
  const cell = event.target.closest?.('.sv-fill [data-date]');
  if (!cell || event.ctrlKey || event.metaKey || event.altKey) return;
  ed.suppressClick = false;
  const flip = isRtl() ? -1 : 1;
  const moves = { ArrowLeft: -flip, ArrowRight: flip, ArrowUp: -7, ArrowDown: 7 };
  const move = moves[event.key as keyof typeof moves];
  if (move) {
    event.preventDefault();
    moveCursor(addLocalDays(cell.dataset.date!, move));
    return;
  }
  const value = valueForKey(event.key ?? '', ed.types);
  if (!value) return;
  event.preventDefault();
  if (ed.cursor !== cell.dataset.date) moveCursor(cell.dataset.date, { focus: false });
  if (value === CLEAR) { paintOne(ed.cursor, value); return; }
  fillCursor(value, { focus: true });
}

/** After a page draw while filling. */
export function mountFill(element: HTMLElement) {
  // The page, not only the body: "Cancel", "Done", the month arrows and the summary stand in the header.
  root = element;
  if (!element.querySelector('.sv-fill') || !ed) return;
  wiring?.abort();
  wiring = new AbortController();
  const { signal } = wiring;
  root.addEventListener('click', onClick as EventListener, { signal });
  root.addEventListener('pointerdown', onPointerDown as EventListener, { signal });
  root.addEventListener('pointermove', onPointerMove as EventListener, { signal });
  root.addEventListener('keydown', onKeyDown as EventListener, { signal });
  const finish = () => { if (ed?.dragging) commitStroke(); };
  window.addEventListener('pointerup', finish, { signal });
  window.addEventListener('pointercancel', finish, { signal });
  refreshChrome();
}

/** Starts filling `month` ('YYYY-MM') for a person who may be written; false when there is nobody. */
export async function startFill({ userId = null, month = null, mode = 'paint' }: { userId?: number | null; month?: string | null; mode?: string } = {}) {
  if (readOnly()) return false;
  const people = (members.length ? members : pageState.users).filter((person) => canWrite(person.id));
  if (!people.length) return false;
  // Someone whose plan one may not write never opens one's own month silently.
  if (userId != null && !people.some((person) => Number(person.id) === Number(userId))) return false;
  const startMonth = month ?? monthOf(todayKey());
  // Order and keys 1-9 as under shift types: with times by start, then all-day.
  // Those a former timetable left behind come last and take no number key from the others.
  const retired = retiredTypeIds();
  const types = shiftTypeGroups().flatMap((group) => group.types).sort((a, b) => Number(retired.has(Number(a.id))) - Number(retired.has(Number(b.id))));
  const session: MonthEditorSession = {
    st: createEditorState({ rotationOf: (id: number, dateKey: string) => rotationTypeIdsOn(id, dateKey, pageState.patterns) }),
    people,
    types,
    typeById: new Map(types.map((type) => [Number(type.id), type])),
    // Nobody asked for: one's own month, and only without that the first of the list.
    userId: Number(people.find((person) => Number(person.id) === Number(userId ?? currentUserId))?.id ?? people[0].id),
    month: startMonth,
    cursor: monthOf(todayKey()) === startMonth ? todayKey() : monthStart(startMonth),
    mode: mode === 'sequence' ? 'sequence' : 'paint',
    brush: FREE,
    allBrushes: false,
    weekStart: weekStartIndex(pageState.weekStartPref),
    loaded: new Set(),
    sequenceDone: false,
    dragging: false,
    suppressClick: false,
    saving: false,
  };
  // The brush in hand at the start: the first shift type this person uses.
  const first = quickTypes(session.userId)[0] ?? types[0];
  if (first) session.brush = typeValue(first.id);
  dropFill();
  ed = session;
  try {
    await ensureBaseline(session.userId, session.month);
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
    ed = null;
    return false;
  }
  if (ed !== session) return false;
  dropGuard = setLeaveGuard(async () => {
    if (!ed || !pendingCount(ed.st)) { dropFill(); return true; }
    const leave = await askDiscard();
    if (leave) dropFill();
    return leave;
  });
  window.addEventListener?.('beforeunload', beforeUnload);
  return true;
}

/** The shown month and person of the open fill, for the page around it. */
export const fillContext = () => (ed ? { userId: ed.userId, month: ed.month } : null);
