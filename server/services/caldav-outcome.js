/**
 * Module: CalDAV - how the last run of a direction ended for an account (#3530)
 * Purpose: the event sync (caldav-sync/run.js) and the reminder sync
 *          (caldav-reminders-sync.js) run against the same account, each with its
 *          own columns: a clean run of one leaves the failure of the other.
 * Dependencies: server/utils/http.js (remoteFailure)
 */
import { createLogger } from '../logger.js';
import { remoteFailure } from '../utils/http.js';

const log = createLogger('CalDAV');

/** @typedef {{ reason: string, params?: { status: number } }} SyncFailure  the case, never the text of the server: it carries its address (#1909) */
/** @typedef {'sync'|'reminders'} Direction */
/** @typedef {{ id: number, name: string } & SyncFailure} FailedAccount */

/** One calendar or list could not be fetched; the rest of the account went through. @type {SyncFailure} */
export const PART_UNREADABLE = { reason: 'caldav_sync_calendar_unreadable' };

/** The server names no collection although some are selected: an incomplete answer. @type {SyncFailure} */
export const NOTHING_LISTED = { reason: 'caldav_no_calendars' };

/**
 * The case of a failed run. An error of this server (the database) is none of
 * the remote ones and gets the general case.
 * @param {unknown} err
 * @returns {SyncFailure}
 */
export function syncFailureOf(err) {
  const failure = remoteFailure(err);
  if (!failure) return { reason: 'caldav_sync_failed' };
  return failure.params ? { reason: failure.reason, params: failure.params } : { reason: failure.reason };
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
 * @param {any} conn
 * @param {{ id: number, name: string }} account
 * @param {Direction} direction
 * @param {SyncFailure | null} failure
 * @param {FailedAccount[]} failed
 */
export function settleOutcome(conn, account, direction, failure, failed) {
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
