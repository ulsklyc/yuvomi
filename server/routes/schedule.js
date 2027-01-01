/** Schedule API: patterns are computed into entries, never calendar events. */
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { collectErrors, date, id, str } from '../api/formats.ts';
import { isAdminRequest } from '../middleware/require-admin.js';
import { createLogger } from '../logger.js';
import { dateKeysInRange, scheduleData, fieldsForShiftTypes, fieldValuesFor, dropShownValues, dropAllValues, typeColumns } from '../services/schedule.js';
// Re-Export fuer bestehende Importe (routes/schedule-extras.js, Tests): die
// Definitionen liegen seit dem Zyklus-Bruch in services/schedule.js - dieser
// Router importiert den Reminder-Sync, der Sync braucht scheduleData(), und
// beides aus DIESER Datei waere genau der Rueckimport-Zyklus, den
// routes/schedule-extras.js' eigener Kopfkommentar seit jeher vermeidet.
export { scheduleData, fieldValuesFor } from '../services/schedule.js';
import { daysBetweenDateKeys } from '../utils/timezone.js';
import { householdMemberSql, memberOrderSql, memberPositionSql, newNonMembers, nonMemberMessage } from '../services/household-members.js';
import { syncScheduleRemindersForUser } from '../services/schedule-reminders.js';
import {
  MAX_BULK_OVERRIDE_DAYS, MAX_CUSTOM_FIELD_NAME, MAX_CYCLE_LENGTH, MAX_FIELD_VALUE_LENGTH, MAX_SCHEDULE_NOTE, MAX_SHORT_CODE, MIN_CYCLE_LENGTH,
} from '../services/schedule-fields.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { applyEntryTimes, timesError, timesInput, withEntryTimes, TIMES_NEED_SHIFT_MESSAGE } from '../services/schedule-entry-times.ts';

// Seit #2810 prueft validateRequest() jede Anfrage gegen das Schema ihrer
// Operation (server/openapi/paths/schedule.js), bevor ein Handler laeuft. Was
// das Schema auf JEDER Eingabe abweist - Typen, Zeit- und Farbmuster, die
// Grenzen aus services/schedule-fields.js -, prueft der Handler nicht noch
// einmal. Er behaelt, was das Schema nicht sieht: leer nach trim, den
// Kalendertag, Ids von 0 und darunter, den Besitz und die Datenbank.

const router = express.Router();
const log = createLogger('Schedule');
// Startfarbe einer Schichtart ohne eigene Wahl (nur NEUE Datensaetze; keine
// Migration). Vorher '#6C3AED' - die Marke selbst. Wert aus der EINEN
// Startpalette `USER_COLOR_DEFAULT` in public/utils/color.ts (der Server kann
// das Frontend-Modul nicht importieren; test-schedule.js haelt beide gleich).
const SHIFT_COLOR_DEFAULT = '#0891B2';
const actorId = (req) => req.authUserId || req.session?.userId;
// "Von liegt nach Bis" traegt neben dem Satz einen `reason` (#1777): die
// Oberflaeche uebersetzt ueber ihn, nicht ueber den Wortlaut. Der Satz bleibt
// Teil der /api/v1-Antwort und unveraendert. `errors` ist die Fehlerliste oder
// ihr zusammengefuegter Satz - beides kennt `includes`. Eine 403-Absage
// bekommt ihn nicht: dort ist das fehlende Recht die Auskunft.
export const RANGE_REVERSED_MESSAGE = 'from must be before to.';
export const SHIFT_TYPE_GONE_MESSAGE = 'shift_type_id does not exist.';
export const SHIFT_TYPE_REQUIRED_MESSAGE = 'shift_type_id must be a positive number.';
const BULK_TOO_MANY_MESSAGE = `days and clear together may name at most ${MAX_BULK_OVERRIDE_DAYS} dates.`;
const BULK_DUPLICATE_MESSAGE = 'A date may appear only once across days and clear.';
const CUSTOM_FIELD_GONE_MESSAGE = 'custom_field_id does not exist.';
const CYCLE_LENGTH_CONFLICT_MESSAGE = 'cycle_length cannot exclude existing pattern days.';
// Weitere Faelle, die ein Nutzer erreicht (#1909), nach demselben Muster: der
// Satz bleibt Teil der Antwort, die Oberflaeche liest den Grund. Die
// Reihenfolge entscheidet, wenn ein Satz mehrere Fehler traegt - der erste
// Treffer gewinnt, "Von nach Bis" wie bisher vorn.
const CASE_REASONS = [
  { message: RANGE_REVERSED_MESSAGE, answer: { reason: 'range_reversed' } },
  // Die im Dialog GEWAEHLTE Schichtart (oder ein gewaehltes Feld) wurde
  // inzwischen geloescht.
  { message: SHIFT_TYPE_GONE_MESSAGE, answer: { reason: 'schedule_selected_shift_type_not_found' } },
  { message: CUSTOM_FIELD_GONE_MESSAGE, answer: { reason: 'schedule_selected_custom_field_not_found' } },
  { message: SHIFT_TYPE_REQUIRED_MESSAGE, answer: { reason: 'schedule_shift_type_required' } },
  { message: CYCLE_LENGTH_CONFLICT_MESSAGE, answer: { reason: 'schedule_cycle_length_conflict' } },
  { message: BULK_TOO_MANY_MESSAGE, answer: { reason: 'schedule_bulk_too_many_days' } },
  { message: BULK_DUPLICATE_MESSAGE, answer: { reason: 'schedule_bulk_duplicate_day' } },
  { message: TIMES_NEED_SHIFT_MESSAGE, answer: { reason: 'schedule_times_need_shift' } },
];
export const rangeReason = (errors) => (
  errors.includes('Forbidden.') ? {} : (CASE_REASONS.find(({ message }) => errors.includes(message))?.answer ?? {})
);
// `extra` traegt den Grund einer 404/409 (was es nicht mehr gibt, was noch
// benutzt wird) - als Literal an der Stelle, die ihn kennt.
const fail = (res, code, error, extra = {}) => res.status(code).json({
  error, code, ...(code === 400 ? rangeReason(String(error)) : {}), ...extra,
});
const userExists = (value) => !!db.get().prepare('SELECT 1 FROM users WHERE id = ?').get(value);
/**
 * Ein NEUER Dienstplan-Besitzer muss Haushaltsmitglied sein (#1207). Wer schon
 * einen Plan hat - Muster, Abweichung oder Zusatzschicht -, bleibt gueltig:
 * ein bestehender Plan von Hauspersonal darf beim Bearbeiten nicht scheitern.
 * Auch von routes/schedule-extras.js benutzt.
 *
 * @param {ReturnType<typeof import('../db.js').get>} database
 */
export function rejectedScheduleOwner(database, userId) {
  const owns = database.prepare(`
    SELECT 1 FROM schedule_patterns WHERE user_id = @id
    UNION SELECT 1 FROM schedule_overrides WHERE user_id = @id
    UNION SELECT 1 FROM schedule_extra_shifts WHERE user_id = @id
    UNION SELECT 1 FROM schedule_plans WHERE user_id = @id
    UNION SELECT 1 FROM schedule_subjects WHERE user_id = @id
  `).get({ id: userId });
  return newNonMembers(database, [userId], { stored: owns ? [userId] : [] }).length > 0;
}
const typeExists = (value) => !!db.get().prepare('SELECT 1 FROM schedule_shift_types WHERE id = ?').get(value);
const customFieldExists = (value) => !!db.get().prepare('SELECT 1 FROM schedule_custom_fields WHERE id = ?').get(value);
const mineOrAdmin = (req, userId) => isAdminRequest(req) || actorId(req) === userId;

/**
 * Das Recht an einem Sammel-Schreibweg haengt am mitgeschickten `user_id`
 * (fehlt er, gilt der Akteur), nicht an einer geladenen Zeile: es steht
 * deshalb als Middleware VOR validateRequest() (#2810). Ein Mitglied, das
 * fuer jemand anderen schreibt, bekommt 403 wie bisher - auch mit einem sonst
 * kaputten Rumpf -, nie ein 400, das Felder nennt. Gleich ist nur die eigene
 * Id als Zahl oder als Ziffern-Text (die Altform, die der Handler per
 * parseInt liest); alles andere (`1.5`, `"7abc"`, ein Array) ist fuer ein
 * Mitglied fremd. Die Pruefung im Handler (mineOrAdmin) bleibt dahinter.
 * `place` ist `body` oder `query`.
 * @param {'body' | 'query'} place
 */
export function refuseForeignOwner(place) {
  /** @param {any} req @param {any} res @param {() => void} next */
  return function refuseForeignOwnerMiddleware(req, res, next) {
    if (isAdminRequest(req)) return next();
    const raw = req[place]?.user_id;
    if (raw === undefined || raw === null) return next();
    const own = actorId(req);
    const same = (typeof raw === 'number' && raw === own)
      || (typeof raw === 'string' && /^[0-9]+$/.test(raw) && Number(raw) === own);
    if (same) return next();
    return res.status(403).json({ error: 'Forbidden.', code: 403 });
  };
}

// Wer darf als eigene Spalte in der Uebersicht (Wochenansicht) auftauchen? Nur
// echte Haushaltsmitglieder - Haushaltshilfen (housekeeping_workers) und
// Split-Expense-Gaeste (split_expense_guest_users) sollen nie eine leere Spur
// bekommen. Das strenge Praedikat aus server/services/household-members.js,
// dieselbe Regel wie isHouseholdMember() - als Bedingung in der Abfrage statt
// als Einzelpruefung je Zeile, nicht neu geschrieben.
router.get('/household-members', validateRequest(), (_req, res) => {
  const rows = db.get()
    .prepare(`SELECT u.id, u.display_name, u.avatar_color, u.avatar_data, ${memberPositionSql('u')} AS sort_order FROM users u WHERE ${householdMemberSql('u')} ORDER BY ${memberOrderSql('u')}`)
    .all();
  res.json({ data: rows });
});

// MAX_ICON_NAME_LENGTH (services/schedule-fields.js): Lucides laengster Name liegt bei 34 Zeichen; 48 laesst Luft nach oben - dieselbe Grenze wie bei den Schnellzugriffen (quick-links.js).
const ICON_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/**
 * Wie iconName() in quick-links.js: der Name ist zur Laufzeit gewaehlt, geprueft wird nur die Form, nicht gegen Lucides Vorrat - das Vorrat-Modul (utils/lucide-icons.ts) liegt auf `window.lucide` und ist serverseitig nicht erreichbar.
 * Text oder `null` und hoechstens MAX_ICON_NAME_LENGTH Zeichen wie gesendet haelt das Schema (#2810); nach trim ist der Name nie laenger.
 * @param {string | null | undefined} value
 */
function shiftIcon(value) {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return { value: null, error: null };
  if (!ICON_NAME_RE.test(trimmed)) return { value: null, error: 'icon must contain only lowercase letters, digits, and hyphens.' };
  return { value: trimmed, error: null };
}

/**
 * Eine Uhrzeit oder Farbe, deren Form das Schema schon geprueft hat (TIME_PATTERN,
 * COLOR_PATTERN, jeweils auch leer, #2810): leer oder `null` heisst keine.
 * @param {string | null | undefined} value
 */
const shapeChecked = (value) => ({ value: value || null, error: null });

/**
 * Ein Schichttyp gehoert dem Haushalt, nicht einer Person: er taucht in den
 * Mustern aller Mitglieder auf. Anlegen darf ihn deshalb jeder - das nimmt
 * niemandem etwas weg -, aendern und loeschen nur, wer ihn angelegt hat, oder
 * ein Admin. Sonst benennt ein Mitglied die Fruehschicht der ganzen Familie um.
 *
 * `created_by` ist `ON DELETE SET NULL`: ein Typ, dessen Ersteller nicht mehr
 * da ist, wird verwaist und liegt damit bei den Admins - nicht bei allen.
 */
const ownTypeOrAdmin = (req, type) => isAdminRequest(req) || (type.created_by != null && type.created_by === actorId(req));

/**
 * Hat SQLite das Loeschen wegen einer bestehenden Referenz abgelehnt?
 *
 * Steht als benannte Funktion hier und nicht als Ausdruck im Handler, damit ein
 * Test sie direkt befragen kann: der Handler antwortete vorher auf JEDEN Fehler
 * mit "noch in Benutzung", und ein Test auf den Statuscode allein bleibt dabei
 * gruen - er misst das Ergebnis, nicht den Grund.
 *
 * Gemessen und nicht geraten: ein abgelehntes `ON DELETE RESTRICT` kommt als
 * `SQLITE_CONSTRAINT_TRIGGER` an, NICHT als `_FOREIGNKEY` - die Meldung lautet
 * "FOREIGN KEY constraint failed", der Code sagt etwas anderes. Deshalb das
 * Praefix ueber alle Constraint-Varianten; ein DELETE kann ohnehin keinen
 * UNIQUE- oder CHECK-Verstoss ausloesen.
 */
export function isStillReferenced(err) {
  return String(err?.code || '').startsWith('SQLITE_CONSTRAINT');
}

// Der Zeitraum von `/entries` muss eine Obergrenze haben: `dateKeysInRange()`
// baut EINEN String je Tag, und `resolveEntries()` laeuft ihn je Haushaltsmitglied
// durch. `from=1000-01-01&to=9999-12-31` sind rund 3,3 Millionen Tage - synchron,
// je Mitglied, bei jedem Aufruf. Ein angemeldetes Mitglied oder ein Token mit
// `schedule:read` koennte den Server damit anhalten.
//
// Zwei Jahre und ein Tag: die Statistik-Ansicht bietet hoechstens ein Jahr an,
// und ein Jahreswechsel-Zeitraum ueber zwei Kalenderjahre bleibt darin bequem.
// Wie MAX_ITER in calendar-events.js begrenzt das die ARBEIT und nicht die
// Gueltigkeit der Eingabe - deshalb 400 mit Begruendung statt stiller Kuerzung.
const MAX_RANGE_DAYS = 731;

// `/overrides/fill` schreibt echte Zeilen, `/entries` liest nur - MAX_RANGE_DAYS
// gehoert deshalb nicht hierher, so verlockend die Wiederverwendung waere. Die
// Modul-Idee (SPEC.md, "Schedule") ist ausdruecklich "computed on read, never
// materialised" - ein Zwei-Jahre-Fuellen wuerde Overrides zu einem zweiten Weg
// machen, ein Muster zu bauen, nur ohne dessen Zyklus-Arithmetik. Die Grenze
// ist deshalb eigens gesetzt, nicht geerbt: gross genug fuer eine Abwesenheit
// (Urlaub, Elternzeit, eine Vertretung ueber ein Quartal), klein genug, dass
// sie keine Schatten-Rotation traegt.
const MAX_FILL_DAYS = 100;

// `PUT /patterns/:id/days` ersetzt IMMER das ganze Muster in einem Rutsch, und
// `scheduleData()` (services/schedule.js) loest jede Zeile fuer jeden passenden Zyklustag zu
// einem eigenen Entry auf - das trifft GET /entries, den ICS-Feed, den
// Kalender-Overlay und das Dashboard gleichermassen. Ein Stundenplan (der
// Grund fuer "mehrere Zeilen je Position", siehe unten) hat hoechstens rund
// zehn Zeilen je Tag ueber hoechstens rund vierzehn Positionen (zwei Wochen,
// A/B) - einige hundert Zeilen decken das grosszuegig, ohne eine Zeile je
// Position ueber den vollen 366-Tage-Zyklus zuzulassen, was keine echte
// Zeitplanung mehr waere, sondern gespeicherte Lese-Verstaerkung.
// MAX_PATTERN_DAY_ROWS steht in services/schedule-fields.js (#2810), das Dokument liest sie mit.


router.get('/entries', validateRequest(), (req, res) => {
  const database = db.get();
  const from = date(req.query.from, 'from', true); const to = date(req.query.to, 'to', true);
  const requested = req.query.user_id == null ? null : id(req.query.user_id, 'user_id');
  const errors = collectErrors([from, to, requested].filter(Boolean));
  if (errors.length || (from.value && to.value && from.value > to.value)) return fail(res, 400, errors.join(' ') || RANGE_REVERSED_MESSAGE);
  const span = daysBetweenDateKeys(from.value, to.value);
  if (span === null || span + 1 > MAX_RANGE_DAYS) {
    return fail(res, 400, `The range must not exceed ${MAX_RANGE_DAYS} days.`);
  }
  if (requested && !userExists(requested.value)) return fail(res, 404, 'User not found.');
  res.json({ data: scheduleData(database, from.value, to.value, requested?.value ?? null, { hiddenDays: req.query.hidden_days === '1' }) });
});

/**
 * Bettet die eigenen Felder in EINE Schichttyp-Zeile ein - dasselbe fieldsForShiftTypes(), nur fuer
 * den Ein-Zeilen-Fall (create/update), damit eine Antwort nach POST/PUT dieselbe Form traegt wie
 * eine Zeile aus der Liste, statt "fields" nur dort zu zeigen, wo ohnehin schon gelistet wird.
 * @param {ReturnType<typeof import('../db.js').get>} database  die Verbindung des Aufrufers
 */
function withFields(database, type) {
  return { ...type, fields: fieldsForShiftTypes(database, [type.id]).get(type.id) ?? [] };
}

function fieldValue(v) {
  if (v === undefined || v === null || v === '') return { value: null, error: null };
  const s = String(v).trim();
  if (!s) return { value: null, error: null };
  if (s.length > MAX_FIELD_VALUE_LENGTH) return { value: null, error: `value may be at most ${MAX_FIELD_VALUE_LENGTH} characters long.` };
  return { value: s, error: null };
}
/**
 * Validiert ein `field_values`-Objekt ({custom_field_id: Wert}) gegen die Felder, die WIRKLICH an
 * `shiftTypeId` haengen - ein Feld, das nicht angeheftet ist, waere ein Wert ohne Definition dahinter.
 * Leere Werte werden stillschweigend uebersprungen (siehe schedule_custom_field_values' eigenem
 * CHECK: "keine Zeile" heisst "nicht gesetzt", nie eine leere Zeichenkette).
 * @returns {{ values: Array<[number, string]>, error: string|null }}
 */
export function validateFieldValues(raw, shiftTypeId) {
  if (raw === undefined || raw === null) return { values: [], error: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { values: [], error: 'field_values must be an object.' };
  const keys = Object.keys(raw);
  if (!keys.length) return { values: [], error: null };
  if (shiftTypeId == null) return { values: [], error: 'field_values requires a shift_type_id.' };
  const attached = new Set(db.get().prepare('SELECT custom_field_id FROM schedule_shift_type_fields WHERE shift_type_id = ?').all(shiftTypeId).map((r) => r.custom_field_id));
  const values = [];
  // `id()` normalisiert per parseInt - "1" und "01" liefern denselben
  // Schluessel. Ungeprueft wuerden beide Zeilen bis zum insert kommen und dort
  // an UNIQUE(entry_type,entry_id,custom_field_id) scheitern, als roher 500er,
  // nachdem der Aufrufer schon einen Teil geschrieben hat - deshalb hier
  // vorher abgewiesen, wie das Anheften bei shift-types/:id/fields es auch tut.
  const seen = new Set();
  for (const key of keys) {
    const fieldId = id(key, 'field_values key');
    if (fieldId.error) return { values: [], error: fieldId.error };
    if (seen.has(fieldId.value)) return { values: [], error: `field ${key} must not repeat.` };
    seen.add(fieldId.value);
    if (!attached.has(fieldId.value)) return { values: [], error: `field ${key} is not attached to this shift type.` };
    const parsed = fieldValue(raw[key]);
    if (parsed.error) return { values: [], error: parsed.error };
    if (parsed.value != null) values.push([fieldId.value, parsed.value]);
  }
  return { values, error: null };
}
/**
 * Ersetzt alle Werte eines Vorkommens (loeschen, neu anlegen) - dieselbe
 * delete-then-insert-Regel wie ueberall sonst in diesem Modul, hier fuer eine
 * einzelne Zeile statt einer ganzen Menge.
 */
export function replaceFieldValues(entryType, entryId, values) {
  // Only what the entry shows is replaced; values of detached fields stay (see fieldValuesFor()).
  dropShownValues(db.get(), entryType, entryId);
  if (!values.length) return;
  const insert = db.get().prepare(`INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES (?, ?, ?, ?)
    ON CONFLICT(entry_type, entry_id, custom_field_id) DO UPDATE SET value = excluded.value`);
  for (const [fieldId, value] of values) insert.run(entryType, entryId, fieldId, value);
}

/**
 * `detached_field_values` of a body, as an undo sends it back: values no field of the shift type asks for.
 * @param {Record<string, unknown>|null|undefined} raw
 * @returns {{ values: Array<[number, string]>, error: string|null }}
 */
export function validateDetachedValues(raw) {
  /** @type {Array<[number, string]>} */
  const values = [];
  for (const [key, value] of Object.entries(raw ?? {})) {
    const fieldId = id(key, 'detached_field_values key');
    const parsed = fieldValue(value);
    if (fieldId.error || parsed.error) return { values: [], error: fieldId.error ?? parsed.error };
    if (parsed.value != null) values.push([Number(fieldId.value), String(parsed.value)]);
  }
  return { values, error: null };
}

/**
 * Puts such values back. A field deleted meanwhile is skipped, a value written in the same request wins.
 * @param {string} entryType @param {number|bigint} entryId @param {Array<[number, string]>} values
 */
export function restoreDetachedValues(entryType, entryId, values) {
  const insert = db.get().prepare(`INSERT OR IGNORE INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value)
    SELECT ?, ?, id, ? FROM schedule_custom_fields WHERE id = ?`);
  for (const [fieldId, value] of values) insert.run(entryType, entryId, value, fieldId);
}
router.get('/shift-types', validateRequest(), (_req, res) => {
  const database = db.get();
  const types = database.prepare(`SELECT ${typeColumns} FROM schedule_shift_types ORDER BY name COLLATE NOCASE`).all();
  const fields = fieldsForShiftTypes(database, types.map((type) => type.id));
  res.json({ data: types.map((type) => ({ ...type, fields: fields.get(type.id) ?? [] })) });
});
router.post('/shift-types', validateRequest(), (req, res) => {
  const database = db.get();
  const name = str(req.body?.name, 'name'); const shortCode = str(req.body?.short_code, 'short_code', { required: false, max: MAX_SHORT_CODE });
  const start = shapeChecked(req.body?.start_time); const end = shapeChecked(req.body?.end_time); const shade = shapeChecked(req.body?.color || SHIFT_COLOR_DEFAULT);
  const icon = shiftIcon(req.body?.icon);
  const errors = collectErrors([name, shortCode, start, end, shade, icon]);
  if ((start.value == null) !== (end.value == null)) errors.push('start_time and end_time must be provided together.');
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
  const result = database.prepare('INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, icon, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)').run(name.value, shortCode.value, start.value, end.value, shade.value, icon.value, actorId(req));
  res.status(201).json({ data: withFields(database, database.prepare(`SELECT ${typeColumns} FROM schedule_shift_types WHERE id = ?`).get(result.lastInsertRowid)) });
});
router.delete('/shift-types/:id', validateRequest(), (req, res) => {
  const shiftType = id(req.params.id, 'id');
  if (shiftType.error) return fail(res, 400, shiftType.error);
  const existing = db.get().prepare('SELECT id, created_by FROM schedule_shift_types WHERE id = ?').get(shiftType.value);
  if (!existing) return fail(res, 404, 'Shift type not found.', { reason: 'schedule_shift_type_not_found' });
  if (!ownTypeOrAdmin(req, existing)) return fail(res, 403, 'Forbidden.');
  try {
    db.get().prepare('DELETE FROM schedule_shift_types WHERE id = ?').run(existing.id);
  } catch (err) {
    // Nur der Fremdschluessel wird als "in Benutzung" gedeutet. Vorher fing der
    // Zweig JEDEN Fehler und nannte denselben Grund - ein Schreibfehler im SQL
    // haette dem Aufrufer erzaehlt, der Typ sei noch im Einsatz. Alles andere
    // geht an den zentralen Fehlerhandler (#2810).
    if (isStillReferenced(err)) return fail(res, 409, 'Shift type is in use.', { reason: 'schedule_shift_type_in_use' });
    throw err;
  }
  return res.status(204).end();
});

const customFieldColumns = 'id, name, created_by, created_at, updated_at';

// Definiert einmal, angeheftet an beliebig viele Schichttypen (schedule_shift_type_fields,
// siehe Migration 189) - derselbe "gehoert dem Haushalt, nicht einer Person"-Gedanke wie bei
// Schichttypen: anlegen darf jeder, aendern/loeschen nur wer ihn angelegt hat oder ein Admin.
router.get('/custom-fields', validateRequest(), (_req, res) => res.json({ data: db.get().prepare(`SELECT ${customFieldColumns} FROM schedule_custom_fields ORDER BY name COLLATE NOCASE`).all() }));
router.post('/custom-fields', validateRequest(), (req, res) => {
  const name = str(req.body?.name, 'name', { max: MAX_CUSTOM_FIELD_NAME });
  if (name.error) return fail(res, 400, name.error);
  const result = db.get().prepare('INSERT INTO schedule_custom_fields (name, created_by) VALUES (?, ?)').run(name.value, actorId(req));
  res.status(201).json({ data: db.get().prepare(`SELECT ${customFieldColumns} FROM schedule_custom_fields WHERE id = ?`).get(result.lastInsertRowid) });
});
router.put('/custom-fields/:id', validateRequest(), (req, res) => {
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = db.get().prepare(`SELECT ${customFieldColumns} FROM schedule_custom_fields WHERE id = ?`).get(key.value);
  if (!old) return fail(res, 404, 'Custom field not found.', { reason: 'schedule_custom_field_not_found' });
  if (!ownTypeOrAdmin(req, old)) return fail(res, 403, 'Forbidden.');
  const name = req.body?.name === undefined ? { value: old.name, error: null } : str(req.body.name, 'name', { max: MAX_CUSTOM_FIELD_NAME });
  if (name.error) return fail(res, 400, name.error);
  db.get().prepare('UPDATE schedule_custom_fields SET name=? WHERE id=?').run(name.value, key.value);
  res.json({ data: db.get().prepare(`SELECT ${customFieldColumns} FROM schedule_custom_fields WHERE id = ?`).get(key.value) });
});
router.delete('/custom-fields/:id', validateRequest(), (req, res) => {
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = db.get().prepare('SELECT id, created_by FROM schedule_custom_fields WHERE id = ?').get(key.value);
  if (!old) return fail(res, 404, 'Custom field not found.', { reason: 'schedule_custom_field_not_found' });
  if (!ownTypeOrAdmin(req, old)) return fail(res, 403, 'Forbidden.');
  // Kaskadiert ueber schedule_shift_type_fields/schedule_custom_field_values (ON DELETE CASCADE) -
  // anders als ein Schichttyp (der `isStillReferenced`-409-Schutz) ist ein geloeschtes Feld eine
  // bewusste, vom Frontend bestaetigte Aktion (siehe delete-pattern), kein Unfall.
  db.get().prepare('DELETE FROM schedule_custom_fields WHERE id = ?').run(old.id);
  return res.status(204).end();
});

router.get('/patterns', validateRequest(), (req, res) => {
  const requested = req.query.user_id == null ? null : id(req.query.user_id, 'user_id');
  if (requested?.error) return fail(res, 400, requested.error);
  if (requested && !userExists(requested.value)) return fail(res, 404, 'User not found.');
  const rows = requested ? db.get().prepare('SELECT * FROM schedule_patterns WHERE user_id = ? ORDER BY valid_from DESC, id DESC').all(requested.value) : db.get().prepare('SELECT * FROM schedule_patterns ORDER BY user_id, valid_from DESC, id DESC').all();
  res.json({ data: rows });
});
router.post('/patterns', refuseForeignOwner('body'), validateRequest(), (req, res) => {
  const database = db.get();
  const user = id(req.body?.user_id ?? actorId(req), 'user_id'); const name = str(req.body?.name, 'name'); const anchor = date(req.body?.anchor_date, 'anchor_date', true);
  // cycle_length (Pflicht, ganze Zahl MIN_CYCLE_LENGTH..MAX_CYCLE_LENGTH) und
  // is_active (Boolean) haelt das Schema. Das Recht haelt refuseForeignOwner()
  // davor: ein Mitglied kommt hier nur mit der eigenen Id oder ohne an.
  const length = req.body.cycle_length; const from = date(req.body?.valid_from, 'valid_from'); const until = date(req.body?.valid_until, 'valid_until');
  const active = req.body.is_active ?? true;
  const errors = collectErrors([user, name, anchor, from, until]); if (user.value && !userExists(user.value)) errors.push('user_id does not exist.'); else if (user.value && rejectedScheduleOwner(database, user.value)) errors.push(nonMemberMessage([user.value]));
  if (from.value && until.value && from.value > until.value) errors.push('valid_from must be before valid_until.');
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...rangeReason(errors) });
  const result = db.get().prepare('INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from, valid_until, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)').run(user.value, name.value, anchor.value, length, from.value, until.value, Number(active));
  res.status(201).json({ data: db.get().prepare('SELECT * FROM schedule_patterns WHERE id = ?').get(result.lastInsertRowid) });
});
/**
 * Schreibt und loescht viele Tage in EINER Transaktion - der Monats-Editor
 * speichert einen ganzen Monat unregelmaessiger Schichten mit einem Aufruf statt
 * einem PUT je Tag. `days` setzt je Tag den Override (`shift_type_id: null` ist
 * der ausdrueckliche freie Tag), `clear` entfernt ihn wieder (ein Tag ohne
 * Override wird uebergangen). Anders als `/overrides/fill` und das einzelne PUT
 * bleibt die Notiz eines bestehenden Overrides stehen, und seine Feldwerte
 * bleiben, solange die Schichtart dieselbe ist: Felder gehoeren einer Art und
 * wuerden sonst als Wert ohne Definition zurueckbleiben. Der Handler steht VOR
 * `/overrides/:dateKey`, sonst nahme dieser "bulk" als Tag. Die Erinnerungen
 * werden danach einmal abgeglichen, nicht je Tag.
 */
router.put('/overrides/bulk', refuseForeignOwner('body'), validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const database = db.get();
  const user = id(req.body?.user_id ?? actorId(req), 'user_id');
  // Form und Elementtypen hat das Schema geprueft; hier der Kalendertag, die Ids und die Datenbank.
  const days = (req.body?.days ?? []).map((/** @type {any} */ item) => ({
    key: date(item.date_key, 'date_key', true),
    typeId: item.shift_type_id == null ? null : id(item.shift_type_id, 'shift_type_id'),
  }));
  const clear = (req.body?.clear ?? []).map((/** @type {any} */ value) => date(value, 'date_key', true));
  const errors = collectErrors([user, ...days.flatMap((/** @type {typeof days[number]} */ day) => [day.key, day.typeId]), ...clear].filter((item) => item != null));
  // Only valid dates: two bad ones are both null and must not read as a duplicate.
  const keys = [...days.map((/** @type {typeof days[number]} */ day) => day.key.value), ...clear.map((/** @type {typeof clear[number]} */ key) => key.value)].filter((key) => key != null);
  if (keys.length > MAX_BULK_OVERRIDE_DAYS) errors.push(BULK_TOO_MANY_MESSAGE);
  if (new Set(keys).size !== keys.length) errors.push(BULK_DUPLICATE_MESSAGE);
  if (user.value && !userExists(user.value)) errors.push('user_id does not exist.');
  else if (user.value && rejectedScheduleOwner(database, user.value)) errors.push(nonMemberMessage([user.value]));
  const typeIds = [...new Set(days.map((/** @type {typeof days[number]} */ day) => day.typeId?.value).filter((/** @type {number | null | undefined} */ value) => value != null))];
  if (typeIds.length) {
    const list = sqlInList(typeIds);
    if (database.prepare(`SELECT COUNT(*) AS n FROM schedule_shift_types WHERE id IN (${list.sql})`).get(list.param).n !== typeIds.length) errors.push(SHIFT_TYPE_GONE_MESSAGE);
  }
  // Das Recht haelt refuseForeignOwner() davor (#2810).
  const times = (req.body?.days ?? []).map(timesInput);
  days.forEach((/** @type {typeof days[number]} */ day, /** @type {number} */ index) => {
    const wrong = timesError(times[index], day.typeId?.value ?? null);
    if (wrong) errors.push(wrong);
  });
  // `note` and `field_values` of a day, left out = as they are: what an undo needs to bring removed days back in this one call.
  const extras = (req.body?.days ?? []).map((/** @type {any} */ item, /** @type {number} */ index) => {
    const note = item.note === undefined ? undefined : str(item.note, 'note', { required: false, max: MAX_SCHEDULE_NOTE });
    const fields = item.field_values === undefined ? undefined : validateFieldValues(item.field_values, days[index].typeId?.value ?? null);
    if (note?.error) errors.push(note.error);
    if (fields?.error) errors.push(fields.error);
    const detached = validateDetachedValues(item.detached_field_values);
    if (detached.error) errors.push(detached.error);
    return { note, values: fields?.values, detached: detached.values };
  });
  if (errors.length) return res.status(400).json({ error: [...new Set(errors)].join(' '), code: 400, ...rangeReason(errors) });
  // entry_id ist polymorph (kein echter Fremdschluessel, siehe Migration 189):
  // die Werte gehen mit, bevor die Zeile selbst geht oder ihre Art wechselt.
  const result = withTx(database, () => {
    const find = database.prepare('SELECT id, shift_type_id FROM schedule_overrides WHERE user_id = ? AND date_key = ?');
    const dropValues = database.prepare("DELETE FROM schedule_custom_field_values WHERE entry_type = 'override' AND entry_id = ?");
    const insert = database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)');
    const retype = database.prepare('UPDATE schedule_overrides SET shift_type_id = ? WHERE id = ?');
    const remove = database.prepare('DELETE FROM schedule_overrides WHERE id = ?');
    for (const [index, day] of days.entries()) {
      const typeId = day.typeId?.value ?? null;
      const existing = find.get(user.value, day.key.value);
      let rowId = existing?.id;
      if (!existing) rowId = Number(insert.run(user.value, day.key.value, typeId).lastInsertRowid);
      else if (existing.shift_type_id !== typeId) {
        dropValues.run(existing.id);
        retype.run(typeId, existing.id);
      }
      const { note, values, detached } = extras[index];
      if (note) database.prepare('UPDATE schedule_overrides SET note = ? WHERE id = ?').run(note.value, rowId);
      if (values) replaceFieldValues('override', rowId, values);
      restoreDetachedValues('override', rowId, detached);
      applyEntryTimes(database, 'override_id', rowId, times[index]);
    }
    let cleared = 0;
    for (const key of clear) {
      const existing = find.get(user.value, key.value);
      if (!existing) continue;
      dropValues.run(existing.id);
      remove.run(existing.id);
      cleared += 1;
    }
    return { written: days.length, cleared };
  });
  if (result.written || result.cleared) {
    try { syncScheduleRemindersForUser(database, user.value); }
    catch (err) { log.error('Error resyncing schedule reminders after bulk override write:', err instanceof Error ? err.message : err); }
  }
  res.json({ data: result });
});
router.put('/overrides/:dateKey', refuseForeignOwner('body'), validateRequest(), (req, res) => {
  const database = db.get();
  const key = date(req.params.dateKey, 'date_key', true); const user = id(req.body?.user_id ?? actorId(req), 'user_id'); const typeId = req.body?.shift_type_id == null ? null : id(req.body.shift_type_id, 'shift_type_id'); const note = str(req.body.note, 'note', { required: false, max: MAX_SCHEDULE_NOTE });
  // Das Recht haelt refuseForeignOwner() davor (#2810). Das Schema verlangt
  // shift_type_id, note und field_values (volle Darstellung, #2810): null ist
  // der ausdrueckliche freie Tag bzw. keine Notiz; user_id adressiert nur die Zeile.
  const errors = collectErrors([key, user, typeId, note].filter(Boolean)); if (user.value && !userExists(user.value)) errors.push('user_id does not exist.'); else if (user.value && rejectedScheduleOwner(database, user.value)) errors.push(nonMemberMessage([user.value])); if (typeId && !typeExists(typeId.value)) errors.push(SHIFT_TYPE_GONE_MESSAGE);
  const fields = validateFieldValues(req.body.field_values, typeId?.value ?? null); if (fields.error) errors.push(fields.error);
  const times = timesInput(req.body); const wrongTimes = timesError(times, typeId?.value ?? null); if (wrongTimes) errors.push(wrongTimes);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...rangeReason(errors) });
  // Upsert und replaceFieldValues() in EINER Transaktion: ohne sie stand der
  // Override schon geschrieben, bevor replaceFieldValues() ueberhaupt lief -
  // ein Wurf dazwischen (z.B. eine spaeter doch noch durchrutschende doppelte
  // Feld-Id) liess die erste Zeile committed und den Aufruf trotzdem mit einem
  // 500er scheitern. `field_values` ersetzt die gespeicherten Werte immer,
  // `{}` und `null` leeren sie (das Schema verlangt das Feld, #2810).
  const row = withTx(database, () => {
    const held = database.prepare('SELECT id, shift_type_id FROM schedule_overrides WHERE user_id = ? AND date_key = ?').get(user.value, key.value);
    if (held && held.shift_type_id !== (typeId?.value ?? null)) dropAllValues(database, 'override', held.id);
    const upserted = database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, date_key) DO UPDATE SET shift_type_id = excluded.shift_type_id, note = excluded.note RETURNING *').get(user.value, key.value, typeId?.value ?? null, note.value);
    replaceFieldValues('override', upserted.id, fields.values);
    applyEntryTimes(database, 'override_id', upserted.id, times);
    return upserted;
  });
  try { syncScheduleRemindersForUser(database, user.value); }
  catch (err) { log.error('Error resyncing schedule reminders after override write:', err.message); }
  res.json({ data: { ...withEntryTimes(database, 'override_id', [row])[0], field_values: fieldValuesFor(database, 'override', [row.id]).get(row.id) ?? {} } });
});

router.put('/shift-types/:id', validateRequest(), (req, res) => {
  const database = db.get();
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = database.prepare(`SELECT ${typeColumns} FROM schedule_shift_types WHERE id = ?`).get(key.value);
  if (!old) return fail(res, 404, 'Shift type not found.', { reason: 'schedule_shift_type_not_found' });
  if (!ownTypeOrAdmin(req, old)) return fail(res, 403, 'Forbidden.');
  const name = req.body?.name === undefined ? { value: old.name } : str(req.body.name, 'name');
  const shortCode = req.body?.short_code === undefined ? { value: old.short_code } : str(req.body.short_code, 'short_code', { required: false, max: MAX_SHORT_CODE });
  const start = req.body?.start_time === undefined ? { value: old.start_time } : shapeChecked(req.body.start_time);
  const end = req.body?.end_time === undefined ? { value: old.end_time } : shapeChecked(req.body.end_time);
  // Eine leere oder `null`-Farbe schriebe NULL in die NOT-NULL-Spalte und floege
  // als roher 500er zurueck. Der Ruecksetzer ist die bestehende Farbe und nicht der
  // Palettenerste: die Anfrage sagt "nicht anfassen", nicht "auf Anfang".
  const shade = { value: req.body?.color || old.color, error: null };
  const icon = req.body?.icon === undefined ? { value: old.icon, error: null } : shiftIcon(req.body.icon);
  const errors = collectErrors([name, shortCode, start, end, shade, icon]);
  if ((start.value == null) !== (end.value == null)) errors.push('start_time and end_time must be provided together.');
  if (errors.length) return fail(res, 400, errors.join(' '));
  database.prepare('UPDATE schedule_shift_types SET name=?, short_code=?, start_time=?, end_time=?, color=?, icon=? WHERE id=?').run(name.value, shortCode.value, start.value, end.value, shade.value, icon.value, key.value);
  return res.json({ data: withFields(database, database.prepare(`SELECT ${typeColumns} FROM schedule_shift_types WHERE id = ?`).get(key.value)) });
});
// Ersetzt IMMER die gesamte Feldzuordnung eines Schichttyps in einem Rutsch (loeschen, neu
// anlegen) - derselbe Grund wie PUT /patterns/:id/days: kein natuerliches Merkmal, an dem sich
// "unveraendert" von "entfernt" unterscheiden liesse.
router.put('/shift-types/:id/fields', validateRequest(), (req, res) => {
  const database = db.get();
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = database.prepare('SELECT id, created_by FROM schedule_shift_types WHERE id = ?').get(key.value);
  if (!old) return fail(res, 404, 'Shift type not found.', { reason: 'schedule_shift_type_not_found' });
  if (!ownTypeOrAdmin(req, old)) return fail(res, 403, 'Forbidden.');
  // `fields` als Liste von Objekten, `position` als ganze Zahl ab 0 und
  // `show_in_overlay` als Boolean haelt das Schema (#2810); eine Feld-Id von 0
  // laesst es durch.
  const seen = new Set();
  const rows = [];
  for (const row of req.body.fields) {
    const fieldId = id(row.custom_field_id, 'custom_field_id');
    if (fieldId.error) return fail(res, 400, 'Invalid field entry.');
    if (!customFieldExists(fieldId.value)) return fail(res, 400, CUSTOM_FIELD_GONE_MESSAGE);
    if (seen.has(fieldId.value)) return fail(res, 400, 'custom_field_id must not repeat.');
    seen.add(fieldId.value);
    rows.push([fieldId.value, row.position, Number(row.show_in_overlay ?? false)]);
  }
  withTx(database, () => {
    database.prepare('DELETE FROM schedule_shift_type_fields WHERE shift_type_id=?').run(old.id);
    const add = database.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id,custom_field_id,position,show_in_overlay) VALUES (?,?,?,?)');
    rows.forEach((row) => add.run(old.id, ...row));
    // The values of a field taken off stay stored and come back with it (fieldValuesFor() leaves them out meanwhile).
  });
  return res.json({ data: withFields(database, database.prepare(`SELECT ${typeColumns} FROM schedule_shift_types WHERE id = ?`).get(old.id)) });
});
router.put('/patterns/:id', validateRequest(), (req, res) => {
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = db.get().prepare('SELECT * FROM schedule_patterns WHERE id=?').get(key.value);
  if (!old) return fail(res, 404, 'Pattern not found.', { reason: 'schedule_pattern_not_found' }); if (!mineOrAdmin(req, old.user_id)) return fail(res, 403, 'Forbidden.');
  const name = req.body?.name === undefined ? { value: old.name } : str(req.body.name, 'name');
  const anchor = req.body?.anchor_date === undefined ? { value: old.anchor_date } : date(req.body.anchor_date, 'anchor_date', true);
  // Ein gesendetes cycle_length (ganze Zahl MIN_CYCLE_LENGTH..MAX_CYCLE_LENGTH)
  // und is_active (Boolean) haelt das Schema (#2810). Die Grenzpruefung bleibt
  // fuer den GESPEICHERTEN Wert: ohne das Feld liest sie die Zeile, und der
  // CHECK der Spalte laesst 7.5 durch.
  const length = req.body?.cycle_length === undefined ? old.cycle_length : req.body.cycle_length;
  const from = req.body?.valid_from === undefined ? { value: old.valid_from } : date(req.body.valid_from, 'valid_from');
  const until = req.body?.valid_until === undefined ? { value: old.valid_until } : date(req.body.valid_until, 'valid_until');
  const active = req.body?.is_active === undefined ? Boolean(old.is_active) : req.body.is_active;
  const errors = collectErrors([name, anchor, from, until]);
  if (!Number.isInteger(length) || length < MIN_CYCLE_LENGTH || length > MAX_CYCLE_LENGTH) errors.push(`cycle_length must be between ${MIN_CYCLE_LENGTH} and ${MAX_CYCLE_LENGTH}.`);
  if (from.value && until.value && from.value > until.value) errors.push('valid_from must be before valid_until.');
  if (db.get().prepare('SELECT 1 FROM schedule_pattern_days WHERE pattern_id=? AND position>=?').get(old.id, length)) errors.push(CYCLE_LENGTH_CONFLICT_MESSAGE);
  if (errors.length) return fail(res, 400, errors.join(' '));
  db.get().prepare('UPDATE schedule_patterns SET name=?,anchor_date=?,cycle_length=?,valid_from=?,valid_until=?,is_active=? WHERE id=?').run(name.value, anchor.value, length, from.value, until.value, Number(active), old.id);
  return res.json({ data: db.get().prepare('SELECT * FROM schedule_patterns WHERE id=?').get(old.id) });
});
router.delete('/patterns/:id', validateRequest(), (req, res) => {
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = db.get().prepare('SELECT * FROM schedule_patterns WHERE id=?').get(key.value);
  if (!old) return fail(res, 404, 'Pattern not found.', { reason: 'schedule_pattern_not_found' }); if (!mineOrAdmin(req, old.user_id)) return fail(res, 403, 'Forbidden.');
  // Die Zyklustage kaskadieren mit dem Muster weg (FK CASCADE), ihre
  // schedule_custom_field_values-Zeilen nicht (polymorph, kein echter
  // Fremdschluessel, siehe Migration 189) - deshalb hier dieselbe Reihenfolge
  // wie PUT /patterns/:id/days: Werte ueber die NOCH bekannten Tag-Ids zuerst
  // weg, dann das Muster (das die Tage mitreisst), alles in einer Transaktion.
  withTx(db.get(), () => {
    const dayIds = db.get().prepare('SELECT id FROM schedule_pattern_days WHERE pattern_id=?').all(old.id).map((row) => row.id);
    if (dayIds.length) {
      const dayList = sqlInList(dayIds);
      db.get().prepare(`DELETE FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id IN (${dayList.sql})`).run(dayList.param);
    }
    db.get().prepare('DELETE FROM schedule_patterns WHERE id=?').run(old.id);
  });
  return res.status(204).end();
});
router.get('/patterns/:id/days', validateRequest(), (req, res) => {
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  if (!db.get().prepare('SELECT 1 FROM schedule_patterns WHERE id=?').get(key.value)) return fail(res, 404, 'Pattern not found.', { reason: 'schedule_pattern_not_found' });
  const database = db.get();
  const rows = database.prepare('SELECT * FROM schedule_pattern_days WHERE pattern_id=? ORDER BY position, id').all(key.value);
  const values = fieldValuesFor(database, 'pattern_day', rows.map((row) => row.id));
  return res.json({ data: rows.map((row) => ({ ...row, field_values: values.get(row.id) ?? {} })) });
});
// Ersetzt IMMER alle Zyklustage des Musters in einem Rutsch (loeschen, neu
// anlegen) statt einzelner Upserts - es gibt kein natuerliches Merkmal, an dem
// sich "unveraendert" von "geloescht" unterscheiden liesse (derselbe Grund wie
// server/routes/inventory/item-dates.js). Dieselbe Position darf jetzt
// MEHRFACH vorkommen - ein Zyklustag kann mehrere Klassen zu verschiedenen
// Zeiten tragen (Stundenplan) statt hoechstens einer. Das bedeutet: JEDES
// Speichern vergibt allen Zeilen des Musters frische Ids, auch unveraenderten -
// server/services/schedule-reminders.js's Anker-Sync und die ICS-UIDs
// (server/services/schedule-ics.js) sind bewusst so gebaut, dass sie das
// verkraften (Selbstheilung beim naechsten Sync-Lauf statt einer Kaskade).
router.put('/patterns/:id/days', validateRequest(), (req, res) => {
  const database = db.get();
  const key = id(req.params.id, 'id'); if (key.error) return fail(res, 400, key.error);
  const old = database.prepare('SELECT * FROM schedule_patterns WHERE id=?').get(key.value);
  if (!old) return fail(res, 404, 'Pattern not found.', { reason: 'schedule_pattern_not_found' }); if (!mineOrAdmin(req, old.user_id)) return fail(res, 403, 'Forbidden.');
  // `days` als Liste von hoechstens MAX_PATTERN_DAY_ROWS Objekten und
  // `position` als ganze Zahl ab 0 haelt das Schema (#2810). Die Obergrenze
  // haengt an der Zykluslaenge der Zeile, eine Schichtart-Id von 0 laesst das
  // Schema durch: beides bleibt hier.
  const days = [];
  for (const row of req.body.days) {
    const shiftType = row.shift_type_id == null ? null : id(row.shift_type_id, 'shift_type_id');
    if (row.position >= old.cycle_length || shiftType?.error) return fail(res, 400, 'Invalid pattern day.');
    if (shiftType && !typeExists(shiftType.value)) return fail(res, 400, SHIFT_TYPE_GONE_MESSAGE);
    const fields = validateFieldValues(row.field_values, shiftType?.value ?? null);
    if (fields.error) return fail(res, 400, fields.error);
    days.push({ position: row.position, shiftTypeId: shiftType?.value ?? null, fieldValues: fields.values });
  }
  // entry_id-Werte fuer schedule_custom_field_values haengen an KEINEM echten
  // Fremdschluessel (polymorph, siehe Migration 189) - das Loeschen der alten
  // Zyklustage kaskadiert also nicht automatisch zu ihren Werten. Beides in
  // derselben Transaktion, in dieser Reihenfolge: alte Werte weg (ueber die
  // NOCH bekannten alten Ids), alte Tage weg, neue Tage rein, neue Werte fuer
  // die frischen Ids rein.
  withTx(database, () => {
    const oldDays = database.prepare('SELECT id, position, shift_type_id FROM schedule_pattern_days WHERE pattern_id=? ORDER BY position, id').all(old.id);
    const oldIds = oldDays.map((row) => row.id);
    // The days are written anew under new ids: values of detached fields move to the day at the same place with the same shift type.
    const detached = fieldValuesFor(database, 'pattern_day', oldIds, { detached: true });
    const kept = new Map();
    for (const row of oldDays) {
      const slot = `${row.position}:${row.shift_type_id}`;
      if (!kept.has(slot)) kept.set(slot, []);
      kept.get(slot).push(Object.entries(detached.get(row.id) ?? {}).map(([fieldId, value]) => [Number(fieldId), value]));
    }
    if (oldIds.length) {
      const oldList = sqlInList(oldIds);
      database.prepare(`DELETE FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id IN (${oldList.sql})`).run(oldList.param);
    }
    database.prepare('DELETE FROM schedule_pattern_days WHERE pattern_id=?').run(old.id);
    const add = database.prepare('INSERT INTO schedule_pattern_days (pattern_id,position,shift_type_id) VALUES (?,?,?)');
    for (const day of days) {
      const newId = add.run(old.id, day.position, day.shiftTypeId).lastInsertRowid;
      if (day.fieldValues.length) replaceFieldValues('pattern_day', newId, day.fieldValues);
      restoreDetachedValues('pattern_day', newId, kept.get(`${day.position}:${day.shiftTypeId}`)?.shift() ?? []);
    }
  });
  const rows = database.prepare('SELECT * FROM schedule_pattern_days WHERE pattern_id=? ORDER BY position').all(old.id);
  const values = fieldValuesFor(database, 'pattern_day', rows.map((row) => row.id));
  return res.json({ data: rows.map((row) => ({ ...row, field_values: values.get(row.id) ?? {} })) });
});
router.get('/overrides', validateRequest(), (req, res) => {
  const database = db.get();
  const user = req.query.user_id == null ? null : id(req.query.user_id, 'user_id'); const from = date(req.query.from, 'from'); const to = date(req.query.to, 'to');
  const errors = collectErrors([user, from, to].filter(Boolean)); if (from.value && to.value && from.value > to.value) errors.push(RANGE_REVERSED_MESSAGE);
  if (errors.length) return fail(res, 400, errors.join(' ')); if (user && !userExists(user.value)) return fail(res, 404, 'User not found.');
  const where = []; const args = []; if (user) { where.push('user_id=?'); args.push(user.value); } if (from.value) { where.push('date_key>=?'); args.push(from.value); } if (to.value) { where.push('date_key<=?'); args.push(to.value); }
  const rows = database.prepare(`SELECT * FROM schedule_overrides${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY user_id,date_key`).all(...args);
  const values = fieldValuesFor(database, 'override', rows.map((row) => row.id));
  const detached = fieldValuesFor(database, 'override', rows.map((row) => row.id), { detached: true });
  return res.json({ data: withEntryTimes(database, 'override_id', rows).map((row) => ({ ...row, field_values: values.get(row.id) ?? {}, ...(detached.has(row.id) ? { detached_field_values: detached.get(row.id) } : {}) })) });
});
/**
 * Fuellt einen Zeitraum in einem Aufruf statt einem PUT je Tag - fuer eine
 * Abwesenheit (Urlaub, Vertretung), nicht als Ersatz fuer ein Muster (siehe
 * MAX_FILL_DAYS oben). `from`/`to` sind hier PFLICHT: ein unvollstaendiger
 * Bereich soll mit 400 scheitern, nicht mit `dateKeysInRange()`s stillem
 * leeren Array bei einem invertierten Bereich durchrutschen.
 */
router.post('/overrides/fill', refuseForeignOwner('body'), validateRequest(), (req, res) => {
  const database = db.get();
  const user = id(req.body?.user_id ?? actorId(req), 'user_id');
  const from = date(req.body?.from, 'from', true);
  const to = date(req.body?.to, 'to', true);
  const typeId = req.body?.shift_type_id == null ? null : id(req.body.shift_type_id, 'shift_type_id');
  const note = str(req.body?.note, 'note', { required: false, max: MAX_SCHEDULE_NOTE });
  const fields = validateFieldValues(req.body?.field_values, typeId?.value ?? null);
  const errors = collectErrors([user, from, to, typeId, note].filter(Boolean));
  if (fields.error) errors.push(fields.error);
  if (from.value && to.value && from.value > to.value) errors.push(RANGE_REVERSED_MESSAGE);
  if (user.value && !userExists(user.value)) errors.push('user_id does not exist.');
  else if (user.value && rejectedScheduleOwner(database, user.value)) errors.push(nonMemberMessage([user.value]));
  if (typeId && !typeExists(typeId.value)) errors.push(SHIFT_TYPE_GONE_MESSAGE);
  // Das Recht haelt refuseForeignOwner() davor (#2810).
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...rangeReason(errors) });
  const span = daysBetweenDateKeys(from.value, to.value);
  if (span === null || span + 1 > MAX_FILL_DAYS) {
    return fail(res, 400, `The range must not exceed ${MAX_FILL_DAYS} days.`);
  }
  const keys = dateKeysInRange(from.value, to.value);
  // `note = excluded.note` REPLACES an existing note on every day in the
  // range, including one the caller didn't type themselves - a fill sends one
  // note (or none) for the whole span, and a day inside it keeps whatever it
  // had otherwise. Deliberate: the client's confirm dialog already says
  // "replacing any existing entries in that range", and a fill is meant to
  // read as one action overwriting a span, not a merge that could leave a
  // stale note from before the range was last edited (PR #930 review).
  // Dieselbe Regel gilt jetzt fuer field_values: EIN Satz Werte fuer den
  // ganzen Zeitraum, nicht je Tag verschieden.
  const upsert = db.get().prepare(`INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note)
    VALUES (?, ?, ?, ?) ON CONFLICT(user_id, date_key) DO UPDATE SET shift_type_id = excluded.shift_type_id, note = excluded.note RETURNING id`);
  const held = db.get().prepare('SELECT id, shift_type_id FROM schedule_overrides WHERE user_id = ? AND date_key = ?');
  withTx(db.get(), () => {
    for (const key of keys) {
      const before = held.get(user.value, key);
      if (before && before.shift_type_id !== (typeId?.value ?? null)) dropAllValues(db.get(), 'override', before.id);
      const row = upsert.get(user.value, key, typeId?.value ?? null, note.value);
      replaceFieldValues('override', row.id, fields.values);
      // A fill writes whole days: no own times or kept lessons stay behind.
      applyEntryTimes(db.get(), 'override_id', row.id, { start_time: null, end_time: null, keep_lessons: false });
    }
  });
  try { syncScheduleRemindersForUser(db.get(), user.value); }
  catch (err) { log.error('Error resyncing schedule reminders after override fill:', err.message); }
  res.json({ data: { updated: keys.length } });
});

/**
 * Loescht einen Zeitraum in einem Aufruf - das Gegenstueck zu `/overrides/fill`,
 * fuer den Fall, dass eine als Gruppe angezeigte Reihe (Client: `overrideGroups()`)
 * ganz oder in einem Randabschnitt wieder verschwinden soll. Anders als beim
 * Fuellen gilt hier NICHT MAX_FILL_DAYS: ein DELETE ueber `date_key BETWEEN`
 * ist eine einzelne indizierte Anweisung, keine Schleife ueber N Zeilen - die
 * Kosten skalieren nicht mit der Spanne, deshalb der groessere Lese-Deckel.
 */
router.delete('/overrides', refuseForeignOwner('query'), validateRequest(), (req, res) => {
  const user = id(req.query.user_id ?? actorId(req), 'user_id');
  const from = date(req.query.from, 'from', true);
  const to = date(req.query.to, 'to', true);
  const errors = collectErrors([user, from, to]);
  if (from.value && to.value && from.value > to.value) errors.push(RANGE_REVERSED_MESSAGE);
  if (user.value && !userExists(user.value)) errors.push('user_id does not exist.');
  // Das Recht haelt refuseForeignOwner() davor (#2810).
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...rangeReason(errors) });
  const span = daysBetweenDateKeys(from.value, to.value);
  if (span === null || span + 1 > MAX_RANGE_DAYS) {
    return fail(res, 400, `The range must not exceed ${MAX_RANGE_DAYS} days.`);
  }
  // entry_id ist polymorph (kein echter Fremdschluessel, siehe Migration 189) -
  // die Werte muessen VOR den Overrides selbst weg, solange die Unterabfrage
  // sie noch findet.
  const result = withTx(db.get(), () => {
    db.get().prepare(`DELETE FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id IN (SELECT id FROM schedule_overrides WHERE user_id=? AND date_key BETWEEN ? AND ?)`).run(user.value, from.value, to.value);
    return db.get().prepare('DELETE FROM schedule_overrides WHERE user_id=? AND date_key BETWEEN ? AND ?').run(user.value, from.value, to.value);
  });
  if (result.changes) {
    try { syncScheduleRemindersForUser(db.get(), user.value); }
    catch (err) { log.error('Error resyncing schedule reminders after override range delete:', err.message); }
  }
  res.json({ data: { deleted: result.changes } });
});

router.delete('/overrides/:dateKey', refuseForeignOwner('query'), validateRequest(), (req, res) => {
  // Das Recht haelt refuseForeignOwner() davor (#2810).
  const key = date(req.params.dateKey, 'date_key', true); const user = id(req.query.user_id ?? actorId(req), 'user_id'); const errors = collectErrors([key, user]);
  if (errors.length) return fail(res, 400, errors.join(' '));
  const result = withTx(db.get(), () => {
    db.get().prepare(`DELETE FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id IN (SELECT id FROM schedule_overrides WHERE user_id=? AND date_key=?)`).run(user.value, key.value);
    return db.get().prepare('DELETE FROM schedule_overrides WHERE user_id=? AND date_key=?').run(user.value, key.value);
  });
  if (!result.changes) return fail(res, 404, 'Override not found.', { reason: 'schedule_override_not_found' });
  try { syncScheduleRemindersForUser(db.get(), user.value); }
  catch (err) { log.error('Error resyncing schedule reminders after override delete:', err.message); }
  return res.status(204).end();
});

export default router;
