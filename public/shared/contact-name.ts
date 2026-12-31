/**
 * Modul: Kontakt-Namensteile (public/shared/contact-name.ts)
 * Zweck: Strukturierte vCard-N-Komponenten (Vorname/Nachname/…) in einen
 *        einheitlichen Anzeigenamen überführen (#535).
 * Abhängigkeiten: keine (isomorph: Frontend und Server teilen dieses Modul,
 *        siehe Allowlist in test/test-layer-boundary.js)
 *
 * Hintergrund: CardDAV-Quellen formatieren `FN` beliebig — mal `Given Family`,
 * mal `Family, Given`, mal mit Titel oder Spitzname. `N` trägt die Struktur
 * (Family;Given;Additional;Prefix;Suffix). Yuvomi speichert die Komponenten und
 * leitet die Anzeige daraus ab, damit Liste und Sortierung konsistent bleiben.
 */

/** Rohe oder normalisierte Komponenten eines Kontaktnamens. */
export type ContactNameParts = {
  firstName?: unknown;
  lastName?: unknown;
  middleName?: unknown;
  namePrefix?: unknown;
  nameSuffix?: unknown;
};

/** Die fünf N-Komponenten, auf `null` oder getrimmt normalisiert. */
export type NormalizedContactNameParts = {
  firstName: string | null;
  lastName: string | null;
  middleName: string | null;
  namePrefix: string | null;
  nameSuffix: string | null;
};

/** Vor- und Nachname aus einem vorhandenen Anzeigenamen. */
export type DisplayNameParts = {
  firstName: string | null;
  lastName: string | null;
};

/** Ein Kontakt, wie ihn die Sortierung liest. */
export type ContactNameRow = {
  last_name?: string | null;
  name?: string | null;
};

/** The orders a household can choose for the names of its contacts (#3791). */
export const CONTACT_NAME_ORDERS = ['given_first', 'family_first'];
export const DEFAULT_CONTACT_NAME_ORDER = 'given_first';

/** A contact as every place that shows its name reads it. */
export type ShownContactRow = ContactNameRow & {
  first_name?: string | null;
  middle_name?: string | null;
  /** The order of this contact alone; without one the household's counts. */
  name_order?: string | null;
  family_user_id?: unknown;
};

/** Leerer/whitespace-only Wert → null, sonst getrimmter String. */
function clean(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
}

/**
 * Normalisiert die fünf N-Komponenten auf `null`-oder-getrimmt.
 * @param parts
 */
export function normalizeNameParts(parts: ContactNameParts = {}): NormalizedContactNameParts {
  return {
    firstName:  clean(parts.firstName),
    lastName:   clean(parts.lastName),
    middleName: clean(parts.middleName),
    namePrefix: clean(parts.namePrefix),
    nameSuffix: clean(parts.nameSuffix),
  };
}

/**
 * Baut den Anzeigenamen aus den Komponenten: immer `Vorname [Zweitname] Nachname`.
 * Titel (Prefix) und Suffix bleiben gespeichert, aber aus der Anzeige heraus —
 * genau das macht die Liste über verschiedene Quellen hinweg einheitlich.
 * @param parts - Rohe oder normalisierte Komponenten
 * @returns Anzeigename oder null, wenn keine Komponente gesetzt ist
 */
export function composeDisplayName(parts: ContactNameParts = {}): string | null {
  const n = normalizeNameParts(parts);
  const joined = [n.firstName, n.middleName, n.lastName].filter(Boolean).join(' ');
  return joined || null;
}

/**
 * Zerlegt einen vorhandenen Anzeigenamen heuristisch in Vor-/Nachname. Nur für
 * die Vorbelegung des Formulars bei Kontakten ohne gespeicherte Struktur
 * (Altbestand): letzter Namensteil = Nachname, alles davor = Vorname. Ein
 * einzelnes Wort bleibt Vorname, damit composeDisplayName es unverändert
 * zurückgibt.
 * @param name
 */
export function splitDisplayName(name: string | null | undefined): DisplayNameParts {
  const value = clean(name);
  if (!value) return { firstName: null, lastName: null };

  const parts = value.split(/\s+/);
  if (parts.length === 1) return { firstName: parts[0], lastName: null };

  return {
    firstName: parts.slice(0, -1).join(' '),
    lastName: parts[parts.length - 1],
  };
}

/**
 * Sortierschlüssel eines Kontakts: Nachname, sonst der Anzeigename.
 * @param contact
 */
export function contactSortKey(contact: ContactNameRow = {}): string {
  return clean(contact.last_name) || clean(contact.name) || '';
}

/**
 * The name of a contact AS SHOWN (#3791), the one place that knows the order.
 * It never goes back into storage, an export or a sync: `name` stays what it is.
 *
 * Turned around is only a name that was built from its parts. A name of its own
 * and a contact without parts have no order to turn, and a household member
 * carries the name of the account. `order` is the household's; the contact's own
 * comes before it.
 */
export function shownContactName(contact: ShownContactRow, order: unknown): string {
  const name = contact.name ?? '';
  if ((contact.name_order ?? order) !== 'family_first' || contact.family_user_id) return name;
  const first = clean(contact.first_name);
  const middle = clean(contact.middle_name);
  const last = clean(contact.last_name);
  if (!last || composeDisplayName({ firstName: first, middleName: middle, lastName: last }) !== name) return name;
  return [last, first, middle].filter(Boolean).join(' ');
}
