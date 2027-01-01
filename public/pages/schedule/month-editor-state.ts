// Der Zustand des Monats-Editors, ohne DOM: was gespeichert ist (Grundlage), was
// ungespeichert dazukam (je Person Tag -> Wert), die Strich-Chronik fuer
// "Rueckgaengig" und der Aufbau der Speicheranfragen. month-editor.ts zeichnet
// nur, was hier steht - alles, was falsch sein koennte, laesst sich hier testen.
//
// Ein Wert ist 'type:<id>' (Schichtart), FREE (freier Tag, Override ohne
// Schichtart) oder CLEAR (Override loeschen, zurueck zum Rhythmus).
import type { EditorBase, EditorState, EditorStrokeStep } from './types.ts';
import type { ScheduleEntry, ShiftType } from './types.ts';
import { addLocalDays, monthPeriodKeys, shiftMonth, startOfLocalWeekKey } from '/shared/date.ts';

export const FREE = 'free';
export const CLEAR = 'clear';
/** Obergrenze der Tage je Anfrage, wie PUT /schedule/overrides/bulk sie setzt. */
export const MAX_BULK_DAYS = 366;

export const typeValue = (id: number) => `type:${id}`;
export const typeIdOf = (value: any) => (typeof value === 'string' && value.startsWith('type:') ? Number(value.slice(5)) : null);

export const monthOf = (dateKey: string) => dateKey.slice(0, 7);
export const monthStart = (month: string) => `${month}-01`;

export const monthEnd = (month: string) => monthPeriodKeys(month).to;

export { shiftMonth };

/** Alle Tage des Rasters: volle Wochen um den Monat, ab `weekStartsOn` (getDay-Index). */
export function gridDays(month: string, weekStartsOn = 1) {
  const first = startOfLocalWeekKey(monthStart(month), weekStartsOn);
  const lastWeek = startOfLocalWeekKey(monthEnd(month), weekStartsOn);
  const days: string[] = [];
  for (let day = first; day <= addLocalDays(lastWeek, 6); day = addLocalDays(day, 1)) days.push(day);
  return days;
}

function daysOfMonth(month: string) {
  const days: string[] = [];
  for (let day = monthStart(month); day <= monthEnd(month); day = addLocalDays(day, 1)) days.push(day);
  return days;
}

/** Der Tag nach `dateKey`, solange er im Monat liegt - sonst null. */
export function nextDayInMonth(dateKey: string, month: string) {
  const next = addLocalDays(dateKey, 1);
  return monthOf(next) === month ? next : null;
}

const blankBase = (): EditorBase => ({ value: null, source: null, rows: 0, rowValues: [], extras: 0, extraValues: [], hasNote: false, hasFields: false });

const valueOfEntry = (entry: ScheduleEntry) => (entry.shift_type_id == null ? FREE : typeValue(entry.shift_type_id));

/**
 * Was gespeichert ist: je Tag { value, source: 'override'|'pattern'|null, rows,
 * rowValues, extras, extraValues, hasNote, hasFields }. Ein Stundenplan-Tag kann
 * mehrere Zeilen tragen: die erste steht fuer den Tag (`value`), alle stehen in
 * `rowValues` und zaehlen mit. Zusatzschichten stehen daneben (ein Override
 * ersetzt sie nicht). Notiz und Feldwerte des Overrides merkt sich der Tag, weil
 * Umschreiben und Leeren sie kosten koennen (siehe detailLoss()).
 */
export function buildBaseline(entries: ScheduleEntry[], days: string[], detached: ReadonlySet<string> = new Set()) {
  const map = new Map(days.map((day) => [day, blankBase()]));
  for (const entry of entries ?? []) {
    const cell = map.get(entry.date_key);
    // A lesson of a plan is no value of the day: the editor writes overrides only.
    if (!cell) continue;
    // Kept apart: the lessons are not written here, but a shift on this day can replace them.
    if (entry.source === 'plan') { if (!entry.cancelled) cell.lessons = (cell.lessons ?? 0) + 1; continue; }
    if (entry.source === 'extra') { cell.extras += 1; cell.extraValues.push(valueOfEntry(entry)); continue; }
    cell.rows += 1;
    cell.rowValues.push(valueOfEntry(entry));
    if (cell.source) continue;
    cell.source = entry.source;
    cell.value = valueOfEntry(entry);
    if (entry.source === 'override') {
      cell.hasNote = Boolean(entry.note);
      cell.hasFields = Object.keys(entry.field_values ?? {}).length > 0 || detached.has(entry.date_key);
    }
  }
  return map;
}

/** `rotationOf(userId, dateKey)` nennt die Schichtarten, die die Rotation an dem Tag vorsieht: ein geleerter Tag zaehlt sie. */
export function createEditorState({ rotationOf = () => [] }: { rotationOf?: EditorState['rotationOf'] } = {}): EditorState {
  return { baseline: new Map(), pending: new Map(), history: [], stroke: null, rotationOf };
}

export function setBaseline(st: EditorState, userId: number, days: Map<string, EditorBase>) {
  const known = st.baseline.get(Number(userId)) ?? new Map();
  for (const [day, base] of days) known.set(day, base);
  st.baseline.set(Number(userId), known);
}

export const baseOf = (st: EditorState, userId: number, dateKey: string) => st.baseline.get(Number(userId))?.get(dateKey) ?? blankBase();

function pendingMap(st: EditorState, userId: number) {
  const key = Number(userId);
  if (!st.pending.has(key)) st.pending.set(key, new Map());
  return st.pending.get(key)!;
}

/** Was die Zelle zeigt: der gespeicherte Wert, mit einer ungespeicherten Aenderung darueber. */
export function viewOf(st: EditorState, userId: number, dateKey: string) {
  const base = baseOf(st, userId, dateKey);
  const value = st.pending.get(Number(userId))?.get(dateKey);
  const common = { extras: base.extras, extraValues: base.extraValues, hasNote: base.hasNote, hasFields: base.hasFields, lessons: base.lessons ?? 0 };
  if (value === undefined) return { ...common, rotationValues: undefined as string[] | undefined, value: base.value, source: base.source, rowValues: base.rowValues, pending: false };
  if (value === CLEAR) return { ...common, value: null, source: 'cleared', rowValues: [], rotationValues: (st.rotationOf?.(userId, dateKey) ?? []).map(typeValue), pending: true };
  return { ...common, rotationValues: undefined as string[] | undefined, value, source: 'override', rowValues: [value], pending: true };
}

export function beginStroke(st: EditorState) { st.stroke = []; }

/** Schliesst den Strich ab; nur ein Strich, der etwas aenderte, wird rueckgaengig machbar. */
export function endStroke(st: EditorState) {
  const changed = Boolean(st.stroke?.length);
  if (changed) st.history.push(st.stroke!);
  st.stroke = null;
  return changed;
}

/**
 * Setzt einen Wert fuer einen Tag. Kein Eintrag entsteht, wenn der Wert schon
 * dem entspricht, was gespeichert oder im Rhythmus geplant ist, und CLEAR ohne
 * gespeicherten Override nichts zu leeren hat. Liefert, ob sich etwas aenderte.
 */
export function applyValue(st: EditorState, userId: number, dateKey: string, value: any) {
  const base = baseOf(st, userId, dateKey);
  const map = pendingMap(st, userId);
  const before = map.get(dateKey);
  let next = value;
  if (value === CLEAR) { if (base.source !== 'override') next = undefined; }
  // Ein Stundenplan-Tag mit zwei Zeilen ist NICHT gleich seiner ersten Zeile: nur ein einzelner Eintrag gilt als "schon so".
  else if (base.value === value && base.rows <= 1) next = undefined;
  if (next === before) return false;
  if (st.stroke) st.stroke.push([Number(userId), dateKey, before]);
  if (next === undefined) map.delete(dateKey); else map.set(dateKey, next);
  return true;
}

/** Nimmt den letzten Strich zurueck. Liefert die beruehrten { userId, dateKey } oder null. */
export function undoStroke(st: EditorState) {
  const stroke = st.history.pop();
  if (!stroke) return null;
  const touched: { userId: number; dateKey: string }[] = [];
  for (const [userId, dateKey, before] of [...stroke].reverse()) {
    const map = pendingMap(st, userId);
    if (before === undefined) map.delete(dateKey); else map.set(dateKey, before);
    touched.push({ userId, dateKey });
  }
  return touched;
}

export function pendingCount(st: EditorState) {
  let count = 0;
  for (const map of st.pending.values()) count += map.size;
  return count;
}

/** [{ userId, count }] fuer jede Person mit ungespeicherten Tagen. */
export function pendingByUser(st: EditorState) {
  return [...st.pending].filter(([, map]) => map.size).map(([userId, map]) => ({ userId, count: map.size }));
}

/** Eine stabile Zeichenkette des Ungespeicherten - das Feld, an dem der Dirty-Wachter des Modals haengt. */
export function pendingSignature(st: EditorState) {
  // Leer ist die leere Zeichenkette: so steht das versteckte Feld schon im Markup, BEVOR das Modal seine Dirty-Basis nimmt.
  if (!pendingCount(st)) return '';
  return JSON.stringify([...st.pending].filter(([, map]) => map.size).map(([userId, map]) => [userId, [...map]]));
}

/** Je Wert die Zahl der Eintraege im Monat (so, wie die Zellen sie jetzt zeigen). */
export function valueCounts(st: EditorState, userId: number, month: string) {
  const counts = new Map();
  for (const day of daysOfMonth(month)) {
    // Wie die Summen: jede Zeile eines Stundenplan-Tages und jede Zusatzschicht zaehlt.
    const view = viewOf(st, userId, day);
    // Ein auf "Zurueck zum Plan" gesetzter Tag zaehlt die Schichten seiner Rotation.
    const values = view.pending ? (view.value ? [view.value] : (view.rotationValues ?? [])) : view.rowValues;
    for (const value of [...values, ...view.extraValues]) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/**
 * Alle Eintraege des Monats fuer tally() (shared.ts), wie Statistik sie zaehlt:
 * jede Zeile eines Stundenplan-Tages und jede Zusatzschicht, freie Tage mit
 * shift_type null. Ein ungespeicherter Tag zaehlt als der eine Eintrag, den er
 * ersetzen wird (Zusatzschichten bleiben).
 */
export function monthEntries(st: EditorState, userId: number, month: string, typeById: Map<number | null, ShiftType>) {
  const entries: { date_key: string; shift_type: ShiftType | null }[] = [];
  const typeOf = (value: any) => (value === FREE ? null : (typeById.get(typeIdOf(value)) ?? null));
  for (const day of daysOfMonth(month)) {
    const view = viewOf(st, userId, day);
    const values = view.pending ? (view.value ? [view.value] : (view.rotationValues ?? [])) : view.rowValues;
    for (const value of [...values, ...view.extraValues]) entries.push({ date_key: day, shift_type: typeOf(value) });
  }
  return entries;
}

/**
 * Tage, an denen Speichern etwas kostet, was die Zelle nicht zeigt: Leeren loescht
 * einen Override samt Notiz und Feldwerten, eine andere Schichtart verwirft seine
 * Feldwerte (die Notiz bleibt). Liefert [{ userId, dateKey }].
 */
export function detailLoss(st: EditorState) {
  const lost: { userId: number; dateKey: string }[] = [];
  for (const [userId, map] of st.pending) {
    for (const [dateKey, value] of map) {
      const base = baseOf(st, userId, dateKey);
      if (base.source !== 'override') continue;
      const loses = value === CLEAR ? base.hasNote || base.hasFields : base.hasFields && value !== base.value;
      if (loses) lost.push({ userId, dateKey });
    }
  }
  return lost;
}

/** The unsaved days that get a shift (or "free") although lessons stand on them: [{ userId, dateKey }]. */
export function lessonDays(st: EditorState) {
  const hit: { userId: number; dateKey: string }[] = [];
  for (const [userId, map] of st.pending) {
    for (const [dateKey, value] of map) if (value !== CLEAR && baseOf(st, userId, dateKey).lessons) hit.push({ userId, dateKey });
  }
  return hit;
}

/**
 * Die Anfragen von PUT /schedule/overrides/bulk: EINE je Person (mehr nur, wenn
 * eine Person mehr als MAX_BULK_DAYS Tage hat). `days` setzt (FREE -> null),
 * `clear` loescht - ein freier Tag ist ein Override, "Leeren" nicht.
 */
export function buildPayloads(st: EditorState, keepLessons = false) {
  const payloads: { user_id: number; days: { date_key: string; shift_type_id: number | null; keep_lessons?: boolean }[]; clear: string[] }[] = [];
  for (const [userId, map] of st.pending) {
    const entries = [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    for (let index = 0; index < entries.length; index += MAX_BULK_DAYS) {
      const days: { date_key: string; shift_type_id: number | null; keep_lessons?: boolean }[] = [];
      const clear: string[] = [];
      for (const [dateKey, value] of entries.slice(index, index + MAX_BULK_DAYS)) {
        if (value === CLEAR) clear.push(dateKey);
        // Said either way for a day with lessons: left out, the server would keep what an earlier entry said.
        else days.push({ date_key: dateKey, shift_type_id: value === FREE ? null : typeIdOf(value), ...(baseOf(st, userId, dateKey).lessons ? { keep_lessons: keepLessons } : {}) });
      }
      payloads.push({ user_id: userId, days, clear });
    }
  }
  return payloads;
}

/**
 * Speichert alles Ungespeicherte, Person fuer Person. Was eine Person
 * geschrieben bekam, verlaesst den Ungespeichert-Stand sofort - schlaegt eine
 * spaetere Anfrage fehl, bleibt nur ihr Rest stehen und ein erneutes Speichern
 * schickt nichts doppelt. Der Fehler traegt `savedUserIds` und `savedCount`.
 * @returns {Promise<number>} die Zahl der geschriebenen und geleerten Tage
 */
export async function savePending(st: EditorState, write: (path: string, body: unknown) => Promise<any>, keepLessons = false) {
  let total = 0;
  const savedUserIds: number[] = [];
  for (const payload of buildPayloads(st, keepLessons)) {
    try {
      const response = await write('/schedule/overrides/bulk', payload);
      total += (response?.data?.written ?? payload.days.length) + (response?.data?.cleared ?? payload.clear.length);
    } catch (error) {
      Object.assign(error as object, { savedUserIds, savedCount: total });
      throw error;
    }
    const map = st.pending.get(payload.user_id);
    for (const day of payload.days) map?.delete(day.date_key);
    for (const day of payload.clear) map?.delete(day);
    if (!savedUserIds.includes(payload.user_id)) savedUserIds.push(payload.user_id);
    // Geschriebene Striche sind nicht mehr rueckgaengig zu machen: Undo wuerde sie gegen den neuen Grundstand als Aenderung zurueckholen.
    st.history = st.history.map((stroke: EditorStrokeStep[]) => stroke.filter(([id]) => id !== payload.user_id)).filter((stroke: EditorStrokeStep[]) => stroke.length);
  }
  st.history = [];
  return total;
}

/** Die Taste -> Wert: 1-9 die N-te Schichtart, 0 frei, Rueck/Entf leeren. */
export function valueForKey(key: string, types: ShiftType[]) {
  if (/^[1-9]$/.test(key)) {
    const type = types[Number(key) - 1];
    return type ? typeValue(type.id) : null;
  }
  if (key === '0') return FREE;
  if (key === 'Backspace' || key === 'Delete') return CLEAR;
  return null;
}
