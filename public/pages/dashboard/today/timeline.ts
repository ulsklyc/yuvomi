import { getLocale, formatTime, t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { safeUrl } from '/utils/safe-url.ts';
import { zonedTimeKey, zonedDateKey } from '/shared/timezone.ts';
import { sharedSurname, renderAvatarStack } from '/components/user-multi-select.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { toggleRegion } from '/utils/collapse.ts';
import { swapContent } from '/utils/content-swap.ts';
import { MODULE_ICON } from '/nav-icons.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { layoutTodayTimeline, timelineHourCovered, timelineScale } from '/utils/today-timeline.ts';
import { hourGutterLabel } from '/utils/time-grid.ts';
import { overviewEventSpan, overviewEventTime } from '../events.ts';
import type { EventSpan } from '../events.ts';
import { MEAL_ICONS, MEAL_LABELS } from '../format.ts';
import { overviewState } from '../state.ts';
import type { OverviewData, OverviewEvent, OverviewMember, OverviewShift, OverviewShiftType } from '../state.ts';
import { renderTodayRow, todayEventRow } from './program.ts';
import { mealTime, MEAL_DEFAULT_TIMES } from '/shared/meal-time.ts';
import type { TodayRow } from './program.ts';
import { mealCookPerson } from '../tiles/meals.ts';
import { foreign } from '../markup.ts';

/** Where an entry stands against the clock: over, running, or still ahead. */
export type TimelineState = 'past' | 'now' | 'next';

/**
 * One entry of the timeline before the layout places it: an event, a meal or a shift.
 * `start` and `end` are minutes of the household day; they are absent on the all-day band.
 */
export interface TimelineEntry {
  id?: number | string | null;
  peopleIds: (number | string)[];
  title: string;
  kind: string;
  tone: string;
  key: string;
  sheetRow: TodayRow;
  start?: number;
  end?: number;
  timeLabel?: string;
  endLabel?: string;
  rangeLabel?: string;
  point?: boolean;
  sheetRowEnd?: number;
  state?: TimelineState;
}

/** A timed entry, as the layout receives it. */
interface TimelineTimed extends TimelineEntry {
  start: number;
  end: number;
}

/** A timed entry as the layout places it: its row in the lane and its share of the axis. */
export interface TimelinePlaced extends TimelineTimed {
  row: number;
  left: number;
  width: number;
  state: TimelineState;
}

/** The weighted axis of the timeline (timelineScale in utils/today-timeline.ts). */
interface TimelineScale {
  start: number;
  end: number;
  knee: number | null;
  share: number;
  density: number;
  x: (minute: number) => number;
  width: (a: number, b: number) => number;
}

/** One hour mark on the axis. */
interface TimelineMark {
  minute: number;
  at: number;
  odd?: boolean;
  sparse?: boolean;
}

/** One lane: the household (member null) or one person. */
interface TimelineLane {
  key: string | number;
  member: OverviewMember | null;
  rows: number;
  items: TimelinePlaced[];
}

/** The laid-out timeline of a day, as buildTodayTimeline returns it. */
export interface TodayTimeline {
  start: number;
  end: number;
  knee: number | null;
  scale: TimelineScale;
  hours: number[];
  marks: TimelineMark[];
  now: number | null;
  lanes: TimelineLane[];
  allDay: TimelineEntry[];
  members: Pick<OverviewMember, 'id' | 'display_name'>[];
  nextKey: string | null;
}

/** The layout's part of a TodayTimeline (what layoutTodayTimeline returns, without the rest). */
type TimelineLayout = Omit<TodayTimeline, 'allDay' | 'members' | 'nextKey'>;

/** The relative wording of a row's start ("in 25 Min", "in 2 Std."). */
interface RelativeWhen {
  label: string;
  soon: boolean;
}

/** Minute des Tages (0-1439) aus einem Wert, gelesen in der Wanduhr des Haushalts. */
function householdMinuteOf(value: Date | string) {
  const [hour, minute] = String(zonedTimeKey(value) || '').split(':').map(Number);
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
}

/** Minute des Tages aus einer Wanduhrzeit 'HH:MM' (Schicht, Zeit einer Mahlzeit). */
export function clockMinute(time: string | null | undefined) {
  const match = /^(\d{2}):(\d{2})/.exec(String(time ?? ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * Wann etwas dran ist, relativ zu jetzt (Critique 2026-10-26, Befund 5):
 * unter einer Stunde „in 25 Min" - im Ton des Moduls -, spaeter mit der Uhrzeit
 * davor („15:00 · in 2 Std."), denn eine gerundete Stunde allein verlangt
 * Kopfrechnen. Ueber Intl.RelativeTimeFormat, damit jede Sprache ihre Kurzform
 * hat. `null`, wenn es schon begonnen hat.
 */
export function relativeWhen(minuteOfDay: number | null | undefined, now: Date, clock = ''): RelativeWhen | null {
  const nowMinute = householdMinuteOf(now);
  if (nowMinute == null || minuteOfDay == null || minuteOfDay <= nowMinute) return null;
  const delta = minuteOfDay - nowMinute;
  const format = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'always', style: 'short' });
  if (delta < 60) return { label: format.format(delta, 'minute'), soon: true };
  const relative = format.format(Math.round(delta / 60), 'hour');
  return { label: clock ? `${clock} · ${relative}` : relative, soon: false };
}

/**
 * DIE TERMINE VON HEUTE, EINMAL (Entwurf „Heute wichtig", 2026-10-26).
 *
 * Aus BEIDEN Terminlisten der Antwort: `upcomingEvents` haelt die Kachel-
 * Liste samt ihrem Deckel von fuenf Kommenden, `familyEvents` je Mitglied die
 * heute beendeten und die naechsten (#1449). Erst zusammen tragen sie einen
 * vollen Tag. Doppelte fallen ueber denselben Schluessel wie serverseitig
 * (`id@start`). Beendete bleiben hier stehen: die Leiste zeigt den Tag, die
 * Liste darunter nur, was noch kommt.
 *
 * @returns {{ timed: object[], allDay: object[] }}  `timed` fuer die Achse
 *   (Minuten in der Haushaltszone), `allDay` fuer das Band ueber ihr
 */
function todayEventsForTimeline(data: OverviewData | null | undefined, now: Date = new Date()): { timed: TimelineTimed[]; allDay: TimelineEntry[] } {
  const todayKey = zonedDateKey(now);
  const memberIds = (Array.isArray(data?.users) ? data.users : []).map((user) => user.id);
  const seen = new Set<string>();
  const timed: TimelineTimed[] = [];
  const allDay: TimelineEntry[] = [];
  for (const key of ['upcomingEvents', 'familyEvents'] as const) {
    for (const event of Array.isArray(data?.[key]) ? data[key] : []) {
      const id = `${event.id}@${event.start_datetime}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const span = overviewEventSpan(event, todayKey);
      if (span.day !== todayKey) continue;
      const peopleIds = [...new Set([...(event.assigned_users ?? []).map((user) => user.id), ...(event.birthday_person_ids ?? [])])];
      const base = {
        id: event.id,
        peopleIds,
        title: event.title,
        kind: 'event',
        tone: 'calendar',
        key: id,
        sheetRow: timelineEventRow(event, span, memberIds),
      };
      if (span.allDay) {
        allDay.push(base);
        continue;
      }
      const start = span.carried ? 0 : householdMinuteOf(event.start_datetime);
      if (start == null) continue;
      const endRaw = String(event.end_datetime || '');
      const endsToday = endRaw.length > 10 && zonedDateKey(endRaw) <= todayKey;
      // Was ueber Mitternacht reicht, endet auf der Achse am Tagesende.
      const end = endRaw.length > 10 ? (endsToday ? householdMinuteOf(endRaw) : 24 * 60) : start;
      const timeLabel = overviewEventTime(event, span);
      const endLabel = endsToday && end! > start ? formatTime(endRaw) : '';
      timed.push({
        ...base,
        start,
        end: end ?? start,
        // Sichtbar der Beginn allein, wie in der Terminzeile (#1698); das Ende
        // traegt die Breite des Blocks und der zugaengliche Name (Befund 4).
        timeLabel,
        endLabel,
        // Die aufgeklappte Zeile nennt Beginn UND Ende (timelineDetailRow) -
        // ausser beim Uebertrag von gestern, der schon „bis 10:00" sagt.
        rangeLabel: endLabel && !span.carried ? `${timeLabel} - ${endLabel}` : '',
      });
    }
  }
  return { timed, allDay };
}

/**
 * Die Zeile, die ein Block unter der Leiste aufklappt: dieselbe wie in der
 * Liste, mit der Zuweisung. Das Siegel-Paar zeigt EIN Gesicht (whoMark); geht
 * der Termin mehrere an, nennt die Unterzeile alle (#1828) - im Solo-Haushalt
 * niemanden. Gehoert er dem ganzen Haushalt (alle Mitglieder zugewiesen),
 * steht kein einzelnes Gesicht am Siegel, sondern „Alle" in der Unterzeile:
 * er steht in der Spur „Alle", und Alex' Avatar daran sagte etwas anderes
 * (Critique 2026-10-26).
 */
function timelineEventRow(event: OverviewEvent, span: EventSpan, memberIds: number[] = []): TodayRow {
  const row = todayEventRow(event, span);
  const people: OverviewMember[] = isSoloHousehold() ? [] : (event.assigned_users ?? []);
  const everyone = memberIds.length >= 2 && memberIds.every((id) => people.some((person) => person.id === id));
  if (everyone) {
    row.who = null;
    row.sub = `${row.sub} · ${t('dashboard.todayTimelineEveryone')}`;
  } else if (people.length > 1) {
    // Bei geteiltem Nachnamen die Vornamen (R19), wie in den Spuren.
    const surname = sharedSurname(people);
    const given = (name: string) => (surname && name.endsWith(` ${surname}`) ? name.slice(0, -(surname.length + 1)) : name);
    row.sub = `${row.sub} · ${people.map((person) => given(String(person.display_name ?? ''))).join(', ')}`;
    // Die Unterzeile nennt schon alle - der Name hinter dem Avatar entfaellt,
    // sonst hoerte der Screenreader die erste Person zweimal.
    row.namesInSub = true;
  }
  return row;
}

/**
 * DIE MAHLZEITEN: EIN PUNKT, ODER IHRE SPANNE (Critique 2026-10-26, Befund 3,
 * Ulas: „nur Echtes"; #2676). Ohne eigene Zeit ist ihr Platz die Vorgabezeit
 * ihrer Art (shared/meal-time.ts), nach der das Blatt sie ohnehin sortiert -
 * eine Uhrzeit, die niemand eingetragen hat. Eine erfundene Dauer und ein
 * „laeuft gerade" behaupteten mehr; der Punkt sagt nur „um diese Zeit,
 * ungefaehr". Mit eigener Zeit oder Dauer ist sie ein Block wie ein Termin und
 * endet auf der Achse spaetestens am Tagesende. Er klappt die Zeile der
 * Mahlzeit auf; in der Liste steht sie dann nicht noch einmal.
 *
 * DIE ZEILE LEBT LAENGER ALS DER PUNKT (#2393): um 08:00 faengt das Fruehstueck
 * an, vorbei ist es nicht. `sheetRowEnd` ist der Beginn der naechsten GEPLANTEN
 * Mahlzeit, ohne eine das Ende des Tages - ein leerer Slot loest nichts ab -,
 * und nie vor dem eingetragenen Ende. Das haelt auch den Neuaufbau: wo eine
 * Zeile geht, beginnt oder endet eine Mahlzeit, und das merkt der
 * Fingerabdruck des Tages (todayFingerprint, `passed`).
 */
function todayMealsForTimeline(data: OverviewData | null | undefined): TimelineTimed[] {
  const labels = MEAL_LABELS();
  const meals = (Array.isArray(data?.todayMeals) ? data.todayMeals : [])
    .filter((meal) => MEAL_DEFAULT_TIMES[meal?.meal_type]);
  const slots = meals.map((meal) => mealTime(meal).startMinute);
  return meals
    .map((meal) => {
      const { start: time, startMinute: start, endMinute, end: endTime, own } = mealTime(meal);
      const sheetRowEnd = Math.min(24 * 60, Math.max(Math.min(24 * 60, ...slots.filter((slot) => slot > start)), own ? endMinute : 0));
      const label = labels[meal.meal_type] ?? t('dashboard.todayDinner');
      return {
        id: meal.id,
        start,
        end: own ? Math.min(24 * 60, endMinute) : start,
        point: !own,
        sheetRowEnd,
        peopleIds: [],
        title: label,
        timeLabel: formatTime(time),
        endLabel: own && endMinute < 24 * 60 ? formatTime(endTime) : '',
        rangeLabel: own ? `${formatTime(time)} - ${formatTime(endTime)}` : '',
        kind: 'meal',
        tone: 'meals',
        key: `meal-${meal.id}`,
        sheetRow: {
          kind: 'meal',
          objectId: meal.id ?? null,
          sortKey: time,
          timeLabel: '',
          ...(own ? { wallTimeEnd: formatTime(endTime) } : {}),
          title: meal.title,
          sub: `${label} · ${formatTime(time)}`,
          icon: MEAL_ICONS[meal.meal_type] ?? 'utensils',
          tone: 'dinner',
          route: meal.id != null ? `/meals?open=${encodeURIComponent(String(meal.id))}` : '/meals',
          who: mealCookPerson(meal, data?.users),
          // Dieselbe Stelle im Deckel wie die Mahlzeit des Programms
          // (buildTodayProgram): eine Auskunft, die zuletzt weicht.
          priority: 80,
          open: false,
        },
      };
    });
}

/**
 * DIE EIGENE SCHICHT IN DER EIGENEN SPUR (Critique 2026-10-26, Befund 3). Die
 * Schicht hat Beginn und Ende - echte Zeit, die bisher unter „+N weitere"
 * steckte. Die Antwort traegt nur die EIGENE (`myShiftsToday`); die der
 * anderen zeigt die Schichtplan-Kachel. Ohne Uhrzeit hat sie keinen Platz.
 */
function todayShiftsForTimeline(data: OverviewData | null | undefined, viewer: OverviewMember | null | undefined): TimelineTimed[] {
  if (viewer?.id == null) return [];
  return (Array.isArray(data?.myShiftsToday) ? data.myShiftsToday : []).flatMap((entry: OverviewShift) => {
    const type: OverviewShiftType = entry.shift_type ?? {};
    const start = clockMinute(type.start_time);
    const endClock = clockMinute(type.end_time);
    if (start == null || endClock == null) return [];
    const end = entry.crosses_midnight || endClock <= start ? 24 * 60 : endClock;
    const startTime = String(type.start_time).slice(0, 5);
    const endTime = String(type.end_time).slice(0, 5);
    return [{
      id: type.id,
      start,
      end,
      peopleIds: [viewer.id],
      title: shiftTypeLabel(type),
      timeLabel: formatTime(startTime),
      endLabel: end < 24 * 60 ? formatTime(endTime) : '',
      kind: 'shift',
      tone: 'schedule',
      key: `shift-${type.id}`,
      sheetRow: {
        kind: 'shift',
        objectId: type.id ?? null,
        sortKey: startTime,
        timeLabel: `${formatTime(startTime)} - ${formatTime(endTime)}`,
        title: shiftTypeLabel(type),
        sub: t('nav.schedule'),
        icon: MODULE_ICON.schedule,
        tone: 'schedule',
        route: '/schedule',
        who: viewer,
        // Wie die Schicht des Beitrags-Vertrags (utils/today-sheet.ts): ein
        // Rahmen des Tages, kein Auftrag.
        priority: 50,
        open: false,
      },
    }];
  });
}

/**
 * Die Leiste als Modell - null, wenn heute nichts eine Uhrzeit hat. Traegt
 * dazu das Band der ganztaegigen Termine (`allDay`) und den Schluessel des
 * naechsten kommenden Eintrags (`nextKey`, Befund 2: „Als Naechstes" spricht
 * in der Leiste, nicht als zweite Zeile daneben).
 */
export function buildTodayTimeline(data: OverviewData | null | undefined, { now = new Date(), includeMeals = false, includeShifts = false, viewer = overviewState.viewer }: { now?: Date; includeMeals?: boolean; includeShifts?: boolean; viewer?: OverviewMember | null } = {}): TodayTimeline | null {
  const { timed, allDay } = todayEventsForTimeline(data, now);
  if (includeMeals) timed.push(...todayMealsForTimeline(data));
  if (includeShifts) timed.push(...todayShiftsForTimeline(data, viewer));
  const members = (Array.isArray(data?.users) ? data.users : []).map((user) => ({
    ...user,
    // renderAvatarStack liest `color`, die Mitgliederliste traegt `avatar_color`.
    color: user.color ?? user.avatar_color,
  }));
  // The layout takes the minute of the day as a number; null (no parseable clock) is
  // handled inside it, so the cast only states what the JSDoc of layoutTodayTimeline says.
  const layout = layoutTodayTimeline(timed, {
    nowMinute: householdMinuteOf(now) as number,
    members,
    solo: isSoloHousehold(),
  }) as TimelineLayout | null;
  if (!layout) return null;
  const upcoming = layout.lanes.flatMap((lane) => lane.items).filter((item) => item.state === 'next');
  const next = upcoming.reduce<TimelinePlaced | null>((best, item) => (!best || item.start < best.start ? item : best), null);
  return { ...layout, allDay, members, nextKey: next?.key ?? null };
}

/** Alles, was die Leiste traegt, als `art:id` - diese Zeilen verlassen die Liste. */
export function timelineRowKeys(timeline: TodayTimeline | null | undefined) {
  if (!timeline) return new Set<string>();
  const items = [...timeline.lanes.flatMap((lane) => lane.items), ...(timeline.allDay ?? [])];
  return new Set(items.map((item) => `${item.kind}:${item.id}`));
}

/* Die Arten, die das Programm selbst baut und die die Leiste ebenfalls traegt. */
export const TIMELINE_PROGRAM_KINDS = new Set(['event', 'meal']);

/**
 * DAS BILD UND DER TEXT ERZAEHLEN DENSELBEN TAG (Critique 2026-10-26, Lauf 2,
 * D1). Unter der breiten Buehne ist die Leiste eine stumme Kurzfassung, und
 * ihre Zeilen kamen aus `upcomingEvents` (Server-Deckel fuenf) plus EINER
 * Mahlzeit: der Filmabend um 20:00 stand im Bild und nie als Text, das
 * vergangene Mittagessen und die beendete Fruehschicht standen als Text, aber
 * nicht mehr im Bild. Jetzt kommen die Zeilen aus demselben Modell wie die
 * Balken: was dort nicht vorbei ist (`state !== 'past'`, eine Mahlzeit erst an
 * ihrem `sheetRowEnd`, #2393), ueber die Zeile, die auch der Block aufklappt.
 * Ein Termin fuer zwei steht in zwei Spuren und EINMAL als Zeile. Das
 * Ganztaegige bleibt Zeile - es hat keinen Balken, aber dieselbe Quelle.
 */
export function timelineSheetRows(data: OverviewData | null | undefined, timeline: TodayTimeline | null | undefined, now: Date = new Date()): TodayRow[] {
  const rows: TodayRow[] = [];
  const seen = new Set<string>();
  const nowMinute = householdMinuteOf(now) as number;
  const allDay = timeline?.allDay ?? todayEventsForTimeline(data, now).allDay;
  for (const item of allDay) {
    if (seen.has(item.key)) continue;
    seen.add(item.key);
    rows.push({ ...item.sheetRow, timelineKey: item.key });
  }
  for (const item of (timeline?.lanes ?? []).flatMap((lane) => lane.items)) {
    const isPast = item.sheetRowEnd != null ? nowMinute >= item.sheetRowEnd : item.state === 'past';
    if (isPast || seen.has(item.key)) continue;
    seen.add(item.key);
    const row = item.kind === 'meal' ? timelineMealRow(item) : { ...item.sheetRow };
    rows.push({ ...(item.state === 'now' ? runningRow(row) : row), timelineKey: item.key });
  }
  return rows;
}

/* WAS LAEUFT, SAGT ES (Critique 2026-10-26, Lauf 2, D6). Ein laufender Termin
 * stand mit seinem Beginn da („16:00") - um 16:30 eine Uhrzeit von gestern,
 * neben „in 25 Min" darunter. Jetzt steht dort „laeuft gerade" im Ton des
 * Moduls; Beginn und Ende nennt der Block und die Zeile dahinter. Der
 * Uebertrag von gestern behaelt sein „bis 10:00" (kein Beginn heute), die
 * Schicht ihre Spanne. */
function runningRow(row: TodayRow): TodayRow {
  if (row.kind !== 'event' || !/^\d{2}:\d{2}$/.test(String(row.sortKey)) || row.sortKey <= '00:02') return row;
  return { ...row, timeLabel: t('dashboard.todayTimelineRunning'), soon: true };
}

/**
 * DER KOPF ZAEHLT, WAS NOCH KOMMT - AUF JEDER BUEHNE (Ulas, 2026-10-26, D5).
 * Breit zaehlte er den ganzen Tag samt Vergangenem („11 Termine"), darunter
 * nur die kommenden Zeilen („6 Termine"): dieselbe Familie, derselbe Moment,
 * zwei Zahlen. Jetzt zaehlt jede Buehne aus derselben Quelle wie die Zeilen
 * unter der Kurzfassung (timelineSheetRows) - laufende, kommende und
 * ganztaegige Termine, einmal je Termin - und sagt es: „noch 6 Termine". Ist
 * keiner mehr uebrig, entfaellt der Teil. Der Minutentakt baut neu, sobald ein
 * Termin endet (todayFingerprint, `ended`).
 */
function todayEventsAhead(data: OverviewData | null | undefined, timeline: TodayTimeline | null | undefined, now: Date = new Date()) {
  return timelineSheetRows(data, timeline, now).filter((row) => row.kind === 'event').length;
}

/* Die Mahlzeit nennt ihre Zeit rechts (withRelativeWhen); die Unterzeile
 * traegt nur ihre Art, wie die Mahlzeit des Programms. */
const timelineMealRow = (item: TimelineEntry | TimelinePlaced): TodayRow => ({ ...item.sheetRow, sub: item.title, timeLabel: item.timeLabel as string });

/**
 * DIE AUFGEKLAPPTE ZEILE NENNT DIE SPANNE (Critique 2026-10-26, Lauf 2). Der
 * Block zeigt seine Dauer nur als Breite, die Zeile darunter jetzt in Worten:
 * „15:00 - 16:00" und den vollen Titel, den ein schmaler Block abschneidet.
 * Die Liste bleibt beim Beginn allein (#1698); ein Punkt (Mahlzeit ohne eigene
 * Zeit) hat keine Dauer und nennt seinen Beginn, die Schicht traegt ihre Spanne
 * schon.
 */
function timelineDetailRow(item: TimelineEntry | TimelinePlaced): TodayRow {
  if (item.kind === 'meal') {
    const row = timelineMealRow(item);
    return item.rangeLabel ? { ...row, timeLabel: item.rangeLabel } : row;
  }
  return item.rangeLabel ? { ...item.sheetRow, timeLabel: item.rangeLabel } : item.sheetRow;
}

/* DIE SUMME IM KOPF: der Tag in einem Satz, bevor man eine Zeile liest
 * („noch 6 Termine · 1 Aufgabe ueberfaellig"). Nur, was das Blatt selbst
 * spricht: Termine, wenn der Kalender im Blatt spricht (Kein-Echo-Regel),
 * Ueberfaelliges, wenn die Aufgaben es tun. Ohne beides steht keine Summe da -
 * „0 Termine" waere ein Satz ueber nichts. */
export function todaySummary(data: OverviewData | null | undefined, model: { includeCalendar: boolean; includeTasks: boolean; allRows: TodayRow[] }, timeline: TodayTimeline | null = null, now: Date = new Date()) {
  const parts: string[] = [];
  const events = model.includeCalendar ? todayEventsAhead(data, timeline, now) : 0;
  if (events > 0) parts.push(t('dashboard.todaySummaryEventsAhead', { count: events }));
  if (model.includeTasks) {
    const overdue = model.allRows
      .flatMap((row) => (row.kind === 'overdue' ? row.members ?? [] : [row]))
      .filter((row) => row.kind === 'task' && row.overdue).length;
    if (overdue > 0) parts.push(t('dashboard.todaySummaryOverdue', { count: overdue }));
  }
  return parts.join(' · ');
}

/** Der Ton eines Eintrags der Leiste: das Modul, aus dem er kommt. */
const TIMELINE_TONES: Record<string, string> = { calendar: 'calendar', meals: 'meals', schedule: 'schedule' };
const timelineTone = (item: TimelineEntry | TimelinePlaced) => `var(--module-${TIMELINE_TONES[item.tone] ?? 'calendar'})`;

/**
 * DIE ZEITLEISTE DES TAGES (Entwurf „Heute wichtig", 2026-10-26; Modell in
 * utils/today-timeline.ts). Eine Spur fuer den Haushalt, eine je Person mit
 * etwas Gezeitetem heute; Vergangenes tritt zurueck, ein Strich sagt „jetzt",
 * das Ganztaegige steht als Band ueber der Achse.
 *
 * NUR AUF DER BREITEN BUEHNE (ab 900px Containerbreite, todayStage). Darunter
 * - Telefon, Tablet hochkant, schmale Spalte - steht die Kurzfassung, und die
 * Termine bleiben Zeilen: eine Stunde waere dort schmaler als ihr Titel
 * (Critique 2026-10-26, Befund 1).
 *
 * DER BLOCK KLAPPT SEINEN EINTRAG AUF (Ulas, 2026-10-26): seine Zeile -
 * Siegel, Zuweisung, Kalender - steht unter der Leiste, ein zweiter Klick
 * klappt sie zu, Esc auch. Die Zeile oeffnet das Objekt wie jede Zeile des
 * Blatts. Die Leiste ist EIN Tab-Stopp (roving tabindex), Pfeiltasten wandern
 * zwischen den Bloecken, Tab fuehrt weiter zur aufgeklappten Zeile (Befund 4).
 * Der zugaengliche Name eines Blocks nennt Person, Titel, Beginn und Ende und
 * den Zustand: „Emma: Schule, 08:00 bis 13:00, laeuft gerade".
 */
export function renderTodayTimeline(timeline: TodayTimeline, now: Date = new Date(), openKey: string | null = null) {
  if (!timeline) return nothing;
  const nowMinute = householdMinuteOf(now);
  // Stunden, Gitter, Bloecke, Strich und Fahne stehen auf DERSELBEN gewichteten
  // Achse (timelineScale, D7); im gestauchten Teil spricht nur jede k-te Stunde.
  const hours = timeline.marks.map((mark) => {
    const classes = ['today-timeline__hour'];
    if (mark.odd) classes.push('today-timeline__hour--odd');
    if (mark.sparse) classes.push('today-timeline__hour--sparse');
    if (timeline.now != null && timelineHourCovered(timeline.scale, mark.minute, nowMinute)) classes.push('today-timeline__hour--covered');
    return html`<span class=${classes.join(' ')} data-minute=${mark.minute} style="--tl-at:${mark.at}">${axisHourLabel(mark.minute)}</span>`;
  });
  const grid = html`<div class="today-timeline__grid" aria-hidden="true">${timeline.marks.map((mark) => html`<span style="--tl-at:${mark.at}"></span>`)}</div>`;
  const stateLabel: Partial<Record<TimelineState, string>> = { past: t('dashboard.todayTimelinePast'), now: t('dashboard.todayTimelineRunning') };
  const solo = timeline.lanes.length === 1 && timeline.lanes[0].key === 'all' && isSoloHousehold();
  // Der geteilte Nachname steht nicht in jeder Spur (R19): „Johnson" viermal
  // unterscheidet niemanden. Der volle Name bleibt der zugaengliche Name.
  const surname = sharedSurname(timeline.lanes.map((lane) => lane.member).filter(Boolean) as OverviewMember[]);
  const shortName = (full: string) => (surname && full.endsWith(` ${surname}`) ? full.slice(0, -(surname.length + 1)) : full);
  const everyone = t('dashboard.todayTimelineEveryone');
  // EIN Tab-Stopp: der aufgeklappte Eintrag, sonst der naechste, sonst der erste.
  const allKeys = [...(timeline.allDay ?? []).map((item) => item.key), ...timeline.lanes.flatMap((lane) => lane.items.map((item) => item.key))];
  const focusKey = [openKey, timeline.nextKey, allKeys[0]].find((key) => key && allKeys.includes(key));
  let focusTaken = false;
  const tabindex = (key: string) => {
    if (focusTaken || key !== focusKey) return '-1';
    focusTaken = true;
    return nothing;
  };
  const button = (item: TimelineEntry & { state: TimelineState }, laneName: string, { allDay = false }: { allDay?: boolean } = {}) => {
    const next = item.key === timeline.nextKey;
    const when = next ? relativeWhen(item.start, now, item.timeLabel) : null;
    // EINE QUELLE FUER „WANN" (Critique 2026-10-26, Lauf 2, D2): das Naechste
    // nennt seine Zeit in der Fahne ueber der Achse, nicht im Block - auch wo
    // der Block breit genug waere. Zweimal „15:00 · in 2 Std." uebereinander
    // waere dieselbe Auskunft doppelt, und nur die Fahne fuehrt der
    // Minutentakt nach (updateTodayTimelineNow). Der Block traegt den Titel;
    // der zugaengliche Name behaelt die Zeit (data-timeline-when, ebenfalls
    // nachgefuehrt).
    const visibleTime = allDay || when ? '' : item.timeLabel;
    // Nach „in 2 Std." setzt ein Komma ab, sonst laese es sich „in 2 Std. bis 16:00".
    const until = item.endLabel ? `${next && when ? ',' : ''} ${t('dashboard.todayUntil', { time: item.endLabel })}` : '';
    const state = next ? t('dashboard.todayTimelineNext') : stateLabel[item.state] ?? '';
    const classes = ['today-timeline__event', `today-timeline__event--${item.state ?? 'next'}`];
    if (next) classes.push('today-timeline__event--upnext');
    if (item.point) classes.push('today-timeline__event--point');
    // DER VOLLE TITEL ALS TOOLTIP (D7): wo der Block ihn kuerzt, zeigt ihn der
    // Zeiger samt Beginn - nur der Beginn, wie ueberall im Blatt (#1698); die
    // Spanne nennt die aufgeklappte Zeile. Der zugaengliche Name bleibt der
    // Inhalt des Knopfs.
    const clock = allDay ? '' : item.timeLabel || '';
    const tooltip = clock ? `${item.title} · ${clock}` : item.title;
    return html`<button type="button" class=${classes.join(' ')} data-timeline-event=${item.key} tabindex=${tabindex(item.key)}
                    aria-expanded=${item.key === openKey ? 'true' : 'false'} aria-controls="today-timeline-detail" title=${tooltip}>
              <span class="sr-only">${laneName}: </span><span class="today-timeline__title">${item.title}</span>${
      visibleTime ? html`<span class="today-timeline__time"><span class="sr-only">, </span>${visibleTime}</span>` : nothing}${
      when ? html`<span class="sr-only" data-timeline-when>, ${spokenWhen(when, item.timeLabel)}</span>` : nothing}${
      until ? html`<span class="sr-only">${until}</span>` : nothing}${state ? html`<span class="sr-only">, ${state}</span>` : nothing}
            </button>`;
  };
  const band = (timeline.allDay ?? []).length ? html`
      <div class="today-timeline__allday">
        <span class="today-timeline__allday-label">${t('dashboard.allDay')}</span>
        <ul class="today-timeline__allday-list" aria-label=${t('dashboard.allDay')}>${
      timeline.allDay.map((item) => html`<li style="--c:${timelineTone(item)}">${button({ ...item, state: 'next' }, laneNameFor(item, timeline, everyone), { allDay: true })}</li>`)
    }</ul>
      </div>` : nothing;
  const lanes = timeline.lanes.map((lane) => {
    const name = lane.member ? lane.member.display_name ?? '' : everyone;
    // Den Avatarstapel baut components/user-multi-select.ts als String.
    const face = lane.member
      ? foreign(renderAvatarStack([lane.member], { size: 28, maxVisible: 1 }))
      : html`<span class="today-timeline__everyone" aria-hidden="true"><i data-lucide="users" class="icon-sm"></i></span>`;
    const label = solo ? nothing : html`<span class="today-timeline__who" aria-hidden="true">${face}<span class="today-timeline__name">${shortName(name)}</span></span>`;
    const items = lane.items.map((item) => html`
          <li class="today-timeline__slot${item.point ? ' today-timeline__slot--point' : ''}" data-timeline-at=${item.start} style="--tl-left:${item.left};--tl-width:${item.width};--tl-row:${item.row};--c:${timelineTone(item)}">
            ${button(item, shortName(name))}
          </li>`);
    return html`
        <div class="today-timeline__lane" style="--tl-rows:${lane.rows}">
          ${label}
          <ul class="today-timeline__track" aria-label=${name}>${items}</ul>
        </div>`;
  });
  const nowMarker = timeline.now == null ? nothing : html`
      <div class="today-timeline__past" aria-hidden="true"></div>
      <div class="today-timeline__now" aria-hidden="true"><span class="today-timeline__now-time">${formatTime(now)}</span></div>`;
  // Je Eintrag EINE Zeile, auch wenn er in zwei Spuren steht.
  const details = new Map<string, TodayRow>();
  for (const item of [...(timeline.allDay ?? []), ...timeline.lanes.flatMap((lane) => lane.items)]) {
    if (!details.has(item.key)) details.set(item.key, timelineDetailRow(item));
  }
  const open = details.has(openKey as string) ? openKey : null;
  const detail = html`
    <div class="today-timeline__detail" id="today-timeline-detail" ?hidden=${!open}>${
      [...details].map(([key, row]) => html`<div class="today-timeline__detail-row" data-timeline-detail=${key} ?hidden=${key !== open}>${renderTodayRow(row)}</div>`)
    }</div>`;
  return html`${band}
    <div class="today-timeline${solo ? ' today-timeline--solo' : ''}" role="group" aria-label=${t('dashboard.todayTimelineLabel')}
         data-timeline-start=${timeline.start} data-timeline-end=${timeline.end} data-timeline-knee=${timeline.knee == null ? nothing : timeline.knee} style=${timeline.now == null ? nothing : `--tl-now:${timeline.now}`}>
      <div class="today-timeline__axis" aria-hidden="true">${hours}${renderTimelineFlag(timeline, now)}</div>
      ${grid}
      ${lanes}
      ${nowMarker}
    </div>${detail}`;
}

/** Wessen ein ganztaegiger Termin ist - fuer den zugaenglichen Namen seines Bands. */
function laneNameFor(item: TimelineEntry, timeline: TodayTimeline, everyone: string) {
  const people = (timeline.members ?? []).filter((member) => item.peopleIds.includes(member.id));
  if (!people.length || people.length === (timeline.members ?? []).length) return everyone;
  return people.map((person) => person.display_name ?? '').join(', ');
}

/**
 * Die Stunde an der Achse, kurz wie im Entwurf: „07" statt „07:00", im
 * 12-Stunden-Format „7 AM" (hourGutterLabel). Die Schreibweise der Locale
 * bleibt (Punkt in `id`, persische Ziffern in `fa`) - gekuerzt wird nur ein
 * „:00"/„.00" am Ende.
 */
function axisHourLabel(minute: number) {
  const full = hourGutterLabel(minute / 60);
  return full.replace(/^(\S+?)[:.]\D?[0０۰٠]{2}$/u, '$1');
}

/** Was der zugaengliche Name des Naechsten sagt: „in 25 Min, 15:00" - unter einer Stunde mit der Uhrzeit dahinter. */
const spokenWhen = (when: RelativeWhen, clock: string | undefined) => (when.soon && clock ? `${when.label}, ${clock}` : when.label);

/**
 * DAS NAECHSTE SPRICHT, AUCH WENN SEIN BLOCK SCHMAL IST (Critique 2026-10-26,
 * Lauf 2, D2). Bei 1440 war eine Stunde 59px breit - unter der Schwelle des
 * Blocks (5rem) faellt seine Uhrzeit weg, und ausgerechnet beim Naechsten
 * fehlte „15:00 · in 1 Std.". Die Fahne steht in der Achse ueber dem
 * Blockanfang, geformt wie die Jetzt-Pille, aber im Ton des Moduls (--c):
 * die Pille sagt „jetzt", die Fahne „das kommt". Sie ist Bild (aria-hidden),
 * den Satz traegt der Block selbst („..., als Naechstes").
 *
 * Wo sie genau steht, entscheidet das Stylesheet (`.today-timeline__flag`):
 * am Blockanfang, aber nie unter der Jetzt-Pille - die hat Vorrang und die
 * Fahne weicht nach hinten aus - und nie ueber das Achsenende hinaus. Die
 * Breiten dafuer misst placeTodayTimelineFlag.
 */
function renderTimelineFlag(timeline: TodayTimeline, now: Date) {
  const item = timeline.lanes.flatMap((lane) => lane.items).find((entry) => entry.key === timeline.nextKey);
  const when = item ? relativeWhen(item.start, now, item.timeLabel) : null;
  if (!when) return nothing;
  return html`<span class="today-timeline__flag" data-timeline-flag aria-hidden="true" data-flag-at=${item!.start} data-flag-clock=${item!.timeLabel} style="--tl-at:${item!.left};--c:${timelineTone(item!)}">${when.label}</span>`;
}

/* Abstand zwischen Fahne und dem, dem sie ausweicht (Jetzt-Pille, Stunde). */
const TIMELINE_FLAG_GAP = 4;

/* Die Stunde der Kurzfassung schweigt, wo die Jetzt-Pille sie beruehrt. In
 * Pixeln gemessen: die Pille ist fest breit, eine Minute je nach Schirm nicht. */
function coverMiniHours(timeline: HTMLElement) {
  const pill = timeline.querySelector('.today-timeline__now-time')?.getBoundingClientRect();
  for (const hour of timeline.querySelectorAll('.today-timeline__axis > span')) {
    const rect = hour.getBoundingClientRect();
    const under = Boolean(pill?.width) && rect.right > pill!.left - TIMELINE_FLAG_GAP && rect.left < pill!.right + TIMELINE_FLAG_GAP;
    hour.classList.toggle('today-timeline__hour--covered', under);
  }
}

/**
 * Misst, was das Stylesheet fuer die Lage der Fahne braucht: die halbe Breite
 * der Jetzt-Pille (`--tl-now-half`, die Fahne beginnt erst dahinter) und die
 * eigene Breite (`--tl-flag-w`, sie endet spaetestens am Achsenende). Die
 * Stunden, die danach unter ihr liegen, schweigen wie die unter der Pille.
 * Laeuft beim Verdrahten, im Minutentakt und wenn die Leiste ihre Breite
 * aendert (ResizeObserver in wireTodayTimeline).
 */
export function placeTodayTimelineFlag(timeline: HTMLElement) {
  if (timeline?.classList?.contains('today-timeline--mini')) { coverMiniHours(timeline); return; }
  const flag = timeline?.querySelector?.<HTMLElement>('[data-timeline-flag]');
  if (!flag) return;
  const pill = timeline.querySelector('.today-timeline__now-time');
  const half = pill ? pill.getBoundingClientRect().width / 2 + TIMELINE_FLAG_GAP : 0;
  flag.style.setProperty('--tl-now-half', `${half}px`);
  flag.style.setProperty('--tl-flag-w', `${flag.getBoundingClientRect().width}px`);
  const box = flag.getBoundingClientRect();
  for (const hour of timeline.querySelectorAll('.today-timeline__hour[data-minute]')) {
    const rect = hour.getBoundingClientRect();
    const under = !flag.hidden && rect.right > box.left - TIMELINE_FLAG_GAP && rect.left < box.right + TIMELINE_FLAG_GAP;
    hour.classList.toggle('today-timeline__hour--flagged', under);
  }
}

/**
 * DIE KURZFASSUNG (Entwurf, mobil): je Spur ein 6px-Balken, ein 20px-Gesicht
 * statt des Namens, die Stunden in GLEICHEN Schritten (Critique 2026-10-26:
 * 07/11/15/19/22 las sich ungleich), der Jetzt-Strich. Sie ist Bild
 * (aria-hidden) - die Termine stehen darunter als Zeilen, denn ein Balken
 * traegt weder Text noch ein eigenes Tippziel. Gilt auf dem Telefon und unter
 * 900px Containerbreite.
 *
 * MOBIL VERSCHENKT DAS BILD KEINEN PLATZ (Critique 2026-10-26, Lauf 2, D3).
 * Gemessen 390x844: 148px hoch, gut ein Viertel der Karte, fuer fuenf Spuren,
 * von denen einige nur noch Vergangenes trugen. Jetzt:
 *   - NUR SPUREN MIT KOMMENDEM. Eine Spur, deren Tag durch ist, sagt nichts,
 *     was die Zeilen darunter brauchen; in einer Spur mit Kommendem bleiben
 *     die vergangenen Balken grau stehen - sie zeigen die Form des Tages.
 *     Hat keine Spur mehr etwas vor sich, entfaellt das Bild ganz: dann
 *     sprechen die Zeilen und die Coda.
 *   - PACKREIHEN ALS TEILSPUREN. Die Kurzfassung las `item.row` aus packLane
 *     nicht: Zahnarzt 11-12 und Team-Call 11:30-12:30 verschmolzen zu einem
 *     Balken, der Elternsprechtag 09-11 lag unsichtbar im Schichtbalken.
 *     Eine Fuge (2px Flaeche um den spaeteren Balken) haette nur die Kante
 *     gezeigt - ein Termin, der ganz in einem anderen liegt, bliebe verdeckt.
 *     Eine duenne Zeile je Reihe zeigt jeden Termin ganz; bis drei Reihen
 *     passen neben das 20px-Gesicht, ohne die Spur zu erhoehen.
 */
export function renderTodayMiniTimeline(timeline: TodayTimeline, now: Date = new Date()) {
  if (!timeline) return nothing;
  const ahead = timeline.lanes.filter((lane) => lane.items.some((item) => item.state !== 'past'));
  if (!ahead.length) return nothing;
  const span = timeline.end - timeline.start;
  // LINEAR, NICHT GEWICHTET (D7): die Kurzfassung zeigt die Form des ganzen
  // Tages in gleichen Schritten; die gestauchte Vergangenheit gilt nur der
  // breiten Leiste, deren Bloecke Titel tragen.
  const linear = timelineScale({ start: timeline.start, end: timeline.end });
  const step = Math.ceil(span / 60 / 5) * 60;
  const marks: number[] = [];
  for (let minute = timeline.start; minute <= timeline.end; minute += step) marks.push(minute);
  // Welche Marke unter der Jetzt-Pille liegt, misst placeTodayTimelineFlag.
  const nowMinute = householdMinuteOf(now) as number;
  const axis = marks.map((minute) => html`<span style="--tl-at:${linear.x(minute)}">${axisHourLabel(minute)}</span>`);
  const solo = timeline.lanes.length === 1 && timeline.lanes[0].key === 'all' && isSoloHousehold();
  const lanes = ahead.map((lane) => {
    // Den Avatarstapel baut components/user-multi-select.ts als String.
    const face = lane.member
      ? foreign(renderAvatarStack([lane.member], { size: 20, maxVisible: 1 }))
      : html`<span class="today-timeline__everyone today-timeline__everyone--sm"><i data-lucide="users" class="icon-sm"></i></span>`;
    const rows = Math.max(1, lane.rows ?? 1);
    const bars = lane.items.map((item) => html`<i class="today-timeline__bar${item.state === 'past' ? ' today-timeline__bar--past' : ''}${item.point ? ' today-timeline__bar--point' : ''}" style="--tl-left:${linear.x(item.start)};--tl-width:${linear.width(item.start, item.end)};--tl-row:${item.row ?? 0};--c:${timelineTone(item)}"></i>`);
    return html`${solo ? nothing : html`<span class="today-timeline__face">${face}</span>`}<div class="today-timeline__bars" style="--tl-rows:${rows}">${bars}</div>`;
  });
  const nowMarker = timeline.now == null ? nothing : html`<div class="today-timeline__now"><span class="today-timeline__now-time">${formatTime(now)}</span></div>`;
  return html`
    <div class="today-timeline today-timeline--mini${solo ? ' today-timeline--solo' : ''}" aria-hidden="true"
         data-timeline-start=${timeline.start} data-timeline-end=${timeline.end} style="--tl-span:${span}${timeline.now == null ? '' : `;--tl-now:${linear.x(nowMinute)}`}">
      <div class="today-timeline__axis">${axis}</div>
      ${lanes}
      ${nowMarker}
    </div>`;
}

/**
 * DAS GANZE BILD IST EIN TIPPZIEL (Critique 2026-10-26, Lauf 2, D3): die
 * Kurzfassung hatte null Tippziele, und wer den Tag darin sah, musste den
 * kleinen Link `+N weitere` darunter suchen. Gibt es Verdecktes, liegt
 * ueber dem Bild EIN Knopf (oder Link, wenn `+N weitere` in eine Ansicht
 * fuehrt) mit demselben Ziel wie `+N weitere`: dieselbe Region, dasselbe
 * aria-expanded. Das Bild bleibt aria-hidden, der Knopf hat einen eigenen
 * Namen (`Ganzen Tag zeigen`), den Inhalt tragen die Zeilen. Ohne
 * Ueberlauf gibt es nichts zu oeffnen - dann ist das Bild nur Bild, ohne
 * Fokusstopp.
 *
 * Als Geschwister ueber dem Bild und nicht als Huelle: ein <button> darf
 * keine <div> enthalten, und ein Knopf in einer aria-hidden-Huelle waere ein
 * Fokusstopp ohne Namen.
 * @param {TemplateResult} picture  renderTodayMiniTimeline
 * @param {{ route?: string|null, open?: boolean, target?: string }} [peek]
 *   route: Ziel von `+N weitere`; sonst klappt der Knopf die Region auf
 */
export function renderTodayPeek(picture: TemplateResult | typeof nothing, peek: { route?: string | null; open?: boolean; target?: string } | null = null) {
  if (picture === nothing) return nothing;
  const label = t('dashboard.todayShowDay');
  const lessLabel = t('dashboard.todayLess');
  let hit: TemplateResult | null = null;
  if (peek?.route) {
    hit = html`<a href=${safeUrl(peek.route)} class="today-timeline-peek__hit" data-route=${peek.route} aria-label=${label}></a>`;
  } else if (peek) {
    hit = html`<button type="button" class="today-timeline-peek__hit" id="today-cockpit-peek" data-today-more data-today-peek
          aria-expanded=${peek.open ? 'true' : 'false'} aria-controls="today-cockpit-more" data-peek-target=${peek.target ? peek.target : nothing}
          data-more-label=${label} data-less-label=${lessLabel} aria-label=${peek.open ? lessLabel : label}></button>`;
  }
  return html`<div class="today-timeline-peek${hit ? ' today-timeline-peek--action' : ''}">${picture}${hit ?? nothing}</div>`;
}

/**
 * Wohin der Knopf ueber dem Bild nach dem Aufklappen fuehrt: zur ersten
 * kommenden Zeile unter den bisher verdeckten (Termin, Mahlzeit, Schicht mit
 * Uhrzeit nach jetzt) - das, wonach man gefragt hat, als man den ganzen Tag
 * sehen wollte. Sonst die erste verdeckte Zeile mit Objekt. `kind:id`.
 */
export function todayPeekTarget(hidden: TodayRow[], now: Date) {
  const nowKey = zonedTimeKey(now);
  const upcoming = (row: TodayRow) => ['event', 'meal', 'shift'].includes(row?.kind)
    && /^\d{2}:\d{2}$/.test(String(row.sortKey)) && row.sortKey > '00:02' && row.sortKey > nowKey;
  const row = hidden.find((r) => upcoming(r) && r.objectId != null) ?? hidden.find((r) => r?.objectId != null);
  return row ? `${row.kind}:${row.objectId}` : '';
}

/**
 * Nach dem Aufklappen ueber das Bild: Fokus und Blick auf die Zielzeile
 * (todayPeekTarget), sonst auf die erste Zeile der Region. `block: 'nearest'`
 * mit dem scroll-padding des Scrollports (layout.css, --nav-tail): die Zeile
 * landet ueber der Kapsel, nicht dahinter.
 */
export function revealTodayPeekTarget(region: HTMLElement | null | undefined, target: string | null | undefined, settled: Promise<void> | null = null) {
  if (!region?.querySelector) return;
  const [kind, id] = String(target ?? '').split(':');
  const quote = (value: string) => ((globalThis as { CSS?: { escape?: (ident: string) => string } }).CSS?.escape ? CSS.escape(value) : String(value).replace(/["\\]/g, '\\$&'));
  const row = (kind && id ? region.querySelector<HTMLElement>(`[data-object-kind="${quote(kind)}"][data-object-id="${quote(id)}"]`) : null)
    ?? region.querySelector<HTMLElement>('a[href], button');
  if (!row) return;
  row.focus?.({ preventScroll: true });
  const still = globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const scroll = () => { if (!region.hidden) row.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' }); };
  // Erst wenn die Region steht: waehrend sie skaliert aufzieht, misst der
  // Browser die Zeile bis zu 9px neben ihrem Platz (#2297).
  if (settled && region.getAnimations?.().length) void settled.then(scroll);
  else scroll();
}

/** Aufgeklappt bleibt aufgeklappt, auch wenn der Minutentakt das Blatt neu zeichnet. */
export let todayTimelineOpen: string | null = null;

/* Welcher Block die Zeile aufgeklappt hat, als Schluessel und Stelle unter den
 * Bloecken mit diesem Schluessel: ein Termin fuer zwei steht in zwei Spuren,
 * und Esc gibt den Fokus dem zurueck, der ihn geoeffnet hat - auch nach einem
 * Neuaufbau im Minutentakt. */
let todayTimelineOwner: { key: string | null; nth: number } | null = null;

/* Misst die Fahne nach, wenn die Leiste ihre Breite aendert; einer je Aufbau. */
let todayFlagObserver: ResizeObserver | null = null;

/**
 * Ein Block klappt seine Zeile unter der Leiste auf, ein zweiter Klick auf
 * denselben klappt sie zu, ein Klick auf einen anderen wechselt; Esc klappt zu
 * und gibt den Fokus an DEN Block zurueck, der sie geoeffnet hat. Die Leiste
 * ist ein Tab-Stopp (roving tabindex): links/rechts, Pos1 und Ende wandern in
 * der Lesereihenfolge, hoch/runter wechseln die Spur - zum Block der
 * Nachbarspur, dessen Beginn dem eigenen am naechsten liegt (Critique
 * 2026-10-26, Lauf 2: hoch/runter liefen wie links/rechts).
 *
 * DIE ZEILE GLEITET AUF WIE „+N WEITERE" (Critique 2026-10-26, Lauf 2): bis
 * hierher schaltete nur `hidden`, und das Raster darunter sprang um 81px,
 * waehrend „+N weitere" daneben 250ms glitt. Jetzt dieselbe Regel
 * (toggleRegion: Hoehe per FLIP der Nachbarn, unter reduzierter Bewegung nur
 * eine Blende). Wechselt die Auswahl bei offener Zeile, bleibt die Hoehe
 * stehen und nur der Inhalt blendet ueber - mit dem Inhaltswechsel der App
 * (swapContent), nicht mit einer eigenen Kurve.
 */
export function wireTodayTimeline(root: ParentNode) {
  todayFlagObserver?.disconnect();
  todayFlagObserver = null;
  const mini = root?.querySelector?.<HTMLElement>('.today-timeline--mini');
  if (mini) watchTimelineWidth(mini);
  const region = root?.querySelector?.<HTMLElement>('#today-timeline-detail');
  if (!region) return;
  const buttons = [...root.querySelectorAll<HTMLElement>('[data-timeline-event]')];
  const keyOf = (btn: HTMLElement) => btn.dataset.timelineEvent as string;
  const sameKey = (key: string | null) => buttons.filter((btn) => keyOf(btn) === key);
  // Die Spuren in Lesereihenfolge: das Band des Ganztaegigen, dann je Person.
  const laneOf = (btn: HTMLElement) => btn.closest('ul');
  const lanes = [...new Set(buttons.map(laneOf))];
  let owner: HTMLElement | null = todayTimelineOwner?.key === todayTimelineOpen
    ? sameKey(todayTimelineOpen)[todayTimelineOwner.nth] ?? null
    : null;
  const setOpen = (next: string | null, from: HTMLElement | null = null) => {
    const switching = todayTimelineOpen != null && next != null && !region.hidden;
    todayTimelineOpen = next;
    owner = next == null ? null : from;
    todayTimelineOwner = owner ? { key: next, nth: sameKey(next).indexOf(owner) } : null;
    for (const other of buttons) other.setAttribute('aria-expanded', keyOf(other) === next ? 'true' : 'false');
    if (next == null) {
      toggleRegion(region, false);
      return;
    }
    const rows = [...region.querySelectorAll<HTMLElement>('[data-timeline-detail]')];
    const showRow = () => {
      for (const row of rows) row.hidden = row.dataset.timelineDetail !== next;
    };
    if (switching) swapContent(rows.find((row) => row.dataset.timelineDetail === next) ?? null, showRow);
    else showRow();
    // Auch beim Wechsel: ein Zuklappen, das gerade laeuft, haelt hier an.
    toggleRegion(region, true);
  };
  const focusButton = (btn: HTMLElement | null | undefined) => {
    if (!btn) return;
    for (const other of buttons) other.setAttribute('tabindex', other === btn ? '0' : '-1');
    btn.focus();
  };
  // Der Block der Nachbarspur, dessen Beginn dem eigenen am naechsten liegt;
  // im Band (ohne Beginn) der erste. Gleich nah gewinnt der fruehere.
  const across = (btn: HTMLElement, step: number) => {
    const lane = lanes[lanes.indexOf(laneOf(btn)) + step];
    if (!lane) return null;
    const startOf = (other: HTMLElement) => Number(other.closest<HTMLElement>('[data-timeline-at]')?.dataset.timelineAt ?? NaN);
    const at = startOf(btn);
    const distance = (other: HTMLElement) => (Number.isFinite(at) && Number.isFinite(startOf(other)) ? Math.abs(startOf(other) - at) : 0);
    return buttons.filter((other) => laneOf(other) === lane)
      .reduce<HTMLElement | null>((best, other) => (!best || distance(other) < distance(best) ? other : best), null);
  };
  buttons.forEach((btn, index) => {
    btn.addEventListener('click', () => {
      const key = keyOf(btn);
      setOpen(todayTimelineOpen === key ? null : key, btn);
    });
    btn.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        focusButton(across(btn, e.key === 'ArrowUp' ? -1 : 1));
        return;
      }
      const move = ({ ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 } as Record<string, number>)[e.key];
      if (move != null) {
        e.preventDefault();
        focusButton(buttons[Math.max(0, Math.min(buttons.length - 1, move))]);
      }
    });
  });
  const close = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || todayTimelineOpen == null) return;
    const back = owner ?? sameKey(todayTimelineOpen)[0];
    e.preventDefault();
    setOpen(null);
    focusButton(back);
  };
  region.addEventListener('keydown', close);
  for (const btn of buttons) btn.addEventListener('keydown', close);
  const timeline = root.querySelector<HTMLElement>('.today-timeline:not(.today-timeline--mini)');
  if (timeline?.querySelector('[data-timeline-flag]')) watchTimelineWidth(timeline);
}

/** Legt ab, was von der Breite abhaengt, und wieder, wenn sie sich aendert. */
function watchTimelineWidth(timeline: HTMLElement) {
  placeTodayTimelineFlag(timeline);
  if (typeof ResizeObserver !== 'function') return;
  todayFlagObserver = new ResizeObserver(() => placeTodayTimelineFlag(timeline));
  todayFlagObserver.observe(timeline);
}

/**
 * Der Jetzt-Strich wandert mit dem Minutentakt, ohne das Blatt neu zu bauen:
 * der Fingerabdruck des Tages (todayFingerprint) aendert sich erst, wenn ein
 * Eintrag beginnt oder endet - dann baut die Uebersicht ohnehin neu.
 * Dazwischen setzt diese Funktion nur die Lage und die Uhrzeit, und die Fahne
 * des Naechsten zaehlt herunter („in 25 Min" -> „in 24 Min"), samt dem
 * zugaenglichen Namen ihres Blocks. Hat er begonnen, schweigt sie, bis der
 * Neuaufbau den naechsten nennt.
 */
export function updateTodayTimelineNow(root: ParentNode | null | undefined, now: Date = new Date()) {
  const timeline = root?.querySelector?.<HTMLElement>('.today-timeline');
  if (!timeline) return;
  const flag = timeline.querySelector<HTMLElement>('[data-timeline-flag]');
  if (flag) {
    const clock = flag.dataset.flagClock ?? '';
    const when = relativeWhen(Number(flag.dataset.flagAt), now, clock);
    flag.hidden = !when;
    if (when) {
      flag.textContent = when.label;
      for (const spoken of timeline.querySelectorAll('[data-timeline-when]')) spoken.textContent = `, ${spokenWhen(when, clock)}`;
    }
  }
  const start = Number(timeline.dataset.timelineStart);
  const end = Number(timeline.dataset.timelineEnd);
  const minute = householdMinuteOf(now);
  if (!(end > start) || minute == null || minute < start || minute > end) {
    placeTodayTimelineFlag(timeline);
    return;
  }
  // Dasselbe Knie, mit dem die Leiste gezeichnet ist (data-timeline-knee):
  // springt es zur vollen Stunde, baut der Fingerabdruck ohnehin neu. Die
  // Kurzfassung traegt keins und bleibt linear.
  const kneeAttr = timeline.dataset.timelineKnee;
  const scale = timelineScale({ start, end, knee: kneeAttr == null || kneeAttr === '' ? null : Number(kneeAttr) });
  timeline.style.setProperty('--tl-now', String(scale.x(minute)));
  for (const hour of timeline.querySelectorAll<HTMLElement>('.today-timeline__hour[data-minute]')) {
    hour.classList.toggle('today-timeline__hour--covered', timelineHourCovered(scale, Number(hour.dataset.minute), minute));
  }
  const label = timeline.querySelector<HTMLElement>('.today-timeline__now-time');
  if (label) label.textContent = formatTime(now);
  placeTodayTimelineFlag(timeline);
}

/* „ALS NAECHSTES" (Entwurf „Heute wichtig", 2026-10-26): auf der breiten
 * Buehne drei Zellen nebeneinander - das Naechste, das Ueberfaellige, der
 * Einkauf zuletzt. Was nicht passt, zaehlt „+N weitere" in der Fussleiste.
 * Die Termine stehen dort in der Zeitleiste, nicht in der Liste. */
export const PROGRAM_STRIP_CAP = 3;

/* Unter der breiten Buehne (Tablet, schmale Spalte) stehen die Zeilen
 * untereinander, so viele wie der Entwurf mobil zeigt. */
export const PROGRAM_COMPACT_CAP = 4;

/* DIE DREI BUEHNEN DES BLATTS (Critique 2026-10-26, Befund 1): `phone` (die
 * Telefon-Buehne, dynamischer Deckel), `compact` (unter 900px Containerbreite:
 * Kurzfassung plus Zeilen - dort waere eine Stunde schmaler als ihr Titel und
 * ein Block auf Touch 35px breit) und `wide` (Leiste mit Bloecken). Gemessen
 * wird das Blatt selbst, beim ersten Aufbau der Inhaltsbereich; ohne DOM
 * (Tests) gilt `wide`. Wechselt die Buehne beim Groessenziehen, baut die
 * Uebersicht neu (createPhoneProgramFit). */
export const TODAY_COMPACT_WIDTH = 900;
