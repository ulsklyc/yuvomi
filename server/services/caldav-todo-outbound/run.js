// --------------------------------------------------------
// Ausführung von Löschung und Änderung und der Sofortversuch nach einer Route
// (flushOutbound).
// Überblick und Schichtung: server/services/caldav-todo-outbound.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { davFailureAction, createRefusalStop } from '../calendar-outbound/policy.js';
import { patchICSTodo } from '../../utils/ics-patch.js';
import {
  createCalDAVClient, collectionUrlOf, sameObjectAddress, isOriginRefusal,
} from '../../utils/caldav-client.js';
import { householdTimeZone } from '../../utils/timezone.js';
import { runSerializedDb } from '../../utils/sync-lock.js';
import { hasCompleted } from './ics.js';
import { createTodoClient, MODULES, moduleDef } from './core.js';
import {
  pendingDeletions, dropDeletion, inUnselectedList, failDeletion, pendingUpdates, clearOutbound, failOutbound, reloadRow, settleOutbound, pendingCreations, pendingShoppingCreations, accountsWithPendingShoppingCreations, accountsWithPendingCreations, shoppingSelectionsOf, deletionStillQueued,
} from './queue.js';
import {
  releaseLeftoverTodoUploads, processPendingCreations, processPendingShoppingCreations,
} from './upload.js';
import {
  pendingShoppingMoves, accountsWithPendingShoppingMoves, processPendingShoppingMoves,
} from './carry.js';

const log = createLogger('CalDAV-Todo-Outbound');

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

// --------------------------------------------------------
// Ausführung
// --------------------------------------------------------

/**
 * Arbeitet vorgemerkte Löschungen ab.
 *
 * @param {Connection} conn
 * @param {object}  client       tsdav-Client
 * @param {number}  accountId
 * @param {string}  module
 * @param {Map}     objectIndex  UID → { url, etag, data }
 * @param {boolean} complete     true, wenn alle Listen dieses Kontos abgerufen
 *                               wurden. Nur dann ist "der Server führt das Objekt
 *                               nicht mehr" belegt und der Tombstone erledigt;
 *                               im Sofortversuch (nur einzelne Objekte geholt)
 *                               bleibt er sonst liegen.
 *
 * EIN AUFTRAG FÜR EINE ABGEWÄHLTE LISTE WARTET (#1884). Abschalten heisst
 * nicht aufräumen: solange die Liste abgewählt ist, geht dorthin kein DELETE,
 * weder im Lauf noch im Sofortversuch. Der Auftrag bleibt stehen, zählt keinen
 * Versuch und läuft, sobald die Liste wieder eingeschaltet ist; endgültig
 * fällt er, wenn es die Liste nicht mehr gibt (`dropDeletionsOfMissingLists`)
 * oder das Konto gelöscht wird. Führt der Abruf das Objekt inzwischen in einer
 * EINGESCHALTETEN Liste (auf einem anderen Gerät verschoben), wird es dort
 * gelöscht.
 *
 * `stop` (#1863): das Stoppsignal des Durchgangs (`createRefusalStop`). Nach
 * einer kontoweiten Absage geht keine weitere Anfrage an das Konto, die
 * Aufträge bleiben ohne Versuch. Der Aufrufer teilt es mit
 * `processPendingUpdates` und über die Module hinweg.
 * @returns {Promise<number>} erledigte Tombstones
 */
export async function processPendingDeletions(conn, client, accountId, module, objectIndex, complete = false, { stop = createRefusalStop() } = {}) {
  const rows = pendingDeletions(conn, accountId, module);
  if (rows.length === 0) return 0;

  let done = 0;
  for (const row of rows) {
    // Während der Anfrage davor gefallen (#3111).
    if (!deletionStillQueued(conn, row.id)) continue;
    const known = objectIndex.get(row.uid);
    let url     = row.object_url || known?.url || null;

    // Je Auftrag gelesen, unmittelbar vor seiner Anfrage.
    if (url && inUnselectedList(conn, accountId, url)) {
      if (!known?.url || inUnselectedList(conn, accountId, known.url)) continue;
      url = known.url;
    }

    if (!url) {
      if (complete) {
        log.info(`VTODO ${row.uid} is no longer on the server, dropping the pending deletion.`);
        dropDeletion(conn, row.id);
        done++;
      }
      continue;
    }

    // Nach einer kontoweiten Absage in diesem Durchgang: nichts senden (#1863).
    if (stop.blocks(collectionUrlOf(url))) continue;

    try {
      await client.deleteCalendarObject({ calendarObject: { url, etag: known?.etag } });
      dropDeletion(conn, row.id);
      done++;
    } catch (err) {
      // Die Adresse liegt nicht beim Konto (`createTodoClient`): gesendet
      // wurde nichts, also zählt kein Versuch. Der volle Lauf räumt ab - das
      // Konto führt das Objekt nicht -, der Sofortversuch lässt ihm den Auftrag.
      if (isOriginRefusal(err)) {
        if (complete) {
          log.warn(`The stored address of VTODO ${row.uid} is not on the server of its account, dropping the pending deletion.`);
          dropDeletion(conn, row.id);
          done++;
        } else {
          log.warn(`The stored address of VTODO ${row.uid} is not on the server of its account, leaving its deletion to the next sync run.`);
        }
        continue;
      }
      // Eine kontoweite Absage verbraucht keinen Versuch (#1863).
      const action = davFailureAction(err, row.attempts);
      if (action === 'settled') {
        dropDeletion(conn, row.id);
        done++;
        continue;
      }
      if (action === 'wait') {
        stop.trip(err, collectionUrlOf(url));
        failDeletion(conn, row.id, err, { counts: false });
        log.warn(`Remote deletion of VTODO ${row.uid} was refused for the whole account, it waits without using up an attempt:`, err.message);
        continue;
      }
      failDeletion(conn, row.id, err);
      if (action === 'give-up') {
        log.error(`Giving up on remote deletion of VTODO ${row.uid} after ${row.attempts + 1} attempt(s):`, err.message);
        dropDeletion(conn, row.id);
        done++;
        continue;
      }
      log.warn(`Remote deletion failed for VTODO ${row.uid} (attempt ${row.attempts + 1}):`, err.message);
    }
  }
  return done;
}

/**
 * Schiebt lokal bearbeitete Spiegel-Einträge zum Server. Geändert wird das
 * Originalobjekt, nicht ein neu gebautes: sonst verlöre die Aufgabe auf dem
 * Server alles, was Yuvomi nicht kennt (Alarme, Unterlisten, Beziehungen).
 * CATEGORIES gehört seit #586 nicht mehr dazu - die Tag-Liste ist vollständig
 * gespiegelt und wird deshalb bewusst verwaltet.
 *
 * @param {Connection} conn
 * @returns {Promise<number>} erfolgreich verarbeitete Einträge
 */
export async function processPendingUpdates(conn, client, accountId, module, objectIndex, { stop = createRefusalStop() } = {}) {
  const def  = moduleDef(module);
  const rows = pendingUpdates(conn, accountId, module);
  if (rows.length === 0) return 0;

  let done = 0;
  for (const row of rows) {
    const known = objectIndex.get(row.external_uid);
    const url   = row.external_object_url || known?.url || null;

    // Weder gespeichert noch im aktuellen Abruf: gehört zu einer Liste, die
    // dieser Lauf nicht angefasst hat. Nichts tun, nichts verwerfen.
    if (!url) continue;

    if (!known?.data) {
      log.warn(`No source object for ${def.table} row ${row.id} in this run, deferring its update.`);
      continue;
    }

    // Frisch nachladen: zwischen der Auswahl und hier liegt ein await, in dem
    // eine weitere Bearbeitung eingetroffen sein kann.
    const fresh = reloadRow(conn, module, row.id);
    if (!fresh) continue; // parallel gelöscht - der Tombstone-Pfad übernimmt
    // Hat die Zeile ihr Objekt inzwischen abgegeben (#2506: eine abgehakte
    // fremde Serie reicht den Master an die Folgeinstanz weiter), gehoert die
    // Vormerkung nicht mehr zu diesem Objekt. Gepatcht mit dem Stand der jetzt
    // lokalen, erledigten Zeile ginge COMPLETED ohne RRULE auf den fremden
    // Master (Review auf #2543). Die neue Halterin ist selbst vorgemerkt.
    if (fresh.external_source !== row.external_source || fresh.external_uid !== row.external_uid
      || fresh.external_account_id !== row.external_account_id) continue;

    const patched = patchICSTodo(
      known.data, row.external_uid, def.icsFields(fresh, hasCompleted(known.data), householdTimeZone(conn), known.data)
    );
    if (!patched) {
      log.warn(`VTODO ${row.external_uid} has no editable component in its calendar object, dropping its update.`);
      clearOutbound(conn, module, row.id);
      continue;
    }

    if (stop.blocks(collectionUrlOf(url))) continue;

    try {
      await client.updateCalendarObject({ calendarObject: { url, etag: known.etag, data: patched } });
      // Erledigt ist nur, was hinausging (#1862).
      settleOutbound(conn, module, fresh);
      done++;
    } catch (err) {
      // Gesendet wurde nichts (`createTodoClient`): kein Versuch, die
      // Bearbeitung bleibt vorgemerkt und der Inbound überschreibt sie nicht.
      if (isOriginRefusal(err)) {
        log.warn(`The stored address of VTODO ${row.external_uid} is not on the server of its account, its update waits.`);
        continue;
      }
      const action = davFailureAction(err, row.outbound_attempts);
      if (action === 'settled') {
        log.warn(`VTODO ${row.external_uid} no longer exists on the server, dropping its update.`);
        clearOutbound(conn, module, row.id);
        continue;
      }
      if (action === 'wait') {
        stop.trip(err, collectionUrlOf(url));
        log.warn(`Outbound update of "${def.labelOf(row)}" was refused for the whole account, it waits without using up an attempt:`, err.message);
        continue;
      }
      if (action === 'give-up') {
        log.error(`Giving up on the outbound update of "${def.labelOf(row)}" after ${row.outbound_attempts + 1} attempt(s):`, err.message);
        clearOutbound(conn, module, row.id);
        continue;
      }
      failOutbound(conn, module, row.id);
      log.warn(`Outbound update failed for "${def.labelOf(row)}" (attempt ${row.outbound_attempts + 1}):`, err.message);
    }
  }
  return done;
}

// --------------------------------------------------------
// Sofortversuch (Fassade für die Route)
// --------------------------------------------------------

/**
 * Konten mit offener ausgehender Arbeit, samt Modul.
 * @param {Connection} conn
 */
function accountsWithPendingWork(conn) {
  const buckets = new Map();
  const add = (accountId, module) => {
    if (!accountId) return;
    if (!buckets.has(accountId)) buckets.set(accountId, new Set());
    buckets.get(accountId).add(module);
  };

  // Ein Auftrag, der auf eine abgewählte Liste wartet (#1884), ist keine
  // Arbeit für den Sofortversuch: sonst baute jede Bearbeitung einen Client
  // für ein Konto auf, an das nichts geht.
  for (const row of conn.prepare(
    'SELECT account_id, module, object_url FROM caldav_todo_pending_deletions'
  ).all()) {
    if (row.object_url && inUnselectedList(conn, row.account_id, row.object_url)) continue;
    add(row.account_id, row.module);
  }
  for (const [module, def] of Object.entries(MODULES)) {
    for (const row of conn.prepare(`
      SELECT DISTINCT external_account_id AS account_id FROM ${def.table}
      WHERE outbound_dirty = 1 AND external_source = 'caldav'
    `).all()) {
      add(row.account_id, module);
    }
  }
  for (const accountId of accountsWithPendingCreations(conn)) add(accountId, 'tasks');
  for (const accountId of accountsWithPendingShoppingCreations(conn)) add(accountId, 'shopping');
  for (const accountId of accountsWithPendingShoppingMoves(conn)) add(accountId, 'shopping');
  return buckets;
}

/**
 * Die für Aufgaben freigeschalteten Listen eines Kontos als Collection-Objekte.
 *
 * Der Umweg über die Auswahltabelle ist Absicht: hochgeladen wird nur in eine
 * Liste, die der Haushalt für Aufgaben freigegeben hat. Ein Ziel, das inzwischen
 * abgewählt wurde, taucht hier nicht mehr auf, und processPendingCreations gibt
 * die Aufgabe dann wieder frei, statt sie ewig zu versuchen.
 * @param {Connection} conn
 */
async function taskListsOf(conn, client, accountId) {
  const selected = conn.prepare(`
    SELECT list_url FROM caldav_reminder_selection
     WHERE account_id = ? AND enabled = 1 AND target_module = 'tasks'
  `).all(accountId).map((r) => r.list_url);
  if (!selected.length) return new Map();

  const allowed = new Set(selected);
  const calendars = await listCollections(client);
  return new Map(
    (calendars || []).filter((c) => allowed.has(c.url)).map((c) => [c.url, c])
  );
}

/**
 * Die Collections des Kontos - oder ein Fehler, wenn der Server KEINE nennt.
 *
 * Gefragt wird hier nur, weil ausgewählte Listen auf einen Upload warten; eine
 * Antwort ohne eine einzige Collection ist dann eine unvollständige Antwort
 * (ein Multistatus, der nur die Home-Collection nennt oder jede Ressource mit
 * 403 quittiert) und kein leeres Konto. Als leere Liste gelesen, gälte jedes
 * Upload-Ziel als verschwunden und würde freigegeben - derselbe Leer-Guard wie
 * beim Prune (#508).
 */
async function listCollections(client) {
  const calendars = await client.fetchCalendars();
  if (!calendars || calendars.length === 0) {
    throw new Error('the server listed no collections, although lists are selected');
  }
  return calendars;
}

/** Collection-Objekte zu den Zuordnungen - ein Listenabruf. */
async function collectionsForTargets(client, targets) {
  const allowed   = new Set(targets.map((tgt) => tgt.listUrl));
  const calendars = await listCollections(client);
  return new Map((calendars || []).filter((c) => allowed.has(c.url)).map((c) => [c.url, c]));
}

/**
 * Holt gezielt die betroffenen Kalenderobjekte statt ganzer Listen - die
 * Grundlage des Sofortversuchs direkt nach einer Bearbeitung. Die Collection
 * wird aus der Objekt-URL abgeleitet, weil ein Eintrag nur diese trägt.
 *
 * @returns {Promise<Map>} UID → { url, etag, data }
 */
export async function fetchObjectsByUrl(client, wanted) {
  const index = new Map();
  if (!wanted.length) return index;

  const byCollection = new Map();
  for (const item of wanted) {
    const collection = collectionUrlOf(item.url);
    if (!collection) continue;
    if (!byCollection.has(collection)) byCollection.set(collection, []);
    byCollection.get(collection).push(item);
  }

  for (const [collection, items] of byCollection) {
    try {
      const objects = await client.fetchCalendarObjects({
        calendar:   { url: collection },
        objectUrls: items.map((i) => i.url),
      });
      for (const obj of objects || []) {
        const match = items.find((i) => sameObjectAddress(i.url, obj.url));
        if (!match) continue;
        index.set(match.uid, { url: match.url, etag: obj.etag, data: obj.data });
      }
    } catch (err) {
      // Kein Grund zur Sorge: der reguläre Sync-Lauf holt die Liste ohnehin.
      log.warn(`Could not fetch VTODO objects from ${collection} for the immediate attempt: ${err.message}`);
    }
  }
  return index;
}

/**
 * Sofortiger Best-Effort-Durchlauf direkt nach einer lokalen Änderung oder
 * Löschung, damit der Server nicht erst beim nächsten Sync-Intervall nachzieht.
 * Fehler sind unkritisch - die Vormerkung bleibt stehen und der Sync holt nach.
 * Die Verbindung liest der Durchgang, wenn er beginnt (`runSerializedDb`,
 * Strang 4S), und reicht sie an jeden Schritt weiter.
 *
 * @param {{createClient?: Function}} [opts] Client-Factory (Tests)
 * @returns {Promise<{deleted:number,updated:number,created:number}>}
 */
export async function flushOutbound(opts = {}) {
  return runSerializedDb('caldav-todo', 'flush', (conn) => runFlushOutbound(conn, opts));
}

/** @param {Connection} conn */
async function runFlushOutbound(conn, { createClient } = {}) {
  const total  = { deleted: 0, updated: 0, created: 0 };
  const work   = accountsWithPendingWork(conn);
  if (work.size === 0) return total;

  const makeClient = createClient || createCalDAVClient;
  // Die Quelle einer Mitnahme kann ein anderes Konto sein (#1700).
  const clientFor = async (id) => {
    const other = conn.prepare('SELECT * FROM caldav_accounts WHERE id = ?').get(id);
    return other ? createTodoClient(conn, other, makeClient) : null;
  };

  for (const [accountId, modules] of work) {
    const account = conn.prepare('SELECT * FROM caldav_accounts WHERE id = ?').get(accountId);
    if (!account) continue;

    try {
      const client = await createTodoClient(conn, account, makeClient);

      // Ein Stoppsignal für jede schreibende Phase aller Module dieses
      // Kontos (#1863, #2137, #2135): Aufräumen, Löschen, Ändern, Uploads und
      // Mitnahmen. Nach einer kontoweiten Absage geht keine Anfrage mehr an
      // das Konto, auch kein Abruf, der nur einer späteren Phase diente.
      const stop = createRefusalStop();

      // Vor allem anderen: die Reste nie bestätigter Uploads entfernen
      // (#1882), damit eine Zeile mit neuem Ziel nicht neben ihren Rest geht.
      await releaseLeftoverTodoUploads(conn, client, accountId, { clientFor, stop });

      for (const module of modules) {
        if (stop.blocks()) break;
        const wanted = [
          ...pendingDeletions(conn, accountId, module)
            .filter((r) => r.object_url && !inUnselectedList(conn, accountId, r.object_url))
            .map((r) => ({ uid: r.uid, url: r.object_url })),
          ...pendingUpdates(conn, accountId, module)
            .filter((r) => r.external_object_url)
            .map((r) => ({ uid: r.external_uid, url: r.external_object_url })),
        ];

        const objectIndex = await fetchObjectsByUrl(client, wanted);

        // complete = false: ohne vollen Listenabruf ist "der Server führt das
        // Objekt nicht mehr" nicht belegbar; ein Tombstone ohne bekannte URL
        // bleibt für den Sync liegen.
        total.deleted += await processPendingDeletions(conn, client, accountId, module, objectIndex, false, { stop });
        total.updated += await processPendingUpdates(conn, client, accountId, module, objectIndex, { stop });

        // Uploads brauchen die Collection selbst, nicht einzelne Objekte - und
        // damit den einzigen Listenabruf in diesem Pfad. Er läuft deshalb nur,
        // wenn wirklich etwas wartet.
        if (stop.blocks()) break;
        if (module === 'tasks' && pendingCreations(conn, accountId, module).length) {
          total.created += await processPendingCreations(
            conn, client, accountId, module, await taskListsOf(conn, client, accountId), { stop }
          );
        }
        if (module === 'shopping') {
          const selections = shoppingSelectionsOf(conn, accountId);
          const targets = selections
            .filter((tgt) => pendingShoppingCreations(conn, tgt.targetListId, accountId).length);
          // Mitnahme umgezogener Artikel (#1700): dieselben Collections, ein
          // Listenabruf für beides.
          const moves = selections.filter((tgt) => pendingShoppingMoves(conn, tgt.targetListId).length);
          if (targets.length || moves.length) {
            const collections = await collectionsForTargets(client, [...targets, ...moves]);
            if (targets.length) {
              total.created += await processPendingShoppingCreations(conn, client, accountId, targets, collections, { stop });
            }
            if (moves.length) {
              // Als `updated` gezählt: das Objekt ist dasselbe, nur sein Platz nicht.
              // Dasselbe Stoppsignal wie Löschen und Ändern (#1863, #2137).
              total.updated += await processPendingShoppingMoves(conn, client, accountId, moves, collections, { clientFor, stop });
            }
          }
        }
      }
    } catch (err) {
      log.warn(`[Account ${accountId}] Immediate outbound attempt failed: ${err.message}`);
    }
  }
  return total;
}
