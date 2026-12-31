/**
 * The month view: grid, cells, bands, and activating a day.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { weekdayOrder, isWeekendKey } from '/shared/date.ts';
import { getReadableTextColor } from '/utils/color.ts';
import { calHooks, calState, state } from '../state.ts';
import type { CalendarEvent, CalendarHoliday, CalendarScheduleEntry, CalendarTask, CalendarWasteOccurrence } from '../state.ts';
import { DAY_NAMES_LONG, DAY_NAMES_SHORT } from '../constants.ts';
import { chipAssigneeLabel, chipAssigneeTitleSuffix, chipPersonMarks, eventSurfaceStyle } from '../colors.ts';
import { addDays, dayHeadingText, eventGlyphsHtml, isMonthSplit, isProviderCancelled, monthDayTapAction, monthGridSpan } from '../dates.ts';
import { eventLocalCalendarDisplayName, eventsOnDay } from '../filters-model.ts';
import { bandClasses, bandContinuationHtml, bandSegments, bandSpokenWhen, isMarkerEvent, markerBandSegments, multiDayPositionText } from '../bands.ts';
import { monthShiftMarksHtml, navigateToWasteOccurrence, renderWasteChip, scheduleEntriesOnDay, scheduleEntryLabel, wasteOccurrencesOnDay } from '../overlays.ts';
import { eventForChip, holidayLabelHtml, holidayTitleText, holidaysOnDay, occurrenceAttr, renderTaskChip, tasksOnDay } from '../day-items.ts';
import { openTaskFromCalendar, reloadForView } from '../data.ts';
import { openEventDetail } from '../detail.ts';
import { getRowWeekNumber, switchToDayView, syncTodayButton, updateLabel } from '../period-title.ts';
import { announceMonthDay, focusFirstDayEntry, focusMonthCell, monthGridKeyTarget, monthRovingDate } from './month-keys.ts';
import { closeCalendarSearch } from '../search.ts';
import { MONTH_DAY_MAX_CHIPS, scheduleMonthFit } from './month-fit.ts';
import { monthListHtml, renderMonthList, syncMonthCollapse, wireMonthList } from './month-list.ts';
import type { GridBandSegment } from './time-grid.ts';

// --------------------------------------------------------
// Monatsansicht
// --------------------------------------------------------

/**
 * DER MONAT AM TELEFON IST GETEILT: RASTER OBEN, DER GEWÄHLTE TAG DARUNTER
 * (Critique 2026-09-24, P2).
 *
 * Vorher war er ein Punkteraster, und ein Tipp auf einen Tag sprang in die
 * Tagesansicht - um zu lesen, was am Dienstag steht, verliess man den Monat.
 * Die Messlatte (Apple Kalender „Liste", Fantastical, Outlook) trennt die zwei
 * Fragen: das Raster sagt, WO etwas ist, die Liste sagt, WAS. Ein Tipp WÄHLT
 * deshalb den Tag (`state.cursor` ist der gewählte Tag), und in die
 * Tagesansicht führt der Kopf der Liste.
 *
 * Die Liste spricht die Zeilensprache der Agenda (`dayGroupHtml`, dieselben
 * Zeilen, dieselben Handler) - eine dritte Termindarstellung wäre die fünfte
 * Mundart, gegen die Schritt 4 der Critique antritt.
 *
 * Auf dem Desktop bleibt der Monat, was er ist: Balken im Raster, Klick auf
 * einen Tag öffnet ihn. Welche Fassung gilt, entscheidet die Breite beim
 * Zeichnen; ein Drehen über die Schwelle zeichnet neu (`_monthSplitQuery`).
 */
export function renderMonthView(container: HTMLElement) {
  const split = isMonthSplit();
  const { from, weeks } = monthGridSpan(state.cursor!);
  const month = new Date(state.cursor + 'T00:00:00').getMonth();

  const days = Array.from({ length: weeks * 7 }, (_, i) => {
    const date = addDays(from, i);
    return { date, inMonth: new Date(date + 'T00:00:00').getMonth() === month };
  });
  const selWeek = Math.floor(days.findIndex((d) => d.date === state.cursor) / 7);

  // KW-Spalte (#2878) nur im ungeteilten Monat: am Telefon gehoert die Breite
  // den sieben Tagen.
  const weekNumbers = !split;

  const focusDate = monthRovingDate(days.map((d) => d.date), days.find((d) => d.inMonth)?.date);

  container.replaceChildren();
  // EIN ARIA-GRID MIT EINEM TAB-STOPP (Critique 2026-09-24, P1). Vorher war
  // jede der 35-42 Zellen ein eigener role="button"-Tab-Stopp ohne Pfeiltasten.
  // Jetzt: role=grid an der Monatsflaeche, die Wochentagsleiste als Kopfzeile,
  // je Woche eine role=row, der Tag als gridcell mit roving tabindex - die
  // Pfeile bewegen den Tag, Tab verlaesst das Raster (wireMonthGridKeys).
  container.insertAdjacentHTML('beforeend', `
    <div class="${monthViewClasses(state.monthTitles, { split, collapsed: split && calState._monthCollapsed, weekNumbers })}" style="--month-weeks:${weeks}"
         role="grid" aria-labelledby="cal-label" aria-readonly="true">
      <div class="month-weekdays" role="row">
        ${weekNumbers ? `<div class="month-weekday" role="columnheader"><span class="sr-only">${t('calendar.viewWeek')}</span></div>` : ''}
        ${weekdayOrder(state.weekStart).map((idx) => `<div class="month-weekday" role="columnheader" aria-label="${esc(DAY_NAMES_LONG()[idx])}">${DAY_NAMES_SHORT()[idx]}</div>`).join('')}
      </div>
      <div class="month-grid${split ? '' : ' page-scrollport'}" data-scroll-port="calendar-month" id="month-grid" role="rowgroup">
        ${Array.from({ length: weeks }, (_, w) => {
          const week = days.slice(w * 7, w * 7 + 7);
          // Baender nur am Desktop: am Telefon sagt der Punkt je Tag „hier ist
          // etwas", und die Tagesliste darunter nennt „Tag 2 von 3".
          const weekDates = week.map((d) => d.date);
          const band = split ? null : bandSegments(weekDates);
          const markers = markerBandSegments(weekDates);
          const rowClasses = [
            'month-grid__row',
            band?.laneCount ? 'month-grid__row--bands' : '',
            !split && markers.laneCount ? 'month-grid__row--markers' : '',
          ].filter(Boolean).join(' ');
          const rowStyle = !split && markers.laneCount ? ` style="--marker-lanes:${markers.laneCount}"` : '';
          return `
        <div class="${rowClasses}"${rowStyle} role="row">
          ${weekNumbers ? monthWeekNumberHtml(week[0].date) : ''}
          ${week.map(({ date, inMonth }, i) => renderMonthDay(date, inMonth, {
            selected: split && date === state.cursor,
            selWeek:  split && w === selWeek,
            split,
            focusable: date === focusDate,
            band: band ? { depth: band.depth[i], events: band.events } : null,
            // Unter einem Band zaehlen die Spuren der ZEILE: die Baenderschicht
            // beginnt unter allen Markerspuren der Woche, nicht nur denen des Tages.
            markers: { depth: band?.depth[i] ? markers.laneCount : markers.depth[i], events: markers.events },
          })).join('')}
          ${!split && markers.laneCount ? monthMarkersHtml(markers, week.map((d) => d.inMonth)) : ''}
          ${band?.laneCount ? monthBandsHtml(band, week.map((d) => d.inMonth)) : ''}
        </div>`;
        }).join('')}
      </div>
    </div>
    ${split ? monthListHtml() : ''}
  `);

  const grid = container.querySelector<HTMLElement>('#month-grid')!;
  grid.addEventListener('click', (e) => {
    // Ein Band liegt UEBER den Zellen (`.month-bands`), nicht in einer: es
    // oeffnet seinen Termin, wie ein Chip in der Zelle.
    const bandEl = (e.target as Element).closest<HTMLElement>('.month-bands .cal-band, .month-markers .cal-marker-band');
    if (bandEl) {
      const ev = eventForChip(bandEl);
      if (ev) openEventDetail(ev, bandEl);
      return;
    }
    const dayEl = (e.target as Element).closest<HTMLElement>('.month-day');
    if (!dayEl) return;

    // Mobil ist die ganze Zelle EIN Ziel, und das bleibt es auch mit
    // Titelzeilen. DER GRUND IST DIE TAP-GROESSE, nicht die Chip-Form: eine
    // 13px hohe Titelzeile ist genauso weit unter den 44px, die ein Ziel am
    // Finger braucht, wie es der 10px-Punkt war. Was das Ziel TUT, sagt
    // monthDayTapAction(): am Telefon wählen, auf dem Desktop in den Tag.
    // Desktop behält die feinere Interaktion: Chip -> Ziel, Zelle -> Tag.
    if (!split) {
      const taskChip = (e.target as Element).closest<HTMLElement>('.cal-task-chip');
      if (taskChip) {
        e.stopPropagation();
        openTaskFromCalendar(taskChip.dataset.taskId!);
        return;
      }
      const evEl = (e.target as Element).closest<HTMLElement>('.month-day__event');
      if (evEl) {
        e.stopPropagation();
        const ev = eventForChip(evEl);
        if (ev) openEventDetail(ev, evEl);
        return;
      }
      const wasteEl = (e.target as Element).closest<HTMLElement>('.waste-occurrence-chip');
      if (wasteEl) {
        e.stopPropagation();
        navigateToWasteOccurrence(wasteEl.dataset.deepLink!);
        return;
      }
    }
    activateMonthDay(dayEl.dataset.date!, { split });
  });

  wireMonthGridKeys(grid, { split });

  if (split) wireMonthList(container.querySelector<HTMLElement>('.month-view')!, container.querySelector<HTMLElement>('#month-list')!);

  // Sichtbare Kapazität je Zelle aus der realen Höhe ableiten und bei Viewport-
  // Änderungen (Fenster-Resize, Sidebar-Toggle) neu rechnen (Audit P2). Der
  // ResizeObserver feuert nach observe() initial einmal -> erster fit nach Paint.
  calState._monthGridResizeObserver?.disconnect();
  calState._monthGridResizeObserver = new ResizeObserver(() => scheduleMonthFit(grid));
  calState._monthGridResizeObserver.observe(grid);
}

async function activateMonthDay(date: string, { split = false, fromKeyboard = false }: { split?: boolean; fromKeyboard?: boolean } = {}) {
  const action = monthDayTapAction(date, state.cursor!, { split });
  if (action === 'open-day') {
    await switchToDayView(date);
    // Mit der Tastatur geht der Fokus mit in den Tag - auf seinen ersten
    // Eintrag, sonst auf den Tag-Reiter. Ohne das stand er nach dem Neuaufbau
    // auf <body>, und der naechste Tab begann wieder oben im Kopf.
    if (fromKeyboard) focusFirstDayEntry();
    return;
  }
  if (action === 'select') {
    selectMonthDay(date);
    return;
  }
  // Nachbarmonat: blättern und dort denselben Tag wählen.
  await jumpToMonthDay(date, { focus: fromKeyboard });
  announceMonthDay(date);
}

/**
 * Den Monat wechseln und dort `date` zum Cursor machen - der Weg fuer den
 * Tipp auf einen Nachbarmonatstag und fuer Pfeil/Bild auf/ab ueber den Rand.
 * Im geteilten Monat ist der Cursor die Auswahl: der Tag, auf dem der Fokus
 * landet, ist zugleich der gewaehlte (DESIGN.md, Mobil-Monat).
 */
async function jumpToMonthDay(date: string, { focus = false }: { focus?: boolean } = {}) {
  if (calState.searchActive) closeCalendarSearch({ restoreView: false });
  state.cursor = date;
  calState._monthFocusDate = date;
  await reloadForView();
  updateLabel();
  calHooks.renderView!();
  if (focus) focusMonthCell(date);
}

/**
 * Einen Tag im selben Monat wählen: nur die Auswahl und die Liste ändern sich.
 * Das Raster wird NICHT neu gezeichnet - die Zelle, auf der Finger oder Fokus
 * gerade liegt, bleibt dasselbe Element.
 */
function selectMonthDay(date: string) {
  if (date === state.cursor) return;
  state.cursor = date;
  calState._monthFocusDate = date;
  const view = calState._container?.querySelector<HTMLElement>('.month-view--split');
  if (!view) return;
  const cells = [...view.querySelectorAll<HTMLElement>('.month-day')];
  const selWeek = Math.floor(cells.findIndex((c) => c.dataset.date === date) / 7);
  cells.forEach((cell, i) => {
    const selected = cell.dataset.date === date;
    cell.classList.toggle('month-day--selected', selected);
    cell.classList.toggle('month-day--selweek', Math.floor(i / 7) === selWeek);
    cell.setAttribute('aria-selected', selected ? 'true' : 'false');
    // Der Tipp zeichnet nicht neu - also wandert der EINE Tab-Stopp hier mit,
    // wie in focusMonthCell(), nur ohne den Fokus zu verschieben (PR #1460).
    cell.tabIndex = selected ? 0 : -1;
  });
  renderMonthList();
  syncTodayButton();
  announceMonthDay(date);
}

/**
 * Tastatur im Raster. Termine IN der Zelle sind bewusst keine eigenen
 * Tab-Stopps: die Zelle ist das Ziel, Enter oeffnet am Desktop den Tag (dort
 * ist jeder Termin ein Knopf) und waehlt am Telefon den Tag fuer die Liste
 * darunter (dort ebenso). Warum dieses Muster, steht in DESIGN.md
 * („Mobil-Monat", Tastatur).
 */
function wireMonthGridKeys(grid: HTMLElement, { split }: { split: boolean }) {
  grid.addEventListener('keydown', async (e) => {
    const dayEl = (e.target as Element).closest<HTMLElement>('.month-day');
    if (!dayEl || e.target !== dayEl) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const date = dayEl.dataset.date!;

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activateMonthDay(date, { split, fromKeyboard: true });
      return;
    }

    const rtl = document.documentElement?.dir === 'rtl';
    const target = monthGridKeyTarget(date, e.key, { rtl });
    if (!target) return;
    e.preventDefault();

    // Eingeklappt steht nur die gewaehlte Woche - eine Zeile hoeher oder
    // tiefer liegt auf Hoehe null. Der Fokus darf nicht in eine unsichtbare
    // Zelle gehen: das Raster klappt dafuer auf.
    const targetCell = grid.querySelector<HTMLElement>(`.month-day[data-date="${CSS.escape(target)}"]`);
    if (targetCell && calState._monthCollapsed && !targetCell.classList.contains('month-day--selweek')) {
      calState._monthCollapsed = false;
      const view = grid.closest<HTMLElement>('.month-view');
      const list = calState._container?.querySelector<HTMLElement>('#month-list');
      if (view && list) syncMonthCollapse(view, list);
    }

    // Bild auf/ab wechselt immer den Monat, auch wenn der Zieltag als
    // Nachbarmonatstag schon im Raster steht - sonst blaetterte die Taste
    // „naechster Monat" nur bis zur letzten Rasterzeile.
    if (targetCell && e.key !== 'PageUp' && e.key !== 'PageDown') {
      focusMonthCell(target);
      return;
    }
    await jumpToMonthDay(target, { focus: true });
    if (split) announceMonthDay(target);
  });
}

/**
 * Klassen einer Monatszelle - eigene Funktion, weil hier der Wochentag über den
 * Tag selbst entschieden wird und nicht über seine Spalte im Raster. Die
 * Wochenend-Tönung hing früher an `:nth-child(7n)`/`7n-1` im CSS, was nur bei
 * Wochenstart Montag Sa/So traf: bei Sonntag-Start färbte sie Fr/Sa (#780).
 */
/**
 * Klassen der Monatsflaeche. Eigene Funktion aus demselben Grund wie
 * `monthDayClasses` daneben: die Entscheidung ist damit ohne DOM pruefbar
 * (`__test`), statt nur als Teilstring einer Template-Zeile zu existieren.
 *
 * Die Modifier-Klasse steht auf ALLEN Breiten, wenn der Schalter an ist - was
 * sie bewirkt, entscheidet allein das Stylesheet, und dort wohnt sie in der
 * 639er-Query. Sie hier zusaetzlich an ein `matchMedia` zu haengen, hiesse die
 * Schwelle ein zweites Mal zu fuehren; beim naechsten Breakpoint-Umbau liefen
 * die beiden auseinander, und genau diese Doppelung hat der Kalender 2026-08
 * schon einmal bezahlt (siehe MOBILE_MEDIA_QUERY).
 */
export function monthViewClasses(monthTitles: boolean, { split = false, collapsed = false, weekNumbers = false }: { split?: boolean; collapsed?: boolean; weekNumbers?: boolean } = {}) {
  return [
    'month-view',
    monthTitles ? 'month-view--titles'    : '',
    split       ? 'month-view--split'     : '',
    collapsed   ? 'month-view--collapsed' : '',
    weekNumbers ? 'month-view--weeknums'  : '',
  ].filter(Boolean).join(' ');
}

export function monthDayClasses(date: string, inMonth: boolean, todayKey: string = state.today, { selected = false, selWeek = false }: { selected?: boolean; selWeek?: boolean } = {}) {
  return [
    'month-day',
    !inMonth            ? 'month-day--outside'  : '',
    date === todayKey   ? 'month-day--today'    : '',
    isWeekendKey(date)  ? 'month-day--weekend'  : '',
    selected            ? 'month-day--selected' : '',
    selWeek             ? 'month-day--selweek'  : '',
  ].filter(Boolean).join(' ');
}

/**
 * Die Kalenderwoche vor einer Zeile (#2878): Zeilenkopf des Rasters, ohne
 * Tab-Stopp und ohne Klickziel - die Pfeiltasten bewegen weiter den Tag.
 */
function monthWeekNumberHtml(firstDay: string) {
  const week = getRowWeekNumber(firstDay);
  const name = esc(t('calendar.weekOfYear', { week }));
  return `<div class="month-weeknum" role="rowheader" title="${name}"><span aria-hidden="true">${week}</span><span class="sr-only">${name}</span></div>`;
}

/**
 * Die Baender einer Monatswoche: EINE Schicht ueber den sieben Zellen, mit
 * denselben sieben Spalten, je Spur eine Rasterzeile (calendar.css,
 * `.month-bands`). Die Zellen halten darunter so viele Spuren frei, wie an
 * ihrem Tag belegt sind (`.month-day__lanes`); wie viele Spuren stehen
 * bleiben, entscheidet fitMonthDayCells() fuer die ganze Zeile.
 *
 * KEIN NEUER TAB-STOPP (Muster aus #1460): die Zelle ist das Ziel der
 * Tastatur und nennt die Baender in ihrem Namen; die Schicht ist aria-hidden,
 * ein Band ist fuer die Maus da wie der Chip in der Zelle. Kein Avatar-Stack
 * (Monatskanon), das „Wer" steht im title.
 *
 * NACHBARMONAT: `inMonth[i]` sagt, ob Spalte i zum Monat gehoert. Die Tage
 * davor und danach stehen in einer Zeile immer am Rand, im Band also als
 * Anfangs- und Endstueck; deren Zahl geht als --band-out-start/-end an das
 * Band, und calendar.css toent genau diese Spalten wie die Chips der
 * Nachbarzelle zurueck - ueber die Flaeche, nie ueber den Text.
 */
function outsideSpan(first: number, last: number, inMonth: boolean[]) {
  const outside = (col: number) => inMonth[col] === false;
  const span = last - first + 1;
  let outStart = 0;
  while (outStart < span && outside(first + outStart)) outStart++;
  let outEnd = 0;
  while (outEnd < span - outStart && outside(last - outEnd)) outEnd++;
  return { span, outStart, outEnd, out: outStart > 0 || outEnd > 0 };
}

export function monthMarkersHtml({ bands }: { bands: GridBandSegment[] }, inMonth: boolean[] = []) {
  return `<div class="month-markers" aria-hidden="true">${bands.map((band) => {
    const { ev, first, last, lane } = band;
    const title = [ev.title, bandSpokenWhen(ev), eventLocalCalendarDisplayName(ev)].filter(Boolean).map((part) => esc(part)).join(' · ')
      + chipAssigneeTitleSuffix(ev);
    const { span, outStart, outEnd, out } = outsideSpan(first, last, inMonth);
    const classes = bandClasses('cal-marker-band', band) + (out ? ' cal-band--outside' : '');
    return `<div class="${classes}" data-id="${ev.id}" data-start="${esc(band.startKey)}" data-end="${esc(band.endKey)}"
         data-lane="${lane}" data-first="${first}" data-last="${last}"${occurrenceAttr(ev)}
         style="grid-column:${first + 1} / span ${span};grid-row:${lane + 1};${out ? `--band-span:${span};--band-out-start:${outStart};--band-out-end:${outEnd};` : ''}${eventSurfaceStyle(ev)}"
         title="${title}"></div>`;
  }).join('')}</div>`;
}

export function monthBandsHtml({ bands }: { bands: GridBandSegment[] }, inMonth: boolean[] = []) {
  return `<div class="month-bands" aria-hidden="true">${bands.map((band) => {
    const { ev, first, last, lane, continuesBefore, continuesAfter } = band;
    const title = [ev.title, bandSpokenWhen(ev), eventLocalCalendarDisplayName(ev)].filter(Boolean).map((part) => esc(part)).join(' · ')
      + chipAssigneeTitleSuffix(ev);
    const { span, outStart, outEnd, out } = outsideSpan(first, last, inMonth);
    const classes = bandClasses('month-day__event', band) + (out ? ' cal-band--outside' : '');
    return `<div class="${classes}" data-id="${ev.id}" data-start="${esc(band.startKey)}" data-end="${esc(band.endKey)}"
         data-lane="${lane}" data-first="${first}" data-last="${last}"${occurrenceAttr(ev)}
         style="grid-column:${first + 1} / span ${span};grid-row:${lane + 1};${out ? `--band-span:${span};--band-out-start:${outStart};--band-out-end:${outEnd};` : ''}${eventSurfaceStyle(ev)}"
         title="${title}">${chipPersonMarks(ev)}${continuesBefore ? bandContinuationHtml('before') : ''}${eventGlyphsHtml(ev)}<span>${esc(ev.title)}</span>${continuesAfter ? bandContinuationHtml('after') : ''}</div>`;
  }).join('')}</div>`;
}

export function renderMonthDay(date: string, inMonth: boolean, { selected = false, selWeek = false, split = false, focusable = false, band = null, markers = null }: { selected?: boolean; selWeek?: boolean; split?: boolean; focusable?: boolean; band?: { depth: number; events: Set<CalendarEvent> } | null; markers?: { depth: number; events: Set<CalendarEvent> } | null } = {}) {
  const evs: CalendarEvent[] = eventsOnDay(date);
  const markerEvs = markers ? evs.filter((ev) => markers.events.has(ev)) : [];
  const nonMarkerEvs = markers ? evs.filter((ev) => !markers.events.has(ev)) : evs;
  // Mehrtaegige Termine stehen als Band ueber der Zeile (monthBandsHtml), nicht
  // als Chip in jeder ihrer Zellen. Gezaehlt (data-total) und genannt
  // (aria-label) werden sie hier weiter - die Zelle traegt den Tab-Stopp.
  const chipEvs = band ? nonMarkerEvs.filter((ev) => !band.events.has(ev)) : nonMarkerEvs;
  const dayTasks: CalendarTask[] = tasksOnDay(date);
  const dayHols: CalendarHoliday[] = holidaysOnDay(date);
  const daySchedule: CalendarScheduleEntry[] = scheduleEntriesOnDay(date);
  const dayWaste: CalendarWasteOccurrence[] = wasteOccurrencesOnDay(date);
  const isToday  = date === state.today;
  // `month-day--shifts` gibt den Strichen am Kopf ihren Bezugsrahmen. Eine
  // Klasse aus dem Renderer statt `:has()`: ohne `:has()` (Firefox 115 an der
  // Untergrenze, erst ab 121) fiele die Regel weg, und die Striche jeder Zelle
  // stuenden an derselben Ecke des Rasters (R22, S10).
  const classes  = monthDayClasses(date, inMonth, state.today, { selected, selWeek })
    + (daySchedule.length ? ' month-day--shifts' : '');

  // Alle Chips (Feiertagsband, Termine, Aufgaben) bis zu einem großzügigen Puffer
  // ins DOM rendern; welche sichtbar bleiben, entscheidet fitMonthDayCells aus der
  // REALEN Zellhöhe (grid-auto-rows:1fr -> variiert mit dem Viewport). Zuvor kappte
  // ein festes Budget=3 blind: bei niedriger Zellhöhe schnitt die Zelle den letzten
  // Chip mittig ab, ohne "+N" (Audit A1-04 / P2). data-total trägt die Gesamtzahl,
  // damit "+N" auch die nicht gerenderten Überzähligen mitzählt. Reihenfolge
  // Feiertag -> Schichtplan -> Waste -> Termin -> Aufgabe. Waste bleibt wie der
  // Schichtplan ungekappt (typischerweise 0-2 Abholungen je Tag).
  // Die Schichten zaehlen fuer den Namen der Zelle, nicht fuer „+N weitere":
  // sie stehen als Streifen am Kopf, nicht als Zeile (D5, monthShiftMarksHtml).
  const labelTotal = dayHols.length + daySchedule.length + dayWaste.length + evs.length + dayTasks.length;
  const total = dayHols.length + dayWaste.length + nonMarkerEvs.length + dayTasks.length;
  const markerStripHtml = split && markerEvs.length
    ? `<div class="month-day__markers" aria-hidden="true">${markerEvs.map((ev) => `<span class="month-day__marker-line" style="${eventSurfaceStyle(ev)}"></span>`).join('')}</div>`
    : '';
  const markerLanesHtml = !split && markers?.depth
    ? `<div class="month-day__marker-lanes" style="--marker-lanes:${markers.depth}"></div>`
    : '';
  const holShown  = dayHols.slice(0, MONTH_DAY_MAX_CHIPS);
  const evShown   = chipEvs.slice(0, Math.max(0, MONTH_DAY_MAX_CHIPS - holShown.length));
  const taskShown = dayTasks.slice(0, Math.max(0, MONTH_DAY_MAX_CHIPS - holShown.length - evShown.length));

  const holHtml = holShown.map((h) => `
    <div class="month-day__holiday" style="--holi-color:${esc(h.color)};--holi-ink:${esc(getReadableTextColor(h.color))}" title="${esc(holidayTitleText(h))}">
      ${holidayLabelHtml(h)}
    </div>
  `).join('');

  const scheduleHtml = monthShiftMarksHtml(daySchedule);

  const wasteHtml = dayWaste.map((occ) => renderWasteChip(occ, { className: 'month-day__holiday', icon: false })).join('');

  // Monatsgrid-Kanon (Apple Kalender / Fantastical): flache getönte Bar mit dem
  // Titel und denselben Glyphen wie jede andere Ansicht (eventGlyphsHtml).
  // Zugewiesene Personen stehen als 2px-Kante unten im Chip (chipPersonMarks);
  // ihre Namen bleiben im title-Attribut. Der Titel bleibt das LETZTE Kind
  // (document-guards liest ihn als `span:last-child`).
  const evHtml = evShown.map((ev) => `
    <div class="month-day__event"
         data-id="${ev.id}"
         style="${eventSurfaceStyle(ev)}"${occurrenceAttr(ev)}
         title="${esc(ev.title)}${eventLocalCalendarDisplayName(ev) ? ' · ' + esc(eventLocalCalendarDisplayName(ev)) : ''}${chipAssigneeTitleSuffix(ev)}"
    >${chipPersonMarks(ev)}${eventGlyphsHtml(ev)}<span>${esc(ev.title)}</span></div>
  `).join('');

  const taskHtml = taskShown.map((tk) => renderTaskChip(tk, { interactive: false, icon: false })).join('');

  // gridcell mit roving tabindex (wireMonthGridKeys): genau EINE Zelle ist
  // Tab-Stopp. `aria-selected` nur im geteilten Monat - dort gibt es eine
  // Auswahl, am Desktop oeffnet die Zelle den Tag.
  //
  // DER NAME KOMMT AUS DEM INHALT, NICHT AUS `aria-label` (R20, a11y-Baseline
  // label-content-name-mismatch). Die Zusammenfassung (monthDayAriaLabel) ist
  // dieselbe wie vorher; sie steht jetzt als `.month-day__label` (sr-only) in
  // der Zelle, und das Sichtbare - Ziffer, Chips, „+N" - ist fuer Hilfstechnik
  // ausgeblendet (`.month-day__visual`, `display: contents`, die Geometrie
  // bleibt). Mit `aria-label` verlangte WCAG 2.5.3, dass jeder sichtbare
  // Chip-Text in Reihenfolge im Namen steht - fuer eine Zelle, deren Chips
  // Inhalt sind und kein Etikett, ist die Zusammenfassung der richtige Name.
  return `
    <div class="${classes}" data-date="${date}" data-total="${total}"
         role="gridcell" tabindex="${focusable ? '0' : '-1'}"${isToday ? ' aria-current="date"' : ''}${split ? ` aria-selected="${selected ? 'true' : 'false'}"` : ''}>
      <span class="sr-only month-day__label">${esc(monthDayAriaLabel(date, labelTotal, evs, { tasks: dayTasks, others: [...dayHols.map(holidayTitleText), ...daySchedule.map(scheduleEntryLabel)], isToday }))}</span>
      <div class="month-day__visual" aria-hidden="true">
      <div class="month-day__number">${new Date(date + 'T00:00:00').getDate()}</div>
      ${scheduleHtml}
      ${markerStripHtml}
      ${markerLanesHtml}
      ${band?.depth ? `<div class="month-day__lanes" style="--lanes:${band.depth}"></div>` : ''}
      ${holHtml}
      ${wasteHtml}
      ${evHtml}
      ${taskHtml}
      <div class="month-day__more" hidden></div>
      </div>
    </div>
  `;
}

/**
 * Der zugaengliche Name einer Monatszelle: Wochentag und Datum, „Heute", die
 * Zahl der Eintraege und die ersten drei Titel - „Mittwoch, 24.09.2026, Heute,
 * 3 Einträge: Zahnarzt, Fußball, Training". Vorher nannte er nur Datum und
 * Anzahl; wer das Raster mit den Pfeilen abfuhr, erfuhr nie, WAS an einem Tag
 * steht. Die Reihenfolge ist die der Zelle (Feiertag, Schicht, Termin,
 * Aufgabe), ein Serientermin traegt seine Bedeutung vor dem Titel, weil die
 * Marke in der Zelle nur ein Icon ist.
 */
const MONTH_DAY_LABEL_TITLES = 3;

export function monthDayAriaLabel(date: string, total: number, events: CalendarEvent[] = [], { tasks = [], others = [], isToday = false }: { tasks?: CalendarTask[]; others?: string[]; isToday?: boolean } = {}) {
  const eventTitle = (event: CalendarEvent | null | undefined) => {
    if (!event?.title) return '';
    const series = (event.recurrence_rule || event.is_recurring_instance)
      ? `${t('calendar.recurringEvent')}: ${event.title}` : event.title;
    const named = isMarkerEvent(event) ? `${t('calendar.markerLabel')}: ${series}` : series;
    const title = isProviderCancelled(event) ? `${t('calendar.cancelled')}: ${named}` : named;
    const position = multiDayPositionText(event, date);
    const assignees = chipAssigneeLabel(event);
    const details = [position, assignees].filter(Boolean).join(', ');
    return details ? `${title} (${details})` : title;
  };
  const titles = [
    ...others,
    ...events.map(eventTitle),
    ...tasks.map((task) => task?.title),
  ].filter(Boolean).slice(0, MONTH_DAY_LABEL_TITLES);
  const entries = total > 0 ? t('calendar.monthDayEntries', { count: total }) : '';
  // „4 Eintraege: A, B, C" hiess vorher, es seien drei (Re-Kritik
  // 2026-09-25): wer nur zuhoert, hoert den Rest jetzt als Zahl.
  const rest = total - titles.length;
  const named = titles.length
    ? `${titles.join(', ')}${rest > 0 ? ` ${t('calendar.monthDayMoreTitles', { count: rest })}` : ''}`
    : '';
  return [
    dayHeadingText(date, { long: true }),
    isToday ? t('calendar.today') : '',
    entries && named ? `${entries}: ${named}` : entries,
  ].filter(Boolean).join(', ');
}
