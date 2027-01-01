/** Resolve schedule patterns without materialising calendar events. */
import { daysBetweenDateKeys, shiftDateKey } from '../utils/timezone.js';
import { activeAccountSql } from './account-state.js';
import { memberOrderSql } from './household-members.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { planEntries } from './schedule-plans.ts';
import { entryTimesOf } from './schedule-entry-times.ts';
import { cyclePosition } from './schedule-cycle.ts';

export { cyclePosition };


export function dateKeysInRange(from, to) {
  const count = daysBetweenDateKeys(from, to);
  if (count === null || count < 0) return [];
  return Array.from({ length: count + 1 }, (_, index) => shiftDateKey(from, index));
}

/**
 * Resolve one user's patterns and overrides in an inclusive date window.
 * `patterns` must be ordered by descending valid_from, so the first matching
 * pattern is the documented winner when a user accidentally overlaps them.
 *
 * `patternDays` maps "patternId:position" to an ARRAY of schedule_pattern_days
 * rows, not a single row - a cycle day may carry several classes at different
 * times (a timetable), each its own shift_type_id. An empty/missing array
 * still resolves to exactly one explicit free-day entry (never zero entries),
 * matching what an unset position has always meant.
 */
export function resolveEntries({ from, to, userId, patterns, patternDays, overrides }) {
  const overrideByDate = new Map(overrides.map((row) => [row.date_key, row]));
  const entries = [];
  const warnings = [];
  for (const date_key of dateKeysInRange(from, to)) {
    const override = overrideByDate.get(date_key);
    if (override) {
      entries.push({ user_id: userId, date_key, source: 'override', override_id: override.id, pattern_day_id: null,
        shift_type_id: override.shift_type_id, note: override.note ?? null, is_free: override.shift_type_id == null });
      continue;
    }
    const matches = patterns.filter((pattern) =>
      (!pattern.valid_from || pattern.valid_from <= date_key) && (!pattern.valid_until || pattern.valid_until >= date_key));
    if (!matches.length) continue;
    if (matches.length > 1) warnings.push({ user_id: userId, date_key, pattern_ids: matches.map((p) => p.id) });
    const pattern = matches[0];
    const position = cyclePosition(pattern.anchor_date, pattern.cycle_length, date_key);
    const days = patternDays.get(`${pattern.id}:${position}`) ?? [];
    if (!days.length) {
      entries.push({ user_id: userId, date_key, source: 'pattern', pattern_id: pattern.id, position, pattern_day_id: null,
        shift_type_id: null, note: null, is_free: true });
      continue;
    }
    for (const day of days) {
      entries.push({ user_id: userId, date_key, source: 'pattern', pattern_id: pattern.id, position, pattern_day_id: day.id,
        shift_type_id: day.shift_type_id, note: null, is_free: day.shift_type_id == null });
    }
  }
  return { entries, warnings };
}


export const typeColumns = 'id, name, short_code, start_time, end_time, color, icon, created_by, created_at, updated_at';

/**
 * Liefert je Schichttyp-Id die an ihm haengenden Felder (Migration 189), sortiert nach ihrer
 * gespeicherten Anzeige-Reihenfolge. Eine Map statt einer flachen Liste, weil der Aufrufer sie
 * je Schichttyp-Zeile braucht.
 * @param {ReturnType<typeof import('../db.js').get>} db  die Verbindung des Aufrufers
 */
export function fieldsForShiftTypes(db, typeIds) {
  const map = new Map();
  if (!typeIds.length) return map;
  const typeIdList = sqlInList(typeIds);
  const rows = db.prepare(`
    SELECT stf.shift_type_id, cf.id, cf.name, stf.position, stf.show_in_overlay
    FROM schedule_shift_type_fields stf
    JOIN schedule_custom_fields cf ON cf.id = stf.custom_field_id
    WHERE stf.shift_type_id IN (${typeIdList.sql})
    ORDER BY stf.shift_type_id, stf.position
  `).all(typeIdList.param);
  for (const row of rows) {
    if (!map.has(row.shift_type_id)) map.set(row.shift_type_id, []);
    map.get(row.shift_type_id).push({ id: row.id, name: row.name, position: row.position, show_in_overlay: Boolean(row.show_in_overlay) });
  }
  return map;
}

/** The table of each kind of entry that carries custom field values. @type {Record<string, string>} */
const VALUE_TABLES = { pattern_day: 'schedule_pattern_days', override: 'schedule_overrides', extra_shift: 'schedule_extra_shifts' };

/** Whether the field of value row `v` is attached to the shift type of entry row `e`. */
const ATTACHED = 'EXISTS (SELECT 1 FROM schedule_shift_type_fields f WHERE f.shift_type_id = e.shift_type_id AND f.custom_field_id = v.custom_field_id)';

/**
 * Batch-Nachschlag ueber mehrere Vorkommen derselben Art, ohne N+1.
 *
 * A value whose field is not (or no longer) attached to the entry's shift type stays stored, so that attaching the
 * field again brings it back, but it is not part of the entry: nothing shows it and no write would accept it.
 * `detached` reads exactly those, for the undo of a removed entry.
 * @param {ReturnType<typeof import('../db.js').get>} db  die Verbindung des Aufrufers
 */
export function fieldValuesFor(db, entryType, entryIds, { detached = false } = {}) {
  const map = new Map();
  if (!entryIds.length) return map;
  // Die Liste geht als ein JSON-Parameter ein, ein Variablenlimit gibt es nicht.
  const entryIdList = sqlInList(entryIds);
  const rows = db.prepare(`SELECT v.entry_id, v.custom_field_id, v.value FROM schedule_custom_field_values v JOIN ${VALUE_TABLES[entryType]} e ON e.id = v.entry_id
    WHERE v.entry_type = ? AND v.entry_id IN (${entryIdList.sql}) AND ${detached ? 'NOT ' : ''}${ATTACHED}`).all(entryType, entryIdList.param);
  for (const row of rows) {
    if (!map.has(row.entry_id)) map.set(row.entry_id, {});
    map.get(row.entry_id)[row.custom_field_id] = row.value;
  }
  return map;
}

/**
 * Removes the values the entry shows with its current shift type; detached ones stay. For a write that keeps the
 * shift type (replaceFieldValues()).
 */
export function dropShownValues(db, entryType, entryId) {
  db.prepare(`DELETE FROM schedule_custom_field_values AS v WHERE v.entry_type = ? AND v.entry_id = ?
    AND EXISTS (SELECT 1 FROM ${VALUE_TABLES[entryType]} e WHERE e.id = v.entry_id AND ${ATTACHED})`).run(entryType, entryId);
}

/**
 * Removes every value of the entry, detached ones too: for a change of shift type. A value left behind would show on
 * the new type, or come back after a later change, although nobody entered it there.
 * @param {any} db @param {string} entryType @param {number|bigint} entryId
 */
export function dropAllValues(db, entryType, entryId) {
  db.prepare('DELETE FROM schedule_custom_field_values WHERE entry_type = ? AND entry_id = ?').run(entryType, entryId);
}

/**
 * EINE Aufloesung fuer alle Abnehmer (GET /entries, ICS-Feed, Reminder-Sync)
 * statt je einer Fassung, die bei der naechsten Aenderung auseinanderlaeuft.
 * Lebt hier im Service statt in routes/schedule.js, damit der Reminder-Sync
 * sie importieren kann, waehrend der Router den Sync importiert - sonst
 * entstuende genau der Rueckimport-Zyklus, den routes/schedule-extras.js'
 * Kopfkommentar seit jeher vermeidet. Die Verbindung kommt vom Aufrufer.
 * @param {ReturnType<typeof import('../db.js').get>} db  die Verbindung des Aufrufers
 */
export function scheduleData(db, from, to, userId, { hiddenDays = false } = {}) {
  const condition = userId ? 'AND user_id = ?' : '';
  const patterns = db.prepare(`SELECT * FROM schedule_patterns WHERE is_active = 1
    AND (valid_from IS NULL OR valid_from <= ?) AND (valid_until IS NULL OR valid_until >= ?) ${condition}
    ORDER BY user_id, valid_from DESC, id DESC`).all(...(userId ? [to, from, userId] : [to, from]));
  // Ein Zyklustag kann mehrere Zeilen tragen (Stundenplan, mehrere Klassen am
  // selben Tag) - deshalb ein Array je Schluessel, nicht die letzte Zeile
  // gewinnt wie frueher.
  const patternDays = new Map();
  if (patterns.length) {
    const ids = patterns.map((p) => p.id);
    const idList = sqlInList(ids);
    for (const row of db.prepare(`SELECT * FROM schedule_pattern_days WHERE pattern_id IN (${idList.sql})`).all(idList.param)) {
      const key = `${row.pattern_id}:${row.position}`;
      if (patternDays.has(key)) patternDays.get(key).push(row);
      else patternDays.set(key, [row]);
    }
  }
  // Der Plan aller zeigt keine Ehemaligen (#1381); ihre Eintraege bleiben gespeichert.
  const users = userId ? [userId] : db.prepare(`SELECT id FROM users WHERE ${activeAccountSql('users')} ORDER BY ${memberOrderSql('users')}`).all().map((row) => row.id);
  const entries = []; const warnings = [];
  const resolvedByMember = [];
  for (const memberId of users) {
    const overrides = db.prepare('SELECT * FROM schedule_overrides WHERE user_id = ? AND date_key BETWEEN ? AND ?').all(memberId, from, to);
    const resolved = resolveEntries({ from, to, userId: memberId, patterns: patterns.filter((p) => p.user_id === memberId), patternDays, overrides });
    warnings.push(...resolved.warnings);
    resolvedByMember.push({ memberId, resolved: resolved.entries });
  }
  // What a day already holds, for the plans: an override replaces the whole day
  // unless it keeps the lessons; a shift keeps a fill-in plan away.
  const overrideTimes = entryTimesOf(db, 'override_id', resolvedByMember.flatMap(({ resolved }) => resolved.filter((e) => e.source === 'override').map((e) => e.override_id)));
  const held = new Map();
  for (const { memberId, resolved } of resolvedByMember) {
    for (const entry of resolved) {
      if (entry.source === 'override' && !overrideTimes.get(entry.override_id)?.keep_lessons) held.set(`${memberId}:${entry.date_key}`, 'override');
      else if (!entry.is_free) held.set(`${memberId}:${entry.date_key}`, 'shift');
    }
  }
  // Where an override alone keeps a plan's entry away (the plans page asks).
  let hidden;
  if (hiddenDays) {
    const shifts = new Set(users.flatMap((/** @type {number} */ memberId) => resolveEntries({ from, to, userId: memberId, patterns: patterns.filter((/** @type {any} */ p) => p.user_id === memberId), patternDays, overrides: [] })
      .entries.filter((/** @type {any} */ entry) => !entry.is_free).map((/** @type {any} */ entry) => `${memberId}:${entry.date_key}`)));
    hidden = { below: (/** @type {number} */ memberId, /** @type {string} */ dateKey) => shifts.has(`${memberId}:${dateKey}`), days: [] };
  }
  /** @type {Map<number, any[]>} */
  const lessons = planEntries(db, from, to, users, dateKeysInRange(from, to), (memberId, dateKey) => held.get(`${memberId}:${dateKey}`) ?? null, hidden);
  for (const { memberId, resolved } of resolvedByMember) {
    const own = lessons.get(memberId) ?? [];
    // A rotation's free marker must not stand beside lessons: the day is not free.
    const lessonDays = new Set(own.map((/** @type {any} */ entry) => entry.date_key));
    const kept = resolved.filter((/** @type {any} */ entry) => !(entry.source === 'pattern' && entry.is_free && lessonDays.has(entry.date_key)));
    // By date, a day's shifts before its lessons (the sort is stable).
    // One by one: thousands of entries as arguments of one call overflow the stack.
    for (const entry of own.length ? [...kept, ...own].sort((/** @type {any} */ a, /** @type {any} */ b) => a.date_key.localeCompare(b.date_key)) : kept) entries.push(entry);
    // Additiv zum Ergebnis von resolveEntries(), nie ein Ersatz dafuer: ein
    // Extra (Bereitschaft neben einer regulaeren Schicht) zaehlt unabhaengig
    // davon, ob der Tag ueberhaupt eine primaere Schicht hat. Deshalb kein
    // Umweg ueber resolveEntries()'s Tag-fuer-Tag-Schleife - eine
    // schedule_extra_shifts-Zeile ist schon eine fertige Tatsache fuer genau
    // dieses Datum, es gibt nichts an ihr aufzuloesen.
    const extras = db.prepare('SELECT * FROM schedule_extra_shifts WHERE user_id = ? AND date_key BETWEEN ? AND ?').all(memberId, from, to);
    for (const row of extras) {
      entries.push({ user_id: memberId, date_key: row.date_key, source: 'extra', extra_id: row.id,
        shift_type_id: row.shift_type_id, note: row.note ?? null, reminder_offset_minutes: row.reminder_offset_minutes, is_free: false });
    }
  }
  const typeIds = [...new Set(entries.map((entry) => entry.shift_type_id).filter(Boolean))];
  const types = new Map();
  if (typeIds.length) {
    const typeIdList = sqlInList(typeIds);
    for (const row of db.prepare(`SELECT ${typeColumns} FROM schedule_shift_types WHERE id IN (${typeIdList.sql})`).all(typeIdList.param)) types.set(row.id, row);
  }
  // Ein zweiter, unabhaengiger Aufruf gegenueber GET /shift-types - diese
  // Funktion baut ihre eigene types-Map fuer nur die Typen, die im Zeitraum
  // TATSAECHLICH aufgeloest wurden, nicht fuer alle Typen des Haushalts.
  const typeFields = fieldsForShiftTypes(db, typeIds);
  // Werte je Herkunftsart getrennt nachgeschlagen (ein Aufruf je Art statt
  // N+1 je Eintrag) - welche Id-Spalte zaehlt, haengt von entry.source ab.
  const patternDayValues = fieldValuesFor(db, 'pattern_day', entries.filter((e) => e.source === 'pattern' && e.pattern_day_id != null).map((e) => e.pattern_day_id));
  const overrideValues = fieldValuesFor(db, 'override', entries.filter((e) => e.source === 'override').map((e) => e.override_id));
  const extraValues = fieldValuesFor(db, 'extra_shift', entries.filter((e) => e.source === 'extra').map((e) => e.extra_id));
  const extraTimes = entryTimesOf(db, 'extra_id', entries.filter((e) => e.source === 'extra').map((e) => e.extra_id));
  const fieldValuesForEntry = (entry) => {
    if (entry.source === 'pattern') return patternDayValues.get(entry.pattern_day_id) ?? {};
    if (entry.source === 'override') return overrideValues.get(entry.override_id) ?? {};
    return extraValues.get(entry.extra_id) ?? {};
  };
  return {
    entries: entries.map((entry) => {
      // A lesson arrives complete from the plan.
      if (entry.source === 'plan') return entry;
      const stored = entry.shift_type_id ? types.get(entry.shift_type_id) : null;
      const row = entry.source === 'override' ? overrideTimes.get(entry.override_id)
        : entry.source === 'extra' ? extraTimes.get(entry.extra_id) : null;
      const own = row?.start_time ? row : null;
      const type = stored && own ? { ...stored, start_time: own.start_time, end_time: own.end_time } : stored;
      return {
        ...entry,
        // A type without clock times is an absence: never working time, a shift or a night.
        ...(stored && own ? { own_times: true, absence: !(stored.start_time && stored.end_time), type_times: { start_time: stored.start_time, end_time: stored.end_time } } : {}),
        shift_type: type ? { ...type, fields: typeFields.get(type.id) ?? [] } : null,
        crosses_midnight: Boolean(type?.start_time && type?.end_time && type.end_time <= type.start_time),
        field_values: fieldValuesForEntry(entry),
      };
    }),
    warnings,
    ...(hiddenDays ? { hidden_days: hidden?.days ?? [] } : {}),
  };
}
