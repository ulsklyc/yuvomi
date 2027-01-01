/** Resolve schedule patterns without materialising calendar events. */
import { daysBetweenDateKeys, shiftDateKey } from '../utils/timezone.js';
import { activeAccountSql } from './account-state.js';
import { memberOrderSql } from './household-members.js';
import { sqlInList } from '../utils/sql-in-list.ts';

export function cyclePosition(anchorDate, cycleLength, dateKey) {
  const days = daysBetweenDateKeys(anchorDate, dateKey);
  const length = Number(cycleLength);
  if (days === null || !Number.isInteger(length) || length < 1) return null;
  return ((days % length) + length) % length;
}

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
  const overrideByDate = new Map(overrides.map((/** @type {any} */ row) => [row.date_key, row]));
  const entries = [];
  const warnings = [];
  for (const date_key of dateKeysInRange(from, to)) {
    const override = /** @type {any} */ (overrideByDate.get(date_key));
    if (override) {
      const overrideEntries = entriesOfOverride(override, override.entries);
      if (!overrideEntries.length) {
        entries.push({ user_id: userId, date_key, source: 'override', override_id: override.id, override_entry_id: null, pattern_day_id: null,
          shift_type_id: null, note: override.note ?? null, is_free: true });
      } else {
        for (const item of overrideEntries) {
          entries.push({ user_id: userId, date_key, source: 'override', override_id: override.id, override_entry_id: item.id ?? null, pattern_day_id: null,
            shift_type_id: item.shift_type_id, start_time: item.start_time ?? null, end_time: item.end_time ?? null,
            note: override.note ?? null, is_free: item.shift_type_id == null });
        }
      }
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

/**
 * Batch-Nachschlag ueber mehrere Vorkommen derselben Art, ohne N+1.
 * @param {ReturnType<typeof import('../db.js').get>} db  die Verbindung des Aufrufers
 */
export function fieldValuesFor(db, entryType, entryIds) {
  const map = new Map();
  if (!entryIds.length) return map;
  // Die Liste geht als ein JSON-Parameter ein, ein Variablenlimit gibt es nicht.
  const entryIdList = sqlInList(entryIds);
  const rows = db.prepare(`SELECT entry_id, custom_field_id, value FROM schedule_custom_field_values WHERE entry_type = ? AND entry_id IN (${entryIdList.sql})`).all(entryType, entryIdList.param);
  for (const row of rows) {
    if (!map.has(row.entry_id)) map.set(row.entry_id, {});
    map.get(row.entry_id)[row.custom_field_id] = row.value;
  }
  return map;
}

/**
 * The shifts of one override row. The header's shift_type_id mirrors the first
 * entry, so a row that has one but no entry rows still reads as that one shift.
 * @param {any} override row of schedule_overrides
 * @param {any[] | undefined} stored its rows of schedule_override_entries
 */
export function entriesOfOverride(override, stored) {
  if (stored?.length) return stored;
  if (override.shift_type_id == null) return [];
  return [{ id: null, override_id: override.id, position: 0, shift_type_id: override.shift_type_id, start_time: null, end_time: null }];
}

/**
 * Batch lookup of per-override entries ordered by position then id.
 * @param {ReturnType<typeof import('../db.js').get>} db  caller connection
 * @param {number[]} overrideIds
 */
export function overrideEntriesFor(db, overrideIds) {
  const map = new Map();
  if (!overrideIds.length) return map;
  const list = sqlInList(overrideIds);
  const rows = db.prepare(`
    SELECT id, override_id, position, shift_type_id, start_time, end_time
    FROM schedule_override_entries
    WHERE override_id IN (${list.sql})
    ORDER BY override_id, position, id
  `).all(list.param);
  for (const row of rows) {
    if (!map.has(row.override_id)) map.set(row.override_id, []);
    map.get(row.override_id).push(row);
  }
  return map;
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
export function scheduleData(db, from, to, userId) {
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
  for (const memberId of users) {
    const rawOverrides = db.prepare('SELECT * FROM schedule_overrides WHERE user_id = ? AND date_key BETWEEN ? AND ?').all(memberId, from, to);
    const entriesByOverride = overrideEntriesFor(db, rawOverrides.map((/** @type {any} */ row) => row.id));
    const overrides = rawOverrides.map((/** @type {any} */ row) => ({ ...row, entries: entriesByOverride.get(row.id) ?? [] }));
    const resolved = resolveEntries({ from, to, userId: memberId, patterns: patterns.filter((p) => p.user_id === memberId), patternDays, overrides });
    entries.push(...resolved.entries); warnings.push(...resolved.warnings);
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
  const fieldValuesForEntry = (entry) => {
    if (entry.source === 'pattern') return patternDayValues.get(entry.pattern_day_id) ?? {};
    if (entry.source === 'override') return overrideValues.get(entry.override_id) ?? {};
    return extraValues.get(entry.extra_id) ?? {};
  };
  return {
    entries: entries.map((/** @type {any} */ entry) => {
      const type = entry.shift_type_id ? types.get(entry.shift_type_id) : null;
      const hasCustomTimes = entry.start_time != null && entry.end_time != null;
      const resolvedStart = hasCustomTimes ? entry.start_time : (type?.start_time ?? null);
      const resolvedEnd = hasCustomTimes ? entry.end_time : (type?.end_time ?? null);
      const { start_time: _overrideStart, end_time: _overrideEnd, ...rest } = entry;
      return {
        ...rest,
        shift_type: type ? { ...type, start_time: resolvedStart, end_time: resolvedEnd, fields: typeFields.get(type.id) ?? [] } : null,
        crosses_midnight: Boolean(resolvedStart && resolvedEnd && resolvedEnd <= resolvedStart),
        field_values: fieldValuesForEntry(entry),
      };
    }),
    warnings,
  };
}
