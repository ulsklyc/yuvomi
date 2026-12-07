// --------------------------------------------------------
// Kern: die beiden gespiegelten Module (Aufgaben, Einkauf) und der Client
// eines Kontos für den VTODO-Weg.
// Überblick und Schichtung: server/services/caldav-todo-outbound.js.
// --------------------------------------------------------

import { createCalDAVClient, withAccountOrigin } from '../../utils/caldav-client.js';
import { icsFieldsForTask, icsFieldsForShoppingItem } from './ics.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

/**
 * Client eines Kontos für den VTODO-Weg: gezielte Anfragen (PUT, DELETE,
 * Objektabruf) nur an den Server dieses Kontos - `caldav_url` und die Listen
 * und Kalender seiner Auswahl -, wie bei den Terminen seit #1860
 * (`withAccountOrigin`).
 *
 * Die Objekt-Adresse einer gespiegelten Zeile stammt aus der href der
 * Server-Antwort, und tsdav übernimmt eine absolute href so, wie sie dasteht.
 * Lauf, Sofortversuch und die Quelle einer Mitnahme bauen ihre Clients deshalb
 * alle hier.
 *
 * @param {object}   account     Zeile aus `caldav_accounts`
 * @param {Function} makeClient  Factory (`createCalDAVClient` oder Test-Factory)
 * @param {Connection} conn
 */
export async function createTodoClient(conn, account, makeClient = createCalDAVClient) {
  const selected = conn.prepare(`
    SELECT list_url AS url FROM caldav_reminder_selection WHERE account_id = ?
    UNION SELECT calendar_url FROM caldav_calendar_selection WHERE account_id = ?
  `).all(account.id, account.id).map((r) => r.url);
  return withAccountOrigin(await makeClient(account), [account.caldav_url, ...selected]);
}

// --------------------------------------------------------
// Module
//
// Der Inbound spiegelt VTODO in zwei Ziele, also muss die Rückrichtung beide
// kennen. `table` wird in SQL interpoliert (SQLite erlaubt keine Bind-Parameter
// für Bezeichner) - die Modulnamen hier sind zugleich die Whitelist, ein
// unbekannter Name kommt nie bis zum Statement.
// --------------------------------------------------------

export const MODULES = {
  tasks: {
    table: 'tasks',
    // Felder, die zum Server gespiegelt werden. Alles andere (Kategorie,
    // Zuweisung, Punkte, Sichtbarkeit, Unteraufgaben) ist Yuvomi-intern und
    // kennt in VTODO keine Entsprechung, löst also keinen Push aus.
    //
    // `tags_key` ist kein Spaltenname: Tags liegen in task_tags, der
    // Feldvergleich sieht aber nur die Zeile. Der Aufrufer hängt den
    // kanonischen Schlüssel (utils/task-tags.js: tagsKey) an beide Seiten,
    // sonst bliebe eine reine Tag-Änderung unbemerkt (#586).
    // `is_recurring`/`recurrence_rule` reisen als RRULE (#2350).
    mirrored: [
      'title', 'description', 'priority', 'status', 'due_date', 'due_time', 'tags_key',
      'is_recurring', 'recurrence_rule',
    ],
    icsFields: icsFieldsForTask,
    labelOf: (row) => row.title,
  },
  shopping: {
    table: 'shopping_items',
    mirrored: ['name', 'is_checked'],
    icsFields: icsFieldsForShoppingItem,
    labelOf: (row) => row.name,
  },
};

export function moduleDef(module) {
  const def = MODULES[module];
  if (!def) throw new Error(`Unknown VTODO module "${module}".`);
  return def;
}
