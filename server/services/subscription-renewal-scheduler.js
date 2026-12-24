/**
 * Module: automatic renewal of subscriptions (#1233)
 * Purpose: books the due payments of subscriptions that renew automatically,
 *          shortly after the start and then every hour. Hourly, not daily: "today"
 *          is the day of the household, wherever the server runs, and a server that
 *          was off catches up when it starts.
 * Depends on: server/utils/db-job.ts. The booking itself is handed in by
 *             server/index.js (bookDueSubscriptions, routes/subscriptions.js): it
 *             is the one renewal path that the route uses too.
 */

import { runDbJob } from '../utils/db-job.ts';
import { createLogger } from '../logger.js';

const log = createLogger('SubscriptionRenewalScheduler');

/** @typedef {() => Promise<{ booked: number, failed: number }>} BookDue */

/**
 * One tick. Left out while a restore runs (runDbJob); the next one catches up.
 * @param {BookDue} bookDue
 */
export function runDueRenewals(bookDue) {
  return runDbJob(async () => {
    const result = await bookDue();
    if (result.booked || result.failed) log.info(`Subscriptions: ${result.booked} payments booked, ${result.failed} failed.`);
    return result;
  }).catch((err) => {
    log.error('Automatic renewal run failed:', err);
    return null;
  });
}

/** @param {BookDue} bookDue */
export function startSubscriptionRenewalScheduler(bookDue) {
  setTimeout(() => runDueRenewals(bookDue), 20_000).unref();
  setInterval(() => runDueRenewals(bookDue), 60 * 60 * 1000).unref();
}
