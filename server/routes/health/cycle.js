/**
 * Modul: Gesundheit (Health) - Zyklus (Menstruation)
 * Zweck: Drei Ressourcen, alle mit dem üblichen Visibility-Scoping (Eigentümer +
 *        optional 'family' für den Personen-Umschalter): Perioden-Episoden
 *        (cycle_periods), Tages-Logs (cycle_day_logs, genau ein Eintrag je
 *        Person/Tag → Upsert) und die per-Person-Einstellungen (cycle_settings,
 *        nur der Eigentümer selbst) plus der Perioden-CSV-Export/-Import
 *        (POST /cycle/import - Alles-oder-nichts, siehe dortiger Kommentar).
 *        Die
 *        Vorhersage-Logik (nächste Periode, Eisprung, fruchtbares Fenster) liegt
 *        bewusst in EINER Datei, public/shared/health-cycle.js, absichtlich
 *        DOM-frei geschrieben, damit sie auch außerhalb des Browsers läuft.
 *        Dieser Router speichert nur - aber server/services/cycle-reminders.js
 *        importiert dieselbe Datei für die Erinnerungs-Zeitpunkte, statt eine
 *        zweite Rechnung zu führen; zwei Kopien derselben Mathematik wären
 *        zwei Wahrheiten, die auseinanderlaufen können.
 *
 *        BEWUSSTE AUSNAHME von der Betreuung (#584): Wo Vitalwerte, Medikamente,
 *        Laborbefunde und Aktivitäten `careAwareClause()` verwenden, bleibt es
 *        hier bei `visibilityClause()`. Fieber messen und Medikamente geben ist
 *        Fürsorge; das Zyklus-Tagebuch einer anderen Person mitzulesen ist es
 *        nicht - und der Fall aus der Meldung (ein Elternteil trägt für ein Kind
 *        ein) verlangt es an keiner Stelle. Wer den Zyklus teilen will, hat dafür
 *        `visibility = 'family'`.
 */

import express from 'express';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as v from '../../api/formats.ts';
import { cycleToCsv } from '../../services/health-export.js';
import { syncCycleRemindersForUser, isEligibleCyclePartner, eligibleCyclePartners } from '../../services/cycle-reminders.js';
// Die vier geschlossenen Wertelisten (CERVIX_MUCUS_VALUES/TEST_RESULT_VALUES/
// INTIMACY_VALUES, CONTRACEPTION_VALUES) haben EIN Zuhause in health-cycle.js;
// geprueft werden sie seit #2810 nur noch vom Schema vor der Route
// (server/openapi/paths/health.js), das genau diese Listen importiert -
// test/test-health-cycle.js haelt das am gebauten Dokument fest. Die Werte
// fliessen hier in keinen Nachschlag, nur in die Spalte.
import { normalizeSymptomEntries, BASAL_TEMP_UNITS } from '../../../public/shared/health-cycle.js';
import { MAX_SYMPTOMS_COUNT } from '../../services/health-fields.js';
import {
  log,
  viewerId, pathId, toBit, applyUpdate, badRequest,
  exportFilename, sendCsv, exportRange,
} from './helpers.js';
import { visibilityClause } from '../../authorize/index.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { validateRequest } from '../../api/validate-request.ts';

const router = express.Router();

// Deckel auf die ANZAHL Symptome je Tag (MAX_SYMPTOMS_COUNT, health-fields.js),
// nicht mehr auf die Zeichenlaenge der (seit Migration 178 nur noch
// historischen) Komma-Spalte - die Symptom-Liste waechst mit SYMPTOM_TYPES
// (aktuell 20), 40 laesst reichlich Raum, auch fuer spaeter erweiterte
// Presets, ohne eine Endlos-Liste durchzulassen.

// Enger als health_vitals.unit (Liste je Metrik, utils/vital-units.js): fuer eine
// Basaltemperatur macht nur eine von zwei Einheiten Sinn - und detectTemperatureShift()
// muss beide zuverlaessig in Celsius umrechnen koennen, ein freies Textfeld
// waere dafuer die falsche Grundlage. Plausibilitaets-Grenzen sind grosszuegige
// Koerpertemperatur-Baender, keine medizinische Norm.
//
// Die Einheiten selbst stehen in BASAL_TEMP_UNITS (health-cycle.js), derselben
// Liste wie das Select des Tages-Logs und das OpenAPI-Dokument (#2810); jede
// muss hier ihren Bereich haben.
const BASAL_TEMP_RANGE = Object.freeze({ c: [34, 42], f: [93, 108] });
if (BASAL_TEMP_UNITS.some((unit) => !Object.hasOwn(BASAL_TEMP_RANGE, unit))) {
  throw new Error('cycle: every unit of BASAL_TEMP_UNITS needs a range in BASAL_TEMP_RANGE');
}

/**
 * Validiert (basal_temp, basal_temp_unit) zusammen - beide oder keins.
 *
 * Der Nachschlag fragt nur EIGENE Schluessel (#2810): `BASAL_TEMP_RANGE[unit]`
 * fand fuer `constructor` oder `__proto__` geerbte Eigenschaften, deren `[0]`
 * und `[1]` undefined sind - kein Vergleich griff, und jede Zahl wurde mit der
 * Einheit `constructor` gespeichert.
 */
export function validateBasalTemp(rawTemp, rawUnit) {
  if (rawTemp === undefined || rawTemp === null || rawTemp === '') return { temp: null, unit: null, error: null };
  const unit = String(rawUnit || '').toLowerCase();
  const range = Object.hasOwn(BASAL_TEMP_RANGE, unit) ? BASAL_TEMP_RANGE[unit] : null;
  if (!range) return { temp: null, unit: null, error: 'basal_temp_unit must be "c" or "f" when basal_temp is set.' };
  const n = Number(rawTemp);
  if (!Number.isFinite(n) || n < range[0] || n > range[1]) {
    return { temp: null, unit: null, error: `basal_temp must be a number between ${range[0]} and ${range[1]} for unit "${unit}".` };
  }
  return { temp: n, unit, error: null };
}

/** Symptom-Zeilen eines Tages-Logs, in Einfuegereihenfolge. */
function symptomsForLog(database, dayLogId) {
  return database.prepare(
    'SELECT symptom_key AS key, intensity FROM cycle_day_log_symptoms WHERE day_log_id = ? ORDER BY id'
  ).all(dayLogId);
}

/**
 * Batch-Fassung von symptomsForLog() für eine Liste von Tages-Logs - EIN
 * `WHERE day_log_id IN (...)` statt einer Abfrage je Zeile, für GET
 * /cycle/logs (das potenziell viele Zeilen zurückgibt).
 * @returns {Map<number, Array<{key: string, intensity: number|null}>>}
 */
function symptomsForLogs(database, dayLogIds) {
  const byLog = new Map(dayLogIds.map((id) => [id, []]));
  if (dayLogIds.length === 0) return byLog;
  const logList = sqlInList(dayLogIds);
  const rows = database.prepare(
    `SELECT day_log_id, symptom_key AS key, intensity FROM cycle_day_log_symptoms WHERE day_log_id IN (${logList.sql}) ORDER BY id`
  ).all(logList.param);
  for (const { day_log_id, key, intensity } of rows) byLog.get(day_log_id).push({ key, intensity });
  return byLog;
}

/** Ersetzt die Symptom-Zeilen eines Tages-Logs vollstaendig (loeschen + neu anlegen). */
function replaceSymptoms(database, dayLogId, entries) {
  database.prepare('DELETE FROM cycle_day_log_symptoms WHERE day_log_id = ?').run(dayLogId);
  const insert = database.prepare(
    'INSERT INTO cycle_day_log_symptoms (day_log_id, symptom_key, intensity) VALUES (?, ?, ?)'
  );
  for (const entry of entries) insert.run(dayLogId, entry.key, entry.intensity);
}

// Geschlossene Werte-Listen fuer die seit Migration 210 nullbaren Spalten
// (kein CHECK auf der Spalte selbst, siehe dortiger Kommentar) - stehen in
// health-cycle.js (EIN Zuhause statt dreier Kopien) und werden vom Schema vor
// der Route geprueft (#2810), nicht mehr hier.
// intimacy, cervix_mucus, lh_test und pregnancy_test sind hart privat (siehe
// GET /cycle/logs unten und docs/SPEC.md): INTIMACY_VALUES/CERVIX_MUCUS_VALUES/
// TEST_RESULT_VALUES.

/**
 * Gefuehle eines Tages (Mehrfachauswahl, seit Migration 211) normalisieren.
 * Anders als normalizeSymptomEntries() (offenes Schema, nur eine Format-Regex)
 * ist dies ein GESCHLOSSENES Set - MOOD_VALUES aus health-cycle.js, dieselbe
 * Quelle wie das Frontend-Preset - und ein unbekannter Wert ist ein Fehler
 * (400), kein still verworfener Eintrag: Gefuehle sind keine erweiterbare
 * Presets-Liste wie Symptome, sondern eine feste kleine Auswahl. Das Set und
 * die Form (`feelings` eine Liste oder null, `mood` ein Wert, `""` oder null)
 * prueft das Schema vor der Route (#2810); hier fallen Doppelte weg, und die
 * Schleife prueft selbst, dass sie ueber eine Liste von Texten laeuft.
 *
 * Nimmt `feelings` (Array) entgegen, oder - fehlt es - das alte Einzelfeld
 * `mood` als Ein-Element-Liste (Abwaertskompatibilitaet, siehe POST-Handler).
 * @returns {{ keys: string[]|null, error: string|null }}
 */
function normalizeFeelings(rawFeelings, rawMood) {
  const list = rawFeelings ?? (rawMood ? [rawMood] : []);
  // Die Schleife prueft selbst, worueber sie laeuft (Senke statt Route).
  if (!Array.isArray(list)) return { keys: null, error: 'feelings must be an array.' };
  /** @type {string[]} */
  const keys = [];
  for (const item of list) {
    if (typeof item !== 'string') return { keys: null, error: 'feelings must be an array.' };
    if (!keys.includes(item)) keys.push(item);
  }
  return { keys, error: null };
}

/** Gefuehls-Schluessel eines Tages-Logs, in Einfuegereihenfolge. */
function feelingsForLog(database, dayLogId) {
  return database.prepare(
    'SELECT feeling_key FROM cycle_day_log_feelings WHERE day_log_id = ? ORDER BY id'
  ).all(dayLogId).map((r) => r.feeling_key);
}

/** Batch-Fassung von feelingsForLog() fuer GET /cycle/logs - EIN `IN (...)` statt einer Abfrage je Zeile. */
function feelingsForLogs(database, dayLogIds) {
  const byLog = new Map(dayLogIds.map((id) => [id, []]));
  if (dayLogIds.length === 0) return byLog;
  const logList = sqlInList(dayLogIds);
  const rows = database.prepare(
    `SELECT day_log_id, feeling_key FROM cycle_day_log_feelings WHERE day_log_id IN (${logList.sql}) ORDER BY id`
  ).all(logList.param);
  for (const { day_log_id, feeling_key } of rows) byLog.get(day_log_id).push(feeling_key);
  return byLog;
}

/** Ersetzt die Gefuehls-Zeilen eines Tages-Logs vollstaendig (loeschen + neu anlegen). */
function replaceFeelings(database, dayLogId, keys) {
  database.prepare('DELETE FROM cycle_day_log_feelings WHERE day_log_id = ?').run(dayLogId);
  const insert = database.prepare(
    'INSERT INTO cycle_day_log_feelings (day_log_id, feeling_key) VALUES (?, ?)'
  );
  for (const key of keys) insert.run(dayLogId, key);
}

// ---- Perioden-Episoden ----

// GET /cycle/periods?user_id=&from=&to=
/**
 * The rows of GET /cycle/periods; also read by GET /summary (summary.ts).
 * @param {number} viewer
 * @param {any} query
 */
export function listCyclePeriods(viewer, query) {
  const personId = query.user_id ? parseInt(query.user_id, 10) : null;
  const clause   = visibilityClause('p', viewer, personId);
  const params   = [...clause.params];
  let sql = `SELECT p.* FROM cycle_periods p WHERE ${clause.sql}`;
  if (query.from) { sql += ' AND p.start_date >= ?'; params.push(String(query.from)); }
  if (query.to)   { sql += ' AND p.start_date <= ?'; params.push(String(query.to)); }
  sql += ' ORDER BY p.start_date DESC, p.id DESC';
  return db.get().prepare(sql).all(...params);
}

router.get('/cycle/periods', validateRequest(), (req, res) => {
  res.json({ data: listCyclePeriods(viewerId(req), req.query) });
});

// POST /cycle/periods
router.post('/cycle/periods', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const b = req.body || {};
  const startDate  = v.date(b.start_date, 'start_date', true);
  const endDate    = v.date(b.end_date, 'end_date');
  const note       = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false });

  const errors = v.collectErrors([startDate, endDate, note]);
  if (endDate.value && startDate.value && endDate.value < startDate.value) {
    errors.push('end_date must not be before start_date.');
  }
  if (errors.length) return badRequest(res, errors);

  const result = db.get().prepare(`
    INSERT INTO cycle_periods (user_id, start_date, end_date, note, visibility)
    VALUES (?, ?, ?, ?, ?)
  `).run(viewer, startDate.value, endDate.value, note.value, b.visibility || 'private');

  // Sofort wirksam statt erst beim naechsten periodischen Lauf: ein neu
  // geloggter Zyklus verschiebt sofort predictCycle()s naechsten
  // Periodenbeginn, die Erinnerung soll dem nicht hinterherhinken.
  try {
    syncCycleRemindersForUser(db.get(), viewer);
  } catch (err) {
    log.error('Error syncing cycle reminders after period change:', err.message);
  }

  res.status(201).json({ data: db.get().prepare('SELECT * FROM cycle_periods WHERE id = ?').get(result.lastInsertRowid) });
});

// PATCH /cycle/periods/:id
router.patch('/cycle/periods/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = db.get().prepare('SELECT * FROM cycle_periods WHERE id = ? AND user_id = ?').get(id, viewer);
  if (!existing) return res.status(404).json({ error: 'Period not found.', code: 404, reason: 'health_cycle_period_not_found' });

  const b = req.body || {};
  const fields = {};
  const checks = [];

  if (b.start_date !== undefined) { const r = v.date(b.start_date, 'start_date', true); checks.push(r); if (!r.error) fields.start_date = r.value; }
  if (b.end_date !== undefined)   { const r = v.date(b.end_date, 'end_date');           checks.push(r); if (!r.error) fields.end_date = r.value; }
  if (b.note !== undefined)       { const r = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false }); checks.push(r); if (!r.error) fields.note = r.value; }
  // null laesst die Sichtbarkeit stehen (Schema: `private`, `family` oder null).
  if (b.visibility) fields.visibility = b.visibility;

  const errors = v.collectErrors(checks);
  const nextStart = fields.start_date !== undefined ? fields.start_date : existing.start_date;
  const nextEnd   = fields.end_date   !== undefined ? fields.end_date   : existing.end_date;
  if (nextEnd && nextStart && nextEnd < nextStart) errors.push('end_date must not be before start_date.');
  if (errors.length) return badRequest(res, errors);

  applyUpdate('cycle_periods', id, fields);
  res.json({ data: db.get().prepare('SELECT * FROM cycle_periods WHERE id = ?').get(id) });
});

// DELETE /cycle/periods/:id
router.delete('/cycle/periods/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = db.get().prepare('SELECT id FROM cycle_periods WHERE id = ? AND user_id = ?').get(id, viewer);
  if (!existing) return res.status(404).json({ error: 'Period not found.', code: 404, reason: 'health_cycle_period_not_found' });

  db.get().prepare('DELETE FROM cycle_periods WHERE id = ?').run(id);
  res.status(204).end();
});

// ---- Tages-Logs (Upsert je Person/Tag) ----

// GET /cycle/logs?user_id=&from=&to=
/**
 * The rows of GET /cycle/logs; also read by GET /summary (summary.ts).
 * @param {number} viewer
 * @param {any} query
 */
export function listCycleLogs(viewer, query) {
  const personId = query.user_id ? parseInt(query.user_id, 10) : null;
  const clause   = visibilityClause('l', viewer, personId);
  const params   = [...clause.params];
  let sql = `SELECT l.* FROM cycle_day_logs l WHERE ${clause.sql}`;
  if (query.from) { sql += ' AND l.log_date >= ?'; params.push(String(query.from)); }
  if (query.to)   { sql += ' AND l.log_date <= ?'; params.push(String(query.to)); }
  sql += ' ORDER BY l.log_date DESC, l.id DESC';
  const database = db.get();
  const rows = database.prepare(sql).all(...params);
  // `symptoms`/`feelings` kommen aus je einer eigenen Tabelle (Migration 178
  // bzw. 211), nicht mehr aus den (nur noch historischen) Skalar-Spalten -
  // `SELECT l.*` liefert die alten Spalten zwar mit, der Überschreib unten
  // ersetzt `symptoms` in der Antwort und ergänzt `feelings`; `mood` bleibt
  // als reiner Altlast-Lesewert stehen (siehe Migration 211). Batch statt
  // einer Abfrage je Zeile (symptomsForLogs()/feelingsForLogs(), je ein
  // `IN (...)`).
  const symptomsByLog = symptomsForLogs(database, rows.map((row) => row.id));
  const feelingsByLog = feelingsForLogs(database, rows.map((row) => row.id));
  return rows.map((row) => {
    // Vier Felder sind hart privat: unabhängig von `visibility` nur für den
    // Eigentümer selbst sichtbar, auch wenn diese Zeile familienweit geteilt
    // ist - siehe Migration 210's Kommentar und docs/SPEC.md. Sex-Leben
    // (intimacy), Zyklusmonitor-Testergebnisse (lh_test, pregnancy_test) und
    // Zervixschleim (cervix_mucus) sind Dinge, die man teilt, indem man sie
    // ausdruecklich TEILT - nicht als Nebenwirkung davon, dass der restliche
    // Tag family-sichtbar ist.
    const { intimacy, cervix_mucus, lh_test, pregnancy_test, ...rest } = row;
    return {
      ...rest,
      symptoms: symptomsByLog.get(row.id),
      feelings: feelingsByLog.get(row.id),
      ...(row.user_id === viewer ? { intimacy, cervix_mucus, lh_test, pregnancy_test } : {}),
    };
  });
}

router.get('/cycle/logs', validateRequest(), (req, res) => {
  res.json({ data: listCycleLogs(viewerId(req), req.query) });
});

// POST /cycle/logs  (Upsert: ein Eintrag je user_id + log_date)
// Der Upsert ersetzt einen bestehenden Tag. Deshalb verlangt das Schema seit
// #2810 jedes Feld, das er ueberschreibt (flow, note, visibility, symptoms,
// basal_temp(_unit), cervix_mucus, lh_test, pregnancy_test, intimacy): bis
// v2.93 leerte ein fehlendes still den gespeicherten Wert. `feelings`/`mood`
// bleiben frei - fehlen beide, bleibt das Gespeicherte (siehe unten).
router.post('/cycle/logs', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const b = req.body || {};
  const logDate       = v.date(b.log_date, 'log_date', true);
  const note          = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false });
  const symptoms      = normalizeSymptomEntries(b.symptoms);
  const basalTemp     = validateBasalTemp(b.basal_temp, b.basal_temp_unit);
  // cervix_mucus, lh_test, pregnancy_test und intimacy: ein Wert der Liste,
  // `""` oder null (nicht angegeben) - das Schema (#2810); `""` wird NULL.
  const choice = (/** @type {unknown} */ value) => value || null;
  // Legacy `mood` (Einzelwert) wird, wenn `feelings` fehlt, als
  // Ein-Element-Liste behandelt - siehe normalizeFeelings(). Die
  // `mood`-Spalte selbst wird nur dann aktiv auf NULL gesetzt (und die
  // Gefuehls-Zeilen nur dann ersetzt), wenn der Request `feelings` oder das
  // alte Einzelfeld `mood` ueberhaupt als Schluessel enthaelt - also einen
  // dieser beiden Werte tatsaechlich ersetzen will. Ein Save, der nur Flow,
  // Notiz oder Temperatur aendert und keinen der beiden Schluessel mitschickt,
  // darf einen eingefrorenen Altwert in `mood` nicht zerstoeren (siehe
  // Review: sonst loescht JEDE unbeteiligte Aenderung an einem Tag mit
  // vor-migriertem Freitext-Mood diesen dauerhaft). `feelings: []` bleibt
  // dabei weiterhin massgeblich zum Leeren - der Schluessel ist ja vorhanden,
  // nur sein Wert ist leer (siehe normalizeFeelings()).
  const feelingsProvided = Object.prototype.hasOwnProperty.call(b, 'feelings')
    || Object.prototype.hasOwnProperty.call(b, 'mood');
  const feelings = feelingsProvided ? normalizeFeelings(b.feelings, b.mood) : { keys: null, error: null };

  // flow aus FLOW_VALUES, `""` oder null (nicht angegeben), visibility
  // `private`/`family` oder null: das Schema (#2810).
  const errors = v.collectErrors([logDate, note]);
  if (symptoms.length > MAX_SYMPTOMS_COUNT) errors.push(`symptoms may include at most ${MAX_SYMPTOMS_COUNT} entries.`);
  if (basalTemp.error) errors.push(basalTemp.error);
  if (feelings.error) errors.push(feelings.error);
  if (errors.length) return badRequest(res, errors);

  const database = db.get();
  // Log-Zeile, ihre Symptome und ihre Gefühle zusammen, sonst könnte ein
  // Absturz dazwischen eine Teilmenge ohne die andere zurücklassen.
  const dayLogId = withTx(database, () => {
    database.prepare(`
      INSERT INTO cycle_day_logs (
        user_id, log_date, flow, note, visibility, basal_temp, basal_temp_unit,
        cervix_mucus, lh_test, pregnancy_test, intimacy, mood
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      ON CONFLICT(user_id, log_date) DO UPDATE SET
        flow = excluded.flow, note = excluded.note, visibility = excluded.visibility,
        basal_temp = excluded.basal_temp, basal_temp_unit = excluded.basal_temp_unit,
        cervix_mucus = excluded.cervix_mucus, lh_test = excluded.lh_test,
        pregnancy_test = excluded.pregnancy_test, intimacy = excluded.intimacy
        ${feelingsProvided ? ', mood = NULL' : ''}
    `).run(
      viewer, logDate.value, b.flow || null, note.value, b.visibility || 'private',
      basalTemp.temp, basalTemp.unit,
      choice(b.cervix_mucus), choice(b.lh_test), choice(b.pregnancy_test), choice(b.intimacy),
    );
    const id = database.prepare('SELECT id FROM cycle_day_logs WHERE user_id = ? AND log_date = ?').get(viewer, logDate.value).id;
    replaceSymptoms(database, id, symptoms);
    if (feelingsProvided) replaceFeelings(database, id, feelings.keys);
    return id;
  });

  // Sofort wirksam statt erst beim naechsten periodischen Lauf: der
  // taegliche Eintrags-Hinweis (syncLogNudgeReminder) faellt weg, sobald
  // fuer heute ein Log existiert - ohne diesen Aufruf bliebe er bis zum
  // naechsten Sync-Durchgang stehen, obwohl die Frage schon beantwortet ist.
  try {
    syncCycleRemindersForUser(database, viewer);
  } catch (err) {
    log.error('Error syncing cycle reminders after log change:', err.message);
  }

  const row = database.prepare('SELECT * FROM cycle_day_logs WHERE id = ?').get(dayLogId);
  // POST ist immer der eigene Eintrag des Aufrufers (der Zyklus-Tab kennt
  // keine Betreuung, siehe Datei-Kopfkommentar) - `intimacy` braucht hier
  // deshalb keinen Eigentümer-Check wie bei GET.
  res.status(201).json({
    data: { ...row, symptoms: symptomsForLog(database, dayLogId), feelings: feelingsForLog(database, dayLogId) },
  });
});

// DELETE /cycle/logs/:id
router.delete('/cycle/logs/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const existing = db.get().prepare('SELECT id FROM cycle_day_logs WHERE id = ? AND user_id = ?').get(id, viewer);
  if (!existing) return res.status(404).json({ error: 'Day entry not found.', code: 404, reason: 'health_cycle_log_not_found' });

  db.get().prepare('DELETE FROM cycle_day_logs WHERE id = ?').run(id);
  res.status(204).end();
});

// ---- Einstellungen (nur eigene) ----

// Verhuetungsmethode: geschlossene Auswahl, NULL = nicht angegeben.
// Kein CHECK auf der Spalte (siehe Migration 212) - dieselbe Aufteilung wie
// ueberall sonst in diesem Modul. Die *hormonelle* Teilmenge (pill,
// hormonal_iud, implant, injection, patch, ring) schaltet clientseitig die
// Eisprung-/Fruchtbarkeitsvorhersage ab; Kupferspirale/Kondom/keine aendern
// daran nichts - das entscheidet public/shared/health-cycle.js, nicht diese
// Route. CONTRACEPTION_VALUES (aus CONTRACEPTION_TYPES abgeleitet) prueft das
// Schema vor der Route (#2810).

/** Voreinstellungen, falls die Person noch keine Zeile hat. */
function defaultCycleSettings(userId) {
  return {
    user_id: userId, cycle_length_avg: null, period_length_avg: null, luteal_length: 14, track_fertility: 1,
    pregnancy_mode: 0, pregnancy_due_date: null, default_visibility: 'private',
    remind_period_days_before: null, remind_log_daily: 0,
    contraception: null, perimenopause_mode: 0, show_pms: 1,
    notify_partner_user_id: null, notify_partner_days_before: null,
  };
}

// GET /cycle/settings  (immer die eigenen; Vorhersagen sind persönlich)
// `eligible_partners`: andere Haushaltsmitglieder, die die
// Partner-Auswahl unten tatsaechlich anzeigen darf - derselbe Praedikat wie der
// Sync (isEligibleCyclePartner()/eligibleCyclePartners() in cycle-reminders.js,
// EINE Regel statt einer zweiten Abschrift). Ohne dieses Feld muesste das
// Frontend raten, wer eine Meldung tatsaechlich bekaeme.
/**
 * The answer of GET /cycle/settings; also read by GET /summary (summary.ts).
 * @param {number} viewer
 */
export function readCycleSettings(viewer) {
  const database = db.get();
  const row = database.prepare('SELECT * FROM cycle_settings WHERE user_id = ?').get(viewer);
  return { ...(row || defaultCycleSettings(viewer)), eligible_partners: eligibleCyclePartners(database, viewer) };
}

router.get('/cycle/settings', validateRequest(), (req, res) => {
  res.json({ data: readCycleSettings(viewerId(req)) });
});

// PUT /cycle/settings
router.put('/cycle/settings', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const b = req.body || {};

  // Die Bereiche (ganze Zahlen aus CYCLE_SETTING_RANGES, health-fields.js, oder
  // null), die Schalter (true/false, 1/0) und default_visibility prueft das
  // Schema vor der Route (#2810). Ein PUT ersetzt die ganze Zeile (RFC 9110),
  // deshalb verlangt das Schema seit #2810 jedes der 14 Felder: bis v2.93 setzte
  // ein fehlendes still seinen Standard (luteal 14, Fruchtbarkeit an, PMS an,
  // der Rest aus/leer). Die Standards unten bleiben nur fuer `null`, wo das
  // Schema es annimmt (`luteal_length: null` heisst 14, `default_visibility:
  // null` heisst private).
  // remind_period_days_before: NULL = aus (Standard); sonst der Vorlauf in
  // Tagen vor dem vorhergesagten Periodenbeginn. Obergrenze wie luteal_length:
  // mehr Vorlauf als eine typische Lutealphase waere keine Vorwarnung mehr,
  // sondern Dauerlaerm.
  const track     = toBit(b.track_fertility);
  const pregnancy = toBit(b.pregnancy_mode);
  const dueDate   = v.date(b.pregnancy_due_date, 'pregnancy_due_date');
  const remindLogDaily   = toBit(b.remind_log_daily);
  // contraception: ein Wert von CONTRACEPTION_VALUES oder null - das Schema (#2810).
  const contraception    = b.contraception ?? null;
  const perimenopause    = toBit(b.perimenopause_mode);
  const showPms          = toBit(b.show_pms);

  // notify_partner_user_id: muss in der eligible_partners-Menge stehen, die
  // GET /cycle/settings dem Frontend liefert - derselbe Praedikat
  // (isEligibleCyclePartner(), cycle-reminders.js), damit die Route niemanden
  // annimmt, den die Auswahlliste gar nicht erst zeigt. Darf ausserdem nicht
  // die aufrufende Person selbst sein: der Eigentuemer veroeffentlicht, eine
  // Benachrichtigung an sich selbst waere sinnlos. `null` loescht; fehlen
  // darf das Feld seit #2810 nicht mehr (Voll-Ersetzen, siehe oben).
  let notifyPartnerUserId = null;
  let notifyPartnerError = null;
  if (b.notify_partner_user_id !== undefined && b.notify_partner_user_id !== null && b.notify_partner_user_id !== '') {
    // Striktes Parsen wie intInRange() oben statt parseInt(): parseInt('12abc', 10)
    // liest still den führenden Ziffernteil und liefert 12 zurück, statt den
    // Wert als Ganzes abzulehnen - ein vertipptes/manipuliertes Feld würde so
    // stillschweigend auf eine andere, zufällig gültige Person zeigen.
    const n = Number(b.notify_partner_user_id);
    const candidate = Number.isInteger(n) ? n : NaN;
    if (!candidate) {
      notifyPartnerError = 'notify_partner_user_id must be a valid user id.';
    } else if (candidate === viewer) {
      notifyPartnerError = 'notify_partner_user_id must not be the caller themselves.';
    } else if (!isEligibleCyclePartner(db.get(), candidate)) {
      notifyPartnerError = 'notify_partner_user_id must be an eligible household member (health module access, not a child).';
    } else {
      notifyPartnerUserId = candidate;
    }
  }

  const errors = v.collectErrors([dueDate]);
  if (notifyPartnerError) errors.push(notifyPartnerError);
  if (errors.length) return badRequest(res, errors);

  db.get().prepare(`
    INSERT INTO cycle_settings (
      user_id, cycle_length_avg, period_length_avg, luteal_length, track_fertility, pregnancy_mode,
      pregnancy_due_date, default_visibility, remind_period_days_before, remind_log_daily,
      contraception, perimenopause_mode, show_pms, notify_partner_user_id, notify_partner_days_before
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      cycle_length_avg = excluded.cycle_length_avg,
      period_length_avg = excluded.period_length_avg,
      luteal_length = excluded.luteal_length,
      track_fertility = excluded.track_fertility,
      pregnancy_mode = excluded.pregnancy_mode,
      pregnancy_due_date = excluded.pregnancy_due_date,
      default_visibility = excluded.default_visibility,
      remind_period_days_before = excluded.remind_period_days_before,
      remind_log_daily = excluded.remind_log_daily,
      contraception = excluded.contraception,
      perimenopause_mode = excluded.perimenopause_mode,
      show_pms = excluded.show_pms,
      notify_partner_user_id = excluded.notify_partner_user_id,
      notify_partner_days_before = excluded.notify_partner_days_before
  `).run(viewer, b.cycle_length_avg ?? null, b.period_length_avg ?? null, b.luteal_length ?? 14,
         track === undefined ? 1 : track,
         pregnancy === undefined ? 0 : pregnancy,
         dueDate.value,
         b.default_visibility || 'private',
         b.remind_period_days_before ?? null,
         remindLogDaily === undefined ? 0 : remindLogDaily,
         contraception,
         perimenopause === undefined ? 0 : perimenopause,
         showPms === undefined ? 1 : showPms,
         notifyPartnerUserId,
         b.notify_partner_days_before ?? null);

  // Sofort wirksam statt erst beim naechsten periodischen Lauf - gleiche
  // Erwartung wie ueberall sonst (server/routes/schedule-preferences.js).
  try {
    syncCycleRemindersForUser(db.get(), viewer);
  } catch (err) {
    log.error('Error syncing cycle reminders after settings change:', err.message);
  }

  // eligible_partners auch hier mitschicken (gleiche Hilfsfunktion wie GET) -
  // sonst baut das Frontend nach diesem Save die Partner-Auswahl aus einer
  // leeren Liste neu auf und der naechste Save wuerde einen echten Partner
  // stillschweigend loeschen.
  const database = db.get();
  res.json({
    data: {
      ...database.prepare('SELECT * FROM cycle_settings WHERE user_id = ?').get(viewer),
      eligible_partners: eligibleCyclePartners(database, viewer),
    },
  });
});

// PATCH /cycle/visibility  — Bulk: setzt ALLE eigenen Zyklus-Einträge (Perioden +
// Tageslogs) auf eine Sichtbarkeit. Betrifft ausschließlich user_id = viewer;
// fremde Einträge bleiben unberührt. Ein Transaktions-Wrapper hält Perioden und
// Logs konsistent (entweder beide oder keine).
router.patch('/cycle/visibility', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  // Pflicht, `private` oder `family`: das Schema (#2810).
  const visibility = req.body.visibility;

  const database = db.get();
  const applyBulk = (value) => withTx(database, () => {
    const p = database.prepare('UPDATE cycle_periods  SET visibility = ? WHERE user_id = ?').run(value, viewer);
    const l = database.prepare('UPDATE cycle_day_logs SET visibility = ? WHERE user_id = ?').run(value, viewer);
    return { periods: p.changes, logs: l.changes };
  });
  res.json({ data: applyBulk(visibility) });
});

// GET /export/cycle?user_id=&from=&to=  (Perioden-Historie als CSV, chronologisch)
router.get('/export/cycle', validateRequest(), (req, res) => {
  const viewer   = viewerId(req);
  const personId = req.query.user_id ? parseInt(req.query.user_id, 10) : null;
  const clause   = visibilityClause('p', viewer, personId);
  const { from, to } = exportRange(req);
  const params = [...clause.params];
  let sql = `SELECT p.* FROM cycle_periods p WHERE ${clause.sql}`;
  if (from) { sql += ' AND p.start_date >= ?'; params.push(from); }
  if (to)   { sql += ' AND p.start_date <= ?'; params.push(to); }
  sql += ' ORDER BY p.start_date ASC, p.id ASC';

  const rows = db.get().prepare(sql).all(...params);
  sendCsv(res, exportFilename('cycle', from, to), cycleToCsv(rows));
});

// ---- Perioden-Historie-Import ----
// Wer von Flo/Clue/Papier umzieht, hat seine Historie meist als CSV - dieselbe
// Spaltenreihenfolge wie der eigene Export (CYCLE_HEADER, health-export.js:
// start_date zuerst, end_date zweitens), damit ein Export dieser App selbst
// klaglos re-importierbar ist. Zusaetzliche Spalten (period_length_days,
// cycle_length_days, note, visibility) werden absichtlich ignoriert - sie
// sind beim Export abgeleitet bzw. gehoeren zu einer einzelnen Periode, nicht
// zu diesem Massenimport.

const IMPORT_MAX_BYTES = 100 * 1024; // 100 KB
const IMPORT_MAX_ROWS = 500; // Datenzeilen, ohne Kopfzeile
const IMPORT_MAX_ERRORS = 10; // nur die ersten zehn Fehler in der Antwort, nicht alle

/**
 * Trennzeichen erkennen: ein deutscher Excel-Export trennt mit Semikolon
 * (das Komma ist dort das Dezimaltrennzeichen), ein Export dieser App selbst
 * (health-export.js#toCsv) mit Komma. Ausgezaehlt an der ersten Zeile statt
 * fest auf eines der beiden gesetzt, sonst waere die Haelfte der beiden
 * angekuendigten Formate gar nicht lesbar.
 */
function detectCsvDelimiter(firstLine) {
  const semicolons = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  return semicolons > commas ? ';' : ',';
}

/**
 * Zerlegt eine CSV-Zeile in Zellen - schlanke RFC4180-Untermenge (Anfuehrungs-
 * zeichen quoten, doppelte Anfuehrungszeichen escapen), reicht fuer die zwei
 * schlichten Datumsspalten, die dieser Import wirklich liest.
 */
function splitCsvLine(line, delimiter) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else { inQuotes = false; }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}

/**
 * Datum eines Import-Feldes normalisieren: YYYY-MM-DD bleibt, wie es ist;
 * DD.MM.YYYY (deutscher Excel-Export, wie schon beim Trennzeichen) wird
 * umgestellt. Alles andere ist kein Datum, das dieser Import kennt.
 * @returns {string|null}
 */
function normalizeImportDate(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
}

// POST /cycle/import  (Perioden-Historie aus CSV)
// Body: { csv: string }. Alles-oder-nichts: eine einzige ungueltige Zeile
// verwirft den gesamten Import (Transaktion), mit einer Fehlerliste (max.
// IMPORT_MAX_ERRORS Eintraege) statt eines pauschalen Fehlertexts - passend
// zum bestehenden Import-Grundsatz dieser App (siehe z. B. den ICS-Import,
// calendar/subscriptions.js): entweder der Nutzer bekommt genau das, was die
// Datei versprach, oder gar nichts, nie eine stille Teilmenge.
router.post('/cycle/import', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  // Pflicht und Text prueft das Schema (#2810). Die Typpruefung bleibt hier
  // trotzdem: die Zeilen-Schleife unten (splitCsvLine) laeuft ueber den Wert,
  // und die Senke prueft selbst, was sie zerlegt.
  const csv = req.body?.csv;
  if (typeof csv !== 'string' || !csv.trim()) {
    return badRequest(res, ['csv is required.']);
  }
  if (Buffer.byteLength(csv, 'utf8') > IMPORT_MAX_BYTES) {
    // Was ein Nutzer mit seiner Datei erreicht, nennt seinen Fall (#1909),
    // die Grenze steht als Zahl in `params` - den Satz baut die App.
    return res.status(400).json({
      error: `csv must be at most ${IMPORT_MAX_BYTES} bytes.`, code: 400,
      reason: 'health_cycle_import_too_large', params: { limit_kb: IMPORT_MAX_BYTES / 1024 },
    });
  }

  const lines = csv.split(/\r\n|\r|\n/).filter((line) => line.trim() !== '');
  if (!lines.length) return badRequest(res, ['csv contains no rows.']);

  const delimiter = detectCsvDelimiter(lines[0]);
  // Kopfzeilen-tolerant: eine erste Zelle "start_date" (Gross-/Kleinschreibung
  // egal) wird als Kopfzeile erkannt und uebersprungen - der eigene Export
  // (CYCLE_HEADER) traegt genau diesen Namen an erster Stelle.
  const firstCells = splitCsvLine(lines[0], delimiter);
  const hasHeader = String(firstCells[0] || '').toLowerCase() === 'start_date';
  const dataLines = hasHeader ? lines.slice(1) : lines;

  if (!dataLines.length) {
    return res.status(400).json({ error: 'csv contains no data rows.', code: 400, reason: 'health_cycle_import_no_rows' });
  }
  if (dataLines.length > IMPORT_MAX_ROWS) {
    return res.status(400).json({
      error: `csv may contain at most ${IMPORT_MAX_ROWS} data rows.`, code: 400,
      reason: 'health_cycle_import_too_many_rows', params: { limit: IMPORT_MAX_ROWS },
    });
  }

  const parsedRows = [];
  const rowErrors = [];
  dataLines.forEach((line, i) => {
    const rowNum = i + 1;
    const cells = splitCsvLine(line, delimiter);
    const rawStart = cells[0];
    const rawEnd = cells[1];

    const startDate = normalizeImportDate(rawStart);
    if (!startDate) {
      rowErrors.push(`Row ${rowNum}: start_date "${rawStart || ''}" is not a valid date (expected YYYY-MM-DD or DD.MM.YYYY).`);
      return;
    }
    // v.date() prueft zusaetzlich Kalendergueltigkeit (kein 2026-02-30) -
    // dieselbe Pruefung wie POST /cycle/periods, kein zweiter Massstab hier.
    if (v.date(startDate, 'start_date', true).error) {
      rowErrors.push(`Row ${rowNum}: start_date "${rawStart}" is not a valid calendar date.`);
      return;
    }

    let endDate = null;
    if (rawEnd && String(rawEnd).trim()) {
      endDate = normalizeImportDate(rawEnd);
      if (!endDate || v.date(endDate, 'end_date').error) {
        rowErrors.push(`Row ${rowNum}: end_date "${rawEnd}" is not a valid date (expected YYYY-MM-DD or DD.MM.YYYY).`);
        return;
      }
      if (endDate < startDate) {
        rowErrors.push(`Row ${rowNum}: end_date must not be before start_date.`);
        return;
      }
    }

    parsedRows.push({ startDate, endDate });
  });

  if (rowErrors.length) {
    return res.status(400).json({
      error: 'CSV contains invalid rows; nothing was imported.',
      code: 400,
      errors: rowErrors.slice(0, IMPORT_MAX_ERRORS),
    });
  }

  const database = db.get();
  const cycleSettingsRow = database.prepare('SELECT default_visibility FROM cycle_settings WHERE user_id = ?').get(viewer);
  const visibility = cycleSettingsRow?.default_visibility || 'private';

  // Duplikat-Regel: eine Zeile, deren start_date einer bereits vorhandenen
  // Periode DIESES Nutzers entspricht, wird ÜBERSPRUNGEN (gezählt), nicht
  // als Fehler behandelt - Ueberlappungen darueber hinaus sind erlaubt
  // (weiche Warnung, keine Ablehnung; dieselbe Haltung wie beim manuellen
  // Eintragen, das Ueberlappungen ebenfalls nicht prueft). Zwei Zeilen der
  // Importdatei mit demselben start_date treffen dieselbe Regel: die erste
  // zaehlt, jede weitere gilt als "schon vorhanden" und wird ebenfalls
  // uebersprungen.
  const { imported, skipped } = withTx(database, () => {
    const existingStarts = new Set(
      database.prepare('SELECT start_date FROM cycle_periods WHERE user_id = ?').all(viewer).map((r) => r.start_date)
    );
    const insert = database.prepare(
      'INSERT INTO cycle_periods (user_id, start_date, end_date, visibility) VALUES (?, ?, ?, ?)'
    );
    let importedCount = 0;
    let skippedCount = 0;
    for (const row of parsedRows) {
      if (existingStarts.has(row.startDate)) { skippedCount++; continue; }
      insert.run(viewer, row.startDate, row.endDate, visibility);
      existingStarts.add(row.startDate);
      importedCount++;
    }
    return { imported: importedCount, skipped: skippedCount };
  });

  // Sofort wirksam statt erst beim naechsten periodischen Lauf - gleiche
  // Erwartung wie nach jeder anderen Aenderung an cycle_periods in dieser
  // Datei (POST/PATCH/DELETE oben): ein Import verschiebt predictCycle()s
  // naechsten Periodenbeginn sofort.
  try {
    syncCycleRemindersForUser(database, viewer);
  } catch (err) {
    log.error('Error syncing cycle reminders after import:', err.message);
  }

  res.status(201).json({ data: { imported, skipped, errors: [] } });
});

export default router;
