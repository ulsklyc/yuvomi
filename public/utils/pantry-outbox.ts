/**
 * The storage key of the steps the pantry page parks on a pagehide
 * (pages/pantry/outbox.ts, #3339/3), and their end with the session.
 *
 * Here and not in the page: api.js forgets them when a session ends (the
 * logout, and every 401 of a session: the two ways out before another user
 * can sign in on this device), and it does not load a page to do it.
 */

export const PANTRY_OUTBOX_KEY = 'yuvomi:pantry:outbox';

/** How many sessions ended in this document. A step tapped before one of them ended parks nothing after it (#3722). */
let sessionsEnded = 0;
export function sessionNumber(): number {
  return sessionsEnded;
}

/** At the end of a session: a parked step belongs to it and is not decided for anybody else. */
export function forgetParkedSteps() {
  sessionsEnded += 1;
  try {
    localStorage.removeItem(PANTRY_OUTBOX_KEY);
  } catch { /* blocked storage: nothing was parked either */ }
}
