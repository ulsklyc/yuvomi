// A new plan on days that are already filled in shows nowhere: entries of single days win over plans. Says so,
// and offers to show the plan beside those entries, to empty the days of a chosen range (with a question first), or
// to leave them. Each way and its undo is ONE request (PUT /schedule/overrides/bulk), so leaving the page can never
// leave half of the days written. When an answer is lost the days are read to find out, and an undo that did not
// arrive stays offered until it has.
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { showToast } from '/utils/toast-show.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { activeView, attachedFieldValues, renderSchedulePage, requestReload, scheduleErrorMessage, userName } from './shared.ts';
import { railPanel, showPanel, type PanelControl } from './panel.ts';
import { keepOffer } from './kept-offer.ts';
import type { Plan } from './plan-model.ts';

/** How far ahead a plan has to show up somewhere. */
const LOOK_AHEAD = 27;
/** The range offered at first: eight weeks. */
const OFFERED = 55;
/** What one bulk request takes (server: MAX_BULK_OVERRIDE_DAYS). */
const MAX_DAYS = 366;

interface Row {
  user_id: number; date_key: string; keep_lessons?: boolean; shift_type_id: number | null; note?: string | null;
  field_values?: Record<string, string>; detached_field_values?: Record<string, string>; start_time?: string | null; end_time?: string | null;
}

/** The overrides as the server holds them now (the service worker keeps no copy of the schedule). */
async function readRows(userId: number, from: string, to: string) {
  const result = await api.get(`/schedule/overrides?user_id=${userId}&from=${from}&to=${to}`);
  return ((result.data ?? []) as Row[]).filter((row) => Number(row.user_id) === userId && row.date_key >= from && row.date_key <= to);
}

/** The single-day entries of a person that stand in front of plans. */
const filledDays = async (userId: number, from: string, to: string) => (await readRows(userId, from, to)).filter((row) => !row.keep_lessons);

/** The overrides of exactly these days. */
async function rowsOn(userId: number, dates: string[]) {
  const wanted = new Set(dates);
  const sorted = [...dates].sort();
  return (await readRows(userId, sorted[0], sorted[sorted.length - 1])).filter((row) => wanted.has(row.date_key));
}

/**
 * Whether each plan shows nowhere in its window although it would: no entry there, and at least one day on which only
 * an entry of that day keeps one away. A plan that pauses anyway (holidays, a gap, another week) is not hidden.
 */
async function hiddenIn(userId: number, windows: { plan: Plan; from: string; to: string }[]) {
  const first = windows.map(({ from }) => from).sort()[0];
  const last = windows.map(({ to }) => to).sort().at(-1)!;
  const data = (await api.get(`/schedule/entries?from=${first}&to=${last}&user_id=${userId}&hidden_days=1`)).data ?? {};
  const of = (list: { plan_id?: number; date_key: string }[] = [], id: number, from: string, to: string) =>
    list.some((item) => Number(item.plan_id) === id && item.date_key >= from && item.date_key <= to);
  return windows.filter(({ plan, from, to }) => !of(data.entries, Number(plan.id), from, to) && of(data.hidden_days, Number(plan.id), from, to));
}

const startOf = (plan: Plan, today: string) => (plan.valid_from && plan.valid_from > today ? plan.valid_from : today);
const endOf = (plan: Plan, from: string, days: number) => {
  const far = addLocalDays(from, days);
  return plan.valid_until && plan.valid_until < far ? plan.valid_until : far;
};

/** Plans that entries of single days keep from showing: their card offers to change that. Plan id -> first day. */
let hidden = new Map<number, string>();
let looked = 0;
export function forgetHidden() { hidden = new Map(); looked += 1; }

/** The one quiet line in the card of a covered plan, or nothing. The question itself was asked after saving. */
export const hiddenOfferHtml = (plan: Plan) => (!hidden.has(Number(plan.id)) ? ''
  : `<div class="sp-card__covered"><span>${esc(t('schedule.plans.covered'))}</span>`
    + `<button type="button" data-action="plan-hidden" data-id="${plan.id}">${esc(t('schedule.plans.coveredChange'))}</button></div>`);

/** Reads from the data which of these plans show nowhere in the coming weeks, so the offer outlives any visit elsewhere. */
export async function findHidden(plans: Plan[]) {
  const mine = ++looked;
  const today = todayKey();
  const found = new Map<number, string>();
  const windows = plans.filter((plan) => plan.active && plan.items.length)
    .map((plan) => { const from = startOf(plan, today); return { plan, from, to: endOf(plan, from, LOOK_AHEAD) }; })
    .filter(({ from, to }) => from <= to);
  // One read for each person, however many plans they have.
  await Promise.all([...new Set(windows.map(({ plan }) => Number(plan.user_id)))].map(async (userId) => {
    for (const { plan, from } of await hiddenIn(userId, windows.filter(({ plan: own }) => Number(own.user_id) === userId))) found.set(Number(plan.id), from);
  }));
  if (mine !== looked) return false;
  const changed = JSON.stringify([...found].sort()) !== JSON.stringify([...hidden].sort());
  hidden = found;
  return changed;
}

const listShowing = () => activeView === 'plans' && Boolean(document.querySelector('.sp-page')) && !document.querySelector('.sp-editor');
/** A sheet over a form or a dialog would take what was typed there. */
const busyElsewhere = () => Boolean(railPanel || document.querySelector('.modal-overlay:not(.modal-overlay--closing)'));

/** The card's offer goes when nothing is hidden any more. */
function settle(planId: number) {
  looked += 1;
  if (hidden.delete(planId) && listShowing()) renderSchedulePage();
}

/** `fromCard`: asked for in the plan's card, long after saving, so the sheet's title says nothing about saving. */
export async function offerToClear(plan: Plan, { fromCard = false } = {}) {
  const userId = Number(plan.user_id);
  const today = todayKey();
  const from = startOf(plan, today);
  const to = endOf(plan, from, LOOK_AHEAD);
  const id = Number(plan.id);
  if (!plan.active || from > to) return settle(id);
  if (!(await hiddenIn(userId, [{ plan, from, to }])).length) return settle(id);
  const last = endOf(plan, from, OFFERED);
  const rows = await filledDays(userId, from, last);
  // Asked here, after the reads: on a slow connection a lot can happen while they run.
  if (!listShowing() || busyElsewhere()) {
    looked += 1;
    hidden.set(id, from);
    if (listShowing()) renderSchedulePage();
    return;
  }
  openClear(plan, from, last, rows, fromCard ? t('schedule.plans.coveredTitle') : t('schedule.plans.hiddenTitle'));
}

const bulk = (userId: number, days: Record<string, unknown>[], clear: string[] = []) =>
  api.put('/schedule/overrides/bulk', { user_id: userId, days, clear });

/** A removed row as the body that writes it again, with everything it held. */
const restored = (row: Row) => ({
  date_key: row.date_key,
  shift_type_id: row.shift_type_id ?? null,
  note: row.note ?? null,
  field_values: attachedFieldValues(row.shift_type_id, row.field_values),
  ...(row.detached_field_values ? { detached_field_values: row.detached_field_values } : {}),
  // Own times alone would switch "keep the lessons" on: these rows had it off.
  ...(row.start_time ? { start_time: row.start_time, end_time: row.end_time, keep_lessons: false } : {}),
});

/** One write of the sheet, and how to take it back. */
interface Change {
  message: string;
  userId: number;
  dates: string[];
  write: () => Promise<unknown>;
  made: () => Promise<boolean>;
  /** Puts back in one request. */
  undo: () => Promise<unknown>;
  undone: () => Promise<boolean>;
  /** A later try of the undo: reads first and writes only what still needs it. */
  rest: () => Promise<unknown>;
}

function clearing(userId: number, before: Row[]): Change {
  const dates = before.map((row) => row.date_key);
  return {
    message: t('schedule.plans.cleared', { count: dates.length }),
    userId,
    dates,
    write: () => bulk(userId, [], dates),
    made: async () => !(await rowsOn(userId, dates)).length,
    undo: () => bulk(userId, before.map(restored)),
    undone: async () => (await rowsOn(userId, dates)).length === dates.length,
    rest: async () => {
      // A day written again since stays as it is.
      const filled = new Set((await rowsOn(userId, dates)).map((row) => row.date_key));
      const missing = before.filter((row) => !filled.has(row.date_key));
      if (missing.length) await bulk(userId, missing.map(restored));
    },
  };
}

function keeping(userId: number, rows: Row[]): Change {
  const dates = rows.map((row) => row.date_key);
  const body = (list: Row[], keep: boolean) => list.map((row) => ({ date_key: row.date_key, shift_type_id: row.shift_type_id ?? null, keep_lessons: keep }));
  const kept = async () => (await rowsOn(userId, dates)).filter((row) => row.keep_lessons);
  return {
    message: t('schedule.plans.besideDone'),
    userId,
    dates,
    write: () => bulk(userId, body(rows, true)),
    made: async () => (await kept()).length === dates.length,
    undo: () => bulk(userId, body(rows, false)),
    undone: async () => !(await kept()).length,
    rest: async () => {
      // With the shift type each day has by now.
      const left = await kept();
      if (left.length) await bulk(userId, body(left, false));
    },
  };
}

/** One write. When its answer is lost, the days tell whether it was made. A refusal (4xx) is thrown. */
async function send(write: () => Promise<unknown>, made: () => Promise<boolean>): Promise<'done' | 'not' | 'unknown'> {
  try { await write(); return 'done'; } catch (error) {
    const status = (error as { status?: number }).status ?? 0;
    if (status >= 400 && status < 500) throw error;
    try { return (await made()) ? 'done' : 'not'; } catch { return 'unknown'; }
  }
}

const retryButton = () => `<button type="button" class="btn btn--primary" data-panel="retry">${esc(t('common.retry'))}</button>`;

async function refreshPage() {
  // The write stands (and its undo stays offered) even when drawing anew fails.
  try { await requestReload(); renderSchedulePage(); } catch { /* the next visit loads it */ }
}

async function offerBack(change: Change) {
  offerUndo({
    message: change.message,
    undo: async () => {
      const outcome = await send(change.undo, change.undone).catch(() => 'not' as const);
      if (outcome !== 'done') keepOffer({ userId: change.userId, dates: change.dates, rest: async () => { await change.rest(); void refreshPage(); } });
      await refreshPage();
    },
    onError: (error) => showToast(scheduleErrorMessage(error), 'danger'),
  });
  await refreshPage();
}

function openClear(plan: Plan, first: string, last: string, initial: Row[], title: string) {
  const userId = Number(plan.user_id);
  const range = { from: first, to: last };
  let rows = initial;
  let error = '';
  let busy = false;
  let asked = 0;
  /** A write whose outcome could not be read yet. */
  let pending: Change | null = null;
  const read = (host: HTMLElement) => {
    range.from = (host.querySelector('[name="clear-from"]') as HTMLInputElement | null)?.value || range.from;
    range.to = (host.querySelector('[name="clear-to"]') as HTMLInputElement | null)?.value || range.to;
  };
  const load = async () => (range.from <= range.to ? filledDays(userId, range.from, range.to) : []);
  const date = (name: string, label: string, value: string) =>
    `<label class="sp-field"><span class="form-label">${esc(label)}</span><yuvomi-datepicker name="${name}" type="date" label="${esc(label)}" value="${esc(value)}"></yuvomi-datepicker></label>`;
  const action = (name: string, style: string, label: string) => `<button type="button" class="btn ${style}" data-panel="${name}">${esc(label)}</button>`;
  // A plan that only fills empty days gives way to a shift anyway.
  const besides = () => (plan.only_without_others ? [] : rows);
  const counts = () => {
    const shifts = rows.filter((row) => row.shift_type_id != null).length;
    const free = rows.length - shifts;
    return [shifts ? t('schedule.plans.clearShifts', { count: shifts }) : '', free ? t('schedule.plans.clearFree', { count: free }) : '']
      .filter(Boolean).join(' ') || t('schedule.plans.clearNothing');
  };

  const finish = async (change: Change, control: PanelControl) => {
    pending = null;
    control.close();
    await offerBack(change);
  };
  const perform = async (change: Change, control: PanelControl) => {
    const outcome = await send(change.write, change.made);
    if (outcome === 'done') return finish(change, control);
    if (outcome === 'unknown') pending = change;
    else error = t('schedule.plans.writeFailed');
    control.refresh();
  };
  const retry = async (control: PanelControl) => {
    const change = pending!;
    if (await change.made()) return finish(change, control);
    pending = null;
    error = t('schedule.plans.writeFailed');
    control.refresh();
  };
  const tooMany = (control: PanelControl) => {
    if (rows.length <= MAX_DAYS) return false;
    error = t('schedule.plans.clearTooMany', { max: MAX_DAYS });
    control.refresh();
    return true;
  };

  const clearDays = async (control: PanelControl) => {
    rows = await load();
    let changed = false;
    for (;;) {
      if (!rows.length || tooMany(control)) { control.refresh(); return; }
      const sure = await control.confirm(t('schedule.plans.clearTitle', { count: rows.length }), { danger: true, confirmLabel: t('schedule.plans.clearDays'), detail: t(changed ? 'schedule.plans.clearChanged' : 'schedule.plans.clearDetail') });
      if (!sure) return;
      // Somebody may have written while the question stood: what is removed must be what undo brings back.
      const now = await load();
      if (JSON.stringify(now) === JSON.stringify(rows)) break;
      rows = now;
      changed = true;
      control.refresh();
    }
    await perform(clearing(userId, rows), control);
  };
  const showBeside = async (control: PanelControl) => {
    rows = await load();
    if (!besides().length || tooMany(control)) { control.refresh(); return; }
    await perform(keeping(userId, rows), control);
  };

  showPanel({
    title,
    hasInput: () => pending !== null,
    body: () => pending ? `<div class="sp-sheet"><p class="sp-warning" role="alert">${esc(t('schedule.plans.writeUnknown'))}</p>${retryButton()}</div>`
      : `<div class="sp-sheet"><p>${esc(t('schedule.plans.hiddenText', { name: userName(plan.user_id), plan: plan.name, date: dateText(first) }))}</p>`
      + `<div class="sp-two">${date('clear-from', t('schedule.rangeFrom'), range.from)}${date('clear-to', t('schedule.rangeTo'), range.to)}</div>`
      + `<p class="sp-hint" role="status">${esc(counts())}</p>`
      + (error ? `<p class="sp-warning" role="alert">${esc(error)}</p>` : '')
      + (besides().length ? action('beside', 'btn--primary', t('schedule.plans.clearBeside')) : '')
      + action('clear', 'btn--danger-outline', t('schedule.plans.clearDays'))
      + action('keep', 'btn--secondary', t('schedule.plans.clearKeep'))
      + '</div>',
    onChange: async (_event, control) => {
      read(control.host);
      const mine = ++asked;
      try {
        const next = await load();
        if (mine !== asked) return;
        rows = next;
        error = '';
        control.refresh();
      } catch (failure) { showToast(scheduleErrorMessage(failure), 'danger'); }
    },
    onClick: async (button, control) => {
      const chosen = button.dataset.panel;
      if (chosen === 'keep') { control.close(); return; }
      const run = chosen === 'clear' ? clearDays : chosen === 'beside' ? showBeside : chosen === 'retry' && pending ? retry : null;
      if (!run || busy) return;
      busy = true;
      read(control.host);
      error = '';
      try { await run(control); } catch (failure) { showToast(scheduleErrorMessage(failure), 'danger'); } finally { busy = false; }
    },
  });
}
