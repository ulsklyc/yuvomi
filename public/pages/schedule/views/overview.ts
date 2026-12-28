/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { ifDefined } from 'lit-html/directives/if-defined.js';
import { t } from '/i18n.js';
import { clockText, dateRangeText, dateText } from '/utils/date-format.ts';
import { draw, foreign, lazyImage } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { periodStepperHtml, periodArrowKeys } from '/utils/period-stepper.ts';
import { initials } from '/utils/initials.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey, addLocalDays, parseLocalDateKey, weekStartIndex, startOfLocalWeekKey } from '/shared/date.ts';
import { emptyStateHTML, loadErrorHTML } from '/utils/empty-state.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { renderAvatarStack, sharedSurname } from '/components/user-multi-select.ts';
import { openFilterSheet, filterChipsHtml } from '/utils/filter-sheet.ts';
import { hourOffset, scrollGridToNow, timeGridDayHeadHtml, timeGridHoursHtml, timeGridHourLinesHtml, timeGridNowLineHtml } from '/utils/time-grid.ts';
import { nowFields } from '/shared/timezone.ts';
import { saveOverviewSelection, scheduleMod, scheduleHooks } from '../state.ts';
import { overlayMeta, scheduleEntryMatchKey, clockLabel } from '../model.ts';
import { userName } from '../access.ts';
import { emptyPatternState } from './patterns.ts';
import { planningNeedsShiftTypes, emptyPlanningNeedsTypesState } from './planning.ts';
import type { ScheduleEntry } from '../types.ts';

type OverviewHoliday = { start_date: string; end_date: string; color?: string | null; name?: string | null; regions?: string[] };
const overviewHolidayTitle = (h: OverviewHoliday) => (h.regions?.length ? `${h.name} (${h.regions.join(', ')})` : h.name);
type OverviewPerson = { id: number | string; display_name: string; color: string | null; avatar_data: string | null };
type OverviewLane = { userId: number; laneIndex: number; entries: ScheduleEntry[] };
type OverviewDay = { dateKey: string; lanes: OverviewLane[] };

// Uebersicht-Tab: mehrere Personen nebeneinander vergleichen.
//
// Feste Spur je Person, nie nach Aktivitaet umsortiert. Die Reihenfolge kommt
// in der Haushaltsreihenfolge (#1644; seit R22 ordnet openOverviewPeople() die
// Wahl danach, vorher die DOM-Reihenfolge des Multi-Select-Widgets) - NICHT aus der Klickreihenfolge,
// wie ein frueherer Stand dieses Kommentars behauptete (Review-Fund
// 2026-09-05, #1022). Das ist das richtige Verhalten, nur die Beschreibung
// war falsch: die Haushaltsreihenfolge bleibt stabil ueber jede Auswahlaenderung hinweg,
// eine Klickreihenfolge wuerde sich bei jedem Abwaehlen/Neuwaehlen verschieben.
// Der ganze Sinn der Ansicht ist, dass "Kind 2s Spalte" jeden Tag an
// derselben Stelle steht, damit das Auge sie ueber eine Woche verfolgen kann;
// eine Person mit vielen Eintraegen darf ihr nicht mehr Platz oder eine
// andere Position erkaufen (anders als layoutOverlaps() in calendar.js, das
// bewusst dynamisch ist - dort geht es um sich ueberschneidende Termine EINER
// Spalte, nicht um Personen-Identitaet). Jede Spur wird gerendert, auch mit
// leerem entries-Array - eine ausgelassene Spur wuerde jede spaetere Spur an
// diesem Tag verschieben und genau das Scan-Muster zerstoeren, fuer das die
// Ansicht existiert.
export function isOvernightEntry(entry: ScheduleEntry): boolean {
  const type = entry.shift_type;
  return !!(type?.start_time && type?.end_time && type.end_time <= type.start_time);
}

export function buildOverviewLanes(days: string[], selectedUserIds: number[], entries: ScheduleEntry[]): OverviewDay[] {
  const byDayAndUser = new Map<string, ScheduleEntry[]>();
  for (const entry of entries) {
    const key = `${entry.date_key}:${entry.user_id}`;
    if (!byDayAndUser.has(key)) byDayAndUser.set(key, []);
    byDayAndUser.get(key)!.push(entry);
  }
  // Eine Nachtschicht (Ende <= Beginn, ueber Mitternacht) bekommt eine ZWEITE
  // Zeile auf dem FOLGETag - 00:00 bis zum echten Ende - sonst verschwindet
  // ihre zweite Haelfte komplett, sobald der Starttag vorbei ist (nur die
  // ersten paar Stunden bis Mitternacht waren je sichtbar). Aus den
  // ORIGINALEN Eintraegen erzeugt, nie aus bereits eingefuegten
  // Fortsetzungen - sonst kaeme jeden Tag eine weitere hinzu.
  for (const entry of entries) {
    if (!isOvernightEntry(entry)) continue;
    const nextKey = `${addLocalDays(entry.date_key, 1)}:${entry.user_id}`;
    // Ein "frei"-Eintrag (kein Schichttyp) fuer den Folgetag ist irrefuehrend,
    // sobald eine Fortsetzung von gestern noch bis in den Morgen reicht - die
    // Person ist erst ab Schichtende wirklich frei, nicht den ganzen Tag, und
    // der unbezeitete "Frei"-Block wuerde sonst optisch mit der Fortsetzung
    // an derselben Stelle (oben in der Spur) kollidieren.
    const withoutFreeMarker = (byDayAndUser.get(nextKey) ?? []).filter((item) => item.shift_type);
    byDayAndUser.set(nextKey, [...withoutFreeMarker, { ...entry, __continuation: true }]);
  }
  // Chronologisch innerhalb der Spur - eine Fortsetzung zaehlt als 00:00 (sie
  // IST der Tagesanfang), dann untimed (frei), dann nach Beginn. Wichtig,
  // weil GET /entries keine Sortiergarantie ueber mehrere Bloecke desselben
  // Tages gibt (Migration 188, mehrere Bloecke je Zyklustag).
  const startMinutes = (entry: ScheduleEntry): number => {
    if (entry.__continuation) return -1;
    const start = entry.shift_type?.start_time;
    if (!start) return -1;
    const [h, m] = start.split(':').map(Number);
    return h * 60 + m;
  };
  for (const list of byDayAndUser.values()) list.sort((a, b) => startMinutes(a) - startMinutes(b));
  return days.map((dateKey) => ({
    dateKey,
    lanes: selectedUserIds.map((userId, laneIndex) => ({
      userId,
      laneIndex,
      entries: byDayAndUser.get(`${dateKey}:${userId}`) ?? [],
    })),
  }));
}

function overviewVisibleDays(): string[] {
  if (scheduleMod.overview.viewMode === 'day') return [scheduleMod.overview.weekCursor];
  const weekStart = weekStartIndex(scheduleMod.state.weekStartPref);
  const from = startOfLocalWeekKey(scheduleMod.overview.weekCursor, weekStart);
  return Array.from({ length: 7 }, (_, i) => addLocalDays(from, i));
}

/** Haushaltsweite Ferien-/Feiertagsbanner ueber dem Wochenraster - kein user_id, also keine eigene Spur. */
function overviewHolidaysOnDay(dateKey: string): OverviewHoliday[] {
  return scheduleMod.overview.holidays.filter((holiday) => holiday.start_date <= dateKey && holiday.end_date >= dateKey);
}

// DIE UEBERSICHT STEHT AUF DEM RASTER DES KALENDERS (Critique R22, a3 P2
// "zwei Wochenraster", D6). Bis R22 baute sie ein eigenes: Kopf "Mo 19.10."
// linksbuendig, eine verdichtete Stundenskala nur aus den belegten Stunden,
// keine Jetzt-Linie, und die Woche begann um 00:00 - wer aus dem Kalender kam,
// las dieselbe Woche in einer zweiten Grammatik. Jetzt kommen Tageskopf
// („MO 19", Heute-Kreis), Stundenachse (24 Stunden, `--cal-hour-height`),
// Stundenlinien und Jetzt-Linie aus dem geteilten Zeitraster
// (utils/time-grid.ts, styles/time-grid.css), und das Raster steht beim Oeffnen
// auf der laufenden Stunde (scrollGridToNow, derselbe Weg wie die Woche des
// Kalenders). Die verdichtete Skala ist entfallen: auf der vollen Achse
// ist eine 45-Minuten-Stunde 42px hoch, lesbar wie vorher, und die leeren
// Stunden scrollen, statt zu verschwinden.
//
// DIE WERKZEUGE STEHEN IM KOPF: Zeitraum, Woche/Tag und die Personen.
// Die Personen waren eine Chipreihe ueber der Woche (mobil eine eigene
// Zeile); jetzt ist es ein Knopf mit den Gesichtern der Gewaehlten, der das
// Personenblatt des Kalenders oeffnet (utils/filter-sheet.ts) - dieselbe
// Chip-Grammatik, derselbe Ort (Popover am Desktop, Blatt am Telefon).
//
// DIE BAUART DER KALENDER-WOCHE (R24 S7b, Entscheidung S7-F1; nimmt R22 D6
// "die Seite scrollt" fuer den Schichtplan zurueck). R22 hatte die Woche aus
// einem 70vh hohen Kasten geholt, weil der Kopf darueber nie andockte; dafuer
// scrollte die Seite, und Werkzeugzeile samt Tageskoepfen klebten unter einem
// Kopf, der mit negativem `top` andockte - die Ausrichtung auf jetzt dockte
// ihn beim Laden schon an (R24 G1-Schichtplan-P2-1). Jetzt ist die Seite
// gedeckelt wie Kalender und Budget: die Werkzeuge stehen im Kopf, das Raster
// rollt in einem eigenen Port (`#schedule-week-scroll`, wie `#week-scroll`),
// und der Kopf klappt beim Scrollen per Klasse ein - das Andock-Problem von
// D6 loest die einklappende Kopfzeile. Waagerecht (viele Personen, schmale
// Tage) rollt derselbe Port; die Kopfzeile folgt ihm (wireOverviewScroll()).
const OVERVIEW_DAY_KEYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function overviewPerson(userId: number | string): OverviewPerson {
  const person = scheduleMod.overview.people.find((p) => Number(p.id) === Number(userId));
  const name = person?.display_name ?? userName(userId) ?? '';
  return { id: userId, display_name: name, color: person?.avatar_color ?? null, avatar_data: person?.avatar_data ?? null };
}

// Der Kopf einer Spur: Scheibe und Vorname. Den geteilten Nachnamen traegt er
// nicht (sharedSurname, dieselbe Regel wie die Personen-Chips): sieben Tage
// mal "Alex Johnson · Linda Johnson" waren vierzehnmal "Johnson". Der volle
// Name bleibt der zugaengliche Name.
export function overviewLaneHeader(userId: number | string, surname: string = sharedSurname(scheduleMod.overview.people)): Markup {
  const person = scheduleMod.overview.people.find((p) => Number(p.id) === Number(userId));
  const name = String(person?.display_name ?? userName(userId) ?? '').trim();
  const short = surname && name.endsWith(` ${surname}`) ? name.slice(0, -(surname.length + 1)) : name;
  const inner = person?.avatar_data ? lazyImage(person.avatar_data) : initials(name);
  return html`<div class="schedule-overview__lane-head" title="${name}"><span class="schedule-overview__lane-avatar" aria-hidden="true" style="background-color:${person?.avatar_color ?? 'var(--color-border)'}">${inner}</span><span class="schedule-overview__lane-name">${short}${short !== name ? html`<span class="sr-only">${' ' + surname}</span>` : nothing}</span></div>`;
}

function overviewMinutes(time: string): number {
  const [h, m] = String(time).split(':').map(Number);
  return h * 60 + m;
}

export function overviewEntryBlock(entry: ScheduleEntry): Markup {
  const type = entry.shift_type;
  const overlay = overlayMeta(entry);
  const label = type ? shiftTypeLabel(type) : t('schedule.freeDay');
  // S-17: read-only Detailansicht bei Klick/Enter/Space - dieselbe Aktion wie
  // der Kalender-Ueberlagerung, derselbe zusammengesetzte Schluessel
  // (scheduleEntryMatchKey()) findet den Eintrag wieder unabhaengig davon, ob
  // dieser Block eine Fortsetzungszeile (`__continuation`) ist oder nicht.
  if (!type?.start_time || !type?.end_time) {
    return html`<div class="schedule-overview__block schedule-overview__block--allday" style=${ifDefined(type ? `--schedule-color:${type.color}` : undefined)} title="${scheduleOverviewEntryTitle(entry)}" role="button" tabindex="0" data-action="view-schedule-entry" data-schedule-key="${scheduleEntryMatchKey(entry)}" aria-label="${scheduleOverviewEntryTitle(entry)}"><span class="schedule-overview__block-title">${overlay ? `${label} · ${overlay}` : label}</span></div>`;
  }
  // Eine Fortsetzungszeile (siehe buildOverviewLanes()) IST der Tagesanfang -
  // sie beginnt bei 00:00, nicht beim echten (gestrigen) Beginn der Schicht.
  // Die ORIGINALZeile auf dem Starttag endet an Mitternacht.
  const startMin = entry.__continuation ? 0 : overviewMinutes(type.start_time);
  const endRaw = overviewMinutes(type.end_time);
  const endMin = entry.__continuation ? endRaw : (endRaw <= startMin ? 24 * 60 : endRaw);
  const duration = Math.max(endMin - startMin, 30);
  // S-30 (UX-Audit): eine Fortsetzungszeile sitzt auf dem FOLGETAG bei 00:00 -
  // die volle Spanne ("22:00-06:00 +1") daneben liest sich, als begaenne die
  // Schicht heute erneut um 22 Uhr. Ein eigener, kuerzerer Text nennt nur das
  // Ende und benennt die Fortsetzung, statt die Herkunftszeile zu wiederholen.
  const timeLine = entry.__continuation
    ? t('schedule.continuesUntil', { time: clockText(type.end_time, { suffix: false }) })
    : overlay ? `${clockLabel(type)} · ${overlay}` : clockLabel(type);
  return html`<div class="schedule-overview__block" data-start=${ifDefined(entry.__continuation ? undefined : String(startMin))} style="top:${hourOffset(startMin)};height:calc(${hourOffset(duration)} - 2px);--schedule-color:${type.color}" title="${scheduleOverviewEntryTitle(entry)}" role="button" tabindex="0" data-action="view-schedule-entry" data-schedule-key="${scheduleEntryMatchKey(entry)}" aria-label="${scheduleOverviewEntryTitle(entry)}"><span class="schedule-overview__block-title">${label}</span><small class="schedule-overview__block-time">${timeLine}</small></div>`;
}

function scheduleOverviewEntryTitle(entry: ScheduleEntry): string {
  const type = entry.shift_type;
  const base = type ? shiftTypeLabel(type) : t('schedule.freeDay');
  const overlay = overlayMeta(entry);
  const who = userName(entry.user_id);
  return [base, who, overlay].filter(Boolean).join(' · ');
}

function overviewIsTimed(entry: ScheduleEntry): boolean {
  return Boolean(entry.shift_type?.start_time && entry.shift_type?.end_time);
}

/** Der Knopf der Personenwahl: die Gesichter der Gewaehlten, ihre Zahl im Namen. */
function overviewPeopleButtonHtml(): Markup {
  const chosen = scheduleMod.overview.selectedIds.map(overviewPerson);
  const label = chosen.length ? t('schedule.overviewPeopleCount', { count: chosen.length }) : t('schedule.overviewPeopleLabel');
  return html`<button type="button" class="btn btn--secondary schedule-overview__people" data-action="overview-people" aria-haspopup="dialog" aria-label="${label}" title="${t('schedule.overviewPeopleLabel')}">${chosen.length ? foreign(renderAvatarStack(chosen, { size: 24, maxVisible: 3 })) : html`<i data-lucide="users" aria-hidden="true"></i>`}</button>`;
}

function overviewToolbarHtml(weekDays: string[]): Markup {
  const showsToday = weekDays.includes(todayKey());
  const weekLabel = scheduleMod.overview.viewMode === 'day'
    ? dateText(weekDays[0])
    : dateRangeText(weekDays[0], weekDays[weekDays.length - 1]);
  // At the turn of the year the week carries full dates; on a phone it then stands on its own line.
  const namesYear = weekDays.length > 1 && weekDays.some((day) => day.slice(0, 4) !== todayKey().slice(0, 4));
  const viewToggle = html`<div class="segmented schedule-overview__mode" role="group" aria-label="${t('calendar.viewWeek')}/${t('calendar.viewDay')}">
    <button type="button" class="segmented__item${scheduleMod.overview.viewMode === 'week' ? ' is-active' : ''}" data-action="overview-view-mode" data-mode="week" aria-pressed="${scheduleMod.overview.viewMode === 'week' ? 'true' : 'false'}">${t('calendar.viewWeek')}</button>
    <button type="button" class="segmented__item${scheduleMod.overview.viewMode === 'day' ? ' is-active' : ''}" data-action="overview-view-mode" data-mode="day" aria-pressed="${scheduleMod.overview.viewMode === 'day' ? 'true' : 'false'}">${t('calendar.viewDay')}</button>
  </div>`;
  // DER ZEITRAUM-KOPF DER APP (DESIGN.md, R16): zurueck, Wert, vor - und
  // DAHINTER der Reset, wie Kalender, Wochenplan, Budget und die Berichte der
  // Haushaltshilfe. Markup und Reset-Regel aus dem EINEN Baustein
  // (utils/period-stepper.ts); "Heute" steht nur, wenn der heutige Tag NICHT
  // zu sehen ist. Die Reihenfolge steht im MARKUP (= Tab-Folge).
  // Drei Kinder des Center-Slots im Kopf (renderPage): Zeitraum, Woche/Tag,
  // Personen. Bis R24 S7b eine klebende Inhaltszeile (`.schedule-overview__dock`).
  return html`<div class="schedule-overview__stepper${namesYear ? ' schedule-overview__stepper--year' : ''}" role="group" aria-label="${weekLabel}">${foreign(periodStepperHtml({
      prev: { label: t(scheduleMod.overview.viewMode === 'day' ? 'calendar.prevDay' : 'calendar.prevWeek'), keys: periodArrowKeys().prev, attrs: { 'data-action': 'overview-week', 'data-direction': 'prev' } },
      value: { className: `schedule-overview__week-label${showsToday ? '' : ' period-stepper__value--away'}`, text: weekLabel, live: true },
      next: { label: t(scheduleMod.overview.viewMode === 'day' ? 'calendar.nextDay' : 'calendar.nextWeek'), keys: periodArrowKeys().next, attrs: { 'data-action': 'overview-week', 'data-direction': 'next' } },
      reset: { label: t('calendar.today'), current: showsToday, attrs: { 'data-action': 'overview-week', 'data-direction': 'today' } },
    }))}
    </div>
    ${viewToggle}
    ${overviewPeopleButtonHtml()}`;
}

export function renderOverview(): Markup {
  // DER STARTREITER FUEHRT ZUR ERSTEN HANDLUNG (Entscheidung R17, E1). Ohne
  // Schichtart und ohne Plan gibt es nichts zu vergleichen - Personenwahl,
  // Wochenstepper und ein leeres Raster waeren Verwaltung vor dem Inhalt. Der
  // Reiter zeigt stattdessen den Leerzustand, der das Fehlende anlegt:
  // derselbe wie auf "Schichtarten" (Vorlagen + "Schichtart hinzufuegen") bzw.
  // wie auf "Planung" ("Schichtplan hinzufuegen"). Nach dem Speichern steht
  // man weiter hier (reloadAfterWrite()) und sieht den naechsten Schritt.
  // Der Vergleich ist eine Leseansicht ohne FAB: ohne Schichtart fuehrt EIN
  // Weg dorthin, wo sie entsteht - derselbe Leerzustand wie in der Planung.
  if (planningNeedsShiftTypes()) return html`<section class="schedule-overview schedule-overview--start">${emptyPlanningNeedsTypesState()}</section>`;
  if (overviewIsStart()) {
    return html`<section class="schedule-overview schedule-overview--start">${emptyPatternState()}</section>`;
  }
  const weekDays = overviewVisibleDays();
  if (scheduleMod.overview.error) {
    return html`<section class="schedule-overview">${foreign(loadErrorHTML({ title: t('common.errorGeneric'), error: scheduleMod.overview.error, attrs: { 'data-action': 'retry-overview' } }))}</section>`;
  }
  if (!scheduleMod.overview.selectedIds.length) {
    return html`<section class="schedule-overview">${foreign(emptyStateHTML({ title: t('schedule.overviewEmptyTitle'), description: t('schedule.overviewEmptyDescription') }))}</section>`;
  }

  // LADEN ZEIGT DAS RASTER, NICHT EINE LISTE (D4): Kopf, Achse und Spuren
  // stehen in ihrer Zielform, nur ohne Bloecke - beim Eintreffen der Daten
  // springt nichts. Der Satz bleibt fuer Screenreader (`role="status"`).
  const lanesByDay = buildOverviewLanes(weekDays, scheduleMod.overview.selectedIds, scheduleMod.overview.loading ? [] : scheduleMod.overview.entries);
  const laneCount = scheduleMod.overview.selectedIds.length;
  const today = todayKey();
  const cols = `--schedule-days:${weekDays.length};--schedule-lanes:${laneCount}`;
  const showLaneHeads = laneCount > 1;
  const surname = sharedSurname(scheduleMod.overview.people);
  const now = nowFields();

  const heads = lanesByDay.map(({ dateKey, lanes }) => {
    const date = parseLocalDateKey(dateKey);
    const holidays = overviewHolidaysOnDay(dateKey)
      .map((h) => html`<div class="schedule-overview__holiday" style="--holi-color:${h.color}" title="${overviewHolidayTitle(h)}"><span>${h.regions?.length === 1 ? `${h.regions[0]} · ${h.name}` : overviewHolidayTitle(h)}</span></div>`);
    // Der Tageskopf fuehrt in den Tag, wie im Kalender - nur in der Woche.
    const attrs = scheduleMod.overview.viewMode === 'week'
      ? { role: 'button', tabindex: '0', 'data-action': 'overview-open-day', 'data-date': dateKey, 'aria-label': t('calendar.monthOpenDay', { date: dateText(dateKey) }) }
      : { 'data-date': dateKey };
    const laneCells = lanes.map((lane) => html`<div class="schedule-overview__lane-cell" data-user="${lane.userId}">${showLaneHeads ? overviewLaneHeader(lane.userId, surname) : nothing}${lane.entries.filter((entry) => !overviewIsTimed(entry)).map(overviewEntryBlock)}</div>`);
    return html`<div class="schedule-overview__day-head">${foreign(timeGridDayHeadHtml({
      dayName: t(`calendar.dayShort${OVERVIEW_DAY_KEYS[date.getDay()]}`),
      dayNum: date.getDate(),
      isToday: dateKey === today,
      attrs,
    }))}${holidays.length ? html`<div class="schedule-overview__holidays">${holidays}</div>` : nothing}<div class="schedule-overview__lane-cells">${laneCells}</div></div>`;
  });

  const days = lanesByDay.map(({ dateKey, lanes }) => html`<div class="schedule-overview__day" data-date="${dateKey}">${foreign(timeGridHourLinesHtml())}
      <div class="schedule-overview__lanes">${lanes.map((lane) => html`<div class="schedule-overview__lane" data-user="${lane.userId}">${lane.entries.filter(overviewIsTimed).map(overviewEntryBlock)}</div>`)}</div>
      ${dateKey === today ? foreign(timeGridNowLineHtml(now.hour * 60 + now.minute)) : nothing}
    </div>`);

  const status = scheduleMod.overview.loading ? html`<span class="sr-only" role="status" aria-live="polite">${t('common.loading')}</span>` : nothing;
  // DIE BAUART DER KALENDER-WOCHE (R24 S7b, S7-F1): Tageskoepfe ueber einem
  // eigenen Port (`#schedule-week-scroll`, wie `#week-scroll`), der durch die
  // Stunden rollt - der Kopf des Moduls steht darueber und klappt per Klasse
  // ein. Waagerecht rollt derselbe Port, die Kopfzeile folgt ihm
  // (wireOverviewScroll()).
  return html`<section class="schedule-overview schedule-overview--grid" style="${cols}" aria-busy=${ifDefined(scheduleMod.overview.loading ? 'true' : undefined)}>${status}
    <div class="schedule-overview__head"><div class="schedule-overview__head-row"><div class="schedule-overview__corner" aria-hidden="true"></div>${heads}</div></div>
    <div class="schedule-overview__scroll page-scrollport" data-scroll-port="schedule-overview" id="schedule-week-scroll"><div class="schedule-overview__grid">
      <div class="week-view__times schedule-overview__times" aria-hidden="true">${foreign(timeGridHoursHtml())}</div>
      ${days}
    </div></div>
  </section>`;
}

/** Ohne Plan, Ausnahme und Zusatzschicht ist die Uebersicht ihr Startzustand (R17/E1). */
function overviewIsStart() {
  return !scheduleMod.state.patterns.length && !scheduleMod.state.overrides.length && !scheduleMod.state.extras.length && !scheduleMod.overview.loading && !scheduleMod.overview.error && !scheduleMod.overview.entries.length;
}

/** Der Center-Slot des Kopfs: auf der Uebersicht ihre Werkzeuge, sonst leer. */
export function renderOverviewNav(): void {
  const slot = scheduleMod.root?.querySelector('.schedule-nav');
  if (!slot) return;
  const shows = scheduleMod.activeView === 'overview' && !planningNeedsShiftTypes() && !overviewIsStart();
  slot.replaceChildren();
  if (!shows) return;
  draw(slot, overviewToolbarHtml(overviewVisibleDays()));
  // Woche/Tag entsteht mit jedem Neuaufbau neu: der Schluessel laesst die
  // neue Kapsel von der Stelle der alten gleiten.
  const mode = slot.querySelector('.schedule-overview__mode');
  if (mode) attachSegmentIndicator(mode as HTMLElement, { key: 'schedule-overview-mode' });
}

/**
 * Kopfzeile und Raster rollen waagerecht gemeinsam, gleich wo der Finger liegt.
 * Die Tageskoepfe stehen ueber dem Port (wie im Kalender), der Port rollt in
 * beiden Achsen; die Kopfzeile folgt ihm ohne eigene Leiste.
 */
export function wireOverviewScroll(body: Element): void {
  const grid = body.querySelector('.schedule-overview__scroll');
  const head = body.querySelector('.schedule-overview__head');
  if (!grid || !head) return;
  let leader: Element | null = null;
  const follow = (from: Element, to: Element) => () => {
    if (leader && leader !== from) return;
    leader = from;
    to.scrollLeft = from.scrollLeft;
    requestAnimationFrame(() => { leader = null; });
  };
  grid.addEventListener('scroll', follow(grid, head), { passive: true });
  head.addEventListener('scroll', follow(head, grid), { passive: true });
}

/**
 * Den Port auf die laufende Stunde stellen - DERSELBE Weg wie die Woche des
 * Kalenders (utils/time-grid.ts, scrollGridToNow): morgens ab 07:00 oder ab
 * der ersten Schicht, sonst so, dass die laufende Stunde ganz im Bild steht;
 * die Tab-Leiste unten zaehlt nicht als sichtbar. Gemessen am Raster, nicht
 * aus einer zweiten Stundenzahl.
 *
 * Bis R24 S7b scrollte hier die SEITE (R22 D6): die Klebekante war die
 * Unterkante des angedockten Kopfs plus Werkzeugzeile, der Kopf musste beim
 * Ausrichten gehalten werden, damit er nicht sofort andockte, und der Titel
 * einer laufenden Schicht wurde per Rechnung unter die Kante gerueckt. Im
 * eigenen Port steht der Kopf darueber, und das alles entfaellt.
 */
export function alignOverviewToNow(): void {
  const section = scheduleMod.root?.querySelector('.schedule-overview');
  const port = section?.querySelector('.schedule-overview__scroll');
  const grid = port?.querySelector('.schedule-overview__grid');
  const axis = grid?.querySelector('.schedule-overview__times');
  if (!port || !grid || !axis) return;
  // Ein Fortsetzungsblock (Nachtschicht von gestern) beginnt um 00:00 und
  // zaehlt nicht als Morgen - dieselbe Regel wie im Kalender.
  scrollGridToNow(port, grid, { hour: nowFields().hour, blocks: '.schedule-overview__lane > .schedule-overview__block' });
  // Und waagerecht auf heute (R22-Sichtpruefung): mobil passen keine sieben
  // Tage ins Bild, die Woche stand auf Montag und heute lag rechts ausserhalb.
  // Heute steht gleich hinter der klebenden Stundenachse; die Kopfzeile wird
  // hier gleich mitgesetzt (wireOverviewScroll).
  const head = section!.querySelector('.schedule-overview__head');
  const todayColumn = grid.querySelector(`.schedule-overview__day[data-date="${todayKey()}"]`);
  if (todayColumn && port.scrollWidth > port.clientWidth) {
    const left = todayColumn.getBoundingClientRect().left - port.getBoundingClientRect().left
      + port.scrollLeft - axis.getBoundingClientRect().width;
    port.scrollLeft = Math.max(0, Math.round(left));
    if (head) head.scrollLeft = port.scrollLeft;
  }
}

export function openOverviewPeople(): void {
  const people = scheduleMod.overview.people;
  const items = people.map((u) => ({
    value: String(u.id),
    label: String(u.display_name ?? ''),
    active: scheduleMod.overview.selectedIds.some((id) => Number(id) === Number(u.id)),
    swatchColor: u.avatar_color ?? null,
    swatchLabel: initials(u.display_name),
  }));
  const panel = openFilterSheet({
    title: t('schedule.overviewPeopleLabel'),
    // Der Titel nennt die Frage schon; eine zweite Ueberschrift "Personen"
    // darunter wiederholte sie (die Gruppe behaelt ihren Namen im Baum).
    groups: [{ heading: '', html: filterChipsHtml('overview-person', t('schedule.overviewPeopleLabel'), items) }],
    resetLabel: null,
    anchor: () => scheduleMod.root?.querySelector('[data-action="overview-people"]') ?? null,
  });
  panel?.addEventListener('click', (e) => {
    const chip = (e.target as HTMLElement).closest?.('[data-filter="overview-person"]') as HTMLElement | null;
    if (!chip) return;
    const id = Number(chip.dataset.value);
    const chosen = new Set(scheduleMod.overview.selectedIds.map(Number));
    if (chosen.has(id)) chosen.delete(id);
    else chosen.add(id);
    // Die Haushaltsreihenfolge, nicht die Klickreihenfolge (Kommentar an
    // buildOverviewLanes()): die Spur einer Person steht jeden Tag an derselben Stelle.
    scheduleMod.overview = { ...scheduleMod.overview, selectedIds: people.map((p) => Number(p.id)).filter((pid) => chosen.has(pid)) };
    saveOverviewSelection(scheduleMod.overview.selectedIds);
    panel.querySelectorAll('[data-filter="overview-person"]').forEach((el) => {
      const on = chosen.has(Number((el as HTMLElement).dataset.value));
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    scheduleHooks.renderPage!();
  });
}
