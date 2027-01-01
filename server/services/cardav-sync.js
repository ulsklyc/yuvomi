/**
 * Modul: CardDAV Contacts Sync
 * Zweck: Multi-Account CardDAV synchronization with addressbook selection
 * Abhängigkeiten: tsdav, server/db.js
 */

import { endFollowOnContradictingDate, followContactBirthday } from './birthdays.js';
import { runExternalJob, SKIPPED_FOR_RESTORE } from '../utils/restore-state.js';
import { runSerialized, runSerializedDb } from '../utils/sync-lock.js';
import { createLogger } from '../logger.js';
const log = createLogger('CardDAV');

import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { composeDisplayName, normalizeNameParts } from '../../public/shared/contact-name.ts';
import { toE164, defaultCountryFromConfig } from '../utils/phone.js';
import { mayChangeContactEmails } from './contact-identity.js';
import { sameCredentialOrigin } from '../utils/credential-origin.js';
import { createCardDAVClient } from '../utils/caldav-client.js';
import { dropPendingWrites, hasPendingWrites, noteNotConnected, writePendingContacts } from './cardav-outbound.ts';
import { calendarDisplayName } from '../utils/calendar-meta.js';

// --------------------------------------------------------
// Helper Functions
// --------------------------------------------------------

/**
 * Hebt vCard-Escapes in einem Wert auf: `\,` `\;` `\\` sowie `\n`/`\N`
 * (RFC 6350 / 2426). Manche Server (z. B. mailbox.org, Issue #531) liefern
 * FN/N/ADR mit literalen Backslash-Sequenzen wie `Surname\, Given`.
 * @param {string} value
 * @returns {string}
 */
function unescapeVCardValue(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/\\([\\,;nN])/g, (_, ch) =>
    (ch === 'n' || ch === 'N') ? '\n' : ch
  );
}

/**
 * Zerlegt einen strukturierten vCard-Wert (N, ADR) an *unescapten*
 * Trennzeichen. Ein maskiertes `\;`/`\,` innerhalb einer Komponente bleibt
 * dabei erhalten und wird erst anschließend per unescapeVCardValue aufgelöst.
 * @param {string} value
 * @param {string} separator - Einzelzeichen (';' oder ',')
 * @returns {Array<string>}
 */
function splitVCardValue(value, separator) {
  const parts = [];
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1];
      i++;
    } else if (ch === separator) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

/**
 * Erkennt Quoted-Printable-Transfer-Encoding (vCard 2.1) in den Property-
 * Parametern. Spiegelt public/utils/vcard.ts#isQuotedPrintable.
 * @param {Array<string>} params
 */
function isQuotedPrintableParams(params) {
  return params.some(p => /^ENCODING=(?:QUOTED-PRINTABLE|QP)$/i.test(p.trim()));
}

/**
 * Liest den CHARSET-Parameter (Default 'utf-8').
 * Spiegelt public/utils/vcard.ts#charsetOf.
 * @param {Array<string>} params
 */
function charsetOfParams(params) {
  const p = params.find(x => /^CHARSET=/i.test(x.trim()));
  const raw = p ? p.trim().slice(p.trim().indexOf('=') + 1).trim() : '';
  return raw || 'utf-8';
}

/**
 * Dekodiert einen Quoted-Printable-Wert (RFC 2045, vCard 2.1) in Text. Sammelt
 * `=XX`-Oktette (und literale Bytes) und dekodiert die Byte-Folge als `charset`
 * - nur so werden Mehrbyte-Zeichen wie das tuerkische "ı" (UTF-8 C4 B1) oder
 * "ş" (C5 9F) korrekt, statt buchstaeblich als "=C4=B1" zu erscheinen.
 * Soft-Line-Breaks (`=` am Zeilenende) werden zuvor entfernt; unbekanntes
 * Charset faellt auf UTF-8 zurueck. Spiegelt
 * public/utils/vcard.ts#decodeQuotedPrintable.
 */
function decodeQuotedPrintable(value, charset) {
  const joined = String(value == null ? '' : value).replace(/=\r?\n/g, '');
  const bytes = [];
  for (let i = 0; i < joined.length; i++) {
    const ch = joined[i];
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(joined.substr(i + 1, 2))) {
      bytes.push(parseInt(joined.substr(i + 1, 2), 16));
      i += 2;
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  const octets = Uint8Array.from(bytes);
  try {
    return new TextDecoder(charset || 'utf-8').decode(octets);
  } catch {
    return new TextDecoder('utf-8').decode(octets);
  }
}

/**
 * DER BILDTYP EINER vCARD-3-PHOTO-ZEILE, GEGEN DIE ALLOWLIST (#2128).
 *
 * `TYPE=` kommt in jeder Schreibweise vor, die Exporteure sich gedacht haben:
 * `TYPE=JPEG`, `TYPE=jpg`, `TYPE=image/jpeg`. Hier stand
 * `image/${TYPE-Wert}` - aus `TYPE=image/jpeg` wurde damit
 * `image/image/jpeg`, und das Foto war als data-URL unbrauchbar.
 *
 * Ein unbekannter Typ wird NICHT durchgelassen, sondern faellt auf jpeg
 * zurueck: der Wert wandert in ein `data:`-Praefix, und was dort steht,
 * bestimmt, wie ein Browser die Bytes liest.
 *
 * @param {string[]} params Die Parameter der PHOTO-Zeile
 * @returns {string} Ein MIME-Typ von der Allowlist
 */
function photoMimeFromType(params) {
  const raw = (params.find(p => /^TYPE=/i.test(p)) || '').replace(/^TYPE=/i, '').trim().toLowerCase();
  const bare = raw.replace(/^image\//, '');
  /** @type {Record<string, string>} */
  const ALLOWED = { jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
  return ALLOWED[bare] || 'image/jpeg';
}

/**
 * Parse vCard text into structured object
 * @param {string} vCardText - Raw vCard data
 * @returns {Object} Parsed vCard object
 */
function parseVCard(vCardText) {
  const lines = vCardText.split(/\r?\n/).filter(line => line.trim());
  const vcard = {
    uid: null,
    name: null,
    // FN unverändert, nur als Fallback wenn N fehlt (#535)
    formattedName: null,
    // Strukturierte N-Komponenten (#535)
    firstName: null,
    lastName: null,
    middleName: null,
    namePrefix: null,
    nameSuffix: null,
    phones: [],
    emails: [],
    addresses: [],
    organization: null,
    jobTitle: null,
    website: null,
    birthday: null,
    birthdayYearUnknown: false,
    photo: /** @type {string | null} */ (null),
    nickname: null,
    notes: null,
    categories: null,
  };

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];

    // Handle line folding (continuation lines start with space or tab)
    while (i + 1 < lines.length && /^[ \t]/.test(lines[i + 1])) {
      line += lines[i + 1].substring(1);
      i++;
    }

    const colonIndex = line.indexOf(':');
    if (colonIndex === -1) continue;

    const fullKey = line.substring(0, colonIndex);
    // Parse property and parameters
    const [prop, ...params] = fullKey.split(';');
    // Eine Gruppe vor dem Namen (RFC 6350 3.3, `item1.EMAIL`) gehoert nicht zum
    // Namen: Apple und Google haengen so ihr X-ABLabel an einen Wert.
    // Verhaltensgleich zu public/utils/vcard.ts#PROPERTY_GROUP.
    const property = prop.replace(/^[a-z0-9-]+\./i, '').toUpperCase();

    let value = line.substring(colonIndex + 1).trim();

    // Quoted-Printable (vCard 2.1): erst Soft-Line-Breaks ('=' am Zeilenende)
    // zusammenziehen, dann in Text dekodieren. Nur bei deklariertem ENCODING,
    // damit literale '=' in normalen Werten (URLs, Notizen) unangetastet bleiben.
    if (isQuotedPrintableParams(params)) {
      while (/=[ \t]*$/.test(value) && i + 1 < lines.length) {
        value = value.replace(/=[ \t]*$/, '') + lines[i + 1].trim();
        i++;
      }
      value = decodeQuotedPrintable(value, charsetOfParams(params));
    }

    switch (property) {
      case 'UID':
        vcard.uid = value;
        break;

      case 'FN':
        if (!vcard.formattedName) vcard.formattedName = unescapeVCardValue(value);
        break;

      case 'N': {
        // Strukturierte Komponenten erhalten (#535).
        // Format: Family;Given;Middle;Prefix;Suffix
        if (vcard.lastName || vcard.firstName) break; // nur die erste N-Zeile
        const parts = splitVCardValue(value, ';').map(unescapeVCardValue);
        const structured = normalizeNameParts({
          lastName:   parts[0],
          firstName:  parts[1],
          middleName: parts[2],
          namePrefix: parts[3],
          nameSuffix: parts[4],
        });
        Object.assign(vcard, structured);
        break;
      }

      // Nextcloud legt leere Standardfelder an (`TEL;TYPE=home,voice:`). Ein
      // leerer Wert ist keine Nummer und keine Adresse: gespeichert machte er
      // jede weitere Karte mit leerem Feld zum Treffer im Smart-Merge (#2513).
      case 'TEL': {
        const phoneValue = unescapeVCardValue(value).trim();
        if (!phoneValue) break;
        vcard.phones.push({ label: extractType(params) || 'other', value: phoneValue });
        break;
      }

      case 'EMAIL': {
        const emailValue = unescapeVCardValue(value).trim();
        if (!emailValue) break;
        vcard.emails.push({ label: extractType(params) || 'other', value: emailValue });
        break;
      }

      case 'ADR':
        // Format: POBox;Extended;Street;City;State;Postal;Country
        const adrParts = splitVCardValue(value, ';').map(unescapeVCardValue);
        const adrType = extractType(params) || 'other';
        vcard.addresses.push({
          label: adrType,
          street: adrParts[2] || null,
          city: adrParts[3] || null,
          state: adrParts[4] || null,
          postalCode: adrParts[5] || null,
          country: adrParts[6] || null,
        });
        break;

      case 'ORG':
        vcard.organization = unescapeVCardValue(value);
        break;

      case 'TITLE':
        vcard.jobTitle = unescapeVCardValue(value);
        break;

      case 'URL':
        // Take first URL if multiple exist
        if (!vcard.website) vcard.website = value;
        break;

      case 'BDAY': {
        // ISO (YYYY-MM-DD); ohne Jahr mit Platzhalterjahr und Marke (#2095).
        // Die Parameter zaehlen mit: Apples Marke steht dort.
        const parsed = parseBirthday(value, params);
        vcard.birthday = parsed ? parsed.date : null;
        vcard.birthdayYearUnknown = parsed ? parsed.yearUnknown : false;
        break;
      }

      case 'PHOTO':
        // vCard 3: ENCODING=BASE64 → normalise to data URL.
        if (params.some(p => p.toUpperCase().includes('ENCODING=BASE64') || p.toUpperCase().includes('ENCODING=B'))) {
          vcard.photo = `data:${photoMimeFromType(params)};base64,${value}`;
        } else if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(value)) {
          // Dieselbe Allowlist wie vCard 3 (photoMimeFromType): SVG, bmp oder
          // heic werden nicht gespeichert.
          // vCard 4: PHOTO:data:image/jpeg;base64,…
          vcard.photo = value;
        }
        break;

      case 'NICKNAME':
        vcard.nickname = unescapeVCardValue(value);
        break;

      case 'NOTE':
        vcard.notes = unescapeVCardValue(value);
        break;

      case 'CATEGORIES':
        vcard.categories = unescapeVCardValue(value);
        break;
    }
  }

  // Anzeigename einheitlich aus N ableiten; FN nur, wenn N keine Namensteile
  // trägt (manche Server liefern nur FN oder ein leeres `N:;;;;`) - #535.
  vcard.name = composeDisplayName(vcard) || vcard.formattedName;

  return vcard;
}

/**
 * Extract TYPE parameter from vCard property parameters
 * @param {Array<string>} params - Property parameters
 * @returns {string|null} Type value
 */
function extractType(params) {
  // Priority order: more specific types first
  const typeHierarchy = ['CELL', 'MOBILE', 'HOME', 'WORK', 'FAX', 'OTHER', 'VOICE'];

  let foundType = null;

  for (const param of params) {
    const upper = param.toUpperCase();
    if (upper.startsWith('TYPE=')) {
      return param.substring(5).toLowerCase();
    }
    // Some vCards use TYPE without =
    if (typeHierarchy.includes(upper)) {
      // Keep the most specific type (earlier in hierarchy)
      const currentIndex = typeHierarchy.indexOf(upper);
      const foundIndex = foundType ? typeHierarchy.indexOf(foundType.toUpperCase()) : -1;

      if (foundIndex === -1 || currentIndex < foundIndex) {
        foundType = upper.toLowerCase();
      }
    }
  }

  return foundType;
}

/** Platzhalterjahr eines Geburtstags ohne Jahr; Spiegel von server/services/birthdays.js. */
const YEAR_UNKNOWN_PLACEHOLDER = 2000;

/** Tag und Monat ohne Jahr, im Schaltjahr gueltig - sonst null. */
function yearlessBirthday(month, day) {
  const m = Number(month);
  const d = Number(day);
  const probe = new Date(Date.UTC(YEAR_UNKNOWN_PLACEHOLDER, m - 1, d));
  if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return { date: `${YEAR_UNKNOWN_PLACEHOLDER}-${month}-${day}`, yearUnknown: true };
}

/**
 * Parse birthday from various vCard formats to ISO date.
 *
 * EIN GEBURTSTAG OHNE JAHR (#2095) kommt in zwei Formen: Apple schreibt ein
 * Platzhalterjahr (1604) und markiert es im Parameter,
 * `BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15`; vCard 4 (RFC 6350) schreibt
 * `--0315` oder `--03-15`. Beide liefern Tag und Monat mit dem Platzhalterjahr
 * 2000 und `yearUnknown: true`. Ein Jahr, das nicht dem Parameter entspricht,
 * ist echt (so liest es auch sabre/vobject) - ausser 1604, siehe unten.
 *
 * MIT UHRZEIT: vCard 3.0 erlaubt `VALUE=date-time` (RFC 2426 3.1.5,
 * `1953-10-15T23:10:00Z`), vCard 4 `date-and-or-time` (RFC 6350 6.2.5,
 * `19531015T231000Z`). Es zaehlt das Datum, wie es dasteht.
 * Spiegel: public/utils/vcard.ts#parseBirthdayValue.
 * @param {string} value - Birthday value from vCard
 * @param {Array<string>} [params] - Property parameters
 * @returns {{ date: string, yearUnknown: boolean }|null} ISO date (YYYY-MM-DD) or null
 */
function parseBirthday(value, params = []) {
  if (!value) return null;

  // Uhrzeit abschneiden, vor der Bereinigung: die haengte ihre Ziffern sonst
  // an das Datum ("1990-07-1800000000" -> kein Muster -> null). Keine
  // Umrechnung der Zone - ein Geburtstag ist ein Kalendertag, und
  // `1990-07-18T00:00:00+02:00` in UTC waere der 17.
  const trimmed = String(value).trim();
  const dateTime = /^(\d{4}-?\d{2}-?\d{2}|--\d{2}-?\d{2})T\d/.exec(trimmed);
  const datePart = dateTime ? dateTime[1] : trimmed;

  // vCard 4 ohne Jahr: --MMDD oder --MM-DD (vor der Bereinigung, die die
  // fuehrenden Striche sonst stehen liesse und kein Muster traefe).
  const yearless = /^--(\d{2})-?(\d{2})$/.exec(datePart);
  if (yearless) return yearlessBirthday(yearless[1], yearless[2]);

  // Remove any non-numeric characters except hyphens
  const cleaned = datePart.replace(/[^\d-]/g, '');

  let date = null;
  // Try ISO format (YYYY-MM-DD)
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    date = cleaned;
  } else if (/^\d{8}$/.test(cleaned)) {
    // Try compact format (YYYYMMDD)
    date = `${cleaned.slice(0, 4)}-${cleaned.slice(4, 6)}-${cleaned.slice(6, 8)}`;
  } else if (/^\d{4}$/.test(cleaned)) {
    // Try year only
    date = `${cleaned}-01-01`;
  }
  if (!date) return null;

  const omitYear = params
    .map((p) => /^X-APPLE-OMIT-YEAR=(\d{4})$/i.exec(String(p).trim()))
    .find(Boolean);
  // 1604 allein zaehlt ebenso: ein Zwischenserver, der Parameter verliert,
  // laesst Apples Platzhalter ohne Marke zurueck, und 1604 ist nie das echte
  // Geburtsjahr eines Kontakts (dieselbe Regel wie Migration 254).
  if ((omitYear && omitYear[1] === date.slice(0, 4)) || date.startsWith('1604-')) {
    return yearlessBirthday(date.slice(5, 7), date.slice(8, 10));
  }
  return { date, yearUnknown: false };
}

/**
 * Leitet die Legacy-Skalarfelder (phone/email/address) aus den Multi-Value-
 * Listen einer vCard ab. Die Kontaktliste und der Bearbeiten-Dialog lesen diese
 * Basisspalten direkt (Issue #531); ohne sie bleiben synchronisierte Kontakte
 * ohne sichtbare Telefonnummer/E-Mail/Adresse.
 * @param {Object} vcard - Geparste vCard
 * @returns {{ phone: string|null, email: string|null, address: string|null }}
 */
function deriveScalarContactFields(vcard) {
  const phone = vcard.phones?.[0]?.value || null;
  const email = vcard.emails?.[0]?.value || null;

  const a = vcard.addresses?.[0] || null;
  let address = null;
  if (a) {
    const cityLine = [a.postalCode, a.city].filter(Boolean).join(' ');
    address = [a.street, cityLine, a.state, a.country].filter(Boolean).join(', ') || null;
  }

  return { phone, email, address };
}

/**
 * Bildet den vCard-CATEGORIES-Wert auf einen *stabilen* Kontakt-Kategorie-Key ab.
 * Ein freier oder fehlender Wert (z. B. `Sonstiges`, `Friends`) fällt konsistent
 * auf `misc` zurück, statt eine nicht existierende Kategorie zu speichern, die die
 * UI dann als „Sonstiges" gruppiert, aber im Select auf den ersten Eintrag setzt
 * (Issue #531). Nur der erste Wert einer Komma-Liste wird betrachtet.
 * @param {string|null} rawCategories - vCard-CATEGORIES-Wert
 * @param {Array<{key: string, name: string|null}>} categories - bekannte Kategorien
 * @returns {string} Kategorie-Key
 */
function resolveContactCategory(rawCategories, categories) {
  const list = categories || [];
  // Normalerweise 'misc'; falls der Haushalt diese Kategorie gelöscht hat, auf den
  // ersten vorhandenen Key ausweichen, damit nie ein verwaister Key gespeichert wird.
  const fallback = list.some((c) => c.key === 'misc') ? 'misc' : (list[0]?.key ?? 'misc');
  if (!rawCategories) return fallback;

  const first = String(rawCategories).split(',')[0]?.trim();
  if (!first) return fallback;

  const lower = first.toLowerCase();
  const match = list.find((c) =>
    c.key.toLowerCase() === lower ||
    (c.name && c.name.toLowerCase() === lower)
  );

  return match ? match.key : fallback;
}

// --------------------------------------------------------
// Account Management
// --------------------------------------------------------

/**
 * Test CardDAV connection
 * @param {string} cardavUrl - CardDAV server URL
 * @param {string} username - Username
 * @param {string} password - Password
 * @returns {Promise<Object>} { ok: true, addressbooks: [...] }
 */
async function testConnection(cardavUrl, username, password) {
  // Use mock if set (for testing)
  if (_testConnectionMock) {
    return _testConnectionMock(cardavUrl, username, password);
  }

  try {
    const client = await createCardDAVClient({ carddav_url: cardavUrl, username, password });

    const addressbooks = await client.fetchAddressBooks();
    if (!addressbooks.length) {
      throw new Error('Connected, but no addressbooks found.');
    }

    return { ok: true, addressbooks };
  } catch (err) {
    log.error('Connection test failed:', err.message);
    // `cause` keeps status and network code for the route's answer (Phase 0 H).
    const failed = new Error(`CardDAV connection failed: ${err.message}`, { cause: err });
    failed.code = 'carddav_connection_failed';
    throw failed;
  }
}

/**
 * Add new CardDAV account
 * @param {string} name - Account display name
 * @param {string} cardavUrl - CardDAV server URL
 * @param {string} username - Username
 * @param {string} password - Password
 * @returns {Promise<Object>} { accountId, addressbooks }
 */
async function addAccount(name, cardavUrl, username, password, { assertStillAllowed = () => {} } = {}) {
  try {
    // Validate inputs
    if (!name || !cardavUrl || !username || !password) {
      throw new Error('All fields required: name, cardavUrl, username, password');
    }

    // Test connection first
    const { addressbooks } = await testConnection(cardavUrl, username, password);
    // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947); ab hier
    // kein await mehr bis zum Anlegen.
    assertStillAllowed();

    // Check for duplicate
    const existing = db.get().prepare(
      'SELECT id FROM carddav_accounts WHERE carddav_url = ? AND username = ?'
    ).get(cardavUrl, username);

    if (existing) {
      throw new Error('Account with this URL and username already exists.');
    }

    // Warn if DB_ENCRYPTION_KEY not set
    if (!process.env.DB_ENCRYPTION_KEY) {
      log.warn('WARNING: DB_ENCRYPTION_KEY is not set - CardDAV credentials will be stored unencrypted.');
    }

    // Insert account
    const result = db.get().prepare(`
      INSERT INTO carddav_accounts (name, carddav_url, username, password)
      VALUES (?, ?, ?, ?)
    `).run(name, cardavUrl, username, password);

    const accountId = result.lastInsertRowid;

    // Insert addressbook selections (all enabled by default)
    const addressbookData = [];
    for (const abook of addressbooks) {
      const abookName = calendarDisplayName(abook.displayName, 'Unnamed Addressbook');

      db.get().prepare(`
        INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
        VALUES (?, ?, ?, 1)
      `).run(accountId, abook.url, abookName);

      addressbookData.push({ url: abook.url, name: abookName, enabled: true });
    }

    log.info(`Added CardDAV account "${name}" with ${addressbooks.length} addressbooks.`);

    const account = {
      id: accountId,
      name,
      cardavUrl,
      username,
      createdAt: new Date().toISOString(),
      lastSync: null
    };

    return { account, addressbooks: addressbookData };
  } catch (err) {
    log.error('Failed to add account:', err.message);
    throw err;
  }
}

/**
 * Get all CardDAV accounts
 * @returns {Array<Object>} Array of account objects (without passwords)
 */
function getAllAccounts() {
  try {
    const conn = db.get();
    const accounts = conn.prepare(`
      SELECT id, name, carddav_url, username, created_at, last_sync, last_error, last_error_at
      FROM carddav_accounts
      ORDER BY created_at DESC
    `).all();

    // Kein Passwort in der Antwort.
    return accounts.map(acc => ({
      id: acc.id,
      name: acc.name,
      cardavUrl: acc.carddav_url,
      username: acc.username,
      createdAt: acc.created_at,
      lastSync: acc.last_sync,
      lastError: acc.last_error ?? null,
      lastErrorAt: acc.last_error_at ?? null,
      writeErrors: writeErrorsOf(conn, acc.id),
    }));
  } catch (err) {
    log.error('Failed to get accounts:', err.message);
    throw err;
  }
}

/**
 * Contacts of this account whose edit did not reach the address book (#1760).
 * @param {ReturnType<typeof db.get>} conn
 * @param {number} accountId
 */
function writeErrorsOf(conn, accountId) {
  return conn.prepare(`
    SELECT id AS contactId, name, carddav_write_error AS reason FROM contacts
    WHERE carddav_account_id = ? AND carddav_write_error IS NOT NULL ORDER BY name COLLATE NOCASE, id
  `).all(accountId);
}

/**
 * Zugangsdaten eines Kontos ändern. Die Adressbuch-Auswahl bleibt erhalten -
 * genau dafür existiert dieser Pfad: ein rotiertes Passwort soll nicht bedeuten,
 * dass das Konto gelöscht und die Auswahl neu getroffen werden muss.
 *
 * Ein Wechsel von URL oder Benutzername kann mit einem anderen Konto kollidieren
 * (UNIQUE(carddav_url, username)); der Fall wird als 'conflict' gemeldet statt
 * als Ausnahme.
 *
 * DAS GESPEICHERTE PASSWORT GEHOERT ZU EINEM SERVER UND EINEM BENUTZER. Wer den
 * Server (Schema, Host, Port) oder den Benutzernamen wechselt, muss es neu
 * eingeben; sonst 'password-required', und nichts wird geschrieben. Ohne diese
 * Regel reichte ein PUT mit fremder Adresse und leerem Passwort, und der
 * naechste Test oder Sync schickte die Zugangsdaten des Haushalts per Basic
 * Auth dorthin. Ein anderer Pfad auf demselben Server bleibt ohne Passwort
 * moeglich: die Zugangsdaten gehen an denselben Empfaenger wie vorher.
 *
 * @param {number} accountId
 * @param {{name:string, cardavUrl:string, username:string, password:string|null}} fields
 *        password === null lässt das gespeicherte Passwort unberührt.
 * @returns {Object|'not-found'|'conflict'|'password-required'} Konto ohne Passwort
 */
function updateAccount(accountId, { name, cardavUrl, username, password }) {
  const database = db.get();
  const account = database.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(accountId);
  if (!account) return 'not-found';

  const clash = database.prepare(`
    SELECT id FROM carddav_accounts
    WHERE carddav_url = ? AND username = ? AND id != ?
  `).get(cardavUrl, username, accountId);
  if (clash) return 'conflict';

  if (password === null
      && (!sameCredentialOrigin(cardavUrl, account.carddav_url) || username !== account.username)) {
    return 'password-required';
  }

  database.prepare(`
    UPDATE carddav_accounts
    SET name = ?, carddav_url = ?, username = ?, password = COALESCE(?, password)
    WHERE id = ?
  `).run(name, cardavUrl, username, password, accountId);

  // Another server or user is another address book: writing is switched on anew.
  if (!sameCredentialOrigin(cardavUrl, account.carddav_url) || username !== account.username) {
    database.prepare('UPDATE carddav_addressbook_selection SET write_back = 0 WHERE account_id = ?').run(accountId);
    dropPendingWrites(database, accountId);
  }

  // Geänderte Zugangsdaten machen einen alten Fehler gegenstandslos - er wird
  // beim nächsten Lauf neu gesetzt, wenn er weiterbesteht.
  if (password !== null || cardavUrl !== account.carddav_url || username !== account.username) {
    database.prepare('UPDATE carddav_accounts SET last_error = NULL, last_error_at = NULL WHERE id = ?').run(accountId);
  }

  log.info(`Updated CardDAV account ${accountId} ("${name}").`);

  const row = database.prepare(`
    SELECT id, name, carddav_url, username, created_at, last_sync, last_error, last_error_at
    FROM carddav_accounts WHERE id = ?
  `).get(accountId);
  return {
    id: row.id,
    name: row.name,
    cardavUrl: row.carddav_url,
    username: row.username,
    createdAt: row.created_at,
    lastSync: row.last_sync,
    lastError: row.last_error ?? null,
    lastErrorAt: row.last_error_at ?? null,
    writeErrors: writeErrorsOf(database, row.id),
  };
}

/**
 * Delete CardDAV account
 * @param {number} accountId - Account ID
 * @returns {Object} { success: true }
 */
function deleteAccount(accountId) {
  try {
    const conn = db.get();
    const account = conn.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(accountId);
    if (!account) {
      throw new Error(`Account ${accountId} not found.`);
    }

    // CASCADE will delete carddav_addressbook_selection entries
    // Contacts will have carddav_account_id SET NULL (see migration)
    // The contacts keep their UID; a later account must not send an old edit.
    dropPendingWrites(conn, accountId);
    conn.prepare('DELETE FROM carddav_accounts WHERE id = ?').run(accountId);

    log.info(`Deleted CardDAV account ${accountId} ("${account.name}").`);

    return { success: true };
  } catch (err) {
    log.error('Failed to delete account:', err.message);
    throw err;
  }
}

// --------------------------------------------------------
// Addressbook Discovery & Selection
// --------------------------------------------------------

/** Das Konto verschwand, waehrend seine Adressbuecher abgefragt wurden (#2947). */
class CardDAVAccountGoneError extends Error {
  /** @param {number} accountId */
  constructor(accountId) { super(`Account ${accountId} not found.`); this.name = 'CardDAVAccountGoneError'; }
}

/**
 * Die gespeicherten Adressbuecher eines Kontos, in der Form von discoverAddressbooks().
 * @param {ReturnType<typeof db.get>} database
 * @param {number} accountId
 */
function storedAddressbooks(database, accountId) {
  return database.prepare(`
    SELECT id, addressbook_url AS url, addressbook_name AS name, enabled, write_back
    FROM carddav_addressbook_selection WHERE account_id = ?
  `).all(accountId).map((/** @type {any} */ row) => ({ id: row.id, url: row.url, name: row.name, enabled: row.enabled === 1, writeBack: row.write_back === 1 }));
}

/**
 * Discover addressbooks for an account (refresh from server)
 * @param {number} accountId - Account ID
 * @returns {Promise<Array<Object>>} Array of addressbook objects
 */
async function discoverAddressbooks(accountId, { assertStillAllowed = () => {} } = {}) {
  try {
    const database = db.get();
    const account = database.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(accountId);
    if (!account) {
      throw new Error(`Account ${accountId} not found.`);
    }

    const { addressbooks } = await testConnection(account.carddav_url, account.username, account.password);

    // NACH DEM AWAIT NOCH EINMAL (#2947): waehrend der Abfrage kann das Konto
    // geloescht oder auf einen anderen Server umgestellt worden sein. Geloescht:
    // dieselbe Antwort wie vorher ("nicht gefunden") statt eines Fremdschluessel-
    // fehlers. Umgestellt: die Liste stammt vom alten Server und wird nicht
    // gespeichert; es bleibt, was fuer das Konto schon gespeichert ist.
    const result = withTx(database, () => {
      // Die Gates der Route (Admin, Modul) gelten am Schreiben (#2947).
      assertStillAllowed();
      const current = database.prepare('SELECT carddav_url, username, password FROM carddav_accounts WHERE id = ?').get(accountId);
      if (!current) throw new CardDAVAccountGoneError(accountId);
      if (current.carddav_url !== account.carddav_url || current.username !== account.username
          || current.password !== account.password) {
        log.info(`Account ${accountId} changed during discovery - the result of the old server is not stored.`);
        return null;
      }

      // UPSERT into carddav_addressbook_selection
      const stored = [];
      for (const abook of addressbooks) {
        const abookName = calendarDisplayName(abook.displayName, 'Unnamed Addressbook');

        // Check if exists
        const existing = database.prepare(`
          SELECT id, enabled, write_back FROM carddav_addressbook_selection
          WHERE account_id = ? AND addressbook_url = ?
        `).get(accountId, abook.url);

        if (existing) {
          // Update name only (preserve enabled state)
          database.prepare(`
            UPDATE carddav_addressbook_selection
            SET addressbook_name = ?
            WHERE id = ?
          `).run(abookName, existing.id);

          stored.push({
            id: existing.id,
            url: abook.url,
            name: abookName,
            enabled: existing.enabled === 1,
            writeBack: existing.write_back === 1
          });
        } else {
          // Insert new (enabled by default)
          const insertResult = database.prepare(`
            INSERT INTO carddav_addressbook_selection (account_id, addressbook_url, addressbook_name, enabled)
            VALUES (?, ?, ?, 1)
          `).run(accountId, abook.url, abookName);

          stored.push({
            id: insertResult.lastInsertRowid,
            url: abook.url,
            name: abookName,
            enabled: true,
            writeBack: false
          });
        }
      }
      return stored;
    });
    if (!result) return storedAddressbooks(database, accountId);

    log.info(`Discovered ${addressbooks.length} addressbooks for account ${accountId}.`);

    return result;
  } catch (err) {
    log.error('Failed to discover addressbooks:', err.message);
    throw err;
  }
}

/**
 * Toggle addressbook enabled state
 * @param {number} addressbookId - Addressbook selection ID
 * @param {boolean} enabled - Enable or disable
 * @returns {Object} { success: true }
 */
function toggleAddressbook(addressbookId, enabled) {
  try {
    const enabledValue = enabled ? 1 : 0;

    const conn = db.get();
    const result = conn.prepare(`
      UPDATE carddav_addressbook_selection
      SET enabled = ?
      WHERE id = ?
    `).run(enabledValue, addressbookId);

    if (result.changes === 0) {
      throw new Error(`Addressbook ${addressbookId} not found.`);
    }

    if (!enabled) dropPendingWritesOfBook(conn, addressbookId);

    log.info(`Addressbook ${addressbookId} ${enabled ? 'enabled' : 'disabled'}.`);

    return { success: true };
  } catch (err) {
    log.error('Failed to toggle addressbook:', err.message);
    throw err;
  }
}

/**
 * @param {ReturnType<typeof db.get>} conn
 * @param {number} selectionId
 */
function dropPendingWritesOfBook(conn, selectionId) {
  const book = /** @type {any} */ (conn.prepare('SELECT account_id, addressbook_url FROM carddav_addressbook_selection WHERE id = ?').get(selectionId));
  if (book) dropPendingWrites(conn, book.account_id, book.addressbook_url);
}

/**
 * Switches writing edits back on or off for one address book (#1760). Only edits
 * made from then on are written; switching off forgets what waited.
 * @param {ReturnType<typeof db.get>} conn
 * @param {number} selectionId
 * @param {boolean} enabled
 * @returns {boolean} false: no such address book
 */
function setWriteBack(conn, selectionId, enabled) {
  const { changes } = conn.prepare('UPDATE carddav_addressbook_selection SET write_back = ? WHERE id = ?')
    .run(enabled ? 1 : 0, selectionId);
  if (changes === 0) return false;
  if (!enabled) dropPendingWritesOfBook(conn, selectionId);
  log.info(`Writing back ${enabled ? 'enabled' : 'disabled'} for addressbook ${selectionId}.`);
  return true;
}

/**
 * Writes what waits for one account; the caller holds the account's lock.
 * @param {ReturnType<typeof db.get>} conn
 * @param {any} account
 * @param {any} client
 */
async function writeBack(conn, account, client) {
  await writePendingContacts({ conn, account, client, fetchObjects: fetchVCardsResilient, parse: parseVCard });
}

/**
 * The immediate attempt behind an edit. What fails waits for the next sync, so
 * nothing here may reach the request that started it.
 * @param {number} accountId
 * @param {{ createClient?: Function }} [options]
 * @returns {Promise<unknown>}
 */
function flushContactWriteBack(accountId, { createClient = createCardDAVClient } = {}) {
  return runSerializedDb(`carddav:${accountId}`, 'write-back', async (/** @type {ReturnType<typeof db.get>} */ conn) => {
    try {
      const account = conn.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(accountId);
      if (!account || !hasPendingWrites(conn, accountId)) return;
      await writeBack(conn, account, await createClient(account));
    } catch (err) {
      noteNotConnected(conn, accountId, err);
      log.warn(`Writing back for account ${accountId} waits for the next sync (${/** @type {any} */ (err)?.status ?? /** @type {any} */ (err)?.name}).`);
    }
  });
}

// --------------------------------------------------------
// Contact Sync
// --------------------------------------------------------

/**
 * Synchronisiert alle konfigurierten CardDAV-Accounts. Einstiegspunkt des
 * Auto-Sync-Schedulers; kehrt sofort zurück, wenn keine Accounts existieren.
 *
 * Ein fehlgeschlagener Account bricht die übrigen nicht ab.
 *
 * @returns {Promise<{ success: boolean, syncedAccounts: number, syncedContacts: number }>}
 */
/**
 * Der Sync als Job, der nach aussen schreibt: waehrend eines Restores beginnt
 * er nicht, und ein laufender wird abgewartet (Codex-Befund in #1431).
 */
function sync(options = {}) {
  return runExternalJob(() => runCarddavSync(options));
}

async function runCarddavSync(options = {}) {
  const accounts = getAllAccounts();

  if (accounts.length === 0) {
    log.debug('No CardDAV accounts configured.');
    return { success: true, syncedAccounts: 0, syncedContacts: 0 };
  }

  let syncedContacts = 0;
  let successfulAccounts = 0;

  for (const account of accounts) {
    try {
      const result = await syncAccount(account.id, options);
      // Ein Restore begann, waehrend der Lauf am Riegel des Kontos wartete.
      if (result === SKIPPED_FOR_RESTORE) continue;
      syncedContacts += result.synced;
      successfulAccounts++;
    } catch (err) {
      // syncAccount loggt bereits; hier nur weitermachen statt abbrechen.
      log.error(`Sync failed for account ${account.id}:`, err.message);
    }
  }

  log.info(`CardDAV sync complete: ${successfulAccounts}/${accounts.length} accounts, ${syncedContacts} contacts.`);

  return { success: true, syncedAccounts: successfulAccounts, syncedContacts };
}

/**
 * Entfernt lokal die Kontakte eines Adressbuchs, die der Server nicht mehr liefert.
 *
 * Kontakte sind keine Termine: die Smart-Merge-Logik adoptiert bestehende lokale
 * Kontakte (Treffer über E-Mail/Telefon) und hängt ihnen eine `carddav_uid` an.
 * Solche Kontakte (`carddav_origin = 'merged'`) tragen lokal gepflegte Daten, die
 * remote nie existiert haben, und werden deshalb nur **entkoppelt** statt gelöscht —
 * sie bleiben als rein lokale Kontakte bestehen. Dasselbe gilt für den Kontakt eines
 * Kontos (`family_user_id`), gleich welcher Herkunft. Nur rein aus CardDAV entstandene
 * Kontakte (`'remote'`) ohne Konto werden wirklich gelöscht.
 *
 * Bestandskontakte aus der Zeit vor Migration v89 tragen 'merged' und werden damit
 * bewusst konservativ behandelt: ihre Herkunft ist nicht mehr rekonstruierbar.
 *
 * Leer-Guard: Liefert ein Adressbuch keine einzige UID, obwohl lokal Kontakte daran
 * hängen, passiert nichts. Ein leeres Ergebnis ist weit häufiger ein stiller Server-
 * oder Auth-Fehler als ein tatsächlich geleertes Adressbuch.
 *
 * @param {object} database
 * @param {number} accountId
 * @param {string} addressbookUrl
 * @param {Set}    seenUids  UIDs, die der Server geliefert hat
 * @returns {{ deleted: number, decoupled: number }}
 */
export function pruneRemovedContacts(database, accountId, addressbookUrl, seenUids) {
  const local = database.prepare(`
    SELECT id, carddav_uid, carddav_origin, family_user_id FROM contacts
    WHERE carddav_account_id = ? AND carddav_addressbook_url = ? AND carddav_uid IS NOT NULL
  `).all(accountId, addressbookUrl);

  const stale = local.filter(c => !seenUids.has(c.carddav_uid));
  if (stale.length === 0) return { deleted: 0, decoupled: 0 };

  if (seenUids.size === 0) {
    log.warn(
      `Addressbook ${addressbookUrl}: server returned no contacts, but ${stale.length} exist ` +
      `locally. Skipping — assuming a fetch error rather than an emptied addressbook.`
    );
    return { deleted: 0, decoupled: 0 };
  }

  const del = database.prepare('DELETE FROM contacts WHERE id = ?');
  const decouple = database.prepare(`
    UPDATE contacts
    SET carddav_account_id = NULL, carddav_uid = NULL,
        carddav_addressbook_url = NULL, carddav_origin = NULL
    WHERE id = ?
  `);

  let deleted = 0;
  let decoupled = 0;

  for (const contact of stale) {
    // Alles außer einem nachweislich rein remote entstandenen Kontakt wird nur
    // entkoppelt — im Zweifel lieber eine Karteileiche als verlorene Nutzerdaten.
    // Der Kontakt eines Kontos (`family_user_id`) bleibt immer bestehen.
    if (contact.carddav_origin === 'remote' && !contact.family_user_id) {
      del.run(contact.id);
      deleted++;
    } else {
      decouple.run(contact.id);
      decoupled++;
    }
  }

  return { deleted, decoupled };
}

/**
 * Sync all enabled addressbooks for an account
 * @param {number} accountId - Account ID
 * @param {{ createClient?: Function }} [options] - createClient setzen nur Tests
 * @returns {Promise<Object>} { synced, errors }
 */
function syncAccount(accountId, { createClient = createCardDAVClient } = {}) {
  // Use mock if set (for testing)
  if (_syncAccountMock) {
    return _syncAccountMock(accountId);
  }

  // Ein Lauf je Konto, nie zwei gleichzeitig (#2943). Der Prune loescht, was
  // in der Liste DIESES Laufs fehlt: lief ein zweiter Lauf (Stundenlauf und
  // "Jetzt synchronisieren") dazwischen und importierte einen Kontakt, den der
  // Server inzwischen hat, raeumte der erste ihn mit seiner aelteren Liste
  // wieder ab, samt allem, was an der Zeile hing. Ein Aufruf waehrend eines
  // Laufs wartet auf genau einen Nachlauf; waehrend eines Restores beginnt
  // keiner (SKIPPED_FOR_RESTORE, server/utils/sync-lock.js).
  return runSerialized(`carddav:${accountId}`, 'sync', () => runSyncAccount(accountId, createClient));
}

/**
 * @param {number} accountId
 * @param {Function} createClient
 */
async function runSyncAccount(accountId, createClient) {
  try {
    const conn = db.get();
    const account = conn.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(accountId);
    if (!account) {
      throw new Error(`Account ${accountId} not found.`);
    }

    log.info(`Syncing CardDAV account ${accountId} ("${account.name}")...`);

    // Create tsdav client (`createClient` setzen nur Tests: ohne ihn spricht
    // tsdav HTTP mit dem Server)
    const client = await createClient(account);

    // First out, then in: the fetch below then reads what was just written.
    await writeBack(conn, account, client);

    // Get enabled addressbooks for this account
    const enabledAddressbooks = db.get().prepare(`
      SELECT id, addressbook_url, addressbook_name
      FROM carddav_addressbook_selection
      WHERE account_id = ? AND enabled = 1
    `).all(accountId);

    if (enabledAddressbooks.length === 0) {
      log.debug(`Account ${accountId}: no enabled addressbooks, skipping.`);
      return { synced: 0, errors: 0 };
    }

    let totalSynced = 0;
    let totalErrors = 0;
    const failures = [];

    // Fetch all addressbooks from server
    const serverAddressbooks = await client.fetchAddressBooks();

    // Kein einziges Adressbuch, obwohl welche ausgewählt sind: eine
    // unvollständige Antwort, kein leeres Konto (derselbe Leer-Guard wie beim
    // Prune der Kontakte). Als Fehler, damit er am Konto steht, statt jedes
    // ausgewählte Adressbuch abzuschalten.
    if (serverAddressbooks.length === 0) {
      throw new Error('The server listed no address books, although some are selected. Nothing was changed.');
    }

    for (const selAbook of enabledAddressbooks) {
      // Find matching addressbook from server
      const serverAbook = serverAddressbooks.find(sa => sa.url === selAbook.addressbook_url);

      if (!serverAbook) {
        log.warn(`Addressbook ${selAbook.addressbook_url} not found on server, disabling.`);
        db.get().prepare(`
          UPDATE carddav_addressbook_selection SET enabled = 0
          WHERE id = ?
        `).run(selAbook.id);
        const message = 'not found on server';
        recordAddressbookOutcome(selAbook.id, message);
        failures.push(`${selAbook.addressbook_name || selAbook.addressbook_url}: ${message}`);
        continue;
      }

      // Sync this addressbook
      const { synced, errors, errorMessage } = await syncAddressbook(accountId, selAbook.addressbook_url, client, serverAbook);
      totalSynced += synced;
      totalErrors += errors;
      // Fehler an der Zeile festhalten, die ihn verursacht hat - der Konto-Text
      // allein lässt sich in der Liste nicht zuordnen.
      recordAddressbookOutcome(selAbook.id, errorMessage ?? null);
      if (errorMessage) failures.push(errorMessage);
    }

    // Update last_sync for account
    db.get().prepare(`
      UPDATE carddav_accounts SET last_sync = ? WHERE id = ?
    `).run(new Date().toISOString(), accountId);

    // Teilfehler festhalten statt nur loggen: ein Adressbuch kann scheitern,
    // während die übrigen sauber durchlaufen - das UI meldete bisher trotzdem
    // uneingeschränkten Erfolg (#534).
    recordSyncOutcome(accountId, failures);

    log.info(`Account ${accountId} sync complete: ${totalSynced} contacts synced, ${totalErrors} errors.`);

    return { synced: totalSynced, errors: totalErrors };
  } catch (err) {
    log.error(`Sync failed for account ${accountId}:`, err.message);
    recordSyncOutcome(accountId, [err.message]);
    throw err;
  }
}

/** Maximale Länge der gespeicherten Fehlermeldung - schützt vor Server-Stacktraces. */
const MAX_SYNC_ERROR_LENGTH = 500;

/**
 * Schreibt das Ergebnis eines Sync-Laufs an das Konto: die gesammelten
 * Fehlermeldungen oder NULL, wenn der Lauf sauber war. NULL ist die Aussage
 * „zuletzt lief alles durch" und muss deshalb aktiv gesetzt werden.
 *
 * @param {number} accountId
 * @param {string[]} failures - leere Liste = sauberer Lauf
 */
/**
 * Schreibt das Ergebnis eines Adressbuch-Laufs an dessen Auswahlzeile.
 * @param {number} selectionId
 * @param {string|null} message - null = dieses Adressbuch lief sauber
 */
function recordAddressbookOutcome(selectionId, message) {
  try {
    db.get().prepare(`
      UPDATE carddav_addressbook_selection SET last_error = ? WHERE id = ?
    `).run(message ? String(message).slice(0, MAX_SYNC_ERROR_LENGTH) : null, selectionId);
  } catch (err) {
    log.error(`Failed to record addressbook outcome for ${selectionId}:`, err.message);
  }
}

function recordSyncOutcome(accountId, failures = []) {
  try {
    const message = failures.length
      ? failures.join(' · ').slice(0, MAX_SYNC_ERROR_LENGTH)
      : null;
    db.get().prepare(`
      UPDATE carddav_accounts SET last_error = ?, last_error_at = ? WHERE id = ?
    `).run(message, message ? new Date().toISOString() : null, accountId);
  } catch (err) {
    // Der Sync selbst darf daran nicht scheitern.
    log.error(`Failed to record sync outcome for account ${accountId}:`, err.message);
  }
}

/** Vergleicht zwei URLs auf Pfad-Ebene (Trailing-Slash-tolerant). */
function sameResource(a, b) {
  const norm = (u) => {
    try { return new URL(u).pathname.replace(/\/+$/, ''); }
    catch { return String(u || '').replace(/\/+$/, ''); }
  };
  return norm(a) === norm(b);
}

/**
 * Holt vCards aus einem Adressbuch und umgeht dabei einen leeren Multistatus,
 * den manche Server (z. B. mailbox.org, Issue #529) auf die gefilterte
 * Standard-Abfrage liefern: tsdav enumeriert vCards per `addressbook-query` mit
 * `<card:prop-filter name="FN"/>`. Für diese exakt gefilterte Query antworten
 * einige Server mit 0 Objekten, obwohl das Adressbuch gefüllt ist. Liefert die
 * Standard-Abfrage nichts, enumerieren wir die Objekt-URLs stattdessen filterfrei
 * per PROPFIND (depth:1) und holen die vCards per Multiget.
 *
 * @param {Object} client - tsdav DAVClient (Auth-Header bereits gebunden)
 * @param {Object} addressBook - Adressbuch-Objekt mit `.url`
 * @returns {Promise<Array>} vCard-Objekte ({ url, etag, data })
 */
async function fetchVCardsResilient(client, addressBook) {
  const primary = await client.fetchVCards({ addressBook });
  if (primary && primary.length > 0) return primary;

  let members;
  try {
    members = await client.propfind({
      url: addressBook.url,
      props: { 'd:getetag': {} },
      depth: '1',
    });
  } catch (err) {
    log.warn(`PROPFIND fallback failed for ${addressBook.url}: ${err.message}`);
    return primary || [];
  }

  const objectUrls = (members || [])
    .map((m) => m?.href)
    .filter(Boolean)
    .map((href) => new URL(href, addressBook.url).href)
    // Die Kollektion selbst (das Adressbuch) ist kein Kontakt.
    .filter((href) => !sameResource(href, addressBook.url));

  if (objectUrls.length === 0) return primary || [];

  log.info(
    `Addressbook ${addressBook.url}: FN-filtered query returned 0, ` +
    `PROPFIND fallback found ${objectUrls.length} object(s) (#529).`
  );
  return client.fetchVCards({ addressBook, objectUrls });
}

/**
 * Sync a specific addressbook
 * @param {number} accountId - Account ID
 * @param {string} addressbookUrl - Addressbook URL
 * @param {Object} client - tsdav client instance (optional, will create if not provided)
 * @param {Object} serverAddressbook - Server addressbook object (optional)
 * @returns {Promise<Object>} { synced, errors }
 */
async function syncAddressbook(accountId, addressbookUrl, client = null, serverAddressbook = null) {
  try {
    const conn = db.get();
    const account = conn.prepare('SELECT * FROM carddav_accounts WHERE id = ?').get(accountId);
    if (!account) {
      throw new Error(`Account ${accountId} not found.`);
    }

    // Create client if not provided
    if (!client) {
      client = await createCardDAVClient(account);
    }

    // Find addressbook if not provided
    if (!serverAddressbook) {
      const addressbooks = await client.fetchAddressBooks();
      serverAddressbook = addressbooks.find(ab => ab.url === addressbookUrl);

      if (!serverAddressbook) {
        throw new Error(`Addressbook ${addressbookUrl} not found on server.`);
      }
    }

    // Fetch vCards from addressbook (mit FN-Filter-Fallback für mailbox.org etc., #529)
    let vcardObjects;
    try {
      vcardObjects = await fetchVCardsResilient(client, serverAddressbook);
    } catch (err) {
      log.error(`Failed to fetch vCards from ${addressbookUrl}:`, err.message);
      // Die Meldung wird mit zurückgegeben, damit sie der Aufrufer am Konto
      // festhalten kann - im Log allein sieht sie niemand (#534).
      const label = calendarDisplayName(serverAddressbook?.displayName, addressbookUrl);
      return { synced: 0, errors: 1, errorMessage: `${label}: ${err.message}` };
    }

    // Die Auswahl wurde vor dem Abruf gelesen; waehrend er lief, kann jemand
    // das Adressbuch abgeschaltet oder das Konto geloescht haben (#2943). Ab
    // hier laeuft der Abgleich ohne weiteres Warten bis zum Prune, also gilt
    // die Auswahl, wie sie jetzt steht.
    const stillSelected = conn.prepare(`
      SELECT 1 FROM carddav_addressbook_selection
      WHERE account_id = ? AND addressbook_url = ? AND enabled = 1
    `).get(accountId, addressbookUrl);
    if (!stillSelected) {
      log.debug(`Addressbook ${addressbookUrl} was switched off during the fetch, skipping.`);
      return { synced: 0, errors: 0, deleted: 0, decoupled: 0 };
    }

    let synced = 0;
    let errors = 0;
    const seenUids = new Set();

    // Parse and merge each vCard
    for (const vcardObj of vcardObjects) {
      try {
        const vCardText = vcardObj.data || '';
        if (!vCardText.trim()) continue;

        // UID vor dem Merge sammeln: ein fehlgeschlagener Merge darf nicht dazu
        // führen, dass der Kontakt anschließend als remote gelöscht gilt.
        const uid = parseVCard(vCardText).uid;
        if (uid) seenUids.add(uid);

        await parseAndMergeContact(vCardText, accountId, addressbookUrl);
        synced++;
      } catch (err) {
        log.error(`Failed to parse/merge vCard:`, err.message);
        errors++;
      }
    }

    // Löschphase (nur wenn jede vCard verstanden wurde): bei Fehlern ist `seenUids`
    // unvollständig und ein Prune träfe Kontakte, die auf dem Server noch existieren.
    let deleted = 0;
    let decoupled = 0;
    if (errors > 0) {
      log.warn(
        `Addressbook ${addressbookUrl}: ${errors} vCard(s) could not be processed, ` +
        `skipping deletion to avoid removing contacts that still exist remotely.`
      );
    } else {
      ({ deleted, decoupled } = pruneRemovedContacts(db.get(), accountId, addressbookUrl, seenUids));
    }

    log.info(
      `Addressbook ${addressbookUrl}: ${synced} contacts synced, ${errors} errors` +
      `${deleted   > 0 ? `, ${deleted} deleted` : ''}` +
      `${decoupled > 0 ? `, ${decoupled} kept as local contacts` : ''}.`
    );

    return { synced, errors, deleted, decoupled };
  } catch (err) {
    log.error(`Failed to sync addressbook ${addressbookUrl}:`, err.message);
    throw err;
  }
}

/**
 * Parse vCard and merge with existing contact using Smart Merge Logic
 * @param {string} vCardText - Raw vCard data
 * @param {number} accountId - Account ID
 * @param {string} addressbookUrl - Addressbook URL
 * @returns {Promise<number>} Contact ID
 */
async function parseAndMergeContact(vCardText, accountId, addressbookUrl) {
  try {
    const vcard = parseVCard(vCardText);

    if (!vcard.uid) {
      throw new Error('vCard missing UID, skipping.');
    }

    if (!vcard.name) {
      throw new Error('vCard missing name (FN/N), skipping.');
    }

    // Smart Merge Logic (see design doc)

    // Step 1: Check for existing contact by cardav_uid
    let contact = db.get().prepare(`
      SELECT * FROM contacts
      WHERE carddav_account_id = ? AND carddav_addressbook_url = ? AND carddav_uid = ?
    `).get(accountId, addressbookUrl, vcard.uid);

    // An edit that has not been written yet is newer than this card.
    if (contact?.carddav_dirty) return contact.id;

    if (contact) {
      // Update existing contact (only fill NULL fields to preserve manual changes)
      updateContact(contact.id, vcard, false);
      updateContactMultiValues(contact.id, vcard);
      return contact.id;
    }

    // Step 2: Check for existing contact by email or phone match
    contact = findContactByEmailOrPhone(vcard.emails, vcard.phones);

    if (contact) {
      // Update existing contact and establish CardDAV link
      updateContact(contact.id, vcard, true);

      // Set CardDAV link. origin = 'merged': dieser Kontakt existierte lokal schon
      // und wurde nur adoptiert — er darf beim Remote-Löschen nicht mitgehen,
      // sondern wird nur entkoppelt (siehe pruneRemovedContacts).
      db.get().prepare(`
        UPDATE contacts
        SET carddav_account_id = ?, carddav_uid = ?, carddav_addressbook_url = ?,
            carddav_origin = 'merged', carddav_dirty = NULL, carddav_write_attempts = 0, carddav_write_error = NULL
        WHERE id = ?
      `).run(accountId, vcard.uid, addressbookUrl, contact.id);

      updateContactMultiValues(contact.id, vcard);
      return contact.id;
    }

    // Step 3: No match - insert new contact.
    // origin = 'remote': rein aus CardDAV entstanden, trägt keine lokal gepflegten
    // Daten und darf beim Remote-Löschen entfernt werden.
    const knownCategories = db.get().prepare('SELECT key, name FROM contact_categories').all();
    const scalar = deriveScalarContactFields(vcard);
    const result = db.get().prepare(`
      INSERT INTO contacts (
        name, first_name, last_name, middle_name, name_prefix, name_suffix,
        category, phone, email, address, organization, job_title, birthday, birthday_year_unknown, website,
        photo, nickname, notes,
        carddav_account_id, carddav_uid, carddav_addressbook_url, carddav_origin
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'remote')
    `).run(
      vcard.name,
      vcard.firstName,
      vcard.lastName,
      vcard.middleName,
      vcard.namePrefix,
      vcard.nameSuffix,
      resolveContactCategory(vcard.categories, knownCategories),
      scalar.phone,
      scalar.email,
      scalar.address,
      vcard.organization,
      vcard.jobTitle,
      vcard.birthday,
      vcard.birthday && vcard.birthdayYearUnknown ? 1 : 0,
      vcard.website,
      vcard.photo,
      vcard.nickname,
      vcard.notes,
      accountId,
      vcard.uid,
      addressbookUrl
    );

    const contactId = result.lastInsertRowid;

    // Insert multi-value fields
    insertContactMultiValues(contactId, vcard);

    return contactId;
  } catch (err) {
    log.error('Failed to parse and merge contact:', err.message);
    throw err;
  }
}

/**
 * Find existing contact by email or phone match
 * @param {Array<Object>} emails - Array of email objects
 * @param {Array<Object>} phones - Array of phone objects
 * @returns {Object|null} Contact object or null
 */
function findContactByEmailOrPhone(emails, phones) {
  // Nur Kontakte ohne CardDAV-Bindung kommen in Frage: ein Kontakt, der schon
  // zu einer anderen Karte gehoert, ist ein anderer Mensch, auch wenn er eine
  // Festnetznummer oder E-Mail mit der neuen Karte teilt. Ohne diese Grenze
  // adoptierte jede Karte die Zeile der vorigen, und alle fielen zu einem
  // Kontakt zusammen (#2513). Als ungebunden gilt auch ein Kontakt, dessen
  // Konto geloescht wurde (carddav_account_id per SET NULL weg, UID steht
  // noch): ein neu angelegtes Konto findet ihn so wieder. Leere Werte matchen nie.
  // Try email match first
  for (const email of emails) {
    const value = String(email.value ?? '').trim();
    if (!value) continue;
    const contact = db.get().prepare(`
      SELECT c.* FROM contacts c
      LEFT JOIN contact_emails ce ON c.id = ce.contact_id
      WHERE (c.carddav_uid IS NULL OR c.carddav_account_id IS NULL) AND (c.email = ? OR ce.value = ?)
      LIMIT 1
    `).get(value, value);

    if (contact) return contact;
  }

  // Try phone match. Erweitert (nicht ersetzt): zusätzlich zum exakten Rohwert-
  // Vergleich matcht die zu E.164 normalisierte eingehende Nummer gegen die
  // additive value_e164-Spalte - so verschmelzen Format-Varianten derselben Nummer
  // ('030 12345678' vs. '+49 30 12345678') statt Duplikate zu erzeugen. Ist die
  // eingehende Nummer nicht parsebar oder value_e164 NULL, bleibt der exakte
  // Rohwert-Vergleich als Fallback wirksam (kein Regress).
  const defaultCountry = defaultCountryFromConfig(db.get());
  for (const phone of phones) {
    const value = String(phone.value ?? '').trim();
    if (!value) continue;
    const e164 = toE164(value, defaultCountry);
    const contact = db.get().prepare(`
      SELECT c.* FROM contacts c
      LEFT JOIN contact_phones cp ON c.id = cp.contact_id
      WHERE (c.carddav_uid IS NULL OR c.carddav_account_id IS NULL)
        AND (c.phone = ? OR cp.value = ?
             OR (? IS NOT NULL AND cp.value_e164 IS NOT NULL AND cp.value_e164 = ?))
      LIMIT 1
    `).get(value, value, e164, e164);

    if (contact) return contact;
  }

  return null;
}

/**
 * Update existing contact with vCard data (only NULL fields)
 * @param {number} contactId - Contact ID
 * @param {Object} vcard - Parsed vCard object
 * @param {boolean} fillAll - If true, update all fields; if false, only update NULL fields
 */
function updateContact(contactId, vcard, fillAll = false) {
  const contact = db.get().prepare('SELECT * FROM contacts WHERE id = ?').get(contactId);
  if (!contact) return;

  const updates = [];
  const values = [];

  // Helper to conditionally update field
  const maybeUpdate = (field, dbColumn, vcardValue) => {
    if (vcardValue !== null && vcardValue !== undefined) {
      if (fillAll || contact[dbColumn] === null) {
        updates.push(`${dbColumn} = ?`);
        values.push(vcardValue);
      }
    }
  };

  // Legacy-Skalarfelder aus den Multi-Value-Listen ableiten (siehe #531), damit
  // Liste und Bearbeiten-Dialog sichtbare Werte haben. Bei bestehenden, vor diesem
  // Fix synchronisierten Kontakten füllt fillAll=false die noch NULL-en Spalten nach.
  const scalar = deriveScalarContactFields(vcard);

  // Kategorie nur auflösen, wenn die vCard überhaupt eine liefert (spart sonst die
  // DB-Abfrage). Eine echte Zuordnung wird immer übernommen; den misc-Fallback nur,
  // wenn lokal noch keine Kategorie gesetzt ist — sonst würde die Adoption (fillAll)
  // eine gültige manuelle Kategorie auf misc herabstufen (#531-Audit).
  let resolvedCategory = null;
  if (vcard.categories != null) {
    const knownCategories = db.get().prepare('SELECT key, name FROM contact_categories').all();
    const resolved = resolveContactCategory(vcard.categories, knownCategories);
    resolvedCategory = (resolved !== 'misc' || !contact.category) ? resolved : null;
  }

  maybeUpdate('name', 'name', vcard.name);

  // Strukturierte Namensteile nachziehen (#535). Vor diesem Fix synchronisierte
  // Kontakte haben sie noch nicht; fillAll=false füllt die NULL-Spalten nach.
  maybeUpdate('firstName', 'first_name', vcard.firstName);
  maybeUpdate('lastName', 'last_name', vcard.lastName);
  maybeUpdate('middleName', 'middle_name', vcard.middleName);
  maybeUpdate('namePrefix', 'name_prefix', vcard.namePrefix);
  maybeUpdate('nameSuffix', 'name_suffix', vcard.nameSuffix);

  // Einmalige Normalisierung des Anzeigenamens: ein rein aus CardDAV entstandener
  // Kontakt (origin 'remote') trägt keine lokal gepflegten Daten, deshalb darf sein
  // vor #535 aus FN übernommener Name auf das einheitliche Format gehoben werden.
  // `merged`-Kontakte (lokal adoptiert) bleiben unangetastet.
  const hadStructure = contact.first_name || contact.last_name;
  if (!hadStructure && contact.carddav_origin === 'remote' &&
      (vcard.firstName || vcard.lastName) && vcard.name && vcard.name !== contact.name &&
      !updates.includes('name = ?')) {
    updates.push('name = ?');
    values.push(vcard.name);
  }

  maybeUpdate('phone', 'phone', scalar.phone);
  // Die E-Mail eines verknuepften Kontakts fuehrt zu seinem Konto; der Sync
  // handelt fuer niemanden und laesst sie deshalb stehen (contact-identity.js).
  if (mayChangeContactEmails(contact, null)) maybeUpdate('email', 'email', scalar.email);
  maybeUpdate('address', 'address', scalar.address);
  maybeUpdate('organization', 'organization', vcard.organization);
  maybeUpdate('jobTitle', 'job_title', vcard.jobTitle);
  maybeUpdate('birthday', 'birthday', vcard.birthday);
  // Die Marke "Jahr unbekannt" folgt dem Datum, das hier geschrieben wird.
  // ZUSAETZLICH wird Apples 1604 korrigiert, auch wenn die Spalte nicht leer ist
  // (#2095): ein vor dem Fix gespeichertes `1604-MM-DD` ist kein lokal
  // gemeint war. Ebenso fuellt ein Jahr, das die Karte inzwischen traegt, einen
  // Geburtstag ohne Jahr: "unbekannt" ist eine Luecke wie NULL. Ein lokal
  // eingetragenes echtes Jahr bleibt stehen.
  if (vcard.birthday) {
    const writesBirthday = updates.includes('birthday = ?');
    const storedPlaceholder = (typeof contact.birthday === 'string' && contact.birthday.startsWith('1604-'))
      || (contact.birthday_year_unknown === 1 && !vcard.birthdayYearUnknown);
    if (!writesBirthday && storedPlaceholder) {
      updates.push('birthday = ?');
      values.push(vcard.birthday);
    }
    if (writesBirthday || storedPlaceholder) {
      updates.push('birthday_year_unknown = ?');
      values.push(vcard.birthdayYearUnknown ? 1 : 0);
    }
  }
  maybeUpdate('website', 'website', vcard.website);
  maybeUpdate('photo', 'photo', vcard.photo);
  maybeUpdate('nickname', 'nickname', vcard.nickname);
  maybeUpdate('notes', 'notes', vcard.notes);
  maybeUpdate('categories', 'category', resolvedCategory);

  const conn = db.get();
  if (fillAll) endFollowOnContradictingDate(conn, contactId, vcard);
  if (updates.length > 0) {
    values.push(contactId);
    conn.prepare(`
      UPDATE contacts SET ${updates.join(', ')} WHERE id = ?
    `).run(...values);
  }

  // Whatever date the contact holds now reaches its imported birthday (#2124).
  followContactBirthday(conn, contactId);
}

/**
 * Update contact multi-value fields (phones, emails, addresses)
 * Preserves primary entries, replaces non-primary entries
 * @param {number} contactId - Contact ID
 * @param {Object} vcard - Parsed vCard object
 */
function updateContactMultiValues(contactId, vcard) {
  const conn = db.get();
  // Zweitadressen eines verknuepften Kontakts verknuepfen per SSO auf sein
  // Konto; der Sync handelt fuer niemanden und fasst sie nicht an.
  const linked = conn.prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(contactId);
  const emailsLocked = !mayChangeContactEmails(linked, null);

  // Bestand vor #2513: der Parser speicherte leere TEL-/EMAIL-Werte, oft als
  // primaeren Eintrag, den die Ersetzung unten stehen liesse. Sie fallen hier
  // weg; danach wird neu geschrieben, damit ein Eintrag aus der Karte primaer wird.
  const blankPhones = conn.prepare("DELETE FROM contact_phones WHERE contact_id = ? AND TRIM(value) = ''").run(contactId).changes;
  const blankEmails = conn.prepare("DELETE FROM contact_emails WHERE contact_id = ? AND TRIM(value) = ''").run(contactId).changes;
  const removedBlanks = blankPhones + blankEmails > 0;

  const phones    = conn.prepare('SELECT label, value, is_primary FROM contact_phones WHERE contact_id = ? ORDER BY id').all(contactId);
  const emails    = conn.prepare('SELECT label, value, is_primary FROM contact_emails WHERE contact_id = ? ORDER BY id').all(contactId);
  const addresses = conn.prepare(`SELECT label, street, city, state, postal_code, country, is_primary
                                  FROM contact_addresses WHERE contact_id = ? ORDER BY id`).all(contactId);

  // Ein primärer Eintrag überlebt die Löschung unten. Steht sein Wert auch in
  // der vCard, legte der anschließende Insert ihn ein zweites Mal als
  // nicht-primäre Kopie an - bei jedem Sync aufs Neue. Deshalb fällt er hier
  // aus der Einfügeliste heraus.
  const keyOf        = (r) => `${r.label ?? ''}\x00${r.value ?? ''}`;
  const addressKeyOf = (r) => [
    r.label, r.street, r.city, r.state, r.postal_code ?? r.postalCode, r.country,
  ].map((v) => v ?? '').join('\x00');

  const primaryKeys = (rows, key) => new Set(rows.filter((r) => r.is_primary).map(key));
  const without     = (list, taken, key) => (list ?? []).filter((e) => !taken.has(key(e)));

  // Der vCard-Import und das Formular benennen Hauptnummer und Hauptadresse
  // anders als die Karte (`home` gegen `home,voice`). Steht der Wert dort unter
  // keiner gleichen Bezeichnung, ist EIN Eintrag mit ihm derselbe: der
  // wortgleiche, sonst der erste in anderer Schreibweise. Nur einer - eine Nummer
  // unter zwei Bezeichnungen behaelt die zweite. Was hier als derselbe gilt, wird
  // nicht gespeichert, deshalb enger als beim Finden des Kontakts: E.164 nur fuer
  // Ziffern und Trennzeichen, denn toE164 laesst eine Durchwahl und Buchstaben fallen.
  const defaultCountry = defaultCountryFromConfig(conn) ?? undefined;
  const samePhone = (/** @type {string} */ value) =>
    (/^[+\d\s\-/.()[\]]+$/.test(value) ? toE164(value, defaultCountry) : null) ?? value;
  const sameEmail = (/** @type {string} */ value) => value.toLowerCase();
  /** @typedef {{ label?: string | null, value: string, is_primary?: number }} LabelledValue */
  const withoutPrimary = (/** @type {LabelledValue[]} */ rows, /** @type {LabelledValue[]} */ list, /** @type {(value: string) => string} */ spelling) =>
    rows.filter((r) => r.is_primary).reduce((rest, primary) => {
      const other = rest.filter((e) => keyOf(e) !== keyOf(primary));
      if (other.length < rest.length) return other;
      const exact = rest.findIndex((e) => e.value === primary.value);
      const same = exact !== -1 ? exact : rest.findIndex((e) => spelling(e.value) === spelling(primary.value));
      return rest.filter((_, i) => i !== same);
    }, list ?? []);

  const incoming = {
    ...vcard,
    phones:    withoutPrimary(phones, vcard.phones, samePhone),
    emails:    emailsLocked
      ? emails.filter((r) => !r.is_primary)
      : withoutPrimary(emails, vcard.emails, sameEmail),
    addresses: without(vcard.addresses, primaryKeys(addresses, addressKeyOf), addressKeyOf),
  };

  // Steht der gewünschte Bestand schon so in der Datenbank, gar nicht erst
  // schreiben: der Regelfall im Betrieb ist der unveränderte Kontakt.
  const sameSet = (rows, list, key) => {
    const a = rows.filter((r) => !r.is_primary).map(key).sort();
    const b = (list ?? []).map(key).sort();
    return a.length === b.length && a.every((v, i) => v === b[i]);
  };
  if (!removedBlanks &&
      sameSet(phones,    incoming.phones,    keyOf) &&
      sameSet(emails,    incoming.emails,    keyOf) &&
      sameSet(addresses, incoming.addresses, addressKeyOf)) {
    return;
  }

  withTx(conn, () => {
    // Delete non-primary entries
    conn.prepare('DELETE FROM contact_phones WHERE contact_id = ? AND is_primary = 0').run(contactId);
    if (!emailsLocked) conn.prepare('DELETE FROM contact_emails WHERE contact_id = ? AND is_primary = 0').run(contactId);
    conn.prepare('DELETE FROM contact_addresses WHERE contact_id = ? AND is_primary = 0').run(contactId);

    // Insert new entries from vCard
    insertContactMultiValues(contactId, emailsLocked ? { ...incoming, emails: [] } : incoming);
  });
}

/**
 * Insert contact multi-value fields (phones, emails, addresses)
 * @param {number} contactId - Contact ID
 * @param {Object} vcard - Parsed vCard object
 */
function insertContactMultiValues(contactId, vcard) {
  // Check if primary entries exist
  const hasPrimaryPhone = db.get().prepare(
    'SELECT 1 FROM contact_phones WHERE contact_id = ? AND is_primary = 1'
  ).get(contactId);

  const hasPrimaryEmail = db.get().prepare(
    'SELECT 1 FROM contact_emails WHERE contact_id = ? AND is_primary = 1'
  ).get(contactId);

  const hasPrimaryAddress = db.get().prepare(
    'SELECT 1 FROM contact_addresses WHERE contact_id = ? AND is_primary = 1'
  ).get(contactId);

  // One prepared statement per table, run once per value: a multi-row VALUES list with
  // one placeholder per value broke at SQLite's host parameter limit on a large vCard
  // (Refs #2810).
  // value_e164 additiv (Phase 2): der rohe value bleibt die Wahrheit; value_e164 nur wo
  // parsebar, damit der Sync format-unabhaengig matcht.
  if (vcard.phones && vcard.phones.length > 0) {
    const defaultCountry = defaultCountryFromConfig(db.get());
    const insertPhone = db.get().prepare(`
      INSERT INTO contact_phones (contact_id, label, value, is_primary, value_e164)
      VALUES (?, ?, ?, ?, ?)
    `);
    vcard.phones.forEach((phone, i) => insertPhone.run(
      contactId,
      phone.label || null,
      phone.value,
      (!hasPrimaryPhone && i === 0) ? 1 : 0,
      toE164(phone.value, defaultCountry)
    ));
  }

  if (vcard.emails && vcard.emails.length > 0) {
    const insertEmail = db.get().prepare(`
      INSERT INTO contact_emails (contact_id, label, value, is_primary)
      VALUES (?, ?, ?, ?)
    `);
    vcard.emails.forEach((email, i) => insertEmail.run(
      contactId,
      email.label || null,
      email.value,
      (!hasPrimaryEmail && i === 0) ? 1 : 0
    ));
  }

  if (vcard.addresses && vcard.addresses.length > 0) {
    const insertAddress = db.get().prepare(`
      INSERT INTO contact_addresses (contact_id, label, street, city, state, postal_code, country, is_primary)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    vcard.addresses.forEach((addr, i) => insertAddress.run(
      contactId,
      addr.label || null,
      addr.street,
      addr.city,
      addr.state,
      addr.postalCode,
      addr.country,
      (!hasPrimaryAddress && i === 0) ? 1 : 0
    ));
  }
}

// --------------------------------------------------------
// Exports
// --------------------------------------------------------

export {
  // Account Management
  addAccount,
  getAllAccounts,
  updateAccount,
  deleteAccount,
  testConnection,

  // Addressbook Discovery
  discoverAddressbooks,
  CardDAVAccountGoneError,
  toggleAddressbook,
  setWriteBack,

  // Contact Sync
  flushContactWriteBack,
  sync,
  syncAccount,
  syncAddressbook,
  parseAndMergeContact,

  // Helpers (exported for testing)
  parseVCard,
  unescapeVCardValue,
  splitVCardValue,
  deriveScalarContactFields,
  resolveContactCategory,
  fetchVCardsResilient,
  _mockTestConnection,
  _mockSyncAccount,
};

// --------------------------------------------------------
// Test Mocking Support
// --------------------------------------------------------

let _testConnectionMock = null;
let _syncAccountMock = null;

/**
 * ONLY FOR TESTING: Mock testConnection for unit tests
 * @param {Function|null} mockFn - Mock function or null to reset
 */
function _mockTestConnection(mockFn) {
  _testConnectionMock = mockFn;
}

/**
 * ONLY FOR TESTING: Mock syncAccount for unit tests
 * @param {Function|null} mockFn - Mock function or null to reset
 */
function _mockSyncAccount(mockFn) {
  _syncAccountMock = mockFn;
}
