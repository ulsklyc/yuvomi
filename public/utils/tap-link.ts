/**
 * Module: the sign-in return path of a task tap link (#1712)
 * Purpose: a signed-out person who opens `/tasks?tap=<id>` signs in and lands on
 *          it. Only the NUMBER is kept (sessionStorage: survives the trip to an
 *          SSO provider and back in the same tab) and the address is rebuilt
 *          from it, so there is no `next=` parameter and nothing that could send
 *          anybody elsewhere.
 * Dependencies: none (router-navigate.js gets the two functions from outside).
 */

const KEY = 'yuvomi-tap-return';
/** A sign-in takes a moment; a link left behind must not steer a later visit. */
const MAX_AGE_MS = 15 * 60 * 1000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The id a tap address carries, or null. */
export function tapIdOf(search: string | null | undefined): string | null {
  const raw = new URLSearchParams(search ?? '').get('tap');
  return raw && /^\d{1,15}$/.test(raw) ? raw : null;
}

/** Called where the app is about to send somebody to the sign-in page. */
export function rememberTapLink(loc: { pathname?: string; search?: string }, storage?: Store, now = Date.now()): void {
  const id = loc.pathname === '/tasks' ? tapIdOf(loc.search) : null;
  if (!id) return;
  try {
    (storage ?? globalThis.sessionStorage).setItem(KEY, JSON.stringify({ id, at: now }));
  } catch { /* storage blocked: sign-in ends on the overview, as before */ }
}

/** The remembered address, once; null when there is none or it is too old. */
export function takeTapLink(storage?: Store, now = Date.now()): string | null {
  try {
    const store = storage ?? globalThis.sessionStorage;
    const raw = store.getItem(KEY);
    if (!raw) return null;
    store.removeItem(KEY);
    const { id, at } = JSON.parse(raw);
    if (typeof id !== 'string' || !/^\d{1,15}$/.test(id)) return null;
    if (!(now - at <= MAX_AGE_MS)) return null;
    return `/tasks?tap=${id}`;
  } catch {
    return null;
  }
}
