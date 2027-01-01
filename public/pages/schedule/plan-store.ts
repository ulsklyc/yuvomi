// Plans and subjects of the household as loaded, the holiday settings the pauses depend on, and the writes: every
// write is one at a time, carries the revision it read and can be undone.
import { api } from '/api.js';
import { planBody, seriesOf, type Plan, type Subject } from './plan-model.ts';
import { todayKey } from '/shared/date.ts';
import { mergePlan } from './plan-merge.ts';

export interface PlanData {
  plans: Plan[];
  subjects: Subject[];
  /** The household knows holidays: a region and the layer switched on. */
  holidays: { school: boolean; public: boolean };
  loaded: boolean;
}

export const planData: PlanData = { plans: [], subjects: [], holidays: { school: false, public: false }, loaded: false };

export const resetPlanData = () => Object.assign(planData, { plans: [], subjects: [], holidays: { school: false, public: false }, loaded: false });

let sequence = 0;

export async function loadPlanData() {
  const seq = ++sequence;
  const [plans, subjects, preferences] = await Promise.all([
    api.get('/schedule/plans'),
    api.get('/schedule/subjects'),
    api.get('/preferences').catch(() => ({ data: {} })),
  ]);
  if (seq !== sequence) return;
  const prefs = preferences.data ?? {};
  const region = Boolean(prefs.holiday_country);
  Object.assign(planData, {
    plans: plans.data ?? [],
    subjects: subjects.data ?? [],
    holidays: { school: region && Boolean(prefs.holiday_show_school), public: region && Boolean(prefs.holiday_show_public) },
    loaded: true,
  });
}

export const plansOf = (userId: number) => planData.plans.filter((plan) => Number(plan.user_id) === Number(userId));
export const subjectsOf = (userId: number) => planData.subjects.filter((subject) => Number(subject.user_id) === Number(userId));
export const subjectById = (id: number | null) => planData.subjects.find((subject) => subject.id === id) ?? null;

/** How many lessons a week are of a subject, in the parts of this person's plans that apply now or next. */
export const subjectUse = (subject: Subject, today = todayKey()) => seriesOf(plansOf(subject.user_id), today)
  .reduce((sum, { current }) => sum + current.items.filter((item) => item.subject_id === subject.id && !item.date && !item.week_index).length, 0);

/** A plan as it stands now, without ids it no longer has: an item with an unknown id would be refused. */
function bodyAgainst(plan: Plan, known: Plan) {
  const ids = new Set(known.items.map((item) => item.id));
  return planBody({ ...plan, items: plan.items.map((item) => (ids.has(item.id) ? item : { ...item, id: undefined })) });
}

export interface Saved {
  plan: Plan;
  ended: Plan | null;
  dropped: number;
  undo: () => Promise<void>;
}

/** `key`: a repeat with the same key and plan answers the first answer again (Idempotency-Key, per account). */
export async function createPlan(plan: Plan, key?: string): Promise<Saved> {
  const body = planBody(plan);
  // A new plan has no items yet.
  const response = await api.post('/schedule/plans', { user_id: plan.user_id, ...body, items: body.items.map(({ id: _id, ...item }) => item) },
    key ? { headers: { 'Idempotency-Key': key } } : {});
  const made: Plan = response.data;
  return { plan: made, ended: null, dropped: 0, undo: () => removePlan(made) };
}

/** Saves a changed plan, from `from` (a Monday) on, else for all weeks. Outdated: the API answers 409. */
export async function updatePlan(before: Plan, plan: Plan, from: string | null): Promise<Saved> {
  const response = await api.put(`/schedule/plans/${before.id}`, {
    revision: before.revision, ...(from ? { effective_from: from } : {}), ...planBody(plan),
  });
  const made: Plan = response.data;
  const ended: Plan | null = response.ended_plan ?? null;
  const undo = ended
    // The split is undone by dropping the new part and giving the old one its end back.
    ? async () => {
      await removePlan(made);
      await api.put(`/schedule/plans/${ended.id}`, { revision: ended.revision, valid_until: before.valid_until });
    }
    : async () => { await api.put(`/schedule/plans/${made.id}`, { revision: made.revision, ...bodyAgainst(before, made) }); };
  return { plan: made, ended, dropped: Number(response.dropped_day_changes ?? 0), undo };
}

/** Writes my changes since `before` on top of what someone else saved meanwhile. */
export const mergeAndSave = (before: Plan, current: Plan, draft: Plan, from: string | null) =>
  updatePlan(current, mergePlan(before, current, draft), from);

export async function removePlan(plan: Plan) {
  await api.delete(`/schedule/plans/${plan.id}?revision=${plan.revision}`);
}

export async function setPlanActive(plan: Plan, active: boolean) {
  await api.put(`/schedule/plans/${plan.id}`, { revision: plan.revision, active });
}

/** The plan the API holds now, out of a 409 answer; null for every other error. */
export function conflictOf(error: unknown): Plan | null {
  const data = (error as { data?: { reason?: string; data?: { plan?: Plan } } } | null)?.data;
  return data?.reason === 'schedule_plan_changed' ? data.data?.plan ?? null : null;
}

/** All parts of the plan's series, out of the same 409 answer. */
export const conflictSeries = (error: unknown): Plan[] => (error as { data?: { data?: { series?: Plan[] } } } | null)?.data?.data?.series ?? [];

export const reasonOf = (error: unknown) => (error as { data?: { reason?: string } } | null)?.data?.reason ?? '';

export interface SubjectInput { name: string; short_name: string | null; room: string | null; teacher: string | null; color: string | null }

export async function saveSubject(userId: number, id: number | null, input: SubjectInput): Promise<Subject> {
  const response = id === null
    ? await api.post('/schedule/subjects', { user_id: userId, ...input })
    : await api.put(`/schedule/subjects/${id}`, input);
  const saved: Subject = response.data;
  planData.subjects = [...planData.subjects.filter((subject) => subject.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
  return saved;
}

export async function deleteSubject(subject: Subject) {
  await api.delete(`/schedule/subjects/${subject.id}`);
  planData.subjects = planData.subjects.filter((other) => other.id !== subject.id);
}

/** Another person's subjects, as far as this person has none of that name yet. */
export async function copySubjects(from: number, to: number) {
  const have = new Set(subjectsOf(to).map((subject) => subject.name.trim().toLocaleLowerCase()));
  let copied = 0;
  for (const { name, short_name, room, teacher, color } of subjectsOf(from)) {
    if (have.has(name.trim().toLocaleLowerCase())) continue;
    await saveSubject(to, null, { name, short_name, room, teacher, color });
    copied += 1;
  }
  return copied;
}
