/**
 * Module: how long an AI app connection and its records live (#4175)
 *
 * A connection ends 365 days after the consent at the latest, however often the
 * app refreshes, and earlier when it is not used for 90 days. The clock is
 * always `Date.now()`, never SQLite's: the tests set it.
 *
 * Dependencies: none.
 */

export const ACCESS_TOKEN_SECONDS = 60 * 60;
export const CODE_SECONDS = 60;
export const CONNECTION_SECONDS = 365 * 24 * 60 * 60;
const IDLE_SECONDS = 90 * 24 * 60 * 60;
/** From opening the address to the answer: time for a sign-in with a second factor. */
export const REQUEST_SECONDS = 30 * 60;
/** A grant without a connection: only the moment between two statements of one answer. */
export const UNATTACHED_GRANT_SECONDS = 10 * 60;
/** A consent whose app never came for its token. */
export const UNUSED_CONNECTION_SECONDS = 60 * 60;
/** How far ahead the end of a signed client assertion may be. */
export const ASSERTION_SECONDS = 10 * 60;
/** Clock difference allowed for signed tokens of others. */
export const CLOCK_TOLERANCE_SECONDS = 15;
/**
 * The longest a used assertion is remembered. Always more than the two above
 * together: forgotten earlier, an assertion would count a second time.
 */
export const REPLAY_SECONDS = ASSERTION_SECONDS + CLOCK_TOLERANCE_SECONDS + 60;

export const epochSeconds = () => Math.floor(Date.now() / 1000);

type ConnectionTimes = { created_at: string; last_used_at: string | null };

/** Within the 365 days and the 90 days? An unreadable timestamp counts as over. */
export function withinLifetime(row: ConnectionTimes): boolean {
  const age = (Date.now() - Date.parse(row.created_at)) / 1000;
  const idle = (Date.now() - Date.parse(row.last_used_at ?? row.created_at)) / 1000;
  return age < CONNECTION_SECONDS && idle < IDLE_SECONDS;
}
