import { html, nothing } from 'lit-html';
import { t, timeSuffix, formatTime, formatDayMonth } from '/i18n.js';
import { resolveEventColor } from '/shared/event-color.js';
import { buildWeekStrip } from '/utils/week-strip.js';
import { relativeDateLabel } from '/utils/day-label.js';
import { fmtLocation } from '/utils/html.js';
import { safeUrl } from '/utils/safe-url.ts';
import { todayKey as householdToday } from '/shared/date.js';
import { zonedDateKey } from '/shared/timezone.js';
import { localizeBirthdayEvent } from '/utils/birthday-event.js';
import { renderAvatarStack } from '/components/user-multi-select.js';
import { nearestPreset, TILE_GEOMETRY } from '/utils/dashboard-widgets.js';
import { EVENT_LIMIT_DEFAULT, clampEventLimit } from '/shared/dashboard-event-limit.js';
import { calendarEventRoute, eventHasEnded, householdNowStamp, overviewEventSpan, overviewEventTime } from '../events.ts';
import { TILE_PARTS, calendarRowCap, fillMore, onPhoneStage, tileSpan } from '../tile-grid.ts';
import { widgetEmpty, widgetHeader, widgetRows } from '../tile-parts.ts';
import { foreign } from '../markup.ts';
import { ENDED_EVENTS_SHOWN } from './tasks.ts';
import type { AssignedUser } from './family.ts';

/** Die Spanne einer Kachel als Element-Bindung (`tileSpan`), oder nichts. */
type TileSpanBinding = ReturnType<typeof tileSpan>;

interface CalendarEvent {
  id: number | string;
  title: string;
  start_datetime: string;
  location?: string | null;
  cal_name?: string | null;
  assigned_users?: AssignedUser[] | null;
}

interface CalendarData {
  upcomingEvents?: CalendarEvent[];
  weekEvents?: CalendarEvent[];
}

interface CalendarOptions {
  limit?: number;
}

/* Wie viele Kommende, steht in den Optionen der Kachel (#1680) und geht durch
 * dieselbe Klemme wie der Parameter der Route (`clampEventLimit`) - in den
 * hohen Groessen. Eine 1x1-Kachel zeigt die Zeilen ihrer Groesse wie jede
 * Liste (`calendarRowCap`, #2087). Die Kachel schneidet trotzdem selbst: im
 * Anpassen-Modus steht bis zum Speichern die alte Antwort da, und wer von
 * zwoelf auf fuenf zurueckstellt, soll fuenf sehen und nicht zwoelf bis zum
 * naechsten Abruf. */
export function renderUpcomingEvents(allEvents: CalendarEvent[], { now = new Date(), limit = EVENT_LIMIT_DEFAULT, rows = clampEventLimit(limit), span = nothing, fill = 0 }: { now?: Date; limit?: number; rows?: number; span?: TileSpanBinding; fill?: number } = {}) {
  const todayKey = zonedDateKey(now);
  const nowStamp = householdNowStamp(now);
  const endedToday = allEvents.filter((e) => overviewEventSpan(e, todayKey).day === todayKey && eventHasEnded(e, nowStamp));
  const aheadAll = allEvents.filter((e) => !endedToday.includes(e));
  const ahead = aheadAll.slice(0, rows);
  const endedRoom = Math.min(ENDED_EVENTS_SHOWN, rows - ahead.length);
  const ended = endedRoom > 0 ? endedToday.slice(-endedRoom) : [];
  const folded = endedToday.length - ended.length;
  // Zusatzzeilen (U14): die naechsten Kommenden, hinter der Liste. Die
  // Beendeten bleiben, wie die Groesse sie gewaehlt hat.
  const extraAhead = aheadAll.slice(ahead.length, ahead.length + Math.max(0, fill));
  const events = [...ended, ...ahead, ...extraAhead];
  const firstExtra = ended.length + ahead.length;
  if (!events.length) {
    return html`<div class="widget widget--calendar" ${span}>
      ${widgetHeader('calendar', t('nav.calendar'), 0, '/calendar')}
      ${widgetEmpty(t('dashboard.noEvents'))}
    </div>`;
  }

  // Der Tagesvergleich ueber KEYS, nicht ueber `toDateString()`: das las die
  // Browser-Zone und machte „heute" zu einer Frage an das Geraet (#851).
  const today = todayKey;
  const items = events.map((e, index) => {
    const span = overviewEventSpan(e, today);
    const dayKey = span.day;
    const isToday = dayKey === today;
    const isEnded = ended.includes(e);
    const _suffix = timeSuffix();
    // Was gestern begann, nennt nicht seine Startzeit von gestern (#1457).
    const timeStr = span.until || span.allDay
      ? overviewEventTime(e, span)
      : `${formatTime(e.start_datetime)}${_suffix ? ' ' + _suffix : ''}`.trim();
    // EINE METAZEILE: "Heute · 17:00 · Sportplatz West" (DW-P2-10). Das Etikett
    // stand als Pille vor der Zeit und brach am Telefon in eine eigene Zeile
    // (Termin dreizeilig); der Kalendername stand immer allein darunter. Jetzt
    // ist der Tag das erste Wort der Zeile, der Zustand haengt weiter nicht an
    // der Farbe allein ("Vorbei" statt "Heute").
    const when = isEnded ? t('dashboard.eventEnded') : isToday ? t('common.today') : relativeDateLabel(dayKey);
    const rest = [timeStr, e.location ? fmtLocation(e.location) : '', e.cal_name || ''].filter(Boolean);
    const whenClass = isToday && !isEnded ? ' event-item__when--today' : '';
    return html`
      <div class="list-row event-item${isEnded ? ' event-item--ended' : ''}" data-route=${calendarEventRoute(e)} role="button" tabindex="0" ?data-fill-row=${index >= firstExtra}>
        <!-- Dieselbe Regel wie im Kalender, aus derselben Datei. Hier stand
             e.color || e.cal_color - dieselbe Frage ohne den Zweig fuer die
             zugewiesene Person, was seit #891 zwei verschiedene Antworten
             gegeben haette. -->
        <span class="list-row__lead event-item__lead" aria-hidden="true"><span class="event-item__bar" style="background-color:${resolveEventColor(e)}"></span></span>
        <div class="list-row__main event-item__content">
          <div class="list-row__name event-item__title">${e.title}</div>
          <div class="list-row__meta event-item__time"><span class="event-item__when${whenClass}">${when}</span>${rest.map((part) => ` · ${part}`)}</div>
        </div>
        ${foreign(renderAvatarStack(e.assigned_users ?? [], { size: 28 }))}
      </div>
    `;
  });

  // HOECHSTENS EINE ZUSATZZEILE (Codex-Review zu PR #2117). Jede 1x1-Liste
  // traegt drei Zeilen plus „+N weitere"; Faltzeile UND Fusszeile machten die
  // volle 1x1-Kachel eine Zeile hoeher und streckten die Nachbarzeile wieder.
  // Stehen beide an, teilen sie sich die Fusszeile, das Fruehere zuerst (die
  // Zeitfolge der Kachel); sonst bleibt die Faltzeile ueber dem Kommenden.
  const moreAhead = rows < clampEventLimit(limit) && aheadAll.length > ahead.length;
  const earlierText = folded > 0 ? t('dashboard.eventsEndedMore', { count: folded }) : '';
  const earlier = earlierText && !moreAhead
    ? html`<p class="event-list__earlier">${earlierText}</p>`
    : nothing;
  // KEINE BADGE: die Liste ist nach vorn offen und bei der gewaehlten Stufe
  // (5, 8 oder 12) geschnitten, eine Gesamtzahl gibt es nicht. „5" stuende
  // genau so lange da, wie mindestens fuenf Termine kommen - eine Zahl, die
  // nur ihre eigene Obergrenze nennt. Beendete zaehlen ohnehin nie mit (#1449).
  // Aus demselben Grund traegt die Fusszeile keine Zahl, wenn die Groesse
  // weniger zeigt, als geladen ist (#2087): „+2 weitere" hiesse „fuenf geladen,
  // drei gezeigt" und laege bei dreissig kommenden Terminen. Sie steht an der
  // Stelle und in der Form des „+N weitere" der anderen Listen.
  // Stehen alle Zusatzzeilen, ist nichts Kommendes mehr verborgen: die Zeile
  // geht, oder sie behaelt die Faltzeile (`data-more-done`).
  const more = moreAhead
    ? html`<p class="widget-list-more" ${fillMore(extraAhead.length, extraAhead.length, '', earlierText)}>${[earlierText, t('dashboard.eventsMoreAhead')].filter(Boolean).join(' · ')}</p>`
    : nothing;
  return html`<div class="widget widget--calendar" ${span}>
    ${widgetHeader('calendar', t('nav.calendar'), null, '/calendar')}
    <div class="widget__body widget__body--rows">${earlier}${widgetRows(items)}${more}</div>
  </div>`;
}

/* „DIESE WOCHE" - DER KALENDER IN 2x1 IST EIN STREIFEN, KEINE LISTE.
 *
 * Eine GROESSE des bestehenden Widgets und kein eigenes: die Frage ist
 * dieselbe (was steht an), nur der Zuschnitt ein anderer, und die Filter
 * („nur meine", Geburtstage), die Rechte und der Kopf gehoeren schon dem
 * Kalender-Widget. Ein zweites Widget haette sie doppelt gefuehrt und im
 * Anpassen-Tray eine weitere Kachel neben den einundzwanzig gestellt. Auf 2x1
 * war die Liste ohnehin die schwaechste Form - drei Zeilen in einer Breite,
 * die sieben Tage nebeneinander traegt.
 *
 * Kein Titel je Termin im Bild: der Streifen sagt, wie voll die Woche ist und
 * wer, nicht was. Wer es wissen will, tippt den Tag und landet in dessen
 * Tagesansicht (`/calendar?date=`); die Titel stehen im Tooltip und die Zahl
 * im zugaenglichen Namen des Tages. */
const WEEKDAY_SHORT_KEYS = ['dayShortSunday', 'dayShortMonday', 'dayShortTuesday', 'dayShortWednesday', 'dayShortThursday', 'dayShortFriday', 'dayShortSaturday'];
const WEEKDAY_LONG_KEYS = ['dayLongSunday', 'dayLongMonday', 'dayLongTuesday', 'dayLongWednesday', 'dayLongThursday', 'dayLongFriday', 'dayLongSaturday'];

function renderWeekStrip(weekEvents: CalendarEvent[] | null | undefined, span: TileSpanBinding = nothing) {
  // Geburtstage tragen serverseitig einen sprachneutralen Titel (#524) - hier
  // und nicht im Ladepfad uebersetzt, weil der Titel nur im Tagesnamen steht.
  const events = (Array.isArray(weekEvents) ? weekEvents : []).map(localizeBirthdayEvent);
  const strip = buildWeekStrip(events, householdToday());
  const lanes = strip.laneCount;
  const days = strip.days.map((day) => {
    const column = day.index + 1;
    const dateLabel = `${t(`calendar.${WEEKDAY_LONG_KEYS[day.weekday]}`)}, ${formatDayMonth(day.key)}`;
    const countLabel = day.count ? t('dashboard.weekDayEvents', { count: day.count }) : t('dashboard.noEvents');
    const label = `${dateLabel}${day.isToday ? `, ${t('common.today')}` : ''}: ${countLabel}`;
    const route = `/calendar?date=${day.key}`;
    const dots = day.dots.map((dot) => html`<span class="week-strip__dot" style="--dot-color:${dot.color}"></span>`);
    const more = day.more ? html`<span class="week-strip__more">+${day.more}</span>` : nothing;
    return html`
      <a href=${safeUrl(route)} data-route=${route} class="week-strip__day${day.isToday ? ' week-strip__day--today' : ''}"
         style="grid-column:${column};grid-row:1 / span ${lanes + 2}" aria-current=${day.isToday ? 'date' : nothing}
         aria-label="${label}" title=${day.titles.length ? day.titles.join(', ') : nothing}></a>
      <span class="week-strip__head${day.isToday ? ' week-strip__head--today' : ''}" style="grid-column:${column}" aria-hidden="true">
        <span class="week-strip__weekday">${t(`calendar.${WEEKDAY_SHORT_KEYS[day.weekday]}`)}</span>
        <span class="week-strip__date">${day.dayOfMonth}</span>
      </span>
      <span class="week-strip__dots" style="grid-column:${column};grid-row:${lanes + 2}" aria-hidden="true">${dots}${more}</span>`;
  });
  const bands = strip.bands.map((band) => html`
      <span class="week-strip__band${band.continuesBefore ? ' week-strip__band--before' : ''}${band.continuesAfter ? ' week-strip__band--after' : ''}"
            style="grid-column:${band.startIndex + 1} / ${band.endIndex + 2};grid-row:${band.lane + 2};--dot-color:${band.color}"
            aria-hidden="true"></span>`);
  const empty = strip.days.every((day) => day.count === 0)
    ? html`<p class="week-strip__empty">${t('dashboard.weekStripEmpty')}</p>`
    : nothing;
  return html`<div class="widget widget--calendar widget--week" ${span}>
    ${widgetHeader('calendar', t('dashboard.weekStripTitle'), null, '/calendar')}
    <div class="widget__body">
      <div class="week-strip">${days}${bands}</div>
      ${empty}
    </div>
  </div>`;
}

/** Das Kalender-Widget in seiner Groesse: 2x1 ist die Woche, alles andere die Liste.
 *  Die Stufe aus den Optionen (#1680) gilt nur der hohen Liste - die Woche
 *  zeigt sieben Tage, keine Zeilen, und 1x1 die Zeilen seiner Groesse. */
export function renderCalendarWidget(data: CalendarData | null | undefined, size: string | null | undefined, options: CalendarOptions = {}) {
  const model = calendarTileModel(data, options);
  const fill = model.fillFor(size ?? '1x2');
  const span = tileSpan(model, size ?? '1x2', fill);
  return nearestPreset(size ?? '1x2') === '2x1'
    ? renderWeekStrip(data?.weekEvents, span)
    : renderUpcomingEvents(data?.upcomingEvents ?? [], { limit: options?.limit, rows: calendarRowCap(size, options?.limit), span, fill });
}

/* Die Hoehe der Kalenderkachel in jeder Groesse (U1 b) - dieselbe Rechnung wie
 * renderUpcomingEvents: wie viele Kommende, wie viele Beendete, und ob unter
 * der Liste "+N weitere" oder ueber ihr die Faltzeile steht (beide eine
 * Footnote-Zeile). 2x1 ist der Wochenstreifen: Kopfzeile, eine Spur je
 * Mehrtagesband, die Punktzeile und ggf. der Satz "keine Termine". */
export function calendarTileModel(data: CalendarData | null | undefined, options: CalendarOptions = {}, now = new Date()) {
  const limit = options?.limit;
  const allEvents = data?.upcomingEvents ?? [];
  const todayKey = zonedDateKey(now);
  const nowStamp = householdNowStamp(now);
  const endedToday = allEvents.filter((e) => overviewEventSpan(e, todayKey).day === todayKey && eventHasEnded(e, nowStamp));
  const aheadAll = allEvents.length - endedToday.length;
  let week = null;
  const model = (s: string, k = 0) => {
    if (nearestPreset(s) === '2x1') {
      week ??= (() => {
        const strip = buildWeekStrip((Array.isArray(data?.weekEvents) ? data.weekEvents : []).map(localizeBirthdayEvent), householdToday());
        const empty = strip.days.every((day) => day.count === 0);
        return { body: TILE_PARTS.weekBase + strip.laneCount * TILE_PARTS.weekLane + (empty ? TILE_PARTS.weekEmpty : 0) };
      })();
      return week;
    }
    const cap = calendarRowCap(s, limit);
    const aheadN = Math.min(aheadAll, cap);
    const endedN = Math.min(endedToday.length, Math.max(0, Math.min(ENDED_EVENTS_SHOWN, cap - aheadN)));
    const moreAhead = cap < clampEventLimit(limit) && aheadAll > aheadN;
    // Mit k Zusatzzeilen (U14) stehen k Kommende mehr da; sind es alle, geht
    // "Weitere Termine", und die Faltzeile bleibt unten in seiner Form.
    const extra = moreAhead ? Math.min(Math.max(0, k), aheadAll - aheadN) : 0;
    const folded = endedToday.length > endedN;
    const aux = moreAhead && aheadN + extra < aheadAll ? TILE_GEOMETRY.more
      : moreAhead && extra && folded ? TILE_GEOMETRY.more
        : moreAhead && extra ? 0
          : moreAhead ? TILE_GEOMETRY.more : folded ? TILE_PARTS.earlier : 0;
    return { items: aheadN + endedN + extra, extra: aux };
  };
  // Wie viele Kommende die Groesse geladen, aber nicht gezeigt hat - ohne
  // "Weitere Termine" keine (die Liste zeigt dann schon alles).
  model.fillFor = (s: string) => {
    if (nearestPreset(s) === '2x1' || onPhoneStage()) return 0;
    const cap = calendarRowCap(s, limit);
    return cap < clampEventLimit(limit) ? Math.max(0, aheadAll - Math.min(aheadAll, cap)) : 0;
  };
  return model;
}
