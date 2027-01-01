/**
 * Date helpers: day keys, view ranges, period steps, deep links, attachment helpers.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t, formatTime, timeSuffix, parseDateInput } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { monthPeriodKeys, startOfLocalWeekKey, addLocalDays, defaultDateInPeriod } from '/shared/date.ts';
import { CUSTOM_EVENT_ICON_PATHS, eventIconName, hasEventIcon, eventIconHtml } from '/utils/event-icon.ts';
import { zonedDateKey, zonedTimeKey } from '/shared/timezone.ts';
import { dateText } from '/utils/date-format.ts';
import { calState, state } from './state.ts';
import type { CalendarEvent, CalendarView } from './state.ts';
import { ATTACHMENT_IMAGE_MIME, CALENDAR_VIEW_STORAGE_KEY, DATE_KEY_RE, DAY_NAMES_LONG, DAY_NAMES_SHORT, DAY_RAIL_DAYS, LEGACY_CALENDAR_VIEW_STORAGE_KEY, MOBILE_MEDIA_QUERY, VIEWS } from './constants.ts';

/** One step of the period navigation: the unit it moves by and its length in days (0 for a month). */
export interface PeriodStep {
  unit: 'month' | 'week' | 'day' | 'days';
  days: number;
}

// --------------------------------------------------------
// Datumshelfer
// --------------------------------------------------------

export function pad(n: number): string { return String(n).padStart(2, '0'); }

export function isoDate(d: Date): string { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

export function normalizeCalendarView(view: string | null, fallback: CalendarView = 'month'): CalendarView {
  return VIEWS.includes(view as CalendarView) ? view as CalendarView : fallback;
}

export function defaultCalendarViewFromState({ savedView = null, isMobile = false }: { savedView?: string | null; isMobile?: boolean } = {}): CalendarView {
  return normalizeCalendarView(savedView, isMobile ? 'agenda' : 'month');
}

/** The views the switcher offers: People needs more width than a phone has (#1062). */
export function offeredViews(): CalendarView[] {
  return isMonthSplit() ? VIEWS.filter((view) => view !== 'people') : VIEWS;
}

export function defaultCalendarView() {
  try {
    const saved = localStorage.getItem(CALENDAR_VIEW_STORAGE_KEY)
      ?? localStorage.getItem(LEGACY_CALENDAR_VIEW_STORAGE_KEY);
    const isMobile = window.matchMedia?.('(max-width: 767px)').matches ?? false;
    // Phones are not offered the People view (#1062): they open the agenda, the stored choice stays.
    return defaultCalendarViewFromState({ savedView: saved === 'people' && isMonthSplit() ? 'agenda' : saved, isMobile });
  } catch {
    return defaultCalendarViewFromState();
  }
}

export function setSavedCalendarView(view: CalendarView): void {
  if (!VIEWS.includes(view)) return;
  try {
    localStorage.setItem(CALENDAR_VIEW_STORAGE_KEY, view);
  } catch {}
}

export function getRangeForView(view: CalendarView, cursor: string): { from: string; to: string } {
  if (view === 'month') return getMonthRange(cursor);
  if (view === 'week') {
    const mobile = window.matchMedia?.(MOBILE_MEDIA_QUERY).matches ?? false;
    return getWeekRange(cursor, { mobile });
  }
  // The day blocks show the whole week at every width (#1757).
  if (view === 'blocks') return getWeekRange(cursor);
  // People always shows the whole week (#1062).
  if (view === 'people') return getWeekRange(cursor);
  // Der Tag laedt die Folgetage mit: am Desktop stehen sie als Seitenspalte
  // neben dem Stundenraster (renderDayRail).
  if (view === 'day') return { from: cursor, to: addDays(cursor, DAY_RAIL_DAYS) };
  if (view === 'agenda') return getAgendaRange(cursor);
  return getMonthRange(cursor);
}

// Der Kalendertag eines gespeicherten Termin-Zeitpunkts in der Anzeigezone
// (#829 Teil 3). Vorher stand hier die Zone des Browsers; ein extern
// synchronisierter Termin sprang damit auf einem Gerät in einer anderen Zone auf
// den Nachbartag, während ein von Hand angelegter (zonenlose Wanduhrzeit)
// stehenblieb - zwei Termine derselben Uhrzeit an zwei Tagen.
export function localDate(str: string | null | undefined): string {
  if (!str || str.length <= 10) return (str || '').slice(0, 10);
  return zonedDateKey(str);
}

// Geprueft wird derselbe Wert, der zurueckgeht: nur so erkennt CodeQL den
// verankerten Test als Bereinigung des URL-Parameters (js/xss, #2142).
export function validDateParam(value: string | null | undefined): string {
  const text = String(value || '');
  return DATE_KEY_RE.test(text) ? text : '';
}

/**
 * Ein TAG als Ziel, ohne Termin: `/calendar?date=YYYY-MM-DD`.
 *
 * Der Wochenstreifen der Uebersicht fuehrt jeden seiner sieben Tage hierher.
 * Bis dahin las diese Seite `date` nur zusammen mit `open` - als Vorkommen
 * eines Termins -, und ein Tag allein oeffnete kommentarlos den heutigen
 * Monat. Ziel ist die Tagesansicht, und zwar wie der Drill-in aus der
 * Monatszelle als NAVIGATION, nicht als Einstellung: gespeichert wird die
 * Ansicht nur in der Tablist (siehe switchToDayView).
 * @returns {string} der Tag oder '' (kein Tag-Link, ungueltig oder mit `open`)
 */
/**
 * Der Termin-Link aus `?open=`: `{ id, date }` oder null.
 *
 * Zwei Formen: der Zahl-Link der globalen Suche (`?open=12`, Tag optional aus
 * `&date=`) und die Auswahl der Agenda-Detailspalte (`?open=12.2026-10-14`,
 * siehe agendaMdId). Die zweite schreibt die Spalte selbst in die Adresse; las
 * der Aufbau nur die erste, setzte ein Neuladen oder ein geteilter Link den
 * Cursor auf heute zurueck, der Tag lag ausserhalb der geladenen Agenda, und
 * die Auswahl fiel weg. Der Tag der Auswahl gewinnt vor `&date=` - er ist
 * Teil derselben Adresse, die die Spalte geschrieben hat.
 */
export function openDeepLink(params: URLSearchParams): { id: string; date: string } | null {
  const m = /^(\d+)(?:\.(\d{4}-\d{2}-\d{2}))?$/.exec(String(params.get('open') ?? ''));
  if (!m) return null;
  return { id: m[1], date: validDateParam(m[2]) || validDateParam(params.get('date')) };
}

/**
 * `?date=today` (App-Shortcut des Manifests, #3009): der Manifest-Eintrag
 * traegt eine feste Adresse, und `today` waere als `YYYY-MM-DD` erst am Tag
 * der Installation richtig. Er meint das Heute DES HAUSHALTS (`state.today`,
 * nicht das des Geraets) - jeder andere Wert behaelt seine bisherige
 * Bedeutung und laeuft weiter durch validDateParam().
 */
export function dayDeepLinkDate(params: URLSearchParams): string {
  if (params.get('open')) return '';
  const raw = params.get('date');
  if (raw === 'today') return state.today;
  return validDateParam(raw);
}

export function deepLinkTargetDate(initialEvent: CalendarEvent | null | undefined, dateParam: string | null | undefined): string {
  return validDateParam(dateParam) || localDate(initialEvent?.start_datetime);
}

export function findDeepLinkedOccurrence(events: CalendarEvent[], initialEvent: CalendarEvent | null | undefined, targetDate: string): CalendarEvent | null {
  if (!initialEvent) return null;
  return events.find(
    (ev) => ev.id === initialEvent.id && localDate(ev.start_datetime) === targetDate
  ) || initialEvent;
}

// Die Uhrzeit eines gespeicherten Termin-Zeitpunkts in der Anzeigezone (#829).
export function localTime(str: string | null | undefined): string {
  if (!str || str.length <= 10) return '00:00';
  return zonedTimeKey(str);
}

export function addMonths(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setMonth(d.getMonth() + n);
  return isoDate(d);
}

export function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

// Erster Tag der Woche, die `dateStr` enthält, gemäß haushaltweitem Wochenstart
// (state.weekStart als getDay()-Index). Standard Montag - wie zuvor getMondayOf.
export function startOfWeekOf(dateStr: string, weekStart = state.weekStart): string {
  const d = new Date(dateStr + 'T00:00:00');
  const diff = (d.getDay() - weekStart + 7) % 7;
  d.setDate(d.getDate() - diff);
  return isoDate(d);
}

// Ein Tag mit Wochentag fuer Tageskoepfe und Zellen-Labels ("Samstag, 24.10.").
// Der Datumsteil kommt aus dateText (utils/date-format.ts): das Jahr nur
// ausserhalb des laufenden, wie ueberall in der App. Ohne Wochentag schreibt
// der Kalender direkt dateText. Die Periodenkoepfe (Tag, Woche, Agenda)
// tragen das Jahr immer, wie "Oktober 2026" im Monat: beim Blaettern ist
// es die Orientierung (benannte Ausnahme, DESIGN.md).
export function dayHeadingText(dateStr: string, { long = false, year = false }: { long?: boolean; year?: boolean } = {}): string {
  const d = new Date(dateStr + 'T00:00:00');
  const wd = long ? DAY_NAMES_LONG()[d.getDay()] : DAY_NAMES_SHORT()[d.getDay()];
  return `${wd}, ${dateText(dateStr, { year })}`;
}

// hourGutterLabel()/compactHourLabel(): die Beschriftung der Stundenachse
// steht im geteilten Zeitraster (utils/time-grid.ts).

export function formatDateTime(datetimeStr: string | null | undefined): string {
  if (!datetimeStr) return '';
  const date    = localDate(datetimeStr);
  const hasTime = datetimeStr.length > 10;
  const time    = hasTime ? formatTime(datetimeStr) : '';
  return time ? `${dateText(date)} ${time} ${timeSuffix()}`.trimEnd() : dateText(date);
}

export function calendarMetaIconHtml(icon: string): string {
  return `<i data-lucide="${icon}" class="calendar-meta-icon icon-sm" aria-hidden="true"></i>`;
}

export function calendarRepeatIconHtml(event: CalendarEvent | null | undefined): string {
  if (!event?.recurrence_rule && !event?.is_recurring_instance) return '';
  return `<span class="calendar-repeat-icon" role="img" aria-label="${esc(t('calendar.recurringEvent'))}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>`;
}

/**
 * DIE GLOCKE: an diesem Termin meldet sich eine Erinnerung des Betrachters
 * (`has_reminder`, services/reminder-flags.js auf dem Server). Bis hierher
 * stand die Erinnerung nur unten im Formular und in der Leseansicht; aus der
 * Liste heraus war nicht zu sehen, ob ein Termin sich meldet. An einer Serie
 * steht sie nur an dem Vorkommen, zu dem die Erinnerung gehoert (#2687) - das
 * entscheidet der Server, hier wird nur gezeichnet.
 *
 * Der Name ist das Wort der Leseansicht (`reminders.sectionTitle`), wie die
 * Serienmarke das Wort der Serie traegt - kein neuer Schluessel.
 */
export function calendarReminderIconHtml(event: { has_reminder?: boolean } | null | undefined): string {
  if (event?.has_reminder !== true) return '';
  return `<span class="calendar-reminder-icon" role="img" aria-label="${esc(t('reminders.sectionTitle'))}"><i data-lucide="bell" class="icon-sm" aria-hidden="true"></i></span>`;
}

/**
 * Die Glyphen vor einem Termintitel, in JEDER Ansicht dieselben: das Icon nur,
 * wenn jemand eines gewaehlt hat (hasEventIcon()), die Serienmarke immer bei
 * einer Serie. Beide in der Tinte des Titels (calendar.css), nicht im Vollton
 * der Terminfarbe - eine freie Nutzerfarbe als Vordergrund haelt keinen
 * Kontrast zu (User-Farben-Regel), und die Farbe steht schon in der Kante.
 * `compact` (12px) im Raster, 16px in der Listenzeile neben dem groesseren
 * Titel.
 *
 * DIE GLOCKE IST DIE AUSNAHME VON "IN JEDER ANSICHT DIESELBEN" und steht nur,
 * wo der Aufrufer `reminder` setzt: in den Listenzeilen (Agenda, Tagesliste
 * unter dem Monat, Suche) und in der Tagesansicht, wo der Block die volle
 * Breite hat. Im Monats- und Wochenraster nicht: dort kostet jede Marke den
 * Titel Zeichen (siehe die Serienmarke, die im schmalen Monat schon weicht),
 * und eine Erinnerung ist eine Auskunft fuer die eine Person, nicht ein
 * Merkmal des Termins wie Serie und Icon.
 */
export function eventGlyphsHtml(ev: CalendarEvent, { compact = true, reminder = false }: { compact?: boolean; reminder?: boolean } = {}): string {
  const icon = hasEventIcon(ev.icon)
    ? eventIconHtml(ev.icon, compact ? 'event-icon event-icon--compact' : 'event-icon')
    : '';
  return `${calendarCancelledMarkHtml(ev, { compact })}${icon}${calendarRepeatIconHtml(ev)}${reminder ? calendarReminderIconHtml(ev) : ''}`;
}

/** Vom Anbieter abgesagt (#2499), per STATUS:CANCELLED aus ICS-Abo, CalDAV oder iCloud. */
export function isProviderCancelled(ev: CalendarEvent | null | undefined): boolean {
  return ev?.provider_status === 'CANCELLED';
}

/**
 * DIE ABSAGE STEHT NUR IM KALENDER (#2499): ein Termin, den der Anbieter
 * absagt, aber stehen laesst, bleibt hier sichtbar, damit niemand fragt, wo er
 * hin ist - alle anderen Flaechen lassen ihn aus (Server). Die Marke steht vor
 * den uebrigen Glyphen; der Titel dahinter ist durchgestrichen und tritt in
 * die Sekundaertinte zurueck (calendar.css, Geschwister-Selektor - keine
 * Klasse an jeder der acht Chip-Wurzeln). Im Raster ein Icon mit Namen, in
 * der Listenzeile das Wort: dort ist Platz, und ein Wort braucht keine
 * Legende.
 */
function calendarCancelledMarkHtml(ev: CalendarEvent, { compact = true }: { compact?: boolean } = {}): string {
  if (!isProviderCancelled(ev)) return '';
  const label = esc(t('calendar.cancelled'));
  if (!compact) return `<span class="calendar-cancelled-mark calendar-cancelled-mark--word">${label}</span>`;
  return `<span class="calendar-cancelled-mark" role="img" aria-label="${label}" title="${label}"><i data-lucide="calendar-x" class="icon-sm" aria-hidden="true"></i></span>`;
}

export function eventIconElement(icon: string | null | undefined, className = 'event-icon'): Element {
  const name = eventIconName(icon);
  const customPaths = CUSTOM_EVENT_ICON_PATHS[name as keyof typeof CUSTOM_EVENT_ICON_PATHS];
  if (customPaths) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', `${className} event-icon--custom`);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    for (const pathData of customPaths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', pathData);
      svg.append(path);
    }
    return svg;
  }

  const el = document.createElement('i');
  el.className = className;
  el.dataset.lucide = name;
  el.setAttribute('aria-hidden', 'true');
  return el;
}

export function isImageAttachment(mime: string | null | undefined): boolean {
  return ATTACHMENT_IMAGE_MIME.has(String(mime || '').toLowerCase());
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(t('calendar.attachmentReadError')));
    reader.readAsDataURL(file);
  });
}

function attachmentDataUrl(data: string | null | undefined, mime: string | null | undefined): string {
  const raw = String(data || '');
  if (!raw) return '';
  if (raw.startsWith('data:')) return raw;
  return mime ? `data:${mime};base64,${raw}` : raw;
}

export function hasAttachment(event: CalendarEvent | null | undefined): boolean {
  return Boolean(event?.attachment_document_id || event?.attachment_data);
}

export function attachmentUrls(event: CalendarEvent | null | undefined): { preview: string; download: string } {
  const legacyUrl = attachmentDataUrl(event?.attachment_data, event?.attachment_mime);
  return {
    preview: event?.attachment_preview_url || legacyUrl,
    download: event?.attachment_download_url || legacyUrl,
  };
}

export function truncateDescription(description: string | null | undefined, maxLength = 500): string {
  const text = String(description || '').trim();
  if (!text) return '';
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)} (...)`;
}

export function attachmentPreviewHtml(event: CalendarEvent): string {
  if (!hasAttachment(event)) return '';
  const name = esc(event.attachment_name || t('calendar.attachmentFallback'));
  const urls = attachmentUrls(event);
  return isImageAttachment(event.attachment_mime)
    ? `<img src="${esc(urls.preview)}" alt="${name}">`
    : `<a href="${esc(urls.download)}" download="${name}">${name}</a>`;
}

export function selectedAttachmentLabel(name: string | null | undefined): string {
  return t('documents.selectedFileLabel', { name: name || t('calendar.attachmentFallback') });
}

export function readDateInput(root: ParentNode, selector: string) {
  return parseDateInput(root.querySelector<HTMLInputElement>(selector)?.value || '');
}

/**
 * Das Monatsraster: wo es beginnt, wo es endet und wie viele Wochenzeilen der
 * Monat BRAUCHT - vier bis sechs, nicht immer sechs.
 *
 * Hier standen fest 42 Tage. Im September 2026 (Wochenstart Montag) war die
 * sechste Zeile damit komplett Oktober: 103px Nachbarmonat auf dem Desktop, am
 * Telefon eine Zeile Raster, die der Tagesliste darunter fehlte (Critique
 * 2026-09-24). Ladefenster und Zeichnung lesen BEIDE diese eine Rechnung -
 * zoege nur eine nach, fehlten der letzten Zeile ihre Termine oder das
 * Fenster luede eine Woche, die niemand sieht.
 */
export function monthGridSpan(dateStr: string, weekStart = state.weekStart): { from: string; to: string; weeks: number } {
  const d     = new Date(dateStr + 'T00:00:00');
  const year  = d.getFullYear();
  const month = d.getMonth();
  const firstOfMonth = new Date(year, month, 1);
  const daysInMonth  = new Date(year, month + 1, 0).getDate();
  // Bis zum gewählten Wochenstart zurückgehen (Kalenderraster).
  const startOffset = (firstOfMonth.getDay() - weekStart + 7) % 7;
  const weeks = Math.ceil((startOffset + daysInMonth) / 7);
  const gridStart = new Date(year, month, 1 - startOffset);
  const from = isoDate(gridStart);
  return { from, to: addDays(from, weeks * 7 - 1), weeks };
}

export function getMonthRange(dateStr: string, weekStart = state.weekStart): { from: string; to: string } {
  const { from, to } = monthGridSpan(dateStr, weekStart);
  return { from, to };
}

/**
 * Der gewählte Tag nach einem Monatsschritt: heute, wenn der neue Monat heute
 * enthält, sonst dessen Erster - dieselbe Hausregel wie der Vorschlag für
 * einen neuen Eintrag (defaultDateInPeriod, #737).
 *
 * Seit der Monat am Telefon einen Tag WÄHLT (Tagesliste unter dem Raster),
 * ist der Cursor dort sichtbar, und „gleiche Tageszahl" hätte vom 31. aus
 * über setMonth() still in den übernächsten Monat gerechnet. Gerechnet wird
 * deshalb vom Monatsersten aus, nie vom Cursor-Tag.
 */
export function monthStepCursor(cursor: string, dir: number, today = state.today): string {
  const { from, to } = monthPeriodKeys(addMonths(`${String(cursor).slice(0, 7)}-01`, dir));
  return defaultDateInPeriod(from, to, today);
}

/**
 * Wie weit „vor" und „zurueck" in einer Ansicht gehen - EINE Antwort fuer
 * Pfeilknoepfe, Wischen und die Kuerzel k/j, und dieselbe fuer ihre Namen
 * (periodArrowLabels). Vorher stand die Schrittweite nur in navigate(), und
 * die Knoepfe hiessen in jeder Ansicht „Zurueck"/„Weiter": in der Agenda
 * sprang „Weiter" 30 Tage, ohne dass es irgendwo stand (Critique 2026-09-24).
 *
 * DER EINGEKLAPPTE TELEFON-MONAT GEHT WOCHENWEISE, wie der Monat in Apples
 * Kalender: eingeklappt steht nur die Woche des gewaehlten Tags, und ein
 * Monatssprung darunter risse die Auswahl vom 24.09. auf den 01.10. - weg aus
 * der Zeile, die man gerade liest. Die Auswahl rueckt um sieben Tage, der
 * Monat folgt ihr, wenn sie die Grenze ueberschreitet. Aufgeklappt bleibt es
 * der Monat.
 *
 * @returns {{ unit: 'month'|'week'|'day'|'days', days: number }} `days` ist
 *   die Schrittweite in Tagen (0 beim Monat - der rechnet monthStepCursor).
 */
export function periodStepOf(view: CalendarView, { mobile = false, monthCollapsed = false }: { mobile?: boolean; monthCollapsed?: boolean } = {}): PeriodStep {
  if (view === 'month')  return monthCollapsed && mobile ? { unit: 'week', days: 7 } : { unit: 'month', days: 0 };
  if (view === 'week')   return mobile ? { unit: 'days', days: 3 } : { unit: 'week', days: 7 };
  if (view === 'blocks') return { unit: 'week', days: 7 };
  if (view === 'people') return { unit: 'week', days: 7 };
  if (view === 'agenda') return { unit: 'days', days: 30 };
  return { unit: 'day', days: 1 };
}

/** Die Schrittweite der aktuellen Ansicht (periodStepOf mit dem Zustand der Seite). */
export function currentPeriodStep(): PeriodStep {
  const mobile = typeof window !== 'undefined' && (window.matchMedia?.(MOBILE_MEDIA_QUERY).matches ?? false);
  return periodStepOf(state.view, { mobile, monthCollapsed: calState._monthCollapsed });
}

/** Die Namen der Pfeilknoepfe: was der Knopf tut, nicht nur die Richtung. */
export function periodArrowLabels({ unit, days }: PeriodStep): { prev: string; next: string } {
  if (unit === 'month') return { prev: t('calendar.prevMonth'), next: t('calendar.nextMonth') };
  if (unit === 'week')  return { prev: t('calendar.prevWeek'), next: t('calendar.nextWeek') };
  if (unit === 'day')   return { prev: t('calendar.prevDay'), next: t('calendar.nextDay') };
  return { prev: t('calendar.prevDays', { count: days }), next: t('calendar.nextDays', { count: days }) };
}

/** Name und Tooltip der Pfeile an die aktuelle Schrittweite angleichen. */
export function syncPeriodArrows() {
  const labels = periodArrowLabels(currentPeriodStep());
  for (const [id, label] of [['#cal-prev', labels.prev], ['#cal-next', labels.next]]) {
    const btn = calState._container?.querySelector<HTMLElement>(id);
    if (!btn) continue;
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
}

/**
 * Was ein Tipp auf eine Monatszelle tut. Am Telefon (geteilter Monat: Raster
 * oben, Tagesliste unten) WÄHLT er den Tag - die Liste darunter zeigt ihn, in
 * die Tagesansicht führt ihr Kopf. Ein Tag aus dem Nachbarmonat blättert
 * dorthin und wählt ihn. Auf dem Desktop bleibt der Drill-in in den Tag.
 */
export function monthDayTapAction(date: string, cursor: string, { split = false }: { split?: boolean } = {}): 'open-day' | 'change-month' | 'select' {
  if (!split) return 'open-day';
  if (String(date).slice(0, 7) !== String(cursor).slice(0, 7)) return 'change-month';
  return 'select';
}

/**
 * DIE MOBILE WOCHE BEGINNT AM CURSOR (R20, Re-Critique 2026-10-17 a3 P3).
 * Das 3-Tage-Fenster stand um den Cursor (gestern, heute, morgen): wer den
 * Kalender am Telefon oeffnete, sah als erste Spalte einen Tag, der vorbei
 * ist. Apple Kalender und Fantastical beginnen ihre Mehrtagesansicht mit dem
 * gewaehlten Tag - "Heute" steht damit links, und die Pfeile gehen in
 * 3-Tage-Schritten weiter. EINE Stelle fuer Raster, Label und Ladefenster.
 */
export function mobileWeekDays(cursor: string): string[] {
  return [cursor, addDays(cursor, 1), addDays(cursor, 2)];
}

/**
 * Ladefenster der Wochenansicht: das haushaltsweite 7-Tage-Raster, auf Mobile
 * erweitert um das 3-Tage-Fenster (mobileWeekDays), das renderWeekView() dort
 * tatsächlich zeichnet. Ohne diese Erweiterung klammerte buildDayIndex() auf
 * das reine 7-Tage-Raster, und ein Cursor am Wochenrand liess auf Mobile den
 * hereinragenden Nachbartag ohne seine Termine stehen (#1006) - obwohl
 * fetchWindow() ihn ohnehin mitlädt. Ein Randtag, der ausserhalb BEIDER
 * Fenster liegt, bleibt weiterhin draussen; das ist kein Sonderfall des
 * Ladefensters, sondern dieselbe Klammerung, die buildDayIndex() für jedes
 * mehrtägige Event ohnehin anwendet.
 */
export function getWeekRange(dateStr: string, { weekStart = state.weekStart, mobile = false }: { weekStart?: number; mobile?: boolean } = {}): { from: string; to: string } {
  const start = startOfWeekOf(dateStr, weekStart);
  const desktopFrom = start;
  const desktopTo   = addDays(start, 6);
  if (!mobile) return { from: desktopFrom, to: desktopTo };
  const window3 = mobileWeekDays(dateStr);
  const mobileFrom = window3[0];
  const mobileTo   = window3[window3.length - 1];
  return {
    from: mobileFrom < desktopFrom ? mobileFrom : desktopFrom,
    to:   mobileTo   > desktopTo   ? mobileTo   : desktopTo,
  };
}

export function getAgendaRange(dateStr: string): { from: string; to: string } {
  return { from: dateStr, to: addDays(dateStr, 30) };
}

/**
 * Der Zeitraum, den eine Ansicht gerade zeigt - als Zeitraum für einen neuen
 * Termin, nicht als Ladespanne. Deshalb nicht getRangeForView(): dessen
 * Monatsspanne ist das Wochenraster und begänne im Vormonat.
 */
export function visibleDayRange(view: CalendarView, cursor: string, weekStart = 1, { mobile = false }: { mobile?: boolean } = {}): { from: string; to: string } {
  if (view === 'month')  return monthPeriodKeys(cursor);
  if (view === 'week' && mobile) {
    // Am Telefon zeigt die Woche nur die drei Tage ab dem Cursor
    // (mobileWeekDays): heute kann in derselben 7-Tage-Woche liegen und
    // trotzdem nicht auf dem Schirm stehen (Codex-Review PR #2053).
    const days = mobileWeekDays(cursor);
    return { from: days[0], to: days[days.length - 1] };
  }
  if (view === 'week' || view === 'blocks' || view === 'people') {
    const from = startOfLocalWeekKey(cursor, weekStart);
    return { from, to: addLocalDays(from, 6) };
  }
  if (view === 'agenda') return { from: cursor, to: addLocalDays(cursor, 30) };
  return { from: cursor, to: cursor };                  // day: der Cursor ist der Tag
}

/**
 * Vorbelegtes Datum für einen neuen Termin, bei dem niemand einen Tag angeklickt
 * hat: Toolbar-„+", FAB, Leerzustand der Agenda (#737). Die Entscheidung selbst
 * trifft defaultDateInPeriod() - sie gilt hausweit und nicht nur hier.
 */
export function newEventDefaultDate(view: CalendarView, cursor: string | null | undefined, today: string, weekStart = 1, { mobile = false }: { mobile?: boolean } = {}): string {
  if (!cursor) return today;
  const { from, to } = visibleDayRange(view, cursor, weekStart, { mobile });
  return defaultDateInPeriod(from, to, today);
}

/** newEventDefaultDate() für den aktuellen State - der Normalfall an den Aufrufstellen. */
export function newEventDate(): string {
  // Am Telefon WÄHLT der Monat einen Tag, und die Liste darunter zeigt ihn:
  // „+" legt dann für diesen Tag an, nicht für den Monatsersten. Auf dem
  // Desktop ist der Cursor im Monat unsichtbar, dort gilt die Zeitraumregel.
  if (state.view === 'month' && isMonthSplit()) return state.cursor!;
  // Dieselbe Telefonbreite entscheidet ueber das 3-Tage-Fenster der Woche
  // (renderWeekView): der Vorschlag bleibt in dem, was zu sehen ist.
  return newEventDefaultDate(state.view, state.cursor, state.today, state.weekStart, { mobile: isMonthSplit() });
}

/** Der geteilte Monat (Raster oben, Tagesliste unten) - die Telefonbreite. */
export function isMonthSplit(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.(MOBILE_MEDIA_QUERY).matches ?? false);
}

/** Der Cursor einen Schritt weiter - EINE Regel fuer Pfeil, Kuerzel und Wisch. */
export function neighborCursor(dir: number): string {
  const step = currentPeriodStep();
  return step.unit === 'month'
    ? monthStepCursor(state.cursor!, dir)
    : addDays(state.cursor!, dir * step.days);
}

export function timeToMinutes(timeStr: string | null | undefined): number {
  if (!timeStr) return 0;
  const [h, m] = timeStr.split(':').map(Number);
  return h * 60 + (m || 0);
}
