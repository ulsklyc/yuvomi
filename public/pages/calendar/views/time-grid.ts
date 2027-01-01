/**
 * The hour grid shared by week and day: events, all-day row, creating by press.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { vibrate } from '/utils/tactile.ts';
import { t, formatTime } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { hourOffset, scrollGridToNow } from '/utils/time-grid.ts';
import { assignLanes } from '/utils/overlap-lanes.ts';
import { nowFields } from '/shared/timezone.ts';
import { chipAssigneeStack, chipAssigneeTitleSuffix, eventSurfaceStyle } from '../colors.ts';
import { addDays, eventGlyphsHtml, localDate } from '../dates.ts';
import { agendaSegmentKind, eventEndDate, eventLocalCalendarDisplayName, eventsOnDay } from '../filters-model.ts';
import { eventTimeText, gridTimeText, timeRangeForEvent, travelBlockRange } from '../time-text.ts';
import { bandClasses, bandContinuationHtml, bandSpokenWhen, isBandEvent, isMarkerEvent, multiDayPositionText } from '../bands.ts';
import { bandInsetStyle, bandedEventBox, findScheduleEntryByKey, openScheduleEntryDetailModal, scheduleBlockTimeRange } from '../overlays.ts';
import { eventForChip, occurrenceAttr } from '../day-items.ts';
import { openTaskFromCalendar } from '../data.ts';
import { openEventModal } from '../event-form.ts';
import { eventBlockAttrs, openEventDetail } from '../detail.ts';
import { switchToDayView } from '../period-title.ts';
import { focusFirstDayEntry } from './month-keys.ts';
import type { CalendarEvent, CalendarScheduleEntry } from '../state.ts';

/** A free time slot under the pointer: the day, the time, and the column it sits in. */
interface GridSlot {
  date: string;
  time: string;
  col?: HTMLElement;
}

/** A band of an all-day row as bandSegments() (bands.ts) returns it; week and month draw the same shape. */
export interface GridBandSegment {
  ev: CalendarEvent;
  startKey: string;
  endKey: string;
  first: number;
  last: number;
  lane: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** A press on the grid, from the pointer down until it is armed, cancelled or released. */
interface GridPress {
  slot: GridSlot;
  x: number;
  y: number;
  armed: boolean;
  timer: number | null;
  ghost: HTMLElement | null;
}

/** The options of wireTimeGridCreate(); the default `{}` is never used, every caller passes slotAt. */
interface GridOptions {
  slotAt: (e: MouseEvent) => GridSlot | null;
  scroller?: HTMLElement | null;
  onCreate?: (slot: GridSlot) => void;
}

/**
 * Enter/Leertaste in Woche und Tag - fuer jedes Ziel mit role="button" im
 * Raster: Terminblock, Ganztags-Balken, Aufgabe, Schicht, Tageskopf. Vorher
 * nahm der keydown-Listener nur Schichten an; eine Aufgabe in der
 * Ganztags-Zeile war Tab-Stopp und tat auf Enter nichts.
 */
export function handleGridKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const target = (e.target as Element).closest?.<HTMLElement>('[role="button"]');
  if (!target || target !== e.target) return;
  e.preventDefault();
  if (target.matches('[data-action="view-schedule-entry"]')) {
    const entry = findScheduleEntryByKey(target.dataset.scheduleKey!);
    if (entry) openScheduleEntryDetailModal(entry);
    return;
  }
  if (target.matches('.cal-task-chip')) {
    openTaskFromCalendar(target.dataset.taskId!);
    return;
  }
  if (target.matches('.week-view__day-header')) {
    switchToDayView(target.dataset.date!).then(focusFirstDayEntry);
    return;
  }
  if (target.matches('.week-event, .day-event, .allday-event')) {
    const ev = eventForChip(target);
    if (ev) openEventDetail(ev, target);
  }
}

/**
 * Der Hinweis im leeren Tag nennt die Geste, die hier anlegt (Z2): am
 * primaeren Grobzeiger das lange Druecken, sonst den Doppelklick. Hier stand
 * „Tippe auf eine Uhrzeit" - das Versprechen des Einzeltipps, der seit R17
 * nichts mehr anlegt.
 */
export function dayEmptyHintText() {
  const coarse = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(pointer: coarse)').matches;
  return t(coarse ? 'calendar.dayEmptyHintTouch' : 'calendar.dayEmptyHintPointer');
}

const GRID_PRESS_MS = 500;

const GRID_PRESS_SLOP = 10;

/**
 * ANLEGEN IM ZEITRASTER NACH APPLE-MUSTER (R17 Z2, Re-Critique 2026-09-28,
 * A2 P1-1 und die Frage dahinter).
 *
 * Bis hier legte JEDER Klick auf leere Zeit einen Termin an. Gemessen oeffnete
 * damit der natuerlichste Weg, eine Leseansicht zu schliessen - daneben
 * klicken -, das Formular „Neuer Termin" (R16 fing das nur fuer den offenen
 * Popover ab, detail-view.ts). Apples Kalender trennt Lesen und Anlegen: am
 * Mac legt ein DOPPELKLICK auf leere Zeit an, am iPhone ein LANGES DRUECKEN.
 * Ein Einzelklick oder Tipp tut nichts, ausser Offenes zu schliessen. Der
 * sichtbare Weg bleibt „+ Termin" (FAB bzw. angedockte Pille) und das Kuerzel n.
 *
 * WELCHE GESTE, ENTSCHEIDET DER ZEIGER DES KONTAKTS, nicht eine Media Query:
 * ein Touch-Laptop hat beide, und wer mit der Maus doppelklickt, meint etwas
 * anderes als wer mit dem Finger doppeltippt. Maus -> `dblclick`; Finger und
 * Stift -> 500ms Halten (dieselbe Schwelle und derselbe 10px-Spielraum wie der
 * Long-Press der Aufgabenzeilen, tasks.js). Der Doppeltipp legt nicht an: er
 * ist auf dem Telefon Zoom oder Versehen, und zwei Gesten fuer eine Absicht
 * lernt niemand.
 *
 * ABBRUCH, WENN DIE FLAECHE ETWAS ANDERES WILL: mehr als 10px Bewegung (das
 * waagerechte Wischen zwischen Zeitraeumen, utils/period-swipe.ts), ein
 * Scroll des Rasters oder `pointercancel` (der Browser hat die Geste als
 * Scrollen uebernommen) beenden den Druck. Waehrend des Drucks unterdrueckt
 * die Flaeche das Kontextmenue; Textauswahl und iOS-Callout nimmt ihr
 * calendar.css.
 *
 * ANGELEGT WIRD BEIM LOSLASSEN, und das `touchend` wird verworfen: das
 * Formular geht sonst unter dem Finger auf, und der Klick, den der Browser dem
 * Loslassen nachschickt, landete auf dem Hintergrund des neuen Blatts - der
 * schliesst es (components/modal/).
 *
 * WAEHREND DES DRUCKS STEHT EIN PLATZHALTER DER KOMMENDEN STARTZEIT in der
 * Spalte (`.cal-press-ghost`, calendar.css): er blendet ueber die Haltezeit
 * ein, wird an der Schwelle scharf (`is-armed`) und verschwindet mit jedem
 * Abbruch und beim Anlegen. Die Vibration allein war kein Signal - iOS
 * vibriert fuer Webseiten nicht, dort sah man bis zum Loslassen nichts.
 *
 * @param {HTMLElement} surface  Spalten-Traeger (Woche) bzw. Tagesspalte
 * @param {object} opts
 * @param {(e: Event) => ({date: string, time: string, col?: HTMLElement}|null)} opts.slotAt
 *   leere Zeit unter dem Ereignis, `null` auf einem Termin oder Block; `col`
 *   ist die Spalte, in die der Platzhalter des Drucks gehoert
 * @param {HTMLElement|null} [opts.scroller]  der Scrollport des Rasters
 * @param {(slot: {date: string, time: string}) => void} [opts.onCreate]
 */

export function wireTimeGridCreate(surface: HTMLElement, {
  slotAt,
  scroller = null,
  onCreate = (slot) => openEventModal({ mode: 'create', date: slot.date, time: slot.time }),
}: GridOptions = {} as GridOptions) {
  if (!surface) return;
  let press: GridPress | null = null;
  let lastPointer = 'mouse';
  let released = false;
  const clear = () => {
    if (press?.timer) clearTimeout(press.timer);
    press?.ghost?.remove();
    press = null;
  };
  const ghostFor = (slot: GridSlot) => {
    const col = slot.col || surface;
    if (typeof document === 'undefined' || typeof col?.append !== 'function') return null;
    const [hour, minute] = slot.time.split(':').map(Number);
    const ghost = document.createElement('div');
    ghost.className = 'cal-press-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.top = hourOffset(hour * 60 + minute);
    ghost.style.height = hourOffset(60);
    ghost.style.setProperty('--cal-press-ms', `${GRID_PRESS_MS}ms`);
    ghost.textContent = formatTime(slot.time);
    col.append(ghost);
    return ghost;
  };

  surface.addEventListener('pointerdown', (e) => {
    clear();
    released = false;
    lastPointer = e.pointerType || 'mouse';
    if (lastPointer === 'mouse' || e.isPrimary === false) return;
    const slot = slotAt(e);
    if (!slot) return;
    press = { slot, x: e.clientX, y: e.clientY, armed: false, timer: null, ghost: ghostFor(slot) };
    press.timer = setTimeout(() => {
      if (!press) return;
      press.timer = null;
      press.armed = true;
      press.ghost?.classList.add('is-armed');
      vibrate(15);
    }, GRID_PRESS_MS);
  });
  // DER HOVER TOENT DAS BAND, NICHT DIE SPALTE (Critique R22, a3 P3, D20).
  // `:hover` an der Spalte faerbte den ganzen Tag (548 x 960 px) - ein
  // Zeiger ueber 10 Uhr sagte nichts ueber 10 Uhr. Jetzt steht unter dem
  // Zeiger genau die Stunde, die ein Doppelklick anlegt (clickedTime(), wie
  // der Platzhalter des langen Drucks). Nur mit echtem Zeiger; je Frame
  // hoechstens eine Messung.
  const hoverable = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
  let band: HTMLElement | null = null;
  let hoverEvent: MouseEvent | null = null;
  let hoverFrame = 0;
  const hideBand = () => {
    if (hoverFrame) cancelAnimationFrame(hoverFrame);
    hoverFrame = 0;
    hoverEvent = null;
    band?.remove();
  };
  const paintBand = () => {
    hoverFrame = 0;
    const e = hoverEvent;
    hoverEvent = null;
    const slot = e ? slotAt(e) : null;
    if (!slot?.col || typeof document === 'undefined') { band?.remove(); return; }
    if (!band) {
      band = document.createElement('div');
      band.className = 'cal-hover-slot';
      band.setAttribute('aria-hidden', 'true');
      band.style.height = hourOffset(60);
    }
    const [hour, minute] = slot.time.split(':').map(Number);
    const top = hourOffset(hour * 60 + minute);
    if (band.parentElement !== slot.col) slot.col.append(band);
    if (band.style.top !== top) band.style.top = top;
  };
  surface.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > GRID_PRESS_SLOP) clear();
    if (!hoverable || e.pointerType !== 'mouse') return;
    hoverEvent = e;
    if (!hoverFrame) hoverFrame = requestAnimationFrame(paintBand);
  });
  surface.addEventListener('pointerleave', hideBand);
  scroller?.addEventListener('scroll', hideBand, { passive: true });
  surface.addEventListener('pointerup', () => {
    const slot = press?.armed ? press.slot : null;
    clear();
    if (!slot) return;
    released = true;
    onCreate(slot);
  });
  surface.addEventListener('touchend', (e) => {
    if (!released) return;
    released = false;
    if (e.cancelable !== false) e.preventDefault();
  }, { passive: false });
  surface.addEventListener('pointercancel', clear);
  scroller?.addEventListener('scroll', clear, { passive: true });
  surface.addEventListener('contextmenu', (e) => {
    if (press) e.preventDefault();
  });
  surface.addEventListener('dblclick', (e) => {
    if (lastPointer !== 'mouse') return;
    const slot = slotAt(e);
    if (slot) onCreate(slot);
  });
}

/**
 * Setzt einen Zeitraster-Scroller auf die aktuelle Stunde (Woche, Tag) - der
 * geteilte Weg aus utils/time-grid.ts (scrollGridToNow), derselbe wie in der
 * Schichtplan-Uebersicht (R24 S7b). Der Morgen beginnt mit dem fruehesten
 * Termin oder Schichtband (R24 Critique G1 P1-1), die Uhr ist die des Haushalts.
 */
export function scrollToHour(scroll: HTMLElement, body: HTMLElement) {
  scrollGridToNow(scroll, body, { hour: nowFields().hour });
}

/**
 * Die Uhrzeit eines Chips in der Ganztags-Zeile - fuer den Tag, auf dem er
 * steht (#1350, entschieden in D#1081).
 *
 * Ein ZEITGEBUNDENER Termin ab 24 Stunden bleibt in der Ganztags-Zeile
 * (isAllDayLike()), trug dort aber keine Uhrzeit: 14:00 bis 11:00 zwei Tage
 * spaeter sah an allen drei Tagen aus wie drei ganze Tage. Jetzt nennt der
 * Chip am ersten Tag die Startzeit und am letzten die Endzeit, dazwischen
 * nichts.
 *
 * Kein neues Vokabular: dieselbe Frage (agendaSegmentKind()) und dieselbe
 * Antwort (gridTimeText(), also `calendar.spanFrom`/`calendar.spanUntil` ueber
 * formatTime()) wie Agenda und Zeitraster. Damit gilt auch dieselbe
 * Tageszuordnung: ein Ende um exakt 00:00 zieht eventEndDate() auf den Vortag
 * (#804), dort steht dann das "bis".
 *
 * 'all-day' (ein echter Ganztags-Termin hat keine Uhrzeit) und 'middle'
 * bekommen nichts. 'single' ist dort nur eine Markierung mit Uhrzeit (#2501):
 * sie nennt ihren vollen Zeitraum.
 */
function allDayChipTimeText(ev: CalendarEvent, dayStr: string, { suffix = false }: { suffix?: boolean } = {}) {
  const kind = agendaSegmentKind(ev, dayStr);
  return (kind === 'start' || kind === 'end' || kind === 'single') ? eventTimeText(ev, dayStr, { suffix }) : '';
}

/**
 * Das title-Attribut eines Ganztags-Chips, fertig escaped: Titel, die Uhrzeit
 * dieses Tages, Kalender, Zugewiesene. Die Uhrzeit steht auch hier und nicht
 * nur im sichtbaren Text - der Chip hat keine Rolle, Tooltip und
 * zugaenglicher Name kommen aus diesem Attribut und dem Inhalt (#1350).
 */
function allDayChipTitle(ev: CalendarEvent, timeText: string) {
  return [ev.title, timeText, eventLocalCalendarDisplayName(ev)].filter(Boolean).map((part) => esc(part)).join(' · ')
    + chipAssigneeTitleSuffix(ev);
}

/**
 * Die sichtbare Uhrzeit im Ganztags-Chip, oder nichts. Sie steht mit dem Titel
 * in `.allday-event__label`: passt sie neben die Mindestbreite des Titels
 * nicht mehr, faellt sie dort ganz weg statt gekuerzt zu werden (calendar.css).
 * title-Attribut und Detailansicht nennen sie weiter.
 */
function allDayChipTimeHtml(timeText: string) {
  return timeText ? `<small class="allday-event__time">${esc(timeText)}</small>` : '';
}

/**
 * Ein Ganztags-Balken in Woche und Tag - EIN Baustein fuer beide Ansichten
 * (vorher zwei zeichengleiche Kopien). Sichtbar steht die Rasterfassung der
 * Uhrzeit, Tooltip und gesprochener Name tragen die Listenfassung.
 *
 * `reminder` setzt nur die Tagesansicht: dort hat der Balken die volle Breite
 * wie die Zeitbloecke darunter, und die Glocke steht an beiden gleich. Die
 * Woche laesst sie weg (eventGlyphsHtml).
 */
export function renderAllDayEvent(ev: CalendarEvent, dayStr: string, { reminder = false }: { reminder?: boolean } = {}) {
  const timeText = allDayChipTimeText(ev, dayStr);
  // Ein mehrtaegiger Termin ist in der Tagesansicht ein STUECK seines Bands:
  // offene Kante zu den Nachbartagen, im Namen Spanne, „Tag 2 von 3" und
  // „Fortsetzung" ab Tag zwei (Re-Kritik 2026-09-25).
  const segment = isBandEvent(ev)
    ? { continuesBefore: localDate(ev.start_datetime) < dayStr, continuesAfter: eventEndDate(ev) > dayStr }
    : null;
  const spoken = segment
    ? [bandSpokenWhen(ev, { continued: segment.continuesBefore }), multiDayPositionText(ev, dayStr)].filter(Boolean).join(', ')
    : allDayChipTimeText(ev, dayStr, { suffix: true });
  // DER TITEL VOR DEM „WER" (Re-Kritik 2026-09-25, P2): die Zugewiesenen
  // stehen mit Titel und Uhrzeit in EINER umbrechenden Zeile und erscheinen
  // nur, wenn beide daneben GANZ passen - sonst fallen sie in die
  // abgeschnittene zweite Zeile (calendar.css, `.allday-event__line`). Name im
  // title-Attribut und im gesprochenen Namen bleibt.
  const baseClass = isMarkerEvent(ev) ? 'allday-event allday-event--marker' : 'allday-event';
  return `
    <div class="${segment ? bandClasses(baseClass, segment) : baseClass}" data-id="${ev.id}"
         style="${eventSurfaceStyle(ev)}"${eventBlockAttrs(ev, spoken || t('calendar.allDay'), dayStr, { reminder })}${occurrenceAttr(ev)}
         title="${allDayChipTitle(ev, allDayChipTimeText(ev, dayStr, { suffix: true }))}">${segment?.continuesBefore ? bandContinuationHtml('before') : ''}${eventGlyphsHtml(ev, { reminder })}<span class="allday-event__line"><span class="allday-event__label"><span>${esc(ev.title)}</span>${allDayChipTimeHtml(timeText)}</span>${chipAssigneeStack(ev, { size: 14, maxVisible: 2 })}</span>${segment?.continuesAfter ? bandContinuationHtml('after') : ''}</div>`;
}

/**
 * Ein Zeitblock der Woche. DIE TITELZEILE GEHOERT DEM TITEL (Re-Kritik
 * 2026-09-25, P2): die Zugewiesenen standen darin und liessen mobil von
 * „Zahnarzt - Familie" 44 von 112px uebrig. Sie stehen jetzt in der Zeitzeile
 * hinter der Uhrzeit - erscheinen also nur, wo der Block hoch genug fuer die
 * Zeitzeile ist, und nur, wenn sie neben die Uhrzeit passen (calendar.css,
 * `.week-event__time`). Wer zugewiesen ist, sagen title und gesprochener Name.
 */
/**
 * Ein Band der Ganztagszeile in der Woche (Re-Kritik 2026-09-25, P2): EIN
 * Balken ueber die Spalten seiner Tage statt eines Chips je Tag. Er spricht
 * die Grammatik des Ganztags-Balkens (`.allday-event`: Toenung, Tinte 35 %,
 * Kante nur am ECHTEN Anfang) und dessen Zeile Titel-vor-Wer
 * (`.allday-event__line`, Schritt 1): Titel und „ab" am Anfang, das „bis" am
 * Ende des Balkens, wo der Termin endet, die Zugewiesenen dahinter. Alle drei
 * stehen in DERSELBEN umbrechenden Zeile, in der Rangfolge Titel, Uhrzeit,
 * Wer: was neben dem ganzen Titel nicht mehr passt, faellt in die
 * abgeschnittene zweite Zeile, statt den Titel auf zwei Buchstaben zu kuerzen
 * (gemessen mobil: „Te… bis 11:00"). Laeuft er ueber die Woche hinaus, ist die
 * Kante offen und traegt das Fortsetzungszeichen.
 *
 * Ein Knopf wie jeder Block der Woche (role=button, tabindex=0); sein Name
 * nennt die Spanne und bei einem Stueck aus der Vorwoche „Fortsetzung".
 */
export function renderWeekBand(band: GridBandSegment, { marker = false, rowOffset = 0 }: { marker?: boolean; rowOffset?: number } = {}) {
  const { ev, first, last, lane, continuesBefore, continuesAfter, startKey, endKey } = band;
  const from = continuesBefore ? '' : allDayChipTimeText(ev, startKey);
  const until = continuesAfter || agendaSegmentKind(ev, endKey) === 'single' ? '' : allDayChipTimeText(ev, endKey);
  const spoken = bandSpokenWhen(ev, { continued: continuesBefore });
  const baseClass = marker || isMarkerEvent(ev) ? 'allday-event allday-event--marker' : 'allday-event';
  return `
    <div class="${bandClasses(baseClass, band)}" data-id="${ev.id}" data-start="${esc(startKey)}" data-end="${esc(endKey)}"
         style="grid-column:${first + 2} / span ${last - first + 1};grid-row:${lane + 1 + rowOffset};${eventSurfaceStyle(ev)}"${eventBlockAttrs(ev, spoken)}${occurrenceAttr(ev)}
         title="${[ev.title, bandSpokenWhen(ev), eventLocalCalendarDisplayName(ev)].filter(Boolean).map((part) => esc(part)).join(' · ')}${chipAssigneeTitleSuffix(ev)}">${continuesBefore ? bandContinuationHtml('before') : ''}${eventGlyphsHtml(ev)}<span class="allday-event__line"><span class="allday-event__label"><span>${esc(ev.title)}</span>${allDayChipTimeHtml(from)}</span>${until ? `<small class="allday-event__time cal-band__until">${esc(until)}</small>` : ''}${marker || isMarkerEvent(ev) ? '' : chipAssigneeStack(ev, { size: 14, maxVisible: 2 })}</span>${continuesAfter ? bandContinuationHtml('after') : ''}</div>`;
}

/** The next day's events whose travel time begins before midnight, on `dayStr` (#2536). */
export function travelFromNextDay(dayStr: string): CalendarEvent[] {
  const next = addDays(dayStr, 1);
  return eventsOnDay(next).filter((ev) => localDate(ev.start_datetime) === next && !!travelBlockRange(ev, dayStr));
}

/** The read-only travel-time block of an event, in the event's overlap lane (#2536). */
export function renderTravelBlock(
  ev: CalendarEvent,
  layout: { colIndex: number; totalCols: number } | null = null,
  dayStr: string,
  bandLanes = 0,
  variant: 'day' | 'week' = 'week',
): string {
  const travel = travelBlockRange(ev, dayStr);
  if (!travel) return '';
  const top = hourOffset(travel.start);
  const height = hourOffset(travel.end - travel.start);
  const [startPad, totalPad] = variant === 'day' ? [4, 14] : [2, 4];
  const { inset, width } = bandLanes
    ? bandedEventBox(layout, startPad, totalPad)
    : {
      inset: layout ? `calc(${(layout.colIndex / layout.totalCols) * 100}% + ${startPad}px)` : `${startPad}px`,
      width: layout ? `calc(${100 / layout.totalCols}% - ${totalPad}px)` : `calc(100% - ${totalPad}px)`,
    };
  const label = `${t('calendar.travelTime', { minutes: travel.minutes })}: ${ev.title}`;
  const shortLabel = t('settings.calendarDurationMinutes', { count: travel.minutes });
  return `
    <div class="cal-travel-block${travel.clipped ? ' cal-travel-block--clipped' : ''}" data-travel-for="${ev.id}"
         style="top:${top};height:${height};inset-inline-start:${inset};width:${width};${bandInsetStyle(bandLanes)}${eventSurfaceStyle(ev)}"
         role="img" aria-label="${esc(label)}" title="${esc(label)}">
      <span class="cal-travel-block__label" aria-hidden="true">${esc(shortLabel)}</span>
    </div>
  `;
}

export function renderWeekEvent(ev: CalendarEvent, layout: { colIndex: number; totalCols: number } | null = null, dayStr: string | null = null, bandLanes = 0) {
  const { start, end } = timeRangeForEvent(ev, dayStr);
  const duration = Math.max(end - start, 30);

  const top    = hourOffset(start);
  const height = `calc(${hourOffset(duration)} - 2px)`;
  // Beruehrt der Termin eine Schicht, beginnt seine Spalte hinter deren
  // Baendern (`--band-inset`, calendar.css) - E5. Sonst die volle Spalte.
  const { inset, width } = bandLanes
    ? bandedEventBox(layout, 2, 4)
    : {
      inset: layout ? `calc(${(layout.colIndex / layout.totalCols) * 100}% + 2px)` : '2px',
      // Nie `auto`: der Block ist ein Groessen-Container (calendar.css,
      // `container: ev-block / size`) und haette ohne feste Breite keine.
      width: layout ? `calc(${100 / layout.totalCols}% - 4px)` : 'calc(100% - 4px)',
    };

  return `
    <div class="week-event" data-id="${ev.id}"
         style="top:${top};height:${height};inset-inline-start:${inset};width:${width};${bandInsetStyle(bandLanes)}${eventSurfaceStyle(ev)}"
         title="${esc(ev.title)}${chipAssigneeTitleSuffix(ev)}"${eventBlockAttrs(ev, eventTimeText(ev, dayStr), dayStr)}${occurrenceAttr(ev)}>
      <div class="week-event__title">${eventGlyphsHtml(ev)}<span>${esc(ev.title)}</span></div>
      <div class="week-event__time"><span class="week-event__when">${gridTimeText(ev, dayStr)}</span>${chipAssigneeStack(ev, { size: 14, maxVisible: 2 })}</div>
    </div>
  `;
}

// Schichtplan-Gegenstueck zu layoutOverlaps(): dieselbe Gruppenbildung, aber
// ueber scheduleBlockTimeRange() (Zeiten aus shift_type statt aus start/end_datetime),
// mit dem Eintrags-Objekt selbst als Schluessel statt einer ID und NACH ZEIT
// gepackt statt nach Person (siehe assignLanes in utils/overlap-lanes.ts).
// `dayStr` reicht den gerenderten Tag bis in die Spanne durch: der Schwanz
// einer Nachtschicht belegt am Folgetag nur 00:00 bis Endzeit und zieht die
// Ueberlappungs-Gruppe des Abends nicht auf (#3137, wie #1323 bei Terminen).
export function layoutScheduleBlocks(entries: CalendarScheduleEntry[], dayStr: string | null = null) {
  return assignLanes(entries, (entry: CalendarScheduleEntry) => scheduleBlockTimeRange(entry, dayStr), (entry: CalendarScheduleEntry) => entry);
}
