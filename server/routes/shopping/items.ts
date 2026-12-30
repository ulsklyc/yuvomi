/**
 * Module: Shopping lists (items)
 * Purpose: the item routes under /items/:itemId and /:listId/items.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import {
  str,
  oneOf,
  url,
  textShape,
  collectErrors,
  MAX_TITLE,
  MAX_SHORT,
  MAX_TEXT,
} from '../../api/formats.ts';
import {
  markTodoOutbound,
  queueTodoDeletions,
  moveShoppingMirror,
} from '../../services/caldav-todo-outbound.js';
import { shoppingNameKey } from '../../services/kitchen-handover.js';
import { forgetReplacedName, rememberAddedName, rememberEditedName } from '../../services/shopping-known-names.ts';
import { mayWriteModule } from '../../authorize/index.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import {
  pathId,
  mirroredItems,
  pushToCalDAV,
  bodyId,
  loadCategories,
  validCategoryNames,
  loadListItems,
  ACCEPTS_NEW_ITEMS_SQL,
  ESTIMATED_PRICE_SQL,
} from './core.ts';

// --------------------------------------------------------
// Laufnummern (Migration v196): eine je Liste, bewegt von Triggern bei jeder
// Aenderung an der Liste oder ihren Artikeln. Ein offener Einkaufszettel
// fragt sie im Takt ab und laedt nach, was sich bewegt hat - ueber denselben
// GET /:listId/items wie beim Oeffnen. Die Nummer sagt DASS, nie WAS.
// --------------------------------------------------------

/** Die Laufnummer einer Liste; null, wenn es die Liste (oder ihre Zeile) nicht gibt. */
function listVersion(listId: number) {
  return db.get()
    .prepare('SELECT version FROM shopping_list_changes WHERE list_id = ?')
    .get(listId)?.version ?? null;
}

/** The estimate of every unpriced item of a list, by item id. */
function unpricedEstimates(listId: number): Map<number, number | null> {
  const rows = db.get()
    .prepare(`SELECT id, ${ESTIMATED_PRICE_SQL} FROM shopping_items WHERE list_id = ? AND price_cents IS NULL`)
    .all(listId) as { id: number; estimated_price_cents: number | null }[];
  return new Map(rows.map((row) => [row.id, row.estimated_price_cents]));
}

/**
 * Einen Schreibvorgang mit der Laufnummer VOR und NACH ihm einrahmen.
 *
 * Beides, nicht nur die neue Nummer: der Zettel, der geschrieben hat, will
 * sich das Nachladen sparen - aber nur, wenn zwischen seinem letzten Stand
 * und dieser Antwort NIEMAND SONST geschrieben hat. Das kann er allein an
 * `before` erkennen: stimmt sie mit seinem Stand ueberein, ist alles bis
 * `after` sein eigenes Werk. Die neue Nummer allein saehe fuer ihn genauso
 * aus, wenn ein anderes Geraet kurz vor ihm etwas abgehakt haette, und die
 * Aenderung ginge bis zur uebernaechsten verloren.
 *
 * Kein Transaktionsrahmen noetig: die Aufrufe hier sind synchron, und ein
 * anderer Request kommt zwischen den beiden Lesungen nicht zum Zug.
 *
 * `estimates_moved` (#3280): the write changed what another unpriced row of this
 * list is estimated at. The writer's page only knows its own row, so it has to
 * reload instead of treating everything up to `after` as already shown.
 */
function withListChange(listId: number, write: () => any) {
  const before = listVersion(listId);
  const estimates = unpricedEstimates(listId);
  const result = write();
  const moved = [...unpricedEstimates(listId)]
    .some(([id, cents]) => estimates.has(id) && estimates.get(id) !== cents);
  return {
    result,
    list_change: { list_id: Number(listId), before, after: listVersion(listId), ...(moved && { estimates_moved: true }) },
  };
}

// --------------------------------------------------------
// PATCH /api/v1/shopping/items/:itemId
// --------------------------------------------------------
// Laeden (#1003) - eine verwaltete Liste, kein Freitext.
//
// Ein Haushalt besucht wenige genug Laeden, dass Pflegen billig ist; Freitext
// ist ab der ersten Woche unordentlich ("REWE", "Rewe", "rewe City" waeren
// drei). Deshalb eine winzige CRUD-Flaeche statt eines Textfelds.
// --------------------------------------------------------

// --------------------------------------------------------
// Kaufhistorie-Helfer (#1003)
// --------------------------------------------------------

/**
 * Registriert oder aktualisiert einen Einkauf in der Historie (#1003).
 *
 * Ein Einkauf ist eine Tatsache: bezahlt in Cent, an einem Laden (optional),
 * an einem Tag. shopping_item_id haelt die Verbindung zum offenen Artikel
 * auf der Liste; wird der Artikel spaeter geloescht ("Remove checked"),
 * setzt SQLite die Spalte ueber ON DELETE SET NULL auf NULL und der Eintrag
 * bleibt dauerhaft in der Historie stehen.
 */
function recordShoppingPurchase(database: ReturnType<typeof db.get>, item: any) {
  if (!item || item.price_cents == null || !item.name?.trim()) return;

  const conn = database || db.get();
  conn.prepare(`
    INSERT INTO shopping_purchases (item_name, price_cents, store_id, shopping_item_id)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(shopping_item_id) WHERE shopping_item_id IS NOT NULL
    DO UPDATE SET
      item_name = excluded.item_name,
      price_cents = excluded.price_cents,
      store_id = excluded.store_id
  `).run(item.name.trim(), item.price_cents, item.store_id ?? null, item.id);
}

function removeShoppingPurchase(database: ReturnType<typeof db.get>, itemId: number) {
  if (!itemId) return;
  const conn = database || db.get();
  conn.prepare('DELETE FROM shopping_purchases WHERE shopping_item_id = ?').run(itemId);
}

/**
 * Validiert eine optionale Shop-ID aus dem Request-Body (`store_id` oder
 * `planned_store_id`): `null` / `''` leert das Feld, jede andere Eingabe muss
 * eine positive Ganzzahl sein, die in `shopping_stores` existiert.
 */
function parseStoreIdField(raw: unknown, fieldName: 'store_id' | 'planned_store_id'):
  | { value: number | null; error?: undefined }
  | { value?: undefined; error: { error: string; code: number; reason?: string } } {
  if (raw === null || raw === '') return { value: null };
  const n = bodyId(raw);
  if (n === null) {
    return { error: { error: `${fieldName} must be a store id.`, code: 400 } };
  }
  if (!db.get().prepare('SELECT 1 FROM shopping_stores WHERE id = ?').get(n)) {
    return { error: { error: 'Unknown store.', code: 400, reason: 'shopping_store_not_found' } };
  }
  return { value: n };
}

export function registerItemRoutes(router: any) {
  // --------------------------------------------------------
  // Artikel aktualisieren (is_checked, name, quantity, category, notes, url)
  // und auf eine andere Liste umziehen (list_id, #1700).
  // Body: { is_checked?, name?, quantity?, category?, notes?, url?, list_id? }
  // Response: { data: ShoppingItem, list_change }
  //
  // EIN UMZUG IST EIN UMZUG, KEIN LÖSCHEN UND NEU ANLEGEN: dieselbe Zeile, mit
  // Notiz, Link, Preis und Laden. Zwei Dinge gelten in der neuen Liste nicht
  // weiter und werden deshalb neu gesetzt - der Rang (er zählt je Liste und
  // Kategorie) und der Platz des Objekts auf dem CalDAV-Server: es zieht mit
  // (`moveShoppingMirror`), mit Etiketten, Alarm und allem, was daran hängt.
  //
  // `list_change` nennt die Liste, von der der Artikel KOMMT - das ist der
  // Zettel, den der Schreibende offen hat. Die Zielliste bewegt ihre Nummer
  // über denselben Trigger wie jeder andere Schreibweg.
  // --------------------------------------------------------
  router.patch('/items/:itemId', validateRequest(), (req: any, res: any) => {
    const itemId = pathId(req, 'itemId');
    const item = db.get()
      .prepare('SELECT * FROM shopping_items WHERE id = ?')
      .get(itemId);
    if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'shopping_item_not_found' });

    // Die Form der Felder prueft das Schema davor (#2810): `is_checked` ist
    // true, false, 0 oder 1, `category` Text, `quantity` und `notes` Text oder
    // null. Die Laenge zaehlt die Route nach dem Trimmen. `textShape(name)`
    // bleibt: weiter unten laeuft `name.trim()` auf dem Rohwert (Senke, nicht
    // Route).
    const body = req.body ?? {};
    const shapeErrors = collectErrors([
      textShape(body.name,     'name'),
      body.name !== undefined ? str(body.name, 'name', { max: MAX_TITLE }) : {} as { error: null },
      str(body.quantity, 'quantity', { max: MAX_SHORT, required: false }),
    ]);
    if (shapeErrors.length) return res.status(400).json({ error: shapeErrors.join(' '), code: 400 });

    const {
      is_checked = item.is_checked,
      name       = item.name,
      quantity   = item.quantity,
      category   = item.category,
      notes      = item.notes,
      url: urlVal = item.url,
    } = req.body;

    /* PREIS UND LADEN (#1003, erster Schnitt).
     *
     * Beide sind optional und werden beim ABHAKEN erfasst - das ist der
     * Augenblick, in dem die Zahl bekannt ist. Ein Preis, der beim Anlegen
     * eingetippt wird, ist eine Schaetzung; einer beim Abhaken ist eine
     * Tatsache.
     *
     * Nicht mitgeschickt heisst unveraendert, `null` loescht - dieselbe
     * Unterscheidung wie beim Rezeptbild und aus demselben Grund: sonst raeumt
     * jedes Teil-Update, etwa das blosse Umsortieren, den Preis ab.
     */
    const priceGiven = req.body.price_cents !== undefined;
    let priceCents = item.price_cents;
    if (priceGiven) {
      const roh = req.body.price_cents;
      if (roh === null || roh === '') priceCents = null;
      else {
        const n = Number(roh);
        // Ganze Cent, nicht negativ, und eine Obergrenze, damit ein Vertipper
        // nicht als Millionenbetrag in der spaeteren Historie steht.
        if (!Number.isInteger(n) || n < 0 || n > 100_000_000) {
          return res.status(400).json({ error: 'price_cents must be a whole number of cents from 0 to 100000000.', code: 400 });
        }
        priceCents = n;
      }
    }

    const storeGiven = req.body.store_id !== undefined;
    let storeId = item.store_id;
    if (storeGiven) {
      const parsed = parseStoreIdField(req.body.store_id, 'store_id');
      if (parsed.error) return res.status(parsed.error.code).json(parsed.error);
      storeId = parsed.value;
    }

    // Geplanter Laden (#2825): reine Einkaufsabsicht, fliesst nie in store_id
    // oder shopping_purchases (Kaufhistorie bleibt unveraendert).
    const plannedStoreGiven = req.body.planned_store_id !== undefined;
    let plannedStoreId = item.planned_store_id ?? null;
    if (plannedStoreGiven) {
      const parsed = parseStoreIdField(req.body.planned_store_id, 'planned_store_id');
      if (parsed.error) return res.status(parsed.error.code).json(parsed.error);
      plannedStoreId = parsed.value;
    }

    if (!name?.trim()) return res.status(400).json({ error: 'name must not be empty.', code: 400 });

    // ZIELLISTE (#1700). Nicht mitgeschickt oder die eigene Liste heisst: kein
    // Umzug. Geprüft wird hier, nicht nur im Dialog: die Route ist Teil der
    // zugesagten API. Eine Liste, die es nicht gibt, ist ein Aufruffehler wie
    // ein unbekannter Laden - der Artikel bleibt, wo er ist, statt am
    // Fremdschlüssel in einem 500 zu enden. Listen kennen keine eigene
    // Sichtbarkeit; wer hier schreibt, hat `shopping: write` (Modul-Gate) und
    // damit jede Liste des Haushalts.
    let targetListId = item.list_id;
    if (req.body.list_id !== undefined && req.body.list_id !== null) {
      const n = bodyId(req.body.list_id);
      if (n === null) {
        return res.status(400).json({ error: 'list_id must be a list id.', code: 400 });
      }
      const target = n === item.list_id ? null : db.get().prepare(
        `SELECT ${ACCEPTS_NEW_ITEMS_SQL} AS accepts_new_items FROM shopping_lists sl WHERE sl.id = ?`
      ).get(n);
      if (n !== item.list_id && !target) {
        return res.status(400).json({ error: 'Unknown list.', code: 400, reason: 'shopping_list_not_found' });
      }
      // Eine nur lesbar gespiegelte Liste ist kein Umzugsziel (#2283). Die
      // eigene Liste bleibt es: wer einen Artikel darauf bearbeitet, zieht
      // nicht um.
      if (target && !target.accepts_new_items) {
        return res.status(400).json({ error: 'list_id: this list does not accept new items.', code: 400 });
      }
      targetListId = n;
    }
    const moved = targetListId !== item.list_id;

    const validNames = validCategoryNames();
    if (category && !validNames.includes(category))
      return res.status(400).json({ error: 'Invalid category.', code: 400, reason: 'shopping_category_not_found' });

    // notes/url gleich validieren wie beim Anlegen (URL nur http/https → XSS-sicher).
    const vNotes = str(notes, 'notes', { max: MAX_TEXT, required: false });
    const vUrl   = url(urlVal, 'URL');
    const fieldErrors = collectErrors([vNotes, vUrl]);
    if (fieldErrors.length) return res.status(400).json({ error: fieldErrors.join(' '), code: 400 });

    const { list_change } = withListChange(item.list_id, () => {
      // Eine Transaktion: ein Umzug, der zwischen der Vormerkung für den
      // Server und "auf der neuen Liste" abbricht, hinterliesse einen Artikel,
      // dessen Objekt in eine Liste gezogen würde, in der er nicht steht.
      withTx(db.get(), () => {
        // VOR dem Umzug, mit der Zeile der alten Liste.
        if (moved) moveShoppingMirror(item, targetListId, req.authUserId || req.session.userId);

        db.get().prepare(`
        UPDATE shopping_items
        SET is_checked = ?, name = ?, quantity = ?, category = ?, notes = ?, url = ?,
            price_cents = ?, store_id = ?, planned_store_id = ?, list_id = ?
        WHERE id = ?
      `).run(is_checked ? 1 : 0, name.trim(), quantity ?? null, category, vNotes.value, vUrl.value,
          priceCents ?? null, storeId ?? null, plannedStoreId ?? null, targetListId, itemId);

        // Remembered names (#2806). A renamed item carries all its values to the
        // new name, any other edit only what it changed.
        const renamed = shoppingNameKey(name) !== shoppingNameKey(item.name);
        const amount = quantity || null;
        const known = {
          name,
          storedCategory: category,
          ...((renamed || category !== item.category) && { category }),
          ...((renamed || amount !== (item.quantity || null)) && { quantity: amount }),
        };
        forgetReplacedName(db.get(), item.name, name);
        // Only the quick-add says `readded`: unticking on the list is no use.
        if (req.body.readded === true && item.is_checked && !is_checked) {
          rememberAddedName(db.get(), known);
        } else if (name.trim() !== item.name.trim() || 'category' in known || 'quantity' in known) {
          rememberEditedName(db.get(), known);
        }

        // Kategoriewechsel heißt Positionswechsel: die Handsortierung zählt je
        // Kategorie (#678), der alte Rang gilt in der neuen Nachbarschaft nicht.
        // Ans Ende - dort landet in dieser Liste auch alles neu Hinzugefügte.
        // Ein Listenwechsel ebenso, und gemessen wird an der ZIELLISTE: der
        // Rang aus der alten Liste stünde dort zwischen fremden Nachbarn.
        if (moved || category !== item.category) {
          db.get().prepare(`
          UPDATE shopping_items SET sort_order = COALESCE((
            SELECT MAX(sort_order) FROM shopping_items
             WHERE list_id = ? AND category = ? AND id != ?
          ), 0) + 1 WHERE id = ?
        `).run(targetListId, category, item.id, item.id);
        }

        // KAUFHISTORIE (#1003): ein abgehakter Artikel mit Preis traegt sich
        // in die Historie ein. Ein entfernter Haken nimmt den noch unvollendeten
        // Einkauf wieder zurueck, und ein geaenderter Preis aktualisiert ihn.
        if (is_checked && priceCents !== null) {
          recordShoppingPurchase(db.get(), {
            id: itemId,
            name,
            price_cents: priceCents,
            store_id: storeId,
          });
        } else if (!is_checked || priceCents === null) {
          removeShoppingPurchase(db.get(), itemId);
        }
      });
    });

    const updated = db.get()
      .prepare(`SELECT *, ${ESTIMATED_PRICE_SQL} FROM shopping_items WHERE id = ?`)
      .get(itemId);

    // Abhaken oder Umbenennen eines gespiegelten Artikels zieht auf dem
    // CalDAV-Server nach (#617).
    // Bleibt der Artikel nach einem Umzug Spiegel, geht eine Bearbeitung aus
    // derselben Anfrage mit seinem Objekt an den neuen Platz.
    const pending = markTodoOutbound('shopping', item, updated);

    res.json({ data: updated, list_change });

    if (pending) pushToCalDAV('Änderung');
    // Wie beim Anlegen ohne Vorprüfung: ob die Zielliste gespiegelt ist, weiss
    // der Lauf selbst, und ohne offene Arbeit kehrt er sofort zurück.
    else if (moved) pushToCalDAV('Umzug');
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/items/undo-transfer
  // Nimmt einen Übertrag aus einem Nachbar-Tab der Küche zurück.
  // Body: { ids: number[], ingredient_ids?: number[], updated_items?: {id, before, after}[] }
  // - `added_ids`, `ingredient_ids` und `updated_items` aus der Transfer-Antwort.
  // Response: { data: { removed: number, restored: number } }
  //
  // Die drei erzeugenden Pfade der Küche (Vorrat, Rezept, Mahlzeit → Einkauf)
  // nehmen über DIESE Route zurück, nicht über N einzelne DELETEs. Zwei Gründe:
  //
  //   1. Ein Übertrag ist eine Handlung, also ist auch seine Rücknahme eine.
  //      Einzel-DELETEs können zur Hälfte scheitern und lassen dann einen Zustand
  //      zurück, den der Nutzer nie hergestellt hat. Hier ist es eine Transaktion.
  //   2. Der Mahlzeit-Pfad setzt beim Übertragen `meal_ingredients.on_shopping_list`.
  //      Wer nur die Einkaufsartikel löscht, lässt die Zutaten für immer als „schon
  //      übertragen" zurück - weder auf der Liste noch erneut übertragbar. Das Flag
  //      gehört zum Übertrag und muss mit ihm zurück (Audit 2026-07-30, P1-B).
  //
  // Zugeordnet wird über `added_from_meal` + Name: der Übertrag hat genau die
  // offenen Zutaten dieser Mahlzeit eingefügt, der Name ist innerhalb einer
  // Mahlzeit ihre Identität. Ein Doppelname wäre gemeinsam übertragen worden und
  // geht damit auch gemeinsam zurück.
  //
  // Fremde IDs werden still übergangen statt mit 404 quittiert: `removed` sagt,
  // was tatsächlich zurückging, und ein Undo, das mit einem Fehler endet, weil ein
  // Artikel inzwischen von Hand gelöscht wurde, wäre die schlechtere Antwort.
  // --------------------------------------------------------
  router.post('/items/undo-transfer', validateRequest(), (req: any, res: any) => {
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map(Number).filter(Number.isInteger)
      : [];
    // Seit R23 (D2) nennt der Transfer die Zutaten, die er markiert hat
    // (`ingredient_ids`), auch die uebersprungenen - sie stehen ja auf der
    // Liste. Die Ruecknahme setzt genau diese zurueck. Ohne das Feld (aeltere
    // Clients) bleibt es beim Rueckschluss ueber Mahlzeit und Name unten.
    const ingredientIds = Array.isArray(req.body?.ingredient_ids)
      ? req.body.ingredient_ids.map(Number).filter(Number.isInteger)
      : null;
    // Raised amounts (#2877) go back only where the item still shows the amount
    // the transfer wrote: what someone changed since stays theirs.
    const updatedItems: { id: number; before?: string | null; after: string }[] = Array.isArray(req.body?.updated_items) ? req.body.updated_items : [];
    if (!ids.length && !ingredientIds?.length && !updatedItems.length) return res.json({ data: { removed: 0, restored: 0 } });

    // DIESELBE GEGENRICHTUNG (#1290), aber nur fuer den Mahlzeit-Pfad. Die
    // Ruecknahme loescht Einkaufsartikel UND setzt aus Grund 2. oben
    // `meal_ingredients.on_shopping_list` zurueck - genau dann schreibt sie in
    // den Essensplan und braucht dessen Recht. Ein Vorrats- oder
    // Rezept-Uebertrag traegt kein `added_from_meal`, ruehrt den Plan nicht an
    // und bleibt ohne diese Frage erreichbar; eine pauschale Sperre haette dem
    // Einkauf das Undo seiner EIGENEN Uebertraege genommen.
    //
    // Je ID eine Abfrage statt eines `IN (...)`: die Liste kommt vom Client
    // und ist unbegrenzt, die Platzhalter-Grenze von SQLite dagegen nicht.
    const findSource = db.get().prepare('SELECT added_from_meal FROM shopping_items WHERE id = ?');
    const touchesMealPlan = Boolean(ingredientIds?.length) || ids.some((id: any) => findSource.get(id)?.added_from_meal);
    if (touchesMealPlan && !mayWriteModule(req, 'meals')) {
      return res.status(403).json({ error: 'Write access to the meal plan is required.', code: 403, reason: 'cross_module_access' });
    }

    const result = withTx(db.get(), () => {
      const findItem = db.get()
        .prepare('SELECT id, name, added_from_meal FROM shopping_items WHERE id = ?');
      const deleteItem = db.get().prepare('DELETE FROM shopping_items WHERE id = ?');
      const unmarkIngredient = db.get().prepare(`
      UPDATE meal_ingredients SET on_shopping_list = 0
      WHERE meal_id = ? AND name = ? AND on_shopping_list = 1
    `);

      const unmarkById = db.get().prepare(
        'UPDATE meal_ingredients SET on_shopping_list = 0 WHERE id = ? AND on_shopping_list = 1',
      );

      let count = 0;
      for (const id of ids) {
        const item = findItem.get(id);
        if (!item) continue;
        deleteItem.run(id);
        if (!ingredientIds && item.added_from_meal) unmarkIngredient.run(item.added_from_meal, item.name);
        count += 1;
      }
      const restore = db.get().prepare('UPDATE shopping_items SET quantity = ? WHERE id = ? AND quantity = ?');
      let restored = 0;
      // An amount changed since keeps this transfer's share, so its ingredient is
      // still on the list: unmarked, the next transfer would add it twice (#3814).
      const kept = new Set<string>();
      for (const item of updatedItems) {
        if (restore.run(item.before ?? null, item.id, item.after).changes) { restored += 1; continue; }
        const name = findItem.get(item.id)?.name;
        if (name) kept.add(shoppingNameKey(name));
      }
      const findIngredient = db.get().prepare('SELECT name FROM meal_ingredients WHERE id = ?');
      for (const id of ingredientIds ?? []) {
        if (!kept.size || !kept.has(shoppingNameKey(findIngredient.get(id)?.name))) unmarkById.run(id);
      }
      return { removed: count, restored };
    });

    res.json({ data: result });
  });

  // --------------------------------------------------------
  // DELETE /api/v1/shopping/items/:itemId
  // Einzelnen Artikel löschen.
  // Response: { ok: true }
  // --------------------------------------------------------
  router.delete('/items/:itemId', validateRequest(), (req: any, res: any) => {
    const itemId = pathId(req, 'itemId');
    const item = db.get()
      .prepare('SELECT id, list_id FROM shopping_items WHERE id = ?')
      .get(itemId);
    if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'shopping_item_not_found' });

    const queued = queueTodoDeletions('shopping', mirroredItems('id = ?', itemId));

    const { list_change } = withListChange(item.list_id, () => {
      // Ein einzeln geloeschter Artikel (z.B. per Wischgeste oder "Loeschen"
      // im Detailblatt) gilt als verworfen/nicht gekauft - sein provisorischer
      // Kauf wird entfernt (#1003). Dauerhaft in der Historie bleiben nur
      // Artikel, die ueber "Erledigte loeschen" (checked) aufgeraumt werden.
      removeShoppingPurchase(db.get(), item.id);
      db.get().prepare('DELETE FROM shopping_items WHERE id = ?').run(item.id);
    });
    res.json({ ok: true, list_change });

    if (queued) pushToCalDAV('Löschung');
  });
}

export function registerListItemRoutes(router: any) {
  // --------------------------------------------------------
  // GET /api/v1/shopping/:listId/items
  // Alle Artikel einer Liste, sortiert nach Supermarkt-Gang-Logik.
  // Abgehakte Artikel ans Ende innerhalb ihrer Kategorie, davor die von Hand
  // gesetzte Reihenfolge (#678).
  // Response: { data: ShoppingItem[], list: ShoppingList, categories: ShoppingCategory[] }
  // --------------------------------------------------------
  router.get('/:listId/items', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    const list = db.get()
      .prepare('SELECT * FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    const categories = loadCategories();
    // Die Laufnummer, zu der diese Artikel gehoeren: der Zettel sagt sie dem
    // Feed als seinen Stand. Sonst haengt es an der Reihenfolge zweier
    // Antworten beim Oeffnen - Laufnummern zuerst oder Artikel zuerst -, ob
    // eine Aenderung dazwischen bis zur uebernaechsten verloren geht.
    // Synchron mit dem Lesen der Artikel, also derselbe Stand.
    res.json({ data: loadListItems(listId, categories), list, categories, version: listVersion(list.id) });
  });

  // --------------------------------------------------------
  // PATCH /api/v1/shopping/:listId/items/reorder
  // Reihenfolge der Artikel INNERHALB einer Kategorie ändern (#678).
  // Body: { category: string, order: number[] }  (Artikel-IDs in gewünschter Reihenfolge)
  // Response: { data: ShoppingItem[], categories: ShoppingCategory[] }
  //
  // Je Kategorie und nicht über die ganze Liste: die Kategorie-Reihenfolge ist
  // bereits ein eigener Griff (shopping_categories.sort_order, umsortierbar im
  // Kategorie-Manager) und bildet den Ladenweg ab. Ein zweiter, listenweiter Rang
  // daneben hätte zwei Aussagen über dieselbe Reihenfolge gemacht.
  //
  // Die Anfrage muss ALLE Artikel der Kategorie nennen. Eine Teilmenge würde die
  // Ränge der Ausgelassenen mit den neu vergebenen kollidieren lassen - danach
  // entschiede wieder created_at, und der Zug wäre teilweise verpufft.
  // --------------------------------------------------------
  router.patch('/:listId/items/reorder', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    const list = db.get()
      .prepare('SELECT id FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    const { category, order } = req.body;
    if (!Array.isArray(order) || order.length === 0)
      return res.status(400).json({ error: 'order must be a non-empty array of ids.', code: 400 });

    // Ganze Zahlen ab 1 prueft das Schema davor (#2810); die Typpruefung von
    // `order` darueber bleibt, `map` und die Schleife laufen auf dem Rohwert.
    const ids = order.map(Number);
    if (new Set(ids).size !== ids.length)
      return res.status(400).json({ error: 'order must not contain an id twice.', code: 400 });

    // oneOf lässt Leerwerte durch (es validiert optionale Felder); hier ist die
    // Kategorie der Geltungsbereich der Ränge und damit Pflicht.
    if (!category) return res.status(400).json({ error: 'category is required.', code: 400 });
    const vCat = oneOf(category, validCategoryNames(), 'category');
    if (vCat.error) return res.status(400).json({ error: vCat.error, code: 400 });

    // Die Kategorie ist der Geltungsbereich der Ränge - eine fremde ID darin
    // würde einen Artikel einer anderen Liste oder Kategorie umnummerieren.
    const own = db.get()
      .prepare('SELECT id FROM shopping_items WHERE list_id = ? AND category = ?')
      .all(listId, vCat.value)
      .map((r: any) => r.id);
    const ownSet = new Set(own);
    if (ids.some((id) => !ownSet.has(id)))
      return res.status(400).json({ error: 'order contains items outside this list or category.', code: 400 });
    if (ids.length !== own.length)
      return res.status(400).json({ error: 'order must contain every item of the category.', code: 400 });

    const update = db.get().prepare('UPDATE shopping_items SET sort_order = ? WHERE id = ?');
    const { list_change } = withListChange(listId, () => {
      withTx(db.get(), () => {
        // Ab 1: die 0 bleibt dem Trigger als Marke "noch nicht eingeordnet".
        ids.forEach((id, idx) => update.run(idx + 1, id));
      });
    });

    const categories = loadCategories();
    res.json({ data: loadListItems(listId, categories), categories, list_change });
  });

  // --------------------------------------------------------
  // POST /api/v1/shopping/:listId/items
  // Artikel zur Liste hinzufügen.
  // Body: { name, quantity?, category?, notes?, url? }
  // Response: { data: ShoppingItem }
  // --------------------------------------------------------
  router.post('/:listId/items', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    const list = db.get()
      .prepare('SELECT id FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    // Ohne Kategorie faellt der Artikel auf "Sonstiges", solange der Haushalt
    // diese Kategorie noch hat - erst wenn sie umbenannt oder geloescht wurde,
    // auf die LETZTE nach Gang-Reihenfolge. Nur "letzte" reicht nicht: POST
    // /categories haengt Neues bei MAX(sort_order)+1 an, die letzte Kategorie
    // ist also schlicht die zuletzt angelegte ("Baumarkt"), nicht die neutrale
    // Sammelkategorie. Es kursierten drei Definitionen des Standards (hier:
    // letzte; Quick-Add-Client: der NAME via DEFAULT_CATEGORY_NAME; Loesch-
    // Rueckfall: erste) - diese Regel deckt sich mit dem Client und der
    // Absicht von #548. Der Quick-Add-Client schickt die Kategorie ohnehin
    // immer explizit mit; dieser Rueckfall greift nur, wenn sie fehlt (z.B.
    // direkter API-Aufruf).
    const validNames = validCategoryNames();
    const defaultCat = (validNames.includes('Sonstiges') ? 'Sonstiges' : validNames.at(-1)) ?? 'Sonstiges';
    const requestedCat = req.body.category || defaultCat;

    const vName  = str(req.body.name, 'name', { max: MAX_TITLE });
    const vQty   = str(req.body.quantity, 'quantity', { max: MAX_SHORT, required: false });
    const vCat   = oneOf(requestedCat, validNames, 'category');
    const vNotes = str(req.body.notes, 'notes', { max: MAX_TEXT, required: false });
    const vUrl   = url(req.body.url, 'URL');
    // Die Form (Text, bei `quantity` und `notes` auch null) prueft das Schema
    // davor (#2810); `str()` machte bis dahin aus 5 den Namen "5".
    const errors = collectErrors([vName, vQty, vCat, vNotes, vUrl]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    let plannedStoreId: number | null = null;
    if (req.body.planned_store_id !== undefined) {
      const parsed = parseStoreIdField(req.body.planned_store_id, 'planned_store_id');
      if (parsed.error) return res.status(parsed.error.code).json(parsed.error);
      plannedStoreId = parsed.value;
    }

    const { result, list_change } = withListChange(listId, () => withTx(db.get(), () => {
      const info = db.get().prepare(`
      INSERT INTO shopping_items (list_id, name, quantity, category, notes, url, planned_store_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(listId, vName.value, vQty.value, vCat.value || defaultCat, vNotes.value, vUrl.value, plannedStoreId);
      // A fallback category or an amount not sent leaves the remembered one.
      rememberAddedName(db.get(), {
        name: vName.value!,
        category: req.body.category ? vCat.value : undefined,
        storedCategory: vCat.value || defaultCat,
        quantity: req.body.quantity === undefined ? undefined : vQty.value,
      });
      return info;
    }));

    const item = db.get()
      .prepare(`SELECT *, ${ESTIMATED_PRICE_SQL} FROM shopping_items WHERE id = ?`)
      .get(result.lastInsertRowid);
    res.status(201).json({ data: item, list_change });
    // Gehört die Liste zu einer gespiegelten CalDAV-Liste, wandert der neue
    // Artikel gleich mit (#831) - sonst hinge er bis zum nächsten Sync-Intervall
    // fest, während Umbenennen und Abhaken sofort hinausgehen.
    pushToCalDAV('Neuer Einkaufsartikel');
  });
}

export function registerCheckedItemsRoute(router: any) {
  // --------------------------------------------------------
  // DELETE /api/v1/shopping/:listId/items/checked
  // Abgehakte Artikel aus einer Liste löschen.
  // Body (optional): { ids: number[] } - nur diese, sonst alle abgehakten.
  // Response: { deleted: number, list_change }
  // --------------------------------------------------------
  router.delete('/:listId/items/checked', validateRequest(), (req: any, res: any) => {
    const listId = pathId(req, 'listId');
    const list = db.get()
      .prepare('SELECT id FROM shopping_lists WHERE id = ?')
      .get(listId);
    if (!list) return res.status(404).json({ error: 'List not found.', code: 404, reason: 'shopping_list_not_found' });

    // Ohne Body: alles, was beim Eintreffen abgehakt ist. Mit `{ ids }`: nur
    // diese - und auch davon nur, was abgehakt ist und zu dieser Liste
    // gehoert. Der Zettel schickt die IDs, die er selbst entfernt hat: im
    // Undo-Fenster kann jemand anderes einen weiteren Artikel abhaken (den
    // die Auffrischung dann herbringt), und der ginge sonst mit - und das
    // Zuruecknehmen brachte nur den eigenen Schnappschuss zurueck.
    let ids = null;
    if (req.body?.ids !== undefined) {
      if (!Array.isArray(req.body.ids) || req.body.ids.length === 0)
        return res.status(400).json({ error: 'ids must be a non-empty array of item ids.', code: 400 });
      ids = req.body.ids.map(Number);
      if (ids.some((id: any) => !Number.isInteger(id) || id <= 0))
        return res.status(400).json({ error: 'ids may only contain item ids.', code: 400 });
    }
    // The ids go in as one JSON parameter (Refs #2810): one placeholder per id broke at
    // SQLite's 32766 host parameters with a 500.
    const idList = ids ? sqlInList(ids) : null;
    const scope = idList
      ? { where: `list_id = ? AND is_checked = 1 AND id IN (${idList.sql})`, params: [listId, idList.param] }
      : { where: 'list_id = ? AND is_checked = 1', params: [listId] };

    const queued = queueTodoDeletions('shopping', mirroredItems(scope.where, ...scope.params));

    const { result, list_change } = withListChange(listId, () => {
      // Bevor die Zeilen geloescht werden (#1003): alle noch nicht erfassten
      // abgehakten Artikel mit Preis in die Historie eintragen.
      const pricedItems = db.get().prepare(`
      SELECT id, name, price_cents, store_id
      FROM shopping_items
      WHERE ${scope.where} AND price_cents IS NOT NULL
    `).all(...scope.params);
      for (const pItem of pricedItems) {
        recordShoppingPurchase(db.get(), pItem);
      }

      return db.get().prepare(`
      DELETE FROM shopping_items WHERE ${scope.where}
    `).run(...scope.params);
    });
    res.json({ deleted: result.changes, list_change });

    if (queued) pushToCalDAV('Löschung');
  });
}
