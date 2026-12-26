// --------------------------------------------------------
// Der Upload neuer Einträge und der Upload, dessen Antwort nie ankam (#1882).
// Überblick und Schichtung: server/services/caldav-todo-outbound.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { withTx } from '../../db/tx.ts';
import { collectionUrlOf, createUploadGate, acceptsNewEntries } from '../../utils/caldav-client.js';
import { parseOwnUid, inspectObjectAt } from '../../utils/own-uid.js';
import {
  settleUploadAttempt, uploadAttemptsAt, hasUploadAttempt, removeLeftoverUploads,
} from '../caldav-upload-attempts.js';
import { moduleDef } from './core.js';
import {
  reloadRow, uidKind, pendingCreations, sameCollection, pendingShoppingCreations, clearCreationTarget, uploadNewTodo, waitsForUploadHere,
} from './queue.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('CalDAV-Todo-Outbound');

// --------------------------------------------------------
// Der Upload, dessen Antwort nie ankam (#1882)
// --------------------------------------------------------

/**
 * Führt diese Liste des Kontos noch Einträge dieses Moduls? Nein nur, wenn
 * die Auswahl sie inzwischen dem ANDEREN Modul zuordnet (von "Aufgaben" auf
 * "Einkauf" umgestellt): eine Aufgabe trägt ihr Ziel als Konto und Adresse,
 * und beides stimmt dann weiter, obwohl dort keine Aufgabe mehr hingehört.
 * Abgeschaltet oder aus der Auswahl verschwunden zählt nicht als "nein".
 * @param {Connection} conn
 */
function listStillServes(conn, module, accountId, listUrl) {
  const selected = conn.prepare(
    'SELECT list_url, target_module FROM caldav_reminder_selection WHERE account_id = ?'
  ).all(accountId).filter((sel) => sameCollection(sel.list_url, listUrl));
  return !selected.length
    || selected.some((sel) => (sel.target_module === 'shopping' ? 'shopping' : 'tasks') === module);
}

/**
 * Wie steht die Zeile JETZT zu dem Objekt, das ein nie gebuchter Upload an
 * diesem Platz hinterlassen haben kann? Dieselben drei Antworten wie bei den
 * Terminen (`uploadAttemptState` in calendar-outbound/upload.js):
 *
 *   waiting  - lokal, und sie gehört weiter genau dorthin;
 *   mirrored - Spiegel an genau diesem Platz: das Objekt ist ihres;
 *   leftover - gelöscht, anderes oder kein Ziel, woanders Spiegel.
 *
 * Auch die Mitnahme eines umgezogenen Einkaufsartikels (#1700) schreibt hier
 * mit: die Ablage am neuen Platz ist ein Versuch wie jeder Upload, und nach
 * der Buchung steht für den ALTEN Platz eine Notiz - die Zeile ist dann
 * woanders Spiegel, das Objekt dort also ein Rest. Ein Objekt, das an einem
 * Platz liegt, an den die Mitnahme erst noch gehen soll, ist ebenfalls ein
 * Rest (die Zeile ist Spiegel am alten Platz): es wird entfernt, und die
 * Mitnahme legt das heutige Original neu ab.
 * @param {Connection} conn
 */
function todoAttemptState(conn, module, attempt) {
  const def = moduleDef(module);
  const now = conn.prepare(`SELECT * FROM ${def.table} WHERE id = ?`).get(attempt.row_id);
  if (!now) return 'leftover';
  if (now.external_source === 'local') {
    return waitsForUploadHere(conn, module, now, attempt.account_id, attempt.collection_url)
      && listStillServes(conn, module, attempt.account_id, attempt.collection_url) ? 'waiting' : 'leftover';
  }
  if (now.external_source === 'caldav' && now.external_uid === attempt.uid
      && sameCollection(collectionUrlOf(now.external_object_url) || '', attempt.collection_url)) {
    return 'mirrored';
  }
  return 'leftover';
}

/**
 * Für den Abruf: liegt für das Objekt mit dieser UID in dieser Liste eine
 * Notiz vor, deren Upload nie gebucht wurde und die NICHT schon aufgegangen
 * ist (die Zeile ist nicht Spiegel an diesem Platz)? Dann darf der Aufrufer
 * es nur noch ÜBERNEHMEN (`adoptOwnUpload`, vorher) - sonst weder importieren
 * noch einer Zeile zuordnen. Entfernt wird es von
 * `releaseLeftoverTodoUploads`, für das Konto, dem die Notiz gehört.
 *
 * Über ALLE Konten gefragt: führen zwei Konten dieselbe Liste, sieht der Abruf
 * des einen das Objekt, das über das andere hinaufging.
 *
 * Der Beleg ist die lokale Notiz, nicht die UID. Frisch je Objekt gefragt: die
 * Zeile kann fallen, während der Lauf noch den Server liest.
 *
 * Ein Lesefehler wirft (#3181): "keine Notiz" holte einen gelöschten Eintrag
 * zurück. Der Aufrufer fragt VOR seinem catch je Eintrag - ein dort
 * übersprungener zählte nicht als gesehen, und der Prune löschte seine Zeile.
 * @param {Connection} conn
 */
export function isUnbookedOwnUpload(conn, module, uid, listUrl) {
  // Billig zuerst: das Muster der UID, ohne Datenbank. Die ART kommt aus der
  // UID, nicht aus dem Modul, das die Liste gerade führt: wird eine Liste von
  // "Aufgaben" auf "Einkauf" umgestellt, liegt dort der Rest einer Aufgabe,
  // und der Abruf läse ihn sonst als Einkaufsartikel. `module` sagt nur noch,
  // wer fragt.
  //
  // Jede andere UID kann die eines MITGENOMMENEN Einkaufsartikels sein (#1700):
  // er behält die UID, die sein Objekt schon trug. Notizen der Art `item` zu
  // einer solchen UID schreibt nur die Mitnahme.
  // Das gilt auch für eine UID im Muster einer AUFGABE: ein Artikel trägt sie,
  // wenn seine Liste von "Aufgaben" auf "Einkauf" umgestellt wurde. Gefragt
  // wird deshalb immer auch nach Notizen der Art `item`; jede Notiz wird an
  // der Zeile IHRER Art gemessen.
  const parsed = parseOwnUid(uid);
  const own = !!parsed && ['task', 'item'].includes(parsed.kind) && parsed.installation !== null;
  const kinds = own && parsed.kind === 'task' ? ['task', 'item'] : ['item'];
  moduleDef(module);
  const attempts = kinds.flatMap((kind) => uploadAttemptsAt(conn, { source: 'caldav', kind, uid, collectionUrl: listUrl }));
  return attempts.some(
    (attempt) => todoAttemptState(conn, attempt.kind === 'item' ? 'shopping' : 'tasks', attempt) !== 'mirrored'
  );
}

/**
 * Für den Abruf, der einen Rest überspringt: hängt an dem Objekt mit dieser
 * UID in dieser Liste noch ein Einkaufsartikel, der anderswo Spiegel
 * DERSELBEN UID ist?
 *
 * Ein übersprungener Rest zählt sonst nicht als "der Server liefert den
 * Eintrag noch" (#1905). Für diesen einen Fall gilt die ältere Regel der
 * Mitnahme (#1700, `confirmCarriedCopy`): fehlt die Kopie am Platz der Zeile,
 * ist das Objekt hier das letzte, und die Zeile geht zu ihm zurück. Das
 * entscheidet `releaseLeftoverTodoUploads` NACH dem Prune desselben Laufs -
 * der Prune darf die Zeile deshalb nicht vorher abräumen.
 *
 * Dieselbe Frage wie dort an die Zeile, aus dem Stand von jetzt; Notizen der
 * Art `task` zählen nie. Ein Lesefehler wirft wie bei isUnbookedOwnUpload
 * (#3181): mit "nein" räumte der Prune die Zeile ab.
 * @param {Connection} conn
 */
export function leftoverHoldsCarriedItem(conn, uid, listUrl) {
  return uploadAttemptsAt(conn, { source: 'caldav', kind: 'item', uid, collectionUrl: listUrl }).some((attempt) => {
    const row = reloadRow(conn, 'shopping', attempt.row_id);
    return !!row && row.external_source === 'caldav' && row.external_uid === attempt.uid;
  });
}

/**
 * Entfernt die Reste von Aufgaben- und Einkaufs-Uploads, deren Antwort nie
 * ankam (#1882): die Notizen des Kontos, deren Zeile dort nicht mehr
 * hingehört (`todoAttemptState`). Was dabei gelesen, gelöscht oder stehen
 * gelassen wird, steht an `removeLeftoverUploads`.
 *
 * In jedem Lauf, und im Sofortversuch für jedes Konto, das er ohnehin
 * anfasst, VOR den Uploads: hat die Zeile inzwischen ein anderes Ziel in
 * diesem Konto, ist ihr Rest im Regelfall fort, bevor sie neu hinaufgeht. Und
 * die Regel hängt so an keiner Löschroute.
 *
 * Nur in Listen, die für das Konto eingeschaltet sind. Ein Einkaufsartikel
 * einer abgeschalteten Zuordnung gilt zwar als Rest (er wartet dort nicht),
 * bleibt damit aber unberührt; wird sie wieder eingeschaltet, wartet er
 * wieder, und der Lauf übernimmt das Objekt.
 *
 * DER REST EINER MITNAHME FÄLLT NUR, WENN DIE KOPIE BELEGT IST (#1700). Nach
 * einem Umzug steht für den alten Platz eine Notiz, und die Zeile zeigt auf
 * den neuen. Hat eine andere App die Kopie dort inzwischen gelöscht, wäre das
 * Objekt am alten Platz das letzte - es zu entfernen, nur weil die Zeile
 * woanders hinzeigt, nähme den Eintrag ganz fort, und der Prune danach die
 * Zeile. Vor dem DELETE wird deshalb der Platz GELESEN, auf den die Zeile
 * zeigt (`confirmCarriedCopy`); aus der Zeile geschlossen wird nichts.
 *
 * @param {Connection} conn
 * @param {object} client
 * @param {number} accountId
 * @param {{clientFor?: (accountId: number) => Promise<object|null>, stop?: object}} [opts]
 *        Client eines anderen Kontos - die Kopie kann dort liegen; Stoppsignal
 *        des Durchgangs (#2135)
 * @returns {Promise<number>} entfernte Objekte
 */
export function releaseLeftoverTodoUploads(conn, client, accountId, { clientFor = null, stop = null } = {}) {
  // Nur in Listen, die für dieses Konto eingeschaltet sind.
  const enabled = conn.prepare(
    'SELECT list_url FROM caldav_reminder_selection WHERE account_id = ? AND enabled = 1'
  ).all(accountId).map((r) => r.list_url);
  return removeLeftoverUploads(conn, client, {
    source: 'caldav', accountId, kinds: ['task', 'item'], stop,
    stateOf: (attempt) => todoAttemptState(conn, attempt.kind === 'item' ? 'shopping' : 'tasks', attempt),
    inScope: (url) => enabled.some((known) => sameCollection(known, url)),
    beforeRemove: (attempt) => confirmCarriedCopy(conn, attempt, client, accountId, clientFor),
    // Die Zeile ist anderswo Spiegel DERSELBEN UID (nach einer Mitnahme, #1700,
    // oder einem Upload, der seinem Ziel gefolgt ist): der Rest liegt dann
    // unter einer UID, die der Abruf dieser Zeile zuordnet. Fiele die Notiz
    // nach der Frist, obwohl der Server das Entfernen weiter ablehnt, läse der
    // Abruf zwei Objekte für eine Zeile - sie wechselte mit jedem Lauf die
    // Liste, über zwei Konten entstünde ein zweiter Artikel. Die Notiz bleibt,
    // bis das Objekt fort ist oder nachweislich ein anderes.
    keepWhileRefused: (attempt) => {
      const def = moduleDef(attempt.kind === 'item' ? 'shopping' : 'tasks');
      const now = conn.prepare(
        `SELECT external_source, external_uid FROM ${def.table} WHERE id = ?`
      ).get(attempt.row_id);
      return !!now && now.external_source === 'caldav' && now.external_uid === attempt.uid;
    },
    label: 'CalDAV-Todo',
  });
}

/**
 * Darf der Rest an der Adresse dieser Notiz entfernt werden? Gefragt für einen
 * Einkaufsartikel, der anderswo Spiegel DERSELBEN UID ist - der alte Platz
 * nach einer Mitnahme (#1700). Für alles andere gilt die Regel der Notizen
 * unverändert (`true`): die Zeile ist gelöscht oder lokal, der Rest ist ein
 * nie gebuchter Upload.
 *
 *   - Am Platz der Zeile liegt das Objekt mit ihrer UID (gerade gelesen):
 *     der Rest darf fort.
 *   - Dort liegt es NICHT: das Objekt an der Adresse der Notiz ist das, was
 *     der Server von diesem Eintrag noch führt. Es bleibt, die Zeile zeigt
 *     wieder darauf (Konto und Adresse der Notiz), die Notiz fällt, und der
 *     nächste Abruf stellt die Zeile auf die Liste dieser Server-Liste. Der
 *     Eintrag bleibt, wo der Server ihn führt.
 *   - Der Platz der Zeile ist nicht lesbar (Fehler, kein Client für das
 *     andere Konto): nichts wird entfernt, nichts umgeschrieben. Ein Fehler
 *     geht hoch; es gibt keinen Ersatzwert, der "liegt dort" behauptet.
 *
 * Nach dem Lesen wird die Zeile neu gelesen und in einem synchronen Schritt
 * geschrieben.
 * @param {Connection} conn
 */
async function confirmCarriedCopy(conn, attempt, client, accountId, clientFor) {
  if (attempt.kind !== 'item') return true;
  const mirrorElsewhere = (row) => !!row && row.external_source === 'caldav'
    && row.external_uid === attempt.uid && !!row.external_object_url && !!row.external_account_id;
  const row = reloadRow(conn, 'shopping', attempt.row_id);
  if (!mirrorElsewhere(row)) return true;

  const place = collectionUrlOf(row.external_object_url);
  const other = row.external_account_id === accountId
    ? client
    : (clientFor ? await clientFor(row.external_account_id) : null);
  if (!place || !other) return false;
  const copy = await inspectObjectAt(other, place, row.external_object_url, row.external_uid);
  if (copy.own) return true;

  return withTx(conn, () => {
    const now = reloadRow(conn, 'shopping', attempt.row_id);
    if (!mirrorElsewhere(now) || now.external_object_url !== row.external_object_url
        || now.external_account_id !== row.external_account_id) return false;
    conn.prepare(
      'UPDATE shopping_items SET external_account_id = ?, external_object_url = ? WHERE id = ?'
    ).run(attempt.account_id, attempt.object_url, now.id);
    settleUploadAttempt(conn, {
      source: 'caldav', accountId: attempt.account_id, kind: 'item', rowId: now.id, collectionUrl: attempt.collection_url,
    });
    log.warn(
      `Shopping item ${now.id} was carried to ${place}, but its entry is no longer there; `
      + `the one at ${attempt.object_url} is kept and the item follows it.`
    );
    return false;
  });
}

/** EINE Zeile je Liste, die in diesem Lauf abgelehnt hat - mit der Anzahl. */
/** EINE Zeile je nur lesbarer Liste, in die etwas wartet (#1840). */
function reportReadOnlyLists(readOnly, what) {
  for (const [listUrl, waiting] of readOnly) {
    log.warn(`Reminder list ${listUrl} is read-only for this account; `
      + `${waiting} ${what} stay local until it accepts new entries.`);
  }
}

function reportClosedLists(gate, what) {
  gate.report((listUrl, err, waiting) => log.warn(
    `Reminder list ${listUrl} is not accepting uploads (${err.message}); `
    + `${waiting} ${what} stay local and are tried again on the next run.`
  ));
}

/**
 * Ist die Liste JETZT für das Modul eingeschaltet (beim Einkauf: mit dieser
 * Zuordnung)? Synchron vor jedem Upload gefragt (#2947).
 * @param {Connection} conn
 * @param {number} accountId
 * @param {string} listUrl
 * @param {'tasks'|'shopping'} module
 * @param {number|null} [targetListId]
 */
function selectedListFor(conn, accountId, listUrl, module, targetListId = null) {
  return Boolean(conn.prepare(`
    SELECT 1 FROM caldav_reminder_selection
     WHERE account_id = ? AND list_url = ? AND enabled = 1 AND target_module = ?
       AND (? IS NULL OR target_list_id = ?)
  `).get(accountId, listUrl, module, targetListId, targetListId));
}

/**
 * Legt wartende Aufgaben auf dem Server an und macht sie damit zu Spiegeln.
 *
 * @param {Connection} conn
 * @param {object} client       tsdav-Client
 * @param {number} accountId
 * @param {string} module
 * @param {Map}    listsByUrl   Listen-URL → Collection des Servers
 * @param {{stop?: object}} [opts]  Stoppsignal des Durchgangs (#2135)
 * @returns {Promise<number>} erfolgreich hochgeladene Einträge
 */
export async function processPendingCreations(conn, client, accountId, module, listsByUrl, { stop = null } = {}) {
  const rows = pendingCreations(conn, accountId, module);
  if (rows.length === 0) return 0;

  // Das Stoppsignal des Durchgangs (#2135): nach einer kontoweiten Absage einer
  // früheren Phase geht auch kein Upload mehr hinaus.
  const gate = createUploadGate(stop);
  const readOnly = new Map();
  let done = 0;
  for (const listed of rows) {
    // Frisch lesen, durch dieselbe Auswahl (#1881): die Liste stammt von vor
    // der Schleife, und jeder Upload davor war ein await. Wer inzwischen
    // gelöscht wurde oder nicht mehr auf den Upload über dieses Konto wartet,
    // geht nicht hinauf - und sein Ziel, das jetzt ein anderes sein kann,
    // wird hier weder gelesen noch abgeräumt.
    if (!pendingCreations(conn, accountId, module, listed.id).length) continue;
    const fresh = reloadRow(conn, module, listed.id);
    if (!fresh) continue;

    // Die Collections stammen aus einem Abruf, der die Auswahl VOR seinem
    // await las (#2947): wurde die Liste seitdem abgewählt, gilt sie hier als
    // weg - wie in jedem Lauf, der nach dem Abwählen beginnt.
    const collection = selectedListFor(conn, accountId, fresh.target_caldav_list_url, 'tasks')
      ? listsByUrl.get(fresh.target_caldav_list_url)
      : undefined;
    if (!collection) {
      // Die Liste ist weg oder wurde abgewählt. Das Ziel stehen zu lassen hieße,
      // es bei jedem Lauf erneut zu versuchen; die Aufgabe bleibt lokal, was der
      // Zustand vor #695 war und keine Daten kostet.
      // Ausnahme (#1882): von dieser Aufgabe ging schon ein Upload in genau
      // diese Liste, und seine Antwort kam nie an. Ihr Objekt kann dort
      // liegen. Fiele jetzt ihr Ziel, gälte es als Rest und würde gelöscht -
      // abwählen heisst aber "nicht mehr abgleichen", nicht "auf dem Server
      // aufräumen". Das Ziel bleibt, die Notiz auch; ist die Liste wieder da,
      // übernimmt der Lauf das Objekt.
      // Gehört die Liste inzwischen dem anderen Modul, gilt die Notiz als
      // Rest (`todoAttemptState`), wird entfernt, und das Ziel fällt im
      // Durchgang danach.
      if (hasUploadAttempt(conn, {
        source: 'caldav', accountId, kind: uidKind(module), rowId: fresh.id,
        collectionUrl: fresh.target_caldav_list_url,
      })) {
        log.debug(`Reminder list ${fresh.target_caldav_list_url} is not available; task ${fresh.id} has an unconfirmed upload there and keeps its target.`);
        continue;
      }
      log.warn(`Reminder list ${fresh.target_caldav_list_url} is not available, keeping task ${fresh.id} local.`);
      clearCreationTarget(conn, fresh);
      continue;
    }

    // Die Liste hat in diesem Lauf schon abgelehnt: nicht für jede wartende
    // Aufgabe dieselbe Absage abholen.
    if (gate.isClosed(collection.url)) continue;

    // Nimmt die Liste laut ihren Rechten keine neuen Einträge an (#1840),
    // geht keine Anfrage hinaus, und das Ziel bleibt stehen: die Aufgabe
    // wartet, die Einstellungen nennen sie neben der Liste.
    if (!acceptsNewEntries(collection)) {
      readOnly.set(collection.url, (readOnly.get(collection.url) || 0) + 1);
      continue;
    }

    try {
      // Das Ziel räumt die Buchung selbst ab, wenn die Aufgabe Spiegel wird
      // (`bookTodoUpload`) - nicht hier, nach dem await: dann stünde dort
      // womöglich schon das Ziel, das während der Anfrage gewählt wurde.
      const booked = await uploadNewTodo(conn, client, collection, module, fresh, accountId);
      if (booked === 'mirrored') {
        done++;
      } else if (booked === null) {
        log.error(`Could not build a VTODO for task ${fresh.id}, keeping it local.`);
        clearCreationTarget(conn, fresh);
      }
    } catch (err) {
      // Kein Zähler und kein Aufgeben: anders als eine Änderung hat ein Upload
      // keinen Stand, der veralten könnte. Er bleibt vorgemerkt und läuft im
      // nächsten Lauf mit, so lange bis er durchgeht oder das Ziel verschwindet.
      if (!gate.refused(collection.url, err)) {
        log.warn(`Could not upload task ${fresh.id} to ${fresh.target_caldav_list_url}: ${err.message}`);
      }
    }
  }
  reportReadOnlyLists(readOnly, 'task(s)');
  reportClosedLists(gate, 'task(s)');
  return done;
}

/**
 * Hier angelegte Einkaufsartikel einer gespiegelten Liste hochladen (#831).
 *
 * Ein Einkaufsartikel trägt - anders als eine Aufgabe - kein eigenes Ziel: die
 * Zuordnung Server-Liste ↔ Yuvomi-Liste steht schon in
 * caldav_reminder_selection, und genau sie ist die Zielangabe. Deshalb braucht
 * dieser Weg weder Zielspalten noch eine Migration; Kandidat ist jeder Artikel
 * der zugeordneten Liste, der noch kein Spiegel ist.
 *
 * Ohne das war die Rückrichtung für den Einkauf halb da: Umbenennen, Abhaken und
 * Löschen liefen über processPendingUpdates/-Deletions zum Server, ein neu
 * angelegter Artikel blieb aber für immer lokal - die Liste lief nach jedem
 * neuen Eintrag auseinander, obwohl die Oberfläche einen Zwei-Wege-Sync
 * verspricht.
 *
 * @param {Connection} conn
 * @param {object} client      tsdav-Client
 * @param {number} accountId
 * @param {Array<{listUrl: string, targetListId: number}>} targets  aktive Zuordnungen
 * @param {Map}    listsByUrl  Listen-URL → Collection des Servers
 * @param {{stop?: object}} [opts]  Stoppsignal des Durchgangs (#2135)
 * @returns {Promise<number>} erfolgreich hochgeladene Artikel
 */
export async function processPendingShoppingCreations(conn, client, accountId, targets, listsByUrl, { stop = null } = {}) {
  const gate = createUploadGate(stop);
  const readOnly = new Map();
  let done = 0;
  for (const { listUrl, targetListId } of targets) {
    if (!targetListId) continue;
    const collection = listsByUrl.get(listUrl);
    if (!collection) continue;
    // Nur lesbar (#1840): die Artikel bleiben lokal und warten, siehe oben.
    if (!acceptsNewEntries(collection)) {
      const waiting = pendingShoppingCreations(conn, targetListId, accountId).length;
      if (waiting) readOnly.set(collection.url, waiting);
      continue;
    }

    for (const row of pendingShoppingCreations(conn, targetListId, accountId)) {
      if (gate.isClosed(collection.url)) continue;
      // Noch dieselbe eingeschaltete Zuordnung (#2947)? Die Ziele wurden vor dem
      // Listenabruf gelesen, und jeder Upload davor war ein await.
      if (!selectedListFor(conn, accountId, listUrl, 'shopping', targetListId)) break;
      const fresh = reloadRow(conn, 'shopping', row.id);
      // Zwischenzeitlich gelöscht, schon gespiegelt oder in eine andere Liste
      // gewandert (#1881): dann wartet er nicht mehr auf den Upload HIERHER.
      if (!fresh || fresh.external_source !== 'local' || fresh.list_id !== targetListId) continue;

      try {
        const booked = await uploadNewTodo(conn, client, collection, 'shopping', fresh, accountId);
        if (booked === 'mirrored') done++;
        else if (booked === null) log.error(`Could not build a VTODO for shopping item ${fresh.id}, keeping it local.`);
      } catch (err) {
        // Wie oben: bleibt lokal und läuft im nächsten Lauf wieder mit.
        if (!gate.refused(collection.url, err)) {
          log.warn(`Could not upload shopping item ${fresh.id} to ${listUrl}: ${err.message}`);
        }
      }
    }
  }
  reportReadOnlyLists(readOnly, 'shopping item(s)');
  reportClosedLists(gate, 'shopping item(s)');
  return done;
}
