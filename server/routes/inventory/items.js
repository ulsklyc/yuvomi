/**
 * Modul: Inventar – Gegenstaende
 * Zweck: CRUD + Liste + Dokument-/Buchungsverknuepfung (Stufen 1-3). Keine
 *        Abo-Verknuepfung, die kommt in einer spaeteren Stufe.
 *
 * Inventar ist Haushaltseigentum wie der Vorrat; created_by ist der
 * Herkunftsnachweis (nullable, ON DELETE SET NULL) - und seit R23 (D5) auch die
 * Antwort auf "eigen": ohne `inventory_edit_others` aendert ein Konto nur
 * Gegenstaende, die es angelegt hat, ohne `inventory_view_prices` fehlen
 * Kaufpreis und Waehrung in jeder Antwort (server/authorize/).
 */

import express from 'express';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { mayChangeRecord, requestHasCapability, sendNotOwner } from '../../authorize/index.ts';
import {
  str, oneOf, num, date, id as idParam, collectErrors, MAX_TITLE, MAX_TEXT, MAX_SHORT,
} from '../../api/formats.ts';
import {
  assertDocumentLinkTargetsAvailable, documentLinksFor, documentLinksOf, documentViewer, loadDocumentLinks, replaceDocumentLinks,
  sendDocumentLinkRefusal,
} from '../../services/document-links.js';
import { sendDocumentDeletionConflict } from '../../services/document-deletion-lock.js';
import {
  visibleEntry, linkabilityError, entryHasLinks, entryCurrency, linkEntry, unlinkEntry, budgetViewer,
  loadLinkedEntriesForItems, loadLinkedEntries, computeTotal,
} from './entry-links.js';
import { warrantyEndDate, reminderDateForWarranty } from '../../services/inventory-deadlines.js';
import { dataUrlContentMatches } from '../../utils/file-signature.js';
import { todayKey } from '../../utils/timezone.js';
import {
  validateTrackedDatesInput, writeTrackedDates, removeTrackedDateReminders, loadTrackedDates, loadTrackedDatesForItems,
} from './item-dates.js';
import {
  validateServiceLogInput, validateCompletionInput, odometerBaselineExcluding, loadServiceLog, createServiceLogEntry,
  updateServiceLogEntry, deleteServiceLogEntry, completeTrackedDate, loadHistory,
} from './service-log.js';
import { MAX_PHOTO_LENGTH } from './fields.js';
import { validateRequest } from '../../api/validate-request.ts';

const router = express.Router();

// Kein log-und-500-catch je Route: ein unerwarteter Fehler (SQLite) geht an den
// zentralen Fehlerhandler (server/middleware/error-handler.js), der ihn mit
// Methode und Routenmuster loggt und 500 mit dem festen Satz antwortet. Nur
// POST und PUT fangen die zwei Dokument-Faelle mit eigener Antwort (409
// Loeschsperre, 403 Verknuepfung ohne Recht) und werfen den Rest weiter.

const CURRENCY_RE = /^[A-Z]{3}$/;
const PHOTO_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const DOCS = { table: 'inventory_item_documents', ownerColumn: 'item_id' };

const WARRANTY_REMINDER_OFFSET_DAYS = 30;

/**
 * Erinnerungs-Lebenszyklus, identisches Muster wie server/routes/subscriptions.js
 * #syncReminder: bei jedem Schreiben erst löschen, dann - falls die Bedingungen
 * greifen - neu anlegen. Kein Diffing, keine Sonderfälle für "nur ein Feld hat
 * sich geändert".
 */
function syncReminder(item) {
  const database = db.get();
  database.prepare(`
    DELETE FROM reminders WHERE entity_type = 'inventory_item' AND entity_id = ?
  `).run(item.id);

  if (!item.purchase_date || item.warranty_months == null || !item.created_by) return;

  const warrantyEnd = warrantyEndDate(item.purchase_date, item.warranty_months);
  const remindAt = reminderDateForWarranty(warrantyEnd, WARRANTY_REMINDER_OFFSET_DAYS);

  // Bereits vergangene Erinnerungstermine nicht anlegen (Design-Doc §4): sonst
  // nagt ein zurückdatiertes Altgerät sofort nach dem Anlegen. remind_at ist
  // naiv-UTC (siehe public/utils/reminder-offset.ts) - ein 'Z'-Suffix macht den
  // Vergleich gegen Date.now() korrekt statt einen zweiten Zeitzonen-Offset einzuführen.
  if (new Date(`${remindAt}Z`).getTime() <= Date.now()) return;

  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('inventory_item', ?, ?, ?)
  `).run(item.id, remindAt, item.created_by);
}

/** Gleiches Muster wie server/routes/subscriptions.js#budgetCurrency(). */
function householdCurrency() {
  return db.get().prepare("SELECT value FROM sync_config WHERE key = 'currency'").get()?.value || 'EUR';
}

/** Gleiche Regel wie server/routes/birthdays.js#validatePhotoData - ein
 *  einzelnes optionales Bild je Datensatz, gleiche Groessen-/Typgrenze. */
function validatePhotoData(val) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  const s = String(val).trim();
  if (s.length > MAX_PHOTO_LENGTH) return { value: null, error: 'Photo is too large.' };
  if (!PHOTO_RE.test(s)) return { value: null, error: 'Photo must be a valid image data URL.' };
  // Der Regex prueft die Deklaration, diese Zeile den Inhalt (#937).
  if (!dataUrlContentMatches(s)) return { value: null, error: 'Photo content does not match its image type.' };
  return { value: s, error: null };
}

function validCategoryKeys() {
  return db.get().prepare('SELECT key FROM inventory_categories').all().map((r) => r.key);
}

/** Traegt DIESE Kategorie den Kilometerstand (Review #1257: eine Eigenschaft
 *  der Kategorie-Zeile, kein hartcodierter Vergleich gegen 'vehicles' - eine
 *  geloeschte oder umbenannte Kategorie bricht die Funktion damit nicht mehr,
 *  und ein selbst angelegtes Fahrzeug-Aequivalent kann sie ebenso tragen). */
function categoryTracksOdometer(key) {
  return db.get().prepare('SELECT tracks_odometer FROM inventory_categories WHERE key = ?').get(key)?.tracks_odometer === 1;
}

function findLocation(/** @type {number} */ id) {
  return db.get().prepare('SELECT * FROM inventory_locations WHERE id = ?').get(id);
}

/**
 * Ortspfad fuer die Anzeige, z. B. "Keller · Regal 2" fuer einen Unterort,
 * "Garage" fuer einen Top-Ebene-Ort. NULL fuer ortlose Gegenstaende.
 */
function locationPath(locationId, find = findLocation) {
  if (locationId == null) return null;
  const loc = find(locationId);
  if (!loc) return null;
  if (loc.parent_id == null) return loc.name;
  const parent = find(loc.parent_id);
  return parent ? `${parent.name} · ${loc.name}` : loc.name;
}

// PREISE NUR MIT RECHT (R23, D5). Wie die Betraege der Haushaltshilfe: die
// Felder fehlen in der Antwort, statt leer dazustehen - ein `null` hiesse
// "kein Preis eingetragen", und das waere eine Falschaussage. Verknuepfte
// Buchungen bleiben Sache des Budgetrechts (`budgetViewer`), wie bisher.
const PRICE_FIELDS = ['purchase_price', 'currency'];

function viewsPrices(req) {
  return requestHasCapability(db.get(), req, 'inventory_view_prices');
}

function withoutPrices(item) {
  if (!item) return item;
  const out = { ...item };
  for (const field of PRICE_FIELDS) delete out[field];
  return out;
}

function presentItem(item, req, prices = viewsPrices(req)) {
  return prices ? item : withoutPrices(item);
}

// FREMDES NUR LESEN (R23, D5): jeder Schreibweg auf einen bestehenden
// Gegenstand - Felder, Buchungen, Fristen, Wartungsbuch, Loeschen.
function refuseForeignItem(req, res, item) {
  const me = req.authUserId || req.session?.userId;
  const own = item?.created_by != null && Number(item.created_by) === Number(me);
  if (mayChangeRecord(db.get(), req, 'inventory_edit_others', own)) return false;
  sendNotOwner(res);
  return true;
}

/** @param {Parameters<typeof computeTotal>[0]} links */
function linkedTotals(links) {
  const { total, conversion } = computeTotal(links);
  return { linked_entries_total: total, ...(conversion ? { linked_entries_conversion: conversion } : {}) };
}

// `viewer` ist `documentViewer(req)`: Belege folgen dem Dokumentenrecht (#1358).
// `budget` ist `budgetViewer(req)`: verknuepfte Buchungen folgen dem Budgetrecht.
function loadItem(id, budget, viewer) {
  const item = db.get().prepare('SELECT * FROM inventory_items WHERE id = ?').get(id);
  if (!item) return null;
  const category = db.get().prepare('SELECT name, icon, label_key FROM inventory_categories WHERE key = ?').get(item.category);
  const linkedEntries = loadLinkedEntries(item.id, budget);
  return {
    ...item,
    category_name: category?.name ?? item.category,
    category_icon: category?.icon ?? 'package',
    category_label_key: category?.label_key ?? null,
    location_path: locationPath(item.location_id),
    attachments: documentLinksFor(db.get(), { ...DOCS, ownerId: item.id, viewer }),
    linked_entries: linkedEntries,
    ...linkedTotals(linkedEntries),
    tracked_dates: loadTrackedDates(item.id),
  };
}

function loadItems({ category, locationId, status, q } = {}, budget, viewer) {
  const clauses = [];
  const params = [];
  if (category !== undefined) { clauses.push('ii.category = ?'); params.push(category); }
  if (locationId !== undefined) { clauses.push('ii.location_id = ?'); params.push(locationId); }
  if (status !== undefined) { clauses.push('ii.status = ?'); params.push(status); }
  if (q) {
    // account_username ist mitgesucht (#1004): das Feld traegt kein Geheimnis,
    // und "wo ist das Geraet, das unter dieser Adresse laeuft" ist genau die
    // Frage, fuer die es angelegt wurde.
    clauses.push('(ii.name LIKE ? OR ii.brand LIKE ? OR ii.model LIKE ? OR ii.serial_number LIKE ? OR ii.account_username LIKE ?)');
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.get().prepare(`
    SELECT ii.*, ic.name AS category_name, ic.icon AS category_icon, ic.label_key AS category_label_key
    FROM inventory_items ii
    LEFT JOIN inventory_categories ic ON ic.key = ii.category
    ${where}
    ORDER BY ii.name COLLATE NOCASE ASC
  `).all(...params);
  const byItem = loadDocumentLinks(db.get(), { ...DOCS, ownerIds: rows.map((r) => r.id), viewer });
  const entriesByItem = loadLinkedEntriesForItems(rows.map((r) => r.id), budget);
  const datesByItem = loadTrackedDatesForItems(rows.map((r) => r.id));
  const locations = new Map(db.get().prepare('SELECT * FROM inventory_locations').all().map((/** @type {{id: number}} */ l) => [l.id, l]));
  const findLoaded = (/** @type {number} */ id) => locations.get(id);
  return rows.map((row) => {
    const linkedEntries = entriesByItem.get(row.id) || [];
    return {
      ...row,
      location_path: locationPath(row.location_id, findLoaded),
      attachments: documentLinksOf(byItem, row.id, viewer),
      linked_entries: linkedEntries,
      ...linkedTotals(linkedEntries),
      tracked_dates: datesByItem.get(row.id) || [],
    };
  });
}

/**
 * Validiert die Felder eines Gegenstands fuer ein volles Replace (POST wie PUT
 * identisch). Ein weggelassenes Feld wird NULL/Default - kein Feld behaelt den
 * Altwert (siehe die erste, einfachere Inventar-Version dieses Projekts, wo genau
 * diese Inkonsistenz per Review-Fund korrigiert werden musste).
 *
 * Typ, Werteliste und Grenzen prueft vorher das Schema der Operation
 * (validateRequest(), server/openapi/paths/inventory.js, #2810): `condition`,
 * `status` und `odometer_unit` sind Werte ihrer Liste (aus fields.js) oder
 * `null`/`""`, `warranty_months` eine ganze Zahl 0..600, `odometer` eine ganze
 * Zahl, `location_id` eine ganze Zahl, Ziffern-Text oder `null`. Hier bleibt,
 * was das Schema nicht sagen kann: Leere und Laenge nach dem Trimmen, der
 * Kalendertag, die Kategorie aus der Tabelle, der Ort, Preis und Waehrung (sie
 * koennen aus der Buchung oder der gespeicherten Zeile kommen), der Bildinhalt
 * und der Kilometerstand nur fuer eine Kategorie mit `tracks_odometer`.
 */
function validateItemFields(body) {
  const values = {};
  const results = [];
  let locationGone = false;

  const vName = str(body.name, 'name', { max: MAX_TITLE });
  results.push(vName);
  values.name = vName.value;

  const vBrand = str(body.brand, 'brand', { max: MAX_SHORT, required: false });
  results.push(vBrand);
  values.brand = vBrand.value;

  const vModel = str(body.model, 'model', { max: MAX_SHORT, required: false });
  results.push(vModel);
  values.model = vModel.value;

  const vSerial = str(body.serial_number, 'serial_number', { max: MAX_SHORT, required: false });
  results.push(vSerial);
  values.serial_number = vSerial.value;

  const categoryKeys = validCategoryKeys();
  const vCategory = oneOf(body.category || 'other', categoryKeys, 'category');
  results.push(vCategory);
  values.category = vCategory.value ?? 'other';

  if (body.location_id == null) {
    values.location_id = null;
  } else {
    const vLoc = idParam(body.location_id, 'location_id');
    results.push(vLoc);
    if (vLoc.value !== null) {
      const exists = db.get().prepare('SELECT id FROM inventory_locations WHERE id = ?').get(vLoc.value);
      if (!exists) {
        locationGone = true;
        results.push({ error: 'Location not found.' });
      }
    }
    values.location_id = vLoc.value;
  }

  const vPurchaseDate = date(body.purchase_date, 'purchase_date');
  results.push(vPurchaseDate);
  values.purchase_date = vPurchaseDate.value;

  if (body.purchase_price === null || body.purchase_price === '' || body.purchase_price === undefined) {
    values.purchase_price = null;
  } else {
    const vPrice = num(body.purchase_price, 'purchase_price');
    results.push(vPrice);
    if (vPrice.value !== null && vPrice.value < 0) results.push({ error: 'purchase_price must not be negative.' });
    values.purchase_price = vPrice.value;
  }

  if (body.currency === null || body.currency === '' || body.currency === undefined) {
    values.currency = householdCurrency();
  } else {
    const currency = String(body.currency).toUpperCase();
    if (!CURRENCY_RE.test(currency)) results.push({ error: 'Currency must be a three-letter ISO code.' });
    values.currency = currency;
  }

  const vVendor = str(body.vendor, 'vendor', { max: MAX_SHORT, required: false });
  results.push(vVendor);
  values.vendor = vVendor.value;

  // Unter welchem Konto der Gegenstand registriert ist (#1004) - eine Adresse
  // oder ein Benutzername, KEIN Passwort. Deshalb steht das Feld hier bei den
  // gewoehnlichen Textspalten und nicht in einem eigenen, verschluesselten
  // Topf: ein Benutzername ohne sein Passwort ist ein Telefonbucheintrag.
  // Haushaltsweit sichtbar wie jede andere Spalte dieser Tabelle - inventory_items
  // hat weder owner_id noch visibility (#467, Entscheidung in #1004).
  const vAccount = str(body.account_username, 'account_username', { max: MAX_SHORT, required: false });
  results.push(vAccount);
  values.account_username = vAccount.value;

  values.warranty_months = body.warranty_months ?? null;

  // Manuelle Kilometerstand-Ablesung - bewusst auf Kategorien begrenzt, die
  // tracks_odometer tragen (per Voreinstellung nur "Fahrzeuge", Nutzer-
  // Entscheidung 2026-09-17). Fuer jede andere Kategorie wird still auf NULL
  // genullt statt mit 400 abgelehnt - dasselbe volle-Replace-Verhalten wie ein
  // weggelassenes Feld (siehe Modulkopf dieser Funktion): ein Kategoriewechsel
  // weg von einer odometer-tragenden Kategorie raeumt einen vorher gesetzten
  // Wert automatisch ab, statt ihn unsichtbar (das Formular blendet das Feld
  // dann aus) stehen zu lassen.
  if (!categoryTracksOdometer(values.category)) {
    values.odometer = null;
    values.odometer_unit = null;
    values.odometer_on = null;
  } else {
    // Das Schema hat fuer `odometer` keine Untergrenze: es prueft fuer jede
    // Kategorie, die Grenze gilt nur fuer eine mit Kilometerstand.
    values.odometer = body.odometer ?? null;
    if (values.odometer !== null && values.odometer < 0) {
      results.push({ error: 'odometer must be a whole number of at least 0.' });
    }

    // Ohne explizite Einheit, aber mit Zahl: 'km' als Standard, damit kein
    // Wert ohne Einheit dasteht - dasselbe Muster wie currency weiter oben.
    values.odometer_unit = body.odometer_unit || (values.odometer != null ? 'km' : null);

    const vOdometerOn = date(body.odometer_on, 'odometer_on');
    results.push(vOdometerOn);
    // Eine Ablesung ohne Datum bekommt "heute" (Haushalts-Zeitzone) - derselbe
    // Ersatzwert wie 'km' fuer odometer_unit direkt darueber. Ohne ein Datum
    // haelt odometerRegressionError() (service-log.js) jeden neuen Log-Eintrag
    // fuer nicht-konkurrierend und laesst ihn den aktuellen Stand unbemerkt
    // ueberschreiben - der Tippfehler-Schutz waere fuer dieses Item dauerhaft
    // aus, sobald eine Ablesung ohne Datum stand (Review #1257).
    values.odometer_on = vOdometerOn.value ?? (values.odometer != null ? todayKey(db.get(), new Date()) : null);
  }

  values.condition = body.condition || 'good';
  values.status = body.status || 'active';

  const vNotes = str(body.notes, 'notes', { max: MAX_TEXT, required: false });
  results.push(vNotes);
  values.notes = vNotes.value;

  const vPhoto = validatePhotoData(body.photo_data);
  results.push(vPhoto);
  // `?? null`, nicht `vPhoto.value`: ein fehlendes Feld validiert als
  // `{value: undefined}`, aber dies ist ein volles Replace (Global
  // Constraints) - ein weggelassenes Foto wird NULL, nicht "unveraendert".
  values.photo_data = vPhoto.value ?? null;

  const errors = collectErrors(results);
  // Der Grund nennt den Fall nur, wenn er der EINZIGE Befund ist (#1909): der
  // im Formular gewaehlte Ort wurde inzwischen geloescht. Die Seite haelt das
  // Formular dann offen und bietet die aktuellen Orte an.
  const gone = locationGone && errors.length === 1 ? { reason: 'inventory_selected_location_not_found' } : {};
  return { values, errors, ...gone };
}

// --------------------------------------------------------
// GET /api/v1/inventory/items   Query: ?category=&location_id=&status=&q=
// --------------------------------------------------------
router.get('/', validateRequest(), (req, res) => {
  // Das Schema weist einen doppelten Filter, einen Status ausserhalb der Liste
  // und eine leere oder nicht dezimale location_id ab; 0 und kleiner bleiben hier.
  const category = req.query.category || undefined;
  let locationId;
  if (req.query.location_id !== undefined) {
    const n = parseInt(req.query.location_id, 10);
    if (!n || n < 1) return res.status(400).json({ error: 'location_id must be a positive number.', code: 400 });
    locationId = n;
  }
  const status = req.query.status;
  const q = req.query.q?.trim().slice(0, 100);

  const prices = viewsPrices(req);
  const items = loadItems({ category, locationId, status, q }, budgetViewer(req), documentViewer(req));
  res.json({ data: prices ? items : items.map(withoutPrices) });
});

// --------------------------------------------------------
// GET /api/v1/inventory/items/:id
// --------------------------------------------------------
router.get('/:id', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = loadItem(vId.value, budgetViewer(req), documentViewer(req));
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  res.json({ data: presentItem(item, req) });
});

// --------------------------------------------------------
// POST /api/v1/inventory/items
// --------------------------------------------------------
router.post('/', validateRequest(), (req, res) => {
  try {
    const userId = req.authUserId || req.session.userId;

    // Kaufpreis-Vorbelegung (Design-Doc §5.6): entry_id wird VOR dem Insert
    // geprueft, damit eine ungueltige Buchung nie einen verwaisten Gegenstand
    // anlegt. Vorbelegt wird nur, wenn purchase_price fehlt UND die Buchung
    // noch keine andere Verknuepfung hat (Sammelrechnung, zweiter Gegenstand)
    // UND in der Waehrung des Gegenstands steht: umgerechnet wird nichts.
    let effectiveBody = req.body;
    let entry = null;
    const rawEntryId = req.body.entry_id;
    if (rawEntryId != null) {
      const vEntryId = idParam(rawEntryId, 'entry_id');
      if (vEntryId.error) return res.status(400).json({ error: vEntryId.error, code: 400 });
      entry = visibleEntry(vEntryId.value, budgetViewer(req));
      if (!entry) return res.status(404).json({ error: 'Booking not found.', code: 404, reason: 'inventory_booking_not_found' });
      const linkError = linkabilityError(entry);
      if (linkError) return res.status(linkError.code).json({ error: linkError.error, code: linkError.code });

      const priceCurrency = String(req.body.currency || householdCurrency()).toUpperCase();
      if (req.body.purchase_price == null && !entryHasLinks(entry.id) && entryCurrency(entry) === priceCurrency) {
        effectiveBody = { ...req.body, purchase_price: Math.abs(entry.amount) };
      }
    }

    // Wer keine Preise sieht, schreibt auch keine (wie die Haushaltshilfe):
    // kein mitgeschickter Preis, keine Vorbelegung aus der Buchung.
    if (!viewsPrices(req)) effectiveBody = { ...effectiveBody, purchase_price: null, currency: null };

    const { values, errors, reason } = validateItemFields(effectiveBody);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...(reason ? { reason } : {}) });

    const { values: trackedDateValues, errors: trackedDateErrors } = validateTrackedDatesInput(req.body.tracked_dates);
    if (trackedDateErrors.length) return res.status(400).json({ error: trackedDateErrors.join(' '), code: 400 });

    // Insert und Erinnerungs-Sync in einer Transaktion (gleiches Muster wie
    // DELETE /:id): wirft syncReminder - etwa an einem Kaufdatum, das die
    // Datumsrechnung nicht parsen kann -, darf der Gegenstand nicht trotzdem
    // geschrieben bleiben, waehrend die Anfrage mit 500 endet.
    assertDocumentLinkTargetsAvailable(db.get(), req.body.attachment_document_ids, documentViewer(req));
    const result = withTx(db.get(), () => {
      const inserted = db.get().prepare(`
        INSERT INTO inventory_items
          (name, brand, model, serial_number, category, location_id, purchase_date,
           purchase_price, currency, vendor, warranty_months, condition,
           status, notes, photo_data, account_username, odometer, odometer_unit, odometer_on, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        values.name, values.brand, values.model, values.serial_number, values.category,
        values.location_id, values.purchase_date, values.purchase_price,
        values.currency, values.vendor, values.warranty_months, values.condition, values.status,
        values.notes, values.photo_data, values.account_username,
        values.odometer, values.odometer_unit, values.odometer_on, userId,
      );

      syncReminder({
        id: inserted.lastInsertRowid,
        purchase_date: values.purchase_date,
        warranty_months: values.warranty_months,
        created_by: userId,
      });

      writeTrackedDates(inserted.lastInsertRowid, trackedDateValues, userId);

      return inserted;
    });

    // Belege sind optional, deshalb erst nach dem Insert - der Gegenstand
    // steht auch ohne sie, ein unbekanntes Dokument darf ihn nicht scheitern lassen.
    replaceDocumentLinks(db.get(), {
      ...DOCS, ownerId: result.lastInsertRowid, documentIds: req.body.attachment_document_ids, viewer: documentViewer(req),
    });

    if (entry) {
      linkEntry({ itemId: result.lastInsertRowid, entryId: entry.id, role: 'purchase', amountShare: null, viewer: budgetViewer(req) });
    }

    res.status(201).json({ data: presentItem(loadItem(result.lastInsertRowid, budgetViewer(req), documentViewer(req)), req) });
  } catch (err) {
    if (sendDocumentDeletionConflict(res, err)) return;
    if (sendDocumentLinkRefusal(res, err)) return;
    throw err;
  }
});

// --------------------------------------------------------
// PUT /api/v1/inventory/items/:id   Volles Replace, siehe Kommentar oben.
// --------------------------------------------------------
router.put('/:id', validateRequest(), (req, res) => {
  try {
    const vId = idParam(req.params.id, 'id');
    if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
    const item = db.get().prepare('SELECT id, created_by, purchase_price, currency FROM inventory_items WHERE id = ?').get(vId.value);
    if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
    if (refuseForeignItem(req, res, item)) return;

    // Volles Replace - ausser beim Preis, den diese Person nicht sieht: der
    // gespeicherte bleibt stehen, statt still geleert zu werden.
    const body = viewsPrices(req)
      ? req.body
      : { ...req.body, purchase_price: item.purchase_price, currency: item.currency };
    const { values, errors, reason } = validateItemFields(body);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...(reason ? { reason } : {}) });

    let trackedDateValues = null;
    if (req.body.tracked_dates !== undefined) {
      const result = validateTrackedDatesInput(req.body.tracked_dates);
      if (result.errors.length) return res.status(400).json({ error: result.errors.join(' '), code: 400 });
      trackedDateValues = result.values;
    }

    // A rejected in-flight attachment must not leave the item fields or its
    // reminders half-updated.
    if (req.body.attachment_document_ids !== undefined) {
      assertDocumentLinkTargetsAvailable(db.get(), req.body.attachment_document_ids, documentViewer(req));
    }

    // Update und Erinnerungs-Sync in einer Transaktion, gleiche Begruendung wie
    // im POST-Handler: kein halb geschriebener Zustand, wenn syncReminder wirft.
    withTx(db.get(), () => {
      db.get().prepare(`
        UPDATE inventory_items
        SET name = ?, brand = ?, model = ?, serial_number = ?, category = ?, location_id = ?,
            purchase_date = ?, purchase_price = ?, currency = ?, vendor = ?,
            warranty_months = ?, condition = ?, status = ?, notes = ?, photo_data = ?,
            account_username = ?, odometer = ?, odometer_unit = ?, odometer_on = ?
        WHERE id = ?
      `).run(
        values.name, values.brand, values.model, values.serial_number, values.category,
        values.location_id, values.purchase_date, values.purchase_price,
        values.currency, values.vendor, values.warranty_months, values.condition, values.status,
        values.notes, values.photo_data, values.account_username,
        values.odometer, values.odometer_unit, values.odometer_on, item.id,
      );

      syncReminder({
        id: item.id,
        purchase_date: values.purchase_date,
        warranty_months: values.warranty_months,
        created_by: item.created_by,
      });

      if (trackedDateValues !== null) {
        writeTrackedDates(item.id, trackedDateValues, item.created_by);
      }
    });

    // Belege nur anfassen, wenn das Feld mitkommt - ein PUT, das nur einen
    // Wert korrigiert, darf angehaengte Belege nicht stillschweigend abraeumen
    // (gleiches Muster wie server/routes/budget/entries.js#PUT /:id).
    if (req.body.attachment_document_ids !== undefined) {
      replaceDocumentLinks(db.get(), {
        ...DOCS, ownerId: item.id, documentIds: req.body.attachment_document_ids, viewer: documentViewer(req),
      });
    }

    res.json({ data: presentItem(loadItem(item.id, budgetViewer(req), documentViewer(req)), req) });
  } catch (err) {
    if (sendDocumentDeletionConflict(res, err)) return;
    if (sendDocumentLinkRefusal(res, err)) return;
    throw err;
  }
});

// --------------------------------------------------------
// POST /api/v1/inventory/items/:id/entries   Body: { entry_id, role?, amount_share? }
// --------------------------------------------------------
router.post('/:id/entries', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = db.get().prepare('SELECT id, created_by FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  const vEntryId = idParam(req.body.entry_id, 'entry_id');
  if (vEntryId.error) return res.status(400).json({ error: vEntryId.error, code: 400 });

  // Rolle aus ihrer Liste und Anteil als Zahl ab 0 prueft das Schema (#2810).
  const role = req.body.role || 'purchase';
  const amountShare = req.body.amount_share ?? null;

  const result = linkEntry({ itemId: item.id, entryId: vEntryId.value, role, amountShare, viewer: budgetViewer(req) });
  if (result.error) return res.status(result.code).json({ error: result.error, code: result.code, ...(result.reason ? { reason: result.reason } : {}) });

  res.status(201).json({ data: presentItem(loadItem(item.id, budgetViewer(req), documentViewer(req)), req) });
});

// --------------------------------------------------------
// DELETE /api/v1/inventory/items/:id/entries/:entryId
// Entfernt ALLE Verknuepfungen zwischen Gegenstand und Buchung (rollenunabhaengig).
// --------------------------------------------------------
router.delete('/:id/entries/:entryId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = db.get().prepare('SELECT id, created_by FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  const vEntryId = idParam(req.params.entryId, 'entryId');
  if (vEntryId.error) return res.status(400).json({ error: vEntryId.error, code: 400 });

  const result = unlinkEntry({ itemId: item.id, entryId: vEntryId.value, viewer: budgetViewer(req) });
  if (result.error) return res.status(result.code).json({ error: result.error, code: result.code, ...(result.reason ? { reason: result.reason } : {}) });

  res.json({ data: presentItem(loadItem(item.id, budgetViewer(req), documentViewer(req)), req) });
});

// --------------------------------------------------------
// POST /api/v1/inventory/items/:id/dates/:dateId/complete
// Body: { performed_on, odometer?, vendor?, note? }
// --------------------------------------------------------
router.post('/:id/dates/:dateId/complete', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const vDateId = idParam(req.params.dateId, 'dateId');
  if (vDateId.error) return res.status(400).json({ error: vDateId.error, code: 400 });

  const item = db.get().prepare('SELECT id, created_by, odometer, odometer_on FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  const { value, errors } = validateCompletionInput(req.body, item);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const userId = req.authUserId || req.session.userId;
  const result = completeTrackedDate({ item, dateId: vDateId.value, values: value, userId });
  if (result.error) return res.status(result.code).json({ error: result.error, code: result.code, ...(result.reason ? { reason: result.reason } : {}) });

  res.status(201).json({ data: presentItem(loadItem(item.id, budgetViewer(req), documentViewer(req)), req) });
});

// --------------------------------------------------------
// GET|POST /api/v1/inventory/items/:id/service-log
// --------------------------------------------------------
router.get('/:id/service-log', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = db.get().prepare('SELECT id FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });

  res.json({ data: loadServiceLog(item.id) });
});

router.post('/:id/service-log', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = db.get().prepare('SELECT id, created_by, odometer, odometer_on FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  const { value, errors } = validateServiceLogInput(req.body, item);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const userId = req.authUserId || req.session.userId;
  const entry = createServiceLogEntry({ itemId: item.id, values: value, userId });
  res.status(201).json({ data: entry });
});

// --------------------------------------------------------
// PUT|DELETE /api/v1/inventory/items/:id/service-log/:logId
// PUT statt PATCH (Review #1257): validateServiceLogInput() verlangt label +
// performed_on und loescht jedes weggelassene Feld - volles Replace, nicht
// Teil-Update. Kein bestehender Aufrufer haengt daran: die App ruft bisher
// nur /complete und /history auf, dieser Weg ist reine /api/v1-Oberflaeche.
// --------------------------------------------------------
router.put('/:id/service-log/:logId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const vLogId = idParam(req.params.logId, 'logId');
  if (vLogId.error) return res.status(400).json({ error: vLogId.error, code: 400 });
  const item = db.get().prepare('SELECT id, created_by, odometer, odometer_on FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  // Die bearbeitete Zeile darf den Tippfehler-Schutz nicht gegen ihren
  // eigenen alten Wert pruefen (Review #1257).
  const baseline = odometerBaselineExcluding(item, item.id, vLogId.value);
  const { value, errors } = validateServiceLogInput(req.body, baseline);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

  const updated = updateServiceLogEntry({ itemId: item.id, logId: vLogId.value, values: value });
  if (!updated) return res.status(404).json({ error: 'Service log entry not found.', code: 404 });
  res.json({ data: updated });
});

router.delete('/:id/service-log/:logId', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const vLogId = idParam(req.params.logId, 'logId');
  if (vLogId.error) return res.status(400).json({ error: vLogId.error, code: 400 });
  const item = db.get().prepare('SELECT id, created_by FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  const deleted = deleteServiceLogEntry({ itemId: item.id, logId: vLogId.value });
  if (deleted.changes === 0) return res.status(404).json({ error: 'Service log entry not found.', code: 404 });
  res.status(204).end();
});

// --------------------------------------------------------
// GET /api/v1/inventory/items/:id/history
// Read-only aggregation: service log + linked maintenance/accessory bookings
// + linked documents, merged into one dated timeline (DECISIONS #6).
// --------------------------------------------------------
router.get('/:id/history', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = db.get().prepare('SELECT id FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });

  res.json({ data: loadHistory(item.id, budgetViewer(req), documentViewer(req)) });
});

// --------------------------------------------------------
// DELETE /api/v1/inventory/items/:id
// --------------------------------------------------------
router.delete('/:id', validateRequest(), (req, res) => {
  const vId = idParam(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const item = db.get().prepare('SELECT id, created_by FROM inventory_items WHERE id = ?').get(vId.value);
  if (!item) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  if (refuseForeignItem(req, res, item)) return;

  const deleted = withTx(db.get(), () => {
    db.get().prepare("DELETE FROM reminders WHERE entity_type = 'inventory_item' AND entity_id = ?").run(vId.value);
    removeTrackedDateReminders(vId.value);
    return db.get().prepare('DELETE FROM inventory_items WHERE id = ?').run(vId.value);
  });

  if (deleted.changes === 0) return res.status(404).json({ error: 'Item not found.', code: 404, reason: 'inventory_item_not_found' });
  res.status(204).end();
});

export default router;
