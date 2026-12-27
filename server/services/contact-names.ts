/**
 * Module: contacts - the names of contacts as the household wants them shown (#3791)
 * Purpose: contactNamer(db) reads the household setting once and returns what
 *          names and sorts the rows; every answer that shows a contact uses it.
 *          The rule itself stands in public/shared/contact-name.ts.
 *
 * THE SHOWN NAME STAYS IN THE ANSWER. Matching by name, sorting by last name,
 * saving, the vCard export and CardDAV read `contacts.name`.
 *
 * Dependencies: settings/registry.ts, public/shared/contact-name.ts. Erasable TS syntax only.
 */

import { shownContactName } from '../../public/shared/contact-name.ts';
import type { ShownContactRow } from '../../public/shared/contact-name.ts';
import type { Database } from '../authorize/index.ts';
import { readSetting } from '../settings/registry.ts';
import type { SettingsDatabase } from '../settings/registry.ts';

/** The columns contactNamer() needs of `contacts` under the alias `c`. */
export const CONTACT_NAME_COLUMNS = 'c.name, c.first_name, c.middle_name, c.last_name, c.family_user_id';

export type ContactNamer = {
  /** The name of one row as shown. */
  shown: (contact: ShownContactRow) => string;
  /** A picker's rows by the shown name; the default order keeps the order of the SQL. */
  sorted: <Row extends Record<string, unknown>>(rows: Row[], field: string) => Row[];
};

export function contactNamer(db: Database): ContactNamer {
  const order = readSetting(db as SettingsDatabase, 'contact_name_order');
  return {
    shown: (contact) => shownContactName(contact, order),
    sorted: (rows, field) => (order === 'family_first'
      ? rows.toSorted((a, b) => String(a[field] ?? '').localeCompare(String(b[field] ?? ''), undefined, { sensitivity: 'base' }))
      : rows),
  };
}
