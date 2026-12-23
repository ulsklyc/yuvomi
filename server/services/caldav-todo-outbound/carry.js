// --------------------------------------------------------
// Mitnahme: das Objekt folgt seinem Einkaufsartikel auf die neue Liste (#1700).
// Überblick und Schichtung: server/services/caldav-todo-outbound.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { withTx } from '../../db/tx.ts';
import { createRefusalStop, MAX_OUTBOUND_ATTEMPTS } from '../calendar-outbound/policy.js';
import { patchICSTodo } from '../../utils/ics-patch.js';
import { collectionUrlOf, isAccountWideRefusal } from '../../utils/caldav-client.js';
import { findObjectWithUid, inspectObjectAt } from '../../utils/own-uid.js';
import { noteUploadAttempt, settleUploadAttempt } from '../caldav-upload-attempts.js';
import { noteMoveTakenBack } from '../shopping-move-notices.js';
import { icsFieldsForShoppingItem, hasCompleted } from './ics.js';
import {
  releaseShoppingMirror, shoppingMappingsOf, reloadRow, changedSince, sameCollection, waitsForUploadHere, keepOwnUpload,
} from './queue.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('CalDAV-Todo-Outbound');

// --------------------------------------------------------
// Mitnahme: das Objekt folgt seinem Artikel auf die neue Liste (#1700)
// --------------------------------------------------------

/**
 * Einkaufsartikel dieser Liste, deren Objekt noch nachgezogen werden soll.
 * @param {Connection} conn
 */
export function pendingShoppingMoves(conn, listId) {
  return conn.prepare(`
    SELECT * FROM shopping_items
     WHERE external_source = 'caldav' AND outbound_move = 1 AND list_id = ?
     ORDER BY id
  `).all(listId);
}

/**
 * Konten, in deren (eingeschaltete) Liste ein Objekt mitgenommen werden soll.
 * Ein Lesefehler heisst "keine" (#3181): nur der Sofortversuch fragt, die
 * Mitnahme wartet dann auf den vollen Lauf.
 * @param {Connection} conn
 */
export function accountsWithPendingShoppingMoves(conn) {
  try {
    return conn.prepare(`
      SELECT DISTINCT sel.account_id AS account_id
        FROM caldav_reminder_selection sel
        JOIN shopping_items i ON i.list_id = sel.target_list_id
       WHERE sel.enabled = 1
         AND sel.target_module = 'shopping'
         AND sel.target_list_id IS NOT NULL
         AND i.external_source = 'caldav'
         AND i.outbound_move = 1
    `).all().map((r) => r.account_id).filter(Boolean);
  } catch (err) {
    log.warn(`Pending shopping moves are not readable (${err.message}); the immediate attempt skips them.`);
    return [];
  }
}

/**
 * Umzüge dieses Kontos, deren Zielliste GAR KEINER Server-Liste mehr
 * zugeordnet ist (das Konto des Ziels wurde entfernt, die Zuordnung gelöscht):
 * die Mitnahme hat kein Ziel mehr und wartete sonst für immer, mit einem
 * Objekt, das am alten Platz weiterlebt. Der Artikel steht auf einer Liste
 * ohne Spiegel - dafür gilt dieselbe Regel wie beim Umzug dorthin
 * (`releaseShoppingMirror`). Eine nur ABGEWÄHLTE Zuordnung zählt nicht: sie
 * kann wieder eingeschaltet werden, der Umzug wartet.
 *
 * Synchron, vor dem Abruf des Kontos: der Löschauftrag verdeckt das Objekt
 * dann schon in diesem Lauf.
 *
 * @param {Connection} conn
 * @returns {number} gelöste Zeilen
 */
export function releaseStrandedShoppingMoves(conn, accountId) {
  const rows = conn.prepare(`
    SELECT * FROM shopping_items
     WHERE external_source = 'caldav' AND external_account_id = ? AND outbound_move = 1
  `).all(accountId);
  let released = 0;
  for (const row of rows) {
    if (shoppingMappingsOf(conn, row.list_id).length) continue;
    withTx(conn, () => releaseShoppingMirror(conn, row));
    released++;
    log.info(`Shopping item ${row.id} was moved to a list that is no longer mirrored; its entry on the server is removed and the item stays in Yuvomi.`);
  }
  return released;
}

/**
 * Umzüge in Listen dieses Kontos, deren Server-Liste es NICHT MEHR GIBT: die
 * Auswahl des Kontos kennt sie, die Auflistung dieses Laufs nennt sie nicht.
 * Der Lauf schaltet eine solche Liste ab, und ein Umzug in eine abgeschaltete
 * wartet - ohne das hier für immer, mit einem Objekt, das am alten Platz
 * weiterlebt.
 *
 * Die Zeile geht auf die Liste ihres Objekts zurück (`returnShoppingMove`),
 * sie wird NICHT vom Server gelöst: dass es die Liste nicht mehr gibt, sagt
 * hier eine Auflistung des Servers, nicht der Nutzer, und ein Löschen am alten
 * Platz wäre nicht rückholbar. Hat die Zielliste noch eine andere Server-Liste,
 * die der Server nennt oder über die dieser Lauf nichts weiss (anderes Konto),
 * wartet der Umzug weiter.
 *
 * `listedUrls` ist die Auflistung DIESES Laufs und vom Aufrufer als nicht leer
 * befunden (wie `dropDeletionsOfMissingLists`).
 *
 * @param {Connection} conn
 * @returns {number} zurückgestellte Zeilen
 */
export function returnMovesIntoMissingLists(conn, accountId, listedUrls) {
  const listed = [...(listedUrls || [])];
  if (listed.length === 0) return 0;
  const missing = (sel) => sel.account_id === accountId && !listed.some((url) => sameCollection(url, sel.list_url));
  const targets = conn.prepare(`
    SELECT DISTINCT target_list_id FROM caldav_reminder_selection
     WHERE account_id = ? AND target_module = 'shopping' AND target_list_id IS NOT NULL
  `).all(accountId).map((r) => r.target_list_id);
  let returned = 0;
  for (const listId of targets) {
    const mappings = shoppingMappingsOf(conn, listId);
    if (!mappings.length || !mappings.every(missing)) continue;
    for (const row of pendingShoppingMoves(conn, listId)) {
      const back = returnShoppingMove(conn, row, 'refused');
      returned++;
      log.warn(
        `The reminder list that shopping item "${row.name}" (${row.id}) was moved to no longer exists on the server. `
        + 'Its entry on the server was not touched'
        + (back ? `, and the item is back on the list it came from (${back}).` : '.')
      );
    }
  }
  return returned;
}

/**
 * UIDs der Artikel dieses Kontos, deren Umzug wartet und deren Objekt in einer
 * Liste liegt, die dieser Lauf NICHT abgerufen hat (die Quelle ist abgewählt).
 * Für den Prune gelten sie als gesehen: er räumt ab, was der Server nicht mehr
 * führt, und über eine nicht gelesene Liste weiss der Lauf das nicht. Ohne das
 * nähme er die Zeile fort, sobald er eine ANDERE Liste des Kontos liest - der
 * Artikel steht ja auf einer eingeschalteten -, und mit ihr alles, was nur
 * hier steht. Liegt das Objekt in einer abgerufenen Liste und fehlte dort,
 * ist es wirklich fort: dann nennt diese Funktion es nicht.
 *
 * @param {Connection} conn
 * @param {string[]} fetchedListUrls  die Listen, die der Lauf gelesen hat
 */
export function uidsOfMovesFromUnfetchedLists(conn, accountId, fetchedListUrls) {
  const fetched = [...(fetchedListUrls || [])];
  return conn.prepare(`
    SELECT external_uid, external_object_url FROM shopping_items
     WHERE external_source = 'caldav' AND external_account_id = ? AND outbound_move = 1
       AND external_uid IS NOT NULL
  `).all(accountId).filter((row) => {
    const from = collectionUrlOf(row.external_object_url);
    return !from || !fetched.some((url) => sameCollection(url, from));
  }).map((row) => row.external_uid);
}

/**
 * Wartet ein Umzug auf eine Liste dieses Kontos, die gerade nicht eingeschaltet ist?
 * @param {Connection} conn
 */
export function movesWaitingForSelection(conn, accountId) {
  return conn.prepare(`
    SELECT COUNT(*) AS n
      FROM caldav_reminder_selection sel
      JOIN shopping_items i ON i.list_id = sel.target_list_id
     WHERE sel.account_id = ? AND sel.enabled = 0 AND sel.target_module = 'shopping'
       AND i.external_source = 'caldav' AND i.outbound_move = 1
  `).get(accountId).n;
}

/**
 * So viele Tage wartet ein Umzug auf die Server-Liste seines Objekts, solange
 * sie nicht eingeschaltet ist (#1911). Danach geht der Artikel zurück
 * (`endWaitingShoppingMoves`).
 */
export const SHOPPING_MOVE_WAIT_DAYS = 7;

/**
 * Umzüge, deren Objekt in einer Server-Liste DIESES Kontos liegt. Ein Konto
 * ohne eingeschaltete Liste fragt der Lauf trotzdem, solange es solche gibt
 * (#1911): sonst kämen das Ende des Wartens und `releaseStrandedShoppingMoves`
 * dort nie an.
 * @param {Connection} conn
 */
export function movesFromAccount(conn, accountId) {
  return conn.prepare(`
    SELECT COUNT(*) AS n FROM shopping_items
     WHERE external_source = 'caldav' AND external_account_id = ? AND outbound_move = 1
  `).get(accountId).n;
}

/**
 * Ein Umzug, der auf die Quelle wartet, bekommt ein Ende (#1911). Für die
 * Umzüge, deren Objekt in einer Server-Liste dieses Kontos liegt:
 *
 *   - Die Auflistung des Servers nennt die Quelle nicht mehr: mit der Liste
 *     ist ihr Eintrag fort, es gibt nichts mehr mitzunehmen. Der Artikel
 *     bleibt, wo der Nutzer ihn hingestellt hat, und wird dort als neuer
 *     Eintrag angelegt (`releaseShoppingMirror`, dann der Upload des Laufs).
 *     Zurück auf die alte Liste ginge er nicht: deren Objekt fehlt, und der
 *     Prune nähme die Zeile fort. Sofort, wie bei den Löschaufträgen
 *     (`dropDeletionsOfMissingLists`); der Auftrag für das alte Objekt fällt
 *     dort im nächsten Lauf, nennt der Server die Liste dann wieder, löscht er
 *     es - der Artikel ist umgezogen.
 *   - Die Quelle ist nicht (als Einkaufsliste) eingeschaltet, und der Umzug
 *     wartet länger als `SHOPPING_MOVE_WAIT_DAYS`: der Artikel geht auf die
 *     Liste seines Objekts zurück (`returnShoppingMove`), wie nach der
 *     fünften Absage des Ziels. Der Eintrag bleibt, wo der Server ihn führt.
 *
 * `listedUrls` ist die Auflistung DIESES Laufs für dieses Konto; leer heisst
 * "nichts gesagt" (#508), dann gilt nur die Frist.
 *
 * Synchron, vor dem Abruf des Kontos.
 *
 * @param {Connection} conn
 * @returns {{released: number, returned: number}}
 */
export function endWaitingShoppingMoves(conn, accountId, listedUrls) {
  const listed = [...(listedUrls || [])];
  const rows = conn.prepare(`
    SELECT *, outbound_move_since <= datetime('now', ?) AS overdue FROM shopping_items
     WHERE external_source = 'caldav' AND external_account_id = ? AND outbound_move = 1
     ORDER BY id
  `).all(`-${SHOPPING_MOVE_WAIT_DAYS} days`, accountId);
  let released = 0;
  let returned = 0;
  for (const { overdue, ...row } of rows) {
    const from = collectionUrlOf(row.external_object_url);
    if (!from) continue;
    if (listed.length > 0 && !listed.some((url) => sameCollection(url, from))) {
      withTx(conn, () => releaseShoppingMirror(conn, row));
      released++;
      log.warn(
        `The reminder list that shopping item "${row.name}" (${row.id}) was moved away from no longer exists on the server. `
        + 'The item stays on the list it was moved to and is added there as a new entry.'
      );
      continue;
    }
    if (overdue !== 1 || listIsSelected(conn, accountId, from)) continue;
    const back = returnShoppingMove(conn, row, 'waited');
    returned++;
    log.warn(
      `Shopping item "${row.name}" (${row.id}) waited more than ${SHOPPING_MOVE_WAIT_DAYS} days for its reminder list ${from}, which is not selected. `
      + 'Its entry on the server was not touched'
      + (back ? `, and the item is back on the list it came from (${back}).` : '.')
    );
  }
  return { released, returned };
}

/**
 * Soll das Objekt dieser Zeile JETZT an genau diesen Platz mitgenommen werden?
 * Die Zeile ist Spiegel, trägt die Vormerkung, und die Liste, in der sie steht,
 * ist dieser Server-Liste dieses Kontos zugeordnet und eingeschaltet.
 * @param {Connection} conn
 */
function waitsForCarryHere(conn, now, accountId, collectionUrl) {
  return !!now && now.external_source === 'caldav' && now.outbound_move === 1
    && waitsForUploadHere(conn, 'shopping', now, accountId, collectionUrl);
}

/**
 * Ist diese Server-Liste für das Konto als EINKAUFSLISTE eingeschaltet? Eine
 * inzwischen den Aufgaben zugeordnete zählt nicht (#1911): ihr Objekt gehört
 * dann einer Aufgabe, und der Umzug darf es dort weder lesen noch entfernen.
 * @param {Connection} conn
 */
function listIsSelected(conn, accountId, listUrl) {
  return conn.prepare(`
    SELECT list_url FROM caldav_reminder_selection
     WHERE account_id = ? AND enabled = 1 AND target_module = 'shopping'
  `).all(accountId).some((sel) => sameCollection(sel.list_url, listUrl));
}

/** Der Name des Objekts in seiner Collection, wie die Adresse ihn schreibt. */
function objectNameOf(objectUrl) {
  const url = String(objectUrl || '');
  const name = url.slice(url.lastIndexOf('/') + 1);
  return name && !/[?#]/.test(name) ? name : null;
}

/** @param {Connection} conn */
function clearShoppingMove(conn, id) {
  conn.prepare(
    'UPDATE shopping_items SET outbound_move = 0, outbound_move_attempts = 0, outbound_move_since = NULL, outbound_move_by = NULL WHERE id = ?'
  ).run(id);
}

/**
 * Das Ziel hat den Umzug endgültig nicht angenommen: die Zeile steht wieder
 * auf der Liste, in deren Server-Liste ihr Objekt liegt - dort, wo sie war.
 * Dieselbe Regel wie bei den Terminen (`clearOutboundMove`): die Vormerkung
 * fällt, das Objekt bleibt unangetastet, und der Eintrag bleibt, wo ihn der
 * Server führt. Gibt es die Zuordnung dieser Server-Liste nicht mehr, fällt
 * nur die Vormerkung; der nächste Abruf ordnet die Zeile wie jede andere.
 *
 * Geht die Zeile auf eine andere Liste zurück, bekommt die Person, die
 * verschoben hat, eine Meldung an der Glocke (#1912, `noteMoveTakenBack`).
 *
 * @param {Connection} conn
 * @param {'refused'|'waited'} reason  warum der Umzug zurückgeht
 * @returns {number|null} die Liste, auf die die Zeile zurückging
 */
function returnShoppingMove(conn, row, reason) {
  const from = collectionUrlOf(row.external_object_url);
  const home = from ? conn.prepare(`
    SELECT sel.list_url, sel.target_list_id FROM caldav_reminder_selection sel
      JOIN shopping_lists l ON l.id = sel.target_list_id
     WHERE sel.account_id = ? AND sel.target_module = 'shopping'
  `).all(row.external_account_id).find((sel) => sameCollection(sel.list_url, from)) : null;

  // `row` ist die eben gelesene Zeile: zwischen dem Lesen beim Aufrufer und
  // hier liegt kein await.
  const now = row;
  return withTx(conn, () => {
    // Frisch gelesen: der Aufrufer kann eine Zeile ohne die Spalte halten.
    const movedBy = conn.prepare('SELECT outbound_move_by FROM shopping_items WHERE id = ?').get(now.id)?.outbound_move_by ?? null;
    clearShoppingMove(conn, now.id);
    if (!home || home.target_list_id === now.list_id) return null;
    noteMoveTakenBack(conn, { movedBy, itemId: now.id, itemName: now.name, backListId: home.target_list_id, targetListId: now.list_id, reason });
    // Ans Ende der Kategorie dort, wie bei jedem Listenwechsel (Route).
    conn.prepare(`
      UPDATE shopping_items SET list_id = ?, sort_order = COALESCE((
        SELECT MAX(sort_order) FROM shopping_items WHERE list_id = ? AND category = ? AND id != ?
      ), 0) + 1 WHERE id = ?
    `).run(home.target_list_id, home.target_list_id, now.category, now.id, now.id);
    return home.target_list_id;
  });
}

/**
 * Der Inhalt, der an den neuen Platz geht: das Original, Byte für Byte. Nur
 * wenn an der Zeile eine Bearbeitung auf ihren Push wartet, wird sie
 * eingearbeitet - durch denselben Patcher wie jede Änderung. Ohne wartende
 * Bearbeitung gilt der Stand des Servers, auch wenn er neuer ist als die
 * Zeile: der nächste Abruf holt ihn herein.
 */
function carriedContent(row, originalData) {
  if (!row.outbound_dirty) return originalData;
  return patchICSTodo(
    originalData, row.external_uid,
    icsFieldsForShoppingItem(row, hasCompleted(originalData))
  ) || originalData;
}

/**
 * Bucht eine Mitnahme - gegen den Stand von JETZT: zwischen `sent` und hier
 * lagen die Anfragen, und in der Zeit lief die App weiter.
 *
 *   - Die Zeile ist weg: die Löschroute hat ihr Objekt am ALTEN Platz
 *     vorgemerkt. Für das eben abgelegte steht die Notiz des Versuchs; die
 *     Zeile wartet dort nicht mehr, also wird es als Rest entfernt
 *     (`releaseLeftoverTodoUploads`).
 *   - Die Zeile ist nicht mehr dieser Spiegel, oder sie wartet nicht mehr auf
 *     die Mitnahme HIERHER (zurückgezogen, weitergezogen, auf eine Liste ohne
 *     Spiegel): nichts wird umgebucht, das abgelegte Objekt ist derselbe Rest.
 *   - Sonst: die Zeile zeigt ab jetzt auf das Objekt am neuen Platz, die
 *     Vormerkung fällt, und für den ALTEN Platz entsteht die Notiz, dass dort
 *     ein Objekt dieser Zeile liegt, das nicht mehr dorthin gehört. Eine
 *     Bearbeitung aus der Zwischenzeit bleibt vorgemerkt.
 *
 * Der alte Platz bekommt eine NOTIZ und keinen Löschauftrag: ein Auftrag trägt
 * je Konto und UID nur eine Adresse und verdeckt die UID im Abruf kontoweit -
 * nach einem Umzug innerhalb eines Kontos liegt dieselbe UID aber an zwei
 * Adressen, und nur die alte soll fort. Die Notiz gilt je Platz, und vor dem
 * Entfernen wird gelesen, was dort liegt.
 *
 * Synchron, ein Schreibvorgang.
 *
 * @param {Connection} conn
 * @returns {'carried'|'deleted'|'unchanged'|'released'}
 */
function bookShoppingCarry(conn, sent, { accountId, collectionUrl, objectUrl }) {
  return withTx(conn, () => {
    const now = reloadRow(conn, 'shopping', sent.id);
    if (!now) return 'deleted';
    if (now.external_source !== 'caldav' || now.external_uid !== sent.external_uid
        || now.external_account_id !== sent.external_account_id
        || now.external_object_url !== sent.external_object_url) return 'unchanged';
    if (!waitsForCarryHere(conn, now, accountId, collectionUrl)) return 'released';

    const edited = changedSince('shopping', sent, now);
    conn.prepare(`
      UPDATE shopping_items
         SET external_account_id    = ?,
             external_object_url    = ?,
             outbound_move          = 0,
             outbound_move_attempts = 0,
             outbound_move_since    = NULL,
             outbound_dirty         = ?,
             outbound_attempts      = 0
       WHERE id = ?
    `).run(accountId, objectUrl, edited ? 1 : 0, now.id);
    keepOwnUpload(conn, 'shopping', now.external_uid, objectUrl);
    settleUploadAttempt(conn, { source: 'caldav', accountId, kind: 'item', rowId: now.id, collectionUrl });
    noteUploadAttempt(conn, {
      source: 'caldav', accountId: sent.external_account_id, kind: 'item', rowId: now.id,
      collectionUrl: collectionUrlOf(sent.external_object_url),
      uid: now.external_uid, objectUrl: sent.external_object_url,
    });
    return 'carried';
  });
}

/**
 * Entfernt das Original am alten Platz, gleich nach der Buchung - mit dem
 * ETag, unter dem es gelesen wurde. Passt er nicht mehr (412), hat eine andere
 * App das Objekt zwischen Lesen und Entfernen geändert: ihr Stand wird neu
 * gelesen und an den neuen Platz nachgetragen, bevor der alte fällt. Einmal;
 * was danach noch aussteht, bleibt an der Notiz des alten Platzes und geht mit
 * dem nächsten Durchgang (`releaseLeftoverTodoUploads`).
 * @param {Connection} conn
 */
async function removeCarriedOriginal(conn, source, target, { row, original, from, objectUrl, collectionUrl }) {
  // `row` ist die Zeile, wie sie hinausging. War an ihr eine Bearbeitung
  // vorgemerkt, steht sie im abgelegten Objekt - und die Buchung hat die
  // Vormerkung danach abgeräumt. Das Nachtragen unten schreibt den neuen Platz
  // noch einmal, mit dem neu gelesenen alten Objekt als Grundlage, und muss
  // dieselbe Bearbeitung wieder einarbeiten: sonst stünde am neuen Platz der
  // Name von vor der Bearbeitung, und der nächste Abruf trüge ihn in die Zeile.
  const workedIn = !!row.outbound_dirty;
  const place = { source: 'caldav', accountId: row.external_account_id, kind: 'item', rowId: row.id, collectionUrl: from };
  const gone = (err) => err?.status === 404 || err?.status === 410;
  try {
    await source.deleteCalendarObject({ calendarObject: { url: row.external_object_url, etag: original.etag } });
    settleUploadAttempt(conn, place);
    return;
  } catch (err) {
    if (gone(err)) { settleUploadAttempt(conn, place); return; }
    if (err?.status !== 412) {
      log.warn(`Shopping item ${row.id} was carried to ${collectionUrl}, but its old object could not be removed (${err.message}); tried again on the next run.`);
      return;
    }
  }

  try {
    const again = await inspectObjectAt(source, from, row.external_object_url, row.external_uid);
    if (!again.own) {
      // Fort, oder dort liegt inzwischen nachweislich etwas anderes.
      if (again.foreign) settleUploadAttempt(conn, place);
      return;
    }
    const there = await inspectObjectAt(target, collectionUrl, objectUrl, row.external_uid);
    // Nach den awaits: nur für die Zeile, die weiter an diesem Objekt hängt.
    const now = reloadRow(conn, 'shopping', row.id);
    if (!there.own || !now || now.external_source !== 'caldav' || now.external_object_url !== objectUrl) return;
    try {
      await target.updateCalendarObject({
        calendarObject: {
          url: objectUrl,
          etag: there.own.etag,
          data: carriedContent({ ...now, outbound_dirty: workedIn || now.outbound_dirty ? 1 : 0 }, again.own.data),
        },
      });
    } catch (err) {
      // Ein Fehler am NEUEN Platz sagt nichts über den alten (#1911): auch
      // ein 404 dort lässt die Notiz des alten stehen, sein Objekt ist dann
      // womöglich das letzte (`confirmCarriedCopy`).
      log.warn(`Shopping item ${row.id}: its old object changed while it was carried over, and the copy at ${objectUrl} could not be updated (${err.message}); tried again on the next run.`);
      return;
    }
    await source.deleteCalendarObject({ calendarObject: { url: row.external_object_url, etag: again.own.etag } });
    settleUploadAttempt(conn, place);
    log.info(`Shopping item ${row.id}: its old object was changed while it was carried over, carried the change along.`);
  } catch (err) {
    if (gone(err)) { settleUploadAttempt(conn, place); return; }
    log.warn(`Shopping item ${row.id}: its old object changed while it was carried over and could not be followed up (${err.message}); tried again on the next run.`);
  }
}

/**
 * Nimmt das Objekt EINES umgezogenen Artikels an seinen neuen Platz mit.
 *
 * Reihenfolge, an der die Zusage hängt, dass nichts verloren geht:
 *
 *   1. Original am alten Platz LESEN (jetzt, nicht aus einem früheren Abruf).
 *   2. Am neuen Platz ABLEGEN, unter dem Namen, den es trug - vorher notiert
 *      (`noteUploadAttempt`): geht die Antwort verloren, verdeckt die Notiz das
 *      Objekt im Abruf, und der nächste Durchgang findet es vor (412).
 *      Liegt dort schon ein Objekt DIESER UID, wird es mit dem heutigen
 *      Original überschrieben; ein Objekt mit anderer UID bleibt unangetastet,
 *      und der Versuch gilt als Absage.
 *   3. BUCHEN (`bookShoppingCarry`), synchron.
 *   4. Am alten Platz ENTFERNEN (`removeCarriedOriginal`).
 *
 * Aus einer abgewählten Liste wird nichts gelesen und nichts entfernt: der
 * Umzug wartet, bis sie wieder eingeschaltet ist. Fehler beim Lesen der Quelle
 * zählen nicht - sie sagen nichts über das Ziel.
 *
 * @param {Connection} conn
 * @returns {Promise<'carried'|'waiting'|'dropped'|'deleted'|'unchanged'|'released'>}
 * @throws wenn das ZIEL die Ablage ablehnt
 */
async function carryShoppingItem(conn, client, accountId, collection, rowId, clientFor) {
  const listed = reloadRow(conn, 'shopping', rowId);
  if (!waitsForCarryHere(conn, listed, accountId, collection.url)) return 'waiting';

  const from = collectionUrlOf(listed.external_object_url);
  const name = objectNameOf(listed.external_object_url);
  // Ohne Adresse (Bestand von vor #617) ist das Original nicht lesbar; der
  // nächste volle Abruf trägt sie nach.
  if (!from || !name || !listed.external_uid) return 'waiting';
  // Das Objekt liegt schon in der Server-Liste des Ziels. Gefragt wird nach
  // der ADRESSE, nicht nach dem Konto: zwei Konten können dieselbe Liste
  // führen (einem zweiten Mitglied freigegeben), jedes auf eine eigene
  // Einkaufsliste. Zwischen diesen beiden gibt es nichts mitzunehmen - es ist
  // EIN Objekt, und wer es "am alten Platz" entfernte, entfernte es ganz.
  // Die Vormerkung fällt; der nächste Abruf stellt die Zeile wieder auf die
  // Liste, die ihr Konto dieser Server-Liste zuordnet.
  if (sameCollection(from, collection.url)) {
    clearShoppingMove(conn, listed.id);
    return 'dropped';
  }
  if (!listIsSelected(conn, listed.external_account_id, from)) return 'waiting';

  let source;
  let original;
  try {
    source = listed.external_account_id === accountId ? client : await clientFor(listed.external_account_id);
    if (!source) return 'waiting';
    original = (await inspectObjectAt(source, from, listed.external_object_url, listed.external_uid)).own;
  } catch (err) {
    log.warn(`Could not read the object of shopping item ${listed.id} at ${listed.external_object_url} (${err.message}); its move waits.`);
    return 'waiting';
  }

  // Nach den awaits: die Zeile von jetzt.
  // Auch die Quelle von jetzt: wurde sie während des Lesens abgeschaltet,
  // wartet der Umzug wie vorher (#1911).
  const sent = reloadRow(conn, 'shopping', rowId);
  if (!waitsForCarryHere(conn, sent, accountId, collection.url)
      || sent.external_object_url !== listed.external_object_url
      || sent.external_account_id !== listed.external_account_id
      || !listIsSelected(conn, sent.external_account_id, from)) return 'waiting';

  if (!original) {
    // Am alten Platz liegt das Objekt nicht (mehr): es gibt nichts mitzunehmen,
    // und es wird nichts erfunden. Die Zeile bleibt Spiegel; der nächste Abruf
    // findet ihr Objekt, wo der Server es führt, oder räumt sie ab.
    clearShoppingMove(conn, sent.id);
    log.warn(`The object of shopping item ${sent.id} is no longer at ${sent.external_object_url}; its move to another list is dropped.`);
    return 'dropped';
  }

  const objectUrl = `${String(collection.url).replace(/\/?$/, '/')}${name}`;
  const data = carriedContent(sent, original.data);
  noteUploadAttempt(conn, {
    source: 'caldav', accountId, kind: 'item', rowId: sent.id,
    collectionUrl: collection.url, uid: sent.external_uid, objectUrl,
  });
  try {
    // Der Name geht als ein Pfadsegment hinaus: tsdav (ab 2.5.0) setzt das
    // `./` selbst davor, damit ein Name mit Doppelpunkt nicht als eigene URL
    // gelesen wird, und lehnt einen Namen mit `/` ab.
    await client.createCalendarObject({ calendar: collection, filename: name, iCalString: data });
  } catch (err) {
    if (err?.status !== 412) throw err;
    const there = await findObjectWithUid(client, collection.url, objectUrl, sent.external_uid);
    if (!there) throw err;
    await client.updateCalendarObject({ calendarObject: { url: objectUrl, etag: there.etag, data } });
  }

  const booked = bookShoppingCarry(conn, sent, { accountId, collectionUrl: collection.url, objectUrl });
  // Ist die Quelle inzwischen abgeschaltet, wird dort nichts entfernt: die
  // Notiz des alten Platzes bleibt, und der Rest fällt, sobald sie wieder an
  // ist (`releaseLeftoverTodoUploads`, #1911).
  if (booked === 'carried' && listIsSelected(conn, sent.external_account_id, from)) {
    await removeCarriedOriginal(conn, source, client, {
      row: sent, original, from, objectUrl, collectionUrl: collection.url,
    });
  }
  return booked;
}

/**
 * Nimmt die Objekte umgezogener Einkaufsartikel in die Listen dieses Kontos
 * mit (#1700). Aufgerufen für das Konto des ZIELS; die Quelle kann ein anderes
 * Konto sein (`clientFor`).
 *
 * EINE ABSAGE DES ZIELS ZÄHLT (`outbound_move_attempts`), anders als beim
 * Anlegen: ein hier angelegter Artikel hat nur diesen einen Platz und wartet
 * dort beliebig lange. Ein umgezogener hat ein Objekt, das am alten Platz
 * weiterlebt und dort von anderen Apps gesehen und geändert wird - der
 * Zwischenzustand darf nicht für immer stehen. Nach der fünften Absage steht
 * die Zeile wieder auf der Liste ihres Objekts (`returnShoppingMove`), wie ein
 * Termin, dessen Umzug der Server nicht annimmt.
 *
 * Gezählt wird nur, was über den EINTRAG selbst sagt (#2137): 400, 403, 409,
 * 412, 422, 423. Eine Absage, die das Konto oder den Server als Ganzes
 * betrifft (401, 429, 5xx), und ein Fehler ohne Status (Netzfehler) zählen
 * nicht - der Umzug bleibt stehen und verbraucht keinen Versuch, und der
 * Durchgang sendet für dieses Konto nichts mehr (`createRefusalStop`). Ein
 * 403 zählt trotzdem: ein nur lesbares Ziel ist genau der Fall, den
 * `returnShoppingMove` bewältigt, und einen Umzug gibt es zurück.
 *
 * @param {Connection} conn
 * @param {object} client      tsdav-Client des Zielkontos
 * @param {number} accountId
 * @param {Array<{listUrl: string, targetListId: number}>} targets  aktive Zuordnungen
 * @param {Map}    listsByUrl  Listen-URL → Collection des Servers
 * @param {{clientFor?: (accountId: number) => Promise<object|null>, stop?: ReturnType<typeof createRefusalStop>}} [opts]
 * @returns {Promise<number>} mitgenommene Objekte
 */
export async function processPendingShoppingMoves(conn, client, accountId, targets, listsByUrl, { clientFor, stop = createRefusalStop() } = {}) {
  const sourceFor = clientFor || (async () => null);
  let done = 0;
  for (const { listUrl, targetListId } of targets) {
    if (!targetListId) continue;
    const collection = listsByUrl.get(listUrl);
    if (!collection) continue;

    // Nach einer kontoweiten Absage in diesem Durchgang: keine weitere
    // Anfrage an das Konto (#1863, #2137).
    if (stop.blocks(collection.url)) continue;

    for (const listed of pendingShoppingMoves(conn, targetListId)) {
      // Nach einer kontoweiten Absage in diesem Durchgang: keine weitere
      // Anfrage an das Konto (#2143).
      if (stop.blocks(collection.url)) break;
      try {
        if (await carryShoppingItem(conn, client, accountId, collection, listed.id, sourceFor) === 'carried') done++;
      } catch (err) {
        const now = reloadRow(conn, 'shopping', listed.id);
        if (!waitsForCarryHere(conn, now, accountId, collection.url)) continue;

        // Ein unerreichbarer Server ist keine Absage: er hat nicht geantwortet.
        // Aber er ist nicht erreichbar - für weitere Artikel in diesem Durchgang
        // auch nicht (#2143).
        if (typeof err?.status !== 'number') {
          stop.trip(err, collection.url);
          log.warn(`Could not carry shopping item ${now.id} to ${listUrl}: ${err.message}`);
          continue;
        }

        // Eine kontoweite Absage (401, 429, 5xx) sagt nichts über den Eintrag
        // selbst (#2137): der Umzug bleibt stehen, verbraucht keinen Versuch,
        // und der Durchgang sendet für dieses Konto nichts mehr. Ein 403 zählt
        // trotzdem - ein nur lesbares Ziel ist genau der Fall, den
        // `returnShoppingMove` bewältigt, und einen Umzug gibt es zurück.
        if (isAccountWideRefusal(err) && err.status !== 403) {
          stop.trip(err, collection.url);
          log.warn(`Reminder list ${listUrl} refused shopping item ${now.id} for the whole account, its move waits without using up an attempt: ${err.message}`);
          continue;
        }

        if (now.outbound_move_attempts + 1 >= MAX_OUTBOUND_ATTEMPTS) {
          const back = returnShoppingMove(conn, now, 'refused');
          log.error(
            `Giving up on moving shopping item "${now.name}" (${now.id}) to reminder list ${listUrl} after `
            + `${now.outbound_move_attempts + 1} refusal(s): ${err.message}. Its entry on the server was not touched`
            + (back ? `, and the item is back on the list it came from (${back}).` : '.')
          );
          continue;
        }
        conn.prepare(
          'UPDATE shopping_items SET outbound_move_attempts = outbound_move_attempts + 1 WHERE id = ?'
        ).run(now.id);
        log.warn(`Reminder list ${listUrl} refused shopping item ${now.id} (attempt ${now.outbound_move_attempts + 1}): ${err.message}`);
      }
    }
  }
  return done;
}
