/**
 * Modul: vCard-Parser (public/utils/vcard.ts)
 * Zweck: Reine, DOM-freie Extraktion von Kontaktdaten aus vCard-3.0/4.0-Text.
 *        Unterstuetzt Dateien mit mehreren Kontakten (Multi-Card) und das
 *        Geburtsdatum (BDAY -> contacts.birthday, ISO YYYY-MM-DD).
 * Abhaengigkeiten: public/shared/contact-name.ts, public/shared/contact-limits.ts
 *        (rein, DOM-frei).
 */

import { composeDisplayName, normalizeNameParts } from '../shared/contact-name.ts';
import {
  CONTACT_EMAIL_MAX_LENGTH, CONTACT_EMAIL_PATTERN, CONTACT_FIELD_MAX_LENGTH, CONTACT_LABEL_MAX_LENGTH,
  CONTACT_LIST_MAX_ENTRIES, CONTACT_PHONE_MAX_LENGTH,
} from '../shared/contact-limits.ts';

type VCardOptions = {
  resolveCategory?: (rawCategories: string) => string | null;
  fallbackCategory?: string;
};

/** Ein Eintrag von `phones[]`/`emails[]`, wie ihn POST /contacts/import annimmt. */
type VCardValue = { label: string; value: string; isPrimary: boolean };

type ParsedVCard = {
  name: string | null;
  firstName: string | null;
  lastName: string | null;
  middleName: string | null;
  namePrefix: string | null;
  nameSuffix: string | null;
  phone: string | null;
  email: string | null;
  phones: VCardValue[];
  emails: VCardValue[];
  address: string | null;
  notes: string | null;
  birthday: string | null;
  birthdayYearUnknown: boolean;
  category: string;
};

type BirthdayValue = { date: string; yearUnknown: boolean };

/**
 * Entpackt vCard-Escapes (`\,` `\;` `\\` `\n`/`\N`) in EINEM Durchlauf.
 * Der Single-Pass ist reihenfolge-sicher: sequenzielle `.replace()`-Ketten
 * lösen `\\` erst am Ende auf und können dabei zuvor freigelegte Backslashes
 * falsch weiterverarbeiten. Verhaltensgleich zu
 * server/services/cardav-sync.js#unescapeVCardValue.
 */
function unescapeVCard(s: string | null | undefined): string {
  return String(s || '').replace(/\\([\\,;nN])/g, (_, ch) =>
    (ch === 'n' || ch === 'N') ? '\n' : ch
  );
}

/**
 * Zerlegt einen strukturierten vCard-Wert an *unescapten* Trennzeichen.
 * Verhaltensgleich zu server/services/cardav-sync.js#splitVCardValue.
 * @param value
 * @param separator - Einzelzeichen (';' oder ',')
 * @returns
 */
function splitUnescaped(value: string, separator: string): string[] {
  const parts: string[] = [];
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
 * Erkennt Quoted-Printable-Transfer-Encoding (vCard 2.1) im Parameter-Teil
 * einer Property-Zeile, z. B. `N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE`.
 * Verhaltensgleich zu server/services/cardav-sync.js#isQuotedPrintableParams.
 */
function isQuotedPrintable(params: string | null | undefined): boolean {
  return /(?:^|;)ENCODING=(?:QUOTED-PRINTABLE|QP)(?:;|$)/i.test(params || '');
}

/**
 * Liest den CHARSET-Parameter einer Property-Zeile (Default 'utf-8').
 * Verhaltensgleich zu server/services/cardav-sync.js#charsetOfParams.
 */
function charsetOf(params: string | null | undefined): string {
  const m = /(?:^|;)CHARSET=([^;]+)/i.exec(params || '');
  return (m ? m[1].trim() : '') || 'utf-8';
}

/**
 * Dekodiert einen Quoted-Printable-Wert (RFC 2045, vCard 2.1) in Text.
 * Sammelt `=XX`-Oktette (und literale Bytes) und dekodiert die Byte-Folge als
 * `charset` - nur so werden Mehrbyte-Zeichen wie das tuerkische "ı" (UTF-8
 * C4 B1) oder "ş" (C5 9F) korrekt, statt buchstaeblich als "=C4=B1" zu landen.
 * Soft-Line-Breaks (`=` am Zeilenende) werden zuvor entfernt. Unbekanntes
 * Charset faellt auf UTF-8 zurueck. Verhaltensgleich zu
 * server/services/cardav-sync.js#decodeQuotedPrintable.
 */
function decodeQuotedPrintable(value: string | null | undefined, charset: string): string {
  const joined = String(value == null ? '' : value).replace(/=\r?\n/g, '');
  const bytes: number[] = [];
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
 * Entfaltet einen vCard-Text: zuerst Quoted-Printable-Soft-Line-Breaks (vCard
 * 2.1) zusammenziehen - nur bei QP-Property-Zeilen, damit Base64-Folding und
 * normale Werte unberuehrt bleiben -, danach regulaeres Folding (RFC 6350 3.2,
 * Folgezeile beginnt mit Space/Tab).
 */
function unfoldVCard(text: string | null | undefined): string {
  const lines = String(text || '').split(/\r?\n/);
  const merged: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const colon = line.indexOf(':');
    const head = colon === -1 ? line : line.slice(0, colon);
    if (isQuotedPrintable(head)) {
      while (/=[ \t]*$/.test(line) && i + 1 < lines.length) {
        line = line.replace(/=[ \t]*$/, '') + lines[i + 1];
        i++;
      }
    }
    merged.push(line);
  }
  return merged.join('\n').replace(/\r?\n[ \t]/g, '');
}

/**
 * Platzhalterjahr eines Geburtstags ohne Jahr (#2095): ein Schaltjahr, damit
 * der 29.02. gueltig bleibt. Spiegel von server/services/birthdays.js.
 */
export const YEAR_UNKNOWN_PLACEHOLDER = 2000;

/** Tag und Monat ohne Jahr, im Schaltjahr gueltig - sonst null. */
function yearlessBirthday(month: string, day: string): BirthdayValue | null {
  const m = Number(month);
  const d = Number(day);
  const probe = new Date(Date.UTC(YEAR_UNKNOWN_PLACEHOLDER, m - 1, d));
  if (probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return { date: `${YEAR_UNKNOWN_PLACEHOLDER}-${month}-${day}`, yearUnknown: true };
}

/**
 * Normalisiert einen vCard-BDAY-Wert auf ISO YYYY-MM-DD.
 * Spiegelt server/services/cardav-sync.js#parseBirthday (Layer-Boundary
 * verbietet den direkten Import von Server-Code im Frontend). Verhalten muss
 * mit dem CardDAV-Sync identisch bleiben, damit contacts.birthday einheitlich
 * ist und der #518-Geburtstags-Import beide Quellen gleich behandelt.
 *
 * Ohne Jahr (#2095): Apples `BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15`, ein
 * blankes 1604 und vCard-4 `--0315` / `--03-15` liefern Tag und Monat mit dem
 * Platzhalterjahr und `yearUnknown: true`.
 *
 * Mit Uhrzeit: vCard 3.0 erlaubt `VALUE=date-time` (RFC 2426 3.1.5,
 * `1953-10-15T23:10:00Z`), vCard 4 `date-and-or-time` (RFC 6350 6.2.5,
 * `19531015T231000Z`). Es zaehlt das Datum, wie es dasteht.
 * @param value - Roher BDAY-Wert (z. B. "1990-01-01", "19900101", "1990", "--0315")
 * @param [params] - Parameter der Zeile ohne fuehrendes ';' (z. B. "X-APPLE-OMIT-YEAR=1604")
 * @returns ISO-Datum oder null, wenn nicht verwertbar
 */
export function parseBirthdayValue(value: string | null | undefined, params = ''): BirthdayValue | null {
  if (!value) return null;

  // Uhrzeit abschneiden, vor der Bereinigung: die haengte ihre Ziffern sonst
  // an das Datum ("1990-07-1800000000" -> kein Muster -> null). Keine
  // Umrechnung der Zone - ein Geburtstag ist ein Kalendertag, und
  // `1990-07-18T00:00:00+02:00` in UTC waere der 17.
  const trimmed = String(value).trim();
  const dateTime = /^(\d{4}-?\d{2}-?\d{2}|--\d{2}-?\d{2})T\d/.exec(trimmed);
  const datePart = dateTime ? dateTime[1] : trimmed;

  // vCard 4 ohne Jahr, vor der Bereinigung (sie liesse die Striche stehen).
  const yearless = /^--(\d{2})-?(\d{2})$/.exec(datePart);
  if (yearless) return yearlessBirthday(yearless[1], yearless[2]);

  // Alle Zeichen ausser Ziffern und Bindestrich entfernen (TZ-Suffixe etc.)
  const cleaned = datePart.replace(/[^\d-]/g, '');

  let date: string | null = null;
  // ISO (YYYY-MM-DD)
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) date = cleaned;
  // Kompakt (YYYYMMDD)
  else if (/^\d{8}$/.test(cleaned)) date = `${cleaned.slice(0, 4)}-${cleaned.slice(4, 6)}-${cleaned.slice(6, 8)}`;
  // Nur Jahr
  else if (/^\d{4}$/.test(cleaned)) date = `${cleaned}-01-01`;
  if (!date) return null;

  const omitYear = /(?:^|;)X-APPLE-OMIT-YEAR=(\d{4})(?:;|$)/i.exec(params || '');
  if ((omitYear && omitYear[1] === date.slice(0, 4)) || date.startsWith('1604-')) {
    return yearlessBirthday(date.slice(5, 7), date.slice(8, 10));
  }
  return { date, yearUnknown: false };
}

/**
 * Zerlegt einen vCard-Text in einzelne BEGIN:VCARD..END:VCARD-Bloecke.
 * Ohne Markup wird der Gesamttext als eine Karte behandelt.
 * @param text
 * @returns
 */
export function splitVCards(text: string | null | undefined): string[] {
  const src = String(text || '');
  const matches = src.match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi);
  if (matches && matches.length) return matches;
  return src.trim() ? [src] : [];
}

type VCardField = { params: string; value: string };

/**
 * Die Gruppe vor einem Property-Namen (RFC 6350 3.3: `group "." name`), als
 * RegExp-Quelltext. Apple und Google haengen so eine Bezeichnung an einen Wert:
 * `item1.EMAIL:...` und `item1.X-ABLabel:...`. Verhaltensgleich zu
 * server/services/cardav-sync.js#parseVCard.
 */
const PROPERTY_GROUP = '(?:[a-z0-9-]+\\.)?';

/** TYPE-Werte, die nichts ueber die Nummer oder Adresse sagen. */
const EMPTY_TYPES = new Set(['', 'internet', 'voice', 'pref']);

/** TYPE-Werte, die vCard 2.1 ohne `TYPE=` schreibt (`TEL;CELL:`); andere blanke Parameter sind keine. */
const BARE_TYPE = /^(?:cell|mobile|home|work|fax|other)$/i;

/** Die Bezeichnung eines Werts aus seinen TYPE-Parametern, sonst `other`. */
function labelOf(params: string): string {
  const types = params.split(';')
    .map((param) => (BARE_TYPE.test(param) ? param : /^TYPE=(.*)$/i.exec(param)?.[1] ?? ''))
    .flatMap((list) => list.replace(/"/g, '').toLowerCase().split(','))
    .map((type) => type.trim());
  return (types.find((type) => !EMPTY_TYPES.has(type)) ?? 'other').slice(0, CONTACT_LABEL_MAX_LENGTH);
}

/**
 * Die Werte, die `phones[]`/`emails[]` tragen duerfen: jeder einmal (`keyOf`),
 * nur gueltige und nicht mehr als erlaubt. Der Server wiese sonst den GANZEN
 * Kontakt ab, auch wenn nur die dritte Adresse kein `@` hat.
 */
function acceptedValues(
  values: { label: string; value: string }[],
  keyOf: (value: string) => string,
  accepts: (value: string) => boolean,
): VCardValue[] {
  const unique = new Map<string, { label: string; value: string }>();
  for (const entry of values) {
    const key = keyOf(entry.value);
    if (accepts(entry.value) && !unique.has(key)) unique.set(key, entry);
  }
  return [...unique.values()].slice(0, CONTACT_LIST_MAX_ENTRIES)
    .map((entry, i) => ({ ...entry, isPrimary: i === 0 }));
}

/**
 * Parst eine einzelne vCard.
 * @param text - Eine vCard (ein BEGIN..END-Block).
 * @param [opts]
 * @returns
 */
export function parseVCard(text: string, opts: VCardOptions = {}): ParsedVCard {
  const { resolveCategory, fallbackCategory = 'misc' } = opts;

  // Quoted-Printable-Soft-Line-Breaks (vCard 2.1) + Folding (RFC 6350) entfalten.
  const unfolded = unfoldVCard(text);

  // Liefert { params, value } jeder Zeile einer Property; params ohne
  // fuehrendes ';'.
  const getFields = (prop: string): VCardField[] => {
    const re = new RegExp(`^${PROPERTY_GROUP}${prop}(;[^:\\n]*)?:(.*)$`, 'gim');
    return [...unfolded.matchAll(re)].map((m) => ({ params: m[1] ? m[1].slice(1) : '', value: m[2].trim() }));
  };
  const getField = (prop: string): VCardField | null => getFields(prop)[0] ?? null;

  // Rohwert mit aufgeloestem Transfer-Encoding (Quoted-Printable), aber ohne
  // vCard-Escapes. QP wird nur bei deklariertem ENCODING angewandt, damit
  // literale `=` in normalen Werten (URLs, Notizen) unangetastet bleiben.
  const rawOf = (f: VCardField): string => (isQuotedPrintable(f.params)
    ? decodeQuotedPrintable(f.value, charsetOf(f.params))
    : f.value);
  const getRaw = (prop: string): string | null => {
    const f = getField(prop);
    return f ? rawOf(f) : null;
  };

  const get = (prop: string): string | null => {
    const raw = getRaw(prop);
    return raw === null ? null : unescapeVCard(raw);
  };

  // Strukturierte N-Komponenten erhalten (#535). An *unescapten* Semikola
  // trennen, damit ein maskiertes `\;` innerhalb einer Komponente bleibt -
  // spiegelt server/services/cardav-sync.js#splitVCardValue.
  const nRaw = getRaw('N');
  const nParts = nRaw ? splitUnescaped(nRaw, ';').map(unescapeVCard) : [];
  const nameParts = normalizeNameParts({
    lastName:   nParts[0],
    firstName:  nParts[1],
    middleName: nParts[2],
    namePrefix: nParts[3],
    nameSuffix: nParts[4],
  });

  // Alle nicht leeren Werte einer Property mit ihrer Bezeichnung.
  const valuesOf = (prop: string) => getFields(prop)
    .map((f) => ({ label: labelOf(f.params), value: unescapeVCard(rawOf(f)).trim() }))
    .filter((entry) => entry.value);
  const tels = valuesOf('TEL');
  const mails = valuesOf('EMAIL');
  // Nur Trennzeichen fallen weg: 1-800-FLOWERS und 1-800-TAXI sind zwei Nummern.
  const phones = acceptedValues(tels, (v) => v.replace(/[\s\-/.()[\]]/g, '').toLowerCase() || v,
    (v) => v.length <= CONTACT_PHONE_MAX_LENGTH);
  const listed = acceptedValues(mails, (v) => v.toLowerCase(),
    (v) => v.length <= CONTACT_EMAIL_MAX_LENGTH && CONTACT_EMAIL_PATTERN.test(v));
  // Das Einzelfeld ist enger als die Liste: es nimmt den ersten Eintrag, den es
  // fasst, und der ist auch der Haupteintrag (das Formular schickt ihn als
  // Einzelwert zurueck). Ohne einen gilt der erste rohe Wert, der hineinpasst.
  const fits = (entry: { value: string }) => entry.value.length <= CONTACT_FIELD_MAX_LENGTH;
  const main = listed.find(fits);
  const emails = listed.map((entry) => ({ ...entry, isPrimary: entry === (main ?? listed[0]) }));
  const phone = phones[0]?.value ?? null;
  const email = main?.value ?? mails.find(fits)?.value ?? null;

  // Anzeigename einheitlich aus N; FN nur als Fallback (#535). Eine Karte ohne
  // beides (Google schreibt so Firmen und gemerkte Adressen) heisst wie im
  // Adressbuch, aus dem sie kommt: nach Firma, sonst E-Mail. Eine blosse Nummer
  // ist kein Name.
  const company = unescapeVCard(splitUnescaped(getRaw('ORG') ?? '', ';')[0]).trim();
  const name = composeDisplayName(nameParts) || get('FN')
    // Der Schnitt laesst kein halbes Zeichen (Surrogat) stehen.
    || (company || email || mails[0]?.value || '').slice(0, CONTACT_FIELD_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, '') || null;

  // ADR: ;;street;city;region;postal;country
  const adrRaw = get('ADR');
  let address: string | null = null;
  if (adrRaw) {
    const parts = adrRaw.split(';').map((p) => p.trim()).filter(Boolean);
    address = parts.join(', ') || null;
  }

  const notes = get('NOTE') || null;
  const bdayField = getField('BDAY');
  const parsedBirthday = bdayField ? parseBirthdayValue(get('BDAY'), bdayField.params) : null;
  const birthday = parsedBirthday ? parsedBirthday.date : null;
  const birthdayYearUnknown = parsedBirthday ? parsedBirthday.yearUnknown : false;
  const catRaw = get('CATEGORIES') || '';
  const category = (resolveCategory && resolveCategory(catRaw)) || fallbackCategory;

  return { name, ...nameParts, phone, email, phones, emails, address, notes, birthday, birthdayYearUnknown, category };
}

/**
 * Parst alle Kontakte einer (moeglicherweise mehrfachen) vCard-Datei.
 * @param text
 * @param [opts]
 * @returns
 */
export function parseVCards(text: string, opts: VCardOptions = {}): ParsedVCard[] {
  return splitVCards(text).map((card) => parseVCard(card, opts));
}
