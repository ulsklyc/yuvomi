/**
 * Modul: Vorrat (Pantry)
 * Zweck: REST-API für Vorratsartikel und Lagerorte (#596)
 * Abhängigkeiten: express, server/db.js, public/shared/pantry-units.ts (isomorph)
 *
 * Routen-Reihenfolge: statische Pfade (/locations, /import-shopping) stehen vor
 * dynamischen (/:itemId), damit Express korrekt matcht - dasselbe Muster wie im
 * Einkaufs-Router.
 *
 * Kein Eigentümer-Gate: der Vorrat ist Haushaltsbesitz wie die Einkaufsliste,
 * nicht Privatbesitz wie ein Rezept. Wer die Milch aus dem Kühlschrank nimmt,
 * muss sie auch ausbuchen dürfen, egal wer sie eingetragen hat. `created_by`
 * bleibt als Herkunftsnachweis erhalten.
 *
 * Every write of a batch's name, unit or category puts the batch into its
 * household product in the same transaction (assignPantryProduct, #1448).
 *
 * THE MINIMUM IS THE PRODUCT'S (#1448, step 3). A batch read returns
 * `min_quantity` as its product's value (MIRRORED_MIN), and a batch write that
 * carries `min_quantity` writes it through to the product
 * (writeMinimumThrough), for the deprecation window named in the CHANGELOG:
 * refusing it would break a client that worked yesterday. The batch's own
 * column is still written as before, but nothing reads it any more.
 *
 * validateRequest() checks every request against its schema in
 * server/openapi/paths/pantry.js before the handler runs (#2810); the handlers
 * check only what the schema cannot say (empty or too long after trimming,
 * calendar day, category table, location and item in the database). Unexpected
 * errors go to the central error handler.
 */

import express from 'express';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { str, oneOf, date, id as idParam, collectErrors, MAX_TITLE, MAX_TEXT, MAX_SHORT } from '../api/formats.ts';
import { normalizePantryUnit, normalizePantryQuantity, convertPantryQuantity, MAX_PANTRY_QUANTITY } from '../../public/shared/pantry-units.ts';
import { syncPantryExpiryReminder, resolvePantryAccess } from '../services/pantry-reminders.js';
import {
  assignPantryProduct, productKey, writeMinimumThrough, deletePantryBatch, loadPantryProduct,
  editPantryProduct, mergePantryProducts, deletePantryProductWithBatches,
} from '../services/pantry-products.js';
import { restoreTakenFromPantry } from '../services/pantry-take.js';
import { todayKey as householdToday, householdTimeZone, utcToWall } from '../utils/timezone.js';
import { mayReadModule } from '../authorize/index.ts';
import { validateRequest } from '../api/validate-request.ts';
import { categoryIconName } from '../services/icon-name.js';

const router = express.Router();

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

function loadLocations() {
  return db.get().prepare('SELECT * FROM pantry_locations ORDER BY sort_order ASC, id ASC').all();
}

/**
 * The household products with the number of batches each one has (#1448). A
 * product outlives its last batch, so this is the only place a product without
 * batches can be seen: the stock page shows it as out of stock. The batches
 * themselves stay in `data`; this list only names the products, with their
 * minimum and the sum of their batches (`total_quantity`, 0 without a batch),
 * the two numbers low and out are read from (step 3), and `match_count`, the
 * number of ingredient wordings the household has confirmed for it (step 4):
 * deleting the product deletes them, and the undo toast says so. The status
 * itself is not sent: its rule lives in public/utils/pantry-status.ts and in
 * the kitchen count, and a third copy would be one more to keep equal.
 */
function loadProducts() {
  return db.get().prepare(`
    SELECT p.id, p.name, p.unit, p.category, p.min_quantity,
           COUNT(pi.id) AS batch_count, ROUND(COALESCE(SUM(pi.quantity), 0), 2) AS total_quantity,
           (SELECT COUNT(*) FROM pantry_product_matches m WHERE m.product_id = p.id) AS match_count
    FROM pantry_products p
    LEFT JOIN pantry_items pi ON pi.product_id = p.id
    GROUP BY p.id
    ORDER BY p.name COLLATE NOCASE ASC, p.id ASC
  `).all();
}

function loadCategories() {
  return db.get().prepare('SELECT * FROM shopping_categories ORDER BY sort_order ASC').all();
}

function validCategoryNames() {
  return loadCategories().map((c) => c.name);
}

/**
 * `min_quantity` of a batch as read through the API: its product's minimum
 * (#1448, step 3). Listed after `pi.*`, so it takes the place of the batch's
 * own column. A batch without a product (written by an older version, until the
 * next start adopts it) keeps its own.
 */
const MIRRORED_MIN = 'CASE WHEN pi.product_id IS NULL THEN pi.min_quantity ELSE pp.min_quantity END AS min_quantity';

function getItem(itemId) {
  return db.get().prepare(`
    SELECT pi.*, ${MIRRORED_MIN}
    FROM pantry_items pi LEFT JOIN pantry_products pp ON pp.id = pi.product_id
    WHERE pi.id = ?
  `).get(itemId);
}

/**
 * Kurze Fassade auf server/services/pantry-reminders.js: die Regel, WANN ein
 * Artikel meldet, steht dort - sie wird auch vom Push-Lauf gebraucht, der den
 * ganzen Bestand nachzieht, und darf deshalb nicht im Router wohnen.
 */
function syncReminder(item, access = null, today = null) {
  // `clampToNextMorning`: auf DIESEM Weg hat gerade jemand gehandelt. Ein
  // frisch gekaufter Joghurt mit fünf Tagen MHD bekäme sonst nie eine Meldung,
  // weil sein Vorlauf schon verstrichen ist - die Begründung steht am
  // Vergangenheits-Riegel in server/services/pantry-reminders.js.
  syncPantryExpiryReminder(db.get(), item, new Date(), access, { clampToNextMorning: true, today });
}

/**
 * Artikel in Anzeige-Reihenfolge: nach Lagerort-Sortierung, ortlose ans Ende,
 * innerhalb des Ortes alphabetisch (NOCASE). Dieselbe Reihenfolge, die die
 * Seite gruppiert rendert - der Client muss nichts nachsortieren.
 */
function loadItems() {
  return db.get().prepare(`
    SELECT pi.*, ${MIRRORED_MIN}, pl.name AS location_name, pl.icon AS location_icon
    FROM pantry_items pi
    LEFT JOIN pantry_products pp ON pp.id = pi.product_id
    LEFT JOIN pantry_locations pl ON pl.id = pi.location_id
    ORDER BY
      CASE WHEN pi.location_id IS NULL THEN 1 ELSE 0 END,
      pl.sort_order ASC,
      pi.name COLLATE NOCASE ASC,
      pi.id ASC
  `).all();
}

/**
 * Validiert die Felder eines Artikels. `partial: true` lässt fehlende Felder
 * unangetastet (PATCH), sonst gelten die Defaults für ein neues Objekt.
 * @param {any} body
 * @param {{ partial?: boolean, current?: Record<string, any>|null }} [opts]
 * @returns {{ values: Record<string, any>, errors: string[] }}
 */
function validateItemFields(body, { partial = false, current = null } = {}) {
  const values = {};
  const results = [];

  if (!partial || body.name !== undefined) {
    const vName = str(body.name, 'name', { max: MAX_TITLE });
    results.push(vName);
    values.name = vName.value;
  }

  // `quantity` und `min_quantity` sind laut Schema endliche Zahlen ab 0 (#2810):
  // Text, null, Wahrheitswert und negative Werte weist validateRequest() ab.
  if (!partial || body.quantity !== undefined) {
    // Weggelassen (nur bei POST/PUT): "Artikel ohne Mengenangabe" heißt
    // 1 Stück, nicht "leer".
    const fallbackQty = partial ? Number(current?.quantity ?? 1) : 1;
    values.quantity = normalizePantryQuantity(body.quantity ?? fallbackQty, { fallback: 1 });
  }

  // Einheit normalisiert statt validiert - siehe pantry-units.js.
  if (!partial || body.unit !== undefined) {
    values.unit = normalizePantryUnit(body.unit ?? current?.unit);
  }

  if (!partial || body.location_id !== undefined) {
    if (body.location_id === null || body.location_id === '' || body.location_id === undefined) {
      values.location_id = null;
    } else {
      const vLoc = idParam(body.location_id, 'location_id');
      results.push(vLoc);
      if (vLoc.value !== null) {
        const exists = db.get().prepare('SELECT id FROM pantry_locations WHERE id = ?').get(vLoc.value);
        if (!exists) results.push({ error: 'Location not found.' });
      }
      values.location_id = vLoc.value;
    }
  }

  if (!partial || body.category !== undefined) {
    const names = validCategoryNames();
    const fallback = current?.category ?? names[names.length - 1] ?? 'Sonstiges';
    const requested = body.category || fallback;
    const vCat = oneOf(requested, names, 'category');
    results.push(vCat);
    values.category = vCat.value ?? fallback;
  }

  if (!partial || body.expires_on !== undefined) {
    const vExp = date(body.expires_on, 'expires_on');
    results.push(vExp);
    values.expires_on = vExp.value;
  }

  // ONLY WHEN SENT, also on a full update (#2883): an older client's PUT
  // without the field keeps the date. After the household's today is refused,
  // except a stored date sent back unchanged (the household can move west).
  if (body.purchased_on !== undefined) {
    const vBought = date(body.purchased_on, 'purchased_on');
    results.push(vBought);
    if (vBought.value && vBought.value !== current?.purchased_on && vBought.value > householdToday(db.get())) {
      results.push({ error: 'The purchase date cannot be in the future.' });
    }
    values.purchased_on = vBought.value;
  }

  // ONLY WHEN SENT, also on a full update and on create: the minimum is the
  // product's, so a body without it leaves the product's minimum alone instead
  // of clearing it for every batch (an older client's PUT without the field, a
  // new batch of a product that has one). Sent as null or '', it clears.
  if (body.min_quantity !== undefined) {
    values.min_quantity = body.min_quantity === null ? null : normalizePantryQuantity(body.min_quantity, { fallback: 0 });
  }

  if (!partial || body.notes !== undefined) {
    const vNotes = str(body.notes, 'notes', { max: MAX_TEXT, required: false });
    results.push(vNotes);
    values.notes = vNotes.value;
  }

  return { values, errors: collectErrors(results) };
}

// --------------------------------------------------------
// GET /api/v1/pantry/locations
// Alle Lagerorte in Sortierreihenfolge.
// Response: { data: PantryLocation[] }
// --------------------------------------------------------
router.get('/locations', validateRequest(), (_req, res) => {
  res.json({ data: loadLocations() });
});

// --------------------------------------------------------
// POST /api/v1/pantry/locations
// Body: { name, icon? }
// Response: { data: PantryLocation }
// --------------------------------------------------------
router.post('/locations', validateRequest(), (req, res) => {
  const vName = str(req.body.name, 'name', { max: MAX_SHORT });
  if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

  const existing = db.get()
    .prepare('SELECT id FROM pantry_locations WHERE name = ? COLLATE NOCASE')
    .get(vName.value);
  if (existing) return res.status(409).json({ error: 'Storage location already exists.', code: 409, reason: 'pantry_location_exists' });

  const vIcon = categoryIconName(req.body.icon);
  if (vIcon.error) return res.status(400).json({ error: vIcon.error, code: 400 });

  const maxOrder = db.get()
    .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM pantry_locations')
    .get().m;

  const result = db.get()
    .prepare('INSERT INTO pantry_locations (name, icon, sort_order) VALUES (?, ?, ?)')
    .run(vName.value, vIcon.value ?? 'package', maxOrder + 1);

  res.status(201).json({
    data: db.get().prepare('SELECT * FROM pantry_locations WHERE id = ?').get(result.lastInsertRowid),
  });
});

// --------------------------------------------------------
// PATCH /api/v1/pantry/locations/reorder
// Body: { order: number[] }  (IDs in gewünschter Reihenfolge)
// Response: { data: PantryLocation[] }
// --------------------------------------------------------
router.patch('/locations/reorder', validateRequest(), (req, res) => {
  // Laut Schema eine nicht leere Liste von IDs (ganze Zahl oder Ziffern-Text, #2810).
  const { order } = req.body;
  const update = db.get().prepare('UPDATE pantry_locations SET sort_order = ? WHERE id = ?');
  withTx(db.get(), () => {
    order.forEach((locId, idx) => update.run(idx, locId));
  });

  res.json({ data: loadLocations() });
});

// --------------------------------------------------------
// PUT /api/v1/pantry/locations/:locId
// Body: { name?, icon? }
// Response: { data: PantryLocation }
// --------------------------------------------------------
router.put('/locations/:locId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.locId, 'locId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  const loc = db.get().prepare('SELECT * FROM pantry_locations WHERE id = ?').get(vId.value);
  if (!loc) return res.status(404).json({ error: 'Storage location not found.', code: 404, reason: 'pantry_location_not_found' });

  const vIcon = categoryIconName(req.body.icon, loc.icon);
  if (vIcon.error) return res.status(400).json({ error: vIcon.error, code: 400 });

  // Only the icon: the stored name is not sent back and cannot undo a rename.
  if (req.body.name === undefined && req.body.icon !== undefined) {
    const icon = vIcon.value ?? loc.icon;
    db.get().prepare('UPDATE pantry_locations SET icon = ? WHERE id = ?').run(icon, loc.id);
    return res.json({ data: { ...loc, icon } });
  }

  const vName = str(req.body.name, 'name', { max: MAX_SHORT });
  const errors = collectErrors([vName]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const conflict = db.get()
    .prepare('SELECT id FROM pantry_locations WHERE name = ? COLLATE NOCASE AND id != ?')
    .get(vName.value, loc.id);
  if (conflict) return res.status(409).json({ error: 'Storage location already exists.', code: 409, reason: 'pantry_location_exists' });

  db.get()
    .prepare('UPDATE pantry_locations SET name = ?, icon = ? WHERE id = ?')
    .run(vName.value, vIcon.value ?? loc.icon, loc.id);

  res.json({ data: db.get().prepare('SELECT * FROM pantry_locations WHERE id = ?').get(loc.id) });
});

// --------------------------------------------------------
// DELETE /api/v1/pantry/locations/:locId
// Artikel behalten ihren Bestand und werden ortlos (ON DELETE SET NULL).
// Der letzte verbleibende Ort kann nicht gelöscht werden.
// Response: { ok: true, orphaned: number }
// --------------------------------------------------------
router.delete('/locations/:locId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.locId, 'locId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  const loc = db.get().prepare('SELECT * FROM pantry_locations WHERE id = ?').get(vId.value);
  if (!loc) return res.status(404).json({ error: 'Storage location not found.', code: 404, reason: 'pantry_location_not_found' });

  const total = db.get().prepare('SELECT COUNT(*) AS c FROM pantry_locations').get().c;
  if (total <= 1) return res.status(400).json({ error: 'The last storage location cannot be deleted.', code: 400, reason: 'pantry_location_last' });

  const orphaned = db.get()
    .prepare('SELECT COUNT(*) AS c FROM pantry_items WHERE location_id = ?')
    .get(loc.id).c;

  db.get().prepare('DELETE FROM pantry_locations WHERE id = ?').run(loc.id);

  res.json({ ok: true, orphaned });
});

/**
 * Lesen der Einkaufsliste fuer /import-shopping, vor validateRequest() (#2810).
 * @param {any} req
 * @param {any} res
 * @param {() => void} next
 */
function requireShoppingRead(req, res, next) {
  if (!mayReadModule(req, 'shopping')) {
    return res.status(403).json({ error: 'Read access to the shopping list is required.', code: 403, reason: 'cross_module_access' });
  }
  return next();
}

// --------------------------------------------------------
// POST /api/v1/pantry/import-shopping
// Übernimmt abgehakte Artikel einer Einkaufsliste in den Vorrat.
// Body: { list_id, items: [{ shopping_item_id, quantity?, unit?, location_id?, expires_on?, target_item_id?, create_new? }] }
//
// Löscht bewusst NICHTS in der Einkaufsliste: das erledigt der Client danach
// über das bestehende DELETE /shopping/:listId/items/checked. So bleibt ein
// `pantry:write`-Token auf den Vorrat beschränkt und kann keine Einkaufsdaten
// entfernen.
//
// LESEN BRAUCHT DAS LESERECHT DER QUELLE. Der Pfad-Guard misst diese Route als
// `pantry`; Name und Kategorie der Einkaufsartikel stehen danach im Vorrat.
// Deshalb fragt die Route selbst nach `shopping: read` (beide Achsen), und
// zwar vor der Listensuche, damit ein 404 keine Listen-ID bestaetigt - als
// Routen-Middleware (requireShoppingRead) VOR validateRequest() (#2810): ohne
// das Recht bleibt es 403 fuer jeden Rumpf, nie ein 400, das Felder nennt.
//
// EIN UNBEKANNTER LAGERORT IST EIN 400, KEIN 500 (#2810). Bis dahin lief eine
// `location_id` eines Orts, den es nicht (mehr) gibt - etwa in einer anderen
// Sitzung geloescht, waehrend der Dialog offen stand -, in den Fremdschluessel
// und rollte als 500 zurueck. Jetzt prueft die Route jeden Ort vor dem
// Schreiben und antwortet wie POST /pantry mit `Location not found.`; nichts
// wird teilweise uebernommen.
// Response: { data: { added, merged, skipped, changes } }
//
// ZIELZEILE (#1630). Mit `target_item_id` geht die Menge direkt in genau diese
// Vorratszeile, ohne Namensabgleich und ohne Einheiten-Umrechnung: weicht die
// Einheit ab, antwortet die Route mit 400 (`pantry_unit_mismatch`); fehlt die
// Zeile, mit 400 (`pantry_target_not_found`). Mit `create_new: true` wird
// bewusst eine neue Zeile angelegt, selbst wenn eine passende Charge existiert.
// Beide duerfen nicht kombiniert werden (400). Ohne beides gilt unveraendert
// der bestehende Abgleich (R23, D3).
//
// ZUSAMMENFUEHREN (R23, D3). Eine Zeile wandert in eine bestehende Charge, wenn
// Name (normalisiert wie das Produkt: productKey), Lagerort und Einheit passen -
// vertraeglich heisst gleich ODER umrechenbar (g/kg, ml/l; die Menge wird in
// die Einheit der Charge umgerechnet) - und das MHD gleich ist oder eins von
// beiden fehlt (dann gilt das gesetzte). Bis R23 musste alles exakt gleich
// sein, Name per NOCASE (nur ASCII): der Critique-Lauf ergab 6 Dubletten aus
// 10 Artikeln ("Milch 1 l" neben "Milch 1000 ml", "Butter" ohne MHD neben
// "Butter" mit MHD).
//
// `changes` traegt das Rueckgaengig (POST /pantry/import-shopping/undo): je
// Zeile, ob sie neu ist oder wie viel sie wo dazugelegt hat und ob dabei ein
// MHD gesetzt wurde. Die Ruecknahme zieht genau das wieder ab, statt einen
// alten Stand zurueckzuschreiben - was jemand in der Zwischenzeit an der
// Charge geaendert hat, bleibt.
// --------------------------------------------------------
/**
 * The day a ticked shopping item was bought, as the household counts it (#2883).
 * `updated_at` is when it was ticked off, or the last later change to the row:
 * an edit, but also sorting or renaming its category. The day can then be too
 * late, at most the day it is put away; the tick itself is not stored.
 * @param {{ updated_at: string }} source
 * @param {string} zone
 * @param {string} today
 */
function tripDay(source, zone, today) {
  const day = utcToWall(source.updated_at, zone)?.date;
  return day && day < today ? day : today;
}

/**
 * The purchase date of a batch after `added` went into it (#2883). Food safety:
 * old stock must never look fresh. An empty batch takes the new day. Stock that
 * is still there keeps the older day, and stays undated when it had none.
 * @param {{ quantity: number, purchased_on: string|null }} batch
 * @param {string} boughtOn
 * @param {number} added
 */
function purchaseDateAfter(batch, boughtOn, added) {
  if (!(added > 0)) return batch.purchased_on;
  if (!(Number(batch.quantity) > 0)) return boughtOn;
  return batch.purchased_on && boughtOn < batch.purchased_on ? boughtOn : batch.purchased_on;
}

router.post('/import-shopping', requireShoppingRead, validateRequest(), (req, res) => {
  const vList = idParam(req.body.list_id, 'list_id');
  if (vList.error) return res.status(400).json({ error: vList.error, code: 400 });

  const list = db.get().prepare('SELECT id FROM shopping_lists WHERE id = ?').get(vList.value);
  if (!list) return res.status(404).json({ error: 'List not found.', code: 404 });

  // Laut Schema eine Liste von Objekten oder weggelassen (#2810).
  const entries = req.body.items ?? [];
  if (!entries.length) return res.json({ data: { added: 0, merged: 0, skipped: 0, changes: [] } });

  const checked = db.get()
    .prepare('SELECT * FROM shopping_items WHERE list_id = ? AND is_checked = 1')
    .all(vList.value);
  const checkedById = new Map(checked.map((i) => [i.id, i]));

  // Jeder Ort und jede Zielzeile einer Zeile, die geschrieben wird, muss es
  // geben (und bei target_item_id muss die Einheit exakt uebereinstimmen) - vor
  // der Transaktion, damit ein Fehler keinen Teilimport hinterlaesst.
  const locationOf = (/** @type {any} */ entry) => (entry.location_id ? Number(entry.location_id) || null : null);
  const targetIdOf = (/** @type {any} */ entry) => (entry.target_item_id != null ? Number(entry.target_item_id) : null);
  const locationExists = db.get().prepare('SELECT id FROM pantry_locations WHERE id = ?');
  const findTarget = db.get().prepare('SELECT id, quantity, unit, expires_on, purchased_on FROM pantry_items WHERE id = ?');
  for (const entry of entries) {
    if (!checkedById.has(Number(entry?.shopping_item_id))) continue;
    const targetId = targetIdOf(entry);
    const createNew = entry?.create_new === true;
    if (targetId !== null && createNew) {
      return res.status(400).json({ error: 'Cannot combine target_item_id and create_new.', code: 400, reason: 'pantry_target_conflict' });
    }
    if (targetId !== null) {
      const target = findTarget.get(targetId);
      if (!target) {
        return res.status(400).json({ error: 'Target pantry item not found.', code: 400, reason: 'pantry_target_not_found' });
      }
      const entryUnit = normalizePantryUnit(entry.unit);
      if (target.unit !== entryUnit) {
        return res.status(400).json({ error: 'Unit does not match the target pantry item.', code: 400, reason: 'pantry_unit_mismatch' });
      }
    }
    const locationId = locationOf(entry);
    if (locationId !== null && !locationExists.get(locationId)) {
      return res.status(400).json({ error: 'Location not found.', code: 400 });
    }
  }

  const userId = req.authUserId || req.session.userId;
  const categoryNames = validCategoryNames();
  const fallbackCategory = categoryNames[categoryNames.length - 1] ?? 'Sonstiges';

  // Die Rechte EINMAL fuer den ganzen Import aufloesen, nicht je Zeile: die
  // Schleife laeuft synchron in einer Transaktion, und bei vierzig Eintraegen
  // und vier Mitgliedern waeren das ein paar hundert Abfragen, die alle
  // dieselbe Antwort geben.
  const access = resolvePantryAccess(db.get());
  // `today` genauso EINMAL wie die Rechte: es kostet sonst je Importzeile
  // eine sync_config-Abfrage plus zwei Intl.DateTimeFormat-Konstruktionen,
  // und die Schleife laeuft synchron in einer Transaktion.
  const today = householdToday(db.get());
  const zone = householdTimeZone(db.get());

  const result = withTx(db.get(), () => {
    const sameLocation = db.get().prepare(
      'SELECT id, name, quantity, unit, expires_on, purchased_on FROM pantry_items WHERE location_id IS ? ORDER BY id ASC',
    );
    const bump = db.get().prepare('UPDATE pantry_items SET quantity = ?, expires_on = ?, purchased_on = ?, version = version + 1 WHERE id = ?');
    const insert = db.get().prepare(`
      INSERT INTO pantry_items (name, quantity, unit, location_id, category, expires_on, purchased_on, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Die beste passende Charge: gleiche Einheit und gleiches MHD vor gleicher
    // Einheit vor umrechenbarer Einheit - "Milch 1 l" landet lieber bei der
    // Literpackung als bei den 500 ml daneben.
    const findMatch = (name, unit, locationId, expiresOn) => {
      const key = productKey(name);
      if (!key) return null;
      let best = null;
      let bestRank = Infinity;
      for (const row of sameLocation.all(locationId)) {
        if (productKey(row.name) !== key) continue;
        if (convertPantryQuantity(1, unit, row.unit) === null) continue;
        if (row.expires_on && expiresOn && row.expires_on !== expiresOn) continue;
        const rank = (row.unit === unit ? 0 : 2) + (row.expires_on === expiresOn ? 0 : 1);
        if (rank < bestRank) { best = row; bestRank = rank; }
      }
      return best;
    };
    const changes = [];

    let added = 0, merged = 0, skipped = 0;

    for (const entry of entries) {
      const source = checkedById.get(Number(entry?.shopping_item_id));
      // Nicht abgehakt, fremde Liste oder inzwischen gelöscht → still übergehen.
      if (!source) { skipped += 1; continue; }

      const quantity = normalizePantryQuantity(entry.quantity, { fallback: 1 });
      const unit = normalizePantryUnit(entry.unit);
      const locationId = locationOf(entry);
      const targetId = targetIdOf(entry);
      const createNew = entry?.create_new === true;
      // KALENDARISCH prüfen, nicht nur die Form: `date()` ist dieselbe
      // Funktion, die POST/PUT/PATCH benutzen. Die rohe Regex liess ein
      // '2027-02-30' durch - vorher nur eine unsinnige Zeile, seit die
      // Erinnerung mit dem Datum RECHNET ein Fehler mitten in der
      // Transaktion, der den ganzen Import zurückrollt.
      //
      // DER ARTIKEL KOMMT TROTZDEM AN, nur ohne MHD. Er selbst ist in
      // Ordnung - Name, Menge und Kategorie stammen aus der Einkaufsliste,
      // kaputt ist allein das Datum. Die Zeile zu verwerfen hiesse: jemand
      // hakt den Joghurt ab, drückt Übernehmen, und der Joghurt fehlt im
      // Vorrat. Ein Artikel ohne Ablaufdatum ist der kleinere Verlust, und
      // es ist der Zustand, den der Vorrat für die Mehrheit seiner Zeilen
      // ohnehin kennt.
      const expiresOn = date(entry.expires_on, 'expires_on').value;
      const category = categoryNames.includes(source.category) ? source.category : fallbackCategory;

      // Gleicher Name, gleicher Ort, vertraegliche Einheit, MHD gleich oder
      // eins leer → dieselbe Charge, also aufaddieren (Regel im Kopf). Zwei
      // VERSCHIEDENE MHDs sind zwei Chargen und bekommen eigene Zeilen.
      // Eine gewaehlte Zielzeile (#1630) ersetzt die Suche; ihre Einheit ist
      // oben geprueft, die Umrechnung unten laesst die Menge also wie sie ist.
      let match = null;
      if (targetId !== null) match = findTarget.get(targetId);
      else if (!createNew) match = findMatch(source.name, unit, locationId, expiresOn);
      if (match) {
        const added = normalizePantryQuantity(convertPantryQuantity(quantity, unit, match.unit), { fallback: quantity });
        const expiresSet = !match.expires_on && Boolean(expiresOn);
        const purchasedOn = purchaseDateAfter(match, tripDay(source, zone, today), added);
        bump.run(
          normalizePantryQuantity(Number(match.quantity) + added, { fallback: added }),
          match.expires_on ?? expiresOn,
          purchasedOn,
          match.id,
        );
        changes.push({ pantry_item_id: match.id, kind: 'merged', quantity_added: added, expires_set: expiresSet,
          // Only when the date changed, so the undo knows what to put back.
          ...(purchasedOn !== match.purchased_on && { purchased_on: purchasedOn, purchased_previous: match.purchased_on }),
        });
        // Eine aufgefüllte Charge kann von Menge 0 zurückkommen - dann ist die
        // Erinnerung wieder fällig, die das Ausbuchen abgeräumt hat.
        syncReminder(getItem(match.id), access, today);
        merged += 1;
      } else {
        const inserted = insert.run(source.name, quantity, unit, locationId, category, expiresOn, tripDay(source, zone, today), userId);
        assignPantryProduct(db.get(), inserted.lastInsertRowid, { userId });
        syncReminder(getItem(inserted.lastInsertRowid), access, today);
        changes.push({ pantry_item_id: Number(inserted.lastInsertRowid), kind: 'added' });
        added += 1;
      }
    }

    // The version this take-over leaves behind, where it moved the date: the undo
    // sees by it whether anyone wrote to the batch since (#4062). After the
    // loop, because two rows can go into the same batch.
    const datedChanges = changes.map((change) => (change.purchased_previous === undefined
      ? change : { ...change, version: getItem(change.pantry_item_id).version }));
    return { added, merged, skipped, changes: datedChanges };
  });

  res.json({ data: result });
});

// --------------------------------------------------------
// POST /api/v1/pantry/import-shopping/undo
// Nimmt eine Uebernahme aus dem Einkauf zurueck (R23, D3).
// Body: { changes } - die `changes` aus der Antwort von /import-shopping.
// Response: { data: { removed, reduced } }
//
// Neu angelegte Chargen werden geloescht (samt Erinnerung, wie DELETE /:itemId),
// aufgefuellte um genau ihren Zuwachs verringert, und ein MHD, das erst die
// Uebernahme gesetzt hat, faellt wieder weg. Abgezogen statt zurueckgeschrieben:
// wer im Fenster des Toasts selbst an der Charge drehte, behaelt seine Aenderung.
// Was inzwischen weg ist, wird still uebergangen - `removed`/`reduced` sagen,
// was tatsaechlich zurueckging (dieselbe Regel wie /shopping/items/undo-transfer).
//
// Kein Lesen des Einkaufs, also kein zweiter Riegel: die Route schreibt nur in
// den Vorrat und gehoert damit allein dessen Schreibrecht (Pfad-Guard).
// --------------------------------------------------------
router.post('/import-shopping/undo', validateRequest(), (req, res) => {
  // Die Form sagt das Schema (#2810): `changes` ist Pflicht und eine Liste von
  // Objekten mit `pantry_item_id` (ganze Zahl) und `kind` (`added`/`merged`),
  // `quantity_added` eine Zahl, `expires_set` ein Wahrheitswert. Still
  // uebergangen wird hier nur, was es nicht sagt: eine ID unter 1 und ein
  // `merged` ohne `quantity_added`.
  const changes = req.body.changes
    .map((/** @type {any} */ c) => {
      // The date the take-over set and the one before it (#2883). Without a
      // readable previous day there is nothing to put back.
      const boughtPrev = date(c.purchased_previous, 'purchased_previous');
      return {
        id: c.pantry_item_id,
        kind: c.kind,
        quantity: c.quantity_added,
        expiresSet: c.expires_set === true,
        boughtSet: c.purchased_previous === undefined || boughtPrev.error ? undefined : c.purchased_on,
        boughtBefore: boughtPrev.value,
        version: c.version,
      };
    })
    .filter((/** @type {any} */ c) => c.id > 0 && (c.kind === 'added' || Number.isFinite(c.quantity)));
  if (!changes.length) return res.json({ data: { removed: 0, reduced: 0 } });

  const access = resolvePantryAccess(db.get());
  const today = householdToday(db.get());

  const result = withTx(db.get(), () => {
    const reduce = db.get().prepare('UPDATE pantry_items SET quantity = ?, expires_on = ?, version = version + 1 WHERE id = ?');
    const redate = db.get().prepare('UPDATE pantry_items SET purchased_on = ? WHERE id = ?');
    // Newest first: two rows of one take-over can move the same batch's date
    // twice. Only while the date is still the one the take-over set. A fresher
    // day comes back only if nobody has written to the batch since (#4062): a
    // second take-over can leave the same date standing, and its stock must not
    // look fresher than it is. An older day is always the safe one.
    for (const change of changes.toReversed()) {
      if (change.kind !== 'merged' || !change.boughtSet || change.boughtBefore > today) continue;
      const item = getItem(change.id);
      const fresher = change.boughtBefore > change.boughtSet;
      if (!item || (fresher && change.version !== undefined && item.version !== change.version)) continue;
      if (item.purchased_on === change.boughtSet) redate.run(change.boughtBefore, change.id);
    }
    let removed = 0;
    let reduced = 0;
    for (const change of changes) {
      const item = getItem(change.id);
      if (!item) continue;
      if (change.kind === 'added') {
        // The row with its expiry reminder, as DELETE /:itemId (deletePantryBatch).
        deletePantryBatch(db.get(), change.id);
        removed += 1;
        continue;
      }
      const quantity = normalizePantryQuantity(Number(item.quantity) - change.quantity, { fallback: 0 });
      reduce.run(quantity, change.expiresSet ? null : item.expires_on, change.id);
      syncReminder(getItem(change.id), access, today);
      reduced += 1;
    }
    return { removed, reduced };
  });

  res.json({ data: result });
});

// --------------------------------------------------------
// POST /api/v1/pantry/take/undo
// Nimmt ein „Aus dem Vorrat nehmen" eines Rezepts zurueck
// (POST /recipes/:id/take-from-pantry).
// Body: { changes } - die `changes` aus dessen Antwort.
// Response: { data: { restored } }
//
// Je Zeile kommt genau die abgezogene Menge wieder dazu - dazugelegt statt
// zurueckgeschrieben, wie bei /import-shopping/undo: wer im Fenster des Toasts
// selbst an der Zeile drehte, behaelt seine Aenderung. Was inzwischen weg ist,
// wird still uebergangen. Schreibt nur in den Vorrat, also allein dessen
// Schreibrecht (Pfad-Guard).
// --------------------------------------------------------
router.post('/take/undo', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  // Die Form sagt das Schema: `changes` ist Pflicht, je Eintrag eine ganze
  // Zahl `pantry_item_id` und eine Zahl `quantity_taken` ab 0.
  const changes = req.body.changes
    .filter((/** @type {any} */ c) => c.pantry_item_id > 0 && Number.isFinite(c.quantity_taken) && c.quantity_taken > 0);
  if (!changes.length) return res.json({ data: { restored: 0 } });

  const result = withTx(db.get(), () => restoreTakenFromPantry(db.get(), changes));
  res.json({ data: result });
});

// --------------------------------------------------------
// GET /api/v1/pantry
// Alle Vorratsartikel plus Lagerorte und Kategorien in einem Roundtrip.
// Der Ablauf-/Bestands-Status wird bewusst NICHT hier berechnet: "abgelaufen"
// hängt am lokalen Datum des Nutzers, der Server rechnet in UTC.
// `products` names the household products with their number of batches,
// including products without batches (#1448).
// Response: { data: PantryItem[], products: [], locations: [], categories: [] }
// --------------------------------------------------------
router.get('/', validateRequest(), (_req, res) => {
  res.json({ data: loadItems(), products: loadProducts(), locations: loadLocations(), categories: loadCategories() });
});

// --------------------------------------------------------
// PATCH /api/v1/pantry/products/:productId
// Body: { name?, unit?, category?, min_quantity? }
// Edits a household product once for all its batches (#1448, step 5): a new
// name, unit or category is written to every batch (each one whose fields
// change gets `version + 1`, #3388); quantities stay as they are, a unit change
// relabels. A name and unit that belong to another product are refused with
// 409 and `reason` `pantry_product_exists`, carrying that product in `data`:
// that would be a merge, which the client asks for on its own (POST
// .../merge). Behind the pantry write permission like every PATCH under /pantry.
// Response: { data: PantryProduct }
// --------------------------------------------------------
router.patch('/products/:productId', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const vId = idParam(req.params.productId, 'productId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const productId = /** @type {number} */ (vId.value);

  // The schema holds the shape (#2810); what it cannot say: empty after
  // trimming, the category table.
  /** @type {{ name?: string, unit?: string, category?: string, min_quantity?: number|null }} */
  const changes = {};
  /** @type {Array<{ error: string|null }>} */
  const results = [];
  if (req.body.name !== undefined) {
    const vName = str(req.body.name, 'name', { max: MAX_TITLE });
    results.push(vName);
    changes.name = /** @type {string} */ (vName.value);
  }
  if (req.body.unit !== undefined) changes.unit = normalizePantryUnit(req.body.unit);
  if (req.body.category !== undefined) {
    const vCat = oneOf(req.body.category, validCategoryNames(), 'category');
    results.push(vCat);
    changes.category = /** @type {string} */ (vCat.value);
  }
  if (req.body.min_quantity !== undefined) {
    changes.min_quantity = req.body.min_quantity === null ? null : normalizePantryQuantity(req.body.min_quantity, { fallback: 0 });
  }
  const errors = collectErrors(results);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const outcome = withTx(db.get(), () => {
    const result = editPantryProduct(db.get(), productId, changes);
    return result.status === 'ok' ? { ...result, product: loadPantryProduct(db.get(), productId) } : result;
  }, { immediate: true });

  if (outcome.status === 'not_found') return res.status(404).json({ error: 'Product not found.', code: 404 });
  if (outcome.status === 'exists') {
    return res.status(409).json({
      error: 'Another product already has this name and unit; merge the two instead.',
      code: 409,
      reason: 'pantry_product_exists',
      data: loadPantryProduct(db.get(), outcome.other.id),
    });
  }
  res.json({ data: outcome.product });
});

// --------------------------------------------------------
// POST /api/v1/pantry/products/:productId/merge
// Body: { into } - the product that stays
// Merges a product into another one (#1448, step 5): its batches move there
// and take the target's name and category, its recipe matches move with them,
// the target keeps its minimum and takes the source's only when it has none,
// and the source is deleted. Both in the same unit, else 409 and `reason`
// `pantry_product_unit_mismatch`; a product into itself is a 400
// `pantry_product_merge_same`. One transaction.
// Response: { data: PantryProduct, batches, matches }
// --------------------------------------------------------
router.post('/products/:productId/merge', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const vId = idParam(req.params.productId, 'productId');
  const vInto = idParam(req.body.into, 'into');
  const errors = collectErrors([vId, vInto]);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const outcome = withTx(db.get(), () => {
    const result = mergePantryProducts(db.get(), /** @type {number} */ (vId.value), /** @type {number} */ (vInto.value));
    return result.status === 'ok' ? { ...result, product: loadPantryProduct(db.get(), /** @type {number} */ (vInto.value)) } : result;
  }, { immediate: true });

  if (outcome.status === 'not_found') return res.status(404).json({ error: 'Product not found.', code: 404 });
  if (outcome.status === 'same') {
    return res.status(400).json({ error: 'A product cannot be merged into itself.', code: 400, reason: 'pantry_product_merge_same' });
  }
  if (outcome.status === 'unit_mismatch') {
    return res.status(409).json({
      error: 'The two products have different units; change the unit of one of them first.',
      code: 409,
      reason: 'pantry_product_unit_mismatch',
    });
  }
  res.json({ data: outcome.product, batches: outcome.batches, matches: outcome.matches });
});

// --------------------------------------------------------
// DELETE /api/v1/pantry/products/:productId[?batches=N]
// Deletes a household product (#1448). Without `batches` only a product whose
// last batch is gone (brought forward from step 5): one that still has
// batches is refused with 409 and `reason` `pantry_product_has_batches`, so
// the ON DELETE CASCADE on `pantry_items.product_id` never takes stock with
// it. With `batches=N` (step 5) the product goes with its batches, but only
// when it has exactly N, the number the person confirmed; otherwise 409 and
// `reason` `pantry_product_batches_changed` with the current `count`. Each
// batch is deleted the way DELETE /:itemId deletes one (deletePantryBatch),
// so its expiry reminder goes too, which the cascade would skip (review note
// on #2023). Count and delete run in one transaction: a batch written in
// between cannot slip under the check. The household's recipe matches on the
// product go with it (ON DELETE CASCADE on `pantry_product_matches.product_id`,
// #1448 part 4): the ingredients stay in their recipes, unmatched. Behind the
// pantry write permission like every DELETE under /pantry (module gate in
// server/index.js).
// Response: 204
// --------------------------------------------------------
router.delete('/products/:productId', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const vId = idParam(req.params.productId, 'productId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  // The schema holds it to a whole number from 0 (#2810).
  const confirmed = req.query.batches === undefined ? null : Number(req.query.batches);

  const outcome = withTx(db.get(), () => {
    const product = db.get().prepare('SELECT id FROM pantry_products WHERE id = ?').get(vId.value);
    if (!product) return { status: 404 };
    const { batches } = db.get()
      .prepare('SELECT COUNT(*) AS batches FROM pantry_items WHERE product_id = ?').get(vId.value);
    if (confirmed === null && batches > 0) return { status: 409, kind: 'has_batches', batches };
    if (confirmed !== null && confirmed !== batches) return { status: 409, kind: 'changed', batches };
    deletePantryProductWithBatches(db.get(), /** @type {number} */ (vId.value));
    return { status: 204 };
  }, { immediate: true });

  if (outcome.status === 404) return res.status(404).json({ error: 'Product not found.', code: 404 });
  if (outcome.status === 409 && outcome.kind === 'changed') {
    return res.status(409).json({
      error: 'The product has a different number of batches now; nothing was deleted.',
      code: 409,
      reason: 'pantry_product_batches_changed',
      count: outcome.batches,
    });
  }
  if (outcome.status === 409) {
    return res.status(409).json({
      error: 'The product still has batches; delete them first.',
      code: 409,
      reason: 'pantry_product_has_batches',
      count: outcome.batches,
    });
  }
  res.status(204).end();
});

// --------------------------------------------------------
// POST /api/v1/pantry
// Body: { name, quantity?, unit?, location_id?, category?, expires_on?, purchased_on?, min_quantity?, notes? }
// Response: { data: PantryItem }
// --------------------------------------------------------
router.post('/', validateRequest(), (req, res) => {
  const { values, errors } = validateItemFields(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  // Schreiben und Erinnerung in EINER Transaktion, wie in
  // server/routes/inventory/items.js: sonst kann der Artikel stehen und die
  // Erinnerung fehlen, ohne dass die Antwort davon erzählt.
  const created = withTx(db.get(), () => {
    const result = db.get().prepare(`
      INSERT INTO pantry_items
        (name, quantity, unit, location_id, category, expires_on, purchased_on, min_quantity, notes, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      values.name, values.quantity, values.unit, values.location_id,
      values.category, values.expires_on, values.purchased_on ?? null, values.min_quantity ?? null, values.notes,
      req.authUserId || req.session.userId
    );
    assignPantryProduct(db.get(), result.lastInsertRowid, { userId: req.authUserId || req.session.userId });
    // A new batch sets its product's minimum only with a number: a create
    // without one (or with an empty field) leaves the minimum of an existing
    // product alone, it cannot know better than the product.
    if (values.min_quantity != null) writeMinimumThrough(db.get(), result.lastInsertRowid, values.min_quantity);
    const item = getItem(result.lastInsertRowid);
    syncReminder(item);
    return item;
  });

  res.status(201).json({ data: created });
});

// --------------------------------------------------------
// PUT /api/v1/pantry/:itemId
// Vollständiges Update (Bearbeiten-Formular).
// Response: { data: PantryItem }
// --------------------------------------------------------
router.put('/:itemId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.itemId, 'itemId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  const item = getItem(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404 });

  const { values, errors } = validateItemFields(req.body, { current: item });
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
  const minGiven = 'min_quantity' in values;

  const updated = withTx(db.get(), () => {
    db.get().prepare(`
      UPDATE pantry_items
      SET name = ?, quantity = ?, unit = ?, location_id = ?, category = ?,
          expires_on = ?, purchased_on = CASE WHEN ? THEN ? ELSE purchased_on END,
          min_quantity = CASE WHEN ? THEN ? ELSE min_quantity END, notes = ?,
          version = version + 1
      WHERE id = ?
    `).run(
      values.name, values.quantity, values.unit, values.location_id,
      values.category, values.expires_on,
      'purchased_on' in values ? 1 : 0, values.purchased_on ?? null, minGiven ? 1 : 0, values.min_quantity ?? null, values.notes, item.id
    );
    // A changed name or unit moves the batch to the matching product (#1448).
    // The category reaches the product only when this edit changed it: the
    // form sends every field, and an expiry edit must not push the batch's
    // old category over one set later through another batch.
    assignPantryProduct(db.get(), item.id, {
      userId: req.authUserId || req.session.userId,
      syncCategory: values.category !== item.category,
    });
    // Sent, the minimum goes to the product the batch belongs to now.
    if (minGiven) writeMinimumThrough(db.get(), item.id, values.min_quantity);
    const fresh = getItem(item.id);
    syncReminder(fresh);
    return fresh;
  });

  res.json({ data: updated });
});

// --------------------------------------------------------
// PATCH /api/v1/pantry/:itemId
// Teil-Update. Trägt den ±-Stepper der Liste: ein Feld statt eines
// Vollobjekts, damit ein Tap keine ganze Zeile überschreibt.
// Optional `expected_version` (#3388): prüft in derselben Transaktion gegen
// `pantry_items.version` und lehnt veraltete absolute Schreibvorgänge mit 409
// samt aktuellem Artikel (`data`) ab.
// Response: { data: PantryItem }
// --------------------------------------------------------
router.patch('/:itemId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.itemId, 'itemId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  const expectedVersion = req.body.expected_version;

  const outcome = withTx(db.get(), () => {
    const item = getItem(vId.value);
    if (!item) return { status: 404 };

    const { values, errors } = validateItemFields(req.body, { partial: true, current: item });
    if (errors.length) return { status: 400, error: errors.join(' ') };

    if (expectedVersion !== undefined && item.version !== expectedVersion) {
      return { status: 409, item };
    }

    // Die Spaltennamen stammen aus dem festen Schlüsselvorrat von
    // validateItemFields, nicht aus dem Request-Body - kein Injection-Pfad.
    const fields = Object.keys(values);
    if (!fields.length) return { status: 200, item };

    db.get().prepare(`
      UPDATE pantry_items SET ${fields.map((f) => `${f} = ?`).join(', ')}, version = version + 1 WHERE id = ?
    `).run(...fields.map((f) => values[f]), item.id);

    // The stepper writes only the quantity and leaves the product alone. A
    // name or unit moves the batch to the matching product, a category is
    // the product's too (#1448).
    if (fields.some((f) => f === 'name' || f === 'unit' || f === 'category')) {
      assignPantryProduct(db.get(), item.id, {
        userId: req.authUserId || req.session.userId,
        syncCategory: fields.includes('category') && values.category !== item.category,
      });
    }
    if (fields.includes('min_quantity')) writeMinimumThrough(db.get(), item.id, values.min_quantity);

    // Auch der ±-Stepper landet hier: wer den letzten Joghurt ausbucht, soll
    // nicht in fünf Tagen an sein Ablaufdatum erinnert werden.
    const fresh = getItem(item.id);
    syncReminder(fresh);
    return { status: 200, item: fresh };
  }, { immediate: true });

  if (outcome.status === 404) return res.status(404).json({ error: 'Item not found.', code: 404 });
  if (outcome.status === 400) return res.status(400).json({ error: outcome.error, code: 400 });
  if (outcome.status === 409) {
    return res.status(409).json({
      error: 'The pantry item changed since you last read it.',
      code: 409,
      reason: 'pantry_item_changed',
      data: outcome.item,
    });
  }

  res.json({ data: outcome.item });
});

/**
 * Moves a batch's quantity by `delta` in SQL, from the quantity stored at that
 * moment, never from one a browser last saw (#1891): two people taking from the
 * same batch at once both count. The result is rounded to two decimals like
 * every quantity and stays between 0 and MAX_PANTRY_QUANTITY. The reminder is
 * synced as on the stepper path: taking the last of a batch clears its expiry
 * reminder, putting some back brings it back.
 * @param {number} itemId
 * @param {number} delta
 * @returns {{ item: any, moved: number } | null} the batch afterwards and the
 *   amount that really moved (less than asked when it hit 0 or the cap); null
 *   when the batch does not exist
 */
function shiftQuantity(itemId, delta) {
  return withTx(db.get(), () => {
    const before = getItem(itemId);
    if (!before) return null;
    db.get()
      .prepare('UPDATE pantry_items SET quantity = MIN(?, MAX(0, ROUND(quantity + ?, 2))), version = version + 1 WHERE id = ?')
      .run(MAX_PANTRY_QUANTITY, delta, itemId);
    const item = getItem(itemId);
    syncReminder(item);
    const moved = normalizePantryQuantity(Math.abs(Number(item.quantity) - Number(before.quantity)), { fallback: 0 });
    return { item, moved };
  });
}

// --------------------------------------------------------
// POST /api/v1/pantry/:itemId/take
// Body: { amount } - how much was taken, in the unit of the batch (#1891)
// Response: { data: PantryItem, taken }
//
// THE SERVER SUBTRACTS. The request carries the amount taken, not the new
// quantity, so it does not depend on what the sender last saw: two takes of
// 30 g from 250 g leave 190 g in whichever order they arrive. The fixed steps
// of the stepper stay on PATCH with `quantity`.
//
// MORE THAN IS THERE GOES TO 0, it is not refused: what was taken is gone from
// the shelf, and a refusal would leave a row that is known to be wrong. The
// answer says how much was really taken (`taken`, less than `amount` then), the
// app says so and its undo puts exactly that back. The schema refuses an amount
// of 0, a negative one and one that is not a number (`validation`).
// --------------------------------------------------------
router.post('/:itemId/take', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const vId = idParam(req.params.itemId, 'itemId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  const outcome = shiftQuantity(/** @type {number} */ (vId.value), -normalizePantryQuantity(req.body.amount, { fallback: 0 }));
  if (!outcome) return res.status(404).json({ error: 'Item not found.', code: 404 });

  res.json({ data: outcome.item, taken: outcome.moved });
});

// --------------------------------------------------------
// POST /api/v1/pantry/:itemId/take/undo
// Body: { amount } - the `taken` of a take (#1891)
// Response: { data: PantryItem }
//
// Puts the amount back, added in SQL like the take subtracts, so a step or a
// take someone made in between stays (the rule of /import-shopping/undo).
// --------------------------------------------------------
router.post('/:itemId/take/undo', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const vId = idParam(req.params.itemId, 'itemId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  const outcome = shiftQuantity(/** @type {number} */ (vId.value), normalizePantryQuantity(req.body.amount, { fallback: 0 }));
  if (!outcome) return res.status(404).json({ error: 'Item not found.', code: 404 });

  res.json({ data: outcome.item });
});

// --------------------------------------------------------
// DELETE /api/v1/pantry/:itemId
// Response: 204
// --------------------------------------------------------
router.delete('/:itemId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.itemId, 'itemId');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });

  // `reminders` hat keinen Fremdschlüssel auf die Entität - entity_id ist
  // über sechs Tabellen hinweg polymorph, ein FK könnte nur auf eine davon
  // zeigen. Aufräumen ist deshalb Sache des Löschenden: deletePantryBatch()
  // nimmt Zeile und Erinnerung zusammen, auch für ein Produkt, das mit seinen
  // Chargen geht (#1448, Schritt 5).
  const removed = withTx(db.get(), () => deletePantryBatch(db.get(), /** @type {number} */ (vId.value)));
  if (!removed) return res.status(404).json({ error: 'Item not found.', code: 404 });

  res.status(204).end();
});

export default router;
