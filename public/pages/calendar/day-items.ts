/**
 * What stands on a day besides events: tasks and holidays, and the shared row attributes.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t, formatTime } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { withTimeSuffix } from '/utils/date-format.ts';
import { calendarMetaIconHtml } from './dates.ts';
import { state } from './state.ts';
import type { CalendarEvent, CalendarHoliday, CalendarScheduleEntry, CalendarTask, CalendarTaskPriority, CalendarWasteOccurrence } from './state.ts';
import { _dayIndex, eventsOnDay, passesPersonFilters } from './filters-model.ts';
import { scheduleEntriesOnDay, wasteOccurrencesOnDay } from './overlays.ts';

/**
 * Filtert Tasks: nur open/in_progress mit due_date werden angezeigt.
 * Abgelegte bleiben draußen - der Server liefert sie hier ohnehin nicht mehr mit
 * (#688), die Prüfung steht als Rückfalllinie für vorgefüllte Listen.
 */
export function filterTasksForCalendar(tasks: CalendarTask[]): CalendarTask[] {
  return tasks.filter(
    // Routines stay out of the calendar (#1713): they have their own tab in Tasks.
    (t) => t.due_date && t.status !== 'done' && !t.archived_at && !t.is_routine
  );
}

/** Tasks, die an einem bestimmten Tag fällig sind. */
export function tasksOnDay(dateStr: string): CalendarTask[] {
  if (!state.layerTasks) return [];
  const list = _dayIndex.active
    ? (_dayIndex.tasks.get(dateStr) ?? [])
    : state.tasks.filter((t) => t.due_date === dateStr);
  return list.filter(passesPersonFilters);
}

/** Holiday entries that overlap a given date (respects layer toggles). */
export function holidaysOnDay(dateStr: string): CalendarHoliday[] {
  if (!state.holidays?.length) return [];
  return state.holidays.filter((h) => {
    if (h.start_date > dateStr || h.end_date < dateStr) return false;
    if (h.type === 'public' && !state.layerHolidays) return false;
    if (h.type === 'school' && !state.layerSchool)   return false;
    return true;
  });
}

/** Plain-text label for tooltips and accessible names; unchanged when a single region is configured. */
export function holidayTitleText(h: CalendarHoliday): string {
  return h.regions?.length ? `${h.name} (${h.regions.join(', ')})` : h.name;
}

/** Markup inside a holiday band: one region code stands before the name, where truncation spares it; several follow the name. */
export function holidayLabelHtml(h: CalendarHoliday): string {
  if (h.regions?.length !== 1) return `<span>${esc(holidayTitleText(h))}</span>`;
  return `<span class="cal-holiday__region">${esc(h.regions[0])}</span><span>${esc(h.name)}</span>`;
}

/** Rendert einen read-only Task-Chip für Kalenderansichten. In der Monatsansicht
 *  (interactive:false) ist die Tageszelle selbst der Drill-in-Button; die Chips
 *  sind dort nur visuelles Signal und dürfen kein eigenes role/tabindex tragen -
 *  sonst entsteht ein fokussierbarer Button im Zellen-Button (Audit P1).
 *  icon:false lässt das Zeichen weg: die Monats-Bars sind nach Kanon
 *  icon-frei, Woche/Tag behalten es als Termin/Aufgabe-Unterscheidung (die
 *  Liste zeigt Zeilen, renderTaskRow).
 *  DAS ZEICHEN IST DER OFFENE RING (R23, Critique G1): hier stand
 *  `check-square`, ein abgehaktes Kaestchen - eine offene Aufgabe sah im
 *  Kalender erledigt aus. Der Kalender zeigt nur offene Aufgaben, also traegt
 *  der Chip das Zeichen, das die Aufgabenliste fuer "offen" fuehrt: den leeren
 *  Ring (`.check-ring`, D7). */
const TASK_PRIORITY_KEYS: Partial<Record<CalendarTaskPriority, string>> = {
  urgent: 'tasks.priorityUrgent', high: 'tasks.priorityHigh',
  medium: 'tasks.priorityMedium', low: 'tasks.priorityLow',
};

/**
 * Der zugaengliche Name einer Aufgabe im Kalender: Titel, Prioritaet, Uhrzeit.
 * Die Prioritaet stand nur im Punkt, und der ist `aria-hidden` - ein
 * Screenreader hoerte „Aufgabe: Steuererklaerung" und nie „dringend". „Ohne"
 * sagt nichts, wie der Punkt auch keinen zeigt.
 */
export function taskChipAriaLabel(task: CalendarTask): string {
  const priority = TASK_PRIORITY_KEYS[task.priority];
  return [
    t('calendar.taskChipAriaLabel', { title: task.title }),
    priority ? `${t('tasks.priorityLabel')}: ${t(priority)}` : '',
    taskTimeLabel(task),
  ].filter(Boolean).join(', ');
}

/**
 * Die Faelligkeit einer Aufgabe im Zeitformat der Region (#2018): der Chip
 * zeigte `due_time` roh und damit auch im 12-Stunden-Format „14:30". Reine
 * Wanduhrzeit: formatTime faengt sie vor jeder Zonenrechnung ab.
 */
function taskTimeLabel(task: CalendarTask): string {
  return task.due_time ? formatTime(String(task.due_time).slice(0, 5)) : '';
}

export function renderTaskChip(task: CalendarTask, { interactive = true, icon = true }: { interactive?: boolean; icon?: boolean } = {}): string {
  const priority = task.priority || 'none';
  const label    = esc(task.title);
  const time     = taskTimeLabel(task);
  const timeStr  = time ? ` · ${time}` : '';
  const button   = interactive
    ? ` role="button" tabindex="0" aria-label="${esc(taskChipAriaLabel(task))}"`
    : '';
  // Die Prioritaet steht als Rangmarke im Punkt (list-row.css), nicht mehr als
  // getoentes Feld mit getoenter Schrift: dieselbe Stufe, die die Aufgabenliste
  // seit v2.23.0 so zeigt. „Ohne" bekommt keinen Punkt - eine Marke fuer eine
  // Abwesenheit waere eine fuenfte Stufe.
  const dot = priority !== 'none'
    ? `<span class="priority-dot priority-dot--${priority}" aria-hidden="true"></span>`
    : '';
  return `<div class="cal-task-chip cal-task-chip--${priority}"
               data-task-id="${task.id}"${button}
               title="${label}${esc(timeStr)}">
    ${icon ? '<i data-lucide="circle" class="icon-sm" aria-hidden="true"></i>' : ''}
    ${dot}
    <span>${label}${esc(timeStr)}</span>
  </div>`;
}

/**
 * Die Zeile einer Aufgabe in Agenda und Tagesliste (#1466): dieselbe Zeile wie
 * ein Termin, mit dem offenen Ring an der Stelle der Farbkante. Der Ring ist
 * ein Zeichen (`--static`, fuer Screenreader stumm) und kein Haekchen - ein
 * Tipp irgendwo auf die Zeile oeffnet die Aufgabe.
 */
export function renderTaskRow(task: CalendarTask, day: string): string {
  const priority = task.priority || 'none';
  const time = taskTimeLabel(task);
  return `
    <div class="list-row agenda-task" data-task-id="${task.id}" data-date="${esc(day)}" role="button" tabindex="0" aria-label="${esc(taskChipAriaLabel(task))}">
      <span class="check-ring check-ring--static agenda-task__glyph" aria-hidden="true"></span>
      <div class="agenda-task__body">
        <div class="agenda-event__title">${priority !== 'none' ? `<span class="priority-dot priority-dot--${priority}" aria-hidden="true"></span>` : ''}<span>${esc(task.title)}</span></div>
        ${time ? `<div class="agenda-event__meta"><span class="calendar-meta-item calendar-meta-item--time">${calendarMetaIconHtml('clock')}<span>${esc(withTimeSuffix(time))}</span></span></div>` : ''}
      </div>
    </div>
  `;
}

/** What stands on one day: the rows the agenda and the phone month list show. */
export interface DayGroup {
  date: string;
  events: CalendarEvent[];
  tasks: CalendarTask[];
  holidays: CalendarHoliday[];
  schedule: CalendarScheduleEntry[];
  waste: CalendarWasteOccurrence[];
}

/**
 * Was an einem Tag steht - Termine, Aufgaben und die drei Nebenebenen. EIN
 * Baustein fuer die Agenda und die Tagesliste des Telefon-Monats, damit beide
 * dieselbe Zeile zeigen (Critique 2026-09-24, P2).
 */
export function dayGroup(date: string): DayGroup {
  return {
    date,
    events:   eventsOnDay(date),
    tasks:    tasksOnDay(date),
    holidays: holidaysOnDay(date),
    schedule: scheduleEntriesOnDay(date),
    waste:    wasteOccurrencesOnDay(date),
  };
}

export function dayGroupIsEmpty({ events, tasks, holidays, schedule, waste }: Omit<DayGroup, 'date'>): boolean {
  return !events.length && !tasks.length && !holidays.length && !schedule.length && !waste.length;
}

/**
 * Die Auswahl-ID einer Agenda-Zeile: Termin UND Tag (`<id>.<YYYY-MM-DD>`).
 * Ein Serientermin und ein mehrtaegiger Termin stehen mit derselben id an
 * mehreren Tagen; mit der id allein fuehrten die Pfeiltasten von der zweiten
 * Zeile einer Serie zurueck zur ersten (der Baustein findet die ERSTE Zeile
 * zu einer ID). Ein Punkt statt eines Doppelpunkts: die Adresse traegt ihn
 * unkodiert, und die id ist eine Zahl. Haushaltshilfe-Besuche bekommen keine
 * - sie oeffnen ihr eigenes Modul, eine Vorwahl darf dorthin nicht fuehren.
 */
/** Die gewaehlte Zeile der Agenda neben der Detailspalte (utils/master-detail.ts). */
export const AGENDA_SELECTED_ROW = '[data-md-id][aria-current="true"], [data-md-id] [aria-current="true"]';

export function agendaMdId(ev: CalendarEvent, day: string): string | null {
  if (ev?.housekeeping_visit_id) return null;
  return `${ev.id}.${day}`;
}

export function agendaMdIdAttr(ev: CalendarEvent, day: string): string {
  const id = agendaMdId(ev, day);
  return id ? ` data-md-id="${esc(id)}"` : '';
}

/**
 * WELCHES VORKOMMEN EIN CHIP MEINT, STEHT AM CHIP (#1607).
 *
 * Die Vorkommen einer Serie tragen alle die id ihrer Stammzeile - der Server
 * expandiert per `{ ...event }`. Monat, Woche und Tag suchten den angetippten
 * Termin trotzdem nur ueber `data-id` und bekamen das ERSTE geladene Vorkommen:
 * bei einer taeglichen Serie den Randtag des Ladefensters (`fetchWindow`, ein
 * Tag vor dem sichtbaren Bereich). Detailansicht, Editor und „nur dieser
 * Termin" (Speichern wie Loeschen) arbeiteten dann an diesem Tag statt am
 * angetippten.
 *
 * Der Beginn ist die Identitaet: zwei Vorkommen derselben Serie beginnen nie
 * im selben Augenblick. Er steht unveraendert am Chip und wird unveraendert
 * verglichen - keine Umrechnung in einen Tag, also auch keine Zone, die
 * danebenliegen kann. Ein mehrtaegiges Vorkommen traegt auf jedem seiner
 * Stuecke denselben Beginn.
 */
export function occurrenceAttr(ev: CalendarEvent | null | undefined): string {
  return ` data-occurrence="${esc(ev?.start_datetime ?? '')}"`;
}

/**
 * Der Termin zu einem Chip. Passt kein Beginn (ein Chip ohne das Attribut),
 * gilt die id nur, wenn sie EINDEUTIG ist: lieber oeffnet ein Klick nichts,
 * als dass er ein anderes Vorkommen zum Bearbeiten oder Loeschen anbietet.
 */
export function eventForChip(el: HTMLElement | null | undefined, events: CalendarEvent[] = state.events): CalendarEvent | null {
  const id = parseInt(el?.dataset?.id!, 10);
  const matches = events.filter((x) => x.id === id);
  const start = el?.dataset?.occurrence;
  if (start !== undefined) {
    const hit = matches.find((x) => (x.start_datetime ?? '') === start);
    if (hit) return hit;
  }
  return matches.length === 1 ? matches[0] : null;
}
