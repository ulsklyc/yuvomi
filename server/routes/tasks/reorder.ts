/**
 * Module: Tasks (reorder)
 * Purpose: PATCH /reorder and POST /reorder/reset.
 */

import { requestHasCapability } from '../../authorize/index.ts';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { validateRequest } from '../../api/validate-request.ts';
import {
  visibleTaskIds,
} from './core.ts';

/**
 * Die Handordnung gehoert dem Haushalt (R23, D15): wer sie nicht aendern darf,
 * liest sie nur. Ein Recht ohne Zeilenbezug, deshalb steht es als Middleware
 * VOR validateRequest() (#2810, Entscheidung 7): ohne die Capability
 * `tasks_reorder_family` ist die Antwort 403 `reorder_not_allowed`, auch auf
 * einen Rumpf, den das Schema abwiese - eine 400 waere hier die falsche
 * Auskunft.
 * @param {any} req @param {any} res @param {() => void} next
 */
function requireTasksReorderFamily(req: any, res: any, next: () => void) {
  if (!requestHasCapability(db.get(), req, 'tasks_reorder_family')) {
    return res.status(403).json({ error: 'You may not change the household order.', code: 403, reason: 'reorder_not_allowed' });
  }
  return next();
}

/**
 * Gemeinsame Pruefung der beiden Reorder-Routen: die IDs muessen alle auf
 * oberste Aufgaben zeigen, die die Person sehen darf. Antwortet selbst und
 * liefert dann `null`; sonst die IDs.
 *
 * Die Form der Liste - nicht leer, hoechstens MAX_BULK_TASKS, nur Ganzzahlen
 * (kein `true`, kein `"12"`), keine doppelt - prueft das Schema der Operation,
 * bevor der Handler laeuft (#2810, TaskReorderInput/TaskReorderResetInput).
 * Die Listenpruefung bleibt hier: dahinter laufen `.length`, `.some()` und die
 * Abfrage ueber den Rohwert (Senke, nicht Route). Eine fremde, unsichtbare
 * oder Unteraufgaben-ID antwortet wie eine unbekannte (404) - sonst wuerde eine
 * Aufgabe umnummeriert, die in keiner Liste dieser Person steht.
 */
function parseReorderIds(req: any, res: any, list: any) {
  if (!Array.isArray(list) || list.length === 0) {
    res.status(400).json({ error: 'A non-empty array of task IDs is required.', code: 400 });
    return null;
  }
  const me = req.authUserId || req.session.userId;
  const visible = new Set(visibleTaskIds(list, me));
  const listParam = sqlInList(list);
  const topLevel = new Set(db.get().prepare(
    `SELECT id FROM tasks WHERE parent_task_id IS NULL AND id IN (${listParam.sql})`
  ).all(listParam.param).map((r: any) => r.id));
  if (list.some((id) => !visible.has(id) || !topLevel.has(id))) {
    res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    return null;
  }
  return list;
}

export function registerReorderRoutes(router: any) {
  // PATCH /api/v1/tasks/reorder  Body: { order: number[] }
  // Handordnung INNERHALB einer Kategorie: die IDs in der gewuenschten Reihenfolge.
  // Muss wie /categories/reorder vor den /:id-Routen stehen.
  //
  // DIE RAENGE WERDEN UMVERTEILT, NICHT NEU VERGEBEN. Die Anfrage nennt nur die
  // Aufgaben, die der Client in dieser Gruppe sieht - bei aktivem Filter oder mit
  // privaten Aufgaben also eine Teilmenge, und zwei Mitglieder senden nie
  // dieselbe. Ein Rang 1..n kollidierte damit von Natur aus mit dem Rang einer
  // Aufgabe, die der Aufrufer nicht sieht (A=3 neben C=3, und die Faelligkeit
  // entschiede wieder). Stattdessen werden die Raenge, die die genannten Aufgaben
  // schon tragen, aufsteigend sortiert und in der neuen Reihenfolge ausgeteilt.
  // Aufgaben ohne Rang bekommen neue Raenge hinter dem groessten vergebenen
  // (MAX + 1, ...). Was der Aufrufer nicht nennt, behaelt seinen Rang und bleibt
  // damit zwischen den anderen stehen; es kollidiert nichts.
  //
  // Nur oberste Aufgaben, die die Person sehen darf (parseReorderIds). Das
  // Umsortieren aendert keinen Inhalt, darum greift die Sperre einzelner Aufgaben
  // (locked) hier nicht: die Reihenfolge gehoert dem Haushalt wie die der
  // Kategorien, nicht dem Ersteller.
  router.patch('/reorder', requireTasksReorderFamily, validateRequest(), (req: any, res: any) => {
    const ids = parseReorderIds(req, res, req.body?.order);
    if (!ids) return;

    const idList = sqlInList(ids);
    let ranks: any;
    withTx(db.get(), () => {
      // Jeder gehaltene Rang wird nur EINMAL ausgeteilt. Dieselbe Zahl kann im
      // Pool zweimal stehen: die Folgeinstanz einer Wiederholung erbt den Rang
      // ihrer erledigten Vorgaengerin, und mit angezeigten erledigten Aufgaben
      // sind beide in der Anfrage. Zweimal ausgeteilt gaeben sie zwei Aufgaben
      // dieselbe Nummer. Die fehlenden Raenge kommen ueber denselben Weg wie bei
      // Aufgaben ohne Rang: hinter dem groessten in Gebrauch.
      const current = [...new Set(db.get()
        .prepare(`SELECT sort_order FROM tasks WHERE id IN (${idList.sql}) AND sort_order IS NOT NULL`)
        .all(idList.param).map((r: any) => r.sort_order))].sort((a: any, b: any) => a - b);
      const max = db.get().prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM tasks').get().m;
      // Neue Raenge liegen alle ueber dem groessten bestehenden, die Liste
      // bleibt also aufsteigend.
      ranks = current;
      for (let i = 0; ranks.length < ids.length; i++) ranks.push(max + 1 + i);
      const update = db.get().prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');
      ids.forEach((id, idx) => update.run(ranks[idx], id));
    });
    res.json({ data: ids.map((id, idx) => ({ id, sort_order: ranks[idx] })) });
  });

  // POST /api/v1/tasks/reorder/reset  Body: { ids: number[] }
  // Der Weg zurueck zur automatischen Reihenfolge: loescht die Raenge der
  // genannten Aufgaben (sort_order = NULL), die Kategorie sortiert sich dann
  // wieder nach Faelligkeit und Prioritaet. Ohne diesen Weg machte ein einziger
  // versehentlicher Zug die Handordnung dauerhaft. Gleiche Regeln wie PATCH
  // /reorder: nur sichtbare oberste Aufgaben, gesperrte eingeschlossen.
  router.post('/reorder/reset', requireTasksReorderFamily, validateRequest(), (req: any, res: any) => {
    const ids = parseReorderIds(req, res, req.body?.ids);
    if (!ids) return;
    const clear = db.get().prepare('UPDATE tasks SET sort_order = NULL WHERE id = ?');
    withTx(db.get(), () => ids.forEach((id) => clear.run(id)));
    res.json({ data: ids.map((id) => ({ id, sort_order: null })) });
  });
}
