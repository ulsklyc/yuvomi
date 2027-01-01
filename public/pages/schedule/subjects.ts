// Subjects with their usual room and teacher, per person: a page behind Plans, and the same list and form as
// sheets inside the plan editor. Changing the usual room changes every lesson without a room of its own.
import type { ScheduleView, ViewActivation } from './types.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { showToast } from '/utils/toast-show.ts';
import { safeHexColor, USER_COLOR_DEFAULT } from '/utils/color.ts';
import { colorPickerHtml, familyColorOptions, wireColorPicker } from '/utils/color-picker.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { loadErrorHTML } from '/utils/empty-state.ts';
import { canWrite, readOnly, renderSchedulePage, scheduleErrorMessage, userName } from './shared.ts';
import { showPanel, mayDropPanel, type Panel, type PanelControl } from './panel.ts';
import { setLeaveGuard } from '/utils/leave-guard.ts';
import type { Subject } from './plan-model.ts';
import { copySubjects, deleteSubject, loadPlanData, planData, saveSubject, subjectById, subjectUse, subjectsOf } from './plan-store.ts';
import { choosePlanPerson, personChipsHtml, planPerson } from './plan-people.ts';

let failed: unknown = null;

/** Other people with subjects, to take them over from. */
const othersThan = (userId: number) => [...new Set(planData.subjects.map((subject) => Number(subject.user_id)))].filter((id) => id !== Number(userId));

function rowsHtml(userId: number, attr: (subject: Subject) => string, writable: boolean) {
  const rows = subjectsOf(userId).map((subject) => {
    const use = subjectUse(subject);
    const meta = [subject.room, subject.teacher, use ? t('schedule.plans.lessons', { count: use }) : ''].filter(Boolean).join(' \u00b7 ');
    return `<button type="button" class="sp-item" ${attr(subject)}${writable ? '' : ' disabled'}>`
      + `<span class="sv-dot" style="--shift-color:${esc(safeHexColor(subject.color, USER_COLOR_DEFAULT))}" aria-hidden="true"></span>`
      + `<span class="sp-item__main"><b>${esc(subject.name)}</b><span>${esc(meta || t('schedule.plans.noRoom'))}</span></span>`
      + '<i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button>';
  }).join('');
  return rows ? `<div class="sp-rows">${rows}</div>` : `<p class="sp-hint">${esc(t('schedule.plans.noSubjects'))}</p>`;
}

const copyHtml = (userId: number, attr: (id: number) => string) => othersThan(userId)
  .map((id) => `<button type="button" class="btn btn--ghost" ${attr(id)}>${esc(t('schedule.plans.copyFrom', { name: userName(id) }))}</button>`).join('');

function subjectsHtml() {
  if (failed) return loadErrorHTML({ title: t('common.errorGeneric'), error: failed, attrs: { 'data-action': 'subject-retry' } });
  if (!planData.loaded) return `<div role="status"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows: 3, lines: 2 })}</div>`;
  const userId = planPerson();
  const writable = !readOnly() && canWrite(userId);
  return `<section class="sp-page">${personChipsHtml('subject-person', userId)}`
    + rowsHtml(userId, (subject) => `data-action="subject-edit" data-id="${subject.id}"`, writable)
    + (writable ? `<button type="button" class="btn btn--primary sp-new" data-action="subject-new"><i data-lucide="plus" aria-hidden="true"></i>${esc(t('schedule.plans.newSubjectLong'))}</button>`
      + copyHtml(userId, (id) => `data-action="subject-copy" data-user="${id}"`) : '')
    + `<p class="sp-note">${esc(t('schedule.plans.subjectsNote'))}</p></section>`;
}

function subjectFormHtml(subject: Subject | null, error = '', removable = false) {
  const text = (name: string, label: string, value: string | null | undefined, max = 100) =>
    `<label class="sp-field"><span class="form-label">${esc(label)}</span><input class="form-input" name="${name}" maxlength="${max}" value="${esc(value ?? '')}" autocomplete="off"></label>`;
  return '<div class="sp-sheet">' + text('name', t('schedule.name'), subject?.name)
    + text('short_name', t('schedule.plans.shortName'), subject?.short_name, 12)
    + `<div class="sp-two">${text('room', t('schedule.plans.usualRoom'), subject?.room)}${text('teacher', t('schedule.plans.teacher'), subject?.teacher)}</div>`
    + `<div class="sp-field"><span class="form-label">${esc(t('schedule.color'))}</span>${colorPickerHtml({ name: 'color', value: subject?.color ?? '', label: t('schedule.color') })}</div>`
    + (error ? `<p class="sp-warning" role="alert">${esc(error)}</p>` : '')
    + `<button type="button" class="btn btn--primary" data-panel="save">${esc(t('schedule.plans.apply'))}</button>`
    + (removable ? `<button type="button" class="btn btn--danger-outline" data-panel="delete">${esc(t('schedule.plans.deleteSubject'))}</button>` : '') + '</div>';
}

/**
 * The form of one subject. `done` gets the stored subject, or null after a deletion; `removable` is off inside the
 * plan editor, where a deletion would outdate the open draft.
 */
export function subjectFormPanel(userId: number, subject: Subject | null, { done, removable = false }: { done: (saved: Subject | null) => void; removable?: boolean }): Panel {
  // A new subject starts with the next colour of the row, so two subjects tell apart without a choice (the first
  // swatch is grey and skipped).
  const colors = familyColorOptions().slice(1);
  const next = colors[subjectsOf(userId).length % colors.length]?.value ?? null;
  // What was typed survives a redraw with an error.
  const draft: Subject = subject ? { ...subject } : { id: 0, user_id: userId, name: '', short_name: null, room: null, teacher: null, color: next };
  let error = '';
  let busy = false;
  const initial = JSON.stringify(draft);
  const read = (host: HTMLElement) => {
    const text = (name: string) => host.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value.trim() || null;
    return { name: text('name') ?? '', short_name: text('short_name'), room: text('room'), teacher: text('teacher'), color: text('color') };
  };
  const run = async (control: PanelControl, work: () => Promise<Subject | null>) => {
    if (busy) return;
    busy = true;
    try {
      const saved = await work();
      // Stored: there is nothing to ask about any more.
      Object.assign(draft, JSON.parse(initial));
      control.close();
      done(saved);
    } catch (failure) {
      error = scheduleErrorMessage(failure);
      control.refresh();
    } finally { busy = false; }
  };
  return {
    title: t(subject ? 'schedule.plans.editSubject' : 'schedule.plans.newSubjectLong'),
    body: () => subjectFormHtml(draft, error, removable && Boolean(subject)),
    onPaint: (host) => wireColorPicker(host),
    hasInput: () => JSON.stringify(draft) !== initial,
    // What is typed is taken at once, so a redraw of the page keeps it.
    onChange: (_event, control) => { Object.assign(draft, read(control.host)); },
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      if (action === 'save') {
        Object.assign(draft, read(control.host));
        if (!draft.name) { error = t('schedule.plans.nameRequired'); control.refresh(); return; }
        const { name, short_name, room, teacher, color } = draft;
        // A slow line shows that the tap was taken.
        Object.assign(button as HTMLButtonElement, { disabled: true, textContent: t('common.saving') });
        button.setAttribute('aria-busy', 'true');
        await run(control, () => saveSubject(userId, subject?.id ?? null, { name, short_name, room, teacher, color }));
      } else if (action === 'delete' && subject) {
        if (!(await control.confirm(t('schedule.plans.deleteSubjectTitle', { name: subject.name }), { danger: true, confirmLabel: t('schedule.delete') }))) return;
        // Its lessons keep the name, room and colour they showed.
        await run(control, async () => { await deleteSubject(subject); return null; });
      }
    },
  };
}

/** The same list as a sheet, for the plan editor. */
export function subjectListPanel(userId: number, onDone: () => void): Panel {
  return {
    title: t('schedule.plans.subjectsRooms'),
    body: () => '<div class="sp-sheet">' + rowsHtml(userId, (subject) => `data-panel="edit" data-id="${subject.id}"`, true)
      + `<button type="button" class="btn btn--secondary" data-panel="new">${esc(t('schedule.plans.newSubjectLong'))}</button>`
      + copyHtml(userId, (id) => `data-panel="copy" data-user="${id}"`)
      + `<p class="sp-hint">${esc(t('schedule.plans.subjectsNote'))}</p></div>`,
    onClick: async (button, control) => {
      const action = button.dataset.panel;
      if (action === 'copy') {
        (button as HTMLButtonElement).disabled = true;
        try { showToast(t('schedule.plans.copied', { count: await copySubjects(Number(button.dataset.user), userId) }), 'success'); }
        catch (error) { showToast(scheduleErrorMessage(error), 'danger'); }
        onDone();
        if (control.inSheet) control.refresh();
        return;
      }
      if (action !== 'edit' && action !== 'new') return;
      const subject = action === 'edit' ? subjectById(Number(button.dataset.id)) : null;
      if (!control.inSheet) control.close();
      showPanel(subjectFormPanel(userId, subject, { done: () => { onDone(); showPanel(subjectListPanel(userId, onDone)); } }));
    },
  };
}

function openForm(subject: Subject | null) {
  const userId = planPerson();
  if (readOnly() || !canWrite(userId)) return;
  showPanel(subjectFormPanel(userId, subject, {
    removable: true,
    done: (saved) => {
      // A deletion changes the plans that used it (they keep the name as their own title).
      if (!saved) void loadPlanData().then(() => renderSchedulePage());
      renderSchedulePage();
    },
  }));
}

async function fetchSubjects() {
  failed = null;
  try { await loadPlanData(); } catch (error) { failed = error; }
}

async function activate({ paint }: ViewActivation) {
  setLeaveGuard(mayDropPanel);
  paint();
  await fetchSubjects();
  renderSchedulePage();
}

const copying = new Set<number>();

const actions = {
  'subject-person': (button: HTMLElement) => { choosePlanPerson(Number(button.dataset.id)); renderSchedulePage(); },
  'subject-new': () => openForm(null),
  'subject-edit': (button: HTMLElement) => openForm(subjectById(Number(button.dataset.id))),
  'subject-copy': async (button: HTMLElement) => {
    const from = Number(button.dataset.user);
    if (copying.has(from)) return;
    copying.add(from);
    try { showToast(t('schedule.plans.copied', { count: await copySubjects(from, planPerson()) }), 'success'); }
    finally { copying.delete(from); renderSchedulePage(); }
  },
  'subject-retry': async () => { await fetchSubjects(); renderSchedulePage(); },
};

export const view: ScheduleView = {
  id: 'subjects',
  render: subjectsHtml,
  activate,
  reload: fetchSubjects,
  reset: () => { failed = null; },
  fabIntent: () => (canWrite(planPerson()) ? 'subjects' : null),
  actions,
  readSafeActions: ['subject-person', 'subject-retry'],
  testApi: { subjectsHtml, subjectFormHtml, subjectFormPanel },
};
