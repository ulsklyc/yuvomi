// --------------------------------------------------------
// Verbindung: Konfiguration, OAuth, die Wache gegen eine ersetzte Verbindung,
// Kalenderliste und Auswahl, Status und Trennen.
// Überblick und Schichtung: server/services/google-calendar.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { googleApi } from '../../utils/google-api.js';
import crypto from 'node:crypto';
import { withTx } from '../../db/tx.ts';
import { decodeHtmlEntities } from '../../utils/html-entities.js';
import { assigneeFields, readAllDefaultAssignees } from '../default-assignees.js';
import { parseRuleOffsets } from '../event-rule-reminders.js';
import { countSourceEvents, deleteSourceEvents } from '../calendar-prune.js';
import { readSyncOutcome } from '../sync-outcome.js';
import { announceReauthNeeded } from '../calendar-reauth-notice.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('Google');

export const GOOGLE_COLOR = '#4285F4';

/** @param {Connection} conn */
export function upsertExternalCalendar(conn, source, externalId, name, color) {
  // Provider-Namen können HTML-entity-encoded sein (Google liefert das z. B. für
  // Import-Kalender) — zu Klartext normalisieren, sonst escaped die UI doppelt.
  const row = conn.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(source, external_id) DO UPDATE SET
      name  = excluded.name,
      color = excluded.color
    RETURNING id
  `).get(source, externalId, decodeHtmlEntities(name), color);
  return row.id;
}

// --------------------------------------------------------
// OAuth2-Client (lazy initialisiert)
// --------------------------------------------------------

function createClient() {
  const clientId     = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const redirectUri  = process.env.GOOGLE_REDIRECT_URI;

  if (!clientId || !clientSecret || !redirectUri) {
    // `code`: the route answers this own case with its sentence (Phase 0 H).
    throw Object.assign(new Error('[Google] GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI must be set.'), { code: 'google_not_configured' });
  }

  return new (googleApi().auth.OAuth2)(clientId, clientSecret, redirectUri);
}

// --------------------------------------------------------
// sync_config Helfer
// --------------------------------------------------------

/** @param {Connection} conn */
function cfgGet(conn, key) {
  const row = conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(key);
  return row ? row.value : null;
}

/** @param {Connection} conn */
export function cfgSet(conn, key, value) {
  conn.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                   updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(key, value);
}

/** @param {Connection} conn */
function cfgDel(conn, key) {
  conn.prepare('DELETE FROM sync_config WHERE key = ?').run(key);
}

/** @param {Connection} conn */
export function isReadonly(conn) {
  return cfgGet(conn, 'google_readonly') === '1';
}

/** @param {Connection} conn */
export function setReadonly(conn, enabled) {
  if (enabled) {
    cfgSet(conn, 'google_readonly', '1');
  } else {
    cfgDel(conn, 'google_readonly');
  }
}

/** Nur owner/writer dürfen via events.insert beschrieben werden. */
export function isWritableRole(role) {
  return role === 'owner' || role === 'writer';
}

/**
 * Ist überhaupt ein Google-Konto verbunden? (Refresh-Token = dauerhafte Verbindung)
 * @param {Connection} conn
 */
export function isConnected(conn) {
  return !!cfgGet(conn, 'google_refresh_token');
}

// --------------------------------------------------------
// Abgelehntes Refresh-Token (#2019)
// Dasselbe Muster wie needs_reauth bei Outlook: Google hat das Token verworfen
// (abgelaufen im Status "Testing", widerrufen, Passwortwechsel), und kein
// weiterer Lauf ändert daran etwas. Die Karte sagt "neu verbinden", statt
// verbunden auszusehen, und der Sync fasst Google bis zum neuen OAuth nicht an.
// --------------------------------------------------------

export class GoogleReauthRequiredError extends Error {
  constructor(detail = 'invalid_grant') {
    super(`Reconnect required: ${detail}`);
    this.name = 'GoogleReauthRequiredError';
    this.reauthRequired = true;
  }
}

/** Hat Google das Refresh-Token abgelehnt? gaxios meldet es als `invalid_grant`. */
export function isInvalidGrant(err) {
  return err?.response?.data?.error === 'invalid_grant' || err?.message === 'invalid_grant';
}

/** @param {Connection} conn */
export function needsReauth(conn) {
  return cfgGet(conn, 'google_needs_reauth') === '1';
}

/**
 * Ist `token` noch das gespeicherte Refresh-Token? Die Identitätsprobe für alles,
 * was ein Client NACH einem await über die Verbindung schreibt: abgelehnt
 * (withReauthGuard) wie erneuert (`tokens`-Listener). Hat inzwischen ein
 * Trennen, ein neues OAuth oder eine Rotation nebenan ein anderes Token
 * gespeichert, gehört das Ergebnis zu einer abgelösten Verbindung. Aufrufer
 * prüfen und schreiben synchron, ohne await dazwischen.
 * @param {Connection} conn
 */
function isCurrentRefreshToken(conn, token) {
  return token != null && cfgGet(conn, 'google_refresh_token') === token;
}

/**
 * Lässt eine Ablehnung des Tokens durch, bevor ein Handler den Fehler selbst
 * einordnet. invalid_grant kommt als 400, und 400 gilt bei Vormerkungen als
 * endgültig: die Löschung oder Änderung fiele, und der Lauf meldete nie
 * "neu verbinden". Durchgereicht landet sie in withReauthGuard.
 */
export function passOnRefusal(err) {
  if (isInvalidGrant(err) || err instanceof GoogleConnectionReplacedError) throw err;
}

// --------------------------------------------------------
// Abgelöste Verbindung mitten im Lauf (#2035)
// Neu verbinden und Trennen laufen außerhalb der google-Sperre: das OAuth-
// Callback soll nicht auf einen langen Sync warten, und disconnect() ist
// synchron. Ein Durchgang, der gerade auf Google wartet, arbeitet danach mit dem
// Client der alten Verbindung weiter. Er hört deshalb selbst auf, sobald das
// gespeicherte Refresh-Token nicht mehr seines ist: keine weitere Anfrage an das
// alte Konto, kein Import, keine Buchung, kein syncToken, kein Ergebnis in der
// Statuszeile der neuen Verbindung.
// --------------------------------------------------------

export class GoogleConnectionReplacedError extends Error {
  constructor() {
    super('Google connection was replaced while the run was in progress.');
    this.name = 'GoogleConnectionReplacedError';
    // Der Ausgang gehört zu einer Verbindung, die es nicht mehr gibt (sync-outcome.js).
    this.superseded = true;
  }
}

// Die Ressourcen, über die Sync und Sofortversuch mit Google sprechen.
const GUARDED_RESOURCES = new Set(['events', 'calendarList', 'colors']);

/**
 * Bindet einen Kalender-Client an die Verbindung, für die er gebaut wurde. Jede
 * Anfrage prüft vor dem Absenden und nach der Antwort, ob das gespeicherte
 * Refresh-Token noch das des Clients ist; sonst wirft sie
 * GoogleConnectionReplacedError, auch statt eines Fehlers von Google, damit kein
 * Handler ihn als Fehlversuch einer Vormerkung verbucht. Nach der Prüfung folgt
 * bis zum Schreiben kein await mehr.
 *
 * Das Token des Clients zieht der `tokens`-Listener bei einer Rotation mit; eine
 * Attrappe ohne Auth-Client (Suiten) gilt mit dem Token beim Start.
 * @param {Connection} conn
 * @returns {{ calendar: object, assertCurrent: () => void }}
 */
export function bindToConnection(conn, calendar) {
  const startToken = cfgGet(conn, 'google_refresh_token');
  // Gleichheit statt isCurrentRefreshToken: eine Attrappe, die ohne gespeichertes
  // Token startet (Suiten), bleibt bei "kein Token" gültig. Ein echter Client
  // entsteht nie ohne (loadAuthorizedClient wirft).
  const assertCurrent = () => {
    if (cfgGet(conn, 'google_refresh_token') !== (refreshTokenOf(calendar) ?? startToken)) {
      throw new GoogleConnectionReplacedError();
    }
  };
  const wrapResource = (resource) => new Proxy(resource, {
    get(target, prop) {
      const value = Reflect.get(target, prop);
      if (typeof value !== 'function') return value;
      return async (...args) => {
        assertCurrent();
        let result;
        try {
          result = await value.apply(target, args);
        } catch (err) {
          assertCurrent();
          throw err;
        }
        assertCurrent();
        return result;
      };
    },
  });
  // Kein Proxy um den Kalender selbst: googleapis legt `events` & Co. als nicht
  // konfigurierbare Eigenschaften an, die ein Proxy unverändert liefern müsste.
  // Das Objekt erbt alles Übrige (`context` für refreshTokenOf) vom Original.
  const bound = Object.create(calendar);
  for (const name of GUARDED_RESOURCES) {
    const resource = calendar[name];
    if (resource && typeof resource === 'object') {
      Object.defineProperty(bound, name, { value: wrapResource(resource) });
    }
  }
  return { calendar: bound, assertCurrent };
}

export function logSuperseded(what) {
  log.info(`${what} stopped: the Google connection was replaced or removed while it was running.`);
}

/** Das Refresh-Token, das ein OAuth2-Client (oder der Kalender darüber) gerade trägt. */
function refreshTokenOf(clientOrCalendar) {
  const auth = clientOrCalendar?.context?._options?.auth ?? clientOrCalendar;
  return auth?.credentials?.refresh_token ?? null;
}

/**
 * Führt einen Google-Zugriff aus und hält ein abgelehntes Token fest. Der
 * Fehler geht als GoogleReauthRequiredError weiter, damit der Lauf ihn als
 * letzten Fehler verbucht.
 *
 * Festgehalten wird nur gegen das Token, mit dem der abgelehnte Refresh lief:
 * das, das der Client zum Fehlerzeitpunkt trägt. `run` meldet seinen Client
 * oder Kalender über `track` an; der `tokens`-Listener zieht dessen Token bei
 * jeder Rotation mit, ein langer Lauf mit zwei Refreshes (r1 -> r2, dann r2
 * abgelehnt) vergleicht also r2. Ohne angemeldeten Client (Attrappen) gilt das
 * Token beim Start. Hat inzwischen ein neues OAuth oder ein Trennen ein anderes
 * Token gespeichert, betrifft die Ablehnung ein abgelöstes Token, und die
 * Verbindung bleibt stehen. Vergleich und Schreiben laufen in einer
 * Transaktion, ohne await dazwischen.
 * @param {Connection} conn
 */
export async function withReauthGuard(conn, run) {
  const startToken = cfgGet(conn, 'google_refresh_token');
  let source = null;
  const track = (clientOrCalendar) => { source = clientOrCalendar; return clientOrCalendar; };
  try {
    return await run(track);
  } catch (err) {
    if (!isInvalidGrant(err)) throw err;
    const usedToken = refreshTokenOf(source) ?? startToken;
    const marked = withTx(conn, () => {
      if (!isCurrentRefreshToken(conn, usedToken)) return false;
      cfgSet(conn, 'google_needs_reauth', '1');
      return true;
    });
    if (!marked) {
      log.warn('Google refused a refresh token that has since been replaced; the current connection stays active.');
      throw err;
    }
    log.warn('Google refused the refresh token (invalid_grant). Sync paused until the account is reconnected.');
    // Right away (#3663); not awaited, a slow push service must not hold the sync.
    announceReauthNeeded(conn);
    throw new GoogleReauthRequiredError(err?.response?.data?.error_description || 'invalid_grant');
  }
}

/**
 * Holt das Access-Token VOR dem ersten API-Aufruf. Sonst träfe ein abgelehntes
 * Token zuerst die vorgemerkten Löschungen und Änderungen: invalid_grant kommt
 * als 400, und 400 gilt dort als endgültig abgelehnt - die Vormerkung fiele.
 * Eine Attrappe ohne Auth-Client (Suiten) bleibt unberührt.
 */
export async function ensureAccessToken(calendar) {
  const auth = calendar?.context?._options?.auth;
  if (typeof auth?.getAccessToken === 'function') await auth.getAccessToken();
}

/**
 * Kalender-Metadaten (Rolle, Zeitzone, Name, Farbe) einmal je Sync-Lauf holen.
 * Inbound braucht Name/Farbe, Outbound Rolle/Zeitzone - beides steckt in
 * derselben calendarList.get-Antwort.
 * @param {Connection} conn
 * @returns {Promise<{role:string|null,timeZone:string|null,name:string,color:string,refId:number}|null>}
 *          null, wenn der Abruf gescheitert ist - warum, sagt metaFailure().
 */
export async function loadCalendarMeta(conn, calendar, calendarId, cache) {
  if (cache.has(calendarId)) return cache.get(calendarId);
  let info = null;
  try {
    const meta  = await calendar.calendarList.get({ calendarId });
    const color = meta.data.backgroundColor || GOOGLE_COLOR;
    const name  = meta.data.summaryOverride || meta.data.summary || 'Google Calendar';
    info = {
      role:     meta.data.accessRole ?? null,
      timeZone: meta.data.timeZone || null,
      name,
      color,
      refId:    upsertExternalCalendar(conn, 'google', calendarId, name, color),
    };
  } catch (err) {
    passOnRefusal(err);
    log.warn(`Calendar metadata is not accessible (${calendarId}):`, err.message);
    let failures = metaFailures.get(cache);
    if (!failures) metaFailures.set(cache, failures = new Map());
    failures.set(calendarId, err);
  }
  cache.set(calendarId, info);
  return info;
}

// Ein null im Cache sagt nicht, ob der Kalender weg ist oder nur das Netz. Der Grund
// hängt deshalb am Cache selbst: er lebt so lange wie der Lauf, der ihn gecacht hat,
// und jeder spätere Treffer im selben Lauf findet ihn.
const metaFailures = new WeakMap();

/** Der Fehler, an dem der Metadaten-Abruf für calendarId in diesem Lauf scheiterte. */
export function metaFailure(cache, calendarId) {
  return metaFailures.get(cache)?.get(calendarId) ?? null;
}

// --------------------------------------------------------
// Kalenderauswahl (Mehrkalender, Issue #237)
// --------------------------------------------------------

/**
 * Alle bekannten Kalenderauswahl-Zeilen.
 * @param {Connection} conn
 */
export function listSelection(conn) {
  return conn.prepare(
    'SELECT calendar_id, name, color, enabled, sync_token, last_sync FROM google_calendar_selection'
  ).all();
}

/**
 * IDs der aktuell aktivierten Kalender.
 * @param {Connection} conn
 */
export function enabledCalendarIds(conn) {
  return conn.prepare(
    'SELECT calendar_id FROM google_calendar_selection WHERE enabled = 1'
  ).all().map((r) => r.calendar_id);
}

/** Wie oft ein Kalender in diesem Prozess abgewählt wurde. @type {Map<string, number>} */
const deselections = new Map();

/**
 * Prüfer für einen laufenden Abruf: ist der Kalender seit jetzt durchgehend
 * gewählt? Ab- und wieder angewählt zählt als Nein - das Abwählen hat Termine und
 * Token gelöscht, und der Token dieses Abrufs übersprang sie danach für immer.
 * @param {Connection} conn
 * @param {string} calendarId
 */
export function selectionWatch(conn, calendarId) {
  const start = deselections.get(calendarId);
  return () => deselections.get(calendarId) === start && enabledCalendarIds(conn).includes(calendarId);
}

/**
 * Aktiviert/deaktiviert einen Kalender. Beim Aktivieren werden name/color
 * (sofern übergeben) als Metadaten gespeichert. Beim Deaktivieren werden die
 * importierten Events dieses Kalenders entfernt und der Sync-Token zurückgesetzt,
 * damit ein erneutes Aktivieren sauber von Grund auf neu liest.
 * @param {Connection} conn
 * @param {string} calendarId
 * @param {boolean} enabled
 * @param {{name?:string,color?:string}} [meta]
 */
export function setCalendarEnabled(conn, calendarId, enabled, meta = {}) {
  if (typeof calendarId !== 'string' || calendarId.trim().length === 0) {
    throw new Error('[Google] calendarId fehlt oder ist ungültig.');
  }
  const id = calendarId.trim();
  const flag = enabled ? 1 : 0;

  conn.prepare(`
    INSERT INTO google_calendar_selection (calendar_id, name, color, enabled)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(calendar_id) DO UPDATE SET
      enabled = excluded.enabled,
      name    = COALESCE(excluded.name, google_calendar_selection.name),
      color   = COALESCE(excluded.color, google_calendar_selection.color)
  `).run(id, meta.name || id, meta.color || null, flag);

  if (!enabled) {
    deselections.set(id, (deselections.get(id) ?? 0) + 1);
    conn.prepare(`
      DELETE FROM calendar_events
      WHERE external_source = 'google' AND calendar_ref_id IN (
        SELECT id FROM external_calendars WHERE source = 'google' AND external_id = ?
      )
    `).run(id);
    conn.prepare(
      'UPDATE google_calendar_selection SET sync_token = NULL, last_sync = NULL WHERE calendar_id = ?'
    ).run(id);
    forgetFailedEvents(conn, [id]);
  }
}

/**
 * Per-Kalender-Sync-Token + last_sync nach erfolgreichem Inbound speichern.
 * @param {Connection} conn
 */
export function recordSyncToken(conn, calendarId, token) {
  conn.prepare(`
    UPDATE google_calendar_selection
    SET sync_token = ?, last_sync = strftime('%Y-%m-%dT%H:%M:%SZ','now')
    WHERE calendar_id = ?
  `).run(token, calendarId);
}

/** @param {Connection} conn */
export function getSyncToken(conn, calendarId) {
  const row = conn.prepare(
    'SELECT sync_token FROM google_calendar_selection WHERE calendar_id = ?'
  ).get(calendarId);
  return row ? row.sync_token : null;
}

// --------------------------------------------------------
// Termine, die sich nicht speichern ließen (#3529)
//
// Steht je Verbindung in sync_config, nicht im Speicher: die Versuche müssen
// einen Neustart überleben. Form: { [calendarId]: { [eventId]: Versuche } }.
// Danach rückt der Token vor, der Eintrag bleibt: jeder Lauf holt den Termin
// einzeln und versucht ihn erneut, bis er gespeichert oder bei Google gelöscht
// ist. Bis dahin nennt ihn die Statuszeile.
// --------------------------------------------------------

const FAILED_EVENTS_KEY = 'google_failed_events';

/** So viele Läufe hält ein gescheiterter Termin den syncToken seines Kalenders auf. */
export const MAX_EVENT_ATTEMPTS = 3;

/**
 * @param {Connection} conn
 * @returns {Record<string, Record<string, number>>}
 */
function readFailedEvents(conn) {
  const raw = cfgGet(conn, FAILED_EVENTS_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (err) {
    // Nicht als leer behandeln: ein wartender Termin fiele still weg.
    throw new Error(`[Google] sync_config.${FAILED_EVENTS_KEY} is not readable: ${/** @type {Error} */ (err).message}`);
  }
}

/**
 * @param {Connection} conn
 * @param {Record<string, Record<string, number>>} all
 */
function writeFailedEvents(conn, all) {
  if (Object.keys(all).length) cfgSet(conn, FAILED_EVENTS_KEY, JSON.stringify(all));
  else cfgDel(conn, FAILED_EVENTS_KEY);
}

/**
 * Schreibt das Ergebnis eines Kalender-Laufs fort.
 * @param {Connection} conn
 * @param {string} calendarId
 * @param {{ seen: Set<string>, failed: Set<string> }} run alle IDs der Antwort und die gescheiterten
 * @returns {{ retry: boolean, recovered: Set<string> }} `retry`: ein Termin
 *   bekommt noch einen Versuch, der syncToken darf nicht vorrücken. `recovered`:
 *   gespeichert, nachdem der Token schon ohne sie weitergerückt war.
 */
export function recordFailedEvents(conn, calendarId, { seen, failed }) {
  return withTx(conn, () => {
    const all = readFailedEvents(conn);
    const events = new Map(Object.entries(all[calendarId] ?? {}));
    /** @type {Set<string>} */
    const recovered = new Set();
    for (const id of seen) {
      if (failed.has(id)) continue;
      if ((events.get(id) ?? 0) >= MAX_EVENT_ATTEMPTS) recovered.add(id);
      events.delete(id);
    }
    let retry = false;
    for (const id of failed) {
      const attempts = (events.get(id) ?? 0) + 1;
      events.set(id, attempts);
      if (attempts < MAX_EVENT_ATTEMPTS) retry = true;
    }
    if (events.size) all[calendarId] = Object.fromEntries(events);
    else delete all[calendarId];
    writeFailedEvents(conn, all);
    return { retry, recovered };
  });
}

/** So viele gescheiterte Termine holt ein Lauf je Kalender höchstens einzeln nach. */
const MAX_SINGLE_RETRIES = 20;

/**
 * Die gescheiterten Termine, die in der Antwort dieses Laufs nicht standen,
 * seltener versuchte zuerst. Solange der syncToken auf einen wartet, steht er
 * in jeder Antwort; fehlt er, schickt Google ihn nicht mehr von sich aus.
 * @param {Connection} conn
 * @param {string} calendarId
 * @param {Set<string>} seen
 * @returns {string[]}
 */
export function unseenFailedEvents(conn, calendarId, seen) {
  return Object.entries(readFailedEvents(conn)[calendarId] ?? {})
    .filter(([id]) => !seen.has(id))
    .sort((a, b) => a[1] - b[1])
    .slice(0, MAX_SINGLE_RETRIES)
    .map(([id]) => id);
}

/**
 * Vergisst die Vermerke abgewählter Kalender.
 * @param {Connection} conn
 * @param {string[]} calendarIds
 */
function forgetFailedEvents(conn, calendarIds) {
  const all = readFailedEvents(conn);
  for (const id of calendarIds) delete all[id];
  writeFailedEvents(conn, all);
}

/**
 * Wie viele Termine zurzeit nicht gespeichert sind. Abgewählte Kalender haben
 * keine Vermerke (forgetFailedEvents).
 * @param {Connection} conn
 */
export function countFailedEvents(conn) {
  return Object.values(readFailedEvents(conn)).reduce((sum, events) => sum + Object.keys(events).length, 0);
}

/**
 * Listet die für den verbundenen Account verfügbaren Google-Kalender.
 * @param {Connection} conn
 * @returns {Promise<Array<{id,summary,primary,backgroundColor,enabled,accessRole,writable}>>}
 */
export async function listCalendars(conn) {
  // Abgelehntes Token (#2019): keine aussichtslose Anfrage an Google, egal wer
  // fragt - Terminformular (sync-targets), Kalenderauswahl. Die Karte sagt
  // "neu verbinden"; Ziele gibt es bis dahin keine.
  if (needsReauth(conn)) return [];
  return withReauthGuard(conn, (track) => listCalendarsWith(conn, track));
}

/** @param {Connection} conn */
async function listCalendarsWith(conn, track = (client) => client) {
  const client   = track(loadAuthorizedClient(conn));
  const calendar = googleApi().calendar({ version: 'v3', auth: client });
  const enabledSet = new Set(enabledCalendarIds(conn));
  // Standard-Personen je Kalender (#459, #1897) aus der geteilten
  // external_calendars-Tabelle und ihrer Join-Tabelle.
  const sets = readAllDefaultAssignees(conn, 'calendar');
  const extRows = conn.prepare(`SELECT id, external_id, reminder_offsets FROM external_calendars WHERE source = 'google'`).all();
  const assigneeMap = new Map(extRows.map((/** @type {any} */ r) => [r.external_id, sets.get(Number(r.id)) ?? []]));
  const reminderMap = new Map(extRows.map((/** @type {any} */ r) => [r.external_id, parseRuleOffsets(r.reminder_offsets)]));

  const items = [];
  let pageToken;
  do {
    const res = await calendar.calendarList.list({ pageToken, maxResults: 250 });
    for (const cal of res.data.items || []) {
      items.push({
        id:              cal.id,
        summary:         cal.summaryOverride || cal.summary || cal.id,
        primary:         !!cal.primary,
        backgroundColor: cal.backgroundColor || GOOGLE_COLOR,
        enabled:         enabledSet.has(cal.id),
        accessRole:      cal.accessRole ?? null,
        writable:        isWritableRole(cal.accessRole),
        ...assigneeFields(assigneeMap.get(cal.id) ?? []),
        reminder_offsets: reminderMap.get(cal.id) ?? [],
        synced:          assigneeMap.has(cal.id),
      });
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);

  return items;
}

// --------------------------------------------------------
// Client mit gespeicherten Tokens laden
// --------------------------------------------------------

/** @param {Connection} conn */
export function loadAuthorizedClient(conn) {
  const accessToken  = cfgGet(conn, 'google_access_token');
  const refreshToken = cfgGet(conn, 'google_refresh_token');

  if (!accessToken || !refreshToken) {
    // `code`: the route answers this own case with its sentence (Phase 0 H).
    throw Object.assign(new Error('[Google] Not configured - complete OAuth first.'), { code: 'google_not_configured' });
  }

  const client = createClient();
  client.setCredentials({
    access_token:  accessToken,
    refresh_token: refreshToken,
    expiry_date:   cfgGet(conn, 'google_token_expiry') ? parseInt(cfgGet(conn, 'google_token_expiry'), 10) : undefined,
  });

  // Token-Refresh automatisch speichern. Liefert Google beim Refresh ein neues
  // Refresh-Token mit, ersetzt es das alte: das alte kann Google danach
  // verwerfen, und der nächste Start schickte ein totes Token (#2019).
  //
  // Geschrieben wird nur, solange das Token, mit dem dieser Client arbeitet,
  // noch das gespeicherte ist: ein Refresh, der erst nach einem Trennen oder
  // neuen Verbinden zurückkommt, stellte sonst die alte Verbindung wieder her.
  // Zum Zeitpunkt des Ereignisses trägt der Client noch das Token, mit dem
  // dieser Refresh lief. Ein rotiertes Token übernimmt er selbst: google-auth-
  // library setzt nach dem Ereignis wieder das Token ein, das in
  // `client.credentials` steht - ohne diese Zeile das alte, und der nächste
  // Refresh im selben Lauf schickte ein abgelöstes Token (#2019).
  client.on('tokens', (tokens) => {
    withTx(conn, () => {
      if (!isCurrentRefreshToken(conn, client.credentials?.refresh_token)) {
        log.debug('Refreshed Google token belongs to a replaced connection, not stored.');
        return;
      }
      if (tokens.access_token)  cfgSet(conn, 'google_access_token', tokens.access_token);
      if (tokens.refresh_token) {
        cfgSet(conn, 'google_refresh_token', tokens.refresh_token);
        client.credentials.refresh_token = tokens.refresh_token;
      }
      if (tokens.expiry_date)   cfgSet(conn, 'google_token_expiry', String(tokens.expiry_date));
      // Ein Refresh der aktuellen Generation ist gelungen: das Token gilt. Ein
      // Marker aus einer überholten Ablehnung fällt im selben Schritt.
      cfgDel(conn, 'google_needs_reauth');
    });
  });

  shareRefreshes(client);
  return client;
}

// Höchstens EIN Refresh je Token und Prozess (#2019). Sync, Sofortversuch und
// Kalenderliste bauen je einen eigenen Client; refreshten zwei davon zugleich
// mit demselben Token, könnte Google eine Anfrage annehmen und rotieren, die
// andere ablehnen - kommt die Ablehnung zuerst an, stünde "neu verbinden" bei
// gültigem Token. Ein zweiter Client mit DEMSELBEN Token wartet deshalb auf den
// laufenden Refresh und übernimmt dessen Ergebnis. Geschlüsselt nach dem Token:
// ein Client mit einem anderen (älteres Token, anderes Konto nach dem
// Neuverbinden) bekäme sonst das Access-Token einer fremden Verbindung.
const refreshesInFlight = new Map();

function shareRefreshes(client) {
  client.refreshTokenNoCache = function sharedRefresh(refreshToken) {
    const running = refreshesInFlight.get(refreshToken);
    if (!running) {
      const own = Object.getPrototypeOf(this).refreshTokenNoCache.call(this, refreshToken);
      // Der geteilte Ausgang lehnt nie ab: ohne Wartende bliebe eine Ablehnung
      // sonst unbehandelt. Wer wartet, wirft sie selbst wieder.
      const shared = own
        .then((r) => ({ r }), (err) => ({ err }))
        .finally(() => { refreshesInFlight.delete(refreshToken); });
      refreshesInFlight.set(refreshToken, shared);
      return own.then((r) => ({ ...r, tokens: { ...r.tokens } }));
    }
    return running.then(({ r, err }) => {
      if (err) throw err;
      // Rotiert: auch dieser Client arbeitet ab jetzt mit dem neuen Token.
      if (r.tokens?.refresh_token) this.credentials.refresh_token = r.tokens.refresh_token;
      return { ...r, tokens: { ...r.tokens } };
    });
  };
}

/**
 * Der Kalender-Client mit den gespeicherten Tokens. Sync-Lauf und Sofortversuch
 * bauen ihn per Vorgabe selbst; eine Suite reicht stattdessen eine Attrappe
 * herein, damit sie die Sperre an genau diesen beiden Einstiegen treiben kann
 * (#593) statt nur an server/utils/sync-lock.js für sich.
 * @param {Connection} conn
 */
export function authorizedCalendar(conn) {
  return googleApi().calendar({ version: 'v3', auth: loadAuthorizedClient(conn) });
}

// --------------------------------------------------------
// Öffentliche API
// --------------------------------------------------------

/**
 * Generiert die Google OAuth2-URL zum Weiterleiten des Admins.
 * @returns {string} Auth-URL
 */
/**
 * Generiert die Google OAuth2-URL zum Weiterleiten des Admins.
 * Enthalt einen CSRF-sicheren state-Parameter.
 * @param {object} session - Express-Session-Objekt (state wird dort gespeichert)
 * @returns {string} Auth-URL
 */
export function getAuthUrl(session) {
  const client = createClient();
  const state = crypto.randomBytes(32).toString('hex');
  if (session) session.googleOAuthState = state;
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt:      'consent',
    scope:       ['https://www.googleapis.com/auth/calendar'],
    state,
  });
}

/**
 * OAuth-Callback: tauscht Code gegen Tokens, speichert in sync_config.
 * @param {Connection} conn
 * @param {string} code - Code aus dem OAuth-Callback-Query-Parameter
 */
export async function handleCallback(conn, code) {
  const client = createClient();
  const { tokens } = await client.getToken(code);

  if (!tokens.refresh_token) {
    throw new Error('[Google] No refresh token received. Revoke access in your Google account and connect again.');
  }

  // Neu verbinden ohne Trennen (#2019, Knopf "Neu verbinden"): Auswahl und
  // syncTokens stehen noch. Gelesen nach dem await, im selben Schritt wie das
  // Schreiben der Tokens.
  const reconnect = isConnected(conn);
  cfgSet(conn, 'google_access_token',  tokens.access_token);
  cfgSet(conn, 'google_refresh_token', tokens.refresh_token);
  if (tokens.expiry_date) cfgSet(conn, 'google_token_expiry', String(tokens.expiry_date));
  // Das neue Token gilt wieder: der Sync darf Google erneut ansprechen (#2019).
  cfgDel(conn, 'google_needs_reauth');

  log.info('OAuth successful - tokens saved.');
  if (reconnect) await dropUnreachableSelection(conn);
}

/**
 * Nach einem Neuverbinden kann ein anderes Google-Konto dahinterstehen. Dessen
 * Liste kennt die Kalender des alten nicht: events.list liefe für sie in ein
 * 404, an dem jeder Lauf scheitert, und die Auswahl zeigt sie nicht mehr an -
 * abwählen ginge nicht. Was das verbundene Konto nicht anbietet, fällt deshalb
 * aus der Auswahl; gespiegelte Termine bleiben wie beim Trennen liegen.
 * Scheitert der Abruf, bleibt die Auswahl, wie sie ist.
 * @param {Connection} conn
 */
async function dropUnreachableSelection(conn) {
  let client = null;
  let offered;
  try {
    offered = new Set((await listCalendarsWith(conn, (c) => { client = c; return c; })).map((cal) => cal.id));
  } catch (err) {
    log.warn('Calendar list after reconnecting is not available, selection kept:', err.message);
    return;
  }
  // Während der Abfrage erneut verbunden oder getrennt (#2035): die Liste gehört
  // zu einem abgelösten Konto und sagt über die aktuelle Auswahl nichts.
  // Prüfen und Löschen in einer Transaktion, ohne await dazwischen.
  const gone = withTx(conn, () => {
    if (!isCurrentRefreshToken(conn, refreshTokenOf(client))) return null;
    const del = conn.prepare('DELETE FROM google_calendar_selection WHERE calendar_id = ?');
    const ids = listSelection(conn).map((row) => row.calendar_id).filter((id) => !offered.has(id));
    for (const id of ids) del.run(id);
    forgetFailedEvents(conn, ids);
    return ids;
  });
  if (gone === null) {
    log.info('Connection replaced while checking the calendar selection, selection kept.');
    return;
  }
  if (gone.length) log.info(`${gone.length} calendar(s) not offered by the reconnected account removed from the selection.`);
}

/** Die drei Variablen, die der Google-Abgleich zusammen braucht (.env.example). */
const GOOGLE_ENV_KEYS = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'];

/**
 * Verbindungsstatus zurückgeben.
 *
 * `missingEnv` nennt die NAMEN der fehlenden Variablen, nie einen Wert: die
 * Einstellungen machten aus "Nicht konfiguriert" bis #2221 eine Sackgasse, ohne
 * zu sagen, was fehlt. `redirectUri` ist die eingetragene Rueckrufadresse - eine
 * oeffentliche URL, die Google ohnehin im Browser sieht, kein Geheimnis.
 * @param {Connection} conn
 * @returns {{ configured: boolean, connected: boolean, lastSync: string|null, missingEnv: string[], redirectUri: string|null }}
 */
export function getStatus(conn) {
  const missingEnv = GOOGLE_ENV_KEYS.filter((key) => !process.env[key]);
  const configured = missingEnv.length === 0;
  const connected  = !!(cfgGet(conn, 'google_access_token') && cfgGet(conn, 'google_refresh_token'));
  const lastSync   = cfgGet(conn, 'google_last_sync');
  return {
    configured,
    connected,
    lastSync,
    missingEnv,
    redirectUri: process.env.GOOGLE_REDIRECT_URI || null,
    // Tokens stehen noch, aber Google nimmt sie nicht mehr an (#2019).
    needsReauth: connected && needsReauth(conn),
    selectedCount: enabledCalendarIds(conn).length,
    readonly: isReadonly(conn),
    // Reist mit dem Status, damit die Rückfrage vor dem Löschen die Zahl sofort
    // nennen kann - und damit die Einstellungen den Rückstand auch dann noch
    // zeigen, wenn längst getrennt wurde (#820).
    mirroredEvents: countSourceEvents(conn, 'google'),
    // Ein still gescheiterter Lauf sah bisher aus wie ein Kalender, der einfach
    // aufhoert zu aktualisieren - der Fehler stand nur im Serverlog (#820).
    ...readSyncOutcome(conn, 'google'),
  };
}

/**
 * Entfernt die lokal gespiegelten Google-Termine (#820). Ohne Wirkung nach außen:
 * der Google-Kalender bleibt unberührt, geräumt wird nur die Kopie.
 * @param {Connection} conn
 * @returns {number} Anzahl gelöschter Termine
 */
export function clearMirroredEvents(conn) {
  return deleteSourceEvents(conn, 'google');
}

/**
 * Tokens und Sync-State löschen (Verbindung trennen).
 * @param {Connection} conn
 * @param {object} [opts]
 * @param {boolean} [opts.deleteEvents] Gespiegelte Termine mitnehmen (#820).
 * @returns {{ removed: number }}
 */
export function disconnect(conn, { deleteEvents = false } = {}) {
  // Vor dem Trennen: danach ist die Kalenderauswahl fort, und ein Aufräumen nach
  // Kalender wäre nicht mehr möglich. Beides in einer Transaktion, damit nicht die
  // Termine fallen und die Verbindung stehen bleibt (oder umgekehrt).
  return withTx(conn, () => {
    const removed = deleteEvents ? clearMirroredEvents(conn) : 0;
    ['google_access_token', 'google_refresh_token', 'google_token_expiry',
     'google_last_sync', 'google_readonly', 'google_needs_reauth',
     // Der Fehlerstand gehoert zur Verbindung: bliebe er stehen, meldete die
     // Karte nach dem Trennen einen Ausfall, den es nicht mehr gibt (#820).
     'google_last_error', 'google_last_error_at', FAILED_EVENTS_KEY].forEach((key) => cfgDel(conn, key));
    conn.prepare('DELETE FROM google_calendar_selection').run();
    // Offene Löschungen verfallen mit der Verbindung: ohne Token gibt es niemanden
    // mehr, bei dem gelöscht werden könnte (#593).
    conn.prepare(`DELETE FROM calendar_pending_deletions WHERE source = 'google'`).run();
    log.info('Disconnected.' + (removed ? ` ${removed} mirrored event(s) removed.` : ''));
    return { removed };
  });
}

// --------------------------------------------------------
// Helfer: Event-Farbpalette (colorId → Hex)
// --------------------------------------------------------

// Die Event-Palette ist praktisch statisch — modul-weit cachen, damit nicht jeder
// Sync (u. U. alle paar Minuten) einen colors.get-Roundtrip auslöst.
let _eventColorCache = null; // { map: Record<string,string>, ts: number }

const EVENT_COLOR_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Lädt Googles Event-Farbpalette und mappt colorId ("1".."11") auf den jeweiligen
 * Hintergrund-Hex. Google liefert Event-Farben ausschließlich als Paletten-ID; die
 * realen Hex-Werte stehen nur im colors-Endpoint. Ergebnis wird 24 h gecacht. Bei
 * Fehlern → letzter Cache, sonst leeres Objekt (Sync fällt auf Kalenderfarbe zurück).
 * @param {import('googleapis').calendar_v3.Calendar} calendar
 * @returns {Promise<Record<string,string>>}
 */
export async function fetchEventColorMap(calendar) {
  if (_eventColorCache && (Date.now() - _eventColorCache.ts) < EVENT_COLOR_TTL_MS) {
    return _eventColorCache.map;
  }
  try {
    const res   = await calendar.colors.get();
    const event = res.data?.event || {};
    const map   = {};
    for (const [id, def] of Object.entries(event)) {
      if (def?.background) map[id] = String(def.background).toUpperCase();
    }
    _eventColorCache = { map, ts: Date.now() };
    return map;
  } catch (err) {
    passOnRefusal(err);
    log.warn('Event color palette not available:', err.message);
    return _eventColorCache?.map || {};
  }
}
