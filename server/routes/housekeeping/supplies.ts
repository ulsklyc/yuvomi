/**
 * Module: Housekeeping - supplies
 * Purpose: supply requests and the maintenance log. registerSupplyRoutes is called by
 *          index.ts on the one router.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { collectErrors, str, MAX_SHORT, MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { dataUrlContentMatches } from '../../utils/file-signature.js';
import { mayWriteModule } from '../../authorize/index.ts';
import { userId } from './core.ts';
import { rememberAddedName } from '../../services/shopping-known-names.ts';

const MAX_PHOTO_DATA_LENGTH = 6 * 1024 * 1024;

const IMAGE_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i;

function validatePhotoUrl(value: string | null | undefined) {
  if (value === undefined || value === null || value === '') return { value: null, error: null };
  // Text or null: the schema refuses anything else before the handler (#2810).
  const trimmed = value.trim();
  if (trimmed.length > MAX_PHOTO_DATA_LENGTH) return { value: null, error: 'Photo is too large.' };
  if (!IMAGE_DATA_RE.test(trimmed)) return { value: null, error: 'Photo must be PNG, JPEG, or WebP.' };
  // Der Regex prueft die Deklaration, diese Zeile den Inhalt (#937).
  if (!dataUrlContentMatches(trimmed)) return { value: null, error: 'Photo content does not match its image type.' };
  return { value: trimmed, error: null };
}

function defaultShoppingCategory() {
  const preferred = db.get()
    .prepare("SELECT name FROM shopping_categories WHERE name = 'Haushalt' COLLATE NOCASE LIMIT 1")
    .get();
  if (preferred) return preferred.name;
  const fallback = db.get()
    .prepare("SELECT name FROM shopping_categories WHERE name = 'Sonstiges' COLLATE NOCASE LIMIT 1")
    .get();
  return fallback?.name || 'Sonstiges';
}

function defaultShoppingList(actorId: any) {
  const existing = db.get().prepare(`
    SELECT id FROM shopping_lists
    ORDER BY created_at ASC, id ASC
    LIMIT 1
  `).get();
  if (existing) return existing.id;

  const result = db.get()
    .prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)')
    .run('Housekeeping', actorId);
  return result.lastInsertRowid;
}

// WER IN DEN EINKAUF SCHREIBT, BRAUCHT DAS EINKAUFS-RECHT (#1351, Regel aus
// #1290, ausfuehrlich in routes/meals.js). Der Pfad sagt `housekeeping`,
// angelegt wird ein `shopping_items`-Eintrag und ueber
// `defaultShoppingList()` notfalls eine ganze Einkaufsliste. Die Riegel in
// server/index.js urteilen am ersten Pfadsegment und sehen davon nichts;
// `mayWriteModule()` prueft Mitgliedsrecht und Token-Scope in einem Aufruf.
//
// Als Erstes, vor Validierung und Transaktion: eine Antwort darf einem
// Gesperrten nichts ueber den Einkauf verraten, und angelegt wird nichts. Das
// Recht haengt an keiner Zeile und steht deshalb als Middleware VOR
// validateRequest() (#2810): 403 bleibt 403, auch bei kaputtem Koerper.
/**
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
function requireShoppingWrite(req: any, res: any, next: any) {
  if (!mayWriteModule(req, 'shopping')) {
    return res.status(403).json({ error: 'Write access to the shopping list is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

export function registerSupplyRoutes(router: any) {
  router.post('/supply-requests', requireShoppingWrite, validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'name', { max: MAX_TITLE });
    const vQuantity = str(req.body.quantity, 'quantity', { max: MAX_SHORT, required: false });
    const errors = collectErrors([vName, vQuantity]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    const actorId = userId(req);
    const result = withTx(db.get(), () => {
      const listId = defaultShoppingList(actorId);
      const category = defaultShoppingCategory();
      const item = db.get().prepare(`
        INSERT INTO shopping_items (list_id, name, quantity, category)
        VALUES (?, ?, ?, ?)
      `).run(listId, vName.value, vQuantity.value, category);
      rememberAddedName(db.get(), { name: vName.value!, storedCategory: category });
      const request = db.get().prepare(`
        INSERT INTO housekeeping_supply_requests (name, quantity, shopping_item_id, created_by)
        VALUES (?, ?, ?, ?)
      `).run(vName.value, vQuantity.value, item.lastInsertRowid, actorId);
      return {
        requestId: request.lastInsertRowid,
        shoppingItemId: item.lastInsertRowid,
      };
    });

    const row = db.get().prepare('SELECT * FROM housekeeping_supply_requests WHERE id = ?').get(result.requestId);
    res.status(201).json({ data: row, shopping_item_id: result.shoppingItemId });
  });

  router.get('/maintenance-log', validateRequest(), (_req: any, res: any) => {
    const rows = db.get().prepare('SELECT * FROM housekeeping_maintenance_log ORDER BY created_at DESC, id DESC').all();
    res.json({ data: rows });
  });

  router.post('/maintenance-log', validateRequest(), (req: any, res: any) => {
    const vDescription = str(req.body.description, 'description', { max: MAX_TEXT });
    const vPhoto = validatePhotoUrl(req.body.photo_url);
    const errors = collectErrors([vDescription, vPhoto]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    const result = db.get().prepare(`
      INSERT INTO housekeeping_maintenance_log (description, photo_url, created_by)
      VALUES (?, ?, ?)
    `).run(vDescription.value, vPhoto.value, userId(req));
    const row = db.get().prepare('SELECT * FROM housekeeping_maintenance_log WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json({ data: row });
  });
}
