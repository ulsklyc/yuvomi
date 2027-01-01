/**
 * Module: Tasks (routine areas)
 * Purpose: CRUD and reorder routes for household routine areas (#2400).
 *          Registered before dynamic /:id routes in tasks/index.ts.
 *          Deleting an area keeps all its tasks with area_id = NULL.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as v from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { pathId } from './core.ts';

const NOT_FOUND = { error: 'Routine area not found.', code: 404, reason: 'routine_area_not_found' };
const EXISTS = { error: 'Routine area already exists.', code: 409, reason: 'routine_area_exists' };

/** A name as it is stored: one space between words, composed characters. */
function tidyName(name: string): string {
  return name.normalize('NFC').replace(/\s+/g, ' ');
}

/**
 * True when another area already has this name, whatever its case. Compared in
 * JS: SQLite's NOCASE folds ASCII only.
 */
function nameTaken(name: string, ownId = 0): boolean {
  const key = name.toLowerCase();
  return loadRoutineAreas().some((area: any) => area.id !== ownId && area.name.toLowerCase() === key);
}

/** All household routine areas in display order. */
function loadRoutineAreas() {
  return db.get().prepare(
    'SELECT id, name, sort_order, created_at FROM routine_areas ORDER BY sort_order ASC, id ASC'
  ).all();
}

export function registerRoutineAreaRoutes(router: any) {
  // GET /api/v1/tasks/routine-areas -> { data: RoutineArea[] }
  router.get('/routine-areas', validateRequest(), (_req: any, res: any) => {
    res.json({ data: loadRoutineAreas() });
  });

  // POST /api/v1/tasks/routine-areas  Body: { name } -> { data: RoutineArea }
  router.post('/routine-areas', validateRequest(), (req: any, res: any) => {
    const vName = v.str(req.body.name, 'name', { max: v.MAX_SHORT });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const name = tidyName(vName.value!);
    if (nameTaken(name)) return res.status(409).json(EXISTS);

    const maxOrder = db.get().prepare(
      'SELECT COALESCE(MAX(sort_order), -1) AS m FROM routine_areas'
    ).get().m;
    const result = db.get().prepare(
      'INSERT INTO routine_areas (name, sort_order) VALUES (?, ?)'
    ).run(name, maxOrder + 1);

    const area = db.get().prepare(
      'SELECT id, name, sort_order, created_at FROM routine_areas WHERE id = ?'
    ).get(result.lastInsertRowid);
    res.status(201).json({ data: area });
  });

  // PATCH /api/v1/tasks/routine-areas/reorder  Body: { order: number[] }
  router.patch('/routine-areas/reorder', validateRequest(), (req: any, res: any) => {
    const order = Array.isArray(req.body.order) ? req.body.order : [];
    const update = db.get().prepare('UPDATE routine_areas SET sort_order = ? WHERE id = ?');
    withTx(db.get(), () => {
      order.forEach((id: number, idx: number) => update.run(idx, id));
    });
    res.json({ data: loadRoutineAreas() });
  });

  // PUT /api/v1/tasks/routine-areas/:id  Body: { name } -> { data: RoutineArea }
  router.put('/routine-areas/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    const area = db.get().prepare('SELECT id, name, sort_order, created_at FROM routine_areas WHERE id = ?').get(id);
    if (!area) return res.status(404).json(NOT_FOUND);

    const vName = v.str(req.body.name, 'name', { max: v.MAX_SHORT });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const name = tidyName(vName.value!);
    if (nameTaken(name, id)) return res.status(409).json(EXISTS);

    db.get().prepare('UPDATE routine_areas SET name = ? WHERE id = ?').run(name, id);
    const updated = db.get().prepare(
      'SELECT id, name, sort_order, created_at FROM routine_areas WHERE id = ?'
    ).get(id);
    res.json({ data: updated });
  });

  // DELETE /api/v1/tasks/routine-areas/:id -> 204 (tasks keep existing, area_id becomes NULL)
  router.delete('/routine-areas/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    const area = db.get().prepare('SELECT id FROM routine_areas WHERE id = ?').get(id);
    if (!area) return res.status(404).json(NOT_FOUND);

    db.get().prepare('DELETE FROM routine_areas WHERE id = ?').run(id);
    res.status(204).end();
  });
}
