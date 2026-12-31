/**
 * Modul: Gesundheit (Health) - Vitalwerte
 * Zweck: REST-API für Vitalwerte (health_vitals): Liste, Anlage, Teil-Update, Löschung.
 */

import express from 'express';
import * as db from '../../db.js';
import * as v from '../../api/formats.ts';
import { defaultVisibilityFor, vitalScopeKey } from './visibility-defaults.js';
import {
  vitalLimitError, refuseImpossibleVital, vitalLimitRefusal,
  vitalUnitError, refuseVitalUnit, vitalUnitRefusal, sendVitalRefusal, isVitalType, VITAL_TYPE_ERROR,
} from './vital-limits.js';
import {
  MAX_UNIT,
  viewerId, pathId, applyUpdate, badRequest,
  resolveOwner, wallClockInput, importRecords,
} from './helpers.js';
import { answerFeed, wantsFeed } from './change-feed.js';
import { careAwareClause, writableClause } from '../../authorize/index.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { MAX_TYPE } from '../../services/health-fields.js';

const router = express.Router();

/**
 * The checks of one new measurement, for the single create and the import.
 * @param {any} b
 */
function prepareVital(b) {
  const unit       = v.str(b.unit, 'unit', { max: MAX_UNIT, required: false });
  const measuredAt = v.datetime(b.measured_at, 'measured_at', true, wallClockInput());
  const note       = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false });
  // Messart, Zahlen und Sichtbarkeit prueft das Schema vor der Route (#2810,
  // #2429): ein Typ der Liste, eine Zahl oder null, `private`/`family` oder null.
  const type       = b.type;
  const valueNum   = b.value_num ?? null;
  const valueNum2  = b.value_num2 ?? null;
  const valueNum3  = b.value_num3 ?? null;

  const errors = v.collectErrors([unit, measuredAt, note]);
  if (errors.length) return { refusal: { error: errors.join(' ') } };

  const accepted = vitalUnitError({ type, unit: unit.value });
  if (accepted) return { refusal: vitalUnitRefusal(accepted) };

  // Unmoegliches gar nicht erst speichern (Critique R19, vital-limits.js).
  const measurement = {
    type, unit: unit.value,
    value_num: valueNum, value_num2: valueNum2, value_num3: valueNum3,
  };
  const impossible = vitalLimitError(measurement);
  if (impossible) return { refusal: vitalLimitRefusal(impossible, measurement) };

  return { values: { ...measurement, measured_at: measuredAt.value, note: note.value, visibility: b.visibility } };
}

/**
 * @param {any} database
 * @param {number} ownerId
 * @param {any} m - `values` of prepareVital(), from the import with its external identity
 * @returns {number} the new row id
 */
function insertVital(database, ownerId, m) {
  return Number(database.prepare(`
    INSERT INTO health_vitals (user_id, type, value_num, value_num2, value_num3, unit, measured_at, note, visibility,
                               external_source, external_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(ownerId, m.type, m.value_num, m.value_num2, m.value_num3,
         m.unit, m.measured_at, m.note,
         // Fehlt das Feld, gilt die Wahl des EIGENTUEMERS fuer diese Metrik
         // (#958) - nicht die der erfassenden Person: die Zeile gehoert ihm.
         m.visibility || defaultVisibilityFor(database, ownerId, vitalScopeKey(m.type)),
         m.external_source ?? null, m.external_id ?? null).lastInsertRowid);
}

/**
 * The vitals a viewer may read, newest first - the one read of this table's list.
 *
 * With `latest` the answer no longer grows with the history: it holds the
 * `latest` newest readings of every type, plus the readings between `from` and
 * `to` when one of them is given, and `unit_counts` over ALL readings of the
 * filter (the page shows the unit used most). Every query carries the same
 * visibility clause, so neither a row nor a count tells more than the list.
 * Also read by GET /summary (summary.ts).
 *
 * @param {number} viewer
 * @param {{ user_id?: any, type?: unknown, from?: unknown, to?: unknown, latest?: unknown }} query  as GET /vitals takes it
 * @returns {{ data: any[], unit_counts?: any[] }}
 */
export function listVitals(viewer, { user_id, type, from, to, latest }) {
  const personId = user_id ? parseInt(user_id, 10) : null;
  const clause = careAwareClause('v', viewer, personId);
  let where = clause.sql;
  const params = [...clause.params];
  if (type) { where += ' AND v.type = ?'; params.push(String(type)); }

  const rows = (/** @type {string} */ extra, /** @type {unknown[]} */ extraParams, tail = '') => db.get()
    .prepare(`SELECT v.* FROM health_vitals v WHERE ${where}${extra} ORDER BY v.measured_at DESC, v.id DESC${tail}`)
    .all(...params, ...extraParams);
  let between = '';
  const bounds = [];
  if (from) { between += ' AND v.measured_at >= ?'; bounds.push(String(from)); }
  if (to)   { between += ' AND v.measured_at <= ?'; bounds.push(String(to)); }
  if (!latest) return { data: rows(between, bounds) };
  const newest = Number(latest);

  /** @type {any[]} */
  const unitCounts = db.get()
    .prepare(`SELECT v.type, v.unit, COUNT(*) AS count FROM health_vitals v WHERE ${where} GROUP BY v.type, v.unit`)
    .all(...params);
  /** @type {any[]} */
  const found = between ? rows(between, bounds) : [];
  for (const t of new Set(unitCounts.map((u) => u.type))) {
    found.push(...rows(' AND v.type = ?', [t, newest], ' LIMIT ?'));
  }
  // One row can be both new and in the period; the order stays the list's.
  const data = [...new Map(found.map((row) => [row.id, row])).values()].sort((a, b) => (
    a.measured_at === b.measured_at ? b.id - a.id : (a.measured_at < b.measured_at ? 1 : -1)
  ));
  return { data, unit_counts: unitCounts };
}

// GET /vitals?user_id=&type=&from=&to=&latest=
// GET /vitals?user_id=&updated_since=|cursor=&limit=  (change feed, #1002)
router.get('/vitals', validateRequest(), (req, res) => {
  if (wantsFeed(req)) return answerFeed(req, res, 'vital');
  res.json(listVitals(viewerId(req), req.query));
});

// POST /vitals
router.post('/vitals', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const { values, refusal } = prepareVital(req.body || {});
  if (refusal) return sendVitalRefusal(res, refusal);

  // Optionales user_id: eine betreuende Person trägt für die betreute ein (#584).
  const owner = resolveOwner(req, viewer);
  if (owner.error) return res.status(owner.status).json({ error: owner.error, code: owner.status });

  const id = insertVital(db.get(), owner.ownerId, values);
  const row = db.get().prepare('SELECT * FROM health_vitals WHERE id = ?').get(id);
  res.status(201).json({ data: row });
});

// POST /vitals/import (#4155)
router.post('/vitals/import', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  importRecords(req, res, { table: 'health_vitals', prepare: prepareVital, insert: insertVital });
});

// PATCH /vitals/:id
router.patch('/vitals/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const w = writableClause('', viewer);
  const existing = db.get().prepare(`SELECT * FROM health_vitals WHERE id = ? AND ${w.sql}`).get(id, ...w.params);
  if (!existing) return res.status(404).json({ error: 'Measurement not found.', code: 404, reason: 'health_vital_not_found' });

  const b = req.body || {};
  const fields = {};
  const checks = [];

  if (b.type !== undefined)        { const r = v.str(b.type, 'type', { max: MAX_TYPE });               checks.push(r); if (!r.error) fields.type = r.value; }
  if (b.value_num !== undefined)   fields.value_num = b.value_num;
  if (b.value_num2 !== undefined)  fields.value_num2 = b.value_num2;
  if (b.value_num3 !== undefined)  fields.value_num3 = b.value_num3;
  if (b.unit !== undefined)        { const r = v.str(b.unit, 'unit', { max: MAX_UNIT, required: false }); checks.push(r); if (!r.error) fields.unit = r.value; }
  if (b.measured_at !== undefined) { const r = v.datetime(b.measured_at, 'measured_at', true, wallClockInput()); checks.push(r); if (!r.error) fields.measured_at = r.value; }
  if (b.note !== undefined)        { const r = v.str(b.note, 'note', { max: v.MAX_TEXT, required: false }); checks.push(r); if (!r.error) fields.note = r.value; }
  // null laesst die Sichtbarkeit stehen.
  if (b.visibility)                fields.visibility = b.visibility;

  const errors = v.collectErrors(checks);
  if (errors.length) return badRequest(res, errors);

  // Bestand bleibt bearbeitbar (#2375): Typ (#2429) und Einheit zaehlen nur,
  // wenn dieser Aufruf sie aendert, die Grenzen nur, wenn er die Messung
  // aendert. Eine Altzeile in "furlong" oder mit 9.000.000 g nimmt so weiter
  // eine Notiz an, auch wenn der Dialog alle Werte unveraendert mitschickt.
  const next = { ...existing, ...fields };
  const changed = (key) => next[key] !== existing[key];
  if (changed('type') && !isVitalType(next.type)) return badRequest(res, [VITAL_TYPE_ERROR]);
  if (changed('unit') || changed('type')) {
    const accepted = vitalUnitError(next);
    if (accepted) return refuseVitalUnit(res, accepted);
  }

  // Geprueft wird die Messung, wie sie NACH dem Speichern stuende: eine
  // Diastole, die einzeln ueber die Systole gehoben wird, ist derselbe Fehler.
  if (['type', 'unit', 'value_num', 'value_num2', 'value_num3'].some(changed)) {
    const impossible = vitalLimitError(next);
    if (impossible) return refuseImpossibleVital(res, impossible, next);
  }

  applyUpdate('health_vitals', id, fields);
  res.json({ data: db.get().prepare('SELECT * FROM health_vitals WHERE id = ?').get(id) });
});

// DELETE /vitals/:id
router.delete('/vitals/:id', validateRequest(), (req, res) => {
  const viewer = viewerId(req);
  const id = pathId(req);
  if (!id) return res.status(400).json({ error: 'Invalid id.', code: 400 });

  const w = writableClause('', viewer);
  const existing = db.get().prepare(`SELECT id FROM health_vitals WHERE id = ? AND ${w.sql}`).get(id, ...w.params);
  if (!existing) return res.status(404).json({ error: 'Measurement not found.', code: 404, reason: 'health_vital_not_found' });

  db.get().prepare('DELETE FROM health_vitals WHERE id = ?').run(id);
  res.status(204).end();
});

export default router;
