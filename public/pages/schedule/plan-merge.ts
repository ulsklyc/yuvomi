// Two people changed one plan: what each changed against the version both started from, and my changes laid on
// top of theirs. Only what both changed is decided for mine; everything else of theirs stays.
import type { Plan, PlanItem } from './plan-model.ts';

/** The single values of a plan; `active` belongs to the list's switch, never to the editor. */
const FIELDS = ['name', 'category', 'kind', 'weeks', 'anchor_date', 'valid_from', 'valid_until', 'only_without_others', 'pause_school_holidays', 'pause_public_holidays', 'counts_as_work', 'periods', 'blocks'] as const;
type Field = typeof FIELDS[number];

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sameItem = (a: PlanItem, b: PlanItem) => (['week_index', 'weekday', 'date', 'period', 'start_time', 'end_time', 'subject_id', 'title', 'label', 'room', 'teacher', 'color'] as const)
  .every((key) => same(a[key], b[key]));

/** Where an item stands: two new lessons of one cell are the same place. */
const place = (item: PlanItem) => JSON.stringify([item.week_index, item.weekday, item.date, item.period ?? item.start_time]);

export type PlanChange =
  | { field: Field | 'active'; before: unknown; after: unknown }
  | { item: PlanItem; was: PlanItem | null; removed: boolean };

/** What turned `before` into `after`. Items are matched by their id. */
export function planChanges(before: Plan, after: Plan): PlanChange[] {
  const changes: PlanChange[] = [];
  for (const field of [...FIELDS, 'active'] as const) if (!same(before[field], after[field])) changes.push({ field, before: before[field], after: after[field] });
  const old = new Map(before.items.filter((item) => item.id).map((item) => [item.id, item]));
  const kept = new Set<number>();
  for (const item of after.items) {
    const was = (item.id && old.get(item.id)) || null;
    if (was) kept.add(was.id!);
    if (!was || !sameItem(was, item)) changes.push({ item, was, removed: false });
  }
  for (const item of before.items) if (item.id && !kept.has(item.id)) changes.push({ item, was: item, removed: true });
  return changes;
}

/** `draft`'s changes since `before`, applied to `current`. */
export function mergePlan(before: Plan, current: Plan, draft: Plan): Plan {
  const merged: Plan = { ...current };
  for (const field of FIELDS) if (!same(before[field], draft[field])) (merged as any)[field] = draft[field];
  const old = new Map(before.items.map((item) => [item.id, item]));
  const mine = new Map(draft.items.filter((item) => item.id).map((item) => [item.id, item]));
  const added = draft.items.filter((item) => !item.id || !old.has(item.id));
  const taken = new Set(added.map(place));
  const items: PlanItem[] = [];
  for (const theirs of current.items) {
    const was = old.get(theirs.id);
    const own = mine.get(theirs.id);
    if (!was) { if (!taken.has(place(theirs))) items.push(theirs); continue; }
    if (own) items.push(sameItem(was, own) ? theirs : own);
  }
  // What they removed and I had changed comes back as a new item.
  const present = new Set(current.items.map((item) => item.id));
  for (const [id, own] of mine) {
    const was = old.get(id);
    if (was && !present.has(id) && !sameItem(was, own)) items.push({ ...own, id: undefined });
  }
  return { ...merged, items: [...items, ...added] };
}

/** Single values that belong to the series as a whole; its parts differ in when they apply. */
const PART_OWN: readonly Field[] = ['valid_from', 'valid_until'];

/**
 * The same change for another part of the series: what turned `before` into `draft`, applied to `target`. The other
 * part has ids of its own, so a lesson is found by its place (week, day, period or start).
 */
export function carryChanges(before: Plan, draft: Plan, target: Plan): Plan {
  const next: Plan = { ...target };
  for (const field of FIELDS) if (!PART_OWN.includes(field) && !same(before[field], draft[field])) (next as any)[field] = draft[field];
  let items = [...target.items];
  for (const change of planChanges(before, draft)) {
    if ('field' in change) continue;
    const at = items.findIndex((item) => place(item) === place(change.was ?? change.item));
    const id = at >= 0 ? items[at].id : undefined;
    if (change.removed) { if (at >= 0) items.splice(at, 1); continue; }
    const made = { ...change.item, id };
    if (at >= 0) items[at] = made; else items.push(made);
  }
  if (next.weeks < 2) items = items.filter((item) => !item.week_index).map((item) => ({ ...item, week_index: null }));
  return { ...next, items };
}
