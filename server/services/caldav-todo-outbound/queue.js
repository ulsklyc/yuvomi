// --------------------------------------------------------
// Vormerkung: Löschung, Änderung und Anlegen. Synchron und ohne Netz, die
// Vormerkung läuft im Route-Handler.
// Überblick und Schichtung: server/services/caldav-todo-outbound.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import * as db from '../../db.js';
import { patchICSTodo } from '../../utils/ics-patch.js';
import { collectionUrlOf, sameDavPath } from '../../utils/caldav-client.js';
import { ownUid, isOwnUidOfRow, ownUploadRowId, findObjectWithUid } from '../../utils/own-uid.js';
import { noteUploadAttempt, settleUploadAttempt } from '../caldav-upload-attempts.js';
import { householdTimeZone } from '../../utils/timezone.js';
import { loadTags, tagsKey } from '../../utils/task-tags.js';
import { utcStamp, continuesForeignSeries } from './ics.js';
import { MODULES, moduleDef } from './core.js';

const log = createLogger('CalDAV-Todo-Outbound');

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

// --------------------------------------------------------
// Vormerkung: Löschung
// --------------------------------------------------------

/**
 * Gibt es das Konto noch?
 * @param {Connection} conn
 */
function accountExists(conn, accountId) {
  return !!conn.prepare('SELECT 1 FROM caldav_accounts WHERE id = ?').get(accountId);
}

/**
 * Ist dieser Eintrag ein CalDAV-Spiegel, für den die Rückrichtung überhaupt gilt?
 * Lokale Aufgaben haben external_source = 'local' und gehen nirgendwohin.
 *
 * Das Konto muss es noch geben. `external_account_id` trägt keinen
 * Fremdschlüssel (v45), eine gedriftete Datenbank kann also auf ein längst
 * gelöschtes Konto zeigen - und der Tombstone darauf scheiterte am
 * Fremdschlüssel von caldav_todo_pending_deletions, womit sich die Aufgabe
 * lokal nicht mehr löschen ließe. Ohne Konto gibt es keinen Rückweg, also ist
 * hier nichts vorzumerken: dieselbe Vorprüfung wie acceptsOutbound() bei den
 * Terminen. Der Regelfall ist ohnehin abgedeckt - caldavSync.deleteAccount
 * entkoppelt seine Zeilen (detachAccountRows), Migration v123 den Bestand.
 * @param {Connection} conn
 */
function isMirrored(conn, row) {
  if (!row || row.external_source !== 'caldav') return false;
  if (!row.external_uid || !row.external_account_id) return false;
  return accountExists(conn, row.external_account_id);
}

/**
 * Löst die gespiegelten Zeilen eines Kontos von ihm ab - zu rufen, bevor das
 * Konto verschwindet. Dieselbe Regel wie bei Terminen (#1885, #1906): die
 * Zeile bleibt Spiegel ihrer UID, verliert nur ihr Konto, und das nächste
 * Konto, das die UID liefert, übernimmt sie - statt dass es neben ihr eine
 * zweite anlegt. Kein Tombstone und kein Push ohne Konto, und der Prune-Lauf
 * eines anderen Kontos fasst sie nicht an. Der Trigger
 * `trg_caldav_accounts_release_rows` (v268) tut dasselbe für jeden anderen
 * Weg, auf dem ein Konto verschwindet.
 *
 * @param {Connection} conn
 * @returns {number} Anzahl abgelöster Zeilen
 */
export function detachAccountRows(conn, accountId) {
  let detached = 0;
  for (const def of Object.values(MODULES)) {
    detached += conn.prepare(`
      UPDATE ${def.table}
         SET external_account_id = NULL,${def.table === 'shopping_items' ? `
             outbound_move          = 0,
             outbound_move_attempts = 0,
             outbound_move_since    = NULL,
             outbound_move_by       = NULL,` : `
             external_rrule         = NULL,`}
             outbound_dirty      = 0,
             outbound_attempts   = 0
       WHERE external_source = 'caldav' AND external_account_id = ?
    `).run(accountId).changes;
  }
  // Die fremde Serienregel geht mit dem Konto (#2506): ohne Abruf fuehrt sie
  // niemand mehr nach, und die Sperre des Abhakens hinge fuer immer an der
  // Aufgabe. Uebernimmt ein anderes Konto die UID, liest dessen Abruf sie neu.
  //
  // Das Upload-Ziel lokaler Aufgaben trägt ebenso keinen Fremdschlüssel
  // (#1885). Ohne Ziel bleibt die Aufgabe lokal und wird nie gesendet - wie
  // jede Zeile ohne Konto. Einkaufsposten tragen kein eigenes Ziel: sie erben
  // es von der Listenzuordnung, und die fällt per CASCADE mit dem Konto.
  conn.prepare(`
    UPDATE tasks SET target_caldav_account_id = NULL, target_caldav_list_url = NULL
     WHERE target_caldav_account_id = ?
  `).run(accountId);
  return detached;
}

/**
 * Löst die Zeilen EINER Liste, die das Modul wechselt (#3111): das alte Modul
 * liest sie nicht mehr, seine Zeilen blieben sonst Spiegel, deren Bearbeitung
 * und Löschung weiter an ein Objekt gehen, das jetzt dem anderen Modul gehört.
 * Dieselbe Regel wie `detachAccountRows`: die Zeile bleibt samt UID, verliert
 * nur ihr Konto. Wird die Liste zurückgestellt, übernimmt der Abruf sie wieder,
 * statt eine zweite anzulegen.
 *
 * Ihre wartenden Löschaufträge fallen mit: ausgeführt nähmen sie dem anderen
 * Modul den Eintrag weg. Was keine Objektadresse trägt, gehört nur dann sicher
 * zu dieser Liste, wenn das Konto keine zweite desselben Moduls kennt.
 *
 * Zu rufen in der Transaktion des Wechsels, VOR dem Schreiben der Auswahl.
 *
 * @param {Connection} conn
 * @param {number} accountId
 * @param {string} listUrl
 * @param {'tasks'|'shopping'} module  das Modul, das die Liste abgibt
 * @returns {number} Anzahl abgelöster Zeilen
 */
export function detachListRows(conn, accountId, listUrl, module) {
  const def = moduleDef(module);
  const onlyList = conn.prepare(
    'SELECT COUNT(*) AS c FROM caldav_reminder_selection WHERE account_id = ? AND target_module = ?'
  ).get(accountId, module).c <= 1;
  const inList = (/** @type {string | null} */ objectUrl) => {
    const list = collectionUrlOf(objectUrl || '');
    return list ? sameDavPath(list, listUrl) : onlyList;
  };

  const release = conn.prepare(`
    UPDATE ${def.table}
       SET external_account_id = NULL,${def.table === 'shopping_items' ? `
           outbound_move          = 0,
           outbound_move_attempts = 0,
           outbound_move_since    = NULL,
           outbound_move_by       = NULL,` : `
           external_rrule         = NULL,`}
           outbound_dirty      = 0,
           outbound_attempts   = 0
     WHERE id = ?
  `);
  let detached = 0;
  for (const row of conn.prepare(
    `SELECT id, external_object_url FROM ${def.table} WHERE external_source = 'caldav' AND external_account_id = ?`
  ).all(accountId)) {
    if (inList(row.external_object_url)) detached += release.run(row.id).changes;
  }
  for (const order of pendingDeletions(conn, accountId, module)) {
    if (inList(order.object_url)) dropDeletion(conn, order.id);
  }
  return detached;
}

/**
 * Führt diese Liste des Kontos noch Einträge dieses Moduls? Nein nur, wenn
 * die Auswahl sie inzwischen dem ANDEREN Modul zuordnet (von "Aufgaben" auf
 * "Einkauf" umgestellt): eine Aufgabe trägt ihr Ziel als Konto und Adresse,
 * und beides stimmt dann weiter, obwohl dort keine Aufgabe mehr hingehört.
 * Abgeschaltet oder aus der Auswahl verschwunden zählt nicht als "nein".
 * @param {Connection} conn
 * @param {string} module
 * @param {number} accountId
 * @param {string} listUrl
 */
export function listStillServes(conn, module, accountId, listUrl) {
  const selected = conn.prepare(
    'SELECT list_url, target_module FROM caldav_reminder_selection WHERE account_id = ?'
  ).all(accountId).filter((/** @type {any} */ sel) => sameCollection(sel.list_url, listUrl));
  return !selected.length
    || selected.some((/** @type {any} */ sel) => (sel.target_module === 'shopping' ? 'shopping' : 'tasks') === module);
}

/**
 * Merkt einen gerade lokal gelöschten Spiegel-Eintrag für die Löschung auf dem
 * Server vor. Muss VOR dem lokalen DELETE mit der noch vorhandenen Zeile
 * aufgerufen werden - danach sind UID und Objekt-URL weg.
 *
 * @param {Connection} conn
 * @returns {boolean} true, wenn ein Tombstone entstanden ist
 */
function queueTodoDeletion(conn, module, row) {
  moduleDef(module);
  if (!isMirrored(conn, row)) return false;

  conn.prepare(`
    INSERT INTO caldav_todo_pending_deletions (account_id, module, uid, object_url)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id, module, uid)
      DO UPDATE SET object_url = COALESCE(excluded.object_url, object_url)
  `).run(row.external_account_id, module, row.external_uid, row.external_object_url || null);
  return true;
}

/**
 * Löst EINEN Einkaufsartikel von seinem Objekt auf dem Server, weil er auf
 * eine Liste zieht, die NICHT gespiegelt ist (#1700): das Objekt wird zur
 * Löschung vorgemerkt, die Zeile selbst bleibt und ist danach ein
 * gewöhnlicher, hier angelegter Artikel. Am Server ist dieser Umzug ein
 * Löschen - es gibt dort keinen Platz, an den das Objekt mitkönnte.
 *
 * Die gespiegelten Etiketten (VTODO-CATEGORIES, #586) gehen mit dem Objekt:
 * sie sind eine Kopie SEINER Eigenschaft, Yuvomi verwaltet sie nicht. Blieben
 * sie stehen, zeigte die Zeile Etiketten, die es nirgends mehr gibt und die
 * sich hier nicht entfernen lassen.
 *
 * Muss mit der Zeile VOR dem Umzug gerufen werden.
 *
 * @param {Connection} conn
 * @returns {boolean} true, wenn ein Tombstone entstanden ist
 */
export function releaseShoppingMirror(conn, row) {
  if (!row || row.external_source !== 'caldav') return false;
  // Ohne Konto (gedriftete Datenbank) gibt es keinen Rückweg und nichts
  // vorzumerken - entkoppelt wird trotzdem, sonst zeigte die Zeile auf der
  // neuen Liste weiter auf ein Objekt der alten.
  const queued = queueTodoDeletion(conn, 'shopping', row);
  conn.prepare('DELETE FROM shopping_item_tags WHERE item_id = ?').run(row.id);
  conn.prepare(`
    UPDATE shopping_items
       SET external_source        = 'local',
           external_uid           = NULL,
           external_account_id    = NULL,
           external_object_url    = NULL,
           outbound_dirty         = 0,
           outbound_attempts      = 0,
           outbound_move          = 0,
           outbound_move_attempts = 0,
           outbound_move_since    = NULL,
           outbound_move_by       = NULL
     WHERE id = ?
  `).run(row.id);
  return queued;
}

/**
 * Die Server-Listen, denen diese Einkaufsliste zugeordnet ist - auch die
 * abgewählten. Abgewählt heisst "gerade nicht abgleichen", nicht "diese Liste
 * hat keinen Platz auf dem Server".
 * @param {Connection} conn
 */
export function shoppingMappingsOf(conn, listId) {
  return conn.prepare(`
    SELECT account_id, list_url, enabled FROM caldav_reminder_selection
     WHERE target_module = 'shopping' AND target_list_id = ?
  `).all(listId);
}

/**
 * Ein gespiegelter Einkaufsartikel wechselt die Liste (#1700). Zu rufen in der
 * Transaktion des Umzugs, mit der Zeile VOR dem Umzug.
 *
 *   - Die Zielliste ist einer Server-Liste zugeordnet: die Zeile bleibt Spiegel
 *     ihres Objekts und bekommt `outbound_move = 1`. Das Objekt zieht mit dem
 *     nächsten Durchgang nach (`processPendingShoppingMoves`), mit allem, was
 *     daran hängt - deshalb bleiben auch die gespiegelten Etiketten an der
 *     Zeile. Ist die Zuordnung abgewählt, wartet der Umzug, bis sie wieder
 *     eingeschaltet ist: abgewählt heisst nicht "nicht gespiegelt", und ein
 *     Löschen am Server wäre dann nicht rückholbar.
 *   - Das Objekt liegt schon in einer Server-Liste, die der Zielliste über
 *     dasselbe Konto zugeordnet ist (der Artikel zieht zurück, bevor sein
 *     Objekt nachgezogen ist): nichts ist zu tun, eine Vormerkung fällt.
 *     Führt ein ANDERES Konto dieselbe Server-Liste auf die Zielliste, fällt
 *     die Vormerkung im Durchgang (`carryShoppingItem`).
 *   - Die Zielliste ist nicht gespiegelt: `releaseShoppingMirror`.
 *
 * @param {Connection} conn
 * @param {any} row
 * @param {number|null} targetListId
 * @param {number|null} [movedBy]
 * @returns {'none'|'carry'|'home'|'released'}
 */
function moveShoppingMirror(conn, row, targetListId, movedBy = null) {
  if (!row || row.external_source !== 'caldav') return 'none';
  const from = collectionUrlOf(row.external_object_url);
  const mappings = isMirrored(conn, row) ? shoppingMappingsOf(conn, targetListId) : [];
  if (!mappings.length) {
    releaseShoppingMirror(conn, row);
    return 'released';
  }
  const home = !!from && mappings.some(
    (sel) => sel.account_id === row.external_account_id && sameCollection(sel.list_url, from)
  );
  // Der Beginn zählt für die Frist eines wartenden Umzugs (#1911); ein neuer
  // Umzug beginnt sie neu. Wer verschoben hat, bekommt die Meldung, falls der
  // Umzug zurückgeht (#1912).
  conn.prepare(`
    UPDATE shopping_items
       SET outbound_move = ?, outbound_move_attempts = 0,
           outbound_move_since = CASE WHEN ? THEN NULL ELSE datetime('now') END,
           outbound_move_by = ?
     WHERE id = ?
  `).run(home ? 0 : 1, home ? 1 : 0, home ? null : (movedBy ?? null), row.id);
  return home ? 'home' : 'carry';
}

/**
 * Merkt alle gespiegelten Einträge einer Auswahl vor (Mehrfachlöschungen).
 * @param {Connection} conn
 */
function queueTodoDeletions(conn, module, rows) {
  let queued = 0;
  for (const row of rows || []) {
    if (queueTodoDeletion(conn, module, row)) queued++;
  }
  return queued;
}

/** @param {Connection} conn */
export function pendingDeletions(conn, accountId, module) {
  return conn.prepare(`
    SELECT id, uid, object_url, attempts
    FROM caldav_todo_pending_deletions
    WHERE account_id = ? AND module = ?
    ORDER BY id
  `).all(accountId, module);
}

/**
 * Offene Lösch-UIDs eines Moduls als Set - der Inbound darf einen lokal
 * gelöschten Eintrag nicht wieder anlegen, solange der Server ihn noch führt.
 *
 * Ein Lesefehler wirft (#3154). "Keine offenen Löschungen" wäre hier die
 * falsche Antwort: der Inbound legte den gelöschten Eintrag wieder an. Der
 * Wurf beendet den Lauf dieses Kontos vor jedem Schreiben der Liste, der
 * nächste Lauf versucht es neu.
 * @param {Connection} conn
 */
export function pendingDeletionUids(conn, accountId, module) {
  return new Set(
    conn.prepare(
      'SELECT uid FROM caldav_todo_pending_deletions WHERE account_id = ? AND module = ?'
    ).all(accountId, module).map((r) => r.uid)
  );
}

/**
 * Steht dieser Löschauftrag noch? Ein Durchgang liest seine Aufträge einmal und
 * wartet dann auf jede Antwort; in der Zeit kann ein Listenwechsel sie fallen
 * lassen (`detachListRows`, #3111).
 * @param {Connection} conn
 * @param {number} id
 */
export function deletionStillQueued(conn, id) {
  return !!conn.prepare('SELECT 1 FROM caldav_todo_pending_deletions WHERE id = ?').get(id);
}

/** @param {Connection} conn */
export function dropDeletion(conn, id) {
  conn.prepare('DELETE FROM caldav_todo_pending_deletions WHERE id = ?').run(id);
}

/**
 * Liegt diese Objektadresse in einer Liste, die für das Konto ABGEWÄHLT ist
 * (#1884)? Ein Löschauftrag nennt seine Liste nicht; sie ergibt sich aus der
 * Adresse seines Objekts. Abgewählt heisst: die Auswahl des Kontos kennt die
 * Liste, und keine ihrer Zeilen ist eingeschaltet. Eine Adresse ohne Liste in
 * der Auswahl ist nicht abgewählt, sondern unbekannt - für sie gilt nichts
 * von hier.
 *
 * Gelesen bei jedem Aufruf: gefragt wird unmittelbar vor einem DELETE, und
 * davor liegen awaits.
 * @param {Connection} conn
 */
export function inUnselectedList(conn, accountId, objectUrl) {
  const list = collectionUrlOf(objectUrl);
  if (!list) return false;
  const known = conn.prepare(
    'SELECT list_url, enabled FROM caldav_reminder_selection WHERE account_id = ?'
  ).all(accountId).filter((/** @type {any} */ sel) => sameCollection(sel.list_url, list));
  return known.length > 0 && !known.some((sel) => sel.enabled === 1);
}

/**
 * Die Löschaufträge eines Kontos, die auf eine abgewählte Liste warten
 * (#1884), über beide Module.
 * @param {Connection} conn
 */
export function deletionsWaitingForSelection(conn, accountId) {
  return conn.prepare(
    'SELECT id, module, uid, object_url FROM caldav_todo_pending_deletions WHERE account_id = ? ORDER BY id'
  ).all(accountId).filter((row) => row.object_url && inUnselectedList(conn, accountId, row.object_url));
}

/**
 * Räumt die Löschaufträge ab, deren Liste es auf dem Server nicht mehr gibt
 * (#1884): mit der Liste ist auch das Objekt fort. Der Lauf schaltet eine
 * verschwundene Liste ab, und ein Auftrag für eine abgewählte wartet - ohne
 * das hier für immer.
 *
 * Nur für Aufträge, deren Liste die Auswahl des Kontos kennt; eine Adresse,
 * die zu keiner bekannten Liste gehört, wird nicht beurteilt. `listedUrls` ist
 * die Auflistung DIESES Laufs und vom Aufrufer als nicht leer befunden.
 *
 * @param {Connection} conn
 * @returns {number} abgeräumte Aufträge
 */
export function dropDeletionsOfMissingLists(conn, accountId, listedUrls) {
  const listed = [...(listedUrls || [])];
  if (listed.length === 0) return 0;
  const selection = conn.prepare(
    'SELECT list_url FROM caldav_reminder_selection WHERE account_id = ?'
  ).all(accountId);
  const gone = new Map();
  for (const row of conn.prepare(
    'SELECT id, object_url FROM caldav_todo_pending_deletions WHERE account_id = ? ORDER BY id'
  ).all(accountId)) {
    const list = collectionUrlOf(row.object_url);
    if (!list || !selection.some((sel) => sameCollection(sel.list_url, list))) continue;
    if (listed.some((url) => sameCollection(url, list))) continue;
    dropDeletion(conn, row.id);
    gone.set(list, (gone.get(list) || 0) + 1);
  }
  let dropped = 0;
  for (const [list, count] of gone) {
    dropped += count;
    log.warn(`Reminder list ${list} no longer exists on the server: dropped ${count} pending deletion(s) for it, its entries are gone with it.`);
  }
  return dropped;
}

/** @param {Connection} conn */
export function failDeletion(conn, id, err, { counts = true } = {}) {
  conn.prepare(
    'UPDATE caldav_todo_pending_deletions SET attempts = attempts + ?, last_error = ? WHERE id = ?'
  ).run(counts ? 1 : 0, String(err?.message || err).slice(0, 500), id);
}

// --------------------------------------------------------
// Vormerkung: Änderung
// --------------------------------------------------------

export function mirroredFieldsChanged(module, before, after) {
  return moduleDef(module).mirrored.some((f) => before?.[f] !== after?.[f]);
}

/**
 * Merkt eine lokale Bearbeitung für den Push vor.
 * @param {Connection} conn
 * @param {'tasks'|'shopping'} module
 * @param {object} before  Zeile vor der Änderung
 * @param {object} after   Zeile danach
 * @returns {boolean} true, wenn etwas aussteht
 */
function markTodoOutbound(conn, module, before, after) {
  const def = moduleDef(module);
  if (!isMirrored(conn, after)) return false;
  if (!mirroredFieldsChanged(module, before, after)) return false;

  conn.prepare(
    `UPDATE ${def.table} SET outbound_dirty = 1, outbound_attempts = 0 WHERE id = ?`
  ).run(after.id);
  return true;
}

/** @param {Connection} conn */
export function pendingUpdates(conn, accountId, module) {
  const def = moduleDef(module);
  return conn.prepare(`
    SELECT * FROM ${def.table}
    WHERE outbound_dirty = 1 AND external_source = 'caldav' AND external_account_id = ?
    ORDER BY id
  `).all(accountId);
}

/**
 * UIDs mit ausstehendem Push - der Inbound überschreibt sie nicht. Ein
 * Lesefehler wirft wie bei pendingDeletionUids (#3154).
 * @param {Connection} conn
 */
export function pendingUpdateUids(conn, accountId, module) {
  const def = moduleDef(module);
  return new Set(
    conn.prepare(`
      SELECT external_uid FROM ${def.table}
      WHERE outbound_dirty = 1 AND external_source = 'caldav' AND external_account_id = ?
    `).all(accountId).map((r) => r.external_uid)
  );
}

/** @param {Connection} conn */
export function clearOutbound(conn, module, id) {
  const def = moduleDef(module);
  conn.prepare(
    `UPDATE ${def.table} SET outbound_dirty = 0, outbound_attempts = 0 WHERE id = ?`
  ).run(id);
}

/** @param {Connection} conn */
export function failOutbound(conn, module, id) {
  const def = moduleDef(module);
  conn.prepare(
    `UPDATE ${def.table} SET outbound_attempts = outbound_attempts + 1 WHERE id = ?`
  ).run(id);
}

/**
 * Der Stand unmittelbar vor dem Server-Aufruf; null, wenn parallel gelöscht.
 * Aufgaben bekommen ihre Tags angehängt - sie liegen in task_tags, `SELECT *`
 * allein liefert sie also nicht, und icsFieldsForTask baut CATEGORIES daraus (#586).
 * @param {Connection} conn
 */
export function reloadRow(conn, module, id) {
  const def = moduleDef(module);
  const row = conn.prepare(`SELECT * FROM ${def.table} WHERE id = ?`).get(id) ?? null;
  if (row && module === 'tasks') row.tags = loadTags(conn, row.id);
  return row;
}

/**
 * Hat sich die Zeile geändert, seit `sent` gelesen wurde (#1862)? Beide Seiten
 * kommen aus `reloadRow`, tragen ihre Tags also als Liste; der Feldvergleich
 * kennt sie nur als `tags_key`.
 */
export function changedSince(module, sent, now) {
  const keyed = (row) => (module === 'tasks' ? { ...row, tags_key: tagsKey(row.tags || []) } : row);
  return mirroredFieldsChanged(module, keyed(sent), keyed(now));
}

/**
 * Schliesst eine hinausgegangene Änderung ab - gegen den Stand von JETZT.
 *
 * Zwischen dem Nachladen vor dem PUT und hier liegt die Anfrage. Trifft in der
 * Zeit eine zweite Bearbeitung ein, steht outbound_dirty schon (wieder) auf 1,
 * und ein pauschales Zurücksetzen löschte genau diese Vormerkung: oben läge
 * die erste Bearbeitung, und der nächste Abruf ersetzte die zweite durch sie.
 * Erledigt ist nur, was hinausging - dasselbe wie `settleOutbound` bei den
 * Terminen. Synchron: zwischen dem Nachladen und dem Schreiben liegt kein await.
 * @param {Connection} conn
 */
export function settleOutbound(conn, module, sent) {
  const now = reloadRow(conn, module, sent.id);
  if (!now) return; // inzwischen gelöscht - der Tombstone der Route übernimmt
  if (!changedSince(module, sent, now)) {
    clearOutbound(conn, module, sent.id);
    return;
  }
  const def = moduleDef(module);
  conn.prepare(
    `UPDATE ${def.table} SET outbound_dirty = 1, outbound_attempts = 0 WHERE id = ?`
  ).run(sent.id);
}

// --------------------------------------------------------
// Vormerkung: Anlegen (#695)
// --------------------------------------------------------

/** Art eines Eintrags im UID-Namensraum (`server/utils/own-uid.js`). */
export function uidKind(module) {
  return module === 'shopping' ? 'item' : 'task';
}

/**
 * UID einer in Yuvomi entstandenen Aufgabe oder eines Einkaufsartikels.
 *
 * Aus der Zeilen-Id UND der Kennung dieser Installation abgeleitet, nicht
 * zufällig je Versuch: die UID einer Zeile ist immer dieselbe. Kam ein PUT auf
 * dem Server an, seine Antwort aber nicht hier, trifft der nächste Versuch
 * deshalb auf das eigene Objekt - der Server meldet 412, und `uploadNewTodo`
 * übernimmt es, statt ein zweites anzulegen. Die Installationskennung macht
 * dieses 412 eindeutig: ohne sie konnte an der Adresse auch der Eintrag einer
 * anderen Installation mit derselben Zeilen-Id liegen.
 *
 * Schon gespiegelte Zeilen behalten ihre UID nach dem alten Muster
 * (`yuvomi-task-<id>@yuvomi.local`); umbenannt wird nichts.
 * @param {Connection} conn
 */
export function todoUidFor(conn, module, id) {
  return ownUid(uidKind(module), id, conn);
}

/**
 * Macht eine lokale Zeile zum Spiegel ihres eigenen, schon auf dem Server
 * liegenden Uploads - der Inbound-Weg der Übernahme. Der Abruf sieht ein Objekt
 * mit der UID dieser Installation, dessen Zeile noch lokal ist: der PUT kam an,
 * die Antwort nicht. Ohne das legte der Abruf eine ZWEITE Zeile an.
 *
 * DIE UID KOMMT VOM SERVER UND IST KEIN AUSWEIS. Die Installationskennung
 * steht in jeder UID auf jedem Server, mit dem je synchronisiert wurde; wer
 * auf eine Collection schreiben darf, kann ein Objekt mit einer UID im Muster
 * dieser Installation und einer beliebigen Zeilen-Id hinlegen. Übernähme der
 * Abruf daraufhin einfach "die lokale Zeile mit dieser Id", würde eine fremde
 * Zeile - die private Aufgabe eines anderen Mitglieds, eine ohne jedes Ziel,
 * eine für ein anderes Konto - an dieses Konto gebunden, als geändert
 * vorgemerkt, und ihr Inhalt ginge mit dem nächsten Outbound auf diesen Server.
 *
 * Die UID benennt deshalb nur, WELCHE Zeile gemeint sein könnte. Ob sie
 * übernommen wird, entscheidet allein der lokale Stand: die Zeile muss genau
 * JETZT auf ihren Upload in genau DIESE Liste dieses Kontos warten - dieselbe
 * Auswahl, aus der der Upload selbst seine Zeilen nimmt (`pendingCreations`,
 * `pendingShoppingCreations`). Dann erfährt der Server nichts, was er nicht
 * ohnehin im selben Lauf per PUT bekäme. Alles andere bleibt ein gewöhnlicher
 * Import als neue Zeile; eine bestehende wird nicht angefasst.
 *
 * Endzustand wie nach dem 412 in `uploadNewTodo`: gespiegelt und als geändert
 * vorgemerkt, damit der lokale Stand hinaufgeht - über den Inhalt auf dem
 * Server wird nicht geraten, und er überschreibt hier nichts (Sichtbarkeit,
 * Zuweisung und alle Felder bleiben die lokalen).
 *
 * @param {Connection} conn
 * @param {string} module
 * @param {string} uid          UID aus dem Serverobjekt
 * @param {number} accountId    Konto, dessen Liste gerade abgerufen wird
 * @param {string} objectUrl    Adresse des Objekts laut Server
 * @param {{listUrl: string, targetListId?: number|null}} where
 *        die Liste, in der das Objekt liegt, und (Einkauf) die ihr zugeordnete
 *        Yuvomi-Liste
 * @returns {boolean} true, wenn eine Zeile übernommen wurde
 */
export function adoptOwnUpload(conn, module, uid, accountId, objectUrl, { listUrl, targetListId = null } = {}) {
  const def = moduleDef(module);
  const rowId = ownUploadRowId(uid, uidKind(module), conn);
  if (!rowId || !objectUrl || !listUrl) return false;
  // Exakt die UID, die wir für diese Zeile erzeugen würden.
  if (uid !== todoUidFor(conn, module, rowId)) return false;
  // Das Objekt liegt in der Liste, die gerade abgerufen wird - nicht an einer
  // Adresse, die der Server frei gewählt hat.
  if (!sameCollection(collectionUrlOf(objectUrl) || '', listUrl)) return false;

  const waitingHere = module === 'shopping'
    ? !!targetListId && pendingShoppingCreations(conn, targetListId, accountId).some((row) => row.id === rowId)
    : pendingCreations(conn, accountId, module).some(
      (row) => row.id === rowId && sameCollection(row.target_caldav_list_url, listUrl)
    );
  if (!waitingHere) return false;

  // Das Ziel einer Aufgabe fällt im selben Schreibvorgang (wie `bookTodoUpload`).
  const adopted = conn.prepare(`
    UPDATE ${def.table}
       SET external_source     = 'caldav',
           external_uid        = ?,
           external_account_id = ?,
           external_object_url = ?,${module === 'tasks' ? `
           target_caldav_account_id = NULL,
           target_caldav_list_url   = NULL,` : ''}
           outbound_dirty      = 1,
           outbound_attempts   = 0,
           -- Der Abruf hat das Objekt gerade gefunden (#1839).
           seen_on_server      = 1
     WHERE id = ? AND external_source = 'local'
  `).run(uid, accountId, objectUrl, rowId).changes > 0;
  if (adopted) {
    keepOwnUpload(conn, module, uid, objectUrl);
    // Übernommen ist gebucht: die Notiz des Uploads fällt (#1882).
    settleUploadAttempt(conn, { source: 'caldav', accountId, kind: uidKind(module), rowId, collectionUrl: listUrl });
    log.info(`Adopted the earlier upload of ${def.table} row ${rowId} (${uid}).`);
  }
  return adopted;
}

/**
 * Vollständiges VTODO-Objekt für einen Eintrag, den es auf dem Server noch nicht
 * gibt. Gebaut wird ein Gerüst mit UID und DTSTAMP, das anschließend durch
 * denselben Patcher läuft wie jede spätere Änderung - so gibt es genau EINE
 * Stelle, die Yuvomi-Felder in VTODO-Properties übersetzt. Eine zweite
 * Serialisierung neben icsFieldsForTask wäre die Sorte Doppelung, die
 * auseinanderläuft, sobald ein Feld dazukommt.
 * @param {Connection} conn
 */
export function buildTodoICS(conn, module, row, uid) {
  const def = moduleDef(module);
  const skeleton = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Yuvomi//CalDAV Sync//EN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    `DTSTAMP:${utcStamp()}`,
    'END:VTODO',
    'END:VCALENDAR',
  ].join('\r\n');

  return patchICSTodo(skeleton, uid, def.icsFields(row, false, householdTimeZone(conn)));
}

/**
 * Einträge, die hier entstanden sind und auf ihren ersten Upload warten.
 *
 * Unteraufgaben bleiben ausgenommen: sie sind Punkte einer Checkliste, und als
 * eigenständige VTODOs stünden sie auf dem Server gleichrangig neben ihrer
 * Elternaufgabe - der Zusammenhang, der sie überhaupt zu Unteraufgaben macht,
 * ginge dabei verloren. VTODO kennt zwar RELATED-TO, aber der Inbound wertet es
 * nicht aus; die Rundreise würde sie also als lose Aufgaben zurückbringen.
 * @param {Connection} conn
 */
export function pendingCreations(conn, accountId, module = 'tasks', id = null) {
  const def = moduleDef(module);
  if (module !== 'tasks') return [];
  // Mit `id` dieselbe Frage für EINE Zeile: die Upload-Schleife stellt sie
  // frisch, wenn die Zeile an der Reihe ist (#1881) - durch dieselbe Auswahl.
  return withoutOwnRemoval(conn, module, accountId, conn.prepare(`
    SELECT * FROM ${def.table}
     WHERE external_source          = 'local'
       AND target_caldav_account_id = ?
       AND target_caldav_list_url IS NOT NULL
       AND parent_task_id IS NULL
       AND (? IS NULL OR id = ?)
     ORDER BY id
  `).all(accountId, id, id));
}

/**
 * Nimmt die Zeilen heraus, deren EIGENES Objekt in diesem Konto noch entfernt
 * werden soll (#1881).
 *
 * Das gibt es, seit ein Zielwechsel während des Uploads das gerade angelegte
 * Objekt zum Löschen vormerkt und die Zeile lokal lässt: Zeile und Auftrag
 * tragen dann dieselbe UID. Ginge die Zeile in der Zeit wieder hinauf, träfe
 * sie in derselben Liste auf genau dieses Objekt, übernähme es (412), und der
 * wartende Auftrag nähme es ihr danach weg; in einer anderen Liste des Kontos
 * stünde die UID zweimal, und der Auftrag kennt keine Liste, nur das Konto
 * (der Abruf verdeckt die UID kontoweit). Also erst fort, dann neu: der
 * Auftrag läuft in jedem Durchgang VOR den Uploads, im Regelfall wartet die
 * Zeile keinen Lauf. Gibt der Auftrag auf, ist sie wieder frei.
 * @param {Connection} conn
 */
function withoutOwnRemoval(conn, module, accountId, rows) {
  if (!rows.length) return rows;
  const removing = pendingDeletionUids(conn, accountId, module);
  if (!removing.size) return rows;
  return rows.filter((row) => !removing.has(todoUidFor(conn, module, row.id)));
}

/** Zwei Schreibweisen derselben Collection-URL: mit und ohne Schlussstrich. */
export function sameCollection(a, b) {
  return String(a).replace(/\/+$/, '') === String(b).replace(/\/+$/, '');
}

/**
 * Das Ziel, das die Folgeinstanz einer Serie von ihrer Vorgängerin erbt (#1515),
 * oder null.
 *
 * Eine hier angelegte Aufgabe trägt ihr Ziel nur bis zum Upload in den
 * Zielspalten - processPendingCreations räumt sie danach ab, und ab da steht die
 * Liste nur noch in der Objekt-URL des Spiegels. Das ist der Regelfall, denn der
 * Sofortversuch läuft direkt nach dem Anlegen. Wer nur die Zielspalten
 * weitergäbe, deckte also bloß den Fall ab, dass die Serie abgehakt wird, bevor
 * sie oben ist; die Folgeinstanz einer hochgeladenen Serie bliebe lokal.
 *
 * Einen Spiegel zählt nur mit, wer hier entstanden ist: seine UID ist eine aus
 * dem eigenen Namensraum für genau diese Zeile (altes oder neues Muster). Ein vom Server geholter Eintrag bleibt, wie er war - seine Liste
 * gehört einem anderen Programm, und Yuvomi hat nie zugesagt, dort Einträge
 * anzulegen.
 *
 * Geprüft wird gegen die Auswahltabelle wie beim Anlegen (resolveTaskSyncTarget):
 * ist die Liste inzwischen abgewählt oder das Konto weg, bleibt die
 * Folgeinstanz lokal - derselbe Ausgang, den processPendingCreations einer
 * wartenden Aufgabe mit verschwundener Liste gibt.
 *
 * @param {Connection} conn
 * @returns {{accountId: number, listUrl: string}|null}
 */
function recurrenceFollowupTarget(conn, task) {
  if (!task || task.parent_task_id) return null;
  let accountId = null;
  let listUrl   = null;
  if (task.external_source === 'local') {
    accountId = task.target_caldav_account_id;
    listUrl   = task.target_caldav_list_url;
  } else if (isMirrored(conn, task) && isOwnUidOfRow(task.external_uid, 'task', task.id)) {
    accountId = task.external_account_id;
    listUrl   = collectionUrlOf(task.external_object_url);
  }
  // Die Schreibweise der Auswahltabelle zurückgeben, nicht die abgeleitete:
  // taskListsOf schlägt die Liste später genau unter diesem Schlüssel nach.
  return selectedTaskList(conn, accountId, listUrl);
}

/**
 * Die Liste, in der eine Zeile liegt, so wie die Auswahltabelle sie schreibt -
 * oder null, wenn sie keine eingeschaltete Aufgabenliste des Kontos ist.
 * @param {Connection} conn
 */
function selectedTaskList(conn, accountId, listUrl) {
  if (!accountId || !listUrl) return null;
  const match = conn.prepare(`
    SELECT list_url FROM caldav_reminder_selection
     WHERE account_id = ? AND enabled = 1 AND target_module = 'tasks'
  `).all(accountId).map((r) => r.list_url).find((url) => sameCollection(url, listUrl));
  return match ? { accountId, listUrl: match } : null;
}

/**
 * Haelt diese Folgeinstanz den Master einer fremden Serie, den sie beim
 * Abhaken ihrer Vorgaengerin uebernommen hat (#2506)? Erkennbar ohne eigene
 * Spalte: eine Folgeinstanz ist sonst immer lokal oder Spiegel ihrer EIGENEN
 * UID. Bewusst ohne Blick auf `external_rrule`: hat die andere App die
 * Wiederholung inzwischen weggenommen, ist das Objekt trotzdem ihres, und
 * das Zuruecknehmen darf es nicht loeschen.
 * @param {Connection} conn
 */
export function holdsForeignMaster(conn, row) {
  return isMirrored(conn, row) && !isOwnUidOfRow(row.external_uid, 'task', row.id);
}

/**
 * Das Abhaken einer fremden Serie, wie die besitzende App es tut (#2506).
 *
 * iOS Erinnerungen legt beim Abhaken eine erledigte Kopie mit neuer UID ab und
 * rueckt DUE des Masters auf das naechste Vorkommen; Tasks.org rueckt den
 * Master ebenso weiter. Gemeinsam ist beiden: der Master mit der RRULE wird nie
 * COMPLETED, solange es ein naechstes Vorkommen gibt. In Yuvomis Zeilenmodell
 * (eine Zeile je Vorkommen) heisst das: die Folgeinstanz UEBERNIMMT den Master -
 * UID, Objekt-URL, Konto und die fremde Regel -, und ihr Push rueckt dort DUE
 * vor, setzt NEEDS-ACTION und laesst die RRULE stehen (`keepsForeignRule`).
 *
 * Die erledigte Zeile wird eine hier angelegte Aufgabe mit der Liste des
 * Masters als Ziel: sie geht mit ihrer eigenen UID als erledigte Kopie ohne
 * RRULE hinauf (`processPendingCreations`, `vtodoRecurrence` schreibt an einer
 * erledigten Aufgabe keine Regel). Verlauf und Punkte bleiben an ihr, und kein
 * Abruf kann sie mehr ueber den Master zuruecknehmen - der gehoert jetzt der
 * Folgeinstanz. Ist die Liste nicht mehr ausgewaehlt, bleibt die Kopie lokal.
 *
 * Erwartet die schon erledigte Zeile und die eben angelegte Folgeinstanz, in
 * der Transaktion des Spawns.
 *
 * @param {Connection} conn
 * @returns {boolean} true, wenn uebergeben wurde (der Push steht dann an)
 */
function handOverForeignSeries(conn, done, followupId) {
  if (!continuesForeignSeries(done) || !isMirrored(conn, done)) return false;
  if (isOwnUidOfRow(done.external_uid, 'task', done.id)) return false;
  const target = selectedTaskList(conn, done.external_account_id, collectionUrlOf(done.external_object_url));
  conn.prepare(`
    UPDATE tasks
       SET external_source = 'local', external_uid = NULL, external_account_id = NULL,
           external_object_url = NULL, external_rrule = NULL,
           outbound_dirty = 0, outbound_attempts = 0, seen_on_server = 0,
           target_caldav_account_id = ?, target_caldav_list_url = ?
     WHERE id = ?
  `).run(target?.accountId ?? null, target?.listUrl ?? null, done.id);
  conn.prepare(`
    UPDATE tasks
       SET external_source = 'caldav', external_uid = ?, external_account_id = ?,
           external_object_url = ?, external_rrule = ?, seen_on_server = ?,
           outbound_dirty = 1, outbound_attempts = 0,
           target_caldav_account_id = NULL, target_caldav_list_url = NULL
     WHERE id = ?
  `).run(done.external_uid, done.external_account_id, done.external_object_url,
    done.external_rrule, done.seen_on_server ?? 0, followupId);
  return true;
}

/**
 * Der Rueckweg (#650): ein zurueckgenommenes Abhaken gibt den Master der
 * fremden Serie an die Zeile zurueck, die ihn vorher hielt (#2506).
 *
 * `origin` ist die eben wieder geoeffnete Zeile, `followup` ihre unangetastete
 * Folgeinstanz, die gleich verschwindet. Liegt die erledigte Kopie schon oben,
 * wird sie zum Loeschen vorgemerkt; wartet sie noch auf den Upload, faellt nur
 * das Ziel. Danach ist `origin` wieder Spiegel des Masters und vorgemerkt: ihr
 * Push setzt DUE zurueck und laesst die Serie offen.
 *
 * Muss VOR dem Loeschen der Folgeinstanz gerufen werden, die Zeile kommt ganz.
 *
 * @param {Connection} conn
 * @returns {boolean} true, wenn zurueckgegeben wurde
 */
function takeBackForeignSeries(conn, origin, followup) {
  if (!origin || !holdsForeignMaster(conn, followup)) return false;
  if (isMirrored(conn, origin) && isOwnUidOfRow(origin.external_uid, 'task', origin.id)) {
    queueTodoDeletion(conn, 'tasks', origin);
  }
  // Die Wiederholung kommt mit, wie die Folgeinstanz sie JETZT traegt (Review
  // auf #2543): hat die andere App die Regel inzwischen weggenommen oder
  // geaendert, hat der Abruf das dort eingetragen. Behielte `origin` ihren
  // Stand vom Abhaken, schriebe ihr Push die alte Regel samt Marke zurueck.
  conn.prepare(`
    UPDATE tasks
       SET external_source = 'caldav', external_uid = ?, external_account_id = ?,
           external_object_url = ?, external_rrule = ?, seen_on_server = ?,
           is_recurring = ?, recurrence_rule = ?,
           outbound_dirty = 1, outbound_attempts = 0,
           target_caldav_account_id = NULL, target_caldav_list_url = NULL
     WHERE id = ?
  `).run(followup.external_uid, followup.external_account_id, followup.external_object_url,
    followup.external_rrule, followup.seen_on_server ?? 0,
    followup.is_recurring ? 1 : 0, followup.recurrence_rule ?? null, origin.id);
  return true;
}

/**
 * Einkaufsartikel einer gespiegelten Liste, die es auf dem Server noch nicht gibt.
 *
 * `external_source = 'local'` ist der Spalten-Default, trennt also genau die
 * hier angelegten Artikel von den vom Server geholten Spiegeln.
 *
 * @param {number} listId
 * @param {number|null} [accountId] das Konto, das hochladen würde
 */
/**
 * Wie viele Einträge warten auf ihren Upload in diese Liste (#1840)? Für eine
 * Aufgabenliste die Aufgaben mit ihr als Ziel, für eine Einkaufszuordnung die
 * lokalen Artikel der zugeordneten Liste. Die Einstellungen nennen die Zahl
 * neben einer Liste, die keine neuen Einträge annimmt.
 * @param {Connection} conn
 */
export function countWaitingTodoUploads(conn, accountId, listUrl) {
  const sel = conn.prepare(`
    SELECT target_module, target_list_id, enabled FROM caldav_reminder_selection
     WHERE account_id = ? AND list_url = ?
  `).get(accountId, listUrl);
  if (!sel) return 0;
  if (sel.target_module === 'shopping') {
    if (!sel.enabled || !sel.target_list_id) return 0;
    return conn.prepare(`
      SELECT COUNT(*) AS n FROM shopping_items WHERE external_source = 'local' AND list_id = ?
    `).get(sel.target_list_id).n;
  }
  return conn.prepare(`
    SELECT COUNT(*) AS n FROM tasks
     WHERE external_source = 'local' AND target_caldav_account_id = ?
       AND target_caldav_list_url = ? AND parent_task_id IS NULL
  `).get(accountId, listUrl).n;
}

/** @param {Connection} conn */
export function pendingShoppingCreations(conn, listId, accountId = null) {
  const rows = conn.prepare(`
    SELECT * FROM shopping_items
     WHERE external_source = 'local'
       AND list_id         = ?
     ORDER BY id
  `).all(listId);
  // Mit Konto: ohne die Artikel, deren eigenes Objekt dort noch entfernt
  // werden soll (`withoutOwnRemoval`). Wer nur zählt, ob überhaupt etwas
  // wartet, fragt ohne.
  return accountId == null ? rows : withoutOwnRemoval(conn, 'shopping', accountId, rows);
}

/**
 * Konten, unter denen ein hier angelegter Einkaufsartikel auf seinen Upload
 * wartet (#831). Anders als eine Aufgabe merkt sich ein Artikel kein Ziel - die
 * offene Arbeit ist deshalb nur über die Listenzuordnung sichtbar.
 *
 * Ein Lesefehler heisst hier "keine" (#3181): gefragt wird nur für den
 * Sofortversuch, der volle Lauf lädt ohne diese Liste hoch. Die Antwort
 * verschiebt Arbeit, sie ändert keine Daten; ein Wurf hielte auch das Senden
 * der Löschungen und Änderungen aller Konten auf.
 * @param {Connection} conn
 */
export function accountsWithPendingShoppingCreations(conn) {
  try {
    return conn.prepare(`
      SELECT DISTINCT sel.account_id AS account_id
        FROM caldav_reminder_selection sel
        JOIN shopping_items i ON i.list_id = sel.target_list_id
       WHERE sel.enabled = 1
         AND sel.target_module = 'shopping'
         AND sel.target_list_id IS NOT NULL
         AND i.external_source = 'local'
    `).all().map((r) => r.account_id).filter(Boolean);
  } catch (err) {
    log.warn(`Pending shopping creations are not readable (${err.message}); the immediate attempt skips them.`);
    return [];
  }
}

/**
 * Konten mit wartenden Uploads. Ein Lesefehler heisst "keine", aus demselben
 * Grund wie bei accountsWithPendingShoppingCreations (#3181).
 * @param {Connection} conn
 */
export function accountsWithPendingCreations(conn) {
  try {
    return conn.prepare(`
      SELECT DISTINCT target_caldav_account_id AS account_id FROM tasks
       WHERE external_source = 'local' AND target_caldav_account_id IS NOT NULL
    `).all().map((r) => r.account_id).filter(Boolean);
  } catch (err) {
    log.warn(`Pending creations are not readable (${err.message}); the immediate attempt skips them.`);
    return [];
  }
}

/**
 * Ein unerreichbares Ziel abräumen - genau das Ziel, das `task` trägt (#1881).
 * Steht an der Zeile inzwischen ein anderes, bleibt es: der Aufrufer hat über
 * das gelesene geurteilt, nicht über das, was danach gewählt wurde. Nach einem
 * geglückten Upload räumt die Buchung selbst ab (`bookTodoUpload`).
 * @param {Connection} conn
 */
export function clearCreationTarget(conn, task) {
  conn.prepare(`
    UPDATE tasks SET target_caldav_account_id = NULL, target_caldav_list_url = NULL
     WHERE id = ? AND target_caldav_account_id IS ? AND target_caldav_list_url IS ?
  `).run(task.id, task.target_caldav_account_id ?? null, task.target_caldav_list_url ?? null);
}

/**
 * Einen lokalen Eintrag auf dem Server anlegen und die Zeile zum Spiegel machen.
 *
 * Gemeinsamer Kern beider Anlege-Wege: Aufgaben tragen ihr Ziel selbst, ein
 * Einkaufsartikel erbt es von der Listenzuordnung (siehe unten). Was danach
 * passiert, ist identisch - deshalb steht es hier nur einmal.
 *
 * Die Objekt-URL wird gleich festgehalten: ohne sie wäre der frisch
 * hochgeladene Eintrag für Änderungen und Löschungen unerreichbar, bis der
 * nächste Inbound-Lauf ihn wiederfindet (dieselbe Lehre wie bei den Terminen,
 * #593).
 *
 * @param {Connection} conn
 * @returns {Promise<'mirrored'|'deleted'|'released'|'unchanged'|null>} wie
 *   `bookTodoUpload`; null, wenn sich kein VTODO bauen ließ
 */
export async function uploadNewTodo(conn, client, collection, module, row, accountId) {
  const def = moduleDef(module);
  const uid = todoUidFor(conn, module, row.id);
  const ics = buildTodoICS(conn, module, row, uid);
  if (!ics) return null;

  const objectUrl = `${String(collection.url).replace(/\/?$/, '/')}${uid}.ics`;
  // VOR der Anfrage notiert (#1882, `caldav-upload-attempts.js`): geht die
  // Antwort verloren, belegt die Notiz, dass von dieser Zeile etwas an diesem
  // Platz liegen kann. Sie fällt mit der Buchung unten. Synchron, unmittelbar
  // vor der Anfrage.
  const place = { source: 'caldav', accountId, kind: uidKind(module), rowId: row.id, collectionUrl: collection.url };
  noteUploadAttempt(conn, { ...place, uid, objectUrl });
  // Der Name ist vergeben (412) und das Objekt trägt unsere UID: ein früherer
  // PUT kam an, seine Antwort nicht. Übernehmen und den lokalen Stand als
  // Änderung vormerken, statt zu raten, was dort liegt.
  let adopted = false;
  try {
    await client.createCalendarObject({
      calendar:   collection,
      filename:   `${uid}.ics`,
      iCalString: ics,
    });
  } catch (err) {
    if (err?.status !== 412) throw err;
    // Die UID wird im Objekt GELESEN, nicht aus dem Dateinamen geschlossen;
    // liegt dort etwas anderes, bleibt es unangetastet und die Zeile lokal.
    // Gemerkt wird die eigene, berechnete Adresse, nicht eine vom Server genannte.
    if (!(await findObjectWithUid(client, collection.url, objectUrl, uid))) throw err;
    adopted = true;
    log.info(`${def.table} row ${row.id} is already on the server as ${uid}, adopting it.`);
  }

  return bookTodoUpload(conn, module, row, { uid, objectUrl, accountId, collectionUrl: collection.url, adopted });
}

/**
 * Wartet diese Zeile JETZT auf ihren Upload in genau diese Liste dieses Kontos
 * (#1881)? Dieselbe Frage, die die Upload-Schleifen vor der Anfrage stellen,
 * hier NACH ihr gestellt.
 *
 * Eine Aufgabe trägt ihr Ziel selbst. Ein Einkaufsartikel erbt es von der
 * Zuordnung seiner Yuvomi-Liste (`shoppingSelectionsOf`): er wartet hier,
 * solange die Liste, in der er JETZT liegt, dieser Server-Liste zugeordnet ist.
 * @param {Connection} conn
 */
export function waitsForUploadHere(conn, module, now, accountId, collectionUrl) {
  if (module === 'shopping') {
    return shoppingSelectionsOf(conn, accountId).some(
      (sel) => sel.targetListId === now.list_id && sameCollection(sel.listUrl, collectionUrl)
    );
  }
  return now.target_caldav_account_id === accountId
    && !!now.target_caldav_list_url
    && sameCollection(now.target_caldav_list_url, collectionUrl)
    && !now.parent_task_id;
}

/**
 * Bucht das Ergebnis eines Uploads - gegen den Stand von JETZT (#1862, #1881):
 * zwischen `sent` und hier lag die Anfrage, und in der Zeit lief die App
 * weiter.
 *
 *   - Die Zeile ist weg: für eine lokale Zeile merkt die Löschroute nichts
 *     vor, das Objekt läge also für immer oben, und der nächste Abruf holte
 *     den gelöschten Eintrag als neue Zeile zurück. Das gerade angelegte
 *     Objekt wird zum Löschen vorgemerkt.
 *   - Die Zeile ist nicht mehr lokal: nichts wird überschrieben.
 *   - Die Zeile wartet nicht mehr auf DIESEN Upload (`waitsForUploadHere`):
 *     ihr Ziel wurde gewechselt oder zurückgenommen, oder der Artikel liegt in
 *     einer anderen Liste.
 *     Einen Umzug zwischen Listen gibt es bewusst nicht -
 *     das gerade angelegte Objekt wird zum Löschen vorgemerkt, die Zeile
 *     bleibt lokal und behält, was jetzt an ihr steht. Hat sie ein neues Ziel,
 *     geht sie dorthin, sobald das alte Objekt fort ist (`withoutOwnRemoval`).
 *   - Die Liste führt jetzt das andere Modul (#3111): das Objekt gehört ihr wie
 *     alle anderen darin, und das andere Modul liest es. Die Zeile wird gelöst
 *     wie ihre Nachbarn (`detachListRows`): sie behält UID und Adresse, hat
 *     kein Konto und kein Ziel mehr. Gelöscht wird nichts.
 *   - Die Zeile wurde bearbeitet: oben liegt der Stand davor. Sie wird Spiegel
 *     UND als geändert vorgemerkt, sonst überschriebe der nächste Abruf die
 *     Bearbeitung mit dem alten Stand.
 *
 * Das Ziel einer Aufgabe fällt IM SELBEN Schreibvorgang, der sie zum Spiegel
 * macht, und nur dort. Vorher räumte es der Aufrufer nach jedem geglückten
 * Upload ab - auch das Ziel, das während der Anfrage gerade erst gewählt
 * worden war.
 *
 * Synchron: zwischen dem Nachladen und dem Schreiben liegt kein await, und
 * jeder Ausgang ist EIN Schreibvorgang.
 *
 * Mit jeder Buchung fällt die Notiz des Uploads (#1882). Bei `unchanged`
 * bleibt sie stehen - über das Objekt wurde nichts entschieden, das tut
 * `releaseLeftoverTodoUploads` am Stand der Zeile.
 *
 * @param {Connection} conn
 * @returns {'mirrored'|'deleted'|'released'|'unchanged'}
 */
function bookTodoUpload(conn, module, sent, { uid, objectUrl, accountId, collectionUrl, adopted = false }) {
  const def = moduleDef(module);
  const booked = () => settleUploadAttempt(conn, {
    source: 'caldav', accountId, kind: uidKind(module), rowId: sent.id, collectionUrl,
  });
  const queueRemoval = () => {
    conn.prepare(`
      INSERT INTO caldav_todo_pending_deletions (account_id, module, uid, object_url)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id, module, uid)
        DO UPDATE SET object_url = COALESCE(excluded.object_url, object_url)
    `).run(accountId, module, uid, objectUrl);
    booked();
  };

  const now = reloadRow(conn, module, sent.id);
  if (!now) {
    queueRemoval();
    log.info(`${def.table} row ${sent.id} was deleted while its upload was in flight, queued the deletion of ${uid}.`);
    return 'deleted';
  }
  if (now.external_source !== 'local') return 'unchanged';
  // Ein Artikel erbt sein Ziel von der Zuordnung, und die ist mit dem Wechsel weg: gefragt ist seine Liste.
  const stillMeantHere = module === 'shopping'
    ? now.list_id === sent.list_id
    : waitsForUploadHere(conn, module, now, accountId, collectionUrl);
  if (stillMeantHere && !listStillServes(conn, module, accountId, collectionUrl)) {
    conn.prepare(`
      UPDATE ${def.table}
         SET external_source     = 'caldav',
             external_uid        = ?,
             external_account_id = NULL,
             external_object_url = ?,${module === 'tasks' ? `
             target_caldav_account_id = NULL,
             target_caldav_list_url   = NULL,` : ''}
             outbound_dirty      = 0,
             outbound_attempts   = 0
       WHERE id = ? AND external_source = 'local'
    `).run(uid, objectUrl, sent.id);
    booked();
    log.info(`The list of ${def.table} row ${sent.id} went to the other module while its upload was in flight, the row stays here without an account.`);
    return 'released';
  }
  if (!waitsForUploadHere(conn, module, now, accountId, collectionUrl)) {
    queueRemoval();
    log.info(`The target of ${def.table} row ${sent.id} was changed while its upload was in flight, queued the deletion of ${uid}.`);
    return 'released';
  }
  const edited = changedSince(module, sent, now);

  const mirrored = conn.prepare(`
    UPDATE ${def.table}
       SET external_source     = 'caldav',
           external_uid        = ?,
           external_account_id = ?,
           external_object_url = ?,${module === 'tasks' ? `
           target_caldav_account_id = NULL,
           target_caldav_list_url   = NULL,` : ''}
           outbound_dirty      = ?,
           outbound_attempts   = 0,
           -- Ein Upload belegt nichts (#1839): gesehen setzt nur der Abruf.
           seen_on_server      = 0
     WHERE id = ? AND external_source = 'local'
  `).run(uid, accountId, objectUrl, adopted || edited ? 1 : 0, sent.id).changes > 0;
  if (!mirrored) return 'unchanged';
  keepOwnUpload(conn, module, uid, objectUrl);
  booked();
  return 'mirrored';
}

/**
 * Das Objekt eines eigenen Uploads an dieser Adresse ist ab jetzt gewollt
 * (#1881): Löschaufträge für genau diese UID an genau dieser Adresse fallen,
 * über alle Konten.
 *
 * Im selben Konto kommt es dazu nicht (`withoutOwnRemoval` lässt die Zeile
 * warten). Führen aber zwei Konten dieselbe Liste und wechselt das Ziel
 * während des Uploads von A auf B, trifft der Upload über B auf das Objekt von
 * eben, übernimmt es - und der Auftrag von A löschte es ihm sonst weg. Die UID
 * ist die dieser Installation für diese eine Zeile; ein Auftrag für sie stammt
 * immer aus einem früheren Upload derselben Zeile.
 * @param {Connection} conn
 */
export function keepOwnUpload(conn, module, uid, objectUrl) {
  // Die Liste entscheidet, nicht die Schreibweise der Adresse: der Abruf nennt
  // sie, wie der Server sie schreibt (`@` als `%40`), der Auftrag trägt die
  // selbst berechnete.
  const list = collectionUrlOf(objectUrl);
  if (!list) return;
  const waiting = conn.prepare(
    'SELECT id, object_url FROM caldav_todo_pending_deletions WHERE module = ? AND uid = ?'
  ).all(module, uid);
  for (const row of waiting) {
    const theirs = collectionUrlOf(row.object_url);
    if (theirs && sameCollection(theirs, list)) dropDeletion(conn, row.id);
  }
}

/**
 * Die für den Einkauf freigeschalteten Zuordnungen eines Kontos (#831).
 * Gegenstück zu taskListsOf: dort steht das Ziel am Eintrag, hier an der
 * Zuordnung. Bewusst ohne Netzzugriff, damit der Aufrufer erst prüfen kann, ob
 * überhaupt etwas wartet - der Listenabruf ist der teure Teil.
 * @param {Connection} conn
 */
export function shoppingSelectionsOf(conn, accountId) {
  return conn.prepare(`
    SELECT list_url, target_list_id FROM caldav_reminder_selection
     WHERE account_id = ? AND enabled = 1 AND target_module = 'shopping'
       AND target_list_id IS NOT NULL
  `).all(accountId).map((r) => ({ listUrl: r.list_url, targetListId: r.target_list_id }));
}

// --------------------------------------------------------
// Hüllen für die Routen (Strang 4S, Zwischenstand)
//
// Die Routen unter server/routes/tasks/ und server/routes/shopping/ rufen
// diese Einstiege noch ohne Verbindung: die tasks-Routen warten auf ihren
// eigenen Umbau, auf den shopping-Routen liegen offene PRs. Jede Hülle liest
// die Verbindung genau einmal und reicht sie an die gleichnamige Funktion
// oben weiter; die Fassade (caldav-todo-outbound.js) gibt sie unter dem alten
// Namen aus. Die Funktionen mit der Verbindung zuerst bleiben bis dahin
// unexportiert (knip: ein Export ohne Leser). Sobald die Routen db.get() an
// der Aufrufstelle reichen, fallen die Hüllen, und die Fassade exportiert
// wieder die Funktionen selbst.
// --------------------------------------------------------

/**
 * Hülle von `queueTodoDeletion` für die Routen.
 * @param {'tasks'|'shopping'} module
 * @param {any} row
 */
export function queueTodoDeletionForRoutes(module, row) {
  return queueTodoDeletion(db.get(), module, row);
}

/**
 * Hülle von `queueTodoDeletions` für die Routen.
 * @param {'tasks'|'shopping'} module
 * @param {any[]} rows
 */
export function queueTodoDeletionsForRoutes(module, rows) {
  return queueTodoDeletions(db.get(), module, rows);
}

/**
 * Hülle von `moveShoppingMirror` für die Routen.
 * @param {any} row
 * @param {number|null} targetListId
 * @param {number|null} [movedBy]
 */
export function moveShoppingMirrorForRoutes(row, targetListId, movedBy = null) {
  return moveShoppingMirror(db.get(), row, targetListId, movedBy);
}

/**
 * Hülle von `markTodoOutbound` für die Routen.
 * @param {'tasks'|'shopping'} module
 * @param {any} before
 * @param {any} after
 */
export function markTodoOutboundForRoutes(module, before, after) {
  return markTodoOutbound(db.get(), module, before, after);
}

/**
 * Hülle von `recurrenceFollowupTarget` für die Routen.
 * @param {any} task
 */
export function recurrenceFollowupTargetForRoutes(task) {
  return recurrenceFollowupTarget(db.get(), task);
}

/**
 * Hülle von `handOverForeignSeries` für die Routen.
 * @param {any} done
 * @param {number} followupId
 */
export function handOverForeignSeriesForRoutes(done, followupId) {
  return handOverForeignSeries(db.get(), done, followupId);
}

/**
 * Hülle von `takeBackForeignSeries` für die Routen.
 * @param {any} origin
 * @param {any} followup
 */
export function takeBackForeignSeriesForRoutes(origin, followup) {
  return takeBackForeignSeries(db.get(), origin, followup);
}
