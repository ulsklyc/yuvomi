/**
 * Module: Shopping lists (categories)
 * Purpose: the five /categories routes.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, MAX_SHORT } from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { categoryIconName } from '../../services/icon-name.js';
import { replaceKnownCategory } from '../../services/shopping-known-names.ts';
import {
  pathId,
  loadCategories,
} from './core.ts';

/**
 * Die Küche speichert den Kategorie-NAMEN als Text und reicht ihn beim
 * Übertragen unverändert an die Liste weiter (services/kitchen-handover.js).
 * Umbenennen und Löschen einer Kategorie ziehen diese Tabellen mit, sonst
 * landet die Zutat unter einem Namen, den es nicht mehr gibt: ganz unten in der
 * Liste, und PATCH /items/:id lehnt schon das Abhaken mit "Invalid category" ab.
 *
 * Gespiegelte Rezepte (Mealie, Tandoor) zählen mit: ihre Kategorie ist geraten
 * (recipe-providers/categorize.js), kein Feld des Providers.
 */
const KITCHEN_CATEGORY_TABLES = [
  'recipe_ingredients', 'meal_ingredients', 'meal_recurrence_ingredients', 'pantry_items', 'pantry_products',
];

function renameKitchenCategory(from: string, to: string | null) {
  for (const table of KITCHEN_CATEGORY_TABLES) {
    db.get().prepare(`UPDATE ${table} SET category = ? WHERE category = ?`).run(to, from);
  }
  replaceKnownCategory(db.get(), from, to);
}

export function registerCategoryRoutes(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/shopping/categories
  // Alle Kategorien zurückgeben.
  // Response: { data: ShoppingCategory[] }
  // --------------------------------------------------------
  router.get('/categories', validateRequest(), (_req: any, res: any) => {
    res.json({ data: loadCategories() });
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/categories
  // Neue Kategorie erstellen.
  // Body: { name, icon? }
  // Response: { data: ShoppingCategory }
  // --------------------------------------------------------
  router.post('/categories', validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'name', { max: MAX_SHORT });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const vIcon = categoryIconName(req.body.icon);
    if (vIcon.error) return res.status(400).json({ error: vIcon.error, code: 400 });

    const existing = db.get()
      .prepare('SELECT id FROM shopping_categories WHERE name = ? COLLATE NOCASE')
      .get(vName.value);
    if (existing) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'category_exists' });

    const maxOrder = db.get()
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM shopping_categories')
      .get().m;

    const result = db.get()
      .prepare('INSERT INTO shopping_categories (name, icon, sort_order) VALUES (?, ?, ?)')
      .run(vName.value, vIcon.value ?? 'tag', maxOrder + 1);

    const cat = db.get()
      .prepare('SELECT * FROM shopping_categories WHERE id = ?')
      .get(result.lastInsertRowid);
    res.status(201).json({ data: cat });
  });

  // --------------------------------------------------------
  // PUT /api/v1/shopping/categories/:catId
  // Kategorie umbenennen, ihr Symbol wählen, oder beides.
  // Body: { name?, icon? }
  // Response: { data: ShoppingCategory }
  // --------------------------------------------------------
  router.put('/categories/:catId', validateRequest(), (req: any, res: any) => {
    const catId = pathId(req, 'catId');
    const cat = db.get()
      .prepare('SELECT * FROM shopping_categories WHERE id = ?')
      .get(catId);
    if (!cat) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'shopping_category_not_found' });

    const vIcon = categoryIconName(req.body.icon, cat.icon);
    if (vIcon.error) return res.status(400).json({ error: vIcon.error, code: 400 });
    const icon = vIcon.value ?? cat.icon;

    // Only the icon: no name travels, so no item and no kitchen row is rewritten.
    if (req.body.name === undefined && req.body.icon !== undefined) {
      db.get().prepare('UPDATE shopping_categories SET icon = ? WHERE id = ?').run(icon, cat.id);
      return res.json({ data: { ...cat, icon } });
    }

    const vName = str(req.body.name, 'name', { max: MAX_SHORT });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const conflict = db.get()
      .prepare('SELECT id FROM shopping_categories WHERE name = ? COLLATE NOCASE AND id != ?')
      .get(vName.value, cat.id);
    if (conflict) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'category_exists' });

    // Artikel und Küche, die die alte Kategorie nutzen, mitumbenennen
    withTx(db.get(), () => {
      db.get()
        .prepare('UPDATE shopping_items SET category = ? WHERE category = ?')
        .run(vName.value, cat.name);
      renameKitchenCategory(cat.name, vName.value);
      db.get()
        .prepare('UPDATE shopping_categories SET name = ?, icon = ? WHERE id = ?')
        .run(vName.value, icon, cat.id);
    });

    const updated = db.get()
      .prepare('SELECT * FROM shopping_categories WHERE id = ?')
      .get(cat.id);
    res.json({ data: updated });
  });

  // --------------------------------------------------------
  // DELETE /api/v1/shopping/categories/:catId
  // Kategorie löschen (Artikel werden zu "Sonstiges" verschoben).
  // Die letzte verbleibende Kategorie kann nicht gelöscht werden.
  // Response: { ok: true }
  // --------------------------------------------------------
  router.delete('/categories/:catId', validateRequest(), (req: any, res: any) => {
    const catId = pathId(req, 'catId');
    const cat = db.get()
      .prepare('SELECT * FROM shopping_categories WHERE id = ?')
      .get(catId);
    if (!cat) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'shopping_category_not_found' });

    const total = db.get()
      .prepare('SELECT COUNT(*) AS c FROM shopping_categories')
      .get().c;
    if (total <= 1) return res.status(400).json({ error: 'The last category cannot be deleted.', code: 400, reason: 'category_last' });

    // Fallback-Kategorie: erste andere Kategorie nach sort_order
    const fallback = db.get()
      .prepare('SELECT name FROM shopping_categories WHERE id != ? ORDER BY sort_order ASC LIMIT 1')
      .get(cat.id);

    withTx(db.get(), () => {
      // Umziehende Artikel hinten anstellen, je Liste (#678). Ohne den Versatz
      // behielten sie ihre Ränge aus der gelöschten Kategorie und mischten sich
      // zwischen die handsortierten der Zielkategorie - eine Reihenfolge, die
      // niemand hergestellt hat.
      //
      // Der Versatz wird je Liste VOR dem Umzug bestimmt und nicht als Subquery
      // im UPDATE gelesen: dort zählte die gerade umgezogene Zeile schon zum
      // Maximum der Zielkategorie, und jede weitere sprang um ihren eigenen Rang
      // höher - die Umzügler kamen in der Reihenfolge ihrer id an statt in ihrer
      // eigenen (Test „Umzügler landen hinter der Handsortierung des Ziels").
      const listen = db.get()
        .prepare('SELECT DISTINCT list_id FROM shopping_items WHERE category = ?')
        .all(cat.name);
      const maxIn = db.get().prepare(
        'SELECT COALESCE(MAX(sort_order), 0) AS m FROM shopping_items WHERE list_id = ? AND category = ?'
      );
      const move = db.get().prepare(
        'UPDATE shopping_items SET category = ?, sort_order = sort_order + ? WHERE category = ? AND list_id = ?'
      );
      for (const { list_id: listId } of listen) {
        move.run(fallback.name, maxIn.get(listId, fallback.name).m, cat.name, listId);
      }
      renameKitchenCategory(cat.name, fallback.name);
      db.get()
        .prepare('DELETE FROM shopping_categories WHERE id = ?')
        .run(cat.id);
    });

    res.json({ ok: true });
  });

  // --------------------------------------------------------
  // PATCH /api/v1/shopping/categories/reorder
  // Reihenfolge der Kategorien ändern.
  // Body: { order: number[] }  (Array von IDs in gewünschter Reihenfolge)
  // Response: { data: ShoppingCategory[] }
  // --------------------------------------------------------
  router.patch('/categories/reorder', validateRequest(), (req: any, res: any) => {
    const { order } = req.body;
    if (!Array.isArray(order) || order.length === 0)
      return res.status(400).json({ error: 'order must be a non-empty array of ids.', code: 400 });

    const update = db.get().prepare('UPDATE shopping_categories SET sort_order = ? WHERE id = ?');
    withTx(db.get(), () => {
      order.forEach((id, idx) => update.run(idx, id));
    });

    res.json({ data: loadCategories() });
  });
}
