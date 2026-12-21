/**
 * Module: Tasks (tap link)
 * Purpose: GET /tap/:id and GET /:id/tap-link (#1712). Both only read: the tick
 *          behind a tap link is the ordinary PATCH /:id/status with its CSRF
 *          check, after a person has confirmed it.
 */

import * as db from '../../db.js';
import { taskReader, taskVisibleWhere } from '../../authorize/index.ts';
import type { TaskReader } from '../../authorize/index.ts';
import { seriesOfTask } from '../../services/rewards.js';
import { qrToDataUrl } from '../../utils/qrcode.js';
import { householdTimeZone, todayKey, utcToWall } from '../../utils/timezone.js';
import { validateRequest } from '../../api/validate-request.ts';
import { pathId, findReadableTask } from './core.ts';

const NOT_FOUND = { error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' };

/**
 * Every top-level occurrence behind a link id that this reader may see. The id is
 * a task's own id or the series id (the first occurrence, which may be deleted by
 * now); rows from before the series id column are reached through
 * recurrence_origin_id.
 */
function visibleOccurrences(id: number, reader: TaskReader): any[] {
  return db.get().prepare(`
    WITH RECURSIVE chain(id) AS (
      SELECT id FROM tasks WHERE id = @id OR recurrence_series_id = @id
      UNION
      SELECT n.id FROM tasks n JOIN chain c ON n.recurrence_origin_id = c.id
    )
    SELECT t.id, t.status, t.archived_at FROM tasks t
    WHERE t.id IN (SELECT id FROM chain) AND t.parent_task_id IS NULL
      AND ${taskVisibleWhere(reader, 't')}
    ORDER BY t.due_date IS NULL, t.due_date, t.id
  `).all({ id, me: reader.userId });
}

/** Was one of these occurrences ticked off on the household's current day? */
function tickedOffToday(ids: number[]): boolean {
  const last = db.get().prepare(`
    SELECT MAX(completed_at) AS at FROM task_completions
    WHERE task_id IN (SELECT value FROM json_each(?))
  `).get(JSON.stringify(ids))?.at;
  return !!last && utcToWall(last, householdTimeZone(db.get()))?.date === todayKey(db.get());
}

export function registerTapLinkRoutes(router: any) {
  // GET /api/v1/tasks/tap/:id
  // Response: { data: { task_id, state: 'open'|'done'|'archived', done_today } }
  router.get('/tap/:id', validateRequest(), (req: any, res: any) => {
    const rows = visibleOccurrences(pathId(req), taskReader(req));
    // Invisible, deleted and never existing are one answer.
    if (!rows.length) return res.status(404).json(NOT_FOUND);
    const open = rows.find((r) => r.status !== 'done' && !r.archived_at);
    const shown = open ?? rows.reduce((a, b) => (b.id > a.id ? b : a));
    res.json({
      data: {
        task_id: shown.id,
        state: open ? 'open' : (shown.archived_at ? 'archived' : 'done'),
        done_today: tickedOffToday(rows.map((r) => r.id)),
      },
    });
  });

  // GET /api/v1/tasks/:id/tap-link?origin=
  // The browser names the origin it is on: the request Host is not trusted, and
  // BASE_URL need not be the address the household's phones use. It only ever
  // goes back to the caller.
  // Response: { data: { path, url, qr } }
  router.get('/:id/tap-link', validateRequest(), (req: any, res: any) => {
    const row = findReadableTask(pathId(req), taskReader(req));
    if (!row || row.parent_task_id) return res.status(404).json(NOT_FOUND);
    const task = db.get().prepare('SELECT id, recurrence_series_id FROM tasks WHERE id = ?').get(row.id);
    const path = `/tasks?tap=${seriesOfTask(db.get(), task)}`;
    const url = `${req.query.origin}${path}`;
    res.json({ data: { path, url, qr: qrToDataUrl(url, { moduleSize: 6 }) } });
  });
}
