/**
 * Module: Shopping lists (lists)
 * Purpose: GET /versions and the list routes (GET /, POST /, PUT /:listId,
 *          POST /:listId/duplicate, DELETE /:listId).
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, MAX_TITLE } from '../../api/formats.ts';
import { queueTodoDeletions } from '../../services/caldav-todo-outbound.js';
import { validateRequest } from '../../api/validate-request.ts';
import {
  pathId,
  mirroredItems,
  pushToCalDAV,
  ACCEPTS_NEW_ITEMS_SQL,
} from './core.ts';

export function registerVersionRoute(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/shopping/versions
  // Die Laufnummern aller Listen. Statisch vor /:listId, wie /categories.
  // Response: { data: [{ list_id, version }] }
  // --------------------------------------------------------
  router.get('/versions', validateRequest(), (_req: any, res: any) => {
    const rows = db.get()
      .prepare('SELECT list_id, version FROM shopping_list_changes ORDER BY list_id')
      .all();
    res.json({ data: rows });
  });
}

export function registerListRoutes(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/shopping
  // Alle Einkaufslisten mit Artikel-Zähler und `accepts_new_items` (#2283).
  // Response: { data: ShoppingList[] }
  // --------------------------------------------------------
  router.get('/', validateRequest(), (req: any, res: any) => {
    const lists = db.get().prepare(`
    SELECT
      sl.*,
      COUNT(si.id)                                          AS item_total,
      SUM(CASE WHEN si.is_checked = 1 THEN 1 ELSE 0 END)   AS item_checked,
      ${ACCEPTS_NEW_ITEMS_SQL}                              AS accepts_new_items
    FROM shopping_lists sl
    LEFT JOIN shopping_items si ON si.list_id = sl.id
    GROUP BY sl.id
    ORDER BY sl.created_at ASC
  `).all();
    res.json({ data: lists });
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping
  // Neue Einkaufsliste erstellen.
  // Body: { name }
  // Response: { data: ShoppingList }
  // --------------------------------------------------------
  router.post('/', validateRequest(), (req: any, res: any) => {
    const vName = str(req.body.name, 'name', { max: MAX_TITLE });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const result = db.get()
      .prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)')
      .run(vName.value, req.authUserId || req.session.userId);

    const list = db.get()
      .prepare('SELECT * FROM shopping_lists WHERE id = ?')
      .get(result.lastInsertRowid);
    res.status(201).json({ data: list });
  });

  // --------------------------------------------------------
  // PUT /api/v1/shopping/:listId
  // Einkaufsliste umbenennen.
  // Body: { name }
  // Response: { data: ShoppingList }
  // --------------------------------------------------------
  router.put('/:listId', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    const vName = str(req.body.name, 'name', { max: MAX_TITLE });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    const result = db.get()
      .prepare('UPDATE shopping_lists SET name = ? WHERE id = ?')
      .run(vName.value, listId);
    if (result.changes === 0)
      return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    const list = db.get()
      .prepare('SELECT * FROM shopping_lists WHERE id = ?')
      .get(listId);
    res.json({ data: list });
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/:listId/duplicate
  // Liste als neue Liste kopieren (#1103) - "der Einkauf letzte Woche war gut,
  // das meiste davon wieder", ohne die alte Liste anzutasten.
  // Body: { name, resetChecked?, keepQuantities?, keepNotes? }  (die drei Flags
  //        sind alle standardmaessig an)
  // Response: { data: ShoppingList }
  //
  // KATEGORIE, HANDSORTIERUNG UND GEPLANTER LADEN (#2825, ein Vorhaben, keine
  // Kauf-Tatsache) WERDEN IMMER UEBERNOMMEN - das ist der Punkt
  // des Duplizierens, kein Schalter. Was NIE mitkopiert wird, unabhaengig von
  // den Flags:
  //
  //   - Die CalDAV-Sync-Spalten (external_uid/external_source/...). Sie sind
  //     eine Aussage ueber EIN Sync-Objekt auf einem fremden Server - eine
  //     unveraenderte Kopie wuerde jede Aenderung der Kopie auf dasselbe
  //     entfernte VTODO schreiben und jedes Loeschen der Kopie dessen Loeschung
  //     dort anstossen (siehe auch die Diskussion in #998). Eine Kopie ist ein
  //     neuer, lokaler Artikel, der beim naechsten Sync-Lauf ganz normal neu
  //     angelegt wird, falls die Zielliste selbst gespiegelt ist.
  //   - added_from_meal: eine Kopie stammt aus dieser Aktion, nicht aus der
  //     Mahlzeit, aus der der ORIGINAL-Artikel kam.
  //   - price_cents UND store_id: beide sind eine Tatsache ueber einen EINKAUF -
  //     "einmal bezahlt, in diesem Laden" (#1003) - eine Kopie wurde noch nicht
  //     bezahlt, ihr fehlen beide Tatsachen, die Preis und Laden festhalten
  //     (Ruecksprache mit dem Maintainer auf #1103: derselbe Grund fuer beide,
  //     nicht nur fuer den Preis).
  //   - Tags (shopping_item_tags): sie sind gespiegelte VTODO-CATEGORIES und
  //     haengen damit an denselben Sync-Spalten, die oben nicht mitkommen -
  //     dieselbe Regel, nicht ein Versehen.
  // --------------------------------------------------------
  router.post('/:listId/duplicate', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    const list = db.get()
      .prepare('SELECT * FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    // Express 5 laesst req.body bei einem POST ohne Body undefined -
    // ohne das ?. antwortete die Route hier mit 500 statt 400.
    const vName = str(req.body?.name, 'name', { max: MAX_TITLE });
    if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

    // Die drei Flags sind optional, aber wenn gesetzt, echte Booleans: das
    // prueft das Schema davor (#2810). Bis dahin wirkte jeder Nicht-false-Wert
    // wie true - der String 'false' duplizierte also mit zurueckgesetzten Haken.
    const resetChecked   = req.body?.resetChecked !== false;
    const keepQuantities = req.body?.keepQuantities !== false;
    const keepNotes      = req.body?.keepNotes !== false;

    const items = db.get()
      .prepare('SELECT * FROM shopping_items WHERE list_id = ?')
      .all(listId);

    const newList = withTx(db.get(), () => {
      const info = db.get()
        .prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)')
        .run(vName.value, req.authUserId || req.session.userId);
      const newListId = info.lastInsertRowid;

      const insertItem = db.get().prepare(`
      INSERT INTO shopping_items
        (list_id, name, quantity, category, is_checked, notes, url, sort_order, planned_store_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
      for (const item of items) {
        insertItem.run(
          newListId,
          item.name,
          keepQuantities ? item.quantity : null,
          item.category,
          resetChecked ? 0 : item.is_checked,
          keepNotes ? item.notes : null,
          keepNotes ? item.url : null,
          // Rang explizit uebernehmen statt dem Einfuege-Trigger zu ueberlassen
          // (der neue Zeilen mit sort_order=0 ans Ende ihrer Kategorie stellt) -
          // die Handsortierung IST das, was diese Route verspricht zu erhalten.
          item.sort_order,
          item.planned_store_id,
        );
      }
      return db.get().prepare('SELECT * FROM shopping_lists WHERE id = ?').get(newListId);
    });

    res.status(201).json({ data: newList });
  });

  // --------------------------------------------------------
  // DELETE /api/v1/shopping/:listId
  // Liste und alle Artikel löschen (CASCADE).
  // Response: { ok: true }
  // --------------------------------------------------------
  router.delete('/:listId', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    // Die Artikel gehen per CASCADE mit, also müssen ihre Löschungen vorher
    // vorgemerkt sein (#617).
    const queued = queueTodoDeletions('shopping', mirroredItems('list_id = ?', listId));

    const result = db.get()
      .prepare('DELETE FROM shopping_lists WHERE id = ?')
      .run(listId);
    if (result.changes === 0)
      return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });
    res.json({ ok: true });

    if (queued) pushToCalDAV('Löschung');
  });
}
