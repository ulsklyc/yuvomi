/**
 * Module: Waste collection - automatic ICS URL sources (#1063 Phase 7)
 * Purpose: fetch a subscribed ICS URL (SSRF-guarded, conditional GET, size-
 *          capped, timed out), decide whether the result can auto-commit
 *          through the existing file-import path unchanged, and record the
 *          scheduling/backoff state a source needs between attempts.
 *          Never parses ICS independently - waste-import.js's
 *          buildImportPreview (via waste-store.js#previewImport) remains the
 *          one place preview/commit logic lives, for both source kinds.
 * Dependencies: server/utils/ssrf.js (central SSRF guard), server/utils/http.js
 *               (safe HTTP client), and ics-subscription.js#checkSSRF itself
 *               (parameterized by opt-in rather than copied) - this file
 *               does not reimplement or duplicate that protection.
 */

import { createLogger } from '../logger.js';
import { readPrivateNetworkOptIn, createGuardedLookup, BlockedAddressError } from '../utils/ssrf.js';
import { safeRequest } from '../utils/http.js';
import { checkSSRF as checkSSRFWithOptIn } from './ics-subscription.js';
import { url as validateUrl, num } from '../api/formats.ts';
import { MAX_ICS_BYTES, MAX_ICS_MB } from './waste-import.js';
import * as store from './waste-store.js';
import { handleMappingTransition } from './waste-mapping-notice.js';
import { MIN_REFRESH_INTERVAL_MINUTES, MAX_REFRESH_INTERVAL_MINUTES } from './waste-fields.js';
import { WasteValidationError, WasteNotFoundError, WasteConflictError } from './waste-store.js';

const log = createLogger('Waste');

const FETCH_TIMEOUT_MS = 15_000;
const ENV_ALLOW_PRIVATE_NETWORK = 'WASTE_SOURCE_ALLOW_PRIVATE_NETWORK';

// A subscribed municipal waste calendar changes rarely (annual re-publish at
// most); bound the cadence between "at most every hour" and "at least once a
// month" so a mistyped value can't hammer a remote server nor go silently
// stale for a year (invariant #6, "needs refresh" still watches for a future
// pickup independent of this).
// The bounds live in waste-fields.js (#2810), read by the OpenAPI document too.
export { MIN_REFRESH_INTERVAL_MINUTES, MAX_REFRESH_INTERVAL_MINUTES };
export const DEFAULT_REFRESH_INTERVAL_MINUTES = 1440;

const MAX_BACKOFF_MINUTES = 24 * 60;

function isPrivateNetworkAllowed() {
  return readPrivateNetworkOptIn(ENV_ALLOW_PRIVATE_NETWORK);
}

/** Validates a candidate subscription URL: http(s) only (opt-in-gated), bounded length. Throws WasteValidationError. */
export function validateSourceUrl(raw) {
  const v = validateUrl(raw, 'url');
  if (v.error) throw new WasteValidationError([v.error], 'waste_source_url_invalid');
  if (!v.value) throw new WasteValidationError(['url is required.'], 'waste_source_url_invalid');
  const allowPrivate = isPrivateNetworkAllowed();
  if (!allowPrivate && new URL(v.value).protocol !== 'https:') {
    throw new WasteValidationError(['url must be an https:// URL.'], 'waste_source_url_not_https');
  }
  return v.value;
}

export function validateRefreshIntervalMinutes(raw) {
  const v = num(raw, 'refresh_interval_minutes', { required: false });
  // One reason for "not a number" and "outside the bounds": the dialog's field
  // lets both through, and the sentence for both names the bounds.
  const bounds = { min: MIN_REFRESH_INTERVAL_MINUTES, max: MAX_REFRESH_INTERVAL_MINUTES };
  if (v.error) throw new WasteValidationError([v.error], 'waste_source_interval_invalid', bounds);
  const minutes = v.value ?? DEFAULT_REFRESH_INTERVAL_MINUTES;
  if (!Number.isInteger(minutes) || minutes < MIN_REFRESH_INTERVAL_MINUTES || minutes > MAX_REFRESH_INTERVAL_MINUTES) {
    throw new WasteValidationError([
      `refresh_interval_minutes must be an integer between ${MIN_REFRESH_INTERVAL_MINUTES} and ${MAX_REFRESH_INTERVAL_MINUTES}.`,
    ], 'waste_source_interval_invalid', bounds);
  }
  return minutes;
}

/**
 * A fetch that failed for a cause this module can name: the other side answered
 * with a status that is not a success, or sent more than the upload limit. The
 * message is what `last_error` stores and logs show, unchanged; `reason` and
 * `params` are what a response carries so the client says it in its own
 * sentence (#1909).
 */
export class WasteFetchError extends Error {
  constructor(message, reason, params = null) {
    super(message);
    this.name = 'WasteFetchError';
    this.reason = reason;
    this.params = params;
  }
}

/**
 * Names the class of a failed fetch - ONE reason per class, never the message:
 *   - the stored URL no longer passes validation      -> its own reason
 *   - a status that is not a success, a response too large, an answer
 *     without a calendar entry (emptyFeedAsFetchFailure)  -> WasteFetchError
 *   - a private or blocked address (pre-check or connect) -> waste_source_fetch_blocked
 *   - everything else (DNS, refused, reset, TLS, the 15 s timeout, a redirect
 *     this client does not follow)                    -> waste_source_fetch_unreachable
 *
 * The last class is the remainder on purpose: Node's network errors are an
 * open set, and a cause this function cannot tell apart is still "the address
 * did not deliver" for the person reading the sentence.
 *
 * @param {unknown} err what fetchIcsText threw
 * @returns {{reason: string, params?: object}}
 */
export function classifyFetchFailure(err) {
  if (err instanceof WasteFetchError) return { reason: err.reason, ...(err.params && { params: err.params }) };
  if (err instanceof WasteValidationError && err.reason) {
    return { reason: err.reason, ...(err.params && { params: err.params }) };
  }
  if (err instanceof BlockedAddressError) return { reason: 'waste_source_fetch_blocked' };
  return { reason: 'waste_source_fetch_unreachable' };
}

/** The reason the importer gives text without a single calendar entry (waste-import.js, `no_events`). */
const IMPORT_NO_EVENTS = 'waste_import_no_events';

/**
 * A fetched answer without a single calendar entry, as the failed FETCH it is
 * for a URL source (#1938) - or null for every other error.
 *
 * The importer refuses such text for every caller (`waste_import_no_events`,
 * "the file contains ..."). For a source with an address there is no file and
 * nothing the household handed over: the other side answered 200 with
 * something that is not its calendar (a maintenance or login page, an empty
 * VCALENDAR). That is a failure of the remote like a 503, so it gets a reason
 * in the family of the failed fetch and travels the way one does - outcome
 * `error` from a refresh, 502 from the reviewed preview/commit.
 *
 * `no_events`, not `not_a_calendar`: the rule counts entries and never looks
 * for the VCALENDAR envelope, and an empty VCALENDAR is a calendar by the
 * letter. The name says what was measured, like its file twin.
 *
 * @param {unknown} err what previewImport/commitImport threw
 * @returns {WasteFetchError|null}
 */
export function emptyFeedAsFetchFailure(err) {
  if (!(err instanceof WasteValidationError) || err.reason !== IMPORT_NO_EVENTS) return null;
  return new WasteFetchError('No calendar entries in the response', 'waste_source_fetch_no_events');
}

/**
 * SSRF pre-check against DNS-resolved addresses - the actual check lives once
 * in ics-subscription.js#checkSSRF; this only supplies WASTE's own opt-in
 * instead of keeping a second copy of the whole function. Literal IPs are
 * checked directly since resolve4/6 do not resolve them. The real request
 * additionally validates at connect time via createGuardedLookup below,
 * which also defeats DNS-rebinding between this check and the request.
 */
function checkSSRF(urlStr) {
  return checkSSRFWithOptIn(urlStr, isPrivateNetworkAllowed);
}

/**
 * Fetches raw ICS text (never parses it - that stays buildImportPreview's
 * job, so both source kinds share one parser entry point). Conditional GET
 * via etag/lastModified; `{ notModified: true }` short-circuits a 304.
 */
function tooLarge() {
  return new WasteFetchError(`ICS file exceeds the ${MAX_ICS_MB} MB limit.`, 'waste_source_fetch_too_large', { limit_mb: MAX_ICS_MB });
}

export async function fetchIcsText(rawUrl, { etag = null, lastModified = null } = {}) {
  const url = validateSourceUrl(rawUrl);
  await checkSSRF(url);

  const headers = {};
  if (etag) headers['If-None-Match'] = etag;
  if (lastModified) headers['If-Modified-Since'] = lastModified;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const reqOpts = { headers, signal: controller.signal };
  if (!isPrivateNetworkAllowed()) reqOpts.lookup = createGuardedLookup();

  let res;
  try {
    res = await safeRequest(url, reqOpts);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 304) return { notModified: true };
  if (!res.ok) throw new WasteFetchError(`HTTP ${res.status}`, 'waste_source_fetch_http_status', { status: res.status });

  const cl = parseInt(res.headers.get('content-length') || '0', 10);
  if (cl > MAX_ICS_BYTES) throw tooLarge();

  // Buffer chunks and decode ONCE at the end, not per chunk: a multi-byte
  // UTF-8 character split across a chunk boundary would otherwise decode as
  // two U+FFFD replacement characters mid-string, silently corrupting a
  // label like "Grünschnitt" and breaking its remembered-mapping match.
  const chunks = [];
  let received = 0;
  for await (const chunk of res.body) {
    received += chunk.length;
    if (received > MAX_ICS_BYTES) throw tooLarge();
    chunks.push(chunk);
  }

  return {
    notModified: false,
    text: Buffer.concat(chunks).toString('utf8'),
    etag: res.headers.get('etag') || null,
    lastModified: res.headers.get('last-modified') || null,
  };
}

/** Every label needs a REMEMBERED decision (never a bare suggestion) to auto-commit; an unresolved blocking diagnostic also blocks auto-commit - neither may be decided by a machine. */
function buildAutoMappingDecisions(preview) {
  const decisions = [];
  for (const label of preview.labels) {
    if (label.remembered_ignored) decisions.push({ normalized_label: label.normalized_label, ignored: true });
    else if (label.remembered_type_ids.length) decisions.push({ normalized_label: label.normalized_label, type_ids: label.remembered_type_ids });
    else return null; // an unmapped label - cannot auto-decide
  }
  const unresolvedBlocking = preview.diagnostics.some((diag) => diag.severity === 'blocking');
  if (unresolvedBlocking) return null; // auto-refresh never auto-skips a blocking diagnostic
  return decisions;
}

function backoffMinutes(consecutiveFailures) {
  return Math.min(MAX_BACKOFF_MINUTES, 15 * 2 ** Math.min(consecutiveFailures, 10));
}

/**
 * Die Quellen, die GERADE aktualisiert werden - je Quelle, nicht je Scan.
 *
 * WARUM UEBERHAUPT: `refreshUrlSource` hat zwei Aufrufer, den Scheduler und
 * den Handknopf (routes/waste/sources.js#POST /:id/refresh), und der Riegel im
 * Scheduler (`scanRunning`) kennt nur SICH SELBST. Ein Handrefresh waehrend
 * eines laufenden Scans lief also parallel auf derselben Quelle: beide holen,
 * beide werten aus, beide schreiben `recordUrlSourceAttempt`. Wessen Schreiben
 * zuletzt landet, entscheidet - und wenn das der needs_mapping-Zweig ist,
 * steht die Quelle danach auf `needs_mapping = 1, next_attempt_at = NULL` und
 * faellt damit dauerhaft aus `listDueUrlSources` heraus, obwohl der andere
 * Lauf gerade erfolgreich uebernommen hat. Eine Quelle, die sich nie wieder
 * von selbst meldet, ist genau die Art stiller Fehler, die diese App durchgaengig
 * vermeidet: jede Grenze/jeder Fehlerfall bekommt eine ehrliche Meldung statt
 * eines plausibel aussehenden, aber falschen stillen Zustands.
 *
 * WARUM IN-PROCESS UND NICHT IN DER DATENBANK: Diese App laeuft als EIN
 * Node-Prozess (`npm start` startet genau einen, kein cluster/pm2-fork), und
 * beide Aufrufer sitzen darin. Ein Claim-Feld in `waste_sources` waere eine
 * Migration fuer einen Prozess-Nachbarn, den es nicht gibt - und braechte das
 * eigene Problem verwaister Claims nach einem Absturz mit. Wer den Server
 * einmal mehrfach startet, holt das hier nach; bis dahin ist das Set die
 * ehrliche Entsprechung der tatsaechlichen Topologie.
 */
const inFlight = new Set();

/**
 * Haelt eine fehlgeschlagene Auswertung im selben Zustand fest wie einen
 * fehlgeschlagenen ABRUF - und gibt den Fehler danach weiter.
 *
 * Vorher lagen `previewImport`/`commitImport` blank im Ablauf: eine Datei, die
 * sich zwar laden, aber nicht auswerten liess (kaputtes ICS, ueberschrittene
 * Label-/Instanz-Grenze, eine Zuordnung auf einen inzwischen geloeschten Typ),
 * flog aus `refreshUrlSource` heraus, der Scheduler protokollierte sie und
 * versuchte es in fuenf Minuten unveraendert erneut - ohne Backoff, ohne
 * `last_error`, ohne `consecutive_failures`. Die Oberflaeche zeigte eine
 * gesunde Quelle, die in Wahrheit alle fuenf Minuten gegen dieselbe Wand lief.
 *
 * WEITERGEWORFEN statt in `outcome: 'error'` verwandelt: der Handknopf soll
 * die echte Meldung sehen (400/409 ueber wasteErrorResponse), nicht ein
 * freundliches "hat nicht geklappt". Der Scheduler faengt sie ohnehin je
 * Quelle ab. Der Zustand ist zu diesem Zeitpunkt schon geschrieben, der
 * Backoff greift also unabhaengig davon, wer den Fehler am Ende liest.
 */
function recordFailureAndRethrow(d, source, err) {
  const failures = (source.consecutive_failures ?? 0) + 1;
  try {
    store.recordUrlSourceAttempt(d, source.id, {
      errorMessage: err?.message || 'Import failed.',
      // Der Fall, den die Antwort auf den Handabruf auch nennt (wasteErrorResponse):
      // nur ein getypter Fehler traegt einen; alles andere bekommt den
      // allgemeinen Satz (#1909).
      errorReason: typeof err?.reason === 'string' ? err.reason : null,
      errorParams: typeof err?.reason === 'string' ? (err.params ?? null) : null,
      consecutiveFailures: failures,
      nextAttemptAt: minutesFromNow(backoffMinutes(failures)),
    });
  } catch (recordErr) {
    // Der urspruengliche Fehler ist der interessante; ein Fehlschlag beim
    // Protokollieren darf ihn nicht verdecken.
    log.error(`Waste source ${source.id}: could not record failure state -`, recordErr?.message || recordErr);
  }
  log.warn(`Waste source ${source.id} (${source.name}): import failed - ${err?.message || err}`);
  throw err;
}

/**
 * Records a failed fetch on the source and answers with outcome `error`: the
 * last good snapshot stays (pickups, mappings, version), and so do `etag`,
 * `last_modified` and `last_success_at` - only `last_error`, the failure count
 * and the backoff are written.
 *
 * The validators matter for an answer that ARRIVED but is no calendar (#1938):
 * storing the ETag of that answer would make the next attempt a 304, and the
 * 304 branch reads as "unchanged" and clears the error - the outage would hide
 * itself after one attempt.
 */
function recordFetchFailure(d, source, err) {
  const failures = (source.consecutive_failures ?? 0) + 1;
  const failure = classifyFetchFailure(err);
  // The class of the failure travels with THIS answer (#1909), so the page
  // can say why in its own sentence, and it is stored next to the message
  // (`last_error_reason`, `last_error_params`): the source dialog says the
  // same sentence later, never the message itself.
  const updated = store.recordUrlSourceAttempt(d, source.id, {
    // `last_error` goes to the browser with the source. An unreachable
    // address is Node's text with host and port: a fixed sentence there, the
    // text in the log below (Phase 0 section H). The classes the source wrote
    // itself (a status, too large, a blocked address) keep their words.
    errorMessage: failure.reason === 'waste_source_fetch_unreachable' ? 'Fetch failed.' : (err.message || 'Fetch failed.'),
    errorReason: failure.reason,
    errorParams: failure.params ?? null,
    consecutiveFailures: failures,
    nextAttemptAt: minutesFromNow(backoffMinutes(failures)),
  });
  log.warn(`Waste source ${source.id} (${source.name}): fetch failed - ${err.message}`);
  return { source: updated, outcome: 'error', ...failure };
}

export function minutesFromNow(minutes) {
  return new Date(Date.now() + minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
}

/**
 * Performs one fetch attempt against a URL source and applies its outcome:
 *   - unchanged (304)      -> reset failures, reschedule at the normal cadence
 *   - fetch/network failure -> record last_error, back off (failure preserves
 *                              the last good snapshot - nothing else is touched)
 *   - no calendar entry in
 *     the answer (#1938)    -> the same failed attempt: nothing is committed,
 *                              and the validators of that answer are not kept
 *   - fully mapped          -> commit via the same commitImport() every file
 *                              re-import uses, reschedule at the normal cadence
 *   - new/unmapped label(s)
 *     or an unresolved
 *     blocking diagnostic   -> needs_mapping=1, scheduler skips this source
 *                              until a reviewed manual refresh resolves it
 *
 * @param {object} [opts]
 * @param {boolean} [opts.scheduled] - true only for the scheduler's own unattended tick (#4039):
 *   gates the admin notice sent when the source newly enters needs_mapping. A manual refresh
 *   (the person's own "Check now", or the synchronous first fetch on creation) leaves this false -
 *   the person already sees the outcome right there, so no push is needed.
 * @returns {{source: object, outcome: 'unchanged'|'error'|'committed'|'needs_mapping', diff?: object, preview?: object, reason?: string, params?: object}}
 *   `reason`/`params` only with outcome 'error': the class of the failed fetch (classifyFetchFailure)
 */
export async function refreshUrlSource(d, sourceId, { scheduled = false } = {}) {
  if (inFlight.has(sourceId)) {
    throw new WasteConflictError('This source is already being refreshed; try again in a moment.', 'refresh_in_progress');
  }
  inFlight.add(sourceId);
  try {
    return await refreshUrlSourceUnclaimed(d, sourceId, scheduled);
  } finally {
    inFlight.delete(sourceId);
  }
}

/** @param {boolean} scheduled */
async function refreshUrlSourceUnclaimed(d, sourceId, scheduled) {
  const source = store.getSource(d, sourceId);
  if (!source) throw new WasteNotFoundError('Waste import source not found.', 'waste_source_not_found');
  if (source.kind !== 'url') throw new WasteValidationError(['This source is not a URL subscription.'], 'waste_source_not_url');
  const wasNeedsMapping = source.needs_mapping === 1;

  let fetched;
  try {
    fetched = await fetchIcsText(source.url, { etag: source.etag, lastModified: source.last_modified });
  } catch (err) {
    return recordFetchFailure(d, source, err);
  }

  if (fetched.notModified) {
    const updated = store.recordUrlSourceAttempt(d, sourceId, {
      errorMessage: null,
      consecutiveFailures: 0,
      nextAttemptAt: minutesFromNow(source.refresh_interval_minutes),
    });
    return { source: updated, outcome: 'unchanged' };
  }

  let preview;
  let mappingDecisions;
  try {
    preview = store.previewImport(d, { sourceId, icsText: fetched.text });
    mappingDecisions = buildAutoMappingDecisions(preview);
  } catch (err) {
    // An answer without a calendar entry is a failed attempt of the SOURCE
    // (#1938), for the scheduler and the manual refresh alike: both come
    // through here. Returned, not rethrown - see emptyFeedAsFetchFailure.
    const emptyFeed = emptyFeedAsFetchFailure(err);
    if (emptyFeed) return recordFetchFailure(d, source, emptyFeed);
    return recordFailureAndRethrow(d, source, err);
  }

  if (mappingDecisions === null) {
    // Content changed but cannot auto-commit - do NOT persist the new
    // etag/last_modified: the next attempt (auto or manual) must re-fetch
    // the same full content again, not silently treat it as already seen.
    const updated = store.recordUrlSourceAttempt(d, sourceId, {
      needsMapping: true,
      errorMessage: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
    });
    handleMappingTransition(d, { scheduled, wasNeedsMapping, isNeedsMapping: true, source: updated });
    return { source: updated, outcome: 'needs_mapping', preview };
  }

  let result;
  try {
    result = store.commitImport(d, {
      sourceId,
      name: source.name,
      icsText: fetched.text,
      mappingDecisions,
      skipEventKeys: [],
      expectedVersion: source.version,
      previewDigest: preview.digest,
      userId: source.created_by ?? null,
    });
  } catch (err) {
    return recordFailureAndRethrow(d, source, err);
  }
  const updated = store.recordUrlSourceAttempt(d, sourceId, {
    etag: fetched.etag,
    lastModified: fetched.lastModified,
    needsMapping: false,
    errorMessage: null,
    consecutiveFailures: 0,
    nextAttemptAt: minutesFromNow(source.refresh_interval_minutes),
  });
  handleMappingTransition(d, { scheduled, wasNeedsMapping, isNeedsMapping: false, source: updated });
  return { source: updated, outcome: 'committed', diff: result.diff };
}

export const __test = { buildAutoMappingDecisions, backoffMinutes, checkSSRF };

/**
 * Creates the source row, then performs its first fetch synchronously (same
 * UX as a fresh file import - the caller sees the result immediately, not
 * after the next scheduler tick).
 *
 * A NETWORK-fetch failure does not fail creation: refreshUrlSource returns
 * `{outcome: 'error'}` normally in that case, the row is created either way,
 * and the scheduler retries per its own backoff. A first answer without a
 * calendar entry is that same case (#1938). A PARSE or COMMIT failure is
 * different - refreshUrlSource's recordFailureAndRethrow re-throws those, so
 * this whole call rejects and the caller's create request fails outright. The
 * placeholder row would otherwise survive that rejection as an orphan: it
 * exists in the household's source list, but the request that made it
 * reported failure and the caller has no reference to retry or delete it. It
 * is removed here on that path only - a graceful `outcome: 'error'` still
 * keeps the row, exactly as documented above.
 */
export async function createUrlSource(d, { name, url: rawUrl, refreshIntervalMinutes, userId }) {
  const validatedUrl = validateSourceUrl(rawUrl);
  const validatedInterval = validateRefreshIntervalMinutes(refreshIntervalMinutes);
  const source = store.createUrlSourcePlaceholder(d, {
    name, url: validatedUrl, refreshIntervalMinutes: validatedInterval, userId,
  });
  try {
    return await refreshUrlSource(d, source.id);
  } catch (err) {
    try {
      store.deleteSource(d, source.id);
    } catch (cleanupErr) {
      log.error(`Waste source ${source.id}: could not remove orphaned placeholder after a failed first fetch -`, cleanupErr?.message || cleanupErr);
    }
    throw err;
  }
}
