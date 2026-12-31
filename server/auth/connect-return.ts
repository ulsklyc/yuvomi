/**
 * Module: Auth - a connection request survives the SSO sign-in (#4166)
 * Purpose: `/oidc/start?connect=<id>` carries the id of a connection request through the session,
 *          and the callback leads back with it. The counterpart of public/utils/connect-return.ts
 *          with the same pattern (test:connect-return holds the two equal): only the id travels,
 *          the server builds every address itself, so no return address can be passed in.
 * Dependencies: none
 */

/** The form of the id of a connection request. */
export const CONNECT_ID = /^[A-Za-z0-9_-]{16,64}$/;

/** `value` if it is the id of a connection request; a list (repeated parameter) is none. */
export function readConnectId(value: unknown): string | null {
  return typeof value === 'string' && CONNECT_ID.test(value) ? value : null;
}

/** Where a completed sign-in ends. */
export function pathAfterSignIn(id: string | null): string {
  return id ? `/connect?request=${id}` : '/';
}

/** The sign-in page with its mark (`error`, `two_factor`) and the id, if there is one. */
export function signInPath(mark: { error: string } | { two_factor: '1' }, id: string | null): string {
  return `/login?${new URLSearchParams({ ...mark, ...(id ? { connect: id } : {}) })}`;
}
