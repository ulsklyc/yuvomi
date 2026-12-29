/**
 * Module: CalDAV - how the last run of a direction ended for an account (#3530)
 * Purpose: the event sync (caldav-sync/run.js) and the reminder sync
 *          (caldav-reminders-sync.js) run against the same account, each with its
 *          own columns: a clean run of one leaves the failure of the other.
 * Dependencies: server/utils/http.js (remoteFailure), server/utils/caldav-account-check.js
 */
import { createLogger } from '../logger.js';
import { sameConnection } from '../utils/caldav-account-check.js';
import { remoteFailure } from '../utils/http.js';

const log = createLogger('CalDAV');

/** @typedef {{ reason: string, params?: { status: number } }} SyncFailure  the case, never the text of the server: it carries its address (#1909) */
/** @typedef {'sync'|'reminders'} Direction */
/** @typedef {{ id: number, name: string } & SyncFailure} FailedAccount */

/** @type {SyncFailure} */
const PART_UNREADABLE = { reason: 'caldav_sync_calendar_unreadable' };

/** @type {SyncFailure} */
const RUN_FAILED = { reason: 'caldav_sync_failed' };

/** The server names no collection although some are selected: an incomplete answer. @type {SyncFailure} */
export const NOTHING_LISTED = { reason: 'caldav_sync_nothing_listed' };

/**
 * Reading worked, but the server refused to accept local changes (#4080): a
 * dedicated reason, so the text names what actually happened - not "sign-in
 * refused" (that is `remote_auth_failed`, from a failed fetch) and not
 * "nothing was read" (that is `caldav_sync_calendar_unreadable`/`_nothing_listed`).
 * @type {SyncFailure}
 */
const OUTBOUND_FAILED = { reason: 'caldav_sync_outbound_failed' };

/**
 * The case of a failed run. An error of the database is none of the remote ones
 * and gets the general case.
 * @param {unknown} err
 * @returns {SyncFailure}
 */
export function syncFailureOf(err) {
  const failure = remoteFailure(err);
  if (!failure) return RUN_FAILED;
  return failure.params ? { reason: failure.reason, params: failure.params } : { reason: failure.reason };
}

/**
 * The case of a run whose fetches of single calendars or lists failed: with the
 * rest read it is a part, with nothing read it is the error itself.
 * @param {unknown[]} errors
 * @param {number} read  how many answered
 * @returns {SyncFailure | null}
 */
export function fetchFailureOf(errors, read) {
  if (errors.length === 0) return null;
  return read > 0 ? PART_UNREADABLE : syncFailureOf(errors.at(-1));
}

/**
 * The case of a run whose outbound phase (deletions, updates, uploads) met an
 * account-wide refusal (#4080): a network error, a timeout, 401, 429 or 5xx -
 * `isAccountWideRefusal`, server/utils/caldav-client.js, the same positive list
 * `davFailureAction` already uses to decide whether a refusal waits instead of
 * spending one of an entry's five attempts. A refusal that hangs on ONE entry
 * (400/403/409/412/413/415/422) never reaches here: the outbound queue already
 * logs it and, for a permanent-looking rejection (400) or after five attempts,
 * gives up on that one entry without touching the rest of the account - the
 * judgment call #4080 asks for. Counting that kind here would let a single
 * event the server will never accept keep the whole account in an error state
 * forever.
 *
 * `stop` is the `createRefusalStop()` shared by every writing phase of the
 * account's run (deletions, updates, leftover cleanup, uploads): read it only
 * after all of them ran, so a refusal from any phase counts.
 * @param {{ reason: (collectionUrl?: string) => unknown }} stop
 * @returns {SyncFailure | null}
 */
export function outboundFailureOf(stop) {
  return stop.reason() != null ? OUTBOUND_FAILED : null;
}

// Written out per direction, so that no column name comes from a variable.
const RECORD = {
  sync: 'UPDATE caldav_accounts SET last_sync_error_reason = ?, last_sync_error_params = ?, last_sync_error_at = ? WHERE id = ?',
  reminders: 'UPDATE caldav_accounts SET last_reminders_error_reason = ?, last_reminders_error_params = ?, last_reminders_error_at = ? WHERE id = ?',
};

/**
 * Keeps how the run of one direction ended; `null` clears an earlier failure.
 * @param {any} conn
 * @param {number} accountId
 * @param {Direction} direction
 * @param {SyncFailure | null} failure
 */
export function recordOutcome(conn, accountId, direction, failure) {
  try {
    conn.prepare(RECORD[direction]).run(
      failure?.reason ?? null, failure?.params ? JSON.stringify(failure.params) : null,
      failure ? new Date().toISOString() : null, accountId,
    );
  } catch (err) {
    log.error(`Failed to record the ${direction} outcome of account ${accountId}:`, /** @type {any} */ (err)?.message);
  }
}

/**
 * Keeps the outcome of one account of a run and notes a failure for the answer.
 * When the account got another server or sign-in while the run waited, how the old
 * one ended says nothing about it: nothing is kept, but the answer names the
 * account with the general case, as it was not synced as it stands now (#4083).
 * A deleted account is left out of both.
 * @param {any} conn
 * @param {{ id: number, name: string, caldav_url: string, username: string, password: string }} account  as the run read it
 * @param {Direction} direction
 * @param {SyncFailure | null} failure
 * @param {FailedAccount[]} failed
 */
export function settleOutcome(conn, account, direction, failure, failed) {
  const current = conn.prepare('SELECT caldav_url, username, password FROM caldav_accounts WHERE id = ?').get(account.id);
  if (!current) return;
  if (!sameConnection(current, account)) {
    failed.push({ id: account.id, name: account.name, ...RUN_FAILED });
    return;
  }
  recordOutcome(conn, account.id, direction, failure);
  if (failure) failed.push({ id: account.id, name: account.name, ...failure });
}

/**
 * The three fields as the routes answer them.
 * @param {any} row  a row of caldav_accounts
 * @param {Direction} direction
 */
export function outcomeFields(row, direction) {
  const [reason, params, at] = direction === 'sync'
    ? [row.last_sync_error_reason, row.last_sync_error_params, row.last_sync_error_at]
    : [row.last_reminders_error_reason, row.last_reminders_error_params, row.last_reminders_error_at];
  return { lastErrorReason: reason ?? null, lastErrorParams: params ? JSON.parse(params) : null, lastErrorAt: at ?? null };
}
