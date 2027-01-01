/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t, formatDayMonth, getNumberFormat } from '/i18n.js';
import { shiftTimeText } from '/utils/date-format.ts';
import { todayKey, addLocalDays, parseLocalDateKey } from '/shared/date.ts';
import { scheduleMod } from './state.ts';
import type { ShiftType, SchedulePattern, ScheduleEntry, PatternDay } from './types.ts';
// Die Spanne im Zeitformat des Nutzers (R23, D11): hier stand sie roh als
// "22:00-06:00", auch wer 12 Stunden eingestellt hat, und anders als dieselbe
// Schicht im Kalender. Jetzt fragen beide utils/date-format.ts.
export const clockLabel = (shiftType: ShiftType | null | undefined): string => shiftTimeText(shiftType) || t('schedule.allDay');

export function monthKey(dateKey: string = todayKey()): string { return dateKey.slice(0, 7); }

function monthBounds(month: string): { from: string; to: string } | null {
  if (!/^\d{4}-\d{2}$/.test(month || '')) return null;
  const [year, value] = month.split('-').map(Number);
  if (value < 1 || value > 12) return null;
  const lastDay = new Date(Date.UTC(year, value, 0)).getUTCDate();
  return { from: month + '-01', to: month + '-' + String(lastDay).padStart(2, '0') };
}

export function statisticBounds(): { from: string; to: string } | null {
  const current = monthBounds(monthKey());
  if (scheduleMod.statistics.range === 'current') return current;
  if (scheduleMod.statistics.range === 'months') {
    const first = monthBounds(scheduleMod.statistics.monthFrom);
    const last = monthBounds(scheduleMod.statistics.monthTo);
    if (!first || !last || first.from > last.from) return null;
    return { from: first.from, to: last.to };
  }
  if (!scheduleMod.statistics.from || !scheduleMod.statistics.to || scheduleMod.statistics.from > scheduleMod.statistics.to) return null;
  return { from: scheduleMod.statistics.from, to: scheduleMod.statistics.to };
}

export function shiftMinutes(shiftType: ShiftType | null | undefined): number | null {
  if (!shiftType?.start_time || !shiftType?.end_time) return null;
  const toMinutes = (value: string): number => {
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  };
  const start = toMinutes(shiftType.start_time);
  let end = toMinutes(shiftType.end_time);
  if (end <= start) end += 24 * 60;
  return end - start;
}

export function formatHours(minutes: number): string {
  const hours = minutes / 60;
  // Locale-abhaengiges Dezimaltrennzeichen (Komma im Deutschen) statt eines
  // festen toFixed(1) - der geteilte Zahlenformatierer (i18n.js) traegt
  // dieselbe Rundung auf eine Nachkommastelle, faellt aber bei einer ganzen
  // Zahl von selbst auf keine Nachkommastelle zurueck (minimumFractionDigits
  // bleibt bei 0), genau das vorherige "9" statt "9.0".
  const value = getNumberFormat({ maximumFractionDigits: 1 }).format(hours);
  return t('schedule.hoursValue', { value });
}

// Personenbezogen und konfigurierbar (users.schedule_weekly_hours), NICHT ein
// Haushaltsfeld - ein Teilzeit- und ein Vollzeit-Mitglied im selben Haushalt
// haben unterschiedliche Sollstunden. 40 ist der Rueckfall, solange niemand
// einen eigenen Wert gesetzt hat; die Markierung bleibt ein Hinweis, kein
// Urteil - es gibt keine Ablehnung, nur eine Zahl neben einer anderen.
export const DEFAULT_WEEKLY_HOURS = 40;

// Ein ROLLIERENDES 7-Tage-Fenster statt fester Kalenderwochen (Mo-So o.ae.):
// ein Schichtblock kann eine Wochengrenze ueberspannen (z.B. Do-Mo als
// zusammenhaengende fuenf Tage) - feste Wochen zerschneiden ihn dann in zwei
// Haelften, von denen keine allein die Schwelle reisst, obwohl die
// zusammenhaengenden sieben Tage es sehr wohl tun. Der Wochenstart des
// Haushalts ist hier deshalb irrelevant: jedes Fenster von genau sieben
// aufeinanderfolgenden Kalendertagen zaehlt, nicht nur die, die an einem
// bestimmten Wochentag beginnen. Gemeldet wird nur das SCHLIMMSTE Fenster
// (nicht die Summe ueber alle ueberlappenden Fenster - die teilen sich
// dieselben Tage mehrfach, das wuerde denselben Ueberschuss vielfach zaehlen).
// S-02: derselbe Check, den der Server ohnehin durchsetzt (server/routes/
// schedule.js: "SELECT 1 FROM schedule_pattern_days WHERE pattern_id=? AND
// position>=?"), hier VORAB gegen die bereits im Client vorliegenden
// Zyklustage - eine Verkuerzung, die eine bestehende Zeile ausschliessen
// wuerde, kam bisher erst als Rohtext ("cycle_length cannot exclude existing
// pattern days.") vom Server zurueck. Reine Funktion (kein state-Zugriff),
// damit ein Test echte Tage hineingeben kann - dasselbe Muster wie
// overtimeInfo()/rangeDifference() in diesem Modul. `days` ist bewusst KEIN
// state.patterns-Zugriff hier: erwartet wird das bereits geladene
// `pattern.days`-Array (ein Eintrag je tatsaechlich in der Tabelle
// vorhandenen Zyklustag), 1-indexierte Position im Rueckgabewert, weil die
// Kartenansicht Positionen selbst auch 1-indexiert beschriftet (`position + 1`).
export function patternDaysExceedingCycleLength(days: PatternDay[] | null | undefined, cycleLength: number): { from: number; to: number } | null {
  const excludedPositions = (days ?? [])
    .map((day) => Number(day.position))
    .filter((position) => position >= cycleLength);
  if (!excludedPositions.length) return null;
  return { from: Math.min(...excludedPositions) + 1, to: Math.max(...excludedPositions) + 1 };
}

// S-04: Tage seit `fromKey` bis `toKey` (kann negativ sein, wenn `toKey` vor
// `fromKey` liegt) - beide sind reine YYYY-MM-DD-Schluessel, `parseLocalDateKey`
// baut daraus lokale Mitternachts-Zeitpunkte. Gerundet statt ganzzahlig geteilt:
// eine Zeitzone mit Sommerzeit-Umstellung zwischen den beiden Tagen liefert
// sonst 23h/25h-Differenzen, die knapp unter/ueber einem vollen Tag landen -
// derselbe Rundungs-Kommentar wie overtimeInfo()'s sixDaysMs-Fenster oben.
function daysBetweenKeys(fromKey: string, toKey: string): number {
  return Math.round((parseLocalDateKey(toKey).getTime() - parseLocalDateKey(fromKey).getTime()) / 86400000);
}

/**
 * S-04: naechstes Datum (>= todayKeyValue), an dem Zyklusposition `position`
 * (1-indexiert, wie die Kartenanzeige sie schon beschriftet) eintritt. Das
 * Muster wiederholt sich alle `cycleLength` Tage in BEIDE Richtungen ab
 * `anchor` - ein Tag VOR dem Anker ist kein Sonderfall, sondern dieselbe
 * Rechnung rueckwaerts (S-04: genau das war bisher unerklaert). Reine Funktion
 * (kein state-Zugriff) mit Vorgabewert fuer `todayKeyValue`, damit ein Test
 * ein festes "heute" hineingeben kann, ohne die Systemuhr zu faelschen.
 */
export function cycleDayNextDate(anchor: string, cycleLength: number, position: number, todayKeyValue: string = todayKey()): string {
  const length = Number(cycleLength);
  if (!anchor || !Number.isInteger(length) || length < 1) return anchor;
  const normalize = (value: number): number => ((value % length) + length) % length;
  const target = normalize(position - 1);
  const diff = daysBetweenKeys(anchor, todayKeyValue);
  const delta = normalize(target - normalize(diff));
  return addLocalDays(anchor, diff + delta);
}

/**
 * S-04: die Kopfzeile einer Zyklusposition ("1 · Do 10.09.") - dieselbe
 * Wochentag-Kurzform wie renderOverview()'s Tageskopf weiter unten
 * (`calendar.dayShort<Weekday>` + formatDayMonth()), hier fuer einen einzelnen
 * Zyklustag statt einer ganzen Woche. Faellt die naechste Wiederholung
 * ausserhalb eines gesetzten Gueltigkeitsfensters (valid_from/valid_until),
 * zeigt der Kopf stattdessen die ERSTE Wiederholung (anchor + position - 1) -
 * nie ein Datum, das das Muster laut seinem eigenen Fenster gar nicht zeigen
 * wuerde.
 */
export function cycleDayHeaderLabel(anchor: string, cycleLength: number, validFrom: string | null | undefined, validUntil: string | null | undefined, position: number, todayKeyValue: string = todayKey()): string {
  if (!anchor || !cycleLength) return String(position);
  let date = cycleDayNextDate(anchor, cycleLength, position, todayKeyValue);
  if ((validFrom && date < validFrom) || (validUntil && date > validUntil)) {
    date = addLocalDays(anchor, position - 1);
  }
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][parseLocalDateKey(date).getDay()];
  return `${position} · ${t(`calendar.dayShort${weekday}`)} ${formatDayMonth(date)}`;
}

// S-05: Ueberlappungsfenster zweier Gueltigkeitsfenster (valid_from/valid_until,
// leer = unbegrenzt) - dieselbe Bedingung, die der Server beim Aufloesen
// bereits durchsetzt (server/services/schedule.js#resolveEntries:
// "valid_from <= date_key AND valid_until >= date_key"), hier als reiner
// Intervall-Vergleich statt Tag-fuer-Tag. String-Vergleich reicht wieder
// (YYYY-MM-DD sortiert lexikographisch identisch zur Kalenderordnung, siehe
// rangeDifference() oben).
export function windowsOverlap(aFrom: string | null | undefined, aUntil: string | null | undefined, bFrom: string | null | undefined, bUntil: string | null | undefined): boolean {
  const aStart = aFrom || '0000-01-01';
  const aEnd = aUntil || '9999-12-31';
  const bStart = bFrom || '0000-01-01';
  const bEnd = bUntil || '9999-12-31';
  return aStart <= bEnd && bStart <= aEnd;
}

// S-05: findet eine ANDERE aktive Musterkarte derselben Person, deren Fenster
// das neue/gerade bearbeitete ueberschneidet - Grundlage sowohl fuer die
// Rueckfrage vor dem Anlegen (saveCreatedSchedule()) als auch fuer die
// Reaktivieren-Rueckfrage (submitForm()' pattern-update-Zweig).
export function findOverlappingActivePattern(patterns: SchedulePattern[], userId: number | string | null | undefined, validFrom: string | null | undefined, validUntil: string | null | undefined, excludeId: number | string | null = null) {
  return patterns.find((pattern) => pattern.is_active
    && Number(pattern.user_id) === Number(userId)
    && (excludeId == null || Number(pattern.id) !== Number(excludeId))
    && windowsOverlap(pattern.valid_from, pattern.valid_until, validFrom, validUntil));
}

// S-05: dieselbe Prioritaet wie der Server (server/services/schedule.js#
// scheduleData: "ORDER BY user_id, valid_from DESC, id DESC") - SQLite sortiert
// NULL in DESC zuletzt, ein unbegrenztes valid_from verliert also gegen jedes
// gesetzte Datum.
function comparePatternPriority(a: SchedulePattern, b: SchedulePattern): number {
  const aFrom = a.valid_from ?? null;
  const bFrom = b.valid_from ?? null;
  if (aFrom !== bFrom) {
    if (aFrom == null) return 1;
    if (bFrom == null) return -1;
    return aFrom < bFrom ? 1 : -1;
  }
  return Number(b.id) - Number(a.id);
}

/**
 * S-05: welches Muster gewinnt HEUTE fuer diese Person - null, solange sich
 * keine zwei aktiven Muster ueberhaupt ueberschneiden (eine einzelne aktive
 * Karte braucht kein "gewinnt"-Abzeichen, siehe patternCard()).
 */
export function resolveWinningPatternId(patterns: SchedulePattern[], userId: number | string | null | undefined, dateKey: string): number | null {
  const candidates = patterns.filter((pattern) => pattern.is_active
    && Number(pattern.user_id) === Number(userId)
    && (!pattern.valid_from || pattern.valid_from <= dateKey)
    && (!pattern.valid_until || pattern.valid_until >= dateKey));
  if (candidates.length < 2) return null;
  return [...candidates].sort(comparePatternPriority)[0].id;
}

export function overtimeInfo(entries: ScheduleEntry[], weeklyHours = DEFAULT_WEEKLY_HOURS): { over: boolean; excessMinutes: number } {
  const days = entries
    .map((entry) => ({ day: parseLocalDateKey(entry.date_key).getTime(), minutes: entry.shift_type ? (shiftMinutes(entry.shift_type) ?? 0) : 0 }))
    .sort((a, b) => a.day - b.day);
  const sixDaysMs = 6 * 86400000;
  let windowStart = 0;
  let windowSum = 0;
  let worstWindowMinutes = 0;
  for (let end = 0; end < days.length; end += 1) {
    windowSum += days[end].minutes;
    while (days[windowStart].day < days[end].day - sixDaysMs) {
      windowSum -= days[windowStart].minutes;
      windowStart += 1;
    }
    worstWindowMinutes = Math.max(worstWindowMinutes, windowSum);
  }
  const excessMinutes = Math.max(0, worstWindowMinutes - weeklyHours * 60);
  return { over: excessMinutes > 0, excessMinutes };
}

/**
 * Fasst zusammenhaengende Tage derselben Person mit derselben Schichtart/Notiz
 * zu EINER Zeile zusammen - reine Anzeige- und Sammelaktions-Ebene, die
 * Tabelle bleibt unveraendert ein Eintrag pro Tag. Ohne das zeigte ein
 * zweiwoechiger "frei"-Bereich vierzehn identische Zeilen und liess sich nur
 * Tag fuer Tag bearbeiten oder loeschen - genau die Muehe, die `overrides/fill`
 * beim Anlegen schon abgenommen hatte (Nutzer-Feedback nach dem Live-Test).
 */
// Zwei field_values-Objekte gelten als gleich, wenn sie dieselben Schluessel
// UND Werte tragen - Schluesselreihenfolge ist bei einem aus JSON geparsten
// Objekt kein verlaessliches Merkmal, deshalb kein blosser JSON.stringify()-Vergleich.
export function sameFieldValues(a: Record<string, string> = {}, b: Record<string, string> = {}): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a[key] === b[key]);
}

/**
 * Was von der ALTEN Spanne ausserhalb der NEUEN liegt - 0 bis 2 Reststuecke
 * (verkuerzt sie an einem Ende, an beiden, oder erweitert sie nur, dann keins).
 * String-Vergleich reicht: YYYY-MM-DD sortiert lexikographisch identisch zur
 * Kalenderordnung, dieselbe Eigenschaft, auf der `date_key >= ?` in den Routen
 * schon beruht.
 */
export function rangeDifference(oldFrom: string, oldTo: string, newFrom: string, newTo: string): { from: string; to: string }[] {
  const spans: { from: string; to: string }[] = [];
  if (oldFrom < newFrom) {
    const end = addLocalDays(newFrom, -1) < oldTo ? addLocalDays(newFrom, -1) : oldTo;
    if (oldFrom <= end) spans.push({ from: oldFrom, to: end });
  }
  if (oldTo > newTo) {
    const start = addLocalDays(newTo, 1) > oldFrom ? addLocalDays(newTo, 1) : oldFrom;
    if (start <= oldTo) spans.push({ from: start, to: oldTo });
  }
  return spans;
}

// Note plus jedes ueberlagerungssichtbare Feld mit einem Wert, gemeinsam eine
// Zeile - dieselbe Form nutzen die Uebersicht-Bloecke hier UND calendar.js'
// scheduleEntryTitle()-Tooltip, damit "was ergaenzt den Namen" an genau einer
// Stelle definiert ist statt zweimal (leicht) verschieden nachgebaut zu werden.
// Bewusst NUR die Felder, deren show_in_overlay gesetzt ist - ein Feld ohne
// diesen Haken ist im Editor pflegbar, aber hier absichtlich unsichtbar.
export function overlayMeta(entry: ScheduleEntry): string {
  const overlayFields = (entry.shift_type?.fields ?? []).filter((field) => field.show_in_overlay && entry.field_values?.[field.id]);
  return [entry.note, ...overlayFields.map((field) => `${field.name}: ${entry.field_values![field.id]}`)].filter(Boolean).join(' · ');
}

// S-17: Eintraege selbst tragen keine einzelne durchgehende Id - welche Spalte
// zaehlt (pattern_day_id/override_id/extra_id), haengt von `source` ab (siehe
// server/services/schedule.js#scheduleData). Diese zusammengesetzte Kennung
// aus Datum+Person+Herkunft+Herkunfts-Id reicht, um einen Klick auf eine
// gerenderte Zeile/einen Block (Heute-Karte, Uebersicht-Bloecke) wieder auf
// genau dieses Objekt zurueckzufuehren, ohne den Eintrag selbst als
// Data-Attribut zu serialisieren.
export function scheduleEntryMatchKey(entry: ScheduleEntry): string {
  const sourceId = entry.source === 'pattern' ? (entry.pattern_day_id ?? `p${entry.pattern_id}`)
    : entry.source === 'override' ? (entry.override_entry_id ?? entry.override_id) : entry.extra_id;
  return [entry.date_key, entry.user_id, entry.source, sourceId].join(':');
}
