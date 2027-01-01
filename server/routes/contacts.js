/**
 * Modul: Kontakte (Contacts)
 * Zweck: REST-API-Routen für wichtige Familienkontakte
 * Abhängigkeiten: express, server/db.js, server/auth.js
 */

import express from 'express';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { str, oneOf, date, collectErrors, MAX_TITLE, MAX_TEXT, MAX_SHORT } from '../api/formats.ts';
import { uniqueKey } from '../utils/category-slug.js';
import { contactNamer } from '../services/contact-names.ts';
import { composeDisplayName, normalizeNameParts } from '../../public/shared/contact-name.ts';
import {
  CONTACT_PHONE_MAX_LENGTH, CONTACT_EMAIL_MAX_LENGTH, CONTACT_EMAIL_PATTERN, CONTACT_FIELD_MAX_LENGTH,
  CONTACT_LIST_MAX_ENTRIES, CONTACT_LABEL_MAX_LENGTH,
} from '../../public/shared/contact-limits.ts';
import { toE164, defaultCountryFromConfig } from '../utils/phone.js';
import { birthDateInput, placeholderBirthDate, validateYearUnknown, birthdayLinkSuggestion, contactBirthdayMatch, followContactBirthday } from '../services/birthdays.js';
import { mayReadModule } from '../authorize/index.ts';
import { activeAccountSql, isActiveAccount } from '../services/household-members.js';
import { createHash } from 'node:crypto';
import { dataUrlContentMatches, contentMatchesMime } from '../utils/file-signature.js';
import {
  contactActorFromRequest, mayChangeContactEmails, bodyChangesContactEmails,
  emailsTakenByOtherAccounts, EMAIL_IN_USE_MESSAGE,
} from '../services/contact-identity.js';
import { CONTACT_CATEGORY_COLORS, CONTACT_PHOTO_MAX_LENGTH, CONTACT_PHOTO_PATTERN } from '../services/contacts-fields.js';
import { appointRefusalNow } from '../middleware/gate-now.js';
import { endResetLinksOnNewAddress } from '../services/password-reset.js';
import { validateRequest } from '../api/validate-request.ts';
import { categoryIconName } from '../services/icon-name.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { writeBackSnapshot, markContactForWriteBack } from '../services/cardav-outbound.ts';
import { flushContactWriteBack } from '../services/cardav-sync.js';

// Ein unerwarteter Fehler geht an den zentralen Fehlerhandler
// (server/middleware/error-handler.js, 500 `Internal server error.`); die
// Handler fangen nur, was eine eigene Antwort hat (#2810).
const router  = express.Router();

const FALLBACK_CATEGORY = 'misc';

/**
 * A path id as the number the schema checked: plain decimal digits with an
 * optional minus, at most MAX_PATH_ID (validateRequest(), #2810). `parseInt`
 * read `7abc` as 7 until the schema stood in front; it lets nothing but digits
 * through now, so `Number` reads the same value. `0`, `-0` and `-1` find no
 * row (404), a leading zero reaches the row.
 * @param {any} req
 * @param {string} [name]
 * @returns {number}
 */
function pathId(req, name = 'id') {
  return Number(req.params[name]);
}

/**
 * Liest die strukturierten Namensteile aus einem Request-Body (#535) und leitet
 * den Anzeigenamen daraus ab. Ein mitgesendetes `name` gilt nur, solange keine
 * Komponenten vorliegen - sonst wäre die Anzeige wieder quellenabhängig.
 * @param {Object} body - Request-Body
 * @returns {{parts: Object, provided: boolean, displayName: string|null}}
 */
function readNameParts(body) {
  const parts = normalizeNameParts({
    firstName:  body.firstName,
    lastName:   body.lastName,
    middleName: body.middleName,
    namePrefix: body.namePrefix,
    nameSuffix: body.nameSuffix,
  });
  const provided = ['firstName', 'lastName', 'middleName', 'namePrefix', 'nameSuffix']
    .some((k) => body[k] !== undefined);
  return { parts, provided, displayName: composeDisplayName(parts) };
}

/**
 * Ein Textfeld mit Laengengrenze, das seinen Fall benennt (#1909): ist es zu
 * lang, traegt die Pruefung `case` mit Grund und Grenze. Die Antwort reicht
 * ihn als `reason` und `params.limit` neben `error` weiter (fieldCase), und die
 * App sagt ihren Satz statt des englischen Servertexts. Gemeint ist vor allem
 * der vCard-Import: dort nannte der Toast bis dahin den rohen Text, weil er das
 * abgewiesene Feld nennt. Ein fehlender Pflichtwert ist kein "zu lang" und
 * bleibt ohne Grund.
 */
function limitedStr(val, label, max, { reason }, required = false) {
  const check = str(val, label, { max, required });
  if (check.error && val !== undefined && val !== null && String(val).trim().length > max) {
    check.case = { reason, params: { limit: max } };
  }
  return check;
}

/** Längen-Validierung der Namensteile (gleiche Grenze wie der Anzeigename). */
function namePartChecks(parts) {
  return [
    limitedStr(parts.firstName,  'firstName',    MAX_TITLE, { reason: 'contacts_name_too_long' }),
    limitedStr(parts.lastName,   'lastName',     MAX_TITLE, { reason: 'contacts_name_too_long' }),
    limitedStr(parts.middleName, 'middleName',   MAX_TITLE, { reason: 'contacts_name_too_long' }),
    limitedStr(parts.namePrefix, 'namePrefix',   MAX_SHORT, { reason: 'contacts_name_too_long' }),
    limitedStr(parts.nameSuffix, 'nameSuffix',   MAX_SHORT, { reason: 'contacts_name_too_long' }),
  ];
}

/** Foto-Validierung (wie Geburtstage): data-URL, Inhalt und Größe stimmt. */
// Laenge und Gestalt prueft schon das Anfrage-Schema (dieselbe Quelle,
// services/contacts-fields.js); hier stehen sie fuer Wege ohne Schema (Import
// je Eintrag) und weil der Handler nach dem Trimmen zaehlt.
const MAX_PHOTO_LENGTH = CONTACT_PHOTO_MAX_LENGTH;
const PHOTO_RE = new RegExp(CONTACT_PHOTO_PATTERN);
// Dieselbe Liste wie in PHOTO_RE, als Werte: `decodeStoredPhoto()` probiert sie
// der Reihe nach an der Signatur durch. Reihenfolge nach Haeufigkeit; jeder
// Eintrag hat eine bekannte Signatur (utils/file-signature.js), sonst wuerde
// contentMatchesMime() ihn mit "nicht widerlegt" immer bestaetigen.
const PHOTO_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/** @param {unknown} val Der Wert aus dem Request-Body */
function validateContactPhoto(val) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  const s = String(val).trim();
  // JEDE ABSAGE BENENNT IHREN FALL (#1909): die Seite besitzt den Satz, und
  // "zu gross" braucht einen anderen als "kein Bild".
  if (s.length > MAX_PHOTO_LENGTH) {
    return { value: null, error: 'Contact photo is too large.', case: { reason: 'contacts_photo_too_large' } };
  }
  if (!PHOTO_RE.test(s)) {
    return { value: null, error: 'Contact photo must be a valid image data URL.', case: { reason: 'contacts_photo_not_an_image' } };
  }
  if (!dataUrlContentMatches(s)) {
    return { value: null, error: 'Contact photo content does not match its declared image type.', case: { reason: 'contacts_photo_type_mismatch' } };
  }
  return { value: s, error: null };
}

/**
 * DIE ZWEI FORMEN EINES GESPEICHERTEN FOTOS (#2128).
 *
 * Bis zu diesem Change schrieb der CardDAV-Sync die nackten Base64-Zeichen in
 * `contacts.photo` (`vcard.photo = value`, ohne `data:`-Praefix). Jedes Foto,
 * das vor diesem Change synchronisiert wurde, liegt also OHNE Praefix da -
 * und `maybeUpdate()` schreibt eine belegte Spalte nie neu, die Zeilen heilen
 * sich auch beim naechsten Sync nicht. Migration 289 raeumt sie auf; dieser
 * Leser nimmt trotzdem beide Formen an, denn eine Zeile, deren Typ die
 * Migration nicht bestimmen konnte, darf die Anzeige nicht mit einem 500
 * beantworten.
 *
 * Fuer die nackte Form wird der Typ an der Signatur ERKANNT, nicht geraten:
 * der alte Sync nahm pauschal `image/jpeg` an, und ein PNG mit diesem Etikett
 * ist genau der Fall, den `dataUrlContentMatches()` sonst abweist.
 *
 * @param {unknown} stored  Der Spaltenwert
 * @returns {{ mime: string, buffer: Buffer } | null} null, wenn es kein Bild ist
 */
function decodeStoredPhoto(stored) {
  const s = String(stored ?? '').trim();
  if (!s) return null;

  // DER KOPF KOMMT NUR AUS DER ALLOWLIST (PHOTO_MIMES), nie aus dem
  // Spaltenwert: ein `data:image/svg+xml` aus derselben Origin waere ein
  // Skript-Traeger. Ein Etikett ausserhalb der Liste wird verworfen, und ein
  // falsches (PNG-Bytes als jpeg, wie ein vCard ohne `TYPE=` sie hinterlaesst)
  // weicht der Signatur der Bytes.
  const asDataUrl = s.match(/^data:(image\/[a-z+.-]+);base64,([\s\S]+)$/i);
  if (asDataUrl) {
    const declared = asDataUrl[1].toLowerCase().replace(/^image\/jpg$/, 'image/jpeg');
    if (!PHOTO_MIMES.includes(declared)) return null;
    const buffer = Buffer.from(asDataUrl[2].replace(/\s/g, ''), 'base64');
    if (!buffer.length) return null;
    const mime = PHOTO_MIMES.find((candidate) => contentMatchesMime(buffer, candidate));
    return mime ? { mime, buffer } : null;
  }

  // Die nackte Form: nur Base64-Zeichen, und die Bytes muessen ein Bild sein.
  if (!/^[A-Za-z0-9+/=\s]+$/.test(s)) return null;
  const buffer = Buffer.from(s.replace(/\s/g, ''), 'base64');
  if (!buffer.length) return null;
  const mime = PHOTO_MIMES.find((candidate) => contentMatchesMime(buffer, candidate));
  return mime ? { mime, buffer } : null;
}

/** Ein Geburtstag, den der Server als Datum abweist, benennt seinen Fall (#1909). */
function birthdayCheck(check) {
  if (check.error) check.case = { reason: 'contacts_birthday_invalid' };
  return check;
}

/** Verwaltbare Kontakt-Kategorien aus der DB (nach sort_order). */
function loadContactCategories() {
  return db.get().prepare(
    'SELECT key, name, label_key, icon, sort_order, color FROM contact_categories ORDER BY sort_order ASC, key ASC'
  ).all();
}

// Die kuratierten Toene einer Kategorie: EINE Quelle mit dem OpenAPI-Dokument
// (#2810), server/services/contacts-fields.js (dort begruendet).

/**
 * '' und null bedeuten beide "kein Ton". Einen Ton ausserhalb der Liste weist
 * seit #2810 das Schema ab (`enum` aus derselben Liste), bevor der Handler
 * laeuft; hier bleibt nur die Faltung.
 */
function normalizeCategoryColor(value) {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  return { value };
}

/** Nur die Keys — für die dynamische Kategorie-Validierung. */
function validContactCategoryKeys() {
  return loadContactCategories().map((c) => c.key);
}

/**
 * Die im Formular GEWAEHLTE Kategorie gibt es nicht mehr (#1909): jemand hat sie
 * geloescht, waehrend das Formular offen war. Der Grund nennt den Fall nur, wenn
 * er der EINZIGE Befund ist - die Seite haelt das Formular dann offen und bietet
 * die aktuellen Kategorien an. Fehlt die Kategorie im Rumpf, ist nichts gewaehlt.
 */
function selectedCategoryGone(vCat, errors) {
  return vCat?.error && errors.length === 1 ? { reason: 'contacts_selected_category_not_found' } : {};
}

/**
 * Der Fall einer abgewiesenen Eingabe (#1909): die geloeschte Kategorie, wenn
 * sie der einzige Befund ist (selectedCategoryGone), sonst das ERSTE Feld, das
 * seinen Fall benennt (limitedStr, birthdayCheck). Der Satz dazu nennt dieses
 * Feld - stimmt also auch, wenn daneben ein zweites scheitert. Ohne benannten
 * Fall: nichts, und die App sagt ihren allgemeinen Satz.
 */
function fieldCase(vCat, checks, errors) {
  const gone = selectedCategoryGone(vCat, errors);
  if (gone.reason) return gone;
  return checks.find((check) => check?.error && check.case)?.case ?? {};
}

/** Anzahl Kontakte, die eine Kategorie referenzieren (Guard vor dem Löschen). */
function contactCategoryInUseCount(key) {
  return db.get().prepare('SELECT COUNT(*) AS n FROM contacts WHERE category = ?').get(key).n;
}

/**
 * Loads multi-value fields (phones, emails, addresses) for a contact.
 * @param {number} contactId - Contact ID
 * @returns {{ phones: Array, emails: Array, addresses: Array }}
 */
function loadMultiValueFields(contactId) {
  const phones = db.get().prepare(`
    SELECT id, label, value, is_primary FROM contact_phones
    WHERE contact_id = ?
    ORDER BY is_primary DESC, id ASC
  `).all(contactId).map(p => ({
    id: p.id,
    label: p.label,
    value: p.value,
    isPrimary: p.is_primary === 1
  }));

  const emails = db.get().prepare(`
    SELECT id, label, value, is_primary FROM contact_emails
    WHERE contact_id = ?
    ORDER BY is_primary DESC, id ASC
  `).all(contactId).map(e => ({
    id: e.id,
    label: e.label,
    value: e.value,
    isPrimary: e.is_primary === 1
  }));

  const addresses = db.get().prepare(`
    SELECT id, label, street, city, state, postal_code, country, is_primary
    FROM contact_addresses
    WHERE contact_id = ?
    ORDER BY is_primary DESC, id ASC
  `).all(contactId).map(a => ({
    id: a.id,
    label: a.label,
    street: a.street,
    city: a.city,
    state: a.state,
    postalCode: a.postal_code,
    country: a.country,
    isPrimary: a.is_primary === 1
  }));

  return { phones, emails, addresses };
}

/**
 * Die Mehrfachfelder (phones, emails, addresses) benennen jede Absage als Fall
 * (#1909), wie die Einzelfelder (limitedStr): `case` traegt Grund und, wo es
 * eine Grenze gibt, die Zahl. Die Antwort reicht ihn als `reason` und
 * `params.limit` neben dem unveraenderten `error` weiter. Gemeint ist vor allem
 * das Kontaktformular: es schickt jede Telefonnummer und Adresse als Eintrag,
 * und eine E-Mail-Adresse ohne @ oder eine zu lange Nummer bekam bis dahin nur
 * den allgemeinen Satz. Der ERSTE Eintrag, der scheitert, wird
 * benannt; die Felder nacheinander (phones, emails, addresses), alle erst nach
 * den Einzelfeldern.
 *
 * Was nur ein API-Client falsch schicken kann (keine Liste, kein Objekt, ohne
 * Bezeichnung oder Wert, kein Text, `isPrimary` kein Boolean), ist EIN Fall je
 * Feld (`*_entry_invalid`): der Satz dazu sagt "unvollstaendig oder ungueltig",
 * und das stimmt fuer jede dieser Absagen. Zu lang, zu viele und die E-Mail
 * ohne gueltige Form haben je einen eigenen Satz, weil der Nutzer daran
 * etwas aendern kann.
 */
const MV_MAX_ENTRIES = CONTACT_LIST_MAX_ENTRIES;
const MV_MAX_LABEL = CONTACT_LABEL_MAX_LENGTH;
// Dieselbe Grenze wie das Einzelfeld `phone`: das Formular schickt die erste
// Nummer in beiden, und zwei Grenzen nannten nacheinander zwei Zahlen.
const MV_MAX_PHONE = CONTACT_PHONE_MAX_LENGTH;
const MV_MAX_EMAIL = CONTACT_EMAIL_MAX_LENGTH;
const MV_MAX_ADDRESS_PART = 255;

/** Eine Absage eines Mehrfachfelds mit ihrem Fall (`params.limit` nur, wo der Satz eine Grenze nennt). */
function refuse(error, refusal) {
  return { valid: false, error, case: refusal };
}

/**
 * Validates phones array for multi-value contact fields.
 * @param {Array} phones - Array of { label, value, isPrimary? }
 * @returns {{ valid: boolean, error?: string, case?: { reason: string, params?: { limit: number } } }}
 */
function validatePhones(phones) {
  const invalid = (error) => refuse(error, { reason: 'contacts_phone_entry_invalid' });
  if (!Array.isArray(phones)) return invalid('Phones must be an array');
  if (phones.length > MV_MAX_ENTRIES) {
    return refuse(`Too many phone entries (max ${MV_MAX_ENTRIES})`, { reason: 'contacts_phones_too_many', params: { limit: MV_MAX_ENTRIES } });
  }
  for (const p of phones) {
    if (!p || typeof p !== 'object') return invalid('Phone entry must be an object');
    if (!p.label || !p.value) return invalid('Phone requires label and value');
    if (typeof p.label !== 'string' || p.label.trim().length === 0) return invalid('Phone label invalid or too long');
    if (p.label.length > MV_MAX_LABEL) {
      return refuse('Phone label invalid or too long', { reason: 'contacts_phone_label_too_long', params: { limit: MV_MAX_LABEL } });
    }
    if (typeof p.value !== 'string' || p.value.trim().length === 0) return invalid('Phone value invalid or too long');
    if (p.value.length > MV_MAX_PHONE) {
      return refuse('Phone value invalid or too long', { reason: 'contacts_phone_too_long', params: { limit: MV_MAX_PHONE } });
    }
    if (p.isPrimary !== undefined && typeof p.isPrimary !== 'boolean') {
      return invalid('Phone isPrimary must be boolean');
    }
  }
  return { valid: true };
}

/**
 * Validates emails array for multi-value contact fields.
 * @param {Array} emails - Array of { label, value, isPrimary? }
 * @returns {{ valid: boolean, error?: string, case?: { reason: string, params?: { limit: number } } }}
 */
function validateEmails(emails) {
  const invalid = (error) => refuse(error, { reason: 'contacts_email_entry_invalid' });
  if (!Array.isArray(emails)) return invalid('Emails must be an array');
  if (emails.length > MV_MAX_ENTRIES) {
    return refuse(`Too many email entries (max ${MV_MAX_ENTRIES})`, { reason: 'contacts_emails_too_many', params: { limit: MV_MAX_ENTRIES } });
  }
  for (const e of emails) {
    if (!e || typeof e !== 'object') return invalid('Email entry must be an object');
    if (!e.label || !e.value) return invalid('Email requires label and value');
    if (typeof e.label !== 'string' || e.label.trim().length === 0) return invalid('Email label invalid or too long');
    if (e.label.length > MV_MAX_LABEL) {
      return refuse('Email label invalid or too long', { reason: 'contacts_email_label_too_long', params: { limit: MV_MAX_LABEL } });
    }
    if (typeof e.value !== 'string' || e.value.trim().length === 0) return invalid('Email value invalid or too long');
    if (e.value.length > MV_MAX_EMAIL) {
      return refuse('Email value invalid or too long', { reason: 'contacts_email_too_long', params: { limit: MV_MAX_EMAIL } });
    }
    if (!CONTACT_EMAIL_PATTERN.test(e.value)) {
      return refuse('Email value must be a valid email address', { reason: 'contacts_email_invalid' });
    }
    if (e.isPrimary !== undefined && typeof e.isPrimary !== 'boolean') {
      return invalid('Email isPrimary must be boolean');
    }
  }
  return { valid: true };
}

/** Die Teile einer Adresse, die je hoechstens MV_MAX_ADDRESS_PART Zeichen tragen. */
const ADDRESS_PARTS = ['street', 'city', 'state', 'postalCode', 'country'];

/**
 * Validates addresses array for multi-value contact fields.
 * @param {Array} addresses - Array of { label, street?, city?, state?, postalCode?, country?, isPrimary? }
 * @returns {{ valid: boolean, error?: string, case?: { reason: string, params?: { limit: number } } }}
 */
function validateAddresses(addresses) {
  const invalid = (error) => refuse(error, { reason: 'contacts_address_entry_invalid' });
  if (!Array.isArray(addresses)) return invalid('Addresses must be an array');
  if (addresses.length > MV_MAX_ENTRIES) {
    return refuse(`Too many address entries (max ${MV_MAX_ENTRIES})`, { reason: 'contacts_addresses_too_many', params: { limit: MV_MAX_ENTRIES } });
  }
  for (const a of addresses) {
    if (!a || typeof a !== 'object') return invalid('Address entry must be an object');
    if (!a.label) return invalid('Address requires label');
    if (typeof a.label !== 'string' || a.label.trim().length === 0) return invalid('Address label invalid or too long');
    if (a.label.length > MV_MAX_LABEL) {
      return refuse('Address label invalid or too long', { reason: 'contacts_address_label_too_long', params: { limit: MV_MAX_LABEL } });
    }
    for (const part of ADDRESS_PARTS) {
      if (a[part] === undefined) continue;
      if (typeof a[part] !== 'string') return invalid(`Address ${part} invalid or too long`);
      if (a[part].length > MV_MAX_ADDRESS_PART) {
        return refuse(`Address ${part} invalid or too long`, { reason: 'contacts_address_part_too_long', params: { limit: MV_MAX_ADDRESS_PART } });
      }
    }
    if (a.isPrimary !== undefined && typeof a.isPrimary !== 'boolean') {
      return invalid('Address isPrimary must be boolean');
    }
  }
  return { valid: true };
}

// --------------------------------------------------------
// Kategorie-Verwaltung (#357)
// Statische /categories-Pfade MÜSSEN vor den dynamischen /:id-Routen stehen.
// --------------------------------------------------------

// GET /api/v1/contacts/categories → { data: ContactCategory[] }
router.get('/categories', validateRequest(), (_req, res) => {
  res.json({ data: loadContactCategories() });
});

// POST /api/v1/contacts/categories  Body: { name, color?, icon? } → { data: ContactCategory }
router.post('/categories', validateRequest(), (req, res) => {
  const vName = str(req.body.name, 'name', { max: MAX_SHORT });
  if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

  const vIcon = categoryIconName(req.body.icon);
  if (vIcon.error) return res.status(400).json({ error: vIcon.error, code: 400 });

  const conflict = db.get().prepare(`
    SELECT key FROM contact_categories WHERE COALESCE(name, key) = ? COLLATE NOCASE
  `).get(vName.value);
  if (conflict) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'category_exists' });

  const vColor = normalizeCategoryColor(req.body.color);

  const maxOrder = db.get().prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM contact_categories').get().m;
  const key = uniqueKey(db.get(), 'contact_categories', vName.value);
  db.get().prepare(
    "INSERT INTO contact_categories (key, name, label_key, icon, sort_order, color) VALUES (?, ?, NULL, ?, ?, ?)"
  ).run(key, vName.value, vIcon.value ?? 'tag', maxOrder + 1, vColor.skip ? null : vColor.value);

  const cat = db.get().prepare('SELECT key, name, label_key, icon, sort_order, color FROM contact_categories WHERE key = ?').get(key);
  res.status(201).json({ data: cat });
});

// PATCH /api/v1/contacts/categories/reorder  Body: { order: string[] }
router.patch('/categories/reorder', validateRequest(), (req, res) => {
  const order = Array.isArray(req.body.order) ? req.body.order : [];
  const update = db.get().prepare('UPDATE contact_categories SET sort_order = ? WHERE key = ?');
  withTx(db.get(), () => order.forEach((key, i) => update.run(i, key)));
  res.json({ data: loadContactCategories() });
});

// PUT /api/v1/contacts/categories/:key  Body: { name?, color?, icon? } (Key bleibt stabil).
router.put('/categories/:key', validateRequest(), (req, res) => {
  const cat = db.get().prepare('SELECT * FROM contact_categories WHERE key = ?').get(req.params.key);
  if (!cat) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'contacts_category_not_found' });

  const vColor = normalizeCategoryColor(req.body.color);

  const vIcon = categoryIconName(req.body.icon, cat.icon);
  if (vIcon.error) return res.status(400).json({ error: vIcon.error, code: 400 });
  const icon = vIcon.value ?? cat.icon;

  // NUR Farbe oder Symbol aendern, ohne den Namen mitzuschicken: die sieben
  // Seed-Kategorien tragen ihren Namen als `label_key` (uebersetzt), und ein
  // Umweg ueber `name` wuerde sie beim Farbwechsel stillschweigend auf die
  // Sprache des Klienten festnageln - genau der Verlust, den Migration 143
  // beim Inventar behoben hat.
  if (req.body.name === undefined && (!vColor.skip || req.body.icon !== undefined)) {
    db.get().prepare('UPDATE contact_categories SET color = ?, icon = ? WHERE key = ?')
      .run(vColor.skip ? cat.color : vColor.value, icon, cat.key);
    return res.json({ data: db.get().prepare('SELECT key, name, label_key, icon, sort_order, color FROM contact_categories WHERE key = ?').get(cat.key) });
  }

  const vName = str(req.body.name, 'name', { max: MAX_SHORT });
  if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });

  const conflict = db.get().prepare(`
    SELECT key FROM contact_categories WHERE COALESCE(name, key) = ? COLLATE NOCASE AND key != ?
  `).get(vName.value, cat.key);
  if (conflict) return res.status(409).json({ error: 'Category already exists.', code: 409, reason: 'category_exists' });

  db.get().prepare('UPDATE contact_categories SET name = ?, icon = ?, label_key = NULL WHERE key = ?').run(vName.value, icon, cat.key);
  if (!vColor.skip) db.get().prepare('UPDATE contact_categories SET color = ? WHERE key = ?').run(vColor.value, cat.key);
  const updated = db.get().prepare('SELECT key, name, label_key, icon, sort_order, color FROM contact_categories WHERE key = ?').get(cat.key);
  res.json({ data: updated });
});

// DELETE /api/v1/contacts/categories/:key → 409 wenn in Benutzung oder letzte Kategorie.
router.delete('/categories/:key', validateRequest(), (req, res) => {
  const cat = db.get().prepare('SELECT * FROM contact_categories WHERE key = ?').get(req.params.key);
  if (!cat) return res.status(404).json({ error: 'Category not found.', code: 404, reason: 'contacts_category_not_found' });

  const inUse = contactCategoryInUseCount(cat.key);
  if (inUse > 0) {
    return res.status(409).json({ error: `Category is in use by ${inUse} contact${inUse === 1 ? '' : 's'}.`, code: 409, count: inUse, reason: 'category_in_use' });
  }
  const total = db.get().prepare('SELECT COUNT(*) AS n FROM contact_categories').get().n;
  if (total <= 1) return res.status(409).json({ error: 'Cannot delete the last category.', code: 409, reason: 'category_last' });

  db.get().prepare('DELETE FROM contact_categories WHERE key = ?').run(cat.key);
  res.status(204).end();
});

// Der Geburtstag eines Kontakts kommt ueber die Verknuepfung ODER, beim
// Kontakt eines Haushaltsmitglieds, ueber das Konto (#2214,
// `contactBirthdayMatch`). Gibt es aus der Zeit davor beides (ein Import legte
// fuer das Mitglied eine zweite Zeile an), gewinnt die ausdrueckliche
// Verknuepfung, und alle drei Felder nennen dieselbe Zeile.
const CONTACT_BIRTHDAY = contactBirthdayMatch('contacts');
const CONTACT_BIRTHDAY_ORDER = 'ORDER BY (b.contact_id = contacts.id) DESC, b.id ASC LIMIT 1';

/**
 * DIE FOTO-SPALTE VERLAESST DIE ANTWORT NIE (#2128).
 *
 * `CONTACT_SELECT` nimmt `contacts.*` und damit die Bytes mit; gebraucht wird
 * davon nur `has_photo`. Die Liste zieht sie hier ab, Detail, PUT, POST und
 * der Import ueber `readContact()` (#3329: PUT und POST trugen die Bytes noch,
 * POST las `SELECT *` und kannte `has_photo` nicht). Vor #2128 stand das Foto
 * als Spaltenwert in der Antwort und landete im `src` der Karte, was bei einer
 * Bestandszeile (nackte Base64) kein Bild ist. Das Bild selbst kommt ueber
 * GET /contacts/:id/photo.
 *
 * @param {Record<string, unknown> | undefined} contact
 */
function withoutPhoto(contact) {
  if (!contact) return contact;
  // Nor the write-back columns (#1760): the pending mark repeats contact data.
  const { photo: _photo, carddav_dirty: _dirty, carddav_write_attempts: _attempts, carddav_write_error: _error, ...rest } = contact;
  return rest;
}

/**
 * EIN MENSCH, EINE FARBE - auch hier.
 *
 * Ein Kontakt mit `family_user_id` IST ein Haushaltsmitglied, und die
 * Identitaetsfarben-Regel (DESIGN.md) sagt, dass eine Person ueberall in ihrer
 * eigenen Farbe erscheint. Die Kontaktzeile konnte das nicht: sie kannte nur
 * die Id und zeigte deshalb den Modulton - dieselbe rosa Scheibe fuer jedes
 * Mitglied, waehrend dieselben Menschen auf dem Dashboard, im Kalender und in
 * den Aufgaben ihre eigene tragen. Derselbe Befund, den v2.19 an der
 * Geburtstagskachel behoben hat, ein Modul weiter.
 *
 * DER JOIN KOSTET FAST NICHTS AN NUTZLAST: `avatar_data` entsteht nur fuer
 * Zeilen MIT Verknuepfung, und davon gibt es hoechstens so viele wie
 * Haushaltsmitglieder. Die drei Felder sind additiv, fuer `/api/v1`-Verbraucher
 * also unkritisch.
 *
 * EIN AUSDRUCK FUER ALLE LESER, und das ist der Punkt: Liste, Detail und die
 * Antwort des Schreibens holen denselben Kontakt: laege der Join nur in der
 * Liste, zeigte die Zeile die Mitgliedsfarbe und die geoeffnete Karte daneben
 * wieder den Modulton (`reference_codebase_gotchas`: die Reichweite einer
 * Korrektur ist nicht ihre Datei).
 */
const CONTACT_SELECT = `
  SELECT contacts.*,
         u.display_name  AS family_display_name,
         u.avatar_color  AS family_avatar_color,
         u.avatar_data   AS family_avatar_data,
         (u.id IS NOT NULL AND ${activeAccountSql('u')}) AS family_active,
         (contacts.photo IS NOT NULL) AS has_photo,
         (SELECT b.id FROM birthdays b WHERE ${CONTACT_BIRTHDAY} ${CONTACT_BIRTHDAY_ORDER}) AS birthday_id,
         (SELECT b.birth_date FROM birthdays b WHERE ${CONTACT_BIRTHDAY} ${CONTACT_BIRTHDAY_ORDER}) AS birthday_link_date,
         (SELECT b.year_unknown FROM birthdays b WHERE ${CONTACT_BIRTHDAY} ${CONTACT_BIRTHDAY_ORDER}) AS birthday_link_year_unknown
    FROM contacts
    LEFT JOIN users u ON u.id = contacts.family_user_id`;

/**
 * DER WEG ZUM GEBURTSTAG (Critique R21, D7). `birthday_id` ist der Eintrag im
 * Geburtstagsmodul, den der Import aus diesem Kontakt angelegt hat
 * (Migration 90, `birthdays.contact_id`, eindeutig je Kontakt), beim Kontakt
 * eines Haushaltsmitglieds dessen Profil-Geburtstag (#2214). Die
 * Kontaktseite fuehrt damit einen Link "In Geburtstagen anzeigen".
 *
 * Geburtstage gehoeren dem Modul `calendar` (server/authorize/catalog.ts) - eine
 * Mischstelle wie der Import in die Gegenrichtung (routes/birthdays.js,
 * `contactsHidden`). Wer den Kalender nicht lesen darf, bekommt keine id:
 * sie verriete sonst, wer im Geburtstagsmodul steht.
 *
 * SEIT R22 (D7) VERKNUEPFT AUCH DER GEBURTSTAG-DIALOG, und dann hat der Kontakt
 * oft selbst kein Datum: die Zeile "Geburtstag" fiele weg und mit ihr der Weg
 * zurueck. `birthday_link_date`/`_year_unknown` sind das Datum des
 * verknuepften Eintrags - zum ANZEIGEN, wo der Kontakt keins traegt. Das Datum
 * des Kontakts selbst bleibt unberuehrt (#2124 bleibt eigenstaendig). Dieselbe
 * Schranke wie die id: ohne Kalender-Leserecht nichts.
 */
function withBirthdayLink(req, contact) {
  if (!contact || mayReadModule(req, 'calendar')) return contact;
  return { ...contact, birthday_id: null, birthday_link_date: null, birthday_link_year_unknown: null };
}

/**
 * DER RUHIGE HINWEIS AUCH IM KONTAKT (Critique R22, D7). Der Geburtstag zeigt
 * "Ein Kontakt heisst genauso" (`suggested_contact_id`, routes/birthdays.js);
 * die Gegenrichtung fehlte, und wer vom Kontakt aus kam, sah nie, dass es den
 * Menschen schon als Geburtstag gibt. `suggested_birthday_id` ist der eine
 * unverknuepfte Geburtstag mit demselben Namen (derselbe Schluessel,
 * `sameNameKey`).
 *
 * Nur am EINZELNEN Kontakt (`readContact()`: GET/PUT /:id, POST / und POST
 * /import): die Leseansicht laedt ihn ohnehin nach, und die Liste muesste
 * sonst je Zeile alle Geburtstage durchgehen.
 * Dieselbe Schranke wie `birthday_id` (ohne Kalender-Leserecht nichts, es
 * verriete die Namen im Geburtstagsmodul), und nichts fuer einen schon
 * verknuepften Kontakt oder den einer Haushaltshilfe, den die Geburtstagsseite
 * nie vorschlaegt.
 */
function withBirthdaySuggestion(req, contact) {
  if (!contact || contact.birthday_id || !mayReadModule(req, 'calendar')) return contact;
  if (contact.family_user_id && db.get().prepare('SELECT 1 FROM housekeeping_workers WHERE user_id = ?').get(contact.family_user_id)) {
    return contact;
  }
  // Erst der Name (R22), sonst derselbe Tag (R23): dann nennt die Ansicht den
  // Geburtstag beim Namen ("Mit X verknuepfen?"), weil er anders heisst.
  const hit = birthdayLinkSuggestion(db.get(), contact);
  if (!hit) return contact;
  return hit.by === 'date'
    ? { ...contact, suggested_birthday_id: hit.id, suggested_birthday_name: hit.name }
    : { ...contact, suggested_birthday_id: hit.id };
}

/**
 * GET /api/v1/contacts
 * Alle Kontakte, optional nach Kategorie gefiltert und nach Name gesucht.
 * Query: ?category=<cat>&q=<search>
 * Response: { data: Contact[] }
 */
router.get('/', validateRequest(), (req, res) => {
  let sql    = CONTACT_SELECT;
  const params = [];
  const where  = ['NOT EXISTS (SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = contacts.family_user_id)'];

  if (req.query.category && validContactCategoryKeys().includes(req.query.category)) {
    where.push('contacts.category = ?');
    params.push(req.query.category);
  }

  if (req.query.q) {
    where.push('(contacts.name LIKE ? OR contacts.phone LIKE ? OR contacts.email LIKE ?)');
    const like = `%${req.query.q}%`;
    params.push(like, like, like);
  }

  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  // Sortiert nach Nachname, wo er bekannt ist; sonst nach dem Anzeigenamen (#535).
  // Spalten qualifiziert: seit dem Join auf `users` waeren `name` und
  // `category` sonst mehrdeutig.
  sql += ' ORDER BY contacts.category ASC, COALESCE(NULLIF(contacts.last_name, \'\'), contacts.name) COLLATE NOCASE ASC, contacts.name COLLATE NOCASE ASC';

  const names = contactNamer(db.get());
  const contacts = db.get().prepare(sql).all(...params)
    .map((c) => ({ ...withBirthdayLink(req, withoutPhoto(c)), display_name: names.shown(c) }));
  res.json({ data: contacts });
});

/**
 * Die geprueften Werte eines neuen Kontakts (prepareContact -> insertContact).
 * @typedef {{ name: any, category: any, phone: any, email: any, address: any, notes: any,
 *   birthday: any, birthdayYearUnknown: number, photo: any, parts: any, phones: any[], emails: any[], addresses: any[] }} ContactValues
 */

/**
 * Prueft einen Anlage-Body (POST / und je Eintrag POST /import, #2906).
 * Liefert entweder `refusal` (die Absage, wie POST / sie schickt: Text und
 * ggf. `reason`/`params`) oder die geprueften Werte fuer insertContact().
 * @param {any} body
 * @returns {{ refusal: { error: string, reason?: string, params?: object } } | { values: ContactValues }}
 */
function prepareContact(body) {
  // Strukturierte Namensteile haben Vorrang vor einem mitgesendeten `name` (#535).
  const nameParts = readNameParts(body);
  const vName    = limitedStr(nameParts.displayName ?? body.name, 'name', CONTACT_FIELD_MAX_LENGTH, { reason: 'contacts_name_too_long' }, true);
  const vCat     = oneOf(body.category || FALLBACK_CATEGORY, validContactCategoryKeys(), 'category');
  const vPhone   = limitedStr(body.phone,   'phone',   CONTACT_PHONE_MAX_LENGTH, { reason: 'contacts_phone_too_long' });
  const vEmail   = limitedStr(body.email,   'email',   CONTACT_FIELD_MAX_LENGTH, { reason: 'contacts_email_too_long' });
  const vAddress = limitedStr(body.address, 'address', MAX_TEXT,  { reason: 'contacts_address_too_long' });
  const vNotes   = limitedStr(body.notes,   'notes',   MAX_TEXT,  { reason: 'contacts_notes_too_long' });
  // Geburtstag (ISO YYYY-MM-DD, optional) - u. a. aus vCard-BDAY beim Import.
  // Speist den bestehenden #518-Geburtstags-Import (GET /birthdays/import/candidates).
  // Ohne Jahr (#2095): `birthday_year_unknown` setzt das Jahr auf den
  // Platzhalter, die Anzeige laesst es weg.
  const vYearUnknown = validateYearUnknown(body.birthday_year_unknown, 'birthday_year_unknown');
  const vBirthday = birthdayCheck(date(birthDateInput(body.birthday, vYearUnknown.value === true), 'birthday', false));
  const vPhoto    = validateContactPhoto(body.photo);
  const checks   = [vName, vCat, vPhone, vEmail, vAddress, vNotes, vYearUnknown, vBirthday, vPhoto,
                    ...namePartChecks(nameParts.parts)];
  const errors   = collectErrors(checks);
  if (errors.length) return { refusal: { error: errors.join(' '), ...fieldCase(vCat, checks, errors) } };

  // Validate multi-value fields if provided
  const multi = [
    [body.phones, validatePhones],
    [body.emails, validateEmails],
    [body.addresses, validateAddresses],
  ];
  for (const [list, validate] of multi) {
    if (list === undefined) continue;
    const checked = validate(list);
    if (!checked.valid) return { refusal: { error: checked.error, ...checked.case } };
  }

  return {
    values: {
      name: vName.value, category: vCat.value || FALLBACK_CATEGORY, phone: vPhone.value, email: vEmail.value,
      address: vAddress.value, notes: vNotes.value, birthday: vBirthday.value,
      birthdayYearUnknown: vBirthday.value && vYearUnknown.value ? 1 : 0,
      photo: vPhoto.value,
      parts: nameParts.parts,
      phones: Array.isArray(body.phones) ? body.phones : [],
      emails: Array.isArray(body.emails) ? body.emails : [],
      addresses: Array.isArray(body.addresses) ? body.addresses : [],
    },
  };
}

/**
 * Legt einen geprueften Kontakt samt Mehrfachfeldern an. Laeuft in der
 * Transaktion des Aufrufers (withTx), synchron.
 * @param {ContactValues} v
 * @returns {number} die neue Kontakt-ID
 */
function insertContact(v) {
  const result = db.get().prepare(`
    INSERT INTO contacts (name, category, phone, email, address, notes, birthday, birthday_year_unknown,
                          photo, first_name, last_name, middle_name, name_prefix, name_suffix)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(v.name, v.category, v.phone, v.email, v.address, v.notes, v.birthday, v.birthdayYearUnknown,
         v.photo ?? null, v.parts.firstName, v.parts.lastName, v.parts.middleName, v.parts.namePrefix, v.parts.nameSuffix);

  const contactId = Number(result.lastInsertRowid);

  // Insert phones. value_e164 ist additiv (Phase 2): der rohe value bleibt die
  // Wahrheit; value_e164 wird nur gesetzt, wo parsebar (sonst NULL).
  if (v.phones.length) {
    const defaultCountry = defaultCountryFromConfig(db.get());
    const insertPhone = db.get().prepare(`
      INSERT INTO contact_phones (contact_id, label, value, is_primary, value_e164)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const phone of v.phones) {
      insertPhone.run(contactId, phone.label, phone.value, phone.isPrimary ? 1 : 0,
                      toE164(phone.value, defaultCountry));
    }
  }

  if (v.emails.length) {
    const insertEmail = db.get().prepare(`
      INSERT INTO contact_emails (contact_id, label, value, is_primary)
      VALUES (?, ?, ?, ?)
    `);
    for (const email of v.emails) {
      insertEmail.run(contactId, email.label, email.value, email.isPrimary ? 1 : 0);
    }
  }

  if (v.addresses.length) {
    const insertAddress = db.get().prepare(`
      INSERT INTO contact_addresses (contact_id, label, street, city, state, postal_code, country, is_primary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const address of v.addresses) {
      insertAddress.run(
        contactId,
        address.label,
        address.street || null,
        address.city || null,
        address.state || null,
        address.postalCode || null,
        address.country || null,
        address.isPrimary ? 1 : 0
      );
    }
  }

  return contactId;
}

/**
 * EIN KONTAKT, EINE GESTALT (#3329): Detail, die Antwort von PUT und die von
 * POST und POST /import lesen hier. Bis #3329 las POST `SELECT * FROM
 * contacts`: die Foto-Bytes standen in der Antwort, `has_photo`, die
 * Mitgliedsfarbe und der Weg zum Geburtstag fehlten, und ein API-Client bekam
 * eine andere Gestalt als von Liste und Detail. Die App selbst sendet kein
 * Foto (Kontaktfotos kommen ueber den CardDAV-Sync in die Zeile).
 *
 * Beim Anlegen schon der Vorschlag (R23, G5-P2): wer "Tante Ingrid" mit dem
 * Datum von "Ingrid Mueller" anlegt, sieht die Frage sofort.
 * @param {any} req
 * @param {number} contactId
 * @returns {Record<string, unknown> | undefined} undefined, wenn es die Zeile nicht gibt
 */
function readContact(req, contactId) {
  const contact = db.get().prepare(`${CONTACT_SELECT} WHERE contacts.id = ?`).get(contactId);
  if (!contact) return undefined;
  return {
    ...withBirthdaySuggestion(req, withBirthdayLink(req, withoutPhoto(contact))),
    // The name as the household wants it shown (#3791); `name` stays the stored one.
    display_name: contactNamer(db.get()).shown(contact),
    ...loadMultiValueFields(contactId)
  };
}

/**
 * POST /api/v1/contacts
 * Neuen Kontakt anlegen.
 * Body: { name, category?, phone?, email?, address?, notes?, photo?, phones?, emails?, addresses? }
 * Response: { data: Contact }
 */
router.post('/', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const prepared = prepareContact(req.body);
  if ('refusal' in prepared) return res.status(400).json({ ...prepared.refusal, code: 400 });
  const contactId = withTx(db.get(), () => insertContact(prepared.values));
  res.status(201).json({ data: readContact(req, contactId) });
});

/**
 * POST /api/v1/contacts/import
 * Viele Kontakte in einer Anfrage anlegen (vCard-Import, #2906). Je Kontakt
 * eine Anfrage lief bei einigen hundert Kontakten in das Limit von 300
 * Anfragen pro Minute. Jeder Eintrag wird wie POST / geprueft; ein
 * abgewiesener steht mit seinem Index in `failed`, die uebrigen werden in
 * einer Transaktion angelegt.
 * Body: { contacts: ContactCreate[] } (1 bis MAX_CONTACT_IMPORT, Schema)
 * Response: 201 { data: { created: Contact[], failed: [{ index, error, reason?, params? }] } }
 */
router.post('/import', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  /** @type {Array<{ index: number, error: string, reason?: string, params?: object }>} */
  const failed = [];
  /** @type {ContactValues[]} */
  const accepted = [];
  req.body.contacts.forEach((/** @type {any} */ body, /** @type {number} */ index) => {
    const prepared = prepareContact(body);
    if ('refusal' in prepared) failed.push({ index, ...prepared.refusal });
    else accepted.push(prepared.values);
  });
  const ids = withTx(db.get(), () => accepted.map((values) => insertContact(values)));
  res.status(201).json({ data: { created: ids.map((id) => readContact(req, id)), failed } });
});

/**
 * PUT /api/v1/contacts/:id
 * Kontakt bearbeiten.
 * Body: alle Felder optional, phones/emails/addresses mit Replacement-Semantik;
 * die fuenf Namensteile nur zusammen (Schema, #2810)
 * Response: { data: Contact }
 */
router.put('/:id', validateRequest(), (req, res) => {
  const id      = pathId(req);
  const contact = db.get().prepare('SELECT * FROM contacts WHERE id = ?').get(id);
  if (!contact) return res.status(404).json({ error: 'Contact not found.', code: 404, reason: 'contacts_contact_not_found' });

  // Namensteile (#535): sobald welche mitkommen, ersetzen sie die gespeicherten
  // und der Anzeigename wird neu daraus abgeleitet. Das Schema verlangt die
  // Gruppe vollstaendig (#2810, `dependentRequired`): steht einer im Rumpf,
  // stehen alle fuenf da, ein fehlender wird hier also nie still `null`.
  const nameParts = readNameParts(req.body);
  const derivedName = nameParts.provided ? nameParts.displayName : null;

  const checks = [];
  if (nameParts.provided)              checks.push(...namePartChecks(nameParts.parts));
  if (req.body.name     !== undefined) checks.push(limitedStr(req.body.name, 'name', CONTACT_FIELD_MAX_LENGTH, { reason: 'contacts_name_too_long' }));
  const vCat = req.body.category !== undefined ? oneOf(req.body.category, validContactCategoryKeys(), 'category') : null;
  if (vCat) checks.push(vCat);
  if (req.body.phone    !== undefined) checks.push(limitedStr(req.body.phone,   'phone',   CONTACT_PHONE_MAX_LENGTH, { reason: 'contacts_phone_too_long' }));
  if (req.body.email    !== undefined) checks.push(limitedStr(req.body.email,   'email',   CONTACT_FIELD_MAX_LENGTH, { reason: 'contacts_email_too_long' }));
  if (req.body.address  !== undefined) checks.push(limitedStr(req.body.address, 'address', MAX_TEXT,  { reason: 'contacts_address_too_long' }));
  if (req.body.notes    !== undefined) checks.push(limitedStr(req.body.notes,   'notes',   MAX_TEXT,  { reason: 'contacts_notes_too_long' }));
  const vPhoto = validateContactPhoto(req.body.photo);
  checks.push(vPhoto);
  // Fehlt `birthday_year_unknown`, bleibt die gespeicherte Marke (#2095); wer
  // sie abnimmt, schickt das Jahr mit, sonst wuerde der Platzhalter 2000 zum
  // echten Geburtsjahr.
  const vYearUnknown = validateYearUnknown(req.body.birthday_year_unknown, 'birthday_year_unknown');
  checks.push(vYearUnknown);
  const yearUnknown = vYearUnknown.value ?? contact.birthday_year_unknown === 1;
  let birthday = contact.birthday;
  if (req.body.birthday !== undefined) {
    const vBirthday = birthdayCheck(date(birthDateInput(req.body.birthday, yearUnknown), 'birthday', false));
    checks.push(vBirthday);
    birthday = vBirthday.value;
  } else if (yearUnknown && contact.birthday_year_unknown !== 1 && contact.birthday) {
    birthday = placeholderBirthDate(contact.birthday);
  } else if (vYearUnknown.value === false && contact.birthday_year_unknown === 1 && contact.birthday) {
    checks.push({ value: null, error: 'Birthday with its year is required when birthday_year_unknown is turned off.' });
  }
  const errors = collectErrors(checks);
  if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400, ...fieldCase(vCat, checks, errors) });

  // Validate multi-value fields if provided
  if (req.body.phones !== undefined) {
    const phonesValidation = validatePhones(req.body.phones);
    if (!phonesValidation.valid) {
      return res.status(400).json({ error: phonesValidation.error, code: 400, ...phonesValidation.case });
    }
  }

  if (req.body.emails !== undefined) {
    const emailsValidation = validateEmails(req.body.emails);
    if (!emailsValidation.valid) {
      return res.status(400).json({ error: emailsValidation.error, code: 400, ...emailsValidation.case });
    }
  }

  if (req.body.addresses !== undefined) {
    const addressesValidation = validateAddresses(req.body.addresses);
    if (!addressesValidation.valid) {
      return res.status(400).json({ error: addressesValidation.error, code: 400, ...addressesValidation.case });
    }
  }

  // Die E-Mail-Adressen eines verknuepften Kontakts fuehren zu seinem Konto
  // (Passwort-Reset, SSO-Verknuepfung): sie aendern nur die Person selbst
  // oder ein Admin. Die Regel steht in services/contact-identity.js.
  const actor = contactActorFromRequest(req);
  if (!mayChangeContactEmails(contact, actor)) {
    const storedEmails = db.get()
      .prepare('SELECT value FROM contact_emails WHERE contact_id = ?')
      .all(id).map((r) => r.value);
    if (bodyChangesContactEmails(contact, storedEmails, req.body)) {
      return res.status(403).json({
        error: 'Only this member or an admin, signed in or with a full-access token, can change the email addresses of a household member.',
        code: 403,
        reason: 'contact_email_protected',
      });
    }
    // Gleiche Adressen (etwa nur anders geschrieben): die gespeicherten
    // bleiben unangetastet, wie sie sind.
    delete req.body.email;
    delete req.body.emails;
  } else if (contact.family_user_id && !actor.isAdmin
    && (req.body.email !== undefined || Array.isArray(req.body.emails))) {
    // Die Person selbst an ihrem eigenen Kontakt: eine Adresse, die schon ein
    // anderes Konto traegt, fuehrt sie nicht neu ein (GHSA-6pmj-w42g-g6qv,
    // dieselbe Regel wie PATCH /auth/me/profile). Synchron bis zum
    // Schreiben, kein await dazwischen.
    const storedEmails = db.get()
      .prepare('SELECT value FROM contact_emails WHERE contact_id = ?')
      .all(id).map((r) => r.value);
    const taken = emailsTakenByOtherAccounts(db.get(), {
      userId: contact.family_user_id,
      before: [contact.email, ...storedEmails],
      after: [
        req.body.email !== undefined ? req.body.email : contact.email,
        ...(Array.isArray(req.body.emails) ? req.body.emails.map((e) => e?.value) : storedEmails),
      ],
    });
    if (taken.length) {
      return res.status(409).json({ error: EMAIL_IN_USE_MESSAGE, code: 409, reason: 'email_in_use' });
    }
  }

  // Update contact and multi-value fields in a transaction
  let writeBackAccount = null;
  const refusedNow = withTx(db.get(), () => {
    // Die Adressen eines Administrators fuehren zu einem Administratorkonto:
    // nur mit Browser-Anmeldung (`appoint`).
    if (contact.family_user_id) {
      const storedEmails = db.get()
        .prepare('SELECT value FROM contact_emails WHERE contact_id = ?')
        .all(id).map((/** @type {any} */ r) => r.value);
      const refused = appointRefusalNow(db.get(), req, {
        userId: contact.family_user_id,
        signInChanges: bodyChangesContactEmails(contact, storedEmails, req.body),
      });
      if (refused) return refused;
    }

    // What the address book is written from: the contact before this edit (#1760).
    const before = writeBackSnapshot(db.get(), id);

    // DAS FOTO IN DERSELBEN TRANSAKTION (Review zu #2128): es stand hinter dem
    // COMMIT, also konnte der Kontakt gespeichert sein und sein Bild nicht -
    // oder das alte Bild stehen bleiben, obwohl der Aufrufer `null` geschickt
    // hatte und eine 200 bekam. Eigenes Statement, nicht Teil des UPDATE
    // darunter: nur ein mitgeschicktes Feld darf die Spalte anfassen.
    if (vPhoto.value !== undefined) {
      db.get().prepare('UPDATE contacts SET photo = ? WHERE id = ?').run(vPhoto.value, id);
    }

    if (contact.family_user_id && req.body.email !== undefined) {
      endResetLinksOnNewAddress(db.get(), contact.family_user_id, contact.email, req.body.email);
    }

    // Update scalar fields
    db.get().prepare(`
      UPDATE contacts
      SET name        = COALESCE(?, name),
          category    = COALESCE(?, category),
          phone       = ?,
          email       = ?,
          address     = ?,
          notes       = ?,
          birthday    = ?,
          birthday_year_unknown = ?,
          first_name  = ?,
          last_name   = ?,
          middle_name = ?,
          name_prefix = ?,
          name_suffix = ?
      WHERE id = ?
    `).run(
      derivedName ?? req.body.name?.trim() ?? null,
      req.body.category ?? null,
      req.body.phone   !== undefined ? (req.body.phone?.trim()   || null) : contact.phone,
      req.body.email   !== undefined ? (req.body.email?.trim()   || null) : contact.email,
      req.body.address !== undefined ? (req.body.address?.trim() || null) : contact.address,
      req.body.notes   !== undefined ? (req.body.notes?.trim()   || null) : contact.notes,
      birthday || null,
      birthday && yearUnknown ? 1 : 0,
      nameParts.provided ? nameParts.parts.firstName  : contact.first_name,
      nameParts.provided ? nameParts.parts.lastName   : contact.last_name,
      nameParts.provided ? nameParts.parts.middleName : contact.middle_name,
      nameParts.provided ? nameParts.parts.namePrefix : contact.name_prefix,
      nameParts.provided ? nameParts.parts.nameSuffix : contact.name_suffix,
      id
    );
    // An imported birthday takes the date over, in this request (#2124).
    followContactBirthday(db.get(), id);

    // Replace phones (delete all, insert new). value_e164 additiv mitberechnen
    // (Phase 2), value bleibt der rohe Eingabewert.
    if (req.body.phones !== undefined && Array.isArray(req.body.phones)) {
      db.get().prepare('DELETE FROM contact_phones WHERE contact_id = ?').run(id);

      const defaultCountry = defaultCountryFromConfig(db.get());
      const insertPhone = db.get().prepare(`
        INSERT INTO contact_phones (contact_id, label, value, is_primary, value_e164)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const phone of req.body.phones) {
        insertPhone.run(id, phone.label, phone.value, phone.isPrimary ? 1 : 0,
                        toE164(phone.value, defaultCountry));
      }
    }

    // Replace emails (delete all, insert new)
    if (req.body.emails !== undefined && Array.isArray(req.body.emails)) {
      db.get().prepare('DELETE FROM contact_emails WHERE contact_id = ?').run(id);

      const insertEmail = db.get().prepare(`
        INSERT INTO contact_emails (contact_id, label, value, is_primary)
        VALUES (?, ?, ?, ?)
      `);
      for (const email of req.body.emails) {
        insertEmail.run(id, email.label, email.value, email.isPrimary ? 1 : 0);
      }
    }

    // Replace addresses (delete all, insert new)
    if (req.body.addresses !== undefined && Array.isArray(req.body.addresses)) {
      db.get().prepare('DELETE FROM contact_addresses WHERE contact_id = ?').run(id);

      const insertAddress = db.get().prepare(`
        INSERT INTO contact_addresses (contact_id, label, street, city, state, postal_code, country, is_primary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const address of req.body.addresses) {
        insertAddress.run(
          id,
          address.label,
          address.street || null,
          address.city || null,
          address.state || null,
          address.postalCode || null,
          address.country || null,
          address.isPrimary ? 1 : 0
        );
      }
    }
    writeBackAccount = markContactForWriteBack(db.get(), id, before);
    return null;
  });
  if (refusedNow) return refusedNow(res);

  res.json({ data: readContact(req, id) });
  // After the answer: the server call must neither delay nor fail it.
  if (writeBackAccount) flushContactWriteBack(writeBackAccount);
});

/**
 * DELETE /api/v1/contacts
 * Viele Kontakte in einer Anfrage loeschen (Mehrfachauswahl, #2981). Je
 * Kontakt eine Anfrage lief bei ~1100 Kontakten in das Limit von 300 Anfragen
 * pro Minute, und ein Teil blieb stehen. Wie DELETE /:id: ein Kontakt eines
 * AKTIVEN Haushaltsmitglieds bleibt (`kept`), eine ID, die es nicht mehr gibt,
 * ist kein Fehler (ein anderes Mitglied war schneller, #1909). Ein Ehemaliger
 * ist kein Mitglied mehr (#1381, #3402): sein Kontakt loescht sich wie jeder
 * ohne `family_user_id` - die Zeile in `users` bleibt fuer Urheberschaft und
 * Salden unberuehrt, nur der Adressbuch-Eintrag geht.
 * Body: { ids: number[] } (1 bis MAX_CONTACT_DELETE, Schema)
 * Response: 200 { data: { deleted: number, kept: number[] } }
 */
router.delete('/', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const list = sqlInList(req.body.ids);
  const activeMember = `EXISTS (SELECT 1 FROM users u WHERE u.id = contacts.family_user_id AND ${activeAccountSql('u')})`;
  const { deleted, kept } = withTx(db.get(), () => {
    const kept = db.get()
      .prepare(`SELECT id FROM contacts WHERE ${activeMember} AND id IN (${list.sql}) ORDER BY id`)
      .all(list.param).map((/** @type {any} */ row) => row.id);
    const deleted = db.get()
      .prepare(`DELETE FROM contacts WHERE NOT ${activeMember} AND id IN (${list.sql})`)
      .run(list.param).changes;
    return { deleted, kept };
  });
  res.json({ data: { deleted, kept } });
});

/**
 * DELETE /api/v1/contacts/:id
 * Kontakt löschen. Ein Kontakt eines AKTIVEN Haushaltsmitglieds bleibt - ein
 * Ehemaliger ist kein Mitglied mehr (#1381, #3402), sein Adressbuch-Eintrag
 * loescht sich wie jeder andere.
 * Response: 204 No Content
 */
router.delete('/:id', validateRequest(), (req, res) => {
  const id     = pathId(req);
  const contact = db.get().prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(id);
  if (!contact) return res.status(404).json({ error: 'Contact not found.', code: 404, reason: 'contacts_contact_not_found' });

  if (contact.family_user_id && isActiveAccount(db.get(), contact.family_user_id)) {
    return res.status(403).json({ error: 'A household member cannot be deleted from the contact list.', code: 403, reason: 'family_member_contact' });
  }

  const result = db.get().prepare('DELETE FROM contacts WHERE id = ?').run(id);
  if (result.changes === 0)
    return res.status(404).json({ error: 'Contact not found.', code: 404, reason: 'contacts_contact_not_found' });
  res.status(204).end();
});

/**
 * GET /api/v1/contacts/meta
 * Kategorien-Liste für Dropdowns, dazu die waehlbaren Kategorie-Toene.
 *
 * `categoryColors` steht hier und nicht im Klienten, damit die Auswahl und die
 * Annahme dieselbe Liste sind: eine zweite Aufzaehlung im Frontend waere beim
 * naechsten Ton stumm veraltet und der Server wiese sie mit 400 ab.
 *
 * Response: { data: { categories, categoryColors } }
 */
router.get('/meta', validateRequest(), (_req, res) => {
  res.json({ data: { categories: loadContactCategories(), categoryColors: CONTACT_CATEGORY_COLORS } });
});

/**
 * GET /api/v1/contacts/:id
 * Einzelnen Kontakt abrufen mit Multi-Value Fields (phones, emails, addresses).
 * Response: { data: Contact }
 */
router.get('/:id', validateRequest(), (req, res) => {
  const id = pathId(req);
  const contact = readContact(req, id);
  if (!contact) return res.status(404).json({ error: 'Contact not found.', code: 404, reason: 'contacts_contact_not_found' });
  res.json({ data: contact });
});

/**
 * GET /api/v1/contacts/:id/photo
 * Kontakt-Foto als Bild-Bytes zurückliefern.
 * Sendet den gespeicherten data-URL-Inhalt als rohe Bild-Bytes; setzt ETag
 * für Browser-Caching (kein separater Upload-Endpunkt nötig).
 */
router.get('/:id/photo', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const id = pathId(req);
  const row = db.get().prepare('SELECT photo FROM contacts WHERE id = ?').get(id);
  if (!row) return res.status(404).json({ error: 'Contact not found.', code: 404, reason: 'contacts_contact_not_found' });
  if (!row.photo) return res.status(404).json({ error: 'Contact has no photo.', code: 404, reason: 'contacts_no_photo' });

  // Beide Formen, nicht nur die mit Praefix: ein vor #2128 synchronisiertes
  // Foto liegt als nackte Base64-Zeichen da (siehe decodeStoredPhoto).
  const decoded = decodeStoredPhoto(row.photo);
  // 422, nicht 500: ein Spaltenwert, der kein Bild ist, ist kein Fehler DIESES
  // Servers - er benennt den Fall und laesst die Liste weiterlaufen.
  if (!decoded) {
    return res.status(422).json({
      error: 'Stored photo is not a readable image.', code: 422, reason: 'contacts_photo_unreadable',
    });
  }

  const { mime, buffer: buf } = decoded;
  // DER ETAG IST EIN INHALTS-HASH, KEINE LAENGE. Vorher stand hier die
  // Bytelaenge: zwei verschiedene Fotos gleicher Groesse galten damit als
  // dasselbe Bild, und `If-None-Match` beantwortete das eine mit dem anderen.
  const etag = `"${createHash('sha256').update(buf).digest('hex').slice(0, 32)}"`;

  // Die 304 traegt Validator und Politik wie die 200 (Vorbild
  // /people/:id/avatar): ohne sie bliebe das `no-store` aus server/index.js
  // stehen, und der Browser verwuerfe das gerade bestaetigte Bild.
  // `no-cache` HEISST NICHT "nicht zwischenspeichern", sondern "vor dem
  // Benutzen nachfragen" - der Browser behaelt das Bild und bekommt auf den
  // bedingten GET ein 304, solange der Hash gleich bleibt. Vorher stand hier
  // `max-age=31536000, immutable` auf einer Adresse, die sich NIE aendert:
  // ein neues Foto desselben Kontakts blieb damit ein Jahr unsichtbar.
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) return res.status(304).end();
  res.setHeader('Content-Type', mime);
  res.send(buf);
});

/**
 * GET /api/v1/contacts/:id/vcard
 * Kontakt als vCard 3.0 (.vcf) exportieren.
 * Response: text/vcard Dateidownload
 */
router.get('/:id/vcard', validateRequest(), (req, res) => {
  const id      = pathId(req);
  const contact = db.get().prepare('SELECT * FROM contacts WHERE id = ?').get(id);
  if (!contact) return res.status(404).json({ error: 'Contact not found.', code: 404, reason: 'contacts_contact_not_found' });

  const esc = (v) => String(v || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${esc(contact.name)}`,
    // Strukturierte Komponenten exportieren, wo bekannt (#535); sonst trägt
    // das Familiennamen-Feld weiterhin den Anzeigenamen als Ganzes.
    (contact.first_name || contact.last_name)
      ? `N:${esc(contact.last_name)};${esc(contact.first_name)};${esc(contact.middle_name)};${esc(contact.name_prefix)};${esc(contact.name_suffix)}`
      : `N:${esc(contact.name)};;;;`,
  ];
  if (contact.phone)   lines.push(`TEL;TYPE=VOICE:${esc(contact.phone)}`);
  if (contact.email)   lines.push(`EMAIL:${esc(contact.email)}`);
  if (contact.address) lines.push(`ADR;TYPE=HOME:;;${esc(contact.address)};;;;`);
  if (contact.notes)   lines.push(`NOTE:${esc(contact.notes)}`);
  // Ohne Jahr in Apples Form (#2095): vCard 3.0 kennt kein `--MMDD`, und
  // sabre/vobject (Nextcloud, Baikal) schreibt jahrlose Geburtstage in 3.0
  // genau so. Apple liest die Marke und zeigt kein Jahr; der eigene Import
  // (Sync und .vcf) erkennt sie ebenfalls.
  if (contact.birthday && contact.birthday_year_unknown === 1) {
    lines.push(`BDAY;X-APPLE-OMIT-YEAR=1604:1604${esc(contact.birthday).slice(4, 10)}`);
  } else if (contact.birthday) {
    lines.push(`BDAY:${esc(contact.birthday)}`);
  }
  if (contact.category) lines.push(`CATEGORIES:${esc(contact.category)}`);
  lines.push('END:VCARD');

  const vcf      = lines.join('\r\n');
  const filename = encodeURIComponent(contact.name.replace(/[^a-zA-Z0-9-_ ]/g, '_')) + '.vcf';

  res.setHeader('Content-Type', 'text/vcard; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(vcf);
});

export default router;
export { validatePhones, validateEmails, validateAddresses };
