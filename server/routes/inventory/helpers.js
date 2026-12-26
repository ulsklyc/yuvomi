/**
 * Modul: Inventar – geteilte Routen-Helfer
 * Zweck: Slug/Key-Erzeugung fuer Kategorien (Budget-Kategorien nutzen dasselbe
 *        Muster in server/routes/budget/helpers.js - hier lokal nachgebaut statt
 *        modulfremd importiert, damit Inventar nicht von Budgets Routen-Internas
 *        abhaengt).
 */

import * as db from '../../db.js';
import { mayChangeRecord } from '../../authorize/index.ts';

/**
 * Deleting a category or a place takes it off every item in it, so it needs the
 * right to the items of others as soon as one of them is in there.
 * @param {any} req
 * @param {any} res
 * @param {'category' | 'location_id'} column
 * @param {string | number} value
 */
export function refuseTakingFromOthers(req, res, column, value) {
  const foreign = db.get().prepare(`
    SELECT 1 FROM inventory_items WHERE ${column === 'category' ? 'category' : 'location_id'} = ? AND created_by IS NOT ? LIMIT 1
  `).get(value, req.authUserId || req.session?.userId);
  if (mayChangeRecord(db.get(), req, 'inventory_edit_others', !foreign)) return false;
  res.status(403).json({
    error: 'You need the right to the items of others in it.',
    code: 403,
    reason: 'inventory_holds_items_of_others',
  });
  return true;
}

export function slugify(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'category';
}

/**
 * Erzeugt einen eindeutigen Key aus einem Anzeigenamen (z. B. "Elektronik" ->
 * "elektronik"), haengt bei Kollision "_2", "_3" ... an. Gleiches Muster wie
 * server/routes/budget/helpers.js#uniqueKey, hier lokal statt modulfremd
 * importiert.
 */
export function uniqueKey(table, base) {
  const normalized = slugify(base);
  let key = normalized;
  let i = 2;
  const exists = db.get().prepare(`SELECT 1 FROM ${table} WHERE key = ?`);
  while (key in Object.prototype || exists.get(key)) {
    key = `${normalized}_${i}`;
    i += 1;
  }
  return key;
}
