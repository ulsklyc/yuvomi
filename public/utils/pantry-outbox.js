/**
 * The storage key of the steps the pantry page parks on a pagehide
 * (pages/pantry/outbox.ts, #3339/3), and their end with the session.
 *
 * Here and not in the page: the router forgets them when a session ends
 * (forgetSessionState: logout, expiry, so also before the next user signs
 * in), and the router does not load a page to do it.
 */

export const PANTRY_OUTBOX_KEY = 'yuvomi:pantry:outbox';

/** At the end of a session: a parked step belongs to it and is not decided for anybody else. */
export function forgetParkedSteps() {
  try {
    localStorage.removeItem(PANTRY_OUTBOX_KEY);
  } catch { /* blocked storage: nothing was parked either */ }
}
