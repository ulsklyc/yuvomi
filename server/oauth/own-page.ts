/**
 * Module: an error of the OAuth server for the person in front of it (#4189)
 * Purpose: a browser that opened /oauth/authorize gets our own page with a
 *          reason instead of raw JSON. Everything else (an app that asks by
 *          itself) keeps the JSON answer.
 *
 * THE REASON TRAVELS AS THE ID OF A REQUEST, `/connect?request=error-<...>`: a
 * person who is not signed in signs in first, and that way carries nothing but
 * an id of this form (public/utils/connect-return.ts). A real id is 43 random
 * characters. It is one of a fixed list and never a text of the app or the
 * library, because anybody can open the address. public/pages/connect/ knows
 * the same list (test:connect-page).
 *
 * Dependencies: none.
 */

import type { IncomingMessage } from 'node:http';

export const PAGE_ERRORS = [
  'error-app-unreachable', 'error-unknown-app', 'error-bad-request', 'error-request-gone',
  'error-not-allowed', 'error-refused-here', 'error-server-failed',
] as const;
export type PageError = (typeof PAGE_ERRORS)[number];

export const errorPage = (error: PageError): string => `/connect?request=${error}`;

/** Does a person look at the answer? A browser that opens a page asks for HTML by name. */
export const wantsPage = (req: IncomingMessage): boolean => String(req.headers.accept ?? '').includes('text/html');
