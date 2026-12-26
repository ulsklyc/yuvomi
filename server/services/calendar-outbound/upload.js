// --------------------------------------------------------
// Ausgehende Kalender-Operationen: der erste Upload eines lokalen Termins
// (CalDAV-Konten und iCloud) und der Upload, dessen Antwort nie ankam (S4).
// Überblick: server/services/calendar-outbound.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { ownUid, ownUploadRowId, parseOwnUid, findObjectWithUid } from '../../utils/own-uid.js';
import { collectionUrlOf } from '../../utils/caldav-client.js';
import {
  noteUploadAttempt, settleUploadAttempt, uploadAttemptsAt, removeLeftoverUploads,
} from '../caldav-upload-attempts.js';
import { mirroredFieldsChanged, sameCalendarUrl } from './policy.js';
import { queueDeletion, dropDeletion, reloadEvent, calendarExternalId } from './queue.js';

const log = createLogger('CalendarOutbound');

// --------------------------------------------------------
// Anlegen: lokaler Termin → CalDAV-Server (CalDAV-Konten und iCloud)
// --------------------------------------------------------

/**
 * UID, unter der diese Installation einen hier angelegten Termin hochlädt.
 * Schon gespiegelte Termine behalten `oikos-<id>@oikos.local`; das Muster und
 * seine Begründung stehen in `server/utils/own-uid.js`.
 * @param {import('./queue.js').Connection} conn
 */
export function eventUidFor(conn, eventId) {
  return ownUid('event', eventId, conn);
}

/**
 * Lädt einen lokalen Termin hoch.
 *
 * Meldet der Server 412, ist der Name vergeben. Trägt das Objekt dort unsere
 * UID, kam ein früherer PUT an und nur seine Antwort ging verloren: es wird
 * übernommen (`adopted`), und der Aufrufer merkt den lokalen Stand als Änderung
 * vor, statt zu raten, was dort liegt. Jede andere Absage geht als Fehler hoch.
 *
 * VOR der Anfrage wird der Upload notiert (#1882, `caldav-upload-attempts.js`):
 * geht die Antwort verloren, belegt die Notiz, dass von diesem Termin etwas an
 * diesem Platz liegen kann. Sie fällt mit der Buchung (`bookEventUpload`) - der
 * Aufrufer MUSS danach buchen - und nie, weil der Versuch scheiterte.
 *
 * @param {import('./queue.js').Connection} conn
 * @param {object} attempt
 * @param {string} attempt.source      'caldav' | 'apple'
 * @param {number} attempt.eventId     die Zeile, die hinaufgeht
 * @param {number} [attempt.accountId] bei CalDAV das Konto, über das sie geht
 * @returns {Promise<{objectUrl: string, adopted: boolean}>}
 */
export async function uploadNewEvent(conn, client, calendar, uid, ics, { source, eventId, accountId = null } = {}) {
  const filename      = `${uid}.ics`;
  const collectionUrl = String(calendar.url).replace(/\/?$/, '/');
  const objectUrl     = `${collectionUrl}${filename}`;
  const place = { source, accountId, kind: 'event', rowId: eventId, collectionUrl: calendar.url };
  // Synchron und unmittelbar vor der Anfrage; wirft, wenn Angaben fehlen -
  // dann geht auch nichts hinaus.
  noteUploadAttempt(conn, { ...place, uid, objectUrl });
  try {
    await client.createCalendarObject({ calendar, filename, iCalString: ics });
    return { objectUrl, adopted: false };
  } catch (err) {
    if (err?.status !== 412) throw err;
    // Die UID wird im Objekt GELESEN, nicht aus dem Dateinamen geschlossen;
    // liegt dort etwas anderes, bleibt es unangetastet und der Termin lokal.
    // Gemerkt wird die eigene, berechnete Adresse, nicht eine vom Server genannte.
    if (!(await findObjectWithUid(client, collectionUrl, objectUrl, uid))) throw err;
    return { objectUrl, adopted: true };
  }
}

/**
 * Macht den lokalen Termin zum Spiegel seines Uploads. Objekt-URL und
 * Kalenderzuordnung werden gleich festgehalten: ohne sie wäre der Termin für
 * spätere Änderungen und Löschungen unerreichbar, bis ihn der nächste Abruf
 * wiederfindet (#593).
 *
 * `color_modified` geht mit hoch: die Farbe, die als CSS3-Name hinausging, ist
 * unsere. Der Name ist eine verlustbehaftete Abbildung des Hex-Werts, und ohne
 * das Flag holte der nächste Abruf genau ihn zurück (#899). Ein Termin ohne
 * eigene Farbe behält seinen Zustand.
 *
 * `adopted`: das Objekt lag schon dort (siehe `uploadNewEvent`); dann geht der
 * lokale Stand als Änderung hinterher.
 *
 * `accountId`: bei CalDAV das Konto, über das der Upload lief; ihm gehört der
 * Termin danach.
 *
 * `moveTo`: der Kalender, in den der Termin von hier aus weiterziehen soll
 * (#1881, siehe `bookEventUpload`). Im selben Schreibvorgang vorgemerkt.
 *
 * @param {import('./queue.js').Connection} conn
 * @returns {boolean} true, wenn die Zeile umgeschrieben wurde
 */
export function markEventUploaded(conn, eventId, { source, uid, objectUrl, calRefId, adopted = false, onlyIfLocal = false, accountId = null, moveTo = null, snapshot }) {
  // Ein CalDAV-Upload macht die Zeile zum Termin DIESES Kontos (#1860). Die
  // Spalte steht nur im CalDAV-Statement: Apple kennt kein Konto und lässt sie
  // unberührt.
  const forCaldav = source === 'caldav';
  if (forCaldav && accountId == null) {
    log.error(`markEventUploaded('caldav') was called without an account for event ${eventId}. This is a bug in the caller; the row stays local.`);
    return false;
  }
  return conn.prepare(`
    UPDATE calendar_events
    SET external_source = ?, external_calendar_id = ?, local_calendar_id = NULL,
        external_object_url = ?, calendar_ref_id = ?,${forCaldav ? '\n        caldav_account_id = ?,' : ''}
        -- Ein Upload belegt nichts (#1839): gesehen setzt nur der Abruf.
        seen_on_server = 0,
        color_modified = CASE WHEN color IS NOT NULL THEN 1 ELSE color_modified END,
        outbound_dirty = CASE WHEN ? = 1 THEN 1 ELSE outbound_dirty END,
        outbound_move_to = COALESCE(?, outbound_move_to),
        outbound_attempts = CASE WHEN ? = 1 THEN 0 ELSE outbound_attempts END,
        outbound_snapshot = CASE WHEN ? = 1 THEN ? ELSE outbound_snapshot END
    WHERE id = ?
      AND (? = 0 OR external_source = 'local')
  `).run(
    source, uid, objectUrl, calRefId, ...(forCaldav ? [accountId] : []),
    adopted ? 1 : 0, moveTo, adopted || moveTo ? 1 : 0,
    snapshot !== undefined ? 1 : 0, snapshot ?? null, eventId, onlyIfLocal ? 1 : 0
  ).changes > 0;
}

/**
 * Bucht das Ergebnis eines Uploads - gegen den Stand von JETZT, nicht gegen
 * den, aus dem die Anfrage gebaut wurde (#1862).
 *
 * Zwischen dem Lesen der Zeile und hier liegt die Anfrage an den Server, und
 * in der Zeit läuft die App weiter:
 *
 *   - Die Zeile ist weg: der Nutzer hat den Termin gelöscht. Für eine lokale
 *     Zeile merkt die Löschroute nichts vor (es gab noch nichts zu löschen),
 *     das Objekt läge also für immer oben, und der nächste Abruf holte den
 *     gelöschten Termin als neue Zeile zurück. Das gerade angelegte Objekt
 *     wird deshalb zum Löschen vorgemerkt - bei CalDAV für das Konto, über
 *     das der Upload lief.
 *   - Die Zeile wurde bearbeitet: oben liegt der Stand von vor der
 *     Bearbeitung. Eine lokale Zeile merkt auch das nicht vor. Sie würde zum
 *     sauberen Spiegel, und der nächste Abruf überschriebe die Bearbeitung mit
 *     dem alten Stand. Sie wird Spiegel UND als geändert vorgemerkt.
 *   - Die Zeile ist nicht mehr lokal (ein anderer Weg hat sie inzwischen zum
 *     Spiegel gemacht): nichts wird überschrieben.
 *   - Das Ziel wurde gewechselt (#1881, nur wo ein Termin sein Ziel selbst
 *     trägt, also CalDAV). Eine lokale Zeile merkt auch das nicht vor: die
 *     Route kennt für sie weder Umzug noch Löschung. Gebucht gegen das Ziel
 *     der ANFRAGE, wäre sie sauberer Spiegel in einem Kalender, den niemand
 *     mehr gewählt hat, und das neue Ziel gälte nie - auch ein erneutes
 *     Speichern merkte nichts vor, weil sich dabei kein Ziel mehr ändert.
 *       - Anderer Kalender desselben Kontos: die Zeile wird Spiegel dort, wo
 *         das Objekt liegt, und der Umzug ins neue Ziel ist vorgemerkt.
 *       - Kein Ziel oder ein anderes Konto: das gerade angelegte Objekt wird
 *         zum Löschen vorgemerkt, die Zeile bleibt lokal und behält ihr neues
 *         Ziel. Ein Umzug über Konten hinweg ist kein Umzug (Anlegen und
 *         Löschen laufen über EIN Konto); das andere Konto lädt sie hoch,
 *         wenn es an der Reihe ist.
 *   - Die Zeile wartet gar nicht mehr auf diesen Upload (#1926, nur wo der
 *     Aufrufer das fragen lässt: `wantsUploadHere`). Die alte Apple-Verbindung
 *     kennt kein Ziel am Termin, aber eine Auswahl: hinauf geht, was in keinem
 *     oder im Standardkalender liegt. Wer inzwischen in einen anderen lokalen
 *     Kalender verschoben wurde, bleibt lokal und BEHÄLT ihn - gebucht verlöre
 *     er ihn (ein Spiegel trägt keinen) und läge bei iCloud, obwohl der
 *     Haushalt ihn gerade lokal gestellt hat. Das angelegte Objekt wird zum
 *     Löschen vorgemerkt.
 *
 * Wird die Zeile Spiegel, ist das Objekt an dieser Stelle ab jetzt gewollt:
 * ein Löschauftrag, der aus einem früheren Zielwechsel noch für genau dieses
 * Objekt wartet, fällt (`keepOwnUpload`). Sonst nähme er der Zeile ihr
 * Objekt wieder weg, sobald der Server das Löschen zulässt.
 *
 * Synchron: zwischen dem Nachladen und dem Schreiben liegt kein await, und
 * jeder Ausgang ist EIN Schreibvorgang an der Zeile oder am Löschauftrag.
 *
 * Mit jeder Buchung fällt die Notiz des Uploads (#1882): die Antwort ist
 * angekommen und verarbeitet. Bei `unchanged` bleibt sie stehen - über das
 * Objekt wurde nichts entschieden, das tut `releaseLeftoverUploads` am Stand
 * der Zeile.
 *
 * @param {import('./queue.js').Connection} conn
 * @param {object} sent  die Zeile, aus der die Anfrage gebaut wurde
 * @param {object} what  wie `markEventUploaded`, dazu `calendarUrl`
 * @param {(row: object) => boolean} [what.wantsUploadHere]  wartet die Zeile
 *   JETZT noch auf diesen Upload? Die Antwort gibt die Auswahl, aus der der
 *   Aufrufer seine Termine nimmt - keine zweite, ähnliche Bedingung hier
 *   (wie `releaseLeftoverUploads`, das dieselbe Frage für den Upload stellt,
 *   dessen Antwort nie ankam). Ohne sie entscheidet allein das Ziel.
 * @returns {'mirrored'|'deleted'|'released'|'unchanged'}
 */
export function bookEventUpload(conn, sent, { source, uid, objectUrl, calRefId, calendarUrl, adopted = false, accountId = null, wantsUploadHere = null, snapshot }) {
  const booked = () => settleUploadAttempt(conn, { source, accountId, kind: 'event', rowId: sent.id, collectionUrl: calendarUrl });
  const now = reloadEvent(conn, sent.id);
  if (!now) {
    queueDeletion(conn, { source, calendarExternalId: calendarUrl, eventExternalId: uid, objectUrl, accountId });
    booked();
    log.info(`Event ${sent.id} was deleted while its upload was in flight, queued the deletion of ${uid}.`);
    return 'deleted';
  }
  if (now.external_source !== 'local') return 'unchanged';

  const wanted = uploadTargetNow(now, { source, calendarUrl, accountId, wantsUploadHere });
  if (wanted.released) {
    queueDeletion(conn, { source, calendarExternalId: calendarUrl, eventExternalId: uid, objectUrl, accountId });
    booked();
    log.info(`Event ${sent.id} stopped waiting for this upload while it was in flight (its target or its calendar was changed), queued the deletion of ${uid} in ${calendarUrl}.`);
    return 'released';
  }

  // Spiegel und Umzug in EINEM Schreibvorgang: ein Spiegel ohne den Umzug
  // wäre genau der Zustand, den #1881 beschreibt.
  const edited = mirroredFieldsChanged(sent, now);
  // Der Sende-Schnappschuss (#1956) nur, wenn das Objekt oben unseres ist:
  // nach einer Uebernahme (412 auf den eigenen Namen) liegt dort ein frueherer
  // Upload, und der naechste Push schreibt ihn ohnehin neu.
  const mirrored = markEventUploaded(conn, sent.id, {
    source, uid, objectUrl, calRefId, adopted: adopted || edited, onlyIfLocal: true, accountId,
    moveTo: wanted.moveTo, snapshot: adopted ? null : (snapshot ?? null),
  });
  if (!mirrored) return 'unchanged';
  keepOwnUpload(conn, { source, calendarUrl, uid });
  booked();
  if (wanted.moveTo) {
    log.info(`The target of event ${sent.id} was changed while its upload was in flight, queued its move to ${wanted.moveTo}.`);
  }
  return 'mirrored';
}

/**
 * Das Objekt eines eigenen Uploads in diesem Kalender ist ab jetzt gewollt
 * (#1881): Löschaufträge für genau diese UID in genau diesem Kalender fallen.
 *
 * Über ALLE Konten, anders als `dropDeletionsIn`. Die UID ist die dieser
 * Installation für diese eine Zeile, ein Auftrag für sie kann also nur aus
 * einem früheren Upload derselben Zeile stammen - auch der eines ANDEREN
 * Kontos, das denselben Kalender führt: wechselt das Ziel während des Uploads
 * von Konto A auf Konto B mit demselben Kalender, übernimmt B das Objekt, und
 * der Auftrag von A löschte es ihm sonst im nächsten Lauf weg.
 * @param {import('./queue.js').Connection} conn
 */
function keepOwnUpload(conn, { source, calendarUrl, uid }) {
  if (!source || !calendarUrl || !uid) return;
  // Der Kalender entscheidet, nicht seine Schreibweise: zwei Konten können ihn
  // mit und ohne Schlussstrich führen (wie `keepOwnUpload` der Aufgaben).
  const waiting = conn.prepare(
    'SELECT id, calendar_external_id FROM calendar_pending_deletions WHERE source = ? AND event_external_id = ?'
  ).all(source, uid);
  for (const row of waiting) {
    if (row.calendar_external_id && sameCalendarUrl(row.calendar_external_id, calendarUrl)) dropDeletion(conn, row.id);
  }
}

/**
 * Wohin will die Zeile JETZT, gemessen an dem Upload, der gerade ankam (#1881)?
 *
 * Ein Ziel trägt nur der CalDAV-Termin: als Paar aus Konto und Kalender.
 * Apple lädt in den ersten verfügbaren Kalender, es gibt nichts zu wechseln -
 * dort entscheidet allein, ob die Zeile überhaupt noch wartet (#1926). Diese
 * Frage beantwortet der Aufrufer aus seiner eigenen Auswahl
 * (`wantsUploadHere`); wer sie nicht stellt, bekommt die Antwort von vorher.
 *
 * @returns {{released: boolean, moveTo: string|null}}
 *   `released`: die Zeile will nicht (mehr) über dieses Konto hinaus;
 *   `moveTo`: sie will in einen anderen Kalender desselben Kontos
 */
function uploadTargetNow(now, { source, calendarUrl, accountId, wantsUploadHere = null }) {
  if (typeof wantsUploadHere === 'function' && !wantsUploadHere(now)) return { released: true, moveTo: null };
  if (source !== 'caldav') return { released: false, moveTo: null };
  const target = now.target_caldav_calendar_url || null;
  if (!target || now.target_caldav_account_id !== accountId) return { released: true, moveTo: null };
  // Derselbe Kalender in anderer Schreibweise (mit und ohne Schlussstrich) ist
  // kein Umzug: der legte im Ziel an und löschte in der Quelle - dasselbe Objekt.
  return { released: false, moveTo: sameCalendarUrl(target, calendarUrl) ? null : target };
}

/**
 * Der Inbound-Weg der Übernahme: der Abruf sieht ein Objekt mit der UID dieser
 * Installation, dessen Zeile noch lokal ist - der PUT kam an, die Antwort
 * nicht. In die bestehende Zeile übernehmen, statt eine zweite anzulegen.
 * Endzustand wie nach dem 412 im Upload: gespiegelt und als geändert vorgemerkt.
 *
 * DIE UID KOMMT VOM SERVER UND IST KEIN AUSWEIS. Die Installationskennung
 * steht in jeder UID auf jedem Server, mit dem je synchronisiert wurde; wer in
 * einen Kalender schreiben darf, kann ein Objekt mit einer UID im Muster
 * dieser Installation und einer beliebigen Zeilen-Id hinlegen. Die UID benennt
 * deshalb nur, WELCHER Termin gemeint sein könnte. Übernommen wird er allein
 * nach dem lokalen Stand: `isWaitingHere` muss bestätigen, dass genau dieser
 * Termin JETZT auf seinen Upload in genau DIESEN Kalender wartet - aus
 * derselben Auswahl, aus der der Upload seine Termine nimmt. Dann erfährt der
 * Server nichts, was er nicht im selben Lauf per PUT bekäme. Sonst würde ein
 * fremder, privater oder für ein anderes Konto bestimmter Termin an diesen
 * Kalender gebunden und sein Inhalt mit dem nächsten Outbound hinaufgetragen.
 *
 * Der Serverinhalt überschreibt beim Übernehmen nichts: Felder, Sichtbarkeit
 * und Zuweisung bleiben die lokalen.
 *
 * @param {import('./queue.js').Connection} conn
 * @param {object}   p
 * @param {string}   p.source          'caldav' | 'apple'
 * @param {string}   p.uid             UID aus dem Serverobjekt
 * @param {string}   p.objectUrl       Adresse des Objekts laut Server
 * @param {string}   p.calendarUrl     Kalender, der gerade abgerufen wird
 * @param {number}   p.calRefId
 * @param {number}   [p.accountId]     CalDAV-Konto, das gerade abgerufen wird
 * @param {(eventId: number) => boolean} p.isWaitingHere
 * @returns {boolean} true, wenn eine Zeile übernommen wurde
 */
export function adoptOwnEventUpload(conn, { source, uid, objectUrl, calendarUrl, calRefId, isWaitingHere, accountId = null }) {
  const eventId = ownUploadRowId(uid, 'event', conn);
  if (!eventId || !objectUrl || !calendarUrl || typeof isWaitingHere !== 'function') return false;
  // Exakt die UID, die wir für diesen Termin erzeugen würden.
  if (uid !== eventUidFor(conn, eventId)) return false;
  // Das Objekt liegt in dem Kalender, der gerade abgerufen wird - nicht an
  // einer Adresse, die der Server frei gewählt hat.
  if (!sameCalendarUrl(collectionUrlOf(objectUrl), calendarUrl)) return false;
  if (!isWaitingHere(eventId)) return false;

  const adopted = markEventUploaded(conn, eventId, {
    source, uid, objectUrl, calRefId, adopted: true, onlyIfLocal: true, accountId,
  });
  if (adopted) {
    keepOwnUpload(conn, { source, calendarUrl, uid });
    // Übernommen ist gebucht: die Notiz des Uploads fällt (#1882).
    settleUploadAttempt(conn, { source, accountId, kind: 'event', rowId: eventId, collectionUrl: calendarUrl });
    log.info(`Adopted the earlier upload of event ${eventId} (${uid}).`);
  }
  return adopted;
}

// --------------------------------------------------------
// Der Upload, dessen Antwort nie ankam (#1882)
// --------------------------------------------------------

/**
 * Wartet ein lokaler CalDAV-Termin auf den Upload an diesen Platz? Massgeblich
 * ist sein Ziel, das Paar aus Konto und Kalender - nicht, ob der Kalender
 * gerade eingeschaltet ist: ein abgewähltes Ziel bleibt stehen und wartet.
 * iCloud kennt kein Ziel an der Zeile; dort fragt der Aufrufer selbst.
 */
function wantsCaldavUploadAt(row, attempt) {
  return row.target_caldav_account_id === attempt.account_id
    && !!row.target_caldav_calendar_url
    && sameCalendarUrl(row.target_caldav_calendar_url, attempt.collection_url);
}

/**
 * Wie steht die Zeile JETZT zu dem Objekt, das ein nie gebuchter Upload an
 * diesem Platz hinterlassen haben kann?
 *
 *   waiting  - sie ist lokal und will weiter genau dorthin: der nächste Upload
 *              oder der Abruf übernimmt das Objekt.
 *   mirrored - sie ist Spiegel an genau diesem Platz (über einen anderen Weg
 *              gebucht, etwa von einem zweiten Konto mit demselben Kalender,
 *              oder unter der anderen Quelle, wenn derselbe Kalender als
 *              CalDAV-Konto UND über iCloud verbunden ist): das Objekt ist
 *              ihres.
 *   leftover - alles andere: die Zeile ist gelöscht, hat ein anderes oder kein
 *              Ziel, oder ist woanders Spiegel. Dann gehört das Objekt dort zu
 *              nichts mehr, und der Abruf darf es nicht als Termin lesen.
 *
 * Synchron, aus dem Stand von jetzt.
 * @param {import('./queue.js').Connection} conn
 */
function uploadAttemptState(conn, attempt, wantsUploadHere) {
  const row = reloadEvent(conn, attempt.row_id);
  if (!row) return 'leftover';
  if (row.external_source === 'local') {
    const waiting = wantsUploadHere ? wantsUploadHere(row, attempt.collection_url) : wantsCaldavUploadAt(row, attempt);
    return waiting ? 'waiting' : 'leftover';
  }
  if (row.external_calendar_id === attempt.uid
      && sameCalendarUrl(calendarExternalId(conn, row), attempt.collection_url)) {
    return 'mirrored';
  }
  return 'leftover';
}

/**
 * Für den Abruf: liegt für das Objekt mit dieser UID in diesem Kalender eine
 * Notiz vor, deren Upload nie gebucht wurde und die NICHT schon aufgegangen
 * ist (die Zeile ist nicht Spiegel an diesem Platz)? Dann ist das Objekt kein
 * Eintrag wie jeder andere: der Aufrufer darf es nur noch ÜBERNEHMEN
 * (`adoptOwnEventUpload`, für die Zeile, die genau hier wartet) - sonst weder
 * importieren noch einer Zeile zuordnen. Entfernt wird es von
 * `releaseLeftoverUploads`, für das Konto, dem die Notiz gehört.
 *
 * Über ALLE Konten der Quelle gefragt: führen zwei Konten denselben Kalender,
 * sieht der Abruf des einen das Objekt, das über das andere hinaufging, und
 * importierte den gelöschten Termin sonst für einen Lauf.
 *
 * Der Beleg ist die lokale Notiz, nicht die UID (`caldav-upload-attempts.js`).
 * Ohne Notiz ist das Objekt ein Eintrag wie jeder andere.
 *
 * Frisch je Objekt gefragt, nicht einmal je Lauf: die Zeile kann fallen,
 * während der Lauf noch den Server liest.
 *
 * Ein Lesefehler wirft (#3181): "keine Notiz" holte einen gelöschten Termin
 * zurück. Aufrufer fragen VOR ihrem catch je Termin - ein dort übersprungener
 * zählte nicht als gesehen, und der Prune löschte seine Zeile.
 *
 * @param {import('./queue.js').Connection} conn
 * @param {object} p
 * @param {string} p.source
 * @param {string} p.uid          UID aus dem Serverobjekt
 * @param {string} p.calendarUrl  Kalender, der gerade abgerufen wird
 * @returns {boolean}
 */
export function isUnbookedOwnUpload(conn, { source, uid, calendarUrl }) {
  // Billig zuerst: das Muster der UID, ohne Datenbank. Fast jedes Objekt
  // eines Kalenders scheidet hier aus.
  const parsed = parseOwnUid(uid);
  if (!parsed || parsed.kind !== 'event' || parsed.installation === null) return false;
  const attempts = uploadAttemptsAt(conn, { source, kind: 'event', uid, collectionUrl: calendarUrl });
  // `waiting` und `leftover` zählen beide: was mit einer wartenden Zeile
  // geschieht, entscheidet die Übernahme, nicht der Import.
  return attempts.some((attempt) => uploadAttemptState(conn, attempt, () => true) !== 'mirrored');
}

/**
 * Entfernt die Reste von Termin-Uploads, deren Antwort nie ankam (#1882): die
 * Notizen dieser Verbindung, deren Zeile dort nicht mehr hingehört
 * (`uploadAttemptState`). Was dabei gelesen, gelöscht oder stehen gelassen
 * wird, steht an `removeLeftoverUploads`.
 *
 * Aufgerufen im vollen Lauf nach dem Abruf, nicht im Sofortversuch und nicht
 * aus einer Route: die Regel hängt so an keiner Löschroute - gleich auf
 * welchem Weg die Zeile fiel, der nächste Lauf findet die Notiz.
 *
 * @param {import('./queue.js').Connection} conn
 * @param {object} client
 * @param {object} p
 * @param {string} p.source
 * @param {number} [p.accountId]
 * @param {(row: object, calendarUrl: string) => boolean} [p.wantsUploadHere]
 *        iCloud: will diese lokale Zeile weiter hinauf?
 * @param {Set<string>} [p.calendarUrls]  die in diesem Lauf abgerufenen Kalender
 * @param {object} [p.stop]  Stoppsignal des Durchgangs (#2135)
 * @returns {Promise<number>} entfernte Objekte
 */
export function releaseLeftoverUploads(conn, client, { source, accountId = null, wantsUploadHere = null, calendarUrls = null, stop = null }) {
  return removeLeftoverUploads(conn, client, {
    source, accountId, kinds: ['event'], stop,
    stateOf: (attempt) => uploadAttemptState(conn, attempt, wantsUploadHere),
    inScope: calendarUrls
      ? (url) => [...calendarUrls].some((known) => sameCalendarUrl(known, url))
      : null,
    label: source === 'apple' ? 'Apple' : 'CalDAV',
  });
}
