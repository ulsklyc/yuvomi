/**
 * Module: Shopping lists (catalog)
 * Purpose: GET /suggestions, the four /stores routes and GET /price-history.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, collectErrors, MAX_SHORT } from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { ingredientMatchKey } from '../../../public/shared/ingredient-match-key.ts';
import { firstMatches, foldLikeIndex } from '../../services/search-text.ts';
import {
  pathId,
  bodyId,
} from './core.ts';

export function registerCatalogRoutes(router: any) {
  // GET /api/v1/shopping/suggestions?q=…
  // Remembered names starting with q, accents ignored, last used first (#1103,
  // #2806). Category and quantity travel along, so a picked suggestion lands in
  // its usual aisle.
  // Response: { data: { name, category, quantity }[] }
  router.get('/suggestions', validateRequest(), (req: any, res: any) => {
    const key = foldLikeIndex(ingredientMatchKey(req.query.q));
    if (!key) return res.json({ data: [] });

    // SQLite cannot fold accents, so the rows are matched here, one by one and
    // only until the eighth hit.
    const rows = db.get().prepare(`
      SELECT name_key, name, category, quantity FROM shopping_known_names
      ORDER BY last_used_at DESC, id DESC
    `).iterate() as Iterable<{ name_key: string; name: string; category: string | null; quantity: string | null }>;
    const data = firstMatches(rows, (nameKey) => foldLikeIndex(nameKey).startsWith(key), (row) => [row.name_key], 8)
      .map(({ name, category, quantity }) => ({ name, category, quantity }));

    res.json({ data });
  });

  // GET /api/v1/shopping/stores  -> { data: Store[] }
  router.get('/stores', validateRequest(), (_req: any, res: any) => {
    const stores = db.get().prepare('SELECT * FROM shopping_stores ORDER BY name COLLATE NOCASE ASC').all();
    res.json({ data: stores });
  });

  // POST /api/v1/shopping/stores  Body: { name }
  router.post('/stores', validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'name', { max: MAX_SHORT });
    const errors = collectErrors([vName]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    // Derselbe Laden zweimal ist kein Fehler des Nutzers, sondern schon da:
    // die vorhandene Zeile zurueckgeben statt einen Konflikt zu melden.
    const vorhanden = db.get().prepare('SELECT * FROM shopping_stores WHERE name = ? COLLATE NOCASE').get(vName.value);
    if (vorhanden) return res.status(200).json({ data: vorhanden });

    const result = db.get().prepare(
      'INSERT INTO shopping_stores (name, created_by) VALUES (?, ?)'
    ).run(vName.value, req.authUserId || req.session.userId);
    res.status(201).json({ data: db.get().prepare('SELECT * FROM shopping_stores WHERE id = ?').get(result.lastInsertRowid) });
  });

  // PUT /api/v1/shopping/stores/:id  Body: { name }
  //
  // Umbenennen statt neu anlegen: der Laden haengt an bezahlten Preisen, und ein
  // Tippfehler soll die Historie nicht spalten. Die Form (PUT mit { name }) ist
  // die, die der geteilte Kategorie-Manager erwartet - so verwaltet dieselbe
  // Komponente Kategorien und Laeden, ohne einen zweiten Schirm.
  router.put('/stores/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!id) return res.status(400).json({ error: 'Invalid store ID.', code: 400 });
    const store = db.get().prepare('SELECT * FROM shopping_stores WHERE id = ?').get(id);
    if (!store) return res.status(404).json({ error: 'Store not found.', code: 404, reason: 'shopping_store_not_found' });

    const vName = str(req.body.name, 'name', { max: MAX_SHORT });
    const errors = collectErrors([vName]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    const kollision = db.get().prepare(
      'SELECT id FROM shopping_stores WHERE name = ? COLLATE NOCASE AND id != ?'
    ).get(vName.value, id);
    if (kollision) return res.status(409).json({ error: 'Store already exists.', code: 409, reason: 'shopping_store_exists' });

    db.get().prepare('UPDATE shopping_stores SET name = ? WHERE id = ?').run(vName.value, id);
    res.json({ data: db.get().prepare('SELECT * FROM shopping_stores WHERE id = ?').get(id) });
  });

  // DELETE /api/v1/shopping/stores/:id
  router.delete('/stores/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!id) return res.status(400).json({ error: 'Invalid store ID.', code: 400 });
    const store = db.get().prepare('SELECT id FROM shopping_stores WHERE id = ?').get(id);
    if (!store) return res.status(404).json({ error: 'Store not found.', code: 404, reason: 'shopping_store_not_found' });
    // Der Fremdschluessel steht auf SET NULL: bezahlte Preise bleiben stehen,
    // sie verlieren nur ihren Laden. Was einmal bezahlt wurde, bleibt wahr.
    db.get().prepare('DELETE FROM shopping_stores WHERE id = ?').run(id);
    res.status(204).end();
  });

  // GET /api/v1/shopping/usual-ingredients  -> { data: UsualIngredient[] }
  // Household-wide ingredient names kept off shopping lists by default (#3792).
  router.get('/usual-ingredients', validateRequest(), (_req: any, res: any) => {
    const rows = db.get().prepare(
      'SELECT id, ingredient_key, name, created_by, created_at FROM shopping_usual_ingredients ORDER BY name COLLATE NOCASE ASC, id ASC'
    ).all();
    res.json({ data: rows });
  });

  // POST /api/v1/shopping/usual-ingredients  Body: { name }
  // Idempotent on the normalised key: marking an already-marked name returns 200.
  router.post('/usual-ingredients', validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'name', { max: MAX_SHORT });
    const errors = collectErrors([vName]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    const key = ingredientMatchKey(vName.value);
    if (!key) return res.status(400).json({ error: 'name is required.', code: 400 });

    const database = db.get();
    const { created, row } = withTx(database, () => {
      const existing = database.prepare(
        'SELECT id, ingredient_key, name, created_by, created_at FROM shopping_usual_ingredients WHERE ingredient_key = ?'
      ).get(key);
      if (existing) return { created: false, row: existing };
      const info = database.prepare(
        'INSERT INTO shopping_usual_ingredients (ingredient_key, name, created_by) VALUES (?, ?, ?)'
      ).run(key, vName.value, req.authUserId || req.session?.userId || null);
      const inserted = database.prepare(
        'SELECT id, ingredient_key, name, created_by, created_at FROM shopping_usual_ingredients WHERE id = ?'
      ).get(info.lastInsertRowid);
      return { created: true, row: inserted };
    }, { immediate: true });
    res.status(created ? 201 : 200).json({ data: row });
  });

  // DELETE /api/v1/shopping/usual-ingredients/:id
  router.delete('/usual-ingredients/:id', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!id || id < 1) return res.status(404).json({ error: 'Usual ingredient not found.', code: 404, reason: 'shopping_usual_ingredient_not_found' });
    const info = db.get().prepare('DELETE FROM shopping_usual_ingredients WHERE id = ?').run(id);
    if (!info.changes) {
      return res.status(404).json({ error: 'Usual ingredient not found.', code: 404, reason: 'shopping_usual_ingredient_not_found' });
    }
    res.status(204).end();
  });

  // GET /api/v1/shopping/price-history?name=...
  //
  // Liefert die Kaufhistorie fuer einen Artikelnamen (#1003),
  // unbeeinflusst von Gross-/Kleinschreibung (COLLATE NOCASE).
  // Response: { data: Purchase[] }
  router.get('/price-history', validateRequest(), (req: any, res: any) => {
    const rawName = String(req.query.name ?? '').trim();
    if (!rawName) {
      return res.json({ data: [] });
    }
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
    // Ohne Pruefung wuerde "abc" zu NaN, das SQLite als NULL bindet - und
    // "shopping_item_id IS NOT NULL" blendete dann jeden geraeumten Kauf aus.
    const rawExclude = req.query.exclude_item_id;
    let excludeItemId = null;
    if (rawExclude !== undefined && rawExclude !== '') {
      excludeItemId = bodyId(rawExclude);
      if (excludeItemId === null) {
        return res.status(400).json({ error: 'exclude_item_id must be an item id.', code: 400 });
      }
    }

    const sql = `
    SELECT p.id, p.item_name, p.price_cents, p.store_id, p.purchased_at,
           s.name AS store_name
    FROM shopping_purchases p
    LEFT JOIN shopping_stores s ON s.id = p.store_id
    WHERE p.item_name = ? COLLATE NOCASE
      ${excludeItemId != null ? 'AND p.shopping_item_id IS NOT ?' : ''}
    ORDER BY p.purchased_at DESC, p.id DESC
    LIMIT ?
  `;
    const params = excludeItemId != null
      ? [rawName, excludeItemId, limit]
      : [rawName, limit];

    const purchases = db.get().prepare(sql).all(...params);

    res.json({ data: purchases });
  });
}
