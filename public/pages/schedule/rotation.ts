// Die Rhythmus-Hilfen: Zyklustage-Editor, Zyklus-Datumsrechnung und Plan-Prioritaet.
// Ohne eigene Oberflaeche - der Rotations-Editor (rotation-editor.ts), Monat und Tagesblatt nutzen sie.
import type { RotationCells } from './types.ts';
import type { ScheduleEntry, SchedulePattern, ShiftType, ShiftTypeField } from './types.ts';
import { formatDayMonth } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { todayKey, addLocalDays, parseLocalDateKey } from '/shared/date.ts';
import { hasClockTimes, isFullDayShift, attachedFieldValues, canManageOthers, currentUserId, formField, isNightShift, members, shiftMinutes, state, clockMinutes, weekdayShortByIndex } from './shared.ts';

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
function patternDaysExceedingCycleLength(days: { position: number | string }[], cycleLength: number) {
  const excludedPositions = (days ?? [])
    .map((day) => Number(day.position))
    .filter((position: number) => position >= cycleLength);
  if (!excludedPositions.length) return null;
  return { from: Math.min(...excludedPositions) + 1, to: Math.max(...excludedPositions) + 1 };
}

// S-04: Tage seit `fromKey` bis `toKey` (kann negativ sein, wenn `toKey` vor
// `fromKey` liegt) - beide sind reine YYYY-MM-DD-Schluessel, `parseLocalDateKey`
// baut daraus lokale Mitternachts-Zeitpunkte. Gerundet statt ganzzahlig geteilt:
// eine Zeitzone mit Sommerzeit-Umstellung zwischen den beiden Tagen liefert
// sonst 23h/25h-Differenzen, die knapp unter/ueber einem vollen Tag landen -
// derselbe Rundungs-Kommentar wie overtimeInfo()'s sixDaysMs-Fenster oben.
function daysBetweenKeys(fromKey: string, toKey: string) {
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
function cycleDayNextDate(anchor: string, cycleLength: number, position: number, todayKeyValue = todayKey()) {
  const length = Number(cycleLength);
  if (!anchor || !Number.isInteger(length) || length < 1) return anchor;
  const normalize = (value: any) => ((value % length) + length) % length;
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
export function cycleDayHeaderLabel(anchor: string, cycleLength: number, validFrom: string, validUntil: string, position: number, todayKeyValue = todayKey()) {
  if (!anchor || !cycleLength) return String(position);
  let date = cycleDayNextDate(anchor, cycleLength, position, todayKeyValue);
  if ((validFrom && date < validFrom) || (validUntil && date > validUntil)) {
    date = addLocalDays(anchor, position - 1);
  }
  return `${position} · ${weekdayShortByIndex(parseLocalDateKey(date).getDay())} ${formatDayMonth(date)}`;
}

// S-05: Ueberlappungsfenster zweier Gueltigkeitsfenster (valid_from/valid_until,
// leer = unbegrenzt) - dieselbe Bedingung, die der Server beim Aufloesen
// bereits durchsetzt (server/services/schedule.js#resolveEntries:
// "valid_from <= date_key AND valid_until >= date_key"), hier als reiner
// Intervall-Vergleich statt Tag-fuer-Tag. String-Vergleich reicht wieder
// (YYYY-MM-DD sortiert lexikographisch identisch zur Kalenderordnung, siehe
// rangeDifference() oben).
function windowsOverlap(aFrom: string, aUntil: string, bFrom: string, bUntil: string) {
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
export function findOverlappingActivePattern(patterns: SchedulePattern[], userId: number, validFrom: string, validUntil: string, excludeId: number | null = null) {
  return patterns.find((pattern: SchedulePattern) => pattern.is_active
    && Number(pattern.user_id) === Number(userId)
    && (excludeId == null || Number(pattern.id) !== Number(excludeId))
    && windowsOverlap(pattern.valid_from!, pattern.valid_until!, validFrom, validUntil));
}

// S-05: dieselbe Prioritaet wie der Server (server/services/schedule.js#
// scheduleData: "ORDER BY user_id, valid_from DESC, id DESC") - SQLite sortiert
// NULL in DESC zuletzt, ein unbegrenztes valid_from verliert also gegen jedes
// gesetzte Datum.
function comparePatternPriority(a: SchedulePattern, b: SchedulePattern) {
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
function resolveWinningPatternId(patterns: SchedulePattern[], userId: number, dateKey: string) {
  const candidates = patterns.filter((pattern: SchedulePattern) => pattern.is_active
    && Number(pattern.user_id) === Number(userId)
    && (!pattern.valid_from || pattern.valid_from <= dateKey)
    && (!pattern.valid_until || pattern.valid_until >= dateKey));
  if (candidates.length < 2) return null;
  return [...candidates].sort(comparePatternPriority)[0].id;
}

// Der Feld-Unterblock einer Zeile, sourced aus dem Schichttyp des GERADE
// gewaehlten Werts. `writable=false` disabled JEDES Eingabefeld mit: ein
// fremdes Muster rendert rein lesend, und ein aktives <input> ohne Speicherpfad
// waere eine Eingabe, die niemals ankommt.
export function dayRowFieldsHtml(shiftTypeId: number | null, fieldValues: Record<string, string> = {}, writable = true) {
  const type = state.types.find((t) => Number(t.id) === Number(shiftTypeId));
  if (!type?.fields?.length) return '';
  const disabledAttr = writable ? '' : ' disabled';
  return '<div class="schedule-day-row-fields" data-day-row-fields>' + type.fields.map((field: ShiftTypeField) =>
    formField(field.name, '<input class="form-input" data-field-value="' + field.id + '" maxlength="500" value="' + esc(fieldValues[field.id] ?? '') + '"' + disabledAttr + '>')
  ).join('') + '</div>';
}

/** Die Zeilen eines Zyklustags aus den gespeicherten Tagen, je Position. */
function patternDaysByPosition(pattern: SchedulePattern) {
  const assigned = new Map();
  for (const day of pattern.days ?? []) {
    const position = Number(day.position);
    if (!assigned.has(position)) assigned.set(position, []);
    assigned.get(position).push({ shiftTypeId: day.shift_type_id, fieldValues: day.field_values ?? {} });
  }
  return assigned;
}

/**
 * In welcher Reihenfolge Angaben und Tage geschrieben werden. Der Server
 * weist eine Zykluslaenge ab, die belegte Tage ausschliesst, und Tage jenseits
 * der gespeicherten Laenge: wird der Zyklus KUERZER, gehen deshalb zuerst die
 * Tage (alle innerhalb der neuen UND der alten Laenge), sonst zuerst die Angaben.
 */
export function patternSaveOrder(oldCycleLength: number, newCycleLength: number) {
  return Number(newCycleLength) < Number(oldCycleLength) ? ['days', 'pattern'] : ['pattern', 'days'];
}

// ---------------------------------------------------------------------------
// Das Zyklusmodell des Rotations-Editors. `cells` ist eine Map
// Position (0-basiert) -> Liste von Eintraegen `{ shiftTypeId, fieldValues }`:
// ein leerer/fehlender Eintrag ist ein freier Tag (der Server loest eine Position
// ohne Zeile genau so auf), mehrere Eintraege sind ein Stundenplan. Die Map
// schrumpft NIE mit der Zykluslaenge - wer 3 Wochen auf 2 kuerzt und wieder auf
// 3 verlaengert, findet die dritte Woche unveraendert vor; geschrieben wird nur,
// was innerhalb der Laenge liegt (cellsToDays).
// ---------------------------------------------------------------------------

export function cellsFromPattern(pattern: SchedulePattern) {
  const cells = new Map();
  for (const [position, entries] of patternDaysByPosition(pattern ?? {})) cells.set(position, entries.filter((entry: ScheduleEntry) => entry.shiftTypeId != null));
  return cells;
}

/** Die Zeilen fuer `PUT /patterns/:id/days`: nur belegte Eintraege innerhalb der Laenge. */
export function cellsToDays(cells: RotationCells, cycleLength: number) {
  const days: { position: number; shift_type_id: number; field_values: Record<string, string> }[] = [];
  for (let position = 0; position < cycleLength; position += 1) {
    for (const entry of cells.get(position) ?? []) {
      if (entry.shiftTypeId == null) continue;
      days.push({ position, shift_type_id: Number(entry.shiftTypeId), field_values: attachedFieldValues(entry.shiftTypeId, entry.fieldValues) });
    }
  }
  return days;
}

/**
 * Malt eine Zelle. `brush` ist eine Schichtart-Id oder null (Frei). Ersetzen ist
 * der Normalfall; mit `add` kommt der Eintrag ZUSAETZLICH dazu (zweite Klasse am
 * selben Tag) - dieselbe Schichtart zweimal an einem Tag waere ein Doppelklick,
 * kein Stundenplan, und wird nicht doppelt angelegt.
 */
export function paintCell(cells: RotationCells, position: number, brush: number | null, { add = false } = {}) {
  const current = cells.get(position) ?? [];
  if (brush == null) { cells.set(position, []); return; }
  if (add) {
    if (!current.some((entry) => Number(entry.shiftTypeId) === Number(brush))) cells.set(position, [...current, { shiftTypeId: Number(brush), fieldValues: {} }]);
    return;
  }
  // Dieselbe Schichtart auf eine Zelle, die genau sie traegt: Feldwerte bleiben.
  if (current.length === 1 && Number(current[0].shiftTypeId) === Number(brush)) return;
  cells.set(position, [{ shiftTypeId: Number(brush), fieldValues: {} }]);
}

/** Minuten einer Zellgruppe (eine Woche oder alle Tage), ueber die Dauer der Schichtarten. */
export function cellsMinutes(cells: RotationCells, from: number, to: number, types = state.types) {
  let minutes = 0;
  for (let position = from; position < to; position += 1) {
    for (const entry of cells.get(position) ?? []) {
      const type = types.find((item) => Number(item.id) === Number(entry.shiftTypeId));
      minutes += shiftMinutes(type) ?? 0;
    }
  }
  return minutes;
}

/** Die Zyklusposition (0-basiert) eines Datums - dieselbe Rechnung wie der Server (cyclePosition). */
export function cyclePositionOf(anchor: string, cycleLength: number, dateKey: string) {
  const length = Number(cycleLength);
  return (((daysBetweenKeys(anchor, dateKey) % length) + length) % length);
}

/**
 * Der Plan, der fuer eine Person an einem Tag gilt (der EINE Ort dieser Regel): aktiv, gueltig, bei Ueberschneidung der
 * gewinnende (resolveWinningPatternId, die Regel des Servers). null ohne einen.
 */
export function rotationOn(userId: number, dateKey: string, patterns = state.patterns) {
  const valid = patterns.filter((item) => item.is_active && Number(item.user_id) === Number(userId)
    && (!item.valid_from || item.valid_from <= dateKey) && (!item.valid_until || item.valid_until >= dateKey));
  const winner = valid.length > 1 ? resolveWinningPatternId(patterns, userId, dateKey) : valid[0]?.id;
  return valid.find((item) => Number(item.id) === Number(winner)) ?? null;
}

/** Die Schichtarten (Ids), die die Rotation einer Person an einem Tag vorsieht; leer ohne Rotation oder an einem freien Zyklustag. */
export function rotationTypeIdsOn(userId: number, dateKey: string, patterns = state.patterns) {
  const pattern = rotationOn(userId, dateKey, patterns);
  if (!pattern) return [];
  const position = cyclePositionOf(pattern.anchor_date, pattern.cycle_length, dateKey);
  return (pattern.days ?? []).filter((row: any) => Number(row.position) === position && row.shift_type_id != null).map((row: any) => Number(row.shift_type_id));
}

// ---------------------------------------------------------------------------
// Vorlagen. Jede Vorlage nennt ROLLEN je Zyklustag (frueh, spaet, nacht, buero,
// schule, frei); ein Haushalt hat seine eigenen Schichtarten, deshalb wird eine
// Rolle ueber Name und Tageszeit auf eine VORHANDENE Schichtart abgebildet.
// Findet sich fuer eine Rolle keine, entfaellt die Vorlage - es entsteht nie
// still eine neue Schichtart.
// ---------------------------------------------------------------------------

const R = { e: 'early', l: 'late', n: 'night', o: 'office', s: 'school', f: null };
const roles = (text: string) => text.split(' ').map((code) => R[code as keyof typeof R]);

// `weekBound`: die Rollen sind an Wochentage gebunden (Position 0 = Montag) - beim Anwenden wird der Zyklus auf den
// Wochentag des Zyklusbeginns gedreht (rotateTemplateCells). Die 10-Tage-Folge kennt keine Wochentage.
export const ROTATION_TEMPLATES = [
  { id: 'three-weeks', cycleLength: 21, weekBound: true, roles: roles('e e e e e f f l l l l l f f n n n n f f f') },
  { id: 'two-two-two', cycleLength: 10, weekBound: false, roles: roles('e e l l n n f f f f') },
  { id: 'office-week', cycleLength: 7, weekBound: true, roles: roles('o o o o o f f') },
  { id: 'school-week', cycleLength: 7, weekBound: true, roles: roles('s s s s s f f') },
];

/**
 * Dreht eine Wochentags-Vorlage (Position 0 = Montag) auf einen Zyklusbeginn an `anchorWeekday` (getDay: 0 = Sonntag):
 * Position p liegt dann auf dem Wochentag `anchorWeekday + p`, und eine Bueroschicht Mo-Fr bleibt Mo-Fr, auch wenn
 * die Woche am Sonntag oder Samstag beginnt.
 */
export function rotateTemplateCells(cells: RotationCells, cycleLength: number, anchorWeekday: number) {
  // Position k ist der erste Montag des Zyklus; dort beginnt die Vorlage (modulo der ZYKLUSLAENGE - bei 21 Tagen
  // bleibt die Frueh-Woche die erste, nicht die zweite). Davor stehen die letzten Tage der Vorlage.
  const firstMonday = (((1 - anchorWeekday) % 7) + 7) % 7;
  const rotated = new Map();
  for (let position = 0; position < cycleLength; position += 1) {
    const source = cells.get((((position - firstMonday) % cycleLength) + cycleLength) % cycleLength);
    if (source) rotated.set(position, source.map((entry) => ({ ...entry, fieldValues: { ...(entry.fieldValues ?? {}) } })));
  }
  return rotated;
}

const NAME_HINTS = {
  early: /fr(ü|ue)h|early|morning|matin|ma(ñ|n)ana|manh(ã|a)|mattin|ochtend|rann|r(ã|a)no|morgon|tidlig|aamu|sabah|πρωί|утр|ранн|早/i,
  late: /sp(ä|ae)t|late|afternoon|apr(è|e)s-midi|tarde|pomeriggio|middag|popołud|eftermiddag|iltap|akşam|απόγευμα|поздн|вечер|晚|午後/i,
  night: /nacht|night|nuit|noche|noite|notte|nocn|natt|nacht|yö|gece|νύχτα|ночн|夜/i,
  office: /b(ü|ue)ro|office|bureau|oficina|escrit(ó|o)rio|ufficio|kantoor|biuro|kontor|toimisto|ofis|γραφείο|офис|办公|辦公|オフィス/i,
  school: /schul|school|(é|e)cole|escuela|escola|scuola|szko(ł|l)|skola|skole|koulu|okul|σχολ|школ|学校|學校/i,
};
// Wunschbeginn je Rolle (Minuten) und erlaubtes Beginn-Fenster, wenn der Name nichts sagt.
const TIME_WINDOWS = {
  early: { ideal: 6 * 60, from: 4 * 60, to: 10 * 60, maxMinutes: 10 * 60 },
  late: { ideal: 14 * 60, from: 11 * 60, to: 20 * 60, maxMinutes: 10 * 60 },
  night: { ideal: 22 * 60, from: 19 * 60, to: 24 * 60, maxMinutes: 14 * 60 },
  office: { ideal: 8 * 60, from: 6 * 60, to: 11 * 60, minMinutes: 7 * 60, maxMinutes: 10 * 60 },
  school: { ideal: 8 * 60, from: 7 * 60, to: 10 * 60, minMinutes: 3 * 60, maxMinutes: 7 * 60 },
};

/** Welche vorhandene Schichtart steht fuer diese Rolle? null, wenn keine passt. */
export function typeForRole(role: keyof typeof NAME_HINTS, types = state.types) {
  const timed = types.filter((type) => hasClockTimes(type) && !isFullDayShift(type));
  const named = (list: ShiftType[]) => list.find((type: ShiftType) => NAME_HINTS[role].test(`${type.name ?? ''}`));
  // Der Name gewinnt - unter Schichtarten mit Uhrzeit, 24-h-Dienste nie.
  const byName = named(timed);
  if (byName) return byName;
  // Buero und Schule gibt es nur ueber den Namen: in einem Schichthaushalt passt eine Fruehschicht in das Zeitfenster
  // einer Bueroschicht, und "Buerowoche" waere dann fuenf Fruehdienste.
  if (role === 'office' || role === 'school') return null;
  const window_ = TIME_WINDOWS[role];
  const candidates = timed.filter((type) => {
    const start = clockMinutes(type.start_time);
    const minutes = shiftMinutes(type)!;
    // Eine Nacht geht ueber Mitternacht hinaus; jede andere Rolle ist eine Tagesschicht.
    if (isNightShift(type) !== (role === 'night')) return false;
    return start >= window_.from && start < window_.to && minutes <= window_.maxMinutes && minutes >= ('minMinutes' in window_ ? (window_.minMinutes as number) : 0);
  });
  candidates.sort((a, b) => Math.abs(clockMinutes(a.start_time) - window_.ideal) - Math.abs(clockMinutes(b.start_time) - window_.ideal));
  return candidates[0] ?? null;
}

/** Die Vorlage auf die Schichtarten des Haushalts abgebildet - null, wenn eine Rolle nicht abbildbar ist. */
export function resolveTemplate(template: (typeof ROTATION_TEMPLATES)[number], types = state.types) {
  const mapped = new Map<string, ShiftType>();
  const cells: RotationCells = new Map();
  for (const role of new Set(template.roles.filter(Boolean))) {
    const type = typeForRole(role as keyof typeof NAME_HINTS, types);
    if (!type) return null;
    mapped.set(role!, type);
  }
  template.roles.forEach((role, position) => {
    if (role) cells.set(position, [{ shiftTypeId: Number(mapped.get(role)!.id), fieldValues: {} }]);
  });
  return { id: template.id, cycleLength: template.cycleLength, weekBound: template.weekBound, cells, types: [...mapped.values()] };
}

/** Alle abbildbaren Vorlagen; was sich nicht abbilden laesst, fehlt. */
export function availableTemplates(types = state.types) {
  return ROTATION_TEMPLATES.map((template) => resolveTemplate(template, types)).filter((template) => template !== null);
}

/** Wer als Person waehlbar ist - dieselbe Regel wie userOptions() (shared.ts), als Liste. */
export function ownerChoices() {
  const eligible = new Set(members.map((person) => Number(person.id)));
  for (const row of [...state.patterns, ...state.overrides, ...state.extras]) eligible.add(Number(row.user_id));
  return state.users.filter((user) => eligible.has(Number(user.id)) && (canManageOthers || Number(user.id) === Number(currentUserId)));
}

export const testApi = { rotationOn, rotationTypeIdsOn, patternDaysExceedingCycleLength, cycleDayNextDate, cycleDayHeaderLabel, windowsOverlap, findOverlappingActivePattern, resolveWinningPatternId };
