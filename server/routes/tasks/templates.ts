/**
 * Module: Tasks (templates)
 * Purpose: a task and its sub-steps saved under a name, and new tasks made from it
 *          (#1278). Write access to the tasks module is asked by the module gate
 *          in server/index.js, as for every route under /tasks.
 */

import { householdTaskVisible, rowVisible, templateTaskVisibility, visibleWhere } from '../../authorize/index.ts';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as v from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { defaultTaskPoints, loadTaskCategories, pathId, pushToCalDAV } from './core.ts';
import { resolveTaskSyncTarget } from './crud.ts';

/** Most sub-steps one template holds. */
const MAX_STEPS = 100;
/** The length limit of a task title, which title and steps become again. */
const MAX_TITLE = 200;

const NOT_FOUND = { error: 'Template not found.', code: 404, reason: 'task_template_not_found' };

type TemplateRow = {
  id: number; name: string; title: string; steps: string; visibility: string; created_by: number;
};

function present(row: TemplateRow) {
  return { ...row, steps: JSON.parse(row.steps) as string[] };
}

/** The templates `me` sees, by name; with `id` only that one. */
function selectTemplates(me: number, id: number | null = null): TemplateRow[] {
  return db.get().prepare(`
    SELECT id, name, title, steps, visibility, created_by FROM task_templates tt
    WHERE (@id IS NULL OR tt.id = @id) AND ${visibleWhere('task_templates', 'tt', '@me')}
    ORDER BY name COLLATE NOCASE, id
  `).all({ me, id });
}

function findTemplate(me: number, id: number): TemplateRow | undefined {
  return selectTemplates(me, id)[0];
}

export function registerTemplateRoutes(router: any) {
  // GET /api/v1/tasks/templates -> { data: TaskTemplate[] }
  router.get('/templates', validateRequest(), (req: any, res: any) => {
    res.json({ data: selectTemplates(req.authUserId || req.session.userId).map(present) });
  });

  // POST /api/v1/tasks/templates  Body: { task_id, name } -> { data: TaskTemplate }
  router.post('/templates', validateRequest(), (req: any, res: any) => {
    const me = req.authUserId || req.session.userId;
    const name = v.str(req.body.name, 'name');
    if (name.error) return res.status(400).json({ error: name.error, code: 400 });

    const task = db.get().prepare('SELECT * FROM tasks WHERE id = ?').get(req.body.task_id);
    if (!task || !rowVisible(db.get(), 'tasks', task, me)) {
      return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    }
    if (task.parent_task_id) return res.status(400).json({ error: 'A sub-step cannot be saved as a template.', code: 400 });
    const steps = db.get().prepare(`
      SELECT t.* FROM tasks t
      WHERE t.parent_task_id = @id AND ${visibleWhere('tasks', 't', '@me')}
      ORDER BY t.created_at, t.id
    `).all({ id: task.id, me });

    // The app's own routes stop at this length; a synced list can deliver more.
    if (steps.length > MAX_STEPS || [task, ...steps].some((row: any) => row.title.length > MAX_TITLE)) {
      return res.status(400).json({
        error: `A template holds at most ${MAX_STEPS} sub-steps, with titles of at most ${MAX_TITLE} characters.`,
        code: 400,
        reason: 'task_template_too_large',
      });
    }

    // Open to the household only if all that goes into it already is; one narrower
    // row (the task or a sub-step) makes the whole template its creator's alone.
    const visibility = [task, ...steps].every((row: any) => householdTaskVisible(db.get(), row)) ? 'all' : 'private';
    const result = db.get().prepare(
      'INSERT INTO task_templates (name, title, steps, visibility, created_by) VALUES (?, ?, ?, ?, ?)'
    ).run(name.value, task.title, JSON.stringify(steps.map((row: any) => row.title)), visibility, me);
    res.status(201).json({ data: present(findTemplate(me, Number(result.lastInsertRowid))!) });
  });

  // PUT /api/v1/tasks/templates/:id  Body: { name } -> { data: TaskTemplate }
  router.put('/templates/:id', validateRequest(), (req: any, res: any) => {
    const me = req.authUserId || req.session.userId;
    if (!findTemplate(me, pathId(req))) return res.status(404).json(NOT_FOUND);
    const name = v.str(req.body.name, 'name');
    if (name.error) return res.status(400).json({ error: name.error, code: 400 });
    db.get().prepare('UPDATE task_templates SET name = ? WHERE id = ?').run(name.value, pathId(req));
    res.json({ data: present(findTemplate(me, pathId(req))!) });
  });

  // DELETE /api/v1/tasks/templates/:id
  router.delete('/templates/:id', validateRequest(), (req: any, res: any) => {
    if (!findTemplate(req.authUserId || req.session.userId, pathId(req))) return res.status(404).json(NOT_FOUND);
    db.get().prepare('DELETE FROM task_templates WHERE id = ?').run(pathId(req));
    res.status(204).end();
  });

  // POST /api/v1/tasks/templates/:id/tasks  Body: { visibility?, locked?, sync_target? } -> { data: { id } }
  router.post('/templates/:id/tasks', validateRequest(), (req: any, res: any) => {
    const me = req.authUserId || req.session.userId;
    const template = findTemplate(me, pathId(req));
    if (!template) return res.status(404).json(NOT_FOUND);
    const { title, steps } = present(template);
    const visibility = templateTaskVisibility(template, req.body.visibility);
    // The check of POST /tasks (#695). Sub-steps take no list of their own, as there.
    const list = resolveTaskSyncTarget(req.body.sync_target ?? '');
    if (!list.ok) return res.status(400).json({ error: list.error, code: 400 });

    // A template keeps no category. 'misc' unless the household deleted it.
    const categories = loadTaskCategories() as { key: string }[];
    const category = categories.some((c) => c.key === 'misc') ? 'misc' : categories[0]?.key ?? 'misc';

    const id = withTx(db.get(), () => {
      const insert = db.get().prepare(`
        INSERT INTO tasks (title, category, created_by, parent_task_id, points, visibility, locked)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const parentId = Number(insert.run(title, category, me, null, defaultTaskPoints(), visibility, req.body.locked ? 1 : 0)
        .lastInsertRowid);
      // Inserted in template order: readers sort by created_at, ties fall to the id.
      for (const step of steps) insert.run(step, category, me, parentId, 0, 'all', 0);
      if (list.target) {
        db.get().prepare('UPDATE tasks SET target_caldav_account_id = ?, target_caldav_list_url = ? WHERE id = ?')
          .run(list.target.accountId, list.target.listUrl, parentId);
      }
      return parentId;
    });
    res.status(201).json({ data: { id } });
    if (list.target) pushToCalDAV('New task from a template');
  });
}
