/**
 * Modul: CalDAV Reminders Sync - Prune
 * Zweck: Lokale Aufgaben/Einkaufsartikel, die der Server nicht mehr liefert,
 *        entfernen oder (nie gesehen) zurueck auf lokal stellen. Eigene Datei,
 *        parallel zu calendar-prune.js fuer Termine.
 * Abhaengigkeiten: server/services/calendar-prune.js, server/services/rewards.js,
 *                  server/utils/caldav-client.js
 */
import { createLogger } from '../logger.js';
import { createdHere } from './calendar-prune.js';
import { keepSeriesOfSuccessors } from './rewards.js';
import { collectionUrlOf, sameDavPath } from '../utils/caldav-client.js';

const log = createLogger('CalDAV-Reminders');

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

// Nur diese Tabellen dürfen geprunt werden. `table` wird interpoliert (SQLite
// erlaubt keine Bind-Parameter für Bezeichner), deshalb die harte Whitelist.
const PRUNABLE_TABLES = new Set(['tasks', 'shopping_items']);

/**
 * Markiert die Zeilen dieses Kontos, deren UID ein Abruf geliefert hat, als
 * gesehen (#1839). Unabhängig vom Prune: auch ein Lauf, der wegen einer nicht
 * abgerufenen Liste nicht prunt, hat die übrigen gesehen.
 * @param {Connection} database
 * @param {string} table  'tasks' oder 'shopping_items' (geprueft, nicht erzwungen: siehe PRUNABLE_TABLES)
 * @param {number} accountId
 * @param {string[]} seenUids
 */
export function markSeen(database, table, accountId, seenUids) {
  if (!PRUNABLE_TABLES.has(table)) {
    throw new Error(`markSeen: refusing to mark unknown table "${table}".`);
  }
  const seen = new Set(seenUids);
  if (!seen.size) return;
  const rows = database.prepare(
    `SELECT id, external_uid FROM ${table}
     WHERE external_source = 'caldav' AND external_account_id = ? AND seen_on_server = 0`
  ).all(accountId);
  const mark = database.prepare(`UPDATE ${table} SET seen_on_server = 1 WHERE id = ?`);
  for (const row of rows) if (seen.has(row.external_uid)) mark.run(row.id);
}

/**
 * Entfernt lokal die gespiegelten VTODO-Einträge, die der Server nicht mehr liefert.
 *
 * Leer-Guard (#508): eine leere UID-Liste bedeutet **nicht** "alles löschen". Ein
 * leeres Ergebnis ist weit häufiger ein stiller Server- oder Auth-Fehler als eine
 * tatsächlich geleerte Liste, und der Preis für die falsche Annahme wäre der
 * Totalverlust aller gespiegelten Aufgaben des Accounts - samt Unteraufgaben,
 * Zuweisungen und Dokument-Verknüpfungen, die per CASCADE mitgehen. Der Preis für
 * den Guard: eine wirklich geleerte Liste behält ihre lokalen Einträge, bis sie von
 * Hand entfernt werden.
 *
 * `tasks`/`shopping_items` tragen die Account-ID und die Objektadresse, nicht die
 * Listen-URL. Mit `listUrls` grenzt der Prune über die Objektadresse auf die
 * gelesenen Listen ein; jede davon muss dann erfolgreich abgerufen sein, sonst
 * fehlen ihre UIDs und ihre Einträge fielen.
 *
 * @param {Connection} database
 * @param {string} table  'tasks' oder 'shopping_items' (geprueft, nicht erzwungen: siehe PRUNABLE_TABLES)
 * @param {number} accountId
 * @param {string[]} seenUids
 * @param {string[]} [keepUids]  UIDs, die nicht fallen, ohne gesehen zu sein
 *        (ein wartender Umzug aus einer nicht abgerufenen Liste, #1700)
 * @param {string[] | null} [listUrls]  die Listen, die dieser Lauf gelesen hat.
 *        Gesetzt, fällt oder geht zurück auf lokal (#1839) nur eine Zeile, deren
 *        Objekt in einer davon liegt: eine abgewählte oder verschwundene Liste
 *        heisst "nicht mehr abgleichen", nicht "lokal leeren", auch wenn eine
 *        andere Liste des Moduls eingeschaltet bleibt. Eine Zeile ohne
 *        Objektadresse lässt sich keiner Liste zuordnen und bleibt im Prune wie
 *        bisher. Ohne `listUrls` prunt die Funktion je Konto.
 * @returns {number} Anzahl gelöschter Einträge.
 */
export function pruneRemoved(database, table, accountId, seenUids, keepUids = [], listUrls = null) {
  if (!PRUNABLE_TABLES.has(table)) {
    throw new Error(`pruneRemoved: refusing to prune unknown table "${table}".`);
  }

  const uids = [...new Set([...seenUids, ...keepUids])];

  if (uids.length === 0) {
    const remaining = database.prepare(
      `SELECT COUNT(*) AS count FROM ${table}
       WHERE external_source = 'caldav' AND external_account_id = ?`
    ).get(accountId).count;

    if (remaining > 0) {
      log.warn(
        `Account ${accountId}: server returned no reminders, but ${remaining} ${table} row(s) ` +
        `exist locally. Skipping deletion — assuming a fetch error rather than an emptied list.`
      );
    }
    return 0;
  }

  // Gesehen (#1839): was dieser Abruf liefert, ist ab jetzt belegt gespiegelt.
  markSeen(database, table, accountId, seenUids);
  const seen = new Set(uids);
  const rows = database.prepare(
    `SELECT id, external_uid, seen_on_server${listUrls ? ', external_object_url' : ''} FROM ${table}
     WHERE external_source = 'caldav' AND external_account_id = ?`
  ).all(accountId);
  // Auflistung und Abruf schreiben dieselbe Collection verschieden: mit oder
  // ohne Schlussstrich, `%40` oder `@` - verglichen wird der dekodierte Pfad.
  /** @param {string | null} objectUrl */
  const inReadList = (objectUrl) => {
    if (!listUrls || !objectUrl) return true;
    const list = collectionUrlOf(objectUrl);
    return list !== null && listUrls.some((url) => sameDavPath(url, list));
  };

  // NUR WAS GESEHEN WURDE, FÄLLT (#1839), wie beim Termin (`pruneDeletedEvents`):
  // eine nie gesehene, hier angelegte Zeile geht zurück auf lokal und erneut
  // hinauf, eine fremde bleibt stehen.
  const kind = table === 'tasks' ? 'task' : 'item';
  const del = database.prepare(`DELETE FROM ${table} WHERE id = ?`);
  let removed = 0;
  let restored = 0;
  for (const row of rows) {
    if (seen.has(row.external_uid)) continue;
    if (!inReadList(row.external_object_url)) continue;
    if (row.seen_on_server) {
      if (table === 'tasks') keepSeriesOfSuccessors(database, row.id);
      removed += Number(del.run(row.id).changes);
    } else if (createdHere(database, row.external_uid, kind, row.id)) {
      restored += todoBackToLocal(database, table, row, accountId);
    }
  }
  if (restored) {
    log.warn(`Account ${accountId}: ${restored} ${table} row(s) created here were never seen on the server; they are local again and are uploaded once more.`);
  }
  return removed;
}

/**
 * Macht eine nie gesehene, hier angelegte Aufgabe oder einen Einkaufsartikel
 * wieder lokal (#1839). Die Aufgabe bekommt ihr Ziel zurück - Konto und die
 * Liste, in der ihr Objekt liegen sollte -, der Artikel braucht keines: die
 * Zuordnung seiner Liste ist das Ziel. Der nächste Upload trägt dieselbe UID;
 * liegt das Objekt doch oben, übernimmt er es (412).
 * @param {Connection} database
 * @param {string} table
 * @param {{id: number}} row
 * @param {number} accountId
 * @returns {number} 1, wenn die Zeile zurückgesetzt wurde
 */
function todoBackToLocal(database, table, row, accountId) {
  const objectUrl = database.prepare(`SELECT external_object_url FROM ${table} WHERE id = ?`).get(row.id)?.external_object_url;
  const derived = collectionUrlOf(objectUrl || '') || null;
  // Das Ziel in der Schreibweise der Auswahl (Review): die Uploads suchen die
  // Liste mit genau dieser URL, und eine Liste ohne Schlussstrich fände sich
  // unter der abgeleiteten sonst nicht - die Aufgabe bliebe für immer lokal.
  /** @param {string} url */
  const trim = (url) => String(url || '').replace(/\/+$/, '');
  const listUrl = derived && table === 'tasks'
    ? database.prepare(
      "SELECT list_url FROM caldav_reminder_selection WHERE account_id = ? AND target_module = 'tasks'"
    ).all(accountId).map((/** @type {{list_url: string}} */ r) => r.list_url).find((/** @type {string} */ url) => trim(url) === trim(derived)) ?? derived
    : derived;
  const target = table === 'tasks'
    ? `target_caldav_account_id = ${listUrl ? '?' : 'NULL'}, target_caldav_list_url = ${listUrl ? '?' : 'NULL'},`
    : 'outbound_move = 0, outbound_move_attempts = 0, outbound_move_since = NULL, outbound_move_by = NULL,';
  const args = table === 'tasks' && listUrl ? [accountId, listUrl] : [];
  return Number(database.prepare(`
    UPDATE ${table}
       SET external_source = 'local', external_uid = NULL, external_account_id = NULL,
           external_object_url = NULL, ${target}
           outbound_dirty = 0, outbound_attempts = 0, seen_on_server = 0
     WHERE id = ? AND external_source = 'caldav'
  `).run(...args, row.id).changes);
}
