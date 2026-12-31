/**
 * Module: what the consent page decides without a document (#4196)
 * Purpose: read the address, name the state an answer of the server means, and
 *          build the body of the decision. Pure, so test:connect-page asks it in Node.
 * Dependencies: /utils/connect-return.ts
 */

import { CONNECT_ID } from '/utils/connect-return.ts';

type Level = 'read' | 'write';
type Levels = Record<string, Level>;

export interface ConnectRequest {
  id: string;
  /** `host` is where the app's own description lies; null for one an administrator registered. */
  app: { name: string; host: string | null };
  redirect_host: string;
  loopback: boolean;
  requested: Levels;
  grantable: Levels;
  person: { id: number; name: string };
}

/** What stands on the page instead of a request; each has a title and a text in the locales. */
export type Notice =
  | 'gone' | 'notAllowed' | 'unreachable' | 'unknownApp' | 'badRequest' | 'refused' | 'failed' | 'otherAccount' | 'decided';

/** The errors the OAuth server sends a browser here with (server/oauth/own-page.ts). */
export const PAGE_NOTICES: ReadonlyMap<string, Notice> = new Map<string, Notice>([
  ['error-app-unreachable', 'unreachable'],
  ['error-unknown-app', 'unknownApp'],
  ['error-bad-request', 'badRequest'],
  ['error-request-gone', 'gone'],
  ['error-not-allowed', 'notAllowed'],
  ['error-refused-here', 'refused'],
  ['error-server-failed', 'failed'],
]);

/** What the page was opened with: a request to ask the server for, or the notice to show. */
export function readAddress(search: string): { id: string } | { notice: Notice } {
  const values = new URLSearchParams(search).getAll('request');
  const [value] = values;
  if (values.length !== 1 || !CONNECT_ID.test(value)) return { notice: 'gone' };
  const notice = PAGE_NOTICES.get(value);
  return notice ? { notice } : { id: value };
}

/** What the headline names: the host nobody can claim for somebody else, or the name an administrator gave. */
export const leadName = ({ app }: ConnectRequest): string => app.host ?? app.name;

type Refusal = { status?: number; data?: { reason?: string } | null } | null | undefined;

/** The notice a refused call means; null: not about the request (network, server), so trying again helps. */
export function noticeOf(error: unknown): Notice | null {
  const { status, data } = (error as Refusal) ?? {};
  // The second one: a wall display or a guest opened the page.
  if (data?.reason === 'ai_connect_not_allowed' || data?.reason === 'browser_session_required') return 'notAllowed';
  if (data?.reason === 'ai_connect_account_changed') return 'otherAccount';
  return status === 404 || status === 400 ? 'gone' : null;
}

/** The app stays away for a moment: the request is still there and can be answered again. */
export const isUnreachable = (error: unknown): boolean => (error as Refusal)?.data?.reason === 'ai_connect_app_unreachable';

/** A right went away while the page was open: what can be given has to be read again. */
export const isNothingGranted = (error: unknown): boolean => (error as Refusal)?.data?.reason === 'ai_connect_nothing_granted';

/** The modules a person can give, in the order the server names them. */
export const grantableModules = (request: ConnectRequest): string[] => Object.keys(request.grantable);

/** Asked for, but beyond the rights of this person. */
export const outOfReach = (request: ConnectRequest): string[] => Object.keys(request.requested).filter((key) => !Object.hasOwn(request.grantable, key));

/** The choices of one module. `write` only where it was asked for and can be given. */
export const levelsFor = (request: ConnectRequest, module: string): string[] => (
  request.grantable[module] === 'write' ? ['none', 'read', 'write'] : ['none', 'read']);

/** The chosen modules; `none` is left out. */
export function chosenModules(values: Iterable<readonly [string, string]>): Levels {
  const modules: Levels = {};
  for (const [module, level] of values) if (level === 'read' || level === 'write') modules[module] = level;
  return modules;
}

/** Only a path of the OAuth server itself, never an address of somebody else. */
export function returnPath(redirectTo: unknown): string | null {
  return typeof redirectTo === 'string' && /^\/oauth\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(redirectTo) ? redirectTo : null;
}
