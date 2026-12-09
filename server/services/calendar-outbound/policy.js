// --------------------------------------------------------
// Ausgehende Kalender-Operationen: geteilte Semantik (#593, S4).
//
// Was als gespiegeltes Feld gilt, wie ein Provider-Fehler eingeordnet wird und
// wie oft wiederholt wird. Ohne Datenbank und ohne Provider-Importe; Queue,
// Upload, die Provider-Services und der VTODO-Outbound lesen von hier.
// Überblick: server/services/calendar-outbound.js.
// --------------------------------------------------------

import { isAccountWideRefusal, isNetworkFailure } from '../../utils/caldav-client.js';

// Nach so vielen erfolglosen Versuchen wird eine Operation verworfen. Ohne Limit
// belastet ein dauerhaft unschreibbares Event (Kalender entzogen, Konto getauscht)
// jeden Sync-Lauf für immer mit einem Fehlversuch.
export const MAX_OUTBOUND_ATTEMPTS = 5;

// Provider, die ausgehende Änderungen entgegennehmen. ICS-Abos fehlen bewusst:
// ein abonnierter Feed ist per Definition einseitig.
export const OUTBOUND_SOURCES = ['google', 'caldav', 'apple'];

// Felder, die zum Provider gespiegelt werden. Alles andere (Zuweisung, Sichtbarkeit,
// Icon, Anhang) ist Yuvomi-intern und löst keinen Push aus.
// local_calendar_id is intentionally absent: moving local calendars never pushes outward.
// A sync target and a local calendar are mutually exclusive.
export const MIRRORED_FIELDS = [
  'title', 'description', 'location', 'color',
  'all_day', 'start_datetime', 'end_datetime', 'recurrence_rule',
];

export function mirroredFieldsChanged(before, after) {
  return MIRRORED_FIELDS.some((f) => before?.[f] !== after[f]);
}

/** Der HTTP-Status eines Provider-Fehlers, gleich aus welchem Client er kommt. */
export function outboundErrorStatus(err) {
  return err?.code ?? err?.response?.status ?? err?.status;
}

/**
 * Einordnung eines Provider-Fehlers.
 *   settled   - Ziel bereits erreicht bzw. gegenstandslos (Objekt existiert nicht mehr)
 *   permanent - wiederholt sich garantiert (z. B. Serieninstanz verschieben)
 *   retry     - alles andere, inkl. 403 (kann rateLimitExceeded sein) und 5xx
 *
 * 412 (Precondition Failed) ist CalDAV-typisch: der etag passt nicht mehr, weil das
 * Objekt serverseitig geändert wurde. Das ist ein echter Wiederholungsfall - der
 * nächste Lauf liest den frischen etag und versucht es erneut.
 */
export function classifyOutboundError(err) {
  const status = outboundErrorStatus(err);
  if (status === 404 || status === 410) return 'settled';
  if (status === 400) return 'permanent';
  return 'retry';
}

/**
 * Was nach einem fehlgeschlagenen Versuch zu tun ist - die Regel, nicht ihre
 * Ausführung. Kalender-Termine und VTODO-Einträge (#617) liegen in verschiedenen
 * Tabellen und merken ihre Absicht verschieden vor, aber sie geben nach denselben
 * Kriterien auf: erledigt, endgültig abgelehnt, oder Versuch verbraucht.
 *
 * @param {Error}  err       Provider-Fehler
 * @param {number} attempts  bisherige Fehlversuche (vor diesem)
 * @returns {'settled'|'give-up'|'retry'}
 */
export function outboundFailureAction(err, attempts) {
  const kind = classifyOutboundError(err);
  if (kind === 'settled') return 'settled';
  if (kind === 'permanent' || attempts + 1 >= MAX_OUTBOUND_ATTEMPTS) return 'give-up';
  return 'retry';
}

/**
 * Dieselbe Regel für die Wege über CalDAV (Termine, Apple, Aufgaben), mit
 * einem vierten Ausgang (#1863):
 *   wait - der Auftrag bleibt und verbraucht keinen Versuch
 *
 * Der Zähler gilt dem Eintrag. Eine Antwort, die über das Konto oder den
 * Server als Ganzes etwas sagt (401, 403, 429, 5xx, ein Netzfehler), sagt
 * nichts über ihn - und sie trifft jeden wartenden Auftrag bei jedem
 * Sofortversuch, also einmal je Bearbeitung. Mitgezählt verwarf ein
 * abgelaufenes Passwort oder eine Stunde Ratenlimit nach fünf Bearbeitungen
 * jedes wartende Löschen und Ändern, und der nächste Abruf holte die
 * gelöschten Einträge zurück. Kontoweit ist nur, was eine Positivliste
 * nennt (`isAccountWideRefusal`, caldav-client.js); alles andere hängt am
 * Eintrag und zählt (400, 409, 412, 422, 423, ein Fehler ohne Status aus dem
 * eigenen Code), damit ein dauerhaft abgelehnter Eintrag nicht für immer
 * wartet.
 *
 * Weil eine kontoweite Absage keinen Versuch mehr kostet, hält sie den
 * Durchgang an (`createRefusalStop`): sonst liefe jeder wartende Eintrag bei
 * jedem Durchgang in dieselbe Absage.
 *
 * Ein Auftrag, den der Server dauerhaft so ablehnt (nur lesbar geteilter
 * Kalender), wartet damit, bis die Absage endet, sein Kalender verschwindet
 * oder sein Konto gelöscht wird: eine Anfrage je Lauf statt eines
 * zurückgeholten Eintrags.
 *
 * Google zieht mit `googleFailureAction` eine eigene Linie: dort gilt ein 403
 * je nach Grund dem Konto (Ratenlimit) oder dem einzelnen Termin (fremder
 * Organisator), und diese hier nähme beide als kontoweit.
 *
 * @returns {'settled'|'give-up'|'retry'|'wait'}
 */
export function davFailureAction(err, attempts) {
  return waitingFailureAction(err, attempts, isAccountWideRefusal);
}

/** Die Regel mit dem Ausgang `wait`, für die Positivliste eines Providers. */
function waitingFailureAction(err, attempts, isAccountWide) {
  const action = outboundFailureAction(err, attempts);
  if (action === 'settled') return action;
  if (isAccountWide(err)) return 'wait';
  return action;
}

/**
 * Gründe eines 403 von Google, die dem Konto oder dem Projekt gelten und nicht
 * dem Termin: Raten- und Kontingentgrenzen (#2136). Ein anderer Grund
 * (`forbiddenForNonOrganizer`, ein nur lesbarer Kalender) oder gar keiner hängt
 * am Eintrag.
 */
const GOOGLE_LIMIT_REASONS = new Set([
  'rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded',
]);

/**
 * Die `reason`-Werte eines Google-Fehlers. Gemessen an googleapis 185 / gaxios
 * 7.3.1: der Fehler trägt `error.errors[]` der Antwort als `cause.errors` und
 * unverändert unter `response.data.error.errors`; ein eigenes `errors` hat er
 * nicht mehr (ältere Fassungen setzten es, daher wird es mitgelesen).
 */
export function googleErrorReasons(err) {
  const lists = [err?.errors, err?.cause?.errors, err?.response?.data?.error?.errors];
  const reasons = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) if (typeof entry?.reason === 'string') reasons.push(entry.reason);
  }
  return reasons;
}

/**
 * Sagt Googles Absage etwas über das Konto oder Google als Ganzes statt über
 * den einen Termin (#2136)? Positivliste wie `isAccountWideRefusal`: 429, 5xx,
 * ein ERKANNTER Netzfehler ohne Status und ein 403 mit einem Grund aus
 * `GOOGLE_LIMIT_REASONS`. Ein 401 fehlt bewusst: eine abgelehnte Anmeldung
 * kommt als `invalid_grant` und wird vor den Handlern durchgereicht
 * (`passOnRefusal`, google-calendar/client.js).
 */
export function isGoogleAccountWideRefusal(err) {
  const status = outboundErrorStatus(err);
  if (typeof status !== 'number') return isNetworkFailure(err);
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  if (status === 403) return googleErrorReasons(err).some((r) => GOOGLE_LIMIT_REASONS.has(r));
  return false;
}

/**
 * Dieselbe Regel wie `davFailureAction` für Google (#2136): eine kontoweite
 * Absage (`isGoogleAccountWideRefusal`) lässt den Auftrag warten, ohne einen
 * der fünf Versuche zu verbrauchen, und hält den Durchgang an
 * (`createRefusalStop`, ohne Collection: Googles Grenzen gelten dem Konto).
 * Alles andere zählt wie bisher, auch ein 403 ohne Grund, damit ein Termin,
 * den das Konto nicht ändern darf, nicht für immer wartet.
 *
 * @returns {'settled'|'give-up'|'retry'|'wait'}
 */
export function googleFailureAction(err, attempts) {
  return waitingFailureAction(err, attempts, isGoogleAccountWideRefusal);
}

/**
 * Stoppsignal eines Durchgangs über CalDAV (#1863) und Google (#2136, dort
 * immer ohne Collection, also für das ganze Konto). Nach der ersten
 * kontoweiten Absage geht in diesem Durchgang keine Anfrage mehr an das
 * Konto - weder Löschen noch Ändern, und über CalDAV auch kein Aufräumen
 * alter Upload-Reste, kein Upload und keine Mitnahme (#2135); die Aufträge
 * bleiben, ohne Versuch, für den nächsten. Ein 403 sperrt nur seine Collection: er kann einem einzelnen,
 * nur lesbar geteilten Kalender gelten, und dessen Aufträge stünden sonst bei
 * jedem Durchgang vor denen aller anderen Kalender.
 *
 * Ein Durchgang ist EIN Konto mit EINEM Client: jede schreibende Phase teilt
 * sich das Signal - es entsteht vor der ersten Anfrage und geht an alle
 * (`createUploadGate(stop)` für die Uploads) -, der nächste Durchgang beginnt
 * mit einem neuen.
 *
 *   const stop = createRefusalStop();
 *   if (stop.blocks(collectionUrl)) continue;   // vor jeder Anfrage
 *   stop.trip(err, collectionUrl);               // nach einer kontoweiten Absage
 */
export function createRefusalStop() {
  let account = null;
  const collections = new Map(); // Collection-URL → Absage
  const key = (url) => String(url || '').replace(/\/?$/, '/');
  return {
    /** Ohne Collection: nur die Frage, ob das ganze Konto gesperrt ist. */
    blocks(collectionUrl) {
      return account !== null || (!!collectionUrl && collections.has(key(collectionUrl)));
    },
    trip(err, collectionUrl) {
      if (outboundErrorStatus(err) === 403 && collectionUrl) collections.set(key(collectionUrl), err);
      else account = err;
    },
    /** Die Absage, die diese Collection sperrt, für das Log; sonst null. */
    reason(collectionUrl) {
      return account ?? (collectionUrl ? collections.get(key(collectionUrl)) ?? null : null);
    },
  };
}

/** Zwei Schreibweisen derselben Kalender-URL: mit und ohne Schlussstrich. */
export function sameCalendarUrl(a, b) {
  const trim = (url) => String(url || '').replace(/\/+$/, '');
  return trim(a) === trim(b);
}
