/**
 * Module: deleting what is over (#4175)
 * Purpose: remove expired protocol records and connections whose app never came
 *          for its token. Same timer shape as services/waste-source-scheduler.js:
 *          unref'd, no stop function. Loads no part of the library.
 *
 * A used refresh token stays until its own end: using it a second time has to
 * end the connection, and for that it must still be known.
 *
 * Dependencies: lifetimes.ts, utils/db-job.ts (skips while a restore runs)
 */

import { withTx } from '../db/tx.ts';
import { createLogger } from '../logger.js';
import { runDbJob } from '../utils/db-job.ts';
import { epochSeconds, UNUSED_CONNECTION_SECONDS } from './lifetimes.ts';
import type { OAuthDatabase } from './revoke.ts';

const log = createLogger('OAuth');
const INTERVAL_MS = 15 * 60_000;

export function removeExpired(database: OAuthDatabase): void {
  withTx(database, () => {
    database.prepare('DELETE FROM oauth_records WHERE expires_at < ?').run(epochSeconds());
    database.prepare('DELETE FROM oauth_connections WHERE last_used_at IS NULL AND created_at < ?')
      .run(new Date(Date.now() - UNUSED_CONNECTION_SECONDS * 1000).toISOString());
  });
}

const run = () => {
  runDbJob(removeExpired).catch((error) => log.error('Cleanup failed:', error.message));
};

export function startOAuthCleanup(): void {
  setTimeout(() => {
    run();
    setInterval(run, INTERVAL_MS).unref();
  }, 60_000).unref();
}
