/**
 * Modul: ICS-Abonnements
 * Zweck: Fetch, Parsing, CRUD und periodischer Sync für ICS-URL-Kalenderabonnements.
 *        Enthält SSRF-Schutz, ETag-basiertes Conditional Fetching und RRULE-Expansion.
 * Abhängigkeiten: node:dns/promises, server/utils/db-job.ts, server/services/ics-parser.js,
 *                  server/utils/ssrf.js (zentraler SSRF-Schutz),
 *                  server/utils/http.js (node-nativer Safe-HTTP-Client)
 */

import { parseRRule } from './recurrence.js';
import { localCalendarIdSql, defaultCalendarId, validateCalendarId, importedEventColor } from './local-calendars.js';

import { runDbJob } from '../utils/db-job.ts';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import { createLogger } from '../logger.js';
import { withTx } from '../db/tx.ts';
import { carrySeriesComments } from './event-comments.ts';
import { assignDefaultToEvent, settlePastInheritedReminders } from './sync-assignment.js';
import { assigneeFields, readAllDefaultAssignees, readDefaultAssignees, validateAssigneeIds, writeDefaultAssignees } from './default-assignees.js';
import { setEventAssignments } from './event-assignments.ts';
import { remindAtCompareKey } from '../utils/reminder-schedule.js';
import { DST_SHIFT_MS, parseICS, createExpansionBudget, expandRRULE, IcsLimitError, MAX_ICS_ENTRIES, normalizeRecurrenceOverrides, providerStatusOf, rulePicksWeekday, startKeyDay } from './ics-parser.js';
import { isBlockedAddress, readPrivateNetworkOptIn, createGuardedLookup, BlockedAddressError } from '../utils/ssrf.js';
import { safeRequest } from '../utils/http.js';
import { followInboundStartChange } from './calendar-occurrence-overrides.js';
import { storeImportedExceptions } from './imported-occurrence-key.js';
import { isValidTimeZone, utcToWall } from '../utils/timezone.js';

const log = createLogger('ICS');

/**
 * Die Verbindung, einmal gelesen am Einstieg der Arbeitseinheit (S-E3): in der
 * Route oder, fuer den Sync, in runDbJob.
 * @typedef {ReturnType<typeof import('../db.js').get>} Connection
 */

const SYNC_WINDOW_PAST_MONTHS   = 6;
const SYNC_WINDOW_FUTURE_MONTHS = 12;
const MAX_RESPONSE_MB           = 10;
const MAX_RESPONSE_BYTES        = MAX_RESPONSE_MB * 1024 * 1024;
const FETCH_TIMEOUT_MS          = 15_000;

const ENV_ALLOW_PRIVATE_NETWORK = 'ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK';

const syncingNow = new Set();

/**
 * Opt-in: erlaubt http:// sowie private/lokale Netzwerkziele (z. B. ein Sonarr-,
 * Radarr- oder Home-Assistant-Feed im selben LAN). Hebt den SSRF-Schutz bewusst
 * auf — nur in kontrollierten Umgebungen setzen. Wird zur Laufzeit gelesen, damit
 * Tests process.env vor dem Aufruf setzen können.
 */
function isPrivateNetworkAllowed() {
  return readPrivateNetworkOptIn(ENV_ALLOW_PRIVATE_NETWORK);
}

/**
 * Ein Fehler beim Abruf eines Feeds, den die App benennen kann (#1909): der
 * Text bleibt derselbe (er steht im Log), `code` nennt den Fall und `params`
 * seine Zahl. Die Route macht daraus den `reason`.
 */
function icsFailure(message, code, params) {
  return Object.assign(new Error(message), { code }, params ? { params } : {});
}

/**
 * Keeps the "keeps failing" streak of a subscription (#3663): consecutive failed
 * scheduled attempts, read by connection-failure-notice.js. `null` is a clean run
 * and re-arms the notice for the next streak. Never throws: a sync must not fail
 * over its own bookkeeping.
 * @param {Connection} database
 * @param {number} subId
 * @param {unknown} error
 */
function recordSyncAttempt(database, subId, error) {
  try {
    // Nothing to reset: an unchanged sync must stay as unwritten as before this streak
    // existed (test:ics-sub holds every run that touched no row to at most one write).
    database.prepare(error
      ? 'UPDATE ics_subscriptions SET consecutive_failures = consecutive_failures + 1 WHERE id = ?'
      : `UPDATE ics_subscriptions SET consecutive_failures = 0, failure_notified = 0
         WHERE id = ? AND (consecutive_failures IS NOT 0 OR failure_notified IS NOT 0)`
    ).run(subId);
  } catch (err) {
    log.error(`Failed to record the sync-failure streak of subscription ${subId}:`, err?.message || err);
  }
}

/**
 * Reads or expands a foreign calendar; one that asks for too much
 * (IcsLimitError) becomes a case the page can name. Which limit it was, and its
 * number, stay in the message.
 * @template T
 * @param {() => T} read
 * @returns {T}
 */
function withinIcsLimits(read) {
  try { return read(); } catch (err) {
    throw err instanceof IcsLimitError ? icsFailure(err.message, 'calendar_ics_too_many_events') : err;
  }
}

function normalizeUrl(raw) {
  const allowPrivate = isPrivateNetworkAllowed();
  const url = new URL(raw.replace(/^webcal:\/\//i, 'https://'));
  const allowed = allowPrivate ? ['https:', 'http:'] : ['https:'];
  if (!allowed.includes(url.protocol)) {
    throw icsFailure(allowPrivate
      ? 'Only http://, https:// and webcal:// URLs are allowed.'
      : 'Only https:// and webcal:// URLs are allowed.', 'calendar_ics_url_scheme');
  }
  return url.href;
}

/**
 * `allowPrivateNetwork` defaults to this module's own opt-in
 * (ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK) but can be swapped for another
 * module's - waste-url-source.js passes its own WASTE_SOURCE_ALLOW_PRIVATE_NETWORK
 * check here instead of keeping a second copy of this whole function.
 */
async function checkSSRF(urlStr, allowPrivateNetwork = isPrivateNetworkAllowed) {
  if (allowPrivateNetwork()) return;
  const hostname = new URL(urlStr).hostname;
  // URL.hostname liefert IPv6 in Klammern ([::1]) – für isIP/Filter entfernen.
  const host = hostname.replace(/^\[|\]$/g, '');
  // Literale IPs werden von dns.resolve4/6 nicht aufgelöst (liefert []), müssen
  // also direkt geprüft werden – sonst schlüpft https://192.168.0.1/ durch.
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new BlockedAddressError(host);
    return;
  }
  const v4 = await dns.resolve4(hostname).catch(() => []);
  const v6 = await dns.resolve6(hostname).catch(() => []);
  for (const addr of [...v4, ...v6]) {
    if (isBlockedAddress(addr)) {
      throw new BlockedAddressError(addr);
    }
  }
}

async function fetchAndParse(urlRaw, etag, lastModified) {
  const url = normalizeUrl(urlRaw);
  await checkSSRF(url);

  const headers = {};
  if (etag)         headers['If-None-Match']     = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;

  const controller = new AbortController();
  const timer      = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  // createGuardedLookup validiert die Ziel-IP JEDER Verbindung — auch die von
  // Redirect-Zielen — zum Verbindungszeitpunkt (Anti-Rebinding). Bei aktivem Opt-in
  // für private Netze entfällt er bewusst (Default-DNS).
  const reqOpts = { headers, signal: controller.signal };
  if (!isPrivateNetworkAllowed()) reqOpts.lookup = createGuardedLookup();
  let res;
  try {
    res = await safeRequest(url, reqOpts);
  } finally { clearTimeout(timer); }

  if (res.status === 304) return { notModified: true };
  if (!res.ok) throw icsFailure(`HTTP ${res.status}`, 'calendar_ics_http_status', { status: res.status });

  const tooLarge = () => icsFailure(`ICS file exceeds the ${MAX_RESPONSE_MB} MB limit.`, 'calendar_ics_too_large', { limit_mb: MAX_RESPONSE_MB });
  const cl = parseInt(res.headers.get('content-length') || '0', 10);
  if (cl > MAX_RESPONSE_BYTES) throw tooLarge();

  let body = '', received = 0;
  for await (const chunk of res.body) {
    received += chunk.length;
    if (received > MAX_RESPONSE_BYTES) throw tooLarge();
    body += chunk.toString();
  }

  return {
    events:          withinIcsLimits(() => parseICS(body, { maxEntries: MAX_ICS_ENTRIES })),
    newEtag:         res.headers.get('etag') || null,
    newLastModified: res.headers.get('last-modified') || null,
    notModified:     false,
  };
}

function syncWindow() {
  const now = new Date();
  const past = new Date(now); past.setMonth(past.getMonth() - SYNC_WINDOW_PAST_MONTHS);
  const future = new Date(now); future.setMonth(future.getMonth() + SYNC_WINDOW_FUTURE_MONTHS);
  return { windowStart: past.toISOString().slice(0, 10), windowEnd: future.toISOString().slice(0, 10) };
}

const SERIES_ROW_KEY = /^(.*__)(\d{4}-\d{2}-\d{2})$/;

/**
 * Lief der letzte Abgleich, bevor Migration 321 die Rechnung auf Ortstage einfuehrte?
 * @param {Connection} database
 * @param {{ last_sync?: string | null }} sub
 */
function lastSyncBeforeRepair(database, sub) {
  const repair = database.prepare('SELECT applied_at FROM schema_migrations WHERE version = 321').get();
  return !!repair && !!sub.last_sync && Date.parse(sub.last_sync) < Date.parse(repair.applied_at);
}

/**
 * ERST DER GLEICHE START, DANN DER SCHLUESSEL (#3145). Die alte Rechnung auf
 * UTC-Tagen schrieb bei mehreren Wochentagen die Zeile `uid__Dienstag` mit dem
 * Start von Montagabend. Allein nach dem Schluessel wanderte sie auf Dienstag
 * und naehme Personen und Erinnerungen mit. Ein Vorkommen uebernimmt deshalb
 * die Zeile seiner Serie mit demselben Feed-Start und gibt ihr seinen
 * Schluessel. Die Weite einer Zeitumstellung ist Luft: die alten Zeilen
 * behielten ueber sie hinweg die UTC-Uhrzeit des DTSTART. Gemessen wird am Feed-Stand,
 * nicht an dem, was jemand von Hand verschoben hat.
 *
 * NUR SOLANGE EINE ZEILE DER ALTEN RECHNUNG IM FENSTER STEHT, also hoechstens
 * beim ersten Abgleich: ihr Schluessel nennt einen anderen Tag als der Ortstag
 * ihres Starts. Danach zaehlt allein der Schluessel. Verschiebt der Anbieter die
 * Uhrzeit, naehme sonst jedes Vorkommen die Zeile seines Nachbarn. Regeln ohne
 * eigenen Wochentag kommen nie her, ihr Schluessel hat sich nicht geaendert.
 * Im Winter liegt eine alte Zeile von 00:30 um 23:30 auf dem Tag ihres
 * Schluessels und verraet sich nicht (#4076): beim ersten Abgleich nach
 * Migration 321 gilt deshalb jede Serie als alt, deren DTSTART in UTC auf einen
 * anderen Tag faellt.
 *
 * Wer seinen Schluessel an eine andere Zeile abgibt und selbst kein Vorkommen
 * hat, geht wie jede Zeile, die der Feed nicht mehr kennt; von Hand geaenderte
 * bleiben unter einem eigenen Schluessel stehen.
 *
 * @param {Connection} database
 * @param {number} subId
 * @param {Map<string, {tzid: string, occurrences: {uid: string, dtstart: string}[], shifted: boolean}>} series  je `uid__`, `shifted`: DTSTART faellt in UTC auf einen anderen Tag
 * @param {string} windowStart
 * @param {boolean} [unrepaired]  der letzte Abgleich lief noch mit der alten Rechnung
 * @returns {number}  entfernte und umbenannte Zeilen
 */
function followSeriesStarts(database, subId, series, windowStart, unrepaired = false) {
  if (!series.size) return 0;
  const rowsBySeries = new Map();
  for (const row of database.prepare(`
    SELECT id, external_calendar_id AS uid, start_datetime, feed_original, user_modified
    FROM calendar_events WHERE subscription_id = ?
  `).all(subId)) {
    const [, prefix, day] = SERIES_ROW_KEY.exec(row.uid ?? '') ?? [];
    if (!prefix || !series.has(prefix)) continue;
    const feedStart = row.feed_original ? JSON.parse(row.feed_original).start_datetime : row.start_datetime;
    if (!rowsBySeries.has(prefix)) rowsBySeries.set(prefix, []);
    rowsBySeries.get(prefix).push({ ...row, day, feedStart, at: Date.parse(feedStart) });
  }

  const moves = [], drops = [];
  for (const [prefix, { tzid, occurrences, shifted }] of series) {
    const rows = rowsBySeries.get(prefix) ?? [];
    const legacy = (/** @type {any} */ row) => row.day >= windowStart && row.feedStart?.includes('T')
      && (utcToWall(row.feedStart, tzid)?.date ?? row.day) !== row.day;
    if (!rows.some(legacy) && !(unrepaired && shifted)) continue;
    const byUid = new Map(rows.map((/** @type {any} */ row) => [row.uid, row]));
    const uids = new Set(occurrences.map((/** @type {any} */ ev) => ev.uid));
    const claimed = new Set(), taken = new Set();
    for (const ev of occurrences) {
      const at = Date.parse(ev.dtstart);
      const off = (/** @type {any} */ row) => Math.abs(row.at - at);
      const near = (/** @type {any} */ row) => row && !claimed.has(row) && off(row) <= DST_SHIFT_MS;
      const own = byUid.get(ev.uid);
      const row = near(own) ? own : rows.filter(near).sort((/** @type {any} */ a, /** @type {any} */ b) => off(a) - off(b))[0];
      if (!row) continue;
      claimed.add(row);
      if (row.uid === ev.uid) continue;
      moves.push({ row, uid: ev.uid });
      taken.add(ev.uid);
    }
    for (const row of rows) {
      if (claimed.has(row)) continue;
      // Eine geaenderte Zeile ohne Vorkommen gibt auch einen freien alten
      // Schluessel ab, sonst gaelte die Serie weiter als nicht umgeschrieben.
      if (!taken.has(row.uid) && !(row.user_modified && legacy(row) && !uids.has(row.uid))) continue;
      if (row.user_modified) moves.push({ row, uid: `${row.uid}~${row.id}` });
      else drops.push(row);
    }
  }

  const drop = database.prepare('DELETE FROM calendar_events WHERE id = ?');
  const rename = database.prepare('UPDATE calendar_events SET external_calendar_id = ? WHERE id = ?');
  // Vor dem Loeschen und vor dem Umbenennen: der Faden findet sich ueber die Schluessel (#3799).
  carrySeriesComments(database, drops.map((row) => row.id));
  for (const row of drops) drop.run(row.id);
  // In zwei Zuegen: (subscription_id, external_calendar_id) ist eindeutig, und
  // die Zeilen ruecken in einer Kette auf die Schluessel der anderen.
  for (const { row } of moves) rename.run(`~${row.id}`, row.id);
  for (const { row, uid } of moves) rename.run(uid, row.id);
  return drops.length + moves.length;
}

/**
 * @param {Connection} database
 * @param {object} sub - Zeile aus ics_subscriptions
 * @param {{ rethrowFetch?: boolean }} [opts] - wer auf das Ergebnis wartet (Anlegen,
 *   Aktualisieren-Knopf), bekommt den Abruffehler geworfen und kann ihn sagen
 *   (#2566). Der Scheduler laesst ihn weg: dort liest niemand, er steht im Log.
 */
async function syncOne(database, sub, { rethrowFetch = false } = {}) {
  if (syncingNow.has(sub.id)) {
    log.info(`Subscription ${sub.id} is already syncing - skipped.`);
    return;
  }
  syncingNow.add(sub.id);
  try {
    let result;
    try { result = await fetchAndParse(sub.url, sub.etag, sub.last_modified); }
    catch (err) {
      log.warn(`Subscription ${sub.id} (${sub.name}): fetch failed - ${err.message}`);
      // Thrown further (rethrowFetch): the outer catch below records it once and rethrows.
      // Swallowed here (the scheduler, nobody waiting): record it directly, since nothing
      // downstream will see this error.
      if (rethrowFetch) throw err;
      recordSyncAttempt(database, sub.id, err);
      return;
    }

    if (result.notModified) {
      database.prepare(`UPDATE ics_subscriptions SET last_sync = ? WHERE id = ?`)
        .run(new Date().toISOString(), sub.id);
      recordSyncAttempt(database, sub.id, null);
      return;
    }

    const { events, newEtag, newLastModified } = result;
    const { windowStart, windowEnd } = syncWindow();
    const owner    = database.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
    const createdBy = sub.created_by ?? owner?.id;
    if (!createdBy) { log.warn('No user found.'); return; }

    // RECURRENCE-ID-Overrides zusammenführen: der Master behält die RRULE (sonst
    // überschreibt ein geändertes Einzel-Vorkommen die Serie), verschobene
    // Instanzen bleiben als eigenständige Termine erhalten (#549).
    const normalized = /** @type {any[]} */ (normalizeRecurrenceOverrides(events));
    const flatEvents = [];
    const series = new Map();
    // Vor dem ersten Schreiben: ueber der Grenze bleibt der bisherige Stand stehen.
    const budget = createExpansionBudget();
    for (const ev of normalized) {
      if (ev.rrule) {
        const occurrences = withinIcsLimits(() => expandRRULE(ev, windowStart, windowEnd, budget));
        if (ev.tzid && rulePicksWeekday(ev.rrule)) {
          const wall = ev.dtstart.includes('T') ? utcToWall(ev.dtstart, ev.tzid) : null;
          const shifted = !!wall && wall.date !== startKeyDay(ev);
          series.set(`${ev.uid}__`, { tzid: ev.tzid, occurrences, shifted });
        }
        flatEvents.push(...occurrences);
      } else if (ev.dtstart >= windowStart && ev.dtstart <= windowEnd) {
        flatEvents.push(ev);
      }
    }

    const seenUids = new Set(flatEvents.map((e) => e.uid));

    // Bekannte UIDs werden nachgeschlagen statt blind eingefügt: ein INSERT mit
    // ON CONFLICT reserviert bei AUTOINCREMENT auch dann eine neue Rowid und
    // schreibt sqlite_sequence fort, wenn das DO UPDATE per WHERE unterdrückt
    // wird. Ein unveränderter Lauf würde also weiterhin schreiben, nur für
    // changes und total_changes() unsichtbar.
    const findExisting = database.prepare(`
      SELECT id, start_datetime FROM calendar_events
      WHERE subscription_id = ? AND external_calendar_id = ?
    `);

    const insertEvent = database.prepare(`
      INSERT INTO calendar_events
        (title, description, start_datetime, end_datetime, all_day, location,
         color, external_calendar_id, external_source, subscription_id, recurrence_rule, user_modified, created_by,
         feed_original, provider_status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ics', ?, ?, 0, ?, ?, ?)
    `);

    // #2499: die Absage des Anbieters. Wie der Feed-Stand auch an lokal
    // geaenderten Terminen: sie ist kein Nutzerfeld, und eine Wiederzusage
    // (CONFIRMED oder kein STATUS) muss sie wieder aufheben.
    const updateProviderStatus = database.prepare(`
      UPDATE calendar_events SET provider_status = ?
      WHERE id = ? AND provider_status IS NOT ?
    `);

    // D#2330: der Feed-Stand (Reset-Vorlage). Jeder Sync schreibt ihn, auch an
    // lokal geänderte Termine (user_modified = 1), deren Felder updateEvent nicht
    // anfasst. Der Vergleich hält unveränderte Läufe ohne Schreibvorgang.
    const updateFeedOriginal = database.prepare(`
      UPDATE calendar_events SET feed_original = ?
      WHERE id = ? AND feed_original IS NOT ?
    `);

    // Der Wertvergleich hält Schreibvorgänge ab, die nichts ändern: liefert ein
    // Server kein ETag, kommt bei jedem Lauf der komplette Kalender erneut an.
    // IS NOT statt Ungleich wegen der NULL-Sicherheit. Verglichen wird genau
    // über die Spalten, die auch gesetzt werden - recurrence_rule bleibt beim
    // Update außen vor, wie zuvor beim ON CONFLICT, und darf deshalb auch den
    // Vergleich nicht auslösen.
    const updateEvent = database.prepare(`
      UPDATE calendar_events
      SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
          all_day = ?, location = ?, color = ?
      WHERE id = ? AND user_modified = 0
        AND (   title          IS NOT ?
             OR description    IS NOT ?
             OR start_datetime IS NOT ?
             OR end_datetime   IS NOT ?
             OR all_day        IS NOT ?
             OR location       IS NOT ?
             OR color          IS NOT ?
            )
    `);

    const staleWhere = `
      WHERE subscription_id = ?
        AND external_calendar_id NOT IN (SELECT value FROM json_each(?))
        AND user_modified = 0
    `;
    const selectStale = database.prepare(`SELECT id FROM calendar_events ${staleWhere}`);
    const deleteStale = database.prepare(`DELETE FROM calendar_events ${staleWhere}`);

    // Zählt, was den lokalen Stand wirklich verändert hat. Gesehen ist nicht
    // geändert: ein Abo mit 200 Terminen liefert bei jedem Lauf 200 Events,
    // im Regelfall aber keine einzige Änderung.
    let changedEvents = 0;

    withTx(database, () => {
      changedEvents += followSeriesStarts(database, sub.id, series, windowStart, lastSyncBeforeRepair(database, sub));
      // #459: die Standard-Zuweisung trifft nur NEUE Zeilen (nicht
      // rueckwirkend, kein Wiederkehren nach manuellem Entfernen). Gemerkt wird
      // die Zeile, nicht die UID: eine Serie kann eine UID weiterreichen.
      const insertedIds = [];
      for (const ev of flatEvents) {
        try {
          // NUR die Eigenfarbe des Termins (RFC 7986 COLOR); die Abo-Farbe ist
          // geerbt und gehoert nicht in die Eigenfarb-Spalte (#891), sonst
          // verdraengt sie dauerhaft die Farbe der zugewiesenen Person. Der
          // Lesepfad liefert sie als cal_color aus ics_subscriptions nach.
          const color    = ev.color ?? null;
          const existing = findExisting.get(sub.id, ev.uid);
          // Der Feed-Stand in genau der Form, die der Reset zurückschreibt.
          const feedOriginal = JSON.stringify({
            title:          ev.summary     ?? null,
            description:    ev.description ?? null,
            start_datetime: ev.dtstart     ?? null,
            end_datetime:   ev.dtend       ?? null,
            all_day:        ev.allDay ? 1 : 0,
            location:       ev.location    ?? null,
            color,
          });
          if (existing) {
            // Dieselben Werte binden die SET-Liste und den Vergleich.
            const values = [
              ev.summary, ev.description, ev.dtstart, ev.dtend,
              ev.allDay ? 1 : 0, ev.location, color,
            ];
            const updated = updateEvent.run(...values, existing.id, ...values).changes;
            changedEvents += updated;
            updateFeedOriginal.run(feedOriginal, existing.id, feedOriginal);
            const providerStatus = providerStatusOf(ev);
            changedEvents += updateProviderStatus.run(providerStatus, existing.id, providerStatus).changes;
            // Im Feed verschoben (#1377): die Erinnerungen ziehen mit. Nur wenn
            // das UPDATE griff - eine lokal bearbeitete Zeile (user_modified)
            // behaelt ihren Start und damit auch ihre Erinnerungen.
            if (updated) followInboundStartChange(database, existing.id, existing.start_datetime, ev.dtstart);
          } else {
            insertedIds.push(insertEvent.run(ev.summary, ev.description, ev.dtstart, ev.dtend,
              ev.allDay ? 1 : 0, ev.location, color, ev.uid, sub.id, ev.rrule, createdBy, feedOriginal,
              providerStatusOf(ev)).lastInsertRowid);
            changedEvents++;
          }
        } catch (err) { log.error(`Upsert UID ${ev.uid}: ${err.message}`); }
      }
      const staleArgs = [sub.id, JSON.stringify([...seenUids])];
      // Comments belong to the series, and the window drops single occurrences of it.
      const stale = /** @type {{ id: number }[]} */ (selectStale.all(...staleArgs));
      carrySeriesComments(database, stale.map((row) => row.id));
      changedEvents += deleteStale.run(...staleArgs).changes;

      // #459, #1897: neu importierte Termine den Standard-Personen zuweisen.
      const defaultAssignees = readDefaultAssignees(database, 'subscription', sub.id);
      if (defaultAssignees.length) {
        for (const id of insertedIds) assignDefaultToEvent(database, id, defaultAssignees);
      }

      database.prepare(`UPDATE ics_subscriptions SET last_sync = ?, etag = ?, last_modified = ? WHERE id = ?`)
        .run(new Date().toISOString(), newEtag, newLastModified, sub.id);
    });

    // Ein Lauf, der nichts verändert hat, gehört nicht ins Standard-Log: er
    // wiederholt sich bei jedem Scheduler-Tick.
    const summary = `Subscription ${sub.id} (${sub.name}): ${flatEvents.length} events seen, ${changedEvents} changed.`;
    if (changedEvents > 0) log.info(summary);
    else log.debug(summary);
    recordSyncAttempt(database, sub.id, null);
  } catch (err) {
    // Past the fetch (parsing, expansion limits, the write itself): still a failed attempt
    // for the "keeps failing" streak (#3663), even though it has no `rethrowFetch` gate -
    // recorded once here, then rethrown exactly as before this streak existed.
    recordSyncAttempt(database, sub.id, err);
    throw err;
  } finally { syncingNow.delete(sub.id); }
}

/**
 * Als Job, der liest, auf einen Anbieter wartet und dann schreibt: waehrend
 * eines Restores beginnt er nicht, ein laufender wird abgewartet - sonst
 * schriebe er sein Ergebnis in die gerade eingespielte Datenbank (Codex-Befund
 * in #1431, siehe server/utils/restore-state.js).
 */
function sync(subscriptionId, opts = {}) {
  return runDbJob((database) => syncUntracked(database, subscriptionId, opts));
}

/**
 * `rethrowFetch` nur mit einer Id (#2566): ein einzelnes Abo, auf das jemand
 * wartet, wirft seinen Fehler; der Lauf ueber alle faengt ihn je Abo ab.
 * @param {Connection} database
 */
async function syncUntracked(database, subscriptionId, { rethrowFetch = false } = {}) {
  const subs = subscriptionId
    ? database.prepare('SELECT * FROM ics_subscriptions WHERE id = ?').all(subscriptionId)
    : database.prepare('SELECT * FROM ics_subscriptions').all();
  const rethrow = Boolean(subscriptionId) && rethrowFetch;
  for (const sub of subs) {
    try { await syncOne(database, sub, { rethrowFetch: rethrow }); }
    catch (err) {
      log.error(`Subscription ${sub.id} sync failed: ${err.message}`);
      if (rethrow) throw err;
    }
  }
}

/**
 * Ein Abo, wie die API es zeigt: die Standard-Personen aus der Join-Tabelle
 * (#1897). Die alte Spalte gilt nicht mehr und wird mit der primaeren Person
 * ueberschrieben, damit ein Aufrufer der Altform nichts Veraltetes liest.
 */
/** @param {Connection} database */
function withAssignees(database, sub, ids = readDefaultAssignees(database, 'subscription', sub.id)) {
  // consecutive_failures/failure_notified (#3663) are internal retry/notice
  // bookkeeping, not part of the API surface - same as the CalDAV accounts'
  // own failure columns, which stay out of listAccounts()'s explicit column list.
  const { consecutive_failures: _consecutiveFailures, failure_notified: _failureNotified, ...rest } = sub;
  return { ...rest, ...assigneeFields(ids) };
}

/**
 * Ein Abo mit seinen Standard-Personen, oder undefined.
 * @param {Connection} database
 */
function getOne(database, subId) {
  const sub = database.prepare('SELECT * FROM ics_subscriptions WHERE id = ?').get(subId);
  return sub ? withAssignees(database, sub) : undefined;
}

/**
 * Who has this subscription in the list (getAll): its owner, and everybody when it is shared.
 * @param {any} sub @param {any} userId
 */
function isKnownTo(sub, userId) {
  return Boolean(sub.shared) || Number(sub.created_by) === Number(userId);
}

/** @param {Connection} database */
function getAll(database, userId) {
  const sets = readAllDefaultAssignees(database, 'subscription');
  return database.prepare(`
    SELECT * FROM ics_subscriptions WHERE shared = 1 OR created_by = ? ORDER BY name ASC
  `).all(userId).map((sub) => withAssignees(database, sub, sets.get(Number(sub.id)) ?? []));
}

/**
 * Reduziert eine ICS-RRULE auf das lokal unterstützte Subset
 * (FREQ / INTERVAL / BYDAY, monatlich auch mit Ordnungszahl / UNTIL / COUNT) und gibt sie ohne "RRULE:"-Präfix
 * zurück – passend zum rrule()-Validator und zur Recurrence-Engine. Nicht
 * abbildbare Angaben (BYMONTHDAY ausser -1, andere Ordinalzahlen …) fallen weg.
 * COUNT begrenzt endliche Serien; ohne Erhalt würde aus einer 10-fachen
 * Wiederholung eine unendliche Serie (#513). COUNT und UNTIL schließen sich
 * laut RFC 5545 aus – bei beidem gewinnt COUNT (die konkrete Anzahl).
 */
function toLocalRRule(raw) {
  if (!raw) return null;
  const body  = String(raw).replace(/^RRULE:/i, '');
  const parts = {};
  for (const seg of body.split(';')) {
    const eq = seg.indexOf('=');
    if (eq === -1) continue;
    parts[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1).toUpperCase();
  }
  const freq = parts.FREQ;
  if (!['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(freq)) return null;
  let rule = `FREQ=${freq}`;
  const interval = parseInt(parts.INTERVAL ?? '1', 10);
  if (Number.isInteger(interval) && interval > 1 && interval < 100) rule += `;INTERVAL=${interval}`;
  // Monatlich am n-ten Wochentag (#2876), auch als BYDAY + BYSETPOS geschrieben:
  // gelesen wird mit derselben Funktion, die spaeter rechnet.
  const nth = parseRRule(body.toUpperCase())?.bydayOrdinal;
  if (nth) {
    rule += `;BYDAY=${nth.ordinal}${['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][nth.weekday]}`;
  } else if (parts.BYDAY) {
    const days = parts.BYDAY.split(',')
      .map((d) => d.trim())
      .filter((d) => /^(MO|TU|WE|TH|FR|SA|SU)$/.test(d));
    if (days.length) rule += `;BYDAY=${days.join(',')}`;
  }
  // Genau `-1` bei MONTHLY, in der Reihenfolge, die der Validator erwartet
  // (#960). Der Reduzierer laesst alles weg, was die Engine nicht bedient - und
  // seit "am letzten Tag des Monats" darstellbar ist, gehoert es dazu. Ohne
  // diese Zeile kaeme eine importierte Monatsletzten-Serie als blosses
  // `FREQ=MONTHLY` an und liefe danach auf dem Tag ihres Startdatums.
  // Beside a weekday the two limit each other (RFC 5545), and that is how the engine computes them:
  // "the last Friday, where it is the last day of the month". Dropping one would add dates (#3921).
  if (freq === 'MONTHLY' && String(parts.BYMONTHDAY ?? '').trim() === '-1') rule += ';BYMONTHDAY=-1';
  const count = parts.COUNT ? parseInt(parts.COUNT, 10) : null;
  if (Number.isInteger(count) && count > 0) {
    // The validator takes four digits; a longer count would leave a rule that cannot be cut (#3921).
    rule += `;COUNT=${Math.min(Number(count), 9999)}`;
  } else if (parts.UNTIL) {
    const m = /^(\d{8})(T\d{6}Z)?/.exec(parts.UNTIL);
    if (m) rule += `;UNTIL=${m[1]}${m[2] || ''}`;
  }
  return rule;
}

/**
 * Der Kalender oder die Personen eines Imports kommen nach dem Laden des Feeds
 * nicht mehr in Frage (#2947): dieselbe Absage, die die Route vor dem Laden
 * gegeben haette. Ein TypeError wie die Kalender-Absage davor: Aufrufer, die
 * den Dienst direkt rufen, sehen dieselbe Art Fehler.
 */
class ImportRefusedAfterFeed extends TypeError {
  /** @param {string} error @param {string | undefined} reason */
  constructor(error, reason) {
    super(error);
    this.name = 'ImportRefusedAfterFeed';
    /** The 400 the route gives for this before the feed was loaded. */
    this.answer = { error, reason };
  }
}

/**
 * Einmaliger Import von Terminen aus einer ICS-Datei (roher Text) oder einem
 * geteilten Kalender-Feed (URL) in echte, bearbeitbare lokale Termine
 * (external_source='local', subscription_id=NULL). Anders als ein Abonnement
 * werden die Termine nicht periodisch synchronisiert und gehören danach dem
 * Nutzer. Wiederholungsserien bleiben als Serie erhalten (RRULE, nicht
 * expandiert); die Herkunfts-UID wird als external_calendar_id gespeichert, um
 * versehentliche Doppelimporte desselben Feeds zu überspringen.
 *
 * PERSONEN FUER DEN LAUF (#1940). `assigneeIds` (geprueft von der Route,
 * Haushaltsmitglieder) bekommt jeder neue Termin dieses Laufs. Ein Termin, den
 * dieselbe Person schon importiert hat (gleiche UID), wird dann nicht bloss
 * uebersprungen: die gewaehlten Personen kommen zu denen dazu, die schon daran
 * stehen. So landet der Zahnarzttermin zweier Kinder aus zwei Links als EIN
 * Termin mit beiden. Gesucht wird dann in jedem lokalen Kalender - die Frage
 * ist "ist der Termin schon hier", nicht "in diesem Kalender". Nichts wird
 * entfernt, nichts sonst am Termin geaendert. Ohne Personen bleibt alles wie
 * bisher. Die Personen werden nicht gespeichert: ein Import hat keinen
 * Kalender, der sie fuer spaeter tragen koennte.
 *
 * @param {Connection} database
 * @returns {Promise<{ imported:number, skipped:number, assigned:number, total:number }>}
 *   `assigned`: schon vorhandene Termine, die dabei eine Person dazubekamen
 *   (sie zaehlen auch in `skipped`).
 */
async function importToLocal(database, userId, { ics, url, color, localCalendarId = null, assigneeIds = [], assertStillAllowed = () => {} } = {}) {
  let rawEvents;
  if (typeof ics === 'string' && ics.trim()) {
    rawEvents = withinIcsLimits(() => parseICS(ics, { maxEntries: MAX_ICS_ENTRIES }));
  } else if (typeof url === 'string' && url.trim()) {
    const result = await fetchAndParse(url, null, null);
    rawEvents = result.events || [];
  } else {
    throw new Error('Either an ICS file or a URL is required.');
  }
  // Die Gates der Route (Modulrecht) gelten nach dem Laden des Feeds (#2947).
  assertStillAllowed();
  const calendarCheck = validateCalendarId(database, localCalendarId);
  // Der Kalender wurde waehrend des Ladens geloescht (#2947): dieselbe 400 wie
  // davor, mit dem Grund nur fuer "gibt es nicht mehr" - wie die Route.
  if (calendarCheck.error) {
    throw new ImportRefusedAfterFeed(calendarCheck.error,
      calendarCheck.reason === 'calendar_selected_calendar_not_found' ? calendarCheck.reason : undefined);
  }
  // Ebenso die Personen (#2947): die Route hat sie vor dem Laden des Feeds
  // geprueft; wer seitdem aus dem Haushalt fiel, bekommt keinen Termin.
  if (assigneeIds?.length) {
    const assigneeCheck = validateAssigneeIds(database, { assignee_user_ids: assigneeIds }, {
      listField: 'assignee_user_ids', singleField: 'assignee_user_id',
    });
    if ('error' in assigneeCheck && assigneeCheck.error) throw new ImportRefusedAfterFeed(assigneeCheck.error, assigneeCheck.reason);
  }
  // RECURRENCE-ID-Overrides zusammenführen: Master behält die Serie, geänderte
  // Einzel-Vorkommen werden eigenständige Termine statt die Serie zu killen (#549).
  rawEvents = normalizeRecurrenceOverrides(rawEvents);

  // Die Farbe des Formulars ist nur dann eine Eigenfarbe, wenn sie von der des
  // Zielkalenders abweicht (#2303). Bis dahin stand hier `color || '#007AFF'`
  // mit der Begruendung, ein Import habe keinen Kalender, von dem er erben
  // koennte - seit es lokale Kalender gibt, hat er einen, und die kopierte
  // Farbe hielt ihn bei jedem Umfaerben auf der alten fest. Eine COLOR aus der
  // Datei selbst bleibt wie im Abo-Sync (#891) die Farbe dieses Termins.
  const { color: fallbackColor, chosen: fallbackChosen } = importedEventColor(database, localCalendarId, color);
  // `series_authored = 1`: die Termine gehoeren nach dem Import dem Nutzer und
  // sind lokale Zeilen wie jede hier angelegte - so hat sie der ausgehende Weg
  // schon behandelt, als er noch `external_source` las (#1935).
  const insert = database.prepare(`
    INSERT INTO calendar_events
      (title, description, start_datetime, end_datetime, all_day, location,
       color, external_calendar_id, external_source, subscription_id,
       recurrence_rule, tzid, user_modified, created_by, local_calendar_id, series_authored, color_modified)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local', NULL, ?, ?, 0, ?, ?, 1, ?)
  `);
  const existsStmt = database.prepare(`
    SELECT 1 FROM calendar_events e
    WHERE e.created_by = ? AND e.subscription_id IS NULL AND e.external_calendar_id = ?
      AND ${localCalendarIdSql()} = ?
    LIMIT 1
  `);

  // Mit Personen: der Termin derselben Person mit derselben UID, in jedem
  // lokalen Kalender. Die aelteste Zeile, falls ein frueherer Lauf ohne Personen
  // ihn in zwei Kalender gelegt hat.
  //
  // NUR EIN FRUEHERER IMPORT, NIE EIN GESPIEGELTER TERMIN (Review zu #1940):
  // ein aus CalDAV, iCloud oder Google eingelesener Termin traegt dieselbe Art
  // UID in `external_calendar_id`, gehoert dem Konto, das den Sync betreibt, und
  // hat keine `subscription_id` - ohne `external_source = 'local'` haette der
  // Import an ihm Zuweisung, Erinnerungen und Anhangrechte geaendert.
  const existingAnyCalendar = database.prepare(`
    SELECT e.id, e.assigned_to FROM calendar_events e
    WHERE e.created_by = ? AND e.subscription_id IS NULL AND e.external_source = 'local'
      AND e.external_calendar_id = ?
    ORDER BY e.id LIMIT 1
  `);
  const assigneesOf = database.prepare('SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id');
  const setPrimary = database.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ? AND assigned_to IS NULL');
  const people = [...new Set((assigneeIds ?? []).map(Number))];
  const nowKey = remindAtCompareKey(new Date());

  // Die Personen zu einem schon vorhandenen Termin dazu. Ueber
  // setEventAssignments(), die eine Schreibstelle der Zuweisung: sie gibt der
  // neuen Person die Erinnerungen des Anlegers und gleicht die Freigabe eines
  // Anhangs an - nur dazu, nie enger (#1358). Vergangene geerbte Erinnerungen
  // gelten als verworfen wie beim Nachtragen (#1154).
  // @returns {boolean} true, wenn mindestens eine Person dazukam
  const addPeople = (eventId, primary) => {
    const before = assigneesOf.all(eventId).map((r) => Number(r.user_id));
    const added = people.filter((id) => !before.includes(id));
    if (primary == null) setPrimary.run(people[0], eventId);
    if (!added.length) return false;
    setEventAssignments(database, eventId, [...before, ...added], { grantAssigneesOnly: true });
    settlePastInheritedReminders(database, eventId, added, nowKey);
    return true;
  };

  let imported = 0;
  let skipped  = 0;
  let assigned = 0;
  const total  = rawEvents.length;

  withTx(database, () => {
    for (const ev of rawEvents) {
      if (!ev.dtstart) { skipped++; continue; }
      // Ein abgesagter Termin wird gar nicht erst uebernommen (#2499): ohne
      // Sync gibt es keine Wiederzusage, die ihn spaeter zurueckholte, und die
      // Kopie gehoert danach dem Nutzer - eine Absage darin waere tot.
      if (providerStatusOf(ev) === 'CANCELLED') { skipped++; continue; }
      if (ev.uid && people.length) {
        const existing = existingAnyCalendar.get(userId, ev.uid);
        if (existing) {
          skipped++;
          if (addPeople(existing.id, existing.assigned_to)) assigned++;
          continue;
        }
      } else if (ev.uid && existsStmt.get(userId, ev.uid, localCalendarId ?? defaultCalendarId(database))) {
        skipped++;
        continue;
      }
      try {
        const localRule = toLocalRRule(ev.rrule);
        // Die Zone des DTSTART bleibt an der Serie (#2306), wie bei CalDAV und
        // iCloud: ohne sie liefen die Vorkommen nach einer Umstellung auf der
        // UTC-Uhr des Starts weiter, und eine Absage traf den Nachbartag.
        // Nur an einer Serie - ein Einzeltermin hat keine Vorkommen zu halten -
        // und nur eine IANA-Zone: einen fremden Namen (Windows-Zonen) kennt
        // die Expansion nicht, der Start bleibt dann wie bisher ohne Zone.
        const tzid = localRule && !ev.allDay && isValidTimeZone(ev.tzid) ? ev.tzid : null;
        const info = insert.run(
          ev.summary, ev.description, ev.dtstart, ev.dtend,
          ev.allDay ? 1 : 0, ev.location, ev.color || fallbackColor || null,
          ev.uid || null, localRule, tzid, userId, localCalendarId,
          // Die Herkunft der Farbe (#2303): eine COLOR aus der Datei und eine
          // abweichend gewaehlte Formularfarbe sind Angaben UEBER DIESEN
          // Termin (1); nur eine Kopie der Kalenderfarbe (0) folgt dem Kalender.
          ev.color || fallbackChosen ? 1 : 0,
        );
        // EXDATE nur übernehmen, wenn die Serie erhalten blieb (localRule != null).
        // Schluessel in Format A, wo die Uhr der Zeile das Vorkommen kennt
        // (#2000, #2034 Schritt 5).
        if (localRule && Array.isArray(ev.exdates) && ev.exdates.length) {
          storeImportedExceptions(database, Number(info.lastInsertRowid), ev);
        }
        if (people.length) assignDefaultToEvent(database, Number(info.lastInsertRowid), people);
        imported++;
      } catch (err) {
        log.error(`Import UID ${ev.uid}: ${err.message}`);
        skipped++;
      }
    }
  });

  log.info(`Imported ${imported}/${total} events for user ${userId} (${skipped} skipped, ${assigned} assigned).`);
  return { imported, skipped, assigned, total };
}

/** @param {Connection} database */
async function create(database, userId, { name, url, color, shared, default_assignee_user_ids = [] }) {
  const normalizedUrl = normalizeUrl(url);
  await checkSSRF(normalizedUrl);
  // Die Zuweisung steht VOR dem ersten syncOne() in der Zeile - danach gesetzt
  // hätte sie die eben eingelesenen Termine nicht mehr erreicht (#730).
  const subId = withTx(database, () => {
    const id = Number(database.prepare(
      `INSERT INTO ics_subscriptions (name,url,color,shared,created_by)
       VALUES (?,?,?,?,?)`
    ).run(name, normalizedUrl, color, shared ? 1 : 0, userId).lastInsertRowid);
    writeDefaultAssignees(database, 'subscription', id, default_assignee_user_ids);
    return id;
  });
  const newSub = database.prepare('SELECT * FROM ics_subscriptions WHERE id = ?').get(subId);
  // Das Abo steht; ein gescheiterter erster Abruf ist eine Warnung, kein
  // Fehlschlag des Anlegens. `syncError` ist der Fehler selbst, die Route
  // macht daraus Text und Fall (#2566).
  let syncError = null;
  try { await syncOne(database, newSub, { rethrowFetch: true }); } catch (err) { syncError = err; }
  return { sub: withAssignees(database, newSub), syncError };
}

/** @param {Connection} database */
function update(database, userId, subId, fields, isAdmin) {
  const sub = database.prepare('SELECT * FROM ics_subscriptions WHERE id = ?').get(subId);
  if (!sub || (!isAdmin && !isKnownTo(sub, userId))) return null;
  if (!isAdmin && sub.created_by !== userId) throw new Error('Not authorized.');
  // Only the owner shares a private one: shared, its address is shown to the administrators.
  if (fields.shared && !isKnownTo(sub, userId)) throw new Error('Not authorized.');
  const name   = fields.name   !== undefined ? fields.name   : sub.name;
  const color  = fields.color  !== undefined ? fields.color  : sub.color;
  const shared = fields.shared !== undefined ? (fields.shared ? 1 : 0) : sub.shared;
  withTx(database, () => {
    database.prepare(`UPDATE ics_subscriptions SET name = ?, color = ?, shared = ? WHERE id = ?`)
      .run(name, color, shared, subId);
    if (fields.default_assignee_user_ids !== undefined) {
      writeDefaultAssignees(database, 'subscription', subId, fields.default_assignee_user_ids);
    }
  });
  return withAssignees(database, database.prepare('SELECT * FROM ics_subscriptions WHERE id = ?').get(subId));
}

/** @param {Connection} database */
function remove(database, userId, subId, isAdmin) {
  const sub = database.prepare('SELECT * FROM ics_subscriptions WHERE id = ?').get(subId);
  if (!sub || (!isAdmin && !isKnownTo(sub, userId))) return false;
  if (!isAdmin && sub.created_by !== userId) throw new Error('Not authorized.');
  database.prepare('DELETE FROM ics_subscriptions WHERE id = ?').run(subId);
  return true;
}

export { isKnownTo, sync, getAll, getOne, create, update, remove, importToLocal, ImportRefusedAfterFeed, toLocalRRule, fetchAndParse, normalizeUrl, checkSSRF, isPrivateNetworkAllowed };
