/**
 * Module: Housekeeping - decay tasks
 * Purpose: decay tasks (the upkeep list with urgency). registerDecayTaskRoutes is called
 *          by index.ts on the one router.
 */

import * as db from '../../db.js';
import { collectErrors, datetime, num, str, id as validateId, MAX_SHORT, MAX_TITLE } from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { householdTimeZone } from '../../utils/timezone.js';
import { userId, nowIso, publicDecayTask } from './core.ts';

export function registerDecayTaskRoutes(router: any) {
  router.get('/decay-tasks', validateRequest(), (_req: any, res: any) => {
    const rows = db.get().prepare('SELECT * FROM housekeeping_decay_tasks ORDER BY area COLLATE NOCASE, name COLLATE NOCASE').all();
    const tz = householdTimeZone(db.get());
    const tasks = rows
      .map((row: any) => publicDecayTask(row, tz))
      .sort((a: any, b: any) => {
        const rank: Record<string, number> = { overdue: 0, today: 1, ok: 2 };
        const rankDiff = rank[a.urgency_status] - rank[b.urgency_status];
        if (rankDiff !== 0) return rankDiff;
        return (b.urgency ?? 9999) - (a.urgency ?? 9999);
      });
    res.json({ data: tasks });
  });

  router.post('/decay-tasks', validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'name', { max: MAX_TITLE });
    const vArea = str(req.body.area, 'area', { max: MAX_SHORT });
    // `frequency_days`: a required whole number of at least 1 (schema, #2810).
    const frequencyDays = req.body.frequency_days;
    // Ein `Z` oder Offset wird der UTC-Instant, den auch `/complete` schreibt
    // (#1364), statt seine Ziffern als Wanduhrzeit zu behalten.
    const vCompleted = datetime(req.body.last_completed, 'last_completed', false, { to: 'instant' });
    const errors = collectErrors([vName, vArea, vCompleted]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    const result = db.get().prepare(`
      INSERT INTO housekeeping_decay_tasks (name, area, frequency_days, last_completed, created_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(vName.value, vArea.value, frequencyDays, vCompleted.value, userId(req));
    const row = db.get().prepare('SELECT * FROM housekeeping_decay_tasks WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json({ data: publicDecayTask(row, householdTimeZone(db.get())) });
  });

  router.patch('/decay-tasks/:taskId', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.taskId, 'taskId');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const existing = db.get().prepare('SELECT * FROM housekeeping_decay_tasks WHERE id = ?').get(vId.value);
    if (!existing) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'housekeeping_task_not_found' });

    const vName = req.body.name !== undefined ? str(req.body.name, 'name', { max: MAX_TITLE }) : { value: existing.name, error: null };
    const vArea = req.body.area !== undefined ? str(req.body.area, 'area', { max: MAX_SHORT }) : { value: existing.area, error: null };
    const vFrequency = req.body.frequency_days !== undefined ? num(req.body.frequency_days, 'frequency_days', { required: true }) : { value: existing.frequency_days, error: null };
    const vCompleted = req.body.last_completed !== undefined ? datetime(req.body.last_completed, 'last_completed', false, { to: 'instant' }) : { value: existing.last_completed, error: null };
    const errors = collectErrors([vName, vArea, vFrequency, vCompleted]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    if (!Number.isInteger(Number(vFrequency.value)) || Number(vFrequency.value) < 1) {
      return res.status(400).json({ error: 'frequency_days must be a positive integer.', code: 400 });
    }

    db.get().prepare(`
      UPDATE housekeeping_decay_tasks
      SET name = ?, area = ?, frequency_days = ?, last_completed = ?
      WHERE id = ?
    `).run(vName.value, vArea.value, Number(vFrequency.value), vCompleted.value, vId.value);
    const row = db.get().prepare('SELECT * FROM housekeeping_decay_tasks WHERE id = ?').get(vId.value);
    res.json({ data: publicDecayTask(row, householdTimeZone(db.get())) });
  });

  router.post('/decay-tasks/:taskId/complete', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.taskId, 'taskId');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const existing = db.get().prepare('SELECT * FROM housekeeping_decay_tasks WHERE id = ?').get(vId.value);
    if (!existing) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'housekeeping_task_not_found' });

    db.get().prepare('UPDATE housekeeping_decay_tasks SET last_completed = ? WHERE id = ?').run(nowIso(), vId.value);
    const row = db.get().prepare('SELECT * FROM housekeeping_decay_tasks WHERE id = ?').get(vId.value);
    res.json({ data: publicDecayTask(row, householdTimeZone(db.get())) });
  });

  router.delete('/decay-tasks/:taskId', validateRequest(), (req: any, res: any) => {
    const vId = validateId(req.params.taskId, 'taskId');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const result = db.get().prepare('DELETE FROM housekeeping_decay_tasks WHERE id = ?').run(vId.value);
    if (result.changes === 0) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'housekeeping_task_not_found' });
    res.json({ data: null });
  });
}
