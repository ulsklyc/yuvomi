/**
 * Module: Shopping lists (catalog)
 * Purpose: GET /suggestions, the four /stores routes, GET /price-history and
 *          GET/PUT /webhook.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, collectErrors, MAX_SHORT } from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { ingredientMatchKey } from '../../../public/shared/ingredient-match-key.ts';
import { requireAdmin, refuseAdmin } from '../../middleware/require-admin.js';
import {
  pathId,
  bodyId,
  cfgGet,
  cfgSet,
} from './core.ts';

export function registerCatalogRoutes(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/shopping/suggestions?q=…
  // Autocomplete-Vorschläge aus bisherigen Artikelnamen.
  // Response: { data: { name, category, quantity }[] }
  //
  // KATEGORIE UND MENGE REISEN MIT (#1103). Ein Name allein macht aus der Liste
  // bisheriger Einkaeufe keinen Vorschlag, der etwas spart - ohne die Kategorie
  // landet jeder abgetippte Vorschlag wieder in "Sonstiges" und die
  // Gang-Reihenfolge, derentwegen jemand ueberhaupt Kategorien pflegt, ist beim
  // naechsten Einkauf neu zu sortieren. Die juengste Zeile mit diesem Namen
  // entscheidet, welche Kategorie/Menge vorgeschlagen wird - sie ist die
  // aktuellste Aussage darueber, wie der Haushalt den Artikel heute einordnet.
  //
  // REIHENFOLGE NACH ZULETZT VERWENDET, NICHT ALPHABETISCH (#1103). Ein
  // Haushalt kauft dieselbe Handvoll Artikel immer wieder - die zuletzt
  // eingekauften stehen oben, statt hinter allem, was zufaellig frueher im
  // Alphabet liegt.
  // --------------------------------------------------------
  router.get('/suggestions', validateRequest(), (req: any, res: any) => {
    const q = (req.query.q ?? '').trim();
    if (q.length < 1) return res.json({ data: [] });

    const names = db.get().prepare(`
    SELECT name, MAX(created_at) AS latest, MAX(id) AS latest_id FROM shopping_items
    WHERE name LIKE ? COLLATE NOCASE
    GROUP BY name
    ORDER BY latest DESC, latest_id DESC
    LIMIT 8
  `).all(`${q}%`);

    const mostRecent = db.get().prepare(`
    SELECT category, quantity FROM shopping_items
    WHERE name = ?
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `);
    const data = names.map((r: any) => {
      const recent = mostRecent.get(r.name);
      return { name: r.name, category: recent?.category ?? null, quantity: recent?.quantity ?? null };
    });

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

  // --------------------------------------------------------
  // GET/PUT /api/v1/shopping/webhook
  // Die Webhook-URL selbst - admin-only und ausserhalb von /preferences (#2502,
  // Review): eine Home-Assistant-Webhook-Id oder ein n8n-Pfad ist der ganze
  // Zugang, oft mit einem Token in der Query, also ein Zugangsdatum wie bei den
  // Notification-Channels (routes/notifications.js). Jedes Mitglied bekommt nur
  // die TATSACHE - shopping_webhook_configured in GET /api/v1/preferences
  // (server/settings/registry.ts) - und mehr braucht es nicht: sie schaltet
  // nur den Menuepunkt in der Einkaufsliste frei (public/pages/shopping.js).
  // --------------------------------------------------------

  // Kein eigener try/catch um einen 500: ein unerwarteter Fehler soll zum
  // zentralen Error-Handler durchfallen (LOG-PLUS-500), nicht hier geloggt und
  // beantwortet werden - beide Handler sind synchron, Express faengt den Wurf.

  // requireAdmin VOR validateRequest() (#2509-Review, Punkt 1): sonst bekaeme
  // ein Mitglied mit einem ungueltigen Koerper ein 400 statt des 403, der ihm
  // zusteht, bevor der Koerper ueberhaupt betrachtet wird.
  //
  // Ein gescoptes Token darf hier auch als Admin-Token nicht hinein (#2509-
  // Review, Punkt 5): dieselbe Luecke wie bei den Abo-Quell-URLs
  // (integrationDetailsVisible() in server/scopes.js) - ein `shopping:write`-
  // Token koennte sonst die Adresse umbiegen, ein `shopping:read`-Token sie
  // lesen, obwohl beide fuer eine fremde Integration ausgestellt sind, nicht
  // fuer die Verwaltung des Haushalts. Anders als dort gibt es hier kein
  // Feld, das man stattdessen zeigen koennte - die ganze Antwort IST das
  // Zugangsdatum -, darum die volle Absage statt einer gekuerzten Antwort.
  router.get('/webhook', requireAdmin, validateRequest(), (req: any, res: any) => {
    if (req.authScopes != null) return refuseAdmin(req, res);
    res.json({ data: { url: cfgGet('shopping_webhook_url') || null } });
  });

  router.put('/webhook', requireAdmin, validateRequest(), (req: any, res: any) => {
    if (req.authScopes != null) return refuseAdmin(req, res);
    const { url: rawUrl } = req.body;
    if (rawUrl === null || rawUrl === undefined || rawUrl === '') {
      cfgSet('shopping_webhook_url', '');
      return res.json({ data: { url: null } });
    }
    let parsed;
    try { parsed = new URL(String(rawUrl)); } catch {
      // DER SERVER BENENNT DEN FALL, DIE APP BESITZT DEN SATZ (#1909):
      // ohne `reason` bliebe der Oberflaeche nur der Allgemeinsatz, und der
      // haeufigste Tippfehler (fehlendes https://) waere nicht mehr zu
      // erkennen.
      return res.status(400).json({ error: 'url must be a valid URL.', code: 400, reason: 'shopping_webhook_url_invalid' });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'url must use http or https.', code: 400, reason: 'shopping_webhook_url_invalid' });
    }
    cfgSet('shopping_webhook_url', parsed.toString());
    res.json({ data: { url: parsed.toString() } });
  });
}
