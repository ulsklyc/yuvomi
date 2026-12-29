/**
 * Module: a connection request survives the sign-in (#4166)
 * Purpose: somebody opens a connection request of another app and has to sign in first. The
 *          sign-in page carries the id of that request (`/login?connect=<id>`) and leads to it
 *          afterwards (`/connect?request=<id>`).
 *
 *          NO GENERAL RETURN ADDRESS. Only the id travels, never a path or a URL: it is checked
 *          against CONNECT_ID, and every address is built here from a fixed text and a checked id.
 *          An open redirect cannot be passed in, because nothing that is passed in is an address.
 *          A missing, repeated or malformed id counts as none, without a message: the sign-in
 *          then ends on the start page as always.
 * Dependencies: none (utils/router-navigate.ts imports this file and must stay loadable in Node).
 *
 * The server checks the same pattern on the SSO way (server/auth/connect-return.ts);
 * test:connect-return holds the two equal.
 */

/** The form of the id of a connection request. */
export const CONNECT_ID = /^[A-Za-z0-9_-]{16,64}$/;

const REQUEST_PAGE = '/connect';
const SIGN_IN_PAGE = '/login';

/** An address without its fragment, cut at the FIRST `?`; `query` is null without one. */
function cut(address: string): { page: string; query: string | null } {
  const bare = address.split('#')[0];
  const at = bare.indexOf('?');
  return at < 0 ? { page: bare, query: null } : { page: bare.slice(0, at), query: bare.slice(at + 1) };
}

/** The one valid id under `name` in a query, else null. */
function idIn(search: string, name: string): string | null {
  const values = new URLSearchParams(search).getAll(name);
  return values.length === 1 && CONNECT_ID.test(values[0]) ? values[0] : null;
}

/** The id the sign-in page was opened with (`location.search`). */
export function connectIdOfSignIn(search: string): string | null {
  return idIn(search, 'connect');
}

/** Where a sign-in ends: at the request it was asked for, else on the start page. */
export function pathAfterSignIn(id: string | null): string {
  return id ? `${REQUEST_PAGE}?request=${id}` : '/';
}

/** The sign-in page, with the id of the request if there is one. */
export function signInPath(id: string | null): string {
  return id ? `${SIGN_IN_PAGE}?connect=${id}` : SIGN_IN_PAGE;
}

/** The start of the SSO sign-in, with the id of the request if there is one. */
export function ssoStartPath(id: string | null): string {
  const start = '/api/v1/auth/oidc/start';
  return id ? `${start}?connect=${id}` : start;
}

/**
 * The sign-in page for somebody who stood at `address` (path with query): with the id if that was
 * a connection request or already the sign-in for one, else the plain page.
 */
export function signInPathFrom(address: string): string {
  const { page, query } = cut(address);
  if (page === REQUEST_PAGE) return signInPath(idIn(query ?? '', 'request'));
  if (page === SIGN_IN_PAGE) return signInPath(connectIdOfSignIn(query ?? ''));
  return SIGN_IN_PAGE;
}

/**
 * The connection request a navigation is really about, as its full address, or null.
 *
 * - `/connect?request=<id>`: that address. A cold start and Back pass the bare path, the query
 *   then stands in the address bar (`opened`).
 * - `/login?connect=<id>`: the request, when somebody is signed in. On a cold start nobody knows
 *   that yet; the request page asks the server and falls back to the sign-in with the same id.
 *   A navigation inside the app to that address IS that fallback and shows the form. So does an
 *   address the SSO way came back with: its message or its code step must be seen.
 */
export function connectRequestPath(path: string, { opened, signedIn }: { opened: string | null; signedIn: boolean }): string | null {
  const { page, query: inPath } = cut(path);
  if (page !== REQUEST_PAGE && page !== SIGN_IN_PAGE) return null;
  const query = inPath ?? opened ?? '';
  const id = page === REQUEST_PAGE ? idIn(query, 'request') : connectIdOfSignIn(query);
  if (!id) return null;
  if (page === SIGN_IN_PAGE && !signedIn) {
    const marks = new URLSearchParams(query);
    if (opened === null || marks.has('error') || marks.has('two_factor')) return null;
  }
  return pathAfterSignIn(id);
}
