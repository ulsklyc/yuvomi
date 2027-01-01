import type { RotationCell } from './types.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SchedulePerson } from './types.ts';
// Der Rotations-Editor: ein Rhythmus (Muster) anlegen oder bearbeiten. Der Zyklus ist ein
// Malraster - Wochen x Wochentage, wenn die Laenge ein Vielfaches von 7 ist, sonst ein
// Tagesstreifen -, gemalt mit einem Pinsel (Tippen, Ziehen mit der Maus, Tastatur). Mehrere
// Eintraege an einem Tag (Stundenplan) und Feldwerte je Tag bearbeitet das Tagesblatt unter
// dem Raster. Gespeichert wird ueber die vorhandenen Muster-Endpunkte (POST /patterns,
// PUT /patterns/:id, PUT /patterns/:id/days).
import type { RotationContext } from './types.ts';
import type { SchedulePattern, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, formatMonthYear, getWeekStart } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey, monthPeriodKeys, shiftMonth, parseLocalDateKey, startOfLocalWeekKey, weekStartIndex, weekdayOrder } from '/shared/date.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { openModal, closeModal, captureModalContext, confirmOverModal, dialogInitialFocus } from '/components/modal/index.ts';
import { advancedSection } from '/components/modal/advanced-section.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { reportFieldErrors, constraintErrors } from '/components/form-feedback.ts';
import {
  canWrite, deleteUnlessGone, readOnly, formField, formatHours, formData, option, personDiscHtml, renderSchedulePage, requestReload, scheduleErrorMessage,
  selectedOwner, overlayLabel, shiftTimeLine, shiftUnitHtml, state, submitOnce, userName, weekdayShortByIndex,
} from './shared.ts';
import {
  availableTemplates, cellsFromPattern, cellsMinutes, cellsToDays, cycleDayHeaderLabel, cyclePositionOf, dayRowFieldsHtml,
  findOverlappingActivePattern, ownerChoices, paintCell, patternSaveOrder, rotateTemplateCells,
} from './rotation.ts';

/** A template mapped onto the household's shift types (rotation.ts resolveTemplate()). */
type Template = ReturnType<typeof availableTemplates>[number];
const MAX_CYCLE = 366;
const MAX_WEEKS = Math.floor(MAX_CYCLE / 7);
const TEMPLATE_NAME_KEYS = {
  'three-weeks': 'schedule.rotation.templateThreeWeeks',
  'two-two-two': 'schedule.rotation.templateTwoTwoTwo',
  'office-week': 'schedule.rotation.templateOfficeWeek',
  'school-week': 'schedule.rotation.templateSchoolWeek',
};

// Der Zustand JE DIALOG (nicht je Seite): das Modell der Zellen, der Pinsel, der Cursor.
const contextByForm = new WeakMap<HTMLFormElement, RotationContext>();

const weekdayShort = weekdayShortByIndex;
const setHtml = (element: HTMLElement, html: string) => { element.replaceChildren(); element.insertAdjacentHTML('beforeend', html); };
const icons = (el: HTMLElement) => window.lucide?.createIcons?.({ el });

function typeById(id: number | string) { return state.types.find((type) => Number(type.id) === Number(id)); }

/** Der Wochentag (getDay) von Zyklusposition 0: der des Beginns, ersatzweise der Wochenstart. */
function startWeekday(anchor: string) {
  if (anchor) return parseLocalDateKey(anchor).getDay();
  return weekStartIndex(getWeekStart());
}

const isWeeks = (length: number) => length >= 7 && length % 7 === 0;

// ----------------------------------------------------------------------------- Markup

/** Personenwahl als Radiogruppe: der gewaehlte Chip ist der Tabstopp, die Pfeiltasten waehlen (wireRadioChips). */
export function chipsHtml(ctx: Pick<RotationContext, 'userId'>, pattern: SchedulePattern | null, { attr = 'data-user' } = {}) {
  const people = ownerChoices();
  const list = pattern ? people.filter((user) => Number(user.id) === Number(pattern.user_id)) : people;
  const chosen: SchedulePerson[] = list.length ? list : [{ id: pattern?.user_id ?? ctx.userId, display_name: userName(pattern?.user_id ?? ctx.userId) }];
  const checked = chosen.some((user) => Number(user.id) === Number(ctx.userId)) ? Number(ctx.userId) : Number(chosen[0].id);
  const chips = chosen.map((user) => {
    const on = Number(user.id) === checked;
    return '<button type="button" role="radio" aria-checked="' + on + '" tabindex="' + (on ? '0' : '-1') + '" class="filter-chip filter-chip--sm' + (on ? ' filter-chip--active' : '') + '" ' + attr + '="' + user.id + '"' + (pattern ? ' disabled' : '') + '>'
      + personDiscHtml(user, { size: 24 }) + '<span class="rotation-chip__name">' + esc(user.display_name || user.username || '') + '</span></button>';
  }).join('');
  return formField(t('schedule.owner'), '<div class="rotation-chips" role="radiogroup" aria-label="' + esc(t('schedule.owner')) + '">' + chips + '</div>');
}

/**
 * Radio-Tastatur fuer eine Chipgruppe: Pfeiltasten gehen zum Nachbarn UND waehlen ihn (wie ein natives Radio),
 * nur der gewaehlte Chip steht in der Tabfolge. `onPick(chip)` setzt den Zustand des Aufrufers.
 */
function wireRadioChips(group: HTMLElement, selector: string, onPick: (button: HTMLElement) => void) {
  const chips = () => [...group.querySelectorAll<HTMLButtonElement>(selector)];
  const choose = (chip: HTMLElement) => {
    chips().forEach((item) => {
      const on = item === chip;
      item.classList.toggle('filter-chip--active', on);
      item.setAttribute('aria-checked', String(on));
      item.tabIndex = on ? 0 : -1;
    });
    onPick(chip);
  };
  group.addEventListener('click', (event: UiEvent) => {
    const chip = event.target.closest?.(selector);
    if (chip && !chip.disabled) choose(chip);
  });
  group.addEventListener('keydown', (event: UiEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key ?? ''] ?? 0;
    const list = chips().filter((item) => !item.disabled);
    const current = list.indexOf(event.target.closest?.(selector));
    if (!step || current < 0) return;
    event.preventDefault();
    const next = list[(current + step + list.length) % list.length];
    choose(next);
    next.focus();
  });
}

function templatesHtml(templates: Template[]) {
  if (!templates.length) return '';
  const cards = templates.map((template) => {
    const strip = template.cells && Array.from({ length: Math.min(template.cycleLength, 14) }, (_, position) => {
      const entry = template.cells.get(position)?.[0];
      return shiftUnitHtml(entry ? typeById(entry.shiftTypeId!) : null, { variant: 'tile', free: !entry });
    }).join('');
    return '<button type="button" class="rotation-template" data-template="' + esc(template.id) + '" aria-pressed="false">'
      + '<span class="rotation-template__name">' + esc(t(TEMPLATE_NAME_KEYS[template.id as keyof typeof TEMPLATE_NAME_KEYS])) + '</span>'
      + '<span class="rotation-template__strip" aria-hidden="true">' + strip + '</span></button>';
  }).join('');
  return '<section class="rotation-templates" aria-labelledby="rotation-templates-title"><h3 class="form-label" id="rotation-templates-title">' + esc(t('schedule.rotation.templates')) + '</h3><div class="rotation-templates__list">' + cards + '</div></section>';
}

/** "Every week", "Every 3 weeks". */
const weeksText = (length: number) => {
  const count = Math.max(1, Math.round(length / 7));
  return count === 1 ? t('schedule.rotation.everyWeek') : t('common.everyNWeeks', { count });
};

export function lengthFieldHtml(length: number) {
  const weeks = isWeeks(length);
  return '<div class="form-field rotation-length" data-rotation-length-field>'
    + '<span class="form-label" id="rotation-length-label">' + esc(t('schedule.rotation.repeats')) + '</span>'
    + '<div class="rotation-length__control" data-length-weeks' + (weeks ? '' : ' hidden') + '>'
    + '<button type="button" class="btn btn--secondary btn--icon" data-length-step="-1"' + (length <= 7 ? ' disabled' : '') + ' aria-label="' + esc(t('schedule.rotation.fewerWeeks')) + '"><i data-lucide="minus" aria-hidden="true"></i></button>'
    + '<b class="rotation-length__value" data-length-text aria-live="polite">' + esc(weeksText(length)) + '</b>'
    + '<button type="button" class="btn btn--secondary btn--icon" data-length-step="1"' + (length >= MAX_WEEKS * 7 ? ' disabled' : '') + ' aria-label="' + esc(t('schedule.rotation.moreWeeks')) + '"><i data-lucide="plus" aria-hidden="true"></i></button></div>'
    + '<div class="rotation-length__days" data-length-days' + (weeks ? ' hidden' : '') + '>'
    + '<input class="form-input" required name="cycle_length" type="number" min="1" max="' + MAX_CYCLE + '" inputmode="numeric" aria-label="' + esc(t('schedule.rotation.cycleDays')) + '" value="' + esc(String(length)) + '"></div>'
    + '<button type="button" class="btn btn--ghost btn--sm rotation-length__mode" data-length-mode>' + esc(t(weeks ? 'schedule.rotation.inDays' : 'schedule.rotation.inWeeks')) + '</button>'
    + '</div>';
}

export function entryRowHtml(entry: RotationCell, index: number, cycleLabel: string, writable: boolean) {
  const options = state.types.map((type) => option(type.id, shiftTypeLabel(type), Number(type.id) === Number(entry.shiftTypeId))).join('');
  // Die Feldeingaben tragen data-dirty-ignore: das Tagesblatt wechselt mit dem Cursor, die Aenderung
  // steht im Modell (cells_sig), nicht in diesen Eingaben.
  const fields = dayRowFieldsHtml(entry.shiftTypeId, entry.fieldValues, writable).replaceAll('data-field-value=', 'data-dirty-ignore data-field-value=');
  return '<div class="schedule-day-row" data-entry-row="' + index + '"><div class="schedule-day-row__main">'
    + '<select class="form-input" data-dirty-ignore data-entry-type aria-label="' + esc(t('schedule.shiftType')) + '"' + (writable ? '' : ' disabled') + '>' + options + '</select>'
    + (writable ? rowActionHtml({ icon: 'x', action: 'rotation-remove-entry', label: t('schedule.removeCycleDayShift', { day: cycleLabel }) }) : '')
    + '</div>' + (typeById(entry.shiftTypeId!) ? '<span class="schedule-day-row__time u-meta">' + esc(shiftTimeLine(typeById(entry.shiftTypeId!))) + '</span>' : '') + fields + '</div>';
}

function detailHtml(ctx: RotationContext, form: HTMLFormElement) {
  const { anchor, length, validFrom, validUntil } = readWindow(form, ctx);
  const position = ctx.selected;
  if (position == null || position >= length) return '';
  const label = cycleDayHeaderLabel(anchor, length, validFrom!, validUntil!, position + 1);
  const entries = ctx.cells.get(position) ?? [];
  const rows = entries.map((entry, index) => entryRowHtml(entry, index, String(position + 1), ctx.writable)).join('');
  return '<h3 class="rotation-detail__title" id="rotation-detail-title">' + esc(label) + '</h3>'
    + (rows ? '<div class="schedule-day-rows">' + rows + '</div>' : '<p class="u-meta">' + esc(t('schedule.rotation.dayFree')) + '</p>')
    + (ctx.writable ? '<button type="button" class="btn btn--secondary btn--sm" data-action="rotation-add-entry"><i data-lucide="plus" aria-hidden="true"></i>' + esc(t('schedule.rotation.addEntry')) + '</button>' : '')
    + (ctx.writable && entries.length ? ' <button type="button" class="btn btn--secondary btn--sm" data-action="rotation-copy-open" aria-expanded="' + Boolean(ctx.copyOpen) + '"><i data-lucide="copy" aria-hidden="true"></i>' + esc(t('schedule.rotation.copyTo')) + '</button>' : '')
    + (ctx.writable && ctx.copyOpen && entries.length ? copyPanelHtml(anchor, length, position) : '');
}

// "Kopieren nach ...": die Zieltage des Zyklus als Wochentags-Chips (Checkboxen, per Tastatur bedienbar), bei mehreren Wochen nach Woche gruppiert.
export function copyPanelHtml(anchor: string, length: number, position: number) {
  const weeks = isWeeks(length) && length > 7;
  const chip = (target: any) => '<label class="rotation-copy__day"><input type="checkbox" data-copy-target="' + target + '"><span>' + esc(isWeeks(length) ? weekdayShort(startWeekday(anchor) + target) : String(target + 1)) + '</span></label>';
  const groups: any[] = [];
  for (let start = 0; start < length; start += weeks ? 7 : length) {
    const chips = Array.from({ length: Math.min(weeks ? 7 : length, length - start) }, (_, i) => start + i).filter((target) => target !== position).map(chip).join('');
    if (chips) groups.push('<div class="rotation-copy__week">' + (weeks ? '<span class="rotation-copy__weekname">' + esc(t('schedule.rotation.weekN', { n: start / 7 + 1 })) + '</span>' : '') + chips + '</div>');
  }
  return '<fieldset class="rotation-copy" data-copy-panel><legend class="form-label">' + esc(t('schedule.rotation.copyTo')) + '</legend>' + groups.join('')
    + '<div class="rotation-copy__actions"><button type="button" class="btn btn--primary btn--sm" data-action="rotation-copy-apply">' + esc(t('schedule.rotation.copyApply')) + '</button>'
    + '<button type="button" class="btn btn--secondary btn--sm" data-action="rotation-copy-cancel">' + esc(t('common.cancel')) + '</button></div></fieldset>';
}

/** Kopiert alle Eintraege (samt Feldwerten) des gewaehlten Tages auf die angehakten Tage; Ziele werden ersetzt, ein belegtes Ziel fragt vorher. */
async function copyDay(form: HTMLFormElement, ctx: RotationContext) {
  const targets = [...form.querySelectorAll<HTMLElement>('[data-copy-target]:checked')].map((box) => Number(box.dataset.copyTarget));
  if (!targets.length) return;
  const source = ctx.cells.get(ctx.selected) ?? [];
  const filled = targets.filter((target) => (ctx.cells.get(target) ?? []).length);
  if (filled.length && !(await confirmOverModal(t('schedule.rotation.copyReplace', { count: filled.length }), { confirmLabel: t('schedule.rotation.copyConfirm'), closeOnConfirm: false }))) return;
  for (const target of targets) ctx.cells.set(target, source.map((entry) => ({ shiftTypeId: entry.shiftTypeId, fieldValues: { ...(entry.fieldValues ?? {}) } })));
  ctx.copyOpen = false;
  for (const target of targets) renderCell(form, ctx, target);
  renderDetail(form, ctx);
  touch(form, ctx);
  form.querySelector<HTMLElement>('[data-action="rotation-copy-open"]')?.focus();
}

function cellInnerHtml(ctx: RotationContext, position: number, weeks: boolean) {
  const entries = (ctx.cells.get(position) ?? []).filter((entry) => typeById(entry.shiftTypeId!));
  let body;
  if (!entries.length) body = shiftUnitHtml(null, { variant: 'block', free: true });
  else if (entries.length === 1) body = shiftUnitHtml(typeById(entries[0].shiftTypeId!), { variant: 'block', values: entries[0].fieldValues });
  else body = '<span class="rotation-cell__stack">' + entries.map((entry) => shiftUnitHtml(typeById(entry.shiftTypeId!), { variant: 'tile', values: entry.fieldValues })).join('') + '</span>';
  return (weeks ? '' : '<span class="rotation-cell__day">' + esc(String(position + 1)) + '</span>') + body;
}

/** Der Name einer Zelle fuer Screenreader: "Woche 1, Mo: Frühschicht, Büro" bzw. "Tag 3, Mi: Freier Tag". */
function cellLabel(ctx: RotationContext, position: number, anchor: string, weeks: boolean) {
  const weekday = weekdayShort(startWeekday(anchor) + position);
  const where = weeks ? t('schedule.rotation.weekN', { n: Math.floor(position / 7) + 1 }) + ', ' + weekday : t('schedule.rotation.dayN', { n: position + 1 }) + ', ' + weekday;
  const entries = ctx.cells.get(position) ?? [];
  const named = (entry: RotationCell) => { const type = typeById(entry.shiftTypeId!); const label = overlayLabel(type, entry.fieldValues); return (type?.name ?? '') + (label ? ' (' + label + ')' : ''); };
  const what = entries.length ? entries.map(named).filter(Boolean).join(', ') : t('schedule.freeDay');
  return where + ': ' + what;
}

// Auch ohne Schreibrecht sind die Zellen Knoepfe: wer fremde Rotation ansieht, waehlt jeden Tag und liest sein Tagesblatt.
function cellHtml(ctx: RotationContext, position: number, anchor: string, weeks: boolean) {
  return '<button type="button" class="rotation-cell' + (ctx.selected === position ? ' is-selected' : '') + '" data-pos="' + position + '" tabindex="' + (ctx.focus === position ? '0' : '-1') + '"'
    + ' aria-label="' + esc(cellLabel(ctx, position, anchor, weeks)) + '">' + cellInnerHtml(ctx, position, weeks) + '</button>';
}

export function cycleHtml(ctx: RotationContext, anchor: string, length: number) {
  if (isWeeks(length)) {
    const weeks = length / 7;
    const head = '<div class="rotation-grid__head" aria-hidden="true"><span></span>' + Array.from({ length: 7 }, (_, i) => '<span>' + esc(weekdayShort(startWeekday(anchor) + i)) + '</span>').join('') + '<span>' + esc(t('schedule.rotation.hours')) + '</span></div>';
    const rows = Array.from({ length: weeks }, (_, week) => '<div class="rotation-grid__row" role="group" aria-label="' + esc(t('schedule.rotation.weekN', { n: week + 1 })) + '">'
      + '<span class="rotation-grid__side"><span class="rotation-grid__week">' + esc(t('schedule.rotation.weekN', { n: week + 1 })) + '</span>'
      + '<span class="rotation-grid__hours" data-week-hours="' + week + '"></span></span>'
      + Array.from({ length: 7 }, (_, i) => cellHtml(ctx, week * 7 + i, anchor, true)).join('') + '</div>').join('');
    return '<div class="rotation-grid" data-rotation-grid>' + head + rows + '</div>';
  }
  return '<div class="rotation-strip" data-rotation-grid role="group" aria-label="' + esc(t('schedule.rotation.cycleDays')) + '">' + Array.from({ length }, (_, position) => cellHtml(ctx, position, anchor, false)).join('') + '</div>';
}

function brushHtml(ctx: RotationContext) {
  // Der Pinsel ist nur "scharf", solange ein Knopf gedrueckt ist: ohne ihn waehlt ein Tipp einen Tag aus, statt ihn zu ueberschreiben.
  const armed = (id: number | 'free') => ctx.painting && (id === 'free' ? ctx.brush == null : ctx.brush != null && Number(ctx.brush) === Number(id));
  const brushes = state.types.map((type) => '<button type="button" class="rotation-brush" data-brush="' + type.id + '" aria-pressed="' + armed(type.id) + '">' + shiftUnitHtml(type, { variant: 'pill', nameOnly: true }) + '</button>').join('')
    + '<button type="button" class="rotation-brush" data-brush="free" aria-pressed="' + armed('free') + '">' + shiftUnitHtml(null, { variant: 'pill', free: true }) + '</button>';
  return '<div class="rotation-brushes" role="group" aria-label="' + esc(t('schedule.rotation.brushLabel')) + '">' + brushes + '</div>'
    + '<div class="rotation-brush-extras"><button type="button" class="filter-chip filter-chip--sm" data-stack aria-pressed="' + ctx.stack + '"><i data-lucide="layers" aria-hidden="true"></i>' + esc(t('schedule.rotation.stackMode')) + '</button>'
    + '<p class="u-meta" data-brush-hint>' + esc(t(ctx.painting ? 'schedule.rotation.brushHint' : 'schedule.rotation.selectHint')) + '</p></div>';
}

// ----------------------------------------------------------------------------- Zustand lesen

function readWindow(form: HTMLFormElement, ctx: RotationContext) {
  const raw = Number((form.elements?.namedItem('cycle_length') as HTMLInputElement | null)?.value ?? form.querySelector<HTMLInputElement>('[name="cycle_length"]')?.value);
  const length = Number.isInteger(raw) && raw >= 1 && raw <= MAX_CYCLE ? raw : ctx.length;
  const value = (name: string) => form.querySelector<HTMLInputElement>('[name="' + name + '"]')?.value || '';
  return { anchor: value('anchor_date') ?? '', length, validFrom: value('valid_from') || null, validUntil: value('valid_until') || null };
}

// ----------------------------------------------------------------------------- Neu zeichnen

function renderHours(form: HTMLFormElement, ctx: RotationContext) {
  const { length } = readWindow(form, ctx);
  if (isWeeks(length)) {
    form.querySelectorAll<HTMLElement>('[data-week-hours]').forEach((el: HTMLElement) => {
      const week = Number(el.dataset.weekHours);
      el.textContent = formatHours(cellsMinutes(ctx.cells, week * 7, week * 7 + 7));
    });
  }
  const summary = form.querySelector<HTMLElement>('[data-rotation-summary]');
  if (summary) {
    const total = cellsMinutes(ctx.cells, 0, length);
    summary.textContent = isWeeks(length)
      ? t('schedule.rotation.average', { hours: formatHours(Math.round(total / (length / 7))) })
      : t('schedule.rotation.total', { hours: formatHours(total) });
  }
}

function renderPreview(form: HTMLFormElement, ctx: RotationContext) {
  const host = form.querySelector<HTMLElement>('[data-rotation-preview]');
  if (!host) return;
  const { anchor, length, validFrom, validUntil } = readWindow(form, ctx);
  const today = todayKey();
  // Der Monat des Beginns, wenn der in der Zukunft liegt, sonst der naechste Monat (shared helper, shared/date.ts).
  const target = anchor > today ? anchor.slice(0, 7) : shiftMonth(today.slice(0, 7), 1);
  const { from: first, to: last } = monthPeriodKeys(target);
  const [year, month] = first.split('-').map(Number);
  const days = Number(last.slice(8, 10));
  const order = weekdayOrder(weekStartIndex(getWeekStart()));
  const lead = order.indexOf(parseLocalDateKey(first).getDay());
  let html = order.map((day) => '<span class="rotation-preview__weekday" aria-hidden="true">' + esc(weekdayShort(day)) + '</span>').join('') + '<span class="rotation-preview__blank"></span>'.repeat(lead);
  for (let day = 1; day <= days; day += 1) {
    const key = first.slice(0, 8) + String(day).padStart(2, '0');
    const inWindow = anchor && (!validFrom || validFrom <= key) && (!validUntil || validUntil >= key);
    const entries = inWindow ? (ctx.cells.get(cyclePositionOf(anchor, length, key)) ?? []) : [];
    const units = entries.length ? entries.map((entry) => shiftUnitHtml(typeById(entry.shiftTypeId!), { variant: 'tile' })).join('') : '<span class="rotation-preview__free" aria-hidden="true">\u2013</span>';
    html += '<span class="rotation-preview__day"><small>' + day + '</small>' + (inWindow ? units : '') + '</span>';
  }
  const title = form.querySelector<HTMLElement>('[data-rotation-preview-title]');
  if (title) title.textContent = t('schedule.rotation.previewTitle', { month: formatMonthYear(year, month) });
  setHtml(host, html);
}

function syncSignature(form: HTMLFormElement, ctx: RotationContext) {
  const input = form.querySelector<HTMLInputElement>('[name="cells_sig"]');
  if (input) input.value = JSON.stringify(cellsToDays(ctx.cells, readWindow(form, ctx).length));
}

function renderDetail(form: HTMLFormElement, ctx: RotationContext) {
  const host = form.querySelector<HTMLElement>('[data-rotation-detail]');
  if (!host) return;
  setHtml(host, detailHtml(ctx, form));
  icons(host);
}

/** Nach JEDER Aenderung am Modell: Stunden, Vorschau, Signatur fuer den Verwerfen-Waechter. */
function touch(form: HTMLFormElement, ctx: RotationContext, { keepTemplate = false } = {}) {
  if (!keepTemplate) form.querySelectorAll<HTMLElement>('[data-template]').forEach((card: HTMLElement) => card.setAttribute('aria-pressed', 'false'));
  renderHours(form, ctx);
  renderPreview(form, ctx);
  syncSignature(form, ctx);
}

function renderCell(form: HTMLFormElement, ctx: RotationContext, position: number) {
  const cell = form.querySelector<HTMLElement>('[data-pos="' + position + '"]');
  if (!cell) return;
  const { anchor, length } = readWindow(form, ctx);
  const weeks = isWeeks(length);
  cell.setAttribute('aria-label', cellLabel(ctx, position, anchor, weeks));
  setHtml(cell, cellInnerHtml(ctx, position, weeks));
}

function renderCycle(form: HTMLFormElement, ctx: RotationContext, { focus = false } = {}) {
  const host = form.querySelector<HTMLElement>('[data-rotation-cycle]');
  const { anchor, length } = readWindow(form, ctx);
  ctx.length = length;
  if (ctx.selected != null && ctx.selected >= length) ctx.selected = length - 1;
  if (ctx.focus >= length) ctx.focus = length - 1;
  setHtml(host!, cycleHtml(ctx, anchor, length));
  renderDetail(form, ctx);
  touch(form, ctx, { keepTemplate: true });
  if (focus) form.querySelector<HTMLElement>('[data-pos="' + ctx.focus + '"]')?.focus();
}

// ----------------------------------------------------------------------------- Malen

/**
 * Der Tipp auf eine Zelle (Maus, Finger, Tastatur): ohne scharfen Pinsel waehlt er nur den Tag aus - ein Blick auf
 * einen Tag veraendert ihn nie -, mit scharfem Pinsel malt er ihn. Rein (nur das Modell), `true` = es wurde gemalt.
 */
export function activateCell(ctx: RotationContext, position: number, length = ctx.length) {
  if (position < 0 || position >= length) return false;
  ctx.focus = position;
  ctx.selected = position;
  if (!ctx.writable || !ctx.painting) return false;
  paintCell(ctx.cells, position, ctx.brush, { add: ctx.stack });
  return true;
}

function paint(form: HTMLFormElement, ctx: RotationContext, position: number) {
  const { length } = readWindow(form, ctx);
  const previous = ctx.selected;
  const painted = activateCell(ctx, position, length);
  if (!painted) { select(form, ctx, position, previous); return; }
  renderCell(form, ctx, position);
  if (previous != null && previous !== position) {
    form.querySelector<HTMLElement>('[data-pos="' + previous + '"]')?.classList.remove('is-selected');
  }
  form.querySelector<HTMLElement>('[data-pos="' + position + '"]')?.classList.add('is-selected');
  renderDetail(form, ctx);
  touch(form, ctx);
}

/**
 * Das Ziehen mit der Maus: ein Druck auf eine Zelle faengt an, jede weitere Zelle unter dem Zeiger wird gemalt, bis die
 * Taste LOSGELASSEN ist - egal wo (der Zuhoerer haengt am Fenster, `target`) - oder eine Bewegung ohne gedrueckte Taste
 * kommt. Ohne scharfen Pinsel tut es nichts. `paint(position)` malt eine Zelle.
 */
export function createDragPainter({ paint: paintAt, armed, target = globalThis.window }: { paint: (position: number) => unknown; armed: () => boolean; target?: EventTarget }) {
  let dragging = false;
  const stop = () => { dragging = false; target?.removeEventListener?.('pointerup', stop); target?.removeEventListener?.('pointercancel', stop); };
  return {
    get active() { return dragging; },
    down(position: number) {
      if (!armed()) return false;
      dragging = true;
      target?.addEventListener?.('pointerup', stop);
      target?.addEventListener?.('pointercancel', stop);
      paintAt(position);
      return true;
    },
    move(position: number, buttons: number) {
      if (!dragging) return;
      if (!(buttons & 1)) { stop(); return; }
      paintAt(position);
    },
    stop,
  };
}

function select(form: HTMLFormElement, ctx: RotationContext, position: number, previous = ctx.selected) {
  ctx.selected = position;
  ctx.focus = position;
  form.querySelectorAll<HTMLElement>('[data-pos]').forEach((cell) => {
    const on = Number(cell.dataset.pos) === position;
    cell.classList.toggle('is-selected', on);
    cell.tabIndex = on ? 0 : -1;
  });
  if (previous !== position) { ctx.copyOpen = false; renderDetail(form, ctx); }
}

/** Pfeiltasten im Raster: eine Spalte (Woche: 7 = eine Zeile) - Home/End an den Zeilenenden. */
function moveFocus(form: HTMLFormElement, ctx: RotationContext, position: number, key: string) {
  const { length } = readWindow(form, ctx);
  const weeks = isWeeks(length);
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: weeks ? -7 : -1, ArrowDown: weeks ? 7 : 1 }[key];
  let next = position;
  if (step != null) next = position + step;
  else if (key === 'Home') next = weeks ? position - (position % 7) : 0;
  else if (key === 'End') next = weeks ? position - (position % 7) + 6 : length - 1;
  if (next < 0 || next >= length) return;
  // Die Pfeiltasten wechseln den Tag UND das Tagesblatt; gemalt wird erst mit Enter.
  select(form, ctx, next);
  form.querySelector<HTMLElement>('[data-pos="' + next + '"]')?.focus();
}

// ----------------------------------------------------------------------------- Laenge und Vorlagen

function setLength(form: HTMLFormElement, ctx: RotationContext, length: number) {
  const clamped = Math.max(1, Math.min(MAX_CYCLE, length));
  const input = form.querySelector<HTMLInputElement>('[name="cycle_length"]');
  input!.value = String(clamped);
  syncLengthControls(form, clamped);
  renderCycle(form, ctx);
}

function syncLengthControls(form: HTMLFormElement, length: number) {
  const weeks = isWeeks(length);
  const wrap = form.querySelector<HTMLElement>('[data-rotation-length-field]');
  if (!wrap) return;
  wrap.querySelector<HTMLElement>('[data-length-weeks]')!.hidden = !weeks;
  wrap.querySelector<HTMLElement>('[data-length-days]')!.hidden = weeks;
  const text = wrap.querySelector<HTMLElement>('[data-length-text]');
  if (text) text.textContent = weeksText(length);
  const fewer = wrap.querySelector<HTMLButtonElement>('[data-length-step="-1"]');
  if (fewer) fewer.disabled = length <= 7;
  const more = wrap.querySelector<HTMLButtonElement>('[data-length-step="1"]');
  if (more) more.disabled = length >= MAX_WEEKS * 7;
  const mode = wrap.querySelector<HTMLElement>('[data-length-mode]');
  if (mode) mode.textContent = t(weeks ? 'schedule.rotation.inDays' : 'schedule.rotation.inWeeks');
}

/** "In Tagen angeben" bei einem Vielfachen von 7: dieselbe Zahl, jetzt frei aenderbar (das Raster bleibt, bis sie kein Vielfaches mehr ist). */
function showDaysInput(form: HTMLFormElement) {
  form.querySelector<HTMLElement>('[data-length-weeks]')!.hidden = true;
  form.querySelector<HTMLElement>('[data-length-days]')!.hidden = false;
  form.querySelector<HTMLElement>('[data-length-mode]')!.textContent = t('schedule.rotation.inWeeks');
}

function applyTemplate(form: HTMLFormElement, ctx: RotationContext, template: Template) {
  // Wochentags-Vorlagen gelten ab MONTAG; beginnt der Zyklus an einem anderen Tag, wird gedreht, damit Mo-Fr Mo-Fr bleibt.
  const anchor = form.querySelector<HTMLInputElement>('[name="anchor_date"]')?.value || '';
  ctx.cells = template.weekBound
    ? rotateTemplateCells(template.cells, template.cycleLength, startWeekday(anchor))
    : new Map([...template.cells].map(([position, entries]) => [position, entries.map((entry) => ({ ...entry, fieldValues: {} }))]));
  ctx.painting = false;
  ctx.selected = 0;
  ctx.focus = 0;
  const name = form.querySelector<HTMLInputElement>('[name="name"]');
  const templateNames = Object.values(TEMPLATE_NAME_KEYS).map((key) => t(key));
  if (name && (!name.value.trim() || templateNames.includes(name.value))) name.value = t(TEMPLATE_NAME_KEYS[template.id as keyof typeof TEMPLATE_NAME_KEYS]);
  const input = form.querySelector<HTMLInputElement>('[name="cycle_length"]');
  input!.value = String(template.cycleLength);
  syncLengthControls(form, template.cycleLength);
  renderCycle(form, ctx);
  form.querySelectorAll<HTMLElement>('[data-template]').forEach((card: HTMLElement) => card.setAttribute('aria-pressed', String(card.dataset.template === template.id)));
}

// ----------------------------------------------------------------------------- Dialog

function defaultAnchor() {
  return startOfLocalWeekKey(todayKey(), weekStartIndex(getWeekStart()));
}

/** Das Modell eines Dialogs: Person, Zellen, Pinsel, Cursor. Rein, damit ein Test es ohne Dokument aufbauen kann. */
export function createContext({ pattern = null, userId = null }: { pattern?: SchedulePattern | null; userId?: number | null } = {}): RotationContext {
  // Eine fremde Person, die man nicht waehlen darf, faellt auf die Vorgabe zurueck (sonst kaeme ein 403).
  const choices = ownerChoices();
  const wanted = pattern?.user_id ?? userId;
  const allowed = wanted != null && (!choices.length || choices.some((user) => Number(user.id) === Number(wanted)));
  return {
    id: pattern?.id ?? null,
    userId: pattern || allowed ? Number(wanted) : (choices.some((user) => Number(user.id) === Number(selectedOwner())) ? Number(selectedOwner()) : Number(choices[0]?.id ?? selectedOwner())),
    cells: pattern ? cellsFromPattern(pattern) : new Map(),
    brush: state.types[0]?.id ?? null,
    painting: false,
    stack: false,
    selected: 0,
    focus: 0,
    length: pattern?.cycle_length ?? 7,
    writable: pattern ? canWrite(pattern.user_id) : true,
  };
}

/** Haengt das Modell an das Formular, aus dem saveRotation() es liest (der Dialog tut das in onSave). */
export function bindContext(form: HTMLFormElement, ctx: RotationContext) { contextByForm.set(form, ctx); }

/**
 * Oeffnet den Editor. `pattern` gesetzt = bearbeiten (ohne Schreibrecht eine Leseansicht);
 * sonst anlegen, fuer `userId` und optional mit einer abgebildeten Vorlage (`template`, eine
 * Id aus ROTATION_TEMPLATES).
 */
export function openRotationEditor({ pattern = null, userId = null, template = null }: { pattern?: SchedulePattern | null; userId?: number | null; template?: string | null } = {}) {
  if (!pattern && readOnly()) return;
  const ctx = createContext({ pattern, userId });
  const { writable, length } = ctx;
  const templates = pattern ? [] : availableTemplates(state.types);
  const active = pattern ? pattern.is_active !== false && pattern.is_active !== 0 : true;
  const hasWindow = Boolean(pattern?.valid_from || pattern?.valid_until);
  const anchor = pattern?.anchor_date ?? defaultAnchor();
  const footer = '<div class="modal-panel__footer modal-panel__footer--plain">'
    + (writable && pattern ? '<button type="button" class="btn btn--danger-outline" data-delete-rotation><i data-lucide="trash-2" aria-hidden="true"></i>' + esc(t('schedule.delete')) + '</button>' : '<div></div>')
    + '<div class="modal-panel__footer-group"><button type="button" class="btn btn--secondary" data-action="close-modal">' + esc(t(writable ? 'common.cancel' : 'common.close')) + '</button>'
    + (writable ? '<button type="submit" class="btn btn--primary">' + esc(t(pattern ? 'schedule.save' : 'common.add')) + '</button>' : '') + '</div></div>';
  const disabledAttr = writable ? '' : ' disabled';
  const content = '<form id="schedule-edit-form" novalidate class="form-stack schedule-modal-form rotation-form" data-form="rotation-editor"' + (pattern ? ' data-id="' + pattern.id + '"' : '') + '>'
    + '<fieldset class="rotation-form__fields"' + disabledAttr + '>'
    + (writable ? templatesHtml(templates) : '')
    + '<div class="rotation-form__head">'
    + formField(t('schedule.name'), '<input class="form-input" required name="name" maxlength="200" value="' + esc(pattern?.name ?? '') + '">')
    + chipsHtml(ctx, pattern)
    + formField(t('schedule.anchorDate'), '<yuvomi-datepicker required name="anchor_date" type="date" label="' + esc(t('schedule.anchorDate')) + '" value="' + esc(anchor) + '"></yuvomi-datepicker>')
    + lengthFieldHtml(length)
    + '</div>'
    + '<input type="hidden" name="user_id" value="' + esc(String(ctx.userId ?? '')) + '" data-dirty-ignore>'
    + '<input type="hidden" name="cells_sig" value="">'
    + '</fieldset>'
    // Das Raster steht AUSSERHALB der gesperrten Felder: auch eine fremde Rotation laesst jeden Tag anwaehlen und lesen.
    + '<section class="rotation-cycle" aria-label="' + esc(t('schedule.rotation.cycleDays')) + '"><div data-rotation-cycle></div>'
    + (writable ? brushHtml(ctx) : '')
    + '<p class="u-meta rotation-summary" data-rotation-summary></p>'
    + '<div class="rotation-detail" data-rotation-detail aria-labelledby="rotation-detail-title"></div></section>'
    + '<fieldset class="rotation-form__fields"' + disabledAttr + '>'
    + '<section class="rotation-preview"><h3 class="form-label" data-rotation-preview-title></h3><div class="rotation-preview__grid" data-rotation-preview></div></section>'
    + formSwitchRowHtml({ label: t('schedule.active'), checked: active, attrs: { name: 'is_active' } })
    + advancedSection([
      formField(t('schedule.validFrom'), '<yuvomi-datepicker name="valid_from" type="date" label="' + esc(t('schedule.validFrom')) + '" value="' + esc(pattern?.valid_from ?? '') + '"></yuvomi-datepicker>'),
      formField(t('schedule.validUntil'), '<yuvomi-datepicker name="valid_until" type="date" label="' + esc(t('schedule.validUntil')) + '" value="' + esc(pattern?.valid_until ?? '') + '"></yuvomi-datepicker>'),
    ].join(''), { open: hasWindow, hint: `${t('schedule.validFrom')}, ${t('schedule.validUntil')}` })
    + '</fieldset>' + footer + '</form>';
  openModal({
    staged: true,
    title: pattern ? (writable ? t('schedule.rotation.titleEdit') : pattern.name) : t('schedule.rotation.titleNew'),
    size: 'lg',
    content,
    dirtyGuard: writable,
    initialFocus: dialogInitialFocus(Boolean(pattern)),
    onSave: (modal) => {
      const form = modal.querySelector('#schedule-edit-form');
      if (!form) return;
      bindContext(form, ctx);
      renderCycle(form, ctx);
      icons(form);
      form.addEventListener('click', (event: UiEvent) => {
        const cell = event.target.closest?.('[data-pos]');
        if (cell && !writable) select(form, ctx, Number(cell.dataset.pos));
      });
      form.addEventListener('keydown', (event: UiEvent) => {
        const cell = event.target.closest?.('[data-pos]');
        if (cell && !writable && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key ?? '')) { event.preventDefault(); moveFocus(form, ctx, Number(cell.dataset.pos), event.key!); }
      });
      if (!writable) return;
      wireEditor(form, ctx);
      if (template) {
        const wanted = templates.find((item) => item.id === template);
        if (wanted) applyTemplate(form, ctx, wanted);
      }
      // The modal lifts the footer out of the form (#543), so the button is looked up in the dialog.
      (modal.querySelector('[data-delete-rotation]') as HTMLElement | null)?.addEventListener('click', () => { void deleteRotation(pattern!); });
      form.addEventListener('submit', saveRotation);
    },
  });
}

/** Asks over the dialog, so "cancel" leaves it as it is; then closes, deletes and draws again. */
async function deleteRotation(pattern: SchedulePattern) {
  const context = captureModalContext();
  const sure = await confirmOverModal(t('schedule.deletePatternTitle', { name: pattern.name }), {
    danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deletePatternDetail', { count: pattern.cycle_length }), closeOnConfirm: false,
  });
  if (!sure) return;
  try {
    await deleteUnlessGone(`/schedule/patterns/${pattern.id}`, 'schedule_pattern_not_found');
  } catch (error) {
    showToast(scheduleErrorMessage(error), 'danger');
    return;
  }
  await closeModal({ force: true, context });
  await reloadAfterSave(() => requestReload());
  renderSchedulePage();
  refocusAfterRender();
  showToast(t('schedule.deleted'), 'success');
}

// <yuvomi-datepicker> hat keine `name`-Eigenschaft, nur das Attribut - und der change-Event kommt vom Host.
const fieldName = (target: any) => target?.getAttribute?.('name') ?? target?.name ?? '';

function wireEditor(form: HTMLFormElement, ctx: RotationContext) {
  const templates = availableTemplates(state.types);
  let pointerPainted = false;
  const cellAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest?.<HTMLElement>('[data-pos]');
  const drag = createDragPainter({ paint: (position: number) => paint(form, ctx, position), armed: () => ctx.painting });

  form.addEventListener('pointerdown', (event: UiEvent) => {
    const cell = event.target.closest?.('[data-pos]');
    if (!cell || event.pointerType === 'touch' || event.button !== 0) return;
    // Mit scharfem Pinsel malt schon der Druck (und das Ziehen); sonst waehlt der Klick danach nur den Tag.
    pointerPainted = drag.down(Number(cell.dataset.pos));
  });
  form.addEventListener('pointermove', (event: UiEvent) => {
    if (!drag.active) return;
    const cell = cellAt(event.clientX!, event.clientY!);
    const position = cell ? Number(cell.dataset.pos) : ctx.focus;
    // Eine Bewegung ohne gedrueckte Taste beendet das Ziehen, auch wenn das Loslassen ausserhalb unbemerkt blieb.
    if (position !== ctx.focus || !((event.buttons ?? 0) & 1)) drag.move(position, event.buttons ?? 0);
  });
  form.addEventListener('keydown', (event: UiEvent) => {
    const cell = event.target.closest?.('[data-pos]');
    if (!cell) return;
    const position = Number(cell.dataset.pos);
    if (event.key === 'Enter' || event.key === ' ') pointerPainted = false;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key ?? '')) {
      event.preventDefault();
      moveFocus(form, ctx, position, event.key!);
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      paintCell(ctx.cells, position, null);
      select(form, ctx, position);
      renderCell(form, ctx, position);
      renderDetail(form, ctx);
      touch(form, ctx);
    }
  });

  form.addEventListener('click', (event: UiEvent) => {
    const target = event.target;
    const cell = target.closest?.('[data-pos]');
    if (cell) {
      // Die Maus hat schon beim Druecken gemalt; Tippen und Tastatur malen hier.
      if (pointerPainted) { pointerPainted = false; return; }
      paint(form, ctx, Number(cell.dataset.pos));
      return;
    }
    const brush = target.closest?.('[data-brush]');
    if (brush) {
      // Ein Druck auf den Pinsel macht ihn scharf, ein zweiter auf denselben legt ihn weg.
      const value = brush.dataset.brush === 'free' ? null : Number(brush.dataset.brush);
      ctx.painting = !(ctx.painting && ctx.brush === value);
      ctx.brush = value;
      form.querySelectorAll<HTMLElement>('[data-brush]').forEach((item: any) => item.setAttribute('aria-pressed', String(ctx.painting && item === brush)));
      const hint = form.querySelector<HTMLElement>('[data-brush-hint]');
      if (hint) hint.textContent = t(ctx.painting ? 'schedule.rotation.brushHint' : 'schedule.rotation.selectHint');
      return;
    }
    const stack = target.closest?.('[data-stack]');
    if (stack) {
      ctx.stack = !ctx.stack;
      stack.setAttribute('aria-pressed', String(ctx.stack));
      return;
    }
    const card = target.closest?.('[data-template]');
    if (card) {
      const template = templates.find((item) => item.id === card.dataset.template);
      if (template) applyTemplate(form, ctx, template);
      return;
    }
    const step = target.closest?.('[data-length-step]');
    if (step) {
      const { length } = readWindow(form, ctx);
      setLength(form, ctx, Math.max(1, Math.min(MAX_WEEKS, Math.round(length / 7) + Number(step.dataset.lengthStep))) * 7);
      return;
    }
    if (target.closest?.('[data-length-mode]')) {
      const { length } = readWindow(form, ctx);
      // In Wochen: auf volle Wochen aufrunden; in Tagen: dieselbe Zahl, jetzt frei aenderbar.
      if (isWeeks(length)) { showDaysInput(form); form.querySelector<HTMLInputElement>('[name="cycle_length"]')!.focus(); }
      else setLength(form, ctx, Math.ceil(length / 7) * 7);
      return;
    }
    const action = target.closest?.('[data-action]');
    if (action?.dataset.action === 'rotation-copy-open') {
      ctx.copyOpen = !ctx.copyOpen;
      renderDetail(form, ctx);
      form.querySelector<HTMLElement>(ctx.copyOpen ? '[data-copy-target]' : '[data-action="rotation-copy-open"]')?.focus();
    } else if (action?.dataset.action === 'rotation-copy-cancel') {
      ctx.copyOpen = false;
      renderDetail(form, ctx);
      form.querySelector<HTMLElement>('[data-action="rotation-copy-open"]')?.focus();
    } else if (action?.dataset.action === 'rotation-copy-apply') {
      copyDay(form, ctx);
    } else if (action?.dataset.action === 'rotation-add-entry') {
      const position = ctx.selected;
      const current = ctx.cells.get(position) ?? [];
      const unused = state.types.find((type) => !current.some((entry) => Number(entry.shiftTypeId) === Number(type.id))) ?? state.types[0];
      if (!unused) return;
      ctx.cells.set(position, [...current, { shiftTypeId: Number(unused.id), fieldValues: {} }]);
      renderCell(form, ctx, position);
      renderDetail(form, ctx);
      touch(form, ctx);
      form.querySelector<HTMLElement>('[data-entry-row]:last-child [data-entry-type]')?.focus();
    } else if (action?.dataset.action === 'rotation-remove-entry') {
      const index = Number(action.closest('[data-entry-row]')?.dataset.entryRow);
      const position = ctx.selected;
      ctx.cells.set(position, (ctx.cells.get(position) ?? []).filter((_: unknown, i: number) => i !== index));
      renderCell(form, ctx, position);
      renderDetail(form, ctx);
      touch(form, ctx);
      form.querySelector<HTMLElement>('[data-pos="' + position + '"]')?.focus();
    }
  });

  const group = form.querySelector<HTMLElement>('.rotation-chips');
  if (group) {
    wireRadioChips(group, '[data-user]', (chip: HTMLElement) => {
      ctx.userId = Number(chip.dataset.user);
      form.querySelector<HTMLInputElement>('[name="user_id"]')!.value = String(ctx.userId);
    });
  }

  form.addEventListener('change', (event: UiEvent) => {
    const target = event.target;
    if (target.matches?.('[data-entry-type]')) {
      const index = Number(target.closest('[data-entry-row]').dataset.entryRow);
      const entries = [...(ctx.cells.get(ctx.selected) ?? [])];
      // Ein anderer Schichttyp traegt andere Felder: die Werte der Zeile beginnen neu.
      entries[index] = { shiftTypeId: Number(target.value), fieldValues: {} };
      ctx.cells.set(ctx.selected, entries);
      renderCell(form, ctx, ctx.selected);
      renderDetail(form, ctx);
      touch(form, ctx);
      form.querySelectorAll<HTMLElement>('[data-entry-type]')[index]?.focus();
    } else if (['anchor_date', 'valid_from', 'valid_until'].includes(fieldName(target))) {
      if (fieldName(target) !== 'anchor_date') { renderDetail(form, ctx); touch(form, ctx); return; }
      // Wochentags-Vorlagen gelten ab Montag: eine noch unveraenderte, scharfe Vorlage dreht mit dem neuen Beginn mit
      // (Mo-Fr bleibt Mo-Fr); sonst werden nur die Wochentage der Zellen neu beschriftet.
      const armed = form.querySelector<HTMLElement>('[data-template][aria-pressed="true"]');
      const template = armed && templates.find((item) => item.id === armed.dataset.template);
      if (template?.weekBound) applyTemplate(form, ctx, template); else renderCycle(form, ctx);
    }
  });
  form.addEventListener('input', (event: UiEvent) => {
    const target = event.target;
    if (target.matches?.('[data-field-value]')) {
      const index = Number(target.closest('[data-entry-row]').dataset.entryRow);
      const entry = (ctx.cells.get(ctx.selected) ?? [])[index];
      if (!entry) return;
      const value = target.value.trim();
      const next = { ...entry.fieldValues };
      if (value) next[target.dataset.fieldValue] = value; else delete next[target.dataset.fieldValue];
      entry.fieldValues = next;
      syncSignature(form, ctx);
    } else if (target.name === 'cycle_length') {
      const length = Number(target.value);
      if (Number.isInteger(length) && length >= 1 && length <= MAX_CYCLE) renderCycle(form, ctx);
    }
  });
}

// ----------------------------------------------------------------------------- Speichern

/**
 * Speichert den Editor: Anlegen (POST) oder Bearbeiten (PUT) UND die Zyklustage (PUT .../days) mit EINEM
 * "Speichern". Eine aktive Rotation, die eine andere aktive derselben Person ueberschneidet, fragt vorher
 * nach (S-05) - beim Anlegen immer, beim Bearbeiten nur beim Umschalten aus -> an.
 */
export const saveRotation = (event: UiEvent) => submitOnce(event, saveRotationNow);

async function saveRotationNow(event: UiEvent) {
  event.preventDefault();
  const form = event.currentTarget;
  // KEINE BROWSER-BLASEN (Critique R21): das Formular traegt `novalidate`, die Regeln des Markups melden sich am Feld.
  if (reportFieldErrors(constraintErrors(form))) return;
  const ctx = contextByForm.get(form) ?? { cells: new Map() as RotationContext['cells'], userId: null, created: null as any };
  let id = form.dataset.id;
  // Nach einem gelungenen POST kennt `ctx.created` die Rotation auch dann, wenn das anschliessende Neuladen scheiterte.
  const existing: any = id ? (state.patterns.find((item) => Number(item.id) === Number(id)) ?? (ctx.created && Number(ctx.created.id) === Number(id) ? ctx.created : null)) : null;
  if (id && (!existing || !canWrite(existing.user_id))) return;
  const raw = formData(form);
  const data = {
    name: raw.name,
    anchor_date: raw.anchor_date,
    cycle_length: Number(raw.cycle_length),
    valid_from: raw.valid_from || null,
    valid_until: raw.valid_until || null,
    is_active: form.elements.is_active.checked,
  };
  const userId = existing ? existing.user_id : Number(raw.user_id || ctx.userId);
  const days = cellsToDays(ctx.cells, data.cycle_length);
  // VOR der Rueckfrage: confirmOverModal parkt diesen Dialog, und geschlossen wird am Ende nur er (#1997).
  const modalContext = captureModalContext();
  let created: any = null;
  try {
    const needsAsk = data.is_active && (!existing || !existing.is_active);
    if (needsAsk) {
      const overlap = findOverlappingActivePattern(state.patterns, userId, data.valid_from!, data.valid_until!, existing?.id ?? null);
      if (overlap) {
        // confirmOverModal: der Dialog bleibt mit seinen Eingaben stehen; closeOnConfirm: false, weil erst der
        // Erfolgspfad unten schliesst und ein fehlgeschlagener Schreibversuch das Formular noch vorfinden soll.
        const confirmed = await confirmOverModal(
          t('schedule.patternOverlapConfirmTitle', { user: userName(userId) }),
          { confirmLabel: t('schedule.patternOverlapConfirmAction'), detail: t('schedule.patternOverlapConfirmDetail', { name: overlap.name }), closeOnConfirm: false },
        );
        if (!confirmed) return;
      }
    }
    if (!existing) {
      created = (await api.post('/schedule/patterns', { ...data, user_id: userId }))?.data ?? null;
      id = created?.id;
      // Ab hier existiert die Rotation: scheitert das Schreiben der Tage, speichert der Dialog beim naechsten Mal als Bearbeiten.
      if (id != null) {
        form.dataset.id = String(id);
        ctx.created = { id, user_id: userId, cycle_length: data.cycle_length, is_active: data.is_active ? 1 : 0 };
      }
      if (days.length) await api.put(`/schedule/patterns/${id}/days`, { days });
    } else {
      for (const step of patternSaveOrder(existing.cycle_length, data.cycle_length)) {
        if (step === 'pattern') await api.put(`/schedule/patterns/${id}`, data);
        else await api.put(`/schedule/patterns/${id}/days`, { days });
      }
    }
    // Geschrieben ist: erst schliessen, dann neu bauen; refocusAfterRender() holt den Fokus zurueck.
    await closeModal({ force: true, context: modalContext });
    await reloadAfterSave(() => requestReload());
    renderSchedulePage();
    refocusAfterRender();
    showToast(t('schedule.saved'), 'success');
  } catch (error) {
    // Mehrere Schreibvorgaenge, kein gemeinsamer Abschluss: der Dialog bleibt offen (die Eingabe ist nicht
    // verloren), die Seite dahinter zeigt den Stand des Servers.
    showToast(scheduleErrorMessage(error), 'danger');
    try { await requestReload(); renderSchedulePage(); } catch { /* der Toast oben nennt den Fehler */ }
  }
}
