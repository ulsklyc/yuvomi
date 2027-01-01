// Every change of one person's day goes through one queue per person and day. A change is a list of small intents
// (set the shift, set this field, set the note). When its turn comes, the intents are applied on top of the day as
// the server holds it then, and written in one call (PUT /schedule/days/:dateKey), which also answers how to undo
// it. Intents that change nothing write nothing.
//
// Lessons of a plan are changed on their own (PUT /schedule/day-changes), through the same queue: the whole change
// of a lesson is read with the day, the intent applied, and the result written.
import { api } from '/api.js';
import type { ScheduleEntry } from './types.ts';
import { attachedFieldValues, state } from './shared.ts';
import { changeOf, sameChange, withPatch, restExtras, timeOff, type LessonChange, type LessonPatch } from './lesson-change.ts';

export type DayIntent =
  /** null = a day off. */
  | { kind: 'shift'; typeId: number | null }
  /** A field value of the shift type the person saw (`typeId`); '' empties it. */
  | { kind: 'field'; fieldId: string; value: string; typeId: number | null; typed?: boolean }
  | { kind: 'note'; text: string }
  /** Remove the day's own entry. */
  | { kind: 'revert' }
  /** Own times of the day's shift (null = the type's own again); `rest` is the absence for the time left open. */
  | { kind: 'times'; start: string | null; end: string | null; rest: number | null; typeId: number | null }
  | { kind: 'lesson'; itemId: number; name: string; patch: LessonPatch }
  /** Cancel every lesson of one plan starting at or after `from`, or the ones named. */
  | { kind: 'cancel-lessons'; from?: string; plan?: number; ids?: number[] }
  /** Write what an earlier call answered as `previous` (undo). Stands alone in its list. */
  | { kind: 'restore'; undo: DayUndo };

interface MainBody {
  shift_type_id: number | null;
  note?: string | null;
  field_values?: Record<string, string>;
  start_time?: string | null;
  end_time?: string | null;
  keep_lessons?: boolean;
}

interface DayBody { main?: MainBody | null; extras?: unknown }

/** One lesson as it was before a write; `change` null = it had none. */
interface ChangeBefore { item_id: number; date_key: string; change: LessonChange | null }

/** What takes a write back. */
interface DayUndo { body?: DayBody; changes?: ChangeBefore[] }

/** The day as the server holds it: its own entry, and what applies (without further shifts). */
interface FreshDay { row: any; entries: ScheduleEntry[] }

interface DayPlan {
  /** For PUT /days; null = nothing differs. */
  body: DayBody | null;
  /** For PUT /day-changes; empty = no lesson differs. */
  lessons: ChangeBefore[];
  changed: { shift: boolean; note: boolean; fields: { id: string; value: string }[] };
  /** Values that have no place any more: the shift type has no such field. `tapped` = asked for in this change. */
  dropped: { id: string; value: string; tapped: boolean }[];
  /** Absences of part of the day that went and that own times had not made like this: somebody entered them. */
  replaced: ScheduleEntry[];
}

export interface DayResult extends DayPlan {
  /** All entries of the day after the change. */
  entries: ScheduleEntry[];
  /** What undoes the write; null when nothing was written. */
  previous: DayUndo | null;
}

const cleared = (): DayPlan => ({ body: null, lessons: [], changed: { shift: false, note: false, fields: [] }, dropped: [], replaced: [] });

const filled = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));

const differing = (a: Record<string, string>, b: Record<string, string>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((id) => (a[id] ?? '') !== (b[id] ?? ''));

type TimesIntent = Extract<DayIntent, { kind: 'times' }>;
type LessonIntent = Extract<DayIntent, { kind: 'lesson' | 'cancel-lessons' }>;

export const isLessonIntent = (intent: DayIntent): intent is LessonIntent => intent.kind === 'lesson' || intent.kind === 'cancel-lessons';

/** Which lessons an intent means, on the day as given. */
function lessonTargets(entries: ScheduleEntry[], intent: LessonIntent): { id: number; patch: LessonPatch }[] {
  if (intent.kind === 'lesson') return [{ id: intent.itemId, patch: intent.patch }];
  return entries
    .filter((entry) => entry.source === 'plan' && !entry.cancelled
      && (intent.ids ? intent.ids.includes(entry.plan_item_id!)
        : (intent.plan === undefined || entry.plan_id === intent.plan) && (entry.shift_type?.start_time ?? '') >= (intent.from ?? '')))
    .map((entry) => ({ id: entry.plan_item_id!, patch: { do: 'cancel' } as LessonPatch }));
}

/** The entries of a day as they read once these intents are written: lessons and own times, for drawing at once. */
export function withIntents(entries: ScheduleEntry[], intents: DayIntent[]): ScheduleEntry[] {
  let shown = entries;
  for (const intent of intents) {
    if (isLessonIntent(intent)) {
      for (const { id, patch } of lessonTargets(shown, intent)) {
        shown = shown.map((entry) => (entry.source === 'plan' && entry.plan_item_id === id ? withPatch(entry, patch) : entry));
      }
    } else if (intent.kind === 'times') {
      shown = shown.map((entry) => {
        if (entry.source === 'extra' || entry.source === 'plan' || !entry.shift_type) return entry;
        const type = entry.type_times ?? { start_time: entry.shift_type.start_time ?? null, end_time: entry.shift_type.end_time ?? null };
        return {
          ...entry, own_times: intent.start != null, type_times: type,
          shift_type: { ...entry.shift_type, start_time: intent.start ?? type.start_time, end_time: intent.end ?? type.end_time },
        };
      });
    }
  }
  return shown;
}

function planLessons(dateKey: string, entries: ScheduleEntry[], intents: LessonIntent[]): ChangeBefore[] {
  let shown = entries;
  const touched = new Set<number>();
  for (const intent of intents) {
    for (const { id, patch } of lessonTargets(shown, intent)) {
      // Gone meanwhile: another device replaced the day or changed the plan.
      if (!shown.some((entry) => entry.source === 'plan' && entry.plan_item_id === id)) throw new Error('lesson_gone');
      touched.add(id);
      shown = shown.map((entry) => (entry.source === 'plan' && entry.plan_item_id === id ? withPatch(entry, patch) : entry));
    }
  }
  return [...touched].flatMap((id) => {
    const before = entries.find((entry) => entry.source === 'plan' && entry.plan_item_id === id)!;
    const after = shown.find((entry) => entry.source === 'plan' && entry.plan_item_id === id)!;
    const change = changeOf(after);
    return sameChange(changeOf(before), change) ? [] : [{ item_id: id, date_key: dateKey, change }];
  });
}

/** Of the absences about to go, those that are not just what the day's own times left open. */
function enteredByHand(going: ScheduleEntry[], row: any) {
  const type = state.types.find((item) => Number(item.id) === Number(row?.shift_type_id));
  const made = row?.start_time ? timeOff(type, row.start_time, row.end_time) : [];
  return going.filter((entry) => entry.note || !made.some((gap) => gap.start_time === entry.shift_type?.start_time && gap.end_time === entry.shift_type?.end_time));
}

/** Own times of the day's shift, and the absence that covers what they leave open. */
function planTimes({ row, entries }: FreshDay, intent: TimesIntent, plan: DayPlan): DayPlan {
  const own = entries.filter((entry) => entry.source !== 'extra' && entry.source !== 'plan');
  const only = !row && own.length === 1 ? own[0] : null;
  const typeId = Number((row ? row.shift_type_id : only?.shift_type?.id) ?? 0);
  // The times were chosen for the shift the form showed, not for one somebody put there since.
  if (typeId !== Number(intent.typeId ?? 0)) throw new Error('times_shift_changed');
  const type = state.types.find((item) => Number(item.id) === typeId);
  if (!type?.start_time || !type.end_time) throw new Error('times_need_shift');
  const source: any = row ?? only;
  const old = restExtras(entries);
  const gaps = intent.rest != null && intent.start && intent.end ? timeOff(type, intent.start, intent.end) : [];
  const spans = (list: { shift_type_id?: unknown; start_time?: string | null; end_time?: string | null }[]) =>
    list.map((item) => `${item.shift_type_id} ${item.start_time} ${item.end_time}`).sort().join();
  const add = gaps.map((gap) => ({ shift_type_id: intent.rest!, ...gap }));
  const sameRest = spans(old.map((entry) => ({ shift_type_id: entry.shift_type?.id, start_time: entry.shift_type?.start_time, end_time: entry.shift_type?.end_time }))) === spans(add);
  if (sameRest && (row?.start_time ?? null) === intent.start && (row?.end_time ?? null) === intent.end) return plan;
  plan.changed.shift = true;
  if (!sameRest) plan.replaced = enteredByHand(old, row);
  plan.body = {
    main: {
      shift_type_id: typeId,
      note: source?.note || null,
      field_values: attachedFieldValues(typeId, filled(source?.field_values ?? {})),
      // Lessons and club dates of the day stay, unless the day had replaced them already.
      keep_lessons: row ? Boolean(row.keep_lessons) : true,
      ...(intent.start ? { start_time: intent.start, end_time: intent.end } : {}),
    },
    ...(sameRest ? {} : { extras: { add, remove: old.map((entry) => entry.extra_id) } }),
  };
  return plan;
}

/** Applies the intents to the fresh day. Pure apart from the shift types. */
function planDay(dateKey: string, { row, entries }: FreshDay, intents: DayIntent[]): DayPlan {
  const plan = cleared();
  const [head] = intents;
  // Days and lessons are written by different calls: a mixed list would lose one of the two without a word.
  const lessonIntents = intents.filter(isLessonIntent);
  if (lessonIntents.length && lessonIntents.length !== intents.length) throw new Error('mixed_intents');
  if (head?.kind === 'restore') {
    const { body, changes } = head.undo;
    const main = body?.main;
    if (body) plan.body = main ? { ...body, main: { ...main, field_values: attachedFieldValues(main.shift_type_id, main.field_values) } } : body;
    plan.lessons = changes ?? [];
    return plan;
  }
  if (head?.kind === 'revert') {
    // The absence for the rest of a shortened shift goes with it.
    const going = row?.start_time ? restExtras(entries) : [];
    const rest = going.map((entry) => entry.extra_id);
    plan.replaced = enteredByHand(going, row);
    if (row) plan.body = { main: null, ...(rest.length ? { extras: { remove: rest } } : {}) };
    return plan;
  }
  if (head?.kind === 'times') return planTimes({ row, entries }, head, plan);
  if (head && isLessonIntent(head)) {
    plan.lessons = planLessons(dateKey, entries, lessonIntents);
    return plan;
  }
  // The day's own entries: lessons are never a value of the day.
  const primary = entries.filter((entry) => entry.source !== 'extra' && entry.source !== 'plan');
  const lessons = entries.some((entry) => entry.source === 'plan');
  const only = !row && primary.length === 1 ? primary[0] : null;
  // Several entries and no own entry of the day: there is no one note or value to keep.
  const several = !row && primary.length > 1;
  const source: any = row ?? only;
  const base = {
    typeId: (row ? row.shift_type_id : only?.shift_type?.id) ?? null,
    note: String(source?.note ?? ''),
    values: filled(source?.field_values ?? {}),
  };
  if (base.typeId != null) base.typeId = Number(base.typeId);
  let typeId: number | null = base.typeId;
  let note = base.note;
  const values: Record<string, string> = { ...base.values };
  const tapped = new Set<string>();
  let shifted = false;
  for (const intent of intents) {
    if (intent.kind === 'shift') {
      typeId = intent.typeId;
      shifted = true;
    } else if (intent.kind === 'field') {
      // Meant for another shift than the day has now (the tap before it failed, or another device changed it).
      const fits = typeId === intent.typeId && Object.keys(attachedFieldValues(typeId, { [intent.fieldId]: intent.value || '-' })).length > 0;
      if (!fits) { plan.dropped.push({ id: intent.fieldId, value: intent.value, tapped: true }); continue; }
      tapped.add(intent.fieldId);
      values[intent.fieldId] = intent.value;
    } else if (intent.kind === 'note') {
      if (several && !shifted) throw new Error('several_entries');
      note = intent.text.trim();
    }
  }
  const wanted = filled(values);
  const kept = attachedFieldValues(typeId, wanted);
  for (const [id, value] of Object.entries(wanted)) if (!(id in kept)) plan.dropped.push({ id, value, tapped: tapped.has(id) });
  const exists = Boolean(row || only);
  const fields = differing(kept, base.values).map((id) => ({ id, value: kept[id] ?? '' }));
  plan.changed = {
    shift: shifted && (!exists || typeId !== base.typeId),
    note: note !== base.note,
    fields: fields.filter((field) => tapped.has(field.id)),
  };
  const writes = several ? shifted : plan.changed.shift || plan.changed.note || fields.length > 0;
  if (!writes) return plan;
  // Own times and kept lessons stay while the shift type does.
  const own = row && typeId === base.typeId
    ? { start_time: row.start_time ?? null, end_time: row.end_time ?? null, keep_lessons: Boolean(row.keep_lessons) } : {};
  // A note or value on the shift of a lesson day must not take the lessons with it.
  const keeps = !row && !shifted && lessons ? { keep_lessons: true } : {};
  plan.body = { main: { shift_type_id: typeId, note: note || null, field_values: kept, ...own, ...keeps } };
  // Another shift drops the own times, and with them the absence that filled what they left open.
  const going = row?.start_time && typeId !== base.typeId ? restExtras(entries) : [];
  plan.replaced = enteredByHand(going, row);
  if (going.length) plan.body.extras = { remove: going.map((entry) => entry.extra_id) };
  return plan;
}

const mine = (userId: number, dates: Set<string>) => (row: any) => Number(row.user_id) === Number(userId) && dates.has(row.date_key);

/**
 * Reads these days' overrides anew into the page state and returns them. Another device may have written since
 * the page loaded: undo must restore what the day holds NOW, and a warning must count the values that exist now.
 */
export async function freshOverrides(userId: number, dates: string[]) {
  if (!dates.length) return [];
  const sorted = [...dates].sort();
  const result = await api.get(`/schedule/overrides?user_id=${Number(userId)}&from=${sorted[0]}&to=${sorted[sorted.length - 1]}`);
  const wanted = mine(userId, new Set(dates));
  const rows = ((result.data ?? []) as typeof state.overrides).filter(wanted).sort((a, b) => a.date_key.localeCompare(b.date_key));
  state.overrides = [...state.overrides.filter((row) => !wanted(row)), ...rows];
  return rows;
}

async function writeDay(userId: number, dateKey: string, intents: DayIntent[]): Promise<DayResult> {
  const restore = intents[0]?.kind === 'restore';
  const readEntries = async (): Promise<ScheduleEntry[]> => {
    const read = await api.get(`/schedule/entries?from=${dateKey}&to=${dateKey}&user_id=${Number(userId)}`);
    return ((read?.data?.entries ?? []) as ScheduleEntry[]).filter((entry) => entry.date_key === dateKey);
  };
  const [rows, entries] = restore ? [[], [] as ScheduleEntry[]] : await Promise.all([freshOverrides(userId, [dateKey]), readEntries()]);
  const plan = planDay(dateKey, { row: rows[0] ?? null, entries }, intents);
  if (!plan.body && !plan.lessons.length) return { ...plan, entries, previous: null };
  const previous: DayUndo = {};
  let after = entries;
  if (plan.body) {
    const result = await api.put('/schedule/days/' + dateKey, { user_id: Number(userId), ...plan.body });
    const { main } = plan.body;
    if (main !== undefined) {
      const same = mine(userId, new Set([dateKey]));
      state.overrides = [...state.overrides.filter((row) => !same(row)),
        ...(main ? [{ ...main, user_id: Number(userId), date_key: dateKey, updated_at: new Date().toISOString() } as any] : [])];
    }
    const { user_id: _owner, ...body } = result.data.previous;
    previous.body = body;
    after = result.data.entries;
  }
  if (plan.lessons.length) {
    const result = await api.put('/schedule/day-changes', {
      changes: plan.lessons.filter((row) => row.change).map(({ item_id, date_key, change }) => ({ item_id, date_key, ...change })),
      clear: plan.lessons.filter((row) => !row.change).map(({ item_id, date_key }) => ({ item_id, date_key })),
    });
    previous.changes = result.data.previous;
    // The write stands even if the day cannot be read again: then it is shown as it was asked for.
    after = await readEntries().catch(() => withIntents(entries, intents));
  }
  return { ...plan, entries: after, previous };
}

const tails = new Map<string, Promise<unknown>>();
const waiting = new Map<string, DayIntent[][]>();
const keyOf = (userId: number, dateKey: string) => `${Number(userId)}:${dateKey}`;

/** What is queued or being written for this day, in order. The day is drawn with these already applied. */
export const pendingIntents = (userId: number, dateKey: string) => (waiting.get(keyOf(userId, dateKey)) ?? []).flat();

/** Resolves once everything queued for this day so far is through, failed or not. */
export const daySettled = (userId: number, dateKey: string) => tails.get(keyOf(userId, dateKey)) ?? Promise.resolve();

/** Appends one change to the day's queue. */
export function enqueueDay(userId: number, dateKey: string, intents: DayIntent[]): Promise<DayResult> {
  const key = keyOf(userId, dateKey);
  waiting.set(key, [...(waiting.get(key) ?? []), intents]);
  const done = () => {
    const left = (waiting.get(key) ?? []).filter((list) => list !== intents);
    if (left.length) waiting.set(key, left);
    else waiting.delete(key);
  };
  const run = daySettled(userId, dateKey).then(() => writeDay(userId, dateKey, intents)).finally(done);
  tails.set(key, run.catch(() => {}));
  return run;
}
