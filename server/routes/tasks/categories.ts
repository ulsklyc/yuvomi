/**
 * Module: Tasks (categories)
 * Purpose: the five /categories routes.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { taskReader, taskRowVisible } from '../../authorize/index.ts';
import { uniqueKey } from '../../utils/category-slug.js';
import * as v from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import {
  loadTaskCategories,
} from './core.ts';

/** Anzahl Aufgaben, die eine Kategorie referenzieren (Guard vor dem Löschen). */
function taskCategoryInUseCount(key: string) {
  return db.get().prepare('SELECT COUNT(*) AS n FROM tasks WHERE category = ?').get(key).n;
}

export function registerCategoryListRoute(router: any) {
  // --------------------------------------------------------
  // Kategorie-Verwaltung (#494, #357)
  // Statische /categories-Pfade MÜSSEN vor den dynamischen /:id-Routen stehen,
  // sonst matcht Express „categories" als :id.
  // --------------------------------------------------------

  // GET /api/v1/tasks/categories → { data: TaskCategory[] }
  router.get('/categories', validateRequest(), (_req: any, res: any) => {
    res.json({ data: loadTaskCategories() });
  });
}

export function registerCategoryCreateRoutes(router: any) {
  // POST /api/v1/tasks/categories  Body: { name } → { data: TaskCategory }
  router.post('/categories', validateRequest(), (req: any, res: any) => {
    const vName = v.str(req.body.name, 'name', { max: v.MAX_SHORT });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const conflict = db.get().prepare(`
    SELECT key FROM task_categories WHERE COALESCE(name, key) = ? COLLATE NOCASE
  `).get(vName.value);
    if (conflict) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'category_exists' });

    const maxOrder = db.get().prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM task_categories').get().m;
    const key = uniqueKey(db.get(), 'task_categories', vName.value);
    db.get().prepare(
      'INSERT INTO task_categories (key, name, label_key, sort_order) VALUES (?, ?, NULL, ?)'
    ).run(key, vName.value, maxOrder + 1);

    const cat = db.get().prepare('SELECT key, name, label_key, sort_order FROM task_categories WHERE key = ?').get(key);
    res.status(201).json({ data: cat });
  });

  // PATCH /api/v1/tasks/categories/reorder  Body: { order: string[] }
  router.patch('/categories/reorder', validateRequest(), (req: any, res: any) => {
    const order = Array.isArray(req.body.order) ? req.body.order : [];
    const update = db.get().prepare('UPDATE task_categories SET sort_order = ? WHERE key = ?');
    withTx(db.get(), () => order.forEach((key: string, i: number) => update.run(i, key)));
    res.json({ data: loadTaskCategories() });
  });
}

export function registerCategoryEditRoutes(router: any) {
  // PUT /api/v1/tasks/categories/:key  Body: { name } → benennt um (Key bleibt stabil,
  // label_key wird gelöscht → der Custom-Name gilt fortan).
  router.put('/categories/:key', validateRequest(), (req: any, res: any) => {
    const cat = db.get().prepare('SELECT * FROM task_categories WHERE key = ?').get(req.params.key);
    if (!cat) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'tasks_category_not_found' });

    const vName = v.str(req.body.name, 'name', { max: v.MAX_SHORT });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const conflict = db.get().prepare(`
    SELECT key FROM task_categories WHERE COALESCE(name, key) = ? COLLATE NOCASE AND key != ?
  `).get(vName.value, cat.key);
    if (conflict) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'category_exists' });

    db.get().prepare('UPDATE task_categories SET name = ?, label_key = NULL WHERE key = ?').run(vName.value, cat.key);
    const updated = db.get().prepare('SELECT key, name, label_key, sort_order FROM task_categories WHERE key = ?').get(cat.key);
    res.json({ data: updated });
  });

  // DELETE /api/v1/tasks/categories/:key → 409 wenn in Benutzung oder letzte Kategorie.
  router.delete('/categories/:key', validateRequest(), (req: any, res: any) => {
    const cat = db.get().prepare('SELECT * FROM task_categories WHERE key = ?').get(req.params.key);
    if (!cat) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'tasks_category_not_found' });

    const inUse = taskCategoryInUseCount(cat.key);
    if (inUse > 0) {
      // The category stays because of every task, the number names the visible ones.
      const reader = taskReader(req);
      const count = db.get().prepare('SELECT * FROM tasks WHERE category = ?').all(cat.key)
        .filter((task: any) => taskRowVisible(db.get(), reader, task)).length;
      const by = count > 0 ? ` by ${count} task${count === 1 ? '' : 's'}` : '';
      return res.status(409).json({ error: `Category is in use${by}.`, code: 409, count, reason: 'category_in_use' });
    }
    const total = db.get().prepare('SELECT COUNT(*) AS n FROM task_categories').get().n;
    if (total <= 1) return res.status(409).json({ error: 'Cannot delete the last category.', code: 409, reason: 'category_last' });

    db.get().prepare('DELETE FROM task_categories WHERE key = ?').run(cat.key);
    res.status(204).end();
  });
}
