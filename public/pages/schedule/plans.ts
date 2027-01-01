// Plans (behind the menu): everything that repeats, per person, each with its switch; the templates a new plan
// starts from; taking a rotation over as a timetable.
import type { SchedulePattern, ScheduleView, UiEvent, ViewActivation } from './types.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { showToast } from '/utils/toast-show.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { loadErrorHTML } from '/utils/empty-state.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { categoryName } from '/utils/schedule-plan.ts';
import { navigate } from '/shell/navigation.ts';
import { scheduleRouteForView } from '/utils/schedule-tabs.ts';
import {
  canWrite, currentUserId, foldHtml, openDialog, readOnly, resetFolds, renderSchedulePage, requestReload,
  root, scheduleErrorMessage, state, userName,
} from './shared.ts';
import type { Subject } from './plan-model.ts';
import { showPanel, mayDropPanel, type Panel, type PanelControl } from './panel.ts';
import { draftsOf, dropDraft } from './plan-drafts.ts';
import { confirmModal } from '/components/modal/index.ts';
import { setLeaveGuard } from '/utils/leave-guard.ts';
import { familyColorOptions } from '/utils/color-picker.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { TEMPLATES, templatePlan, itemsPerWeek, seriesOf, type Plan, type TemplateId } from './plan-model.ts';
import { loadPlanData, planData, plansOf, resetPlanData, setPlanActive, subjectsOf, conflictOf } from './plan-store.ts';
import { openEditor, resumeDraft } from './plan-editor.ts';
import { findHidden, forgetHidden, hiddenOfferHtml, offerToClear } from './plan-hidden.ts';
import { choosePlanPerson, personChipsHtml, planPeople, planPerson, repeatText } from './plan-people.ts';

let failed: unknown = null;

/** "Schule · jede Woche · 26 Stunden · bis 16.07.2027 · Ferien frei" */
function planSummary(plan: Plan, today = todayKey(), later: Plan[] = []) {
  const lessons = plan.kind === 'timetable';
  const period = plan.blocks.length ? t('schedule.plans.blockCount', { count: plan.blocks.length })
    : plan.valid_from && plan.valid_from > today ? t('schedule.plans.fromDate', { date: dateText(plan.valid_from) })
      : plan.valid_until ? t('schedule.plans.untilDate', { date: dateText(plan.valid_until) }) : '';
  return [
    categoryName(plan.category),
    repeatText(plan.weeks),
    // Of one week, not of all weeks of the rotation added up.
    t(lessons ? 'schedule.plans.lessons' : 'schedule.plans.appointments', { count: itemsPerWeek(plan) }),
    later.length ? t('schedule.plans.changedFrom', { date: dateText(later[0].valid_from!) }) : period,
    plan.pause_school_holidays ? t('schedule.plans.holidaysOff') : '',
  ].filter(Boolean).join(' \u00b7 ');
}

const switchHtml = (label: string, checked: boolean, attrs: Record<string, string>, disabled: boolean) =>
  toggleRowHtml({ label, checked, disabled, control: 'switch', labelVisible: false, className: 'sp-card__switch', attrs });

function cardHtml({ name, text, open, attrs, toggle, foot = '' }: { name: string; text: string; open: string; attrs: string; toggle: string; foot?: string }) {
  return `<div class="sp-card"><button type="button" class="sp-card__main" data-action="${open}" ${attrs}>`
    + `<span class="sp-card__name">${esc(name)}</span><span class="sp-card__text">${esc(text)}</span></button>${toggle}${foot}</div>`;
}

const rotationsOf = (userId: number) => state.patterns.filter((pattern) => Number(pattern.user_id) === userId);

const rotationText = (pattern: SchedulePattern, today = todayKey()) => [
  t('schedule.plans.rotationKind'),
  pattern.cycle_length % 7 === 0 ? repeatText(pattern.cycle_length / 7) : t('schedule.plans.everyNDays', { count: pattern.cycle_length }),
  pattern.valid_from && pattern.valid_from > today ? t('schedule.plans.fromDate', { date: dateText(pattern.valid_from) }) : '',
  pattern.valid_until ? t('schedule.plans.untilDate', { date: dateText(pattern.valid_until) }) : '',
].filter(Boolean).join(' \u00b7 ');

/** Two of one name get a word that tells them apart: the former version, the end date, else a number. */
function toldApart<T extends { on: boolean; name: string; old: boolean; period: string }>(cards: T[]) {
  const count = new Map<string, number>();
  for (const card of cards) count.set(card.name, (count.get(card.name) ?? 0) + 1);
  const seen = new Set<string>();
  // Those switched on keep the plain name.
  const names = new Map<T, string>();
  for (const card of [...cards].sort((a, b) => Number(b.on) - Number(a.on))) {
    let name = card.name;
    if (seen.has(name) && card.old) name = t('schedule.plans.oldVersion', { name: card.name });
    else if (seen.has(name) && card.period) name = `${card.name} (${card.period})`;
    for (let number = 2; seen.has(name); number += 1) name = `${card.name} (${number})`;
    seen.add(name);
    names.set(card, name);
  }
  return cards.map((card) => ({ card, name: (count.get(card.name) ?? 0) > 1 ? names.get(card)! : card.name }));
}

/** An active rotation used as a timetable: several entries on one day. */
function isTimetableRotation(pattern: SchedulePattern) {
  const days = (pattern.days ?? []).filter((day) => day.shift_type_id != null);
  return Boolean(pattern.is_active) && days.some((day) => days.some((other) => other !== day && other.position === day.position));
}

const convertible = (userId: number) => rotationsOf(userId)
  .filter((pattern) => isTimetableRotation(pattern) && !planData.plans.some((plan) => plan.source_pattern_id === pattern.id));

function plansHtml(today = todayKey()) {
  if (failed) return loadErrorHTML({ title: t('common.errorGeneric'), error: failed, attrs: { 'data-action': 'plan-retry' } });
  if (!planData.loaded) return `<div role="status"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows: 3, lines: 2 })}</div>`;
  const userId = planPerson();
  const writable = canWrite(userId);
  const all = plansOf(userId);
  // One card per plan, however often it was changed "from a date on"; it opens the part of today.
  const cards = [
    ...seriesOf(all, today).map(({ current: plan, later }) => ({
      on: plan.active, name: plan.name, old: false, period: '',
      html: (name: string) => cardHtml({
        name, text: planSummary(plan, today, later), open: 'plan-open', attrs: `data-id="${plan.id}"`,
        toggle: switchHtml(t('schedule.plans.activeSwitch', { name }), plan.active, { 'data-plan-active': String(plan.id) }, !writable),
        foot: writable ? hiddenOfferHtml(plan) : '',
      }),
    })),
    ...rotationsOf(userId).sort((a, b) => String(a.name).localeCompare(String(b.name))).map((pattern) => ({
      on: Boolean(pattern.is_active), name: pattern.name,
      // Taken over as a timetable: this is what it was before.
      old: all.some((plan) => plan.source_pattern_id === Number(pattern.id)),
      period: pattern.valid_until ? t('schedule.plans.untilDate', { date: dateText(pattern.valid_until) }) : '',
      html: (name: string) => cardHtml({
        name, text: rotationText(pattern, today), open: 'plan-rotation', attrs: `data-id="${pattern.id}"`,
        toggle: switchHtml(t('schedule.plans.activeSwitch', { name }), Boolean(pattern.is_active), { 'data-rotation-active': String(pattern.id) }, !writable),
      }),
    })),
  ];
  const named = toldApart(cards);
  const shown = named.filter(({ card }) => card.on).map(({ card, name }) => card.html(name)).join('');
  const off = named.filter(({ card }) => !card.on);
  const offHtml = off.length ? foldHtml('plans-off', t('schedule.plans.off'), off.map(({ name }) => name).join(', '), off.map(({ card, name }) => card.html(name)).join('')) : '';
  const convert = writable ? convertible(userId).map((pattern) => `<div class="sp-offer"><p>${esc(t('schedule.plans.convertCard', { name: pattern.name }))}</p>`
    + `<button type="button" class="btn btn--secondary" data-action="plan-convert" data-id="${pattern.id}">${esc(t('schedule.plans.convert'))}</button></div>`).join('') : '';
  const drafts = draftsOf(currentUserId).filter((draft) => canWrite(Number(draft.plan.user_id))).map((draft) => `<div class="sp-offer"><p>${esc(t('schedule.plans.draftText', { name: `${draft.plan.name} (${userName(Number(draft.plan.user_id))})` }))}</p><div class="sp-two">`
    + `<button type="button" class="btn btn--secondary" data-action="plan-draft" data-key="${esc(draft.key)}">${esc(t('schedule.plans.draftResume'))}</button>`
    + `<button type="button" class="btn btn--ghost" data-action="plan-draft-drop" data-key="${esc(draft.key)}">${esc(t('schedule.plans.draftDiscard'))}</button></div></div>`).join('');
  const empty = !cards.length
    ? `<div class="sp-empty"><b>${esc(t('schedule.plans.none'))}</b><p>${esc(t('schedule.plans.noneText', { name: userName(userId) }))}</p></div>` : '';
  const subjectCount = subjectsOf(userId).length;
  const subjects = subjectCount || all.some((plan) => plan.kind === 'timetable')
    ? `<div class="sp-rows"><button type="button" class="sp-row" data-action="plan-subjects"><span>${esc(t('schedule.plans.subjectsRooms'))}</span><span class="sp-row__end">${esc(t('schedule.plans.subjectCount', { count: subjectCount }))}<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></span></button></div>` : '';
  // With plans on the page the "+" of the head or the dock makes a new one; without any, a button stands here too.
  return `<section class="sp-page">${personChipsHtml('plan-person', userId)}${drafts}${convert}${empty}${shown}`
    + (writable && !cards.length ? `<button type="button" class="btn btn--primary sp-new" data-action="plan-new"><i data-lucide="plus" aria-hidden="true"></i>${esc(t('schedule.plans.new'))}</button>` : '')
    + subjects + offHtml + `<p class="sp-note">${esc(t('schedule.plans.many'))}</p></section>`;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

const TEMPLATE_WORDS: Record<TemplateId, { title: string; text: string; name: string; item?: string }> = {
  school: { title: 'schedule.plans.tpl.school', text: 'schedule.plans.tplText.school', name: 'schedule.plans.tplName.school' },
  university: { title: 'schedule.plans.tpl.university', text: 'schedule.plans.tplText.university', name: 'schedule.plans.tplName.university' },
  vocational: { title: 'schedule.plans.tpl.vocational', text: 'schedule.plans.tplText.vocational', name: 'schedule.plans.tpl.vocational', item: 'schedule.plans.tplItem.vocational' },
  work: { title: 'schedule.plans.tpl.work', text: 'schedule.plans.tplText.work', name: 'schedule.plans.category.work', item: 'schedule.plans.tplItem.office' },
  shifts: { title: 'schedule.plans.tpl.shifts', text: 'schedule.plans.tplText.shifts', name: 'schedule.plans.rotationKind' },
  self_employed: { title: 'schedule.plans.tpl.selfEmployed', text: 'schedule.plans.tplText.selfEmployed', name: 'schedule.plans.tplName.selfEmployed', item: 'schedule.plans.tplItem.office' },
  club: { title: 'schedule.plans.tpl.club', text: 'schedule.plans.tplText.club', name: 'schedule.plans.category.club', item: 'schedule.plans.tplItem.club' },
  empty: { title: 'schedule.plans.tpl.empty', text: 'schedule.plans.tplText.empty', name: 'schedule.plans.tplName.empty' },
};

function templatesHtml(userId: number) {
  const people = planPeople().filter((person) => canWrite(Number(person.id)));
  const chips = people.length > 1 ? `<div class="day-sheet__chips" role="group" aria-label="${esc(t('schedule.owner'))}">${people.map((person) => `<button type="button" class="filter-chip${Number(person.id) === userId ? ' filter-chip--active' : ''}" data-panel="person" data-id="${person.id}" aria-pressed="${Number(person.id) === userId}">${esc(person.display_name)}</button>`).join('')}</div>` : '';
  return `<div class="sp-sheet">${chips}<p class="sp-hint">${esc(t('schedule.plans.chooseTypeFor', { name: userName(userId) }))}</p><div class="sp-templates">`
    + TEMPLATES.map((id) => `<button type="button" class="sp-template" data-panel="template" data-template="${id}"><b>${esc(t(TEMPLATE_WORDS[id].title))}</b><span>${esc(t(TEMPLATE_WORDS[id].text))}</span></button>`).join('')
    + `</div><button type="button" class="sp-row sp-row--plain" data-panel="month"><span>${esc(t('schedule.plans.noPattern'))}</span><span class="sp-row__end">${esc(t('schedule.mine.fillMonth'))}<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></span></button></div>`;
}

function templatePanel(start: number): Panel {
  let userId = start;
  return {
    title: t('schedule.plans.chooseType'),
    body: () => templatesHtml(userId),
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      if (action === 'person') { userId = Number(button.dataset.id); control.refresh(); return; }
      control.close();
      choosePlanPerson(userId);
      if (action === 'month') { openDialog('fill', { userId }); return; }
      const id = button.dataset.template as TemplateId;
      if (id === 'shifts') { openDialog('create', 'entry', { mode: 'pattern', userId }); return; }
      const words = TEMPLATE_WORDS[id];
      openEditor(templatePlan(id, { userId, name: t(words.name), today: todayKey(), title: words.item ? t(words.item) : '' }), { isNew: true });
    },
  };
}

/** "What kind of plan?" for the person shown, else me. */
export function openTemplates({ userId = null }: { userId?: number | null } = {}) {
  if (readOnly()) return;
  const wanted = userId ?? planPerson();
  const writable = planPeople().map((person) => Number(person.id)).filter((id) => canWrite(id));
  if (!writable.length) return;
  showPanel(templatePanel(writable.includes(wanted) ? wanted : writable[0]));
}

// ---------------------------------------------------------------------------
// A rotation used as a timetable
// ---------------------------------------------------------------------------

interface ConvertPreview {
  plan: Plan & { items: { subject_name?: string | null; title: string | null }[] };
  fields: { id: number; name: string }[];
  mapping: { subject_field_id: number | null; room_field_id: number | null; teacher_field_id: number | null };
  subjects: string[];
  skipped: number;
  revealed_pattern_ids: number[];
  overlapping_pattern_ids: number[];
}

/** What was chosen in the sheet; `pause` null = as the kind of plan suggests. */
interface Choice { name: string; category: string; pause: boolean | null }

/** A school timetable rests in the school holidays unless said otherwise. */
const pauses = (choice: Choice) => choice.pause ?? choice.category === 'school';

function convertHtml(preview: ConvertPreview, choice: Choice, holidays = planData.holidays.school) {
  const select = (key: keyof ConvertPreview['mapping'], label: string) => `<label class="sp-field"><span class="form-label">${esc(label)}</span><select class="form-input" name="${key}">`
    + `<option value="">${esc(t('schedule.plans.noField'))}</option>`
    + preview.fields.map((field) => `<option value="${field.id}"${preview.mapping[key] === field.id ? ' selected' : ''}>${esc(field.name)}</option>`).join('') + '</select></label>';
  const warnings = [
    preview.skipped ? t('schedule.plans.convertSkipped', { count: preview.skipped }) : '',
    preview.revealed_pattern_ids.length ? t('schedule.plans.convertRevealed') : '',
    preview.overlapping_pattern_ids?.length ? t('schedule.plans.convertOverlap') : '',
  ].filter(Boolean);
  return `<div class="sp-sheet"><label class="sp-field"><span class="form-label">${esc(t('schedule.name'))}</span><input class="form-input" name="name" maxlength="100" value="${esc(choice.name)}"></label>`
    + `<label class="sp-field"><span class="form-label">${esc(t('schedule.plans.kindOfPlan'))}</span><select class="form-input" name="category">${['school', 'university', 'vocational'].map((id) => `<option value="${id}"${choice.category === id ? ' selected' : ''}>${esc(categoryName(id))}</option>`).join('')}</select></label>`
    + select('subject_field_id', t('schedule.plans.subjectField')) + select('room_field_id', t('schedule.plans.roomField')) + select('teacher_field_id', t('schedule.plans.teacherField'))
    // Without a source of holidays there is nothing to pause for.
    + (holidays ? toggleRowHtml({ label: t('schedule.plans.pauseSchool'), checked: pauses(choice), control: 'switch', className: 'sp-switch', attrs: { name: 'pause_school_holidays' } }) : '')
    + `<p class="sp-hint">${esc(t('schedule.plans.convertSummary', { lessons: preview.plan.items.length, subjects: preview.subjects.join(', ') || '\u2013' }))}</p>`
    + warnings.map((warning) => `<p class="sp-warning">${esc(warning)}</p>`).join('')
    + `<p class="sp-hint">${esc(t('schedule.plans.convertOff'))}</p>`
    + `<button type="button" class="btn btn--primary" data-panel="convert">${esc(t('schedule.plans.convert'))}</button></div>`;
}

async function reloadPlans() {
  await requestReload();
  renderSchedulePage();
}

/** Converted subjects would all carry the colour of the lesson's shift type: give the new ones their own. */
async function colourNewSubjects(userId: number, created: number[]) {
  await loadPlanData();
  const before = subjectsOf(userId).filter((subject) => !created.includes(subject.id)).length;
  const colors = familyColorOptions().slice(1);
  for (const [index, id] of created.entries()) {
    // A failed recolouring only leaves the colours alike.
    await api.put(`/schedule/subjects/${id}`, { color: colors[(before + index) % colors.length].value }).catch(() => {});
  }
  await loadPlanData();
  return subjectsOf(userId).filter((subject) => created.includes(subject.id));
}

const sameSubject = (a: Subject, b: Subject) => (['name', 'short_name', 'room', 'teacher', 'color'] as const).every((key) => a[key] === b[key]);

async function convert(pattern: SchedulePattern, body: Record<string, unknown>) {
  const userId = Number(pattern.user_id);
  const response = await api.post(`/schedule/patterns/${pattern.id}/convert`, body);
  const plan: Plan = response.data.plan;
  // The conversion stands either way.
  const made = await colourNewSubjects(userId, response.data.created_subject_ids ?? []).catch(() => []);
  const offer = offerUndo({
    message: t('schedule.plans.converted'),
    undo: async () => {
      await api.delete(`/schedule/plans/${plan.id}?revision=${plan.revision}`);
      await api.put(`/schedule/patterns/${pattern.id}`, { is_active: true });
      // The subjects the conversion made go with it, unless somebody has changed or used one since.
      await loadPlanData();
      const now = new Map(subjectsOf(userId).map((subject) => [subject.id, subject]));
      for (const subject of made) {
        const current = now.get(subject.id);
        if (current && sameSubject(subject, current)) await api.delete(`/schedule/subjects/${subject.id}?only_unused=1`).catch(() => {});
      }
      await loadPlanData();
      await reloadPlans();
    },
    onError: (error) => { showToast(scheduleErrorMessage(error), 'danger'); void reloadPlans(); },
  });
  await reloadAfterSave(reloadPlans);
  return offer;
}

async function openConvert(pattern: SchedulePattern) {
  const ask = async (body: Record<string, unknown>): Promise<ConvertPreview> => (await api.post(`/schedule/patterns/${pattern.id}/convert`, { ...body, dry_run: true })).data;
  let preview = await ask({});
  const choice: Choice = { name: pattern.name, category: 'school', pause: null };
  // Room and teacher are only taken over when named: a field that says so by its name is suggested.
  const guess = (words: RegExp) => preview.fields.find((field) => words.test(field.name) && field.id !== preview.mapping.subject_field_id)?.id ?? null;
  const room = preview.mapping.room_field_id ?? guess(/raum|room|salle|aula|sala/i);
  const teacher = preview.mapping.teacher_field_id ?? guess(/lehr|teach|prof|docent/i);
  if (room || teacher) preview = await ask({ room_field_id: room, teacher_field_id: teacher });
  let busy = false;
  let converted = false;
  let touched = false;
  const read = (control: PanelControl) => {
    const field = (name: string) => control.host.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '';
    choice.name = field('name').trim() || pattern.name;
    choice.category = field('category');
    const id = (name: string) => (field(name) ? Number(field(name)) : null);
    return { subject_field_id: id('subject_field_id'), room_field_id: id('room_field_id'), teacher_field_id: id('teacher_field_id') };
  };
  showPanel({
    title: t('schedule.plans.convertTitle'),
    body: () => convertHtml(preview, choice),
    hasInput: () => touched && !converted,
    onChange: async (event: UiEvent, control) => {
      touched = true;
      if (event.target?.name === 'pause_school_holidays') choice.pause = Boolean(event.target.checked);
      read(control);
      if (event.type === 'change' && event.target?.name === 'category') control.refresh();
      if (event.type !== 'change' || !String(event.target?.name ?? '').endsWith('_field_id')) return;
      try { preview = await ask(read(control)); control.refresh(); } catch (error) { showToast(scheduleErrorMessage(error), 'danger'); }
    },
    onClick: async (button, control) => {
      if (button.dataset.panel !== 'convert' || busy) return;
      busy = true;
      (button as HTMLButtonElement).disabled = true;
      try {
        const mapping = read(control);
        // The sheet stays until the answer: a second tap must not land on what lies under it.
        button.setAttribute('aria-busy', 'true');
        await convert(pattern, { ...mapping, name: choice.name, category: choice.category, pause_school_holidays: planData.holidays.school && pauses(choice) });
        converted = true;
        control.close();
      } catch (error) {
        control.close();
        converted = true;
        showToast(scheduleErrorMessage(error), 'danger');
        await reloadPlans().catch(() => {});
      } finally { busy = false; }
    },
  });
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

async function fetchPlans() {
  failed = null;
  try { await loadPlanData(); } catch (error) { failed = error; return; }
  // Not waited for: the list stands without it, and a failed read only leaves the hint out.
  const current = planData.plans.filter((plan) => canWrite(plan.user_id));
  void findHidden([...new Set(current.map((plan) => plan.user_id))].flatMap((userId) => seriesOf(plansOf(userId), todayKey()).map((series) => series.current)))
    .then((changed) => { if (changed && root?.querySelector('.sp-page:not(.sp-editor)')) renderSchedulePage(); })
    .catch(() => {});
}

async function activate({ paint }: ViewActivation) {
  // A sheet in the column with input asks before the page is left.
  setLeaveGuard(mayDropPanel);
  paint();
  await fetchPlans();
  renderSchedulePage();
}

const activeRotations = () => state.patterns.filter((pattern) => Boolean(pattern.is_active));

/**
 * From the rotation to its plan: the plan first, so a failure between the two writes never leaves the days empty.
 * If the rotation cannot be switched off, the plan goes off again and all is as it was.
 */
async function switchOver(parts: Plan[], rotationId: SchedulePattern['id']) {
  try {
    for (const part of parts) await setPlanActive(part, true);
    await api.put(`/schedule/patterns/${rotationId}`, { is_active: false });
  } catch (error) {
    // An answer may have been lost: go by what the server holds now. The switch's handler draws afterwards.
    await requestReload();
    if (activeRotations().some((pattern) => pattern.id === rotationId)) {
      for (const { id } of parts) {
        const now = planData.plans.find((plan) => plan.id === id);
        if (now?.active) await setPlanActive(now, false);
      }
    }
    throw error;
  }
}

/** The other way round: the rotation first, then its plan off; if that fails, all goes back to how it was. */
async function switchBack(twins: Plan[], rotationId: number) {
  const rotation = (active: boolean) => api.put(`/schedule/patterns/${rotationId}`, { is_active: active });
  try { await rotation(true); } catch (error) {
    // Only the answer may be lost: go by what the server holds, and go on if the rotation is on.
    await requestReload();
    if (!activeRotations().some((pattern) => Number(pattern.id) === rotationId)) throw error;
  }
  try {
    for (const part of twins) await setPlanActive(part, false);
  } catch (error) {
    await requestReload();
    const now = twins.map(({ id }) => planData.plans.find((plan) => plan.id === id));
    if (now.some((plan) => plan?.active)) {
      // The plan first: if this fails too, both are on rather than neither.
      for (const plan of now) if (plan && !plan.active) await setPlanActive(plan, true);
      await rotation(false);
    }
    throw error;
  }
}

// One switch at a time: the second tap on it waits for the answer to the first.
const switching = new Set<string>();

async function onChange(event: UiEvent) {
  const input = event.target as HTMLInputElement;
  const planId = input?.dataset?.planActive;
  const rotationId = input?.dataset?.rotationActive;
  if (!planId && !rotationId) return;
  const key = planId ? `plan:${planId}` : `rotation:${rotationId}`;
  if (switching.has(key)) return;
  switching.add(key);
  input.disabled = true;
  try {
    if (planId) {
      const plan = planData.plans.find((item) => item.id === Number(planId))!;
      const series = seriesOf(plansOf(plan.user_id), todayKey()).find(({ current }) => current.id === plan.id)!;
      const parts = [series.current, ...series.later];
      // Its rotation was switched on again meanwhile: both would show every lesson twice.
      const rotation = input.checked ? activeRotations().find((pattern) => parts.some((part) => part.source_pattern_id === Number(pattern.id))) : undefined;
      if (rotation && !(await confirmModal(t('schedule.plans.twiceRotationTitle', { name: rotation.name }), { detail: t('schedule.plans.twiceRotationDetail'), confirmLabel: t('schedule.plans.twiceRotationConfirm') }))) {
        input.checked = false;
        return;
      }
      if (rotation) await switchOver(parts, rotation.id);
      else for (const part of parts) await setPlanActive(part, input.checked);
    } else {
      // The rotation was turned into a plan: both switched on would show every lesson twice.
      const twins = input.checked ? planData.plans.filter((plan) => plan.active && plan.source_pattern_id === Number(rotationId)) : [];
      if (twins.length && !(await confirmModal(t('schedule.plans.twiceTitle', { name: twins[0].name }), { detail: t('schedule.plans.twiceDetail'), confirmLabel: t('schedule.plans.twiceConfirm') }))) {
        input.checked = false;
        return;
      }
      if (twins.length) await switchBack(twins, Number(rotationId));
      else await api.put(`/schedule/patterns/${rotationId}`, { is_active: input.checked });
    }
  } catch (error) {
    showToast(conflictOf(error) ? t('schedule.plans.conflictReloaded') : scheduleErrorMessage(error), 'danger');
  } finally {
    switching.delete(key);
    await reloadPlans().catch((error) => showToast(scheduleErrorMessage(error), 'danger'));
    refocusAfterRender();
    const toggle = root?.querySelector<HTMLElement>(planId ? `[data-plan-active="${planId}"]` : `[data-rotation-active="${rotationId}"]`);
    // Switched off, the card stands in the closed group: the focus goes to its head, not into the hidden.
    const fold = toggle?.closest<HTMLElement>('details:not([open])');
    (fold?.querySelector<HTMLElement>('summary') ?? toggle)?.focus({ preventScroll: true });
  }
}

const actions = {
  'plan-person': (button: HTMLElement) => { choosePlanPerson(Number(button.dataset.id)); renderSchedulePage(); },
  'plan-open': (button: HTMLElement) => {
    const plan = planData.plans.find((item) => item.id === Number(button.dataset.id));
    if (plan) openEditor(plan);
  },
  'plan-new': () => openTemplates(),
  'plan-rotation': (button: HTMLElement) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    // Somebody else's opens too: the dialog is then read only.
    if (pattern) openDialog('pattern-edit', pattern);
  },
  'plan-subjects': async () => { choosePlanPerson(planPerson()); await navigate(scheduleRouteForView('subjects')); },
  'plan-draft': (button: HTMLElement) => {
    const draft = draftsOf(currentUserId).find((item) => item.key === button.dataset.key);
    if (draft) resumeDraft(draft);
  },
  'plan-draft-drop': async (button: HTMLElement) => {
    if (!(await confirmModal(t('modal.unsavedChanges'), { detail: t('schedule.plans.discardDetail'), confirmLabel: t('schedule.plans.draftDiscard'), danger: true }))) return;
    dropDraft(button.dataset.key!);
    renderSchedulePage();
    refocusAfterRender();
  },
  'plan-convert': async (button: HTMLElement) => {
    const pattern = state.patterns.find((item) => Number(item.id) === Number(button.dataset.id));
    if (pattern) await openConvert(pattern);
  },
  'plan-hidden': async (button: HTMLElement) => {
    const plan = planData.plans.find((item) => item.id === Number(button.dataset.id));
    if (plan) await offerToClear(plan, { fromCard: true }).catch((error) => showToast(scheduleErrorMessage(error), 'danger'));
  },
  'plan-retry': async () => { resetPlanData(); renderSchedulePage(); await fetchPlans(); renderSchedulePage(); },
};

export const view: ScheduleView = {
  id: 'plans',
  render: () => plansHtml(),
  activate,
  reload: fetchPlans,
  reset: () => { choosePlanPerson(null); failed = null; forgetHidden(); resetPlanData(); resetFolds(); },
  onChange,
  fabIntent: () => (canWrite(planPerson()) ? 'plans' : null),
  actions,
  readSafeActions: ['plan-person', 'plan-open', 'plan-rotation', 'plan-subjects', 'plan-retry'],
  testApi: { plansHtml, templatesHtml, convertHtml, planSummary, isTimetableRotation },
};
