// --------------------------------------------------------
// Einen Termin aus iCloud nehmen, der in Yuvomi bleibt (ältere
// Apple-Verbindung).
//
// Die Zeile bleibt 'apple', bis das Löschen dort belegt ist. Erst dann wird
// sie mit ihren geänderten Vorkommen lokal, im selben Schreibvorgang, der den
// Auftrag erledigt. Vorher weiß jeder Lauf, dass das Objekt oben zu dieser
// Zeile gehört: es kommt nicht als zweiter Termin zurück, und eine Änderung
// vom iPhone geht nicht verloren.
//
// Gelöscht wird nur der Stand, den Yuvomi kennt (If-Match). Hat ihn jemand
// geändert, holt der Durchgang ihn erst und löscht dann. Gibt er auf, bleibt
// der Termin mit iCloud verbunden und so sichtbar, wie er ist.
//
// Welche Zeilen gerade gehen: calendar-outbound/leaving.js.
// --------------------------------------------------------

import { createLogger } from '../logger.js';
import { withTx } from '../db/tx.ts';
import { VISIBILITY_VALUES, visibleWhere } from '../authorize/index.ts';
import * as outbound from './calendar-outbound/index.js';
import { backToLocal } from './calendar-prune.js';
import { withoutNamed } from './birthday-people.ts';
import { setEventAssignments } from './event-assignments.ts';
import { appleCredentials } from './apple-credentials.js';
import { startReread, storeImportedExceptions } from './imported-occurrence-key.js';
import { rekeySeriesAfterUpdate } from './calendar-occurrence-overrides.js';
import { householdTimeZone } from '../utils/timezone.js';
import { collectionUrlOf, sameObjectAddress } from '../utils/caldav-client.js';

/** @typedef {import('./calendar-outbound/queue.js').Connection} Connection */
/** @typedef {{ url: string, etag?: string, data?: string }} DavObject */
/** @typedef {{ mayWidenAttachment?: any }} AttachmentRights */

const log = createLogger('Apple');

const readEvent = (/** @type {Connection} */ conn, /** @type {number} */ id) =>
  /** @type {any} */ (conn.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));

/**
 * Sehen alle im Haushalt diesen Termin?
 * @param {Connection} conn
 * @param {number} id
 */
export function everyoneSees(conn, id) {
  return !!conn.prepare(`SELECT 1 FROM calendar_events e WHERE e.id = ? AND ${visibleWhere('events', 'e', 'NULL')}`).get(id);
}

/** @param {Connection} conn @param {number} id @param {number} viewerId */
function sees(conn, id, viewerId) {
  return !!conn.prepare(`SELECT 1 FROM calendar_events e WHERE e.id = @id AND ${visibleWhere('events', 'e', '@viewerId')}`).get({ id, viewerId });
}

// ── Der Wunsch ──────────────────────────────────────────

/**
 * Warum dieser Termin nicht aus iCloud genommen werden kann, sonst null.
 * @param {Connection} conn
 * @param {any} event
 * @param {{ connected: boolean }} state steht die Verbindung zu iCloud?
 * @returns {'part-of-series' | 'no-way-there' | null}
 */
export function removalRefusal(conn, event, { connected }) {
  // Dieselbe Frage wie vor dem Löschen (queueEventDeletion): das Objekt ginge.
  if (outbound.sharedObjectOf(conn, event)) return 'part-of-series';
  const reachable = event.external_calendar_id && (event.external_object_url || event.calendar_ref_id);
  return reachable && connected ? null : 'no-way-there';
}

/**
 * Was eine Bearbeitung dieses Termins für seinen Verbleib in iCloud heißt, in
 * der Transaktion des Aufrufers: `remove: true` merkt das Entfernen vor; wieder
 * für alle sichtbar, fällt eine Vormerkung, und er bleibt, wo er ist. Hat iCloud
 * es abgelehnt, nimmt auch ein ausdrückliches `remove: false` den Wunsch zurück,
 * und der Termin gleicht wieder ab. Ohne Angabe bleibt der Merker.
 *
 * Solange er wartet und danach gilt für seine geänderten Vorkommen, was für
 * die Serie gilt: sie liegen im selben Objekt.
 *
 * @param {Connection} conn
 * @param {any} before die Zeile vor der Bearbeitung
 * @param {{ remove?: boolean } & AttachmentRights} options
 */
export function afterAppleEdit(conn, before, { remove, mayWidenAttachment } = {}) {
  if (before.external_source !== 'apple') return;
  const event = readEvent(conn, before.id);
  if (remove) {
    if (!outbound.queueEventDeletion(conn, event)) {
      throw new Error(`Event ${event.id} has no way to its object in iCloud.`);
    }
    bindToAccount(conn, event);
    // Ein ruhendes Ziel an einem Vorkommen gälte, sobald es lokal ist. Nennen
    // kann die Anfrage nur das der Serie, und die Route hat es schon gesetzt.
    const forgetTarget = conn.prepare(`
      UPDATE calendar_events
      SET target_google_calendar_id = NULL, target_caldav_account_id = NULL, target_caldav_calendar_url = NULL,
          target_outlook_account_id = NULL, target_outlook_calendar_id = NULL
      WHERE id = ?
    `);
    for (const row of outbound.occurrenceRowsOf(conn, event)) forgetTarget.run(row.id);
    followSeries(conn, event, { mayWidenAttachment });
    return;
  }
  const waiting = removalOf(conn, event);
  const open = everyoneSees(conn, event.id);
  if (waiting && (open || (remove === false && waiting.givenUp))) {
    outbound.dropDeletion(conn, waiting.id);
    forgetSeen(conn, event);
  }
  if (waiting || (open && event.visibility !== before.visibility)) followSeries(conn, event, { mayWidenAttachment });
}

/** @param {Connection} conn @param {any} event */
function removalOf(conn, event) {
  const removal = outbound.icloudRemovals(conn, event.external_calendar_id).get(event.external_calendar_id);
  return removal?.eventId === event.id ? removal : null;
}

/**
 * Soll dieser Termin aus iCloud, und wie steht es darum? null: niemand will es,
 * oder gerade arbeitet niemand daran (getrennt); der Auftrag bleibt dann stehen.
 * @param {Connection} conn
 * @param {any} event
 * @returns {'waiting' | 'refused' | null}
 */
export function icloudRemovalState(conn, event) {
  const removal = removalOf(conn, event);
  if (!removal || !isWorkedOn(conn)(removal)) return null;
  return removal.givenUp ? 'refused' : 'waiting';
}

// ── Für welches Konto ───────────────────────────────────

/** @typedef {{ account: string | null, removals: number[], copies: string[] | null }} Held */

const ACCOUNT_KEY = 'apple_removals_account';

/**
 * Welches Konto ist das? Server und Name, das Passwort nicht.
 * @param {{ url: string, username: string }} creds
 */
function accountOf({ url, username }) {
  const host = URL.canParse(url) ? new URL(url).host : url;
  return `${host} ${username.trim().toLowerCase()}`;
}

/**
 * Das Konto, das iCloud zuletzt angenommen hat, und die Aufträge, die ihm
 * gelten. Einer, der dort fehlt, gilt dem nächsten, das iCloud annimmt.
 * `copies`: UIDs, die dort unter mehr als einer Adresse liegen; null, solange
 * kein Lauf alle Kalender gelesen hat.
 * @param {Connection} conn
 * @returns {Held}
 */
function readHeld(conn) {
  const row = /** @type {any} */ (conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(ACCOUNT_KEY));
  return { account: null, removals: [], copies: null, ...(row ? JSON.parse(row.value) : {}) };
}

function writeHeld(/** @type {Connection} */ conn, /** @type {Held} */ held) {
  conn.prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(ACCOUNT_KEY, JSON.stringify(held));
}

/**
 * Die Aufträge gelten einem Konto und überdauern, dass es getrennt wird: fielen
 * sie dabei, ginge nach dem Wiederverbinden hinauf, was hier privat ist.
 *
 * Zu rufen, wo gearbeitet wird, mit den Zugangsdaten, die iCloud gerade
 * angenommen hat: ein Tippfehler ist kein anderes Konto, und die Umgebung kann
 * es ohne Einstellungsseite wechseln. Arbeitet ein anderes, geben sie auf - dass
 * es ein Objekt nicht kennt, belegt nicht, dass es fort ist. Der Merker bleibt:
 * ein anderer Name kann dasselbe Konto sein, und fiele er, ginge hinauf, was
 * seit dem Wunsch hier privat geschrieben wurde.
 *
 * Wurde während der Anmeldung ein anderes eingestellt, wirft sie: dieser
 * Durchgang gehört dem alten und darf nichts mehr entscheiden.
 * @param {Connection} conn
 * @param {{ url: string, username: string }} creds
 */
export function holdRemovalsFor(conn, creds) {
  withTx(conn, () => {
    const account = accountOf(creds);
    const set = appleCredentials(conn);
    if (set && accountOf(set) !== account) throw new Error('[Apple] The connected account changed while signing in.');
    const held = readHeld(conn);
    const ends = (/** @type {{ id: number }} */ removal) => held.account !== account && held.removals.includes(removal.id);
    for (const removal of [...outbound.icloudRemovals(conn).values()].filter(ends)) {
      // Ohne dass in iCloud etwas geschieht.
      keepAsMarker(conn, removal);
    }
    const next = {
      account, removals: [...outbound.icloudRemovals(conn).values()].map((removal) => removal.id),
      copies: held.account === account ? held.copies : null,
    };
    if (JSON.stringify(next) !== JSON.stringify(held)) writeHeld(conn, next);
  });
}

/**
 * Ein neuer Wunsch gilt dem eingestellten Konto, wenn iCloud es schon
 * angenommen hat. Sonst bleibt offen, wem: es kann ein Tippfehler sein, und das
 * richtige kommt wieder. Die übrigen Aufträge berührt er nicht.
 * @param {Connection} conn
 * @param {any} event
 */
function bindToAccount(conn, event) {
  const removal = removalOf(conn, event);
  const held = readHeld(conn);
  if (!removal || held.account === null) return;
  const others = held.removals.filter((id) => id !== removal.id);
  writeHeld(conn, { ...held, removals: isSet(conn, held.account) ? [...others, removal.id] : others });
}

/**
 * Getrennt: ohne Auftrag wird das Konto nicht weiter gemerkt, und was in seinen
 * Kalendern doppelt liegt, muss ein neuer Lauf sagen.
 * @param {Connection} conn
 */
export function forgetRemovalAccount(conn) {
  if (outbound.icloudRemovals(conn).size) writeHeld(conn, { ...readHeld(conn), copies: null });
  else conn.prepare('DELETE FROM sync_config WHERE key = ?').run(ACCOUNT_KEY);
}

/**
 * Merkt nach dem Abruf, welche UIDs unter mehreren Adressen liegen. Yuvomi führt
 * dafür EINE Zeile: verlöre sie die UID, weil eines der Objekte gelöscht ist,
 * käme das andere als neuer Termin herein, für alle sichtbar.
 * @param {Connection} conn
 * @param {Map<string, Set<string>>} addresses UID -> Adressen aus diesem Abruf
 * @param {{ complete: boolean }} pass wurde jeder Kalender gelesen? Sonst gilt
 *   weiter, was der letzte vollständige Abruf fand.
 */
export function noteCopies(conn, addresses, { complete }) {
  const found = [...addresses].filter(([, urls]) => urls.size > 1).map(([uid]) => uid);
  const held = readHeld(conn);
  if (!complete && held.copies === null) return;
  const copies = complete ? found : [...new Set([...(held.copies ?? []), ...found])];
  if (JSON.stringify(copies) !== JSON.stringify(held.copies)) writeHeld(conn, { ...held, copies });
}

/**
 * Die geänderten Vorkommen einer Serie, auch solche, deren Zeile die Adresse
 * eines anderen Objekts trägt: liegt ein Tag zusätzlich als Einladung in einem
 * zweiten Kalender, steht dort die zuletzt gelesene. Ein Vorkommen erkennt man
 * am Tag hinter der UID (ics-parser.js): `vendor::meeting` ist ein eigener
 * Termin neben `vendor`. Die Regel zählt nicht, sie kann eben gefallen sein.
 * @param {Connection} conn
 * @param {any} event
 * @returns {any[]}
 */
function occurrencesAnywhere(conn, event) {
  const uid = event.external_calendar_id;
  return /** @type {any[]} */ (conn.prepare(`
    SELECT * FROM calendar_events
    WHERE external_source = 'apple' AND id <> ? AND substr(external_calendar_id, 1, length(?) + 2) = ? || '::'
      AND substr(external_calendar_id, length(?) + 3) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    ORDER BY id
  `).all(event.id, uid, uid, uid));
}

/** Liegt etwas aus dem Objekt dieses Termins noch woanders? null: das weiß noch niemand. */
function liesElsewhere(/** @type {Connection} */ conn, /** @type {any} */ event) {
  const { copies } = readHeld(conn);
  if (copies === null) return null;
  return [event, ...outbound.rowsOfSameObject(conn, event), ...occurrencesAnywhere(conn, event)]
    .some((row) => copies.includes(row.external_calendar_id));
}

/** Ist dieses Konto gerade eingestellt? */
function isSet(/** @type {Connection} */ conn, /** @type {string | null} */ account) {
  const creds = appleCredentials(conn);
  return !!creds && accountOf(creds) === account;
}

/** Arbeitet jemand an diesem Auftrag? Ohne Verbindung niemand, und keiner an dem eines anderen Kontos. */
function isWorkedOn(/** @type {Connection} */ conn) {
  const held = readHeld(conn);
  const connected = appleCredentials(conn) !== null;
  const same = isSet(conn, held.account);
  return (/** @type {{ id: number }} */ removal) => connected && (same || !held.removals.includes(removal.id));
}

/**
 * Was der Abruf über ausgenommene und ersetzte Tage weiß, für eine Serie, die
 * iCloud verlässt und hier bearbeitet ist: nach dem Entfernen liefert sie
 * niemand mehr, und der verschobene Tag stünde doppelt da.
 *
 * Die Schlüssel tragen den Start der Fassung aus iCloud. Hat jemand hier Zeit
 * oder Regel geändert, ziehen sie um, wie beim Bearbeiten der Serie.
 * @param {Connection} conn
 * @param {number} eventId
 * @param {any} ev die Serie, wie der Abruf sie liefert
 */
export function keepExceptions(conn, eventId, ev) {
  if (!ev.rrule || !ev.exdates?.length) return;
  withTx(conn, () => {
    const here = readEvent(conn, eventId);
    // Steht der Start hier noch in der Lesart bis #4086, gehoeren die Schluessel zu ihr.
    const { dtstart: start, dtend: end } = startReread(here, ev) ? ev.formerTimes : ev;
    const there = {
      ...here, start_datetime: start, end_datetime: end, all_day: ev.allDay ? 1 : 0,
      recurrence_rule: ev.rrule, tzid: ev.tzid ?? null,
    };
    const setClock = conn.prepare('UPDATE calendar_events SET start_datetime = ?, end_datetime = ?, all_day = ?, recurrence_rule = ?, tzid = ? WHERE id = ?');
    const clockOf = (/** @type {any} */ row) => [row.start_datetime, row.end_datetime, row.all_day, row.recurrence_rule, row.tzid, eventId];
    // Nur die neuen Schlüssel ziehen um; die vorhandenen stehen schon richtig.
    const known = /** @type {any[]} */ (conn.prepare('SELECT exception_date AS day FROM calendar_event_exceptions WHERE event_id = ?').all(eventId));
    conn.prepare('DELETE FROM calendar_event_exceptions WHERE event_id = ?').run(eventId);
    setClock.run(...clockOf(there));
    storeImportedExceptions(conn, eventId, ev);
    setClock.run(...clockOf(here));
    rekeySeriesAfterUpdate(conn, there, here, householdTimeZone(conn));
    const keep = conn.prepare('INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)');
    for (const { day } of known) keep.run(eventId, day);
  });
}

/**
 * Wie viele Termine iCloud nicht hergegeben hat und die deshalb verbunden
 * blieben. Für den Abgleichstatus.
 * @param {Connection} conn
 */
export function refusedRemovals(conn) {
  const refused = [...outbound.icloudRemovals(conn).values()].filter((removal) => removal.givenUp);
  return refused.length ? refused.filter(isWorkedOn(conn)).length : 0;
}

/**
 * Ein DELETE kann angekommen sein, ohne dass die Antwort ankam. Wer den
 * Auftrag fallen lässt, darf das Fehlen des Objekts deshalb nicht als Löschung
 * lesen: gelöscht wird nur, was ein Abruf gesehen hat (pruneDeletedEvents),
 * und der nächste, der es liefert, merkt es wieder.
 * @param {Connection} conn
 * @param {any} event
 */
function forgetSeen(conn, event) {
  const forget = conn.prepare('UPDATE calendar_events SET seen_on_server = 0 WHERE id = ?');
  for (const row of [event, ...outbound.occurrenceRowsOf(conn, event)]) forget.run(row.id);
}

/**
 * Die geänderten Vorkommen übernehmen Ersteller, Sichtbarkeit und Personen der
 * Serie. Der Abruf hat sie dem ersten Konto zugeschrieben: ohne den Ersteller
 * sähe das ihr privates Vorkommen und die Person, der die Serie gehört, nicht.
 *
 * Wurde ein Vorkommen in Yuvomi selbst bearbeitet (`user_modified`), kann seine
 * engere Sichtbarkeit Absicht sein, und die Serie weitet sie nicht. Sieht die
 * Person, der die Serie gehört, es deshalb nicht, bleibt es ganz, wie es ist:
 * mit dem Ersteller bekäme sie zu sehen, was jemand vor ihr verborgen hat.
 * @param {Connection} conn
 * @param {any} series
 * @param {AttachmentRights} rights
 */
function followSeries(conn, series, { mayWidenAttachment }) {
  const open = everyoneSees(conn, series.id);
  // Von weit nach eng geordnet. Hier wird geschrieben, wer es sehen soll,
  // nicht entschieden, wer es sehen darf.
  const level = (/** @type {any} */ row) => VISIBILITY_VALUES.indexOf(row.visibility);
  // Ohne die, die nur ein Geburtstag nennt (#2233): am Vorkommen gäbe ihnen die Zuweisung ein Recht.
  const people = withoutNamed(conn, series.id, /** @type {any[]} */ (
    conn.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').all(series.id)
  ).map((row) => row.user_id));
  const primary = series.assigned_to == null ? null : (withoutNamed(conn, series.id, [series.assigned_to])[0] ?? people[0] ?? null);
  for (const row of occurrencesAnywhere(conn, series)) {
    const narrowed = !everyoneSees(conn, row.id);
    const chosen = !!row.user_modified && narrowed;
    if (chosen && !sees(conn, row.id, series.created_by)) continue;
    const ownChoice = chosen && level(row) >= level(series);
    if (ownChoice || (open && !narrowed)) continue;
    conn.prepare('UPDATE calendar_events SET created_by = ? WHERE id = ?').run(series.created_by, row.id);
    conn.prepare('UPDATE calendar_events SET visibility = ?, assigned_to = ? WHERE id = ?')
      .run(series.visibility, open ? row.assigned_to : primary, row.id);
    if (!open) setEventAssignments(conn, row.id, people, { mayWidenAttachment, previous: { visibility: row.visibility } });
  }
}

/**
 * Ein Vorkommen, das der Abruf gerade angelegt hat, erbt von einer Serie, die
 * nicht alle sehen, Ersteller und Sichtbarkeit.
 * @param {Connection} conn
 * @param {number} eventId
 * @param {number} seriesId
 */
export function inheritFromSeries(conn, eventId, seriesId) {
  conn.prepare(`
    UPDATE calendar_events SET (created_by, visibility) = (SELECT created_by, visibility FROM calendar_events WHERE id = ?)
    WHERE id = ?
  `).run(seriesId, eventId);
}

/**
 * In iCloud in einen anderen Kalender verschoben, während er wartet: Auftrag
 * und Zeilen ziehen zusammen an die neue Adresse, auch eine Zeile, deren
 * Inhalt der Abruf wegen einer wartenden Bearbeitung nicht anfasst.
 * @param {Connection} conn
 * @param {{ id: number, eventId: number }} removal
 * @param {{ calRefId: number, calendarUrl: string, objectUrl?: string | null }} place
 * @returns {boolean} false, wenn dort schon ein gewöhnlicher Löschauftrag dieser
 *   UID wartet: er bliebe sonst nicht übrig. Dann zieht auch keine Zeile um.
 */
export function followRemoval(conn, removal, { calRefId, calendarUrl, objectUrl }) {
  const event = readEvent(conn, removal.eventId);
  if (!objectUrl || !event || (event.external_object_url === objectUrl && event.calendar_ref_id === calRefId)) return true;
  const taken = conn.prepare(`
    SELECT 1 FROM calendar_pending_deletions
    WHERE source = 'apple' AND calendar_external_id = ? AND event_external_id = ? AND id <> ?
  `).get(calendarUrl, event.external_calendar_id, removal.id);
  if (taken) return false;
  withTx(conn, () => {
    const move = conn.prepare('UPDATE calendar_events SET calendar_ref_id = ?, external_object_url = ? WHERE id = ?');
    for (const row of [event, ...outbound.occurrenceRowsOf(conn, event)]) move.run(calRefId, objectUrl, row.id);
    conn.prepare('UPDATE calendar_pending_deletions SET calendar_external_id = ?, object_url = ? WHERE id = ?')
      .run(calendarUrl, objectUrl, removal.id);
  });
  return true;
}

// ── Der Durchgang ───────────────────────────────────────

/**
 * Löscht in iCloud, was darauf wartet, und bucht es.
 *
 * @param {Connection} conn
 * @param {any} client
 * @param {object} pass
 * @param {any} pass.stop Stoppsignal des Durchgangs (`createRefusalStop`)
 * @param {(event: any, object: DavObject) => boolean} pass.apply übernimmt einen
 *   Stand in die Zeilen, ohne await; false, wenn das nicht ging
 * @param {(uid: string) => (DavObject & { applied: boolean }) | undefined} [pass.delivered]
 *   was der Abruf dieses Laufs zu dieser UID geliefert und übernommen hat
 * @param {boolean} [pass.complete] jeder Kalender des Kontos wurde gelesen. Nur
 *   dann belegt ein 404, dass das Objekt fort ist und nicht in einem anderen
 *   Kalender liegt.
 * @returns {Promise<number>} aus iCloud entfernte Termine
 */
export async function applyIcloudRemovals(conn, client, { stop, apply, delivered = () => undefined, complete = false }) {
  let removed = 0;
  for (const { uid, givenUp } of outbound.icloudRemovals(conn).values()) {
    if (!givenUp && await removeOne(conn, client, uid, { stop, apply, delivered, complete })) removed += 1;
  }
  return removed;
}

/** @returns {Promise<boolean>} true, wenn der Termin jetzt lokal ist */
async function removeOne(/** @type {Connection} */ conn, /** @type {any} */ client, /** @type {string} */ uid, /** @type {any} */ { stop, apply, delivered, complete }) {
  // Nach jedem await neu: der Termin kann inzwischen gelöscht oder wieder für
  // alle geöffnet sein.
  const current = () => {
    const removal = outbound.icloudRemovals(conn, uid).get(uid);
    return removal && !removal.givenUp ? { removal, event: readEvent(conn, removal.eventId) } : null;
  };
  const seen = delivered(uid);
  /** @type {(DavObject & { applied: boolean }) | null} */
  let state = seen ?? null;
  for (let round = 0; ; round += 1) {
    const now = current();
    if (!now) return false;
    const url = now.event.external_object_url;
    if (!url) return false;
    const elsewhere = liesElsewhere(conn, now.event);
    if (elsewhere === null) return false;
    if (elsewhere) {
      giveUp(conn, now, new Error('It lies in more than one place in iCloud.'));
      return false;
    }
    const collection = collectionUrlOf(url);
    if (stop.blocks(collection)) return false;
    const refused = (/** @type {any} */ err) => {
      const still = current();
      if (still) noteRefusal(conn, still, err, (/** @type {any} */ e) => stop.trip(e, collection));
      return false;
    };
    // Fehlt es im vollen Abruf und an seiner Adresse, ist es fort.
    const goneFromAccount = complete && !seen;

    if (!state) {
      let object;
      try {
        object = await readObject(client, now, url);
      } catch (err) {
        if (outbound.classifyOutboundError(err) !== 'settled') return refused(err);
        object = null;
      }
      const after = current();
      if (!after || after.event.external_object_url !== url) return false;
      if (object) state = { ...object, applied: apply(after.event, object) };
      else if (!goneFromAccount) return false;
    }
    if (state && !state.applied) return refused(new Error('The state in iCloud could not be read.'));

    try {
      await client.deleteCalendarObject({ calendarObject: { url, etag: state?.etag } });
      return book(conn, uid, url);
    } catch (err) {
      if (outbound.classifyOutboundError(err) === 'settled') return goneFromAccount && book(conn, uid, url);
      // 412: jemand hat ihn geändert, oder er ist fort. Einmal nachsehen.
      if (outbound.outboundErrorStatus(err) !== 412 || round > 0) return refused(err);
      state = null;
    }
  }
}

/**
 * Das Objekt an seiner Adresse, wie es jetzt dort liegt; null, wenn der Server
 * dort keines nennt.
 * @param {any} client
 * @param {{ event: any }} now
 * @param {string} url
 * @returns {Promise<DavObject | null>}
 */
async function readObject(client, now, url) {
  const objects = await client.fetchCalendarObjects({ calendar: { url: collectionUrlOf(url) }, objectUrls: [url] });
  const found = (objects || []).find((/** @type {any} */ obj) => obj?.data && sameObjectAddress(obj.url, url));
  return found ? { url, etag: found.etag, data: found.data } : null;
}

/** Das Objekt ist fort: Zeilen lokal und Auftrag erledigt, in einem Zug. */
function book(/** @type {Connection} */ conn, /** @type {string} */ uid, /** @type {string} */ url) {
  return withTx(conn, () => {
    conn.prepare("DELETE FROM calendar_pending_deletions WHERE source = 'apple' AND event_external_id = ? AND object_url = ?").run(uid, url);
    // Auch wenn er während des DELETE wieder für alle geöffnet wurde: oben
    // liegt er nicht mehr, und als lokaler Termin geht er neu hinauf.
    const event = /** @type {any} */ (conn.prepare(`
      SELECT * FROM calendar_events
      WHERE external_source = 'apple' AND external_calendar_id = ? AND external_object_url = ?
    `).get(uid, url));
    if (!event) return false;
    for (const row of [event, ...outbound.rowsOfSameObject(conn, event)]) backToLocal(conn, row.id, { source: 'apple' });
    return true;
  });
}

/** Eine Absage: warten, einen Versuch zählen oder aufgeben, wie bei jedem Löschen über CalDAV. */
function noteRefusal(/** @type {Connection} */ conn, /** @type {any} */ { removal, event }, /** @type {any} */ err, /** @type {(err: any) => void} */ onWait) {
  const action = outbound.davFailureAction(err, removal.attempts);
  if (action === 'wait') onWait(err);
  outbound.failDeletion(conn, removal.id, err, { counts: action !== 'wait' });
  if (action !== 'give-up') {
    log.warn(`Event ${event.id} could not be removed from iCloud, it is tried again:`, err.message);
    return;
  }
  giveUp(conn, { removal, event }, err);
}

/** Der Termin bleibt verbunden, der Auftrag bleibt als Merker stehen (leaving.js). */
function keepAsMarker(/** @type {Connection} */ conn, /** @type {{ id: number, eventId: number }} */ removal) {
  conn.prepare('UPDATE calendar_pending_deletions SET attempts = MAX(attempts, ?) WHERE id = ?')
    .run(outbound.MAX_OUTBOUND_ATTEMPTS, removal.id);
  forgetSeen(conn, readEvent(conn, removal.eventId));
}

/**
 * Zeilen, deren Fehlen im Abruf nichts belegt: ihr Objekt wartet auf das
 * Löschen von hier, oder es ist aufgegeben und seither hat kein Abruf es
 * gesehen (forgetSeen). Machte das Aufräumen sie lokal, käme das Objekt mit
 * dem nächsten Abruf als neuer Termin herein, für alle sichtbar.
 * @param {Connection} conn
 * @returns {Set<number>}
 */
export function rowsMissingWithoutProof(conn) {
  const waiting = outbound.rowsLeavingIcloud(conn);
  const unseen = [...outbound.rowsLeavingIcloud(conn, { refused: true })].filter((id) => !readEvent(conn, id).seen_on_server);
  return new Set([...waiting, ...unseen]);
}

function giveUp(/** @type {Connection} */ conn, /** @type {any} */ { removal, event }, /** @type {Error} */ err) {
  keepAsMarker(conn, removal);
  log.error(`Giving up on removing event ${event.id} from iCloud, it stays connected:`, err.message);
}
