/**
 * The shift schedule and waste layers: entries per day, chips, time blocks.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { accountKey } from '/utils/account-storage.ts';
import { closeModal, openModal as openSharedModal } from '/components/modal/index.ts';
import { t, getLocale, formatTime } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { initials } from '/utils/initials.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { hourOffset } from '/utils/time-grid.ts';
import { getReadableTextColor } from '/utils/color.ts';
import { shiftTimeText, dateText } from '/utils/date-format.ts';
import { state } from './state.ts';
import { WASTE_VISIBLE_TYPES_KEY } from './constants.ts';
import { addDays, timeToMinutes } from './dates.ts';
import { passesPersonFilters } from './filters-model.ts';
import { lessonDayDetailHtml, lessonDayTime, scheduleDayPath } from './lesson-days.ts';
import type { CalendarScheduleEntry, CalendarShiftType, CalendarUser, CalendarWasteOccurrence } from './state.ts';
import { navigate } from '/shell/navigation.ts';

/** A column of an overlapping group: the lane (`colIndex`) of a block in its time column. */
interface ColumnLayout {
  colIndex: number;
  totalCols: number;
}

/** A user row with the login name the owner label falls back to. */
type CalendarOwner = CalendarUser & { username?: string | null };

/**
 * Schichtplan-Eintraege tragen eine einzelne `user_id` statt `assigned_users` -
 * dieser Adapter spiegelt sie in dieselbe Form, damit `passesPersonFilters()`
 * (Termine, Aufgaben) unveraendert wiederverwendet werden kann, statt eine
 * zweite Personen-Filter-Logik nur fuer den Schichtplan zu pflegen.
 */
function scheduleAsAssignable(entry: CalendarScheduleEntry) {
  return { assigned_users: entry.user_id == null ? [] : [{ id: entry.user_id }] };
}

export function scheduleEntriesOnDay(date: string): CalendarScheduleEntry[] {
  return state.layerSchedule
    ? state.scheduleEntries.filter(
        (entry) => entry.date_key === date && entry.shift_type && passesPersonFilters(scheduleAsAssignable(entry))
      )
    : [];
}

/**
 * Die Bloecke des Zeitrasters fuer einen Tag: die Eintraege des Tages plus
 * der Schwanz einer Nachtschicht vom Vortag (00:00 bis Endzeit, #3137).
 * Chips, Monat und Agenda fragen weiter scheduleEntriesOnDay() - dort steht
 * die Schicht mit ihrer vollen Spanne ("20:00 - 04:00 +1"), nur das Raster
 * klammert sie an der Tagesgrenze, wie #1323 es fuer Termine tat.
 */
export function scheduleBlocksOnDay(date: string): CalendarScheduleEntry[] {
  if (!state.layerSchedule) return [];
  const overnight = state.scheduleEntries.filter(
    (entry) => entry.date_key === addDays(date, -1)
      && entry.shift_type
      && scheduleCrossesMidnight(entry)
      && passesPersonFilters(scheduleAsAssignable(entry))
  );
  return [...scheduleEntriesOnDay(date), ...overnight];
}

/**
 * Eine Schicht, deren Ende vor ihrem Start liegt (20:00 -> 04:00), laeuft
 * ueber Mitternacht - dieselbe Frage, die shiftTimeText() mit dem "+1"
 * laengst beantwortet. Ein Ende auf exakt 00:00 bleibt eintaegig (#804):
 * es gibt keinen Anteil am Folgetag, der stuende sonst der
 * 30-Minuten-Mindestlaenge wegen als Strich im Raster. Eine
 * Ganztagsschicht (Start == Ende) kreuzt ebenfalls nicht: sie steht in
 * der Ganztagszeile, nicht im Raster.
 */
export function scheduleCrossesMidnight(entry: CalendarScheduleEntry): boolean {
  const type = entry.shift_type;
  if (!type?.start_time || !type?.end_time) return false;
  const start = timeToMinutes(type.start_time);
  const end = timeToMinutes(type.end_time);
  return end > 0 && end < start;
}

/**
 * Waste-Termine eines Tages - EXPLIZIT OHNE Personenfilter (#1054-Muster wie
 * bei Feiertagen): Waste ist haushaltsweit, eine Abholung gehoert niemandem
 * einzeln. Allein die Ebene (layerWaste) entscheidet die Sichtbarkeit.
 */
export function wasteOccurrencesOnDay(date: string): CalendarWasteOccurrence[] {
  return state.layerWaste
    ? state.wasteOccurrences.filter((occ) => occ.date_key === date && passesWasteTypeFilter(occ))
    : [];
}

/** Leeres Set heisst ALLE - dieselbe Lesart wie state.people (#1063 Phase 10). */
export function passesWasteTypeFilter(occ: CalendarWasteOccurrence): boolean {
  return state.wasteVisibleTypeIds.size === 0 || state.wasteVisibleTypeIds.has(occ.type_id);
}

/**
 * Die Typen, die es je Sub-Zeile unter der Waste-Ebene ueberhaupt zu waehlen
 * gibt - aus den geladenen Vorkommen selbst abgeleitet (type_id/type_name/
 * type_color liefert coalesceOccurrences bereits mit, waste-domain.js), statt
 * einer zweiten eigenen Typenliste vom Server. Ein Typ ohne Vorkommen im
 * geladenen Fenster hat hier keine Zeile - seine Termine bleiben trotzdem
 * sichtbar (leeres Set = alle), nur abwaehlbar wird er erst, sobald er einmal
 * ein Vorkommen im Fenster hat.
 */
export function wasteTypeOptions(): Array<{ id: number; name: string | null; color: string | null }> {
  const seen = new Map<number, { id: number; name: string | null; color: string | null }>();
  for (const occ of state.wasteOccurrences) {
    if (!seen.has(occ.type_id)) {
      seen.set(occ.type_id, { id: occ.type_id, name: occ.type_name, color: occ.type_color });
    }
  }
  return [...seen.values()].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
}

/** Wie restorePeopleFilter, aber ohne Abgleich gegen eine geladene Liste - die
 * Typen sind zu diesem Zeitpunkt (Seitenaufbau) noch nicht geladen. Eine
 * inzwischen geloeschte Typ-Id im gespeicherten Set matcht schlicht kein
 * Vorkommen mehr und tut nichts. */
export function restoreWasteTypeFilter(userId: number | null | undefined): Set<number> {
  const key = accountKey(WASTE_VISIBLE_TYPES_KEY, userId);
  if (!key) return new Set();
  let stored: unknown;
  try { stored = JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { stored = []; }
  if (!Array.isArray(stored)) return new Set();
  return new Set(stored.map(Number).filter((id) => Number.isInteger(id)));
}

export function persistWasteTypeFilter() {
  const key = accountKey(WASTE_VISIBLE_TYPES_KEY, state.user?.id);
  if (!key) return;
  try {
    if (state.wasteVisibleTypeIds.size === 0) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify([...state.wasteVisibleTypeIds]));
  } catch {}
}

export function scheduleHasTimes(entry: CalendarScheduleEntry): boolean { return Boolean(entry.shift_type?.start_time && entry.shift_type?.end_time); }

export function scheduleOwnerName(entry: Pick<CalendarScheduleEntry, 'user_id'>): string {
  const owner = (state.userDirectory ?? state.users).find((user) => Number(user.id) === Number(entry.user_id)) as CalendarOwner | undefined;
  return owner?.display_name || owner?.username || "";
}

export function scheduleEntryLabel(entry: CalendarScheduleEntry): string {
  const shift = entry.shift_type!.short_code || entry.shift_type!.name;
  const owner = scheduleOwnerName(entry);
  return owner ? shift + " · " + owner : shift;
}

/**
 * DIE GANZTAGSZEILE NENNT KUERZEL UND INITIALEN (Critique R22, a3 P1, D5).
 * „F · Linda Johnson" plus „06:00 - 14:00" passte in keine Spalte der Woche:
 * bei 1280 stand vom Etikett 0 px, sichtbar blieb „10:00 - 10:00 +1 · 2...".
 * Jetzt „F · LJ" - wer, steht in den Initialen wie in jedem Avatar der App,
 * der volle Text im zugaenglichen Namen und im Detail beim Tipp.
 */
function scheduleEntryShortLabel(entry: CalendarScheduleEntry): string {
  const shift = entry.shift_type!.short_code || entry.shift_type!.name;
  const owner = scheduleOwnerName(entry);
  return owner ? shift + " · " + initials(owner) : shift;
}

// Note plus jedes ueberlagerungssichtbare eigene Feld mit einem Wert (Migration
// 181) - dieselbe Berechnung wie schedule.js' overlayMeta(), hier eigenstaendig
// nachgebaut statt importiert: diese Datei haelt schon fuer jede andere
// Schichtplan-Anzeigeformel (scheduleTimeLabel, scheduleEntryLabel, ...) eine
// eigene, unabhaengige Kopie statt schedule.js komplett zu importieren.
function scheduleOverlayMeta(entry: CalendarScheduleEntry): string {
  const overlayFields = (entry.shift_type?.fields ?? []).filter((field) => field.show_in_overlay && entry.field_values?.[field.id]);
  return [entry.lesson?.room, entry.lesson?.teacher, entry.note, ...overlayFields.map((field) => `${field.name}: ${entry.field_values[field.id]}`)].filter(Boolean).join(" · ");
}

export function scheduleEntryTitle(entry: CalendarScheduleEntry): string {
  const owner = scheduleOwnerName(entry);
  const time = entry.lessons ? lessonDayTime(entry) : scheduleTimeLabel(entry.shift_type!);
  const extra = entry.source === 'extra' ? " · " + t('schedule.extraBadgeLabel') : "";
  const overlay = scheduleOverlayMeta(entry);
  return entry.shift_type!.name + (owner ? " · " + owner : "") + (time ? " · " + time : "") + extra + (overlay ? " · " + overlay : "");
}

export function scheduleIsFullDayShift(entry: CalendarScheduleEntry): boolean {
  const type = entry.shift_type;
  return Boolean(type?.start_time && type?.end_time && type.start_time === type.end_time);
}

// Die Schichtspanne im Zeitformat des Kalenders (timeSpanText): vorher stand
// sie als rohe 24-Stunden-Zeichenkette mit Gedankenstrich da, auch fuer wen
// 12 Stunden eingestellt hat. `suffix: false` im Raster, wie bei Terminen.
export function scheduleTimeLabel(type: CalendarShiftType, { suffix = true }: { suffix?: boolean } = {}): string {
  return shiftTimeText(type, { suffix });
}

// Additiv zu Muster/Override, nie ein Ersatz (server/routes/schedule-extras.js)
// - dieselbe Kennzeichnung wie in schedule.js/dashboard.js, damit Bereitschaft
// neben einer regulaeren Schicht auch in der Kalender-Ueberlagerung als
// ZUSAETZLICH erkennbar bleibt.
function scheduleEntryExtraBadge(entry: CalendarScheduleEntry): string {
  return entry.source === 'extra' ? `<i data-lucide="layers" class="schedule-entry__extra-badge" aria-label="${esc(t('schedule.extraBadgeLabel'))}"></i>` : '';
}

// S-17: Eintraege selbst tragen keine einzelne durchgehende Id - welche Spalte
// zaehlt (pattern_day_id/override_id/extra_id), haengt von `source` ab. Eine
// eigenstaendige Kopie von schedule.js' gleichnamiger Funktion (dieselbe
// Begruendung wie scheduleEntryLabel()/scheduleTimeLabel() oben: diese Datei
// haelt fuer jede Schichtplan-Anzeigeformel eine eigene, unabhaengige Kopie
// statt schedule.js komplett zu importieren) - reicht, um einen Klick auf
// einen gerenderten Chip/Block wieder auf genau dieses Objekt zurueckzufuehren.
function scheduleEntryMatchKey(entry: CalendarScheduleEntry): string {
  const sourceId = entry.source === 'pattern' ? (entry.pattern_day_id ?? `p${entry.pattern_id}`)
    : entry.source === 'override' ? entry.override_id : entry.source === 'plan' ? entry.plan_item_id : entry.extra_id;
  return [entry.date_key, entry.user_id, entry.source, sourceId].join(':');
}

// S-16: `showFullRange` zeigt die volle Spanne ("06:00-14:00") statt nur des
// Starts - nur Woche/Tag haben dafuer Platz (renderWeekView()/renderDayView()
// setzen es explizit); Monat und Agenda bleiben bei der kurzen Form. S-17:
// `clickable` haengt die Detail-Modal-Ausloesung an (role=button + Schluessel) -
// nur Woche/Tag, Monat behaelt sein Navigieren-zum-Tag, Agenda bleibt inert
// (ausserhalb des Umfangs dieser Aenderung).
// D5 (R22): in Woche und Tag (`clickable`) traegt der Chip die Kurzform
// „F · LJ" vor der Uhrzeit; die Uhrzeit faellt weg, wo sie nicht ganz passt
// (calendar.css, Umbruch in eine abgeschnittene zweite Zeile). Der volle
// Text steht im zugaenglichen Namen. Die Agenda nennt die Person ausgeschrieben.
export function renderScheduleChip(entry: CalendarScheduleEntry, className = 'allday-holiday', { showFullRange = false, clickable = false }: { showFullRange?: boolean; clickable?: boolean } = {}): string {
  const type = entry.shift_type!;
  const label = clickable ? scheduleEntryShortLabel(entry) : scheduleEntryLabel(entry);
  // A school day names its whole span (or that it is off) in every view, and opens its lessons from each.
  const time = entry.lessons ? lessonDayTime(entry, { suffix: false })
    : !type.start_time ? '' : showFullRange ? scheduleTimeLabel(type, { suffix: false }) : formatTime(type.start_time);
  const start = time ? '<small class="schedule-entry__start">' + esc(time) + '</small>' : '';
  const detailAttrs = clickable || entry.lessons
    ? ` role="button" tabindex="0" data-action="view-schedule-entry" data-schedule-key="${esc(scheduleEntryMatchKey(entry))}" aria-label="${esc(scheduleEntryTitle(entry))}"`
    : '';
  return `<div class="${className} schedule-entry" style="--holi-color:${esc(type.color)}" title="${esc(scheduleEntryTitle(entry))}"${detailAttrs}><span class="schedule-entry__label">${esc(label)}${scheduleEntryExtraBadge(entry)}</span>${start}</div>`;
}

/**
 * DIE SCHICHT IM MONAT IST EIN STREIFEN AM TAGESKOPF, KEINE TERMINZEILE
 * (Critique R22, a3 P1, D5). „F · Linda Johnson" stand als erste Zeile in
 * jeder Werktagszelle, und die Termine des Tages rutschten hinter „+4
 * weitere". Jetzt traegt der Kopf der Zelle bis zu drei kurze Striche in der
 * Farbe der Schicht und „+N" fuer den Rest; wer welche Schicht hat, sagt die
 * Tagesliste (Telefon) bzw. der Tag (Tipp), und der Name der Zelle nennt sie.
 */
const MONTH_SHIFT_MARKS = 3;

/**
 * DIE LEGENDE DER STRICHE (R23 D14, Critique G1 P2). Im Monat steht eine
 * Schicht nur als Farbstrich am Tageskopf, in der Ganztagszeile als Kuerzel -
 * beides ohne Schluessel. Das Filterblatt nennt jetzt jede Schichtart des
 * geladenen Zeitraums einmal: derselbe Strich, das Kuerzel, der Name. Nur
 * was die Personenwahl zeigt, nach Name sortiert; ohne Schicht keine Legende.
 */
export function scheduleLegendHtml(): string {
  if (!state.layerSchedule) return '';
  const types = new Map<string | number, CalendarShiftType>();
  for (const entry of state.scheduleEntries ?? []) {
    const type = entry.shift_type;
    if (!type || !passesPersonFilters(scheduleAsAssignable(entry))) continue;
    const key = type.id ?? type.name;
    if (!types.has(key)) types.set(key, type);
  }
  if (!types.size) return '';
  const items = [...types.values()]
    .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? ''), getLocale()))
    .map((type) => `<li class="cal-shift-legend__item"><span class="month-day__shift" style="--holi-color:${esc(type.color)}" aria-hidden="true"></span>`
      + (type.short_code ? `<span class="cal-shift-legend__code">${esc(type.short_code)}</span>` : '')
      + `<span class="cal-shift-legend__name">${esc(type.name ?? '')}</span></li>`)
    .join('');
  return `<ul class="cal-shift-legend" aria-label="${esc(t('calendar.shiftLegend'))}">${items}</ul>`;
}

export function monthShiftMarksHtml(entries: CalendarScheduleEntry[]): string {
  if (!entries.length) return '';
  // The lessons of one person's plan are one mark: a school day is one thing, not six.
  const seen = new Set<string>();
  const marks = entries.filter((entry) => {
    if (entry.source !== 'plan') return true;
    const key = `${entry.user_id}:${entry.plan_id}`;
    return !seen.has(key) && Boolean(seen.add(key));
  });
  const shown = marks.slice(0, MONTH_SHIFT_MARKS);
  const rest = marks.length - shown.length;
  return `<div class="month-day__shifts">${shown.map((entry) => `<span class="month-day__shift" style="--holi-color:${esc(entry.shift_type!.color)}"></span>`).join('')}${rest > 0 ? `<span class="month-day__shifts-more">+${rest}</span>` : ''}</div>`;
}

/**
 * S-17: read-only Detailinhalt fuer EIN Schichtplan-Vorkommen - ein
 * eigenstaendiger, ABSICHTLICH schmalerer Nachbau von schedule.js'
 * renderScheduleEntryDetailContent() (dieselbe Begruendung wie
 * scheduleEntryMatchKey() oben: diese Datei importiert schedule.js nicht).
 * Zeigt die HerkunftsART (Muster/Ausnahme/Extra), aber KEINEN Musternamen -
 * die Seite holt `/schedule/patterns` nur, wenn ein Tag mehrere Eintraege der
 * Rotation hat und benannt werden muss (fetchSchedule), nicht fuer diese Zeile.
 */
function scheduleEntryOriginLabel(entry: CalendarScheduleEntry): string {
  if (entry.source === 'pattern') return t('schedule.pattern');
  if (entry.source === 'override') return t('schedule.override');
  if (entry.source === 'plan') return entry.plan?.name ?? '';
  return t('schedule.extraBadgeLabel');
}

function renderScheduleEntryDetailContent(entry: CalendarScheduleEntry): string {
  const type = entry.shift_type!;
  const label = esc(shiftTypeLabel(type));
  const time = esc(scheduleTimeLabel(type));
  const owner = scheduleOwnerName(entry);
  const overlayFields = (type.fields ?? []).filter((field) => entry.field_values?.[field.id]);
  const fieldRows = overlayFields
    .map((field) => '<div class="schedule-entry-detail__row"><dt>' + esc(field.name) + '</dt><dd>' + esc(entry.field_values[field.id]) + '</dd></div>')
    .join('');
  return '<div class="schedule-entry-detail">'
    + '<div class="schedule-entry-detail__head"><span class="agenda-holiday__dot" style="--holi-color:' + esc(type.color) + '"></span><span class="u-card-title u-compact">' + label + '</span>' + (time ? '<small>' + time + '</small>' : '') + '</div>'
    + '<dl class="schedule-entry-detail__rows">'
    + (owner ? '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.owner')) + '</dt><dd>' + esc(owner) + '</dd></div>' : '')
    + (entry.note ? '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.note')) + '</dt><dd>' + esc(entry.note) + '</dd></div>' : '')
    + (entry.lesson?.room ? '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.plans.room')) + '</dt><dd>' + esc(entry.lesson.room) + '</dd></div>' : '')
    + (entry.lesson?.teacher ? '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.plans.teacher')) + '</dt><dd>' + esc(entry.lesson.teacher) + '</dd></div>' : '')
    + fieldRows
    + '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.origin')) + '</dt><dd>' + esc(scheduleEntryOriginLabel(entry)) + '</dd></div>'
    + '</dl></div>';
}

export function findScheduleEntryByKey(key: string): CalendarScheduleEntry | undefined {
  return state.scheduleEntries.find((entry) => scheduleEntryMatchKey(entry) === key);
}

export function openScheduleEntryDetailModal(entry: CalendarScheduleEntry): void {
  openSharedModal({
    // A school day names itself ("Schule"); a single shift keeps the general title.
    title: entry.lessons ? entry.shift_type!.name : t('schedule.entryDetailTitle'),
    size: 'sm',
    content: entry.lessons ? lessonDayDetailHtml(entry, scheduleOwnerName(entry)) : renderScheduleEntryDetailContent(entry),
    dirtyGuard: false,
    onSave(panel: HTMLElement) {
      panel.querySelector('[data-action="open-schedule-day"]')?.addEventListener('click', async () => {
        await closeModal({ force: true });
        navigate(scheduleDayPath(entry.date_key));
      });
    },
  });
}

/**
 * Ein Waste-Vorkommen als flache Ebenen-Bar - dieselbe Form wie Feiertag/
 * Schichtplan (--holi-color/--holi-ink, siehe calendar.css), aber ANDERS ALS
 * DIESE eigenstaendig klickbar: ein Klick fuehrt direkt in die Waste-Seite,
 * nie in den gewoehnlichen Termin-Editor. Icon + Typname
 * stehen immer zusammen im Text - Farbe ist Dekoration, nie der einzige
 * Traeger der Identitaet (Skalen-Regel). moved/coalesced spiegeln exakt die
 * Dashboard-Kachel (renderWasteWidget, pages/dashboard.js), damit dieselbe
 * Herkunft ueberall gleich aussieht.
 */
export function renderWasteChip(occurrence: CalendarWasteOccurrence, { className = 'allday-holiday', icon = true, interactive = false }: { className?: string; icon?: boolean; interactive?: boolean } = {}): string {
  const color = occurrence.type_color || '';
  const movedOriginal = occurrence.moved
    ? occurrence.origins?.find((o) => o.kind === 'schedule' && o.original_date)?.original_date
    : null;
  const moved = occurrence.moved
    ? `<i data-lucide="move" class="waste-occurrence-chip__flag" aria-label="${esc(t('waste.movedFromBadge', { date: movedOriginal ? dateText(movedOriginal) : '' }))}"></i>`
    : '';
  const coalesced = occurrence.coalesced
    ? `<i data-lucide="layers" class="waste-occurrence-chip__flag" aria-label="${esc(t('waste.coalescedHint'))}"></i>`
    : '';
  // interactive: true fuegt role/tabindex/aria-label an (Agenda, wo jede Zeile
  // - Termin wie Waste - ihre eigene Tastatur-Aktivierung traegt, wie
  // renderAgendaEvent()). In Monat/Woche/Tag bleibt der Chip ein reines
  // Klickziel ohne eigenen Tab-Stopp, wie .month-day__event/.schedule-entry.
  const button = interactive
    ? ` role="button" tabindex="0" aria-label="${esc(occurrence.type_name)}, ${esc(dateText(occurrence.date_key))}"`
    : '';
  return `<div class="${className} waste-occurrence-chip" style="--holi-color:${esc(color)};--holi-ink:${esc(getReadableTextColor(color))}"
       data-deep-link="${esc(occurrence.deep_link)}"${button}
       title="${esc(occurrence.type_name)}">
    ${icon ? `<i data-lucide="${esc(occurrence.type_icon || 'trash-2')}" class="icon-sm" aria-hidden="true"></i>` : ''}
    <span>${esc(occurrence.type_name)}</span>${moved}${coalesced}
  </div>`;
}

/** Ein Klick/Enter auf eine Waste-Bar fuehrt direkt in die Waste-Seite, nie in
 *  den Termin-Editor - derselbe Mechanismus wie ein
 *  Haushaltshilfe-Besuch aus openEventDetail() heraus. */
export function navigateToWasteOccurrence(deepLink: string): void {
  navigate(`/waste${deepLink}`);
}

/**
 * Zeit-Fenster eines Schichtplan-Blocks in Minuten seit Mitternacht - dieselbe
 * Dauer-Arithmetik wie zuvor inline in renderScheduleTimeBlock() (Mindestlaenge
 * 30 Min., Ende-vor-Start heisst "geht ueber Mitternacht"), jetzt eigenstaendig,
 * damit layoutScheduleBlocks() dieselbe Zeitspanne fuer die Ueberlappungs-Logik
 * kennt wie die Darstellung selbst.
 *
 * `dayStr` ist der gerenderte Kalendertag, wie bei timeRangeForEvent() (#1323):
 * der Folgetag einer Nachtschicht beginnt um Mitternacht und endet mit der
 * Endzeit; der Starttag laeuft weiter bis Tagesende. Ohne Tag bleibt es bei
 * der alten Rechnung - der Aufrufer, der keinen Tag nennt, fragt nach der
 * Schicht, nicht nach ihrem Anteil an einem Tag.
 */
export function scheduleBlockTimeRange(entry: CalendarScheduleEntry, dayStr: string | null = null): { start: number; end: number } {
  const type = entry.shift_type!;
  const start = timeToMinutes(type.start_time);
  const end = timeToMinutes(type.end_time);
  if (dayStr && dayStr > entry.date_key && scheduleCrossesMidnight(entry)) {
    return { start: 0, end: Math.max(end, 30) };
  }
  const duration = Math.max((end > start ? end : 24 * 60) - start, 30);
  return { start, end: start + duration };
}

/**
 * DIE SCHICHT IST EIN BAND AN DER SPALTENKANTE (R24, Entscheidung E5 a,
 * Critique G1-Kalender-P1-1 c). Seit R23 D14 stand jede Schicht als
 * spaltenbreiter Block im Raster: eine Fruehschicht 06-14 tuenchte Mo-Fr, und
 * Termine (Zahnarzt, Ausflug) lagen in voller Breite darueber - zwei Flaechen
 * uebereinander, keine las sich. Jetzt bleibt die Schicht ein Zeitblock im
 * Sinn von D14 (dieselbe Zeitspanne, dieselbe Stelle), aber als schmales Band
 * vorn in der Spalte; der Termin bleibt das Lesbare. Ueberlappende Schichten
 * (zwei Personen in Bereitschaft) liegen als Baender nebeneinander, Spur fuer
 * Spur (`layoutScheduleBlocks`). Im Band steht senkrecht das Kurzetikett der
 * Ganztagszeile („F · LJ"), es klebt an der sichtbaren Oberkante; Uhrzeit und
 * eigene Felder tragen der zugaengliche Name, der Tooltip und das Detail beim
 * Tipp - in 20px Breite stand die Zeitzeile nie lesbar.
 *
 * Das Band ist selbst die Schaltflaeche (frueher `pointer-events: none` mit
 * klickbarem Text: der Vollblock nahm sonst der ganzen Spalte das Anlegen).
 */
export function renderScheduleTimeBlock(entry: CalendarScheduleEntry, layout: ColumnLayout | null = null, dayStr: string | null = null): string {
  const type = entry.shift_type!;
  const { start, end } = scheduleBlockTimeRange(entry, dayStr);
  const lane = layout?.colIndex ?? 0;
  return `<div class="schedule-time-block" style="top:${hourOffset(start)};height:calc(${hourOffset(end - start)} - 2px);--band-lane:${lane};--ev-color:${esc(type.color)}" title="${esc(scheduleEntryTitle(entry))}" role="button" tabindex="0" aria-label="${esc(scheduleEntryTitle(entry))}" data-action="view-schedule-entry" data-schedule-key="${esc(scheduleEntryMatchKey(entry))}"><span class="schedule-time-block__title" aria-hidden="true">${esc(scheduleEntryShortLabel(entry))}${scheduleEntryExtraBadge(entry)}</span></div>`;
}

/**
 * Wie viele Baender ein Termin vorn freilassen muss: die Spuren der
 * Schichten, die seine Zeit beruehren. Ein Termin ausserhalb jeder Schicht
 * behaelt die volle Spalte (E5: „Termine behalten die volle Spalte").
 */
export function scheduleBandLanes(range: { start: number; end: number }, blocks: CalendarScheduleEntry[], layout: Map<CalendarScheduleEntry, ColumnLayout> | null, dayStr: string | null = null): number {
  let lanes = 0;
  for (const entry of blocks) {
    const band = scheduleBlockTimeRange(entry, dayStr);
    if (band.start < range.end && range.start < band.end) lanes = Math.max(lanes, (layout?.get(entry)?.colIndex ?? 0) + 1);
  }
  return lanes;
}

/** Die Zahl der Baender vor einem Termin als Inline-Variable (0 = keine). */
export function bandInsetStyle(lanes: number): string {
  return lanes ? `--band-lanes:${lanes};` : '';
}

/**
 * Lage und Breite eines Termins hinter Schichtbaendern: dieselbe Spurformel
 * wie ohne Band, nur in der Restspalte hinter `--band-inset` (calendar.css,
 * aus `--band-lanes`). `start`/`total`: die Aussenraender der Ansicht
 * (Woche 2/4px, Tag 4/14px). `inset` zaehlt vom Zeilenanfang, wie das
 * `inset-inline-start` des Bandes: mit `left` lag der Termin in RTL auf
 * seinem Band (#3481).
 */
export function bandedEventBox(layout: ColumnLayout | null, start: number, total: number): { inset: string; width: string } {
  const cols = layout?.totalCols ?? 1;
  const idx = layout?.colIndex ?? 0;
  return {
    inset: `calc(var(--band-inset) + (100% - var(--band-inset)) * ${idx / cols} + ${start}px)`,
    width: `calc((100% - var(--band-inset)) / ${cols} - ${total}px)`,
  };
}
