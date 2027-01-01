/**
 * The agenda view with list and detail.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { mountMasterDetail, splitViewDetailHtml } from '/utils/master-detail.ts';
import { beginRowFill, drawRowIcons } from '/utils/row-fill.ts';
import { stagger } from '/utils/stagger.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dayHeading } from '/utils/day-label.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { calState, state } from '../state.ts';
import type { CalendarHoliday, CalendarScheduleEntry, CalendarTask, CalendarWasteOccurrence, CalendarEvent } from '../state.ts';
import { readOnly } from '../constants.ts';
import { addDays, getAgendaRange, localDate, localTime, newEventDate, timeToMinutes } from '../dates.ts';
import { agendaSegmentKind } from '../filters-model.ts';
import { findScheduleEntryByKey, navigateToWasteOccurrence, openScheduleEntryDetailModal, renderScheduleChip, renderWasteChip } from '../overlays.ts';
import { dayGroup, dayGroupIsEmpty, eventForChip, holidayLabelHtml, holidayTitleText, renderTaskRow } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { openEventModal } from '../event-form.ts';
import { openEventDetail, renderAgendaEvent } from '../detail.ts';

// --------------------------------------------------------
// Agenda-Ansicht
// --------------------------------------------------------

/** One day of the agenda as dayGroup() (day-items.ts) builds it. */
interface AgendaDayGroup {
  date: string;
  events: CalendarEvent[];
  tasks: CalendarTask[];
  holidays: CalendarHoliday[];
  schedule: CalendarScheduleEntry[];
  waste: CalendarWasteOccurrence[];
}

/**
 * Wo eine Terminzeile im Tag steht, in Minuten: ganztaegige und durchlaufende
 * zuerst, ein vom Vortag laufender ab Mitternacht, sonst zum Beginn.
 */
function eventRowMinute(ev: CalendarEvent, date: string): number {
  const kind = agendaSegmentKind(ev, date);
  if (kind === 'all-day' || kind === 'middle') return -1;
  return kind === 'end' ? 0 : timeToMinutes(localTime(ev.start_datetime));
}

/**
 * Termine und Aufgaben eines Tages in EINER Folge nach Uhrzeit (#1466),
 * Aufgaben ohne Uhrzeit zuletzt. Das stabile Sortieren laesst bei Gleichstand
 * den Termin vorn und innerhalb einer Art die Ladereihenfolge.
 */
function dayRowsHtml(date: string, events: CalendarEvent[], tasks: CalendarTask[]): string[] {
  return [
    ...events.map((ev) => ({ minute: eventRowMinute(ev, date), html: renderAgendaEvent(ev, date) })),
    ...tasks.map((tk) => ({ minute: tk.due_time ? timeToMinutes(tk.due_time) : 24 * 60, html: renderTaskRow(tk, date) })),
  ].sort((a, b) => a.minute - b.minute).map((row) => row.html);
}

/** A person's entries of one day by their start, whole-day ones first; the persons stay in the order they came. */
export function byPersonAndStart(entries: CalendarScheduleEntry[]): CalendarScheduleEntry[] {
  const persons = [...new Set(entries.map((entry) => entry.user_id))];
  const start = (entry: CalendarScheduleEntry) => (entry.shift_type?.start_time ? timeToMinutes(entry.shift_type.start_time) : -1);
  return [...entries].sort((a, b) => persons.indexOf(a.user_id) - persons.indexOf(b.user_id) || start(a) - start(b));
}

/** Die Zeilen eines Tages ohne Kopf: Nebenebenen, dann Termine (Farbkante) und Aufgaben (Ring). */
export function dayGroupHtml({ date, events, tasks, holidays, schedule, waste }: AgendaDayGroup) {
  const rows = dayRowsHtml(date, events, tasks);
  return `
    ${holidays.length ? `<div class="agenda-holidays">${holidays.map((h) => `
      <div class="agenda-holiday" style="--holi-color:${esc(h.color)}"${h.regions ? ` title="${esc(holidayTitleText(h))}"` : ''}>
        <span class="agenda-holiday__dot"></span>
        ${holidayLabelHtml(h)}
      </div>`).join('')}</div>` : ''}
    ${schedule.length ? `<div class="agenda-holidays">${byPersonAndStart(schedule).map((entry) => renderScheduleChip(entry, 'agenda-holiday')).join('')}</div>` : ''}
    ${waste.length ? `<div class="agenda-holidays">${waste.map((occ) => renderWasteChip(occ, { className: 'agenda-holiday', interactive: true })).join('')}</div>` : ''}
    ${rows.length ? `<div class="row-carrier">${rows.join('')}</div>` : ''}
  `;
}

/**
 * Klick oder Enter/Space auf eine Tageszeile: Aufgabe, Abholung, Termin. Geteilt
 * von Agenda und Telefon-Monat - dieselbe Zeile oeffnet dasselbe Ziel.
 */
export function handleDayRowActivation(e: Event, { keyboard = false }: { keyboard?: boolean } = {}) {
  const taskRow = (e.target as Element).closest<HTMLElement>('.agenda-task');
  if (taskRow) {
    if (keyboard) e.preventDefault();
    openTaskFromCalendar(taskRow.dataset.taskId!);
    return;
  }
  const wasteEl = (e.target as Element).closest<HTMLElement>('.waste-occurrence-chip');
  if (wasteEl) {
    if (keyboard) e.preventDefault();
    navigateToWasteOccurrence(wasteEl.dataset.deepLink!);
    return;
  }
  // A school day's chip opens its lessons.
  const dayEl = (e.target as Element).closest<HTMLElement>('[data-action="view-schedule-entry"]');
  if (dayEl) {
    if (keyboard) e.preventDefault();
    const entry = findScheduleEntryByKey(dayEl.dataset.scheduleKey!);
    if (entry) openScheduleEntryDetailModal(entry);
    return;
  }
  const evEl = (e.target as Element).closest<HTMLElement>('.agenda-event');
  if (!evEl) return;
  if (keyboard) e.preventDefault();
  // In der Agenda entscheidet der Baustein: ab der Schwelle waehlt die Zeile
  // aus (Detailspalte), darunter oeffnet sie wie bisher (openNarrow).
  finishAgendaDetail();
  if (calState._agendaMd && evEl.dataset.mdId) { calState._agendaMd.open(evEl.dataset.mdId, evEl); return; }
  const ev = eventForChip(evEl);
  if (ev) openEventDetail(ev, evEl);
}

/** An agenda whose detail column still waits for its frame (`staged`). */
let pendingDetail: HTMLElement | null = null;

/** Mounts the detail column that waits, at once: its frame has come, or a row was chosen. */
export function finishAgendaDetail() {
  const container = pendingDetail;
  pendingDetail = null;
  const empty = container?.querySelector<HTMLElement>('.calendar-agenda-split [data-md-empty]');
  if (!container?.isConnected || !empty) return;
  empty.hidden = false;
  mountAgendaDetail(container);
}

/** Der Termin zu einer Auswahl-ID, bevorzugt das Vorkommen an diesem Tag. */
export function eventForAgendaMdId(mdId: string | null | undefined): CalendarEvent | null {
  const m = /^(\d+)(?:\.(\d{4}-\d{2}-\d{2}))?$/.exec(String(mdId ?? ''));
  if (!m) return null;
  const id = Number(m[1]);
  const matches = state.events.filter((x) => x.id === id);
  return matches.find((x) => m[2] && localDate(x.start_datetime) === m[2]) ?? matches[0] ?? null;
}

/** Die Agenda wird verlassen (andere Ansicht): die Auswahl geht mit, ohne Geschichte. */
export function dropAgendaSelection() {
  pendingDetail = null;
  if (!calState._agendaMd) return;
  const md = calState._agendaMd;
  calState._agendaMd = null;
  if (md.selectedId() != null) md.clear({ history: 'replace' });
  md.destroy();
}

/** Zeichnet den Termin der Auswahl in die Detailspalte. `false`: es gibt ihn nicht. */
export function showAgendaDetail(id: string, body: HTMLElement): false | undefined {
  const ev = eventForAgendaMdId(id);
  delete body.dataset.shownEvent;
  if (!ev || ev.housekeeping_visit_id) return false;
  // Die Spalte nennt ihr Vorkommen: faellt die Auswahl auf ein anderes derselben
  // Serie zurueck, wandert der Fokus nicht auf dessen "Loeschen" mit (keep-place.ts, #3937).
  body.dataset.shownEvent = `${ev.id}.${ev.start_datetime}`;
  // Nicht abwarten: die Erinnerungen kommen nach (openEventDetail), die
  // Spalte gehoert sofort dem Termin.
  openEventDetail(ev, null, { pane: body });
  return undefined;
}

/**
 * Haengt Liste + Detail an die gerade gebaute Agenda. Ein reiner Zahl-Link
 * (`?open=12`, globale Suche) loest der Kalender wie bisher selbst ein
 * (render(): Vorkommen am Zieltag) - der Baustein beansprucht nur seine
 * eigene Form `<id>.<Tag>`.
 */
function mountAgendaDetail(container: HTMLElement) {
  const root = container.querySelector<HTMLElement>('.calendar-agenda-split');
  calState._agendaMd?.destroy();
  calState._agendaMd = null;
  if (!root) return;
  const open = new URLSearchParams(location.search).get('open');
  calState._agendaMd = mountMasterDetail({
    root,
    // Die Schwelle von `module-surface` (layout.css): darunter nie eine Spalte.
    splitMedia: '(min-width: 65rem)',
    claimInitial: !(open && /^\d+$/.test(open)),
    renderDetail: showAgendaDetail,
    openNarrow: (id, trigger) => {
      const ev = eventForAgendaMdId(id);
      if (ev) openEventDetail(ev, trigger ?? null);
    },
  });
}

/**
 * DER TAGESKOPF DER AGENDA IN WORTEN (Critique R18, 2026-10-07). Dort stand
 * "08.10.2026 Donnerstag" - das Datum als Zahl vor seinem Wochentag, und
 * "heute" nur als Farbe. Jetzt fuehrt das relative Wort, wo es eines gibt
 * ("Heute", "Morgen", "Gestern"), dahinter Wochentag und Datum; die anderen
 * Tage nennen nur diese ("Samstag, 24. Oktober"). Aus `dayHeading`
 * (utils/day-label.ts): Arithmetik auf dem Key, kein Date aus dem Key.
 * Die beiden Spannen behalten ihre Klassen - vorn steht, was fuehrt.
 */
export function agendaDayHeadHtml(dayKey: string) {
  const { relative, full } = dayHeading(dayKey);
  return relative
    ? `<span class="agenda-day__date">${esc(relative)}</span>
              <span class="agenda-day__weekday">${esc(full)}</span>`
    : `<span class="agenda-day__date">${esc(full)}</span>`;
}

function agendaDayHtml(group: AgendaDayGroup) {
  return `
          <div class="agenda-day">
            <!-- Tageskopf als echte Ueberschrift (Critique 2026-08-10):
                 /calendar hatte genau EIN h-Element im ganzen Dokument. -->
            <h2 class="agenda-day__header ${group.date === state.today ? 'agenda-day__header--today' : ''}">
              ${agendaDayHeadHtml(group.date)}
            </h2>
            ${dayGroupHtml(group)}
            ${dayGroupIsEmpty(group) ? `<p class="agenda-day__empty">${t('calendar.agendaDayEmpty')}</p>` : ''}
          </div>`;
}

function agendaFillWanted() {
  if (calState._renderedView === 'agenda') return false;
  return !new URLSearchParams(globalThis.location?.search ?? '').get('open');
}

export function renderAgendaView(container: HTMLElement, { staged = false }: { staged?: boolean } = {}) {
  const { from, to } = getAgendaRange(state.cursor!);
  const days = Array.from({ length: 31 }, (_, i) => addDays(from, i));

  /* HEUTE WIRD NICHT STILL UEBERSPRUNGEN.
   *
   * Die Agenda listet nur Tage, an denen etwas steht - richtig fuer die
   * naechsten Wochen, falsch fuer den ersten. Der Kopf kuendigt „Ab
   * 28.08.2026" an, und die erste Zeile war der 29.: der Tag, nach dem
   * gefragt wird, fehlte genau dann, wenn die Antwort „nichts" lautet - und
   * ein fehlender Tag sieht aus wie ein Ladefehler, nicht wie ein freier Tag.
   * Die CSS-Regel `agenda-day__header--today` gab es laengst, sie konnte nur
   * nie feuern.
   *
   * NUR HEUTE, und nur wenn heute im Bereich liegt. Jeder leere Tag als Zeile
   * waere eine Liste aus Leere; „heute" ist der eine Tag, dessen Abwesenheit
   * eine Frage offen laesst. */
  const todayInRange = state.today >= from && state.today <= to;

  const groups = days
    .map(dayGroup)
    .filter((g) => !dayGroupIsEmpty(g) || (todayInRange && g.date === state.today));

  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="split-view calendar-agenda-split">
    <div class="agenda-view page-scrollport split-view__list" data-scroll-port="calendar-agenda" id="agenda-view"></div>
    ${splitViewDetailHtml({
      id: 'calendar',
      label: t('calendar.detailPaneLabel'),
      empty: { icon: 'calendar', title: t('calendar.pickOne'), hint: t('calendar.pickOneHint') },
    })}
    </div>
  `);

  const agenda = container.querySelector<HTMLElement>('#agenda-view')!;
  // ERST DIE TAGE IM BILD, DER REST IN HAPPEN (R23 S11; utils/row-fill.ts wie
  // Aufgaben und Einkauf). Der Wechsel in die Agenda hielt das alte Bild
  // 205 ms (1440, 4x CPU): 31 Tage Markup parsen und stylen, obwohl das Bild
  // fuenf zeigt. Die Einheit ist der TAG: sein Platzhalter hat die Schaetzhoehe,
  // die `content-visibility` ohnehin fuer Tage ausser Sicht annimmt
  // (calendar.css) - der Bildlauf ist vom ersten Bild an derselbe. Nur beim
  // WECHSEL in die Agenda und ohne Sprungziel (`?open=` sucht seine Zeile
  // sofort); ein Neuzeichnen in der Agenda zeichnet ganz.
  const fill = beginRowFill(agenda, { progressive: agendaFillWanted() });
  agenda.insertAdjacentHTML('beforeend', groups.length === 0
    ? emptyStateHTML({
      icon: 'calendar-plus',
      title: t('calendar.agendaEmpty'),
      action: readOnly() ? undefined : { tone: 'secondary', label: t('calendar.newEvent'), attrs: { id: 'agenda-empty-cta' } },
    })
    : fill.rows(groups, agendaDayHtml));
  fill.start({ onRows: drawRowIcons });

  stagger(container.querySelectorAll<HTMLElement>('.agenda-event, .agenda-task'), { host: container });

  agenda.addEventListener('click', (e) => {
    if ((e.target as Element).closest('#agenda-empty-cta')) {
      openEventModal({ mode: 'create', date: newEventDate() });
      return;
    }
    handleDayRowActivation(e);
  });

  // Tastaturaktivierung der als role="button" ausgezeichneten Zeilen (Enter/Space).
  agenda.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    // Enter auf der schon gewaehlten Zeile gehoert dem Baustein (fokussiert
    // das Detail); ein zweites Oeffnen hier waere dieselbe Geste doppelt.
    if (e.defaultPrevented) return;
    handleDayRowActivation(e, { keyboard: true });
  });

  pendingDetail = staged ? container : null;
  if (!staged) { mountAgendaDetail(container); return; }
  // "Pick an entry" would flash for a frame before the first entry is picked.
  container.querySelector<HTMLElement>('[data-md-empty]')!.hidden = true;
}
