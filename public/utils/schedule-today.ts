// EINE QUELLE fuer das, was "heute auf einen Blick" und die Schichtarten-Regeln brauchen: Uhrzeiten, Nachtschicht/24-h-Fortsetzung, der
// Zustand eines Eintrags gegen die Uhr, der Titel. Rein (nur t() und date-format), damit die Startseiten-Kachel es laedt, ohne die
// Seite des Schichtplans (pages/schedule/shared.ts) mitzuziehen; shared.ts fuehrt alles unveraendert weiter aus.
type ShiftTimes = Partial<ShiftType> | null | undefined;
/** A shift type that has both clock times. */
type ShiftClock = Partial<ShiftType> & { start_time: string; end_time: string };
import type { DayRow, ScheduleEntry, ShiftType, ShiftTypeField } from '/utils/schedule-types.ts';
import { t } from '/i18n.js';
import { clockText, shiftTimeText, shiftTimeShortText, NEXT_DAY_MARK } from '/utils/date-format.ts';
import { isCancelled, lessonRoom } from '/utils/schedule-plan.ts';

export function shiftMinutes(shiftType: ShiftClock): number;
export function shiftMinutes(shiftType: ShiftTimes): number | null;
export function shiftMinutes(shiftType: ShiftTimes): number | null {
  if (!shiftType?.start_time || !shiftType?.end_time) return null;
  const start = clockMinutes(shiftType.start_time);
  let end = clockMinutes(shiftType.end_time);
  if (end <= start) end += MINUTES_PER_DAY;
  return end - start;
}

export const MINUTES_PER_DAY = 24 * 60;

/** Minuten seit Mitternacht aus "HH:MM" (auch "HH:MM:SS"). */
export const clockMinutes = (value: any) => {
  const [hours, minutes] = String(value).split(':').map(Number);
  return hours * 60 + minutes;
};

export const hasClockTimes = (type: ShiftTimes): type is ShiftClock => Boolean(type?.start_time && type?.end_time);

/** Ein 24-Stunden-Dienst: Beginn = Ende (1440 Minuten, keine Nachtschicht). */
export const isFullDayShift = (type: ShiftTimes): boolean => hasClockTimes(type) && type.start_time === type.end_time;

/**
 * Eine Nachtschicht: sie geht ueber Mitternacht HINAUS - das Ende liegt vor dem
 * Beginn UND nach 00:00. Eine Spaetschicht 14:00-00:00 endet an Mitternacht und
 * ist keine; ein 24-h-Dienst (Beginn = Ende) ebenso wenig.
 */
export const isNightShift = (type: ShiftTimes): boolean => hasClockTimes(type) && type.end_time < type.start_time && type.end_time !== '00:00';

/**
 * Der sichtbare Name eines Eintrags aus seinen Feldern: der ERSTE Wert (in der Reihenfolge der Felder) eines Feldes, das an der
 * Schichtart haengt, "im Kalender zeigen" traegt und fuer diesen Eintrag ausgefuellt ist - bei einem Stundenplan das Fach statt der
 * Stundennummer. '' ohne einen. Der EINE Ort dieser Regel (shiftUnitHtml und alle Beschriftungen fragen ihn).
 */
export function overlayLabel(type: ShiftType | null | undefined, values: Record<string, string> = {}) {
  const fields = (type?.fields ?? []).filter((field: ShiftTypeField) => field.show_in_overlay).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const field of fields) {
    const value = String(values?.[field.id] ?? '').trim();
    if (value) return value;
  }
  return '';
}

/** Was von GESTERN in diesen Tag hineinreicht: Nachtschicht (ueber Mitternacht HINAUS) und 24-h-Dienst. Dieselbe Regel in Tag, Woche, Monat und Tagesblatt. */
export const continuesInto = (previousEntries: ScheduleEntry[] = []) => previousEntries.filter((entry) => entry.shift_type && !isCancelled(entry) && (isNightShift(entry.shift_type) || isFullDayShift(entry.shift_type)));

// ---------------------------------------------------------------------------
// "Heute auf einen Blick": der Zustand eines Eintrags gegen die Uhr, der Titel und die Spanne eines Tages. EIN Ort fuer Haushalt
// "Heute", die Wochenansicht und die Startseiten-Kachel.
// ---------------------------------------------------------------------------

const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Fruehester Beginn und spaetestes Ende (Beginn + Dauer, ueber 1440 hinaus am Folgetag) der Eintraege mit Uhrzeit, in Minuten; null ohne. */
function entriesSpan(list: ScheduleEntry[]) {
  const timed = list.filter((entry: ScheduleEntry) => hasClockTimes(entry.shift_type) && !isCancelled(entry));
  if (!timed.length) return null;
  return {
    start: Math.min(...timed.map((entry: ScheduleEntry) => clockMinutes(entry.shift_type!.start_time!))),
    end: Math.max(...timed.map((entry: ScheduleEntry) => clockMinutes(entry.shift_type!.start_time!) + shiftMinutes(entry.shift_type)!)),
  };
}

/** "8-13:20" - die dichte Spanne eines Tages mit mehreren Eintraegen; ab 24 h mit dem echten Ende, am Folgetag mit "+1" (06-14 plus Nacht 22-08). */
export function compactSpanText(list: ScheduleEntry[]) {
  const span = entriesSpan(list);
  if (!span) return '';
  const text = shiftTimeShortText({ start_time: hhmm(span.start), end_time: hhmm(span.end) });
  return span.end > MINUTES_PER_DAY && span.end % MINUTES_PER_DAY > span.start ? text + NEXT_DAY_MARK : text;
}

/** "08:00 - 13:20" in der Zeitform des Nutzers (Zusammenfassung einer Person); '' ohne Uhrzeit. */
export function longSpanText(list: ScheduleEntry[]) {
  const span = entriesSpan(list);
  return span ? shiftTimeText({ start_time: hhmm(span.start), end_time: hhmm(span.end) }) : '';
}

/**
 * Der Zustand eines Eintrags gegen die Uhr, in Minuten seit Mitternacht des angesehenen Tages: `past`, `now`, `next` oder `allday`
 * (ohne Uhrzeit). `cont`: der Eintrag kam von GESTERN (Nachtschicht, 24-h-Dienst, `continuesInto`) und laeuft heute bis zu seinem
 * Ende - bis dahin ist er "jetzt". Eine Nachtschicht von heute laeuft bis Mitternacht, danach gehoert sie dem Folgetag.
 */
export function entryClockState(entry: ScheduleEntry, { nowMinutes, cont = false }: { nowMinutes: number; cont?: boolean }) {
  const type = entry.shift_type;
  if (!hasClockTimes(type)) return 'allday';
  if (cont) return nowMinutes < clockMinutes(type.end_time) ? 'now' : 'past';
  const start = clockMinutes(type.start_time);
  const end = Math.min(start + shiftMinutes(type), MINUTES_PER_DAY);
  if (nowMinutes >= end) return 'past';
  return nowMinutes >= start ? 'now' : 'next';
}

/**
 * Die Zeilen EINER Person an EINEM Tag: was von gestern hereinreicht (`cont`) zuerst, dann die Eintraege nach Beginn (ohne Uhrzeit vor
 * den anderen); ein Frei-Marker (ohne Schichtart) ist keine Zeile. `nowMinutes === null` (ein anderer Tag als heute): Zustand `plain`.
 */
export function dayRows(entries: ScheduleEntry[] = [], previous: ScheduleEntry[] = [], { nowMinutes = null }: { nowMinutes?: number | null } = {}): DayRow[] {
  const startOf = (row: any) => (row.cont ? -2 : hasClockTimes(row.entry.shift_type) ? clockMinutes(row.entry.shift_type.start_time) : -1);
  return [
    ...continuesInto(previous).map((entry) => ({ entry, cont: true })),
    ...entries.filter((entry) => entry.shift_type).map((entry) => ({ entry, cont: false })),
  ]
    .sort((a, b) => startOf(a) - startOf(b))
    .map((row) => ({ ...row, state: isCancelled(row.entry) ? 'cancelled' : nowMinutes === null ? 'plain' : entryClockState(row.entry, { nowMinutes, cont: row.cont }) }));
}

/** Was bei der Person JETZT los ist: `now` (mit `current` und dem naechsten), `allday`, `next`, `done` (alles vorbei) oder `free`. */
export function personNow(rows: any[]) {
  const next = rows.find((row: any) => row.state === 'next') ?? null;
  const current = rows.find((row: any) => row.state === 'now');
  if (current) return { kind: 'now', current, next };
  const allday = rows.find((row: any) => row.state === 'allday');
  if (allday) return { kind: 'allday', current: allday, next };
  if (next) return { kind: 'next', current: null, next };
  return { kind: rows.some((row: any) => row.state !== 'cancelled') ? 'done' : 'free', current: null, next: null };
}

/** Die Werte der Anzeigefelder (`show_in_overlay`) eines Eintrags in Feldreihenfolge; leere fallen weg. Das Tagesblatt zeigt alle Felder, Listen nur diese. */
function overlayValueList(entry: ScheduleEntry) {
  return (entry.shift_type?.fields ?? []).filter((field: ShiftTypeField) => field.show_in_overlay).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((field: ShiftTypeField) => String(entry.field_values?.[field.id] ?? '').trim()).filter(Boolean);
}

/**
 * Ein STUNDENPLAN-TAG: die Person hat an diesem Tag mindestens zwei Eintraege aus der Rotation (`pattern`). Nur dort benennt das Fach
 * (der erste Anzeigewert) einen Eintrag; eine Zusatzschicht neben einer Schicht ist kein Stundenplan ("Training" neben "Nachtdienst").
 */
export function isTimetableDay(rows: any[]) {
  return rows.filter((row: any) => !row.cont && row.entry.source === 'pattern' && row.entry.shift_type).length >= 2;
}

/**
 * Der Titel eines Eintrags in Listen: am Stundenplan-Tag der erste Wert eines Anzeigefelds (das Fach, `overlayLabel`), sonst - und
 * ohne Wert - der Name der Schichtart ("Nachtdienst", "Training"); seine Anzeigewerte folgen dann als Meta ("ICU").
 */
export function rowTitle(entry: ScheduleEntry, timetable: boolean) {
  return (timetable && overlayLabel(entry.shift_type, entry.field_values)) || (entry.shift_type?.name ?? '');
}

/** Die Meta-Zeile: die Anzeigewerte, bei einem Fach als Titel ohne das Fach selbst. */
export function rowMeta(entry: ScheduleEntry, timetable: boolean) {
  if (entry.source === 'plan') return lessonRoom(entry);
  const used = timetable ? overlayLabel(entry.shift_type, entry.field_values) : '';
  return overlayValueList(entry).filter((value: any) => value !== used).join(' \u00b7 ');
}

/** Der Name fuer Screenreader: die Schichtart immer, ein Fach als Titel dahinter ("3. Stunde, Englisch"). */
export function rowSpokenName(entry: ScheduleEntry, timetable: boolean) {
  const name = entry.shift_type?.name ?? '';
  const title = rowTitle(entry, timetable);
  return title && title !== name ? `${name}, ${title}` : name;
}

/**
 * Die Worte der "Jetzt"-Zeile einer Person (Haushalt "Heute", Startseiten-Kachel): `kind`, `lead` ("Jetzt", "ab 10:00", "Fuer heute fertig",
 * "frei"), `title`, `meta`, `trail` ("bis 10:40") und `then` ("danach Englisch"). `rows` sind die Zeilen der Person (dayRows).
 */
export function personNowText(rows: any[]) {
  const now = personNow(rows);
  const several = isTimetableDay(rows);
  const clock = (value: any) => clockText(value, { suffix: false });
  const words = (row: any) => ({ title: rowTitle(row.entry, several), meta: rowMeta(row.entry, several) });
  const none = { title: '', meta: '', trail: '', then: '' };
  if (now.kind === 'now' || now.kind === 'allday') {
    const type = now.current.entry.shift_type;
    return {
      kind: now.kind, lead: now.kind === 'now' ? t('schedule.today.now') : '', ...words(now.current), then: now.next ? t('schedule.today.then', { title: [rowTitle(now.next.entry, several), rowMeta(now.next.entry, several)].filter(Boolean).join(' \u00b7 ') }) : '',
      trail: hasClockTimes(type) ? t('schedule.mine.until', { time: clock(type.end_time) }) : t('schedule.allDay'),
    };
  }
  if (now.kind === 'next') return { ...none, kind: 'next', lead: t('schedule.today.from', { time: clock(now.next.entry.shift_type.start_time) }), ...words(now.next) };
  if (now.kind === 'done') return { ...none, kind: 'done', lead: t('schedule.today.done') };
  return { ...none, kind: 'free', lead: t('schedule.today.freeShort') };
}
