/**
 * Module: who may use an AI app connection (#4167)
 * Purpose: THE ONE answer to "may this person connect an AI app, and may a
 *          connection of theirs still act?". Read fresh on every call: a switch
 *          turned off, a right taken away or an account deactivated counts from
 *          the next call on. Every "unknown" ends in no; a database error throws
 *          and never becomes a yes.
 *
 * What such a connection can reach is the other question, answered by
 * `isAiScopeModule()` in server/scopes.js.
 *
 * The switch is read from its row, not through server/settings/registry.ts: the
 * registry asks authorize(), the import would close a cycle (as budget_mode in
 * rows/budget.ts). test:ai-access holds this reading equal to the registry's.
 *
 * Dependencies: catalog.ts, manage.ts, modules.ts, services/household-members.js;
 * never server/db.js.
 * Erasable TS syntax only (runs through type stripping, no build).
 */

import { getSubjectPermissions } from './catalog.ts';
import type { Database } from './catalog.ts';
import { managesHousehold } from './manage.ts';
import { userHasCapability } from './modules.ts';
import { householdMemberSql } from '../services/household-members.js';

/** `https://host[:port]`, one trailing slash at most: no user info, path, query or hash. */
const HTTPS_ORIGIN = /^https:\/\/[^\s/\\?#@]+\/?$/i;

export type BaseUrlProblem = 'base_url_missing' | 'base_url_not_https' | 'base_url_not_origin';

/** Why AI apps cannot reach this instance, for an administrator; `null` when they can. */
export function baseUrlProblem(): BaseUrlProblem | null {
  const raw = String(process.env.BASE_URL ?? '').trim();
  if (HTTPS_ORIGIN.test(raw) && URL.canParse(raw)) return null;
  if (raw === '') return 'base_url_missing';
  return /^https:/i.test(raw) ? 'base_url_not_origin' : 'base_url_not_https';
}

/** The household switch alone, without a look at BASE_URL. */
export function aiConnectSwitchedOn(database: Database): boolean {
  const row = database.prepare("SELECT value FROM sync_config WHERE key = 'ai_connect_enabled'").get() as
    | { value?: unknown }
    | undefined;
  return row?.value === '1';
}

/**
 * Does this instance offer AI app connections at all? The switch and a BASE_URL
 * that is an https origin; asked by every OAuth address before anything else
 * (server/oauth/http.ts, #4175).
 */
export function aiConnectionsEnabled(database: Database): boolean {
  return aiConnectSwitchedOn(database) && baseUrlProblem() === null;
}

/** A person of the household: no guest, wall display or household help, not deactivated. */
function isHouseholdMember(database: Database, userId: number): boolean {
  return Boolean(database
    .prepare(`SELECT 1 FROM users WHERE users.id = ? AND ${householdMemberSql('users')}`)
    .get(userId));
}

/**
 * A child needs the permission given to this very person (#4174): the role profile
 * does not count, and neither does a missing row - "reset to default", an older
 * client and an account from before the permission all leave none. A child as in
 * applyChildStartPermissions(); everyone else passes here.
 */
function passesChildRule(database: Database, userId: number): boolean {
  const row = database.prepare('SELECT role, family_role FROM users WHERE id = ?').get(userId) as
    | { role: string; family_role: string | null }
    | undefined;
  if (!row) return false;
  if (managesHousehold(row.role) || row.family_role !== 'child') return true;
  return getSubjectPermissions(database, 'user', userId).capabilities.ai_connect === 'allow';
}

/**
 * Is this person allowed to, whatever the switch and BASE_URL say? The stored role
 * counts (no `actingAsMember`), so an administrator holds the right like every other.
 */
export function personMayConnectAi(database: Database, userId: number): boolean {
  return isHouseholdMember(database, userId)
    && userHasCapability(database, userId, 'ai_connect')
    && passesChildRule(database, userId);
}

/** May this account use an AI app connection right now? */
export function mayUseAiConnection(database: Database, userId: number | null | undefined): boolean {
  if (!Number.isInteger(userId)) return false;
  return aiConnectionsEnabled(database) && personMayConnectAi(database, userId as number);
}
