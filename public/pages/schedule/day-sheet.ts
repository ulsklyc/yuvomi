// The day of one person: change what applies, field values, note, further shifts. A tap on a shift writes at
// once and offers undo, which restores the former state exactly (shift type, note and field values).
// Opens as a sheet or in the right-hand column (panel.ts).
import { showToast } from '/utils/toast-show.ts';
import type { ScheduleEntry, ShiftType, ShiftTypeField, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { esc } from '/utils/html.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { memberRanks, memberRankOf } from '/utils/member-order.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { confirmModal, confirmOverModal, closeModal, captureModalContext } from '/components/modal/index.ts';
import { changeWords, isCancelled, isPlanEntry, lessonRoom, lessonTeacher } from '/utils/schedule-plan.ts';
import { showPanel, typingIn, panelHost, mayDropPanel, type Panel, type PanelControl } from './panel.ts';
import { setLeaveGuard } from '/utils/leave-guard.ts';
import { recentFieldValues } from './model.ts';
import { enqueueDay, daySettled, freshOverrides, pendingIntents, withIntents, isLessonIntent, type DayIntent, type DayResult } from './day-queue.ts';
import { lessonViewHtml, timesHtml, patchOf, formDefaults, lessonsInTimeOff, endsNextDay, asksForEnd, movedEnd, type LessonForm, type LessonMode, type Subject } from './day-lesson.ts';
import { restExtras, type LessonPatch } from './lesson-change.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { hasClockTimes, attachedFieldValues, canWrite, continuesInto, untilText, deleteUnlessGone, isFullDayShift, isNightShift, openDialog, members, personDiscHtml, renderSchedulePage, requestReload, requestDaysReload, scheduleErrorMessage, shiftTimeLine, shiftTypeGroups, retiredTypeIds, state, userName } from './shared.ts';
import { colorStyle, timeText } from './parts.ts';
import { keepOffer } from './kept-offer.ts';

export { freshOverrides };

const QUICK_FALLBACK_LIMIT = 6;
const QUICK_OWN_LIMIT = 8;
// Up to this many shift types every one gets a tile; above, the person's own ones and a button for the rest.
const ALL_TILES_MAX = 11;

/** Der Schreibweg der Mein-Plan-Aktionen: ein Aufruf, eine Transaktion (PUT /schedule/overrides/bulk). */
type Refresh = (() => Promise<unknown>) | null | undefined;

export function writeOverrides({ userId, days = [], clear = [] }: { userId: number; days?: { date_key: string; shift_type_id: number | null }[]; clear?: string[] }) {
  return api.put('/schedule/overrides/bulk', { user_id: Number(userId), days, clear });
}

/** Die Ausnahme dieser Person an diesem Tag, wie `GET /schedule/overrides` sie liefert - oder null. */
export function overrideOn(userId: number, dateKey: string, overrides = state.overrides) {
  return overrides.find((row) => Number(row.user_id) === Number(userId) && row.date_key === dateKey) ?? null;
}

/** Hat die Person irgendeinen aktiven Rhythmus? Dann heisst "Ausnahme loeschen" "Zurueck zur Rotation". */
export function hasRotation(userId: number, patterns = state.patterns) {
  return patterns.some((pattern) => Number(pattern.user_id) === Number(userId) && pattern.is_active !== false && pattern.is_active !== 0);
}

/**
 * Die Schichtarten der Zeile "Aendern zu": die eigenen der Person (Arten in ihrem
 * Rhythmus und die zuletzt benutzten), dazu alle ganztaegigen Abwesenheiten.
 * Ohne eigene Arten (neue Person) bleiben die ersten Schichtarten des Haushalts.
 */
export function quickTypes(userId: number, { types: all = state.types, patterns = state.patterns, overrides = state.overrides } = {}) {
  const retired = retiredTypeIds({ patterns, overrides });
  const types = all.filter((type) => !retired.has(Number(type.id)));
  const byId = new Map(types.map((type) => [Number(type.id), type]));
  const own: ShiftType[] = [];
  const remember = (id: number | null) => {
    const type = id == null ? null : byId.get(Number(id));
    if (type && !own.includes(type)) own.push(type);
  };
  for (const pattern of patterns) {
    if (Number(pattern.user_id) !== Number(userId) || pattern.is_active === false || pattern.is_active === 0) continue;
    for (const day of [...(pattern.days ?? [])].sort((a, b) => a.position - b.position)) remember(day.shift_type_id);
  }
  // Dazu die zuletzt benutzten Arten (unregelmaessige Plaene tragen im Rhythmus oft nur eine).
  const entered = (row: any) => row.updated_at ?? row.created_at ?? '';
  const recent = overrides.filter((row) => Number(row.user_id) === Number(userId)).sort((a, b) => entered(b).localeCompare(entered(a)) || b.date_key.localeCompare(a.date_key));
  for (const row of recent) if (own.length < QUICK_OWN_LIMIT) remember(row.shift_type_id);
  if (!own.length) types.filter(hasClockTimes).slice(0, QUICK_FALLBACK_LIMIT).forEach((type) => remember(type.id));
  for (const type of types) if (!hasClockTimes(type)) remember(type.id);
  return own;
}

/** Was der Tag fuer diese Person gerade ist: Ausnahme, Rotation, nichts. */
export function dayOrigin(userId: number, entries: ScheduleEntry[]) {
  const primary = entries.filter((entry: ScheduleEntry) => entry.source !== 'extra');
  const first = primary[0];
  if (!first) return { kind: 'none' };
  if (first.source === 'override') return { kind: hasRotation(userId) ? 'changed' : 'entered' };
  if (first.source === 'plan') return { kind: 'plan', name: [...new Set(primary.filter(isPlanEntry).map((entry) => entry.plan?.name ?? ''))].join(', ') };
  const pattern = state.patterns.find((item) => Number(item.id) === Number(first.pattern_id));
  return { kind: 'rotation', name: pattern?.name ?? '' };
}

function originText(origin: any, writable = true) {
  // Who may not change anything reads no hint about changes.
  if (origin.kind === 'rotation') return t(writable ? 'schedule.day.originRotation' : 'schedule.day.originRotationRead', { name: origin.name });
  if (origin.kind === 'plan') return t('schedule.plans.originPlan', { name: origin.name });
  if (origin.kind === 'changed') return t('schedule.day.originChanged');
  if (origin.kind === 'entered') return t('schedule.day.originEntered');
  return t('schedule.day.originNone');
}

function fieldTags(entry: ScheduleEntry) {
  const fields = entry.shift_type?.fields ?? [];
  return fields
    .filter((field: ShiftTypeField) => entry.field_values?.[field.id])
    .map((field: ShiftTypeField) => '<span class="day-sheet__tag">' + esc(field.name) + ': ' + esc(entry.field_values![field.id]) + '</span>').join('');
}

function shiftCard(entry: ScheduleEntry, dateKey: string, { extra = false, cont = false } = {}) {
  const type = entry.shift_type;
  const free = !type;
  const name = free ? t('schedule.freeDay') : (type.name ?? '');
  const time = !type ? '' : cont ? t('schedule.day.continuesFrom', { day: dateText(addLocalDays(dateKey, -1), { weekday: true }) }) + ' \u00b7 ' + untilText(entry) : shiftTimeLine(type);
  const ends = !cont && type && (isNightShift(type) || isFullDayShift(type))
    ? '<span class="day-sheet__ends">' + esc(t('schedule.day.endsOn', { day: dateText(addLocalDays(dateKey, 1), { weekday: true }) })) + '</span>' : '';
  const badge = extra ? '<span class="day-sheet__badge">' + esc(t('schedule.extraBadgeLabel')) + '</span>' : '';
  const note = entry.note && !cont ? '<span class="day-sheet__note">' + esc(entry.note) + '</span>' : '';
  // A lesson says where and with whom, and what was changed; a cancelled one has its name struck through.
  const lesson = isPlanEntry(entry) ? [...changeWords(entry), lessonRoom(entry), lessonTeacher(entry)].filter(Boolean).join(' \u00b7 ') : '';
  // A tap on a lesson opens it.
  const tap = isPlanEntry(entry) && !cont;
  const tag = tap ? 'button' : 'div';
  const where = lesson ? '<span class="day-sheet__note">' + esc(lesson) + '</span>' : '';
  // From the rotation = dashed edge, as in the cells.
  return '<' + tag + (tap ? ' type="button" data-panel="lesson" data-item="' + entry.plan_item_id + '"' : '') + ' class="day-sheet__shift sv-shift' + (tap ? ' day-sheet__shift--tap' : '') + (entry.source === 'pattern' || entry.source === 'plan' || cont ? ' sv-shift--plan' : '') + (cont ? ' day-sheet__shift--cont' : '') + (isCancelled(entry) ? ' is-cancelled' : '') + '"' + colorStyle(type) + '>'
    + '<span class="day-sheet__shift-name">' + esc(name) + badge + '</span>'
    + (time ? '<span class="day-sheet__shift-time">' + esc(time) + '</span>' : '') + ends + where + note
    + (type && !cont ? '<span class="day-sheet__tags">' + fieldTags(entry) + '</span>' : '')
    + (extra && canWrite(entry.user_id) ? extraActions(entry) : '') + '</' + tag + '>';
}

// Edit and delete a further shift: both apply to the whole run of equal days it belongs to (extraGroups()).
function extraActions(entry: ScheduleEntry) {
  const id = esc(String(entry.extra_id));
  return '<span class="day-sheet__extra-actions">'
    + '<button type="button" class="btn btn--secondary btn--sm" data-panel="extra-edit" data-extra-id="' + id + '">' + esc(t('common.edit')) + '</button>'
    + '<button type="button" class="btn btn--secondary btn--sm" data-panel="extra-delete" data-extra-id="' + id + '">' + esc(t('schedule.delete')) + '</button></span>';
}

/** Zwei field_values gelten als gleich, wenn sie dieselben Schluessel UND Werte tragen (Reihenfolge egal). */
export function sameFieldValues(a: Record<string, string> = {}, b: Record<string, string> = {}) {
  const keysA = Object.keys(a);
  return keysA.length === Object.keys(b).length && keysA.every((key) => a[key] === b[key]);
}

/**
 * Zusatzschichten zu Gruppen zusammengefasst: aufeinanderfolgende Tage derselben Person mit gleicher Schichtart, Notiz,
 * Erinnerung und Feldwerten sind EINE Gruppe (Anzeige- und Sammelaktionsebene, die Tabelle bleibt eine Zeile je Tag). Zwei
 * Zusatzschichten am selben Tag verschmelzen nie.
 */
export function extraGroups(extras = state.extras, people = state.users) {
  const ranks = memberRanks(people);
  const sorted = [...extras].sort((a, b) => memberRankOf(ranks, a.user_id) - memberRankOf(ranks, b.user_id)
    || Number(a.user_id) - Number(b.user_id) || a.date_key.localeCompare(b.date_key));
  const groups: any[] = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    const sameSeries = last
      && Number(last.user_id) === Number(row.user_id)
      && Number(last.shift_type_id) === Number(row.shift_type_id)
      && (last.note ?? '') === (row.note ?? '')
      && (last.reminder_offset_minutes ?? null) === (row.reminder_offset_minutes ?? null)
      && sameFieldValues(last.field_values, row.field_values)
      && sameFieldValues(last.detached_field_values ?? {}, row.detached_field_values ?? {})
      && (last.start_time ?? null) === (row.start_time ?? null)
      && (last.end_time ?? null) === (row.end_time ?? null);
    if (sameSeries && addLocalDays(last.to, 1) === row.date_key) {
      last.to = row.date_key;
      last.ids.push(row.id);
    } else {
      groups.push({ user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, reminder_offset_minutes: row.reminder_offset_minutes, field_values: row.field_values ?? {}, ...(row.detached_field_values ? { detached_field_values: row.detached_field_values } : {}), ...(row.start_time ? { start_time: row.start_time, end_time: row.end_time } : {}), from: row.date_key, to: row.date_key, ids: [row.id] });
    }
  }
  return groups;
}

const extraGroupOf = (id: unknown) => extraGroups().find((group) => group.ids.some((item: unknown) => Number(item) === Number(id))) ?? null;

/** What the open day shows and what was typed into it. */
export interface DayDraft {
  userId: number;
  dateKey: string;
  entries: ScheduleEntry[];
  previous: ScheduleEntry[];
  /** Typed into the note field and not queued yet; null = nothing. */
  note: string | null;
  /** Typed under "other value" and not queued yet, by field id. */
  fields: Record<string, string>;
  /** Another day or person is being loaded: nothing is written from what is on screen. */
  loading?: boolean;
  /** Loading it failed; the sheet offers to try again. */
  failed?: boolean;
  /** The number of the latest load; an older answer is ignored. */
  request?: number;
  /** The field whose free input is open. */
  typing: string | null;
  allTypes: boolean;
  /** People the person chips offer (opened from "+"); none = no chips. */
  choose?: number[];
  /** The lesson that is open (its plan item); null = the day. */
  lesson: number | null;
  /** The open form, and what was typed into it. */
  mode: LessonMode;
  form: LessonForm;
  /** The person's own subjects, for a substitute. */
  subjects: Subject[];
  /** Text a failed write gave back for a lesson (or the day, null) that is not open now. */
  held: Map<number | null, Held>;
  /** Typed into a lesson form that was left for another, per day, lesson and form. */
  typed: Map<string, LessonForm>;
  /** The shift type the times form was opened for. */
  formType?: number | null;
}

/** A form as it was filled in when its write failed. */
interface Held { mode: LessonMode; form: LessonForm; formType?: number | null }

export const newDayDraft = (userId: number, dateKey: string, entries: ScheduleEntry[] = [], previous: ScheduleEntry[] = [], choose?: number[]): DayDraft =>
  ({ userId, dateKey, entries, previous, note: null, fields: {}, typing: null, allTypes: false, choose, lesson: null, mode: null, form: {}, subjects: [], held: new Map(), typed: new Map() });

/** The entries as they read once the queue is through. */
const shownEntries = (draft: DayDraft) => withIntents(draft.entries, pendingIntents(draft.userId, draft.dateKey));
const primaryOf = (draft: DayDraft) => shownEntries(draft).filter((entry: ScheduleEntry) => entry.source !== 'extra');
const openLesson = (draft: DayDraft) => (draft.lesson == null ? null : lessonsOf(draft).find((entry) => entry.plan_item_id === draft.lesson) ?? null);
const lessonNote = (draft: DayDraft) => draft.form.note ?? String(openLesson(draft)?.note ?? '');
const lessonNoteDirty = (draft: DayDraft) => Boolean(openLesson(draft)) && draft.form.note !== undefined && draft.form.note.trim() !== String(openLesson(draft)!.note ?? '');

/** A form of the lesson or the times that was filled in and not saved: closing would drop it. */
const formDirty = (draft: DayDraft) => draft.mode != null && Object.keys(draft.form).some((key) => key !== 'note');

// The day's own entries (rotation or override) and its lessons: a lesson is changed on its own, never by an override.
const ownOf = (draft: DayDraft) => primaryOf(draft).filter((entry) => !isPlanEntry(entry));
const lessonsOf = (draft: DayDraft) => primaryOf(draft).filter(isPlanEntry);

/** The one entry the note and the field chips belong to: a day with several own entries has none. */
function onlyEntry(draft: DayDraft) {
  const own = ownOf(draft);
  return own.length === 1 ? own[0] : null;
}

/** Whether the day itself takes a note; a day of lessons only has its notes on the lessons. */
const holdsNote = (draft: DayDraft) => outlook(draft).shifted || ownOf(draft).length === 1 || primaryOf(draft).length === 0;

/** The day as it will be once the queue is through: what is marked and filled in. */
function outlook(draft: DayDraft) {
  const only = onlyEntry(draft);
  let typeId: number | null = only?.shift_type ? Number(only.shift_type.id) : null;
  let shifted = false;
  let note = only?.note ?? '';
  let values: Record<string, string> = { ...(only?.field_values ?? {}) };
  for (const intent of pendingIntents(draft.userId, draft.dateKey)) {
    if (intent.kind === 'shift') { typeId = intent.typeId; shifted = true; }
    else if (intent.kind === 'field') values[intent.fieldId] = intent.value;
    else if (intent.kind === 'note') note = intent.text;
    else if (intent.kind === 'revert') { note = ''; values = {}; }
  }
  const type = shifted ? state.types.find((item) => Number(item.id) === typeId) ?? null : only?.shift_type ?? null;
  return { typeId, shifted, note, values, type };
}

export const noteOf = (draft: DayDraft) => draft.note ?? outlook(draft).note;

/** The values the chips show as chosen: what was picked, else what the day has. */
export function fieldValuesOf(draft: DayDraft): Record<string, string> {
  return { ...outlook(draft).values, ...draft.fields };
}

const isDirty = (draft: DayDraft) => {
  const shown = outlook(draft);
  return lessonNoteDirty(draft) || (draft.note !== null && draft.note.trim() !== shown.note)
    || Object.entries(draft.fields).some(([id, value]) => (shown.values[id] ?? '') !== value);
};

const lessonIntent = (draft: DayDraft, patch: LessonPatch): DayIntent =>
  ({ kind: 'lesson', itemId: draft.lesson!, name: String(openLesson(draft)?.shift_type?.name ?? ''), patch });

/** Takes what was typed as intents of its own: a text never carries a shift. */
function takeText(draft: DayDraft, typeId = outlook(draft).typeId): DayIntent[] {
  const shown = outlook(draft);
  const intents: DayIntent[] = Object.entries(draft.fields)
    .filter(([id, value]) => (shown.values[id] ?? '') !== value)
    .map(([fieldId, value]) => ({ kind: 'field', fieldId, value, typeId, typed: true }));
  if (draft.note !== null && draft.note.trim() !== shown.note) intents.push({ kind: 'note', text: draft.note.trim() });
  if (lessonNoteDirty(draft)) intents.push(lessonIntent(draft, { do: 'note', text: draft.form.note.trim() }));
  delete draft.form.note;
  draft.fields = {};
  draft.note = null;
  return intents;
}

function tile(type: ShiftType | null, selected: boolean) {
  const name = type ? (type.name ?? '') : t('schedule.day.freeShort');
  const time = !type ? t('schedule.views.noShift') : hasClockTimes(type) ? timeText({ shift_type: type } as ScheduleEntry) : t('schedule.allDay');
  // One size for every name, never the short code: two columns leave room for the word.
  return '<button type="button" class="day-sheet__type ' + (type ? 'sv-shift' : 'day-sheet__type--free') + '"' + (type ? colorStyle(type) : '') + ' data-panel="change" data-type-id="' + (type ? esc(String(type.id)) : '') + '"'
    + ' aria-pressed="' + (selected ? 'true' : 'false') + '">'
    + '<span class="day-sheet__type-name">' + esc(name) + '</span><span class="day-sheet__type-time">' + esc(time) + '</span></button>';
}

/** The tiles of the day, and behind one row the names that have none. */
function typeTiles(draft: DayDraft) {
  const primary = primaryOf(draft);
  const marked = outlook(draft);
  const current = marked.shifted || ownOf(draft).length === 1 ? marked.typeId : null;
  const free = marked.shifted ? marked.typeId == null : primary.length > 0 && primary.every((entry) => !entry.shift_type);
  const every = shiftTypeGroups().flatMap((group) => group.types);
  const retired = retiredTypeIds();
  const isRetired = (type: ShiftType) => Number(retired.has(Number(type.id)));
  every.sort((a, b) => isRetired(a) - isRetired(b));
  let shown = every;
  if (!draft.allTypes) {
    const own = every.length > ALL_TILES_MAX ? quickTypes(draft.userId).map((type) => Number(type.id)) : null;
    shown = every.filter((type) => Number(type.id) === current || (own ? own.includes(Number(type.id)) : !isRetired(type)));
  }
  const rest = every.filter((type) => !shown.includes(type));
  const tiles = shown.map((type) => tile(type, current === Number(type.id))).join('') + tile(null, free);
  return '<div class="day-sheet__tiles"><div class="day-sheet__types" role="group" aria-labelledby="day-sheet-quick-label">' + tiles + '</div></div>'
    + (rest.length ? row('all-types', t('schedule.views.moreTypes'), rest.filter((type) => !isRetired(type)).map((type) => type.name).join(', '), 'day-sheet__row--more') : '');
}

// The fields of the day's shift type as chips of the values used before.
function fieldChips(draft: DayDraft) {
  const type = outlook(draft).type;
  const values = fieldValuesOf(draft);
  return (type?.fields ?? []).map((field: ShiftTypeField) => {
    const id = String(field.id);
    const chosen = values[id] ?? '';
    const recent = recentFieldValues(field.id, state);
    if (chosen && !recent.includes(chosen)) recent.unshift(chosen);
    const chips = recent.map((value) => '<button type="button" class="filter-chip' + (value === chosen ? ' filter-chip--active' : '') + '" data-panel="field" data-field="' + esc(id) + '" data-value="' + esc(value) + '" aria-pressed="' + (value === chosen) + '">' + esc(value) + '</button>').join('');
    const input = draft.typing === id
      ? '<form class="day-sheet__inline" data-form="field" data-field="' + esc(id) + '" data-dialog-actions><input class="form-input" name="value" maxlength="200" aria-label="' + esc(field.name) + '" value="' + esc(chosen) + '"><button type="submit" class="btn btn--secondary">' + esc(t('schedule.save')) + '</button></form>'
      : '<button type="button" class="filter-chip" data-panel="field-other" data-field="' + esc(id) + '">' + esc(t('schedule.views.otherValue')) + '</button>';
    return '<div class="day-sheet__field"><h3 class="day-sheet__label">' + esc(field.name) + '</h3><div class="day-sheet__chips">' + chips + input + '</div></div>';
  }).join('');
}

const row = (action: string, label: string, hint: string, extra = '') => '<button type="button" class="day-sheet__row' + (extra ? ' ' + extra : '') + '" data-panel="' + action + '"><span>' + esc(label) + '</span><span class="day-sheet__row-hint"><span class="day-sheet__row-text">' + esc(hint) + '</span><i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></span></button>';

/** The content of the day; pure, so a test reads it without a sheet. */
export function daySheetHtml(draft: DayDraft) {
  const { userId, dateKey, entries, previous } = draft;
  const writable = canWrite(userId);
  const primary = primaryOf(draft);
  const extras = entries.filter((entry: ScheduleEntry) => entry.source === 'extra');
  const origin = dayOrigin(userId, entries);
  const person = members.find((p) => Number(p.id) === Number(userId)) ?? state.users.find((u) => Number(u.id) === Number(userId));
  const override = overrideOn(userId, dateKey);
  if (draft.lesson != null && !draft.failed && !draft.loading) {
    return '<div class="day-sheet" data-user-id="' + esc(String(userId)) + '" data-date="' + esc(dateKey) + '">'
      + lessonViewHtml({
        entry: openLesson(draft), lessons: lessonsOf(draft), subjects: draft.subjects, mode: draft.mode, form: draft.form,
        note: lessonNote(draft), noteDirty: lessonNoteDirty(draft), writable, dateKey, person: userName(userId),
      }) + '</div>';
  }
  const only = outlook(draft).shifted ? null : onlyEntry(draft);
  const times = only?.shift_type && hasClockTimes(only.shift_type)
    ? timesHtml({ own: only, entries: shownEntries(draft), types: state.types, rest: String(restExtras(entries)[0]?.shift_type?.id ?? ''), mode: draft.mode, form: draft.form }) : '';
  const chooser = (draft.choose?.length ?? 0) > 1
    ? '<div class="day-sheet__chips" role="group" aria-label="' + esc(t('schedule.owner')) + '">' + draft.choose!.map((id) => '<button type="button" class="filter-chip' + (id === userId ? ' filter-chip--active' : '') + '" data-panel="person" data-user="' + id + '" aria-pressed="' + (id === userId) + '">' + esc(userName(id)) + '</button>').join('') + '</div>' : '';
  const stepper = '<div class="day-sheet__date">'
    + '<button type="button" class="btn btn--icon btn--ghost" data-panel="day-prev" aria-label="' + esc(t('schedule.views.prevDay')) + '"><i data-lucide="chevron-left" class="sv-flip" aria-hidden="true"></i></button>'
    // A place of fixed width, the year under the date when it is another one: paging never moves the buttons.
    + '<span class="day-sheet__day" aria-live="polite">' + esc(dateText(dateKey, { weekday: true, today: dateKey }))
    + (dateKey.slice(0, 4) === todayKey().slice(0, 4) ? '' : ' <small>' + esc(dateKey.slice(0, 4)) + '</small>') + '</span>'
    + '<button type="button" class="btn btn--icon btn--ghost" data-panel="day-next" aria-label="' + esc(t('schedule.views.nextDay')) + '"><i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button></div>';
  // By start: after a split of one plan the other plan's dates would stand above its lessons.
  const startOf = (entry: ScheduleEntry) => entry.shift_type?.start_time ?? '';
  const cards = (primary.length ? [...primary].sort((a, b) => startOf(a).localeCompare(startOf(b))).map((entry: ScheduleEntry) => shiftCard(entry, dateKey)).join('') : '')
    + continuesInto(previous).map((entry) => shiftCard(entry, dateKey, { cont: true })).join('')
    + extras.map((entry: ScheduleEntry) => shiftCard(entry, dateKey, { extra: true })).join('');
  // An entry without a shift is a day off: it then no longer follows a rhythm entered later.
  const noteHint = primary.length ? '' : '<p class="form-hint">' + esc(t('schedule.views.noteMakesFree')) + '</p>';
  const note = !holdsNote(draft) ? ''
    : '<form class="day-sheet__field" data-form="note"><label class="day-sheet__label" for="day-sheet-note">' + esc(t('schedule.note')) + '</label>'
      + '<div class="day-sheet__inline" data-dialog-actions><input class="form-input" id="day-sheet-note" name="note" maxlength="5000" autocomplete="off" value="' + esc(noteOf(draft)) + '">'
      + '<button type="submit" class="btn btn--secondary" data-note-save' + (isDirty(draft) ? '' : ' hidden') + '>' + esc(t('schedule.save')) + '</button></div>' + noteHint + '</form>';
  const revert = override
    ? '<button type="button" class="btn btn--danger-outline day-sheet__revert" data-panel="revert"><i data-lucide="' + (hasRotation(userId) ? 'undo-2' : 'trash-2') + '" aria-hidden="true"></i>'
      + esc(hasRotation(userId) ? t('schedule.mine.backToRotation') : t('schedule.day.clearDay')) + '</button>'
    : '';
  const edit = writable
    ? '<h3 class="day-sheet__label" id="day-sheet-quick-label">' + esc(t('schedule.views.whatApplies')) + ' <span class="day-sheet__hint">' + esc(t('schedule.views.oneTap')) + '</span></h3>'
      + typeTiles(draft)
      + fieldChips(draft) + note + times
      + '<div class="day-sheet__rows">' + row('absence', t('schedule.views.severalDays'), t('schedule.views.severalDaysHint'))
      + row('extra', t('schedule.day.extraShift'), t('schedule.views.sameDay')) + '</div>'
      + revert
    : '';
  const body = draft.failed
    ? '<div class="day-sheet__empty" role="alert"><p>' + esc(t('common.errorOccurred')) + '</p><button type="button" class="btn btn--secondary" data-panel="retry">' + esc(t('common.retry')) + '</button></div>'
    : draft.loading
    ? '<p class="day-sheet__empty" role="status">' + esc(t('common.loading')) + '</p>'
    : (cards ? '<div class="day-sheet__cards">' + cards + '</div>' : '<p class="day-sheet__empty">' + esc(t('schedule.day.nothing')) + '</p>') + edit;
  return '<div class="day-sheet" data-user-id="' + esc(String(userId)) + '" data-date="' + esc(dateKey) + '">'
    + chooser
    + '<div class="day-sheet__head"><div class="day-sheet__who">' + (person ? personDiscHtml(person, { size: 32 }) : '') + '<div class="day-sheet__who-text"><span class="day-sheet__person">' + esc(userName(userId)) + '</span>'
    + '<span class="day-sheet__origin">' + esc(draft.loading ? '' : originText(origin, writable)) + '</span></div></div>'
    + stepper + '</div>'
    + body + '</div>';
}

/** The panel on the page: the desktop column is built anew by a refresh, the sheet's stays. */
const panelNow = (control: PanelControl): HTMLElement => (control.inSheet ? control.host : document.querySelector<HTMLElement>('.sv-rail__panel') ?? control.host);

const toastError = (error: unknown) => showToast(scheduleErrorMessage(error), 'danger');

async function refreshPage() {
  await requestReload();
  renderSchedulePage();
}

// The page behind is loaded after days were written; writes that follow quickly share one more load.
let refreshing: Promise<void> | null = null;
let staleAgain = false;
function refreshDays() {
  staleAgain = true;
  refreshing ??= (async () => {
    try {
      while (staleAgain) {
        staleAgain = false;
        await requestDaysReload();
      }
    } finally {
      refreshing = null;
      renderSchedulePage();
    }
  })();
  return refreshing;
}

/** What one bulk request takes, days and clear together (server: MAX_BULK_OVERRIDE_DAYS). */
const BULK_MAX = 366;

/** A row as the body that writes it again. Every key is named: one left out would keep what the day holds now. */
const restoredDay = (row: any) => ({
  date_key: row.date_key,
  shift_type_id: row.shift_type_id ?? null,
  note: row.note ?? null,
  field_values: attachedFieldValues(row.shift_type_id, row.field_values),
  // Values of fields taken off the shift type: kept by the server, brought back with the removed day.
  ...(row.detached_field_values ? { detached_field_values: row.detached_field_values } : {}),
  start_time: row.start_time ?? null,
  end_time: row.end_time ?? null,
  keep_lessons: Boolean(row.keep_lessons),
});

/** After a lost answer: whether the days read as the request would have left them. */
async function arrived(userId: number, days: ReturnType<typeof restoredDay>[], clear: string[]) {
  try {
    const now = await freshOverrides(userId, [...days.map((day) => day.date_key), ...clear].sort());
    const held = new Map(now.map((row: any) => [row.date_key, JSON.stringify(restoredDay(row))]));
    return days.every((day) => held.get(day.date_key) === JSON.stringify(day)) && clear.every((date) => !held.has(date));
  } catch { return false; }
}

/**
 * Stellt Ausnahmen EXAKT wieder her und leert die Tage in `clear`: EIN Sammel-Aufruf, also alles oder nichts, auch
 * wenn die Seite dabei geschlossen wird. Ueber 366 Tage sind es mehrere, gleichzeitig abgeschickt. Lehnt der Server
 * einen ab (400, etwa eine inzwischen geloeschte Schichtart), gehen seine Tage einzeln, damit die anderen
 * zurueckkommen; `refused` nennt die, die auch dann abgelehnt werden. `restored` zaehlt nur, was angekommen ist.
 */
export async function restoreOverrides(userId: number, rows: any[], clear: string[] = []) {
  const all = [...rows.map((row) => ({ day: restoredDay(row) })), ...clear.map((date) => ({ date }))];
  const chunks = Array.from({ length: Math.ceil(all.length / BULK_MAX) }, (_, index) => all.slice(index * BULK_MAX, (index + 1) * BULK_MAX));
  const failures: { error: unknown }[] = [];
  const refused: string[] = [];
  let restored = 0;
  type Day = ReturnType<typeof restoredDay>;
  const statusOf = (error: unknown) => (error as { status?: number }).status ?? 0;
  const send = async (days: Day[], emptied: string[]) => {
    try {
      await api.put('/schedule/overrides/bulk', { user_id: Number(userId), days, clear: emptied });
    } catch (error) {
      const status = statusOf(error);
      if ((status >= 400 && status < 500) || !(await arrived(userId, days, emptied))) throw error;
    }
    restored += days.length + emptied.length;
  };
  /** One part of the single writes; a refused one names its days and the rest goes on. */
  const single = async (days: Day[], emptied: string[]) => {
    try { await send(days, emptied); } catch (error) {
      failures.push({ error });
      if (statusOf(error) === 400) refused.push(...days.map((day) => day.date_key), ...emptied);
    }
  };
  await Promise.all(chunks.map(async (chunk) => {
    const days = chunk.flatMap((item) => ('day' in item ? [item.day] : []));
    const emptied = chunk.flatMap((item) => ('date' in item ? [item.date] : []));
    try { await send(days, emptied); } catch (error) {
      if (statusOf(error) !== 400) { failures.push({ error }); return; }
      if (emptied.length) await single([], emptied);
      for (const day of days) await single([day], []);
    }
  }));
  return { restored, total: all.length, failures, refused: refused.sort() };
}

/** A failure that another try can get past: no answer, the server's own, or too many requests. A refusal stays one. */
const retryable = ({ error }: { error: unknown }) => {
  const status = (error as { status?: number }).status ?? 0;
  return !(status >= 400 && status < 500) || status === 429;
};

/** The overrides of these days as one string each, "" for a day without. */
async function daysNow(userId: number, dates: string[]) {
  const rows = new Map((await freshOverrides(userId, dates)).map((row: any) => [row.date_key, JSON.stringify(restoredDay(row))]));
  return new Map(dates.map((date) => [date, rows.get(date) ?? '']));
}

/** "1 Jan – 5 Jan, 8 Jan" */
function daysText(dates: string[]) {
  const runs: string[][] = [];
  for (const date of dates) {
    const run = runs.at(-1);
    if (run && addLocalDays(run[run.length - 1], 1) === date) run.push(date);
    else runs.push([date]);
  }
  return runs.map((run) => [...new Set([run[0], run[run.length - 1]])].map((date) => dateText(date)).join(' \u2013 ')).join(', ');
}

/**
 * Keeps a failed undo of one person in the message that stays. `after` is what the days held right after the write:
 * a day written since then stays as it is.
 */
function keepDays({ userId, previous, clear = [] }: Before, after: Promise<Map<string, string> | null>) {
  const rows = new Map(previous.map((row) => [row.date_key, row]));
  const dates = [...rows.keys(), ...clear].sort();
  return keepOffer({ userId, dates, rest: async () => {
    const [now, left] = [await daysNow(userId, dates), await after];
    const wanted = (date: string) => (rows.has(date) ? JSON.stringify(restoredDay(rows.get(date))) : '');
    const open = dates.filter((date) => now.get(date) !== wanted(date) && (!left || now.get(date) === left.get(date)));
    const again = await restoreOverrides(userId, open.filter((date) => rows.has(date)).map((date) => rows.get(date)), open.filter((date) => !rows.has(date)));
    const still = again.failures.find(retryable);
    if (still) throw still.error;
    // Not waited for: the days are written, and the message must not stand until a slow page has loaded.
    void requestReload().then(renderSchedulePage).catch(() => {});
    if (again.refused.length) showToast([t('schedule.day.notRestoredDays', { days: `${userName(userId)}: ${daysText(again.refused)}` }), scheduleErrorMessage(again.failures[0].error)].join(' '), 'danger', 12000);
  } });
}

// Das Neuladen nach einem Schreibvorgang ist ein eigener Schritt: scheitert es, steht "Rueckgaengig"
// trotzdem da (der Schreibvorgang gilt). Die App zeigt EINE Rueckmeldung zugleich: ein Fehler-Toast
// wuerde den Undo-Toast ersetzen, darum traegt der stehende Toast den Fehlersatz in seinem Text.
async function reloadAfterWrite(refresh: Refresh, offer: any = null) {
  try { await refresh!(); } catch (error) {
    if (offer?.shown) offer.update(offer.message + ' ' + scheduleErrorMessage(error));
    else toastError(error);
  }
}

// EIN Toast: ein Fehler beim Zurueckschreiben, ein Fehler beim Neuladen und die Zahl der wiederhergestellten Tage stehen in einem
// Satz (ein zweiter Toast ersetzte den ersten).
type Restored = Awaited<ReturnType<typeof restoreOverrides>> & { userId: number };
function undoReport({ failure, reloadError, done = [] }: { failure: unknown; reloadError: unknown; done?: Restored[] }) {
  const parts: string[] = [];
  const short = done.filter((one) => one.failures.length);
  if (short.length) parts.push(t('schedule.day.restoredPartial', { restored: done.reduce((sum, one) => sum + one.restored, 0), total: done.reduce((sum, one) => sum + one.total, 0) }));
  const named = short.filter((one) => one.refused.length);
  if (named.length) parts.push(t('schedule.day.notRestoredDays', { days: named.map((one) => (done.length > 1 ? `${userName(one.userId)}: ` : '') + daysText(one.refused)).join('; ') }));
  const whole = done.length > 1 ? short.filter((one) => !one.refused.length) : [];
  if (whole.length) parts.push(t('schedule.day.notRestoredFor', { names: whole.map((one) => userName(one.userId)).join(', ') }));
  if (failure) parts.push(scheduleErrorMessage(failure));
  if (reloadError) parts.push(t('common.savedReloadFailed'));
  if (parts.length) showToast(parts.join(' '), 'danger', named.length ? 12000 : undefined);
}

/** What one person's days held before a write: overrides to restore, days to clear. */
type Before = { userId: number; previous: any[]; clear?: string[] };

function undoOffer({ message, refresh, ...first }: { message: string; refresh: Refresh } & Before) {
  return offerDaysUndo(message, [first], refresh);
}

/** One undo toast for days written for one or several persons. */
export function offerDaysUndo(message: string, parts: Before[], refresh: Refresh) {
  // What the days hold now, right after the write: a later try must tell it from something written since.
  const after = parts.map(({ userId, previous, clear = [] }) => daysNow(userId, [...previous.map((row) => row.date_key), ...clear].sort()).catch(() => null));
  const offer = offerUndo({
    message,
    undo: async () => {
      // All persons at once: closing the page then finds every request sent.
      const all = await Promise.all(parts.map(async ({ userId, previous, clear = [] }) => ({ userId, ...(await restoreOverrides(userId, previous, clear)) })));
      // What did not arrive stays offered in its own message, and is not reported a second time.
      const kept = all.map((one, index) => one.failures.some(retryable) && keepDays(parts[index], after[index]));
      const done = all.filter((_, index) => !kept[index]);
      let reloadError: unknown = null;
      try { await refresh!(); } catch (error) { if (all.some((one) => one.restored)) reloadError = error; }
      undoReport({ failure: done.flatMap((one) => one.failures)[0]?.error, reloadError, done });
    },
    onError: async (error) => {
      let reloadError: unknown = null;
      try { await refresh!(); } catch (inner) { reloadError = inner; }
      undoReport({ failure: error, reloadError });
    },
  });
  return { ...offer, message };
}

/** The panel on screen, so an answer that arrives later finds what to draw. */
let mounted: { draft: DayDraft; control: PanelControl } | null = null;
/** Text that could not be saved while another day was shown: it is there again when the day is opened. */
const unsaved = new Map<string, Typed>();

const shows = (userId: number, dateKey: string) => (mounted && mounted.draft.userId === userId && mounted.draft.dateKey === dateKey ? mounted.draft : null);

function redraw() {
  if (!mounted) return;
  const { control } = mounted;
  if (!control.inSheet) control.refresh();
  else if (control.host.isConnected) control.refresh();
}

const typeName = (typeId: number | null) => {
  const type = typeId == null ? null : state.types.find((item) => Number(item.id) === Number(typeId));
  return type ? shiftTypeLabel(type) : t('schedule.freeDay');
};

const fieldName = (id: string): string => state.customFields?.find((field: any) => String(field.id) === id)?.name
  ?? state.types.flatMap((type) => type.fields ?? []).find((field: ShiftTypeField) => String(field.id) === id)?.name ?? '';

/** "Ward 3B, Bed 2" */
const valuesText = (values: { id: string; value: string }[]) => values.map(({ id, value }) => [fieldName(id), value].filter(Boolean).join(' ')).join(', ');

function lessonText(name: string, patch: LessonPatch, date: string) {
  if (patch.do === 'cancel') return t('schedule.lesson.msgCancelled', { name, date });
  if (patch.do === 'hold') return t('schedule.lesson.msgHeld', { name, date });
  if (patch.do === 'substitute') return t('schedule.lesson.msgSubstitute', { name: patch.name, date });
  if (patch.do === 'room') return t('schedule.lesson.msgRoom', { name, date });
  if (patch.do === 'time') return t('schedule.lesson.msgTime', { name, date });
  if (patch.do === 'note') return t(patch.text ? 'schedule.views.noteSaved' : 'schedule.views.noteRemoved', { date });
  return t('schedule.lesson.msgRemoved', { name, date });
}

/** What was written, in one sentence that names it. */
function writtenText(userId: number, dateKey: string, result: DayResult, intents: DayIntent[]) {
  const date = dateText(dateKey);
  const last = [...intents].reverse().find((intent) => intent.kind === 'lesson' || intent.kind === 'cancel-lessons');
  if (last?.kind === 'cancel-lessons') return t('schedule.lesson.msgCancelledMany', { count: result.lessons.length, date });
  if (last) return lessonText(last.name, last.patch, date);
  if (intents[0]?.kind === 'times') return t('schedule.lesson.msgTimes', { date });
  if (intents[0]?.kind === 'revert') return t(hasRotation(userId) ? 'schedule.mine.reverted' : 'schedule.day.cleared');
  const { shift, note, fields } = result.changed;
  const main = result.body!.main!;
  if (shift) return t('schedule.day.changed', { date, type: typeName(main.shift_type_id) });
  if (note && !fields.length) return t(main.note ? 'schedule.views.noteSaved' : 'schedule.views.noteRemoved', { date });
  if (fields.length === 1 && !note) {
    return fields[0].value ? t('schedule.views.fieldSaved', { values: valuesText(fields), date }) : t('schedule.views.fieldRemoved', { field: fieldName(fields[0].id), date });
  }
  return t('schedule.views.daySaved', { date });
}

/** What did not reach the server, by name. */
function lostText(intents: DayIntent[]) {
  return intents.map((intent) => {
    if (intent.kind === 'shift') return typeName(intent.typeId);
    if (intent.kind === 'note') return t('schedule.note');
    if (intent.kind === 'field') return valuesText([{ id: intent.fieldId, value: intent.value }]);
    if (intent.kind === 'lesson') return intent.patch.do === 'note' ? t('schedule.lesson.note') : intent.name;
    if (intent.kind === 'cancel-lessons') return t('schedule.lesson.cancel');
    if (intent.kind === 'times') return t('schedule.lesson.otherTime');
    return intent.kind === 'revert' ? t('schedule.day.clearDay') : t('common.undo');
  }).join(', ');
}

/** What was typed or filled in, by where it stood. */
interface Typed { note: string | null; fields: Record<string, string>; lesson: number | null; held: Map<number | null, Held> }

/** The form a failed write came from, filled as it was. */
function formBehind(intent: DayIntent): (Held & { lesson: number | null }) | null {
  if (intent.kind === 'times') return intent.start ? { lesson: null, mode: 'times', formType: intent.typeId, form: { start: intent.start, end: intent.end!, rest: String(intent.rest ?? ''), endByHand: '1' } } : null;
  if (intent.kind !== 'lesson') return null;
  const { patch, itemId: lesson } = intent;
  if (patch.do === 'note') return { lesson, mode: null, form: { note: patch.text } };
  if (patch.do === 'substitute') return { lesson, mode: 'substitute', form: { subject: patch.name, room: patch.room, teacher: patch.teacher } };
  if (patch.do === 'room') return { lesson, mode: 'room', form: { room: patch.room } };
  if (patch.do === 'time') return { lesson, mode: 'time', form: { start: patch.start, end: patch.end, endByHand: '1' } };
  return null;
}

/** Adds a returned form to those kept, per lesson; of two failures the later one holds what was typed last. */
function hold(held: Map<number | null, Held>, lesson: number | null, back: Held) {
  const earlier = held.get(lesson);
  held.set(lesson, { mode: back.mode ?? earlier?.mode ?? null, formType: back.formType !== undefined ? back.formType : earlier?.formType, form: { ...earlier?.form, ...back.form } });
}

/** Puts what is kept for the view that is shown into its form. What was typed since is newer. */
function reopen(draft: DayDraft) {
  const back = draft.held.get(draft.lesson);
  if (!back || draft.loading) return;
  draft.held.delete(draft.lesson);
  // A returned times form was filled in for the shift of then.
  if (draft.mode == null && back.mode === 'times') draft.formType = back.formType;
  draft.mode ??= back.mode;
  draft.form = { ...back.form, ...draft.form };
}

const unsavedKey = (userId: number, dateKey: string) => `${userId}:${dateKey}`;

function unsavedFor(key: string, lesson: number | null = null) {
  const kept = unsaved.get(key) ?? { note: null, fields: {}, lesson, held: new Map<number | null, Held>() };
  unsaved.set(key, kept);
  return kept;
}

/** The day is left (closed, or another one is shown): what is kept for its lessons stays with the day. */
function park(draft: DayDraft) {
  if (!draft.held.size) return;
  const { held } = unsavedFor(unsavedKey(draft.userId, draft.dateKey));
  for (const [lesson, back] of draft.held) hold(held, lesson, back);
  draft.held = new Map();
}

/** Typed text of a failed write goes back to where it was typed. */
function giveBack(userId: number, dateKey: string, intents: DayIntent[], origin?: DayDraft) {
  const note = intents.find((intent): intent is Extract<DayIntent, { kind: 'note' }> => intent.kind === 'note');
  const fields = intents.filter((intent): intent is Extract<DayIntent, { kind: 'field' }> => intent.kind === 'field' && Boolean(intent.typed));
  const forms = intents.map(formBehind).filter((form) => form !== null);
  if (!note && !fields.length && !forms.length) return;
  const restore = (target: { note: string | null; fields: Record<string, string>; held: Map<number | null, Held> }) => {
    // What was typed since is newer.
    if (note) target.note ??= note.text;
    for (const field of fields) target.fields[field.fieldId] ??= field.value;
    for (const back of forms) hold(target.held, back.lesson, back);
  };
  const open = shows(userId, dateKey);
  if (open) {
    restore(open);
    reopen(open);
    if (fields.length) open.typing ??= fields[0].fieldId;
    return;
  }
  restore(unsavedFor(unsavedKey(userId, dateKey), forms[0]?.lesson ?? null));
  // No day sheet and no other dialog: the day comes back with the text in it.
  if (!mounted && origin && !document.querySelector('.modal-panel')) {
    const again = newDayDraft(userId, dateKey, origin.entries, origin.previous, origin.choose);
    again.subjects = origin.subjects;
    takeUnsaved(again);
    showPanel(dayPanel(again));
  }
}

function takeUnsaved(draft: DayDraft) {
  const key = unsavedKey(draft.userId, draft.dateKey);
  const kept = unsaved.get(key);
  if (kept) {
    unsaved.delete(key);
    draft.note ??= kept.note;
    draft.fields = { ...kept.fields, ...draft.fields };
    draft.typing ??= Object.keys(kept.fields)[0] ?? null;
    draft.lesson ??= kept.lesson;
    for (const [lesson, back] of kept.held) hold(draft.held, lesson, back);
  }
  reopen(draft);
}

/** The undo toast of a write, or what was left out of one that wrote nothing. */
function announce(userId: number, dateKey: string, intents: DayIntent[], result: DayResult, refresh: Refresh) {
  const gone = result.dropped.filter((value) => !value.tapped);
  const missed = result.dropped.filter((value) => value.tapped);
  const extra = [
    gone.length ? t('schedule.views.valuesDropped', { values: valuesText(gone) }) : '',
    missed.length ? t('schedule.views.notSaved', { what: valuesText(missed) }) : '',
    result.replaced.length ? t('schedule.lesson.replaced', { what: result.replaced.map((entry) => `${entry.shift_type!.name} ${timeText(entry)}`).join(', ') }) : '',
  ].filter(Boolean).join(' ');
  const { previous } = result;
  if (!previous) {
    if (extra) showToast(extra, 'warning');
    return null;
  }
  const message = [writtenText(userId, dateKey, result, intents), extra].filter(Boolean).join(' ');
  const offer = offerUndo({ message, undo: async () => { await sendDay(userId, dateKey, [{ kind: 'restore', undo: previous }], { refresh }); } });
  return { ...offer, message };
}

/** After an own change of the day's shift (or one that failed), the open times form belongs to what the day has now. */
function followShift(draft: DayDraft, intents: DayIntent[]) {
  const own = intents.some((intent) => intent.kind === 'shift' || intent.kind === 'revert' || (intent.kind === 'restore' && intent.undo.body?.main !== undefined));
  if (own && draft.mode === 'times') draft.formType = outlook(draft).typeId;
}

/**
 * Queues one change of a day, marks it at once, and says what came of it: the undo of a write, or that it was not
 * saved (the mark goes back, typed text returns). Resolves false when it failed.
 */
export function sendDay(userId: number, dateKey: string, intents: DayIntent[], { origin, refresh = refreshDays }: { origin?: DayDraft; refresh?: Refresh } = {}): Promise<boolean> {
  if (!intents.length) return Promise.resolve(true);
  // A day and its lessons are written by different calls, so each gets a queue entry and a message of its own.
  const lessons = intents.filter(isLessonIntent);
  if (lessons.length && lessons.length < intents.length) {
    const both = [intents.filter((intent) => !isLessonIntent(intent)), lessons].map((part) => sendDay(userId, dateKey, part, { origin, refresh }));
    return Promise.all(both).then((saved) => saved.every(Boolean));
  }
  const job = enqueueDay(userId, dateKey, intents);
  redraw();
  return job.then(async (result) => {
    const open = shows(userId, dateKey);
    // An undo answers nothing to read the day from when it removed everything; then the list is empty, rightly.
    if (open && !open.loading) open.entries = result.entries.filter((entry) => entry.date_key === dateKey);
    if (open) followShift(open, intents);
    redraw();
    const offer = intents[0].kind === 'restore' ? null : announce(userId, dateKey, intents, result, refresh);
    // The write stands whatever the reload does.
    if (result.previous) await reloadAfterWrite(refresh, offer);
    return true;
  }, async (error) => {
    // Old times are not offered for the new shift: the day is read again instead.
    if (error?.message === 'times_shift_changed') {
      showToast(t('schedule.lesson.shiftChanged'), 'warning');
      const open = shows(userId, dateKey);
      if (open) await loadDraft(open).catch(toastError);
      redraw();
      await reloadAfterWrite(refresh);
      return false;
    }
    giveBack(userId, dateKey, intents, origin);
    const still = shows(userId, dateKey);
    if (still) followShift(still, intents);
    redraw();
    showToast(t('schedule.views.notSaved', { what: lostText(intents) }) + ' ' + scheduleErrorMessage(error), 'danger');
    return false;
  });
}

/**
 * Several days get the same shift type (null = free) in one bulk request, so all of them or none. Notes stay, field
 * values of a day whose shift type changes go (the caller asks first); undo restores every day exactly.
 */
export async function changeRange({ userId, dates, typeId, note = '', message, refresh = refreshPage }: { userId: number; dates: string[]; typeId: number | null; note?: string; message: string; refresh?: Refresh }) {
  await Promise.all(dates.map((dateKey) => daySettled(userId, dateKey)));
  const previous = await freshOverrides(userId, dates);
  const had = new Set(previous.map((row) => row.date_key));
  // The bulk call keeps each day's note but takes none; one note for the range goes through the fill route, which
  // also sets no field values (the caller has asked).
  if (note) await api.post('/schedule/overrides/fill', { user_id: Number(userId), from: dates[0], to: dates[dates.length - 1], shift_type_id: typeId, note, field_values: {} });
  else await writeOverrides({ userId, days: dates.map((date_key) => ({ date_key, shift_type_id: typeId })) });
  const offer = undoOffer({ message, previous, clear: dates.filter((dateKey) => !had.has(dateKey)), userId, refresh });
  await reloadAfterWrite(refresh, offer);
}

/**
 * Ausnahmen loeschen (Tag oder Woche): "Rueckgaengig" schreibt jede Ausnahme samt Notiz und
 * Feldwerten zurueck, ein Tag braucht daher keine Rueckfrage. `confirm` (die Woche) fragt vorher,
 * `detail` nennt, wie viele Tage es trifft.
 */
export async function revertDays({ userId, rows, confirm = false, detail = '', refresh = refreshPage, ask = confirmModal }: { userId: number; rows: any[]; confirm?: boolean; detail?: string; refresh?: Refresh; ask?: typeof confirmModal }) {
  if (!rows.length) return false;
  const rotation = hasRotation(userId);
  if (confirm) {
    const ok = await ask(t('schedule.mine.revertTitle'), { danger: true, confirmLabel: t('schedule.mine.backToRotation'), detail });
    if (!ok) return false;
  }
  const dates: string[] = rows.map((row: any) => row.date_key);
  const current = await freshOverrides(userId, dates);
  await writeOverrides({ userId, clear: dates });
  const offer = undoOffer({ message: t(rotation ? 'schedule.mine.reverted' : 'schedule.day.cleared'), previous: current, userId, refresh });
  await reloadAfterWrite(refresh, offer);
  return true;
}

/**
 * The entries of the shown day and of the day before (a night or a 24 h shift reaches into it). Takes the answer
 * only if no later load started; false then.
 */
async function loadDraft(draft: DayDraft) {
  const request = (draft.request ?? 0) + 1;
  draft.request = request;
  const yesterday = addLocalDays(draft.dateKey, -1);
  // After what is queued for these two days, so the answer holds it.
  await Promise.all([daySettled(draft.userId, yesterday), daySettled(draft.userId, draft.dateKey)]);
  const result = await api.get('/schedule/entries?from=' + yesterday + '&to=' + draft.dateKey + '&user_id=' + Number(draft.userId));
  if (draft.request !== request) return false;
  const all = result.data?.entries ?? [];
  Object.assign(draft, {
    entries: all.filter((entry: ScheduleEntry) => entry.date_key === draft.dateKey),
    previous: all.filter((entry: ScheduleEntry) => entry.date_key === yesterday),
    note: null, fields: {}, typing: null, loading: false, failed: false,
  });
  takeUnsaved(draft);
  return true;
}

/**
 * Leaving a day with something typed but not queued (another day, another editor, the sheet closed): the text is
 * saved, only the text. Resolves false if that failed.
 */
export function flushDraft(draft: DayDraft) {
  if (draft.loading || !canWrite(draft.userId) || !isDirty(draft)) return Promise.resolve(true);
  const left = { ...draft };
  return sendDay(draft.userId, draft.dateKey, takeText(draft), { origin: left });
}

/** Another day or person: shown at once, so quick taps count each; only the latest answer is taken. */
async function moveTo(draft: DayDraft, patch: Partial<DayDraft>, control: PanelControl) {
  // The field belongs to the day that is left.
  typingIn(control.host)?.blur();
  void flushDraft(draft);
  park(draft);
  Object.assign(draft, patch, { entries: [], previous: [], note: null, fields: {}, typing: null, lesson: null, mode: null, form: {}, formType: undefined, subjects: [], loading: true, failed: false });
  control.refresh();
  try { if (!(await loadDraft(draft))) return; } catch (error) {
    draft.failed = true;
    control.refresh();
    toastError(error);
    return;
  }
  control.refresh();
}

/** Text first, then another editor; not at all if the text could not be saved (it is still on screen then). */
async function leave(draft: DayDraft) {
  const saved = await flushDraft(draft);
  await daySettled(draft.userId, draft.dateKey);
  return saved;
}

async function setShift(draft: DayDraft, control: PanelControl, typeId: number | null) {
  const { userId, dateKey } = draft;
  // A day with several entries: a replacement removes them all, so a tap asks once and names the number. Lessons
  // go even when it is a single one: the override stands for the whole day.
  const replaced = outlook(draft).shifted ? 0 : primaryOf(draft).filter((entry) => entry.shift_type).length;
  if (replaced >= 2 || (!outlook(draft).shifted && lessonsOf(draft).length)) {
    const title = lessonsOf(draft).length
      ? t('schedule.lesson.replaceLessons', { type: typeName(typeId) })
      : t('schedule.day.replaceAll', { count: replaced, type: typeName(typeId) });
    const sure = await control.confirm(title, { confirmLabel: t('schedule.day.replaceConfirm') });
    if (!sure) return;
  }
  // The shift first: typed values belong to the new one.
  const intents: DayIntent[] = [{ kind: 'shift', typeId }, ...takeText(draft, typeId)];
  draft.typing = null;
  await sendDay(userId, dateKey, intents, { origin: { ...draft } });
}

/** The panel's content as it is now: the column is a new element after the page was drawn again. */
const hostNow = (control: PanelControl) => (control.inSheet ? control.host : document.querySelector<HTMLElement>('.sv-rail__panel') ?? control.host);

/** A tap replaced the button that had the focus: it goes to what stands there now. */
function keepFocus(control: PanelControl) {
  const host = hostNow(control);
  // A button: the page draws again after the answer and finds it by its data, a heading it would not.
  if (!host.contains(document.activeElement)) (host.querySelector<HTMLElement>('.day-lesson__action') ?? host.querySelector<HTMLElement>('.day-lesson__card h3'))?.focus();
}

const typedKey = (draft: DayDraft, mode: LessonMode) => `${draft.userId}:${draft.dateKey}:${draft.lesson}:${mode}`;

/** A lesson form that is left keeps what was typed, as long as the sheet is open. */
function stash(draft: DayDraft) {
  if (draft.lesson == null || !draft.mode) return;
  const { note: _note, ...typed } = draft.form;
  if (Object.keys(typed).length) draft.typed.set(typedKey(draft, draft.mode), typed);
}

function unstash(draft: DayDraft, mode: LessonMode) {
  const key = typedKey(draft, mode);
  const typed = draft.typed.get(key);
  draft.typed.delete(key);
  return typed;
}

/** Opens a lesson of the day, or (null) the day again. */
function showLesson(draft: DayDraft, itemId: number | null, control: PanelControl) {
  typingIn(control.host)?.blur();
  stash(draft);
  void flushDraft(draft);
  const left = draft.lesson;
  Object.assign(draft, { lesson: itemId, mode: null, form: {} });
  reopen(draft);
  control.refresh();
  // Back on the day, the lesson that was open has the focus again.
  hostNow(control).querySelector<HTMLElement>(itemId == null ? `[data-panel="lesson"][data-item="${left}"]` : '.day-lesson__card h3')?.focus();
}

async function loadSubjects(draft: DayDraft) {
  const { userId } = draft;
  const result = await api.get('/schedule/subjects?user_id=' + Number(userId));
  return draft.userId === userId ? ((result.data ?? []) as Subject[]) : [];
}

function showForm(draft: DayDraft, mode: LessonMode, control: PanelControl) {
  stash(draft);
  draft.mode = draft.mode === mode ? null : mode;
  if (mode === 'times') draft.formType = outlook(draft).typeId;
  draft.form = { ...(draft.form.note === undefined ? {} : { note: draft.form.note }), ...unstash(draft, draft.mode) };
  control.refresh();
  if (draft.mode === 'room') hostNow(control).querySelector<HTMLInputElement>('[data-form="room"] input')?.focus();
  else hostNow(control).querySelector<HTMLElement>('.day-lesson__form')?.scrollIntoView?.({ block: 'nearest' });
  // Without the list the subject is still typed by hand.
  if (draft.mode === 'substitute') {
    void loadSubjects(draft).then((subjects) => {
      draft.subjects = subjects;
      redraw();
      // The chips pushed the form down.
      hostNow(control).querySelector<HTMLElement>('.day-lesson__submit')?.scrollIntoView?.({ block: 'nearest' });
    }, toastError);
  }
}

/** One tap or a saved form on the open lesson; a typed note goes first. */
async function changeLesson(draft: DayDraft, patch: LessonPatch, control?: PanelControl) {
  const intent = lessonIntent(draft, patch);
  const text = takeText(draft);
  draft.mode = null;
  draft.form = {};
  // Saved one form while another was filled in: that one is shown again, as typed and not saved.
  const waiting = patch.do === 'substitute' || patch.do === 'room' || patch.do === 'time'
    ? (['substitute', 'room', 'time'] as const).find((mode) => draft.typed.has(typedKey(draft, mode))) : undefined;
  if (waiting) {
    draft.mode = waiting;
    draft.form = unstash(draft, waiting)!;
  }
  const sent = sendDay(draft.userId, draft.dateKey, [...text, intent], { origin: { ...draft } });
  if (control) keepFocus(control);
  await sent;
}

async function cancelLessons(draft: DayDraft, which: { from?: string; plan?: number; ids?: number[] }) {
  const text = takeText(draft);
  await sendDay(draft.userId, draft.dateKey, [...text, { kind: 'cancel-lessons', ...which }], { origin: { ...draft } });
}

async function changeTimes(draft: DayDraft, start: string | null, end: string | null, rest: number | null) {
  const typeId = draft.formType !== undefined ? draft.formType : outlook(draft).typeId;
  void flushDraft(draft);
  draft.mode = null;
  draft.form = {};
  await sendDay(draft.userId, draft.dateKey, [{ kind: 'times', start, end, rest, typeId }], { origin: { ...draft } });
}

async function onLessonClick(draft: DayDraft, button: HTMLElement, control: PanelControl) {
  const action = button.dataset.panel!;
  if (action === 'lesson') showLesson(draft, Number(button.dataset.item), control);
  else if (action === 'lesson-back') showLesson(draft, null, control);
  else if (action === 'mode-substitute') showForm(draft, 'substitute', control);
  else if (action === 'mode-room') showForm(draft, 'room', control);
  else if (action === 'mode-time') showForm(draft, 'time', control);
  else if (action === 'mode-times') showForm(draft, 'times', control);
  else if (action === 'subject') {
    draft.form.subject = button.dataset.name!;
    delete draft.form.room;
    control.refresh();
  } else if (action === 'lesson-cancel') await changeLesson(draft, { do: 'cancel' }, control);
  else if (action === 'lesson-hold') await changeLesson(draft, { do: 'hold' }, control);
  else if (action === 'lesson-clear') await changeLesson(draft, { do: 'clear' }, control);
  else if (action === 'lesson-cancel-from') await cancelLessons(draft, { from: openLesson(draft)?.shift_type?.start_time ?? '', plan: openLesson(draft)?.plan_id });
  else if (action === 'cancel-off') await cancelLessons(draft, { ids: lessonsInTimeOff(onlyEntry(draft), shownEntries(draft)).map((entry) => entry.plan_item_id!) });
  else if (action === 'times-normal') await changeTimes(draft, null, null, null);
  else return false;
  return true;
}

async function onClick(draft: DayDraft, button: HTMLElement, control: PanelControl) {
  const action = button.dataset.panel;
  if (action === 'person') return moveTo(draft, { userId: Number(button.dataset.user) }, control);
  if (action === 'day-prev' || action === 'day-next') return moveTo(draft, { dateKey: addLocalDays(draft.dateKey, action === 'day-prev' ? -1 : 1) }, control);
  if (action === 'retry') return moveTo(draft, {}, control);
  // Reading a lesson is open to everybody.
  if (action === 'lesson' && !draft.loading) return showLesson(draft, Number(button.dataset.item), control);
  if (action === 'lesson-back') return showLesson(draft, null, control);
  // The buttons are missing in the read-only day; this is the second line.
  if (!canWrite(draft.userId) || draft.loading) return;
  if (await onLessonClick(draft, button, control)) return;
  if (action === 'change') {
    if (button.getAttribute('aria-pressed') === 'true' && !isDirty(draft)) return;
    const raw = button.dataset.typeId;
    await setShift(draft, control, raw === '' || raw === undefined ? null : Number(raw));
  } else if (action === 'field') {
    const id = button.dataset.field!;
    const value = button.dataset.value ?? '';
    // A tap on the chosen chip empties the field.
    const next = fieldValuesOf(draft)[id] === value ? '' : value;
    delete draft.fields[id];
    if (draft.typing === id) draft.typing = null;
    const { typeId } = outlook(draft);
    await sendDay(draft.userId, draft.dateKey, [{ kind: 'field', fieldId: id, value: next, typeId }, ...takeText(draft, typeId)], { origin: { ...draft } });
  } else if (action === 'field-other') {
    draft.typing = button.dataset.field!;
    control.refresh();
    panelNow(control).querySelector<HTMLElement>('[data-form="field"] input')?.focus();
  } else if (action === 'all-types') {
    const tiles = () => [...panelNow(control).querySelectorAll<HTMLElement>('.day-sheet__type')];
    const had = new Set(tiles().map((tile) => tile.dataset.typeId));
    draft.allTypes = true;
    control.refresh();
    // The row is gone: the focus goes to the first tile it brought.
    tiles().find((tile) => !had.has(tile.dataset.typeId))?.focus();
  } else if (action === 'revert') {
    // Going back removes the day's entry and its note: what was typed is queued first, so undo brings it back.
    void flushDraft(draft);
    await sendDay(draft.userId, draft.dateKey, [{ kind: 'revert' }]);
  } else if (action === 'absence') {
    if (await leave(draft)) openDialog('absence', { userId: draft.userId, from: draft.dateKey });
  } else if (action === 'extra') {
    if (await leave(draft)) openDialog('create', 'entry', { mode: 'add', userId: draft.userId, dateKey: draft.dateKey });
  } else if (action === 'extra-edit') {
    if (!(await leave(draft))) return;
    const group = extraGroupOf(button.dataset.extraId);
    // The sheet comes back when the form closes: one stays on the day.
    if (group) openDialog('extra-edit', group, { onClose: () => { if (control.inSheet) void openDaySheet({ userId: draft.userId, dateKey: draft.dateKey }); else void loadDraft(draft).then(renderSchedulePage); } });
  } else if (action === 'extra-delete') {
    if (!(await leave(draft))) return;
    if (await deleteExtraGroup(extraGroupOf(button.dataset.extraId), control)) { /* the page is drawn again there */ }
    if (!control.inSheet) { await loadDraft(draft); renderSchedulePage(); }
  }
}

async function onSubmit(draft: DayDraft, event: UiEvent, control: PanelControl) {
  const form = event.target as HTMLFormElement;
  if (!canWrite(draft.userId) || draft.loading) return;
  const kind = form.dataset.form;
  if (kind === 'substitute' || kind === 'room' || kind === 'time') {
    const entry = openLesson(draft);
    const patch = entry && patchOf(kind, entry, draft.subjects, draft.form);
    if (!patch) return;
    // The end is asked for, not saved as almost a day long: the text beside the fields says why.
    if (patch.do === 'time' && asksForEnd(entry) && endsNextDay(patch.start, patch.end)) {
      (form.elements.namedItem('end') as HTMLInputElement).focus();
      return;
    }
    (document.activeElement as HTMLElement | null)?.blur?.();
    return changeLesson(draft, patch, control);
  }
  if (kind === 'times') {
    const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | RadioNodeList).value;
    const start = value('start');
    const end = value('end');
    if (!start || !end) return;
    const own = onlyEntry(draft);
    const type = own?.type_times ?? own?.shift_type;
    // The type's own times are no times of the day's own.
    const usual = type?.start_time === start && type?.end_time === end;
    (document.activeElement as HTMLElement | null)?.blur?.();
    return changeTimes(draft, usual ? null : start, usual ? null : end, usual || !value('rest') ? null : Number(value('rest')));
  }
  if (form.dataset.form === 'field') {
    draft.fields[form.dataset.field!] = (form.elements.namedItem('value') as HTMLInputElement).value.trim();
    draft.typing = null;
    // The input goes: the redraw need not keep it.
    (document.activeElement as HTMLElement | null)?.blur?.();
  }
  if (!isDirty(draft)) { redraw(); return; }
  await sendDay(draft.userId, draft.dateKey, takeText(draft), { origin: { ...draft } });
}

/** A new start moves the end along (unless it was set by hand), and says when the end is on the next day. */
function followTimes(draft: DayDraft, kind: 'time' | 'times', field: HTMLInputElement, control: PanelControl) {
  if (field.name !== 'start' && field.name !== 'end') return;
  const entry = kind === 'time' ? openLesson(draft) : onlyEntry(draft);
  const end = control.host.querySelector<HTMLInputElement>(`[data-form="${kind}"] [name="end"]`);
  if (!entry || !end) return;
  if (field.name === 'end') draft.form.endByHand = '1';
  else if (field.value && !draft.form.endByHand) {
    const usual = formDefaults('time', entry, [], {});
    if (usual.start && usual.end) draft.form.end = end.value = movedEnd(usual.start, usual.end, field.value);
  }
  const start = control.host.querySelector<HTMLInputElement>(`[data-form="${kind}"] [name="start"]`)?.value;
  const note = control.host.querySelector<HTMLElement>(`[data-form="${kind}"] .day-lesson__overnight`);
  if (note) note.hidden = !endsNextDay(start, end.value);
}

function onChange(draft: DayDraft, event: UiEvent, control: PanelControl) {
  const kind = event.target?.closest?.('[data-form]')?.dataset.form;
  if (kind === 'lesson-note' || kind === 'substitute' || kind === 'room' || kind === 'time' || kind === 'times') {
    draft.form[event.target.name] = event.target.value;
    if (kind === 'time' || kind === 'times') followTimes(draft, kind, event.target, control);
    if (kind === 'lesson-note') {
      const save = control.host.querySelector<HTMLElement>('[data-note-save]');
      if (save) save.hidden = !lessonNoteDirty(draft);
    } else if (event.target.name === 'subject' && draft.form.room === undefined) {
      // The room follows the subject that is being typed.
      const entry = openLesson(draft);
      const room = control.host.querySelector<HTMLInputElement>('[data-form="substitute"] [name="room"]');
      if (entry && room) room.value = formDefaults('substitute', entry, draft.subjects, draft.form).room;
    }
    return;
  }
  // A value typed under "other" counts from the first letter, not only once its button is pressed.
  const field = event.target?.name === 'value' ? event.target.closest?.('[data-field]')?.dataset.field : null;
  if (field) { draft.fields[field] = event.target.value.trim(); return; }
  if (event.target?.name !== 'note') return;
  draft.note = event.target.value;
  const button = control.host.querySelector<HTMLElement>('[data-note-save]');
  if (button) button.hidden = !isDirty(draft);
}

let dropGuard: (() => void) | null = null;

/** In the column, another view or module takes an open form away: ask first, as another day does. */
function guardForm(draft: DayDraft) {
  dropGuard?.();
  dropGuard = null;
  if (!panelHost.isWide() || draft.mode == null) return;
  dropGuard = setLeaveGuard(async () => {
    if (formDirty(draft) && !(await mayDropPanel())) return false;
    // Given up: nothing asks a second time, a typed note is still saved on the way out.
    draft.mode = null;
    return true;
  });
}

export function dayPanel(draft: DayDraft): Panel {
  return {
    // A single lesson is named by its subject.
    get title() {
      return (draft.lesson != null && !draft.loading ? openLesson(draft)?.shift_type?.name : '') || (canWrite(draft.userId) ? t('schedule.views.dayTitle') : t('schedule.views.day'));
    },
    onClose: () => {
      if (mounted?.draft === draft) mounted = null;
      dropGuard?.();
      dropGuard = null;
      void flushDraft(draft);
      park(draft);
    },
    onMount: (control) => { mounted = { draft, control }; },
    onPaint: () => guardForm(draft),
    target: () => ({ userId: draft.userId, dateKey: draft.dateKey }),
    hasInput: () => formDirty(draft),
    body: () => daySheetHtml(draft),
    onClick: (button, control) => onClick(draft, button, control),
    onSubmit: (event, control) => onSubmit(draft, event, control),
    onChange: (event, control) => onChange(draft, event, control),
  };
}

/**
 * Loescht eine Gruppe Zusatzschichten nach Rueckfrage (wie die alte Planungsliste: Extras haben keinen Bereichs-Delete, die
 * Schleife loescht Zeile fuer Zeile). Die Rueckfrage parkt das Blatt (confirmOverModal): "Abbrechen" laesst es stehen, erst nach dem
 * Loeschen schliesst es. Es steht EIN Toast, zuletzt: erst neu laden, dann melden - der Fehler, der schon Zeilen entfernt hat, und ein
 * gescheitertes Neuladen stehen im selben Satz, auch ein gelungenes Loeschen sagt, wenn die Seite danach nicht neu geladen werden konnte.
 */
export async function deleteExtraGroup(group: any, control: Pick<PanelControl, 'inSheet'> = { inSheet: true }) {
  if (!group) return false;
  const context = captureModalContext();
  const single = group.from === group.to;
  const ask = control.inSheet ? confirmOverModal : confirmModal;
  const ok = await ask(t(single ? 'schedule.deleteExtraTitle' : 'schedule.deleteOverrideRangeTitle'), {
    danger: true,
    confirmLabel: t('schedule.delete'),
    detail: single
      ? t('schedule.deleteExtraDetail', { date: dateText(group.from), user: userName(group.user_id) })
      : t('schedule.deleteOverrideRangeDetail', { from: dateText(group.from), to: dateText(group.to), user: userName(group.user_id) }),
    closeOnConfirm: false,
  });
  if (!ok) return false;
  let failure: unknown = null;
  try {
    for (const id of group.ids) await deleteUnlessGone('/schedule/extras/' + id, 'schedule_extra_shift_not_found');
  } catch (error) { failure = error; }
  // Erst das Blatt schliessen, dann neu laden und zeichnen, dann den Fokus nachziehen (sonst wuerde das Neuzeichnen ihn wegnehmen).
  if (control.inSheet) await closeModal({ force: true, context });
  let reloadError: unknown = null;
  try { await refreshPage(); } catch (error) { reloadError = error; }
  refocusAfterRender();
  const parts: string[] = [];
  if (failure) parts.push(scheduleErrorMessage(failure));
  if (reloadError) parts.push(t('common.savedReloadFailed'));
  if (failure) showToast(parts.join(' '), 'danger');
  else if (reloadError) showToast(parts.join(' '), 'warning');
  else showToast(t('schedule.deleted'), 'success');
  return !failure;
}

/** Opens the day of one person: a sheet, or the right-hand column. */
export async function openDaySheet({ userId, dateKey, choose, lesson = null }: { userId: number; dateKey: string; choose?: number[]; lesson?: number | null }) {
  const draft = newDayDraft(userId, dateKey, [], [], choose);
  draft.lesson = lesson;
  try { await loadDraft(draft); } catch (error) {
    toastError(error);
    return;
  }
  showPanel(dayPanel(draft));
}

export const __test = { extraGroups, daySheetHtml, newDayDraft, fieldValuesOf, noteOf, quickTypes, sendDay, flushDraft, dayPanel, changeRange, revertDays, restoreOverrides, overrideOn, hasRotation, dayOrigin };
