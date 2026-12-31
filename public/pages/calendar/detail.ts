/**
 * The event detail view and the two entries for other pages (openEventById, openNewEvent).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { recurrenceRow } from '/rrule-ui.ts';
import { beginModalOpen } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { openDetailView, visibilityRow, assignedRow } from '/components/detail-view/index.ts';
import { commentThreadNode } from '/components/comments/thread.ts';
import { t, formatTime } from '/i18n.js';
import { esc, fmtLocation } from '/utils/html.ts';
import { copyAddress, locationToCopy, mapsLink, openInMaps } from '/utils/maps.ts';
import { resolveEventColor } from '/shared/event-color.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { lendPageStyle } from '/utils/component-style.ts';
import { todayKey } from '/shared/timezone.ts';
import { dayHeadingLabel } from '/utils/day-label.ts';
import { withTimeSuffix, timeSpanText, dateRangeText, dateText } from '/utils/date-format.ts';
import { calState, state } from './state.ts';
import { mayChangeEvent, readOnly } from './constants.ts';
import { chipAssigneeLabel, eventSurfaceStyle, resolveEventBackground } from './colors.ts';
import { attachmentUrls, calendarMetaIconHtml, dayHeadingText, eventGlyphsHtml, findDeepLinkedOccurrence, formatDateTime, hasAttachment, isImageAttachment, isProviderCancelled, localDate, truncateDescription, validDateParam } from './dates.ts';
import { agendaSegmentKind, eventEndDate, eventLocalCalendarDisplayName, isMultiDayEvent } from './filters-model.ts';
import { eventTimeText } from './time-text.ts';
import { isMarkerEvent, multiDayPositionText } from './bands.ts';
import { agendaMdIdAttr, occurrenceAttr } from './day-items.ts';
import { applyEventFormPreferences, loadLocalCalendars, loadUsers } from './data.ts';
import { REMINDER_OFFSETS, loadReminderForEvent, reminderOffsetFromEvent, reminderOwnerId, reminderWhenText } from './reminders.ts';
import { hostedHere, resetIcsEvent } from './series-scope.ts';
import { requestDeleteEvent } from './event-delete.ts';
import { openDuplicateEvent } from './event-duplicate.ts';
import { buildEventModalContent, icsSourceHint, openEventModal, wireEventForm } from './event-form.ts';
import type { CalendarEventDetail } from './event-form.ts';
import type { CalendarReminder } from './reminders.ts';
import type { CalendarEvent, CalendarViewer } from './state.ts';
import { navigate } from '/shell/navigation.ts';

/** One action of the detail sheet as openDetailView takes it (components/detail-view/index.ts). */
type DetailAction = {
  id: string;
  label: string;
  icon: string;
  variant?: string;
  align?: string;
  more?: boolean;
  onClick: (ctx: { close: (options?: { force?: boolean }) => Promise<unknown> }) => unknown;
};

export function renderAgendaEvent(ev: CalendarEventDetail, dayStr?: string | null) {
  const day  = dayStr ?? localDate(ev.start_datetime);
  const kind = agendaSegmentKind(ev, day);
  const timeStr = (kind === 'all-day' || kind === 'middle') ? t('calendar.allDay') : eventTimeText(ev, day);
  // „Tag 2 von 3" (Re-Kritik 2026-09-25): eine Zeile je Tag darf bleiben,
  // aber sie sagt, welcher Tag des Termins es ist - vorher stand dreimal
  // dieselbe „Ganztaegig"-Zeile.
  const position = multiDayPositionText(ev, day);
  const assignedUsers = ev.assigned_users ?? [];
  // `data-date` macht die Zeile eindeutig: ein Serientermin und ein mehrtaegiger
  // Termin stehen mit derselben id an mehreren Tagen. Ohne das Datum findet
  // `renderKeepingFocus()` nach dem Neuaufbau mehrere Kandidaten und weicht auf
  // die Seitenwurzel aus, statt auf der Zeile zu bleiben (#1083).
  return `
    <div class="list-row agenda-event" data-id="${ev.id}" data-date="${esc(day)}"${agendaMdIdAttr(ev, day)}${occurrenceAttr(ev)} role="button" tabindex="0"
         style="${eventSurfaceStyle(ev)}" aria-label="${esc(agendaEventAriaLabel(ev, [timeStr, position].filter(Boolean).join(', '), '', { reminder: true }))}">
      <div class="agenda-event__body">
        <div class="agenda-event__title">${eventGlyphsHtml(ev, { compact: false, reminder: true })}<span>${esc(ev.title)}</span></div>
        <div class="agenda-event__meta">
          <span class="calendar-meta-item calendar-meta-item--time">${calendarMetaIconHtml('clock')}<span>${esc(timeStr)}</span>${position ? `<span class="calendar-meta-item__day">${esc(position)}</span>` : ''}</span>
          ${ev.location ? `<span class="calendar-meta-item calendar-meta-item--place">${calendarMetaIconHtml('map-pin')}<span>${esc(fmtLocation(ev.location))}</span></span>` : ''}
          ${eventLocalCalendarDisplayName(ev) ? `<span class="calendar-meta-item calendar-meta-item--cal">${calendarMetaIconHtml('calendar-days')}<span>${esc(eventLocalCalendarDisplayName(ev))}</span></span>` : ''}
          ${eventVisibilityMeta(ev.visibility)}
          ${assignedUsers.length ? `<span class="agenda-event__assigned">${renderAvatarStack(assignedUsers, { size: 22, maxVisible: 3, minFont: 12 })}</span>` : ''}
        </div>
      </div>
    </div>
  `;
}

// `reminder`: die Glocke steht sichtbar in dieser Zeile, also nennt der Name
// sie auch - das aria-label ueberschreibt die Kinder, wie bei der Serie.
export function agendaEventAriaLabel(ev: CalendarEventDetail, timeStr: string, dayText = '', { reminder = false }: { reminder?: boolean } = {}) {
  return [
    isProviderCancelled(ev) ? t('calendar.cancelled') : '',
    (ev.recurrence_rule || ev.is_recurring_instance) ? t('calendar.recurringEvent') : '',
    reminder && ev.has_reminder === true ? t('reminders.sectionTitle') : '',
    // Drawn as a thin band: the look is all that says so otherwise (#4098).
    isMarkerEvent(ev) ? t('calendar.markerLabel') : '',
    ev.title,
    timeStr,
    dayText,
    ev.location ? fmtLocation(ev.location) : '',
    eventLocalCalendarDisplayName(ev),
    chipAssigneeLabel(ev),
  ].filter(Boolean).join(', ');
}

/**
 * Ein Terminblock im Zeitraster oder in der Ganztags-Zeile ist ein Knopf
 * (Critique 2026-09-24, P1): vorher trug er `cursor: pointer` und sonst
 * nichts - per Tastatur und Screenreader war kein Termin der Woche zu
 * oeffnen. Der Name ist derselbe wie an der Agenda-Zeile (Serie, Titel,
 * Zeit, Ort, Kalender, Personen), damit ein Termin in jeder Ansicht gleich
 * klingt. Enter/Leertaste: handleGridKeydown.
 */
//
// Im Wochen- und Tagesraster nennt der Name auch den TAG (A2 P2-2): in der
// Agenda traegt die Tagesueberschrift ihn, im Raster tragen die Spalten kein
// Label - wer die Woche per Tab abfuhr, hoerte "Fussball, 14:00 - 15:00" ohne
// zu erfahren, an welchem der sieben Tage. `dayStr` ist die Spalte, in der
// der Block steht, gesprochen wie die Monatszelle ("Montag, 28.09.2026") -
// HINTER der Uhrzeit, damit "Titel, Zeit" in jeder Ansicht gleich beginnt.
export function eventBlockAttrs(ev: CalendarEventDetail, timeText: string, dayStr: string | null = null, { reminder = false }: { reminder?: boolean } = {}) {
  const dayText = dayStr ? dayHeadingText(dayStr, { long: true }) : '';
  return ` role="button" tabindex="0" aria-label="${esc(agendaEventAriaLabel(ev, timeText, dayText, { reminder }))}"`;
}

// Sichtbarkeits-Indikator (#474): nur bei eingeschränkten Terminen ein dezentes
// Icon mit Label - „Alle" bleibt icon-los.
function eventVisibilityMeta(visibility: CalendarEventDetail['visibility']) {
  if (!visibility || visibility === 'all') return '';
  const icon  = visibility === 'private' ? 'lock' : 'users';
  const label = visibility === 'private'
    ? t('common.visibility.private')
    : t('common.visibility.assignees');
  return `<span class="calendar-meta-item" title="${esc(label)}">${calendarMetaIconHtml(icon)}<span>${esc(label)}</span></span>`;
}

// --------------------------------------------------------
// Termin-Detailansicht (beim Antippen eines Termins)
// --------------------------------------------------------

/** Anhang als Bildvorschau oder Download-Link - beides als DOM, nie als Markup. */
export function attachmentNode(ev: CalendarEventDetail) {
  // Ein Anhang, dessen Dokument dieser Betrachter nicht sieht (#1358): derselbe
  // ruhige Zustand wie im Bearbeiten-Dialog, ohne Name, Vorschau oder Link.
  if (ev?.attachment_locked === true) {
    const locked = document.createElement('span');
    locked.className = 'detail-attachment detail-attachment--locked';
    locked.textContent = t('documentAttach.lockedPrivate');
    return locked;
  }
  if (!hasAttachment(ev)) return null;
  const name = ev.attachment_name || t('calendar.attachmentFallback');
  const urls = attachmentUrls(ev);

  if (isImageAttachment(ev.attachment_mime)) {
    const wrap = document.createElement('div');
    wrap.className = 'detail-attachment detail-attachment--image';
    const img = document.createElement('img');
    img.src = urls.preview;
    img.alt = name;
    wrap.appendChild(img);
    return wrap;
  }

  const link = document.createElement('a');
  link.className = 'detail-attachment detail-attachment--file';
  link.href = urls.download;
  link.download = name;
  const icon = document.createElement('i');
  icon.dataset.lucide = 'paperclip';
  icon.className = 'icon-md';
  icon.setAttribute('aria-hidden', 'true');
  link.append(icon, document.createTextNode(name));
  return link;
}

/* Kalendername als farbiger Chip - in der DETAILFLÄCHE, seit die Agendazeile
 * ihn abgegeben hat: dort sagte er dasselbe wie die Farbspur an ihrer linken
 * Kante, und er tat es als drittes Element einer Metazeile, die deswegen
 * umbrach. Hier ist er die einzige Stelle, an der der Kalendername ausdrücklich
 * steht. */
function calendarChipNode(ev: CalendarEventDetail) {
  const name = eventLocalCalendarDisplayName(ev);
  if (!name) return null;
  const chip = document.createElement('span');
  chip.className = 'event-cal-label';
  chip.style.setProperty('--cal-color', ev.cal_color || ev.local_calendar_color || ev.color || resolveEventColor(ev));
  chip.textContent = name;
  return chip;
}

/** Erinnerungen im Klartext („1 Tag vorher"), statt sie ganz zu verschweigen. */
export function reminderSummary(ev: CalendarEventDetail, reminders: CalendarReminder[] | null | undefined) {
  const list = Array.isArray(reminders) ? reminders : [];
  if (!list.length) return '';
  const labels = REMINDER_OFFSETS();
  return list
    .map((r) => {
      const value = reminderOffsetFromEvent(ev, r);
      const match = labels.find((o) => o.value === value && o.value !== '');
      // „Benutzerdefiniert…" ist als Auswahl-Label gedacht, nicht als Aussage -
      // in der Leseansicht steht stattdessen der tatsächliche Zeitpunkt. Das
      // gilt auch für eine Erinnerung nach dem Terminbeginn (#1260): sie hat
      // kein Label, das sie beschreibt, nur ihren Zeitpunkt.
      return value === 'custom' || !match
        ? reminderWhenText(r)
        : match.label;
    })
    .filter(Boolean)
    .join(', ');
}

/**
 * Die „Wann"-Zeile der Detailansicht (#1102).
 *
 * Sie nannte das Startdatum und vom Ende nur die Uhrzeit. Ein Termin vom 10.
 * 14:00 bis zum 12. 11:00 las sich dadurch als „14:00 - 11:00" an einem Tag,
 * der endet, bevor er beginnt, und ein Ganztags-Termin über drei Tage nannte
 * nur den ersten. Endet der Termin an einem anderen Tag, steht dieser Tag jetzt
 * mit da.
 *
 * „Anderer Tag" ist die Regel des Rasters, keine zweite: `isMultiDayEvent` über
 * `eventEndDate`. Ein Zeit-Termin bis 00:00 gehört dem Abend, an dem er begann
 * (#804), und das Ende eines Ganztags-Termins ist inklusiv. Der Trenner kommt
 * aus demselben Locale-Key wie der Zeitraum im Tageskopf.
 */
export function eventWhenText(ev: CalendarEventDetail) {
  const multiDay = isMultiDayEvent(ev);
  if (ev.all_day) {
    const startDate = localDate(ev.start_datetime);
    const dates = multiDay ? dateRangeText(startDate, eventEndDate(ev)) : dateText(startDate);
    return `${dates} · ${t('calendar.allDay')}`;
  }
  if (!ev.end_datetime) return formatDateTime(ev.start_datetime);
  const startDate = dateText(localDate(ev.start_datetime));
  // Ein Tag: das Datum einmal, dann die Spanne im EINEN Zeitformat des
  // Kalenders (timeSpanText) - „24.09.2026 10:00 - 11:30 Uhr", nicht mehr
  // „10:00 Uhr - 11:30 Uhr".
  if (!multiDay) return `${startDate} ${timeSpanText(ev.start_datetime, ev.end_datetime)}`;
  // Das Ende ist der ZEITPUNKT, nicht der letzte Rastertag. Ein Termin vom 1.
  // 14:00 bis zum 3. 00:00 steht im Raster am 1. und 2., endet aber am 3. um
  // 00:00 - und genau das steht hier. Das Datum aus `eventEndDate` mit der
  // rohen Uhrzeit ergaebe "2. 00:00", einen Tag zu frueh; rastertreu waere nur
  // "2. 24:00", und das kann keine Locale formatieren (Review auf #1114).
  // Das Suffix steht auch hier nur einmal, am Ende.
  return withTimeSuffix(t('calendar.dayRangeLabel', {
    from: `${startDate} ${formatTime(ev.start_datetime)}`,
    to: `${dateText(localDate(ev.end_datetime))} ${formatTime(ev.end_datetime)}`,
  }));
}

/**
 * WANN, IN WORTEN (Critique R18, 2026-10-07). Der Kopf der Leseansicht sagt,
 * was ein Mensch sagt: "Heute, 20:00 - 22:00 Uhr", "Morgen · Ganztägig",
 * "Samstag, 24. Oktober, 10:00 - 11:30 Uhr". Die Zeile "Wann: 08.10.2026
 * 20:00 - 22:00 Uhr" darunter entfaellt dafuer - dieselbe Auskunft, einmal.
 *
 * Nur der EINTAEGIGE Termin wird relativ: bei einer Spanne ueber mehrere Tage
 * sind Anfang und Ende gleich wichtig, und "Heute - 10.10.2026" mischte zwei
 * Schreibweisen. Dort bleibt die Fassung von `eventWhenText`.
 */
export function eventWhenRelative(ev: CalendarEventDetail) {
  if (isMultiDayEvent(ev)) return eventWhenText(ev);
  const day = dayHeadingLabel(localDate(ev.start_datetime));
  if (ev.all_day) return `${day} · ${t('calendar.allDay')}`;
  // DIE SPANNE BRICHT NICHT (R19, Critique 2026-10-16): im 320px-Popover
  // brach "Donnerstag, 22. Oktober, 09:00 - | 10:30 Uhr" mitten im Bereich.
  // Geschuetzte Leerzeichen halten die Spanne zusammen, umbrechen darf die
  // Zeile nur nach dem Tag.
  return `${day}, ${unbreakable(timeSpanText(ev.start_datetime, ev.end_datetime))}`;
}

/**
 * Leerzeichen als geschuetzte, und nach einem Bindestrich ein Wortverbinder
 * (U+2060): hinter "-" darf eine Zeile sonst auch vor einem geschuetzten
 * Leerzeichen brechen (UAX #14, LB12a). Der Text bricht nicht in sich um.
 */
export function unbreakable(text: string) {
  return String(text).replace(/ /g, '\u00a0').replace(/-/g, '-\u2060');
}

/**
 * Der Kopf der Termin-Leseansicht (components/detail-view/index.ts `headMarkup`):
 * Farbpunkt des Kalenders, die Zeit in Worten, die Personen als Avatare. Ein
 * frei eingetragener Name ohne Konto (`assigned_name`) hat kein Bild und
 * bleibt deshalb eine Zeile (`renderEventDetail`).
 */
export function eventDetailHead(ev: CalendarEventDetail) {
  return {
    dot: resolveEventBackground(ev),
    subtitle: eventWhenRelative(ev),
    subtitleLabel: t('calendar.detailWhen'),
    // Die Absage im Kopf (#2499): das Erste, was der Dialog sagt.
    facts: isProviderCancelled(ev) ? [t('calendar.cancelled')] : [],
    people: ev.assigned_users ?? [],
    peopleLabel: t('calendar.assignedLabel'),
  };
}

/** Die Kartensuche zu einem Ortstext, oder '' wenn es nichts zu suchen gibt. */
export function eventMapUrl(location: string | null | undefined) {
  return mapsLink(location)?.href ?? '';
}

/**
 * Ort in einer Karte öffnen (#1110) und ihn kopieren (#2535) - als ausdrückliche
 * Aktionen, nicht als Link auf dem Ortstext: `location` ist Freitext, und "Zoom"
 * oder "Raum 3B" sind keine Adresse. Die Aktion behauptet das nie, der Link wird
 * erst beim Antippen benutzt. Welche Karten-App, entscheidet utils/maps.ts.
 *
 * ALS FOLGEAKTIONEN DER ORT-ZEILE (R10 L6, A2 P3), nicht mehr in der Fusszeile:
 * dort stand die Karte neben Loeschen und Bearbeiten und brach den Fuss auf drei
 * Reihen (mobil 133px). Sie schreiben nichts und gehoeren deshalb auch einem
 * Nur-lesen-Nutzer - kein `readOnly()` hier.
 */
function mapRowAction(ev: CalendarEventDetail) {
  const location = fmtLocation(ev.location).trim();
  if (!location) return null;
  // Ein Besprechungslink bekommt keine Karte (utils/maps.ts), aber bleibt unveraendert kopierbar.
  return [
    ...(eventMapUrl(ev.location)
      ? [{ id: 'detail-open-map', label: t('calendar.openInMap'), icon: 'map-pin', onClick: () => openInMaps(location) }]
      : []),
    { id: 'detail-copy-address', label: t('common.copyAddress'), icon: 'copy', onClick: () => copyAddress(locationToCopy(ev.location)) },
  ];
}

/**
 * Die Leseinformationen eines Termins.
 *
 * Wiederholung, Erinnerungen und Sichtbarkeit standen bisher nur im
 * Bearbeitungsformular - wer wissen wollte, ob ein Termin wöchentlich
 * wiederkehrt, musste ihn zum Bearbeiten öffnen.
 */
/** Read-only summary of a synced calendar's reminder rule on the event (#1408). */
function formatCalendarRuleOffsets(offsets: number[] | null | undefined): string {
  if (!Array.isArray(offsets) || !offsets.length) return '';
  const labels = REMINDER_OFFSETS();
  return offsets
    .map((min) => {
      const match = labels.find((o) => o.value === String(min));
      return match ? match.label : `${min} min`;
    })
    .join(', ');
}

export function renderEventDetail(ev: CalendarEventDetail, reminders: CalendarReminder[] = []) {
  return [
    { icon: 'calendar', label: t('calendar.detailCalendar'), node: calendarChipNode(ev) },
    // WANN und WER stehen seit R18 im Kopf (eventDetailHead): die Zeit in
    // Worten, die Personen als Avatare. Eine Zeile bleibt nur fuer den frei
    // eingetragenen Namen ohne Konto - er hat kein Bild fuer den Kopf.
    // Zone und Start der Serie: ein UNTIL mit Uhrzeit endet an ihrem Ortstag (#1974).
    recurrenceRow(ev.recurrence_rule, { seriesZone: ev.tzid, seriesStart: ev.start_datetime }),
    { icon: 'map-pin', label: t('calendar.locationLabel'), value: ev.location ? fmtLocation(ev.location) : '', action: mapRowAction(ev) },
    ev.assigned_users?.length ? null : assignedRow([], t('calendar.assignedLabel'), ev.assigned_name || ''),
    {
      icon: 'bell',
      label: reminders.length > 1 ? t('reminders.sectionTitlePlural') : t('reminders.sectionTitle'),
      value: reminderSummary(ev, reminders),
    },
    {
      icon: 'bell-ring',
      label: t('calendar.ruleReminderLabel'),
      value: formatCalendarRuleOffsets(ev.cal_reminder_offsets),
    },
    visibilityRow(ev.visibility),
    // Nur wenn markiert (#647): eine Zeile „Countdown: nein" an jedem Termin
    // wäre ein Feld, das die Leseansicht erklärt statt sie zu beantworten. Die
    // Detailansicht lässt leere Werte ohnehin weg.
    { icon: 'hourglass', label: t('dashboard.countdownTitle'), value: ev.countdown ? t('calendar.countdownDetail') : '' },
    { icon: 'minus', label: t('calendar.markerLabel'), value: ev.is_marker ? t('calendar.markerDetail') : '' },
    {
      icon: 'align-left',
      label: t('calendar.descriptionLabel'),
      value: ev.description ? truncateDescription(ev.description, 500) : '',
      multiline: true,
    },
    { icon: 'paperclip', label: t('calendar.attachmentLabel'), node: attachmentNode(ev) },
  ];
}

/**
 * DER TERMIN UEBER DER UEBERSICHT (Critique R22, D3). Die Zeilen des
 * Heute-Blatts und der Termin-Kachel fuehrten auf `/calendar?open=..` - der
 * Tipp verliess die Uebersicht, waehrend eine Aufgabe in derselben Liste ihr
 * Blatt ueber ihr oeffnete (`openTaskById`). Jetzt geht auch der Termin als
 * Blatt ueber der Seite auf, aus der getippt wurde (mit Anker am Desktop als
 * Popover) - dieselbe Ansicht wie im Kalender (openEventDetail).
 *
 * BEARBEITEN UND LOESCHEN BLEIBEN DORT (R22-F, F1 Punkt 1). Bis dahin trug
 * das Blatt nur "Im Kalender oeffnen": Formular und Loeschen hingen am
 * Zustand der Kalenderseite (Mitglieder, Kalender, Praeferenzen, Neuzeichnen
 * der Ansicht), und Bearbeiten hiess, die Uebersicht zu verlassen. Jetzt holt
 * das Blatt, was das Formular braucht, selbst (loadAwayFormContext, neben dem
 * Oeffnen her - die Leseansicht wartet nicht darauf), und nach Speichern,
 * Zuruecksetzen oder Loeschen meldet es sich bei der Seite darunter
 * (`onChanged`) statt eine Kalenderansicht neu zu zeichnen, die nicht steht.
 * Beim Loeschen blendet `onRemoving` die Zeilen des Termins fuer die
 * Rueckgaengig-Frist aus, wie der Kalender seinen Chip. Der Fuss ist damit
 * derselbe wie im Kalender ([Loeschen] ... [Bearbeiten]); "Im Kalender
 * oeffnen" daneben entfiel - es war der Umweg zum Bearbeiten, und als dritter
 * Knopf brach es den Fuss im Popover (286px) in drei Zeilen.
 *
 * Ein Vorkommen einer Serie kommt aus dem Tag (`date`), wie beim Deep-Link
 * des Kalenders (findDeepLinkedOccurrence): ohne es zeigte das Blatt den
 * Serienstart.
 *
 * DAS FORMULAR BRAUCHT SEIN SEITENBLATT (DW p7, Nachtrag zu U2). Farbwahl,
 * Symbolwahl, Anhang und die Abstaende der Datumszeilen stehen in
 * calendar.css, und der Router laedt es nur fuer die Kalenderseite: ueber
 * der Uebersicht stand "Farbe" ohne einen einzigen Farbknopf (0px hoch).
 * Geliehen wird es wie beim Anlegen (openNewEvent) fuer die Lebenszeit der
 * Seite darunter (`signal`, lendPageStyle) - neben dem Oeffnen her, die
 * Leseansicht wartet nicht darauf, das Formular schon (`ready`).
 * @param {string|number} id
 * @param {{ date?: string|null, anchor?: HTMLElement|null, user?: object|null,
 *           onChanged?: () => (void|Promise<void>),
 *           onRemoving?: (scope: object, removing: boolean) => void,
 *           signal?: AbortSignal|null }} [options]
 */
export async function openEventById(id: string | number, { date = null, anchor = null, user = null, onChanged = null, onRemoving = null, signal = null }: { date?: string | null; anchor?: HTMLElement | null; user?: CalendarViewer | null; onChanged?: (() => void | Promise<void>) | null; onRemoving?: ((scope: object, removing: boolean) => void) | null; signal?: AbortSignal | null } = {}) {
  // Steht die Kalenderseite, gehoert der Zustand ihr; sonst holt das Blatt
  // ihn selbst, und zwar sofort - parallel zum Termin.
  const away = hostedHere() ? null : {
    onChanged,
    onRemoving,
    ready: Promise.all([loadAwayFormContext(user), lendPageStyle('/styles/calendar.css', signal)]).catch(() => {}) as Promise<void>,
  };
  const res = await api.get(`/calendar/${encodeURIComponent(String(id))}`);
  if (!res?.data) throw new Error(t('calendar.loadError'));
  const base = localizeBirthdayEvent(res.data) as CalendarEventDetail;
  const day = validDateParam(date) || localDate(base.start_datetime);
  let ev = base;
  if (base.recurrence_rule && day) {
    try {
      const range = await api.get(`/calendar?from=${day}&to=${day}`);
      ev = findDeepLinkedOccurrence((range?.data ?? []).map(localizeBirthdayEvent) as CalendarEvent[], base, day)!;
    } catch { /* der Serienstart bleibt die Antwort - besser als kein Blatt */ }
  }
  // Haushaltshilfe-Besuche haben ihr eigenes Modul (wie openEventDetail).
  if (ev.housekeeping_visit_id) {
    navigate(`/housekeeping?editVisit=${ev.housekeeping_visit_id}`);
    return;
  }
  calState._away = away;
  await openEventDetail(ev, anchor, { formReady: away?.ready });
}

/**
 * EIN NEUER TERMIN UEBER EINER FREMDEN SEITE (DW, Ulas U2). "+ Neu > Termin"
 * auf der Uebersicht wechselte hierher und klickte den FAB - die Uebersicht
 * war weg, und nach dem Speichern stand man im Kalender. Jetzt geht dasselbe
 * Formular wie am FAB ueber der aufrufenden Seite auf (der Weg von
 * openEventById fuers Bearbeiten), und nach dem Speichern meldet es sich bei
 * ihr (`onChanged`, notifyAwayChanged) statt eine Ansicht neu zu zeichnen,
 * die nicht steht.
 *
 * Das Formular wird aus dem Zustand gebaut (Mitglieder, eigene Kalender,
 * Praeferenzen), also wartet es auf loadAwayFormContext - und auf calendar.css
 * (Farbwahl, Erinnerungszeilen), geliehen fuer die Lebenszeit der Seite
 * darunter (`signal`, lendPageStyle). Der Tag ist heute im Haushalt: Ansicht
 * und Cursor, nach denen der FAB hier waehlt (newEventDate), stehen nicht.
 * Scheitert das Laden, wirft der Aufruf - der Aufrufer nimmt den Weg ins Modul.
 * @param {{ user?: object|null, onChanged?: () => (void|Promise<void>), signal?: AbortSignal|null }} [options]
 */
export async function openNewEvent({ user = null, onChanged = null, signal = null }: { user?: CalendarViewer | null; onChanged?: (() => void | Promise<void>) | null; signal?: AbortSignal | null } = {}) {
  if (readOnly() || signal?.aborted) return;
  await Promise.all([loadAwayFormContext(user), lendPageStyle('/styles/calendar.css', signal)]);
  // DIE SEITE DARUNTER IST GEGANGEN, waehrend geladen wurde (Review p11): das
  // Formular ginge sonst ueber der neuen Seite auf, und `_away` meldete das
  // Speichern einer Seite, die nicht mehr steht.
  if (signal?.aborted) return;
  calState._away = { onChanged, onRemoving: null, ready: Promise.resolve() };
  openEventModal({ mode: 'create', date: todayKey() });
}

/**
 * Was das Terminformular braucht, ohne dass die Kalenderseite stand:
 * Mitglieder (Zuweisung, Sichtbarkeit), eigene Kalender, die Praeferenzen und
 * der Speicherort fuer Anhaenge - dieselben vier Aufrufe wie render().
 */
async function loadAwayFormContext(user: CalendarViewer | null) {
  state.today = todayKey();
  if (user) {
    state.currentUserId = user.id ?? null;
    state.user = user;
  }
  const [,, prefsRes, documentOptionsRes] = await Promise.all([
    loadUsers(),
    loadLocalCalendars(),
    api.get('/preferences').catch(() => ({ data: {} })),
    api.get('/documents/meta/options').catch(() => ({ data: {} })),
  ]);
  applyEventFormPreferences(prefsRes?.data, documentOptionsRes?.data);
}

/**
 * Der einzige Einstieg in einen bestehenden Termin. Ohne Anker (Deep-Link,
 * Suchtreffer) wird daraus ein Sheet, mit Anker am Desktop ein Popover.
 * `formReady`: das Formular wartet zusaetzlich darauf (Termin ueber einer
 * fremden Seite, openEventById).
 */
export async function openEventDetail(ev: CalendarEventDetail, anchor: HTMLElement | null = null, { pane = null, formReady: formReadyExtra = null }: { pane?: HTMLElement | null; formReady?: Promise<void> | null } = {}) {
  // Haushaltshilfe-Besuche werden in ihrem eigenen Modul bearbeitet; der Umweg
  // über eine Detailansicht führte sonst ins Leere. (In der Detailspalte der
  // Agenda stehen sie gar nicht erst zur Wahl - agendaMdId().)
  if (ev?.housekeeping_visit_id) {
    navigate(`/housekeeping?editVisit=${ev.housekeeping_visit_id}`);
    return;
  }

  // Die Erinnerungen kosten einen eigenen Serveraufruf; alles andere steckt
  // schon im Termin. Früher wurde davor gewartet, und der Antipp-Moment - der
  // einzige, dessen ganzer Zweck Leichtigkeit ist - blieb einen Roundtrip lang
  // stumm. Jetzt läuft der Aufruf neben dem Öffnen her und die Zeile kommt
  // nach. Die Sync-Ziele braucht nur das Formular, die lädt erst dessen mount().
  let reminders: CalendarReminder[] = [];
  const remindersReady = loadReminderForEvent(reminderOwnerId(ev)).then((r) => { reminders = r; });
  // Das Formular braucht beides: die Erinnerungen und - ueber einer fremden
  // Seite - Mitglieder, Kalender und Praeferenzen (openEventById).
  const formReady = Promise.all([remindersReady, formReadyExtra]);

  // LOESCHEN, ZURUECKSETZEN UND BEARBEITEN FALLEN WEG, DIE KARTE BLEIBT (#467).
  // "In Karte oeffnen" ist der einzige Eintrag dieser Fusszeile, der nichts
  // schreibt - er gehoert deshalb auch einem Nur-lesen-Nutzer. Die Liste faengt
  // bei `calendar: read` leer an und nimmt unten nur noch ihn auf.
  const locked = !mayChangeEvent(ev);
  const actions: DetailAction[] = locked ? [] : [{
    id: 'detail-delete',
    label: t('common.delete'),
    variant: 'danger-outline',
    icon: 'trash-2',
    align: 'start',
    // force + await: Löschen entscheidet über die Eingaben mit, eine
    // Verwerfen-Frage davor wäre die zweite Rückfrage für dieselbe
    // Entscheidung. Der await hält das Löschen zurück, bis der Overlay-Slot
    // wirklich frei ist - requestDeleteEvent öffnet bei Serien selbst einen
    // Dialog, und das Shared-Modal kennt kein Stacking.
    onClick: async ({ close }) => {
      await close({ force: true });
      await requestDeleteEvent(ev);
      // Mit dem Termin ist sein Chip weg, von dem aus die Ansicht aufging. Bei
      // einer Serie fragt requestDeleteEvent erst nach; der Dialog verwirft den
      // Merker beim Oeffnen, und der Aufruf tut dann nichts (#1083).
      refocusAfterRender();
    },
  }];

  // ICS-Abos: Ein lokal geänderter Termin lässt sich auf das Original
  // zurücksetzen. Die Aktion gehört zum Objekt, also in die Fußzeile - als
  // seltene Handlung ins Fuß-Mehr (`more: true`, detail-view.ts; R24, Übergabe
  // aus S6): als Geisterknopf faltete sie mobil zum bloßen Zeichen neben
  // Löschen und Bearbeiten.
  if (ev.external_source === 'ics' && ev.user_modified === 1 && !locked) {
    actions.push({
      id: 'detail-ics-reset',
      label: t('calendar.ics.reset'),
      icon: 'rotate-ccw',
      more: true,
      onClick: ({ close }) => resetIcsEvent(ev, close),
    });
  }

  // Beides steht unter den Angaben, auch nach dem Nachtragen der Erinnerungen
  // (`view.update` ersetzt ALLE Zeilen).
  const icsHint = icsSourceHint(ev);
  const hints = [
    ...(icsHint ? [{ icon: 'rss', label: '', value: icsHint, multiline: true }] : []),
    // Fremd ohne Recht (R23): der Grund, warum Bearbeiten fehlt.
    ...(locked && !readOnly() && ev.creator_name
      ? [{ icon: 'eye', label: '', value: t('common.foreignReadOnlyHint', { name: ev.creator_name }), multiline: true }]
      : []),
  ];

  // DUPLIZIEREN FOLGT DEM SCHREIBRECHT AM KALENDER, nicht dem Recht am
  // Original (#1632): die Kopie ist ein neuer Termin, auch von einem fremden
  // oder abonnierten. Wie bei Rezepten im Fuss-Mehr (R24).
  if (!readOnly()) {
    actions.push({
      id: 'detail-duplicate',
      label: t('calendar.duplicateEvent'),
      icon: 'copy',
      more: true,
      onClick: async ({ close }) => {
        await close({ force: true });
        // Wie beim Bearbeiten: das Formular braucht Erinnerungen und Kontext,
        // und wer inzwischen anderes geoeffnet hat, bekommt es nicht darueber.
        const wish = beginModalOpen();
        await formReady;
        if (wish.aborted) return;
        openDuplicateEvent(ev, reminders);
        // Greift nur, wenn kein Dialog aufging: sonst haelt das Formular den Fokus.
        refocusAfterRender();
      },
    });
  }

  // One node for the life of this view: `view.update` below must not redraw it and
  // drop what was typed.
  const comments = eventCommentsRow(ev, formReady);

  const view = openDetailView({
    title: ev.title,
    // Kopf statt Farbstreifen (R18): Farbpunkt, Zeit in Worten, Personen.
    head: eventDetailHead(ev),
    anchor,
    // Die Detailspalte der Agenda (Liste + Detail): dieselbe Ansicht, rechts
    // neben der Liste statt als Popover. Bearbeiten steht dort im Kopf und
    // fuehrt ins Formular-Modal (`edit.standalone`).
    pane: pane ?? undefined,
    sections: [
      ...renderEventDetail(ev, reminders),
      ...hints,
      comments,
    ],
    actions,
    // Ohne `edit` baut die geteilte Ansicht keinen Bearbeiten-Knopf
    // (components/detail-view/index.ts) - dasselbe Muster wie in der Aufgabenansicht.
    edit: locked ? undefined : {
      label: t('common.edit'),
      title: t('calendar.editEvent'),
      // Bearbeiten ist die Hauptaktion unten (detail-view.ts,
      // withPrimaryEdit); Löschen bleibt zurückgenommen am Anfang (Critique
      // 2026-09-24, Persona Casey).
      // Das Formular wartet auf die Erinnerungen, die Leseansicht nicht. Ohne
      // diese Sperre baute ein sofortiger Klick auf „Bearbeiten" das Formular
      // ohne Erinnerungszeilen auf - und saveEvent löscht die Erinnerungen des
      // Termins, wenn es keine Zeile findet.
      ready: formReady,
      mount: (panel: HTMLElement, pane: HTMLElement) => {
        pane.insertAdjacentHTML('beforeend', buildEventModalContent({ mode: 'edit', event: ev, reminder: reminders }));
        wireEventForm(panel, { mode: 'edit', event: ev, reminder: reminders });
      },
      // Am Desktop bleibt der gewohnte Weg: Popover zu, Formular auf.
      standalone: async () => {
        // Wer waehrend des Wartens einen anderen Dialog oeffnet oder die
        // Seite verlaesst, bekommt das Formular nicht darueber gelegt (#1997).
        const wish = beginModalOpen();
        await formReady;
        if (wish.aborted) return;
        openEventModal({ mode: 'edit', event: ev, reminder: reminders });
      },
    },
  });

  // Die Erinnerungszeile nachtragen. Zeilen ohne Inhalt fallen ohnehin weg, ein
  // Termin ohne Erinnerung bewegt sich also gar nicht. `update` verwirft sich
  // selbst, wenn der Nutzer inzwischen etwas anderes geöffnet hat.
  await remindersReady;
  const shown = remindersShownInDetail(ev, reminders);
  if (shown.length) view.update([...renderEventDetail(ev, shown), ...hints, comments]);
}

/**
 * The comment thread of an event (#3799). `ready` is the context a foreign page is
 * still loading (members, the signed-in person).
 */
function eventCommentsRow(ev: CalendarEventDetail, ready?: Promise<unknown>) {
  return {
    icon: 'message-square',
    label: t('tasks.commentsLabel'),
    multiline: true,
    node: commentThreadNode({
      path: `/calendar/${ev.id}/comments`,
      mayWrite: !readOnly(),
      commentGone: 'calendar_comment_not_found',
      recordGone: 'calendar_event_not_found',
      ctx: {
        get users() { return state.users; },
        get currentUserId() { return state.user?.id ?? null; },
        get isAdmin() { return state.user?.role === 'admin'; },
      },
    }, ready),
  };
}

/**
 * Die Erinnerungen, die die Leseansicht an DIESEM Termin nennt (#2687).
 *
 * An einer Serie haengen sie am Master, und jedes Vorkommen laedt dieselben
 * Zeilen. Genannt werden sie nur an dem Vorkommen, an dem sie sich melden: ein
 * „1 Tag vorher" an einem Vorkommen, das still bleibt, verspricht etwas, das
 * niemand haelt. Die Antwort ist die der Glocke in der Liste (`has_reminder`,
 * vom Server), damit Liste und Leseansicht nicht zwei Regeln haben. Das
 * Formular bekommt weiter alle Zeilen - es bearbeitet die Erinnerungen der
 * Serie. Ein einzelner Termin und eine Antwort ohne das Feld nennen, was
 * geladen wurde.
 */
export function remindersShownInDetail(
  ev: { has_reminder?: boolean; recurrence_rule?: string | null; is_recurring_instance?: unknown; is_occurrence_override?: unknown } | null | undefined,
  reminders: CalendarReminder[],
): CalendarReminder[] {
  const ofSeries = Boolean(ev?.recurrence_rule || ev?.is_recurring_instance || ev?.is_occurrence_override);
  return ofSeries && ev?.has_reminder === false ? [] : reminders;
}
